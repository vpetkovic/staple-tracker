import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/core/workspace.js";
import { Hub } from "../src/core/hub.js";
import { moveIdentifier, withRenumberAcknowledged } from "../src/core/identifier-moves.js";
import { readStoredRepositoryId, repositoryManifestPath, workspaceIdentityDir, writeStoredRepositoryId } from "../src/core/repo-identity.js";
import { readTypedEdges } from "../src/core/cloud/coordination.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";
import { SurfaceAutoSync } from "../src/core/cloud/auto-triggers.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";
import { cleanEnv, runCliAsync } from "./fixtures/contract-support.js";
import { once } from "node:events";
import { startUiServer } from "../src/ui/server.js";

const repo = randomUUID();
let fleet: Fleet;
let hub: Hub;
const workspaces: ReturnType<typeof initWorkspace>[] = [];
afterEach(() => {
  for (const ws of workspaces.splice(0)) ws.store.db.close();
  hub.close();
  fleet.close();
});

function setup() {
  fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
  const a = fleet.machine("a");
  const remote = initWorkspace({ global: true, slug: "lib" });
  workspaces.push(remote);
  hub = Hub.open();
  const store = a.store;
  const x = store.createIssue({ title: "Consumer" });
  const y = store.createIssue({ title: "Local producer" });
  const z = remote.store.createIssue({ title: "Foreign producer" });
  const enable = () => store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  return { a, store, remote: remote.store, remotePath: remote.dbPath, x, y, z, enable };
}
const cycle = expect.objectContaining({ code: "cycle" });
const conflict = expect.objectContaining({ code: "conflict" });

it("checks without writing, preserves existing blockers and changes a pair only by explicit request", () => {
  const { store, x, y, enable } = setup();
  const pair = { producer: y.id, consumer: x.id, type: "contract" } as const;
  expect(() => store.relation("set", pair, "sam")).toThrow(expect.objectContaining({ code: "feature_off" }));
  enable();
  const other = store.createIssue({ title: "Keep" });
  store.setBlockedBy(x.id, [other.id]);
  const before = store.db.prepare("SELECT total_changes() AS n").get();
  expect(store.relation("check", pair)).toMatchObject({ existing: null, changed: false });
  expect(store.db.prepare("SELECT total_changes() AS n").get()).toEqual(before);
  expect(store.relation("set", pair, "sam")).toMatchObject({ changed: true });
  expect(store.relation("set", pair, "lee")).toMatchObject({ changed: false, existing: "contract" });
  expect(readTypedEdges(store.db, x.id)).toMatchObject([{ issueId: y.id, type: "contract", createdBy: "sam" }]);
  expect(() => store.setBlockedBy(x.id, [y.id])).toThrow(conflict);
  const blocks = { ...pair, type: "blocks" } as const;
  expect(store.relation("check", blocks).existing).toBe("contract");
  expect(() => store.relation("set", blocks)).toThrow(conflict);
  store.relation("set", { ...blocks, replace: "contract" });
  expect(store.blockersOf(x.id).map(r => r.id).sort()).toEqual([other.id, y.id].sort());
  expect(readTypedEdges(store.db, x.id)).toEqual([]);
  expect(() => store.relation("remove", pair)).toThrow(conflict);
  store.relation("remove", blocks);
  expect(store.blockersOf(x.id).map(r => r.id)).toEqual([other.id]);
  expect(() => store.relation("remove", blocks)).toThrow(expect.objectContaining({ code: "not_found" }));
});

it("checks local gates through contracts even for old blocker writes and excludes may-affect", () => {
  const { store, x, y, enable } = setup();
  enable();
  const pair = { producer: x.id, consumer: y.id };
  store.relation("set", { ...pair, type: "contract" });
  expect(() => store.setBlockedBy(x.id, [y.id])).toThrow(cycle);
  expect(() => store.relation("set", { producer: y.id, consumer: x.id, type: "contract" })).toThrow(cycle);
  store.relation("set", { producer: y.id, consumer: x.id, type: "may-affect" });
  expect(store.blockersOf(x.id)).toEqual([]);
  expect(() => store.relation("set", { ...pair, consumer: x.id, type: "may-affect" })).toThrow(cycle);
  expect(() => store.relation("set", { ...pair, consumer: store.plan().capture({ title: "Later" }, "sam").id, type: "blocks" })).toThrow(/idea/i);
});

