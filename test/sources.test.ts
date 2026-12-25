import { readSourceRevision } from "../src/core/source-revisions.js";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { sourceRepositories } from "../src/core/source-repositories.js";
import { runCliAsync } from "./fixtures/contract-support.js";
import { startUiServer } from "../src/ui/server.js";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import * as hubReads from "../src/core/hub-read.js";
import { workspaceAttention } from "../src/core/attention.js";
import { applyToDatabase } from "../src/core/cloud/apply.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { moveIdentifier } from "../src/core/identifier-moves.js";
import { bumpSource, editSource, sourceView } from "../src/core/sources.js";
import { initWorkspace } from "../src/core/workspace.js";
import { ticketConnections } from "../src/core/coordination/connections.js";
import { pageRelations } from "../src/core/coordination/page-relations.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";

let fleet: Fleet;
const manual = { kind: "manual", name: "SDK surface" };
function setup() {
  const repo = randomUUID();
  fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
  const a = fleet.machine("a");
  const store = a.store;
  const flag = (value: boolean) => store.setSetting("labs.coordination", value, "sam", { via: "settings" });
  flag(true);
  const producer = store.createIssue({ title: "Publish SDK" });
  const consumer = store.createIssue({ title: "Use SDK" });
  const link = (id: string, ref = producer.id) => store.relation("set", { producer: ref, consumer: id, type: "contract" });
  const view = () => sourceView(store, producer.id);
  const edit = (input: unknown) => editSource(store, producer.id, input, "lee");
  const row = () => store.queue().effectiveQueue().rows.find(item => item.issueId === consumer.id)!;
  return { a, store, producer, consumer, link, edit, flag, row, view };
}
afterEach(() => { vi.unstubAllEnvs(); fleet.close(); });

it("holds new work until agreement, never conflates it with blockers and keeps active claims on revocation", () => {
  const { store, producer, consumer, link, edit, flag, row, view } = setup();
  const other = store.createIssue({ title: "Also uses SDK" });
  link(consumer.id);
  link(other.id);
  expect(view().usedBy).toHaveLength(2);
  expect(row()).toMatchObject({ eligibility: "blocked", reason: expect.stringContaining(producer.identifier) });
  expect(store.blockersOf(consumer.id)).toEqual([]);
  expect(() => store.checkoutIssue(consumer.id, "bot")).toThrow(/contract/i);
  expect(() => store.updateIssue(consumer.id, { status: "in_progress", assignee: "bot" })).toThrow(/contract/i);
  const declared = edit({ action: "set", definition: manual });
  expect(row().eligibility).toBe("blocked");
  const agreed = edit({ action: "agree", expected: declared.version });
  expect(agreed.source?.agreement).toMatchObject({ by: "lee" });
  expect(row().eligibility).toBe("eligible");
  expect(() => edit({ action: "revoke", reason: " " })).toThrow(/reason/i);
  expect(() => edit({ action: "revoke", expected: declared.version, reason: "stale" })).toThrow(/changed/i);
  store.checkoutIssue(other.id, "bot");
  edit({ action: "revoke", reason: "Breaking wire change" });
  flag(false);
  expect(() => edit({ action: "agree" })).toThrow(expect.objectContaining({ code: "feature_off" }));
  expect(row().eligibility).toBe("blocked");
  expect(() => store.checkoutIssue(consumer.id, "sam")).toThrow(/revoked/i);
  expect(store.checkoutIssue(other.id, "bot").checkoutAgent).toBe("bot");
  expect(() => store.checkoutIssue(other.id, "lee", ["in_progress"])).toThrow(/revoked/i);
  expect(() => store.checkoutIssue(other.id, "lee", undefined, { stealIfIdleSeconds: 1 })).toThrow(/revoked/i);
  const notices = () => workspaceAttention(store).filter(item => item.kind === "agreement_revoked");
  // One row per revoked source, subject its ticket, for the work that holds a claim on it.
  expect(notices()).toMatchObject([{ ref: producer.identifier, title: expect.stringMatching(/is no longer agreed$/),
    detail: expect.stringContaining(`${other.identifier} keeps its claim`), action: { verb: "open" },
    children: expect.arrayContaining([expect.objectContaining({ identifier: other.identifier, claimedBy: "bot" })]) }]);
  flag(true);
  edit({ action: "agree" });
  expect(notices()).toEqual([]);
  store.updateIssue(producer.id, { status: "cancelled" });
  expect(row().reason).toMatch(/cancelled/);
  expect(notices()).toMatchObject([{ ref: producer.identifier, detail: expect.stringContaining("cancelled") }]);
  expect(() => edit({ action: "agree" })).toThrow(/cancelled/);
});

