/**
 * What a device holds, reconciled to the current epoch's fold: a restore rewinds the
 * repository, and every device that follows it rewinds with it.
 *
 * Contract: `design/sync.md`, "A restore rewinds".
 *
 * A restore puts the repository back to a backup, in a new epoch, and every device
 * re-bootstraps into it (`beginBootstrap`). The snapshot it reads says what the repository
 * holds. What it does not say is everything pushed to the old epoch after the backup — and a
 * device that held such a row kept it, while a device joining afterwards never had it: two
 * devices on one timeline, disagreeing for good. So, with the new epoch's snapshot in hand
 * and BEFORE it is applied ({@link reconcileBeforeRead}):
 *
 *   - a row this device holds that the epoch does not, and that was pushed — this device's
 *     own, acknowledged, or one it applied from the log — is removed, with what hangs off it.
 *     Removed first, so no value it holds — a number, a slug, a retry key — is in the way of
 *     the epoch's own. An issue removed leaves its number a former holder that a write by that
 *     number is refused over (`identifier-moves.ts`). A built-in the epoch says nothing about
 *     is put back as every device's migrations install it;
 *   - what is kept: work this device never sent (its outbox's unacknowledged operations), and
 *     what the epoch's own entities name but do not hold — an edit of an issue whose create
 *     the epoch lacks, a comment on an issue it lacks, made by a device that did not rewind —
 *     with whatever each names that the epoch lacks. Sent into the epoch after the read
 *     ({@link reconcileAfterRead}): the queued operations as they are, and a `create` of each
 *     kept entity the queue has none for, as a heal sends one (`seed.ts`). Built-ins are never
 *     sent: every device installs them.
 *
 * After the read, an issue left on a stand-in whose number the rewind freed takes it back,
 * and the vocabulary is in the order a device hydrating the epoch holds it. Every device, and
 * a fresh one, then holds the same. The same reconcile runs on a device whose epoch moved
 * under a build that did not reconcile: it notices after the upgrade, by the epoch it last
 * reconciled against (`sync_reconciled_epoch`).
 */
import { typedEdges } from "./coordination-fields.js";
import { holdsCollection, milestoneOwners, milestoneTables, relationOwners } from "./coordination.js";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { stmt } from "../db.js";
import { writeEventRow } from "../event-row.js";
import type { Journal, SyncEntity } from "../journal.js";
import { moveIdentifier, recordRemovedHolder } from "../identifier-moves.js";
import { FLOW_ENTITIES, deleteFlowRow, flowRows, isFlowEntity, readFlowRow, versionEntityId } from "../flow-records.js";
import { WORKSPACE_SETTING_META_PREFIX } from "../settings-registry.js";
import { BUILTIN_KIND_SEED, BUILTIN_STATUS_SEED, nowIso } from "../types.js";
import { ISSUE_FIELDS, MARKED_UNITS, applyToDatabase, settingsMoved, snapshotToInput } from "./apply.js";
import { forgetRemovedIssueLease } from "./lease-store.js";
import { localInventory } from "./seed.js";
import { recordReconciledEpoch, withheldEntities } from "./sync-state.js";
import type { SnapshotEntity } from "./wire.js";
import { criterionMarkField, criterionMarkPosition } from "../milestone-goal.js";
import { planLinkField, planLinkIssue } from "../plan-links.js";
import { planRowField, planRowId } from "../plan-rows.js";
import { planBlockerField, planBlockerId } from "../plan-blockers.js";
import { endOf, readAttempt, writeEnd, type AttemptEnd } from "../telemetry/attempt-records.js";
import { ATTEMPT_END_FIELDS } from "./attempt-ends.js";

const QUEUE_PLAN_ID = "@plan";
const ORDER_ID = "@order";

export interface ReconcileReport {
  /** Rows the epoch does not hold, removed here. */
  readonly removed: number;
  /** Built-in statuses and kinds put back as installed. */
  readonly restoredBuiltins: number;
  /** Entities kept and sent into the epoch as a `create`. */
  readonly republished: number;
  /** Issues given back a number the rewind freed. */
  readonly givenBack: number;
}

type Key = `${string} ${string}`;
const keyOf = (entity: string, id: string): Key => `${entity} ${id}`;

const BUILTINS: ReadonlyArray<readonly [SyncEntity, string]> = [
  ...BUILTIN_STATUS_SEED.map((status) => ["status", status.id as string] as const),
  ...BUILTIN_KIND_SEED.map((kind) => ["kind", kind.id as string] as const),
];
const BUILTIN_KEYS = new Set(BUILTINS.map(([entity, id]) => keyOf(entity, id)));

/** Every issue's blocker set, by the blocked issue: what a rewind is compared against. */
export function blockerSets(db: DatabaseSync): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const edge of db.prepare("SELECT blocked_id, blocker_id FROM relations WHERE type = 'blocks' ORDER BY blocked_id, blocker_id").all() as Array<{
    blocked_id: string;
    blocker_id: string;
  }>) {
    const set = out.get(edge.blocked_id) ?? [];
    set.push(edge.blocker_id);
    out.set(edge.blocked_id, set);
  }
  return out;
}

/**
 * A rewind is an edge-writing path: it removes edges the epoch does not hold and the snapshot
 * puts back the ones it does, and neither says so in any event. Each issue whose blocker set
 * changed gets a `blockers_changed` with the set it holds now, dated at the instant the restore
 * committed (`restoredAt`, from the service) — the same on every device that rewinds into the
 * epoch, whenever it does — under a key derived from the epoch and the issue, so a second read
 * of the same epoch writes nothing twice. Without it, the edge history went on naming blockers
 * nobody held any more, and the elapsed partition counted `blocked` time for them.
 *
 * A service before this build sends no instant: the rewind is dated by this device's clock.
 */
export function narrateRewoundSets(db: DatabaseSync, before: ReadonlyMap<string, readonly string[]>, epoch: number, restoredAt: string | null): void {
  const after = blockerSets(db);
  const at = restoredAt ?? nowIso();
  for (const issueId of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(issueId) ?? [];
    const now = after.get(issueId) ?? [];
    if (was.length === now.length && was.every((id, index) => id === now[index])) continue;
    const row = db.prepare("SELECT identifier FROM issues WHERE id = ?").get(issueId) as { identifier: string } | undefined;
    if (!row) continue;
    const set = db
      .prepare(
        `SELECT i.id AS id, i.identifier AS identifier FROM relations r JOIN issues i ON i.id = r.blocker_id
          WHERE r.blocked_id = ? AND r.type = 'blocks' ORDER BY r.created_at, i.identifier`,
      )
      .all(issueId) as Array<{ id: string; identifier: string }>;
    const key = createHash("sha256").update(`rewind\n${epoch}\n${issueId}`, "utf8").digest("hex").slice(0, 32);
    writeEventRow(db, {
      kind: "blockers_changed",
      issueId,
      actor: null,
      payload: { identifier: row.identifier, blockedBy: set.map((edge) => edge.identifier), blockedByIds: set.map((edge) => edge.id), rewoundToEpoch: epoch },
      dedupKey: `blockers_rewound:${key}`,
      createdAt: at,
      originDevice: null,
    });
  }
}

