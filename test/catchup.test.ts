/**
 * Read-only catch-up briefing engine (src/core/catchup.ts):
 * PR state signals, local git branch drift and file overlap against the default branch,
 * silent claims, worklog standing, dependent blast radius (`blocks`), epic/workspace scopes,
 * and graceful degradation outside a git repository.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catchupReport, catchupText, parseFilesTouched } from "../src/core/catchup.js";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { initWorkspace, type OpenedWorkspace } from "../src/core/workspace.js";

let home: string;
const dirs: string[] = [];
const opened: OpenedWorkspace[] = [];

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `staple-catchup-${prefix}-`));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();
}

function initGitRepo(): { repo: string; ws: OpenedWorkspace; baseSha: string } {
  const repo = scratch("repo");
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# demo\n");
  writeFileSync(join(repo, "a.ts"), "export const a = 1;\n");
  writeFileSync(join(repo, "b.ts"), "export const b = 1;\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "initial");
  const baseSha = git(repo, "rev-parse", "--short=12", "HEAD");
  const ws = initWorkspace({ dir: repo, slug: "app" });
  opened.push(ws);
  return { repo, ws, baseSha };
}

const pr = (
  number: number,
  state: "open" | "draft" | "merged" | "closed",
  checks: "failing" | "passing" | null = null,
) => ({
  ref: {
    providerId: "github",
    host: "github.com",
    scopeId: "host",
    containerId: "42",
    id: String(number),
    kind: "pull_request" as const,
  },
  key: `team/repo#${number}`,
  url: `https://github.com/team/repo/pull/${number}`,
  title: `PR ${number}`,
  body: null,
  status: { id: state, name: state },
  fetchedAt: "2026-11-25T10:00:00.000Z",
  pullRequest: {
    headBranch: `feat/${number}`,
    headSha: "a".repeat(40),
    checks: checks
      ? { state: checks, failing: checks === "failing" ? ["test"] : [], completedAt: "2026-11-25T10:00:00.000Z" }
      : null,
  },
});

const HOUR = 3600_000;

function earlier<T>(ms: number, fn: () => T): T {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() - ms);
  try {
    return fn();
  } finally {
    vi.useRealTimers();
  }
}

beforeEach(() => {
  home = scratch("home");
  process.env.STAPLE_HOME = home;
});

afterEach(() => {
  vi.useRealTimers();
  for (const ws of opened.splice(0)) if (ws.store.db.isOpen) ws.store.db.close();
  delete process.env.STAPLE_HOME;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("parseFilesTouched", () => {
  it("extracts paths from bullets, commas, backticks and notes, ignoring none and URLs", () => {
    const body = [
      "## Done",
      "- Did a thing in src/ignored.ts",
      "",
      "## Files touched",
      "- `src/core/catchup.ts`, ./test/catchup.test.ts (new tests)",
      "- app/(auth)/page.tsx, CLI/MCP, and/or",
      "- README.md",
      "- https://github.com/team/repo/pull/12",
      "- none",
      "",
      "## Next",
      "- Wrap up src/also-ignored.ts",
    ].join("\n");
    expect(parseFilesTouched(body)).toEqual([
      "src/core/catchup.ts",
      "test/catchup.test.ts",
      "app/(auth)/page.tsx",
      "README.md",
    ]);
  });

  it("returns empty for missing section or none placeholder", () => {
    expect(parseFilesTouched("## Done\n- x\n## Files touched\nnone\n")).toEqual([]);
    expect(parseFilesTouched(null)).toEqual([]);
  });
});

describe("catchupReport", () => {
  it("detects local git branch drift, branch ahead/behind, and overlapping files from both worklog and branch diff", () => {
    const { repo, ws, baseSha } = initGitRepo();
    const { store } = ws;

    // Create a feature branch off baseSha touching a.ts.
    git(repo, "checkout", "-b", "feat/work");
    writeFileSync(join(repo, "a.ts"), "export const a = 2;\n");
    git(repo, "add", "a.ts");
    git(repo, "commit", "-m", "feat work");

    // Advance main by 3 commits, one of which also edits a.ts and b.ts.
    git(repo, "checkout", "main");
    writeFileSync(join(repo, "a.ts"), "export const a = 99;\n");
    git(repo, "add", "a.ts");
    git(repo, "commit", "-m", "main edit a");
    writeFileSync(join(repo, "b.ts"), "export const b = 99;\n");
    git(repo, "add", "b.ts");
    git(repo, "commit", "-m", "main edit b");
    writeFileSync(join(repo, "c.ts"), "export const c = 1;\n");
    git(repo, "add", "c.ts");
    git(repo, "commit", "-m", "main add c");

    const blocker = store.createIssue({ title: "Upstream blocker" });
    const task = store.createIssue({ title: "Refactor a and b" });
    const dependent = store.createIssue({ title: "Downstream consumer", blockedBy: [task.identifier] });
    const doneDependent = store.createIssue({ title: "Already done consumer", blockedBy: [task.identifier] });
    store.updateIssue(doneDependent.identifier, { status: "done" }, "eng-1");

    store.checkoutIssue(task.identifier, "eng-1");
    store.setBlockedBy(task.identifier, [blocker.identifier], "eng-1");
    setTicketBranch(store, task.identifier, { branch: "feat/work", base: baseSha }, "eng-1");
    writeCheckpoint(
      store,
      task.identifier,
      { done: "started refactor", next: "finish tests", filesTouched: "b.ts" },
      "eng-1",
    );

    const report = catchupReport(store, { ref: task.identifier, behindThreshold: 2 });
    expect(report.defaultBranch).toBe("main");
    expect(report.counts).toMatchObject({ total: 1, needs_reconcile: 1 });
    const entry = report.entries[0]!;
    expect(entry.posture).toBe("needs_reconcile");
    expect(entry.blockedBy).toEqual([blocker.identifier]);
    expect(entry.blocks).toEqual([dependent.identifier]);
    expect(entry.git).toEqual({
      defaultBranch: "main",
      baseFound: true,
      branchExists: true,
      behindBase: 3,
      aheadOfDefault: 1,
      behindDefault: 3,
      overlappingFiles: ["a.ts", "b.ts"],
    });
    expect(entry.signals.map((s) => s.code)).toEqual(["files_overlapped", "branch_drifted"]);

    const text = catchupText(report);
    expect(text).toContain(`[RECONCILE] ${task.identifier}`);
    expect(text).toContain("overlap  a.ts, b.ts");
    expect(text).toContain(`blocks (check before DROP)  ${dependent.identifier}`);
  });

  it("classifies PR merged (likely_done), PR closed (review_drop), failing checks, silent claims, and missing branches", () => {
    const { ws, baseSha } = initGitRepo();
    const { store } = ws;

    const merged = store.createIssue({ title: "Merged PR still open" });
    setTicketBranch(store, merged.identifier, { branch: "feat/already-deleted", base: baseSha }, "eng-1");
    store.externalLinks().link(merged.id, pr(10, "merged"), "eng-1");

    const closed = store.createIssue({ title: "Abandoned PR" });
    store.externalLinks().link(closed.id, pr(11, "closed"), "eng-1");

    const failing = store.createIssue({ title: "Red CI" });
    store.externalLinks().link(failing.id, pr(12, "open", "failing"), "eng-1");

    const silent = earlier(2 * HOUR, () => {
      const issue = store.createIssue({ title: "Silent worker" });
      store.checkoutIssue(issue.identifier, "agent-old");
      return issue;
    });

    const missingBranch = store.createIssue({ title: "Gone local branch" });
    setTicketBranch(store, missingBranch.identifier, { branch: "feat/never-here", base: baseSha }, "eng-1");

    const fresh = store.createIssue({ title: "Fresh backlog item" });

    // Workspace scan omits fresh tickets by default and sorts by posture priority.
    const report = catchupReport(store);
    expect(report.scope).toEqual({ kind: "workspace" });
    expect(report.entries.map((e) => [e.ref, e.posture])).toEqual([
      [merged.identifier, "likely_done"],
      [closed.identifier, "review_drop"],
      [failing.identifier, "needs_reconcile"],
      [missingBranch.identifier, "needs_reconcile"],
      [silent.identifier, "resume"],
    ]);
    // A merged PR does not also warn about its deleted branch.
    expect(report.entries[0]!.signals.map((s) => s.code)).toEqual(["pr_merged"]);
    expect(report.entries.find((e) => e.ref === silent.identifier)!.signals.map((s) => s.code)).toEqual([
      "claim_silent",
      "worklog_stale",
    ]);

    // `all: true` includes the fresh ticket too.
    const allReport = catchupReport(store, { all: true });
    expect(allReport.entries.map((e) => e.ref)).toContain(fresh.identifier);
    expect(allReport.counts.fresh).toBe(1);
  });

  it("inspects an epic with its open descendants only, and degrades cleanly outside git", () => {
    const ws = initWorkspace({ global: true, slug: "nongit" });
    opened.push(ws);
    const { store } = ws;

    const epic = store.createIssue({ title: "Big feature", kind: "epic" });
    const openChild = store.createIssue({ title: "Open step", parent: epic.identifier });
    const doneChild = store.createIssue({ title: "Done step", parent: epic.identifier });
    store.updateIssue(doneChild.identifier, { status: "done" }, "eng-1");
    store.updateIssue(openChild.identifier, { status: "in_review" }, "eng-1");
    setTicketBranch(store, openChild.identifier, { branch: "feat/step", base: "abcdef1" }, "eng-1");

    const report = catchupReport(store, { ref: epic.identifier });
    expect(report.defaultBranch).toBeNull();
    expect(report.scope).toEqual({ kind: "issue", ref: epic.identifier, title: "Big feature" });
    expect(report.entries.map((e) => e.ref)).toEqual([epic.identifier, openChild.identifier]);
    expect(report.entries[1]!.git).toBeNull();
    expect(report.entries[1]!.parent).toBe(epic.identifier);
    expect(report.entries[1]!.posture).toBe("resume");
    expect(report.entries[1]!.signals.map((s) => s.code)).toEqual(["in_review"]);
  });

  it("refuses invalid behindThreshold values and blank ref", () => {
    const ws = initWorkspace({ global: true, slug: "val" });
    opened.push(ws);
    expect(() => catchupReport(ws.store, { behindThreshold: 0 })).toThrow(/positive integer/);
    expect(() => catchupReport(ws.store, { behindThreshold: 1.5 })).toThrow(/positive integer/);
    expect(() => catchupReport(ws.store, { ref: "   " })).toThrow(/cannot be blank/);
  });

  it("does not falsely report overlap or drift after a local rebase with a stale recorded base", () => {
    const { repo, ws, baseSha } = initGitRepo();
    const { store } = ws;

    git(repo, "checkout", "-b", "feat/rebased");
    writeFileSync(join(repo, "a.ts"), "export const a = 2;\n");
    git(repo, "add", "a.ts");
    git(repo, "commit", "-m", "feat a");

    // Advance main on unrelated b.ts and c.ts, then rebase feat/rebased onto main without refreshing branch.base.
    git(repo, "checkout", "main");
    writeFileSync(join(repo, "b.ts"), "export const b = 2;\n");
    git(repo, "add", "b.ts");
    git(repo, "commit", "-m", "main b");
    writeFileSync(join(repo, "c.ts"), "export const c = 2;\n");
    git(repo, "add", "c.ts");
    git(repo, "commit", "-m", "main c");
    git(repo, "checkout", "feat/rebased");
    git(repo, "rebase", "main");
    git(repo, "checkout", "main");

    const task = store.createIssue({ title: "Rebased work" });
    store.checkoutIssue(task.identifier, "eng-1");
    setTicketBranch(store, task.identifier, { branch: "feat/rebased", base: baseSha }, "eng-1");
    writeCheckpoint(store, task.identifier, { done: "rebased", next: "open PR", filesTouched: "a.ts" }, "eng-1");

    const report = catchupReport(store, { ref: task.identifier, behindThreshold: 1 });
    const entry = report.entries[0]!;
    expect(entry.git).toMatchObject({
      branchExists: true,
      behindBase: 2,
      behindDefault: 0,
      aheadOfDefault: 1,
      overlappingFiles: [],
    });
    expect(entry.signals).toEqual([]);
    expect(entry.posture).toBe("fresh");
  });

  it("suppresses files_overlapped when a linked PR already merged into default, and handles multi-PR combos", () => {
    const { repo, ws, baseSha } = initGitRepo();
    const { store } = ws;

    // Land a.ts directly on main (simulating PR #50 merging into main after baseSha).
    writeFileSync(join(repo, "a.ts"), "export const a = 50;\n");
    git(repo, "add", "a.ts");
    git(repo, "commit", "-m", "land PR 50");

    const merged = store.createIssue({ title: "Merged with worklog" });
    store.checkoutIssue(merged.identifier, "eng-1");
    setTicketBranch(store, merged.identifier, { branch: "feat/pr-50", base: baseSha }, "eng-1");
    writeCheckpoint(store, merged.identifier, { done: "merged", next: "close", filesTouched: "a.ts" }, "eng-1");
    store.externalLinks().link(merged.id, pr(50, "merged"), "eng-1");

    const mergedEntry = catchupReport(store, { ref: merged.identifier }).entries[0]!;
    expect(mergedEntry.signals.map((s) => s.code)).toEqual(["pr_merged"]);
    expect(mergedEntry.posture).toBe("likely_done");

    // Multi-PR: merged + open draft suppresses pr_merged; closed + open suppresses pr_closed.
    const stacked = store.createIssue({ title: "Stacked PRs" });
    store.externalLinks().link(stacked.id, pr(51, "merged"), "eng-1");
    store.externalLinks().link(stacked.id, pr(52, "draft"), "eng-1");
    expect(catchupReport(store, { ref: stacked.identifier }).entries[0]!.signals).toEqual([]);

    const retried = store.createIssue({ title: "Retried PR" });
    store.externalLinks().link(retried.id, pr(53, "closed"), "eng-1");
    store.externalLinks().link(retried.id, pr(54, "open"), "eng-1");
    expect(catchupReport(store, { ref: retried.identifier }).entries[0]!.signals).toEqual([]);
  });

  it("honors options.now for claim silence, reports incomplete worklogs, and returns fresh for resolved targets", () => {
    const ws = initWorkspace({ global: true, slug: "clock" });
    opened.push(ws);
    const { store } = ws;

    const task = store.createIssue({ title: "Clock test" });
    store.checkoutIssue(task.identifier, "eng-clock");
    writeCheckpoint(store, task.identifier, { done: "started", next: "", filesTouched: "none" }, "eng-clock");

    const twoHoursLater = new Date(Date.now() + 2 * HOUR).toISOString();
    const report = catchupReport(store, { ref: task.identifier, now: twoHoursLater });
    const entry = report.entries[0]!;
    expect(entry.claim?.silent).toBe(true);
    expect(entry.claim!.idleSeconds).toBeGreaterThanOrEqual(7199);
    expect(entry.worklog.standing).toBe("incomplete");
    expect(entry.signals.map((s) => s.code)).toEqual(["claim_silent", "worklog_stale"]);

    // Resolved target ref returns fresh with no signals.
    const doneTask = store.createIssue({ title: "Already done" });
    store.updateIssue(doneTask.identifier, { status: "done" }, "eng-clock");
    const doneReport = catchupReport(store, { ref: doneTask.identifier });
    expect(doneReport.entries[0]!.signals).toEqual([]);
    expect(doneReport.entries[0]!.posture).toBe("fresh");
  });
});
