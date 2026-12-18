import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { moveIdentifier } from "../src/core/identifier-moves.js";
import { initWorkspace } from "../src/core/workspace.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";
import { runCliAsync } from "./fixtures/contract-support.js";

let fleet: Fleet;
let lib: WorkspaceStore;
afterEach(() => {
  lib.db.close();
  fleet.close();
});

function setup(enabled = true) {
  const repo = randomUUID();
  fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
  const a = fleet.machine("a");
  const store = a.store;
  lib = initWorkspace({ global: true, slug: "library" }).store;
  if (enabled) store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const ms = store.milestones();
  const goal = store.createIssue({ title: "Release", kind: "milestone" });
  const local = store.createIssue({ title: "Publish" });
  const epic = lib.createIssue({ title: "Bindings", kind: "epic" });
  const child = lib.createChild(epic.id, { title: "Generate" });
  const other = lib.createIssue({ title: "Changelog" });
  const split = { action: "add", epic: epic.identifier, name: "SDK" } as const;
  return { a, store, ms, goal: goal.id, number: goal.identifier, local, epic, child, other, split };
}

it("derives workspace streams, splits only matching work and follows the live parent by UUID", () => {
  const { ms, goal, local, epic, child, other, split } = setup();
  ms.addMember(goal, local.id, {}, "sam");
  ms.addMember(goal, child.identifier, {}, "sam");
  const before = ms.addMember(goal, other.identifier, {}, "sam");
  expect(before.streams).toMatchObject([
    { workspace: "tracker", members: [local.identifier] },
    { workspace: "library", members: [child.identifier, other.identifier] },
  ]);
  const ticket = lib.getIssue(child.id);
  const view = ms.editStream(goal, split, "sam");
  expect(view.streams).toMatchObject([
    { members: [local.identifier] }, { members: [other.identifier] },
    { name: "SDK", kind: "epic", epicIssueId: epic.id, members: [child.identifier] },
  ]);
  expect(view.references?.[0]?.streamKey).toBe(view.streams![2]!.key);
  expect(view.members).toEqual(before.members);
  expect(view.progress).toEqual(before.progress);
  expect(lib.getIssue(child.id)).toEqual(ticket);
  expect(ms.editStream(goal, split, "sam").revision).toBe(view.revision);
  moveIdentifier(lib.db, epic.id, "LIB-50");
  moveIdentifier(lib.db, lib.createIssue({ title: "Another epic", kind: "epic" }).id, epic.identifier);
  expect(ms.get(goal).streams?.[2]).toMatchObject({ epicIdentifier: "LIB-50", members: [child.identifier] });
  lib.updateIssue(child.id, { parent: null }, "sam");
  expect(ms.get(goal).streams?.map(s => s.members)).toEqual([[local.identifier], [child.identifier, other.identifier]]);
});

it("uses the first matching epic, preserves member order, and removing a rule never removes work", () => {
  const { ms, goal, store, local } = setup();
  const outer = store.createIssue({ title: "Outer", kind: "epic" });
  const inner = store.createChild(outer.id, { title: "Inner", kind: "epic" });
  const task = store.createChild(inner.id, { title: "Build" });
  for (const t of [task, inner, outer, local]) ms.addMember(goal, t.id, {}, "sam");
  ms.editStream(goal, { action: "add", epic: inner.id, name: "Inner" }, "sam");
  const view = ms.editStream(goal, { action: "add", epic: outer.id, name: "Outer" }, "sam");
  expect(view.streams?.map(s => s.members)).toEqual([[local.identifier], [task.identifier, inner.identifier], [outer.identifier]]);
  const moved = ms.editStream(goal, { action: "mv", stream: "Outer", at: 1 }, "sam");
  expect(moved.streams?.[0]?.members).toEqual([task.identifier, inner.identifier, outer.identifier]);
  expect(moved.members).toEqual(view.members);
  expect(moved.inactiveStreams).toMatchObject([{ name: "Inner", members: [] }]);
  ms.moveMember(inner.id, { before: task.id }, "sam");
  const restored = ms.editStream(goal, { action: "rm", stream: "Outer" }, "sam");
  expect(restored.streams?.find(s => s.name === "Inner")?.members).toEqual([inner.identifier, task.identifier]);
  expect(restored.members).toHaveLength(4);
});

