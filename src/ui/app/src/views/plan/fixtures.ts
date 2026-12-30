/**
 * Test fixtures for Features (unified workflow): ideas, horizons and plain epics as the payload
 * carries them, and the kit a Roadmap, History or Not scheduled section draws from. Invented
 * sample data only.
 */
import type { HorizonData, IdeaData, PlainEpicFeatureData, PlanData } from "../../lib/plan-types.js";
import type { FeaturesKit } from "./plan-board";

const ZERO = { done: 0, open: 0, planned: 0, total: 0 };
const noop = () => {};

export function idea(id: string, extra: Partial<IdeaData> = {}): IdeaData {
  return {
    underway: false, activeWork: null, moving: false, lastActivityAt: "2026-12-10T00:00:00.000Z",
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

export function horizon(id: string, extra: Partial<HorizonData> = {}): HorizonData {
  return {
    openWork: 0, held: 0, queued: false, archived: false, effectivelyArchived: false, reopened: false, shippedAt: null,
    id, identifier: `ACM-${id}`, name: id, date: "2026-12-31", rank: 1, status: "in_progress", shipped: false,
    memberCount: 1, ideaCount: 1, lateCount: 0, notStartedCount: 0, shippedCount: 0, units: ZERO, unsizedCount: 0,
    records: { leaves: 1, shipped: 0, started: 0, shaped: 1, exploring: 0, raw: 0, parentCount: 0 }, progress: null, percent: null,
    complete: false, runMode: null, goal: [], awaitingApproval: false, late: false, state: "active", actions: [], planSteps: [], needsYou: 0,
    ...extra,
  };
}

export function feature(id: string, extra: Partial<PlainEpicFeatureData> = {}): PlainEpicFeatureData {
  return {
    underway: false, activeWork: null, moving: false, milestone: null, researchOnly: false,
    actions: [{ id: "schedule", label: "Schedule", who: "person" }],
    id, identifier: `ACM-${id.toUpperCase()}`, title: `Epic ${id}`, kind: "epic", status: "in_progress", plan: null, state: "started",
    parentId: null, horizonId: "now", leaves: 10, doneLeaves: 4, progress: 0.4, percent: 40,
    actual: { start: "2026-12-01T10:00:00.000Z", end: null }, lastActivityAt: "2026-12-10T00:00:00.000Z",
    createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-12-10T00:00:00.000Z",
    ...extra,
  };
}

/** A shipped plain epic: its work done on `end`. */
export const shippedFeature = (id: string, end: string, extra: Partial<PlainEpicFeatureData> = {}) =>
  feature(id, { state: "shipped", status: "done", doneLeaves: 3, leaves: 3, percent: 100, progress: 1, actual: { start: "2026-10-01T00:00:00.000Z", end }, ...extra });

export function planOf(over: Partial<PlanData> = {}): PlanData {
  return { enabled: true, today: "2026-12-15", horizons: [], ideas: [], features: [], ...over };
}

/** What a Features section draws from in a test: the plan, no writes, nothing folded unless asked. */
export function kitOf(whole: PlanData, over: Partial<FeaturesKit> = {}): FeaturesKit {
  return {
    plan: whole, shown: whole, send: async () => null, write: async () => true, notify: noop, onOpen: noop, onOpenFeature: noop,
    filtering: false, text: "", selected: null, folded: {}, onFold: noop, onSub: noop, stick: "columns", dragging: null, onDrag: noop,
    ...over,
  };
}
