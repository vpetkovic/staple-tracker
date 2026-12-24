/**
 * ONE CANVAS, TWO VIEWS — O2c (STA-155).
 *
 * Everything between "here is a graph" and "here are the arrays React Flow renders":
 * boxes around expanded epics, arrows re-pointed at those boxes, the dim set, and the
 * two typed lists themselves. It was inline in GraphView until the Relations tab needed
 * the same picture scoped to one ticket, and the first attempt at that tab (O2b) built a
 * parallel pipeline instead — its own layout, its own node wrapper, dependencies running
 * DOWN the page while the graph runs them ACROSS it. Two canvases in one app that
 * disagree about which way an arrow means "before" is the bug this file exists to make
 * impossible: there is now one derivation, and both views are callers of it.
 *
 * ── What is deliberately NOT here ────────────────────────────────────────────────────
 *
 * Which tickets are on the canvas at all — the epic filter, the collapse set, the done
 * modes, the global filter — is GraphView's question and stays there. This module starts
 * where those have already had their say (`visible` and `bridged`), because that is
 * exactly the point where the two views converge: the tab reaches the same shape by a
 * completely different route (one ticket's relatives, nothing collapsed) and from here
 * on the code cannot tell them apart. Positions are not here either; they are STATE in
 * the graph view (drag, storage, `relayout`) and a pure function of the shape in the tab,
 * and folding two lifetimes into one signature would serve neither.
 *
 * No React. `MarkerType` and the `Edge`/`Node` types are the only things imported from
 * @xyflow/react, and `GraphFlowNode` comes in as a type, so nothing here renders.
 */
import { MarkerType, Position, type Edge } from "@xyflow/react";
import { buildLineageIndex, edgeKey, type LineageIndex } from "@/lib/graph-lineage";
import type { GraphEdge, GraphEdgeKind, GraphNode } from "@/lib/types";
import {
  boundaryEdges,
  collapseGraph,
  containerize,
  dimContainers,
  isResolved,
  summarizeEpics,
  type CanvasEdge,
  type CanvasNode,
  type Containment,
  type EpicSummary,
} from "./graph-clusters";
import {
  MIN_CONTAINER_H,
  MIN_CONTAINER_W,
  NODE_H,
  NODE_W,
  graphSignature,
  type CompoundNode,
  type LayoutEdge,
  type Size,
  type XY,
} from "./graph-layout";
import { bridgeResolved, type BridgedEdge, type Emphasis } from "./graph-planning";
import type { EpicHeaderHandlers, GraphEmphasisState, GraphLod, GraphRelationItem, GraphSelectionInfo } from "./graph-contract";
import { membersOf, traceLookup, type TraceLookup, type GraphEmphasis, type Presentation } from "./graph-emphasis";
import type { GraphFlowNode } from "./node-types";

/** Nothing is collapsed and nothing is hidden. Frozen so a caller cannot make it lie. */
const NONE: ReadonlySet<string> = new Set<string>();

/**
 * An arrow as drawn, with what it stands for folded back in.
 *
 * `boundaryEdges` hands back INDICES rather than edges so that it never has to learn
 * about `cross`, `count` or bridging; this is where those come back together, and the
 * three rules are the ones `collapseGraph` already established for bundling, restated
 * for a bundle that formed at a box's edge instead of inside a super-node:
 *
 *   `cross` is ALL-of — dashed promises "this crosses workspaces", and one crossing
 *     contributor in nine must not be allowed to make that promise false.
 *   `derived` is ALL-of — dotted means "inferred, because what was really here is
 *     hidden", so a bundle holding one real dependency is drawn as a real one.
 *   `count` SUMS, over the real dependencies only. A bridged edge has no count: it says
 *     "there is a path", not "there are n of them".
 *
 * For an ordinary unbundled arrow every rule reduces to what it said before O4c, which
 * is the case that must not change.
 */
export interface CanvasLink {
  from: string;
  to: string;
  derived: boolean;
  cross: boolean;
  count: number;
  /** What the arrow holds, when the payload named it (a scoped graph); see `CanvasEdge.kind`. */
  kind?: GraphEdgeKind;
  /** Every edge it stands for is a planned row's depends-on. */
  planned?: true;
  /** One edge it stands for is behind its source. */
  behind?: { at: string; source: string };
  /** One edge it stands for may be behind: a dashed neutral pill (`v1.20 → v1.21 draft`). */
  draft?: string;
  /** A lone current contract line's revision (`r2`). */
  revision?: string;
}

