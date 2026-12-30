/**
 * The Roadmap's pure selectors, with hand-written expectations: a horizon's rows by phase with
 * shipped work subtree-aware, the horizons grouped as the page draws them (open, finished,
 * archived, unused), Not scheduled as open work only in its buckets with one count, History's
 * shipped-without-a-horizon tree and its search, the move targets, the focus pills over plain
 * epics, and the fold keys that keep the Roadmap and the classic Horizons lens apart.
 */
import { describe, expect, it } from "vitest";
import type { HorizonData, IdeaData, PlainEpicFeatureData, PlanData } from "@/lib/plan-types";
import { focusCounts, focusPlan } from "./plan-focus";
import { historyFoldKey, keepFolds, roadmapFoldKey, roadmapFoldKeys, ROADMAP_NONE } from "./plan-memory";
import { horizonsColumns, moveColumns } from "./plan-model";
import {
  daysSince,
  horizonCounts,
  horizonPhases,
  liftOpenFromShipped,
  moveTargetHorizons,
  notScheduledBuckets,
  openOnly,
  roadmapHorizons,
  searchArchivedMatches,
  shippedWithoutHorizon,
  unifiedSection,
} from "./roadmap-model";

const ZERO = { done: 0, open: 0, planned: 0, total: 0 };

function idea(id: string, extra: Partial<IdeaData> = {}): IdeaData {
  return {
    underway: false, activeWork: null, moving: false, lastActivityAt: "2026-12-10T00:00:00.000Z",
    id, identifier: null, number: `I-ACM-${id}`, promoted: false, kind: "idea", title: `Idea ${id}`, description: null, briefLine: null,
    maturity: "shaped", stage: "shaped", parentId: null, horizonId: null, planned: { start: null, target: null }, baseline: null, rank: 0,
    links: [], explorations: [], shapeProposal: null, missingLinks: [], linkCount: 0, resolvedLinks: 0, units: ZERO, unsized: false, own: ZERO,
    umbrella: false, carriedBy: extra.horizonId ?? null, progress: null, percent: null,
    actual: { start: null, end: null, forecastEnd: null }, late: false, notStarted: false, delivered: null, childIds: [], openQuestions: 0,
    planIncomplete: [], completeness: { starred: 3, starredTotal: 3, filled: 5, total: 10 }, dependsOn: [], blockedBy: [], heldBy: null,
    state: "shaped", actions: [], nextStep: null, createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z",
    ...extra,
  };
}

function horizon(id: string, extra: Partial<HorizonData> = {}): HorizonData {
  return {
    openWork: 0, held: 0, queued: false, archived: false, effectivelyArchived: false, reopened: false, shippedAt: null,
    id, identifier: `ACM-${id}`, name: id, date: "2026-12-31", rank: 1, status: "todo", shipped: false,
    memberCount: 0, ideaCount: 0, lateCount: 0, notStartedCount: 0, shippedCount: 0, units: ZERO, unsizedCount: 0,
    records: { leaves: 0, shipped: 0, started: 0, shaped: 0, exploring: 0, raw: 0, parentCount: 0 }, progress: null, percent: null,
    complete: false, runMode: null, goal: [], awaitingApproval: false, late: false, state: "planned", actions: [], planSteps: [], needsYou: 0,
    ...extra,
  };
}

function feature(id: string, extra: Partial<PlainEpicFeatureData> = {}): PlainEpicFeatureData {
  return {
    underway: false, activeWork: null, moving: false, actions: [], milestone: null, researchOnly: false,
    id, identifier: `ACM-${id.toUpperCase()}`, title: `Epic ${id}`, kind: "epic", status: "todo", plan: null, state: "not_started",
    parentId: null, horizonId: null, leaves: 1, doneLeaves: 0, progress: 0, percent: 0,
    actual: { start: null, end: null }, lastActivityAt: "2026-12-10T00:00:00.000Z",
    createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-12-10T00:00:00.000Z",
    ...extra,
  };
}

const plan = (over: Partial<PlanData>): PlanData => ({ enabled: true, today: "2026-12-15", horizons: [], ideas: [], features: [], ...over });
const keys = (rows: ReadonlyArray<{ key: string }>) => rows.map((row) => row.key);

