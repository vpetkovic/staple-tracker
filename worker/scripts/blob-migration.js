/**
 * Cloudflare-only. This migration reads D1 rows and writes R2 objects.
 *
 * Move the attachment bytes a sync database already holds into the blob store.
 *
 * A Worker that has its bucket never stores attachment bytes again (`src/blobs.ts`, README.md
 * "Attachment bytes live in R2"), but every create pushed before it still carries its file in
 * `ops`, in `fold_versions`, and inside any inline backup. This finds each one, checks the bytes against the
 * size and SHA-256 the create claims, writes them to R2 at the key the Worker serves them from,
 * and only then rewrites the row without them. A row whose bytes do not match is left exactly as
 * it is and counted.
 *
 * Dry run unless `apply` is set: it reads, verifies and counts, and writes nothing. Idempotent and
 * resumable: a rewritten row no longer matches the search, so a second run finds only what the
 * first did not finish, and an object written twice is the same object.
 *
 * Shared by the operator CLI (`migrate-blobs.mjs`) and the Worker tests, so it imports nothing
 * the Workers runtime and Node do not both have. Plain JavaScript, typed in JSDoc, so the CLI
 * runs on any Node without a build step.
 */
import { Buffer } from "node:buffer";
import { blobKey } from "../src/blob-key.js";

/**
 * @typedef {object} MigrationOptions
 * @property {boolean} apply Write to R2 and rewrite rows. Without it, nothing is written.
 * @property {string} [repoId] Only this repository. Every repository when absent.
 * @property {number} [pageSize] Rows read per query. Each can be a few hundred KB.
 * @property {(table: string, key: string, reason: string) => void} [onSkip] Told about each row it skips, never with its bytes.
 */

/**
 * @typedef {object} TableReport
 * @property {number} rows Rows found carrying attachment bytes.
 * @property {number} files Files the rows carried, each written to R2 unless a dry run.
 * @property {number} skipped Rows left alone because their bytes did not match what the create claims.
 * @property {number} bytesFreed UTF-8 bytes the rewritten rows no longer hold.
 */

/**
 * @typedef {object} MigrationReport
 * @property {boolean} apply
 * @property {TableReport} ops
 * @property {TableReport} foldVersions
 * @property {TableReport} backups
 * @property {number} bytesFreed
 */

/**
 * @param {{ DB: D1Database, BLOBS: R2Bucket }} env
 * @param {MigrationOptions} options
 * @returns {Promise<MigrationReport>}
 */
export async function migrateAttachmentBytes(env, options) {
  const page = options.pageSize ?? 10;
  // One put per file per run: the same file is usually in all three tables.
  const written = new Set();
  const ops = await migrateTable(env, options, written, {
    table: "ops",
    page,
    select: `SELECT repo_id, seq, payload AS json FROM ops
              WHERE entity = 'attachment' AND verb = 'create'
                AND json_extract(payload, '$.bytes') IS NOT NULL
                AND (repo_id, seq) > (?1, ?2)
                AND (?3 IS NULL OR repo_id = ?3)
              ORDER BY repo_id, seq LIMIT ?4`,
    start: ["", -1],
    keyOf: (row) => [row.repo_id, row.seq],
    strip: stripEntity,
    update: `UPDATE ops SET payload = ?3 WHERE repo_id = ?1 AND seq = ?2`,
  });
  const foldVersions = await migrateTable(env, options, written, {
    table: "fold_versions",
    page,
    select: `SELECT repo_id, epoch, ord, seq, state AS json FROM fold_versions
              WHERE entity = 'attachment'
                AND json_extract(state, '$.bytes') IS NOT NULL
                AND (repo_id, epoch, ord, seq) > (?1, ?2, ?3, ?4)
                AND (?5 IS NULL OR repo_id = ?5)
              ORDER BY repo_id, epoch, ord, seq LIMIT ?6`,
    start: ["", -1, "", -1],
    keyOf: (row) => [row.repo_id, row.epoch, row.ord, row.seq],
    strip: stripEntity,
    update: `UPDATE fold_versions SET state = ?5 WHERE repo_id = ?1 AND epoch = ?2 AND ord = ?3 AND seq = ?4`,
  });
  const backups = await migrateTable(env, options, written, {
    table: "backups",
    page: 1,
    select: `SELECT repo_id, backup_id, state AS json FROM backups b
              WHERE content = 'inline'
                AND EXISTS (SELECT 1 FROM json_each(b.state, '$.entities') e
                             WHERE json_extract(e.value, '$.entity') = 'attachment'
                               AND json_extract(e.value, '$.state.bytes') IS NOT NULL)
                AND (repo_id, backup_id) > (?1, ?2)
                AND (?3 IS NULL OR repo_id = ?3)
              ORDER BY repo_id, backup_id LIMIT ?4`,
    start: ["", ""],
    keyOf: (row) => [row.repo_id, row.backup_id],
    strip: stripBackup,
    update: `UPDATE backups SET state = ?3 WHERE repo_id = ?1 AND backup_id = ?2`,
  });
  return {
    apply: options.apply,
    ops,
    foldVersions,
    backups,
    bytesFreed: ops.bytesFreed + foldVersions.bytesFreed + backups.bytesFreed,
  };
}

