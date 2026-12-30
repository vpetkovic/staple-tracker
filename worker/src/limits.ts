/**
 * The limits the server advertises and enforces.
 *
 * The client sizes its batches from `/v1/capabilities`, never from a constant
 * compiled into itself: the ceilings differ by plan, and a client that hardcodes the
 * paid number fails permanently on the free one.
 */

import { WORKER_FOLD_VERSION } from "../../src/core/cloud/protocol.js";
import { ORPHAN_END_REASONS } from "../../src/core/cloud/attempt-ends.js";
import { type Env, type Plan, isReadOnly } from "./env.js";

/**
 * The supported wire protocol range.
 *
 * `min` stays at 1, and that is the whole reason a bump is affordable: every
 * existing client keeps working unchanged, because `negotiateProtocol` accepts
 * anything in `[min, max]` and a missing header still means `min`. Nothing is
 * retired here — the contract's promise is *"the current version and the one before
 * it for at least one release cycle"*, and this is that cycle.
 *
 * ## Why 2 exists, when the change is "only" two new entity kinds
 *
 * Because the contract's claim that new entity kinds are additive within a version
 * is false against the client that exists. `src/core/cloud/apply.ts` throws on an
 * entity it does not know and the pull loop defers only `ReferentMissing`, so an
 * older device handed a `registration` operation fails the page and stops
 * converging — with a message about an unknown entity, which reads as corruption
 * rather than as "upgrade". See `src/core/cloud/protocol.ts` for the reasoning and
 * `design/sync.md`, "Protocol evolution", which has been corrected to match.
 *
 * What the bump buys is one specific thing: a protocol-1 client cannot PUSH a
 * registry entity and cannot be HANDED one either — `pull.ts` and `snapshot.ts`
 * refuse the page with 426 and the supported range rather than serving something
 * the client will throw on. The failure moves from the applying device's fold, deep
 * inside a transaction, to the request boundary, with the remedy in the response.
 *
 * The hub registry declares 2. Workspace sync negotiates down to the service's
 * ceiling when the fold is compatible and every pending entity fits.
 */
/**
 * Protocol 3 adds the execution attempts (`attempt`, `attemptTransition` —
 * `design/execution-telemetry.md`, "Where it lives and what synchronizes"), and this time
 * the workspace client DOES move to 3: attempts are journaled by every mutation that opens
 * or ends one, so there is no leg to confine them to. This Worker is deployed first, and
 * every device upgrades with it: the same release adds workspace migration 013, so an
 * upgraded device stamps every operation `schema: 13` and an older client refuses the
 * first page holding any of them with `schema_ahead`, whatever its entity. `PROTOCOL_MIN`
 * stays 1 only so an older client's own pushes are still accepted while it upgrades; a
 * page or fold holding an attempt is refused to it with `protocol_unsupported` and
 * `requiredProtocol: 3`.
 */
export const PROTOCOL_MIN = 1;
/**
 * Protocol 4 adds `attachment` (a typed file on an issue). The workspace client moves
 * to 4 with it: a file has no separate leg to confine it to. This Worker is deployed
 * first. `PROTOCOL_MIN` stays 1 so an older client's own pushes are still accepted
 * while it upgrades; a page or fold that holds an attachment is refused to it with
 * `protocol_unsupported` and `requiredProtocol: 4`.
 */
// Protocol 5 adds externalResource, externalLink and externalStack. Older readers
// refuse pages containing those entities rather than silently discarding them.
// Protocol 6 adds `verdict`, the consumer's create-only source verdict log. Same terms: this
// Worker is deployed first, and a page or fold holding a verdict is refused to a client below 6
// with `protocol_unsupported` and `requiredProtocol: 6`.
// Protocol 7 adds the flow entities (`flow`, `flowVersion`, `flowPublication`, `flowProposal`, `flowStage`,
// `flowRecord`), on the same terms: deployed first, and refused to a client below 7.
export const PROTOCOL_MAX = 7;

/**
 * The binding constraint on batch size is D1's queries-per-Worker-invocation limit:
 * 1,000 on paid, **50** on free.
 *
 * A push costs, exactly:
 *
 *   1                 authenticate + read the repo row (one joined query)
 *   N + 2             the atomic batch: [0] read the pre-push watermark,
 *                     [1] reserve N slots, [2..N+1] one insert per operation
 *   1                 range-select the newly assigned (op_id, seq) pairs
 *   ---
 *   N + 4             the normal path
 *   + 1               ONLY when at least one operation deduplicated, to look up the
 *                     original seq of each duplicate
 *   ---
 *   N + 5             worst case, which is a full replay of an already-applied batch
 *
 * Free: 25 + 5 = 30, against a ceiling of 50. Paid: 200 + 5 = 205, against 1,000.
 * Both leave real headroom, which matters because the free ceiling is small enough
 * that being approximately right is being wrong.
 */
