/**
 * A draft brought on to a version published since it was begun: what the draft changed of the version it
 * came from, on top of the newer one. Where both changed the same thing the draft's stands, and is named,
 * so a person looks at it. Nothing is taken back that nobody took back.
 *
 * A stage is the same one by its id, a gate by its kind, and the paths of an outcome by the name an agent
 * records. A block this Staple does not know is taken whole. A stage the newer version removed and the draft
 * keeps is a new one from here, with an id of its own: no flow takes back the id of a stage it removed.
 */
import type { FieldDescriptor } from "./flows/fields.js";
import type { Block, Flow, GateBlock, OutcomeBlock, Stage, StageBlock } from "./flows/model.js";
import { blockFields, flowBlock, FLOW_FIELDS } from "./flows/registry.js";
import { outcomeName } from "./flows/validate.js";

/** One thing both changed. `stage` null: a setting of the flow. */
export interface MergeClash {
  readonly stage: string | null;
  readonly message: string;
}

export interface MergedFlow {
  readonly flow: Flow;
  readonly clashes: readonly MergeClash[];
}

/** One text for equal values, whatever order their keys came in. */
const textOf = (value: unknown): string => JSON.stringify(value, (_, each: unknown) =>
  (typeof each === "object" && each !== null && !Array.isArray(each) ? Object.fromEntries(Object.entries(each).sort(([a], [b]) => (a < b ? -1 : 1))) : each)) ?? "";
const same = (one: unknown, other: unknown): boolean => textOf(one) === textOf(other);

/** The draft's where only it changed or both did, else the newer version's. */
function pick<T>(base: T, draft: T, newer: T, clash: () => void): T {
  if (same(draft, newer) || same(base, newer)) return draft;
  if (same(base, draft)) return newer;
  clash();
  return draft;
}

/** `taken`: the ids a new stage may not have (`FlowEditorContext.stageIds`). */
export function mergeFlows(base: Flow, draft: Flow, newer: Flow, taken: readonly string[] = []): MergedFlow {
  const clashes: MergeClash[] = [];
  const both = (stage: string | null, what: string) => () => void clashes.push({ stage, message: `Both changed ${what}. The draft's is kept.` });
  const used = new Set([...taken, ...[base, draft, newer].flatMap(({ stages }) => stages.map(({ id }) => id))]);
  const renamed = new Map<string, string>();
  const find = (flow: Flow, id: string) => flow.stages.find((stage) => stage.id === id);

  const kept = draft.stages.flatMap((mine): StageBlock[] => {
    const [was, now] = [find(base, mine.id), find(newer, mine.id)];
    if (now) return [mergeStage(was, mine, now, (what) => both(mine.id, what)())];
    if (!was) return [mine];
    if (same(was, mine)) return [];
    // One this Staple cannot read is kept as it is written, id and all.
    const id = mine.unknown ? mine.id : freeId(mine.id, used);
    renamed.set(mine.id, id);
    clashes.push({ stage: id, message: `The newer version removed ${was.name}, which the draft changed. The draft's is kept, as a new stage.` });
    return [mine.unknown ? mine : { ...mine, id }];
  });
  // What the newer version added stands after the stage it follows there.
  const stages = [...kept];
  newer.stages.forEach((now, index) => {
    if (find(draft, now.id)) return;
    const was = find(base, now.id);
    if (was) {
      if (!same(was, now)) clashes.push({ stage: null, message: `The draft removed ${was.name}, which the newer version changed. It stays removed.` });
      return;
    }
    const before = newer.stages.slice(0, index).map(({ id }) => stages.findIndex((stage) => stage.id === id)).filter((at) => at >= 0).at(-1) ?? -1;
    stages.splice(before + 1, 0, now);
  });

  const ids = new Set(stages.map(({ id }) => id));
  const flow: Flow = {
    ...draft,
    name: pick(base.name, draft.name, newer.name, both(null, "the flow's name")),
    fields: mergeKeys(base.fields, draft.fields, newer.fields, (key) => both(null, labelOf(FLOW_FIELDS, key))()),
    stages: stages.map((stage) => {
      if (stage.unknown) return stage;
      // To where the stage is now. A way to one that is gone goes nowhere, and says so.
      const outcomes = stage.outcomes.map((outcome) => {
        const to = outcome.to === null ? null : renamed.get(outcome.to) ?? (ids.has(outcome.to) ? outcome.to : null);
        return outcome.unknown || to === outcome.to ? outcome : { ...outcome, to };
      });
      return outcomes.every((outcome, index) => outcome === stage.outcomes[index]) ? stage : { ...stage, outcomes };
    }),
  };
  const extra = mergeKeys(base.extra ?? {}, draft.extra ?? {}, newer.extra ?? {}, (key) => both(null, key)());
  return { flow: withExtra(flow, extra), clashes };
}

