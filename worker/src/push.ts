/**
 * POST /v1/repos/{repoId}/ops — push a batch.
 *
 * The sequence-assignment design, in one paragraph, because it is the load-bearing
 * part of the whole service:
 *
 * A D1 database is backed by a single Durable Object and processes queries one at a
 * time, and `batch()` is a real SQL transaction that rolls back whole on any failure.
 * That is exactly the serialization a coordinator in front would add, so there is no
 * Durable Object here — it would charge for a guarantee D1 hands over for free. The
 * batch reserves N slots with one `UPDATE repos SET last_seq = last_seq + N`, and each
 * insert then computes its OWN position with `SELECT r.last_seq - N + j FROM repos r`.
 * Nothing reads a number into JavaScript and writes it back, which is the lost update
 * this shape exists to avoid. `RETURNING` is not used anywhere: it is undocumented
 * across the entire D1 doc set and `results` is documented as empty for writes.
 *
 * The same reservation claims the repository's vocabulary (STA-290), and every insert
 * is conditioned on the reservation having happened, so a batch either reserves, claims
 * and writes, or does none of the three. See `applyBatch`.
 */

import { memberContext } from "./members.js";
import type { Session } from "./auth.js";
import type { Env } from "./env.js";
import { SyncError, json } from "./errors.js";
import { REGISTRY_ENTITIES, type Envelope, assertFlowVersions, validateEnvelope } from "./envelope.js";
import { offloadAttachmentBytes } from "./blobs.js";
import { type Mark, type MarkRow, advanceFold, markAtOrBelowStatement, parseMarkRow, utf8Bytes } from "./fold-store.js";
import { serveWork } from "./fold-work.js";
import { readJson } from "./http.js";
import { FOLD_WRITE_BYTES, maxBatchSize, planOf, remainingFoldBudget } from "./limits.js";
import { errorKind, log, tokenFingerprint } from "./log.js";
import type { SqlResult, SqlStatement } from "./ports.js";
import {
  type Vocabulary,
  storedVocabulary,
  vocabularyOf,
  vocabularyRefusal,
} from "./vocabulary.js";

interface PushResult {
  opId: string;
  status: "applied" | "duplicate";
  seq: number;
}

