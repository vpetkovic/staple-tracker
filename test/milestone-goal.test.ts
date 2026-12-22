import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { MILESTONE_KIND, type MilestoneProgress } from "../src/core/milestones.js";
import {
  placeCriterionMarks,
  goalCounts,
  goalPace,
  isGoalMet,
  judgeCriterion,
  parseEvidence,
  criterionMarkFromValue,
  type CriterionMark,
  type EvidenceItem,
  type MemberPlan,
} from "../src/core/milestone-goal.js";
import { takeReason } from "../src/core/run-hook.js";
import { buildBrief } from "../src/core/run-brief.js";
import { RunStore, type ContinueAnswer } from "../src/core/run-store.js";
import { WorkspaceStore } from "../src/core/store.js";
import { criterionMarkFields } from "../src/core/milestone-marks.js";
import { StapleError, setClock } from "../src/core/types.js";

/**
 * Milestone goal mode: a milestone's description and criteria, the goal check (each
 * criterion judged by an agent, weighed by the tracker), the pace against the target date,
 * gating a milestone, and a run over a milestone working toward its goal through a real
 * store over real migrations, including the race the goal gate exists for: the last member
 * landing while the run works.
 */

const BOT = "bot";
const NOW = "2026-10-01T12:00:00.000Z";

function memStore(): WorkspaceStore {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  return new WorkspaceStore(db, "test", "TST");
}

let store: WorkspaceStore;
let runs: RunStore;
beforeEach(() => {
  store = memStore();
  store.addKind({ id: MILESTONE_KIND, label: "Milestone" }, "vp");
  runs = store.runs();
});
afterEach(() => setClock(null));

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

function issue(title: string, input: Record<string, unknown> = {}): string {
  return store.createIssue({ title, ...input }).identifier;
}

/** A milestone with criteria and two task members. */
function goalMilestone(criteria: string[] = ["Docs written", "Tests pass"]): { m: string; a: string; b: string } {
  const m = store.milestones().create({ title: "October", acceptanceCriteria: criteria }, "vp");
  if (m.preview) throw new Error("unreachable");
  const a = issue("A");
  const b = issue("B");
  store.milestones().addMember(m.milestone.identifier, a, {}, "vp");
  store.milestones().addMember(m.milestone.identifier, b, {}, "vp");
  return { m: m.milestone.identifier, a, b };
}

function cont(outcome?: "done" | "failed"): ContinueAnswer {
  return runs.continue({ actor: BOT, ...(outcome ? { outcome } : {}) });
}

const status = (ref: string) => store.getIssue(ref).status;
const gateOf = (ref: string) => store.gate(ref);

// ------------------------------------------------------------------ pure

describe("evidence and verdicts", () => {
  it("parses a ticket, a document on a ticket, and free text", () => {
    expect(parseEvidence(" tst-12 ")).toEqual({ kind: "ticket", value: "tst-12", ref: "TST-12", document: null });
    expect(parseEvidence("TST-12:plan")).toEqual({ kind: "document", value: "TST-12:plan", ref: "TST-12", document: "plan" });
    expect(parseEvidence("the README says so")).toMatchObject({ kind: "text", ref: null });
    expect(parseEvidence("iOS-17")).toMatchObject({ kind: "ticket", ref: "IOS-17" });
    expect(parseEvidence("Tested on iOS-17")).toMatchObject({ kind: "text", ref: null });
  });

  const mark = (over: Partial<CriterionMark> = {}): CriterionMark => ({
    position: 1,
    criterion: "Docs written",
    verdict: "met",
    evidence: ["TST-2"],
    note: null,
    markedBy: BOT,
    runId: null,
    markedAt: NOW,
    ...over,
  });
  const holds: EvidenceItem = { kind: "ticket", value: "TST-2", ref: "TST-2", document: null, status: "done", holds: true, problem: null, lapsed: false };
  const fails: EvidenceItem = { ...holds, status: "in_review", holds: false, problem: "TST-2 is in_review, not done" };
  const lapsed: EvidenceItem = { ...holds, status: "todo", holds: false, problem: "TST-2 is todo, not done", lapsed: true };

  it("unknown unless a mark stands: unmarked, reworded, or met on evidence that no longer holds", () => {
    expect(judgeCriterion(1, "Docs written", null, [])).toMatchObject({ verdict: "unknown", marked: null, why: "not marked yet" });
    expect(judgeCriterion(1, "Docs written and linked", mark(), [holds])).toMatchObject({ verdict: "unknown", marked: "met", why: expect.stringContaining("reworded") });
    expect(judgeCriterion(1, "Docs written", mark(), [fails])).toMatchObject({ verdict: "unknown", marked: "met", why: expect.stringContaining("TST-2 is in_review") });
    expect(judgeCriterion(1, "Docs written", mark(), [holds])).toMatchObject({ verdict: "met", why: null });
    // Unmet stands whatever its evidence says: evidence is what a met verdict rests on.
    expect(judgeCriterion(1, "Docs written", mark({ verdict: "unmet" }), [fails])).toMatchObject({ verdict: "unmet" });
  });

  it("says evidence that never held does not hold yet, and evidence that held since the mark no longer holds", () => {
    expect(judgeCriterion(1, "Docs written", mark(), [fails]).why).toBe("marked met, but its evidence does not hold yet: TST-2 is in_review, not done");
    expect(judgeCriterion(1, "Docs written", mark(), [lapsed]).why).toBe("marked met, but its evidence no longer holds: TST-2 is todo, not done");
    // One piece that held and lapsed is enough to say the mark once stood.
    expect(judgeCriterion(1, "Docs written", mark(), [fails, lapsed]).why).toMatch(/^marked met, but its evidence no longer holds: /);
  });

  it("a goal is met when every criterion is, and a goal with none has nothing left to show", () => {
    const met = judgeCriterion(1, "Docs written", mark(), [holds]);
    const unknown = judgeCriterion(2, "Tests pass", null, []);
    expect(goalCounts([met, unknown])).toEqual({ met: 1, unmet: 0, unknown: 1, total: 2 });
    expect(isGoalMet(goalCounts([met, unknown]))).toBe(false);
    expect(isGoalMet(goalCounts([met]))).toBe(true);
    expect(isGoalMet(goalCounts([]))).toBe(true);
  });
});

