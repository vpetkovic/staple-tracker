/**
 * A horizon's plan drawn as an outline (design/plan.md, "Presentation"): the one component the
 * Horizons lens, the horizon drawer and the Milestones view render, from `plan-tree.ts`. A tree
 * grid of rows with the columns Idea, Progress, Next and Planned; a parent folds its sub-ideas,
 * and two or more shipped leaves under it gather into one line. The layout follows the tree's own
 * width (`@container/tree`), so a narrow drawer gets the compact two-line rows on a wide screen:
 * under 760px a row is its title, then its state, progress, flags and step on a second line, and
 * groups start folded. Rows are one tab stop with roving focus. Every number is the server's.
 */
import { ChevronDown, ChevronRight, GripVertical } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { holdChip, holdNames, type IdeaData, type PlainEpicFeatureData } from "@/lib/plan-types";
import { GO_CHORD_MS } from "@/lib/go-keys";
import { useIsDesk, useMediaQuery } from "@/lib/use-media";
import { cn } from "@/lib/utils";
import { VoidedBadge } from "@/components/voided/VoidedBadge";
import { ideaPlanHref } from "@/detail/PlannedIdeaLinks";
import { STATE_WORDS } from "@/detail/plan-record";
import { ShippedCheck } from "@/detail/ShippedMark";
import { Amber, Flag, IdeaNumber, PLAN_WIDTH, SegmentedBar, StateGlyph, planIncomplete, useElementWidth } from "./plan-parts";
import { dayLabel } from "./plan-model";
import { featureEntries, featureKey, outlineEntries, outlineKey, type FeatureEntry, type FeatureGroup, type OutlineEntry } from "./plan-outline";
import { dateWords, nextCell, rowChip, rowCue, rowProgress, rowRing, rowStage, titleCue, type NextSignal, type RowContext } from "./feature-row";
import type { UnifiedRow } from "./roadmap-model";
import type { TreeRow } from "./plan-tree";
import { TrackGlyph } from "./TrackGlyph";
import { scrollItemIntoView, useScrollWindow } from "./plan-window";

export { SegmentedBar } from "./plan-parts";

/** How a row opens its record: in place (the lens's drawer), or as a link to it in Plan (the drawer and Milestones). */
export type TreeOpener = { onOpen: (id: string) => void } | { workspace: string };

/** The grid every line of the outline shares: two columns on a compact tree, four from 760px, five from 1040px. */
export const OUTLINE_GRID =
  "grid grid-cols-[minmax(0,1fr)_36px] items-center gap-x-2 px-3 @min-[760px]/tree:grid-cols-[minmax(0,1fr)_130px_200px_28px] @min-[760px]/tree:gap-x-4 @min-[760px]/tree:px-4 @min-[1040px]/tree:grid-cols-[minmax(0,1fr)_150px_250px_140px_28px]";
export const OUTLINE_LINE = "relative min-h-9 cursor-pointer border-b border-border/60 outline-none hover:bg-surface-hover focus-ring-inset";
const GRID = OUTLINE_GRID;
const LINE = OUTLINE_LINE;

/**
 * The tree's rows. `menu` draws a row's `⋯` (the lens's move menu; never on a reserved or dimmed
 * row); `drag` lets a delivery row be dragged to another section, on a wide tree under a fine
 * pointer only; `unfold` (a focus or filter is on) folds nothing away.
 *
 * `track` (Features, unified workflow) is the switch to the one Features row (`FeatureTree`
 * below): ideas and plain epics alike, by phase, with shipped work behind a line. Left out, the
 * tree is exactly the outline Plan, the drawer and Milestones have always drawn.
 */
export function PlanTree(props: LegacyTreeProps | FeatureTreeProps) {
  return props.track ? <FeatureTree {...props} /> : <OutlineTree {...props} />;
}

interface LegacyTreeProps {
  rows: TreeRow[];
  opener: TreeOpener;
  drag?: boolean;
  unfold?: boolean;
  selected?: string | null;
  menu?: (row: TreeRow, tabIndex: number) => ReactNode;
  onDrag?: (idea: IdeaData | null) => void;
  label?: string;
  track?: false;
}