it("walks local, portable and legacy gates in either direction, even after producer number reuse", () => {
  const { store, remote, x, y, z, enable } = setup();
  enable();
  remote.setSetting("labs.coordination", true, "sam", { via: "settings" });
  store.relation("set", { producer: z.identifier, consumer: x.id, type: "contract" });
  store.setBlockedBy(y.id, [x.id]);
  moveIdentifier(remote.db, z.id, "LIB-41");
  const current = remote.createIssue({ title: "New" });
  moveIdentifier(remote.db, current.id, z.identifier);
  const reverse = { producer: y.identifier, consumer: z.id, type: "blocks" } as const;
  expect(() => remote.relation("check", reverse)).toThrow(cycle);
  expect(() => remote.relation("set", reverse)).toThrow(cycle);
  expect(() => hub.addCrossLink(y.identifier, "LIB-41")).toThrow(cycle);
  remote.relation("set", { ...reverse, consumer: current.id });
  expect(() => hub.addCrossLink(z.identifier, y.identifier)).toThrow(conflict);
  expect(() => withRenumberAcknowledged(true, () => hub.addCrossLink(z.identifier, y.identifier))).toThrow(cycle);
  store.setBlockedBy(y.id, []);
  hub.addCrossLink(y.identifier, "LIB-41");
  expect(() => store.setBlockedBy(y.id, [x.id])).toThrow(cycle);
  expect(() => store.relation("set", { producer: x.id, consumer: y.id, type: "contract" })).toThrow(cycle);
  expect(hub.listCrossLinks()).toHaveLength(1);
});

it("keeps the legacy hub gate in place and prevents a second gate in either write order", () => {
  const { store, x, y, z, enable } = setup();
  enable();
  hub.addCrossLink(z.identifier, x.identifier);
  const pair = { producer: z.identifier, consumer: x.id, type: "contract" } as const;
  expect(() => store.relation("set", pair)).toThrow(conflict);
  expect(hub.listCrossLinks()).toHaveLength(1);
  store.relation("set", { ...pair, consumer: y.id });
  expect(() => hub.addCrossLink(z.identifier, y.identifier)).toThrow(conflict);
  expect(hub.listCrossLinks()).toHaveLength(1);
});

it("syncs a portable edge from the consumer alone and removes it without a remote database", async () => {
  const { a, store, remote, x, z, enable } = setup();
  enable();
  const pair = { producer: z.identifier, consumer: x.id, type: "blocks" } as const;
  store.relation("set", pair, "sam");
  expect(hub.listCrossLinks()).toEqual([]);
  expect(readTypedEdges(remote.db, z.id)).toEqual([]);
  const edges = readTypedEdges(a.db, x.id);
  expect(edges).toMatchObject([{ type: "blocks", repositoryId: readStoredRepositoryId(remote.db), issueId: z.id, identifier: z.identifier, createdBy: "sam" }]);
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  expect(readTypedEdges(b.db, x.id)).toEqual(edges);
  b.store.relation("remove", { ...pair, producer: z.id });
  await b.sync();
  await a.sync();
  expect(readTypedEdges(a.db, x.id)).toEqual([]);
});

it("retains both offline edits until resolution and converges on a fresh device", async () => {
  const { a, store, x, y, z, enable } = setup();
  enable();
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  a.use();
  store.relation("set", { producer: z.identifier, consumer: x.id, type: "contract" });
  b.use();
  b.store.relation("set", { producer: y.id, consumer: x.id, type: "may-affect" });
  await a.sync();
  await b.sync();
  await a.sync();
  const conflicts = listConflicts(a.db);
  expect(conflicts).toMatchObject([{ entity: "relation", field: "typed", localValue: [{ issueId: z.id }], remoteValue: [{ issueId: y.id }] }]);
  const id = conflicts[0]!.id;
  expect(() => resolveConflict(a.db, { id, choice: "custom", value: [{}] })).toThrow(/relation/i);
  resolveConflict(a.db, { id, choice: "local" });
  await a.sync();
  await b.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const machine of [a, b, fresh]) {
    expect(readTypedEdges(machine.db, x.id)).toMatchObject([{ issueId: z.id }]);
    expect(listConflicts(machine.db)).toEqual([]);
  }
});

