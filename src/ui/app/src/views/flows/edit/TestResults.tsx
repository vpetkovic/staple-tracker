/**
 * What the draft would have done with tickets already finished: four figures, and the tickets under what
 * would have come of them. The one selected has its way lit on the canvas and says why. What nothing
 * recorded can tell is a group of its own, and never counted as the same.
 */
import { ArrowRight, ChevronRight, FlaskConical, History, LoaderCircle, RotateCcw, ShieldX, X } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { ReplayResult } from "../../../../../../core/flow-replay";
import type { FlowTest, TestedTicket } from "../../../../../../core/flow-test";
import { listed } from "../../../../../../core/flows/gates";
import { serializeFlow } from "../../../../../../core/flows/stored-form";
import { stageRole } from "../../../../../../core/flows/validate";
import { OutcomeTag } from "@/components/flows/FlowTrail";
import { EmptyState, EmptyStateAction, LoadingState } from "@/components/plain/States";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { dayWords } from "../flows-model";
import { FIELD, Problem } from "./BlockForm";
import { changedSince, scopeWords, TEST_SPANS, type DraftTest } from "./use-draft-test";
import type { FlowEditor } from "./use-flow-editor";

const FIGURES: readonly { readonly result: ReplayResult; readonly words: string }[] = [
  { result: "same", words: "same path" }, { result: "different", words: "different route" }, { result: "refused", words: "refused" }, { result: "not_testable", words: "not testable" },
];
const GROUPS: readonly { readonly result: ReplayResult; readonly title: string }[] = [
  { result: "different", title: "Would take a different route" }, { result: "refused", title: "Would be refused" }, { result: "not_testable", title: "Not testable" }, { result: "same", title: "Same path" },
];

/** "today 14:20", or the day. */
export function testedWords(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  return then.toDateString() === now.toDateString() ? `today ${[then.getHours(), then.getMinutes()].map((part) => String(part).padStart(2, "0")).join(":")}` : dayWords(iso, now);
}

/** The four figures in a line, with which tickets and when: what publishing says of the last test. */
export const countWords = ({ counts, testedAt, scope }: Pick<FlowTest, "counts" | "testedAt" | "scope">, now?: Date): string =>
  [...FIGURES.map(({ result, words }) => `${counts[result]} ${words}`), scopeWords(scope, now), testedWords(testedAt, now)].join(" · ");

/** The flow is as it is published: a result of a draft it had, or was published from, is not of it. */
export const hasNothingToTest = ({ kept, unsaved }: Pick<FlowEditor, "kept" | "unsaved">): boolean => !kept && unsaved === 0;

export const staleWords = (changes: number): string => `Tested before your last ${changes === 1 ? "change" : `${changes} changes`}.`;

/** Under a result the draft has left behind. */
export function StaleTest({ changes }: { changes: number }) {
  return changes === 0 ? null : <p className="m-0 flex items-center gap-1.5 text-label text-[var(--plain-tight-fg)]" data-test-stale=""><History aria-hidden className="size-3.5 shrink-0" />{staleWords(changes)}</p>;
}

const SAVING = "Saving your changes to the draft, and testing it.";

