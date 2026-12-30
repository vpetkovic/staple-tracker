/**
 * Effort: agent work and orchestration on one issue, from REPLICATED data only
 * (`design/timing-semantics.md`, "Effort: work and orchestration").
 *
 * `workSeconds` reads the worker-lane attempt rows, their transitions, the replicated issue
 * row and the agent's replicated comments and document revisions. It never reads the local
 * `events` table, so `lastActivityOf` is out: every device computes the same number from the
 * same rows, a freshly hydrated one included, and the number does not move when a stored
 * end arrives.
 *
 * ## The end of each attempt
 *
 *   - a recorded end, reported or by another actor: the stored `endedAt`;
 *   - a recorded end, inferred (`claim_stolen`, `released_stale`): the later of the stored
 *     `endedAt` and the evidence before the successor (a steal) or the release instant (a
 *     stale release), because the stored end is the ending device's local `lastActivityOf`;
 *   - an orphan end, stored or derived: the evidence before the earliest limit — the
 *     successor, the row bound for `left_active` (worker lane), the clauses' earliest bound
 *     (orchestrator lane) — and, for a stored one, at or before its stored `endedAt`;
 *   - effectively open: the evidence before the successor, or all of it.
 *
 * Limits FILTER evidence and never clamp the end to themselves (`evidenceBefore`).
 */
import type { DatabaseSync } from "node:sqlite";
import { isOrphanEnd } from "../cloud/attempt-ends.js";
import { attemptsOfIssue, attemptsOfIssueIds, isWorkerAttempt, laneOf, transitionsOf, type AttemptRecord, type AttemptTransition } from "./attempt-records.js";
import {
  EVIDENCE_TRANSITIONS,
  batchLastActivity,
  batchNewerOrchestrators,
  batchSubtreeIds,
  buildAttemptView,
  earliest,
  evaluateIssue,
  evaluateLanes,
  evaluateOrchestratorWithNext,
  evidenceBefore,
  issueFacts,
  newerOrchestratorAttempt,
  replicatedEvidence,
  rowBoundOf,
  workedSql,
  type AttemptView,
  type Evaluation,
  type IssueFacts,
} from "./attempt-derive.js";

/** `sparse`: a gap longer than this between consecutive evidence instants inside working time. */
export const SPARSE_GAP_MS = 30 * 60 * 1000;
/** The capture-gap and clock-skew tolerance: one second. */
const TOLERANCE_MS = 1000;

/** The quality inputs a reading of effort can carry (`design/timing-semantics.md`, "Quality inputs"). */
/** The inputs themselves are listed once, in `quality.ts`, beside the level each sits at. */
import type { EffortInput } from "./quality.js";
import { stmt } from "../db.js";
export type { EffortInput };

/** One attempt's contribution. */
export interface AttemptEffort {
  readonly id: string;
  readonly role: "worker" | "orchestrator";
  readonly startedAt: string;
  /** The effective end the contribution runs to. */
  readonly end: string;
  readonly seconds: number;
  readonly provenance: string;
  readonly inputs: readonly EffortInput[];
}

/** One issue's own effort in one lane. */
export interface LaneEffort {
  /** The sum over the lane's attempts, or null when the lane has none. */
  readonly seconds: number | null;
  readonly attempts: readonly AttemptEffort[];
  readonly inputs: readonly EffortInput[];
  readonly reconstructed: boolean;
}

const ms = (iso: string): number => Date.parse(iso);
const secondsBetween = (from: string, to: string): number => Math.max(0, Math.floor((ms(to) - ms(from)) / 1000));

/** The paused intervals of an attempt, each clipped to `[start, end)`, from its transitions. */
export function pausesOf(transitions: readonly AttemptTransition[], start: string, end: string): Array<[string, string]> {
  if (transitions.length === 0 || end <= start) return [];
  const out: Array<[string, string]> = [];
  let pausedAt: string | null = null;
  for (let i = 0; i < transitions.length; i++) {
    const transition = transitions[i]!;
    if (transition.kind === "attempt_paused" && pausedAt === null) pausedAt = transition.at;
    else if (transition.kind === "attempt_resumed" && pausedAt !== null) {
      const from = pausedAt < start ? start : pausedAt;
      const to = transition.at > end ? end : transition.at;
      if (from < to) out.push([from, to]);
      pausedAt = null;
    }
  }
  if (pausedAt !== null) {
    const from = pausedAt < start ? start : pausedAt;
    if (from < end) out.push([from, end]);
  }
  return out;
}

