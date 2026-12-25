/**
 * What is selected on the canvas, as settings: a stage with its gates and its ways out, or one of those
 * ways. What a kind of block asks is the registry's. This is only the order they are read in.
 */
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Info, Lock, Trash2 } from "lucide-react";
import { useId, useRef } from "react";
import { inspectBlock, paletteEntries } from "../../../../../../core/flows/editor-model";
import type { Outcome, OutcomeBlock, Stage, StageBlock } from "../../../../../../core/flows/model";
import { flowBlock } from "../../../../../../core/flows/registry";
import { outcomeName, stageRole } from "../../../../../../core/flows/validate";
import { outcomeLabel } from "@/components/flows/flow-layout";
import { OutcomeTag } from "@/components/flows/FlowTrail";
import { iconOf, pathWords } from "@/components/flows/flow-words";
import { TAP } from "@/components/flows/ticket-words";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { AddMenu, BlockForm, FIELD, Group, HELP, Kept, Problem } from "./BlockForm";
import {
  addOutcome, canRemove, keptGates, movePath, moveStage, pathsOf, problemsAt, removeOutcome, removeStage, renameStage, setGate, setGateField, setOutcomeField, setOutcomeKind, setStageField, setTarget,
} from "./flow-edits";
import type { FlowEditor } from "./use-flow-editor";

export function Inspector({ editor }: { editor: FlowEditor }) {
  const { flow, selection } = editor;
  const stage = flow.stages.find(({ id }) => id === selection?.stage);
  if (!stage) return <p className="m-0 p-4 text-body text-text-tertiary">Choose a stage or one of the ways between them to change it. Nothing here reaches an agent until you publish.</p>;
  const outcome = selection!.outcome === null ? undefined : stage.outcomes[selection!.outcome];
  return outcome ? <OutcomeForm key={`${stage.id}:${selection!.outcome}`} editor={editor} stage={stage} outcome={outcome} index={selection!.outcome!} /> : <StageForm key={stage.id} editor={editor} stage={stage} />;
}

const BODY = "flex flex-col gap-5 p-4";

function StageForm({ editor, stage }: { editor: FlowEditor; stage: StageBlock }) {
  const { flow, context, problems, clashes, version, edit, select } = editor;
  const id = useId();
  const at = problemsAt(problems, stage.id, null);
  const Icon = iconOf(stage);
  const { label, fields, raw } = inspectBlock("stage", stage, context);
  const named = at("name");
  const order = stageRole(stage) === undefined;
  return (
    <div className={BODY} data-stage-form={stage.id}>
      <header className="flex items-center gap-2.5">
        <span className="staple-flow-kind"><Icon aria-hidden /></span>
        <span className="min-w-0 flex-1 truncate text-body text-text-tertiary">{raw === undefined ? `${label} stage` : label}</span>
        {order && !stage.unknown ? (
          <>
            <Step icon="back" label="Count this stage earlier" disabled={moveStage(flow, stage.id, -1) === flow} onClick={() => edit(moveStage(flow, stage.id, -1))} />
            <Step icon="on" label="Count this stage later" disabled={moveStage(flow, stage.id, 1) === flow} onClick={() => edit(moveStage(flow, stage.id, 1))} />
          </>
        ) : null}
        {canRemove(stage) ? <Button type="button" variant="ghost" size="sm" className={cn(TAP, "-mr-2 shrink-0")} onClick={() => { edit(removeStage(flow, stage.id)); select(null); }}><Trash2 aria-hidden />Remove stage</Button> : null}
      </header>
      {[at("kind"), at("id"), at("position"), at("")].filter(Boolean).map((message) => <Problem key={message}>{message}</Problem>)}
      {clashes.filter((clash) => clash.stage === stage.id).map(({ message }) => <p key={message} data-clash="" className="m-0 text-label wrap-anywhere text-[var(--plain-tight-fg)]">v{version} changed this stage too. {message}</p>)}
      {raw === undefined ? null : <Kept label={stage.name} raw={raw} />}
      {stage.unknown ? null : (
        <>
          <div className="flex flex-col gap-1.5" data-field="name">
            <label htmlFor={id} className="text-body font-medium">Name</label>
            <Input id={id} value={stage.name} aria-invalid={named ? true : undefined} aria-describedby={named ? `${id}-problem` : undefined} onChange={(event) => edit(renameStage(flow, stage.id, event.target.value), `${stage.id}.name`)} className={FIELD} />
            <Problem id={`${id}-problem`}>{named}</Problem>
          </div>
          <BlockForm fields={fields} at={at} set={(key, value) => edit(setStageField(flow, stage.id, key, value), `${stage.id}.${key}`)} />
          <Gates editor={editor} stage={stage} />
          <WaysOut editor={editor} stage={stage} />
        </>
      )}
    </div>
  );
}