export function TestResults({ editor, test: { last, running, savedFirst, refusal, picked, run, pick } }: { editor: FlowEditor; test: DraftTest }) {
  const nothing = hasNothingToTest(editor);
  // The strip over the canvas is how it is brought up to date.
  const behind = editor.olderThan ? <p className="m-0 text-label wrap-anywhere text-[var(--plain-tight-fg)]" data-test-behind="">This draft starts from an older version, so a test of it leaves out what v{editor.version} changed. Update the draft first.</p> : null;
  const saves = editor.unsaved > 0 ? <p className="m-0 text-label text-text-tertiary">Your {editor.unsaved === 1 ? "unsaved change is" : `${editor.unsaved} unsaved changes are`} saved to the draft first.</p> : null;
  if (!last || nothing) {
    return running ? (
      <div className="py-4"><p className="m-0 px-4 text-label text-text-tertiary" role="status">{savedFirst ? SAVING : "Testing the draft."}</p><LoadingState rows={5} label="Testing the draft" /></div>
    ) : (
      <div data-test-tab="before">
        <EmptyState
          size="pane" icon={FlaskConical} title={nothing ? "Nothing to test yet" : "Test the draft"} className="py-16"
          action={nothing ? undefined : <EmptyStateAction onClick={() => run()}>{editor.unsaved ? "Save and test" : "Test draft"}</EmptyStateAction>}
        >
          {nothing ? `The draft says what v${editor.version} says. Change something, and test what that would have done.` : "Run the draft against finished tickets to see where it would refuse or route differently. Nothing is written."}
        </EmptyState>
        <div className="flex flex-col gap-2 px-4 text-center">{nothing ? null : <>{behind}{saves}</>}<Problem>{refusal}</Problem></div>
      </div>
    );
  }
  const { test } = last;
  const { tickets, counts, scope } = test;
  const span = TEST_SPANS.find(({ days }) => days === scope.days);
  return (
    <div className="flex flex-col gap-3 p-4" data-test-tab="results" aria-busy={running || undefined}>
      <div className="flex flex-col gap-0.5">
        <h3 className="m-0 text-body font-medium" role="status">Tested against {tickets.length} finished {tickets.length === 1 ? "ticket" : "tickets"} · {testedWords(test.testedAt)}</h3>
        <p className="m-0 text-label text-text-tertiary">{!savedFirst ? "Nothing was written." : running ? SAVING : "Your changes were saved to the draft first. The test itself wrote nothing."}{test.capped ? ` More were finished in that time: these are the newest ${tickets.length}.` : ""}</p>
        <StaleTest changes={changedSince(last, serializeFlow(editor.flow))} />
      </div>
      <div className="flex items-center gap-2">
        <Select value={span ? String(span.days) : ""} onValueChange={(days) => run(Number(days))} disabled={running}>
          <SelectTrigger aria-label="Which tickets" data-test-span="" className={cn(FIELD, "h-8! min-h-0 min-w-0 flex-1 px-2.5 md:text-label")}><span className="truncate">{scope.tickets ? "Tested" : "Finished on this flow"} · {scopeWords(scope)}</span></SelectTrigger>
          <SelectContent>{TEST_SPANS.map((each) => <SelectItem key={each.days} value={String(each.days)}>Finished on this flow · {each.label}</SelectItem>)}</SelectContent>
        </Select>
        <Button type="button" variant="outline" className="h-8 min-h-0 shrink-0 gap-1.5 px-2.5 text-body" disabled={running} onClick={() => run()}>
          {running ? <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> : <RotateCcw aria-hidden className="size-3.5" />}{running ? "Testing" : editor.unsaved ? "Save and test" : "Run again"}
        </Button>
      </div>
      {behind}
      {saves}
      <Problem>{refusal}</Problem>
      <dl className="m-0 flex divide-x rounded-lg border" data-test-figures="">
        {FIGURES.map(({ result, words }) => (
          <div key={result} className="flex flex-auto flex-col-reverse px-2 py-2" data-figure={result}>
            <dt className="text-label whitespace-nowrap text-text-tertiary">{words}</dt>
            <dd className={cn("m-0 text-[17px] leading-6 font-semibold tabular-nums", result === "refused" && counts.refused > 0 && "text-[var(--plain-risk-fg)]")}>{counts[result]}</dd>
          </div>
        ))}
      </dl>
      {tickets.length ? <Groups {...{ editor, tickets, picked, pick }} /> : (
        <EmptyState size="pane" icon={FlaskConical} title="No finished ticket to test it on" className="py-8">None was finished on this flow in that time.</EmptyState>
      )}
    </div>
  );
}

