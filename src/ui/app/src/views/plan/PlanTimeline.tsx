/**
 * The Timeline lens: ideas as rows grouped by horizon, on a month axis.
 *
 * Each row shows the PLANNED window, which the person edits by dragging the bar (move) or its
 * ends (resize) with a mouse or a pen, or with the arrow keys, and, once work is linked, the
 * ACTUAL window derived from it, with a label after the bar saying where it ends. Links between
 * ideas show on demand: for the row hovered, focused or selected, or all of them with "Show all
 * links"; a row that starts before something it waits on ends carries a red notch at all times.
 *
 * The layout follows the Plan container's width. From 760px a name column is pinned on the left
 * and the range sits in the axis corner; under it each row is a label line pinned over its own
 * lane, so the chart takes the full width, and a finger pans it. The chart scrolls inside its
 * own frame (`data-plan-timeline-frame`), the one scroller plan memory restores.
 */
import { ChevronDown, ChevronRight } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { viewIcon } from "@/components/nav/nav-model";
import { EmptyState } from "@/components/plain/States";
import { Button } from "@/components/ui/button";
import type { HorizonData, IdeaData, PlainEpicFeatureData, PlanData } from "@/lib/plan-types";
import { useIsDesk } from "@/lib/use-media";
import { cn } from "@/lib/utils";
import { VoidedBadge } from "@/components/voided/VoidedBadge";
import { offers } from "@/detail/plain-actions";
import { STATE_WORDS } from "@/detail/plan-record";
import { ShippedMark } from "@/detail/ShippedMark";
import type { BoardProps } from "./plan-board";
import { countWord } from "./plan-counts";
import { dayIndex, dayLabel, dayOf, dependencyEdges, dragWindow, horizonDone, monthsIn, timelineRange, type DependencyEdge, type TimelineGroup, type TimelineRow } from "./plan-model";
import { Flag, PLAN_WIDTH, SegmentedBar, StateGlyph, useElementWidth } from "./plan-parts";
import { treeHeader } from "./plan-tree";
import { visibleRange } from "./plan-window";
import { BAR_MIDDLE, EndWords, RangeControl, RowBars, TimelineBarTooltip, TimelineKey, type BarHandlers, type BarTipTarget, type Layout } from "./TimelineBars";
import { datesBody, elbowPath, endLabel, monthLabel, notched, nudge, pxPerDay, spanOf, startsDrag, startsEarly, timelineRows, todayScroll, windowOf, type Range } from "./timeline-model";

const AXIS = 34;
/** A wide row; a stacked row is a 24px label line over a 26px lane. */
const ROW = { wide: 34, stacked: 50 } as const;
const LABEL_LINE = 24;
const DEFAULT_UNDATED_HEIGHT = 38;
const TIMELINE_VIRTUAL_THRESHOLD = 60;
const TIMELINE_OVERSCAN_PX = 400;

interface Drag {
  id: string;
  mode: "move" | "start" | "end";
  x0: number;
  window: { start: number; end: number };
  moved: boolean;
}

type TimelineItem =
  | { kind: "group"; key: string; group: TimelineGroup; top: number; height: number }
  | { kind: "idea"; key: string; groupKey: string; row: TimelineRow; top: number; height: number }
  | { kind: "epic"; key: string; groupKey: string; feature: PlainEpicFeatureData; top: number; height: number }
  | { kind: "undated"; key: string; group: TimelineGroup; top: number; height: number };

const EMPTY_EPICS: PlainEpicFeatureData[] = [];

/** Measure an element's width and height together in a single ResizeObserver. */
function useElementBox<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [box, setBox] = useState<{ width: number | null; height: number | null }>({ width: null, height: null });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      setBox((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width: box.width, height: box.height };
}

/**
 * What the Timeline draws: an archived horizon has left for History, and with it what it carries,
 * so neither its line nor its days widen the range. Features (`roadmap`) also leaves out finished
 * horizons and what shipped with no horizon, both History's as well.
 */
export function timelineScope(plan: PlanData, roadmap: boolean): PlanData {
  const gone = new Set(plan.horizons.filter((horizon) => horizon.effectivelyArchived || (roadmap && horizonDone(horizon))).map((horizon) => horizon.id));
  const shippedAlone = (state: string, horizonId: string | null) => roadmap && state === "shipped" && horizonId === null;
  if (gone.size === 0 && !roadmap) return plan;
  return {
    ...plan,
    horizons: plan.horizons.filter((horizon) => !gone.has(horizon.id)),
    ideas: plan.ideas.filter((idea) => !(idea.carriedBy !== null && gone.has(idea.carriedBy)) && !shippedAlone(idea.state, idea.carriedBy)),
    ...(plan.features ? { features: plan.features.filter((feature) => !(feature.horizonId !== null && gone.has(feature.horizonId)) && !shippedAlone(feature.state, feature.horizonId)) } : {}),
  };
}

