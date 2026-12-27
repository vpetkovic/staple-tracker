/**
 * The tickets on the flow under its diagram, grouped by who has to move: needs you, blocked, working, waiting, and
 * folded, what finished today. A desk draws a table in the task list's rows; a phone two lines a ticket.
 * One row is in the tab order, and the arrows move between them.
 */
import { ChevronDown } from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import type { FlowTicket, FlowTicketState } from "../../../../../core/flow-tickets";
import { FlowCue } from "@/components/flows/FlowCue";
import { STATE_WORDS } from "@/components/flows/flow-words";
import { holderWords, timeIn } from "@/components/flows/ticket-words";
import { PrBadge } from "@/components/task-list/PrBadge";
import { initials } from "@/components/task-list/avatar";
import { cn } from "@/lib/utils";
import { useElementWidth } from "@/views/plan/plan-parts";
import { groupTickets } from "./flows-model";

interface ListProps {
  tickets: readonly FlowTicket[];
  only: FlowTicketState | null;
  selected: string | null;
  workspace: string;
  now: number;
  onSelect: (ref: string) => void;
  onOpen: (ref: string) => void;
}

/** What finished today waits folded; everything else is open until it is folded. */
function useFolds() {
  const [folds, setFolds] = useState<Partial<Record<FlowTicketState, boolean>>>({ finished: true });
  return { folded: (state: FlowTicketState) => folds[state] === true, toggle: (state: FlowTicketState) => setFolds((held) => ({ ...held, [state]: !held[state] })) };
}

/** What a list this wide has room for beside the titles. */
export function columnsAt(width: number): { readonly shown: readonly string[]; readonly tight?: "" | "most" } {
  if (width >= 760) return { shown: ["stage", "pr", "holder", "time"] };
  if (width >= 640) return { shown: ["stage", "holder", "time"] };
  return width >= 560 ? { shown: ["stage", "holder", "time"], tight: "" } : { shown: ["stage", "time"], tight: "most" };
}
const COLUMN_NAMES: Readonly<Record<string, string>> = { stage: "Stage", pr: "Pull request", holder: "Held by", time: "In stage" };

export function FlowTicketList({ phone = false, ...props }: ListProps & { phone?: boolean }) {
  const { tickets, only, selected } = props;
  const { folded, toggle } = useFolds();
  const { ref: host, width } = useElementWidth<HTMLDivElement>();
  const { shown, tight } = columnsAt(width ?? 1000);
  const groups = groupTickets(tickets, only);
  const rows = groups.flatMap((group) => (folded(group.state) ? [] : group.tickets));
  const [focused, setFocused] = useState<string | null>(null);
  const tabbed = [focused, selected].find((ref) => rows.some((row) => row.ref === ref)) ?? rows[0]?.ref;

  const onKeyDown = (event: KeyboardEvent) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>("[data-flow-row]");
    if (!row || event.target !== row || event.metaKey || event.ctrlKey || event.altKey) return;
    const ref = row.dataset.flowRow!;
    const index = rows.findIndex((each) => each.ref === ref);
    const to = event.key === "ArrowDown" ? index + 1 : event.key === "ArrowUp" ? index - 1 : event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : null;
    if (to !== null) {
      const next = rows[Math.max(0, Math.min(rows.length - 1, to))]!;
      host.current?.querySelector<HTMLElement>(`[data-flow-row="${CSS.escape(next.ref)}"]`)?.focus();
    } else if (event.key === "Enter" || event.key === " ") props.onSelect(ref);
    else if (event.key.toLowerCase() === "o") props.onOpen(ref);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const rowProps = (ticket: FlowTicket) => ({
    "data-flow-row": ticket.ref, tabIndex: ticket.ref === tabbed ? 0 : -1, "aria-selected": ticket.ref === selected,
    onClick: () => props.onSelect(ticket.ref), onFocus: () => setFocused(ticket.ref),
  });

  return (
    <div ref={host} onKeyDown={onKeyDown} data-flow-list="">
      {phone ? (
        groups.map(({ state, tickets: own }) => (
          <section key={state} aria-label={STATE_WORDS[state]}>
            <GroupHead state={state} count={own.length} folded={folded(state)} onToggle={() => toggle(state)} />
            {folded(state) ? null : <div role="listbox" aria-label={STATE_WORDS[state]}>{own.map((ticket) => <PhoneRow key={ticket.ref} ticket={ticket} now={props.now} {...rowProps(ticket)} />)}</div>}
          </section>
        ))
      ) : (
        <table className="staple-flow-table" data-tight={tight} aria-label="Tickets on this flow">
          <thead>
            <tr>
              <th scope="col">Ticket</th>
              {shown.map((column) => <th key={column} scope="col" data-col={column}>{column === "holder" && tight === "" ? <span className="sr-only">{COLUMN_NAMES[column]}</span> : COLUMN_NAMES[column]}</th>)}
            </tr>
          </thead>
          {groups.map(({ state, tickets: own }) => (
            <tbody key={state} data-flow-group={state}>
              <tr className="staple-flow-group"><th scope="rowgroup" colSpan={shown.length + 1}><GroupHead state={state} count={own.length} folded={folded(state)} onToggle={() => toggle(state)} /></th></tr>
              {folded(state) ? null : own.map((ticket) => <Row key={ticket.ref} ticket={ticket} now={props.now} workspace={props.workspace} shown={shown} tight={tight} {...rowProps(ticket)} />)}
            </tbody>
          ))}
        </table>
      )}
    </div>
  );
}