export async function push(
  request: Request,
  env: Env,
  session: Session,
  protocol: number,
  startedAt: number,
): Promise<Response> {
  const body = await readJson(request);
  const { ops, vocabulary } = parseBatch(body, env, session, protocol);
  await assertFlowVersions(ops);

  const incoming = ops.filter(op => op.entity === "setting" && op.entityId.startsWith("incoming."));
  if (incoming.some(op => op.entityId.startsWith("incoming.config.")) && !(await memberContext(env, session)).self?.isOwner) {
    throw new SyncError("forbidden", "only the workspace owner can configure incoming issues");
  }
  const device = encodeURIComponent(session.deviceId).replaceAll(".", "%2E");
  if (incoming.some(op => op.entityId.startsWith("incoming.feed.") && !op.entityId.startsWith(`incoming.feed.${device}.`))) {
    throw new SyncError("forbidden", "cannot publish incoming issues for another device");
  }

  // The epoch a client may optionally fence its push on. Additive and optional, which
  // a protocol version permits. When present it is checked here for a clean 409 AND
  // again inside the batch, because the two are separate queries and an epoch can move
  // between them; the in-batch guard is the one that is actually race-free.
  const claimedEpoch = body.epoch === undefined ? null : intOrThrow(body.epoch, "epoch");
  if (claimedEpoch !== null && claimedEpoch !== session.epoch) {
    throw new SyncError("epoch_changed", "epoch has moved; re-bootstrap before pushing", {
      currentEpoch: session.epoch,
      mustRebootstrap: true,
    });
  }

  // An empty batch is a legal no-op. It costs no statements and is the honest answer
  // to a client whose outbox drained between deciding to push and pushing. It has no
  // vocabulary, so it claims none: `vocabulary` is null exactly when the batch is empty.
  if (vocabulary === null) {
    return json({
      protocol,
      epoch: session.epoch,
      serverHighWatermark: session.lastSeq,
      results: [],
    });
  }

  /**
   * The vocabulary, refused early when authentication already knows the answer.
   *
   * This costs no statement, and it is not the guard that matters: a request that
   * authenticated against an unclaimed repository passes it whatever it carries, and the
   * batch in `applyBatch` is what decides that race.
   */
  if (session.vocabulary !== null && session.vocabulary !== vocabulary) {
    throw vocabularyRefusal(session.vocabulary, vocabulary);
  }

  // An older client's inline attachment bytes go to R2 before anything is stored, so the
  // operation the log keeps, and the fold built from it, holds metadata only (`blobs.ts`).
  const stored = await offloadAttachmentBytes(env, session.repoId, ops);

  const now = Date.now();
  const outcome = await applyBatch(env, session, stored, vocabulary, now);
  const { response, appliedCount } = buildResponse(ops, outcome);
  if (appliedCount > 0) {
    await foldWhatWasWritten(env, session, request, response.serverHighWatermark, outcome.mark);
  }

  log({
    event: "push",
    status: 200,
    repo_id: session.repoId,
    device_id: session.deviceId,
    token_fp: tokenFingerprint(session.digest),
    protocol,
    epoch: response.epoch,
    op_count: ops.length,
    applied_count: appliedCount,
    duplicate_count: ops.length - appliedCount,
    seq_to: response.serverHighWatermark,
    duration_ms: Date.now() - startedAt,
  });

  return json(response);
}

/**
 * Fold what this push wrote, with whatever the request's budget has left.
 *
 * The writer pays for its own writing. Pulls keep the checkpoint near the head on a repository
 * being read (`keepFoldNearHead`, `pull.ts`), but a device writing hard pushes far more than it
 * pulls, and measured on workerd a 100,000-operation run left the checkpoint 30,000 operations
 * behind: the next device to join then waited on a fold nobody was paying for. A push folds ONE
 * step, so the statements it adds sit inside the free plan's fifty beside the push batch.
 *
 * Skipped when `appliedCount === 0` (a 100% duplicate retry after a dropped connection wrote no
 * new operations and must not emit an empty `fold_marks` row).
 *
 * What the request already spent is estimated from the body it parsed and validated, with half of
 * it assumed to be escapes: overestimating what a push cost only means folding less
 * (`fold-work.ts`). A push never fails because of this: its own answer is already decided, a
 * failed step writes nothing, and the next request tries again.
 */
async function foldWhatWasWritten(
  env: Env,
  session: Session,
  request: Request,
  head: number,
  initialMark: Mark,
): Promise<void> {
  try {
    const bytes = Number(request.headers.get("content-length") ?? 0);
    const spent = serveWork(bytes, Number.isFinite(bytes) ? bytes / 2 : 0);
    await advanceFold(env, session.repoId, session.epoch, head, {
      initialMark,
      budget: remainingFoldBudget(planOf(env), spent, 1),
    });
  } catch (err) {
    log({ event: "fold.lag", status: 503, code: errorKind(err), repo_id: session.repoId, epoch: session.epoch });
  }
}

