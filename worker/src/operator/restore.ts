import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { transaction } from "../adapters/node-sqlite.js";
import { type ServerConfig, StartupError } from "../config.js";
import { migrate } from "../migrations.js";
import { copyBlobs, counts, history, storage } from "./archive.js";

function readManifest(file: string, config: ServerConfig) {
  let manifest;
  try {
    if (!lstatSync(file).isFile()) throw new Error();
    manifest = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    throw new StartupError("Cannot read backup.json. Choose a complete backup directory.");
  }
  if (manifest?.format !== 1) throw new StartupError("Unsupported backup format. Use a matching server version.");
  if (!isDeepStrictEqual(manifest.store, storage(config))) {
    throw new StartupError("The configured blob store differs from this backup. Check the store, endpoint, bucket and prefix.");
  }
  return manifest;
}

function liveCounters(file: string) {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const live = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = live.prepare("SELECT repo_id, epoch, last_seq, last_fencing_token FROM repos").all();
    return new Map(rows.map(row => [row.repo_id, row]));
  } catch (err) {
    // Recovery from SQLITE_CORRUPT or SQLITE_NOTADB must still be possible.
    // A fresh epoch fences devices even when the old counters are unreadable.
    const code = (err as { errcode?: number }).errcode;
    if (code !== 11 && code !== 26) throw err;
    process.stderr.write("The current database is damaged. Its counters cannot be preserved.\n");
    return null;
  } finally {
    live.close();
  }
}

// An old cursor beyond the restored head would quietly skip new operations.
// Move the saved log AND its checkpoints together. A bare epoch change would
// serve an empty snapshot. Preserve sequence and fencing reservations made
// since the backup, including when the same backup is restored repeatedly.
function changeEpoch(db: DatabaseSync, current: string) {
  const previous = existsSync(current) ? liveCounters(current) : null;
  transaction(db, () => {
    db.exec("DELETE FROM leases; UPDATE restores SET status = 'abandoned' WHERE status = 'staging'");
    for (const row of db.prepare("SELECT repo_id, epoch FROM repos").all()) {
      const id = String(row.repo_id);
      const epoch = Number(row.epoch);
      const old = previous?.get(id);
      // A staged cloud restore may already occupy epoch + 1. The clock also
      // distinguishes restores after loss of the original server's disk.
      const next = Math.max(Date.now(), epoch + 2, Number(old?.epoch ?? 0) + 1);
      for (const table of ["ops", "fold_marks", "fold_versions", "fold_current", "fold_current_head", "backups"]) {
        db.prepare(`UPDATE ${table} SET epoch = ? WHERE repo_id = ? AND epoch = ?`).run(next, id, epoch);
      }
      db.prepare(`UPDATE repos SET epoch = ?, last_seq = max(last_seq, ?),
        last_fencing_token = max(last_fencing_token, ?) WHERE repo_id = ?`)
        .run(next, old?.last_seq ?? 0, old?.last_fencing_token ?? 0, id);
    }
  });
}

async function prepare(config: ServerConfig, source: string, stage: string, migrationsDir: string) {
  const manifest = readManifest(join(source, "backup.json"), config);
  const file = join(stage, "sync.db");
  const original = join(source, "sync.db");
  if (!lstatSync(original, { throwIfNoEntry: false })?.isFile()) throw new StartupError("The backup lacks sync.db.");
  copyFileSync(original, file);
  chmodSync(file, 0o600);
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const db = new DatabaseSync(file);
  try {
    try {
      if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok") throw new Error();
    } catch {
      throw new StartupError("The backup database failed its SQLite integrity check. Choose another backup.");
    }
    try {
      const applied = history(db);
      if (!applied.length || !isDeepStrictEqual(applied, manifest.migrations)) throw new Error();
      // The same runner checks for an exact prefix and upgrades only this staged copy.
      migrate(db, migrationsDir);
    } catch {
      throw new StartupError("The backup migration history is missing, different or newer. Use a matching server version.");
    }
    if (!config.s3 && !lstatSync(join(source, "blobs"), { throwIfNoEntry: false })?.isDirectory()) {
      throw new StartupError("The backup is incomplete. The blobs directory is missing.");
    }
    const copied = config.s3 ? null : await copyBlobs(db, source, stage);
    if (!isDeepStrictEqual(counts(db, copied), manifest.counts)) {
      throw new StartupError("The backup is incomplete. Its counts differ from backup.json.");
    }
    changeEpoch(db, join(config.dataDir, "sync.db"));
  } finally {
    db.close();
  }
}

