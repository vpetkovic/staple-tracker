import type { DatabaseSync, StatementSync } from "node:sqlite";
import { openSqlite, openSqlitePeek } from "./sqlite.js";
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { StapleError } from "./types.js";
import { assertInTestSandbox } from "./test-sandbox.js";

/**
 * SQLite wrapper: WAL for multi-process safety on one machine, busy_timeout so
 * concurrent agent writers queue instead of erroring, foreign keys on.
 * Claims and guards are single statements or short BEGIN IMMEDIATE
 * transactions — the SQLite equivalent of the row locks a server database would
 * use for the same job.
 */
const BUSY_TIMEOUT_MS = 5_000;

/** Blocking sleep. The whole SQLite surface here is synchronous. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Switch to WAL, retrying while another process holds a write transaction.
 *
 * `busy_timeout` does NOT cover this. Converting a rollback-journal database
 * to WAL needs an exclusive lock, and SQLite acquires that one without
 * consulting the busy handler — so with a concurrent writer this pragma fails
 * *instantly* (measured: 0ms, `SQLITE_BUSY`, with busy_timeout set to 5000).
 * The comment this replaced assumed arming `busy_timeout` first was enough; it
 * is enough for every other statement, and not for this one.
 *
 * It matters on the first open of a not-yet-WAL database, which is exactly the
 * case ordered migrations create: process A takes `BEGIN IMMEDIATE` to migrate
 * while processes B..F are still in `openDb`, and B..F die with a raw
 * `Error: database is locked` before any staple code gets a turn. Surfaced by
 * `migrations-concurrency.test.ts`; reproduced with plain `node:sqlite` and no
 * staple code at all, so it predates ordered migrations.
 *
 * Once any process has completed the conversion the pragma is a cheap no-op
 * for everyone else, so this loop runs at most once per database lifetime.
 */
function enableWal(db: DatabaseSync): void {
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      db.exec("PRAGMA journal_mode=WAL");
      return;
    } catch (error) {
      // Retry ONLY on contention. 5 = SQLITE_BUSY, 6 = SQLITE_LOCKED; anything
      // else (corrupt file, bad permissions) must fail immediately rather than
      // be retried into a five-second stall.
      //
      // And retry only on a thrown error, never on "the pragma succeeded but
      // did not report wal". `:memory:` and temp databases legitimately report
      // `memory` here and can never be WAL, so treating a non-wal result as
      // contention makes every in-memory open block for the full budget.
      const code = (error as { errcode?: number }).errcode;
      if (code !== 5 && code !== 6) throw error;
      if (Date.now() >= deadline) throw error;
    }
    sleepSync(25);
  }
}

export function openDb(path: string): DatabaseSync {
  // Before the directory is made: under the test suite, nothing outside its sandbox (`./test-sandbox.ts`).
  assertInTestSandbox(path);
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = openSqlite(path);
  // busy_timeout FIRST so every later statement queues instead of erroring.
  db.exec(`PRAGMA busy_timeout=${BUSY_TIMEOUT_MS}`);
  enableWal(db);
  // temp_store keeps sorter/temp b-trees (ORDER BY, GROUP BY, DISTINCT) off disk; the
  // negative cache_size is KiB, so 16 MB of page cache per connection instead of 2 MB.
  db.exec("PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-16000");
  return db;
}

/**
 * Open a database read-only, with the same busy timeout a writable open gets.
 *
 * A read-only handle still takes WAL read locks, and a concurrent checkpoint or
 * recovery briefly holds them; with SQLite's default timeout of 0 the read fails
 * instantly with `SQLITE_BUSY` instead of waiting a few milliseconds.
 */
export function openReadOnlyDb(path: string): DatabaseSync {
  const db = openSqlite(path, { readOnly: true });
  db.exec(`PRAGMA busy_timeout=${BUSY_TIMEOUT_MS}`);
  return db;
}

/**
 * Read a database without adding a file beside it. A read-only connection rebuilds a missing
 * WAL index, so a WAL left without one by a crash is read from a private copy.
 *
 * A closing connection also leaves its WAL without an index, for a moment: the index goes
 * first. So the pair is given time to settle before anything is copied, and a copy the other
 * process pulled away is taken again.
 */
