/**
 * Conflicts: detection, preservation, and explicit resolution.
 *
 * Contract: `design/sync.md`, "Conflicts are preserved, never resolved silently".
 *
 * ## The one rule everything here serves
 *
 * **No path applies last-write-wins.** Before this file existed, two devices
 * editing one field offline both ended up holding whichever value carried the
 * higher server `seq` — the loser was overwritten in place, with nothing
 * anywhere recording that there had been two answers. That is the behaviour this
 * module removes, and the negative assertion at the top of
 * `test/cloud-conflicts.test.ts` is what pins it.
 *
 * So a contested field is **withheld** from the apply and written to
 * `sync_conflicts` with both sides in full. Withholding is not "local wins": the
 * local value is the *incumbent*, the remote value is retained verbatim and is
 * one keystroke from being adopted, and neither is marked correct. Nothing has
 * been decided until a human or an agent decides it.
 *
 * ## Detection, and why the version comparison is sound
 *
 * *"an incoming operation conflicts when its `baseVersion` is behind the local
 * entity version and its payload field set intersects the fields changed by the
 * local operations in between."* Three conditions, and the third is mine:
 *
 *   1. `op.baseVersion < sync_entity_versions.version` — the sender had seen
 *      fewer operations on this entity than this device has.
 *   2. The field is named by a `sync_field_writes` row for the same entity with
 *      `base_version >= op.baseVersion` — those are exactly "the local
 *      operations in between".
 *   3. The remote value differs from what the row currently holds.
 *
 * `sync_entity_versions.version` is a per-device counter, so (1) looks like it
 * is comparing two devices' private clocks. It is not, quite: **every** device
 * bumps the counter once for every operation on that entity it has ever seen,
 * whether it journaled the operation or applied it. Two devices that have seen
 * the same operations therefore hold the same number, and "behind" means
 * "emitted without having seen everything I have". That is a Lamport counter
 * doing exactly what it is good for, and nothing here needs it to be more.
 *
 * Condition (3) is not decoration. A device pulls its own operations back and
 * applies them, so the echo of a local write always trips (1) and (2); it is
 * only (3) that stops every ordinary write being reported as a conflict with
 * itself. It also stops two devices that made the *same* call about an open
 * conflict from forking a second time over their agreement.
 *
 * For milestone lists, independent edits can advance two counters to the same
 * value without either writer seeing the other list. When collectionBases is
 * available, compare each list's observed predecessor to the held operation
 * instead. Older clients continue to use the version check.
 *
 * ## Condition (2) is evidence, and evidence has to outlive housekeeping
 *
 * That condition used to be read off `sync_outbox`, and the outbox is the wrong
 * witness twice over. It is a queue of what this device has to SEND, and the
 * question is what this device HOLDS. A device that **applied** another device's
 * `title` journaled nothing — obligation 4, and the reason two devices do not
 * synchronize forever — so it had no row naming `title` and handed the value to
 * the next stale write in silence. And `compact()` prunes acknowledged rows as
 * routine, documented housekeeping, after which even the **author** could no
 * longer defend its own edit. **Detection that expires with housekeeping is not
 * detection.**
 *
 * So the evidence lives in `sync_field_writes` (migration 011): the newest write
 * of each field of each entity, with the version it moved off, written by all
 * THREE paths by which this database can come to hold a field — `Journal.flush`
 * for a local mutation, {@link screenForConflicts} for an applied remote one, and
 * `recordInheritedFieldWrites` for one folded into a snapshot (STA-263). Only the
 * newest write per field is kept, which is all detection asks for, and which
 * bounds the table by live entities rather than by history: nothing time-based
 * ever prunes it, so nothing time-based can expire it.
 *
 * The third path needs the SERVER's help and is why it arrived separately. A fold
 * ships one value per field and cannot say which of them anybody chose, so a
 * device recording the snapshot's fields wholesale would claim every default the
 * `create` carried — contesting a `medium` nobody picked. `worker/src/fold.ts`
 * therefore carries per-field provenance for the keys a NON-CREATE operation
 * touched, which is the same line `Journal.flush` draws for local writes, and the
 * result is that a bootstrapped device holds field-for-field what a device
 * present for the whole log holds.
 *
 * **{@link screenForConflicts} therefore writes as well as reads**, in the
 * caller's transaction, immediately before the apply it screens for. Its name
 * says less than it does; the ordering constraints are spelled out on it.
 *
 * ## What is never contested
 *
 * `updated_at` is bumped by every write on every device, so an intersection on
 * it is guaranteed and means nothing — treating it as contestable would make
 * *"Disjoint field sets are not a conflict"* false for every concurrent pair of
 * edits in the fleet. It is bookkeeping and it rides along.
 *
 * `normalized_title` and `status_version` are derived from `title` and `status`.
 * They are never a conflict in their own right, and they are withheld exactly
 * when their source is withheld — a row holding one device's title under the
 * other device's normalization is a corruption no user could explain. So is one person's void
 * or retraction under another's name and reason, so what describes `voided_at` and `deleted_at`
 * is derived from them the same way (`MARKED_UNITS`, `apply.ts`).
 *
 * Document revisions are immutable and events are re-derived. A consumer's
 * typed relations, by contrast, travel together as a replaceable list.
 *
 * ## Ordered collections conflict whole
 *
 * `queue_entries` and `milestone_members` replicate as whole-list `replace`
 * operations with rank recomputed on apply, precisely so their `UNIQUE` rank
 * constraints are structurally unreachable. They are screened as ONE pseudo-field
 * holding the entire plan — *"both plans are retained and the human picks one, or
 * edits a third"* — and never row by row, which would put the constraint back in
 * reach for no gain.
 */
import { isOperationContext, keepsCheckout, separateLifecycleField, trackedFields } from "./narration.js";
import { reemitEvents, STATUS_MOVING } from "./reemit.js";
import { releaseWithheldEvents } from "./withheld-events.js";
import { blockerFacts, coordinationRows, milestoneCheckpointLinks, milestoneReferences, milestoneStreams, readTypedEdges } from "./coordination.js";
import { milestoneFields, observedBlockers, reconcileStreams, typedEdges } from "./coordination-fields.js";
import { horizonInstructionRoots, trackInstructionMoves } from "../instructions.js";
import { isDefined, removalTarget, usableTarget } from "../vocabulary-targets.js";
import { WorkspaceStore } from "../store.js";
import { writeEventRow } from "../event-row.js";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../../config/home.js";
import { carryIdentifierMovesToHub } from "../hub-follow.js";
import { moveIdentifier } from "../identifier-moves.js";
import { journalFor, oneSpelling, recordFieldWrites, type SyncEntity, type SyncVerb } from "../journal.js";
import { LAB_KEY_PREFIX } from "../labs-registry.js";
import { personOnlyRefusal, settingDefinition, settingMetaKey, validateSettingValue } from "../settings-registry.js";
import { StapleError, nowIso, type PersonDecision } from "../types.js";
import { criterionMarkPosition } from "../milestone-goal.js";
import { MILESTONE_KIND } from "../milestones.js";
import { criterionMarkFields } from "../milestone-marks.js";
import { planLinkFields, planLinkIssue } from "../plan-links.js";
import { isIdeaNumber } from "../idea-numbers.js";
import { IDEA_KIND } from "../plan.js";
import { planRowFields, planRowId } from "../plan-rows.js";
import { planBlockerFields, planBlockerId } from "../plan-blockers.js";
import {
  COMMENT_COLUMNS,
  ISSUE_COLUMNS,
  MARKED_UNITS,
  PROJECT_COLUMNS,
  STATUS_UNIT,
  decodeColumn,
  type MarkedUnit,
  applyToDatabase, relationScopes, validRelationScopes,
  operationToInput,
  splitDocumentKey,
  type ApplyInput,
} from "./apply.js";
import { resourcePayload, stackPayload, type ResourceRow } from "../integrations/link-store.js";
import { settleIncomingAttempt } from "./apply-attempts.js";
import { ATTEMPT_END_FIELDS, settledByApplyRule } from "./attempt-ends.js";
import { TICKET_FLOW_FIELDS } from "./flow-fold.js";
import { isFlowEntity, readFlowRow, ticketFlowFrom, ticketFlowUnit, type TicketFlowState } from "../flow-records.js";
import { settlePlace } from "../ticket-flow.js";
import { positionOf } from "./quarantine.js";
import type { RemoteOperation } from "./wire.js";

// ------------------------------------------------------------------- shapes

export type ResolutionChoice = "local" | "remote" | "custom";

/** One contested field, with both sides retained in full. */
export interface ConflictRecord {
  readonly id: string;
  readonly entity: string;
  readonly entityId: string;
  readonly field: string;
  /** The value both sides diverged from, or undefined when it is unrecoverable. */
  readonly baseValue: unknown;
  /** What this database holds. Incumbent, not winner. */
  readonly localValue: unknown;
  /** What arrived and was withheld. Retained verbatim. */
  readonly remoteValue: unknown;
  readonly localOpId: string | null;
  readonly remoteOpId: string | null;
  readonly localDeviceId: string | null;
  readonly remoteDeviceId: string | null;
  readonly localAt: string | null;
  readonly remoteAt: string | null;
  readonly detectedAt: string;
  readonly resolvedAt: string | null;
  readonly resolvedBy: string | null;
  /** The value that was chosen. Meaningful only when `resolvedAt` is set. */
  readonly resolvedValue: unknown;
  /**
   * Which side the chosen value turned out to be, ON THIS DEVICE.
   *
   * Derived rather than replicated. The two devices in a conflict hold mirrored
   * records — A's local is B's remote — so a stored "remote" would read as a
   * lie on the other machine. The VALUE converges; the label is relative and is
   * computed against the row it is being shown beside.
   */
  readonly resolvedChoice: ResolutionChoice | null;
}

export interface ResolveRequest {
  readonly id: string;
  readonly choice: ResolutionChoice;
  /** Required for `custom`, ignored otherwise. */
  readonly value?: unknown;
  readonly actor?: string | null;
  /**
   * The person's decision, which a conflict on a person-only setting (an experiment) needs: the
   * web UI and `staple cloud resolve --person` supply it, MCP never does.
   */
  readonly person?: PersonDecision | null;
}

/** An identifier an incumbent issue gave up so the chosen value could be used. */
export interface Renumbering {
  readonly issueId: string;
  readonly from: string;
  readonly to: string;
}

export interface ResolveOutcome {
  readonly conflict: ConflictRecord;
  /** False when the conflict already held this exact resolution. */
  readonly changed: boolean;
  readonly renumbered: readonly Renumbering[];
}

// -------------------------------------------------------------- field policy

interface FieldPolicy {
  /** The canonical name — the column, so `normalizedTitle` and `normalized_title` agree. */
  readonly name: string;
  /** Set when this field only exists as a function of another. */
  readonly derivedFrom?: string;
  /** Bumped by every write everywhere; contesting it is meaningless. */
  readonly bookkeeping?: boolean;
}

const BOOKKEEPING = new Set(["updated_at"]);
const DERIVED: Record<string, string> = {
  normalized_title: "title",
  status_version: "status",
  // Who wrote the status: it means nothing apart from the status it names (migration 017).
  derived_status: "status",
  /**
   * What describes a void or a retraction, from the mark that makes it one (`MARKED_UNITS`,
   * `apply.ts`). `scaffold_promoted` is not here: it is a fact of its own, and two devices that
   * set it differently disagree about it. `scaffold_generation` is never contested (`contest`).
   */
  ...Object.fromEntries(Object.values(MARKED_UNITS).flatMap((unit) => unit!.companions.map(({ column }) => [column, unit!.mark.column]))),
};

/** The unit a contested field is the mark of, or undefined. */
function unitMarkedBy(entity: string, field: string): MarkedUnit | undefined {
  if (entity === "issue" && field === "status") return STATUS_UNIT;
  const unit = MARKED_UNITS[entity];
  return unit?.mark.column === field ? unit : undefined;
}

/**
 * Whether a field is withheld because of another that is contested: the one it is derived from,
 * or the mark whose unit it rides in.
 */
function withheldWithAnother(entity: string, named: FieldPolicy, contested: ReadonlySet<string>): boolean {
  if (named.derivedFrom !== undefined && contested.has(named.derivedFrom)) return true;
  const unit = MARKED_UNITS[entity];
  return unit !== undefined && contested.has(unit.mark.column) && unit.riders.some(({ column }) => column === named.name);
}

/** The whole-plan pseudo-field an ordered collection replicates as. */
const WHOLE: Record<string, string> = {
  queue: "order",
  milestone: "members",
};

function policy(entity: string, key: string): FieldPolicy | null {
  const named = (name: string): FieldPolicy => ({
    name,
    derivedFrom: DERIVED[name],
    bookkeeping: BOOKKEEPING.has(name),
  });

  switch (entity) {
    case "externalStack":
      return key === "entries" ? named("entries") : null;
    case "externalResource":
      return ["context", "key", "url", "updatedAt"].includes(key) ? named(key === "updatedAt" ? "updated_at" : key) : null;
    case "flow":
      return key === "updatedAt" ? named("updated_at") : trackedFields("flow").includes(key) ? { name: key } : null;
    // Everything else on a proposal is written once, at its create.
    case "flowProposal":
      return key === "updatedAt" ? named("updated_at") : key === "decision" ? { name: "decision" } : null;
    case "issue":
      // A ticket's place in its flow is one value, never one device's stage with the other's round.
      if (TICKET_FLOW_COLUMNS.has(ISSUE_COLUMNS[key]?.column ?? "")) return { name: TICKET_FLOW };
      return ISSUE_COLUMNS[key] ? named(ISSUE_COLUMNS[key]!.column) : null;
    case "comment":
      return COMMENT_COLUMNS[key] ? named(COMMENT_COLUMNS[key]!.column) : null;
    case "project":
      return PROJECT_COLUMNS[key] ? named(PROJECT_COLUMNS[key]!.column) : null;
    case "document":
      if (key === "currentRevision" || key === "current_revision") return named("current_revision");
      if (key === "title") return named("title");
      if (key === "updatedAt" || key === "updated_at") return named("updated_at");
      return null;
    case "relation":
      return key === "typed" || key === "scope" ? named(key) : null;
    case "milestone":
      // Home membership, references and stream order are independent collections.
      if (key === "members" || key === "refs" || key === "streams" || key === "checkpointLinks") return { name: key };
      if (key === "entries") return { name: key, derivedFrom: "members" };
      // One criterion's mark is one field, compared whole (`milestone-goal.ts`).
      if (criterionMarkPosition(key) !== null) return { name: key };
      // One link is one field too (`plan-links.ts`).
      if (planLinkIssue(key) !== null) return { name: key };
      // And one breakdown row (`plan-rows.ts`).
      if (planRowId(key) !== null) return { name: key };
      // And one edge to a record it waits on (`plan-blockers.ts`).
      if (planBlockerId(key) !== null) return { name: key };
      if (key === "targetDate" || key === "target_date") return named("target_date");
      if (key === "startDate" || key === "start_date") return named("start_date");
      if (key === "updatedAt" || key === "updated_at") return named("updated_at");
      return null;
    case "queue":
      return key === "order" ? { name: "order" } : null;
    case "status":
    case "kind":
      if (key === "order") return { name: "order" };
      if (key === "label" || key === "category") return named(key);
      return null;
    case "setting":
      return key === "value" ? { name: "value" } : null;
    /**
     * An attempt's seven end fields are ONE field, `end`, compared as a unit
     * (`design/execution-telemetry.md`, "A stored orphan end never overwrites a real end").
     * Two real ends that disagree conflict; so do two orphan ends. One of each never does:
     * the apply rule settles that pair (`attempt-ends.ts`). Everything else on an attempt is
     * written once, at its create.
     */
    case "attempt":
      return (ATTEMPT_END_FIELDS as readonly string[]).includes(key) ? { name: "end" } : null;
    /**
     * Not screened, and each for its own reason. `documentRevision` rows are
     * *"immutable once written"*, and so are `verdict` rows (`source-verdicts.ts`) and a flow's
     * versions, stage entries and records (`flow-records.ts`): a second
     * verdict is another id, never a second value of the same field; a `lease` is arbitrated by the server's fencing token, not by this
     * device; and a `conflict` operation is itself the resolution machinery.
     */
    default:
      return null;
  }
}

