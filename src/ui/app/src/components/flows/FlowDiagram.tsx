/**
 * A flow drawn: its stages on a line, the ways between them, and the tickets on it. Read, a stage and a
 * ticket are buttons where pressing one does something and words where it does not, the canvas moves under
 * a drag, and it fits itself to its box until someone moves it. With `edit` the same canvas is edited in
 * place: a stage is dragged, a way out is drawn from its handle, and a block is dropped on it. What each of
 * those does to the flow is the caller's. Where things go is `flow-layout.ts`; React Flow is the canvas they
 * are drawn on.
 *
 * Every instance has arrowheads of its own. A marker is found by id in the whole document, so two
 * diagrams that shared one would both lose theirs with the first to leave the page.
 */
import { createContext, memo, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { Background, Handle, MiniMap, Position, ReactFlow, ReactFlowProvider, useReactFlow, useStore, type Edge, type EdgeProps, type Node, type NodeChange, type NodeProps, type OnConnectEnd } from "@xyflow/react";
import { ShieldCheck, Tags, Ticket, TriangleAlert } from "lucide-react";
import type { FlowTicket, FlowTicketState, TrailStep } from "../../../../../core/flow-tickets";
import type { Flow } from "../../../../../core/flows/model";
import { CanvasKey } from "@/views/graph/EdgeLegend";
import { CanvasBar, CanvasViewOptions, GraphOverflow, MenuButton } from "@/views/graph/GraphToolbar";
import { CanvasZoomControls } from "@/views/graph/GraphZoomControls";
import { cn } from "@/lib/utils";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { columnOf, layoutFlow, placeStage, TERMINAL_SIZE, TOKENS_SHOWN, type EdgeLine, type Box, type LaidEdge, type LaidStage, type Point } from "./flow-layout";
import { outcomeFacts, iconOf, pathWords, stageFacts, stageLine, wayTaken, type WayStep } from "./flow-words";
import { stateSentence } from "./ticket-words";
import "@/styles/graph.css";
import "./flows.css";

export interface FlowGraphScreen {
  compact: boolean;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
}

export interface FlowDiagramProps {
  /** Reading a graph on the Flows page, with its own toolbar. */
  screen?: FlowGraphScreen;
  flow: Flow;
  /** The tickets on it, in the order they are listed. One at a stage this version does not have is not drawn. */
  tickets?: readonly FlowTicket[];
  selected?: { readonly stage: string | null; readonly ticket: string | null };
  /** The selected ticket's trail: the way it took is lit. */
  steps?: readonly TrailStep[] | null;
  /** A ticket's token is under the pointer or has the focus; null once it is not. `peeked` is the answer: its way is lit instead. */
  onPeek?: (ref: string | null) => void;
  peeked?: { readonly ticket: string; readonly steps: readonly TrailStep[] } | null;
  /** A way to light that no ticket on the drawing has gone: the one a test says a finished ticket would. */
  way?: readonly WayStep[] | null;
  /** Only tickets in this state are drawn at full strength. */
  state?: FlowTicketState | null;
  onStage?: (stage: string) => void;
  onTicket?: (ref: string) => void;
  /** What lies over its right side, in pixels: what is selected is kept clear of it. */
  covered?: number;
  /** The stages a version changes the drawing by: drawn as new. */
  added?: ReadonlySet<string>;
  /** One sentence over the canvas. */
  hint?: string;
  edit?: FlowDiagramEdit;
  /** The smallest it is drawn to fit. A flow with no room for that is centred on what is selected instead. */
  legible?: number;
  /** When the graph fills the page, the wheel zooms it just as on Graph. */
  fullPage?: boolean;
  className?: string;
}

/** The canvas being edited. It asks; the caller changes the flow. */
export interface FlowDiagramEdit {
  /** The outcome selected on the selected stage, by its place there. */
  readonly outcome: number | null;
  /** What is wrong, in a few words, on the stage it is wrong at. */
  readonly flags: readonly { readonly stage: string; readonly outcome?: number; readonly words: string; readonly message: string; /** Not wrong, but to be looked at. */ readonly look?: true }[];
  readonly onOutcome: (stage: string, index: number) => void;
  /** The empty canvas was pressed. */
  readonly onClear: () => void;
  readonly onPlace: (stage: string, at: Point) => void;
  /** The kinds of outcome a stage takes, asked for once a way is drawn from it. */
  readonly kinds: (stage: string) => readonly { readonly id: string; readonly label: string; readonly description: string }[];
  readonly onConnect: (from: string, to: string, kind: string) => void;
  readonly onDrop: (block: string, at: Point) => void;
}
/** What a block of the palette is dragged as. */
export const BLOCK_TYPE = "application/x-staple-flow-block";

const LINE_WORDS: Readonly<Record<EdgeLine, string>> = { forward: "forward", back: "back", exit: "exit" };
const NONE: readonly FlowTicket[] = [];
/** Clear room round the drawing when it is fitted: beside it, over it, and under it for the controls. */
const ROOM = { x: 28, top: 22, bottom: 30 };
const [MIN_ZOOM, MAX_ZOOM] = [0.001, 2];
/** Where a way has to be seen whole beside a panel, its shape matters more than its words. */
const CLEAR = { x: 10, zoom: 0.15 };

interface StageData extends Record<string, unknown> {
  laid: LaidStage;
  tickets: readonly FlowTicket[];
  selected: boolean;
  dim: boolean;
  /** The tone of the selected ticket at this stage. */
  tone: FlowTicketState | null;
  ticket: string | null;
  state: FlowTicketState | null;
  added: boolean;
  /** Being edited, and what is wrong there. */
  edit: { readonly flag: string | null; readonly message: string; readonly tone: "risk" | "look" } | null;
}
interface WayData extends Record<string, unknown> {
  laid: LaidEdge;
  lit: boolean;
  /** Lit, and only taken to have been gone. */
  assumed: boolean;
  dim: boolean;
  risk: boolean;
}

/** What a node calls back, and the instance's marker prefix: kept out of the nodes' data so a refresh does not redraw them. */
const Instance = createContext<{ onStage?: (stage: string) => void; onTicket?: (ref: string) => void; onPeek?: (ref: string | null) => void; onWay?: (laid: LaidEdge) => void; marker: string }>({ marker: "" });

const nodeTypes = { stage: memo(StageNode), terminal: memo(TerminalNode) };
const edgeTypes = { way: memo(WayEdge) };

export function FlowDiagram(props: FlowDiagramProps) {
  return <ReactFlowProvider><Diagram {...props} /></ReactFlowProvider>;
}

function Diagram({ flow, tickets = NONE, selected, steps, onPeek, peeked = null, way: tested = null, state = null, onStage, onTicket, covered = 0, added, hint, edit, legible = 0.4, fullPage = false, screen, className }: FlowDiagramProps) {
  const marker = `flow${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [showTickets, setShowTickets] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [keyOpen, setKeyOpen] = useState(false);
  const [minimap, setMinimap] = useState(false);
  const toggleKey = () => setKeyOpen(!keyOpen);
  const toggleMinimap = () => setMinimap(!minimap);
  const hideTickets = !!screen && !showTickets;
  const narrow = useStore((store) => store.width < 640);
  const compact = narrow || !!screen?.compact;
  const at = useMemo(() => {
    const held = new Map<string, FlowTicket[]>();
    if (hideTickets) return held;
    for (const ticket of tickets) if (ticket.state !== "finished") held.set(ticket.stage.id, [...(held.get(ticket.stage.id) ?? []), ticket]);
    return held;
  }, [tickets, hideTickets]);
  const editing = edit !== undefined;
  // The stage under the pointer, before it is let go: the ways to it follow.
  const [drag, setDrag] = useState<{ stage: string; at: Point } | null>(null);
  const shown = useMemo(() => (drag && editing ? placeStage(flow, drag.stage, drag.at) : flow), [flow, drag, editing]);
  const layout = useMemo(() => layoutFlow(shown, Object.fromEntries([...at].map(([id, held]) => [id, held.length])), editing ? pathWords : undefined), [shown, at, editing]);
  const chosen = tickets.find((ticket) => ticket.ref === selected?.ticket) ?? null;
  const under = tickets.find((ticket) => ticket.ref === peeked?.ticket) ?? null;
  const [lit, along] = under ? [under, peeked!.steps] : [chosen, steps];
  const way = useMemo(() => {
    const last = tested?.at(-1);
    if (last) return wayTaken(layout, { stage: last.to ?? last.stage }, tested!);
    return lit && along ? wayTaken(layout, lit, along) : null;
  }, [layout, lit, along, tested]);

  const flags = edit?.flags;
  const outcome = edit?.outcome ?? null;
  const nodes = useMemo(() => layout.stages.map((laid): Node<StageData> => ({
    id: laid.id, type: laid.role ? "terminal" : "stage", position: { x: laid.x, y: laid.y },
    width: laid.width, height: laid.height, measured: { width: laid.width, height: laid.height }, handles: HANDLES(laid), draggable: editing && !laid.stage.unknown,
    data: {
      laid, tickets: at.get(laid.id) ?? NONE, selected: selected?.stage === laid.id && outcome === null, dim: way !== null && !way.stages.has(laid.id),
      tone: chosen?.stage.id === laid.id ? chosen.state : null, ticket: chosen?.ref ?? null, state,
      added: added?.has(laid.id) === true, edit: flags ? flagOf(flags.filter((flag) => flag.stage === laid.id)) : null,
    },
  })), [layout, at, selected?.stage, chosen, way, state, editing, added, flags, outcome]);
  const edges = useMemo(() => layout.edges.map((laid): Edge<WayData> => {
    const assumed = way?.assumed.has(laid.id) === true;
    const lit = assumed || way?.edges.has(laid.id) === true || (outcome !== null && laid.from === selected?.stage && laid.outcomes.includes(outcome));
    const risk = flags?.some((flag) => !flag.look && flag.stage === laid.from && flag.outcome !== undefined && laid.outcomes.includes(flag.outcome)) === true;
    return { id: laid.id, type: "way", source: laid.from, target: laid.to, zIndex: lit ? 1 : 0, data: { laid, lit, assumed, dim: way !== null && !lit, risk } };
  }), [layout, way, outcome, selected?.stage, flags]);

  const { x, y, width, height } = layout.bounds;
  const open = layout.stages.find(({ id }) => id === (chosen?.stage.id ?? selected?.stage));
  const { controls, moved } = useFitted({ x, y, width, height }, open && !tested ? { ...open, covered } : null, legible, editing ? flow.stages.length : null, tested ? covered : 0);
  const latest = useRef(edit);
  latest.current = edit;
  // Pressed again, a line that stands for several outcomes selects the next of them. A place in one stage is not the same place in another.
  const pressed = useRef({ stage: selected?.stage, outcome });
  pressed.current = { stage: selected?.stage, outcome };
  const onWay = useCallback(({ from, outcomes }: LaidEdge) => {
    const { stage, outcome: last } = pressed.current;
    latest.current?.onOutcome(from, outcomes[(stage === from && last !== null ? outcomes.indexOf(last) + 1 : 0) % outcomes.length]!);
    // A line takes no focus of its own, and the keys of what is selected are the canvas's.
    host.current?.focus({ preventScroll: true });
  }, []);
  const host = useRef<HTMLDivElement>(null);
  const instance = useMemo(() => ({ onStage, onTicket, onPeek, marker, ...(editing ? { onWay } : {}) }), [onStage, onTicket, onPeek, marker, editing, onWay]);
  const { asking, ...canvas } = useEditing(layout.stages, latest, setDrag);
  const lines = (["forward", "back", "exit"] as const).filter((line) => layout.edges.some((edge) => edge.line === line && (screen || edge.label !== "")));

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "+" || event.key === "=") controls.zoomIn();
    else if (event.key === "-") controls.zoomOut();
    else if (event.key === "0" || event.key === "1") controls.fit();
    else if (screen && event.key === "?") toggleKey();
    else if (screen && !compact && event.key.toLowerCase() === "m") toggleMinimap();
    else if (!arrowed(event, layout.stages, host.current, editing)) return;
    event.preventDefault();
  };

  const legend = (
    <ul role="list" aria-label="What the lines mean" className="staple-flow-legend">
      {lines.map((line) => <li key={line} data-line={line}><svg aria-hidden width="24" height="2"><line x1="0" y1="1" x2="24" y2="1" /></svg>{LINE_WORDS[line]}</li>)}
      {way?.assumed.size ? <li data-line="assumed"><svg aria-hidden width="24" height="2"><line x1="0" y1="1" x2="24" y2="1" /></svg>assumed</li> : null}
    </ul>
  );
  const stages = layout.stages.filter(({ role }) => !role).length;
  const links = layout.edges.length;
  return (
    <Instance value={instance}>
      <div ref={host} tabIndex={editing ? -1 : undefined} className={cn("staple-flow flex flex-col", screen && "staple-graph-chrome", className)}
        data-flow-diagram="" data-editing={editing ? "" : undefined} data-flow-graph={screen ? "" : undefined}
        data-hide-labels={screen && !showLabels ? "" : undefined} onKeyDown={onKeyDown} onPointerLeave={() => onPeek?.(null)}>
        {screen ? (
          <CanvasBar surface="flows" {...screen} compact={compact} fullscreenTitle={flow.name} shortcut={screen.compact ? "F" : "Shift+F"}
            summary={`${plural(stages, "stage")} · ${plural(links, "link")}`}>
            <CanvasViewOptions compact={compact} viewLabel={hideTickets || !showLabels ? "View: Custom" : "View"}>
              <MenuButton label="Tickets" icon={<Ticket aria-hidden />} pressed={showTickets} onClick={() => setShowTickets(!showTickets)} />
              <MenuButton label="Outcome labels" icon={<Tags aria-hidden />} pressed={showLabels} onClick={() => setShowLabels(!showLabels)} />
            </CanvasViewOptions>
            <GraphOverflow compact={compact} showListToggle={false} keyOpen={keyOpen} onToggleKey={toggleKey}
              showMinimapToggle={!compact} minimapOpen={minimap} onToggleMinimap={toggleMinimap} />
          </CanvasBar>
        ) : null}
        <div className={screen ? "staple-graph-stage focus-ring-inset" : "relative min-h-0 flex-1"}
          tabIndex={screen ? 0 : undefined} data-testid={screen ? "graph-canvas" : undefined}>
          <Twin flow={flow} at={at} />
          <Markers id={marker} editing={editing} />
          <div role="application" aria-label={`${flow.name}, diagram`} className="size-full">
            <ReactFlow<Node<StageData>, Edge<WayData>>
              nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
              nodesDraggable={editing} nodesConnectable={editing} nodesFocusable={false} edgesFocusable={false} elementsSelectable={false}
              zoomOnScroll={fullPage} panOnScroll={false} preventScrolling={fullPage} zoomOnDoubleClick={false}
              minZoom={MIN_ZOOM} maxZoom={MAX_ZOOM} onMoveStart={moved} disableKeyboardA11y {...(editing ? canvas : {})}
            >
              <Background gap={20} size={1} />
              {screen && !compact && minimap ? <MiniMap pannable zoomable nodeColor="var(--text-tertiary)" /> : null}
            </ReactFlow>
          </div>
          <CanvasZoomControls onZoomIn={controls.zoomIn} onZoomOut={controls.zoomOut} onFit={controls.fit} />
          {hint ? <p className="staple-flow-hint" style={covered ? { maxWidth: `calc(100% - ${covered + 32}px)` } : undefined}>{hint}</p> : null}
          {asking}
          {screen ? <CanvasKey open={keyOpen} onToggle={toggleKey}>{legend}</CanvasKey> : lines.length > 1 || way?.assumed.size ? legend : null}
        </div>
      </div>
    </Instance>
  );
}

const flagOf = (flags: FlowDiagramEdit["flags"]): StageData["edit"] => ({ flag: flags.length ? `${flags[0]!.words}${flags.length > 1 ? ` +${flags.length - 1}` : ""}` : null, message: flags.map(({ message }) => message).join("\n"), tone: flags.length && flags.every(({ look }) => look) ? "look" : "risk" });

/** What a person does on the canvas while it is edited: what React Flow calls, and the menu a new way asks its kind in. */
function useEditing(stages: readonly LaidStage[], edit: { readonly current: FlowDiagramEdit | undefined }, onDrag: (drag: { stage: string; at: Point } | null) => void) {
  const { screenToFlowPosition } = useReactFlow();
  const [asked, setAsked] = useState<{ from: string; to: string; at: Point; kinds: ReturnType<FlowDiagramEdit["kinds"]> } | null>(null);
  const laid = useRef(stages);
  laid.current = stages;
  const column = useCallback((id: string, at: Point) => {
    const stage = laid.current.find((each) => each.id === id);
    return stage ? columnOf(stage, at) : at;
  }, []);
  const canvas = useMemo(() => ({
    nodeDragThreshold: 3, elevateNodesOnSelect: false,
    onNodesChange: (changes: NodeChange<Node<StageData>>[]) => {
      for (const change of changes) if (change.type === "position" && change.dragging && change.position) onDrag({ stage: change.id, at: column(change.id, change.position) });
    },
    onNodeDragStop: (_: unknown, node: Node<StageData>) => {
      onDrag(null);
      edit.current?.onPlace(node.id, column(node.id, node.position));
    },
    onPaneClick: () => edit.current?.onClear(),
    onConnectEnd: ((event, { fromNode }) => {
      const { clientX: x, clientY: y } = "changedTouches" in event ? event.changedTouches[0]! : event;
      const to = document.elementFromPoint(x, y)?.closest<HTMLElement>(".react-flow__node")?.dataset.id;
      if (!fromNode || !to || laid.current.find(({ id }) => id === to)?.role === "entry") return;
      const kinds = edit.current?.kinds(fromNode.id) ?? [];
      if (kinds.length === 1) edit.current!.onConnect(fromNode.id, to, kinds[0]!.id);
      else if (kinds.length) setAsked({ from: fromNode.id, to, at: { x, y }, kinds });
    }) satisfies OnConnectEnd,
    onDragOver: (event: DragEvent) => {
      if (!event.dataTransfer.types.includes(BLOCK_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    onDrop: (event: DragEvent) => {
      const block = event.dataTransfer.getData(BLOCK_TYPE);
      if (!block) return;
      event.preventDefault();
      const { x, y } = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      edit.current?.onDrop(block, { x: x - 74, y: y - 33 });
    },
  }), [column, edit, onDrag, screenToFlowPosition]);
  const asking = asked ? (
    <DropdownMenu open onOpenChange={(open) => !open && setAsked(null)}>
      <DropdownMenuTrigger asChild><span aria-hidden className="fixed size-0" style={{ left: asked.at.x, top: asked.at.y }} /></DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64" data-flow-kinds="">
        <DropdownMenuLabel className="text-label font-normal tracking-normal normal-case">What takes a ticket this way</DropdownMenuLabel>
        {asked.kinds.map(({ id, label, description }) => (
          <DropdownMenuItem key={id} className="flex-col items-start gap-0 text-body" onSelect={() => edit.current?.onConnect(asked.from, asked.to, id)}>{label}<span className="text-label text-text-tertiary">{description}</span></DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null;
  return { ...canvas, asking };
}

/** Where React Flow thinks a line meets a stage. The lines themselves are the layout's. */
const HANDLES = ({ width, height, role }: LaidStage) => [
  { type: "target" as const, position: Position.Left, x: 0, y: role ? width / 2 : 22, width: 0, height: 0 }, { type: "source" as const, position: Position.Right, x: width, y: role ? width / 2 : 22, width: 0, height: 0 },
  ...(role ? [] : [{ id: "under", type: "source" as const, position: Position.Bottom, x: width / 2, y: height, width: 0, height: 0 }]),
];

/**
 * The view fitted to the drawing at its own size or smaller, again whenever either changes, until a person
 * moves it. While it is edited it is fitted as that begins and as a stage comes or goes (`stages`), and holds
 * still under everything else, but for a way to look at with something over the canvas (`clear`, in pixels):
 * all of it is fitted beside that, and put back once it is gone.
 */
function useFitted({ x, y, width, height }: Box, kept: (Box & { covered: number }) | null, legible: number, stages: number | null, clear: number) {
  const { setViewport, getViewport, zoomIn, zoomOut } = useReactFlow();
  const across = useStore((store) => store.width) - clear;
  const down = useStore((store) => store.height);
  const viewMode = useRef<"auto" | "overview" | "manual">("auto");
  const covered = kept?.covered ?? 0;
  const keptRight = kept && covered ? kept.x + kept.width : null;
  const [middleX, middleY] = kept ? [kept.x + kept.width / 2, kept.y + kept.height / 2] : [null, null];
  const fit = useCallback(() => {
    const overview = viewMode.current === "overview";
    const available = overview ? across - covered : across;
    if (available <= 0 || !down) return;
    // Fit is an explicit request to see every stage, even on a phone. Keep that view through selection.
    const side = clear ? CLEAR.x : ROOM.x;
    const whole = Math.min(1, (available - side * 2) / width, (down - ROOM.top - ROOM.bottom) / height);
    const zoom = Math.max(whole, overview ? MIN_ZOOM : clear ? CLEAR.zoom : legible);
    if (!overview && !clear && whole < legible && middleX !== null) {
      // No room for all of it: the stage in the middle, and no more empty canvas beside an end than when it fits.
      const along = (box: number, start: number, size: number, middle: number, [before, after]: readonly [number, number]) =>
        size * zoom <= box - before - after ? before + (box - before - after - size * zoom) / 2 - start * zoom : Math.min(before - start * zoom, Math.max(box - after - (start + size) * zoom, box / 2 - middle * zoom));
      void setViewport({ x: along(across, x, width, middleX, [ROOM.x, ROOM.x]), y: along(down, y, height, middleY!, [ROOM.top, ROOM.bottom]), zoom });
      return;
    }
    const left = Math.min(Math.max(side, (available - width * zoom) / 2), keptRight === null ? Infinity : across - covered - ROOM.x - (keptRight - x) * zoom);
    const top = ROOM.top + Math.max(0, (down - ROOM.top - ROOM.bottom - height * zoom) / 2);
    void setViewport({ x: left - x * zoom, y: top - y * zoom, zoom });
  }, [across, down, x, y, width, height, keptRight, covered, clear, middleX, middleY, legible, setViewport]);
  const latest = useRef(fit);
  latest.current = fit;
  const editing = stages !== null;
  const was = useRef({ editing, stages, across, down });
  const when = editing ? `${stages} ${across} ${down} ${covered}` : fit;
  useEffect(() => {
    // Opened or left for editing the canvas is another size, however it was moved before; a stage that comes is brought into view.
    if (was.current.editing !== editing || (editing && was.current.stages !== stages)) viewMode.current = "auto";
    // Keep a manually positioned view centred through expand and restore.
    if (viewMode.current !== "manual") latest.current();
    else if (down && was.current.down && (down !== was.current.down || across !== was.current.across)) {
      const view = getViewport();
      void setViewport({ ...view, x: view.x + (across - was.current.across) / 2, y: view.y + (down - was.current.down) / 2 });
    }
    was.current = { editing, stages, across, down };
  }, [when, editing, stages, across, down, getViewport, setViewport]);
  return {
    controls: useMemo(() => ({
      fit: () => { viewMode.current = "overview"; fit(); },
      zoomIn: () => { viewMode.current = "manual"; void zoomIn({ duration: 160 }); },
      zoomOut: () => { viewMode.current = "manual"; void zoomOut({ duration: 160 }); },
    }), [fit, zoomIn, zoomOut]),
    // Only a person's own drag or pinch comes with an event.
    moved: useCallback((event: unknown) => { if (event) viewMode.current = "manual"; }, []),
  };
}

/** The arrow keys walk the stages, across in the order they are drawn. */
function arrowed(event: KeyboardEvent, stages: readonly LaidStage[], host: HTMLElement | null, ends: boolean): boolean {
  const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
  const from = (event.target as HTMLElement).dataset?.flowStage;
  if (step === 0 || from === undefined || !host) return false;
  const row = stages.filter((stage) => ends || !stage.role).sort((a, b) => a.x - b.x);
  const next = row[row.findIndex(({ id }) => id === from) + step];
  if (next) host.querySelector<HTMLElement>(`[data-flow-stage="${CSS.escape(next.id)}"]`)?.focus();
  return true;
}

function Markers({ id, editing }: { id: string; editing: boolean }) {
  return (
    <svg aria-hidden className="absolute size-0">
      <defs>
        {["rest", "lit", "dim", ...(editing ? ["risk"] : [])].map((strength) => (
          <marker key={strength} id={`${id}-${strength}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
            <path d="M2 1L8 5L2 9" className="staple-flow-arrow" data-strength={strength} />
          </marker>
        ))}
      </defs>
    </svg>
  );
}

