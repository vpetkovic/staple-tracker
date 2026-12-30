/**
 * Execution attempts: where they open, end and change, as side effects of LOCAL mutations.
 *
 * Contract: `design/execution-telemetry.md`, "How an attempt opens", "The resume rule", "How
 * an attempt ends", "Orphaned attempts are closed at read time", "Lifecycle" and
 * "Concurrency context".
 *
 * ## Only local mutations, never an apply
 *
 * Every rule here is called by a `WorkspaceStore` mutator inside its own journal scope, in
 * the same transaction as the mutation — like `startedAt`. Nothing in `cloud/apply.ts`
 * calls in here: a pulled operation applies under a suppressed journal scope, so an attempt
 * row an apply changed would change on the applying device alone. Attempt state reaches
 * other devices only as `attempt` and `attemptTransition` operations, with the originating
 * device's own timestamps.
 *
 * ## One scope, several operations
 *
 * The seam journals one operation per entity per scope, so a local steal journals the
 * `issue.update` it always did, an `attempt.update` for the attempt it ends, an
 * `attempt.create` for the one it opens and an `attemptTransition.create` per transition.
 * Attempts are not row-diff tables (`cloud/row-diff.ts`), so each payload is written here in
 * full: an end always carries all seven end fields.
 */
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { readConfig } from "../../config/file.js";
import { stapleHome } from "../../config/home.js";
import { sessionHasOtherWorker } from "./attempt-link.js";
import { assertHarness, assertProvider } from "./formats.js";
import { claudeBindingFor, claudeConfigDir, codexBindingFor, codexHome } from "./bindings.js";
import { DEFAULT_TELEMETRY, isKnownBinding, type KnownBinding, type TelemetryConfig } from "./config.js";
import type { Journal } from "../journal.js";
import { StapleError } from "../types.js";
import {
  INFERRED_INTERRUPT_REASONS,
  PAUSE_REASONS,
  REPORTED_INTERRUPT_REASONS,
  attemptByKey,
  attemptPayload,
  attemptsOfIssue,
  endOf,
  insertAttempt,
  insertTransition,
  emitTransitionEvent,
  isWorkerAttempt,
  laneOf,
  openedHere,
  latestSessionOf,
  readAttempt,
  seededHere,
  sessionRefOf,
  toRecord,
  transitionsOf,
  transitionPayload,
  writeEnd,
  type AttemptClaim,
  type AttemptEnd,
  type AttemptHarness,
  type AttemptRecord,
  type AttemptRow,
  type AttemptTransition,
  type EstimateReading,
  type ProviderBinding,
} from "./attempt-records.js";
import {
  countEffectivelyOpenByRole,
  earliest,
  effectivelyOpen,
  effectivelyOpenOrchestrators,
  evaluateIssue,
  evidenceBefore,
  issueFacts,
  lastActivityOf,
  replicatedEvidence,
  rowBoundOf,
  viewAttempt,
  type IssueFacts,
} from "./attempt-derive.js";
import { ORPHAN_END_REASONS } from "../cloud/attempt-ends.js";
import { presenceCounts, presenceSnapshot, refreshWorkspacePresence } from "./presence.js";
import { qualifyAttempt, type QualifiedAttempt } from "./attempt-quality.js";
import { stmt } from "../db.js";

/** What an agent may self-report on an attempt-opening or claim-clearing write. */
export interface AttemptOptions {
  /** The raw harness session id; stored only as its hashed `sessionRef`. */
  readonly harnessSession?: string;
  /** Already hashed by the local ACP bridge. */
  readonly sessionRef?: string;
  readonly harness?: string;
  readonly harnessVersion?: string;
  readonly model?: string;
  /** The provider account (`accountRef`) this attempt spends from. */
  readonly account?: string;
  readonly provider?: string;
  /** The attempt's idempotency key: a replay returns the original attempt. */
  readonly idempotencyKey?: string;
  /** `failed`, on the claim-clearing mutation that accompanies it. */
  readonly outcome?: string;
  readonly reason?: string;
}

/** What the store supplies. Kept narrow so this module never reaches into the store's privates. */
export interface AttemptHost {
  readonly db: DatabaseSync;
  readonly journal: Journal;
  /** `timing.subtreePlan` of the issue, read now. */
  estimateReading(issueId: string, firstWorker: boolean, model: string | null, at: string): EstimateReading;
  /** The claim's scope and fencing token as the claim payload reports them. */
  claimOf(issueId: string): AttemptClaim;
}

/** The machine-wide half of the concurrency context (`presence.ts`). */
export interface PresenceCounts {
  /** Attempts opened on this machine the index holds as open, excluding `exclude`, with the split by lane. */
  count(exclude: string, accountRef: string | null, provider: string | null): { all: number; account: number | null; worker?: number; orchestrator?: number } | null;
}

/** After a committed change to an attempt this machine opened: the presence index, best effort. */
export function refreshPresence(db: DatabaseSync, home?: string): void {
  refreshWorkspacePresence(db, home);
}

const ACCOUNT_REF = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ONE_LINE = /^[^\r\n]*$/;

/** The provider a harness spends from, when nothing more specific says. */
export const HARNESS_PROVIDER: ReadonlyMap<string, string> = new Map([["claude_code", "anthropic"], ["codex", "openai"]]);
/** This machine's telemetry config, or the default when it cannot be read. */
function telemetryConfig(): TelemetryConfig {
  try {
    return readConfig(stapleHome()).config.telemetry;
  } catch {
    return DEFAULT_TELEMETRY;
  }
}

/**
 * The binding a harness resolves to on this machine — a Claude Code binding by its config
 * directory (`CLAUDE_CONFIG_DIR`, or `~/.claude`), a Codex one by its home (`CODEX_HOME`,
 * or `~/.codex`) — by the resolution budget ingestion uses (`bindings.ts`), so an attempt
 * and a sample from the same harness name the same account.
 */
function bindingFor(config: TelemetryConfig, harness: string): KnownBinding | null {
  if (harness === "claude_code") return claudeBindingFor(config, claudeConfigDir());
  if (harness === "codex") return codexBindingFor(config, codexHome());
  return null;
}

/** The Stop process can run under a different provider home than the pairing shell.
 * Retain only a digest. Attribution requires the same binding and consent at both ends. */
function bindingDigest(harness: string, binding: KnownBinding): string {
  const dir = binding.source === "claude_code_statusline" ? binding.configDir : binding.home;
  return sessionRefOf(harness, JSON.stringify([binding.source, dir, binding.provider, binding.accountRef]));
}

export function observedBinding(harness: string): string | null {
  const config = telemetryConfig();
  const binding = config.budgetCapture ? bindingFor(config, harness) : null;
  return binding && bindingDigest(harness, binding);
}

/** Validate what an agent reported. Refused as `validation` before anything is written. */
export function assertAttemptOptions(opts: AttemptOptions | undefined): void {
  if (!opts) return;
  if (opts.harness !== undefined) assertHarness(opts.harness);
  if (opts.provider !== undefined) {
    assertProvider(opts.provider, "--provider");
    if (!opts.account) throw new StapleError("validation", "--provider needs --account to identify the billing account.");
  }
  if (opts.harnessSession !== undefined) {
    if (opts.harnessSession.trim() === "") throw new StapleError("validation", "--harness-session cannot be empty.");
    if (opts.harness === undefined) {
      throw new StapleError(
        "validation",
        "--harness-session needs --harness: the session reference is hashed with the harness name, so it can be joined to budget samples from the same session.",
      );
    }
  }
  if (opts.account !== undefined && !ACCOUNT_REF.test(opts.account)) {
    throw new StapleError("validation", `--account must be a slug matching [a-z0-9][a-z0-9-]{0,63}; got "${opts.account}".`);
  }
  if (opts.outcome !== undefined && opts.outcome !== "failed") {
    throw new StapleError("validation", `--outcome takes only "failed": every other outcome follows from the mutation. Got "${opts.outcome}".`);
  }
  if (opts.outcome === "failed" && (opts.reason === undefined || opts.reason.trim() === "")) {
    throw new StapleError("validation", "--outcome failed needs --reason: only the agent can say why it could not do the work.");
  }
  if (opts.reason !== undefined && opts.outcome === undefined) {
    throw new StapleError("validation", "--reason is the reason for --outcome failed; pass both, or neither.");
  }
  if (opts.idempotencyKey !== undefined && opts.idempotencyKey.trim() === "") {
    throw new StapleError("validation", "--attempt-key cannot be empty.");
  }
}

