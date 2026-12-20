import type { Migration } from "../types.js";

/**
 * The consumer's verdict log (I-STA-12 Phase 2). One append-only row per pin, verify,
 * not-affected, follow-up, withdraw or assessing record a consumer ticket makes about one
 * source it depends on. Rows replicate as the create-only `verdict` entity (protocol 6), so
 * nothing here is ever updated: a correction is a new row naming the old one in `supersedes`.
 *
 * Only the consumer is a local foreign key. The source may live in another repository and
 * need not be on this machine, exactly like `foreign_relations`.
 *
 * `commit_sha` rather than `commit`, because COMMIT is an SQL keyword. The wire field is
 * `commit` (`source-verdicts.ts`).
 *
 * `milestone_criterion_marks.revisions` is the source revision snapshot a criterion mark was
 * judged against, as JSON. It rides the mark's existing `criterion<n>` field, so it needs no
 * new entity.
 */
export const migration: Migration = {
  version: 36,
  name: "source-verdicts",
  up(db) {
    db.exec(`
      CREATE TABLE source_verdicts (
        id TEXT PRIMARY KEY,
        consumer_issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        source_repository_id TEXT NOT NULL,
        source_issue_id TEXT NOT NULL,
        source_identifier TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('pin', 'verify', 'not_affected', 'follow_up', 'withdraw', 'assessing')),
        commit_sha TEXT,
        digest TEXT,
        number INTEGER,
        tag TEXT,
        evidence TEXT,
        reason TEXT,
        follow_up_issue_id TEXT,
        supersedes TEXT,
        actor TEXT NOT NULL,
        at TEXT NOT NULL,
        expires_at TEXT,
        assumed INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX source_verdicts_edge_idx ON source_verdicts(consumer_issue_id, source_repository_id, source_issue_id, at);
      CREATE INDEX source_verdicts_source_idx ON source_verdicts(source_repository_id, source_issue_id);

      ALTER TABLE milestone_criterion_marks ADD COLUMN revisions TEXT;
    `);
  },
};
