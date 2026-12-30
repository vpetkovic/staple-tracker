/**
 * Viewport windowing for long Plan outlines and timelines.
 *
 * Keeps DOM size proportional to the visible viewport instead of total row count, using normal-flow
 * top and bottom spacers so `position: sticky` headers/columns, container queries, and variable
 * wrapped row heights work natively without overlap.
 *
 * Falls back cleanly to rendering every row when:
 * - running in SSR (`typeof window === "undefined"`, e.g. `renderToStaticMarkup` tests),
 * - the list is small (`count <= threshold`), or
 * - the scroll container has zero measured height (e.g. unmeasured jsdom environments).
 */
import { useLayoutEffect, useRef, useState, type RefObject } from "react";

export interface WindowRange {
  start: number;
  end: number;
}

/**
 * Binary-search the `[start, end)` index range of items whose vertical spans `[offsets[i], offsets[i + 1])`
 * overlap `[viewTop - overscan, viewBottom + overscan]`.
 *
 * `offsets` has length `count` where `offsets[i]` is the top of item `i` and item `i`'s bottom is
 * `offsets[i + 1] ?? totalHeight`.
 */
export function visibleRange(
  offsets: readonly number[],
  totalHeight: number,
  viewTop: number,
  viewBottom: number,
  overscan: number,
): WindowRange {
  const count = offsets.length;
  if (count === 0) return { start: 0, end: 0 };
  const bandTop = viewTop - overscan;
  const bandBottom = viewBottom + overscan;
  if (bandBottom <= 0 || bandTop >= totalHeight) return { start: 0, end: 0 };

  // First index whose bottom > bandTop (item i has bottom = offsets[i + 1] ?? totalHeight).
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const bottom = mid + 1 < count ? offsets[mid + 1]! : totalHeight;
    if (bottom <= bandTop) lo = mid + 1;
    else hi = mid;
  }
  const start = lo;

  // First index whose top >= bandBottom.
  lo = start;
  hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid]! < bandBottom) lo = mid + 1;
    else hi = mid;
  }
  return { start, end: lo };
}

interface ScrollEntry {
  el: HTMLElement;
  apply: (treeRect: DOMRect, scrollRect: DOMRect) => void;
}

interface ScrollBus {
  entries: Set<ScrollEntry>;
  raf: number | null;
  microtask: boolean;
  notify: () => void;
  schedule: () => void;
  scheduleMicrotask: () => void;
  cleanup: () => void;
}

const scrollBuses = new WeakMap<HTMLElement, ScrollBus>();

function getScrollBus(scrollParent: HTMLElement): ScrollBus {
  let bus = scrollBuses.get(scrollParent);
  if (bus) return bus;
  const entries = new Set<ScrollEntry>();
  const notify = () => {
    if (entries.size === 0) return;
    // Phase 1: read all bounding rects together before any React state update mutates the DOM.
    const scrollRect = scrollParent.getBoundingClientRect();
    const measured: Array<{ entry: ScrollEntry; rect: DOMRect }> = [];
    for (const entry of entries) {
      measured.push({ entry, rect: entry.el.getBoundingClientRect() });
    }
    // Phase 2: apply all window updates in one React batch.
    for (let i = 0; i < measured.length; i++) {
      const item = measured[i]!;
      item.entry.apply(item.rect, scrollRect);
    }
  };
  const schedule = () => {
    if (bus!.raf !== null) return;
    bus!.raf = requestAnimationFrame(() => {
      bus!.raf = null;
      notify();
    });
  };
  const scheduleMicrotask = () => {
    if (bus!.microtask) return;
    bus!.microtask = true;
    queueMicrotask(() => {
      bus!.microtask = false;
      if (bus!.entries.size > 0) notify();
    });
  };
  const onScroll = () => schedule();
  scrollParent.addEventListener("scroll", onScroll, { passive: true });
  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => schedule());
    ro.observe(scrollParent);
  }
  const cleanup = () => {
    if (bus!.raf !== null) {
      cancelAnimationFrame(bus!.raf);
      bus!.raf = null;
    }
    bus!.microtask = false;
    scrollParent.removeEventListener("scroll", onScroll);
    ro?.disconnect();
    scrollBuses.delete(scrollParent);
  };
  bus = { entries, raf: null, microtask: false, notify, schedule, scheduleMicrotask, cleanup };
  scrollBuses.set(scrollParent, bus);
  return bus;
}

/** Find the nearest vertically scrollable ancestor of `element` without forcing style recalc when a known Plan scroller is present. */
export function findScrollParent(element: HTMLElement): HTMLElement | null {
  const known = element.closest<HTMLElement>("[data-plan-board], [data-plan-scroll-key], [data-plan-timeline-frame]");
  if (known && known !== element) return known;
  let node: HTMLElement | null = element.parentElement;
  while (node) {
    const style = window.getComputedStyle(node);
    const overflowY = style.overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return node;
    node = node.parentElement;
  }
  return null;
}

