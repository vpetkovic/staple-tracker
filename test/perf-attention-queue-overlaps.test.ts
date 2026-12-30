import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { personRule, workspaceAttention } from "../src/core/attention.js";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import {
  detectObservedOverlaps,
  firstObservedOverlaps,
  inboxOverlaps,
  listWorkspaceOverlaps,
  pairKeyOf,
  pathsOverlap,
  predictOverlap,
  predictOverlaps,
  recordOverlapDecision,
} from "../src/core/coordination/overlap.js";
import { milestoneWork, pageRelations } from "../src/core/coordination/page-relations.js";
import { standingFromMemory } from "../src/core/coordination/standing.js";
import { openDb } from "../src/core/db.js";
import { insertEvent } from "../src/core/event-log.js";
import { writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { stagesReached } from "../src/core/flow-attention.js";
import { recordOutcome } from "../src/core/flow-outcomes.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { Hub } from "../src/core/hub.js";
import { describeSchema } from "../src/core/migrations/runner.js";
import { WORKSPACE_TARGET } from "../src/core/migrations/workspace/index.js";
import { writeStoredRepositoryId } from "../src/core/repo-identity.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { bumpSource, editSource, producerFact, producerFacts } from "../src/core/sources.js";
import { WorkspaceStore } from "../src/core/store.js";
import { buildAndReview, withStage } from "./flow-fixtures.js";

const sharedHome = process.env.STAPLE_HOME;
let home: string;
const stores: WorkspaceStore[] = [];

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "staple-perf-regression-"));
  process.env.STAPLE_HOME = home;
  Hub.open().close();
});

afterEach(() => {
  for (const store of stores.splice(0)) store.db.close();
});

