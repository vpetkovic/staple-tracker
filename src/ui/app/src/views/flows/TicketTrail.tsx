/**
 * PROTOTYPE: one ticket's way through its flow, round by round. Each step is an attempt the
 * tracker already records (who, which model, when, how long, the outcome), and a review's
 * findings carry the disposition its owner gave each one, so "why did it go back" is on the page.
 */
import { ArrowLeft, Check, GitPullRequestArrow, GitPullRequestDraft, GitMerge, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { KIND_ICON } from "./FlowCanvas";
import { GATE_WORDS, agentBrief, type Flow, type FlowTicket, type TrailStep } from "./proto-flows";

const OUTCOME_LABEL: Record<TrailStep["outcome"], string> = {
  next: "done",
  pass: "pass",
  changes: "changes",
  fail: "fail",
  needs_info: "needs info",
  reject: "not built",
  escalate: "escalated",
  running: "running",
  waiting: "waiting",
  refused: "refused",
};

export const STATE_WORDS: Record<FlowTicket["state"], string> = {
  working: "Working",
  waiting: "Waiting on someone else",
  needs_you: "Needs you",
  done: "Done",
};

const BTN = "focus-ring relative inline-flex h-7 min-h-0 items-center gap-1.5 rounded-md border bg-card px-2 text-label font-medium hover:bg-surface-hover before:absolute before:-inset-y-1 before:inset-x-0 before:content-['']";

export function PrChip({ pr }: { pr: NonNullable<FlowTicket["pr"]> }) {
  const Icon = pr.state === "merged" ? GitMerge : pr.state === "draft" ? GitPullRequestDraft : GitPullRequestArrow;
  return (
    <span className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-caption">
      <Icon aria-hidden className="size-3 text-muted-foreground" />#{pr.number}
      <span className="text-muted-foreground">{pr.state}</span>
      {pr.state !== "merged" ? <span className={cn("text-muted-foreground", pr.checks === "failing" && "text-destructive")}>· checks {pr.checks}</span> : null}
    </span>
  );
}

export function TicketTrail({ ticket, flow, onBack }: { ticket: FlowTicket; flow: Flow; onBack?: () => void }) {
  const rounds = new Map<number, TrailStep[]>();
  for (const step of ticket.trail) rounds.set(step.round, [...(rounds.get(step.round) ?? []), step]);
  const stages = new Map(flow.stages.map((stage) => [stage.id, stage]));
  const here = stages.get(ticket.stageId);
  const open = ticket.trail.flatMap((step) => step.findings ?? []).filter((finding) => finding.disposition === "fix here" && !finding.resolution);
  return (
    <div className="flex flex-col gap-3" data-ticket-trail={ticket.ref}>
      {onBack ? (
        <button type="button" onClick={onBack} className="focus-ring relative -ml-1 inline-flex h-6 min-h-0 w-fit items-center gap-1 rounded px-1 text-label text-muted-foreground hover:text-foreground before:absolute before:-inset-y-1.5 before:inset-x-0 before:content-['']">
          <ArrowLeft aria-hidden className="size-3.5" /> All tickets
        </button>
      ) : null}
      <div>
        <div className="flex items-center gap-2 font-mono text-label text-muted-foreground">
          {ticket.ref}
          <span className="inline-flex items-center gap-1 font-sans">
            <span aria-hidden className="staple-flow-dot size-1.5 rounded-full" data-state={ticket.state} />
            {STATE_WORDS[ticket.state]}
          </span>
        </div>
        <h3 className="mt-0.5 text-title font-semibold">{ticket.title}</h3>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
          <span className="rounded-md bg-muted px-1.5 py-0.5">
            {here?.name ?? ticket.stageId} · round {ticket.round} of {flow.roundCap}
          </span>
          {ticket.pr ? <PrChip pr={ticket.pr} /> : null}
          {ticket.surfaces?.map((surface) => (
            <span key={surface} className="rounded-md border px-1.5 py-0.5">
              {surface}
            </span>
          ))}
        </div>
      </div>

      {ticket.state === "needs_you" ? (
        <div className="rounded-lg border border-[color-mix(in_oklab,var(--status-task-in_review)_45%,var(--border))] bg-[color-mix(in_oklab,var(--status-task-in_review)_6%,var(--card))] p-2.5">
          <p className="text-body">{ticket.trail[ticket.trail.length - 1]?.note}</p>
          {open.length > 0 ? <p className="mt-1 text-label text-muted-foreground">{open.length} finding still open after the last round.</p> : null}
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button type="button" className={BTN}>
              Open PR #{ticket.pr?.number}
            </button>
            <button type="button" className={BTN}>
              Send back with a note
            </button>
            {ticket.round >= flow.roundCap ? (
              <button type="button" className={BTN}>
                Allow one more round
              </button>
            ) : null}
          </div>
          <p className="mt-1.5 text-caption text-text-tertiary">{flow.merge === "person" ? "You merge. This flow does not let the agent merge." : "This flow lets the agent merge once every gate passes."}</p>
        </div>
      ) : null}

      {ticket.state !== "done" && ticket.state !== "needs_you" ? (
        <details className="rounded-lg border" open={ticket.state === "working"}>
          <summary className="focus-ring-inset cursor-pointer px-2.5 py-1.5 text-label font-medium">What the agent holding it is told</summary>
          <pre className="m-0 overflow-x-auto border-t bg-surface-sunken px-2.5 py-2 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap" data-agent-brief>
            {agentBrief(flow, ticket)}
          </pre>
        </details>
      ) : null}

      <ol className="m-0 flex list-none flex-col gap-3 p-0" aria-label="Rounds">
        {[...rounds.entries()].map(([round, steps]) => (
          <li key={round}>
            <div className="mb-1.5 flex items-center gap-2 text-caption font-medium tracking-wide text-text-tertiary uppercase">
              Round {round}
              <span className="h-px flex-1 bg-border" />
            </div>
            <ol className="m-0 flex list-none flex-col p-0">
              {steps.map((step, index) => {
                const stage = stages.get(step.stageId);
                const Icon = stage ? KIND_ICON[stage.kind] : KIND_ICON.agent;
                return (
                  <li key={index} className="relative flex gap-2.5 pb-3 last:pb-0">
                    {index < steps.length - 1 ? <span aria-hidden className="absolute top-6 bottom-0 left-[11px] w-px bg-border" /> : null}
                    <span className="staple-flow-kind relative grid size-6 shrink-0 place-items-center rounded-md" data-kind={stage?.kind ?? "agent"}>
                      <Icon aria-hidden className="size-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-body font-medium">{step.label}</span>
                        <span className="staple-flow-outcome rounded px-1 text-caption font-medium" data-outcome={step.outcome}>
                          {OUTCOME_LABEL[step.outcome]}
                        </span>
                        <span className="ml-auto shrink-0 text-caption tabular-nums text-text-tertiary">
                          {step.at}
                          {step.duration ? ` · ${step.duration}` : ""}
                        </span>
                      </div>
                      <div className="text-caption text-muted-foreground">
                        {step.actor}
                        {step.model ? ` · ${step.model}` : ""}
                      </div>
                      {step.note ? <p className="mt-0.5 text-label text-foreground/85">{step.note}</p> : null}
                      {step.gates?.length ? (
                        <ul className="mt-1 flex list-none flex-wrap gap-x-2.5 gap-y-0.5 p-0" aria-label="Gates checked">
                          {step.gates.map((gate) => (
                            <li key={gate.kind} className="staple-flow-gate inline-flex items-center gap-1 text-caption text-muted-foreground" data-ok={gate.ok}>
                              {gate.ok ? <Check aria-hidden className="size-3" /> : <X aria-hidden className="size-3" />}
                              {GATE_WORDS[gate.kind].label}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {step.findings ? (
                        <ul className="mt-1 flex list-none flex-col gap-1 p-0">
                          {step.findings.map((finding, i) => (
                            <li key={i} className="rounded-md border bg-surface-sunken px-2 py-1 text-label">
                              <span>{finding.text}</span>
                              <span className="mt-0.5 flex flex-wrap gap-1.5 text-caption text-muted-foreground">
                                <span className="font-medium text-foreground/80">{finding.disposition}</span>
                                {finding.resolution ? <span>→ {finding.disposition === "fix here" ? `fixed in ${finding.resolution}` : `filed as ${finding.resolution}`}</span> : <span>→ open</span>}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          </li>
        ))}
      </ol>
    </div>
  );
}