it("uses producer then consumer in the CLI and shares check, set and remove over HTTP", async () => {
  const { a, remote, x, z, enable } = setup();
  enable();
  const args = ["link", z.identifier, x.identifier, "--type", "contract", "--json"];
  const cli = (...extra: string[]) => runCliAsync([...args, ...extra], { STAPLE_HOME: a.home, NODE_NO_WARNINGS: "1" });
  const result = await cli();
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ producer: z.identifier, consumer: x.identifier, changed: true });
  const sync = vi.spyOn(SurfaceAutoSync.prototype, "postWrite").mockImplementation(() => {});
  const ui = startUiServer({ port: 0, hub: true });
  try {
    await once(ui.server, "listening");
    const address = ui.server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const url = "http://127.0.0.1:" + address.port + "/api/relations/";
    const post = async (action: string, data: object = {}) => (await fetch(url + action, {
      method: "POST", headers: { "x-staple-token": ui.token, "content-type": "application/json" },
      body: JSON.stringify({ ws: a.store.slug, producer: z.identifier, consumer: x.identifier, type: "may-affect", ...data }),
    })).json();
    expect((await fetch(url + "set", { headers: { "x-staple-token": ui.token } })).status).toBe(405);
    expect(await post("check")).toMatchObject({ existing: "contract", changed: false });
    expect(sync).not.toHaveBeenCalled();
    expect((await fetch(url + "unknown", { method: "POST", headers: { "x-staple-token": ui.token } })).status).toBe(404);
    expect(await post("set", { replace: "contract" })).toMatchObject({ changed: true });
    expect(sync).toHaveBeenCalledWith(a.store.slug);
    expect(await post("remove")).toMatchObject({ changed: true });
    moveIdentifier(remote.db, z.id, "LIB-41");
    const replacement = remote.createIssue({ title: "Replacement" });
    moveIdentifier(remote.db, replacement.id, z.identifier);
    expect(await post("check")).toMatchObject({ code: "conflict" });
    expect(await post("check", { acknowledgeRenumber: true })).toMatchObject({ issueId: replacement.id });
    expect(await post("check")).toMatchObject({ code: "conflict" });
    expect(await post("set", { type: "anything" })).toMatchObject({ code: "validation" });
    expect(await post("set", { producer: null })).toMatchObject({ code: "validation" });
    expect(readTypedEdges(a.db, x.id)).toEqual([]);
  } finally {
    sync.mockRestore();
    ui.close();
  }
}, 30_000);

it.each(["local", "remote"] as const)("keeps one gate for a hard blocker racing a contract, then settles %s", async (choice) => {
  const { a, store, x, y, enable } = setup();
  enable();
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  a.use();
  store.relation("set", { producer: y.id, consumer: x.id, type: "contract" }, "sam");
  b.use();
  b.store.setBlockedBy(x.id, [y.id], "lee");
  await a.sync();
  await b.sync();
  await a.sync();
  for (const device of [a, b]) {
    expect(device.store.blockersOf(x.id).length + readTypedEdges(device.db, x.id).length).toBe(1);
    expect(listConflicts(device.db)).toMatchObject([{ entity: "relation", field: "gates" }]);
  }
  const pending = listConflicts(a.db)[0]!;
  expect(() => resolveConflict(a.db, { id: pending.id, choice: "custom", value: pending.localValue })).toThrow(/local or remote/);
  const prior = readTypedEdges(a.db, x.id);
  a.db.prepare("DELETE FROM meta WHERE key = 'sync_applier_version'").run();
  expect((await a.sync()).caughtUp).not.toBeNull();
  expect(readTypedEdges(a.db, x.id)).toEqual(prior);
  const paused = fleet.machine("before-resolution");
  await paused.sync();
  expect(paused.store.blockersOf(x.id).map(r => r.id)).toEqual([y.id]);
  expect(readTypedEdges(paused.db, x.id)).toEqual([]);
  resolveConflict(a.db, { id: listConflicts(a.db)[0]!.id, choice });
  await a.sync();
  await b.sync();
  await a.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  await paused.sync();
  for (const device of [a, b, paused, fresh]) {
    expect(device.store.blockersOf(x.id).map(r => r.id)).toEqual(choice === "local" ? [] : [y.id]);
    expect(readTypedEdges(device.db, x.id).map(r => r.type)).toEqual(choice === "local" ? ["contract"] : []);
    expect(listConflicts(device.db)).toEqual([]);
  }
});

