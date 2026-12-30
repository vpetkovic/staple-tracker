/**
 * Regression tests for batched `countEffectivelyOpenByRole`, exact `mayOweOrphanEnds`
 * preflight, and linear-time `writeOrphanEnds` sweeps: semantic parity across every
 * orphan/concurrency edge case and bounded SQL query counts.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import {
  countEffectivelyOpenByRole,
  effectivelyOpen,
  effectivelyOpenOrchestrators,
  issueFacts,
} from "../src/core/telemetry/attempt-derive.js";
import { attemptsOfIssue, noteAttemptsSeededHere, transitionsOf } from "../src/core/telemetry/attempt-records.js";

function instrumentSql(db: DatabaseSync): { execs: number; txBegins: number; reset(): void } {
  const counter = {
    execs: 0,
    txBegins: 0,
    reset() {
      this.execs = 0;
      this.txBegins = 0;
    },
  };
  const origExec = db.exec.bind(db);
  db.exec = ((sql: string) => {
    counter.execs += 1;
    if (/^\s*BEGIN\b/i.test(sql)) counter.txBegins += 1;
    return origExec(sql);
  }) as typeof db.exec;
  const origPrepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    const s = origPrepare(sql);
    for (const method of ["run", "get", "all"] as const) {
      const orig = s[method].bind(s) as (...args: unknown[]) => unknown;
      Object.assign(s, {
        [method]: (...args: unknown[]) => {
          counter.execs += 1;
          return orig(...args);
        },
      });
    }
    return s;
  }) as typeof db.prepare;
  return counter;
}

/** Reference O(K) per-issue implementation of `countEffectivelyOpenByRole` for parity checks. */
function referenceCountByRole(db: DatabaseSync): { all: number; worker: number; orchestrator: number } {
  const issues = (db.prepare("SELECT DISTINCT issue_id AS id FROM attempts WHERE state <> 'ended'").all() as Array<{ id: string }>).map((row) => row.id);
  let worker = 0;
  let orchestrator = 0;
  for (const issueId of issues) {
    const facts = issueFacts(db, issueId);
    worker += effectivelyOpen(db, issueId, "read", facts).length;
    orchestrator += effectivelyOpenOrchestrators(db, issueId, facts).length;
  }
  return { all: worker + orchestrator, worker, orchestrator };
}

function seedAttempt(
  db: DatabaseSync,
  opts: {
    id: string;
    issueId: string;
    agent: string;
    role?: string | null;
    state?: "running" | "paused" | "ended";
    deviceId?: string | null;
    claimScope?: string;
    startedAt: string;
  },
): void {
  db.prepare(
    `INSERT INTO attempts (id, issue_id, agent, state, opened_by, started_at, device_id, claim_scope, estimate_at_start, provenance, missing, role)
     VALUES (?, ?, ?, ?, 'checkout', ?, ?, ?, '{"estimatedSeconds":null,"source":"none"}', 'recorded', '{}', ?)`,
  ).run(
    opts.id,
    opts.issueId,
    opts.agent,
    opts.state ?? "running",
    opts.startedAt,
    opts.deviceId ?? null,
    opts.claimScope ?? "local",
    opts.role ?? "worker",
  );
}

let home: string;
const prevHome = process.env.STAPLE_HOME;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "staple-orphan-perf-"));
  process.env.STAPLE_HOME = home;
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  if (prevHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = prevHome;
});

