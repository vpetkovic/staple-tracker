const SLEEP_LOCK = new Int32Array(new SharedArrayBuffer(4));

/** Blocking sleep for synchronous retries and `wait`. */
export function sleep(ms: number): void {
  if (ms > 0) Atomics.wait(SLEEP_LOCK, 0, 0, ms);
}

/** SQLITE_BUSY and friends: contention, not corruption — safe to try again. */
function isTransientLock(error: unknown): boolean {
  return (
    (error as { code?: string } | null)?.code === "ERR_SQLITE_ERROR" &&
    /locked|busy/i.test((error as Error).message)
  );
}

/** Run a poll tick; a lock contention costs the tick, never the process. */
export function tolerateLock<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if (isTransientLock(error)) return undefined;
    throw error;
  }
}

/**
 * Bounded retry for the reads a poller must land before it can start blocking.
 * Long-lived pollers open the workspace while other agents are mid-commit, and
 * openDb runs `PRAGMA journal_mode=WAL` before busy_timeout is armed
 * (core/db.ts), so a concurrent writer can fail the open outright. One-shot
 * commands let that surface; `wait` and `events --follow` promise to block, so
 * they retry briefly instead of dying at t=0.
 */
export function readWithRetry<T>(read: () => T, intervalMs: number): T {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return read();
    } catch (error) {
      if (attempt >= 20 || !isTransientLock(error)) throw error;
      sleep(Math.min(intervalMs, 100));
    }
  }
}
