/**
 * PROTOTYPE: the Flows page (`?view=flows`). A flow is the process an agent must follow on a
 * ticket: per stage, the instructions it is given and the gate Staple checks before the ticket
 * may leave. Staple never runs a flow; the agent that claims a ticket is held to it. Two lenses
 * beside the page name, the way Plan and Analytics have them:
 *
 *   BOARD   every ticket on the stage it is in, what needs you, and each ticket's trail: the
 *           rounds, the gates checked or refused, the findings and what the agent is told now.
 *           A prototype switch beside the lenses offers the same board as Lanes.
 *   EDITOR  the flow's text definition, which the diagram draws.
 *
 * Everything is stand-in data (proto-flows.ts); nothing is read from or written to the tracker.
 */
import { Check, ChevronDown, Workflow } from "lucide-react";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ReactFlowProvider } from "@xyflow/react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tabs } from "@/components/ui/tabs";
import { DetailTabStrip } from "@/detail/tabs/DetailTabStrip";
import type { AuthError } from "@/lib/api";
import { usePhoneHeaderSlot } from "@/lib/phone-header-slot";
import { cn } from "@/lib/utils";
import { FlowBoard, type BoardLayout } from "./FlowBoard";
import { FlowEditor } from "./FlowEditor";
import { FLOWS, TICKETS } from "./proto-flows";
import "./flows.css";

type Lens = "board" | "editor";
const LENSES: readonly { id: Lens; label: string }[] = [
  { id: "board", label: "Board" },
  { id: "editor", label: "Editor" },
];
const LAYOUTS: readonly { id: BoardLayout; label: string }[] = [
  { id: "diagram", label: "Diagram" },
  { id: "lanes", label: "Lanes" },
];

const CONTROL = "focus-ring relative inline-flex h-control-md min-h-0 shrink-0 items-center gap-1.5 rounded-md border bg-card px-2.5 text-body font-medium transition-colors hover:bg-surface-hover before:absolute before:-inset-y-1 before:inset-x-0 before:content-['']";

export function FlowsView(_props: { onAuthError: (error: AuthError) => void }) {
  const [lens, setLens] = useState<Lens>(() => (new URLSearchParams(window.location.search).get("lens") === "editor" ? "editor" : "board"));
  const [layout, setLayout] = useState<BoardLayout>("diagram");
  const [flowId, setFlowId] = useState(FLOWS[0]!.id);
  const [stage, setStage] = useState<string | null>(null);
  const [ticket, setTicket] = useState<string | null>(null);
  const flow = FLOWS.find((entry) => entry.id === flowId) ?? FLOWS[0]!;
  const tickets = useMemo(() => TICKETS.filter((entry) => entry.flowId === flow.id), [flow.id]);
  const waiting = (id: string) => TICKETS.filter((entry) => entry.flowId === id && entry.state === "needs_you").length;

  const slot = usePhoneHeaderSlot();
  const compact = slot !== null;

  const chooseFlow = (id: string) => {
    setFlowId(id);
    setStage(null);
    setTicket(null);
  };

  const tabs = <DetailTabStrip sheet={compact} compact label="Flows lens" items={LENSES.map((item) => ({ ...item, count: item.id === "board" ? waiting(flow.id) || null : null }))} active={lens} />;
  const layoutSwitch =
    lens === "board" ? (
      <Tabs value={layout} onValueChange={(value) => setLayout(value as BoardLayout)} className="gap-0" data-prototype-switch>
        <DetailTabStrip sheet compact label="Board layout (prototype)" items={LAYOUTS} active={layout} />
      </Tabs>
    ) : null;
  const picker = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`Flow: ${flow.name}`} className={cn(CONTROL, compact && "h-[30px] gap-1 px-2", "max-w-[14rem]")} data-flow-picker>
          <Workflow aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
          {compact ? null : <span className="truncate">{flow.name}</span>}
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-64">
        {FLOWS.map((entry) => (
          <DropdownMenuItem key={entry.id} onSelect={() => chooseFlow(entry.id)} className="flex items-start gap-2 text-body">
            <span className="grid size-4 shrink-0 place-items-center pt-0.5">{entry.id === flow.id ? <Check aria-hidden className="size-3.5" /> : null}</span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{entry.name}</span>
              <span className="block text-caption text-muted-foreground">{entry.scope.label}</span>
            </span>
            {waiting(entry.id) ? <span className="text-caption tabular-nums text-muted-foreground">{waiting(entry.id)} need you</span> : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled className="text-body">
          New flow…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const badge = <span className="shrink-0 rounded-md border border-dashed px-1.5 py-0.5 text-caption text-muted-foreground max-md:hidden">Prototype · stand-in data</span>;

  return (
    <Tabs value={lens} onValueChange={(value) => setLens(value as Lens)} className="h-full min-h-0 gap-0">
      <div className="flex h-full min-h-0 flex-col" data-flows data-lens={lens}>
        {slot ? (
          createPortal(
            <div className="flex min-w-0 flex-1 items-center justify-end gap-1" data-flows-header>
              <div className="min-w-0 shrink">{tabs}</div>
              {picker}
            </div>,
            slot,
          )
        ) : (
          <div className="flex shrink-0 items-center gap-2 border-b px-gutter py-2" data-flows-bar>
            <div className="min-w-0 shrink-0">{tabs}</div>
            {layoutSwitch}
            <div className="ml-auto flex min-w-0 items-center gap-2">
              {badge}
              {picker}
            </div>
          </div>
        )}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-page py-3 max-md:px-3" data-flows-scroll>
          <ReactFlowProvider key={`${lens}:${flow.id}`}>
            {lens === "board" ? (
              <FlowBoard flow={flow} tickets={tickets} layout={compact ? "strip" : layout} selectedStage={stage} selectedTicket={ticket} onSelectStage={setStage} onSelectTicket={setTicket} />
            ) : (
              <FlowEditor initial={flow} />
            )}
          </ReactFlowProvider>
        </div>
      </div>
    </Tabs>
  );
}
