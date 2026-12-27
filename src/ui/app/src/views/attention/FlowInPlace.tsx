/**
 * The two Inbox rows a flow leaves to a person, opened under their row: a ticket at a person's stage
 * (or at its round cap), with what it is decided by and the buttons that decide it, and a version an
 * agent proposed, with what it changes. A send back takes a note and a dismissal can say why, each in
 * a field that opens in the row. Nothing is published from here: Review in Flows goes to where it is.
 */
import { Check, Circle, CircleHelp } from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LinkGlyph } from "@/integrations/parts";
import { ChecksMark } from "@/integrations/PullRequestParts";
import { checksWords, entryTone, rowEntry } from "@/integrations/pull-requests";
import type { AttentionProposal, AttentionRow, AttentionStage, StageDecision } from "@/lib/types";
import { cn } from "@/lib/utils";
import { proposalHref } from "./inbox-model";
import type { AttentionHandlers } from "./use-attention";

interface Opened {
  id: string;
  row: AttentionRow;
  busy: boolean;
  tabIndex: number;
  handlers: AttentionHandlers;
}

/** The opened part of the row: from the title to the end when it is wide, under all of it when it is not. */
function Place({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div
      id={id}
      role="group"
      aria-label={label}
      data-attention-flow=""
      className="col-[2/-1] row-start-5 flex min-w-0 cursor-default flex-col gap-2 pt-2 pb-1 text-label text-text-secondary @min-[860px]/inbox:col-[3/-1] @min-[860px]/inbox:row-auto @min-[860px]/inbox:pt-1 @min-[860px]/inbox:pb-3"
    >
      {children}
    </div>
  );
}

/** What it is decided by, and the buttons: beside each other where there is room. */
const Split = ({ facts, actions }: { facts: ReactNode; actions: ReactNode }) => (
  <div className="flex flex-col gap-2.5 @min-[860px]/inbox:flex-row @min-[860px]/inbox:items-start @min-[860px]/inbox:gap-4">
    <div className="flex min-w-0 flex-1 flex-col gap-1.5 @min-[860px]/inbox:min-h-7 @min-[860px]/inbox:justify-center">{facts}</div>
    <div className="flex flex-wrap items-center gap-2 @min-[860px]/inbox:shrink-0">{actions}</div>
  </div>
);

/** The app gives a finger 44px on every button; a row of these at that height would outweigh the row it is in. */
const COMPACT = "pointer-coarse:min-h-0";
const ACTION = cn(COMPACT, "@min-[860px]/inbox:h-7");

/** What a person wrote, on the lines they wrote it, cut at six. */
const Said = ({ children }: { children: string }) => <p className="m-0 line-clamp-6 max-w-[80ch] wrap-anywhere whitespace-pre-line text-foreground">{children}</p>;

/** One line of text and its two buttons. Enter sends, Escape and Cancel put it away. */
function NoteForm({ label, required, hint, verb, busy, tabIndex, onSend, onCancel }: {
  label: string;
  /** What to say when it is sent empty; absent, it may be. */
  required?: string;
  hint?: string;
  verb: string;
  busy: boolean;
  tabIndex: number;
  onSend: (note: string) => void;
  onCancel: () => void;
}) {
  const field = useId();
  const input = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const said = missing ? required : hint;
  const form = useRef<HTMLFormElement>(null);
  // Its buttons with it: the focus alone would bring only the field into view.
  useEffect(() => {
    form.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <form
      ref={form}
      data-attention-note=""
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        if (!required || note.trim()) return onSend(note);
        setMissing(true);
        input.current?.focus();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onCancel();
      }}
    >
      <label htmlFor={field} className="font-medium text-foreground">{label}</label>
      <div className="grid items-center gap-2 @min-[860px]/inbox:grid-cols-[minmax(0,1fr)_auto]">
        <Input
          id={field}
          ref={input}
          autoFocus
          autoComplete="off"
          tabIndex={tabIndex}
          value={note}
          aria-required={required ? true : undefined}
          aria-invalid={missing || undefined}
          aria-describedby={said ? `${field}-said` : undefined}
          onChange={(event) => {
            setNote(event.target.value);
            setMissing(false);
          }}
          className="min-h-0 text-base text-foreground md:text-body"
        />
        {said ? <p id={`${field}-said`} role={missing ? "alert" : undefined} className={cn("m-0 @min-[860px]/inbox:row-start-2", missing ? "text-[var(--plain-risk-fg)]" : "text-text-tertiary")}>{said}</p> : null}
        <div className="flex items-center gap-2 @min-[860px]/inbox:col-start-2 @min-[860px]/inbox:row-start-1">
          <Button type="submit" size="sm" className={COMPACT} tabIndex={tabIndex} aria-disabled={busy || undefined}>{verb}</Button>
          <Button type="button" variant="ghost" size="sm" className={COMPACT} tabIndex={tabIndex} onClick={onCancel}>Cancel</Button>
        </div>
      </div>
    </form>
  );
}

