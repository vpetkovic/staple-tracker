/**
 * Regression contracts for the sync-server engine optimizations:
 * - `advanceFold` work-bounded op reads and inlined `candidatesStatement` body confirmation
 * - Packed `POST /ops` inserts, in-batch `describe`, `incoming.config` + `incoming.feed` ordering,
 *   and skipping `foldWhatWasWritten` on 100% duplicate retries
 * - Idle `GET /ops` 1-RTT short-circuit at head
 * - `GET /snapshot` 2-RTT head fast-path and `fold_current` fallback on historical/truncated marks
 * - `restorePage` 1-RTT head path and `fold_current` parity with `foldLog`
 */
import { env as bindings, worker } from "./harness.js";
import { coreEnv as env } from "./helpers.js";
import { beforeEach, describe, expect, it } from "vitest";
import { encodeCursor, entityKey } from "../src/cursor.js";
import { restoreOrder } from "../src/backups.js";
import { foldLog, forBackup } from "../src/fold.js";
import { advanceFold, foldedPage, foldProgress, restorePage } from "../src/fold-store.js";
import { OP_NS } from "../src/fold-work.js";
import { FOLD_STEP_WORK, LAZY_FOLD_BEHIND } from "../src/limits.js";
import { DEVICE, ORIGIN, REPO, envelope, seedRepo } from "./helpers.js";
import { type GeneratedOp, generateLog, insertOps } from "./log-generator.js";

interface Meter {
  rtts: number;
  statements: number;
  opsRead: number;
  bodiesRtts: number;
  sql: string[];
}

function createMeter(): Meter {
  return { rtts: 0, statements: 0, opsRead: 0, bodiesRtts: 0, sql: [] };
}

