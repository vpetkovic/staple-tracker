/**
 * One ticket in its flow: where it is, what its holder is told, everything that happened to it, and what
 * a person can do about it.
 */
import { ArrowUpRight, ChevronDown, ChevronRight, Maximize2, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { FlowTicket, FlowTrail as Trail } from "../../../../../core/flow-tickets";
import type { Flow } from "../../../../../core/flows/model";
import { LoadingState, ProblemState, EmptyStateAction } from "@/components/plain/States";
import { PrBadge } from "@/components/task-list/PrBadge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { allowFlowRound, moveToVersion, recordDecision } from "@/lib/api";
import type { Resource } from "@/lib/useStaple";
import { cn } from "@/lib/utils";
import { FlowCue } from "./FlowCue";
import { FlowStepper } from "./FlowStepper";
import { FlowTrail } from "./FlowTrail";
import { GateList, judgedGate } from "./GateList";
import { readFlow, stageFacts, stagesPassed, workedStages } from "./flow-words";
import { endWords, olderWords, standingWords, TAP, timeIn } from "./ticket-words";

export function TicketView({ trail, workspace, now, phone = false, onOpenTicket, onOpenDiagram, onChanged }: {
  trail: Resource<Trail | null>;
  workspace: string;
  now: number;
  phone?: boolean;
  /** Rows of a sheet. The panel has the ticket in its head, and the diagram beside it. */
  onOpenTicket?: () => void;
  onOpenDiagram?: () => void;
  onChanged: () => void;
}) {
  const { data } = trail;
  // The version the ticket is on, which the published one may have left behind.
  const flow = useMemo(() => readFlow(data?.flow.stored), [data?.flow.stored]);
  if (!data) return <NoTrail trail={trail} />;
  const { ticket } = data;
  const finished = ticket.state === "finished";
  const stepper = phone && flow !== null && !finished;
  const pullRequests = <PrBadge pullRequests={ticket.pullRequests?.slice()} workspace={workspace} issueId={ticket.id} issueRef={ticket.ref} />;
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-ticket-view={ticket.ref}>
        <header className={cn("flex flex-col gap-1.5 px-4 pb-3", stepper ? !ticket.pullRequests?.length && "sr-only" : "border-b")}>
          <h2 data-panel-title={ticket.ref} tabIndex={-1} title={ticket.title} className={cn("m-0 text-title font-semibold outline-none", phone ? "sr-only" : "truncate")}>{ticket.title}</h2>
          {stepper ? pullRequests : (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              {finished ? <span className="text-label text-text-tertiary">{endWords(ticket)}</span> : <FlowCue ticket={ticket} />}
              {pullRequests}
              <span className="ml-auto text-label text-text-tertiary">{finished ? timeIn(ticket.finishedAt, now) : standingWords(ticket, now)}</span>
            </div>
          )}
        </header>
        <div className={cn("flex flex-col gap-4 p-4", stepper && "pt-1")}>
          {data.move ? <MoveLine key={ticket.stateVersion} trail={data} workspace={workspace} onChanged={onChanged} /> : null}
          {stepper ? <TicketStages flow={flow} trail={data} now={now} /> : null}
          {onOpenDiagram || onOpenTicket ? (
            <div className="-mx-2 flex flex-col">
              {onOpenDiagram ? <SheetRow icon={Maximize2} onClick={onOpenDiagram}>Open the diagram</SheetRow> : null}
              {onOpenTicket ? <SheetRow icon={ArrowUpRight} onClick={onOpenTicket}>Open ticket</SheetRow> : null}
            </div>
          ) : null}
          {data.told ? <Told ticket={ticket} text={data.told} /> : null}
          <FlowTrail trail={data} now={now} gates={!stepper} />
        </div>
      </div>
      <Decision key={ticket.stateVersion} trail={data} workspace={workspace} onChanged={onChanged} />
    </>
  );
}

/** While a ticket's trail is read, and where there is none. */
export function NoTrail({ trail }: { trail: Resource<Trail | null> }) {
  if (trail.data === null) return <p className="m-0 px-4 py-3 text-body text-text-tertiary">This ticket is on no flow.</p>;
  return trail.error
    ? <ProblemState className="mx-4 w-auto" title="This ticket could not be loaded" message={trail.error.message} action={<EmptyStateAction onClick={trail.reload}>Try again</EmptyStateAction>} />
    : <LoadingState rows={5} label="Opening the ticket" />;
}

