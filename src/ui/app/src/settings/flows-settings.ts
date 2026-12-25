/**
 * SETTINGS → FLOWS, AS PURE FUNCTIONS: how the page's rows read and write the settings that hold
 * more than one row (a flow for each task type, a floor for each kind of stage, what a new flow
 * starts with, a list of names), and which row a refusal is about.
 */
import type { FlowSettingChoices } from "../../../../core/flow-settings";
import type { SettingOp } from "../lib/settings";
import { viewFromSlug } from "../lib/session-url";
import { attributeRefusal, sameValue, type RefusalTarget } from "./form/form-model";

export type FlowChoice = FlowSettingChoices["flows"][number];
export type NewFlowField = FlowSettingChoices["newFlow"][number];
export type FlowsByKind = Readonly<Record<string, string>>;
export type GateFloor = Readonly<Record<string, readonly string[]>>;

const without = <T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([each]) => each !== key));

/** The same setting, in whatever order its rows were changed. A row that lists nothing, or a gate twice, says no more than one that does not. */
export function sameSetting(a: unknown, b: unknown): boolean {
  const ordered = (value: unknown): unknown => (typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.entries(value).map(([key, held]) => [key, Array.isArray(held) ? [...new Set(held)].sort() : held] as const)
      .filter(([, held]) => !Array.isArray(held) || held.length > 0).sort(([x], [y]) => (x < y ? -1 : 1)) : value);
  return sameValue(ordered(a), ordered(b));
}

/** A type with no flow of its own follows the workspace's, and is left out. */
export const withKindFlow = (byKind: FlowsByKind, kind: string, flowId: string | null): FlowsByKind =>
  flowId === null ? without(byKind, kind) : { ...byKind, [kind]: flowId };

/** A kind of stage with nothing left to keep is left out. */
export function withFloorGate(floor: GateFloor, stage: string, gate: string, kept: boolean): GateFloor {
  const others = (floor[stage] ?? []).filter((id) => id !== gate);
  const gates = kept ? [...others, gate] : others;
  return gates.length > 0 ? { ...floor, [stage]: gates } : without(floor, stage);
}

/** What a stored value says beyond what a new flow has anyway. */
export const saysOfNewFlow = (fields: readonly NewFlowField[], value: Readonly<Record<string, unknown>>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([key, held]) => fields.find((field) => field.key === key)?.default !== held));

/** Why a new flow cannot start with a value, or null. */
export function newFlowProblem(field: NewFlowField, value: unknown): string | null {
  if (field.type !== "integer") return null;
  return typeof value === "number" && Number.isInteger(value) && value >= field.min && value <= field.max ? null : `A whole number from ${field.min} to ${field.max}.`;
}

/** The names in the field. With none it is one empty name, which cannot be saved: an empty list is every person. */
export function namesIn(text: string): string[] {
  const names = [...new Set(text.split(",").map((name) => name.trim()).filter((name) => name !== ""))];
  return names.length > 0 ? names : [""];
}
export const publishersProblem = (names: readonly string[]): string | null => (names.includes("") ? "Name at least one person, or choose Every person." : null);

/** The task types a draft gives a flow that the workspace no longer has. An entry already stored is the store's to keep. */
export const goneKinds = (byKind: FlowsByKind, held: FlowsByKind, kinds: readonly { readonly id: string }[]): string[] =>
  Object.keys(byKind).filter((kind) => byKind[kind] !== held[kind] && !kinds.some(({ id }) => id === kind));

type Stage = FlowSettingChoices["stages"][number];
export type Gate = Stage["gates"][number];

/** The gates no stage of some kinds can be without, each with those kinds. */
export function alwaysOn(stages: readonly Stage[]): { gate: Gate; stages: string[] }[] {
  const found = new Map<string, { gate: Gate; stages: string[] }>();
  for (const { label, gates } of stages) {
    for (const gate of gates.filter(({ always }) => always)) found.set(gate.id, { gate, stages: [...(found.get(gate.id)?.stages ?? []), label] });
  }
  return [...found.values()];
}

