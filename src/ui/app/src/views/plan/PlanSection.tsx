/**
 * THE ONE SECTION HEADER (Features, unified workflow): every horizon on the Roadmap, Not
 * scheduled, every History section and the horizons inside them, on one workspace and on All
 * workspaces. A 44px line that sticks under the page's column header (28px, or 64px under a
 * workspace's header; at the top of a compact page, which has no column header): the fold
 * chevron, a mark (◇ a horizon, ✓ a finished one), the title, its facts, and its actions on the
 * right. A second line under it scrolls away. Its rows are `PlanTree` rows, full width.
 *
 * `nested` is a section inside a History section (a finished or archived horizon): the same line
 * and grid, 42px and not sticky, so its parent section's header keeps the place.
 */
import { ChevronDown, ChevronRight, Milestone } from "lucide-react";
import type { DragEvent, ReactNode } from "react";
import { ShippedCheck } from "@/detail/ShippedMark";
import { cn } from "@/lib/utils";
import { FEATURE_GRID } from "./PlanTree";

/** Where a section's header sticks: under the column header, under a workspace's header too (All workspaces), or nowhere. */
export type StickAt = "columns" | "workspace" | "none";

const STICK: Record<StickAt, string> = {
  columns: "sticky top-0 @min-[740px]/plan:top-7",
  workspace: "sticky top-9 @min-[740px]/plan:top-16",
  none: "",
};

export interface PlanSectionProps {
  /** The section's own marker value (`data-plan-section`), and its fold key in plan memory. */
  id: string;
  title: ReactNode;
  /** The accessible name of the section and its fold button (the title as words). */
  name: string;
  /** Clicking the title: a horizon's name opens the horizon. */
  onTitle?: () => void;
  mark?: "horizon" | "finished" | null;
  folded: boolean;
  /** Null while a focus or filter is on: the section shows every match and cannot fold. */
  onFold: (() => void) | null;
  /** Beside the title: a count, a date, a bar. */
  facts?: ReactNode;
  /** On the right: Queue, the run setting, ⋯, View all. */
  actions?: ReactNode;
  /** The second line, which scrolls away with the rows. */
  line2?: ReactNode;
  stick?: StickAt;
  nested?: boolean;
  /** A drag's mark on the section: a target it may drop on, or the one under the pointer. */
  drop?: "allowed" | "over" | null;
  dropHandlers?: { onDragOver: (event: DragEvent) => void; onDragLeave: (event: DragEvent) => void; onDrop: (event: DragEvent) => void };
  dropState?: string;
  /** The landing mark for a moment after a link landed here. */
  landed?: boolean;
  className?: string;
  children?: ReactNode;
  data?: Record<`data-${string}`, string | undefined>;
  /** Before the chevron: Not scheduled's pick-all checkbox. */
  lead?: ReactNode;
  /**
   * A nested section drawn on the rows' own grid (History's horizons): what sits in the Stage,
   * Progress, Next and Dates columns and the ⋯ column, so its counts and date line up with the
   * features under it. `facts` are then shown only on a compact page, which has no columns.
   */
  cells?: { stage?: ReactNode; progress?: ReactNode; next?: ReactNode; dates?: ReactNode; menu?: ReactNode };
}

