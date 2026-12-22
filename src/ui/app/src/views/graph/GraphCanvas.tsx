/**
 * THE ONE GRAPH COMPONENT: the canvas behind Tasks › Graph, a feature's and a milestone's Map,
 * and a ticket's Connections (design/web-ui.md, Graph). Moved here from views/GraphView.tsx,
 * which now only loads the whole graph and hands it in; the design notes below are the
 * canvas's own.
 *
 * The dependency graph, on a real canvas — G2 (STA-55).
 *
 * What this file is NOT: it is not where the layout lives (graph/graph-layout.ts), not
 * where the arrangement is persisted (graph/graph-positions.ts), not where a ticket is
 * drawn (graph/TaskNode.tsx), and not where "what is connected to this" is decided
 * (lib/graph-lineage.ts, from G1). Everything a test would want to assert about is
 * outside this component on purpose; what is left here is wiring, and wiring is the part
 * the live check covers.
 *
 * ── The one design decision worth reading ────────────────────────────────────────────
 *
 * POSITIONS ARE STATE HERE; NODES ARE DERIVED. There is no `useNodesState`.
 *
 * The alternative — React Flow holding the nodes — falls apart against this app's data
 * story. `useResource` refetches the graph whenever the fingerprint poll ticks, which is
 * any write anywhere in the workspace, roughly every 1.5 seconds while agents are
 * working. Every one of those refetches produces a new `graph` object and would want to
 * rebuild the node array — clobbering, on each tick, both the position you just dragged
 * a node to and React Flow's own in-flight drag.
 *
 * So: one `positions` record is the single source of truth for where things are. It is
 * seeded from dagre+storage when the graph's SHAPE changes (`graphSignature`, which
 * deliberately ignores title and status so a status change re-tints without relocating),
 * updated by drag, and written to storage on drag end. The nodes React Flow renders are
 * a pure function of (graph, positions, lineage). One place a coordinate can come from.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent as GraphPointerEvent } from "react";
import {
  Background,
  BaseEdge,
  ViewportPortal,
  type Edge,
  type EdgeProps,
  getBezierPath,
  Position,
  useStoreApi,
  type Viewport,
  MiniMap,
  ReactFlow,
  useReactFlow,
  type Node as FlowNode,
  type NodeChange,
  type NodeMouseHandler,
} from "@xyflow/react";
import type { GraphEdgeHoverInfo, GraphLod, EpicHeaderHandlers } from "./graph-contract";
import { graphEmphasis, traceLookup, type GraphPointer } from "./graph-emphasis";
import { GraphFullscreen, GraphDetail } from "./GraphFullscreen";
import { GraphZoomControls } from "./GraphZoomControls";
import { GraphPeek } from "./GraphPeek";
import { isTyping } from "@/lib/keyboard";
import { FilterEmptyState } from "@/components/filters/FilterEmptyState";
import { openRelate } from "@/lib/shell-events";
import { EmptyState, EmptyStateAction } from "@/components/plain/States";
import { afterHistorySettles, replaceUrl } from "@/lib/back-to-close";
import { buildLineageIndex } from "@/lib/graph-lineage";
import { useSession, type StapleSession, type Selection } from "@/lib/session";
import { unifiedWorkflowOn } from "@/lib/unified-workflow";
import { peekCheckedRows } from "@/lib/tasks-lens-memory";
import type { Graph, GraphNode, IssueStatus, ScopedGraph } from "@/lib/types";
import {
  absorption,
  clusterId,
  collapseGraph,
  isResolved,
  restrictToEpics,
  shouldDefaultCollapse,
  summarizeEpics,
  withDescendantEpics,
} from "./graph-clusters";
import {
  canvasRenderer,
  committedBounds,
  renderedState,
  type CanvasLink,
  graphHandles,
  selectionInfo,
  reuseUnchangedNodes,
  walkGraph,
  canvasShape,
} from "./graph-canvas";
import {
  bridgeResolved,
  frontier,
  unfinishedChain,
  type DoneMode,
  type PlanningMode,
} from "./graph-planning";
import {
  MIN_CONTAINER_H,
  MIN_CONTAINER_W,
  NODE_H,
  NODE_W,
  absolutePositions,
  clampInside,
  compoundLayout,
  connectedNodes,
  fitContainers,
  mergePositions,
  relayout,
  separateBoxes,
  type CompoundNode,
  type Size,
  type XY,
} from "./graph-layout";
import {
  FOLD_FIT_MS,
  FOLD_FIT_PADDING,
  foldFitZoom,
  foldFrame,
  selectionTarget,
} from "./graph-folding";
import { clearPositions, loadPositions, positionsKey, savePositions } from "./graph-positions";
import {
  buildSvg,
  copyText,
  downloadBlob,
  svgToPngBlob,
  type ExportColors,
  type ExportEdge,
  type ExportNode,
} from "./graph-export";
import {
  GRAPH_PARAM,
  decodeGraphView,
  withGraphView,
  type GraphViewState,
} from "./graph-share";
import { GraphBar, GraphSystemState } from "./GraphToolbar";
import { GraphKey, EdgeHoverPill, EDGE_KIND_VERBS, legendFacts, keyHasExtra } from "./EdgeLegend";
import { End, GraphEdgeList, listEnd } from "./GraphEdgeList";
import type { CanvasNode } from "./graph-clusters";
import { EpicPicker } from "./EpicPicker";
import { frameViewport, workAnchor, zoomLevel, type FrameRect } from "./phone-fit";
import { nodeTypes, type GraphFlowNode } from "./node-types";
import { arrangeInLanes, checkpointFlowEdges, isLaneLayer, visibleCheckpointEdges, type CanvasLanes } from "./graph-lanes";
import { graphState } from "./graph-state";
import { clearMapReveal, useMapReveal } from "@/lib/map-reveal";
import { DESK_QUERY, useMediaQuery } from "@/lib/use-media";
import "@/styles/graph.css";

/** Minimap dots read as status, which is the only thing legible at that size. */
const MINIMAP_COLORS: Record<IssueStatus, string> = {
  backlog: "var(--status-task-backlog)",
  todo: "var(--status-task-todo)",
  in_progress: "var(--status-task-in_progress)",
  in_review: "var(--status-task-in_review)",
  // STA-143 compile safety: borrows in_review's hue until Q2 mints a token.
  awaiting_approval: "var(--status-task-in_review)",
  done: "var(--status-task-done)",
  blocked: "var(--status-task-blocked)",
  cancelled: "var(--status-task-cancelled)",
};

/** The minimap's colour for a box: one function for the page, so the minimap is not re-handed one per render. */
function minimapColor(node: FlowNode): string {
  // A lane band or a checkpoint pill (a coordinated milestone's Map) is no ticket and no epic.
  if (isLaneLayer(node) || node.type === "container") return "transparent";
  const box = node as GraphFlowNode;
  return MINIMAP_COLORS[box.type === "task" ? box.data.node.status : box.data.epic.status];
}

const NO_IDS: ReadonlySet<string> = new Set();

