/**
 * THE STORED FORM of a flow: canonical JSON, one text per flow.
 *
 *   {"fields":{…},"name":"…","schema":1,"stages":[
 *     {"fields":{…},"gates":[{"fields":{},"kind":"…"}],"id":"build","kind":"agent","name":"Build",
 *      "outcomes":[{"fields":{…},"kind":"pass","to":"review"}],"position":{"x":0,"y":0}}]}
 *
 * Keys are sorted and there is no insignificant whitespace, so builds that know the same blocks
 * write a flow as the same text, and a version is named by the hash of that text
 * (`version-id.ts`). Stage and outcome order is meaning and is kept. Two texts can still say the
 * same thing: a block one build does not know keeps the spacing and key order it came with, where
 * a build that knows it writes it canonically, and text is not normalised as Unicode.
 *
 * Move and store the TEXT. A flow parsed as ordinary JSON on the way has lost the bytes of the
 * blocks it does not know.
 *
 * `schema` is bumped only when the shape above changes meaning; a new block, or a new setting on
 * one, is not a new schema. An older text is migrated as it is read, step by step. That changes
 * neither the stored text nor the version's id: an id names the text that was published. A text
 * from a newer schema is held whole, read-only.
 */
import type { FieldDescriptor } from "./fields.js";
import { canonicalJson, itemsOf, membersOf, scalarOf, type JsonOut, type RawJson } from "./json-source.js";
import type {
  Block, ConditionBlock, Fields, FieldValue, Flow, GateBlock, ListItem, Outcome, OutcomeBlock, Position, StageBlock, UnknownBlock,
} from "./model.js";
import { blockFields, flowBlock, FLOW_FIELDS, type BlockCategory } from "./registry.js";

export const FLOW_SCHEMA = 1;

/** Turns a text of one schema into the next. Text to text, with no clock and no I/O; carry a block it does not know as `RawJson`. */
export type FlowMigration = (stored: string) => string;

/** By the schema each reads. */
export const FLOW_MIGRATIONS: Readonly<Record<number, FlowMigration>> = {};

/** The text is not a flow at all. */
export class FlowFormatError extends Error {
  override readonly name = "FlowFormatError";
}

// ----------------------------------------------------------------------- reading

export function parseFlow(stored: string, target = FLOW_SCHEMA, steps = FLOW_MIGRATIONS): Flow {
  const text = migrateStoredFlow(stored, target, steps);
  const members = flowMembers(text);
  const schema = schemaOf(members);
  const name = scalar(members, "name");
  const stages = itemsOf(members.get("stages") ?? "");
  if (schema > target) {
    return { schema, name: typeof name === "string" ? name : "", fields: {}, stages: (stages ?? []).map(readUnknownStage), raw: text };
  }
  const fields = readFields(members.get("fields"), FLOW_FIELDS);
  if (typeof name !== "string" || !stages || !fields) throw new FlowFormatError("A flow has a name, fields and a list of stages.");
  const legacy = scalar(members, "executes") === "legacy";
  return {
    schema, name, fields,
    ...(legacy ? { executes: "legacy" as const } : {}),
    stages: stages.map(readStage),
    ...extraOf(members, ["schema", "name", "fields", "stages", ...(legacy ? ["executes"] : [])]),
  };
}

/** Bring a stored text up to `target`, one schema at a time. */
export function migrateStoredFlow(stored: string, target = FLOW_SCHEMA, steps = FLOW_MIGRATIONS): string {
  let text = stored;
  for (let schema = schemaOf(flowMembers(text)); schema < target; schema++) {
    const step = steps[schema];
    if (!step) throw new FlowFormatError(`This Staple cannot read flow schema ${schema}.`);
    text = step(text);
    if (schemaOf(flowMembers(text)) !== schema + 1) throw new FlowFormatError(`The migration from flow schema ${schema} did not reach ${schema + 1}.`);
  }
  return text;
}

type Members = ReadonlyMap<string, string>;

