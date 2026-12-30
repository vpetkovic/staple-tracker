/**
 * Applying a remote operation to the local database.
 *
 * Contract: `design/sync.md`, "What synchronizes", "Deletion is a tombstone" and
 * "Ordering, cursors and epochs".
 *
 * ## Why this writes rows instead of calling the store
 *
 * The obvious implementation replays each operation through `WorkspaceStore` —
 * `issue.update` becomes `updateIssue`, and the domain rules run. It is wrong,
 * for three reasons that compound:
 *
 *   1. **The store validates intent, and this is not intent.** `createIssue`
 *      refuses a duplicate open title, `checkoutIssue` refuses a claim through
 *      unresolved blockers, `updateIssue` enforces the status-version CAS. Those
 *      guards exist to stop a human doing something incoherent *here and now*.
 *      An operation that already happened somewhere else is not a request; it is
 *      history, and history does not get a veto.
 *   2. **The store allocates.** `createIssue` consumes `meta.next_issue_number`,
 *      which *"never synchronizes: it is a local provisional allocator"*.
 *      Replaying a remote create through it would burn a local number for an
 *      issue that already has an identifier.
 *   3. **The store's signatures are patches, not rows.** There is no store method
 *      that sets `created_at`, and there should not be.
 *
 * So the fold happens here, mechanically, exactly as `worker/src/snapshot.ts`
 * folds it server-side — shallow-merge the payload's fields over the row — and
 * the two agree because they are the same rule written twice against the same
 * contract.
 *
 * ## Echo suppression is not this file's job
 *
 * Every write here runs inside {@link Journal.applyRemote}, which opens a
 * suppressed scope: the same domain write, journalling nothing. Without it the
 * device that applied an operation would journal its own copy, push it, the other
 * device would apply that and journal again, and the two would synchronize for
 * ever. The caller owns that; this file just writes rows.
 *
 * ## Unknown fields are preserved by not being understood
 *
 * A payload field with no column here is ignored on the way in and — because the
 * seam only ever journals what a local mutation changed — is never overwritten on
 * the way out. That is the weak half of *"Unknown fields are preserved, never
 * dropped"*: this build does not resurrect a newer build's field, but it also
 * cannot delete one, because it never writes a full row.
 */
import { normalizePaths } from "../ticket-paths.js";
import { coordinationPayload, typedEdges } from "./coordination-fields.js";
import { milestoneStreams, milestoneTables, reconcileStoredStreams, writeMilestoneCoordination, writeTypedEdges } from "./coordination.js";
import type { DatabaseSync } from "node:sqlite";
import { stmt, stmtBounded } from "../db.js";
import { renumberedRanks } from "../milestones.js";
import { criterionMarkFromValue, criterionMarkPosition, criterionMarkValue } from "../milestone-goal.js";
import { planLinkFromValue, planLinkIssue, writePlanLink } from "../plan-links.js";
import { planRowFromValue, planRowId, writePlanRow } from "../plan-rows.js";
import { planBlockerFromValue, planBlockerId, writePlanBlocker } from "../plan-blockers.js";
import { IDEA_KIND, isDraftIdentifier } from "../plan.js";
import { advanceIdeaNumber, isIdeaNumber } from "../idea-numbers.js";
import { writeCriterionMark } from "../milestone-marks.js";
import { rederiveSubtreeDepths } from "../tree-depth.js";
import { MAX_TREE_DEPTH } from "../types.js";
import {
  SETTING_DEFINITIONS,
  encodeStoredSetting,
  settingMetaKey,
  type SettingDefinition,
} from "../settings-registry.js";
import { aliasedIssueId, moveIdentifier, recordIdentifierMove } from "../identifier-moves.js";
import { ORIGIN_RELEASING_STATUSES, StapleError, holdsLiveOrigin, normalizeTitle, nowIso } from "../types.js";
import { type OwnRevision, holderYields, oweSettlement, ownClaimSeq, ownOriginClaimSeq, ownRevisionOf, ownRevisions, ownValueClaimSeq } from "./claims.js";
import { applyAttempt, applyAttemptTransition } from "./apply-attempts.js";
import { applyExternal } from "./apply-external.js";
import { applyVerdict } from "./apply-verdicts.js";
import { applyFlowEntity } from "./apply-flows.js";
import { TICKET_FLOW_FIELDS, isTicketFlowField, keepFlowVersion } from "./flow-fold.js";
import { isFlowEntity } from "../flow-records.js";
import { applyAttachment } from "./apply-attachments.js";
import { writeEventRow } from "../event-row.js";
import { placeRevision, sameRevision, summaryAt, writtenAs } from "./revision-placement.js";
import {
  isDefined,
  recordRemovalTarget,
  removalTarget,
  usableTarget,
  voidedTarget,
  type VocabularyEntity,
} from "../vocabulary-targets.js";
import type { RemoteOperation, SnapshotEntity } from "./wire.js";

/**
 * Thrown when an operation names a row that has not arrived yet.
 *
 * *"An operation whose referent does not exist yet is deferred to the end of the
 * page and retried once."* This is how the applier says so; the page loop in
 * `sync.ts` owns the deferral, because only it knows what else is in the page.
 */
export class ReferentMissing extends Error {
  constructor(
    readonly what: string,
    readonly referentKey?: string,
  ) {
    super(`referent not present yet: ${what}`);
    this.name = "ReferentMissing";
  }
}

// ------------------------------------------------------------ column mapping

type Encoding = "raw" | "json" | "bool";

export interface Column {
  readonly column: string;
  readonly encoding: Encoding;
}

function col(column: string, encoding: Encoding = "raw"): Column {
  return { column, encoding };
}

/**
 * The `issues` columns that travel, keyed by the payload name the seam uses.
 *
 * This is `design/sync.md`'s field inventory for `issues`, plus `checkoutAgent` and
 * `checkoutAt` — which travel, but *"never as a plain field write"*: they are the
 * projection of a lease. They are accepted here because the merged claim
 * operations already carry them as fields and refusing them would drop a claim
 * on the floor; when the lease lane lands, it projects onto the same two columns.
 */
export const ISSUE_FIELDS: Record<string, Column> = {
  identifier: col("identifier"),
  title: col("title"),
  normalizedTitle: col("normalized_title"),
  description: col("description"),
  status: col("status"),
  statusVersion: col("status_version"),
  priority: col("priority"),
  parentId: col("parent_id"),
  depth: col("depth"),
  assignee: col("assignee"),
  createdBy: col("created_by"),
  labels: col("labels", "json"),
  acceptanceCriteria: col("acceptance_criteria", "json"),
  blockParentUntilDone: col("block_parent_until_done", "bool"),
  unblockOwner: col("unblock_owner"),
  unblockAction: col("unblock_action"),
  originKind: col("origin_kind"),
  originId: col("origin_id"),
  idempotencyKey: col("idempotency_key"),
  estimatedSeconds: col("estimated_seconds"),
  kind: col("kind"),
  projectId: col("project_id"),
  gateState: col("gate_state"),
  gateOwner: col("gate_owner"),
  gateRequestedBy: col("gate_requested_by"),
  gateRequestedAt: col("gate_requested_at"),
  gateResolvedBy: col("gate_resolved_by"),
  gateResolvedAt: col("gate_resolved_at"),
  pickupHold: col("pickup_hold", "json"),
  paths: col("paths", "json"),
  source: col("source", "json"),
  gateRecalledBy: col("gate_recalled_by", "json"),
  gateReleased: col("gate_released", "bool"),
  startedAt: col("started_at"),
  // When the issue entered its current blocked cycle: written with the transition, and
  // travelling with it (`test/cloud-blocked-transition.test.ts`).
  blockedTransitionAt: col("blocked_transition_at"),
  completedAt: col("completed_at"),
  cancelledAt: col("cancelled_at"),
  checkoutAgent: col("checkout_agent"),
  checkoutAt: col("checkout_at"),
  createdAt: col("created_at"),
  updatedAt: col("updated_at"),
  // The status derivation last wrote, cleared by any other move (migration 017).
  derivedStatus: col("derived_status"),
  // The plan layer, meaningful on ideas and horizons only (migration 020, design/plan.md).
  planMaturity: col("plan_maturity"),
  planHorizonId: col("plan_horizon_id"),
  planStart: col("plan_start"),
  planTarget: col("plan_target"),
  planBaselineStart: col("plan_baseline_start"),
  planBaselineTarget: col("plan_baseline_target"),
  planRank: col("plan_rank"),
  planRunMode: col("plan_run_mode"),
  // Delivered outside the tracker: the person's mark (migration 021, design/plan.md).
  planDeliveredOn: col("plan_delivered_on"),
  // The branch the work lives on and the commit it was cut from (migration 024, ticket-branch.ts).
  branch: col("branch"),
  baseCommit: col("base_commit"),
  // The number a promoted idea keeps (migration 026, idea-numbers.ts).
  planIdeaNumber: col("plan_idea_number"),
  // The ticket number a ticket converted into an idea keeps (migration 028, design/plan.md).
  planTicketNumber: col("plan_ticket_number"),
  // An idea made more complete while raw: it reads exploring (migration 029, plan.ts `MATURITY_READ`).
  planExplored: col("plan_explored"),
  // The person archived the horizon: drawn in History, still a listed horizon (migration 041).
  planArchived: col("plan_archived"),
  // A voided record: when, by whom, why, with which subtree, and what a restore puts back (migration 039).
  voidedAt: col("voided_at"),
  voidedBy: col("voided_by"),
  voidReason: col("void_reason"),
  voidRoot: col("void_root"),
  voidPrior: col("void_prior", "json"),
  // How often its scaffold was undone, and whether the scaffold made it an epic (migration 039).
  scaffoldGeneration: col("scaffold_generation"),
  scaffoldPromoted: col("scaffold_promoted", "bool"),
  // The ticket's place in its flow (migration 040): written, sent and contested as one.
  flowId: col("flow_id"),
  flowVersionId: col("flow_version_id"),
  flowStage: col("flow_stage"),
  flowRound: col("flow_round"),
  flowCapExtra: col("flow_cap_extra"),
  flowStateVersion: col("flow_state_version"),
  flowStatus: col("flow_status"),
};

/** The issue fields of migration 039, all null until a record is voided or scaffolded. */
export const RETRACTION_ISSUE_FIELDS = [
  "voidedAt",
  "voidedBy",
  "voidReason",
  "voidRoot",
  "voidPrior",
  "scaffoldGeneration",
  "scaffoldPromoted",
] as const;

/**
 * The fields left out of an issue's `create` while they are null: the plan fields, null on
 * every issue that is not an idea or a horizon, the ticket branch, null until someone records
 * one, the retraction fields ({@link RETRACTION_ISSUE_FIELDS}), null on every record nobody
 * voided or scaffolded, and the flow state, null on a ticket that is on no flow. A task's create
 * carries exactly the fields it carried before they existed,
 * and an absent key on a create reads as null on the receiver, which is the value the column
 * defaults to.
 */
export const SPARSE_ISSUE_FIELDS: ReadonlySet<string> = new Set([
  "planMaturity",
  "planHorizonId",
  "planStart",
  "planTarget",
  "planBaselineStart",
  "planBaselineTarget",
  "planRank",
  "planRunMode",
  "planDeliveredOn",
  "branch",
  "baseCommit",
  "planIdeaNumber",
  "planTicketNumber",
  "planExplored",
  "planArchived",
  "pickupHold",
  "paths",
  "gateRecalledBy",
  "source",
  ...RETRACTION_ISSUE_FIELDS,
  ...TICKET_FLOW_FIELDS,
]);

export const COMMENT_FIELDS: Record<string, Column> = {
  issueId: col("issue_id"),
  author: col("author"),
  authorType: col("author_type"),
  body: col("body"),
  idempotencyKey: col("idempotency_key"),
  deletedAt: col("deleted_at"),
  // Who retracted it and why; `deletedAt` is what hides it (migration 039).
  retractedBy: col("retracted_by"),
  retractionReason: col("retraction_reason"),
  createdAt: col("created_at"),
};

/** The comment fields a create leaves out while they are null, as {@link SPARSE_ISSUE_FIELDS} are. */
export const SPARSE_COMMENT_FIELDS: ReadonlySet<string> = new Set(["retractedBy", "retractionReason"]);

/** One field of a {@link MarkedUnit}, by its payload key. */
export interface UnitField extends Column {
  readonly key: string;
}

/**
 * A retraction's mark and what describes it (migration 039): one unit, whole wherever it goes.
 *
 * A record is voided by `voided_at` and a comment retracted by `deleted_at`. The `companions`
 * say who, why, with which subtree and what to put back: about THAT mark, and nothing without
 * it. So an operation that names the mark names every companion (`completeMark`, `journal.ts`),
 * a receiver reads one it does not name as null (`wholeMark`, below), a conflict on the mark
 * withholds and releases them all (`conflicts.ts`), and a rewind clears or keeps them together
 * (`rewind.ts`). Sent field by field, a second void by the same person carried a new reason and
 * no name, and landed under whoever's void the receiver held.
 *
 * A `rider` has a life of its own, and belongs to the unit only in an operation that names the
 * mark: a void cancels the ticket, so two offline voids disagree about `cancelled_at` too, and
 * that is not a second question.
 */
export interface MarkedUnit {
  readonly mark: UnitField;
  readonly companions: readonly UnitField[];
  readonly riders: readonly UnitField[];
}

const unitOf = (fields: Record<string, Column>, mark: string, companions: readonly string[], riders: readonly string[]): MarkedUnit => {
  const field = (key: string): UnitField => ({ key, ...fields[key]! });
  return { mark: field(mark), companions: companions.map(field), riders: riders.map(field) };
};

/** Only a contested status decides these fields. Two checkouts at the same status can still disagree. */
export const STATUS_UNIT = unitOf(ISSUE_FIELDS, "status", [], ["completedAt", "checkoutAgent", "checkoutAt"]);

/** The units, by the entity that holds them. */
export const MARKED_UNITS: Readonly<Partial<Record<string, MarkedUnit>>> = {
  issue: unitOf(ISSUE_FIELDS, "voidedAt", ["voidedBy", "voidReason", "voidRoot", "voidPrior"], ["cancelledAt"]),
  comment: unitOf(COMMENT_FIELDS, "deletedAt", ["retractedBy", "retractionReason"], []),
};

export const PROJECT_FIELDS: Record<string, Column> = {
  slug: col("slug"),
  name: col("name"),
  kind: col("kind"),
  sourceKind: col("source_kind"),
  source: col("source"),
  createdAt: col("created_at"),
  updatedAt: col("updated_at"),
};

/** A milestone's own row: its dates and when it last changed. `members_revision` is local. */
export const MILESTONE_FIELDS: Record<string, Column> = {
  targetDate: col("target_date"),
  startDate: col("start_date"),
  updatedAt: col("updated_at"),
};

/**
 * The issue columns computed from other synchronized columns: `normalized_title` from
 * `title`, `depth` from the parent's depth. Never part of a change a device journals —
 * no provenance, never contested — and never read from an operation by this build: the
 * applier computes them from what it wrote (`design/sync.md`, "Derived columns").
 */
export const DERIVED_ISSUE_FIELDS: ReadonlySet<string> = new Set(["normalizedTitle", "depth"]);
const DERIVED_ISSUE_COLUMNS: ReadonlySet<string> = new Set(["normalized_title", "depth"]);

/**
 * The payload keys the applier understands for each table.
 *
 * Exported because `test/sync-issue-field-coverage.test.ts` checks the seam's
 * `issue.create` payload against the `issues` schema THROUGH this map: a payload
 * key the applier cannot place is not coverage, it is a field that would be
 * dropped on arrival.
 */
export const ISSUE_COLUMNS: Record<string, Column> = withColumnAliases(ISSUE_FIELDS);
/**
 * Also exported for `conflicts.ts`, which has to answer "do these two payload
 * keys name the same thing" before it can say whether two devices contested one
 * field. The seam journals `title` on a create and `normalized_title` on an
 * update, so that question is only answerable through this map — and a second
 * copy of it in the conflict module would drift the first time a column is
 * added, and drift silently, into missed conflicts.
 */
export const COMMENT_COLUMNS: Record<string, Column> = withColumnAliases(COMMENT_FIELDS);
export const PROJECT_COLUMNS: Record<string, Column> = withColumnAliases(PROJECT_FIELDS);

/**
 * Accept a column's own name as well as the camelCase payload key.
 *
 * DIVERGENCE, and one that has to be absorbed rather than argued with: the
 * mutation seam journals TWO naming conventions for the same table.
 * `createIssue` declares `{ estimatedSeconds, acceptanceCriteria, … }`, while
 * `updateIssue` declares `{ ...next }` where `next` is the SQL patch it is about
 * to run — so its keys are `estimated_seconds`, `acceptance_criteria`,
 * `normalized_title`. `design/sync.md` names the fields in its inventory as
 * columns and gives its envelope example single-word fields, so it settles
 * nothing either.
 *
 * Both are accepted here. Not out of tolerance for ambiguity, but because a
 * receiver that understood only one of them would silently drop half the updates
 * in the fleet — and because once operations exist in a log stamped with one
 * spelling, a receiver has to keep understanding it whatever the emitter does
 * next. Unifying the emitter is a separate, additive change; this is what makes
 * that change safe to land later.
 */
function withColumnAliases(columns: Record<string, Column>): Record<string, Column> {
  const out: Record<string, Column> = { ...columns };
  for (const mapped of Object.values(columns)) {
    if (!(mapped.column in out)) out[mapped.column] = mapped;
  }
  return out;
}

function encode(value: unknown, encoding: Encoding): unknown {
  if (encoding === "bool") {
    if (value === null || value === undefined) return null;
    return value ? 1 : 0;
  }
  if (encoding === "json") {
    if (value === null || value === undefined) return null;
    return typeof value === "string" ? value : JSON.stringify(value);
  }
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value !== null && typeof value === "object") return JSON.stringify(value);
  return value as never;
}

export function decodeColumn(value: unknown, encoding: Encoding): unknown {
  if (value === null || value === undefined) return null;
  if (encoding === "bool") return Number(value) !== 0;
  if (encoding === "json" && typeof value === "string") {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  }
  return value;
}

/**
 * A row as the `create` payload that would reproduce it — the inverse of {@link project}.
 *
 * Exported for the seed (`seed.ts`), which uploads rows that were written while nothing
 * was journaling. Built from the same field maps the applier reads, so every column a
 * receiver can place is carried and no column a receiver would drop is invented; a
 * payload key the applier had no column for would be a field that silently never
 * arrived, which is the failure `test/sync-issue-field-coverage.test.ts` exists to
 * catch for the seam's own creates.
 *
 * Keys are the camelCase payload names, never the column aliases, because that is the
 * spelling `createIssue` journals and the one the fold's provenance is keyed by.
 */
export function payloadFromRow(
  table: "issues" | "comments" | "projects",
  row: Record<string, unknown>,
): Record<string, unknown> {
  const fields = table === "issues" ? ISSUE_FIELDS : table === "comments" ? COMMENT_FIELDS : PROJECT_FIELDS;
  const sparse = table === "issues" ? SPARSE_ISSUE_FIELDS : table === "comments" ? SPARSE_COMMENT_FIELDS : null;
  const payload: Record<string, unknown> = {};
  // A ticket's flow state goes whole or not at all: left out, a cleared field reads as untouched.
  const onFlow = table === "issues" && TICKET_FLOW_FIELDS.some((field) => (row[ISSUE_FIELDS[field]!.column] ?? null) !== null);
  for (const [key, mapped] of Object.entries(fields)) {
    if (!(mapped.column in row)) continue;
    if (sparse?.has(key) === true && row[mapped.column] === null && !(onFlow && isTicketFlowField(key))) continue;
    payload[key] = decodeColumn(row[mapped.column], mapped.encoding);
  }
  return payload;
}