const files = ["sync.db", "sync.db-wal", "sync.db-shm", "sync.db-journal", "blobs"];

// The directory rename publishes a complete install plan. Server startup and
// live commands refuse while it exists. Each subsequent rename is its own
// progress record, so SIGKILL between any two just leaves a shorter run.
export async function install(config: ServerConfig, directory: string, migrationsDir: string) {
  const { dataDir } = config;
  const source = resolve(directory);
  const pending = join(dataDir, ".restoring");
  if (!existsSync(pending)) {
    const current = lstatSync(join(dataDir, "sync.db"), { throwIfNoEntry: false });
    if (current && (!current.isFile() || !current.size)) {
      throw new StartupError("No usable sync.db found. Choose an empty DATA_DIR to restore onto a new disk.");
    }
    // Lock files persist, and a process killed during validation can leave
    // its private staging directory. Neither represents installed data.
    if (!current && readdirSync(dataDir).some(name =>
      !(name === "lost+found" && lstatSync(join(dataDir, name)).isDirectory()) &&
      !/^(server|operator)\.lock(-journal)?$/.test(name) && !/^\.restore-[a-zA-Z0-9]{6}$/.test(name))) {
      throw new StartupError("This directory contains files but no sync.db. Choose an empty DATA_DIR for restore.");
    }
    if (!current) chmodSync(dataDir, 0o700);
    const stage = mkdtempSync(join(dataDir, ".restore-"));
    try {
      await prepare(config, source, stage, migrationsDir);
      const previous = current ? "before-restore-" + new Date().toISOString().replaceAll(":", "-") : null;
      const old = files.filter(name => existsSync(join(dataDir, name)));
      const plan = { format: 1, store: storage(config), previous, source, old };
      writeFileSync(join(stage, "install.json"), JSON.stringify(plan), { mode: 0o600 });
      if (previous) mkdirSync(join(dataDir, previous), { mode: 0o700 });
      renameSync(stage, pending);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
  const plan = readManifest(join(pending, "install.json"), config);
  if (plan.source !== source || !Array.isArray(plan.old) || (plan.previous !== null &&
      (typeof plan.previous !== "string" || !/^before-restore-[0-9TZ.-]+$/.test(plan.previous)))) {
    throw new StartupError("An earlier restore was interrupted. Run it again with the same backup directory.");
  }
  const previous = plan.previous && join(dataDir, plan.previous);
  for (const name of files) {
    if (previous && plan.old.includes(name) && !existsSync(join(previous, name))) {
      renameSync(join(dataDir, name), join(previous, name));
    }
  }
  for (const name of config.s3 ? ["sync.db"] : ["sync.db", "blobs"]) {
    const staged = join(pending, name);
    if (existsSync(staged)) renameSync(staged, join(dataDir, name));
    else if (!existsSync(join(dataDir, name))) throw new StartupError("The interrupted restore is missing a staged file.");
  }
  const finished = join(previous || dataDir, ".installed-" + Date.now());
  renameSync(pending, finished);
  rmSync(finished, { recursive: true, force: true });
  if (previous) {
    process.stderr.write(
      `Restored. The safety copy is in ${previous}\n` +
      "To go back, run backup <out-dir> with DATA_DIR set to that safety copy. Then restore <out-dir> with the original DATA_DIR.\n",
    );
  } else {
    process.stderr.write("Restored into an empty data directory. There was no previous database, so no safety copy was needed.\n");
  }
  process.stderr.write("Devices reload the restored snapshot on their next sync. Changes after the backup are absent.\n");
  if (config.s3) process.stderr.write("This restore assumes the original bucket still holds every object. No objects were restored.\n");
}
