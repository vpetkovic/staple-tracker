/**
 * Where a run's driver leaves its traces on disk: `<.staple>/runs/<run-id>/`, next to the
 * workspace database.
 *
 * `staple run drive` is a long-running local process. What it says about itself (its pid,
 * its host, a heartbeat, the ticket its session is on) and each session's brief and logs
 * live in this directory, not in the database:
 *
 *   - It needs no migration. A run is machine-local already (`run-store.ts`), and so is the
 *     process driving it; a file beside the database is exactly as local as a column.
 *   - A heartbeat written every few seconds would otherwise be a write transaction every
 *     few seconds against the database the session is working in.
 *
 * `runs/` carries its own `.gitignore` of `*`: the workspace's `.staple/.gitignore` ignores
 * only the database files, and session logs must never be committable.
 *
 * `run status` reads `driver.json` ({@link readDriver}) so any surface can show that a
 * driver is attached. A driver that exits removes it; one that crashes leaves it, and the
 * pid check ({@link DriverAttachment.alive}) says it is gone.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { acquireFileLock, pidAlive } from "./file-lock.js";
import type { DatabaseSync } from "node:sqlite";

/** What a driver writes about itself. */
export interface DriverRecord {
  pid: number;
  host: string;
  /** The provider row or `custom`. */
  agent: string;
  startedAt: string;
  heartbeatAt: string;
  /** The ticket a session is working now; null between sessions. */
  ticket: string | null;
  /** The session's pid while one runs (it leads its own process group). */
  sessionPid: number | null;
  /** When that session started; null between sessions. */
  sessionStartedAt?: string | null;
  logDir: string;
}

/** {@link DriverRecord} as `run status` answers it. */
export interface DriverAttachment extends DriverRecord {
  /** Whether the pid is running: null when the driver is on another host and this one cannot tell. */
  alive: boolean | null;
}

const dbFileCache = new WeakMap<DatabaseSync, string | null>();

/** The database file a connection has open, or null for an in-memory database. */
export function databaseFile(db: DatabaseSync): string | null {
  if (dbFileCache.has(db)) return dbFileCache.get(db)!;
  const rows = db.prepare("PRAGMA database_list").all() as Array<{ name: string; file: string }>;
  const file = rows.find((row) => row.name === "main")?.file ?? "";
  const resolved = file === "" ? null : file;
  dbFileCache.set(db, resolved);
  return resolved;
}

/** `<dir of the database>/runs/<run-id>`: the run's driver file, briefs and session logs. */
export function runDirectory(dbFile: string, runId: string): string {
  return join(dirname(dbFile), "runs", runId);
}

/** Create the run directory, and the self-ignoring `runs/` above it. */
export function ensureRunDirectory(dbFile: string, runId: string): string {
  const dir = runDirectory(dbFile, runId);
  mkdirSync(dir, { recursive: true });
  const ignore = join(dirname(dir), ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "# Autopilot run drivers: briefs, session logs, driver.json. Machine-local.\n*\n");
  return dir;
}

/**
 * Written whole and renamed into place, so a reader never sees half a heartbeat. The
 * temporary name carries the pid: two processes writing at once never share one.
 */
export function writeDriver(dbFile: string, runId: string, record: DriverRecord): void {
  const path = join(ensureRunDirectory(dbFile, runId), "driver.json");
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(tmp, path);
}

export function acquireDriverLock(dbFile: string, runId: string) {
  return acquireFileLock(join(ensureRunDirectory(dbFile, runId), "driver.lock"));
}

/** Whether any process of the group `pgid` is still running. */
export function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function clearDriver(dbFile: string, runId: string): void {
  rmSync(join(runDirectory(dbFile, runId), "driver.json"), { force: true });
}

/** The run's driver, or null when none has attached (or the last one exited cleanly). */
export function readDriver(dbFile: string | null, runId: string): DriverAttachment | null {
  if (dbFile === null) return null;
  const path = join(runDirectory(dbFile, runId), "driver.json");
  if (!existsSync(path)) return null;
  let record: DriverRecord;
  try {
    record = JSON.parse(readFileSync(path, "utf8")) as DriverRecord;
  } catch {
    return null;
  }
  return { ...record, alive: record.host === hostname() ? pidAlive(record.pid) : null };
}