it("guards writes with coordination, revision and target checks, and removes an empty stream", () => {
  const { ms, store, goal, child, split } = setup(false);
  expect(() => ms.editStream(goal, split, "sam")).toThrow(expect.objectContaining({ code: "feature_off" }));
  store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const before = ms.addMember(goal, child.identifier, {}, "sam");
  expect(() => ms.editStream(goal, { ...split, epic: child.identifier }, "sam")).toThrow(/epic/i);
  expect(() => ms.editStream(goal, { ...split, name: "  " }, "sam")).toThrow(/name/i);
  expect(() => ms.editStream(goal, { ...split, baseRevision: before.revision - 1 }, "sam")).toThrow(expect.objectContaining({ code: "revision_conflict" }));
  expect(ms.get(goal).revision).toBe(before.revision);
  const changed = ms.editStream(goal, { ...split, baseRevision: before.revision }, "sam");
  expect(changed.revision).toBe(before.revision + 1);
  expect(() => ms.editStream(goal, { action: "mv", stream: "SDK", at: 0 }, "sam")).toThrow(/position/i);
  expect(() => ms.editStream(goal, { action: "rm", stream: "absent" }, "sam")).toThrow(expect.objectContaining({ code: "not_found" }));
  expect(ms.get(goal).revision).toBe(changed.revision);
  ms.removeMember(goal, child.identifier, {}, "sam");
  expect(store.db.prepare("SELECT 1 FROM milestone_streams WHERE milestone_id = ?").get(goal)).toBeUndefined();
  expect(ms.addMember(goal, child.identifier, {}, "sam").streams).toMatchObject([{ kind: "workspace" }]);
});

it("keeps portable stream rules on an offline device and lets it remove by stable key", async () => {
  const { a, ms, goal, child, split } = setup();
  ms.addMember(goal, child.identifier, {}, "sam");
  await a.sync();
  const view = ms.editStream(goal, split, "sam");
  await a.sync();
  const op = fleet.server.ops.filter(row => row.entityId === goal && row.entity === "milestone").at(-1)!;
  const { workspace, members, ...rule } = view.streams![0]!;
  expect(op.payload).toHaveProperty("streams", [rule]);
  expect(op.payload).not.toHaveProperty("refs");
  const b = fleet.machine("b");
  await b.sync();
  const key = view.streams![0]!.key;
  const offline = b.store.milestones().get(goal);
  expect(offline.references?.[0]?.unavailable).toBe("Not on this computer");
  expect(offline.inactiveStreams?.find(s => s.key === key)).toMatchObject({ name: "SDK", workspace: null });
  b.store.milestones().editStream(goal, { action: "rm", stream: key }, "lee");
  await b.sync();
  await a.sync();
  expect(ms.get(goal).streams).toMatchObject([{ kind: "workspace", members: [child.identifier] }]);
  expect(ms.get(goal).revision).toBeGreaterThan(view.revision);
  expect(listConflicts(a.db)).toEqual([]);
});

it("keeps concurrent stream orders for one decision and restores the choice on fresh devices", async () => {
  const { a, store, ms, goal, local } = setup();
  const epic = store.createIssue({ title: "Delivery", kind: "epic" });
  ms.addMember(goal, local.id, {}, "sam");
  ms.addMember(goal, epic.id, {}, "sam");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  a.use();
  const picked = ms.editStream(goal, { action: "add", epic: epic.id, name: "First" }, "sam");
  b.use();
  b.store.milestones().editStream(goal, { action: "add", epic: epic.id, name: "Second" }, "lee");
  await a.sync(); await b.sync(); await a.sync();
  const [pending] = listConflicts(a.db);
  expect(pending).toMatchObject({ field: "streams", entity: "milestone" });
  expect(listConflicts(b.db)).toMatchObject([{ id: pending!.id }]);
  expect(() => resolveConflict(a.db, { id: pending!.id, choice: "custom", value: [{}] })).toThrow(/stream/i);
  const { workspace, members, ...rule } = picked.streams!.find(s => s.kind === "epic")!;
  for (const invalid of [[{ ...rule, name: "  " }], [{ ...rule, epicIssueId: null }], [rule, { ...rule, key: "duplicate" }]]) {
    expect(() => resolveConflict(a.db, { id: pending!.id, choice: "custom", value: invalid })).toThrow(/stream/i);
  }
  resolveConflict(a.db, { id: pending!.id, choice: "local" });
  await a.sync(); await b.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const machine of [a, b, fresh]) {
    expect(machine.store.milestones().get(goal).streams).toEqual(picked.streams);
    expect(listConflicts(machine.db)).toEqual([]);
  }
});

