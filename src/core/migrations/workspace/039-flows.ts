import type { Migration } from "../types.js";

/**
 * Agent flows as every device holds them (`design/sync.md`, "Flows"; protocol 7), and a ticket's
 * place in its flow on `issues`.
 *
 * Each replicated field is one column, an object or a list as JSON text. No foreign key between
 * these tables, or from a ticket to its flow: the rows arrive in any order, and a ticket keeps its
 * version pin whatever happens to the flow. A stage entry or a record belongs to its ticket and
 * goes with it.
 *
 * The seven `issues` columns are null on every ticket that is not on a custom flow. `flow_status` is
 * the status the ticket had when it reached its place: two devices that disagree about the place
 * are deciding between two pairs, never between one's stage and the other's status.
 */
export const migration: Migration = {
  version: 39,
  name: "flows",
  up(db) {
    db.exec(`
      CREATE TABLE flows (
        id TEXT PRIMARY KEY,
        scope TEXT,
        draft TEXT,
        head_version_id TEXT,
        protected INTEGER NOT NULL DEFAULT 0,
        settings TEXT,
        retired_at TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX flows_scope_idx ON flows(json_extract(scope, '$.kind'), json_extract(scope, '$.id'));

      CREATE TABLE flow_versions (
        flow_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        number INTEGER NOT NULL,
        stored TEXT NOT NULL,
        author TEXT NOT NULL,
        note TEXT,
        published_at TEXT NOT NULL,
        PRIMARY KEY (flow_id, version_id)
      );

      CREATE TABLE flow_publications (
        id TEXT PRIMARY KEY,
        flow_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        author TEXT NOT NULL,
        note TEXT NOT NULL,
        published_at TEXT NOT NULL
      );
      CREATE INDEX flow_publications_flow_idx ON flow_publications(flow_id, published_at);

      CREATE TABLE flow_proposals (
        id TEXT PRIMARY KEY,
        flow_id TEXT NOT NULL,
        base_version_id TEXT,
        stored TEXT NOT NULL,
        note TEXT,
        proposed_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        decision TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX flow_proposals_flow_idx ON flow_proposals(flow_id, created_at);

      CREATE TABLE flow_stage_entries (
        id TEXT PRIMARY KEY,
        issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        flow_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        stage TEXT NOT NULL,
        round INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('enter', 'claim', 'outcome', 'refused', 'move', 'override', 'release', 'cap')),
        outcome TEXT,
        to_stage TEXT,
        state_version INTEGER NOT NULL,
        actor TEXT NOT NULL,
        session TEXT,
        gates TEXT,
        conditions TEXT,
        evidence_ids TEXT,
        review_ids TEXT,
        note TEXT,
        detail TEXT,
        at TEXT NOT NULL
      );
      CREATE INDEX flow_stage_entries_issue_idx ON flow_stage_entries(issue_id, state_version, at);
      CREATE INDEX flow_stage_entries_flow_idx ON flow_stage_entries(flow_id, at);

      CREATE TABLE flow_records (
        id TEXT PRIMARY KEY,
        issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('review', 'evidence', 'finding')),
        flow_id TEXT,
        version_id TEXT,
        stage TEXT,
        round INTEGER,
        actor TEXT NOT NULL,
        session TEXT,
        provider TEXT,
        model TEXT,
        data TEXT NOT NULL,
        at TEXT NOT NULL
      );
      CREATE INDEX flow_records_issue_idx ON flow_records(issue_id, at);

      ALTER TABLE issues ADD COLUMN flow_id TEXT;
      ALTER TABLE issues ADD COLUMN flow_version_id TEXT;
      ALTER TABLE issues ADD COLUMN flow_stage TEXT;
      ALTER TABLE issues ADD COLUMN flow_round INTEGER;
      ALTER TABLE issues ADD COLUMN flow_cap_extra INTEGER;
      ALTER TABLE issues ADD COLUMN flow_state_version INTEGER;
      ALTER TABLE issues ADD COLUMN flow_status TEXT;
    `);
  },
};