it("reads across repositories by UUID, including reverse usage, and holds when the producer is unavailable", async () => {
  const { a, store, consumer, row, link } = setup();
  const lib = initWorkspace({ global: true, slug: "library" }).store;
  try {
    lib.setSetting("labs.coordination", true, "sam", { via: "settings" });
    const remote = lib.createIssue({ title: "Library" });
    link(consumer.id, remote.identifier);
    expect(sourceView(lib, remote.id).usedBy).toMatchObject([{ identifier: consumer.identifier, workspace: store.slug }]);
    expect(row().eligibility).toBe("blocked");
    editSource(lib, remote.id, { action: "agree", definition: manual }, "lee");
    moveIdentifier(lib.db, remote.id, "LIB-99");
    moveIdentifier(lib.db, lib.createIssue({ title: "Other" }).id, remote.identifier);
    expect(row().eligibility).toBe("eligible");
    const second = store.createIssue({ title: "Still waiting" });
    link(second.id, "LIB-99");
    store.checkoutIssue(second.id, "sam");
    editSource(lib, remote.id, { action: "revoke", reason: "Schema change" }, "lee");
    expect(row().eligibility).toBe("blocked");
    expect(workspaceAttention(store).filter(r => r.kind === "agreement_revoked")).toMatchObject([
      { ref: "LIB-99", detail: expect.stringContaining(`${second.identifier} keeps its claim`),
        children: expect.arrayContaining([expect.objectContaining({ identifier: second.identifier })]) },
    ]);
    fleet.prepare("other-home");
    expect(workspaceAttention(store).filter(r => r.kind === "agreement_revoked")).toEqual([]);
    expect(workspaceAttention(store, store.slug, { home: a.home })).toContainEqual(
      expect.objectContaining({ kind: "agreement_revoked", ref: "LIB-99" }));
    a.use();
    editSource(lib, remote.id, { action: "agree" }, "lee");
    await a.sync();
    const b = fleet.machine("b");
    await b.sync();
    expect(() => b.store.checkoutIssue(consumer.id, "sam")).toThrow(/not on this computer/i);
  } finally { lib.db.close(); }
});

