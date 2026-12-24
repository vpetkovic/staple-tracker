/**
 * The consumer's source verdict log (STA-796): pins at checkout, at link time and on
 * agreement, lazy resolution with `rev-list --before`, and the create-only `verdict`
 * operation every write journals.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { editSource } from "../src/core/sources.js";
import {
  awaitingAgreementPins,
  commitBefore,
  currentPins,
  latestVerdict,
  listVerdicts,
  pendingPins,
  pinResolutionAt,
  recordVerdict,
  resolvePendingPin,
  resolvePendingPins,
  settleAwaitingAgreement,
  verdictsForConsumers,
} from "../src/core/source-verdicts.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";

let fleet: Fleet;
const dirs: string[] = [];
afterEach(() => {
  fleet?.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const repo = randomUUID();
  fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
  const a = fleet.machine("a");
  const store = a.store;
  store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const own = readStoredRepositoryId(store.db)!;
  const producer = store.createIssue({ title: "Publish SDK" });
  const advisory = store.createIssue({ title: "Equipment vocabulary" });
  const consumer = store.createIssue({ title: "Use SDK" });
  const agree = () => {
    editSource(store, producer.id, { action: "set", definition: { kind: "manual", name: "SDK surface" } }, "lee");
    return editSource(store, producer.id, { action: "agree" }, "lee");
  };
  const ops = () => (store.db.prepare("SELECT entity, verb, payload FROM sync_outbox WHERE entity = 'verdict' ORDER BY client_seq").all() as
    Array<{ entity: string; verb: string; payload: string }>).map(row => ({ ...row, payload: JSON.parse(row.payload) as Record<string, unknown> }));
  return { a, store, own, producer, advisory, consumer, agree, ops };
}

describe("pins at checkout", () => {
  it("pins every contract and may-affect edge once, unresolved, at the checkout instant, and journals a create-only verdict", () => {
    const { store, own, producer, advisory, consumer, agree, ops } = setup();
    agree();
    store.relation("set", { producer: producer.id, consumer: consumer.id, type: "contract" });
    store.relation("set", { producer: advisory.id, consumer: consumer.id, type: "may-affect" });
    expect(listVerdicts(store.db)).toEqual([]);

    const claimed = store.checkoutIssue(consumer.id, "bot");
    const pins = currentPins(store.db, [consumer.id]);
    expect(pins.map(pin => [pin.sourceIdentifier, pin.kind, pin.reason, pin.assumed, pin.commit, pin.at]).sort()).toEqual([
      [advisory.identifier, "pin", "checkout", false, null, claimed.checkoutAt],
      [producer.identifier, "pin", "checkout", false, null, claimed.checkoutAt],
    ].sort());
    expect(pins.every(pin => pin.sourceRepositoryId === own && pin.actor === "bot")).toBe(true);
    expect(pendingPins(store.db).map(pin => pin.id).sort()).toEqual(pins.map(pin => pin.id).sort());
    expect(ops().map(op => [op.entity, op.verb, op.payload.kind, op.payload.commit])).toEqual([
      ["verdict", "create", "pin", null],
      ["verdict", "create", "pin", null],
    ]);
    const events = store.db.prepare("SELECT kind FROM events WHERE issue_id = ? AND kind = 'source_pinned'").all(consumer.id);
    expect(events).toHaveLength(2);

    // Released and taken again: the edges keep the pins they already have.
    store.releaseIssue(consumer.id, "bot");
    store.checkoutIssue(consumer.id, "bot");
    expect(listVerdicts(store.db, { consumerIssueIds: [consumer.id] })).toHaveLength(2);
    expect(verdictsForConsumers(store.db, [consumer.id, producer.id]).get(producer.id)).toEqual([]);
  });

  it("pins when a status move starts the work, as a checkout does", () => {
    const { store, advisory, consumer } = setup();
    store.relation("set", { producer: advisory.id, consumer: consumer.id, type: "may-affect" });
    const started = store.updateIssue(consumer.id, { status: "in_progress", assignee: "bot" }, "lee");
    expect(currentPins(store.db, [consumer.id])).toMatchObject([{ reason: "checkout", actor: "lee", at: started.updatedAt, sourceIssueId: advisory.id }]);
  });

  it("pins nothing for a ticket without typed edges, and never for a hard blocker", () => {
    const { store, producer, consumer } = setup();
    const blocker = store.createIssue({ title: "Blocker" });
    store.updateIssue(blocker.id, { status: "done" });
    store.relation("set", { producer: blocker.id, consumer: consumer.id, type: "blocks" });
    store.checkoutIssue(consumer.id, "bot");
    store.checkoutIssue(producer.id, "bot");
    expect(listVerdicts(store.db)).toEqual([]);
  });
});

describe("pins at link time", () => {
  it("pins an edge added to a started or finished ticket as assumed, and leaves an unstarted ticket to its checkout", () => {
    const { store, producer, advisory, consumer, agree } = setup();
    agree();
    const fresh = store.createIssue({ title: "Not started" });
    store.relation("set", { producer: advisory.id, consumer: fresh.id, type: "may-affect" });
    expect(listVerdicts(store.db)).toEqual([]);

    store.checkoutIssue(consumer.id, "bot");
    store.relation("set", { producer: producer.id, consumer: consumer.id, type: "contract" }, "lee");
    const linked = latestVerdict(store.db, consumer.id, readStoredRepositoryId(store.db)!, producer.id);
    expect(linked).toMatchObject({ kind: "pin", reason: "linked", assumed: true, actor: "lee", commit: null });

    const done = store.createIssue({ title: "Shipped without a checkout" });
    store.updateIssue(done.id, { status: "done" });
    store.relation("set", { producer: advisory.id, consumer: done.id, type: "may-affect" }, "lee");
    expect(currentPins(store.db, [done.id])).toMatchObject([{ assumed: true, reason: "linked", sourceIssueId: advisory.id }]);
    // Assumed pins still resolve lazily: an assumption is about verification, not about the revision.
    expect(pendingPins(store.db).map(pin => pin.consumerIssueId).sort()).toEqual([consumer.id, done.id].sort());
  });
});

describe("an override checkout before agreement", () => {
  it("waits for the agreement, then pins at the agreement instant", () => {
    const { store, producer, consumer } = setup();
    store.relation("set", { producer: producer.id, consumer: consumer.id, type: "contract" });
    expect(() => store.checkoutIssue(consumer.id, "bot")).toThrow(/contract/i);
    store.checkoutIssue(consumer.id, "sam", undefined, { overrideReason: "Agreed on a call" });

    const [waiting] = awaitingAgreementPins(store.db, [consumer.id]);
    expect(waiting).toMatchObject({ kind: "pin", reason: "awaiting_agreement", commit: null, sourceIssueId: producer.id });
    expect(pendingPins(store.db)).toEqual([]);
    expect(pinResolutionAt(waiting!, null)).toBeNull();
    expect(pinResolutionAt(waiting!, "2026-12-21T00:00:00.000Z")).toBe("2026-12-21T00:00:00.000Z");

    editSource(store, producer.id, { action: "set", definition: { kind: "manual", name: "SDK surface" } }, "lee");
    const agreed = editSource(store, producer.id, { action: "agree" }, "lee");
    const agreementAt = agreed.source!.agreement!.at;
    expect(awaitingAgreementPins(store.db)).toEqual([]);
    const [pin] = currentPins(store.db, [consumer.id]);
    expect(pin).toMatchObject({ reason: "agreement", at: agreementAt, supersedes: waiting!.id, actor: "lee", commit: null });
    expect(pinResolutionAt(pin!, null)).toBe(agreementAt);
    expect(pendingPins(store.db).map(item => item.id)).toEqual([pin!.id]);
  });

  it("settles a foreign producer's agreement through the lookup, and leaves an unreadable one waiting", () => {
    const { store, consumer } = setup();
    const foreign = { repositoryId: randomUUID(), issueId: randomUUID(), identifier: "FDS-41" };
    store.db.prepare(`INSERT INTO foreign_relations (id, local_issue_id, other_repository_id, other_issue_id, other_identifier, type, created_at)
      VALUES (?, ?, ?, ?, ?, 'contract', ?)`).run(randomUUID(), consumer.id, foreign.repositoryId, foreign.issueId, foreign.identifier, "2026-12-01T00:00:00.000Z");
    store.checkoutIssue(consumer.id, "sam", undefined, { overrideReason: "Producer is offline" });
    expect(awaitingAgreementPins(store.db, [consumer.id])).toHaveLength(1);

    expect(settleAwaitingAgreement(store, "sam", () => null)).toEqual([]);
    expect(awaitingAgreementPins(store.db, [consumer.id])).toHaveLength(1);

    const settled = settleAwaitingAgreement(store, "sam", (source) => source.issueId === foreign.issueId ? "2026-12-19T10:00:00.000Z" : null);
    expect(settled).toMatchObject([{ reason: "agreement", at: "2026-12-19T10:00:00.000Z", sourceIdentifier: "FDS-41" }]);
    expect(settleAwaitingAgreement(store, "sam", () => "2026-12-19T11:00:00.000Z")).toEqual([]);
  });
});

/** A repository whose commits are dated, so `--before` has an answer to find. */
function datedRepo(): { gitDir: string; commits: string[] } {
  const dir = mkdtempSync(join(tmpdir(), "staple-verdict-git-"));
  dirs.push(dir);
  const git = (args: string[], date?: string) => execFileSync("git", args, {
    cwd: dir,
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
  }).toString().trim();
  git(["init", "-q", "-b", "main"]);
  const commits: string[] = [];
  for (const [i, date] of ["2026-12-01T10:00:00Z", "2026-12-10T10:00:00Z", "2026-12-20T10:00:00Z"].entries()) {
    writeFileSync(join(dir, "schema.json"), `{"v":${i}}\n`);
    git(["add", "schema.json"], date);
    git(["commit", "-q", "-m", `v${i}`], date);
    commits.push(git(["rev-parse", "HEAD"]));
  }
  return { gitDir: join(dir, ".git"), commits };
}