/** The conflict field a ticket's flow-state fields make (`flow-fold.ts`). */
const TICKET_FLOW = "flow";
const TICKET_FLOW_COLUMNS: ReadonlySet<string> = new Set(TICKET_FLOW_FIELDS.map((field) => ISSUE_COLUMNS[field]!.column));

/** Verbs that can carry a field-level divergence at all. */
function screenable(verb: string): boolean {
  return verb === "update" || verb === "renumber" || verb === "replace";
}

// ------------------------------------------------------------ reading state

/**
 * What this database currently holds for a canonical field.
 *
 * `present: false` means the row is not here — a create that has not arrived, or
 * an entity this build has no table for. An absent row cannot contest anything,
 * so detection stops rather than inventing a local side.
 */
function readField(
  db: DatabaseSync,
  entity: string,
  entityId: string,
  name: string,
): { present: boolean; value: unknown } {
  const scalar = (table: string, key: string, column: string): { present: boolean; value: unknown } => {
    const row = db.prepare(`SELECT ${column} AS v FROM ${table} WHERE ${key} = ?`).get(entityId) as
      | { v: unknown }
      | undefined;
    return row === undefined ? { present: false, value: null } : { present: true, value: row.v };
  };
  const list = (sql: string, ...params: unknown[]): { present: boolean; value: unknown } => ({
    present: true,
    value: (db.prepare(sql).all(...(params as never[])) as Array<{ id: string }>).map((r) => r.id),
  });

  switch (entity) {
    case "externalStack":
      return { present: true, value: stackPayload(db, entityId) };
    case "externalResource": {
      const row = db.prepare("SELECT * FROM external_resources WHERE id=?").get(entityId) as unknown as ResourceRow | undefined;
      return row ? { present: true, value: resourcePayload(row)[name === "updated_at" ? "updatedAt" : name] } : { present: false, value: null };
    }
    case "flow":
    case "flowProposal": {
      const row = readFlowRow(db, entity, entityId) as Record<string, unknown> | null;
      return row === null ? { present: false, value: null } : { present: true, value: row[name] ?? null };
    }
    case "issue":
      if (name === TICKET_FLOW) {
        const state = ticketFlowUnit(db, entityId);
        return { present: state !== null, value: state };
      }
      if (name === "source") {
        // The coordination wire accepts an object, never the SQLite JSON text.
        const held = scalar("issues", "id", name);
        return typeof held.value === "string" ? { present: true, value: decodeValue(held.value) } : held;
      }
      return scalar("issues", "id", name);
    case "comment":
      return scalar("comments", "id", name);
    case "project":
      return scalar("projects", "id", name);
    case "document": {
      const [issueId, key] = splitDocumentKey(entityId);
      const row = db
        .prepare(`SELECT ${name} AS v FROM documents WHERE issue_id = ? AND key = ?`)
        .get(issueId, key) as { v: unknown } | undefined;
      return row === undefined ? { present: false, value: null } : { present: true, value: row.v };
    }
    case "relation":
      if (name === "scope") return { present: true, value: relationScopes(db, entityId) };
      return { present: true, value: name === "gates" ? relationGates(db, entityId) : readTypedEdges(db, entityId) };
    case "milestone":
      if (name === "checkpointLinks") return { present: true, value: milestoneCheckpointLinks(db, entityId) };
      if (name === "streams") return { present: true, value: milestoneStreams(db, entityId) };
      if (name === "refs") return { present: true, value: milestoneReferences(db, entityId) };
      if (name === "members") {
        return list(
          "SELECT issue_id AS id FROM milestone_members WHERE milestone_id = ? ORDER BY rank",
          entityId,
        );
      }
      if (criterionMarkPosition(name) !== null) {
        // The mark as the wire carries it, so the comparison is value to value; none is null.
        if (!db.prepare("SELECT 1 AS hit FROM issues WHERE id = ?").get(entityId)) return { present: false, value: null };
        return { present: true, value: criterionMarkFields(db, entityId)[name] ?? null };
      }
      if (planLinkIssue(name) !== null) {
        if (!db.prepare("SELECT 1 AS hit FROM issues WHERE id = ?").get(entityId)) return { present: false, value: null };
        return { present: true, value: planLinkFields(db, entityId)[name] ?? null };
      }
      if (planRowId(name) !== null) {
        if (!db.prepare("SELECT 1 AS hit FROM issues WHERE id = ?").get(entityId)) return { present: false, value: null };
        return { present: true, value: planRowFields(db, entityId)[name] ?? null };
      }
      if (planBlockerId(name) !== null) {
        if (!db.prepare("SELECT 1 AS hit FROM issues WHERE id = ?").get(entityId)) return { present: false, value: null };
        return { present: true, value: planBlockerFields(db, entityId)[name] ?? null };
      }
      return scalar("milestone_meta", "issue_id", name);
    case "queue":
      return list("SELECT issue_id AS id FROM queue_entries ORDER BY rank");
    case "status":
    case "kind": {
      const table = entity === "status" ? "workspace_statuses" : "workspace_kinds";
      if (name === "order") return list(`SELECT id FROM ${table} ORDER BY sort_order`);
      return scalar(table, "id", name);
    }
    case "setting": {
      const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(settingMetaKey(entityId)) as
        | { value: unknown }
        | undefined;
      // The setting's VALUE, not the envelope it is stored in: the record holds what a
      // resolution writes back, and written back as the envelope, every device held it twice
      // wrapped (`{"v":1,"value":"{\"v\":1,…}"}`).
      return { present: true, value: settingValueOf(row?.value ?? null) };
    }
    case "attempt": {
      if (name !== "end") return { present: false, value: null };
      const row = db
        .prepare("SELECT state, outcome, end_reason, end_detection, ended_by, ended_at, ended_at_source FROM attempts WHERE id = ?")
        .get(entityId) as Record<string, unknown> | undefined;
      if (row === undefined) return { present: false, value: null };
      return {
        present: true,
        value: attemptEndValue({
          state: row.state,
          outcome: row.outcome,
          endReason: row.end_reason,
          endDetection: row.end_detection,
          endedBy: row.ended_by,
          endedAt: row.ended_at,
          endedAtSource: row.ended_at_source,
        }),
      };
    }
    default:
      return { present: false, value: null };
  }
}

/**
 * The part of a value two devices can disagree about. Two that dismissed one proposal, saved one
 * draft or put a ticket at one stage agree, whoever did it, when, and in how many writes. (A status
 * that differs at one place is the status field's own disagreement.)
 */
function contestable(entity: string, field: string, value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  const held = value as Record<string, unknown>;
  if (entity === "issue" && field === TICKET_FLOW) return { ...held, flowStateVersion: null, flowStatus: null };
  if (entity === "flow" && field === "draft") return [held.stored, held.baseVersionId];
  if (entity === "flowProposal" && field === "decision") return held.state;
  return value;
}

/** An attempt's end as one value, its seven fields in one order, absent ones null. */
function attemptEndValue(fields: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(ATTEMPT_END_FIELDS.map((field) => [field, fields[field] ?? null]));
}

/** The payload that writes `value` to `field`: the whole end, spread, for an attempt. */
function resolutionPayload(entity: string, field: string, value: unknown): Record<string, unknown> {
  if (entity === "attempt" && field === "end" && value !== null && typeof value === "object" && !Array.isArray(value)) {
    return attemptEndValue(value as Record<string, unknown>);
  }
  if (entity === "issue" && field === TICKET_FLOW) return { ...ticketFlowFrom(value) };
  if (entity === "relation" && field === "gates") {
    if (!value || typeof value !== "object") return {};
    const { typed, blockedBy, edges } = value as Record<string, unknown>;
    return Array.isArray(typed) && Array.isArray(blockedBy) ? { typed, blockedBy, edges } : {};
  }
  // Conflicts created before source editing held the local side as SQLite text.
  if (entity === "issue" && field === "source" && typeof value === "string") return { source: decodeValue(value) };
  return { [wireKey(field)]: value };
}

/**
 * Settling a person-only setting's conflict decides its value on every device, so it is the
 * person's, as `setSetting` would ask; a `labs.*` key this build does not know is treated the same.
 * The value chosen must be one the setting can hold.
 */
function assertPersonOnlyChoice(key: string, chosen: unknown, person: PersonDecision | null | undefined): void {
  const definition = settingDefinition(key);
  if (!definition?.personOnly && !key.startsWith(LAB_KEY_PREFIX)) return;
  if (!person) throw personOnlyRefusal(key);
  if (definition) validateSettingValue(definition, chosen, `conflict on ${key}`);
}

/**
 * Which version of a flow is in effect, whose draft stands and what became of a proposal are a
 * person's to settle, as they were to decide (`flow-actions.ts`). One side or the other: a value
 * of one's own would be a publication nobody validated.
 */
function assertFlowChoice(conflict: ConflictRecord, { person, choice }: ResolveRequest): void {
  if (!person) {
    const enable = `staple cloud resolve ${conflict.id} --take local|remote --person`;
    throw new StapleError("validation", `Only a person can settle what a flow says: in the web UI, or with \`${enable}\`.`, { id: conflict.id, enable });
  }
  if (choice === "custom") throw new StapleError("validation", "Take one side of a flow's conflict, then edit the flow.", { id: conflict.id });
}

/**
 * The status of a ticket on a flow says how far its work was taken, as its place does: an agent that
 * could pick one would finish it with no gate asked.
 */
function assertFlowStatusChoice(db: DatabaseSync, conflict: ConflictRecord, { person }: ResolveRequest): void {
  if (person || (db.prepare("SELECT flow_id FROM issues WHERE id = ?").get(conflict.entityId) as { flow_id: string | null } | undefined)?.flow_id == null) return;
  const enable = `staple cloud resolve ${conflict.id} --take local|remote --person`;
  throw new StapleError("validation", `Only a person can settle where a ticket on a flow stands: in the web UI, or with \`${enable}\`.`, { id: conflict.id, enable });
}

/** A stored setting envelope's value; anything that is not one, as it is. */
function settingValueOf(stored: unknown): unknown {
  if (typeof stored !== "string") return stored;
  try {
    const parsed = JSON.parse(stored) as unknown;
    if (parsed !== null && typeof parsed === "object" && "v" in parsed && "value" in parsed) {
      return (parsed as { value: unknown }).value;
    }
  } catch {
    // a plain string value
  }
  return stored;
}

/**
 * The payload key a resolution writes a field under: the field name every applier reads
 * (`targetDate`), not the column the record names (`target_date`) — written under the
 * column, a milestone date resolved on one device changed on no device at all, that one
 * included. Mirrors `oneSpelling` in `journal.ts`.
 */
function wireKey(field: string): string {
  return field.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

// ------------------------------------------------------------------ codec

/**
 * Compare a payload value against a column value.
 *
 * They are not the same representation and cannot be made so: the payload holds
 * `["a","b"]` and `false`, the column holds `'["a","b"]'` and `0`. Comparing
 * without normalizing would report every list and every boolean as contested on
 * every concurrent write. Both sides are canonicalized to JSON, which also gives
 * order-sensitivity for the ordered collections for free — a reordered plan is a
 * different plan.
 */
function canonical(value: unknown): string {
  if (value === undefined || value === null) return "null";
  if (typeof value === "string") {
    // A column holding JSON text and a payload holding the parsed value are the
    // same value spelled twice. Parse when it parses; otherwise it is a string.
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed !== null && typeof parsed === "object") return JSON.stringify(parsed);
    } catch {
      /* a plain string, which is the common case */
    }
    return JSON.stringify(value);
  }
  if (typeof value === "boolean") return JSON.stringify(value ? 1 : 0);
  if (typeof value === "bigint") return JSON.stringify(Number(value));
  return JSON.stringify(value);
}

function sameValue(left: unknown, right: unknown): boolean {
  return canonical(left) === canonical(right);
}

function encodeValue(value: unknown): string | null {
  return value === undefined ? null : JSON.stringify(value);
}

