import { MapUsage } from "./MilestoneMap";
/**
 * A collapsed epic, as one card — G3 (STA-56), in the one card grammar since STA-789.
 *
 * Deliberately the SAME card as TaskNode: same size, same status icon (here the epic's
 * AGGREGATE status, graph-clusters.ts), same number and title, and it takes every card state
 * the same way. A super-node is a ticket-shaped stand-in for several, so the only things that
 * set it apart are a stacked edge (it is several cards) and its progress drawn along its
 * bottom edge. Fixed size is not cosmetic: dagre packs ranks using NODE_W/NODE_H.
 *
 * ── The two clicks ───────────────────────────────────────────────────────────────────
 *
 * The body is the node: it selects (and opens) the epic like any card. The chevron expands
 * the cluster. They have to be different targets: making the body expand would leave no way
 * to reach the epic. `nodrag` stops React Flow treating a press on the chevron as a drag;
 * `stopPropagation` stops the click ALSO reaching the node's click handler.
 */
import { memo } from "react";
import { Handle, Position, type NodeProps, type Node } from "@xyflow/react";
import { ChevronRight } from "lucide-react";
import { StatusIcon } from "@/components/task-list/StatusIcon";
import { isResolvedStatus, statusCategory } from "@/lib/settings";
import type { GraphNodePresentation } from "./graph-contract";
import { EpicProgress, EpicProgressEdge } from "./EpicProgress";
import type { EpicSummary } from "./graph-clusters";
import { NODE_H, NODE_W } from "./graph-layout";
import { NodeWorkspaceTile, presentationAttributes, type LegacyEmphasis } from "./TaskNode";

export interface ClusterNodeData extends GraphNodePresentation, LegacyEmphasis, Record<string, unknown> {
  epic: EpicSummary;
  showWorkspace: boolean;
  /** Expand this cluster. Wired by the canvas; the node does not own the collapse set. */
  onExpand: (epic: string) => void;
  /** Drawn in the unified workflow's grammar; `home` is the page's workspace (null: All workspaces). */
  unified?: true;
  home?: string | null;
}

export type ClusterFlowNode = Node<ClusterNodeData, "cluster">;

export const ClusterNode = memo(function ClusterNode({ data }: NodeProps<ClusterFlowNode>) {
  const { epic, showWorkspace, onExpand, unified, home } = data;
  const tile = unified ? home === null || home === undefined || epic.workspace !== home : showWorkspace;

  return (
    <div
      data-status={epic.status}
      data-status-category={statusCategory(epic.status)}
      data-issue={epic.id}
      data-cluster={epic.id}
      {...presentationAttributes(data, { done: isResolvedStatus(epic.status) })}
      style={{ width: NODE_W, height: NODE_H }}
      className="staple-rf-node"
    >
      <Handle type="target" position={Position.Left} isConnectable={false} className="!opacity-0" />
      <Handle type="source" position={Position.Right} isConnectable={false} className="!opacity-0" />

      <div className="staple-node-meta">
        <StatusIcon status={epic.status} className="size-[13px] shrink-0" />
        <span className="staple-node-id">{epic.id}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <MapUsage node={epic} />
          <EpicProgress resolved={epic.resolved} total={epic.total} inlineBar={false} />
          {tile ? <NodeWorkspaceTile node={epic} /> : null}
          <button
            type="button"
            tabIndex={-1}
            // nodrag: a press here must not become a node drag. See the file header.
            // Touch: the house 44px button rule would push the title out of this fixed-size
            // node, so the button keeps its drawn size and a ::before carries the target.
            className="nodrag relative -my-0.5 -mr-1 grid size-[18px] shrink-0 place-items-center rounded-[5px] text-text-tertiary hover:bg-surface-hover hover:text-foreground pointer-coarse:min-h-0! before:absolute before:-inset-3 before:content-[''] pointer-coarse:before:-top-2.5 pointer-coarse:before:-right-4 pointer-coarse:before:-bottom-7 pointer-coarse:before:-left-6"
            aria-label={`expand ${epic.id}`}
            title="Expand"
            onClick={(event) => {
              event.stopPropagation();
              onExpand(epic.id);
            }}
          >
            <ChevronRight className="size-3.5" aria-hidden />
          </button>
        </span>
      </div>
      <div className="staple-node-title">{epic.title}</div>
      <div className="staple-node-big" aria-hidden>
        <StatusIcon status={epic.status} className="size-3 shrink-0" />
        {epic.id}
      </div>
      <EpicProgressEdge resolved={epic.resolved} total={epic.total} />
    </div>
  );
});