describe("a horizon's phases", () => {
  it("splits its rows into in progress, up next, exploring and shipped, ideas then plain epics", () => {
    const p = plan({
      horizons: [horizon("now")],
      ideas: [
        idea("a", { horizonId: "now", state: "started" }),
        idea("b", { horizonId: "now", state: "shaped" }),
        idea("c", { horizonId: "now", state: "exploring", maturity: "exploring" }),
        idea("d", { horizonId: "now", state: "shipped", actual: { start: null, end: "2026-12-01T00:00:00.000Z", forecastEnd: null } }),
      ],
      features: [feature("e", { horizonId: "now", state: "not_started" }), feature("f", { horizonId: "now", state: "not_started", underway: true })],
    });
    const phases = horizonPhases(p, "now");
    expect(keys(phases.inProgress)).toEqual(["idea:a", "epic:f"]);
    expect(keys(phases.upNext)).toEqual(["idea:b", "epic:e"]);
    expect(keys(phases.exploring)).toEqual(["idea:c"]);
    expect(keys(phases.shipped)).toEqual(["idea:d"]);
    expect(phases.shipped[0]!.shippedAt).toBe("2026-12-01T00:00:00.000Z");
    expect(phases.hasMultiplePhases).toBe(true);
    expect(horizonCounts(p, "now")).toEqual({ open: 5, inProgress: 2, upNext: 2, exploring: 1, shipped: 1 });
  });

  it("lifts open work out of a shipped parent, part of it, and keeps the shipped rows under the parent", () => {
    const p = plan({
      horizons: [horizon("now")],
      features: [
        feature("p", { horizonId: "now", state: "shipped", title: "Payments" }),
        feature("q", { horizonId: "now", state: "started", parentId: "p" }),
        feature("r", { horizonId: "now", state: "shipped", parentId: "p" }),
      ],
    });
    const phases = horizonPhases(p, "now");
    expect(keys(phases.inProgress)).toEqual(["epic:q"]);
    expect(phases.inProgress[0]!.parentTitle).toBe("Payments");
    expect(keys(phases.shipped)).toEqual(["epic:p"]);
    expect(keys(phases.shipped[0]!.children)).toEqual(["epic:r"]);
    expect(phases.hasMultiplePhases).toBe(true);
  });

  it("draws no phase headings with one phase", () => {
    const p = plan({ horizons: [horizon("now")], ideas: [idea("a", { horizonId: "now" })] });
    expect(horizonPhases(p, "now").hasMultiplePhases).toBe(false);
  });

  it("never lifts a sub-row carried on another horizon out of a shipped parent", () => {
    const rows = unifiedSection(
      plan({
        horizons: [horizon("now"), horizon("next")],
        ideas: [idea("a", { horizonId: "now", state: "shipped", childIds: ["b"] }), idea("b", { horizonId: "next", parentId: "a", state: "shaped" })],
      }),
      "now",
    );
    expect(liftOpenFromShipped(rows).live).toEqual([]);
  });
});

describe("the Roadmap's horizons", () => {
  it("groups them open, finished, archived and unused, a reopened archived one open", () => {
    const p = plan({
      horizons: [
        horizon("planned"),
        horizon("gated", { shipped: true, awaitingApproval: true }),
        horizon("done", { shipped: true, state: "shipped" }),
        horizon("history", { shipped: true, state: "shipped", archived: true, effectivelyArchived: true, memberCount: 3 }),
        horizon("empty", { archived: true, effectivelyArchived: true }),
        horizon("reopened", { archived: true, reopened: true, state: "active", openWork: 1 }),
      ],
    });
    const groups = roadmapHorizons(p);
    expect(groups.open.map((h) => h.id)).toEqual(["planned", "gated", "reopened"]);
    expect(groups.finished.map((h) => h.id)).toEqual(["done"]);
    expect(groups.archived.map((h) => h.id)).toEqual(["history"]);
    expect(groups.unused.map((h) => h.id)).toEqual(["empty"]);
    // Work moves onto neither an archived nor a shipped one.
    expect(moveTargetHorizons(p).map((h) => h.id)).toEqual(["planned", "gated"]);
    expect(moveColumns(horizonsColumns(p)).map((column) => column.key)).toEqual(["h:", "h:planned", "h:gated"]);
  });
});