export function PlanSection({ id, title, name, onTitle, mark = null, folded, onFold, facts, actions, line2, stick = "columns", nested = false, drop = null, dropHandlers, dropState, landed = false, className, children, data, lead, cells }: PlanSectionProps) {
  const Icon = folded ? ChevronRight : ChevronDown;
  const fold = onFold ? (
    <button
      type="button"
      aria-expanded={!folded}
      aria-label={`${folded ? "Show" : "Hide"} ${name}`}
      onClick={onFold}
      className="focus-ring relative inline-flex size-[18px] min-h-0 shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-surface-active hover:text-foreground"
      data-plan-section-fold={id}
    >
      <Icon aria-hidden className="size-3.5" />
    </button>
  ) : (
    <span aria-hidden className="size-[18px] shrink-0" />
  );
  const heading = (
    <h2 className={cn("m-0 min-w-0 flex-[0_1_auto] truncate", nested ? "text-body font-[550]" : "text-[15px] leading-[22px] font-semibold tracking-[-0.021em]")}>
      {onTitle ? (
        <button type="button" className="focus-ring block max-w-full min-h-0 truncate rounded-sm text-left underline-offset-[3px] hover:underline" onClick={onTitle} title={nested ? undefined : "Open milestone"} data-plan-section-title={id}>
          {title}
        </button>
      ) : (
        title
      )}
    </h2>
  );
  if (cells) {
    // On the rows' grid: the chevron where a top row's is, the counts in Stage and Progress, the date on the rows' right edge.
    return (
      <section
        aria-label={name}
        data-plan-section={id}
        data-plan-landed={landed ? "" : undefined}
        {...data}
        className={cn(
          "relative",
          "after:pointer-events-none after:absolute after:inset-0 after:z-[7] after:opacity-0 after:shadow-[inset_0_0_0_2px_var(--color-ring)] after:transition-opacity after:duration-700 after:content-[''] motion-reduce:after:hidden",
          landed && "after:opacity-100 after:duration-150",
          className,
        )}
      >
        <header className={cn(FEATURE_GRID, "min-h-[42px] border-b border-border/70 bg-card hover:bg-surface-hover @max-[740px]/plan:grid-cols-[minmax(0,1fr)_auto_32px]")} data-plan-section-header={id} data-plan-section-grid="">
          <div className="flex min-w-0 items-center gap-2">
            {lead}
            {fold}
            {mark === "horizon" ? <Milestone aria-hidden className="size-4 shrink-0 text-text-secondary" data-plan-horizon-mark="" /> : null}
            {mark === "finished" ? <ShippedCheck label="" className="size-4 shrink-0 [&_svg]:size-2.5" /> : null}
            {heading}
            {facts ? <span className="contents @min-[740px]/plan:hidden">{facts}</span> : null}
          </div>
          <div className="hidden min-w-0 truncate text-label text-text-secondary @min-[740px]/plan:block" data-plan-section-stage="">{cells.stage}</div>
          <div className="hidden min-w-0 truncate text-label text-text-secondary @min-[740px]/plan:block" data-plan-section-progress="">{cells.progress}</div>
          {/* Kept on a compact page too, beside ⋯: History's Archive and Restore are never only in a menu. */}
          <div className="flex min-w-0 items-center">{cells.next}</div>
          <div className="hidden truncate text-right text-label whitespace-nowrap text-text-tertiary tabular-nums @min-[1040px]/plan:block" data-plan-section-dates="">{cells.dates}</div>
          <div className="flex justify-end">{cells.menu}</div>
        </header>
        {folded ? null : children}
      </section>
    );
  }
  return (
    <section
      aria-label={name}
      data-plan-section={id}
      data-plan-drop={dropState}
      data-plan-landed={landed ? "" : undefined}
      {...dropHandlers}
      {...data}
      className={cn(
        "relative scroll-mt-7",
        !nested && "border-b",
        "after:pointer-events-none after:absolute after:inset-0 after:z-[7] after:opacity-0 after:shadow-[inset_0_0_0_2px_var(--color-ring)] after:transition-opacity after:duration-700 after:content-[''] motion-reduce:after:hidden",
        landed && "after:opacity-100 after:duration-150",
        className,
      )}
    >
      <header
        className={cn(
          "flex min-w-0 items-center gap-2 bg-card pr-4 pl-[18px] @max-[740px]/plan:pr-2 @max-[740px]/plan:pl-3",
          nested ? "min-h-[42px] border-b border-border/70 hover:bg-surface-hover" : cn("z-[5] min-h-11", STICK[stick]),
          drop !== null && "shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-ring)_45%,transparent)]",
          drop === "over" && "bg-surface-selected shadow-[inset_0_0_0_2px_var(--color-ring)]",
        )}
        data-plan-section-header={id}
      >
        {lead}
        {fold}
        {mark === "horizon" ? <Milestone aria-hidden className="size-4 shrink-0 text-text-secondary" data-plan-horizon-mark="" /> : null}
        {mark === "finished" ? <ShippedCheck label="" className="size-3.5 shrink-0 [&_svg]:size-2.5" /> : null}
        {heading}
        {facts}
        {actions ? <div className="ms-auto flex shrink-0 items-center gap-1.5">{actions}</div> : null}
      </header>
      {line2 ? (
        <div className="-mt-0.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 pr-4 pb-[9px] pl-[47px] text-label text-text-tertiary @max-[740px]/plan:pr-3 @max-[740px]/plan:pl-[41px]" data-plan-section-line2={id}>
          {line2}
        </div>
      ) : null}
      {folded ? null : children ? <div className={cn(!nested && "border-t")}>{children}</div> : null}
    </section>
  );
}

/** A section's count beside its title: "2 horizons", "20 features". */
export function SectionCount({ children }: { children: ReactNode }) {
  return <span className="shrink-0 text-label text-text-secondary tabular-nums">{children}</span>;
}
