import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { writeStoredRepositoryId } from "../src/core/repo-identity.js";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { MILESTONE_KIND, MILESTONE_KIND_MISSING_MESSAGE } from "../src/core/milestones.js";
import type { MilestoneStore } from "../src/core/milestone-store.js";
import { WorkspaceStore } from "../src/core/store.js";
import { StapleError } from "../src/core/types.js";

/**
 * STA-172 — milestones in the store, the database half of design/milestones.md.
 *
 * The pure rules (dates, ranks, refusals, the count-once rollup) are pinned in
 * `milestones.test.ts` and are not re-proved here. What is pinned here is what
 * needs a database: that a milestone is an ordinary issue, that membership is a
 * relation and never a re-parent, that order is durable and independent, that
 * the CAS refuses a stale base and leaves the order standing, that progress
 * reads categories, and that deletion cascades through the two tables and
 * touches nothing else. Every test name below is the one design/milestones.md
 * says pins the paragraph.
 */

function memStore(): WorkspaceStore {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  return new WorkspaceStore(db, "test", "TST");
}

let store: WorkspaceStore;
let milestones: MilestoneStore;
beforeEach(() => {
  store = memStore();
  store.addKind({ id: MILESTONE_KIND, label: "Milestone" }, "vp");
  milestones = store.milestones();
});

function refused(fn: () => unknown, code: string): StapleError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(StapleError);
    expect((error as StapleError).code).toBe(code);
    return error as StapleError;
  }
  throw new Error(`expected a ${code} error`);
}

function newMilestone(title = "October cut"): string {
  return store.createIssue({ title, kind: MILESTONE_KIND }).identifier;
}

function order(milestone: string): string[] {
  return milestones.get(milestone).members.map((m) => m.identifier);
}

function ranks(milestone: string): number[] {
  return milestones.get(milestone).members.map((m) => m.rank);
}

function eventsOf(ref: string): Array<{ kind: string; payload: Record<string, unknown> }> {
  const id = store.getIssue(ref).id;
  return store
    .listEvents(0, 1000)
    .filter((e) => e.issueId === id)
    .map((e) => ({ kind: e.kind, payload: e.payload }));
}

/** Walk a leaf to `done`, the way the guards insist on. */
function land(ref: string, to: "done" | "cancelled" = "done"): void {
  if (to === "done") {
    store.updateIssue(ref, { assignee: "someone" }, "someone");
    store.updateIssue(ref, { status: "in_progress" }, "someone");
  }
  store.updateIssue(ref, { status: to }, "someone");
}

describe("identity", () => {
  it("a milestone is an ordinary issue with an ordinary history", () => {
    const m = newMilestone();
    const issue = store.getIssue(m);
    expect(issue.kind).toBe(MILESTONE_KIND);
    expect(milestones.get(m).milestone).toMatchObject({ identifier: m, title: "October cut", kind: MILESTONE_KIND });
    store.addComment(m, "planning note", "vp");
    expect(store.listComments(m)).toHaveLength(1);
    expect(eventsOf(m).map((e) => e.kind)).toContain("issue_created");
    // No metadata row until something is written: a dateless, memberless
    // milestone is just an issue, and it still lists.
    expect(milestones.list().map((row) => row.milestone.identifier)).toEqual([m]);
    expect(milestones.get(m)).toMatchObject({ revision: 0, members: [], next: null });
    expect(milestones.get(m).milestone).toMatchObject({ targetDate: null, startDate: null, state: "planned", planPosition: null });
  });

  it("refuses every operation when the milestone kind is not configured", () => {
    const bare = memStore();
    const t = bare.createIssue({ title: "task" }).identifier;
    const service = bare.milestones();
    for (const op of [
      () => service.list(),
      () => service.get(t),
      () => service.create({ title: "x" }, "vp"),
      () => service.update(t, { targetDate: "2026-10-31" }, "vp"),
      () => service.addMember(t, t, {}, "vp"),
      () => service.removeMember(t, t, {}, "vp"),
      () => service.moveMember(t, { at: 1 }, "vp"),
      () => service.reorderMembers(t, [t], {}, "vp"),
    ]) {
      expect(refused(op, "validation").message).toBe(MILESTONE_KIND_MISSING_MESSAGE);
    }
  });

  it("refuses a non-milestone by naming its kind and an unknown identifier as not_found", () => {
    const epic = store.createIssue({ title: "S", kind: "epic" }).identifier;
    expect(refused(() => milestones.get(epic), "validation").message).toBe(`${epic} is an epic, not a milestone.`);
    expect(refused(() => milestones.update(epic, { targetDate: "2026-10-31" }, "vp"), "validation").detail).toEqual({
      identifier: epic,
      kind: "epic",
    });
    refused(() => milestones.get("TST-999"), "not_found");
    refused(() => milestones.addMember(newMilestone(), "TST-999", {}, "vp"), "not_found");
  });

  it("refuses to re-kind a milestone that still has members", () => {
    const m = newMilestone();
    const t = store.createIssue({ title: "t" }).identifier;
    milestones.addMember(m, t, {}, "vp");
    const error = refused(() => store.updateIssue(m, { kind: "task" }, "vp"), "validation");
    expect(error.message).toContain("1 member");
    expect(error.detail).toEqual({ identifier: m, members: 1, dated: false });
    expect(store.getIssue(m).kind).toBe(MILESTONE_KIND);

    // Dates alone are enough to refuse; clearing both and removing the member frees it.
    milestones.removeMember(m, t, {}, "vp");
    milestones.update(m, { targetDate: "2026-10-31" }, "vp");
    expect(refused(() => store.updateIssue(m, { kind: "task" }, "vp"), "validation").detail).toMatchObject({ dated: true });
    milestones.update(m, { targetDate: null }, "vp");
    expect(store.updateIssue(m, { kind: "task" }, "vp").kind).toBe("task");
    // ...and any issue may become a milestone; its row appears on first write.
    expect(store.updateIssue(m, { kind: MILESTONE_KIND }, "vp").kind).toBe(MILESTONE_KIND);
  });

  /**
   * The bulk half of the guard above: `kinds rm milestone --migrate-to task` would
   * re-kind every milestone in one statement, so it is refused by the same rule and
   * names every milestone that still owns something.
   */
  it("protects a milestone with only a reference during bulk kind migration", () => {
    writeStoredRepositoryId(store.db, randomUUID());
    store.setSetting("labs.coordination", true, "vp", { via: "settings" });
    const m = newMilestone();
    const ticket = store.createIssue({ title: "Referenced" });
    milestones.addMember(m, ticket.id, { reference: true }, "vp");
    const migrate = () => store.removeKind(MILESTONE_KIND, { migrateTo: "task" }, "vp");
    const error = refused(migrate, "validation");
    expect(error.detail).toEqual({ milestones: [m] });
    expect(error.message).toContain("references");
    expect(milestones.get(m).references).toMatchObject([{ issueId: ticket.id }]);
    milestones.removeMember(m, ticket.id, { reference: true }, "vp");
    expect(migrate()).toEqual({ migrated: 1 });
  });

  it("protects a milestone with only a checkpoint link during bulk kind migration", () => {
    writeStoredRepositoryId(store.db, randomUUID());
    store.setSetting("labs.coordination", true, "vp", { via: "settings" });
    const m = newMilestone();
    const ticket = store.createIssue({ title: "Verified" });
    milestones.update(m, { acceptanceCriteria: ["Tested"] }, "vp");
    milestones.editCheckpoint(m, { action: "add", checkpoint: 1, ticket: ticket.id }, "vp");
    expect(refused(() => store.removeKind(MILESTONE_KIND, { migrateTo: "task" }, "vp"), "validation").detail).toEqual({ milestones: [m] });
  });

  it("protects a stream-only milestone from both single and bulk kind changes", () => {
    const m = newMilestone();
    store.db.prepare("INSERT INTO milestone_streams (milestone_id,key,name,kind,repository_id,rank) VALUES (?,?,?,'workspace',?,1)")
      .run(store.getIssue(m).id, "group", "Group", randomUUID());
    expect(refused(() => store.updateIssue(m, { kind: "task" }, "vp"), "validation").message).toContain("streams");
    expect(refused(() => store.removeKind(MILESTONE_KIND, { migrateTo: "task" }, "vp"), "validation").detail).toEqual({ milestones: [m] });
  });

  it("refuses to remove the milestone kind while milestones exist", () => {
    const m = newMilestone();
    const t = store.createIssue({ title: "t" }).identifier;
    milestones.addMember(m, t, {}, "vp");
    const error = refused(() => store.removeKind(MILESTONE_KIND, { migrateTo: "task" }, "vp"), "validation");
    expect(error.message).toBe(`Cannot remove the milestone kind while ${m} still has members, references, streams, checkpoint links or dates.`);
    expect(error.detail).toEqual({ milestones: [m] });

    // Dates alone are enough, and the refusal names every milestone that owns anything.
    const dated = newMilestone("November cut");
    milestones.update(dated, { targetDate: "2026-11-30" }, "vp");
    expect(refused(() => store.removeKind(MILESTONE_KIND, { migrateTo: "task" }, "vp"), "validation").detail).toEqual({
      milestones: [m, dated],
    });

    // Cleared of members and dates they are ordinary issues again, so the kind goes
    // and they migrate like any other row would.
    milestones.removeMember(m, t, {}, "vp");
    milestones.update(dated, { targetDate: null }, "vp");
    expect(store.removeKind(MILESTONE_KIND, { migrateTo: "task" }, "vp")).toEqual({ migrated: 2 });
    expect(store.getKinds().map((k) => k.id)).not.toContain(MILESTONE_KIND);
    expect(store.getIssue(m).kind).toBe("task");
  });

  it("the last member landing closes the milestone, and a member reopening reopens it", () => {
    const m = newMilestone();
    const t = store.createIssue({ title: "t" }).identifier;
    milestones.addMember(m, t, {}, "vp");
    land(t);
    expect(store.getIssue(m).status).toBe("done");
    expect(milestones.get(m).progress).toMatchObject({ total: 1, countable: 1, percent: 100, complete: true });
    expect(milestones.get(m).milestone.state).toBe("done");

    store.updateIssue(t, { status: "todo" }, "someone");
    expect(store.getIssue(m).status).toBe("backlog");
  });
});

