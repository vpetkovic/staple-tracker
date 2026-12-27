/**
 * What the editor does to a flow, one act at a time: each takes the flow and gives another. Pure, and
 * the blocks and their settings are the registry's, so a kind registered later is added, connected and
 * set here without a change. A block this Staple does not know is never written, only moved with its flow.
 */
import { defaultFields, fieldValue, undescribed } from "../../../../../../core/flows/fields";
import { newStage, type PaletteEntry } from "../../../../../../core/flows/editor-model";
import type { Block, Fields, FieldValue, Flow, GateBlock, ListItem, Outcome, OutcomeBlock, Position, Stage, StageBlock } from "../../../../../../core/flows/model";
import { allowedOn, blockFields, flowBlock, mandatoryGates, REVIEWER_INDEPENDENCE } from "../../../../../../core/flows/registry";
import { floorOf, outcomeName, stageRole, type FlowProblem, type GateFloor } from "../../../../../../core/flows/validate";
import { settledStages, STAGE_WIDTH } from "@/components/flows/flow-layout";

/** From one stage's left side to the next's. */
const STEP = STAGE_WIDTH + 44;

/** What is selected: a stage, or one of its outcomes by its place in the stage. */
export interface Selection {
  readonly stage: string;
  readonly outcome: number | null;
}

/** A list with some of its entries taken out at `index`, and others put there. */
export const spliced = <T,>(list: readonly T[], index: number, out: number, ...put: readonly T[]): T[] => [...list.slice(0, index), ...put, ...list.slice(index + out)];
export const replaced = <T,>(list: readonly T[], index: number, entry: T): T[] => spliced(list, index, 1, entry);

const changed = (flow: Flow, id: string, change: (stage: Stage) => Stage): Flow =>
  ({ ...flow, stages: flow.stages.map((stage) => (stage.id === id && !stage.unknown ? change(stage) : stage)) });

const outcomes = (flow: Flow, id: string, change: (outcomes: readonly OutcomeBlock[]) => readonly OutcomeBlock[]): Flow =>
  changed(flow, id, (stage) => ({ ...stage, outcomes: change(stage.outcomes) }));

// ------------------------------------------------------------------------ stages

/** The gates a stage of this kind cannot be without here: the registry's and the workspace's. */
export const keptGates = (stageKind: string, floor: GateFloor): ReadonlySet<string> => new Set([...mandatoryGates(stageKind).map(({ id }) => id), ...floorOf(floor, stageKind)]);

const gateOf = (kind: string): GateBlock => ({ kind, fields: defaultFields(flowBlock("gate", kind)!.fields) });

/** A stage whose reviewers have to be somebody else is held to it by the gate that judges that. */
const judgesReviewers = (block: Block): boolean =>
  Object.values(block.fields).some((value) => Array.isArray(value) && (value as readonly ListItem[]).some((item) => typeof item === "object" && Object.hasOwn(item.fields ?? {}, REVIEWER_INDEPENDENCE.key) && fieldValue(REVIEWER_INDEPENDENCE, item.fields) !== "none"));

function called(flow: Flow, label: string, taken: ReadonlySet<string>): { id: string; name: string } {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 40) || "stage";
  for (let n = 1; ; n++) {
    const [id, name] = n === 1 ? [slug, label] : [`${slug}-${n}`, `${label} ${n}`];
    if (!taken.has(id) && !flow.stages.some((stage) => stage.id === id || stage.name === name)) return { id, name };
  }
}

/**
 * A stage from the palette: where it was let go, or after `after`, whose followers make room. `taken` are
 * the ids any version of the flow ever used. A new stage never gets one of them: a ticket still at the old
 * stage, on however old a version, would be moved to the new one as if it were the same.
 */