const STEP_ICONS = { back: ArrowLeft, on: ArrowRight, up: ArrowUp, down: ArrowDown };
function Step({ icon, label, disabled, onClick }: { icon: keyof typeof STEP_ICONS; label: string; disabled: boolean; onClick: () => void }) {
  const Icon = STEP_ICONS[icon];
  return <Button type="button" variant="ghost" size="icon-xs" aria-label={label} title={label} disabled={disabled} onClick={onClick} className={cn(TAP, "shrink-0 text-text-tertiary hover:text-foreground")}><Icon aria-hidden /></Button>;
}

/** The gates to leave a stage. The ones the workspace keeps are held shut; one taken off stays in sight until another stage is opened. */
function Gates({ editor: { flow, problems, context, edit }, stage }: { editor: FlowEditor; stage: Stage }) {
  const entries = paletteEntries("gate", stage.kind);
  const seen = useRef(new Set(stage.gates.map(({ kind }) => kind)));
  if (!entries.length && !stage.gates.length) return null;
  for (const { kind } of stage.gates) seen.current.add(kind);
  const kept = keptGates(stage.kind, context.floor);
  for (const { id } of entries) if (kept.has(id)) seen.current.add(id);
  const at = problemsAt(problems, stage.id, null);
  const shown = entries.filter(({ id }) => seen.current.has(id));
  const others = stage.gates.flatMap((gate, index) => (gate.unknown || !entries.some(({ id }) => id === gate.kind) ? [{ gate, index }] : []));
  return (
    <Group title="Gates to leave" help="Checked when an outcome is recorded. A refusal names each missing gate." problem={at("gates")} path="gates">
      <ul role="list" className="m-0 flex flex-col divide-y rounded-lg border p-0">
        {shown.map(({ id, label, description }) => {
          const index = stage.gates.findIndex((gate) => gate.kind === id);
          const on = index >= 0;
          // One that is asked for and is not there can be put back, and then stays.
          const locked = kept.has(id) && on;
          const gate = stage.gates[index];
          const fields = gate && !gate.unknown ? inspectBlock("gate", gate, context).fields : [];
          return (
            <li key={id} data-gate-row={id} className="flex flex-col gap-2 px-3 py-2.5">
              <label className={cn("flex items-start gap-2.5 text-body", locked ? "cursor-default" : "cursor-pointer")}>
                <input type="checkbox" checked={on} disabled={locked} onChange={() => edit(setGate(flow, stage.id, id, !on))} className="mt-0.5 size-4 shrink-0 accent-foreground" />
                <span className="min-w-0 flex-1">{label}<span className="block text-label text-text-tertiary">{description}</span>{locked ? <span className="mt-0.5 flex items-center gap-1 text-label text-text-tertiary"><Lock aria-hidden className="size-3 shrink-0" />Kept by workspace settings</span> : null}</span>
              </label>
              {on ? <Problem>{at(`gates.${index}`)}</Problem> : null}
              {fields.length ? <BlockForm fields={fields} at={at} path={`gates.${index}.`} set={(key, value) => edit(setGateField(flow, stage.id, index, key, value), `${stage.id}.gates.${index}.${key}`)} /> : null}
            </li>
          );
        })}
        {others.map(({ gate, index }) => (
          <li key={`${gate.kind}:${index}`} className="flex flex-col gap-2 px-3 py-2.5">
            {gate.unknown ? <Kept label={gate.label} raw={gate.raw} /> : <span className="flex items-center justify-between gap-2 text-body">{flowBlock("gate", gate.kind)?.label ?? gate.kind}<Button type="button" variant="outline" size="xs" className={TAP} onClick={() => edit(setGate(flow, stage.id, gate.kind, false))}>Remove</Button></span>}
            <Problem>{at(`gates.${index}`)}</Problem>
          </li>
        ))}
      </ul>
      <AddMenu label="Add gate" entries={entries.filter(({ id }) => !seen.current.has(id))} onAdd={({ id }) => edit(setGate(flow, stage.id, id, true))} />
    </Group>
  );
}