describe("status derived from members", () => {
  function start(ref: string): void {
    store.updateIssue(ref, { assignee: "someone" }, "someone");
    store.updateIssue(ref, { status: "in_progress" }, "someone");
  }

  it("goes in progress when a task under a member epic starts", () => {
    const m = newMilestone();
    const epic = store.createIssue({ title: "e", kind: "epic" });
    const task = store.createIssue({ title: "t", parent: epic.id }).identifier;
    milestones.addMember(m, epic.identifier, {}, "vp");
    expect(store.getIssue(m).status).toBe("backlog");

    start(task);

    expect(store.getIssue(epic.identifier).status).toBe("in_progress");
    expect(store.getIssue(m).status).toBe("in_progress");
    const flip = eventsOf(m).find((e) => e.kind === "status_changed");
    expect(flip?.payload).toMatchObject({ from: "backlog", to: "in_progress", derivedFrom: task });
  });

  it("reads the epic after the epic moved, when it holds both the epic and its task", () => {
    const m = newMilestone();
    const epic = store.createIssue({ title: "e", kind: "epic" });
    const task = store.createIssue({ title: "t", parent: epic.id }).identifier;
    const other = store.createIssue({ title: "o" }).identifier;
    milestones.addMember(m, task, {}, "vp");
    milestones.addMember(m, epic.identifier, {}, "vp");
    milestones.addMember(m, other, {}, "vp");
    start(task);
    land(task);
    // The task is done and the epic derived done; `other` is still unstarted.
    expect(store.getIssue(epic.identifier).status).toBe("done");
    expect(store.getIssue(m).status).toBe("backlog");
  });

  it("re-derives when a member joins, leaves, or moves to another milestone", () => {
    const m = newMilestone();
    const n = newMilestone("November cut");
    const busy = store.createIssue({ title: "busy" }).identifier;
    start(busy);

    milestones.addMember(m, busy, {}, "vp");
    expect(store.getIssue(m).status).toBe("in_progress");

    milestones.moveMember(busy, { to: n }, "vp");
    expect(store.getIssue(n).status).toBe("in_progress");
    // m has no members left: a milestone with nothing under it keeps what it has.
    expect(store.getIssue(m).status).toBe("in_progress");

    const idle = store.createIssue({ title: "idle" }).identifier;
    milestones.addMember(n, idle, {}, "vp");
    milestones.removeMember(n, busy, {}, "vp");
    expect(store.getIssue(n).status).toBe("backlog");
  });

  it("derives on creation from an epic that is already under way", () => {
    const epic = store.createIssue({ title: "e", kind: "epic" });
    const task = store.createIssue({ title: "t", parent: epic.id }).identifier;
    start(task);
    const view = milestones.create({ title: "cut", fromEpic: epic.identifier }, "vp");
    if (view.preview) throw new Error("not a preview");
    expect(store.getIssue(view.milestone.identifier).status).toBe("in_progress");
  });

  it("leaves a milestone a person parked or closed alone", () => {
    const m = newMilestone();
    const t = store.createIssue({ title: "t" }).identifier;
    milestones.addMember(m, t, {}, "vp");
    store.updateIssue(m, { status: "cancelled" }, "vp");
    start(t);
    expect(store.getIssue(m).status).toBe("cancelled");
  });

  it("lands where its members say when a gate on it is approved", () => {
    const m = store.createIssue({ title: "cut", kind: MILESTONE_KIND });
    store.createIssue({ title: "child", parent: m.id });
    const busy = store.createIssue({ title: "busy" }).identifier;
    milestones.addMember(m.identifier, busy, {}, "vp");
    store.gateIssue(m.id, { owner: "VP" }, "runner");
    start(busy);
    expect(store.getIssue(m.identifier).status).toBe("awaiting_approval");
    store.approveGate(m.id, {}, "VP");
    expect(store.getIssue(m.identifier).status).toBe("in_progress");
  });

  it("re-derives an ancestor that reads a milestone which moved after it", () => {
    // P holds epic E2 and milestone M3; T2 sits under E2 and is a member of M3. P is
    // reached before M3 moves, so one pass would leave it open with every child done.
    const p = store.createIssue({ title: "p", kind: "epic" });
    const e2 = store.createIssue({ title: "e2", kind: "epic", parent: p.id });
    const m3 = store.createIssue({ title: "m3", kind: MILESTONE_KIND, parent: p.id });
    const t2 = store.createIssue({ title: "t2", parent: e2.id }).identifier;
    milestones.addMember(m3.identifier, t2, {}, "vp");
    start(t2);
    land(t2);
    expect(store.getIssue(e2.identifier).status).toBe("done");
    expect(store.getIssue(m3.identifier).status).toBe("done");
    expect(store.getIssue(p.identifier).status).toBe("done");
  });

  it("closes a parent whose milestone child is reached at the same depth as the parent", () => {
    // T is P's child AND a member of M, which is also P's child: P and M are both one
    // hop from T, so whichever is derived first reads the other's old status.
    const p = store.createIssue({ title: "p", kind: "epic" });
    const m = store.createIssue({ title: "m", kind: MILESTONE_KIND, parent: p.id });
    const t = store.createIssue({ title: "t", parent: p.id }).identifier;
    milestones.addMember(m.identifier, t, {}, "vp");
    start(t);
    land(t);
    expect(store.getIssue(m.identifier).status).toBe("done");
    expect(store.getIssue(p.identifier).status).toBe("done");
  });

  it("wakes the milestone's owner before it closes, as an epic's is", () => {
    const m = newMilestone();
    store.updateIssue(m, { assignee: "owner" }, "vp");
    const a = store.createIssue({ title: "a" }).identifier;
    milestones.addMember(m, a, {}, "vp");
    land(a);
    const kinds = eventsOf(m).map((e) => e.kind);
    expect(kinds).toContain("children_complete");
    expect(kinds.lastIndexOf("children_complete")).toBeLessThan(kinds.lastIndexOf("status_changed"));
    expect(store.getIssue(m).status).toBe("done");
  });

  it("never closes on a membership edit, only when a member lands", () => {
    const m = newMilestone();
    const landed = store.createIssue({ title: "landed" }).identifier;
    land(landed);
    milestones.addMember(m, landed, {}, "vp");
    expect(store.getIssue(m).status).toBe("backlog");

    const open = store.createIssue({ title: "open" }).identifier;
    milestones.addMember(m, open, {}, "vp");
    start(open);
    expect(store.getIssue(m).status).toBe("in_progress");
    milestones.removeMember(m, open, {}, "vp");
    // Only landed work is left, but descoping is not finishing: a person closes it.
    expect(store.getIssue(m).status).not.toBe("done");
  });

  /** Put a leaf at a status the way the guards allow. */
  function put(ref: string, status: string): void {
    if (status === "backlog") return;
    if (status === "cancelled") return void store.updateIssue(ref, { status }, "someone");
    if (status === "blocked") {
      return void store.updateIssue(ref, { status, unblockOwner: "vp", unblockAction: "decide" }, "someone");
    }
    start(ref);
    if (status !== "in_progress") store.updateIssue(ref, { status }, "someone");
  }

  it("reads an epic member in review, with a cancelled task under it", () => {
    const m = newMilestone();
    const epic = store.createIssue({ title: "e", kind: "epic" });
    const tasks = ["a", "b", "c"].map((title) => store.createIssue({ title, parent: epic.id }).identifier);
    milestones.addMember(m, epic.identifier, {}, "vp");
    put(tasks[0]!, "in_review");
    put(tasks[1]!, "cancelled");
    put(tasks[2]!, "in_review");
    expect(store.getIssue(epic.identifier).status).toBe("in_review");
    expect(store.getIssue(m).status).toBe("in_review");
  });

  it("reads its members exactly as an epic reads the same children", () => {
    const cases: string[][] = [
      ["in_progress", "in_review"],
      ["in_review", "cancelled"],
      ["blocked", "blocked"],
      ["blocked", "backlog"],
      ["done", "cancelled"],
      ["cancelled", "cancelled"],
      ["in_review", "done"],
    ];
    for (const statuses of cases) {
      const m = newMilestone(statuses.join("+"));
      const epic = store.createIssue({ title: `${statuses.join("+")} epic`, kind: "epic" });
      for (const [index, status] of statuses.entries()) {
        const member = store.createIssue({ title: `${statuses.join("+")} member ${index}` }).identifier;
        milestones.addMember(m, member, {}, "vp");
        put(member, status);
        put(store.createIssue({ title: `${statuses.join("+")} child ${index}`, parent: epic.id }).identifier, status);
      }
      expect([statuses.join("+"), store.getIssue(m).status]).toEqual([statuses.join("+"), store.getIssue(epic.identifier).status]);
    }
  });

  it("an upgraded workspace re-derives every milestone once, at its first mutation", () => {
    // A milestone as a build before this one left it: its member went to review, and it
    // still reads what it was given.
    const m = newMilestone();
    const epic = store.createIssue({ title: "e", kind: "epic" });
    const task = store.createIssue({ title: "t", parent: epic.id }).identifier;
    milestones.addMember(m, epic.identifier, {}, "vp");
    put(task, "in_review");
    store.updateIssue(m, { status: "backlog" }, "vp");
    store.db.prepare("DELETE FROM meta WHERE key = 'milestone_status_rederived'").run();

    // A read writes nothing.
    milestones.get(m);
    store.getIssue(m);
    expect(store.getIssue(m).status).toBe("backlog");

    // The first mutation, on anything, repairs it with an ordinary derived move.
    store.addComment(task, "unrelated", "someone");
    expect(store.getIssue(m).status).toBe("in_review");
    const flips = eventsOf(m).filter((e) => e.kind === "status_changed");
    expect(flips.at(-1)?.payload).toMatchObject({ from: "backlog", to: "in_review", derived: "child_in_review", derivedFrom: epic.identifier });

    // Once: set back by hand, it stays where the person put it.
    store.updateIssue(m, { status: "backlog" }, "vp");
    store.addComment(task, "again", "someone");
    expect(store.getIssue(m).status).toBe("backlog");
    // And idempotent when run again: nothing is left to move.
    store.updateIssue(m, { status: "in_review" }, "vp");
    expect(store.rederiveEveryMilestone()).toBe(0);
  });

  it("an upgrade's repair closes a milestone whose members all landed", () => {
    const m = newMilestone();
    const t = store.createIssue({ title: "t" }).identifier;
    milestones.addMember(m, t, {}, "vp");
    land(t);
    store.updateIssue(m, { status: "in_review" }, "vp");
    store.db.prepare("DELETE FROM meta WHERE key = 'milestone_status_rederived'").run();
    expect(store.rederiveEveryMilestone()).toBe(0); // set by hand: the reversibility law holds
    store.updateIssue(m, { status: "backlog" }, "vp");
    store.db.prepare("DELETE FROM meta WHERE key = 'milestone_status_rederived'").run();
    expect(store.rederiveEveryMilestone()).toBe(1);
    expect(store.getIssue(m).status).toBe("done");
  });

  it("an upgrade's repair leaves a gate on the milestone as it stands, pending or sent back", () => {
    // A gate needs something to queue, so each carries a child as well as its member.
    const pending = store.createIssue({ title: "pending cut", kind: MILESTONE_KIND });
    store.createIssue({ title: "pending child", parent: pending.id });
    const busy = store.createIssue({ title: "busy" }).identifier;
    milestones.addMember(pending.identifier, busy, {}, "vp");
    store.gateIssue(pending.id, { owner: "VP" }, "runner");
    start(busy);

    const sentBack = store.createIssue({ title: "sent-back cut", kind: MILESTONE_KIND });
    const child = store.createIssue({ title: "sent-back child", parent: sentBack.id }).identifier;
    const landed = store.createIssue({ title: "landed" }).identifier;
    milestones.addMember(sentBack.identifier, landed, {}, "vp");
    store.gateIssue(sentBack.id, { owner: "VP" }, "runner");
    store.requestChanges(sentBack.id, { comment: "not yet" }, "VP");
    land(landed);
    land(child);
    const before = [store.getIssue(pending.identifier), store.getIssue(sentBack.identifier)];
    // Sent back, it did not close when its work landed: the review is the remaining work.
    expect(before.map((row) => row.status)).toEqual(["awaiting_approval", "in_progress"]);

    store.db.prepare("DELETE FROM meta WHERE key = 'milestone_status_rederived'").run();
    expect(store.rederiveEveryMilestone()).toBe(0);
    expect(store.gate(pending.id)?.state).toBe("pending");
    expect(store.getIssue(pending.identifier).status).toBe("awaiting_approval");
    // Nor does the repair close it.
    expect(store.gate(sentBack.id)?.state).toBe("changes_requested");
    expect(store.getIssue(sentBack.identifier).status).toBe("in_progress");
  });

  it("an upgrade's repair never cancels a milestone whose members were all cancelled", () => {
    const m = newMilestone();
    const t = store.createIssue({ title: "t" }).identifier;
    milestones.addMember(m, t, {}, "vp");
    store.updateIssue(t, { status: "cancelled" }, "someone");
    store.updateIssue(m, { status: "backlog" }, "vp");
    store.db.prepare("DELETE FROM meta WHERE key = 'milestone_status_rederived'").run();
    expect(store.rederiveEveryMilestone()).toBe(0);
    expect(store.getIssue(m).status).toBe("backlog");
  });

  it("an upgrade's repair names the member that moved last, and its actor, as a member's move does", () => {
    const m = newMilestone();
    const a = store.createIssue({ title: "a" }).identifier;
    const b = store.createIssue({ title: "b" }).identifier;
    milestones.addMember(m, a, {}, "vp");
    milestones.addMember(m, b, {}, "vp");
    start(a);
    store.updateIssue(b, { assignee: "reviewer" }, "reviewer");
    store.updateIssue(b, { status: "in_progress" }, "reviewer");
    store.updateIssue(m, { status: "backlog" }, "vp");
    store.db.prepare("DELETE FROM meta WHERE key = 'milestone_status_rederived'").run();
    store.rederiveEveryMilestone();
    const flip = eventsOf(m).filter((e) => e.kind === "status_changed").at(-1);
    expect(flip?.payload).toMatchObject({ from: "backlog", to: "in_progress", derivedFrom: b });
    const actor = store.listEvents(0, 1000).filter((e) => e.issueId === store.getIssue(m).id && e.kind === "status_changed").at(-1)?.actor;
    expect(actor).toBe("reviewer");
  });

  it("an upgrade's repair that throws is logged and skipped, and the write that ran it lands", () => {
    const m = newMilestone();
    const t = store.createIssue({ title: "t" }).identifier;
    milestones.addMember(m, t, {}, "vp");
    start(t);
    store.updateIssue(m, { status: "backlog" }, "vp");
    store.db.prepare("DELETE FROM meta WHERE key = 'milestone_status_rederived'").run();
    const walk = store as unknown as { deriveOneAncestor: (...args: unknown[]) => boolean };
    const original = walk.deriveOneAncestor;
    walk.deriveOneAncestor = () => {
      throw new Error("forced");
    };
    const logged: string[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => void logged.push(args.join(" "));
    try {
      const comment = store.addComment(t, "still lands", "someone");
      expect(store.listComments(t).map((c) => c.id)).toContain(comment.id);
      store.addComment(t, "and again", "someone");
    } finally {
      walk.deriveOneAncestor = original;
      console.error = error;
    }
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("could not re-derive milestone statuses (forced)");
    // Taken back whole: nothing moved, nothing stamped.
    expect(store.getIssue(m).status).toBe("backlog");
    expect(store.db.prepare("SELECT 1 FROM meta WHERE key = 'milestone_status_rederived'").get()).toBeUndefined();
  });

  it("does not loop when a milestone is filed under its own member", () => {
    const epic = store.createIssue({ title: "e", kind: "epic" });
    const task = store.createIssue({ title: "t", parent: epic.id }).identifier;
    const m = store.createIssue({ title: "cut", kind: MILESTONE_KIND, parent: epic.id }).identifier;
    milestones.addMember(m, epic.identifier, {}, "vp");
    expect(store.getIssue(m).parentId).toBe(epic.id);
    start(task);
    expect(store.getIssue(epic.identifier).status).toBe("in_progress");
    // The milestone does not read the epic it is filed under, so the two cannot hold
    // each other active once the work under them has landed.
    land(task);
    expect(store.getIssue(epic.identifier).status).not.toBe("in_progress");
    expect(store.getIssue(m).status).not.toBe("in_progress");
  });
});

describe("dates", () => {
  it("round-trips, clears with null, and refuses a bad day or a start after the target", () => {
    const m = newMilestone();
    let view = milestones.update(m, { targetDate: "2026-10-31", startDate: "2026-10-01" }, "vp");
    expect(view.milestone).toMatchObject({ targetDate: "2026-10-31", startDate: "2026-10-01" });
    expect(eventsOf(m).at(-1)).toEqual({
      kind: "milestone_updated",
      payload: { targetDate: "2026-10-31", startDate: "2026-10-01", previous: { targetDate: null, startDate: null } },
    });
    view = milestones.update(m, { startDate: null }, "vp");
    expect(view.milestone).toMatchObject({ targetDate: "2026-10-31", startDate: null });
    expect(refused(() => milestones.update(m, { targetDate: "2026-02-30" }, "vp"), "validation").message).toContain("YYYY-MM-DD");
    expect(refused(() => milestones.update(m, { startDate: "2026-11-01" }, "vp"), "validation").message).toContain("after target");
    expect(refused(() => milestones.update(m, {}, "vp"), "validation").message).toContain("requires targetDate, startDate");
    // A refused write leaves the dates as they were.
    expect(milestones.get(m).milestone).toMatchObject({ targetDate: "2026-10-31", startDate: null });
  });

  it("derives state from the calendar and the members, never from a column", () => {
    const m = newMilestone();
    expect(milestones.get(m).milestone.state).toBe("planned");
    milestones.update(m, { targetDate: "2000-01-01" }, "vp");
    expect(milestones.get(m).milestone.state).toBe("overdue");
    milestones.update(m, { targetDate: null, startDate: "2000-01-01" }, "vp");
    expect(milestones.get(m).milestone.state).toBe("active");
    store.updateIssue(m, { status: "cancelled" }, "vp");
    expect(milestones.get(m).milestone.state).toBe("cancelled");
  });
});

describe("membership is a relation, not a hierarchy", () => {
  it("adding a member leaves its parent, depth, blockers and status untouched", () => {
    const programme = store.createIssue({ title: "R", kind: "epic" }).identifier;
    const epic = store.createChild(programme, { title: "S", kind: "epic" }).identifier;
    const blocker = store.createIssue({ title: "blocker" }).identifier;
    const task = store.createChild(epic, { title: "S2", blockedBy: [blocker] }).identifier;
    const before = { epic: store.getIssue(epic), task: store.getIssue(task) };

    const m = newMilestone();
    milestones.addMember(m, epic, {}, "vp");
    milestones.addMember(m, task, {}, "vp");

    for (const [ref, was] of [
      [epic, before.epic],
      [task, before.task],
    ] as const) {
      const now = store.getIssue(ref);
      expect(now.parentId).toBe(was.parentId);
      expect(now.depth).toBe(was.depth);
      expect(now.status).toBe(was.status);
      expect(now.statusVersion).toBe(was.statusVersion);
    }
    expect(store.blockersOf(store.getIssue(task).id).map((b) => b.identifier)).toEqual([blocker]);
    expect(store.tree(programme)[0]!.children).toHaveLength(1);
    const view = milestones.get(m);
    expect(view.members.map((r) => [r.identifier, r.parent, r.nestedUnder])).toEqual([
      [epic, programme, null],
      [task, epic, epic],
    ]);
    expect(eventsOf(m).map((e) => e.kind)).toEqual(["issue_created", "milestone_member_added", "milestone_member_added"]);
    expect(eventsOf(m)[1]!.payload).toEqual({ identifier: epic, rank: 1024, position: 1, revision: 1 });
    expect(eventsOf(task).at(-1)).toEqual({ kind: "milestone_joined", payload: { milestone: m, revision: 2 } });
  });

  it("refuses a second direct milestone, a milestone as a member, and a self-member", () => {
    const m1 = newMilestone("M1");
    const m2 = newMilestone("M2");
    const t = store.createIssue({ title: "t" }).identifier;
    milestones.addMember(m1, t, {}, "vp");
    const second = refused(() => milestones.addMember(m2, t, {}, "vp"), "validation");
    expect(second.message).toContain(`already in ${m1}`);
    expect(second.detail).toEqual({ identifier: t, milestone: m1 });
    refused(() => milestones.addMember(m1, m2, {}, "vp"), "validation");
    refused(() => milestones.addMember(m1, m1, {}, "vp"), "validation");
    expect(order(m1)).toEqual([t]);
    expect(order(m2)).toEqual([]);
  });

  it("add of a present member is a no-op replay", () => {
    const m = newMilestone();
    const t = store.createIssue({ title: "t" }).identifier;
    const first = milestones.addMember(m, t, {}, "vp");
    expect(first.replayed).toBe(false);
    const again = milestones.addMember(m, t, {}, "vp");
    expect(again.replayed).toBe(true);
    expect(again.revision).toBe(first.revision);
    expect(eventsOf(m).filter((e) => e.kind === "milestone_member_added")).toHaveLength(1);
  });

  it("add with a position of a present member is a move", () => {
    const m = newMilestone();
    const [a, b, c] = ["a", "b", "c"].map((t) => store.createIssue({ title: t }).identifier) as [string, string, string];
    for (const t of [a, b, c]) milestones.addMember(m, t, {}, "vp");
    const moved = milestones.addMember(m, c, { before: a }, "vp");
    expect(moved.replayed).toBe(false);
    expect(order(m)).toEqual([c, a, b]);
    expect(moved.revision).toBe(4);
    expect(eventsOf(m).at(-1)).toEqual({
      kind: "milestone_member_moved",
      payload: { identifier: c, fromPosition: 3, toPosition: 1, rank: 512, revision: 4 },
    });
  });

  it("an epic and its child may both be members, and the child is marked nestedUnder", () => {
    const epic = store.createIssue({ title: "S", kind: "epic" }).identifier;
    const child = store.createChild(epic, { title: "S2" }).identifier;
    const grandchild = store.createChild(child, { title: "S2a" }).identifier;
    const m = newMilestone();
    milestones.addMember(m, child, {}, "vp");
    milestones.addMember(m, epic, {}, "vp");
    milestones.addMember(m, grandchild, {}, "vp");
    expect(milestones.get(m).members.map((r) => [r.identifier, r.nestedUnder])).toEqual([
      [child, epic],
      [epic, null],
      [grandchild, child],
    ]);
    expect(milestones.milestoneOf(grandchild)).toBe(m);
  });

  it("gates foreign work and still requires a local milestone", () => {
    const m = newMilestone();
    refused(() => milestones.addMember(m, "OTH-1", {}, "vp"), "feature_off");
    const error = refused(() => milestones.get("OTH-1"), "validation");
    expect(error.message).toContain("OTH-1 belongs to workspace prefix OTH, not test (TST)");
    expect(error.detail).toEqual({ identifier: "OTH-1", prefix: "OTH", workspace: "test" });
    for (const operation of [
      () => milestones.moveMember("OTH-1+2", { at: 1 }, "vp"),
      () => milestones.reorderMembers(m, ["OTH-1+2"], {}, "vp"),
    ]) {
      expect(refused(operation, "validation").detail).toEqual({ identifier: "OTH-1+2", prefix: "OTH", workspace: "test" });
    }
  });

  it("create-from-epic previews one membership and no hierarchy change, and writes nothing", () => {
    const programme = store.createIssue({ title: "R", kind: "epic" }).identifier;
    const epic = store.createChild(programme, { title: "S: opt-in cloud continuity", kind: "epic" }).identifier;
    store.createChild(epic, { title: "S1" });
    const issuesBefore = store.listIssues({ includeResolved: true }).length;
    const eventsBefore = store.listEvents(0, 1000).length;

    const preview = milestones.create({ fromEpic: epic, targetDate: "2026-10-31", preview: true }, "vp");
    expect(preview).toEqual({
      preview: true,
      milestone: { title: "S: opt-in cloud continuity", targetDate: "2026-10-31", startDate: null },
      members: [{ identifier: epic, position: 1 }],
      hierarchyChanges: [],
    });
    expect(store.listIssues({ includeResolved: true })).toHaveLength(issuesBefore);
    expect(store.listEvents(0, 1000)).toHaveLength(eventsBefore);
    expect(milestones.list()).toEqual([]);

    const created = milestones.create({ title: "October cut", fromEpic: epic, targetDate: "2026-10-31" }, "vp");
    expect(created.preview).toBe(false);
    if (created.preview) throw new Error("expected a commit");
    expect(created.hierarchyChanges).toEqual([]);
    expect(created.milestone).toMatchObject({ title: "October cut", kind: MILESTONE_KIND, targetDate: "2026-10-31" });
    expect(created.members.map((r) => ({ identifier: r.identifier, position: r.position }))).toEqual(preview.members);
    // The epic is still where it was, and its child was not copied in.
    expect(store.getIssue(epic).parentId).toBe(store.getIssue(programme).id);
    expect(created.members).toHaveLength(1);
    expect(created.progress).toMatchObject({ total: 1, countable: 1, percent: 0 });
    // A preview and a commit agree on a refusal too: the epic is now taken.
    refused(() => milestones.create({ fromEpic: epic, preview: true }, "vp"), "validation");
    refused(() => milestones.create({ fromEpic: epic }, "vp"), "validation");
    refused(() => milestones.create({}, "vp"), "validation");
  });
});

describe("order: sparse ranks and a per-milestone revision", () => {
  it("member order ignores priority, created_at and tree order", () => {
    const m = newMilestone();
    const low = store.createIssue({ title: "low", priority: "low" }).identifier;
    const epic = store.createIssue({ title: "epic", kind: "epic" }).identifier;
    const child = store.createChild(epic, { title: "child" }).identifier;
    const critical = store.createIssue({ title: "critical", priority: "critical" }).identifier;
    for (const t of [low, child, critical, epic]) milestones.addMember(m, t, {}, "vp");
    expect(order(m)).toEqual([low, child, critical, epic]);
    expect(ranks(m)).toEqual([1024, 2048, 3072, 4096]);
    store.updateIssue(low, { priority: "critical" }, "vp");
    land(child);
    expect(order(m)).toEqual([low, child, critical, epic]);

    milestones.addMember(m, store.createIssue({ title: "first" }).identifier, { at: 1 }, "vp");
    expect(ranks(m)[0]).toBe(512);
    milestones.moveMember(epic, { after: low }, "vp");
    expect(order(m).slice(0, 3)).toEqual(["TST-6", low, epic]);
    expect(ranks(m)[2]).toBe(1536);
  });

  it("renumbers when the gap is exhausted, in one transaction", () => {
    const m = newMilestone();
    const head = store.createIssue({ title: "head" }).identifier;
    milestones.addMember(m, head, {}, "vp");
    // 512, 256, 128, 64, 32, 16, 8, 4, 2, 1 — ten prepends fit; the eleventh exhausts the gap.
    for (let i = 0; i < 11; i += 1) {
      milestones.addMember(m, store.createIssue({ title: `p${i}` }).identifier, { at: 1 }, "vp");
    }
    const all = ranks(m);
    expect(all).toHaveLength(12);
    expect(all[0]).toBe(512);
    expect(all.slice(1)).toEqual(Array.from({ length: 11 }, (_, i) => (i + 1) * 1024));
    expect(new Set(all).size).toBe(12);
    expect(order(m).at(-1)).toBe(head);
    expect(milestones.get(m).revision).toBe(12);
  });

  it("a stale baseRevision is refused and the order stands", () => {
    const m = newMilestone();
    const [a, b] = ["a", "b"].map((t) => store.createIssue({ title: t }).identifier) as [string, string];
    milestones.addMember(m, a, {}, "vp");
    milestones.addMember(m, b, { baseRevision: 1 }, "vp");
    expect(milestones.get(m).revision).toBe(2);
    for (const op of [
      () => milestones.addMember(m, store.createIssue({ title: "c" }).identifier, { baseRevision: 1 }, "vp"),
      () => milestones.removeMember(m, a, { baseRevision: 1 }, "vp"),
      () => milestones.moveMember(b, { before: a, baseRevision: 1 }, "vp"),
      () => milestones.reorderMembers(m, [b, a], { baseRevision: 1 }, "vp"),
    ]) {
      const error = refused(op, "revision_conflict");
      expect(error.detail).toEqual({ currentRevision: 2 });
    }
    expect(order(m)).toEqual([a, b]);
    expect(milestones.get(m).revision).toBe(2);
  });

  it("bulk reorder is atomic and bumps the revision once", () => {
    const m = newMilestone();
    const [a, b, c] = ["a", "b", "c"].map((t) => store.createIssue({ title: t }).identifier) as [string, string, string];
    for (const t of [a, b, c]) milestones.addMember(m, t, {}, "vp");
    const view = milestones.reorderMembers(m, [c, a, b], { baseRevision: 3 }, "vp");
    expect(view.revision).toBe(4);
    expect(order(m)).toEqual([c, a, b]);
    expect(ranks(m)).toEqual([1024, 2048, 3072]);
    expect(eventsOf(m).at(-1)).toEqual({ kind: "milestone_members_reordered", payload: { order: [c, a, b], revision: 4 } });
    // Not a permutation: refused whole, nothing moves.
    expect(refused(() => milestones.reorderMembers(m, [a, b], {}, "vp"), "validation").detail).toEqual({ milestone: m, missing: [c] });
    refused(() => milestones.reorderMembers(m, [a, b, c, store.createIssue({ title: "d" }).identifier], {}, "vp"), "validation");
    refused(() => milestones.reorderMembers(m, [a, a, b], {}, "vp"), "validation");
    expect(order(m)).toEqual([c, a, b]);
    expect(milestones.get(m).revision).toBe(4);
  });

  it("removes a member, refuses a non-member as not_found, and moves between milestones", () => {
    const m1 = newMilestone("M1");
    const m2 = newMilestone("M2");
    const [a, b] = ["a", "b"].map((t) => store.createIssue({ title: t }).identifier) as [string, string];
    milestones.addMember(m1, a, {}, "vp");
    milestones.addMember(m1, b, {}, "vp");
    const removed = milestones.removeMember(m1, a, {}, "vp");
    expect(removed.members.map((r) => r.identifier)).toEqual([b]);
    expect(eventsOf(m1).at(-1)).toEqual({ kind: "milestone_member_removed", payload: { identifier: a, position: 1, revision: 3 } });
    expect(eventsOf(a).at(-1)).toEqual({ kind: "milestone_left", payload: { milestone: m1, revision: 3 } });
    refused(() => milestones.removeMember(m1, a, {}, "vp"), "not_found");
    refused(() => milestones.removeMember(m2, b, {}, "vp"), "not_found");
    refused(() => milestones.moveMember(a, { at: 1 }, "vp"), "not_found");
    refused(() => milestones.moveMember(b, {}, "vp"), "validation");

    const moved = milestones.moveMember(b, { to: m2 }, "vp");
    expect(moved.milestone.identifier).toBe(m2);
    expect(order(m1)).toEqual([]);
    expect(order(m2)).toEqual([b]);
    expect(milestones.get(m1).revision).toBe(4);
    expect(milestones.get(m2).revision).toBe(1);
    expect(eventsOf(m2).at(-1)).toEqual({
      kind: "milestone_member_moved",
      payload: { identifier: b, from: m1, to: m2, fromPosition: 1, toPosition: 1, rank: 1024, revision: 1 },
    });
    expect(milestones.milestoneOf(b)).toBe(m2);
  });
});

describe("progress", () => {
  it("progress reads categories, not status ids", () => {
    store.addStatus({ id: "shipped", category: "done", after: "done" }, "vp");
    const m = newMilestone();
    const epic = store.createIssue({ title: "E", kind: "epic" }).identifier;
    const t1 = store.createChild(epic, { title: "T1" }).identifier;
    const t2 = store.createChild(epic, { title: "T2" }).identifier;
    const s = store.createIssue({ title: "S" }).identifier;
    milestones.addMember(m, epic, {}, "vp");
    milestones.addMember(m, t2, {}, "vp");
    milestones.addMember(m, s, {}, "vp");
    store.updateIssue(t1, { assignee: "x" }, "x");
    store.updateIssue(t1, { status: "in_progress" }, "x");
    store.updateIssue(t1, { status: "shipped" }, "x");
    land(s);
    const { progress } = milestones.get(m);
    // {E, T1, T2, T2, S}: E is a parent and drops, T2 counts once.
    expect(progress).toEqual({
      total: 3,
      countable: 3,
      percent: 66,
      complete: false,
      counts: { unstarted: 1, ready: 0, active: 0, review: 0, gated: 0, blocked: 0, done: 2, cancelled: 0 },
    });
  });

  it("a done member is kept and counted", () => {
    const m = newMilestone();
    const t = store.createIssue({ title: "t" }).identifier;
    milestones.addMember(m, t, {}, "vp");
    land(t);
    const view = milestones.get(m);
    expect(view.members.map((r) => [r.identifier, r.status])).toEqual([[t, "done"]]);
    expect(view.progress).toMatchObject({ total: 1, countable: 1, percent: 100, complete: true });
    // Reopening is a category change on the next read, nothing is re-added.
    store.updateIssue(t, { status: "todo" }, "vp");
    expect(milestones.get(m).progress).toMatchObject({ percent: 0, complete: false });
    expect(milestones.get(m).members).toHaveLength(1);
  });
});

describe("lifecycle", () => {
  it("deleting a milestone frees its members and changes nothing about them", () => {
    const m = newMilestone();
    const epic = store.createIssue({ title: "E", kind: "epic" }).identifier;
    const child = store.createChild(epic, { title: "C" }).identifier;
    milestones.update(m, { targetDate: "2026-10-31" }, "vp");
    milestones.addMember(m, epic, {}, "vp");
    milestones.addMember(m, child, {}, "vp");
    const before = { epic: store.getIssue(epic), child: store.getIssue(child) };
    // The store has no deleteIssue; the cascade is the schema's, so raw SQL on this scratch db.
    store.db.prepare("DELETE FROM issues WHERE id = ?").run(store.getIssue(m).id);
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM milestone_meta").get()).toEqual({ n: 0 });
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM milestone_members").get()).toEqual({ n: 0 });
    expect(store.getIssue(epic)).toEqual(before.epic);
    expect(store.getIssue(child)).toEqual(before.child);
    expect(milestones.milestoneOf(child)).toBeNull();
  });

  it("deleting a member leaves the other ranks alone", () => {
    const m = newMilestone();
    const [a, b, c] = ["a", "b", "c"].map((t) => store.createIssue({ title: t }).identifier) as [string, string, string];
    for (const t of [a, b, c]) milestones.addMember(m, t, {}, "vp");
    store.db.prepare("DELETE FROM issues WHERE id = ?").run(store.getIssue(b).id);
    expect(order(m)).toEqual([a, c]);
    expect(ranks(m)).toEqual([1024, 3072]);
    expect(milestones.get(m).progress.total).toBe(2);
  });

  it("a membership survives rename, status change and re-parent", () => {
    const m = newMilestone();
    const e1 = store.createIssue({ title: "E1", kind: "epic" }).identifier;
    const e2 = store.createIssue({ title: "E2", kind: "epic" }).identifier;
    const t = store.createChild(e1, { title: "T" }).identifier;
    milestones.addMember(m, e1, {}, "vp");
    milestones.addMember(m, t, {}, "vp");
    store.updateIssue(t, { title: "T renamed" }, "vp");
    land(t);
    // No re-parent API in the store; the point is that the row keys on `issues.id`.
    store.db.prepare("UPDATE issues SET parent_id = ? WHERE id = ?").run(store.getIssue(e2).id, store.getIssue(t).id);
    const view = milestones.get(m);
    // E1 derived `done` from its only child landing — a parent's status is its
    // children's report, and membership does not change that.
    expect(view.members.map((r) => [r.identifier, r.title, r.status, r.parent, r.nestedUnder])).toEqual([
      [e1, "E1", "done", null, null],
      [t, "T renamed", "done", e2, null],
    ]);
    expect(milestones.milestoneOf(t)).toBe(m);
  });

  it("cancelling a milestone leaves its members open", () => {
    const m = newMilestone();
    const t = store.createIssue({ title: "t" }).identifier;
    milestones.addMember(m, t, {}, "vp");
    store.updateIssue(m, { status: "cancelled" }, "vp");
    expect(store.getIssue(t).status).toBe("backlog");
    expect(milestones.get(m).milestone.state).toBe("cancelled");
    expect(milestones.get(m).members).toHaveLength(1);
    expect(milestones.list().map((r) => r.milestone.identifier)).toEqual([]);
    expect(milestones.list({ all: true }).map((r) => r.milestone.identifier)).toEqual([m]);
  });

  it("lists by target date then identifier, with dateless milestones last", () => {
    const late = newMilestone("late");
    const none = newMilestone("none");
    const early = newMilestone("early");
    milestones.update(late, { targetDate: "2026-12-31" }, "vp");
    milestones.update(early, { targetDate: "2026-10-31" }, "vp");
    const rows = milestones.list();
    expect(rows.map((r) => r.milestone.identifier)).toEqual([early, late, none]);
    expect(rows[0]).toMatchObject({ memberCount: 0, revision: 0, next: null });
    expect(rows[0]).not.toHaveProperty("members");
  });
});

/**
 * STA-174 (R3d) — the two fields the QUEUE owns on the view. The resolver's own
 * rules are pinned in `store-queue-resolver.test.ts`; what is pinned here is
 * that the view reports them, and that the plan is what `list` sorts by.
 */
describe("the queue's two fields on the view", () => {
  it("fills planPosition and next from the resolver", () => {
    const m = newMilestone();
    const epic = store.createIssue({ title: "S", kind: "epic" }).identifier;
    const leaf = store.createIssue({ title: "S1", parent: epic }).identifier;
    milestones.addMember(m, epic, {}, "vp");
    // Not queued: no plan row, but the member work is real and is the next work.
    expect(milestones.get(m).milestone.planPosition).toBeNull();
    expect(milestones.get(m).next).toEqual({ identifier: leaf, position: 1 });

    store.queue().enqueue(m, {}, "vp");
    expect(milestones.get(m).milestone.planPosition).toBe(1);
    expect(milestones.get(m).next).toEqual({ identifier: leaf, position: 1 });
    // A milestone whose only work is done has no next: `next` is the resolver's
    // first ELIGIBLE row, not simply its first row.
    store.updateIssue(leaf, { status: "done" }, "vp");
    expect(milestones.get(m).next).toBeNull();
  });

  it("an unqueued milestone's next follows its member order, as a pickup scoped to it does", () => {
    const m = newMilestone();
    const a = store.createIssue({ title: "A" }).identifier;
    const b = store.createIssue({ title: "B" }).identifier;
    milestones.addMember(m, a, {}, "vp");
    milestones.addMember(m, b, {}, "vp");
    // The whole queue's unqueued band is in presentation sort (a before b); the person's
    // order puts b first, and that is what `next`, `list` and `queue next --scope` all name.
    milestones.moveMember(b, { before: a }, "vp");
    const scoped = store.queue().effectiveQueue({ scope: m }).next;
    expect(scoped?.identifier).toBe(b);
    expect(milestones.get(m).next).toEqual({ identifier: b, position: scoped!.position });
    expect(milestones.list()[0]!.next).toEqual({ identifier: b, position: scoped!.position });

    // A queued member is the plan's statement and comes before the milestone's own order.
    store.queue().enqueue(a, {}, "vp");
    expect(milestones.get(m).next).toEqual({ identifier: a, position: 1 });
    expect(store.queue().effectiveQueue({ scope: m }).next?.identifier).toBe(a);
  });

  it("sorts the list by plan position first, then by date", () => {
    const early = newMilestone("early");
    const late = newMilestone("late");
    milestones.update(early, { targetDate: "2026-10-31" }, "vp");
    milestones.update(late, { targetDate: "2026-12-31" }, "vp");
    // The plan is the human's statement and outranks the calendar: `late` is
    // queued, `early` is not.
    store.queue().enqueue(late, {}, "vp");
    expect(milestones.list().map((r) => [r.milestone.identifier, r.milestone.planPosition])).toEqual([
      [late, 1],
      [early, null],
    ]);
  });
});
