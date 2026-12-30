import { StatementSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { readWorkspaceRows } from "../src/core/analytics/rows.js";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { attemptsWhere } from "../src/core/telemetry/attempt-records.js";
import { batchEffortsForAttempts, issueEffort } from "../src/core/telemetry/effort.js";
import type { IssueFacts } from "../src/core/telemetry/attempt-derive.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const PERSON = { person: { via: "plan_view" } } as const;
const AS_OF = "2026-04-25T12:00:00.000Z";

function countStatements<T>(fn: () => T): { count: number; result: T } {
  const spies = (["get", "all", "run", "iterate"] as const).map((method) => vi.spyOn(StatementSync.prototype, method));
  try {
    const result = fn();
    return { count: spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0), result };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

function buildTimingWorld(taskCount: number) {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  const store = new WorkspaceStore(db, "perf", "PRF");
  const baseMs = Date.parse("2026-03-01T09:00:00.000Z");
  const iso = (sec: number) => new Date(baseMs + sec * 1000).toISOString();

  const insertIssue = db.prepare(`
    INSERT INTO issues (
      id, identifier, title, normalized_title, status, status_version, priority,
      parent_id, depth, labels, origin_kind, checkout_agent, checkout_at,
      started_at, completed_at, created_at, updated_at, estimated_seconds, kind
    ) VALUES (?, ?, ?, ?, ?, 1, 'medium', ?, ?, '[]', 'manual', ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertEvent = db.prepare("INSERT INTO events (kind, issue_id, actor, payload, created_at) VALUES (?, ?, ?, ?, ?)");
  const insertAttempt = db.prepare(`
    INSERT INTO attempts (
      id, issue_id, agent, state, outcome, end_reason, end_detection, ended_by, opened_by,
      started_at, ended_at, ended_at_source, device_id, claim_scope, harness, estimate_at_start, provenance, missing, role
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'checkout', ?, ?, ?, 'dev-1', 'local', ?, ?, 'recorded', '{}', ?)
  `);
  const insertTransition = db.prepare(
    "INSERT INTO attempt_transitions (id, attempt_id, kind, at, actor, detail, concurrency) VALUES (?, ?, ?, ?, ?, '{}', '{}')",
  );
  const insertComment = db.prepare(
    "INSERT INTO comments (id, issue_id, author, author_type, body, deleted_at, retracted_by, created_at) VALUES (?, ?, ?, 'agent', ?, ?, ?, ?)",
  );
  const insertDoc = db.prepare("INSERT INTO documents (issue_id, key, current_revision, title, updated_at) VALUES (?, ?, 1, ?, ?)");
  const insertDocRev = db.prepare(
    "INSERT INTO document_revisions (issue_id, key, revision, body, author, change_summary, created_at) VALUES (?, ?, 1, ?, ?, 'init', ?)",
  );
  const insertRelation = db.prepare("INSERT INTO relations (blocker_id, blocked_id, type, created_by, created_at) VALUES (?, ?, 'blocks', 'vp', ?)");
  const insertConflict = db.prepare(`
    INSERT INTO sync_conflicts (
      id, entity, entity_id, field, local_value, remote_value,
      local_device_id, remote_device_id, detected_at
    ) VALUES (?, 'attempt', ?, 'end', '{}', '{}', 'dev-1', 'dev-2', ?)
  `);

  const epicId = "epic-1";
  insertIssue.run(epicId, "PRF-1", "Epic", "epic", "in_progress", null, 0, null, null, iso(0), null, iso(0), iso(0), 7200, "epic");
  insertEvent.run("issue_created", epicId, "vp", JSON.stringify({ status: "in_progress" }), iso(0));

  const taskIds: string[] = [];
  for (let i = 0; i < taskCount; i++) {
    const id = `t-${i}`;
    const ident = `PRF-${i + 2}`;
    const isDone = i < taskCount - 2;
    const isOpenClaimed = i === taskCount - 2;
    const status = isDone ? "done" : "in_progress";
    const t0 = i * 3600;
    const tStart = t0 + 60;
    const tEnd = tStart + 1800;
    insertIssue.run(
      id,
      ident,
      `Task ${i}`,
      `task ${i}`,
      status,
      epicId,
      1,
      isOpenClaimed ? "worker-a" : null,
      isOpenClaimed ? iso(tStart) : null,
      iso(tStart),
      isDone ? iso(tEnd) : null,
      iso(t0),
      iso(isDone ? tEnd : tStart),
      1800,
      "task",
    );
    taskIds.push(id);
    insertEvent.run("issue_created", id, "vp", JSON.stringify({ status: "todo" }), iso(t0));
    insertEvent.run("issue_updated", id, "worker-a", JSON.stringify({ status: { from: "todo", to: "in_progress" } }), iso(tStart));
    if (isDone) insertEvent.run("issue_updated", id, "worker-a", JSON.stringify({ status: { from: "in_progress", to: "done" } }), iso(tEnd));

    const attId = `att-${i}`;
    const harness = JSON.stringify({ name: "codex", version: "1.0", sessionRef: `s-${i}`, model: "gpt-5", provenance: "self_reported" });
    const est = JSON.stringify({ estimatedSeconds: 1800, source: "own" });
    insertAttempt.run(
      attId,
      id,
      "worker-a",
      isDone ? "ended" : "running",
      isDone ? "completed" : null,
      null,
      isDone ? "reported" : null,
      isDone ? "worker-a" : null,
      iso(tStart),
      isDone ? iso(tEnd) : null,
      isDone ? "reported" : null,
      harness,
      est,
      "worker",
    );
    insertTransition.run(`tr-${i}-0`, attId, "attempt_started", iso(tStart), "worker-a");
    if (i % 2 === 0) {
      insertTransition.run(`tr-${i}-1`, attId, "attempt_paused", iso(tStart + 300), "worker-a");
      insertTransition.run(`tr-${i}-2`, attId, "attempt_resumed", iso(tStart + 420), "worker-a");
    }
    if (isDone) insertTransition.run(`tr-${i}-3`, attId, "attempt_ended", iso(tEnd), "worker-a");

    // Retracted comment (must still count as work evidence), deleted comment (must not), and doc revision
    if (i === 0) {
      insertComment.run(`c-ret-${i}`, id, "worker-a", "retracted", iso(tStart + 500), "vp", iso(tStart + 500));
      insertComment.run(`c-del-${i}`, id, "worker-a", "deleted", iso(tStart + 900), null, iso(tStart + 900));
      insertConflict.run(`conf-${i}`, attId, iso(tEnd));
    }
    if (i % 3 === 0) {
      insertDoc.run(id, "notes", "notes", iso(tStart + 600));
      insertDocRev.run(id, "notes", "body", "worker-a", iso(tStart + 600));
    }
    // Blocker relation + blockers_changed event
    if (i > 0 && i % 4 === 0) {
      const blocker = `t-${i - 1}`;
      insertRelation.run(blocker, id, iso(t0));
      insertEvent.run("blockers_changed", id, "vp", JSON.stringify({ blockedByIds: [blocker] }), iso(t0));
    }
    // Orchestrator attempt on epic/task
    if (i === 1 || i === 3) {
      const orchId = `orch-${i}`;
      insertAttempt.run(
        orchId,
        id,
        "orch-1",
        isDone ? "ended" : "running",
        isDone ? "completed" : null,
        null,
        isDone ? "reported" : null,
        isDone ? "orch-1" : null,
        iso(tStart),
        isDone ? iso(tEnd) : null,
        isDone ? "reported" : null,
        harness,
        est,
        "orchestrator",
      );
      insertTransition.run(`tr-o-${i}`, orchId, "attempt_started", iso(tStart), "orch-1");
    }
  }

  return { db, store, epicId, taskIds };
}

describe("batched reads: constant SQL statements and semantic equivalence", () => {
  it("keeps timingFor / timingQuality / calibration SQL counts O(1) as issues grow and matches single-issue reads", () => {
    const small = buildTimingWorld(6);
    const large = buildTimingWorld(30);
    try {
      const qSmall = countStatements(() => small.store.timingQuality({}, AS_OF));
      const qLarge = countStatements(() => large.store.timingQuality({}, AS_OF));
      expect(qLarge.count).toBe(qSmall.count);
      expect(qLarge.count).toBeLessThanOrEqual(25);

      const cSmall = countStatements(() => small.store.calibration({}, AS_OF));
      const cLarge = countStatements(() => large.store.calibration({}, AS_OF));
      expect(cLarge.count).toBe(cSmall.count);
      expect(cLarge.count).toBeLessThanOrEqual(20);

      // Exact equivalence: batched timingFor(all) === single-issue timingFor([id]) for every task
      const batched = large.store.timingFor(large.taskIds, AS_OF);
      for (const id of large.taskIds) {
        const single = large.store.timingFor([id], AS_OF).get(id)!;
        expect(batched.get(id)).toEqual(single);
      }
      // Verify open sync_conflict on attempt end marks t-0 as contested
      expect(batched.get("t-0")!.quality.work.inputs).toContain("contested");
    } finally {
      small.db.close();
      large.db.close();
    }
  });

  it("keeps readWorkspaceRows SQL count O(1) and matches per-issue issueEffort exactly", () => {
    const small = buildTimingWorld(6);
    const large = buildTimingWorld(30);
    try {
      const rSmall = countStatements(() => readWorkspaceRows(small.db, { slug: "perf", prefix: "PRF" }));
      const rLarge = countStatements(() => readWorkspaceRows(large.db, { slug: "perf", prefix: "PRF" }));
      expect(rLarge.count).toBe(rSmall.count);
      expect(rLarge.count).toBeLessThanOrEqual(20);

      // Compare batchEffortsForAttempts against single-issue issueEffort on every task
      const factsByIssue = new Map<string, IssueFacts>();
      for (const row of large.db
        .prepare("SELECT i.id, i.checkout_agent, s.category, i.completed_at, i.cancelled_at FROM issues i LEFT JOIN workspace_statuses s ON s.id = i.status")
        .all() as Array<{ id: string; checkout_agent: string | null; category: string | null; completed_at: string | null; cancelled_at: string | null }>) {
        factsByIssue.set(row.id, {
          exists: true,
          active: row.category === "active",
          checkoutAgent: row.checkout_agent,
          category: row.category,
          completedAt: row.completed_at,
          cancelledAt: row.cancelled_at,
        });
      }
      const fetched = attemptsWhere(large.db, "1=1");
      const batch = batchEffortsForAttempts(large.db, fetched.attempts, fetched.transitions, factsByIssue);
      for (const id of large.taskIds) {
        expect(batch.effortByIssue.get(id)).toEqual(issueEffort(large.db, id));
      }
    } finally {
      small.db.close();
      large.db.close();
    }
  });

  it("keeps cold plan.view() SQL count O(1) as plan records grow and matches detail() fields", () => {
    const makePlan = (count: number) => {
      const db = openDb(":memory:");
      migrateWorkspace(db);
      const store = new WorkspaceStore(db, "perf", "PRF");
      const plan = store.plan();
      plan.clock = () => new Date(AS_OF);
      plan.upgradeRecords();
      const [now] = plan.view().horizons.map((h) => h.id);
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        const maturity = i % 3 === 0 ? "raw" : i % 3 === 1 ? "exploring" : "shaped";
        const idea = plan.capture(
          { title: `Idea ${i}`, maturity, brief: `Brief line ${i}\nMore`, plan: READY_PLAN, ...(maturity === "shaped" ? { horizon: now } : {}) },
          "vp",
          PERSON,
        );
        ids.push(idea.id);
      }
      return { db, store, plan, ids };
    };

    const small = makePlan(5);
    const large = makePlan(25);
    try {
      const coldView = (w: ReturnType<typeof makePlan>) => {
        (w.plan as unknown as { viewMemo: unknown }).viewMemo = null;
        return countStatements(() => w.plan.view());
      };
      const vSmall = coldView(small);
      const vLarge = coldView(large);
      expect(vLarge.count).toBe(vSmall.count);
      expect(vLarge.count).toBeLessThanOrEqual(40);

      // Verify bulk-read IdeaView matches detail() on every record
      for (const id of small.ids) {
        const view = vSmall.result.ideas.find((i) => i.id === id)!;
        const detail = small.plan.detail(id);
        expect(view.briefLine).toBe(`Brief line ${small.ids.indexOf(id)}`);
        expect(view.completeness).toEqual(detail.completeness);
        expect(view.planIncomplete).toEqual(detail.missingForShaped);
        expect(view.openQuestions).toBe(detail.questions.filter((q) => !q.resolved).length);
      }
    } finally {
      small.db.close();
      large.db.close();
    }
  });
});
