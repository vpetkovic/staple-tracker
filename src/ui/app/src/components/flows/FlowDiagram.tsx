/**
 * A flow drawn: its stages on a line, the ways between them, and the tickets on it. It reads (`view`):
 * a stage and a ticket are buttons where pressing one does something and words where it does not, the
 * canvas moves under a drag, and it fits itself to its box until someone moves it. Where things go is
 * `flow-layout.ts`; React Flow is the canvas they are drawn on.
 *
 * Every instance has arrowheads of its own. A marker is found by id in the whole document, so two
 * diagrams that shared one would both lose theirs with the first to leave the page.
 */
import { createContext, memo, useCallback, useContext, useEffect, useId, useMemo, useRef, type KeyboardEvent } from "react";
import { Background, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow, useStore, type Edge, type EdgeProps, type Node, type NodeProps } from "@xyflow/react";
import { Maximize, Minus, Plus, ShieldCheck } from "lucide-react";
import type { FlowTicket, FlowTicketState, TrailStep } from "../../../../../core/flow-tickets";
import type { Flow } from "../../../../../core/flows/model";
import { cn } from "@/lib/utils";
import { layoutFlow, TERMINAL_SIZE, TOKENS_SHOWN, type EdgeLine, type Box, type LaidEdge, type LaidStage } from "./flow-layout";
import { outcomeFacts, iconOf, stageFacts, stageLine, wayTaken } from "./flow-words";
import { stateSentence } from "./ticket-words";
import "@/styles/graph.css";
import "./flows.css";

export interface FlowDiagramProps {
  flow: Flow;
  /** The tickets on it, in the order they are listed. One at a stage this version does not have is not drawn. */
  tickets?: readonly FlowTicket[];
  selected?: { readonly stage: string | null; readonly ticket: string | null };
  /** The selected ticket's trail: the way it took is lit. */
  steps?: readonly TrailStep[] | null;
  /** A ticket's token is under the pointer or has the focus; null once it is not. `peeked` is the answer: its way is lit instead. */
  onPeek?: (ref: string | null) => void;
  peeked?: { readonly ticket: string; readonly steps: readonly TrailStep[] } | null;
  /** Only tickets in this state are drawn at full strength. */
  state?: FlowTicketState | null;
  onStage?: (stage: string) => void;
  onTicket?: (ref: string) => void;
  /** What lies over its right side, in pixels: what is selected is kept clear of it. */
  covered?: number;
  /** The smallest it is drawn to fit. A flow with no room for that is centred on what is selected instead. */
  legible?: number;
  className?: string;
}

const LINE_WORDS: Readonly<Record<EdgeLine, string>> = { forward: "forward", back: "back", exit: "exit" };
const NONE: readonly FlowTicket[] = [];
/** Clear room round the drawing when it is fitted: beside it, over it, and under it for the controls. */
const ROOM = { x: 28, top: 22, bottom: 30 };
const [MIN_ZOOM, MAX_ZOOM] = [0.4, 2];

interface StageData extends Record<string, unknown> {
  laid: LaidStage;
  tickets: readonly FlowTicket[];
  selected: boolean;
  dim: boolean;
  /** The tone of the selected ticket at this stage. */
  tone: FlowTicketState | null;
  ticket: string | null;
  state: FlowTicketState | null;
}
interface WayData extends Record<string, unknown> {
  laid: LaidEdge;
  lit: boolean;
  dim: boolean;
}

/** What a node calls back, and the instance's marker prefix: kept out of the nodes' data so a refresh does not redraw them. */
const Instance = createContext<{ onStage?: (stage: string) => void; onTicket?: (ref: string) => void; onPeek?: (ref: string | null) => void; marker: string }>({ marker: "" });

const nodeTypes = { stage: memo(StageNode), terminal: memo(TerminalNode) };
const edgeTypes = { way: memo(WayEdge) };

export function FlowDiagram(props: FlowDiagramProps) {
  return <ReactFlowProvider><Diagram {...props} /></ReactFlowProvider>;
}

