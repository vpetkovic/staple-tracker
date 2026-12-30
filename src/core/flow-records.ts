/**
 * The replicated flow records (`design/sync.md`, "Flows"; workspace migration 040): their types,
 * their wire shape, and the one reader and writer of the flow tables. It imports nothing above
 * the database, because the sync appliers need it and sit under the journal that `flow-store.ts`
 * writes through.
 *
 * Each wire field is one column, named after it. `stored` is a flow's canonical text and is
 * handled as text everywhere: parsing it here and writing it again would lose the blocks this
 * build does not know.
 */
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { publishedEarlier } from "./cloud/flow-fold.js";
import { stmt } from "./db.js";
import { writeEventRow } from "./event-row.js";
import { FlowFormatError, parseFlow } from "./flows/stored-form.js";
import { flowVersionId } from "./flows/version-id.js";
import { StapleError } from "./types.js";
import { visibleSql } from "./visibility.js";

const id = z.string().min(1).max(512);
const text = z.string().max(16_384);
const instant = z.string().datetime({ offset: true });
const count = z.number().int().nonnegative().safe();
const object = z.record(z.string(), z.unknown());

export const FLOW_STAGE_KINDS = ["enter", "claim", "outcome", "refused", "move", "override", "release", "cap"] as const;
export const FLOW_PROPOSAL_DECISIONS = ["adopted", "published", "dismissed"] as const;
export const REVIEW_VERDICTS = ["pass", "changes"] as const;
/** The five answers to a review finding, as the findings rules name them. */
export const FINDING_DISPOSITIONS = ["fix-here", "blocker", "follow-up", "independent", "note-only"] as const;

/**
 * A review, a piece of evidence or a finding: who recorded it, where in the flow, and what `type`
 * says is in `data`. `data.process` and `data.sharedSession` are the rest of its stamp, beside
 * `session` (`SessionStamp`).
 */
const record = <T extends string, D extends z.ZodRawShape>(type: T, data: D) =>
  z.object({
    issueId: id,
    type: z.literal(type),
    flowId: id.nullable(),
    versionId: id.nullable(),
    stage: id.nullable(),
    round: count.nullable(),
    actor: id,
    session: id.nullable(),
    provider: id.nullable(),
    model: id.nullable(),
    data: z.object({ process: id.nullable().optional(), sharedSession: z.boolean().optional(), ...data }),
    at: instant,
  });

/** Each entity's wire payload. A create carries every field; an update only what it changes. */
export const FLOW_PAYLOADS = {
  flow: z.object({
    scope: z.object({ kind: z.enum(["issue", "kind", "workspace"]), id }).nullable(),
    /** `person`: a person's decision saved it, and only another replaces it. The author's name alone proves nothing. */
    /** `restored`: the older version a person brought back into it, whose stages are that version's own and not new ones under an old id. */
    draft: z.object({ stored: z.string().min(1), baseVersionId: id.nullable(), author: id, person: z.boolean(), savedAt: instant, restored: id.optional() }).nullable(),
    headVersionId: id.nullable(),
    protected: z.boolean(),
    settings: object.nullable(),
    retiredAt: instant.nullable(),
    createdBy: id,
    createdAt: instant,
    updatedAt: instant,
  }),
  flowVersion: z.object({
    flowId: id,
    versionId: id,
    number: count,
    stored: z.string().min(1),
    author: id,
    note: text.nullable(),
    publishedAt: instant,
  }),
  /** One time a version was put in effect. A version published again has another, and its row does not change. */
  flowPublication: z.object({ flowId: id, versionId: id, author: id, note: text, publishedAt: instant }),
  flowProposal: z.object({
    flowId: id,
    baseVersionId: id.nullable(),
    stored: z.string().min(1),
    note: text.nullable(),
    proposedBy: id,
    createdAt: instant,
    decision: z.object({ state: z.enum(FLOW_PROPOSAL_DECISIONS), by: id, at: instant, note: text.nullable() }).nullable(),
    updatedAt: instant,
  }),
  flowStage: z.object({
    issueId: id,
    flowId: id,
    versionId: id,
    stage: id,
    round: count,
    kind: z.enum(FLOW_STAGE_KINDS),
    outcome: id.nullable(),
    toStage: id.nullable(),
    stateVersion: count,
    actor: id,
    session: id.nullable(),
    gates: z.array(object).nullable(),
    conditions: z.array(object).nullable(),
    evidenceIds: z.array(id).nullable(),
    reviewIds: z.array(id).nullable(),
    note: text.nullable(),
    detail: object.nullable(),
    at: instant,
  }),
  flowRecord: z.discriminatedUnion("type", [
    record("review", { reviewer: id, verdict: z.enum(REVIEW_VERDICTS), findings: count, note: text.nullable() }),
    record("evidence", { command: text, exitCode: z.number().int().safe(), summary: text.nullable() }),
    record("finding", { reviewId: id, number: count, disposition: z.enum(FINDING_DISPOSITIONS), ticket: id.nullable(), note: text.nullable() }),
  ]),
};
export type FlowEntity = keyof typeof FLOW_PAYLOADS;
export type FlowPayload<E extends FlowEntity> = z.infer<(typeof FLOW_PAYLOADS)[E]>;

