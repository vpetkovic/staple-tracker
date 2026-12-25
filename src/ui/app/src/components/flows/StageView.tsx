/**
 * One stage of a flow: what its agent is told or its person is asked, the gates to leave it, where it
 * leads, and the tickets at it. The Flows page draws it in its panel and its phone sheet, and a ticket's
 * diagram on a phone under the stage in view.
 */
import { ArrowRight, CopyPlus, Lock, PencilLine } from "lucide-react";
import type { ReactNode } from "react";
import type { FlowTicket, TrailGate } from "../../../../../core/flow-tickets";
import { fieldValue } from "../../../../../core/flows/fields";
import type { Flow, StageBlock } from "../../../../../core/flows/model";
import { FLOW_FIELDS } from "../../../../../core/flows/registry";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { FlowCue } from "./FlowCue";
import { OutcomeTag } from "./FlowTrail";
import { GateList, judgedGate } from "./GateList";
import { iconOf, outcomeFacts, stageFacts, workedStages } from "./flow-words";
import { holderWords, TAP, timeIn } from "./ticket-words";

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="m-0 flex items-baseline justify-between gap-3 text-label font-medium text-text-tertiary">{title}{hint ? <span className="text-right text-caption font-normal">{hint}</span> : null}</h3>
      {children}
    </section>
  );
}
const PROSE = "m-0 text-body whitespace-pre-line wrap-anywhere text-text-secondary";

export function StageView({ flow, stage, builtIn = false, tickets, now, judged = null, phone = false, onDuplicate, onEdit, onTicket }: {
  flow: Flow;
  stage: StageBlock;
  /** Staple's own flow, which a person can only copy. */
  builtIn?: boolean;
  tickets: readonly FlowTicket[];
  now: number;
  /** The gates as they stand for the ticket it is read for, in place of what each asks. */
  judged?: readonly TrailGate[] | null;
  /** In a sheet, which names the stage itself. */
  phone?: boolean;
  onDuplicate?: () => void;
  /** Absent where the flow cannot be edited. */
  onEdit?: () => void;
  /** Absent, its tickets are only named. */
  onTicket?: (ref: string) => void;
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
        <div className={cn("flex items-center gap-2.5", phone && !builtIn && !onEdit && "sr-only")}>
          {phone ? null : <span className="staple-flow-kind"><Icon aria-hidden /></span>}
          <h2 data-panel-title={stage.id} tabIndex={-1} className={cn("m-0 min-w-0 flex-1 truncate text-title font-semibold outline-none", phone && "sr-only")}>{stage.name}</h2>
          {builtIn ? <Button variant="outline" size="sm" className={cn(TAP, "h-7")} onClick={onDuplicate}><CopyPlus aria-hidden className="size-3.5" />Duplicate to edit</Button> : onEdit ? <Button variant="outline" size="sm" className={cn(TAP, "h-7")} onClick={onEdit}><PencilLine aria-hidden className="size-3.5" />Edit</Button> : null}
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
        <Section title="Gates to leave" hint={facts.gates.length && !judged ? "Checked when an outcome is recorded" : undefined}>
          {judged?.length ? <GateList label="Gates to leave" gates={judged.map((gate) => judgedGate(gate))} /> : facts.gates.length ? <GateList label="Gates to leave" gates={facts.gates.map(({ id, label, description }) => ({ id, label, mark: "rule", detail: description }))} /> : <p className={cn(PROSE, "text-text-tertiary")}>None.</p>}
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
              {tickets.map((ticket) => {
                const words = (
                  <>
                    <span className="truncate text-body">{ticket.title}</span>
                    <span className="flex items-center gap-2 text-label text-text-tertiary"><span className="font-mono text-[11px]">{ticket.ref}</span><FlowCue ticket={ticket} name={false} />{[holderWords(ticket), timeIn(ticket.since, now)].filter(Boolean).join(" · ")}</span>
                  </>
                );
                const box = "flex min-w-0 flex-col gap-0.5 py-1.5";
                return (
                  <li key={ticket.ref}>
                    {onTicket ? <button type="button" onClick={() => onTicket(ticket.ref)} className={cn(box, "focus-ring-inset -mx-2 w-[calc(100%+1rem)] rounded-md px-2 text-left hover:bg-surface-hover")}>{words}</button> : <div className={box}>{words}</div>}
                  </li>
                );
              })}
            </ul>
          </Section>
        ) : null}
      </div>
    </div>
  );
}