/** Seconds of `[start, end)` minus the paused seconds inside it, floored as `attempt.activeSeconds` floors them. */
export function contribution(transitions: readonly AttemptTransition[], start: string, end: string): number {
  if (end <= start) return 0;
  const paused = pausesOf(transitions, start, end).reduce((sum, [from, to]) => sum + secondsBetween(from, to), 0);
  return Math.max(0, secondsBetween(start, end) - paused);
}

/**
 * True when two consecutive evidence instants inside working time are more than 30 minutes
 * apart once the paused time between them is taken out. The bounds of the working time count
 * as evidence: a silence up to the end is a gap like any other.
 */
function isSparse(
  instants: readonly string[],
  start: string,
  end: string,
  startMs: number,
  endMs: number,
  pausesMs: ReadonlyArray<[number, number]>,
): boolean {
  if (endMs <= startMs) return false;
  if (endMs - startMs <= SPARSE_GAP_MS) return false;
  // `instants` is already sorted ascending in callers (`replicatedEvidence` and `getEvidence`).
  let prevMs = startMs;
  for (let i = 0; i <= instants.length; i++) {
    let currMs: number;
    if (i < instants.length) {
      const at = instants[i]!;
      if (at <= start || at >= end) continue;
      currMs = ms(at);
    } else {
      currMs = endMs;
    }
    let gap = currMs - prevMs;
    if (gap > SPARSE_GAP_MS) {
      for (let p = 0; p < pausesMs.length; p++) {
        const [pausedFrom, pausedTo] = pausesMs[p]!;
        const overlap = Math.min(currMs, pausedTo) - Math.max(prevMs, pausedFrom);
        if (overlap > 0) gap -= overlap;
      }
      if (gap > SPARSE_GAP_MS) return true;
    }
    prevMs = currMs;
  }
  return false;
}

/** The next attempt of the same lane after `attempt` by `startedAt` then `id`: its successor limit. */
function successorOf(lane: readonly AttemptRecord[], attempt: AttemptRecord): string | null {
  const index = lane.findIndex((candidate) => candidate.id === attempt.id);
  return index >= 0 && index + 1 < lane.length ? lane[index + 1]!.startedAt : null;
}

/** The effective end of one attempt, and what reading it that way costs. */
export function effectiveEnd(
  attempt: AttemptRecord,
  transitions: readonly AttemptTransition[],
  evidence: readonly string[],
  evaluation: Evaluation | undefined,
  facts: IssueFacts,
  next: string | null,
): { end: string; inputs: EffortInput[] } {
  const inputs: EffortInput[] = [];
  const orchestrator = laneOf(attempt) === "orchestrator";
  const stored = attempt as unknown as Record<string, unknown>;
  if (attempt.state === "ended") {
    const endedAt = attempt.endedAt ?? attempt.startedAt;
    if (isOrphanEnd(stored)) {
      // A stored orphan end: the evidence before the limits, and at or before the stored end.
      let limit: string | null = next;
      if (!orchestrator && attempt.endReason === "left_active") {
        const bound = rowBoundOf(facts);
        if (bound === null && facts.exists) inputs.push("end_unbounded");
        limit = earliest(limit, bound);
      }
      if (orchestrator && attempt.endReason === "issue_resolved") limit = earliest(limit, rowBoundOf(facts));
      return { end: evidenceBefore(evidence, attempt.startedAt, limit, endedAt), inputs };
    }
    if (attempt.endDetection === "inferred" && (attempt.endReason === "claim_stolen" || attempt.endReason === "released_stale")) {
      const limit =
        attempt.endReason === "claim_stolen"
          ? next
          : ([...transitions].reverse().find((transition) => transition.kind === "attempt_interrupted")?.at ?? next);
      const derived = evidenceBefore(evidence, attempt.startedAt, limit);
      return { end: derived > endedAt ? derived : endedAt, inputs };
    }
    return { end: endedAt, inputs };
  }
  if (evaluation?.orphanReason) {
    // A derived orphan end: provisional until the opening device writes the stored one.
    inputs.push("orphan_provisional");
    let limit: string | null;
    if (orchestrator) limit = earliest(next, evaluation.limit ?? null);
    else {
      limit = next;
      if (evaluation.orphanReason === "left_active") {
        const bound = rowBoundOf(facts);
        if (bound === null) inputs.push("end_unbounded");
        limit = earliest(limit, bound);
      }
    }
    return { end: evidenceBefore(evidence, attempt.startedAt, limit), inputs };
  }
  return { end: evidenceBefore(evidence, attempt.startedAt, next), inputs };
}