it.each(["local", "remote"] as const)("replicates the whole record and settles competing agreements once for %s", async choice => {
  const { a, producer, consumer, edit, link, row } = setup();
  link(consumer.id);
  edit({ action: "agree", definition: manual });
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  expect(sourceView(b.store, producer.id).source?.agreement?.by).toBe("lee");
  editSource(b.store, producer.id, { action: "revoke", reason: "No API" }, "sam");
  a.use();
  edit({ action: "set", definition: { ...manual, name: "Updated" } });
  await a.sync(); await b.sync(); await a.sync();
  const [conflict] = listConflicts(a.db);
  expect(conflict).toMatchObject({ field: "source" });
  expect(row().eligibility).toBe("blocked");
  expect(() => resolveConflict(a.db, { id: conflict!.id, choice: "custom", value: {} })).toThrow(/source/i);
  if (choice === "local") {
    // Earlier builds recorded the local side as the raw SQLite string.
    a.db.prepare("UPDATE sync_conflicts SET local_value=json_quote(local_value) WHERE id=?").run(conflict!.id);
  }
  resolveConflict(a.db, { id: conflict!.id, choice });
  const decision = a.db.prepare("SELECT payload FROM sync_outbox WHERE entity='issue' AND entity_id=? ORDER BY client_seq DESC LIMIT 1")
    .get(producer.id) as { payload: string };
  expect(JSON.parse(decision.payload)).toMatchObject({ source: choice === "local" ? conflict!.localValue : conflict!.remoteValue });
  expect(JSON.parse(decision.payload)).not.toHaveProperty("collectionBases");
  await a.sync(); await b.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  expect(row().eligibility).toBe(choice === "local" ? "eligible" : "blocked");
  expect(conflict!.localValue).toMatchObject({ definition: { name: "Updated" } });
  for (const machine of [a, b, fresh]) {
    expect(sourceView(machine.store, producer.id).source).toEqual(sourceView(a.store, producer.id).source);
    expect(listConflicts(machine.db)).toEqual([]);
    expect(machine.db.prepare("SELECT 1 FROM sync_field_writes WHERE field='collectionBases'").get()).toBeUndefined();
  }
});

it("validates repo definitions, strips credentials and preserves attribution on edits", () => {
  const { edit, view } = setup();
  const paths = { name: "Schema", kind: "paths", repository: "git@GitHub.com:Team/SDK.git", paths: ["api/**"] };
  for (const repository of ["repos/sdk", "localhost/sdk", "http://127.0.0.1/team/sdk", "file:///private/sdk", "https://example.org/sdk?token=x"]) {
    expect(() => edit({ action: "set", definition: { ...paths, repository } })).toThrow(/source/i);
  }
  for (const path of ["/private/file", "../hidden", "src/../secret", "C:\\secrets", "~/local", ""]) {
    expect(() => edit({ action: "set", definition: { ...paths, paths: [path] } })).toThrow(/source/i);
  }
  const first = edit({ action: "agree", definition: paths });
  expect(first.source?.definition).toEqual({ ...paths, repository: "github.com/team/sdk" });
  const tags = { name: "Release", kind: "tags", repository: "https://token@example.org/Team/Repo.git", pattern: "v*", nextRelease: "v2" };
  edit({ action: "set", definition: tags });
  expect(view().source).toMatchObject({ definition: { ...tags, repository: "example.org/Team/Repo" }, agreement: first.source!.agreement });
});