const DEFAULT_THRESHOLD = 8;
const DEFAULT_OVERSCAN = 500;

/**
 * Subscribe a container element to its nearest scroll ancestor and return the visible `[start, end)`
 * window for its rows, or `null` when all rows should render unwindowed.
 */
export function useScrollWindow(
  containerRef: RefObject<HTMLElement | null>,
  offsets: readonly number[],
  totalHeight: number,
  options: { threshold?: number; overscan?: number; includeIndex?: number } = {},
): WindowRange | null {
  const threshold = options.threshold ?? DEFAULT_THRESHOLD;
  const overscan = options.overscan ?? DEFAULT_OVERSCAN;
  const includeIndex = options.includeIndex ?? -1;
  const shouldWindow = typeof window !== "undefined" && offsets.length > threshold;

  // In a real browser with a large list, start empty before measurement so
  // off-screen sections never mount hundreds of rows only to unmount them a millisecond later.
  const [range, setRange] = useState<WindowRange | null>(() => (shouldWindow ? { start: 0, end: 0 } : null));
  const latest = useRef({ offsets, totalHeight, overscan });
  latest.current = { offsets, totalHeight, overscan };
  const scrollParentRef = useRef<HTMLElement | null>(null);
  const prevTotalRef = useRef(totalHeight);

  // Subscribe once per mount / windowing toggle — avoids re-running `findScrollParent` on every filter keystroke.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!shouldWindow || !el) {
      scrollParentRef.current = null;
      setRange(null);
      return;
    }
    const scrollParent = findScrollParent(el);
    scrollParentRef.current = scrollParent;
    if (!scrollParent || scrollParent.clientHeight === 0) {
      setRange(null);
      return;
    }
    const bus = getScrollBus(scrollParent);
    const entry: ScrollEntry = {
      el,
      apply: (treeRect, scrollRect) => {
        const { offsets: curOffsets, totalHeight: curTotal, overscan: curOverscan } = latest.current;
        const next = visibleRange(curOffsets, curTotal, scrollRect.top - treeRect.top, scrollRect.bottom - treeRect.top, curOverscan);
        setRange((prev) => (prev !== null && prev.start === next.start && prev.end === next.end ? prev : next));
      },
    };
    bus.entries.add(entry);
    bus.scheduleMicrotask();
    return () => {
      bus.entries.delete(entry);
      if (bus.entries.size === 0) bus.cleanup();
      else bus.scheduleMicrotask();
    };
  }, [containerRef, shouldWindow]);

  // Coalesce re-measurement across all sections when row offsets or section height change (e.g. filter keystroke or fold).
  useLayoutEffect(() => {
    const heightChanged = prevTotalRef.current !== totalHeight;
    prevTotalRef.current = totalHeight;
    const scrollParent = scrollParentRef.current ?? (containerRef.current ? findScrollParent(containerRef.current) : null);
    if (!scrollParent) return;
    const bus = scrollBuses.get(scrollParent);
    if (bus && (shouldWindow || heightChanged)) bus.scheduleMicrotask();
  }, [containerRef, shouldWindow, offsets, totalHeight, overscan]);

  if (!shouldWindow || range === null) return null;
  const clampedStart = Math.min(range.start, offsets.length);
  const clampedEnd = Math.min(range.end, offsets.length);
  // Ensure keyboard-focused row (if any) stays mounted if it is within the active list.
  if (includeIndex >= 0 && includeIndex < offsets.length && clampedEnd > clampedStart) {
    return { start: Math.min(clampedStart, includeIndex), end: Math.max(clampedEnd, includeIndex + 1) };
  }
  return { start: clampedStart, end: clampedEnd };
}

/** Scroll the nearest scrollable ancestor so an item at `offsetTop` inside `container` is visible. */
export function scrollItemIntoView(container: HTMLElement | null, offsetTop: number, itemHeight: number): void {
  if (!container || typeof window === "undefined") return;
  const scrollParent = findScrollParent(container);
  if (!scrollParent || scrollParent.clientHeight === 0) return;
  const scrollRect = scrollParent.getBoundingClientRect();
  const treeRect = container.getBoundingClientRect();
  const itemTop = treeRect.top + offsetTop;
  const itemBottom = itemTop + itemHeight;
  if (itemTop < scrollRect.top + 48) {
    scrollParent.scrollTop += itemTop - (scrollRect.top + 48);
  } else if (itemBottom > scrollRect.bottom - 24) {
    scrollParent.scrollTop += itemBottom - (scrollRect.bottom - 24);
  }
}