function parseBatch(
  body: Record<string, unknown>,
  env: Env,
  session: Session,
  protocol: number,
): { ops: Envelope[]; vocabulary: Vocabulary | null } {
  if (!Array.isArray(body.ops)) {
    throw new SyncError("validation", "ops must be an array");
  }

  // Enforced against the SAME number `/v1/capabilities` advertises, so a client that
  // sized itself from the handshake can never be refused for doing what it was told.
  const max = maxBatchSize(planOf(env));
  if (body.ops.length > max) {
    throw new SyncError("payload_too_large", "batch exceeds the advertised maximum", {
      maxBatchSize: max,
      opCount: body.ops.length,
    });
  }

  // Every envelope is validated before any statement is prepared. A batch with one bad
  // operation is rejected whole and writes nothing — never a partially accepted batch.
  const ops = body.ops.map((op, index) => validateEnvelope(op, index, session, protocol));

  /**
   * A batch may not mix the registry vocabulary with the workspace one.
   *
   * A hub's log holds only `registration` and `crossLink`; a workspace's holds only the
   * other thirteen. Nothing legitimate produces a batch containing both, because nothing
   * legitimate has both a hub and a workspace in hand at once. Refused here, in memory,
   * as `validation`, because it is wrong whatever the repository holds.
   *
   * It is also what gives a non-empty batch exactly ONE vocabulary, which is the thing
   * `applyBatch` claims and checks against `repos.vocabulary` (STA-290). That
   * per-repository rule is the structural half: a batch of registry operations alone no
   * longer lands wherever the credential points. It costs no query either — the
   * repository's vocabulary arrives with the credential, and the race-free check rides
   * statements the batch already had.
   */
  const registry = ops.filter((op) => REGISTRY_ENTITIES.has(op.entity)).length;
  if (registry > 0 && registry < ops.length) {
    throw new SyncError(
      "validation",
      "a batch may not mix hub registry entities with workspace entities",
      { registryCount: registry, opCount: ops.length },
    );
  }

  // Duplicate ids WITHIN one batch would each reserve a slot and only one would land,
  // which is legal but means the client is confused about its own clientSeq counter.
  // Say so rather than absorbing it.
  const seen = new Set<string>();
  for (const [index, op] of ops.entries()) {
    if (seen.has(op.opId)) {
      throw new SyncError("validation", `ops[${index}].opId is repeated within this batch`, {
        index,
      });
    }
    seen.add(op.opId);
  }

  return { ops, vocabulary: ops[0] === undefined ? null : vocabularyOf(ops[0].entity) };
}

/**
 * The atomic batch: `N + 2` statements, all-or-nothing.
 *
 * Returns the per-operation applied/deduplicated flags and the pre-push watermark.
 *
 * ## The reservation is the one decision, and every insert is conditioned on it
 *
 * `[1]` reserves the window only when the repository is still on the session's epoch
 * AND holds this batch's vocabulary or none yet, and it claims the vocabulary in the
 * same statement. Each insert then requires the repository to be on that epoch and to
 * hold that vocabulary AFTERWARDS. The two predicates are the same predicate seen from
 * either side of the claim, so an insert lands exactly when `[1]` matched:
 *
 *   - Two first pushes of different vocabularies race. D1 runs one batch to the end
 *     before the other starts. The first claims; the second's `[1]` matches nothing, its
 *     inserts match nothing, and it writes no row, reserves no slot and claims nothing.
 *   - A restore moved the epoch after authentication. `[1]` matches nothing, and neither
 *     does any insert. This used to rely on the inserts' computed seqs colliding with
 *     rows that already exist, which does not happen when the window falls on slots
 *     that deduplication left unused — the rows then landed, unreserved, in the new
 *     epoch below its watermark.
 *
 * Neither outcome raises inside the batch, because D1 has no conditional abort, so both
 * are read afterwards from `[0]`: the repository row as it stood before this batch, read
 * inside the same transaction and therefore exactly what `[1]` tested.
 */
/** Payloads larger than this go in a single direct INSERT to avoid double-escaping inside a packed JSON array. */
const ALONE_PAYLOAD_CHARS = 64 * 1024;

/**
 * The atomic batch: reserves slots, writes packed inserts, resolves every op's assigned or
 * original `seq` via the covering `ops_op_id` index, and reads the current fold mark — all in
 * ONE transaction and ONE database round trip.
 */
