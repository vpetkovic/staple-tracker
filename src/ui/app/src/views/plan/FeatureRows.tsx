/**
 * THE ROADMAP'S PLAIN EPICS AND ITS SHIPPED SHELF (unified workflow): an epic created directly,
 * with no plan, listed as a feature on the horizon it sits on, in the same columns as the ideas'
 * outline (`PlanTree`) above it, and the line that keeps a section's shipped features out of the
 * way until asked for.
 *
 * A plain epic's row leads with the track glyph (its first three bars one dashed span), then its
 * ticket number in mono and its title, then the tag "No plan". Standing is the server's percent on
 * a short bar and "4 of 11" of its tasks done; the last column is the window its work ran. A click
 * or Enter opens it in the drawer, as every row does; it has no move menu, because its horizon is
 * set on the epic itself (the drawer's Horizon field, the person's).
 */
import { ChevronDown, ChevronRight } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import type { PlainEpicFeatureData } from "@/lib/plan-types";
import { cn } from "@/lib/utils";
import { VoidedBadge } from "@/components/voided/VoidedBadge";
import { STATE_WORDS } from "@/detail/plan-record";
import { SegmentedBar } from "./plan-parts";
import { dayLabel } from "./plan-model";
import { OUTLINE_GRID, OUTLINE_LINE } from "./PlanTree";
import type { TreeRow } from "./plan-tree";
import { featureRowState, featureWindow, ideaRowState, shelveShipped, type FeatureRow } from "./roadmap-model";
import { TrackGlyph } from "./TrackGlyph";

const day = (iso: string) => dayLabel(iso.slice(0, 10), false);

/**
 * A Roadmap section's rows: its ideas' outline (drawn by `tree`, so each page keeps its own menus
 * and drag), then its plain epics, with the shipped ones of both on the shelf until it is opened.
 * A focus or a filter shows them all and draws no shelf, as it unfolds everything else.
 */
export function RoadmapRows({
  section,
  ideas,
  features,
  tree,
  onOpenFeature,
  selected,
  filtering,
  shelfOpen,
  onShelf,
}: {
  section: string;
  ideas: TreeRow[];
  features: FeatureRow[];
  tree: (rows: TreeRow[]) => ReactNode;
  onOpenFeature: (feature: PlainEpicFeatureData) => void;
  selected: string | null;
  filtering: boolean;
  shelfOpen: boolean;
  onShelf: () => void;
}) {
  const open = filtering || shelfOpen;
  const idea = shelveShipped(ideas, ideaRowState);
  const feature = shelveShipped(features, featureRowState);
  const shownIdeas = open ? ideas : idea.shown;
  return (
    <>
      {shownIdeas.length > 0 ? tree(shownIdeas) : null}
      {/* With no ideas' outline above them, the plain epics carry its column heads themselves. */}
      <FeatureRows rows={open ? features : feature.shown} onOpen={onOpenFeature} selected={selected} heads={shownIdeas.length === 0} />
      {filtering ? null : <ShippedShelf count={idea.shipped.length + feature.shipped.length} open={open} onToggle={onShelf} section={section} />}
    </>
  );
}

/** A section's plain epics, each with the plain epics under it indented. */
function FeatureRows({ rows, onOpen, selected = null, heads }: { rows: readonly FeatureRow[]; onOpen: (feature: PlainEpicFeatureData) => void; selected?: string | null; heads: boolean }) {
  if (rows.length === 0) return null;
  const lines: Array<{ row: FeatureRow; depth: number }> = [];
  const walk = (row: FeatureRow, depth: number) => {
    lines.push({ row, depth });
    for (const child of row.children) walk(child, depth + 1);
  };
  for (const row of rows) walk(row, 0);
  return (
    <div className="@container/tree min-w-0">
      {heads ? (
        <div aria-hidden className={cn(OUTLINE_GRID, "hidden border-b bg-surface-sunken py-1.5 text-caption text-text-tertiary @min-[760px]/tree:grid")}>
          <span>Feature</span>
          <span>Progress</span>
          <span>Next</span>
          <span className="hidden text-right @min-[1040px]/tree:block">Planned</span>
          <span />
        </div>
      ) : null}
      <div role="list" aria-label="Features with no plan" data-plan-features="">
        {lines.map(({ row, depth }) => (
          <FeatureLine key={row.feature.id} feature={row.feature} depth={depth} selected={selected === row.feature.id || selected === row.feature.identifier} onOpen={onOpen} />
        ))}
      </div>
    </div>
  );
}

