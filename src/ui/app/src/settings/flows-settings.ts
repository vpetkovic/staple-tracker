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

/** The same setting, in whatever order its rows were changed. */
export function sameSetting(a: unknown, b: unknown): boolean {
  const ordered = (value: unknown): unknown => (typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1)).map(([key, held]) => [key, Array.isArray(held) ? [...held].sort() : held]) : value);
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

/** A setting at what a new flow has anyway is left out. */
export const withNewFlowValue = (held: Readonly<Record<string, unknown>>, field: NewFlowField, value: unknown): Record<string, unknown> =>
  value === field.default ? without(held, field.key) : { ...held, [field.key]: value };

/** Why a new flow cannot start with a value, or null. */
export function newFlowProblem(field: NewFlowField, value: unknown): string | null {
  if (field.type !== "integer") return null;
  return typeof value === "number" && Number.isInteger(value) && value >= field.min && value <= field.max ? null : `A whole number from ${field.min} to ${field.max}.`;
}

/** The names as they are typed: every character is kept until they are saved (`namesOf`). */
export const typedNames = (text: string): string[] => text.split(",");
export const namesOf = (typed: readonly string[]): string[] => [...new Set(typed.map((name) => name.trim()).filter((name) => name !== ""))];
export const publishersProblem = (typed: readonly string[]): string | null =>
  typed.length > 0 && namesOf(typed).length === 0 ? "Name at least one person, or choose Every person." : null;

/** The ops as they are sent: names tidied. */
export const tidied = (ops: readonly SettingOp[]): SettingOp[] =>
  ops.map((op) => (op.op === "set" && op.key === "flows.publishers" ? { ...op, value: namesOf(op.value as string[]) } : op));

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

/** The workspace's Flows page, or null in a build without one. */
export const flowsHref = (workspace: string | undefined): string | null =>
  viewFromSlug("flows") === null ? null : `?${new URLSearchParams({ ...(workspace ? { ws: workspace } : {}), view: "flows" })}`;
