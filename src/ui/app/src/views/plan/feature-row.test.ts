/**
 * One Features row as words and marks (feature-row.ts): its ring and title, its one cue and one
 * chip, its stage, progress, the Next cell's one signal in order, and its dates; and a horizon's
 * second line. Ideas and plain epics alike.
 */
import { describe, expect, it } from "vitest";
import type { PlanStepData } from "@/lib/plan-types";
import { feature, horizon, idea, planOf, shippedFeature } from "./fixtures";
import { dateWords, horizonLine, inProgressOrder, nextCell, nextSignals, rowChip, rowCue, rowProgress, rowRing, rowStage, titleCue, type RowContext } from "./feature-row";
import { unifiedSection, type UnifiedRow } from "./roadmap-model";

const context: RowContext = { today: "2026-12-15", horizonDate: (id) => (id === "past" ? "2026-12-01" : "2027-03-01") };
const step = (extra: Partial<PlanStepData>): PlanStepData => ({ ideaId: "x", title: "x", parentId: null, parentTitle: null, horizonId: null, state: "shaped", need: "scaffold", who: "agent", instruction: "", ...extra });

/** The rows a plan's section lists, flattened, by title. */
function rows(over: Parameters<typeof planOf>[0], horizonId: string | null = "now"): Record<string, UnifiedRow> {
  const plan = planOf({ horizons: [horizon("now"), horizon("past", { date: "2026-12-01" })], ...over });
  const all: UnifiedRow[] = [];
  const walk = (list: UnifiedRow[]) => list.forEach((row) => (all.push(row), walk(row.children)));
  walk(unifiedSection(plan, horizonId));
  return Object.fromEntries(all.map((row) => [row.title, row]));
}

describe("a row's ring and title", () => {
  const r = rows({
    ideas: [
      idea("a", { title: "Live", state: "started", underway: true, percent: 40 }),
      idea("b", { title: "Quiet", state: "started", percent: 40 }),
      idea("c", { title: "No percent", state: "started", percent: null }),
      idea("d", { title: "Shaped" }),
      idea("e", { title: "Thinking", state: "exploring", maturity: "exploring" }),
      idea("f", { title: "Raw", state: "raw", maturity: "raw" }),
    ],
    features: [feature("g", { title: "Untouched", state: "not_started", leaves: 2, doneLeaves: 0, percent: 0 }), shippedFeature("h", "2026-12-02T00:00:00.000Z", { title: "Done" })],
  });

  it("fills a started ring to the server's percent, blue while it is worked on now, grey otherwise, a dot with no percent", () => {
    expect(rowRing(r.Live!)).toEqual({ kind: "filled", tone: "live", percent: 40 });
    expect(rowRing(r.Quiet!)).toEqual({ kind: "filled", tone: "quiet", percent: 40 });
    expect(rowRing(r["No percent"]!)).toEqual({ kind: "filled", tone: "quiet", percent: null });
  });

  it("leaves shaped and a plain epic not started hollow, thinking dashed, shipped a check", () => {
    expect(rowRing(r.Shaped!).kind).toBe("hollow");
    expect(rowRing(r.Untouched!).kind).toBe("hollow");
    expect(rowRing(r.Thinking!).kind).toBe("dashed");
    expect(rowRing(r.Raw!).kind).toBe("dashed");
    expect(rowRing(r.Done!).kind).toBe("check");
  });

  it("sets a moving title in medium, a thought or shipped one in the secondary tone", () => {
    expect(titleCue(r.Live!)).toEqual({ strong: true, quiet: false });
    expect(titleCue(r.Shaped!)).toEqual({ strong: false, quiet: false });
    expect(titleCue(r.Thinking!)).toEqual({ strong: false, quiet: true });
    expect(titleCue(r.Done!)).toEqual({ strong: false, quiet: true });
  });
});

