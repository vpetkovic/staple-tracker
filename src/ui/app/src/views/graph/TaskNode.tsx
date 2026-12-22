import { MapSpeculative, MapUsage } from "./MilestoneMap";
/**
 * One ticket on the canvas, in the ONE card grammar both workflows share (STA-789).
 *
 * The card says status with the status icon, as the task list does, then the number, then two
 * lines of title. The 3px accent stripe and the status dot of the old grammar are gone: legacy
 * and unified now differ only in what a line style means, never in what a card looks like.
 *
 * STATE IS ATTRIBUTES, STRENGTH IS CSS. The card carries what it is (`data-done`,
 * `data-outside`, `data-planned`, `data-ready`, `data-graph-depth`) and how strongly it is
 * drawn right now (`data-graph-state="rest|lit|origin|dim"`, `data-graph-selected`).
 * `styles/graph.css` is the only place a strength is written; nothing here sets an opacity.
 * Engineering may also put the same attributes on React Flow's wrapper; the stylesheet reads
 * either.
 *
 * WHY IT IS NOT `IssueCard`. That card takes an `Issue` (priority, assignee, a dozen fields
 * the graph endpoint does not return) and it is a `<button>`, which cannot be the drag handle
 * of a React Flow node without fighting it for the pointer.
 *
 * FIXED SIZE, AND IT MATTERS. dagre packs ranks using the box sizes it was given
 * (NODE_W/NODE_H in graph-layout.ts), so a card allowed to grow to its content would overlap
 * its neighbours no matter how good the arrangement is. Hence the truncation.
 */
import { memo } from "react";
import { Handle, Position, type NodeProps, type Node } from "@xyflow/react";
import { StaleClaimBadge } from "@/components/StaleClaimBadge";
import { StatusIcon } from "@/components/task-list/StatusIcon";
import { isStaleClaim } from "@/lib/claim";
import { isResolvedStatus, statusCategory } from "@/lib/settings";
import type { GraphNode } from "@/lib/types";
import type { GraphNodePresentation } from "./graph-contract";
import { NODE_H, NODE_W } from "./graph-layout";

/**
 * The fields every node carries before the emphasis model existed. Still accepted so a caller
 * that has not moved to `GraphNodePresentation` draws the same thing: `focused` reads as
 * origin and `dim` as stepped back.
 */
export interface LegacyEmphasis {
  /** Outside the asked-about chain: step back. Superseded by `emphasis: "dim"`. */
  dim?: boolean;
  /** The node the chain is traced FROM. Superseded by `emphasis: "origin"`. */
  focused?: boolean;
}

export interface TaskNodeData extends GraphNodePresentation, LegacyEmphasis, Record<string, unknown> {
  node: GraphNode;
  /** Hub mode: the node wears its workspace's tile, as every other view names a workspace. */
  showWorkspace: boolean;
  /**
   * The unified workflow (design/web-ui.md, Graph): planned rows, nodes outside the page's
   * scope, and the workspace tile on a node that is not the page's (`home`; null on All
   * workspaces, where every node wears one). The card itself is the same either way.
   */
  unified?: true;
  home?: string | null;
}

export type TaskFlowNode = Node<TaskNodeData, "task">;

/** The attributes `styles/graph.css` reads, from a node's presentation. Shared by every card. */
export function presentationAttributes(data: GraphNodePresentation & LegacyEmphasis, facts: { done?: boolean; outside?: boolean; planned?: boolean } = {}) {
  const state = data.emphasis ?? (data.focused ? "origin" : data.dim ? "dim" : undefined);
  const done = data.done ?? facts.done ?? false;
  const outside = data.outside ?? facts.outside ?? false;
  const planned = data.planned ?? facts.planned ?? false;
  return {
    "data-graph-state": state,
    "data-graph-selected": data.selected ? "" : undefined,
    "data-graph-depth": data.depth,
    "data-ready": data.ready ? "" : undefined,
    "data-done": done ? "" : undefined,
    "data-outside": outside ? "" : undefined,
    "data-planned": planned ? "" : undefined,
  };
}

