/**
 * WHAT A WORKSPACE'S QUEUE PAGE SHOWS, and so which of its parts draw.
 *
 *   loading   the plan has not been read.
 *   error     it could not be read, and nothing was.
 *   empty     no plan and no open work: the empty plan's block is the page.
 *   no-plan   open work but no plan: the empty plan's block sits above the pick and the open
 *             work, as a hint in a page that has rows.
 *   content   a plan.
 *
 * The page has ONE action for its plan. With a plan, the strip's "Add to queue" (the title
 * line's on a phone). With none, the empty plan block's own, and the strip and the title line
 * draw none, or the page offers the same action twice in two styles: "Add to queue" when there
 * is open work to add, "New task" when there is nothing to add yet. While loading there is
 * none, so the strip does not draw an Add the empty page would then take away.
 *
 * With no plan the strip's "No plan" says what the block under it says, so it is not drawn,
 * and on an empty page neither is the "Next: No open work" row.
 */
import type { QueueView } from "@/lib/types";
import { hasOpenWork } from "./queue-words";

export type QueuePageState = "loading" | "error" | "empty" | "no-plan" | "content";

export function queuePageState(view: QueueView | null, error: Error | undefined): QueuePageState {
  if (view === null) return error ? "error" : "loading";
  if (view.entries.length > 0) return "content";
  return hasOpenWork(view.effective) ? "no-plan" : "empty";
}

export interface QueuePageParts {
  /** The strip's Add, or the phone title line's. */
  headerAdd: boolean;
  /** The empty plan's block, with its own action. */
  emptyPlan: boolean;
  /** That block's action: add open work to the plan, or create the first task. */
  bodyAction: "add" | "new-task" | null;
  /** The strip's plan counts ("No plan" when there is none). */
  standing: boolean;
  /** The pinned "Next" row. */
  next: boolean;
}

export function queuePageParts(state: QueuePageState): QueuePageParts {
  const noPlan = state === "empty" || state === "no-plan";
  const bodyAction = state === "no-plan" ? "add" : state === "empty" ? "new-task" : null;
  return { headerAdd: state === "content", emptyPlan: noPlan, bodyAction, standing: !noPlan, next: state !== "empty" };
}