function OutlineTree({
  rows,
  opener,
  drag = false,
  unfold = false,
  selected = null,
  menu,
  onDrag,
  label = "Ideas",
}: LegacyTreeProps) {
  const { ref, width } = useElementWidth<HTMLDivElement>();
  const desk = useIsDesk();
  const fine = useMediaQuery("(pointer: fine)", true);
  // The tree's own width once laid out; before that (and in a string render), the shell's.
  const compact = width === null ? !desk : width < PLAN_WIDTH.compact;
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [shipOpen, setShipOpen] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState<string | null>(null);
  const pending = useRef<string | null>(null);
  // A group starts open on a wide tree and folded on a compact one, until the person says otherwise.
  const isOpen = (id: string) => opened[id] ?? !compact;
  const entries = useMemo(() => outlineEntries(rows, { isOpen, shipOpen, unfold }), [rows, opened, compact, shipOpen, unfold]);
  const current = entries.some((entry) => entry.key === active) ? active : (entries[0]?.key ?? null);
  const { offsets, totalHeight } = useMemo(() => {
    const rowH = compact ? 58 : 37;
    const out = new Array<number>(entries.length);
    let y = 0;
    for (let i = 0; i < entries.length; i++) {
      out[i] = y;
      y += rowH;
    }
    return { offsets: out, totalHeight: y };
  }, [entries.length, compact]);
  const activeIdx = active !== null ? entries.findIndex((entry) => entry.key === active) : -1;
  const win = useScrollWindow(ref, offsets, totalHeight, { includeIndex: activeIdx });

  useEffect(() => {
    if (pending.current === null) return;
    const el = ref.current?.querySelector<HTMLElement>(`[data-plan-outline-key="${CSS.escape(pending.current)}"]`);
    if (el) {
      el.focus();
      pending.current = null;
    }
  });
  const toggle = (id: string) => setOpened((all) => ({ ...all, [id]: !isOpen(id) }));
  const openShipped = (parent: string) => {
    setShipOpen((all) => new Set([...all, parent]));
    // The line it was is gone: focus moves to the first leaf it gathered.
    const first = entries.find((entry) => entry.kind === "shipped" && entry.parent === parent);
    if (first?.kind === "shipped" && first.rows[0]) {
      setActive(first.rows[0].idea.id);
      pending.current = first.rows[0].idea.id;
    }
  };
  const activate = (id: string, line: HTMLElement | null) => {
    if ("onOpen" in opener) opener.onOpen(id);
    else line?.querySelector<HTMLAnchorElement>("a[data-open-plan-idea]")?.click();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const line = event.target as HTMLElement;
    const key = line.dataset.planOutlineKey;
    // Keys belong to the line itself; its ⋯ menu keeps its own.
    if (key === undefined) return;
    const move = outlineKey(entries, key, event.key, !unfold);
    if (move === null) return;
    event.preventDefault();
    if ("focus" in move) {
      setActive(move.focus);
      const targetEl = ref.current?.querySelector<HTMLElement>(`[data-plan-outline-key="${CSS.escape(move.focus)}"]`);
      if (targetEl) targetEl.focus();
      else {
        const idx = entries.findIndex((entry) => entry.key === move.focus);
        if (idx >= 0) {
          pending.current = move.focus;
          scrollItemIntoView(ref.current, offsets[idx]!, compact ? 58 : 37);
        }
      }
    } else if ("toggle" in move) toggle(move.toggle);
    else if ("shipOpen" in move) openShipped(move.shipOpen);
    else activate(move.activate, line);
  };

  const visibleEntries = win ? entries.slice(win.start, win.end) : entries;
  const topSpacer = win && win.start > 0 ? offsets[win.start]! : 0;
  const bottomSpacer = win ? Math.max(0, totalHeight - (win.end < offsets.length ? offsets[win.end]! : totalHeight)) : 0;

  return (
    <div ref={ref} className="@container/tree min-w-0">
      <div role="treegrid" aria-label={label} className="min-w-0" data-plan-tree="" onKeyDown={onKeyDown}>
        <div aria-hidden className={cn(GRID, "hidden border-b bg-surface-sunken py-1.5 text-caption text-text-tertiary @min-[760px]/tree:grid")}>
          <span>Idea</span>
          <span>Progress</span>
          <span>Next</span>
          <span className="hidden text-right @min-[1040px]/tree:block">Planned</span>
          <span />
        </div>
        {topSpacer > 0 ? <div aria-hidden="true" style={{ height: topSpacer }} /> : null}
        {visibleEntries.map((entry) => {
          const tabIndex = entry.key === current ? 0 : -1;
          const focus = () => setActive(entry.key);
          if (entry.kind === "shipped") return <ShippedLine key={entry.key} entry={entry} tabIndex={tabIndex} onFocus={focus} onOpen={() => openShipped(entry.parent)} />;
          const { row } = entry;
          const delivery = !row.reserved && row.where === null;
          return (
            <OutlineRow
              key={entry.key}
              entry={entry}
              opener={opener}
              tabIndex={tabIndex}
              folds={!unfold}
              selected={selected === row.idea.id}
              drag={drag && delivery && !compact && fine ? onDrag ?? (() => {}) : null}
              menu={menu && delivery ? menu(row, tabIndex) : null}
              onFocus={focus}
              onToggle={() => toggle(row.idea.id)}
              onActivate={(line) => activate(row.idea.id, line)}
            />
          );
        })}
        {bottomSpacer > 0 ? <div aria-hidden="true" style={{ height: bottomSpacer }} /> : null}
      </div>
    </div>
  );
}

