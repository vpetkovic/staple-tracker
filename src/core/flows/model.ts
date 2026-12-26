/**
 * What an agent flow is made of, in memory.
 *
 * A flow is a list of stages. A stage carries the gates to leave it and its outcomes in the order
 * they are tried. Every block is a `kind` from the registry (`registry.ts`) and the `fields` that
 * kind describes, so a new kind needs no new type here. Everything is read-only: an edit makes a
 * new object.
 *
 * A block this build cannot read is an `UnknownBlock`: it keeps its source in `raw`, is written
 * back byte for byte, and is never edited. A setting it cannot read on a block it does know stays
 * as `RawJson` under the key it had.
 *
 * Nothing in this folder but `version-id.ts` touches Node, so the web UI imports it as is.
 */
import type { RawJson } from "./json-source.js";

export type FieldValue = string | number | boolean | readonly string[] | readonly ConditionBlock[] | readonly ListItem[] | RawJson;
export type Fields = Readonly<Record<string, FieldValue>>;

interface Kept {
  /** Members beside the ones this build knows, kept as written. */
  readonly extra?: Readonly<Record<string, RawJson>>;
}

export interface Block extends Kept {
  readonly kind: string;
  readonly fields: Fields;
  readonly unknown?: undefined;
}

export interface UnknownBlock {
  readonly kind: string;
  /** Its stored label or name, or its kind. */
  readonly label: string;
  readonly unknown: true;
  readonly raw: string;
}

export type GateBlock = Block | UnknownBlock;
export type ConditionBlock = Block | UnknownBlock;

/** One entry of a `list` field, such as a reviewer. */
export interface ListItem extends Kept {
  readonly id: string;
  readonly fields: Fields;
}

/** A path out of a stage. `to` is a stage id, or null while a draft has not chosen one. */
export interface Outcome extends Block {
  readonly to: string | null;
}
export interface UnknownOutcome extends UnknownBlock {
  readonly to: string | null;
}
export type OutcomeBlock = Outcome | UnknownOutcome;

interface StageShape {
  readonly id: string;
  readonly name: string;
  /** Where a person put it on the diagram. Absent: the diagram lays it out. */
  readonly position?: Position;
  readonly gates: readonly GateBlock[];
  readonly outcomes: readonly OutcomeBlock[];
}
export interface Stage extends StageShape, Block {}
/** Its id, name, position, gates and outcomes are read where they can be, to draw it by. */
export interface UnknownStage extends StageShape, UnknownBlock {}
export type StageBlock = Stage | UnknownStage;

export interface Position {
  readonly x: number;
  readonly y: number;
}

export interface Flow extends Kept {
  readonly schema: number;
  readonly name: string;
  /**
   * `legacy`: a description of what Staple does without a flow. Nothing executes it and a ticket
   * on it carries no flow state. Only Staple's default flow has it; a copy drops it.
   */
  readonly executes?: "legacy";
  /** The flow's own settings, described by `FLOW_FIELDS`. */
  readonly fields: Fields;
  readonly stages: readonly StageBlock[];
  /** Set when a newer schema wrote the flow: the whole of it is read-only and kept as written. */
  readonly raw?: string;
}