describe("pace against the target date", () => {
  const progress = (done: number, countable: number): MilestoneProgress => ({
    total: countable,
    countable,
    counts: { unstarted: countable - done, ready: 0, active: 0, review: 0, gated: 0, blocked: 0, done, cancelled: 0 },
    percent: countable === 0 ? null : Math.floor((done * 100) / countable),
    complete: countable > 0 && done === countable,
  });
  const plan = (over: Partial<MemberPlan>): MemberPlan => ({ ref: "TST-2", resolved: false, laborSeconds: 3600, remainingSeconds: 3600, partial: false, unplannedRefs: [], ...over });

  it("reads done, no target, overdue, no estimate, behind and on track, first match wins", () => {
    const at = (targetDate: string | null, plans: MemberPlan[], done = 0) => goalPace({ targetDate, now: NOW, progress: progress(done, 2), plans });
    expect(at("2026-09-01", [plan({ resolved: true })], 2).verdict).toBe("done");
    expect(at(null, [plan({})]).verdict).toBe("no_target");
    expect(at("2026-09-30", [plan({})])).toMatchObject({ verdict: "overdue", daysToTarget: -1 });
    expect(at("2026-10-05", [plan({ laborSeconds: null, remainingSeconds: null, partial: true })]).verdict).toBe("no_estimate");
    // 12 hours are left to the end of the target day; 20 hours of work are not.
    expect(at("2026-10-01", [plan({ remainingSeconds: 20 * 3600 })])).toMatchObject({ verdict: "behind", daysToTarget: 0 });
    expect(at("2026-10-01", [plan({ remainingSeconds: 10 * 3600 })])).toMatchObject({ verdict: "on_track", remainingSeconds: 36_000 });
  });

  it("adds the members' plans, a landed member leaves nothing remaining, and an unplanned open one makes it partial", () => {
    const pace = goalPace({
      targetDate: "2026-10-10",
      now: NOW,
      progress: progress(1, 3),
      plans: [
        plan({ ref: "TST-2", resolved: true, laborSeconds: 7200, remainingSeconds: 0 }),
        plan({ ref: "TST-3", laborSeconds: 3600, remainingSeconds: 3600 }),
        plan({ ref: "TST-4", laborSeconds: null, remainingSeconds: null, partial: true, unplannedRefs: ["TST-4"] }),
      ],
    });
    expect(pace).toMatchObject({ laborSeconds: 10_800, remainingSeconds: 3600, partial: true, unplannedRefs: ["TST-4"], leaves: { done: 1, countable: 3 }, daysToTarget: 9 });
    expect(pace.message).toContain("1h+");
    // A landed member that was never estimated owes nothing: it does not make the rest partial.
    const landedUnplanned = goalPace({
      targetDate: "2026-10-10",
      now: NOW,
      progress: progress(1, 2),
      plans: [plan({ ref: "TST-2", resolved: true, laborSeconds: null, remainingSeconds: null, partial: true, unplannedRefs: ["TST-2"] }), plan({ ref: "TST-3" })],
    });
    expect(landedUnplanned).toMatchObject({ remainingSeconds: 3600, partial: false, unplannedRefs: [], verdict: "on_track" });
  });
});

// ------------------------------------------------------------------ milestone store

describe("a milestone's description and criteria", () => {
  it("new and set take them; the view carries them; set clears them", () => {
    const created = store.milestones().create({ title: "October", description: "  Ship the goal  ", acceptanceCriteria: [" a ", "", "b"] }, "vp");
    if (created.preview) throw new Error("unreachable");
    const m = created.milestone.identifier;
    expect(created.milestone).toMatchObject({ description: "Ship the goal", acceptanceCriteria: ["a", "b"] });
    // They are the issue's own fields, so every issue surface shows them too.
    expect(store.getIssue(m)).toMatchObject({ description: "Ship the goal", acceptanceCriteria: ["a", "b"] });
    const set = store.milestones().update(m, { acceptanceCriteria: ["c"] }, "vp");
    expect(set.milestone).toMatchObject({ description: "Ship the goal", acceptanceCriteria: ["c"], targetDate: null });
    const cleared = store.milestones().update(m, { description: null, acceptanceCriteria: [] }, "vp");
    expect(cleared.milestone).toMatchObject({ description: null, acceptanceCriteria: [] });
    // A dates-only set leaves the goal alone.
    store.milestones().update(m, { acceptanceCriteria: ["d"] }, "vp");
    expect(store.milestones().update(m, { targetDate: "2026-10-31" }, "vp").milestone).toMatchObject({ acceptanceCriteria: ["d"], targetDate: "2026-10-31" });
  });
});

describe("gating a milestone", () => {
  it("accepts a milestone with members and holds its close; the members stay workable", () => {
    const { m, a, b } = goalMilestone();
    store.gateIssue(m, { owner: "VP" }, "vp");
    expect(gateOf(m)).toMatchObject({ state: "pending", owner: "VP" });
    // Nothing is queued through membership: both members are still the queue's to hand out.
    expect(store.queue().effectiveQueue({ actor: BOT, scope: m }).rows.map((row) => [row.identifier, row.eligibility])).toEqual([
      [a, "eligible"],
      [b, "eligible"],
    ]);
    store.updateIssue(a, { status: "done" }, "vp");
    store.updateIssue(b, { status: "done" }, "vp");
    // The gate is what keeps the landed milestone open for its review…
    expect(store.categoryOf(status(m))).toBe("gated");
    // …and approving it lets it land where its members say.
    store.approveGate(m, {}, "VP");
    expect(status(m)).toBe("done");
  });

  it("refuses a milestone with nothing in it, naming what to do", () => {
    const created = store.milestones().create({ title: "Empty" }, "vp");
    if (created.preview) throw new Error("unreachable");
    expect(refused(() => store.gateIssue(created.milestone.identifier, { owner: "VP" }, "vp"), "validation").message).toContain("no members and no children");
    // A leaf is still refused as before.
    expect(refused(() => store.gateIssue(issue("Leaf"), { owner: "VP" }, "vp"), "validation").message).toContain("no children, so there is nothing to queue");
  });
});