describe("lazy resolution", () => {
  it("reads the commit the ref held at the pin's instant, never a later one", async () => {
    const { gitDir, commits } = datedRepo();
    expect(await commitBefore(gitDir, "main", "2026-12-15T00:00:00.000Z")).toBe(commits[1]);
    expect(await commitBefore(gitDir, "main", "2026-12-21T00:00:00.000Z")).toBe(commits[2]);
    expect(await commitBefore(gitDir, "main", "2026-11-01T00:00:00.000Z")).toBeNull();
    expect(await commitBefore(join(gitDir, "missing"), "main", "2026-12-21T00:00:00.000Z")).toBeNull();
    expect(await commitBefore(gitDir, "--all", "2026-12-21T00:00:00.000Z")).toBeNull();
  });

  it("resolves each pending pin once, superseding it, and keeps the pin's instant", async () => {
    const { store, producer, consumer, agree } = setup();
    const { gitDir, commits } = datedRepo();
    agree();
    store.relation("set", { producer: producer.id, consumer: consumer.id, type: "contract" });
    store.checkoutIssue(consumer.id, "bot");
    const [pending] = pendingPins(store.db);
    // The checkout ran no git; this machine resolves as if it held the source at 2026-12-15.
    const resolver = async (pin: { at: string }) => {
      expect(pin.at).toBe(pending!.at);
      return { commit: await commitBefore(gitDir, "main", "2026-12-15T00:00:00.000Z"), digest: null, number: 2, tag: null };
    };
    const resolved = await resolvePendingPins(store, resolver, "resolver");
    expect(resolved).toMatchObject([{ kind: "pin", reason: "resolved", commit: commits[1], number: 2, supersedes: pending!.id, at: pending!.at }]);
    expect(currentPins(store.db, [consumer.id]).map(pin => pin.id)).toEqual([resolved[0]!.id]);
    expect(pendingPins(store.db)).toEqual([]);
    expect(await resolvePendingPins(store, resolver, "resolver")).toEqual([]);
    expect(resolvePendingPin(store, pending!.id, { commit: commits[2]!, digest: null, number: null, tag: null }, "late")).toBeNull();
    expect(() => resolvePendingPin(store, pending!.id, { commit: null, digest: null, number: null, tag: null }, "late")).toThrow(/needs a commit/);
  });

  it("skips a pin its resolver cannot read, leaving it pending for another machine", async () => {
    const { store, producer, consumer, agree } = setup();
    agree();
    store.relation("set", { producer: producer.id, consumer: consumer.id, type: "contract" });
    store.checkoutIssue(consumer.id, "bot");
    expect(await resolvePendingPins(store, async () => null, "resolver")).toEqual([]);
    expect(pendingPins(store.db)).toHaveLength(1);
  });
});