function decodeValue(raw: string | null): unknown {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/**
 * The conflict's identity, and why it is symmetric.
 *
 * Two devices hold mirrored views of one disagreement — A's local operation is
 * B's remote one. An id derived from `(local, remote)` in that order would
 * differ on the two machines, and a resolution emitted by one would then name a
 * row the other does not have. Sorting the pair makes both devices compute the
 * same id from the same two operations, which is what lets the decision
 * replicate at all.
 */
export function conflictId(
  entity: string,
  entityId: string,
  field: string,
  opIdA: string | null,
  opIdB: string | null,
): string {
  const pair = [opIdA ?? "", opIdB ?? ""].sort();
  return createHash("sha256")
    .update(`${entity}\n${entityId}\n${field}\n${pair[0]}\n${pair[1]}`)
    .digest("hex")
    .slice(0, 32);
}

// --------------------------------------------------------------- detection

interface LocalSide {
  readonly deviceId?: string | null;
  readonly opId: string | null;
  readonly at: string | null;
  readonly baseValue: unknown;
}


/** Whether this device's own operation was a ticket's conversion into an idea: its update carries the kept ticket number. */
function conversionOp(db: DatabaseSync, opId: string | null): boolean {
  if (opId === null) return false;
  const row = db.prepare("SELECT payload FROM sync_outbox WHERE op_id = ?").get(opId) as { payload: string } | undefined;
  if (row === undefined) return false;
  try {
    return "planTicketNumber" in (JSON.parse(row.payload) as Record<string, unknown>);
  } catch {
    return false;
  }
}
/**
 * The fields written on this device since the version the sender claims.
 *
 * `base_version >= op.baseVersion` is the whole test: a write recorded as moving
 * the entity from version v to v+1, where v is at or after the version the remote
 * claimed as its base, is by definition a change the remote did not have.
 *
 * ## Why this reads `sync_field_writes` and not the outbox
 *
 * It used to read the outbox, and the outbox cannot answer this question. It is a
 * queue of what this device has to SEND, and the question is what this device
 * HOLDS. The two differ in both directions, and both are ordinary:
 *
 *   - **A relayed value was never in the outbox.** A device that APPLIED another
 *     device's `title` journaled nothing — that is obligation 4, and it is what
 *     stops two devices synchronizing forever — so it held a title somebody had
 *     chosen with no row anywhere saying so, and handed it to the next stale
 *     write to arrive. In silence, with no conflict on any record.
 *   - **The outbox is emptied.** `compact()` prunes acknowledged rows as routine,
 *     documented, safe housekeeping. The moment it ran, the device that AUTHORED
 *     the value stopped being able to defend it. **Detection that expires with
 *     housekeeping is not detection.**
 *
 * STA-260 hit both of these on ordered collections and closed them by dropping
 * this condition entirely, which is sound there and only there: a collection
 * replicates as ONE pseudo-field, so it has no disjoint field sets to protect.
 * A scalar entity does, and *"Disjoint field sets are not a conflict"* is a
 * guarantee — dropping the condition would make one device's `priority` edit
 * contest another's `estimate`. So the answer is not to ask less. It is to record
 * what `sync_applied` never did: which FIELDS an applied operation touched.
 * {@link recordFieldWrites} is where that happens, on both paths.
 *
 * Ordered ascending so the highest `base_version` for a canonical name is the one
 * that survives the loop. Two spellings of one field can both be present — the
 * table stores the payload key as sent — and `MAX` over them is the same `MAX`
 * this would take over one spelling.
 */
function localFieldWrites(
  db: DatabaseSync,
  entity: string,
  entityId: string,
  baseVersion: number,
): Map<string, LocalSide> {
  const rows = db
    .prepare(
      `SELECT field, op_id, device_id, written_at FROM sync_field_writes
        WHERE entity = ? AND entity_id = ? AND base_version >= ?
        ORDER BY base_version`,
    )
    .all(entity, entityId, baseVersion) as Array<{
    field: string;
    op_id: string | null;
    device_id: string | null;
    written_at: string;
  }>;

  const writes = new Map<string, LocalSide>();
  for (const row of rows) {
    // Keep the legacy blocker writer for a cross-field collision with a contract.
    if (entity === "relation" && row.field === "blockedBy") {
      writes.set(row.field, { opId: row.op_id, at: row.written_at, baseValue: undefined });
      continue;
    }
    const named = policy(entity, row.field);
    if (!named || named.bookkeeping || named.derivedFrom) continue;
    writes.set(named.name, { opId: row.op_id, deviceId: row.device_id, at: row.written_at, baseValue: undefined });
  }
  return writes;
}

/**
 * The value the field held at the divergence point.
 *
 * The newest local operation BEFORE the remote's base version that named this
 * field wrote the value both devices then shared — the two histories are
 * identical up to that point, so the last write before it is the common
 * ancestor.
 *
 * Returns `undefined` when there is no such row, which happens once outbox
 * compaction has pruned it. That is a genuine gap and it is left visible rather
 * than filled with the local value, which would read as "they agreed and then
 * one of them changed it" when in fact nothing is known.
 */
function baseValueFor(
  db: DatabaseSync,
  entity: string,
  entityId: string,
  baseVersion: number,
  field: string,
): unknown {
  const rows = db
    .prepare(
      `SELECT payload FROM sync_outbox
        WHERE entity = ? AND entity_id = ? AND (base_version IS NULL OR base_version < ?)
        ORDER BY client_seq DESC`,
    )
    .all(entity, entityId, baseVersion) as Array<{ payload: string }>;

  for (const row of rows) {
    const payload = JSON.parse(row.payload) as Record<string, unknown>;
    if (entity === "attempt" && field === "end") {
      if (ATTEMPT_END_FIELDS.some((name) => name in payload)) return attemptEndValue(payload);
      continue;
    }
    if (entity === "issue" && field === TICKET_FLOW) {
      const state = ticketFlowFrom(payload);
      if (state !== null) return state;
      continue;
    }
    for (const [key, value] of Object.entries(payload)) {
      if (policy(entity, key)?.name === field) return value;
    }
  }
  return undefined;
}

/**
 * Screen a remote operation and return what may still be applied.
 *
 * Returns the input with every contested field — and every field derived from a
 * contested one — removed, or `null` when nothing contentful is left. The
 * conflicts are recorded as a side effect, in the caller's transaction, because
 * a conflict that was detected but not durably written would be a field silently
 * dropped, which is worse than the last-write-wins this replaces.
 */
export function screenForConflicts(
  db: DatabaseSync,
  op: RemoteOperation,
  localDeviceId: string | null,
): ApplyInput | null {
  /**
   * An orphan end over a real end this device holds is dropped before anything else — before
   * the screen, and before provenance is recorded for it, since a dropped write is not one this
   * device holds (`settleIncomingAttempt`). Every device, the author's included, applies it.
   */
  if (op.entity === "attempt") {
    const settled = settleIncomingAttempt(db, op.entityId, op.payload);
    if (settled !== op.payload) {
      if (Object.keys(settled).length === 0) return null;
      op = { ...op, payload: settled };
    }
  }
  if (op.entity === "issue" && op.baseVersion !== null) {
    const key = separateLifecycleField(op.payload);
    if (key && db.prepare(`SELECT 1 FROM sync_field_writes
      WHERE entity = 'issue' AND entity_id = ? AND field = 'status' AND base_version >= ?`).get(op.entityId, op.baseVersion)) {
      const { [key]: ignored, ...payload } = op.payload;
      op = { ...op, payload };
    }
  }
  // Screen the resolving write and its own echo before recording any field writes.
  if (op.entity === "issue" && retainedCheckout(db, op.entityId, op.payload)) {
    const { checkoutAgent, checkoutAt, ...payload } = op.payload;
    op = { ...op, payload };
  }
  if (localDeviceId === null || op.deviceId !== localDeviceId) op = statusOfOpenPlace(db, op);
  // The same record the applier builds, so what a screened operation carries — its seq
  // above all, which settles claims on unique values (`claims.ts`) — cannot drift.
  const input: ApplyInput = operationToInput(op);

  /**
   * A device cannot disagree with itself.
   *
   * Own operations come back on the next pull — the push acknowledgement moves
   * the outbox, not the cursor — and they are replayed against a database that
   * has moved on since. Every one of them therefore looks "behind" and
   * intersects the very local operation that produced it. Screening them
   * reports a device's own sequential edits as a conflict with themselves: three
   * enqueues between two syncs came back as two conflicts on a plan nobody else
   * had touched.
   *
   * The value comparison below catches the last of such a run and nothing
   * earlier, which is exactly the shape of bug that looks fixed in a two-write
   * test. So the origin is checked first, and checked on the device id the
   * operation carries rather than on anything inferred.
   */
  if (localDeviceId !== null && op.deviceId === localDeviceId) return input;

  if (!screenable(op.verb) || op.baseVersion === null) return input;
  /**
   * Nor is a device's settlement of its own later claim — a renumber `staple` writes
   * (`settleOne`, `claims.ts`). It contests no value anybody chose: who holds the number is
   * decided by the claims in the log (`displaceIdentifierHolder`, `apply.ts`), and screened as
   * an edit, one that lost its number left a record open that nothing would ever close.
   */
  if (op.verb === "renumber" && op.actor === "staple") return input;

  const version = entityVersion(db, op.entity, op.entityId);
  const bases = trackedFields(op.entity).length ? op.payload.collectionBases : null;
  const kept = op.baseVersion >= version && !bases ? input : contest(db, op, op.baseVersion, localDeviceId);

  /**
   * Whatever survived is now a value this device holds, and it has to be
   * defensible tomorrow.
   *
   * This is the half of the fix the outbox could never provide. A relayed field
   * gets provenance here — the same provenance a locally authored one gets from
   * {@link Journal.flush} — so the two are indistinguishable to detection, which
   * is exactly right: the question is what this database holds, not who typed it.
   *
   * Recorded AFTER screening and BEFORE the version bump the caller does. After,
   * because a row written first would be found by the very screen that is running
   * and the operation would contest itself. Withheld fields are deliberately not
   * recorded: the incumbent still stands, and overwriting its provenance with the
   * op that lost to it would say the stale value is what this device holds.
   *
   * `max(version, op.baseVersion)` rather than `version` alone: the sender is
   * asserting it had seen `baseVersion` operations on this entity, and every
   * device counts the same events, so a value arriving from further ahead than
   * this device has counted is at least that current. Understating it would leave
   * the field defenceless against a write that is genuinely staler.
   */
  if (kept !== null) {
    recordFieldWrites(db, {
      entity: op.entity,
      entityId: op.entityId,
      fields: Object.keys(kept.payload),
      baseVersion: Math.max(version, op.baseVersion),
      opId: op.opId,
      deviceId: op.deviceId,
      at: op.createdAt,
    });
  }
  return kept;
}

function relationGates(db: DatabaseSync, owner: string) {
  const edges = blockerFacts(db, owner);
  return { blockedBy: Object.keys(edges), edges, typed: readTypedEdges(db, owner) };
}

/** A hard blocker and a contract for the same pair cannot both win. Retain the two
 * valid choices, including attribution, and settle them with one relation update.
 * Unrelated legacy blocker and typed edits continue to merge independently. */
function competingGates(db: DatabaseSync, op: RemoteOperation, writes: Map<string, LocalSide>) {
  const typed = typedEdges(op.entityId, op.payload.typed);
  const blockers = Array.isArray(op.payload.blockedBy) ? op.payload.blockedBy : undefined;
  const blockerWriter = typed && writes.get("blockedBy");
  const typedWriter = blockers && writes.get("typed");
  if (!blockerWriter && !typedWriter) return;
  const local = relationGates(db, op.entityId);
  // A competing typed list can withhold the replacement even if the two
  // edits name different producers. Keep the switch atomic in both directions.
  const writer = writes.get("typed");
  const localSwitch = writer?.opId && writer.opId === blockerWriter?.opId;
  if (typed && writer && (blockers || localSwitch) &&
      !sameValue(coordinationRows(local.typed), coordinationRows(typed))) {
    if (blockers) return { side: writer, local, remote: { typed, blockedBy: blockers, edges: op.payload.edges } };
    const observed = observedBlockers.safeParse(op.payload.observedBlockers);
    if (observed.success && !Object.hasOwn(observed.data, op.entityId)) {
      const edges = observed.data;
      return { side: writer, local, remote: { typed, blockedBy: Object.keys(edges), edges } };
    }
  }
  // A switch carries both lists. Compare each against the other device's
  // opposing list, never against the list sent in the same operation.
  const contracts = new Set((typed ?? [])
    .filter(edge => !edge.repositoryId && edge.type === "contract").map(edge => edge.issueId));
  const displaced = (edge: typeof local.typed[number]) =>
    !edge.repositoryId && edge.type === "contract" && blockers?.includes(edge.issueId);
  const side = blockerWriter && local.blockedBy.some(id => contracts.has(id)) ? blockerWriter
    : typedWriter && local.typed.some(displaced) ? typedWriter : undefined;
  if (!side) return;
  const remote = {
    typed: typed ?? local.typed.filter(edge => !displaced(edge)),
    blockedBy: blockers ?? local.blockedBy.filter(id => !contracts.has(id)),
    edges: op.payload.edges ?? Object.fromEntries(Object.entries(local.edges).filter(([id]) => !contracts.has(id))),
  };
  return { side, local, remote };
}

/**
 * The screen proper: everything from here on knows the sender is behind.
 *
 * Split out so {@link screenForConflicts} has ONE place where a surviving
 * operation is recorded, rather than four early returns each of which would have
 * to remember to do it — a field that reached the row without leaving provenance
 * is the original bug wearing a different hat.
 */
function contest(
  db: DatabaseSync,
  op: RemoteOperation,
  baseVersion: number,
  localDeviceId: string | null,
): ApplyInput | null {
  // The applier's record, seq included: without it a screened claim read as a local decision.
  const input: ApplyInput = operationToInput(op);

  /** Canonical field name -> the newest write of it this device holds. */
  const localWrites = localFieldWrites(db, op.entity, op.entityId, baseVersion);
  // In the other order, a steal names the exact checkout a decision just restored.
  // Independent steals name a different predecessor and still contest each other.
  if (op.entity === "issue" && typeof op.payload.previousCheckoutAt === "string" &&
      typeof op.payload.previousHolder === "string" && typeof op.payload.status === "string" &&
      db.prepare("SELECT 1 FROM issues WHERE id = ? AND status = ? AND checkout_agent = ? AND checkout_at = ?")
        .get(op.entityId, op.payload.status, op.payload.previousHolder, op.payload.previousCheckoutAt)) {
    localWrites.delete("checkout_agent");
    localWrites.delete("checkout_at");
  }
  const bases = trackedFields(op.entity).length ? op.payload.collectionBases : null;
  const observed = new Set<string>();
  let withheld: WithheldStatus | null = null;
  if (bases && typeof bases === "object") {
    const held = localFieldWrites(db, op.entity, op.entityId, 0);
    for (const key of trackedFields(op.entity)) {
      if (!(key in op.payload) || !Object.hasOwn(bases, key)) continue;
      const previous = (bases as Record<string, unknown>)[key];
      if (previous !== null && typeof previous !== "string") continue;
      // The conflict's name for it, which is the key itself for all but a ticket's flow state.
      const field = policy(op.entity, key)?.name ?? key;
      observed.add(field);
      const side = held.get(field);
      if (!side || side.opId === previous || side.deviceId === op.deviceId) {
        localWrites.delete(field);
        continue;
      }
      localWrites.set(field, side);
      // A run of offline edits replaces its earlier proposal. Only the two
      // latest alternatives should need a decision, even across page breaks.
      if (previous && side.opId) {
        const earlier = conflictId(op.entity, op.entityId, field, side.opId, previous);
        const removed = db.prepare(`DELETE FROM sync_conflicts WHERE id = ? AND resolved_at IS NULL
          AND remote_device_id = ? AND remote_op_id = ?`).run(earlier, op.deviceId, previous);
        if (removed.changes) {
          withheld ??= takeWithheldStatus(db, earlier);
          db.prepare("DELETE FROM meta WHERE key = ?").run(entriesKey(earlier));
        }
      }
    }
  }
  const gates = op.entity === "relation" && competingGates(db, op, localWrites);
  if (gates) {
    const { side, local, remote } = gates;
    record(db, {
      id: conflictId(op.entity, op.entityId, "gates", side.opId, op.opId),
      entity: op.entity, entityId: op.entityId, field: "gates",
      baseValue: undefined, localValue: local, remoteValue: remote,
      localOpId: side.opId, remoteOpId: op.opId, localDeviceId, remoteDeviceId: op.deviceId,
      localAt: side.at, remoteAt: op.createdAt, detectedAt: nowIso(),
    });
    return null;
  }

  /**
   * A queue version only advances for the order. A milestone version can advance
   * for independent fields too, including references. Never infer a membership
   * edit from the version change that a reference edit caused.
   *
   * ## This branch is a floor, and it stays one
   *
   * STA-260 introduced it because the outbox could not name the incumbent in two
   * ordinary situations; `sync_field_writes` now can, so for a relayed or a
   * compacted order this branch is no longer what saves the plan — the ordinary
   * field record does, WITH an attribution, and the conflict id therefore
   * converges across the fleet where it previously could not.
   *
   * STA-263 closed the second of the two cases this branch was left standing for.
   * A device that bootstrapped from a snapshot used to hold values it had neither
   * authored nor relayed with no per-field provenance behind them; the fold now
   * carries it, so an inherited plan is defended by the ordinary field record,
   * WITH the operation id, exactly like a relayed one.
   *
   * It is still not dead, because one case cannot be reconstructed by anybody: a
   * database upgraded to 011 whose outbox had ALREADY been compacted has nothing
   * to backfill from. The evidence was destroyed before the table existed, and no
   * migration and no fold can bring it back.
   *
   * There, `localOpId` is `null`, the two ORDERS are still retained in full — and
   * it is the orders, not the operation ids, that a human is being asked to choose
   * between — and {@link settleOpenFor} is what closes a record whose id no other
   * device computes. That path is exercised by the "no provenance at all" case in
   * `test/cloud-scalar-conflict-evidence.test.ts`.
   */
  const wholeField = WHOLE[op.entity];
  /**
   * Except an empty list. With no write behind it, it is not a list anybody here chose: a
   * milestone whose membership the log never wrote holds none, and a device that rewound to
   * such a milestone still counts the operations it rewound in its version — so a membership
   * sent again into the new epoch read as behind, and was withheld against nothing, where a
   * fresh device applies it.
   */
  const heldList = wholeField === undefined ? null : readField(db, op.entity, op.entityId, wholeField);
  const nothingHeld = heldList !== null && Array.isArray(heldList.value) && heldList.value.length === 0;
  if (wholeField !== undefined && !observed.has(wholeField) && !localWrites.has(wholeField) && !nothingHeld) {
    for (const key of Object.keys(op.payload)) {
      if (policy(op.entity, key)?.name !== wholeField) continue;
      // A seed's initial membership has no field record. A later reference or stream
      // write advances the same version without changing that list. An actual
      // concurrent member write would already be in localWrites above.
      if (op.entity === "milestone" && baseVersion > 0 && (localWrites.has("refs") || localWrites.has("streams") || localWrites.has("checkpointLinks"))) break;
      localWrites.set(wholeField, { opId: null, at: null, baseValue: undefined });
      break;
    }
  }

  if (localWrites.size === 0) return input;

  const contested = new Set<string>();
  const detectedAt = nowIso();
  const horizonDerived = op.entity === "issue" && derivedHorizonWrite(db, op.entityId, op.payload);

  // First what decides whether another field is a question of its own: a ticket's place in its
  // flow, for its status, and a mark, for what rides with it.
  const markKey = MARKED_UNITS[op.entity]?.mark.key;
  const decides = (key: string): boolean => key === markKey || (op.entity === "issue" && policy("issue", key)?.name === TICKET_FLOW);
  const carriedFields = Object.entries(op.payload).sort(([left], [right]) => Number(decides(right)) - Number(decides(left)));
  for (const [key, carried] of carriedFields) {
    const named = policy(op.entity, key);
    if (!named || named.bookkeeping || named.derivedFrom || withheldWithAnother(op.entity, named, contested)) continue;
    /**
     * A status that came with a contested place is part of that place (`flowStatus`): withheld
     * with it, so each device goes on holding the pair it wrote, and asked about once.
     */
    if (op.entity === "issue" && named.name === "status" && contested.has(TICKET_FLOW)) {
      contested.add("status");
      continue;
    }
    /**
     * An issue's identifier carried by an `update` is a promotion's claim on a number
     * (design/plan.md, "Idea numbers"), never an edit somebody chose: the log decides it
     * (`displaceIdentifierHolder`, `apply.ts`), and screened as an edit, two devices promoting
     * one idea each kept their own number behind a record nothing would close.
     */
    if (op.entity === "issue" && op.verb === "update" && named.name === "identifier") continue;
    /**
     * Nor is the number a promoted idea keeps (`idea-numbers.ts`): staple assigns it, nobody
     * chooses it, and the last write of it in the log is the value on every device, as for the
     * identifier it was taken from. Screened as an edit, two devices that numbered one legacy
     * idea differently would hold a record nobody can answer.
     */
    if (op.entity === "issue" && named.name === "plan_idea_number") continue;
    /**
     * Nor the ticket number a converted idea keeps, for the same reason, nor the rank a conversion
     * puts it at (design/plan.md, "Converting a ticket into an idea"): the end of the plan as each
     * converting device saw it, which nobody chose. Two devices that converted one ticket offline
     * land on the later rank in the log, with nothing to answer.
     */
    if (op.entity === "issue" && named.name === "plan_ticket_number") continue;
    // Nor how often its scaffold was undone: the higher count is the value (`keepHighestGeneration`, `apply.ts`).
    if (op.entity === "issue" && named.name === "scaffold_generation") continue;
    if (op.entity === "issue" && named.name === "plan_rank" && ("planTicketNumber" in op.payload || conversionOp(db, localWrites.get(named.name)?.opId ?? null))) continue;
    // One record per field: an attempt's end is seven keys and one field.
    if (contested.has(named.name)) continue;
    const side = localWrites.get(named.name);
    if (!side) continue;
    // Older writers omit collectionBases. A sender still cannot race its own earlier edit.
    if (trackedFields(op.entity).some((tracked) => policy(op.entity, tracked)?.name === named.name) && side.deviceId === op.deviceId) continue;

    const local = readField(db, op.entity, op.entityId, named.name);
    if (!local.present) continue;
    // Two devices' derivations of one horizon re-derive here after the pull, never a record (`derivedHorizonWrite`).
    if (horizonDerived && named.name === "status") continue;
    // And so are the timestamps derivation writes with it (`DERIVATION_COMPANIONS`).
    if (horizonDerived && DERIVATION_COMPANIONS.includes(named.name)) continue;
    const endUnit = op.entity === "attempt" && named.name === "end";
    const flowUnit = op.entity === "issue" && named.name === TICKET_FLOW;
    const remoteValue = endUnit
      ? attemptEndValue({ ...(local.value as Record<string, unknown>), ...op.payload })
      : flowUnit
        ? ticketFlowFrom(oneSpelling(op.payload))
        : carried;
    if ((op.entity === "milestone" && (named.name === "refs" || named.name === "streams" || named.name === "checkpointLinks")) || (op.entity === "relation" && (named.name === "typed" || named.name === "scope"))) {
      if (sameValue(coordinationRows(local.value), coordinationRows(remoteValue))) continue;
    } else if (sameValue(contestable(op.entity, named.name, local.value), contestable(op.entity, named.name, remoteValue))) continue;
    // An orphan end and a real end, or an end and a state that is not one, are settled by the
    // apply rule, never recorded as a conflict.
    if (endUnit && settledByApplyRule(local.value as Record<string, unknown>, remoteValue as Record<string, unknown>)) continue;

    contested.add(named.name);
    record(db, {
      id: conflictId(op.entity, op.entityId, named.name, side.opId, op.opId),
      entity: op.entity,
      entityId: op.entityId,
      field: named.name,
      baseValue: baseValueFor(db, op.entity, op.entityId, baseVersion, named.name),
      localValue: local.value,
      remoteValue,
      localOpId: side.opId,
      remoteOpId: op.opId,
      localDeviceId,
      remoteDeviceId: op.deviceId,
      localAt: side.at,
      remoteAt: op.createdAt,
      detectedAt,
    });
    if (op.entity === "issue" && named.name === "status") keepStatusOwners(db, conflictId(op.entity, op.entityId, named.name, side.opId, op.opId), op.entityId, local.value, carried, op.payload);
    const unit = unitMarkedBy(op.entity, named.name);
    if (unit) keepCompanions(db, conflictId(op.entity, op.entityId, named.name, side.opId, op.opId), op.entity, op.entityId, unit, oneSpelling(op.payload));
    if (named.name === wholeField || (op.entity === "milestone" && named.name === "refs")) {
      keepEntries(
        db,
        conflictId(op.entity, op.entityId, named.name, side.opId, op.opId),
        named.name === "refs" ? {} : heldEntries(db, op.entity, op.entityId),
        op.payload.entries,
        op.entity === "milestone" ? { rules: milestoneFields.streams(op.payload.streamContext),
          base: bases && typeof bases === "object" && "streams" in bases ? bases.streams : undefined } : undefined,
      );
    }
  }

  if (contested.has(TICKET_FLOW)) {
    const id = conflictId("issue", op.entityId, TICKET_FLOW, localWrites.get(TICKET_FLOW)?.opId ?? null, op.opId);
    keepWithheldStatus(db, id, withheldStatusOf(db, op) ?? withheld);
  } else {
    landWithheldStatus(db, op, withheld, localDeviceId);
  }
  if (contested.size === 0) return input;
  /**
   * A withheld move still counts: `flow_state_version` is the highest any move in the log carried,
   * on every device, whichever place it holds meanwhile.
   */
  if (contested.has(TICKET_FLOW) && typeof op.payload.flowStateVersion === "number") {
    db.prepare("UPDATE issues SET flow_state_version = MAX(COALESCE(flow_state_version, 0), ?) WHERE id = ?").run(op.payload.flowStateVersion, op.entityId);
  }

  // The queue is one list. A milestone can also carry independent fields, so
  // drop its contested members and their attribution together in the loop below.
  if (op.entity === "queue" && contested.has("order")) return null;

  const kept: Record<string, unknown> = {};
  let contentful = false;
  for (const [key, value] of Object.entries(op.payload)) {
    const named = policy(op.entity, key);
    // Context is not a write: an operation with nothing else left moves no last-change time either.
    if (isFlowEntity(op.entity) && isOperationContext(op.entity, key)) continue;
    // A field this build cannot place is passed through untouched: it cannot be
    // screened, and dropping it would delete a newer build's data.
    if (!named) {
      kept[key] = value;
      contentful = true;
      continue;
    }
    if (contested.has(named.name)) continue;
    // Only a direct status decision will replay the checkout. A contested flow
    // place withholds its status too, but the checkout clear must still land.
    if (op.entity === "issue" && contested.has("status") && !contested.has(TICKET_FLOW) && value === null &&
        (named.name === "checkout_agent" || named.name === "checkout_at")) continue;
    if (withheldWithAnother(op.entity, named, contested)) continue;
    kept[key] = value;
    if (!named.bookkeeping) contentful = true;
  }

  return contentful ? { ...input, payload: kept } : null;
}

// ------------------------------------------------- the entries a plan record keeps

/**
 * Who added each entry of a plan or a milestone, when, and its note — keyed by issue id,
 * the shape its operations carry as `entries`.
 *
 * A record of a contested plan holds the two ORDERS, because the order is what somebody
 * is asked to choose between. The entries are not what is contested, but they are what a
 * resolution has to write back: resolved from the orders alone, "keep mine" put every
 * entry back without its note, on every device. So each side's entries are kept beside
 * the record, device-local in `meta` (`conflict_entries:<id>`), written when it is
 * detected and forgotten once it is closed.
 */
type Entries = Record<string, { addedBy: string; addedAt: string; note: string | null }>;

function entriesKey(conflictId: string): string {
  return `conflict_entries:${conflictId}`;
}

function heldEntries(db: DatabaseSync, entity: string, entityId: string): Entries {
  const rows = (
    entity === "queue"
      ? db.prepare("SELECT issue_id, added_by, added_at, note FROM queue_entries").all()
      : db.prepare("SELECT issue_id, added_by, added_at, note FROM milestone_members WHERE milestone_id = ?").all(entityId)
  ) as Array<{ issue_id: string; added_by: string; added_at: string; note: string | null }>;
  return Object.fromEntries(rows.map((row) => [row.issue_id, { addedBy: row.added_by, addedAt: row.added_at, note: row.note }]));
}

function keepEntries(db: DatabaseSync, conflictId: string, local: Entries, remote: unknown, streams?: unknown): void {
  const theirs = remote !== null && typeof remote === "object" && !Array.isArray(remote) ? remote : {};
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING").run(
    entriesKey(conflictId),
    JSON.stringify({ local, remote: theirs, streams }),
  );
}