function OutlineRow({
  entry,
  opener,
  tabIndex,
  folds,
  selected,
  drag,
  menu,
  onFocus,
  onToggle,
  onActivate,
}: {
  entry: Extract<OutlineEntry, { kind: "row" }>;
  opener: TreeOpener;
  tabIndex: number;
  /** False while a focus or filter is on: every group is open and nothing can fold, so no chevron is drawn. */
  folds: boolean;
  selected: boolean;
  drag: ((idea: IdeaData | null) => void) | null;
  menu: ReactNode;
  onFocus: () => void;
  onToggle: () => void;
  onActivate: (line: HTMLElement) => void;
}) {
  const { row, depth, open } = entry;
  const { idea } = row;
  const shipped = idea.state === "shipped";
  const dimmed = row.where !== null;
  // A row with its delivery menu is the lens's card for it: the part the old board's card played.
  const card = menu !== null;
  const flags = (
    <>
      {idea.late && !shipped ? <Flag tone="late" /> : null}
      {idea.notStarted ? <Flag tone="notStarted" /> : null}
    </>
  );
  return (
    <div
      data-plan-tree-row={idea.id}
      data-plan-tree-depth={depth}
      data-plan-tree-reserved={row.reserved ? "" : undefined}
      data-plan-tree-where={row.where ?? undefined}
      data-plan-outline-key={entry.key}
      data-plan-card={card ? idea.id : undefined}
      data-plan-card-shipped={card && shipped ? "" : undefined}
      role="row"
      aria-level={depth + 1}
      aria-expanded={folds ? (open ?? undefined) : undefined}
      aria-selected={selected}
      tabIndex={tabIndex}
      draggable={drag ? true : undefined}
      onDragStart={
        drag
          ? (event) => {
              event.dataTransfer.setData("text/plain", idea.id);
              event.dataTransfer.effectAllowed = "move";
              drag(idea);
            }
          : undefined
      }
      onDragEnd={drag ? () => drag(null) : undefined}
      onFocus={onFocus}
      onClick={(event: MouseEvent<HTMLDivElement>) => {
        // The title, the chevron and the menu do their own thing.
        if ((event.target as HTMLElement).closest("a, button, [role=menu]")) return;
        onActivate(event.currentTarget);
      }}
      style={{ "--d": depth } as CSSProperties}
      className={cn(
        GRID,
        LINE,
        "group/row",
        selected && "bg-surface-selected hover:bg-surface-selected",
        dimmed && "opacity-55",
        // On a compact tree a sub-idea's indent is a rule down its left edge, not guides.
        depth > 0 && "@max-[760px]/tree:shadow-[inset_2px_0_0_var(--color-border)]",
      )}
    >
      <div role="gridcell" className="col-start-1 row-start-1 flex min-w-0 items-center gap-2 py-[7px] @max-[760px]/tree:items-start @max-[760px]/tree:pt-[9px] @max-[760px]/tree:pb-0 @max-[760px]/tree:pl-[calc(var(--d)*16px)] @min-[760px]/tree:col-auto @min-[760px]/tree:row-auto">
        {Array.from({ length: depth }, (_, index) => (
          <span key={index} aria-hidden className="relative -my-[7px] w-[18px] shrink-0 self-stretch before:absolute before:-top-px before:-bottom-px before:left-2 before:w-px before:bg-border @max-[760px]/tree:hidden" />
        ))}
        {open === null || !folds ? (
          <span aria-hidden className="size-[18px] shrink-0" />
        ) : (
          <button
            type="button"
            tabIndex={-1}
            aria-label={open ? "Hide sub-ideas" : "Show sub-ideas"}
            aria-expanded={open}
            data-plan-tree-disclosure={idea.id}
            onClick={onToggle}
            className="relative inline-flex size-[18px] min-h-0 shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-surface-active @max-[760px]/tree:mt-[1px] @max-[760px]/tree:before:absolute @max-[760px]/tree:before:-inset-[9px] @max-[760px]/tree:before:content-['']"
          >
            {open ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}
          </button>
        )}
        <StateGlyph state={idea.state} percent={idea.percent} className="@max-[760px]/tree:mt-[3px]" />
        <IdeaNumber idea={idea} className="@max-[760px]/tree:mt-[2px]" />
        <RowTitle idea={idea} opener={opener} strong={depth === 0} shipped={shipped} />
        {idea.voided ? <VoidedBadge voided={idea.voided} className="@max-[760px]/tree:mt-[2px]" /> : null}
        {depth === 0 && row.parentTitle ? <span className="max-w-[30%] shrink truncate text-caption text-text-tertiary @max-[760px]/tree:hidden">in {row.parentTitle}</span> : null}
        <span className="flex shrink-0 items-center gap-1.5 @max-[760px]/tree:hidden">{flags}</span>
      </div>
      {/* On a compact tree, the second line; from 760px its cells are the row's own columns. */}
      <div className="col-span-full row-start-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pt-0.5 pb-[9px] pl-[calc(var(--d)*16px+48px)] text-label text-text-secondary @min-[760px]/tree:contents">
        <div role="gridcell" className="flex min-w-0 items-center gap-2">
          <ProgressCell row={row} />
        </div>
        <span className="flex items-center gap-1.5 empty:hidden @min-[760px]/tree:hidden">{flags}</span>
        <div role="gridcell" className="min-w-0 @min-[760px]/tree:truncate">
          <NextCell row={row} />
        </div>
        {open === false ? (
          <span className="@min-[760px]/tree:hidden">
            {row.children.length} sub-idea{row.children.length === 1 ? "" : "s"}
          </span>
        ) : null}
      </div>
      <div role="gridcell" className="hidden truncate text-right text-label text-text-tertiary tabular-nums @min-[1040px]/tree:block">
        {plannedWords(idea)}
      </div>
      <div
        role="gridcell"
        className="col-start-2 row-start-1 -mb-3 flex justify-end self-start pt-1 @min-[760px]/tree:mb-0 [&_button]:m-0 [&_button]:size-9 @min-[760px]/tree:col-auto @min-[760px]/tree:row-auto @min-[760px]/tree:self-center @min-[760px]/tree:pt-0 @min-[760px]/tree:opacity-0 @min-[760px]/tree:[&_button]:size-7 @min-[760px]/tree:group-hover/row:opacity-100 @min-[760px]/tree:group-focus-visible/row:opacity-100 @min-[760px]/tree:focus-within:opacity-100 @min-[760px]/tree:[@media(hover:none)]:opacity-100"
      >
        {menu}
      </div>
    </div>
  );
}

/** `3 shipped: R0 …, R1 …, R2 …`: a parent's shipped leaves as one line, until it is opened. */
function ShippedLine({ entry, tabIndex, onFocus, onOpen }: { entry: Extract<OutlineEntry, { kind: "shipped" }>; tabIndex: number; onFocus: () => void; onOpen: () => void }) {
  const titles = entry.rows.map((row) => row.idea.title).join(", ");
  return (
    <div
      data-plan-outline-key={entry.key}
      data-plan-shipped-fold={entry.parent}
      role="row"
      aria-level={entry.depth + 1}
      aria-expanded={false}
      tabIndex={tabIndex}
      onFocus={onFocus}
      onClick={onOpen}
      style={{ "--d": entry.depth } as CSSProperties}
      className={cn(GRID, LINE, "@max-[760px]/tree:shadow-[inset_2px_0_0_var(--color-border)]")}
    >
      <div role="gridcell" className="col-span-full flex min-w-0 items-center gap-2 py-[7px] text-label text-text-tertiary @min-[760px]/tree:col-span-1 @max-[760px]/tree:items-start @max-[760px]/tree:py-[9px] @max-[760px]/tree:pl-[calc(var(--d)*16px)]">
        {Array.from({ length: entry.depth }, (_, index) => (
          <span key={index} aria-hidden className="relative -my-[7px] w-[18px] shrink-0 self-stretch before:absolute before:-top-px before:-bottom-px before:left-2 before:w-px before:bg-border @max-[760px]/tree:hidden" />
        ))}
        <ChevronRight aria-hidden className="size-[18px] shrink-0 p-0.5 @max-[760px]/tree:mt-[1px]" />
        <ShippedCheck label="" className="size-3.5 shrink-0 [&_svg]:size-2.5 @max-[760px]/tree:mt-[3px]" />
        <span className="min-w-0 truncate @max-[760px]/tree:line-clamp-2 @max-[760px]/tree:whitespace-normal @max-[760px]/tree:text-reading" title={titles}>
          {entry.rows.length} shipped: {titles}
        </span>
      </div>
    </div>
  );
}