it("checks a new child edge against a path that leaves and returns to the workspace", () => {
  const { store, x, y, z, enable } = setup();
  enable();
  hub.addCrossLink(x.identifier, z.identifier);
  store.relation("set", { producer: z.identifier, consumer: y.id, type: "contract" });
  expect(() => store.createChild(x.id, { title: "Loop", blockedBy: [y.id], blockParentUntilDone: true })).toThrow(cycle);
});

it("syncs a switch from a blocker to a contract as one operation and keeps unrelated blockers", async () => {
  const { a, store, x, y, enable } = setup();
  enable();
  const other = store.createIssue({ title: "Other" });
  store.setBlockedBy(x.id, [y.id, other.id], "sam");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  a.use();
  store.relation("set", { producer: y.id, consumer: x.id, type: "contract", replace: "blocks" }, "lee");
  await a.sync();
  await b.sync();
  const ops = fleet.server.ops.filter(op => op.entity === "relation" && op.entityId === x.id);
  expect(ops).toHaveLength(2);
  expect(ops[1]!.payload).toMatchObject({ typed: [{ issueId: y.id, type: "contract" }], blockedBy: [other.id] });
  expect(b.store.blockersOf(x.id).map(r => r.id)).toEqual([other.id]);
  expect(readTypedEdges(b.db, x.id)).toMatchObject([{ issueId: y.id, type: "contract", createdBy: "lee" }]);
});

it("rejects stale replacements and leaves existing links intact when coordination is off", () => {
  const { store, x, z, enable } = setup();
  enable();
  const pair = { producer: z.identifier, consumer: x.id, type: "may-affect" } as const;
  store.relation("set", pair);
  const original = readTypedEdges(store.db, x.id);
  expect(() => store.relation("set", { ...pair, type: "contract", replace: "blocks" })).toThrow(conflict);
  store.resetSetting("labs.coordination", "sam", { via: "settings" });
  expect(() => store.relation("remove", pair)).toThrow(expect.objectContaining({ code: "feature_off" }));
  expect(store.relation("check", pair)).toMatchObject({ existing: "may-affect", changed: false });
  expect(readTypedEdges(store.db, x.id)).toEqual(original);
});

it("does not confuse unrelated hard blockers with concurrent contract edits", async () => {
  const { a, store, x, y, z, enable } = setup();
  enable();
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  a.use();
  store.relation("set", { producer: z.identifier, consumer: x.id, type: "contract" });
  b.use();
  b.store.setBlockedBy(x.id, [y.id]);
  await a.sync();
  await b.sync();
  await a.sync();
  for (const device of [a, b]) {
    expect(device.store.blockersOf(x.id).map(r => r.id)).toEqual([y.id]);
    expect(readTypedEdges(device.db, x.id)).toMatchObject([{ issueId: z.id }]);
    expect(listConflicts(device.db)).toEqual([]);
  }
});

it("checks the owning database even when both numbers still use its former prefix", () => {
  const { store, x, y, enable } = setup();
  enable();
  moveIdentifier(store.db, x.id, "OLD-41");
  moveIdentifier(store.db, y.id, "OLD-42");
  store.setBlockedBy(x.id, [y.id]);
  expect(() => store.setBlockedBy(y.id, [x.id])).toThrow(cycle);
  expect(() => store.relation("set", { producer: x.id, consumer: y.id, type: "contract" })).toThrow(cycle);
  expect(store.blockersOf(y.id)).toEqual([]);
});

it("distinguishes the same two numbers in different repositories", () => {
  const { store, remote, x, y, z, enable } = setup();
  enable();
  const second = remote.createIssue({ title: "Other" });
  moveIdentifier(store.db, x.id, z.identifier);
  moveIdentifier(store.db, y.id, second.identifier);
  remote.setBlockedBy(z.id, [second.id]);
  store.setBlockedBy(y.id, [x.id]);
  expect(store.blockersOf(y.id).map(r => r.id)).toEqual([x.id]);
});

it("walks a portable edge back to an unregistered local producer through its UUID", () => {
  const { store, remote, x, y, z, enable } = setup();
  enable();
  remote.setSetting("labs.coordination", true, "sam", { via: "settings" });
  remote.relation("set", { producer: x.identifier, consumer: z.id, type: "contract" });
  store.relation("set", { producer: z.identifier, consumer: y.id, type: "contract" });
  hub.unregister(store.slug);
  moveIdentifier(store.db, x.id, "OLD-7");
  expect(() => store.setBlockedBy(x.id, [y.id])).toThrow(cycle);
});

