/**
 * A coordinated milestone's Map (graph-lanes.ts): a stream's lane, drawn behind its nodes as a
 * band with its 112px label column, and a checkpoint, a pill in the Checkpoints column that
 * "verified with" edges end on. A milestone pill opens its checkpoint without selecting a ticket.
 *
 * STA-789: bands use the epic boxes' two opaque tints (graph.css §5), the label column stays
 * pinned at the canvas's left edge while the band runs off it, and a checkpoint pill takes the
 * card states (`data-graph-state` and friends, on it or on React Flow's wrapper).
 */
import { Handle, Position, useStore, type Node, type NodeProps, type ReactFlowState } from "@xyflow/react";
import { Goal } from "lucide-react";
import { memo, useCallback, useContext } from "react";
import { MilestoneMap } from "./MilestoneMap";
import { cn } from "@/lib/utils";
import type { GraphNodePresentation } from "./graph-contract";
import { LANE_LABEL_W, type CheckpointPillData, type ColumnHeadingData, type LaneLabelData } from "./graph-lanes";
import { presentationAttributes } from "./TaskNode";

export type LaneFlowNode = Node<LaneLabelData & { band?: number }, "lane">;
export type CheckpointFlowNode = Node<CheckpointPillData & GraphNodePresentation, "checkpoint">;
export type ColumnFlowNode = Node<ColumnHeadingData, "column">;

/** The Checkpoints column's heading, over its pills. */
export const ColumnNode = memo(function ColumnNode({ data }: NodeProps<ColumnFlowNode>) {
  return (
    <div className="pointer-events-none px-1 text-caption font-medium tracking-wide text-text-tertiary uppercase" data-graph-column={data.label}>
      <Handle type="target" position={Position.Left} className="!opacity-0" isConnectable={false} />
      {data.label}
    </div>
  );
});

/**
 * How far the label column slides right to stay at the canvas's left edge, in graph units:
 * none while the band's own left edge is on screen, never past the band's right end.
 */
export function pinnedLabelOffset(viewportX: number, zoom: number, bandX: number, bandWidth: number): number {
  const visibleLeft = -viewportX / zoom;
  return Math.max(0, Math.min(visibleLeft - bandX, bandWidth - LANE_LABEL_W));
}

export const LaneNode = memo(function LaneNode({ data, width, positionAbsoluteX }: NodeProps<LaneFlowNode>) {
  const bandWidth = width ?? LANE_LABEL_W;
  // A number per pan frame, so the label re-renders only while it is actually pinned.
  const offset = useStore(
    useCallback(
      (state: ReactFlowState) => pinnedLabelOffset(state.transform[0], state.transform[2], positionAbsoluteX, bandWidth),
      [positionAbsoluteX, bandWidth],
    ),
  );
  return (
    <div className="staple-lane" style={{ width, height: data.height }} data-graph-lane={data.label} data-lane-band={data.band === undefined ? undefined : data.band % 2}>
      {/* React Flow counts a node as measured once it has handles; a band joins nothing. */}
      <Handle type="target" position={Position.Left} className="!opacity-0" isConnectable={false} />
      <div className="staple-lane-label" style={{ width: LANE_LABEL_W, transform: offset > 0 ? `translateX(${offset}px)` : undefined }}>
        <span className="truncate text-label font-semibold text-foreground">{data.label}</span>
        <span className="truncate text-caption text-text-tertiary">{data.sub}</span>
        <span className="text-caption text-text-tertiary tabular-nums">{data.count}</span>
      </div>
    </div>
  );
});

export const CheckpointNode = memo(function CheckpointNode({ data }: NodeProps<CheckpointFlowNode>) {
  const map = useContext(MilestoneMap);
  const Tag = map ? "button" : "div";
  const pill = (
    <Tag
      type={map ? "button" : undefined}
      onClick={(event) => event.stopPropagation()}
      className="nodrag staple-rf-node staple-checkpoint-pill w-44 text-label"
      title={data.text}
      aria-label={`Checkpoint ${data.position}: ${data.text}, ${data.status === "met" ? "met" : data.status === "reverify" ? "to verify again" : "not met"}`}
      data-graph-checkpoint={data.position}
      data-checkpoint-status={data.status}
      {...presentationAttributes(data)}
    >
      <Handle type="target" position={Position.Left} className="!opacity-0" isConnectable={false} />
      <Goal
        aria-hidden
        className={cn(
          "size-3.5 shrink-0",
          data.status === "met" ? "text-[var(--status-task-done)]" : data.status === "reverify" ? "text-[var(--plain-tight-fg)]" : "text-text-tertiary",
        )}
      />
      <span className="shrink-0 text-caption text-text-tertiary tabular-nums">{data.position}</span>
      <span className="min-w-0 truncate">{data.text}</span>
    </Tag>
  );
  return map ? map.checkpoint(data, pill) : pill;
});