/** A payload read back from the wire, or a refusal naming the field that is wrong. `partial` for an update. */
export function parseFlowPayload<E extends FlowEntity>(entity: E, entityId: string, payload: unknown): FlowPayload<E>;
export function parseFlowPayload<E extends "flow" | "flowProposal">(entity: E, entityId: string, payload: unknown, partial: true): Partial<FlowPayload<E>>;
export function parseFlowPayload(entity: FlowEntity, entityId: string, payload: unknown, partial = false): unknown {
  const schema = partial && (entity === "flow" || entity === "flowProposal") ? FLOW_PAYLOADS[entity].partial() : FLOW_PAYLOADS[entity];
  const result = schema.safeParse(payload);
  if (!result.success) {
    const field = result.error.issues[0]?.path.join(".") || "payload";
    throw new StapleError("validation", `The ${entity} ${entityId} is missing "${field}" or holds a value for it that this build cannot read.`);
  }
  return result.data;
}

/** Whether a version is the one it says: its id is its text's hash, and its entity id names both it and its flow. */
export function versionMatches(entityId: string, version: FlowVersion): boolean {
  return flowVersionId(version.stored) === version.versionId && entityId === versionEntityId(version.flowId, version.versionId);
}

/** Every flow entity, each after what it names: the order a seed sends them in. */
export const FLOW_ENTITIES = Object.keys(FLOW_PAYLOADS) as FlowEntity[];
export const isFlowEntity = (entity: string): entity is FlowEntity => (FLOW_ENTITIES as string[]).includes(entity);

export type FlowVersion = FlowPayload<"flowVersion">;

// ------------------------------------------------------------------------ rows

interface Table {
  readonly table: string;
  readonly fields: readonly string[];
  /** Fields held as JSON text. */
  readonly json: readonly string[];
}

const fieldsOf = (shape: object): string[] => Object.keys(shape);
const TABLES: Readonly<Record<FlowEntity, Table>> = {
  flow: { table: "flows", fields: fieldsOf(FLOW_PAYLOADS.flow.shape), json: ["scope", "draft", "settings"] },
  flowVersion: { table: "flow_versions", fields: fieldsOf(FLOW_PAYLOADS.flowVersion.shape), json: [] },
  flowPublication: { table: "flow_publications", fields: fieldsOf(FLOW_PAYLOADS.flowPublication.shape), json: [] },
  flowProposal: { table: "flow_proposals", fields: fieldsOf(FLOW_PAYLOADS.flowProposal.shape), json: ["decision"] },
  flowStage: {
    table: "flow_stage_entries", fields: fieldsOf(FLOW_PAYLOADS.flowStage.shape),
    json: ["gates", "conditions", "evidenceIds", "reviewIds", "detail"],
  },
  flowRecord: { table: "flow_records", fields: fieldsOf(FLOW_PAYLOADS.flowRecord.options[0].shape), json: ["data"] },
};

const column = (field: string): string => field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** How SQL names one row by its entity id: a version by its flow and its id, everything else by UUID. */
const ROW_ID: Readonly<Record<FlowEntity, string>> = {
  flow: "id", flowVersion: "flow_id || '/' || version_id", flowPublication: "id", flowProposal: "id", flowStage: "id", flowRecord: "id",
};

export const versionEntityId = (flowId: string, versionId: string): string => `${flowId}/${versionId}`;

function encode(entity: FlowEntity, field: string, value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (TABLES[entity].json.includes(field)) return JSON.stringify(value);
  return typeof value === "boolean" ? Number(value) : (value as string | number);
}

function decode<E extends FlowEntity>(entity: E, row: Record<string, unknown>): FlowPayload<E> {
  const { fields, json } = TABLES[entity];
  return Object.fromEntries(fields.map((field) => {
    const held = row[column(field)];
    if (field === "protected") return [field, held === 1];
    return [field, typeof held === "string" && json.includes(field) ? JSON.parse(held) : held];
  })) as FlowPayload<E>;
}