/**
 * A queued issue operation's payload with every column it names re-read from the row as
 * it stands now, or null when the issue is gone.
 *
 * For `sync.ts`, and only for an operation that provably never landed: one larger than
 * the service accepts, which the service refuses every time. Rebuilding THAT is safe —
 * nothing has been told its contents — and it is how an issue someone has since edited
 * below the limit gets sent. Keys with no column (`blockedBy`) are kept as queued.
 */
export function refreshedIssuePayload(
  db: DatabaseSync,
  issueId: string,
  payload: Record<string, unknown>,
): Record<string, unknown> | null {
  const row = stmt(db, "SELECT * FROM issues WHERE id = ?").get(issueId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    const mapped = ISSUE_COLUMNS[key];
    out[key] = mapped && mapped.column in row ? decodeColumn(row[mapped.column], mapped.encoding) : value;
  }
  return out;
}

/**
 * A payload naming one field in both spellings, with the column's spelling kept.
 *
 * Only a restored create from before one spelling carries both (`oneSpelling` in
 * `journal.ts`): an older build journaled a create by field name and every later edit by
 * column, the service's fold kept both keys, and a backup and every epoch restored from it
 * holds both with no history to say which came last. The column's is the edit — only an
 * edit ever wrote that spelling — so it is the later value, and it wins wherever such a
 * payload is read: here, in the snapshot applier (`latestSpelling`), in the service's fold
 * and in the tail fold (`worker/src/fold.ts`, `tail-fold.ts`).
 */
export function columnSpellingWins(payload: Record<string, unknown>): Record<string, unknown> {
  let out: Record<string, unknown> | null = null;
  for (const key of Object.keys(payload)) {
    if (!key.includes("_")) continue;
    const camel = key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
    if (camel === key || !(camel in payload)) continue;
    out ??= { ...payload };
    delete out[camel];
  }
  return out ?? payload;
}

/** Map a payload onto `(column, value)` pairs, dropping fields with no column. */
function project(
  payload: Record<string, unknown>,
  columns: Record<string, Column>,
): Array<[string, unknown]> {
  const pairs: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(columnSpellingWins(payload))) {
    const mapped = columns[key];
    if (!mapped) continue;
    pairs.push([mapped.column, encode(value, mapped.encoding)]);
  }
  return pairs;
}

/**
 * A write of a mark writes its whole unit: a companion the payload does not name is null. A
 * create leaves out what is null, and a snapshot's state is a create's.
 */
function wholeMark(entity: string, pairs: Array<[string, unknown]>): Array<[string, unknown]> {
  const unit = MARKED_UNITS[entity];
  const named = new Set(pairs.map(([column]) => column));
  if (unit === undefined || !named.has(unit.mark.column)) return pairs;
  return [...pairs, ...unit.companions.filter(({ column }) => !named.has(column)).map(({ column }): [string, unknown] => [column, null])];
}

// ------------------------------------------------------------------ the call

export interface ApplyInput {
  readonly entity: string;
  readonly entityId: string;
  readonly verb: string;
  readonly payload: Record<string, unknown>;
  /** The originating actor, for columns the payload does not name. */
  readonly actor: string | null;
  /** The originating device, recorded on a tombstone. */
  readonly deviceId: string | null;
  /** Client timestamp, used only where a NOT NULL column has nothing better. */
  readonly at: string;
  /** The operation id, recorded on a tombstone. Null for a snapshot entity. */
  readonly opId: string | null;
  /**
   * Where the claims this input makes sit in the log: the operation's seq in the ordered
   * tail, the create's seq for a snapshot entity. Null for a local apply — a conflict
   * resolution on this device — which is a decision and yields to no earlier claim.
   * See `claims.ts`.
   */
  readonly seq?: number | null;
  /** A snapshot entity's per-field write seqs, for a field some later operation set. */
  readonly fieldSeqs?: Readonly<Record<string, number>>;
  /**
   * True when `at` and `actor` are a GENUINE create's own: a `create` operation a device
   * made, or a snapshot entity whose fold names its create's time. Not a restore's — a
   * `restore:<id>` actor, or a snapshot of a create a restore staged, which the fold gives
   * no time (`worker/src/fold.ts`) — and not a moment of hydration.
   */
  readonly atIsCreate?: boolean;
  /**
   * For a snapshot entity, the time of the last write the fold records for it — what a device
   * reading that write in the tail used for a time the payload does not carry, where `at` is
   * the create's (`applyMilestone`).
   */
  readonly lastWriteAt?: string | null;
  /**
   * For a snapshot entity, the read it is part of: where the log settled what it names, and
   * what the read has placed so far (`applyDocumentRevision`). Absent for an operation.
   */
  readonly read?: SnapshotRead;
}

/** A snapshot read: its ledger ids' prefix (`snapshotOpId`, `hydrate.ts`) and its cutoff seq. */
export interface SnapshotRead {
  readonly prefix: string;
  readonly cutoff: number;
}

function restoreActor(actor: string | null | undefined): boolean {
  return typeof actor === "string" && actor.startsWith("restore:");
}

/**
 * The time and author an older build's comment or revision is canonically written with.
 *
 * A payload from before 0c12bb9 carries no `createdAt` (and a revision's no `author`), so
 * those are the create's: its envelope time and its actor, when the create is a genuine
 * device operation. Every device converges on them — the one that wrote it too, whose
 * store read the clock a millisecond before its journal did, and whose row the applier
 * catch-up re-dates once. When the only create is one a restore staged, there is no true
 * time or author to converge on, and a row this device holds keeps its own
 * (`design/sync.md`, "A restore's own actor and instant are never a create's").
 */
function canonicalCreate(input: ApplyInput): { at: string; actor: string | null } | null {
  if (input.verb !== "create" || input.atIsCreate !== true) return null;
  return { at: input.at, actor: input.actor };
}

/** The log position of this input's claim on any of `fields`. */
function claimSeqOf(input: ApplyInput, fields: readonly string[]): number | null {
  const bySeq = fields.map((field) => input.fieldSeqs?.[field]).filter((seq): seq is number => typeof seq === "number");
  if (bySeq.length > 0) return Math.max(...bySeq);
  return input.seq ?? null;
}

export function operationToInput(op: RemoteOperation): ApplyInput {
  return {
    entity: op.entity,
    entityId: op.entityId,
    verb: op.verb,
    payload: op.payload,
    // The empty string is how a null actor crosses the wire — see `wire.ts`.
    actor: op.actor === "" ? null : op.actor,
    deviceId: op.deviceId,
    at: op.createdAt,
    opId: op.opId,
    seq: op.seq,
    atIsCreate: op.verb === "create" && !restoreActor(op.actor),
  };
}

/**
 * A folded snapshot entity is an apply with the verb the server folded it to.
 *
 * The verb is taken from the wire rather than derived here, and that is the whole
 * point of this function. Deriving it — `deletedAt === null ? "create" : "delete"`,
 * as this once did — silently loses the one verb a fold cannot express as a merge:
 * `replace`, the ordered-collection verb. A queue plan and a milestone's membership
 * both fold to a `replace`, so a device hydrating from a snapshot was handed them
 * under a verb that meant something else, applied neither, and reported success.
 *
 * With the verb carried, this `ApplyInput` is field-for-field the same record
 * `operationToInput` builds when the identical operation arrives in the ordered
 * tail, and both go through the identical handler. Two paths, one shape.
 *
 * The `version` the server reports becomes the local entity version, which is what
 * makes the first post-bootstrap local mutation carry a `baseVersion` that means
 * something.
 */
/**
 * A snapshot entity's state with one spelling of each field: the one written last.
 *
 * A Worker from before this build folded `updatedAt` and `updated_at` as two keys, and
 * applying both in key order let the stale one win (`oneSpelling` in `journal.ts`). Which
 * is later is in the provenance: the write's seq, else its time; a key only a create set
 * is older than any written after it.
 */
function latestSpelling(entity: SnapshotEntity): Record<string, unknown> {
  const state = { ...entity.state };
  const writes = (entity.fieldWrites ?? {}) as Record<string, { seq?: number; at?: string }>;
  const rank = (key: string): [number, string] => [writes[key]?.seq ?? -1, writes[key]?.at ?? ""];
  for (const key of Object.keys(entity.state)) {
    if (!key.includes("_")) continue;
    const camel = key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
    if (!(camel in state) || !(key in state)) continue;
    const [snakeSeq, snakeAt] = rank(key);
    const [camelSeq, camelAt] = rank(camel);
    // With no history to tell them apart — a restored create — the column's spelling is the
    // edit, and the later value (`columnSpellingWins`).
    const snakeLater = snakeSeq !== camelSeq ? snakeSeq > camelSeq : snakeAt !== camelAt ? snakeAt > camelAt : true;
    delete state[snakeLater ? camel : key];
  }
  return state;
}

/** The milestone fields whose write dates its `milestone_meta` row (`applyMilestone`). */
const DATES_MILESTONE = new Set(["members", "targetDate", "target_date", "startDate", "start_date"]);

/**
 * A milestone's `updatedAt` as the fold holds it, unless a later write of its dates or members did
 * not carry one — an older build's, which a device reading the tail dates by the write's own time.
 * Then it goes, and `applyMilestone` takes that write's time (`lastWriteAt`) as the tail did. A
 * later write of anything else (a mark on a ticket that was a milestone, an idea's link) leaves
 * the row alone in the tail, so it leaves the time alone here.
 */
function currentUpdatedAt(entity: SnapshotEntity, payload: Record<string, unknown>): Record<string, unknown> {
  if (entity.entity !== "milestone") return payload;
  const writes = Object.entries(entity.fieldWrites ?? {}).filter(([field]) => DATES_MILESTONE.has(field));
  const seqOf = (field: string): number | null => {
    const seq = entity.fieldWrites?.[field]?.seq;
    return typeof seq === "number" ? seq : null;
  };
  const carried = seqOf("updatedAt") ?? seqOf("updated_at") ?? (typeof entity.createdSeq === "number" ? entity.createdSeq : null);
  const last = writes.reduce((highest, [, write]) => (typeof write.seq === "number" ? Math.max(highest, write.seq) : highest), -1);
  if (carried === null || last <= carried) return payload;
  const { updatedAt: _stale, updated_at: _staleColumn, ...rest } = payload;
  return rest;
}

/** The time of the latest write the fold records for an entity, or for `only` these fields: highest seq, else latest time. */
function lastWriteAt(entity: SnapshotEntity, only?: ReadonlySet<string>): string | null {
  let best: { seq: number; at: string } | null = null;
  for (const [field, write] of Object.entries(entity.fieldWrites ?? {})) {
    if (typeof write.at !== "string" || (only !== undefined && !only.has(field))) continue;
    const seq = typeof write.seq === "number" ? write.seq : -1;
    if (best === null || seq > best.seq || (seq === best.seq && write.at > best.at)) best = { seq, at: write.at };
  }
  return best?.at ?? null;
}

export function snapshotToInput(entity: SnapshotEntity, at: string): ApplyInput {
  const fieldSeqs: Record<string, number> = {};
  for (const [field, write] of Object.entries(entity.fieldWrites ?? {})) {
    if (typeof write.seq === "number") fieldSeqs[field] = write.seq;
  }
  return {
    entity: entity.entity,
    entityId: entity.entityId,
    verb: entity.verb,
    payload: currentUpdatedAt(entity, latestSpelling(entity)),
    // The create's actor, when the service sent it: the author a device reading that
    // create in the tail would give a revision or comment whose payload names none.
    actor: typeof entity.createdBy === "string" && entity.createdBy !== "" ? entity.createdBy : null,
    deviceId: null,
    /**
     * The time of the entity's own create when the service sent it, which is the time a
     * device reading that create in the ordered tail uses for every column the payload
     * does not carry — a comment or revision written before its payload carried its own
     * `createdAt`, above all. An entity the log holds no create of — a milestone's dates
     * and members, the plan — takes the time of its last write, which is what a device
     * reading that write in the tail used; never the moment of hydration, which no other
     * device shares. That only for a tombstone, whose time is when this device learned of
     * the delete, and for an older Worker that sends neither.
     */
    at: entity.verb === "delete" ? at : typeof entity.createdAt === "string" ? entity.createdAt : (lastWriteAt(entity) ?? at),
    opId: null,
    seq: typeof entity.createdSeq === "number" ? entity.createdSeq : null,
    fieldSeqs,
    atIsCreate: entity.verb !== "delete" && typeof entity.createdAt === "string",
    lastWriteAt: (entity.entity === "milestone" ? lastWriteAt(entity, DATES_MILESTONE) : null) ?? lastWriteAt(entity),
  };
}

/**
 * Write one operation's effect. Returns false when it was a deliberate no-op.
 *
 * MUST be called inside a transaction, and in practice inside
 * `Journal.applyRemote`. It does not open one: a page applies as one transaction,
 * *"and idempotent: every applied `opId` is recorded, and a re-delivered
 * operation is a no-op."*
 */
export function applyToDatabase(db: DatabaseSync, input: ApplyInput): boolean {
  /**
   * The tombstone wins regardless of arrival order, which is what makes
   * convergence order-independent. Checked before anything is written, and for
   * every verb except `delete` itself — a redelivered delete is idempotent.
   */
  if (input.verb !== "delete" && isTombstoned(db, input.entity, input.entityId)) {
    /**
     * Except a `create`: somebody decided, after the delete, that the entity exists again —
     * a status removed and added back, a setting reset and set. The service's fold makes
     * the same exception (`worker/src/fold.ts`), so a device reading the ordered tail and a
     * device hydrating from the snapshot agree about it; the tombstone still turns away
     * every late update.
     */
    if (input.verb !== "create") return false;
    stmt(db, "DELETE FROM sync_tombstones WHERE entity = ? AND entity_id = ?").run(input.entity, input.entityId);
  }

  switch (input.entity) {
    case "issue":
      return applyIssue(db, { ...input, payload: coordinationPayload("issue", input.entityId, input.payload) });
    case "comment":
      return applyComment(db, input);
    case "documentRevision":
      return applyDocumentRevision(db, input);
    case "document":
      return applyDocument(db, input);
    case "relation":
      return applyRelation(db, input);
    case "project":
      return applyProject(db, input);
    case "status":
      return settingsMoved(db, applyVocabulary(db, input, "workspace_statuses"));
    case "kind":
      return settingsMoved(db, applyVocabulary(db, input, "workspace_kinds"));
    case "setting":
      return settingsMoved(db, applySetting(db, input));
    case "milestone":
      return applyMilestone(db, input);
    case "queue":
      return applyQueue(db, input);
    case "lease":
      return applyLease(db, input);
    case "attempt":
      return applyAttempt(db, input);
    case "attemptTransition":
      return applyAttemptTransition(db, input);
    case "externalResource":
    case "externalLink":
    case "externalStack":
      return applyExternal(db, input);
    case "attachment":
      return applyAttachment(db, input);
    case "verdict":
      return applyVerdict(db, input);
    case "conflict":
      /**
       * Not applied by this build, and not an error either.
       *
       * Leases belong to the distributed-claim lane and nothing here journals
       * one yet. A `conflict` operation IS journaled now, but it is routed in
       * `sync.ts` to `applyConflictOperation` before it reaches this switch —
       * it settles a record rather than folding fields onto a row, so it has no
       * business in a function whose whole job is the fold. Reaching this branch
       * with either is a no-op rather than a throw so that a newer device
       * pushing one cannot stall an older device's whole page.
       */
      return false;
    default:
      if (isFlowEntity(input.entity)) return applyFlowEntity(db, { ...input, entity: input.entity });
      throw new StapleError(
        "validation",
        `Operation names entity "${input.entity}", which this build does not know. ` +
          `Upgrade staple; nothing was applied.`,
      );
  }
}

// ------------------------------------------------------------------ entities

/**
 * A removal's target, recorded, and every issue still holding what it removes moved there.
 *
 * The issues the removing device held were moved by it, each its own operation. What is
 * left is what it could not see: an issue another device moved into it concurrently. It
 * goes where the removal says (`vocabulary-targets.ts`) — on every device, so none holds a
 * status or kind it does not define — and when that move was this device's own, this
 * device journals where it went, so the log agrees.
 */
function moveOffRemoved(db: DatabaseSync, input: ApplyInput, entity: VocabularyEntity): void {
  const row = stmt(db, `SELECT ${entity === "status" ? "category" : "NULL AS category"} FROM ${entity === "status" ? "workspace_statuses" : "workspace_kinds"} WHERE id = ?`).get(input.entityId) as
    | { category: string | null }
    | undefined;
  const category = row?.category ?? (typeof input.payload.category === "string" ? input.payload.category : null);
  const named = typeof input.payload.migrateTo === "string" ? input.payload.migrateTo : null;
  const held = removalTarget(db, entity, input.entityId);
  const to = usableTarget(db, entity, input.entityId, named ?? held?.to ?? null, category);
  if (to === null) return;
  recordRemovalTarget(db, entity, input.entityId, to, false);
  const column = entity === "status" ? "status" : "kind";
  const holding = stmt(db, `SELECT id, voided_at IS NOT NULL AND kind <> 'idea' AS voided FROM issues WHERE ${column} = ?`).all(input.entityId) as Array<{ id: string; voided: number }>;
  // A voided ticket was put in a cancelled status by its void, and stays in one.
  const voidedTo = entity === "status" && (category === null || category === "cancelled") ? voidedTarget(db, input.entityId, to) : to;
  for (const issue of holding) {
    stmt(db, `UPDATE issues SET ${column} = ? WHERE id = ?`).run(issue.voided === 1 ? voidedTo : to, issue.id);
    if (held?.own === true || ownClaimSeq(db, "issue", issue.id, [column]) !== null) {
      oweSettlement(db, { entity: "issue", entityId: issue.id, field: column, from: input.entityId });
    }
  }
}

/**
 * An issue write naming a status or kind this database has removed goes where the removal
 * said instead — the other half of {@link moveOffRemoved}, for a move that arrives after
 * the removal. When the removal was this device's, it journals where the issue went.
 */
function redirectRemoved(db: DatabaseSync, input: ApplyInput, pairs: Array<[string, unknown]>): void {
  for (const [index, [column, value]] of pairs.entries()) {
    if ((column !== "status" && column !== "kind") || typeof value !== "string") continue;
    const entity: VocabularyEntity = column;
    if (isDefined(db, entity, value)) continue;
    const removed = removalTarget(db, entity, value);
    if (removed === null) continue;
    let to = usableTarget(db, entity, value, removed.to, null);
    if (to === null) continue;
    // A void moves what it takes to a cancelled status, so where its status went is one as well.
    if (column === "status" && pairs.some(([name, at]) => name === "voided_at" && at !== null)) to = voidedTarget(db, value, to);
    pairs[index] = [column, to];
    if (removed.own) oweSettlement(db, { entity: "issue", entityId: input.entityId, field: column, from: value });
  }
}

/**
 * The vocabulary or a setting changed under the store, so the revision its memo keys on
 * moves (`WorkspaceStore.settings`, `meta.settings_revision`).
 *
 * The store bumps it on every change it makes itself; the applier did not, so a store on
 * the same database — a UI or MCP server, or the command that just synced — went on
 * serving the vocabulary from before the sync. Placing an entry then read the old numbers
 * behind the order and put it first instead of last (`test/cloud-vocabulary-sort-order.test.ts`).
 */
export function settingsMoved(db: DatabaseSync, applied: boolean): boolean {
  stmt(db, 
    `INSERT INTO meta (key, value) VALUES ('settings_revision', '1')
     ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(meta.value AS INTEGER) + 1 AS TEXT)`,
  ).run();
  return applied;
}