function flowMembers(stored: string): Members {
  try {
    JSON.parse(stored);
  } catch (error) {
    throw new FlowFormatError(`A flow is stored as JSON: ${(error as Error).message}`);
  }
  const members = membersOf(stored.trim());
  if (!members) throw new FlowFormatError("A flow is stored as a JSON object.");
  return members;
}

function schemaOf(members: Members): number {
  const schema = scalar(members, "schema");
  if (typeof schema !== "number" || !Number.isInteger(schema) || schema < 1) throw new FlowFormatError("A flow names the schema it is stored in.");
  return schema;
}

/** A scalar member; undefined when it is absent or not a scalar. */
function scalar(members: Members, key: string) {
  const source = members.get(key);
  return source === undefined ? undefined : scalarOf(source);
}

/** An array member's items; none when it is absent, null when it is something else. */
function list(members: Members, key: string): string[] | null {
  const source = members.get(key);
  return source === undefined ? [] : itemsOf(source);
}

function extraOf(members: Members, known: readonly string[]): { extra?: Record<string, RawJson> } {
  const extra = [...members].filter(([key]) => !known.includes(key)).map(([key, $raw]) => [key, { $raw }] as const);
  return extra.length ? { extra: Object.fromEntries(extra) } : {};
}

function readStage(source: string): StageBlock {
  const members = membersOf(source);
  const block = members && readBlock("stage", members, ["id", "name", "gates", "outcomes", "position"]);
  const id = members && scalar(members, "id");
  const name = members && scalar(members, "name");
  const gates = members && list(members, "gates");
  const outcomes = members && list(members, "outcomes");
  if (!block || typeof id !== "string" || typeof name !== "string" || !gates || !outcomes) return readUnknownStage(source);
  const position = readPosition(members.get("position"));
  const unread = !position && members.has("position") ? { position: { $raw: members.get("position")! } } : null;
  return {
    ...block,
    ...(unread ? { extra: { ...block.extra, ...unread } } : {}),
    id, name,
    ...(position ? { position } : {}),
    gates: gates.map(readGate),
    outcomes: outcomes.map(readOutcome),
  };
}

function readUnknownStage(source: string): StageBlock {
  const block = unknownBlock(source);
  const members: Members = membersOf(source) ?? new Map();
  const id = scalar(members, "id");
  const position = readPosition(members.get("position"));
  return {
    ...block,
    id: typeof id === "string" ? id : "",
    name: block.label,
    ...(position ? { position } : {}),
    gates: (list(members, "gates") ?? []).map(readGate),
    outcomes: (list(members, "outcomes") ?? []).map(readOutcome),
  };
}

