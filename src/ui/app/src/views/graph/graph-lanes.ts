/**
 * A COORDINATED MILESTONE'S MAP: lanes by stream, stacked, and a Checkpoints column on the right
 * (DESIGN-SPEC §6.6). Only a milestone with two or more streams has lanes; a "verified with" edge
 * ending on a checkpoint is what brings the column. Every other canvas is drawn as it was.
 *
 * Pure over the canvas's laid-out nodes: the layout keeps every node's place left to right (so
 * dependencies still read left to right), and each lane is moved down below the one above it.
 * With no streams but a "verified with" edge, the nodes keep their places and only the column is
 * added. A node belongs to the lane of the member it is, or sits under; a node no lane claims (outside
 * work) goes in a last, unnamed lane. Each lane gets a 112px label column on the left; the
 * checkpoints are pills in a column after the rightmost node, in the milestone's order.
 */
import type { Edge, Node } from "@xyflow/react";
import { MarkerType } from "@xyflow/react";

export interface CanvasLane {
  id: string;
  label: string;
  /** Where the stream comes from: "workspace fds". */
  sub: string;
  /** The member identifiers that run in it. */
  members: readonly string[];
}

export interface CanvasCheckpoint {
  /** Ticket maps can show checkpoints from several milestones at once. */
  displayPosition?: number;
  position: number;
  text: string;
  status: "met" | "reverify" | "unmet";
}

export interface CanvasLanes {
  lanes: readonly CanvasLane[];
  checkpoints: readonly CanvasCheckpoint[];
  /** "Verified with": a ticket checked together with a checkpoint. Only these bring the column. */
  checkpointEdges: ReadonlyArray<{ from: string; checkpoint: number }>;
}

export interface LaneLabelData extends Record<string, unknown> {
  label: string;
  sub: string;
  count: number;
  height: number;
}

export interface CheckpointPillData extends Record<string, unknown> {
  position: number;
  text: string;
  status: CanvasCheckpoint["status"];
}

export const LANE_LABEL_W = 112;
const LANE_GAP = 48;
const LANE_PAD = 24;
const COLUMN_GAP = 96;
export const PILL_W = 176;
export const PILL_H = 36;
const PILL_GAP = 16;

export const laneNodeId = (lane: string) => `lane:${lane}`;
export const CHECKPOINTS_HEADING = "column:checkpoints";
const HEADING_H = 28;

export interface ColumnHeadingData extends Record<string, unknown> {
  label: string;
}

/** A lane band, the Checkpoints heading or a checkpoint pill: drawn on a coordinated milestone's Map, never a ticket. */
export function isLaneLayer(node: { type?: string }): boolean {
  return node.type === "lane" || node.type === "checkpoint" || node.type === "column";
}
export const checkpointNodeId = (position: number) => `checkpoint:${position}`;

/** The identifier a flow node stands for: a ticket's own, or an epic box's. */
function identifierOf(id: string): string {
  return id.startsWith("epic:") ? id.slice("epic:".length) : id;
}

/**
 * The lane of each identifier: a member's own lane, or the lane of the nearest ancestor that is a
 * member. `parentOf` is the graph's parent links (identifiers).
 */
export function laneOf(lanes: readonly CanvasLane[], parentOf: ReadonlyMap<string, string | null>): (identifier: string) => string | null {
  const memberLane = new Map<string, string>();
  for (const lane of lanes) for (const member of lane.members) if (!memberLane.has(member)) memberLane.set(member, lane.id);
  return (identifier) => {
    const seen = new Set<string>();
    let cursor: string | null = identifier;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const lane = memberLane.get(cursor);
      if (lane) return lane;
      cursor = parentOf.get(cursor) ?? null;
    }
    return null;
  };
}

const OTHER = "lane:other";

