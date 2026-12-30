/**
 * The canvas's controls — G3 (STA-56).
 *
 * One row above the canvas rather than a floating panel on it: the graph is already the
 * densest surface in the app, and every pixel of overlay is a pixel of the thing you
 * came to look at. It sits beside the legend, which is where the eye already goes to ask
 * "what am I looking at".
 *
 * This component holds no state. Collapse, filter and (from G4) the planning modes all
 * live in GraphView, because the canvas has to read them too and two copies of "which
 * epics are collapsed" is how a toolbar and a diagram start disagreeing.
 *
 * ── O4a (STA-133): THE ROW SPEAKS THE TREE'S LANGUAGE ─────────────────────────────────
 *
 * The five unlabelled toggles this row used to be were a private dialect. The tree view
 * had already settled the question next door — `view-options/GroupByMenu.tsx` and
 * `filters/FilterBar.tsx` — so the graph now says the same thing the same way:
 *
 *   1. **One trigger that states its own state.** "Group" becomes "Group: Status"; here
 *      "View" becomes "View: Frontier · done faded". Nothing has to be inferred from a
 *      highlight, and the label is the accessible name, so a screen reader hears the
 *      state too. That is also why there is no `aria-label` on the trigger — one would
 *      overwrite the very words that carry the information.
 *   2. **Muted until it is doing something.** `text-muted-foreground` at rest,
 *      `text-foreground` once the view is non-default. Same rule as Filter and Group.
 *   3. **Radiogroups with hints, not toggles.** The old modes made "off" the act of
 *      pressing the lit button again — a state with no name and no way to discover it.
 *      `Off` is now an option you can read. The old done control cycled through three
 *      states behind one label, which asked the user to remember an order; three rows
 *      state all three at once and mark the one that is true.
 *
 * Export and Copy link stay buttons at the end of the row: they are what you reach for
 * when you have finished looking, and neither is view state.
 */
import {
  Check,
  CircleAlert,
  CircleQuestionMark,
  Download,
  Ellipsis,
  LayoutGrid,
  Link2,
  List as ListIcon,
  Map as MapIcon,
  Maximize2,
  Minimize2,
  Network,
  SlidersHorizontal,
  Workflow,
  X,
} from "lucide-react";
import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { useBackToClose } from "@/lib/back-to-close";
import { onOpenRelate } from "@/lib/shell-events";
import { EmptyState, EmptyStateAction } from "@/components/plain/States";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusIcon } from "@/components/task-list/StatusIcon";
import { cn } from "@/lib/utils";
import type { GraphBarProps, GraphSelectionInfo, GraphSurface } from "./graph-contract";
import type { DoneMode, PlanningMode } from "./graph-planning";

/**
 * One row of a radiogroup. `hint` is not decoration: it is the difference between a menu
 * of nouns and a menu that tells you what you are choosing, which is the rule
 * GROUP_BY_OPTIONS already follows.
 */
interface ViewOption<T extends string> {
  id: T;
  label: string;
  hint: string;
}

const MODE_OPTIONS: readonly ViewOption<PlanningMode>[] = [
  { id: "off", label: "Off", hint: "Every ticket at full strength" },
  { id: "frontier", label: "Frontier", hint: "Only what could be picked up right now" },
  {
    id: "path",
    label: "Path to target",
    hint: "Only the unfinished work between today and the selected ticket",
  },
];

/**
 * Shown as the hint on Path to target while nothing is selected. The row is disabled
 * rather than hidden — a control that appears when you happen to click a node is a
 * control nobody discovers — and a disabled row with no reason is just a dead end.
 */
const NO_TARGET_HINT = "Select a ticket on the canvas first — this mode needs a target";

/*
 * STA-789: done is a FACT drawn settled (a quieter fill and title), never a fade. `fade` keeps
 * its id, for links already shared, and is now "Settled": finished work stays, quieter still.
 */
