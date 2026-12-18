import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { moveIdentifier } from "../src/core/identifier-moves.js";
import { Hub } from "../src/core/hub.js";
import { initWorkspace } from "../src/core/workspace.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";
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
  expect(op.payload).toHaveProperty("streams", [{ ...rule, matches: { members: [], refs: [child.id] } }]);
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
      { name: "Rollout", members: [local.identifier, extra.identifier, ref.identifier] },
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
it("keeps home order followed by reference order even when their independent ranks overlap", () => {
  const { ms, store, goal, local } = setup();
  const middle = store.createIssue({ title: "Middle" });
  const end = store.createIssue({ title: "End" });
  const ref = store.createIssue({ title: "Remote" });
  for (const issue of [local, middle, end]) ms.addMember(goal, issue.id, {}, "sam");
  const view = ms.addMember(goal, ref.id, { reference: true }, "sam");
  expect(view.streams?.[0]?.members).toEqual([local, middle, end, ref].map(t => t.identifier));
  ms.moveMember(end.id, { at: 1 }, "sam");
  expect(ms.get(goal).streams?.[0]?.members).toEqual([end, local, middle, ref].map(t => t.identifier));
});

it("disambiguates a later workspace without stealing a person's existing stream name", () => {
  const { ms, store, goal, local, other } = setup();
  const epic = store.createIssue({ title: "One", kind: "epic" });
  for (const ticket of [local, epic]) ms.addMember(goal, ticket.id, {}, "sam");
  ms.editStream(goal, { action: "add", epic: epic.id, name: "LIB" }, "sam");
  const { streams } = ms.addMember(goal, other.identifier, {}, "sam");
  expect(new Set(streams!.map(row => row.name)).size).toBe(3);
  expect(ms.editStream(goal, { action: "mv", stream: "LIB", at: 1 }, "sam").streams?.[0]?.epicIssueId).toBe(epic.id);
});

it("removes an empty rule after a ticket was reparented before leaving", () => {
  const { ms, store, goal, local } = setup();
  const epic = store.createIssue({ title: "Parent", kind: "epic" });
  const child = store.createChild(epic.id, { title: "Child" });
  for (const t of [local, child]) ms.addMember(goal, t.id, {}, "sam");
  ms.editStream(goal, { action: "add", epic: epic.id, name: "One" }, "sam");
  store.updateIssue(child.id, { parent: null }, "sam");
  ms.removeMember(goal, child.id, {}, "sam");
  expect(ms.get(goal).inactiveStreams).toBeUndefined();
  expect(ms.addMember(goal, epic.id, {}, "sam").streams?.map(s => s.kind)).toEqual(["workspace"]);
});

it("removes only the stream whose final matching reference was removed offline", async () => {
  const { a, ms, goal, child, other, split } = setup();
  ms.addMember(goal, child.identifier, {}, "sam");
  ms.addMember(goal, other.identifier, {}, "sam");
  ms.editStream(goal, split, "sam");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  b.store.milestones().removeMember(goal, child.id, { reference: true }, "lee");
  await b.sync(); await a.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const m of [a, b, fresh]) {
    m.use();
    const view = m.store.milestones().get(goal);
    expect(view.inactiveStreams).toBeUndefined();
    expect(view.streams).toMatchObject([{ kind: "workspace", members: [other.identifier] }]);
    expect(listConflicts(m.db)).toEqual([]);
  }
});

