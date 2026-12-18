import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { criterionMarkFromValue } from "../src/core/milestone-goal.js";
import { moveIdentifier } from "../src/core/identifier-moves.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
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
  const goal = store.createIssue({ title: "Release", kind: "milestone", acceptanceCriteria: ["Publish", "Ship"] });
  const local = store.createIssue({ title: "Guide" });
  const remote = lib.createIssue({ title: "Bindings" });
  const add = { action: "add", checkpoint: 1, ticket: remote.identifier };
  return { a, store, ms, goal: goal.id, number: goal.identifier, local, remote, add };
}

it("follows the checkpoint through reordering, flags changed words, and requires explicit relinking", () => {
  const { ms, goal, add, remote } = setup();
  const start = ms.get(goal);
  const id = start.goal.criteria[0]!.criterionId!;
  expect(id).toBeTruthy();
  const linked = ms.editCheckpoint(goal, add, "sam");
  expect(linked.revision).toBeGreaterThan(start.revision);
  expect(ms.editCheckpoint(goal, add, "sam").revision).toBe(linked.revision);
  expect(linked.members).toEqual([]);
  expect(linked.progress).toEqual(start.progress);
  expect(linked.coordination?.checkpointEdges).toEqual([{ from: remote.identifier, checkpoint: 1 }]);
  expect(linked.checkpointLinks).toMatchObject([{ criterionId: id, checkpoint: 1, done: false, title: "Bindings" }]);
  const moved = ms.update(goal, { acceptanceCriteria: ["Ship", "Publish"] }, "sam");
  expect(moved.goal.criteria[1]!.criterionId).toBe(id);
  expect(moved.checkpointLinks?.[0]?.checkpoint).toBe(2);
  const changed = ms.update(goal, { acceptanceCriteria: ["Ship", "Publish packages"] }, "sam");
  expect(changed.coordination?.checkpointEdges ?? []).toEqual([]);
  expect(changed.checkpointLinks?.[0]).toMatchObject({ checkpoint: null, problem: "Checkpoint changed, relink" });
  expect(() => ms.editCheckpoint(goal, { ...add, checkpoint: id }, "sam")).toThrow(/changed/i);
  const fixed = ms.editCheckpoint(goal, { ...add, action: "relink", from: id, checkpoint: 2 }, "sam");
  expect(fixed.checkpointLinks).toMatchObject([{ checkpoint: 2, criterionText: "Publish packages", problem: null }]);
  expect(ms.update(goal, { acceptanceCriteria: [] }, "sam").checkpointLinks?.[0]?.checkpoint).toBeNull();
  expect(ms.editCheckpoint(goal, { action: "rm", checkpoint: fixed.checkpointLinks![0]!.criterionId, ticket: remote.id }, "sam").checkpointLinks).toBeUndefined();
});

it("checks cited tickets by portable identity through moves, number reuse, reordered marks, sync and reopen", async () => {
  const { a, ms, goal, remote, add } = setup();
  ms.editCheckpoint(goal, add, "sam");
  const marked = ms.markCriterion(goal, 1, { verdict: "met", evidence: [remote.identifier] }, "sam");
  expect(marked.goal.criteria[0]).toMatchObject({ marked: "met", verdict: "unknown", waitingOn: [remote.identifier], evidence: [{ holds: false, ref: remote.identifier }] });
  moveIdentifier(lib.db, remote.id, "LIB-40");
  const reused = lib.createIssue({ title: "New ticket" });
  moveIdentifier(lib.db, reused.id, remote.identifier);
  lib.updateIssue(reused.id, { status: "done" }, "lee");
  expect(ms.get(goal).goal.criteria[0]?.verdict).toBe("unknown");
  lib.updateIssue(remote.id, { status: "done" }, "lee");
  const moved = ms.update(goal, { acceptanceCriteria: ["Ship", "Publish"] }, "sam");
  expect(moved.goal.criteria[1]).toMatchObject({ verdict: "met", evidence: [{ ref: "LIB-40", holds: true }] });
  expect(moved.checkpointLinks).toMatchObject([{ identifier: "LIB-40", done: true, checkpoint: 2 }]);
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  const offline = b.store.milestones().get(goal);
  expect(offline.goal.criteria[1]).toMatchObject({ verdict: "unknown", evidence: [{ holds: false, problem: expect.stringContaining("Not on this computer") }] });
  expect(offline.checkpointLinks).toMatchObject([{ issueId: remote.id, unavailable: "Not on this computer", done: false }]);
  expect(() => b.store.milestones().editCheckpoint(goal, { action: "rm", checkpoint: 2, ticket: remote.identifier }, "lee")).toThrow(/saved issueId/);
  b.store.milestones().editCheckpoint(goal, { action: "rm", checkpoint: 2, ticket: remote.id }, "lee");
  await b.sync(); await a.sync(); a.use();
  expect(ms.get(goal).checkpointLinks).toBeUndefined();
  lib.updateIssue(remote.id, { status: "todo" }, "lee");
  expect(ms.get(goal).goal.criteria[1]).not.toHaveProperty("waitingOn");
  expect(ms.get(goal).goal.criteria[1]?.evidence[0]).toMatchObject({ holds: false, lapsed: true, ref: "LIB-40" });
});

