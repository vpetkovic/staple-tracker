import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { StartupError } from "./config.js";

export class ServerBusy extends StartupError {}

/**
 * Hold SQLite's OS lock on a dedicated file for the lifetime of a server or offline
 * restore. Never unlink it: two processes could otherwise lock different inodes.
 */
export function acquireLock(dataDir: string, restoring = false): () => void {
  return lockFile(dataDir, "server.lock", restoring);
}

// Live commands share this second lock. Restore alone needs both files
// exclusively, so it can never rename a database under an open connection.
export function acquireOperatorLock(dataDir: string, restoring: boolean): () => void {
  return lockFile(dataDir, "operator.lock", restoring);
}

function lockFile(dataDir: string, name: string, restoring: boolean): () => void {
  let lock: DatabaseSync | undefined;
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const directory = lstatSync(dataDir);
    if (!directory.isDirectory()) throw new Error();
    const uid = process.getuid?.();
    if (uid !== undefined && directory.uid !== uid) {
      throw new StartupError(`Give ownership of DATA_DIR to the service user (UID ${uid}) before starting.`);
    }
    const file = join(dataDir, name);
    try {
      closeSync(openSync(file, "wx", 0o600));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST" || !lstatSync(file).isFile()) throw err;
      chmodSync(file, 0o600);
    }
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    lock = new DatabaseSync(file);
    lock.exec(name === "operator.lock" && !restoring
      ? "BEGIN; SELECT count(*) FROM sqlite_schema"
      : "PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");
    if (existsSync(join(dataDir, ".importing")) && !existsSync(join(dataDir, "sync.db"))) {
      throw new StartupError("An import was interrupted. Import again into a new DATA_DIR.");
    }
    if (!restoring && existsSync(join(dataDir, ".restoring"))) {
      throw new StartupError("A restore was interrupted. Run restore again before starting the server.");
    }
    return lock.close.bind(lock);
  } catch (err) {
    lock?.close();
    if (err instanceof StartupError) throw err;
    if ((err as { errcode?: number }).errcode === 5) {
      if (name === "operator.lock") throw new StartupError("A restore or operator command is running. Try again when it finishes.");
      throw new ServerBusy("Another server or restore is already using DATA_DIR. Stop it before trying again.");
    }
    throw new StartupError("Set DATA_DIR to a writable directory where the service can lock its files.");
  }
}