function GroupHead({ state, count, folded, onToggle }: { state: FlowTicketState; count: number; folded: boolean; onToggle: () => void }) {
  return (
    <button type="button" aria-expanded={!folded} onClick={onToggle} data-state={state} className="staple-flow-state focus-ring-inset relative flex h-8 min-h-0 w-full items-center gap-2 bg-surface-sunken px-page text-left text-label font-medium text-foreground max-md:border-b max-md:px-4 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-1.5 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']">
      <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 text-text-tertiary motion-safe:transition-transform", folded && "-rotate-90")} />
      <StateDot />
      {STATE_WORDS[state]}
      <span className="font-normal text-text-tertiary tabular-nums">{count}</span>
    </button>
  );
}

/** The dot of the state its container names (`data-state`, flows.css). */
export const StateDot = () => <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-[var(--flow-state)] forced-color-adjust-none" />;

type RowProps = { ticket: FlowTicket; now: number } & Record<string, unknown>;

function Row({ ticket, now, workspace, shown, tight, ...row }: RowProps & { workspace: string } & ReturnType<typeof columnsAt>) {
  const holder = holderWords(ticket);
  const cells: Readonly<Record<string, ReactNode>> = {
    stage: ticket.state === "finished" ? <span className="text-label text-text-tertiary">{ticket.cancelled ? "Cancelled" : ticket.stage.name}</span> : <FlowCue ticket={ticket} name={tight !== "most"} />,
    pr: <PrBadge pullRequests={ticket.pullRequests?.slice()} workspace={workspace} issueId={ticket.id} issueRef={ticket.ref} />,
    holder: <Holder person={ticket.state === "needs_you"} name={ticket.state === "waiting" || ticket.state === "blocked" ? null : holder} words={tight === undefined}>{holder}</Holder>,
    time: timeIn(ticket.state === "finished" ? ticket.finishedAt : ticket.since, now),
  };
  return (
    <tr className="staple-flow-row" {...row}>
      <td>
        <span className="flex min-w-0 items-center gap-3">
          <span className="min-w-[58px] shrink-0 font-mono text-[11px] text-text-tertiary">{ticket.ref}</span>
          <span className="truncate" title={ticket.title}>{ticket.title}</span>
        </span>
      </td>
      {shown.map((column) => <td key={column} data-col={column}>{cells[column]}</td>)}
    </tr>
  );
}

function Holder({ name, person, words, children }: { name: string | null; person: boolean; words: boolean; children: ReactNode }) {
  return (
    <span title={name === null || !words ? String(children) : undefined} className={cn("relative flex min-w-0 items-center gap-2 text-label", name === null && "text-text-tertiary")}>
      {name ? <span aria-hidden className="staple-avatar" data-kind={person ? "human" : "agent"} style={{ width: 20, height: 20 }}>{initials(name)}</span> : null}
      <span className={words ? "truncate" : "sr-only"}>{children}</span>
    </span>
  );
}

function PhoneRow({ ticket, now, ...row }: RowProps) {
  const holder = ticket.state === "waiting" ? "Nobody holds it" : holderWords(ticket);
  return (
    <div role="option" className="staple-flow-row focus-ring-inset flex cursor-pointer flex-col gap-0.5 border-b px-4 py-2.5" {...row}>
      <span className="truncate text-body font-medium">{ticket.title}</span>
      <span className="flex min-w-0 items-center gap-2 text-label text-text-tertiary">
        <span className="shrink-0 font-mono text-[11px]">{ticket.ref}</span>
        {ticket.state === "finished" ? null : <FlowCue ticket={ticket} name={false} />}
        <span className="truncate">{[holder, timeIn(ticket.state === "finished" ? ticket.finishedAt : ticket.since, now)].filter(Boolean).join(" · ")}</span>
      </span>
    </div>
  );
}
