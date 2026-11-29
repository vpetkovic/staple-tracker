/**
 * PROTOTYPE: how a flow is defined. The flow IS its text definition, a document on its scope;
 * the diagram draws it. Click a stage and the definition jumps to its block, and the Stage tab
 * reads that stage back in plain words: what the agent is told, what Staple checks before the
 * ticket may leave, and where each outcome goes. Nothing is saved or parsed: edits stay in this
 * tab.
 */
import { RotateCcw, ShieldCheck } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { AgentChip, FlowCanvas, KIND_ICON, KIND_WORDS } from "./FlowCanvas";
import { GATE_WORDS, OUTCOME_WORDS, PROVIDER_WORDS, flowToYaml, type Flow, type Stage } from "./proto-flows";

const BTN = "focus-ring relative inline-flex h-7 min-h-0 shrink-0 items-center gap-1 rounded-md border bg-card px-2 text-label font-medium hover:bg-surface-hover before:absolute before:-inset-y-1 before:inset-x-0 before:content-['']";

type Pane = "definition" | "stage";

export function FlowEditor({ initial }: { initial: Flow }) {
  const [flow, setFlow] = useState<Flow>(initial);
  const saved = useMemo(() => flowToYaml(initial), [initial]);
  const [text, setText] = useState(saved);
  const [stageId, setStageId] = useState<string | null>(null);
  const [pane, setPane] = useState<Pane>("definition");
  const area = useRef<HTMLTextAreaElement>(null);
  const edited = text !== saved;

  // Clicking a stage puts the definition's cursor on that stage's block.
  useEffect(() => {
    if (!stageId || pane !== "definition" || !area.current) return;
    const at = text.indexOf(`  - id: ${stageId}\n`);
    if (at < 0) return;
    const end = text.indexOf("\n  - id: ", at + 1);
    const box = area.current;
    box.focus({ preventScroll: true });
    box.setSelectionRange(at, end < 0 ? text.length : end);
    const line = text.slice(0, at).split("\n").length - 1;
    box.scrollTop = Math.max(0, line * 17 - 40);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageId, pane]);

  const stage = flow.stages.find((entry) => entry.id === stageId) ?? null;

  return (
    <div className="flex min-h-0 flex-1 gap-3 max-lg:flex-col">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 max-lg:flex-none">
        <div className="flex flex-wrap items-center gap-2 text-label" data-flow-summary>
          <span className="font-medium">{flow.name}</span>
          <span className="text-muted-foreground">· applies to: {flow.scope.label}</span>
          <span className="text-muted-foreground">· round cap {flow.roundCap}</span>
          <span className="text-muted-foreground">· {flow.merge === "person" ? "a person merges" : "the agent may merge once every gate passes"}</span>
          {flow.builtIn ? <span className="rounded-md bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">Built in: today's protocol</span> : null}
        </div>
        <FlowCanvas
          flow={flow}
          mode="edit"
          tickets={[]}
          selectedStage={stageId}
          selectedTicket={null}
          onSelectStage={(id) => {
            setStageId(id);
          }}
          onSelectTicket={() => {}}
          onMoveStage={(id, x, y) => setFlow((current) => ({ ...current, stages: current.stages.map((entry) => (entry.id === id ? { ...entry, x, y } : entry)) }))}
          className="lg:min-h-[420px] lg:flex-1 max-lg:h-[380px] max-md:h-[320px]"
        />
        <p className="text-caption text-muted-foreground">The diagram is drawn from the definition. Click a stage to jump to it; drag one to tidy the layout.</p>
      </div>

      <aside className="flex min-h-0 w-[460px] shrink-0 flex-col rounded-lg border bg-card max-lg:w-full" aria-label="Flow definition" data-flow-inspector>
        <div className="flex shrink-0 items-center gap-1 border-b px-2 pt-1.5" role="tablist" aria-label="Definition">
          {(
            [
              ["definition", "Definition"],
              ["stage", stage ? `Stage: ${stage.name}` : "Stage"],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={pane === id} onClick={() => setPane(id)} className={cn("focus-ring-inset -mb-px h-8 min-h-0 border-b-2 border-transparent px-2 text-label font-medium text-muted-foreground", pane === id && "border-foreground text-foreground")}>
              {label}
            </button>
          ))}
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3">
          {pane === "definition" ? (
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              <p className="text-caption text-muted-foreground">
                This text is the flow: a document on {flow.scope.kind === "workspace" ? "the workspace" : `its ${flow.scope.kind}`}, synced and versioned like any ticket document. An agent that claims a ticket it applies to gets the stage it is in, with its instructions and gate.
              </p>
              <textarea
                ref={area}
                spellCheck={false}
                value={text}
                onChange={(event) => setText(event.target.value)}
                aria-label="Flow definition"
                className="focus-ring min-h-[420px] flex-1 resize-none rounded-md border border-input bg-surface-sunken p-2.5 font-mono text-[11.5px] leading-[17px] whitespace-pre"
                data-flow-definition
              />
              <div className="flex items-center gap-2 text-caption">
                <span className="inline-flex items-center gap-1 text-muted-foreground">
                  <ShieldCheck aria-hidden className="size-3.5" />
                  {flow.stages.length - 1} stages · {flow.edges.length} outcomes · every gate known
                </span>
                <span className="ml-auto text-text-tertiary">{edited ? "Edited · prototype, not saved" : "Prototype · not saved"}</span>
                {edited ? (
                  <button type="button" className={BTN} onClick={() => setText(saved)}>
                    <RotateCcw aria-hidden className="size-3.5" /> Reset
                  </button>
                ) : null}
              </div>
            </div>
          ) : stage ? (
            <StageReading stage={stage} flow={flow} />
          ) : (
            <p className="text-label text-muted-foreground">Click a stage on the diagram to read it here.</p>
          )}
        </div>
      </aside>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5 border-t pt-3 first:border-t-0 first:pt-0">
      <h4 className="text-caption font-medium tracking-wide text-text-tertiary uppercase">{title}</h4>
      {children}
    </section>
  );
}

/** One stage in plain words: what the definition says, as the agent and Staple read it. */
function StageReading({ stage, flow }: { stage: Stage; flow: Flow }) {
  const Icon = KIND_ICON[stage.kind];
  const names = new Map(flow.stages.map((entry) => [entry.id, entry.name]));
  const out = flow.edges.filter((edge) => edge.from === stage.id);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <span className="staple-flow-kind grid size-7 place-items-center rounded-md" data-kind={stage.kind}>
          <Icon aria-hidden className="size-4" />
        </span>
        <div>
          <h3 className="text-title font-semibold">{stage.name}</h3>
          <p className="text-label text-muted-foreground">
            {KIND_WORDS[stage.kind]} · {stage.summary}
          </p>
        </div>
      </div>
      {stage.kind === "start" ? <p className="text-label">A flow starts when an agent claims a ticket it applies to. Nothing else starts it: Staple never launches a session.</p> : null}
      {stage.instructions ? (
        <Section title="The agent is told">
          <p className="text-label">{stage.instructions}</p>
          {stage.command ? <code className="rounded-md bg-surface-sunken p-1.5 font-mono text-caption">{stage.command}</code> : null}
        </Section>
      ) : null}
      {stage.reviewers ? (
        <Section title="Reviews required">
          <p className="text-caption text-muted-foreground">Each by {stage.independence === "provider" ? "a different provider from the builder's" : "a new session, not the one that built it"}. Any one asking for changes sends the ticket back with its findings.</p>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {stage.reviewers.map((reviewer) => (
              <li key={reviewer.id} className="flex items-center gap-2 text-label">
                <span className="w-20 font-medium">{reviewer.name}</span>
                <span className="text-muted-foreground">{reviewer.when}</span>
                {reviewer.suggest ? <span className="ml-auto text-caption text-muted-foreground">suggested: {PROVIDER_WORDS[reviewer.suggest.provider]}</span> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {stage.gates.length ? (
        <Section title="Staple checks before it leaves">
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
          <p className="text-caption text-muted-foreground">Recording an outcome without this evidence is refused, and the refusal says what is missing.</p>
        </Section>
      ) : null}
      {stage.owner ? (
        <Section title="Waits on">
          <p className="text-label">{stage.owner === "author" ? "Whoever filed the ticket. It shows in their Inbox." : `${stage.owner}. It shows in their Inbox; only a person approves, sends back or allows another round.`}</p>
        </Section>
      ) : null}
      {stage.suggest ? (
        <Section title="Suggested agent">
          <div className="flex items-center gap-1.5 text-caption text-muted-foreground">
            <AgentChip provider={PROVIDER_WORDS[stage.suggest.provider]} model={stage.suggest.model} /> A suggestion: the calling agent decides who does the work.
          </div>
        </Section>
      ) : null}
      {out.length ? (
        <Section title="Outcomes">
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {out.map((edge) => (
              <li key={edge.id} className="flex items-center gap-2 text-label">
                <span className="staple-flow-outcome rounded px-1 text-caption font-medium" data-outcome={edge.outcome}>
                  {edge.outcome === "next" ? "done" : OUTCOME_WORDS[edge.outcome]}
                </span>
                → {names.get(edge.to)}
                {edge.outcome === "changes" || edge.outcome === "fail" ? <span className="text-caption text-muted-foreground">counts a round (cap {flow.roundCap})</span> : null}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}