async function applyBatch(
  env: Env,
  session: Session,
  ops: Envelope[],
  vocabulary: Vocabulary,
  now: number,
): Promise<{ priorHigh: number; epoch: number; seqByOpId: Map<string, number>; mark: Mark }> {
  const n = ops.length;

  const statements: SqlStatement[] = [
    // [0] The repository as it stood before this batch, read INSIDE the transaction. The
    //     values from authentication are not good enough: another push, a claim or a
    //     restore may have landed since.
    env.DB.prepare(
      `SELECT last_seq AS prior_high, epoch, vocabulary FROM repos WHERE repo_id = ?1`,
    ).bind(session.repoId),

    // [1] Reserve N slots and claim the vocabulary. One statement, so two concurrent
    //     pushes can neither reserve the same window nor claim different vocabularies.
    //     `SET vocabulary = ?4` never changes a set value: the WHERE admits only NULL or
    //     the same value.
    env.DB.prepare(
      `UPDATE repos SET last_seq = last_seq + ?2, vocabulary = ?4
        WHERE repo_id = ?1 AND epoch = ?3
          AND (vocabulary IS NULL OR vocabulary = ?4)`,
    ).bind(session.repoId, n, session.epoch, vocabulary),
  ];

  // Single-row statement for large payloads (avoids double-escaping against D1's 2 MB bound cap)
  // and `incoming.feed.*` ops (whose policy subquery must observe any `incoming.config.*` op
  // earlier in the same push).
  const singleInsert = env.DB.prepare(
    `INSERT INTO ops (repo_id, seq, epoch, op_id, device_id, entity, entity_id, verb,
                      base_version, payload, actor, client_seq, schema_version,
                      created_at, server_ts)
     SELECT ?1, r.last_seq - ?2 + ?3, r.epoch, ?4, ?5, ?6, ?7, ?8, ?9,
       CASE WHEN ?18 IS NULL THEN ?10
            WHEN (SELECT json_extract(payload,'$.value.reader')=?5
                     AND json_extract(payload,'$.value.generation')=?19
                     AND json_extract(payload,'$.value.mode') IN ('show','auto')
                    FROM ops INDEXED BY ops_incoming_policy
                   WHERE repo_id=?1 AND epoch=?16 AND entity='setting'
                     AND entity_id GLOB 'incoming.config.*' AND entity_id=?18 ORDER BY seq DESC LIMIT 1)
            THEN ?10 ELSE '{}' END,
       ?11, ?12, ?13, ?14, ?15
       FROM repos r
      WHERE r.repo_id = ?1
        AND r.epoch = ?16
        AND r.vocabulary = ?17
        AND NOT EXISTS (
              SELECT 1 FROM ops o
               WHERE o.repo_id = ?1
                 AND o.epoch   = r.epoch
                 AND o.op_id   = ?4)`,
  );

  // Packed insert for ordinary ops: one statement per ~900 KB instead of one per operation.
  let packed: string[] = [];
  let packedBytes = 0;
  const flush = () => {
    if (packed.length === 0) return;
    statements.push(
      env.DB.prepare(
        `INSERT INTO ops (repo_id, seq, epoch, op_id, device_id, entity, entity_id, verb,
                          base_version, payload, actor, client_seq, schema_version,
                          created_at, server_ts)
         SELECT ?1, r.last_seq - ?2 + json_extract(j.value, '$.j'), r.epoch,
                json_extract(j.value, '$.o'), ?3,
                json_extract(j.value, '$.e'), json_extract(j.value, '$.i'),
                json_extract(j.value, '$.v'), json_extract(j.value, '$.b'),
                json_extract(j.value, '$.p'), json_extract(j.value, '$.a'),
                json_extract(j.value, '$.c'), json_extract(j.value, '$.s'),
                json_extract(j.value, '$.t'), ?4
           FROM repos r, json_each(?7) j
          WHERE r.repo_id = ?1
            AND r.epoch = ?5
            AND r.vocabulary = ?6
            AND NOT EXISTS (
                  SELECT 1 FROM ops o
                   WHERE o.repo_id = ?1
                     AND o.epoch   = r.epoch
                     AND o.op_id   = json_extract(j.value, '$.o'))`,
      ).bind(session.repoId, n, session.deviceId, now, session.epoch, vocabulary, `[${packed.join(",")}]`),
    );
    packed = [];
    packedBytes = 0;
  };

  for (const [index, op] of ops.entries()) {
    const payloadJson = op.payloadJson ?? JSON.stringify(op.payload);
    const feed = op.entity === "setting" && op.entityId.startsWith("incoming.feed.") ? op.entityId.split(".") : null;
    if (feed !== null || payloadJson.length > ALONE_PAYLOAD_CHARS) {
      // Flush preceding ops first so an `incoming.config.*` earlier in this push is visible.
      flush();
      statements.push(
        singleInsert.bind(
          session.repoId, // ?1  from the SESSION, never from the envelope
          n, // ?2
          index + 1, // ?3
          op.opId, // ?4
          session.deviceId, // ?5  likewise
          op.entity,
          op.entityId,
          op.verb,
          op.baseVersion,
          payloadJson,
          op.actor,
          op.clientSeq,
          op.schema,
          op.createdAt,
          now,
          session.epoch, // ?16 the epoch `[1]` reserved in
          vocabulary, // ?17 the vocabulary `[1]` claimed or found
          feed ? "incoming.config." + feed[3] : null,
          feed?.[4] ?? null,
        ),
      );
      continue;
    }
    const item = JSON.stringify({
      j: index + 1,
      o: op.opId,
      e: op.entity,
      i: op.entityId,
      v: op.verb,
      b: op.baseVersion,
      p: payloadJson,
      a: op.actor,
      c: op.clientSeq,
      s: op.schema,
      t: op.createdAt,
    });
    const size = utf8Bytes(item);
    if (size > FOLD_WRITE_BYTES) {
      flush();
      statements.push(
        singleInsert.bind(
          session.repoId,
          n,
          index + 1,
          op.opId,
          session.deviceId,
          op.entity,
          op.entityId,
          op.verb,
          op.baseVersion,
          payloadJson,
          op.actor,
          op.clientSeq,
          op.schema,
          op.createdAt,
          now,
          session.epoch,
          vocabulary,
          null,
          null,
        ),
      );
      continue;
    }
    if (packedBytes > 0 && packedBytes + size > FOLD_WRITE_BYTES) flush();
    packed.push(item);
    packedBytes += size;
  }
  flush();

  /**
   * Members never bind on a hub. A repository whose vocabulary was unclaimed got an owner
   * member at its first connect (devices.ts), as a workspace must; when this batch claims it
   * as a HUB, that membership is dropped here, in the same transaction as the claim.
   */
  if (session.vocabulary === null && vocabulary === "hub") {
    const isHub = `(SELECT vocabulary FROM repos WHERE repo_id = ?1) = 'hub'`;
    statements.push(
      env.DB.prepare(`DELETE FROM join_requests WHERE repo_id = ?1 AND ${isHub}`).bind(session.repoId),
      env.DB.prepare(
        `UPDATE devices SET member_id = NULL WHERE repo_id = ?1 AND member_id IS NOT NULL AND ${isHub}`,
      ).bind(session.repoId),
      env.DB.prepare(`DELETE FROM members WHERE repo_id = ?1 AND ${isHub}`).bind(session.repoId),
    );
  }

  // Resolve every op's seq (both newly applied > prior_high and deduplicated <= prior_high)
  // via the covering `ops_op_id` index, and read the latest fold mark for `foldWhatWasWritten`
  // — all inside this same batch with 0 extra round trips.
  const lookupIndex = statements.length;
  statements.push(
    env.DB.prepare(
      `SELECT op_id, seq FROM ops
        WHERE repo_id = ?1 AND epoch = ?2
          AND op_id IN (SELECT value FROM json_each(?3))`,
    ).bind(session.repoId, session.epoch, JSON.stringify(ops.map((op) => op.opId))),
  );
  const markIndex = statements.length;
  statements.push(markAtOrBelowStatement(env, session.repoId, session.epoch, Number.MAX_SAFE_INTEGER));

  let batch: SqlResult[];
  try {
    batch = await env.DB.batch(statements);
  } catch (err) {
    // The batch rolled back entirely — `repos.last_seq` is unchanged and no row was
    // written, so the client may retry the identical batch safely.
    const current = await env.DB.prepare(`SELECT epoch FROM repos WHERE repo_id = ?1`)
      .bind(session.repoId)
      .first<{ epoch: number }>();
    if (current && current.epoch !== session.epoch) {
      throw new SyncError("epoch_changed", "epoch moved during the push; re-bootstrap", {
        currentEpoch: current.epoch,
        mustRebootstrap: true,
      });
    }
    throw err;
  }

  const head = batch[0]?.results?.[0] as
    | { prior_high: number; epoch: number; vocabulary: string | null }
    | undefined;
  if (!head) {
    // The repository row is gone: purged between authentication and this statement.
    throw new SyncError("not_found", "repository is not known to this server");
  }

  // `[1]`'s predicate, read back from the row it tested. Vocabulary first: it is permanent,
  // while an epoch change is answered by a re-bootstrap that would only reach the same refusal.
  const held = storedVocabulary(head.vocabulary);
  if (held !== null && held !== vocabulary) {
    throw vocabularyRefusal(held, vocabulary);
  }
  if (head.epoch !== session.epoch) {
    throw new SyncError("epoch_changed", "epoch moved during the push; re-bootstrap", {
      currentEpoch: head.epoch,
      mustRebootstrap: true,
    });
  }

  const seqByOpId = new Map<string, number>();
  for (const row of (batch[lookupIndex]?.results ?? []) as Array<{ op_id: string; seq: number }>) {
    seqByOpId.set(row.op_id, row.seq);
  }
  const mark = parseMarkRow(batch[markIndex]?.results?.[0] as MarkRow | undefined);

  return {
    priorHigh: head.prior_high,
    epoch: head.epoch,
    seqByOpId,
    mark,
  };
}

