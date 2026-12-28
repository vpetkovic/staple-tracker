/**
 * `staple budget collect`: ingest the Codex rollouts that are new or have grown since the
 * last run, under active and archived sessions in configured and default Codex homes.
 *
 * A cursor in the staple home (`telemetry/codex-cursor.json`) keeps each file's size and
 * mtime as of the last successful ingestion, so a run stats every rollout but opens only
 * the ones that changed. Replays are already safe (`BudgetStore.record` dedups), so the
 * cursor is an economy, not a correctness device: losing it re-reads everything once and
 * stores nothing twice.
 *
 * A grown file is read from where the last read stopped (`completeBytes`), not from the
 * start, when that is safe: the first 4 KiB and the 4 KiB the last read ended on are
 * unchanged (two hashes; the second catches a file truncated and regrown past the old
 * offset with the same head), the file is no shorter than that offset, and the
 * last read saw the end of any leading run of fork copies, so no copy test needs the
 * lines before it. Otherwise (a fork still inside its copied history, a rewritten file,
 * a cursor from before this was recorded) the whole file is read again.
 *
 * A run is bounded: at most `maxFiles` rollouts, newest first, so the session that is
 * running now is read on every run and a large backlog drains over several. A file that
 * fails keeps its old cursor and is retried next run. Each run appends one summary line
 * to `logs/budget-collect.log`, which is rotated at {@link LOG_MAX_BYTES}.
 *
 * One run at a time: the launch agent, a hand-run collect and the UI route share a lock
 * file (`telemetry/collect.lock`). A second run finds it held and returns `locked`,
 * reading nothing. A lock whose process is gone, or older than {@link LOCK_STALE_MS},
 * is taken over.
 *
 * Local only: stat, read and hub.db. No network call.
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, closeSync, linkSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../../../config/atomic.js";
import { readConfig } from "../../../config/file.js";
import { codexBindingFor, codexHome, expandHomePath } from "../bindings.js";
import { isKnownBinding } from "../config.js";
import { ingestBudget, type AttemptLinker } from "../ingest.js";
import { scanCodexRollout, type RolloutState } from "../sources/codex-rollout.js";
import { recordUsageRequests } from "../usage-ledger.js";
import { fileCursor, fileKey, jsonlFiles, resumeOffset, type FileCursor } from "./file-cursor.js";

export const DEFAULT_MAX_FILES = 100;
export const LOG_MAX_BYTES = 256 * 1024;
/** How many per-file errors a run's summary keeps. */
const ERRORS_KEPT = 10;

export { HEAD_BYTES } from "./file-cursor.js";
/** A collect lock older than this is taken over whatever its process says. */
export const LOCK_STALE_MS = 15 * 60 * 1000;

export interface CursorEntry extends FileCursor {
  readonly state?: RolloutState;
  readonly accountRef?: string | null;
  /** The last read saw the end of any leading fork-copy run, so a tail read is safe. */
  readonly leadingRunEnded?: boolean;
}

export interface CollectRunSummary {
  readonly at: string;
  readonly ok: boolean;
  /** A missing binding skips only plan-limit storage. Token collection is independent. */
  readonly skippedReason: "capture_disabled" | "no_codex_binding" | "locked" | null;
  readonly scanned: number;
  readonly changed: number;
  readonly ingested: number;
  readonly deferred: number;
  readonly storedCount: number;
  readonly errors: ReadonlyArray<{ readonly file: string; readonly message: string }>;
}

export interface CodexCursor {
  readonly version: 2;
  readonly files: Readonly<Record<string, CursorEntry>>;
  readonly lastRun: CollectRunSummary | null;
  /** The last run that had an error, kept until a later run is clean. */
  readonly lastError: { readonly at: string; readonly message: string } | null;
}

export interface CollectFileResult {
  readonly file: string;
  readonly accountRef: string | null;
  readonly storedCount: number;
  readonly skipped: Record<string, number>;
  readonly error: string | null;
  /** `tail`: only the lines after the previous read; `full`: the whole file. */
  readonly mode: "full" | "tail";
}