function WayEdge({ data }: EdgeProps<Edge<WayData>>) {
  const { marker, onWay } = useContext(Instance);
  const { laid, lit, assumed, dim, risk } = data!;
  const strength = risk ? "risk" : lit ? "lit" : dim ? "dim" : "rest";
  const { x, y, anchor, width, tight } = laid.labelAt;
  const left = anchor === "start" ? x : anchor === "end" ? x - width : x - width / 2;
  return (
    <g className="staple-flow-way" data-flow-way={laid.id} data-line={laid.line} data-strength={strength} data-lit={lit ? "" : undefined} data-assumed={assumed ? "" : undefined} onClick={onWay ? () => onWay(laid) : undefined}>
      {onWay ? <path d={laid.path} className="staple-flow-way-hit" /> : null}
      {/* A lit way is drawn whole, over the shared lane it runs along. */}
      {lit ? <path d={laid.path} className="staple-flow-way-under" /> : null}
      <path d={lit ? laid.path : laid.drawn} markerEnd={lit || laid.arrow ? `url(#${marker}-${strength})` : undefined} />
      {laid.label ? (
        <foreignObject x={left} y={y - 8} width={width} height={16}>
          <span className="staple-flow-label" data-anchor={anchor} data-tight={tight ? (laid.label.length > 7 ? "long" : "") : undefined}><span title={laid.label}>{laid.label}</span>{laid.chip ? <span className="staple-flow-chip" title={laid.chip}>{laid.chip}</span> : null}</span>
        </foreignObject>
      ) : null}
    </g>
  );
}

