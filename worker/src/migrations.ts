import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./adapters/node-sqlite.js";

/** Continue the same migration history whether the database started here or on D1. */
export function migrate(db: DatabaseSync, directory: string, afterMigration?: () => void): void {
  const files = readdirSync(directory).filter(name => name.endsWith(".sql")).sort();
  db.exec(`CREATE TABLE IF NOT EXISTS d1_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
  )`);
  const history = db.prepare("SELECT name FROM d1_migrations ORDER BY id");
  const record = db.prepare("INSERT INTO d1_migrations(name) VALUES (?)");

  // Read history only after taking the write lock. A second process can
  // finish any number of files while this one is waiting for its turn.
  for (;;) {
    const finished = transaction(db, () => {
      const applied = history.all();
      if (applied.some((row, i) => row.name !== files[i])) {
        throw new Error("The database has newer or different migrations. Start a matching server version.");
      }
      const next = files[applied.length];
      if (!next) return true;
      db.exec(readFileSync(join(directory, next), "utf8"));
      record.run(next);
      return false;
    });
    if (finished) return;
    afterMigration?.();
  }
}