/**
 * The entries a resolution to `chosen` writes: each chosen issue's, from the side chosen (either,
 * for a custom value). Every chosen issue has one, so no device applying the decision makes one
 * up from the operation's own author and time; only an issue neither side held — one a custom
 * value genuinely adds — is the resolver's, at the decision.
 */
function entriesFor(
  db: DatabaseSync,
  conflict: ConflictRecord,
  choice: ResolutionChoice,
  chosen: unknown,
  actor: string | null,
  at: string,
): Entries | null {
  if (!Array.isArray(chosen)) return null;
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(entriesKey(conflict.id)) as { value: string } | undefined;
  const kept = row === undefined ? { local: {} as Entries, remote: {} as Entries } : (JSON.parse(row.value) as { local: Entries; remote: Entries });
  const from = choice === "local" ? kept.local : choice === "remote" ? kept.remote : { ...kept.remote, ...kept.local };
  const picked: Entries = {};
  for (const id of chosen) {
    if (typeof id === "string") picked[id] = from[id] ?? { addedBy: actor ?? "sync", addedAt: at, note: null };
  }
  return picked;
}

/** Forget the entries, the status owners, the companions and the withheld status of every record that is closed now. */
function forgetClosedEntries(db: DatabaseSync): void {
  db.prepare(
    `DELETE FROM meta WHERE key LIKE 'conflict_entries:%'
       AND substr(key, 18) IN (SELECT id FROM sync_conflicts WHERE resolved_at IS NOT NULL)`,
  ).run();
  db.prepare(
    `DELETE FROM meta WHERE key LIKE 'conflict_status_owner:%'
       AND substr(key, 23) IN (SELECT id FROM sync_conflicts WHERE resolved_at IS NOT NULL)`,
  ).run();
  db.prepare(
    `DELETE FROM meta WHERE key LIKE 'conflict_companions:%'
       AND substr(key, 21) IN (SELECT id FROM sync_conflicts WHERE resolved_at IS NOT NULL)`,
  ).run();
  db.prepare(
    `DELETE FROM meta WHERE key LIKE 'withheld_status:%'
       AND substr(key, 17) IN (SELECT id FROM sync_conflicts WHERE resolved_at IS NOT NULL)`,
  ).run();
}

/**
 * Whether each side of a contested status was derivation's write (`derived_status`, migration
 * 017), kept beside the record like a list's entries, device-local in `meta`
 * (`conflict_status_owner:<id>`). The column is withheld with the status while the record is
 * open, so the resolution has to write it back with the value chosen: derivation's if the side
 * chosen was, nobody's otherwise. Written once, when detected.
 */
