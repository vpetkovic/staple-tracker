/**
 * The fold, kept in D1 and advanced in bounded steps: the checkpoint every snapshot, backup
 * and restore reads.
 *
 * ## Why the fold is no longer computed on read
 *
 * It used to be. Every snapshot page, every backup and every restore's undo folded the
 * whole log of the epoch inside one request, and refused past 20,000 operations. Measured on
 * workerd (`wrangler dev --local`) with that cap lifted, a request at 20,000 operations took
 * 21–31 ms of isolate time against the free plan's 10 ms and 42 of its 50 queries per
 * invocation, and read all 20,000 rows for EVERY page of a snapshot; at 100,000 it took
 * 117–121 ms, 202 queries and 44 MB of rows handed to the isolate. The backup row copied the
 * fold too, against D1's 2 MB. The cap turned that into a refusal, which meant a repository
 * past it could not be backed up, and could not be restored because a restore backs up
 * first. worker/README.md, "The fold checkpoint", has the measurements before and after.
 *
 * ## What is stored
 *
 * `fold_versions` holds one row per entity per STEP that changed it: the entity as the fold
 * holds it at the end of that step, keyed by `(epoch, ord, seq)` where `seq` is the last
 * operation in the step that changed it. `fold_marks` holds the seq every step ended at,
 * with the fold's counts there. So:
 *
 *   **at a mark M, every entity is its newest version with `seq <= M`.**
 *
 * Every step folds a contiguous run of operations after the newest mark onto the fold at
 * that mark, and writes its versions and its own mark in ONE D1 batch, which is a
 * transaction. A mark therefore never exists without every version it depends on.
 *
 * Two of the fold's rules read other entities (`foldRow` in `fold.ts`): a `documentRevision`
 * create is placed against the revisions of its document, and a `status` or `kind` created
 * again rewrites that vocabulary's `@order`. So a step reads the revisions a create can collide
 * with (`fold-revisions.ts`) and loads the `@order` as well as the entities it names, and writes
 * a version of an `@order` it changed even though no operation named it — which is why a
 * version's key `seq` and the entity's `lastSeq` are separate columns.
 *
 * A snapshot or backup at a cutoff C that is not itself a mark reads the newest mark S at
 * or below C and folds the operations in `(S, C]` on top, the same way a step does. That tail
 * lies inside the step that wrote the next mark, which some request fitted to its budget
 * ({@link foldRun}), so once the checkpoint has passed C the tail is bounded too, and ANY
 * cutoff — including one pinned in a snapshot cursor days ago, or in a cursor an older Worker
 * handed out — is served exactly.
 *
 * ## What bounds a step
 *
 * Its estimated isolate time (`fold-work.ts`), measured from sizes before anything large is
 * read, and not only its operations and payload bytes: a pull that folded a step of a worklog
 * saved 1,500 times measured 87 ms of isolate time on workerd. A revision create reads the few
 * revisions it can collide with through two indexes, never its whole document
 * (`fold-revisions.ts`). A request shares one budget between its fold and what it serves.
 *
 * ## Why rows are versions, never updated in place
 *
 * A version row is a fact: *this entity as the fold of the log up to this seq holds it*.
 * It is a function of the log alone, so two steps that compute the same row compute the
 * same bytes, and `INSERT OR IGNORE` is all the concurrency control needed. Two requests
 * advancing at once, a push landing mid-step, a step that dies before its batch — none of
 * them can leave a torn state, because nothing is ever overwritten and a mark is only
 * written beside the versions it vouches for. Updating in place would have made a snapshot
 * pinned at an older cutoff unservable the moment anything moved past it.
 *
 * The cost is storage: a row per entity per step that changed it, which grows no faster
 * than the log (a step writes at most one row per operation it folds, plus an `@order` per
 * vocabulary it revived an entry of — and usually far fewer: ten edits of one issue in a
 * step are one row).
 *
 * ## Epochs
 *
 * Every row carries its epoch and every read filters on it, so a checkpoint is never read
 * across a restore: a new epoch starts with no marks and folds from its own first operation.
 * An old epoch's rows stay, as its operations do, and are what a restore of that epoch's
 * backups reads.
 *
 * ## A restore's order
 *
 * A restore stages a backup's entities in `restoreOrder` (`backups.ts`): by `claimSeq`
 * (`fold.ts`), then by key. Every version stores its entity's claim as `stage_order`, and
 * {@link restorePage} walks `fold_versions_stage` from the last entity staged, keeping only
 * the versions that are newest at the backup's cutoff. That walk needs the cutoff to be a mark,
 * because an entity's claim can change in a tail folded on top of one. So a backup's cutoff is
 * always made a mark ({@link pinMark}).
 *
 * ## Order
 *
 * A snapshot pages by `entityKey` in JavaScript string order (UTF-16 code units), and a
 * cursor names the last key it served. SQLite compares TEXT by UTF-8 bytes, which orders a
 * character in U+E000..U+FFFF after one above U+FFFF where JavaScript orders it before. So
 * the key is stored as {@link foldOrder}, an encoding whose byte order IS JavaScript's order,
 * and a cursor from any Worker resumes at exactly the entity it stopped after.
 */

import { entityKey } from "./cursor.js";
import { assertWritable, type Env } from "./env.js";
import { SyncError } from "./errors.js";
import { writtenAs } from "../../src/core/cloud/revision-placement.js";
import { type FoldOpRow, type FoldedEntity, VOCABULARY_ORDER_ID, claimSeq, foldRow } from "./fold.js";
import {
  CANDIDATES_READ,
  type CandidateRequest,
  type PlacementNeed,
  RUNS_READ,
  RevisionPlacer,
  type RevisionSlot,
  bodyKey,
  bodyKeys,
  candidateId,
  candidateRequest,
  revisionSlot,
} from "./fold-revisions.js";
import {
  ENTITY_NS,
  OP_NS,
  PARSE_NS_PER_BYTE,
  PARSE_NS_PER_ESCAPE,
  PROVENANCE_BYTES,
  PROVENANCE_ESCAPES,
  WRITE_NS_PER_BYTE,
  WRITE_NS_PER_ESCAPE,
  countEscapes,
  parseWork,
  runWork,
  serveWork,
  writeWork,
} from "./fold-work.js";
import type { SqlStatement } from "./ports.js";
import {
  FOLD_STEP_BYTES,
  FOLD_STEP_OPS,
  FOLD_STEP_READS,
  FOLD_STEP_WALK,
  FOLD_RETRY_MS,
  FOLD_STEP_WORK,
  FOLD_WRITE_BYTES,
  PAGE_BYTES,
  PAGE_WORK,
  RESTORE_PAGE_WORK,
  TAIL_BYTES,
} from "./limits.js";

const encoder = new TextEncoder();

/** The bytes a string is stored as: what `length(CAST(x AS BLOB))` measures in SQLite. */
export function utf8Bytes(text: string): number {
  return encoder.encode(text).length;
}

/** A step's end: every operation at or below `seq` is in the versions. */
export interface Mark {
  seq: number;
  /** Operations at or below `seq`. What a backup records as `opCount`. */
  opCount: number;
  /** The highest `schema_version` among them. Stored, never interpreted. */
  schemaVersion: number;
  /** How many entities of each kind the fold holds here, tombstones included. */
  kinds: Record<string, number>;
  /** True when `fold_current` reflects this exact mark (`fold_current_head.seq === seq`). */
  isCurrent?: boolean;
}

export interface MarkRow {
  seq: number;
  op_count: number;
  schema_version: number;
  kinds: string;
  current_seq: number | null;
}

const NOTHING_FOLDED: Mark = { seq: 0, opCount: 0, schemaVersion: 0, kinds: {}, isCurrent: false };

/** The entities the fold holds at a mark: one per key, tombstones included. */
export function entityCount(mark: Mark): number {
  return Object.values(mark.kinds).reduce((sum, count) => sum + count, 0);
}

/**
 * `entityKey(entity, entityId)` encoded so that SQLite's byte order is JavaScript's string
 * order. Printable ASCII stays itself, so almost every key is readable as it is; a code unit
 * below U+0020 becomes `\x01` and four hex digits, and one at U+007F or above becomes `\x7F`
 * and four hex digits. The three classes sort in code-unit order by their first byte, the
 * hex is fixed-width, and no encoding of one unit is a prefix of another's — so comparing
 * two encodings compares the keys, unit by unit, exactly as `<` does, and a key starts with
 * a prefix exactly when its encoding starts with the prefix's.
 */
export function foldOrder(key: string): string {
  let out = "";
  for (let index = 0; index < key.length; index += 1) {
    const unit = key.charCodeAt(index);
    if (unit >= 0x20 && unit < 0x7f) out += key[index];
    else out += (unit < 0x20 ? "\u0001" : "\u007f") + unit.toString(16).padStart(4, "0");
  }
  return out;
}

/** Prepared query for the newest mark at or below `seq`, with whether `fold_current` matches it. */
export function markAtOrBelowStatement(env: Env, repoId: string, epoch: number, seq: number): SqlStatement {
  return env.DB.prepare(
    `SELECT m.seq, m.op_count, m.schema_version, m.kinds, h.seq AS current_seq
       FROM fold_marks m
       LEFT JOIN fold_current_head h ON h.repo_id = m.repo_id AND h.epoch = m.epoch
      WHERE m.repo_id = ?1 AND m.epoch = ?2 AND m.seq <= ?3
      ORDER BY m.seq DESC LIMIT 1`,
  ).bind(repoId, epoch, seq);
}

/** Decode a row from {@link markAtOrBelowStatement}. */
export function parseMarkRow(row: MarkRow | null | undefined): Mark {
  if (!row) return NOTHING_FOLDED;
  return {
    seq: row.seq,
    opCount: row.op_count,
    schemaVersion: row.schema_version,
    kinds: JSON.parse(row.kinds) as Record<string, number>,
    isCurrent: row.current_seq !== null && row.current_seq === row.seq,
  };
}

/** The newest mark: how far the fold of this epoch has got. */
export async function foldProgress(env: Env, repoId: string, epoch: number): Promise<Mark> {
  return markAtOrBelow(env, repoId, epoch, Number.MAX_SAFE_INTEGER);
}

async function markAtOrBelow(env: Env, repoId: string, epoch: number, seq: number): Promise<Mark> {
  const row = await markAtOrBelowStatement(env, repoId, epoch, seq).first<MarkRow>();
  return parseMarkRow(row);
}

interface VersionRow {
  ord: string;
  seq: number;
  entity: string;
  entity_id: string;
  version: number;
  deleted_at: number | null;
  last_seq: number;
  superseded: number;
  state: string;
  field_writes: string;
  created_seq: number | null;
  created_at: string | null;
  created_by: string | null;
}

const VERSION_COLUMNS = `v.ord, v.seq, v.entity, v.entity_id, v.version, v.deleted_at, v.last_seq,
       v.superseded, v.state, v.field_writes, v.created_seq, v.created_at, v.created_by`;

