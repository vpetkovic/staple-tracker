/**
 * Windowing math for TreeGrid — pure, dependency-free, and testable without a browser.
 *
 * Rows in the task list have a uniform height (`--row-height`: 40px on desktop, 36px standard,
 * 28px compact, 48px compact phone, 44px coarse pointer), and group headers are 32px sticky
 * bands. Rendering every row in a 4,000-row workspace produces ~270K DOM nodes; rendering only
 * the visible slice plus a small overscan buffer keeps the DOM constant regardless of list size
 * while preserving native `position: sticky` headers and scroll geometry.
 *
 * Below `VIRTUALIZE_THRESHOLD` rows, or when `viewportHeight <= 0` (SSR, jsdom unit tests, or
 * unmounted containers), windowing is disabled and every row renders directly.
 */

/** Minimum row count before virtualization activates. Small lists render all rows directly. */
export const VIRTUALIZE_THRESHOLD = 120;

/** Extra rows kept mounted above and below the viewport to absorb fast scrolling. */
export const OVERSCAN_ROWS = 14;

/** Default height of `.staple-group-header` (`height: 32px` in task-list.css). */
export const GROUP_HEADER_HEIGHT = 32;

/** Gap between adjacent `.staple-group` blocks when `groupBy === "parent"` (`8px` margin + `1px` border). */
export const PARENT_GROUP_GAP = 9;

/** Matches `.staple-row` `scroll-margin-block-start: 40px` (clears the 32px sticky header + 8px air). */
export const SCROLL_MARGIN_TOP = 40;

/** Matches `.staple-row` `scroll-margin-block-end: 8px`. */
export const SCROLL_MARGIN_BOTTOM = 8;

export interface FlatWindow {
  virtualized: boolean;
  start: number;
  end: number;
  topSpacer: number;
  bottomSpacer: number;
}

export function computeFlatWindow(
  totalRows: number,
  rowHeight: number,
  scrollTop: number,
  viewportHeight: number,
  overscan = OVERSCAN_ROWS,
): FlatWindow {
  if (viewportHeight <= 0 || totalRows <= VIRTUALIZE_THRESHOLD || rowHeight <= 0) {
    return { virtualized: false, start: 0, end: totalRows, topSpacer: 0, bottomSpacer: 0 };
  }
  const clampedScroll = Math.max(0, scrollTop);
  const start = Math.max(0, Math.floor(clampedScroll / rowHeight) - overscan);
  const end = Math.min(totalRows, Math.ceil((clampedScroll + viewportHeight) / rowHeight) + overscan);
  return {
    virtualized: true,
    start,
    end,
    topSpacer: start * rowHeight,
    bottomSpacer: Math.max(0, totalRows - end) * rowHeight,
  };
}

export function sameFlatWindow(a: FlatWindow, b: FlatWindow): boolean {
  return (
    a.virtualized === b.virtualized &&
    a.start === b.start &&
    a.end === b.end &&
    a.topSpacer === b.topSpacer &&
    a.bottomSpacer === b.bottomSpacer
  );
}

export interface SectionLayoutInput {
  key: string;
  headedByRow: boolean;
  collapsed: boolean;
  rowCount: number;
}

export interface SectionMetrics extends SectionLayoutInput {
  index: number;
  gapTop: number;
  headerHeight: number;
  /** Offset of the section including its leading gap. */
  top: number;
  /** Offset of the `.staple-group` box itself (after leading gap). */
  boxTop: number;
  /** Offset of the first row inside `.staple-group-rows`. */
  rowsTop: number;
  /** Bottom edge of the section. */
  bottom: number;
}

export interface GroupedLayout {
  sections: SectionMetrics[];
  totalHeight: number;
  totalVisibleRows: number;
}

export function buildGroupedLayout(
  sections: readonly SectionLayoutInput[],
  rowHeight: number,
  headerHeight = GROUP_HEADER_HEIGHT,
  hasGroupGap = false,
): GroupedLayout {
  const out: SectionMetrics[] = new Array(sections.length);
  let cursor = 0;
  let totalVisibleRows = 0;
  for (let i = 0; i < sections.length; i++) {
    const section = sections[i]!;
    const gapTop = hasGroupGap && i > 0 ? PARENT_GROUP_GAP : 0;
    const head = section.headedByRow ? 0 : headerHeight;
    const visible = section.collapsed ? 0 : section.rowCount;
    totalVisibleRows += visible;
    const top = cursor;
    const boxTop = top + gapTop;
    const rowsTop = boxTop + head;
    const bottom = rowsTop + visible * rowHeight;
    out[i] = {
      ...section,
      index: i,
      gapTop,
      headerHeight: head,
      top,
      boxTop,
      rowsTop,
      bottom,
    };
    cursor = bottom;
  }
  return { sections: out, totalHeight: cursor, totalVisibleRows };
}