/**
 * `memo` is load-bearing. The nodes array is rebuilt on every emphasis change and on every
 * 1.5s poll; with memo, and with object identity kept for nodes whose data did not change,
 * only the cards whose state changed re-render.
 */
export const TaskNode = memo(function TaskNode({ data }: NodeProps<TaskFlowNode>) {
  const { node, showWorkspace, unified, home } = data;
  const stale = isStaleClaim(node.claim);
  const planned = data.planned ?? node.planned === true;
  // Outside is a scoped graph's fact, and only the unified workflow draws scoped graphs.
  const outside = data.outside ?? (unified ? node.outside === true : false);
  const tile = unified ? home === null || home === undefined || node.workspace !== home : showWorkspace;
  const label = planned ? plannedKey(node) : node.id;

  return (
    <div
      data-status={node.status}
      data-status-category={statusCategory(node.status)}
      data-issue={node.id}
      data-grammar={unified ? "" : undefined}
      {...presentationAttributes(data, { done: isResolvedStatus(node.status), outside, planned })}
      style={{ width: NODE_W, height: NODE_H }}
      className="staple-rf-node"
    >
      {/*
        Handles are what React Flow attaches edges to: Left/Right because the arrangement is
        LR. `opacity-0`: they are anchor points, not affordances; nothing is connectable by
        hand, dependencies are a store write.
      */}
      <Handle type="target" position={Position.Left} isConnectable={false} className="!opacity-0" />
      <Handle type="source" position={Position.Right} isConnectable={false} className="!opacity-0" />

      <div className="staple-node-meta">
        {planned ? (
          <span aria-hidden data-planned-ring className="size-[13px] shrink-0 rounded-full border border-dashed border-text-tertiary" />
        ) : (
          <StatusIcon status={node.status} className="size-[13px] shrink-0" />
        )}
        <span className="staple-node-id">{label}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {planned ? (
            <span className="staple-node-tag">planned{node.estimate ? ` · ${node.estimate}` : ""}</span>
          ) : outside ? (
            <span className="staple-node-tag">outside</span>
          ) : null}
          <span className="staple-node-ready">Ready</span>
          {tile ? <NodeWorkspaceTile node={node} /> : null}
          <MapSpeculative node={node} />
          <MapUsage node={node} />
        </span>
      </div>
      {/* Two lines, hard-clamped. See the fixed-size note at the top of the file. */}
      <div className="staple-node-title">{node.title}</div>
      {/* Mid zoom: status and number at a constant size on screen (graph.css §7). */}
      <div className="staple-node-big" aria-hidden>
        {planned ? null : <StatusIcon status={node.status} className="size-3 shrink-0" />}
        {label}
      </div>
      {/*
        Only when the payload carried a claim past the silence threshold; /api/graph sends no
        claim today, so this is dormant. The ticket asked for the state, not a fake of it.
      */}
      {stale && node.claim ? <StaleClaimBadge claim={node.claim} className="staple-node-extra mt-0.5" /> : null}
    </div>
  );
});

/** A planned row's label: the row's key, not the record's identifier it is filed under (`APP-3/U4` reads `U4`). */
export function plannedKey(node: Pick<GraphNode, "id" | "parent">): string {
  return node.parent && node.id.startsWith(`${node.parent}/`) ? node.id.slice(node.parent.length + 1) : node.id;
}

/** A workspace's tile on a card: the first letter of its identifiers' prefix, as the switcher draws it. */
export function NodeWorkspaceTile({ node }: { node: Pick<GraphNode, "id" | "workspace"> }) {
  const letter = (node.id.match(/^[A-Za-z]/)?.[0] ?? node.workspace.slice(0, 1)).toUpperCase();
  return (
    <span
      title={node.workspace}
      aria-label={`in ${node.workspace}`}
      data-node-tile={node.workspace}
      className="flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-foreground font-sans text-[9px] leading-none font-semibold text-background"
    >
      {letter}
    </span>
  );
}

/** The map React Flow wants. Defined once, module-level, so it is referentially stable. */
export const nodeTypes = { task: TaskNode };
