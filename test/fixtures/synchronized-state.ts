/**
 * Every synchronized column of every synchronized table, and the differences between two
 * devices' copies of it — what "every device holds the same" is checked against
 * (`design/sync.md`, "What synchronizes").
 */
import type { DatabaseSync } from "node:sqlite";

/** Every synchronized column of every synchronized table, by natural key (`design/sync.md`). */
export const TABLES: Record<string, { readonly key: readonly string[]; readonly sql: string; readonly ordered?: boolean }> = {
  issues: {
    key: ["id"],
    sql: `SELECT id, identifier, title, normalized_title, description, status, status_version, priority, parent_id, depth,
                 assignee, created_by, labels, acceptance_criteria, block_parent_until_done, unblock_owner, unblock_action,
                 origin_kind, origin_id, idempotency_key, estimated_seconds, kind, project_id, gate_state, gate_owner,
                 gate_requested_by, gate_requested_at, gate_resolved_by, gate_resolved_at, gate_released, started_at,
                 blocked_transition_at, completed_at, cancelled_at, checkout_agent, checkout_at, created_at, updated_at,
                 derived_status, plan_maturity, plan_horizon_id, plan_start, plan_target, plan_baseline_start,
                 plan_baseline_target, plan_rank, plan_run_mode, plan_delivered_on, source, paths,
                 voided_at, voided_by, void_reason, void_root, void_prior, scaffold_generation, scaffold_promoted,
                 flow_id, flow_version_id, flow_stage, flow_round, flow_cap_extra, flow_state_version, flow_status
            FROM issues ORDER BY id`,
  },
  comments: {
    key: ["id"],
    sql: "SELECT id, issue_id, author, author_type, body, idempotency_key, deleted_at, retracted_by, retraction_reason, created_at FROM comments ORDER BY id",
  },
  documents: { key: ["issue_id", "key"], sql: "SELECT issue_id, key, current_revision, title, updated_at FROM documents ORDER BY issue_id, key" },
  document_revisions: {
    key: ["issue_id", "key", "revision"],
    sql: "SELECT issue_id, key, revision, body, author, change_summary, created_at, instructions, retracted FROM document_revisions ORDER BY issue_id, key, revision",
  },
  relations: {
    key: ["blocker_id", "blocked_id", "type"],
    sql: "SELECT blocker_id, blocked_id, type, created_by, created_at, scope FROM relations ORDER BY blocker_id, blocked_id, type",
  },
  foreign_relations: {
    key: ["local_issue_id", "id"],
    sql: "SELECT * FROM foreign_relations ORDER BY local_issue_id, id",
  },
  milestone_refs: {
    key: ["milestone_id", "repository_id", "issue_id"],
    sql: "SELECT * FROM milestone_refs ORDER BY milestone_id, repository_id, issue_id",
  },
  milestone_streams: {
    key: ["milestone_id", "key"],
    sql: "SELECT * FROM milestone_streams ORDER BY milestone_id, key",
  },
  milestone_checkpoint_links: {
    key: ["milestone_id", "criterion_id", "repository_id", "issue_id"],
    sql: "SELECT * FROM milestone_checkpoint_links ORDER BY milestone_id, criterion_id, repository_id, issue_id",
  },
  projects: {
    key: ["id"],
    sql: `SELECT id, slug, name, kind, source_kind, CASE WHEN source_kind = 'local' THEN NULL ELSE source END AS source,
                 created_at, updated_at FROM projects ORDER BY id`,
  },
  workspace_statuses: { key: ["id"], ordered: true, sql: "SELECT id, label, category, is_builtin FROM workspace_statuses ORDER BY sort_order, id" },
  workspace_kinds: { key: ["id"], ordered: true, sql: "SELECT id, label, is_builtin FROM workspace_kinds ORDER BY sort_order, id" },
  milestone_meta: { key: ["issue_id"], sql: "SELECT issue_id, target_date, start_date, updated_at FROM milestone_meta ORDER BY issue_id" },
  // Milestone goal mode: each criterion's mark, the milestone field `criterion<n>`.
  milestone_criterion_marks: {
    key: ["milestone_id", "position"],
    sql: "SELECT milestone_id, position, criterion, verdict, evidence, note, marked_by, run_id, marked_at, revisions FROM milestone_criterion_marks ORDER BY milestone_id, position",
  },
  settings: { key: ["key"], sql: "SELECT key, value FROM meta WHERE key LIKE 'setting:%' ORDER BY key" },
  queue_entries: { key: ["issue_id"], ordered: true, sql: "SELECT issue_id, added_by, added_at, note FROM queue_entries ORDER BY rank" },
  milestone_members: {
    key: ["issue_id"],
    ordered: true,
    sql: "SELECT milestone_id, issue_id, added_by, added_at, note FROM milestone_members ORDER BY milestone_id, rank",
  },
  // Execution attempts and their transitions (protocol 3): every stored field travels.
  attempts: {
    key: ["id"],
    sql: `SELECT id, issue_id, agent, state, outcome, end_reason, end_detection, ended_by, opened_by, resumes_attempt_id,
                 started_at, ended_at, ended_at_source, device_id, claim_scope, claim_fencing_token, harness, provider_binding,
                 estimate_at_start, idempotency_key, provenance, missing
            FROM attempts ORDER BY id`,
  },
  attempt_transitions: {
    key: ["id"],
    sql: "SELECT id, attempt_id, kind, at, actor, detection, reason, detail, concurrency FROM attempt_transitions ORDER BY id",
  },
  // Protocol 5: private caches are deliberately absent.
  external_resources: {
    key: ["id"],
    sql: "SELECT * FROM external_resources ORDER BY id",
  },
  external_links: {
    key: ["id"],
    sql: "SELECT id,issue_id,resource_id,parent_resource_id,position,created_by,created_at FROM external_links ORDER BY id",
  },
  // Source verdicts (protocol 6): immutable, so every column converges.
  source_verdicts: {
    key: ["id"],
    sql: "SELECT * FROM source_verdicts ORDER BY id",
  },
  // Agent flows (protocol 7): every column of each.
  flows: { key: ["id"], sql: "SELECT * FROM flows ORDER BY id" },
  flow_versions: { key: ["flow_id", "version_id"], sql: "SELECT * FROM flow_versions ORDER BY flow_id, version_id" },
  flow_publications: { key: ["id"], sql: "SELECT * FROM flow_publications ORDER BY id" },
  flow_proposals: { key: ["id"], sql: "SELECT * FROM flow_proposals ORDER BY id" },
  flow_stage_entries: { key: ["id"], sql: "SELECT * FROM flow_stage_entries ORDER BY id" },
  flow_records: { key: ["id"], sql: "SELECT * FROM flow_records ORDER BY id" },
  // File metadata (protocol 4). The bytes in attachment_bytes do not travel as a table.
  attachments: {
    key: ["id"],
    sql: "SELECT id, issue_id, filename, media_type, size, sha256, author, caption, byte_sync, created_at FROM attachments ORDER BY id",
  },
};