it("validates writes, does not silently attach an ambiguous or stale target, and guards the milestone kind", () => {
  const { store, ms, goal, local, add } = setup(false);
  expect(() => ms.editCheckpoint(goal, add, "sam")).toThrow(expect.objectContaining({ code: "feature_off" }));
  store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const initial = ms.update(goal, { acceptanceCriteria: ["Same", "Same"] }, "sam");
  expect(new Set(initial.goal.criteria.map(c => c.criterionId)).size).toBe(2);
  const linked = ms.editCheckpoint(goal, { ...add, checkpoint: 2, ticket: local.id }, "sam");
  expect(linked.checkpointLinks?.[0]?.checkpoint).toBe(2);
  expect(() => ms.editCheckpoint(goal, { ...add, baseRevision: initial.revision }, "sam")).toThrow(/revision/i);
  expect(() => ms.editCheckpoint(null as unknown as string, add, "sam")).toThrow(expect.objectContaining({ code: "validation" }));
  expect(() => ms.editCheckpoint(goal, { ...add, checkpoint: 0 }, "sam")).toThrow();
  expect(() => ms.editCheckpoint(goal, { ...add, ticket: goal }, "sam")).toThrow();
  expect(() => store.updateIssue(goal, { kind: "task" }, "sam")).toThrow(/checkpoint/i);
  expect(() => ms.markCriterion(goal, 1, { criterionId: initial.goal.criteria[1]!.criterionId, verdict: "met", evidence: ["passed"] }, "sam")).toThrow(/changed/i);
  const removed = ms.update(goal, { acceptanceCriteria: ["Same"] }, "sam");
  expect(removed.checkpointLinks?.[0]?.checkpoint).toBeNull();
  store.setSetting("labs.coordination", false, "sam", { via: "settings" });
  expect(ms.get(goal).goal.criteria[0]).not.toHaveProperty("criterionId");
  expect(() => ms.editCheckpoint(goal, { ...add, action: "rm" }, "sam")).toThrow(expect.objectContaining({ code: "feature_off" }));
});

it("reads older links by their words, requiring a repository for ambiguous saved UUIDs", () => {
  const { store, goal, ms, local, add } = setup();
  ms.editCheckpoint(goal, { ...add, ticket: local.id }, "sam");
  store.db.prepare("UPDATE milestone_checkpoint_links SET criterion_id = 'old'").run();
  const other = randomUUID();
  store.db.prepare(`INSERT INTO milestone_checkpoint_links
    SELECT milestone_id, criterion_id, position, criterion_text, ?, issue_id, identifier, added_by, added_at
    FROM milestone_checkpoint_links`).run(other);
  expect(ms.update(goal, { acceptanceCriteria: ["Ship", "Publish"] }, "sam").checkpointLinks?.map(link => link.checkpoint)).toEqual([2, 2]);
  const rm = { action: "rm", checkpoint: 2, ticket: local.id };
  expect(() => ms.editCheckpoint(goal, rm, "sam")).toThrow(/Several workspaces/);
  const remaining = ms.editCheckpoint(goal, { ...rm, repositoryId: other }, "sam");
  expect(remaining.checkpointLinks).toMatchObject([{ title: local.title, checkpoint: 2 }]);
});

it("never falls back to a reused number when a synced citation is malformed", () => {
  setup();
  const mark = { criterion: "Publish", verdict: "met", evidence: ["LIB-40"], markedAt: "now", markedBy: "lee" };
  const citation = { repositoryId: "repo", identifier: "LIB-40", issueId: "id" };
  expect(criterionMarkFromValue(1, mark)).toMatchObject(mark);
  for (const tickets of [null, [], [{ ...citation, issueId: "" }], [{ ...citation, identifier: "LIB-4" }], [citation, { ...citation, issueId: "different" }]]) {
    expect(criterionMarkFromValue(1, { ...mark, tickets })).toBeNull();
  }
});

it("preserves competing checkpoint lists until one decision and hydrates the resolved list", async () => {
  const { a, store, goal, local, add, ms } = setup();
  const second = store.createIssue({ title: "API" });
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  b.store.milestones().editCheckpoint(goal, { ...add, ticket: second.id }, "lee");
  a.use();
  ms.editCheckpoint(goal, { ...add, ticket: local.id }, "sam");
  await a.sync(); await b.sync(); await a.sync();
  const [conflict] = listConflicts(a.db);
  expect(conflict?.field).toBe("checkpointLinks");
  expect(listConflicts(b.db)).toMatchObject([{ id: conflict!.id }]);
  expect(() => resolveConflict(a.db, { id: conflict!.id, choice: "custom", value: [{}] })).toThrow();
  resolveConflict(a.db, { id: conflict!.id, choice: "remote" });
  await a.sync(); await b.sync();
  const fresh = fleet.machine("fresh");
  await fresh.sync();
  for (const m of [a, b, fresh]) {
    expect(listConflicts(m.db)).toEqual([]);
    expect(m.store.milestones().get(goal).checkpointLinks).toMatchObject([{ issueId: second.id, checkpoint: 1 }]);
  }
});

it("adds and removes Verified with links from the CLI", async () => {
  const { a, store, number, remote } = setup();
  for (const action of ["add", "rm"]) {
    const result = await runCliAsync(["milestone", "checkpoint", action, number, "1", remote.identifier, "--ws", store.slug, "--json"], { STAPLE_HOME: a.home });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).checkpointLinks?.length ?? 0).toBe(action === "add" ? 1 : 0);
  }
}, 30_000);
