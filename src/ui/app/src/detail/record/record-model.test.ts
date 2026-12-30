/**
 * The record page's model: which records are pages, the State and Checkpoint tracks, the
 * labelled band and the tab order, from the detail payload alone. Invented records only.
 */
import { describe, expect, it } from "vitest";
import type { IdeaDetailData, IdeaData } from "@/lib/plan-types";
import type { IssueDetail, MilestoneView, StatusCategory } from "@/lib/types";
import { horizon } from "@/views/plan/fixtures";
import { hasScopedMap } from "../tabs/MapTab";
import { detail, issue, timing } from "../detail-fixture";
import { featureWorkSections } from "./feature-work-model";
import { overviewLayout } from "./feature-overview-model";
import {
  checkpointTrack,
  compactTrackWords,
  drawerTabFor,
  featureBand,
  featureFacts,
  featurePlacement,
  featureTrack,
  milestoneBand,
  pageTabFor,
  plainEpicState,
  recordIdentifiers,
  recordKindOf,
  recordTabs,
  stateGlyphModel,
  withWorkCount,
} from "./record-model";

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

function counts(patch: Record<string, number>) {
  return { ...timing().childStatusCounts, ...patch };
}

function plainEpic(patch: Partial<IssueDetail> = {}, status: IssueDetail["issue"]["status"] = "in_progress"): IssueDetail {
  return detail({
    issue: issue({ identifier: "APP-12", kind: "epic", title: "Checkout: one page", status, createdAt: "2026-11-24T10:00:00Z" }),
    timing: { ...timing(), childCount: 4, childStatusCounts: counts({ done: 1, in_progress: 1, in_review: 1, blocked: 1 }), activeSeconds: 7200 },
    ...patch,
  });
}