function statusOwnerKey(conflictId: string): string {
  return `conflict_status_owner:${conflictId}`;
}

function keepStatusOwners(db: DatabaseSync, id: string, issueId: string, local: unknown, remote: unknown, payload: Record<string, unknown>): void {
  const held = db.prepare("SELECT derived_status FROM issues WHERE id = ?").get(issueId) as { derived_status: string | null } | undefined;
  const carried = "derivedStatus" in payload ? payload.derivedStatus : "derived_status" in payload ? payload.derived_status : undefined;
  const remoteOwned = carried !== undefined ? carried === remote : typeof payload.derived === "string";
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING").run(
    statusOwnerKey(id),
    JSON.stringify({ local: held?.derived_status != null && held.derived_status === local, remote: remoteOwned }),
  );
}

/**
 * Whether an operation on a horizon is derivation's write, and the horizon's status here is
 * derivation's too (design/plan.md, "Accounting"). A horizon's status is a function of
 * synchronized facts (its members, and the plan records that hold it), and every device
 * re-derives it after each pull (`rederivePlanMilestonesAfterPull`): two derivations made from
 * two halves of the facts are settled by deriving again from the merged ones, which every device
 * does alike, so neither is a value a person must choose. The remote status is applied, and the
 * re-derivation after the pull writes the merged answer where it differs. What derivation writes
 * with the status (`DERIVATION_COMPANIONS`) is no choice either: it is applied, and a device's
 * own operations replay in the log's order on its next pull, so every device ends on the last
 * write in the log, as the service's fold does. A horizon left open with a completion time has it
 * cleared after the pull (`clearDerivedCompletion`, `store.ts`). A status a person set, on either
 * side, is still a conflict, and a plain milestone's is unchanged.
 */
function derivedHorizonWrite(db: DatabaseSync, issueId: string, payload: Record<string, unknown>): boolean {
  if (!("status" in payload)) return false;
  const row = db.prepare("SELECT * FROM issues WHERE id = ?").get(issueId) as
    | { kind: string; status: string; plan_rank?: number | null; derived_status: string | null }
    | undefined;
  if (row === undefined || row.kind !== MILESTONE_KIND || row.plan_rank == null) return false;
  if (row.derived_status === null || row.derived_status !== row.status) return false;
  const owner = "derivedStatus" in payload ? payload.derivedStatus : "derived_status" in payload ? payload.derived_status : undefined;
  return owner !== undefined ? owner === payload.status : typeof payload.derived === "string";
}

/** The columns derivation writes beside a status (`deriveOneAncestor`, `store.ts`). */
const DERIVATION_COMPANIONS: readonly string[] = [
  "started_at",
  "completed_at",
  "cancelled_at",
  "blocked_transition_at",
  "unblock_owner",
  "unblock_action",
];

/** The `derived_status` a resolution to `chosen` writes: the chosen value when the side it came from was derivation's. */
function ownerFor(db: DatabaseSync, conflict: ConflictRecord, chosen: unknown): string | null {
  if (typeof chosen !== "string") return null;
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(statusOwnerKey(conflict.id)) as { value: string } | undefined;
  if (row === undefined) return null;
  const kept = JSON.parse(row.value) as { local: boolean; remote: boolean };
  if (sameValue(chosen, conflict.localValue) && kept.local) return chosen;
  if (sameValue(chosen, conflict.remoteValue) && kept.remote) return chosen;
  return null;
}

/**
 * What each side of a contested status or mark says beside it, kept with the record like
 * a list's entries, device-local in `meta` (`conflict_companions:<id>`): the operation that
 * carried the other side's is gone by the time somebody decides. A rider the other side did not
 * send is left out, because there it did not change. Written once, when detected.
 */
function companionsKey(conflictId: string): string {
  return `conflict_companions:${conflictId}`;
}

type Companions = Record<string, unknown>;

function keepCompanions(db: DatabaseSync, id: string, entity: string, entityId: string, unit: MarkedUnit, payload: Record<string, unknown>): void {
  const local: Companions = {};
  const remote: Companions = {};
  for (const { key, column, encoding } of [...unit.companions, ...unit.riders]) {
    local[key] = decodeColumn(readField(db, entity, entityId, column).value, encoding);
    if (key in payload) remote[key] = payload[key];
  }
  if (unit === STATUS_UNIT && !("checkoutAgent" in remote)) {
    const held = payload.incumbentCheckout as Companions | undefined;
    if (typeof held?.checkoutAgent === "string" && typeof held.checkoutAt === "string") {
      remote.checkoutAgent = held.checkoutAgent;
      remote.checkoutAt = held.checkoutAt;
    }
  }
  for (const { key } of unit.companions) remote[key] ??= null;
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING").run(companionsKey(id), JSON.stringify({ local, remote }));
}

/**
 * What a decision about a mark writes beside it: what the side whose value was chosen says. For
 * a value neither side wrote, this device's, with nothing left to describe when the mark is
 * cleared.
 */
function companionsFor(db: DatabaseSync, conflict: ConflictRecord, unit: MarkedUnit, chosen: unknown): Companions {
  const described = Object.fromEntries(unit.companions.map(({ key }) => [key, null]));
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(companionsKey(conflict.id)) as { value: string } | undefined;
  if (row === undefined) return described;
  const kept = JSON.parse(row.value) as { local: Companions; remote: Companions };
  if (sameValue(chosen, conflict.localValue)) return kept.local;
  if (sameValue(chosen, conflict.remoteValue)) return kept.remote;
  return chosen === null ? { ...kept.local, ...described } : kept.local;
}

function retainedCheckout(db: DatabaseSync, id: string, decision: Companions) {
  if (typeof decision.checkoutSourceOp !== "string") return;
  const held = db.prepare(`SELECT i.status, i.checkout_agent AS checkoutAgent, i.checkout_at AS checkoutAt, w.op_id
    FROM issues i JOIN sync_field_writes w ON w.entity = 'issue' AND w.entity_id = i.id
    WHERE i.id = ? AND w.field IN ('checkoutAgent', 'checkout_agent') ORDER BY w.base_version DESC LIMIT 1`).get(id);
  if (typeof held?.op_id === "string" && keepsCheckout(held, held.op_id, decision)) {
    return { checkoutAgent: held.checkoutAgent, checkoutAt: held.checkoutAt };
  }
}

/**
 * A move to review need not have cleared a completion on its own device. Send explicit clears,
 * even where they change nothing, so a tail reader and the snapshot get the same values.
 * A later checkout at the chosen status stands. A void leaves any claim visible until release.
 */
function lifecycleFor(db: DatabaseSync, conflict: ConflictRecord, status: string, picked: unknown, at: string): Companions {
  const row = db.prepare(`SELECT status, completed_at AS completedAt, checkout_agent AS checkoutAgent,
    checkout_at AS checkoutAt, voided_at, (SELECT category FROM workspace_statuses WHERE id = ?) AS category
    FROM issues WHERE id = ?`).get(status, conflict.entityId);
  const side: Companions = row?.status === status ? row : companionsFor(db, conflict, STATUS_UNIT, picked);
  const writtenAt = picked === conflict.localValue ? conflict.localAt : picked === conflict.remoteValue ? conflict.remoteAt : at;
  const completedAt = row?.category === "done" ? side.completedAt ?? writtenAt ?? at : null;
  if (row?.voided_at != null) return { completedAt };
  if (row?.category !== "active") return { completedAt, checkoutAgent: null, checkoutAt: null };
  // Older records kept the contested checkout fields separately. Recover only the pair
  // carried by the chosen operation, never another claim made at the same instant.
  if ((!side.checkoutAgent || !side.checkoutAt) && picked === conflict.remoteValue && conflict.remoteOpId !== null) {
    const fields = db.prepare(`SELECT field, remote_value FROM sync_conflicts
      WHERE entity = 'issue' AND entity_id = ? AND remote_op_id = ? AND field IN ('checkout_agent', 'checkout_at')`)
      .all(conflict.entityId, conflict.remoteOpId);
    for (const field of fields) side[wireKey(String(field.field))] = decodeValue(field.remote_value as string | null);
  }
  if (!side.checkoutAgent || !side.checkoutAt) return { completedAt, checkoutAgent: null, checkoutAt: null };
  return {
    completedAt, checkoutAgent: side.checkoutAgent, checkoutAt: side.checkoutAt,
    checkoutSourceOp: row?.status === status ? statusWriter(db, conflict.entityId) : conflict.remoteOpId,
  };
}

/** A place can decide the status, and a mark its riders. */
function decisionRiders(entity: string, field: string): readonly { key: string; column: string }[] {
  if (entity === "issue" && field === TICKET_FLOW) return [{ key: "status", column: "status" }];
  return unitMarkedBy(entity, field)?.riders ?? [];
}

/** The author's echo must find the same fields that closed locally and on the other devices. */
function decidedFields(entity: string, field: string, value: unknown, companions: Companions): [string, unknown][] {
  const fields: [string, unknown][] = [[field, value]];
  for (const { key, column } of decisionRiders(entity, field)) {
    if (key === "status" && typeof companions.status !== "string") continue;
    if (key in companions) fields.push([column, companions[key]]);
  }
  return fields;
}

// ------------------------------------------- a snapshot re-read on this timeline

/**
 * A snapshot entity, less every value a record on this device is still open about.
 *
 * A device re-reading the snapshot of the timeline it is already on — the applier
 * catch-up, or the recovery of a stuck tail (`sync.ts`) — is handed the fold, and the fold
 * holds the last write of every value: for anything contested here, the other side.
 * Applied as it came, it replaced the value this device holds while the record went on
 * asking which of the two to keep; resolving it "local" then wrote back a value the
 * device no longer had. So what an open record is about is withheld from the re-read,
 * exactly as the screen withholds it from an operation: a field on its own, or a plan or
 * a milestone's members whole. `keeps` answers for the provenance the entity carries.
 */
export function withoutOpenContests(
  db: DatabaseSync,
  input: ApplyInput,
): { input: ApplyInput | null; keeps: (key: string) => boolean } {
  const contested = new Set(
    (
      db
        .prepare("SELECT field FROM sync_conflicts WHERE entity = ? AND entity_id = ? AND resolved_at IS NULL")
        .all(input.entity, input.entityId) as Array<{ field: string }>
    ).map((row) => row.field),
  );
  if (contested.size === 0) return { input, keeps: () => true };
  if (input.entity === "relation" && contested.has("gates")) return { input: null, keeps: () => false };
  if (input.entity === "queue" && contested.has("order")) return { input: null, keeps: () => false };
  const keeps = (key: string): boolean => {
    const named = policy(input.entity, key);
    if (!named) return true;
    return !contested.has(named.name) && !withheldWithAnother(input.entity, named, contested);
  };
  const payload = Object.fromEntries(Object.entries(input.payload).filter(([key]) => keeps(key)));
  return { input: { ...input, payload }, keeps };
}

function entityVersion(db: DatabaseSync, entity: string, entityId: string): number {
  const row = db
    .prepare("SELECT version FROM sync_entity_versions WHERE entity = ? AND entity_id = ?")
    .get(entity, entityId) as { version: number } | undefined;
  return row?.version ?? 0;
}

interface NewConflict {
  readonly id: string;
  readonly entity: string;
  readonly entityId: string;
  readonly field: string;
  readonly baseValue: unknown;
  readonly localValue: unknown;
  readonly remoteValue: unknown;
  readonly localOpId: string | null;
  readonly remoteOpId: string | null;
  readonly localDeviceId: string | null;
  readonly remoteDeviceId: string | null;
  readonly localAt: string | null;
  readonly remoteAt: string | null;
  readonly detectedAt: string;
}

/**
 * Write the record, once.
 *
 * `DO NOTHING` rather than `DO UPDATE`: the id is a function of the two
 * operations, so a second insert is the same disagreement seen again — a
 * re-delivered page, or the same pair reaching this device by another route —
 * and the first detection is the true one. Re-detecting must not move
 * `detected_at`, and must certainly not reopen something already resolved.
 */
function record(db: DatabaseSync, conflict: NewConflict): void {
  db.prepare(
    `INSERT INTO sync_conflicts
       (id, entity, entity_id, field, base_value, local_value, remote_value,
        local_op_id, remote_op_id, local_device_id, remote_device_id,
        local_at, remote_at, detected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO NOTHING`,
  ).run(
    conflict.id,
    conflict.entity,
    conflict.entityId,
    conflict.field,
    encodeValue(conflict.baseValue),
    encodeValue(conflict.localValue),
    encodeValue(conflict.remoteValue),
    conflict.localOpId,
    conflict.remoteOpId,
    conflict.localDeviceId,
    conflict.remoteDeviceId,
    conflict.localAt,
    conflict.remoteAt,
    conflict.detectedAt,
  );
}

/**
 * The canonical event of a status resolution (`design/timing-semantics.md`, clarifications): a
 * `status_changed` to the chosen value, written at the decision instant on EVERY device the
 * decision reaches — whether or not the row moves there — and naming where the disagreement
 * began (`conflictStartedAt`, the earlier of the two contested writes). The two sides held
 * different histories between those instants; the replay reads that span as the chosen status,
 * approximate (`conflict_resolved`), so every device reads the same partition.
 *
 * Written by the resolving device under this device's own order, and carried on the `conflict`
 * operation (never on the domain write, so it is written once), which every other device applies
 * whatever its own record says: both decisions' events are held everywhere, and the decision
 * later in the log is the one every device's row keeps (`applyConflictOperation`).
 */
export interface ResolutionEvent {
  readonly issueId: string;
  readonly from: string | null;
  readonly to: string;
  readonly at: string;
  readonly conflictStartedAt: string;
  /** The later of the two contested writes: events after it are ones both sides hold. */
  readonly conflictLastWriteAt: string;
  readonly actor: string | null;
  readonly deviceId: string | null;
  readonly seq: number | null;
}

function writeResolutionEvent(db: DatabaseSync, event: ResolutionEvent, conflictId: string, dedupKey: string | null, originSeq: number | null | undefined): number | null {
  const identifier = (db.prepare("SELECT identifier FROM issues WHERE id = ?").get(event.issueId) as { identifier: string } | undefined)?.identifier;
  if (identifier === undefined) return null;
  return writeEventRow(db, {
    kind: "status_changed",
    issueId: event.issueId,
    actor: event.actor,
    payload: {
      identifier,
      from: event.from,
      to: event.to,
      resolvesConflict: conflictId,
      conflictStartedAt: event.conflictStartedAt,
      conflictLastWriteAt: event.conflictLastWriteAt,
    },
    createdAt: event.at,
    dedupKey,
    originDevice: event.deviceId,
    originSeq: originSeq ?? null,
  });
}

// ------------------------------------------------------------------- reads

interface ConflictRow {
  id: string;
  entity: string;
  entity_id: string;
  field: string;
  base_value: string | null;
  local_value: string | null;
  remote_value: string | null;
  local_op_id: string | null;
  remote_op_id: string | null;
  local_device_id: string | null;
  remote_device_id: string | null;
  local_at: string | null;
  remote_at: string | null;
  detected_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  resolution: string | null;
}

