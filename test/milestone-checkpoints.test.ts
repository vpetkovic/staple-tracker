import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { criterionMarkFromValue } from "../src/core/milestone-goal.js";
import { moveIdentifier, withRenumberAcknowledged } from "../src/core/identifier-moves.js";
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
  expect(offline.goal.criteria[1]).not.toHaveProperty("waitingOn");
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
  expect(criterionMarkFromValue(1, { ...mark, evidence: ["LIB-40", "LIB-40"], tickets: [citation, { ...citation, issueId: "different" }] })).toBeNull();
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

it.each([true, false])("replicates a follow-up by identity with other citations %s", async withOther => {
  const { a, store, ms, goal, local, remote } = setup();
  store.runs().start({ actor: "bot", scope: goal, gateOwner: "sam" });
  const evidence = withOther ? [local.identifier, remote.identifier] : [];
  const view = ms.markCriterion(goal, 1, {
    verdict: "unmet", evidence, followUp: { title: "Finish bindings" },
  }, "bot");
  const refs = view.goal.criteria[0]!.evidence.map(item => item.ref);
  expect(refs).toEqual([...evidence, view.members[0]!.identifier]);
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  const mark = b.store.milestones().get(goal).goal.criteria[0]!;
  expect(mark.marked).toBe("unmet");
  expect(mark.evidence.map(item => item.ref)).toEqual(refs);
  const child = b.store.getIssue(refs.at(-1)!);
  moveIdentifier(b.db, child.id, "TRA-88");
  expect(b.store.milestones().get(goal).goal.criteria[0]!.evidence.at(-1)?.ref).toBe("TRA-88");
});

it("refuses a noncanonical ticket number before replacing an existing mark", () => {
  const { ms, goal, local } = setup();
  ms.markCriterion(goal, 1, { verdict: "met", evidence: ["Reviewed"] }, "sam");
  const alias = local.identifier.replace("-", "-0");
  expect(() => ms.markCriterion(goal, 1, { verdict: "met", evidence: [alias] }, "sam")).toThrow(/not an issue|use .*instead/i);
  expect(ms.get(goal).goal.criteria[0]?.evidence[0]?.value).toBe("Reviewed");
});

it("keeps legacy +N notes as text and pins new coordinated provisional citations across sync", async () => {
  const { a, ms, goal, local, store } = setup(false);
  const value = local.identifier + "+1";
  store.db.prepare("UPDATE issues SET identifier = ? WHERE id = ?").run(value, local.id);
  ms.markCriterion(goal, 1, { verdict: "met", evidence: [value] }, "sam");
  store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const view = ms.markCriterion(goal, 2, { verdict: "met", evidence: [value] }, "sam");
  expect(view.goal.criteria[0]).toMatchObject({ verdict: "met", evidence: [{ kind: "text", value }] });
  expect(view.goal.criteria[1]).toMatchObject({ verdict: "unknown", evidence: [{ kind: "ticket", ref: value }] });
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  const synced = b.store.milestones().get(goal);
  expect(synced.goal.criteria[0]?.evidence[0]?.kind).toBe("text");
  expect(synced.goal.criteria[1]?.evidence[0]?.kind).toBe("ticket");
});

it("uses the saved position only to break a legacy text tie and refuses to relink an unchanged checkpoint", () => {
  const { ms, goal, store, add } = setup();
  const linked = ms.editCheckpoint(goal, add, "sam").checkpointLinks![0]!;
  expect(() => ms.editCheckpoint(goal, { ...add, action: "relink", from: linked.criterionId, checkpoint: 2 }, "sam")).toThrow(/changed checkpoint/);
  store.db.prepare("UPDATE milestone_checkpoint_links SET criterion_id = 'legacy'").run();
  const move = (acceptanceCriteria: string[]) => ms.update(goal, { acceptanceCriteria }, "sam").checkpointLinks![0]!.checkpoint;
  expect(move(["Publish", "Publish"])).toBe(1);
  expect(move(["Ship", "Publish", "Publish"])).toBeNull();
  expect(move(["Ship", "Publish"])).toBe(2);
  expect(move(["Ship"])).toBeNull();
});

it("retains just the latest offline proposals for checkpoint links across unrelated member edits", async () => {
  const { a, ms, goal, store, add, local } = setup();
  const second = store.createIssue({ title: "Second" });
  const third = store.createIssue({ title: "Third" });
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  b.store.milestones().editCheckpoint(goal, { ...add, ticket: third.id }, "lee");
  a.use();
  ms.addMember(goal, local.id, {}, "sam");
  for (const t of [local, second]) ms.editCheckpoint(goal, { ...add, ticket: t.id }, "sam");
  await b.sync(); await a.sync(); await b.sync(); await a.sync();
  const [conflict] = listConflicts(a.db);
  expect(listConflicts(a.db).map(c => c.field)).toEqual(["checkpointLinks"]);
  expect(listConflicts(b.db)).toMatchObject([{ id: conflict!.id, localValue: conflict!.remoteValue }]);
  // The incoming list retains insertion order while the database reads by UUID.
  const incoming = listConflicts(b.db)[0]!.remoteValue;
  expect(incoming).toHaveLength(2);
  expect(incoming).toEqual(expect.arrayContaining(conflict!.localValue as unknown[]));
  expect(conflict!.localValue).toHaveLength(2);
  resolveConflict(a.db, { id: conflict!.id, choice: "local" });
  await a.sync(); await b.sync();
  expect(listConflicts(b.db)).toEqual([]);
  expect(b.store.milestones().get(goal).checkpointLinks).toHaveLength(2);
});

it("requires the current number after a move and follows that ticket through reuse on another device", async () => {
  const { a, store, ms, goal, local } = setup();
  moveIdentifier(a.db, local.id, "TRA-50");
  const cite = (ref: string) => ms.markCriterion(goal, 1, { verdict: "met", evidence: [ref] }, "sam");
  expect(() => withRenumberAcknowledged(true, () => cite(local.identifier))).toThrow(/TRA-50/);
  cite("tra-50");
  const impostor = store.createIssue({ title: "New owner" });
  moveIdentifier(a.db, impostor.id, local.identifier);
  store.updateIssue(impostor.id, { status: "done" }, "sam");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  for (const machine of [a, b]) {
    const mark = machine.store.milestones().get(goal).goal.criteria[0]!;
    expect(mark).toMatchObject({ marked: "met", verdict: "unknown", evidence: [{ holds: false, status: local.status }] });
  }
});
