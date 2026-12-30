import type { DatabaseSync } from "node:sqlite";

/** Remove migration 042 from a current workspace before walking it up from an older version. */
export function undoPages(db: DatabaseSync): void {
  db.exec("DROP TABLE pages_fts; DROP TABLE page_links; DROP TABLE page_revisions; DROP TABLE pages");
}
