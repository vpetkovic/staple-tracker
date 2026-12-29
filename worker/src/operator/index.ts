import { chmodSync, existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { NodeSqlite } from "../adapters/node-sqlite.js";
import { type ServerConfig, StartupError } from "../config.js";
import { acquireLock, acquireOperatorLock, ServerBusy } from "../lock.js";
import { migrate } from "../migrations.js";
import { history, save } from "./archive.js";
import { install } from "./restore.js";
import { parseRepo, runRepo } from "./repos.js";

const migrationsDir = join(import.meta.dirname, "migrations");

function requireDatabase(dataDir: string) {
  const db = lstatSync(join(dataDir, "sync.db"), { throwIfNoEntry: false });
  if ((!db?.isFile() || !db.size) && !existsSync(join(dataDir, ".restoring"))) {
    throw new StartupError("No sync.db found. Check DATA_DIR or run repo create first.");
  }
}

// A newer operator image must never migrate a running server out from under it.
// Keep the separate operator lock until the command finishes, including file I/O.
function prepareDatabase(dataDir: string, db: DatabaseSync) {
  let release;
  try {
    release = acquireLock(dataDir);
  } catch (error) {
    if (!(error instanceof ServerBusy)) throw error;
    const files = readdirSync(migrationsDir).filter(name => name.endsWith(".sql")).sort();
    const applied = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='d1_migrations'").get() ? history(db) : [];
    if (applied.length !== files.length || applied.some((name, i) => name !== files[i])) {
      throw new StartupError("Database migrations differ. Run this command with the running server's own version, for example via docker compose exec.");
    }
    return;
  }
  try {
    migrate(db, migrationsDir);
  } finally {
    release();
  }
}

async function live(dataDir: string, create: boolean, run: (db: DatabaseSync) => void | Promise<void>) {
  if (!create) requireDatabase(dataDir);
  const release = acquireOperatorLock(dataDir, false);
  try {
    if (create) {
      const file = lstatSync(join(dataDir, "sync.db"), { throwIfNoEntry: false });
      if (file && !file.isFile()) throw new StartupError("Use a regular file for sync.db.");
      chmodSync(dataDir, 0o700);
    }
    // Opening a server environment here would clear the running server's temporary uploads.
    const db = new NodeSqlite(join(dataDir, "sync.db"));
    try {
      prepareDatabase(dataDir, db.raw);
      await run(db.raw);
    } finally {
      db.close();
    }
  } finally {
    release();
  }
}

export function repo(config: ServerConfig, args: string[]) {
  const command = parseRepo(args);
  return live(config.dataDir, command.action === "create", db => runRepo(db, command));
}

export function backup(config: ServerConfig, args: string[]) {
  if (args.length !== 1 || !args[0]) throw new StartupError("Use backup <out-dir>.");
  return live(config.dataDir, false, db => save(config, db, args[0]!));
}

export async function restore(config: ServerConfig, args: string[]) {
  if (args.length !== 1 || !args[0]) throw new StartupError("Use restore <backup-dir>.");
  const release = acquireLock(config.dataDir, true);
  try {
    const releaseOperators = acquireOperatorLock(config.dataDir, true);
    try {
      await install(config, args[0], migrationsDir);
    } finally {
      releaseOperators();
    }
  } finally {
    release();
  }
}