/** True when these options carry an explicit `failed` outcome. */
export function failsAttempt(opts: AttemptOptions | undefined): boolean {
  return opts?.outcome === "failed";
}

/** The default outcome for leaving `active` into `category` (the "How an attempt ends" table). */
function outcomeForCategory(category: string | null): { outcome: string; endReason: string } {
  switch (category) {
    case "review":
      return { outcome: "completed", endReason: "review" };
    case "done":
      return { outcome: "completed", endReason: "done" };
    case "blocked":
      return { outcome: "yielded", endReason: "blocked" };
    case "cancelled":
      return { outcome: "yielded", endReason: "cancelled" };
    case "gated":
      return { outcome: "yielded", endReason: "gated" };
    default:
      return { outcome: "yielded", endReason: "returned" };
  }
}

const withAttempts = new WeakSet<DatabaseSync>();

/** Whether this database has reached migration 013. Remembered once true. */
function hasAttemptTables(db: DatabaseSync): boolean {
  if (withAttempts.has(db)) return true;
  const hit = stmt(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'attempts'").get() !== undefined;
  if (hit) withAttempts.add(db);
  return hit;
}

/**
 * Single-query preflight for {@link AttemptLedger.mayOweOrphanEnds}: returns
 *   - 2 when a local stored-open worker attempt satisfies any of the five orphan clauses, or
 *     a local stored-open orchestrator attempt is removed/resolved (and allowed by service),
 *     with no blocking open sync conflict;
 *   - 1 when none of the above holds, but at least one local stored-open orchestrator exists
 *     (and is allowed by service), so clause 3 (`superseded_by_newer`) must be checked;
 *   - 0 when no stored orphan end is owed.
 */
const MAY_OWE_ORPHAN_ENDS_SQL = `WITH ctx AS MATERIALIZED (
  SELECT
    CASE WHEN s.cursor IS NOT NULL OR COALESCE(s.epoch, 0) > 0 THEN 1 ELSE 0 END AS synced,
    CASE WHEN (s.cursor IS NOT NULL OR COALESCE(s.epoch, 0) > 0)
          AND (s.head_reached_cursor IS NULL OR s.head_reached_cursor IS NOT s.cursor)
         THEN 0 ELSE 1 END AS at_head,
    (SELECT value FROM meta WHERE key = 'attempts_seeded_here') AS seeded_json,
    (SELECT value FROM meta WHERE key = 'service_orphan_end_reasons') AS service_reasons,
    EXISTS (
      SELECT 1 FROM sync_conflicts
       WHERE resolved_at IS NULL
         AND (
           (entity = 'issue' AND field IN ('checkout_agent', 'checkout_at'))
           OR (entity = 'attempt' AND field = 'end')
         )
    ) AS has_open_conflicts
  FROM (SELECT 1 AS id) d
  LEFT JOIN sync_state s ON s.id = d.id
),
flags AS MATERIALIZED (
  SELECT
    synced,
    at_head,
    seeded_json,
    has_open_conflicts,
    CASE
      WHEN seeded_json IS NOT NULL AND json_valid(seeded_json)
       AND (CASE WHEN json_valid(seeded_json) THEN json_type(seeded_json) END) = 'array'
      THEN 1 ELSE 0
    END AS has_seeded,
    CASE
      WHEN synced = 0 THEN 1
      WHEN service_reasons IS NOT NULL
       AND json_valid(service_reasons)
       AND (CASE WHEN json_valid(service_reasons) THEN json_type(service_reasons) END) = 'array'
      THEN CASE
        WHEN EXISTS (SELECT 1 FROM json_each(service_reasons) WHERE type = 'text' AND value = 'issue_resolved')
         AND EXISTS (SELECT 1 FROM json_each(service_reasons) WHERE type = 'text' AND value = 'superseded_by_newer')
        THEN 1 ELSE 0
      END
      ELSE 0
    END AS orch_allowed
  FROM ctx
)
SELECT COALESCE(MAX(
  CASE
    WHEN (
      (COALESCE(a.role, 'worker') <> 'orchestrator' AND (
        i.id IS NULL
        OR s.category IS NULL OR s.category <> 'active'
        OR (i.checkout_agent IS NOT NULL AND i.checkout_agent <> a.agent)
        OR (a.claim_scope <> 'none' AND i.checkout_agent IS NULL)
        OR EXISTS (
          SELECT 1 FROM attempts b
           WHERE b.issue_id = a.issue_id
             AND (b.started_at, b.id) > (a.started_at, a.id)
             AND +b.state <> 'ended'
             AND COALESCE(b.role, 'worker') <> 'orchestrator'
             AND ((i.checkout_agent IS NOT NULL AND b.agent = i.checkout_agent)
               OR (i.checkout_agent IS NULL AND b.claim_scope = 'none'))
        )
      ))
      OR
      (f.orch_allowed = 1 AND a.role = 'orchestrator' AND (
        i.id IS NULL
        OR s.category IN ('done', 'cancelled')
      ))
    )
    AND (
      f.has_open_conflicts = 0
      OR NOT EXISTS (
        SELECT 1 FROM sync_conflicts c
         WHERE c.resolved_at IS NULL
           AND (
             (c.entity = 'issue' AND c.entity_id = a.issue_id AND c.field IN ('checkout_agent', 'checkout_at'))
             OR (c.entity = 'attempt' AND c.entity_id = a.id AND c.field = 'end')
           )
      )
    )
    THEN 2
    WHEN f.orch_allowed = 1 AND a.role = 'orchestrator' THEN 1
    ELSE 0
  END
), 0) AS state
  FROM flags f
  JOIN attempts a ON a.state <> 'ended'
  LEFT JOIN issues i ON i.id = a.issue_id
  LEFT JOIN workspace_statuses s ON s.id = i.status
 WHERE f.at_head = 1
   AND (
     (? IS NOT NULL AND a.device_id = ?)
     OR (a.device_id IS NULL AND (
       f.synced = 0
       OR (CASE WHEN f.has_seeded = 1 THEN EXISTS (SELECT 1 FROM json_each(f.seeded_json) WHERE type = 'text' AND value = a.id) ELSE 0 END) = 1
     ))
   )`;

const MAY_OWE_SUPERSEDED_ORCH_SQL = `WITH ctx AS MATERIALIZED (
  SELECT
    CASE WHEN s.cursor IS NOT NULL OR COALESCE(s.epoch, 0) > 0 THEN 1 ELSE 0 END AS synced,
    (SELECT value FROM meta WHERE key = 'attempts_seeded_here') AS seeded_json,
    EXISTS (
      SELECT 1 FROM sync_conflicts
       WHERE resolved_at IS NULL
         AND (
           (entity = 'issue' AND field IN ('checkout_agent', 'checkout_at'))
           OR (entity = 'attempt' AND field = 'end')
         )
    ) AS has_open_conflicts
  FROM (SELECT 1 AS id) d
  LEFT JOIN sync_state s ON s.id = d.id
),
flags AS MATERIALIZED (
  SELECT
    synced,
    seeded_json,
    has_open_conflicts,
    CASE
      WHEN seeded_json IS NOT NULL AND json_valid(seeded_json)
       AND (CASE WHEN json_valid(seeded_json) THEN json_type(seeded_json) END) = 'array'
      THEN 1 ELSE 0
    END AS has_seeded
  FROM ctx
),
local_open_orch AS MATERIALIZED (
  SELECT a.id, a.issue_id, a.agent
    FROM flags f
    JOIN attempts a ON a.state <> 'ended' AND a.role = 'orchestrator'
   WHERE (
     (? IS NOT NULL AND a.device_id = ?)
     OR (a.device_id IS NULL AND (
       f.synced = 0
       OR (CASE WHEN f.has_seeded = 1 THEN EXISTS (SELECT 1 FROM json_each(f.seeded_json) WHERE type = 'text' AND value = a.id) ELSE 0 END) = 1
     ))
   )
   AND (
     f.has_open_conflicts = 0
     OR NOT EXISTS (
       SELECT 1 FROM sync_conflicts c
        WHERE c.resolved_at IS NULL
          AND (
            (c.entity = 'issue' AND c.entity_id = a.issue_id AND c.field IN ('checkout_agent', 'checkout_at'))
            OR (c.entity = 'attempt' AND c.entity_id = a.id AND c.field = 'end')
          )
     )
   )
),
ranked AS (
  SELECT a.id,
         ROW_NUMBER() OVER (PARTITION BY a.agent ORDER BY a.started_at DESC, a.id DESC) AS rn
    FROM attempts a
   WHERE a.role = 'orchestrator'
     AND a.agent IN (SELECT DISTINCT agent FROM local_open_orch)
)
SELECT 1
  FROM local_open_orch l
  JOIN ranked r ON r.id = l.id
 WHERE r.rn > 1
 LIMIT 1`;

const OPEN_ATTEMPTS_FOR_OWN_ISSUES_SQL = `WITH own_issues AS MATERIALIZED (
  SELECT DISTINCT +a.issue_id AS issue_id
    FROM attempts a
   WHERE a.state <> 'ended'
     AND (
       (? IS NOT NULL AND a.device_id = ?)
       OR (a.device_id IS NULL AND (? = 0 OR EXISTS (
         SELECT 1 FROM json_each(?) WHERE type = 'text' AND value = a.id
       )))
     )
)
SELECT a.*,
       i.id AS issue_exists,
       i.checkout_agent AS issue_checkout_agent,
       i.completed_at AS issue_completed_at,
       i.cancelled_at AS issue_cancelled_at,
       s.category AS issue_category
  FROM attempts a
  LEFT JOIN issues i ON i.id = a.issue_id
  LEFT JOIN workspace_statuses s ON s.id = i.status
 WHERE a.state <> 'ended'
   AND a.issue_id IN (SELECT issue_id FROM own_issues)
 ORDER BY a.started_at, a.id`;

const OPEN_ORPHAN_CONFLICTS_SQL = `SELECT entity, entity_id
  FROM sync_conflicts
 WHERE resolved_at IS NULL
   AND (
     (entity = 'issue' AND field IN ('checkout_agent', 'checkout_at'))
     OR (entity = 'attempt' AND field = 'end')
   )`;

const NEWER_ORCHESTRATOR_BATCH_SQL = `WITH open_agents AS (
  SELECT DISTINCT agent FROM attempts WHERE state <> 'ended' AND role = 'orchestrator'
),
ordered AS (
  SELECT id,
         LEAD(started_at) OVER (PARTITION BY agent ORDER BY started_at ASC, id ASC) AS next_started_at
    FROM attempts
   WHERE role = 'orchestrator'
     AND agent IN (SELECT agent FROM open_agents)
)
SELECT id, next_started_at FROM ordered WHERE next_started_at IS NOT NULL`;

interface OpenAttemptWithFactsRow extends AttemptRow {
  issue_exists: string | null;
  issue_checkout_agent: string | null;
  issue_completed_at: string | null;
  issue_cancelled_at: string | null;
  issue_category: string | null;
}

interface BatchConcurrencyCache {
  byRole: { all: number; worker: number; orchestrator: number } | null;
  workspaceSyncedThrough: string | null | undefined;
  presence: PresenceCounts | null | undefined;
  isMine: (attempt: { id: string; deviceId: string | null }) => boolean;
}

/** One mutation's attempt work. A fresh one per call; it holds nothing between mutations. */
export class AttemptLedger {
  /** The attempt the last mutation opened, ended or changed, for the surfaces that return it. */
  private touched: string | null = null;
  /** Whether an attempt row was written since the last {@link takeDirty}. */
  private dirty = false;
  /** Transient concurrency cache held only for the duration of a {@link writeOrphanEnds} sweep. */
  private batchConcurrency: BatchConcurrencyCache | null = null;

  constructor(private readonly host: AttemptHost) {}

  private get db(): DatabaseSync {
    return this.host.db;
  }

  /** This device, as the journal knows it; null on a machine that never connected. */
  private deviceId(): string | null {
    return this.host.journal.deviceIdentity();
  }

  /** The attempt the most recent write returned, as it reads. */
  result(): QualifiedAttempt | null {
    if (this.touched === null) return null;
    const view = viewAttempt(this.db, this.touched);
    return view === null ? null : qualifyAttempt(this.db, view);
  }

  /** Forget which attempt the last command returned: a new command is starting. */
  forgetResult(): void {
    this.touched = null;
  }

  /** True once when an attempt row was written since the last call (the presence index's cue). */
  takeDirty(): boolean {
    const dirty = this.dirty;
    this.dirty = false;
    return dirty;
  }

  // ---------------------------------------------------------------- opening

  /**
   * Open an attempt as the side effect of `openedBy`. Returns the original attempt instead
   * when the idempotency key has been used on this issue before.
   */
  open(
    issue: { id: string; identifier: string },
    agent: string,
    openedBy: string,
    opts: AttemptOptions = {},
    claim?: AttemptClaim,
    /**
     * The opening mutation's own instant, when it has one (the row's `updated_at`): the
     * events it emits are stamped at or after it, so none of them reads as earlier than the
     * attempt it opened — which `reconstruct.ts` relies on to tell captured work from not.
     */
    mutationAt?: string,
    /** The lane. Only `openOrchestrator` passes `orchestrator`; every mutation hook opens a worker attempt. */
    role: "worker" | "orchestrator" = "worker",
    /**
     * The issue as it stood BEFORE the opening mutation, for the resume rule. Read after it,
     * an attempt orphaned because the issue left `active` reads revived the moment the
     * mutation moves the issue back, and the attempt that resumes it would link to nothing.
     */
    before?: IssueFacts,
  ): AttemptRecord {
    if (opts.idempotencyKey !== undefined) {
      const replay = attemptByKey(this.db, issue.id, opts.idempotencyKey);
      if (replay) {
        this.touched = replay.id;
        return replay;
      }
    }
    /**
     * An issue's attempts are ordered by `startedAt`, then a random `id`, so one opened in the
     * same millisecond as the one before it — an interruption reported and re-claimed by a
     * script — starts a millisecond later, and the order is the order they happened in.
     */
    const latest = (stmt(this.db, "SELECT MAX(started_at) AS at FROM attempts WHERE issue_id = ?").get(issue.id) as { at: string | null }).at;
    const now = mutationAt ?? this.host.journal.mutationAt();
    const at = latest !== null && now <= latest ? new Date(Date.parse(latest) + 1).toISOString() : now;
    // The resume rule is the worker lane's: an orchestrator attempt resumes nothing.
    const workers = role === "worker" ? attemptsOfIssue(this.db, issue.id).filter(isWorkerAttempt) : [];
    const resume = this.resumeFor(issue.id, workers, before);
    const missing: Record<string, string> = {};
    let harness: AttemptHarness | null = null;
    if (opts.harness !== undefined) {
      harness = {
        name: opts.harness,
        version: opts.harnessVersion ?? null,
        sessionRef: opts.harnessSession !== undefined ? sessionRefOf(opts.harness, opts.harnessSession) : opts.sessionRef ?? null,
        model: opts.model ?? null,
        provenance: "self_reported",
      };
      if (harness.version === null) missing["harness.version"] = "not_supplied";
      if (harness.sessionRef === null) missing["harness.sessionRef"] = "not_supplied";
      if (harness.model === null) missing["harness.model"] = "not_supplied";
    } else {
      missing.harness = "not_supplied";
    }
    let providerBinding: ProviderBinding | null = null;
    if (opts.account !== undefined) {
      const bound = telemetryConfig().bindings.filter(isKnownBinding).find((binding) => binding.accountRef === opts.account);
      providerBinding = {
        provider: opts.provider ?? bound?.provider ?? HARNESS_PROVIDER.get(opts.harness ?? "") ?? null,
        accountRef: opts.account,
        source: "flag",
      };
      if (providerBinding.provider === null) missing["providerBinding.provider"] = "not_supplied";
    } else if (opts.harness !== undefined) {
      const bound = bindingFor(telemetryConfig(), opts.harness);
      if (bound) providerBinding = { provider: bound.provider, accountRef: bound.accountRef, source: "machine_binding" };
      else missing.providerBinding = "no_binding_configured";
    } else {
      missing.providerBinding = "not_supplied";
    }
    const record: AttemptRecord = {
      id: randomUUID(),
      issueId: issue.id,
      agent,
      role,
      state: "running",
      outcome: null,
      endReason: null,
      endDetection: null,
      endedBy: null,
      openedBy,
      resumesAttemptId: resume.id,
      startedAt: at,
      endedAt: null,
      endedAtSource: null,
      deviceId: this.deviceId(),
      claim: claim ?? this.host.claimOf(issue.id),
      harness,
      providerBinding,
      estimateAtStart: this.host.estimateReading(
        issue.id,
        role === "worker" && workers.length === 0,
        harness?.model ?? null,
        at,
      ),
      idempotencyKey: opts.idempotencyKey ?? null,
      provenance: "recorded",
      missing,
    };
    insertAttempt(this.db, record);
    this.dirty = true;
    this.host.journal.record({ entity: "attempt", entityId: record.id, verb: "create", payload: attemptPayload(record), actor: agent });
    this.transition(record, {
      kind: "attempt_started",
      at,
      actor: agent,
      detection: null,
      reason: null,
      detail: { openedBy, resumesAttemptId: resume.id, ...(resume.contested ? { resumeBasis: "contested" } : {}) },
    });
    this.touched = record.id;
    return record;
  }

  /**
   * The resume rule: if the issue's latest attempt (by `startedAt`, then `id`) has
   * effectively ended `interrupted` or `orphaned`, the new attempt names it. Evaluated by
   * the opening device and stored, so it never changes afterwards.
   */
  private resumeFor(issueId: string, attempts: AttemptRecord[], before?: IssueFacts): { id: string | null; contested: boolean } {
    // "The latest attempt" is the latest WORKER attempt (`design/timing-semantics.md`).
    const latest = attempts[attempts.length - 1];
    if (!latest) return { id: null, contested: false };
    const evaluation = evaluateIssue(attempts, before ?? issueFacts(this.db, issueId), "read").get(latest.id)!;
    const orphaned = latest.state !== "ended" && evaluation.orphanReason !== null;
    const interrupted = latest.state === "ended" && latest.outcome === "interrupted";
    if (!orphaned && !interrupted) return { id: null, contested: false };
    return { id: latest.id, contested: evaluation.contested };
  }

  // ----------------------------------------------------------------- ending

  /**
   * The attempts a claim-clearing mutation ends: those effectively open on this device's own
   * rows as they stood BEFORE the mutation (all five clauses, no contested skip). Normally
   * one, the claim holder's; none when the claim predates attempts.
   */
  targets(issueId: string, before: IssueFacts): AttemptRecord[] {
    return effectivelyOpen(this.db, issueId, "own", before);
  }

  /** End one attempt, journaling all seven end fields and one transition. */
  end(
    attempt: AttemptRecord,
    fields: { outcome: string; endReason: string; endDetection: string; endedBy: string | null; endedAt: string; endedAtSource: string },
    transition: { kind: "attempt_ended" | "attempt_interrupted"; actor: string | null; reason: string | null; detail?: Record<string, unknown> },
  ): void {
    const end: AttemptEnd = {
      state: "ended",
      outcome: fields.outcome,
      endReason: fields.endReason,
      endDetection: fields.endDetection,
      endedBy: fields.endedBy,
      endedAt: fields.endedAt,
      endedAtSource: fields.endedAtSource,
    };
    writeEnd(this.db, attempt.id, end);
    this.dirty = true;
    this.host.journal.record({ entity: "attempt", entityId: attempt.id, verb: "update", payload: { ...endOf(end) }, actor: transition.actor });
    this.transition(
      { ...attempt, ...end },
      {
        kind: transition.kind,
        at: this.host.journal.mutationAt(),
        actor: transition.actor,
        detection: fields.endDetection,
        reason: transition.reason,
        detail: transition.kind === "attempt_ended" ? { outcome: fields.outcome, endReason: fields.endReason, ...(transition.detail ?? {}) } : (transition.detail ?? {}),
      },
    );
    this.touched = attempt.id;
  }

  /**
   * The ending a claim-clearing mutation writes: the default row for where it goes, or the
   * agent's explicit `failed`, which overrides it.
   */
  endByMutation(
    attempt: AttemptRecord,
    base: { outcome: string; endReason: string; inferred?: boolean; interrupted?: boolean },
    actor: string | null,
    opts: AttemptOptions | undefined,
  ): void {
    const now = this.host.journal.mutationAt();
    if (failsAttempt(opts)) {
      this.end(
        attempt,
        { outcome: "failed", endReason: opts!.reason!.trim(), endDetection: actor === attempt.agent ? "reported" : "by_other", endedBy: actor, endedAt: now, endedAtSource: "mutation" },
        { kind: "attempt_ended", actor, reason: opts!.reason!.trim() },
      );
      return;
    }
    if (base.inferred) {
      this.end(
        attempt,
        {
          outcome: base.outcome,
          endReason: base.endReason,
          endDetection: "inferred",
          endedBy: actor,
          endedAt: lastActivityOf(this.db, attempt.issueId, attempt.agent, attempt.startedAt),
          endedAtSource: "last_activity",
        },
        { kind: "attempt_interrupted", actor, reason: base.endReason },
      );
      return;
    }
    this.end(
      attempt,
      { outcome: base.outcome, endReason: base.endReason, endDetection: actor !== null && actor === attempt.agent ? "reported" : "by_other", endedBy: actor, endedAt: now, endedAtSource: "mutation" },
      { kind: base.interrupted ? "attempt_interrupted" : "attempt_ended", actor, reason: base.interrupted ? base.endReason : null },
    );
  }

  // ------------------------------------------------------- the store's hooks

  /** `checkout` created a new claim. */
  checkedOut(issue: { id: string; identifier: string; updated_at?: string }, agent: string, opts?: AttemptOptions, before?: IssueFacts): void {
    this.open(issue, agent, "checkout", opts, undefined, issue.updated_at, "worker", before);
  }

  /** `checkout --steal-if-stale` took the claim from `before.checkoutAgent`. */
  stolen(issue: { id: string; identifier: string; updated_at?: string }, agent: string, before: IssueFacts, opts?: AttemptOptions): void {
    for (const attempt of this.targets(issue.id, before)) {
      this.endByMutation(attempt, { outcome: "interrupted", endReason: "claim_stolen", inferred: true }, agent, undefined);
    }
    this.open(issue, agent, "steal", opts, undefined, issue.updated_at, "worker", before);
  }

  /**
   * Unlike reclaim this can never create or restart an attempt. Called inside the claim check.
   * `onlyIfMissing` leaves an attempt that already names a session, from its checkout or since, as it is.
   */
  attachSession(issueId: string, attemptId: string, actor: string, harness: string, sessionRef: string, model?: string, observed?: string | null, onlyIfMissing = false): boolean {
    assertHarness(harness);
    if (!/^[a-f0-9]{16}$/.test(sessionRef)) throw new StapleError("validation", "Expected a hashed session reference.");
    const workers = effectivelyOpen(this.db, issueId, "read");
    const worker = workers[0];
    if (workers.length !== 1 || !worker || worker.id !== attemptId || worker.agent !== actor ||
        worker.state !== "running" || !openedHere(this.db, worker, this.deviceId()) ||
        worker.claim.fencingToken !== this.host.claimOf(issueId).fencingToken) {
      throw new StapleError("conflict", "Select a running local attempt held by this actor.");
    }
    const transitions = transitionsOf(this.db, worker.id);
    if (onlyIfMissing && latestSessionOf(worker.harness, transitions) !== null) return false;
    if (worker.harness && worker.harness.name !== harness) throw new StapleError("conflict", "Different agent at checkout.");
    const otherWorkers = stmt(this.db, `SELECT a.id FROM attempts a
      WHERE a.id <> ? AND a.state <> 'ended' AND COALESCE(a.role, 'worker') = 'worker'
        AND (json_extract(a.harness, '$.sessionRef') = ? OR EXISTS (
          SELECT 1 FROM attempt_transitions t WHERE t.attempt_id = a.id
            AND t.kind = 'attempt_session_added' AND json_extract(t.detail, '$.sessionRef') = ?))`)
      .all(attemptId, sessionRef, sessionRef) as Array<{ id: string }>;
    if (otherWorkers.some(other => viewAttempt(this.db, other.id)?.state !== "ended") ||
        sessionHasOtherWorker(stapleHome(), sessionRef, attemptId)) {
      throw new StapleError("conflict", "Session may belong to another active worker. Verify its workspace and release the old claim first.");
    }
    const config = telemetryConfig();
    const binding = config.budgetCapture && observed
      ? config.bindings.filter(isKnownBinding).find(candidate => bindingDigest(harness, candidate) === observed)
      : null;
    const bound = viewAttempt(this.db, worker.id)?.providerBinding;
    if (bound && binding && (bound.accountRef !== binding.accountRef || (bound.provider && bound.provider !== binding.provider))) {
      throw new StapleError("conflict", "The configured account differs from checkout.");
    }
    const sessions = transitions.filter(t => t.kind === "attempt_session_added");
    if (worker.harness?.sessionRef === sessionRef || sessions.some(t => t.detail.sessionRef === sessionRef && t.detail.harness === harness)) return false;
    if (worker.harness?.sessionRef || sessions.some(t => t.detail.harness !== harness)) {
      throw new StapleError("conflict", "The checkout already identifies a different session.");
    }
    this.transition(worker, {
      kind: "attempt_session_added", at: this.host.journal.mutationAt(), actor, detection: "reported",
      reason: null, detail: {
        sessionRef, harness, source: "hook",
        ...(model ? { model } : {}),
        ...(!bound && binding ? {
          providerBinding: { accountRef: binding.accountRef, provider: binding.provider, source: "machine_binding" },
        } : {}),
      },
    });
    return true;
  }

  /**
   * The holder re-claimed an issue it already holds (the crash-recovery path). An open
   * attempt stays open — gaining an `attempt_session_added` when the harness session
   * differs, which is NOT an interruption — and otherwise a new attempt opens, `reclaim`.
   */
  reclaimed(issue: { id: string; identifier: string }, agent: string, opts: AttemptOptions = {}): void {
    if (opts.idempotencyKey !== undefined) {
      const replay = attemptByKey(this.db, issue.id, opts.idempotencyKey);
      if (replay) {
        this.touched = replay.id;
        return;
      }
    }
    const open = effectivelyOpen(this.db, issue.id, "own").find((attempt) => attempt.agent === agent);
    if (!open) {
      this.open(issue, agent, "reclaim", opts);
      return;
    }
    this.touched = open.id;
    if (opts.harness === undefined) return;
    const sessionRef = opts.harnessSession !== undefined ? sessionRefOf(opts.harness, opts.harnessSession) : opts.sessionRef;
    if (!sessionRef) return;
    // Against the session it runs in now: going back to an earlier one is a change too.
    if (latestSessionOf(open.harness, transitionsOf(this.db, open.id))?.sessionRef === sessionRef) return;
    this.transition(open, {
      kind: "attempt_session_added",
      at: this.host.journal.mutationAt(),
      actor: agent,
      detection: "reported",
      reason: null,
      detail: { sessionRef, harness: opts.harness, ...(opts.model !== undefined ? { model: opts.model } : {}) },
    });
  }

  /** `release`, plain or `--if-stale`. `before` is the issue as it stood. */
  released(issueId: string, before: IssueFacts, actor: string | null, stale: boolean, opts?: AttemptOptions): void {
    for (const attempt of this.targets(issueId, before)) {
      this.endByMutation(
        attempt,
        stale ? { outcome: "interrupted", endReason: "released_stale", inferred: true } : { outcome: "yielded", endReason: "released" },
        actor,
        opts,
      );
    }
  }

  /**
   * A status write moved the issue from `categoryBefore` to `categoryAfter`. Leaving
   * `active` ends the attempt by the category entered; entering it without a checkout opens
   * one with `claim.scope: "none"`, whose agent is the actor.
   */
  statusMoved(
    issue: { id: string; identifier: string; updated_at?: string },
    before: IssueFacts,
    categoryBefore: string | null,
    categoryAfter: string | null,
    actor: string | null,
    opts?: AttemptOptions,
  ): void {
    if (categoryBefore === "active" && categoryAfter !== "active") {
      for (const attempt of this.targets(issue.id, before)) this.endByMutation(attempt, outcomeForCategory(categoryAfter), actor, opts);
      return;
    }
    if (categoryBefore !== "active" && categoryAfter === "active") {
      this.open(issue, actor ?? "unknown", "status", opts, { scope: "none", fencingToken: null }, issue.updated_at, "worker", before);
    }
  }

  // ------------------------------------------------------------- reporting

  /**
   * `staple attempt pause|resume|milestone|heartbeat|interrupt`: an event on the issue's open
   * attempt. `conflict` when there is none in the state the event needs, `validation` for a
   * reason the event cannot carry.
   */
  record(
    issue: { id: string; identifier: string },
    event: string,
    actor: string,
    input: {
      reason?: string;
      label?: string;
      commentId?: string;
      document?: { key: string; revision: number };
      /** The lane to act in: `--role orchestrator` (MCP `role`). */
      role?: string;
      /** The attempt to act on, by id: the other way to name the lane. */
      attemptId?: string;
    },
  ): AttemptRecord {
    const attempt = this.chooseAttempt(issue, event, actor, input.role, input.attemptId);
    const reason = input.reason?.trim() || undefined;
    const at = this.host.journal.mutationAt();
    const detection = actor === attempt.agent ? "reported" : "by_other";
    switch (event) {
      case "pause": {
        if (attempt.state !== "running") throw new StapleError("conflict", `${issue.identifier}'s attempt is ${attempt.state}, not running: only a running attempt pauses.`);
        if (reason === undefined || !(PAUSE_REASONS as readonly string[]).includes(reason)) {
          throw new StapleError("validation", `A pause needs --reason, one of ${PAUSE_REASONS.join(", ")}.`);
        }
        this.setState(attempt, "paused", actor);
        this.transition(attempt, { kind: "attempt_paused", at, actor, detection, reason, detail: {} });
        break;
      }
      case "resume": {
        if (attempt.state !== "paused") throw new StapleError("conflict", `${issue.identifier}'s attempt is ${attempt.state}, not paused: only a paused attempt resumes.`);
        if (reason !== undefined && !ONE_LINE.test(reason)) throw new StapleError("validation", "A resume reason is one line.");
        this.setState(attempt, "running", actor);
        this.transition(attempt, { kind: "attempt_resumed", at, actor, detection, reason: reason ?? null, detail: {} });
        break;
      }
      case "milestone": {
        if (attempt.state !== "running") throw new StapleError("conflict", `${issue.identifier}'s attempt is ${attempt.state}, not running: a milestone is recorded on a running attempt.`);
        const label = input.label?.trim();
        if (!label || !ONE_LINE.test(label)) throw new StapleError("validation", "A milestone needs a one-line label (-m).");
        const detail: Record<string, unknown> = { label };
        if (input.commentId !== undefined) {
          if (!stmt(this.db, "SELECT 1 FROM comments WHERE id = ? AND issue_id = ?").get(input.commentId, issue.id)) {
            throw new StapleError("validation", `No comment ${input.commentId} on ${issue.identifier} to point the milestone at.`);
          }
          detail.commentId = input.commentId;
        }
        if (input.document !== undefined) {
          if (!stmt(this.db, "SELECT 1 FROM document_revisions WHERE issue_id = ? AND key = ? AND revision = ?").get(issue.id, input.document.key, input.document.revision)) {
            throw new StapleError("validation", `No document ${input.document.key} r${input.document.revision} on ${issue.identifier} to point the milestone at.`);
          }
          detail.document = { key: input.document.key, revision: input.document.revision };
        }
        this.transition(attempt, { kind: "attempt_milestone", at, actor, detection, reason: null, detail });
        break;
      }
      case "heartbeat": {
        /**
         * The session is still alive (`design/execution-telemetry.md`, "Heartbeat"): the newest
         * instant, upserted on the attempt's one row and never moved back. Machine-local and
         * silent: no transition, no event, no operation. It is not evidence of work, so the
         * attempt's timing is untouched; it keeps the holder's claim from reading as silent.
         * Running or paused both count: a paused attempt is still open and still held.
         */
        stmt(this.db, `INSERT INTO attempt_heartbeats (attempt_id, at) VALUES (?, ?)
             ON CONFLICT (attempt_id) DO UPDATE SET at = excluded.at WHERE excluded.at > attempt_heartbeats.at`)
          .run(attempt.id, at);
        break;
      }
      case "interrupt": {
        if (reason === undefined) throw new StapleError("validation", `An interruption needs --reason, one of ${REPORTED_INTERRUPT_REASONS.join(", ")}.`);
        if ((INFERRED_INTERRUPT_REASONS as readonly string[]).includes(reason) || ORPHAN_END_REASONS.has(reason)) {
          throw new StapleError("validation", `"${reason}" is written only by the mutation it names, never reported. A report gives one of ${REPORTED_INTERRUPT_REASONS.join(", ")}.`);
        }
        if (!(REPORTED_INTERRUPT_REASONS as readonly string[]).includes(reason)) {
          throw new StapleError("validation", `An interruption's reason is one of ${REPORTED_INTERRUPT_REASONS.join(", ")}; got "${reason}".`);
        }
        this.end(
          attempt,
          { outcome: "interrupted", endReason: reason, endDetection: detection, endedBy: actor, endedAt: at, endedAtSource: "mutation" },
          { kind: "attempt_interrupted", actor, reason },
        );
        break;
      }
      default:
        throw new StapleError("validation", `Unknown attempt event "${event}": use pause, resume, milestone, heartbeat or interrupt.`);
    }
    this.touched = attempt.id;
    return readAttempt(this.db, attempt.id)!;
  }

  /**
   * Which attempt an event acts on (`design/timing-semantics.md`, "Worker-lane scoping"):
   *
   *   - an attempt id names it, in either lane, when it is the actor's and effectively open;
   *   - `--role` names the lane, and the actor's open attempt in it is the one;
   *   - with neither, the actor's lane when it holds an attempt in one lane only, and a
   *     refusal when it holds one in each, because which one was meant is not ours to guess.
   *
   * The `open[0]` fallback — another actor interrupting the holder's attempt — is the worker
   * lane's alone: an orchestrator attempt is ended only by its own agent.
   */
  private chooseAttempt(
    issue: { id: string; identifier: string },
    event: string,
    actor: string,
    role: string | undefined,
    attemptId: string | undefined,
  ): AttemptRecord {
    if (role !== undefined && role !== "worker" && role !== "orchestrator") {
      throw new StapleError("validation", `--role is worker or orchestrator; got "${role}".`);
    }
    const workers = effectivelyOpen(this.db, issue.id, "own");
    const orchestrators = effectivelyOpenOrchestrators(this.db, issue.id);
    if (attemptId !== undefined) {
      const named = [...workers, ...orchestrators].find((candidate) => candidate.id === attemptId);
      if (!named || (named.agent !== actor && !(event === "interrupt" && isWorkerAttempt(named)))) {
        throw new StapleError("conflict", `${issue.identifier} has no open attempt ${attemptId} of ${actor}'s to ${event}.`, { issueId: issue.id, attemptId });
      }
      if (role !== undefined && laneOf(named) !== role) {
        throw new StapleError("validation", `Attempt ${attemptId} is in the ${laneOf(named)} lane, not ${role}.`);
      }
      return named;
    }
    const mineWorker = workers.find((candidate) => candidate.agent === actor);
    const mineOrchestrator = orchestrators.find((candidate) => candidate.agent === actor);
    if (role === undefined && mineWorker && mineOrchestrator) {
      throw new StapleError(
        "validation",
        `${actor} holds an open attempt in each lane on ${issue.identifier}: pass --role worker or --role orchestrator (MCP role), or the attempt id, to say which one to ${event}.`,
        { issueId: issue.id, workerAttemptId: mineWorker.id, orchestratorAttemptId: mineOrchestrator.id },
      );
    }
    const lane = role ?? (mineOrchestrator && !mineWorker ? "orchestrator" : "worker");
    if (lane === "orchestrator") {
      if (mineOrchestrator) return mineOrchestrator;
      throw new StapleError(
        "conflict",
        `${actor} has no open orchestrator attempt on ${issue.identifier} to ${event}. One opens with staple attempt open ${issue.identifier} --role orchestrator.`,
        { issueId: issue.id, heldBy: null },
      );
    }
    const attempt = mineWorker ?? (event === "interrupt" ? workers[0] : undefined);
    if (attempt) return attempt;
    const held = workers[0];
    throw new StapleError(
      "conflict",
      held
        ? `${issue.identifier}'s open attempt belongs to ${held.agent}, not ${actor}: only the holder can ${event} it.`
        : `${issue.identifier} has no open attempt to ${event}. An attempt opens with a checkout or a status write into the active category.`,
      { issueId: issue.id, heldBy: held?.agent ?? null },
    );
  }

  // ------------------------------------------------------- the orchestrator lane

  /**
   * `staple attempt open <ref> --role orchestrator`: an orchestrator attempt on the issue being
   * coordinated. The ONLY way an attempt gets `role: orchestrator` (`design/timing-semantics.md`,
   * "The orchestrator lane"). It changes neither the issue's status nor its claim, holds no
   * claim (`claim.scope: none`), and supersedes the agent's older orchestrator attempts by the
   * read-time rule, wherever they were opened.
   *
   * Re-opened by the same agent on the same issue while one is effectively open, it returns
   * that one: opening is idempotent per agent and issue.
   */
  openOrchestrator(issue: { id: string; identifier: string }, agent: string, opts: AttemptOptions = {}): AttemptRecord {
    const held = effectivelyOpenOrchestrators(this.db, issue.id).find((candidate) => candidate.agent === agent);
    if (held) {
      this.touched = held.id;
      return held;
    }
    return this.open(issue, agent, "orchestrate", opts, { scope: "none", fencingToken: null }, undefined, "orchestrator");
  }

  /**
   * `staple attempt end <ref> --role orchestrator`: the agent's open orchestrator attempt on the
   * issue ends `yielded`, reason `coordination_ended` — a real end, reported.
   */
  endOrchestrator(issue: { id: string; identifier: string }, agent: string, attemptId?: string): AttemptRecord {
    const attempt = this.chooseAttempt(issue, "end", agent, "orchestrator", attemptId);
    const at = this.host.journal.mutationAt();
    this.end(
      attempt,
      { outcome: "yielded", endReason: "coordination_ended", endDetection: "reported", endedBy: agent, endedAt: at, endedAtSource: "mutation" },
      { kind: "attempt_ended", actor: agent, reason: null },
    );
    return readAttempt(this.db, attempt.id)!;
  }

  /** Pause and resume change `state` alone, and still send all seven end fields as one unit. */
  private setState(attempt: AttemptRecord, state: "running" | "paused", actor: string): void {
    const end: AttemptEnd = { ...endOf(attempt), state };
    writeEnd(this.db, attempt.id, end);
    this.dirty = true;
    this.host.journal.record({ entity: "attempt", entityId: attempt.id, verb: "update", payload: { ...endOf(end) }, actor });
  }

  // --------------------------------------------------------- the orphan end

  /**
   * Write down, once, the end of every attempt this device opened that the rule now closes.
   *
   * A derivation is not monotonic — a status recategorized out of `active` and back, a
   * restore, a conflict resolution can make the clauses stop holding — so the opening
   * device journals a stored orphan end at the start of a mutating command, when a pull on
   * a synchronized workspace last reached the head of the log, for issues whose claim pair
   * it holds no open conflict on. All five clauses, against its own rows, no contested skip.
   * An ordinary `attempt.update`: `interrupted`, the clause's reason, `inferred`, dated at the
   * attempt's last activity.
   */
  /**
   * Whether a stored orphan end is owed by this device. Evaluated outside any transaction in
   * one indexed query (plus one window-function check only when a healthy local orchestrator
   * attempt is open), so healthy open attempts and foreign-device open attempts open no second
   * write transaction.
   */
  mayOweOrphanEnds(): boolean {
    if (!hasAttemptTables(this.db)) return false;
    const device = this.deviceId();
    const row = stmt(this.db, MAY_OWE_ORPHAN_ENDS_SQL).get(device, device) as { state: number };
    if (row.state === 2) return true;
    if (row.state === 0) return false;
    return stmt(this.db, MAY_OWE_SUPERSEDED_ORCH_SQL).get(device, device) !== undefined;
  }

  writeOrphanEnds(): number {
    // A database a store was opened on before its migrations ran (a test, a repair path).
    if (!hasAttemptTables(this.db)) return 0;
    const device = this.deviceId();
    const state = stmt(this.db, "SELECT epoch, cursor, head_reached_cursor FROM sync_state WHERE id = 1")
      .get() as { epoch: number; cursor: string | null; head_reached_cursor: string | null } | undefined;
    const synchronized = state !== undefined && (state.cursor !== null || state.epoch > 0);
    if (synchronized && (state!.head_reached_cursor === null || state!.head_reached_cursor !== state!.cursor)) return 0;
    const seeded = synchronized ? seededHere(this.db) : null;
    if (synchronized && device === null && seeded!.size === 0) return 0;
    const seededJson = seeded && seeded.size > 0 ? JSON.stringify([...seeded]) : "[]";
    const rows = stmt(this.db, OPEN_ATTEMPTS_FOR_OWN_ISSUES_SQL).all(
      device,
      device,
      synchronized ? 1 : 0,
      seededJson,
    ) as unknown as OpenAttemptWithFactsRow[];
    if (rows.length === 0) return 0;

    const isMine = (attempt: { id: string; deviceId: string | null }): boolean => {
      if (attempt.deviceId !== null) return device !== null && attempt.deviceId === device;
      return seeded === null || seeded.has(attempt.id);
    };

    const openByIssue = new Map<string, AttemptRecord[]>();
    const mineByIssue = new Map<string, AttemptRecord[]>();
    const factsByIssue = new Map<string, IssueFacts>();
    let hasLocalOrchestrator = false;
    for (const row of rows) {
      const attempt = toRecord(row);
      let openList = openByIssue.get(attempt.issueId);
      if (!openList) {
        openList = [];
        openByIssue.set(attempt.issueId, openList);
        factsByIssue.set(
          attempt.issueId,
          row.issue_exists === null
            ? { exists: false, active: false, checkoutAgent: null, category: null, completedAt: null, cancelledAt: null }
            : {
                exists: true,
                active: row.issue_category === "active",
                checkoutAgent: row.issue_checkout_agent,
                category: row.issue_category,
                completedAt: row.issue_completed_at,
                cancelledAt: row.issue_cancelled_at,
              },
        );
      }
      openList.push(attempt);
      if (isMine(attempt)) {
        let mineList = mineByIssue.get(attempt.issueId);
        if (!mineList) {
          mineList = [];
          mineByIssue.set(attempt.issueId, mineList);
        }
        mineList.push(attempt);
        if (!isWorkerAttempt(attempt)) hasLocalOrchestrator = true;
      }
    }
    if (mineByIssue.size === 0) return 0;

    const contestedIssues = new Set<string>();
    const disputedEnds = new Set<string>();
    for (const conflict of stmt(this.db, OPEN_ORPHAN_CONFLICTS_SQL).all() as Array<{ entity: string; entity_id: string }>) {
      if (conflict.entity === "issue") contestedIssues.add(conflict.entity_id);
      else if (conflict.entity === "attempt") disputedEnds.add(conflict.entity_id);
    }

    const orchAllowed = hasLocalOrchestrator && (!synchronized || serviceSettlesOrchestratorEnds(this.db));
    let newerOrchByAttempt: Map<string, string> | null = null;
    if (orchAllowed) {
      newerOrchByAttempt = new Map();
      for (const row of stmt(this.db, NEWER_ORCHESTRATOR_BATCH_SQL).all() as Array<{ id: string; next_started_at: string }>) {
        newerOrchByAttempt.set(row.id, row.next_started_at);
      }
    }

    let written = 0;
    this.batchConcurrency = { byRole: null, workspaceSyncedThrough: undefined, presence: undefined, isMine };
    try {
      for (const [issueId, mine] of mineByIssue) {
        if (contestedIssues.has(issueId)) continue;
        const openAttempts = openByIssue.get(issueId)!;
        const facts = factsByIssue.get(issueId)!;
        const evaluation = evaluateIssue(openAttempts, facts, "own");
        const scopedWorkerAgents = new Set<string>();
        for (const candidate of openAttempts) {
          if (isWorkerAttempt(candidate) && candidate.claim.scope !== "none") scopedWorkerAgents.add(candidate.agent);
        }
        const workerLaneContested = scopedWorkerAgents.size >= 2;
        for (const attempt of mine) {
          if (disputedEnds.has(attempt.id)) continue;
          /**
           * The orchestrator lane's own clauses, and its own end: the replicated evidence before
           * the clauses' earliest bound, which is what every device reads for it until this
           * stored end arrives, so the number does not move when it does.
           */
          const orchestrator = !isWorkerAttempt(attempt);
          // Only to a service whose fold settles this lane's reasons (`noteServiceOrphanReasons`, `sync.ts`).
          if (orchestrator && !orchAllowed) continue;
          let reason: string | null;
          let limit: string | null = null;
          if (orchestrator) {
            const removed = !facts.exists;
            const resolved = facts.exists && (facts.category === "done" || facts.category === "cancelled");
            const newerStartedAt = newerOrchByAttempt!.get(attempt.id) ?? null;
            reason = removed ? "issue_removed" : resolved ? "issue_resolved" : newerStartedAt !== null ? "superseded_by_newer" : null;
            if (reason !== null) limit = earliest(resolved ? rowBoundOf(facts) : null, newerStartedAt);
          } else {
            reason = evaluation.get(attempt.id)?.orphanReason ?? null;
          }
          if (reason === null) continue;
          const endedAt = orchestrator
            ? evidenceBefore(replicatedEvidence(this.db, attempt), attempt.startedAt, limit)
            : lastActivityOf(this.db, attempt.issueId, attempt.agent, attempt.startedAt);
          // Ending a non-contested worker orphan or an orchestrator orphan leaves the read-mode
          // effectively-open counts unchanged; a contested worker issue can resolve a contest.
          if (!orchestrator && workerLaneContested && this.batchConcurrency) this.batchConcurrency.byRole = null;
          this.end(
            attempt,
            {
              outcome: "interrupted",
              endReason: reason,
              endDetection: "inferred",
              endedBy: null,
              endedAt,
              endedAtSource: "last_activity",
            },
            { kind: "attempt_interrupted", actor: null, reason },
          );
          written += 1;
        }
      }
    } finally {
      this.batchConcurrency = null;
    }
    return written;
  }

  // -------------------------------------------------------------- transitions

  /**
   * One immutable transition: the row, its `attemptTransition.create`, and the local event
   * of the same name under the transition-derived key.
   */
  private transition(
    attempt: AttemptRecord,
    input: { kind: string; at: string; actor: string | null; detection: string | null; reason: string | null; detail: Record<string, unknown> },
  ): void {
    /**
     * Transitions are ordered by `at`, then `id`, and ids are random: two transitions of one
     * attempt inside one millisecond — a start and an end in a fast script — would be ordered
     * by chance. So an attempt's transitions written here are strictly increasing in `at`.
     */
    const last = (stmt(this.db, "SELECT MAX(at) AS at FROM attempt_transitions WHERE attempt_id = ?").get(attempt.id) as { at: string | null }).at;
    const at = last !== null && input.at <= last ? new Date(Date.parse(last) + 1).toISOString() : input.at;
    const transition: AttemptTransition = {
      id: randomUUID(),
      attemptId: attempt.id,
      kind: input.kind,
      at,
      actor: input.actor,
      detection: input.detection,
      reason: input.reason,
      detail: input.detail,
      concurrency: this.concurrency(attempt, at),
    };
    insertTransition(this.db, transition);
    // A new session changes what the presence index links readings by.
    this.dirty = true;
    this.host.journal.record({ entity: "attemptTransition", entityId: transition.id, verb: "create", payload: transitionPayload(transition), actor: input.actor });
    emitTransitionEvent(this.db, transition, attempt.issueId);
  }

  /**
   * What else was running when a transition happened, as this machine knows it. Every count
   * includes the attempt the transition belongs to, so `1` on an account means no other
   * attempt this machine started was open on it.
   */
  private concurrency(attempt: AttemptRecord, at: string): Record<string, unknown> {
    const missing: Record<string, string> = {};
    const batch = this.batchConcurrency;
    let byRole: { all: number; worker: number; orchestrator: number };
    if (batch) {
      if (batch.byRole === null) batch.byRole = countEffectivelyOpenByRole(this.db);
      byRole = batch.byRole;
    } else {
      byRole = countEffectivelyOpenByRole(this.db);
    }
    const selfEnded = attempt.state === "ended" ? 1 : 0;
    const openInWorkspace = byRole.all + selfEnded;
    const lane = laneOf(attempt);
    /** Both lanes count, because both spend provider budget; the split by `role` is reported beside the totals. */
    const openAttemptsInWorkspaceByRole = {
      worker: byRole.worker + (lane === "worker" ? selfEnded : 0),
      orchestrator: byRole.orchestrator + (lane === "orchestrator" ? selfEnded : 0),
    };
    const startedHere = (batch ? batch.isMine(attempt) : openedHere(this.db, attempt, this.deviceId())) ? 1 : 0;
    const accountRef = attempt.providerBinding?.accountRef ?? null;
    let counts: { all: number; account: number | null; worker?: number; orchestrator?: number } | null = null;
    try {
      let presence: PresenceCounts | null;
      if (batch) {
        if (batch.presence === undefined) batch.presence = presenceSnapshot();
        presence = batch.presence;
      } else {
        presence = presenceCounts();
      }
      counts = presence?.count(attempt.id, accountRef, attempt.providerBinding?.provider ?? null) ?? null;
    } catch {
      counts = null;
    }
    let storedOpenAttemptsStartedHere: number | null = null;
    let storedOpenAttemptsOnAccountStartedHere: number | null = null;
    let storedOpenAttemptsStartedHereByRole: { worker: number; orchestrator: number } | null = null;
    if (counts === null) {
      missing.storedOpenAttemptsStartedHere = "source_unavailable";
      missing.storedOpenAttemptsStartedHereByRole = "source_unavailable";
    } else {
      storedOpenAttemptsStartedHere = counts.all + startedHere;
      storedOpenAttemptsStartedHereByRole = {
        worker: (counts.worker ?? counts.all) + (lane === "worker" ? startedHere : 0),
        orchestrator: (counts.orchestrator ?? 0) + (lane === "orchestrator" ? startedHere : 0),
      };
    }
    if (accountRef === null) missing.storedOpenAttemptsOnAccountStartedHere = "no_provider_binding";
    else if (counts === null || counts.account === null) missing.storedOpenAttemptsOnAccountStartedHere = "source_unavailable";
    else storedOpenAttemptsOnAccountStartedHere = counts.account + startedHere;
    let workspaceSyncedThrough: string | null;
    if (batch) {
      if (batch.workspaceSyncedThrough === undefined) {
        const synced = stmt(this.db, "SELECT last_sync_at FROM sync_state WHERE id = 1").get() as { last_sync_at: string | null } | undefined;
        batch.workspaceSyncedThrough = synced?.last_sync_at ?? null;
      }
      workspaceSyncedThrough = batch.workspaceSyncedThrough;
    } else {
      const synced = stmt(this.db, "SELECT last_sync_at FROM sync_state WHERE id = 1").get() as { last_sync_at: string | null } | undefined;
      workspaceSyncedThrough = synced?.last_sync_at ?? null;
    }
    if (workspaceSyncedThrough === null) missing.workspaceSyncedThrough = "not_connected";
    return {
      observedAt: at,
      scope: "device",
      openAttemptsInWorkspace: openInWorkspace,
      openAttemptsInWorkspaceByRole,
      storedOpenAttemptsStartedHere,
      storedOpenAttemptsStartedHereByRole,
      storedOpenAttemptsOnAccountStartedHere,
      workspaceSyncedThrough,
      missing,
    };
  }
}

/**
 * Whether the service this workspace synchronizes with said its fold treats `issue_resolved`
 * and `superseded_by_newer` as stored orphan ends. A Worker from before the orchestrator lane
 * would take one for a real end and could keep it over a real `coordination_ended`, in its
 * snapshots and its backups; until it is redeployed the attempt stays derived, which every
 * device reads the same without it.
 */
function serviceSettlesOrchestratorEnds(db: DatabaseSync): boolean {
  const row = stmt(db, "SELECT value FROM meta WHERE key = 'service_orphan_end_reasons'").get() as { value: string } | undefined;
  if (!row) return false;
  try {
    const reasons = JSON.parse(row.value) as unknown;
    return Array.isArray(reasons) && reasons.includes("issue_resolved") && reasons.includes("superseded_by_newer");
  } catch {
    return false;
  }
}

/**
 * The stored orphan ends a sync owes, written in a scope of their own (`sync.ts`, after the
 * pull). Only the orphan write is reachable from here, so the host needs nothing else.
 */
export function writeOwnOrphanEnds(db: DatabaseSync, journal: Journal): number {
  const ledger = new AttemptLedger({
    db,
    journal,
    estimateReading: () => ({ estimatedSeconds: null, source: "none" }),
    claimOf: () => ({ scope: "local", fencingToken: null }),
  });
  return journal.run(() => ledger.writeOrphanEnds());
}

/** Re-exported for the store and the surfaces. */
export { viewAttempt, type AttemptView } from "./attempt-derive.js";
export { issueFacts, type IssueFacts } from "./attempt-derive.js";
