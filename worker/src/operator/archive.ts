import { chmodSync, createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync,
  realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { version } from "../../../package.json";
import { FsBlobs } from "../adapters/fs-blobs.js";
import { blobKey } from "../blob-key.js";
import { type ServerConfig, StartupError } from "../config.js";
import { BlobHashMismatchError, type BlobStore } from "../ports.js";

export function storage(config: ServerConfig) {
  if (config.blobStore === "fs") return { kind: "fs" } as const;
  return { kind: "s3", endpoint: config.s3Endpoint, bucket: config.s3Bucket, prefix: "" } as const;
}

export function history(db: DatabaseSync) {
  return db.prepare("SELECT name FROM d1_migrations ORDER BY id").all().map(row => row.name);
}

export function counts(db: DatabaseSync, blobs: number | null) {
  return {
    repositories: db.prepare("SELECT count(*) AS n FROM repos").get()!.n,
    operations: db.prepare("SELECT count(*) AS n FROM ops").get()!.n,
    blobs,
  };
}

const incomplete = "The backup is incomplete. An attachment is missing. Check the blob store and retry outside a purge.";

export async function copyObjects(root: string, store: BlobStore): Promise<number> {
  let count = 0;
  async function visit(path: string, key: string): Promise<void> {
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const name of readdirSync(path)) {
        if (!key && name === ".tmp") continue;
        await visit(join(path, name), key ? key + "/" + name : name);
      }
      return;
    }
    const sha256 = /^repos\/[^/]+\/blobs\/([a-f0-9]{64})$/.exec(key)?.[1];
    if (!stat.isFile() || !sha256) throw new StartupError("Expected regular blob files named by SHA-256.");
    const body = Readable.toWeb(createReadStream(path), { strategy: { highWaterMark: 1 } });
    try {
      await store.put(key, body as ReadableStream<Uint8Array>, { sha256, size: stat.size });
    } catch (err) {
      if (err instanceof BlobHashMismatchError) throw new StartupError("A blob does not match its SHA-256 filename " + sha256 + ".");
      throw err;
    }
    count++;
  }
  try {
    if (existsSync(root)) await visit(root, "");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new StartupError(incomplete);
    throw err;
  }
  return count;
}

export function* attachmentKeys(db: DatabaseSync, importing = false) {
  // A purge can finish before the directory walk even begins. Check the
  // snapshot, including history and inline backups. Local-only files and
  // legacy payloads still carrying their bytes need no external object.
  const references = db.prepare(`WITH attachments(repo_id, metadata) AS (
    SELECT repo_id, payload FROM ops WHERE entity = 'attachment'
    UNION ALL SELECT repo_id, state FROM fold_versions WHERE entity = 'attachment'
    UNION ALL SELECT b.repo_id, json_extract(e.value, '$.state')
      FROM backups b, json_each(b.state, '$.entities') e
      WHERE b.content = 'inline' AND json_extract(e.value, '$.entity') = 'attachment'
  )
  SELECT DISTINCT repo_id, json_extract(metadata, '$.sha256') AS sha,
      json_extract(metadata, '$.bytes') IS NOT NULL AS inline_bytes
    FROM attachments WHERE json_extract(metadata, '$.bytes') IS NOT NULL
      OR (json_extract(metadata, '$.byteSync') IS NOT 'local' AND json_extract(metadata, '$.sha256') IS NOT NULL)`);
  for (const row of references.iterate()) {
    if (row.inline_bytes) {
      if (importing) throw new StartupError("Run migrate:blobs on the original deployment, then export it again.");
      continue;
    }
    const sha = String(row.sha);
    const id = String(row.repo_id);
    if (!/^[a-f0-9]{64}$/.test(sha) || !/^[\w-]+$/.test(id)) throw new StartupError(incomplete);
    yield blobKey(id, sha);
  }
}

// Includes files uploaded just before a push. FsBlobs verifies size and SHA-256
// before publishing each temp file. Construct it ONLY on the new private copy.
export async function copyBlobs(db: DatabaseSync, source: string, target: string): Promise<number> {
  const root = join(source, "blobs");
  const store = new FsBlobs(target);
  const count = await copyObjects(root, store);
  rmSync(join(target, "blobs/.tmp"), { recursive: true });
  for (const key of attachmentKeys(db)) {
    if (!existsSync(join(target, "blobs", key))) throw new StartupError(incomplete);
  }
  return count;
}

export async function save(config: ServerConfig, db: DatabaseSync, destination: string): Promise<void> {
  const out = resolve(destination);
  const stat = lstatSync(out, { throwIfNoEntry: false });
  if (stat && (!stat.isDirectory() || readdirSync(out).length)) {
    throw new StartupError("Choose a new or empty directory for the backup.");
  }
  const data = realpathSync(config.dataDir);
  let ancestor = dirname(out);
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  const target = join(realpathSync(ancestor), relative(ancestor, out));
  const first = relative(data, target).split(sep)[0];
  if (first === ".restoring" || first === ".importing" || first?.startsWith("sync.db-")) {
    throw new StartupError("This name is reserved by the server. Choose another backup directory.");
  }
  if (first === "blobs") {
    throw new StartupError("Choose a backup directory outside the blob store.");
  }
  mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(out + ".tmp-");
  try {
    const file = join(stage, "sync.db");
    const created = new Date().toISOString();
    db.prepare("VACUUM INTO ?").run(file);
    chmodSync(file, 0o600);
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const snapshot = new DatabaseSync(file, { readOnly: true });
    try {
      const store = storage(config);
      const copied = store.kind === "fs" ? await copyBlobs(snapshot, config.dataDir, stage) : null;
      const manifest = {
        format: 1, created, serverVersion: version,
        ...(config.workerCommit && /^[a-f0-9]{40}$/i.test(config.workerCommit) ? { commit: config.workerCommit } : {}),
        migrations: history(snapshot), counts: counts(snapshot, copied), store,
      };
      writeFileSync(join(stage, "backup.json"), JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
    } finally {
      snapshot.close();
    }
    renameSync(stage, out);
    process.stderr.write("Backup complete. Keep the directory private.\n");
    if (config.s3) process.stderr.write("S3 objects were not copied. Back up the bucket separately.\n");
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