describe("recordVerdict", () => {
  it("records a verification with evidence and a revision, and refuses an incomplete one", () => {
    const { store, own, producer, consumer } = setup();
    const source = { repositoryId: own, issueId: producer.id, identifier: producer.identifier };
    expect(() => recordVerdict(store, { consumer: consumer.id, source, kind: "verify", number: 2 }, "lee")).toThrow(/evidence/);
    expect(() => recordVerdict(store, { consumer: consumer.id, source, kind: "verify", commit: "not-a-sha", evidence: ["note"] }, "lee")).toThrow(/commit/);
    expect(() => recordVerdict(store, { consumer: consumer.id, source, kind: "not_affected" }, "lee")).toThrow(/why/);
    expect(() => recordVerdict(store, { consumer: consumer.id, source, kind: "withdraw" }, "lee")).toThrow(/withdraw/);
    expect(() => recordVerdict(store, { consumer: consumer.id, source, kind: "follow_up" }, "lee")).toThrow(/follows up/);
    expect(() => recordVerdict(store, { consumer: consumer.id, source, kind: "verify", evidence: ["x"], assumed: true }, "lee")).toThrow(/assumed/);

    const verified = recordVerdict(store, {
      consumer: consumer.identifier, source, kind: "verify", number: 2, commit: "a".repeat(40),
      evidence: ["https://ci.example.com/runs/42", producer.identifier],
    }, "lee");
    expect(verified).toMatchObject({ kind: "verify", consumerIssueId: consumer.id, number: 2, actor: "lee", assumed: false });
    const withdrawn = recordVerdict(store, { consumer: consumer.id, source, kind: "withdraw", supersedes: verified.id, reason: "Wrong run" }, "lee");
    expect(latestVerdict(store.db, consumer.id, own, producer.id)).toEqual(withdrawn);
    const elsewhere = store.createIssue({ title: "Other consumer" });
    expect(() => recordVerdict(store, { consumer: elsewhere.id, source, kind: "withdraw", supersedes: verified.id }, "lee")).toThrow(/superseded verdict/);
    expect(() => recordVerdict(store, { consumer: store.createIssue({ title: "Idea", kind: "idea" }).id, source, kind: "assessing" }, "lee"))
      .toThrow(/Only a ticket/);
  });
});
