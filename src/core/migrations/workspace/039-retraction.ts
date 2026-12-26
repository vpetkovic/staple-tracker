import type { Migration } from "../types.js";

/**
 * Version 39: what a retraction records, so mistaken output can be taken out of what agents
 * read without deleting it (`design/sync.md`, "What synchronizes").
 *
 * Everything a restore needs is in these columns and in the revisions, never only in `events`:
 * events do not replicate, and a device that joined from a snapshot has none.
 *
 *   - `comments`: `deleted_at` is already the mark that hides a comment. `retracted_by` and
 *     `retraction_reason` say who set it and why.
 *   - `document_revisions.retracted`: the document is retracted while its head revision says so.
 *     On the revision for the reason `instructions` is (migration 019): the revision is what
 *     travels.
 *   - `issues.voided_at`: when the record was voided, that is, declared never to have belonged
 *     here. `voided_by` and `void_reason` say who and why, `void_root` is the id of the record
 *     whose subtree was voided with it, and `void_prior` is JSON: what a restore puts back.
 *   - `issues.scaffold_generation`: how many times the record's scaffold was undone. NULL and 0
 *     are the first.
 *   - `issues.scaffold_promoted`: whether the scaffold itself made the record an epic. NULL on
 *     one scaffolded before this version, which says nothing either way.
 *
 * Additive, and never gated: the migration, sync and every read of these columns run whatever
 * the `retraction` experiment says. No new entity, so no protocol change; every operation
 * carries this number as its `schema`, so a device that has not migrated refuses the page with
 * `schema_ahead` until it upgrades.
 */
export const migration: Migration = {
  version: 39,
  name: "retraction",
  up(db) {
    db.exec(`
      ALTER TABLE comments ADD COLUMN retracted_by TEXT;
      ALTER TABLE comments ADD COLUMN retraction_reason TEXT;
      ALTER TABLE document_revisions ADD COLUMN retracted INTEGER NOT NULL DEFAULT 0 CHECK (retracted IN (0, 1));
      ALTER TABLE issues ADD COLUMN voided_at TEXT;
      ALTER TABLE issues ADD COLUMN voided_by TEXT;
      ALTER TABLE issues ADD COLUMN void_reason TEXT;
      ALTER TABLE issues ADD COLUMN void_root TEXT;
      ALTER TABLE issues ADD COLUMN void_prior TEXT;
      ALTER TABLE issues ADD COLUMN scaffold_generation INTEGER;
      ALTER TABLE issues ADD COLUMN scaffold_promoted INTEGER CHECK (scaffold_promoted IN (0, 1));
    `);
  },
};