const PLAN_LIMITS: Record<Plan, { maxBatchSize: number }> = {
  free: { maxBatchSize: 25 },
  paid: { maxBatchSize: 200 },
};

/** 512 KiB. Well under D1's 2 MB maximum row size, with headroom for the envelope. */
export const MAX_OP_BYTES = 512 * 1024;

export const MAX_PULL_LIMIT = 500;
export const DEFAULT_PULL_LIMIT = 200;

/**
 * The whole request body ceiling, checked from `Content-Length` before the body is
 * parsed. Sized as (maxBatchSize x maxOpBytes) plus envelope slack, and NOTHING caps it
 * further — this comment used to say "then capped", which described no code: there is no
 * `Math.min` here, so the free plan's ceiling really is 25 x 512 KiB + 64 KiB ≈ 13.1 MB.
 *
 * The reason that is safe is not a smaller number, it is WHERE the check happens. The
 * free plan allows 10 ms of CPU per request, and a limit enforced after
 * `await request.json()` is enforced too late to help; this one is read off
 * `Content-Length` by `assertBodySize` before anything parses a byte. The real ceiling on
 * work is `maxBatchSize`, which the push path enforces per operation.
 */
export function maxBodyBytes(plan: Plan): number {
  return PLAN_LIMITS[plan].maxBatchSize * MAX_OP_BYTES + 64 * 1024;
}

export function maxBatchSize(plan: Plan): number {
  return PLAN_LIMITS[plan].maxBatchSize;
}

export function planOf(env: Env): Plan {
  return env.PLAN === "paid" || env.PLAN === "selfhost" ? "paid" : "free";
}

export interface Capabilities {
  protocol: { min: number; max: number };
  foldVersion: number;
  commit?: string;
  readOnly?: true;
  maxBatchSize: number;
  maxOpBytes: number;
  maxPullLimit: number;
  defaultPullLimit: number;
  maxSnapshotPageSize: number;
  /**
   * The stored orphan-end reasons this Worker's fold treats as subordinate to a real end
   * (`src/core/cloud/attempt-ends.ts`). A client writes an orchestrator attempt's stored
   * orphan end (`issue_resolved`, `superseded_by_newer`) only to a service that lists both:
   * an older fold would take it for a real end and could keep it over `coordination_ended`.
   */
  orphanEndReasons: string[];
  /**
   * This Worker serves members and join requests (`members.ts`). Additive: the protocol
   * range does not move, and a client asks for a member list only from a service that
   * says this.
   */
  members: true;
  /**
   * This Worker serves a hub's fleet routes (`fleet.ts`). Additive, like `members`: the
   * protocol range does not move, and a client reports to and reads from only a service that
   * says this.
   */
  fleet: true;
  /**
   * The blob store for attachment bytes (`blobs.ts`), present only when the Worker has its
   * bucket. A client uploads every file before pushing its create, and fetches the bytes of a
   * create that arrives without them, only from a service that says this. Additive, like
   * `members`: the protocol range does not move.
   */
  blobs?: { maxBytes: number };
}

export function capabilities(env: Env): Capabilities {
  return {
    protocol: { min: PROTOCOL_MIN, max: PROTOCOL_MAX },
    foldVersion: WORKER_FOLD_VERSION,
    ...(isReadOnly(env) ? { readOnly: true } : {}),
    ...(env.WORKER_COMMIT && /^[0-9a-f]{40}$/i.test(env.WORKER_COMMIT) ? { commit: env.WORKER_COMMIT.toLowerCase() } : {}),
    maxBatchSize: maxBatchSize(planOf(env)),
    maxOpBytes: MAX_OP_BYTES,
    maxPullLimit: MAX_PULL_LIMIT,
    defaultPullLimit: DEFAULT_PULL_LIMIT,
    maxSnapshotPageSize: MAX_SNAPSHOT_PAGE,
    orphanEndReasons: [...ORPHAN_END_REASONS].sort(),
    members: true,
    fleet: true,
    ...(env.BLOBS ? { blobs: { maxBytes: BLOB_MAX_BYTES } } : {}),
  };
}

/**
 * The largest attachment the blob store takes: the client's `ATTACH_MAX_BYTES`
 * (`src/core/attachments.ts`), so every file a client may attach can travel. A blob upload is
 * sized from `Content-Length` and streamed to R2, never parsed, so this ceiling costs no CPU.
 */
export const BLOB_MAX_BYTES = 32 * 1024 * 1024;