describe("Phase 2 evidence kinds", () => {
  const FILE = "0f8fad5b-d9cb-469f-a165-70867728950e";
  it("reads a CI run URL, a file and a source revision, and leaves every older shape as it was", () => {
    expect(parseEvidence(" https://ci.example.com/runs/42?attempt=2 ")).toEqual({ kind: "url", value: "https://ci.example.com/runs/42?attempt=2", ref: null, document: null });
    expect(parseEvidence(`attachment:${FILE.toUpperCase()}`)).toEqual({ kind: "attachment", value: `attachment:${FILE.toUpperCase()}`, ref: null, document: null, target: FILE });
    expect(parseEvidence("revision:fds-41@r2")).toEqual({ kind: "revision", value: "revision:fds-41@r2", ref: null, document: null, target: "FDS-41@r2" });
    expect(parseEvidence("revision:FDS-41@v1.21")).toMatchObject({ kind: "revision", target: "FDS-41@v1.21" });
    // Older evidence keeps its kind and its exact shape: no `target` key appears on it.
    expect(parseEvidence("TST-12")).toEqual({ kind: "ticket", value: "TST-12", ref: "TST-12", document: null });
    expect(parseEvidence("TST-12:plan")).toEqual({ kind: "document", value: "TST-12:plan", ref: "TST-12", document: "plan" });
    for (const note of ["see https://x.example.com", "attachment:not-a-uuid", "revision:FDS-41", "ftp://files.example.com/a", "https://"]) {
      expect(parseEvidence(note)).toMatchObject({ kind: "text", ref: null });
    }
  });

  it("a URL and a revision always hold; a file holds while it exists; a missing file is refused when marking", () => {
    const { m, a } = goalMilestone();
    const file = store.attachFile(a, { filename: "ci.log", bytes: Buffer.from("ok\n"), author: "vp" });
    const evidence = ["https://ci.example.com/runs/42", `attachment:${file.id}`, "revision:FDS-41@r2"];
    let view = store.milestones().markCriterion(m, 1, { verdict: "met", evidence }, BOT);
    expect(view.goal.criteria[0]).toMatchObject({ verdict: "met", why: null });
    expect(view.goal.criteria[0]!.evidence.map(item => [item.kind, item.holds])).toEqual([["url", true], ["attachment", true], ["revision", true]]);
    expect(refused(() => store.milestones().markCriterion(m, 2, { verdict: "met", evidence: [`attachment:${FILE}`] }, BOT), "not_found").message).toContain(FILE);

    store.removeFile(file.id, "vp");
    view = store.milestones().get(m);
    expect(view.goal.criteria[0]).toMatchObject({ verdict: "unknown", why: expect.stringContaining("no longer holds") });
    expect(view.goal.criteria[0]!.evidence[1]).toMatchObject({ kind: "attachment", holds: false, lapsed: true, problem: `attachment ${file.id} is gone` });
  });

  it("stores the source revisions a mark was judged against, and carries them in its criterion field", () => {
    const { m } = goalMilestone();
    const revisions = [{ sourceRepositoryId: "repo-fds", sourceIssueId: "issue-41", sourceIdentifier: "FDS-41", commit: "a".repeat(40), digest: null, number: 2, tag: "v1.21" }];
    store.milestones().markCriterion(m, 1, { verdict: "met", evidence: ["revision:FDS-41@r2"], revisions }, BOT);
    const id = store.getIssue(m).id;
    const field = criterionMarkFields(store.db, id).criterion1!;
    expect(field.revisions).toEqual(revisions);
    expect(criterionMarkFromValue(1, JSON.parse(JSON.stringify(field)))?.revisions).toEqual(revisions);
    expect(store.db.prepare("SELECT revisions FROM milestone_criterion_marks WHERE milestone_id = ?").get(id)).toEqual({ revisions: JSON.stringify(revisions) });

    // A mark without revisions keeps the shape it always had: no key, and a null column.
    store.milestones().markCriterion(m, 2, { verdict: "unmet", evidence: ["not yet"] }, BOT);
    expect(criterionMarkFields(store.db, id).criterion2).not.toHaveProperty("revisions");
    // A list this build cannot read whole is refused, as a partial ticket identity list is.
    expect(refused(() => store.milestones().markCriterion(m, 2, { verdict: "unmet", revisions: [{ ...revisions[0]!, commit: null, number: null, tag: null }] }, BOT), "validation").message).toContain("revision");
    expect(criterionMarkFromValue(1, { ...field, revisions: [{ sourceIdentifier: "FDS-41" }] })).toBeNull();
  });
});

