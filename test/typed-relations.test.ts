import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { initWorkspace } from "../src/core/workspace.js";
import { Hub } from "../src/core/hub.js";
import { moveIdentifier, withRenumberAcknowledged } from "../src/core/identifier-moves.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { readTypedEdges } from "../src/core/cloud/coordination.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";
import { runCliAsync } from "./fixtures/contract-support.js";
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
  return { a, store, remote: remote.store, x, y, z, enable };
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
  const { a, x, z, enable } = setup();
  enable();
  const args = ["link", z.identifier, x.identifier, "--type", "contract", "--json"];
  const cli = (...extra: string[]) => runCliAsync([...args, ...extra], { STAPLE_HOME: a.home, NODE_NO_WARNINGS: "1" });
  const result = await cli();
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ producer: z.identifier, consumer: x.identifier, changed: true });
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
    expect(await post("set", { replace: "contract" })).toMatchObject({ changed: true });
    expect(await post("remove")).toMatchObject({ changed: true });
    expect(await post("set", { type: "anything" })).toMatchObject({ code: "validation" });
    expect(await post("set", { producer: null })).toMatchObject({ code: "validation" });
    expect(readTypedEdges(a.db, x.id)).toEqual([]);
  } finally {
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