it("shares agreement writes between CLI and HTTP, rejecting stale and malformed requests", async () => {
  const { a, link, producer, consumer, store, flag } = setup();
  link(consumer.id);
  const cli = (...args: string[]) => runCliAsync([...args, "--ws", store.slug, "--agent", "sam"], { STAPLE_HOME: a.home });
  const ref = producer.identifier;
  const set = await cli("source", "set", ref, "--name", "API", "--kind", "paths", "--repo", "github.com/org/sdk", "--path", "api/**", "--path", "docs/**", "--json");
  expect(set.status, set.stderr).toBe(0);
  const { version, source } = JSON.parse(set.stdout);
  expect(source.definition.paths).toEqual(["api/**", "docs/**"]);
  expect((await cli("contract", "agree", ref)).stdout).toContain("Agreed");
  expect((await cli("source", "show", ref)).stdout).toContain(consumer.identifier);
  expect((await cli("contract", "revoke", ref)).status).not.toBe(0);
  expect((await cli("contract", "revoke", ref, "-m", "Breaking change")).status).toBe(0);
  const ui = startUiServer({ port: 0, hub: true });
  try {
    await once(ui.server, "listening");
    const address = ui.server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const base = "http://127.0.0.1:" + address.port + "/api/";
    const headers = { "x-staple-token": ui.token, "content-type": "application/json" };
    const write = async (edit: object) => (await fetch(base + "source", { method: "POST", headers,
      body: JSON.stringify({ ws: store.slug, ref, actor: "lee", edit }) })).json();
    expect((await fetch(base + "source", { headers })).status).toBe(405);
    expect(await write({ action: "agree", expected: version })).toMatchObject({ code: "revision_conflict" });
    expect(await write({ action: "agree", definition: { ...manual, paths: ["x"] } })).toMatchObject({ code: "validation" });
    expect(await write({ action: "agree" })).toMatchObject({ state: "agreed", source: { agreement: { by: "lee" } } });
    expect(await write({ action: "set", definition: manual })).toMatchObject({ source: { definition: manual } });
    expect(await write({ action: "revoke", reason: "No schema" })).toMatchObject({ state: "revoked" });
    const detail = async (id: string) => (await fetch(base + "issue?ws=" + store.slug + "&ref=" + id, { headers })).json();
    flag(false);
    expect(await detail(ref)).toMatchObject({ producer: { state: "revoked", usedBy: [{ identifier: consumer.identifier }] } });
    expect(await detail(consumer.identifier)).toMatchObject({ contractHolds: [{ state: "revoked" }] });
    expect(await write({ action: "agree" })).toMatchObject({ code: "feature_off" });
    const unrelated = await detail(store.createIssue({ title: "Unrelated" }).identifier);
    expect(unrelated).not.toHaveProperty("producer");
    expect(unrelated).not.toHaveProperty("contractHolds");
  } finally { ui.close(); }
}, 30_000);

it.each([true, false])("keeps sequential source edits together across a peer title edit (legacy writer %s)", async legacy => {
  const { a, producer, edit } = setup();
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  a.use();
  edit({ action: "set", definition: manual });
  edit({ action: "agree" });
  b.use();
  b.store.updateIssue(producer.id, { title: "Changed title" });
  if (legacy) a.db.prepare("UPDATE sync_outbox SET payload=json_remove(payload,'$.collectionBases') WHERE entity='issue' AND entity_id=? AND acknowledged_seq IS NULL").run(producer.id);
  await a.sync(); await b.sync(); await a.sync();
  for (const machine of [a, b]) {
    expect(listConflicts(machine.db)).toEqual([]);
    expect(sourceView(machine.store, producer.id)).toMatchObject({ state: "agreed", title: "Changed title" });
  }
});

it("keeps the latest competing agreement from each device until one choice is made", async () => {
  const { a, producer, edit } = setup();
  edit({ action: "agree", definition: manual });
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  a.use();
  edit({ action: "set", definition: { ...manual, name: "New name" } });
  edit({ action: "revoke", reason: "Changed" });
  b.use();
  editSource(b.store, producer.id, { action: "set", definition: { kind: "outcome", name: "Pull request" } }, "sam");
  await a.sync(); await b.sync(); await a.sync();
  const [proposal] = listConflicts(a.db);
  expect(proposal).toMatchObject({ field: "source", localValue: { revocation: { reason: "Changed" } }, remoteValue: { definition: { name: "Pull request" } } });
  expect(listConflicts(b.db)).toMatchObject([{ id: proposal!.id, remoteValue: { revocation: { reason: "Changed" } } }]);
  resolveConflict(b.db, { id: proposal!.id, choice: "remote" });
  await b.sync(); await a.sync();
  expect(sourceView(a.store, producer.id).state).toBe("revoked");
  expect(sourceView(b.store, producer.id).state).toBe("revoked");
});

it("records an explicit override and names contracts separately in inbox and wait", async () => {
  const { a, store, link, consumer, producer } = setup();
  link(consumer.id);
  const cli = (...args: string[]) => runCliAsync([...args, "--ws", store.slug], { STAPLE_HOME: a.home });
  expect((await cli("inbox")).stdout).toContain("Contract " + producer.identifier);
  const wait = await cli("wait", consumer.identifier, "--timeout", "1", "--json");
  expect(wait.status).not.toBe(0);
  expect(wait.stderr + wait.stdout).toContain("Contract " + producer.identifier);
  store.checkoutIssue(consumer.id, "sam", undefined, { overrideReason: "Prototype" });
  expect(workspaceAttention(store).filter(row => row.kind === "agreement_revoked")).toEqual([]);
  expect(store.listEvents().find(event => event.kind === "contract_overridden")?.payload).toMatchObject({ reason: "Prototype" });
});

