import { describe, expect, it } from "vitest";
import { restoreBackup } from "../src/backups.js";
import { catchUpFolds } from "../src/catch-up.js";
import type { Env } from "../src/env.js";
import { createJoinRequest } from "../src/members.js";
import type { SqlDatabase, SqlStatement } from "../src/ports.js";
import { pull } from "../src/pull.js";
import { push } from "../src/push.js";
import { coreEnv, db } from "./harness.js";
import {
  DEVICE,
  OTHER_REPO,
  REPO,
  bumpEpoch,
  call,
  envelope,
  expectError,
  jsonOf,
  pushOps,
  seedRepo,
} from "./helpers.js";

interface RecordedQuery {
  sql: string;
  values: unknown[];
}

function spyDb(target: SqlDatabase): { db: SqlDatabase; queries: RecordedQuery[] } {
  const queries: RecordedQuery[] = [];
  const wrapStmt = (stmt: SqlStatement, sql: string, values: unknown[]): SqlStatement => ({
    bind(...args: unknown[]) {
      return wrapStmt(stmt.bind(...args), sql, args);
    },
    async first<T>() {
      queries.push({ sql, values });
      return stmt.first<T>();
    },
    async all<T>() {
      queries.push({ sql, values });
      return stmt.all<T>();
    },
    async run<T>() {
      queries.push({ sql, values });
      return stmt.run<T>();
    },
    // Expose underlying statement so `batch()` passes the real SqlStatement instance.
    ...( { __raw: stmt, __sql: sql, __values: values } as Record<string, unknown> ),
  });

  const wrapped: SqlDatabase = {
    prepare(sql: string) {
      return wrapStmt(target.prepare(sql), sql, []);
    },
    async batch<T>(statements: SqlStatement[]) {
      const raw = statements.map((s) => {
        const meta = s as unknown as { __raw?: SqlStatement; __sql?: string; __values?: unknown[] };
        if (meta.__sql) queries.push({ sql: meta.__sql, values: meta.__values ?? [] });
        return meta.__raw ?? s;
      });
      return target.batch<T>(raw);
    },
  };
  return { db: wrapped, queries };
}

async function explain(sql: string, values: unknown[]): Promise<string[]> {
  const res = await db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...values).all<{ detail: string }>();
  return res.results.map((r) => r.detail);
}

function testEnv(spied: SqlDatabase): Env {
  return { ...coreEnv, DB: spied };
}

function sessionFor(repoId: string, epoch: number, lastSeq: number, vocabulary: "workspace" | "hub" | null = "workspace") {
  return {
    repoId,
    deviceId: DEVICE,
    epoch,
    lastSeq,
    vocabulary,
    digest: new ArrayBuffer(32),
  };
}

