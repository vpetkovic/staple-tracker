import { chmodSync, existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { NodeSqlite } from "../adapters/node-sqlite.js";
import { type ServerConfig, StartupError } from "../config.js";
import { acquireLock, acquireOperatorLock } from "../lock.js";
import { migrate } from "../migrations.js";
import { save } from "./archive.js";
import { install } from "./restore.js";
import { parseRepo, runRepo } from "./repos.js";

const migrationsDir = join(import.meta.dirname, "migrations");

function requireDatabase(dataDir: string) {
  const db = lstatSync(join(dataDir, "sync.db"), { throwIfNoEntry: false });
  if ((!db?.isFile() || !db.size) && !existsSync(join(dataDir, ".restoring"))) {
    throw new StartupError("No sync.db found. Check DATA_DIR or run repo create first.");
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
      migrate(db.raw, migrationsDir);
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