describe("milestone criterion: judging one criterion", () => {
  it("records a verdict with evidence, and the check weighs the evidence every time it reads it", () => {
    const { m, a } = goalMilestone();
    let view = store.milestones().markCriterion(m, 1, { verdict: "met", evidence: [a, "the README"] }, BOT);
    // A cited ticket that is not done does not show what it shows yet.
    expect(view.goal.criteria[0]).toMatchObject({ verdict: "unknown", marked: "met", why: expect.stringContaining(`${a} is backlog, not done`) });
    store.updateIssue(a, { status: "done" }, "vp");
    view = store.milestones().get(m);
    expect(view.goal.criteria[0]).toMatchObject({ verdict: "met", markedBy: BOT, evidence: [expect.objectContaining({ kind: "ticket", ref: a, holds: true }), expect.objectContaining({ kind: "text" })] });
    expect(view.goal).toMatchObject({ counts: { met: 1, unmet: 0, unknown: 1, total: 2 }, met: false });
    // Reworded after it was judged: the verdict was about other words.
    view = store.milestones().update(m, { acceptanceCriteria: ["Docs written and linked", "Tests pass"] }, "vp");
    expect(view.goal.criteria[0]).toMatchObject({ verdict: "unknown", why: expect.stringContaining("reworded") });
  });

  it("says a cited ticket that never held does not hold yet, and one done since the mark and reopened no longer holds", () => {
    const { m, a, b } = goalMilestone();
    // Done and reopened BEFORE the mark: at the mark it did not hold, so it has not lapsed.
    store.updateIssue(b, { status: "done" }, "vp");
    store.updateIssue(b, { status: "todo" }, "vp");
    const before = Date.now();
    while (Date.now() === before) {
      // The mark lands in a later millisecond than the reopen, as it would in real use.
    }
    let view = store.milestones().markCriterion(m, 1, { verdict: "met", evidence: [a] }, BOT);
    view = store.milestones().markCriterion(m, 2, { verdict: "met", evidence: [b] }, BOT);
    expect(view.goal.criteria[0]!.why).toBe(`marked met, but its evidence does not hold yet: ${a} is backlog, not done`);
    expect(view.goal.criteria[0]!.evidence[0]).toMatchObject({ holds: false, lapsed: false });
    expect(view.goal.criteria[1]!.why).toBe(`marked met, but its evidence does not hold yet: ${b} is todo, not done`);
    // Done after the mark, then reopened: it held, and no longer does.
    store.updateIssue(a, { status: "done" }, "vp");
    expect(store.milestones().get(m).goal.criteria[0]).toMatchObject({ verdict: "met", why: null, evidence: [expect.objectContaining({ holds: true, lapsed: false })] });
    store.updateIssue(a, { status: "todo" }, "vp");
    view = store.milestones().get(m);
    expect(view.goal.criteria[0]!.why).toBe(`marked met, but its evidence no longer holds: ${a} is todo, not done`);
    expect(view.goal.criteria[0]!.evidence[0]).toMatchObject({ holds: false, lapsed: true });
  });

  it("refuses foreign evidence without a repository identity before it can count as a note", () => {
    const { m } = goalMilestone();
    store.setSetting("labs.coordination", true, "vp", { via: "settings" });
    const ms = store.milestones();
    const before = ms.markCriterion(m, 1, { verdict: "unmet", note: "Still waiting" }, BOT);
    for (const ref of ["SDK-3+1", "SDK-3"]) {
      const error = refused(() => ms.markCriterion(m, 1, { verdict: "met", evidence: [ref] }, BOT), "validation");
      expect(error.message).toContain("repository identity");
      expect(ms.get(m).goal.criteria[0]).toEqual(before.goal.criteria[0]);
    }
  });

  it("cites a document by ticket:key and refuses what it cannot find", () => {
    const { m, a } = goalMilestone();
    store.putDocument(a, "plan", "the plan", { author: BOT });
    expect(store.milestones().markCriterion(m, 2, { verdict: "met", evidence: [`${a}:plan`] }, BOT).goal.criteria[1]).toMatchObject({ verdict: "met" });
    expect(refused(() => store.milestones().markCriterion(m, 2, { verdict: "met", evidence: [`${a}:nope`] }, BOT), "not_found").message).toContain('no document "nope"');
    expect(refused(() => store.milestones().markCriterion(m, 2, { verdict: "met", evidence: ["TST-999"] }, BOT), "not_found").message).toContain("TST-999");
    expect(refused(() => store.milestones().markCriterion(m, 2, { verdict: "met", evidence: ["ZZZ-1:plan"] }, BOT), "validation").message).toContain("ZZZ");
    for (const ref of ["ZZZ-1", "ZZZ-1+2"]) {
      expect(refused(() => store.milestones().markCriterion(m, 2, { verdict: "met", evidence: [ref] }, BOT), "feature_off").detail)
        .toMatchObject({ flag: "coordination", ws: "test" });
    }
  });

  it("refuses a met verdict without evidence, a position out of range, a milestone without criteria, and a follow-up without a goal run", () => {
    const { m } = goalMilestone();
    expect(refused(() => store.milestones().markCriterion(m, 1, { verdict: "met" }, BOT), "validation").message).toContain("needs evidence");
    expect(refused(() => store.milestones().markCriterion(m, 3, { verdict: "unknown" }, BOT), "validation").message).toContain("criteria 1 to 2");
    expect(refused(() => store.milestones().markCriterion(m, 1, { verdict: "met", evidence: ["x"], followUp: { title: "More" } }, BOT), "validation").message).toContain("unmet");
    expect(refused(() => store.milestones().markCriterion(m, 1, { verdict: "unmet", followUp: { title: "More" } }, BOT), "validation").message).toContain("goal run");
    const bare = store.milestones().create({ title: "Bare" }, "vp");
    if (bare.preview) throw new Error("unreachable");
    expect(refused(() => store.milestones().markCriterion(bare.milestone.identifier, 1, { verdict: "unknown" }, BOT), "validation").message).toContain("no acceptance criteria");
  });

  it("the view's pace reads the members' certified plans", () => {
    const { m, a, b } = goalMilestone();
    store.setEstimate(a, 3600, "vp");
    store.setEstimate(b, 7200, "vp");
    store.milestones().update(m, { targetDate: "2026-10-03" }, "vp");
    setClock(() => Date.parse(NOW));
    store.updateIssue(a, { status: "done" }, "vp");
    expect(store.milestones().get(m).goal.pace).toMatchObject({ laborSeconds: 10_800, remainingSeconds: 7200, partial: false, daysToTarget: 2, verdict: "on_track", leaves: { done: 1, countable: 2 } });
  });
});

// ------------------------------------------------------------------ goal runs