function fromRow(row: VersionRow): FoldedEntity {
  return {
    entity: row.entity,
    entityId: row.entity_id,
    version: row.version,
    deletedAt: row.deleted_at,
    lastSeq: row.last_seq,
    superseded: row.superseded === 1,
    state: JSON.parse(row.state) as Record<string, unknown>,
    fieldWrites: JSON.parse(row.field_writes) as FoldedEntity["fieldWrites"],
    createdSeq: row.created_seq,
    createdAt: row.created_at,
    createdBy: row.created_by,
  };
}

/** `ops` rows as a step reads them: the fold's columns, and what each costs to fold. */
export interface StepRow extends FoldOpRow {
  schema_version: number;
  /** UTF-8 bytes of the payload. */
  bytes: number;
  fields: number;
  /** Quotes and backslashes in the payload (`fold-work.ts`). */
  escapes: number;
}

/** A version is the newest at or below the mark when no later version at or below it follows. */
const NEWEST = (alias: string) =>
  `NOT EXISTS (SELECT 1 FROM fold_versions w
                WHERE w.repo_id = ?1 AND w.epoch = ?2 AND w.ord = ${alias}.ord AND w.seq > ${alias}.seq AND w.seq <= ?3)`;

/**
 * The newest version of the key `k.value` at or below the mark: one index seek. Not {@link NEWEST}
 * for a key named outright, which visits every version of it at or below the mark, and an entity
 * a log edits thousands of times has thousands (a queue, a vocabulary's order).
 */
const NEWEST_OF_KEY = `(SELECT MAX(w.seq) FROM fold_versions w WHERE w.repo_id = ?1 AND w.epoch = ?2 AND w.ord = k.value AND w.seq <= ?3)`;

/** The escapes of a stored column, counted by SQLite (`fold-work.ts`). */
const ESCAPES = (column: string) => `(length(${column}) - length(replace(replace(${column}, '\\', ''), '"', '')))`;

/**
 * The entities one operation names: its own and, for a `status` or `kind` create, its vocabulary's
 * `@order`, which a create after a delete rewrites (`forgetPlace`, `fold.ts`). A revision create's
 * other reads, the revisions it can collide with, are the placement's (`fold-revisions.ts`).
 */
function namedKeys(row: FoldOpRow): string[] {
  const own = entityKey(row.entity, row.entity_id);
  if (row.verb === "create" && (row.entity === "status" || row.entity === "kind")) {
    return [own, entityKey(row.entity, VOCABULARY_ORDER_ID)];
  }
  return [own];
}

function isRevisionCreate(row: FoldOpRow): boolean {
  return row.entity === "documentRevision" && row.verb === "create";
}

/** What a run of operations may cost (`foldRun`). */
export interface RunLimits {
  /** Estimated isolate time, in nanoseconds (`fold-work.ts`). */
  work: number;
  /** Reads its placements may make beyond the ones it plans (`fold-revisions.ts`). */
  reads: number;
  /** Numbers its placements may step through one at a time. */
  walk: number;
  /**
   * False to fold the first operation whatever it costs, which is how a single operation larger
   * than any budget still folds: alone, in a request that has spent nothing else.
   */
  mayBeEmpty: boolean;
}

/**
 * Fold a run of operations onto the fold at `base`: every one, or given `limits`, as many as fit.
 * Answers every entry the run changed with the seq of the last operation that changed it, the keys
 * of the entities it created, the counts where it ended, how many operations it folded and the
 * work they were estimated at.
 *
 * ## How a run is bounded
 *
 * By its WORK: the isolate time `fold-work.ts` estimates from sizes SQLite measures before anything
 * large is read. Each payload's bytes and escapes come with the operations; one sizing query
 * answers the stored size and escapes of every entity they name. The run keeps the longest prefix
 * whose estimate fits and loads only what that prefix names, so a step on large or escape-heavy
 * states is short and a step of small edits is long. The statements a step writes are packs of at
 * most {@link FOLD_WRITE_BYTES}, so its work bounds them too.
 *
 * A revision create reads the few revisions it can collide with, never its document
 * (`fold-revisions.ts`). When its placement needs more than the run may read, the run ends before
 * it: that operation is the first of the next step, where it can always be placed.
 *
 * Historical tails use the same work and placement bounds as a new step. A partial tail
 * is persisted as an intermediate mark so the next request can continue from it.
 */