/** The button that opened a form has the focus again once the form is put away. */
function useNoteForm(): { open: boolean; show: (event: MouseEvent<HTMLButtonElement>) => void; hide: () => void } {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  return {
    open,
    show: (event) => { opener.current = event.currentTarget; setOpen(true); },
    hide: () => { setOpen(false); opener.current?.focus(); },
  };
}

const GATE_MARK = { met: { icon: Check, words: "met" }, missing: { icon: Circle, words: "not met" }, unverifiable: { icon: CircleHelp, words: "not verified" } } as const;

/** A gate that is met is its name; one that is not says what was found, since it holds an approval. */
function Gate({ label, state, message }: AttentionStage["gates"][number]) {
  const { icon: Icon, words } = GATE_MARK[state];
  const met = state === "met";
  return (
    <span data-gate-state={state} className="inline-flex min-w-0 items-start gap-1.5" title={met ? message : undefined}>
      <Icon aria-hidden className={cn("mt-px size-3.5 shrink-0", met ? "text-[var(--status-task-done)]" : "text-[var(--plain-tight-fg)]")} />
      <span className="min-w-0 wrap-anywhere">
        {label}
        <span className="sr-only">, {words}</span>
        {met ? null : <span className="text-text-tertiary">{`: ${message}`}</span>}
      </span>
    </span>
  );
}

function PullRequest({ pr, tabIndex }: { pr: AttentionStage["pullRequests"][number]; tabIndex: number }) {
  const entry = rowEntry(pr);
  return (
    <a
      href={pr.url}
      target="_blank"
      rel="noopener noreferrer"
      tabIndex={tabIndex}
      title={pr.title ?? undefined}
      className="inline-flex h-5 items-center gap-1 rounded-full border bg-surface-sunken px-2 text-caption text-text-secondary outline-none hover:text-foreground focus-ring"
    >
      <LinkGlyph kind="pull_request" tone={entryTone(entry)} className="size-3" />
      <span className="tabular-nums">{[`#${pr.number} ${pr.state === "unknown" ? "state unknown" : pr.state}`, checksWords(entry)].filter(Boolean).join(" · ")}</span>
      <ChecksMark checks={entry.checks} />
    </a>
  );
}