/** Where a stage leads. A way is given its target here, so a flow can be connected without a pointer. */
function WaysOut({ editor, stage }: { editor: FlowEditor; stage: Stage }) {
  const { flow, problems, edit, select } = editor;
  const entries = paletteEntries("outcome", stage.kind);
  if (!entries.length && !stage.outcomes.length) return null;
  return (
    <Group title="Outcomes" path="outcomes">
      <ul role="list" className="m-0 flex flex-col divide-y rounded-lg border p-0 empty:hidden">
        {stage.outcomes.map((outcome, index) => {
          const at = problemsAt(problems, stage.id, index);
          const words = pathWords(stage, index);
          // What is wrong with its target is said by the target; the rest is one press away.
          const others = problems.filter((problem) => problem.stage === stage.id && problem.outcome === index && problem.field !== "to");
          return (
            <li key={index} data-outcome-row={index} className="flex flex-col gap-1.5 px-3 py-2">
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => select({ stage: stage.id, outcome: index })} title="Change this outcome" aria-label={`Change ${outcomeLabel(outcome)}${words ? `, ${words}` : ""}`} className={cn(TAP, "focus-ring max-w-[45%] min-w-0 shrink-0 rounded-[5px] hover:bg-surface-hover [&_.staple-outcome]:max-w-full")}><OutcomeTag><span className="truncate">{outcomeLabel(outcome)}</span></OutcomeTag></button>
                <ArrowRight aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
                <Target editor={editor} stage={stage} outcome={outcome} index={index} label={`${outcomeLabel(outcome)} goes to`} problem={at("to")} compact />
              </div>
              {words ? <span className="text-label text-text-tertiary">{words === "otherwise" ? "otherwise" : `when ${words}`}</span> : null}
              <Problem>{at("to")}</Problem>
              {others.length ? <button type="button" className="self-start text-left" onClick={() => select({ stage: stage.id, outcome: index })}><Problem>{others[0]!.message}</Problem></button> : null}
            </li>
          );
        })}
      </ul>
      <AddMenu
        label="Add outcome" entries={entries}
        onAdd={(entry) => {
          const added = addOutcome(flow, stage.id, entry, null);
          edit(added.flow);
          select({ stage: stage.id, outcome: added.index });
        }}
      />
    </Group>
  );
}

function Target({ editor: { flow, edit }, stage, outcome, index, label, problem, id, describedBy, compact = false }: { editor: FlowEditor; stage: StageBlock; outcome: OutcomeBlock; index: number; label?: string; problem?: string; id?: string; describedBy?: string; compact?: boolean }) {
  const stages = flow.stages.filter((each) => stageRole(each) !== "entry");
  const known = stages.some((each) => each.id === outcome.to);
  return (
    <Select value={known ? outcome.to! : ""} disabled={outcome.unknown} onValueChange={(to) => edit(setTarget(flow, stage.id, index, to))}>
      <SelectTrigger id={id} aria-label={label} aria-invalid={problem ? true : undefined} aria-describedby={describedBy} data-goes-to={index} className={cn(FIELD, "min-w-0", compact ? "h-8! min-h-0 flex-1" : "w-full")}><SelectValue placeholder="Choose a stage" /></SelectTrigger>
      <SelectContent>{stages.map((each) => <SelectItem key={each.id} value={each.id}>{each.name}{each.id === stage.id ? " (this stage)" : ""}</SelectItem>)}</SelectContent>
    </Select>
  );
}