function StageNode({ data }: NodeProps<Node<StageData>>) {
  const { onStage } = useContext(Instance);
  const { laid: { stage, height }, tickets, selected, dim, tone, ticket: chosen, state, added, edit } = data;
  const facts = stageFacts(stage);
  const Icon = iconOf(stage);
  const waiting = tickets.some((ticket) => ticket.state === "needs_you");
  const shown = tickets.slice(0, TOKENS_SHOWN);
  // The selected one is always among those named.
  const picked = tickets.find(({ ref }) => ref === chosen);
  if (picked && !shown.includes(picked)) shown[TOKENS_SHOWN - 1] = picked;
  return (
    <div className="staple-flow-stage nopan" style={{ height }} data-selected={selected ? "" : undefined} data-dim={dim ? "" : undefined} data-tone={tone ?? undefined} data-added={added ? "" : undefined} data-flagged={edit?.flag ? edit.tone : undefined}>
      <Handles connectable={edit !== null} />
      {onStage ? <button type="button" className="staple-flow-stage-button" data-flow-stage={stage.id} aria-pressed={selected} aria-label={stageName(stage.name, facts.kind, facts.gates.length, edit ? null : tickets.length)} aria-description={edit?.message || undefined} onClick={() => onStage(stage.id)} /> : null}
      <div className="staple-flow-stage-head">
        <span className="staple-flow-kind"><Icon aria-hidden /></span>
        <span className="staple-flow-stage-name" title={stage.name}>{stage.name}</span>
        {tickets.length ? <span className="staple-flow-count" data-waiting={waiting ? "" : undefined}>{tickets.length}</span> : null}
      </div>
      <p className="staple-flow-stage-line" title={stageLine(facts)}><ShieldCheck aria-hidden /><span>{stageLine(facts)}</span></p>
      {tickets.length ? (
        <ul role="list" className="staple-flow-tokens" aria-label={`Tickets at ${stage.name}`}>
          {shown.map((ticket) => (
            <li key={ticket.ref}><Token ticket={ticket} chosen={ticket.ref === chosen} dim={(chosen !== null && ticket.ref !== chosen) || (state !== null && ticket.state !== state)} /></li>
          ))}
          {tickets.length > TOKENS_SHOWN ? <li className="staple-flow-more">+{tickets.length - TOKENS_SHOWN}</li> : null}
        </ul>
      ) : null}
      <Flag edit={edit} />
    </div>
  );
}