function freeId(id: string, used: Set<string>): string {
  for (let count = 2; ; count++) {
    const free = `${id}-${count}`;
    if (used.has(free)) continue;
    used.add(free);
    return free;
  }
}

const withExtra = <T extends { readonly extra?: Flow["extra"] }>(block: T, extra: NonNullable<Flow["extra"]>): T => {
  const { extra: _, ...rest } = block;
  return (Object.keys(extra).length ? { ...rest, extra } : rest) as T;
};

function mergeKeys<T>(base: Readonly<Record<string, T>>, draft: Readonly<Record<string, T>>, newer: Readonly<Record<string, T>>, clash: (key: string) => void): Record<string, T> {
  return Object.fromEntries([...new Set([...Object.keys(draft), ...Object.keys(newer)])].flatMap((key) => {
    const value = pick(base[key], draft[key], newer[key], () => clash(key));
    return value === undefined ? [] : [[key, value]];
  }));
}

const labelOf = (fields: readonly FieldDescriptor[], key: string): string => fields.find((field) => field.key === key)?.label ?? key;

function mergeStage(base: StageBlock | undefined, draft: StageBlock, newer: StageBlock, clash: (what: string) => void): StageBlock {
  const known = (stage: StageBlock | undefined): stage is Stage => stage !== undefined && !stage.unknown;
  // One neither side can be read into, or another kind of stage now, is one thing.
  if (!known(base) || !known(draft) || !known(newer) || base.kind !== draft.kind || base.kind !== newer.kind) return pick(base, draft, newer, () => clash("this stage"))!;
  const definition = flowBlock("stage", draft.kind);
  const position = pick(base.position, draft.position, newer.position, () => {});
  const { position: _, ...rest } = draft;
  return withExtra({
    ...rest, ...(position ? { position } : {}),
    name: pick(base.name, draft.name, newer.name, () => clash("its name")),
    fields: mergeKeys(base.fields, draft.fields, newer.fields, (key) => clash(definition ? labelOf(blockFields("stage", definition), key) : key)),
    gates: mergeNamed(base.gates, draft.gates, newer.gates, ({ kind }) => kind, (gate) => clash(`the gate ${gateLabel(gate)}`)),
    outcomes: mergeNamed(base.outcomes, draft.outcomes, newer.outcomes, outcomeName, (path) => clash(`where ${outcomeName(path)} goes`)),
  }, mergeKeys(base.extra ?? {}, draft.extra ?? {}, newer.extra ?? {}, clash));
}

const gateLabel = (gate: GateBlock): string => (gate.unknown ? gate.label : flowBlock("gate", gate.kind)?.label ?? gate.kind);

/** Blocks that go by a name, those of one name together and in their order: the gates of a kind, the paths of an outcome. */
function mergeNamed<T extends Block | GateBlock | OutcomeBlock>(base: readonly T[], draft: readonly T[], newer: readonly T[], name: (block: T) => string, clash: (block: T) => void): readonly T[] {
  if (same(base, newer)) return draft;
  if (same(base, draft)) return newer;
  const of = (blocks: readonly T[], called: string) => blocks.filter((block) => name(block) === called);
  return [...new Set([...draft, ...newer].map(name))].flatMap((called) =>
    pick(of(base, called), of(draft, called), of(newer, called), () => clash([...of(draft, called), ...of(newer, called)][0]!)));
}
