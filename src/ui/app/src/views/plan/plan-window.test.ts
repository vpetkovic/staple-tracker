import { describe, expect, it } from "vitest";
import { visibleRange } from "./plan-window";

function naiveVisibleRange(
  offsets: readonly number[],
  totalHeight: number,
  viewTop: number,
  viewBottom: number,
  overscan: number,
): { start: number; end: number } {
  const bandTop = viewTop - overscan;
  const bandBottom = viewBottom + overscan;
  let start = -1;
  let end = 0;
  for (let i = 0; i < offsets.length; i++) {
    const top = offsets[i]!;
    const bottom = i + 1 < offsets.length ? offsets[i + 1]! : totalHeight;
    if (bottom > bandTop && top < bandBottom) {
      if (start === -1) start = i;
      end = i + 1;
    }
  }
  return start === -1 ? { start: 0, end: 0 } : { start, end };
}

describe("visibleRange", () => {
  it("returns empty range for empty lists or viewports outside total bounds", () => {
    expect(visibleRange([], 0, 0, 800, 200)).toEqual({ start: 0, end: 0 });
    const offsets = [0, 40, 80, 120];
    expect(visibleRange(offsets, 160, -800, -300, 100)).toEqual({ start: 0, end: 0 });
    expect(visibleRange(offsets, 160, 500, 900, 100)).toEqual({ start: 0, end: 0 });
  });

  it("matches naive O(N) intersection across varied row heights and scroll positions", () => {
    const heights = Array.from({ length: 120 }, (_, i) => (i % 7 === 0 ? 30 : i % 3 === 0 ? 35 : 41));
    const offsets: number[] = [];
    let total = 0;
    for (const h of heights) {
      offsets.push(total);
      total += h;
    }
    for (const overscan of [0, 120, 500]) {
      for (let viewTop = -600; viewTop <= total + 600; viewTop += 173) {
        const viewBottom = viewTop + 760;
        expect(visibleRange(offsets, total, viewTop, viewBottom, overscan)).toEqual(
          naiveVisibleRange(offsets, total, viewTop, viewBottom, overscan),
        );
      }
    }
  });
});
