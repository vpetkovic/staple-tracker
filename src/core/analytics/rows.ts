/**
 * The analytics read's input: one workspace's issues and attempts as plain rows.
 *
 * Everything the metrics compute is a function of these rows, so the metrics module stays
 * pure (no database, no clock) and a hub is a list of these, one per workspace.
 *
 * ## Replicated metrics
 *
 * The shared metrics use replicated fields: issue rows and attempt rows, and each attempt's effort is
 * read by `issueEffort` (`telemetry/effort.ts`), which reads the same rows on every device.
 * Nothing here reads the local event log, so two devices holding the same workspace draw the
 * same shared metrics. Wrapped also reads machine-local runs for its separate autopilot section.
 * That is why cycle time is the replicated first-start-to-done span and
 * not the device-local elapsed partition (`wall`, `design/timing-semantics.md`).
 *
 * ## An attempt's end
 *
 * Not the stored `endedAt`: the effective end `issueEffort` reads from the attempt's replicated
 * evidence. An attempt with no end yet (still running, or orphaned and not yet closed) counts
 * through its last evidence, never to "now", and an attempt whose end was inferred from a steal
 * or a stale release is not shrunk to the stealing device's view.
 *
 * ## Voided records
 *
 * Left out with everything of theirs: the ticket (no cancelled one either), its attempts, its gate,
 * its landing in a run, and what was written on it (`visibility.ts`). A milestone is never voided.
 * A hub opens other workspaces' databases without migrating them, and one an older build last
 * opened has no voided record to leave out.
 */
import type { DatabaseSync } from "node:sqlite";
import type { StatusCategory } from "../types.js";
import { attemptsWhere } from "../telemetry/attempt-records.js";
import type { IssueFacts } from "../telemetry/attempt-derive.js";
import { batchEffortsForAttempts } from "../telemetry/effort.js";
import { standingSql, visibleSql, voidedSql } from "../visibility.js";

export interface AnalyticsIssue {
  readonly id: string;
  readonly identifier: string;
  readonly title: string;
  readonly kind: string;
  readonly status: string;
  /** The status's category in the workspace vocabulary; null for a status it does not define. */
  readonly category: StatusCategory | null;
  readonly priority: string;
  readonly parentId: string | null;
  readonly labels: readonly string[];
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly cancelledAt: string | null;
  readonly estimatedSeconds: number | null;
  /** A horizon of the plan: a milestone with a plan rank, which setup makes in every workspace. Not work. */
  readonly horizon?: boolean;
}

/** How an attempt stands, as the reliability figures count it. */
export type AttemptStanding = "completed" | "yielded" | "failed" | "interrupted" | "orphaned" | "open";

export interface AnalyticsAttempt {
  readonly id: string;
  readonly issueId: string;
  readonly agent: string;
  /** `worker` or `orchestrator`. */
  readonly role: string;
  readonly harness: string | null;
  readonly model: string | null;
  readonly startedAt: string;
  /** The effective end (see the module comment). Never before `startedAt`. */
  readonly endAt: string;
  /** Agent work in the attempt: its span to `endAt` minus its pauses, whole seconds. */
  readonly effortSeconds: number;
  readonly standing: AttemptStanding;
  /** `recorded`, or `reconstructed` from history by `staple attempt reconstruct`. */
  readonly provenance: string;
}

/** The paper trail: what was written down beside the work, each with the instant it was written. */
export interface RecordRows {
  /** `createdAt` of every comment not deleted. */
  readonly comments: readonly string[];
  /** Each document, with the instant its first revision was written. */
  readonly documents: ReadonlyArray<{ readonly key: string; readonly createdAt: string }>;
  readonly files: ReadonlyArray<{ readonly createdAt: string; readonly size: number }>;
}

export interface AnalyticsMilestone {
  readonly identifier: string;
  readonly title: string;
  readonly completedAt: string | null;
  readonly targetDate: string | null;
  readonly criteriaTotal: number;
  /** Timestamps of the current met marks, even for milestones still open. */
  readonly verifiedAt: readonly string[];
}