function makeStore(device: string | null = null, synced = false) {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  if (synced) {
    db.prepare(
      `INSERT OR REPLACE INTO sync_state (id, epoch, cursor, head_reached_cursor, last_sync_at)
       VALUES (1, 1, '10', '10', '2026-06-01T00:00:00.000Z')`,
    ).run();
    db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('service_orphan_end_reasons', ?)`).run(
      JSON.stringify(["claim_moved", "claim_cleared", "left_active", "superseded_by_merge", "issue_removed", "issue_resolved", "superseded_by_newer"]),
    );
  }
  const counter = instrumentSql(db);
  const store = new WorkspaceStore(db, "perf", "PRF");
  if (device !== null) store.journal.deviceIdentity = () => device;
  return { store, db, counter };
}

describe("countEffectivelyOpenByRole batched SQL parity and complexity", () => {
  it("matches the per-issue reference across every worker, contested, and orchestrator edge case", () => {
    const { store, db, counter } = makeStore();
    const mk = (title: string, status: string, checkoutAgent: string | null = null) => {
      const issue = store.createIssue({ title });
      db.prepare("UPDATE issues SET status = ?, checkout_agent = ? WHERE id = ?").run(status, checkoutAgent, issue.id);
      return issue.id;
    };

    // Create all issues first so later createIssue() calls don't sweep earlier seeded attempts.
    const i1 = mk("Healthy local", "in_progress", "a1");
    const i2 = mk("Healthy none", "in_progress", null);
    const i3 = mk("Superseded worker", "in_progress", "a3");
    const i4 = mk("Contested null claim", "in_progress", null);
    const i5 = mk("Contested third", "in_progress", "third");
    const i6 = mk("Contested inactive", "in_review", null);
    const i7 = mk("Same agent moved", "in_progress", "other");
    const i8 = mk("Claim cleared", "in_progress", null);
    const i10 = mk("Both lanes", "in_progress", "a10");
    const i11 = mk("Orch tie", "todo", null);
    const i12 = mk("Orch superseded by ended", "todo", null);
    const i13 = mk("Orch done", "done", null);
    const i14 = mk("Orch cancelled", "cancelled", null);
    const i16 = mk("Orch unknown status", "nonexistent_status", null);
    const i17 = mk("Future role", "in_progress", "a17");

    // 1. Healthy local worker
    seedAttempt(db, { id: "w-1", issueId: i1, agent: "a1", startedAt: "2026-06-01T00:01:00.000Z" });
    // 2. Healthy claim_scope=none worker with null checkout_agent
    seedAttempt(db, { id: "w-2", issueId: i2, agent: "a2", claimScope: "none", startedAt: "2026-06-01T00:02:00.000Z" });
    // 3. Duplicate open workers by same agent on active issue -> only 1 effectively open
    seedAttempt(db, { id: "w-3a", issueId: i3, agent: "a3", startedAt: "2026-06-01T00:03:00.000Z" });
    seedAttempt(db, { id: "w-3b", issueId: i3, agent: "a3", startedAt: "2026-06-01T00:04:00.000Z" });
    // 4. Contested worker on active issue with checkout_agent = null -> counts as 1
    seedAttempt(db, { id: "w-4a", issueId: i4, agent: "a4a", claimScope: "local", startedAt: "2026-06-01T00:05:00.000Z" });
    seedAttempt(db, { id: "w-4b", issueId: i4, agent: "a4b", claimScope: "local", startedAt: "2026-06-01T00:06:00.000Z" });
    // 5. Contested worker on active issue with checkout_agent = third party -> counts as 1
    seedAttempt(db, { id: "w-5a", issueId: i5, agent: "a5a", claimScope: "lease", startedAt: "2026-06-01T00:07:00.000Z" });
    seedAttempt(db, { id: "w-5b", issueId: i5, agent: "a5b", claimScope: "local", startedAt: "2026-06-01T00:08:00.000Z" });
    // 6. Contested worker on NON-active issue -> left_active wins, counts as 0
    seedAttempt(db, { id: "w-6a", issueId: i6, agent: "a6a", claimScope: "local", startedAt: "2026-06-01T00:09:00.000Z" });
    seedAttempt(db, { id: "w-6b", issueId: i6, agent: "a6b", claimScope: "local", startedAt: "2026-06-01T00:10:00.000Z" });
    // 7. Two open workers by SAME agent with claim_moved -> NOT contested, counts as 0
    seedAttempt(db, { id: "w-7a", issueId: i7, agent: "a7", claimScope: "local", startedAt: "2026-06-01T00:11:00.000Z" });
    seedAttempt(db, { id: "w-7b", issueId: i7, agent: "a7", claimScope: "local", startedAt: "2026-06-01T00:12:00.000Z" });
    // 8. Orphaned workers: claim_cleared, issue_removed
    seedAttempt(db, { id: "w-8", issueId: i8, agent: "a8", claimScope: "local", startedAt: "2026-06-01T00:13:00.000Z" });
    seedAttempt(db, { id: "w-9", issueId: "missing-issue", agent: "a9", startedAt: "2026-06-01T00:14:00.000Z" });
    // 9. Worker + orchestrator coexisting on same active issue
    seedAttempt(db, { id: "w-10", issueId: i10, agent: "a10", startedAt: "2026-06-01T00:15:00.000Z" });
    seedAttempt(db, { id: "o-10", issueId: i10, agent: "orch-1", role: "orchestrator", claimScope: "none", startedAt: "2026-06-01T00:15:00.000Z" });
    // 10. Orchestrator superseded by newer OPEN orchestrator (same timestamp, higher id wins)
    seedAttempt(db, { id: "o-11-a", issueId: i11, agent: "orch-2", role: "orchestrator", claimScope: "none", startedAt: "2026-06-01T00:16:00.000Z" });
    seedAttempt(db, { id: "o-11-b", issueId: i11, agent: "orch-2", role: "orchestrator", claimScope: "none", startedAt: "2026-06-01T00:16:00.000Z" });
    // 11. Orchestrator superseded by newer ENDED orchestrator -> counts as 0!
    seedAttempt(db, { id: "o-12-open", issueId: i12, agent: "orch-3", role: "orchestrator", claimScope: "none", startedAt: "2026-06-01T00:17:00.000Z" });
    seedAttempt(db, { id: "o-12-ended", issueId: i12, agent: "orch-3", role: "orchestrator", state: "ended", claimScope: "none", startedAt: "2026-06-01T00:18:00.000Z" });
    // 12. Orchestrator on done/cancelled/removed issues -> counts as 0
    seedAttempt(db, { id: "o-13", issueId: i13, agent: "orch-4", role: "orchestrator", claimScope: "none", startedAt: "2026-06-01T00:19:00.000Z" });
    seedAttempt(db, { id: "o-14", issueId: i14, agent: "orch-5", role: "orchestrator", claimScope: "none", startedAt: "2026-06-01T00:20:00.000Z" });
    seedAttempt(db, { id: "o-15", issueId: "gone-orch", agent: "orch-6", role: "orchestrator", claimScope: "none", startedAt: "2026-06-01T00:21:00.000Z" });
    // 13. Orchestrator on unknown status (NULL category) -> NOT resolved, still open!
    seedAttempt(db, { id: "o-16", issueId: i16, agent: "orch-7", role: "orchestrator", claimScope: "none", startedAt: "2026-06-01T00:22:00.000Z" });
    // 14. Worker with unknown future role -> treated as worker
    seedAttempt(db, { id: "w-17", issueId: i17, agent: "a17", role: "future_lane", startedAt: "2026-06-01T00:23:00.000Z" });

    const expected = referenceCountByRole(db);
    counter.reset();
    const actual = countEffectivelyOpenByRole(db);
    expect(actual).toEqual(expected);
    expect(actual).toEqual({ all: 10, worker: 7, orchestrator: 3 });
    expect(counter.execs).toBeLessThanOrEqual(2);
  });

  it("uses at most 1 SQL query when no orchestrator is open, regardless of open worker count", () => {
    const { store, db, counter } = makeStore();
    for (let i = 0; i < 80; i++) {
      const issue = store.createIssue({ title: `W-${i}` });
      db.prepare("UPDATE issues SET status = 'in_progress', checkout_agent = ? WHERE id = ?").run(`a-${i}`, issue.id);
      seedAttempt(db, { id: `w-${i}`, issueId: issue.id, agent: `a-${i}`, startedAt: `2026-06-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z` });
    }
    counter.reset();
    expect(countEffectivelyOpenByRole(db)).toEqual({ all: 80, worker: 80, orchestrator: 0 });
    expect(counter.execs).toBe(1);
  });
});

describe("mayOweOrphanEnds and writeOrphanEnds edge cases", () => {
  it("detects every worker and orchestrator orphan clause, including cross-device superseded_by_merge and ended orchestrator", () => {
    const { store, db } = makeStore("dev-local", true);
    const mk = (title: string, status: string, checkoutAgent: string | null = null) => {
      const issue = store.createIssue({ title });
      db.prepare("UPDATE issues SET status = ?, checkout_agent = ? WHERE id = ?").run(status, checkoutAgent, issue.id);
      return issue.id;
    };

    // Superseded by a newer FOREIGN open worker on the same active issue
    const mergedIssue = mk("Merged", "in_progress", "agent-m");
    seedAttempt(db, { id: "local-old", issueId: mergedIssue, agent: "agent-m", deviceId: "dev-local", startedAt: "2026-06-01T00:01:00.000Z" });
    seedAttempt(db, { id: "remote-new", issueId: mergedIssue, agent: "agent-m", deviceId: "dev-remote", startedAt: "2026-06-01T00:02:00.000Z" });
    expect(store.attempts().mayOweOrphanEnds()).toBe(true);
    store.journal.run(() => expect(store.attempts().writeOrphanEnds()).toBe(1));
    expect(attemptsOfIssue(db, mergedIssue).find((a) => a.id === "local-old")).toMatchObject({ state: "ended", endReason: "superseded_by_merge" });
    expect(attemptsOfIssue(db, mergedIssue).find((a) => a.id === "remote-new")).toMatchObject({ state: "running" });
    expect(store.attempts().mayOweOrphanEnds()).toBe(false);

    // Orchestrator superseded by a newer ENDED orchestrator (same agent)
    const orchIssue = mk("Orch", "todo", null);
    seedAttempt(db, { id: "orch-old", issueId: orchIssue, agent: "orch-a", role: "orchestrator", claimScope: "none", deviceId: "dev-local", startedAt: "2026-06-01T00:03:00.000Z" });
    seedAttempt(db, { id: "orch-ended", issueId: orchIssue, agent: "orch-a", role: "orchestrator", state: "ended", claimScope: "none", deviceId: "dev-remote", startedAt: "2026-06-01T00:04:00.000Z" });
    expect(store.attempts().mayOweOrphanEnds()).toBe(true);
    store.journal.run(() => expect(store.attempts().writeOrphanEnds()).toBe(1));
    expect(attemptsOfIssue(db, orchIssue).find((a) => a.id === "orch-old")).toMatchObject({ state: "ended", endReason: "superseded_by_newer" });
    expect(store.attempts().mayOweOrphanEnds()).toBe(false);
  });

  it("returns false for foreign orphans, behind-head sync state, open conflicts, unsupported service reasons, and malformed meta JSON", () => {
    const { store, db } = makeStore("dev-local", true);
    const issue = store.createIssue({ title: "Cases" });

    // Foreign orphan (todo issue, foreign device) -> not ours
    seedAttempt(db, { id: "foreign-1", issueId: issue.id, agent: "a1", deviceId: "dev-remote", startedAt: "2026-06-01T00:01:00.000Z" });
    expect(store.attempts().mayOweOrphanEnds()).toBe(false);

    // Local orphan blocked by open attempt.end conflict
    seedAttempt(db, { id: "local-1", issueId: issue.id, agent: "a2", deviceId: "dev-local", startedAt: "2026-06-01T00:02:00.000Z" });
    db.prepare(
      `INSERT INTO sync_conflicts (id, entity, entity_id, field, local_value, remote_value, detected_at)
       VALUES ('c-end', 'attempt', 'local-1', 'end', '{}', '{}', '2026-06-01T00:03:00.000Z')`,
    ).run();
    expect(store.attempts().mayOweOrphanEnds()).toBe(false);
    // Resolving the conflict makes it owed
    db.prepare("UPDATE sync_conflicts SET resolved_at = '2026-06-01T00:04:00.000Z' WHERE id = 'c-end'").run();
    expect(store.attempts().mayOweOrphanEnds()).toBe(true);

    // Behind-head sync state (including cursor=NULL with epoch>0 and non-null head_reached_cursor) -> not owed
    db.prepare("UPDATE sync_state SET cursor = NULL, epoch = 1, head_reached_cursor = '10' WHERE id = 1").run();
    expect(store.attempts().mayOweOrphanEnds()).toBe(false);
    db.prepare("UPDATE sync_state SET cursor = '10', head_reached_cursor = '9' WHERE id = 1").run();
    expect(store.attempts().mayOweOrphanEnds()).toBe(false);
    db.prepare("UPDATE sync_state SET cursor = '10', head_reached_cursor = '10' WHERE id = 1").run();
    expect(store.attempts().mayOweOrphanEnds()).toBe(true);

    // Malformed JSON in meta never throws
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('attempts_seeded_here', '{bad json')").run();
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('service_orphan_end_reasons', '{bad json')").run();
    expect(store.attempts().mayOweOrphanEnds()).toBe(true);

    // Deviceless attempt in synchronized workspace: only owed when listed in attempts_seeded_here
    db.prepare("DELETE FROM attempts WHERE id = 'local-1'").run();
    seedAttempt(db, { id: "deviceless-1", issueId: issue.id, agent: "a3", deviceId: null, startedAt: "2026-06-01T00:05:00.000Z" });
    expect(store.attempts().mayOweOrphanEnds()).toBe(false);
    db.prepare("DELETE FROM meta WHERE key = 'attempts_seeded_here'").run();
    noteAttemptsSeededHere(db, ["deviceless-1"]);
    expect(store.attempts().mayOweOrphanEnds()).toBe(true);
    store.journal.run(() => expect(store.attempts().writeOrphanEnds()).toBe(1));
    expect(store.attempts().mayOweOrphanEnds()).toBe(false);

    // Orchestrator orphan ignored when service does not settle orchestrator reasons
    const doneIssue = store.createIssue({ title: "Done" });
    db.prepare("UPDATE issues SET status = 'done' WHERE id = ?").run(doneIssue.id);
    seedAttempt(db, { id: "orch-no-svc", issueId: doneIssue.id, agent: "o1", role: "orchestrator", claimScope: "none", deviceId: "dev-local", startedAt: "2026-06-01T00:06:00.000Z" });
    expect(store.attempts().mayOweOrphanEnds()).toBe(false);
  });

  it("recomputes workspace concurrency accurately when writeOrphanEnds resolves a contested issue", () => {
    const { store, db } = makeStore("dev-local", true);
    const contested = store.createIssue({ title: "Contested" });
    db.prepare("UPDATE issues SET status = 'in_progress', checkout_agent = 'agent-c' WHERE id = ?").run(contested.id);
    // Two distinct agents with local claims on an active issue whose claim moved to agent-c:
    // before ending either, read-mode sees 1 contested open worker; ending the first resolves
    // the contest so the second is no longer effectively open in read-mode either.
    seedAttempt(db, { id: "c-1", issueId: contested.id, agent: "agent-a", deviceId: "dev-local", startedAt: "2026-06-01T00:01:00.000Z" });
    seedAttempt(db, { id: "c-2", issueId: contested.id, agent: "agent-b", deviceId: "dev-local", startedAt: "2026-06-01T00:02:00.000Z" });
    expect(countEffectivelyOpenByRole(db)).toEqual({ all: 1, worker: 1, orchestrator: 0 });
    store.journal.run(() => expect(store.attempts().writeOrphanEnds()).toBe(2));
    // Both transitions record openAttemptsInWorkspace: 1 (selfEnded=1 + 0 remaining effectively open)
    for (const id of ["c-1", "c-2"]) {
      const [tr] = transitionsOf(db, id);
      expect(tr!.concurrency).toMatchObject({ openAttemptsInWorkspace: 1, openAttemptsInWorkspaceByRole: { worker: 1, orchestrator: 0 } });
    }
    expect(countEffectivelyOpenByRole(db)).toEqual({ all: 0, worker: 0, orchestrator: 0 });
  });

  it("prevents O(K^2) SQL explosion on orphan sweeps and keeps healthy-open writes at 1 transaction", () => {
    const { store, db, counter } = makeStore("dev-local", true);
    const ids: string[] = [];
    db.exec("BEGIN");
    for (let i = 0; i < 100; i++) {
      const id = `iss-${i}`;
      ids.push(id);
      db.prepare(
        `INSERT INTO issues (id, identifier, title, normalized_title, status, priority, kind, created_at, updated_at, checkout_agent)
         VALUES (?, ?, ?, ?, 'in_progress', 'medium', 'task', '2026-06-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z', ?)`,
      ).run(id, `PRF-${i + 1}`, `T ${i}`, `t ${i}`, `agent-${i}`);
      seedAttempt(db, {
        id: `att-${i}`,
        issueId: id,
        agent: `agent-${i}`,
        deviceId: "dev-local",
        startedAt: new Date(Date.parse("2026-06-01T00:00:00.000Z") + i * 1000).toISOString(),
      });
    }
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('next_issue_number', '101')").run();
    db.exec("COMMIT");

    // Healthy open attempts: single createIssue uses 1 transaction and O(1) SQL execs (no per-attempt queries)
    counter.reset();
    store.createIssue({ title: "Healthy write" });
    expect(counter.txBegins).toBe(1);
    expect(counter.execs).toBeLessThan(50);

    // Orphan all 100 attempts (move issues to todo): sweep must stay O(K), not O(K^2)
    db.prepare("UPDATE issues SET status = 'todo', checkout_agent = NULL WHERE id LIKE 'iss-%'").run();
    counter.reset();
    store.createIssue({ title: "Sweep 100 orphans" });
    expect(counter.txBegins).toBe(2);
    // Linear (~6-10 SQL ops per orphan = ~700), vs O(K^2) (~15,000+) before the fix
    expect(counter.execs).toBeLessThan(1_200);
    expect((db.prepare("SELECT COUNT(*) AS n FROM attempts WHERE state <> 'ended'").get() as { n: number }).n).toBe(0);
  });
});