export interface IssueEffortResult {
  readonly workers: LaneEffort;
  readonly orchestrators: LaneEffort;
  readonly firstWorkerStart: string | null;
}

const EMPTY_LANE: LaneEffort = { seconds: null, attempts: [], inputs: [], reconstructed: false };
export const EMPTY_ISSUE_EFFORT: IssueEffortResult = { workers: EMPTY_LANE, orchestrators: EMPTY_LANE, firstWorkerStart: null };
const MISSING_ISSUE_FACTS: IssueFacts = { exists: false, active: false, checkoutAgent: null, category: null, completedAt: null, cancelledAt: null };

function computeIssueEffort(
  attempts: readonly AttemptRecord[],
  facts: IssueFacts,
  evaluation: ReadonlyMap<string, Evaluation>,
  endDisputed: ReadonlySet<string>,
  transitionsOfAttempt: (attempt: AttemptRecord) => readonly AttemptTransition[],
  evidenceOfAttempt: (attempt: AttemptRecord, transitions: readonly AttemptTransition[]) => readonly string[],
  nextOrchestratorOfAttempt: (attempt: AttemptRecord) => string | null,
): IssueEffortResult {
  const workers = attempts.filter((attempt) => laneOf(attempt) === "worker");
  const orchestrators = attempts.filter((attempt) => laneOf(attempt) === "orchestrator");

  const lane = (members: readonly AttemptRecord[], role: "worker" | "orchestrator"): LaneEffort => {
    if (members.length === 0) return EMPTY_LANE;
    const out: AttemptEffort[] = [];
    const laneInputs = new Set<EffortInput>();
    for (const attempt of members) {
      const transitions = transitionsOfAttempt(attempt);
      const evidence = evidenceOfAttempt(attempt, transitions);
      /**
       * The successor limit: the next worker attempt on the issue; for an orchestrator, the
       * agent's next orchestrator attempt anywhere in the workspace (clause 3's bound), so one
       * agent's orchestration never overlaps itself.
       */
      const next = role === "worker" ? successorOf(members, attempt) : nextOrchestratorOfAttempt(attempt);
      const read = evaluation.get(attempt.id);
      const { end, inputs } = effectiveEnd(attempt, transitions, evidence, read, facts, next);
      const attemptInputs = new Set<EffortInput>(inputs);
      if (read?.contested || endDisputed.has(attempt.id)) attemptInputs.add("contested");
      const startMs = ms(attempt.startedAt);
      const endMs = ms(end);
      if (endMs + TOLERANCE_MS < startMs) attemptInputs.add("clock_skew");
      const bound = rowBoundOf(facts);
      if (bound !== null && ms(bound) + TOLERANCE_MS < startMs) attemptInputs.add("clock_skew");
      const pauses = end > attempt.startedAt ? pausesOf(transitions, attempt.startedAt, end) : [];
      const pausesMs: Array<[number, number]> = pauses.length === 0 ? [] : pauses.map(([from, to]) => [ms(from), ms(to)]);
      if (isSparse(evidence, attempt.startedAt, end, startMs, endMs, pausesMs)) attemptInputs.add("sparse");
      for (const input of attemptInputs) laneInputs.add(input);
      let seconds = 0;
      if (end > attempt.startedAt) {
        let paused = 0;
        for (let p = 0; p < pausesMs.length; p++) {
          paused += Math.max(0, Math.floor((pausesMs[p]![1] - pausesMs[p]![0]) / 1000));
        }
        seconds = Math.max(0, Math.max(0, Math.floor((endMs - startMs) / 1000)) - paused);
      }
      out.push({
        id: attempt.id,
        role,
        startedAt: attempt.startedAt,
        end,
        seconds,
        provenance: attempt.provenance,
        inputs: [...attemptInputs].sort(),
      });
    }
    return {
      seconds: out.reduce((sum, attempt) => sum + attempt.seconds, 0),
      attempts: out,
      inputs: [...laneInputs].sort(),
      reconstructed: out.some((attempt) => attempt.provenance === "reconstructed"),
    };
  };

  return { workers: lane(workers, "worker"), orchestrators: lane(orchestrators, "orchestrator"), firstWorkerStart: workers[0]?.startedAt ?? null };
}

