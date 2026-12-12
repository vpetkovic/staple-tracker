import type { DatabaseSync } from "node:sqlite";
import type { Migration } from "../types.js";

/**
 * Version 31: indexes for the read paths that scanned whole tables.
 *
 * Each one serves a query that ran on every list, view or attention read and,
 * without it, walked the full table:
 *
 * - `events (kind, seq)` and `events (kind, issue_id, seq)`: the event log is the
 *   largest table, and the "latest event of this kind" reads (attention's dismissed
 *   keys and resolved cross blockers, `enteredStatusAt`) filtered it by `kind` alone.
 * - `issues (plan_maturity)`, partial: the plan reads every record that has a maturity,
 *   a small fraction of the issues.
 * - `issues (kind)`: milestone, horizon and idea lists select by kind.
 * - `issues (origin_kind, origin_id)`: the idempotent import and scaffold lookups.
 * - `plan_links (issue_id)`: the primary key leads with `idea_id`, so "which ideas link
 *   this ticket" scanned every link.
 * - `external_resources (url)` and `(kind)`: a pasted URL resolves by identity, and the
 *   pull-request lists filter by kind.
 * - `runs (state, scope_issue_id)`: attention and the queue read the live runs' scopes.
 *
 * ## What it costs
 *
 * Purely additive and nothing replicates: an index is local to the file. As with every
 * migration, the number is the `schema` every operation carries, so an older client
 * refuses an operation page stamped 31 with `schema_ahead` until it upgrades.
 */
export const migration: Migration = {
  version: 31,
  name: "perf-indexes",
  up(db: DatabaseSync): void {
    db.exec(`
      CREATE INDEX IF NOT EXISTS events_kind_seq_idx ON events(kind, seq);
      CREATE INDEX IF NOT EXISTS events_kind_issue_seq_idx ON events(kind, issue_id, seq);
      CREATE INDEX IF NOT EXISTS issues_plan_maturity_idx ON issues(plan_maturity) WHERE plan_maturity IS NOT NULL;
      CREATE INDEX IF NOT EXISTS issues_kind_idx ON issues(kind);
      CREATE INDEX IF NOT EXISTS issues_origin_idx ON issues(origin_kind, origin_id);
      CREATE INDEX IF NOT EXISTS plan_links_issue_idx ON plan_links(issue_id);
      CREATE INDEX IF NOT EXISTS external_resources_url_idx ON external_resources(url);
      CREATE INDEX IF NOT EXISTS external_resources_kind_idx ON external_resources(kind);
      CREATE INDEX IF NOT EXISTS runs_state_scope_idx ON runs(state, scope_issue_id);
    `);
  },
};