async function foldRun(
  env: Env,
  repoId: string,
  epoch: number,
  base: Mark,
  rows: readonly StepRow[],
  end: number,
  limits: RunLimits | null,
): Promise<{
  fold: Map<string, FoldedEntity>;
  changed: Map<string, number>;
  created: Set<string>;
  mark: Mark;
  folded: number;
  work: number;
  /** The body keys the run computed, for its writes. */
  keyOf: (body: unknown) => string | null;
}> {
  const fold = new Map<string, FoldedEntity>();
  const nothing = () => ({
    fold,
    changed: new Map<string, number>(),
    created: new Set<string>(),
    mark: base,
    folded: 0,
    work: 0,
    keyOf: bodyKey,
  });
  // No operations up to `end`, only seqs reserved and never used: the fold there is the fold at the base.
  if (rows.length === 0) return { ...nothing(), mark: { ...base, seq: end } };

  // --- What each prefix would cost, from sizes; and D1's live revisions at every number named.
  const keysOf = rows.map(namedKeys);
  const allNamed = [...new Set(keysOf.flat())];
  const slots = new Map<string, RevisionSlot>();
  for (const key of allNamed) {
    const space = key.indexOf(" ");
    const slot = revisionSlot(key.slice(0, space), key.slice(space + 1));
    if (slot) slots.set(JSON.stringify([slot.doc, slot.rev]), slot);
  }
  const sizes = new Map<string, { size: number; escapes: number }>();
  const preloaded = new Map<string, VersionRow>();
  const aliases: Array<{ doc: string; rev: number; key: string }> = [];
  const emptyBase = base.opCount === 0;
  let useCurrent = base.isCurrent === true;
  if (!emptyBase && (limits !== null || slots.size > 0)) {
    const runPlanQueries = async (current: boolean): Promise<boolean> => {
      sizes.clear();
      preloaded.clear();
      aliases.length = 0;
      const statements: SqlStatement[] = [];
      if (limits !== null) {
        statements.push(
          current
            ? env.DB.prepare(
                `SELECT h.seq AS head_seq,
                        p.ord, p.seq, p.entity, p.entity_id, p.version, p.deleted_at, p.last_seq, p.superseded,
                        CASE WHEN p.size <= ${PRELOAD_ENTITY_BYTES} AND p.cum_size <= ${PRELOAD_TOTAL_BYTES} THEN p.state END AS state,
                        CASE WHEN p.size <= ${PRELOAD_ENTITY_BYTES} AND p.cum_size <= ${PRELOAD_TOTAL_BYTES} THEN p.field_writes END AS field_writes,
                        p.created_seq, p.created_at, p.created_by, p.size, p.escapes
                   FROM fold_current_head h
                   LEFT JOIN (
                     SELECT ${VERSION_COLUMNS},
                            length(CAST(v.state AS BLOB)) + length(CAST(v.field_writes AS BLOB)) AS size,
                            ${ESCAPES("v.state")} + ${ESCAPES("v.field_writes")} AS escapes,
                            SUM(CASE WHEN length(CAST(v.state AS BLOB)) + length(CAST(v.field_writes AS BLOB)) <= ${PRELOAD_ENTITY_BYTES}
                                     THEN length(CAST(v.state AS BLOB)) + length(CAST(v.field_writes AS BLOB)) ELSE 0 END)
                              OVER (ORDER BY v.ord ROWS UNBOUNDED PRECEDING) AS cum_size
                       FROM json_each(?3) k
                       CROSS JOIN fold_current v
                         ON v.repo_id = ?1 AND v.epoch = ?2 AND v.ord = k.value
                   ) p ON 1 = 1
                  WHERE h.repo_id = ?1 AND h.epoch = ?2`,
              ).bind(repoId, epoch, JSON.stringify(allNamed.map(foldOrder)))
            : env.DB.prepare(
                `SELECT v.entity, v.entity_id,
                        length(CAST(v.state AS BLOB)) + length(CAST(v.field_writes AS BLOB)) AS size,
                        ${ESCAPES("v.state")} + ${ESCAPES("v.field_writes")} AS escapes
                   FROM json_each(?4) k
                   CROSS JOIN fold_versions v
                     ON v.repo_id = ?1 AND v.epoch = ?2 AND v.ord = k.value AND v.seq = ${NEWEST_OF_KEY}`,
              ).bind(repoId, epoch, base.seq, JSON.stringify(allNamed.map(foldOrder))),
        );
      }
      if (slots.size > 0) {
        statements.push(
          current
            ? env.DB.prepare(
                `SELECT json_extract(s.value, '$[0]') AS doc, json_extract(s.value, '$[1]') AS rev, v.entity, v.entity_id
                   FROM json_each(?3) s
                   CROSS JOIN fold_current v INDEXED BY fold_current_revisions
                     ON v.repo_id = ?1 AND v.epoch = ?2 AND v.doc = json_extract(s.value, '$[0]')
                    AND v.rev = json_extract(s.value, '$[1]') AND v.doc IS NOT NULL AND v.deleted_at IS NULL`,
              ).bind(repoId, epoch, JSON.stringify([...slots.values()].map((slot) => [slot.doc, slot.rev])))
            : env.DB.prepare(
                `SELECT json_extract(s.value, '$[0]') AS doc, json_extract(s.value, '$[1]') AS rev, v.entity, v.entity_id
                   FROM json_each(?4) s
                   CROSS JOIN fold_versions v
                     ON v.repo_id = ?1 AND v.epoch = ?2 AND v.doc = json_extract(s.value, '$[0]')
                    AND v.rev = json_extract(s.value, '$[1]') AND v.seq <= ?3 AND v.deleted_at IS NULL AND ${NEWEST("v")}`,
              ).bind(repoId, epoch, base.seq, JSON.stringify([...slots.values()].map((slot) => [slot.doc, slot.rev]))),
        );
      }
      if (current && limits === null) {
        statements.push(
          env.DB.prepare(`SELECT seq FROM fold_current_head WHERE repo_id = ?1 AND epoch = ?2`).bind(repoId, epoch),
        );
      }
      const results = await env.DB.batch<Record<string, unknown>>(statements);
      if (current) {
        const headSeq =
          limits !== null
            ? (results[0]?.results[0] as { head_seq?: number } | undefined)?.head_seq
            : (results[results.length - 1]?.results[0] as { seq?: number } | undefined)?.seq;
        if (headSeq !== base.seq) return false;
      }
      let next = 0;
      if (limits !== null) {
        for (const row of results[next++]!.results) {
          if (row.entity === null || row.entity === undefined) continue;
          const key = entityKey(row.entity as string, row.entity_id as string);
          sizes.set(key, { size: row.size as number, escapes: row.escapes as number });
          if (typeof row.state === "string" && typeof row.field_writes === "string") {
            preloaded.set(key, row as unknown as VersionRow);
          }
        }
      }
      if (slots.size > 0) {
        for (const row of results[next++]!.results) {
          aliases.push({ doc: row.doc as string, rev: row.rev as number, key: entityKey(row.entity as string, row.entity_id as string) });
        }
      }
      return true;
    };
    if (useCurrent && !(await runPlanQueries(true))) {
      useCurrent = false;
      await runPlanQueries(false);
    } else if (!useCurrent) {
      await runPlanQueries(false);
    }
  }

  const cumulative = runWork(
    rows.map((row, index) => ({ keys: keysOf[index]!, bytes: row.bytes, escapes: row.escapes, fields: row.fields })),
    (key) => sizes.get(key),
  );
  let take = rows.length;
  if (limits !== null) {
    take = 0;
    while (take < rows.length && cumulative[take]! <= limits.work) take += 1;
    if (take === 0 && !limits.mayBeEmpty) take = 1;
    if (take === 0) return nothing();
  }
  const prefix = rows.slice(0, take);

  // --- Load what the prefix names, and read ahead for its revision creates.
  const named = [...new Set(keysOf.slice(0, take).flat())];
  const keyOf = bodyKeys();
  const parsed = new Map<number, Record<string, unknown> | undefined>();
  const runsFrom = new Map<string, number>();
  const candidates = new Map<string, CandidateRequest>();
  for (const row of prefix) {
    if (!isRevisionCreate(row)) continue;
    let payload: Record<string, unknown> | undefined;
    try {
      payload = JSON.parse(row.payload) as Record<string, unknown>;
    } catch {
      payload = undefined;
    }
    parsed.set(row.seq, payload);
    if (payload === undefined || payload === null) continue;
    const slash = row.entity_id.lastIndexOf("/");
    const claimed = Number(row.entity_id.slice(slash + 1));
    if (!Number.isInteger(claimed)) continue;
    const doc = row.entity_id.slice(0, slash + 1);
    runsFrom.set(doc, Math.min(runsFrom.get(doc) ?? claimed, claimed));
    const key = keyOf(payload.body);
    if (key === null) continue;
    const floor = Math.min(claimed, writtenAs(payload.changeSummary) ?? claimed);
    const request = candidateRequest(doc, floor, key, payload);
    candidates.set(candidateId(request), request);
  }

  const placer = new RevisionPlacer(fold, limits === null ? Number.POSITIVE_INFINITY : limits.walk, keyOf);
  for (const slot of slots.values()) placer.absorbSlot(slot.doc, slot.rev, []);
  for (const alias of aliases) placer.absorbSlot(alias.doc, alias.rev, [alias.key]);
  if (emptyBase) {
    // Nothing is folded below the run, so no revision is held anywhere yet.
    for (const doc of runsFrom.keys()) placer.absorbRuns(doc, Number.NEGATIVE_INFINITY, RUNS_READ, []);
    for (const request of candidates.values()) placer.absorbCandidates(request, CANDIDATES_READ, []);
  } else {
    const unreadNamed: string[] = [];
    for (const key of named) {
      const cached = preloaded.get(key);
      if (cached) {
        fold.set(key, fromRow(cached));
      } else if (limits === null || sizes.has(key)) {
        unreadNamed.push(key);
      }
    }
    const runs = [...runsFrom];
    const requests = [...candidates.values()];
    const runLoadQueries = async (current: boolean): Promise<boolean> => {
      const statements: SqlStatement[] = [];
      if (unreadNamed.length > 0) {
        statements.push(
          current
            ? env.DB.prepare(
                `SELECT ${VERSION_COLUMNS}
                   FROM json_each(?3) k
                   CROSS JOIN fold_current v
                     ON v.repo_id = ?1 AND v.epoch = ?2 AND v.ord = k.value`,
              ).bind(repoId, epoch, JSON.stringify(unreadNamed.map(foldOrder)))
            : env.DB.prepare(
                `SELECT ${VERSION_COLUMNS}
                   FROM json_each(?4) k
                   CROSS JOIN fold_versions v
                     ON v.repo_id = ?1 AND v.epoch = ?2 AND v.ord = k.value AND v.seq = ${NEWEST_OF_KEY}`,
              ).bind(repoId, epoch, base.seq, JSON.stringify(unreadNamed.map(foldOrder))),
        );
      }
      if (runs.length > 0) statements.push(runsStatement(env, repoId, epoch, base.seq, current, runs, RUNS_READ));
      if (requests.length > 0) statements.push(candidatesStatement(env, repoId, epoch, base.seq, current, requests, CANDIDATES_READ));
      if (statements.length === 0) return true;
      if (current) {
        statements.push(
          env.DB.prepare(`SELECT seq FROM fold_current_head WHERE repo_id = ?1 AND epoch = ?2`).bind(repoId, epoch),
        );
      }
      const results = await env.DB.batch<Record<string, unknown>>(statements);
      if (current) {
        const headSeq = (results[results.length - 1]?.results[0] as { seq: number } | undefined)?.seq;
        if (headSeq !== base.seq) return false;
      }
      let next = 0;
      if (unreadNamed.length > 0) {
        for (const row of results[next++]!.results as unknown as VersionRow[]) {
          fold.set(entityKey(row.entity, row.entity_id), fromRow(row));
        }
      }
      if (runs.length > 0) absorbRuns(placer, runs, RUNS_READ, results[next++]!.results);
      if (requests.length > 0) absorbCandidates(placer, requests, CANDIDATES_READ, results[next++]!.results);
      return true;
    };
    if (useCurrent && !(await runLoadQueries(true))) {
      useCurrent = false;
      await runLoadQueries(false);
    } else if (!useCurrent) {
      await runLoadQueries(false);
    }
  }

  // --- Fold, an operation at a time, until the prefix is done or a placement needs more than the run may read.
  const existed = new Set(fold.keys());
  const changed = new Map<string, number>();
  let reads = 0;
  let folded = 0;
  folding: for (let index = 0; index < prefix.length; index += 1) {
    const original = prefix[index]!;
    let row: FoldOpRow | null = original;
    let payload: unknown;
    if (isRevisionCreate(original)) {
      for (;;) {
        const placed = placer.place(original, parsed.get(original.seq));
        if (!("need" in placed)) {
          row = placed.row;
          if (placed.row !== null) {
            payload = placed.payload;
            if (placed.revive) {
              // A deleted revision where it moves: the create revives it, continuing its version count,
              // as the fold of the whole log does. Nothing else of the deleted state survives a revive.
              const key = entityKey(placed.row.entity, placed.row.entity_id);
              fold.set(key, {
                entity: placed.row.entity,
                entityId: placed.row.entity_id,
                version: placed.revive.version,
                deletedAt: 0,
                lastSeq: 0,
                superseded: false,
                state: {},
                fieldWrites: {},
                createdSeq: null,
                createdAt: null,
                createdBy: null,
              });
              existed.add(key);
            }
          }
          break;
        }
        const must = limits === null || (index === 0 && !limits.mayBeEmpty);
        if (placed.need.kind === "walk") {
          if (!must) break folding;
          placer.walkLimit = Number.POSITIVE_INFINITY;
          continue;
        }
        if (reads >= (must ? Math.max(limits?.reads ?? 0, FOLD_STEP_READS) : limits!.reads)) break folding;
        reads += 1;
        if (!(await readForPlacement(env, repoId, epoch, emptyBase ? 0 : base.seq, useCurrent, placer, placed.need))) {
          useCurrent = false;
        }
      }
    }
    if (row !== null) {
      const at = row.seq;
      const entry = foldRow(fold, row, (key) => changed.set(key, at), false, payload);
      if (entry !== null) {
        const key = entityKey(entry.entity, entry.entityId);
        changed.set(key, at);
        placer.observe(key);
      }
    }
    folded = index + 1;
  }
  if (folded === 0) return nothing();

  const kinds = { ...base.kinds };
  let schemaVersion = base.schemaVersion;
  for (const row of prefix.slice(0, folded)) if (row.schema_version > schemaVersion) schemaVersion = row.schema_version;
  const created = new Set<string>();
  for (const key of changed.keys()) {
    if (existed.has(key)) continue;
    created.add(key);
    const entity = fold.get(key)!.entity;
    kinds[entity] = (kinds[entity] ?? 0) + 1;
  }
  const sorted: Record<string, number> = {};
  for (const kind of Object.keys(kinds).sort()) sorted[kind] = kinds[kind]!;
  return {
    fold,
    changed,
    created,
    keyOf,
    mark: {
      seq: folded === rows.length ? end : rows[folded - 1]!.seq,
      opCount: base.opCount + folded,
      schemaVersion,
      kinds: sorted,
    },
    folded,
    work: cumulative[folded - 1]!,
  };
}

/** Per-entity state+field_writes byte ceiling for inlining in `foldRun`'s sizing query. */
const PRELOAD_ENTITY_BYTES = 65_536;
/** Cumulative inlined state+field_writes bytes per `foldRun` sizing query. */
const PRELOAD_TOTAL_BYTES = 524_288;
/** Per-candidate state char ceiling for inlining in `candidatesStatement` (avoids 1-row `bodies` RTTs). */
const CANDIDATE_INLINE_CHARS = 65_536;
/** Cumulative inlined candidate state chars per `candidatesStatement` call. */
const CANDIDATE_INLINE_TOTAL_CHARS = 262_144;

const OP_BYTE_NS = PARSE_NS_PER_BYTE + WRITE_NS_PER_BYTE;
const OP_ESCAPE_NS = PARSE_NS_PER_ESCAPE + WRITE_NS_PER_ESCAPE;
const OP_FIELD_NS = WRITE_NS_PER_BYTE * PROVENANCE_BYTES + WRITE_NS_PER_ESCAPE * PROVENANCE_ESCAPES;

/**
 * Runs of consecutive numbers held by live revisions of a document, from a number upward: the first
 * `limit` of each request. `rev - ROW_NUMBER()` is the same along a run, so it names the run.
 */