it("honors STAPLE_DB without a hub and refuses an unverified implicit consumer", async () => {
  const { store, a, x, y, enable } = setup();
  enable();
  const args = ["link", y.identifier, x.identifier, "--type", "contract", "--json"];
  const result = await runCliAsync(args, { STAPLE_HOME: a.home + "/empty", STAPLE_DB: a.dbPath });
  expect(result.status, result.stderr).toBe(0);
  expect(readTypedEdges(a.db, x.id)).toMatchObject([{ issueId: y.id }]);
  hub.recordRepositoryId(store.slug, randomUUID());
  const stale = await runCliAsync([...args, "--remove"], { STAPLE_HOME: a.home });
  expect(stale.status).not.toBe(0);
  expect(readTypedEdges(a.db, x.id)).toMatchObject([{ issueId: y.id }]);
}, 30_000);

it("rejects ideas on both ends of an advisory dependency", () => {
  const { store, x, enable } = setup();
  enable();
  const idea = store.plan().capture({ title: "Later" }, "sam");
  for (const [producer, consumer] of [[idea.id, x.id], [x.id, idea.id]]) {
    expect(() => store.relation("set", { producer, consumer, type: "may-affect" })).toThrow(/idea/i);
  }
});

it("refuses to treat another registration of the same repository as a foreign producer", () => {
  const { store, remote, x, z, enable } = setup();
  enable();
  writeStoredRepositoryId(store.db, readStoredRepositoryId(remote.db)!);
  expect(() => store.relation("set", { producer: z.identifier, consumer: x.id, type: "contract" })).toThrow(/local number/);
  expect(readTypedEdges(store.db, x.id)).toEqual([]);
});

it("refuses ambiguous offline UUID removal and preserves both links", () => {
  const { store, x, y, enable } = setup();
  enable();
  store.relation("set", { consumer: x.id, producer: y.id, type: "contract" });
  store.db.prepare(`INSERT INTO foreign_relations
    (id,local_issue_id,other_repository_id,other_issue_id,other_identifier,type,created_at)
    VALUES (?,?,?,?,'EXT-7','contract',?)`).run(randomUUID(), x.id, randomUUID(), y.id, new Date().toISOString());
  expect(() => store.relation("remove", { producer: y.id, consumer: x.id, type: "contract" })).toThrow(conflict);
  expect(readTypedEdges(store.db, x.id)).toHaveLength(2);
});

it("changes just the gate when an older blocker and an advisory link coexist", () => {
  const { store, x, y, enable } = setup();
  enable();
  const pair = { consumer: x.id, producer: y.id };
  store.relation("set", { ...pair, type: "may-affect" });
  store.setBlockedBy(x.id, [y.id]);
  store.relation("set", { ...pair, type: "contract", replace: "blocks" });
  expect(store.blockersOf(x.id)).toEqual([]);
  expect(readTypedEdges(store.db, x.id).map(r => r.type)).toEqual(["contract", "may-affect"]);
  store.relation("remove", { ...pair, type: "may-affect" });
  expect(readTypedEdges(store.db, x.id).map(r => r.type)).toEqual(["contract"]);
});

it("follows legacy hub blockers through a workspace without a recorded repository ID", () => {
  const { store, remote, x, y, z } = setup();
  const other = remote.createIssue({ title: "Bridge" });
  hub.addCrossLink(x.identifier, z.identifier);
  remote.setBlockedBy(other.id, [z.id]);
  hub.addCrossLink(other.identifier, y.identifier);
  hub.recordRepositoryId(remote.slug, null);
  expect(() => store.setBlockedBy(x.id, [y.id])).toThrow(cycle);
});

