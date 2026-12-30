/**
 * The feature page's Work, Overview and Timeline as data: sections in plan order with live and
 * planned rows, what Overview lists for a started feature, and the Timeline's rows. Invented
 * records only.
 */
import { describe, expect, it } from "vitest";
import type { IdeaData, IdeaDetailData } from "@/lib/plan-types";
import type { IssueDetail, IssueRow, ScopedGraph, StatusCategory } from "@/lib/types";
import { detail, issue } from "../detail-fixture";
import { featureWorkSections, liveWorkOf, plannedTotal, workSummary } from "./feature-work-model";
import { goalAndAcceptance, overviewLayout, startedLists, whatShipped } from "./feature-overview-model";
import { localDay, timelineRows, timelineSpan } from "./feature-timeline-model";

const CATEGORY: Record<string, StatusCategory> = {
  backlog: "unstarted",
  todo: "ready",
  in_progress: "active",
  in_review: "review",
  awaiting_approval: "gated",
  blocked: "blocked",
  done: "done",
  cancelled: "cancelled",
};
const categoryOf = (status: string): StatusCategory => CATEGORY[status] ?? "unstarted";

function row(id: string, identifier: string, parentId: string | null, status: string, patch: Partial<IssueRow["issue"]> = {}, blockedBy: string[] = []): IssueRow {
  return { workspace: "acme", issue: issue({ id, identifier, parentId, status: status as never, title: `Title ${identifier}`, ...patch }), claim: null, deps: { blockedBy, blocks: [] } };
}

function idea(patch: Partial<IdeaData>): IdeaData {
  return {
    underway: false, activeWork: null, moving: false, lastActivityAt: "2026-01-01T00:00:00.000Z",
    id: "x",
    identifier: null,
    number: null,
    promoted: false,
    kind: "idea",
    title: "x",
    description: null,
    briefLine: null,
    maturity: "exploring",
    stage: "exploring",
    parentId: "epic-1",
    horizonId: null,
    planned: { start: null, target: null },
    baseline: null,
    rank: 1,
    links: [],
    explorations: [],
    missingLinks: [],
    linkCount: 0,
    resolvedLinks: 0,
    units: { done: 0, open: 0, planned: 0, total: 0 },
    unsized: false,
    own: { done: 0, open: 0, planned: 0, total: 0 },
    umbrella: false,
    carriedBy: null,
    progress: null,
    percent: null,
    actual: { start: null, end: null, forecastEnd: null },
    late: false,
    notStarted: false,
    delivered: null,
    childIds: [],
    openQuestions: 0,
    planIncomplete: [],
    completeness: { starred: 3, starredTotal: 3, filled: 5, total: 10 },
    dependsOn: [],
    blockedBy: [],
    heldBy: null,
    state: "exploring",
    actions: [],
    shapeProposal: null,
    nextStep: null,
    createdAt: "2026-11-21T10:00:00Z",
    updatedAt: "2026-11-21T10:00:00Z",
    ...patch,
  };
}

function record(root: IdeaData, children: IdeaData[]): IdeaDetailData {
  return {
    idea: root,
    parent: null,
    children,
    horizon: null,
    brief: null,
    questions: [{ text: "Which regions?", resolved: false }],
    decisions: [],
    linked: [],
    exploration: [],
    plan: { goal: "Pay in one page", context: null, breakdown: [], acceptance: ["Card saved", "Receipt sent"], dependencies: [], outOfScope: null, risks: null, sources: [] },
    completeness: { starred: 3, starredTotal: 3, filled: 8, total: 10 },
    missingForShaped: [],
    planWarnings: [],
    breakdownRevision: "r1",
    scaffold: null,
    today: "2026-12-15",
  };
}

// A started feature APP-1 with: its own task APP-2 (in review); a started sub-feature APP-3 (a promoted
// idea, I-APP-4) with APP-5 done, APP-6 in progress and APP-7 todo after APP-6; a shaped sub-idea I-APP-8
// that is not scaffolded, with two planned rows; and a plain sub-epic APP-9 with APP-10 blocked by APP-99
// outside the feature.
const subStarted = idea({ id: "sub-3", identifier: "APP-3", number: "I-APP-4", promoted: true, kind: "epic", title: "Card form", state: "started", maturity: "shaped", rank: 1, units: { done: 1, open: 2, planned: 0, total: 3 }, percent: 33, actual: { start: "2026-12-01", end: null, forecastEnd: "2026-12-20" }, planned: { start: "2026-12-01", target: "2026-12-18" } });
const subShaped = idea({ id: "sub-8", identifier: null, number: "I-APP-8", title: "Receipts", state: "shaped", maturity: "shaped", rank: 2, actions: [{ id: "scaffold", label: "Scaffold epic and tasks", who: "anyone" }] });
const subDropped = idea({ id: "sub-11", number: "I-APP-11", title: "Wallets", state: "dropped", maturity: "dropped", rank: 3 });

