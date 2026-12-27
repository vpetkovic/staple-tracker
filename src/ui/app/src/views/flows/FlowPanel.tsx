/**
 * What is open beside the diagram: a stage (what its agent is told, its gates, where it leads, who is
 * there) or a ticket (where it is, what its holder is told, everything that happened to it, and what a
 * person can do about it). One panel, its crumbs saying which: flow › stage › ticket. On a phone the same
 * two views are the body of a sheet.
 */
import { ArrowRight, ArrowUpRight, ChevronDown, CopyPlus, Lock, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { FlowTicket, FlowTrail as Trail } from "../../../../../core/flow-tickets";
import { fieldValue } from "../../../../../core/flows/fields";
import type { Flow, StageBlock } from "../../../../../core/flows/model";
import { FLOW_FIELDS } from "../../../../../core/flows/registry";
import { FlowCue } from "@/components/flows/FlowCue";
import { FlowStepper } from "@/components/flows/FlowStepper";
import { FlowTrail, OutcomeTag } from "@/components/flows/FlowTrail";
import { GateList } from "@/components/flows/GateList";
import { holderWords, outcomeFacts, iconOf, stageFacts, stagesPassed, timeIn, workedStages } from "@/components/flows/flow-words";
import { LoadingState, ProblemState, EmptyStateAction } from "@/components/plain/States";
import { PrBadge } from "@/components/task-list/PrBadge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { allowFlowRound, getFlowTrail, moveToVersion, recordDecision, type AuthError } from "@/lib/api";
import { useResource, type Resource } from "@/lib/useStaple";
import { cn } from "@/lib/utils";
import { readFlow } from "./flows-model";

const TAP = "relative min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-1.5 pointer-coarse:before:content-['']";

/** The desk's panel round one of the views. Focus comes to its title, and goes back to what opened it. */
export function FlowPanel({ crumbs, onOpenTicket, onClose, children, focusKey, over }: {
  crumbs: readonly { label: string; onClick?: () => void; mono?: boolean }[];
  onOpenTicket?: () => void;
  onClose: () => void;
  children: ReactNode;
  /** What is open: another one takes the focus again. */
  focusKey: string;
  /** It lies over the page, which has no room beside it. */
  over: boolean;
}) {
  const host = useRef<HTMLElement>(null);
  const opener = useRef<Element | null>(null);
  const [asked, landed] = [useRef<string | null>(null), useRef<string | null>(null)];
  // After every render: a ticket's title comes with its trail, some time after the panel opened.
  useEffect(() => {
    const active = document.activeElement;
    const within = host.current?.contains(active) === true;
    if (asked.current !== focusKey) {
      asked.current = focusKey;
      // One thing opened from inside another's panel goes back to what opened the first.
      if (!within) opener.current = active;
    }
    const title = landed.current === focusKey ? null : host.current?.querySelector<HTMLElement>(`[data-panel-title="${CSS.escape(focusKey)}"]`);
    if (!title) return;
    landed.current = focusKey;
    // Whoever moved on while it loaded stays where they are.
    if (within || active === opener.current || active === document.body) title.focus({ preventScroll: true });
  });
  useEffect(() => () => {
    if (document.activeElement !== document.body) return;
    // A decision can have moved the row that opened it to another group, or off the diagram.
    const back = opener.current?.isConnected && opener.current !== document.body ? opener.current
      : document.querySelector(`[data-flow-row="${CSS.escape(asked.current ?? "")}"]`) ?? document.querySelector('[data-flow-row][tabindex="0"]');
    if (back instanceof HTMLElement) back.focus({ preventScroll: true });
  }, []);
  return (
    <aside ref={host} aria-label="Details" data-flow-panel="" data-over={over ? "" : undefined} className="staple-flow-panel flex min-h-0 flex-col border-l bg-card">
      <nav aria-label="Where this is" className="flex h-11 shrink-0 items-center gap-1 pr-2 pl-4 text-label text-text-tertiary">
        <ol role="list" className="m-0 flex min-w-0 flex-1 items-center gap-1 p-0">
          {crumbs.map(({ label, onClick, mono }, index) => (
            <li key={index} className={cn("flex min-w-0 items-center gap-1", index === crumbs.length - 1 && "shrink-0 text-foreground")}>
              {index > 0 ? <span aria-hidden>›</span> : null}
              {onClick ? <button type="button" onClick={onClick} className={cn(TAP, "focus-ring truncate rounded-sm hover:text-foreground")}>{label}</button> : <span aria-current={index === crumbs.length - 1 ? "page" : undefined} className={cn("truncate", mono && "font-mono text-[11px]")}>{label}</span>}
            </li>
          ))}
        </ol>
        {onOpenTicket ? <Button variant="ghost" size="icon-xs" aria-label="Open the ticket" title="Open the ticket (O)" onClick={onOpenTicket} className={cn(TAP, "text-text-tertiary hover:text-foreground")}><ArrowUpRight aria-hidden /></Button> : null}
        <Button variant="ghost" size="icon-xs" aria-label="Close" title="Close (Esc)" onClick={onClose} className={cn(TAP, "text-text-tertiary hover:text-foreground")}><X aria-hidden /></Button>
      </nav>
      {children}
    </aside>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="m-0 flex items-baseline justify-between gap-3 text-label font-medium text-text-tertiary">{title}{hint ? <span className="text-right text-caption font-normal">{hint}</span> : null}</h3>
      {children}
    </section>
  );
}
const PROSE = "m-0 text-body whitespace-pre-line wrap-anywhere text-text-secondary";

// ------------------------------------------------------------------------- a stage

export function StageView({ flow, stage, builtIn, tickets, now, phone = false, onDuplicate, onTicket }: {
  flow: Flow;
  stage: StageBlock;
  builtIn: boolean;
  tickets: readonly FlowTicket[];
  now: number;
  /** In a sheet, which names the stage itself. */
  phone?: boolean;
  onDuplicate: () => void;
  onTicket: (ref: string) => void;
}) {
  const facts = stageFacts(stage);
  const Icon = iconOf(stage);
  const stages = workedStages(flow);
  const place = stages.findIndex(({ id }) => id === stage.id) + 1;
  const outcomes = outcomeFacts(flow, stage);
  const person = stage.kind === "person";
  const merge = FLOW_FIELDS.find(({ key }) => key === "merge")!;
  const merging = merge.type === "select" ? merge.options.find(({ value }) => value === fieldValue(merge, flow.fields))?.label : undefined;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-stage-view={stage.id}>
      <header className="flex flex-col gap-1.5 border-b px-4 pb-3 max-md:pt-1">
        <div className={cn("flex items-center gap-2.5", phone && !builtIn && "sr-only")}>
          {phone ? null : <span className="staple-flow-kind"><Icon aria-hidden /></span>}
          <h2 data-panel-title={stage.id} tabIndex={-1} className={cn("m-0 min-w-0 flex-1 truncate text-title font-semibold outline-none", phone && "sr-only")}>{stage.name}</h2>
          {builtIn ? <Button variant="outline" size="sm" className={cn(TAP, "h-7")} onClick={onDuplicate}><CopyPlus aria-hidden className="size-3.5" />Duplicate to edit</Button> : null}
        </div>
        <p className="m-0 text-label text-text-tertiary">{[facts.kind, place > 0 && `stage ${place} of ${stages.length}`, !builtIn && `${tickets.length} ${tickets.length === 1 ? "ticket" : "tickets"} here`].filter(Boolean).join(" · ")}</p>
      </header>
      <div className="flex flex-col gap-5 p-4">
        {builtIn ? (
          <p className="m-0 flex gap-2 rounded-lg border bg-surface-sunken px-3 py-2 text-label text-text-secondary"><Lock aria-hidden className="mt-0.5 size-3.5 shrink-0" />Staple default is built in. It changes only with a Staple release. Duplicate it to make a flow you can edit.</p>
        ) : null}
        {person && facts.owner ? <Section title="Who decides"><p className={PROSE}>{facts.owner}</p></Section> : null}
        <Section title={person ? "What the person is asked" : "What the agent is told"}>
          <p className={cn(PROSE, !facts.instructions && "text-text-tertiary")}>{facts.instructions || "Nothing beyond the ticket itself."}</p>
          {facts.command ? <code className="self-start rounded-md border bg-surface-sunken px-2 py-1 font-mono text-label wrap-anywhere">{facts.command}</code> : null}
        </Section>
        <Section title="Gates to leave" hint={facts.gates.length ? "Checked when an outcome is recorded" : undefined}>
          {facts.gates.length ? <GateList label="Gates to leave" gates={facts.gates.map(({ id, label, description }) => ({ id, label, mark: "rule", detail: description }))} /> : <p className={cn(PROSE, "text-text-tertiary")}>None.</p>}
        </Section>
        {outcomes.length ? (
          <Section title="Outcomes">
            <ul role="list" className="m-0 flex flex-col gap-2 p-0">
              {outcomes.map(({ key, label, to, when, countsRound }) => (
                <li key={key} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body">
                  <OutcomeTag>{label}</OutcomeTag>
                  <ArrowRight aria-label="goes to" className="size-3.5 shrink-0 text-text-tertiary" />
                  <span>{to ?? "Nowhere yet"}</span>
                  {when || countsRound ? <span className="text-label text-text-tertiary">{[when && `when ${when}`, countsRound && "counts a round"].filter(Boolean).join(" · ")}</span> : null}
                </li>
              ))}
            </ul>
          </Section>
        ) : null}
        {person && merging ? <Section title="Merging"><p className={PROSE}>{merging}</p></Section> : null}
        {facts.suggested.length ? <Section title="Suggested agent"><p className={PROSE}>{facts.suggested.join(", ")}. The calling agent decides.</p></Section> : null}
        {facts.independence.length ? <Section title="Independent of the build"><p className={PROSE}>{facts.independence.join(", ")}</p></Section> : null}
        {tickets.length ? (
          <Section title={`Tickets here ${tickets.length}`}>
            <ul role="list" className="m-0 flex flex-col p-0">
              {tickets.map((ticket) => (
                <li key={ticket.ref}>
                  <button type="button" onClick={() => onTicket(ticket.ref)} className="focus-ring-inset -mx-2 flex w-[calc(100%+1rem)] min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-surface-hover">
                    <span className="truncate text-body">{ticket.title}</span>
                    <span className="flex items-center gap-2 text-label text-text-tertiary"><span className="font-mono text-[11px]">{ticket.ref}</span><FlowCue ticket={ticket} name={false} />{[holderWords(ticket), timeIn(ticket.since, now)].filter(Boolean).join(" · ")}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------- a ticket

/** A ticket's trail, read again with the page. */
export function useTrail(workspace: string, ref: string | null, version: number, onAuthError: (error: AuthError) => void): Resource<Trail | null> {
  const load = useCallback((signal?: AbortSignal) => (ref === null ? Promise.resolve(null) : getFlowTrail(workspace, ref, signal).then(({ trail }) => trail)), [workspace, ref]);
  return useResource(load, [workspace, ref, version], onAuthError, `${workspace}/${ref}`, false, { stable: true });
}

/** The way a ticket on the diagram took, read once it is pointed at for a moment: a pointer that crosses the stages asks for none. */
export function usePeek(workspace: string, version: number, onAuthError: (error: AuthError) => void): { peeked: { ticket: string; steps: Trail["steps"] } | null; onPeek: (ref: string | null) => void } {
  const [ref, setRef] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onPeek = useCallback((next: string | null) => {
    clearTimeout(timer.current);
    if (next === null) setRef(null);
    else timer.current = setTimeout(() => setRef(next), 80);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  const { data } = useTrail(workspace, ref, version, onAuthError);
  return { peeked: useMemo(() => (ref !== null && data ? { ticket: ref, steps: data.steps } : null), [ref, data]), onPeek };
}

export function TicketView({ trail, workspace, now, phone = false, onOpenTicket, onChanged }: { trail: Resource<Trail | null>; workspace: string; now: number; phone?: boolean; /** Drawn under the trail in a sheet; the panel has it in its head. */ onOpenTicket?: () => void; onChanged: () => void }) {
  const { data, error } = trail;
  // The version the ticket is on, which the published one may have left behind.
  const flow = useMemo(() => readFlow(data?.flow.stored), [data?.flow.stored]);
  if (data === undefined) {
    return error
      ? <ProblemState className="mx-4 w-auto" title="This ticket could not be loaded" message={error.message} action={<EmptyStateAction onClick={trail.reload}>Try again</EmptyStateAction>} />
      : <LoadingState rows={5} label="Opening the ticket" />;
  }
  if (data === null) return <p className="m-0 px-4 py-3 text-body text-text-tertiary">This ticket is on no flow.</p>;
  const { ticket } = data;
  const time = timeIn(ticket.state === "finished" ? ticket.finishedAt : ticket.since, now);
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-ticket-view={ticket.ref}>
        <header className="flex flex-col gap-1.5 border-b px-4 pb-3">
          <h2 data-panel-title={ticket.ref} tabIndex={-1} title={ticket.title} className={cn("m-0 text-title font-semibold outline-none", phone ? "sr-only" : "truncate")}>{ticket.title}</h2>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            {ticket.state === "finished" ? <span className="text-label text-text-tertiary">{ticket.cancelled ? "Cancelled" : "Done"} · {ticket.round} {ticket.round === 1 ? "round" : "rounds"}</span> : <FlowCue ticket={ticket} />}
            <PrBadge pullRequests={ticket.pullRequests?.slice()} workspace={workspace} issueId={ticket.id} issueRef={ticket.ref} />
            <span className="ml-auto text-label text-text-tertiary">{[ticket.state === "waiting" ? "Nobody holds it" : holderWords(ticket), time].filter(Boolean).join(" · ")}</span>
          </div>
        </header>
        <div className="flex flex-col gap-4 p-4">
          {data.move ? <MoveLine key={ticket.stateVersion} trail={data} workspace={workspace} onChanged={onChanged} /> : null}
          {phone && flow && ticket.state !== "finished" ? <FlowStepper upright flow={flow} ticket={ticket} passed={stagesPassed(data.steps)} now={[ticket.state === "needs_you" ? `Waiting on ${ticket.waitsOn}` : ticket.state === "blocked" && holderWords(ticket), time].filter(Boolean).join(" · ")} /> : null}
          {data.told ? <Told ticket={ticket} text={data.told} /> : null}
          <FlowTrail trail={data} now={now} />
          {onOpenTicket ? <Button variant="outline" className="h-11 w-full" onClick={onOpenTicket}>Open ticket</Button> : null}
        </div>
      </div>
      <Decision key={ticket.stateVersion} trail={data} workspace={workspace} onChanged={onChanged} />
    </>
  );
}

function Told({ ticket, text }: { ticket: FlowTicket; text: string }) {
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
  useEffect(() => {
    if (!busy && refusal !== null && document.activeElement === document.body && pressed.current instanceof HTMLElement) pressed.current.focus({ preventScroll: true });
  }, [busy, refusal]);
  const run = async (write: () => Promise<unknown>) => {
    pressed.current = document.activeElement;
    setBusy(true);
    setRefusal(null);
    try {
      await write();
      if (document.activeElement === document.body || document.activeElement === pressed.current) document.querySelector<HTMLElement>("[data-panel-title]")?.focus({ preventScroll: true });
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
function MoveLine({ trail: { ticket, move }, workspace, onChanged }: { trail: Trail; workspace: string; onChanged: () => void }) {
  const { version, keeps, stages } = move!;
  const [asking, setAsking] = useState(false);
  const [stage, setStage] = useState("");
  const { busy, run, refusal } = useWrite(onChanged);
  const lands = stages.find(({ id }) => id === (keeps ?? stage))?.name;
  return (
    <div className="flex flex-col gap-2 rounded-lg border bg-surface-sunken px-3 py-2.5 text-label text-text-secondary" data-flow-move="">
      {asking ? (
        <>
          <p className="m-0">Move {ticket.ref} to v{version.number}? {keeps ? `It stays at ${lands}.` : `v${version.number} has no ${ticket.stage.name}, so choose where it goes.`} Round and history are kept.</p>
          {keeps ? null : (
            <Select value={stage} onValueChange={setStage}>
              <SelectTrigger aria-label="Its stage in the new version" className="h-8 min-h-0 w-full text-base md:text-body"><SelectValue placeholder="Choose a stage" /></SelectTrigger>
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
          <span>v{version.number} is published. This ticket is on {ticket.version.number === null ? "an older one" : `v${ticket.version.number}`}.</span>
          <Button size="sm" variant="outline" className={cn(TAP, "h-7 shrink-0 bg-card")} onClick={() => setAsking(true)}>Move to v{version.number}</Button>
        </div>
      )}
      {refusal}
    </div>
  );
}

const verb = (outcome: string): string => (outcome === "pass" ? "Approve" : outcome[0]!.toUpperCase() + outcome.slice(1).replaceAll("_", " "));

/** The panel's foot while the ticket waits on a person: what a person can record, and one more round at the cap. */
function Decision({ trail: { ticket, decisions, roundsSpent }, workspace, onChanged }: { trail: Trail; workspace: string; onChanged: () => void }) {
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