/** Entities returned per snapshot page. Bounded and resumable, like a pull page. */
export const MAX_SNAPSHOT_PAGE = 500;
export const DEFAULT_SNAPSHOT_PAGE = 200;

/**
 * Operations read per query by the single-pass fold (`foldLog` in `fold.ts`), which no route
 * runs any more; kept as the reference the fold checkpoint is proved against.
 */
export const SNAPSHOT_FOLD_PAGE = 500;

/** The most log the single-pass fold (`foldLog`) folds before it refuses. */
export const MAX_SNAPSHOT_FOLD_OPS = 20_000;

/**
 * The most operations one fold step reads (`fold-store.ts`); it folds as many of them as fit
 * {@link FOLD_STEP_WORK}. Also the most a snapshot page or a restore turn ever folds on top of a
 * checkpoint mark, because marks are at most one step apart.
 */
export const FOLD_STEP_OPS = 500;

/**
 * Payload bytes one fold step reads, whatever its operation count: the bound on a step's
 * memory and CPU when operations are large (each may be up to {@link MAX_OP_BYTES}). A step
 * always takes its first operation, so one larger than this still moves the fold on.
 */
export const FOLD_STEP_BYTES = 1024 * 1024;

/**
 * Isolate time one fold step may be estimated at, in nanoseconds (`fold-work.ts`): payloads parsed,
 * stored states loaded, and states and packed statements written.
 */
export const FOLD_STEP_WORK = 4_000_000;

/**
 * Steps one request may take, by plan: what bounds the STATEMENTS it issues, where
 * {@link FOLD_STEP_WORK} bounds its isolate time. A step costs at most fifteen — the operations
 * it reads, two sizing, three loading, four its placements may need, and its writes — so two
 * steps leave a pull, a snapshot page or a restore turn well inside the free plan's fifty
 * queries an invocation. A push takes one, beside the N + 4 its batch already costs.
 */
export function foldStepsPerRequest(plan: Plan): number {
  return plan === "paid" ? 50 : 2;
}

/**
 * How long a client should wait before asking again for something the fold has not reached
 * (`foldBehind`, `fold-store.ts`), in milliseconds.
 *
 * One second keeps a continuous catch-up below the device limiter's 120 requests per
 * minute, leaving room for ordinary sync traffic. The detail and Retry-After header agree.
 */
export const FOLD_RETRY_MS = 1_000;

/** Reads a step may make for its revision placements beyond the ones it plans. */
export const FOLD_STEP_READS = 4;

/** Numbers a step's placements may step through one at a time (`fold-revisions.ts`). */
export const FOLD_STEP_WALK = 4096;

/** D1's ceiling on a string or a row: the most one operation's payload can ever be. */
export const ROW_BYTES = 2_000_000;

/**
 * The most payload between two checkpoint marks: a step's bytes and the one operation that
 * may take it past them. A read folds at most this on top of a mark.
 */
export const TAIL_BYTES = FOLD_STEP_BYTES + ROW_BYTES;

/**
 * Stored bytes of entities one snapshot page, or one restore turn, carries — at least one
 * entity, however large. A page of 500 entities is 1.6 MB and 6 ms of isolate time on the
 * measured 100,000-operation log, and a repository of large documents would be far more; the
 * page is cut here instead and `hasMore` says so, as it does for the entity limit.
 */
export const PAGE_BYTES = 1024 * 1024;

/**
 * Estimated isolate time one page — a pull's or a snapshot's — may spend reading and serializing
 * what it serves (`serveWork`, `fold-work.ts`): a page of escape-heavy states or operations is cut
 * long before its bytes are, and a page is never cut below one entry.
 *
 * As large as a whole request's budget, because a page is nearly all a read request does, and the
 * request's own budget is what stops a page and a fold together from going over. A joining device
 * that reads the ordered tail reads the whole log in these pages, so cutting them smaller than the
 * CPU requires only turns one slow join into another: 100,000 operations of 7 KB each is 650 pages
 * at this size and 2,650 at a third of it, against the per-device rate limit of 120 requests a
 * minute.
 */
export const PAGE_WORK = 6_000_000;

/**
 * Estimated isolate time one restore turn may spend reading and staging entities. Under half of a
 * request, so the fold of what it staged, which costs about as much again, fits in the rest and the
 * new epoch's checkpoint keeps up with the restore.
 */
export const RESTORE_PAGE_WORK = 1_500_000;

/** Bytes of packed rows per INSERT statement: under D1's 2 MB ceiling on a bound value. */
export const FOLD_WRITE_BYTES = 900_000;

/**
 * How far the fold may be behind the log before a pull advances it — in seqs, from the fold's
 * newest mark to the high-water mark, which counts a reserved-but-unused slot as well as an
 * operation and so never understates how much there is to fold.
 *
 * Pulls are what keep the checkpoint near the head without a push paying for it: every
 * sync pulls, so the fold never trails the log by much more than this, and a backup or a
 * restore — which fold what is left inside their own request — always have little to do.
 */