it.each(["create", "rename", "remove", "remove-remote"] as const)("doesn't turn an automatic prune into an extra decision during a concurrent %s", async (change) => {
  const { a, store, ms, goal, local } = setup();
  const one = store.createIssue({ title: "One", kind: "epic" });
  const two = store.createIssue({ title: "Two", kind: "epic" });
  for (const t of [local, one, two]) ms.addMember(goal, t.id, {}, "sam");
  const first = { action: "add", name: "One", epic: one.id };
  if (change !== "create") ms.editStream(goal, first, "sam");
  ms.editStream(goal, { action: "add", name: "Two", epic: two.id }, "sam");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  a.use();
  ms.removeMember(goal, one.id, {}, "sam");
  b.use();
  if (change.startsWith("remove")) b.store.milestones().removeMember(goal, two.id, {}, "lee");
  else b.store.milestones().editStream(goal, change === "create" ? first : { action: "add", name: "Second", epic: two.id }, "lee");
  await a.sync(); await b.sync(); await a.sync();
  if (change.startsWith("remove")) {
    const [conflict] = listConflicts(a.db);
    expect(listConflicts(a.db).map(c => c.field)).toEqual(["members"]);
    expect(listConflicts(b.db)).toMatchObject([{ id: conflict!.id }]);
    resolveConflict(a.db, { id: conflict!.id, choice: change === "remove-remote" ? "remote" : "local" });
    await a.sync(); await b.sync();
  }
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const m of [a, b, fresh]) {
    expect(listConflicts(m.db)).toEqual([]);
    const view = m.store.milestones().get(goal);
    expect(view.inactiveStreams).toBeUndefined();
    expect(view.streams?.map(s => s.name)).toEqual(["TRA", change === "rename" ? "Second" : change === "remove-remote" ? "One" : "Two"]);
  }
});

it.each([false, true])("both writers retain the latest competing stream edits until one decision (also edit members %s)", async (editMembers) => {
  const { a, store, ms, goal, local } = setup();
  const epic = store.createIssue({ title: "Svc", kind: "epic" });
  const extra = store.createIssue({ title: "New member" });
  for (const t of [local, epic]) ms.addMember(goal, t.id, {}, "sam");
  ms.editStream(goal, { action: "add", epic: epic.id, name: "Service" }, "sam");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  b.store.milestones().editStream(goal, { action: "add", epic: epic.id, name: "Renamed" }, "lee");
  a.use();
  if (editMembers) ms.addMember(goal, extra.id, {}, "sam");
  ms.editStream(goal, { action: "add", workspace: store.slug, name: "Rollout" }, "sam");
  ms.editStream(goal, { action: "mv", stream: "Rollout", after: "Service" }, "sam");
  await b.sync(); await a.sync(); await b.sync(); await a.sync();
  const [conflict] = listConflicts(a.db);
  expect(listConflicts(a.db).map(c => c.field)).toEqual(["streams"]);
  expect(listConflicts(b.db)).toMatchObject([{ id: conflict!.id, localValue: conflict!.remoteValue, remoteValue: conflict!.localValue }]);
  expect(b.store.milestones().get(goal).streams?.map(s => s.name)).toContain("Renamed");
  resolveConflict(b.db, { id: conflict!.id, choice: "local" });
  await b.sync(); await a.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const m of [a, b, fresh]) {
    expect(listConflicts(m.db)).toEqual([]);
    expect(m.store.milestones().get(goal).streams?.map(s => s.name)).toEqual(["TRA", "Renamed"]);
  }
});

it("keeps offline workspaces in reference order and refreshes the displayed prefix", () => {
  const { ms, goal, other } = setup();
  const beta = initWorkspace({ global: true, slug: "beta" }).store;
  const hub = Hub.open();
  try {
    const b = beta.createIssue({ title: "Beta" });
    ms.addMember(goal, other.identifier, {}, "sam");
    ms.addMember(goal, b.identifier, {}, "sam");
    const keys = ms.get(goal).streams!.map(s => s.key);
    moveIdentifier(lib.db, other.id, "SDK-90");
    expect(ms.get(goal).streams![0]).toMatchObject({ name: "SDK", members: ["SDK-90"] });
    hub.unregister(lib.slug);
    const offline = ms.get(goal).streams!;
    expect(offline.map(s => s.key)).toEqual(keys);
    expect(offline.map(s => s.workspace)).toEqual([null, beta.slug]);
  } finally {
    hub.close();
    beta.db.close();
  }
});

