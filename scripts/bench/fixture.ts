/**
 * Deterministic synthetic workspace & multi-workspace hub fixture generator for
 * performance benchmarks. Always writes into a fresh `os.tmpdir()` directory
 * and sets `STAPLE_HOME` to that directory so live user data is never touched.
 */
import "../../src/quiet-sqlite-warning.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../../src/core/hub.js";
import { initWorkspace } from "../../src/core/workspace.js";
import type { IssuePriority, IssueStatus } from "../../src/core/types.js";

export interface BenchWorkspaceInfo {
  slug: string;
  prefix: string;
  dbPath: string;
  issueCount: number;
}

export interface BenchFixture {
  root: string;
  home: string;
  primary: BenchWorkspaceInfo;
  workspaces: BenchWorkspaceInfo[];
  /** Primary workspace issue with blockers, cross-blockers, comments, and documents. */
  hotIssueRef: string;
  hotIssueId: string;
  /** Primary workspace issue carrying 100 comments to stress ActivityTab. */
  commentHeavyRef: string;
  commentHeavyId: string;
  /** 25 open task refs in primary workspace for batch mutation benchmarks. */
  batchRefs: string[];
  cleanup: () => void;
}

const PRIORITIES: readonly IssuePriority[] = ["critical", "high", "medium", "low"];
const ASSIGNEES = ["alice", "bob", "carol", "agent-1", "agent-2", null] as const;
const LABELS = ["backend", "frontend", "perf", "sqlite", "cli", "ui", "sync", "docs"] as const;

function pick<T>(items: readonly T[], idx: number): T {
  return items[idx % items.length]!;
}

/**
 * Populate one workspace deterministically.
 * `epics * tasksPerEpic` total issues (including epics), plus milestones,
 * dependencies, queue entries, comments, documents, plan ideas, and runs.
 */