/**
 * One issue's own effort, both lanes, from replicated data. `workers` is `ownWorkSeconds`'
 * measurement; `orchestrators` the issue's own orchestration (children not included).
 */
export function issueEffort(db: DatabaseSync, issueId: string): IssueEffortResult {
  const attempts = attemptsOfIssue(db, issueId);
  const facts = issueFacts(db, issueId);
  const evaluation = evaluateLanes(db, attempts, facts, "read");
  /**
   * Two devices ended one attempt differently, and nobody has settled it: each holds its own end,
   * so the contribution is this device's reading of an open question (`conflicts.ts`, the
   * attempt's `end`). Contested, as the telemetry contract has it, until the record is resolved.
   */
  const endDisputed = new Set(
    (stmt(db, "SELECT entity_id AS id FROM sync_conflicts WHERE entity = 'attempt' AND field = 'end' AND resolved_at IS NULL")
      .all() as Array<{ id: string }>).map((row) => row.id),
  );
  return computeIssueEffort(
    attempts,
    facts,
    evaluation,
    endDisputed,
    (attempt) => transitionsOf(db, attempt.id),
    (attempt, transitions) => replicatedEvidence(db, attempt, transitions),
    (attempt) => newerOrchestratorAttempt(db, attempt)?.startedAt ?? null,
  );
}

export interface BatchEffortData {
  readonly effortByIssue: Map<string, IssueEffortResult>;
  readonly attemptsByIssue: Map<string, AttemptRecord[]>;
  readonly transitionsByAttempt: Map<string, AttemptTransition[]>;
  readonly evaluationByIssue: Map<string, Map<string, Evaluation>>;
  readonly evidenceByAttempt: Map<string, string[]>;
  readonly orchestratorSubtrees: Map<string, string[]>;
}

/**
 * Batched equivalent of {@link issueEffort} over pre-fetched `attempts` and `transitions`:
 * runs a constant number of SQL queries (0 when `attempts` is empty, 2-4 otherwise) instead of
 * N+1 per issue and per attempt.
 */