describe("Not scheduled", () => {
  const p = plan({
    ideas: [
      idea("shaped", { title: "Shaped idea", lastActivityAt: "2026-12-12T00:00:00.000Z" }),
      idea("started", { title: "Started idea", state: "started", moving: true, lastActivityAt: "2026-12-14T00:00:00.000Z" }),
      idea("stale", { title: "Stale idea", lastActivityAt: "2026-09-01T00:00:00.000Z" }),
      idea("shipped", { title: "Shipped idea", state: "shipped", actual: { start: null, end: "2026-11-20T00:00:00.000Z", forecastEnd: null }, childIds: ["open"] }),
      idea("open", { title: "Open sub-idea", parentId: "shipped", state: "shaped" }),
      idea("dropped", { state: "dropped" }),
    ],
    features: [
      feature("busy", { title: "Busy epic", underway: true, state: "started", activeWork: { ref: "ACM-9", agent: "claude", status: "in_progress" }, lastActivityAt: "2026-12-15T00:00:00.000Z" }),
      feature("idle", { title: "Idle epic" }),
      feature("old", { title: "Old epic", state: "shipped", actual: { start: null, end: "2026-12-05T00:00:00.000Z" } }),
      feature("spike", { title: "Spike", researchOnly: true }),
      feature("ms", { title: "Milestone epic", milestone: { id: "m", identifier: "ACM-M", title: "Q1" } }),
      feature("gone", { state: "dropped" }),
    ],
  });

  it("holds open work only, in its buckets, newest activity first, with one count", () => {
    const buckets = notScheduledBuckets(p);
    expect(keys(buckets.inProgress)).toEqual(["epic:busy", "idea:started"]);
    expect(keys(buckets.shaped)).toEqual(["idea:shaped", "idea:open"]);
    expect(buckets.shaped[1]!.parentTitle).toBe("Shipped idea");
    expect(keys(buckets.notStarted)).toEqual(["epic:idle"]);
    expect(keys(buckets.quiet)).toEqual(["idea:stale"]);
    expect(keys(buckets.inMilestone)).toEqual(["epic:ms"]);
    expect(buckets.totalOpen).toBe(7);
    expect(buckets.researchHiddenCount).toBe(1);
    const every = [...buckets.inProgress, ...buckets.shaped, ...buckets.notStarted, ...buckets.quiet, ...buckets.inMilestone];
    expect(every.some((row) => row.state === "shipped" || row.state === "dropped")).toBe(false);
  });

  it("takes research in on request, leaves milestone epics out on request, and narrows by origin", () => {
    expect(keys(notScheduledBuckets(p, { includeResearch: true }).notStarted)).toEqual(["epic:idle", "epic:spike"]);
    const without = notScheduledBuckets(p, { withoutMilestone: true });
    expect(without.inMilestone).toEqual([]);
    expect(without.totalOpen).toBe(6);
    const ideas = notScheduledBuckets(p, { origin: "ideas" });
    expect([...ideas.inProgress, ...ideas.notStarted, ...ideas.inMilestone].every((row) => row.item.kind === "idea")).toBe(true);
    expect(ideas.totalOpen).toBe(4);
    expect(notScheduledBuckets(p, { origin: "epics" }).totalOpen).toBe(3);
  });

  it("searches by title and by whole number, a number's match first, and keeps the count whole", () => {
    const found = notScheduledBuckets(p, { query: "epic" });
    expect(keys(found.inProgress)).toEqual(["epic:busy"]);
    expect(found.totalOpen).toBe(7);
    expect(keys(notScheduledBuckets(p, { query: "ACM-IDLE" }).notStarted)).toEqual(["epic:idle"]);
    expect(keys(notScheduledBuckets(p, { query: "i-acm-stale" }).quiet)).toEqual(["idea:stale"]);
  });

  it("sorts by oldest or title on request", () => {
    expect(keys(notScheduledBuckets(p, { sort: "title" }).inProgress)).toEqual(["epic:busy", "idea:started"]);
    expect(daysSince("2026-09-01T00:00:00.000Z", "2026-12-15")).toBe(105);
  });

  it("puts what shipped with no horizon in History, newest first, with its shipped rows under it", () => {
    expect(keys(shippedWithoutHorizon(p))).toEqual(["epic:old", "idea:shipped"]);
    expect(shippedWithoutHorizon(p)[1]!.children).toEqual([]);
  });
});

describe("History's search", () => {
  it("finds archived horizons and the features in them or shipped without one, a whole number first", () => {
    const p = plan({
      horizons: [horizon("q3", { name: "Q3 launch", archived: true, effectivelyArchived: true, shipped: true }), horizon("now", { name: "Launch now" })],
      ideas: [idea("a", { title: "Launch emails", horizonId: "q3", state: "shipped" }), idea("b", { title: "Launch page", horizonId: "now" })],
      features: [feature("x", { title: "Old launch", state: "shipped" })],
    });
    const found = searchArchivedMatches(p, "launch");
    expect(found.horizons.map((h) => h.id)).toEqual(["q3"]);
    expect(found.features.map(({ horizon: h, row }) => [h?.id ?? null, row.key])).toEqual([["q3", "idea:a"], [null, "epic:x"]]);
    expect(searchArchivedMatches(p, "acm-x").features.map(({ row }) => row.key)).toEqual(["epic:x"]);
    expect(searchArchivedMatches(p, "ACM-q3").horizons.map((h) => h.id)).toEqual(["q3"]);
    expect(searchArchivedMatches(p, " ")).toEqual({ horizons: [], features: [] });
  });
});