function populateWorkspace(
  slug: string,
  options: {
    epics: number;
    childrenPerEpic: number;
    grandchildrenPerChild: number;
    milestones: number;
    queueCount: number;
    ideas: number;
    runs: number;
    heavyCommentTarget?: boolean;
  },
): {
  info: BenchWorkspaceInfo;
  allIds: string[];
  allRefs: string[];
  hotIssueId: string;
  hotIssueRef: string;
  commentHeavyId: string;
  commentHeavyRef: string;
  batchRefs: string[];
} {
  const opened = initWorkspace({ global: true, slug });
  const store = opened.store;
  const epicIds: string[] = [];
  const leafIds: string[] = [];
  const leafRefs: string[] = [];
  const allIds: string[] = [];
  const allRefs: string[] = [];
  const openLeafRefs: string[] = [];

  try {
    // Seed a few custom kinds/statuses on the primary workspace so vocabulary paths are exercised.
    if (options.heavyCommentTarget) {
      try {
        store.addStatus({ id: "triaging", category: "unstarted", label: "Triaging", after: "backlog" }, "bench");
      } catch {
        // ignore if already present
      }
    }

    let seq = 0;
    for (let e = 0; e < options.epics; e++) {
      const epic = store.createIssue({
        title: `Epic ${e + 1}: subsystem ${pick(LABELS, e)} performance track`,
        description: `Synthetic epic ${e + 1} covering ${pick(LABELS, e)} throughput, latency, and stability.`,
        kind: "epic",
        priority: pick(PRIORITIES, e),
        labels: [pick(LABELS, e), pick(LABELS, e + 3)],
        estimatedSeconds: 14400,
        createdBy: "bench",
      });
      epicIds.push(epic.id);
      allIds.push(epic.id);
      allRefs.push(epic.identifier);

      for (let c = 0; c < options.childrenPerEpic; c++) {
        seq++;
        const assignee = pick(ASSIGNEES, seq);
        const child = store.createChild(epic.id, {
          title: `Task ${e + 1}.${c + 1}: optimize ${pick(LABELS, seq)} pipeline step`,
          description: `Detailed specification for task ${e + 1}.${c + 1}.\n\n- Measure baseline latency\n- Implement optimization\n- Verify zero regressions`,
          kind: seq % 7 === 0 ? "bug" : seq % 9 === 0 ? "chore" : "task",
          priority: pick(PRIORITIES, seq),
          assignee: assignee ?? undefined,
          labels: [pick(LABELS, seq), pick(LABELS, seq + 2)],
          estimatedSeconds: 1800 + (seq % 6) * 900,
          createdBy: "bench",
        });
        allIds.push(child.id);
        allRefs.push(child.identifier);

        if (options.grandchildrenPerChild > 0 && c < 4) {
          for (let g = 0; g < options.grandchildrenPerChild; g++) {
            seq++;
            const gAssignee = pick(ASSIGNEES, seq);
            const grand = store.createChild(child.id, {
              title: `Subtask ${e + 1}.${c + 1}.${g + 1}: verify ${pick(LABELS, seq)} hotspot`,
              description: `Subtask body for ${e + 1}.${c + 1}.${g + 1} with markdown **bold** and \`code\` snippet.`,
              priority: pick(PRIORITIES, seq),
              assignee: gAssignee ?? undefined,
              labels: [pick(LABELS, seq)],
              estimatedSeconds: 1800,
              createdBy: "bench",
            });
            allIds.push(grand.id);
            allRefs.push(grand.identifier);
            leafIds.push(grand.id);
            leafRefs.push(grand.identifier);
            applySyntheticStatus(store, grand.id, seq, gAssignee, openLeafRefs, grand.identifier);
          }
        } else {
          leafIds.push(child.id);
          leafRefs.push(child.identifier);
          applySyntheticStatus(store, child.id, seq, assignee, openLeafRefs, child.identifier);
        }
      }
    }

    // Add intra-workspace dependencies (DAG: always lower index -> higher index).
    const edgeCount = Math.min(60, Math.floor(leafIds.length / 4));
    for (let i = 0; i < edgeCount; i++) {
      const blocker = leafIds[i]!;
      const blocked = leafIds[i + edgeCount]!;
      try {
        store.setBlockedBy(blocked, [blocker], "bench");
      } catch {
        // skip if status/cycle guard rejects
      }
    }

    // Create milestones spanning groups of epics.
    const milestoneStore = store.milestones();
    const epicsPerMilestone = Math.max(1, Math.floor(epicIds.length / Math.max(1, options.milestones)));
    for (let m = 0; m < options.milestones; m++) {
      const created = milestoneStore.create(
        {
          title: `Milestone ${m + 1}: ${slug} release wave ${m + 1}`,
          description: `Synthetic milestone ${m + 1} for ${slug}.`,
          acceptanceCriteria: [`Wave ${m + 1} benchmark green`, `Wave ${m + 1} tests green`],
          targetDate: `2026-12-${String(15 + m).padStart(2, "0")}`,
        },
        "bench",
      );
      if ("milestone" in created && "id" in created.milestone) {
        const start = m * epicsPerMilestone;
        for (let k = start; k < Math.min(epicIds.length, start + epicsPerMilestone); k++) {
          try {
            milestoneStore.addMember(created.milestone.id, epicIds[k]!, {}, "bench");
          } catch {
            // ignore duplicate membership
          }
        }
      }
    }

    // Populate pickup queue.
    const queue = store.queue();
    const toQueue = openLeafRefs.slice(0, options.queueCount);
    for (const ref of toQueue) {
      try {
        queue.enqueue(ref, {}, "bench");
      } catch {
        // ignore if already resolved/queued
      }
    }

    // Capture plan ideas.
    const plan = store.plan();
    for (let i = 0; i < options.ideas; i++) {
      plan.capture(
        {
          title: `Idea ${i + 1}: explore ${pick(LABELS, i)} optimization ${slug}`,
          brief: `Synthetic idea ${i + 1} brief for benchmarking plan views and idea records.`,
        },
        "bench",
      );
    }

    // Add comments & documents across issues.
    const hotIssueIdx = Math.min(leafIds.length - 1, Math.max(0, edgeCount + 2));
    const hotIssueId = leafIds[hotIssueIdx]!;
    const hotIssueRef = leafRefs[hotIssueIdx]!;
    const commentHeavyIdx = Math.min(leafIds.length - 1, Math.max(0, edgeCount + 5));
    const commentHeavyId = leafIds[commentHeavyIdx]!;
    const commentHeavyRef = leafRefs[commentHeavyIdx]!;

    // Seed normal comments across 40 issues.
    for (let i = 0; i < Math.min(40, leafIds.length); i++) {
      const id = leafIds[i]!;
      store.addComment(id, `Progress update #1 on item ${i + 1}: investigated hot loop.`, "agent-1", "agent");
      store.addComment(id, `Progress update #2 on item ${i + 1}: verified baseline timings.`, "alice", "user");
    }

    // Seed 100 markdown comments on commentHeavyId for ActivityTab stress benchmark.
    if (options.heavyCommentTarget) {
      store.putDocument(
        commentHeavyId,
        "plan",
        "# Performance Plan\n\n- Profile hot path\n- Benchmark before and after\n- Verify tests\n",
        { author: "agent-1", title: "Plan" },
      );
      store.putDocument(
        commentHeavyId,
        "worklog",
        "## Done\n- Captured baseline profile\n\n## Next\n- Apply optimization\n\n## Files touched\n- src/core/store.ts\n",
        { author: "agent-1", title: "Worklog" },
      );
      for (let i = 0; i < 100; i++) {
        store.addComment(
          commentHeavyId,
          `Comment **#${i + 1}**: profiled \`queryStep_${i}\` at ${(12.4 + (i % 7) * 1.3).toFixed(1)}ms across batch ${i % 5}.\n\n- Checked index plan\n- Verified cache hit ratio`,
          i % 2 === 0 ? "agent-1" : "alice",
          i % 2 === 0 ? "agent" : "user",
        );
      }
      store.putDocument(
        hotIssueId,
        "spec",
        "# Hot Issue Spec\n\nCovers cross-workspace dependencies, worklogs, and detail drawer rendering.\n",
        { author: "alice", title: "Spec" },
      );
    }

    // Seed synthetic runs (stopped + 1 active on primary).
    const runs = store.runs();
    for (let r = 0; r < options.runs; r++) {
      try {
        const run = runs.start({
          actor: `runner-${r + 1}`,
          scope: r === 0 ? "queue" : epicIds[r % epicIds.length]!,
          override: "benchmark seed",
        });
        if (r > 0) {
          runs.stop(run.id, "bench", "synthetic completed run");
        }
      } catch {
        // ignore if scope conflict
      }
    }

    // Reserve 25 open leaf refs for batch mutation benchmarks (avoiding hot/commentHeavy).
    const batchRefs = openLeafRefs
      .filter((ref) => ref !== hotIssueRef && ref !== commentHeavyRef)
      .slice(0, 25);

    return {
      info: {
        slug,
        prefix: opened.store.prefix,
        dbPath: opened.dbPath,
        issueCount: allIds.length,
      },
      allIds,
      allRefs,
      hotIssueId,
      hotIssueRef,
      commentHeavyId,
      commentHeavyRef,
      batchRefs,
    };
  } finally {
    store.db.close();
  }
}

