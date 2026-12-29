/**
 * Features › Roadmap (the unified workflow's Horizons lens): plain epics are rows tagged "No plan",
 * every row leads with the five-bar track glyph, shipped features wait on a shelf, Not scheduled is
 * the last section and starts folded, and a horizon's counts take its plain epics in. With the
 * experiment off (`roadmap` left out) the same plan draws the Horizons lens exactly as before.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { HorizonData, IdeaData, PlainEpicFeatureData, PlanData } from "@/lib/plan-types";
import { foldAll, HorizonsBoard } from "./HorizonsLens";
import { focusPlan } from "./plan-focus";
import { featureWindow, hasFeatures, notScheduledCount, plainEpicTree, sectionHolds, withPlainEpics, workspaceSummary } from "./roadmap-model";
import { TrackGlyph, trackBars } from "./TrackGlyph";
import { lensHolds } from "./plan-model";
import { PlanLens } from "./PlanView";
import { sectionWords } from "./AllWorkspacesPlan";
import { sectionRows } from "./roadmap-model";
import { treeHeader } from "./plan-tree";

const ZERO = { done: 0, open: 0, planned: 0, total: 0 };
const noop = () => {};

function idea(id: string, extra: Partial<IdeaData> = {}): IdeaData {
  return {
    underway: false, activeWork: null, moving: false, lastActivityAt: "2026-01-01T00:00:00.000Z",
    id, identifier: null, number: `I-ACM-${id}`, promoted: false, kind: "idea", title: `Idea ${id}`, description: null, briefLine: null,
    maturity: "shaped", stage: "scheduled", parentId: null, horizonId: "now", planned: { start: null, target: null }, baseline: null, rank: 0,
    links: [], explorations: [], shapeProposal: null, missingLinks: [], linkCount: 0, resolvedLinks: 0, units: ZERO, unsized: false, own: ZERO,
    umbrella: false, carriedBy: extra.horizonId === undefined ? "now" : extra.horizonId, progress: null, percent: null,
    actual: { start: null, end: null, forecastEnd: null }, late: false, notStarted: false, delivered: null, childIds: [], openQuestions: 0,
    planIncomplete: [], completeness: { starred: 3, starredTotal: 3, filled: 5, total: 10 }, dependsOn: [], blockedBy: [], heldBy: null,
    state: "shaped", actions: [], nextStep: null, createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z",
    ...extra,
  };
}

function horizon(id: string, extra: Partial<HorizonData> = {}): HorizonData {
  return {
    openWork: 0, held: 0, queued: false, archived: false, effectivelyArchived: false, reopened: false, shippedAt: null,
    id, identifier: `ACM-${id}`, name: id === "now" ? "Now" : "Next", date: "2026-12-31", rank: 1, status: "in_progress", shipped: false,
    memberCount: 4, ideaCount: 1, lateCount: 0, notStartedCount: 0, shippedCount: 0, units: ZERO, unsizedCount: 0,
    records: { leaves: 1, shipped: 0, started: 0, shaped: 1, exploring: 0, raw: 0, parentCount: 0 }, progress: null, percent: null,
    complete: false, runMode: null, goal: [], awaitingApproval: false, late: false, state: "active", actions: [], planSteps: [], needsYou: 0,
    ...extra,
  };
}

function feature(id: string, extra: Partial<PlainEpicFeatureData> = {}): PlainEpicFeatureData {
  return {
    underway: false, activeWork: null, moving: false, actions: [], milestone: null, researchOnly: false,
    id, identifier: `ACM-${id.toUpperCase()}`, title: `Epic ${id}`, kind: "epic", status: "in_progress", plan: null, state: "started",
    parentId: null, horizonId: "now", leaves: 11, doneLeaves: 4, progress: 4 / 11, percent: 36,
    actual: { start: "2026-12-01T10:00:00.000Z", end: null }, lastActivityAt: "2026-12-10T00:00:00.000Z",
    createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-12-10T00:00:00.000Z",
    ...extra,
  };
}

// Now: a shaped idea, a started plain epic with a plain sub-epic, a shipped plain epic. Not scheduled: a started plain epic.
const FEATURES = [
  feature("ck", { title: "Checkout" }),
  feature("rf", { title: "Refunds", parentId: "ck", leaves: 2, doneLeaves: 0, percent: 0 }),
  feature("ob", { title: "Old onboarding", state: "shipped", status: "done", leaves: 3, doneLeaves: 3, percent: 100, actual: { start: "2026-10-01T00:00:00.000Z", end: "2026-10-20T00:00:00.000Z" } }),
  feature("sc", { title: "Saved carts", horizonId: null }),
  feature("gone", { title: "Cancelled thing", state: "dropped", status: "cancelled" }),
];
/** The plan as the page reads it; `null` features is the experiment off, where the read carries none. */
const plan = (features: PlainEpicFeatureData[] | null = FEATURES): PlanData => ({
  enabled: true,
  today: "2026-12-15",
  horizons: [horizon("now"), horizon("next", { records: { leaves: 0, shipped: 0, started: 0, shaped: 0, exploring: 0, raw: 0, parentCount: 0 }, memberCount: 0, ideaCount: 0 })],
  ideas: [idea("1", { title: "Audit log" })],
  ...(features ? { features } : {}),
});
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const board = (over: { plan?: PlanData; roadmap?: boolean; folded?: Record<string, boolean>; filtering?: boolean } = {}) =>
  renderToStaticMarkup(<HorizonsBoard plan={over.plan ?? plan()} write={async () => true} onOpen={noop} selected={null} folded={over.folded} filtering={over.filtering} onFold={noop} roadmap={over.roadmap} />);