it("runs stream add, ls, mv and rm from the CLI, retaining references", async () => {
  const { a, ms, number, goal, child, other, epic } = setup();
  ms.addMember(goal, child.identifier, {}, "sam");
  ms.addMember(goal, other.identifier, {}, "sam");
  const cli = async (action: string, ...args: string[]) => {
    const r = await runCliAsync(["milestone", "stream", action, number, ...args, "--ws", a.store.slug, "--json"], { STAPLE_HOME: a.home });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  };
  const added = await cli("add", "--epic", epic.identifier, "--name", "SDK");
  expect(added.streams).toMatchObject([{ kind: "workspace" }, { name: "SDK", members: [child.identifier] }]);
  for (const args of [["ls", "--name", "oops"], ["rm", "SDK", "another"], ["mv", "SDK", "--at", "0"]]) {
    const bad = await runCliAsync(["milestone", "stream", args[0]!, number, ...args.slice(1), "--ws", a.store.slug, "--json"], { STAPLE_HOME: a.home });
    expect(bad.status).toBe(2);
    expect(ms.get(goal).revision).toBe(added.revision);
  }
  const moved = await cli("mv", "SDK", "--at", "1");
  expect(moved.streams[0].name).toBe("SDK");
  expect((await cli("ls")).streams).toEqual(moved.streams);
  expect((await cli("rm", "SDK")).streams).toMatchObject([{ members: [child.identifier, other.identifier] }]);
  expect(ms.get(goal).references).toHaveLength(2);
}, 30_000);

it("syncs renamed and reordered streams independently of concurrent membership and reference changes", async () => {
  const { a, store, ms, goal, local } = setup();
  const epic = store.createIssue({ title: "Service", kind: "epic" });
  const extra = store.createIssue({ title: "Check" });
  const ref = store.createIssue({ title: "Inspect" });
  ms.addMember(goal, local.id, {}, "sam");
  ms.addMember(goal, epic.id, {}, "sam");
  ms.editStream(goal, { action: "add", epic: epic.id, name: "Service" }, "sam");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  a.use();
  ms.editStream(goal, { action: "add", workspace: store.slug, name: "Rollout" }, "sam");
  ms.editStream(goal, { action: "mv", stream: "Rollout", after: "Service" }, "sam");
  b.use();
  b.store.milestones().addMember(goal, extra.id, {}, "lee");
  b.store.milestones().addMember(goal, ref.id, { reference: true }, "lee");
  await a.sync(); await b.sync(); await a.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const machine of [a, b, fresh]) {
    expect(listConflicts(machine.db)).toEqual([]);
    expect(machine.store.milestones().get(goal).streams).toMatchObject([
      { name: "Service", members: [epic.identifier] },
      { name: "Rollout", members: [local.identifier, ref.identifier, extra.identifier] },
    ]);
  }
});

it("drops a named stream when its last member moves to another milestone and does not copy its grouping", async () => {
  const { a, store, ms, goal } = setup();
  const second = store.createIssue({ title: "Next release", kind: "milestone" });
  const epic = store.createIssue({ title: "Package", kind: "epic" });
  ms.addMember(goal, epic.id, {}, "sam");
  ms.editStream(goal, { action: "add", epic: epic.id, name: "Build" }, "sam");
  await a.sync();
  ms.moveMember(epic.id, { to: second.id }, "sam");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  for (const machine of [a, b]) {
    expect(machine.db.prepare("SELECT * FROM milestone_streams WHERE milestone_id = ?").all(goal)).toEqual([]);
    expect(machine.store.milestones().get(goal).streams).toBeUndefined();
    expect(machine.store.milestones().get(second.id).streams).toMatchObject([{ kind: "workspace", members: [epic.identifier] }]);
  }
});