export interface CollectResult extends CollectRunSummary {
  readonly claude?: { scanned: number; changed: number; ingested: number; failed: number };
  readonly homes: ReadonlyArray<{ readonly home: string; readonly sessionsDir: string; readonly accountRef: string; readonly present: boolean }>;
  readonly files: readonly CollectFileResult[];
  readonly cursorPath: string;
  readonly logPath: string;
}

export function cursorPath(home: string): string {
  return join(home, "telemetry", "codex-cursor.json");
}

export function collectLogPath(home: string): string {
  return join(home, "logs", "budget-collect.log");
}

export function readCursor(home: string): CodexCursor {
  const empty: CodexCursor = { version: 2, files: {}, lastRun: null, lastError: null };
  try {
    const parsed = JSON.parse(readFileSync(cursorPath(home), "utf8")) as Partial<CodexCursor>;
    if (parsed?.version !== 2 || typeof parsed.files !== "object" || parsed.files === null) return empty;
    return { version: 2, files: parsed.files, lastRun: parsed.lastRun ?? null, lastError: parsed.lastError ?? null };
  } catch {
    // Absent or damaged: start over. Every rollout is read once more and nothing is stored twice.
    return empty;
  }
}

/** Keep a log file bounded: past `max` bytes it becomes `<file>.1`, replacing the older one. */
export function rotateLog(path: string, max = LOG_MAX_BYTES): void {
  try {
    if (statSync(path).size > max) renameSync(path, `${path}.1`);
  } catch {
    // no log yet
  }
}

export interface CollectOptions {
  readonly maxFiles?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => string;
  readonly attemptLinker?: AttemptLinker;
  /** Extra log files to keep bounded (the launch agent's own stdout log). */
  readonly rotate?: readonly string[];
}

export function lockPath(home: string): string {
  return join(home, "telemetry", "collect.lock");
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function hasLiveOwner(raw: string, nowMs: number): boolean {
  try {
    const holder = JSON.parse(raw) as { pid?: unknown; at?: unknown } | null;
    if (typeof holder?.pid !== "number") return false;
    const at = typeof holder.at === "string" ? Date.parse(holder.at) : Number.NaN;
    if (Number.isFinite(at) && nowMs - at >= LOCK_STALE_MS) return false;
    return processAlive(holder.pid);
  } catch {
    return false; // An unreadable record left by a crashed writer.
  }
}

/**
 * Take the collect lock and return its release function, or false when busy.
 *
 * Link the complete owner record into place exclusively. Creating the lock itself
 * with `wx` exposes an empty file that a simultaneous Stop can mistake for a dead
 * owner, letting both overwrite the same session list.
 * A live pid keeps its lock even when its `at` cannot be read; only a dead or missing
 * pid, or a readable `at` older than {@link LOCK_STALE_MS}, makes it stale.
 */
export function acquireLock(home: string, nowMs: number, hooks: LockHooks = {}): false | (() => void) {
  return acquireLockFile(lockPath(home), nowMs, hooks);
}

interface LockHooks {
  readonly beforeWrite?: () => void;
  readonly beforeMoveAside?: () => void;
  readonly beforeReplace?: () => void;
}

/** {@link acquireLock} for any lock file: the live poll run keeps its own (`telemetry/poll.lock`). */
export function acquireLockFile(path: string, nowMs: number, hooks: LockHooks = {}): false | (() => void) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const id = randomBytes(12).toString("hex");
  const pending = `${path}.pending-${id}`;
  const owner = JSON.stringify({ pid: process.pid, at: new Date(nowMs).toISOString(), id });
  const fd = openSync(pending, "wx", 0o600);
  try {
    try {
      hooks.beforeWrite?.();
      writeFileSync(fd, owner);
    } finally {
      closeSync(fd);
    }
    if (!publishOwner(path, pending, nowMs, hooks)) return false;
    return () => releaseOwner(path, owner);
  } finally {
    rmSync(pending, { force: true });
  }
}

