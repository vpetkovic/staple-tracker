/**
 * A ticket's acceptance criteria carry marks as a milestone's do: a verdict with the evidence it
 * rests on, weighed again at every read, following its words across a criteria edit, and shown
 * on the ticket only once there is one. Real store, real migrations.
 */
import { StatementSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { markCriterion, ticketsCriteriaMarks } from "../src/core/criterion-marks.js";
import { openDb } from "../src/core/db.js";
import { moveIdentifier, withRenumberAcknowledged } from "../src/core/identifier-moves.js";
import { heldMarks } from "../src/core/milestone-marks.js";
import { MILESTONE_KIND } from "../src/core/milestones.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { StapleError, type Issue } from "../src/core/types.js";
import { ticketCard } from "../src/mcp-ticket-card.js";

let store: WorkspaceStore;
let ticket: Issue;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "APP");
  ticket = store.createIssue({ title: "Receipts", acceptanceCriteria: ["Tests pass", "Docs written", "Released"] });
});

function refused(fn: () => unknown, code: string): string {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(StapleError);
    expect((error as StapleError).code).toBe(code);
    return (error as StapleError).message;
  }
  throw new Error(`expected a ${code} error`);
}

const met = (position: number, ...evidence: string[]) => markCriterion(store, ticket.id, position, { verdict: "met", evidence }, "judge");
const verdicts = () => store.context(ticket.id).criteriaMarks!.criteria.map((criterion) => criterion.verdict);

const howFar = (id: string) => ticketsCriteriaMarks(store, [{ id, criteria: store.getIssue(id).acceptanceCriteria ?? [] }]).get(id);