/** The canvas's nodes in lanes, with a label per lane and the Checkpoints column. Children of a box move with their box. */
export function arrangeInLanes<N extends Node>(nodes: readonly N[], spec: CanvasLanes, parentOf: ReadonlyMap<string, string | null>): Array<N | Node<LaneLabelData, "lane"> | Node<CheckpointPillData, "checkpoint"> | Node<ColumnHeadingData, "column">> {
  const top = nodes.filter((node) => !node.parentId);
  if (top.length === 0) return [...nodes];
  const find = laneOf(spec.lanes, parentOf);
  const order = [...spec.lanes.map((lane) => lane.id), OTHER];
  const byLane = new Map<string, N[]>(order.map((id) => [id, []]));
  for (const node of top) byLane.get(find(identifierOf(node.id)) ?? OTHER)!.push(node);

  const height = (node: Node) => (typeof node.height === "number" ? node.height : 62);
  const width = (node: Node) => (typeof node.width === "number" ? node.width : 208);
  const minX = Math.min(...top.map((node) => node.position.x));
  const maxX = Math.max(...top.map((node) => node.position.x + width(node)));
  // Banded, the label column starts at x 0, so it is on the canvas at its first, unfitted view.
  const shift = spec.lanes.length > 0 ? LANE_LABEL_W + LANE_PAD - minX : 0;
  const left = minX + shift - LANE_LABEL_W - LANE_PAD;

  const moved = new Map<string, { x: number; y: number }>();
  const labels: Array<Node<LaneLabelData, "lane">> = [];
  let y = 0;
  // No streams (a checkpoint edge alone brought the column): the nodes keep their places, unbanded.
  for (const id of spec.lanes.length > 0 ? order : []) {
    const members = byLane.get(id)!;
    if (members.length === 0) continue;
    const lane = spec.lanes.find((candidate) => candidate.id === id);
    const top0 = Math.min(...members.map((node) => node.position.y));
    const bottom = Math.max(...members.map((node) => node.position.y + height(node)));
    for (const node of members) moved.set(node.id, { x: node.position.x + shift, y: y + LANE_PAD + (node.position.y - top0) });
    const laneHeight = bottom - top0 + 2 * LANE_PAD;
    labels.push({
      id: laneNodeId(id),
      type: "lane",
      position: { x: left, y },
      data: { label: lane?.label ?? "Outside", sub: lane?.sub ?? "outside this milestone", count: members.length, height: laneHeight },
      width: maxX + shift - left + LANE_PAD,
      height: laneHeight,
      draggable: false,
      selectable: false,
      focusable: false,
      zIndex: -1,
    });
    y += laneHeight + LANE_GAP;
  }

  const pills: Array<Node<CheckpointPillData, "checkpoint"> | Node<ColumnHeadingData, "column">> = [];
  if (spec.checkpointEdges.length > 0) {
    const start = spec.lanes.length > 0 ? 0 : Math.min(...top.map((node) => node.position.y));
    pills.push({
      id: CHECKPOINTS_HEADING,
      type: "column",
      position: { x: maxX + shift + COLUMN_GAP, y: start },
      data: { label: "Checkpoints" },
      width: PILL_W,
      height: HEADING_H,
      draggable: false,
      selectable: false,
      focusable: false,
    });
    spec.checkpoints.forEach((checkpoint, index) => {
      pills.push({
        id: checkpointNodeId(checkpoint.position),
        type: "checkpoint",
        position: { x: maxX + shift + COLUMN_GAP, y: start + HEADING_H + index * (PILL_H + PILL_GAP) },
        data: { position: checkpoint.displayPosition ?? checkpoint.position, text: checkpoint.text, status: checkpoint.status },
        width: PILL_W,
        height: PILL_H,
        draggable: false,
        selectable: false,
      });
    });
  }

  return [...labels, ...nodes.map((node) => (moved.has(node.id) ? { ...node, position: moved.get(node.id)! } : node)), ...pills];
}

/** The canvas and its text alternative must agree about epic boxes and hidden endpoints. */
export function visibleCheckpointEdges(spec: CanvasLanes, present: ReadonlySet<string>) {
  const positions = new Set(spec.checkpoints.map(checkpoint => checkpoint.position));
  return spec.checkpointEdges.flatMap(edge => {
    const source = present.has(edge.from) ? edge.from : "epic:" + edge.from;
    return present.has(source) && positions.has(edge.checkpoint) ? [{ ...edge, source }] : [];
  });
}

/** The "verified with" edges, dashed 5 4 and ending on their checkpoint pill, for the nodes the canvas has. */
export function checkpointFlowEdges(spec: CanvasLanes, present: ReadonlySet<string>): Edge[] {
  return visibleCheckpointEdges(spec, present)
    .map((edge, index) => ({
      id: `${edge.source}~>${checkpointNodeId(edge.checkpoint)}#${index}`,
      source: edge.source,
      target: checkpointNodeId(edge.checkpoint),
      type: "smoothstep",
      className: "staple-rf-edge verified",
      style: { strokeDasharray: "5 4" },
      markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 },
      data: { kind: "verified" },
    }));
}
