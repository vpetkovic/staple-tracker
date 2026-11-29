/**
 * PROTOTYPE: the live board of one flow. The diagram is the flow's definition with every ticket
 * on the stage it is in; the panel beside it says what needs you, what one stage holds, or one
 * ticket's trail. The Lanes layout is the same board as columns, for comparison.
 */
import { ShieldCheck, X } from "lucide-react";
import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { AgentChip, FlowCanvas, KIND_ICON } from "./FlowCanvas";
import { GATE_WORDS, PROVIDER_WORDS, type Flow, type FlowTicket, type Stage } from "./proto-flows";
import { PrChip, TicketTrail } from "./TicketTrail";

export type BoardLayout = "diagram" | "lanes";

/** On a phone the board is a strip of stages over the lists: a diagram is unreadable at that width. */
type BoardShape = BoardLayout | "strip";

interface BoardProps {
  flow: Flow;
  tickets: FlowTicket[];
  layout: BoardShape;
  selectedStage: string | null;
  selectedTicket: string | null;
  onSelectStage: (id: string | null) => void;
  onSelectTicket: (ref: string | null) => void;
}

export function FlowBoard({ flow, tickets, layout, selectedStage, selectedTicket, onSelectStage, onSelectTicket }: BoardProps) {
  const ticket = tickets.find((entry) => entry.ref === selectedTicket) ?? null;
  const stage = flow.stages.find((entry) => entry.id === selectedStage) ?? null;
  const open = ticket !== null || stage !== null;
  return (
    <div className="flex flex-col gap-3">
      <Stats tickets={tickets} />
      <div className="relative">
        {layout === "diagram" ? (
          <FlowCanvas
            flow={flow}
            mode="board"
            tickets={tickets}
            selectedStage={selectedStage}
            selectedTicket={selectedTicket}
            onSelectStage={(id) => {
              onSelectStage(id);
              onSelectTicket(null);
            }}
            onSelectTicket={onSelectTicket}
            className="h-[clamp(420px,58vh,600px)] max-lg:h-[400px] max-md:h-[340px]"
          />
        ) : layout === "lanes" ? (
          <Lanes flow={flow} tickets={tickets} selectedTicket={selectedTicket} onSelectTicket={onSelectTicket} />
        ) : (
          <StageStrip
            flow={flow}
            tickets={tickets}
            selectedStage={selectedStage}
            onSelectStage={(id) => {
              onSelectStage(id === selectedStage ? null : id);
              onSelectTicket(null);
            }}
          />
        )}
        {open ? (
          <aside className="z-10 flex flex-col overflow-y-auto rounded-lg border bg-card p-3 shadow-lg lg:absolute lg:top-2 lg:right-2 lg:bottom-2 lg:w-[400px] max-lg:mt-3" aria-label="Flow details" data-flow-panel>
            <button type="button" aria-label="Close" onClick={() => { onSelectTicket(null); onSelectStage(null); }} className="focus-ring absolute top-2 right-2 z-10 grid size-7 min-h-0 place-items-center rounded-md text-muted-foreground hover:bg-surface-hover max-lg:hidden">
              <X aria-hidden className="size-4" />
            </button>
            {ticket ? (
              <TicketTrail ticket={ticket} flow={flow} onBack={() => onSelectTicket(null)} />
            ) : stage ? (
              <StagePanel stage={stage} tickets={tickets.filter((entry) => entry.stageId === stage.id)} onSelectTicket={onSelectTicket} onBack={() => onSelectStage(null)} />
            ) : null}
          </aside>
        ) : null}
      </div>
      {layout === "strip" ? null : <Legend />}
      <Overview tickets={tickets} flow={flow} selectedTicket={selectedTicket} onSelectTicket={onSelectTicket} />
    </div>
  );
}