describe("a run over a milestone is a goal run", () => {
  it("gates to --gate-owner, else to VP, whoever the milestone's assignee is", () => {
    const { m } = goalMilestone();
    store.updateIssue(m, { assignee: "someone-else" }, "vp");
    const byDefault = runs.start({ actor: BOT, scope: m });
    expect(byDefault.goal).toMatchObject({ gateOwner: "VP", childCap: 5, children: [] });
    expect(gateOf(m)).toMatchObject({ state: "pending", owner: "VP" });
    runs.stop(byDefault.id, "vp");
    expect(runs.start({ actor: "other-bot", scope: m, gateOwner: "  Alice " }).goal).toMatchObject({ gateOwner: "Alice" });
  });

  it("refuses goal settings on any other scope, and a negative cap", () => {
    const epic = issue("Epic", { kind: "epic" });
    issue("Child", { parent: epic });
    expect(refused(() => runs.start({ actor: BOT, scope: epic, gateOwner: "VP" }), "validation").message).toContain("milestone --scope");
    expect(refused(() => runs.start({ actor: BOT, scope: "queue", goalChildCap: 2 }), "validation").message).toContain("milestone --scope");
    const { m } = goalMilestone();
    expect(refused(() => runs.start({ actor: BOT, scope: m, gateOwner: "VP", goalChildCap: -1 }), "validation").message).toContain("--goal-cap");
    expect(runs.start({ actor: BOT, scope: epic }).goal).toBeNull();
  });

  it("gates the milestone at start, and its own gate is not a gate_pending stop", () => {
    const { m, a } = goalMilestone();
    const run = runs.start({ actor: BOT, scope: m, gateOwner: "VP" });
    expect(gateOf(m)).toMatchObject({ state: "pending", owner: "VP", requestedBy: `goal-run:${BOT}` });
    expect(run.goal!.gatedAt).toBe(gateOf(m)!.requestedAt);
    expect(runs.status(run.id).facts!.pendingGates).toEqual([]);
    const take = cont();
    expect(take).toMatchObject({ action: "take", ref: a });
    expect(take.goal).toMatchObject({ milestone: { identifier: m }, counts: { total: 2, unknown: 2 }, gate: { state: "pending", ownedByRun: true }, children: { cap: 5, created: 0, left: 5 } });
  });

  it("THE RACE: the last member landing, by the run or by anyone else, never closes the milestone unreviewed", () => {
    const { m, a, b } = goalMilestone();
    runs.start({ actor: BOT, scope: m, gateOwner: "VP" });
    expect(cont()).toMatchObject({ action: "take", ref: a });
    // Somebody else lands the other member while the run is still on its ticket…
    store.checkoutIssue(b, "someone-else");
    store.updateIssue(b, { status: "done" }, "someone-else");
    // …and the run lands the last one.
    store.updateIssue(a, { status: "done" }, BOT);
    expect(store.categoryOf(status(m))).toBe("gated");
    expect(gateOf(m)).toMatchObject({ state: "pending" });
  });

  it("the same landing without a goal run closes the milestone: the gate is what holds it", () => {
    const { m, a, b } = goalMilestone();
    store.updateIssue(a, { status: "done" }, "vp");
    store.updateIssue(b, { status: "done" }, "vp");
    expect(status(m)).toBe("done");
  });

  it("scope empty short of the goal: creates a goal-check ticket, attributed to the run, and takes it", () => {
    const { m, a, b } = goalMilestone();
    const run = runs.start({ actor: BOT, scope: m, gateOwner: "VP" });
    store.updateIssue(a, { status: "done" }, "vp");
    store.updateIssue(b, { status: "done" }, "vp");
    expect(runs.status(run.id).decision).toMatchObject({ stop: false, goalCheck: { counts: { met: 0, total: 2 } } });
    const take = cont();
    if (take.action !== "take") throw new Error(`expected a take, got ${take.action}`);
    const ticket = store.getIssue(take.ref);
    expect(ticket).toMatchObject({ title: "Goal check: October", createdBy: BOT, originKind: "run", originId: `${run.id}/1`, labels: ["goal-check"], checkoutAgent: BOT });
    expect(ticket.description).toContain(`staple milestone criterion ${m} <n> --met`);
    expect(store.milestones().milestoneOf(take.ref)).toBe(m);
    expect(take.run.goal!.children).toEqual([{ identifier: take.ref, title: "Goal check: October", status: ticket.status, purpose: "goal_check" }]);
    expect(take.goal!.children).toEqual({ cap: 5, created: 1, left: 4, refs: [take.ref] });
    // The session's brief says it is the goal check, how to mark, and to close it itself.
    const brief = buildBrief({ ref: take.ref, title: take.title, workspace: "/w", db: "/w/db", runId: run.id, actor: BOT, finish: "in_review", instructions: null, goal: take.goal, goalCheck: true });
    expect(brief).toContain(`is the goal check of ${m}`);
    expect(brief).toContain("--follow-up");
    expect(brief).toContain(`staple done ${take.ref} --json`);
    expect(brief).not.toContain(`staple status ${take.ref} in_review`);
  });

  it("follow-ups are attributed to the run and capped; past the cap the run stops budget goal_children", () => {
    const { m, a, b } = goalMilestone();
    const run = runs.start({ actor: BOT, scope: m, gateOwner: "VP", goalChildCap: 2 });
    store.updateIssue(a, { status: "done" }, "vp");
    store.updateIssue(b, { status: "done" }, "vp");
    const check = cont();
    if (check.action !== "take") throw new Error("expected the goal check");
    const view = store.milestones().markCriterion(m, 2, { verdict: "unmet", evidence: ["no tests"], followUp: { title: "Write the tests" } }, BOT);
    const followUp = view.goal.criteria[1]!.evidence.at(-1)!.ref!;
    expect(store.getIssue(followUp)).toMatchObject({ originKind: "run", originId: `${run.id}/2`, labels: ["goal-follow-up"], createdBy: BOT, acceptanceCriteria: ["Tests pass"] });
    expect(view.goal.criteria[1]).toMatchObject({ verdict: "unmet", runId: run.id });
    expect(refused(() => store.milestones().markCriterion(m, 1, { verdict: "unmet", followUp: { title: "More docs" } }, BOT), "validation").message).toContain("cap of 2");
    store.updateIssue(check.ref, { status: "done" }, BOT);
    expect(cont()).toMatchObject({ action: "take", ref: followUp });
    store.updateIssue(followUp, { status: "done" }, BOT);
    // Still not met, and no room for another goal check.
    const stop = cont();
    expect(stop).toMatchObject({ action: "stop", reason: "budget", detail: { budget: "goal_children", childCap: 2, created: 2 }, run: { state: "stopped" } });
    expect(stop.goal!.gate).toMatchObject({ state: "pending", ownedByRun: true });
    expect(store.categoryOf(status(m))).toBe("gated");
  });

  it("every criterion met: stops goal_met, completed, the milestone left gated to its owner; approval lands it", () => {
    const { m, a, b } = goalMilestone();
    const run = runs.start({ actor: BOT, scope: m, gateOwner: "VP" });
    store.updateIssue(a, { status: "done" }, "vp");
    store.updateIssue(b, { status: "done" }, "vp");
    store.milestones().markCriterion(m, 1, { verdict: "met", evidence: [a] }, BOT);
    store.milestones().markCriterion(m, 2, { verdict: "met", evidence: [b] }, BOT);
    const stop = cont();
    expect(stop).toMatchObject({ action: "stop", reason: "goal_met", detail: { milestone: m, counts: { met: 2, total: 2 } }, run: { id: run.id, state: "completed", stop: { reason: "goal_met" } } });
    expect(stop.goal).toMatchObject({ met: true, gate: { state: "pending", owner: "VP", ownedByRun: true } });
    expect(store.categoryOf(status(m))).toBe("gated");
    store.approveGate(m, {}, "VP");
    expect(status(m)).toBe("done");
  });

  it("a person's changes_requested holds the close while the run works, and goal_met gates it again", () => {
    const { m, a, b } = goalMilestone(["Docs written"]);
    runs.start({ actor: BOT, scope: m, gateOwner: "VP" });
    store.requestChanges(m, { comment: "not yet" }, "VP");
    store.updateIssue(a, { status: "done" }, "vp");
    store.updateIssue(b, { status: "done" }, "vp");
    // Still open: the objection holds the close.
    expect(store.isResolvedStatus(status(m))).toBe(false);
    store.milestones().markCriterion(m, 1, { verdict: "met", evidence: [a] }, BOT);
    expect(cont()).toMatchObject({ action: "stop", reason: "goal_met", goal: { gate: { state: "pending", ownedByRun: true } } });
    expect(gateOf(m)).toMatchObject({ state: "pending", requestedBy: `goal-run:${BOT}` });
  });

  it("an approved gate is history: the run gates again before it adds a member", () => {
    const { m, a, b } = goalMilestone();
    runs.start({ actor: BOT, scope: m, gateOwner: "VP" });
    store.approveGate(m, {}, "VP");
    expect(gateOf(m)).toMatchObject({ state: "approved" });
    store.updateIssue(a, { status: "done" }, "vp");
    // Approved means reviewed, so the milestone may land on its own now; one member is left.
    store.updateIssue(b, { status: "done" }, "vp");
    expect(status(m)).toBe("done");
    // A milestone a person let land is their decision: the run ends as any run does.
    expect(cont()).toMatchObject({ action: "stop", reason: "scope_empty" });
  });

  it("a goal-check ticket re-gates an approved milestone before it joins, so it cannot be the one that closes it", () => {
    const { m, a, b } = goalMilestone();
    const run = runs.start({ actor: BOT, scope: m, gateOwner: "VP" });
    store.updateIssue(a, { status: "done" }, "vp");
    store.approveGate(m, {}, "VP");
    store.updateIssue(b, { status: "done" }, "vp");
    // Approved with every member landed: it closed. Reopen it by hand to the band, as a person might.
    store.updateIssue(m, { status: "backlog" }, "vp");
    const take = cont();
    expect(take).toMatchObject({ action: "take", goal: { gate: { state: "pending", ownedByRun: true } } });
    expect(runs.get(run.id).goal!.gatedAt).toBe(gateOf(m)!.requestedAt);
  });

  it("with the run's other rules: a goal check the strict plan refuses waits out_of_order and is created once", () => {
    const { m, a, b } = goalMilestone();
    const run = runs.start({ actor: BOT, scope: m, gateOwner: "VP" });
    store.updateIssue(a, { status: "done" }, "vp");
    store.updateIssue(b, { status: "done" }, "vp");
    const queued = issue("Queued elsewhere");
    store.queue().mutate("add", { ref: queued }, "vp");
    store.setSetting("queue.policy", "strict", "vp");
    const first = cont();
    expect(first).toMatchObject({ action: "wait", reason: "out_of_order", goal: { children: { created: 1, left: 4 } } });
    expect(first.run!.goal!.children).toHaveLength(1);
    // Asked again: the same ticket is offered, as ordinary work, and no second one is made.
    expect(cont()).toMatchObject({ action: "wait", reason: "out_of_order" });
    expect(runs.get(run.id).goal!.children).toHaveLength(1);
    store.setSetting("queue.policy", "advisory", "vp");
    expect(cont()).toMatchObject({ action: "take", ref: first.run!.goal!.children[0]!.identifier });
  });

  it("with the run's other rules: a milestone that is no longer one reads scope_gone with no goal, and never throws", () => {
    const { m, a, b } = goalMilestone();
    const run = runs.start({ actor: BOT, scope: m, gateOwner: "VP" });
    for (const member of [a, b]) store.milestones().removeMember(m, member, {}, "vp");
    store.updateIssue(m, { kind: "task" }, "vp");
    expect(runs.status(run.id)).toMatchObject({ decision: { stop: true, reason: "scope_gone" } });
    expect(cont()).toMatchObject({ action: "stop", reason: "scope_gone", run: { state: "stopped" } });
    // The scope is a task now: there is no goal to read, and reading it does not throw.
    expect(runs.status(run.id).goal).toBeNull();
  });

  it("the goal check's brief asks for the review the driver checks", () => {
    const brief = buildBrief({ ref: "TST-9", title: "Goal check: October", workspace: "/w", db: "/w/db", runId: "r", actor: BOT, finish: "in_review", instructions: null, goal: null, goalCheck: true });
    // No goal section without a goal, but the finish still closes it.
    expect(brief).toContain("staple done TST-9 --json");
    const { m } = goalMilestone();
    runs.start({ actor: BOT, scope: m, gateOwner: "VP" });
    const goal = runs.goalReport(runs.liveRunOf(BOT));
    const withGoal = buildBrief({ ref: "TST-9", title: "Goal check: October", workspace: "/w", db: "/w/db", runId: "r", actor: BOT, finish: "in_review", instructions: null, goal, goalCheck: true });
    expect(withGoal).toContain('staple comment TST-9 "review: ..."');
    expect(withGoal).toContain("a goal check included");
  });

  it("the run's gate holds the milestone's close, not its parented children: the run works them", () => {
    const created = store.milestones().create({ title: "Parent milestone", acceptanceCriteria: ["Done"] }, "vp");
    if (created.preview) throw new Error("unreachable");
    const m = created.milestone.identifier;
    const child = issue("Filed under the milestone", { parent: m });
    const run = runs.start({ actor: BOT, scope: m });
    expect(gateOf(m)).toMatchObject({ state: "pending", requestedBy: `goal-run:${BOT}` });
    expect(store.queuedBy(child)).toBeNull();
    expect(cont()).toMatchObject({ action: "take", ref: child });
    store.updateIssue(child, { status: "done" }, BOT);
    // Its last work landed: the run's gate still holds the close.
    expect(store.categoryOf(status(m))).toBe("gated");
    runs.stop(run.id, "vp");
    // A person's gate is unchanged: it holds the children beneath it.
    const other = store.milestones().create({ title: "Person-gated" }, "vp");
    if (other.preview) throw new Error("unreachable");
    const held = issue("Held", { parent: other.milestone.identifier });
    store.gateIssue(other.milestone.identifier, { owner: "VP" }, "vp");
    expect(store.queuedBy(held)).toMatchObject({ identifier: other.milestone.identifier, owner: "VP" });
  });

  it("an empty milestone is gated at start, so a member added later cannot land it unreviewed", () => {
    const created = store.milestones().create({ title: "Empty at start", acceptanceCriteria: ["Done"] }, "vp");
    if (created.preview) throw new Error("unreachable");
    const m = created.milestone.identifier;
    runs.start({ actor: BOT, scope: m });
    expect(gateOf(m)).toMatchObject({ state: "pending", owner: "VP" });
    const added = issue("Added by a person");
    store.milestones().addMember(m, added, {}, "vp");
    expect(cont()).toMatchObject({ action: "take", ref: added });
    store.updateIssue(added, { status: "done" }, BOT);
    expect(store.categoryOf(status(m))).toBe("gated");
    // The goal is checked, not skipped.
    expect(cont()).toMatchObject({ action: "take", goal: { counts: { total: 1 } } });
  });

  it("every continue puts the gate back: approved mid-run, it is reopened before the next take", () => {
    const { m, a } = goalMilestone();
    runs.start({ actor: BOT, scope: m });
    store.approveGate(m, {}, "VP");
    expect(gateOf(m)).toMatchObject({ state: "approved" });
    expect(cont()).toMatchObject({ action: "take", ref: a, goal: { gate: { state: "pending", byGoalRun: true, ownedByRun: true } } });
  });

  it("two goal runs over one milestone share the run gate: neither stops gate_pending on the other's", () => {
    const { m, a, b } = goalMilestone();
    const first = runs.start({ actor: BOT, scope: m });
    const second = runs.start({ actor: "other-bot", scope: m });
    expect(second.goal!.gatedAt).toBeNull();
    expect(runs.status(second.id).decision).toEqual({ stop: false });
    expect(runs.continue({ actor: BOT, run: first.id })).toMatchObject({ action: "take", ref: a });
    expect(runs.continue({ actor: "other-bot", run: second.id })).toMatchObject({ action: "take", ref: b, goal: { gate: { byGoalRun: true, ownedByRun: false } } });
  });

  it("a goal-check ticket is a new ticket against --max-tickets: at the budget the run stops before creating one", () => {
    const { m, a, b } = goalMilestone();
    const run = runs.start({ actor: BOT, scope: m, maxTickets: 2 });
    expect(cont()).toMatchObject({ action: "take", ref: a });
    store.updateIssue(a, { status: "done" }, BOT);
    expect(cont()).toMatchObject({ action: "take", ref: b });
    store.updateIssue(b, { status: "done" }, BOT);
    expect(cont()).toMatchObject({ action: "stop", reason: "budget", detail: { budget: "tickets", maxTickets: 2 } });
    expect(runs.get(run.id).goal!.children).toEqual([]);
    expect(store.categoryOf(status(m))).toBe("gated");
  });

  it("the goal-run marker is reserved: no actor can claim it, and it exempts only a milestone's gate", () => {
    const epic = issue("Epic", { kind: "epic" });
    const child = issue("Child", { parent: epic });
    expect(refused(() => store.gateIssue(epic, { owner: "VP" }, "goal-run:mallory"), "validation").message).toContain("reserved");
    // Even arriving by another road (a synced row), the marker on a non-milestone holds as any gate does.
    store.gateIssue(epic, { owner: "VP" }, "vp");
    store.db.prepare("UPDATE issues SET gate_requested_by = 'goal-run:mallory' WHERE identifier = ?").run(epic);
    expect(store.queuedBy(child)).toMatchObject({ identifier: epic });
  });

  it("a goal already met ends goal_met even when the ticket budget is spent", () => {
    const { m, a, b } = goalMilestone(["Docs written"]);
    runs.start({ actor: BOT, scope: m, maxTickets: 1 });
    expect(cont()).toMatchObject({ action: "take", ref: a });
    store.updateIssue(a, { status: "done" }, BOT);
    store.updateIssue(b, { status: "done" }, "vp");
    store.milestones().markCriterion(m, 1, { verdict: "met", evidence: [a] }, BOT);
    expect(cont()).toMatchObject({ action: "stop", reason: "goal_met" });
  });

  it("a person's changes requested on the milestone stops the run gate_pending, saying so, instead of waiting for ever", () => {
    const created = store.milestones().create({ title: "Objected", acceptanceCriteria: ["Done"] }, "vp");
    if (created.preview) throw new Error("unreachable");
    const m = created.milestone.identifier;
    issue("Parented", { parent: m });
    store.gateIssue(m, { owner: "VP" }, "vp");
    store.requestChanges(m, { comment: "not like this" }, "VP");
    runs.start({ actor: BOT, scope: m });
    const answer = cont();
    expect(answer).toMatchObject({ action: "stop", reason: "gate_pending", detail: { gates: [expect.objectContaining({ identifier: m, state: "changes_requested", owner: "VP" })] } });
    if (answer.action === "stop") expect(answer.message).toContain("changes requested by VP");
  });

  it("a person may gate over the run's gate: theirs wins, stops the run, and the run does not gate over it", () => {
    const { m } = goalMilestone();
    const run = runs.start({ actor: BOT, scope: m });
    expect(gateOf(m)).toMatchObject({ requestedBy: `goal-run:${BOT}` });
    store.gateIssue(m, { owner: "VP", comment: "I will review this myself" }, "vp");
    expect(gateOf(m)).toMatchObject({ state: "pending", requestedBy: "vp" });
    expect(runs.continue({ actor: BOT, run: run.id })).toMatchObject({ action: "stop", reason: "gate_pending" });
    expect(gateOf(m)).toMatchObject({ state: "pending", requestedBy: "vp" });
    // A person's pending gate is not replaced by another person.
    expect(refused(() => store.gateIssue(m, { owner: "Other" }, "other"), "conflict").message).toContain("already gated");
  });
});