export type State = Record<string, Map<string, Record<string, unknown>>>;

export function stateOf(db: DatabaseSync): State {
  const state: State = {};
  for (const [table, spec] of Object.entries(TABLES)) {
    const rows = db.prepare(spec.sql).all() as Array<Record<string, unknown>>;
    state[table] = new Map(
      rows.map((row, position) => [spec.key.map((column) => String(row[column])).join("/"), spec.ordered ? { ...row, position } : { ...row }]),
    );
  }
  return state;
}

/** Every difference between two devices' synchronized state, one line each. */
export function differences(label: string, expected: State, actual: State): string[] {
  const out: string[] = [];
  for (const table of Object.keys(TABLES)) {
    const want = expected[table]!;
    const got = actual[table]!;
    for (const [key, row] of want) {
      const other = got.get(key);
      if (!other) {
        out.push(`${label}: ${table}[${key}] missing`);
        continue;
      }
      for (const column of Object.keys(row)) {
        if (JSON.stringify(row[column]) !== JSON.stringify(other[column])) {
          out.push(`${label}: ${table}[${key}].${column} writer=${JSON.stringify(row[column])} here=${JSON.stringify(other[column])}`);
        }
      }
    }
    for (const key of got.keys()) if (!want.has(key)) out.push(`${label}: ${table}[${key}] not on the writer`);
  }
  return out;
}
