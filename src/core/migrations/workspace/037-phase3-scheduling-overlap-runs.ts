import type { Migration } from "../types.js";

// Only the ticket's declared paths travel. Decisions and run snapshots belong to this computer.
export const migration: Migration = {
  version: 37,
  name: "phase3-scheduling-overlap-runs",
  up(db) {
    db.exec(`
      ALTER TABLE issues ADD COLUMN paths TEXT;
      CREATE TABLE overlap_decisions (
        pair_key TEXT PRIMARY KEY,
        issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        other_repository_id TEXT NOT NULL,
        other_issue_id TEXT NOT NULL,
        other_identifier TEXT NOT NULL,
        files_json TEXT NOT NULL,
        decision TEXT NOT NULL CHECK (decision IN ('defer', 'proceed')),
        actor TEXT NOT NULL,
        at TEXT NOT NULL,
        cleared_at TEXT
      );
      CREATE INDEX overlap_decisions_issue_idx ON overlap_decisions(issue_id, decision) WHERE cleared_at IS NULL;
      ALTER TABLE runs ADD COLUMN started_by TEXT;
      ALTER TABLE runs ADD COLUMN scope_milestone_ref TEXT;
      ALTER TABLE run_tickets ADD COLUMN workspace TEXT;
      ALTER TABLE run_tickets ADD COLUMN speculative TEXT;
    `);
  },
};