it("offers only portable repository names, with no credentials, paths or included config", async () => {
  const { a } = setup();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: a.dir, stdio: "ignore" });
  git("init", "-q");
  git("remote", "add", "origin", "https://user:password@example.org/Specs/API.git");
  git("remote", "add", "clone", "git@github.com:Org/Repo.git");
  git("remote", "add", "relative", "siblings/private-repo");
  git("remote", "add", "dotted", "siblings.local/private-repo");
  git("remote", "add", "private", "/home/person/code");
  git("config", "--file", "extra", "remote.extra.url", "https://example.org/private/repo");
  git("config", "include.path", "../extra");
  expect(await sourceRepositories()).toEqual(["example.org/Specs/API", "github.com/org/repo"]);
});

it("rejects ideas and unreadable source records, and leaves repeated declarations untouched", () => {
  const { store, edit, view, row, producer, link, consumer } = setup();
  expect(() => editSource(store, store.plan().capture({ title: "Next" }, "sam").id,
    { action: "set", definition: manual }, "sam")).toThrow(/idea/i);
  expect(() => edit({ action: "agree" })).toThrow(/declare/i);
  expect(() => edit({ action: "revoke", reason: "No" })).toThrow(/active agreement/i);
  const registered = edit({ action: "set", definition: manual });
  expect(edit({ action: "set", definition: manual })).toEqual(registered);
  expect(() => store.plan().convertTicket(producer.id, "sam")).toThrow(/source/i);
  link(consumer.id);
  store.db.prepare("UPDATE issues SET source = ? WHERE id = ?").run(JSON.stringify({ agreement: { by: "sam" } }), producer.id);
  expect(view().unsupported).toBe(true);
  expect(row().eligibility).toBe("blocked");
  expect(() => edit({ action: "set", definition: manual })).toThrow(/update Staple/);
});

it("honors a synced claim that arrives before its active status", () => {
  const { store, consumer, link, edit } = setup();
  link(consumer.id);
  edit({ action: "agree", definition: manual });
  expect(applyToDatabase(store.db, {
    entity: "lease", entityId: consumer.id, verb: "create", actor: "bot", deviceId: "peer",
    opId: randomUUID(), at: new Date().toISOString(),
    payload: { holder: "bot", fencingToken: 1, serverExpiresAt: new Date(Date.now() + 60_000).toISOString() },
  })).toBe(true);
  edit({ action: "revoke", reason: "Review the wire format" });
  expect(store.updateIssue(consumer.id, { status: "in_progress", assignee: "bot" }, "bot").checkoutAgent).toBe("bot");
});

it("lets released work finish review but requires agreement to start again", () => {
  const { store, consumer, producer, link, edit, view, row } = setup();
  link(consumer.id);
  store.updateIssue(producer.id, { status: "done" });
  expect(row().reason).toContain("not agreed yet");
  edit({ action: "agree", definition: manual });
  store.checkoutIssue(consumer.id, "bot");
  store.updateIssue(consumer.id, { status: "in_review" }, "bot");
  expect(view().usedBy[0]).toMatchObject({ category: "review", claimedBy: null });
  edit({ action: "revoke", reason: "API changed" });
  expect(workspaceAttention(store).filter(r => r.kind === "agreement_revoked")).toEqual([]);
  expect(() => store.updateIssue(consumer.id, { status: "in_progress", assignee: "bot" }, "bot")).toThrow(/revoked/);
  expect(() => store.checkoutIssue(consumer.id, "bot", ["in_review"])).toThrow(/revoked/);
  expect(store.updateIssue(consumer.id, { status: "done" }, "bot").status).toBe("done");
});

