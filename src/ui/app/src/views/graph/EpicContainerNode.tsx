import { MapUsage } from "./MilestoneMap";
/**
 * An EXPANDED epic, as a box its work is drawn inside — O4c (STA-135), redrawn for STA-789.
 *
 * ── A box is a place, not a card ─────────────────────────────────────────────────────
 *
 * `ClusterNode` is this epic collapsed; this is the same epic open, and they share an id so
 * collapsing swaps one for the other in place. The box is OPAQUE, in one of two tints that
 * alternate by depth, so an arrow passing behind it never shows through and a card stepping
 * back inside it can take the box's tint as its own fill (graph.css §3, §5).
 *
 * ── The children are NOT inside this DOM ─────────────────────────────────────────────
 *
 * React Flow renders sub-flow children as SIBLINGS of the parent, offset by its position.
 * Three consequences, each of which looks like a bug from outside:
 *
 *   1. Nothing here can be laid out around the members. The header is a CONSTANT height
 *      inside `CONTAINER_HEADER_H`, which `graph-layout.ts` insets the contents by.
 *   2. Stepping this box back does not step its contents back; they are separate nodes with
 *      their own state. A box steps back only when everything inside it has.
 *   3. The BODY takes no pointer. An open epic can cover most of the canvas, and a body that
 *      took the pointer would mean no panning over it and a hover on empty space inside it
 *      lighting the whole box. So only `.staple-epic-header` opts in: it is the drag handle,
 *      the click target and the only part that reports pointer enter and leave
 *      (`EpicHeaderHandlers`). Its events still bubble to React Flow's node handlers unless a
 *      handler stops them.
 */
import { memo, useCallback, type CSSProperties } from "react";
import { Handle, Position, useStore, type NodeProps, type Node, type ReactFlowState } from "@xyflow/react";
import { ChevronDown } from "lucide-react";
import { KindGlyph } from "@/components/task-list";
import { isResolvedStatus } from "@/lib/settings";
import type { IssueKind } from "@/lib/types";
import type { EpicHeaderHandlers, GraphNodePresentation } from "./graph-contract";
import { EpicProgress } from "./EpicProgress";
import type { EpicSummary } from "./graph-clusters";
import { CONTAINER_HEADER_H } from "./graph-layout";
import { presentationAttributes, type LegacyEmphasis } from "./TaskNode";

export interface EpicContainerNodeData extends GraphNodePresentation, EpicHeaderHandlers, LegacyEmphasis, Record<string, unknown> {
  epic: EpicSummary;
  /** Hub mode prefixes the identifier with its workspace, as every other view does. */
  showWorkspace: boolean;
  /** The measured box, from `compoundLayout`. Declared, never inferred. */
  width: number;
  height: number;
  /** Collapse this epic back to a super-node. The mirror of ClusterNode's `onExpand`. */
  onCollapse: (epic: string) => void;
  /** Drawn in the unified workflow's grammar; `home` is the page's workspace (null: All workspaces). */
  unified?: true;
  home?: string | null;
  /**
   * Something inside this box is lit, origin or selected while the canvas traces: the box keeps
   * its strength while the rest of the canvas steps back (`data-graph-has-lit`, graph.css §5).
   */
  hasLit?: boolean;
}

export type EpicContainerFlowNode = Node<EpicContainerNodeData, "container">;

/** A frame label is drawn at far zoom only where its box is at least this wide on screen (spec §3). */
export const FRAME_LABEL_MIN_PX = 96;
/**
 * ...and only where the header strip it is drawn in is at least this tall on screen. The label
 * lives in the strip the layout keeps clear above the first row (`CONTAINER_HEADER_H`), so no
 * card ever covers it; under this height its type would be too small to read (graph.css §7).
 */
export const FRAME_LABEL_MIN_STRIP_PX = 10;

/**
 * The kind mark: the SHARED glyph (R5e, STA-185), resolving the workspace's configured
 * appearance like every other surface, at EpicPicker's 14px so the popover and the canvas
 * agree. `data-epic-kind` survives as its own attribute for the canvas tests.
 */