/** The stages of the ticket's version, down a line, with the one it is at opened: what it takes to leave, and `told`, what is asked there. */
export function TicketStages({ flow, trail: { ticket, steps, gates }, now, told = false }: { flow: Flow; trail: Trail; now: number; told?: boolean }) {
  const stages = workedStages(flow);
  const at = stages.find(({ id }) => id === ticket.stage.id);
  const instructions = told && at ? stageFacts(at).instructions : "";
  return (
    <FlowStepper upright stages={stages} ticket={ticket} passed={stagesPassed(steps)} now={standingWords(ticket, now)}>
      {instructions ? <p className="m-0 mb-2 text-body whitespace-pre-line wrap-anywhere text-text-secondary">{instructions}</p> : null}
      {/* What is still to do is anyone's only once it is unblocked. */}
      {gates?.length && ticket.state !== "blocked" ? <GateList label={`To leave ${ticket.stage.name}`} gates={gates.map((gate) => judgedGate(gate))} /> : null}
    </FlowStepper>
  );
}

function SheetRow({ icon: Icon, onClick, children }: { icon: LucideIcon; onClick: () => void; children: string }) {
  return (
    <button type="button" onClick={onClick} className="focus-ring-inset flex h-12 w-full items-center gap-3 rounded-lg px-2 text-left text-[15px] hover:bg-surface-hover">
      <Icon aria-hidden className="size-4 text-text-tertiary" />
      <span className="flex-1">{children}</span>
      <ChevronRight aria-hidden className="size-4 text-text-tertiary" />
    </button>
  );
}

/** What its holder is told, exactly as the command line prints it, folded. */
export function Told({ ticket, text }: { ticket: FlowTicket; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-lg border">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="focus-ring-inset flex h-9 min-h-0 w-full items-center gap-2 rounded-lg px-3 text-left text-body hover:bg-surface-hover">
        <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 text-text-tertiary motion-safe:transition-transform", !open && "-rotate-90")} />
        {ticket.state === "working" ? `What ${ticket.heldBy} is told now` : ticket.state === "waiting" ? "What the next agent is told" : "What the ticket says now"}
      </button>
      {open ? (
        // A line that wraps goes on under its own words: past the column of labels, and past the two spaces more a condition is set in by.
        <pre className="m-0 border-t px-3 py-2.5 font-mono text-[11px] leading-[17px] text-text-secondary">{text.split("\n").map((line, index) => <span key={index} className={cn("block whitespace-pre-wrap wrap-anywhere", /^ {13}/.test(line) ? "pl-[13ch] -indent-[13ch]" : "pl-[11ch] -indent-[11ch]")}>{line}</span>)}</pre>
      ) : null}
    </div>
  );
}

/**
 * One write at a time, and what it was refused with. What was pressed is off while it is written, and
 * gone once it is: focus goes to the title of what it changed, or back to it with a refusal.
 */
