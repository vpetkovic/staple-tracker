/**
 * The Flows lens' input: one workspace's stage history and the work beside it, as plain rows.
 *
 * Replicated data only, the rule of `rows.ts`: `flow_stage_entries`, `flow_versions`, the ticket's own
 * row and its attempts, never the local event log. A ticket on Staple's own flow has no history, so
 * nothing here has to leave it out. A voided ticket is left out by the one rule there is
 * (`visibility.ts`), and so out of every figure and of the tickets behind each.
 *
 * A read is the same few statements however many tickets there are. An attempt's end is the one
 * `effectiveEnd` gives every other reading of effort; only the evidence it goes by is fetched for all
 * the attempts at once.
 */
import type { DatabaseSync } from "node:sqlite";
import type { FlowPayload } from "../flow-records.js";
import type { Flow } from "../flows/model.js";
import { evaluateIssue, EVIDENCE_TRANSITIONS, workedSql, type IssueFacts } from "../telemetry/attempt-derive.js";
import { attemptsOfIssues, isWorkerAttempt, type AttemptRecord, type AttemptTransition } from "../telemetry/attempt-records.js";
import { contribution, effectiveEnd } from "../telemetry/effort.js";
import { readableFlow } from "../ticket-flow.js";
import { hasColumn, visibleSql } from "../visibility.js";
import { ANALYTICS_DEFINITIONS } from "./metrics.js";

/** One attempt: its span in epoch milliseconds, and the hours it counts for in milliseconds, spread evenly over it. */
export interface Work {
  readonly from: number;
  readonly to: number;
  readonly effort: number;
}

export interface FlowVersionRow {
  readonly flowId: string;
  readonly versionId: string;
  /** Its place among its flow's versions. */
  readonly number: number;
  /** Null when this build cannot read it. */
  readonly flow: Flow | null;
  readonly head: boolean;
  /** Its flow was removed. */
  readonly retired: boolean;
}

export interface FlowLine {
  readonly flowId: string;
  readonly versionId: string;
  readonly stage: string;
  readonly round: number;
  readonly kind: FlowPayload<"flowStage">["kind"];
  readonly stateVersion: number;
  readonly outcome: string | null;
  readonly toStage: string | null;
  readonly gates: ReadonlyArray<{ readonly gate: string; readonly state: string }>;
  /** The paths that were tried, in order. */
  readonly tried: ReadonlyArray<{ readonly kind: string; readonly holds: boolean | null }>;
  readonly detail: Readonly<Record<string, unknown>>;
  readonly at: string;
}

export interface FlowTicket {
  readonly id: string;
  readonly identifier: string;
  readonly title: string;
  readonly category: string | null;
  readonly startedAt: string | null;
  /** Its place now. */
  readonly flowId: string | null;
  readonly versionId: string | null;
  readonly stage: string | null;
  readonly round: number;
  readonly stateVersion: number | null;
  /** In the order they happened: `state_version` says, because the clocks of two devices may not agree. */
  readonly lines: readonly FlowLine[];
  /** Its worker attempts, as `metrics.ts` counts them: pauses left out, and at most `attemptCapHours` each. */
  readonly work: readonly Work[];
}

export interface FlowRows {
  readonly slug: string;
  readonly versions: readonly FlowVersionRow[];
  readonly tickets: readonly FlowTicket[];
}

const ON_FLOWS = "SELECT issue_id FROM flow_stage_entries";

/** One workspace's flow rows. Empty for a database from before flows, which a hub can hold beside newer ones. */
export function readFlowRows(db: DatabaseSync, slug: string): FlowRows {
  if (!hasColumn(db, "issues", "flow_id")) return { slug, versions: [], tickets: [] };
  const versions = readVersions(db);
  if (versions.length === 0) return { slug, versions, tickets: [] };

  const issues = db.prepare(`SELECT i.id, i.identifier, i.title, s.category, i.started_at, i.completed_at, i.cancelled_at, i.checkout_agent,
      i.flow_id, i.flow_version_id, i.flow_stage, i.flow_round, i.flow_state_version
      FROM issues i LEFT JOIN workspace_statuses s ON s.id = i.status
      WHERE i.id IN (${ON_FLOWS}) AND ${visibleSql(db, "i")} ORDER BY i.created_at, i.id`).all() as unknown as IssueRow[];
  const lines = readLines(db);
  const work = readWork(db, issues);
  return {
    slug, versions,
    tickets: issues.map((row) => ({
      id: row.id, identifier: row.identifier, title: row.title, category: row.category, startedAt: row.started_at,
      flowId: row.flow_id, versionId: row.flow_version_id, stage: row.flow_stage, round: row.flow_round ?? 1, stateVersion: row.flow_state_version,
      lines: lines.get(row.id) ?? [], work: work.get(row.id) ?? [],
    })),
  };
}

