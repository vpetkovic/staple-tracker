import { useOptionalSession } from "@/lib/session";
/**
 * The add-a-filter popover — V4 (STA-89).
 *
 * Two pages in one popover: pick a dimension, then pick values inside it. That is the
 * ClickUp/Linear shape and it is not decoration — with five dimensions and an assignee
 * list that grows with the team, a single flat menu would be a scroll box where "Status"
 * and a person's name are siblings. Drilling in also gives each page its own search,
 * which is the only thing that makes a forty-label list usable.
 *
 * THREE BEHAVIOURS WORTH KEEPING:
 *
 *  1. **The value page does not close on select.** Choosing statuses is almost always
 *     plural — "in progress or in review" — and a menu that shut after each click would
 *     make the common case three round trips. Escape and click-away close it, which is
 *     what those gestures mean everywhere else in this app.
 *
 *  2. **Counts are shown, and zero is still selectable.** A count tells you whether a
 *     filter is worth applying before you apply it. Disabling the zeroes would remove the
 *     one way to confirm that nothing is blocked, which is a real question.
 *
 *  3. **`openAt` skips the picker.** A chip in the strip below opens straight onto its
 *     own dimension, because a chip that reads "In Progress" and then asks you which
 *     dimension you meant has forgotten what it is.
 *
 * This component is generic over the registry — it names no dimension anywhere. That is the
 * whole point of the registry in lib/filters.ts: dimension six lands as one entry there and
 * appears here, in the chips, and in the predicate, with no edit.
 *
 * R4b (STA-187) is the proof: pickup state, milestone and epic arrived as three entries in
 * `CONTEXT_FILTER_DIMENSIONS` and this file changed only where it had to — it now reads
 * `ALL_FILTER_DIMENSIONS` (the eight in lib/filters.ts plus those three) and threads the
 * `FilterContext` those three need through to `options`, `matches` and `format`. A dimension
 * that does not need the context never sees it.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  ALL_FILTER_DIMENSIONS,
  EMPTY_FILTER_CONTEXT,
  filterDimensionOptions,
  findFilterDimension,
  type FilterContext,
} from "@/lib/filter-dimensions";
import { unifiedWorkflowOn } from "@/lib/unified-workflow";
import { NO_HORIZON, toggleValue } from "@/lib/filters";
import type { FilterState } from "@/lib/filters";
import type { IssueRow } from "@/lib/types";
import { cn } from "@/lib/utils";
import { dimensionWords } from "./chip-words";
import { useBackToClose } from "@/lib/back-to-close";

export interface FilterMenuProps {
  /** The rows the options are derived from — the unfiltered page, not the visible one. */
  rows: readonly IssueRow[];
  state: FilterState;
  /** The served facts the milestone and epic dimensions need. See lib/filter-dimensions.ts. */
  context?: FilterContext;
  onChange: (next: FilterState) => void;
  /** Open straight onto this dimension instead of the picker. */
  openAt?: string;
  /** Under the list of dimensions: a control the header has no room for. Given what closes the menu. */
  footer?: (close: () => void) => ReactNode;
  /** The trigger. Rendered as the popover's anchor via `asChild`. */
  children: ReactNode;
}

export function FilterMenu({
  rows,
  state,
  context = EMPTY_FILTER_CONTEXT,
  onChange,
  openAt,
  footer,
  children,
}: FilterMenuProps) {
  const [open, setOpen] = useState(false);
  useBackToClose(open, () => setOpen(false));
  const [page, setPage] = useState<string | null>(openAt ?? null);

  // Reset on every open rather than on close: closing mid-drill and reopening should
  // start where the trigger says it starts, and resetting on close would be visible as
  // the page changing underneath the closing animation.
  useEffect(() => {
    if (open) setPage(openAt ?? null);
  }, [open, openAt]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} className="w-64 p-0">
        <FilterMenuBody
          rows={rows}
          state={state}
          context={context}
          onChange={onChange}
          page={page}
          onPage={setPage}
          pinned={openAt !== undefined}
        />
        {footer && page === null ? footer(() => setOpen(false)) : null}
      </PopoverContent>
    </Popover>
  );
}

export interface FilterMenuBodyProps {
  rows: readonly IssueRow[];
  state: FilterState;
  context?: FilterContext;
  onChange: (next: FilterState) => void;
  /** The dimension being drilled into, or null for the picker. */
  page: string | null;
  onPage: (page: string | null) => void;
  /** Opened straight onto a dimension: no back arrow, because there is nothing behind it. */
  pinned?: boolean;
}