function OutcomeForm({ editor, stage, outcome, index }: { editor: FlowEditor; stage: StageBlock; outcome: OutcomeBlock; index: number }) {
  const { flow, context, problems, edit, select } = editor;
  const id = useId();
  const at = problemsAt(problems, stage.id, index);
  const { fields, raw, label } = inspectBlock("outcome", outcome, context);
  const target = flow.stages.find((each) => each.id === outcome.to);
  const kinds = paletteEntries("outcome", stage.kind);
  const wrong = at("to");
  return (
    <div className={BODY} data-outcome-form={index}>
      <header className="flex flex-col gap-2">
        <button type="button" onClick={() => select({ stage: stage.id, outcome: null })} className={cn(TAP, "focus-ring -ml-0.5 inline-flex items-center gap-1 self-start rounded-sm text-label text-text-tertiary hover:text-foreground")}><ArrowLeft aria-hidden className="size-3.5" />{stage.name}</button>
        <div className="flex items-center gap-2 text-body font-medium">
          <OutcomeTag>{outcomeLabel(outcome)}</OutcomeTag>
          <span className="min-w-0 flex-1 truncate">{stage.name} → {target?.name ?? "nowhere yet"}</span>
          {outcome.unknown ? null : <Button type="button" variant="ghost" size="sm" className={cn(TAP, "-mr-2 shrink-0")} onClick={() => { edit(removeOutcome(flow, stage.id, index)); select({ stage: stage.id, outcome: null }); }}><Trash2 aria-hidden />Remove</Button>}
        </div>
      </header>
      {raw === undefined ? null : <Kept label={label} raw={raw} />}
      <div className="flex flex-col gap-1.5" data-field="kind">
        <label htmlFor={`${id}-kind`} className="text-body font-medium">Type</label>
        <Select value={kinds.some((kind) => kind.id === outcome.kind) ? outcome.kind : ""} disabled={outcome.unknown} onValueChange={(kind) => edit(setOutcomeKind(flow, stage.id, index, kind))}>
          <SelectTrigger id={`${id}-kind`} aria-invalid={at("kind") ? true : undefined} aria-describedby={`${id}-kind-help`} className={cn(FIELD, "w-full")}><SelectValue placeholder={label} /></SelectTrigger>
          <SelectContent>{kinds.map((kind) => <SelectItem key={kind.id} value={kind.id}>{kind.label}</SelectItem>)}</SelectContent>
        </Select>
        <p id={`${id}-kind-help`} className={HELP}>{flowBlock("outcome", outcome.kind)?.description}</p>
        <Problem>{at("kind")}</Problem>
      </div>
      <div className="flex flex-col gap-1.5" data-field="to">
        <label htmlFor={`${id}-to`} className="text-body font-medium">Goes to</label>
        <Target editor={editor} stage={stage} outcome={outcome} index={index} id={`${id}-to`} problem={wrong} describedBy={wrong ? `${id}-to-problem` : undefined} />
        <Problem id={`${id}-to-problem`}>{wrong}</Problem>
      </div>
      <Paths editor={editor} stage={stage} index={index} />
      {outcome.unknown ? null : <BlockForm fields={fields} at={at} set={(key, value) => edit(setOutcomeField(flow, stage.id, index, key, value), `${stage.id}.${index}.${key}`)} />}
    </div>
  );
}

/** The paths one outcome can take, in the order they are tried. */
function Paths({ editor: { flow, edit, select }, stage, index }: { editor: FlowEditor; stage: StageBlock; index: number }) {
  const paths = pathsOf(stage, index);
  if (paths.length < 2) return null;
  const name = outcomeName(stage.outcomes[index]!).replaceAll("_", " ");
  const to = (outcome: OutcomeBlock | Outcome) => flow.stages.find(({ id }) => id === outcome.to)?.name ?? "Nowhere yet";
  const move = (at: number, by: -1 | 1) => {
    const moved = movePath(flow, stage.id, at, by);
    edit(moved.flow);
    select({ stage: stage.id, outcome: moved.index });
  };
  const all = paths.every((at) => pathWords(stage, at) !== "");
  return (
    <Group title={`Paths for ${name} from ${stage.name}`} help="Tried in order. Staple takes the first whose conditions hold and names it in its answer.">
      <ol className="m-0 flex list-none flex-col divide-y rounded-lg border p-0">
        {paths.map((at, order) => (
          <li key={at} data-path={at} aria-current={at === index ? "true" : undefined} className={cn("flex items-center gap-2 px-3 py-1.5 text-body", at === index && "bg-surface-selected")}>
            <span className="w-3 shrink-0 text-text-tertiary tabular-nums">{order + 1}</span>
            <button type="button" className={cn(TAP, "focus-ring min-w-0 flex-1 truncate rounded-sm text-left")} onClick={() => select({ stage: stage.id, outcome: at })}>{to(stage.outcomes[at]!)}</button>
            <span className="max-w-[45%] truncate text-label text-text-tertiary" title={pathWords(stage, at)}>{pathWords(stage, at) || "always"}</span>
            <Step icon="up" label={`Try the path to ${to(stage.outcomes[at]!)} earlier`} disabled={order === 0} onClick={() => move(at, -1)} />
            <Step icon="down" label={`Try the path to ${to(stage.outcomes[at]!)} later`} disabled={order === paths.length - 1} onClick={() => move(at, 1)} />
          </li>
        ))}
      </ol>
      {all ? null : <p className={cn(HELP, "flex gap-1.5")}><Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />Give every path but the last a condition, or none after it is ever taken.</p>}
    </Group>
  );
}