describe("where a stored mark reads", () => {
  const mark = (position: number, criterion: string, markedAt: string, markedBy = "x") => ({ position, criterion, markedAt, markedBy });
  const read = (criteria: string[], marks: ReturnType<typeof mark>[]) => {
    const { placed, superseded, cleared } = placeCriterionMarks(criteria, marks);
    return {
      placed: Object.fromEntries([...placed].map(([at, m]) => [at, `${m.criterion}@${m.markedAt}`])),
      superseded: superseded.map((m) => `${m.criterion}@${m.markedAt}`),
      cleared: cleared.map((m) => `${m.criterion}@${m.markedAt}`),
    };
  };
  it("follows its words to the criterion an edit moved, and stays in place as a reword when they are gone", () => {
    expect(read(["B", "C"], [mark(3, "C", "t1")])).toEqual({ placed: { 2: "C@t1" }, superseded: [], cleared: [] });
    expect(read(["A", "B2"], [mark(2, "B", "t1")])).toEqual({ placed: { 2: "B@t1" }, superseded: [], cleared: [] });
    expect(read(["A", "B"], [mark(3, "C", "t1")])).toEqual({ placed: {}, superseded: [], cleared: ["C@t1"] });
  });
  it("reads the later of two judgements of one criterion, and never reads one as a reword of another", () => {
    // [A,B,C,D] became [B,C,D]: one device judged C at 2 after the edit, the other at 3 before it.
    expect(read(["B", "C", "D"], [mark(2, "C", "t1"), mark(3, "C", "t2")])).toEqual({ placed: { 2: "C@t2" }, superseded: ["C@t1"], cleared: [] });
    expect(read(["B", "C", "D"], [mark(2, "C", "t2"), mark(3, "C", "t1")])).toEqual({ placed: { 2: "C@t2" }, superseded: ["C@t1"], cleared: [] });
    // Two criteria with the same words keep a mark each.
    expect(read(["X", "X"], [mark(1, "X", "t1"), mark(2, "X", "t2")])).toEqual({ placed: { 1: "X@t1", 2: "X@t2" }, superseded: [], cleared: [] });
  });
});

