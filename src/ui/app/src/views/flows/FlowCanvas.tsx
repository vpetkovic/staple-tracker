/**
 * PROTOTYPE: one flow drawn as a diagram. The same canvas is the live board (tickets sit on the
 * stage they are in, nothing moves) and the editor (stages drag, outcomes connect by hand).
 *
 * Forward work runs left to right; work sent back to an earlier stage loops UNDER the stages;
 * side exits (needs info, not built, escalation) leave over or under the node they start from.
 */
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  applyNodeChanges,
  type Connection,
  type Edge,
  type EdgeMouseHandler,
  type Node,
  type NodeChange,
  type NodeMouseHandler,
  type NodeProps,
} from "@xyflow/react";
import { Bot, CircleCheckBig, CircleSlash, LogIn, ScanEye, ShieldCheck, SquareTerminal, UserRound } from "lucide-react";
import { cn } from "@/lib/utils";
import { GATE_WORDS, OUTCOME_WORDS, PROVIDER_WORDS, type Flow, type FlowEdge, type FlowTicket, type Stage, type StageKind } from "./proto-flows";

export const KIND_ICON: Record<StageKind, typeof Bot> = {
  start: LogIn,
  agent: Bot,
  review: ScanEye,
  check: SquareTerminal,
  person: UserRound,
  end: CircleCheckBig,
};

export const KIND_WORDS: Record<StageKind, string> = {
  start: "Start",
  agent: "Agent work",
  review: "Review",
  check: "Check",
  person: "Person",
  end: "End",
};

interface StageNodeData extends Record<string, unknown> {
  stage: Stage;
  tickets: FlowTicket[];
  mode: "board" | "edit";
  selected: boolean;
  selectedTicket: string | null;
  onTicket: (ref: string) => void;
}

type StageFlowNode = Node<StageNodeData, "stage">;

const HANDLE = "!size-2 !min-h-0 !border-border-strong !bg-card";

function stageWidth(stage: Stage): number {
  if (stage.kind === "start" || stage.kind === "end") return 130;
  if (stage.kind === "review") return 220;
  return 196;
}