function FeatureLine({ feature, depth, selected, onOpen }: { feature: PlainEpicFeatureData; depth: number; selected: boolean; onOpen: (feature: PlainEpicFeatureData) => void }) {
  const shipped = feature.state === "shipped";
  const window = featureWindow(feature, day);
  return (
    <div
      role="listitem"
      tabIndex={0}
      aria-current={selected ? "true" : undefined}
      data-plan-feature={feature.identifier}
      data-plan-feature-state={feature.state}
      onClick={() => onOpen(feature)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onOpen(feature);
      }}
      style={{ "--d": depth } as CSSProperties}
      className={cn(OUTLINE_GRID, OUTLINE_LINE, selected && "bg-surface-selected hover:bg-surface-selected", depth > 0 && "@max-[760px]/tree:shadow-[inset_2px_0_0_var(--color-border)]")}
    >
      <div className="col-start-1 row-start-1 flex min-w-0 items-center gap-2 py-[7px] @max-[760px]/tree:items-start @max-[760px]/tree:pt-[9px] @max-[760px]/tree:pb-0 @max-[760px]/tree:pl-[calc(var(--d)*16px)] @min-[760px]/tree:col-auto @min-[760px]/tree:row-auto">
        {Array.from({ length: depth }, (_, index) => (
          <span key={index} aria-hidden className="relative -my-[7px] w-[18px] shrink-0 self-stretch before:absolute before:-top-px before:-bottom-px before:left-2 before:w-px before:bg-border @max-[760px]/tree:hidden" />
        ))}
        <span aria-hidden className="size-[18px] shrink-0" />
        <TrackGlyph state={feature.state} plain className="@max-[760px]/tree:mt-[7px]" />
        <span className="shrink-0 font-mono text-caption whitespace-nowrap text-text-tertiary tabular-nums @max-[760px]/tree:mt-[2px]">{feature.identifier}</span>
        <span
          className={cn(
            "min-w-0 truncate text-body hover:underline @max-[760px]/tree:line-clamp-2 @max-[760px]/tree:whitespace-normal @max-[760px]/tree:text-reading",
            depth === 0 && "font-medium",
            shipped ? "text-text-secondary" : "text-foreground",
          )}
          title={feature.title}
        >
          {feature.title}
        </span>
        {feature.voided ? <VoidedBadge voided={feature.voided} className="@max-[760px]/tree:mt-[2px]" /> : null}
        <span className="shrink-0 rounded border border-dashed border-border-strong px-1.5 text-caption leading-4 whitespace-nowrap text-text-secondary @max-[760px]/tree:mt-[2px]" data-plan-no-plan="">
          No plan
        </span>
      </div>
      <div className="col-span-full row-start-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pt-0.5 pb-[9px] pl-[calc(var(--d)*16px+48px)] text-label text-text-secondary @min-[760px]/tree:contents">
        <div className="flex min-w-0 items-center gap-2" data-plan-feature-standing="">
          <Standing feature={feature} />
        </div>
        <div className="min-w-0 @min-[760px]/tree:truncate">
          {shipped || feature.leaves === 0 ? null : (
            <>
              {/* Under 1040px the Progress column has no room for the count beside the bar: it leads here. */}
              <span className="@min-[1040px]/tree:hidden">
                {feature.doneLeaves} of {feature.leaves} done ·{" "}
              </span>
              {feature.leaves - feature.doneLeaves} open
            </>
          )}
        </div>
      </div>
      <div className="hidden truncate text-right text-label text-text-tertiary tabular-nums @min-[1040px]/tree:block">{window}</div>
      <div className="col-start-2 row-start-1 @min-[760px]/tree:col-auto @min-[760px]/tree:row-auto" />
    </div>
  );
}

/**
 * Where a plain epic stands: shipped and when, not started yet (its open count is beside), the
 * server's percent with how many of its tasks are done, or its state alone while it has none.
 */
function Standing({ feature }: { feature: PlainEpicFeatureData }) {
  if (feature.state === "shipped") {
    return <span className="truncate">{feature.actual.end ? `Shipped ${day(feature.actual.end)}` : "Shipped"}</span>;
  }
  if (feature.state === "not_started") {
    return <span className="truncate" data-plan-feature-not-started="">{feature.leaves === 0 ? "Not started · no tasks yet" : "Not started"}</span>;
  }
  if (feature.leaves === 0) return <span className="truncate">{STATE_WORDS[feature.state] ?? feature.state} · no tasks yet</span>;
  return (
    <>
      <SegmentedBar
        units={{ done: feature.doneLeaves, open: feature.leaves - feature.doneLeaves, planned: 0 }}
        percent={feature.percent}
        complete={false}
        className="mt-0 w-[110px] flex-none [&>div]:w-16 [&>div]:flex-none [&>span]:text-label [&>span]:text-text-secondary @max-[760px]/tree:flex-row-reverse"
      />
      <span className="hidden shrink-0 whitespace-nowrap tabular-nums @min-[1040px]/tree:inline">
        {feature.doneLeaves} of {feature.leaves}
      </span>
    </>
  );
}

/**
 * A section's shipped features, out of the way: "3 shipped · show". Open, the line stays to fold
 * them away again. Nothing is drawn when the section has none.
 */
function ShippedShelf({ count, open, onToggle, section }: { count: number; open: boolean; onToggle: () => void; section: string }) {
  if (count === 0) return null;
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      aria-expanded={open}
      data-plan-shipped-shelf={section}
      onClick={onToggle}
      // Drawn 36px; under a finger its tap reaches 44px through an invisible area above and below.
      className="focus-ring-inset relative flex min-h-9 w-full items-center gap-2 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-1 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-[''] border-b border-border/60 py-1.5 pr-4 pl-[42px] text-left text-label text-text-secondary hover:bg-surface-hover @max-[760px]/plan:px-3"
    >
      <Icon aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
      {count} shipped · {open ? "hide" : "show"}
    </button>
  );
}
