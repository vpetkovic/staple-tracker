import type { GraphLod } from "./graph-contract";
import { isResolved, type CanvasNode } from "./graph-clusters";

export const PHONE_MIN_ZOOM = 1.1;

export function zoomLevel(zoom: number, previous?: GraphLod): GraphLod {
  const near = previous ? previous === "near" ? 0.65 : 0.71 : 0.68;
  const far = previous ? previous === "far" ? 0.33 : 0.27 : 0.30;
  return zoom >= near ? "near" : zoom < far ? "far" : "mid";
}

/** Group actual visible, unfinished work. A folded cluster counts its hidden
 * tasks. A ready member anchors the view even when its box is too big to fit. */
export function workAnchor(nodes: readonly CanvasNode[], parentOf: ReadonlyMap<string, string>, ready: ReadonlySet<string>) {
  const groups = new Map<string, { weight: number; anchor: string; ready: boolean }>();
  for (const node of nodes) {
    if (node.kind === "container") continue;
    if (node.kind === "task" && (node.task.outside || isResolved(node.task.status))) continue;
    const weight = node.kind === "task" ? 1 : node.epic.total - node.epic.resolved;
    if (!weight) continue;
    const key = parentOf.get(node.id) ?? node.id;
    const group = groups.get(key) ?? { weight: 0, anchor: node.id, ready: false };
    group.weight += weight;
    if (!group.ready && ready.has(node.id)) {
      group.ready = true;
      group.anchor = node.id;
    }
    groups.set(key, group);
  }
  let best: { weight: number; anchor: string; ready: boolean } | undefined;
  for (const group of groups.values()) {
    if (!best || (group.ready !== best.ready ? group.ready : group.weight > best.weight)) best = group;
  }
  return best?.anchor;
}

export interface FrameRect { x: number; y: number; width: number; height: number }

/** With no work anchor (including explicit Fit), show the entire drawing.
 * Otherwise prefer the most context we can show at the near zoom level. */
export function frameViewport(
  bounds: FrameRect, width: number, height: number, anchor?: FrameRect, epic?: FrameRect,
  { compact = false, ticket = false }: { compact?: boolean; ticket?: boolean } = {},
) {
  const fit = (rect: FrameRect) => Math.min(1, width / (rect.width * 1.15), height / (rect.height * 1.15));
  let zoom = Math.max(0.001, fit(bounds));
  let center = bounds;
  // Connections fits the complete neighbourhood down to mid zoom (~0.35), and
  // below readable zoom frames around the focal ticket at readable near zoom.
  if (anchor && (ticket ? zoom < 0.35 : zoom < 0.68)) {
    if (epic && fit(epic) >= 0.68) {
      center = epic;
      zoom = fit(epic);
    } else {
      center = anchor;
      zoom = compact ? PHONE_MIN_ZOOM : ticket ? 0.85 : 1;
    }
  }
  const axis = (size: number, start: number, length: number, focus: number) => {
    if (length * zoom + 32 <= size) return (size - length * zoom) / 2 - start * zoom;
    return Math.min(16 - start * zoom, Math.max(size - 16 - (start + length) * zoom, size / 2 - focus * zoom));
  };
  return {
    x: axis(width, bounds.x, bounds.width, center.x + center.width / 2),
    y: axis(height, bounds.y, bounds.height, center.y + center.height / 2),
    zoom,
  };
}