describe("the focus pills over plain epics", () => {
  it("counts a plain epic late once its horizon's date has passed, and never as waiting on the person or with an overdue start", () => {
    const p = plan({
      horizons: [horizon("past", { date: "2026-12-01" }), horizon("future", { date: "2027-01-31" })],
      ideas: [idea("a", { late: true, state: "started" })],
      features: [feature("late", { horizonId: "past" }), feature("ok", { horizonId: "future" }), feature("done", { horizonId: "past", state: "shipped" }), feature("loose")],
    });
    expect(focusCounts(p)).toEqual({ you: 0, late: 2, notStarted: 0 });
    expect(focusPlan(p, "late", "").features!.map((f) => f.id)).toEqual(["late"]);
    expect(focusPlan(p, "you", "").features).toEqual([]);
    expect(focusPlan(p, "late", "nothing matches").features).toEqual([]);
  });
});

describe("fold keys", () => {
  it("keys the Roadmap apart from the classic Horizons lens, History's sections included", () => {
    expect(ROADMAP_NONE).toBe("roadmap:none");
    expect(roadmapFoldKey(null)).toBe("roadmap:none");
    expect(roadmapFoldKey("h1")).toBe("roadmap:h1");
    expect(historyFoldKey("archived")).toBe("history:archived");
    const sections = roadmapFoldKeys(["h1"]);
    expect(sections).toEqual(["roadmap:none", "roadmap:h1", "history:finished", "history:archived", "history:unused", "history:shipped-without-horizon", "history:h1"]);
    // The classic lens's `none` is never one of them, so the two never share a fold.
    expect(sections).not.toContain("none");
    expect(keepFolds({ none: true }, { "roadmap:none": false }, sections)).toEqual({ "roadmap:none": false });
  });
});

describe("open work under shipped work, at any depth", () => {
  // A live parent, its shipped part, and an open part under that shipped part.
  const nested = (): PlanData => ({
    enabled: true,
    today: "2026-12-15",
    horizons: [horizon("now")],
    ideas: [],
    features: [
      feature("p", { title: "Platform", horizonId: "now", state: "started" }),
      feature("s", { title: "Loader", parentId: "p", horizonId: "now", state: "shipped", status: "done", actual: { start: "2026-11-01T00:00:00.000Z", end: "2026-12-01T00:00:00.000Z" } }),
      feature("g", { title: "Loader v2", parentId: "s", horizonId: "now", state: "started" }),
    ],
  });

  it("lifts an open grandchild under a live parent's shipped part beside it, Part of that part", () => {
    const { live, shipped } = liftOpenFromShipped(unifiedSection(nested(), "now"));
    expect(shipped).toEqual([]);
    expect(live.map((row) => row.key)).toEqual(["epic:p"]);
    const parts = live[0]!.children;
    expect(parts.map((row) => [row.key, row.state, row.parentTitle])).toEqual([
      ["epic:s", "shipped", null],
      ["epic:g", "started", "Loader"],
    ]);
    // The shipped part keeps nothing open inside it.
    expect(parts[0]!.children).toEqual([]);
  });

  it("strips shipped parts from Not scheduled rows and lifts what is open under them", () => {
    const plan = nested();
    plan.features = plan.features!.map((one) => ({ ...one, horizonId: null }));
    const row = openOnly(unifiedSection(plan, null)[0]!);
    expect(row.children.map((child) => [child.key, child.parentTitle])).toEqual([["epic:g", "Loader"]]);
    expect(notScheduledBuckets(plan).inProgress.map((one) => one.children.map((child) => child.key))).toEqual([["epic:g"]]);
  });
});

describe("a horizon's group, archived or not", () => {
  it("keeps a reopened archived horizon on the Roadmap, never among the finished", () => {
    const plan: PlanData = {
      enabled: true,
      today: "2026-12-15",
      horizons: [horizon("back", { archived: true, effectivelyArchived: false, reopened: true, shipped: true, state: "shipped" }), horizon("done", { shipped: true, state: "shipped" })],
      ideas: [],
    };
    const groups = roadmapHorizons(plan);
    expect(groups.open.map((one) => one.id)).toEqual(["back"]);
    expect(groups.finished.map((one) => one.id)).toEqual(["done"]);
  });
});

describe("History's search", () => {
  it("lists a match once: a part that matches inside a parent that matches is drawn there", () => {
    const plan: PlanData = {
      enabled: true,
      today: "2026-12-15",
      horizons: [horizon("old", { archived: true, effectivelyArchived: true, shipped: true, state: "shipped" })],
      ideas: [],
      features: [
        feature("p", { title: "Search speed", horizonId: "old", state: "shipped", status: "done", actual: { start: null, end: "2026-10-01T00:00:00.000Z" } }),
        feature("c", { title: "Search index", parentId: "p", horizonId: "old", state: "shipped", status: "done", actual: { start: null, end: "2026-09-01T00:00:00.000Z" } }),
      ],
    };
    const found = searchArchivedMatches(plan, "search");
    expect(found.features.map(({ row }) => row.key)).toEqual(["epic:p"]);
  });
});