/** What the read before it decided, for the half after it. */
export interface ReconcilePlan {
  readonly kept: ReadonlySet<Key>;
  readonly initialBlockers: ReadonlySet<string>;
  readonly removed: number;
  readonly restoredBuiltins: number;
  readonly entities: readonly SnapshotEntity[];
  /** Attempts whose end this device keeps, and sends again, over the epoch's. */
  readonly resendEnds: readonly string[];
}

/**
 * Before the epoch's snapshot is applied: remove what the epoch does not hold and nothing
 * keeps, and put back the built-ins it says nothing about. Inside the read's transaction.
 */
export function reconcileBeforeRead(db: DatabaseSync, entities: readonly SnapshotEntity[]): ReconcilePlan {
  const inEpoch = new Set<Key>(entities.map((entity) => keyOf(entity.entity, entity.entityId)));
  const placed = (entity: string, id: string): boolean => inEpoch.has(keyOf(entity, id));
  const versioned = db.prepare("SELECT 1 AS hit FROM sync_entity_versions WHERE entity = ? AND entity_id = ?");
  const journaled = db.prepare("SELECT 1 AS hit FROM sync_outbox WHERE entity = ? AND entity_id = ? LIMIT 1");
  // Known to synchronization: written here and journaled, or applied from a log.
  const known = (entity: string, id: string): boolean => versioned.get(entity, id) !== undefined || journaled.get(entity, id) !== undefined;

  const kept = new Set<Key>();
  const keep = (entity: string, id: string): void => {
    const key = keyOf(entity, id);
    if (kept.has(key) || BUILTIN_KEYS.has(key) || !holds(db, entity, id)) return;
    // Held by the epoch already — unless the epoch holds it only in part (below).
    if (placed(entity, id) && !needed.has(key)) return;
    kept.add(key);
    for (const [named, namedId] of referents(db, entity, id)) keep(named, namedId);
  };
  // What the epoch's own entities name and do not hold: an edit with no create, and what a
  // comment, a child, a blocker set, a milestone or the plan names that is not there.
  const needed = foldNeeds(entities);
  for (const key of needed) {
    const space = key.indexOf(" ");
    keep(key.slice(0, space), key.slice(space + 1));
  }
  // Work this device never sent — and everything each operation names, create or edit alike.
  // An unsent edit of an entity the epoch holds names what it names all the same: a status,
  // kind or project on an issue, a blocker, a queued issue, a milestone member made after the
  // backup. Kept only through the entity, those were removed while the edit was still sent.
  const unsent = db
    .prepare("SELECT entity, entity_id AS id, payload FROM sync_outbox WHERE acknowledged_seq IS NULL ORDER BY client_seq")
    .all() as Array<{ entity: string; id: string; payload: string }>;
  for (const op of unsent) {
    if (op.entity === "documentRevision") keep("issue", op.id.slice(0, op.id.indexOf("/")));
    else keep(op.entity, op.id);
    for (const [named, namedId] of operationReferents(op.entity, op.id, parsedPayload(op.payload))) keep(named, namedId);
  }

  // Never pushable, and so never on any timeline: this device's own (`recordWithheld`).
  const withheld = withheldEntities(db);
  let removed = 0;
  for (const [entity, id] of heldEntities(db)) {
    const key = keyOf(entity, id);
    if (BUILTIN_KEYS.has(key) || kept.has(key) || placed(entity, id) || withheld.has(key) || !known(entity, id)) continue;
    removed += remove(db, entity, id);
    // A record about it has nothing left to decide: closed, and kept, as every record is.
    db.prepare("UPDATE sync_conflicts SET resolved_at = ?, resolved_by = 'staple', resolution = ? WHERE entity = ? AND entity_id = ? AND resolved_at IS NULL").run(
      nowIso(),
      JSON.stringify("rewound by a restore"),
      entity,
      id,
    );
  }

  // Unlike an incremental operation, the restored fold describes the entire epoch.
  // Remove later additions to an existing entity, except fields this device still owes.
  const pendingFields = new Set(unsent.flatMap((op) =>
    Object.keys(parsedPayload(op.payload)).map((field) => JSON.stringify([op.entity, op.id, field])),
  ));
  const clearSource = db.prepare("UPDATE issues SET source = NULL WHERE id = ? AND source IS NOT NULL");
  /**
   * A retraction made after the backup goes with it. Its fields are null until one is made, so
   * the epoch's row does not name them, and applying that row would leave this device alone
   * holding the void. The mark and what describes it go or stay together: with any of it still
   * to be sent, all of it is this device's (`MARKED_UNITS`).
   */
  const clearColumns = (table: string, columns: readonly string[]) =>
    db.prepare(`UPDATE ${table} SET ${columns.map((column) => `${column} = NULL`).join(", ")} WHERE id = ?`);
  const clearUnits = Object.entries({ issue: "issues", comment: "comments" }).map(([entity, table]) => {
    const unit = MARKED_UNITS[entity]!;
    const own = [unit.mark, ...unit.companions];
    return { entity, keys: own.map(({ key }) => key), clear: clearColumns(table, own.map(({ column }) => column)) };
  });
  const clearScaffold = (["scaffoldGeneration", "scaffoldPromoted"] as const).map((key) => [key, clearColumns("issues", [ISSUE_FIELDS[key]!.column])] as const);
  // Whole, whatever the epoch says of it: the epoch's own state is read next, and its version may be lower.
  const clearFlow = db.prepare(`UPDATE issues SET flow_id = NULL, flow_version_id = NULL, flow_stage = NULL, flow_round = NULL,
    flow_cap_extra = NULL, flow_state_version = NULL, flow_status = NULL WHERE id = ? AND flow_state_version IS NOT NULL`);
  const clearTyped = db.prepare("DELETE FROM relations WHERE blocked_id = ? AND type IN ('contract', 'may-affect')");
  const clearForeign = db.prepare("DELETE FROM foreign_relations WHERE local_issue_id = ?");
  const clearMilestone = Object.entries(milestoneTables).map(([field, table]) =>
    [field, db.prepare(`DELETE FROM ${table} WHERE milestone_id = ?`)] as const,
  );
  const initialBlockers = new Set<string>();
  // A pending list can keep an entity absent from the backup. It keeps only
  // the fields the device wrote, not unrelated values from the discarded epoch.
  const absent = unsent.filter((op) => !placed(op.entity, op.id) && (op.entity === "relation" || op.entity === "milestone"))
    .map((op) => ({ entity: op.entity, entityId: op.id, state: {} }));
  for (const { entity, entityId, state } of [...entities, ...absent]) {
    const missing = (field: string) => !(field in state) && !pendingFields.has(JSON.stringify([entity, entityId, field]));
    if (entity === "issue" && missing("source")) clearSource.run(entityId);
    for (const unit of clearUnits) if (entity === unit.entity && unit.keys.every(missing)) unit.clear.run(entityId);
    if (entity === "issue") for (const [field, clear] of clearScaffold) if (missing(field)) clear.run(entityId);
    if (entity === "issue" && !pendingFields.has(JSON.stringify([entity, entityId, "flowStateVersion"]))) clearFlow.run(entityId);
    if (entity === "relation" && missing("blockedBy")) initialBlockers.add(entityId);
    if (entity === "relation" && missing("typed")) {
      clearTyped.run(entityId);
      clearForeign.run(entityId);
    }
    if (entity === "milestone") {
      for (const [field, clear] of clearMilestone) if (missing(field)) clear.run(entityId);
      // Dates or coordination alone imply no membership on a fresh device.
      // An open editor should notice a removal, as it does in applyMilestone.
      if (missing("members") && db.prepare("DELETE FROM milestone_members WHERE milestone_id = ?").run(entityId).changes) {
        db.prepare("UPDATE milestone_meta SET members_revision = members_revision + 1 WHERE issue_id = ?").run(entityId);
      }
    }
  }

  /**
   * A criterion mark the epoch's milestone does not carry was made after the backup: the log
   * no longer holds it, and a fresh device reading the epoch holds none. Applying the epoch
   * names only the marks it has (`applyMilestone`), so the others go here, unless this device
   * still has to send one.
   */
  const unsentMarks = new Set(
    unsent
      .filter((op) => op.entity === "milestone")
      .flatMap((op) => Object.keys(parsedPayload(op.payload)).filter((key) => criterionMarkPosition(key) !== null).map((key) => `${op.id} ${key}`)),
  );
  for (const entity of entities) {
    if (entity.entity !== "milestone") continue;
    for (const { position } of db.prepare("SELECT position FROM milestone_criterion_marks WHERE milestone_id = ?").all(entity.entityId) as Array<{ position: number }>) {
      const field = criterionMarkField(position);
      if (field in entity.state || unsentMarks.has(`${entity.entityId} ${field}`)) continue;
      db.prepare("DELETE FROM milestone_criterion_marks WHERE milestone_id = ? AND position = ?").run(entity.entityId, position);
    }
  }

  /** An idea's links follow the same rule, one field each (`plan-links.ts`). */
  const unsentLinks = new Set(
    unsent
      .filter((op) => op.entity === "milestone")
      .flatMap((op) => Object.keys(parsedPayload(op.payload)).filter((key) => planLinkIssue(key) !== null).map((key) => `${op.id} ${key}`)),
  );
  for (const entity of entities) {
    if (entity.entity !== "milestone") continue;
    for (const { issue_id } of db.prepare("SELECT issue_id FROM plan_links WHERE idea_id = ?").all(entity.entityId) as Array<{ issue_id: string }>) {
      const field = planLinkField(issue_id);
      if (field in entity.state || unsentLinks.has(`${entity.entityId} ${field}`)) continue;
      db.prepare("DELETE FROM plan_links WHERE idea_id = ? AND issue_id = ?").run(entity.entityId, issue_id);
    }
  }

  /** An idea's breakdown rows too, one field each (`plan-rows.ts`). */
  const unsentRows = new Set(
    unsent
      .filter((op) => op.entity === "milestone")
      .flatMap((op) => Object.keys(parsedPayload(op.payload)).filter((key) => planRowId(key) !== null).map((key) => `${op.id} ${key}`)),
  );
  for (const entity of entities) {
    if (entity.entity !== "milestone") continue;
    for (const { row_id } of db.prepare("SELECT row_id FROM plan_rows WHERE idea_id = ?").all(entity.entityId) as Array<{ row_id: string }>) {
      const field = planRowField(row_id);
      if (field in entity.state || unsentRows.has(`${entity.entityId} ${field}`)) continue;
      db.prepare("DELETE FROM plan_rows WHERE idea_id = ? AND row_id = ?").run(entity.entityId, row_id);
    }
  }

  /** And the records an idea waits on, one field each (`plan-blockers.ts`). */
  const unsentBlockers = new Set(
    unsent
      .filter((op) => op.entity === "milestone")
      .flatMap((op) => Object.keys(parsedPayload(op.payload)).filter((key) => planBlockerId(key) !== null).map((key) => `${op.id} ${key}`)),
  );
  for (const entity of entities) {
    if (entity.entity !== "milestone") continue;
    for (const { blocker_id } of db.prepare("SELECT blocker_id FROM plan_blockers WHERE idea_id = ?").all(entity.entityId) as Array<{ blocker_id: string }>) {
      const field = planBlockerField(blocker_id);
      if (field in entity.state || unsentBlockers.has(`${entity.entityId} ${field}`)) continue;
      db.prepare("DELETE FROM plan_blockers WHERE idea_id = ? AND blocker_id = ?").run(entity.entityId, blocker_id);
    }
  }

  /**
   * An attempt the epoch holds takes the epoch's end, unless this device still has to send
   * one of its own. The apply rule every reader shares keeps an end over a state that is not
   * one (`attempt-ends.ts`), so a stale pause cannot reopen an attempt a steal ended; read
   * over an end the log no longer holds, that rule kept the attempt ended here while a fresh
   * device read it open. The end fields are one unit, so all seven are taken from the epoch.
   */
  /**
   * An end travels as an `attempt` operation and the `attemptTransition` that tells it, and a
   * bounded push can land one without the other: either still to be sent keeps the end. When
   * only the transition is left to send, the `attempt` operation the log acknowledged is the
   * one the restore rewound, so the end is sent again after the read (`reconcileAfterRead`):
   * otherwise every other device would read the transition over an attempt still open.
   */
  const unsentEnds = new Set(unsent.filter((op) => op.entity === "attempt").map((op) => op.id));
  const unsentTransitions = new Set(
    unsent.flatMap((op) => {
      const attemptId = op.entity === "attemptTransition" ? parsedPayload(op.payload).attemptId : undefined;
      return typeof attemptId === "string" ? [attemptId] : [];
    }),
  );
  const resendEnds: string[] = [];
  for (const entity of entities) {
    if (entity.entity !== "attempt" || unsentEnds.has(entity.entityId)) continue;
    const held = readAttempt(db, entity.entityId);
    if (held === null) continue;
    const epochEnd = epochAttemptEnd(entity.state);
    if (epochEnd === null) continue;
    const heldEnd = endOf(held);
    if (ATTEMPT_END_FIELDS.every((field) => heldEnd[field] === epochEnd[field])) continue;
    if (unsentTransitions.has(entity.entityId)) resendEnds.push(entity.entityId);
    else writeEnd(db, held.id, epochEnd);
  }

  /**
   * A blocker set the epoch does not hold is not in the log any more: its version goes, so an
   * issue's own create decides its blockers again, as on a fresh device (`applyIssue`,
   * `apply.ts`). Except one this device still has to send, which the log holds as soon as it is
   * sent: forgotten, the epoch's own create of the issue replaced it here before it went.
   */
  const unsentSets = new Set(unsent.filter((op) => op.entity === "relation").map((op) => op.id));
  for (const { id } of db.prepare("SELECT entity_id AS id FROM sync_entity_versions WHERE entity = 'relation'").all() as Array<{ id: string }>) {
    if (placed("relation", id) || unsentSets.has(id)) continue;
    db.prepare("DELETE FROM sync_entity_versions WHERE entity = 'relation' AND entity_id = ?").run(id);
  }

  let restoredBuiltins = 0;
  for (const [entity, id] of BUILTINS) {
    if (placed(entity, id)) continue;
    if (reinstall(db, entity, id)) restoredBuiltins += 1;
  }
  return { kept, removed, restoredBuiltins, entities, resendEnds, initialBlockers };
}