const SELECT_CONFLICT = `SELECT id, entity, entity_id, field, base_value, local_value, remote_value,
       local_op_id, remote_op_id, local_device_id, remote_device_id, local_at, remote_at,
       detected_at, resolved_at, resolved_by, resolution
  FROM sync_conflicts`;

function view(row: ConflictRow): ConflictRecord {
  const localValue = decodeValue(row.local_value);
  const remoteValue = decodeValue(row.remote_value);
  const resolvedValue = row.resolved_at === null ? undefined : decodeValue(row.resolution);
  const same = (one: unknown, other: unknown): boolean => sameValue(contestable(row.entity, row.field, one), contestable(row.entity, row.field, other));
  const resolvedChoice: ResolutionChoice | null =
    row.resolved_at === null
      ? null
      : same(resolvedValue, localValue)
        ? "local"
        : same(resolvedValue, remoteValue)
          ? "remote"
          : "custom";

  return {
    id: row.id,
    entity: row.entity,
    entityId: row.entity_id,
    field: row.field,
    baseValue: decodeValue(row.base_value),
    localValue,
    remoteValue,
    localOpId: row.local_op_id,
    remoteOpId: row.remote_op_id,
    localDeviceId: row.local_device_id,
    remoteDeviceId: row.remote_device_id,
    localAt: row.local_at,
    remoteAt: row.remote_at,
    detectedAt: row.detected_at,
    resolvedAt: row.resolved_at,
    resolvedBy: row.resolved_by,
    resolvedValue,
    resolvedChoice,
  };
}

/** Open conflicts, oldest first. Pass `includeResolved` for the audit trail. */
export function listConflicts(
  db: DatabaseSync,
  options: { includeResolved?: boolean } = {},
): ConflictRecord[] {
  const where = options.includeResolved ? "" : " WHERE resolved_at IS NULL";
  const rows = db
    .prepare(`${SELECT_CONFLICT}${where} ORDER BY detected_at, id`)
    .all() as unknown as ConflictRow[];
  return rows.map(view);
}

export function getConflict(db: DatabaseSync, id: string): ConflictRecord | null {
  const row = db.prepare(`${SELECT_CONFLICT} WHERE id = ?`).get(id) as ConflictRow | undefined;
  return row === undefined ? null : view(row);
}

export function countOpenConflicts(db: DatabaseSync): number {
  return (
    db.prepare("SELECT COUNT(*) AS n FROM sync_conflicts WHERE resolved_at IS NULL").get() as {
      n: number;
    }
  ).n;
}

// -------------------------------------------------------------- resolution

/**
 * The verb a resolution emits for an entity.
 *
 * An ordered collection is replaced whole because that is the only shape it
 * replicates in; an identifier is a `renumber` because that is what the change
 * is, and a receiver that treats it as an ordinary update would be right by
 * accident rather than by contract.
 */
/**
 * Whether a resolution says when the entity last changed (`updated_at`). The `milestone` entity
 * also carries fields of issues that are not milestones (a ticket's criterion marks, an idea's
 * links), and those keep no `milestone_meta` row for a time to go in.
 */
function stamped(db: DatabaseSync, entity: string, entityId: string): boolean {
  if (entity !== "milestone") return entity === "issue" || entity === "project" || entity === "flow" || entity === "flowProposal";
  return db.prepare("SELECT 1 FROM issues WHERE id = ? AND kind = ?").get(entityId, MILESTONE_KIND) !== undefined;
}

function resolutionVerb(entity: string, field: string): SyncVerb {
  if (WHOLE[entity] === field) return "replace";
  if (entity === "issue" && field === "identifier") return "renumber";
  return "update";
}

const HORIZON_INSTRUCTION_COLUMNS = new Set(["plan_run_mode", "acceptance_criteria", "plan_rank", "title", "identifier"]);

/** A resolution and the ordinary write it accompanies can each be the one that lands. */
export function instructionMoveRoots(db: DatabaseSync, entity: string, id: string, payload: Record<string, unknown>): string[] {
  if (entity === "kind" && (id === IDEA_KIND || id === MILESTONE_KIND)) return horizonInstructionRoots(db);
  if (entity === "issue" && Object.keys(payload).some(key => HORIZON_INSTRUCTION_COLUMNS.has(ISSUE_COLUMNS[key]?.column ?? ""))) {
    const milestone = db.prepare("SELECT plan_rank FROM issues WHERE id = ? AND kind = ?").get(id, MILESTONE_KIND);
    if (milestone && (milestone.plan_rank !== null || "planRank" in payload || "plan_rank" in payload)) return horizonInstructionRoots(db, id);
  }
  if (entity === "issue" && ("parentId" in payload || "parent_id" in payload)) return [id];
  if (entity !== "milestone" || !Array.isArray(payload.members)) return [];
  const changed = new Set(payload.members.filter((member): member is string => typeof member === "string"));
  const prior = db.prepare("SELECT issue_id FROM milestone_members WHERE milestone_id = ?").all(id) as Array<{ issue_id: string }>;
  for (const { issue_id } of prior) if (!changed.delete(issue_id)) changed.add(issue_id);
  return [...changed];
}

/**
 * Settle a conflict by choosing a value, on the record.
 *
 * The whole of the ticket's bar is in the ordering here:
 *
 *   1. Already resolved identically -> no-op. Resolving twice is not two
 *      decisions and must not emit two operations.
 *   2. Already resolved differently -> refused. A resolution is not overwritten
 *      by a later opinion; disagreeing with one is a new decision about the
 *      current value, which is an ordinary edit and conflicts as one.
 *   3. The domain write goes through `applyToDatabase`, so a resolution writes
 *      rows by exactly the rule an applied operation does, for every entity,
 *      with no second implementation to drift.
 *   4. Both the domain change and the decision are journaled inside ONE scope,
 *      so they are one transaction and two operations — a NEW pair, carrying a
 *      `baseVersion` the seam allocates fresh. Neither of the operations that
 *      disagreed is touched. History is appended to.
 */
export function resolveConflict(db: DatabaseSync, request: ResolveRequest): ResolveOutcome {
  const outcome = decide(db, request);
  // A settled identifier moved an issue; this machine's hub cross-links follow it.
  if (outcome.renumbered.length > 0 || (outcome.changed && outcome.conflict.field === "identifier")) {
    carryIdentifierMovesToHub(db, stapleHome());
  }
  return outcome;
}

function decide(db: DatabaseSync, request: ResolveRequest): ResolveOutcome {
  const journal = journalFor(db);

  return journal.run(() => {
    const conflict = getConflict(db, request.id);
    if (conflict === null) {
      throw new StapleError("not_found", `No conflict "${request.id}".`);
    }

    // A setting record from before the value was unwrapped holds the envelope; write the value.
    const picked = conflict.entity === "setting" ? settingValueOf(chooseValue(conflict, request)) : chooseValue(conflict, request);
    const ticketFlow = conflict.entity === "issue" && conflict.field === TICKET_FLOW;
    const flowStatus = ticketFlow ? whileVoided(db, conflict.entityId, statusOfSide(db, conflict, request.choice, picked, journal.deviceIdentity())) : null;
    let chosen = ticketFlow && ticketFlowFrom(picked) !== null ? { ...ticketFlowFrom(picked), flowStatus } : picked;
    if (conflict.entity === "issue" && conflict.field === "status" && typeof picked === "string" && !isDefined(db, "status", picked)) {
      const removed = removalTarget(db, "status", picked);
      if (removed) chosen = usableTarget(db, "status", picked, removed.to, null) ?? picked;
    }
    if (conflict.entity === "setting") assertPersonOnlyChoice(conflict.entityId, chosen, request.person);
    if (conflict.entity === "flow" || conflict.entity === "flowProposal") assertFlowChoice(conflict, request);
    if (conflict.entity === "issue" && (ticketFlow || conflict.field === "status")) assertFlowStatusChoice(db, conflict, request);
    if (conflict.entity === "issue" && conflict.field === "source" && request.choice === "custom") {
      throw new StapleError("validation", "Choose the local or remote source, then edit its agreement.");
    }
    if (conflict.entity === "relation" && conflict.field === "gates" && request.choice === "custom") {
      throw new StapleError("validation", "Choose the local or remote dependency set, then edit individual relations.");
    }
    if (conflict.entity === "relation" && conflict.field === "scope" && !validRelationScopes(chosen)) {
      throw new StapleError("validation", "Choose a valid list of watched paths.");
    }
    if (conflict.entity === "relation" && conflict.field === "typed" && !typedEdges(conflict.entityId, chosen)) {
      throw new StapleError("validation", "Choose a valid list of typed relations.");
    }
    if (ticketFlow && ticketFlowFrom(chosen) === null) {
      throw new StapleError("validation", "Choose a whole flow state: flowId, flowVersionId, flowStage and flowRound, with flowCapExtra when the cap was raised.");
    }
    if (conflict.entity === "milestone" && conflict.field === "checkpointLinks" && !milestoneFields.checkpointLinks(chosen)) {
      throw new StapleError("validation", "Choose a valid list of checkpoint links.");
    }
    if (conflict.entity === "milestone" && conflict.field === "streams" && !milestoneFields.streams(chosen)) {
      throw new StapleError("validation", "Choose valid milestone streams with distinct keys and targets.");
    }
    if (conflict.entity === "milestone" && conflict.field === "refs" && !milestoneFields.refs(chosen)) {
      throw new StapleError("validation", "Choose a valid list of milestone references with no duplicate tickets.");
    }

    if (conflict.resolvedAt !== null) {
      if (sameValue(contestable(conflict.entity, conflict.field, conflict.resolvedValue), contestable(conflict.entity, conflict.field, chosen))) {
        return { conflict, changed: false, renumbered: [] };
      }
      throw new StapleError(
        "conflict",
        `Conflict ${conflict.id} was already resolved by ${conflict.resolvedBy ?? "someone"} at ` +
          `${conflict.resolvedAt}. A resolution is not overturned in place — edit the field if you ` +
          `want it to say something else, and that edit is on the record as its own decision.`,
      );
    }

    if (conflict.entity === "issue" && STATUS_UNIT.riders.some(r => r.column === conflict.field) &&
        db.prepare("SELECT 1 FROM sync_conflicts WHERE entity = 'issue' AND entity_id = ? AND field = 'status' AND resolved_at IS NULL")
          .get(conflict.entityId)) {
      throw new StapleError("validation", "Resolve the status conflict first. It decides completion and checkout together.");
    }
    const renumbered = freeIdentifier(db, conflict, chosen);
    const actor = request.actor ?? null;
    // The decision's one instant (`Journal.mutationAt`): the row, the record and the event it writes.
    const at = journal.mutationAt();
    // The status this decision writes: the one chosen, or the one that goes with the place chosen,
    // written even when no status is in dispute on this device: a third one can hold another.
    const status = conflict.entity !== "issue" ? null : ticketFlow ? flowStatus : conflict.field === "status" && typeof chosen === "string" ? chosen : null;
    const statusBefore =
      status !== null ? ((db.prepare("SELECT status FROM issues WHERE id = ?").get(conflict.entityId) as { status: string } | undefined)?.status ?? null) : null;
    const verb = resolutionVerb(conflict.entity, conflict.field);

    /**
     * Every write the decision implies, as one list.
     *
     * For an ordinary field that is one write. For an identifier it is TWO, and
     * the second is the reason this is a list rather than a value: the deciding
     * device may already hold the losing issue at the right number, so locally
     * that write is a no-op — but the device in the mirror-image state does not,
     * and a decision that only journaled what happened to change HERE would
     * arrive there as half a swap. The assignment is stated in full so that any
     * device reaches the same allocation from any starting point.
     */
    const writes: Array<{ entityId: string; value: unknown }> = [
      { entityId: conflict.entityId, value: chosen },
    ];
    for (const assignment of otherIdentifierAssignment(db, conflict, chosen, renumbered)) {
      writes.push(assignment);
    }

    // A plan or a milestone's members go back with each entry's author, time and note.
    const entries = WHOLE[conflict.entity] === conflict.field ? entriesFor(db, conflict, request.choice, chosen, actor, at) : null;
    /**
     * What the decision writes beside the value, the same on every device: a list's entries, and
     * a status's `status_version` — the token every status write carries, withheld with the
     * status while the record was open. Without it each device kept the token it held and a
     * fresh device took the last one the log carried.
     */
    const companions: Record<string, unknown> = {};
    if (entries !== null) companions.entries = entries;
    if (conflict.entity === "milestone" && (conflict.field === "members" || conflict.field === "refs")) {
      // Each writer may have pruned a different rule. Restore the definitions
      // supported by the chosen list and send that same result to every reader.
      const evidence = db.prepare("SELECT value FROM meta WHERE key = ?").get(entriesKey(conflict.id));
      const context = evidence && JSON.parse(String(evidence.value)).streams;
      const other = milestoneFields.streams(context?.rules);
      const current = localFieldWrites(db, "milestone", conflict.entityId, 0).get("streams")?.opId ?? null;
      if (other?.length && context.base === current) {
        const rules = milestoneStreams(db, conflict.entityId);
        const candidates = [...rules, ...other.filter(s => !rules.some(r => r.key === s.key))];
        const supported = (value: unknown) => {
          const state = {
            streams: candidates,
            members: readField(db, "milestone", conflict.entityId, "members").value,
            refs: milestoneReferences(db, conflict.entityId),
            [conflict.field]: value,
          };
          reconcileStreams(state, { [conflict.field]: value, streamContext: other });
          return state.streams;
        };
        // Only replace the definitions if a writer actually lost a rule.
        // Never resurrect an independent, explicit stream deletion.
        const selected = supported(chosen);
        const remote = new Set(supported(conflict.remoteValue).map(rule => rule.key));
        if (selected.some(rule => !remote.has(rule.key) || !rules.some(r => r.key === rule.key))) {
          companions.streams = selected;
        } else {
          companions.streamContext = selected;
        }
      }
    }
    /**
     * A resolution is a write, and an entity that says when it last changed says so at the
     * decision. Until then each side held its own edit's time; without this they held them for
     * ever, the one column the decision did not name (`test/sync-mutation-convergence.test.ts`).
     */
    if (stamped(db, conflict.entity, conflict.entityId)) companions.updatedAt = at;
    if (conflict.entity === "issue" && status !== null) {
      const row = db.prepare("SELECT status_version FROM issues WHERE id = ?").get(conflict.entityId) as { status_version: number } | undefined;
      if (row !== undefined) companions.statusVersion = row.status_version + 1;
      // And who wrote the status chosen, withheld with it while the record was open.
      companions.derivedStatus = ticketFlow ? null : ownerFor(db, conflict, chosen);
    }
    if (ticketFlow) {
      if (status !== null) companions.status = status;
      // Above both sides', so a later write made on either counts on from the decision.
      const versions = [conflict.localValue, conflict.remoteValue, ticketFlowUnit(db, conflict.entityId)].map((side) => ticketFlowFrom(side)?.flowStateVersion ?? 0);
      companions.flowStateVersion = Math.max(...versions) + 1;
    }
    if (conflict.entity === "issue" && conflict.field === "kind") Object.assign(companions, numberForKind(db, conflict.entityId, chosen));
    // Carry the selected lifecycle fields or the details of the chosen void or retraction.
    const unit = unitMarkedBy(conflict.entity, conflict.field);
    if (unit === STATUS_UNIT && status !== null) Object.assign(companions, lifecycleFor(db, conflict, status, picked, at));
    else if (unit) Object.assign(companions, companionsFor(db, conflict, unit, chosen));
    for (const write of writes) {
      const payload: Record<string, unknown> = { ...resolutionPayload(conflict.entity, conflict.field, write.value), ...companions };
      const roots = instructionMoveRoots(db, conflict.entity, write.entityId, payload);
      const reportMoves = roots.length ? trackInstructionMoves(new WorkspaceStore(db, "", ""), roots, actor) : null;
      applyToDatabase(db, {
        entity: conflict.entity,
        entityId: write.entityId,
        verb,
        payload,
        actor,
        deviceId: null,
        at,
        opId: null,
      });
      reportMoves?.();
      journal.record({
        entity: conflict.entity as SyncEntity,
        entityId: write.entityId,
        verb,
        payload,
        actor,
      });
    }

    const [here, there] = ticketFlow ? [conflict.localValue, conflict.remoteValue].map(ticketFlowFrom) : [];
    if (here?.flowStage && there?.flowStage) {
      const { flowVersionId, flowStage } = chosen as TicketFlowState;
      const choseHere = here.flowVersionId === flowVersionId && here.flowStage === flowStage;
      settlePlace(new WorkspaceStore(db, "", ""), conflict.entityId, choseHere ? there : here, actor);
    }

    let resolution: ResolutionEvent | null = null;
    if (statusBefore !== null && status !== null) {
      const writes = [conflict.localAt, conflict.remoteAt].filter((instant): instant is string => typeof instant === "string").sort();
      const started = writes[0] ?? at;
      const last = writes[writes.length - 1] ?? at;
      resolution = {
        issueId: conflict.entityId,
        from: statusBefore,
        to: status,
        at,
        conflictStartedAt: started < at ? started : at,
        conflictLastWriteAt: last < at ? last : at,
        actor,
        deviceId: journal.deviceIdentity(),
        seq: null,
      };
      const seq = writeResolutionEvent(db, resolution, conflict.id, journal.eventDedupKey("status_changed"), null);
      resolution = { ...resolution, seq };
    }

    settleOpenFor(db, conflict.entity, conflict.entityId, conflict.field, at, actor, chosen, companions, null);
    forgetClosedEntries(db);
    releaseWithheldEvents(db);
    const side = request.choice !== "custom" ? request.choice : sameValue(chosen, conflict.localValue) ? "local" : sameValue(chosen, conflict.remoteValue) ? "remote" : null;
    if (resolution !== null) settleAttemptEnds(db, conflict, side, actor);

    /**
     * The decision replicates as its own operation so that every other device
     * closes the SAME record rather than merely observing the field settle. It
     * carries the value and not the side: "remote" is a label relative to the
     * device that used it, and the other machine's remote is its local.
     */
    journal.record({
      entity: "conflict",
      entityId: conflict.id,
      verb: "update",
      payload: {
        resolvedAt: at,
        resolvedBy: actor,
        value: chosen,
        entity: conflict.entity,
        targetId: conflict.entityId,
        field: conflict.field,
        ...(resolution !== null ? { resolutionEvent: resolution } : {}),
        /**
         * And what the resolving write carries beside the value. A device with its own record
         * open withholds that write, and closes its record by this one: from the value alone,
         * it wrote the resolver as the author of every entry of a list, at the moment of the
         * decision, and kept its own `status_version`, where every other device held the log's.
         */
        ...companions,
      },
      actor,
    });

    return { conflict: getConflict(db, conflict.id)!, changed: true, renumbered };
  });
}