/** Where the row stands: its bar and the server's percent, or its state in words, or where it is carried instead. */
function ProgressCell({ row }: { row: TreeRow }) {
  const { idea } = row;
  if (row.where !== null) {
    return (
      <span className="truncate text-text-secondary" data-plan-tree-elsewhere>
        {row.where}
      </span>
    );
  }
  if (idea.state === "shipped") {
    return (
      <span className="truncate text-text-secondary" data-plan-tree-state="shipped">
        {idea.actual.end ? `Shipped ${dayLabel(idea.actual.end, false)}` : "Shipped"}
        {idea.delivered !== null ? <span className="text-text-tertiary"> outside the tracker</span> : null}
      </span>
    );
  }
  const word = STATE_WORDS[idea.state] ?? idea.state;
  if (idea.percent !== null && row.units.total > 0) {
    return (
      <>
        {/* Said by the glyph on a wide tree, so only read out there; printed on a compact one. */}
        <span className="sr-only @max-[760px]/tree:not-sr-only" data-plan-tree-state={idea.state}>
          {word}
        </span>
        {/* Not shipped, so not complete: a whole 100 here says incomplete. On a compact tree, the percent before a short bar. */}
        <SegmentedBar
          units={row.units}
          percent={idea.percent}
          complete={false}
          className="mt-0 min-w-0 flex-1 [&>span]:text-label [&>span]:text-text-secondary @max-[760px]/tree:flex-none @max-[760px]/tree:flex-row-reverse @max-[760px]/tree:[&>div]:w-14 @max-[760px]/tree:[&>div]:flex-none @min-[760px]/tree:[&>span]:w-[38px] @min-[760px]/tree:[&>span]:text-right"
        />
      </>
    );
  }
  return (
    <span className="truncate" data-plan-tree-state={idea.state}>
      {word}
      {idea.state === "shaped" && row.units.planned > 0 ? ` · ${row.units.planned} planned` : null}
      {idea.unsized && row.children.length === 0 ? " · unsized" : null}
    </span>
  );
}

/** What comes next: open questions (unless the step asks them), what the plan still lacks, the step, or the work under way. */
function NextCell({ row }: { row: TreeRow }) {
  const { idea } = row;
  const dimmed = row.where !== null;
  const shipped = idea.state === "shipped";
  const parts: ReactNode[] = [];
  if (idea.openQuestions > 0 && !shipped && idea.nextStep?.need !== "answer_questions") {
    parts.push(
      <Amber key="q" data-plan-tree-questions={idea.openQuestions}>
        {idea.openQuestions} question{idea.openQuestions === 1 ? "" : "s"}
      </Amber>,
    );
  }
  // Shaped, but its plan no longer passes the gate: Scaffold is held back until it does.
  if (!dimmed && planIncomplete(idea)) parts.push(<Amber key="pi" data-plan-card-incomplete="">plan incomplete</Amber>);
  // Held: a shaped sub-idea waiting on its parent or blockers, or a promoted one whose parent went back.
  const held = holdChip(idea);
  if (!dimmed && held && idea.heldBy && !(idea.state === "shaped" && row.step)) parts.push(
      <span key="held" title={holdNames(idea.heldBy)}>
        <Amber data-plan-card-held={held}>{held}</Amber>
      </span>,
    );
  if (row.step && !dimmed) {
    parts.push(
      <span key="s" className={cn(row.step.person ? "font-medium text-foreground" : "text-text-secondary")} data-plan-tree-step={idea.nextStep?.need} data-plan-tree-person={row.step.person ? "" : undefined}>
        {row.step.label}
      </span>,
    );
  } else if (!dimmed && idea.state === "started") {
    parts.push(
      <span key="w">
        {idea.linkCount} linked · {row.units.open} open
      </span>,
    );
  }
  return (
    <>
      {parts.map((part, index) => (
        <span key={index}>
          {index > 0 ? " · " : null}
          {part}
        </span>
      ))}
    </>
  );
}

/** `Nov 10 – Jan 9`, `by Mar 5`, `from Sep 27`: the planned window; nothing once shipped. */
function plannedWords(idea: IdeaData): string {
  if (idea.state === "shipped") return "";
  const { start, target } = idea.planned;
  if (start && target) return `${dayLabel(start, false)} – ${dayLabel(target, false)}`;
  if (target) return `by ${dayLabel(target, false)}`;
  if (start) return `from ${dayLabel(start, false)}`;
  return "";
}

function RowTitle({ idea, opener, strong, shipped }: { idea: IdeaData; opener: TreeOpener; strong: boolean; shipped: boolean }) {
  const className = cn(
    "min-h-0 min-w-0 truncate text-left text-body hover:underline @max-[760px]/tree:line-clamp-2 @max-[760px]/tree:whitespace-normal @max-[760px]/tree:text-reading",
    strong && "font-medium",
    shipped ? "text-text-secondary" : "text-foreground",
  );
  // The row is the tab stop; its title opens the idea on a click.
  if ("onOpen" in opener) {
    return (
      <button type="button" tabIndex={-1} className={className} title={idea.title} data-plan-child={idea.id} onClick={() => opener.onOpen(idea.id)}>
        {idea.title}
      </button>
    );
  }
  return (
    <a href={ideaPlanHref(opener.workspace, idea.id)} tabIndex={-1} className={className} title={idea.title} data-open-plan-idea={idea.id}>
      {idea.title}
    </a>
  );
}

// ──────────────────────────────────────── Features: the one row (unified workflow, `track`)

/**
 * The grid every Features line shares, by the Plan container's width: wide (from 1040px) Feature,
 * Stage, Progress, Next, Dates and ⋯; medium (740 to 1039px) without Dates; compact (under 740px)
 * the feature and ⋯, its stage, progress and next on a second line. The column header, the
 * phase headings and the shipped lines use it too, so every column lines up down the page.
 */
export const FEATURE_GRID =
  "grid grid-cols-[minmax(0,1fr)_32px] items-center gap-x-1.5 pr-2 pl-3 @min-[740px]/plan:grid-cols-[minmax(0,1fr)_118px_104px_148px_28px] @min-[740px]/plan:gap-x-3 @min-[740px]/plan:pr-4 @min-[740px]/plan:pl-[22px] @min-[1040px]/plan:grid-cols-[minmax(0,600px)_120px_116px_minmax(190px,1fr)_96px_28px] @min-[1040px]/plan:gap-x-4";

/** One sticky 28px column header per page; none on a compact page. `jumps` sit after "Feature" (Not scheduled 8 ↓, History · 3 ›). */
export function FeatureColumns({ first = "Feature", jumps, sticky = true, className }: { first?: string; jumps?: ReactNode; sticky?: boolean; className?: string }) {
  return (
    <div
      className={cn(FEATURE_GRID, "z-[6] hidden h-7 border-b bg-surface-sunken text-caption text-text-tertiary @min-[740px]/plan:grid", sticky && "sticky top-0", className)}
      data-plan-columns=""
    >
      <span className="flex min-w-0 items-center gap-3.5 truncate">
        <span aria-hidden>{first}</span>
        {jumps}
      </span>
      <span aria-hidden>Stage</span>
      <span aria-hidden>Progress</span>
      <span aria-hidden>Next</span>
      <span aria-hidden className="hidden text-right @min-[1040px]/plan:block">Dates</span>
      <span />
    </div>
  );
}

