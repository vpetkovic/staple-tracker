/**
 * A coordinated milestone's Map (graph-lanes.ts): a stream's lane, drawn behind its nodes as a
 * band with its 112px label column, and a checkpoint, a pill in the Checkpoints column that
 * "verified with" edges end on. Neither is a ticket: neither opens, drags or takes a selection.
 */
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { memo } from "react";
import { cn } from "@/lib/utils";
import { LANE_LABEL_W, type CheckpointPillData, type LaneLabelData } from "./graph-lanes";

export type LaneFlowNode = Node<LaneLabelData, "lane">;
export type CheckpointFlowNode = Node<CheckpointPillData, "checkpoint">;

export const LaneNode = memo(function LaneNode({ data, width }: NodeProps<LaneFlowNode>) {
  return (
    <div className="pointer-events-none h-full border-t border-border" style={{ width, height: data.height }} data-graph-lane={data.label}>
      <div className="flex h-full flex-col gap-0.5 border-r border-border px-2 py-2" style={{ width: LANE_LABEL_W }}>
        <span className="truncate text-label font-semibold text-foreground">{data.label}</span>
        <span className="truncate text-caption text-text-tertiary">{data.sub}</span>
        <span className="text-caption text-text-tertiary tabular-nums">{data.count}</span>
      </div>
    </div>
  );
});

export const CheckpointNode = memo(function CheckpointNode({ data }: NodeProps<CheckpointFlowNode>) {
  return (
    <div
      className={cn(
        "flex h-9 w-44 items-center gap-2 rounded-full border bg-card px-3 text-label",
        data.status === "reverify" && "border-[var(--plain-tight-border)]",
      )}
      title={data.text}
      data-graph-checkpoint={data.position}
      data-checkpoint-status={data.status}
    >
      <Handle type="target" position={Position.Left} className="!opacity-0" isConnectable={false} />
      <span
        aria-hidden
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-full border text-[9px] font-semibold",
          data.status === "met" && "border-transparent bg-[var(--status-task-done)] text-background",
          data.status === "reverify" && "border-[var(--plain-tight-fg)] text-[var(--plain-tight-fg)]",
          data.status === "unmet" && "text-text-tertiary",
        )}
      >
        {data.status === "met" ? "✓" : data.position}
      </span>
      <span className="min-w-0 truncate">{data.text}</span>
    </div>
  );
});