export const LAZY_FOLD_BEHIND = 500;

/**
 * The fold's per-request budgets, by plan.
 *
 * `foldBudgetOps` — the most operations one request may fold. Not what bounds a request's CPU:
 * a step of small edits folds in a few milliseconds, and a step of a worklog saved 1,500 times
 * took 87. `requestWork` does, in estimated isolate time (`fold-work.ts`), which the
 * request's page shares. The paid plan's 30 s default fits far more than any repository needs,
 * and its 1,000 queries per invocation fit a hundred steps at about ten queries each.
 *
 * `pullFoldOps` — operations a pull that finds the fold behind may fold, beside its page.
 *
 * `restoreStageEntities` — entities one restore turn writes. A turn writes them with one
 * packed statement per ~900 KB rather than one statement each, so the ceiling is CPU
 * (an operation id, a payload and a row each), not the query count.
 */
const FOLD_PLAN_LIMITS: Record<
  Plan,
  { foldBudgetOps: number; foldBudgetBytes: number; requestWork: number; pullFoldOps: number; restoreStageEntities: number }
> = {
  free: {
    foldBudgetOps: FOLD_STEP_OPS,
    foldBudgetBytes: FOLD_STEP_BYTES,
    requestWork: 6_000_000,
    pullFoldOps: FOLD_STEP_OPS,
    restoreStageEntities: 200,
  },
  paid: {
    foldBudgetOps: 100 * FOLD_STEP_OPS,
    foldBudgetBytes: 64 * FOLD_STEP_BYTES,
    requestWork: 100 * FOLD_STEP_WORK,
    pullFoldOps: 50 * FOLD_STEP_OPS,
    restoreStageEntities: 1000,
  },
};

export function foldBudgetOps(plan: Plan): number {
  return FOLD_PLAN_LIMITS[plan].foldBudgetOps;
}

/**
 * What one request may fold, and read: {@link foldBudgetOps} operations, no more payload than
 * this, and no more estimated isolate time than {@link requestWork} (`fold-work.ts`) — which the
 * request's page, when it serves one, shares.
 */
export function requestFoldBudget(plan: Plan): { remaining: number; bytes: number; work: number; steps: number } {
  return {
    remaining: FOLD_PLAN_LIMITS[plan].foldBudgetOps,
    bytes: FOLD_PLAN_LIMITS[plan].foldBudgetBytes,
    work: FOLD_PLAN_LIMITS[plan].requestWork,
    steps: foldStepsPerRequest(plan),
  };
}

/**
 * Estimated isolate time one request may spend on the fold and on what it serves from it, in
 * nanoseconds (`fold-work.ts`). Six milliseconds on free: the estimate is calibrated against
 * measured requests, so six is about six, and the request's own routing, authentication and
 * response fit beside it under the plan's ten.
 *
 * It is shared, not split. A pull page of large operations can spend all of it and then fold
 * nothing; a small page leaves it for the fold. Bigger is better for both — pages are what a
 * joining device reads the whole log in, and the fold is what a backup waits for — and the ceiling
 * is what a request measures.
 */
export function requestWork(plan: Plan): number {
  return FOLD_PLAN_LIMITS[plan].requestWork;
}

/** Operations a pull that finds the fold behind may fold: one step on free, beside its page. */
export function pullFoldOps(plan: Plan): number {
  return FOLD_PLAN_LIMITS[plan].pullFoldOps;
}

/**
 * What a request that has already done its own work — served a page, taken a batch — may fold
 * beside it: the request's work less what that cost (`spent`), and nothing at all rather than more
 * (`folded`), because a pull's or a push's own answer must never be what folding costs it.
 */
export function remainingFoldBudget(
  plan: Plan,
  spent: number,
  steps = foldStepsPerRequest(plan),
): { remaining: number; bytes: number; work: number; steps: number; folded: true } {
  return {
    remaining: FOLD_PLAN_LIMITS[plan].pullFoldOps,
    bytes: FOLD_PLAN_LIMITS[plan].foldBudgetBytes,
    work: Math.max(0, FOLD_PLAN_LIMITS[plan].requestWork - spent),
    steps,
    folded: true,
  };
}

export function restoreStageEntities(plan: Plan): number {
  return FOLD_PLAN_LIMITS[plan].restoreStageEntities;
}

/** Default lease TTL, and the ceiling a client may ask for. Server clock only. */
export const DEFAULT_LEASE_TTL_SECONDS = 300;
export const MAX_LEASE_TTL_SECONDS = 3600;
