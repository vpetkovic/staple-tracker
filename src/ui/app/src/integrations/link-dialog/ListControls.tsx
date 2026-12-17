/**
 * The default list's status filter and sort: the sticky header over the results ("Recently
 * updated", the count, Filter and Sort), the picked statuses as removable chips, the two
 * popovers' bodies, and what the list says when the filter left nothing.
 *
 * Only the default list (an empty field, nothing pasted) is filtered and sorted; a search or a
 * pasted link shows what the server answered. The popover bodies are their own components so a
 * server render can test them (Radix renders popover content only while open).
 */
import { useState } from "react";
import { ArrowDown, ArrowDownUp, ArrowUp, Check, ListFilter, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useBackToClose } from "@/lib/back-to-close";
import { cn } from "@/lib/utils";
import { providerName } from "../link-state";
import { ProviderMark, ToneDot } from "../parts";
import type { KindFilter } from "./last-kind";
import {
  DEFAULT_RESULT_SORT,
  RESULT_SORT_MODES,
  filterTriggerName,
  filteredEmpty,
  sortTriggerName,
  sortTriggerText,
  type ResultSort,
  type ResultSortMode,
  type StatusChoice,
  type StatusOptionGroup,
} from "./logic";

export interface ListControlsState {
  /** The statuses picked, in the order they were picked. */
  picked: StatusChoice[];
  options: StatusOptionGroup[];
  sort: ResultSort;
  /** Loaded items the filter lets through, and all loaded. */
  shown: number;
  total: number;
}

export interface ListControlsActions {
  onStatuses: (picked: StatusChoice[]) => void;
  onSort: (sort: ResultSort) => void;
}

/** ScopeMenu's compact ghost button. */
const TRIGGER =
  "focus-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-label text-muted-foreground hover:bg-surface-hover hover:text-foreground data-[state=open]:bg-surface-hover pointer-coarse:h-11 [&>svg]:size-3.5 [&>svg]:shrink-0 @max-[359px]/results:px-1.5";

const CHIPS_SHOWN = 2;