function Diagram({ flow, tickets = NONE, selected, steps, onPeek, peeked = null, state = null, onStage, onTicket, covered = 0, legible = MIN_ZOOM, className }: FlowDiagramProps) {
  const marker = `flow${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const at = useMemo(() => {
    const held = new Map<string, FlowTicket[]>();
    for (const ticket of tickets) if (ticket.state !== "finished") held.set(ticket.stage.id, [...(held.get(ticket.stage.id) ?? []), ticket]);
    return held;
  }, [tickets]);
  const layout = useMemo(() => layoutFlow(flow, Object.fromEntries([...at].map(([id, held]) => [id, held.length]))), [flow, at]);
  const chosen = tickets.find((ticket) => ticket.ref === selected?.ticket) ?? null;
  const under = tickets.find((ticket) => ticket.ref === peeked?.ticket) ?? null;
  const [lit, along] = under ? [under, peeked!.steps] : [chosen, steps];
  const way = useMemo(() => (lit && along ? wayTaken(layout, lit, along) : null), [layout, lit, along]);

  const nodes = useMemo(() => layout.stages.map((laid): Node<StageData> => ({
    id: laid.id, type: laid.role ? "terminal" : "stage", position: { x: laid.x, y: laid.y },
    width: laid.width, height: laid.height, measured: { width: laid.width, height: laid.height }, handles: HANDLES(laid),
    data: {
      laid, tickets: at.get(laid.id) ?? NONE, selected: selected?.stage === laid.id, dim: way !== null && !way.stages.has(laid.id),
      tone: chosen?.stage.id === laid.id ? chosen.state : null, ticket: chosen?.ref ?? null, state,
    },
  })), [layout, at, selected?.stage, chosen, way, state]);
  const edges = useMemo(() => layout.edges.map((laid): Edge<WayData> => {
    const lit = way?.edges.has(laid.id) === true;
    return { id: laid.id, type: "way", source: laid.from, target: laid.to, zIndex: lit ? 1 : 0, data: { laid, lit, dim: way !== null && !lit } };
  }), [layout, way]);

  const { x, y, width, height } = layout.bounds;
  const open = layout.stages.find(({ id }) => id === (chosen?.stage.id ?? selected?.stage));
  const { controls, moved } = useFitted({ x, y, width, height }, open ? { ...open, covered } : null, legible);
  const instance = useMemo(() => ({ onStage, onTicket, onPeek, marker }), [onStage, onTicket, onPeek, marker]);
  const lines = (["forward", "back", "exit"] as const).filter((line) => layout.edges.some((edge) => edge.line === line && edge.label !== ""));
  const host = useRef<HTMLDivElement>(null);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "+" || event.key === "=") controls.zoomIn();
    else if (event.key === "-") controls.zoomOut();
    else if (event.key === "0") controls.fit();
    else if (!arrowed(event, layout.stages, host.current)) return;
    event.preventDefault();
  };

  return (
    <Instance value={instance}>
      <div ref={host} className={cn("staple-flow", className)} data-flow-diagram="" onKeyDown={onKeyDown} onPointerLeave={() => onPeek?.(null)}>
        <Twin flow={flow} at={at} />
        <Markers id={marker} />
        <div role="application" aria-label={`${flow.name}, diagram`} className="size-full">
          <ReactFlow<Node<StageData>, Edge<WayData>>
            nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
            nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} edgesFocusable={false} elementsSelectable={false}
            zoomOnScroll={false} panOnScroll={false} preventScrolling={false} zoomOnDoubleClick={false}
            minZoom={MIN_ZOOM} maxZoom={MAX_ZOOM} onMoveStart={moved} disableKeyboardA11y
          >
            <Background gap={20} size={1} />
          </ReactFlow>
        </div>
        <div role="group" aria-label="Zoom" className="staple-flow-zoom">
          <button type="button" aria-label="Zoom in" title="Zoom in (+)" onClick={controls.zoomIn}><Plus aria-hidden /></button>
          <button type="button" aria-label="Zoom out" title="Zoom out (-)" onClick={controls.zoomOut}><Minus aria-hidden /></button>
          <button type="button" aria-label="Fit the flow" title="Fit the flow (0)" onClick={controls.fit}><Maximize aria-hidden /></button>
        </div>
        {lines.length > 1 ? (
          <ul role="list" aria-label="What the lines mean" className="staple-flow-legend">
            {lines.map((line) => <li key={line} data-line={line}><svg aria-hidden width="24" height="2"><line x1="0" y1="1" x2="24" y2="1" /></svg>{LINE_WORDS[line]}</li>)}
          </ul>
        ) : null}
      </div>
    </Instance>
  );
}

/** Where React Flow thinks a line meets a stage. The lines themselves are the layout's. */
const HANDLES = ({ width }: LaidStage) => [
  { type: "target" as const, position: Position.Left, x: 0, y: 22, width: 0, height: 0 }, { type: "source" as const, position: Position.Right, x: width, y: 22, width: 0, height: 0 },
];

/** The view fitted to the drawing at its own size or smaller, again whenever either changes, until a person moves it. */
function useFitted({ x, y, width, height }: Box, kept: (Box & { covered: number }) | null, legible: number) {
  const { setViewport, zoomIn, zoomOut } = useReactFlow();
  const across = useStore((store) => store.width);
  const down = useStore((store) => store.height);
  const held = useRef(false);
  const covered = kept?.covered ?? 0;
  const keptRight = kept && covered ? kept.x + kept.width : null;
  const [middleX, middleY] = kept ? [kept.x + kept.width / 2, kept.y + kept.height / 2] : [null, null];
  const fit = useCallback(() => {
    if (!across || !down) return;
    held.current = false;
    const whole = Math.min(1, (across - ROOM.x * 2) / width, (down - ROOM.top - ROOM.bottom) / height);
    const zoom = Math.max(MIN_ZOOM, legible, whole);
    if (whole < legible && middleX !== null) {
      // No room for all of it: the stage in the middle, and no more empty canvas beside an end than when it fits.
      const along = (box: number, start: number, size: number, middle: number, [before, after]: readonly [number, number]) =>
        size * zoom <= box - before - after ? before + (box - before - after - size * zoom) / 2 - start * zoom : Math.min(before - start * zoom, Math.max(box - after - (start + size) * zoom, box / 2 - middle * zoom));
      void setViewport({ x: along(across, x, width, middleX, [ROOM.x, ROOM.x]), y: along(down, y, height, middleY!, [ROOM.top, ROOM.bottom]), zoom });
      return;
    }
    const left = Math.min(Math.max(ROOM.x, (across - width * zoom) / 2), keptRight === null ? Infinity : across - covered - ROOM.x - (keptRight - x) * zoom);
    const top = ROOM.top + Math.max(0, (down - ROOM.top - ROOM.bottom - height * zoom) / 2);
    void setViewport({ x: left - x * zoom, y: top - y * zoom, zoom });
  }, [across, down, x, y, width, height, keptRight, covered, middleX, middleY, legible, setViewport]);
  useEffect(() => {
    if (!held.current) fit();
  }, [fit]);
  return {
    controls: useMemo(() => ({
      fit, zoomIn: () => { held.current = true; void zoomIn({ duration: 160 }); }, zoomOut: () => { held.current = true; void zoomOut({ duration: 160 }); },
    }), [fit, zoomIn, zoomOut]),
    // Only a person's own drag or pinch comes with an event.
    moved: useCallback((event: unknown) => { if (event) held.current = true; }, []),
  };
}

/** The arrow keys walk the stages, across in the order they are drawn. */
function arrowed(event: KeyboardEvent, stages: readonly LaidStage[], host: HTMLElement | null): boolean {
  const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
  const from = (event.target as HTMLElement).dataset?.flowStage;
  if (step === 0 || from === undefined || !host) return false;
  const row = stages.filter((stage) => !stage.role).sort((a, b) => a.x - b.x);
  const next = row[row.findIndex(({ id }) => id === from) + step];
  if (next) host.querySelector<HTMLElement>(`[data-flow-stage="${CSS.escape(next.id)}"]`)?.focus();
  return true;
}

function Markers({ id }: { id: string }) {
  return (
    <svg aria-hidden className="absolute size-0">
      <defs>
        {(["rest", "lit", "dim"] as const).map((strength) => (
          <marker key={strength} id={`${id}-${strength}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
            <path d="M2 1L8 5L2 9" className="staple-flow-arrow" data-strength={strength} />
          </marker>
        ))}
      </defs>
    </svg>
  );
}