/** The canvas, derived once. Every field is a pure function of the same four inputs. */
export interface CanvasShape {
  /** In RENDER ORDER: every box before the things drawn inside it. React Flow requires it. */
  nodes: CanvasNode[];
  containment: Containment;
  links: CanvasLink[];
  /** What dagre and the lineage index work on: post-collapse, post-bridge, post-box. */
  pairs: LayoutEdge[];
  /** The canvas as the LAYOUT sees it: an id, the box it is in, and whether it is one. */
  compound: CompoundNode[];
  /**
   * A content signature over the FINAL lists. The collapse set, the done mode and
   * containment are all folded in for free, because each of them changes which ids,
   * which parents or which edge pairs exist. Title and status are excluded on purpose:
   * a ticket moving to in_progress must re-tint WITHOUT relocating.
   */
  signature: string;
}

/**
 * The grammar fields of an arrow, from the edges it stands for: a kind they share (else Blocks),
 * planned when all are, behind when one is. Nothing when none of them carried a kind, so the
 * whole graph's arrows stay exactly what they were.
 */
function linkGrammar(edges: readonly CanvasEdge[]): Pick<CanvasLink, "kind" | "planned" | "behind" | "draft" | "revision"> {
  const kinds = new Set(edges.map((edge) => edge.kind));
  if (kinds.size === 1 && kinds.has(undefined)) return {};
  const kind = kinds.size === 1 ? [...kinds][0] : "blocks";
  const behind = edges.find((edge) => edge.behind)?.behind;
  const draft = edges.find((edge) => edge.draft)?.draft;
  const revision = edges.length === 1 ? edges[0]!.revision : undefined;
  return {
    kind: kind ?? "blocks",
    ...(edges.every((edge) => edge.planned) ? { planned: true as const } : {}),
    ...(behind ? { behind } : {}),
    ...(!behind && draft ? { draft } : {}),
    ...(!behind && !draft && revision ? { revision } : {}),
  };
}

/**
 * Boxes, boundary arrows, and the two projections the layout needs.
 *
 * CONTAINMENT LAST, AND THAT ORDER IS THE FEATURE'S WHOLE BLAST RADIUS. Everything the
 * callers do upstream of this — the epic filter, collapsing, the global filter,
 * `bridgeResolved` — still sees the flat ticket graph it was written against, so none of
 * it had to learn what a container is. What containment changes is only which box a node
 * is drawn INSIDE and where an arrow lands.
 */
export function canvasShape(
  visible: readonly CanvasNode[],
  bridged: readonly BridgedEdge<CanvasEdge>[],
  epics: readonly EpicSummary[],
  collapsed: ReadonlySet<string>,
): CanvasShape {
  const containment = containerize(visible, epics, collapsed);
  const nodes = containment.nodes;

  const links = boundaryEdges(bridged, containment, collapsed).map((arrow): CanvasLink => {
    const sources = arrow.sources.map((index) => bridged[index]!);
    return {
      from: arrow.from,
      to: arrow.to,
      derived: sources.every((source) => source.derived),
      cross: sources.every((source) => !source.derived && source.edge.cross),
      count: sources.reduce((total, source) => total + (source.derived ? 0 : source.edge.count), 0),
      ...linkGrammar(sources.map((source) => source.edge)),
    };
  });

  const pairs = links.map(({ from, to }) => ({ from, to }));
  const compound = nodes.map(
    (node): CompoundNode => ({
      id: node.id,
      parent: containment.parentOf.get(node.id) ?? null,
      container: node.kind === "container",
    }),
  );

  return { nodes, containment, links, pairs, compound, signature: graphSignature(compound, pairs) };
}

