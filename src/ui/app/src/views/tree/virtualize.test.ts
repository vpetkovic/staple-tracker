import { describe, expect, it } from "vitest";
import {
  buildGroupedLayout,
  computeFlatWindow,
  computeGroupedWindow,
  computeNearestScrollTop,
  GROUP_HEADER_HEIGHT,
  OVERSCAN_ROWS,
  PARENT_GROUP_GAP,
  SCROLL_MARGIN_BOTTOM,
  SCROLL_MARGIN_TOP,
  VIRTUALIZE_THRESHOLD,
} from "./virtualize";

describe("computeFlatWindow", () => {
  it("disables virtualization when viewportHeight is 0 (SSR / jsdom)", () => {
    const win = computeFlatWindow(4000, 40, 0, 0);
    expect(win).toEqual({ virtualized: false, start: 0, end: 4000, topSpacer: 0, bottomSpacer: 0 });
  });

  it("disables virtualization at or below VIRTUALIZE_THRESHOLD", () => {
    const win = computeFlatWindow(VIRTUALIZE_THRESHOLD, 40, 0, 900);
    expect(win).toEqual({
      virtualized: false,
      start: 0,
      end: VIRTUALIZE_THRESHOLD,
      topSpacer: 0,
      bottomSpacer: 0,
    });
  });

  it("slices visible rows plus overscan and preserves exact total scroll height", () => {
    const totalRows = 4000;
    const rowHeight = 40;
    const viewportHeight = 800;

    for (const scrollTop of [0, 4000, 80_000, totalRows * rowHeight - viewportHeight]) {
      const win = computeFlatWindow(totalRows, rowHeight, scrollTop, viewportHeight);
      expect(win.virtualized).toBe(true);
      expect(win.end - win.start).toBeLessThanOrEqual(Math.ceil(viewportHeight / rowHeight) + 2 * OVERSCAN_ROWS + 1);
      const renderedHeight = (win.end - win.start) * rowHeight;
      expect(win.topSpacer + renderedHeight + win.bottomSpacer).toBe(totalRows * rowHeight);
    }

    const top = computeFlatWindow(totalRows, rowHeight, 0, viewportHeight);
    expect(top.start).toBe(0);
    expect(top.end).toBe(20 + OVERSCAN_ROWS);

    const mid = computeFlatWindow(totalRows, rowHeight, 4000, viewportHeight);
    expect(mid.start).toBe(100 - OVERSCAN_ROWS);
    expect(mid.end).toBe(120 + OVERSCAN_ROWS);
  });
});

describe("buildGroupedLayout + computeGroupedWindow", () => {
  it("disables virtualization for small grouped lists or zero viewport", () => {
    const layout = buildGroupedLayout(
      [
        { key: "in_progress", headedByRow: false, collapsed: false, rowCount: 20 },
        { key: "todo", headedByRow: false, collapsed: false, rowCount: 30 },
      ],
      40,
    );
    expect(computeGroupedWindow(layout, 40, 0, 800).virtualized).toBe(false);
    expect(computeGroupedWindow(layout, 40, 0, 0).virtualized).toBe(false);
  });

  it("accounts for parent group gaps, headedByRow sections, and collapsed groups", () => {
    const layout = buildGroupedLayout(
      [
        { key: "epic-1", headedByRow: true, collapsed: false, rowCount: 3 },
        { key: "epic-2", headedByRow: true, collapsed: false, rowCount: 2 },
        { key: "__none__", headedByRow: false, collapsed: true, rowCount: 50 },
      ],
      40,
      GROUP_HEADER_HEIGHT,
      true,
    );
    expect(layout.totalVisibleRows).toBe(5);
    expect(layout.sections[0]).toMatchObject({ top: 0, boxTop: 0, rowsTop: 0, bottom: 120 });
    expect(layout.sections[1]).toMatchObject({
      top: 120,
      boxTop: 120 + PARENT_GROUP_GAP,
      rowsTop: 120 + PARENT_GROUP_GAP,
      bottom: 120 + PARENT_GROUP_GAP + 80,
    });
    expect(layout.sections[2]).toMatchObject({
      top: 200 + PARENT_GROUP_GAP,
      boxTop: 200 + 2 * PARENT_GROUP_GAP,
      rowsTop: 200 + 2 * PARENT_GROUP_GAP + GROUP_HEADER_HEIGHT,
      bottom: 200 + 2 * PARENT_GROUP_GAP + GROUP_HEADER_HEIGHT,
    });
  });

  it("virtualizes sections and rows inside large groups while preserving total height", () => {
    const layout = buildGroupedLayout(
      [
        { key: "in_progress", headedByRow: false, collapsed: false, rowCount: 1000 },
        { key: "todo", headedByRow: false, collapsed: false, rowCount: 1500 },
        { key: "backlog", headedByRow: false, collapsed: false, rowCount: 1500 },
      ],
      40,
    );

    // Scroll deep into the second section ("todo")
    const scrollTop = layout.sections[1]!.rowsTop + 500 * 40;
    const win = computeGroupedWindow(layout, 40, scrollTop, 800);
    expect(win.virtualized).toBe(true);
    expect(win.slices).toHaveLength(1);
    expect(win.slices[0]!.index).toBe(1);
    expect(win.slices[0]!.rowStart).toBe(500 - OVERSCAN_ROWS);
    expect(win.slices[0]!.rowEnd).toBe(520 + OVERSCAN_ROWS);
    expect(win.topSpacer).toBe(layout.sections[1]!.boxTop);
    expect(win.bottomSpacer).toBe(layout.totalHeight - layout.sections[1]!.bottom);
    const slice = win.slices[0]!;
    expect(slice.rowTopSpacer + (slice.rowEnd - slice.rowStart) * 40 + slice.rowBottomSpacer).toBe(1500 * 40);
  });
});

describe("computeNearestScrollTop", () => {
  it("does not scroll when the item is already visible inside margins", () => {
    expect(computeNearestScrollTop(200, 40, 0, 100, 800)).toBe(100);
  });

  it("scrolls up with sticky-header clearance when item is above the viewport", () => {
    expect(computeNearestScrollTop(80, 40, 20, 500, 800)).toBe(100 - SCROLL_MARGIN_TOP);
  });

  it("scrolls down with bottom margin when item is below the viewport", () => {
    // Item at abs [4000, 4040] with 800px viewport -> scrollTop = 4040 - 800 + 8 = 3248
    expect(computeNearestScrollTop(4000, 40, 0, 0, 800)).toBe(4040 - 800 + SCROLL_MARGIN_BOTTOM);
  });
});
