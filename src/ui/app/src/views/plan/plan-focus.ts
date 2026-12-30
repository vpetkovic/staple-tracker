/**
 * The toolbar's "Show only" focus and filter text, as data: which ideas every lens draws while
 * one is on, and the counts its pills print. A match keeps its ancestors, so a sub-idea is never
 * shown without the parent that gives it context. Pure, and it computes no number of its own:
 * each focus reads one flag the payload already carries.
 */
import type { IdeaData, PlanData } from "../../lib/plan-types.js";
import { getIdeasIndex } from "./plan-model";

export type PlanFocus = "all" | "you" | "late" | "notStarted";

/** What each focus keeps, from the payload's own flags. */
const FOCUS: Record<Exclude<PlanFocus, "all">, (idea: IdeaData) => boolean> = {
  // Its next step is the person's, or an agent proposed it shaped and the person has not answered.
  you: (idea) => idea.nextStep?.who === "person" || idea.shapeProposal != null,
  late: (idea) => idea.late && idea.state !== "shipped",
  notStarted: (idea) => idea.notStarted,
};

const live = (idea: IdeaData) => idea.state !== "dropped";

type Feature = NonNullable<PlanData["features"]>[number];

/**
 * What each focus keeps of the plain epics, truthfully: a plain epic has no plan steps, so nothing
 * of it waits on the person, and no planned start, so its start is never overdue; it is late once
 * the horizon it is on has a date that has passed while it is still open.
 */
function featureFocus(plan: Pick<PlanData, "horizons" | "today">): Record<Exclude<PlanFocus, "all">, (feature: Feature) => boolean> {
  const dateOf = new Map(plan.horizons.map((horizon) => [horizon.id, horizon.date]));
  return {
    you: () => false,
    late: (feature) => {
      if (feature.state === "shipped" || feature.state === "dropped" || feature.horizonId === null) return false;
      const date = dateOf.get(feature.horizonId) ?? null;
      return date !== null && date < plan.today;
    },
    notStarted: () => false,
  };
}

/** How many live ideas and plain epics each pill would keep. */
export function focusCounts(plan: Pick<PlanData, "ideas"> & Partial<Pick<PlanData, "features" | "horizons" | "today">>): Record<Exclude<PlanFocus, "all">, number> {
  const ideas = plan.ideas.filter(live);
  const features = (plan.features ?? []).filter((feature) => feature.state !== "dropped");
  const epic = featureFocus({ horizons: plan.horizons ?? [], today: plan.today ?? "" });
  return {
    you: ideas.filter(FOCUS.you).length + features.filter(epic.you).length,
    late: ideas.filter(FOCUS.late).length + features.filter(epic.late).length,
    notStarted: ideas.filter(FOCUS.notStarted).length + features.filter(epic.notStarted).length,
  };
}

/** A focus or filter text is on: lenses then fold nothing away. */
export function focusing(focus: PlanFocus, text: string): boolean {
  return focus !== "all" || text.trim() !== "";
}

/**
 * The plan with `ideas` narrowed to those that match the focus and the text (a title holding
 * it, or the record's idea or ticket number spelled whole, case aside), plus every ancestor of a
 * match, in plan order. The whole plan, unchanged,
 * when neither is on.
 */
export function focusPlan(plan: PlanData, focus: PlanFocus, text: string): PlanData {
  if (!focusing(focus, text)) return plan;
  const query = text.trim().toLowerCase();
  const { byId } = getIdeasIndex(plan.ideas);
  const keep = new Set<string>();
  const predicate = focus === "all" ? null : FOCUS[focus];
  for (let i = 0; i < plan.ideas.length; i++) {
    const idea = plan.ideas[i]!;
    if (predicate !== null && (!live(idea) || !predicate(idea))) continue;
    if (query !== "" && !idea.title.toLowerCase().includes(query) && !numberedAs(idea, query)) continue;
    if (keep.has(idea.id)) continue;
    keep.add(idea.id);
    for (let pid = idea.parentId; pid !== null && !keep.has(pid); ) {
      const parent = byId.get(pid);
      if (!parent) break;
      keep.add(pid);
      pid = parent.parentId;
    }
  }
  const narrowed = { ...plan, ideas: plan.ideas.filter((idea) => keep.has(idea.id)) };
  return plan.features === undefined ? narrowed : { ...narrowed, features: focusFeatures(plan, plan.features, focus, query) };
}

/**
 * The plain epics (Features › Roadmap) a focus and text keep: those the focus keeps
 * (`featureFocus`: a late one, never one waiting on the person or with an overdue start, which a
 * plain epic cannot be), whose title holds the text or whose ticket number it is spelled whole,
 * with every plain epic above a match.
 */
function focusFeatures(plan: PlanData, features: NonNullable<PlanData["features"]>, focus: PlanFocus, query: string): NonNullable<PlanData["features"]> {
  const kept = focus === "all" ? () => true : featureFocus(plan)[focus];
  const byId = new Map(features.map((feature) => [feature.id, feature]));
  const keep = new Set<string>();
  for (const feature of features) {
    if (feature.state === "dropped" || !kept(feature)) continue;
    if (!(query === "" || feature.title.toLowerCase().includes(query) || feature.identifier.toLowerCase() === query)) continue;
    for (let cursor: string | null = feature.id; cursor !== null && !keep.has(cursor); cursor = byId.get(cursor)?.parentId ?? null) keep.add(cursor);
  }
  return features.filter((feature) => keep.has(feature.id));
}

/** Whether the text is the record's idea number or ticket number, whole: `i-sta-1` is not `I-STA-12`. */
function numberedAs(idea: PlanData["ideas"][number], query: string): boolean {
  return idea.number?.toLowerCase() === query || idea.identifier?.toLowerCase() === query;
}