describe("0012_perf_indexes query plans", () => {
  it("uses partial attachment indexes in holdsAttachmentBytes during beginRestore", async () => {
    const token = await seedRepo();
    await db.prepare(`UPDATE repos SET backup_enabled = 1 WHERE repo_id = ?1`).bind(REPO).run();
    expect((await pushOps([envelope({ clientSeq: 1, entityId: "issue-1", verb: "create", baseVersion: null })], { token })).status).toBe(200);
    const created = await jsonOf<{ backup: { backupId: string } }>(
      await call(`/v1/repos/${REPO}/backups`, { method: "POST", token, body: {} }),
    );

    const { db: spied, queries } = spyDb(db);
    const req = new Request(`https://sync.test/v1/repos/${REPO}/backups/${created.backup.backupId}/restore`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "50" },
      body: JSON.stringify({ confirm: REPO }),
    });
    const res = await restoreBackup(req, testEnv(spied), sessionFor(REPO, 1, 1), 1, created.backup.backupId, Date.now());
    expect(res.status).toBe(200);

    const holdQuery = queries.find((q) => q.sql.includes("fold_versions") && q.sql.includes("attachment"));
    expect(holdQuery, "holdsAttachmentBytes query should execute when BLOBS is configured").toBeDefined();
    const plan = await explain(holdQuery!.sql, holdQuery!.values);
    expect(plan.some((line) => line.includes("fold_versions_attachment"))).toBe(true);
    expect(plan.some((line) => line.includes("ops_attachment_create"))).toBe(true);
  });

  it("uses ops_incoming_policy for incoming.feed.* pushes", async () => {
    await seedRepo();
    await db.prepare(`UPDATE repos SET vocabulary = 'workspace' WHERE repo_id = ?1`).bind(REPO).run();
    const { db: spied, queries } = spyDb(db);
    const body = JSON.stringify({
      protocol: 1,
      deviceId: DEVICE,
      ops: [
        envelope({
          clientSeq: 1,
          entity: "setting",
          entityId: `incoming.feed.${DEVICE}.github.g1.item-1`,
          verb: "update",
          payload: { value: { title: "hello" } },
        }),
      ],
    });
    const req = new Request(`https://sync.test/v1/repos/${REPO}/ops`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(body.length) },
      body,
    });
    const res = await push(req, testEnv(spied), sessionFor(REPO, 1, 0), 1, Date.now());
    expect(res.status).toBe(200);

    const insertQuery = queries.find((q) => q.sql.includes("INSERT INTO ops"));
    expect(insertQuery).toBeDefined();
    const plan = await explain(insertQuery!.sql, insertQuery!.values);
    expect(plan.some((line) => line.includes("ops_incoming_policy"))).toBe(true);
  });

  it("uses materialized progress and covering ops_epoch_seq in catchUpFolds", async () => {
    const token = await seedRepo();
    expect((await pushOps([envelope({ clientSeq: 1, verb: "create", baseVersion: null })], { token })).status).toBe(200);
    await db.prepare(`DELETE FROM fold_marks`).run();

    const { db: spied, queries } = spyDb(db);
    await catchUpFolds(testEnv(spied));

    const behindQuery = queries[0];
    expect(behindQuery).toBeDefined();
    const plan = await explain(behindQuery!.sql, behindQuery!.values);
    expect(plan.some((line) => line.includes("MATERIALIZE progress"))).toBe(true);
    expect(plan.some((line) => line.includes("COVERING INDEX ops_epoch_seq"))).toBe(true);
    // Deduplicated: fold_marks is queried once inside progress, not three times.
    expect(plan.filter((line) => line.includes("SEARCH m USING PRIMARY KEY"))).toHaveLength(1);
  });

  it("uses ops_epoch_seq for GET /ops pull on both epoch 1 and post-restore epoch 2", async () => {
    const token = await seedRepo();
    expect((await pushOps([envelope({ clientSeq: 1, verb: "create", baseVersion: null })], { token })).status).toBe(200);
    await bumpEpoch();
    expect((await pushOps([envelope({ clientSeq: 2, opId: "op-e2-1", verb: "create", baseVersion: null })], { token })).status).toBe(200);

    for (const epoch of [1, 2]) {
      const { db: spied, queries } = spyDb(db);
      const res = await pull(
        new Request(`https://sync.test/v1/repos/${REPO}/ops?limit=500`),
        testEnv(spied),
        sessionFor(REPO, epoch, 2),
        1,
        Date.now(),
      );
      expect(res.status).toBe(200);
      const pullQuery = queries.find((q) => q.sql.includes("FROM ops"));
      expect(pullQuery).toBeDefined();
      const plan = await explain(pullQuery!.sql, pullQuery!.values);
      expect(plan.some((line) => line.includes("ops_epoch_seq")), `epoch ${epoch} plan: ${plan.join(" | ")}`).toBe(true);
    }
  });

  it("uses covering ops_epoch_seq for commitRestore intruder check", async () => {
    const token = await seedRepo();
    await db.prepare(`UPDATE repos SET backup_enabled = 1 WHERE repo_id = ?1`).bind(REPO).run();
    expect((await pushOps([envelope({ clientSeq: 1, entityId: "issue-1", verb: "create", baseVersion: null })], { token })).status).toBe(200);
    const created = await jsonOf<{ backup: { backupId: string } }>(
      await call(`/v1/repos/${REPO}/backups`, { method: "POST", token, body: {} }),
    );
    const begin = await jsonOf<{ restoreId: string }>(
      await call(`/v1/repos/${REPO}/backups/${created.backup.backupId}/restore`, {
        method: "POST",
        token,
        body: { confirm: REPO },
      }),
    );
    // Stage the single entity first.
    const staged = await jsonOf<{ done: boolean }>(
      await call(`/v1/repos/${REPO}/backups/${created.backup.backupId}/restore`, {
        method: "POST",
        token,
        body: { restoreId: begin.restoreId },
      }),
    );
    expect(staged.done).toBe(false);

    // Commit via direct call with spyDb so we inspect the intruder check plan.
    const { db: spied, queries } = spyDb(db);
    const req = new Request(`https://sync.test/v1/repos/${REPO}/backups/${created.backup.backupId}/restore`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "60" },
      body: JSON.stringify({ restoreId: begin.restoreId }),
    });
    const res = await restoreBackup(req, testEnv(spied), sessionFor(REPO, 1, 2), 1, created.backup.backupId, Date.now());
    expect(res.status).toBe(200);

    const intruderQuery = queries.find((q) => q.sql.includes("SELECT seq FROM ops") && q.sql.includes("ORDER BY seq LIMIT 1"));
    expect(intruderQuery).toBeDefined();
    const plan = await explain(intruderQuery!.sql, intruderQuery!.values);
    expect(plan.some((line) => line.includes("COVERING INDEX ops_epoch_seq"))).toBe(true);
  });

  it("uses join_requests_expires for createJoinRequest retention cleanup", async () => {
    await seedRepo();
    await db.prepare(`UPDATE repos SET vocabulary = 'workspace' WHERE repo_id = ?1`).bind(REPO).run();
    await db.prepare(
      `INSERT INTO members (repo_id, member_id, name, name_key, is_owner, created_at)
       VALUES (?1, 'owner-1', 'Owner', 'owner', 1, 1000)`,
    ).bind(REPO).run();

    const { db: spied, queries } = spyDb(db);
    const body = JSON.stringify({ deviceId: "joiner-1", requestSecretSha256: "a".repeat(64) });
    const req = new Request(`https://sync.test/v1/repos/${REPO}/join-requests`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(body.length) },
      body,
    });
    const res = await createJoinRequest(req, testEnv(spied), REPO, 1, Date.now());
    expect(res.status).toBe(200);

    const cleanupQuery = queries.find((q) => q.sql.includes("DELETE FROM join_requests"));
    expect(cleanupQuery).toBeDefined();
    const plan = await explain(cleanupQuery!.sql, cleanupQuery!.values);
    expect(plan.some((line) => line.includes("join_requests_expires"))).toBe(true);
  });
});

