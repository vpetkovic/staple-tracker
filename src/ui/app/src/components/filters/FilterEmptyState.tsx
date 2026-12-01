/**
 * WHY THE PAGE IS EMPTY, IN WORDS — R4b, rewritten in plain language.
 *
 * With a dozen filters on offer, an empty list is not self-explanatory: the reader's real
 * question is WHICH filter to take off. So under the standard empty state this says, in the
 * chips' own words, what went wrong — "“Done” and “Ready to pick up” cannot both be true",
 * or "Removing “In progress” would show 12 tasks" — and puts the fix one tap away: a button
 * per filter worth removing. The model's own sentence, which names the
 * filters by their menu names, stays behind "Show details" for whoever wants it.
 *
 * The decision is still `explainNoMatches`, a pure function over the same rows and filter
 * the view just applied (see empty-words.ts), so it can never describe a page that is not
 * on screen.
 *
 * The page is the shared empty state (components/plain/States.tsx, kind `filtered`): the
 * title is this file's own ("No tasks match these filters"), the sentence is the
 * explanation's headline (or, without one, how much is narrowing the page), and the fixes are
 * its actions, one per filter worth removing. "Clear all" is the action only when no single
 * fix is on offer: the filter bar above the list already has it.
 */
import { ShowDetails } from "@/components/plain/PlainCard";
import { EmptyState, EmptyStateAction } from "@/components/plain/States";
import { countActiveFilters, type FilterContext } from "@/lib/filter-dimensions";
import { clearFilters, type FilterState } from "@/lib/filters";
import { useOptionalSession } from "@/lib/session";
import type { IssueRow } from "@/lib/types";
import { plainEmptyExplanation, type PlainEmptyExplanation } from "./empty-words";

export interface FilterEmptyStateProps {
  /** The UNFILTERED rows — the explanation asks what each dimension is costing. */
  rows: readonly IssueRow[];
  state: FilterState;
  context: FilterContext;
  /** What the page lists, in the headline: "No {noun} match these filters". */
  noun?: string;
}

export function FilterEmptyState({ rows, state, context, noun = "tasks" }: FilterEmptyStateProps) {
  const session = useOptionalSession();
  return filteredEmpty(noun, state, plainEmptyExplanation(rows, state, context), session?.setFilters);
}

/** "No tasks match these filters" — sentence case, whatever the noun. */
export function emptyHeadline(noun: string): string {
  return `No ${noun} match these filters`;
}

/** How much is narrowing the page, in one sentence. */
export function narrowingLine(active: number, showDone: boolean): string {
  const count = active === 1 ? "1 filter is" : `${active} filters are`;
  return `${count} narrowing this view${showDone ? "" : ", and done tasks are hidden"}.`;
}

/**
 * The explanation on its own, taking everything as props — so a render test can ask what
 * it says without a session. Without `onChange` it is a readout with no buttons, and with
 * nothing filtering it is nothing.
 *
 * `data-filter-explanation` carries WHICH KIND of answer it is, because the two are acted on
 * differently: an impossible pair has to be broken, a narrowed one only has to be loosened.
 */
export function FilterExplanation({
  rows,
  state,
  context,
  onChange,
  noun = "tasks",
}: FilterEmptyStateProps & { onChange?: (next: FilterState) => void }) {
  const explanation = plainEmptyExplanation(rows, state, context);
  if (!explanation) return null;
  return filteredEmpty(noun, state, explanation, onChange);
}

/** The filtered page: the shared empty state with the explanation as its words and its fixes as its actions. */
function filteredEmpty(noun: string, state: FilterState, explanation: PlainEmptyExplanation | null, onChange?: (next: FilterState) => void) {
  const narrowing = narrowingLine(countActiveFilters(state), state.showDone);
  return (
    <EmptyState
      kind="filtered"
      title={emptyHeadline(noun)}
      action={
        onChange ? (
          <>
            {explanation?.actions.map((action) => (
              <EmptyStateAction key={action.id} data-filter-explanation-action={action.id} onClick={() => onChange(action.apply(state))}>
                {action.label}
              </EmptyStateAction>
            ))}
            {/* The filter bar above already clears everything: repeated here only when no single fix is on offer. */}
            {explanation?.actions.length ? null : (
              <EmptyStateAction data-filter-explanation-clear="" onClick={() => onChange(clearFilters())}>
                Clear all
              </EmptyStateAction>
            )}
          </>
        ) : undefined
      }
      footer={
        explanation ? (
          <ShowDetails dense>
            <p className="m-0">{narrowing}</p>
            <p data-filter-explanation-detail className="m-0">
              {explanation.detail}
            </p>
          </ShowDetails>
        ) : undefined
      }
      data-filter-empty-explained=""
      data-filter-empty=""
      data-filter-explanation={explanation ? (explanation.kind === "impossible" ? "impossible" : "narrowed") : undefined}
    >
      {explanation ? <span data-filter-explanation-headline="">{explanation.headline}</span> : narrowing}
    </EmptyState>
  );
}
