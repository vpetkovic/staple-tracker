/**
 * Source verdicts across devices (STA-796): the create-only `verdict` entity, protocol 6.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { acquireClaim } from "../src/core/cloud/lease.js";
import { fetchDevices } from "../src/core/cloud/connect.js";
import { syncRepository, type SyncOptions } from "../src/core/cloud/sync.js";
import { CLIENT_PROTOCOL, WORKER_FOLD_VERSION } from "../src/core/cloud/protocol.js";
import { applyToDatabase } from "../src/core/cloud/apply.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { editSource } from "../src/core/sources.js";
import {
  commitBefore,
  currentPins,
  listVerdicts,
  pendingPins,
  recordVerdict,
  resolvePendingPins,
  verdictPayload,
} from "../src/core/source-verdicts.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { differences, stateOf } from "./fixtures/synchronized-state.js";
import { ENDPOINT, Fleet } from "./fixtures/sync-machines.js";

let fleet: Fleet | undefined;
const dirs: string[] = [];
afterEach(() => {
  fleet?.close();
  fleet = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const verdictRows = (db: import("node:sqlite").DatabaseSync) =>
  db.prepare("SELECT id, kind, source_identifier, actor FROM source_verdicts ORDER BY id").all();

async function twoDevices() {
  const repo = randomUUID();
  fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
  const a = fleet.machine("a");
  a.store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const consumer = a.store.createIssue({ title: "Conformance" });
  const sourceX = a.store.createIssue({ title: "Equipment vocabulary" });
  const sourceY = a.store.createIssue({ title: "Units vocabulary" });
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  const own = readStoredRepositoryId(a.db)!;
  const source = (issue: { id: string; identifier: string }) => ({ repositoryId: own, issueId: issue.id, identifier: issue.identifier });
  return { repo, a, b, consumer, sourceX, sourceY, source };
}

describe("verdicts across devices", () => {
  it("merges two devices verifying different sources, and the same one, without clobbering either", async () => {
    const { a, b, consumer, sourceX, sourceY, source } = await twoDevices();
    a.use();
    const fromA = recordVerdict(a.store, { consumer: consumer.id, source: source(sourceX), kind: "verify", number: 2, evidence: ["https://ci.example.com/runs/1"] }, "alex");
    b.use();
    const fromB = recordVerdict(b.store, { consumer: consumer.id, source: source(sourceY), kind: "verify", number: 5, evidence: ["https://ci.example.com/runs/2"] }, "blake");
    const sameSource = recordVerdict(b.store, { consumer: consumer.id, source: source(sourceX), kind: "not_affected", number: 2, reason: "Only units changed" }, "blake");

    await a.sync(); await b.sync(); await a.sync();
    const expected = [fromA, fromB, sameSource].map(v => ({ id: v.id, kind: v.kind, source_identifier: v.sourceIdentifier, actor: v.actor }))
      .sort((x, y) => x.id.localeCompare(y.id));
    expect(verdictRows(a.db)).toEqual(expected);
    expect(verdictRows(b.db)).toEqual(expected);
    // The rows are the records their authors wrote, field for field.
    expect(listVerdicts(a.db)).toEqual(listVerdicts(b.db));
    // Each verdict's event exists once on each device, the author's and the applied copy alike.
    for (const machine of [a, b]) {
      const events = machine.db.prepare("SELECT kind, COUNT(*) AS n FROM events WHERE kind LIKE 'source_%' GROUP BY kind ORDER BY kind").all();
      expect(events).toEqual([{ kind: "source_not_affected", n: 1 }, { kind: "source_verified", n: 2 }]);
    }
    // No conflict: a second verdict is another id, never a second value of a field.
    expect(a.db.prepare("SELECT COUNT(*) AS n FROM sync_conflicts WHERE entity = 'verdict'").get()).toEqual({ n: 0 });

    // A device that hydrates from the fold holds the same log.
    const fresh = fleet!.machine("fresh");
    await fresh.sync();
    expect(differences("fresh", stateOf(a.db), stateOf(fresh.db)).filter(line => line.includes("source_verdicts"))).toEqual([]);
    expect(listVerdicts(fresh.db)).toEqual(listVerdicts(a.db));
  }, 60_000);

  it("applies a re-delivered verdict as a no-op, and refuses an update to one", async () => {
    const { a, consumer, sourceX, source } = await twoDevices();
    a.use();
    const verdict = recordVerdict(a.store, { consumer: consumer.id, source: source(sourceX), kind: "assessing", reason: "Looking" }, "alex");
    const input = { entity: "verdict", entityId: verdict.id, payload: verdictPayload(verdict), actor: "alex", deviceId: "other", at: verdict.at, opId: "op" };
    expect(applyToDatabase(a.db, { ...input, verb: "create", payload: { ...verdictPayload(verdict), reason: "Changed" } })).toBe(false);
    expect(applyToDatabase(a.db, { ...input, verb: "update" })).toBe(false);
    expect(listVerdicts(a.db)).toEqual([verdict]);
  }, 60_000);

  it("resolves a pin lazily on the machine that holds the repository, at the checkout instant", async () => {
    const { a, b, consumer, sourceX } = await twoDevices();
    a.use();
    editSource(a.store, sourceX.id, { action: "set", definition: { kind: "manual", name: "Equipment" } }, "lee");
    editSource(a.store, sourceX.id, { action: "agree" }, "lee");
    a.store.relation("set", { producer: sourceX.id, consumer: consumer.id, type: "contract" });
    // Machine A has no clone of the source: its checkout pins without a revision, and runs no git.
    a.store.checkoutIssue(consumer.id, "bot");
    const [pending] = pendingPins(a.db);
    expect(pending).toMatchObject({ commit: null, reason: "checkout" });
    await a.sync(); await b.sync();

    // Machine B holds the source repository: it reads the commit the ref held at the checkout.
    const dir = mkdtempSync(join(tmpdir(), "staple-verdict-clone-"));
    dirs.push(dir);
    const git = (args: string[], date?: string) => execFileSync("git", args, {
      cwd: dir,
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
    }).toString().trim();
    git(["init", "-q", "-b", "main"]);
    writeFileSync(join(dir, "v.json"), "1\n");
    git(["add", "."], "2026-01-01T00:00:00Z"); git(["commit", "-q", "-m", "before"], "2026-01-01T00:00:00Z");
    const before = git(["rev-parse", "HEAD"]);
    writeFileSync(join(dir, "v.json"), "2\n");
    git(["add", "."], "2099-01-01T00:00:00Z"); git(["commit", "-q", "-m", "after"], "2099-01-01T00:00:00Z");

    b.use();
    expect(pendingPins(b.db).map(pin => pin.id)).toEqual([pending!.id]);
    const resolved = await resolvePendingPins(b.store, async (pin) => ({ commit: await commitBefore(join(dir, ".git"), "main", pin.at), digest: null, number: null, tag: null }), "b-resolver");
    expect(resolved).toMatchObject([{ commit: before, supersedes: pending!.id, at: pending!.at }]);
    await b.sync(); await a.sync();
    expect(currentPins(a.db, [consumer.id])).toMatchObject([{ id: resolved[0]!.id, commit: before }]);
    expect(pendingPins(a.db)).toEqual([]);
  }, 60_000);
});

describe("a criterion mark's revisions", () => {
  it("travel in its criterion field to a tail device and a fresh one", async () => {
    const repo = randomUUID();
    fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
    const a = fleet.machine("a");
    a.use();
    const created = a.store.milestones().create({ title: "Conformance", acceptanceCriteria: ["FDS v1.21 verified"] }, "alice");
    if (created.preview) throw new Error("unreachable");
    await a.sync();
    const b = fleet.machine("b");
    await b.sync();
    a.use();
    const revisions = [{ sourceRepositoryId: repo, sourceIssueId: randomUUID(), sourceIdentifier: "FDS-41", commit: null, digest: "d".repeat(64), number: 2, tag: null }];
    a.store.milestones().markCriterion(created.milestone.id, 1, { verdict: "met", evidence: ["https://ci.example.com/runs/7", "revision:FDS-41@r2"], revisions }, "alice");
    await a.sync(); await b.sync();
    const fresh = fleet.machine("fresh");
    await fresh.sync();
    for (const device of [b, fresh]) {
      device.use();
      const criterion = device.store.milestones().get(created.milestone.id).goal.criteria[0]!;
      expect(criterion).toMatchObject({ verdict: "met", markedBy: "alice" });
      expect(criterion.evidence.map(item => item.kind)).toEqual(["url", "revision"]);
      expect(device.db.prepare("SELECT revisions FROM milestone_criterion_marks").get()).toEqual({ revisions: JSON.stringify(revisions) });
    }
  }, 60_000);
});

describe("an older protocol", () => {
  it("refuses a protocol-5 device the page and the fold once the log holds a verdict", async () => {
    const { repo, a, consumer, sourceX, source } = await twoDevices();
    a.use();
    recordVerdict(a.store, { consumer: consumer.id, source: source(sourceX), kind: "assessing" }, "alex");
    await a.sync();
    const call = (path: string, protocol: number) => fleet!.server.fetch(`${ENDPOINT}/v1/repos/${repo}${path}`, {
      headers: { authorization: `Bearer token-${a.deviceId}`, "staple-protocol": String(protocol) },
    });
    for (const path of ["/ops", "/snapshot"]) {
      const old = await call(path, 5);
      expect(old.status).toBe(426);
      expect(await old.json()).toMatchObject({ code: "protocol_unsupported", requiredProtocol: 6 });
      expect((await call(path, 6)).status).toBe(200);
    }
  }, 60_000);

  it.each([null, 1])("refuses a legacy protocol-5 fold (%s) before sending even an issue", async foldVersion => {
    const repo = randomUUID();
    const server = new FakeSyncServer({ repositoryId: repo, protocol: { min: 1, max: 5 }, foldVersion });
    fleet = new Fleet(server, repo);
    const a = fleet.machine("a");
    a.store.createIssue({ title: "Needs the current fold" });
    await expect(a.sync()).rejects.toMatchObject({
      message: expect.stringContaining("Ask the operator to upgrade your sync service first."),
      detail: { cloudCode: "protocol_unsupported", min: 1, max: 5, requiredFoldVersion: 2, foldVersion: foldVersion ?? 0, clientProtocol: CLIENT_PROTOCOL },
    });
    expect(server.calls).toEqual(["GET /v1/capabilities"]);
  });

  it("rechecks the queue after a first-sync seed discovers a verdict", async () => {
    const repo = randomUUID();
    const server = new FakeSyncServer({ repositoryId: repo, protocol: { min: 1, max: 5 }, foldVersion: WORKER_FOLD_VERSION });
    fleet = new Fleet(server, repo);
    const a = fleet.machine("a");
    a.store.setSetting("labs.coordination", true, "sam", { via: "settings" });
    const consumer = a.store.createIssue({ title: "Consumer" });
    const source = a.store.createIssue({ title: "Source" });
    recordVerdict(a.store, { consumer: consumer.id, source: { repositoryId: repo, issueId: source.id,
      identifier: source.identifier }, kind: "assessing" }, "alex");
    // The local row predates journalling. Only the seed can put it back in the outbox.
    a.db.exec("DELETE FROM sync_outbox WHERE entity = 'verdict'");
    await expect(a.sync()).rejects.toMatchObject({
      detail: { cloudCode: "protocol_unsupported", requiredProtocol: 6, entity: "verdict" },
    });
    expect(server.calls.some(call => call.endsWith("/snapshot"))).toBe(true);
    expect(server.calls.every(call => call.startsWith("GET "))).toBe(true);
  });

  it("reuses the negotiated protocol for claims and devices without another probe or mutating sync options", async () => {
    const repo = randomUUID();
    const server = new FakeSyncServer({ repositoryId: repo, protocol: { min: 1, max: 5 }, foldVersion: WORKER_FOLD_VERSION });
    fleet = new Fleet(server, repo);
    const a = fleet.machine("a");
    const issue = a.store.createIssue({ title: "Claim" });
    const options: SyncOptions = { home: a.home, fetchImpl: server.fetch };
    await syncRepository(a.db, repo, options);
    expect(options.protocol).toBeUndefined();
    server.calls.length = 0;
    expect(await acquireClaim(a.store, repo, issue.id, "sam", options)).toMatchObject({ scope: "lease" });
    expect(await fetchDevices(a.home, repo, options)).toHaveLength(1);
    expect(server.calls).toHaveLength(2);
    await expect(fetchDevices(a.home, repo, { ...options, protocol: 6 })).rejects.toMatchObject({ code: "protocol_unsupported" });
  });

  it("syncs compatible work with a protocol-5 Worker and holds the entire queue once a verdict is pending", async () => {
    const repo = randomUUID();
    const server = new FakeSyncServer({ repositoryId: repo, protocol: { min: 1, max: 5 }, foldVersion: WORKER_FOLD_VERSION, maxBatchSize: 1 });
    fleet = new Fleet(server, repo);
    const a = fleet.machine("a");
    a.store.setSetting("labs.coordination", true, "sam", { via: "settings" });
    const consumer = a.store.createIssue({ title: "Supported" });
    const source = a.store.createIssue({ title: "Source" });
    const headers: (string | null)[] = [];
    const pushes: unknown[] = [];
    await a.sync({ fetchImpl: (input, init) => {
      headers.push(new Headers(init?.headers).get("Staple-Protocol"));
      if (init?.method === "POST" && typeof init.body === "string") pushes.push(JSON.parse(init.body));
      return server.fetch(input, init);
    } });
    expect(headers).toEqual([null, ...server.calls.slice(1).map(() => "5")]);
    expect(server.ops.length).toBeGreaterThan(0);
    expect(pushes.length).toBeGreaterThan(0);
    for (const push of pushes) expect(push).toMatchObject({ protocol: 5, ops: [{ protocol: 5 }] });

    server.calls.length = 0;
    a.store.createIssue({ title: "Held back too" });
    recordVerdict(a.store, { consumer: consumer.id, source: { repositoryId: repo, issueId: source.id,
      identifier: source.identifier }, kind: "assessing" }, "alex");
    await expect(a.sync()).rejects.toMatchObject({
      message: expect.stringMatching(/upgrade your sync service/i),
      detail: { cloudCode: "protocol_unsupported", min: 1, max: 5, requiredProtocol: 6, entity: "verdict", clientProtocol: CLIENT_PROTOCOL },
    });
    expect(server.calls).toEqual(["GET /v1/capabilities"]);
  }, 60_000);
});
