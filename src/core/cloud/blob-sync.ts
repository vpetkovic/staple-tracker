/**
 * Attachment bytes through the service's blob store (`worker/src/blobs.ts`).
 *
 * An attachment create journals its metadata and, when the file is small, its bytes: the journal
 * cannot know which service a sync will meet. So the choice is made here, at push. Against a
 * service that advertises `blobs`, every attachment create is preceded by an upload of its file,
 * from the payload or from this device's own copy, and goes out without bytes and marked
 * `inline`: the bytes travel. That covers every file up to `ATTACH_MAX_BYTES`, so a file too large
 * to inline is no longer kept on the device that attached it. Against an older service the create
 * goes out as it was journaled.
 *
 * A create that arrives without bytes is applied as metadata (`apply-attachments.ts`), and after
 * the pull this device fetches the bytes of every `inline` file it lacks, a bounded amount per
 * sync; the rest come on the next one. A file the service has not held, or served wrong, on
 * {@link BLOB_MISS_LIMIT} syncs is marked `local`, which is what it then is: its bytes stayed
 * wherever they were attached. Files with fewer misses go first, so they cannot starve the rest.
 *
 * ## Budgeted runs
 *
 * Automatic sync runs inside a wall-clock budget of a few seconds (`auto.ts`), which a large file
 * cannot cross. In such a run a file over {@link BUDGETED_BLOB_BYTES} is neither uploaded nor
 * downloaded: the push ends before the first create whose file is too large, so everything queued
 * ahead of it still goes and it stays pending, and the download leaves large files for later. A
 * sync without a budget (`staple cloud sync`, Sync now) moves everything, and a long-running
 * surface's session trigger runs one by itself when its budgeted run had to leave an upload
 * behind (`auto-sync.ts`), so a large file never waits on a person alone while such a surface is up.
 *
 * The network is passed in. Nothing here calls out on its own (`client.ts`, "the only outbound
 * call site").
 */
import type { DatabaseSync } from "node:sqlite";
import { insertAttachmentBytes, readAttachmentBytes, sha256Hex } from "../attachments.js";
import type { OperationEnvelope } from "../journal.js";
import { cloudCodeOf } from "./errors.js";

/** Files fetched per sync, at most. The device limit is 120 requests a minute. */
export const BLOB_FETCH_FILES = 20;
/** Bytes fetched per sync, at most, though one file larger than this is still fetched. */
export const BLOB_FETCH_BYTES = 64 * 1024 * 1024;
/** The largest file a budgeted run moves either way, and the most it downloads in all. */
export const BUDGETED_BLOB_BYTES = 1024 * 1024;
/** Syncs on which the service did not serve a file's bytes before the file is taken for `local`. */
export const BLOB_MISS_LIMIT = 3;
/** Maximum concurrent blob uploads or downloads in one sync. */
export const BLOB_CONCURRENCY = 8;

export interface BlobUploads {
  /** The batch as it goes out: attachment creates without bytes, up to any deferred one. */
  readonly ops: OperationEnvelope[];
  /** Attachments whose bytes are now in the store, to mark `inline` once the push lands. */
  readonly uploaded: string[];
  /** True when the batch ends early, before a create whose file a budgeted run cannot move. */
  readonly deferred: boolean;
}

/**
 * Upload the file of every attachment create in `ops`, and return the batch without bytes.
 *
 * A create whose bytes this device no longer holds, or holds only in a copy that does not match
 * its hash, goes out as it was journaled: nothing can be uploaded for it, and the service stores
 * what it is sent. In a budgeted run the batch ends before the first file over
 * {@link BUDGETED_BLOB_BYTES} (see the module comment).
 */
export async function uploadAttachmentBytes(
  db: DatabaseSync,
  ops: readonly OperationEnvelope[],
  limits: { maxBytes: number; budgeted: boolean; concurrency?: number },
  upload: (sha256: string, bytes: Uint8Array) => Promise<void>,
): Promise<BlobUploads> {
  const out: OperationEnvelope[] = [];
  const uploaded: string[] = [];
  const queued = new Set<string>();
  const toUpload: Array<{ readonly sha256: string; readonly bytes: Uint8Array }> = [];
  let deferred = false;
  for (const op of ops) {
    const file = op.entity === "attachment" && op.verb === "create" ? fileOf(db, op.payload) : null;
    if (file === null || file.bytes.byteLength > limits.maxBytes) {
      out.push(op);
      continue;
    }
    if (limits.budgeted && file.bytes.byteLength > BUDGETED_BLOB_BYTES) {
      deferred = true;
      break;
    }
    if (!queued.has(file.sha256)) {
      queued.add(file.sha256);
      toUpload.push(file);
    }
    const { bytes: _sent, ...metadata } = op.payload;
    out.push({ ...op, payload: { ...metadata, byteSync: "inline" } });
    uploaded.push(op.entityId);
  }
  if (toUpload.length > 0) {
    const concurrency = Math.max(1, Math.floor(limits.concurrency ?? BLOB_CONCURRENCY));
    let next = 0;
    let failed = false;
    let firstError: unknown;
    const workerCount = Math.min(concurrency, toUpload.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (!failed) {
          const index = next++;
          if (index >= toUpload.length) return;
          const item = toUpload[index]!;
          try {
            await upload(item.sha256, item.bytes);
          } catch (error) {
            if (!failed) {
              failed = true;
              firstError = error;
            }
            return;
          }
        }
      }),
    );
    if (failed) throw firstError;
  }
  return { ops: out, uploaded, deferred };
}

/**
 * The batch for a service without a blob store: a create that carries no bytes says `local`,
 * because nothing will bring them. The seed sends a file too large to inline that way.
 */
