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
it("separates presentation, optional band, virtual scope, inbox and provenance", () => {
  const epic = store.createIssue({ title: "Epic", kind: "epic" });
  const origin = store.createIssue({ title: "Origin", parent: epic.id });
  const ordinary = store.createIssue({ title: "Ordinary", priority: "critical" });
  const first = store.createIssue({ title: "First", foundIn: origin.id });
  const second = store.createIssue({ title: "Second", foundIn: first.id, priority: "high" });
  const q = store.queue();
  q.enqueue(epic.id);
  expect(q.effectiveQueue().rows.find(r => r.issueId === first.id)).toMatchObject({
    band: "unqueued", followUp: { foundIn: origin.identifier, proximity: "active_commitment" },
  });
  expect(q.effectiveQueue({ scope: " FOLLOW-UPS " }).rows.map(r => r.issueId)).toEqual([second.id, first.id]);
  store.setSetting("queue.followUps", "band", "person", { via: "cli" });
  expect(q.effectiveQueue().rows.map(r => r.issueId)).toEqual([origin.id, second.id, first.id, ordinary.id]);
  expect(store.inbox().ready.filter(i => i.id !== epic.id).map(i => i.id)).toEqual([origin.id, second.id, first.id, ordinary.id]);
  store.updateIssue(first.id, { status: "done" });
  expect(q.scopeMembership(epic.id).scopeFollowUps.has(second.id)).toBe(true);
  q.enqueue(second.id);
  expect(q.effectiveQueue({ scope: "follow-ups" }).rows).toEqual([]);
});

it("tracks open, shipped and missing origins, and excludes explicit milestone placement", () => {
  const origin = store.createIssue({ title: "Origin" });
  const f = store.createIssue({ title: "Follow-up", foundIn: origin.id });
  const next = () => store.queue().effectiveQueue({ scope: "follow-ups" }).next;
  expect(next()?.followUp?.proximity).toBe("open_work");
  store.updateIssue(origin.id, { status: "done" });
  expect(next()?.followUp?.proximity).toBe("shipped");
  store.db.prepare("DELETE FROM issues WHERE id = ?").run(origin.id);
  expect(next()?.followUp).toMatchObject({ foundIn: origin.id, proximity: "shipped" });
  const made = store.milestones().create({ title: "Release" }, "person");
  if (made.preview) throw new Error("expected milestone");
  store.milestones().addMember(made.milestone.id, f.id, {}, "person");
  expect(next()).toBeNull();
});

it("uses the first unresolved horizon and handles cyclic provenance", () => {
  store.plan().upgradeRecords();
  const first = store.plan().view().horizons.find(h => !store.isResolvedStatus(h.status))!;
  const origin = store.createIssue({ title: "Current commitment" });
  store.milestones().addMember(first.id, origin.id, {}, "person");
  const f = store.createIssue({ title: "First", foundIn: origin.id });
  expect(store.queue().effectiveQueue({ scope: "follow-ups" }).next?.followUp?.proximity).toBe("active_commitment");
  const second = store.createIssue({ title: "Second", foundIn: f.id });
  store.db.prepare("UPDATE issues SET origin_id = ? WHERE id = ?").run(`${second.id}/${f.id}`, f.id);
  expect(store.queue().scopeMembership(first.id).scopeFollowUps.size).toBe(0);
});