const DONE_OPTIONS: readonly ViewOption<DoneMode>[] = [
  { id: "show", label: "Shown", hint: "Finished work stays, drawn settled" },
  { id: "fade", label: "Settled", hint: "Finished work stays, quieter than open work" },
  { id: "hide", label: "Hidden", hint: "Finished work leaves and its edges bridge across it" },
];

/** The trigger's words, in the same shape GroupByMenu uses. Exported so a test can drive
 *  every combination without rendering a popover. */
export function viewTriggerLabel(mode: PlanningMode, doneMode: DoneMode): string {
  const parts: string[] = [];
  if (mode !== "off") parts.push(MODE_OPTIONS.find((o) => o.id === mode)?.label ?? "");
  if (doneMode !== "show") parts.push(`done ${doneMode === "fade" ? "settled" : "hidden"}`);
  return parts.length === 0 ? "View" : `View: ${parts.join(" · ")}`;
}

/**
 * Which option an arrow key should move to, or null when the key is not ours.
 *
 * ARROWS MOVE FOCUS, THEY DO NOT SELECT. A textbook radiogroup selects as it moves, but
 * every one of these radios repaints the canvas, so a keyboard user scanning the menu
 * would strobe the graph they are trying to read. Enter and Space choose, which is what
 * the Group menu's rows do; Enter opens and Escape closes come from Radix unchanged.
 *
 * The list is BOTH groups end to end, because it is one menu to the eye and Down out of
 * the last mode should land on the first done option rather than stopping at a heading.
 * Pure and exported so the behaviour is testable without a DOM.
 */
