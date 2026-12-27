/**
 * What happened to a ticket in its flow, round by round: at each stage what was recorded, by whom and in
 * which session, what it was judged by, what Staple refused and what a review found. It ends where the
 * ticket is now, with what is still needed to leave.
 */
import { ArrowRightLeft, Hand, PencilLine, RotateCw, ShieldX, UserCheck, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { FlowTicketState, FlowTrail as Trail, TrailFinding, TrailStep } from "../../../../../core/flow-tickets";
import { cn } from "@/lib/utils";
import { durationText } from "@/lib/run-text";
import { GateList, judgedGate } from "./GateList";
import { shortSession, stageIcon } from "./flow-words";
import { holderWords, TAP } from "./ticket-words";
import "./flows.css";

type Tone = "ok" | "back" | "refused" | "working" | "you" | "plain";

/** A step's word and its colour: the colour says how it went, and only a result has one. */
export function OutcomeTag({ tone = "plain", children }: { tone?: Tone; children: ReactNode }) {
  return <span className="staple-outcome" data-tone={tone}>{children}</span>;
}

const STATE_TONES: Readonly<Partial<Record<FlowTicketState, Tone>>> = { needs_you: "you", working: "working", blocked: "refused" };
const TONES: Readonly<Record<NonNullable<TrailStep["line"]>, Tone>> = { forward: "ok", back: "back", exit: "plain" };

export function FlowTrail({ trail, now, gates: judged = true, folded = false, className }: {
  trail: Trail;
  now: number;
  /** What it takes to leave the stage it is at; false where that is said beside it. */
  gates?: boolean;
  /** Only the round it is in, until the others are asked for. */
  folded?: boolean;
  className?: string;
}) {
  const { ticket, steps, gates } = trail;
  const [all, setAll] = useState(!folded);
  const rounds = new Map<number, TrailStep[]>();
  for (const step of steps) rounds.set(step.round, [...(rounds.get(step.round) ?? []), step]);
  const open = ticket.state !== "finished";
  if (open && !rounds.has(ticket.round)) rounds.set(ticket.round, []);
  const when = clock();
  const order = [...rounds].sort(([a], [b]) => a - b);
  // In the order they are read, so a date is said once: where the day changes.
  const said = (all ? order : order.slice(-1)).map(([round, own]) => ({
    round, own: own.map((step) => ({ step, time: stepTime(step, when) })), now: open && round === ticket.round ? (ticket.since ? `${when(ticket.since)} · ${durationText(ticket.since, null, new Date(now))} so far` : "") : null,
  }));
  return (
    <div className={cn("staple-trail", className)} data-flow-trail="">
      {said.map(({ round, own, now: time }) => (
        <section key={round} aria-label={`Round ${round}`}>
          <h4 className="staple-trail-round"><span>Round {round}</span>{ticket.cap === null ? null : <span className="staple-trail-cap">of {ticket.cap}</span>}</h4>
          <ol role="list">
            {own.map(({ step, time: at }) => <Step key={step.id} step={step} time={at} trail={trail} />)}
            {time !== null ? (
              <li className="staple-step" data-step="now" data-state={ticket.state}>
                <StepMark icon={stageIcon(ticket.stage.kind)} tone={STATE_TONES[ticket.state] ?? "plain"} />
                <div className="min-w-0">
                  <Head name={ticket.stage.name} time={time}>
                    <OutcomeTag tone={STATE_TONES[ticket.state] ?? "plain"}>{ticket.state === "needs_you" ? `waiting on ${ticket.waitsOn}` : ticket.state}</OutcomeTag>
                  </Head>
                  <p className="staple-step-who">{nowWords(ticket)}</p>
                  {/* What is still to do is anyone's only once it is unblocked. */}
                  {judged && gates?.length && ticket.state !== "blocked" ? <GateList label={`To leave ${ticket.stage.name}`} gates={gates.map((gate) => judgedGate(gate))} /> : null}
                </div>
              </li>
            ) : null}
          </ol>
        </section>
      ))}
      {all || order.length < 2 ? null : (
        <button type="button" onClick={() => setAll(true)} className={cn(TAP, "focus-ring self-start rounded-sm text-label text-text-secondary underline decoration-border-strong underline-offset-4 hover:text-foreground")}>
          Show {order.length === 2 ? `round ${order[0]![0]}` : `rounds ${order[0]![0]} to ${order.at(-2)![0]}`}
        </button>
      )}
    </div>
  );
}

function nowWords(ticket: Trail["ticket"]): string {
  if (ticket.state === "needs_you") return ticket.blockedAtCap ? "The round cap is reached." : "A person decides here.";
  if (ticket.state === "blocked") return [`${holderWords(ticket)}.`, ticket.unblock].filter(Boolean).join(" ");
  return ticket.heldBy ?? "Nobody holds it.";
}

/** A time, after its date where the day is another than the last one said. */
function clock(): (iso: string) => string {
  let day = "";
  return (iso) => {
    const at = new Date(iso);
    const date = at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    const words = date === day ? time : `${date}, ${time}`;
    day = date;
    return words;
  };
}
const stepTime = ({ kind, startedAt, at }: TrailStep, when: (iso: string) => string): string =>
  startedAt && kind !== "refused" ? `${when(startedAt)} · ${durationText(startedAt, at)}` : when(at);

function Head({ name, time, children }: { name: string; time: string; children?: ReactNode }) {
  return (
    <div className="staple-step-head">
      <span className="staple-step-name">{name}</span>
      {children}
      <span className="staple-step-time">{time}</span>
    </div>
  );
}

function StepMark({ icon: Icon, tone }: { icon: LucideIcon; tone: Tone }) {
  return <span className="staple-step-mark" data-tone={tone} aria-hidden><Icon /></span>;
}

function Step({ step, time, trail }: { step: TrailStep; time: string; trail: Trail }) {
  const { kind, stage, to, outcome, line, atCap, actor, person, session, note, checks, findings, reviews } = step;
  if (kind === "claim" || kind === "move" || kind === "release" || kind === "override" || kind === "allowed") return <Note step={step} time={time} />;
  const refused = kind === "refused";
  const open = step.gates.filter(({ state }) => state !== "met");
  return (
    <li className="staple-step" data-step={kind}>
      <StepMark icon={refused ? ShieldX : stageIcon(stage.kind)} tone={refused ? "refused" : "plain"} />
      <div className="min-w-0">
        <Head name={stage.name} time={time}><OutcomeTag tone={refused ? "refused" : line ? TONES[line] : "plain"}>{refused ? <><ShieldX aria-hidden /> refused</> : outcome?.replaceAll("_", " ")}</OutcomeTag></Head>
        <p className="staple-step-who">{[actor, person ? "person" : session && `session ${shortSession(session)}`, atCap && `the round cap was reached${to ? `, so it went to ${to.name}` : ""}`].filter(Boolean).join(" · ")}</p>
        {reviews.map((review) => <p key={review.id} className="staple-step-who">{[`Reviewed by ${review.actor}`, review.session && `session ${shortSession(review.session)}`].filter(Boolean).join(" · ")}</p>)}
        {[note, ...reviews.map((review) => review.note)].map((said, index) => (said ? <p key={index} className="staple-step-note">{said}</p> : null))}
        {checks.map((check) => (
          <p key={check.id} className="staple-step-note"><code>{check.command}</code> exit {check.exitCode}{check.summary ? ` · ${check.summary}` : ""}</p>
        ))}
        {refused ? (
          <div className="staple-refusal" role="note">
            <strong>{refusalTitle(outcome, open.length)}</strong>
            {open.length ? open.map((gate) => <p key={gate.gate}>{gate.label}. {gate.message}</p>) : <p>No {outcome} path takes a ticket like this one.</p>}
          </div>
        ) : (
          <GateList inline label={`Checked at ${stage.name}`} gates={step.gates.filter(({ state }) => state === "met").map((gate) => judgedGate(gate))} />
        )}
        {findings.length ? (
          <ul role="list" className="staple-findings" aria-label="Findings">
            {findings.map((finding) => (
              <li key={finding.id}>
                <span className="min-w-0">
                  <span>{finding.note ?? `Finding ${finding.number}`}</span>
                  <span className="staple-finding-now">{findingNow(finding, step, trail)}</span>
                </span>
                {finding.disposition ? <OutcomeTag>{finding.disposition === "note-only" ? "note only" : finding.disposition === "fix-here" ? "fix here" : finding.disposition}</OutcomeTag> : null}
              </li>
            ))}
          </ul>
        ) : null}
        <Unanswered step={step} />
        {to === null && kind === "cap" ? <p className="staple-step-note">It stays at {stage.name} until a person allows another round.</p> : null}
      </div>
    </li>
  );
}

const refusalTitle = (outcome: string | null, open: number): string =>
  `Staple refused ${outcome}: ${open === 0 ? "no path takes it" : `${open} ${open === 1 ? "gate" : "gates"} missing`}`;

/** Findings a review counted that nobody has answered. */
function Unanswered({ step: { reviews, findings } }: { step: TrailStep }) {
  const left = reviews.reduce((sum, review) => sum + (review.findings ?? 0), 0) - findings.length;
  return left > 0 ? <p className="staple-step-note">{left} {left === 1 ? "finding is" : "findings are"} not classified yet.</p> : null;
}

/** What became of a finding: the ticket it was filed as, or the round it is fixed in. */
export function findingNow({ disposition, ticket }: Pick<TrailFinding, "disposition" | "ticket">, { round, line, to }: Pick<TrailStep, "round" | "line" | "to">, { ticket: now }: Pick<Trail, "ticket">): string {
  if (ticket) return `Filed as ${ticket}`;
  // Blocked at the round cap it went back only if a person allowed the round.
  if (disposition !== "fix-here" || line !== "back" || (to === null && now.round <= round)) return "";
  return now.round === round + 1 && now.state !== "finished" ? `Fixing in round ${round + 1}` : `Sent to round ${round + 1}`;
}

const NOTE_ICONS: Readonly<Record<string, LucideIcon>> = { claim: UserCheck, move: ArrowRightLeft, release: Hand, override: PencilLine, allowed: RotateCw };

/** A status as words. */
const slug = (status: string | undefined): string => (status ?? "").replaceAll("_", " ");

/** What happened beside the outcomes, in one line. */
function Note({ step, time }: { step: TrailStep; time: string }) {
  const { kind, actor, stage, to, from, into, note } = step;
  const words = kind === "move" ? `${actor} moved it to ${into ?? "another version"}${to && to.id !== stage.id ? `, at ${to.name}` : ""}`
    : kind === "allowed" ? `${actor} allowed one more round`
      : kind === "release" ? `${actor} ended the claim`
        : kind === "claim" ? `${actor} took it on`
          : `${actor} set it from ${slug(from)} to ${slug(into)}, past the flow${to ? `, back to ${to.name}` : ""}`;
  return (
    <li className="staple-step" data-step={kind}>
      <StepMark icon={NOTE_ICONS[kind]!} tone="plain" />
      <div className="min-w-0">
        <div className="staple-step-head"><span className="staple-step-who">{words}</span><span className="staple-step-time">{time}</span></div>
        {note ? <p className="staple-step-note">{note}</p> : null}
      </div>
    </li>
  );
}