export function StageInPlace({ id, row, stage, busy, tabIndex, handlers }: Opened & { stage: AttentionStage }) {
  const { open, show, hide } = useNoteForm();
  const [back, setBack] = useState<StageDecision | null>(null);
  // Only what is alone in what it does is filled, or has a key.
  const lead = stage.decisions.find(({ approves }) => approves);
  const backs = stage.decisions.filter((decision) => decision.back);
  const press = (event: { currentTarget: HTMLElement }, act: () => void) => {
    if (busy) return;
    // The row can stay with this button gone from it: the focus is the row's, which outlives both.
    event.currentTarget.closest<HTMLElement>("[data-attention-row]")?.focus();
    act();
  };
  const findings = stage.gates.some(({ gate }) => gate === "findings-classified") ? 0 : stage.openFindings;

  return (
    <Place id={id} label={`${row.ref} at ${stage.name}`}>
      <Split
        facts={
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>{`${stage.flow} · v${stage.version}`}</span>
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--status-task-in_review)]" title={`Waits on ${stage.owner}`}>
                <span aria-hidden className="size-1.5 rounded-full bg-current" />
                {stage.name}
              </span>
              {stage.round > 1 || stage.atCap ? (
                <span
                  title={`Round ${stage.round}${stage.cap === null ? "" : ` of ${stage.cap}`}`}
                  className={cn("inline-flex h-4 items-center rounded-[4px] border px-1 text-[11px] tabular-nums", stage.atCap && "border-[var(--plain-tight-border)] text-[var(--plain-tight-fg)]")}
                >
                  <span aria-hidden>{`r${stage.round}`}</span>
                  <span className="sr-only">{`round ${stage.round}${stage.cap === null ? "" : ` of ${stage.cap}`}`}</span>
                </span>
              ) : null}
              {stage.gates.map((gate) => <Gate key={gate.gate} {...gate} />)}
              {findings > 0 ? <span>{`${findings} ${findings === 1 ? "finding" : "findings"} still open`}</span> : null}
              {stage.pullRequests.map((pr) => <PullRequest key={pr.url} pr={pr} tabIndex={tabIndex} />)}
              <button type="button" tabIndex={tabIndex} onClick={() => handlers.act(row)} className="min-h-0 cursor-pointer rounded-sm text-text-tertiary underline underline-offset-2 outline-none hover:text-foreground focus-ring">
                {`Open ${row.ref}`}
              </button>
            </div>
            {stage.asked ? <Said>{stage.asked}</Said> : null}
            {stage.note ? <Said>{`“${stage.note}”`}</Said> : null}
          </>
        }
        actions={
          <>
            {stage.decisions.map((decision) => (
              <Button
                key={decision.outcome}
                // One filled button at a time: the note's own, while it is open.
                variant={decision === lead && !open && !stage.atCap ? "default" : "outline"}
                size="sm"
                tabIndex={tabIndex}
                aria-disabled={busy || undefined}
                aria-expanded={decision.back ? open && back === decision : undefined}
                data-stage-press={decision === lead ? "approve" : backs.length === 1 && decision.back ? "back" : undefined}
                onClick={(event) => {
                  if (!decision.back) return press(event, () => handlers.decide?.(row, decision));
                  setBack(decision);
                  show(event);
                }}
                className={cn(ACTION, open && back === decision && "bg-surface-selected")}
              >
                {decision.back ? `${decision.label}…` : decision.label}
              </Button>
            ))}
            {stage.atCap ? (
              <Button variant={stage.decisions.length ? "outline" : "default"} size="sm" tabIndex={tabIndex} aria-disabled={busy || undefined} onClick={(event) => press(event, () => handlers.allowRound?.(row))} className={ACTION}>
                Allow one more round
              </Button>
            ) : null}
          </>
        }
      />
      {open && back ? (
        <NoteForm
          label="What needs to change"
          required="A note is needed to send it back."
          hint={stage.atCap ? "Its rounds are used up. Sending it back gives it one more." : undefined}
          verb="Send back"
          busy={busy}
          tabIndex={tabIndex}
          onSend={(note) => handlers.decide?.(row, back, note)}
          onCancel={hide}
        />
      ) : null}
    </Place>
  );
}

export function ProposalInPlace({ id, row, proposal, allWorkspaces, busy, tabIndex, handlers }: Opened & { proposal: AttentionProposal; allWorkspaces: boolean }) {
  const { open, show, hide } = useNoteForm();
  return (
    <Place id={id} label={`${proposal.flow}: ${row.title}`}>
      <Split
        facts={
          <>
            {proposal.note ? <Said>{proposal.note}</Said> : null}
            <ul role="list" aria-label="What it changes" className="m-0 flex list-none flex-col gap-1 p-0">
              {proposal.changes.map((change, index) => <li key={index} className="wrap-anywhere">{change}</li>)}
            </ul>
            {proposal.stale ? <p className="m-0 text-[var(--plain-tight-fg)]">Another version was published since. It goes into a draft before it can be published.</p> : null}
          </>
        }
        actions={
          <>
            <Button variant={open ? "outline" : "default"} size="sm" asChild className={ACTION}>
              <a href={proposalHref(row.workspace, proposal, allWorkspaces)} tabIndex={tabIndex}>Review in Flows</a>
            </Button>
            <Button variant="outline" size="sm" tabIndex={tabIndex} aria-expanded={open} onClick={show} className={cn(ACTION, open && "bg-surface-selected")}>Dismiss…</Button>
          </>
        }
      />
      {open ? <NoteForm label="Why (optional)" verb="Dismiss" busy={busy} tabIndex={tabIndex} onSend={(note) => handlers.dismissProposal?.(row, note)} onCancel={hide} /> : null}
    </Place>
  );
}