export function withoutBlobStore(ops: readonly OperationEnvelope[]): OperationEnvelope[] {
  return ops.map((op) =>
    op.entity === "attachment" && op.verb === "create" && typeof op.payload.bytes !== "string" && op.payload.byteSync === "inline"
      ? { ...op, payload: { ...op.payload, byteSync: "local" } }
      : op,
  );
}

function fileOf(db: DatabaseSync, payload: Record<string, unknown>): { sha256: string; bytes: Uint8Array } | null {
  const { sha256, size } = payload;
  if (typeof sha256 !== "string" || typeof size !== "number") return null;
  const bytes = typeof payload.bytes === "string" ? Buffer.from(payload.bytes, "base64") : readAttachmentBytes(db, sha256);
  if (bytes === null || bytes.byteLength !== size || sha256Hex(bytes) !== sha256) return null;
  return { sha256, bytes };
}

/** This device's rows for attachments whose bytes are now in the store. */
export function markUploaded(db: DatabaseSync, ids: readonly string[]): void {
  const mark = db.prepare("UPDATE attachments SET byte_sync = 'inline' WHERE id = ?");
  for (const id of ids) mark.run(id);
}

export interface BlobFetch {
  /** Files whose bytes arrived. */
  readonly fetched: number;
  /** Files the service did not serve this time, to be asked for again. */
  readonly missed: number;
  /** Files given up on after {@link BLOB_MISS_LIMIT} misses, now marked `local`. */
  readonly unavailable: number;
  /** Files still without bytes, for a later sync. */
  readonly remaining: number;
}

/** What a sync moved through the blob store, both ways (`SyncReport.files`). */
export interface BlobReport extends BlobFetch {
  /** Files uploaded before their creates were pushed. */
  readonly uploaded: number;
  /** True when a budgeted run left a create unsent because its file is too large for the budget. */
  readonly deferred: boolean;
}

/** A file's misses so far, kept beside the rest of this database's sync state. */
const missKey = (sha256: string): string => `blob_miss:${sha256}`;

/**
 * Fetch the bytes of `inline` files this device lacks, those missed least first and then newest
 * first, bounded by {@link BLOB_FETCH_FILES} and {@link BLOB_FETCH_BYTES}, or in a budgeted run
 * by {@link BUDGETED_BLOB_BYTES}.
 *
 * Best effort: the sync this runs in has already succeeded. A download refused with anything but
 * `not_found` stops the fetching, leaving the rest for the next sync, and counts against no file.
 * A `not_found`, or bytes that do not match their hash, is a miss.
 */
export async function fetchMissingAttachmentBytes(
  db: DatabaseSync,
  download: (sha256: string) => Promise<Uint8Array>,
  options: { budgeted: boolean; concurrency?: number },
): Promise<BlobFetch> {
  const sizeCap = options.budgeted ? BUDGETED_BLOB_BYTES : Number.MAX_SAFE_INTEGER;
  const byteCap = options.budgeted ? BUDGETED_BLOB_BYTES : BLOB_FETCH_BYTES;
  const lacking = `FROM attachments a
    WHERE a.byte_sync = 'inline' AND NOT EXISTS (SELECT 1 FROM attachment_bytes b WHERE b.sha256 = a.sha256)`;
  const total = (db.prepare(`SELECT COUNT(DISTINCT a.sha256) AS n ${lacking}`).get() as { n: number }).n;
  const missing = db
    .prepare(
      `SELECT a.sha256, MAX(a.size) AS size,
              COALESCE((SELECT CAST(m.value AS INTEGER) FROM meta m WHERE m.key = 'blob_miss:' || a.sha256), 0) AS misses
         ${lacking} AND a.size <= ?
        GROUP BY a.sha256
        ORDER BY misses, MAX(a.created_at) DESC, a.sha256
        LIMIT ?`,
    )
    .all(sizeCap, BLOB_FETCH_FILES) as Array<{ sha256: string; size: number; misses: number }>;
  const markLocal = db.prepare("UPDATE attachments SET byte_sync = 'local' WHERE sha256 = ? AND byte_sync = 'inline'");
  const writeMisses = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  const forget = db.prepare("DELETE FROM meta WHERE key = ?");
  let fetched = 0;
  let missed = 0;
  let unavailable = 0;
  let attempted = 0;
  let reservedBytes = 0;
  let stopped = false;
  let next = 0;
  const miss = (file: { sha256: string; misses: number }): void => {
    if (file.misses + 1 < BLOB_MISS_LIMIT) {
      writeMisses.run(missKey(file.sha256), String(file.misses + 1));
      missed += 1;
      return;
    }
    markLocal.run(file.sha256);
    forget.run(missKey(file.sha256));
    unavailable += 1;
  };
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? BLOB_CONCURRENCY));
  const workerCount = Math.min(concurrency, missing.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!stopped) {
        const index = next;
        if (index >= missing.length) return;
        const file = missing[index]!;
        if (attempted > 0 && reservedBytes + file.size > byteCap) {
          stopped = true;
          return;
        }
        next = index + 1;
        attempted += 1;
        reservedBytes += file.size;

        let bytes: Uint8Array;
        try {
          bytes = await download(file.sha256);
        } catch (error) {
          reservedBytes -= file.size;
          if (cloudCodeOf(error) !== "not_found") {
            stopped = true;
            return;
          }
          miss(file);
          continue;
        }
        reservedBytes += bytes.byteLength - file.size;
        if (bytes.byteLength !== file.size || sha256Hex(bytes) !== file.sha256) {
          miss(file);
          continue;
        }
        insertAttachmentBytes(db, file.sha256, bytes);
        forget.run(missKey(file.sha256));
        fetched += 1;
      }
    }),
  );
  return { fetched, missed, unavailable, remaining: total - fetched - unavailable };
}