it("names only one workspace and appends a new workspace after an explicit move", () => {
  const { store, ms, goal, local, child, other, split } = setup();
  for (const t of [local, child, other]) ms.addMember(goal, t.identifier, {}, "sam");
  ms.editStream(goal, { action: "add", workspace: lib.slug, name: "Library" }, "sam");
  expect(store.db.prepare("SELECT name FROM milestone_streams WHERE milestone_id = ?").all(goal)).toEqual([{ name: "Library" }]);
  expect(() => ms.editStream(goal, { action: "rm", stream: store.slug }, "sam")).toThrow(/default/);
  ms.editStream(goal, split, "sam");
  const moved = ms.editStream(goal, { action: "mv", stream: "SDK", at: 1 }, "sam");
  expect(ms.editStream(goal, { action: "mv", stream: "SDK", at: 1 }, "sam").revision).toBe(moved.revision);
  const api = initWorkspace({ global: true, slug: "api" }).store;
  try {
    const task = api.createIssue({ title: "Test" });
    expect(ms.addMember(goal, task.identifier, {}, "sam").streams?.map(s => s.name)).toEqual(["SDK", "TRA", "Library", "API"]);
  } finally { api.db.close(); }
});

it("accepts renumber acknowledgement for both move and remove on a reused milestone number", async () => {
  const { a, store, goal, number, ms, child, other, split } = setup();
  moveIdentifier(store.db, goal, "TRA-99");
  const replacement = store.createIssue({ kind: "milestone", title: "New release" });
  moveIdentifier(store.db, replacement.id, number);
  for (const ticket of [child, other]) ms.addMember(replacement.id, ticket.identifier, {}, "sam");
  ms.editStream(replacement.id, split, "sam");
  for (const action of ["mv", "rm"]) {
    const args = ["milestone", "stream", action, number, "SDK", "--ws", store.slug, "--json"];
    if (action === "mv") args.push("--at", "1");
    expect((await runCliAsync(args, { STAPLE_HOME: a.home })).status).toBe(4);
    const retry = await runCliAsync([...args, "--ack-renumber"], { STAPLE_HOME: a.home });
    expect(retry.status, retry.stderr).toBe(0);
  }
}, 30_000);

it("keeps claims and pickup order and stops matching an epic converted into a task", () => {
  const { store, ms, goal, local } = setup();
  const epic = store.createIssue({ kind: "epic", title: "Build" });
  for (const t of [local, epic]) ms.addMember(goal, t.id, {}, "sam");
  store.checkoutIssue(local.id, "lee");
  const next = ms.get(goal).next;
  const queue = store.queue().effectiveQueue({ scope: goal });
  ms.editStream(goal, { action: "add", epic: epic.id, name: "Build" }, "sam");
  ms.editStream(goal, { action: "mv", stream: "Build", at: 1 }, "sam");
  expect(store.queue().effectiveQueue({ scope: goal })).toEqual(queue);
  expect(ms.get(goal).next).toEqual(next);
  expect(store.getIssue(local.id).checkoutAgent).toBe("lee");
  store.updateIssue(epic.id, { kind: "task" }, "sam");
  expect(ms.get(goal).streams).toMatchObject([{ kind: "workspace", members: [local.identifier, epic.identifier] }]);
});

it("matches a directly referenced epic offline and drops its rule without removing a sibling", async () => {
  const { a, ms, goal, epic, other, split } = setup();
  for (const t of [epic, other]) ms.addMember(goal, t.identifier, {}, "sam");
  ms.editStream(goal, split, "sam");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  const remote = b.store.milestones();
  expect(remote.get(goal).streams?.find(s => s.name === "SDK")?.members).toEqual([epic.identifier]);
  remote.removeMember(goal, epic.id, { reference: true }, "lee");
  expect(remote.get(goal).inactiveStreams).toBeUndefined();
  expect(remote.get(goal).references).toMatchObject([{ issueId: other.id }]);
});

it.each(["members", "refs"])("does not contest sequential %s changes against another device editing only streams", async (field) => {
  const { a, ms, goal, store, local } = setup();
  ms.addMember(goal, local.id, {}, "sam");
  const extra = ["Test", "Ship"].map(title => store.createIssue({ title }));
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  b.store.milestones().editStream(goal, { action: "add", workspace: store.slug, name: "Launch" }, "lee");
  a.use();
  for (const item of extra) ms.addMember(goal, item.id, { reference: field === "refs" }, "sam");
  await a.sync(); await b.sync(); await a.sync();
  for (const m of [a, b]) {
    expect(listConflicts(m.db)).toEqual([]);
    expect(m.store.milestones().get(goal).streams).toMatchObject([{ name: "Launch", members: [local, ...extra].map(t => t.identifier) }]);
  }
});