export function batchEffortsForAttempts(
  db: DatabaseSync,
  attempts: readonly AttemptRecord[],
  transitions: readonly AttemptTransition[],
  factsByIssue: ReadonlyMap<string, IssueFacts>,
): BatchEffortData {
  const effortByIssue = new Map<string, IssueEffortResult>();
  const attemptsByIssue = new Map<string, AttemptRecord[]>();
  const transitionsByAttempt = new Map<string, AttemptTransition[]>();
  const evaluationByIssue = new Map<string, Map<string, Evaluation>>();
  const evidenceByAttempt = new Map<string, string[]>();
  const orchestratorSubtrees = new Map<string, string[]>();
  if (attempts.length === 0) {
    return { effortByIssue, attemptsByIssue, transitionsByAttempt, evaluationByIssue, evidenceByAttempt, orchestratorSubtrees };
  }

  for (const attempt of attempts) {
    let list = attemptsByIssue.get(attempt.issueId);
    if (!list) attemptsByIssue.set(attempt.issueId, (list = []));
    list.push(attempt);
  }
  for (const transition of transitions) {
    let list = transitionsByAttempt.get(transition.attemptId);
    if (!list) transitionsByAttempt.set(transition.attemptId, (list = []));
    list.push(transition);
  }

  const endDisputed = new Set(
    (stmt(db, "SELECT entity_id AS id FROM sync_conflicts WHERE entity = 'attempt' AND field = 'end' AND resolved_at IS NULL")
      .all() as Array<{ id: string }>).map((row) => row.id),
  );
  const newerOrchs = batchNewerOrchestrators(db, attempts);
  const orchestratorIssueIds = [...new Set(attempts.filter((attempt) => !isWorkerAttempt(attempt)).map((attempt) => attempt.issueId))];
  if (orchestratorIssueIds.length > 0) {
    for (const [root, ids] of batchSubtreeIds(db, orchestratorIssueIds)) orchestratorSubtrees.set(root, ids);
  }

  const evidenceIssueIds = new Set<string>(attemptsByIssue.keys());
  for (const ids of orchestratorSubtrees.values()) for (const id of ids) evidenceIssueIds.add(id);
  const jsonEvidenceIds = JSON.stringify([...evidenceIssueIds]);
  const written = stmt(
    db,
    `SELECT issue_id, author, created_at AS at FROM comments
      WHERE ${workedSql(db)} AND issue_id IN (SELECT value FROM json_each(?))
     UNION ALL
     SELECT issue_id, author, created_at AS at FROM document_revisions
      WHERE author IS NOT NULL AND issue_id IN (SELECT value FROM json_each(?))`,
  ).all(jsonEvidenceIds, jsonEvidenceIds) as Array<{ issue_id: string; author: string; at: string }>;
  const writing = new Map<string, string[]>();
  for (const { issue_id, author, at } of written) {
    const key = `${issue_id}\0${author}`;
    let list = writing.get(key);
    if (!list) writing.set(key, (list = []));
    list.push(at);
  }

  const getEvidence = (attempt: AttemptRecord, moves: readonly AttemptTransition[]): string[] => {
    const cached = evidenceByAttempt.get(attempt.id);
    if (cached !== undefined) return cached;
    const instants: string[] = [];
    for (let i = 0; i < moves.length; i++) {
      const move = moves[i]!;
      if (EVIDENCE_TRANSITIONS.has(move.kind)) instants.push(move.at);
    }
    const scope = isWorkerAttempt(attempt) ? [attempt.issueId] : (orchestratorSubtrees.get(attempt.issueId) ?? [attempt.issueId]);
    for (let s = 0; s < scope.length; s++) {
      const entries = writing.get(`${scope[s]!}\0${attempt.agent}`);
      if (!entries) continue;
      for (let e = 0; e < entries.length; e++) {
        const at = entries[e]!;
        if (at > attempt.startedAt) instants.push(at);
      }
    }
    if (instants.length > 1) instants.sort();
    evidenceByAttempt.set(attempt.id, instants);
    return instants;
  };

  for (const [issueId, issueAttempts] of attemptsByIssue) {
    const facts = factsByIssue.get(issueId) ?? MISSING_ISSUE_FACTS;
    const evaluation = evaluateIssue(issueAttempts, facts, "read");
    for (const attempt of issueAttempts) {
      if (!isWorkerAttempt(attempt)) {
        evaluation.set(attempt.id, evaluateOrchestratorWithNext(attempt, facts, newerOrchs.get(attempt.id) ?? null));
      }
    }
    evaluationByIssue.set(issueId, evaluation);
    effortByIssue.set(
      issueId,
      computeIssueEffort(
        issueAttempts,
        facts,
        evaluation,
        endDisputed,
        (attempt) => transitionsByAttempt.get(attempt.id) ?? [],
        getEvidence,
        (attempt) => newerOrchs.get(attempt.id)?.startedAt ?? null,
      ),
    );
  }

  return { effortByIssue, attemptsByIssue, transitionsByAttempt, evaluationByIssue, evidenceByAttempt, orchestratorSubtrees };
}

export interface BatchIssueTelemetry {
  readonly effortByIssue: Map<string, IssueEffortResult>;
  readonly viewsByIssue: Map<string, AttemptView[]>;
  readonly transitionsByAttempt: Map<string, AttemptTransition[]>;
  readonly attemptsById: Map<string, AttemptRecord>;
}

/**
 * Batched effort + (optionally) attempt views for `timingFor`: replaces per-issue `issueEffort`,
 * `viewsOfIssue` and per-attempt `transitionsOf` with a constant number of SQL queries.
 */