it("distinguishes an unknown producer status from a malformed source and refuses ineffective agreement", () => {
  const { store, consumer, producer, link, edit, row, view } = setup();
  link(consumer.id);
  edit({ action: "set", definition: manual });
  store.db.prepare("UPDATE issues SET status='missing' WHERE id=?").run(producer.id);
  expect(view().unsupported).toBe(false);
  expect(row().reason).toMatch(/status/);
  expect(() => edit({ action: "agree" })).toThrow(/status/);
  expect(view().source?.agreement).toBeNull();
});

it("wakes wait when only a foreign producer commits an agreement", async () => {
  const { a, store, consumer, link } = setup();
  const lib = initWorkspace({ global: true, slug: "lib" }).store;
  try {
    lib.setSetting("labs.coordination", true, "sam", { via: "settings" });
    const remote = lib.createIssue({ title: "API" });
    link(consumer.id, remote.identifier);
    const waitForConsumer = () => runCliAsync(["wait", consumer.identifier, "--ws", store.slug, "--timeout", "6", "--interval", "50", "--json"],
      { STAPLE_HOME: a.home });
    const [answer] = await Promise.all([
      waitForConsumer(),
      delay(1000).then(() => editSource(lib, remote.id, { action: "agree", definition: manual }, "sam")),
    ]);
    expect(answer.status, answer.stderr).toBe(0);
    expect(JSON.parse(answer.stdout).waitedMs).toBeGreaterThan(0);
  } finally { lib.db.close(); }
}, 15_000);

it("reuses hub detail connections and resolves a foreign producer once per inbox", async () => {
  const { store, consumer, link } = setup();
  const lib = initWorkspace({ global: true, slug: "lib" });
  const ui = startUiServer({ port: 0, hub: true });
  const reads = vi.spyOn(hubReads, "openReadOnly");
  try {
    await once(ui.server, "listening");
    const remote = lib.store.createIssue({ title: "API" });
    link(consumer.id, remote.identifier);
    const blank = store.createIssue({ title: "No links" });
    const address = ui.server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const url = "http://127.0.0.1:" + address.port + "/api/issue?ws=" + store.slug + "&ref=" + blank.identifier;
    reads.mockClear();
    expect((await fetch(url, { headers: { "x-staple-token": ui.token } })).status).toBe(200);
    expect(reads).not.toHaveBeenCalledWith(lib.dbPath);
    reads.mockClear();
    store.inbox();
    expect(reads.mock.calls.filter(([path]) => path === lib.dbPath)).toHaveLength(1);
  } finally {
    reads.mockRestore();
    ui.close();
    lib.store.db.close();
  }
});