const Flag = ({ edit }: { edit: StageData["edit"] }) => (edit?.flag ? <span className="staple-flow-flag" data-flow-flag="" data-tone={edit.tone} title={edit.message}><TriangleAlert aria-hidden /><span>{edit.flag}</span></span> : null);

function Token({ ticket, chosen, dim }: { ticket: FlowTicket; chosen: boolean; dim: boolean }) {
  const { onTicket, onPeek } = useContext(Instance);
  const drawn = { className: "staple-flow-token", "data-flow-token": ticket.ref, "data-state": ticket.state, "data-dim": dim ? "" : undefined, title: ticket.title };
  const words = (
    <>
      <span className="staple-flow-token-dot" aria-hidden />
      {ticket.ref}
      {ticket.round > 1 ? <span>r{ticket.round}</span> : null}
      {ticket.newer && ticket.version.number !== null ? <span>v{ticket.version.number}</span> : null}
    </>
  );
  if (!onTicket) return <span {...drawn} data-chosen={chosen ? "" : undefined}>{words}</span>;
  return (
    <button
      type="button" {...drawn} aria-pressed={chosen} aria-label={tokenName(ticket)} onClick={() => onTicket(ticket.ref)}
      // A finger has no hover, and a click's focus is not a look.
      onPointerEnter={({ pointerType }) => pointerType !== "touch" && onPeek?.(ticket.ref)} onPointerLeave={() => onPeek?.(null)}
      onFocus={({ currentTarget }) => currentTarget.matches(":focus-visible") && onPeek?.(ticket.ref)} onBlur={() => onPeek?.(null)}
    >
      {words}
    </button>
  );
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;
const stageName = (name: string, kind: string, gates: number, tickets: number | null): string => [name, `${kind.toLowerCase()} stage`, plural(gates, "gate"), tickets !== null && plural(tickets, "ticket")].filter(Boolean).join(", ");
const tokenName = (ticket: FlowTicket): string =>
  [ticket.ref, ticket.stage.name, ticket.round > 1 && `round ${ticket.round}${ticket.cap === null ? "" : ` of ${ticket.cap}`}`, stateSentence(ticket)].filter(Boolean).join(", ");

function TerminalNode({ data }: NodeProps<Node<StageData>>) {
  const { onStage } = useContext(Instance);
  const { stage, role } = data.laid;
  const { edit, selected, added, dim } = data;
  const Icon = iconOf(stage);
  return (
    <div className="staple-flow-terminal nopan" style={{ width: TERMINAL_SIZE }} data-dim={dim ? "" : undefined} data-selected={selected ? "" : undefined} data-added={added ? "" : undefined} data-role={role}>
      <Handles connectable={edit !== null} role={role} />
      {/* Nothing is read of where a flow starts and ends. It is only opened to be changed. */}
      {edit && onStage ? <button type="button" className="staple-flow-stage-button" data-flow-stage={stage.id} aria-pressed={selected} aria-label={stage.name} aria-description={edit.message || undefined} onClick={() => onStage(stage.id)} /> : null}
      <span className="staple-flow-terminal-mark"><Icon aria-hidden /></span>
      <span className="staple-flow-terminal-name">{stage.name}</span>
      <Flag edit={edit} />
    </div>
  );
}

/** A way is drawn from either of a stage's own handles; one that arrives lands anywhere on it. */
function Handles({ connectable, role }: { connectable: boolean; role?: LaidStage["role"] }) {
  const out = connectable && role !== "exit";
  return (
    <>
      {role === "entry" && connectable ? null : <Handle type="target" position={Position.Left} isConnectable={connectable} isConnectableStart={false} />}
      {role === "exit" && connectable ? null : <Handle type="source" position={Position.Right} isConnectable={out} />}
      {out && role === undefined ? <Handle id="under" type="source" position={Position.Bottom} isConnectable /> : null}
    </>
  );
}

/** The whole flow as a list, for a reader who does not see the canvas. */
function Twin({ flow, at }: { flow: Flow; at: ReadonlyMap<string, readonly FlowTicket[]> }) {
  return (
    <ol className="sr-only" aria-label={`Stages of ${flow.name}`}>
      {flow.stages.map((stage) => {
        const facts = stageFacts(stage);
        const outcomes = outcomeFacts(flow, stage).map(({ label, to, when }) => `${label} goes to ${to ?? "nowhere yet"}${when ? ` when ${when}` : ""}`);
        return (
          <li key={stage.id}>
            {[`${stage.name}, ${facts.kind.toLowerCase()}`, facts.gates.length && `gates: ${facts.gates.map(({ label }) => label).join(", ")}`, outcomes.length && `outcomes: ${outcomes.join("; ")}`, at.get(stage.id)?.length && `tickets: ${at.get(stage.id)!.map(tokenName).join("; ")}`].filter(Boolean).join(". ")}
          </li>
        );
      })}
    </ol>
  );
}
