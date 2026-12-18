import type { Migration } from "../types.js";

// Only the owner is a local foreign key. A remote issue may not be on this machine.
export const migration: Migration = {
  version: 34,
  name: "coordination",
  up(db) {
    db.exec(`
      ALTER TABLE issues ADD COLUMN source TEXT;

      CREATE TABLE milestone_refs (
        milestone_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        repository_id TEXT NOT NULL,
        issue_id TEXT NOT NULL,
        identifier TEXT NOT NULL,
        stream_key TEXT,
        rank INTEGER NOT NULL,
        added_by TEXT NOT NULL,
        added_at TEXT NOT NULL,
        note TEXT,
        PRIMARY KEY (milestone_id, repository_id, issue_id)
      );

      CREATE TABLE milestone_streams (
        milestone_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('workspace', 'epic')),
        repository_id TEXT NOT NULL,
        epic_issue_id TEXT,
        epic_identifier TEXT,
        rank INTEGER NOT NULL,
        PRIMARY KEY (milestone_id, key)
      );

      CREATE TABLE milestone_checkpoint_links (
        milestone_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        criterion_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        criterion_text TEXT NOT NULL,
        repository_id TEXT NOT NULL,
        issue_id TEXT NOT NULL,
        identifier TEXT NOT NULL,
        added_by TEXT NOT NULL,
        added_at TEXT NOT NULL,
        PRIMARY KEY (milestone_id, criterion_id, repository_id, issue_id)
      );

      CREATE TABLE foreign_relations (
        id TEXT NOT NULL,
        local_issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        other_repository_id TEXT NOT NULL,
        other_issue_id TEXT NOT NULL,
        other_identifier TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('blocks', 'contract', 'may-affect')),
        scope TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (local_issue_id, id),
        UNIQUE (local_issue_id, other_repository_id, other_issue_id)
      );
      CREATE INDEX foreign_relations_producer_idx ON foreign_relations(other_repository_id, other_issue_id);
    `);
  },
};