it("retains later matches across offline removals and isolates an identical ID in another repository", async () => {
  const { a, store, goal, ms, child, epic, split } = setup();
  const next = lib.createChild(epic.id, { title: "Build" });
  const home = store.createIssue({ title: "Home", kind: "epic" });
  store.db.prepare("UPDATE issues SET id = ? WHERE id = ?").run(child.id, home.id);
  ms.addMember(goal, child.id, {}, "sam");
  ms.addMember(goal, child.identifier, {}, "sam");
  ms.editStream(goal, { action: "add", name: "Home", epic: child.id }, "sam");
  ms.editStream(goal, split, "sam");
  await a.sync();
  ms.addMember(goal, next.identifier, {}, "sam");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  const remote = b.store.milestones();
  remote.removeMember(goal, child.id, { reference: true }, "lee");
  await b.sync(); await a.sync();
  a.use();
  expect(ms.get(goal).streams?.map(s => s.name)).toEqual(["Home", "SDK"]);
  ms.removeMember(goal, next.identifier, {}, "sam");
  expect(ms.get(goal).streams?.map(s => s.name)).toEqual(["Home"]);
});

it("keeps a concurrent addition under a renamed epic when the original member leaves", async () => {
  const { a, store, ms, goal } = setup();
  const epic = store.createIssue({ title: "Release epic", kind: "epic" });
  const first = store.createChild(epic.id, { title: "One" });
  const second = store.createChild(epic.id, { title: "Two" });
  ms.addMember(goal, first.id, {}, "sam");
  ms.editStream(goal, { action: "add", epic: epic.id, name: "Release" }, "sam");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  b.store.milestones().editStream(goal, { action: "add", epic: epic.id, name: "Ship" }, "lee");
  a.use();
  ms.addMember(goal, second.id, {}, "sam");
  await a.sync(); await b.sync(); await a.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const m of [a, b, fresh]) {
    const row = m.db.prepare("SELECT matches FROM milestone_streams WHERE milestone_id = ?").get(goal);
    expect(JSON.parse(String(row?.matches)).members).toEqual([first.id, second.id].sort());
    expect(listConflicts(m.db)).toEqual([]);
  }
  ms.removeMember(goal, first.id, {}, "sam");
  await a.sync(); await b.sync(); await fresh.sync();
  for (const m of [a, b, fresh]) {
    expect(m.store.milestones().get(goal).streams).toMatchObject([{ name: "Ship", members: [second.identifier] }]);
  }
});

it("resolving competing member additions cannot undo a separate explicit stream removal", async () => {
  const { a, store, ms, goal, local } = setup();
  const extra = ["One", "Two"].map(title => store.createIssue({ title }));
  ms.addMember(goal, local.id, {}, "sam");
  ms.editStream(goal, { action: "add", workspace: store.slug, name: "Launch" }, "sam");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  b.store.milestones().addMember(goal, extra[1]!.id, {}, "lee");
  a.use();
  ms.editStream(goal, { action: "rm", stream: "Launch" }, "sam");
  ms.addMember(goal, extra[0]!.id, {}, "sam");
  await a.sync(); await b.sync(); await a.sync();
  const [conflict] = listConflicts(a.db);
  expect(conflict?.field).toBe("members");
  resolveConflict(a.db, { id: conflict!.id, choice: "remote" });
  await a.sync(); await b.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const m of [a, b, fresh]) {
    expect(listConflicts(m.db)).toEqual([]);
    expect(m.store.milestones().get(goal).streams).toMatchObject([{ name: "TRA" }]);
  }
});

it("keeps a plan-derived epic on its horizon when a new device joins", async () => {
  const { store, ms, a } = setup();
  const plan = store.plan();
  plan.upgradeRecords();
  const now = plan.view().horizons[0]!;
  const idea = plan.capture({ title: "Checkout", maturity: "shaped", plan: READY_PLAN, horizon: now.id }, "Mira", { person: { via: "plan_view" } });
  const epic = store.createIssue({ title: "Redesign", kind: "epic" });
  plan.adopt(idea.id, epic.identifier, "sam");
  ms.editStream(now.id, { action: "add", epic: epic.id, name: "Design" }, "sam");
  await a.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  expect(fresh.store.milestones().get(now.id).streams).toMatchObject([{ name: "Design", members: [epic.identifier] }]);
});