function runsStatement(
  env: Env,
  repoId: string,
  epoch: number,
  at: number,
  useCurrent: boolean,
  requests: ReadonlyArray<readonly [string, number]>,
  limit: number,
): SqlStatement {
  const reqJson = JSON.stringify(requests.map(([doc, from]) => [doc, Number.isFinite(from) ? from : -Number.MAX_VALUE]));
  if (useCurrent) {
    return env.DB.prepare(
      `WITH req AS (SELECT key AS i, json_extract(value, '$[0]') AS doc, json_extract(value, '$[1]') AS start FROM json_each(?3)),
            held AS (SELECT DISTINCT req.i, v.rev
                       FROM req
                       CROSS JOIN fold_current v
                         ON v.repo_id = ?1 AND v.epoch = ?2 AND v.doc = req.doc AND v.rev >= req.start
                        AND v.doc IS NOT NULL AND v.deleted_at IS NULL),
            islands AS (SELECT i, rev, rev - ROW_NUMBER() OVER (PARTITION BY i ORDER BY rev) AS island FROM held),
            runs AS (SELECT i, MIN(rev) AS lo, MAX(rev) AS hi FROM islands GROUP BY i, island),
            ranked AS (SELECT i, lo, hi, ROW_NUMBER() OVER (PARTITION BY i ORDER BY lo) AS n FROM runs)
       SELECT i, lo, hi FROM ranked WHERE n <= ?4`,
    ).bind(repoId, epoch, reqJson, limit);
  }
  return env.DB.prepare(
    `WITH req AS (SELECT key AS i, json_extract(value, '$[0]') AS doc, json_extract(value, '$[1]') AS start FROM json_each(?4)),
          held AS (SELECT DISTINCT req.i, v.rev
                     FROM req
                     CROSS JOIN fold_versions v
                       ON v.repo_id = ?1 AND v.epoch = ?2 AND v.doc = req.doc AND v.rev >= req.start
                      AND v.seq <= ?3 AND v.deleted_at IS NULL AND ${NEWEST("v")}),
          islands AS (SELECT i, rev, rev - ROW_NUMBER() OVER (PARTITION BY i ORDER BY rev) AS island FROM held),
          runs AS (SELECT i, MIN(rev) AS lo, MAX(rev) AS hi FROM islands GROUP BY i, island),
          ranked AS (SELECT i, lo, hi, ROW_NUMBER() OVER (PARTITION BY i ORDER BY lo) AS n FROM runs)
     SELECT i, lo, hi FROM ranked WHERE n <= ?5`,
  ).bind(repoId, epoch, at, reqJson, limit);
}

function absorbRuns(
  placer: RevisionPlacer,
  requests: ReadonlyArray<readonly [string, number]>,
  limit: number,
  rows: ReadonlyArray<Record<string, unknown>>,
): void {
  const byRequest = requests.map(() => [] as Array<[number, number]>);
  for (const row of rows) byRequest[row.i as number]!.push([row.lo as number, row.hi as number]);
  requests.forEach(([doc, from], index) => placer.absorbRuns(doc, from, limit, byRequest[index]!));
}

/**
 * Live revisions of a document at or above a floor with a body key, instruction flag and author `sameRevision`
 * does not tell apart (two authors differ only when both are strings): the first `limit` of each
 * request, lowest number first. Inlines bounded `v.state` (already read from disk for the WHERE predicates)
 * so confirming a match avoids unbatched 1-row `readForPlacement: bodies` round trips.
 */
function candidatesStatement(
  env: Env,
  repoId: string,
  epoch: number,
  at: number,
  useCurrent: boolean,
  requests: readonly CandidateRequest[],
  limit: number,
): SqlStatement {
  const reqJson = JSON.stringify(requests.map((r) => [r.doc, r.floor, r.bodyKey, r.author, r.instructions]));
  if (useCurrent) {
    return env.DB.prepare(
      `WITH req AS (SELECT key AS i, json_extract(value, '$[0]') AS doc, json_extract(value, '$[1]') AS floor,
                           json_extract(value, '$[2]') AS body, json_extract(value, '$[3]') AS author,
                           json_extract(value, '$[4]') AS instructions
                      FROM json_each(?3)),
            found AS (SELECT req.i, v.entity, v.entity_id, v.rev, v.state,
                             ROW_NUMBER() OVER (PARTITION BY req.i ORDER BY v.rev, v.ord) AS n
                        FROM req
                        CROSS JOIN fold_current v
                          ON v.repo_id = ?1 AND v.epoch = ?2 AND v.doc = req.doc AND v.body_key = req.body
                         AND v.rev >= req.floor AND v.doc IS NOT NULL AND v.deleted_at IS NULL
                       WHERE (json_type(v.state, '$.instructions') IS 'true') = req.instructions
                         AND (req.author IS NULL OR json_type(v.state, '$.author') IS NOT 'text'
                           OR json_extract(v.state, '$.author') = req.author)),
            limited AS (SELECT i, entity, entity_id, rev, n, state,
                               SUM(CASE WHEN length(state) <= ${CANDIDATE_INLINE_CHARS} THEN length(state) ELSE 0 END)
                                 OVER (ORDER BY i, n ROWS UNBOUNDED PRECEDING) AS state_bytes
                          FROM found WHERE n <= ?4)
       SELECT i, entity, entity_id, rev,
              CASE WHEN length(state) <= ${CANDIDATE_INLINE_CHARS} AND state_bytes <= ${CANDIDATE_INLINE_TOTAL_CHARS} THEN state END AS state
         FROM limited`,
    ).bind(repoId, epoch, reqJson, limit);
  }
  return env.DB.prepare(
    `WITH req AS (SELECT key AS i, json_extract(value, '$[0]') AS doc, json_extract(value, '$[1]') AS floor,
                         json_extract(value, '$[2]') AS body, json_extract(value, '$[3]') AS author,
                         json_extract(value, '$[4]') AS instructions
                    FROM json_each(?4)),
          found AS (SELECT req.i, v.entity, v.entity_id, v.rev, v.state,
                           ROW_NUMBER() OVER (PARTITION BY req.i ORDER BY v.rev, v.ord) AS n
                      FROM req
                      CROSS JOIN fold_versions v
                        ON v.repo_id = ?1 AND v.epoch = ?2 AND v.doc = req.doc AND v.body_key = req.body
                       AND v.rev >= req.floor AND v.seq <= ?3 AND v.deleted_at IS NULL AND ${NEWEST("v")}
                     WHERE (json_type(v.state, '$.instructions') IS 'true') = req.instructions
                       AND (req.author IS NULL OR json_type(v.state, '$.author') IS NOT 'text'
                         OR json_extract(v.state, '$.author') = req.author)),
          limited AS (SELECT i, entity, entity_id, rev, n, state,
                             SUM(CASE WHEN length(state) <= ${CANDIDATE_INLINE_CHARS} THEN length(state) ELSE 0 END)
                               OVER (ORDER BY i, n ROWS UNBOUNDED PRECEDING) AS state_bytes
                        FROM found WHERE n <= ?5)
     SELECT i, entity, entity_id, rev,
            CASE WHEN length(state) <= ${CANDIDATE_INLINE_CHARS} AND state_bytes <= ${CANDIDATE_INLINE_TOTAL_CHARS} THEN state END AS state
       FROM limited`,
  ).bind(repoId, epoch, at, reqJson, limit);
}

function absorbCandidates(
  placer: RevisionPlacer,
  requests: readonly CandidateRequest[],
  limit: number,
  rows: ReadonlyArray<Record<string, unknown>>,
): void {
  const byRequest = requests.map(() => [] as Array<{ key: string; rev: number }>);
  for (const row of rows) {
    const key = entityKey(row.entity as string, row.entity_id as string);
    byRequest[row.i as number]!.push({ key, rev: row.rev as number });
    if (typeof row.state === "string") {
      placer.absorbBody(key, JSON.parse(row.state) as Record<string, unknown>);
    }
  }
  requests.forEach((request, index) => placer.absorbCandidates(request, limit, byRequest[index]!));
}

/** One read a placement asked for, at the step's base mark. Returns whether `useCurrent` stayed valid. */
async function readForPlacement(
  env: Env,
  repoId: string,
  epoch: number,
  at: number,
  useCurrent: boolean,
  placer: RevisionPlacer,
  need: Exclude<PlacementNeed, { kind: "walk" }>,
): Promise<boolean> {
  const execVerified = async <T = Record<string, unknown>>(
    currentStmt: () => SqlStatement,
    versionsStmt: () => SqlStatement,
  ): Promise<{ rows: T[]; stillCurrent: boolean }> => {
    if (useCurrent) {
      const [res, headRes] = await env.DB.batch<Record<string, unknown>>([
        currentStmt(),
        env.DB.prepare(`SELECT seq FROM fold_current_head WHERE repo_id = ?1 AND epoch = ?2`).bind(repoId, epoch),
      ]);
      const headSeq = (headRes?.results[0] as { seq: number } | undefined)?.seq;
      if (headSeq === at) return { rows: (res?.results ?? []) as T[], stillCurrent: true };
    }
    const res = await versionsStmt().all<T>();
    return { rows: res.results, stillCurrent: false };
  };

  switch (need.kind) {
    case "runs": {
      if (at === 0) {
        absorbRuns(placer, [[need.doc, need.from]], RUNS_READ, []);
        return useCurrent;
      }
      const { rows, stillCurrent } = await execVerified(
        () => runsStatement(env, repoId, epoch, at, true, [[need.doc, need.from]], RUNS_READ),
        () => runsStatement(env, repoId, epoch, at, false, [[need.doc, need.from]], RUNS_READ),
      );
      absorbRuns(placer, [[need.doc, need.from]], RUNS_READ, rows);
      return stillCurrent;
    }
    case "candidates": {
      if (at === 0) {
        absorbCandidates(placer, [need.request], need.limit, []);
        return useCurrent;
      }
      const { rows, stillCurrent } = await execVerified(
        () => candidatesStatement(env, repoId, epoch, at, true, [need.request], need.limit),
        () => candidatesStatement(env, repoId, epoch, at, false, [need.request], need.limit),
      );
      absorbCandidates(placer, [need.request], need.limit, rows);
      return stillCurrent;
    }
    case "bodies": {
      const { rows, stillCurrent } = await execVerified<{ entity: string; entity_id: string; state: string }>(
        () =>
          env.DB.prepare(
            `SELECT v.entity, v.entity_id, v.state
               FROM json_each(?3) k
               CROSS JOIN fold_current v
                 ON v.repo_id = ?1 AND v.epoch = ?2 AND v.ord = k.value`,
          ).bind(repoId, epoch, JSON.stringify(need.keys.map(foldOrder))),
        () =>
          env.DB.prepare(
            `SELECT v.entity, v.entity_id, v.state
               FROM json_each(?4) k
               CROSS JOIN fold_versions v
                 ON v.repo_id = ?1 AND v.epoch = ?2 AND v.ord = k.value AND v.seq = ${NEWEST_OF_KEY}`,
          ).bind(repoId, epoch, at, JSON.stringify(need.keys.map(foldOrder))),
      );
      for (const row of rows) placer.absorbBody(entityKey(row.entity, row.entity_id), JSON.parse(row.state) as Record<string, unknown>);
      return stillCurrent;
    }
    case "version": {
      if (at === 0) {
        placer.absorbVersion(need.key, null);
        return useCurrent;
      }
      const { rows, stillCurrent } = await execVerified<{ version: number; deleted_at: number | null }>(
        () =>
          env.DB.prepare(
            `SELECT version, deleted_at FROM fold_current
              WHERE repo_id = ?1 AND epoch = ?2 AND ord = ?3`,
          ).bind(repoId, epoch, foldOrder(need.key)),
        () =>
          env.DB.prepare(
            `SELECT version, deleted_at FROM fold_versions
              WHERE repo_id = ?1 AND epoch = ?2 AND ord = ?4 AND seq <= ?3
              ORDER BY seq DESC LIMIT 1`,
          ).bind(repoId, epoch, at, foldOrder(need.key)),
      );
      const row = rows[0] ?? null;
      placer.absorbVersion(need.key, row ? { version: row.version, deletedAt: row.deleted_at } : null);
      return stillCurrent;
    }
  }
}