describe("functional correctness with 0012_perf_indexes", () => {
  it("enforces incoming.feed.* policy using ops_incoming_policy across multiple ops and updates", async () => {
    const token = await seedRepo();
    await db.prepare(`UPDATE repos SET vocabulary = 'workspace' WHERE repo_id = ?1`).bind(REPO).run();
    await db.prepare(
      `INSERT INTO members (repo_id, member_id, name, name_key, is_owner, created_at)
       VALUES (?1, 'owner-1', 'Owner', 'owner', 1, 1000)`,
    ).bind(REPO).run();
    await db.prepare(`UPDATE devices SET member_id = 'owner-1' WHERE repo_id = ?1 AND device_id = ?2`).bind(REPO, DEVICE).run();

    // Configure incoming.config.github for DEVICE + generation g1 in mode 'auto', push unrelated ops, then push feed ops.
    const cfgRes = await pushOps(
      [
        envelope({
          clientSeq: 1,
          entity: "setting",
          entityId: "incoming.config.github",
          verb: "update",
          payload: { value: { reader: DEVICE, generation: "g1", mode: "auto" } },
        }),
        envelope({ clientSeq: 2, entityId: "issue-1", verb: "create", baseVersion: null }),
        envelope({ clientSeq: 3, entityId: "issue-2", verb: "create", baseVersion: null }),
      ],
      { token },
    );
    expect(cfgRes.status).toBe(200);

    const feedRes = await pushOps(
      [
        envelope({
          clientSeq: 4,
          entity: "setting",
          entityId: `incoming.feed.${DEVICE}.github.g1.item-1`,
          verb: "update",
          payload: { value: { title: "allowed" } },
        }),
        envelope({
          clientSeq: 5,
          entity: "setting",
          entityId: `incoming.feed.${DEVICE}.github.stale-gen.item-2`,
          verb: "update",
          payload: { value: { title: "must-be-redacted" } },
        }),
      ],
      { token },
    );
    expect(feedRes.status).toBe(200);

    const rows = await db.prepare(
      `SELECT entity_id, payload FROM ops WHERE repo_id = ?1 AND entity_id LIKE 'incoming.feed.%' ORDER BY seq`,
    ).bind(REPO).all<{ entity_id: string; payload: string }>();
    expect(rows.results).toEqual([
      { entity_id: `incoming.feed.${DEVICE}.github.g1.item-1`, payload: JSON.stringify({ value: { title: "allowed" } }) },
      { entity_id: `incoming.feed.${DEVICE}.github.stale-gen.item-2`, payload: "{}" },
    ]);
  });

  it("pages multi-epoch GET /ops strictly within the current epoch", async () => {
    const token = await seedRepo();
    expect((await pushOps([
      envelope({ clientSeq: 1, entityId: "e1-1", verb: "create", baseVersion: null }),
      envelope({ clientSeq: 2, entityId: "e1-2", verb: "create", baseVersion: null }),
    ], { token })).status).toBe(200);

    await bumpEpoch();

    expect((await pushOps([
      envelope({ clientSeq: 3, opId: "e2-op-1", entityId: "e2-1", verb: "create", baseVersion: null }),
      envelope({ clientSeq: 4, opId: "e2-op-2", entityId: "e2-2", verb: "create", baseVersion: null }),
      envelope({ clientSeq: 5, opId: "e2-op-3", entityId: "e2-3", verb: "create", baseVersion: null }),
    ], { token })).status).toBe(200);

    const page1 = await jsonOf<{ ops: Array<{ entityId: string; epoch: number }>; nextCursor: string; hasMore: boolean }>(
      await call(`/v1/repos/${REPO}/ops?limit=2`, { token }),
    );
    expect(page1.ops.map((o) => [o.epoch, o.entityId])).toEqual([[2, "e2-1"], [2, "e2-2"]]);
    expect(page1.hasMore).toBe(true);

    const page2 = await jsonOf<{ ops: Array<{ entityId: string; epoch: number }>; hasMore: boolean }>(
      await call(`/v1/repos/${REPO}/ops?limit=2&cursor=${encodeURIComponent(page1.nextCursor)}`, { token }),
    );
    expect(page2.ops.map((o) => [o.epoch, o.entityId])).toEqual([[2, "e2-3"]]);
    expect(page2.hasMore).toBe(false);
  });

  it("ranks multi-epoch repos by current-epoch lag in catchUpFolds", async () => {
    const t1 = await seedRepo(REPO);
    const t2 = await seedRepo(OTHER_REPO);

    // REPO has 5 old epoch-1 ops and only 1 unfolded epoch-2 op.
    expect((await pushOps(
      Array.from({ length: 5 }, (_, i) => envelope({ clientSeq: i + 1, entityId: `r1-e1-${i}`, verb: "create", baseVersion: null })),
      { token: t1, repoId: REPO },
    )).status).toBe(200);
    await bumpEpoch(REPO);
    expect((await pushOps([
      envelope({ clientSeq: 6, opId: "r1-e2-1", entityId: "r1-e2-1", verb: "create", baseVersion: null }),
    ], { token: t1, repoId: REPO })).status).toBe(200);

    // OTHER_REPO has 3 unfolded epoch-1 ops -> strictly further behind than REPO's 1 epoch-2 op.
    expect((await pushOps(
      Array.from({ length: 3 }, (_, i) => envelope({ repoId: OTHER_REPO, clientSeq: i + 1, opId: `r2-${i}`, entityId: `r2-${i}`, verb: "create", baseVersion: null })),
      { token: t2, repoId: OTHER_REPO },
    )).status).toBe(200);

    await db.prepare(`DELETE FROM fold_marks`).run();
    await db.prepare(`DELETE FROM fold_versions`).run();

    const runs = await catchUpFolds(coreEnv);
    expect(runs.map((r) => r.repoId)).toEqual([OTHER_REPO, REPO]);
  });

  it("cleans up only join requests older than retention via join_requests_expires", async () => {
    await seedRepo();
    await db.prepare(`UPDATE repos SET vocabulary = 'workspace' WHERE repo_id = ?1`).bind(REPO).run();
    await db.prepare(
      `INSERT INTO members (repo_id, member_id, name, name_key, is_owner, created_at)
       VALUES (?1, 'owner-1', 'Owner', 'owner', 1, 1000)`,
    ).bind(REPO).run();

    const now = Date.now();
    const oldExpired = now - 25 * 60 * 60 * 1000;
    const recentExpired = now - 60 * 1000;
    await db.batch([
      db.prepare(
        `INSERT INTO join_requests (repo_id, request_id, code, request_secret_sha256, device_id, created_at, expires_at, status)
         VALUES (?1, 'old-1', 'AAAA1111', zeroblob(32), 'd-old', ?2, ?2, 'denied')`,
      ).bind(REPO, oldExpired),
      db.prepare(
        `INSERT INTO join_requests (repo_id, request_id, code, request_secret_sha256, device_id, created_at, expires_at, status)
         VALUES (?1, 'recent-1', 'BBBB2222', zeroblob(32), 'd-recent', ?2, ?2, 'denied')`,
      ).bind(REPO, recentExpired),
    ]);

    const res = await call(`/v1/repos/${REPO}/join-requests`, {
      method: "POST",
      body: { deviceId: "d-new", requestSecretSha256: "b".repeat(64) },
    });
    expect(res.status).toBe(200);

    const remaining = await db.prepare(
      `SELECT request_id FROM join_requests WHERE repo_id = ?1 ORDER BY request_id`,
    ).bind(REPO).all<{ request_id: string }>();
    expect(remaining.results.map((r) => r.request_id)).toContain("recent-1");
    expect(remaining.results.map((r) => r.request_id)).not.toContain("old-1");
  });

  it("refuses commitRestore when an intruder op lands in from_epoch above guard_seq", async () => {
    const token = await seedRepo();
    await db.prepare(`UPDATE repos SET backup_enabled = 1 WHERE repo_id = ?1`).bind(REPO).run();
    expect((await pushOps([envelope({ clientSeq: 1, entityId: "issue-1", verb: "create", baseVersion: null })], { token })).status).toBe(200);
    const created = await jsonOf<{ backup: { backupId: string } }>(
      await call(`/v1/repos/${REPO}/backups`, { method: "POST", token, body: {} }),
    );
    const begin = await jsonOf<{ restoreId: string }>(
      await call(`/v1/repos/${REPO}/backups/${created.backup.backupId}/restore`, {
        method: "POST",
        token,
        body: { confirm: REPO },
      }),
    );
    // Stage the backup's single entity into epoch 2.
    expect((await call(`/v1/repos/${REPO}/backups/${created.backup.backupId}/restore`, {
      method: "POST",
      token,
      body: { restoreId: begin.restoreId },
    })).status).toBe(200);

    // Concurrent write lands in epoch 1 above guard_seq before commit.
    expect((await pushOps([envelope({ clientSeq: 2, opId: "intruder-op", entityId: "issue-2", verb: "create", baseVersion: null })], { token })).status).toBe(200);

    const commit = await call(`/v1/repos/${REPO}/backups/${created.backup.backupId}/restore`, {
      method: "POST",
      token,
      body: { restoreId: begin.restoreId },
    });
    await expectError(commit, "conflict", 409);
  });
});
