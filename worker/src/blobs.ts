/**
 * Attachment bytes, kept in R2 so the D1 database holds an attachment's metadata only.
 *
 * Why: an attachment create used to carry its file, base64, inside the operation. The log
 * (`ops`) keeps every operation for ever and the fold checkpoint (`fold_versions`) keeps a full
 * copy of every create, so each screenshot was stored twice in the one place the free plan caps
 * at 500 MB, and the database filled. A file is immutable and named by its SHA-256, which is
 * exactly an object store's shape.
 *
 *   PUT /v1/repos/{repoId}/blobs/{sha256}   raw bytes; R2 checks them against the hash
 *   GET /v1/repos/{repoId}/blobs/{sha256}   the bytes, or `not_found`
 *
 * One object per file per repository, at `repos/<repoId>/blobs/<sha256>`. Never shared across
 * repositories: a credential reads only its own repository's prefix, so holding a hash is not
 * a way into another repository's files.
 *
 * An object is never deleted when an attachment is: another attachment may name the same hash,
 * and a backup restored later names it again. A purge deletes the repository's whole prefix.
 */

import { Buffer } from "node:buffer";
import type { Session } from "./auth.js";
import type { Env } from "./env.js";
import { SyncError, json } from "./errors.js";
import type { Envelope } from "./envelope.js";
import { BLOB_MAX_BYTES } from "./limits.js";

const SHA256 = /^[0-9a-f]{64}$/;

export function blobKey(repoId: string, sha256: string): string {
  return `${blobPrefix(repoId)}${sha256}`;
}

function blobPrefix(repoId: string): string {
  return `repos/${repoId}/blobs/`;
}

export function assertSha256(value: string): string {
  if (!SHA256.test(value)) {
    throw new SyncError("validation", "a blob is named by its SHA-256, as 64 lowercase hex characters");
  }
  return value;
}

function bucketOf(env: Env): R2Bucket {
  if (!env.BLOBS) throw new SyncError("not_found", "this service has no blob store");
  return env.BLOBS;
}

/**
 * The blob upload's size check, from `Content-Length` before anything is read, as every other
 * body's is (`assertBodySize`), but against the file ceiling rather than a batch's.
 */
export function assertBlobSize(request: Request): void {
  const header = request.headers.get("Content-Length");
  if (header === null) {
    throw new SyncError("validation", "Content-Length is required", { maxBytes: BLOB_MAX_BYTES });
  }
  const length = Number(header);
  if (!Number.isInteger(length) || length < 0) {
    throw new SyncError("validation", "Content-Length is not a length", { maxBytes: BLOB_MAX_BYTES });
  }
  if (length > BLOB_MAX_BYTES) {
    throw new SyncError("payload_too_large", "a file is larger than the blob store takes", {
      maxBytes: BLOB_MAX_BYTES,
      bytes: length,
    });
  }
}

/**
 * Store bytes under their hash. The body is streamed to R2 with the hash as R2's own integrity
 * check, so the Worker never hashes 32 MiB inside a 10 ms CPU budget, and bytes that are not
 * what the name says are refused by R2 and stored nowhere. The same bytes again overwrite an
 * identical object, so a retried upload is harmless.
 */
export async function putBlob(request: Request, env: Env, session: Session, sha256: string): Promise<Response> {
  const bucket = bucketOf(env);
  const size = Number(request.headers.get("Content-Length"));
  await putChecked(bucket, blobKey(session.repoId, sha256), request.body ?? new Uint8Array(0), sha256, () =>
    new SyncError("validation", "the bytes do not match the SHA-256 they were named by; nothing was stored"),
  );
  return json({ sha256, size });
}

export async function getBlob(env: Env, session: Session, sha256: string): Promise<Response> {
  const object = await bucketOf(env).get(blobKey(session.repoId, sha256));
  if (object === null) throw new SyncError("not_found", "this repository holds no file with that SHA-256");
  return new Response(object.body, {
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(object.size),
      "strict-transport-security": "max-age=31536000",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}

/**
 * A put whose bytes R2 checks against the hash. R2 refuses a mismatch with an error that says
 * so; that, and only that, is the caller's fault. Anything else is the store's and stays an
 * unexpected throw for the router to answer as `unavailable`.
 */
async function putChecked(
  bucket: R2Bucket,
  key: string,
  body: ReadableStream | Uint8Array,
  sha256: string,
  refusal: () => SyncError,
): Promise<void> {
  try {
    await bucket.put(key, body, { sha256, httpMetadata: { contentType: "application/octet-stream" } });
  } catch (err) {
    if (err instanceof Error && /sha-?256|checksum|digest/i.test(err.message)) throw refusal();
    throw err;
  }
}

/**
 * An older client's attachment create still carries its file as `payload.bytes`. Before the
 * batch is stored, each such file is written to R2 and the create is kept without it, so the
 * log, and the fold that is built from the log, never hold attachment bytes again.
 *
 * The bytes are checked against the size the create claims here and against its hash by R2,
 * and a create whose bytes do not match is refused before anything is written, as the client
 * applier would refuse it on every device that received it. Without a bucket the batch is
 * stored as it came, which is what every Worker before this one did.
 */
export async function offloadAttachmentBytes(env: Env, repoId: string, ops: Envelope[]): Promise<Envelope[]> {
  const bucket = env.BLOBS;
  if (!bucket) return ops;
  const out: Envelope[] = [];
  for (const [index, op] of ops.entries()) {
    const payload = op.payload as Record<string, unknown>;
    if (op.entity !== "attachment" || op.verb !== "create" || typeof payload.bytes !== "string") {
      out.push(op);
      continue;
    }
    const { bytes: encoded, ...metadata } = payload;
    const sha256 = typeof metadata.sha256 === "string" ? metadata.sha256 : "";
    const bytes = Buffer.from(encoded as string, "base64");
    const mismatch = () =>
      new SyncError("validation", `ops[${index}] carries bytes that do not match its size or SHA-256. Nothing was written.`, { index });
    if (!SHA256.test(sha256) || bytes.byteLength !== metadata.size) throw mismatch();
    await putChecked(bucket, blobKey(repoId, sha256), bytes, sha256, mismatch);
    out.push({ ...op, payload: metadata });
  }
  return out;
}

/** Objects listed and deleted per round; R2 lists at most 1,000 keys and deletes as many. */
const PURGE_BATCH = 1000;
/** Rounds one purge request takes: two subrequests each, well inside the free plan's fifty. */
const PURGE_ROUNDS = 5;

/**
 * Delete a repository's files, a bounded amount per request. True when none are left. A purge
 * calls this before it deletes any row, so a repository with more files than one request can
 * delete stays reachable and the same purge, run again, carries on.
 */
export async function deleteRepositoryBlobs(env: Env, repoId: string): Promise<boolean> {
  const bucket = env.BLOBS;
  if (!bucket) return true;
  for (let round = 0; round < PURGE_ROUNDS; round += 1) {
    const listed = await bucket.list({ prefix: blobPrefix(repoId), limit: PURGE_BATCH });
    if (listed.objects.length > 0) await bucket.delete(listed.objects.map((o) => o.key));
    if (!listed.truncated) return true;
  }
  return false;
}