/** What the ⋯ of a Features row is handed: its tab stop, and whether it is open (the `m` key opens it). */
export interface FeatureMenuProps {
  tabIndex: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export interface FeatureTreeProps {
  track: true;
  /** The section's live rows, by phase; a group with a label draws its heading. */
  groups: FeatureGroup[];
  /** The section's shipped rows, behind one line ("6 shipped features") that opens them below it. */
  shipped?: UnifiedRow[];
  label: string;
  /** An idea's row opens by its id, a plain epic's with its record: today's callbacks. */
  onOpen: (id: string) => void;
  onOpenFeature: (feature: PlainEpicFeatureData) => void;
  /** Cmd/Ctrl+Enter: the row's page instead of the drawer. */
  onOpenPage?: (row: UnifiedRow) => void;
  context: RowContext & { activeWhenUnplanned?: boolean };
  selected?: string | null;
  unfold?: boolean;
  /** Parents start open (the Roadmap) or folded (Not scheduled); a compact page starts every parent folded. */
  defaultOpen?: boolean;
  menu?: (row: UnifiedRow, props: FeatureMenuProps) => ReactNode;
  /** Rows that may be dragged onto another section, on a wide page under a fine pointer. */
  drag?: { movable: (row: UnifiedRow) => boolean; onDrag: (row: UnifiedRow | null) => void } | null;
  /** Not scheduled's checkboxes: `x` or a click picks a row for the bulk move. */
  pick?: { picked: ReadonlySet<string>; onPick: (row: UnifiedRow) => void } | null;
  /** The section's shipped line's words: "shipped feature" by default. */
  shippedNoun?: string;
  /** The depth top rows start at: 1 under a horizon's line in History. */
  indent?: number;
  /** A capped group's "N more" link: open where the rest are. */
  onMore?: (group: string) => void;
}

const RING_TITLE: Record<string, string> = { filled: "font-medium" };

function FeatureTree({
  groups,
  shipped = [],
  label,
  onOpen,
  onOpenFeature,
  onOpenPage,
  context,
  selected = null,
  unfold = false,
  defaultOpen = true,
  menu,
  drag = null,
  pick = null,
  shippedNoun = "shipped feature",
  indent = 0,
  onMore,
}: FeatureTreeProps) {
  const ref = useRef<HTMLDivElement>(null);
  const desk = useIsDesk();
  const fine = useMediaQuery("(pointer: fine)", true);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [active, setActive] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const pendingFocus = useRef<string | null>(null);
  const lastG = useRef(0);
  const entries = useMemo(() => {
    const isOpen = (key: string) => opened[key] ?? (desk && defaultOpen);
    const shippedOpen = (key: string) => opened[key] ?? false;
    return featureEntries(groups, shipped, { isOpen, shippedOpen, unfold, base: indent });
  }, [groups, shipped, opened, desk, defaultOpen, unfold, indent]);
  const { offsets, totalHeight, byKey, firstLineKey, slots } = useMemo(() => {
    const map = new Map<string, FeatureEntry>();
    const out = new Array<number>(entries.length);
    let y = 0;
    let first: string | null = null;
    let anyFolds = false;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      map.set(entry.key, entry);
      out[i] = y;
      if (entry.kind === "group") {
        y += i === 0 ? 30 : 34;
      } else if (entry.kind === "more") {
        y += 33;
      } else if (entry.kind === "shipped") {
        if (first === null) first = entry.key;
        y += 37;
      } else {
        if (first === null) first = entry.key;
        if (!unfold && entry.open !== null) anyFolds = true;
        y += desk ? (entry.depth > 0 ? 35 : entry.row.state === "shipped" ? 37 : 41) : 64;
      }
    }
    return { offsets: out, totalHeight: y, byKey: map, firstLineKey: first, slots: anyFolds };
  }, [entries, desk, unfold]);
  const current = active !== null && byKey.has(active) ? active : firstLineKey;
  const activeIdx = active !== null ? entries.findIndex((entry) => entry.key === active) : -1;
  const win = useScrollWindow(ref, offsets, totalHeight, { includeIndex: activeIdx });
  useEffect(() => {
    if (pendingFocus.current === null) return;
    const el = ref.current?.querySelector<HTMLElement>(`[data-plan-outline-key="${CSS.escape(pendingFocus.current)}"]`);
    if (el) {
      el.focus();
      pendingFocus.current = null;
    }
  });
  const toggle = (key: string, now: boolean) => setOpened((all) => ({ ...all, [key]: !now }));
  const activate = (row: UnifiedRow, page = false) => {
    if (page && onOpenPage) onOpenPage(row);
    else if (row.item.kind === "idea") onOpen(row.item.idea.id);
    else onOpenFeature(row.item.feature);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const line = event.target as HTMLElement;
    const key = line.dataset.planOutlineKey;
    if (key === undefined || event.altKey) return;
    const entry = byKey.get(key);
    if (!entry || entry.kind === "group" || entry.kind === "more") return;
    const now = Date.now();
    // `g` arms the page's go-to chord: the `m` after it is the chord's (G M, Milestones), never the move menu.
    if (event.key === "g" || event.key === "G") {
      lastG.current = now;
      return;
    }
    const afterG = now - lastG.current <= GO_CHORD_MS;
    lastG.current = 0;
    if (entry.kind === "row" && (event.key === "m" || event.key === "M") && !afterG && !event.metaKey && !event.ctrlKey && menu) {
      event.preventDefault();
      setMenuFor(entry.key);
      return;
    }
    if (entry.kind === "row" && (event.key === "x" || event.key === "X") && pick && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      pick.onPick(entry.row);
      return;
    }
    if (event.key === "Enter" && entry.kind === "row" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      activate(entry.row, true);
      return;
    }
    if (event.metaKey || event.ctrlKey) return;
    const move = featureKey(entries, key, event.key, !unfold);
    if (move === null) return;
    event.preventDefault();
    if ("focus" in move) {
      setActive(move.focus);
      const targetEl = ref.current?.querySelector<HTMLElement>(`[data-plan-outline-key="${CSS.escape(move.focus)}"]`);
      if (targetEl) targetEl.focus();
      else {
        const idx = entries.findIndex((item) => item.key === move.focus);
        if (idx >= 0) {
          pendingFocus.current = move.focus;
          scrollItemIntoView(ref.current, offsets[idx]!, 40);
        }
      }
    } else if ("toggle" in move) {
      const target = byKey.get(move.toggle);
      if (target && (target.kind === "row" || target.kind === "shipped")) toggle(move.toggle, target.open === true);
    } else if (entry.kind === "row") activate(entry.row);
  };
  const visibleEntries = win ? entries.slice(win.start, win.end) : entries;
  const topSpacer = win && win.start > 0 ? offsets[win.start]! : 0;
  const bottomSpacer = win ? Math.max(0, totalHeight - (win.end < offsets.length ? offsets[win.end]! : totalHeight)) : 0;
  return (
    <div ref={ref} role="treegrid" aria-label={label} className="min-w-0" data-plan-tree="" data-plan-features-tree="" onKeyDown={onKeyDown}>
      {topSpacer > 0 ? <div aria-hidden="true" style={{ height: topSpacer }} /> : null}
      {visibleEntries.map((entry) => {
        if (entry.kind === "group") return <PhaseHeading key={entry.key} entry={entry} />;
        if (entry.kind === "more") {
          return (
            <div key={entry.key} role="row" className="border-b border-border/70">
              <span role="gridcell" className="flex min-h-8 items-center pr-4 pl-3 @min-[740px]/plan:pl-12">
                <button type="button" className="focus-ring inline-flex min-h-0 items-center gap-1 rounded-sm text-label font-medium text-text-secondary hover:text-foreground hover:underline" onClick={() => onMore?.(entry.group)} data-plan-group-more={entry.group}>
                  {entry.text}
                  <span aria-hidden>→</span>
                </button>
              </span>
            </div>
          );
        }
        const tabIndex = entry.key === current ? 0 : -1;
        const focus = () => setActive(entry.key);
        if (entry.kind === "shipped") {
          return <ShippedFeaturesLine key={entry.key} entry={entry} noun={shippedNoun} tabIndex={tabIndex} folds={!unfold} onFocus={focus} onToggle={() => toggle(entry.key, entry.open)} />;
        }
        const movable = drag !== null && !entry.shipped && desk && fine && drag.movable(entry.row);
        return (
          <FeatureLine
            key={entry.key}
            entry={entry}
            context={context}
            tabIndex={tabIndex}
            folds={!unfold}
            slot={slots}
            selected={selected !== null && (selected === entry.row.id || selected === entry.row.ref)}
            drag={movable ? drag!.onDrag : null}
            picked={pick ? pick.picked.has(entry.row.key) : null}
            onPick={pick ? () => pick.onPick(entry.row) : undefined}
            menu={menu && entry.row.where === null ? menu(entry.row, { tabIndex, open: menuFor === entry.key, onOpenChange: (next) => setMenuFor(next ? entry.key : null) }) : null}
            onFocus={focus}
            onToggle={() => toggle(entry.key, entry.open === true)}
            onActivate={(page) => activate(entry.row, page)}
          />
        );
      })}
      {bottomSpacer > 0 ? <div aria-hidden="true" style={{ height: bottomSpacer }} /> : null}
    </div>
  );
}