/** The List alternative's "Verified with" rows on a coordinated milestone's Map: each ticket and the checkpoint it is checked with. */
function VerifiedWithList({ lanes, edges, nodes, resolved, onOpen, localWorkspace }: {
  edges: ReturnType<typeof visibleCheckpointEdges>;
  lanes: CanvasLanes;
  nodes: readonly CanvasNode[];
  resolved: (status: string) => boolean;
  onOpen: (id: string) => void;
  localWorkspace?: string;
}) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  return (
    <section aria-label="Verified with" data-graph-verified-list="" className="border-t border-border first:border-t-0">
      <h3 className="px-3 pt-2.5 pb-1 text-caption font-medium text-text-tertiary">Verified with</h3>
      <ul className="pb-1.5">
        {edges.map((edge) => {
          const checkpoint = lanes.checkpoints.find((candidate) => candidate.position === edge.checkpoint);
          return (
            <li key={`${edge.from}:${edge.checkpoint}`} className="flex min-h-11 flex-wrap items-center gap-x-1.5 gap-y-0.5 px-3">
              <End end={listEnd(byId.get(edge.source)!, resolved)} onOpen={onOpen} localWorkspace={localWorkspace} />
              <span className="text-caption text-text-tertiary">is verified with</span>
              <span className="min-w-0 text-body">
                checkpoint {checkpoint?.displayPosition ?? edge.checkpoint}
                {checkpoint ? <span className="text-text-secondary">: {checkpoint.text}</span> : null}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * WHAT A CANVAS IS DRAWING, and so how it behaves (design/web-ui.md, Graph):
 *
 *   tasks      Tasks › Graph, the whole graph: tickets that take part in a dependency, the
 *              address kept in step with the view, the arrangement this computer keeps;
 *   feature,   a record's Map: every node of the scoped graph (planned and outside ones too),
 *   milestone  its boxes open, its own arrangement per record, no address writes;
 *   ticket     a ticket's Connections: its neighbourhood laid out fresh, fitted round the
 *              ticket, nothing dragged or kept.
 */
export type GraphScope =
  | { kind: "tasks" }
  | { kind: "feature" | "milestone"; root: string }
  | { kind: "ticket"; focus: string };

const TASKS_SCOPE: GraphScope = { kind: "tasks" };

/**
 * The workspace whose nodes wear no tile: a scoped graph's own; on one workspace's page, that
 * workspace (its graph is one workspace's); on All workspaces with one chosen, that one; with
 * none chosen, null, and every node wears its tile.
 */
export function homeWorkspace(graph: Graph, mode: string, ws: string): string | null {
  const scoped = (graph as Partial<ScopedGraph>).scope;
  if (scoped) return scoped.workspace;
  if (mode !== "hub") return graph.nodes[0]?.workspace ?? "";
  return ws || null;
}

/**
 * The one row checked in Tasks' List, as the identifier the canvas lights, while the unified
 * workflow is on and the canvas is Tasks › Graph; null with none, several, elsewhere, or the
 * experiment off. Read after mount: the list leaves its checked rows when it unmounts, in the same
 * commit this canvas mounts in.
 */
function useCheckedRowRef(session: StapleSession, tasks: boolean): string | null {
  const wanted = tasks && unifiedWorkflowOn(session.labs);
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set());
  const ws = session.ws;
  useEffect(() => {
    setIds(wanted ? peekCheckedRows(ws) : new Set());
  }, [wanted, ws]);
  const rows = session.issues.data;
  return useMemo(() => {
    if (ids.size !== 1) return null;
    const [id] = ids;
    return rows?.find((row) => row.issue.id === id)?.issue.identifier ?? null;
  }, [ids, rows]);
}

/** Resolve external selections. Connections uses its ticket as a focal
 * mark only, and Map ignores the record owning its page. */
export function canvasSelection(scope: GraphScope, picked: string | null, nodes: readonly GraphNode[]): string | null {
  if (scope.kind === "ticket") return scope.focus;
  if (scope.kind === "tasks" || picked === null) return picked;
  if (picked === scope.root) return null;
  return nodes.some((candidate) => candidate.id === picked && !candidate.planned) ? picked : null;
}

/**
 * Show on map (lib/map-reveal.ts): once the canvas has drawn the ticket asked for, frame it, after
 * the canvas's own first fit. `target` is the node that ticket is drawn as (itself, or the folded
 * epic that holds it). On a desk the ticket arrives open in the drawer beside the canvas; on a phone,
 * where the ticket would be a sheet over the canvas, it arrives closed and is only framed.
 */
function RevealOnMap({ asked, selected, target }: { asked: string | null; selected: string | null; target: string | null }) {
  const flow = useReactFlow();
  // The person opened another ticket before this one was drawn: its framing is no longer asked for.
  useEffect(() => {
    if (asked !== null && selected !== null && selected !== asked) clearMapReveal();
  }, [asked, selected]);
  useEffect(() => {
    if (asked === null || target === null || (selected !== null && selected !== asked)) return;
    // Once the node has been measured (its box is what the frame is fitted to), a frame at a time, for about a second at most.
    let frame = 0;
    let tries = 0;
    const attempt = () => {
      const node = flow.getInternalNode(target);
      if (!node?.measured?.width && tries < 60) {
        tries += 1;
        frame = requestAnimationFrame(attempt);
        return;
      }
      const duration = prefersReducedMotionNow() ? 0 : 240;
      if (!node?.measured?.width) void flow.fitView({ nodes: [{ id: target }], padding: 0.6, maxZoom: 1, duration });
      else {
        // Centred in the part of the canvas the drawer (desk) leaves in view, at reading size or as large as fits there.
        const canvas = document.querySelector("[data-testid='graph-canvas']");
        const covered = drawerCover(canvas);
        const box = canvas?.getBoundingClientRect();
        const width = node.measured.width;
        const height = node.measured.height ?? 0;
        const zoom = box ? Math.max(0.2, Math.min(1, ((box.width - covered) * 0.85) / width, (box.height * 0.8) / Math.max(1, height))) : 1;
        const { x, y } = node.internals.positionAbsolute;
        void flow.setCenter(x + width / 2 + covered / (2 * zoom), y + height / 2, { zoom, duration });
      }
      clearMapReveal();
    };
    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  }, [asked, selected, target, flow]);
  return null;
}

/** The drawer's width over a canvas on a desk (the ticket arrives open there): how much of the canvas's right it covers. */
const DRAWER_WIDTH = 736;
function drawerCover(canvas: Element | null): number {
  if (!canvas || typeof window === "undefined" || typeof window.matchMedia !== "function" || !window.matchMedia(DESK_QUERY).matches) return 0;
  const box = canvas.getBoundingClientRect();
  const covered = Math.max(0, box.right - (window.innerWidth - DRAWER_WIDTH));
  // A canvas the drawer would all but hide is centred as it is.
  return box.width - covered >= 320 ? covered : 0;
}

function prefersReducedMotionNow(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Subscribe only the readout to continuous zoom. Coalesce the wheel stream to 10Hz. */
function ZoomControls({ fit }: { fit: () => void }) {
  const flow = useReactFlow();
  const store = useStoreApi();
  const [zoom, setZoom] = useState(flow.getZoom);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = store.subscribe((next, previous) => {
      if (next.transform[2] === previous.transform[2] || timer) return;
      timer = setTimeout(() => { timer = undefined; setZoom(flow.getZoom()); }, 100);
    });
    setZoom(flow.getZoom());
    return () => { clearTimeout(timer); unsubscribe(); };
  }, [flow, store]);
  return <GraphZoomControls zoom={zoom} onZoomIn={() => void flow.zoomIn()} onZoomOut={() => void flow.zoomOut()} onFit={fit} />;
}

function useGraphPointer(signature: string) {
  const [pointer, setPointer] = useState<GraphPointer | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const active = useRef(false);
  const clear = useCallback(() => {
    clearTimeout(timer.current);
    active.current = false;
    setPointer(null);
  }, []);
  useLayoutEffect(() => {
    clear();
    return () => clearTimeout(timer.current);
  }, [signature, clear]);
  const schedule = useCallback((next: GraphPointer | null, event: GraphPointerEvent) => {
    if (event.pointerType !== "mouse" || event.buttons) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      active.current = !!next;
      setPointer(next);
    }, next ? active.current ? 40 : 70 : 120);
  }, []);
  // Delegation gives us native pointerType even though React Flow exposes mouse-only callbacks.
  const boundary = useCallback((event: GraphPointerEvent, entering: boolean) => {
    const item = (event.target as Element).closest<HTMLElement>(".react-flow__node, .react-flow__edge");
    if (!item || (event.relatedTarget instanceof Node && item.contains(event.relatedTarget))) return;
    if (item.matches(".react-flow__node-container, .react-flow__node-lane, .react-flow__node-column")) return;
    const edge = item.dataset.graphIndex;
    schedule(!entering ? null : edge !== undefined ? { edge: Number(edge) } : { node: item.dataset.id! }, event);
  }, [schedule]);
  return { pointer, schedule, clear, boundary };
}

const duration = () => prefersReducedMotionNow() ? 0 : 220;

function curvePath(link: CanvasLink, flat: Record<string, XY>, sizes: Record<string, Size>) {
  const from = flat[link.from];
  const to = flat[link.to];
  if (!from || !to) return "";
  return getBezierPath({
    sourceX: from.x + (sizes[link.from]?.width ?? NODE_W), sourceY: from.y + (sizes[link.from]?.height ?? NODE_H) / 2,
    targetX: to.x, targetY: to.y + (sizes[link.to]?.height ?? NODE_H) / 2,
    sourcePosition: Position.Right, targetPosition: Position.Left,
  })[0];
}

const proOptions = { hideAttribution: false };
const noEdges: Edge[] = [];

/** Bezier edge with an inline arrowhead path so color, dim opacity and far-LOD hiding follow CSS tokens directly. */
const StapleEdge = memo(function StapleEdge(props: EdgeProps) {
  const {
    id, sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition,
    style, interactionWidth, label, labelStyle, labelShowBg, labelBgStyle, labelBgPadding, labelBgBorderRadius,
  } = props;
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const head =
    targetPosition === Position.Right
      ? `M ${targetX + 7} ${targetY - 3.5} L ${targetX} ${targetY} L ${targetX + 7} ${targetY + 3.5} Z`
      : targetPosition === Position.Top
        ? `M ${targetX - 3.5} ${targetY - 7} L ${targetX} ${targetY} L ${targetX + 3.5} ${targetY - 7} Z`
        : targetPosition === Position.Bottom
          ? `M ${targetX - 3.5} ${targetY + 7} L ${targetX} ${targetY} L ${targetX + 3.5} ${targetY + 7} Z`
          : `M ${targetX - 7} ${targetY - 3.5} L ${targetX} ${targetY} L ${targetX - 7} ${targetY + 3.5} Z`;
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        style={style}
        interactionWidth={interactionWidth}
        label={label}
        labelX={labelX}
        labelY={labelY}
        labelStyle={labelStyle}
        labelShowBg={labelShowBg}
        labelBgStyle={labelBgStyle}
        labelBgPadding={labelBgPadding}
        labelBgBorderRadius={labelBgBorderRadius}
      />
      <path d={head} className="staple-edge-head" />
    </>
  );
});
const edgeTypes = { default: StapleEdge };

/** The two background strokes are geometry, independent of the current trace. */
export function overviewGeometry(links: readonly CanvasLink[], drawing: readonly FlowNode[]) {
  const flat: Record<string, XY> = {};
  const sizes: Record<string, Size> = {};
  for (const node of drawing) {
    const parent = node.parentId && flat[node.parentId];
    flat[node.id] = parent ? { x: parent.x + node.position.x, y: parent.y + node.position.y } : node.position;
    sizes[node.id] = { width: node.width ?? NODE_W, height: node.height ?? NODE_H };
  }
  const rest: string[] = [], behind: string[] = [];
  const paths = links.map((link) => {
    const path = curvePath(link, flat, sizes);
    (link.behind ? behind : rest).push(path);
    return path;
  });
  return { paths, rest: rest.join(" "), behind: behind.join(" ") };
}

