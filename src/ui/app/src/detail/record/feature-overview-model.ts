/**
 * A FEATURE'S OVERVIEW, as data (DESIGN-SPEC §6.3 "Overview follows the state", §7.1): which
 * blocks the Overview draws for the feature's state, and what each lists, from the detail and
 * the rows the page already holds.
 *
 *   Raw        To explore (the brief, Start exploring) · Latest decisions
 *   Exploring  To shape (what shaping still needs, open questions, a proposal) · Goal and acceptance, Breakdown
 *   Shaped     Ready to scaffold · Questions · Goal and acceptance, Breakdown
 *   Started    Needs you · In flight, Next up, Waiting on, Sub-features · Goal and acceptance, Process
 *   Not started (a plain epic nothing under has begun) — that said first, then Started's blocks
 *   Shipped    What shipped, by sub-feature · Acceptance · Latest decisions
 *   Dropped    Why (the latest decisions) · Restore is the header's
 *
 * Process is a slot: it is drawn once a flow applies to the feature (`detail.process`, reserved for
 * Flows), and nothing sends one yet, so it is not drawn.
 */
import type { FeatureState } from "@/lib/plan-types";
import type { FeatureProcess, IssueDetail, IssueRow, StatusCategory } from "@/lib/types";
import { planRecordOf } from "../plan-record";
import { featureFacts } from "./record-model";
import type { WorkSection } from "./feature-work-model";

export type OverviewLayout = "before-work" | "not-started" | "started" | "shipped" | "dropped";

export interface WaitingOn {
  /** The blocker's identifier. */
  ref: string;
  title: string | null;
  status: string | null;
  /** Not part of this feature. */
  outside: boolean;
  /** The feature's open work it holds, by identifier. */
  holds: string[];
}

export interface StartedLists {
  /** Work waiting on the person: in review, or parked behind an approval. */
  needsYou: IssueRow[];
  inFlight: IssueRow[];
  /** Ready, then backlog, in the order the rows have them; each with what it comes after. */
  nextUp: Array<{ row: IssueRow; after: string[] }>;
  waitingOn: WaitingOn[];
}

export const NEXT_UP_SHOWN = 5;

/** Which arrangement the Overview takes for the feature's state. */
export function overviewLayout(state: FeatureState): OverviewLayout {
  if (state === "started") return "started";
  if (state === "not_started") return "not-started";
  if (state === "shipped") return "shipped";
  if (state === "dropped") return "dropped";
  return "before-work";
}

export function featureState(detail: IssueDetail, categoryOf: (status: string) => StatusCategory): FeatureState {
  return featureFacts(detail, categoryOf).state;
}

/** The started feature's lists from its live work (`liveWorkOf`): every ticket under it, sub-features left out. */
export function startedLists(live: readonly IssueRow[], categoryOf: (status: string) => StatusCategory, all: readonly IssueRow[] = []): StartedLists {
  const work = live.filter((row) => row.issue.kind !== "epic" && row.issue.kind !== "idea");
  const byRef = new Map(live.map((row) => [row.issue.identifier, row]));
  // An outside blocker is named from the page's other rows when they hold it.
  const workspace = live[0]?.workspace;
  const elsewhere = new Map(all.filter((row) => row.workspace === workspace).map((row) => [row.issue.identifier, row]));
  const needsYou: IssueRow[] = [];
  const inFlight: IssueRow[] = [];
  const ready: Array<{ row: IssueRow; after: string[] }> = [];
  const backlog: Array<{ row: IssueRow; after: string[] }> = [];
  const waiting = new Map<string, WaitingOn>();
  for (const row of work) {
    const category = categoryOf(row.issue.status);
    if (category === "done" || category === "cancelled") continue;
    const blockers = row.deps?.blockedBy ?? [];
    if (category === "review" || category === "gated") needsYou.push(row);
    else if (category === "active") inFlight.push(row);
    else if (category === "ready") ready.push({ row, after: blockers });
    else if (category === "unstarted") backlog.push({ row, after: blockers });
    for (const ref of blockers) {
      const known = byRef.get(ref);
      const named = known ?? elsewhere.get(ref);
      const entry = waiting.get(ref) ?? { ref, title: named?.issue.title ?? null, status: named?.issue.status ?? null, outside: known === undefined, holds: [] };
      entry.holds.push(row.issue.identifier);
      waiting.set(ref, entry);
    }
  }
  return { needsYou, inFlight, nextUp: [...ready, ...backlog], waitingOn: [...waiting.values()] };
}

/** The plan record's questions still open, in its order. */
export function openQuestions(detail: IssueDetail): string[] {
  return (planRecordOf(detail)?.questions ?? []).filter((question) => !question.resolved && !question.deferred).map((question) => question.text);
}

/** The feature's goal and its acceptance criteria: the plan's when it has one, else the ticket's own. */
export function goalAndAcceptance(detail: IssueDetail): { goal: string | null; criteria: string[] } {
  const record = planRecordOf(detail);
  if (record) return { goal: record.plan.goal, criteria: record.plan.acceptance };
  return { goal: detail.issue.description, criteria: detail.issue.acceptanceCriteria ?? [] };
}

/** The latest decisions, newest last as the plan keeps them, at most `count`. */
export function latestDecisions(detail: IssueDetail, count = 3): string[] {
  const decisions = planRecordOf(detail)?.decisions ?? [];
  return decisions.slice(-count).reverse();
}

/** What shipped, by sub-feature: each with its finished tickets. The feature's own work comes first. */
export function whatShipped(sections: readonly WorkSection[]): Array<{ id: string; title: string | null; done: IssueRow[] }> {
  return sections.filter((section) => section.done.length > 0).map((section) => ({ id: section.id, title: section.sub?.title ?? null, done: section.done }));
}

/** The Process card's words (DESIGN-SPEC §10 C6): "Build and review · v3", "Set on this feature", "3 tickets in the flow". */
export function processWords(process: FeatureProcess): { title: string; source: string; foot: string } {
  const version = process.version === null || process.version === undefined || process.version === "" ? null : String(process.version);
  const tickets = process.stages.reduce((sum, stage) => sum + stage.count, 0);
  return {
    title: version ? `${process.flow} · ${/^v/i.test(version) ? version : `v${version}`}` : process.flow,
    source: process.source === "feature" ? "Set on this feature" : "From the workspace",
    foot: `${tickets} ticket${tickets === 1 ? "" : "s"} in the flow`,
  };
}
