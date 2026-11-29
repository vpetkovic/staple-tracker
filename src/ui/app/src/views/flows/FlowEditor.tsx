/**
 * PROTOTYPE: how a flow is defined. The diagram is edited directly: add a stage from the
 * palette, drag it, drag from one stage's right edge to another to add an outcome, click to
 * inspect. The inspector holds what a picture cannot: what the agent is told at a stage, the gate
 * Staple checks before the ticket may leave it, who it suggests, each outcome's target, and the
 * flow's own settings. The Definition tab shows what would be stored. Nothing is saved: edits
 * live in this tab only.
 */
import { Plus, RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { FlowCanvas, KIND_ICON, KIND_WORDS } from "./FlowCanvas";
import { GATE_WORDS, OUTCOME_WORDS, flowToYaml, type Flow, type FlowEdge, type GateKind, type Independence, type Outcome, type Provider, type Stage, type StageKind } from "./proto-flows";

const OUTCOMES: Outcome[] = ["next", "pass", "changes", "fail", "needs_info", "reject", "escalate"];
const OUTCOME_OPTION: Record<Outcome, string> = { ...OUTCOME_WORDS, next: "done (no verdict)" };
const GATES = Object.keys(GATE_WORDS) as GateKind[];

/*
 * Text in a field is 16px on a phone: iOS zooms the page into any field whose text is smaller,
 * and the app's own Input does the same (`text-base md:text-sm`). The desk keeps the body size.
 */
const FIELD = "h-8 min-h-0 px-2 text-base md:text-body";
const SELECT = "focus-ring h-8 min-h-0 w-full rounded-md border border-input bg-field px-1.5 text-base md:text-body";
const AREA = "min-h-24 px-2 text-base md:text-body";
const BTN = "focus-ring relative inline-flex h-7 min-h-0 shrink-0 items-center gap-1 rounded-md border bg-card px-2 text-label font-medium hover:bg-surface-hover before:absolute before:-inset-y-1 before:inset-x-0 before:content-['']";

const DEFAULT_GATES: Record<StageKind, GateKind[]> = {
  start: [],
  agent: ["worklog"],
  review: ["independent-review", "findings-classified"],
  check: ["check-evidence"],
  person: ["approval"],
  end: [],
};

type Pane = "inspect" | "definition";

export function FlowEditor({ initial }: { initial: Flow }) {
  const [flow, setFlow] = useState<Flow>(initial);
  const [stageId, setStageId] = useState<string | null>(initial.stages.find((stage) => stage.id === "build")?.id ?? null);
  const [edgeId, setEdgeId] = useState<string | null>(null);
  const [pane, setPane] = useState<Pane>("inspect");
  const dirty = flow !== initial;

  const updateStage = useCallback((id: string, patch: Partial<Stage>) => setFlow((current) => ({ ...current, stages: current.stages.map((stage) => (stage.id === id ? { ...stage, ...patch } : stage)) })), []);
  const updateEdge = useCallback((id: string, patch: Partial<FlowEdge>) => setFlow((current) => ({ ...current, edges: current.edges.map((edge) => (edge.id === id ? { ...edge, ...patch } : edge)) })), []);
  const removeEdge = (id: string) => {
    setFlow((current) => ({ ...current, edges: current.edges.filter((edge) => edge.id !== id) }));
    setEdgeId(null);
  };
  const removeStage = (id: string) => {
    setFlow((current) => ({ ...current, stages: current.stages.filter((stage) => stage.id !== id), edges: current.edges.filter((edge) => edge.from !== id && edge.to !== id) }));
    setStageId(null);
  };
  const addStage = (kind: StageKind) => {
    const id = `${kind}-${Date.now().toString(36)}`;
    const right = Math.max(...flow.stages.map((stage) => stage.x));
    const stage: Stage = {
      id,
      kind,
      name: kind === "agent" ? "New stage" : kind === "check" ? "New check" : kind === "review" ? "New review" : "New person",
      summary: kind === "agent" ? "Describe what it does" : kind === "check" ? "A command's output" : kind === "review" ? "Independent review" : "Waits for a person",
      instructions: "",
      gates: DEFAULT_GATES[kind],
      ...(kind === "check" ? { command: "npm test" } : {}),
      ...(kind === "person" ? { owner: "VP" } : {}),
      ...(kind === "review" ? { independence: "session" as Independence, reviewers: [{ id: "code", name: "Code", when: "always" }] } : {}),
      x: Math.min(right, 900) + 40,
      y: 300,
    };
    setFlow((current) => ({ ...current, stages: [...current.stages, stage] }));
    setStageId(id);
    setEdgeId(null);
    setPane("inspect");
  };
  const connect = (from: string, to: string) => {
    const id = `edge-${Date.now().toString(36)}`;
    setFlow((current) => ({ ...current, edges: [...current.edges, { id, from, to, outcome: "pass" }] }));
    setEdgeId(id);
    setStageId(null);
    setPane("inspect");
  };

  const stage = flow.stages.find((entry) => entry.id === stageId) ?? null;
  const edge = flow.edges.find((entry) => entry.id === edgeId) ?? null;

  return (
    <div className="flex min-h-0 flex-1 gap-3 max-lg:flex-col">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 max-lg:flex-none">
        <div className="flex flex-wrap items-center gap-1.5" data-flow-palette>
          <span className="mr-0.5 text-label text-muted-foreground">Add</span>
          {(["agent", "review", "check", "person"] as const).map((kind) => {
            const Icon = KIND_ICON[kind];
            return (
              <button key={kind} type="button" className={BTN} onClick={() => addStage(kind)}>
                <Icon aria-hidden className="size-3.5 text-muted-foreground" />
                {KIND_WORDS[kind]}
              </button>
            );
          })}
          <span className="ml-auto flex items-center gap-2 text-caption text-text-tertiary">
            {dirty ? "Edited · prototype, not saved" : "Prototype · edits stay in this tab"}
            {dirty ? (
              <button type="button" className={BTN} onClick={() => setFlow(initial)}>
                <RotateCcw aria-hidden className="size-3.5" /> Reset
              </button>
            ) : null}
          </span>
        </div>
        <FlowCanvas
          flow={flow}
          mode="edit"
          tickets={[]}
          selectedStage={stageId}
          selectedTicket={null}
          selectedEdge={edgeId}
          onSelectStage={(id) => {
            setStageId(id);
            if (id) setEdgeId(null);
            if (id) setPane("inspect");
          }}
          onSelectTicket={() => {}}
          onSelectEdge={(id) => {
            setEdgeId(id);
            if (id) setStageId(null);
            if (id) setPane("inspect");
          }}
          onMoveStage={(id, x, y) => updateStage(id, { x, y })}
          onConnect={connect}
          className="lg:min-h-[420px] lg:flex-1 max-lg:h-[380px] max-md:h-[320px]"
        />
        <p className="text-caption text-muted-foreground">Drag a stage to move it. Drag from a stage's right edge to another stage to add an outcome. Click empty canvas for the flow's settings.</p>
      </div>

      <aside className="flex min-h-0 w-[380px] shrink-0 flex-col rounded-lg border bg-card max-lg:w-full" aria-label="Flow inspector" data-flow-inspector>
        <div className="flex shrink-0 gap-1 border-b px-2 pt-1.5" role="tablist" aria-label="Inspector">
          {(
            [
              ["inspect", stage ? "Stage" : edge ? "Outcome" : "Flow settings"],
              ["definition", "Definition"],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={pane === id} onClick={() => setPane(id)} className={cn("focus-ring-inset -mb-px h-8 min-h-0 border-b-2 border-transparent px-2 text-label font-medium text-muted-foreground", pane === id && "border-foreground text-foreground")}>
              {label}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {pane === "definition" ? (
            <Definition flow={flow} />
          ) : stage ? (
            <StageInspector key={stage.id} stage={stage} flow={flow} onChange={(patch) => updateStage(stage.id, patch)} onEdge={updateEdge} onRemoveEdge={removeEdge} onAddEdge={(to) => connect(stage.id, to)} onRemove={() => removeStage(stage.id)} />
          ) : edge ? (
            <EdgeInspector edge={edge} flow={flow} onChange={(patch) => updateEdge(edge.id, patch)} onRemove={() => removeEdge(edge.id)} />
          ) : (
            <FlowSettings flow={flow} onChange={(patch) => setFlow((current) => ({ ...current, ...patch }))} />
          )}
        </div>
      </aside>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-label font-medium">{label}</span>
      {children}
      {hint ? <span className="text-caption text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5 border-t pt-3 first:border-t-0 first:pt-0">
      <h4 className="text-caption font-medium tracking-wide text-text-tertiary uppercase">{title}</h4>
      {children}
    </section>
  );
}

function StageInspector({ stage, flow, onChange, onEdge, onRemoveEdge, onAddEdge, onRemove }: { stage: Stage; flow: Flow; onChange: (patch: Partial<Stage>) => void; onEdge: (id: string, patch: Partial<FlowEdge>) => void; onRemoveEdge: (id: string) => void; onAddEdge: (to: string) => void; onRemove: () => void }) {
  const Icon = KIND_ICON[stage.kind];
  const out = flow.edges.filter((edge) => edge.from === stage.id);
  const others = flow.stages.filter((entry) => entry.id !== stage.id && entry.kind !== "start");
  const fixed = stage.kind === "start";
  const toggleGate = (gate: GateKind, on: boolean) => onChange({ gates: on ? [...stage.gates, gate] : stage.gates.filter((entry) => entry !== gate) });
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <span className="staple-flow-kind grid size-7 place-items-center rounded-md" data-kind={stage.kind}>
          <Icon aria-hidden className="size-4" />
        </span>
        <span className="text-label text-muted-foreground">{KIND_WORDS[stage.kind]}</span>
        {fixed ? null : (
          <button type="button" className={cn(BTN, "ml-auto text-destructive")} onClick={onRemove}>
            <Trash2 aria-hidden className="size-3.5" /> Remove
          </button>
        )}
      </div>
      {fixed ? <p className="text-label">A flow starts when an agent claims a ticket it applies to. Nothing else starts it: Staple never launches a session.</p> : null}

      {fixed ? null : (
        <Section title="Stage">
          <Field label="Name">
            <Input className={FIELD} value={stage.name} onChange={(event) => onChange({ name: event.target.value })} />
          </Field>
          <Field label="What it does">
            <Input className={FIELD} value={stage.summary} onChange={(event) => onChange({ summary: event.target.value })} />
          </Field>
        </Section>
      )}

      {stage.kind === "agent" || stage.kind === "review" || stage.kind === "check" ? (
        <Section title="Instructions">
          <Field label="What the agent is told" hint="Handed to whichever agent holds the ticket at this stage, after the ticket's own instruction documents.">
            <Textarea className={AREA} value={stage.instructions ?? ""} onChange={(event) => onChange({ instructions: event.target.value })} />
          </Field>
          {stage.kind === "check" ? (
            <Field label="Command" hint="The agent runs it in the ticket's worktree and records the exit code and counts.">
              <Input className={cn(FIELD, "font-mono md:text-label")} value={stage.command ?? ""} onChange={(event) => onChange({ command: event.target.value })} />
            </Field>
          ) : null}
        </Section>
      ) : null}

      {stage.kind === "person" ? (
        <Section title="Person">
          <Field label="Who" hint="The ticket waits in their Inbox. Only a person approves, sends back or allows another round.">
            <Input className={FIELD} value={stage.owner ?? ""} onChange={(event) => onChange({ owner: event.target.value })} />
          </Field>
        </Section>
      ) : null}

      {stage.reviewers ? (
        <Section title="Reviews">
          <Field label="Independent of the build" hint="Staple refuses a review recorded by the build's session (or provider).">
            <select className={SELECT} value={stage.independence ?? "session"} onChange={(event) => onChange({ independence: event.target.value as Independence })}>
              <option value="session">A new session (default)</option>
              <option value="provider">A different provider</option>
            </select>
          </Field>
          {stage.reviewers.map((reviewer, index) => (
            <div key={reviewer.id} className="grid grid-cols-[1fr_1fr_1fr] gap-1.5">
              <Input className={FIELD} aria-label="Review" value={reviewer.name} onChange={(event) => onChange({ reviewers: stage.reviewers!.map((entry, i) => (i === index ? { ...entry, name: event.target.value } : entry)) })} />
              <select className={SELECT} aria-label="Required when" value={reviewer.when} onChange={(event) => onChange({ reviewers: stage.reviewers!.map((entry, i) => (i === index ? { ...entry, when: event.target.value } : entry)) })}>
                <option value="always">always</option>
                <option value="surface: ui">surface: ui</option>
                <option value="risk ≥ high">risk ≥ high</option>
                <option value="label: security">label: security</option>
              </select>
              <select
                className={SELECT}
                aria-label="Suggested provider"
                value={reviewer.suggest?.provider ?? ""}
                onChange={(event) => onChange({ reviewers: stage.reviewers!.map((entry, i) => (i === index ? { ...entry, suggest: event.target.value ? { provider: event.target.value as Provider, model: entry.suggest?.model ?? "default" } : undefined } : entry)) })}
              >
                <option value="">Any agent</option>
                <option value="claude">Claude</option>
                <option value="codex">Codex</option>
                <option value="custom">Custom</option>
              </select>
            </div>
          ))}
          <button type="button" className={cn(BTN, "w-fit")} onClick={() => onChange({ reviewers: [...(stage.reviewers ?? []), { id: `r${Date.now().toString(36)}`, name: "Docs", when: "always" }] })}>
            <Plus aria-hidden className="size-3.5" /> Add review
          </button>
        </Section>
      ) : null}

      {fixed || stage.kind === "end" ? null : (
        <Section title="Gate to leave">
          <p className="text-caption text-muted-foreground">Staple checks these before the ticket may leave the stage. Recording an outcome without them is refused, and the refusal says what is missing.</p>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0" data-flow-gates>
            {GATES.map((gate) => (
              <li key={gate}>
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-0.5 size-4 min-h-0 shrink-0" checked={stage.gates.includes(gate)} onChange={(event) => toggleGate(gate, event.target.checked)} />
                  <span>
                    <span className="block text-label">{GATE_WORDS[gate].label}</span>
                    <span className="block text-caption text-muted-foreground">{GATE_WORDS[gate].hint}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {stage.kind === "agent" || stage.kind === "check" ? (
        <Section title="Suggested agent">
          <p className="text-caption text-muted-foreground">Optional. A hint in the agent's brief; the calling agent decides who does the work.</p>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Provider">
              <select className={SELECT} value={stage.suggest?.provider ?? ""} onChange={(event) => onChange({ suggest: event.target.value ? { provider: event.target.value as Provider, model: stage.suggest?.model ?? "" } : undefined })}>
                <option value="">Agent decides</option>
                <option value="claude">Claude Code</option>
                <option value="codex">Codex</option>
                <option value="custom">Custom</option>
              </select>
            </Field>
            <Field label="Model">
              <Input className={FIELD} disabled={!stage.suggest} value={stage.suggest?.model ?? ""} onChange={(event) => stage.suggest && onChange({ suggest: { ...stage.suggest, model: event.target.value } })} />
            </Field>
          </div>
        </Section>
      ) : null}

      {stage.kind === "end" ? null : (
        <Section title="Outcomes">
          {out.length === 0 ? <p className="text-caption text-muted-foreground">No outcome leaves this stage yet. A ticket here would stop.</p> : null}
          {out.map((edge) => (
            <div key={edge.id} className="grid grid-cols-[1fr_auto_1fr_auto] items-center gap-1.5">
              <select className={SELECT} aria-label="Outcome" value={edge.outcome} onChange={(event) => onEdge(edge.id, { outcome: event.target.value as Outcome })}>
                {OUTCOMES.map((outcome) => (
                  <option key={outcome} value={outcome}>
                    {OUTCOME_OPTION[outcome]}
                  </option>
                ))}
              </select>
              <span className="text-caption text-muted-foreground">→</span>
              <select className={SELECT} aria-label="Goes to" value={edge.to} onChange={(event) => onEdge(edge.id, { to: event.target.value })}>
                {others.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </select>
              <button type="button" aria-label="Remove outcome" className="focus-ring relative grid size-7 min-h-0 place-items-center rounded-md text-muted-foreground hover:bg-surface-hover" onClick={() => onRemoveEdge(edge.id)}>
                <Trash2 aria-hidden className="size-3.5" />
              </button>
            </div>
          ))}
          {others.length > 0 ? (
            <button type="button" className={cn(BTN, "w-fit")} onClick={() => onAddEdge(others[0]!.id)}>
              <Plus aria-hidden className="size-3.5" /> Add outcome
            </button>
          ) : null}
        </Section>
      )}
    </div>
  );
}

function EdgeInspector({ edge, flow, onChange, onRemove }: { edge: FlowEdge; flow: Flow; onChange: (patch: Partial<FlowEdge>) => void; onRemove: () => void }) {
  const names = new Map(flow.stages.map((stage) => [stage.id, stage.name]));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 text-body">
        <span className="font-medium">{names.get(edge.from)}</span>
        <span className="text-muted-foreground">→</span>
        <span className="font-medium">{names.get(edge.to)}</span>
        <button type="button" className={cn(BTN, "ml-auto text-destructive")} onClick={onRemove}>
          <Trash2 aria-hidden className="size-3.5" /> Remove
        </button>
      </div>
      <Field label="When the agent records">
        <select className={SELECT} value={edge.outcome} onChange={(event) => onChange({ outcome: event.target.value as Outcome })}>
          {OUTCOMES.map((outcome) => (
            <option key={outcome} value={outcome}>
              {OUTCOME_OPTION[outcome]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Label on the diagram" hint="Leave empty to show the outcome's own word.">
        <Input className={FIELD} value={edge.label ?? ""} onChange={(event) => onChange({ label: event.target.value || undefined })} />
      </Field>
      {edge.outcome === "changes" || edge.outcome === "fail" ? <p className="rounded-md bg-surface-sunken p-2 text-caption text-muted-foreground">Going back counts a round. Past the flow's round cap ({flow.roundCap}) the ticket takes its escalate outcome instead, or waits on a person.</p> : null}
    </div>
  );
}

function FlowSettings({ flow, onChange }: { flow: Flow; onChange: (patch: Partial<Flow>) => void }) {
  return (
    <div className="flex flex-col gap-3">
      {flow.builtIn ? <p className="rounded-md bg-surface-sunken p-2 text-caption text-muted-foreground">This is the built-in default: today's protocol. Every ticket follows it unless a nearer flow applies. Changing it changes what every such ticket is held to.</p> : null}
      <Section title="Flow">
        <Field label="Name">
          <Input className={FIELD} value={flow.name} onChange={(event) => onChange({ name: event.target.value })} />
        </Field>
        <Field label="Applies to" hint="Nearest wins, like instruction documents: the ticket's own, its epic's, its milestone's, its kind's, then the workspace default.">
          <select className={SELECT} value={flow.scope.kind} onChange={(event) => onChange({ scope: { ...flow.scope, kind: event.target.value as Flow["scope"]["kind"] } })}>
            <option value="workspace">Workspace default</option>
            <option value="kind">A ticket kind</option>
            <option value="epic">An epic and everything under it</option>
            <option value="milestone">A milestone's members</option>
          </select>
        </Field>
        <p className="text-caption text-muted-foreground">It starts when an agent claims a ticket it applies to. How many run at once and who does each stage are the calling agent's choice.</p>
      </Section>
      <Section title="Rounds">
        <Field label="Round cap" hint="Each time work goes back counts a round. At the cap the ticket escalates to a person.">
          <Input type="number" min={1} max={9} className={cn(FIELD, "w-24")} value={flow.roundCap} onChange={(event) => onChange({ roundCap: Number(event.target.value) || 1 })} />
        </Field>
      </Section>
      <Section title="Merging">
        {(
          [
            ["person", "A person merges", "The ticket ends at a person stage with its pull request ready."],
            ["agent", "The agent may merge", "Only once every gate in the flow has passed. Staple itself never merges."],
          ] as const
        ).map(([value, label, hint]) => (
          <label key={value} className={cn("flex gap-2 rounded-md border p-2", flow.merge === value && "border-ring")}>
            <input type="radio" name="merge" className="mt-0.5 size-4 min-h-0" checked={flow.merge === value} onChange={() => onChange({ merge: value })} />
            <span>
              <span className="block text-body font-medium">{label}</span>
              <span className="block text-caption text-muted-foreground">{hint}</span>
            </span>
          </label>
        ))}
      </Section>
    </div>
  );
}

function Definition({ flow }: { flow: Flow }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-caption text-muted-foreground">What would be stored, as a document on {flow.scope.kind === "workspace" ? "the workspace" : `its ${flow.scope.kind}`}: synced and versioned like any ticket document. Edits on the diagram and in the inspector rewrite it.</p>
      <pre className="overflow-x-auto rounded-md bg-surface-sunken p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap" data-flow-definition>
        {flowToYaml(flow)}
      </pre>
    </div>
  );
}