/**
 * What a request may still fold: operations, payload bytes and work (`foldRun`); a field absent is
 * no limit, which only a test asks for. `folded` is set once the request has folded anything, and
 * from then on a step that fits nothing folds nothing. A request that has done other work first
 * sets it itself, so its fold never takes it past its budget.
 */
export interface FoldBudget {
  remaining: number;
  bytes?: number;
  work?: number;
  /** Steps left, which is what bounds the STATEMENTS a request issues (`foldStepsPerRequest`). */
  steps?: number;
  folded?: boolean;
}

export interface AdvanceOptions {
  /** Spent as operations are folded; the advance stops when it runs out. */
  budget: FoldBudget;
  /** Already-loaded latest mark for `(repoId, epoch)`, skipping the initial `foldProgress` read. */
  initialMark?: Mark;
  /** Operations per step. {@link FOLD_STEP_OPS} unless a test needs another. */
  stepOps?: number;
  /** Payload bytes per step. {@link FOLD_STEP_BYTES} unless a test needs another. */
  stepBytes?: number;
  /** Work per step. {@link FOLD_STEP_WORK} unless a test needs another. */
  stepWork?: number;
  /** A step's placement reads and walk. {@link FOLD_STEP_READS} and {@link FOLD_STEP_WALK} unless a test needs others. */
  stepReads?: number;
  stepWalk?: number;
  /** Test seam: runs after a step has read its operations, before it reads what they fold onto. */
  afterRead?: () => Promise<void>;
  /** Test seam: runs after a step has folded its operations, before it writes. */
  beforeWrite?: () => Promise<void>;
}

/**
 * Fold this epoch's operations up to `target`, in steps, until it gets there or the budget
 * runs out, and answer the newest mark.
 *
 * `target` must be a seq the caller read from `repos.last_seq` (or a cutoff at or below
 * one): every operation at or below such a seq is already committed, because a push
 * reserves its seqs and writes its rows in one transaction. A step that reads fewer rows
 * than it asked for therefore ends AT the target, and the mark it writes claims nothing that
 * could still arrive.
 */
export async function advanceFold(
  env: Env,
  repoId: string,
  epoch: number,
  target: number,
  options: AdvanceOptions,
): Promise<Mark> {
  const stepOps = options.stepOps ?? FOLD_STEP_OPS;
  const stepBytes = options.stepBytes ?? FOLD_STEP_BYTES;
  const stepWork = options.stepWork ?? FOLD_STEP_WORK;
  const { budget } = options;
  let mark = options.initialMark ?? (await foldProgress(env, repoId, epoch));

  while (
    mark.seq < target &&
    budget.remaining > 0 &&
    (budget.bytes ?? 1) > 0 &&
    (budget.work ?? 1) > 0 &&
    (budget.steps ?? 1) > 0
  ) {
    const workCap = Math.min(stepWork, budget.work ?? Number.POSITIVE_INFINITY);
    // Every op costs at least `OP_NS` (before payload bytes, escapes, provenance or stored state),
    // so no prefix longer than `max(1, floor(workCap / OP_NS))` can ever fit `workCap`.
    const maxOpsByWork = Number.isFinite(workCap) ? Math.max(1, Math.floor(workCap / OP_NS)) : stepOps;
    const limit = Math.min(stepOps, budget.remaining, maxOpsByWork);
    const byteCap = Math.min(stepBytes, budget.bytes ?? Number.POSITIVE_INFINITY);
    const sqlByteCap = Number.isFinite(byteCap) ? byteCap : Number.MAX_SAFE_INTEGER;
    const sqlWorkCap = Number.isFinite(workCap) ? workCap : Number.MAX_SAFE_INTEGER;
    /**
     * At most `limit` operations, no more payload than `byteCap`, and no more self-work than
     * `workCap` — the first always, so a single operation larger than the budget still moves the
     * fold on. Rows past either cap come back with a NULL payload (`ops.payload` is NOT NULL),
     * trimming ops that could never fit BEFORE `foldRun` sizes their entities.
     */
    const read = await env.DB.prepare(
      `SELECT seq, op_id, entity, entity_id, verb, base_version, actor, created_at, server_ts, schema_version, bytes, escapes, fields,
              CASE WHEN n = 1 OR (spent - bytes < ?5 AND work_spent <= ?7) THEN payload END AS payload
         FROM (SELECT *,
                      SUM(bytes) OVER (ORDER BY seq ROWS UNBOUNDED PRECEDING) AS spent,
                      SUM(${OP_NS} + ${OP_BYTE_NS} * bytes + ${OP_ESCAPE_NS} * escapes + ${OP_FIELD_NS} * fields)
                        OVER (ORDER BY seq ROWS UNBOUNDED PRECEDING) AS work_spent,
                      ROW_NUMBER() OVER (ORDER BY seq) AS n
                 FROM (SELECT seq, op_id, entity, entity_id, verb, base_version, actor, created_at, server_ts,
                              schema_version, payload, length(CAST(payload AS BLOB)) AS bytes,
                              ${ESCAPES("payload")} AS escapes,
                              CASE WHEN verb = 'create' THEN 0 ELSE (SELECT COUNT(*) FROM json_each(payload)) END AS fields
                         FROM ops
                        WHERE repo_id = ?1 AND epoch = ?2 AND seq > ?3 AND seq <= ?4
                        ORDER BY seq
                        LIMIT ?6))
        ORDER BY seq`,
    )
      .bind(repoId, epoch, mark.seq, target, sqlByteCap, limit, sqlWorkCap)
      .all<Omit<StepRow, "payload"> & { payload: string | null }>();

    const cut = read.results.findIndex((row) => row.payload === null);
    const rows = (cut >= 0 ? read.results.slice(0, cut) : read.results) as StepRow[];
    if (budget.folded === true && rows.length > 0) {
      const first = rows[0]!;
      const minFirstWork = OP_NS + OP_BYTE_NS * first.bytes + OP_ESCAPE_NS * first.escapes + OP_FIELD_NS * first.fields;
      if (minFirstWork > workCap) break;
    }
    const end = cut >= 0 || read.results.length === limit ? rows[rows.length - 1]!.seq : target;

    await options.afterRead?.();
    const run = await foldRun(env, repoId, epoch, mark, rows, end, {
      work: workCap,
      reads: options.stepReads ?? FOLD_STEP_READS,
      walk: options.stepWalk ?? FOLD_STEP_WALK,
      mayBeEmpty: budget.folded === true,
    });
    if (run.folded === 0 && rows.length > 0) break;

    await options.beforeWrite?.();

    const writeStmts = writeMarkBatch(env, repoId, epoch, mark.seq, run.fold, run.changed, run.mark, run.keyOf);
    const writeResults = await env.DB.batch<{ seq?: number }>(writeStmts);
    // The second-to-last statement is `INSERT INTO fold_current_head ... RETURNING seq`: it returns
    // `run.mark.seq` iff `fold_current_head` now equals `run.mark.seq` (not behind a concurrent step).
    const headSeq = writeResults[writeResults.length - 2]?.results[0]?.seq;
    budget.folded = true;
    if (budget.steps !== undefined) budget.steps -= 1;
    budget.remaining -= run.folded;
    if (budget.bytes !== undefined) budget.bytes -= rows.slice(0, run.folded).reduce((sum, row) => sum + row.bytes, 0);
    if (budget.work !== undefined) budget.work -= run.work;
    mark = { ...run.mark, isCurrent: headSeq === run.mark.seq };
  }
  return mark;
}

/** A state this large is written in a statement of its own, never packed (`writeVersions`). */
const ALONE_CHARS = 64 * 1024;

const FOLD_CURRENT_UPSERT = `ON CONFLICT (repo_id, epoch, ord) DO UPDATE SET
  seq = excluded.seq,
  entity = excluded.entity,
  entity_id = excluded.entity_id,
  version = excluded.version,
  deleted_at = excluded.deleted_at,
  last_seq = excluded.last_seq,
  superseded = excluded.superseded,
  state = excluded.state,
  field_writes = excluded.field_writes,
  created_seq = excluded.created_seq,
  created_at = excluded.created_at,
  created_by = excluded.created_by,
  stage_order = excluded.stage_order,
  doc = excluded.doc,
  rev = excluded.rev,
  body_key = excluded.body_key
WHERE excluded.seq > fold_current.seq`;

/**
 * The versions a step wrote, packed into as few statements as the size of a bound value
 * allows, updating both `fold_versions` (immutable history) and `fold_current` (head pointer)
 * in the same atomic transaction.
 */