/**
 * A file a row carries: the bytes, and the size and hash its create claims.
 * @typedef {{ encoded: string, size: unknown, sha256: unknown }} Carried
 */

/**
 * One table to migrate. `select` is a keyset page: the key columns, then the repository filter,
 * then the limit. `strip` returns the row's JSON without bytes and the files it carried. `update`
 * binds the key columns, then the new JSON.
 * @typedef {object} Table
 * @property {string} table
 * @property {number} page
 * @property {string} select
 * @property {Array<string | number>} start
 * @property {(row: Record<string, string | number>) => Array<string | number>} keyOf
 * @property {(json: string) => { json: string, files: Carried[] }} strip
 * @property {string} update
 */

/**
 * @param {{ DB: D1Database, BLOBS: R2Bucket }} env
 * @param {MigrationOptions} options
 * @param {Set<string>} written R2 keys this run has put
 * @param {Table} t
 * @returns {Promise<TableReport>}
 */
async function migrateTable(env, options, written, t) {
  const report = { rows: 0, files: 0, skipped: 0, bytesFreed: 0 };
  let after = t.start;
  for (;;) {
    const rows = await env.DB.prepare(t.select)
      .bind(...after, options.repoId ?? null, t.page)
      .all();
    if (rows.results.length === 0) return report;
    const updates = [];
    for (const row of rows.results) {
      const key = t.keyOf(/** @type {Record<string, string | number>} */ (row));
      after = key;
      report.rows += 1;
      const stripped = t.strip(String(row.json));
      const files = [];
      for (const file of stripped.files) {
        const bytes = Buffer.from(file.encoded, "base64");
        const matches = typeof file.sha256 === "string" && bytes.byteLength === file.size && (await sha256Hex(bytes)) === file.sha256;
        if (!matches) break;
        files.push({ key: blobKey(String(row.repo_id), /** @type {string} */ (file.sha256)), sha256: file.sha256, bytes });
      }
      if (files.length < stripped.files.length) {
        report.skipped += 1;
        options.onSkip?.(t.table, key.join(" "), "bytes do not match the size or SHA-256 the create claims");
        continue;
      }
      if (options.apply) {
        for (const file of files) {
          if (written.has(file.key)) continue;
          await env.BLOBS.put(file.key, file.bytes, { sha256: /** @type {string} */ (file.sha256) });
          written.add(file.key);
        }
        updates.push(env.DB.prepare(t.update).bind(...key, stripped.json));
      }
      report.files += files.length;
      report.bytesFreed += Buffer.byteLength(String(row.json), "utf8") - Buffer.byteLength(stripped.json, "utf8");
    }
    // After every file of the page is in R2, never before: an interrupted run leaves its rows whole.
    if (updates.length > 0) await env.DB.batch(updates);
  }
}

/**
 * An attachment create's payload, or its folded state: the same object.
 * @param {string} json
 * @returns {{ json: string, files: Carried[] }}
 */
function stripEntity(json) {
  const { bytes, ...rest } = JSON.parse(json);
  if (typeof bytes !== "string") return { json, files: [] };
  return { json: JSON.stringify(rest), files: [{ encoded: bytes, size: rest.size, sha256: rest.sha256 }] };
}

/**
 * An inline backup: `{ entities: [{ entity, state, … }] }`, every other key kept as it is.
 * @param {string} json
 * @returns {{ json: string, files: Carried[] }}
 */
function stripBackup(json) {
  const backup = JSON.parse(json);
  /** @type {Carried[]} */
  const files = [];
  for (const entity of backup.entities ?? []) {
    if (entity.entity !== "attachment" || typeof entity.state?.bytes !== "string") continue;
    const { bytes, ...rest } = entity.state;
    files.push({ encoded: bytes, size: rest.size, sha256: rest.sha256 });
    entity.state = rest;
  }
  return { json: files.length === 0 ? json : JSON.stringify(backup), files };
}

/** @param {Uint8Array} bytes */
async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