/**
 * The same canvas for a sub-graph with EVERY epic expanded — O2c (STA-155).
 *
 * What the Relations tab hands `relationContext(graph, ref).graph` to. Three of the four
 * stages the graph view runs are degenerate here and stated as such rather than skipped:
 * nothing is collapsed (the point of the tab is to show the tree, not to fold it),
 * nothing is hidden (the box set was already narrowed to the focus's relatives, so there
 * is nothing left to filter), and therefore nothing is bridged.
 *
 * THE ARGUMENT IS BLOCKS EDGES ONLY, and that is the whole answer to "why does the tab
 * flow left to right now". Parent/child is expressed as NESTING — `summarizeEpics` reads
 * `GraphNode.parent`, `containerize` turns each parent into a box around its children —
 * so the only edges the layout ever ranks are dependencies, and `compoundLayout` ranks
 * those `rankdir: LR` exactly as it does on the big canvas. The old tab fed both
 * relations to one layout as edges and had to invent a second axis to keep them apart.
 *
 * A caller passing a graph that carries no `parent` (hub mode's payload, on some servers)
 * gets no epics, no containers and a flat LR dependency graph — the identical degradation
 * the graph view already has, which is the reason both go through this one function.
 */
export function expandedCanvasShape(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): CanvasShape {
  // Both lists are the same: on a sub-graph every node is drawn, so "what exists" and
  // "what is on the canvas" — the two lists summarizeEpics deliberately keeps apart —
  // are the same list here, and saying so is more honest than passing a narrower one.
  const epics = summarizeEpics(nodes, nodes);
  const canvas = collapseGraph(nodes, edges, epics, NONE);
  return canvasShape(canvas.nodes, bridgeResolved(canvas.edges, NONE), epics, NONE);
}

/**
 * Who is faded back — with boxes given the benefit of the doubt.
 *
 * `dimContainers` is the whole rule: React Flow draws a box's members as SIBLINGS of the
 * box, not inside it, so dimming a box does not dim what it holds. A dimmed outline
 * around bright cards reads as a rendering fault, so a box is background only when
 * everything in it is.
 *
 * `emphasis === null` means nothing was asked, which must dim NOTHING — the contract G1
 * established and every mode has inherited since.
 */
export function canvasDimmed(
  nodes: readonly CanvasNode[],
  containment: Containment,
  emphasis: Emphasis | null,
): Set<string> {
  if (!emphasis) return new Set<string>();
  const base = new Set(nodes.filter((node) => !emphasis.nodes.has(node.id)).map((node) => node.id));
  return dimContainers(nodes, containment.parentOf, base);
}

export interface CanvasFlowNodeOptions {
  nodes: readonly CanvasNode[];
  containment: Containment;
  /** Container-relative for anything inside a box — React Flow's sub-flow convention. */
  positions: Record<string, XY>;
  /** Container boxes. A node with no entry is a card at NODE_W x NODE_H. */
  sizes: Record<string, Size>;
  dimmed?: ReadonlySet<string>;
  faded?: ReadonlySet<string> | null;
  focus?: string | null;
  headerHandlers?: EpicHeaderHandlers;
  /** Hub mode prefixes every identifier with its workspace, as every other view does. */
  showWorkspace: boolean;
  onExpand: (epic: string) => void;
  onCollapse: (epic: string) => void;
  /**
   * `false` pins every box. Omitted leaves React Flow's default, which is what the graph
   * view wants — a canvas you arrange. A read-only canvas states it.
   */
  draggable?: boolean;
  /** An extra class on React Flow's node wrapper. The Relations tab tints blockers with it. */
  classNameFor?: (node: CanvasNode) => string | undefined;
  /**
   * The unified workflow's grammar (design/web-ui.md, Graph): a card names its workspace with a
   * tile rather than a prefix, and a planned or outside node is drawn as one. `home` is the
   * workspace the page is on, whose nodes wear no tile; null on All workspaces, where every node
   * wears one. Absent, the cards are drawn as they always were.
   */
  unified?: { home: string | null };
}

/** Fixed geometry keeps even offscreen endpoints available to the edge renderer. */
export function graphHandles(width: number, height: number) {
  return [
    { type: "target" as const, position: Position.Left, x: 0, y: height / 2, width: 0, height: 0 },
    { type: "source" as const, position: Position.Right, x: width, y: height / 2, width: 0, height: 0 },
  ];
}