describe("marking a ticket's criteria", () => {
  it("records the verdict with its evidence and who judged it, and the ticket shows it", () => {
    markCriterion(store, ticket.id, 1, { verdict: "met", evidence: ["https://ci.example.com/runs/7", " "], note: " green " }, "judge");
    const marks = markCriterion(store, ticket.id, 2, { verdict: "unmet" }, "judge");

    expect(marks.counts).toEqual({ met: 1, unmet: 1, unknown: 1, total: 3 });
    expect(marks.met).toBe(false);
    expect(marks.criteria[0]).toMatchObject({
      position: 1, text: "Tests pass", verdict: "met", marked: "met", note: "green", markedBy: "judge", runId: null, why: null,
      evidence: [{ kind: "url", value: "https://ci.example.com/runs/7", holds: true }],
    });
    expect(marks.criteria[2]).toMatchObject({ verdict: "unknown", marked: null, why: "not marked yet" });
    expect(store.context(ticket.id).criteriaMarks).toEqual(marks);
  });

  it("says nothing on a ticket with no marks, for one statement, and none without criteria", () => {
    const bare = store.createIssue({ title: "Bare" });
    expect(store.context(ticket.id)).not.toHaveProperty("criteriaMarks");
    expect(store.context(bare.id)).not.toHaveProperty("criteriaMarks");

    const reads = (ref: string): string[] => {
      const spies = (["get", "all"] as const).map((method) => vi.spyOn(StatementSync.prototype, method));
      try {
        store.context(ref);
        return spies.flatMap((spy) => spy.mock.contexts.map((statement) => (statement as unknown as StatementSync).sourceSQL));
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    };
    const withCriteria = reads(ticket.id);
    expect(withCriteria.filter((sql) => sql.includes("milestone_criterion_marks"))).toHaveLength(1);
    expect(withCriteria.length - reads(bare.id).length).toBe(1);
  });

  it("weighs a met mark again at each read: its cited ticket or document has to hold", () => {
    const fix = store.createIssue({ title: "The fix" });
    met(1, fix.identifier);
    expect(store.context(ticket.id).criteriaMarks!.criteria[0]).toMatchObject({ verdict: "unknown", marked: "met", why: expect.stringContaining("does not hold yet") });
    store.updateIssue(fix.id, { status: "done" }, "dev");
    expect(verdicts()[0]).toBe("met");

    store.putDocument(ticket.id, "plan", "The plan", { author: "dev" });
    met(2, `${ticket.identifier}:plan`);
    const file = store.attachFile(ticket.id, { filename: "run.txt", bytes: Buffer.from("ok\n"), author: "dev" });
    met(3, `attachment:${file.id}`);
    expect(verdicts()).toEqual(["met", "met", "met"]);
  });

  it("refuses what it refuses on a milestone, and writes nothing", () => {
    expect(refused(() => met(1), "validation")).toContain("needs evidence");
    expect(refused(() => met(4, "x"), "validation")).toContain("criteria 1 to 3");
    expect(refused(() => met(1, "APP-99"), "not_found")).toContain("APP-99");
    expect(refused(() => met(1, `${ticket.identifier}:nope`), "not_found")).toContain("nope");
    expect(refused(() => markCriterion(store, ticket.id, 1, { verdict: "maybe" as never }, "judge"), "validation")).toContain("met, unmet or unknown");
    const bare = store.createIssue({ title: "Bare" });
    expect(refused(() => markCriterion(store, bare.id, 1, { verdict: "unmet" }, "judge"), "validation")).toContain(`staple criteria ${bare.identifier} --add`);
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM milestone_criterion_marks").get()).toEqual({ n: 0 });
  });

  it("is one event on the ticket, and touches no milestone row and no other field of the ticket", () => {
    const before = store.getIssue(ticket.id);
    met(2, "read it");
    expect(store.db.prepare("SELECT issue_id, actor, payload FROM events WHERE kind = 'criterion_marked'").all()).toEqual([
      { issue_id: ticket.id, actor: "judge", payload: JSON.stringify({ identifier: ticket.identifier, position: 2, criterion: "Docs written", verdict: "met", evidence: ["read it"] }) },
    ]);
    expect(store.getIssue(ticket.id)).toEqual(before);
    store.updateIssue(ticket.id, { removeCriteria: [1] }, "dev");
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM milestone_meta WHERE issue_id = ?").get(ticket.id)).toEqual({ n: 0 });
  });

  it("follows its words across a criteria edit, reads unknown when reworded, and goes with a removed criterion", () => {
    met(1, "green");
    met(2, "read it");
    markCriterion(store, ticket.id, 3, { verdict: "unmet" }, "judge");
    const { criteriaChange } = store.updateIssueResult(ticket.id, { acceptanceCriteria: ["Docs written", "Released everywhere"] }, "dev");
    expect(criteriaChange!.marks).toMatchObject({
      kept: [{ criterion: "Docs written", from: 2, to: 1 }],
      cleared: [{ criterion: "Tests pass" }, { criterion: "Released" }],
    });
    expect(verdicts()).toEqual(["met", "unknown"]);
    store.updateIssue(ticket.id, { acceptanceCriteria: ["Docs published", "Released everywhere"] }, "dev");
    expect(store.context(ticket.id).criteriaMarks!.criteria[0]).toMatchObject({ verdict: "unknown", marked: "met", why: expect.stringContaining("reworded") });
  });

  it("refuses a number this ticket left, as every write does, until the move is acknowledged", () => {
    const number = ticket.identifier;
    moveIdentifier(store.db, ticket.id, "APP-41");
    const next = store.createIssue({ title: "Took the number", acceptanceCriteria: ["Ships"] });
    moveIdentifier(store.db, next.id, number);
    const mark = () => markCriterion(store, number, 1, { verdict: "unmet" }, "judge");
    expect(refused(mark, "conflict")).toContain("--ack-renumber");
    expect(heldMarks(store.db, next.id).size).toBe(0);
    expect(withRenumberAcknowledged(true, mark).counts.unmet).toBe(1);
  });

  it("costs a marked ticket the same reads however many criteria cite text or a URL", () => {
    const reads = () => {
      const spies = (["get", "all"] as const).map((method) => vi.spyOn(StatementSync.prototype, method));
      try {
        store.context(ticket.id);
        return spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    };
    const unmarked = reads();
    met(1, "green");
    const one = reads();
    met(2, "https://ci.example.com/runs/7");
    met(3, "seen", "again");
    expect(reads()).toBe(one);
    // The marks, and this workspace's own identity.
    expect(one - unmarked).toBeLessThanOrEqual(1);
  });
});

describe("a milestone through the same call", () => {
  it("is the milestone's own mark, and its context stays as it was", () => {
    store.addKind({ id: MILESTONE_KIND, label: "Milestone" }, "vp");
    const created = store.milestones().create({ title: "October", acceptanceCriteria: ["Ships"] }, "vp");
    if (created.preview) throw new Error("unreachable");
    const marks = markCriterion(store, created.milestone.id, 1, { verdict: "met", evidence: ["seen"] }, "judge");
    const { pace, ...goal } = store.milestones().get(created.milestone.id).goal;
    expect(marks).toEqual(goal);
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'milestone_criterion_marked'").get()).toEqual({ n: 1 });
    expect(store.context(created.milestone.id)).not.toHaveProperty("criteriaMarks");
    expect(howFar(created.milestone.id)).toEqual({ met: 1, total: 1, unmet: [] });
  });
});

describe("what a gate reads", () => {
  it("counts the met criteria and names every other position, marked unmet, lapsed or never marked", () => {
    expect(howFar(ticket.id)).toEqual({ met: 0, total: 3, unmet: [1, 2, 3] });
    met(1, "green");
    met(2, store.createIssue({ title: "Open" }).identifier);
    markCriterion(store, ticket.id, 3, { verdict: "unmet" }, "judge");
    expect(howFar(ticket.id)).toEqual({ met: 1, total: 3, unmet: [2, 3] });
    expect(howFar(store.createIssue({ title: "Bare" }).id)).toEqual({ met: 0, total: 0, unmet: [] });
  });
});

describe("the ticket card", () => {
  const drawn = () => ticketCard(store, ticket.id, null).criteria.map((criterion) => criterion.mark);

  it("draws the marks once there is one, and before that a finished ticket's criteria as met", () => {
    expect(drawn()).toEqual(["open", "open", "open"]);
    store.updateIssue(ticket.id, { status: "done" }, "dev");
    expect(drawn()).toEqual(["met", "met", "met"]);
    met(1, "green");
    markCriterion(store, ticket.id, 2, { verdict: "unmet" }, "judge");
    expect(drawn()).toEqual(["met", "unmet", "open"]);
  });
});