function useWrite(onChanged: () => void) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const pressed = useRef<Element | null>(null);
  // The title beside what was pressed: a dialog can lie over a page that has one too.
  const around = useRef<ParentNode | null>(null);
  useEffect(() => {
    if (!busy && refusal !== null && document.activeElement === document.body && pressed.current instanceof HTMLElement) pressed.current.focus({ preventScroll: true });
  }, [busy, refusal]);
  const run = async (write: () => Promise<unknown>) => {
    pressed.current = document.activeElement;
    around.current = pressed.current?.closest('[role="dialog"], [data-flow-panel]') ?? document;
    setBusy(true);
    setRefusal(null);
    try {
      await write();
      if (document.activeElement === document.body || document.activeElement === pressed.current) around.current?.querySelector<HTMLElement>("[data-panel-title]")?.focus({ preventScroll: true });
      onChanged();
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return { busy, run, refusal: refusal === null ? null : <p role="alert" className="m-0 text-label whitespace-pre-line wrap-anywhere text-[var(--plain-risk-fg)]">{refusal}</p> };
}

/** The ticket is on an older version: what is published, and moving it there once it is said where it lands. */
export function MoveLine({ trail: { ticket, move }, workspace, onChanged, inline = false }: { trail: Trail; workspace: string; onChanged: () => void; /** One line of a dialog's foot. */ inline?: boolean }) {
  const { version, keeps, stages } = move!;
  const [asking, setAsking] = useState(false);
  const [stage, setStage] = useState("");
  const { busy, run, refusal } = useWrite(onChanged);
  const lands = stages.find(({ id }) => id === (keeps ?? stage))?.name;
  return (
    <div className={cn("text-label text-text-secondary", inline ? "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2" : "flex flex-col gap-2 rounded-lg border bg-surface-sunken px-3 py-2.5")} data-flow-move="">
      {asking ? (
        <>
          <p className="m-0">Move {ticket.ref} to v{version.number}? {keeps ? `It stays at ${lands}.` : `v${version.number} has no ${ticket.stage.name}, so choose where it goes.`} Round and history are kept.</p>
          {keeps ? null : (
            <Select value={stage} onValueChange={setStage}>
              <SelectTrigger aria-label="Its stage in the new version" className={cn("h-8 min-h-0 text-base md:text-body", inline ? "w-44" : "w-full")}><SelectValue placeholder="Choose a stage" /></SelectTrigger>
              <SelectContent>{stages.map(({ id, name }) => <SelectItem key={id} value={id}>{name}</SelectItem>)}</SelectContent>
            </Select>
          )}
          <div className="flex gap-2">
            <Button size="sm" className={cn(TAP, "h-7")} disabled={busy || !lands} onClick={() => run(() => moveToVersion({ ws: workspace, ref: ticket.ref, version: version.id, stateVersion: ticket.stateVersion, ...(keeps ? {} : { stage }) }))}>Move</Button>
            <Button size="sm" variant="outline" className={cn(TAP, "h-7")} disabled={busy} onClick={() => setAsking(false)}>Cancel</Button>
          </div>
        </>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <span>{olderWords(ticket)}</span>
          <Button size="sm" variant="outline" className={cn(TAP, "h-7 shrink-0 bg-card")} onClick={() => setAsking(true)}>Move to v{version.number}</Button>
        </div>
      )}
      {refusal}
    </div>
  );
}

const verb = (outcome: string): string => (outcome === "pass" ? "Approve" : outcome[0]!.toUpperCase() + outcome.slice(1).replaceAll("_", " "));

/** The panel's foot while the ticket waits on a person: what a person can record, and one more round at the cap. */
export function Decision({ trail: { ticket, decisions, roundsSpent }, workspace, onChanged }: { trail: Trail; workspace: string; onChanged: () => void }) {
  const [sending, setSending] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const { busy, run, refusal } = useWrite(onChanged);
  if (decisions.length === 0 && !ticket.blockedAtCap) return null;
  const record = (outcome: string, said?: string) => run(() => recordDecision({ ws: workspace, ref: ticket.ref, outcome, stateVersion: ticket.stateVersion, ...(said ? { note: said, allowRound: roundsSpent } : {}) }));
  const back = decisions.filter(({ kind }) => kind === "send_back");
  const button = "max-md:h-11 max-md:flex-1";
  return (
    <footer className="flex shrink-0 flex-col gap-2 border-t bg-card px-4 py-2.5 max-md:sticky max-md:-bottom-[max(0.75rem,env(safe-area-inset-bottom))] max-md:z-10 max-md:bg-popover max-md:pb-[calc(0.625rem+max(0.75rem,env(safe-area-inset-bottom)))]" data-flow-decision="">
      {roundsSpent && (ticket.blockedAtCap || back.length > 0) ? <p className="m-0 text-label text-text-tertiary">Round {ticket.round} of {ticket.cap}. {ticket.blockedAtCap ? "It goes on once a person allows one more." : "Sending it back allows one more."}</p> : null}
      {sending !== null ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (note.trim()) void record(sending, note.trim());
          }}
        >
          <label className="flex flex-col gap-1.5 text-label font-medium">
            What needs to change
            <Textarea autoFocus required rows={3} value={note} onChange={(event) => setNote(event.target.value)} className="min-h-16 text-base font-normal md:text-body" />
          </label>
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" className={button} disabled={busy || !note.trim()} aria-describedby="flow-send-back-note">Send back</Button>
            <Button type="button" size="sm" variant="outline" className={button} disabled={busy} onClick={() => setSending(null)}>Cancel</Button>
            {note.trim() ? null : <span id="flow-send-back-note" className="text-label text-text-tertiary max-md:sr-only">A note is needed to send it back.</span>}
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2 max-md:flex-row-reverse">
          {decisions.filter(({ kind }) => kind !== "send_back").map(({ outcome, to }, index) => (
            <Button key={outcome} size="sm" variant={index === 0 ? "default" : "outline"} className={button} disabled={busy} title={to ? `Goes to ${to}` : undefined} onClick={() => record(outcome)}>{verb(outcome)}</Button>
          ))}
          {ticket.blockedAtCap
            ? <Button size="sm" variant={decisions.length ? "outline" : "default"} className={button} disabled={busy} onClick={() => run(() => allowFlowRound({ ws: workspace, ref: ticket.ref }))}>Allow one more round</Button>
            : back.map(({ outcome, to }) => <Button key={outcome} size="sm" variant="outline" className={button} disabled={busy} onClick={() => setSending(outcome)}>{to ? `Send back to ${to}…` : "Send back…"}</Button>)}
        </div>
      )}
      {refusal}
    </footer>
  );
}