export interface SectionWindowSlice {
  index: number;
  rowStart: number;
  rowEnd: number;
  rowTopSpacer: number;
  rowBottomSpacer: number;
}

export interface GroupedWindow {
  virtualized: boolean;
  topSpacer: number;
  bottomSpacer: number;
  slices: SectionWindowSlice[];
}

export function computeGroupedWindow(
  layout: GroupedLayout,
  rowHeight: number,
  scrollTop: number,
  viewportHeight: number,
  overscan = OVERSCAN_ROWS,
): GroupedWindow {
  const { sections, totalHeight, totalVisibleRows } = layout;
  if (viewportHeight <= 0 || totalVisibleRows <= VIRTUALIZE_THRESHOLD || rowHeight <= 0 || sections.length === 0) {
    return {
      virtualized: false,
      topSpacer: 0,
      bottomSpacer: 0,
      slices: sections.map((section) => ({
        index: section.index,
        rowStart: 0,
        rowEnd: section.collapsed ? 0 : section.rowCount,
        rowTopSpacer: 0,
        rowBottomSpacer: 0,
      })),
    };
  }

  const overscanPx = overscan * rowHeight;
  const clampedScroll = Math.max(0, scrollTop);
  const minY = Math.max(0, clampedScroll - overscanPx);
  const maxY = clampedScroll + viewportHeight + overscanPx;

  let firstIdx = -1;
  let lastIdx = -1;
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i]!;
    if (s.bottom > minY && s.top < maxY) {
      if (firstIdx === -1) firstIdx = i;
      lastIdx = i;
    }
  }

  if (firstIdx === -1) {
    const fallback = clampedScroll >= totalHeight ? sections.length - 1 : 0;
    firstIdx = fallback;
    lastIdx = fallback;
  }

  const first = sections[firstIdx]!;
  const last = sections[lastIdx]!;
  const topSpacer = firstIdx > 0 ? first.boxTop : 0;
  const bottomSpacer = Math.max(0, totalHeight - last.bottom);
  const slices: SectionWindowSlice[] = [];

  for (let i = firstIdx; i <= lastIdx; i++) {
    const s = sections[i]!;
    if (s.collapsed || s.rowCount === 0) {
      slices.push({ index: s.index, rowStart: 0, rowEnd: 0, rowTopSpacer: 0, rowBottomSpacer: 0 });
      continue;
    }
    const relTop = Math.max(0, minY - s.rowsTop);
    const relBottom = Math.max(0, maxY - s.rowsTop);
    const rowStart = Math.max(0, Math.min(s.rowCount, Math.floor(relTop / rowHeight)));
    const rowEnd = Math.max(rowStart, Math.min(s.rowCount, Math.ceil(relBottom / rowHeight)));
    slices.push({
      index: s.index,
      rowStart,
      rowEnd,
      rowTopSpacer: rowStart * rowHeight,
      rowBottomSpacer: Math.max(0, s.rowCount - rowEnd) * rowHeight,
    });
  }

  return { virtualized: true, topSpacer, bottomSpacer, slices };
}

/**
 * Compute the scrollTop needed to bring an item at `[itemTop, itemTop + itemHeight]` (relative
 * to the grid's top) into view with `block: "nearest"` semantics, respecting sticky headers.
 */
export function computeNearestScrollTop(
  itemTop: number,
  itemHeight: number,
  gridOffsetTop: number,
  currentScrollTop: number,
  viewportHeight: number,
): number {
  if (viewportHeight <= 0) return currentScrollTop;
  const absTop = gridOffsetTop + itemTop;
  const absBottom = absTop + itemHeight;
  const minVisible = currentScrollTop + SCROLL_MARGIN_TOP;
  const maxVisible = currentScrollTop + viewportHeight - SCROLL_MARGIN_BOTTOM;
  if (absTop < minVisible) return Math.max(0, absTop - SCROLL_MARGIN_TOP);
  if (absBottom > maxVisible) return Math.max(0, absBottom - viewportHeight + SCROLL_MARGIN_BOTTOM);
  return currentScrollTop;
}

/** Locate the nearest vertically scrolling ancestor of an element. */
export function findScrollContainer(element: HTMLElement | null): HTMLElement | null {
  let node = element?.parentElement ?? null;
  while (node && node !== document.documentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") return node;
    node = node.parentElement;
  }
  return element?.parentElement ?? null;
}