/** A row by its entity id, as its wire payload; null when this device holds none. */
export function readFlowRow<E extends FlowEntity>(db: DatabaseSync, entity: E, entityId: string): FlowPayload<E> | null {
  const [where, params] = entity === "flowVersion"
    ? ["flow_id = ? AND version_id = ?", [entityId.slice(0, entityId.lastIndexOf("/")), entityId.slice(entityId.lastIndexOf("/") + 1)]]
    : ["id = ?", [entityId]];
  const row = stmt(db, `SELECT * FROM ${TABLES[entity].table} WHERE ${where}`).get(...params) as Record<string, unknown> | undefined;
  return row ? decode(entity, row) : null;
}

/** Every row of one entity with its entity id, oldest first. */
export function flowRows<E extends FlowEntity>(db: DatabaseSync, entity: E): Array<{ entityId: string; payload: FlowPayload<E> }> {
  const { table } = TABLES[entity];
  const at = entity === "flowVersion" || entity === "flowPublication" ? "published_at" : entity === "flow" || entity === "flowProposal" ? "created_at" : "at";
  return (stmt(db, `SELECT ${ROW_ID[entity]} AS entity_id, * FROM ${table} ORDER BY ${at}, entity_id`).all() as Array<Record<string, unknown>>)
    .map((row) => ({ entityId: row.entity_id as string, payload: decode(entity, row) }));
}

/** Who wrote a row last, and when. */
export function flowAuthor(payload: FlowPayload<FlowEntity>): { actor: string; at: string } {
  if ("publishedAt" in payload) return { actor: payload.author, at: payload.publishedAt };
  if ("proposedBy" in payload) return { actor: payload.decision?.by ?? payload.proposedBy, at: payload.updatedAt };
  return "createdBy" in payload ? { actor: payload.createdBy, at: payload.updatedAt } : { actor: payload.actor, at: payload.at };
}

export function countFlowRows(db: DatabaseSync, entity: FlowEntity): number {
  return (stmt(db, `SELECT COUNT(*) AS n FROM ${TABLES[entity].table}`).get() as { n: number }).n;
}

export function deleteFlowRow(db: DatabaseSync, entity: FlowEntity, entityId: string): boolean {
  return stmt(db, `DELETE FROM ${TABLES[entity].table} WHERE ${ROW_ID[entity]} = ?`).run(entityId).changes > 0;
}

