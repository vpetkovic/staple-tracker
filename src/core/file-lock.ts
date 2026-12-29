import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { hostFingerprint } from "./host-id.js";
import { StapleError } from "./types.js";

type Holder = { pid: number; host: string };
type Owner = Holder & { hostId?: string; token?: string; start?: string };
const held = new Set<string>();

export async function waitForFileLock(path: string, timeoutMs = 5000): Promise<{ release(): void }> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const lock = acquireFileLock(path);
    if ("release" in lock) return lock;
    if (performance.now() >= deadline) throw new StapleError("conflict", "Another operation is still running. Try again shortly.");
    await delay(25);
  }
}

/**
 * One owner per path: a lock, created with O_EXCL and holding the owner's pid and
 * host. Two `run drive` processes starting at once cannot both create it, so they cannot
 * both read "no live driver" and go on. Returns the release function, or the owner that
 * holds it.
 *
 * ## Taking over a stale lock
 *
 * A lock whose owner is gone (its pid is not running on this host, or now names another
 * process) is stale. Removing it
 * and creating a new one is a race: two processes both judge it stale, one removes it and
 * creates its own, and the other then removes THAT one and creates a second. So the
 * judgement and the replacement happen under a second lock, `<path>.takeover`, also
 * O_EXCL: one process at a time re-reads the owner under it, and only a still-stale lock is
 * replaced, written whole to a temporary file and renamed over it (atomic). While the stale
 * file stands nobody can create a lock beside it, and once it is replaced every other
 * process reads a live owner. A takeover lock whose own writer is gone is removed; a file
 * that vanishes between two reads (a release, a takeover) is read again, never a crash.
 */
export function acquireFileLock(path: string): { release: () => void } | { heldBy: Holder } {
  ownStart ??= processStart(process.pid);
  const mine = { pid: process.pid, host: hostname(), hostId: hostFingerprint(), token: randomUUID(), start: ownStart };
  function owned() {
    held.add(mine.token);
    return { release() {
      if (held.delete(mine.token) && lockOwner(path)?.token === mine.token) rmSync(path, { force: true });
    } };
  }
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const fd = openSync(path, "wx", 0o600);
      try {
        writeSync(fd, JSON.stringify(mine));
      } finally {
        closeSync(fd);
      }
      return owned();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const verdict = judge(path);
    if (verdict === "gone") continue;
    if (verdict !== "stale") return { heldBy: verdict };
    const taken = takeOver(path, mine);
    if (taken === "retry") continue;
    if (taken === "mine") return owned();
    return { heldBy: taken };
  }
  const { pid, host } = lockOwner(path) ?? { pid: 0, host: "unknown" };
  return { heldBy: { pid, host } };
}

/**
 * Which process a pid named when the lock was written. A pid is reused, so the pid alone
 * would let a dead owner look alive. Only compared for equality, never against a clock: a
 * clock that steps after a resume must not make a live owner look dead.
 */
function processStart(pid: number): string | undefined {
  try {
    if (process.platform === "linux") {
      // Field 2 (the command) can itself contain spaces and closing parentheses.
      const stat = readFileSync("/proc/" + pid + "/stat", "utf8");
      const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]; // field 22, in ticks since boot
      return start && readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() + ":" + start;
    }
    if (process.platform === "darwin") {
      return execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
        encoding: "utf8", timeout: 1000, stdio: "pipe", env: { LC_ALL: "C", TZ: "UTC" },
      }).trim() || undefined;
    }
  } catch { /* Without a reliable start a live pid keeps its lock. */ }
}
let ownStart: string | undefined;

/** Read-only diagnosis. Never acquires, replaces or removes a lock. */
export function inspectFileLock(path: string): (Holder & { stale: boolean }) | undefined {
  const owner = lockOwner(path);
  const file = statSync(path, { throwIfNoEntry: false });
  if (!file) return;
  if (!owner) {
    // A creator can be between open and write. Give it time to finish.
    return { pid: 0, host: "unknown", stale: Date.now() - file.mtimeMs >= 10_000 };
  }
  const { pid, host, hostId, token, start } = owner;
  const local = hostId ? hostId === hostFingerprint() : host === hostname();
  if (!local) return { pid, host, stale: false };
  if (pid === process.pid) return { pid, host, stale: !token || !held.has(token) };
  if (!pidAlive(pid)) return { pid, host, stale: true };
  const now = start && processStart(pid);
  return { pid, host, stale: !!now && now !== start };
}

function judge(path: string): Holder | "stale" | "gone" {
  const lock = inspectFileLock(path);
  if (!lock) return "gone";
  return lock.stale ? "stale" : { pid: lock.pid, host: lock.host };
}

/** Replace a stale lock with `mine`, under the takeover lock: `mine`, the live owner, or `retry`. */
function takeOver(path: string, mine: Owner): "mine" | "retry" | Holder {
  const guard = `${path}.takeover`;
  try {
    const fd = openSync(guard, "wx", 0o600);
    try {
      writeSync(fd, JSON.stringify(mine));
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    // Another process is taking over. One whose writer is gone left it behind: clear it.
    if (judge(guard) === "stale") rmSync(guard, { force: true });
    sleepSync(20);
    return "retry";
  }
  try {
    // Under the takeover lock, the judgement is the only one being made.
    const verdict = judge(path);
    if (verdict === "gone") return "retry";
    if (verdict !== "stale") return verdict;
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(mine), { mode: 0o600, flag: "wx" });
    renameSync(tmp, path);
    const now = lockOwner(path);
    if (!now) return "retry";
    return now.token === mine.token ? "mine" : { pid: now.pid, host: now.host };
  } finally {
    rmSync(guard, { force: true });
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function lockOwner(path: string): Owner | null {
  try {
    const owner = JSON.parse(readFileSync(path, "utf8")) as Owner;
    return Number.isSafeInteger(owner.pid) && owner.pid > 0 && typeof owner.host === "string" ? owner : null;
  } catch {
    return null;
  }
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the pid exists and belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