/**
 * Turn the in-batch lookup outcome into the per-operation response.
 *
 * Inside the transaction `[0]` read `priorHigh` before `[1]` reserved slots `(priorHigh, priorHigh + N]`.
 * Every newly applied operation therefore has `seq > priorHigh`, and every deduplicated operation
 * carries its original `seq <= priorHigh`.
 */
function buildResponse(
  ops: Envelope[],
  outcome: { priorHigh: number; epoch: number; seqByOpId: Map<string, number> },
): {
  response: {
    protocol: number;
    epoch: number;
    serverHighWatermark: number;
    results: PushResult[];
  };
  appliedCount: number;
} {
  let appliedCount = 0;
  const results: PushResult[] = ops.map((op) => {
    const seq = outcome.seqByOpId.get(op.opId);
    if (seq === undefined) {
      throw new SyncError("unavailable", "could not resolve a sequence for an accepted operation");
    }
    const applied = seq > outcome.priorHigh;
    if (applied) appliedCount += 1;
    return { opId: op.opId, status: applied ? "applied" : "duplicate", seq };
  });

  // The watermark AFTER this push. Strictly increasing, never dense.
  const serverHighWatermark = outcome.priorHigh + ops.length;

  return {
    response: {
      protocol: ops[0]?.protocol ?? 1,
      epoch: outcome.epoch,
      serverHighWatermark,
      results,
    },
    appliedCount,
  };
}

function intOrThrow(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new SyncError("validation", `${field} must be an integer`);
  }
  return value;
}