/**
 * The seven end fields an epoch's folded attempt holds, under either spelling (a fold may hold
 * an older payload's column name). Null when it names no state: nothing to rewind to.
 */
function epochAttemptEnd(state: Readonly<Record<string, unknown>>): AttemptEnd | null {
  const read = (name: string): string | null => {
    const value = name in state ? state[name] : state[name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)];
    return typeof value === "string" ? value : null;
  };
  const current = read("state");
  if (current === null) return null;
  return {
    state: current,
    outcome: read("outcome"),
    endReason: read("endReason"),
    endDetection: read("endDetection"),
    endedBy: read("endedBy"),
    endedAt: read("endedAt"),
    endedAtSource: read("endedAtSource"),
  };
}

/**
 * A typed-only relation never replaced the hard blockers. After rehydrating,
 * rebuild them as a fresh device would: the issue's own create plus child and
 * finding edges. A pending explicit blocker set always wins.
 */
function restoreInitialBlockers(db: DatabaseSync, plan: ReconcilePlan): void {
  if (!plan.initialBlockers.size) return;
  const issues = plan.entities.filter((e) => e.entity === "issue" && e.deletedAt === null);
  const insert = db.prepare(`INSERT OR IGNORE INTO relations (blocker_id, blocked_id, type, created_by, created_at)
    SELECT id, ?, 'blocks', created_by, created_at FROM issues WHERE id = ? AND EXISTS (SELECT 1 FROM issues WHERE id = ?)`);
  const children = db.prepare("SELECT id FROM issues WHERE parent_id = ? AND block_parent_until_done = 1");
  for (const issue of issues) {
    const id = issue.entityId;
    if (!plan.initialBlockers.has(id) || !holds(db, "issue", id)) continue;
    const input = snapshotToInput(issue, nowIso());
    const { blockedBy = [], edges } = input.payload;
    // A missing referent belongs to the normal hydration retry path. Do not
    // turn it into a fatal error after the snapshot has already been read.
    if (!Array.isArray(blockedBy) || blockedBy.some((target) => typeof target === "string" && !holds(db, "issue", target))) continue;
    applyToDatabase(db, { ...input, entity: "relation", verb: "update", payload: { blockedBy, edges } });
    for (const child of children.all(id) as Array<{ id: string }>) insert.run(id, child.id, id);
  }
  for (const issue of issues) {
    const scope = issue.state.foundInBlocks ?? issue.state.found_in_blocks;
    if (typeof scope === "string" && plan.initialBlockers.has(scope)) insert.run(scope, issue.entityId, scope);
  }
}

