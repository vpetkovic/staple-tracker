/**
 * A horizon's plan as a tree (design/plan.md, "Presentation"): the one model the Horizons lens,
 * the horizon drawer and the Milestones view draw. Which records a horizon carries, each parent
 * with its sub-ideas under it, each record with its own state, units, open questions and plan
 * step; a sub-idea carried elsewhere dimmed with where it is; a record still being explored a
 * reserved row. Pure, and it computes no number: every count, unit and percent is the server's.
 */
import type { HorizonData, IdeaData, PlanStepData, PlanUnits } from "../../lib/plan-types.js";
import { dayLabel, getHorizonNames, getIdeasIndex } from "./plan-model";
import { planCounts } from "./plan-counts";

/** A plan step as a row says it: a few words, and whether it waits on the person. */
export interface StepLabel {
  label: string;
  person: boolean;
}

export interface TreeRow {
  idea: IdeaData;
  /** Still being thought (raw or exploring): a reserved row, never a delivery card, never dragged. */
  reserved: boolean;
  /** Not carried by this tree's horizon: `on <horizon>` or `unscheduled`, drawn dimmed. Null when it is. */
  where: string | null;
  /** A top row whose parent is not on this tree: the parent's title. */
  parentTitle: string | null;
  /** What its bar draws: a group's rollup, a leaf's own work items. */
  units: PlanUnits;
  step: StepLabel | null;
  children: TreeRow[];
}

/** The states that are still thinking: on a horizon they reserve a row, not a delivery card. */
const THINKING = new Set(["raw", "exploring"]);
/** The states delivery tracks: a top row of the Unscheduled column is one of these. */
const DELIVERY = new Set(["shaped", "started", "shipped"]);

/**
 * The tree for one horizon, or for the Unscheduled column (`horizonId` null). Its records are
 * those the horizon carries (`carriedBy`), not dropped; on Unscheduled, those no horizon carries
 * that delivery tracks. A record whose parent is on the tree sits under it; the rest are top rows.
 * A row's sub-ideas are all shown: carried here, as rows of their own; elsewhere, dimmed with
 * where. In the payload's order, which is the plan's.
 */
export function planTree(input: { horizonId: string | null; ideas: readonly IdeaData[]; horizons: ReadonlyArray<{ id: string; name: string }> }): TreeRow[] {
  const { horizonId, ideas } = input;
  const index = getIdeasIndex(ideas);
  const carriedList = index.liveByCarriedBy.get(horizonId);
  if (!carriedList || carriedList.length === 0) return [];
  // Carried here: where a record is. A member of this column: a carried record the column lists
  // (Unscheduled lists only what delivery tracks, so a shaped sub-idea of an unscheduled raw or
  // exploring parent is a top row there, not hidden under a parent the column never shows).
  const carriedHere = new Set<string>();
  const here = horizonId !== null ? carriedHere : new Set<string>();
  for (let i = 0; i < carriedList.length; i++) {
    const idea = carriedList[i]!;
    carriedHere.add(idea.id);
    if (horizonId === null && DELIVERY.has(idea.state)) here.add(idea.id);
  }
  if (here.size === 0) return [];
  const nameOf = getHorizonNames(input.horizons);
  const where = (idea: IdeaData): string | null => {
    if (carriedHere.has(idea.id)) return null;
    return idea.carriedBy === null ? "unscheduled" : `on ${nameOf.get(idea.carriedBy) ?? "another horizon"}`;
  };
  const seen = new Set<string>();
  const row = (idea: IdeaData): TreeRow => {
    const away = where(idea);
    let children: TreeRow[];
    if (away !== null || seen.has(idea.id)) {
      children = [];
    } else {
      const rawChildren = index.liveChildrenByParent.get(idea.id);
      if (!rawChildren || rawChildren.length === 0) {
        children = [];
      } else {
        seen.add(idea.id);
        children = rawChildren.map((child) => row(child));
        seen.delete(idea.id);
      }
    }
    return {
      idea,
      reserved: THINKING.has(idea.state),
      where: away,
      parentTitle: null,
      units: children.length > 0 ? idea.units : idea.own,
      step: stepLabel(idea.nextStep),
      children,
    };
  };
  const out: TreeRow[] = [];
  for (let i = 0; i < carriedList.length; i++) {
    const idea = carriedList[i]!;
    if (!here.has(idea.id)) continue;
    if (idea.parentId !== null && here.has(idea.parentId)) continue;
    const built = row(idea);
    built.parentTitle = idea.parentId === null ? null : (index.byId.get(idea.parentId)?.title ?? null);
    out.push(built);
  }
  return out;
}

/** What a record's plan step needs, in the words a row prints. */
export function stepLabel(step: PlanStepData | null): StepLabel | null {
  if (step === null) return null;
  const person = step.who === "person";
  switch (step.need) {
    case "wait": {
      const parts = [
        step.waitingOn?.parents?.length ? (step.waitingOn.parents.length === 1 ? "waiting on parent" : "waiting on parents") : null,
        step.waitingOn?.start ? `starts ${dayLabel(step.waitingOn.start, false)}` : null,
        step.waitingOn?.records?.length ? `waits on ${step.waitingOn.records.map((record) => record.title).join(", ")}` : null,
      ].filter((part): part is string => part !== null);
      return { label: parts.join(" · ") || "waiting", person };
    }
    case "scaffold":
      return { label: "ready to scaffold", person };
    case "answer_questions": {
      // The questions the step lists for the person: the server's list, printed as it is.
      const asked = step.questions ?? [];
      return { label: `needs you: ${asked.length} question${asked.length === 1 ? "" : "s"}`, person };
    }
    case "write_plan":
    case "fix_plan":
      return { label: "plan needed", person };
    case "mark_shaped":
      return { label: "ready to mark shaped", person };
    case "brainstorm":
      return { label: "to develop", person };
    case "classify":
      return { label: "to classify", person };
  }
}

/** The server's percent as the CLI prints it (`percentText` in the core): a whole 100 that is not complete says so. */
export function percentText(percent: number | null, complete: boolean): string | null {
  if (percent === null) return null;
  return `${percent}%${percent === 100 && !complete ? " incomplete" : ""}`;
}

/** What a horizon's header prints beside its bar: leaf records apart from parents, its states and what waits on the person. */
export interface TreeHeaderWords {
  records: string;
  states: string | null;
  needsYou: string | null;
}

export function treeHeader(horizon: Pick<HorizonData, "memberCount" | "needsYou"> & { records: HorizonData["records"] & { notStarted?: number } }, noun = "idea"): TreeHeaderWords {
  const { records } = horizon;
  // The Roadmap's plain epics nothing under has begun (`withPlainEpics`) are counted after started, never as started.
  const counted: Array<[number, string]> = [
    [records.shipped, "shipped"],
    [records.started, "started"],
    [records.notStarted ?? 0, "not started"],
    [records.shaped, "shaped"],
    [records.exploring, "exploring"],
    [records.raw, "raw"],
  ];
  const states = counted.filter(([count]) => count > 0).map(([count, word]) => `${count} ${word}`);
  return {
    records: planCounts(horizon, noun),
    states: states.length > 0 ? states.join(" · ") : null,
    needsYou: horizon.needsYou > 0 ? `Needs you: ${horizon.needsYou}` : null,
  };
}