/** A phase heading inside a horizon: "In progress 4 ● 2 being worked on now". Never focused; the arrows cross it. */
function PhaseHeading({ entry }: { entry: Extract<FeatureEntry, { kind: "group" }> }) {
  return (
    <div role="row" className="mt-1 flex h-[30px] items-end gap-2 pt-1 pb-1.5 pr-4 pl-3 text-label text-text-tertiary @min-[740px]/plan:pl-12 [&:first-child]:mt-0" data-plan-phase={entry.key.slice("group:".length)}>
      <span role="gridcell" className="flex items-center gap-2">
        <span className="font-semibold text-text-secondary">{entry.label}</span>
        <span className="tabular-nums">{entry.count}</span>
        {entry.hint ? <span>{entry.hint}</span> : null}
        {entry.note ? (
          <span className="ms-1 inline-flex items-center gap-[7px] font-medium text-flag-you" data-plan-phase-live="">
            <span aria-hidden className="size-[7px] shrink-0 rounded-full bg-[color:var(--status-task-icon-in_progress)] shadow-[0_0_0_3px_color-mix(in_oklab,var(--status-task-icon-in_progress)_20%,transparent)]" />
            {entry.note}
          </span>
        ) : null}
      </span>
    </div>
  );
}

/** Depth guides: one 18px rule per level, so a sub-feature's ring sits under its parent's title. */
function Guides({ depth }: { depth: number }) {
  return (
    <>
      {Array.from({ length: depth }, (_, index) => (
        <span key={index} aria-hidden className="relative -my-[3px] hidden w-[18px] shrink-0 self-stretch before:absolute before:-top-px before:-bottom-px before:left-2 before:w-px before:bg-border-strong @min-[740px]/plan:block" />
      ))}
    </>
  );
}

/** "6 shipped features", "1 shipped part": 36px, it never moves; its rows open below it. */
function ShippedFeaturesLine({ entry, noun, tabIndex, folds, onFocus, onToggle }: { entry: Extract<FeatureEntry, { kind: "shipped" }>; noun: string; tabIndex: number; folds: boolean; onFocus: () => void; onToggle: () => void }) {
  const words = entry.part ? `${entry.count} shipped part${entry.count === 1 ? "" : "s"}` : `${entry.count} ${noun}${entry.count === 1 ? "" : "s"}`;
  const Icon = entry.open ? ChevronDown : ChevronRight;
  return (
    <div
      role="row"
      aria-level={entry.depth + 1}
      aria-expanded={entry.open}
      tabIndex={tabIndex}
      data-plan-outline-key={entry.key}
      data-plan-shipped-line={entry.parent ?? "section"}
      onFocus={onFocus}
      onClick={folds ? onToggle : undefined}
      style={{ "--d": entry.depth } as CSSProperties}
      className={cn(
        FEATURE_GRID,
        "relative min-h-9 cursor-pointer border-b border-border/70 text-label font-medium text-text-secondary outline-none hover:bg-surface-sunken hover:text-foreground focus-ring-inset",
        entry.open && "bg-surface-sunken text-foreground",
        "pointer-coarse:before:absolute pointer-coarse:before:-inset-y-1 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']",
      )}
    >
      <div role="gridcell" className="col-span-full flex min-w-0 items-center gap-2 pl-[calc(var(--d)*16px)] @min-[740px]/plan:pl-0">
        <Guides depth={entry.depth} />
        <Icon aria-hidden className="size-[18px] shrink-0 p-0.5 text-text-tertiary" />
        <ShippedCheck label="" className="size-3.5 shrink-0 [&_svg]:size-2.5" />
        <span className="min-w-0 truncate" data-plan-shipped-words="">{words}</span>
      </div>
    </div>
  );
}

