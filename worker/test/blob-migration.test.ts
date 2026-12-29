/**
 * Cloudflare-only. This migration reads D1 rows and writes R2 objects.
 *
 * The operator's migration (`scripts/blob-migration.js`), against this suite's D1 and R2.
 *
 * The database is put in the state production is in before the migration: attachment creates
 * whose operation and folded entity both carry the file, an inline backup holding it a third
 * time, and nothing in R2. That state is built by pushing through the real Worker and then
 * writing the bytes back into the rows the Worker would no longer write them to.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { migrateAttachmentBytes } from "../scripts/blob-migration.js";
import { blobKey } from "../src/blob-key.js";
import { OTHER_REPO, REPO, base64, call, envelope, expectError, hexDigest as hex, jsonOf, pushOps, seedRepo } from "./helpers.js";

const GOOD = new TextEncoder().encode("a screenshot, as bytes");
// The same size as GOOD, so only the hash tells them apart.
const BAD = GOOD.map((b, i) => (i === 0 ? b ^ 1 : b));

async function create(entityId: string, bytes: Uint8Array, clientSeq: number) {
  return envelope({
    protocol: 4,
    entity: "attachment",
    entityId,
    verb: "create",
    baseVersion: null,
    clientSeq,
    payload: {
      issueId: "00000000-0000-4000-8000-000000000001",
      filename: `${entityId}.txt`,
      mediaType: "text/plain",
      size: bytes.byteLength,
      sha256: await hex(bytes),
      author: null,
      caption: null,
      byteSync: "inline",
      createdAt: "2026-11-28T00:00:00.000Z",
    },
  });
}

/** Put `bytes` back into every row of this attachment, as a Worker before R2 stored it. */
async function asBeforeMigration(entityId: string, bytes: Uint8Array): Promise<void> {
  const encoded = base64(bytes);
  await env.DB.batch([
    env.DB.prepare(`UPDATE ops SET payload = json_set(payload, '$.bytes', ?2) WHERE entity_id = ?1`).bind(entityId, encoded),
    env.DB.prepare(`UPDATE fold_versions SET state = json_set(state, '$.bytes', ?2) WHERE entity_id = ?1`).bind(entityId, encoded),
  ]);
}

async function rowsWithBytes(): Promise<Record<string, number>> {
  const count = (sql: string) => env.DB.prepare(sql).first<{ n: number }>().then((r) => r!.n);
  return {
    ops: await count(`SELECT COUNT(*) AS n FROM ops WHERE json_extract(payload, '$.bytes') IS NOT NULL`),
    fold: await count(`SELECT COUNT(*) AS n FROM fold_versions WHERE json_extract(state, '$.bytes') IS NOT NULL`),
    backups: await count(`SELECT COUNT(*) AS n FROM backups WHERE state LIKE '%"bytes":%'`),
  };
}

async function blobKeys(): Promise<string[]> {
  return (await env.BLOBS.list()).objects.map((o) => o.key).sort();
}

let token: string;

beforeEach(async () => {
  token = await seedRepo();
  const pushed = await pushOps([await create("file-good", GOOD, 1), await create("file-bad", BAD, 2)], { token, protocol: 4 });
  expect(pushed.status).toBe(200);
  await asBeforeMigration("file-good", GOOD);
  // A row whose bytes are not the file its create names: left alone, never written to R2.
  await asBeforeMigration("file-bad", GOOD);
  await env.DB.prepare(
    `INSERT INTO backups (repo_id, backup_id, epoch, cutoff_seq, entity_count, op_count, schema_version, protocol, kind,
                          created_at, created_by_device, state, content)
     VALUES (?1, 'backup-1', 1, 2, 1, 2, 10, 4, 'manual', 0, 'device-a', ?2, 'inline')`,
  )
    .bind(
      REPO,
      JSON.stringify({
        label: "before r2",
        entities: [
          { entity: "issue", entityId: "issue-1", state: { title: "kept" } },
          { entity: "attachment", entityId: "file-good", state: { size: GOOD.byteLength, sha256: await hex(GOOD), bytes: base64(GOOD) } },
        ],
      }),
    )
    .run();
  for (const key of await blobKeys()) await env.BLOBS.delete(key);
  expect(await rowsWithBytes()).toEqual({ ops: 2, fold: 2, backups: 1 });
});