describe("a row's one cue", () => {
  it("is Needs you only when the server says the next step is the person's, and leads every other cue", () => {
    const r = rows({ ideas: [idea("a", { title: "Asked", late: true, openQuestions: 2, nextStep: step({ need: "answer_questions", who: "person", questions: ["a", "b"] }) }), idea("b", { title: "Agent's", openQuestions: 2, nextStep: step({ need: "answer_questions", who: "agent" }) })] });
    expect(rowCue(r.Asked!, context)).toEqual({ text: "Needs you", tone: "you" });
    // Open questions whose step is not the person's are only questions.
    expect(rowCue(r["Agent's"]!, context)).toEqual({ text: "2 questions", tone: "warn" });
  });

  it("then Overdue (an idea's own, a plain epic's horizon date passed), Start overdue, Blocked", () => {
    const r = rows({ ideas: [idea("a", { title: "Late", late: true, notStarted: true }), idea("b", { title: "Slow", notStarted: true, blockedBy: ["x"] }), idea("c", { title: "Stuck", blockedBy: ["x"] })] });
    expect(rowCue(r.Late!, context)?.text).toBe("Overdue");
    expect(rowCue(r.Slow!, context)?.text).toBe("Start overdue");
    expect(rowCue(r.Stuck!, context)?.text).toBe("Blocked");
    const epics = rows({ features: [feature("p", { title: "On a past horizon", horizonId: "past" })] }, "past");
    expect(rowCue(epics["On a past horizon"]!, context)?.text).toBe("Overdue");
    const shipped = rows({ ideas: [idea("d", { title: "Shipped late", state: "shipped", late: true })] });
    expect(rowCue(shipped["Shipped late"]!, context)).toBeNull();
  });
});

describe("a row's one chip", () => {
  it("names where a sub-feature is carried instead, then research, then the parent it is part of, then its milestone", () => {
    const r = rows({
      horizons: [horizon("now"), horizon("next", { name: "Next" })],
      ideas: [idea("p", { title: "Parent" }), idea("k", { title: "Elsewhere", parentId: "p", horizonId: "next", carriedBy: "next" })],
      features: [
        feature("r", { title: "Research", researchOnly: true, milestone: { id: "m", identifier: "ACM-M", title: "Beta" } }),
        feature("m", { title: "Promised", milestone: { id: "m", identifier: "ACM-M", title: "Beta" } }),
      ],
    });
    expect(rowChip(r.Elsewhere!)).toEqual({ kind: "horizon", text: "Next" });
    expect(rowChip(r.Research!)).toEqual({ kind: "research", text: "Research" });
    expect(rowChip(r.Promised!)).toEqual({ kind: "milestone", text: "Beta" });
    expect(rowChip({ ...r.Promised!, parentTitle: "Checkout" })).toEqual({ kind: "part", text: "Part of Checkout" });
  });
});

describe("a row's stage and progress", () => {
  it("says a plain epic has no plan only in its stage's name", () => {
    const r = rows({ ideas: [idea("a", { title: "Planned" })], features: [feature("b", { title: "Plain" })] });
    expect(rowStage(r.Planned!)).toEqual({ word: "Shaped", plain: false, label: "Shaped" });
    expect(rowStage(r.Plain!)).toEqual({ word: "Started", plain: true, label: "Started, no plan" });
  });

  it("draws a bar for the server's percent, and words otherwise: planned, tasks, unsized, 100% incomplete", () => {
    const units = (done: number, open: number, planned: number) => ({ done, open, planned, total: done + open + planned });
    const r = rows({
      ideas: [
        idea("a", { title: "Halfway", state: "started", percent: 50, own: units(1, 1, 0) }),
        idea("b", { title: "Whole but open", state: "started", percent: 100, own: units(2, 0, 0) }),
        idea("c", { title: "Planned", own: units(0, 0, 5) }),
        idea("d", { title: "No size", unsized: true }),
      ],
      features: [feature("e", { title: "Epic" }), feature("f", { title: "Empty epic", leaves: 0, doneLeaves: 0, percent: 0 }), shippedFeature("g", "2026-12-02T00:00:00.000Z", { title: "Shipped epic" })],
    });
    expect(rowProgress(r.Halfway!)).toEqual({ percent: 50, text: "50%", warn: false });
    expect(rowProgress(r["Whole but open"]!)).toEqual({ percent: null, text: "100% incomplete", warn: true });
    expect(rowProgress(r.Planned!).text).toBe("5 planned");
    expect(rowProgress(r["No size"]!).text).toBe("Unsized");
    expect(rowProgress(r.Epic!)).toEqual({ percent: 40, text: "40%", warn: false });
    expect(rowProgress(r["Empty epic"]!).text).toBe("Unsized");
    expect(rowProgress(r["Shipped epic"]!)).toEqual({ percent: null, text: "3 tasks", warn: false });
  });
});

