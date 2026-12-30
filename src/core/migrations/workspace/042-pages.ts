import type { Migration } from "../types.js";

/** Local to this workspace file. Only active heads belong in the rebuildable search index. */
export const migration: Migration = {
  version: 42,
  name: "pages",
  up(db) {
    db.exec(`
      CREATE TABLE pages (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        tags TEXT NOT NULL DEFAULT '[]',
        head_revision_id TEXT,
        current_revision INTEGER NOT NULL DEFAULT 0,
        archived_at TEXT,
        archived_by TEXT,
        source_issue_id TEXT REFERENCES issues(id) ON DELETE SET NULL,
        source_document_key TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX pages_updated_idx ON pages(updated_at);
      CREATE INDEX pages_project_idx ON pages(project_id);
      CREATE INDEX pages_archived_idx ON pages(archived_at);

      CREATE TABLE page_revisions (
        id TEXT PRIMARY KEY,
        page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL,
        base_revision_id TEXT,
        body TEXT NOT NULL,
        author TEXT,
        change_summary TEXT,
        retracted INTEGER NOT NULL DEFAULT 0 CHECK (retracted IN (0, 1)),
        retracted_reason TEXT,
        restored_from_revision_id TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (page_id, revision)
      );
      CREATE INDEX page_revisions_history_idx ON page_revisions(page_id, revision DESC);

      CREATE TABLE page_links (
        id TEXT PRIMARY KEY,
        page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
        issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        pinned_revision_id TEXT REFERENCES page_revisions(id) ON DELETE RESTRICT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (page_id, issue_id)
      );
      CREATE INDEX page_links_issue_idx ON page_links(issue_id);
      CREATE INDEX page_links_pin_idx ON page_links(pinned_revision_id);

      CREATE VIRTUAL TABLE pages_fts USING fts5(page_id UNINDEXED, name, title, tags, change_summary, body, tokenize = 'porter unicode61 remove_diacritics 2');
    `);
  },
};