it("does not erase another workspace's temporarily empty rule on local removal", () => {
  const { ms, goal, child, other, epic, local, split } = setup();
  for (const ticket of [local, child, other]) ms.addMember(goal, ticket.identifier, {}, "sam");
  ms.editStream(goal, split, "sam");
  lib.updateIssue(child.id, { parent: null }, "sam");
  ms.removeMember(goal, local.id, {}, "sam");
  lib.updateIssue(child.id, { parent: epic.id }, "sam");
  expect(ms.get(goal).streams).toMatchObject([{ members: [other.identifier] }, { name: "SDK", members: [child.identifier] }]);
});

it("rejects ambiguous inputs, missing targets, stale positions and duplicate names without modifying the milestone", () => {
  const { ms, goal, local, split, child, store } = setup();
  ms.addMember(goal, local.id, {}, "sam");
  const before = ms.get(goal);
  expect(() => ms.editStream(goal, split, "sam")).toThrow(/first add/i);
  expect(() => ms.editStream(goal, { ...split, workspace: store.slug }, "sam")).toThrow(/exactly one/i);
  expect(() => ms.editStream(goal, { action: "rm", stream: store.slug }, "sam")).toThrow(/default/i);
  expect(() => ms.editStream(goal, { action: "mv", stream: store.slug, before: store.slug }, "sam")).toThrow(/itself/i);
  expect(() => ms.editStream(goal, { action: "mv", stream: store.slug, at: 1, after: store.slug }, "sam")).toThrow(/one position/i);
  expect(ms.get(goal)).toEqual(before);
  ms.addMember(goal, child.identifier, {}, "sam");
  const changed = ms.get(goal);
  expect(() => ms.editStream(goal, { ...split, name: changed.streams![0]!.name }, "sam")).toThrow(/already/i);
  expect(() => ms.editStream(goal, { action: "mv", stream: store.slug, at: 2, baseRevision: before.revision }, "sam"))
    .toThrow(expect.objectContaining({ code: "revision_conflict" }));
  expect(ms.get(goal)).toEqual(changed);
});

it("counts only visible positions and keeps a shadowed stream selectable by key", () => {
  const { ms, store, goal, local, other } = setup();
  const outer = store.createIssue({ title: "Outer", kind: "epic" });
  const inner = store.createChild(outer.id, { title: "Inner", kind: "epic" });
  for (const ticket of [local, outer, inner, other]) ms.addMember(goal, ticket.identifier, {}, "sam");
  ms.editStream(goal, { action: "add", epic: outer.id, name: "Outer" }, "sam");
  ms.editStream(goal, { action: "add", epic: inner.id, name: "Inner" }, "sam");
  const first = ms.editStream(goal, { action: "mv", stream: "Outer", at: 1 }, "sam");
  const key = first.inactiveStreams![0]!.key;
  const hidden = ms.editStream(goal, { action: "mv", stream: key, after: "Outer" }, "sam");
  expect(hidden.streams?.map(s => s.name)).toEqual(["Outer", "TRA", "LIB"]);
  const visible = ms.editStream(goal, { action: "mv", stream: "LIB", at: 3 }, "sam");
  expect(visible.streams?.map(s => s.name)).toEqual(["Outer", "TRA", "LIB"]);
  const restored = ms.editStream(goal, { action: "mv", stream: key, before: "Outer" }, "sam");
  expect(restored.streams?.map(s => s.name)).toEqual(["Inner", "Outer", "TRA", "LIB"]);
});

it("keeps a workspace name across reparenting and clears all its rules when the final reference leaves", () => {
  const { ms, goal, child, epic, split } = setup();
  ms.addMember(goal, child.identifier, {}, "sam");
  ms.editStream(goal, { action: "add", workspace: lib.slug, name: "Release" }, "sam");
  ms.editStream(goal, split, "sam");
  lib.updateIssue(child.id, { parent: null }, "sam");
  expect(ms.get(goal).streams).toMatchObject([{ name: "Release", members: [child.identifier] }]);
  const removed = ms.removeMember(goal, child.identifier, {}, "sam");
  expect(removed.inactiveStreams).toBeUndefined();
  expect(removed.streams).toBeUndefined();
  lib.updateIssue(child.id, { parent: epic.id }, "sam");
  expect(ms.addMember(goal, child.identifier, {}, "sam").streams).toMatchObject([{ kind: "workspace", name: "LIB" }]);
});