const features = (html: string) => [...html.matchAll(/data-plan-feature="([^"]+)"/g)].map((m) => m[1]);
const sections = (html: string) => [...html.matchAll(/data-plan-column="([^"]+)"/g)].map((m) => m[1]);

describe("the track glyph", () => {
  it("passes, marks and leaves bars by state; shipped is all done, dropped all ahead", () => {
    expect(trackBars("raw")).toEqual(["current", "ahead", "ahead", "ahead", "ahead"]);
    expect(trackBars("shaped")).toEqual(["passed", "passed", "current", "ahead", "ahead"]);
    expect(trackBars("started")).toEqual(["passed", "passed", "passed", "started", "ahead"]);
    expect(trackBars("shipped")).toEqual(Array(5).fill("shipped"));
    expect(trackBars("dropped")).toEqual(Array(5).fill("ahead"));
    expect(trackBars("not_started")).toEqual(Array(5).fill("ahead"));
  });

  it("draws a plain epic not started as the dashed span with nothing lit past it", () => {
    const html = renderToStaticMarkup(<TrackGlyph state="not_started" plain />);
    expect(html).toContain("data-plan-track-span");
    expect([...html.matchAll(/data-plan-track-bar="([^"]+)"/g)].map((m) => m[1])).toEqual(["ahead", "ahead"]);
  });

  it("draws a plain epic's first three rungs as one dashed span", () => {
    const plain = renderToStaticMarkup(<TrackGlyph state="started" plain />);
    expect(plain).toContain("data-plan-track-span");
    expect([...plain.matchAll(/data-plan-track-bar=/g)]).toHaveLength(2);
    const planned = renderToStaticMarkup(<TrackGlyph state="started" />);
    expect(planned).not.toContain("data-plan-track-span");
    expect([...planned.matchAll(/data-plan-track-bar=/g)]).toHaveLength(5);
  });
});

describe("the roadmap model", () => {
  it("nests a plain epic under the plain epic above it on the same horizon, and leaves dropped ones out", () => {
    const now = plainEpicTree(FEATURES, "now");
    expect(now.map((row) => row.feature.id)).toEqual(["ck", "ob"]);
    expect(now[0]!.children.map((row) => row.feature.id)).toEqual(["rf"]);
    expect(plainEpicTree(FEATURES, null).map((row) => row.feature.id)).toEqual(["sc"]);
  });

  it("counts a horizon's plain epics as its features: leaves, parents, states and shipped", () => {
    const counted = withPlainEpics(plan().horizons[0]!, FEATURES);
    // Audit log, plus Refunds and Old onboarding as leaves; Checkout is a parent.
    expect(counted.records).toMatchObject({ leaves: 3, parentCount: 1, started: 1, shipped: 1, shaped: 1 });
    expect(counted.shippedCount).toBe(1);
    expect(counted.memberCount).toBe(4);
    const next = plan().horizons[1]!;
    expect(withPlainEpics(next, FEATURES)).toBe(next);
  });

  it("counts a plain epic not started as not started, never as started, on its horizon, its section and its workspace", () => {
    const untouched = [...FEATURES, feature("nw", { title: "New search", state: "not_started", status: "backlog", leaves: 4, doneLeaves: 0, percent: 0, actual: { start: null, end: null } })];
    const counted = withPlainEpics(plan().horizons[0]!, untouched);
    expect(counted.records).toMatchObject({ leaves: 4, started: 1, shipped: 1, shaped: 1, notStarted: 1 });
    expect(treeHeader(counted, "feature").states).toBe("1 shipped · 1 started · 1 not started · 1 shaped");
    expect(workspaceSummary(plan(untouched))).toBe("3 started · 1 not started · 1 shaped");
    expect(sectionWords(sectionRows(plan(untouched), "now"))).toBe("4 features · 1 started · 1 not started");
    // The Roadmap row: the No plan tag, the quiet glyph and the words.
    const html = board({ plan: plan(untouched), roadmap: true });
    const row = /<div[^>]*data-plan-feature="ACM-NW"[\s\S]*?data-plan-feature-standing[\s\S]*?<\/div>/.exec(html)?.[0] ?? "";
    expect(row).toContain('data-plan-feature-state="not_started"');
    expect(row).toContain('data-plan-track="not_started"');
    expect(row).toContain("data-plan-no-plan");
    expect(text(row)).toContain("Not started");
    expect(text(row)).not.toMatch(/\d+%/);
    // An epic a person moved by hand and back keeps its start day; a row not started never shows a window.
    expect(featureWindow({ state: "not_started", actual: { start: "2026-12-01T10:00:00.000Z", end: null } }, (iso) => iso.slice(0, 10))).toBe("");
    expect(featureWindow({ state: "started", actual: { start: "2026-12-01T10:00:00.000Z", end: null } }, (iso) => iso.slice(0, 10))).toBe("from 2026-12-01");
  });

  it("sums a workspace and says when it has nothing", () => {
    expect(workspaceSummary(plan())).toBe("3 started · 1 shaped");
    expect(hasFeatures(plan())).toBe(true);
    const empty = { ...plan([]), ideas: [] };
    expect(workspaceSummary(empty)).toBeNull();
    expect(hasFeatures(empty)).toBe(false);
    expect(sectionHolds(plan(), "next")).toBe(false);
    expect(notScheduledCount(plan())).toBe(1);
    expect(sectionWords(sectionRows(plan(), "now"))).toBe("3 features · 1 started");
  });

  it("filters plain epics by title or ticket number with their plain parents, and a Show only focus keeps none", () => {
    expect(focusPlan(plan(), "all", "refunds").features?.map((f) => f.id)).toEqual(["ck", "rf"]);
    expect(focusPlan(plan(), "all", "acm-sc").features?.map((f) => f.id)).toEqual(["sc"]);
    expect(focusPlan(plan(), "late", "").features).toEqual([]);
    expect(lensHolds("horizons", { ...plan(), ideas: [] })).toBe(true);
    // Off, the plan has no features and the narrowed plan has none either.
    expect("features" in focusPlan(plan(null), "all", "audit")).toBe(false);
  });
});

describe("Features › Roadmap", () => {
  it("lists plain epics tagged No plan, leads every row with the track glyph and shelves shipped ones", () => {
    const html = board({ roadmap: true, folded: { none: false } });
    expect(features(html)).toEqual(["ACM-CK", "ACM-RF", "ACM-SC"]);
    expect(html).toContain("data-plan-no-plan");
    expect(html).toContain('data-plan-track="shaped"');
    expect(html).not.toContain("data-plan-glyph");
    expect(text(html)).toContain("1 shipped · show");
    expect(text(html)).toContain("36% 4 of 11");
  });

  it("puts Not scheduled last and folds it until the person unfolds it", () => {
    const html = board({ roadmap: true });
    expect(sections(html)).toEqual(["h:now", "h:next", "h:"]);
    expect(features(html)).not.toContain("ACM-SC");
    expect(text(html)).toContain("1 feature with no horizon");
    expect(foldAll(plan(), {}, new Set(), true)).toMatchObject({ collapse: true });
    expect(foldAll(plan(), { now: true, next: true }, new Set(), true)).toMatchObject({ collapse: false });
  });

  it("counts the plain epics in the horizon's header, as features", () => {
    expect(text(board({ roadmap: true }))).toContain("3 features (+1 parent) · 4 members · 1 shipped · 1 started · 1 shaped");
  });

  it("keeps a horizon's counts whole while a filter narrows its rows", () => {
    const html = renderToStaticMarkup(<PlanLens lens="horizons" plan={plan()} focus="all" text="refunds" onClear={noop} write={async () => true} onOpen={noop} selected={null} roadmap />);
    expect(features(html)).toEqual(["ACM-CK", "ACM-RF"]);
    expect(text(html)).toContain("3 features (+1 parent) · 4 members · 1 shipped · 1 started · 1 shaped");
  });

  it("shows every match while filtering, shipped ones included, with no shelf", () => {
    const html = board({ roadmap: true, filtering: true });
    expect(features(html)).toEqual(["ACM-CK", "ACM-RF", "ACM-OB", "ACM-SC"]);
    expect(html).not.toContain("data-plan-shipped-shelf");
  });

  it("with the experiment off, draws the Horizons lens as before even when the plan carries features", () => {
    const off = board({ plan: plan() });
    expect(off).toBe(board({ plan: plan(null) }));
    expect(sections(off)[0]).toBe("h:");
    expect(off).not.toContain("data-plan-feature");
    expect(off).not.toContain("data-plan-track");
    expect(off).toContain("data-plan-glyph");
    expect(text(off)).toContain("1 idea · 4 members");
  });
});

it("badges a plain epic voided on another device while it was worked on, and no other", () => {
  const voided = { at: "2026-11-05T10:00:00.000Z", by: "Ada Person", reason: "made twice", root: "ck" };
  const html = renderToStaticMarkup(<HorizonsBoard plan={plan([feature("ck", { title: "Checkout", voided }), feature("rf", { title: "Refunds" })])} write={async () => true} onOpen={noop} selected={null} roadmap onOpenFeature={noop} />);
  expect(html.match(/data-voided-badge/g)).toHaveLength(1);
  expect(html).toMatch(/title="Checkout"[^>]*>Checkout<\/span><span[^>]*data-voided-badge/);
});