function Stats({ tickets }: { tickets: FlowTicket[] }) {
  const open = tickets.filter((ticket) => ticket.state !== "done");
  const you = tickets.filter((ticket) => ticket.state === "needs_you").length;
  const working = tickets.filter((ticket) => ticket.state === "working").length;
  const rounds = open.length ? open.reduce((sum, ticket) => sum + ticket.round, 0) / open.length : 0;
  const capped = tickets.filter((ticket) => ticket.trail.some((step) => step.outcome === "escalate")).length;
  const refused = tickets.reduce((sum, ticket) => sum + ticket.trail.filter((step) => step.outcome === "refused").length, 0);
  const items = [
    { label: "In this flow", value: String(open.length) },
    { label: "Needs you", value: String(you), you: you > 0 },
    { label: "Agents working", value: String(working) },
    { label: "Average round", value: rounds ? rounds.toFixed(1) : "–" },
    { label: "Gates refused", value: String(refused) },
    { label: "Hit the round cap", value: String(capped) },
  ];
  return (
    <dl className="m-0 grid grid-cols-6 gap-px overflow-hidden rounded-lg border bg-border max-lg:grid-cols-3" data-flow-stats>
      {items.map((item) => (
        <div key={item.label} className="bg-card px-3 py-2 max-md:px-2.5 max-md:py-1.5">
          <dt className="text-caption text-muted-foreground">{item.label}</dt>
          <dd className={cn("m-0 text-title font-semibold tabular-nums", item.you && "text-[color-mix(in_oklab,var(--status-task-in_review)_85%,var(--foreground))]")}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Legend() {
  const rows = [
    { outcome: "pass", text: "pass" },
    { outcome: "changes", text: "changes requested" },
    { outcome: "fail", text: "check failed" },
    { outcome: "escalate", text: "escalate to you" },
    { outcome: "needs_info", text: "needs info, not built" },
  ];
  return (
    <ul className="m-0 mt-2 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-caption text-muted-foreground" aria-label="Legend">
      {rows.map((row) => (
        <li key={row.outcome} className="inline-flex items-center gap-1.5">
          <svg aria-hidden width="22" height="6">
            <line x1="0" y1="3" x2="22" y2="3" stroke={`var(--flow-${row.outcome})`} strokeWidth="1.6" strokeDasharray={row.outcome === "pass" ? undefined : row.outcome === "needs_info" ? "2 3" : "5 3"} />
          </svg>
          {row.text}
        </li>
      ))}
      <li className="inline-flex items-center gap-1.5">
        <span aria-hidden className="staple-flow-dot size-1.5 rounded-full" data-state="needs_you" /> needs you
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span aria-hidden className="staple-flow-dot size-1.5 rounded-full" data-state="working" /> agent working
      </li>
      <li className="inline-flex items-center gap-1.5">
        <span aria-hidden className="staple-flow-dot size-1.5 rounded-full" data-state="waiting" /> waiting on someone else
      </li>
    </ul>
  );
}

export function TicketRow({ ticket, stageName, onSelect, active }: { ticket: FlowTicket; stageName?: string; onSelect: () => void; active?: boolean }) {
  return (
    <button type="button" onClick={onSelect} aria-pressed={active} data-flow-ticket={ticket.ref} className={cn("focus-ring-inset flex w-full min-h-0 flex-col gap-0.5 rounded-md border bg-card px-2.5 py-2 text-left hover:bg-surface-hover", active && "border-ring")}>
      <span className="flex items-center gap-1.5 text-caption text-muted-foreground">
        <span aria-hidden className="staple-flow-dot size-1.5 rounded-full" data-state={ticket.state} />
        <span className="font-mono">{ticket.ref}</span>
        {stageName ? <span>· {stageName}</span> : null}
        <span className="ml-auto tabular-nums">r{ticket.round}</span>
      </span>
      <span className="text-body leading-snug">{ticket.title}</span>
      <span className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
        {ticket.state === "needs_you" ? "you" : ticket.holder} · {ticket.since}
        {ticket.pr ? <PrChip pr={ticket.pr} /> : null}
      </span>
    </button>
  );
}

function Overview({ tickets, flow, selectedTicket, onSelectTicket }: { tickets: FlowTicket[]; flow: Flow; selectedTicket: string | null; onSelectTicket: (ref: string) => void }) {
  const names = new Map(flow.stages.map((stage) => [stage.id, stage.name]));
  const groups: { id: FlowTicket["state"]; title: string }[] = [
    { id: "needs_you", title: "Needs you" },
    { id: "working", title: "Agents working" },
    { id: "waiting", title: "Waiting on someone else" },
    { id: "done", title: "Finished today" },
  ];
  return (
    <div className="grid grid-cols-4 gap-3 max-xl:grid-cols-2 max-md:grid-cols-1" data-flow-overview>
      {groups.map((group) => {
        const rows = tickets.filter((ticket) => ticket.state === group.id);
        return (
          <section key={group.id} aria-label={group.title} className="min-w-0">
            <h4 className="mb-1.5 text-caption font-medium tracking-wide text-text-tertiary uppercase">
              {group.title} <span className="tabular-nums">{rows.length}</span>
            </h4>
            {rows.length === 0 ? <p className="text-label text-muted-foreground">None.</p> : null}
            <div className="flex flex-col gap-1.5">
              {rows.map((ticket) => (
                <TicketRow key={ticket.ref} ticket={ticket} stageName={names.get(ticket.stageId)} active={selectedTicket === ticket.ref} onSelect={() => onSelectTicket(ticket.ref)} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function StagePanel({ stage, tickets, onSelectTicket, onBack }: { stage: Stage; tickets: FlowTicket[]; onSelectTicket: (ref: string) => void; onBack: () => void }) {
  const Icon = KIND_ICON[stage.kind];
  return (
    <div className="flex flex-col gap-3">
      <button type="button" onClick={onBack} className="focus-ring relative -ml-1 inline-flex h-6 min-h-0 w-fit items-center gap-1 rounded px-1 text-label text-muted-foreground hover:text-foreground before:absolute before:-inset-y-1.5 before:inset-x-0 before:content-['']">
        ← All tickets
      </button>
      <div className="flex items-center gap-2">
        <span className="staple-flow-kind grid size-7 place-items-center rounded-md" data-kind={stage.kind}>
          <Icon aria-hidden className="size-4" />
        </span>
        <div>
          <h3 className="text-title font-semibold">{stage.name}</h3>
          <p className="text-label text-muted-foreground">{stage.summary}</p>
        </div>
      </div>
      {stage.instructions ? (
        <section>
          <h4 className="mb-1 text-caption font-medium tracking-wide text-text-tertiary uppercase">The agent is told</h4>
          <p className="rounded-md bg-surface-sunken p-2 text-label">{stage.instructions}</p>
        </section>
      ) : null}
      {stage.command ? <code className="rounded-md bg-surface-sunken p-2 font-mono text-caption">{stage.command}</code> : null}
      {stage.gates.length ? (
        <section>
          <h4 className="mb-1 text-caption font-medium tracking-wide text-text-tertiary uppercase">Staple checks before it leaves</h4>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {stage.gates.map((gate) => (
              <li key={gate} className="flex items-start gap-1.5 text-label">
                <ShieldCheck aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                <span>
                  {GATE_WORDS[gate].label}
                  <span className="block text-caption text-muted-foreground">{GATE_WORDS[gate].hint}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {stage.suggest ? (
        <div className="flex items-center gap-1.5 text-caption text-muted-foreground">
          Suggested <AgentChip provider={PROVIDER_WORDS[stage.suggest.provider]} model={stage.suggest.model} /> · the agent decides
        </div>
      ) : null}
      <section>
        <h4 className="mb-1.5 text-caption font-medium tracking-wide text-text-tertiary uppercase">
          Here now <span className="tabular-nums">{tickets.length}</span>
        </h4>
        {tickets.length === 0 ? <p className="text-label text-muted-foreground">No ticket is at this stage.</p> : null}
        <div className="flex flex-col gap-1.5">
          {tickets.map((ticket) => (
            <TicketRow key={ticket.ref} ticket={ticket} onSelect={() => onSelectTicket(ticket.ref)} />
          ))}
        </div>
      </section>
    </div>
  );
}

function StageStrip({ flow, tickets, selectedStage, onSelectStage }: { flow: Flow; tickets: FlowTicket[]; selectedStage: string | null; onSelectStage: (id: string) => void }) {
  const stages = flow.stages.filter((stage) => stage.kind !== "start" && stage.kind !== "end" && stage.owner !== "author").sort((a, b) => a.x - b.x);
  return (
    <ol className="-mx-3 m-0 flex list-none items-stretch gap-1 overflow-x-auto px-3 pb-1" aria-label="Stages" data-flow-strip>
      {stages.map((stage, index) => {
        const Icon = KIND_ICON[stage.kind];
        const here = tickets.filter((ticket) => ticket.stageId === stage.id);
        const you = here.some((ticket) => ticket.state === "needs_you");
        return (
          <li key={stage.id} className="flex shrink-0 items-center gap-1">
            {index > 0 ? <span aria-hidden className="text-text-tertiary">→</span> : null}
            <button type="button" aria-pressed={selectedStage === stage.id} onClick={() => onSelectStage(stage.id)} className={cn("focus-ring relative flex min-h-0 items-center gap-1.5 rounded-lg border bg-card px-2 py-1.5 text-left", selectedStage === stage.id && "border-ring", you && "staple-flow-stage-you")}>
              <span className="staple-flow-kind grid size-5 place-items-center rounded" data-kind={stage.kind}>
                <Icon aria-hidden className="size-3" />
              </span>
              <span className="text-label font-medium">{stage.name}</span>
              <span className="text-caption tabular-nums text-muted-foreground">{here.length}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function Lanes({ flow, tickets, selectedTicket, onSelectTicket }: { flow: Flow; tickets: FlowTicket[]; selectedTicket: string | null; onSelectTicket: (ref: string) => void }) {
  const lanes = useMemo(() => [...flow.stages].filter((stage) => stage.kind !== "start").sort((a, b) => a.x - b.x || a.y - b.y), [flow.stages]);
  return (
    <div className="flex min-h-0 flex-1 gap-2 overflow-x-auto pb-1 max-md:flex-col max-md:overflow-x-visible" data-flow-lanes>
      {lanes.map((stage) => {
        const Icon = KIND_ICON[stage.kind];
        const here = tickets.filter((ticket) => ticket.stageId === stage.id);
        return (
          <section key={stage.id} aria-label={stage.name} className="flex w-[220px] shrink-0 flex-col gap-1.5 rounded-lg border bg-surface-sunken p-2 max-md:w-full">
            <header className="flex items-center gap-1.5 px-0.5">
              <span className="staple-flow-kind grid size-5 place-items-center rounded" data-kind={stage.kind}>
                <Icon aria-hidden className="size-3" />
              </span>
              <span className="text-body font-medium">{stage.name}</span>
              <span className="ml-auto text-caption tabular-nums text-muted-foreground">{here.length}</span>
            </header>
            <p className="px-0.5 text-caption text-muted-foreground">{stage.reviewers ? stage.reviewers.map((reviewer) => reviewer.name).join(" · ") : stage.summary}</p>
            {here.map((ticket) => (
              <TicketRow key={ticket.ref} ticket={ticket} onSelect={() => onSelectTicket(ticket.ref)} active={selectedTicket === ticket.ref} />
            ))}
          </section>
        );
      })}
    </div>
  );
}