export function nextOptionIndex(count: number, current: number, key: string): number | null {
  if (count === 0 || current < 0) return null;
  switch (key) {
    case "ArrowDown":
    case "ArrowRight":
      return (current + 1) % count;
    case "ArrowUp":
    case "ArrowLeft":
      return (current - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/** G4 — the planning modes. */
export interface GraphToolbarProps {
  /** Which planning question the canvas is answering. */
  mode: PlanningMode;
  onMode: (mode: PlanningMode) => void;
  doneMode: DoneMode;
  onDoneMode: (mode: DoneMode) => void;
  /**
   * Path-to-target needs a target. Without a selection the row is disabled rather than
   * hidden, because a control that appears when you happen to click a node is a control
   * nobody discovers.
   */
  hasTarget: boolean;
  /** G5 — meeting affordances. */
  onExport: (format: "svg" | "png") => void;
  /** Absent on a canvas with no address of its own (a record's Map): no Copy link. */
  onCopyLink?: () => void;
  /** Transient confirmation text, or null. The parent owns the timer. */
  copied: string | null;
}

export function GraphToolbar({
  mode,
  onMode,
  doneMode,
  onDoneMode,
  hasTarget,
  onExport,
  onCopyLink,
  copied,
}: GraphToolbarProps) {
  const [open, setOpen] = useState(false);
  // Phone Back closes the popover, not the page (lib/back-to-close.ts).
  useBackToClose(open, () => setOpen(false));
  const label = viewTriggerLabel(mode, doneMode);
  const active = label !== "View";

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-graph-view
            data-graph-mode={mode}
            data-graph-done={doneMode}
            className={cn(
              "text-muted-foreground hover:text-foreground",
              active && "text-foreground",
            )}
          >
            <SlidersHorizontal className="size-3.5" aria-hidden />
            {label}
          </Button>
        </PopoverTrigger>

        {/*
          One popover, two questions, and it stays open after a choice. GroupByMenu closes
          on select because there is never a second thing to pick; here there always is,
          and closing after Mode would make setting both a two-visit job. Escape and
          click-away close it, which is what those gestures mean everywhere else.
        */}
        <PopoverContent align="end" className="w-72 p-1">
          <ViewOptions
            mode={mode}
            onMode={onMode}
            doneMode={doneMode}
            onDoneMode={onDoneMode}
            hasTarget={hasTarget}
          />
        </PopoverContent>
      </Popover>

      {/*
        Copy link and export are the two things someone reaches for at the END of looking
        at this, so they sit at the end of the row. Copy link reports the result in its
        own label rather than through a toast: the confirmation belongs where the click
        was, and this app has no toast system to borrow.
      */}
      {onCopyLink ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-graph-copy
          onClick={onCopyLink}
          className="text-muted-foreground hover:text-foreground"
        >
          <Link2 className="size-3.5" aria-hidden />
          {copied ?? "Copy link"}
        </Button>
      ) : null}
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-graph-export
            className="text-muted-foreground hover:text-foreground"
          >
            <Download className="size-3.5" aria-hidden />
            Export
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[13rem] p-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-start"
            onClick={() => onExport("png")}
          >
            PNG — for a slide
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-start"
            onClick={() => onExport("svg")}
          >
            SVG — vector, editable
          </Button>
        </PopoverContent>
      </Popover>
    </div>
  );
}

/**
 * The two radiogroups, and the only keyboard code in this file.
 *
 * SEPARATE FROM THE POPOVER ON PURPOSE. Radix renders its content through a portal and
 * only while open, so a popover body is unreachable to this repo's `react-dom/server`
 * tests. Everything the ticket asks to be true of the menu — the groups, the hints, the
 * disabled Path to target, the roving tab stop — is true of THIS element, and a test can
 * render it directly.
 *
 * The key handler treats both groups as one list because that is what the eye sees: Down
 * out of the last mode should land on the first done option, not stop at a heading. It
 * reads the DOM rather than tracking an index in state, because the enabled set changes
 * with `hasTarget` and a remembered index is exactly the thing that goes stale when a row
 * disables itself underneath it.
 */
export function ViewOptions({
  mode,
  onMode,
  doneMode,
  onDoneMode,
  hasTarget,
}: Pick<GraphToolbarProps, "mode" | "onMode" | "doneMode" | "onDoneMode" | "hasTarget">) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const rows = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not([disabled])'),
    ];
    const from = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = nextOptionIndex(rows.length, from, event.key);
    if (next === null) return;
    event.preventDefault();
    rows[next]?.focus();
  };

  return (
    <div data-graph-view-options onKeyDown={onKeyDown}>
      {/*
        The planning modes are mutually exclusive because they answer different questions
        about the same graph — "what can I start" and "what is in the way of this one
        thing" have different answers and only one set of nodes can be lit.
      */}
      <ViewSection title="Mode" label="Planning mode">
        {MODE_OPTIONS.map((option) => {
          const unreachable = option.id === "path" && !hasTarget;
          return (
            <ViewRadio
              key={option.id}
              option={option}
              checked={mode === option.id}
              disabled={unreachable}
              hint={unreachable ? NO_TARGET_HINT : option.hint}
              group="mode"
              onChoose={() => onMode(option.id)}
            />
          );
        })}
      </ViewSection>

      <ViewSection title="Done" label="Finished work">
        {DONE_OPTIONS.map((option) => (
          <ViewRadio
            key={option.id}
            option={option}
            checked={doneMode === option.id}
            hint={option.hint}
            group="done"
            onChoose={() => onDoneMode(option.id)}
          />
        ))}
      </ViewSection>
    </div>
  );
}

/**
 * A titled radiogroup inside the View popover.
 *
 * The heading is a real one rather than a first disabled row: two radiogroups in one
 * popover need names, and `aria-label` on the group carries the long form ("Finished
 * work") while the eye gets the short one ("Done") that fits the row.
 */
function ViewSection({
  title,
  label,
  children,
}: {
  title: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="py-0.5 first:pt-0 last:pb-0">
      <div className="px-2 pt-1 pb-0.5 text-[11px] font-medium text-muted-foreground">{title}</div>
      <div role="radiogroup" aria-label={label}>
        {children}
      </div>
    </div>
  );
}