/** The gates a floor can ask of a kind of stage, and those it does. One a newer Staple knows stays listed, by its id. */
export function floorGates(stage: Stage, kept: readonly string[]): { gates: Gate[]; kept: Gate[] } {
  const unknown = [...new Set(kept)].filter((id) => !stage.gates.some((gate) => gate.id === id));
  const gates = [...stage.gates.filter((gate) => !gate.always), ...unknown.map((id) => ({ id, label: id, description: "This Staple does not know this gate.", always: false }))];
  return { gates, kept: gates.filter(({ id }) => kept.includes(id)) };
}

const GONE: Record<NonNullable<FlowChoice["reason"]>, string> = { removed: "removed", unpublished: "not published", missing: "not on this device" };

export const flowLabel = ({ flowId, name, reason }: FlowChoice): string => `${name ?? flowId}${reason ? ` (${GONE[reason]})` : ""}`;

/** The flows on offer, and any chosen here that has gone since: still named, so the row and a refusal can say which it was. */
export function withChosen(offered: readonly FlowChoice[], chosen: readonly string[], seen: ReadonlyMap<string, FlowChoice>): readonly FlowChoice[] {
  const gone = [...new Set(chosen)].filter((flowId) => seen.has(flowId) && !offered.some((flow) => flow.flowId === flowId));
  return [...offered, ...gone.map((flowId): FlowChoice => ({ ...seen.get(flowId)!, reason: "removed" }))];
}

/** Whether the workspace has a flow to choose, or names one it had. */
export const hasOwnFlows = (flows: readonly FlowChoice[]): boolean => flows.length > 1;

/** The row a flow is chosen on, by the setting and the task type. */
export const kindRow = (kind: string): string => `flows.byKind:${kind}`;

/**
 * The row the store's refusal is about. It names the flow, the task type or the gate, never the
 * setting, so each changed row is looked for by what it now says. With one change it is that one.
 */
export function refusedRow(message: string, ops: readonly SettingOp[], choices: FlowSettingChoices, served: { byKind: FlowsByKind }): string | null {
  const flowTerms = (flowId: string) => [flowId, choices.flows.find((flow) => flow.flowId === flowId)?.name ?? ""];
  const targets = ops.flatMap((op): RefusalTarget[] => {
    if (op.op !== "set") return [{ id: op.key, terms: [op.key] }];
    if (op.key === "flows.default") return [{ id: op.key, terms: [op.key, ...flowTerms(op.value as string)] }];
    if (op.key === "flows.byKind") {
      return Object.entries(op.value as FlowsByKind).filter(([kind, flowId]) => served.byKind[kind] !== flowId)
        .map(([kind, flowId]) => ({ id: kindRow(kind), terms: [`"${kind}"`, `type ${kind} `, ...flowTerms(flowId)] }));
    }
    if (op.key === "flows.floor") {
      const labels = choices.stages.flatMap(({ gates }) => gates).filter(({ id }) => Object.values(op.value as GateFloor).some((gates) => gates.includes(id)));
      return [{ id: op.key, terms: [op.key, ...labels.flatMap(({ id, label }) => [`"${id}"`, label])] }];
    }
    return [{ id: op.key, terms: [op.key] }];
  });
  return targets.length === 1 ? targets[0]!.id : attributeRefusal(message, targets);
}

/** Whether that row is on the page. `kinds`: the task types with a row, or null while there is no flow to choose. */
export const isDrawn = (row: string, kinds: readonly { readonly id: string }[] | null): boolean =>
  !/^flows\.(default|byKind)/.test(row) || (kinds !== null && ["flows.default", "flows.byKind", ...kinds.map(({ id }) => kindRow(id))].includes(row));

/** The workspace's Flows page, or null in a build without one. */
export const flowsHref = (workspace: string | undefined): string | null =>
  viewFromSlug("flows") === null ? null : `?${new URLSearchParams({ ...(workspace ? { ws: workspace } : {}), view: "flows" })}`;