/**
 * The number a plan record goes by once its kind is decided. One device undid its scaffold and
 * another scaffolded it again: while the kind is open each keeps its own, and a promotion's ticket
 * number wins over an idea number either way (`displaceIdentifierHolder`, `apply.ts`). Decided, an
 * idea goes by the idea number it keeps and an epic by the ticket number it does, unless another
 * issue holds it.
 */
function numberForKind(db: DatabaseSync, issueId: string, kind: unknown): { identifier?: string } {
  const row = db.prepare("SELECT identifier, plan_idea_number AS idea, plan_ticket_number AS ticket FROM issues WHERE id = ? AND plan_maturity IS NOT NULL").get(issueId) as
    | { identifier: string; idea: string | null; ticket: string | null }
    | undefined;
  if (row === undefined || isIdeaNumber(row.identifier) === (kind === IDEA_KIND)) return {};
  const number = kind === IDEA_KIND ? row.idea : row.ticket;
  if (number === null || db.prepare("SELECT 1 AS hit FROM issues WHERE identifier = ?").get(number) !== undefined) return {};
  return { identifier: number };
}

function chooseValue(conflict: ConflictRecord, request: ResolveRequest): unknown {
  if (request.choice === "local") return conflict.localValue;
  if (request.choice === "remote") return conflict.remoteValue;
  if (request.value === undefined) {
    throw new StapleError(
      "validation",
      `A custom resolution needs the value to resolve to. Pass one, or choose "local" ` +
        `(${JSON.stringify(conflict.localValue)}) or "remote" (${JSON.stringify(conflict.remoteValue)}).`,
    );
  }
  return request.value;
}

function close(
  db: DatabaseSync,
  id: string,
  at: string,
  actor: string | null,
  value: unknown,
  seq: number | null,
): void {
  db.prepare(
    "UPDATE sync_conflicts SET resolved_at = ?, resolved_by = ?, resolution = ?, decided_seq = ? WHERE id = ?",
  ).run(at, actor, JSON.stringify(value ?? null), seq, id);
}

/**
 * A decision about a field settles every OPEN record about that same field here.
 *
 * A conflict id is a function of the two operation ids, sorted, so that two
 * devices holding mirrored views of one disagreement compute the same id and a
 * resolution emitted by either closes the record on both. That derivation needs
 * both ids, and there is one case where this device cannot supply its own: an
 * ordered collection whose incumbent order was APPLIED rather than authored
 * here, or authored here and then compacted out of the outbox. Those records are
 * real — they retain both orders, which is the point — but their id is derived
 * from `(null, remote)` and no other device computes it.
 *
 * Without this, such a record would outlive its own resolution: the field
 * settles, every device converges, and this one still reports an open conflict
 * about a plan that was decided. That is a false alarm, and a false alarm about
 * the exact mechanism that exists to be trusted is expensive.
 *
 * So the rule is stated on the FIELD rather than on the record id: once someone
 * has decided what this collection holds, no record on this device may still
 * claim it is undecided. Nothing is discarded — the row keeps both values, and
 * now names the value chosen and who chose it, which is the audit shape the
 * contract asks for. Records already closed are untouched, including ones closed
 * to a different value, exactly as before: *"a resolution is not overwritten by
 * a later opinion"*.
 */
function settleOpenFor(
  db: DatabaseSync,
  entity: string,
  entityId: string,
  field: string,
  at: string,
  actor: string | null,
  value: unknown,
  companions: Companions,
  seq: number | null,
): void {
  const settle = db.prepare(
    `UPDATE sync_conflicts SET resolved_at = ?, resolved_by = ?, resolution = ?, decided_seq = ?
      WHERE entity = ? AND entity_id = ? AND field = ? AND resolved_at IS NULL`,
  );
  for (const [name, chosen] of decidedFields(entity, field, value, companions)) {
    settle.run(at, actor, JSON.stringify(chosen ?? null), seq, entity, entityId, name);
  }
}

/**
 * Where the identifier that was NOT chosen ends up.
 *
 * Only identifiers have a second half: the two values in the conflict are two
 * numbers in one `UNIQUE` namespace, so settling which issue owns one settles
 * which issue owns the other. If the incumbent was moved, that is the answer; if
 * it was not, the answer is whichever issue is already sitting on the losing
 * value, and saying so out loud is what makes the decision portable to a device
 * whose issues are the other way round.
 */
function otherIdentifierAssignment(
  db: DatabaseSync,
  conflict: ConflictRecord,
  chosen: unknown,
  renumbered: readonly Renumbering[],
): Array<{ entityId: string; value: unknown }> {
  if (conflict.entity !== "issue" || conflict.field !== "identifier") return [];
  if (renumbered.length > 0) {
    return renumbered.map((move) => ({ entityId: move.issueId, value: move.to }));
  }

  const other = sameValue(chosen, conflict.localValue) ? conflict.remoteValue : conflict.localValue;
  if (typeof other !== "string") return [];
  const holder = db.prepare("SELECT id FROM issues WHERE identifier = ?").get(other) as
    | { id: string }
    | undefined;
  if (holder === undefined || holder.id === conflict.entityId) return [];
  return [{ entityId: holder.id, value: other }];
}

/**
 * Make room for a chosen identifier by moving whoever currently holds it.
 *
 * `issues.identifier` carries a `UNIQUE` index, so "give this issue that number"
 * is only expressible if the incumbent gives it up. Doing that silently would be
 * the same sin this module exists to remove, so the move is journaled as its own
 * `renumber` operation and reported back to the caller for every surface to
 * show. The replacement is found by suffixing rather than by allocating, for the
 * same reason the applier does it: `meta.next_issue_number` never synchronizes,
 * so two devices consulting their own counters would diverge a second time.
 */
function freeIdentifier(
  db: DatabaseSync,
  conflict: ConflictRecord,
  chosen: unknown,
): Renumbering[] {
  if (conflict.entity !== "issue" || conflict.field !== "identifier") return [];
  if (typeof chosen !== "string") return [];

  const holder = db.prepare("SELECT id FROM issues WHERE identifier = ?").get(chosen) as
    | { id: string }
    | undefined;
  if (holder === undefined || holder.id === conflict.entityId) return [];

  let replacement: string | null = null;
  for (let n = 1; n < 1000; n += 1) {
    const candidate = `${chosen}+${n}`;
    const taken = db.prepare("SELECT 1 AS hit FROM issues WHERE identifier = ?").get(candidate);
    if (taken === undefined) {
      replacement = candidate;
      break;
    }
  }
  if (replacement === null) {
    throw new StapleError("conflict", `Could not find a free identifier near ${chosen}.`);
  }

  /**
   * The row moves here so the chosen value is free by the time it is written;
   * the OPERATION for the move is journaled by the caller's assignment loop,
   * which states the whole allocation in one place.
   */
  moveIdentifier(db, holder.id, replacement);
  return [{ issueId: holder.id, from: chosen, to: replacement }];
}

// ----------------------------------------------- applying somebody's decision

/**
 * Apply a `conflict` operation: another device settled something.
 *
 * A decision closes every open record for its field. Two devices can decide
 * from different records, so each record closed must remember the decision's
 * log position. Older clients left sibling records without a position, so
 * only a journaled local decision waiting for its echo can stand without one.
 *
 * The conflict may be unknown here: a device that bootstrapped after the
 * disagreement never detected it. Recording a stranger's conflict from a
 * resolution would be recording a settled argument as an open one, so the
 * decision's effect is applied and nothing is opened.
 */
