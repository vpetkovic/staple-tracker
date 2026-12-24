import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { runtimeDir } from "../../install/types.js";
import { processAlive } from "../../ui/running-server.js";
import { StapleError } from "../types.js";

export const STALE_LOCK_MS = 30 * 60 * 1000;
const record = z.object({
  pid: z.number().int().positive(), host: z.string(), startedAt: z.string().datetime(),
  operation: z.string(), targetVersion: z.string().nullable(),
});
export type UpdateLock = z.infer<typeof record>;

export function readUpdateLock(home: string): UpdateLock | null {
  try {
    const parsed = record.safeParse(JSON.parse(readFileSync(join(runtimeDir(home), "update.lock"), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function acquireUpdateLock(home: string, options: Pick<UpdateLock, "operation" | "targetVersion"> & { now?: Date }) {
  const { now = new Date(), operation, targetVersion } = options;
  const lock = { pid: process.pid, host: hostname(), startedAt: now.toISOString(), operation, targetVersion };
  const path = join(runtimeDir(home), "update.lock");
  mkdirSync(runtimeDir(home), { recursive: true, mode: 0o700 });
  let staleBreak: { reason: "expired" | "dead_pid"; previous: UpdateLock | null } | null = null;
  for (;;) {
    let fd;
    try {
      fd = openSync(path, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const existing = statSync(path, { throwIfNoEntry: false });
      if (!existing) continue;
      const previous = readUpdateLock(home);
      const age = +now - (previous ? Date.parse(previous.startedAt) : existing.mtimeMs);
      const dead = previous && previous.host === lock.host && !processAlive(previous.pid);
      if (!dead && age < STALE_LOCK_MS) {
        const owner = previous ? previous.operation + " by pid " + previous.pid + " on " + previous.host : "lock being written";
        throw new StapleError("conflict", "Update in progress: " + owner);
      }
      // Serialize stale breakers. A second contender must never unlink the new owner's file.
      const guard = path + ".break";
      try {
        closeSync(openSync(guard, "wx", 0o600));
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
        const breaker = statSync(guard, { throwIfNoEntry: false });
        if (!breaker) continue;
        if (Date.now() - breaker.mtimeMs >= STALE_LOCK_MS) {
          rmSync(guard, { force: true });
          continue;
        }
        throw new StapleError("conflict", "Another updater is recovering a stale lock.");
      }
      try {
        const current = statSync(path, { throwIfNoEntry: false });
        if (current?.ino !== existing.ino || current.ctimeMs !== existing.ctimeMs) continue;
        staleBreak = { reason: dead ? "dead_pid" : "expired", previous };
        rmSync(path, { force: true });
      } finally {
        rmSync(guard, { force: true });
      }
      continue;
    }
    try {
      writeFileSync(fd, JSON.stringify(lock) + "\n");
      const identity = fstatSync(fd);
      const ownsLock = () => {
        const current = statSync(path, { throwIfNoEntry: false });
        return current?.ino === identity.ino && current.ctimeMs === identity.ctimeMs;
      };
      return { lock, staleBreak, ownsLock, release() { if (ownsLock()) rmSync(path, { force: true }); } };
    } catch (error) {
      rmSync(path, { force: true });
      throw error;
    } finally {
      closeSync(fd);
    }
  }
}
