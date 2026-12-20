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
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  useNodesInitialized,
  useReactFlow,
  type Edge,
  type Node,
  type NodeChange,
  type NodeMouseHandler,
} from "@xyflow/react";
import { List as ListIcon } from "lucide-react";
import { FilterEmptyState } from "@/components/filters/FilterEmptyState";
import { viewIcon } from "@/components/nav/nav-model";
import { EmptyState, EmptyStateAction } from "@/components/plain/States";
import { Button } from "@/components/ui/button";
import { afterHistorySettles, replaceUrl } from "@/lib/back-to-close";
import { buildLineageIndex, lineageFrom, type Lineage } from "@/lib/graph-lineage";
import { useSession, type StapleSession } from "@/lib/session";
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
  canvasDimmed,
  canvasFlowEdges,
  canvasFlowNodes,
  reuseUnchangedNodes,
  canvasShape,
  canvasTicket,
} from "./graph-canvas";
import {
  bridgeResolved,
  emphasisFor,
  frontier,
  unfinishedChain,
  type DoneMode,
  type Emphasis,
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
  type CompoundNode,
  type Size,
  type XY,
} from "./graph-layout";
import {
  FOLD_FIT_MS,
  FOLD_FIT_PADDING,
  foldFitZoom,
  foldOf,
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
import { GraphToolbar } from "./GraphToolbar";
import { EdgeLegend, legendFacts } from "./EdgeLegend";
import { End, GraphEdgeList, listEnd } from "./GraphEdgeList";
import type { CanvasNode } from "./graph-clusters";
import { EpicPicker } from "./EpicPicker";
import { initialFit } from "./phone-fit";
import { nodeTypes, type GraphFlowNode } from "./node-types";
import { arrangeInLanes, checkpointFlowEdges, isLaneLayer, visibleCheckpointEdges, type CanvasLanes } from "./graph-lanes";
import { graphState } from "./graph-state";
import { useRowPlan } from "@/components/task-list/useRowPlan";
import { clearMapReveal, useMapReveal } from "@/lib/map-reveal";
import { DESK_QUERY } from "@/lib/use-media";
import "@/styles/graph.css";

/** Height is explicit because React Flow measures its container and the shell scrolls. */
/*
 * V2 (STA-87): was `h-[calc(100vh-13rem)] min-h-[26rem]`. That 13rem was a hard-coded
 * guess at the height of the app header plus this view's own toolbar, and it was wrong
 * the moment the header changed — which is exactly what STA-87 did. The canvas now takes
 * the space that is left, because the shell hands this view a real box to fill instead of
 * a scrolling page to measure against the viewport.
 */
const CANVAS_CLASS = "min-h-0 w-full flex-1 rounded-lg border bg-card";

/**
 * The desktop legend: what the picture means in one sentence, and the two line styles in
 * plain words. From 720px up; the phone keeps the compact legend below.
 */
function DeskLegend() {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 px-1 py-2" data-graph-legend="desk">
      <p className="text-body text-foreground">
        How your tasks depend on each other. An arrow runs from a task to the work that waits for it,
        so work on the left has to finish first.
      </p>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-label text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <svg width="18" height="8" aria-hidden>
            <line x1="0" y1="4" x2="18" y2="4" className="staple-graph-edge" />
          </svg>
          has to finish first
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="18" height="8" aria-hidden>
            <line x1="0" y1="4" x2="18" y2="4" className="staple-graph-edge cross" />
          </svg>
          has to finish first, in another workspace
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="block h-1 w-5 overflow-hidden rounded-full bg-[var(--surface-hover)]">
            <span className="block h-full w-3/5 rounded-full bg-[var(--status-task-done)]" />
          </span>
          how much of an epic is done
        </span>
        <span className="text-muted-foreground/80 pointer-coarse:hidden" data-graph-hint="pointer">
          Point at a task, or select it, to light up everything it waits on.
        </span>
      </div>
    </div>
  );
}

