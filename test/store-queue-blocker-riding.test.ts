import { beforeEach, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";

let store: WorkspaceStore;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "TST");
  store.addKind({ id: "milestone", label: "Milestone" }, "vp");
});
it("pulls the reverse closure before a directly queued leaf, preserving explicit placement", () => {
  const epic = store.createIssue({ title: "Epic", kind: "epic" });
  const leaf = store.createIssue({ title: "Leaf", parent: epic.id });
  const other = store.createIssue({ title: "Other" });
  const b = store.createIssue({ title: "B", foundIn: leaf.id, blocks: true });
  const c = store.createIssue({ title: "C", foundIn: b.id, blocks: true });
  const q = store.queue();
  q.enqueue(leaf.id);
  q.enqueue(other.id);
  expect(q.effectiveQueue().rows.map(r => r.issueId)).toEqual([c.id, b.id, leaf.id, other.id]);
  expect(q.effectiveQueue().rows[1]).toMatchObject({ via: null, planPosition: null, ridesWith: leaf.identifier, ridesBeforeEntry: leaf.id, band: "plan", unqueued: false });
  expect(q.effectiveQueue({ scope: epic.id }).next?.issueId).toBe(c.id);
  q.enqueue(c.id);
  expect(q.effectiveQueue().next?.issueId).toBe(other.id);
});

it.each(["remove", "resolve"])("protects a container until its external finding clears via %s", how => {
  const epic = store.createIssue({ title: "Epic", kind: "epic" });
  const leaf = store.createIssue({ title: "Leaf", parent: epic.id });
  const b = store.createIssue({ title: "B", foundIn: leaf.id, blocks: epic.identifier });
  store.updateIssue(leaf.id, { status: "done" });
  expect(store.getIssue(epic.id).status).not.toBe("done");
  expect(store.queue().effectiveQueue({ scope: epic.id }).next?.issueId).toBe(b.id);
  if (how === "remove") store.setBlockedBy(epic.id, []);
  else store.updateIssue(b.id, { status: "done" });
  expect(store.getIssue(epic.id).status).toBe("done");
});

it.each(["gated", "claimed", "held"])("a %s target cannot promote its blocker ahead of other plan work", state => {
  const parent = store.createIssue({ title: "Gate", kind: "epic" });
  const target = store.createIssue({ title: "Held", parent: parent.id });
  const other = store.createIssue({ title: "Next" });
  if (state === "gated") store.gateIssue(parent.id, { owner: "VP" }, "vp");
  else if (state === "claimed") store.checkoutIssue(target.id, "another");
  else store.updateIssue(target.id, { pickupHold: { owner: "VP", action: "confirm" } }, "vp");
  const blocker = store.createIssue({ title: "Fix", foundIn: target.id, blocks: true });
  store.queue().enqueue(target.id);
  store.queue().enqueue(other.id);
  store.setSetting("queue.policy", "strict");
  const queue = store.queue().effectiveQueue();
  expect(queue.next?.issueId).toBe(other.id);
  expect(queue.rows.find(r => r.issueId === blocker.id)).toMatchObject({ unqueued: true, ridesWith: null, followUp: null });
  expect(store.checkoutIssue(other.id, "bot").id).toBe(other.id);
});

it("expands a shared blocker container, pulls its dependency and preserves milestone progress and paths", () => {
  const target = store.createIssue({ title: "Member" });
  const made = store.milestones().create({ title: "Release" }, "person");
  if (made.preview) throw new Error("expected milestone");
  const m = made.milestone.id;
  store.milestones().addMember(m, target.id, {}, "person");
  const b = store.createIssue({ title: "Container", foundIn: target.id, blocks: true, kind: "epic" });
  const leaf = store.createIssue({ title: "Part", parent: b.id });
  const c = store.createIssue({ title: "Dependency", foundIn: leaf.id, blocks: true });
  store.setBlockedBy(m, [b.id]);
  store.queue().enqueue(m);
  const scoped = store.queue().effectiveQueue({ scope: m });
  expect(scoped.rows.map(row => row.issueId)).toEqual([c.id, leaf.id, target.id]);
  expect(scoped.next).toMatchObject({ issueId: c.id, milestonePath: [] });
  expect(store.milestones().get(m).next?.identifier).toBe(c.identifier);
  expect(store.queue().scopeProgress(m)?.total).toBe(1);
  expect(store.queue().scopeMembership(m).pulledBlockers).toEqual(new Set([b.id, leaf.id, c.id]));
  store.updateIssue(target.id, { status: "done" });
  expect(store.getIssue(m).status).not.toBe("done");
  store.updateIssue(c.id, { status: "done" });
  store.updateIssue(leaf.id, { status: "done" });
  expect(store.getIssue(m).status).toBe("done");
});

it("keeps an unqueued chain whole when an intermediate blocker sorts first", () => {
  const a = store.createIssue({ title: "A", priority: "low" });
  const b = store.createIssue({ title: "B", priority: "critical", foundIn: a.id, blocks: true });
  const c = store.createIssue({ title: "C", foundIn: b.id, blocks: true });
  expect(store.queue().effectiveQueue().rows.map(row => row.issueId)).toEqual([c.id, b.id, a.id]);
});

it("handles a replicated blocker cycle once per ID", () => {
  const a = store.createIssue({ title: "Root", kind: "epic" });
  const leaf = store.createIssue({ title: "A", parent: a.id });
  const b = store.createIssue({ title: "B", foundIn: leaf.id, blocks: true });
  const c = store.createIssue({ title: "C", foundIn: b.id, blocks: true });
  store.db.prepare("INSERT INTO relations (blocker_id, blocked_id, type, created_at) VALUES (?, ?, 'blocks', ?)").run(b.id, c.id, b.createdAt);
  const answer = store.queue().effectiveQueue({ scope: a.id });
  expect(answer.rows.map(r => r.issueId).sort()).toEqual([leaf.id, b.id, c.id].sort());
  expect(answer.next).toBeNull();
});

it("keeps an explicitly queued intermediate blocker and its dependencies at the chosen position", () => {
  const a = store.createIssue({ title: "A" });
  const b = store.createIssue({ title: "B", foundIn: a.id, blocks: true });
  const c = store.createIssue({ title: "C", foundIn: b.id, blocks: true });
  const other = store.createIssue({ title: "Do first" });
  for (const id of [a.id, other.id, b.id]) store.queue().enqueue(id);
  const queue = store.queue().effectiveQueue();
  expect(queue.rows.map(r => r.issueId)).toEqual([a.id, other.id, c.id, b.id]);
  expect(queue.next?.issueId).toBe(other.id);
  expect(queue.rows[2]).toMatchObject({ ridesWith: b.identifier, ridesBeforeEntry: b.id });
});

it("inserts a rider before a detached target and pulls it ahead of that target in virtual pickup", () => {
  const a = store.createIssue({ title: "Origin" });
  const f = store.createIssue({ title: "Finding", foundIn: a.id });
  const b = store.createIssue({ title: "Blocker", foundIn: f.id, blocks: true });
  store.setSetting("queue.followUps", "band", "person", { via: "cli" });
  const [rider, target] = store.queue().effectiveQueue().rows;
  expect(rider).toMatchObject({ issueId: b.id, band: "follow_up", unqueued: true, planPosition: null, ridesWith: f.identifier, ridesBefore: f.id });
  expect(target?.issueId).toBe(f.id);
  const virtual = store.queue().effectiveQueue({ scope: "follow-ups" });
  expect(virtual.rows.map(r => r.issueId)).toEqual([b.id, f.id]);
  expect(virtual.next?.issueId).toBe(b.id);
});