const root = idea({ id: "epic-1", identifier: "APP-1", number: "I-APP-1", promoted: true, kind: "epic", title: "Checkout", state: "started", maturity: "shaped", parentId: null, planned: { start: "2026-12-01", target: "2026-12-24" }, actual: { start: "2026-12-02", end: null, forecastEnd: "2026-12-28" } });

const feature: IssueDetail = detail({
  workspace: "acme",
  issue: issue({ id: "epic-1", identifier: "APP-1", kind: "epic", title: "Checkout", status: "in_progress", ideaNumber: "I-APP-1" }),
  planRecord: record(root, [subStarted, subShaped, subDropped]),
});

const rows: IssueRow[] = [
  row("epic-1", "APP-1", null, "in_progress", { kind: "epic" }),
  row("t-2", "APP-2", "epic-1", "in_review"),
  row("sub-3", "APP-3", "epic-1", "in_progress", { kind: "epic", ideaNumber: "I-APP-4" }),
  row("t-5", "APP-5", "sub-3", "done", { startedAt: "2026-12-02T09:00:00Z", completedAt: "2026-12-04T09:00:00Z" }),
  row("t-6", "APP-6", "sub-3", "in_progress", { startedAt: "2026-12-05T09:00:00Z" }),
  row("t-7", "APP-7", "sub-3", "todo", {}, ["APP-6"]),
  row("epic-9", "APP-9", "epic-1", "in_progress", { kind: "epic" }),
  row("t-10", "APP-10", "epic-9", "blocked", {}, ["APP-99"]),
  row("t-12", "APP-12", "epic-1", "cancelled"),
  row("other", "APP-99", null, "in_progress"),
];

const graph: ScopedGraph = {
  scope: { root: "APP-1", workspace: "acme", kind: "feature", title: "Checkout" },
  nodes: [
    { id: "APP-1", workspace: "acme", title: "Checkout", status: "in_progress", kind: "epic", parent: null },
    { id: "I-APP-8", workspace: "acme", title: "Receipts", status: "backlog", kind: "idea", parent: "APP-1" },
    { id: "I-APP-8/R1", workspace: "acme", title: "Receipt template", status: "backlog", kind: "task", parent: "I-APP-8", planned: true, estimate: "1d" },
    { id: "I-APP-8/R2", workspace: "acme", title: "Send on payment", status: "backlog", kind: "task", parent: "I-APP-8", planned: true, estimate: "4h" },
    { id: "APP-99", workspace: "acme", title: "Payments API", status: "in_progress", kind: "task", parent: null, outside: true },
  ],
  edges: [{ from: "I-APP-8/R1", to: "I-APP-8/R2", cross: false, kind: "blocks", planned: true }],
};

describe("a feature's Work", () => {
  const sections = featureWorkSections(feature, rows, graph, categoryOf);

  it("lists its own work first, then each sub-feature in plan order, leaving a dropped one out", () => {
    expect(sections.map((section) => section.sub?.title ?? "own")).toEqual(["own", "Card form", "Receipts", `Title APP-9`]);
  });

  it("gives each live ticket to the sub-feature it is under, open first, finished folded, cancelled left out", () => {
    const own = sections[0]!;
    expect(own.open.map((r) => r.issue.identifier)).toEqual(["APP-2"]);
    const card = sections[1]!;
    expect(card.open.map((r) => r.issue.identifier)).toEqual(["APP-6", "APP-7"]);
    expect(card.done.map((r) => r.issue.identifier)).toEqual(["APP-5"]);
    expect(card.standing).toBe("33% · 1 of 3");
    expect(sections[3]!.open.map((r) => r.issue.identifier)).toEqual(["APP-10"]);
    expect(sections[3]!.sub!.noPlan).toBe(true);
  });

  it("draws an unscaffolded sub-feature's planned rows in order, with what each comes after, its total and Scaffold", () => {
    const receipts = sections[2]!;
    expect(receipts.planned.map((p) => [p.key, p.title, p.estimate, p.after])).toEqual([
      ["R1", "Receipt template", "1d", []],
      ["R2", "Send on payment", "4h", ["R1"]],
    ]);
    expect(receipts.standing).toBe("Shaped · 2 planned tasks · 1.5d");
    // It opens by its idea number.
    expect(receipts.scaffold).toEqual({ ideaId: "sub-8", ref: "I-APP-8", held: null });
    expect(sections[1]!.scaffold).toBeNull();
    expect(workSummary(sections)).toBe("1 of 5 done · 2 planned");
  });

  it("falls back to the detail's direct children when the page's rows do not hold the feature", () => {
    const withChildren = { ...feature, children: [issue({ id: "c1", identifier: "APP-50", parentId: "epic-1" })] };
    expect(liveWorkOf(withChildren, []).map((r) => r.issue.identifier)).toEqual(["APP-50"]);
    expect(liveWorkOf(withChildren, undefined).map((r) => r.issue.identifier)).toEqual(["APP-50"]);
  });

  it("totals plain estimates only", () => {
    expect(plannedTotal([{ estimate: "2d" }, { estimate: "1.5d" }])).toBe("3.5d");
    expect(plannedTotal([{ estimate: "3h" }])).toBe("3h");
    expect(plannedTotal([{ estimate: "2d" }, { estimate: null }])).toBeNull();
  });
});