/**
 * THE POPOVER'S CONTENTS, as a component of its own — R4b (STA-187).
 *
 * Split out for the reason `SortByOptions` is: Radix renders popover content through a
 * portal and only while open, so a closed popover has no markup for a server render to look
 * at, and forcing one open would be testing Radix rather than this ticket. Everything worth
 * asserting — which dimensions are offered, which options, which are checked, what the
 * counts say — lives here and takes props.
 */
export function FilterMenuBody({
  rows,
  state,
  context = EMPTY_FILTER_CONTEXT,
  onChange,
  page,
  onPage,
  pinned = false,
}: FilterMenuBodyProps) {
  // `?? null` collapses "no page chosen" and "a page naming a dimension this build does
  // not have" into one state — the picker. An `openAt` from a chip written by a newer
  // build lands there rather than rendering an empty menu with no way out.
  const session = useOptionalSession();
  const planningEnabled = session?.planningEnabled === true;
  const unified = unifiedWorkflowOn(session?.labs);
  const dimension = page === null || (page === "horizon" && !planningEnabled) ? null : (findFilterDimension(page) ?? null);
  // Counted over every row on the page: once per page shown and per change of the rows, not per render.
  const options = useMemo(
    () => (dimension ? filterDimensionOptions(dimension.id, rows, context) : []),
    [dimension, rows, context],
  );

  return (
      <div data-filter-menu={dimension ? dimension.id : "root"}>
        {dimension === null ? (
          <Command>
            <CommandInput placeholder="Filter by…" aria-label="Find a filter" />
            <CommandList>
              <CommandEmpty>no such filter</CommandEmpty>
              <CommandGroup>
                {ALL_FILTER_DIMENSIONS.filter(entry => entry.id !== "horizon" || planningEnabled).map((entry) => {
                  const selected = state.dims[entry.id]?.length ?? 0;
                  return (
                    <CommandItem
                      key={entry.id}
                      value={dimensionWords(entry.id, entry.label, unified)}
                      onSelect={() => onPage(entry.id)}
                      data-filter-dimension={entry.id}
                      className="max-md:min-h-11"
                    >
                      <span className="flex-1">{dimensionWords(entry.id, entry.label, unified)}</span>
                      {/* The count of what is ALREADY on, so re-opening the menu tells
                          you where you have been. Silent when nothing is selected. */}
                      {selected > 0 ? (
                        <span className="font-mono text-[11px] text-text-tertiary tabular-nums">
                          {selected}
                        </span>
                      ) : null}
                      <ChevronRight className="size-3.5 text-text-tertiary" aria-hidden />
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            </CommandList>
          </Command>
        ) : (
          <Command>
            {/* No back arrow when the menu was opened straight onto a dimension: there is
                nothing behind it to go back to, and an arrow that navigates somewhere the
                user never was is a trapdoor. */}
            {pinned ? (
              <div className="border-b px-2.5 py-2 text-[13px] font-medium">{dimensionWords(dimension.id, dimension.label, unified)}</div>
            ) : (
              <button
                type="button"
                onClick={() => onPage(null)}
                className={cn(
                  "flex w-full items-center gap-1.5 border-b px-2.5 py-2 text-left text-[13px] max-md:min-h-11",
                  "text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground",
                  "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring",
                )}
              >
                <ChevronLeft className="size-3.5" aria-hidden />
                {dimensionWords(dimension.id, dimension.label, unified)}
              </button>
            )}
            <CommandInput placeholder="Search…" />
            <CommandList>
              <CommandEmpty>nothing to filter by</CommandEmpty>
              <CommandGroup>
                {options.map((option) => {
                  const label = unified && dimension.id === "horizon" && option.value === NO_HORIZON ? "Off the Roadmap" : option.label;
                  const checked = (state.dims[dimension.id] ?? []).includes(option.value);
                  return (
                    <CommandItem
                      key={option.value}
                      value={label}
                      onSelect={() => onChange(toggleValue(state, dimension.id, option.value))}
                      data-filter-option={option.value}
                      data-checked={checked ? "" : undefined}
                      className="max-md:min-h-11"
                      /* R4b: the five pickup states carry one. Read generically off the
                         option, so this still names no dimension. */
                      title={option.hint}
                    >
                      {/* A real box rather than a trailing tick: multi-select has to LOOK
                          multi-select before the first click, or the menu reads as radio
                          buttons and nobody tries the second value. */}
                      <span
                        aria-hidden
                        className={cn(
                          "flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border transition-colors",
                          checked
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border-strong",
                        )}
                      >
                        {checked ? <Check className="size-2.5" strokeWidth={3} /> : null}
                      </span>
                      <span className="flex-1 truncate">{label}</span>
                      <span className="font-mono text-[11px] text-text-tertiary tabular-nums">
                        {option.count}
                      </span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            </CommandList>
          </Command>
        )}
      </div>
  );
}