afterAll(() => {
  if (sharedHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = sharedHome;
  rmSync(home, { recursive: true, force: true });
});

function makeStore(slug = "perf"): WorkspaceStore {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  writeStoredRepositoryId(db, randomUUID());
  const store = new WorkspaceStore(db, slug, "PRF");
  store.setSetting("labs.coordination", true, "vp", { via: "cli" });
  stores.push(store);
  return store;
}

function countSql<T>(fn: () => T): { result: T; count: number } {
  fn(); // warm compiled statement cache
  const proto = StatementSync.prototype as unknown as Record<"all" | "get" | "run", (...args: unknown[]) => unknown>;
  const orig = { all: proto.all, get: proto.get, run: proto.run };
  let count = 0;
  proto.all = function (this: unknown, ...args) { count++; return orig.all.apply(this, args); };
  proto.get = function (this: unknown, ...args) { count++; return orig.get.apply(this, args); };
  proto.run = function (this: unknown, ...args) { count++; return orig.run.apply(this, args); };
  try {
    return { result: fn(), count };
  } finally {
    Object.assign(proto, orig);
  }
}

describe("overlap inverted index and batch parity", () => {
  it("matches brute-force pairwise oracle across exact paths, directory prefixes, wildcards and pattern-vs-pattern", () => {
    const store = makeStore();
    const specs: Array<{ title: string; paths: string[] }> = [
      { title: "exact-a", paths: ["src/a.ts", "src/sub/b.ts"] },
      { title: "exact-b", paths: ["src/a.ts", "docs/readme.md"] },
      { title: "dir-slash", paths: ["dir/"] },
      { title: "dir-similar", paths: ["directory/file.ts", "dir"] },
      { title: "dir-inside", paths: ["dir/nested/x.ts"] },
      { title: "glob-star", paths: ["src/*.ts"] },
      { title: "glob-qmark", paths: ["src/?.ts"] },
      { title: "glob-doublestar", paths: ["src/**"] },
      { title: "glob-leading-wildcard", paths: ["**/models/*.ts"] },
      { title: "pkg-model", paths: ["packages/core/models/user.ts"] },
      { title: "pattern-overlap-1", paths: ["src/**/a*.ts"] },
      { title: "pattern-overlap-2", paths: ["src/x/*b.ts", "packages/**/item.*"] },
      { title: "edge-bare-dir-doublestar", paths: ["a/b/**"] },
      { title: "edge-bare-dir-exact", paths: ["a/b"] },
      { title: "disjoint", paths: ["unrelated/only.txt"] },
    ];

    const issues = specs.map((spec, idx) => {
      const issue = store.createIssue({ title: spec.title, paths: spec.paths });
      return store.checkoutIssue(issue.id, `agent-${idx}`);
    });

    // Brute-force oracle over specs
    const expectedPairs: Array<[string, string, string[]]> = [];
    for (let i = 0; i < issues.length; i++) {
      for (let j = i + 1; j < issues.length; j++) {
        const files = new Set<string>();
        for (const pa of specs[i]!.paths) {
          for (const pb of specs[j]!.paths) {
            if (!pathsOverlap(pa, pb)) continue;
            if (!/[*?]|\/$/.test(pa)) files.add(pa);
            else if (!/[*?]|\/$/.test(pb)) files.add(pb);
            else { files.add(pa); files.add(pb); }
          }
        }
        if (files.size) {
          expectedPairs.push([issues[i]!.id, issues[j]!.id, [...files].sort()]);
        }
      }
    }

    const scan = listWorkspaceOverlaps(store, { home });
    const actualPairs = scan.overlaps.map(p => [p.issue.issueId, p.other.issueId, p.files]);
    expect(actualPairs).toEqual(expectedPairs);

    // Every pairKey matches pairKeyOf symmetrically
    for (const pair of scan.overlaps) {
      expect(pair.pairKey).toBe(pairKeyOf(
        pair.other.repositoryId, pair.other.issueId,
        pair.issue.repositoryId, pair.issue.issueId,
        [...pair.files].reverse(),
      ));
    }

    // firstObservedOverlaps matches detectObservedOverlaps(issue).overlaps[0] for every issue
    const firstMap = firstObservedOverlaps(store, issues.map(i => i.id), { home });
    for (const issue of issues) {
      const single = detectObservedOverlaps(store, issue, { home }).overlaps[0];
      expect(firstMap.get(issue.id)).toEqual(single);
    }

    // Suppressing one pair via Proceed hides it from both workspace scan and firstObservedOverlaps
    const first = scan.overlaps[0]!;
    recordOverlapDecision(store, {
      issueId: first.issue.issueId,
      otherRepositoryId: first.other.repositoryId,
      otherIssueId: first.other.issueId,
      otherIdentifier: first.other.identifier,
      files: first.files,
      decision: "proceed",
      actor: "vp",
      person: { via: "cli" },
    });
    const afterProceed = listWorkspaceOverlaps(store, { home });
    expect(afterProceed.overlaps.some(p => p.pairKey === first.pairKey)).toBe(false);
    expect(afterProceed.overlaps).toHaveLength(scan.overlaps.length - 1);
  });

  it("batches predictOverlaps identically to individual predictOverlap calls", () => {
    const store = makeStore();
    store.setSetting("queue.overlapPolicy", "hold", "vp", { via: "cli" });
    store.checkoutIssue(store.createIssue({ title: "Active 1", paths: ["src/auth/**"] }).id, "bot-1");
    store.checkoutIssue(store.createIssue({ title: "Active 2", paths: ["lib/util.ts"] }).id, "bot-2");

    const c1 = store.createIssue({ title: "Cand match glob", paths: ["src/auth/login.ts"] });
    const c2 = store.createIssue({ title: "Cand match exact", paths: ["lib/util.ts", "lib/other.ts"] });
    const c3 = store.createIssue({ title: "Cand clean", paths: ["docs/notes.md"] });
    const c4 = store.createIssue({ title: "Cand empty" });
    const c5 = store.createIssue({ title: "Cand worklog" });
    writeCheckpoint(store, c5.id, { filesTouched: "lib/util.ts" }, "bot-3");
    const candidates = [c1, c2, c3, c4, c5];

    const batched = predictOverlaps(store, candidates, { home });
    for (const c of candidates) {
      expect(batched.get(c.id)).toEqual(predictOverlap(store, c, { home }));
    }
    expect(batched.get(c1.id)?.held).toBe(true);
    expect(batched.get(c2.id)?.held).toBe(true);
    expect(batched.get(c3.id)?.held).toBe(false);
    expect(batched.get(c4.id)?.predictionSkipped).toBe("no_declared_paths_or_branch");
    expect(batched.get(c5.id)?.held).toBe(true);
  });
});

describe("attention, queue, standing, and flow-attention batching and scaling", () => {
  it("keeps schema version unchanged at 41", () => {
    const store = makeStore();
    expect(describeSchema(store.db, WORKSPACE_TARGET).current).toBe(41);
  });

  it("classifies resubmitted vs fresh pending gates accurately in one batched query", () => {
    const store = makeStore();
    const gatedEpic = (title: string) => {
      const epic = store.createIssue({ title, kind: "epic" });
      store.createIssue({ title: `${title} child`, parent: epic.id });
      return epic;
    };
    const fresh = gatedEpic("Fresh gate");
    store.gateIssue(fresh.id, { owner: "vp" }, "bot-1");

    const resub = gatedEpic("Resubmitted gate");
    store.gateIssue(resub.id, { owner: "vp" }, "bot-1");
    store.requestChanges(resub.id, { comment: "fix tests", person: { via: "cli" } }, "vp");
    store.gateIssue(resub.id, { owner: "vp" }, "bot-1");

    const approvedThenNew = gatedEpic("Approved then re-gated");
    store.gateIssue(approvedThenNew.id, { owner: "vp" }, "bot-1");
    store.approveGate(approvedThenNew.id, { person: { via: "cli" } }, "vp");
    store.gateIssue(approvedThenNew.id, { owner: "vp" }, "bot-1");

    const rows = workspaceAttention(store, store.slug, { home });
    expect(rows.filter(r => r.kind === "gate_pending").map(r => r.ref).sort())
      .toEqual([fresh.identifier, approvedThenNew.identifier].sort());
    expect(rows.filter(r => r.kind === "gate_resubmitted").map(r => r.ref))
      .toEqual([resub.identifier]);
  });

  it("preserves exact personRule semantics across all evidence tiers", () => {
    const store = makeStore();
    const gated = store.createIssue({ title: "Gated", kind: "epic" });
    store.createIssue({ title: "Gated child", parent: gated.id });
    store.gateIssue(gated.id, { owner: "ReviewerOne" }, "bot-1");
    const held = store.createIssue({ title: "Held" });
    store.checkoutIssue(held.id, "ClaimBot");
    const commented = store.createIssue({ title: "Commented" });
    store.addComment(commented.id, "auto comment", "CommentBot", "agent");
    store.addComment(commented.id, "human comment", "HumanCommenter", "user");

    const isPerson = personRule(store, home);
    expect(isPerson("reviewerone")).toBe(true);
    expect(isPerson("claimbot")).toBe(false);
    expect(isPerson("CommentBot")).toBe(false);
    expect(isPerson("HumanCommenter")).toBe(true);
    expect(isPerson("UnknownPerson")).toBe(true);
  });

  it("batches producerFacts, standingFromMemory, and pageRelations in constant SQL statements", () => {
    const build = (n: number) => {
      const store = makeStore(`stand-${n}`);
      store.addKind({ id: "milestone", label: "Milestone" });
      const ms = store.createIssue({ title: "Goal", kind: "milestone" });
      for (let i = 0; i < n; i++) {
        const prod = store.createIssue({ title: `Prod ${i}` });
        if (i % 3 === 0) {
          editSource(store, prod.id, { action: "agree", definition: { kind: "manual", name: `M${i}` } }, "vp");
          bumpSource(store, prod.id, "v1", "vp");
        } else if (i % 3 === 1) {
          editSource(store, prod.id, { action: "agree", definition: { kind: "outcome", name: `O${i}` } }, "vp");
          store.updateIssue(prod.id, { status: "done" }, "vp");
        } else {
          editSource(store, prod.id, { action: "set", definition: { kind: "manual", name: `P${i}` } }, "vp");
          store.journaled(() => insertEvent(store.db, { issueId: prod.id, actor: "vp", kind: "source_revised", payload: { number: 1, note: "ev" } }));
        }
        const cons = store.createIssue({ title: `Cons ${i}` });
        store.relation("set", { producer: prod.identifier, consumer: cons.id, type: "contract" });
        store.milestones().addMember(ms.id, prod.id, {}, "vp");
        store.milestones().addMember(ms.id, cons.id, {}, "vp");
      }
      return store;
    };

    const s5 = build(5);
    const s25 = build(25);

    // Exact parity between batched producerFacts and single producerFact
    const allIds = (s5.db.prepare("SELECT id FROM issues").all() as Array<{ id: string }>).map(r => r.id);
    const batched = producerFacts(s5.db, allIds);
    for (const id of allIds) {
      expect(batched.get(id) ?? null).toEqual(producerFact(s5.db, id));
    }

    const st5 = countSql(() => standingFromMemory(s5, { consumers: "local" }, { home }));
    const st25 = countSql(() => standingFromMemory(s25, { consumers: "local" }, { home }));
    expect(st25.result.input.sources.size).toBe(25);
    expect(st25.count).toBe(st5.count);

    const w5 = milestoneWork([s5]);
    const w25 = milestoneWork([s25]);
    const pr5 = countSql(() => pageRelations(s5, new Map(), w5));
    const pr25 = countSql(() => pageRelations(s25, new Map(), w25));
    expect(pr25.result.producers.size).toBe(25);
    expect(pr25.count).toBe(pr5.count);
  });

  it("keeps workspaceAttention, effectiveQueue, and inboxOverlaps SQL counts constant as scale grows", () => {
    const build = (n: number) => {
      const store = makeStore(`scale-${n}`);
      for (let i = 0; i < n; i++) {
        const active = store.createIssue({ title: `Active ${i}`, paths: [`src/mod-${i % 3}/a.ts`] });
        store.checkoutIssue(active.id, `bot-${i % 4}`);
        const cand = store.createIssue({ title: `Cand ${i}`, paths: [`src/mod-${i % 3}/a.ts`] });
        store.queue().enqueue(cand.id);
        const finding = store.createIssue({ title: `Finding ${i}`, priority: "high", foundIn: active.id });
        store.addComment(finding.id, "branch discussion note", "bot-1", "agent");
        const gated = store.createIssue({ title: `Gated ${i}`, kind: "epic" });
        store.createIssue({ title: `Gated child ${i}`, parent: gated.id });
        store.gateIssue(gated.id, { owner: "vp" }, "bot-1");
        if (i % 2 === 0) {
          store.requestChanges(gated.id, { comment: "rework", person: { via: "cli" } }, "vp");
          store.gateIssue(gated.id, { owner: "vp" }, "bot-1");
        }
      }
      store.setSetting("queue.overlapPolicy", "hold", "vp", { via: "cli" });
      return store;
    };

    const small = build(4);
    const larger = build(20);

    const eqS = countSql(() => small.queue().effectiveQueue());
    const eqL = countSql(() => larger.queue().effectiveQueue());
    expect(eqL.count).toBe(eqS.count);

    const iovS = countSql(() => inboxOverlaps(small, { home }));
    const iovL = countSql(() => inboxOverlaps(larger, { home }));
    expect(iovL.count).toBe(iovS.count);

    const attS = countSql(() => workspaceAttention(small, small.slug, { home }));
    const attL = countSql(() => workspaceAttention(larger, larger.slug, { home }));
    expect(attL.count).toBe(attS.count);
  });

  it("wraps standalone stagesReached in readScope so SQL count does not grow with waiting tickets", async () => {
    const store = makeStore("flow-scale");
    const SAM: FlowActor = { actor: "vp", person: { via: "cli" } };
    const flowDef = withStage("approval", {
      gates: [{ kind: "person-decision", fields: {} }],
    }, { ...buildAndReview, fields: { ...buildAndReview.fields, roundCap: 1 } });
    const copy = (writeFlows(store, { action: "duplicate", flow: "staple-default" }, SAM) as any).flow;
    const drafted = (writeFlows(store, { action: "draft", flow: copy.id, stored: serializeFlow(flowDef), baseRevision: copy.revision }, SAM) as any).flow;
    writeFlows(store, { action: "publish", flow: copy.id, note: "Perf", baseRevision: drafted.revision, scope: "workspace" }, SAM);

    let seq = 0;
    const addWaiting = async (n: number) => {
      for (let i = 0; i < n; i++) {
        const issue = store.createIssue({ title: `Wait ${seq++}` });
        store.checkoutIssue(issue.id, "bot");
        writeCheckpoint(store, issue.id, { done: "built", next: "review", filesTouched: "a.ts" }, "bot");
        for (const outcome of ["done", "pass"]) await recordOutcome(store, issue.id, { outcome }, { actor: "bot" });
      }
    };

    await addWaiting(2);
    const two = countSql(() => stagesReached(store));
    expect(two.result.size).toBe(2);

    await addWaiting(10);
    const twelve = countSql(() => stagesReached(store));
    expect(twelve.result.size).toBe(12);
    expect(twelve.count).toBe(two.count);
  });
});
