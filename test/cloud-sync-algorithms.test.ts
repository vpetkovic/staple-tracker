/**
 * Regression and parity tests for cloud sync client algorithms:
 *
 *   1. Kahn's + min-heap `orderReferentsFirst` exact deterministic parity vs O(N^2) reference.
 *   2. `hydrate()` referent-indexed parking, multi-referent wakeup, quarantine fidelity,
 *      compact `recordSnapshotPageDelta` crash-resume, and legacy inline parked migration.
 *   3. `pendingDecisions(db)` linear scan exact parity vs correlated subquery reference.
 *   4. `TailFold` per-document revision index parity (including conflicts, deletes, and resume).
 *   5. `row-diff.ts` batched multi-chunk `takeRowChanges` order and diff fidelity.
 *   6. `AutoSyncScheduler` budget enforcement across tail survey -> seed/hydrate transitions.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { AutoSyncScheduler } from "../src/core/cloud/auto-sync.js";
import { setConsent, writeConnection } from "../src/core/cloud/connection.js";
import { credentialStoreFor } from "../src/core/cloud/credential-store.js";
import { hydrate, VOCABULARY_ORDER_ID } from "../src/core/cloud/hydrate.js";
import { countQuarantined, readQuarantine } from "../src/core/cloud/quarantine.js";
import { orderReferentsFirst } from "../src/core/cloud/rewind.js";
import { armRowCapture, ensureRowCapture, takeRowChanges } from "../src/core/cloud/row-diff.js";
import { pendingDecisions, syncRepository } from "../src/core/cloud/sync.js";
import {
  completeSnapshot,
  hasInlineBootstrapParked,
  readSyncState,
  recordSnapshotPageDelta,
} from "../src/core/cloud/sync-state.js";
import { TailFold, foldOperations } from "../src/core/cloud/tail-fold.js";
import type { RemoteOperation, SnapshotEntity } from "../src/core/cloud/wire.js";
import { tx } from "../src/core/db.js";
import { bindJournal } from "../src/core/journal.js";
import { openWorkspace } from "../src/core/open.js";
import { writeStoredRepositoryId } from "../src/core/repo-identity.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { openSqlite } from "../src/core/sqlite.js";
import { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";

const REPO_ID = "5eed0000-0000-4000-8000-00000000a190";
const AT = "2026-09-10T12:00:00.000Z";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function memoryDb(): { db: DatabaseSync; store: WorkspaceStore } {
  const db = openSqlite(":memory:");
  cleanups.push(() => db.close());
  migrateWorkspace(db);
  writeStoredRepositoryId(db, REPO_ID);
  const store = new WorkspaceStore(db, "test", "TST");
  return { db, store };
}

function makeTempWorkspace(name: string) {
  const root = mkdtempSync(join(tmpdir(), `staple-alg-${name}-`));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const dir = join(root, "ws");
  mkdirSync(join(dir, ".staple"), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(dir, ".staple", "repository.json"),
    `${JSON.stringify({ repositoryId: REPO_ID, format: 1 }, null, 2)}\n`,
  );
  const prevHome = process.env.STAPLE_HOME;
  process.env.STAPLE_HOME = home;
  cleanups.push(() => {
    if (prevHome === undefined) delete process.env.STAPLE_HOME;
    else process.env.STAPLE_HOME = prevHome;
  });
  const init = initWorkspace({ dir, slug: "alg" });
  init.store.db.close();
  const dbPath = join(dir, ".staple", "staple.db");
  const opened = openWorkspace(dbPath);
  cleanups.push(() => {
    try {
      opened.store.db.close();
    } catch {
      /* already closed */
    }
  });
  const db = opened.store.db;
  const journal = bindJournal(db, "device-alg");
  credentialStoreFor(home, "file").write(REPO_ID, "token-alg");
  writeConnection(home, {
    schemaVersion: 1,
    repositoryId: REPO_ID,
    endpoint: "https://sync.alg.example",
    deviceId: "device-alg",
    label: name,
    credentialMechanism: "file",
    connectedAt: AT,
    auto: false,
    backup: false,
    protocol: 7,
  });
  return { root, home, dir, dbPath, store: opened.store, db, journal };
}