/** The lens, sized by its own container: measured, or before that the shell's guess. */
export function PlanTimeline(props: BoardProps) {
  const desk = useIsDesk();
  const { ref, width } = useElementWidth<HTMLDivElement>();
  return (
    <div ref={ref} className="flex h-full min-h-0 flex-col" data-plan-timeline>
      <Timeline {...props} width={width ?? (desk ? 1280 : 375)} />
    </div>
  );
}

/** The lens at a container width: the wide layout from 760px, the stacked one under it. */
export function Timeline({ plan: whole, write, onOpen, selected, filtering = false, width, roadmap = false, onOpenFeature }: BoardProps & { width: number }) {
  const plan = useMemo(() => timelineScope(whole, roadmap), [whole, roadmap]);
  const layout: Layout = width < PLAN_WIDTH.compact ? "stacked" : "wide";
  const stacked = layout === "stacked";
  const nameWidth = stacked ? 0 : width < PLAN_WIDTH.medium ? 220 : 300;
  const { ref: frame, width: frameWidth, height: frameHeight } = useElementBox<HTMLDivElement>();
  // The frame's own width less its scrollbar, once laid out.
  const visible = frameWidth ?? width;
  const view = Math.max(1, visible - nameWidth);

  const [chosen, setRange] = useState<Range | null>(null);
  const range = chosen ?? (stacked ? "3m" : "all");
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const [showAll, setShowAll] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [keyOpen, setKeyOpen] = useState(false);
  const [preview, setPreview] = useState<{ id: string; start: number; end: number } | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [undatedHeights, setUndatedHeights] = useState<Map<string, number>>(() => new Map());
  const drag = useRef<Drag | null>(null);
  // A drag ends in a click on the bar; that click must not also open the idea.
  const dragged = useRef(false);
  const tipController = useRef<((target: BarTipTarget | null) => void) | null>(null);
  const onTip = useCallback((target: BarTipTarget | null) => {
    tipController.current?.(target);
  }, []);

  // Features' plain epics that ran: their real days are on the axis too, never clamped onto its edge.
  const { epicDays, epicsByGroup } = useMemo(() => {
    if (!roadmap) return { epicDays: [] as string[], epicsByGroup: new Map<string, PlainEpicFeatureData[]>() };
    const daysOut: string[] = [];
    const byGroup = new Map<string, PlainEpicFeatureData[]>();
    for (const feature of plan.features ?? []) {
      if (feature.state === "dropped") continue;
      if (feature.actual.start !== null) {
        daysOut.push(feature.actual.start);
        const key = feature.horizonId ?? "";
        let list = byGroup.get(key);
        if (!list) {
          list = [];
          byGroup.set(key, list);
        }
        list.push(feature);
      }
      if (feature.actual.end !== null) daysOut.push(feature.actual.end);
    }
    return { epicDays: daysOut, epicsByGroup: byGroup };
  }, [plan, roadmap]);

  const span = useMemo(() => timelineRange(plan, epicDays), [plan, epicDays]);
  const days = span.to - span.from;
  const px = pxPerDay(range, view, days);
  const chartWidth = Math.ceil(days * px);
  const x = useCallback((day: number) => (day - span.from) * px, [span.from, px]);
  const today = dayIndex(plan.today);

  // Features (unified workflow): finished and archived horizons are out already (`timelineScope`),
  // the rest is "Not scheduled", and a section holding only plain epics that ran is drawn too.
  const groups = useMemo(() => {
    const all = timelineRows(plan, folded, filtering);
    if (!roadmap) return all;
    const of = new Map(all.map((group) => [group.key, group]));
    const order: TimelineGroup[] = [
      ...plan.horizons.map((horizon) => of.get(horizon.id) ?? { key: horizon.id, title: horizon.name, date: horizon.date, horizon, rows: [], undated: [] }),
      of.get("") ?? { key: "", title: "Not scheduled", date: null, horizon: null, rows: [], undated: [] },
    ];
    return order.filter((group) => of.has(group.key) || (epicsByGroup.get(group.key)?.length ?? 0) > 0).map((group) => (group.horizon ? group : { ...group, title: "Not scheduled" }));
  }, [plan, folded, filtering, roadmap, epicsByGroup]);

  const months = useMemo(() => monthsIn(span), [span]);
  const shown = useMemo(() => {
    const set = new Set<string>();
    for (const group of groups) for (const row of group.rows) set.add(row.idea.id);
    return set;
  }, [groups]);
  const edges = useMemo(() => dependencyEdges(plan, shown), [plan, shown]);
  const edgesByNode = useMemo(() => {
    const map = new Map<string, DependencyEdge[]>();
    for (const edge of edges) {
      let fromList = map.get(edge.from);
      if (!fromList) {
        fromList = [];
        map.set(edge.from, fromList);
      }
      fromList.push(edge);
      let toList = map.get(edge.to);
      if (!toList) {
        toList = [];
        map.set(edge.to, toList);
      }
      toList.push(edge);
    }
    return map;
  }, [edges]);
  const ideaById = useMemo(() => new Map(plan.ideas.map((idea) => [idea.id, idea])), [plan]);
  const notches = useMemo(() => notched(edges, ideaById), [edges, ideaById]);
  // On a phone the selected idea is the only focus; the desk adds the row hovered and the bar focused.
  const focus = stacked ? selected : (hovered ?? focused ?? selected);
  const links = useMemo<{ drawn: DependencyEdge[]; related: ReadonlySet<string> | null }>(() => {
    if (showAll && !stacked) return { drawn: edges, related: null };
    if (focus === null) return { drawn: [], related: null };
    const drawn = edgesByNode.get(focus) ?? [];
    if (drawn.length === 0) return { drawn: [], related: null };
    const related = new Set<string>([focus]);
    for (const edge of drawn) {
      related.add(edge.from);
      related.add(edge.to);
    }
    return { drawn, related };
  }, [edges, edgesByNode, focus, showAll, stacked]);

  // Deterministic vertical layout: exact row positions without DOM `offsetTop` layout thrashing.
  const { items, offsets, totalHeight, rowTops } = useMemo(() => {
    const list: TimelineItem[] = [];
    const offs: number[] = [];
    const tops = new Map<string, number>();
    const rowH = ROW[layout];
    let y = 0;
    for (const group of groups) {
      list.push({ kind: "group", key: `g:${group.key}`, group, top: y, height: ROW.wide });
      offs.push(y);
      y += ROW.wide;
      for (const row of group.rows) {
        list.push({ kind: "idea", key: `i:${row.idea.id}`, groupKey: group.key, row, top: y, height: rowH });
        offs.push(y);
        tops.set(row.idea.id, AXIS + y);
        y += rowH;
      }
      const epics = epicsByGroup.get(group.key) ?? EMPTY_EPICS;
      for (const feature of epics) {
        list.push({ kind: "epic", key: `e:${feature.id}`, groupKey: group.key, feature, top: y, height: rowH });
        offs.push(y);
        y += rowH;
      }
      if (group.undated.length > 0) {
        const h = undatedHeights.get(group.key) ?? DEFAULT_UNDATED_HEIGHT;
        list.push({ kind: "undated", key: `u:${group.key}`, group, top: y, height: h });
        offs.push(y);
        y += h;
      }
    }
    return { items: list, offsets: offs, totalHeight: y, rowTops: tops };
  }, [groups, epicsByGroup, layout, undatedHeights]);

  // Passive rAF scroll listener when virtualizing large timelines.
  const canWindow = typeof window !== "undefined" && items.length > TIMELINE_VIRTUAL_THRESHOLD;
  const virtualized = canWindow && (frameHeight === null || frameHeight > 0);
  useEffect(() => {
    const el = frame.current;
    if (!el || !virtualized) return;
    let raf: number | null = null;
    const onScroll = () => {
      if (raf !== null) return;
      raf = requestAnimationFrame(() => {
        raf = null;
        setScrollTop(el.scrollTop);
      });
    };
    setScrollTop(el.scrollTop);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (raf !== null) cancelAnimationFrame(raf);
    };
  }, [frame, virtualized]);

  const win = useMemo(() => {
    if (!virtualized) return null;
    if (frameHeight === null) return { start: 0, end: 0 };
    const bodyTop = Math.max(0, scrollTop - AXIS);
    return visibleRange(offsets, totalHeight, bodyTop, bodyTop + frameHeight, TIMELINE_OVERSCAN_PX);
  }, [virtualized, frameHeight, scrollTop, offsets, totalHeight]);

  // Bring today a third of the way in once per range, after the frame is measured and before
  // plan memory restores a saved position. All starts at the beginning.
  const centred = useRef<Range | null>(null);
  useEffect(() => {
    const element = frame.current;
    if (!element || frameWidth === null || centred.current === range) return;
    centred.current = range;
    element.scrollLeft = range === "all" ? 0 : todayScroll(x(today), view);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, frameWidth]);
  const toToday = () => {
    if (frame.current) frame.current.scrollLeft = todayScroll(x(today), view);
  };

  // Ref-backed latest values so row/bar callbacks stay referentially stable across hovers and renders.
  const latestRef = useRef({ px, write, onOpen, onOpenFeature, stacked, showAll, edgesByNode, today, todayStr: plan.today });
  latestRef.current = { px, write, onOpen, onOpenFeature, stacked, showAll, edgesByNode, today, todayStr: plan.today };

  const barHandlers = useMemo<BarHandlers>(
    () => ({
      onPointerDown: (idea, event, mode) => {
        dragged.current = false;
        // A finger pans the chart; a mouse or a pen moves the dates where the idea offers them.
        if (!startsDrag(idea, event.pointerType)) return;
        const planned = windowOf(idea);
        if (!planned) return;
        event.preventDefault();
        event.stopPropagation();
        (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
        drag.current = { id: idea.id, mode, x0: event.clientX, window: planned, moved: false };
      },
      onPointerMove: (event) => {
        const current = drag.current;
        if (!current) return;
        const delta = Math.round((event.clientX - current.x0) / latestRef.current.px);
        if (delta !== 0) current.moved = true;
        setPreview({ id: current.id, ...dragWindow(current.window, current.mode, delta) });
      },
      onPointerUp: (idea, event) => {
        const current = drag.current;
        drag.current = null;
        if (!current) return;
        dragged.current = current.moved;
        const next = dragWindow(current.window, current.mode, Math.round((event.clientX - current.x0) / latestRef.current.px));
        if (!current.moved || (next.start === current.window.start && next.end === current.window.end)) {
          setPreview(null);
          return;
        }
        void latestRef.current.write("update", { ref: current.id, ...datesBody(idea, next) }).finally(() => setPreview(null));
      },
      onPointerCancel: () => {
        drag.current = null;
        setPreview(null);
      },
      onClick: (idea) => {
        if (dragged.current) {
          dragged.current = false;
          return;
        }
        latestRef.current.onOpen(idea.id);
      },
      onKeyDown: (idea, event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          latestRef.current.onOpen(idea.id);
          return;
        }
        const body = nudge(idea, event.key, event.shiftKey);
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") event.preventDefault();
        if (body) void latestRef.current.write("update", { ref: idea.id, ...body });
      },
      onFocus: (idea) => {
        const { stacked: isStacked, showAll: isAll, edgesByNode: edgeMap } = latestRef.current;
        if (isStacked || isAll || !edgeMap.has(idea.id)) {
          setFocused((current) => (current === null ? null : null));
          return;
        }
        setFocused(idea.id);
      },
      onBlur: (idea) => setFocused((current) => (current === idea.id ? null : current)),
    }),
    [],
  );

  const onRowEnter = useCallback((id: string) => {
    const { stacked: isStacked, showAll: isAll, edgesByNode: edgeMap } = latestRef.current;
    if (isStacked || isAll) return;
    if (!edgeMap.has(id)) {
      // Hovering a row without dependency edges never changes arrows or dimming: skip re-render.
      setHovered((current) => (current === null ? null : null));
      return;
    }
    setHovered(id);
  }, []);

  const onRowLeave = useCallback((id: string) => {
    setHovered((current) => (current === id ? null : current));
  }, []);

  const toggleFold = useCallback((id: string) => {
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const openIdea = useCallback((id: string) => latestRef.current.onOpen(id), []);
  const openEpic = useCallback((feature: PlainEpicFeatureData) => latestRef.current.onOpenFeature?.(feature), []);
  const addDates = useCallback((idea: IdeaData) => {
    const { write: w, todayStr, today: t } = latestRef.current;
    void w("update", { ref: idea.id, plannedStart: todayStr, plannedTarget: dayOf(t + 28) });
  }, []);
  const measureUndated = useCallback((groupKey: string, el: HTMLDivElement | null) => {
    if (!el) return;
    const h = el.offsetHeight;
    if (h <= 0) return;
    setUndatedHeights((prev) => {
      if (prev.get(groupKey) === h) return prev;
      const next = new Map(prev);
      next.set(groupKey, h);
      return next;
    });
  }, []);

  const canvasWidth = nameWidth + chartWidth;
  const datedHorizons = useMemo(() => plan.horizons.filter((horizon) => horizon.date), [plan.horizons]);

  // No row and no undated line: the empty state instead of an empty grid and its key.
  if (groups.length === 0) {
    return (
      <div className="empty-host min-h-0 flex-1 overflow-y-auto">
        <EmptyState icon={viewIcon("plan")} title="Nothing on the timeline yet" data-plan-timeline-empty="">
          {roadmap ? "Features appear here once they have a milestone or dates." : "Ideas appear here once they have a horizon or dates."}
        </EmptyState>
      </div>
    );
  }

  const renderIdeaRow = (row: TimelineRow) => {
    const idea = row.idea;
    const planned = preview?.id === idea.id ? { start: preview.start, end: preview.end } : null;
    const dim = links.related !== null && !links.related.has(idea.id);
    return (
      <TimelineIdeaRow
        key={idea.id}
        row={row}
        previewPlanned={planned}
        dim={dim}
        chosenRow={selected === idea.id}
        isFolded={folded.has(idea.id)}
        filtering={filtering}
        roadmap={roadmap}
        layout={layout}
        stacked={stacked}
        canvasWidth={canvasWidth}
        visible={visible}
        nameWidth={nameWidth}
        chartWidth={chartWidth}
        spanFrom={span.from}
        px={px}
        today={today}
        notch={notches.has(idea.id)}
        handlers={barHandlers}
        onTip={onTip}
        onEnter={onRowEnter}
        onLeave={onRowLeave}
        onFold={toggleFold}
        onOpen={openIdea}
      />
    );
  };

  const renderEpicRow = (feature: PlainEpicFeatureData) => (
    <TimelineEpicRow
      key={feature.id}
      feature={feature}
      stacked={stacked}
      layout={layout}
      canvasWidth={canvasWidth}
      visible={visible}
      nameWidth={nameWidth}
      chartWidth={chartWidth}
      spanFrom={span.from}
      spanTo={span.to}
      px={px}
      today={today}
      onOpenFeature={openEpic}
    />
  );

  const renderUndatedRow = (group: TimelineGroup) => (
    <div
      key={`u:${group.key}`}
      ref={(el) => measureUndated(group.key, el)}
      className="relative z-[2] border-b"
      style={{ width: canvasWidth }}
      data-plan-undated={group.key || "none"}
    >
      <div className={cn("sticky left-0 flex flex-wrap items-center gap-1.5 py-[7px] text-label text-text-tertiary", stacked ? "px-3" : "px-4")} style={{ width: visible }}>
        <span>{countWord(group.undated.length, roadmap ? "feature" : "idea")} without dates:</span>
        {group.undated.map((idea) =>
          offers(idea, "plan_dates") ? (
            <button key={idea.id} type="button" className={UNDATED} onClick={() => addDates(idea)} title={`${idea.title}: add dates`} data-plan-add-dates={idea.id}>
              <span className="truncate">{idea.title}</span>
              <span className="shrink-0 text-text-tertiary">· add dates</span>
            </button>
          ) : (
            <button key={idea.id} type="button" className={UNDATED} onClick={() => openIdea(idea.id)} title={idea.title} data-plan-undated-idea={idea.id}>
              <span className="truncate">{idea.title}</span>
            </button>
          ),
        )}
      </div>
    </div>
  );

  const topSpacer = win && win.start > 0 ? offsets[win.start]! : 0;
  const bottomSpacer = win ? Math.max(0, totalHeight - (win.end < offsets.length ? offsets[win.end]! : totalHeight)) : 0;

  return (
    <>
      <div ref={frame} className="relative min-h-0 flex-1 overflow-auto overscroll-x-contain" data-plan-timeline-frame data-plan-timeline-stacked={stacked ? "" : undefined}>
        <div className="relative" style={{ width: canvasWidth, minHeight: AXIS + totalHeight }}>
          <div className="sticky top-0 z-[6] flex border-b bg-card" style={{ height: AXIS }}>
            {stacked ? null : (
              <div className="sticky left-0 z-[7] flex shrink-0 items-center border-r bg-card px-2.5" style={{ width: nameWidth }}>
                <RangeControl range={range} onRange={setRange} />
              </div>
            )}
            <div className="relative shrink-0 overflow-hidden" style={{ width: chartWidth }}>
              {months.map((month, index) => {
                const next = months[index + 1]?.day ?? span.to;
                const label = monthLabel(month.day, (next - month.day) * px, index === 0);
                return (
                  <div key={month.day} className="absolute inset-y-0 whitespace-nowrap border-l pl-1.5 text-caption leading-[34px] text-text-tertiary" style={{ left: x(month.day) }}>
                    {label.year ? <b className="font-semibold text-foreground">{label.text}</b> : label.text}
                  </div>
                );
              })}
              {datedHorizons.map((horizon) => (
                <span key={horizon.id} className="absolute top-[9px] z-[5] -translate-x-1/2 whitespace-nowrap rounded-[3px] bg-foreground px-1.5 text-[10px] font-semibold leading-4 text-background" style={{ left: x(dayIndex(horizon.date!) + 1) }} data-plan-horizon-tag={horizon.identifier}>
                  <span aria-hidden>◆ </span>
                  {horizon.name} · {dayLabel(horizon.date, false)}
                </span>
              ))}
              <span className="absolute top-[9px] z-[6] -translate-x-1/2 whitespace-nowrap rounded-[3px] bg-destructive px-1.5 text-[10px] font-semibold leading-4 text-white" style={{ left: x(today) + px / 2 }}>
                Today
              </span>
            </div>
          </div>
          {/* Month lines, today and every dated horizon, through the whole chart and under the rows. */}
          <div className="pointer-events-none absolute inset-y-0 z-[1]" style={{ left: nameWidth, width: chartWidth }} aria-hidden>
            {months.map((month) => (
              <div key={month.day} className="absolute bottom-0 border-l border-border/55" style={{ left: x(month.day), top: AXIS }} />
            ))}
            {datedHorizons.map((horizon) => (
              <div key={horizon.id} className="absolute bottom-0 border-l-[1.5px] border-dashed border-foreground opacity-55" style={{ left: x(dayIndex(horizon.date!) + 1), top: AXIS }} data-plan-horizon-line={horizon.identifier} />
            ))}
            <div className="absolute inset-y-0 z-[4] border-l-[1.5px] border-destructive" style={{ left: x(today) + px / 2 }} data-plan-today />
          </div>
          {win ? (
            <>
              {topSpacer > 0 ? <div aria-hidden="true" style={{ height: topSpacer }} /> : null}
              {items.slice(win.start, win.end).map((item) => {
                if (item.kind === "group") return <GroupRow key={item.key} group={item.group} width={canvasWidth} visible={visible} features={roadmap} marker />;
                if (item.kind === "idea") return renderIdeaRow(item.row);
                if (item.kind === "epic") return renderEpicRow(item.feature);
                return renderUndatedRow(item.group);
              })}
              {bottomSpacer > 0 ? <div aria-hidden="true" style={{ height: bottomSpacer }} /> : null}
            </>
          ) : (
            groups.map((group) => (
              <div key={group.key} data-plan-timeline-group={group.key || "none"}>
                <GroupRow group={group} width={canvasWidth} visible={visible} features={roadmap} />
                {group.rows.map(renderIdeaRow)}
                {(epicsByGroup.get(group.key) ?? EMPTY_EPICS).map(renderEpicRow)}
                {group.undated.length > 0 ? renderUndatedRow(group) : null}
              </div>
            ))
          )}
          <DependencyArrows edges={links.drawn} ideas={ideaById} rowTops={rowTops} barY={(stacked ? LABEL_LINE - 2 : 0) + BAR_MIDDLE(layout)} x={x} left={nameWidth} width={chartWidth} />
        </div>
      </div>
      <TimelineBarTooltip controllerRef={tipController} ideaById={ideaById} />
      {stacked ? (
        <>
          {keyOpen ? <TimelineKey className="gap-x-2.5 border-t px-3 py-[7px]" /> : null}
          <div className="flex flex-none items-center gap-2 border-t px-3 py-1.5" data-plan-timeline-controls>
            <RangeControl range={range} onRange={setRange} large />
            <Button variant="ghost" className="h-[34px] px-3 text-body" onClick={toToday} data-plan-to-today>
              Today
            </Button>
            <Button variant="ghost" className="ml-auto h-[34px] px-3 text-body" aria-pressed={keyOpen} aria-expanded={keyOpen} onClick={() => setKeyOpen(!keyOpen)} data-plan-key-toggle>
              Key
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-none items-center gap-2 border-t px-4 py-1.5" data-plan-timeline-controls>
          <TimelineKey className="min-w-0 flex-1" />
          <Button variant="ghost" size="sm" onClick={toToday} data-plan-to-today>
            Today
          </Button>
          <Button variant={showAll ? "secondary" : "ghost"} size="sm" aria-pressed={showAll} onClick={() => setShowAll(!showAll)} title="Otherwise links show for the row you hover or select" data-plan-show-links>
            Show all links
          </Button>
        </div>
      )}
    </>
  );
}

const UNDATED = "focus-ring inline-flex h-6 max-w-[260px] items-center gap-1 rounded-md border border-dashed border-border-strong bg-card px-2 text-text-secondary hover:bg-surface-hover";

const TimelineIdeaRow = memo(function TimelineIdeaRow({
  row,
  previewPlanned,
  dim,
  chosenRow,
  isFolded,
  filtering,
  roadmap,
  layout,
  stacked,
  canvasWidth,
  visible,
  nameWidth,
  chartWidth,
  spanFrom,
  px,
  today,
  notch,
  handlers,
  onTip,
  onEnter,
  onLeave,
  onFold,
  onOpen,
}: {
  row: TimelineRow;
  previewPlanned: { start: number; end: number } | null;
  dim: boolean;
  chosenRow: boolean;
  isFolded: boolean;
  filtering: boolean;
  roadmap: boolean;
  layout: Layout;
  stacked: boolean;
  canvasWidth: number;
  visible: number;
  nameWidth: number;
  chartWidth: number;
  spanFrom: number;
  px: number;
  today: number;
  notch: boolean;
  handlers: BarHandlers;
  onTip: (target: BarTipTarget | null) => void;
  onEnter: (id: string) => void;
  onLeave: (id: string) => void;
  onFold: (id: string) => void;
  onOpen: (id: string) => void;
}) {
  const idea = row.idea;
  const planned = previewPlanned ?? windowOf(idea);
  return (
    <div
      className={cn("group/row relative z-[2] border-b border-border/55", stacked ? "block" : "flex", chosenRow ? "bg-surface-selected" : "hover:bg-surface-hover")}
      style={{ width: canvasWidth, height: ROW[layout] }}
      data-plan-timeline-row={idea.id}
      data-plan-dim={dim ? "" : undefined}
      data-plan-selected={chosenRow ? "" : undefined}
      onPointerEnter={(event) => event.pointerType === "mouse" && onEnter(idea.id)}
      onPointerLeave={() => onLeave(idea.id)}
    >
      <div
        className={cn(
          "sticky left-0 z-[3] flex items-center bg-card",
          // Opaque over the bars that scroll under it, with the row's own hover or selection on top.
          chosenRow ? "bg-[image:linear-gradient(var(--surface-selected),var(--surface-selected))]" : "group-hover/row:bg-[image:linear-gradient(var(--surface-hover),var(--surface-hover))]",
          stacked ? "gap-2 pt-1 pr-3" : "shrink-0 gap-2 border-r pr-3",
          dim && "[&>*]:opacity-28",
        )}
        style={stacked ? { width: visible, height: LABEL_LINE, paddingLeft: 12 + row.depth * 12 } : { width: nameWidth, paddingLeft: 16 + row.depth * 16 }}
        data-plan-timeline-label={idea.id}
      >
        <NameLine
          features={roadmap}
          idea={idea}
          fold={row.folds && !filtering ? { open: !isFolded, toggle: () => onFold(idea.id) } : null}
          onOpen={() => onOpen(idea.id)}
          end={stacked ? <EndWords label={endLabel(idea, today)} className="ml-auto" /> : null}
        />
      </div>
      <div className={cn("relative shrink-0", stacked ? "-mt-0.5" : "h-full", dim && "[&>*]:opacity-28")} style={{ width: chartWidth, height: stacked ? ROW.stacked - LABEL_LINE : undefined }}>
        <RowBars idea={idea} planned={planned} layout={layout} spanFrom={spanFrom} px={px} today={today} notch={notch} movable={offers(idea, "plan_dates")} handlers={handlers} onTip={onTip} />
      </div>
    </div>
  );
});

const TimelineEpicRow = memo(function TimelineEpicRow({
  feature,
  stacked,
  layout,
  canvasWidth,
  visible,
  nameWidth,
  chartWidth,
  spanFrom,
  spanTo,
  px,
  today,
  onOpenFeature,
}: {
  feature: PlainEpicFeatureData;
  stacked: boolean;
  layout: Layout;
  canvasWidth: number;
  visible: number;
  nameWidth: number;
  chartWidth: number;
  spanFrom: number;
  spanTo: number;
  px: number;
  today: number;
  onOpenFeature: (feature: PlainEpicFeatureData) => void;
}) {
  const start = Math.max(spanFrom, dayIndex(feature.actual.start!.slice(0, 10)));
  const end = Math.min(spanTo, feature.actual.end ? dayIndex(feature.actual.end.slice(0, 10)) : today);
  const shipped = feature.state === "shipped";
  const x = (day: number) => (day - spanFrom) * px;
  return (
    <div className={cn("group/row relative z-[2] border-b border-border/55 hover:bg-surface-hover", stacked ? "block" : "flex")} style={{ width: canvasWidth, height: ROW[layout] }} data-plan-timeline-epic={feature.identifier}>
      <div className={cn("sticky left-0 z-[3] flex items-center bg-card group-hover/row:bg-[image:linear-gradient(var(--surface-hover),var(--surface-hover))]", stacked ? "gap-2 pt-1 pr-3" : "shrink-0 gap-2 border-r pr-3")} style={stacked ? { width: visible, height: LABEL_LINE, paddingLeft: 12 } : { width: nameWidth, paddingLeft: 16 }}>
        <StateGlyph state={feature.state} percent={feature.leaves > 0 ? feature.percent : null} tone={feature.underway ? "live" : "quiet"} />
        <button type="button" className="focus-ring flex min-h-0 min-w-0 flex-1 items-center gap-2 rounded-sm text-left text-body hover:underline" onClick={() => onOpenFeature(feature)} title={`${feature.title} (read only: its dates are its work's)`} data-plan-timeline-epic-name={feature.identifier}>
          <span className="truncate">{feature.title}</span>
          <span className="shrink-0 font-mono text-caption text-text-tertiary">{feature.identifier}</span>
        </button>
      </div>
      <div className={cn("relative shrink-0", stacked ? "-mt-0.5" : "h-full")} style={{ width: chartWidth, height: stacked ? ROW.stacked - LABEL_LINE : undefined }}>
        <span
          aria-hidden
          className={cn("absolute top-1/2 h-2 -translate-y-1/2 rounded-full", shipped ? "bg-[color:var(--status-task-done)]" : "bg-[color:var(--status-task-in_progress)]/70")}
          style={{ left: x(start), width: Math.max(px, x(end + 1) - x(start)) }}
          data-plan-timeline-epic-bar=""
        />
      </div>
    </div>
  );
});

/** A row's name: its fold, state, title and one flag, and on a stacked row the end label at the right. */
function NameLine({ idea, fold, onOpen, end, features = false }: { idea: IdeaData; fold: { open: boolean; toggle: () => void } | null; onOpen: () => void; end: ReactNode; /** Features: a start that has passed says so ("Start overdue"). */ features?: boolean }) {
  const flag = idea.late && idea.state !== "shipped" ? <Flag tone="late" /> : idea.notStarted ? <Flag tone="notStarted">{features ? "Start overdue" : undefined}</Flag> : null;
  return (
    <>
      {fold ? (
        <button
          type="button"
          className="focus-ring -ml-1 flex size-5 shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-surface-hover"
          aria-label={fold.open ? `Hide ${idea.title}'s sub-ideas` : `Show ${idea.title}'s sub-ideas`}
          aria-expanded={fold.open}
          onClick={fold.toggle}
        >
          {fold.open ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}
        </button>
      ) : null}
      <StateGlyph state={idea.state} percent={idea.percent} tone={features ? (idea.underway ? "live" : "quiet") : undefined} />
      <button type="button" className="focus-ring relative min-w-0 flex-1 truncate rounded-sm text-left text-body hover:underline" onClick={onOpen} title={idea.title} data-plan-timeline-name={idea.id}>
        {idea.title}
        <span className="sr-only">, {(STATE_WORDS[idea.state] ?? idea.state).toLowerCase()}</span>
      </button>
      {idea.voided ? <VoidedBadge voided={idea.voided} /> : null}
      {flag}
      {end}
    </>
  );
}

/** A horizon's group row: its name, date, bar, the server's percent and its flags; "No horizon" for the rest. */
const GroupRow = memo(function GroupRow({ group, width, visible, features = false, marker = false }: { group: TimelineGroup; width: number; visible: number; features?: boolean; marker?: boolean }) {
  const horizon = group.horizon;
  return (
    <div className="relative z-[2] flex border-b bg-surface-sunken" style={{ width, height: ROW.wide }} data-plan-timeline-group={marker ? (group.key || "none") : undefined}>
      <div className="sticky left-0 z-[3] flex items-center gap-2.5 overflow-hidden whitespace-nowrap bg-surface-sunken px-4 text-label" style={{ maxWidth: visible }}>
        <span className="text-body font-semibold text-foreground">{group.title}</span>
        {group.date ? <span className="text-text-tertiary">{dayLabel(group.date)}</span> : null}
        {horizon ? <GroupFlags horizon={horizon} features={features} /> : null}
      </div>
    </div>
  );
});

function GroupFlags({ horizon, features = false }: { horizon: HorizonData; /** Features: the green progress fill, and "start overdue". */ features?: boolean }) {
  const done = horizonDone(horizon);
  const needsYou = treeHeader(horizon).needsYou;
  return (
    <>
      {horizon.percent !== null ? (
        <SegmentedBar units={horizon.units} percent={horizon.percent} complete={horizon.complete} meter={features} className="mt-0 shrink-0 [&>div:first-child]:w-[90px] [&>div:first-child]:flex-none [&>span]:text-label [&>span]:font-medium [&>span]:text-foreground" />
      ) : null}
      {horizon.awaitingApproval ? <Flag tone="you" data-plan-horizon-awaiting={horizon.identifier}>Waiting for your approval</Flag> : null}
      {needsYou ? <Flag tone="you">{needsYou}</Flag> : null}
      {!done && horizon.lateCount > 0 ? <Flag tone="late">{horizon.lateCount} late</Flag> : null}
      {!done && horizon.notStartedCount > 0 ? <Flag tone="notStarted">{horizon.notStartedCount} {features ? "start overdue" : "not started"}</Flag> : null}
      {done ? <ShippedMark className="text-caption" /> : horizon.shippedCount > 0 ? <ShippedMark count={horizon.shippedCount} className="text-caption" /> : null}
    </>
  );
}

/**
 * The links drawn, each an elbow from the end of the record waited on to the start of the one
 * waiting, red when it starts first; over the lanes and under the pinned names. A row not laid
 * out yet (folded away, or before the first layout) draws none.
 */
export function DependencyArrows({
  edges,
  ideas,
  rowTops,
  barY,
  x,
  left,
  width,
}: {
  edges: ReadonlyArray<{ from: string; to: string }>;
  ideas: ReadonlyMap<string, IdeaData>;
  rowTops: ReadonlyMap<string, number>;
  /** From a row's top to the middle of its planned bar. */
  barY: number;
  x: (day: number) => number;
  left: number;
  width: number;
}) {
  const paths = edges.flatMap((edge) => {
    const from = ideas.get(edge.from);
    const to = ideas.get(edge.to);
    const fromTop = rowTops.get(edge.from);
    const toTop = rowTops.get(edge.to);
    if (!from || !to || fromTop === undefined || toTop === undefined) return [];
    const a = spanOf(from);
    const b = spanOf(to);
    if (!a || !b) return [];
    return [{ key: `${edge.from}>${edge.to}`, d: elbowPath(x(a.end + 1), fromTop + barY, x(b.start) - 3, toTop + barY), late: startsEarly(from, to) }];
  });
  if (paths.length === 0) return null;
  return (
    <svg className="pointer-events-none absolute top-0 z-[2] h-full overflow-visible" style={{ left, width }} aria-hidden data-plan-arrows={paths.length}>
      <defs>
        <marker id="plan-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0,0 L8,4 L0,8 z" className="fill-text-secondary" />
        </marker>
        <marker id="plan-arrow-late" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0,0 L8,4 L0,8 z" className="fill-destructive" />
        </marker>
      </defs>
      {paths.map((path) => (
        <path
          key={path.key}
          d={path.d}
          fill="none"
          strokeWidth={1.4}
          className={path.late ? "stroke-destructive" : "stroke-text-secondary"}
          markerEnd={path.late ? "url(#plan-arrow-late)" : "url(#plan-arrow)"}
          data-plan-arrow={path.key}
        />
      ))}
    </svg>
  );
}