const CUE_TONE: Record<string, string> = { you: "you", late: "late", warn: "notStarted" };

function FeatureLine({
  entry,
  context,
  tabIndex,
  folds,
  slot,
  selected,
  drag,
  picked,
  onPick,
  menu,
  onFocus,
  onToggle,
  onActivate,
}: {
  entry: Extract<FeatureEntry, { kind: "row" }>;
  context: FeatureTreeProps["context"];
  tabIndex: number;
  folds: boolean;
  /** Some row in this tree folds: keep the chevron's slot on a compact page too. */
  slot: boolean;
  selected: boolean;
  drag: ((row: UnifiedRow | null) => void) | null;
  picked: boolean | null;
  onPick?: () => void;
  menu: ReactNode;
  onFocus: () => void;
  onToggle: () => void;
  onActivate: (page: boolean) => void;
}) {
  const { row, depth, open, shipped } = entry;
  const ring = rowRing(row);
  const cue = shipped ? null : rowCue(row, context);
  const chip = rowChip(row);
  const stage = rowStage(row);
  const progress = rowProgress(row);
  const next = nextCell(row, context);
  const dates = dateWords(row, context);
  const title = titleCue(row);
  const plain = row.item.kind === "epic" ? row.item.feature : null;
  const ideaOf = row.item.kind === "idea" ? row.item.idea : null;
  const done = row.state === "shipped";
  const units = plain ? { done: plain.doneLeaves, open: plain.leaves - plain.doneLeaves, planned: 0 } : (row.tree?.units ?? ideaOf!.own);
  const voided = plain?.voided ?? ideaOf?.voided;
  return (
    <div
      role="row"
      aria-level={depth + 1}
      aria-expanded={folds ? (open ?? undefined) : undefined}
      aria-selected={selected}
      tabIndex={tabIndex}
      data-plan-outline-key={entry.key}
      data-plan-feature-row={row.key}
      data-plan-feature={plain ? plain.identifier : undefined}
      data-plan-tree-row={ideaOf ? ideaOf.id : undefined}
      data-plan-feature-state={row.state}
      data-plan-feature-shipped={shipped ? "" : undefined}
      data-plan-tree-where={row.where ?? undefined}
      draggable={drag ? true : undefined}
      onDragStart={
        drag
          ? (event) => {
              event.dataTransfer.setData("text/plain", row.key);
              event.dataTransfer.effectAllowed = "move";
              drag(row);
            }
          : undefined
      }
      onDragEnd={drag ? () => drag(null) : undefined}
      onFocus={onFocus}
      onClick={(event: MouseEvent<HTMLDivElement>) => {
        if ((event.target as HTMLElement).closest("a, button, input, [role=menu]")) return;
        onActivate(event.metaKey || event.ctrlKey);
      }}
      style={{ "--d": depth, "--c": slot || (open !== null && folds) ? 1 : 0, "--p": picked === null ? 0 : 1 } as CSSProperties}
      className={cn(
        FEATURE_GRID,
        "group/row relative cursor-pointer border-b border-border/70 py-[3px] outline-none hover:bg-surface-hover focus-ring-inset",
        depth > 0 ? "min-h-[34px] py-[2px]" : "min-h-10",
        done && (depth > 0 ? "min-h-[34px]" : "min-h-9"),
        shipped && "bg-surface-sunken hover:bg-surface-selected",
        picked && "bg-[color-mix(in_oklab,var(--color-ring)_9%,transparent)]",
        selected && "bg-surface-selected shadow-[inset_2px_0_0_var(--color-foreground)] hover:bg-surface-selected",
        row.where !== null && "opacity-55",
        depth > 0 && "@max-[740px]/plan:shadow-[inset_2px_0_0_var(--color-border)]",
      )}
    >
      {drag ? (
        <span aria-hidden className="absolute top-1/2 left-[3px] grid h-5 w-3.5 -translate-y-1/2 cursor-grab place-items-center text-text-tertiary opacity-0 group-hover/row:opacity-100 group-focus-visible/row:opacity-100" data-plan-grip="">
          <GripVertical className="size-[13px]" />
        </span>
      ) : null}
      <div role="gridcell" className="col-start-1 row-start-1 flex min-w-0 items-center gap-2 self-stretch pt-[7px] pl-[calc(var(--d)*16px)] @max-[740px]/plan:items-start @min-[740px]/plan:col-auto @min-[740px]/plan:row-auto @min-[740px]/plan:pt-0 @min-[740px]/plan:pl-0">
        {picked !== null ? (
          <input
            type="checkbox"
            checked={picked}
            onChange={() => onPick?.()}
            tabIndex={-1}
            aria-label={`Pick ${row.title}`}
            className="size-[15px] shrink-0 cursor-pointer accent-[var(--color-primary)] @max-[740px]/plan:mt-0.5"
            data-plan-pick={row.key}
          />
        ) : null}
        <Guides depth={depth} />
        {open === null || !folds ? (
          // A compact row with nothing to fold keeps no empty slot: its ring lines up with the phase label.
          <span aria-hidden className={cn("size-[18px] shrink-0", !slot && "@max-[740px]/plan:hidden")} />
        ) : (
          <button
            type="button"
            tabIndex={-1}
            aria-label={open ? "Hide the parts under it" : "Show the parts under it"}
            aria-expanded={open}
            data-plan-tree-disclosure={row.key}
            onClick={onToggle}
            className="relative inline-flex size-[18px] min-h-0 shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-surface-active hover:text-foreground pointer-coarse:before:absolute pointer-coarse:before:-inset-[9px] pointer-coarse:before:content-['']"
          >
            {open ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}
          </button>
        )}
        <StateGlyph state={row.state === "dropped" ? "dropped" : row.state} percent={ring.percent} tone={ring.tone ?? "quiet"} className="size-4 @max-[740px]/plan:mt-px" />
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 @min-[740px]/plan:flex-nowrap">
          <button
            type="button"
            tabIndex={-1}
            title={row.title}
            onClick={(event) => onActivate(event.metaKey || event.ctrlKey)}
            className={cn(
              "min-h-0 min-w-0 text-left text-body leading-[18px] [overflow-wrap:anywhere] line-clamp-3 hover:underline @min-[740px]/plan:line-clamp-2",
              RING_TITLE[ring.kind],
              title.quiet ? "text-text-secondary" : "text-foreground",
            )}
            data-plan-row-title=""
          >
            {row.title}
          </button>
          {row.ref ? <span className="hidden shrink-0 font-mono text-caption whitespace-nowrap text-text-tertiary tabular-nums @min-[900px]/plan:inline" data-plan-row-number="">{row.ref}</span> : null}
          {voided ? <VoidedBadge voided={voided} /> : null}
          {cue ? (
            <Flag tone={CUE_TONE[cue.tone] as "you" | "late" | "notStarted"} data-plan-row-cue={cue.text}>
              {cue.text}
            </Flag>
          ) : null}
          {chip ? (
            <span className="inline-flex h-[18px] max-w-[150px] min-w-0 shrink items-center gap-1 rounded-[5px] border border-border-strong px-1.5 text-caption whitespace-nowrap text-text-secondary" title={chip.text} data-plan-row-chip={chip.kind}>
              {chip.kind === "horizon" ? <span aria-hidden>◇</span> : null}
              <span className="truncate">{chip.text}</span>
            </span>
          ) : null}
        </span>
      </div>
      {/* Compact: the second line. From 740px its cells are the row's own columns. */}
      <div className="col-span-full row-start-2 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 pt-1 pb-2 pl-[calc(var(--d)*16px+var(--c)*26px+var(--p)*23px+24px)] text-label text-text-secondary @min-[740px]/plan:contents">
        <div role="gridcell" className={cn("flex min-w-0 items-center gap-2 whitespace-nowrap", done && "text-text-tertiary @max-[740px]/plan:hidden")} title={stage.label} aria-label={stage.label} data-plan-row-stage={row.state}>
          <TrackGlyph state={row.state} plain={stage.plain} className="hidden @min-[740px]/plan:inline-flex" />
          <span aria-hidden>{stage.word}</span>
        </div>
        <div role="gridcell" className={cn("flex min-w-0 items-center gap-2 whitespace-nowrap", done && "text-text-tertiary", progress.warn && "text-flag-todo")} data-plan-row-progress="">
          {progress.percent !== null ? (
            <SegmentedBar meter units={units} percent={progress.percent} complete={false} className="w-full @max-[740px]/plan:w-[96px] [&>span]:min-w-8 [&>span]:text-right" />
          ) : (
            <span className="truncate">{progress.text}</span>
          )}
        </div>
        <div role="gridcell" className={cn("flex min-w-0 items-center gap-1.5", done && "text-text-tertiary @max-[740px]/plan:order-first")} title={next.summary || undefined} data-plan-row-next={next.lead?.kind ?? ""}>
          {next.lead ? <NextWords signal={next.lead} /> : null}
          {next.rest.length > 0 ? (
            <span className="shrink-0 rounded border px-1 text-caption leading-4 text-text-tertiary" aria-hidden data-plan-row-more={next.rest.length}>
              +{next.rest.length}
            </span>
          ) : null}
          {next.rest.length > 0 ? <span className="sr-only">. Also: {next.rest.map((signal) => signal.text).join(", ")}</span> : null}
          {/* Dates have no column under 1040px: a shipped row prints its day here instead, and a compact one says Shipped once, first. */}
          {done && dates ? (
            <>
              <span className="tabular-nums @min-[740px]/plan:hidden">{`Shipped ${dates} ·`}</span>
              <span className="hidden tabular-nums @min-[740px]/plan:inline @min-[1040px]/plan:hidden">{dates}</span>
            </>
          ) : done ? (
            <span className="@min-[740px]/plan:hidden">Shipped ·</span>
          ) : null}
        </div>
      </div>
      <div role="gridcell" className="hidden truncate text-right text-label whitespace-nowrap text-text-tertiary tabular-nums @min-[1040px]/plan:block" data-plan-row-dates="">
        {dates}
      </div>
      <div
        role="gridcell"
        className="col-start-2 row-start-1 flex justify-end self-start pt-1 @min-[740px]/plan:col-auto @min-[740px]/plan:row-auto @min-[740px]/plan:self-center @min-[740px]/plan:pt-0 [&_button]:m-0 [&_button]:size-7 [@media(hover:hover)]:[&_button:not([aria-expanded=true])]:opacity-0 [@media(hover:hover)]:group-hover/row:[&_button]:opacity-100 [@media(hover:hover)]:group-focus-visible/row:[&_button]:opacity-100 [@media(hover:hover)]:focus-within:[&_button]:opacity-100"
      >
        {menu}
      </div>
    </div>
  );
}

/** The Next cell's lead: who is on it (with the live dot), what the person owes, what is late, or the rest in quiet words. */
function NextWords({ signal }: { signal: NextSignal }) {
  if (signal.tone === "live") {
    return (
      <span className="flex min-w-0 items-center gap-2 font-medium text-foreground" data-plan-row-live="">
        <span aria-hidden className="mx-[3px] size-[7px] shrink-0 rounded-full bg-[color:var(--status-task-icon-in_progress)] shadow-[0_0_0_3px_color-mix(in_oklab,var(--status-task-icon-in_progress)_20%,transparent)]" />
        <span className="truncate">{signal.text}</span>
      </span>
    );
  }
  const tone = signal.tone === "you" ? "font-medium text-flag-you" : signal.tone === "late" ? "font-medium text-flag-late" : signal.tone === "warn" ? "text-flag-todo" : null;
  return <span className={cn("min-w-0 truncate", tone)}>{signal.text}</span>;
}