// ---------------------------------------------------------------------------
// 1. orderReferentsFirst deterministic parity vs original O(N^2) algorithm
// ---------------------------------------------------------------------------

function referenceOrderReferentsFirst(after: readonly (readonly number[])[]): number[] {
  const placed = new Set<number>();
  const order: number[] = [];
  while (order.length < after.length) {
    let next = -1;
    for (let index = 0; index < after.length; index += 1) {
      if (placed.has(index)) continue;
      if (next === -1) next = index;
      if (after[index]!.every((at) => at === index || placed.has(at))) {
        next = index;
        break;
      }
    }
    placed.add(next);
    order.push(next);
  }
  return order;
}

describe("orderReferentsFirst (Kahn's + min-heap)", () => {
  it("matches the O(N^2) earliest-index reference across DAGs, duplicates, and cycles", () => {
    // Seeded PRNG (mulberry32) for deterministic test coverage.
    let seed = 0x12345678;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const cases: number[][][] = [
      [],
      [[]],
      [[1], [2], [3], []],
      [[1, 1], [0, 0]], // 2-cycle with duplicate deps
      [[2], [0], [1], [2], [3]], // 3-cycle + dependent tail
      [[3, 4], [2], [0], [1], [4]], // cycle + self-loop
    ];

    for (let c = 0; c < 40; c += 1) {
      const n = 5 + Math.floor(rand() * 35);
      const allowCycles = c % 2 === 1;
      const graph: number[][] = [];
      for (let i = 0; i < n; i += 1) {
        const deg = Math.floor(rand() * 4);
        const deps: number[] = [];
        for (let d = 0; d < deg; d += 1) {
          const target = allowCycles
            ? Math.floor(rand() * n)
            : i < n - 1
              ? i + 1 + Math.floor(rand() * (n - i - 1))
              : 0;
          if (allowCycles || target > i) deps.push(target);
        }
        // Occasionally duplicate a dependency to verify deduplication.
        if (deps.length > 0 && rand() < 0.3) deps.push(deps[0]!);
        graph.push(deps);
      }
      cases.push(graph);
    }

    for (const after of cases) {
      expect(orderReferentsFirst(after)).toEqual(referenceOrderReferentsFirst(after));
    }
  });
});

// ---------------------------------------------------------------------------
// 2. hydrate() referent-indexed parking + crash-resume + legacy migration
// ---------------------------------------------------------------------------

function issueEntity(id: string, num: number, parentId: string | null = null): SnapshotEntity {
  return {
    entity: "issue",
    entityId: id,
    version: 1,
    deletedAt: null,
    lastSeq: num,
    verb: "create",
    createdSeq: num,
    createdAt: AT,
    createdBy: "agent-a",
    fieldWrites: {},
    state: {
      id,
      identifier: `ALG-${num}`,
      title: `Issue ${num}`,
      status: "todo",
      kind: "task",
      priority: "medium",
      parentId,
      createdAt: AT,
      updatedAt: AT,
      createdBy: "agent-a",
    },
  };
}

function commentEntity(id: string, issueId: string, seq: number): SnapshotEntity {
  return {
    entity: "comment",
    entityId: id,
    version: 1,
    deletedAt: null,
    lastSeq: seq,
    verb: "create",
    createdSeq: seq,
    createdAt: AT,
    createdBy: "agent-a",
    fieldWrites: {},
    state: {
      id,
      issueId,
      body: `Comment ${id}`,
      author: "agent-a",
      authorKind: "agent",
      createdAt: AT,
    },
  };
}