/**
 * One option row, in GroupByMenu's markup exactly: a tick column that is always present
 * so the label never shifts, the label, and the hint under it.
 *
 * `tabIndex` roves — the checked row is the group's single tab stop and the arrow handler
 * above moves between rows from there. A disabled row is dropped from the tab order by
 * `disabled` itself, so a Path to target with no target is skipped rather than trapped.
 */
function ViewRadio<T extends string>({
  option,
  checked,
  hint,
  disabled = false,
  group,
  onChoose,
}: {
  option: ViewOption<T>;
  checked: boolean;
  hint: string;
  disabled?: boolean;
  group: "mode" | "done";
  onChoose: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      disabled={disabled}
      tabIndex={checked && !disabled ? 0 : -1}
      onClick={onChoose}
      data-view-group={group}
      data-view-option={option.id}
      className={cn(
        "flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left",
        disabled ? "cursor-not-allowed opacity-60" : "hover:bg-accent",
      )}
    >
      <span
        className={cn(
          "mt-0.5 flex size-3.5 shrink-0 items-center justify-center",
          checked ? "text-foreground" : "text-transparent",
        )}
        aria-hidden
      >
        <Check className="size-3" strokeWidth={3} />
      </span>
      <span className="min-w-0">
        <span className="block text-[13px]">{option.label}</span>
        <span className="block text-[11px] text-muted-foreground">{hint}</span>
      </span>
    </button>
  );
}

/*
 * G3's `EpicControls` LIVED HERE AND IS GONE — O4b (STA-134).
 *
 * It was two controls answering two different questions with the same nouns a hand's
 * width apart: a popover whose rows toggled COLLAPSE, and a `<Select>` beside it that set
 * the FILTER to exactly one epic. `views/graph/EpicPicker.tsx` is the single control that
 * replaces both, and the `Select` primitive left this file with it — the View menu is a
 * popover of radios, and nothing in this row is a native select any more.
 */

/* ═════════════════════════════════════════════════════════════════════════════════════
 * THE BAR — STA-789.
 *
 * One 40px row inside the canvas frame replaces the sentence, the legend row and the toolbar
 * row, and it is the same row on Tasks › Graph, a record's Map, a ticket's Connections and in
 * full screen (where it grows to 48px and carries the record's name and Exit). Left: what is
 * drawn, or the selection when there is one. Right: Relate, Lanes, View, Epics, Canvas|List,
 * `⋯` (Key, Minimap, Auto-arrange, Copy link, Export), then Full screen.
 *
 * Like the row before it, it holds no state: GraphCanvas owns every value and the bar says
 * what is true. On a phone (`compact`) Epics, List and Relate fold into `⋯`, and every
 * control is drawn at 28px and reached at 44px through an invisible area (graph.css §9).
 * ═════════════════════════════════════════════════════════════════════════════════════ */

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** The bar's left side at rest: what the canvas draws, in counts. Exported for tests. */
export function graphCountsLabel(counts: GraphBarProps["counts"], compact = false): string {
  const parts = [plural(counts.tasks, "task"), plural(counts.links, "link")];
  if (counts.epics > 0 && !compact) parts.push(plural(counts.epics, "epic"));
  return parts.join(" · ");
}

/** The selection, in the bar's words: `waits on 16 · 7 wait on it`. Exported for tests. */
export function selectionTraceLabel(selection: Pick<GraphSelectionInfo, "waitsOn" | "waitingOn">): string {
  const waits = selection.waitsOn.length;
  const waiting = selection.waitingOn.length;
  return `waits on ${waits} · ${waiting} ${waiting === 1 ? "waits" : "wait"} on it`;
}