/** The sticky block at the top of the default list: the heading row and, when filtered, the chips. */
export function ListHeader({ controls, actions }: { controls: ListControlsState; actions: ListControlsActions }) {
  const [filterOpen, setFilterOpen] = useState(false);
  const filtered = controls.picked.length > 0;
  const toggle = (choice: StatusChoice) =>
    actions.onStatuses(
      controls.picked.some((p) => p.key === choice.key) ? controls.picked.filter((p) => p.key !== choice.key) : [...controls.picked, choice],
    );
  const clear = () => actions.onStatuses([]);
  const hidden = controls.picked.length - CHIPS_SHOWN;
  return (
    // The dialog's own surface, so rows scroll under it without showing through.
    <div className="sticky top-0 z-10 -mx-2 bg-surface-overlay px-2 pt-2 pb-1" data-list-controls="">
      <div className="flex min-h-7 items-center gap-1 pl-2.5 pointer-coarse:min-h-11 @max-[359px]/results:gap-0.5 @max-[359px]/results:pl-1.5">
        <p className="flex min-w-0 flex-1 items-center gap-2">
          <span className={cn("truncate text-label font-medium text-muted-foreground", filtered && "@max-[359px]/results:sr-only")}>Recently updated</span>
          <span role="status" className="shrink-0 text-label text-text-tertiary tabular-nums" data-filter-count="">
            {filtered ? `${controls.shown} of ${controls.total}` : ""}
          </span>
        </p>
        <Popover open={filterOpen} onOpenChange={setFilterOpen}>
          <PopoverTrigger asChild>
            <FilterTrigger picked={controls.picked} />
          </PopoverTrigger>
          <PopoverContent align="end" className="w-60 max-w-[calc(100vw-2rem)] max-h-(--radix-popover-content-available-height) overflow-y-auto p-1">
            <StatusFilterOptions controls={controls} onToggle={toggle} onClear={clear} />
          </PopoverContent>
        </Popover>
        <SortMenu sort={controls.sort} onSort={actions.onSort} />
        <BackToClose open={filterOpen} close={() => setFilterOpen(false)} />
      </div>
      {filtered ? (
        <div className="flex flex-wrap items-center gap-1.5 px-2.5 pt-1 pb-1 @max-[359px]/results:px-1.5" data-filter-chips="">
          {controls.picked.slice(0, CHIPS_SHOWN).map((p) => (
            <span key={p.key} className="inline-flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-md border pr-1 pl-2 text-label pointer-coarse:h-8" data-filter-chip={p.key}>
              <ToneDot tone={p.tone} />
              <span className="truncate">{p.label}</span>
              <button
                type="button"
                aria-label={`Remove ${p.label}`}
                onClick={() => toggle(p)}
                className="focus-ring relative inline-flex size-4 shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-surface-hover hover:text-foreground pointer-coarse:before:absolute pointer-coarse:before:inset-[-14px] pointer-coarse:before:content-['']"
              >
                <X aria-hidden className="size-3" />
              </button>
            </span>
          ))}
          {hidden > 0 ? (
            <button
              type="button"
              aria-label={`${hidden} more ${hidden === 1 ? "status" : "statuses"}`}
              onClick={() => setFilterOpen(true)}
              className="focus-ring inline-flex h-6 shrink-0 items-center rounded-md border px-2 text-label text-muted-foreground hover:bg-surface-hover hover:text-foreground pointer-coarse:h-8"
            >
              +{hidden}
            </button>
          ) : null}
          {controls.picked.length >= 2 ? (
            <button
              type="button"
              onClick={clear}
              className="focus-ring inline-flex h-6 shrink-0 items-center rounded px-1.5 text-label text-muted-foreground hover:text-foreground pointer-coarse:h-8"
            >
              Clear
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Phone Back closes the filter popover; a component so the hook sits beside its state. */
function BackToClose({ open, close }: { open: boolean; close: () => void }) {
  useBackToClose(open, close);
  return null;
}

function FilterTrigger({ picked, ...props }: { picked: readonly StatusChoice[] } & React.ComponentProps<"button">) {
  return (
    <button type="button" {...props} aria-label={filterTriggerName(picked)} data-filter-trigger="" className={cn(TRIGGER, picked.length && "text-foreground")}>
      <ListFilter aria-hidden />
      Filter
      {picked.length ? (
        <span className="inline-flex h-4 min-w-4 items-center justify-center rounded bg-surface-selected px-1 text-caption font-medium tabular-nums">
          {picked.length}
        </span>
      ) : null}
    </button>
  );
}

function SortMenu({ sort, onSort }: { sort: ResultSort; onSort: (sort: ResultSort) => void }) {
  const [open, setOpen] = useState(false);
  useBackToClose(open, () => setOpen(false));
  const active = sort.mode !== DEFAULT_RESULT_SORT.mode;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={sortTriggerName(sort)}
          data-sort-trigger={sort.mode}
          className={cn(TRIGGER, active && "text-foreground")}
        >
          <ArrowDownUp aria-hidden />
          {sortTriggerText(sort)}
          {active ? (
            sort.direction === "asc" ? (
              <ArrowDown aria-hidden className="size-3! text-text-tertiary" data-sort-arrow="asc" />
            ) : (
              <ArrowUp aria-hidden className="size-3! text-text-tertiary" data-sort-arrow="desc" />
            )
          ) : null}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 max-w-[calc(100vw-2rem)] p-1">
        <SortOptions
          sort={sort}
          onMode={(mode) => {
            // A mode opens in its own default direction, and one choice closes the menu.
            onSort({ mode, direction: "asc" });
            setOpen(false);
          }}
          // Flipping the direction keeps the menu open: it is the choice tried both ways.
          onDirection={(direction) => onSort({ ...sort, direction })}
        />
      </PopoverContent>
    </Popover>
  );
}

/** The filter popover's body: each provider's statuses with live counts, and a footer. */
export function StatusFilterOptions({
  controls,
  onToggle,
  onClear,
}: {
  controls: ListControlsState;
  onToggle: (choice: StatusChoice) => void;
  onClear: () => void;
}) {
  const picked = new Set(controls.picked.map((p) => p.key));
  return (
    <div>
      {controls.options.length === 0 ? <p className="px-2 py-1.5 text-label text-text-tertiary">No status was read for what is loaded.</p> : null}
      {controls.options.map((group) => (
        <div key={group.providerId} role="group" aria-label={`${providerName(group.providerId)} statuses`}>
          <div className="flex h-7 items-center gap-1.5 px-2 text-caption text-text-tertiary">
            <ProviderMark providerId={group.providerId} />
            {providerName(group.providerId)}
          </div>
          {group.options.map((option) => {
            const checked = picked.has(option.key);
            return (
              <button
                key={option.key}
                type="button"
                role="checkbox"
                aria-checked={checked}
                data-status-option={option.key}
                onClick={() => onToggle(option)}
                className="focus-ring flex min-h-7 w-full items-center gap-2 rounded-sm px-2 text-left text-label hover:bg-accent pointer-coarse:min-h-11"
              >
                <span
                  aria-hidden
                  className={cn(
                    "flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border",
                    checked ? "border-foreground bg-foreground text-background" : "border-border-strong",
                  )}
                >
                  {checked ? <Check className="size-2.5" strokeWidth={3.5} /> : null}
                </span>
                <ToneDot tone={option.tone} />
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                <span className="shrink-0 text-text-tertiary tabular-nums">{option.count}</span>
              </button>
            );
          })}
        </div>
      ))}
      <div className="mt-1 flex min-h-8 items-center justify-between gap-2 border-t px-2 pt-1">
        <span className="text-label text-text-tertiary tabular-nums">{`${controls.shown} of ${controls.total} shown`}</span>
        {controls.picked.length ? (
          <button type="button" onClick={onClear} className="focus-ring rounded px-1 text-label hover:underline pointer-coarse:min-h-11">
            Clear
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** The sort popover's body, in SortByMenu's anatomy: modes, then the active mode's directions. */
export function SortOptions({
  sort,
  onMode,
  onDirection,
}: {
  sort: ResultSort;
  onMode: (mode: ResultSortMode) => void;
  onDirection: (direction: ResultSort["direction"]) => void;
}) {
  const active = RESULT_SORT_MODES.find((m) => m.id === sort.mode)!;
  return (
    <div>
      <div role="radiogroup" aria-label="Sort results by">
        {RESULT_SORT_MODES.map((mode) => (
          <OptionRow key={mode.id} group="mode" option={mode.id} active={mode.id === sort.mode} label={mode.label} hint={mode.hint} onSelect={() => onMode(mode.id)} />
        ))}
      </div>
      {active.directions ? (
        <>
          <div className="my-1 border-t" role="presentation" />
          <div role="radiogroup" aria-label="Sort direction">
            {(["asc", "desc"] as const).map((direction) => (
              <OptionRow
                key={direction}
                group="direction"
                option={direction}
                active={direction === sort.direction}
                label={active.directions![direction]}
                onSelect={() => onDirection(direction)}
              />
            ))}
          </div>
          <p className="px-2 pt-1.5 pb-1 text-[11px] text-muted-foreground">Ties keep the most recently updated first.</p>
        </>
      ) : null}
    </div>
  );
}

function OptionRow({
  group,
  option,
  active,
  label,
  hint,
  onSelect,
}: {
  group: "mode" | "direction";
  option: string;
  active: boolean;
  label: string;
  hint?: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      data-sort-group={group}
      data-sort-option={option}
      onClick={onSelect}
      className="focus-ring flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-accent max-md:min-h-11 max-md:py-2.5 pointer-coarse:min-h-11"
    >
      <span className={cn("mt-0.5 flex size-3.5 shrink-0 items-center justify-center", active ? "text-foreground" : "text-transparent")} aria-hidden>
        <Check className="size-3" strokeWidth={3} />
      </span>
      <span className="min-w-0">
        <span className="block text-[13px]">{label}</span>
        {hint ? <span className="block text-[11px] text-muted-foreground">{hint}</span> : null}
      </span>
    </button>
  );
}

/** The list when the filter let nothing through: what it covered, and the ways out. */
export function FilteredEmpty({
  controls,
  kind,
  hasMore,
  loading,
  onClear,
  onMore,
}: {
  controls: ListControlsState;
  kind: KindFilter;
  hasMore: boolean;
  loading: boolean;
  onClear: () => void;
  onMore: () => void;
}) {
  const words = filteredEmpty(controls.picked.length, controls.total, kind);
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center" data-filter-empty="">
      <p className="text-body">{words.heading}</p>
      <p className="mt-1 text-label text-muted-foreground">{words.note}</p>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        <Button variant="outline" size="sm" className="pointer-coarse:h-11" onClick={onClear}>
          Clear filter
        </Button>
        {hasMore ? (
          <Button variant="ghost" size="sm" className="pointer-coarse:h-11" disabled={loading} onClick={onMore}>
            Load more
          </Button>
        ) : null}
      </div>
    </div>
  );
}