/**
 * After the snapshot is applied: numbers the rewind freed go back to the issues waiting on
 * them, the vocabulary takes a fresh device's order, and what was kept is sent into the
 * epoch. Inside the read's transaction, outside the applier's suppressed scope: what it
 * sends is journaled like any mutation made here.
 */
export function reconcileAfterRead(db: DatabaseSync, journal: Journal, plan: ReconcilePlan, epoch: number): ReconcileReport {
  restoreInitialBlockers(db, plan);
  const givenBack = giveBackFreedNumbers(db);
  settleListRecords(db);
  settleFlowRecords(db);
  for (const entity of ["status", "kind"] as const) freshOrder(db, entity, plan.entities, plan.kept);
  settingsMoved(db, true);

  const unsentCreates = new Set(
    (db.prepare("SELECT entity, entity_id AS id FROM sync_outbox WHERE acknowledged_seq IS NULL AND verb = 'create'").all() as Array<{ entity: string; id: string }>).map(
      (op) => keyOf(op.entity, op.id),
    ),
  );
  const republish = localInventory(db, nowIso()).filter((local) => {
    const key = keyOf(local.entity, local.entityId);
    return plan.kept.has(key) && !unsentCreates.has(key) && !BUILTIN_KEYS.has(key);
  });
  if (republish.length > 0) {
    journal.run(() => {
      for (const local of republish) {
        journal.record({ entity: local.entity, entityId: local.entityId, verb: "create", payload: local.payload, actor: local.actor });
      }
    });
  }
  const resend = plan.resendEnds.map((id) => readAttempt(db, id)).filter((held) => held !== null);
  if (resend.length > 0) {
    journal.run(() => {
      for (const held of resend) {
        journal.record({ entity: "attempt", entityId: held.id, verb: "update", payload: { ...endOf(held) }, actor: held.endedBy });
      }
    });
  }
  sendReferentsFirst(db, journal);
  recordReconciledEpoch(db, epoch);
  return { removed: plan.removed, restoredBuiltins: plan.restoredBuiltins, republished: republish.length, givenBack };
}

/**
 * The pending operations, put in an order every receiver can apply as it goes: each after the
 * `create` of whatever it names, when that create is pending too.
 *
 * A kept entity's `create` is journaled here, after the queued work that kept it — an
 * unsent comment on an issue pushed after the backup is queued before the issue's create
 * sent again. Sent in allocation order, the comment reached the log first, and every device
 * reading the tail met a comment on an issue it did not have: set aside until the issue
 * arrived on this build (`quarantine.ts`), and a sync that fails over it for good on a build
 * before it. Otherwise the allocation order stands. A cycle — two creates naming each other —
 * keeps it too, for what it cannot order.
 */
function heapPush(heap: number[], value: number): void {
  let i = heap.length;
  heap.push(value);
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (heap[parent]! <= value) break;
    heap[i] = heap[parent]!;
    i = parent;
  }
  heap[i] = value;
}

function heapPop(heap: number[]): number {
  const top = heap[0]!;
  const last = heap.pop()!;
  const n = heap.length;
  if (n > 0) {
    let i = 0;
    for (;;) {
      const left = (i << 1) + 1;
      if (left >= n) break;
      const right = left + 1;
      const smallest = right < n && heap[right]! < heap[left]! ? right : left;
      if (last <= heap[smallest]!) break;
      heap[i] = heap[smallest]!;
      i = smallest;
    }
    heap[i] = last;
  }
  return top;
}

/**
 * Deterministic topological order with earliest-index tie-breaking (and earliest-index
 * cycle breaking), using Kahn's algorithm with a min-heap in O(N log N + E).
 *
 * Produces the exact same permutation as scanning `0..N-1` for the first unplaced index
 * whose dependencies in `after[index]` are all placed (or the first unplaced index when
 * only cycles remain).
 */
export function orderReferentsFirst(after: readonly (readonly number[])[]): number[] {
  const n = after.length;
  const inDegree = new Int32Array(n);
  const dependents: number[][] = Array.from({ length: n }, () => []);
  for (let index = 0; index < n; index += 1) {
    const deps = after[index]!;
    if (deps.length === 0) continue;
    if (deps.length === 1) {
      const at = deps[0]!;
      if (at !== index) {
        inDegree[index] = 1;
        dependents[at]!.push(index);
      }
      continue;
    }
    const seen = new Set<number>();
    for (const at of deps) {
      if (at === index || seen.has(at)) continue;
      seen.add(at);
      dependents[at]!.push(index);
    }
    inDegree[index] = seen.size;
  }

  const ready: number[] = [];
  for (let index = 0; index < n; index += 1) {
    if (inDegree[index] === 0) ready.push(index);
  }

  const placed = new Uint8Array(n);
  const order: number[] = [];
  let firstUnplaced = 0;
  while (order.length < n) {
    let next = -1;
    while (ready.length > 0) {
      const candidate = heapPop(ready);
      if (!placed[candidate]) {
        next = candidate;
        break;
      }
    }
    if (next === -1) {
      while (firstUnplaced < n && placed[firstUnplaced]) firstUnplaced += 1;
      next = firstUnplaced;
    }
    placed[next] = 1;
    order.push(next);
    const unlocked = dependents[next]!;
    for (let i = 0; i < unlocked.length; i += 1) {
      const dep = unlocked[i]!;
      if (placed[dep]) continue;
      const remaining = (inDegree[dep]! -= 1);
      if (remaining === 0) heapPush(ready, dep);
    }
  }
  return order;
}