export const OverviewEdges = memo(function OverviewEdges({ geometry, lit }: {
  geometry: ReturnType<typeof overviewGeometry>; lit: ReadonlySet<number>;
}) {
  const highlight = Array.from(lit, (i) => geometry.paths[i]).join(" ");
  return (
    <svg className="staple-overview-edges" style={{ overflow: "visible", pointerEvents: "none" }} aria-hidden="true">
      <path className="staple-overview-path staple-overview-rest" d={geometry.rest} />
      {geometry.behind && <path className="staple-overview-path staple-overview-behind" d={geometry.behind} />}
      {highlight && <path className="staple-overview-path staple-overview-lit" d={highlight} />}
    </svg>
  );
});

export function GraphCanvas({
  graph: inputGraph,
  fullscreenTitle, relateSlot, lanesSlot, systemState,
  hiddenByFilter,
  scope = TASKS_SCOPE,
  grammar = "legacy",
  classNameFor,
  lanes = null,
  actions: extraActions,
  onAsListChange,
}: {
  graph: Graph;
  fullscreenTitle?: string;
  relateSlot?: ReactNode;
  lanesSlot?: ReactNode;
  systemState?: ReactNode;
  /** Record Map actions also belong to its bar and empty state. */
  actions?: ReactNode;
  /** Notifies a host (e.g. MapTab) when the canvas toggles between canvas and List view. */
  onAsListChange?: (asList: boolean) => void;
  /**
   * Ticket ids the global filter (V4/STA-89) excluded, EXCLUDING resolved work — that is
   * handled by `doneMode` below, which also bridges the edges it hides.
   */
  hiddenByFilter: ReadonlySet<string>;
  /** What the canvas is drawing; Tasks › Graph when absent. */
  scope?: GraphScope;
  /**
   * `unified` draws the unified workflow's grammar: its legend, node marks and line styles, and
   * the List alternative. `legacy`, the default, is the Graph as it was before the experiment.
   */
  grammar?: "legacy" | "unified";
  /** An extra class on a node's wrapper (Connections tints the ticket's open blockers). */
  classNameFor?: (node: CanvasNode) => string | undefined;
  /**
   * A coordinated milestone's Map (graph-lanes.ts): lanes by stream and, with a "verified with"
   * edge, the Checkpoints column. Null, the canvas is drawn as it always was. Laned, nodes keep
   * their place in the lane and are not dragged.
   */
  lanes?: CanvasLanes | null;
}) {
  const session = useSession();
  const tasks = scope.kind === "tasks";
  const ticket = scope.kind === "ticket";
  const unified = grammar === "unified";
  const compact = useMediaQuery("(max-width: 639px)", false);
  const [asList, setAsList] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [detail, setDetail] = useState<Selection | null>(null);
  const [keyboard, setKeyboard] = useState<string | null>(null);
  const [keyOverride, setKeyOverride] = useState<boolean | null>(null);
  const [miniOverride, setMiniOverride] = useState<boolean | null>(null);
  const [clipped, setClipped] = useState(false);
  const [lod, setLod] = useState<GraphLod>("near");
  const level = useRef<GraphLod | undefined>(undefined);
  const frame = useRef<HTMLDivElement>(null);
  const canvasBox = useRef<HTMLDivElement>(null);
  const viewport = useRef<Viewport>({ x: 0, y: 0, zoom: 1 });
  const previousSize = useRef<Size | null>(null);
  const bulk = useRef(false);
  const root = !tasks && !ticket ? scope.root : null;
  // Remove the root before summarizing epics. Its children keep the real parent
  // for planned-row navigation, but it cannot earn an enclosing box.
  const graph = useMemo(() => root ? {
    ...inputGraph, nodes: inputGraph.nodes.filter((node) => node.id !== root),
    edges: inputGraph.edges.filter((link) => link.from !== root && link.to !== root),
  } : inputGraph, [inputGraph, root]);
  const [positions, setPositions] = useState<Record<string, XY>>({});
  /**
   * Container boxes — O4c (STA-135). State beside `positions` rather than derived from
   * them, and the reason is `extent: "parent"`: React Flow clamps a child inside the box
   * it is given, so a box RE-MEASURED on every drag would shrink onto whatever the member
   * currently sits at and never grow back. Sizes are settled when the shape is (the
   * effect below), and a drag moves things inside a box that does not move.
   */
  const [sizes, setSizes] = useState<Record<string, Size>>({});
  const [committed, setCommitted] = useState<string | null>(null);

  /**
   * The shared link, read ONCE (G5).
   *
   * Read at mount rather than subscribed to, because a component that kept tracking the
   * URL would fight the user the instant they touched a control — and the URL is being
   * rewritten by this same component, so it would also fight itself. `null` means the
   * visitor arrived without a prepared view, which is a different thing from arriving
   * with an empty one; see decodeGraphView.
   */
  const [shared] = useState<GraphViewState | null>(() =>
    // Only Tasks › Graph has a shareable address; a record's Map or a ticket's Connections never reads one.
    tasks ? decodeGraphView(new URLSearchParams(window.location.search).get(GRAPH_PARAM)) : null,
  );

  /** Where the arrangement is kept: the whole graph's, a record Map's own, or nowhere (Connections). */
  const storageKey = ticket
    ? null
    : scope.kind === "tasks"
      ? positionsKey(session.mode, session.ws)
      : // A record's own arrangement, whichever workspace the switcher names.
        `${positionsKey(session.mode, "scope" in graph && graph.scope ? (graph.scope as { workspace: string }).workspace : session.ws)}:map:${scope.root}`;

  // Only tickets that participate in a dependency; see connectedNodes().
  // A scoped graph is the record's work, all of it, linked or not; the whole graph is only what links.
  const drawn = useMemo(() => (tasks ? connectedNodes(graph.nodes, graph.edges) : graph.nodes), [graph, tasks]);

  /**
   * Epics are derived from the FULL node list, not `drawn`, because an epic usually
   * blocks nothing itself and so is not drawn — its title has to come from somewhere.
   * Empty in hub mode, where the payload carries no `parent` (see GraphNode.parent).
   */
  const epics = useMemo(() => summarizeEpics(graph.nodes, drawn).filter((epic) => epic.id !== root)
    .map((epic) => epic.parent === root && root ? { ...epic, parent: null } : epic), [graph.nodes, drawn, root]);

  /**
   * Which epics are collapsed. Seeded ONCE, on mount, and never re-derived.
   *
   * The default has to be an initializer rather than an effect: a default re-applied
   * when the poll delivered a 25th node would silently re-collapse an epic the user had
   * just expanded, while they were reading it. Mount is also the right granularity
   * because the provider is keyed on `mode:ws` (see GraphView) — switching scope
   * remounts this component, which is exactly when "is this graph big enough to need
   * collapsing" deserves a fresh answer.
   */
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => {
    // A shared link OVERRIDES the size default, including when it says "nothing is
    // collapsed" — that is the sender's arrangement, and re-collapsing it on arrival
    // would defeat the point of having sent it.
    if (shared) return new Set(shared.collapsed);
    // A record's Map opens its boxes: the sub-features ARE what it is about.
    if (!tasks) return new Set();
    return shouldDefaultCollapse(drawn.length) ? new Set(epics.map((epic) => epic.id)) : new Set();
  });

  /**
   * Pin the canvas to a SET of epics — O4b (STA-134). Empty = the whole graph.
   *
   * A set rather than a single id because the question people arrive with in a review is
   * "show me these two and how they relate", and the canvas answers it by drawing the
   * UNION of their subgraphs. It is also state that must never move when collapse moves:
   * these are two `useState`s with no effect joining them, which is the strongest form of
   * "selecting an epic does not collapse it" available.
   */
  const [epicFilters, setEpicFilters] = useState<ReadonlySet<string>>(
    () => new Set(shared?.epicFilters ?? []),
  );

  const toggleEpicFilter = useCallback((epic: string) => {
    setEpicFilters((previous) => {
      const next = new Set(previous);
      if (!next.delete(epic)) next.add(epic);
      return next;
    });
  }, []);

  const clearEpicFilters = useCallback(() => setEpicFilters(new Set()), []);

  /**
   * G4's two controls. Both default to the plain graph: a view that opened already
   * filtered would make the first question in any meeting "why is half of it missing".
   * `fade` is tempting as a default and is still a lie by omission on first paint.
   */
  const [mode, setMode] = useState<PlanningMode>(shared?.mode ?? "off");

  /**
   * V4 (STA-89) TOOK THE DEFAULT AWAY FROM THIS CONTROL.
   *
   * `doneMode` used to default to "show", on the reasoning that a canvas which opened
   * already filtered makes the first question in any meeting "why is half of it missing".
   * That reasoning was right about the graph in isolation and wrong about the app: the
   * tree now hides resolved work by default, and a graph that showed it would mean the
   * two views disagreed about what "the current plan" is. The global toggle decides;
   * a shared link still wins over both, because that is somebody's prepared arrangement.
   *
   * The three-way control stays. `fade` is a genuinely useful canvas-only state with no
   * equivalent in a list — "this is done, and here is where it sits in the chain" — so
   * the toolbar remains a local REFINEMENT of the global answer rather than a duplicate
   * of it. Flipping the global toggle resets this to match, which is the effect below.
   */
  const [doneMode, setDoneMode] = useState<DoneMode>(
    // A record's Map keeps its finished work, faded: it is where the record has been.
    shared?.doneMode ?? (tasks ? (session.filters.showDone ? "show" : "hide") : "fade"),
  );
  const globalShowDone = session.filters.showDone;
  const lastGlobal = useRef(globalShowDone);
  useEffect(() => {
    if (!tasks) return;
    if (lastGlobal.current === globalShowDone) return;
    lastGlobal.current = globalShowDone;
    setDoneMode(globalShowDone ? "show" : "hide");
  }, [globalShowDone, tasks]);

  /**
   * The selection, resolved to summaries and widened to descendants.
   *
   * A filter naming an epic that has since vanished simply contributes nothing, so a
   * stale link degrades toward the whole graph rather than rendering an empty canvas
   * nobody can explain. `withDescendantEpics` is why picking a parent shows the work
   * inside its child epics too — `summarizeEpics` buckets by DIRECT parent, so without it
   * a parent would draw the child epic's node with its contents surgically removed.
   */
  const activeFilters = useMemo(
    () => withDescendantEpics(epics, epicFilters),
    [epics, epicFilters],
  );

  /**
   * The canvas, in one derivation: filter to an epic, then substitute super-nodes.
   *
   * Order matters. Filtering first means the collapse set applies to what survived, so
   * pinning to an epic and collapsing another one cannot interact; collapsing first
   * would have to un-collapse to find out whether a member passed the filter.
   */
  const canvas = useMemo(() => {
    const scoped = restrictToEpics(drawn, graph.edges, activeFilters);
    return collapseGraph(scoped.nodes, scoped.edges, epics, collapsed);
  }, [drawn, graph.edges, activeFilters, epics, collapsed]);

  /**
   * Every box reduced to what the planning modes need (G4). A collapsed epic contributes
   * its AGGREGATE status, so "which of these is ready" is answerable at whatever level
   * the canvas is currently drawn — the planning module never learns clusters exist.
   */
  const planning = useMemo(
    () =>
      canvas.nodes.map((node) => ({
        id: node.id,
        status: node.kind === "task" ? node.task.status : node.epic.status,
      })),
    [canvas.nodes],
  );

  /**
   * Finished work, and what to do about it (G4).
   *
   * `hide` removes the nodes and BRIDGES their edges — see bridgeResolved. Hiding
   * without bridging would split the plan into islands and claim two connected tickets
   * are unrelated, so the two always happen together.
   */
  const resolvedIds = useMemo(
    () => new Set(planning.filter((node) => isResolved(node.status)).map((node) => node.id)),
    [planning],
  );
  /**
   * Everything off the canvas, from both causes, in one set — V4 (STA-89).
   *
   * The global filter's exclusions ride the SAME mechanism as hidden done work, and that
   * is the whole reason this is one set rather than a second filter applied later:
   * `bridgeResolved` below is what keeps the plan connected when nodes disappear. Dropping
   * filtered nodes without bridging would split the graph into islands and quietly claim
   * two dependent tickets are unrelated — which is a worse lie than showing them.
   *
   * One known limit, stated rather than papered over: `hiddenByFilter` holds TICKET ids,
   * so a filtered-out ticket inside a COLLAPSED epic does not remove anything — the
   * cluster stands for the epic as a whole and keeps its aggregate. Expanding the epic
   * applies the filter to its members as normal.
   */
  const hidden = useMemo(() => {
    const out = new Set<string>(hiddenByFilter);
    if (doneMode === "hide") for (const id of resolvedIds) out.add(id);
    return out;
  }, [doneMode, resolvedIds, hiddenByFilter]);

  const visible = useMemo(
    () => canvas.nodes.filter((node) => !hidden.has(node.id)),
    [canvas.nodes, hidden],
  );
  const bridged = useMemo(() => bridgeResolved(canvas.edges, hidden), [canvas.edges, hidden]);

  /**
   * Boxes around the expanded epics, arrows re-pointed at them, and the two projections
   * the layout works on — O4c (STA-135), extracted to `graph-canvas.ts` by O2c (STA-155)
   * so that the Relations tab draws the same picture with the same code rather than a
   * parallel one that slowly disagrees about what an arrow means.
   *
   * CONTAINMENT LAST, AND THAT ORDER IS THE FEATURE'S WHOLE BLAST RADIUS. Everything
   * above this line — the epic filter, collapsing, the global filter, `bridgeResolved` —
   * still sees the flat ticket graph it was written against, so none of it had to learn
   * what a container is. What containment changes is only which box a node is drawn
   * INSIDE and where an arrow lands.
   *
   * One memo where there were five, because all five derived from these same four inputs
   * and only ever changed together. `signature` is still computed over the FINAL lists,
   * which is how the collapse set, the done mode and containment get folded in without
   * `graphSignature` growing an argument: each one changes which ids, which parents or
   * which edge pairs exist, so the signature changes and the layout effect below
   * re-seeds. Toggling an epic or hiding done work re-runs the arrangement; a poll does
   * not.
   */
  const shape = useMemo(
    () => canvasShape(visible, bridged, epics, collapsed),
    [visible, bridged, epics, collapsed],
  );
  /** The canvas, in render order: every box before the things drawn inside it. */
  const { nodes, containment, links, pairs, compound, signature } = shape;

  /**
   * The seeding effect keys on the SHAPE, not on `graph`.
   *
   * `graph` is read through a ref rather than listed as a dependency, and that is the
   * whole trick: listing it would re-run this on every poll and undo every drag. The ref
   * is always current because it is assigned during render, and the only thing this
   * effect reads out of it — ids and edges — is exactly what `signature` already
   * summarises. So "the signature changed" and "the ref holds something new" are the
   * same event by construction.
   */
  /*
   * O4d added `collapsed`, `positions` and `sizes` to the same ref, for the same reason
   * the ref exists at all: the effect below has to read WHERE THINGS ARE NOW in order to
   * leave them there, and listing live coordinates as dependencies would re-seed the
   * layout on every frame of a drag.
   */
  const latest = useRef({ nodes: compound, edges: pairs, collapsed, positions, sizes });
  latest.current = { nodes: compound, edges: pairs, collapsed, positions, sizes };

  /**
   * The arrangement the effect last produced, as a SHAPE — O4d (STA-136).
   *
   * Only the node list, because the coordinates come from `latest` (they may have been
   * dragged since). Paired, the two are `relayout`'s `previous`: the shape as it was laid
   * out, and where its nodes actually sit today. `null` until the first seed, which is
   * how "the first arrangement is the whole arrangement" stays true without a flag.
   */
  const seeded = useRef<readonly CompoundNode[] | null>(null);
  /** The collapse set at the last viewport fit. */
  const folded = useRef<ReadonlySet<string>>(collapsed);

  const flow = useReactFlow();
  const layoutSignature = lanes ? `${signature}|lanes:${lanes.lanes.map((lane) => lane.id)}:${lanes.checkpointEdges.length}` : signature;
  const { pointer, schedule, clear, boundary } = useGraphPointer(layoutSignature);

  useLayoutEffect(() => {
    const { nodes: current, edges, positions: at, sizes: boxes } = latest.current;
    const previous = seeded.current ? { nodes: seeded.current, positions: at, sizes: boxes } : null;
    const arranged = relayout(current, edges, previous);
    // A stale saved cluster coordinate must never override the space just
    // made for an expanded box. Live positions already include prior drags.
    const stored = !previous && storageKey ? loadPositions(window.localStorage, storageKey) : null;
    const merged = stored ? mergePositions(arranged.positions, stored) : arranged.positions;
    const fitted = stored ? separateBoxes(current, { positions: merged, sizes: fitContainers(current, merged, arranged.sizes) }) : arranged;
    seeded.current = current;
    setPositions(fitted.positions);
    setSizes(fitted.sizes);
    setCommitted(signature);
  }, [signature, storageKey]);

  const autoArrange = useCallback(() => {
    clear();
    const { nodes: current, edges } = latest.current;
    if (storageKey !== null) clearPositions(window.localStorage, storageKey);
    const canonical = compoundLayout(current, edges);
    seeded.current = current;
    setPositions(canonical.positions);
    setSizes(canonical.sizes);
    requestAnimationFrame(() => void flow.fitView({ padding: 0.15, maxZoom: 1, duration: duration() }));
  }, [storageKey, clear, flow]);

  /**
   * Collapse controls. Each returns a NEW Set rather than mutating: the collapse set is
   * a dependency of the memo chain that produces the canvas, and a mutated Set has the
   * same identity, so nothing downstream would recompute and the toggle would appear to
   * do nothing.
   */
  /**
   * Set one epic's collapse state ABSOLUTELY rather than flipping it — O4b (STA-134).
   *
   * The picker's Left and Right keys are directions, not toggles: pressing Left twice on
   * an already-collapsed epic must leave it collapsed, and a toggle would expand it on
   * the second press. The row's chevron passes the negation and gets its flip back.
   */
  const setEpicCollapse = useCallback((epic: string, collapse: boolean) => {
    setCollapsed((previous) => {
      if (previous.has(epic) === collapse) return previous;
      const next = new Set(previous);
      if (collapse) next.add(epic);
      else next.delete(epic);
      return next;
    });
  }, []);

  const expandOne = useCallback((epic: string) => {
    setCollapsed((previous) => {
      if (!previous.has(epic)) return previous;
      const next = new Set(previous);
      next.delete(epic);
      return next;
    });
  }, []);

  /**
   * The container header's chevron — O4c (STA-135). `expandOne`'s mirror, and deliberately
   * a second one-way callback rather than a toggle: these two are the box's two visible
   * affordances, each stating which direction it goes, and a shared toggle would let a
   * double-click on the chevron undo itself.
   */
  const collapseOne = useCallback((epic: string) => {
    setCollapsed((previous) => {
      if (previous.has(epic)) return previous;
      const next = new Set(previous);
      next.add(epic);
      return next;
    });
  }, []);

  const collapseAll = useCallback(
    () => { bulk.current = true; setCollapsed(new Set(epics.map((epic) => epic.id))); },
    [epics],
  );
  const expandAll = useCallback(() => { bulk.current = true; setCollapsed(new Set()); }, []);

  const index = useMemo(() => buildLineageIndex(latest.current.edges), [signature]);
  const absorbed = useMemo(() => absorption(epics, collapsed), [epics, collapsed]);
  const checkedRef = useCheckedRowRef(session, tasks);
  const [picked, setPicked] = useState<string | null | undefined>(shared?.mode === "path" ? null : shared?.target ?? undefined);
  const selected = picked === undefined ? (ticket ? null : canvasSelection(scope, session.selection?.ref ?? checkedRef, graph.nodes)) : picked;
  const target = selectionTarget(selected, absorbed, containment.headers);
  const focal = ticket ? selectionTarget(scope.focus, absorbed, containment.headers) : null;
  const nodeMap = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const hasTarget = !!target && nodeMap.has(target);
  const revealAsked = useMapReveal();
  const revealNode = selectionTarget(revealAsked, absorbed, containment.headers);
  const revealTarget = revealNode && nodeMap.has(revealNode) ? revealNode : null;
  const boxes = useMemo(() => nodes.filter((node) => node.kind !== "container").map((node) => ({
    id: node.id, status: node.kind === "task" ? node.task.status : node.epic.status,
  })), [nodes]);
  const ready = useMemo(() => frontier(boxes, pairs), [boxes, pairs]);
  const [pathTarget, setPathTarget] = useState<string | null>(shared?.mode === "path" ? shared.target : null);
  const pathId = selectionTarget(pathTarget, absorbed, containment.headers);
  const path = useMemo(() => mode === "path" && pathId && nodeMap.has(pathId)
    ? unfinishedChain(boxes, pairs, pathId) : null, [mode, pathId, boxes, pairs, nodeMap]);
  const checkpoints = useMemo(() => lanes ? checkpointFlowEdges(lanes, new Set(nodeMap.keys())) : [], [lanes, nodeMap]);
  const allLinks = useMemo<CanvasLink[]>(() => checkpoints.length ? [...links, ...checkpoints.map((edge) => ({
    from: edge.source, to: edge.target, kind: "verified" as const, derived: false, cross: false, count: 1,
  }))] : links, [links, checkpoints]);
  const traceGraph = useMemo(() => {
    const pills = new Set(checkpoints.map((edge) => edge.target));
    const traceNodes: CanvasNode[] = pills.size ? [...nodes, ...[...pills].map((id): CanvasNode => ({
      kind: "task", id, task: { id, title: id, workspace: "", status: "todo" },
    }))] : nodes;
    const graph = { nodes: traceNodes, links: allLinks, parentOf: containment.parentOf, index: pills.size ? buildLineageIndex(allLinks) : index };
    return { ...graph, lookup: traceLookup(graph, pills.size ? undefined : nodeMap) };
  }, [nodes, allLinks, checkpoints, containment, index, nodeMap]);
  const emphasis = useMemo(() => graphEmphasis(traceGraph, {
    pointer, keyboard, selected: target, focal, mode, ready, path,
  }), [traceGraph, pointer, keyboard, target, focal, mode, ready, path]);

  const faded = doneMode === "fade" ? resolvedIds : null;

  const showWorkspace = session.mode === "hub";
  /**
   * The grammar's workspace tiles: a node wears one when it is not the page's workspace. The
   * page's workspace is the scoped graph's own, else the one the switcher names; on All
   * workspaces there is none, and every node wears its tile.
   */
  const home = homeWorkspace(graph, session.mode, session.ws);
  const grammarNodes = useMemo(() => (unified ? { home } : undefined), [unified, home]);

  /**
   * The view state, as one value — the thing the link encodes and the thing the URL is
   * kept in step with.
   */
  const viewState = useMemo<GraphViewState>(
    () => ({
      mode,
      doneMode,
      epicFilters: [...epicFilters],
      collapsed: [...collapsed],
      target: selected ?? (mode === "path" ? pathTarget : null),
    }),
    [mode, doneMode, epicFilters, collapsed, selected, pathTarget],
  );

  /**
   * Keep the address bar in step, so "copy the URL" works as well as the button does.
   *
   * Replace, never push: every toggle would otherwise become a history entry and Back would
   * stop meaning "the page I was on before". `withGraphView` rebuilds the URL from the
   * CURRENT href and sets exactly one parameter, which is what keeps `token` untouched — it
   * is never read here, never re-encoded, never reordered.
   *
   * Through lib/back-to-close.ts like every other history write: `replaceUrl` keeps the
   * entry's state (the overlay ids an open menu or sheet holds on it), and
   * `afterHistorySettles` waits for a traversal in flight, so the parameter lands on the
   * entry the browser is really on.
   */
  useEffect(() => {
    // Only Tasks › Graph writes its view into the address; a Map lives inside another page's.
    if (!tasks || systemState) return;
    afterHistorySettles(() => {
      const next = withGraphView(window.location.href, viewState);
      if (next !== window.location.href) replaceUrl(next);
    });
  }, [viewState, tasks, systemState]);

  const [copied, setCopied] = useState<string | null>(null);
  const copyLink = useCallback(() => {
    const link = withGraphView(window.location.href, viewState);
    /*
     * `copyText` tries the real clipboard API and falls back to execCommand — see the
     * note there. The result is REPORTED rather than assumed: a silent failure leaves
     * someone pasting whatever was in the clipboard before, into a meeting. And because
     * the address bar is already kept in step with this exact state, "copy failed" still
     * leaves a working way to share — the URL is right there.
     */
    void copyText(link).then((ok) => setCopied(ok ? "link copied" : "copy failed — use the URL"));
    setTimeout(() => setCopied(null), 2200);
  }, [viewState]);

  /**
   * Export (G5). Geometry comes from `positions` and the node list — the same data dagre
   * laid out. React Flow supplies the same Bezier paths even for culled endpoints.
   *
   * O4c: `positions` is no longer one coordinate space. A member of a box is stored
   * relative to the box, and the export does NOT go through React Flow, so it has to
   * flatten first — otherwise every member of every epic would export at its
   * offset-from-the-header instead of where anyone can see it is.
   */
  const exportView = useCallback(
    async (format: "svg" | "png") => {
      const canvasEl = canvasBox.current;
      const styles = canvasEl ? getComputedStyle(canvasEl) : null;
      const readVar = (name: string, fallback: string) =>
        styles?.getPropertyValue(name).trim() || fallback;

      const colors: ExportColors = {
        background: readVar("--card", "#ffffff"),
        card: readVar("--card", "#ffffff"),
        border: readVar("--border", "#e5e5e5"),
        text: readVar("--card-foreground", "#111111"),
        muted: readVar("--muted-foreground", "#777777"),
      };

      const flat = absolutePositions(compound, positions);
      /*
       * Boxes are drawn FIRST so the members land on top of them, exactly as on screen.
       * `nodes` is already in that order (containers precede their contents — React Flow
       * requires it), so this is the same list, not a second opinion about it.
       */
      const exportNodes: ExportNode[] = nodes.map((node) => {
        const at = flat[node.id] ?? { x: 0, y: 0 };
        const status = node.kind === "task" ? node.task.status : node.epic.status;
        const box =
          node.kind === "container"
            ? (sizes[node.id] ?? { width: MIN_CONTAINER_W, height: MIN_CONTAINER_H })
            : { width: NODE_W, height: NODE_H };
        return {
          x: at.x,
          y: at.y,
          w: box.width,
          h: box.height,
          label:
            node.kind === "task"
              ? `${showWorkspace ? `${node.task.workspace} · ` : ""}${node.id}`
              : `${showWorkspace ? `${node.epic.workspace} · ` : ""}${node.epic.id}`,
          title: node.kind === "task" ? node.task.title : node.epic.title,
          // Resolved here, not in the SVG: a `var(--…)` inside an exported file refers to
          // a custom property that does not exist once the file leaves the page.
          accent: readVar(`--status-task-${status}`, colors.muted),
          badge:
            node.kind === "task" ? undefined : `${node.epic.resolved}/${node.epic.total} done`,
          cluster: node.kind !== "task",
          faded: faded?.has(node.id) ?? false,
        };
      });

      // Virtualized views do not mount offscreen paths. Use the same default
      // Bezier math as React Flow with the fixed left/right handle positions.
      const exportEdges: ExportEdge[] = links.flatMap((link) => {
        const d = curvePath(link, flat, sizes);
        if (!d) return [];
        return [{ d, cross: link.cross, derived: link.derived }];
      });

      const svg = buildSvg({
        nodes: exportNodes,
        edges: exportEdges,
        colors,
        caption: `staple · ${session.mode === "hub" ? "all workspaces" : session.ws || "workspace"} · ${new Date().toISOString().slice(0, 10)}`,
      });

      const stamp = new Date().toISOString().slice(0, 10);
      if (format === "svg") {
        downloadBlob(new Blob([svg], { type: "image/svg+xml" }), `staple-graph-${stamp}.svg`);
        return;
      }
      downloadBlob(await svgToPngBlob(svg), `staple-graph-${stamp}.png`);
    },
    [nodes, compound, positions, sizes, links, faded, showWorkspace, session.mode, session.ws],
  );

  const selection = useMemo(() => selectionInfo(shape, target, showWorkspace, traceGraph.lookup, index), [shape, target, showWorkspace, traceGraph, index]);
  const select = useCallback((id: string) => {
    const node = nodeMap.get(id);
    if (!node) return;
    setPicked(node.kind === "task" ? node.id : node.epic.id);
    setKeyboard(null);
    canvasBox.current?.focus({ preventScroll: true });
  }, [nodeMap]);
  const localWorkspace = session.mode === "workspace" ? session.workspaces[0]?.slug : undefined;
  const open = useCallback((id: string) => {
    const node = nodeMap.get(id);
    if (!node) return;
    clear();
    const record = node.kind === "task" ? node.task : node.epic;
    if (localWorkspace && record.workspace !== localWorkspace) return;
    const ref = node.kind === "task" && node.task.planned ? node.task.parent ?? id : record.id;
    if (fullscreen && !tasks) setDetail({ workspace: record.workspace, ref });
    else session.open(record.workspace, ref);
  }, [nodeMap, localWorkspace, fullscreen, tasks, session.open, clear]);
  // Stable header callbacks keep polls and full-screen toggles from replacing
  // every epic's data. Resolve the current action only when it is invoked.
  const actions = useRef({ select, open });
  useLayoutEffect(() => { actions.current = { select, open }; }, [select, open]);
  const headerHandlers = useMemo<EpicHeaderHandlers>(() => ({
    onHeaderPointerEnter: (id, event) => schedule({ node: id }, event),
    onHeaderPointerLeave: (_, event) => schedule(null, event),
    onHeaderClick: (id, event) => { event.stopPropagation(); actions.current.select(id); },
    onHeaderDoubleClick: (id, event) => { event.stopPropagation(); actions.current.open(id); },
  }), [schedule]);
  const draggable = ticket || lanes ? false : undefined;
  const options = useMemo(() => ({
    nodes, containment, positions: {}, sizes, showWorkspace, onExpand: expandOne, onCollapse: collapseOne, headerHandlers,
    draggable, classNameFor, unified: grammarNodes,
  }), [nodes, containment, sizes, showWorkspace, expandOne, collapseOne, headerHandlers, draggable, classNameFor, grammarNodes]);
  const render = useMemo(() => canvasRenderer(options, allLinks, grammar),
    [layoutSignature, grammar, showWorkspace, grammarNodes, draggable]);
  const { nodes: ticketNodes, edges: flowEdges } = useMemo(() =>
    render(emphasis, lod, keyboard, positions, options, allLinks), [render, emphasis, lod, keyboard, positions, options, allLinks]);
  const laneParents = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node.parent ?? null])), [graph.nodes]);
  // Lane placement translates top-level nodes. Reuse translated wrappers
  // between traces just as we do for cards in the default arrangement.
  const laneProjection = useMemo(() => {
    let previous: GraphFlowNode[] = [];
    return (next: GraphFlowNode[]) => previous = reuseUnchangedNodes(previous, next);
  }, [lanes]);
  const flowNodes = useMemo(() => {
    if (!lanes) return ticketNodes;
    return laneProjection(arrangeInLanes(ticketNodes, lanes, laneParents).map((node) => {
      if (!isLaneLayer(node)) return node;
      const measured = { width: node.width!, height: node.height! };
      const facts = traceGraph.lookup.nodeMap.has(node.id) ? emphasis.node(node.id) : undefined;
      if (facts) facts.emphasis = renderedState(facts.emphasis);
      const domAttributes = { "data-graph-state": facts?.emphasis ?? "rest", "aria-hidden": false };
      return { ...node, measured, handles: graphHandles(measured.width, measured.height), domAttributes,
        data: { ...node.data, ...facts }, zIndex: node.type === "checkpoint" ? 10 : -2,
        style: { pointerEvents: node.type === "checkpoint" ? "all" : "none" } };
    }) as GraphFlowNode[]);
  }, [lanes, ticketNodes, laneParents, emphasis, traceGraph, laneProjection]);

  /**
   * Every box's size, in one lookup, for the drag clamp below. Through a ref so that
   * `onNodesChange` stays referentially stable across the poll — React Flow re-subscribes
   * on a new handler, and doing that every 1.5s is how a smooth drag becomes a jumpy one.
   */
  const geometry = useRef({ parentOf: containment.parentOf, sizes, nodeMap });
  geometry.current = { parentOf: containment.parentOf, sizes, nodeMap };

  /**
   * Only position changes are applied. The canvas manages selection separately
   * from React Flow so a single click can pin a chain without opening a drawer.
   *
   * O4c CLAMPS A MEMBER TO ITS BOX HERE rather than trusting `extent: "parent"`, because
   * `extent` clamps what React Flow DRAWS and not what it REPORTS. A drag that overshoots
   * the bottom of a box reports the position the pointer asked for, that coordinate is
   * what gets persisted, and on the next load the box grows to hold it and the whole
   * arrangement visibly shifts. `clampInside` also keeps a card out from behind the
   * header, which `extent` cannot do because it has never heard of one.
   */
  const onNodesChange = useCallback((changes: NodeChange<GraphFlowNode>[]) => {
    const moves = changes.filter(
      (change): change is Extract<NodeChange<GraphFlowNode>, { type: "position" }> =>
        change.type === "position" && change.position !== undefined,
    );
    if (moves.length === 0) return;
    const { parentOf, sizes: boxes, nodeMap: current } = geometry.current;
    const sizeOf = (id: string): Size => {
      const node = current.get(id);
      return node?.kind === "container"
        ? (boxes[id] ?? { width: MIN_CONTAINER_W, height: MIN_CONTAINER_H })
        : { width: NODE_W, height: NODE_H };
    };
    setPositions((previous) => {
      const next = { ...previous };
      for (const move of moves) {
        if (!move.position) continue;
        const parent = parentOf.get(move.id);
        const box = parent === undefined ? undefined : boxes[parent];
        next[move.id] = box ? clampInside(move.position, sizeOf(move.id), box) : move.position;
      }
      return next;
    });
  }, []);

  /**
   * Persist on drag END, not on every frame. A drag emits a position change per pointer
   * move; writing localStorage on each one is a synchronous serialize-and-store per
   * frame, which is exactly how a smooth drag becomes a stuttering one.
   */
  const onNodeDragStop = useCallback(() => {
    setPositions((current) => {
      if (storageKey !== null) savePositions(window.localStorage, storageKey, current);
      return current;
    });
  }, [storageKey]);

  const verified = useMemo(() => lanes ? visibleCheckpointEdges(lanes, new Set(nodeMap.keys())) : [], [lanes, nodeMap]);
  const onNodeClick = useCallback<NodeMouseHandler<GraphFlowNode>>((_, node) => {
    if (!isLaneLayer(node) && node.type !== "container") actions.current.select(node.id);
  }, []);
  const onNodeDoubleClick = useCallback<NodeMouseHandler<GraphFlowNode>>((_, node) => {
    if (!isLaneLayer(node) && node.type !== "container") actions.current.open(node.id);
  }, []);
  const focusCanvas = useCallback(() => canvasBox.current?.focus({ preventScroll: true }), []);
  const onPaneClick = useCallback(() => {
    setPicked(null);
    setKeyboard(null);
    focusCanvas();
  }, [focusCanvas]);
  const anchor = useMemo(() => focal ?? workAnchor(nodes, containment.parentOf, ready), [focal, nodes, containment, ready]);
  const state = useMemo(() => graphState({
    drawn: nodes.length, candidates: canvas.nodes.map((node) => node.id), hiddenByFilter,
    hiddenAsDone: doneMode === "hide" ? resolvedIds : NO_IDS,
  }), [nodes.length, canvas.nodes, hiddenByFilter, doneMode, resolvedIds]);
  const displaying = !systemState && state === "content" && !asList;

  // Chevron buttons are also reachable through the Epics menu. Keep them out
  // of the graph's single tab stop, including nodes mounted later by culling.
  useLayoutEffect(() => {
    const layer = canvasBox.current?.querySelector(".react-flow");
    if (!layer) return;
    const selector = ".react-flow__node button, .react-flow__attribution a";
    const skip = (root: Element) => {
      if (root instanceof HTMLElement && root.matches(selector)) root.tabIndex = -1;
      for (const control of root.querySelectorAll<HTMLElement>(selector)) control.tabIndex = -1;
    };
    skip(layer);
    const observer = new MutationObserver((changes) => {
      for (const change of changes) for (const item of change.addedNodes) {
        if (item instanceof HTMLElement) skip(item);
      }
    });
    observer.observe(layer, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [displaying]);

  // Explicit geometry lets us fit without waiting for culled nodes to mount.
  const bounds = useRef<FrameRect | null>(null);
  const checkBounds = useCallback((view: Viewport) => {
    const box = canvasBox.current;
    const rect = bounds.current;
    if (!box || !rect) return;
    const { x, y, zoom } = view;
    setClipped(x + rect.x * zoom < -1 || y + rect.y * zoom < -1
      || x + (rect.x + rect.width) * zoom > box.clientWidth + 1
      || y + (rect.y + rect.height) * zoom > box.clientHeight + 1);
  }, []);
  const writtenZoom = useRef(0);
  const denseRef = useRef(false);
  denseRef.current = flowNodes.length + flowEdges.length > 350;
  const writeZoom = useCallback((zoom: number) => {
    writtenZoom.current = zoom;
    frame.current?.style.setProperty("--graph-zoom", String(zoom));
  }, []);
  const moved = useCallback((view: Viewport) => {
    const zoomed = view.zoom !== viewport.current.zoom;
    viewport.current = view;
    if (zoomed) checkBounds(view);
    const next = zoomLevel(view.zoom, level.current);
    const lodChanged = level.current !== next;
    // On dense graphs, avoid per-wheel-tick root custom property writes that recalculate
    // thousands of descendants; update on LOD transitions and snap to exact zoom on move end.
    if (next !== "near" && (lodChanged || (!denseRef.current && Math.abs(view.zoom - writtenZoom.current) >= writtenZoom.current * 0.12))) {
      writeZoom(view.zoom);
    }
    if (lodChanged) {
      level.current = next;
      setLod(next);
    }
  }, [checkBounds, writeZoom]);
  const center = useCallback((id: string, animate = true) => {
    const node = flow.getInternalNode(id);
    if (!node) return;
    const { x, y } = node.internals.positionAbsolute;
    const zoom = animate ? Math.max(0.75, viewport.current.zoom) : viewport.current.zoom;
    // A phone sheet covers the bottom of the stage. Centre in the part that
    // remains visible, including when walking the sheet's dependency list.
    const sheet = canvasBox.current?.querySelector<HTMLElement>('[data-variant="sheet"]');
    const covered = sheet && canvasBox.current ? canvasBox.current.clientHeight - sheet.offsetTop : 0;
    void flow.setCenter(x + (node.width ?? NODE_W) / 2, y + (node.height ?? NODE_H) / 2 + covered / (2 * zoom),
      { zoom, duration: animate ? duration() : 0 });
  }, [flow]);
  const currentFrame = useRef({ flowNodes, target, anchor, revealTarget, signature, committed });
  currentFrame.current = { flowNodes, target, anchor, revealTarget, signature, committed };
  const fit = useCallback(() => {
    if (!canvasBox.current) return;
    const current = currentFrame.current;
    const rect = committedBounds(current.signature, current.committed, current.flowNodes);
    if (!rect) return;
    bounds.current = rect;
    const { clientWidth, clientHeight } = canvasBox.current;
    void flow.setViewport(frameViewport(rect, clientWidth, clientHeight), { duration: duration() });
  }, [flow]);
  const moveEnded = useCallback((_: unknown, view: Viewport) => {
    if (level.current !== "near" && Math.abs(view.zoom - writtenZoom.current) >= writtenZoom.current * 0.02) {
      writeZoom(view.zoom);
    }
    checkBounds(view);
  }, [checkBounds, writeZoom]);
  // The projection changes identity on hover, but its geometry only changes
  // with placement, lane configuration or a new payload.
  const overviewPaths = useMemo(() => lod === "far" && flowNodes.length > 500 ? overviewGeometry(allLinks, flowNodes) : null,
    [lod, allLinks, positions, sizes, lanes, laneParents, flowNodes.length]);
  const lastShape = useRef<string | null>(null);
  const lastFullscreen = useRef(false);
  useEffect(() => {
    const box = canvasBox.current;
    if (!box || !displaying || !flow.viewportInitialized || committed !== signature) return;
    let pending = 0;
    const resize = () => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => {
        const width = box.clientWidth;
        const height = box.clientHeight;
        if (!width || !height) return;
        const { flowNodes: drawing, anchor: work, target: pinned, revealTarget: reveal, committed: ready } = currentFrame.current;
        const rect = committedBounds(signature, ready, drawing);
        if (!rect?.width || !rect.height) return;
        bounds.current = rect;
        const previous = previousSize.current;
        const changed = lastShape.current !== layoutSignature;
        const toggled = lastFullscreen.current !== fullscreen;
        const fold = foldFrame(folded.current, collapsed, bulk.current);
        // ResizeObserver also delivers the initial size. A duplicate must
        // not interrupt the animated fit started on the preceding frame.
        if (!changed && !toggled && !fold && previous?.width === width && previous.height === height) return;
        folded.current = collapsed;
        bulk.current = false;
        lastShape.current = layoutSignature;
        lastFullscreen.current = fullscreen;
        previousSize.current = { width, height };
        let view = viewport.current;
        if (fold === "all") {
          void flow.setViewport(frameViewport(rect, width, height), { duration: duration() });
          return;
        }
        if (fold && flow.getInternalNode(clusterId(fold.epic))) {
          void flow.fitView({ nodes: [{ id: clusterId(fold.epic) }], padding: FOLD_FIT_PADDING,
            maxZoom: foldFitZoom(fold.opened, view.zoom), duration: prefersReducedMotionNow() ? 0 : FOLD_FIT_MS });
          return;
        }
        if (changed && !reveal) {
          const item = work ? flow.getInternalNode(work) : undefined;
          const focus = item && flow.getNodesBounds([item.id]);
          const epic = !ticket && item?.parentId ? flow.getNodesBounds([item.parentId]) : undefined;
          view = frameViewport(rect, width, height, focus, epic, { compact, ticket });
          level.current = undefined;
        } else if (previous && !reveal && (toggled || !fullscreen || previous.height !== height)) {
          view = { ...view, x: view.x + (width - previous.width) / 2, y: view.y + (height - previous.height) / 2 };
        }
        moved(view);
        checkBounds(view);
        const pinnedNode = pinned && flow.getInternalNode(pinned);
        // The inspector docks on the right after the first selection. A
        // click in that strip must leave the selected card in view.
        const covered = fullscreen && previous && width < previous.width && pinnedNode &&
          view.x + (pinnedNode.internals.positionAbsolute.x + (pinnedNode.width ?? NODE_W)) * view.zoom > width;
        if (pinnedNode && (toggled || covered)) center(pinnedNode.id, false);
        else if (!reveal) void flow.setViewport(view);
      });
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(box);
    return () => { observer.disconnect(); cancelAnimationFrame(pending); };
  }, [flow, signature, committed, layoutSignature, displaying, fullscreen, collapsed, checkBounds, center, moved, ticket, compact]);

  useEffect(() => {
    const box = canvasBox.current;
    const peek = box?.querySelector<HTMLElement>("[data-graph-peek]");
    if (!box || !peek || !hasTarget) return;
    const revealCard = () => {
      const card = box.querySelector<HTMLElement>(".react-flow__node[data-graph-selected]");
      if (!card || card.classList.contains("react-flow__node-container")) return;
      const a = card.getBoundingClientRect();
      const b = peek.getBoundingClientRect();
      if (a.left >= b.right || a.right <= b.left || a.top >= b.bottom || a.bottom <= b.top) return;
      const dy = compact ? b.top - a.bottom - 12 : b.bottom - a.top + 12;
      const view = viewport.current;
      void flow.setViewport({ ...view, y: view.y + dy }, { duration: duration() });
    };
    const observer = new ResizeObserver(revealCard);
    observer.observe(peek);
    return () => observer.disconnect();
  }, [flow, hasTarget, target, compact, fullscreen, displaying]);

  const edgeHover = useMemo<GraphEdgeHoverInfo | null>(() => {
    if (!pointer || !("edge" in pointer)) return null;
    const link = allLinks[pointer.edge];
    const group = canvasBox.current?.querySelector<SVGGElement>(`[data-graph-index="${pointer.edge}"]`);
    const curve = group?.querySelector<SVGPathElement>(".react-flow__edge-path");
    const matrix = curve?.getScreenCTM();
    const box = canvasBox.current?.getBoundingClientRect();
    if (!link || !curve || !matrix || !box) return null;
    const point = curve.getPointAtLength(curve.getTotalLength() / 2).matrixTransform(matrix);
    const kind = link.kind ?? "blocks";
    const sourceId = link.from.replace(/^epic:/, "");
    const targetId = link.to.replace(/^epic:/, "");
    return { id: group?.dataset.id ?? "", sourceId, targetId, kind, behind: !!link.behind, count: link.count,
      throughHidden: link.derived, label: `${sourceId} ${EDGE_KIND_VERBS[kind]} ${targetId}`,
      x: point.x - box.left, y: point.y - box.top };
  }, [pointer, allLinks]);

  const facts = useMemo(() => legendFacts(nodes, allLinks), [nodes, allLinks]);
  const extra = keyHasExtra(facts);
  const keyOpen = keyOverride ?? (!compact && extra);
  const toggleKey = useCallback(() => setKeyOverride(!keyOpen), [keyOpen]);
  const clearSelection = useCallback(() => { setPicked(null); focusCanvas(); }, [focusCanvas]);
  const unwind = useCallback(() => {
    if (hasTarget) clearSelection();
    else if (keyboard) setKeyboard(null);
    else return false;
    clear();
    return true;
  }, [hasTarget, keyboard, clear, clearSelection]);
  const toggleFullscreen = useCallback(() => {
    clear();
    setFullscreen((value) => !value);
  }, [clear]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || isTyping(event.target)) return;
      const element = frame.current;
      if (!element || element.closest('[aria-hidden="true"]') || detail) return;
      const inside = event.target instanceof Element && element.contains(event.target);
      if (!inside && (event.target !== document.body || element !== Array.from(document.querySelectorAll(".staple-graph-frame")).at(-1))) return;
      if (event.key.toLowerCase() === "f") {
        if (!event.repeat) toggleFullscreen();
      } else if (event.key === "Escape") {
        if (!unwind()) {
          if (!fullscreen) return;
          toggleFullscreen();
        }
      } else if (event.target !== canvasBox.current) return;
      else if (event.key === "?") toggleKey();
      else if (event.key === "1") fit();
      else if (event.key === "+" || event.key === "=") void flow.zoomIn();
      else if (event.key === "-") void flow.zoomOut();
      else if (event.key.startsWith("Arrow")) {
        clear();
        const coordinates = nodes.flatMap(({ id, kind }) => {
          const node = flow.getInternalNode(id);
          return node ? [{ id, container: kind === "container", parent: node.parentId, ...node.internals.positionAbsolute }] : [];
        });
        const next = walkGraph(coordinates, keyboard ?? target ?? focal, event.key, index, anchor);
        setKeyboard(next);
        if (next) center(next);
      } else if (event.key === " " || event.key === "Enter") {
        const id = keyboard ?? target ?? focal ?? anchor ?? nodes[0]?.id;
        if (!id) return;
        if (event.key === "Enter") open(id);
        else { select(id); setKeyboard(id); }
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    // Capture before the parent detail dialog's Escape handler, but ignore
    // portalled menus and nested dialogs (their DOM targets live elsewhere).
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [detail, fullscreen, toggleFullscreen, toggleKey, unwind, flow, fit, keyboard, target, focal, anchor, nodes, index, center, clear, open, select]);

  const counts = useMemo(() => {
    const tasks = nodes.filter((node) => node.kind === "task").length;
    return { tasks, links: allLinks.length, epics: nodes.length - tasks };
  }, [nodes, allLinks.length]);
  const miniOpen = !compact && (miniOverride ?? (!ticket && clipped));
  const title = fullscreenTitle ?? (tasks ? "Tasks graph" : ticket ? "Connections" : "Map");
  const message = systemState ?? (state === "filtered" ? (
    <FilterEmptyState rows={session.issues.data ?? []} state={session.filters} context={session.filterContext} noun="dependencies" />
  ) : state === "done" ? (
    <EmptyState kind="done" title="Everything here is done" action={<EmptyStateAction onClick={() => setDoneMode("show")}>Show done tasks</EmptyStateAction>}>
      Finished tasks are hidden from the graph.
    </EmptyState>
  ) : state === "empty" ? (
    <GraphSystemState kind="empty" surface={tasks ? "graph" : ticket ? "relations" : "map"}
      onAction={relateSlot ? () => openRelate() : undefined} />
  ) : null);
  const epicsSlot = ticket || !epics.length ? undefined : (
    <EpicPicker variant="bar" epics={epics} selected={epicFilters} onToggleSelect={toggleEpicFilter} onClearSelection={clearEpicFilters}
      collapsed={collapsed} onSetCollapse={setEpicCollapse} onCollapseAll={collapseAll} onExpandAll={expandAll} />
  );
  const peek = selection && displaying ? (
    <GraphPeek selection={selection} variant={compact ? "sheet" : fullscreen ? "inspector" : "peek"}
      onOpenTask={() => open(selection.nodeId)} onSelectNode={(id) => { clear(); select(id); requestAnimationFrame(() => center(id)); }} onClose={clearSelection} />
  ) : null;
  const dock = fullscreen && !compact;
  const focused = keyboard && nodeMap.get(keyboard);
  const announced = focused ? (focused.kind === "task" ? focused.task : focused.epic) : selection;
  return (
    <GraphFullscreen open={fullscreen} frame={frame} onClose={toggleFullscreen}>
      <div ref={frame} className={fullscreen ? "staple-graph-frame staple-graph-fullscreen" : "staple-graph-frame"}
        role={fullscreen ? "dialog" : undefined} aria-modal={fullscreen || undefined} aria-label={fullscreen ? title : undefined}
        data-graph-surface={tasks ? "graph" : ticket ? "relations" : "map"}
        data-graph-as-list={asList ? "" : undefined}
        data-graph-active={emphasis.active ? "on" : undefined}
        data-graph-dense={flowNodes.length + flowEdges.length > 350 ? "on" : undefined}
        data-graph-done={doneMode} data-graph-hover={pointer ? "on" : undefined} data-graph-fullscreen={fullscreen ? "on" : undefined} data-graph-lod={lod}>
        <GraphBar surface={tasks ? "graph" : ticket ? "relations" : "map"} fullscreen={fullscreen} fullscreenTitle={title}
          compact={compact} onToggleFullscreen={toggleFullscreen}
          counts={counts}
          selection={selection} onClearSelection={clearSelection}
          mode={mode} onMode={(next) => {
            if (next === "path" && selected) { setPathTarget(selected); clearSelection(); setKeyboard(null); }
            setMode(next);
          }}
          hasTarget={hasTarget || !!path} doneMode={doneMode} onDoneMode={setDoneMode}
          asList={asList} onAsList={(value) => { clear(); setAsList(value); onAsListChange?.(value); }} showListToggle
          keyOpen={keyOpen} keyHasExtra={extra} onToggleKey={toggleKey}
          minimapOpen={miniOpen} onToggleMinimap={() => setMiniOverride(!miniOpen)} showMinimapToggle={!compact}
          onAutoArrange={ticket || lanes ? undefined : autoArrange} onCopyLink={tasks ? copyLink : undefined}
          copied={copied} onExport={(format) => void exportView(format)} epicsSlot={epicsSlot}
          relateSlot={relateSlot ?? extraActions} lanesSlot={lanesSlot} disabled={!!systemState} />
        <span aria-live="polite" className="sr-only">{announced ? `${selection?.id === announced.id ? "Selected" : "Focused"} ${announced.id}, ${announced.title}` : ""}</span>
        {message ? <div className="staple-graph-stage flex items-center justify-center">{message}</div> : (asList ? (
          <GraphEdgeList
            nodes={nodes}
            links={links}
            resolved={(status) => isResolved(status as IssueStatus)}
            onOpen={open}
            localWorkspace={localWorkspace}
            className={tasks ? undefined : "flex-none overflow-visible"}
            footer={lanes && verified.length > 0 ? (
              <VerifiedWithList lanes={lanes} edges={verified} nodes={nodes} resolved={(status) => isResolved(status as IssueStatus)} onOpen={open} localWorkspace={localWorkspace} />
            ) : null}
          />
        ) : (
          <div className="staple-graph-body">
            <div ref={canvasBox} className="staple-graph-stage focus-ring-inset" data-testid="graph-canvas"
              data-graph-sheet={compact && !dock && peek ? "on" : undefined}
              tabIndex={0} role="application" aria-label="Dependency graph. Arrow keys move, Space selects, Enter opens, F toggles full screen, 1 fits."
              onPointerOver={(event) => boundary(event, true)} onPointerOut={(event) => boundary(event, false)}
              onPointerLeave={clear} onPointerCancel={clear}>
              <ReactFlow<GraphFlowNode>
                nodes={flowNodes} edges={overviewPaths ? noEdges : flowEdges} nodeTypes={nodeTypes} proOptions={proOptions} edgeTypes={edgeTypes} zIndexMode="manual"
                nodesFocusable={false} edgesFocusable={false} disableKeyboardA11y panActivationKeyCode={null} deleteKeyCode={null}
                nodesConnectable={false} nodesDraggable={!ticket && !lanes} elementsSelectable={false} zoomOnDoubleClick={false}
                onlyRenderVisibleElements={flowNodes.length > 150 && (clipped || lod !== "far")}
                onNodesChange={onNodesChange} onNodeDragStart={clear} onNodeDragStop={onNodeDragStop}
                onNodeClick={onNodeClick} onNodeDoubleClick={onNodeDoubleClick}
                // Without a click handler non-selectable edges get XYFlow's
                // "inactive" class, which disables even the 14px hover target.
                onEdgeClick={focusCanvas} onPaneClick={onPaneClick}
                onMoveStart={clear} onViewportChange={moved} onMoveEnd={moveEnded}
                defaultViewport={viewport.current} minZoom={0.001} maxZoom={2}>
                <Background gap={20} size={1} />
                {overviewPaths && <ViewportPortal><OverviewEdges geometry={overviewPaths} lit={emphasis.litEdges} /></ViewportPortal>}
                {tasks && <RevealOnMap asked={revealAsked} selected={session.selection?.ref ?? null} target={revealTarget} />}
                {miniOpen && <MiniMap pannable zoomable nodeColor={minimapColor} nodeStrokeWidth={0} className="!bg-card" />}
              </ReactFlow>
              <ZoomControls fit={fit} />
              <GraphKey facts={facts} open={keyOpen} onToggle={toggleKey}
                outsideOf={scope.kind === "milestone" ? "this milestone" : ticket ? "this task" : "this feature"} />
              {edgeHover && <EdgeHoverPill info={edgeHover} />}
              {!dock && peek}
            </div>
            {dock && peek}
          </div>
        ))}
      </div>
      {detail && <GraphDetail initial={detail} close={() => setDetail(null)} restoreFocus={focusCanvas} />}
    </GraphFullscreen>
  );
}

/** Keep the bar (including Relate) in place through a first load or a retry.
 * Mount the real graph with its data, so its initial folds use the actual shape. */
export function GraphPending({ error, retry, scope, relateSlot, fullscreenTitle }: {
  error?: Error; retry: () => void; scope?: GraphScope; relateSlot?: ReactNode; fullscreenTitle?: string;
}) {
  return (
    <GraphCanvas graph={EMPTY_GRAPH} hiddenByFilter={NO_IDS} scope={scope} relateSlot={relateSlot} fullscreenTitle={fullscreenTitle}
      systemState={<GraphSystemState kind={error ? "error" : "loading"} description={error?.message}
        surface={!scope || scope.kind === "tasks" ? "graph" : scope.kind === "ticket" ? "relations" : "map"}
        onAction={error ? retry : undefined} />} />
  );
}
const EMPTY_GRAPH: Graph = { nodes: [], edges: [] };