describe("a feature's Overview", () => {
  it("takes its arrangement from the state", () => {
    expect(["raw", "exploring", "shaped", "started", "shipped", "dropped"].map((state) => overviewLayout(state as never))).toEqual([
      "before-work",
      "before-work",
      "before-work",
      "started",
      "shipped",
      "dropped",
    ]);
  });

  it("lists what needs the person, what is in flight, what is next and what it waits on", () => {
    const lists = startedLists(liveWorkOf(feature, rows), categoryOf);
    expect(lists.needsYou.map((r) => r.issue.identifier)).toEqual(["APP-2"]);
    expect(lists.inFlight.map((r) => r.issue.identifier)).toEqual(["APP-6"]);
    expect(lists.nextUp.map((entry) => [entry.row.issue.identifier, entry.after])).toEqual([["APP-7", ["APP-6"]]]);
    expect(lists.waitingOn).toEqual([
      { ref: "APP-6", title: "Title APP-6", status: "in_progress", outside: false, holds: ["APP-7"] },
      { ref: "APP-99", title: null, status: null, outside: true, holds: ["APP-10"] },
    ]);
  });

  it("reads the goal and acceptance from the plan, else from the ticket", () => {
    expect(goalAndAcceptance(feature)).toEqual({ goal: "Pay in one page", criteria: ["Card saved", "Receipt sent"] });
    const plain = detail({ issue: issue({ kind: "epic", description: "Ship it", acceptanceCriteria: ["Works"] }) });
    expect(goalAndAcceptance(plain)).toEqual({ goal: "Ship it", criteria: ["Works"] });
  });

  it("says what shipped by sub-feature", () => {
    const shipped = whatShipped(featureWorkSections(feature, rows, graph, categoryOf));
    expect(shipped.map((group) => [group.title, group.done.map((r) => r.issue.identifier)])).toEqual([["Card form", ["APP-5"]]]);
  });
});

describe("a feature's Timeline", () => {
  const today = "2026-12-15";
  const rowsOut = timelineRows(feature, featureWorkSections(feature, rows, null, categoryOf), liveWorkOf(feature, rows), categoryOf, today);

  it("draws the feature and its sub-features with planned, actual and forecast, then its tasks with the days they ran", () => {
    const top = rowsOut[0]!;
    expect(top).toMatchObject({ level: "feature", planned: { start: "2026-12-01", end: "2026-12-24" }, actual: { start: "2026-12-02", end: today, done: false }, forecast: { start: today, end: "2026-12-28" } });
    const card = rowsOut.find((r) => r.id === "sub-3")!;
    expect(card).toMatchObject({ level: "sub-feature", forecast: { start: today, end: "2026-12-20" } });
    const done = rowsOut.find((r) => r.id === "t-5")!;
    expect(done).toMatchObject({ level: "task", planned: null, actual: { start: "2026-12-02", end: "2026-12-04", done: true } });
    expect(done.sentence).toBe("APP-5 Title APP-5, ran Dec 2 to Dec 4");
    const notStarted = rowsOut.find((r) => r.id === "t-7")!;
    expect(notStarted.actual).toBeNull();
    expect(notStarted.sentence).toBe("APP-7 Title APP-7, not started");
    // A cancelled task and a dropped sub-feature are not drawn.
    expect(rowsOut.some((r) => r.id === "t-12" || r.id === "sub-11")).toBe(false);
  });

  it("reads in Work's order: each sub-feature followed by its tasks", () => {
    expect(rowsOut.map((r) => r.ref)).toEqual(["APP-1", "APP-2", "APP-3", "APP-6", "APP-7", "APP-5", "I-APP-8", "APP-9", "APP-10"]);
  });

  it("takes today from this computer's calendar", () => {
    expect(localDay(new Date(2026, 0, 5, 23, 30))).toBe("2026-01-05");
  });

  it("spans every drawn day and today, and nothing when nothing is drawn", () => {
    const span = timelineSpan(rowsOut, today)!;
    expect(span.first).toBe("2026-11-30");
    expect(span.last).toBe("2026-12-29");
    expect(timelineSpan([], today)).toBeNull();
  });
});