export function GraphBar(props: GraphBarProps) {
  const {
    surface,
    fullscreen,
    fullscreenTitle,
    onToggleFullscreen,
    counts,
    selection,
    onClearSelection,
    mode,
    onMode,
    doneMode,
    onDoneMode,
    hasTarget,
    asList,
    onAsList,
    showListToggle = true,
    epicsSlot,
    relateSlot,
    lanesSlot,
    disabled = false,
    compact = false,
  } = props;
  const viewLabel = viewTriggerLabel(mode, doneMode);
  // A phone's bar keeps the selection in the sheet; the bar keeps saying what is drawn.
  const showTrace = selection !== null && !compact;

  return (
    <CanvasBar surface={surface} fullscreen={fullscreen} fullscreenTitle={fullscreenTitle} onToggleFullscreen={onToggleFullscreen}
      compact={compact} disabled={disabled} summary={graphCountsLabel(counts, compact)}
      trace={showTrace ? <SelectionTrace selection={selection} onClear={onClearSelection} /> : null}>
      {relateSlot && !compact ? <div className="staple-graph-slot" data-graph-relate-slot="">{relateSlot}</div> : null}
      {lanesSlot ? <div className="staple-graph-slot staple-graph-needs-graph" data-graph-lanes-slot="">{lanesSlot}</div> : null}

      <CanvasViewOptions compact={compact} viewLabel={viewLabel} mode={mode} doneMode={doneMode} disabled={disabled}>
        <ViewOptions mode={mode} onMode={onMode} doneMode={doneMode} onDoneMode={onDoneMode} hasTarget={hasTarget} />
      </CanvasViewOptions>

      {epicsSlot && !compact ? <div className="staple-graph-slot staple-graph-needs-graph" data-graph-epics-slot="">{epicsSlot}</div> : null}

      {showListToggle && !compact ? (
        <div className="staple-graph-seg staple-graph-needs-graph" role="group" aria-label="Show as">
          <button type="button" aria-pressed={!asList} aria-label="Canvas" title="Canvas" data-graph-canvas-toggle onClick={() => onAsList(false)} disabled={disabled}>
            <Workflow aria-hidden />
          </button>
          <button type="button" aria-pressed={asList} aria-label="List" title="List" data-graph-list-toggle onClick={() => onAsList(!asList)} disabled={disabled}>
            <ListIcon aria-hidden />
          </button>
        </div>
      ) : null}

      <GraphOverflow {...props} />
    </CanvasBar>
  );
}

export function CanvasBar({ surface, fullscreen, fullscreenTitle, onToggleFullscreen, compact, disabled, summary, trace, shortcut, children }:
  Pick<GraphBarProps, "fullscreen" | "fullscreenTitle" | "onToggleFullscreen" | "compact" | "disabled"> & {
    surface: GraphSurface | "flows"; summary: string; trace?: ReactNode; shortcut?: string; children: ReactNode;
  }) {
  return (
    <div
      role="toolbar"
      aria-label="Graph controls"
      className="staple-graph-bar staple-graph-chrome"
      data-graph-bar={surface}
      data-graph-controls-line=""
      data-fullscreen={fullscreen ? "" : undefined}
      data-compact={compact ? "" : undefined}
      data-disabled={disabled ? "" : undefined}
    >
      {fullscreen && fullscreenTitle ? (
        <div className="staple-graph-bar-title" data-graph-bar-title="">
          <span title={fullscreenTitle}>{fullscreenTitle}</span>
        </div>
      ) : null}
      {trace ?? (compact && fullscreen ? null : (
        <div className="staple-graph-sum" data-graph-counts="" aria-live="polite">
          {disabled ? <span>Loading…</span> : <b>{summary}</b>}
        </div>
      ))}
      <div className="staple-graph-spacer" />
      {children}
      <div className="staple-graph-divider" aria-hidden />
      <FullscreenButton fullscreen={fullscreen} compact={!!compact} onToggle={onToggleFullscreen} shortcut={shortcut} />
    </div>
  );
}