export function insertFlowRow<E extends FlowEntity>(db: DatabaseSync, entity: E, entityId: string, payload: FlowPayload<E>): void {
  const { table, fields } = TABLES[entity];
  const keyed = entity === "flowVersion" ? [] : ["id"];
  const columns = [...keyed, ...fields.map(column)];
  stmt(db, `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
    .run(...keyed.map(() => entityId), ...fields.map((field) => encode(entity, field, (payload as Record<string, unknown>)[field])));
}

/**
 * Say on the ticket's timeline that a record was written, on the device that wrote it and on each
 * that applies it: keyed by the record, so it is said once, and dated by it. Its long texts stay on
 * the record.
 */
export function writeRecordEvent(db: DatabaseSync, recordId: string, record: FlowPayload<"flowRecord">, originDevice: string | null): void {
  const { identifier } = stmt(db, "SELECT identifier FROM issues WHERE id = ?").get(record.issueId) as { identifier: string };
  const { process: _process, sharedSession: _shared, command: _command, summary: _summary, note: _note, ...facts } = record.data as Record<string, unknown>;
  writeEventRow(db, {
    kind: `${record.type}_recorded`, issueId: record.issueId, actor: record.actor, payload: { identifier, recordId, ...facts },
    dedupKey: `flow_record:${recordId}`, createdAt: record.at, originDevice,
  });
}

/** Write the fields `change` names. */
export function updateFlowRow(db: DatabaseSync, entity: FlowEntity, entityId: string, change: Record<string, unknown>): void {
  const fields = TABLES[entity].fields.filter((field) => field in change);
  if (fields.length === 0) return;
  stmt(db, `UPDATE ${TABLES[entity].table} SET ${fields.map((field) => `${column(field)} = ?`).join(", ")} WHERE ${ROW_ID[entity]} = ?`)
    .run(...fields.map((field) => encode(entity, field, change[field])), entityId);
}

/** Whether two parsed payloads of one entity hold the same JSON, whatever order their keys are in. */
export function samePayload(a: object, b: object): boolean {
  const asStored = (payload: object): unknown => JSON.parse(JSON.stringify(payload));
  return isDeepStrictEqual(asStored(a), asStored(b));
}

/** Keep the earlier of two publications of one text (`flow-fold.ts`). Returns whether the row changed. */
export function settlePublication(db: DatabaseSync, held: FlowVersion, incoming: FlowVersion): boolean {
  if (!publishedEarlier(incoming, held)) return false;
  updateFlowRow(db, "flowVersion", versionEntityId(held.flowId, held.versionId), incoming);
  return true;
}

// ----------------------------------------------------------------------- reads

/** A flow and its name, which is the published version's, or the draft's while nothing is published. */
export type FlowView = FlowPayload<"flow"> & { readonly id: string; readonly name: string | null };

export function readFlow(db: DatabaseSync, flowId: string): FlowView | null {
  const flow = readFlowRow(db, "flow", flowId);
  if (flow === null) return null;
  const head = flow.headVersionId === null ? null : readFlowRow(db, "flowVersion", versionEntityId(flowId, flow.headVersionId));
  return { ...flow, id: flowId, name: flowNameIn(head?.stored ?? flow.draft?.stored) };
}

/**
 * Removed, or the issue it was set on is gone or voided: nothing follows it, points at it or writes
 * to it. The second is read off the issue and never written, so every device says the same, and
 * restoring a voided issue brings its flow back.
 */
export function isRetired(db: DatabaseSync, { retiredAt, scope }: Pick<FlowPayload<"flow">, "retiredAt" | "scope">): boolean {
  return retiredAt !== null || (scope?.kind === "issue" && stmt(db, `SELECT 1 FROM issues WHERE id = ? AND ${visibleSql(db)}`).get(scope.id) === undefined);
}

/** The name in a stored form; null when there is no text, or it is not a flow, which must not hide the others. */
export function flowNameIn(stored: string | undefined): string | null {
  if (stored === undefined) return null;
  try {
    return parseFlow(stored).name;
  } catch (error) {
    if (error instanceof FlowFormatError || error instanceof SyntaxError) return null;
    throw error;
  }
}

export function listFlows(db: DatabaseSync): FlowView[] {
  return flowRows(db, "flow").map(({ entityId }) => readFlow(db, entityId)!);
}

/**
 * A flow's versions, first to last, each with the number to show: its place among them. The
 * number a version carries is what its publisher counted, and two devices can count the same one.
 */
export function flowVersions(db: DatabaseSync, flowId: string): FlowVersion[] {
  return (stmt(db, "SELECT * FROM flow_versions WHERE flow_id = ? ORDER BY number, published_at, version_id").all(flowId) as Array<Record<string, unknown>>)
    .map((row, index) => ({ ...decode("flowVersion", row), number: index + 1 }));
}

/** {@link flowVersions} of several flows, in one statement. */
export function versionsOfFlows(db: DatabaseSync, flowIds: readonly string[]): Map<string, FlowVersion[]> {
  const rows = stmt(db, "SELECT * FROM flow_versions WHERE flow_id IN (SELECT value FROM json_each(?)) ORDER BY flow_id, number, published_at, version_id").all(JSON.stringify(flowIds)) as Array<Record<string, unknown>>;
  return new Map([...grouped(rows.map((row) => decode("flowVersion", row)), ({ flowId }) => flowId)].map(([id, versions]) => [id, versions.map((version, index) => ({ ...version, number: index + 1 }))]));
}

/** In the order they came, by what `key` says of each. */
export function grouped<T>(all: readonly T[], key: (each: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const each of all) {
    const group = groups.get(key(each));
    if (group) group.push(each);
    else groups.set(key(each), [each]);
  }
  return groups;
}

export type WithId<T> = T & { readonly id: string };

const listed = <E extends FlowEntity>(db: DatabaseSync, entity: E, where: string, param: string): Array<WithId<FlowPayload<E>>> =>
  (stmt(db, `SELECT * FROM ${TABLES[entity].table} WHERE ${where}`).all(param) as Array<Record<string, unknown>>)
    .map((row) => ({ id: row.id as string, ...decode(entity, row) }));

/** Each time one of a flow's versions was put in effect, newest first: the same order on every device. */
export const flowPublications = (db: DatabaseSync, flowId: string) => listed(db, "flowPublication", "flow_id = ? ORDER BY published_at DESC, id DESC", flowId);

export const flowProposals = (db: DatabaseSync, flowId: string) => listed(db, "flowProposal", "flow_id = ? ORDER BY created_at, id", flowId);

/** A ticket's stage history. `state_version` orders it: the clocks of two devices may not. */
export const stageHistory = (db: DatabaseSync, issueId: string) => listed(db, "flowStage", "issue_id = ? ORDER BY state_version, at, id", issueId);
/** {@link stageHistory} of several tickets, in one statement. */
export const stageHistories = (db: DatabaseSync, issueIds: readonly string[]) =>
  grouped(listed(db, "flowStage", "issue_id IN (SELECT value FROM json_each(?)) ORDER BY state_version, at, id", JSON.stringify(issueIds)), ({ issueId }) => issueId);

/**
 * One page of a ticket's records, oldest first: the newest `limit` before `end`, an exclusive
 * zero-based end that keeps earlier pages stable as records arrive. In one statement.
 */
export function flowRecordsPage(db: DatabaseSync, issueId: string, limit: number, end?: number): { records: Array<WithId<FlowPayload<"flowRecord">>>; total: number; before: number } {
  const rows = stmt(db, `WITH r AS (SELECT *, ROW_NUMBER() OVER (ORDER BY at, id) AS place, COUNT(*) OVER () AS total FROM flow_records WHERE issue_id = $issue)
      SELECT * FROM r WHERE place <= MIN($end, total) AND place > MIN($end, total) - $limit ORDER BY place`)
    .all({ $issue: issueId, $end: end ?? Number.MAX_SAFE_INTEGER, $limit: limit }) as Array<Record<string, unknown>>;
  return {
    records: rows.map((row) => ({ id: row.id as string, ...decode("flowRecord", row) })),
    total: Number(rows[0]?.total ?? 0), before: Math.max(0, Number(rows[0]?.place ?? 1) - 1),
  };
}

export const flowRecords = (db: DatabaseSync, issueId: string) => listed(db, "flowRecord", "issue_id = ? ORDER BY at, id", issueId);
/** Of several tickets, in one statement. */
export const flowRecordsOf = (db: DatabaseSync, issueIds: readonly string[]) => listed(db, "flowRecord", "issue_id IN (SELECT value FROM json_each(?)) ORDER BY at, id", JSON.stringify(issueIds));

/** A ticket's place in its flow. All null on a ticket that was never on one. */
export interface TicketFlowState {
  readonly flowId: string | null;
  readonly flowVersionId: string | null;
  readonly flowStage: string | null;
  readonly flowRound: number | null;
  readonly flowCapExtra: number | null;
  readonly flowStateVersion: number | null;
}

export function ticketFlowState(db: DatabaseSync, issueId: string): TicketFlowState | null {
  const held = ticketFlowUnit(db, issueId);
  if (held === null) return null;
  const { flowStatus: _, ...state } = held;
  return state;
}

/**
 * The state as it is sent and contested: with the status the ticket had when it reached the place.
 * Written by the journal (`mergeRowChanges`), once the mutation has left the status it leaves.
 */
export interface TicketFlowUnit extends TicketFlowState {
  readonly flowStatus: string | null;
}

/** The columns of an issue's row that hold it. */
export interface TicketFlowColumns {
  readonly flow_id: string | null;
  readonly flow_version_id: string | null;
  readonly flow_stage: string | null;
  readonly flow_round: number | null;
  readonly flow_cap_extra: number | null;
  readonly flow_state_version: number | null;
}

export const flowStateIn = (row: TicketFlowColumns): TicketFlowState => ({
  flowId: row.flow_id, flowVersionId: row.flow_version_id, flowStage: row.flow_stage, flowRound: row.flow_round, flowCapExtra: row.flow_cap_extra, flowStateVersion: row.flow_state_version,
});

export function ticketFlowUnit(db: DatabaseSync, issueId: string): TicketFlowUnit | null {
  const row = stmt(db, "SELECT flow_id, flow_version_id, flow_stage, flow_round, flow_cap_extra, flow_state_version, flow_status FROM issues WHERE id = ?").get(issueId) as
    (TicketFlowColumns & { flow_status: string | null }) | undefined;
  return row === undefined ? null : { ...flowStateIn(row), flowStatus: row.flow_status };
}

const ticketFlow = z.object({
  flowId: id.nullable(), flowVersionId: id.nullable(), flowStage: id.nullable(), flowRound: count.nullable(),
  flowCapExtra: count.nullable().default(null), flowStateVersion: count.nullable().default(null), flowStatus: id.nullable().default(null),
});
/** `value` as a ticket's flow state, or null when it names no whole place. */
export function ticketFlowFrom(value: unknown): TicketFlowUnit | null {
  const parsed = ticketFlow.safeParse(value);
  return parsed.success ? parsed.data : null;
}
