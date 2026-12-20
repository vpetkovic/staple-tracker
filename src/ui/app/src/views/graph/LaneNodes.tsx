/**
 * A coordinated milestone's Map (graph-lanes.ts): a stream's lane, drawn behind its nodes as a
 * band with its 112px label column, and a checkpoint, a pill in the Checkpoints column that
 * "verified with" edges end on. A milestone pill opens its checkpoint without selecting a ticket.
 */
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { Goal } from "lucide-react";
import { MilestoneMap } from "./MilestoneMap";
import { memo, useContext } from "react";
import { cn } from "@/lib/utils";
import { LANE_LABEL_W, type CheckpointPillData, type ColumnHeadingData, type LaneLabelData } from "./graph-lanes";

export type LaneFlowNode = Node<LaneLabelData, "lane">;
export type CheckpointFlowNode = Node<CheckpointPillData, "checkpoint">;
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

export const LaneNode = memo(function LaneNode({ data, width }: NodeProps<LaneFlowNode>) {
  return (
    <div className="pointer-events-none h-full border-t border-border" style={{ width, height: data.height }} data-graph-lane={data.label}>
      {/* React Flow counts a node as measured once it has handles; a band joins nothing. */}
      <Handle type="target" position={Position.Left} className="!opacity-0" isConnectable={false} />
      <div className="flex h-full flex-col gap-0.5 border-r border-border px-2 py-2" style={{ width: LANE_LABEL_W }}>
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
      onClick={event => event.stopPropagation()}
      className={cn(
        "nodrag flex h-9 w-44 items-center gap-2 rounded-full border bg-card px-3 text-label",
        data.status === "reverify" && "border-[var(--plain-tight-border)]",
      )}
      title={data.text}
      aria-label={`Checkpoint ${data.position}: ${data.text}, ${data.status === "met" ? "met" : data.status === "reverify" ? "to verify again" : "not met"}`}
      data-graph-checkpoint={data.position}
      data-checkpoint-status={data.status}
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