/**
 * What an issue operation may say about who wrote its status (`derived_status`, migration 017).
 *
 * A `derivedStatus` that is not the status the row will hold is dropped: it names a status
 * derivation wrote once, and the row has since moved on, so taking it would claim for
 * derivation a status somebody else set. (The schema's trigger would null it too; dropping it
 * here keeps a stale value from being written at all.)
 *
 * A derived move from a build before 017 carries its `derived` marker and its `status` but no
 * `derivedStatus`. It is still derivation's write, so the row says so, as it would have had
 * the sender known the column; left as it was, the trigger would clear it.
 */
function settleDerivedStatus(db: DatabaseSync, entityId: string, payload: Record<string, unknown>, pairs: Array<[string, unknown]>): void {
  const statusPair = pairs.find(([column]) => column === "status");
  const held = stmt(db, "SELECT status FROM issues WHERE id = ?").get(entityId) as { status: string } | undefined;
  const resulting = statusPair !== undefined ? statusPair[1] : (held?.status ?? null);
  const index = pairs.findIndex(([column]) => column === "derived_status");
  if (index >= 0) {
    const value = pairs[index]![1];
    if (value !== null && value !== resulting) pairs.splice(index, 1);
    return;
  }
  if (typeof payload.derived === "string" && statusPair !== undefined && typeof statusPair[1] === "string") {
    pairs.push(["derived_status", statusPair[1]]);
  }
}

function applyIssue(db: DatabaseSync, input: ApplyInput): boolean {
  if (input.verb === "delete") return tombstone(db, input, "issues", "id");

  const payload =
    "flowStateVersion" in input.payload
      ? keepFlowVersion((stmt(db, "SELECT flow_state_version AS held FROM issues WHERE id = ?").get(input.entityId) as { held: number | null } | undefined)?.held, input.payload)
      : input.payload;
  // A derived column is computed here from what is written, never taken from the operation.
  const pairs = wholeMark("issue", project(payload, ISSUE_COLUMNS)).filter(([column]) => !DERIVED_ISSUE_COLUMNS.has(column));
  redirectRemoved(db, input, pairs);
  settleDerivedStatus(db, input.entityId, payload, pairs);
  keepHighestGeneration(db, input, pairs);

  const exists = stmt(db, "SELECT 1 AS hit FROM issues WHERE id = ?").get(input.entityId) as
    | { hit: number }
    | undefined;

  /**
   * A parent that has not arrived is a deferral, not a failure. `parent_id`
   * carries `REFERENCES issues(id)`, so writing it early is a constraint error
   * with a message about SQLite rather than about ordering.
   */
  const parentId = payload.parentId;
  if (typeof parentId === "string" && !issueExists(db, parentId)) {
    throw new ReferentMissing(`issue ${parentId} (parent of ${input.entityId})`, `issue ${parentId}`);
  }

  if (!exists) {
    insertIssue(db, input, pairs);
    /**
     * A child created to block its parent until done adds that one edge to the parent's set,
     * merged into whatever the parent holds: an addition, never a replacement, so a child made
     * offline elsewhere keeps its edge. Dated at the child's create, by its author. A blocker
     * finding adds its edge to its scope's set the same way.
     */
    const edges = createdEdgesOf(db, input);
    for (const edge of edges.targets) {
      stmt(db, 
        `INSERT OR IGNORE INTO relations (blocker_id, blocked_id, type, created_by, created_at) VALUES (?, ?, 'blocks', ?, ?)`,
      ).run(input.entityId, edge, edges.createdBy, edges.createdAt);
    }
  } else if (input.verb === "create" && typeof input.seq === "number") {
    keepChildEdgeAgainstEarlierSet(db, input);
  }
  if (exists && pairs.length > 0) {
    const before = identifierOf(db, input.entityId);
    displaceIdentifierHolder(db, input, pairs);
    const values = new Map(pairs);
    settleIssueKeys(db, input, values);
    deriveIssueColumns(db, values);
    const parentBefore = values.has("parent_id")
      ? ((stmt(db, "SELECT parent_id FROM issues WHERE id = ?").get(input.entityId) as { parent_id: string | null }).parent_id)
      : null;
    // A settlement that lost its number to an earlier claim carries nothing else to write.
    if (values.size > 0) updateRow(db, "issues", "id", input.entityId, [...values]);
    // A promoted idea's kept number is one the idea counter must pass too (`idea-numbers.ts`).
    if (values.has("plan_idea_number")) advanceIdeaNumber(db, values.get("plan_idea_number"));
    if (values.has("identifier") || values.has("plan_idea_number")) claimKeptIdeaNumbers(db, input);
    if (values.has("parent_id")) {
      // A move: the subtree's depth follows the moved row's, as on the device that moved it.
      rederiveSubtreeDepths(db, input.entityId);
      // Only a move carries the edge here; a create arriving over the row is `keepChildEdgeAgainstEarlierSet`'s.
      if (input.verb === "update") moveChildEdge(db, input, parentBefore, (values.get("parent_id") as string | null) ?? null);
      breakParentLoop(db, input);
    }
    const after = identifierOf(db, input.entityId);
    if (before !== null && after !== null && before !== after) {
      /**
       * The allocator is kept clear of a number that arrives this way exactly as of one that
       * arrives in a create (`advanceIssueNumber`). A settled number reaches every other
       * device as a renumber of an issue it already holds — first as a stand-in, which has
       * no number to advance past — and without this, the next `staple new` on that device
       * minted the settled number again and died on the UNIQUE index. Measured live.
       */
      advanceIssueNumber(db, after);
      // When it moved HERE, not when the operation was written: a hub link made in between
      // named the old number and must follow (`hub.ts`, `followIdentifierMoves`).
      recordIdentifierMove(db, { issueId: input.entityId, from: before, to: after, at: nowIso() });
      if (input.seq !== undefined && input.seq !== null) {
        // Not when this very apply put it on a stand-in for a later claim: that is what the record is about.
        const waits = stmt(db, "SELECT remote_value FROM sync_conflicts WHERE entity = 'issue' AND entity_id = ? AND field = 'identifier' AND resolved_at IS NULL")
          .all(input.entityId) as Array<{ remote_value: string | null }>;
        const standIn = waits.some((record) => record.remote_value !== null && after.startsWith(`${JSON.parse(record.remote_value) as string}+`));
        if (!standIn) closeIdentifierConflict(db, input, after);
        giveBackFreedIdentifier(db, before, input);
      }
    }
  }

  // `blockedBy` rides inside the create so a receiver never observes an issue
  // whose declared blockers have not arrived. It is not an `issues` column.
  /**
   * Unless the log holds the issue's blocker set as its own entity. A fold keeps the two apart
   * and a device hydrating applies the set after the issue, so the set's word is the last
   * whatever order the log has them in. Read from the tail, a create sent again after the set
   * — a create whose answer was lost, sent again into the epoch a restore made — carried the
   * blockers the issue was created with, and removed an edge every fresh device holds. Known
   * here by the set's version: every device that applied or wrote it holds one, and a rewind
   * forgets the version of a set the epoch does not hold (`rewind.ts`).
   */
  const setLogged = stmt(db, "SELECT 1 AS hit FROM sync_entity_versions WHERE entity = 'relation' AND entity_id = ?").get(input.entityId) !== undefined;
  /**
   * And only when this apply made the issue: a create arriving over one this device already
   * holds — its own coming back, above all — would replace the set with the one the issue was
   * born with, and so dropped the edge a child created to block it had added since. That was
   * how a `blockParentUntilDone` edge was lost even on the device that made it.
   */
  if (Array.isArray(payload.blockedBy) && !setLogged && !exists) {
    writeBlockers(db, input.entityId, payload.blockedBy as unknown[], input);
  }
  return true;
}

/**
 * How often a record's scaffold was undone only ever goes up (`unscaffold.ts`): it is part of the
 * ids of the next scaffold's tasks, and one that went back would name tasks already voided. So a
 * lower count than the one held here writes nothing, whichever is later in the log.
 *
 * The service folds the last write, so the log has to end on the highest for a device that joins:
 * a device that meets a higher count than its own, in an operation the log holds before its own
 * write, states the higher one again (`settleOne`, `claims.ts`). That is always the device whose
 * lower write is last, and it reads every operation, so exactly one does.
 *
 * A snapshot says what its epoch holds, a restored backup's lower count included, and is taken as
 * it stands; only a count this device has not sent yet outlives it.
 */
function keepHighestGeneration(db: DatabaseSync, input: ApplyInput, pairs: Array<[string, unknown]>): void {
  const index = pairs.findIndex(([column]) => column === "scaffold_generation");
  if (index < 0) return;
  const held = stmt(db, "SELECT scaffold_generation AS n FROM issues WHERE id = ?").get(input.entityId) as { n: number | null } | undefined;
  if (held === undefined) return;
  const fields = ["scaffoldGeneration", "scaffold_generation"];
  const mine = ownClaimSeq(db, "issue", input.entityId, fields);
  if (input.read !== undefined && mine !== Number.POSITIVE_INFINITY) return;
  const incoming = Number(pairs[index]![1] ?? 0);
  if (incoming <= (held.n ?? 0)) {
    pairs.splice(index, 1);
    return;
  }
  const theirs = claimSeqOf(input, fields);
  if (mine !== null && theirs !== null && mine > theirs) oweSettlement(db, { entity: "issue", entityId: input.entityId, field: "scaffoldGeneration", from: String(held.n ?? 0) });
}

/**
 * A create of an issue this device already holds — its own, coming back — of a child made to
 * block its parent: a blocker set applied here since, but earlier in the log, removed the edge
 * the child had added locally. Read in log order the create comes later and adds it, so it is put
 * back here too, as `keepChildEdgesInLogOrder` does for a snapshot. The set's position is the seq
 * of the operation that last wrote it here; a set this device wrote and has not had back yet is
 * later in the log than this create, and stands.
 */
function keepChildEdgeAgainstEarlierSet(db: DatabaseSync, input: ApplyInput): void {
  const edges = createdEdgesOf(db, input);
  for (const blockedId of edges.targets) {
    if (setWrittenLater(db, blockedId, input)) continue;
    stmt(db, `INSERT OR IGNORE INTO relations (blocker_id, blocked_id, type, created_by, created_at) VALUES (?, ?, 'blocks', ?, ?)`).run(
      input.entityId,
      blockedId,
      edges.createdBy,
      edges.createdAt,
    );
  }
}

/**
 * Where an issue's parent write sits in the log, for breaking a loop (`breakParentLoop`): this
 * device's own unsent write is `Infinity` (it lands after everything there), its sent one the seq
 * it was acknowledged at, the operation being applied its own seq, and a write applied from
 * another device the seq it was applied at. A write this device cannot place (inherited with a
 * snapshot, or from before the log) is older than anything being applied now: 0.
 */
export function parentWritePosition(db: DatabaseSync, issueId: string, input?: Pick<ApplyInput, "entityId" | "seq" | "fieldSeqs">): number {
  const own = ownClaimSeq(db, "issue", issueId, ["parentId", "parent_id"]);
  if (input !== undefined && issueId === input.entityId) {
    const here = input.fieldSeqs?.parentId ?? input.fieldSeqs?.parent_id ?? input.seq ?? Number.POSITIVE_INFINITY;
    return Math.max(here, own ?? Number.NEGATIVE_INFINITY);
  }
  const applied = stmt(db, 
      `SELECT MAX(a.seq) AS seq FROM sync_field_writes w JOIN sync_applied a ON a.op_id = w.op_id
        WHERE w.entity = 'issue' AND w.entity_id = ? AND w.field IN ('parentId', 'parent_id')`,
    )
    .get(issueId) as { seq: number | null } | undefined;
  return Math.max(own ?? 0, applied?.seq ?? 0);
}

/** The loop of parents through `issueId`, starting at it, or null when its ancestry ends. */
function parentLoopThrough(db: DatabaseSync, issueId: string): string[] | null {
  const read = stmt(db, "SELECT parent_id FROM issues WHERE id = ?");
  const path = [issueId];
  let cursor = (read.get(issueId) as { parent_id: string | null } | undefined)?.parent_id ?? null;
  for (let hops = 0; cursor !== null && hops <= MAX_TREE_DEPTH; hops += 1) {
    if (cursor === issueId) return path;
    if (path.includes(cursor)) return null; // a loop above it, not through it: its own write broke none
    path.push(cursor);
    cursor = (read.get(cursor) as { parent_id: string | null } | undefined)?.parent_id ?? null;
  }
  return null;
}

/**
 * Two devices that each move a ticket under the other, offline, make a loop no device could have
 * refused: each write is fine on its own. Every device breaks it the same way, from facts the log
 * fixes: of the loop's tickets, the one whose parent write is LATEST in the log is detached to the
 * top level, with its subtree. A device applies the writes in log order (its own unsent write
 * counting as latest), so whichever write closes the loop on a device, the same ticket goes; a
 * device hydrating breaks the snapshot's loops by the same rule (`breakSnapshotParentLoops`). The
 * device then writes the detached ticket's top-level place to the log (`settleOne`, `claims.ts`),
 * and says so on the ticket (`parent_loop_broken`): the loop, and the move that made each link,
 * so a person can put it where it belongs.
 */
function breakParentLoop(db: DatabaseSync, input: ApplyInput): void {
  const loop = parentLoopThrough(db, input.entityId);
  if (loop === null) return;
  const victim = loop
    .map((id) => ({ id, at: parentWritePosition(db, id, input) }))
    .reduce((best, next) => (next.at > best.at || (next.at === best.at && next.id > best.id) ? next : best));
  detachFromLoop(db, victim.id, loop, input);
}

/** Detach one ticket of a parent loop to the top level, and record it. Shared with hydration. */
export function detachFromLoop(db: DatabaseSync, victimId: string, loop: readonly string[], input: Pick<ApplyInput, "actor" | "deviceId" | "at" | "seq">): void {
  const identifier = (id: string | null) =>
    id === null ? null : ((stmt(db, "SELECT identifier FROM issues WHERE id = ?").get(id) as { identifier: string } | undefined)?.identifier ?? id);
  const parentOf = (id: string) => (stmt(db, "SELECT parent_id FROM issues WHERE id = ?").get(id) as { parent_id: string | null } | undefined)?.parent_id ?? null;
  const moves = loop.map((id) => ({ identifier: identifier(id), parent: identifier(parentOf(id)), by: moveAuthor(db, id) }));
  const from = parentOf(victimId);
  stmt(db, "UPDATE issues SET parent_id = NULL, depth = 0 WHERE id = ?").run(victimId);
  rederiveSubtreeDepths(db, victimId);
  moveChildEdge(db, { ...input, entityId: victimId } as ApplyInput, from, null);
  writeEventRow(db, {
    kind: "parent_loop_broken",
    issueId: victimId,
    actor: "staple",
    payload: {
      identifier: identifier(victimId),
      detachedFrom: identifier(from),
      loop: loop.map((id) => identifier(id)),
      moves,
      message: `Moves made on different devices put ${loop.map((id) => identifier(id)).join(", ")} under each other. ${identifier(victimId)}, the latest move, is now top-level; move it where it belongs.`,
    },
    createdAt: input.at,
    originDevice: input.deviceId,
    // The same loop broken again (its own write coming back) says it once.
    dedupKey: `parent_loop_broken ${victimId}/${from ?? ""}/${[...loop].sort().join(",")}`,
  });
  oweSettlement(db, { entity: "issue", entityId: victimId, field: "parentId", from: from ?? "" });
}

/** Who made an issue's last parent write, as far as this device knows: its own outbox, else its event log. */
function moveAuthor(db: DatabaseSync, issueId: string): string | null {
  const own = stmt(db, 
      `SELECT actor FROM sync_outbox WHERE entity = 'issue' AND entity_id = ?
          AND (payload LIKE '%"parentId"%' OR payload LIKE '%"parent_id"%') ORDER BY client_seq DESC LIMIT 1`,
    )
    .get(issueId) as { actor: string | null } | undefined;
  if (own !== undefined) return own.actor;
  const written = stmt(db, "SELECT device_id FROM sync_field_writes WHERE entity = 'issue' AND entity_id = ? AND field IN ('parentId', 'parent_id')")
    .get(issueId) as { device_id: string | null } | undefined;
  return written?.device_id ? `device ${written.device_id}` : null;
}

/**
 * Whether `blockedId`'s blocker set was last written after `input` in the log: by an operation
 * applied at a later seq, or by this device and not yet in the log at all (which puts it later
 * than anything already there). Such a set has the last word on the edges it names. An input with
 * no seq (a local apply) is the latest word itself.
 */
function setWrittenLater(db: DatabaseSync, blockedId: string, input: ApplyInput): boolean {
  if (typeof input.seq !== "number") return false;
  const write = stmt(db, 
      `SELECT a.seq AS seq, w.op_id AS op FROM sync_field_writes w LEFT JOIN sync_applied a ON a.op_id = w.op_id
        WHERE w.entity = 'relation' AND w.entity_id = ? AND w.field = 'blockedBy'`,
    )
    .get(blockedId) as { seq: number | null; op: string } | undefined;
  return write !== undefined && (write.seq === null || write.seq > input.seq);
}

/**
 * A move of a child made to block its parent until done carries its one edge with it, as its
 * create did (`createdEdgesOf`): the edge to the parent it left goes, the edge to the one it
 * joined is added — never a replacement of either set, so a blocker another device gave either
 * parent meanwhile stands. Dated at the child's create, by its author, as every device hydrating
 * dates it (`keepChildEdgesInLogOrder`, `hydrate.ts`). Also on the device's own move coming back, which puts the edge back
 * after a set written earlier in the log removed it (`keepChildEdgeAgainstEarlierSet`).
 */
function moveChildEdge(db: DatabaseSync, input: ApplyInput, from: string | null, to: string | null): void {
  const childId = input.entityId;
  const row = stmt(db, "SELECT block_parent_until_done, created_by, created_at FROM issues WHERE id = ?").get(childId) as
    | { block_parent_until_done: number; created_by: string | null; created_at: string }
    | undefined;
  if (row === undefined || row.block_parent_until_done !== 1) return;
  if (from !== null && from !== to && !setWrittenLater(db, from, input)) {
    stmt(db, "DELETE FROM relations WHERE blocker_id = ? AND blocked_id = ? AND type = 'blocks'").run(childId, from);
  }
  if (to !== null && issueExists(db, to) && !setWrittenLater(db, to, input)) {
    stmt(db, `INSERT OR IGNORE INTO relations (blocker_id, blocked_id, type, created_by, created_at) VALUES (?, ?, 'blocks', ?, ?)`).run(
      childId,
      to,
      row.created_by,
      row.created_at,
    );
  }
}

/**
 * The edges an issue's create adds to sets other than its own: to its parent, when it was made
 * to block the parent until done, and to a blocker finding's scope (`foundInBlocks`, which only
 * a create carries). A scope this device no longer holds is skipped rather than deferred: it
 * was there when the finding was filed, so it can only have been removed since.
 */
function createdEdgesOf(db: DatabaseSync, input: ApplyInput): { targets: string[]; createdBy: string | null; createdAt: string } {
  const row = stmt(db, "SELECT parent_id, block_parent_until_done, created_by, created_at FROM issues WHERE id = ?").get(input.entityId) as
    | { parent_id: string | null; block_parent_until_done: number; created_by: string | null; created_at: string }
    | undefined;
  if (!row) return { targets: [], createdBy: null, createdAt: input.at };
  const targets: string[] = [];
  if (row.parent_id !== null && row.block_parent_until_done === 1) targets.push(row.parent_id);
  const scope = input.verb === "create" ? input.payload.foundInBlocks : undefined;
  if (typeof scope === "string" && !targets.includes(scope) && issueExists(db, scope)) targets.push(scope);
  return { targets, createdBy: row.created_by, createdAt: row.created_at };
}