function applySyntheticStatus(
  store: ReturnType<typeof initWorkspace>["store"],
  issueId: string,
  seq: number,
  assignee: string | null,
  openLeafRefs: string[],
  identifier: string,
): void {
  const mod = seq % 10;
  let status: IssueStatus = "todo";
  if (mod === 0 || mod === 1) status = "done";
  else if (mod === 2) status = "in_progress";
  else if (mod === 3) status = "in_review";
  else if (mod === 4) status = "backlog";
  else if (mod === 5) status = "cancelled";
  else status = "todo";

  if (status === "todo" || status === "backlog") {
    openLeafRefs.push(identifier);
  }
  if (status === "backlog") return;

  try {
    if (status === "in_progress" || status === "in_review") {
      const holder = assignee ?? "agent-1";
      store.updateIssue(issueId, { assignee: holder, status: "in_progress" }, holder);
      if (status === "in_review") {
        store.updateIssue(issueId, { status: "in_review" }, holder);
      }
    } else if (status === "done") {
      const holder = assignee ?? "agent-1";
      store.updateIssue(issueId, { assignee: holder, status: "in_progress" }, holder);
      store.updateIssue(issueId, { status: "done" }, holder);
    } else {
      store.updateIssue(issueId, { status }, "bench");
    }
  } catch {
    // Keep default status if guard rejects
  }
}

