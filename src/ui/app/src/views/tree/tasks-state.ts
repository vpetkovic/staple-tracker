/**
 * WHY THE TASKS LIST IS EMPTY, decided once from the rows the page already narrowed.
 *
 *   empty     the workspace has no tasks at all.
 *   done      it has tasks, every one finished, and only the default "done hidden" hides them.
 *             No filter is on, so the filter explanation ("0 filters are narrowing this view")
 *             would describe a narrowing that is not there.
 *   filtered  the reader narrowed it to nothing: with the filters (`by: "filters"`, which the
 *             filter explanation describes), or with Mine (`by: "mine"`), which leaves out the
 *             work assigned to other members and is not a filter either.
 *   content   there are rows to draw.
 */
import { isFilteringNow } from "@/lib/filter-dimensions";
import type { FilterState } from "@/lib/filters";

/** `hidden`: how many tasks the state keeps off the page. */
export type TasksState =
  | { kind: "empty" }
  | { kind: "done"; hidden: number }
  | { kind: "filtered"; by: "filters" | "mine"; hidden: number }
  | { kind: "content" };

export function tasksState(input: {
  /** Every task the workspace has, unfiltered. */
  loaded: number;
  /** What the filters leave. */
  filtered: number;
  /** What is drawn: the filtered rows, less what Mine leaves out. */
  shown: number;
  filters: FilterState;
}): TasksState {
  const { loaded, filtered, shown, filters } = input;
  if (loaded === 0) return { kind: "empty" };
  if (shown > 0) return { kind: "content" };
  if (filtered > 0) return { kind: "filtered", by: "mine", hidden: filtered };
  if (!isFilteringNow(filters) && !filters.showDone) return { kind: "done", hidden: loaded };
  return { kind: "filtered", by: "filters", hidden: loaded };
}
