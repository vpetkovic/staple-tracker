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
 * sync; the rest come on the next one. A file the service does not hold is marked `local`, which
 * is what it then is: its bytes stayed wherever they were attached.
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

export interface BlobUploads {
  /** The batch as it goes out: attachment creates without bytes. */
  readonly ops: OperationEnvelope[];
  /** Attachments whose bytes are now in the store, to mark `inline` once the push lands. */
  readonly uploaded: string[];
}

/**
 * Upload the file of every attachment create in `ops`, and return the batch without bytes.
 *
 * A create whose bytes this device no longer holds, or holds only in a copy that does not match
 * its hash, goes out as it was journaled: nothing can be uploaded for it, and the service stores
 * what it is sent.
 */
export async function uploadAttachmentBytes(
  db: DatabaseSync,
  ops: readonly OperationEnvelope[],
  maxBytes: number,
  upload: (sha256: string, bytes: Uint8Array) => Promise<void>,
): Promise<BlobUploads> {
  const out: OperationEnvelope[] = [];
  const uploaded: string[] = [];
  const sent = new Set<string>();
  for (const op of ops) {
    const file = op.entity === "attachment" && op.verb === "create" ? fileOf(db, op.payload) : null;
    if (file === null || file.bytes.byteLength > maxBytes) {
      out.push(op);
      continue;
    }
    if (!sent.has(file.sha256)) await upload(file.sha256, file.bytes);
    sent.add(file.sha256);
    const { bytes: _sent, ...metadata } = op.payload;
    out.push({ ...op, payload: { ...metadata, byteSync: "inline" } });
    uploaded.push(op.entityId);
  }
  return { ops: out, uploaded };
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
  /** Files the service does not hold, now marked `local`. */
  readonly unavailable: number;
  /** Files still without bytes, for a later sync. */
  readonly remaining: number;
}

/**
 * Fetch the bytes of `inline` files this device lacks, newest first, bounded by
 * {@link BLOB_FETCH_FILES} and {@link BLOB_FETCH_BYTES}.
 *
 * Best effort: the sync this runs in has already succeeded. A download that fails for any reason
 * but `not_found` stops the fetching, leaving the rest for the next sync, and bytes that do not
 * match their hash are not stored.
 */
export async function fetchMissingAttachmentBytes(
  db: DatabaseSync,
  download: (sha256: string) => Promise<Uint8Array>,
): Promise<BlobFetch> {
  const lacking = `FROM attachments a
    WHERE a.byte_sync = 'inline' AND NOT EXISTS (SELECT 1 FROM attachment_bytes b WHERE b.sha256 = a.sha256)`;
  const total = (db.prepare(`SELECT COUNT(DISTINCT a.sha256) AS n ${lacking}`).get() as { n: number }).n;
  const missing = db
    .prepare(`SELECT a.sha256, MAX(a.size) AS size ${lacking} GROUP BY a.sha256 ORDER BY MAX(a.created_at) DESC, a.sha256 LIMIT ?`)
    .all(BLOB_FETCH_FILES) as Array<{ sha256: string; size: number }>;
  const markLocal = db.prepare("UPDATE attachments SET byte_sync = 'local' WHERE sha256 = ? AND byte_sync = 'inline'");
  let fetched = 0;
  let unavailable = 0;
  let spent = 0;
  for (const file of missing) {
    if (fetched + unavailable > 0 && spent + file.size > BLOB_FETCH_BYTES) break;
    let bytes: Uint8Array;
    try {
      bytes = await download(file.sha256);
    } catch (error) {
      if (cloudCodeOf(error) !== "not_found") break;
      markLocal.run(file.sha256);
      unavailable += 1;
      continue;
    }
    spent += bytes.byteLength;
    if (bytes.byteLength !== file.size || sha256Hex(bytes) !== file.sha256) continue;
    insertAttachmentBytes(db, file.sha256, bytes);
    fetched += 1;
  }
  return { fetched, unavailable, remaining: total - fetched - unavailable };
}
