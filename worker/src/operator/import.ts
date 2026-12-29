import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { FsBlobs } from "../adapters/fs-blobs.js";
import { NodeSqlite } from "../adapters/node-sqlite.js";
import { S3Blobs } from "../adapters/s3-blobs.js";
import { type ServerConfig, StartupError } from "../config.js";
import { acquireLock, acquireOperatorLock } from "../lock.js";
import { attachmentKeys, copyObjects, counts } from "./archive.js";
import { loadExport } from "./d1-export.js";

function options(args: string[]) {
  try {
    const { values } = parseArgs({ args, options: {
      d1: { type: "string" }, r2: { type: "string" }, "allow-missing-blobs": { type: "boolean" },
    } });
    if (!values.d1 || values.r2 === "") throw new Error();
    return { file: values.d1, directory: values.r2, allowMissing: values["allow-missing-blobs"] };
  } catch {
    throw new StartupError("Use import --d1 <export.sql> [--r2 <directory>] [--allow-missing-blobs].");
  }
}

async function attachments(db: DatabaseSync, config: ServerConfig, stage: string, source: ReturnType<typeof options>) {
  const s3 = config.s3 && new S3Blobs(config.s3);
  const directory = source.directory;
  if (directory && !lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    throw new StartupError("Set --r2 to the downloaded bucket directory.");
  }
  const copied = directory ? await copyObjects(directory, s3 ?? new FsBlobs(stage)) : 0;
  let referenced = 0;
  let missing = 0;
  for (const key of attachmentKeys(db, true)) {
    referenced++;
    // One bounded HEAD at a time, only for a bucket being reused in place.
    if (directory ? lstatSync(join(directory, key), { throwIfNoEntry: false })?.isFile() : await s3?.exists(key)) continue;
    missing++;
    if (missing <= 10) process.stderr.write("Missing attachment " + key + "\n");
  }
  if (missing && !source.allowMissing) {
    throw new StartupError("Missing " + missing + " attachment(s). Supply --r2 or the existing S3 bucket, or explicitly accept the loss with --allow-missing-blobs.");
  }
  return { copied, referenced, missing, checkedByHead: s3 && !directory ? referenced : 0 };
}

async function stageImport(config: ServerConfig, source: ReturnType<typeof options>, stage: string) {
  const db = new NodeSqlite(join(stage, "sync.db"));
  try {
    await loadExport(db.raw, source.file, join(import.meta.dirname, "migrations"));
    const files = await attachments(db.raw, config, stage, source);
    const repos = db.raw.prepare("SELECT repo_id, epoch, last_seq, last_fencing_token FROM repos ORDER BY repo_id").all();
    const totals = db.raw.prepare(`SELECT (SELECT count(*) FROM devices) devices, (SELECT count(*) FROM members) members,
      (SELECT count(*) FROM backups) backups, (SELECT count(*) FROM leases) leases`).get();
    return { ...counts(db.raw, files.copied), ...totals, ...files, repos };
  } finally {
    db.close();
  }
}

export async function importDeployment(config: ServerConfig, args: string[]) {
  const source = options(args);
  const data = config.dataDir;
  const stage = join(data, ".importing");
  const release = acquireLock(data);
  try {
    const unlock = acquireOperatorLock(data, true);
    try {
      if (readdirSync(data).some(name =>
        !(name === "lost+found" && lstatSync(join(data, name)).isDirectory()) &&
        !/^(server|operator)\.lock(-journal)?$/.test(name))) {
        throw new StartupError("Import requires a new, empty DATA_DIR. Keep the existing data and choose another directory.");
      }
      chmodSync(data, 0o700);
      mkdirSync(stage, { mode: 0o700 });
      try {
        const details = await stageImport(config, source, stage);
        // The database rename commits the import, even on a mounted volume.
        // Until then the staging marker prevents startup after a crash.
        if (existsSync(join(stage, "blobs"))) renameSync(join(stage, "blobs"), join(data, "blobs"));
        renameSync(join(stage, "sync.db"), join(data, "sync.db"));
        process.stdout.write(JSON.stringify(details) + "\n");
      } catch (error) {
        if (error instanceof StartupError) throw error;
        throw new StartupError("Import failed. Check the export, attachment storage and available disk space.");
      } finally {
        // A failed second rename must leave the same guard as a killed process.
        if (!existsSync(join(data, "blobs")) || existsSync(join(data, "sync.db"))) {
          rmSync(stage, { recursive: true, force: true });
        }
      }
    } finally {
      unlock();
    }
  } finally {
    release();
  }
}