function flowNode(options: CanvasFlowNodeOptions, node: CanvasNode, facts: Presentation, keyboard: boolean, hasLit = false): GraphFlowNode {
  const { containment, sizes, positions, showWorkspace, unified, draggable, headerHandlers } = options;
  const { emphasis, depth, selected, ready, done } = facts;
  const parentId = containment.parentOf.get(node.id);
  const record = node.kind === "task" ? node.task : node.epic;
  const measured = node.kind === "container"
    ? sizes[node.id] ?? { width: MIN_CONTAINER_W, height: MIN_CONTAINER_H }
    : { width: NODE_W, height: NODE_H };
  const domAttributes = {
    "data-graph-state": emphasis, "data-graph-depth": depth,
    "data-graph-selected": selected ? "" : undefined,
    "data-graph-keyboard": keyboard ? "" : undefined,
    "data-graph-has-lit": hasLit ? "" : undefined,
    "data-done": done ? "" : undefined,
    "data-ready": ready ? "" : undefined,
    "aria-current": selected || undefined,
  };
  const box = {
    id: node.id, position: positions[node.id] ?? { x: 0, y: 0 },
    ...measured, measured, handles: graphHandles(measured.width, measured.height),
    parentId, extent: parentId ? ("parent" as const) : undefined,
    focusable: false, connectable: false, draggable,
    ariaRole: "group" as const, ariaLabel: [record.id, record.title, record.status.replaceAll("_", " ")].join(", "),
    zIndex: node.kind === "container" ? -1 : 10,
    domAttributes,
    className: [options.classNameFor?.(node), `staple-state-${emphasis}`, `staple-depth-${depth}`,
      selected && "staple-selected", keyboard && "staple-keyboard"].filter(Boolean).join(" "),
  };
  const common = {
    ...facts, showWorkspace, dim: emphasis === "dim", focused: emphasis === "origin",
    ...(unified ? { unified: true as const, home: unified.home } : {}),
  };
  if (node.kind === "cluster") {
    return { ...box, type: "cluster", data: { ...common, epic: node.epic, onExpand: options.onExpand } };
  }
  if (node.kind === "container") {
    return {
      ...box, type: "container", style: { pointerEvents: "none" }, dragHandle: ".staple-epic-header",
      data: { ...common, ...measured, ...headerHandlers, epic: node.epic, onCollapse: options.onCollapse },
    };
  }
  return { ...box, type: "task", data: { ...common, node: node.task } };
}

export function canvasFlowNodes(options: CanvasFlowNodeOptions): GraphFlowNode[] {
  const depth = new Map<string, number>();
  return options.nodes.map((node) => {
    const parent = options.containment.parentOf.get(node.id);
    const level = parent ? Math.min(2, (depth.get(parent) ?? 0) + 1) : 0;
    depth.set(node.id, level);
    return flowNode(options, node, {
      emphasis: options.focus === node.id ? "origin" : options.dimmed?.has(node.id) ? "dim" : "rest",
      depth: level as Presentation["depth"], selected: false, ready: false,
      done: !!options.faded?.has(node.id) || isResolved(node.kind === "task" ? node.task.status : node.epic.status),
      outside: node.kind === "task" && !!node.task.outside, planned: node.kind === "task" && !!node.task.planned,
    }, false);
  });
}

export function canvasFlowEdges(links: readonly CanvasLink[], emphasis: Emphasis | null, grammar: "legacy" | "unified" = "legacy"): Edge[] {
  return links.map((link, i) => flowEdge(link, i, !emphasis ? "rest" : emphasis.edges.has(edgeKey(link.from, link.to)) ? "lit" : "dim", grammar));
}

/**
 * The pill on an arrow, in the grammar: `r1 → r2` behind, `v1.20 → v1.21 draft` may be behind,
 * `hidden` through hidden work, `×3` several, `r2` a current contract.
 */
export function edgePill(link: Pick<CanvasLink, "derived" | "count" | "behind"> & Partial<Pick<CanvasLink, "draft" | "revision">>): string | undefined {
  if (link.behind) return `${link.behind.at} → ${link.behind.source}`;
  if (link.draft) return link.draft;
  if (link.derived) return "hidden";
  if (link.count > 1) return `×${link.count}`;
  return link.revision;
}

