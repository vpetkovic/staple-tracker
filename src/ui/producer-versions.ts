import { statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { dataVersion, stmt } from "../core/db.js";
import { openReadOnly } from "../core/hub-read.js";

/**
 * A single-workspace server doesn't serve its producers, but their commits can
 * change pickup. Observe only linked files, on stable read-only connections.
 * These counters invalidate a view. Only the resolver reads producer facts.
 */
export class ProducerVersions {
  private readonly readers = new Map<string, { db: DatabaseSync; inode: number; generation: number }>();
  private generation = 0;

  fingerprint(hub: DatabaseSync, slug: string, repositories: string[]): string {
    const legacy = stmt(hub, `SELECT DISTINCT w.path FROM workspaces w JOIN cross_links c ON c.blocker_ws=w.slug
      WHERE c.blocked_ws=? AND c.type='blocks' AND w.path<>''`).all(slug) as { path: string }[];
    const linked = new Set(legacy.map(row => row.path));
    // A read-only hub can predate portable identities. Its legacy links still apply.
    if (repositories.length && stmt(hub, "SELECT 1 FROM pragma_table_info('workspaces') WHERE name='repository_id'").get()) {
      const portable = stmt(hub, `SELECT path FROM workspaces WHERE path<>''
        AND repository_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(repositories)) as { path: string }[];
      for (const row of portable) linked.add(row.path);
    }
    for (const path of this.readers.keys()) if (!linked.has(path)) this.release(path);
    return [...linked].sort().map(path => this.version(path)).join(",");
  }

  private version(path: string): string {
    try {
      const file = statSync(path, { throwIfNoEntry: false });
      if (this.readers.get(path)?.inode !== file?.ino) this.release(path);
      if (!file) return "-";
      let reader = this.readers.get(path);
      if (!reader) {
        const db = openReadOnly(path);
        if (!db) return "-";
        // data_version starts over when a producer database is replaced.
        reader = { db, inode: file.ino, generation: ++this.generation };
        this.readers.set(path, reader);
      }
      return `${reader.generation}.${dataVersion(reader.db)}`;
    } catch {
      this.release(path);
      return "-";
    }
  }

  private release(path: string) {
    this.readers.get(path)?.db.close();
    this.readers.delete(path);
  }

  close() {
    for (const path of this.readers.keys()) this.release(path);
  }
}