function EpicKindMark({ kind }: { kind?: IssueKind }) {
  return (
    <span className="inline-flex shrink-0 text-text-tertiary" data-epic-kind={kind ?? "epic"}>
      <KindGlyph kind={kind ?? "epic"} size={14} labelled={false} />
    </span>
  );
}

export const EpicContainerNode = memo(function EpicContainerNode({ id, data }: NodeProps<EpicContainerFlowNode>) {
  const { epic, showWorkspace, width, height, onCollapse } = data;
  // Re-renders only when the answer flips, not on every pan or zoom frame.
  const labelFits = useStore(useCallback((state: ReactFlowState) => {
    const zoom = state.transform[2];
    return zoom * width >= FRAME_LABEL_MIN_PX && zoom * CONTAINER_HEADER_H >= FRAME_LABEL_MIN_STRIP_PX;
  }, [width]));
  const number = `${showWorkspace ? `${epic.workspace} · ` : ""}${epic.id}`;

  return (
    <div
      data-status={epic.status}
      data-issue={epic.id}
      data-container={epic.id}
      data-graph-label-fits={labelFits ? "" : undefined}
      data-graph-has-lit={data.hasLit ? "" : undefined}
      {...presentationAttributes(data, { done: isResolvedStatus(epic.status) })}
      style={{ width, height, "--graph-header": CONTAINER_HEADER_H } as CSSProperties}
      className="staple-epic-container"
    >
      {/*
        Handles sit on the box edge: when the far side is collapsed, one arrow lands HERE
        rather than nine landing on nine cards inside. Left/Right because the arrangement is LR.
      */}
      <Handle type="target" position={Position.Left} isConnectable={false} className="!opacity-0" />
      <Handle type="source" position={Position.Right} isConnectable={false} className="!opacity-0" />

      <div
        className="staple-epic-header"
        onPointerEnter={data.onHeaderPointerEnter ? (event) => data.onHeaderPointerEnter?.(id, event) : undefined}
        onPointerLeave={data.onHeaderPointerLeave ? (event) => data.onHeaderPointerLeave?.(id, event) : undefined}
        onClick={data.onHeaderClick ? (event) => data.onHeaderClick?.(id, event) : undefined}
        onDoubleClick={data.onHeaderDoubleClick ? (event) => data.onHeaderDoubleClick?.(id, event) : undefined}
      >
        <button
          type="button"
          // nodrag: a press on the chevron must not become a drag of the whole box.
          // stopPropagation: it must not ALSO reach the header's or the node's click.
          // Touch: the house 44px rule would push the title out of this fixed header, so the
          // button keeps its drawn size and a ::before carries the target.
          // One tab stop per canvas (spec §4): the canvas's keyboard walk reaches a box, not its
          // chevron, so opening every epic adds no tab stops.
          tabIndex={-1}
          className="staple-epic-chevron nodrag pointer-coarse:min-h-0! before:absolute before:-inset-3.5 before:content-['']"
          aria-label={`collapse ${epic.id}`}
          title="Collapse"
          onClick={(event) => {
            event.stopPropagation();
            onCollapse(epic.id);
          }}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <ChevronDown className="size-3.5" aria-hidden />
        </button>
        <EpicKindMark kind={epic.kind} />
        <span className="staple-epic-id">{number}</span>
        <span className="staple-epic-title">{epic.title}</span>
        <MapUsage node={epic} />
        <EpicProgress resolved={epic.resolved} total={epic.total} />
      </div>

      {/* Mid and far zoom: the header becomes this frame label, at a constant size on screen. */}
      <div className="staple-epic-label" aria-hidden>
        <span className="staple-epic-id">{number}</span>
        {epic.title}
        <span className="staple-epic-count">
          {epic.resolved}/{epic.total}
        </span>
      </div>
    </div>
  );
});