function flowEdge(link: CanvasLink, index: number, state: GraphEmphasisState, grammar: "legacy" | "unified"): Edge {
  const { from, to, behind, draft, derived, cross, kind = "blocks" } = link;
  const unified = grammar === "unified";
  const marker = unified ? 14 : 16;
  const lit = state === "lit" || state === "origin";
  const classes = unified ? ["grammar", `kind-${kind}`, kind === "verified" && "verified", behind && "behind", draft && "may-be-behind", link.planned && "planned"] : [cross && "cross"];
  const domAttributes = { "data-graph-state": state, "data-graph-index": index, "aria-hidden": false };
  return {
    id: `${from}->${to}#${index}`, source: from, target: to,
    type: "default", interactionWidth: 14, focusable: false, zIndex: state === "origin" ? 2 : lit ? 1 : 0,
    className: ["staple-rf-edge", ...classes, lit ? "lineage" : state === "dim" && "dim"].filter(Boolean).join(" "),
    domAttributes, data: { kind, emphasis: state },
    style: !unified && derived ? { strokeDasharray: "1 4" } : undefined,
    label: edgePill(link), labelShowBg: true, labelBgPadding: [4, 1], labelBgBorderRadius: 4,
    labelBgStyle: {
      fill: "var(--surface-raised, var(--card))",
      stroke: behind ? "var(--plain-tight-fg)" : draft ? "var(--text-tertiary)" : "var(--border)",
      ...(draft ? { strokeDasharray: "3 2" } : {}),
    },
    labelStyle: {
      fill: behind ? "var(--plain-tight-fg)" : "var(--text-secondary, var(--muted-foreground))",
      fontSize: 10,
      ...(behind || draft || link.revision ? { fontFamily: "var(--font-mono)" } : {}),
    },
    markerEnd: { type: MarkerType.ArrowClosed, width: marker, height: marker },
  };
}

/** Polls replace even unchanged claim, members and revision objects. */
function samePayload(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => key in right && samePayload(left[key], right[key]));
}

/** The semantic background changes from rest to dim on the frame alone. */
export function renderedState(state: GraphEmphasisState) {
  return state === "dim" ? "rest" : state;
}

/** Keep a projection per structural shape. During interaction only the previous
 * and current chains can change. Polls, drags and Ready changes diff the payload. */
export function canvasRenderer(initial: CanvasFlowNodeOptions, initialLinks: readonly CanvasLink[], grammar: "legacy" | "unified") {
  let previousNodes: GraphFlowNode[] = [];
  let previousEdges: Edge[] = [];
  let previous: GraphEmphasis | undefined;
  let lastOptions = initial;
  let lastPositions = initial.positions;
  let lastLinks = initialLinks;
  let indices = new Map<string, number>();
  let focused: string | null = null;
  return (states: GraphEmphasis, _lod: GraphLod, keyboard: string | null, positions = initial.positions,
    options = initial, links = initialLinks) => {
    if (states === previous && options === lastOptions && positions === lastPositions &&
      links === lastLinks && keyboard === focused) return { nodes: previousNodes, edges: previousEdges };
    const frame = { ...options, positions };
    let nodes = previousNodes;
    let edges = previousEdges;
    const updateNode = (node: CanvasNode, i: number) => {
      const oldIndex = previousNodes[i]?.id === node.id ? i : indices.get(node.id);
      const old = oldIndex === undefined ? undefined : previousNodes[oldIndex];
      const facts = states.node(node.id);
      const emphasis = renderedState(facts.emphasis);
      const hasLit = node.kind === "container" && states.active && emphasis !== "rest";
      const oldNode = oldIndex === undefined ? undefined : lastOptions.nodes[oldIndex];
      const reusable = old && oldNode && old.type === node.kind &&
        old.data.emphasis === emphasis && old.data.selected === facts.selected && old.data.ready === facts.ready &&
        (keyboard === node.id) === (focused === node.id) &&
        (node.kind !== "container" || emphasis === "rest" || states.active === previous?.active) &&
        positions[node.id] === lastPositions[node.id] &&
        (options === lastOptions || (
          options.sizes[node.id] === lastOptions.sizes[node.id] &&
          options.classNameFor?.(node) === lastOptions.classNameFor?.(oldNode) &&
          (node.kind !== "container" || options.headerHandlers === lastOptions.headerHandlers) &&
          samePayload(node.kind === "task" ? node.task : node.epic, oldNode.kind === "task" ? oldNode.task : oldNode.epic)
        ));
      if (reusable && oldIndex === i) return;
      if (nodes === previousNodes) nodes = nodes.slice();
      nodes[i] = reusable ? old : flowNode(frame, node, { ...facts, emphasis }, keyboard === node.id, hasLit);
    };
    if (!previous || options !== lastOptions || positions !== lastPositions || states.ready !== previous.ready) {
      options.nodes.forEach(updateNode);
      if (!previous || options.nodes !== lastOptions.nodes) indices = new Map(options.nodes.map(({ id }, i) => [id, i]));
      if (nodes.length > options.nodes.length) nodes = nodes.slice(0, options.nodes.length);
    } else {
      const changed = new Set([...previous.litNodes, ...states.litNodes]);
      if (keyboard) changed.add(keyboard);
      if (focused) changed.add(focused);
      for (const id of changed) {
        const i = indices.get(id);
        if (i !== undefined) updateNode(options.nodes[i]!, i);
      }
    }
    const updateEdge = (link: CanvasLink, i: number) => {
      const state = renderedState(states.edge(i));
      if (previousEdges[i]?.data?.emphasis === state && (links === lastLinks || samePayload(link, lastLinks[i]!))) return;
      if (edges === previousEdges) edges = edges.slice();
      edges[i] = flowEdge(link, i, state, grammar);
    };
    if (!previous || links !== lastLinks) {
      links.forEach(updateEdge);
      if (edges.length > links.length) edges = edges.slice(0, links.length);
    } else {
      for (const i of new Set([...previous.litEdges, ...states.litEdges])) updateEdge(links[i]!, i);
    }
    previousNodes = nodes;
    previousEdges = edges;
    previous = states;
    lastOptions = options;
    lastPositions = positions;
    lastLinks = links;
    focused = keyboard;
    return { nodes, edges };
  };
}