it("settles a concurrent advisory edit and contract-to-blocker switch with one shared decision", async () => {
  const { a, store, x, y, enable } = setup();
  enable();
  const other = store.createIssue({ title: "Advisory" });
  const pair = { producer: y.id, consumer: x.id };
  store.relation("set", { ...pair, type: "contract" });
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  a.use();
  store.relation("set", { producer: other.id, consumer: x.id, type: "may-affect" });
  b.use();
  b.store.relation("set", { ...pair, type: "blocks", replace: "contract" });
  await a.sync();
  await b.sync();
  await a.sync();
  const [pending] = listConflicts(a.db);
  expect(pending).toMatchObject({ field: "gates", localValue: { blockedBy: [] }, remoteValue: { blockedBy: [y.id] } });
  expect(listConflicts(b.db)).toMatchObject([{ id: pending!.id, field: "gates" }]);
  resolveConflict(a.db, { id: pending!.id, choice: "local" });
  await a.sync();
  await b.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const device of [a, b, fresh]) {
    expect(listConflicts(device.db)).toEqual([]);
    expect(device.store.blockersOf(x.id)).toEqual([]);
    expect(readTypedEdges(device.db, x.id).map(edge => edge.type).sort()).toEqual(["contract", "may-affect"]);
  }
});

it("keeps both blockers when a concurrent switch to a contract is declined", async () => {
  const { a, store, x, y, enable } = setup();
  enable();
  const other = store.createIssue({ title: "Another prerequisite" });
  store.setBlockedBy(x.id, [y.id]);
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  a.use();
  store.relation("set", { producer: y.id, consumer: x.id, type: "contract", replace: "blocks" });
  b.use();
  b.store.setBlockedBy(x.id, [y.id, other.id]);
  await a.sync();
  await b.sync();
  await a.sync();
  const [pending] = listConflicts(a.db);
  expect(pending).toMatchObject({ field: "gates" });
  expect(listConflicts(b.db)).toMatchObject([{ id: pending!.id, field: "gates" }]);
  resolveConflict(a.db, { id: pending!.id, choice: "remote" });
  await a.sync();
  await b.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const device of [a, b, fresh]) {
    expect(listConflicts(device.db)).toEqual([]);
    expect(device.store.blockersOf(x.id).map(r => r.id).sort()).toEqual([y.id, other.id].sort());
    expect(readTypedEdges(device.db, x.id)).toEqual([]);
  }
});

it("skips a broken manifest while still detecting cycles through known hub links", () => {
  const { store, x, y, z, remotePath } = setup();
  hub.addCrossLink(x.identifier, z.identifier);
  hub.addCrossLink(z.identifier, y.identifier);
  writeFileSync(repositoryManifestPath(workspaceIdentityDir(remotePath)), "{broken");
  const other = store.createIssue({ title: "Unrelated" });
  store.setBlockedBy(other.id, [y.id]);
  expect(() => store.setBlockedBy(x.id, [y.id])).toThrow(cycle);
});

it.each(["blocks", "contract"] as const)("downgrades %s to an existing advisory without duplicating or restamping it", gate => {
  const { store, x, y, enable } = setup();
  enable();
  const pair = { producer: y.id, consumer: x.id, type: "may-affect" } as const;
  store.relation("set", pair, "sam");
  const original = readTypedEdges(store.db, x.id);
  store.setBlockedBy(x.id, [y.id]);
  if (gate === "contract") store.relation("set", { ...pair, type: gate, replace: "blocks" });
  expect(store.relation("check", pair).existing).toBe(gate);
  expect(store.relation("set", { ...pair, replace: gate }, "lee")).toMatchObject({ changed: true, existing: gate });
  expect(store.blockersOf(x.id)).toEqual([]);
  expect(readTypedEdges(store.db, x.id)).toEqual(original);
  expect(() => store.relation("set", { ...pair, replace: gate })).toThrow(conflict);
});

it("allows replace only on set and clears the old scope on a foreign type change", () => {
  const { store, x, z, enable } = setup();
  enable();
  const pair = { producer: z.identifier, consumer: x.id, type: "may-affect" } as const;
  store.relation("set", pair);
  store.db.prepare("UPDATE foreign_relations SET scope = ? WHERE local_issue_id = ?").run('["lib/**"]', x.id);
  for (const action of ["check", "remove"] as const) {
    expect(() => store.relation(action, { ...pair, replace: "blocks" })).toThrow(/only set/i);
  }
  store.relation("set", { ...pair, type: "contract", replace: "may-affect" });
  expect(readTypedEdges(store.db, x.id)).toMatchObject([{ type: "contract", scope: null }]);
});