export interface AnalyticsRun {
  readonly id: string;
  readonly startedAt: string;
  /** The last recorded ticket time if the run has no recorded end. */
  readonly endedAt: string | null;
  readonly landedAt: readonly string[];
}

export interface WorkspaceRows {
  readonly slug: string;
  readonly prefix: string;
  readonly issues: readonly AnalyticsIssue[];
  readonly attempts: readonly AnalyticsAttempt[];
  /** Absent on a fixture that does not need it; read as empty. */
  readonly record?: RecordRows;
  readonly milestones?: readonly AnalyticsMilestone[];
  /** Machine-local. Only the Wrapped autopilot section may use these. */
  readonly runs?: readonly AnalyticsRun[];
  readonly gates?: readonly { readonly resolvedAt: string; readonly resolver: string | null }[];
}

interface IssueRow {
  id: string;
  identifier: string;
  title: string;
  kind: string;
  status: string;
  category: string | null;
  priority: string;
  parent_id: string | null;
  labels: string;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  estimated_seconds: number | null;
  checkout_agent: string | null;
  horizon: number;
}

function labelsOf(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((label): label is string => typeof label === "string") : [];
  } catch {
    return [];
  }
}

function standingOf(state: string, outcome: string | null, orphaned: boolean): AttemptStanding {
  if (state === "ended") {
    if (outcome === "completed" || outcome === "yielded" || outcome === "failed") return outcome;
    return "interrupted";
  }
  return orphaned ? "orphaned" : "open";
}

