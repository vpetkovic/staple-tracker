/**
 * The plan's side of a detail: which records the drawer draws as plan records, and the one write
 * path its plan editors use.
 *
 * An unpromoted idea has no ticket number (the server sends `identifier: null, draft: true`, and
 * the page addresses it by id), so the drawer never shows `issue.identifier` for it: its header,
 * breadcrumb and tabs come from `planRecord`. Once promoted the same record is an epic, drawn as one, and the Plan tab stays on
 * its strip for the plan actions its state still offers.
 */
import { useCallback, useState } from "react";
import { planWrite } from "@/lib/api";
import { stayedNotes } from "@/lib/plan-placement";
import type { IdeaDetailData } from "@/lib/plan-types";
import { describeRefusal, type Refusal } from "@/lib/refusal";
import type { IssueDetail } from "@/lib/types";
import { personActor } from "./parts/person";

/** The record's plan detail, promoted or not; null outside the plan. */
export function planRecordOf(detail: IssueDetail): IdeaDetailData | null {
  return detail.planRecord ?? null;
}

/** An idea that has not been promoted: drawn as an idea, never as tracker work. */
export function isIdeaDetail(detail: IssueDetail): boolean {
  const record = planRecordOf(detail);
  return record !== null && !record.idea.promoted;
}

/**
 * Whether the record's own content (documents, restores, files) is closed to edits: a voided
 * record, until it is restored, and an unpromoted idea whose lifecycle state offers no edit (shipped, dropped). A promoted record is
 * an epic, edited as one.
 */
export function contentLocked(detail: IssueDetail): boolean {
  if (detail.issue.voided) return true;
  const record = planRecordOf(detail);
  return record !== null && !record.idea.promoted && !record.idea.actions.some((action) => action.id === "edit");
}

/** What the drawer calls the record in a sentence: an unpromoted idea is an idea, not a ticket. */
export function recordNoun(detail: IssueDetail): "idea" | "ticket" {
  return isIdeaDetail(detail) ? "idea" : "ticket";
}

/** A horizon's plan side: the horizon and the records on it; null for any other issue. */
export function horizonPlanOf(detail: IssueDetail): NonNullable<IssueDetail["horizonPlan"]> | null {
  return detail.horizonPlan ?? null;
}

/**
 * An issue with no ticket number to show: an unpromoted idea, which the server sends with
 * `draft: true` and the page addresses by its id (`getIssue`).
 */
export function hasNoNumber(issue: { id: string; identifier: string; draft?: boolean }): boolean {
  return issue.draft === true || issue.identifier === issue.id;
}

/** What the drawer calls a lifecycle state, in plain words. */
export const STATE_WORDS: Record<string, string> = {
  raw: "Raw",
  exploring: "Exploring",
  shaped: "Shaped",
  started: "Started",
  shipped: "Shipped",
  dropped: "Dropped",
  not_started: "Not started",
  planned: "Planned",
  active: "Active",
};

export type PlanWrite = (verb: string, body: Record<string, unknown>) => Promise<boolean>;

/**
 * A plan write from the drawer: sent as the person (the page is the person), then the page
 * refreshes. A refusal is kept for the tab to show where the change was asked for.
 */
export function usePlanWrite(workspace: string, refresh: () => void, reportPlacement?: (notice: string) => void): { write: PlanWrite; refusal: Refusal | null } {
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const write = useCallback<PlanWrite>(
    async (verb, body) => {
      setRefusal(null);
      reportPlacement?.("");
      try {
        const result = await planWrite(verb, { ws: workspace, actor: personActor() ?? "ui", ...body });
        reportPlacement?.(stayedNotes(result).join(" "));
        refresh();
        return true;
      } catch (error) {
        setRefusal(describeRefusal(error));
        return false;
      }
    },
    [workspace, refresh, reportPlacement],
  );
  return { write, refusal };
}

const SCAFFOLD_REQUEST = "staple:plan-scaffold-preview";

/**
 * The header's Scaffold asks the Plan tab to open its preview: scaffolding is never a one-click
 * write. A window event, as `openDetailTab` is, because the tab owns that state.
 */
export function requestScaffold(): void {
  window.dispatchEvent(new CustomEvent(SCAFFOLD_REQUEST));
}

export function onScaffoldRequest(handler: () => void): () => void {
  window.addEventListener(SCAFFOLD_REQUEST, handler);
  return () => window.removeEventListener(SCAFFOLD_REQUEST, handler);
}

/**
 * A Scaffold asked for a record whose Plan tab is not mounted yet (the record page's Work and
 * Overview, a sub-feature's page): the preview opens when that record's Plan tab mounts. Consumed
 * by whichever Plan tab mounts or hears a request first, so it can never open a later visit.
 */
let scaffoldArrival: string | null = null;

export function scaffoldOnArrival(ideaId: string): void {
  scaffoldArrival = ideaId;
}

/** Whether a Scaffold waits for this record's Plan tab; consumed either way. */
export function takeScaffoldArrival(ideaId: string): boolean {
  const asked = scaffoldArrival;
  scaffoldArrival = null;
  return asked === ideaId;
}