export function selectionInfo(shape: CanvasShape, id: string | null, showWorkspace: boolean,
  lookup: TraceLookup = traceLookup({ ...shape, parentOf: shape.containment.parentOf }),
  index: LineageIndex = buildLineageIndex(shape.links)): GraphSelectionInfo | null {
  if (!id) return null;
  const byId = lookup.nodeMap;
  const selected = byId.get(id);
  if (!selected) return null;
  const record = selected.kind === "task" ? selected.task : selected.epic;
  const members = membersOf(lookup, id);
  const waitsOn = new Map<string, GraphRelationItem>();
  const waitingOn = new Map<string, GraphRelationItem>();
  const add = (from: string, to: string, source: boolean) => {
    const otherId = source ? to : from;
    if (members.has(otherId)) return;
    const other = byId.get(otherId);
    const i = lookup.edgeIndices.get(edgeKey(from, to))?.at(-1);
    const link = i === undefined ? undefined : shape.links[i];
    if (!other || !link) return;
    const target = other.kind === "task" ? other.task : other.epic;
    (source ? waitingOn : waitsOn).set(other.id, {
      id: target.id, title: target.title, status: target.status, workspace: target.workspace, nodeId: other.id,
      onCanvas: true, kind: link.kind ?? "blocks", behind: !!link.behind,
      outside: other.kind === "task" && !!other.task.outside, planned: other.kind === "task" && !!other.task.planned,
    });
  };
  for (const member of members) {
    for (const from of index.blockers.get(member) ?? []) add(from, member, false);
    for (const to of index.dependents.get(member) ?? []) add(member, to, true);
  }
  const parent = byId.get(shape.containment.parentOf.get(id) ?? "");
  return {
    id: record.id, nodeId: id, title: record.title, status: record.status, workspace: record.workspace,
    isEpic: selected.kind !== "task" || record.kind === "epic", showWorkspace,
    waitsOn: [...waitsOn.values()], waitingOn: [...waitingOn.values()],
    epicId: record.parent, epicTitle: parent?.kind === "container" ? parent.epic.title : null,
    ...(selected.kind === "task" ? { estimate: selected.task.estimate, planned: selected.task.planned, outside: selected.task.outside }
      : { progress: { done: selected.epic.resolved, total: selected.epic.total } }),
  };
}

/**
 * The ticket a box stands for — including a super-node or a container, which stand for a
 * real epic ticket with a real detail panel.
 *
 * Shared rather than written at each call site because "click a box, read that ticket" is
 * a promise both canvases make and it would be quietly broken by one of them opening the
 * container's first member instead. Expanding is the chevron's job (see ClusterNode), so
 * that "click a node, read the node" survives collapsing.
 */