function readPosition(source: string | undefined): Position | null {
  const members = source === undefined ? null : membersOf(source);
  const x = members && scalar(members, "x");
  const y = members && scalar(members, "y");
  return members?.size === 2 && typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function readGate(source: string): GateBlock {
  const members = membersOf(source);
  return (members && readBlock("gate", members)) ?? unknownBlock(source);
}

function readCondition(source: string): ConditionBlock {
  const members = membersOf(source);
  return (members && readBlock("condition", members)) ?? unknownBlock(source);
}

function readOutcome(source: string): OutcomeBlock {
  const members = membersOf(source);
  const to = members ? scalarOf(members.get("to") ?? "null") : undefined;
  const target = typeof to === "string" ? to : null;
  // A target that is neither a stage nor unset is a shape of outcome this build does not know.
  const block = members && to === target && readBlock("outcome", members, ["to"]);
  return block ? { ...block, to: target } satisfies Outcome : { ...unknownBlock(source), to: target };
}

/** The block, or null when this build does not know its kind or cannot read its shape. */
function readBlock(category: BlockCategory, members: Members, shape: readonly string[] = []): Block | null {
  const kind = scalar(members, "kind");
  const definition = typeof kind === "string" ? flowBlock(category, kind) : undefined;
  const fields = definition && readFields(members.get("fields"), blockFields(category, definition));
  return definition && fields ? { kind: definition.id, fields, ...extraOf(members, ["kind", "fields", ...shape]) } : null;
}

function unknownBlock(source: string): UnknownBlock {
  const members: Members = membersOf(source) ?? new Map();
  const fields: Members = membersOf(members.get("fields") ?? "") ?? new Map();
  const words = [scalar(members, "name"), scalar(fields, "label"), scalar(fields, "name"), scalar(members, "kind")];
  const kind = scalar(members, "kind");
  return {
    unknown: true, raw: source,
    kind: typeof kind === "string" ? kind : "",
    label: words.find((word): word is string => typeof word === "string" && word !== "") ?? "Unknown block",
  };
}

function readFields(source: string | undefined, descriptors: readonly FieldDescriptor[]): Fields | null {
  const members = source === undefined ? new Map<string, string>() : membersOf(source);
  if (!members) return null;
  return Object.fromEntries([...members].map(([key, raw]) => {
    const descriptor = descriptors.find((field) => field.key === key);
    return [key, (descriptor && readValue(descriptor, raw)) ?? { $raw: raw }];
  }));
}

/** The value, or undefined when it is not what the descriptor describes. */
function readValue(descriptor: FieldDescriptor, source: string): FieldValue | undefined {
  const value = scalarOf(source);
  switch (descriptor.type) {
    case "text":
    case "select":
      return typeof value === "string" ? value : undefined;
    case "integer":
      return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
    case "toggle":
      return typeof value === "boolean" ? value : undefined;
    case "choices": {
      const items = itemsOf(source)?.map(scalarOf);
      return items?.every((item): item is string => typeof item === "string") ? items : undefined;
    }
    case "conditions":
      return itemsOf(source)?.map(readCondition);
    case "list": {
      const items = itemsOf(source)?.map((item) => readListItem(item, descriptor.fields));
      return items?.every((item): item is ListItem => item !== null) ? items : undefined;
    }
  }
}

function readListItem(source: string, descriptors: readonly FieldDescriptor[]): ListItem | null {
  const members = membersOf(source);
  const id = members && scalar(members, "id");
  const fields = members && readFields(members.get("fields"), descriptors);
  return members && fields && typeof id === "string" ? { id, fields, ...extraOf(members, ["id", "fields"]) } : null;
}

// ----------------------------------------------------------------------- writing

export function serializeFlow(flow: Flow): string {
  if (flow.raw !== undefined) return flow.raw;
  return canonicalJson({
    ...flow.extra,
    schema: flow.schema,
    name: flow.name,
    ...(flow.executes ? { executes: flow.executes } : {}),
    fields: storedFields(flow.fields),
    stages: flow.stages.map(storedStage),
  });
}

function storedStage(stage: StageBlock): JsonOut {
  if (stage.unknown) return { $raw: stage.raw };
  return {
    ...storedBlock(stage),
    id: stage.id,
    name: stage.name,
    ...(stage.position ? { position: { x: stage.position.x, y: stage.position.y } } : {}),
    gates: stage.gates.map((gate) => (gate.unknown ? { $raw: gate.raw } : storedBlock(gate))),
    outcomes: stage.outcomes.map((outcome): JsonOut => (outcome.unknown ? { $raw: outcome.raw } : { ...storedBlock(outcome), to: outcome.to })),
  };
}

function storedBlock(block: Block): { [key: string]: JsonOut } {
  return { ...block.extra, kind: block.kind, fields: storedFields(block.fields) };
}

function storedFields(fields: Fields): JsonOut {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, storedValue(value)]));
}

function storedValue(value: FieldValue): JsonOut {
  if (!Array.isArray(value)) return value as JsonOut;
  return (value as readonly (string | ConditionBlock | ListItem)[]).map((item) => {
    if (typeof item === "string") return item;
    if ("kind" in item) return item.unknown ? { $raw: item.raw } : storedBlock(item);
    return { ...item.extra, id: item.id, fields: storedFields(item.fields) };
  });
}
