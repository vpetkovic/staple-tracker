/**
 * The one place staple loads `node:sqlite` at run time.
 *
 * Loading `node:sqlite` emits its ExperimentalWarning. src/quiet-sqlite-warning.ts
 * drops that warning, but only once it is installed, and a static `import … from
 * "node:sqlite"` loads the module while the import graph is still being resolved,
 * before any module body runs. Under tsx that resolution is asynchronous, so the
 * warning was printed before the filter existed. Loaded here instead, on the first
 * database a process opens, it always comes after the filter.
 *
 * Every other module imports `node:sqlite` for types only (`import type`), and
 * test/quiet-stderr.test.ts fails a value import anywhere else.
 */
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { DatabaseSync, DatabaseSyncOptions } from "node:sqlite";

export function openSqlite(path: string, options?: DatabaseSyncOptions): DatabaseSync {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  // The constructor refuses an explicit `undefined` options argument.
  return options === undefined ? new DatabaseSync(path) : new DatabaseSync(path, options);
}

/**
 * Open a database only to look at it, leaving its folder exactly as it was.
 *
 * A plain read-only open of a WAL database creates its `-wal` and `-shm` files when they are
 * not there, and leaves them: a preview of a stranger's folder would then dirty it (a legacy
 * `.tasks/` that is not ignored shows up in `git status`). So when no `-wal` file is present,
 * which means nothing is waiting to be checkpointed, the database is opened `immutable` and
 * SQLite creates nothing. When one is present the plain read-only open reads it and adds no
 * file, since both already exist. A peek is a moment's read of a stamp and a count; a writer
 * starting during it can at worst make that one read stale.
 */
export function openSqlitePeek(path: string): DatabaseSync {
  if (existsSync(`${path}-wal`)) return openSqlite(path, { readOnly: true });
  return openSqlite(`${pathToFileURL(path).href}?immutable=1`, { readOnly: true });
}
