/**
 * FEATURES › ROADMAP, the model the unified workflow adds to the Horizons lens: the plain epics (an
 * epic created directly, with no plan) as features on the horizon they sit on, shipped features
 * kept on a shelf until asked for, and the counts a section and a workspace print with the plain
 * epics in them. Pure, and it computes no percent: every one is the server's.
 */
import type { FeatureState, HorizonData, IdeaData, PlainEpicFeatureData, PlanData } from "../../lib/plan-types.js";
import { planTree, type TreeRow } from "./plan-tree";

/** A plain epic as a Roadmap row, with the plain epics under it on the same section. */
export interface FeatureRow {
  feature: PlainEpicFeatureData;
  children: FeatureRow[];
}

/** The plain epics a section lists: on that horizon (`null`, Not scheduled: on none), not dropped. */
function onSection(features: readonly PlainEpicFeatureData[], horizonId: string | null): PlainEpicFeatureData[] {
  return features.filter((feature) => feature.state !== "dropped" && feature.horizonId === horizonId);
}

/**
 * A section's plain epics as a tree: each under the nearest plain epic above it when that one is on
 * the same section, else a top row. In the payload's order (oldest first).
 */
export function plainEpicTree(features: readonly PlainEpicFeatureData[], horizonId: string | null): FeatureRow[] {
  const here = onSection(features, horizonId);
  const ids = new Set(here.map((feature) => feature.id));
  const row = (feature: PlainEpicFeatureData, seen: ReadonlySet<string>): FeatureRow => ({
    feature,
    children: seen.has(feature.id) ? [] : here.filter((child) => child.parentId === feature.id).map((child) => row(child, new Set([...seen, feature.id]))),
  });
  return here.filter((feature) => feature.parentId === null || !ids.has(feature.parentId)).map((feature) => row(feature, new Set()));
}

/** A section's top rows split in two: what it lists, and the shipped ones its shelf holds until shown. */
export function shelveShipped<T>(rows: readonly T[], stateOf: (row: T) => FeatureState): { shown: T[]; shipped: T[] } {
  const shown: T[] = [];
  const shipped: T[] = [];
  for (const row of rows) (stateOf(row) === "shipped" ? shipped : shown).push(row);
  return { shown, shipped };
}

export const ideaRowState = (row: TreeRow): FeatureState => row.idea.state;
export const featureRowState = (row: FeatureRow): FeatureState => row.feature.state;

/** Everything a section of the Roadmap lists: its ideas' tree and its plain epics, before the shelf. */
export function sectionRows(plan: Pick<PlanData, "ideas" | "horizons" | "features">, horizonId: string | null): { ideas: TreeRow[]; features: FeatureRow[] } {
  return {
    ideas: planTree({ horizonId, ideas: plan.ideas, horizons: plan.horizons }),
    features: plainEpicTree(plan.features ?? [], horizonId),
  };
}

/** A horizon's records as the Roadmap counts them: the server's, and the plain epics on it not started yet. */
export type RoadmapRecords = HorizonData["records"] & { notStarted?: number };

/** Every row of a plain-epic tree, top rows and the rows under them. */
function flatten(rows: readonly FeatureRow[]): FeatureRow[] {
  return rows.flatMap((row) => [row, ...flatten(row.children)]);
}

/**
 * A horizon as its header counts it on the Roadmap: the server's horizon with the plain epics on it
 * added to its records, by state, and to what has shipped. A plain epic with plain epics under it on
 * the horizon is a parent, as a parent idea is. One nothing under has begun is counted not started,
 * never started (`records.notStarted`, a count only the Roadmap adds). Members, units and the percent
 * are the server's already (a plain epic on a horizon is its member), so they are left as they are.
 */
export function withPlainEpics(horizon: HorizonData, features: readonly PlainEpicFeatureData[]): HorizonData & { records: RoadmapRecords } {
  const rows = flatten(plainEpicTree(features, horizon.id));
  if (rows.length === 0) return horizon;
  const records: RoadmapRecords = { ...horizon.records };
  let shipped = 0;
  for (const { feature, children } of rows) {
    if (children.length > 0) records.parentCount += 1;
    else {
      records.leaves += 1;
      if (feature.state === "shipped" || feature.state === "started") records[feature.state] += 1;
      else if (feature.state === "not_started") records.notStarted = (records.notStarted ?? 0) + 1;
    }
    if (feature.state === "shipped") shipped += 1;
  }
  return { ...horizon, records, shippedCount: horizon.shippedCount + shipped };
}

/** How many features Not scheduled holds: its ideas' top rows and its plain epics, every one. */
export function notScheduledCount(plan: Pick<PlanData, "ideas" | "horizons" | "features">): number {
  const { ideas, features } = sectionRows(plan, null);
  return ideas.length + flatten(features).length;
}

/** The states a workspace's summary counts, in the order a feature lives backwards: what is moving first. */
const SUMMARY_STATES = ["started", "not_started", "shaped", "exploring", "raw"] as const;

/** A state as a count says it: "2 not started". */
export const COUNT_WORDS: Partial<Record<FeatureState, string>> = { not_started: "not started" };

/** What a workspace holds, for its header on All workspaces: "2 started · 1 not started · 3 shaped · 2 exploring"; null with none. */
export function workspaceSummary(plan: Pick<PlanData, "ideas" | "features">): string | null {
  const counts: Record<string, number> = {};
  const add = (state: FeatureState) => (counts[state] = (counts[state] ?? 0) + 1);
  for (const idea of plan.ideas) if (idea.state !== "dropped") add(idea.state);
  for (const feature of plan.features ?? []) if (feature.state !== "dropped") add(feature.state);
  const parts = SUMMARY_STATES.filter((state) => (counts[state] ?? 0) > 0).map((state) => `${counts[state]} ${COUNT_WORDS[state] ?? state}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** A workspace has a feature to show: an idea or a plain epic that is not dropped. */
export function hasFeatures(plan: Pick<PlanData, "ideas" | "features">): boolean {
  return plan.ideas.some((idea: IdeaData) => idea.state !== "dropped") || (plan.features ?? []).some((feature) => feature.state !== "dropped");
}

/** A horizon section holds something to list on All workspaces: an idea it carries or a plain epic on it. */
export function sectionHolds(plan: Pick<PlanData, "ideas" | "horizons" | "features">, horizonId: string | null): boolean {
  const rows = sectionRows(plan, horizonId);
  return rows.ideas.length > 0 || rows.features.length > 0;
}

/** "Dec 1 → Jan 9", "from Dec 1": a plain epic's window as its work ran; empty before any started, and while it is not started. */
export function featureWindow(feature: Pick<PlainEpicFeatureData, "actual" | "state">, day: (iso: string) => string): string {
  if (feature.state === "not_started") return "";
  const { start, end } = feature.actual;
  if (start && end && feature.state === "shipped") return `${day(start)} → ${day(end)}`;
  if (start) return `from ${day(start)}`;
  return "";
}