export function CanvasViewOptions({ compact, viewLabel, mode, doneMode, disabled, children }:
  Partial<Pick<GraphBarProps, "mode" | "doneMode" | "compact" | "disabled">> & { viewLabel: string; children: ReactNode }) {
  const [viewOpen, setViewOpen] = useState(false);
  useBackToClose(viewOpen, () => setViewOpen(false));
  return (
    <Popover open={viewOpen} onOpenChange={setViewOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="staple-graph-btn staple-graph-needs-graph"
          data-icon={compact ? "" : undefined}
          data-active={viewLabel !== "View" ? "" : undefined}
          data-graph-view
          data-graph-mode={mode}
          data-graph-done={doneMode}
          disabled={disabled}
        >
          <SlidersHorizontal aria-hidden />
          {compact ? <span className="sr-only">{viewLabel}</span> : <span className="staple-graph-btn-label">{viewLabel}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="staple-graph-chrome w-72 p-1">
        {children}
      </PopoverContent>
    </Popover>
  );
}

function SelectionTrace({ selection, onClear }: { selection: GraphSelectionInfo; onClear: () => void }) {
  return (
    <div className="staple-graph-trace" data-graph-trace={selection.id} title={selection.title}>
      <StatusIcon status={selection.status} className="size-[13px] shrink-0" />
      <span className="staple-trace-id">{selection.showWorkspace ? `${selection.workspace} · ${selection.id}` : selection.id}</span>
      <span className="staple-trace-text">{selectionTraceLabel(selection)}</span>
      <button type="button" className="staple-graph-trace-clear" aria-label="Clear selection" title="Clear (Esc)" onClick={onClear}>
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}

function FullscreenButton({ fullscreen, compact, onToggle, shortcut = "F" }: { fullscreen: boolean; compact: boolean; onToggle: () => void; shortcut?: string }) {
  return (
    <button
      type="button"
      className="staple-graph-btn"
      data-line=""
      data-icon={!fullscreen || compact ? "" : undefined}
      data-graph-fullscreen-toggle=""
      aria-label={fullscreen ? "Exit full screen" : "Full screen"}
      aria-keyshortcuts={fullscreen ? "Escape" : shortcut}
      title={fullscreen ? "Exit full screen (Esc)" : `Full screen (${shortcut})`}
      aria-pressed={fullscreen}
      onClick={onToggle}
    >
      {fullscreen ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
      {fullscreen && !compact ? (
        <>
          <span>Exit</span>
          <kbd>Esc</kbd>
        </>
      ) : null}
    </button>
  );
}

/**
 * `⋯`: what is used now and then. A popover of buttons rather than a Radix menu, because on a
 * phone it also holds Epics and Relate, which are the surface's own controls with popovers of
 * their own, and a menu would close itself (and unmount them) the moment one of them opens.
 */
export function GraphOverflow({
  surface,
  compact = false,
  asList,
  onAsList,
  showListToggle = true,
  keyOpen,
  onToggleKey,
  keyHasExtra = false,
  minimapOpen,
  onToggleMinimap,
  showMinimapToggle = true,
  onAutoArrange,
  onCopyLink,
  copied,
  onExport,
  epicsSlot,
  relateSlot,
  disabled = false,
}: Pick<GraphBarProps, "keyOpen" | "onToggleKey" | "minimapOpen" | "onToggleMinimap"> &
  Partial<Pick<GraphBarProps, "surface" | "compact" | "asList" | "onAsList" | "showListToggle" | "keyHasExtra" |
    "showMinimapToggle" | "onAutoArrange" | "onCopyLink" | "copied" | "onExport" | "epicsSlot" | "relateSlot" | "disabled">>) {
  const [open, setOpen] = useState(false);
  useBackToClose(open, () => setOpen(false));
  const close = () => setOpen(false);
  // Folded `relateSlot` calls `openRelate` without a direct handle to this menu; close
  // immediately so the popover doesn't linger (or pop Relate's Back entry) while the lazy
  // dialog chunk loads.
  useEffect(() => (open ? onOpenRelate(close) : undefined), [open]);
  const folded = compact && (epicsSlot || relateSlot || (showListToggle && onAsList));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="staple-graph-btn" data-icon="" aria-label="More graph options" title="More" data-graph-more="">
          <Ellipsis aria-hidden />
          {keyHasExtra && !keyOpen ? <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-[var(--status-task-in_progress)]" /> : null}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="staple-graph-chrome staple-graph-menu" data-graph-menu="more">
        {folded ? (
          <>
            {relateSlot ? <MenuSlot label="Relate">{relateSlot}</MenuSlot> : null}
            {epicsSlot && surface !== "relations" ? <MenuSlot label="Epics">{epicsSlot}</MenuSlot> : null}
            {showListToggle && onAsList ? (
              <MenuButton
                icon={asList ? <Workflow aria-hidden /> : <ListIcon aria-hidden />}
                label={asList ? "Show as canvas" : "Show as list"}
                pressed={asList}
                attrs={{ "data-graph-list-toggle": "" }}
                disabled={disabled}
                onClick={() => {
                  onAsList(!asList);
                  close();
                }}
              />
            ) : null}
            <MenuSeparator />
          </>
        ) : null}
        <MenuButton icon={<CircleQuestionMark aria-hidden />} label="Key" shortcut="?" pressed={keyOpen} onClick={() => { onToggleKey(); close(); }} />
        {showMinimapToggle ? (
          <MenuButton icon={<MapIcon aria-hidden />} label="Minimap" shortcut="M" pressed={minimapOpen} onClick={() => { onToggleMinimap(); close(); }} />
        ) : null}
        {onAutoArrange ? (
          <MenuButton icon={<LayoutGrid aria-hidden />} label="Auto-arrange" hint="Put every card back where the layout wants it" disabled={disabled} onClick={() => { onAutoArrange(); close(); }} />
        ) : null}
        {onCopyLink || onExport ? <MenuSeparator /> : null}
        {onCopyLink ? (
          // Copy link reports the result in its own label: the confirmation belongs where the click was.
          <MenuButton icon={copied ? <Check aria-hidden /> : <Link2 aria-hidden />} label={copied ?? "Copy link"} attrs={{ "data-graph-copy": "" }} onClick={onCopyLink} />
        ) : null}
        {onExport ? <MenuButton icon={<Download aria-hidden />} label="Export PNG" hint="For a slide" attrs={{ "data-graph-export": "png" }} disabled={disabled} onClick={() => { onExport("png"); close(); }} /> : null}
        {onExport ? <MenuButton icon={<Download aria-hidden />} label="Export SVG" hint="Vector, editable" attrs={{ "data-graph-export": "svg" }} disabled={disabled} onClick={() => { onExport("svg"); close(); }} /> : null}
      </PopoverContent>
    </Popover>
  );
}

export function MenuButton({
  icon,
  label,
  hint,
  shortcut,
  pressed,
  disabled = false,
  attrs,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  hint?: string;
  shortcut?: string;
  pressed?: boolean;
  disabled?: boolean;
  attrs?: Record<string, string>;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={cn(
        "staple-graph-menu-item flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-[13px] pointer-coarse:min-h-0",
        disabled ? "cursor-not-allowed opacity-50" : "hover:bg-surface-hover",
        "[&_svg]:mt-0.5 [&_svg]:size-[15px] [&_svg]:shrink-0 [&_svg]:text-text-secondary",
      )}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      {...attrs}
    >
      {icon}
      <span className="min-w-0 flex-1">
        {label}
        {hint ? <small>{hint}</small> : null}
      </span>
      {pressed ? <Check aria-hidden className="!text-foreground" strokeWidth={3} /> : null}
      {shortcut ? <kbd className="ml-1 rounded border px-1 font-mono text-[10px] text-text-tertiary">{shortcut}</kbd> : null}
    </button>
  );
}

/**
 * A surface's own control (Relate, Epics) folded into `⋯` on a phone: one row, named once, by
 * the control's own button, which graph.css draws in the menu's row language. The slot's label
 * names the row for tests and for the row's accessible group, never as a second visible word.
 */
export function MenuSlot({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="staple-graph-menu-slot" role="group" aria-label={label} data-graph-menu-slot={label}>
      {children}
    </div>
  );
}

function MenuSeparator() {
  return <div role="separator" className="my-1 border-t" />;
}

/* ── System states: inside the canvas frame, with the bar in place ─────────────────────── */

export type GraphSystemStateKind = "loading" | "empty" | "error" | "filtered";

const STATE_WORDS: Record<Exclude<GraphSystemStateKind, "loading">, Record<"graph" | "record", { title: string; body: string; action: string }>> = {
  empty: {
    graph: { title: "No dependencies yet", body: "Link two tasks and the graph draws them.", action: "Link tasks" },
    record: { title: "No work yet", body: "Add a task or relate existing work, and the map draws it.", action: "Relate work" },
  },
  error: {
    graph: { title: "The graph could not be loaded", body: "The server did not answer. What you had open is unchanged.", action: "Try again" },
    record: { title: "The map could not be loaded", body: "The server did not answer. What you had open is unchanged.", action: "Try again" },
  },
  filtered: {
    graph: { title: "The filter hides every task here", body: "Nothing on this graph matches the filter.", action: "Clear the filter" },
    record: { title: "The filter hides every task here", body: "Nothing on this map matches the filter.", action: "Clear the filter" },
  },
};

/**
 * Loading (skeleton cards), empty (one sentence, one action), could not load (Try again) and
 * the filter hiding everything (names the filter, Clear the filter). Drawn over the stage, so
 * the bar stays where it is and Relate still works on an empty Map.
 */
export function GraphSystemState({
  kind,
  surface = "graph",
  title,
  description,
  actionLabel,
  onAction,
}: {
  kind: GraphSystemStateKind;
  surface?: GraphSurface;
  title?: string;
  description?: ReactNode;
  actionLabel?: string;
  onAction?: () => void;
}) {
  if (kind === "loading") {
    return (
      <div className="staple-graph-state" data-graph-state-kind="loading" role="status" aria-label="Loading the graph">
        <div className="staple-graph-skeleton" aria-hidden>
          <span className="staple-graph-skel" data-box="" style={{ left: "calc(50% - 290px)", top: "calc(50% - 96px)", width: 580, height: 192 }} />
          {([[-270, -52], [-270, 20], [-75, -16], [120, -52], [120, 20]] as const).map(([x, y]) => (
            <span key={`${x}:${y}`} className="staple-graph-skel" style={{ left: `calc(50% + ${x}px)`, top: `calc(50% + ${y}px)`, width: 150, height: 44 }} />
          ))}
        </div>
      </div>
    );
  }
  const words = STATE_WORDS[kind][surface === "graph" ? "graph" : "record"];
  const Icon = kind === "error" ? CircleAlert : kind === "filtered" ? SlidersHorizontal : Network;
  const action = actionLabel ?? words.action;
  if (kind === "empty" || kind === "filtered") {
    return (
      <EmptyState
        kind={kind}
        icon={Icon}
        title={title ?? words.title}
        data-graph-state-kind={kind}
        action={onAction ? <EmptyStateAction onClick={onAction}>{action}</EmptyStateAction> : undefined}
      >
        {description ?? words.body}
      </EmptyState>
    );
  }
  return (
    <div className="staple-graph-state" data-graph-state-kind={kind} role="alert">
      <div className="staple-graph-state-card">
        <div className="staple-graph-state-icon" data-tone="error">
          <Icon aria-hidden />
        </div>
        <h2>{title ?? words.title}</h2>
        <p>{description ?? words.body}</p>
        {onAction ? (
          <button type="button" className="staple-graph-state-action" onClick={onAction}>
            {action}
          </button>
        ) : null}
      </div>
    </div>
  );
}