const StageNode = memo(function StageNode({ data }: NodeProps<StageFlowNode>) {
  const { stage, tickets, mode, selected, selectedTicket, onTicket } = data;
  const Icon = stage.kind === "end" && stage.id === "rejected" ? CircleSlash : KIND_ICON[stage.kind];
  const handleClass = cn(HANDLE, "!opacity-0");
  const waiting = tickets.filter((ticket) => ticket.state === "needs_you").length;
  const compact = stage.kind === "start" || stage.kind === "end";
  return (
    <div
      data-flow-stage={stage.id}
      data-kind={stage.kind}
      style={{ width: stageWidth(stage) }}
      className={cn(
        "staple-flow-stage rounded-lg border bg-card text-left shadow-xs",
        compact && "rounded-full",
        selected && "border-ring ring-1 ring-ring",
        waiting > 0 && mode === "board" && "staple-flow-stage-you",
      )}
    >
      <Handle id="in" type="target" position={Position.Left} isConnectable={false} className={handleClass} />
      <Handle id="out" type="source" position={Position.Right} isConnectable={false} className={handleClass} />
      <Handle id="t-top" type="target" position={Position.Top} isConnectable={false} className="!opacity-0" style={{ left: "35%" }} />
      <Handle id="s-top" type="source" position={Position.Top} isConnectable={false} className="!opacity-0" style={{ left: "65%" }} />
      <Handle id="t-bottom" type="target" position={Position.Bottom} isConnectable={false} className="!opacity-0" style={{ left: "65%" }} />
      <Handle id="s-bottom" type="source" position={Position.Bottom} isConnectable={false} className="!opacity-0" style={{ left: "35%" }} />

      <div className={cn("flex items-center gap-2", compact ? "px-3 py-1.5" : "px-2.5 pt-2")}>
        <span className="staple-flow-kind grid size-6 shrink-0 place-items-center rounded-md" data-kind={stage.kind}>
          <Icon aria-hidden className="size-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-body font-medium">{stage.name}</div>
          {compact ? null : <div className="truncate text-caption text-muted-foreground">{stage.summary}</div>}
        </div>
        {mode === "board" && !compact && tickets.length > 0 ? (
          <span className="rounded-full bg-muted px-1.5 text-caption font-medium tabular-nums text-muted-foreground" aria-label={`${tickets.length} tickets here`}>
            {tickets.length}
          </span>
        ) : null}
        {mode === "board" && compact && tickets.length > 0 ? <span className="text-caption tabular-nums text-muted-foreground">{tickets.length}</span> : null}
      </div>

      {compact ? null : (
        <div className="px-2.5 pt-1.5 pb-2">
          {stage.suggest ? <AgentChip provider={PROVIDER_WORDS[stage.suggest.provider]} model={stage.suggest.model} /> : null}
          {stage.command ? <div className="truncate rounded bg-surface-sunken px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{stage.command}</div> : null}
          {stage.owner ? <div className="text-caption text-muted-foreground">{stage.owner === "author" ? "Whoever filed the ticket" : `Owner: ${stage.owner}`}</div> : null}
          {stage.reviewers ? (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {stage.reviewers.map((reviewer) => (
                <li key={reviewer.id} className="flex items-center gap-1.5 text-caption">
                  <span className="w-14 shrink-0 font-medium">{reviewer.name}</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">{reviewer.suggest ? PROVIDER_WORDS[reviewer.suggest.provider] : "any agent"}</span>
                  <span className={cn("shrink-0 rounded px-1 text-[10px]", reviewer.when === "always" ? "text-text-tertiary" : "bg-muted text-muted-foreground")}>{reviewer.when}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {stage.gates.length > 0 ? (
            <div className="mt-1.5 flex items-center gap-1 text-caption text-muted-foreground" title={stage.gates.map((gate) => GATE_WORDS[gate].label).join(" · ")}>
              <ShieldCheck aria-hidden className="size-3 shrink-0" />
              <span className="truncate">{stage.gates.length === 1 ? GATE_WORDS[stage.gates[0]!].label : `${stage.gates.length} gates to leave`}</span>
            </div>
          ) : null}
          {mode === "board" && tickets.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1 border-t pt-2">
              {tickets.slice(0, 4).map((ticket) => (
                <button
                  key={ticket.ref}
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onTicket(ticket.ref);
                  }}
                  data-ticket-token={ticket.ref}
                  data-state={ticket.state}
                  aria-pressed={selectedTicket === ticket.ref}
                  title={`${ticket.ref} ${ticket.title}`}
                  className={cn("staple-flow-token nodrag focus-ring relative inline-flex h-5 min-h-0 items-center gap-1 rounded-full border px-1.5 font-mono text-[10px]", selectedTicket === ticket.ref && "ring-1 ring-ring")}
                >
                  <span aria-hidden className="staple-flow-dot size-1.5 rounded-full" />
                  {ticket.ref}
                  {ticket.round > 1 ? <span className="text-text-tertiary">r{ticket.round}</span> : null}
                </button>
              ))}
              {tickets.length > 4 ? <span className="self-center text-caption text-muted-foreground">+{tickets.length - 4}</span> : null}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
});

export function AgentChip({ provider, model }: { provider: string; model?: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1 text-caption">
      <span className="rounded bg-muted px-1 font-medium text-muted-foreground">{provider}</span>
      {model ? <span className="truncate text-muted-foreground">{model}</span> : null}
    </div>
  );
}

const nodeTypes = { stage: StageNode };

function edgeHandles(edge: FlowEdge, from: Stage, to: Stage): { sourceHandle: string; targetHandle: string; offset?: number } {
  if (edge.loop) return { sourceHandle: "s-bottom", targetHandle: "t-bottom", offset: edge.loop };
  if (edge.side) {
    if (to.y < from.y - 60) return { sourceHandle: "s-top", targetHandle: "t-bottom" };
    if (to.y > from.y + 60) return { sourceHandle: "s-bottom", targetHandle: "t-top" };
    return edge.side === "up" ? { sourceHandle: "s-top", targetHandle: "t-top", offset: 30 } : { sourceHandle: "s-bottom", targetHandle: "t-bottom", offset: 30 };
  }
  return { sourceHandle: "out", targetHandle: "in" };
}

export interface FlowCanvasProps {
  flow: Flow;
  mode: "board" | "edit";
  tickets: FlowTicket[];
  selectedStage: string | null;
  selectedTicket: string | null;
  selectedEdge?: string | null;
  onSelectStage: (id: string | null) => void;
  onSelectTicket: (ref: string) => void;
  onSelectEdge?: (id: string | null) => void;
  onMoveStage?: (id: string, x: number, y: number) => void;
  onConnect?: (from: string, to: string) => void;
  className?: string;
}

export function FlowCanvas({ flow, mode, tickets, selectedStage, selectedTicket, selectedEdge = null, onSelectStage, onSelectTicket, onSelectEdge, onMoveStage, onConnect, className }: FlowCanvasProps) {
  const byStage = useMemo(() => {
    const map = new Map<string, FlowTicket[]>();
    for (const ticket of tickets) map.set(ticket.stageId, [...(map.get(ticket.stageId) ?? []), ticket]);
    return map;
  }, [tickets]);

  const built = useMemo<StageFlowNode[]>(
    () =>
      flow.stages.map((stage) => ({
        id: stage.id,
        type: "stage",
        position: { x: stage.x, y: stage.y },
        draggable: mode === "edit",
        data: { stage, tickets: byStage.get(stage.id) ?? [], mode, selected: selectedStage === stage.id, selectedTicket, onTicket: onSelectTicket },
      })),
    [flow.stages, byStage, mode, selectedStage, selectedTicket, onSelectTicket],
  );
  // Drags move a local copy; the stage's stored place changes when the drag ends.
  const [nodes, setNodes] = useState<StageFlowNode[]>(built);
  useEffect(() => setNodes(built), [built]);
  const onNodesChange = useCallback((changes: NodeChange<StageFlowNode>[]) => setNodes((current) => applyNodeChanges(changes, current)), []);

  const edges = useMemo<Edge[]>(() => {
    const stages = new Map(flow.stages.map((stage) => [stage.id, stage]));
    return flow.edges.flatMap((edge) => {
      const from = stages.get(edge.from);
      const to = stages.get(edge.to);
      if (!from || !to) return [];
      const handles = edgeHandles(edge, from, to);
      // A forward pass needs no word: the solid line says it, and the legend names it.
      const label = edge.label ?? (handles.sourceHandle === "out" && edge.outcome === "pass" ? "" : OUTCOME_WORDS[edge.outcome]);
      return [
        {
          id: edge.id,
          source: edge.from,
          target: edge.to,
          sourceHandle: handles.sourceHandle,
          targetHandle: handles.targetHandle,
          type: handles.sourceHandle === "out" ? "default" : "smoothstep",
          pathOptions: handles.offset ? { offset: handles.offset, borderRadius: 10 } : { borderRadius: 10 },
          label: label || undefined,
          labelShowBg: true,
          labelBgPadding: [4, 2] as [number, number],
          labelBgBorderRadius: 4,
          className: cn("staple-flow-edge", `outcome-${edge.outcome}`, selectedEdge === edge.id && "selected-edge"),
          data: { outcome: edge.outcome },
          markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: `var(--flow-${edge.outcome})` },
          interactionWidth: 16,
          selectable: mode === "edit",
          focusable: mode === "edit",
        } as Edge,
      ];
    });
  }, [flow.edges, flow.stages, selectedEdge, mode]);

  const onNodeClick: NodeMouseHandler<StageFlowNode> = useCallback((_, node) => onSelectStage(node.id), [onSelectStage]);
  const onEdgeClick: EdgeMouseHandler = useCallback((_, edge) => onSelectEdge?.(edge.id), [onSelectEdge]);

  return (
    <div className={cn("staple-flow-canvas min-h-0 w-full rounded-lg border bg-card", className)} data-flow-canvas data-mode={mode}>
      <ReactFlow<StageFlowNode>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeDragStop={(_, node) => onMoveStage?.(node.id, Math.round(node.position.x), Math.round(node.position.y))}
        onNodeClick={onNodeClick}
        onEdgeClick={onEdgeClick}
        onPaneClick={() => {
          onSelectStage(null);
          onSelectEdge?.(null);
        }}
        onConnect={(connection: Connection) => {
          if (connection.source && connection.target && connection.source !== connection.target) onConnect?.(connection.source, connection.target);
        }}
        // The definition is text; the diagram never adds an outcome.
        nodesConnectable={false}
        nodesDraggable={mode === "edit"}
        elementsSelectable={mode === "edit"}
        fitView
        fitViewOptions={{ padding: mode === "edit" ? 0.04 : 0.1 }}
        minZoom={0.3}
        maxZoom={1.6}
        proOptions={{ hideAttribution: false }}
      >
        <Background gap={20} size={1} />
        {/* Pinch and drag zoom on a phone; the touch-sized buttons would cover a third of the canvas. */}
        <Controls showInteractive={false} className="max-md:!hidden" />
      </ReactFlow>
    </div>
  );
}