function sendReferentsFirst(db: DatabaseSync, journal: Journal): void {
  const pending = stmt(
    db,
    "SELECT op_id AS opId, entity, entity_id AS entityId, verb, payload FROM sync_outbox WHERE acknowledged_seq IS NULL ORDER BY client_seq",
  ).all() as Array<{ opId: string; entity: string; entityId: string; verb: string; payload: string }>;
  const creates = new Map<Key, number>();
  pending.forEach((op, index) => {
    const key = keyOf(op.entity, op.entityId);
    if (op.verb === "create" && !creates.has(key)) creates.set(key, index);
  });
  // For each operation, the pending creates it has to follow.
  const after = pending.map((op, index) => {
    const payload = parsedPayload(op.payload);
    const own = op.verb === "create" ? [] : [[op.entity, op.entityId] as const];
    return [...own, ...operationReferents(op.entity, op.entityId, payload)]
      .map(([entity, id]) => creates.get(keyOf(entity, id)))
      .filter((at): at is number => at !== undefined && at !== index);
  });
  if (after.every((deps, index) => deps.every((at) => at < index))) return;

  const order = orderReferentsFirst(after);
  journal.reorderPending(order.map((index) => pending[index]!.opId));
}

/** A queued operation's payload; one this build cannot read names nothing. */
function parsedPayload(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The flow and the version a ticket or a stage entry is pinned to. */
function pinnedVersion(flowId: unknown, versionId: unknown): Array<readonly [string, string]> {
  if (typeof flowId !== "string") return [];
  return [["flow", flowId], ...(typeof versionId === "string" ? [["flowVersion", versionEntityId(flowId, versionId)] as const] : [])];
}

/**
 * What a flow entity names. Only its ticket has to be there for it to apply, but a rewind keeps
 * the rest beside it too: sent alone, it would name a version no device in the epoch holds.
 */
function flowReferents(entity: string, entityId: string, fields: Record<string, unknown>): Array<readonly [string, string]> {
  if (entity === "flow") {
    const { baseVersionId } = (fields.draft ?? {}) as { baseVersionId?: unknown };
    const { kind, id } = (fields.scope ?? {}) as { kind?: unknown; id?: unknown };
    const versions = [fields.headVersionId, baseVersionId].flatMap((version) => pinnedVersion(entityId, version).slice(1));
    return kind === "issue" && typeof id === "string" ? [["issue", id], ...versions] : versions;
  }
  const out = pinnedVersion(fields.flowId, entity === "flowProposal" ? fields.baseVersionId : entity === "flowVersion" ? null : fields.versionId);
  if (typeof fields.issueId === "string") out.unshift(["issue", fields.issueId]);
  return out;
}

/** What an operation names that a receiver must already hold to apply it (`apply.ts`). */
function operationReferents(entity: string, entityId: string, payload: Record<string, unknown>): Array<readonly [string, string]> {
  const out: Array<readonly [string, string]> = [];
  const issue = (id: unknown): void => {
    if (typeof id === "string" && id !== "") out.push(["issue", id]);
  };
  const issues = (ids: unknown): void => {
    if (Array.isArray(ids)) for (const id of ids) issue(id);
  };
  switch (entity) {
    case "issue":
      issue(payload.parentId);
      if (typeof payload.projectId === "string") out.push(["project", payload.projectId]);
      if (typeof payload.status === "string") out.push(["status", payload.status]);
      if (typeof payload.kind === "string") out.push(["kind", payload.kind]);
      out.push(...pinnedVersion(payload.flowId, payload.flowVersionId));
      break;
    case "comment":
    case "documentRevision":
      issue(payload.issueId);
      break;
    case "document":
      issue(entityId.slice(0, entityId.indexOf("/")));
      break;
    case "relation":
      issue(entityId);
      issues(payload.blockedBy);
      for (const edge of typedEdges(entityId, payload.typed) ?? []) if (!edge.repositoryId) issue(edge.issueId);
      break;
    case "milestone":
      issue(entityId);
      issues(payload.members);
      break;
    case "queue":
      issues(payload.order);
      break;
    case "lease":
      issue(entityId);
      break;
    case "attempt":
      issue(payload.issueId);
      break;
    case "attemptTransition":
      if (typeof payload.attemptId === "string") out.push(["attempt", payload.attemptId]);
      break;
    case "externalStack":
      issue(entityId);
      if (Array.isArray(payload.entries)) for (const e of payload.entries as Array<{ resourceId: string; parentResourceId: string | null }>) {
        out.push(["externalResource", e.resourceId]);
        if (e.parentResourceId) out.push(["externalResource", e.parentResourceId]);
      }
      break;
    case "externalLink":
      issue(payload.issueId);
      if (typeof payload.resourceId === "string") out.push(["externalResource", payload.resourceId]);
      break;
    case "attachment":
      issue(payload.issueId);
      break;
    case "verdict":
      issue(payload.consumerIssueId);
      break;
    default:
      if (isFlowEntity(entity)) out.push(...flowReferents(entity, entityId, payload));
      break;
  }
  return out;
}

/**
 * Keys of what the epoch's entities name and do not hold whole: an issue, comment or project
 * the log holds edits of and no create, and what a live entity names that the epoch lacks.
 */
function foldNeeds(entities: readonly SnapshotEntity[]): Set<Key> {
  const whole = new Set<Key>();
  const live = entities.filter((entity) => entity.deletedAt === null && entity.verb !== "delete");
  for (const entity of live) {
    const needsCreate = entity.entity === "issue" || entity.entity === "comment" || entity.entity === "project";
    if (!(needsCreate && entity.createdSeq === null)) whole.add(keyOf(entity.entity, entity.entityId));
  }
  const needed = new Set<Key>();
  const need = (entity: string, id: unknown): void => {
    if (typeof id !== "string" || id === "") return;
    const key = keyOf(entity, id);
    if (!whole.has(key) && !BUILTIN_KEYS.has(key)) needed.add(key);
  };
  const field = (state: Record<string, unknown>, camel: string, snake: string): unknown => state[camel] ?? state[snake];
  for (const entity of live) {
    const state = entity.state;
    switch (entity.entity) {
      case "issue":
        if (entity.createdSeq === null) need("issue", entity.entityId);
        need("issue", field(state, "parentId", "parent_id"));
        need("project", field(state, "projectId", "project_id"));
        need("status", state.status);
        need("kind", state.kind);
        for (const [entity, id] of pinnedVersion(field(state, "flowId", "flow_id"), field(state, "flowVersionId", "flow_version_id"))) need(entity, id);
        break;
      case "comment":
        if (entity.createdSeq === null) need("comment", entity.entityId);
        need("issue", field(state, "issueId", "issue_id"));
        break;
      case "project":
        if (entity.createdSeq === null) need("project", entity.entityId);
        break;
      case "documentRevision":
        need("issue", state.issueId);
        break;
      case "relation":
        need("issue", entity.entityId);
        for (const edge of typedEdges(entity.entityId, state.typed) ?? []) if (!edge.repositoryId) need("issue", edge.issueId);
        if (Array.isArray(state.blockedBy)) for (const id of state.blockedBy) need("issue", id);
        break;
      case "milestone":
        need("issue", entity.entityId);
        if (Array.isArray(state.members)) for (const id of state.members) need("issue", id);
        break;
      case "queue":
        if (Array.isArray(state.order)) for (const id of state.order) need("issue", id);
        break;
      case "attemptTransition":
        need("attempt", state.attemptId);
        break;
      case "externalStack":
        need("issue",entity.entityId);
        if (Array.isArray(state.entries)) for (const e of state.entries as Array<{ resourceId: string; parentResourceId: string | null }>) {
          need("externalResource", e.resourceId); need("externalResource", e.parentResourceId);
        }
        break;
      case "externalLink":
        need("issue", state.issueId);
        need("externalResource", state.resourceId);
        break;
      case "attachment":
        need("issue", field(state, "issueId", "issue_id"));
        break;
      case "verdict":
        need("issue", state.consumerIssueId);
        break;
      default:
        if (isFlowEntity(entity.entity)) for (const [named, id] of flowReferents(entity.entity, entity.entityId, state)) need(named, id);
        break;
    }
  }
  return needed;
}

/** Every entity this device holds a row of, but its document revisions (settled by the read). */
function heldEntities(db: DatabaseSync): Array<readonly [SyncEntity, string]> {
  const ids = (sql: string, ...params: string[]): string[] => (db.prepare(sql).all(...params) as Array<{ id: string }>).map((row) => row.id);
  const out: Array<readonly [SyncEntity, string]> = [];
  for (const key of ids("SELECT key AS id FROM meta WHERE key LIKE ? ORDER BY key", `${WORKSPACE_SETTING_META_PREFIX}%`)) {
    out.push(["setting", key.slice(WORKSPACE_SETTING_META_PREFIX.length)]);
  }
  for (const id of ids("SELECT id FROM workspace_statuses")) out.push(["status", id]);
  for (const id of ids("SELECT id FROM workspace_kinds")) out.push(["kind", id]);
  for (const id of ids("SELECT id FROM projects")) out.push(["project", id]);
  for (const id of ids("SELECT id FROM issues")) out.push(["issue", id]);
  for (const id of ids("SELECT id FROM comments")) out.push(["comment", id]);
  for (const id of ids(relationOwners)) out.push(["relation", id]);
  for (const id of ids(milestoneOwners)) out.push(["milestone", id]);
  if (ids("SELECT issue_id AS id FROM queue_entries LIMIT 1").length > 0) out.push(["queue", QUEUE_PLAN_ID]);
  // An attempt outlives its issue by design; it is rewound as an entity of its own.
  for (const id of ids("SELECT id FROM attempts")) out.push(["attempt", id]);
  for (const id of ids("SELECT id FROM attempt_transitions")) out.push(["attemptTransition", id]);
  for (const id of ids("SELECT DISTINCT issue_id AS id FROM external_links")) out.push(["externalStack", id]);
  for (const id of ids("SELECT id FROM external_resources")) out.push(["externalResource", id]);
  for (const id of ids("SELECT id FROM external_links")) out.push(["externalLink", id]);
  for (const id of ids("SELECT id FROM attachments")) out.push(["attachment", id]);
  for (const id of ids("SELECT id FROM source_verdicts")) out.push(["verdict", id]);
  for (const entity of FLOW_ENTITIES) for (const { entityId } of flowRows(db, entity)) out.push([entity, entityId]);
  return out;
}

/** Whether this device holds a row of an entity. */
function holds(db: DatabaseSync, entity: string, id: string): boolean {
  const hit = (sql: string, ...params: string[]): boolean => db.prepare(sql).get(...params) !== undefined;
  switch (entity) {
    case "setting":
      return hit("SELECT 1 FROM meta WHERE key = ?", `${WORKSPACE_SETTING_META_PREFIX}${id}`);
    case "status":
      return id === ORDER_ID || hit("SELECT 1 FROM workspace_statuses WHERE id = ?", id);
    case "kind":
      return id === ORDER_ID || hit("SELECT 1 FROM workspace_kinds WHERE id = ?", id);
    case "project":
      return hit("SELECT 1 FROM projects WHERE id = ?", id);
    case "issue":
      return hit("SELECT 1 FROM issues WHERE id = ?", id);
    case "comment":
      return hit("SELECT 1 FROM comments WHERE id = ?", id);
    case "relation":
    case "milestone":
      return holdsCollection(db, entity, id);
    case "queue":
      return hit("SELECT 1 FROM queue_entries LIMIT 1");
    case "attempt":
      return hit("SELECT 1 FROM attempts WHERE id = ?", id);
    case "attemptTransition":
      return hit("SELECT 1 FROM attempt_transitions WHERE id = ?", id);
    case "externalStack":
      return hit("SELECT 1 FROM issues WHERE id = ?", id);
    case "externalResource":
      return hit("SELECT 1 FROM external_resources WHERE id = ?", id);
    case "externalLink":
      return hit("SELECT 1 FROM external_links WHERE id = ?", id);
    case "attachment":
      return hit("SELECT 1 FROM attachments WHERE id = ?", id);
    case "verdict":
      return hit("SELECT 1 FROM source_verdicts WHERE id = ?", id);
    default:
      return isFlowEntity(entity) && readFlowRow(db, entity, id) !== null;
  }
}

/** What an entity names, which must exist wherever it does. */
function referents(db: DatabaseSync, entity: string, id: string): Array<readonly [string, string]> {
  const column = (sql: string, ...params: string[]): string[] =>
    (db.prepare(sql).all(...params) as Array<{ id: string | null }>).map((row) => row.id).filter((value): value is string => typeof value === "string");
  switch (entity) {
    case "issue": {
      const row = db.prepare("SELECT parent_id, project_id, status, kind, flow_id, flow_version_id FROM issues WHERE id = ?").get(id) as
        | { parent_id: string | null; project_id: string | null; status: string; kind: string | null; flow_id: string | null; flow_version_id: string | null }
        | undefined;
      if (!row) return [];
      const out: Array<readonly [string, string]> = [["status", row.status]];
      if (row.parent_id) out.push(["issue", row.parent_id]);
      if (row.project_id) out.push(["project", row.project_id]);
      if (row.kind) out.push(["kind", row.kind]);
      out.push(...pinnedVersion(row.flow_id, row.flow_version_id));
      return out;
    }
    case "comment":
      return column("SELECT issue_id AS id FROM comments WHERE id = ?", id).map((issue) => ["issue", issue] as const);
    case "relation":
    case "milestone":
      // operationReferents keeps the producers and members the unsent operation
      // names. Other fields may belong entirely to the discarded epoch.
      return [["issue", id]];
    case "queue":
      return column("SELECT issue_id AS id FROM queue_entries").map((issue) => ["issue", issue] as const);
    case "attempt":
      return column("SELECT issue_id AS id FROM attempts WHERE id = ?", id).map((issue) => ["issue", issue] as const);
    case "attemptTransition":
      return column("SELECT attempt_id AS id FROM attempt_transitions WHERE id = ?", id).map((attempt) => ["attempt", attempt] as const);
    case "externalStack":
      return [["issue",id], ...column("SELECT resource_id AS id FROM external_links WHERE issue_id=? UNION SELECT parent_resource_id AS id FROM external_links WHERE issue_id=?", id, id).map(v => ["externalResource",v] as const)];
    case "externalLink":
      return [...column("SELECT issue_id AS id FROM external_links WHERE id = ?", id).map((v) => ["issue", v] as const),
        ...column("SELECT resource_id AS id FROM external_links WHERE id = ? UNION SELECT parent_resource_id AS id FROM external_links WHERE id = ?", id, id).map((v) => ["externalResource", v] as const)];
    case "attachment":
      return column("SELECT issue_id AS id FROM attachments WHERE id = ?", id).map((issue) => ["issue", issue] as const);
    case "verdict":
      return column("SELECT consumer_issue_id AS id FROM source_verdicts WHERE id = ?", id).map((issue) => ["issue", issue] as const);
    default:
      return isFlowEntity(entity) ? flowReferents(entity, id, readFlowRow(db, entity, id) ?? {}) : [];
  }
}

/** Remove one entity's rows, and what hangs off them. The number of entities removed. */
function remove(db: DatabaseSync, entity: SyncEntity, id: string): number {
  const gone = (changes: number | bigint): number => (Number(changes) > 0 ? 1 : 0);
  switch (entity) {
    case "setting":
      return gone(db.prepare("DELETE FROM meta WHERE key = ?").run(`${WORKSPACE_SETTING_META_PREFIX}${id}`).changes);
    case "status":
      return gone(db.prepare("DELETE FROM workspace_statuses WHERE id = ?").run(id).changes);
    case "kind":
      return gone(db.prepare("DELETE FROM workspace_kinds WHERE id = ?").run(id).changes);
    case "project":
      db.prepare("UPDATE issues SET project_id = NULL WHERE project_id = ?").run(id);
      return gone(db.prepare("DELETE FROM projects WHERE id = ?").run(id).changes);
    case "issue": {
      const row = db.prepare("SELECT identifier, title, checkout_agent FROM issues WHERE id = ?").get(id) as
        | { identifier: string; title: string; checkout_agent: string | null }
        | undefined;
      if (!row) return 0;
      /**
       * Its number stays a former holder, removed by the restore: a caller that learned it may
       * still mean this issue, and a write by that number now lands on whichever issue holds it
       * next (`WorkspaceStore.requireTarget`). Held while it was checked out or leased here.
       */
      recordRemovedHolder(db, row.identifier, {
        issueId: id,
        at: nowIso(),
        title: row.title,
        checkedOutBy: row.checkout_agent,
      });
      // Its checkout goes with the row; this device's lease on it goes too, released on the
      // service by the sync that follows (`releaseOwedLeases`, `sync.ts`).
      forgetRemovedIssueLease(db, id);
      // Its documents have no foreign key to it; everything else hanging off it cascades.
      db.prepare("DELETE FROM document_revisions WHERE issue_id = ?").run(id);
      db.prepare("DELETE FROM documents WHERE issue_id = ?").run(id);
      return gone(db.prepare("DELETE FROM issues WHERE id = ?").run(id).changes);
    }
    case "comment":
      return gone(db.prepare("DELETE FROM comments WHERE id = ?").run(id).changes);
    case "relation": {
      const local = db.prepare("DELETE FROM relations WHERE blocked_id = ? AND type IN ('blocks', 'contract', 'may-affect')").run(id).changes;
      const foreign = db.prepare("DELETE FROM foreign_relations WHERE local_issue_id = ?").run(id).changes;
      return gone(Number(local) + Number(foreign));
    }
    case "milestone": {
      const members = db.prepare("DELETE FROM milestone_members WHERE milestone_id = ?").run(id).changes;
      const meta = db.prepare("DELETE FROM milestone_meta WHERE issue_id = ?").run(id).changes;
      const marks = db.prepare("DELETE FROM milestone_criterion_marks WHERE milestone_id = ?").run(id).changes;
      const links = db.prepare("DELETE FROM plan_links WHERE idea_id = ?").run(id).changes;
      const rows = db.prepare("DELETE FROM plan_rows WHERE idea_id = ?").run(id).changes;
      const blockers = db.prepare("DELETE FROM plan_blockers WHERE idea_id = ?").run(id).changes;
      let coordination = 0;
      for (const table of Object.values(milestoneTables)) {
        coordination += Number(db.prepare(`DELETE FROM ${table} WHERE milestone_id = ?`).run(id).changes);
      }
      return gone(coordination + Number(members) + Number(meta) + Number(marks) + Number(links) + Number(rows) + Number(blockers));
    }
    case "queue":
      return gone(db.prepare("DELETE FROM queue_entries").run().changes);
    case "attempt":
      return gone(db.prepare("DELETE FROM attempts WHERE id = ?").run(id).changes);
    case "attemptTransition":
      return gone(db.prepare("DELETE FROM attempt_transitions WHERE id = ?").run(id).changes);
    case "externalStack":
      return gone(db.prepare("UPDATE external_links SET parent_resource_id=NULL,position=0 WHERE issue_id=? AND (parent_resource_id IS NOT NULL OR position<>0)").run(id).changes);
    case "externalLink":
      return gone(db.prepare("DELETE FROM external_links WHERE id=?").run(id).changes);
    case "externalResource":
      db.prepare("DELETE FROM external_links WHERE resource_id=?").run(id);
      db.prepare("UPDATE external_links SET parent_resource_id=NULL WHERE parent_resource_id=?").run(id);
      return gone(db.prepare("DELETE FROM external_resources WHERE id=?").run(id).changes);
    case "attachment":
      return gone(db.prepare("DELETE FROM attachments WHERE id = ?").run(id).changes);
    case "verdict":
      return gone(db.prepare("DELETE FROM source_verdicts WHERE id = ?").run(id).changes);
    default:
      return isFlowEntity(entity) && deleteFlowRow(db, entity, id) ? 1 : 0;
  }
}

/** A built-in as migration 004 installs it. True when that changed anything. */
function reinstall(db: DatabaseSync, entity: SyncEntity, id: string): boolean {
  if (entity === "status") {
    const seed = BUILTIN_STATUS_SEED.find((status) => status.id === id)!;
    const row = db.prepare("SELECT label, category, is_builtin FROM workspace_statuses WHERE id = ?").get(id) as
      | { label: string; category: string; is_builtin: number }
      | undefined;
    if (row && row.label === seed.label && row.category === seed.category && row.is_builtin === 1) return false;
    if (row) db.prepare("UPDATE workspace_statuses SET label = ?, category = ?, is_builtin = 1 WHERE id = ?").run(seed.label, seed.category, id);
    else db.prepare("INSERT INTO workspace_statuses (id, label, category, sort_order, is_builtin) VALUES (?, ?, ?, 0, 1)").run(id, seed.label, seed.category);
    return true;
  }
  const seed = BUILTIN_KIND_SEED.find((kind) => kind.id === id)!;
  const row = db.prepare("SELECT label, is_builtin FROM workspace_kinds WHERE id = ?").get(id) as { label: string; is_builtin: number } | undefined;
  if (row && row.label === seed.label && row.is_builtin === 1) return false;
  if (row) db.prepare("UPDATE workspace_kinds SET label = ?, is_builtin = 1 WHERE id = ?").run(seed.label, id);
  else db.prepare("INSERT INTO workspace_kinds (id, label, sort_order, is_builtin) VALUES (?, ?, 0, 1)").run(id, seed.label);
  return true;
}

/**
 * An issue on a stand-in (`TRA-2+1`), its record open, whose number nothing holds any more:
 * the rewind removed what held it. It takes the number back and the record closes — what a
 * fresh device, which never saw the holder, gives it.
 */
function giveBackFreedNumbers(db: DatabaseSync): number {
  const open = db
    .prepare("SELECT id, entity_id, remote_value FROM sync_conflicts WHERE entity = 'issue' AND field = 'identifier' AND resolved_at IS NULL")
    .all() as Array<{ id: string; entity_id: string; remote_value: string | null }>;
  let given = 0;
  for (const record of open) {
    let wanted: unknown;
    try {
      wanted = record.remote_value === null ? null : JSON.parse(record.remote_value);
    } catch {
      continue;
    }
    if (typeof wanted !== "string") continue;
    const row = db.prepare("SELECT identifier FROM issues WHERE id = ?").get(record.entity_id) as { identifier: string } | undefined;
    if (!row || !row.identifier.startsWith(`${wanted}+`)) continue;
    if (db.prepare("SELECT 1 AS hit FROM issues WHERE identifier = ?").get(wanted)) continue;
    moveIdentifier(db, record.entity_id, wanted);
    db.prepare("UPDATE sync_conflicts SET resolved_at = ?, resolved_by = 'staple', resolution = ? WHERE id = ?").run(nowIso(), JSON.stringify(wanted), record.id);
    given += 1;
  }
  return given;
}

/**
 * An open record about the plan or a milestone's members, without the issues the epoch does not
 * hold. It is about the list, not the issues in it, so it stayed open when the rewind removed one
 * — and resolving to the side that named it failed for ever, on an issue no device holds. Each
 * side loses what the rewind removed, as the list does; two sides that then agree leave nothing to
 * ask, and the record closes.
 */
function settleListRecords(db: DatabaseSync): void {
  const open = db
    .prepare(
      `SELECT id, local_value, remote_value FROM sync_conflicts
        WHERE resolved_at IS NULL AND ((entity = 'queue' AND field = 'order') OR (entity = 'milestone' AND field = 'members'))`,
    )
    .all() as Array<{ id: string; local_value: string | null; remote_value: string | null }>;
  const held = db.prepare("SELECT 1 AS hit FROM issues WHERE id = ?");
  const present = (raw: string | null): string | null => {
    if (raw === null) return null;
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) ? JSON.stringify(list.filter((id) => typeof id !== "string" || held.get(id) !== undefined)) : raw;
  };
  for (const record of open) {
    const local = present(record.local_value);
    const remote = present(record.remote_value);
    if (local === remote) {
      db.prepare("UPDATE sync_conflicts SET resolved_at = ?, resolved_by = 'staple', resolution = ? WHERE id = ?").run(nowIso(), JSON.stringify("rewound by a restore"), record.id);
    } else if (local !== record.local_value || remote !== record.remote_value) {
      db.prepare("UPDATE sync_conflicts SET local_value = ?, remote_value = ? WHERE id = ?").run(local, remote, record.id);
    }
  }
}