it("refuses conversion to an idea on either local endpoint and the consumer of a foreign link", () => {
  const { store, x, y, z, enable } = setup();
  enable();
  for (const type of ["contract", "may-affect"] as const) {
    const pair = { producer: y.id, consumer: x.id, type };
    store.relation("set", pair);
    for (const ticket of [x, y]) expect(() => store.plan().convertTicket(ticket.id, "sam")).toThrow(/dependenc/i);
    store.relation("remove", pair);
  }
  const foreign = { producer: z.identifier, consumer: x.id, type: "blocks" } as const;
  store.relation("set", foreign);
  expect(() => store.plan().convertTicket(x.id, "sam")).toThrow(/dependenc/i);
  store.relation("remove", foreign);
  store.plan().convertTicket(x.id, "sam");
  expect(store.getIssue(x.id).kind).toBe("idea");
});

it("uses the matching workspace under the current directory when it has no hub registration", () => {
  const { a, store, x, y, enable } = setup();
  enable();
  hub.unregister(store.slug);
  const output = execFileSync(process.execPath, cliNodeArgs(["link", y.identifier, x.identifier, "--type", "contract", "--json"]), {
    cwd: a.dir, env: cleanEnv({ STAPLE_HOME: a.home }), encoding: "utf8",
  });
  expect(JSON.parse(output)).toMatchObject({ changed: true });
  expect(readTypedEdges(a.db, x.id)).toMatchObject([{ issueId: y.id }]);
  expect(hub.get(store.slug)?.path).toBe(a.dbPath);
});

it("routes provisional numbers, requires acknowledgement on reuse and explains offline removal", async () => {
  const { a, store, remote, x, z, enable } = setup();
  enable();
  const producer = z.identifier + "+1";
  const consumer = x.identifier + "+1";
  moveIdentifier(remote.db, z.id, producer);
  moveIdentifier(store.db, x.id, consumer);
  const cli = (type: string, ...args: string[]) => runCliAsync(
    ["link", producer, consumer, "--type", type, "--json", ...args], { STAPLE_HOME: a.home },
  );
  expect(JSON.parse((await cli("contract", "--check")).stdout)).toMatchObject({ issueId: z.id, changed: false });
  expect((await cli("contract")).status).toBe(0);
  expect((await cli("blocks", "--replace", "contract")).status).toBe(0);
  expect((await cli("blocks", "--remove")).status).toBe(0);
  moveIdentifier(remote.db, z.id, "LIB-41");
  const next = remote.createIssue({ title: "Reused producer number" });
  moveIdentifier(remote.db, next.id, producer);
  expect((await cli("contract")).stderr).toMatch(/ack-renumber/);
  expect(JSON.parse((await cli("contract", "--ack-renumber")).stdout)).toMatchObject({ issueId: next.id });
  hub.unregister(remote.slug);
  expect((await cli("contract", "--remove")).stderr).toMatch(/issueId.*--remove/);
  store.relation("remove", { producer: next.id, consumer, type: "contract" });
  expect(readTypedEdges(store.db, x.id)).toEqual([]);
}, 30_000);

it("does not clear a blocker while the contract that would replace it is contested", async () => {
  const { a, store, x, y, enable } = setup();
  enable();
  const other = store.createIssue({ title: "Advisory" });
  store.setBlockedBy(x.id, [y.id], "sam");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  a.use();
  store.relation("set", { producer: y.id, consumer: x.id, type: "contract", replace: "blocks" });
  b.use();
  b.store.relation("set", { producer: other.id, consumer: x.id, type: "may-affect" });
  await a.sync();
  await b.sync();
  await a.sync();
  expect(b.store.blockersOf(x.id).map(r => r.id)).toEqual([y.id]);
  const [pending] = listConflicts(a.db);
  expect(pending).toMatchObject({ field: "gates", remoteValue: { blockedBy: [y.id] } });
  expect(listConflicts(b.db)).toMatchObject([{ id: pending!.id, field: "gates" }]);
  resolveConflict(a.db, { id: pending!.id, choice: "remote" });
  await a.sync();
  await b.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const device of [a, b, fresh]) {
    expect(listConflicts(device.db)).toEqual([]);
    expect(device.store.blockersOf(x.id).map(r => r.id)).toEqual([y.id]);
    expect(device.db.prepare("SELECT 1 FROM sync_field_writes WHERE field = 'observedBlockers'").get()).toBeUndefined();
    expect(device.db.prepare("SELECT created_by FROM relations WHERE type = 'blocks' AND blocked_id = ?").get(x.id)).toMatchObject({ created_by: "sam" });
    expect(readTypedEdges(device.db, x.id)).toMatchObject([{ issueId: other.id, type: "may-affect" }]);
  }
});