export function applyConflictOperation(db: DatabaseSync, op: RemoteOperation): boolean {
  const { payload } = op;
  const entity = typeof payload.entity === "string" ? payload.entity : null;
  const targetId = typeof payload.targetId === "string" ? payload.targetId : null;
  const field = typeof payload.field === "string" ? payload.field : null;
  if (entity === null || targetId === null || field === null) return false;

  const value = payload.value;
  const at = typeof payload.resolvedAt === "string" ? payload.resolvedAt : op.createdAt;
  const resolvedBy = typeof payload.resolvedBy === "string" ? payload.resolvedBy : op.actor || null;

  /**
   * The decision's canonical event, first and on every device, whatever this device's record
   * says: a device that resolved the same record itself holds both decisions, as every other
   * device does. Dated at the decision, in the resolving device's order.
   */
  const carried = payload.resolutionEvent;
  if (carried !== null && typeof carried === "object" && !Array.isArray(carried) && op.deviceId !== localDevice(db)) {
    const event = carried as Record<string, unknown>;
    if (typeof event.issueId === "string" && typeof event.to === "string" && typeof event.at === "string" && typeof event.conflictStartedAt === "string") {
      writeResolutionEvent(
        db,
        {
          issueId: event.issueId,
          from: typeof event.from === "string" ? event.from : null,
          to: event.to,
          at: event.at,
          conflictStartedAt: event.conflictStartedAt,
          conflictLastWriteAt: typeof event.conflictLastWriteAt === "string" ? event.conflictLastWriteAt : event.conflictStartedAt,
          actor: typeof event.actor === "string" ? event.actor : null,
          deviceId: op.deviceId,
          seq: null,
        },
        op.entityId,
        journalFor(db).eventDedupKey("status_changed"),
        typeof event.seq === "number" ? event.seq : null,
      );
    }
  }

  const existing = getConflict(db, op.entityId);
  if (existing !== null && existing.resolvedAt !== null) {
    /**
     * Two devices can decide one record offline, to different values. Every device keeps the
     * decision with the higher seq — the later one in the log — so the rows converge: a fresh
     * device reading the tail applies both in order, and so must a device whose own decision
     * lost. This device's own decision coming back only records where it landed; a decision
     * arriving while this device's own is not in the log yet is earlier than it, and loses.
     */
    const decided = decidedSeq(db, op.entityId);
    const resolvedAt = existing.resolvedAt;
    /**
     * Where this device's decision stands, the losing decision's own write (the domain operation
     * before it) may have opened a record against it here: the field is decided, so it closes
     * to the decision that stands, as the winning side's arrival closes it on the other device.
     */
    const standing = (seq: number | null): false => {
      /**
       * Only the record whose remote side IS the losing decision's value — the one its own
       * resolving write opened here — and never for a whole list (the plan, a milestone's
       * members, a vocabulary's order): a list's records are not one write against one write,
       * and closing them here while they stay open elsewhere let a later write land here and be
       * withheld there (`test/cloud-fleet-sweep.test.ts`, seed 163).
       */
      if (WHOLE[entity] !== field && field !== "order") {
        const open = listConflicts(db);
        const losingStatusWrites = new Set<string>();
        for (const record of open) {
          if (record.entity !== entity || record.entityId !== targetId || record.field !== field) continue;
          if (!sameValue(contestable(entity, field, record.remoteValue), contestable(entity, field, value))) continue;
          close(db, record.id, resolvedAt, existing.resolvedBy, existing.resolvedValue, seq);
          if (entity === "issue" && field === "status" && record.remoteOpId !== null) losingStatusWrites.add(record.remoteOpId);
        }
        // A losing status write can also have contested the winning completion or claim.
        // Only close records opened by that very write, leaving later edits alone.
        if (losingStatusWrites.size) {
          for (const other of open) {
            if (other.entityId !== targetId || other.remoteOpId === null || !losingStatusWrites.has(other.remoteOpId)) continue;
            if (STATUS_UNIT.riders.some(r => r.column === other.field)) {
              close(db, other.id, resolvedAt, existing.resolvedBy, other.localValue, seq);
            }
          }
          forgetClosedEntries(db);
        }
      }
      return false;
    };
    if (op.deviceId === localDevice(db)) {
      if (decided === null) {
        // Only fill pending positions. Two decisions can share a timestamp.
        const note = db.prepare(`UPDATE sync_conflicts SET decided_seq = ?
          WHERE entity = ? AND entity_id = ? AND field = ? AND resolved_at = ? AND decided_seq IS NULL`);
        for (const [name] of decidedFields(entity, field, value, payload)) note.run(op.seq, entity, targetId, name, resolvedAt);
      }
      return standing(decided ?? op.seq);
    }
    if (decided === null ? pendingLocalDecision(db, existing) : op.seq <= decided) return standing(decided);
    // Even an identical choice is a new decision. An intervening decision
    // from another record may have changed the field since this one closed.
  }

  // The issue write immediately before a legacy decision was screened against
  // its base. Its conflict record has no issue base of its own. Only reapply it
  // when a dispute here actually withheld the field, never over a settled status.
  if (entity === "issue" && STATUS_UNIT.riders.some(r => r.column === field) &&
      !db.prepare(`SELECT 1 FROM sync_conflicts WHERE entity = 'issue' AND entity_id = ?
        AND field = ? AND resolved_at IS NULL`).get(targetId, field)) return false;

  const current = readField(db, entity, targetId, field);
  const unit = unitMarkedBy(entity, field);
  // A decided place brings the status that goes with it.
  const flowStatus = entity === "issue" && field === TICKET_FLOW && typeof payload.status === "string" ? payload.status : null;
  // What the resolving write carried beside the value rides with the decision (`resolveConflict`),
  // and is written even where the value already stands.
  const companions: Record<string, unknown> = {
    ...(isEntries(payload.entries) ? { entries: payload.entries } : {}),
    ...(entity === "milestone" && (field === "members" || field === "refs") && milestoneFields.streams(payload.streamContext)
      ? { streamContext: payload.streamContext } : {}),
    ...(entity === "milestone" && (field === "members" || field === "refs") && milestoneFields.streams(payload.streams)
      ? { streams: payload.streams } : {}),
    ...(typeof payload.statusVersion === "number" ? { statusVersion: payload.statusVersion } : {}),
    ...(typeof payload.flowStateVersion === "number" ? { flowStateVersion: payload.flowStateVersion } : {}),
    ...(flowStatus !== null ? { status: flowStatus } : {}),
    ...(typeof payload.updatedAt === "string" ? { updatedAt: payload.updatedAt } : {}),
    ...(typeof payload.derivedStatus === "string" || payload.derivedStatus === null ? { derivedStatus: payload.derivedStatus } : {}),
    ...Object.fromEntries((unit ? [...unit.companions, ...unit.riders] : []).filter(({ key }) => key in payload).map(({ key }) => [key, payload[key]])),
  };
  if (unit === STATUS_UNIT) Object.assign(companions, retainedCheckout(db, targetId, { ...payload, status: value }));
  if (current.present && (!sameValue(current.value, value) || Object.keys(companions).length > 0)) {
    applyToDatabase(db, {
      entity,
      entityId: targetId,
      verb: resolutionVerb(entity, field),
      payload: { ...resolutionPayload(entity, field, value), ...companions },
      actor: op.actor === "" ? null : op.actor,
      deviceId: op.deviceId,
      at,
      opId: op.opId,
    });
  }

  if (existing !== null) close(db, op.entityId, at, resolvedBy, value, op.seq);
  /**
   * And any record this device opened about the same field, whose id the
   * deciding device could not have named — see {@link settleOpenFor}.
   */
  settleOpenFor(db, entity, targetId, field, at, resolvedBy, value, companions, op.seq);
  forgetClosedEntries(db);
  releaseWithheldEvents(db);
  return true;
}

function isEntries(value: unknown): value is Entries {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Exported for the surfaces, which all render the same summary line. */
export function conflictsSummary(db: DatabaseSync): { open: number; resolved: number } {
  const row = db
    .prepare(
      `SELECT SUM(CASE WHEN resolved_at IS NULL THEN 1 ELSE 0 END) AS open,
              SUM(CASE WHEN resolved_at IS NULL THEN 0 ELSE 1 END) AS resolved
         FROM sync_conflicts`,
    )
    .get() as { open: number | null; resolved: number | null };
  return { open: row.open ?? 0, resolved: row.resolved ?? 0 };
}

/** This device's id as its journal holds it. */
function localDevice(db: DatabaseSync): string | null {
  return journalFor(db).deviceIdentity();
}

function decidedSeq(db: DatabaseSync, id: string): number | null {
  const row = db.prepare("SELECT decided_seq FROM sync_conflicts WHERE id = ?").get(id) as { decided_seq: number | null } | undefined;
  return row?.decided_seq ?? null;
}

/**
 * The journal records a local write against the conflict the decision named.
 * That record gets its position on echo, even on older clients. Its field
 * writes survive acknowledgement and compaction, and name the riders it sent.
 */
function pendingLocalDecision(db: DatabaseSync, record: ConflictRecord): boolean {
  const writes = db.prepare(
    `SELECT c.field, w.field AS key FROM sync_conflicts c
       JOIN sync_field_writes w ON w.entity = 'conflict' AND w.entity_id = c.id
      WHERE c.entity = ? AND c.entity_id = ? AND c.resolved_at = ? AND c.resolved_by IS ?
        AND c.decided_seq IS NULL AND w.device_id = ? AND w.written_at = c.resolved_at`,
  ).all(record.entity, record.entityId, record.resolvedAt, record.resolvedBy, localDevice(db)) as Array<{ field: string; key: string }>;
  return writes.some(({ field, key }) => field === record.field ||
    decisionRiders(record.entity, field).some(rider => rider.key === key && rider.column === record.field));
}

/**
 * A status conflict decided, or a contested place in a flow (whose writes carry the status), settles the attempt-end conflicts those two writes made: each
 * write ended the worker attempt its own way (`review` at one instant on one device, `done` at
 * another on the other), and every device kept its own end. The end on the same side as the
 * chosen status wins (a status chosen from the local write takes the local end), decided like any record — its own `conflict` operation — so every device
 * settles it, a fresh one included, and `workSeconds` reads the same everywhere. An end conflict
 * no status decision explains is left for a human, as before.
 */
function settleAttemptEnds(db: DatabaseSync, status: ConflictRecord, side: "local" | "remote" | null, actor: string | null): void {
  // A custom value neither side wrote says nothing about which end stands.
  if (side === null) return;
  const issueId = status.entityId;
  const open = listConflicts(db).filter((record) => {
    if (record.entity !== "attempt" || record.field !== "end" || record.resolvedAt !== null) return false;
    const attempt = db.prepare("SELECT issue_id, role FROM attempts WHERE id = ?").get(record.entityId) as { issue_id: string; role: string | null } | undefined;
    if (attempt === undefined || attempt.issue_id !== issueId || (attempt.role ?? "worker") === "orchestrator") return false;
    /**
     * Only the dispute those two status writes made: each end was journaled by the same mutation
     * as its side's status write, so the end record's two writes are the status record's two
     * writes, instant for instant (operations are dated at their mutation). Another dispute on
     * the issue's attempts — an interruption against a close, a minute apart — is nobody's
     * decision yet, and stays open.
     */
    if (record.remoteAt !== status.remoteAt || record.remoteDeviceId !== status.remoteDeviceId) return false;
    if (record.localAt === status.localAt) return true;
    // The peer that stole and then finished holds the finish as its status write.
    // Follow the steal only when that very successor ended in the status mutation.
    const end = record.localValue as { endReason?: string; endedBy?: string } | null;
    return status.field === "status" && end?.endReason === "claim_stolen" && typeof end.endedBy === "string" &&
      !!db.prepare(`SELECT 1 FROM attempts WHERE issue_id = ? AND opened_by = 'steal'
        AND agent = ? AND started_at = ? AND ended_at = ? AND device_id = ? AND end_reason = 'done'`)
        .get(issueId, end.endedBy, record.localAt, status.localAt, status.localDeviceId);
  });
  // The side that wrote the chosen status also wrote the corresponding end.
  for (const record of open) decide(db, { id: record.id, choice: side, actor });
}

/**
 * The status that goes with one side of a contested place in a flow.
 *
 * Here, that is the status this device holds: while the record is open the other side's is kept
 * out of the row, with its moves (`contest`) and after them ({@link statusOfOpenPlace}). There, it
 * is the status the record holds for it. Either yields to a status set since by somebody who was
 * deciding rather than moving: here with the record open, or by a third device after both moves.
 *
 * Null when nothing says: a custom value that names none.
 */
function statusOfSide(db: DatabaseSync, conflict: ConflictRecord, choice: ResolutionChoice, value: unknown, here: string | null): string | null {
  const reached = ticketFlowFrom(value)?.flowStatus ?? null;
  if (choice === "custom") return reached;
  const row = db
    .prepare(
      `SELECT i.status, s.device_id AS device, s.op_id AS op, s.written_at AS at, f.device_id AS mover FROM issues i
         LEFT JOIN sync_field_writes s ON s.entity = 'issue' AND s.entity_id = i.id AND s.field = 'status'
         LEFT JOIN sync_field_writes f ON f.entity = 'issue' AND f.entity_id = i.id AND f.field = 'flowStateVersion'
        WHERE i.id = ?`,
    )
    .get(conflict.entityId) as { status: string; device: string | null; op: string | null; at: string | null; mover: string | null } | undefined;
  if (row === undefined) return reached;
  if (choice === "local") return row.device !== null && row.device === conflict.remoteDeviceId ? (reached ?? row.status) : row.status;

  const decided =
    row.device === here
      ? row.at !== null && row.at > conflict.detectedAt
      : row.device !== null && row.device !== row.mover && row.device !== conflict.remoteDeviceId;
  const position = (op: string | null): number => positionOf(db, op) ?? Number.NEGATIVE_INFINITY;
  return decided && position(row.op) > Math.max(position(conflict.localOpId), position(conflict.remoteOpId)) ? row.status : reached;
}

/**
 * The status a decision about a ticket's place writes. A voided ticket never belonged here, so no
 * place in a flow brings it back: it stays in the cancelled status it is in, or the workspace's
 * first one where this device was not told which.
 */
function whileVoided(db: DatabaseSync, issueId: string, status: string | null): string | null {
  const row = db
    .prepare(
      `SELECT s.id FROM issues i JOIN workspace_statuses s ON s.category = 'cancelled'
        WHERE i.id = ? AND i.voided_at IS NOT NULL ORDER BY s.id = ? DESC, s.id = i.status DESC, s.sort_order LIMIT 1`,
    )
    .get(issueId, status) as { id: string } | undefined;
  return row?.id ?? status;
}

/**
 * A status the other side of an open record sets after its move is part of the place it holds. It
 * goes into the record, which then says what that side has now, and not into this device's row.
 */
function statusOfOpenPlace(db: DatabaseSync, op: RemoteOperation): RemoteOperation {
  if (op.entity !== "issue" || op.verb !== "update" || typeof op.payload.status !== "string" || "flowStateVersion" in op.payload) return op;
  const records = db
    .prepare(
      `UPDATE sync_conflicts SET remote_value = json_set(remote_value, '$.flowStatus', ?)
        WHERE entity = 'issue' AND entity_id = ? AND field = ? AND remote_device_id = ? AND resolved_at IS NULL RETURNING id`,
    )
    .all(op.payload.status, op.entityId, TICKET_FLOW, op.deviceId) as Array<{ id: string }>;
  if (records.length === 0) return op;
  for (const { id } of records) keepWithheldStatus(db, id, withheldStatusOf(db, op));
  const payload = Object.fromEntries(Object.entries(op.payload).filter(([key]) => {
    const named = policy("issue", key);
    return named?.name !== "status" && named?.derivedFrom !== "status";
  }));
  return { ...op, payload };
}

/**
 * The last status the other side of a contested place wrote, as the operation that wrote it, less
 * everything but the status. Kept beside the record, device-local in `meta`
 * (`withheld_status:<id>`), because the record can go without a decision: the other device moves
 * on to the place this one holds, and there is nothing left to ask about the place. Its status
 * was still never written here, and the log's other readers have it.
 */
interface WithheldStatus {
  readonly op: RemoteOperation;
  /** The write that held the status here when this one was withheld. */
  readonly over: string | null;
}

const withheldStatusKey = (conflictId: string): string => `withheld_status:${conflictId}`;

const statusWriter = (db: DatabaseSync, issueId: string): string | null =>
  (db.prepare("SELECT op_id FROM sync_field_writes WHERE entity = 'issue' AND entity_id = ? AND field = 'status'").get(issueId) as { op_id: string | null } | undefined)
    ?.op_id ?? null;

function withheldStatusOf(db: DatabaseSync, op: RemoteOperation): WithheldStatus | null {
  if (typeof op.payload.status !== "string") return null;
  const payload: Record<string, unknown> = Object.fromEntries(Object.entries(op.payload).filter(([key]) => {
    const named = policy("issue", key);
    return named?.name === "status" || named?.derivedFrom === "status";
  }));
  const events = Array.isArray(op.payload.originEvents) ? op.payload.originEvents : [];
  payload.originEvents = events.filter((event) => STATUS_MOVING.has((event as { kind?: string } | null)?.kind ?? ""));
  return { op: { ...op, payload }, over: statusWriter(db, op.entityId) };
}

function keepWithheldStatus(db: DatabaseSync, id: string, withheld: WithheldStatus | null): void {
  if (withheld === null) return;
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(withheldStatusKey(id), JSON.stringify(withheld));
}

function takeWithheldStatus(db: DatabaseSync, id: string): WithheldStatus | null {
  const row = db.prepare("DELETE FROM meta WHERE key = ? RETURNING value").get(withheldStatusKey(id)) as { value: string } | undefined;
  return row === undefined ? null : (JSON.parse(row.value) as WithheldStatus);
}

/**
 * `op` brought the other side to the place this device holds. The status withheld on the way is
 * screened now as the write it was: applied, or a question about the status alone. Not when
 * `op` carries a later one, nor when somebody has set a status here since.
 */
function landWithheldStatus(db: DatabaseSync, op: RemoteOperation, withheld: WithheldStatus | null, localDeviceId: string | null): void {
  if (withheld === null || typeof op.payload.status === "string" || statusWriter(db, op.entityId) !== withheld.over) return;
  const screened = screenForConflicts(db, withheld.op, localDeviceId);
  if (screened !== null) applyToDatabase(db, screened);
  if (localDeviceId !== null) reemitEvents(db, withheld.op, { status: null, exists: true }, localDeviceId);
}