export function withDatabasePeek<T>(path: string, read: (db: DatabaseSync) => T): T {
  assertInTestSandbox(path);
  const file = realpathSync(path);
  const loneWal = () => existsSync(file + "-wal") && !existsSync(file + "-shm");
  for (let attempt = 1; ; attempt++) {
    for (let waited = 0; loneWal() && waited < 100; waited += 10) sleepSync(10);
    if (!loneWal()) return readPeek(file, read);
    const dir = mkdtempSync(join(tmpdir(), "staple-peek-"));
    try {
      return peekWalCopy(file, join(dir, "peek.db"), read);
    } catch (error) {
      const moved = (error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof DatabaseMoved;
      if (!moved || attempt === 5) throw error;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

/** Another process wrote to the file while it was being copied. */
class DatabaseMoved extends StapleError {}

/** Never publish this raw copy. It is only for inspecting a stamp or previewing a restore. */
export function peekWalCopy<T>(path: string, temp: string, read: (db: DatabaseSync) => T): T {
  const wal = path + "-wal";
  const before = [path, wal].map(file => statSync(file, { bigint: true }));
  copyFileSync(path, temp, constants.COPYFILE_FICLONE);
  copyFileSync(wal, temp + "-wal", constants.COPYFILE_FICLONE);
  for (const [i, file] of [path, wal].entries()) {
    const after = statSync(file, { bigint: true });
    if (before[i]!.ino !== after.ino || before[i]!.mtimeNs !== after.mtimeNs) {
      throw new DatabaseMoved("conflict", `${path} changed while reading it. Retry after other writers finish.`);
    }
  }
  return readPeek(temp, read);
}

function readPeek<T>(path: string, read: (db: DatabaseSync) => T): T {
  const db = openSqlitePeek(path);
  try {
    db.exec(`PRAGMA busy_timeout=${BUSY_TIMEOUT_MS}`);
    return read(db);
  } finally { db.close(); }
}

/**
 * Compiled statements for one connection, held by the object that owns the
 * connection (`WorkspaceStore`, `Hub`). Compiling is most of what a small indexed
 * read costs (measured: 6.2µs prepare+get against 2.5µs for the cached get), and
 * the hot paths run the same few statements thousands of times per call.
 *
 * ## Why the owner holds it, not a `WeakMap` keyed on the connection
 *
 * A `StatementSync` keeps a strong native reference to its `DatabaseSync`, which
 * makes the connection a GC root for as long as the statement lives. A module-level
 * `WeakMap<DatabaseSync, Map<string, StatementSync>>` therefore never lets go: the
 * key is rooted by its own value. Measured on Node 22, 200 opened-and-closed
 * connections with one cached statement each: 0 finalized through a `WeakMap`,
 * 199 through an owner object. Held by the owner, the cache goes when the owner
 * does, and the connection after it, whether or not anyone called `close()`.
 *
 * Every `get`/`all`/`run` resets its statement before returning, so a cached
 * statement never holds a read transaction open between calls.
 */
export class StatementCache {
  private readonly byText = new Map<string, StatementSync>();
  private readonly bounded = new Map<string, StatementSync>();

  constructor(private readonly db: DatabaseSync) {
    cacheOfConnection.set(db, new WeakRef(this));
  }

  /**
   * The statement for `sql`, compiled on first use.
   *
   * Only for fixed SQL text. A statement built with a variable number of `?`
   * placeholders (an `IN (?,?,...)` list) would add one entry per list length,
   * so those keep calling `db.prepare` directly.
   */
  get(sql: string): StatementSync {
    let statement = this.byText.get(sql);
    if (statement === undefined) {
      statement = this.db.prepare(sql);
      this.byText.set(sql, statement);
    }
    return statement;
  }

  /**
   * Bounded statement cache for generated column-list SQL (`INSERT`/`UPDATE`
   * shapes in the sync applier). Caps cached entries so arbitrary column
   * combinations cannot grow memory unboundedly.
   */
  getBounded(sql: string, maxEntries = 128): StatementSync {
    const existing = this.bounded.get(sql);
    if (existing !== undefined) {
      // Refresh insertion order for simple LRU eviction.
      this.bounded.delete(sql);
      this.bounded.set(sql, existing);
      return existing;
    }
    const statement = this.db.prepare(sql);
    if (this.bounded.size >= maxEntries) {
      const oldest = this.bounded.keys().next().value;
      if (oldest !== undefined) this.bounded.delete(oldest);
    }
    this.bounded.set(sql, statement);
    return statement;
  }
}

/**
 * Savepoint names only have to be unique within one nesting stack, but a single
 * monotonic counter is simpler to reason about than a per-database one and
 * costs nothing — the number never resets, so no two live savepoints can ever
 * share a name even across databases.
 */
let savepointSeq = 0;

const commitHooks = new WeakMap<DatabaseSync, Array<() => void>>();

/** Best-effort side effects only. A transaction owned outside tx has no observable commit. */
export function afterCommit(db: DatabaseSync, fn: () => void): void {
  commitHooks.get(db)?.push(fn);
}

type WriteGuard = (db: DatabaseSync) => void;

const writeGuards = new WeakMap<DatabaseSync, WriteGuard>();

/** A statement that changes rows. A `WITH` counts only when it ends in one. */
const WRITES_ROWS = /^\s*(?:(?:INSERT|UPDATE|DELETE|REPLACE)\b|WITH\b[\s\S]*\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE\s+\S+\s+SET|DELETE\s+FROM)\b)/i;

/** A write to this connection's own temp tables: no other process sees it, and it needs no lock. */
const WRITES_TEMP = /^\s*(?:(?:INSERT|REPLACE)\s+(?:OR\s+\w+\s+)?INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+temp\./i;

/**
 * Run `guard` before every write on this connection; a throw writes nothing.
 *
 * `tx()` asks it once it holds the write lock. A single statement run outside any transaction
 * is a write too (the sync engine and the hub registry have several), so on a guarded
 * connection each of those runs in a `tx()` of its own. That is done here, at `prepare`,
 * because a rule each call site had to remember would miss the next one written.
 *
 * Not covered: statements compiled before this call, so guard a connection as it is opened, and
 * rows changed through `db.exec`, which has to run inside a `tx()`.
 */
export function guardWrites(db: DatabaseSync, guard: WriteGuard): void {
  const already = writeGuards.has(db);
  writeGuards.set(db, guard);
  if (already) return;
  const prepare = db.prepare.bind(db);
  db.prepare = (...input) => {
    const statement = prepare(...input);
    if (!WRITES_ROWS.test(input[0]) || WRITES_TEMP.test(input[0])) return statement;
    for (const method of ["run", "get", "all"] as const) {
      const execute = statement[method].bind(statement) as (...args: unknown[]) => unknown;
      const guarded = (...args: unknown[]) => (db.isTransaction ? execute(...args) : tx(db, () => execute(...args)));
      Object.assign(statement, { [method]: guarded });
    }
    return statement;
  };
}

/** True while this connection has an open transaction, opened by anyone. */
export function inTransaction(db: DatabaseSync): boolean {
  return db.isTransaction;
}

/**
 * Run fn inside a transaction: BEGIN IMMEDIATE .. COMMIT at the outermost call,
 * SAVEPOINT .. RELEASE within one that is already open.
 *
 * ## Why it nests
 *
 * It did not use to, and that was load-bearing in the wrong direction. Callers
 * that needed to compose two mutators could not, so they ran them as separate
 * transactions and documented the resulting hole — `MilestoneStore.create`
 * ("createIssue owns its own transaction, which is why they are not one") and
 * the HTTP create route ("NOT TRANSACTIONAL WITH THE CREATE, and deliberately
 * not pretended to be") are the two worst, and both cite non-re-entrancy as the
 * reason rather than as a preference. `WorkspaceStore.atomically` existed purely
 * to work around it for the settings writers, with its own savepoint logic.
 *
 * Nesting here removes the reason and the duplicate implementation together.
 *
 * ## Why it asks SQLite rather than counting
 *
 * `db.isTransaction` is the connection's own answer, so a transaction opened by
 * anything else on this connection — the migration runner's `BEGIN IMMEDIATE`,
 * `path-migration`'s write barrier — is seen correctly. A depth counter kept
 * beside the connection would be right only about the transactions it opened
 * itself, and wrong in exactly the cases where being wrong means a `BEGIN`
 * inside a `BEGIN`.
 *
 * ## Why a failing inner call still rethrows
 *
 * `ROLLBACK TO` undoes the inner work and leaves the outer transaction open, so
 * a caller that swallowed the error would commit a mutation that half happened.
 * The error is always rethrown; the outer frame decides.
 *
 * ## Where the write guard runs
 *
 * After `BEGIN IMMEDIATE` and before `fn` ({@link guardWrites}). Holding the write lock is
 * what makes its answer final: no other process can migrate the file until this one ends.
 */
export function tx<T>(db: DatabaseSync, fn: () => T): T {
  if (db.isTransaction) {
    const savepoint = `staple_tx_${(savepointSeq += 1)}`;
    const hooks = commitHooks.get(db);
    const before = hooks?.length ?? 0;
    db.exec(`SAVEPOINT ${savepoint}`);
    try {
      const result = fn();
      db.exec(`RELEASE ${savepoint}`);
      return result;
    } catch (error) {
      if (hooks) hooks.length = before;
      try {
        db.exec(`ROLLBACK TO ${savepoint}`);
        db.exec(`RELEASE ${savepoint}`);
      } catch {
        // the outer transaction is already aborting; it owns the rollback
      }
      throw error;
    }
  }

  db.exec("BEGIN IMMEDIATE");
  const hooks: Array<() => void> = [];
  commitHooks.set(db, hooks);
  let result: T;
  try {
    writeGuards.get(db)?.(db);
    result = fn();
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // already rolled back (e.g. by a constraint failure aborting the txn)
    }
    throw error;
  } finally {
    commitHooks.delete(db);
  }
  for (const hook of hooks) hook();
  return result;
}

/**
 * The cache an owner keeps for a connection, found from the connection alone.
 *
 * The value is a `WeakRef`, which is what makes a map keyed on the connection safe
 * here when it is not as the cache itself (see `StatementCache`): nothing in this map
 * keeps a statement, so nothing in it roots the connection. The owner keeps the cache
 * alive; once the owner goes, the cache, its statements and the connection follow.
 */
const cacheOfConnection = new WeakMap<DatabaseSync, WeakRef<StatementCache>>();

/**
 * The compiled statement for a fixed SQL text, for code that holds only the connection
 * (`telemetry/*`, `plan-members`). Uses the cache of the store or hub that owns `db`;
 * a connection nobody caches for (a short-lived read-only open) compiles as before.
 */
export function stmt(db: DatabaseSync, sql: string): StatementSync {
  const cache = cacheOfConnection.get(db)?.deref();
  return cache === undefined ? db.prepare(sql) : cache.get(sql);
}

/** Bounded variant of {@link stmt} for generated column-list `INSERT`/`UPDATE` statements. */
export function stmtBounded(db: DatabaseSync, sql: string): StatementSync {
  const cache = cacheOfConnection.get(db)?.deref();
  return cache === undefined ? db.prepare(sql) : cache.getBounded(sql);
}

/**
 * Run `fn` with a statement cache attached to `db`. Reuses the owner's cache
 * when one exists; otherwise installs a scoped cache for the duration of `fn`
 * and detaches it on exit so no statement roots `db`.
 */
export function withStatementCache<T>(db: DatabaseSync, fn: () => T): T {
  if (cacheOfConnection.get(db)?.deref() !== undefined) return fn();
  const scoped = new StatementCache(db);
  try {
    return fn();
  } finally {
    if (cacheOfConnection.get(db)?.deref() === scoped) cacheOfConnection.delete(db);
  }
}

/** Cheap cross-process change signal: bumps whenever another connection commits. */
export function dataVersion(db: DatabaseSync): number {
  const row = stmt(db, "PRAGMA data_version").get() as { data_version: number };
  return row.data_version;
}