describe("hydrate() referent-indexed parking and incremental crash-resume", () => {
  it("wakes parked dependents only when their referents arrive, handles multi-referent relations, and quarantines orphans on final", () => {
    const { db } = memoryDb();
    const journal = bindJournal(db, "dev-a");

    const parentId = "00000000-0000-4000-8000-000000000001";
    const childId = "00000000-0000-4000-8000-000000000002";
    const blockerId = "00000000-0000-4000-8000-000000000003";
    const missingIssueId = "00000000-0000-4000-8000-000000009999";

    const page1: SnapshotEntity[] = [
      commentEntity("c-child", childId, 10),
      commentEntity("c-orphan", missingIssueId, 11),
      {
        entity: "relation",
        entityId: parentId,
        version: 1,
        deletedAt: null,
        lastSeq: 12,
        verb: "replace",
        createdSeq: 12,
        createdAt: AT,
        createdBy: "agent-a",
        fieldWrites: {},
        state: { blockedBy: [blockerId] },
      },
      {
        entity: "status",
        entityId: VOCABULARY_ORDER_ID,
        version: 1,
        deletedAt: null,
        lastSeq: 13,
        verb: "replace",
        createdSeq: 13,
        createdAt: AT,
        createdBy: "agent-a",
        fieldWrites: {},
        state: { order: ["backlog", "todo", "in_progress", "done", "cancelled"] },
      },
    ];
    const page2: SnapshotEntity[] = [issueEntity(childId, 2, parentId)];
    const page3: SnapshotEntity[] = [issueEntity(parentId, 1, null)];
    const page4: SnapshotEntity[] = [issueEntity(blockerId, 3, null)];

    let parked: readonly SnapshotEntity[] = [];
    tx(db, () => {
      const o1 = hydrate(db, journal, page1, parked, 20, AT, false);
      expect(o1.applied).toBe(0);
      expect(o1.parked).toHaveLength(4);
      expect(o1.newlyParked).toHaveLength(4);
      expect(o1.unparkedKeys).toEqual([]);
      parked = o1.parked;

      // Page 2 brings child whose parent is still missing: child parks too, comments stay parked.
      const o2 = hydrate(db, journal, page2, parked, 20, AT, false);
      expect(o2.applied).toBe(0);
      expect(o2.parked).toHaveLength(5);
      expect(o2.newlyParked).toHaveLength(1);
      parked = o2.parked;

      // Page 3 brings parent -> transitively wakes child -> wakes c-child!
      // Relation still waits on blockerId, vocab order waits for final, c-orphan waits on missingIssueId.
      const o3 = hydrate(db, journal, page3, parked, 20, AT, false);
      expect(o3.applied).toBe(3); // parent, child, c-child
      expect(o3.parked).toHaveLength(3);
      expect([...(o3.unparkedKeys ?? [])].sort()).toEqual([`comment c-child`, `issue ${childId}`].sort());
      parked = o3.parked;

      // Page 4 (final) brings blockerId -> relation applies, vocab order applies, c-orphan quarantines!
      const o4 = hydrate(db, journal, page4, parked, 20, AT, true);
      expect(o4.applied).toBe(3); // blocker, relation, status @order
      expect(o4.parked).toEqual([]);
    });

    expect((db.prepare("SELECT COUNT(*) AS n FROM issues").get() as any).n).toBe(3);
    expect((db.prepare("SELECT COUNT(*) AS n FROM comments").get() as any).n).toBe(1);
    expect((db.prepare("SELECT COUNT(*) AS n FROM relations WHERE blocked_id = ? AND blocker_id = ?").get(parentId, blockerId) as any).n).toBe(1);
    expect(countQuarantined(db)).toBe(1);
    expect(readQuarantine(db)[0]!.what).toContain(missingIssueId);
  });

  it("resumes cleanly after a crash between pages with compact bootstrap_cursor and incremental meta parked storage", () => {
    const ws = makeTempWorkspace("crash-resume");
    const { dbPath } = ws;

    const issue1 = "00000000-0000-4000-8000-000000000101";
    const issue2 = "00000000-0000-4000-8000-000000000102";

    // Page 1: comments arrive first and park via delta storage.
    tx(ws.db, () => {
      const o1 = hydrate(
        ws.db,
        ws.journal,
        [commentEntity("c-1", issue1, 3), commentEntity("c-2", issue2, 4)],
        [],
        10,
        AT,
        false,
      );
      recordSnapshotPageDelta(
        ws.db,
        { snapshot: "page-2", tail: "tail-10" },
        o1.newlyParked ?? o1.parked,
        o1.unparkedKeys ?? [],
      );
    });

    // bootstrap_cursor itself stays compact (no inline parked array).
    const rawCursor = (
      ws.db.prepare("SELECT bootstrap_cursor FROM sync_state WHERE id = 1").get() as {
        bootstrap_cursor: string;
      }
    ).bootstrap_cursor;
    expect(JSON.parse(rawCursor)).toEqual({ snapshot: "page-2", tail: "tail-10" });
    expect(hasInlineBootstrapParked(ws.db)).toBe(false);

    // Simulate process death: close DB, open fresh connection (cold WeakMap!).
    ws.db.close();
    const reopened = openWorkspace(dbPath);
    cleanups.push(() => reopened.store.db.close());
    const db2 = reopened.store.db;
    const j2 = bindJournal(db2, "device-alg");

    const resumedState = readSyncState(db2)!;
    expect(resumedState.bootstrap?.snapshot).toBe("page-2");
    expect(resumedState.bootstrap?.parked).toHaveLength(2);

    // Page 2 brings issue1 -> c-1 unparks and is deleted from meta; c-2 stays parked.
    let parked: readonly SnapshotEntity[] = resumedState.bootstrap!.parked!;
    tx(db2, () => {
      const o2 = hydrate(db2, j2, [issueEntity(issue1, 1)], parked, 10, AT, false);
      expect(o2.applied).toBe(2);
      expect(o2.parked).toHaveLength(1);
      recordSnapshotPageDelta(
        db2,
        { snapshot: "page-3", tail: "tail-10" },
        o2.newlyParked ?? [],
        o2.unparkedKeys ?? [],
      );
      parked = o2.parked;
    });
    expect(readSyncState(db2)!.bootstrap?.parked).toHaveLength(1);

    // Page 3 (final) brings issue2 -> c-2 unparks and completeSnapshot cleans meta.
    tx(db2, () => {
      const o3 = hydrate(db2, j2, [issueEntity(issue2, 2)], parked, 10, AT, true);
      expect(o3.applied).toBe(2);
      completeSnapshot(db2, "tail-10", 1);
    });

    expect(readSyncState(db2)!.bootstrap).toBeNull();
    expect(
      (db2.prepare("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'sync_bootstrap_parked:%'").get() as any).n,
    ).toBe(0);
    expect((db2.prepare("SELECT COUNT(*) AS n FROM comments").get() as any).n).toBe(2);
  });

  it("migrates legacy inline bootstrap_cursor.parked during a resumed syncRepository bootstrap", async () => {
    const ws = makeTempWorkspace("legacy-inline");
    const { db, home } = ws;
    db.prepare("INSERT INTO meta (key, value) VALUES ('sync_seed', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
      JSON.stringify({ repositoryId: REPO_ID }),
    );
    db.prepare("INSERT INTO meta (key, value) VALUES ('sync_applier_version', '5') ON CONFLICT(key) DO UPDATE SET value = '5'").run();
    db.prepare("INSERT INTO meta (key, value) VALUES ('sync_reconciled_epoch', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
    db.prepare("DELETE FROM sync_outbox").run();

    const issue1 = "00000000-0000-4000-8000-000000000201";
    const issue2 = "00000000-0000-4000-8000-000000000202";
    const legacyCursor = JSON.stringify({
      snapshot: "p2",
      tail: "tail-10",
      parked: [commentEntity("legacy-c1", issue1, 3), commentEntity("legacy-c2", issue2, 4)],
    });
    db.prepare("UPDATE sync_state SET epoch = 1, cursor = NULL, bootstrap_cursor = ? WHERE id = 1").run(legacyCursor);
    expect(hasInlineBootstrapParked(db)).toBe(true);

    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/capabilities")) {
        return new Response(
          JSON.stringify({
            protocol: { min: 1, max: 7 },
            maxBatchSize: 500,
            maxPullLimit: 500,
            defaultPullLimit: 500,
            maxSnapshotPageSize: 100,
            maxOpBytes: 512 * 1024,
            members: false,
          }),
        );
      }
      if (url.pathname.endsWith("/snapshot")) {
        const c = url.searchParams.get("cursor");
        if (c === "p2") {
          return new Response(
            JSON.stringify({ epoch: 1, cutoffSeq: 10, tailCursor: "tail-10", nextCursor: "p3", entities: [issueEntity(issue1, 1)] }),
          );
        }
        return new Response(
          JSON.stringify({ epoch: 1, cutoffSeq: 10, tailCursor: "tail-10", nextCursor: null, entities: [issueEntity(issue2, 2)] }),
        );
      }
      return new Response(JSON.stringify({ epoch: 1, ops: [], nextCursor: "tail-10", hasMore: false, serverHighWatermark: 10 }));
    };

    const report = await syncRepository(db, REPO_ID, { home, fetchImpl, attempts: 1 });
    expect(report.bootstrap?.resumed).toBe(true);
    expect((db.prepare("SELECT COUNT(*) AS n FROM comments").get() as any).n).toBe(2);
    expect(countQuarantined(db)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 3. pendingDecisions(db) parity vs correlated subquery
// ---------------------------------------------------------------------------

function referencePendingDecisions(db: DatabaseSync): Map<number, number> {
  const rows = db
    .prepare(`
      SELECT d.client_seq AS decision, (
        SELECT w.client_seq FROM sync_outbox w
         WHERE w.acknowledged_seq IS NULL AND w.client_seq < d.client_seq
           AND w.created_at = d.created_at AND w.entity = json_extract(d.payload, '$.entity')
           AND w.entity_id = json_extract(d.payload, '$.targetId')
         ORDER BY w.client_seq DESC LIMIT 1
      ) AS writer
      FROM sync_outbox d WHERE d.acknowledged_seq IS NULL AND d.entity = 'conflict'
      ORDER BY d.client_seq`)
    .all() as Array<{ writer: number | null; decision: number }>;
  const ends = new Map<number, number>();
  for (const { writer, decision } of rows) if (writer !== null) ends.set(writer, decision);
  return ends;
}

describe("pendingDecisions(db)", () => {
  it("matches the correlated subquery across empty, multi-writer, multi-decision, acknowledged, and unmatched cases", () => {
    const { db } = memoryDb();
    expect(pendingDecisions(db)).toEqual(new Map());

    const ins = db.prepare(
      `INSERT INTO sync_outbox (op_id, client_seq, entity, entity_id, verb, base_version, payload, actor, created_at, acknowledged_seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'a', ?, ?)`,
    );
    const t1 = "2026-09-10T12:00:01.000Z";
    const t2 = "2026-09-10T12:00:02.000Z";
    const t3 = "2026-09-10T12:00:03.000Z";

    // Acknowledged writer at t1 (must be ignored)
    ins.run("op-1", 1, "issue", "i-1", "update", 1, JSON.stringify({ title: "A" }), t1, 100);
    // Two pending writers for i-1 at t1 (seq 2 and seq 4) -> seq 4 should win for decision at seq 6
    ins.run("op-2", 2, "issue", "i-1", "update", 1, JSON.stringify({ title: "B" }), t1, null);
    ins.run("op-3", 3, "issue", "i-2", "update", 1, JSON.stringify({ title: "C" }), t1, null);
    ins.run("op-4", 4, "issue", "i-1", "update", 2, JSON.stringify({ status: "done" }), t1, null);
    // First decision for i-1 at t1 (matches writer 4)
    ins.run("op-5", 5, "conflict", "c-1", "update", 1, JSON.stringify({ entity: "issue", targetId: "i-1" }), t1, null);
    // Second decision for i-1 at t1 (matches same writer 4 -> overwrites with seq 6)
    ins.run("op-6", 6, "conflict", "c-2", "update", 1, JSON.stringify({ entity: "issue", targetId: "i-1" }), t1, null);
    // Decision for i-2 at t2 (writer was at t1 -> must NOT match)
    ins.run("op-7", 7, "conflict", "c-3", "update", 1, JSON.stringify({ entity: "issue", targetId: "i-2" }), t2, null);
    // Decision with missing targetId (must NOT match)
    ins.run("op-8", 8, "conflict", "c-4", "update", 1, JSON.stringify({ entity: "issue" }), t2, null);
    // Decision BEFORE writer at t3 (writer seq 10 > decision seq 9 -> must NOT match)
    ins.run("op-9", 9, "conflict", "c-5", "update", 1, JSON.stringify({ entity: "issue", targetId: "i-3" }), t3, null);
    ins.run("op-10", 10, "issue", "i-3", "update", 1, JSON.stringify({ title: "Later" }), t3, null);
    // Decision AFTER writer at t3 (matches writer 10)
    ins.run("op-11", 11, "conflict", "c-6", "update", 1, JSON.stringify({ entity: "issue", targetId: "i-3" }), t3, null);

    const got = pendingDecisions(db);
    const want = referencePendingDecisions(db);
    expect(got).toEqual(want);
    expect([...got.entries()]).toEqual([
      [4, 6],
      [10, 11],
    ]);
  });
});

// ---------------------------------------------------------------------------
// 4. TailFold per-document revision index parity
// ---------------------------------------------------------------------------

describe("TailFold documentRevision secondary index", () => {
  it("places concurrent revisions, deduplicates resends, handles deletes, and matches resumed folds", () => {
    const mkRev = (seq: number, issueId: string, key: string, rev: number, body: string, verb: "create" | "delete" = "create"): RemoteOperation => ({
      opId: `op-${seq}`,
      seq,
      epoch: 1,
      clientSeq: seq,
      entity: "documentRevision",
      entityId: `${issueId}/${key}/${rev}`,
      verb,
      baseVersion: verb === "create" ? null : 1,
      payload: verb === "create" ? { issueId, key, revision: rev, body, author: "alice", createdAt: AT } : {},
      deviceId: `dev-${seq % 2}`,
      actor: "alice",
      createdAt: AT,
      serverTs: 1700000000000 + seq,
      schema: 40,
      protocol: 7,
    });

    const ops: RemoteOperation[] = [
      // Doc A: two competing r1s -> second renumbers to r2; resend of second's body is ignored.
      mkRev(1, "i1", "brief", 1, "first"),
      mkRev(2, "i1", "brief", 1, "second"),
      mkRev(3, "i1", "brief", 2, "second"),
      // Doc B on same issue, different key: independent r1.
      mkRev(4, "i1", "plan", 1, "plan-v1"),
      // Delete Doc A r2, then create a new r2 -> takes slot 2 again.
      mkRev(5, "i1", "brief", 2, "", "delete"),
      mkRev(6, "i1", "brief", 2, "replacement-v2"),
      // Doc C on different issue.
      mkRev(7, "i2", "brief", 1, "other-doc"),
    ];

    // Single-shot fold (even with shuffled input order)
    const single = foldOperations([...ops].reverse());

    // Multi-page fold with serialization / resume halfway through
    const page1 = new TailFold();
    page1.add(ops.slice(0, 3));
    const saved = JSON.parse(JSON.stringify(page1.saved()));
    const page2 = new TailFold(saved);
    page2.add(ops.slice(3));
    const resumed = page2.entities();

    expect(resumed).toEqual(single);
    const byId = new Map(single.map((e) => [e.entityId, e]));
    expect(byId.get("i1/brief/1")?.state.body).toBe("first");
    expect(byId.get("i1/brief/2")?.state.body).toBe("replacement-v2");
    expect(byId.get("i1/plan/1")?.state.body).toBe("plan-v1");
    expect(byId.get("i2/brief/1")?.state.body).toBe("other-doc");
  });
});

// ---------------------------------------------------------------------------
// 5. row-diff.ts batched takeRowChanges (> 500 rows + multi-table order)
// ---------------------------------------------------------------------------

describe("row-diff.ts batched takeRowChanges", () => {
  it("batches > 500 updates cleanly and preserves rowid order across tables", () => {
    const { db } = memoryDb();
    bindJournal(db, "dev-a");

    const insIssue = db.prepare(
      `INSERT INTO issues (id, identifier, title, normalized_title, status, kind, priority, depth, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'todo', 'task', 'medium', 0, ?, ?)`,
    );
    const insComment = db.prepare(
      `INSERT INTO comments (id, issue_id, body, author, author_type, created_at)
       VALUES (?, ?, ?, 'alice', 'human', ?)`,
    );
    const N = 620; // > 500 chunk size
    tx(db, () => {
      for (let i = 0; i < N; i += 1) {
        const id = `i-${String(i).padStart(4, "0")}`;
        insIssue.run(id, `TST-${i + 1}`, `Title ${i}`, `title ${i}`, AT, AT);
      }
      insComment.run("c-1", "i-0000", "Before", AT);
    });

    ensureRowCapture(db);
    armRowCapture(db, true, true);
    tx(db, () => {
      db.prepare("UPDATE comments SET body = 'After' WHERE id = 'c-1'").run();
      db.prepare("UPDATE issues SET title = title || '!'").run();
      db.prepare("DELETE FROM issues WHERE id = 'i-0005'").run();
    });
    const changes = takeRowChanges(db);
    armRowCapture(db, false);

    // Comment was updated first, followed by N - 1 surviving issues (i-0005 was deleted).
    expect(changes).toHaveLength(N);
    expect(changes[0]).toMatchObject({ entity: "comment", entityId: "c-1", created: false, fields: { body: "After" } });
    expect(changes[1]).toMatchObject({ entity: "issue", entityId: "i-0000", created: false, fields: { title: "Title 0!" } });
    expect(changes.find((c) => c.entityId === "i-0005")).toBeUndefined();
    expect(changes[changes.length - 1]!.entityId).toBe(`i-${String(N - 1).padStart(4, "0")}`);
  });
});

// ---------------------------------------------------------------------------
// 6. AutoSyncScheduler budget enforcement between survey and seedRepository
// ---------------------------------------------------------------------------

describe("AutoSyncScheduler budget guard on tail survey", () => {
  it("aborts before seedRepository commits when budget elapses and preserves tail survey progress", async () => {
    const ws = makeTempWorkspace("budget-guard");
    const { db, home } = ws;
    setConsent(home, REPO_ID, { auto: true });

    let clock = Date.parse("2026-09-10T12:00:00.000Z");
    let pageCalls = 0;

    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/capabilities")) {
        return new Response(
          JSON.stringify({
            protocol: { min: 1, max: 7 },
            maxBatchSize: 500,
            maxPullLimit: 5,
            defaultPullLimit: 5,
            maxSnapshotPageSize: 100,
            maxOpBytes: 512 * 1024,
            members: false,
          }),
        );
      }
      if (url.pathname.endsWith("/snapshot")) {
        return new Response(
          JSON.stringify({ code: "unavailable", message: "too large", detail: { maxSnapshotFoldOps: 2 }, maxSnapshotFoldOps: 2 }),
          { status: 503 },
        );
      }
      if (url.pathname.endsWith("/ops")) {
        pageCalls += 1;
        // Advance clock past startup's 2000ms budget as page 2 finishes!
        clock += 1_100;
        const id = `90000000-0000-4000-8000-${String(pageCalls).padStart(12, "0")}`;
        return new Response(
          JSON.stringify({
            epoch: 1,
            ops: [
              {
                opId: `op-${pageCalls}`,
                seq: pageCalls,
                entity: "issue",
                entityId: id,
                verb: "create",
                baseVersion: null,
                payload: { id, identifier: `REM-${pageCalls}`, title: `Rem ${pageCalls}`, status: "todo", kind: "task", createdAt: AT, updatedAt: AT },
                deviceId: "dev-r",
                actor: "alice",
                createdAt: AT,
                serverTs: 1700000000000 + pageCalls,
                schema: 40,
                protocol: 7,
              },
            ],
            nextCursor: pageCalls < 2 ? String(pageCalls) : "tail-done",
            hasMore: pageCalls < 2,
            serverHighWatermark: 2,
          }),
        );
      }
      return new Response(JSON.stringify({ code: "validation", message: "unexpected" }), { status: 400 });
    };

    const scheduler = new AutoSyncScheduler({ home, now: () => clock, random: () => 0, fetchImpl });
    const outcome = await scheduler.request({ db, repositoryId: REPO_ID }, "startup");

    expect(outcome.status).toBe("progressed");
    if (outcome.status === "progressed") expect(outcome.stoppedBy).toBe("timeout");
    // seedRepository did not run after budget elapsed, and tail survey progress was persisted.
    expect(db.prepare("SELECT value FROM meta WHERE key = 'sync_seed'").get()).toBeUndefined();
    const survey = db.prepare("SELECT json_extract(value, '$.operations') AS n FROM meta WHERE key = 'sync_tail_survey'").get() as { n: number };
    expect(survey.n).toBe(2);
  });
});