/**
 * Build a complete isolated 5-workspace hub fixture under `os.tmpdir()`.
 * Primary workspace `alpha` has ~500 issues; 4 siblings have ~100 issues each.
 */
export function createBenchFixture(): BenchFixture {
  const root = mkdtempSync(join(tmpdir(), "staple-perf-bench-"));
  const home = join(root, "home");
  process.env.STAPLE_HOME = home;
  const cleanup = () => {
    rmSync(root, { recursive: true, force: true });
  };

  try {
    // Primary workspace (~500 issues: 20 epics * (1 + 16 children + 4*2 grandchildren) = 500)
    const primary = populateWorkspace("alpha", {
      epics: 20,
      childrenPerEpic: 16,
      grandchildrenPerChild: 2,
      milestones: 5,
      queueCount: 30,
      ideas: 15,
      runs: 6,
      heavyCommentTarget: true,
    });

    // 4 sibling workspaces (~100 issues each: 5 epics * (1 + 15 children + 4*1 grandchildren) = 100)
    const siblingSlugs = ["bravo", "charlie", "delta", "echo"] as const;
    const siblings = siblingSlugs.map((slug) =>
      populateWorkspace(slug, {
        epics: 5,
        childrenPerEpic: 15,
        grandchildrenPerChild: 1,
        milestones: 2,
        queueCount: 10,
        ideas: 4,
        runs: 2,
      }),
    );

    // Add cross-workspace blocker links into hub.db targeting alpha's hot issue and siblings.
    const hub = Hub.open();
    try {
      for (let i = 0; i < siblings.length; i++) {
        const sib = siblings[i]!;
        // 2 cross-links from each sibling blocking primary's hotIssueRef (8 cross-blockers across 4 workspaces)
        for (let k = 0; k < 2; k++) {
          const blockerRef = sib.allRefs[1 + k * 3];
          if (blockerRef) {
            try {
              hub.addCrossLink(blockerRef, primary.hotIssueRef);
            } catch {
              // ignore duplicate/cycle
            }
          }
        }
        // 1 cross-link from primary blocking sibling's hotIssueRef
        const primaryBlocker = primary.allRefs[2 + i * 5];
        if (primaryBlocker) {
          try {
            hub.addCrossLink(primaryBlocker, sib.hotIssueRef);
          } catch {
            // ignore
          }
        }
      }
    } finally {
      hub.close();
    }

    const workspaces: BenchWorkspaceInfo[] = [primary.info, ...siblings.map((s) => s.info)];

    return {
      root,
      home,
      primary: primary.info,
      workspaces,
      hotIssueRef: primary.hotIssueRef,
      hotIssueId: primary.hotIssueId,
      commentHeavyRef: primary.commentHeavyRef,
      commentHeavyId: primary.commentHeavyId,
      batchRefs: primary.batchRefs,
      cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