function linkOwner(pending: string, path: string): boolean {
  try {
    linkSync(pending, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return false;
  }
}

// Serialize both creation and replacement. An expired owner can release the
// lock after the stale check, just before a new writer would otherwise link it.
function publishOwner(path: string, pending: string, nowMs: number, hooks?: LockHooks): boolean {
  const guard = `${path}.takeover`;
  const raw = readOwner(path);
  if (raw !== null) {
    if (hasLiveOwner(raw, nowMs)) return false;
    hooks?.beforeMoveAside?.();
  }
  if (!linkOwner(pending, guard)) {
    // Only a crashed reclaimer needs another guard. Keep pending for the
    // actual lock even when recovering an abandoned guard.
    if (!publishOwner(guard, pending, nowMs)) return false;
  }
  try {
    if (raw === null) return linkOwner(pending, path);
    if (readOwner(path) !== raw) return false;
    hooks?.beforeReplace?.();
    rmSync(path, { force: true });
    return linkOwner(pending, path);
  } finally {
    rmSync(guard, { force: true });
  }
}

// A slow poll can outlive its lease. Check the unique record under the same
// guard as takeover so an old finally block cannot remove its successor.
function releaseOwner(path: string, owner: string): void {
  const guard = `${path}.takeover`;
  for (let attempt = 0; attempt < 40; attempt++) {
    if (readOwner(path) !== owner) return;
    if (acquireLockFile(guard, Date.now())) {
      try {
        if (readOwner(path) === owner) rmSync(path, { force: true });
      } finally {
        rmSync(guard, { force: true });
      }
      return;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
  throw new Error("Timed out releasing the collection lock");
}

function readOwner(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function collectCodexRollouts(home: string, options: CollectOptions = {}): CollectResult {
  const now = options.now ?? (() => new Date().toISOString());
  const at = now();
  const release = acquireLock(home, Date.now());
  if (!release) {
    const summary: CollectRunSummary = { at, ok: false, skippedReason: "locked", scanned: 0, changed: 0, ingested: 0, deferred: 0, storedCount: 0, errors: [] };
    const logPath = collectLogPath(home);
    mkdirSync(join(home, "logs"), { recursive: true, mode: 0o700 });
    rotateLog(logPath);
    appendFileSync(logPath, `${JSON.stringify(summary)}\n`, { mode: 0o600 });
    return { ...summary, homes: [], files: [], cursorPath: cursorPath(home), logPath };
  }
  try {
    return collectLocked(home, options, now, at);
  } finally {
    release();
  }
}

function collectLocked(home: string, options: CollectOptions, now: () => string, at: string): CollectResult {
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const telemetry = readConfig(home).config.telemetry;
  const cursor = readCursor(home);
  const homes = telemetry.bindings
    .filter(isKnownBinding)
    .flatMap((binding) => (binding.source === "codex_rollout" ? [binding] : []))
    .map((binding) => {
      const codexHome = expandHomePath(binding.home);
      const sessionsDir = join(codexHome, "sessions");
      return { home: codexHome, sessionsDir, accountRef: binding.accountRef, present: existsSync(sessionsDir) || existsSync(join(codexHome, "archived_sessions")) };
    });

  const files: CollectFileResult[] = [];
  const nextFiles: Record<string, CursorEntry> = { ...cursor.files };
  let scanned = 0;
  let changed = 0;
  let skippedReason: CollectRunSummary["skippedReason"] = null;
  if (!telemetry.budgetCapture) skippedReason = "capture_disabled";
  else {
    if (homes.length === 0) skippedReason = "no_codex_binding";
    const seen = new Set<string>();
    const candidates: Array<{ path: string; key: string; entry: CursorEntry }> = [];
    const directories = new Set([...homes.map(h => h.home), codexHome(options.env)]);
    for (const dir of directories) {
      const accountRef = codexBindingFor(telemetry, dir)?.accountRef ?? null;
      for (const tree of ["sessions", "archived_sessions"]) {
        for (const path of jsonlFiles(join(dir, tree), "rollout-")) {
          const key = fileKey(path);
          if (seen.has(key)) continue;
          seen.add(key);
          let stat;
          try { stat = statSync(path); } catch { continue; }
          scanned++;
          const entry = { size: stat.size, mtimeMs: stat.mtimeMs, accountRef };
          const previous = cursor.files[key];
          if (previous?.size === entry.size && previous.mtimeMs === entry.mtimeMs && previous.accountRef === accountRef) continue;
          candidates.push({ path, key, entry });
        }
      }
    }
    for (const key of Object.keys(nextFiles)) if (!seen.has(key)) delete nextFiles[key];
    changed = candidates.length;
    candidates.sort((a, b) => b.entry.mtimeMs - a.entry.mtimeMs || a.path.localeCompare(b.path));
    for (const { path, key, entry } of candidates.slice(0, maxFiles)) {
      let mode: "full" | "tail" = "full";
      try {
        const previous = cursor.files[key];
        const offset = previous?.leadingRunEnded && previous.accountRef === entry.accountRef ? resumeOffset(path, previous, entry.size) : null;
        const from = offset !== null && previous?.state ? { offset, state: previous.state } : null;
        mode = from ? "tail" : "full";
        const scan = scanCodexRollout(path, { from });
        const result = entry.accountRef ? ingestBudget(
          { source: "codex-rollout", file: path, rolloutScan: scan },
          { home, now, attemptLinker: options.attemptLinker },
        ) : null;
        if (!recordUsageRequests(home, scan.requests, scan.replaceSession)) throw new Error("Usage store unavailable");
        nextFiles[key] = { ...fileCursor(path, entry, scan.completeBytes), accountRef: entry.accountRef,
          state: scan.state, leadingRunEnded: scan.leadingRunEnded };
        files.push({ file: path, accountRef: result?.accountRef ?? null, storedCount: result?.storedCount ?? 0,
          skipped: result?.skipped ?? {}, error: null, mode });
      } catch {
        files.push({ file: key, accountRef: null, storedCount: 0, skipped: {}, error: "Could not collect rollout", mode });
      }
    }
  }

  const errors = files.filter((file) => file.error !== null).map((file) => ({ file: file.file, message: file.error! }));
  const summary: CollectRunSummary = {
    at,
    ok: errors.length === 0 && skippedReason !== "capture_disabled",
    skippedReason,
    scanned,
    changed,
    ingested: files.length - errors.length,
    deferred: Math.max(0, changed - files.length),
    storedCount: files.reduce((sum, file) => sum + file.storedCount, 0),
    errors: errors.slice(0, ERRORS_KEPT),
  };
  const lastError =
    errors.length > 0
      ? { at, message: `${errors.length} rollout(s) failed; first: ${errors[0]!.file}: ${errors[0]!.message}` }
      : skippedReason === "capture_disabled"
        ? { at, message: "budget capture is off; nothing was read" }
        : null;
  const next: CodexCursor = { version: 2, files: nextFiles, lastRun: summary, lastError };
  mkdirSync(join(home, "telemetry"), { recursive: true, mode: 0o700 });
  writeFileAtomic(cursorPath(home), `${JSON.stringify(next)}\n`, { mode: 0o600 });

  const logPath = collectLogPath(home);
  mkdirSync(join(home, "logs"), { recursive: true, mode: 0o700 });
  for (const path of [logPath, ...(options.rotate ?? [])]) rotateLog(path);
  appendFileSync(logPath, `${JSON.stringify(summary)}\n`, { mode: 0o600 });

  return { ...summary, homes, files, cursorPath: cursorPath(home), logPath };
}