function Groups({ editor, tickets, picked, pick }: { editor: FlowEditor; tickets: readonly TestedTicket[]; picked: TestedTicket | null; pick: DraftTest["pick"] }) {
  const [open, setOpen] = useState<Partial<Record<ReplayResult, boolean>>>({ same: false });
  const host = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && picked) {
      event.preventDefault();
      pick(null);
      return;
    }
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    const from = (event.target as HTMLElement).dataset?.testTicket;
    if (step === 0 || from === undefined) return;
    event.preventDefault();
    const all = [...host.current!.querySelectorAll<HTMLElement>("[data-test-ticket]")];
    const next = all[all.findIndex((each) => each.dataset.testTicket === from) + step];
    if (!next) return;
    next.focus();
    pick(next.dataset.testTicket!);
  };
  const toggle = (ref: string) => pick(picked?.ref === ref ? null : ref);
  return (
    <div ref={host} onKeyDown={onKeyDown} className="-mx-2 flex flex-col gap-2">
      {GROUPS.map(({ result, title }) => {
        const own = tickets.filter((ticket) => ticket.result === result);
        if (own.length === 0) return null;
        const shown = open[result] ?? true;
        return (
          <section key={result} data-test-group={result}>
            <h4 className="m-0">
              <button type="button" aria-expanded={shown} onClick={() => setOpen({ ...open, [result]: !shown })} className="focus-ring-inset flex h-8 min-h-0 w-full items-center gap-1.5 rounded-md px-2 text-left text-label font-medium hover:bg-surface-hover">
                <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-text-tertiary transition-transform motion-reduce:transition-none", shown && "rotate-90")} />{title} <span className="font-normal text-text-tertiary tabular-nums">{own.length}</span>
              </button>
            </h4>
            {!shown ? null : result === "not_testable" ? <Untestable {...{ tickets: own, picked, toggle }} /> : (
              <ul role="list" className="m-0 flex list-none flex-col p-0">
                {own.map((ticket) => <Row key={ticket.ref} ticket={ticket} picked={picked === ticket} onPick={() => toggle(ticket.ref)}><Way editor={editor} ticket={ticket} /></Row>)}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

function Row({ ticket, picked, onPick, children }: { ticket: TestedTicket; picked: boolean; onPick: () => void; children: ReactNode }) {
  const { ref, title, result, because, missing, why, untested, currentValues } = ticket;
  return (
    <li className={cn("rounded-md", picked && "bg-surface-selected")}>
      <button type="button" data-test-ticket={ref} aria-pressed={picked} onClick={onPick} className="focus-ring-inset flex min-h-8 w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-surface-hover">
        <span className="shrink-0 font-mono text-[11px] leading-[18px] text-text-tertiary">{ref}</span>
        <span className="min-w-0 flex-1 truncate text-body" title={title}>{title}</span>
        {result === "refused" ? <OutcomeTag tone="refused"><ShieldX aria-hidden /> refused</OutcomeTag> : because.map((value) => <OutcomeTag key={value}>{value}</OutcomeTag>)}
      </button>
      {picked || missing.length ? (
        <div className="flex flex-col gap-1.5 pt-0.5 pr-2 pb-2.5 pl-2 text-label text-text-secondary" data-test-why={picked ? "" : undefined}>
          {picked ? children : null}
          {missing.map((gate) => <p key={gate.gate} className="m-0 flex items-center gap-1.5 text-body text-foreground"><X aria-hidden className="size-3.5 shrink-0 text-[var(--plain-risk-fg)]" />{gate.label}</p>)}
          {picked && why ? <p className="m-0 wrap-anywhere">{why}</p> : null}
          {picked && currentValues.length ? <p className="m-0 text-text-tertiary" data-current-value="">Current value only: {currentWords(currentValues)}</p> : null}
          {picked ? [...new Set(untested.map(({ message }) => message))].map((message) => <p key={message} className="m-0 wrap-anywhere text-text-tertiary">Not testable: {message}</p>) : null}
        </div>
      ) : null}
    </li>
  );
}

/** "its labels and its priority were not recorded then, and are read as they are now." */
function currentWords(values: TestedTicket["currentValues"]): string {
  const read = [...new Set(values.map(({ of }) => (of === "kind" ? "its task type" : of === "label" ? "its labels" : "its priority")))];
  const many = read.length > 1 || read[0] === "its labels";
  return `${listed(read)} ${many ? "were" : "was"} not recorded then, and ${many ? "are read as they are" : "is read as it is"} now.`;
}

/** The stages in the order it would come to them. One it never came to is taken to have sent it on. */
function Way({ editor: { flow }, ticket: { path } }: { editor: FlowEditor; ticket: TestedTicket }) {
  const end = path.at(-1)?.to;
  const ends = (id: string) => flow.stages.some((stage) => stage.id === id && stageRole(stage) !== undefined);
  const stages = [...path.map(({ stage, recorded }) => ({ ...stage, recorded })), ...(end && !ends(end.id) ? [{ ...end, recorded: true }] : [])].filter(({ id }) => !ends(id));
  return (
    <p className="m-0 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-foreground" data-test-way="">
      {stages.map(({ id, name, recorded }, index) => <span key={`${id}:${index}`} className="inline-flex items-center gap-1.5">{index ? <ArrowRight aria-label="then" className="size-3 shrink-0 text-text-tertiary" /> : null}{name}{recorded ? null : <span className="text-text-tertiary" data-assumed="">(assumed)</span>}</span>)}
    </p>
  );
}

/** Those nothing can be told of for one reason are told together. */
function Untestable({ tickets, picked, toggle }: { tickets: readonly TestedTicket[]; picked: TestedTicket | null; toggle: (ref: string) => void }) {
  const reasons = [...new Set(tickets.map(({ why }) => why))];
  return (
    <ul role="list" className="m-0 flex list-none flex-col gap-2.5 px-2 pt-1 pb-1.5">
      {reasons.map((why) => (
        <li key={why}>
          <span className="-mx-1 flex flex-wrap gap-x-1">
            {tickets.filter((each) => each.why === why).map(({ ref, title }) => (
              <button key={ref} type="button" data-test-ticket={ref} aria-pressed={picked?.ref === ref} aria-label={`${ref}, ${title}`} title={title} onClick={() => toggle(ref)} className="focus-ring-inset relative min-h-0 rounded-sm px-1 font-mono text-[11px] leading-5 text-text-tertiary hover:bg-surface-hover aria-pressed:bg-surface-selected aria-pressed:text-foreground pointer-coarse:before:absolute pointer-coarse:before:-inset-1">{ref}</button>
            ))}
          </span>
          <p className="m-0 text-label wrap-anywhere text-text-secondary">{why}</p>
        </li>
      ))}
    </ul>
  );
}