interface IssueRow {
  id: string;
  identifier: string;
  title: string;
  category: string | null;
  started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  checkout_agent: string | null;
  flow_id: string | null;
  flow_version_id: string | null;
  flow_stage: string | null;
  flow_round: number | null;
  flow_state_version: number | null;
}

/** Every version, numbered as `flowVersions` numbers them. A flow is retired as `isRetired` says it is. */
function readVersions(db: DatabaseSync): FlowVersionRow[] {
  const rows = db.prepare(`SELECT v.flow_id, v.version_id, v.stored, f.head_version_id,
      f.retired_at IS NOT NULL OR (json_extract(f.scope, '$.kind') = 'issue' AND NOT EXISTS (SELECT 1 FROM issues WHERE id = json_extract(f.scope, '$.id') AND ${visibleSql(db)})) AS retired
      FROM flow_versions v LEFT JOIN flows f ON f.id = v.flow_id ORDER BY v.flow_id, v.number, v.published_at, v.version_id`)
    .all() as Array<{ flow_id: string; version_id: string; stored: string; head_version_id: string | null; retired: number | null }>;
  const counted = new Map<string, number>();
  return rows.map((row) => {
    const number = (counted.get(row.flow_id) ?? 0) + 1;
    counted.set(row.flow_id, number);
    return {
      flowId: row.flow_id, versionId: row.version_id, number, flow: readableFlow(row.stored),
      head: row.version_id === row.head_version_id, retired: row.retired === 1,
    };
  });
}

function readLines(db: DatabaseSync): Map<string, FlowLine[]> {
  const rows = db.prepare(`SELECT issue_id, flow_id, version_id, stage, round, state_version, kind, outcome, to_stage, gates, conditions, detail, at
      FROM flow_stage_entries ORDER BY issue_id, state_version, at, id`).all() as Array<Record<string, string | null> & { round: number; state_version: number }>;
  const json = <T>(text: string | null | undefined, none: T): T => (text ? (JSON.parse(text) as T) : none);
  const out = new Map<string, FlowLine[]>();
  for (const row of rows) {
    const line: FlowLine = {
      flowId: row.flow_id!, versionId: row.version_id!, stage: row.stage!, round: row.round, stateVersion: row.state_version, kind: row.kind as FlowLine["kind"], outcome: row.outcome ?? null, toStage: row.to_stage ?? null,
      gates: json(row.gates, []), tried: json(row.conditions, []), detail: json(row.detail, {}), at: row.at!,
    };
    push(out, row.issue_id!, line);
  }
  return out;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const held = map.get(key);
  if (held) held.push(value);
  else map.set(key, [value]);
}

/** When the worker attempts on each ticket were at work. An orchestrator's time is not work on the stage. */
function readWork(db: DatabaseSync, issues: readonly IssueRow[]): Map<string, Work[]> {
  const read = attemptsOfIssues(db, ON_FLOWS);
  const written = db.prepare(`SELECT issue_id, author, created_at AS at FROM comments WHERE ${workedSql(db)} AND issue_id IN (${ON_FLOWS})
      UNION ALL SELECT issue_id, author, created_at FROM document_revisions WHERE issue_id IN (${ON_FLOWS})`).all() as Array<{ issue_id: string; author: string; at: string }>;
  const attempts = new Map<string, AttemptRecord[]>();
  const transitions = new Map<string, AttemptTransition[]>();
  const writing = new Map<string, string[]>();
  for (const attempt of read.attempts) if (isWorkerAttempt(attempt)) push(attempts, attempt.issueId, attempt);
  for (const transition of read.transitions) push(transitions, transition.attemptId, transition);
  for (const { issue_id, author, at } of written) push(writing, `${issue_id} ${author}`, at);

  const out = new Map<string, Work[]>();
  for (const row of issues) {
    const held = attempts.get(row.id) ?? [];
    const facts: IssueFacts = {
      exists: true, active: row.category === "active", checkoutAgent: row.checkout_agent, category: row.category, completedAt: row.completed_at, cancelledAt: row.cancelled_at,
    };
    const evaluation = evaluateIssue(held, facts, "read");
    held.forEach((attempt, index) => {
      const moves = transitions.get(attempt.id) ?? [];
      const evidence = [
        ...moves.filter(({ kind }) => EVIDENCE_TRANSITIONS.has(kind)).map(({ at }) => at),
        ...(writing.get(`${row.id} ${attempt.agent}`) ?? []).filter((at) => at > attempt.startedAt),
      ].sort();
      const { end } = effectiveEnd(attempt, moves, evidence, evaluation.get(attempt.id), facts, held[index + 1]?.startedAt ?? null);
      if (end <= attempt.startedAt) return;
      const effort = Math.min(contribution(moves, attempt.startedAt, end), ANALYTICS_DEFINITIONS.attemptCapHours * 3600) * 1000;
      push(out, row.id, { from: Date.parse(attempt.startedAt), to: Date.parse(end), effort });
    });
  }
  return out;
}