/**
 * Insert an issue, filling the NOT NULL columns the payload did not name.
 *
 * Every fallback here is a statement about a device older or newer than this one,
 * not about a bug. `normalized_title` is derived, so it is recomputed rather than
 * demanded; the timestamps fall back to the operation's own `createdAt`, which is
 * the closest true thing available.
 *
 * `identifier` has no fallback and is the one field that can genuinely fail. See
 * {@link identifierCollision}.
 */
function insertIssue(db: DatabaseSync, input: ApplyInput, pairs: Array<[string, unknown]>): void {
  const values = new Map(pairs);
  values.set("id", input.entityId);

  deriveIssueColumns(db, values, true);
  if (!values.has("created_at")) values.set("created_at", input.at);
  if (!values.has("updated_at")) values.set("updated_at", input.at);
  if (!values.has("identifier")) {
    /**
     * An operation on an issue this database does not hold, carrying no identifier, is
     * not a malformed create: it is an update whose create has not arrived — and only a
     * create carries the identifier. That is a missing referent, and it is reported as
     * one so the page defers it and a sync can recover (see `sync.ts`). A build before
     * the seed produced exactly these, by pushing edits to issues it had never uploaded.
     */
    throw new ReferentMissing(`the create of issue ${input.entityId}, which no operation so far has carried`, `issue ${input.entityId}`);
  }
  if (!values.has("title")) {
    /**
     * Nor is one that carries an identifier and no title — a renumber, which is a settlement
     * of an issue this device does not hold (a restore rewound it here; the device that owns
     * it sends it again, create and all, `rewind.ts`). Written, it failed the page on the
     * title's NOT NULL.
     */
    throw new ReferentMissing(`the create of issue ${input.entityId}, which no operation so far has carried`, `issue ${input.entityId}`);
  }

  const identifier = values.get("identifier") as string;
  const owner = identifierOwner(db, identifier);
  if (owner !== null && owner !== input.entityId) {
    /**
     * Two devices minted the same identifier offline, and the earlier claim in the log
     * keeps it (`claims.ts`).
     *
     * When the local holder is this device's own, later claim — not yet sent, or sent
     * after this operation — the holder moves to a stand-in and this device owes the
     * repository its renumber. Otherwise the arriving issue is the later claim: it is
     * applied under the stand-in, and the identifier conflict is recorded so the stand-in
     * is on the record until the device that made that claim renumbers it — whereupon the
     * record is closed (`closeIdentifierConflict`). Nothing is dropped either way: both
     * issues exist, both are reachable, and no value is chosen by arrival order.
     */
    // The holder's claim on THIS number, not its newest write of the field (`ownValueClaimSeq`).
    if (holderYields(db, "issue", owner, ["identifier"], claimSeqOf(input, ["identifier"]), (inner, id) => ownValueClaimSeq(inner, id, identifier))) {
      moveIdentifier(db, owner, provisionalIdentifier(db, identifier, ownValueClaimSeq(db, owner, identifier)));
      oweSettlement(db, { entity: "issue", entityId: owner, field: "identifier", from: identifier });
    } else if (heldAheadOfRead(db, input, "issue", owner)) {
      moveIdentifier(db, owner, provisionalIdentifier(db, identifier));
    } else {
      const provisional = provisionalIdentifier(db, identifier, claimSeqOf(input, ["identifier"]));
      recordIdentifierConflict(db, input, identifier, provisional);
      values.set("identifier", provisional);
    }
  }
  settleIssueKeys(db, input, values);

  const columns = [...values.keys()];
  stmtBounded(
    db,
    `INSERT INTO issues (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  ).run(...(([...values.values()] as never[]) satisfies never[]));

  advanceIssueNumber(db, values.get("identifier") as string);
  advanceIdeaNumber(db, values.get("plan_idea_number"));
  if (typeof values.get("plan_ticket_number") === "string") advanceIssueNumber(db, values.get("plan_ticket_number") as string);
  claimKeptIdeaNumbers(db, input);
}

/**
 * One idea number, one record (`idea-numbers.ts`): held as an idea's identifier, or kept by a
 * record promoted from one. The identifier's `UNIQUE` index settles two identifiers; a kept
 * number is a column, so a write that leaves one number on two records is settled here, as any
 * claim on a unique value is (`claims.ts`): the earlier claim in the log keeps the number, and
 * only the device that made the later one moves it.
 *
 * Each side's place is measured the same way on every device, or two devices would each find
 * themselves earlier: an idea's claim is the write that gave it the number (`identifier`), a kept
 * number's is the write that kept it (`planIdeaNumber`, the promotion). A later idea takes the
 * stand-in a create would and its device renumbers it; a later kept number is renumbered by the
 * device that promoted it. A person's renumber is a decision, not a claim, and is left alone.
 * Promoting before syncing an offline capture, and two devices numbering different sets of legacy
 * records, both reach this.
 */
function claimKeptIdeaNumbers(db: DatabaseSync, input: ApplyInput): void {
  const row = stmt(db, "SELECT identifier, plan_idea_number FROM issues WHERE id = ?").get(input.entityId) as
    | { identifier: string; plan_idea_number: string | null }
    | undefined;
  if (!row) return;
  const keptBy = stmt(db, "SELECT id FROM issues WHERE plan_idea_number = ? AND id <> ?");
  const decision = input.verb === "renumber" && input.actor !== "staple";

  // This record holds an idea number as an idea; promoted records of this device's keep it too.
  if (isIdeaNumber(row.identifier) && !decision) {
    const number = row.identifier;
    const ideaClaim = claimSeqOf(input, ["identifier"]);
    for (const other of keptBy.all(number, input.entityId) as Array<{ id: string }>) {
      const keptClaim = ownClaimSeq(db, "issue", other.id, ["planIdeaNumber"]);
      if (keptClaim === null) continue;
      if (ideaClaim !== null && keptClaim < ideaClaim) {
        const standIn = provisionalIdentifier(db, number, ideaClaim);
        moveIdentifier(db, input.entityId, standIn);
        recordIdentifierConflict(db, input, number, standIn);
        return;
      }
      oweSettlement(db, { entity: "issue", entityId: other.id, field: "planIdeaNumber", from: number });
    }
  }

  // This record keeps an idea number; an idea of this device's holds it, or a record of this device's keeps it too.
  const kept = row.plan_idea_number;
  if (kept === null) return;
  const keptClaim = claimSeqOf(input, ["planIdeaNumber"]);
  const live = stmt(db, "SELECT id FROM issues WHERE identifier = ? AND id <> ?").get(kept, input.entityId) as { id: string } | undefined;
  if (live !== undefined) {
    const ideaClaim = ownValueClaimSeq(db, live.id, kept);
    if (ideaClaim !== null && keptClaim !== null && ideaClaim > keptClaim) {
      moveIdentifier(db, live.id, provisionalIdentifier(db, kept, ideaClaim));
      oweSettlement(db, { entity: "issue", entityId: live.id, field: "identifier", from: kept });
    }
    return;
  }
  for (const other of keptBy.all(kept, input.entityId) as Array<{ id: string }>) {
    const mine = ownClaimSeq(db, "issue", other.id, ["planIdeaNumber"]);
    if (mine !== null && keptClaim !== null && mine > keptClaim) oweSettlement(db, { entity: "issue", entityId: other.id, field: "planIdeaNumber", from: kept });
  }
}

/**
 * The derived columns of an issue write, computed from the columns it writes: the
 * normalized title from the title, the depth from the parent's. An update that writes
 * neither source leaves them as they are; an insert always has both. `values` has had any
 * incoming derived value removed (`applyIssue`), so what a sender computed — or forgot
 * to, as a conflict resolution once did — never decides what this device holds.
 */
function deriveIssueColumns(db: DatabaseSync, values: Map<string, unknown>, inserting = false): void {
  if (inserting || values.has("title")) {
    values.set("normalized_title", normalizeTitle(String(values.get("title") ?? "")));
  }
  if (inserting || values.has("parent_id")) {
    const parentId = values.get("parent_id");
    const parent =
      typeof parentId === "string"
        ? (stmt(db, "SELECT depth FROM issues WHERE id = ?").get(parentId) as { depth: number } | undefined)
        : undefined;
    values.set("depth", parent === undefined ? 0 : parent.depth + 1);
  }
}

/**
 * Keep the local provisional allocator ahead of the rows that are locally
 * present.
 *
 * This is NOT synchronizing `meta.next_issue_number`. That counter *"never
 * synchronizes: it is a local provisional allocator, not shared state"*, and
 * nothing here reads or writes another device's value — the input is an
 * identifier that has just been written into THIS database's `issues` table,
 * which carries a `UNIQUE` index on that column.
 *
 * Without this, hydration leaves a workspace in which `staple new` cannot run.
 * A fresh clone bootstraps twelve issues numbered `TST-1` through `TST-12` while
 * its own counter sits at 1, and the very next create fails with a raw
 * `UNIQUE constraint failed: issues.identifier` — not a sync error, not a
 * message anybody can act on, and immediate. Keeping a local allocator clear of
 * local rows is an invariant of the allocator, and it has nothing to do with the
 * counter being shared, which it still is not.
 *
 * It does not eliminate offline collisions between two devices; nothing local
 * can, and the contract's answer to those is a server-side allocator that does
 * not exist yet. See {@link provisionalIdentifier}.
 */
function advanceIssueNumber(db: DatabaseSync, identifier: string): void {
  // An idea's number has its own counter (`idea-numbers.ts`).
  if (isIdeaNumber(identifier)) {
    advanceIdeaNumber(db, identifier);
    return;
  }
  const dash = identifier.lastIndexOf("-");
  if (dash < 0) return;
  const number = Number(identifier.slice(dash + 1));
  if (!Number.isInteger(number) || number < 1) return;

  const prefix = stmt(db, "SELECT value FROM meta WHERE key = 'prefix'").get() as
    | { value: string }
    | undefined;
  if (prefix && identifier.slice(0, dash) !== prefix.value) return;

  stmt(db, 
    `INSERT INTO meta (key, value) VALUES ('next_issue_number', ?)
     ON CONFLICT(key) DO UPDATE SET
       value = CASE WHEN CAST(meta.value AS INTEGER) > CAST(excluded.value AS INTEGER)
                    THEN meta.value ELSE excluded.value END`,
  ).run(String(number + 1));
}

function identifierOwner(db: DatabaseSync, identifier: string): string | null {
  const row = stmt(db, "SELECT id FROM issues WHERE identifier = ?").get(identifier) as
    | { id: string }
    | undefined;
  return row?.id ?? null;
}

/**
 * A free identifier in the same namespace, found by suffixing rather than by
 * allocating.
 *
 * `meta.next_issue_number` is deliberately not consulted: it *"never
 * synchronizes"*, so two devices resolving the same collision from their own
 * counters would produce two different replacements and diverge a second time.
 * The suffix is a pure function of the contested identifier and the rows already
 * present, so both devices reach the same answer from the same inputs.
 */
function provisionalIdentifier(db: DatabaseSync, identifier: string, claimSeq: number | null = null): string {
  /**
   * The claim's own place in the log, when it has one: the seq of the write that claimed the
   * number, which every device reads the same — from the operation on the tail, from the
   * snapshot's record of that write when hydrating — and which no other claim shares. So the
   * stand-in names the same issue on every device, and is never handed out to another claim.
   * A counter of this device's own made it `+2` on a device that had passed `+1` before and `+1`
   * on one that joined afterwards. A claim with no place yet — this device's own, unsent, or a
   * holder a read has not placed — is on this device alone, and takes the first free suffix.
   */
  if (claimSeq !== null && Number.isFinite(claimSeq)) {
    const placed = `${identifier}+${claimSeq}`;
    if (identifierOwner(db, placed) === null && aliasedIssueId(db, placed) === null) return placed;
  }
  for (let n = 1; n < 1000; n += 1) {
    const candidate = `${identifier}+${n}`;
    // Nor one an issue here has held and moved off: that string still finds that issue
    // (`identifier-moves.ts`), and a link or a note made through it means that issue.
    if (identifierOwner(db, candidate) === null && aliasedIssueId(db, candidate) === null) return candidate;
  }
  throw new StapleError("conflict", `Could not find a free identifier near ${identifier}.`);
}

/**
 * Record the collision in the shape every other conflict is recorded in.
 *
 * `local_*` describes what THIS database holds and `remote_*` what arrived — one
 * convention, so a resolution surface can read any row without asking which
 * detector wrote it. For a collision that means the **provisional** is the local
 * value (it is what this row now carries) and the **contested** identifier is
 * the remote one (it is what the operation asked for). An earlier draft had the
 * two values the other way round while the op and device columns already
 * followed the convention, so `local_value` and `local_op_id` described opposite
 * sides of the same row — and resolving "take the local value" would have driven
 * the write straight into the `UNIQUE` index it was avoiding.
 *
 * `base_value` is NULL and means it: the entity is arriving for the first time,
 * so there is no ancestor the two sides diverged from.
 *
 * `DO NOTHING` because detection must be idempotent. The primary key is a
 * function of the entity, so a redelivery is the same collision, not a new one.
 */
function recordIdentifierConflict(
  db: DatabaseSync,
  input: ApplyInput,
  contested: string,
  provisional: string,
): void {
  stmt(db, 
    `INSERT INTO sync_conflicts
       (id, entity, entity_id, field, base_value, local_value, remote_value,
        local_op_id, remote_op_id, local_device_id, remote_device_id,
        local_at, remote_at, detected_at)
     VALUES (?, 'issue', ?, 'identifier', NULL, ?, ?, NULL, ?, NULL, ?, NULL, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       local_value = excluded.local_value, remote_value = excluded.remote_value, remote_op_id = excluded.remote_op_id,
       remote_device_id = excluded.remote_device_id, remote_at = excluded.remote_at, detected_at = excluded.detected_at,
       resolved_at = NULL, resolved_by = NULL, resolution = NULL
     WHERE sync_conflicts.resolved_at IS NOT NULL`,
  ).run(
    `identifier:${input.entityId}`,
    input.entityId,
    JSON.stringify(provisional),
    JSON.stringify(contested),
    input.opId,
    input.deviceId,
    input.at,
    input.at,
  );
}

/**
 * Move whoever holds an incoming identifier out of the way, on an EXISTING row.
 *
 * `insertIssue` has always done this for arrivals; an update needed it once
 * identifier conflicts became resolvable, because settling one is frequently a
 * SWAP. Two devices that both minted `TST-2` offline end in mirror-image states —
 * each holds its own issue at `TST-2` and the other's at `TST-2+1` — so a
 * decision made on one device replicates to the other as "these two issues
 * exchange numbers", and the first half of that exchange collides with the
 * second half until the second half arrives.
 *
 * Without this, applying the first renumber raises `UNIQUE constraint failed:
 * issues.identifier`, which fails the whole page, rolls back everything in it and
 * leaves the cursor where it was — a single contested display allocation
 * wedging the entire repository, which is the exact failure the conflict machinery
 * exists to prevent.
 *
 * The incumbent goes to a suffixed identifier by the same pure rule
 * {@link provisionalIdentifier} uses, so it is derived from what is present
 * rather than allocated, and a later operation in the same page assigning it its
 * settled number simply lands on top. No conflict is recorded: a `renumber` is
 * already the outcome of a decision somebody made explicitly, and re-opening it
 * here would report the resolution as a fresh disagreement.
 */
function displaceIdentifierHolder(
  db: DatabaseSync,
  input: ApplyInput,
  pairs: Array<[string, unknown]>,
): void {
  const index = pairs.findIndex(([column]) => column === "identifier");
  const incoming = index < 0 ? undefined : pairs[index];
  if (!incoming || typeof incoming[1] !== "string") return;

  /**
   * An idea's number never lands on a record that is no longer an idea (`idea-numbers.ts`): a
   * device that numbered a legacy idea before it heard the idea was promoted wrote an idea
   * number over what is now an epic's ticket number. Promotion wins, whatever the order: the
   * write is dropped here, and when this device made the promotion and the dropped write sits
   * later in the log, it states the ticket number again, so the log's last word is the ticket
   * number and a device that hydrates reads what this one does.
   */
  if (isIdeaNumber(incoming[1])) {
    const kindIndex = pairs.findIndex(([column]) => column === "kind");
    const kind = kindIndex >= 0 ? pairs[kindIndex]![1] : (stmt(db, "SELECT kind FROM issues WHERE id = ?").get(input.entityId) as { kind: string } | undefined)?.kind;
    if (typeof kind === "string" && kind !== IDEA_KIND) {
      pairs.splice(index, 1);
      const mine = ownClaimSeq(db, "issue", input.entityId, ["identifier"]);
      const theirs = claimSeqOf(input, ["identifier"]);
      if (mine !== null && theirs !== null && mine < theirs) oweSettlement(db, { entity: "issue", entityId: input.entityId, field: "ticketNumber", from: incoming[1] });
      return;
    }
  }
  /**
   * And the other way round: a promotion's ticket number arriving on a record this device later
   * gave an idea number (a legacy record it numbered) is not a stale write of its own: promotion
   * wins, so it is applied, and the next branch must not keep the idea number.
   */
  const promotionOverIdeaNumber = !isIdeaNumber(incoming[1]) && !isDraftIdentifier(incoming[1]) && isIdeaNumber(identifierOf(db, input.entityId));

  /**
   * The record's own number, written on two devices: one idea promoted on both before either
   * heard of the other (design/plan.md, "Idea numbers"). Its identifier is one field, and the
   * last write of it in the log is the value, as the service's fold keeps it. So a write this
   * device made later than the incoming one stands, and the incoming one names nothing: it
   * displaces no holder here, because on every device its number is about to be given up.
   */
  const ownDecision = (input.verb === "renumber" && input.actor !== "staple") || input.seq === undefined || input.seq === null;
  const mine = ownDecision ? null : ownClaimSeq(db, "issue", input.entityId, ["identifier"]);
  const theirs = claimSeqOf(input, ["identifier"]);
  if (!promotionOverIdeaNumber && mine !== null && theirs !== null && mine > theirs && identifierOf(db, input.entityId) !== incoming[1]) {
    pairs.splice(index, 1);
    return;
  }

  const owner = identifierOwner(db, incoming[1]);
  if (owner === null || owner === input.entityId) return;

  /**
   * Only a `renumber` is a decision about who holds a number, and so only a renumber —
   * or a write made here, `seq` null — moves the holder aside unconditionally. Anything
   * else that carries an identifier onto an existing row is a claim like a create's, and
   * the earlier claim keeps it (`claims.ts`). The case that makes this necessary is this
   * device's OWN create coming back on the next pull: it still says `TRA-2`, but this
   * device has since moved its issue off `TRA-2` for an earlier claim, and re-applying
   * the old payload would take the number back from the issue every other device gave
   * it to.
   *
   * A renumber a device makes to SETTLE its own later claim (`settleOne` in `claims.ts`,
   * written by `staple`) is not a decision about anybody else's issue: it is a claim on the
   * number it chose, and the earlier claim keeps that number too. As a decision, a settlement
   * queued before a restore and sent into the new epoch took its number from the issue the
   * new epoch had given it to, on every device reading the tail and on none hydrating.
   */
  const settlement = input.verb === "renumber" && input.actor === "staple";
  const decision = (input.verb === "renumber" && !settlement) || input.seq === undefined || input.seq === null;
  if (!decision && holderYields(db, "issue", owner, ["identifier"], claimSeqOf(input, ["identifier"]), (inner, id) => ownValueClaimSeq(inner, id, incoming[1] as string))) {
    moveIdentifier(db, owner, provisionalIdentifier(db, incoming[1], ownValueClaimSeq(db, owner, incoming[1])));
    oweSettlement(db, { entity: "issue", entityId: owner, field: "identifier", from: incoming[1] });
    return;
  }
  if (!decision && heldAheadOfRead(db, input, "issue", owner)) {
    moveIdentifier(db, owner, provisionalIdentifier(db, incoming[1]));
    return;
  }
  if (!decision && input.read !== undefined) {
    laterClaimInRead(db, input, pairs, index, incoming[1]);
    return;
  }
  /**
   * A promoted idea's first number is a claim like a create's (design/plan.md, "Identity"): the
   * row holds a draft identifier, which is never shown, so a later claim it lost takes the
   * stand-in a create would, on the record until the promoting device settles it.
   *
   * And so is a conversion's idea number (design/plan.md, "Converting a ticket into an idea"): the
   * update that carries the kept ticket number is the record's first claim on an idea number, as a
   * capture's create is. Dropped, a device whose own conversion of the same ticket gave it (or its
   * children) other numbers kept its own and never took the converting device's settlement.
   */
  const current = identifierOf(db, input.entityId);
  const conversion = "planTicketNumber" in input.payload && isIdeaNumber(incoming[1]);
  if (!decision && current !== null && (isDraftIdentifier(current) || (isIdeaNumber(current) && !isIdeaNumber(incoming[1])) || conversion)) {
    const provisional = provisionalIdentifier(db, incoming[1], claimSeqOf(input, ["identifier"]));
    recordIdentifierConflict(db, input, incoming[1], provisional);
    pairs[index] = ["identifier", provisional];
    return;
  }
  if (!decision) {
    pairs.splice(index, 1);
    return;
  }

  moveIdentifier(db, owner, provisionalIdentifier(db, incoming[1], input.seq ?? null));
  /**
   * And when the issue moved aside is this device's own, and the renumber came from
   * somewhere else, this device settles where it goes (`claims.ts`). Every device moves
   * the same issue to the same stand-in; only the one that created it chooses its next
   * number, so it gets one, and gets it once. A renumber made HERE — a resolution being
   * applied locally, `seq` null — states every assignment itself and owes nothing.
   */
  if (input.seq !== undefined && input.seq !== null && ownClaimSeq(db, "issue", owner, ["identifier"]) !== null) {
    oweSettlement(db, { entity: "issue", entityId: owner, field: "identifier", from: incoming[1] });
  }
}

/**
 * In a snapshot read, whether a value's local holder holds it only as this device had it —
 * the read has not placed the holder yet, and it is not this device's own later claim. Such
 * a value was written by an operation the epoch does not hold (a settlement or a decision a
 * restore rewound) or placed by an older applier; the snapshot's order decides, as on a device
 * hydrating it fresh, and the holder is moved aside until its own entity places it. Before, the
 * holder kept the value and the arriving entity went without it, on this device alone.
 */
function heldAheadOfRead(db: DatabaseSync, input: ApplyInput, entity: string, holderId: string): boolean {
  if (input.read === undefined || placedInRead(db, input.read, entity, holderId)) return false;
  // A row nothing ever journaled or applied is this workspace's own, not a value of a timeline.
  return stmt(db, "SELECT 1 AS hit FROM sync_entity_versions WHERE entity = ? AND entity_id = ?").get(entity, holderId) !== undefined;
}

/** Whether a snapshot read has applied an entity yet. */
function placedInRead(db: DatabaseSync, read: SnapshotRead, entity: string, entityId: string): boolean {
  return stmt(db, "SELECT 1 AS hit FROM sync_applied WHERE op_id = ?").get(`${read.prefix}${entity} ${entityId}`) !== undefined;
}

/**
 * A snapshot's issue whose identifier an issue earlier in the read holds: the later claim, as a
 * device hydrating fresh takes it — a stand-in, on the record. When it is this device's own, its
 * settlement is owed again (`claims.ts`): the epoch holds none — a restore rewound it, or it was
 * never sent — and every other device holds the stand-in until it arrives. One queued here and
 * not yet sent is left to land.
 */
function laterClaimInRead(db: DatabaseSync, input: ApplyInput, pairs: Array<[string, unknown]>, index: number, contested: string): void {
  const own = ownClaimSeq(db, "issue", input.entityId, ["identifier"]);
  const current = identifierOf(db, input.entityId);
  if (own === Number.POSITIVE_INFINITY || (current !== null && current.startsWith(`${contested}+`))) {
    pairs.splice(index, 1);
  } else {
    pairs[index] = ["identifier", provisionalIdentifier(db, contested, claimSeqOf(input, ["identifier"]))];
  }
  if (own === null) {
    // Another device's: on the record until that device settles it.
    recordIdentifierConflict(db, input, contested, (pairs.find(([column]) => column === "identifier")?.[1] as string | undefined) ?? current ?? contested);
  } else if (own !== Number.POSITIVE_INFINITY) {
    oweSettlement(db, { entity: "issue", entityId: input.entityId, field: "identifier", from: contested });
  }
}

function identifierOf(db: DatabaseSync, issueId: string): string | null {
  return (stmt(db, "SELECT identifier FROM issues WHERE id = ?").get(issueId) as { identifier: string } | undefined)
    ?.identifier ?? null;
}

/**
 * The device that made a later claim has settled it: the stand-in's record is closed.
 *
 * `insertIssue` opened it when the issue arrived under a stand-in because another issue
 * held its number first. The only way that issue's identifier changes after that is its
 * own device renumbering it (or a person resolving it), and either way nothing is left
 * to decide — so no record may go on claiming otherwise.
 */
function closeIdentifierConflict(db: DatabaseSync, input: ApplyInput, settled: string): void {
  stmt(db, 
    `UPDATE sync_conflicts SET resolved_at = ?, resolved_by = ?, resolution = ?
      WHERE entity = 'issue' AND entity_id = ? AND field = 'identifier' AND resolved_at IS NULL`,
  ).run(input.at, input.actor ?? "staple", JSON.stringify(settled), input.entityId);
}

/**
 * An identifier just freed goes back to the issue that was waiting for it.
 *
 * A device that met two claims in an order the log did not — hydrating from a service
 * too old to say where each claim sits — can end with the LATER claim on the number and
 * the earlier one on a stand-in, waiting, its conflict open. When the later claim's device
 * renumbers it, the number is free, and the issue whose open record asks for it takes it:
 * the value every device that read the log in order already gave it.
 */
function giveBackFreedIdentifier(db: DatabaseSync, freed: string, input: ApplyInput): void {
  if (identifierOwner(db, freed) !== null) return;
  const waiting = stmt(db, 
      `SELECT entity_id FROM sync_conflicts
        WHERE entity = 'issue' AND field = 'identifier' AND resolved_at IS NULL AND remote_value = ?`,
    )
    .all(JSON.stringify(freed)) as Array<{ entity_id: string }>;
  const candidate = waiting.find((row) => (identifierOf(db, row.entity_id) ?? "").startsWith(`${freed}+`));
  if (!candidate) return;
  moveIdentifier(db, candidate.entity_id, freed);
  closeIdentifierConflict(db, { ...input, entityId: candidate.entity_id }, freed);
}

/**
 * The other two unique values an issue can hold: a retry key, and a live external origin.
 *
 * The same rule as the identifier (`claims.ts`): the earlier claim in the log keeps it.
 * Neither has a display form to fall back on, so the later claim simply gives it up —
 * the retry key or the origin is cleared on it, which is what the seed does to a joining
 * device's duplicate — and when that later claim is this device's own, it owes the
 * repository the clearing, as an operation.
 *
 * `values` is the column map about to be written; for an update, the columns it does not
 * name are read from the row, because a status change alone can bring an origin back to
 * life (`issues_live_origin_uq` spans only the open statuses).
 */
function settleIssueKeys(db: DatabaseSync, input: ApplyInput, values: Map<string, unknown>): void {
  const current = (stmt(db, "SELECT idempotency_key, origin_kind, origin_id, status FROM issues WHERE id = ?").get(
    input.entityId,
  ) ?? {}) as Record<string, unknown>;
  const read = (column: string): unknown => (values.has(column) ? values.get(column) : current[column]);

  const key = read("idempotency_key");
  if (values.has("idempotency_key") && typeof key === "string") {
    const holder = stmt(db, "SELECT id FROM issues WHERE idempotency_key = ? AND id <> ?")
      .get(key, input.entityId) as { id: string } | undefined;
    if (holder) {
      const fields = ["idempotencyKey", "idempotency_key"];
      if (holderYields(db, "issue", holder.id, fields, claimSeqOf(input, fields))) {
        stmt(db, "UPDATE issues SET idempotency_key = NULL WHERE id = ?").run(holder.id);
        oweSettlement(db, { entity: "issue", entityId: holder.id, field: "idempotencyKey", from: key });
      } else if ("idempotency_key" in current) {
        // An existing issue keeps the key it has (see `settleProjectSlug`).
        values.delete("idempotency_key");
      } else {
        values.set("idempotency_key", null);
      }
    }
  }

  const kind = read("origin_kind");
  const originId = read("origin_id");
  const status = read("status");
  const touchesOrigin = values.has("origin_kind") || values.has("origin_id") || values.has("status");
  if (touchesOrigin && typeof kind === "string" && kind !== "manual" && typeof originId === "string" && holdsLiveOrigin(status)) {
    const holder = stmt(db, 
        `SELECT id FROM issues
          WHERE origin_kind = ? AND origin_id = ? AND id <> ?
            AND status NOT IN (SELECT value FROM json_each(?))`,
      )
      .get(kind, originId, input.entityId, JSON.stringify(ORIGIN_RELEASING_STATUSES)) as { id: string } | undefined;
    if (holder) {
      /**
       * Where each claim sits in the log. An operation's is its seq; a snapshot entity's is
       * its last write of the origin or reopen (`ORIGIN_CLAIM_FIELDS`), else its create. The
       * holder's is this device's own claim (`ownOriginClaimSeq`), or — for a holder a
       * snapshot handed this device — where the snapshot says its claim is
       * (`noteLoggedOriginClaim`). Without the second a hydrating device knew no claim of the
       * holder's, so the holder always kept the origin: an issue an older build reopened
       * after another device's import took it back on a fresh device, while every device
       * that read the tail had given it to the import.
       */
      const incoming = claimSeqOf(input, ORIGIN_CLAIM_FIELDS);
      const own = ownOriginClaimSeq(db, holder.id);
      const holderClaim = (_db: DatabaseSync, id: string): number | null => {
        const logged = loggedOriginClaim(db, id);
        return own === null ? logged : logged === null ? own : Math.max(own, logged);
      };
      if (holderYields(db, "issue", holder.id, ORIGIN_CLAIM_FIELDS, incoming, holderClaim)) {
        stmt(db, "UPDATE issues SET origin_id = NULL WHERE id = ?").run(holder.id);
        // Settled by the device that made the later claim, and only by it (`claims.ts`).
        if (own !== null && incoming !== null && own > incoming) {
          oweSettlement(db, { entity: "issue", entityId: holder.id, field: "originId", from: originId });
        }
      } else {
        values.set("origin_id", null);
      }
    }
  }
}

/** The fields whose last write is an issue's claim on its origin: the origin itself, or a reopen. */
const ORIGIN_CLAIM_FIELDS: readonly string[] = ["originKind", "origin_kind", "originId", "origin_id", "reopens"];

/**
 * Where the snapshot a device is hydrating from puts each issue's claim on its origin, for
 * the issues it has applied so far. Kept for one snapshot — keyed by it — because a seq means
 * nothing across epochs.
 */
const loggedOriginClaims = new WeakMap<DatabaseSync, { snapshot: string; claims: Map<string, number> }>();

/**
 * Record where a snapshot entity's origin claim sits in the log (`hydrate.ts`): its last
 * write of the origin or a reopen — the service's fold records a reopen whether or not the
 * operation said so (`reopensOrigin`, `worker/src/fold.ts`) — else its create.
 */
export function noteLoggedOriginClaim(db: DatabaseSync, snapshot: string, entity: SnapshotEntity): void {
  if (entity.entity !== "issue" || entity.verb === "delete") return;
  let held = loggedOriginClaims.get(db);
  if (!held || held.snapshot !== snapshot) {
    held = { snapshot, claims: new Map() };
    loggedOriginClaims.set(db, held);
  }
  const written = ORIGIN_CLAIM_FIELDS.map((field) => entity.fieldWrites?.[field]?.seq).filter(
    (seq): seq is number => typeof seq === "number",
  );
  const claim = written.length > 0 ? Math.max(...written) : typeof entity.createdSeq === "number" ? entity.createdSeq : null;
  if (claim === null) held.claims.delete(entity.entityId);
  else held.claims.set(entity.entityId, claim);
}

function loggedOriginClaim(db: DatabaseSync, issueId: string): number | null {
  return loggedOriginClaims.get(db)?.claims.get(issueId) ?? null;
}

function issueExists(db: DatabaseSync, id: string): boolean {
  return (stmt(db, "SELECT 1 AS hit FROM issues WHERE id = ?").get(id) as { hit: number } | undefined) !== undefined;
}

function applyComment(db: DatabaseSync, input: ApplyInput): boolean {
  if (input.verb === "delete") return tombstone(db, input, "comments", "id");

  const issueId = input.payload.issueId;
  if (typeof issueId === "string" && !issueExists(db, issueId)) {
    throw new ReferentMissing(`issue ${issueId} (subject of comment ${input.entityId})`, `issue ${issueId}`);
  }

  const pairs = wholeMark("comment", project(input.payload, COMMENT_COLUMNS));
  const exists = stmt(db, "SELECT 1 AS hit FROM comments WHERE id = ?").get(input.entityId) as
    | { hit: number }
    | undefined;

  if (exists) {
    const values = new Map(pairs);
    // An older build's comment is dated by its genuine create everywhere, the writer too;
    // never by a restore's (`canonicalCreate`).
    const canonical = typeof input.payload.createdAt === "string" ? null : canonicalCreate(input);
    if (canonical !== null) values.set("created_at", canonical.at);
    settleCommentKey(db, input, values);
    if (values.size > 0) updateRow(db, "comments", "id", input.entityId, [...values]);
    return true;
  }
  // A comment this database does not hold, and an operation that does not say which issue
  // it is on: its create has not arrived. See `insertIssue`.
  if (typeof (issueId ?? input.payload.issue_id) !== "string") {
    throw new ReferentMissing(`the create of comment ${input.entityId}, which no operation so far has carried`, `comment ${input.entityId}`);
  }

  const values = new Map(pairs);
  values.set("id", input.entityId);
  if (!values.has("author")) values.set("author", input.actor ?? "unknown");
  if (!values.has("body")) values.set("body", "");
  if (!values.has("created_at")) values.set("created_at", input.at);
  settleCommentKey(db, input, values);
  const columns = [...values.keys()];
  stmtBounded(
    db,
    `INSERT INTO comments (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  ).run(...([...values.values()] as never[]));
  return true;
}

/**
 * A retry key is unique per issue, and two devices can retry one agent's comment. The
 * earlier claim in the log keeps the key (`claims.ts`, and `settleIssueKeys` for the
 * same rule on issues) — on an arriving comment, and on this device's own comment coming
 * back on the next pull still carrying a key it has since given up.
 */
function settleCommentKey(db: DatabaseSync, input: ApplyInput, values: Map<string, unknown>): void {
  const key = values.get("idempotency_key");
  if (typeof key !== "string") return;
  const issueId =
    (values.get("issue_id") as string | undefined) ??
    (stmt(db, "SELECT issue_id FROM comments WHERE id = ?").get(input.entityId) as { issue_id: string } | undefined)
      ?.issue_id;
  if (issueId === undefined) return;
  const holder = stmt(db, "SELECT id FROM comments WHERE issue_id = ? AND idempotency_key = ? AND id <> ?")
    .get(issueId, key, input.entityId) as { id: string } | undefined;
  if (!holder) return;
  const fields = ["idempotencyKey", "idempotency_key"];
  if (holderYields(db, "comment", holder.id, fields, claimSeqOf(input, fields))) {
    stmt(db, "UPDATE comments SET idempotency_key = NULL WHERE id = ?").run(holder.id);
    oweSettlement(db, { entity: "comment", entityId: holder.id, field: "idempotencyKey", from: key });
  } else {
    values.delete("idempotency_key");
    if (!stmt(db, "SELECT 1 AS hit FROM comments WHERE id = ?").get(input.entityId)) values.set("idempotency_key", null);
  }
}

/**
 * A document revision, and the head pointer it establishes.
 *
 * The seam journals the revision and not the `documents` row, deliberately: *"the
 * revision carries the head it establishes, so applying it moves both."* Applying
 * them as two operations would let a receiver see a head pointing at a body that
 * had not arrived.
 *
 * ## Where it goes: one placement, in log order
 *
 * Two devices that each write revision N before seeing the other's both send N. Taken in log
 * order, each revision is the first free number from the one it claimed upward — its body,
 * author and time kept, the move said in its change summary — by the one function every
 * reader of the log uses (`placeRevision`, `revision-placement.ts`): this applier, the
 * service's fold, the tail fold and the test service. The head is the highest revision, and
 * its `updated_at` that revision's time (`writeHead`).
 *
 * What this device holds of a document is of two kinds:
 *
 *   - the log's: every revision that came from the log or a snapshot — whichever build
 *     applied it — and every revision of this device's own that the log placed before the
 *     operation being applied. Placed where the log placed it, and never moved by a later
 *     operation. Matched to an arriving revision by body, instruction flag and author
 *     where both have one — never its time, which a build before this one took from the operation;
 *   - this device's own that the log has not reached yet: written here and not sent, or
 *     sent and given a later seq. The only kind that yields. When an earlier revision in the
 *     log takes a number one of them holds, every one of them is placed again after it, in
 *     the order they were written, by the same rule — and this device sends each that moved
 *     again under its new number, for a device on an older build (`claims.ts`).
 *
 * ## A snapshot is the log's placement
 *
 * Read from a snapshot — joining, re-bootstrapping, or re-reading the timeline it is on —
 * a revision's number is the one the log settled on, and it replaces whatever this device
 * held there (`placeFromSnapshot`). A revision it held that matches by content is moved to
 * that number and takes the log's time, author and summary, with no copy and no renumber;
 * one in the way is moved aside until its own entity arrives. Once the read is complete
 * (`settleRevisionsAfterRead`), this device's own revisions the log has not reached are
 * placed after the log's, and what it holds that the log does not is dropped.
 */
function applyDocumentRevision(db: DatabaseSync, input: ApplyInput): boolean {
  const { payload } = input;
  const issueId = payload.issueId;
  const key = payload.key;
  const revision = payload.revision;
  if (typeof issueId !== "string" || typeof key !== "string" || typeof revision !== "number") {
    throw new StapleError(
      "validation",
      `A documentRevision operation for ${input.entityId} is missing issueId, key or revision.`,
    );
  }
  if (!issueExists(db, issueId)) {
    throw new ReferentMissing(`issue ${issueId} (owner of document ${key})`, `issue ${issueId}`);
  }

  /**
   * `author` and `createdAt` are read from the payload when it carries them, and from the
   * operation otherwise. An explicit null author matches any author in the fold. Replacing
   * it with the envelope actor would give a device a different placement. Only a legacy
   * payload missing the author needs the create's actor.
   */
  const incoming: HeldRevision = {
    revision,
    body: typeof payload.body === "string" ? payload.body : "",
    author: payload.author === null || typeof payload.author === "string" ? payload.author : input.actor,
    createdAt: typeof payload.createdAt === "string" ? payload.createdAt : input.at,
    changeSummary: typeof payload.changeSummary === "string" ? payload.changeSummary : null,
    // Migration 019: an older device's revision has no flag, and is not instructions.
    instructions: payload.instructions === true,
    // Migration 039: only a retraction names it (`design/sync.md`).
    retracted: payload.retracted === true ? 1 : 0,
  };
  const before = instructionHead(db, issueId, key);
  if (input.read !== undefined) placeFromSnapshot(db, issueId, key, incoming, input, input.read);
  else placeFromLog(db, issueId, key, incoming, claimSeqOf(input, ["body"]));
  writeHead(db, issueId, key, typeof payload.title === "string" ? payload.title : null);
  noteInstructionsChanged(db, issueId, key, before, input);
  return true;
}

/** The head revision of a document and whether it is instructions, or null when there is none. */
function instructionHead(db: DatabaseSync, issueId: string, key: string): { revision: number; instructions: boolean } | null {
  const head = stmt(db, 
      `SELECT d.current_revision AS revision, COALESCE(r.instructions, 0) AS instructions
         FROM documents d
         LEFT JOIN document_revisions r ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
        WHERE d.issue_id = ? AND d.key = ?`,
    )
    .get(issueId, key) as { revision: number; instructions: number } | undefined;
  return head === undefined ? null : { revision: head.revision, instructions: head.instructions === 1 };
}

/**
 * A pulled revision that changed an instruction document's head raises `instructions_changed`
 * here, as `putDocument` does for one written on this device. Events never replicate, so
 * without it a live run on this machine would never hear that another device edited the
 * rules it works under (`RunStore.continue`).
 */
function noteInstructionsChanged(
  db: DatabaseSync,
  issueId: string,
  key: string,
  before: { revision: number; instructions: boolean } | null,
  input: ApplyInput,
): void {
  // A snapshot read rebuilds the workspace; it is not news to a run on it.
  if (input.read !== undefined) return;
  const after = instructionHead(db, issueId, key);
  if (after === null) return;
  if (!after.instructions && before?.instructions !== true) return;
  if (before !== null && before.revision === after.revision && before.instructions === after.instructions) return;
  // `writeEventRow`, not `insertEvent`: `event-log.ts` imports the journal, which imports this module.
  writeEventRow(db, {
    kind: "instructions_changed",
    issueId,
    actor: input.actor,
    payload: { key, revision: after.revision, instructions: after.instructions, was: before?.instructions ?? false, deviceId: input.deviceId },
    createdAt: input.at,
    originDevice: input.deviceId,
    /**
     * The same operation delivered twice raises it once. Keyed by the operation, not by the head
     * it produced: after a restore rewinds the epoch, a different revision can land on the same
     * number with the same flag, and that is news too.
     */
    dedupKey: `instructions_changed ${input.opId ?? `${issueId}/${key}/${after.revision}/${after.instructions ? 1 : 0}`}`,
  });
}

interface HeldRevision {
  readonly revision: number;
  readonly body: string;
  readonly author: string | null;
  readonly createdAt: string;
  readonly changeSummary: string | null;
  readonly instructions: boolean;
  /** 0 or 1, as the column holds it (migration 039). */
  readonly retracted: number;
}

function heldRevisions(db: DatabaseSync, issueId: string, key: string): HeldRevision[] {
  const rows = stmt(db, 
      `SELECT revision, body, author, created_at AS createdAt, change_summary AS changeSummary, instructions, retracted
         FROM document_revisions WHERE issue_id = ? AND key = ? ORDER BY revision`,
    )
    .all(issueId, key) as Array<Omit<HeldRevision, "instructions"> & { instructions: number }>;
  return rows.map((row) => ({ ...row, instructions: row.instructions === 1 }));
}

function insertRevision(db: DatabaseSync, issueId: string, key: string, row: HeldRevision): void {
  stmt(db, 
    `INSERT INTO document_revisions (issue_id, key, revision, body, author, change_summary, created_at, instructions, retracted)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(issueId, key, row.revision, row.body, row.author, row.changeSummary, row.createdAt, Number(row.instructions), row.retracted);
}

function deleteRevision(db: DatabaseSync, issueId: string, key: string, revision: number): void {
  stmt(db, "DELETE FROM document_revisions WHERE issue_id = ? AND key = ? AND revision = ?").run(issueId, key, revision);
}

/**
 * One of this device's own revisions that the log has not reached by `at` — written here and
 * not sent, or sent and given a later seq — or null. `at` null is a local apply (a conflict
 * resolution), which is a decision and yields to nothing.
 */
function laterOwn(own: readonly OwnRevision[], row: HeldRevision, at: number | null): OwnRevision | null {
  if (at === null) return null;
  const mine = ownRevisionOf(own, row);
  return mine !== null && mine.seq > at ? mine : null;
}

/** A revision arriving in the ordered tail, at `at` in the log. */
function placeFromLog(db: DatabaseSync, issueId: string, key: string, incoming: HeldRevision, at: number | null): void {
  const rows = heldRevisions(db, issueId, key);
  const own = ownRevisions(db, issueId, key);
  const later = rows.map((row) => ({ row, own: laterOwn(own, row, at) }));
  // A later claim cannot be this operation's echo, even with the same author and time.
  // Place the log first. placeOwnAgain deduplicates later writes against it.
  const logs = later.filter(({ own: mine }) => mine === null).map(({ row }) => row);
  const placed = placeRevision(logs, incoming.revision, incoming);
  if (placed.again) return;
  const yielders = later.filter((entry): entry is { row: HeldRevision; own: OwnRevision } => entry.own !== null);
  if (yielders.length === 0) {
    insertRevision(db, issueId, key, { ...incoming, revision: placed.revision, changeSummary: placed.changeSummary });
    return;
  }
  // Earlier in the log than every revision of this device's own it has not reached: it
  // takes its number, and they are placed again after it, in the order they were written.
  for (const { row } of yielders) deleteRevision(db, issueId, key, row.revision);
  const settled = { ...incoming, revision: placed.revision, changeSummary: placed.changeSummary };
  insertRevision(db, issueId, key, settled);
  placeOwnAgain(db, issueId, key, [...logs, settled], yielders);
}

/**
 * This device's own revisions the log has not reached, placed after `placed` as the log will
 * place them when they arrive: in the order they were written, each by `placeRevision` from
 * the number it was written as. One the log will take as a revision it already holds is gone
 * here too; one that moved is sent again under its new number (`claims.ts`).
 */
function placeOwnAgain(
  db: DatabaseSync,
  issueId: string,
  key: string,
  placed: HeldRevision[],
  yielders: ReadonlyArray<{ row: HeldRevision; own: OwnRevision }>,
): void {
  const ordered = [...yielders].sort((a, b) => a.own.seq - b.own.seq || a.own.order - b.own.order);
  for (const { row, own } of ordered) {
    const at = placeRevision(placed, own.claimed, row);
    if (at.again) continue;
    const moved = { ...row, revision: at.revision, changeSummary: summaryAt(row.changeSummary, own.claimed, at.revision) };
    insertRevision(db, issueId, key, moved);
    placed.push(moved);
    renumberOwnEvents(db, issueId, key, own, at.revision);
    if (at.revision !== row.revision) {
      oweSettlement(db, { entity: "documentRevision", entityId: `${issueId}/${key}/${at.revision}`, field: "revision", from: String(row.revision) });
    }
  }
}

/**
 * The retraction events this device wrote for a revision of its own, naming the number the log
 * placed it at. The number was provisional when the event was written, as the revision's was,
 * and left alone the event named somebody else's live text as the retracted one. Every other
 * device writes the event under the number it placed the revision at (`heldRevision`), so the
 * operation that sends the revision again (`claims.ts`) carries none: it would be a second.
 *
 * The original outbox operation carries the local event seq. Two writes can share an instant,
 * and placing the first can give it the second's old number, so neither identifies the event.
 */
function renumberOwnEvents(db: DatabaseSync, issueId: string, key: string, own: OwnRevision | null, revision: number): void {
  if (own === null) return;
  stmt(db, 
    `UPDATE events SET payload = json_set(payload, '$.revision', ?)
      WHERE seq IN (SELECT json_extract(event.value, '$.seq')
                      FROM sync_outbox AS op, json_each(op.payload, '$.originEvents') AS event
                     WHERE op.client_seq = ?)
        AND issue_id = ? AND origin_seq IS NULL
        AND kind IN ('document_reverted', 'document_retracted', 'retraction_restored')
        AND json_extract(payload, '$.key') = ? AND json_extract(payload, '$.revision') IS NOT ?`,
  ).run(revision, own.order, issueId, key, revision);
}

/**
 * The revision an applied `documentRevision` operation ended up as: where the log placed it, or
 * the one it was the same as (`placeRevision`). Null when this device holds neither.
 */
export function heldRevision(db: DatabaseSync, payload: Record<string, unknown>): { revision: number; retracted: boolean } | null {
  const { issueId, key, revision } = payload;
  if (typeof issueId !== "string" || typeof key !== "string" || typeof revision !== "number") return null;
  const floor = Math.min(revision, writtenAs(payload.changeSummary) ?? revision);
  const same = heldRevisions(db, issueId, key).filter((row) => row.revision >= floor && sameRevision(row, payload));
  const held = same.find((row) => row.createdAt === payload.createdAt) ?? same[0];
  return held === undefined ? null : { revision: held.revision, retracted: held.retracted === 1 };
}

/** A snapshot's revision: at the number the log settled on (`read`, `hydrate.ts`). */
function placeFromSnapshot(
  db: DatabaseSync,
  issueId: string,
  key: string,
  incoming: HeldRevision,
  input: ApplyInput,
  read: SnapshotRead,
): void {
  const rows = heldRevisions(db, issueId, key);
  const own = ownRevisions(db, issueId, key);
  const later = (row: HeldRevision): boolean => laterOwn(own, row, read.cutoff) !== null;
  // A snapshot can contain both an earlier matching text and this writer's moved
  // revision. Keep the latter for its own claim, including its audit events.
  const claimed = writtenAs(incoming.changeSummary) ?? incoming.revision;
  const matches = (row: HeldRevision): boolean => {
    if (!sameRevision(row, incoming)) return false;
    const mine = ownRevisionOf(own, row);
    if (mine === null) return true;
    if (mine.claimed !== claimed) return false;
    return mine.seq <= read.cutoff || (row.author === incoming.author && row.createdAt === incoming.createdAt);
  };
  const settledHere = (revision: number): boolean => settledInRead(db, read, issueId, key, revision);
  const atNumber = rows.find((row) => row.revision === incoming.revision);
  if (atNumber !== undefined && matches(atNumber)) {
    // Set aside to this number a moment ago, its event still names the one it was written as.
    renumberOwnEvents(db, issueId, key, ownRevisionOf(own, atNumber), incoming.revision);
    if (!later(atNumber)) takeLogFields(db, issueId, key, incoming.revision, input);
    /**
     * This device's own, which the log has not reached, keeps its own fields — but its summary
     * says where the log placed it, and the log placed this very revision here. Kept, a revision
     * this device had set aside to this number read as never moved on this device alone.
     */ else db.prepare("UPDATE document_revisions SET change_summary = ? WHERE issue_id = ? AND key = ? AND revision = ?").run(incoming.changeSummary, issueId, key, incoming.revision);
    return;
  }
  // Held under another number: the log's placement replaces this device's.
  const held = rows
    .filter((row) => row.revision !== incoming.revision && !settledHere(row.revision) && matches(row))
    .sort((a, b) => a.revision - b.revision)[0];
  if (atNumber !== undefined) {
    // Keep the original claim identifiable while its row is parked above the snapshot.
    const aside = Math.max(...rows.map((row) => row.revision)) + 1;
    const summary = ownRevisionOf(own, atNumber) === null ? atNumber.changeSummary : summaryAt(atNumber.changeSummary, atNumber.revision, aside);
    stmt(db, "UPDATE document_revisions SET revision = ?, change_summary = ? WHERE issue_id = ? AND key = ? AND revision = ?")
      .run(aside, summary, issueId, key, atNumber.revision);
  }
  if (held === undefined) {
    insertRevision(db, issueId, key, incoming);
    return;
  }
  stmt(db, "UPDATE document_revisions SET revision = ? WHERE issue_id = ? AND key = ? AND revision = ?").run(incoming.revision, issueId, key, held.revision);
  renumberOwnEvents(db, issueId, key, ownRevisionOf(own, held), incoming.revision);
  if (!later(held)) takeLogFields(db, issueId, key, incoming.revision, input);
  // Moved to where the log placed this device's own, it says so, as above.
  else stmt(db, "UPDATE document_revisions SET change_summary = ? WHERE issue_id = ? AND key = ? AND revision = ?").run(incoming.changeSummary, issueId, key, incoming.revision);
}

/**
 * The log's time, author, summary and flags for a revision this device holds as the log's. A build
 * before this one dated a revision it applied by the operation, a millisecond off; a fold
 * before this one merged two revisions' fields into one row. What the snapshot says is what
 * every device that reads it holds. An older build's payload without a time or an author
 * takes its genuine create's, never a restore's (`canonicalCreate`).
 */
function takeLogFields(db: DatabaseSync, issueId: string, key: string, revision: number, input: ApplyInput): void {
  const where = "WHERE issue_id = ? AND key = ? AND revision = ?";
  const { payload } = input;
  const canonical = canonicalCreate(input);
  const createdAt = typeof payload.createdAt === "string" ? payload.createdAt : canonical?.at;
  const author = payload.author === null || typeof payload.author === "string" ? payload.author : (canonical?.actor ?? undefined);
  if (createdAt !== undefined) stmt(db, `UPDATE document_revisions SET created_at = ? ${where}`).run(createdAt, issueId, key, revision);
  if (author !== undefined) stmt(db, `UPDATE document_revisions SET author = ? ${where}`).run(author, issueId, key, revision);
  if ("changeSummary" in payload) {
    const summary = typeof payload.changeSummary === "string" ? payload.changeSummary : null;
    stmt(db, `UPDATE document_revisions SET change_summary = ? ${where}`).run(summary, issueId, key, revision);
  }
  if (typeof payload.instructions === "boolean") {
    stmt(db, `UPDATE document_revisions SET instructions = ? ${where}`).run(payload.instructions ? 1 : 0, issueId, key, revision);
  }
  // Absent says false here: every build that can retract names a retraction.
  stmt(db, `UPDATE document_revisions SET retracted = ? ${where}`).run(payload.retracted === true ? 1 : 0, issueId, key, revision);
}

/** Whether a snapshot read has applied its revision `revision` of a document yet. */
function settledInRead(db: DatabaseSync, read: SnapshotRead, issueId: string, key: string, revision: number): boolean {
  return stmt(db, "SELECT 1 AS hit FROM sync_applied WHERE op_id = ?").get(`${read.prefix}documentRevision ${issueId}/${key}/${revision}`) !== undefined;
}

/**
 * The end of a snapshot read, for every document: this device's own revisions the log has not
 * reached are placed after the log's (`placeOwnAgain`), and — when `rewind` — every other
 * revision the snapshot did not place is dropped. That is a revision the log does not hold: a
 * copy an older build made, or one pushed to an epoch a restore rewound (`design/sync.md`).
 * Without `rewind` (a join, whose rows are this workspace's own and are sent by the seed, or a
 * snapshot from a fold before this build) they stay where they are.
 */
export function settleRevisionsAfterRead(db: DatabaseSync, read: SnapshotRead, rewind: boolean): void {
  const documents = stmt(db, "SELECT DISTINCT issue_id AS issueId, key FROM document_revisions").all() as Array<{ issueId: string; key: string }>;
  for (const { issueId, key } of documents) {
    const rows = heldRevisions(db, issueId, key);
    const unsettled = rows.filter((row) => !settledInRead(db, read, issueId, key, row.revision));
    if (unsettled.length === 0) continue;
    const own = ownRevisions(db, issueId, key);
    const yielders: Array<{ row: HeldRevision; own: OwnRevision }> = [];
    const gone = new Set<number>();
    for (const row of unsettled) {
      const mine = laterOwn(own, row, read.cutoff);
      if (mine !== null) {
        yielders.push({ row, own: mine });
        gone.add(row.revision);
      } else if (rewind) {
        gone.add(row.revision);
      }
    }
    for (const revision of gone) deleteRevision(db, issueId, key, revision);
    placeOwnAgain(db, issueId, key, rows.filter((row) => !gone.has(row.revision)), yielders);
    writeHead(db, issueId, key, null);
  }
}

/**
 * The head: the highest revision, and that revision's time. The last revision applied is not
 * the head — a revision sent again under the number it moved to arrives after the ones above
 * it, and stamped the document with its older time on every device reading the tail.
 */
function writeHead(db: DatabaseSync, issueId: string, key: string, title: string | null): void {
  const top = stmt(db, "SELECT revision, created_at AS createdAt FROM document_revisions WHERE issue_id = ? AND key = ? ORDER BY revision DESC LIMIT 1")
    .get(issueId, key) as { revision: number; createdAt: string } | undefined;
  if (top === undefined) {
    stmt(db, "DELETE FROM documents WHERE issue_id = ? AND key = ?").run(issueId, key);
    return;
  }
  stmt(db, 
    `INSERT INTO documents (issue_id, key, current_revision, title, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (issue_id, key) DO UPDATE SET
       current_revision = excluded.current_revision,
       title            = COALESCE(excluded.title, title),
       updated_at       = excluded.updated_at`,
  ).run(issueId, key, top.revision, title, top.createdAt);
}

/** A bare `document` operation: the head pointer and its title, nothing else. */
function applyDocument(db: DatabaseSync, input: ApplyInput): boolean {
  const [issueId, key] = splitDocumentKey(input.entityId);
  if (!issueExists(db, issueId)) throw new ReferentMissing(`issue ${issueId}`, `issue ${issueId}`);
  const revision = typeof input.payload.currentRevision === "number" ? input.payload.currentRevision : 0;
  stmt(db, 
    `INSERT INTO documents (issue_id, key, current_revision, title, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (issue_id, key) DO UPDATE SET
       current_revision = MAX(current_revision, excluded.current_revision),
       title            = COALESCE(excluded.title, title),
       updated_at       = excluded.updated_at`,
  ).run(
    issueId,
    key,
    revision,
    typeof input.payload.title === "string" ? input.payload.title : null,
    input.at,
  );
  return true;
}

/** Exported so `conflicts.ts` reads a document's current value from the same key. */
export function splitDocumentKey(entityId: string): [string, string] {
  const slash = entityId.indexOf("/");
  if (slash < 0) {
    throw new StapleError("validation", `A document entity id must be "<issueId>/<key>": ${entityId}`);
  }
  return [entityId.slice(0, slash), entityId.slice(slash + 1)];
}

// Protocol 6 rejects a scope on a local item in "typed". A sibling field keeps
// that list readable by older clients. Bind watches to the original link so a
// stale snapshot cannot narrow a replacement link between the same tickets.
export function relationScopes(db: DatabaseSync, owner: string) {
  const rows = stmt(db, `SELECT blocker_id AS issueId, type, created_at AS createdAt, scope
    FROM relations WHERE blocked_id = ? AND type IN ('contract', 'may-affect') AND scope IS NOT NULL
    ORDER BY blocker_id, type`).all(owner) as Array<{ issueId: string; type: string; createdAt: string; scope: string }>;
  return rows.map(row => ({ ...row, scope: JSON.parse(row.scope) as string[] }));
}

export function validRelationScopes(value: unknown): value is ReturnType<typeof relationScopes> {
  if (!Array.isArray(value)) return false;
  try {
    return value.every(row => row && typeof row.issueId === "string" && typeof row.createdAt === "string"
      && (row.type === "contract" || row.type === "may-affect") && normalizePaths(row.scope)?.length);
  } catch { return false; }
}

/**
 * The whole blocker set for one blocked issue.
 *
 * Set replacement, not per-edge operations: the mutation deletes the set and
 * re-inserts it, so a receiver applying N creates would never learn about the
 * edges that were removed. `relations.id` is a local AUTOINCREMENT surrogate and
 * is not transported; the natural key is `(blocker_id, blocked_id, type)`, which
 * the `UNIQUE` constraint already declares.
 */
function applyRelation(db: DatabaseSync, input: ApplyInput): boolean {
  const blockedBy = input.payload.blockedBy;
  const typed = typedEdges(input.entityId, input.payload.typed);
  if ("typed" in input.payload && !typed) return false;
  const scope = input.payload.scope;
  if (scope !== undefined && !validRelationScopes(scope)) return false;
  if (!Array.isArray(blockedBy) && !typed && !scope) return false;
  if (!issueExists(db, input.entityId)) throw new ReferentMissing(`issue ${input.entityId}`, `issue ${input.entityId}`);
  // Defer the operation as a unit. A foreign endpoint need not be present here.
  for (const edge of typed ?? []) {
    if (!edge.repositoryId && !issueExists(db, edge.issueId)) throw new ReferentMissing(`issue ${edge.issueId} (producer of ${input.entityId})`, `issue ${edge.issueId}`);
  }
  if (Array.isArray(blockedBy)) writeBlockers(db, input.entityId, blockedBy, input);
  const watches = scope ?? (typed ? relationScopes(db, input.entityId) : undefined);
  if (typed) writeTypedEdges(db, input.entityId, typed);
  if (watches) {
    if (!typed) stmt(db, "UPDATE relations SET scope = NULL WHERE blocked_id = ? AND scope IS NOT NULL").run(input.entityId);
    const set = stmt(db, "UPDATE relations SET scope = ? WHERE blocked_id = ? AND blocker_id = ? AND type = ? AND created_at = ?");
    for (const row of watches) set.run(JSON.stringify(normalizePaths(row.scope)), input.entityId, row.issueId, row.type, row.createdAt);
  }
  // A folded snapshot can combine two offline choices before either writer
  // has settled their conflict. Keep the stricter gate active until the
  // resolution replaces both sets. Never suppress advisory edges.
  stmt(db, `DELETE FROM relations WHERE blocked_id = ? AND type = 'contract'
    AND blocker_id IN (SELECT blocker_id FROM relations WHERE blocked_id = ? AND type = 'blocks')`)
    .run(input.entityId, input.entityId);
  return true;
}

function writeBlockers(
  db: DatabaseSync,
  blockedId: string,
  blockers: readonly unknown[],
  input: ApplyInput,
): void {
  const ids = blockers.filter((id): id is string => typeof id === "string");
  for (const id of ids) {
    if (!issueExists(db, id)) throw new ReferentMissing(`issue ${id} (blocker of ${blockedId})`, `issue ${id}`);
  }
  /**
   * Each edge's own author and time: as the operation describes it (`edges`, which every
   * build since this one sends), else as this database already holds it, else the
   * operation's. The set is replaced — an edge it no longer names goes — but an edge it
   * still names is not re-made: re-inserted with the operation's actor and time, the
   * device that seeded the repository rewrote its own edges when its seed came back, and
   * every other device dated all of an issue's edges with one instant.
   */
  const described =
    input.payload.edges !== null && typeof input.payload.edges === "object" && !Array.isArray(input.payload.edges)
      ? (input.payload.edges as Record<string, { createdBy?: unknown; createdAt?: unknown }>)
      : {};
  /**
   * A set from a build that sends no `edges` — applied here in the ordered tail, where the
   * operation's actor and time are known. A device hydrating from the snapshot has neither
   * for the edges it added, so this device journals the edges as it now holds them, and the
   * fold carries them to every device (`settleOne` in `claims.ts`).
   */
  if (ids.length > 0 && input.payload.edges === undefined && input.opId !== null && typeof input.seq === "number") {
    oweSettlement(db, { entity: "relation", entityId: blockedId, field: "edges", from: "" });
  }
  const held = new Map(
    (
      stmt(db, "SELECT blocker_id, created_by, created_at FROM relations WHERE blocked_id = ? AND type = 'blocks'").all(blockedId) as Array<{
        blocker_id: string;
        created_by: string | null;
        created_at: string;
      }>
    ).map((row) => [row.blocker_id, row]),
  );
  const remove = stmt(db, "DELETE FROM relations WHERE blocker_id = ? AND blocked_id = ? AND type = 'blocks'");
  for (const id of held.keys()) if (!ids.includes(id)) remove.run(id, blockedId);
  const upsert = stmt(db, 
    `INSERT INTO relations (blocker_id, blocked_id, type, created_by, created_at)
     VALUES (?, ?, 'blocks', ?, ?)
     ON CONFLICT (blocker_id, blocked_id, type) DO UPDATE SET created_by = excluded.created_by, created_at = excluded.created_at`,
  );
  for (const id of ids) {
    const facts = described[id];
    const kept = held.get(id);
    const createdAt = typeof facts?.createdAt === "string" ? facts.createdAt : (kept?.created_at ?? input.at);
    const createdBy =
      facts !== undefined && (typeof facts.createdBy === "string" || facts.createdBy === null)
        ? facts.createdBy
        : kept !== undefined
          ? kept.created_by
          : input.actor;
    upsert.run(id, blockedId, createdBy, createdAt);
  }
}

/**
 * A project row.
 *
 * `source` is preserved on the way in when the incoming value is null and this
 * row is `source_kind = 'local'` — the redaction's other half. *"That value is
 * replaced with `null` on the way out and the local value is preserved on the way
 * in."* Without this, one round trip through the server would erase every local
 * project's path.
 */
function applyProject(db: DatabaseSync, input: ApplyInput): boolean {
  if (input.verb === "delete") {
    /**
     * Deleting a project detaches its issues rather than cascading. `issues.
     * project_id` has no `ON DELETE` clause, and the local mutation journals the
     * detachment as its own `issue.update` per issue — so those arrive
     * separately and this only has to remove the row.
     */
    return tombstone(db, input, "projects", "id");
  }

  const payload = { ...input.payload };
  if (payload.source === null) {
    const kind =
      typeof payload.sourceKind === "string"
        ? payload.sourceKind
        : ((
            stmt(db, "SELECT source_kind FROM projects WHERE id = ?").get(input.entityId) as
              | { source_kind: string | null }
              | undefined
          )?.source_kind ?? null);
    if (kind === "local") delete payload.source;
  }

  const pairs = project(payload, PROJECT_COLUMNS);
  settleProjectSlug(db, input, pairs);
  const exists = stmt(db, "SELECT 1 AS hit FROM projects WHERE id = ?").get(input.entityId) as
    | { hit: number }
    | undefined;

  if (exists) {
    if (pairs.length > 0) updateRow(db, "projects", "id", input.entityId, pairs);
    return true;
  }
  /**
   * A project this database does not hold, and no slug: its create has not arrived. It
   * used to be inserted anyway with its UUID for a slug — a row that looked real, named
   * nobody, and never matched the device that made it. See `insertIssue`.
   */
  if (typeof payload.slug !== "string") {
    throw new ReferentMissing(`the create of project ${input.entityId}, which no operation so far has carried`, `project ${input.entityId}`);
  }

  const values = new Map(pairs);
  values.set("id", input.entityId);
  if (!values.has("name")) values.set("name", values.get("slug"));
  if (!values.has("created_at")) values.set("created_at", input.at);
  if (!values.has("updated_at")) values.set("updated_at", input.at);
  const columns = [...values.keys()];
  stmtBounded(
    db,
    `INSERT INTO projects (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  ).run(...([...values.values()] as never[]));
  return true;
}

/**
 * Two devices creating a project of the same slug: the earlier claim in the log keeps it
 * (`claims.ts`). The later one takes the first free `<slug>-N` here — a stand-in, since
 * slugs are compared by people rather than by other rows — and when it is this device's
 * own, this device journals the slug it now has, so every device and the fold agree.
 * Rewrites `pairs` in place.
 */
function settleProjectSlug(db: DatabaseSync, input: ApplyInput, pairs: Array<[string, unknown]>): void {
  const index = pairs.findIndex(([column]) => column === "slug");
  if (index < 0) return;
  const slug = pairs[index]![1];
  if (typeof slug !== "string") return;
  const holder = stmt(db, "SELECT id FROM projects WHERE slug = ? AND id <> ?").get(slug, input.entityId) as
    | { id: string }
    | undefined;
  if (!holder) return;
  const free = (): string => {
    let n = 2;
    while (stmt(db, "SELECT 1 AS hit FROM projects WHERE slug = ?").get(`${slug}-${n}`)) n += 1;
    return `${slug}-${n}`;
  };
  if (holderYields(db, "project", holder.id, ["slug"], claimSeqOf(input, ["slug"]))) {
    stmt(db, "UPDATE projects SET slug = ? WHERE id = ?").run(free(), holder.id);
    oweSettlement(db, { entity: "project", entityId: holder.id, field: "slug", from: slug });
  } else if (heldAheadOfRead(db, input, "project", holder.id)) {
    // Held only as this device had it: the snapshot's order decides (`heldAheadOfRead`).
    stmt(db, "UPDATE projects SET slug = ? WHERE id = ?").run(free(), holder.id);
  } else if (stmt(db, "SELECT 1 AS hit FROM projects WHERE id = ?").get(input.entityId)) {
    // An existing project keeps the slug it has — which is never this one, the index being
    // unique. The case is this device's own create coming back after it gave the slug up.
    pairs.splice(index, 1);
  } else {
    pairs[index] = ["slug", free()];
  }
}

/** The sentinel entity id the vocabulary ORDER travels on. Mirrors `store.ts`. */
const VOCABULARY_ORDER_ID = "@order";

/**
 * A status or kind row, or the singleton that carries their order.
 *
 * The order is one entity — `@order` — because sort positions are the same class
 * of problem as ranks: two devices reordering offline produce numbers that mean
 * nothing to each other. Sending the list and recomputing the positions on
 * arrival is the only merge that does not invent an order neither human asked
 * for.
 */
function applyVocabulary(
  db: DatabaseSync,
  input: ApplyInput,
  table: "workspace_statuses" | "workspace_kinds",
): boolean {
  if (input.entityId === VOCABULARY_ORDER_ID) {
    const order = input.payload.order;
    if (!Array.isArray(order)) return false;
    const write = stmt(db, `UPDATE ${table} SET sort_order = ? WHERE id = ?`);
    // Two passes: `sort_order` is not unique, but writing final positions in one
    // pass over a list that is a permutation of itself is still the shape that
    // trips a unique index the day somebody adds one. Cheap insurance.
    order.forEach((id, index) => {
      if (typeof id === "string") write.run(-(index + 1), id);
    });
    order.forEach((id, index) => {
      if (typeof id === "string") write.run((index + 1) * 1000, id);
    });
    /**
     * And every entry the order does not name goes after it, in the order it had.
     *
     * An order lists what its author held when it was written. An entry added since —
     * here, or concurrently on another device — is not in it, and left at its old
     * position it would land wherever that number happens to fall among the new ones: on
     * the device that wrote the order, reading its own order back on the next pull, a
     * status added after it jumped to the top. After the listed ones is where a receiver
     * puts an entry it has never seen, so every device ends in the same order.
     */
    const listed = new Set(order.filter((id): id is string => typeof id === "string"));
    const rest = (stmt(db, `SELECT id FROM ${table} ORDER BY sort_order, id`).all() as Array<{ id: string }>).filter(
      (row) => !listed.has(row.id),
    );
    rest.forEach((row, index) => write.run((listed.size + index + 1) * 1000, row.id));
    return true;
  }

  if (input.verb === "delete") {
    /**
     * A vocabulary delete carries `migrateTo`, and the rows that moved are
     * journaled as their own `issue.update` operations by the originating
     * device (`removeStatus`, `removeKind`). So this removes the definition and
     * nothing else — re-running the migration locally would be a second,
     * conflicting authority over rows the origin has already decided about.
     *
     * A built-in is removed like any other. Every device starts with the same
     * built-ins, but a person can remove one (`removeStatus` allows it, under the
     * same guards), and skipping it here left that status on every device but the
     * one where it was removed — and on none that hydrated from the snapshot, which
     * folds the delete.
     */
    writeTombstone(db, input);
    moveOffRemoved(db, input, table === "workspace_statuses" ? "status" : "kind");
    stmt(db, `DELETE FROM ${table} WHERE id = ?`).run(input.entityId);
    return true;
  }

  const label = input.payload.label;
  const category = input.payload.category;
  /**
   * Whether it is a built-in, from its create (`isBuiltin`). A device holds the built-ins
   * from its own migrations, so one removed and added back arrived, on a device hydrating
   * after, over the built-in it already had — and stayed a built-in there alone, while every
   * device that read the removal in the tail held the one added back. A create from a build
   * before this one says nothing; the service's fold says it for a create after a delete
   * (`worker/src/fold.ts`).
   */
  const builtinValue = input.verb === "create" ? (input.payload.isBuiltin ?? input.payload.is_builtin) : undefined;
  const builtin = typeof builtinValue === "boolean" ? (builtinValue ? 1 : 0) : null;
  const exists = stmt(db, `SELECT 1 AS hit FROM ${table} WHERE id = ?`).get(input.entityId) as
    | { hit: number }
    | undefined;

  if (!exists) {
    /**
     * A status is its category — every guard in the store keys off it — and only its
     * create carries one. A status this database does not hold, arriving without one, is
     * an update whose create has not arrived; it used to be inserted under a category
     * that does not exist. See `insertIssue`.
     */
    if (table === "workspace_statuses" && typeof category !== "string") {
      throw new ReferentMissing(`the create of status ${input.entityId}, which no operation so far has carried`, `status ${input.entityId}`);
    }
    const next = stmt(db, `SELECT COALESCE(MAX(sort_order), 0) + 1000 AS n FROM ${table}`).get() as {
      n: number;
    };
    if (table === "workspace_statuses") {
      stmt(db, 
        `INSERT INTO workspace_statuses (id, label, category, sort_order, is_builtin) VALUES (?, ?, ?, ?, ?)`,
      ).run(
        input.entityId,
        typeof label === "string" ? label : input.entityId,
        typeof category === "string" ? category : "open",
        next.n,
        builtin ?? 0,
      );
    } else {
      stmt(db, 
        `INSERT INTO workspace_kinds (id, label, sort_order, is_builtin) VALUES (?, ?, ?, ?)`,
      ).run(input.entityId, typeof label === "string" ? label : input.entityId, next.n, builtin ?? 0);
    }
    return true;
  }

  if (builtin !== null) stmt(db, `UPDATE ${table} SET is_builtin = ? WHERE id = ?`).run(builtin, input.entityId);
  /**
   * A create puts its entry last, wherever this device held it — as it puts one this device
   * never held. The rule is one for every device: a built-in removed and added back went last
   * on the device that did it and on every device reading the tail, and stayed where its
   * migration put it on a device hydrating afterwards; a built-in a restore sent again as a
   * create stayed put on devices that held it and went last on one that joined, because a
   * snapshot's order leaves out an entry created after it (`withoutStalePlaces`,
   * `hydrate.ts`). An order written after the create places it. A genuine create only: what a
   * restore stages is not one (`atIsCreate`). This device's own create coming back is placed the
   * same way: where this device put it was its own choice, and a device that added another entry
   * concurrently, landing earlier in the log, holds that one first — as the log does, and as a
   * fresh device does. Nothing locally chosen outlives the acknowledgement; the order this device
   * wrote with the create, later in the log, places it again as it does everywhere.
   */
  if (input.verb === "create" && input.atIsCreate === true) {
    const last = stmt(db, `SELECT COALESCE(MAX(sort_order), 0) + 1000 AS n FROM ${table} WHERE id <> ?`).get(input.entityId) as { n: number };
    stmt(db, `UPDATE ${table} SET sort_order = ? WHERE id = ?`).run(last.n, input.entityId);
  }

  if (typeof label === "string") {
    stmt(db, `UPDATE ${table} SET label = ? WHERE id = ?`).run(label, input.entityId);
  }
  if (table === "workspace_statuses" && typeof category === "string") {
    stmt(db, "UPDATE workspace_statuses SET category = ? WHERE id = ?").run(
      category,
      input.entityId,
    );
  }
  return true;
}

function settingDefinition(key: string): SettingDefinition | null {
  return SETTING_DEFINITIONS.find((definition) => definition.key === key) ?? null;
}

/**
 * A `setting:*` meta row.
 *
 * DIVERGENCE, and a small one worth naming: the seam journals `{ value }` and not
 * the `{ v, value }` storage envelope, so the definition VERSION does not travel.
 * For a key this build has a definition for that costs nothing — the value is
 * re-encoded at this build's version, which is what a local write would have
 * done. For a key it has never heard of, the value is preserved but is stored at
 * version 1, which is the one case where an older device round-tripping a newer
 * device's setting does not reproduce it byte for byte. The contract's promise is
 * that the setting is *preserved*, and it is; exact envelope fidelity needs the
 * version in the payload, which is an emitter change.
 */
function applySetting(db: DatabaseSync, input: ApplyInput): boolean {
  const metaKey = settingMetaKey(input.entityId);
  if (input.verb === "delete") {
    // A tombstone, as for every deletion: a late `update` of this setting is turned away,
    // and a `create` — a reset setting set again — lifts it (`applyToDatabase`).
    writeTombstone(db, input);
    stmt(db, "DELETE FROM meta WHERE key = ?").run(metaKey);
    return true;
  }
  if (!("value" in input.payload)) return false;

  const definition = settingDefinition(input.entityId);
  const encoded = definition
    ? encodeStoredSetting(definition, input.payload.value as never)
    : JSON.stringify({ v: 1, value: input.payload.value });

  stmt(db, 
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(metaKey, encoded);
  return true;
}

/**
 * A milestone: its dates, its whole ordered membership, or both.
 *
 * `replace` is the ordered-collection verb and this is one of the two entities it
 * is for. `rank` is never transported — it is recomputed densely from list order
 * inside this transaction — which is what makes `UNIQUE (milestone_id, rank)`
 * structurally unreachable no matter what two devices did offline.
 *
 * ## Why membership is recognised by its shape rather than by the verb
 *
 * A `members` array means "these are the members, in this order", and it means that
 * regardless of which verb carried it. Gating on `verb === "replace"` made this
 * handler's correctness depend on a verb surviving every hop of the wire, and when
 * the snapshot route did not carry one, membership was not dropped loudly — it fell
 * through to the dates branch and wrote two NULLs over the milestone instead.
 *
 * `applyQueue` has always keyed off `payload.order` for the same reason. The two
 * ordered collections now agree, and a verb that goes missing again costs a
 * diagnosis rather than a silent hydration into the wrong state.
 *
 * ## Why every facet is applied, and only the facets the payload named (STA-259)
 *
 * A milestone holds two facts that travel as two different payload shapes against the
 * same entity key: dates as `{ targetDate, startDate }`, membership as `{ members }`.
 * This handler used to treat them as alternatives — apply the members and RETURN, else
 * write the dates — and both halves of that were wrong the moment one payload carried
 * both, which is exactly what a fold produces. A snapshot ships one entity per entity
 * and a restore materialises one operation per folded entity, so there is no server-side
 * way to split them back apart; the receiver has to apply what it was handed.
 *
 *   - Members present and dates ignored was a silent DROP.
 *   - Absent date keys written as NULL was a silent OVERWRITE, which is worse: it
 *     destroyed values that were never in question. An operation about membership said
 *     nothing whatsoever about dates, and this wrote both of them to NULL.
 *
 * So each facet is applied when, and only when, the payload names it. The distinction
 * that carries the weight is PRESENT-AND-NULL versus ABSENT: `{ targetDate: null }`
 * means "cleared" and is honoured, which is how `MilestoneStore.update` clears a date;
 * no `targetDate` key at all means "I have no opinion" and the stored value stands. A
 * payload naming neither facet is a no-op rather than an eraser.
 */
function applyMilestone(db: DatabaseSync, input: ApplyInput): boolean {
  input = { ...input, payload: coordinationPayload("milestone", input.entityId, input.payload) };
  const members = input.payload.members;
  const hasMembers = Array.isArray(members);
  const hasTarget = "targetDate" in input.payload;
  const hasStart = "startDate" in input.payload;
  const hasUpdated = typeof input.payload.updatedAt === "string";
  /**
   * Criterion marks (`criterion<n>`, `milestone-goal.ts`): each key is one criterion's mark,
   * applied only when named, like every other facet; a null value clears it. A value that is
   * not a mark is ignored rather than written half-formed.
   */
  const marks = Object.keys(input.payload)
    .map((key) => ({ key, position: criterionMarkPosition(key) }))
    .filter((entry): entry is { key: string; position: number } => entry.position !== null);
  /**
   * An idea's links (`planLink.<issue id>`, `plan-links.ts`) ride the same entity in the same
   * way: one field per link, a null unlinks, a value that is not a link is ignored.
   */
  const links = Object.keys(input.payload)
    .map((key) => ({ key, issueId: planLinkIssue(key) }))
    .filter((entry): entry is { key: string; issueId: string } => entry.issueId !== null);
  /** And its task breakdown rows (`planRow.<row id>`, `plan-rows.ts`): one field per row, a null removes it. */
  const rows = Object.keys(input.payload)
    .map((key) => ({ key, rowId: planRowId(key) }))
    .filter((entry): entry is { key: string; rowId: string } => entry.rowId !== null);
  /** And the records it waits on (`planBlocker.<record id>`, `plan-blockers.ts`): one field per edge, a null removes it. */
  const blockers = Object.keys(input.payload)
    .map((key) => ({ key, blockerId: planBlockerId(key) }))
    .filter((entry): entry is { key: string; blockerId: string } => entry.blockerId !== null);
  const coordinated = Object.keys(milestoneTables).some((key) => Array.isArray(input.payload[key]));
  const fieldsOnly = marks.length + links.length + rows.length + blockers.length + Number(coordinated);
  if (!hasMembers && !hasTarget && !hasStart && !hasUpdated && fieldsOnly === 0) return false;

  if (!issueExists(db, input.entityId)) throw new ReferentMissing(`milestone ${input.entityId}`, `issue ${input.entityId}`);
  const priorStreams = Array.isArray(input.payload.streams) ? milestoneStreams(db, input.entityId) : undefined;
  if (coordinated) writeMilestoneCoordination(db, input.entityId, input.payload);
  for (const { key, position } of marks) {
    const value = input.payload[key];
    const mark = value === null ? null : criterionMarkFromValue(position, value);
    if (value !== null && mark === null) continue;
    writeCriterionMark(db, input.entityId, position, mark === null ? null : criterionMarkValue(mark));
  }
  for (const { key, issueId } of links) {
    const value = input.payload[key];
    const link = value === null ? null : planLinkFromValue(value);
    if (value !== null && link === null) continue;
    writePlanLink(db, input.entityId, issueId, link);
  }
  for (const { key, rowId } of rows) {
    const value = input.payload[key];
    const row = value === null ? null : planRowFromValue(value);
    if (value !== null && row === null) continue;
    writePlanRow(db, input.entityId, rowId, row);
  }
  for (const { key, blockerId } of blockers) {
    const edge = planBlockerFromValue(input.payload[key]);
    if (edge === undefined) continue;
    writePlanBlocker(db, input.entityId, blockerId, edge);
  }
  /**
   * When the milestone last changed, as the device that changed it wrote it: the payload's
   * `updatedAt`, which every build since this one sends (`journal.ts`, the row diff). An
   * older build's operation says nothing, and its time in the log stands in — the
   * operation's own time in the tail, the last write's in a snapshot (`snapshotToInput`),
   * never the moment this device happened to apply it.
   */
  const updatedAt = hasUpdated ? (input.payload.updatedAt as string) : (input.lastWriteAt ?? input.at);
  if (hasUpdated && !hasMembers && !hasTarget && !hasStart) {
    stmt(db, 
      `INSERT INTO milestone_meta (issue_id, updated_at) VALUES (?, ?)
       ON CONFLICT (issue_id) DO UPDATE SET updated_at = excluded.updated_at`,
    ).run(input.entityId, updatedAt);
  }

  if (hasMembers) {
    const ids = members.filter((id): id is string => typeof id === "string");
    for (const id of ids) {
      if (!issueExists(db, id)) throw new ReferentMissing(`issue ${id} (member of ${input.entityId})`, `issue ${id}`);
    }

    const held = entryMetadata(
      stmt(db, 
          `SELECT issue_id, added_by, added_at, note FROM milestone_members
            WHERE milestone_id = ? OR issue_id IN (SELECT value FROM json_each(?))`,
        )
        .all(input.entityId, JSON.stringify(ids)) as unknown as EntryRow[],
    );
    stmt(db, "DELETE FROM milestone_members WHERE milestone_id = ?").run(input.entityId);
    const ranks = renumberedRanks(ids.length);
    const insert = stmt(db, 
      `INSERT INTO milestone_members (issue_id, milestone_id, rank, added_by, added_at, note)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (issue_id) DO UPDATE SET
         milestone_id = excluded.milestone_id, rank = excluded.rank,
         added_by = excluded.added_by, added_at = excluded.added_at, note = excluded.note`,
    );
    ids.forEach((id, index) => {
      const entry = entryFor(id, input, held);
      insert.run(id, input.entityId, ranks[index]!, entry.addedBy, entry.addedAt, entry.note);
    });

    /**
     * `members_revision` is a device-local CAS counter for the local editor and
     * does not replicate; it is bumped on apply like any other local write so
     * that an open editor's optimistic-concurrency check notices the change.
     */
    stmt(db, 
      `INSERT INTO milestone_meta (issue_id, members_revision, updated_at)
       VALUES (?, 1, ?)
       ON CONFLICT (issue_id) DO UPDATE SET
         members_revision = members_revision + 1, updated_at = excluded.updated_at`,
    ).run(input.entityId, updatedAt);
  }

  if (hasTarget || hasStart) {
    const target = input.payload.targetDate;
    const start = input.payload.startDate;
    /**
     * The `CASE` is the "silent about what it did not name" rule, in SQL. On INSERT the
     * row is new and an unnamed column is null because it has no prior value to keep; on
     * conflict, an unnamed column keeps the value it already had rather than taking the
     * null this statement had to bind for it.
     */
    stmt(db, 
      `INSERT INTO milestone_meta (issue_id, target_date, start_date, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (issue_id) DO UPDATE SET
         target_date = CASE WHEN ? = 1 THEN excluded.target_date ELSE milestone_meta.target_date END,
         start_date  = CASE WHEN ? = 1 THEN excluded.start_date  ELSE milestone_meta.start_date  END,
         updated_at  = excluded.updated_at`,
    ).run(
      input.entityId,
      typeof target === "string" ? target : null,
      typeof start === "string" ? start : null,
      updatedAt,
      hasTarget ? 1 : 0,
      hasStart ? 1 : 0,
    );
  }

  if (hasMembers || coordinated) reconcileStoredStreams(db, input.entityId, input.payload, priorStreams);

  // Stream, reference and membership edits share a local revision. Update it after any
  // metadata insert, once per edit, without giving a metadata-free owner a row.
  if (!hasMembers && (Array.isArray(input.payload.refs) || Array.isArray(input.payload.streams) || Array.isArray(input.payload.checkpointLinks))) {
    stmt(db, "UPDATE milestone_meta SET members_revision = members_revision + 1 WHERE issue_id = ?").run(input.entityId);
  }

  return true;
}

interface EntryRow {
  issue_id: string;
  added_by: string;
  added_at: string;
  note: string | null;
}

interface EntryMetadata {
  readonly addedBy: string;
  readonly addedAt: string;
  readonly note: string | null;
}

function entryMetadata(rows: readonly EntryRow[]): Map<string, EntryMetadata> {
  return new Map(rows.map((row) => [row.issue_id, { addedBy: row.added_by, addedAt: row.added_at, note: row.note }]));
}

/**
 * Who added one entry of an ordered collection, when, and with what note.
 *
 * The list travels as ids, because the ORDER is what is contested and what the rank
 * is recomputed from; the per-entry facts travel beside it, in `entries`, keyed by
 * issue id — `design/sync.md`: *"`added_by`, `added_at` and `note` ride along"*. Before
 * they did, a note written on one device never reached another, and every apply wrote
 * the applying operation's actor and time over every entry, so a plan reordered on one
 * device erased every other device's record of who queued what.
 *
 * An operation that says nothing about an entry — one from a build before `entries`,
 * or a conflict resolution that carries only the order — leaves what this database
 * already holds for it. Only an entry nobody has described takes the operation's actor
 * and time.
 */
function entryFor(id: string, input: ApplyInput, held: Map<string, EntryMetadata>): EntryMetadata {
  const described = input.payload.entries;
  const carried =
    described !== null && typeof described === "object" && !Array.isArray(described)
      ? (described as Record<string, unknown>)[id]
      : undefined;
  if (carried !== null && typeof carried === "object" && !Array.isArray(carried)) {
    const entry = carried as Record<string, unknown>;
    return {
      addedBy: typeof entry.addedBy === "string" ? entry.addedBy : (held.get(id)?.addedBy ?? input.actor ?? "sync"),
      addedAt: typeof entry.addedAt === "string" ? entry.addedAt : (held.get(id)?.addedAt ?? input.at),
      note: typeof entry.note === "string" ? entry.note : null,
    };
  }
  return held.get(id) ?? { addedBy: input.actor ?? "sync", addedAt: input.at, note: null };
}

/**
 * The plan, replaced whole.
 *
 * `queue_entries.rank` is `UNIQUE` across the WHOLE table rather than per
 * container, which makes it the worst case in the schema for a per-row merge and
 * is exactly why no per-row queue operation exists on the wire. The delete and
 * re-insert happen in one transaction, so the constraint is never observed in an
 * intermediate state.
 */
function applyQueue(db: DatabaseSync, input: ApplyInput): boolean {
  const order = input.payload.order;
  if (!Array.isArray(order)) return false;
  const ids = order.filter((id): id is string => typeof id === "string");
  for (const id of ids) {
    if (!issueExists(db, id)) throw new ReferentMissing(`issue ${id} (queued)`, `issue ${id}`);
  }

  const held = entryMetadata(
    stmt(db, "SELECT issue_id, added_by, added_at, note FROM queue_entries").all() as unknown as EntryRow[],
  );
  stmt(db, "DELETE FROM queue_entries").run();
  const ranks = renumberedRanks(ids.length);
  const insert = stmt(db, 
    "INSERT INTO queue_entries (issue_id, rank, added_by, added_at, note) VALUES (?, ?, ?, ?, ?)",
  );
  ids.forEach((id, index) => {
    const entry = entryFor(id, input, held);
    insert.run(id, ranks[index]!, entry.addedBy, entry.addedAt, entry.note);
  });

  // The local CAS token, bumped so an open editor notices. Local, never sent.
  stmt(db, 
    `INSERT INTO meta (key, value) VALUES ('queue_revision', '1')
     ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`,
  ).run();
  return true;
}

// -------------------------------------------------------------------- leases

/**
 * A pulled lease operation, projected onto the checkout model.
 *
 * *"Pulled lease operations project deterministically onto `checkout_agent` and
 * `checkout_at`, so `ls`, `show` and `inbox` keep rendering the fields they
 * already render; the token and the server expiry live in the sync tables, not
 * in new `issues` columns."*
 *
 * ## Deterministic means "a function of the operations, and of nothing else"
 *
 * Not of the clock, and not of arrival order. Every decision below is a
 * comparison of fencing tokens, which are allocated by one counter on one server
 * and are therefore totally ordered no matter which device is reading them. Two
 * machines that apply the same operations reach the same two columns, whatever
 * order the pages arrived in and whatever their clocks say.
 *
 * `expires_at` is written and never read. Nothing here — nothing anywhere in the
 * client — decides that a lease has ended by looking at a timestamp. Expiry is
 * the server's, and the way that stays true is that the client has no code that
 * could make the other choice.
 *
 * ## Why a delete names its holder
 *
 * A release that arrives after a takeover must not free work the new holder is
 * doing. The tombstone-shaped instinct — "delete means gone" — is wrong for a
 * lease, because a lease is a claim on a slot that somebody else may now own.
 * So a delete clears the checkout only when the holder it names is still the
 * holder, and its fencing token is not older than the row it is trying to clear.
 */
function applyLease(db: DatabaseSync, input: ApplyInput): boolean {
  if (!issueExists(db, input.entityId)) {
    throw new ReferentMissing(`issue ${input.entityId} (subject of a lease)`, `issue ${input.entityId}`);
  }

  const payload = input.payload;
  const incoming = typeof payload.fencingToken === "number" ? payload.fencingToken : null;
  const holder = typeof payload.holder === "string" ? payload.holder : input.actor;
  const existing = stmt(db, "SELECT fencing_token AS token, holder FROM sync_leases WHERE entity_id = ?")
    .get(input.entityId) as { token: number; holder: string } | undefined;

  if (input.verb === "delete") {
    /**
     * Stale on either axis is ignored: an older token, or a holder who is no
     * longer the one recorded. Both describe a release for a lease generation
     * that has already been superseded, and acting on either would hand a
     * running agent's work back to the pool.
     */
    if (existing && incoming !== null && incoming < existing.token) return false;
    if (existing && holder !== null && existing.holder !== holder) return false;

    stmt(db, "DELETE FROM sync_leases WHERE entity_id = ?").run(input.entityId);
    stmt(db, 
      `UPDATE issues SET checkout_agent = NULL, checkout_at = NULL, updated_at = ?
        WHERE id = ? AND checkout_agent = ?`,
    ).run(input.at, input.entityId, holder);
    return true;
  }

  if (incoming === null || holder === null) return false;
  // A create or an update carrying a superseded token is a replay. Keeping the
  // newer row is the whole reason the mirror is fenced as well as the server.
  if (existing && incoming < existing.token) return false;

  const serverExpiresAt =
    typeof payload.serverExpiresAt === "string" ? payload.serverExpiresAt : null;
  if (serverExpiresAt === null) return false;
  const acquiredAt = typeof payload.acquiredAt === "string" ? payload.acquiredAt : input.at;
  const renewedAt = typeof payload.renewedAt === "string" ? payload.renewedAt : null;
  const deviceId = typeof payload.deviceId === "string" ? payload.deviceId : input.deviceId;

  stmt(db, 
    `INSERT INTO sync_leases
       (entity_id, fencing_token, holder, device_id, server_expires_at, acquired_at, renewed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (entity_id) DO UPDATE SET
       fencing_token     = excluded.fencing_token,
       holder            = excluded.holder,
       device_id         = excluded.device_id,
       server_expires_at = excluded.server_expires_at,
       acquired_at       = excluded.acquired_at,
       renewed_at        = excluded.renewed_at`,
  ).run(input.entityId, incoming, holder, deviceId, serverExpiresAt, acquiredAt, renewedAt);

  /**
   * The projection. `acquired_at` and not `input.at`: the checkout time a human
   * reads should be when the lease was granted, by the clock that granted it,
   * not when the operation happened to be journaled on the far machine.
   *
   * A renewal moves nothing here. It extends an expiry that no local surface
   * renders and that no local decision reads; rewriting `checkout_at` on every
   * beat would make an issue's age reset every thirty seconds.
   */
  if (input.verb === "create") {
    stmt(db, 
      "UPDATE issues SET checkout_agent = ?, checkout_at = ?, updated_at = ? WHERE id = ?",
    ).run(holder, acquiredAt, input.at, input.entityId);
  }
  return true;
}

// ---------------------------------------------------------------- tombstones

function isTombstoned(db: DatabaseSync, entity: string, entityId: string): boolean {
  const row = stmt(db, "SELECT 1 AS hit FROM sync_tombstones WHERE entity = ? AND entity_id = ?")
    .get(entity, entityId) as { hit: number } | undefined;
  return row !== undefined;
}

/**
 * Write the tombstone, then remove the row.
 *
 * That order is the contract's: *"the local row is removed only after the
 * tombstone is durable in the same transaction."* A crash between them leaves
 * either both or neither, and "tombstone without row" is the harmless one.
 */
function tombstone(db: DatabaseSync, input: ApplyInput, table: string, key: string): boolean {
  writeTombstone(db, input);
  stmt(db, `DELETE FROM ${table} WHERE ${key} = ?`).run(input.entityId);
  return true;
}

function writeTombstone(db: DatabaseSync, input: ApplyInput): void {
  stmt(db, 
    `INSERT INTO sync_tombstones (entity, entity_id, deleted_at, device_id, op_id)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (entity, entity_id) DO NOTHING`,
  ).run(input.entity, input.entityId, input.at, input.deviceId, input.opId);
}

// --------------------------------------------------------------------- utils

function updateRow(
  db: DatabaseSync,
  table: string,
  key: string,
  id: string,
  pairs: Array<[string, unknown]>,
): void {
  const set = pairs.map(([column]) => `${column} = ?`).join(", ");
  stmtBounded(db, `UPDATE ${table} SET ${set} WHERE ${key} = ?`).run(
    ...([...pairs.map(([, value]) => value), id] as never[]),
  );
}

/**
 * Set the local entity version to what the server folded.
 *
 * Called on the bootstrap path only. An incremental apply must NOT do this: the
 * local version counts this device's own journaled mutations too, and overwriting
 * it with the server's fold count would make the next local operation claim a
 * `baseVersion` that the receiver has already seen.
 */
/**
 * The entity version this device currently holds, or 0 when it holds none.
 *
 * Read by the bootstrap immediately BEFORE {@link setEntityVersion}, because the
 * two answers differ on exactly the path that matters: a re-bootstrap carries a
 * counter across an epoch change, and inherited provenance has to be expressed on
 * the counter in use rather than on the fold's restarted one.
 */
export function localEntityVersion(db: DatabaseSync, entity: string, entityId: string): number {
  const row = stmt(db, "SELECT version FROM sync_entity_versions WHERE entity = ? AND entity_id = ?")
    .get(entity, entityId) as { version: number } | undefined;
  return row?.version ?? 0;
}

export function setEntityVersion(
  db: DatabaseSync,
  entity: string,
  entityId: string,
  version: number,
): void {
  stmt(db, 
    `INSERT INTO sync_entity_versions (entity, entity_id, version) VALUES (?, ?, ?)
     ON CONFLICT (entity, entity_id) DO UPDATE SET version = MAX(version, excluded.version)`,
  ).run(entity, entityId, version);
}

/**
 * Bump the local entity version by one, the way a journaled mutation would.
 *
 * An applied remote operation is a mutation of this entity as far as this
 * database is concerned, so its version has to move — otherwise the next local
 * edit would carry a `baseVersion` from before the remote change and every
 * receiver would read it as a conflict.
 */
export function bumpEntityVersion(db: DatabaseSync, entity: string, entityId: string): void {
  stmt(db, 
    `INSERT INTO sync_entity_versions (entity, entity_id, version) VALUES (?, ?, 1)
     ON CONFLICT (entity, entity_id) DO UPDATE SET version = version + 1`,
  ).run(entity, entityId);
}