export function addStage(flow: Flow, entry: PaletteEntry, { at, after, floor = {}, taken = new Set() }: { at?: Position; after?: string | null; floor?: GateFloor; taken?: ReadonlySet<string> }): { flow: Flow; id: string } {
  const { id, name } = called(flow, entry.label, taken);
  const asked = [...keptGates(entry.block.kind, floor), ...(judgesReviewers(entry.block) ? ["independent-review"] : [])].filter((gate) => flowBlock("gate", gate) && allowedOn("gate", gate, entry.block.kind));
  const placed = flow.stages.some((stage) => stage.position) || at !== undefined;
  const from = settledStages(flow);
  const ends = flow.stages.findIndex((stage) => stageRole(stage) === "exit");
  const previous = flow.stages.findIndex((stage) => stage.id === after);
  // Among the stages in the order they are drawn: before the ends, and after the one it follows.
  const last = ends < 0 ? flow.stages.length : ends;
  const x = (stage: StageBlock) => stage.position?.x ?? 0;
  const index = at ? Math.max(1, from.stages.slice(0, last).filter((stage) => x(stage) < at.x).length) : previous >= 0 && previous < last ? previous + 1 : last;

  const beside = from.stages[index - 1];
  const spot = at ?? { x: (beside ? x(beside) : 0) + STEP, y: beside?.position?.y ?? 0 };
  const made = newStage(entry, id, { x: Math.round(spot.x), y: Math.round(spot.y) });
  const stage: Stage = { ...made, name, gates: [...made.gates, ...[...new Set(asked)].filter((gate) => !made.gates.some(({ kind }) => kind === gate)).map(gateOf)] };
  if (!placed) {
    const { position: _, ...unplaced } = stage;
    return { flow: { ...flow, stages: spliced(flow.stages, index, 0, unplaced) }, id };
  }
  const covers = (other: StageBlock) => other.position !== undefined && Math.abs(other.position.x - spot.x) < STAGE_WIDTH && Math.abs(other.position.y - spot.y) < 100;
  const stages = !at && from.stages.some(covers)
    ? from.stages.map((other) => (!other.unknown && x(other) > spot.x - STAGE_WIDTH ? { ...other, position: { x: x(other) + STEP, y: other.position!.y } } : other)) : from.stages;
  return { flow: { ...flow, stages: spliced(stages, index, 0, stage) }, id };
}

/** A flow keeps its one start. */
export const canRemove = (stage: StageBlock): boolean => stageRole(stage) !== "entry";

/** The outcomes that went to it go nowhere, and say so. */
export function removeStage(flow: Flow, id: string): Flow {
  return {
    ...flow, stages: flow.stages.filter((stage) => stage.id !== id).map((stage) => (stage.unknown || !stage.outcomes.some(({ to }) => to === id) ? stage
      : { ...stage, outcomes: stage.outcomes.map((outcome) => (outcome.to === id && !outcome.unknown ? { ...outcome, to: null } : outcome)) })),
  };
}

/** Earlier or later in the order the stages are counted in, among those where work is done. */
export function moveStage(flow: Flow, id: string, by: -1 | 1): Flow {
  const at = flow.stages.findIndex((stage) => stage.id === id);
  const other = flow.stages[at + by];
  if (at < 0 || !other || stageRole(other) !== undefined) return flow;
  return { ...flow, stages: replaced(replaced(flow.stages, at, other), at + by, flow.stages[at]!) };
}

export const renameStage = (flow: Flow, id: string, name: string): Flow => changed(flow, id, (stage) => ({ ...stage, name }));

export const setStageField = (flow: Flow, id: string, key: string, value: FieldValue): Flow => changed(flow, id, (stage) => ({ ...stage, fields: { ...stage.fields, [key]: value } }));

export const setGate = (flow: Flow, id: string, kind: string, on: boolean): Flow =>
  changed(flow, id, (stage) => ({ ...stage, gates: on ? [...stage.gates, gateOf(kind)] : stage.gates.filter((gate) => gate.unknown || gate.kind !== kind) }));

export const setGateField = (flow: Flow, id: string, index: number, key: string, value: FieldValue): Flow =>
  changed(flow, id, (stage) => ({ ...stage, gates: stage.gates.map((gate, at) => (at === index && !gate.unknown ? { ...gate, fields: { ...gate.fields, [key]: value } } : gate)) }));

// ---------------------------------------------------------------------- outcomes

const isOpen = (outcome: OutcomeBlock): boolean => !outcome.unknown && !(Array.isArray(outcome.fields.when) && outcome.fields.when.length > 0);

/**
 * A way out of a stage. Another of a kind the stage has is another path of the same outcome, and goes
 * before the one that takes every ticket left, or it would never be tried.
 */
export function addOutcome(flow: Flow, id: string, entry: PaletteEntry, to: string | null): { flow: Flow; index: number } {
  const stage = flow.stages.find((each) => each.id === id)!;
  const like = stage.outcomes.filter((outcome): outcome is Outcome => !outcome.unknown && outcome.kind === entry.block.kind);
  const { name = "", label = "" } = like[0]?.fields ?? {};
  const made: Outcome = { ...entry.block, fields: { ...entry.block.fields, name, label }, to };
  const named = outcomeName(made);
  const last = stage.outcomes.map(outcomeName).lastIndexOf(named);
  const index = last < 0 ? stage.outcomes.length : isOpen(stage.outcomes[last]!) ? last : last + 1;
  return { flow: outcomes(flow, id, (all) => spliced(all, index, 0, made)), index };
}