describe("the Next cell", () => {
  it("leads with who is on it, then what the person owes, then what is late, and lists the rest", () => {
    const r = rows({
      ideas: [
        idea("a", {
          title: "Busy",
          state: "started",
          late: true,
          planned: { start: "2026-11-01", target: "2026-12-10" },
          activeWork: { ref: "ACM-7", agent: "claude", status: "in_progress" },
          nextStep: step({ need: "answer_questions", who: "person", questions: ["one"] }),
        }),
      ],
    });
    const cell = nextCell(r.Busy!, context);
    expect(cell.lead).toEqual({ kind: "agent", text: "claude on ACM-7", tone: "live" });
    expect(cell.rest.map((signal) => signal.text)).toEqual(["1 question for you", "Was due Dec 10"]);
    expect(cell.summary).toBe("claude on ACM-7. 1 question for you. Was due Dec 10");
  });

  it("names what it waits on, its plan step, then its activity", () => {
    const r = rows({
      ideas: [
        idea("a", { title: "Waiting", nextStep: step({ need: "wait", waitingOn: { records: [{ id: "x", title: "Extension platform", state: "started" }] } }) }),
        idea("b", { title: "Ready", nextStep: step({ need: "scaffold" }) }),
      ],
      features: [feature("q", { title: "Quiet one", lastActivityAt: "2026-12-03T00:00:00.000Z" }), feature("m", { title: "Moving one", moving: true, lastActivityAt: "2026-12-14T00:00:00.000Z" })],
    });
    expect(nextSignals(r.Waiting!, context)[0]).toMatchObject({ kind: "waiting", text: "Waiting on Extension platform", tone: "warn" });
    // A start still ahead is a date, in the neutral tone: amber is kept for what is overdue or waiting.
    const later = rows({ ideas: [idea("s", { title: "Later", nextStep: step({ need: "wait", waitingOn: { start: "2027-01-12" } }) })] });
    expect(nextSignals(later.Later!, context)[0]).toEqual({ kind: "step", text: "Starts Jan 12", tone: null });
    expect(nextSignals(r.Ready!, context)[0]).toMatchObject({ kind: "step", text: "Ready to scaffold" });
    expect(nextSignals(r["Quiet one"]!, context)[0]!.text).toBe("Quiet 12 days · 6 open");
    expect(nextSignals(r["Moving one"]!, context)[0]!.text).toBe("Moved 1 day ago · 6 open");
  });

  it("says nothing on a shipped row", () => {
    const r = rows({ features: [shippedFeature("s", "2026-12-02T00:00:00.000Z", { title: "Shipped" })] });
    expect(nextSignals(r.Shipped!, context)).toEqual([]);
  });
});

describe("a row's dates", () => {
  it("prints the shipped day, By, From, Started, and in Not scheduled how long since anything moved", () => {
    const r = rows({
      ideas: [idea("a", { title: "Targeted", planned: { start: null, target: "2027-01-09" } }), idea("b", { title: "Starting", planned: { start: "2027-01-12", target: null } })],
      features: [feature("c", { title: "Begun" }), shippedFeature("d", "2026-12-02T10:00:00.000Z", { title: "Shipped" })],
    });
    expect(dateWords(r.Targeted!, context)).toBe("By Jan 9");
    expect(dateWords(r.Starting!, context)).toBe("From Jan 12");
    expect(dateWords(r.Begun!, context)).toBe("Started Dec 1");
    expect(dateWords(r.Shipped!, context)).toBe("Dec 2");
    expect(dateWords(r.Begun!, { ...context, activeWhenUnplanned: true })).toBe("Active 5d ago");
    expect(dateWords({ ...r.Begun!, lastActivityAt: "2026-12-15T08:00:00.000Z" }, { ...context, activeWhenUnplanned: true })).toBe("Active today");
  });
});

describe("a horizon's second line", () => {
  const units = { done: 12, open: 16, planned: 0 };
  it("counts by phase when several hold rows", () => {
    expect(horizonLine({ open: 11, inProgress: 4, upNext: 6, exploring: 1, shipped: 2 }, units)).toBe("4 in progress · 6 up next · 1 exploring · 2 shipped");
  });
  it("says two or fewer open beside what shipped", () => {
    expect(horizonLine({ open: 2, inProgress: 1, upNext: 1, exploring: 0, shipped: 6 }, units)).toBe("2 open · 6 shipped");
  });
  it("adds the work under one phase, or what is planned", () => {
    expect(horizonLine({ open: 2, inProgress: 2, upNext: 0, exploring: 0, shipped: 0 }, units)).toBe("2 in progress · 12 done, 16 open");
    expect(horizonLine({ open: 1, inProgress: 0, upNext: 1, exploring: 0, shipped: 0 }, { done: 0, open: 0, planned: 5 })).toBe("1 up next · 5 planned");
    expect(horizonLine({ open: 0, inProgress: 0, upNext: 0, exploring: 0, shipped: 0 }, units)).toBe("Nothing here yet");
  });
});

it("lists In progress with what is worked on now first, then in the person's order", () => {
  const r = rows({ ideas: [idea("a", { title: "First", state: "started" }), idea("b", { title: "Second", state: "started", underway: true })] });
  expect(inProgressOrder([r.First!, r.Second!]).map((row) => row.title)).toEqual(["Second", "First"]);
});