/** The first line of the grammar's legend on Tasks › Graph: the same sentence as before the experiment. */
const GRAPH_SENTENCE =
  "How your tasks depend on each other. An arrow runs from a task to the work that waits for it, so work on the left has to finish first.";

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-4 px-1 py-2 text-[11px] text-muted-foreground">
      <span className="flex items-center gap-1.5">
        <svg width="18" height="8" aria-hidden>
          <line x1="0" y1="4" x2="18" y2="4" className="staple-graph-edge" />
        </svg>
        blocks (same workspace)
      </span>
      <span className="flex items-center gap-1.5">
        <svg width="18" height="8" aria-hidden>
          <line x1="0" y1="4" x2="18" y2="4" className="staple-graph-edge cross" />
        </svg>
        blocks (cross-workspace)
      </span>
      {/* Two sentences, one shown: a touch screen has no hover, and on a phone a tap opens the
          task full screen rather than tracing its chain beside it. */}
      <span className="text-muted-foreground/80 pointer-coarse:hidden" data-graph-hint="pointer">
        Hover over a task or select it to trace what it waits on
      </span>
      <span className="hidden text-muted-foreground/80 pointer-coarse:inline" data-graph-hint="touch">
        Tap a task to open it. Pinch to zoom, drag to move around.
      </span>
    </div>
  );
}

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
function minimapColor(node: Node): string {
  // A lane band or a checkpoint pill (a coordinated milestone's Map) is no ticket and no epic.
  if (isLaneLayer(node)) return "transparent";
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
 * The ticket a canvas traces from. Connections is about its ticket, whatever else is selected.
 * A record's Map is open on the record, which is the page's selection: tracing from it would dim
 * everything it holds, so a Map traces only a selection that is one of its own tickets.
 */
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

/**
 * Frame a canvas inside another page whenever its shape changes. Connections, a small canvas,
 * fits everything round its ticket. A record's Map frames like Tasks › Graph on a narrow screen,
 * by the width it has rather than the window's: below 1024px it opens at a readable zoom on the
 * leftmost nodes (phone-fit.ts), and wider it fits the whole map.
 */
function FitOnShape({ signature, readable, nodes, box, whole = false }: { signature: string; readable: boolean; nodes: { current: readonly GraphFlowNode[] }; box: { current: HTMLElement | null }; whole?: boolean }) {
  const flow = useReactFlow();
  // After React Flow has measured the nodes, so the bounds are real.
  const ready = useNodesInitialized();
  useEffect(() => {
    if (!ready) return;
    const frame = requestAnimationFrame(() => {
      const width = box.current?.clientWidth ?? window.innerWidth;
      const height = box.current?.clientHeight ?? window.innerHeight;
      // In lanes the label column and the Checkpoints column are part of the picture: the whole of it is framed.
      const fit = readable && !whole ? initialFit(nodes.current, width, width) : null;
      if (!fit || fit.nodes === undefined || fit.minZoom === undefined) {
        void flow.fitView(fit ?? { padding: 0.16, maxZoom: 1 });
        return;
      }
      // Narrow: the readable zoom, with the work's left edge at the canvas's left, so it reads from the start.
      const zoom = fit.minZoom;
      const bounds = flow.getNodesBounds(nodes.current.filter((node) => !node.parentId).map((node) => node.id));
      const pad = 16;
      const y = bounds.height * zoom + 2 * pad <= height ? (height - bounds.height * zoom) / 2 - bounds.y * zoom : pad - bounds.y * zoom;
      void flow.setViewport({ x: pad - bounds.x * zoom, y, zoom });
    });
    return () => cancelAnimationFrame(frame);
  }, [flow, signature, readable, nodes, box, ready, whole]);
  return null;
}

export function GraphCanvas({
  graph,
  hiddenByFilter,
  scope = TASKS_SCOPE,
  grammar = "legacy",
  classNameFor,
  lanes = null,
  actions,
}: {
  graph: Graph;
  /** Record Map actions also belong to its empty state. */
  actions?: ReactNode;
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
  // The desktop legend from 720px up; the phone keeps the compact one it shipped with.
  const desk = useRowPlan().layout === "line";
  const session = useSession();
  const tasks = scope.kind === "tasks";
  const ticket = scope.kind === "ticket";
  const unified = grammar === "unified";
  /** The List alternative (unified grammar): the same arrows as rows. */
  const [asList, setAsList] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);
  const [positions, setPositions] = useState<Record<string, XY>>({});
  /**
   * Container boxes — O4c (STA-135). State beside `positions` rather than derived from
   * them, and the reason is `extent: "parent"`: React Flow clamps a child inside the box
   * it is given, so a box RE-MEASURED on every drag would shrink onto whatever the member
   * currently sits at and never grow back. Sizes are settled when the shape is (the
   * effect below), and a drag moves things inside a box that does not move.
   */
  const [sizes, setSizes] = useState<Record<string, Size>>({});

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
  const epics = useMemo(() => summarizeEpics(graph.nodes, drawn), [graph.nodes, drawn]);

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
  /** The collapse set as of the last seed — the other half of `foldOf` below. */
  const folded = useRef<ReadonlySet<string>>(collapsed);

  const flow = useReactFlow();

  useEffect(() => {
    const { nodes: current, edges, collapsed: folds, positions: at, sizes: boxes } = latest.current;

    /**
     * PARTIAL, NOT WHOLE — this is STA-136. `relayout` re-runs only the levels whose
     * children changed, so opening an epic lays out that epic's members and leaves every
     * other coordinate byte-identical. See the write-up on `relayout`.
     */
    const previous = seeded.current ? { nodes: seeded.current, positions: at, sizes: boxes } : null;
    const arranged = relayout(current, edges, previous);
    const merged = mergePositions(arranged.positions, storageKey === null ? null : loadPositions(window.localStorage, storageKey));
    // Grow-only, against the MERGED positions: a stored arrangement can sit outside the
    // box today's membership measures, and a member drawn outside its container is the
    // one failure this feature cannot survive. See fitContainers.
    const fitted = fitContainers(current, merged, arranged.sizes);
    seeded.current = current;
    setPositions(merged);
    setSizes(fitted);

    /**
     * The viewport follows the fold — O4d (STA-136).
     *
     * `foldOf` reads the gesture out of the two collapse sets rather than being told by a
     * call site, so all four affordances go through one rule and the two board-wide ones
     * (Expand all, Collapse all) go through none of it. See graph-folding.ts.
     */
    const fold = foldOf(folded.current, folds);
    folded.current = folds;
    if (!fold) return;
    const id = clusterId(fold.epic);
    /*
     * An epic with no work on this canvas folds without changing anything on screen, and
     * so has nothing to fly to. Guarding on "is it drawn" is also what disposes of the one
     * way a request could go stale: that fold produces no signature change, so this effect
     * never runs for it, and when it eventually does run the id is still not on the canvas.
     */
    if (!current.some((node) => node.id === id)) return;

    /*
     * A FRAME LATER, AND IT HAS TO BE. The `setPositions`/`setSizes` above are what give
     * React Flow the container's new box, and they have not rendered yet while this effect
     * body is running — fitting here would frame the arrangement that is being replaced.
     * `requestAnimationFrame` runs after React has committed that render, so the store
     * holds the box we just measured. Cancelled on cleanup so a second fold in the same
     * frame does not leave two animations fighting over the viewport.
     */
    const frame = requestAnimationFrame(() => {
      void flow.fitView({
        nodes: [{ id }],
        padding: FOLD_FIT_PADDING,
        maxZoom: foldFitZoom(fold.opened, flow.getZoom()),
        duration: FOLD_FIT_MS,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [signature, storageKey, flow]);

  /**
   * Auto-arrange: back to canonical, and forget the manual arrangement for good.
   *
   * THE ONE GESTURE THAT MOVES EVERYTHING, and after O4d it is the only one — `relayout`
   * above touches a level at a time, a drag touches a node, and a fold touches the epic it
   * folded. This calls `compoundLayout`, not `relayout`, and the difference is the whole
   * point of the button: it is asking for the canonical arrangement rather than for the
   * smallest change that stays correct. `seeded` is updated too, so the next fold measures
   * "untouched" against the board as it now stands rather than against the one it replaced.
   */
  const autoArrange = useCallback(() => {
    const { nodes: current, edges } = latest.current;
    if (storageKey !== null) clearPositions(window.localStorage, storageKey);
    const canonical = compoundLayout(current, edges);
    seeded.current = current;
    setPositions(canonical.positions);
    setSizes(canonical.sizes);
  }, [storageKey]);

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
    () => setCollapsed(new Set(epics.map((epic) => epic.id))),
    [epics],
  );
  const expandAll = useCallback(() => setCollapsed(new Set()), []);

  /**
   * Reopen the ticket a shared link was aimed at (G5).
   *
   * An effect rather than an initializer because opening the detail panel is a call into
   * the session, not local state, and doing it during render would be a side effect in
   * the wrong phase. It runs once: `session.open` is not in the dependency list on
   * purpose, because re-running this would reopen the panel every time the user closed
   * it. The empty-ish dependency list is the point, not an oversight.
   */
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !shared?.target) return;
    restored.current = true;
    const node = graph.nodes.find((candidate) => candidate.id === shared.target);
    // A target that no longer exists is not an error — the link simply outlived it.
    if (node) session.open(node.workspace, node.id);
  }, [shared, graph.nodes]);

  /**
   * Built once per shape; walked once per hover. G1's seam, used as intended.
   *
   * Over the CANVAS edges rather than the raw ones, so that hovering a collapsed epic
   * traces the chain at the level being displayed — cluster to cluster. Walking the raw
   * edges here would return ticket ids that no longer name anything on screen, and the
   * highlight would light nothing.
   */
  const index = useMemo(() => buildLineageIndex(pairs), [pairs]);

  /**
   * Selection is mapped through `absorption` because the detail panel deals in tickets
   * and the canvas may currently be drawing that ticket as part of a super-node. Without
   * the mapping, opening a ticket inside a collapsed epic would trace nothing — the
   * dimming would be total, which reads as a bug rather than as "it is in there".
   */
  const absorbed = useMemo(() => absorption(epics, collapsed), [epics, collapsed]);
  /**
   * On Tasks › Graph with the unified workflow on, a row checked in the list is the selected node
   * when no ticket is open (lib/tasks-lens-memory.ts).
   */
  const checkedRef = useCheckedRowRef(session, scope.kind === "tasks");
  const selected = canvasSelection(scope, session.selection?.ref ?? checkedRef, graph.nodes);
  /**
   * O4c added the second half of the same question; O4d moved both into `selectionTarget`
   * so that the answer has a signature.
   *
   * THE EXTRACTION IS THE ACCEPTANCE CRITERION, not tidiness. "Selecting a task outside
   * the graph never changes collapse state or the epic filter" is guaranteed here by the
   * fact that a selection goes into a function that returns AN ID TO LIGHT — no collapse
   * set among its arguments, no fold among its results. A selection arriving from a tree
   * row, the command palette or prev/next in the detail panel reaches the canvas through
   * this line and nowhere else, and this line cannot fold anything.
   */
  const target = selectionTarget(selected, absorbed, containment.headers);

  /** Path-to-target has nothing to answer about a target that is not on the canvas. */
  const hasTarget = target !== null && nodes.some((node) => node.id === target);
  /** A ticket's Show on map, waiting for this canvas to frame it (Tasks › Graph only), and the node it is drawn as. */
  const revealAsked = useMapReveal();
  const revealNode = revealAsked === null ? null : selectionTarget(revealAsked, absorbed, containment.headers);
  const revealTarget = revealNode !== null && nodes.some((node) => node.id === revealNode) ? revealNode : null;
  /** A canvas that opens to frame a ticket does not frame the whole graph first: that fit would land after, and win. */
  const fitOnArrival = useRef(revealAsked === null).current;

  const hoverLineage = useMemo<Lineage | null>(
    () => (hovered ? lineageFrom(index, hovered) : null),
    [index, hovered],
  );
  const selectionLineage = useMemo<Lineage | null>(
    () => (target ? lineageFrom(index, target) : null),
    [index, target],
  );

  // Computed only when its mode is on: both walk the whole graph, and doing that on
  // every poll to throw the answer away is exactly the waste G2 went to lengths to avoid.
  /**
   * The planning modes read the boxes AS DRAWN, which is how "which of these is ready"
   * keeps answering the question at whatever level the canvas is currently showing —
   * tickets where an epic is open, the epic itself where it is not. A container carries
   * its aggregate status for exactly the reason a cluster does, so `graph-planning.ts`
   * still never learns that either of them exists.
   *
   * Separate from `planning` above because that one has to be computed BEFORE the hidden
   * set it feeds; this one is computed after. Both say the same thing about every node
   * they share.
   */
  const boxes = useMemo(
    () =>
      nodes.map((node) => ({
        id: node.id,
        status: node.kind === "task" ? node.task.status : node.epic.status,
      })),
    [nodes],
  );

  const frontierSet = useMemo(
    () => (mode === "frontier" ? frontier(boxes, pairs) : null),
    [mode, boxes, pairs],
  );
  const pathChain = useMemo(
    () => (mode === "path" && hasTarget && target ? unfinishedChain(boxes, pairs, target) : null),
    [mode, hasTarget, target, boxes, pairs],
  );

  /**
   * One emphasis, chosen by one rule (graph-planning.ts): hover > mode > selection.
   * `null` dims nothing, which is the contract G1 established and every mode inherits.
   */
  const emphasis = useMemo<Emphasis | null>(
    () => emphasisFor({ hoverLineage, mode, frontierSet, pathChain, selectionLineage }),
    [hoverLineage, mode, frontierSet, pathChain, selectionLineage],
  );

  /** The node the emphasis is being traced FROM, for the focus ring. */
  const focus = hovered ?? (mode === "path" && hasTarget ? target : (target ?? null));

  /**
   * `fade` keeps finished work on the canvas at low opacity. It is deliberately NOT the
   * same visual as `dim`: dim means "not part of what you asked about" and comes and
   * goes with the pointer, while faded means "this is done", which is a fact about the
   * ticket. Two different sentences earn two different opacities.
   */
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
      target: selected,
    }),
    [mode, doneMode, epicFilters, collapsed, selected],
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
    if (!tasks) return;
    afterHistorySettles(() => {
      const next = withGraphView(window.location.href, viewState);
      if (next !== window.location.href) replaceUrl(next);
    });
  }, [viewState, tasks]);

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
   * laid out — so the file cannot disagree with the screen. Only the edge SHAPES are read
   * from the DOM, because smoothstep routing is React Flow's and re-deriving it would be
   * a second, worse implementation of it.
   *
   * O4c: `positions` is no longer one coordinate space. A member of a box is stored
   * relative to the box, and the export does NOT go through React Flow, so it has to
   * flatten first — otherwise every member of every epic would export at its
   * offset-from-the-header instead of where anyone can see it is.
   */
  const exportView = useCallback(
    async (format: "svg" | "png") => {
      const canvasEl = document.querySelector('[data-testid="graph-canvas"]');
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

      /*
       * Edge shapes, by index. `flowEdges` and the rendered paths are the same list in
       * the same order, so position in the DOM is the join key — matching on the `d`
       * string instead would fail on two edges that happen to be routed identically.
       *
       * The join is against `links` rather than `bridged` since O4c: an arrow lifted to a
       * box's edge stands for several bridged edges, so `bridged` is no longer the list
       * that got rendered.
       */
      const drawnPaths = canvasEl?.querySelectorAll<SVGPathElement>(".react-flow__edge-path") ?? [];
      const exportEdges: ExportEdge[] = [...drawnPaths].flatMap((path, i) => {
        const d = path.getAttribute("d");
        const source = links[i];
        if (!d || !source) return [];
        return [{ d, cross: source.cross, derived: source.derived }];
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

  /** Who is faded back, boxes included. See `canvasDimmed`. */
  const dimmed = useMemo(
    () => canvasDimmed(nodes, containment, emphasis),
    [nodes, containment, emphasis],
  );

  const previousFlowNodes = useRef<GraphFlowNode[]>([]);
  const ticketNodes = useMemo<GraphFlowNode[]>(
    () =>
      (previousFlowNodes.current = reuseUnchangedNodes(previousFlowNodes.current, canvasFlowNodes({
        nodes,
        containment,
        positions,
        sizes,
        dimmed,
        faded,
        focus,
        showWorkspace,
        onExpand: expandOne,
        onCollapse: collapseOne,
        ...(ticket ? { draggable: false } : {}),
        ...(classNameFor ? { classNameFor } : {}),
        ...(grammarNodes ? { unified: grammarNodes } : {}),
      }))),
    [
      nodes,
      positions,
      sizes,
      containment,
      dimmed,
      faded,
      focus,
      showWorkspace,
      expandOne,
      collapseOne,
      ticket,
      classNameFor,
      grammarNodes,
    ],
  );

  const ticketEdges = useMemo<Edge[]>(() => canvasFlowEdges(links, emphasis, grammar), [links, emphasis, grammar]);
  /** In lanes (a coordinated milestone's Map): the same nodes moved into their stream's lane, the lane bands and the checkpoint pills. */
  const laneParents = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node.parent ?? null])), [graph.nodes]);
  const flowNodes = useMemo<GraphFlowNode[]>(
    () => (lanes ? (arrangeInLanes(ticketNodes, lanes, laneParents) as GraphFlowNode[]) : ticketNodes),
    [lanes, ticketNodes, laneParents],
  );
  const flowEdges = useMemo<Edge[]>(
    () => (lanes ? [...ticketEdges, ...checkpointFlowEdges(lanes, new Set(ticketNodes.map((node) => node.id)))] : ticketEdges),
    [lanes, ticketEdges, ticketNodes],
  );

  /**
   * Every box's size, in one lookup, for the drag clamp below. Through a ref so that
   * `onNodesChange` stays referentially stable across the poll — React Flow re-subscribes
   * on a new handler, and doing that every 1.5s is how a smooth drag becomes a jumpy one.
   */
  const geometry = useRef({ parentOf: containment.parentOf, sizes, nodes });
  geometry.current = { parentOf: containment.parentOf, sizes, nodes };

  /**
   * Drag. Only position changes are applied — selection and dimensions are React Flow's
   * business, and this app's idea of "selected" is `session.selection`, not the canvas's.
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
    const { parentOf, sizes: boxes, nodes: current } = geometry.current;
    const sizeOf = (id: string): Size => {
      const node = current.find((candidate) => candidate.id === id);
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

  /**
   * Clicking a box opens the ticket it stands for — including a super-node, which stands
   * for a real epic ticket with a real detail panel. Expanding is the chevron's job (see
   * ClusterNode), so that "click a node, read the node" survives collapsing.
   */
  const localWorkspace = session.mode === "workspace" ? session.workspaces[0]?.slug : undefined;
  const openTicket = useCallback((workspace: string, id: string) => {
    if (!localWorkspace || workspace === localWorkspace) session.open(workspace, id);
  }, [localWorkspace, session.open]);
  const onNodeClick = useCallback<NodeMouseHandler<GraphFlowNode>>(
    (_event, node) => {
      // A lane or a checkpoint (a coordinated Map) is not a ticket.
      if (isLaneLayer(node)) return;
      const ticket = canvasTicket(node);
      openTicket(ticket.workspace, ticket.id);
    },
    [openTicket],
  );

  const onNodeMouseEnter = useCallback<NodeMouseHandler<GraphFlowNode>>(
    (_event, node) => setHovered(isLaneLayer(node) ? null : node.id),
    [],
  );
  const onNodeMouseLeave = useCallback(() => setHovered(null), []);

  // React Flow applies these once, on its first fit; kept current until then so that fit
  // sees the laid-out positions rather than the placeholders before layout. Keyed on the
  // layout, not on the nodes: a hover re-emphasises nodes and moves none of them.
  const layoutNodes = useRef(flowNodes);
  /** The canvas's box: a Map inside another page frames by the width it has (FitOnShape). */
  const canvasBox = useRef<HTMLDivElement | null>(null);
  layoutNodes.current = flowNodes;
  const fitOptions = useMemo(
    () => initialFit(layoutNodes.current, window.innerWidth, Math.max(window.innerWidth - 32, 200)),
    [positions, containment, nodes],
  );

  // Same distinction the tree makes: a graph with nothing in it, one with only hidden finished
  // work, and one the filter emptied are different facts (views/graph/graph-state.ts).
  const verified = useMemo(() => lanes ? visibleCheckpointEdges(lanes, new Set(nodes.map(node => node.id))) : [], [lanes, nodes]);
  /** What the legend lists: the kinds on the canvas, and planned or outside nodes. */
  const facts = useMemo(() => {
    const found = legendFacts(nodes, links);
    // A "verified with" edge ending on a checkpoint (a coordinated milestone's Map) is on the canvas too.
    if (verified.length > 0) return { ...found, kinds: new Set([...found.kinds, "verified" as const]) };
    return found;
  }, [nodes, links, verified]);
  /** The List alternative opens what a row names, as a click on its box does. */
  const openFromList = useCallback(
    (id: string) => {
      const box = flowNodes.find((node) => node.id === id);
      if (!box) return;
      const target = canvasTicket(box);
      openTicket(target.workspace, target.id);
    },
    [flowNodes, openTicket],
  );

  const state = graphState({
    drawn: nodes.length,
    candidates: canvas.nodes.map((node) => node.id),
    hiddenByFilter,
    hiddenAsDone: doneMode === "hide" ? resolvedIds : NO_IDS,
  });
  // A record's Map with nothing but the record itself has no work to draw yet.
  if (!tasks && (state === "empty" || (scope.kind !== "ticket" && graph.nodes.every((candidate) => candidate.id === scope.root)))) {
    return (
      <EmptyState kind="empty" size="pane" icon={viewIcon("graph")} title="No work yet" action={actions}>
        {scope.kind === "milestone" ? "Add tasks or features from any workspace, and the map draws them." : "Scaffold the plan, or add a task, and the map draws it."}
      </EmptyState>
    );
  }
  if (state === "filtered") {
    return <FilterEmptyState rows={session.issues.data ?? []} state={session.filters} context={session.filterContext} noun="dependencies" />;
  }
  if (state === "done") {
    return (
      <EmptyState kind="done" title="Everything here is done" footer={actions} action={<EmptyStateAction onClick={() => setDoneMode("show")}>Show done tasks</EmptyStateAction>}>
        Finished tasks are hidden from the graph.
      </EmptyState>
    );
  }
  if (state === "empty") {
    return (
      <EmptyState kind="empty" icon={viewIcon("graph")} title="No dependencies yet">
        {unified ? "Link two tasks and the graph draws them." : "When one task has to wait for another, the two show up here, joined by a line."}
      </EmptyState>
    );
  }

  const legend = unified ? (
    <EdgeLegend
      facts={facts}
      outsideOf={scope.kind === "milestone" ? "this milestone" : scope.kind === "ticket" ? "this task" : "this feature"}
      sentence={tasks && desk ? GRAPH_SENTENCE : undefined}
    />
  ) : desk ? (
    <DeskLegend />
  ) : (
    <Legend />
  );
  const listProps = { nodes, resolved: (status: string) => isResolved(status as IssueStatus), onOpen: openFromList, localWorkspace };
  /** The grammar's text alternative: a toggle button, pressed while the list stands in for the canvas. */
  const listToggle = unified ? (
    <Button type="button" variant="outline" size="sm" aria-pressed={asList} data-graph-list-toggle onClick={() => setAsList((on) => !on)}>
      <ListIcon className="size-3.5" aria-hidden />
      List
    </Button>
  ) : null;

  /*
    On a phone (unified workflow) the legend and the canvas's controls are ONE line that scrolls
    sideways, as the quick filters do, rather than wrapping into rows that each hold a control or
    two beside empty space; a fade at its end says there is more. Its buttons keep their desk size
    (32px) and reach 44px through an invisible area (7px round a bordered one's padding box), which
    the line's 8px of padding leaves unclipped.
  */
  const oneLine = unified && !desk;
  return (
    <>
      <div
        className={
          oneLine
            ? "staple-momentum staple-no-scrollbar flex shrink-0 flex-nowrap items-center gap-3 overflow-x-auto py-2 pr-6 [mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)] [&>*]:shrink-0 [&_button]:relative [&_button]:min-h-0 [&_button]:before:absolute [&_button]:before:-inset-y-[7px] [&_button]:before:inset-x-0 [&_button]:before:content-['']"
            : "flex shrink-0 flex-wrap items-center justify-between gap-2"
        }
        data-graph-controls-line={oneLine ? "" : undefined}
      >
        {legend}
        {ticket ? (
          <div className="flex flex-wrap items-center gap-1.5">{listToggle}</div>
        ) : (
        <div className={oneLine ? "flex flex-nowrap items-center gap-1.5" : "flex flex-wrap items-center gap-1.5"}>
          <GraphToolbar
            mode={mode}
            onMode={setMode}
            doneMode={doneMode}
            onDoneMode={setDoneMode}
            hasTarget={hasTarget}
            onExport={(format) => void exportView(format)}
            {...(tasks ? { onCopyLink: copyLink } : {})}
            copied={copied}
          />
          <EpicPicker
            epics={epics}
            selected={epicFilters}
            onToggleSelect={toggleEpicFilter}
            onClearSelection={clearEpicFilters}
            collapsed={collapsed}
            onSetCollapse={setEpicCollapse}
            onCollapseAll={collapseAll}
            onExpandAll={expandAll}
          />
          {/*
            O4a's hand-off (STA-133): the label was lowercase because that file deliberately
            left this button alone. Sentence case matches every other word in this row —
            View, Copy link, Export — and the picker's Collapse all / Expand all.
          */}
          {/* In lanes nothing is dragged, so there is nothing to put back. */}
          {lanes ? null : (
            <Button type="button" variant="outline" size="sm" onClick={autoArrange}>
              Auto-arrange
            </Button>
          )}
          {actions ? <div className="flex items-center gap-1.5">{listToggle}{actions}</div> : listToggle}
        </div>
        )}
      </div>
      {asList ? (
        <GraphEdgeList
          {...listProps}
          links={links}
          className={tasks ? undefined : "flex-none overflow-visible"}
          footer={lanes && verified.length > 0 ? <VerifiedWithList lanes={lanes} edges={verified} {...listProps} /> : null}
        />
      ) : (
      <div ref={canvasBox} className={CANVAS_CLASS} data-testid="graph-canvas">
        <ReactFlow<GraphFlowNode>
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onNodeDragStop={onNodeDragStop}
          onNodeClick={onNodeClick}
          onNodeMouseEnter={onNodeMouseEnter}
          onNodeMouseLeave={onNodeMouseLeave}
          // Dependencies are a store write, never a canvas gesture.
          nodesConnectable={false}
          {...(ticket || lanes ? { nodesDraggable: false } : {})}
          elementsSelectable={false}
          proOptions={{ hideAttribution: false }}
          minZoom={0.1}
          maxZoom={2}
          // Only on the first arrangement: re-fitting after every poll would yank the
          // viewport out from under someone who had zoomed in on a corner.
          // A canvas inside another page frames itself (FitOnShape).
          fitView={ticket || !!lanes || (tasks && fitOnArrival)}
          // A phone frames the first screen of the graph at a readable zoom — phone-fit.ts.
          // Checkpoint pills and lane labels extend beyond the task layout.
          // Frame them on mount, including when the nodes arrive with fixed dimensions.
          fitViewOptions={ticket || lanes ? { padding: 0.16, maxZoom: 1 } : fitOptions}
        >
          <Background gap={20} size={1} />
          <Controls showInteractive={false} />
          {/* A read-only canvas, and a Map inside another page, frame what they draw whenever its shape changes. */}
          {tasks ? <RevealOnMap asked={revealAsked} selected={session.selection?.ref ?? null} target={revealTarget} /> : null}
          {!tasks ? <FitOnShape signature={lanes ? `${signature}|lanes:${lanes.lanes.length}:${lanes.checkpointEdges.length}` : signature} readable={!ticket} nodes={layoutNodes} box={canvasBox} whole={lanes !== null} /> : null}
          {ticket ? null : (
          <MiniMap
            pannable
            zoomable
            // A collapsed epic shows its AGGREGATE status, so the minimap keeps saying
            // the same thing the canvas does at whatever level it is currently drawn.
            nodeColor={minimapColor}
            nodeStrokeWidth={0}
            // On a phone the minimap is a third of the canvas and says less than the
            // canvas beside it; pinch and drag do its job there.
            className="!bg-card max-[719px]:!hidden"
          />
          )}
        </ReactFlow>
      </div>
      )}
    </>
  );
}