describe("migrating attachment bytes out of D1", () => {
  it("changes nothing on a dry run, and says what it would free", async () => {
    const skipped: string[] = [];
    const report = await migrateAttachmentBytes(env, { apply: false, onSkip: (table) => skipped.push(table) });
    expect(report.apply).toBe(false);
    expect(report.ops).toMatchObject({ rows: 2, files: 1, skipped: 1 });
    expect(report.foldVersions.files).toBeGreaterThanOrEqual(1);
    expect(report.backups).toMatchObject({ rows: 1, files: 1, skipped: 0 });
    expect(report.bytesFreed).toBeGreaterThan(0);
    expect(skipped).toContain("ops");
    expect(await rowsWithBytes()).toEqual({ ops: 2, fold: 2, backups: 1 });
    expect(await blobKeys()).toEqual([]);
  });

  it("moves the bytes to R2, rewrites the rows without them, and keeps everything else", async () => {
    const before = await env.DB.prepare(`SELECT payload FROM ops WHERE entity_id = 'file-good'`).first<{ payload: string }>();
    const report = await migrateAttachmentBytes(env, { apply: true, pageSize: 1 });

    const sha = await hex(GOOD);
    expect(await blobKeys()).toEqual([blobKey(REPO, sha)]);
    const object = await env.BLOBS.get(blobKey(REPO, sha));
    expect(new Uint8Array(await object!.arrayBuffer())).toEqual(GOOD);

    // Only the bad row still carries bytes, in each table that held it.
    expect(await rowsWithBytes()).toEqual({ ops: 1, fold: 1, backups: 0 });
    const after = await env.DB.prepare(`SELECT payload FROM ops WHERE entity_id = 'file-good'`).first<{ payload: string }>();
    const { bytes: _gone, ...expected } = JSON.parse(before!.payload);
    expect(after!.payload).toBe(JSON.stringify(expected));

    const backup = JSON.parse(
      (await env.DB.prepare(`SELECT state FROM backups WHERE backup_id = 'backup-1'`).first<{ state: string }>())!.state,
    );
    expect(backup.label).toBe("before r2");
    expect(backup.entities[0]).toEqual({ entity: "issue", entityId: "issue-1", state: { title: "kept" } });
    expect(backup.entities[1].state).toEqual({ size: GOOD.byteLength, sha256: sha });

    expect(report.bytesFreed).toBeGreaterThan(3 * base64(GOOD).length);
  });

  it("finds nothing more to do on a second run", async () => {
    await migrateAttachmentBytes(env, { apply: true });
    const again = await migrateAttachmentBytes(env, { apply: true });
    expect(again.bytesFreed).toBe(0);
    expect(again.ops).toEqual({ rows: 1, files: 0, skipped: 1, bytesFreed: 0 });
    expect(again.backups.rows).toBe(0);
  });

  it("touches only the repository it is given", async () => {
    const report = await migrateAttachmentBytes(env, { apply: true, repoId: OTHER_REPO });
    expect(report.bytesFreed).toBe(0);
    expect(await rowsWithBytes()).toEqual({ ops: 2, fold: 2, backups: 1 });
  });

  it("refuses to restore a backup that still holds bytes until the migration has run", async () => {
    await env.DB.prepare(`UPDATE repos SET backup_enabled = 1 WHERE repo_id = ?1`).bind(REPO).run();
    const taken = await jsonOf<{ backup: { backupId: string } }>(
      await call(`/v1/repos/${REPO}/backups`, { method: "POST", token, protocol: 5, body: {} }),
    );
    const restore = (backupId: string) =>
      call(`/v1/repos/${REPO}/backups/${backupId}/restore`, { method: "POST", token, protocol: 5, body: { confirm: REPO } });

    for (const backupId of ["backup-1", taken.backup.backupId]) {
      const refused = await expectError(await restore(backupId), "conflict", 409);
      expect(refused.message).toMatch(/migrate:blobs/);
    }
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM restores`).first<{ n: number }>())!.n).toBe(0);

    await migrateAttachmentBytes(env, { apply: true });
    // The tampered row keeps its bytes; drop it so only the migrated state is left to stage.
    await env.DB.prepare(`UPDATE ops SET payload = json_remove(payload, '$.bytes') WHERE entity_id = 'file-bad'`).run();
    await env.DB.prepare(`UPDATE fold_versions SET state = json_remove(state, '$.bytes') WHERE entity_id = 'file-bad'`).run();
    expect((await restore(taken.backup.backupId)).status).toBe(200);
  });
});