export function canvasTicket(node: GraphFlowNode): { workspace: string; id: string } {
  // A planned row is not a ticket yet: it opens the plan record it belongs to.
  if (node.type === "task" && node.data.node.planned) return { workspace: node.data.node.workspace, id: node.data.node.parent ?? node.id };
  return node.type === "task"
    ? { workspace: node.data.node.workspace, id: node.id }
    : { workspace: node.data.epic.workspace, id: node.data.epic.id };
}

/** Equal for a node's purposes: identical, or plain objects whose own members are identical. */
function shallowSame(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => key in right && left[key] === right[key]);
}

/**
 * The next node list, keeping the PREVIOUS object for every node that did not change.
 *
 * `canvasFlowNodes` builds every node afresh, and React Flow re-renders a node whenever its
 * object is new. Hovering one card changes the emphasis of a handful; without this, every
 * card on the canvas re-rendered for it. Compared one level into `position`, `style` and
 * `data`, which is where the rebuilt-but-equal objects are.
 */
export function reuseUnchangedNodes(previous: readonly GraphFlowNode[], next: GraphFlowNode[]): GraphFlowNode[] {
  if (previous.length === 0) return next;
  const before = new Map(previous.map((node) => [node.id, node]));
  let changed = previous.length !== next.length;
  const out = next.map((node, index) => {
    const old = before.get(node.id);
    if (!old) {
      changed = true;
      return node;
    }
    const left = old as unknown as Record<string, unknown>;
    const right = node as unknown as Record<string, unknown>;
    const keys = Object.keys(right);
    const same =
      keys.length === Object.keys(left).length &&
      keys.every((key) => (key === "handles" ? old.width === node.width && old.height === node.height : shallowSame(left[key], right[key])));
    if (!same || previous[index] !== old) changed = true;
    return same ? old : node;
  });
  return changed ? out : (previous as GraphFlowNode[]);
}

/** Parent boxes enclose their children. Use the committed top-level geometry
 * directly so a fold never fits the previous React Flow store snapshot. */
export function committedBounds(signature: string, committed: string | null, nodes: readonly GraphFlowNode[]) {
  if (signature !== committed) return null;
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const node of nodes) {
    if (node.parentId) continue;
    x = Math.min(x, node.position.x);
    y = Math.min(y, node.position.y);
    right = Math.max(right, node.position.x + (node.width ?? NODE_W));
    bottom = Math.max(bottom, node.position.y + (node.height ?? NODE_H));
  }
  return x === Infinity ? null : { x, y, width: right - x, height: bottom - y };
}

/** Keyboard traversal uses absolute positions so nested ranks share the same coordinate system. */
export function walkGraph(
  nodes: readonly { id: string; x: number; y: number; container?: boolean; parent?: string }[],
  current: string | null,
  key: string,
  index: LineageIndex,
  anchor?: string | null,
): string | null {
  const here = nodes.find((node) => node.id === current);
  if (!here) return nodes.find((node) => node.id === anchor && !node.container)?.id
    ?? nodes.find((node) => !node.container)?.id ?? nodes[0]?.id ?? null;
  const links = key === "ArrowRight" ? index.dependents : key === "ArrowLeft" ? index.blockers : null;
  if (links && here.container) {
    const child = nodes.find((node) => node.parent === here.id && !node.container)
      ?? nodes.find((node) => node.parent === here.id);
    if (child) return child.id;
  }
  const ends = links ? new Set(links.get(here.id)) : null;
  const isolated = !index.dependents.has(here.id) && !index.blockers.has(here.id);
  const direction = key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1;
  let best = Infinity;
  let target = here.id;
  for (const node of nodes) {
    if (node === here) continue;
    const dy = node.y - here.y;
    const dx = node.x - here.x;
    let distance = Math.abs(dy);
    if (ends && (isolated || here.container && !ends.size)) {
      if (node.container || direction * dx <= 0) continue;
      distance = Math.hypot(dx, dy);
    } else if (ends ? !ends.has(node.id) : node.container || direction * dy <= 0 || Math.abs(dx) > NODE_W / 2) continue;
    if (distance < best) {
      best = distance;
      target = node.id;
    }
  }
  return target;
}
