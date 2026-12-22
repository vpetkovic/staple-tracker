import { useLayoutEffect, useRef, useState } from "react";

export interface MeasuredTab {
  id: string;
  width: number;
}

export interface TabPartition {
  visibleIds: string[];
  overflowIds: string[];
}

/** Reserve More only if needed. Keep a prefix plus the active tab, even if it alone is too wide. */
export function partitionOverflowTabs(
  items: readonly MeasuredTab[],
  containerWidth: number,
  moreButtonWidth: number,
  activeId?: string,
): TabPartition {
  if (items.reduce((sum, item) => sum + item.width, 0) <= containerWidth) {
    return { visibleIds: items.map(item => item.id), overflowIds: [] };
  }
  const active = items.find(item => item.id === activeId);
  let remaining = containerWidth - moreButtonWidth - (active?.width ?? 0);
  const visibleIds: string[] = [];
  const overflowIds: string[] = [];
  for (const item of items) {
    if (item === active) visibleIds.push(item.id);
    else if (!overflowIds.length && item.width <= remaining) {
      visibleIds.push(item.id);
      remaining -= item.width;
    } else overflowIds.push(item.id);
  }
  return { visibleIds, overflowIds };
}

/**
 * Put containerRef on the available strip and measureRef on an inert, invisible max-content
 * row with one unshrunk child per item, then More. Measuring the whole set keeps the widths
 * of overflow items current as counts, labels and fonts change. Both rows use the same gap.
 */
export function useTabOverflow(items: readonly { id: string }[], activeId?: string) {
  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [partition, setPartition] = useState<TabPartition | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const row = measureRef.current;
    if (!container || !row) return;
    const children = Array.from(row.children);
    const more = children[items.length];
    if (!more) return;
    const measure = () => {
      const style = getComputedStyle(container);
      const available = container.clientWidth - parseFloat(style.paddingLeft || "0") - parseFloat(style.paddingRight || "0");
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
      const measured = items.map(({ id }, i) => ({ id, width: children[i]!.getBoundingClientRect().width + gap }));
      // Charge one gap per item and refund the one at the end of the row.
      const next = partitionOverflowTabs(measured, available + gap, more.getBoundingClientRect().width + gap, activeId);
      setPartition(current => current && sameIds(current.visibleIds, next.visibleIds) && sameIds(current.overflowIds, next.overflowIds) ? current : next);
    };
    measure();
    if (typeof ResizeObserver !== "function") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(row);
    for (const child of children) observer.observe(child);
    return () => observer.disconnect();
  }, [items, activeId]);

  return { containerRef, measureRef, ...(partition ?? { visibleIds: items.map(item => item.id), overflowIds: [] }) };
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}