function WayEdge({ data }: EdgeProps<Edge<WayData>>) {
  const { marker } = useContext(Instance);
  const { laid, lit, dim } = data!;
  const strength = lit ? "lit" : dim ? "dim" : "rest";
  const { x, y, anchor, width, tight } = laid.labelAt;
  const left = anchor === "start" ? x : anchor === "end" ? x - width : x - width / 2;
  return (
    <g className="staple-flow-way" data-flow-way={laid.id} data-line={laid.line} data-strength={strength}>
      {/* A lit way is drawn whole, over the shared lane it runs along. */}
      {lit ? <path d={laid.path} className="staple-flow-way-under" /> : null}
      <path d={lit ? laid.path : laid.drawn} markerEnd={lit || laid.arrow ? `url(#${marker}-${strength})` : undefined} />
      {laid.label ? (
        <foreignObject x={left} y={y - 8} width={width} height={16}>
          <span className="staple-flow-label" data-anchor={anchor} data-tight={tight ? (laid.label.length > 7 ? "long" : "") : undefined}><span title={laid.label}>{laid.label}</span></span>
        </foreignObject>
      ) : null}
    </g>
  );
}

function StageNode({ data }: NodeProps<Node<StageData>>) {
  const { onStage } = useContext(Instance);
  const { laid: { stage, height }, tickets, selected, dim, tone, ticket: chosen, state } = data;
  const facts = stageFacts(stage);
  const Icon = iconOf(stage);
  const waiting = tickets.some((ticket) => ticket.state === "needs_you");
  const shown = tickets.slice(0, TOKENS_SHOWN);
  // The selected one is always among those named.
  const picked = tickets.find(({ ref }) => ref === chosen);
  if (picked && !shown.includes(picked)) shown[TOKENS_SHOWN - 1] = picked;
  return (
    <div className="staple-flow-stage nopan" style={{ height }} data-selected={selected ? "" : undefined} data-dim={dim ? "" : undefined} data-tone={tone ?? undefined}>
      <Handles />
      {onStage ? <button type="button" className="staple-flow-stage-button" data-flow-stage={stage.id} aria-pressed={selected} aria-label={stageName(stage.name, facts.kind, facts.gates.length, tickets.length)} onClick={() => onStage(stage.id)} /> : null}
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
    </div>
  );
}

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
const stageName = (name: string, kind: string, gates: number, tickets: number): string => `${name}, ${kind.toLowerCase()} stage, ${plural(gates, "gate")}, ${plural(tickets, "ticket")}`;
const tokenName = (ticket: FlowTicket): string =>
  [ticket.ref, ticket.stage.name, ticket.round > 1 && `round ${ticket.round}${ticket.cap === null ? "" : ` of ${ticket.cap}`}`, stateSentence(ticket)].filter(Boolean).join(", ");

function TerminalNode({ data }: NodeProps<Node<StageData>>) {
  const { stage } = data.laid;
  const Icon = iconOf(stage);
  return (
    <div className="staple-flow-terminal" style={{ width: TERMINAL_SIZE }} data-dim={data.dim ? "" : undefined}>
      <Handles />
      <span className="staple-flow-terminal-mark"><Icon aria-hidden /></span>
      <span className="staple-flow-terminal-name">{stage.name}</span>
    </div>
  );
}

function Handles() {
  return <><Handle type="target" position={Position.Left} isConnectable={false} /><Handle type="source" position={Position.Right} isConnectable={false} /></>;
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