export function batchIssueTelemetry(
  db: DatabaseSync,
  issueIds: readonly string[],
  factsByIssue: ReadonlyMap<string, IssueFacts>,
  identifiersByIssue: ReadonlyMap<string, string | null>,
  asOf: string,
  includeViews = true,
): BatchIssueTelemetry {
  const { attempts, transitions } = attemptsOfIssueIds(db, issueIds);
  const attemptsById = new Map(attempts.map((attempt) => [attempt.id, attempt]));
  const batch = batchEffortsForAttempts(db, attempts, transitions, factsByIssue);
  const viewsByIssue = new Map<string, AttemptView[]>();
  if (attempts.length === 0 || !includeViews) {
    return { effortByIssue: batch.effortByIssue, viewsByIssue, transitionsByAttempt: batch.transitionsByAttempt, attemptsById };
  }

  // Only stored-open worker attempts and non-orphaned stored-open orchestrator attempts read local lastActivityOf.
  const activityIssueIds = new Set<string>();
  for (const [issueId, issueAttempts] of batch.attemptsByIssue) {
    const evaluation = batch.evaluationByIssue.get(issueId)!;
    for (const attempt of issueAttempts) {
      if (attempt.state === "ended") continue;
      const evalEntry = evaluation.get(attempt.id)!;
      const orphaned = evalEntry.orphanReason !== null;
      if (isWorkerAttempt(attempt)) {
        activityIssueIds.add(issueId);
      } else if (!orphaned) {
        for (const id of batch.orchestratorSubtrees.get(issueId) ?? [issueId]) activityIssueIds.add(id);
      }
    }
  }
  const lastActivity = batchLastActivity(db, [...activityIssueIds]);

  for (const [issueId, issueAttempts] of batch.attemptsByIssue) {
    const evaluation = batch.evaluationByIssue.get(issueId)!;
    const identifier = identifiersByIssue.get(issueId) ?? null;
    const views = issueAttempts.map((attempt, index) => {
      const evalEntry = evaluation.get(attempt.id)!;
      const storedOpen = attempt.state !== "ended";
      const orphaned = storedOpen && evalEntry.orphanReason !== null;
      const orchestrator = !isWorkerAttempt(attempt);
      const moves = batch.transitionsByAttempt.get(attempt.id) ?? [];
      let lastActivityAt: string;
      if (!storedOpen) {
        lastActivityAt = attempt.endedAt ?? attempt.startedAt;
      } else if (orchestrator && orphaned) {
        const evidence = batch.evidenceByAttempt.get(attempt.id) ?? [];
        lastActivityAt = evidenceBefore(evidence, attempt.startedAt, evalEntry.limit ?? null);
      } else if (orchestrator) {
        let newest = attempt.startedAt;
        for (const id of batch.orchestratorSubtrees.get(issueId) ?? [issueId]) {
          const at = lastActivity.get(`${id}\0${attempt.agent}`);
          if (at && at > newest) newest = at;
        }
        lastActivityAt = newest;
      } else {
        const at = lastActivity.get(`${issueId}\0${attempt.agent}`);
        lastActivityAt = at && at > attempt.startedAt ? at : attempt.startedAt;
      }
      return buildAttemptView(attempt, index + 1, evalEntry, identifier, issueAttempts, moves, lastActivityAt, asOf);
    });
    viewsByIssue.set(issueId, views);
  }

  return { effortByIssue: batch.effortByIssue, viewsByIssue, transitionsByAttempt: batch.transitionsByAttempt, attemptsById };
}

/** What {@link inferredEndsOf} reads of an attempt view. */
type EndedView = { id: string; role: string; state: string; storedState: string; endDetection: string | null; endReason: string | null };

/**
 * The corrected end of each worker attempt whose end was inferred rather than written by the
 * mutation that ended it, by attempt id: the end {@link effectiveEnd} gives `workSeconds`. The
 * elapsed partition and the chain link (`resumeGapSeconds`) read it too, so the three agree.
 *
 * - A recorded end inferred by a steal or a stale release (`claim_stolen`, `released_stale`):
 *   its stored `endedAt` is the ending device's own `lastActivityOf`, which misses evidence
 *   that had not reached that device.
 * - An orphan end, stored or derived: its `endedAtBound` and its stored end are the opener's
 *   `lastActivityOf`, which counts the resuming attempt's own activity when the same agent
 *   resumed.
 */
export function inferredEndsOf(views: readonly EndedView[], workers: LaneEffort): Map<string, string> {
  const effortEnd = new Map(workers.attempts.map((attempt) => [attempt.id, attempt.end]));
  const out = new Map<string, string>();
  for (const view of views) {
    if (view.role !== "worker" || view.state !== "ended") continue;
    const inferred = view.endDetection === "derived" || (view.storedState === "ended" && view.endDetection === "inferred");
    if (!inferred) continue;
    const end = effortEnd.get(view.id);
    if (end !== undefined) out.set(view.id, end);
  }
  return out;
}

/** True when the row's `startedAt` is more than one second before the first worker attempt: work before it has no attempt. */
export function hasCaptureGap(rowStartedAt: string | null, firstWorkerStart: string | null): boolean {
  return rowStartedAt !== null && firstWorkerStart !== null && ms(firstWorkerStart) - ms(rowStartedAt) > TOLERANCE_MS;
}
