import type { DatabaseSync } from "node:sqlite";
import { openSqlite } from "./sqlite.js";
import { StapleError } from "./types.js";

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';

function schema(db: DatabaseSync, database: "main" | "replacement") {
  return db.prepare(`SELECT type, name, sql FROM ${database}.sqlite_schema
    WHERE name NOT GLOB 'sqlite_*' AND sql IS NOT NULL ORDER BY rowid`).all() as
    Array<{ type: string; name: string; sql: string }>;
}

function copyRows(db: DatabaseSync, table: string) {
  const columns = db.prepare("SELECT name FROM pragma_table_xinfo(?, 'replacement') WHERE hidden=0")
    .all(table).map(row => String(row.name));
  const info = db.prepare("SELECT wr FROM pragma_table_list WHERE schema='replacement' AND name=?").get(table);
  if (!info?.wr) {
    const names = new Set(columns.map(name => name.toLowerCase()));
    const rowid = ["rowid", "_rowid_", "oid"].find(name => !names.has(name));
    if (!rowid) throw new StapleError("conflict", `Cannot preserve row IDs for table ${table}.`);
    columns.unshift(rowid);
  }
  const fields = columns.map(quote).join(", ");
  const name = quote(table);
  db.exec(`INSERT INTO main.${name} (${fields}) SELECT ${fields} FROM replacement.${name}`);
}

function replaceContents(db: DatabaseSync): void {
  const previous = schema(db, "main");
  const next = schema(db, "replacement");
  for (const type of ["trigger", "view", "table"]) {
    for (const item of previous) {
      if (item.type === type) db.exec(`DROP ${type.toUpperCase()} main.${quote(item.name)}`);
    }
  }
  // Rebuild indexes and triggers only after all rows are back. In particular,
  // copying rows must not fire the workspace's own derived-status triggers.
  const tables = next.filter(item => item.type === "table");
  for (const table of tables) db.prepare(table.sql).run();
  for (const table of tables) copyRows(db, table.name);
  if (db.prepare("SELECT 1 FROM replacement.sqlite_schema WHERE name='sqlite_sequence'").get()) {
    db.exec("DELETE FROM main.sqlite_sequence; INSERT INTO main.sqlite_sequence SELECT * FROM replacement.sqlite_sequence");
  }
  for (const type of ["index", "view", "trigger"]) {
    for (const item of next) if (item.type === type) db.prepare(item.sql).run();
  }
  for (const key of ["user_version", "application_id"]) {
    const value = Number(db.prepare(`PRAGMA replacement.${key}`).get()![key]);
    db.exec(`PRAGMA main.${key}=${value}`);
  }
  const actual = new Map(schema(db, "main").map(item => [item.type + ":" + item.name, item.sql]));
  if (actual.size !== next.length || next.some(item => actual.get(item.type + ":" + item.name) !== item.sql)) {
    throw new StapleError("conflict", "The restored schema differs from the prepared copy. Nothing was replaced.");
  }
  for (const table of tables) {
    const name = quote(table.name);
    if (db.prepare(`SELECT (SELECT count(*) FROM main.${name}) <> (SELECT count(*) FROM replacement.${name}) AS changed`).get()?.changed) {
      throw new StapleError("conflict", `Row count changed for ${table.name}. Nothing was replaced.`);
    }
  }
  const check = db.prepare("PRAGMA main.quick_check").all();
  if (check.length !== 1 || check[0]?.quick_check !== "ok" || db.prepare("PRAGMA main.foreign_key_check").get()) {
    throw new StapleError("conflict", "The restored workspace failed its integrity checks. Nothing was replaced.");
  }
}

const BUSY_TIMEOUT_MS = 3000;
const LOCK_POLL_BUSY_MS = 25;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Acquire the writer lock without letting SQLite's 100 ms busy-handler backoff
 * starve restore behind a steady stream of short concurrent writes. Each
 * attempt caps `busy_timeout` at {@link LOCK_POLL_BUSY_MS} so probes stay
 * frequent enough to slip between back-to-back writers, while still failing
 * promptly at {@link timeoutMs} when a writer holds a transaction open.
 */
function beginImmediate(db: DatabaseSync, timeoutMs: number): void {
  const deadline = Date.now() + timeoutMs;
  db.exec(`PRAGMA busy_timeout=${LOCK_POLL_BUSY_MS}`);
  try {
    for (;;) {
      const started = Date.now();
      try {
        db.exec("BEGIN IMMEDIATE");
        return;
      } catch (error) {
        const code = (error as { errcode?: number }).errcode;
        if ((code !== 5 && code !== 6) || Date.now() >= deadline) throw error;
        if (Date.now() - started < 1) sleepSync(2);
      }
    }
  } finally {
    db.exec(`PRAGMA busy_timeout=${timeoutMs}`);
  }
}

/**
 * A WAL belongs to a path. Renaming a new database onto that path leaves a
 * process holding the old file free to attach the new WAL. Keep both the
 * inode and WAL mode. Readers can finish their old snapshots. Writers queue
 * behind the same lock from the safety copy through verification and commit.
 */
export function replaceWorkspaceContents(
  path: string, prepared: string, saveCurrent: (db: DatabaseSync) => void, beforeCommit: () => void,
): void {
  const db = openSqlite(path);
  try {
    db.exec(`PRAGMA busy_timeout=${BUSY_TIMEOUT_MS}; PRAGMA foreign_keys=OFF; PRAGMA synchronous=FULL`);
    if (db.prepare("PRAGMA journal_mode=WAL").get()?.journal_mode !== "wal") {
      throw new StapleError("conflict", "Cannot restore this workspace safely without SQLite WAL support.");
    }
    db.prepare("ATTACH DATABASE ? AS replacement").run(prepared);
    beginImmediate(db, BUSY_TIMEOUT_MS);
    saveCurrent(db);
    replaceContents(db);
    beforeCommit();
    db.exec("COMMIT");
  } finally {
    // Closing a connection rolls back an unfinished transaction, including DDL.
    db.close();
  }
}