function writeVersions(
  env: Env,
  repoId: string,
  epoch: number,
  fold: ReadonlyMap<string, FoldedEntity>,
  changed: ReadonlyMap<string, number>,
  keyOf: (body: unknown) => string | null = bodyKey,
): SqlStatement[] {
  const statements: SqlStatement[] = [];
  let packed: string[] = [];
  let bytes = 0;
  const flush = () => {
    if (packed.length === 0) return;
    const jsonArray = `[${packed.join(",")}]`;
    statements.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO fold_versions
           (repo_id, epoch, ord, seq, entity, entity_id, version, deleted_at, last_seq, superseded,
            state, field_writes, created_seq, created_at, created_by, stage_order, doc, rev, body_key)
         SELECT ?1, ?2, json_extract(value, '$.o'), json_extract(value, '$.s'),
                json_extract(value, '$.e'), json_extract(value, '$.i'), json_extract(value, '$.v'),
                json_extract(value, '$.d'), json_extract(value, '$.l'), json_extract(value, '$.u'),
                json_extract(value, '$.st'), json_extract(value, '$.fw'), json_extract(value, '$.cs'),
                json_extract(value, '$.ca'), json_extract(value, '$.cb'), json_extract(value, '$.so'),
                json_extract(value, '$.dc'), json_extract(value, '$.rv'), json_extract(value, '$.bk')
           FROM json_each(?3)`,
      ).bind(repoId, epoch, jsonArray),
      env.DB.prepare(
        `INSERT INTO fold_current
           (repo_id, epoch, ord, seq, entity, entity_id, version, deleted_at, last_seq, superseded,
            state, field_writes, created_seq, created_at, created_by, stage_order, doc, rev, body_key)
         SELECT ?1, ?2, json_extract(value, '$.o'), json_extract(value, '$.s'),
                json_extract(value, '$.e'), json_extract(value, '$.i'), json_extract(value, '$.v'),
                json_extract(value, '$.d'), json_extract(value, '$.l'), json_extract(value, '$.u'),
                json_extract(value, '$.st'), json_extract(value, '$.fw'), json_extract(value, '$.cs'),
                json_extract(value, '$.ca'), json_extract(value, '$.cb'), json_extract(value, '$.so'),
                json_extract(value, '$.dc'), json_extract(value, '$.rv'), json_extract(value, '$.bk')
           FROM json_each(?3)
          WHERE true
         ${FOLD_CURRENT_UPSERT}`,
      ).bind(repoId, epoch, jsonArray),
    );
    packed = [];
    bytes = 0;
  };
  for (const [key, seq] of changed) {
    const entry = fold.get(key)!;
    const slot = revisionSlot(entry.entity, entry.entityId);
    const body = slot ? keyOf(entry.state.body) : null;
    const state = JSON.stringify(entry.state);
    const fieldWrites = JSON.stringify(entry.fieldWrites);
    const ord = foldOrder(key);
    const superseded = entry.superseded ? 1 : 0;
    const stageOrder = claimSeq(entry) ?? 0;
    const item =
      state.length + fieldWrites.length > ALONE_CHARS
        ? null
        : JSON.stringify({
            o: ord,
            s: seq,
            e: entry.entity,
            i: entry.entityId,
            v: entry.version,
            d: entry.deletedAt,
            l: entry.lastSeq,
            u: superseded,
            st: state,
            fw: fieldWrites,
            cs: entry.createdSeq,
            ca: entry.createdAt ?? null,
            cb: entry.createdBy ?? null,
            so: stageOrder,
            dc: slot?.doc ?? null,
            rv: slot?.rev ?? null,
            bk: body,
          });
    // In bytes: a state's text is not escaped past ASCII, so a character can be three of them.
    const size = item === null ? Number.POSITIVE_INFINITY : utf8Bytes(item);
    if (size > FOLD_WRITE_BYTES) {
      const bindArgs = [
        repoId,
        epoch,
        ord,
        seq,
        entry.entity,
        entry.entityId,
        entry.version,
        entry.deletedAt,
        entry.lastSeq,
        superseded,
        state,
        fieldWrites,
        entry.createdSeq,
        entry.createdAt ?? null,
        entry.createdBy ?? null,
        stageOrder,
        slot?.doc ?? null,
        slot?.rev ?? null,
        body,
      ];
      statements.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO fold_versions
             (repo_id, epoch, ord, seq, entity, entity_id, version, deleted_at, last_seq, superseded,
              state, field_writes, created_seq, created_at, created_by, stage_order, doc, rev, body_key)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)`,
        ).bind(...bindArgs),
        env.DB.prepare(
          `INSERT INTO fold_current
             (repo_id, epoch, ord, seq, entity, entity_id, version, deleted_at, last_seq, superseded,
              state, field_writes, created_seq, created_at, created_by, stage_order, doc, rev, body_key)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
           ${FOLD_CURRENT_UPSERT}`,
        ).bind(...bindArgs),
      );
      continue;
    }
    if (bytes > 0 && bytes + size > FOLD_WRITE_BYTES) flush();
    packed.push(item!);
    bytes += size;
  }
  flush();
  return statements;
}

/**
 * Atomic write batch for a fold mark: clears any orphaned `fold_current` rows when starting from
 * an empty `fold_marks`, writes `fold_versions` + `fold_current`, advances `fold_current_head`,
 * and records the mark in `fold_marks`.
 */