function meteredDb(db: D1Database, m: Meter): D1Database {
  const observe = (sql: string, rows: number) => {
    m.sql.push(sql);
    if (sql.includes("FROM ops") && sql.includes("SUM(bytes)")) m.opsRead += rows;
    if (sql.includes("v.entity, v.entity_id, v.state") && sql.includes("json_each")) m.bodiesRtts += 1;
  };
  const wrap = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement =>
    new Proxy(stmt, {
      get(target, property) {
        if (property === "__inner") return target;
        if (property === "__sql") return sql;
        if (property === "bind") return (...values: unknown[]) => wrap(target.bind(...values), sql);
        if (property === "all" || property === "run") {
          return async () => {
            m.rtts += 1;
            m.statements += 1;
            const res = await (target[property] as () => Promise<D1Result<unknown>>).call(target);
            observe(sql, res.results?.length ?? 0);
            return res;
          };
        }
        if (property === "first") {
          return async (column?: string) => {
            m.rtts += 1;
            m.statements += 1;
            const res = await target.all();
            observe(sql, res.results?.length ?? 0);
            const row = (res.results[0] ?? null) as Record<string, unknown> | null;
            return column === undefined || row === null ? row : (row[column] ?? null);
          };
        }
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return new Proxy(db, {
    get(target, property) {
      if (property === "prepare") return (sql: string) => wrap(target.prepare(sql), sql);
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          m.rtts += 1;
          m.statements += statements.length;
          const results = await target.batch(
            statements.map((s) => (s as unknown as { __inner?: D1PreparedStatement }).__inner ?? s),
          );
          results.forEach((res, idx) => {
            observe((statements[idx] as unknown as { __sql?: string }).__sql ?? "", res.results?.length ?? 0);
          });
          return results;
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

let token: string;

async function send(
  path: string,
  db: D1Database,
  options: { method?: string; body?: unknown; protocol?: number; device?: string; token?: string } = {},
): Promise<{ status: number; json: any }> {
  const text = options.body === undefined ? undefined : JSON.stringify(options.body);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${options.token ?? token}`,
    "Staple-Protocol": String(options.protocol ?? 7),
    "Staple-Device": options.device ?? DEVICE,
  };
  if (text !== undefined) {
    headers["Content-Type"] = "application/json";
    headers["Content-Length"] = String(new TextEncoder().encode(text).length);
  }
  const response = await worker.fetch(
    new Request(`${ORIGIN}/v1/repos/${REPO}${path}`, { method: options.method ?? "GET", headers, body: text }),
    { ...bindings, DB: db, SYNC_LIMITER: undefined } as never,
  );
  return { status: response.status, json: await response.json() };
}

beforeEach(async () => {
  token = await seedRepo();
  await env.DB.prepare(`UPDATE repos SET backup_enabled = 1 WHERE repo_id = ?1`).bind(REPO).run();
});

describe("advanceFold read amplification and candidate body inlining", () => {
  it("caps step op reads to the work ceiling and confirms duplicate revisions without bodies RTTs", async () => {
    const ops: GeneratedOp[] = [];
    // 250 creates on doc worklog, then 30 duplicate creates repeating existing bodies.
    for (let n = 1; n <= 250; n += 1) {
      ops.push({
        seq: n,
        epoch: 1,
        opId: `rev-${n}`,
        deviceId: DEVICE,
        entity: "documentRevision",
        entityId: `issue-1/worklog/${n}`,
        verb: "create",
        baseVersion: null,
        payload: JSON.stringify({
          issueId: "issue-1",
          key: "worklog",
          revision: n,
          body: `Revision body #${n}`,
          author: "alice",
          changeSummary: null,
        }),
        actor: "alice",
        clientSeq: n,
        schema: 18,
        createdAt: "2026-10-01T00:00:00.000Z",
        serverTs: 1_789_000_000_000 + n,
      });
    }
    await insertOps(env.DB, REPO, ops);
    await advanceFold(env, REPO, 1, 250, { budget: { remaining: Number.MAX_SAFE_INTEGER } });

    // Append 30 duplicate revision creates (same bodies as revisions 1..30) + 1 large (>64KB) revision & duplicate.
    const largeBody = "L".repeat(70_000);
    const tail: GeneratedOp[] = [];
    for (let n = 1; n <= 30; n += 1) {
      tail.push({
        seq: 250 + n,
        epoch: 1,
        opId: `dup-rev-${n}`,
        deviceId: DEVICE,
        entity: "documentRevision",
        entityId: `issue-1/worklog/${n}`,
        verb: "create",
        baseVersion: null,
        payload: JSON.stringify({
          issueId: "issue-1",
          key: "worklog",
          revision: n,
          body: `Revision body #${n}`,
          author: "alice",
          changeSummary: null,
        }),
        actor: "alice",
        clientSeq: 250 + n,
        schema: 18,
        createdAt: "2026-10-01T00:01:00.000Z",
        serverTs: 1_789_000_001_000 + n,
      });
    }
    await insertOps(env.DB, REPO, tail);

    const m = createMeter();
    const mark = await advanceFold({ ...env, DB: meteredDb(env.DB, m) }, REPO, 1, 280, {
      budget: { remaining: 500 },
    });
    expect(mark.seq).toBe(280);
    expect(m.bodiesRtts).toBe(0);
    expect(m.opsRead).toBeLessThanOrEqual(Math.floor(FOLD_STEP_WORK / OP_NS));

    // Also verify large (>64KB) body falls back to readForPlacement: bodies and stays exact.
    await insertOps(env.DB, REPO, [
      {
        seq: 281,
        epoch: 1,
        opId: "large-rev-1",
        deviceId: DEVICE,
        entity: "documentRevision",
        entityId: "issue-1/worklog/251",
        verb: "create",
        baseVersion: null,
        payload: JSON.stringify({ issueId: "issue-1", key: "worklog", revision: 251, body: largeBody, author: "alice", changeSummary: null }),
        actor: "alice",
        clientSeq: 281,
        schema: 18,
        createdAt: "2026-10-01T00:02:00.000Z",
        serverTs: 1_789_000_002_000,
      },
    ]);
    await advanceFold(env, REPO, 1, 281, { budget: { remaining: 500 } });
    // Duplicate claiming a different revision number (so `issue-1/worklog/251` is not in `fold`)
    // with a >64KB body must fall back to `readForPlacement: bodies` and stay exact.
    await insertOps(env.DB, REPO, [
      {
        seq: 282,
        epoch: 1,
        opId: "large-rev-dup",
        deviceId: DEVICE,
        entity: "documentRevision",
        entityId: "issue-1/worklog/250",
        verb: "create",
        baseVersion: null,
        payload: JSON.stringify({ issueId: "issue-1", key: "worklog", revision: 250, body: largeBody, author: "alice", changeSummary: null }),
        actor: "alice",
        clientSeq: 282,
        schema: 18,
        createdAt: "2026-10-01T00:02:01.000Z",
        serverTs: 1_789_000_002_001,
      },
    ]);
    const mLarge = createMeter();
    await advanceFold({ ...env, DB: meteredDb(env.DB, mLarge) }, REPO, 1, 282, { budget: { remaining: 500 } });
    expect(mLarge.bodiesRtts).toBe(1);

    const page = await foldedPage(env, REPO, 1, 282, "", 500);
    expect(page.entities).toEqual((await foldLog(env, REPO, 1, 282)).entities);
  });
});