it("records manual bumps through CLI and HTTP, validates the source, and replays notes on a peer", async () => {
  const { a, store, edit, flag, producer } = setup();
  const ref = producer.identifier;
  expect(() => bumpSource(store, ref, "new", "sam")).toThrow(/manual/i);
  edit({ action: "set", definition: manual });
  flag(false);
  expect(() => bumpSource(store, ref, "new", "sam")).toThrow(expect.objectContaining({ code: "feature_off" }));
  flag(true);
  expect(() => bumpSource(store, ref, "  ", "sam")).toThrow(/note/i);
  const cli = (...args: string[]) => runCliAsync(["source", ...args, "--ws", store.slug, "--agent", "sam", "--json"], { STAPLE_HOME: a.home });
  // Establish a peer before the bumps. Snapshot hydration has no event log.
  await a.sync();
  const peer = fleet.machine("peer");
  await peer.sync();
  a.use();
  // Fleet binds its store directly. The CLI and server open independent connections.
  vi.stubEnv("STAPLE_DEVICE_ID", a.deviceId);
  const first = await cli("bump", ref, "-m", "New API");
  expect(first.status, first.stderr).toBe(0);
  expect(JSON.parse(first.stdout)).toMatchObject({ number: 1 });
  const ui = startUiServer({ port: 0, hub: true });
  try {
    await once(ui.server, "listening");
    const address = ui.server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const base = "http://127.0.0.1:" + address.port + "/api/sources/";
    const headers = { "x-staple-token": ui.token, "content-type": "application/json" };
    expect((await fetch(base + "bump", { headers })).status).toBe(405);
    const response = await fetch(base + "bump", { method: "POST", headers, body: JSON.stringify({ ws: store.slug, ref, message: "Revised", actor: "lee" }) });
    expect(await response.json()).toMatchObject({ number: 2 });
    const history = [{ number: 1, actor: "sam", message: "New API" }, { number: 2, actor: "lee", message: "Revised" }];
    expect(JSON.parse((await cli("show", ref)).stdout).revision).toMatchObject({ number: 2, history });
    vi.unstubAllEnvs();
    await a.sync();
    await peer.sync();
    expect(await readSourceRevision(peer.store, producer.id)).toMatchObject({ number: 2, history });
  } finally { ui.close(); }
}, 15_000);

it("names a voided ticket at neither end of a contract, and calls neither end missing", () => {
  const { a, store, producer, consumer, link, view } = setup();
  const kept = store.createIssue({ title: "Also uses SDK" });
  link(consumer.id);
  link(kept.id);
  const other = initWorkspace({ global: true, slug: "fds" }).store;
  const [far, near] = [other.createIssue({ title: "Far blocker" }), other.createIssue({ title: "Far consumer" })];
  const own = readStoredRepositoryId(store.db)!;
  const foreign = readStoredRepositoryId(other.db)!;
  const edge = (db: typeof store.db, id: string, local: string, repository: string, issue: { id: string; identifier: string }, type: string) =>
    db.prepare(`INSERT INTO foreign_relations (id, local_issue_id, other_repository_id, other_issue_id, other_identifier, type, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'sam', '2026-11-01T00:00:00.000Z')`).run(id, local, repository, issue.id, issue.identifier, type);
  edge(store.db, "far-blocks", consumer.id, foreign, far, "blocks");
  edge(other.db, "near-uses", near.id, own, producer, "contract");
  const incoming = () => ticketConnections(store, consumer.id, [{ store, dbPath: a.dbPath }]).incoming.map((row) => row.identifier).sort();
  const outgoing = () => ticketConnections(store, producer.id, [{ store, dbPath: a.dbPath }]).outgoing.map((row) => row.identifier).sort();
  const usedBy = () => view().usedBy.map((row) => row.identifier).sort();
  const index = () => pageRelations(store, new Map(), new Map([[own, new Set([consumer.id, kept.id])]]));
  const uses = () => { const read = index(); return read.uses.get(read.ticket(own, kept.id)!)?.map((row) => row.identifier) ?? []; };
  try {
    expect(incoming()).toEqual([far.identifier, producer.identifier].sort());
    expect(outgoing()).toEqual([consumer.identifier, kept.identifier, near.identifier].sort());
    expect(usedBy()).toEqual(outgoing());
    expect(uses()).toEqual([producer.identifier]);
    const voided = (db: typeof store.db, id: string) =>
      db.prepare("UPDATE issues SET status = 'cancelled', voided_at = '2026-12-01T00:00:00.000Z', void_root = id WHERE id = ?").run(id);
    voided(store.db, consumer.id);
    voided(other.db, near.id);
    expect(outgoing()).toEqual([kept.identifier]);
    expect(usedBy()).toEqual([kept.identifier]);
    voided(store.db, producer.id);
    voided(other.db, far.id);
    expect(incoming()).toEqual([]);
    expect(uses()).toEqual([]);
  } finally {
    other.db.close();
  }
});