/**
 * An open record of where a ticket is in its flow, when the rewind removed the version either side
 * is pinned to: the move was made on the timeline the restore left, and choosing it would pin the
 * ticket to a version no device holds.
 */
function settleFlowRecords(db: DatabaseSync): void {
  const open = db
    .prepare("SELECT id, local_value, remote_value FROM sync_conflicts WHERE entity = 'issue' AND field = 'flow' AND resolved_at IS NULL")
    .all() as Array<{ id: string; local_value: string | null; remote_value: string | null }>;
  for (const record of open) {
    const sides = [record.local_value, record.remote_value].map((raw) => parsedPayload(raw ?? "null"));
    if (sides.every((side) => pinnedVersion(side.flowId, side.flowVersionId).every(([entity, id]) => holds(db, entity, id)))) continue;
    db.prepare("UPDATE sync_conflicts SET resolved_at = ?, resolved_by = 'staple', resolution = ? WHERE id = ?").run(nowIso(), JSON.stringify("rewound by a restore"), record.id);
  }
}

/**
 * A vocabulary in the order a device hydrating the epoch holds it (`applyVocabulary`): the
 * built-ins the log holds no create of, as installed; then every entry whose create the log
 * holds, in log order — a create puts its entry last, a built-in's too — then the epoch's
 * order over them when it has one (the entries it names first, in its order, the rest after,
 * leaving out an entry created after it was written); and last what was kept for unsent work,
 * which reaches every other device after the snapshot.
 */