function idea(patch: Partial<IdeaData> = {}): IdeaData {
  return {
    underway: false, activeWork: null, moving: false, lastActivityAt: "2026-01-01T00:00:00.000Z",
    id: "idea-1",
    identifier: null,
    number: "I-APP-9",
    promoted: false,
    kind: "idea",
    title: "Audit log",
    description: null,
    briefLine: null,
    maturity: "exploring",
    stage: "exploring",
    parentId: null,
    horizonId: null,
    planned: { start: null, target: "2027-01-09" },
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
    notStarted: true,
    delivered: null,
    childIds: [],
    openQuestions: 1,
    planIncomplete: [],
    completeness: { starred: 2, starredTotal: 3, filled: 5, total: 10 },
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

function record(ideaPatch: Partial<IdeaData> = {}): IdeaDetailData {
  return {
    idea: idea(ideaPatch),
    parent: null,
    children: [],
    horizon: null,
    brief: "Who changed what",
    questions: [
      { text: "Which events?", resolved: false },
      { text: "Retention?", resolved: true },
    ],
    decisions: ["Keep 90 days"],
    linked: [],
    exploration: [],
    plan: { goal: "g", context: null, breakdown: [{ key: "T1", title: "a", estimate: null, dependsOn: [], acceptance: null, owner: null, notes: null }], acceptance: ["a", "b"], dependencies: [], outOfScope: null, risks: null, sources: [] },
    completeness: { starred: 2, starredTotal: 3, filled: 5, total: 10 },
    missingForShaped: [],
    planWarnings: [],
    breakdownRevision: "r1",
    scaffold: null,
    today: "2026-12-15",
  };
}

function ideaDetail(ideaPatch: Partial<IdeaData> = {}): IssueDetail {
  return detail({ issue: issue({ id: "idea-1", identifier: "idea-1", kind: "idea", title: "Audit log", createdAt: "2026-11-21T10:00:00Z" }), planRecord: record(ideaPatch) });
}

it("shows the roadmap placement once and keeps a separate plain milestone", () => {
  const spring = horizon("spring");
  const plain = { id: "beta", title: "Beta", identifier: "APP-4", status: "todo", targetDate: null, via: null };
  const planRecord = { ...record(), horizon: spring };
  expect(featurePlacement(plainEpic())).toEqual({ horizon: null, milestone: null });
  expect(featurePlacement(plainEpic({ planRecord, milestone: plain }))).toMatchObject({ horizon: { ref: spring.identifier }, milestone: plain });
  const epicHorizon = { horizon: null, effective: spring, horizons: [], refusal: null };
  expect(featurePlacement(plainEpic({ epicHorizon, milestone: { ...plain, id: spring.id } }))).toMatchObject({ horizon: { name: spring.name }, milestone: null });
});

function milestone(criteria: Array<{ verdict: "met" | "unmet" | "unknown"; marked?: "met" | "unmet" | "unknown" | null }>): IssueDetail {
  const plan = {
    milestone: { id: "m1", identifier: "APP-30", title: "Beta launch", status: "todo", kind: "milestone", assignee: null, description: null, acceptanceCriteria: [], targetDate: "2027-01-09", startDate: null, state: "open", planPosition: null, closedAt: null },
    progress: { total: 4, countable: 4, counts: { done: 1 } as Record<StatusCategory, number>, percent: 25, complete: false },
    revision: 1,
    members: [],
    next: null,
    goal: {
      criteria: criteria.map((criterion, index) => ({ position: index + 1, text: `Check ${index + 1}`, verdict: criterion.verdict, marked: criterion.marked ?? null, evidence: [], note: null, markedBy: null, markedAt: null, runId: null, why: null })),
      counts: { met: criteria.filter((c) => c.verdict === "met").length, unmet: 0, unknown: 0, total: criteria.length },
      met: false,
      pace: { targetDate: "2027-01-09", daysToTarget: 24, leaves: { done: 1, countable: 4, percent: 25 }, laborSeconds: null, remainingSeconds: null, partial: false, unplannedRefs: [], verdict: "on_track", message: "" },
    },
    remaining: { estimated: 0, unestimated: 0, unknown: 0, estimateSeconds: null, forecastSeconds: null },
  } as unknown as MilestoneView;
  return detail({ issue: issue({ identifier: "APP-30", kind: "milestone", title: "Beta launch" }), milestonePlan: plan });
}

describe("which records are pages", () => {
  it("is a feature for an idea or an epic, a milestone for either kind of milestone, and nothing for a task", () => {
    expect(recordKindOf(plainEpic())).toBe("feature");
    expect(recordKindOf(ideaDetail())).toBe("feature");
    expect(recordKindOf(milestone([]))).toBe("milestone");
    expect(recordKindOf(detail())).toBeNull();
    const roadmap = { ...milestone([]), horizonPlan: { horizon: horizon("m1"), ideas: [], horizons: [] } };
    expect(recordKindOf(roadmap)).toBe("milestone");
    expect(recordKindOf({ ...roadmap, milestonePlan: null })).toBeNull();
  });

  it("gives a roadmap milestone its scoped Map and Features, including when nothing is scheduled", () => {
    const roadmap = { ...milestone([]), horizonPlan: { horizon: horizon("m1"), ideas: [], horizons: [] } };
    expect(hasScopedMap(roadmap)).toBe(true);
    expect(recordTabs(roadmap, "milestone").map(tab => tab.label)).toEqual(["Overview", "Work", "Features", "Map", "Activity", "Documents", "Files"]);
  });

  it("counts planned work in the denominator and external deliveries on both sides", () => {
    const d = milestone([]);
    const progress = d.milestonePlan!.progress;
    Object.assign(progress, { countable: 290, planned: 28, percent: 85, counts: { done: 272 } });
    expect(milestoneBand(d)[0]).toMatchObject({ figure: "85%", line: "272 of 318 done · 28 planned" });
    Object.assign(progress, { countable: 0, counts: { done: 0 }, percent: 0 });
    expect(milestoneBand(d)[0]?.line).toBe("0 of 28 done · 28 planned");
    Object.assign(progress, { delivered: 12, percent: 30 });
    expect(milestoneBand(d)[0]).toMatchObject({ figure: "30%", line: "12 of 40 done · 28 planned" });
  });

  it("names a promoted record by the idea number it kept and its ticket number; an idea by its number", () => {
    expect(recordIdentifiers(plainEpic())).toEqual(["APP-12"]);
    expect(recordIdentifiers(ideaDetail())).toEqual(["I-APP-9"]);
    const promoted = detail({ issue: issue({ identifier: "APP-40", kind: "epic", ideaNumber: "I-APP-9" }), planRecord: record({ promoted: true }) });
    expect(recordIdentifiers(promoted)).toEqual(["I-APP-9", "APP-40"]);
  });
});

describe("the State track", () => {
  it("derives a plain epic's state the way the plan does", () => {
    expect(plainEpicState("active")).toBe("started");
    expect(plainEpicState("done")).toBe("shipped");
    expect(plainEpicState("cancelled")).toBe("dropped");
  });

  it("reads a plain epic's state from the plan's epicState when the detail carries it, else from its status alone", () => {
    // The unified workflow's detail: nothing under it has begun, so it is not started whatever its open status.
    expect(featureFacts(plainEpic({ epicState: "not_started" }, "backlog"), categoryOf)).toMatchObject({ state: "not_started", noPlan: true });
    expect(featureFacts(plainEpic({ epicState: "started" }, "backlog"), categoryOf).state).toBe("started");
    // Without it (the experiment off, an older server), the status alone says, as before.
    expect(featureFacts(plainEpic({}, "backlog"), categoryOf).state).toBe("started");
    expect(featureFacts(plainEpic({ epicState: null }, "backlog"), categoryOf).state).toBe("started");
  });

  it("draws a plain epic not started as the No plan span with nothing lit past it, and says No plan · not started", () => {
    const track = featureTrack(plainEpic({ epicState: "not_started", timing: { ...timing(), childCount: 3, childStatusCounts: counts({ backlog: 3 }) } }, "backlog"), categoryOf);
    expect(track.noPlan).not.toBeNull();
    expect(track.rungs.map((rung) => rung.status)).toEqual(["ahead", "ahead", "ahead", "ahead", "ahead"]);
    expect(track.rungs[3]!.about).toBe("Not started yet.");
    expect(track.summary).toBe("State: No plan · not started, 3 tasks");
    expect(compactTrackWords(track)).toEqual({ state: "No plan · not started", figure: "3 tasks" });
    expect(featureTrack(plainEpic({ epicState: "not_started", timing: { ...timing(), childCount: 0, childStatusCounts: counts({}) } }, "backlog"), categoryOf).summary).toBe("State: No plan · not started");
    expect(stateGlyphModel("not_started", true).summary).toBe("State: Not started, no plan");
    expect(stateGlyphModel("not_started", true).rungs.every((rung) => rung.status === "ahead")).toBe(true);
    expect(overviewLayout("not_started")).toBe("not-started");
    expect(overviewLayout("started")).toBe("started");
  });

  it("calls a plain sub-epic not started while nothing under it among the page's rows has begun", () => {
    const top = plainEpic({}, "backlog");
    const row = (id: string, parentId: string, status: IssueDetail["issue"]["status"], kind = "task") => ({ workspace: top.workspace, issue: issue({ id, identifier: id.toUpperCase(), parentId, status, kind }), claim: null });
    const rows = [
      { workspace: top.workspace, issue: top.issue, claim: null },
      row("sub-a", top.issue.id, "backlog", "epic"),
      row("a-1", "sub-a", "backlog"),
      row("a-2", "sub-a", "cancelled"),
      row("sub-b", top.issue.id, "backlog", "epic"),
      row("b-1", "sub-b", "done"),
      row("b-2", "sub-b", "backlog"),
      row("sub-c", top.issue.id, "blocked", "epic"),
      { ...row("c-1", "sub-c", "blocked"), issue: issue({ id: "c-1", identifier: "C-1", parentId: "sub-c", status: "blocked", startedAt: "2026-12-10T09:00:00Z" }) },
    ];
    const sections = featureWorkSections(top, rows, null, categoryOf);
    const sub = (id: string) => sections.find((section) => section.id === id)!;
    expect(sub("sub-a").sub?.state).toBe("not_started");
    expect(sub("sub-a").standing).toBe("Not started · 1 task");
    expect(sub("sub-b").sub?.state).toBe("started");
    // Started and then blocked has begun.
    expect(sub("sub-c").sub?.state).toBe("started");
    // Rows that do not hold the feature cannot see beneath a sub-epic: its status alone says.
    const shallow = featureWorkSections({ ...top, children: [rows[1]!.issue] }, undefined, null, categoryOf);
    expect(shallow.find((section) => section.id === "sub-a")?.sub?.state).toBe("started");
  });

  it("draws a plain epic's first three rungs as one No plan span, Started current with its tasks", () => {
    const track = featureTrack(plainEpic(), categoryOf);
    expect(track.noPlan?.about).toContain("Created directly as an epic on Nov 24");
    expect(track.rungs.map((rung) => rung.status)).toEqual(["passed", "passed", "passed", "current", "ahead"]);
    expect(track.rungs[3]!.caption).toBe("1 of 4 tasks");
    expect(track.summary).toBe("State: Started, 1 of 4 tasks done");
  });

  it("puts an exploring idea on rung 2 with what is written, and a proposal on Shaped", () => {
    const track = featureTrack(ideaDetail(), categoryOf);
    expect(track.noPlan).toBeNull();
    expect(track.rungs.map((rung) => rung.status)).toEqual(["passed", "current", "ahead", "ahead", "ahead"]);
    expect(track.rungs[1]!.caption).toBe("5 of 10 written");
    expect(track.rungs[4]!.caption).toBe("planned Jan 9");
    const proposed = featureTrack(ideaDetail({ shapeProposal: { by: "claude", at: "2026-12-05T09:00:00Z", note: null } }), categoryOf);
    expect(proposed.rungs[2]!.status).toBe("proposed");
    expect(proposed.rungs[2]!.caption).toBe("proposed Dec 5");
    expect(proposed.rungs[2]!.about).toBe("claude proposed marking this shaped on Dec 5.");
  });

  it("marks Shaped not shaped when work started while the plan was still exploring", () => {
    const track = featureTrack(ideaDetail({ state: "started", maturity: "exploring" }), categoryOf);
    expect(track.rungs[2]!.status).toBe("skipped");
    expect(track.rungs[2]!.caption).toBe("not shaped");
    expect(track.rungs[3]!.status).toBe("current");
  });

  it("is all quiet with the day it was dropped", () => {
    const track = featureTrack(plainEpic({ issue: issue({ kind: "epic", status: "cancelled", cancelledAt: "2026-12-02T00:00:00Z" }) }, "cancelled"), categoryOf);
    expect(track.dropped).toEqual({ on: "Dec 2" });
    expect(track.rungs.every((rung) => rung.status === "ahead")).toBe(true);
  });
});

describe("the Checkpoint track", () => {
  it("numbers the checkpoints met, to verify again, or unmet, with the target day", () => {
    const track = checkpointTrack(milestone([{ verdict: "met" }, { verdict: "unknown", marked: "met" }, { verdict: "unmet" }]));
    expect(track.markers.map((marker) => marker.status)).toEqual(["met", "reverify", "unmet"]);
    expect(track.met).toBe(1);
    expect(track.collapsed).toBe(false);
    expect(track.target).toBe("2027-01-09");
  });

  it("collapses past eight checkpoints", () => {
    expect(checkpointTrack(milestone(Array.from({ length: 9 }, () => ({ verdict: "unmet" as const })))).collapsed).toBe(true);
    expect(checkpointTrack(milestone(Array.from({ length: 8 }, () => ({ verdict: "unmet" as const })))).collapsed).toBe(false);
  });
});

describe("the band", () => {
  it("labels every figure of a started feature", () => {
    const band = featureBand(plainEpic(), categoryOf, "2026-12-15");
    expect(band.map((cell) => cell.label)).toEqual(["Progress", "Needs you", "Waiting", "In flight", "Effort"]);
    expect(band[0]).toMatchObject({ figure: "25%", line: "1 of 4 tasks done" });
    expect(band.find((cell) => cell.id === "needs-you")!.figure).toBe("1");
    expect(band.find((cell) => cell.id === "waiting")!.figure).toBe("1");
    expect(band.every((cell) => cell.label.length > 0)).toBe(true);
  });

  it("says what shaping needs before work starts", () => {
    const band = featureBand(ideaDetail(), categoryOf, "2026-12-15");
    expect(band.map((cell) => cell.label)).toEqual(["Plan written", "Tasks planned", "Acceptance criteria", "Open questions", "Decisions"]);
    expect(band.map((cell) => cell.figure)).toEqual(["5 of 10", "1", "2", "1", "1"]);
  });

  it("says when a raw idea was captured", () => {
    const band = featureBand(ideaDetail({ state: "raw", maturity: "raw" }), categoryOf, "2026-12-15");
    expect(band.map((cell) => cell.label)).toEqual(["Captured", "Open question"]);
    expect(band[0]!.figure).toBe("Nov 21");
  });

  it("gives a milestone its progress, pace, target and checkpoints", () => {
    const band = milestoneBand(milestone([{ verdict: "met" }, { verdict: "unmet" }]));
    expect(band.map((cell) => [cell.label, cell.figure])).toEqual([
      ["Progress", "25%"],
      ["Pace", "On track"],
      ["Target", "Jan 9"],
      ["Checkpoints", "1 of 2"],
    ]);
    expect(band[2]!.line).toBe("in 24 days");
  });
});

describe("the tabs", () => {
  it("opens on Overview, in the page's order", () => {
    expect(recordTabs(plainEpic(), "feature").map((tab) => tab.label)).toEqual(["Overview", "Work", "Map", "Timeline", "Activity", "Documents", "Files", "For agents"]);
    const promoted = detail({ issue: issue({ identifier: "APP-40", kind: "epic" }), planRecord: record({ promoted: true }) });
    expect(recordTabs(promoted, "feature").map((tab) => tab.id)).toEqual(["overview", "plan", "work", "map", "timeline", "activity", "documents", "files", "agent"]);
    expect(recordTabs(ideaDetail(), "feature").map((tab) => tab.id)).toEqual(["overview", "plan", "work", "map", "timeline", "activity", "documents", "files", "idea-agent"]);
    // A simple milestone: its own Overview and Work, then Map; no Readiness (milestone-tabs.test.tsx has the coordinated one).
    expect(recordTabs(milestone([]), "milestone").map((tab) => tab.label)).toEqual(["Overview", "Work", "Map", "Activity", "Documents", "Files"]);
  });

  it("counts documents and files", () => {
    const withFiles = plainEpic({ documents: [{} as never, {} as never], attachments: [{} as never] });
    const tabs = recordTabs(withFiles, "feature");
    expect(tabs.find((tab) => tab.id === "documents")!.count).toBe(2);
    expect(tabs.find((tab) => tab.id === "files")!.count).toBe(1);
    expect(tabs.find((tab) => tab.id === "activity")!.count).toBeNull();
    // Work counts the feature's live tickets, from the rows the page holds: sub-features and cancelled ones left out.
    expect(tabs.find((tab) => tab.id === "work")!.count).toBeNull();
    const counted = withWorkCount(tabs, [{ issue: { status: "done", kind: "task" } }, { issue: { status: "cancelled", kind: "task" } }, { issue: { status: "todo", kind: "epic" } }, { issue: { status: "todo", kind: "bug" } }], categoryOf);
    expect(counted.find((tab) => tab.id === "work")!.count).toBe(2);
  });

  it("lands an unknown or absent tab on Overview, and maps the page's tab back to the drawer's", () => {
    const tabs = recordTabs(plainEpic(), "feature");
    expect(pageTabFor(tabs, "activity")).toBe("activity");
    expect(pageTabFor(tabs, "nope")).toBe("overview");
    expect(pageTabFor(tabs, null)).toBe("overview");
    expect(drawerTabFor([{ id: "plan" }, { id: "documents" }], "overview", true)).toBe("plan");
    expect(drawerTabFor([{ id: "overview" }, { id: "files" }], "files", false)).toBe("files");
    expect(drawerTabFor([{ id: "overview" }], "analytics", false)).toBe("overview");
    // The page's Timeline is the drawer's Time.
    expect(drawerTabFor([{ id: "overview" }, { id: "analytics" }], "timeline", false)).toBe("analytics");
    expect(drawerTabFor([{ id: "plan" }, { id: "plan-time" }], "timeline", true)).toBe("plan-time");
    expect(drawerTabFor([{ id: "overview" }], "work", false)).toBe("overview");
  });
});