describe("POST /ops packed batching and duplicate retry fast-path", () => {
  it("packs a 25-op push, skips fold on 100% duplicate retry, and writes no empty fold_marks", async () => {
    const ops = Array.from({ length: 25 }, (_, i) =>
      envelope({ protocol: 7, clientSeq: i + 1, entityId: `issue-pack-${i}` }),
    );
    const mNew = createMeter();
    const first = await send("/ops", meteredDb(env.DB, mNew), {
      method: "POST",
      body: { protocol: 7, deviceId: DEVICE, ops },
    });
    expect(first.status).toBe(200);
    expect(first.json.results).toHaveLength(25);
    expect(first.json.results.every((r: any) => r.status === "applied")).toBe(true);
    expect(mNew.statements).toBeLessThanOrEqual(16);
    expect(mNew.rtts).toBeLessThanOrEqual(6);

    const marksBefore = (await env.DB.prepare("SELECT COUNT(*) AS n FROM fold_marks").first<{ n: number }>())!.n;
    const mDup = createMeter();
    const replay = await send("/ops", meteredDb(env.DB, mDup), {
      method: "POST",
      body: { protocol: 7, deviceId: DEVICE, ops },
    });
    const marksAfter = (await env.DB.prepare("SELECT COUNT(*) AS n FROM fold_marks").first<{ n: number }>())!.n;
    expect(replay.status).toBe(200);
    expect(replay.json.results.every((r: any) => r.status === "duplicate")).toBe(true);
    expect(replay.json.results.map((r: any) => r.seq)).toEqual(first.json.results.map((r: any) => r.seq));
    expect(mDup.rtts).toBe(2);
    expect(mDup.statements).toBeLessThanOrEqual(6);
    expect(marksAfter).toBe(marksBefore);
  });

  it("evaluates incoming.feed policy against incoming.config written earlier in the same push", async () => {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO members (repo_id, member_id, name, name_key, is_owner, created_at) VALUES (?1, 'owner-1', 'Owner', 'owner', 1, ?2)`,
      ).bind(REPO, now),
      env.DB.prepare(
        `UPDATE devices SET member_id = 'owner-1' WHERE repo_id = ?1 AND device_id = ?2`,
      ).bind(REPO, DEVICE),
    ]);
    const encodedDevice = encodeURIComponent(DEVICE).replaceAll(".", "%2E");
    const configId = "incoming.config.src1";
    const feedId = `incoming.feed.${encodedDevice}.src1.gen1.item1`;
    const ops = [
      envelope({
        protocol: 7,
        clientSeq: 1,
        entity: "setting",
        entityId: configId,
        verb: "create",
        baseVersion: null,
        payload: { value: { reader: DEVICE, generation: "gen1", mode: "show" } },
      }),
      envelope({
        protocol: 7,
        clientSeq: 2,
        entity: "setting",
        entityId: feedId,
        verb: "create",
        baseVersion: null,
        payload: { value: { secret: "kept-when-authorized" } },
      }),
    ];
    const res = await send("/ops", env.DB, {
      method: "POST",
      body: { protocol: 7, deviceId: DEVICE, ops },
    });
    expect(res.status).toBe(200);
    const stored = await env.DB.prepare(
      `SELECT payload FROM ops WHERE repo_id = ?1 AND entity_id = ?2`,
    )
      .bind(REPO, feedId)
      .first<{ payload: string }>();
    expect(JSON.parse(stored!.payload)).toEqual({ value: { secret: "kept-when-authorized" } });
  });
});

describe("idle GET /ops short-circuit and GET /snapshot 2-RTT head path", () => {
  it("answers idle GET /ops at head in 1 RTT and still advances when behind", async () => {
    const first = await send("/ops", env.DB, {
      method: "POST",
      body: {
        protocol: 7,
        deviceId: DEVICE,
        ops: [envelope({ protocol: 7, clientSeq: 1, entityId: "issue-idle" })],
      },
    });
    expect(first.status).toBe(200);
    const cursor = encodeCursor({ v: 1, r: REPO, e: 1, s: first.json.serverHighWatermark });

    const m = createMeter();
    const idle = await send(`/ops?cursor=${encodeURIComponent(cursor)}`, meteredDb(env.DB, m));
    expect(idle.status).toBe(200);
    expect(idle.json.ops).toEqual([]);
    expect(idle.json.hasMore).toBe(false);
    expect(idle.json.nextCursor).toBe(cursor);
    expect(idle.json.serverHighWatermark).toBe(first.json.serverHighWatermark);
    expect(m.rtts).toBe(1);
    expect(m.statements).toBe(1);

    // When fold is >= LAZY_FOLD_BEHIND behind, an idle poll at head still advances it.
    const backlog = generateLog({ seed: 777, count: LAZY_FOLD_BEHIND + 20, pool: 20, firstSeq: 2, gapRate: 0 });
    await insertOps(env.DB, REPO, backlog);
    const head = backlog[backlog.length - 1]!.seq;
    const headCursor = encodeCursor({ v: 1, r: REPO, e: 1, s: head });
    const progressBefore = (await foldProgress(env, REPO, 1)).seq;
    const poll = await send(`/ops?cursor=${encodeURIComponent(headCursor)}`, env.DB);
    expect(poll.status).toBe(200);
    expect(poll.json.ops).toEqual([]);
    expect((await foldProgress(env, REPO, 1)).seq).toBeGreaterThan(progressBefore);
  });

  it("serves already-folded GET /snapshot in 2 RTTs and falls back cleanly on historical and truncated checkpoints", async () => {
    const ops = generateLog({ seed: 888, count: 600, pool: 40 });
    await insertOps(env.DB, REPO, ops);
    const mid = ops[299]!.seq;
    const head = ops[ops.length - 1]!.seq;
    await advanceFold(env, REPO, 1, mid, { budget: { remaining: Number.MAX_SAFE_INTEGER } });
    await advanceFold(env, REPO, 1, head, { budget: { remaining: Number.MAX_SAFE_INTEGER } });

    // Head snapshot page 1 & page 2: 2 RTTs each.
    const m1 = createMeter();
    const p1 = await send("/snapshot?limit=50", meteredDb(env.DB, m1));
    expect(p1.status).toBe(200);
    expect(m1.rtts).toBe(2);
    expect(p1.json.cutoffSeq).toBe(head);

    const m2 = createMeter();
    const p2 = await send(`/snapshot?limit=50&cursor=${encodeURIComponent(p1.json.nextCursor)}`, meteredDb(env.DB, m2));
    expect(p2.status).toBe(200);
    expect(m2.rtts).toBe(2);

    // Historical cutoff (`mid < head`): must read fold_versions, not fold_current!
    const histCursor = encodeCursor({ v: 1, r: REPO, e: 1, c: mid, k: "" });
    const hist = await send(`/snapshot?limit=500&cursor=${encodeURIComponent(histCursor)}`, env.DB);
    expect(hist.status).toBe(200);
    const expectedMid = (await foldLog(env, REPO, 1, mid)).entities;
    expect(hist.json.entities.map((e: any) => [e.entity, e.entityId, e.state])).toEqual(
      expectedMid.map((e) => [e.entity, e.entityId, e.state]),
    );

    // Direct restorePage at head: 1 RTT and exact restoreOrder parity.
    const mRestore = createMeter();
    const staged = await restorePage({ ...env, DB: meteredDb(env.DB, mRestore) }, REPO, 1, head, null, 500);
    expect(mRestore.rtts).toBe(1);
    const expectedHead = restoreOrder((await foldLog(env, REPO, 1, head)).entities.map(forBackup));
    expect(staged.map((e) => entityKey(e.entity, e.entityId))).toEqual(
      expectedHead.map((e) => entityKey(e.entity, e.entityId)),
    );

    // Manual clear of fold_versions + fold_marks without clearing fold_current must rebuild cleanly.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM fold_versions WHERE repo_id = ?1").bind(REPO),
      env.DB.prepare("DELETE FROM fold_marks WHERE repo_id = ?1").bind(REPO),
    ]);
    await advanceFold(env, REPO, 1, mid, { budget: { remaining: Number.MAX_SAFE_INTEGER } });
    const rebuilt = await foldedPage(env, REPO, 1, mid, "", 500);
    expect(rebuilt.entities).toEqual(expectedMid);
  });
});