function freshOrder(db: DatabaseSync, entity: "status" | "kind", entities: readonly SnapshotEntity[], kept: ReadonlySet<Key>): void {
  const table = entity === "status" ? "workspace_statuses" : "workspace_kinds";
  const installed = new Map<string, number>((entity === "status" ? BUILTIN_STATUS_SEED : BUILTIN_KIND_SEED).map((row, position) => [row.id as string, position]));
  const created = new Map<string, number>();
  let order: { list: string[]; written: number } | null = null;
  for (const snapshot of entities) {
    if (snapshot.entity !== entity || snapshot.deletedAt !== null) continue;
    if (snapshot.entityId === ORDER_ID) {
      const written = snapshot.fieldWrites?.order?.seq ?? snapshot.createdSeq;
      if (Array.isArray(snapshot.state.order) && typeof written === "number") {
        order = { list: snapshot.state.order.filter((id): id is string => typeof id === "string"), written };
      }
    } else if (typeof snapshot.createdSeq === "number" && typeof snapshot.createdAt === "string") {
      // A genuine create (what a restore staged is not one): it put its entry last.
      created.set(snapshot.entityId, snapshot.createdSeq);
    }
  }
  const rows = (db.prepare(`SELECT id FROM ${table} ORDER BY sort_order, id`).all() as Array<{ id: string }>).map((row) => row.id);
  const unsent = rows.filter((id) => kept.has(keyOf(entity, id)) && !installed.has(id));
  const rank = (id: string): [number, number] =>
    created.has(id) ? [1, created.get(id)!] : installed.has(id) ? [0, installed.get(id)!] : [1, Number.POSITIVE_INFINITY];
  let base = rows
    .filter((id) => !unsent.includes(id))
    .map((id, position) => ({ id, position, rank: rank(id) }))
    .sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.position - b.position)
    .map((row) => row.id);
  if (order !== null) {
    const written = order.written;
    const listed = order.list.filter((id) => base.includes(id) && !((created.get(id) ?? -1) > written));
    base = [...listed, ...base.filter((id) => !listed.includes(id))];
  }
  const write = db.prepare(`UPDATE ${table} SET sort_order = ? WHERE id = ?`);
  [...base, ...unsent].forEach((id, index) => write.run(-(index + 1), id));
  [...base, ...unsent].forEach((id, index) => write.run((index + 1) * 1000, id));
}