describe("detached findings during a goal run", () => {
  it.each(["goal_met", "goal_check", "goal_children"])("preserves %s before optional work", mode => {
    const { m, a, b } = goalMilestone(mode === "goal_met" ? [] : ["Check evidence"]);
    const finding = issue("Detached finding", { foundIn: a });
    runs.start({ actor: BOT, scope: m, followUps: "drain_all", goalChildCap: mode === "goal_children" ? 0 : 1 });
    for (const ref of [a, b]) store.updateIssue(ref, { status: "done" });
    const answer = cont();
    if (mode === "goal_check") expect(answer).toMatchObject({ action: "take", title: "Goal check: October" });
    else expect(answer).toMatchObject({
      reason: mode === "goal_met" ? "goal_met" : "budget",
      detail: { followUps: { parked: [{ identifier: finding }] }, ...(mode === "goal_children" ? { budget: mode } : {}) },
    });
    expect(store.getIssue(finding).checkoutAgent).toBeNull();
  });

  it("fills a wait without using the goal cap or adding membership", () => {
    const { m, a, b } = goalMilestone();
    const f = issue("Optional while waiting", { foundIn: a });
    store.checkoutIssue(a, "peer");
    store.checkoutIssue(b, "peer");
    runs.start({ actor: BOT, scope: m, followUps: "drain_all", goalChildCap: 0 });
    const answer = cont();
    expect(answer).toMatchObject({ action: "take", ref: f, followUp: { foundIn: a }, goal: { children: { created: 0 } } });
    if (answer.action !== "take") throw new Error("expected a drain");
    const brief = buildBrief({
      ref: answer.ref, title: answer.title, workspace: "/w", db: "/w/db", runId: answer.run.id,
      actor: BOT, finish: "in_review", instructions: null, goal: answer.goal, followUp: answer.followUp,
    });
    for (const text of [brief, takeReason({ answer, db: "/w/db" })]) {
      expect(text.split(`Follow-up from ${a}`)).toHaveLength(2);
      expect(text).not.toContain("staple milestone criterion");
      expect(text).toContain(`--found-in ${f}`);
    }
    expect(store.queue().scopeMembership(m).contains(store.getIssue(f).id)).toBe(false);
  });
});
