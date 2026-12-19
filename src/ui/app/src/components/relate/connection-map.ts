import type { Connections } from "@/lib/api";
import type { RelationContext } from "@/lib/relation-context";
import type { Graph } from "@/lib/types";
import type { CanvasLanes } from "@/views/graph/graph-lanes";

/** Overlay the ticket's direct links after computing blocker lineage. An advisory
 * or a checkpoint must never add another task to the upstream count. */
export function connectionMap(context: RelationContext, all: Graph, focus: string, links?: Connections) {
  const nodes = new Map(context.graph.nodes.map(node => [node.id, node]));
  const edges: Graph["edges"] = context.graph.edges.flatMap(({ from, to, cross, kind }) =>
    kind === "blocks" ? [{ from, to, cross, kind }] : []);
  const available = new Map(all.nodes.map(node => [node.id, node]));
  for (const side of ["incoming", "outgoing"] as const) {
    for (const link of links?.[side] ?? []) {
      const node = available.get(link.identifier);
      if (!node || node.workspace !== link.workspace) continue;
      const from = side === "incoming" ? node.id : focus;
      const to = side === "incoming" ? focus : node.id;
      const kind = link.type === "may-affect" ? "affects" : link.type;
      if (edges.some(edge => edge.from === from && edge.to === to && edge.kind === kind)) continue;
      nodes.set(node.id, node);
      edges.push({ from, to, kind, cross: node.workspace !== nodes.get(focus)?.workspace });
    }
  }
  const verified = links?.checkpoints.filter(cp => cp.linked && cp.state !== "changed") ?? [];
  // Different milestones can each have a checkpoint 1. Keep the displayed
  // number independent of the canvas-local key.
  const lanes: CanvasLanes | null = verified.length ? {
    lanes: [],
    checkpoints: verified.map((cp, index) => ({
      position: index + 1, displayPosition: cp.position, text: cp.milestone + " · " + cp.text,
      status: cp.state === "changed" ? "unmet" : cp.state,
    })),
    checkpointEdges: verified.map((_, index) => ({ from: focus, checkpoint: index + 1 })),
  } : null;
  return { graph: { nodes: [...nodes.values()], edges }, lanes };
}