/** One workspace's analytics rows, read from its database. Read-only. */
export function readWorkspaceRows(db: DatabaseSync, workspace: { slug: string; prefix: string }): WorkspaceRows {
  const rows = db
    .prepare(
      `SELECT i.id, i.identifier, i.title, i.kind, i.status, s.category, i.priority, i.parent_id, i.labels,
              i.created_at, i.started_at, i.completed_at, i.cancelled_at, i.estimated_seconds, i.checkout_agent,
              (i.kind = 'milestone' AND i.plan_rank IS NOT NULL) AS horizon
         FROM issues i LEFT JOIN workspace_statuses s ON s.id = i.status
        WHERE ${visibleSql(db, "i")}
        ORDER BY i.created_at, i.id`,
    )
    .all() as unknown as IssueRow[];
  const factsByIssue = new Map<string, IssueFacts>();
  const issues: AnalyticsIssue[] = rows.map((row) => {
    factsByIssue.set(row.id, {
      exists: true,
      active: row.category === "active",
      checkoutAgent: row.checkout_agent,
      category: row.category,
      completedAt: row.completed_at,
      cancelledAt: row.cancelled_at,
    });
    return {
      id: row.id,
      identifier: row.identifier,
      title: row.title,
      kind: row.kind,
      status: row.status,
      category: (row.category as StatusCategory | null) ?? null,
      priority: row.priority,
      parentId: row.parent_id,
      labels: labelsOf(row.labels),
      createdAt: row.created_at,
      startedAt: row.started_at,
      completedAt: row.completed_at,
      cancelledAt: row.cancelled_at,
      estimatedSeconds: row.estimated_seconds,
      ...(row.horizon ? { horizon: true } : {}),
    };
  });

  /** Written on a record that is not voided. */
  const onVisible = (column: string): string => `${column} NOT IN (SELECT id FROM issues WHERE ${voidedSql(db)})`;
  const fetched = attemptsWhere(db, onVisible("issue_id"));
  const batch = batchEffortsForAttempts(db, fetched.attempts, fetched.transitions, factsByIssue);
  const attempts: AnalyticsAttempt[] = [];
  for (const [issueId, issueAttempts] of batch.attemptsByIssue) {
    const records = new Map(issueAttempts.map((record) => [record.id, record]));
    const effort = batch.effortByIssue.get(issueId);
    if (!effort) continue;
    for (const lane of [effort.workers, effort.orchestrators]) {
      for (const read of lane.attempts) {
        const record = records.get(read.id);
        if (!record) continue;
        const end = read.end > read.startedAt ? read.end : read.startedAt;
        attempts.push({
          id: read.id,
          issueId,
          agent: record.agent,
          role: read.role,
          harness: record.harness?.name ?? null,
          model: record.harness?.model ?? null,
          startedAt: read.startedAt,
          endAt: end,
          effortSeconds: read.seconds,
          standing: standingOf(record.state, record.outcome, read.inputs.includes("orphan_provisional")),
          provenance: read.provenance,
        });
      }
    }
  }
  attempts.sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : a.id < b.id ? -1 : 1));
  const record: RecordRows = {
    comments: (db.prepare(`SELECT created_at AS at FROM comments WHERE deleted_at IS NULL AND ${onVisible("issue_id")}`).all() as Array<{ at: string }>).map((row) => row.at),
    documents: db
      .prepare(
        `SELECT d.key AS key, MIN(r.created_at) AS createdAt
           FROM documents d JOIN document_revisions r ON r.issue_id = d.issue_id AND r.key = d.key
          LEFT JOIN document_revisions h ON h.issue_id = d.issue_id AND h.key = d.key AND h.revision = d.current_revision
          WHERE ${standingSql(db, "h")} AND ${onVisible("d.issue_id")}
          GROUP BY d.issue_id, d.key`,
      )
      .all() as Array<{ key: string; createdAt: string }>,
    files: db.prepare(`SELECT created_at AS createdAt, size FROM attachments WHERE ${onVisible("issue_id")}`).all() as Array<{ createdAt: string; size: number }>,
  };
  const milestones = db.prepare(`
    SELECT i.identifier, i.title, m.target_date AS targetDate,
           CASE WHEN s.category = 'done' THEN i.completed_at END AS completedAt,
           MAX(COUNT(c.position), CASE WHEN json_valid(i.acceptance_criteria)
             THEN json_array_length(i.acceptance_criteria) ELSE 0 END) AS criteriaTotal,
           json_group_array(c.marked_at) FILTER (WHERE c.verdict = 'met') AS marks
      FROM issues i
      LEFT JOIN workspace_statuses s ON s.id = i.status
      LEFT JOIN milestone_meta m ON m.issue_id = i.id
      LEFT JOIN milestone_criterion_marks c ON c.milestone_id = i.id
     WHERE i.kind = 'milestone' AND i.plan_rank IS NULL
     GROUP BY i.id ORDER BY i.identifier`).all() as Array<Omit<AnalyticsMilestone, "verifiedAt"> & { marks: string }>;
  const runs = db.prepare(`
    SELECT r.id, r.started_at AS startedAt, COALESCE(r.ended_at, MAX(t.recorded_at)) AS endedAt,
           json_group_array(t.recorded_at) FILTER (WHERE t.outcome = 'done' AND t.recorded_at IS NOT NULL AND ${onVisible("t.issue_id")}) AS landings
      FROM runs r LEFT JOIN run_tickets t ON t.run_id = r.id
     GROUP BY r.id ORDER BY r.started_at, r.id`).all() as Array<Omit<AnalyticsRun, "landedAt"> & { landings: string }>;
  const gates = db.prepare(`
    SELECT gate_resolved_at AS resolvedAt, gate_resolved_by AS resolver
      FROM issues WHERE gate_resolved_at IS NOT NULL AND ${visibleSql(db)} ORDER BY gate_resolved_at, id`).all() as Array<{ resolvedAt: string; resolver: string | null }>;
  return {
    slug: workspace.slug, prefix: workspace.prefix, issues, attempts, record,
    milestones: milestones.map(({ marks, ...row }) => ({ ...row, verifiedAt: JSON.parse(marks) as string[] })),
    runs: runs.map(({ landings, ...row }) => ({ ...row, landedAt: JSON.parse(landings) as string[] })),
    gates,
  };
}