export const removeOutcome = (flow: Flow, id: string, index: number): Flow => outcomes(flow, id, (all) => spliced(all, index, 1));

const setOutcome = (flow: Flow, id: string, index: number, change: (outcome: Outcome) => Outcome): Flow =>
  outcomes(flow, id, (all) => all.map((outcome, at) => (at === index && !outcome.unknown ? change(outcome) : outcome)));

export const setTarget = (flow: Flow, id: string, index: number, to: string | null): Flow => setOutcome(flow, id, index, (outcome) => ({ ...outcome, to }));

export const setOutcomeField = (flow: Flow, id: string, index: number, key: string, value: FieldValue): Flow =>
  setOutcome(flow, id, index, (outcome) => ({ ...outcome, fields: { ...outcome.fields, [key]: value } }));

/** Another kind of outcome keeps what both kinds have, and counts a round as the new one does. */
export function setOutcomeKind(flow: Flow, id: string, index: number, kind: string): Flow {
  return setOutcome(flow, id, index, (outcome) => {
    const [before, after] = [outcome.kind, kind].map((each) => blockFields("outcome", flowBlock("outcome", each)!)) as [ReturnType<typeof blockFields>, ReturnType<typeof blockFields>];
    // A setting neither kind describes is a newer Staple's, and stays.
    const kept: Fields = Object.fromEntries(Object.entries(outcome.fields).filter(([key]) => after.some((field) => field.key === key) || undescribed(before, outcome.fields).includes(key)));
    const rounds = fieldValue(before.find(({ key }) => key === "countsRound")!, outcome.fields) === flowBlock("outcome", outcome.kind)!.countsRound;
    return { ...outcome, kind, fields: { ...defaultFields(after), ...kept, ...(rounds ? { countsRound: flowBlock("outcome", kind)!.countsRound } : {}) } };
  });
}

/** The paths of one outcome in the order they are tried: their places in the stage. */
export function pathsOf(stage: StageBlock, index: number): number[] {
  const name = outcomeName(stage.outcomes[index]!);
  return stage.outcomes.flatMap((outcome, at) => (outcomeName(outcome) === name ? [at] : []));
}

/** Tried earlier or later than the other paths of the same outcome. Answers where it is then. */
export function movePath(flow: Flow, id: string, index: number, by: -1 | 1): { flow: Flow; index: number } {
  const stage = flow.stages.find((each) => each.id === id)!;
  const paths = pathsOf(stage, index);
  const other = paths[paths.indexOf(index) + by];
  if (other === undefined) return { flow, index };
  return { flow: outcomes(flow, id, (all) => replaced(replaced(all, index, all[other]!), other, all[index]!)), index: other };
}

// ---------------------------------------------------------------------- the flow

export const renameFlow = (flow: Flow, name: string): Flow => ({ ...flow, name });
export const setFlowField = (flow: Flow, key: string, value: FieldValue): Flow => ({ ...flow, fields: { ...flow.fields, [key]: value } });

// ---------------------------------------------------------------------- problems

/** What is wrong at one place of the inspector: with the block itself, or by the path of a setting. */
export type ProblemsAt = (path: string) => string | undefined;

/** The problems of a selection by the path of their field. One that names a setting inside a value nothing draws is the value's. */
export function problemsAt(problems: readonly FlowProblem[], stage: string | null, outcome: number | null): ProblemsAt {
  const own = problems.filter((problem) => (problem.stage ?? null) === stage && (problem.outcome ?? null) === outcome);
  return (path) => own.filter(({ field = "" }) => field === path).map(({ message }) => message).join(" ") || undefined;
}

/** On the diagram, in a few words; the whole sentence is the inspector's. */
export function flagWords(flow: Flow, { stage, outcome, field, message }: FlowProblem): string {
  const way = outcome === undefined ? undefined : flow.stages.find(({ id }) => id === stage)?.outcomes[outcome];
  if (!way || way.to !== null || field !== "to") return message;
  const name = outcomeName(way).replaceAll("_", " ");
  return `${name[0]!.toUpperCase()}${name.slice(1)} goes nowhere`;
}
