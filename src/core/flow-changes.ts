/**
 * What one version of a flow changes of another, in the words a person reads it in: the stages that
 * came and went, and what is different about each one that stayed. A stage is the same one by its id.
 * The words of a block and of its settings are the registry's.
 */
import { fieldValue, type FieldDescriptor } from "./flows/fields.js";
import type { Fields, Flow, GateBlock, OutcomeBlock, StageBlock } from "./flows/model.js";
import { blockFields, flowBlock, FLOW_FIELDS } from "./flows/registry.js";
import { outcomeName } from "./flows/validate.js";

export interface FlowChanges {
  /** `1 stage added, 1 changed`. */
  readonly summary: string;
  /** A sentence for each change, in the order of the stages. */
  readonly changes: readonly string[];
}

/** `from` null: there was no version before it. `unread`, or `to` null: this computer does not hold the text, or cannot read it. */
export function flowChanges(from: Flow | null | "unread", to: Flow | null): FlowChanges {
  if (from === "unread") return { summary: "changes this computer cannot read yet", changes: ["The version it was made from has not synced to this computer, or a newer Staple wrote it. Sync, or update Staple, to read what it changes."] };
  if (!to || to.raw !== undefined || from?.raw !== undefined) {
    return { summary: "changes this Staple cannot read", changes: ["A newer Staple wrote this. Update Staple to read what it changes."] };
  }
  const before = new Map((from?.stages ?? []).map((stage) => [stage.id, stage]));
  const added = to.stages.filter(({ id }) => !before.has(id));
  const removed = [...before.values()].filter(({ id }) => !to.stages.some((stage) => stage.id === id));
  const changed = to.stages.flatMap((stage) => {
    const held = before.get(stage.id);
    const what = held ? stageChanges(held, stage, nameIn(from!), nameIn(to)) : [];
    return what.length ? [`${stage.name}: ${what.join("; ")}`] : [];
  });
  const flow = [
    ...(from && from.name !== to.name ? [`Name: ${from.name} to ${to.name}`] : []),
    ...(from ? fieldChanges(FLOW_FIELDS, from.fields, to.fields) : []),
  ];
  const summary = ([[added.length, "added"], [removed.length, "removed"], [changed.length, "changed"]] as const).filter(([n]) => n > 0)
    .map(([n, what], index) => `${n}${index === 0 ? ` ${n === 1 ? "stage" : "stages"}` : ""} ${what}`).join(", ");
  return {
    summary: summary || (flow.length ? "flow settings changed" : "the diagram's layout changed"),
    changes: [
      ...added.map((stage) => `Stage added: ${stage.name} · ${[kindLabel(stage), gatesWords(stage.gates.length)].join(" · ")}`),
      ...removed.map((stage) => `Stage removed: ${stage.name}`),
      ...changed, ...flow, ...(summary || flow.length ? [] : ["The stages were moved on the diagram."]),
    ],
  };
}

const gatesWords = (n: number): string => (n === 0 ? "no gates" : `${n} ${n === 1 ? "gate" : "gates"}`);
const kindLabel = (stage: StageBlock): string => flowBlock("stage", stage.kind)?.label ?? stage.kind;
const gateLabel = (gate: GateBlock): string => flowBlock("gate", gate.kind)?.label ?? gate.kind;
const nameIn = (flow: Flow) => (id: string | null) => (id === null ? "nowhere" : flow.stages.find((stage) => stage.id === id)?.name ?? id);

function stageChanges(from: StageBlock, to: StageBlock, nameBefore: (id: string | null) => string, nameAfter: (id: string | null) => string): string[] {
  const gates = (one: StageBlock, other: StageBlock) => one.gates.filter((gate) => !other.gates.some(({ kind }) => kind === gate.kind)).map(gateLabel);
  const [gained, lost] = [gates(to, from), gates(from, to)];
  const definition = flowBlock("stage", to.kind);
  return [
    ...(from.name === to.name ? [] : [`renamed from ${from.name}`]),
    ...(from.kind === to.kind ? [] : [`${kindLabel(from)} becomes ${kindLabel(to)}`]),
    ...(gained.length ? [`gates added: ${gained.join(", ")}`] : []),
    ...(lost.length ? [`gates removed: ${lost.join(", ")}`] : []),
    ...(from.kind !== to.kind || from.unknown || to.unknown || !definition ? [] : fieldChanges(blockFields("stage", definition), from.fields, to.fields).map(lowered)),
    ...pathChanges(from.outcomes, to.outcomes, nameBefore, nameAfter),
  ];
}

function pathChanges(from: readonly OutcomeBlock[], to: readonly OutcomeBlock[], nameBefore: (id: string | null) => string, nameAfter: (id: string | null) => string): string[] {
  const names = [...new Set([...from, ...to].map(outcomeName))];
  return names.flatMap((name) => {
    const [before, after] = [from, to].map((paths) => paths.filter((path) => outcomeName(path) === name)) as [OutcomeBlock[], OutcomeBlock[]];
    if (after.length === 0) return [`${name} is gone`];
    const [goes, went] = [after.map((path) => nameAfter(path.to)), before.map((path) => nameBefore(path.to))].map((names) => [...new Set(names)].sort().join(" or "));
    if (before.length === 0) return [`${name} goes to ${goes}`];
    const ends = (paths: readonly OutcomeBlock[]) => JSON.stringify([...new Set(paths.map(({ to: end }) => end))].sort());
    // Several paths to the same places, in another order or number, differ in when each is taken. So does one to a stage called the same.
    if (ends(before) !== ends(after) && goes !== went) return [`${name} goes to ${goes}, not ${went}`];
    return JSON.stringify(before) === JSON.stringify(after) ? [] : [`the settings of ${name} changed`];
  });
}

/** `Round cap: 3 to 5`. What does not fit on a line is only said to have changed. */
function fieldChanges(fields: readonly FieldDescriptor[], from: Fields, to: Fields): string[] {
  return fields.flatMap((field) => {
    const [before, after] = [fieldValue(field, from), fieldValue(field, to)];
    if (JSON.stringify(before) === JSON.stringify(after)) return [];
    const words = [before, after].map((value) => valueWords(field, value));
    return [words.includes(null) ? `${field.label} changed` : `${field.label}: ${words.join(" to ")}`];
  });
}

function valueWords(field: FieldDescriptor, value: unknown): string | null {
  if (field.type === "select") return field.options.find((option) => option.value === value)?.label ?? String(value);
  if (field.type === "integer") return String(value);
  if (field.type === "text" && !field.multiline && typeof value === "string") return value.trim() || "nothing";
  return null;
}

const lowered = (text: string): string => text[0]!.toLowerCase() + text.slice(1);