function writeMarkBatch(
  env: Env,
  repoId: string,
  epoch: number,
  baseSeq: number,
  fold: ReadonlyMap<string, FoldedEntity>,
  changed: ReadonlyMap<string, number>,
  mark: Mark,
  keyOf: (body: unknown) => string | null = bodyKey,
): SqlStatement[] {
  const statements: SqlStatement[] = [];
  if (baseSeq === 0) {
    statements.push(
      env.DB.prepare(
        `DELETE FROM fold_current
          WHERE repo_id = ?1 AND epoch = ?2
            AND NOT EXISTS (SELECT 1 FROM fold_marks WHERE repo_id = ?1 AND epoch = ?2)`,
      ).bind(repoId, epoch),
      env.DB.prepare(
        `DELETE FROM fold_current_head
          WHERE repo_id = ?1 AND epoch = ?2
            AND NOT EXISTS (SELECT 1 FROM fold_marks WHERE repo_id = ?1 AND epoch = ?2)`,
      ).bind(repoId, epoch),
    );
  }
  statements.push(...writeVersions(env, repoId, epoch, fold, changed, keyOf));
  statements.push(
    env.DB.prepare(
      `INSERT INTO fold_current_head (repo_id, epoch, seq) VALUES (?1, ?2, ?3)
       ON CONFLICT (repo_id, epoch) DO UPDATE SET seq = excluded.seq
        WHERE excluded.seq >= fold_current_head.seq
       RETURNING seq`,
    ).bind(repoId, epoch, mark.seq),
    env.DB.prepare(
      `INSERT OR IGNORE INTO fold_marks (repo_id, epoch, seq, op_count, schema_version, kinds)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    ).bind(repoId, epoch, mark.seq, mark.opCount, mark.schemaVersion, JSON.stringify(mark.kinds)),
  );
  return statements;
}

/**
 * Advance the fold towards `cutoff` by this request's budget, and refuse unless it got there:
 * unless no operation at or below the cutoff is left unfolded. What is then left to read at the
 * cutoff is at most the step a concurrent request's advance carried past it, which `pinMark` and
 * `foldedPage` fold on top of the mark below.
 *
 * Refusing short of the cutoff, rather than folding the last step inside the read as well, is
 * what bounds a request to ONE budget of folding: a request that folded a step here and another
 * on top of it measured 12 ms of isolate time on workerd, past the free plan's 10.
 *
 * Every route that must read the fold at a cutoff calls this BEFORE it changes anything, so
 * a refusal leaves nothing behind but the fold's own progress.
 */
export async function reachFold(
  env: Env,
  repoId: string,
  epoch: number,
  cutoff: number,
  options: AdvanceOptions,
): Promise<Mark> {
  const mark = await advanceFold(env, repoId, epoch, cutoff, options);
  if (mark.seq >= cutoff) return mark;
  // The budget ran out exactly where the operations did, short of a gap in seq: nothing is left.
  const left = await env.DB.prepare(
    `SELECT seq FROM ops WHERE repo_id = ?1 AND epoch = ?2 AND seq > ?3 AND seq <= ?4 LIMIT 1`,
  )
    .bind(repoId, epoch, mark.seq, cutoff)
    .first<{ seq: number }>();
  if (left) throw foldBehind(mark.seq, cutoff);
  return mark;
}

/**
 * The fold has not reached a cutoff this request needs, and this request's budget did not
 * get it there.
 *
 * `unavailable` because it is retryable in every released client and nothing was changed.
 * Every request that meets it has already moved the fold on by its budget, so asking again
 * finishes the job: `foldedSeq` is how far the fold has got and `cutoffSeq` how far it has
 * to go, and a caller that sees `foldedSeq` climbing between attempts knows it is being
 * served, not stalled.
 *
 * And it says how soon to ask: {@link FOLD_RETRY_MS} in `retryAfterMs`, because the wait is pure
 * latency — nothing here is overloaded, the work is simply not finished — and a second of it per
 * refusal is what made a backup of a large unfolded log take three quarters of an hour. The
 * `Retry-After: 1` header stays as the floor for any caller that reads only headers.
 */
export function foldBehind(foldedSeq: number, cutoffSeq: number): SyncError {
  return new SyncError(
    "unavailable",
    `the service is still folding this repository's log: it has reached seq ${foldedSeq} of ` +
      `${cutoffSeq}. Every request moves it on; ask again.`,
    { foldedSeq, cutoffSeq, retryAfterMs: FOLD_RETRY_MS },
    { "retry-after": "1" },
  );
}

/**
 * The fold at `cutoff`, as the newest mark S at or below it plus the operations in
 * `(S, cutoff]` folded on top. The caller must have advanced the fold to the cutoff: past
 * the newest mark the tail is unbounded, and this refuses rather than folding it.
 */
async function foldAt(
  env: Env,
  repoId: string,
  epoch: number,
  cutoff: number,
  knownMark?: Mark,
): Promise<{
  base: Mark;
  fold: Map<string, FoldedEntity>;
  changed: Map<string, number>;
  created: Set<string>;
  mark: Mark;
}> {
  const base =
    knownMark && knownMark.seq === cutoff
      ? knownMark
      : await markAtOrBelow(env, repoId, epoch, cutoff);
  if (base.seq === cutoff) return { base, fold: new Map(), changed: new Map(), created: new Set(), mark: base };
  // Sized first, so a tail past the checkpoint is refused before any of it is read.
  const size = await env.DB.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS bytes
       FROM (SELECT length(CAST(payload AS BLOB)) AS bytes FROM ops
              WHERE repo_id = ?1 AND epoch = ?2 AND seq > ?3 AND seq <= ?4
              LIMIT ?5)`,
  )
    .bind(repoId, epoch, base.seq, cutoff, FOLD_STEP_OPS + 1)
    .first<{ n: number; bytes: number }>();
  if ((size?.n ?? 0) > FOLD_STEP_OPS || (size?.bytes ?? 0) > TAIL_BYTES) {
    assertWritable(env);
    throw foldBehind(base.seq, cutoff);
  }
  const read = await env.DB.prepare(
    `SELECT seq, op_id, entity, entity_id, verb, base_version, payload, actor, created_at, server_ts, schema_version,
            length(CAST(payload AS BLOB)) AS bytes, ${ESCAPES("payload")} AS escapes,
            CASE WHEN verb = 'create' THEN 0 ELSE (SELECT COUNT(*) FROM json_each(payload)) END AS fields
       FROM ops
      WHERE repo_id = ?1 AND epoch = ?2 AND seq > ?3 AND seq <= ?4
      ORDER BY seq`,
  )
    .bind(repoId, epoch, base.seq, cutoff)
    .all<StepRow>();
  // Whole: the tail is part of a step some request already fitted to its budget.
  const run = await foldRun(env, repoId, epoch, base, read.results, cutoff, {
    work: FOLD_STEP_WORK, reads: FOLD_STEP_READS, walk: FOLD_STEP_WALK, mayBeEmpty: false,
  });
  if (run.folded < read.results.length) {
    // A historical snapshot cursor may need more than one step. Never save partial
    // progress or promise that another request can advance it during a freeze.
    assertWritable(env);
    if (run.folded > 0) {
      await env.DB.batch(writeMarkBatch(env, repoId, epoch, base.seq, run.fold, run.changed, run.mark, run.keyOf));
    }
    throw foldBehind(run.mark.seq, cutoff);
  }
  return { base, fold: run.fold, changed: run.changed, created: run.created, mark: run.mark };
}

/**
 * Make `cutoff` a mark, and answer the fold's counts there: what a backup taken at it records.
 */
export async function pinMark(
  env: Env,
  repoId: string,
  epoch: number,
  cutoff: number,
  knownMark?: Mark,
): Promise<Mark> {
  if (knownMark && knownMark.seq === cutoff) return knownMark;
  const at = await foldAt(env, repoId, epoch, cutoff, knownMark);
  if (at.base.seq === cutoff) return at.mark;
  const writeResults = await env.DB.batch<{ seq?: number }>(
    writeMarkBatch(env, repoId, epoch, at.base.seq, at.fold, at.changed, at.mark),
  );
  const headSeq = writeResults[writeResults.length - 2]?.results[0]?.seq;
  return { ...at.mark, isCurrent: headSeq === at.mark.seq };
}

function restorePageOnCurrentStatement(
  env: Env,
  repoId: string,
  epoch: number,
  afterOrd: string,
  limit: number,
  maxBytes: number,
  maxWork: number,
  atLeastOne: boolean,
): SqlStatement {
  const sqlMaxBytes = Number.isFinite(maxBytes) ? maxBytes : Number.MAX_SAFE_INTEGER;
  const sqlMaxWork = Number.isFinite(maxWork) ? maxWork : Number.MAX_SAFE_INTEGER;
  return env.DB.prepare(
    `SELECT ord, seq, entity, entity_id, version, deleted_at, last_seq, superseded,
            CASE WHEN (?7 = 1 AND n = 1) OR (bytes_spent <= ?5 AND work_spent <= ?6) THEN state END AS state,
            CASE WHEN (?7 = 1 AND n = 1) OR (bytes_spent <= ?5 AND work_spent <= ?6) THEN field_writes END AS field_writes,
            created_seq, created_at, created_by
       FROM (SELECT *,
                    SUM(size) OVER (ORDER BY stage_order, ord ROWS UNBOUNDED PRECEDING) AS bytes_spent,
                    SUM(${OP_BYTE_NS} * size + ${OP_ESCAPE_NS} * escapes)
                      OVER (ORDER BY stage_order, ord ROWS UNBOUNDED PRECEDING) AS work_spent,
                    ROW_NUMBER() OVER (ORDER BY stage_order, ord) AS n
               FROM (SELECT v.ord, v.seq, v.entity, v.entity_id, v.version, v.deleted_at, v.last_seq, v.superseded,
                            v.state, v.field_writes, v.created_seq, v.created_at, v.created_by,
                            length(CAST(v.state AS BLOB)) AS size,
                            ${ESCAPES("v.state")} AS escapes,
                            v.stage_order
                       FROM fold_current v
                      WHERE v.repo_id = ?1 AND v.epoch = ?2
                        AND (v.stage_order, v.ord) > (
                          COALESCE((SELECT stage_order FROM fold_current WHERE repo_id = ?1 AND epoch = ?2 AND ord = ?3), -1),
                          ?3
                        )
                      ORDER BY v.stage_order, v.ord
                      LIMIT ?4))
      ORDER BY stage_order, ord`,
  ).bind(repoId, epoch, afterOrd, limit, sqlMaxBytes, sqlMaxWork, atLeastOne ? 1 : 0);
}

function parseRestoreCurrentRows(
  rows: ReadonlyArray<Omit<VersionRow, "state" | "field_writes"> & { state: string | null; field_writes: string | null }>,
): FoldedEntity[] {
  const cut = rows.findIndex((row) => row.state === null);
  const within = (cut >= 0 ? rows.slice(0, cut) : rows) as VersionRow[];
  return within.map(fromRow);
}

/**
 * Single-RTT atomic head path for `restorePage`: checks the mark, verifies `afterKey` (when set),
 * and reads the bounded page directly from `fold_current` in one transaction. Returns `null` when
 * `cutoff` is not the live `fold_current` head (caller falls back to `reachFold` + `restorePage`).
 */
export async function restorePageHeadFast(
  env: Env,
  repoId: string,
  epoch: number,
  cutoff: number,
  afterKey: string | null,
  limit: number,
  maxBytes: number = PAGE_BYTES,
  room: { work?: number; atLeastOne?: boolean } = {},
): Promise<FoldedEntity[] | null> {
  if (cutoff <= 0) return null;
  const afterOrd = afterKey === null ? "" : foldOrder(afterKey);
  const statements: SqlStatement[] = [
    markAtOrBelowStatement(env, repoId, epoch, cutoff),
    restorePageOnCurrentStatement(
      env,
      repoId,
      epoch,
      afterOrd,
      limit,
      maxBytes,
      room.work ?? RESTORE_PAGE_WORK,
      room.atLeastOne !== false,
    ),
  ];
  if (afterKey !== null) {
    statements.push(
      env.DB.prepare(
        `SELECT stage_order FROM fold_current WHERE repo_id = ?1 AND epoch = ?2 AND ord = ?3`,
      ).bind(repoId, epoch, afterOrd),
    );
  }
  const results = await env.DB.batch<Record<string, unknown>>(statements);
  const mark = parseMarkRow(results[0]?.results[0] as MarkRow | undefined);
  if (mark.seq !== cutoff || mark.isCurrent !== true) return null;
  if (afterKey !== null && (results[2]?.results.length ?? 0) === 0) {
    throw new SyncError("conflict", "the restore staged an entity the backup it is restoring does not hold");
  }
  return parseRestoreCurrentRows(
    results[1]!.results as unknown as Array<
      Omit<VersionRow, "state" | "field_writes"> & { state: string | null; field_writes: string | null }
    >,
  );
}

/**
 * The fold at the mark `cutoff`, the page of entities a restore stages next: in stage order —
 * `claimSeq`, then key, which is `restoreOrder` in `backups.ts` — after `afterKey`, the entity
 * the last turn staged (or from the start, given null). At most `limit` of them, no more than
 * `maxBytes` of their state, which is what a restore writes, and no more than `room.work` of
 * estimated isolate time to read and stage them (`fold-work.ts`) — always at least one, unless
 * `room.atLeastOne` is false.
 */
export async function restorePage(
  env: Env,
  repoId: string,
  epoch: number,
  cutoff: number,
  afterKey: string | null,
  limit: number,
  maxBytes: number = PAGE_BYTES,
  room: { work?: number; atLeastOne?: boolean; knownMark?: Mark } = {},
): Promise<FoldedEntity[]> {
  if (!room.knownMark && cutoff > 0) {
    const fast = await restorePageHeadFast(env, repoId, epoch, cutoff, afterKey, limit, maxBytes, room);
    if (fast !== null) return fast;
  }
  const base =
    room.knownMark && room.knownMark.seq === cutoff
      ? room.knownMark
      : await markAtOrBelow(env, repoId, epoch, cutoff);
  if (base.seq !== cutoff) throw foldBehind(base.seq, cutoff);

  if (base.isCurrent === true) {
    const afterOrd = afterKey === null ? "" : foldOrder(afterKey);
    const statements: SqlStatement[] = [
      env.DB.prepare(`SELECT seq FROM fold_current_head WHERE repo_id = ?1 AND epoch = ?2`).bind(repoId, epoch),
      restorePageOnCurrentStatement(
        env,
        repoId,
        epoch,
        afterOrd,
        limit,
        maxBytes,
        room.work ?? RESTORE_PAGE_WORK,
        room.atLeastOne !== false,
      ),
    ];
    if (afterKey !== null) {
      statements.push(
        env.DB.prepare(
          `SELECT stage_order FROM fold_current WHERE repo_id = ?1 AND epoch = ?2 AND ord = ?3`,
        ).bind(repoId, epoch, afterOrd),
      );
    }
    const results = await env.DB.batch<Record<string, unknown>>(statements);
    const headSeq = (results[0]?.results[0] as { seq: number } | undefined)?.seq;
    if (headSeq === cutoff) {
      if (afterKey !== null && (results[2]?.results.length ?? 0) === 0) {
        throw new SyncError("conflict", "the restore staged an entity the backup it is restoring does not hold");
      }
      return parseRestoreCurrentRows(
        results[1]!.results as unknown as Array<
          Omit<VersionRow, "state" | "field_writes"> & { state: string | null; field_writes: string | null }
        >,
      );
    }
  }

  let position: [number, string] = [-1, ""];
  if (afterKey !== null) {
    const ord = foldOrder(afterKey);
    const staged = await env.DB.prepare(
      `SELECT stage_order FROM fold_versions
        WHERE repo_id = ?1 AND epoch = ?2 AND ord = ?3 AND seq <= ?4
        ORDER BY seq DESC LIMIT 1`,
    )
      .bind(repoId, epoch, ord, cutoff)
      .first<{ stage_order: number }>();
    if (!staged) {
      throw new SyncError("conflict", "the restore staged an entity the backup it is restoring does not hold");
    }
    position = [staged.stage_order, ord];
  }

  const listed = (
    await env.DB.prepare(
      `SELECT v.ord, v.seq, length(CAST(v.state AS BLOB)) AS size, ${ESCAPES("v.state")} AS escapes
         FROM fold_versions v
        WHERE v.repo_id = ?1 AND v.epoch = ?2 AND (v.stage_order, v.ord) > (?3, ?4) AND v.seq <= ?5
          AND NOT EXISTS (SELECT 1 FROM fold_versions w
                           WHERE w.repo_id = ?1 AND w.epoch = ?2 AND w.ord = v.ord AND w.seq > v.seq AND w.seq <= ?5)
        ORDER BY v.stage_order, v.ord
        LIMIT ?6`,
    )
      .bind(repoId, epoch, position[0], position[1], cutoff, limit)
      .all<{ ord: string; seq: number; size: number; escapes: number }>()
  ).results;

  const maxWork = room.work ?? RESTORE_PAGE_WORK;
  const page: Array<{ ord: string; seq: number }> = [];
  let bytes = 0;
  let work = 0;
  for (const row of listed) {
    const cost = stageWork(row.size, row.escapes);
    if ((page.length > 0 || room.atLeastOne === false) && (bytes + row.size > maxBytes || work + cost > maxWork)) break;
    page.push(row);
    bytes += row.size;
    work += cost;
  }
  if (page.length === 0) return [];

  const read = await env.DB.prepare(
    `SELECT ${VERSION_COLUMNS}
       FROM json_each(?3) k
      CROSS JOIN fold_versions v
         ON v.repo_id = ?1 AND v.epoch = ?2
        AND v.ord = json_extract(k.value, '$[0]') AND v.seq = json_extract(k.value, '$[1]')`,
  )
    .bind(repoId, epoch, JSON.stringify(page.map((row) => [row.ord, row.seq])))
    .all<VersionRow>();
  const byOrd = new Map(read.results.map((row) => [row.ord, fromRow(row)]));
  return page.map((row) => byOrd.get(row.ord)!);
}

/** Estimated isolate time to read an entity of this stored size and stage it as an operation. */
export function stageWork(size: number, escapes: number): number {
  return parseWork(size, escapes) + writeWork(size, escapes);
}

/** The fold's counts at `cutoff`: what a backup taken there records. */
export async function foldSummary(env: Env, repoId: string, epoch: number, cutoff: number): Promise<Mark> {
  return (await foldAt(env, repoId, epoch, cutoff)).mark;
}

export interface FoldPage {
  /** In snapshot order, after the key asked for. */
  entities: FoldedEntity[];
  hasMore: boolean;
  /** True when the next entity did not fit the room given and none was served (`atLeastOne: false`). */
  deferred: boolean;
  /** Every entity kind the fold holds at the cutoff — the WHOLE fold, not this page. */
  kinds: string[];
}

function foldedPageOnCurrentStatement(
  env: Env,
  repoId: string,
  epoch: number,
  afterOrd: string,
  limit: number,
  maxBytes: number,
  maxWork: number,
  atLeastOne: boolean,
): SqlStatement {
  const sqlMaxBytes = Number.isFinite(maxBytes) ? maxBytes : Number.MAX_SAFE_INTEGER;
  const sqlMaxWork = Number.isFinite(maxWork) ? maxWork : Number.MAX_SAFE_INTEGER;
  return env.DB.prepare(
    `SELECT ord, seq, entity, entity_id, version, deleted_at, last_seq, superseded,
            CASE WHEN (?7 = 1 AND n = 1) OR (bytes_spent <= ?4 AND work_spent <= ?5) THEN state END AS state,
            CASE WHEN (?7 = 1 AND n = 1) OR (bytes_spent <= ?4 AND work_spent <= ?5) THEN field_writes END AS field_writes,
            created_seq, created_at, created_by
       FROM (SELECT *,
                    SUM(size) OVER (ORDER BY ord ROWS UNBOUNDED PRECEDING) AS bytes_spent,
                    SUM(${ENTITY_NS} + ${2 * PARSE_NS_PER_BYTE} * size + ${2 * PARSE_NS_PER_ESCAPE} * escapes)
                      OVER (ORDER BY ord ROWS UNBOUNDED PRECEDING) AS work_spent,
                    ROW_NUMBER() OVER (ORDER BY ord) AS n
               FROM (SELECT ord, seq, entity, entity_id, version, deleted_at, last_seq, superseded,
                            state, field_writes, created_seq, created_at, created_by,
                            length(CAST(state AS BLOB)) + length(CAST(field_writes AS BLOB)) AS size,
                            ${ESCAPES("state")} + ${ESCAPES("field_writes")} AS escapes
                       FROM fold_current
                      WHERE repo_id = ?1 AND epoch = ?2 AND ord > ?3
                      ORDER BY ord
                      LIMIT ?6))
      ORDER BY ord`,
  ).bind(repoId, epoch, afterOrd, sqlMaxBytes, sqlMaxWork, limit + 1, atLeastOne ? 1 : 0);
}

function parseFoldCurrentPage(
  rows: ReadonlyArray<Omit<VersionRow, "state" | "field_writes"> & { state: string | null; field_writes: string | null }>,
  limit: number,
  mark: Mark,
): FoldPage {
  const cut = rows.findIndex((row) => row.state === null);
  const within = (cut >= 0 ? rows.slice(0, cut) : rows) as VersionRow[];
  const page = within.slice(0, limit);
  return {
    entities: page.map(fromRow),
    hasMore: page.length < rows.length,
    deferred: page.length === 0 && rows.length > 0,
    kinds: Object.keys(mark.kinds),
  };
}

/**
 * Single-RTT atomic head path for `GET /snapshot`: reads the mark, the bounded `fold_current`
 * page, and (when `includeRestoredAt`) the restore timestamp in one transaction. Returns `null`
 * if `cutoff` is not the live `fold_current` head so the caller falls back to `reachFold`/`foldedPage`.
 */
export async function snapshotHeadFast(
  env: Env,
  repoId: string,
  epoch: number,
  cutoff: number,
  afterKey: string,
  limit: number,
  maxBytes: number = PAGE_BYTES,
  room: { work?: number; atLeastOne?: boolean } = {},
  includeRestoredAt = false,
): Promise<{ page: FoldPage; restoredAt: number | null } | null> {
  if (cutoff <= 0) return null;
  const statements: SqlStatement[] = [
    markAtOrBelowStatement(env, repoId, epoch, cutoff),
    foldedPageOnCurrentStatement(
      env,
      repoId,
      epoch,
      foldOrder(afterKey),
      limit,
      maxBytes,
      room.work ?? PAGE_WORK,
      room.atLeastOne !== false,
    ),
  ];
  if (includeRestoredAt) {
    statements.push(
      env.DB.prepare(
        `SELECT committed_at FROM restores
          WHERE repo_id = ?1 AND to_epoch = ?2 AND status = 'committed'
          ORDER BY committed_at DESC LIMIT 1`,
      ).bind(repoId, epoch),
    );
  }
  const results = await env.DB.batch<Record<string, unknown>>(statements);
  const mark = parseMarkRow(results[0]?.results[0] as MarkRow | undefined);
  if (mark.seq !== cutoff || mark.isCurrent !== true) return null;
  const page = parseFoldCurrentPage(
    results[1]!.results as unknown as Array<
      Omit<VersionRow, "state" | "field_writes"> & { state: string | null; field_writes: string | null }
    >,
    limit,
    mark,
  );
  const restoredAt = includeRestoredAt
    ? ((results[2]?.results[0] as { committed_at: number | null } | undefined)?.committed_at ?? null)
    : null;
  return { page, restoredAt };
}

/**
 * The fold at `cutoff`, the page of entities whose keys follow `afterKey`: at most `limit` of
 * them, no more than `maxBytes` of their stored state, and no more than `room.work` of estimated
 * isolate time to read and serialize them (`serveWork`, `fold-work.ts`) — always at least one,
 * unless `room.atLeastOne` is false, when a first entity that does not fit is `deferred`.
 */
export async function foldedPage(
  env: Env,
  repoId: string,
  epoch: number,
  cutoff: number,
  afterKey: string,
  limit: number,
  maxBytes: number = PAGE_BYTES,
  room: { work?: number; atLeastOne?: boolean; knownMark?: Mark } = {},
): Promise<FoldPage> {
  const at = await foldAt(env, repoId, epoch, cutoff, room.knownMark);
  const after = foldOrder(afterKey);

  if (at.base.seq === cutoff && at.base.isCurrent === true) {
    const [headRes, pageRes] = await env.DB.batch<Record<string, unknown>>([
      env.DB.prepare(`SELECT seq FROM fold_current_head WHERE repo_id = ?1 AND epoch = ?2`).bind(repoId, epoch),
      foldedPageOnCurrentStatement(
        env,
        repoId,
        epoch,
        after,
        limit,
        maxBytes,
        room.work ?? PAGE_WORK,
        room.atLeastOne !== false,
      ),
    ]);
    const headSeq = (headRes?.results[0] as { seq: number } | undefined)?.seq;
    if (headSeq === cutoff) {
      return parseFoldCurrentPage(
        pageRes!.results as unknown as Array<
          Omit<VersionRow, "state" | "field_writes"> & { state: string | null; field_writes: string | null }
        >,
        limit,
        at.mark,
      );
    }
  }

  // The first `limit + 1` entities that existed at S, after the key, and how large each is —
  // measured in SQLite, so an oversized page is cut before it is read. An entity the tail
  // creates can only fall among them or after the last of them, so these and the tail's
  // together hold the first `limit + 1` entities at the cutoff.
  const listed =
    at.base.opCount === 0
      ? []
      : (
          await env.DB.prepare(
            `SELECT m.ord, m.at, v.entity, v.entity_id,
                    length(CAST(v.state AS BLOB)) + length(CAST(v.field_writes AS BLOB)) AS size,
                    ${ESCAPES("v.state")} + ${ESCAPES("v.field_writes")} AS escapes
               FROM (SELECT ord, MAX(seq) AS at FROM fold_versions
                      WHERE repo_id = ?1 AND epoch = ?2 AND ord > ?3 AND seq <= ?4
                      GROUP BY ord ORDER BY ord LIMIT ?5) m
              CROSS JOIN fold_versions v
                 ON v.repo_id = ?1 AND v.epoch = ?2 AND v.ord = m.ord AND v.seq = m.at
              ORDER BY m.ord`,
          )
            .bind(repoId, epoch, after, at.base.seq, limit + 1)
            .all<{ ord: string; at: number; entity: string; entity_id: string; size: number; escapes: number }>()
        ).results;

  // An entity the tail read or changed is as the tail left it; the rest are read below.
  const candidates = new Map<string, { at?: number; size: number; escapes: number; entry?: FoldedEntity }>();
  // In UTF-8 bytes and escapes, as SQLite measured the rest, so a page is cut at the same entity
  // whichever side of the checkpoint it came from.
  const sized = (entry: FoldedEntity) => {
    const state = JSON.stringify(entry.state);
    const fieldWrites = JSON.stringify(entry.fieldWrites);
    return { size: utf8Bytes(state) + utf8Bytes(fieldWrites), escapes: countEscapes(state) + countEscapes(fieldWrites), entry };
  };
  for (const row of listed) {
    const entry = at.fold.get(entityKey(row.entity, row.entity_id));
    candidates.set(row.ord, entry ? sized(entry) : { at: row.at, size: row.size, escapes: row.escapes });
  }
  for (const key of at.created) {
    const ord = foldOrder(key);
    const entry = at.fold.get(key)!;
    if (ord > after) candidates.set(ord, sized(entry));
  }
  const ordered = [...candidates.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const maxWork = room.work ?? PAGE_WORK;
  const page: string[] = [];
  let bytes = 0;
  let work = 0;
  for (const ord of ordered) {
    if (page.length === limit) break;
    const { size, escapes } = candidates.get(ord)!;
    const cost = serveWork(size, escapes);
    if ((page.length > 0 || room.atLeastOne === false) && (bytes + size > maxBytes || work + cost > maxWork)) break;
    page.push(ord);
    bytes += size;
    work += cost;
  }

  const unread = page.filter((ord) => candidates.get(ord)!.entry === undefined);
  const read =
    unread.length === 0
      ? []
      : (
          await env.DB.prepare(
            `SELECT ${VERSION_COLUMNS}
               FROM json_each(?3) k
              CROSS JOIN fold_versions v
                 ON v.repo_id = ?1 AND v.epoch = ?2
                AND v.ord = json_extract(k.value, '$[0]') AND v.seq = json_extract(k.value, '$[1]')`,
          )
            .bind(repoId, epoch, JSON.stringify(unread.map((ord) => [ord, candidates.get(ord)!.at])))
            .all<VersionRow>()
        ).results;
  for (const row of read) candidates.get(row.ord)!.entry = fromRow(row);

  return {
    entities: page.map((ord) => candidates.get(ord)!.entry!),
    hasMore: page.length < ordered.length,
    deferred: page.length === 0 && ordered.length > 0,
    kinds: Object.keys(at.mark.kinds),
  };
}
