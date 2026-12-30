/**
 * Catch-up briefing engine: read-only triage facts for stale, drifted, or paused work.
 *
 * Staple's `attention` list answers what waits on a person right now. `catchupReport` answers
 * the complementary question when returning to an old ticket, epic, or workspace:
 *
 *   - Has the linked pull request already merged or closed without merging?
 *   - How far has the local default branch moved since the ticket's recorded `base`, and did it
 *     touch any of the same files as this ticket's worklog or branch (conceptual-conflict risk)?
 *   - Is a claim silent or a worklog missing/incomplete/behind?
 *   - What open tickets depend on this one (`blocks`) — the blast radius if we choose DROP?
 *
 * Strictly read-only and zero-network: never mutates SQLite, never runs `git fetch`, never
 * writes to git or external providers. Outside a git repository (or when `git` is unavailable
 * or the recorded base commit is unknown locally), git drift fields degrade cleanly to `null`.
 */
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { basename, dirname } from "node:path";
import { SILENT_CLAIM_SETTING } from "./attention.js";
import type { LinkedPullRequest } from "./integrations/link-store.js";
import { commonDirectory } from "./main-line-guard.js";
import { MILESTONE_KIND } from "./milestones.js";
import { LEGACY_WORKSPACE_DIRNAME, WORKSPACE_DIRNAME } from "./path-migration.js";
import { IDEA_KIND } from "./plan.js";
import { databaseFile } from "./run-attachment.js";
import { hasHandoffSections } from "./run-worklog.js";
import type { WorkspaceStore } from "./store.js";
import { ticketBranches, type TicketBranch } from "./ticket-branch.js";
import {
  MAX_TREE_DEPTH,
  StapleError,
  WORKLOG_KEY,
  formatAgo,
  nowIso,
  type Issue,
  type StatusCategory,
} from "./types.js";
import { standingSql, visibleSql } from "./visibility.js";
import { WORKLOG_BEHIND_SECONDS, type WorklogState } from "./worklog-standing.js";

const PLAN_KEY = "plan";

/** Default commits behind the default branch before a ticket's branch is flagged as drifted. */
export const DEFAULT_BEHIND_THRESHOLD = 5;

export const CATCHUP_POSTURES = ["likely_done", "review_drop", "needs_reconcile", "resume", "fresh"] as const;
export type CatchupPosture = (typeof CATCHUP_POSTURES)[number];

export const CATCHUP_SIGNAL_CODES = [
  "pr_merged",
  "pr_closed",
  "pr_checks_failing",
  "files_overlapped",
  "claim_silent",
  "branch_drifted",
  "branch_missing",
  "worklog_stale",
  "in_review",
] as const;
export type CatchupSignalCode = (typeof CATCHUP_SIGNAL_CODES)[number];

export type CatchupSignalSeverity = "high" | "medium" | "info";

export interface CatchupSignal {
  code: CatchupSignalCode;
  severity: CatchupSignalSeverity;
  summary: string;
}

export interface CatchupClaim {
  heldBy: string;
  heldSeconds: number;
  idleSeconds: number;
  lastActivityAt: string;
  silent: boolean;
}

export interface CatchupWorklog {
  revision: number | null;
  writtenAt: string | null;
  author: string | null;
  standing: WorklogState | null;
  filesTouched: string[];
}

export interface CatchupGitDrift {
  defaultBranch: string;
  baseFound: boolean;
  branchExists: boolean;
  behindBase: number | null;
  aheadOfDefault: number | null;
  behindDefault: number | null;
  overlappingFiles: string[];
}

export interface CatchupPullRequest {
  key: string;
  url: string;
  state: string | null;
  title: string | null;
  checks: { state: string; failing: string[] } | null;
  fetchedAt: string | null;
}

export interface CatchupEntry {
  ref: string;
  title: string;
  kind: string;
  status: string;
  statusCategory: StatusCategory | null;
  parent: string | null;
  updatedAt: string;
  ageSeconds: number;
  claim: CatchupClaim | null;
  worklog: CatchupWorklog;
  hasPlan: boolean;
  blockedBy: string[];
  blocks: string[];
  branch: TicketBranch | null;
  git: CatchupGitDrift | null;
  pullRequests: CatchupPullRequest[];
  signals: CatchupSignal[];
  posture: CatchupPosture;
}

export type CatchupScope =
  | { kind: "workspace" }
  | { kind: "issue"; ref: string; title: string };

export interface CatchupReport {
  workspace: string;
  scope: CatchupScope;
  asOf: string;
  behindThreshold: number;
  defaultBranch: string | null;
  counts: { total: number } & Record<CatchupPosture, number>;
  entries: CatchupEntry[];
}

export interface CatchupOptions {
  /** Ticket or parent/epic ref; omitted scans the whole workspace. */
  ref?: string;
  /** In workspace mode, include open tickets that currently have no catch-up signals (`fresh`). */
  all?: boolean;
  /** Minimum commits behind the local default branch to emit `branch_drifted` (default 5). */
  behindThreshold?: number;
  /** Override the local git repository root (defaults to the repo holding `.staple/staple.db`). */
  repoDir?: string | null;
  /** Clock override for deterministic tests. */
  now?: string;
}

const POSTURE_RANK: Record<CatchupPosture, number> = {
  likely_done: 0,
  review_drop: 1,
  needs_reconcile: 2,
  resume: 3,
  fresh: 4,
};

const SEVERITY_RANK: Record<CatchupSignalSeverity, number> = {
  high: 0,
  medium: 1,
  info: 2,
};

const POSTURE_LABEL: Record<CatchupPosture, string> = {
  likely_done: "LIKELY DONE",
  review_drop: "REVIEW DROP",
  needs_reconcile: "RECONCILE",
  resume: "RESUME",
  fresh: "FRESH",
};

const RESOLVED_CATEGORIES = new Set<StatusCategory>(["done", "cancelled"]);
const COMMIT_HEX = /^[0-9a-f]{7,64}$/i;
const FILE_EXT = /\.[a-z0-9]{1,8}$/i;

function secondsBetween(from: string, to: string): number {
  const delta = (Date.parse(to) - Date.parse(from)) / 1000;
  return Number.isFinite(delta) ? Math.max(0, Math.floor(delta)) : 0;
}

/**
 * Parse repo-relative file paths from a worklog's `## Files touched` section.
 * Accepts bullet lists, comma-separated lists, backticks, and inline parenthetical notes;
 * ignores prose placeholders such as "none" or "n/a" and URLs.
 */
export function parseFilesTouched(body: string | null | undefined): string[] {
  if (!body) return [];
  const lines: string[] = [];
  let inSection = false;
  for (const line of body.split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      inSection = heading[1]!.trim().toLowerCase() === "files touched";
      continue;
    }
    if (inSection) lines.push(line);
  }
  const found: string[] = [];
  const seen = new Set<string>();
  for (const raw of lines) {
    const stripped = raw.replace(/^\s*(?:[-*+]|\d+\.)\s*/, "").trim();
    if (!stripped || /^(?:none|n\/a|null|\(none\))\.?$/i.test(stripped)) continue;
    // Strip space-preceded parenthetical notes like "(added helper)" without breaking route-group paths like app/(auth)/page.tsx.
    const withoutNotes = stripped.replace(/\s+\([^)]*\)/g, " ");
    for (const part of withoutNotes.split(/[,\s]+/)) {
      const token = part
        .replace(/^[`"'(\[]+|[`"'.,;:)\]]+$/g, "")
        .replace(/^\.\//, "")
        .trim();
      if (!token) continue;
      if (/^(?:none|n\/a|and\/or)$/i.test(token)) continue;
      if (/^[a-z]+:\/\//i.test(token)) continue;
      if (!token.includes("/") && !FILE_EXT.test(token)) continue;
      if (token.includes("/") && !FILE_EXT.test(token) && /^[A-Z0-9_/-]+$/.test(token)) continue;
      if (token.startsWith("-") || token.includes("..")) continue;
      if (!seen.has(token)) {
        seen.add(token);
        found.push(token);
      }
    }
  }
  return found;
}

function inferRepoDir(store: WorkspaceStore, explicit?: string | null): string | null {
  if (explicit === null) return null;
  if (explicit !== undefined) return commonDirectory(explicit) !== null ? explicit : null;
  const dbFile = databaseFile(store.db);
  if (!dbFile) return null;
  const container = dirname(dbFile);
  const name = basename(container);
  if (name !== WORKSPACE_DIRNAME && name !== LEGACY_WORKSPACE_DIRNAME) return null;
  const candidate = dirname(container);
  return commonDirectory(candidate) !== null ? candidate : null;
}

function runGit(repoDir: string, args: string[], input?: string): string | null {
  try {
    return execFileSync("git", args, {
      cwd: repoDir,
      encoding: "utf8",
      input,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
      timeout: 5000,
      maxBuffer: 16 * 1024 * 1024,
    }).trim();
  } catch {
    return null;
  }
}

function runGitRaw(repoDir: string, args: string[], input?: string): string | null {
  try {
    return execFileSync("git", args, {
      cwd: repoDir,
      encoding: "utf8",
      input,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
      timeout: 5000,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

/** Bounded LRU helper for immutable git object / OID-pair facts. */
function lruGet<V>(cache: Map<string, V>, key: string): V | undefined {
  const value = cache.get(key);
  if (value === undefined) return undefined;
  cache.delete(key);
  cache.set(key, value);
  return value;
}

function lruSet<V>(cache: Map<string, V>, key: string, value: V, maxSize: number): void {
  if (cache.has(key)) cache.delete(key);
  else if (cache.size >= maxSize) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
}

interface BranchMetrics {
  ahead: number | null;
  behind: number | null;
  mergeBase: string | null;
}

const FULL_COMMIT_HEX = /^[0-9a-f]{40,64}$/i;
const verifiedCommitCache = new Map<string, string>();
const behindBaseCache = new Map<string, number>();
const branchMetricsCache = new Map<string, BranchMetrics>();
const treeDiffCache = new Map<string, Set<string>>();

function gitRepoKey(repoDir: string): string {
  const common = commonDirectory(repoDir) ?? repoDir;
  const info = statSync(common, { throwIfNoEntry: false, bigint: true });
  return info ? `${common}:${info.dev}:${info.ino}` : common;
}

interface DefaultBranchInfo {
  name: string;
  sha: string;
}

interface RepoRefsSnapshot {
  defaultBranch: DefaultBranchInfo | null;
  heads: Map<string, string>;
  knownCommitShas: Set<string>;
}

/**
 * Resolve the default branch and every local branch ref in ONE `git for-each-ref` call.
 * Matches `resolveDefaultBranch` precedence: `origin/HEAD` symref -> `origin/main` ->
 * `origin/master` -> `main` -> `master`.
 */
function readRepoRefs(repoDir: string): RepoRefsSnapshot {
  const raw = runGit(repoDir, [
    "for-each-ref",
    "--format=%(refname)\t%(objectname)\t%(symref)",
    "refs/heads",
    "refs/remotes/origin",
  ]);
  const refs = new Map<string, string>();
  const heads = new Map<string, string>();
  const knownCommitShas = new Set<string>();
  let originHeadSymref: string | null = null;
  let originHeadSha: string | null = null;

  if (raw) {
    for (const line of raw.split(/\r?\n/)) {
      if (!line) continue;
      const [ref, sha, symref] = line.split("\t");
      if (!ref || !sha) continue;
      refs.set(ref, sha);
      knownCommitShas.add(sha);
      if (ref.startsWith("refs/heads/")) {
        heads.set(ref.slice("refs/heads/".length), sha);
      } else if (ref === "refs/remotes/origin/HEAD") {
        originHeadSha = sha;
        if (symref) originHeadSymref = symref;
      }
    }
  }

  let defaultBranch: DefaultBranchInfo | null = null;
  if (originHeadSymref) {
    const sha =
      refs.get(originHeadSymref) ??
      originHeadSha ??
      runGit(repoDir, ["rev-parse", "--verify", "--quiet", `${originHeadSymref}^{commit}`]);
    if (sha) {
      const name = originHeadSymref.startsWith("refs/remotes/")
        ? originHeadSymref.slice("refs/remotes/".length)
        : originHeadSymref;
      defaultBranch = { name, sha };
    }
  }
  if (!defaultBranch) {
    const candidates: Array<[string, string]> = [
      ["origin/main", "refs/remotes/origin/main"],
      ["origin/master", "refs/remotes/origin/master"],
      ["main", "refs/heads/main"],
      ["master", "refs/heads/master"],
    ];
    for (const [name, ref] of candidates) {
      const sha = refs.get(ref);
      if (sha) {
        defaultBranch = { name, sha };
        break;
      }
    }
  }

  return { defaultBranch, heads, knownCommitShas };
}

/** Verify all uncached commit refs in one `git cat-file --batch-check` call. */
function batchVerifyCommits(
  repoDir: string,
  repoKey: string,
  refsToVerify: readonly string[],
  knownCommitShas: ReadonlySet<string>,
): Map<string, string | null> {
  const result = new Map<string, string | null>();
  const pending: string[] = [];

  for (const raw of refsToVerify) {
    if (result.has(raw)) continue;
    const key = `${repoKey}:${raw}`;
    const cached = lruGet(verifiedCommitCache, key);
    if (cached !== undefined) {
      result.set(raw, cached);
      continue;
    }
    if (FULL_COMMIT_HEX.test(raw) && knownCommitShas.has(raw.toLowerCase())) {
      const normalized = raw.toLowerCase();
      lruSet(verifiedCommitCache, key, normalized, 2048);
      result.set(raw, normalized);
      continue;
    }
    pending.push(raw);
    result.set(raw, null);
  }

  if (pending.length === 0) return result;
  const input = `${pending.map((ref) => `${ref}^{commit}`).join("\n")}\n`;
  const output = runGitRaw(repoDir, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], input);
  if (output !== null) {
    const lines = output.split(/\r?\n/);
    if (lines.length >= pending.length) {
      for (let i = 0; i < pending.length; i++) {
        const ref = pending[i]!;
        const line = lines[i]?.trim() ?? "";
        const parts = line.split(" ");
        if (parts.length === 2 && parts[1] === "commit" && FULL_COMMIT_HEX.test(parts[0]!)) {
          const sha = parts[0]!;
          lruSet(verifiedCommitCache, `${repoKey}:${ref}`, sha, 2048);
          result.set(ref, sha);
        }
      }
      return result;
    }
  }

  // Fallback for unexpected cat-file output
  for (const ref of pending) {
    const verified = runGit(repoDir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (verified) {
      lruSet(verifiedCommitCache, `${repoKey}:${ref}`, verified, 2048);
      result.set(ref, verified);
    }
  }
  return result;
}

/**
 * Batch-compute `(aheadOfDefault, behindDefault)` for local branches via `for-each-ref %(ahead-behind:...)`
 * (Git 2.41+), falling back to `rev-list --left-right --count` on older Git.
 */
function batchAheadBehind(
  repoDir: string,
  defaultSha: string,
  branchNames: readonly string[],
): Map<string, { ahead: number; behind: number }> {
  const counts = new Map<string, { ahead: number; behind: number }>();
  if (branchNames.length === 0) return counts;

  let supported = true;
  for (let at = 0; at < branchNames.length && supported; at += 200) {
    const chunk = branchNames.slice(at, at + 200);
    const raw = runGit(repoDir, [
      "for-each-ref",
      `--format=%(refname)\t%(ahead-behind:${defaultSha})`,
      ...chunk.map((name) => `refs/heads/${name}`),
    ]);
    if (raw === null) {
      supported = false;
      break;
    }
    for (const line of raw.split(/\r?\n/)) {
      if (!line) continue;
      const [ref, pair] = line.split("\t");
      const match = pair ? /^(\d+)\s+(\d+)$/.exec(pair.trim()) : null;
      if (!ref || !match) {
        supported = false;
        break;
      }
      const name = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      counts.set(name, { ahead: Number(match[1]), behind: Number(match[2]) });
    }
  }

  if (supported) return counts;
  counts.clear();
  for (const name of branchNames) {
    const raw = runGit(repoDir, ["rev-list", "--left-right", "--count", `${defaultSha}...refs/heads/${name}`]);
    const match = raw ? /^(\d+)\s+(\d+)$/.exec(raw) : null;
    if (match) counts.set(name, { behind: Number(match[1]), ahead: Number(match[2]) });
  }
  return counts;
}

/**
 * Resolve exact `merge-base(defaultSha, branchSha)` for many diverged branches in ONE
 * `git rev-list --parents <b1> <b2> ... ^<defaultSha>` call.
 *
 * For any branch B, let U(B) be commits reachable from B and not from D, and Boundary(B) be
 * parents of commits in U(B) that lie outside U(B) (hence inside Reach(D)). Every common
 * ancestor of B and D is reachable from some element of Boundary(B). Therefore:
 *   - |Boundary(B)| === 1 => that single parent is guaranteed to be the exact unique merge-base(D, B).
 *   - |Boundary(B)| === 0 => disjoint histories (no merge-base).
 *   - |Boundary(B)| >= 2  => rare multi-merge case; fall back to `git merge-base D B`.
 */
function batchMergeBases(
  repoDir: string,
  defaultSha: string,
  candidates: ReadonlyArray<{ sha: string; ahead: number }>,
): Map<string, { sha: string | null; unique: boolean }> {
  const out = new Map<string, { sha: string | null; unique: boolean }>();
  const batchable: string[] = [];
  const fallback: string[] = [];
  let totalAhead = 0;

  for (const { sha, ahead } of candidates) {
    if (ahead <= 200 && totalAhead + ahead <= 5000) {
      batchable.push(sha);
      totalAhead += ahead;
    } else {
      fallback.push(sha);
    }
  }

  if (batchable.length > 0) {
    const raw = runGit(repoDir, ["rev-list", "--parents", ...batchable, `^${defaultSha}`]);
    if (raw === null) {
      fallback.push(...batchable);
    } else {
      const parentsOf = new Map<string, string[]>();
      for (const line of raw.split(/\r?\n/)) {
        if (!line) continue;
        const parts = line.split(" ");
        const commit = parts[0];
        if (commit) parentsOf.set(commit, parts.slice(1));
      }
      for (const headSha of batchable) {
        const visited = new Set<string>();
        const boundary = new Set<string>();
        const stack = [headSha];
        while (stack.length > 0) {
          const cur = stack.pop()!;
          if (visited.has(cur)) continue;
          visited.add(cur);
          const parents = parentsOf.get(cur);
          if (!parents) {
            boundary.add(cur);
            continue;
          }
          for (const parent of parents) {
            if (parentsOf.has(parent)) {
              if (!visited.has(parent)) stack.push(parent);
            } else {
              boundary.add(parent);
            }
          }
        }
        if (boundary.size === 1) {
          out.set(headSha, { sha: boundary.values().next().value!, unique: true });
        } else if (boundary.size === 0) {
          out.set(headSha, { sha: null, unique: false });
        } else {
          fallback.push(headSha);
        }
      }
    }
  }

  for (const sha of fallback) {
    out.set(sha, { sha: runGit(repoDir, ["merge-base", defaultSha, sha]), unique: false });
  }
  return out;
}

/**
 * Batch-diff `(baseSha -> targetSha)` tree pairs (where `baseSha` is a known ancestor of
 * `targetSha`, e.g. `mergeBase`) in ONE `git diff-tree --stdin --always -r -M --name-only -z` call.
 */
function batchAncestorTreeDiffs(
  repoDir: string,
  repoKey: string,
  pairs: ReadonlyArray<{ baseSha: string; targetSha: string }>,
): void {
  const uncached: Array<{ baseSha: string; targetSha: string; key: string }> = [];
  const seenKeys = new Set<string>();
  for (const { baseSha, targetSha } of pairs) {
    if (baseSha === targetSha) continue;
    const key = `${repoKey}:anc:${baseSha}:${targetSha}`;
    if (seenKeys.has(key) || lruGet(treeDiffCache, key) !== undefined) continue;
    seenKeys.add(key);
    uncached.push({ baseSha, targetSha, key });
  }
  if (uncached.length === 0) return;

  const MARKER = "===PAIR:";
  const input = `${uncached.map((p) => `${p.targetSha} ${p.baseSha}`).join("\n")}\n`;
  const raw = runGitRaw(
    repoDir,
    ["-c", "core.quotePath=false", "diff-tree", "--stdin", "--always", "-r", "-M", "--name-only", "-z", `--format=${MARKER}%H`],
    input,
  );
  if (raw !== null) {
    const tokens = raw.split("\0");
    // Drop trailing empty token after final NUL
    if (tokens.length > 0 && tokens[tokens.length - 1] === "") tokens.pop();
    const parsed: Array<{ targetSha: string; files: Set<string> }> = [];
    let current: { targetSha: string; files: Set<string> } | null = null;
    let expectFirstFile = false;
    for (const token of tokens) {
      if (token.startsWith(MARKER) && FULL_COMMIT_HEX.test(token.slice(MARKER.length))) {
        current = { targetSha: token.slice(MARKER.length), files: new Set() };
        parsed.push(current);
        expectFirstFile = true;
        continue;
      }
      if (!current) continue;
      const cleaned = (expectFirstFile && token.startsWith("\n") ? token.slice(1) : token).trim();
      expectFirstFile = false;
      if (cleaned) current.files.add(cleaned);
    }
    if (
      parsed.length === uncached.length &&
      parsed.every((section, index) => section.targetSha === uncached[index]!.targetSha)
    ) {
      for (let i = 0; i < uncached.length; i++) {
        lruSet(treeDiffCache, uncached[i]!.key, parsed[i]!.files, 1024);
      }
      return;
    }
  }

  // Fallback to individual 3-dot diffs if batch output did not align
  for (const { baseSha, targetSha, key } of uncached) {
    const diff = runGit(repoDir, ["-c", "core.quotePath=false", "diff", "--name-only", `${baseSha}...${targetSha}`, "--"]);
    const files = new Set(
      (diff ?? "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    );
    lruSet(treeDiffCache, key, files, 1024);
  }
}

interface GitInspector {
  defaultBranch: DefaultBranchInfo | null;
  inspect(branch: TicketBranch, worklogFiles: readonly string[]): CatchupGitDrift | null;
}

const EMPTY_FILES = new Set<string>();

function createGitInspector(repoDir: string | null, branches: readonly TicketBranch[] = []): GitInspector {
  if (!repoDir) return { defaultBranch: null, inspect: () => null };
  const snapshot = readRepoRefs(repoDir);
  const { defaultBranch, heads, knownCommitShas } = snapshot;
  if (!defaultBranch) return { defaultBranch: null, inspect: () => null };

  const repoKey = gitRepoKey(repoDir);

  // 1. Batch-verify all unique branch.base commit strings in one cat-file call
  const uniqueBases: string[] = [];
  const seenBaseRaw = new Set<string>();
  const uncachedBranchNames: string[] = [];
  const seenBranchName = new Set<string>();

  for (const branch of branches) {
    if (branch.base && COMMIT_HEX.test(branch.base) && !seenBaseRaw.has(branch.base)) {
      seenBaseRaw.add(branch.base);
      uniqueBases.push(branch.base);
    }
    const branchSha = heads.get(branch.name);
    if (branchSha && !seenBranchName.has(branch.name)) {
      seenBranchName.add(branch.name);
      const metricsKey = `${repoKey}:${defaultBranch.sha}:${branchSha}`;
      if (branchSha !== defaultBranch.sha && lruGet(branchMetricsCache, metricsKey) === undefined) {
        uncachedBranchNames.push(branch.name);
      }
    }
  }

  const verifiedBases = batchVerifyCommits(repoDir, repoKey, uniqueBases, knownCommitShas);

  // 2. Batch-compute ahead/behind for all uncached existing local branches in one for-each-ref call
  const abByName = batchAheadBehind(repoDir, defaultBranch.sha, uncachedBranchNames);
  const behindByHeadSha = new Map<string, number>();

  // 3. Batch-compute merge-base for all uncached diverged branches in one rev-list --parents call
  const divergedBySha = new Map<string, number>();
  for (const name of uncachedBranchNames) {
    const branchSha = heads.get(name)!;
    const ab = abByName.get(name);
    if (!ab) {
      // Fallback for this branch if ahead-behind couldn't be resolved
      const mergeBase = runGit(repoDir, ["merge-base", defaultBranch.sha, branchSha]);
      lruSet(branchMetricsCache, `${repoKey}:${defaultBranch.sha}:${branchSha}`, { ahead: null, behind: null, mergeBase }, 2048);
      continue;
    }
    behindByHeadSha.set(branchSha, ab.behind);
    if (ab.behind === 0) {
      lruSet(branchMetricsCache, `${repoKey}:${defaultBranch.sha}:${branchSha}`, { ahead: ab.ahead, behind: 0, mergeBase: defaultBranch.sha }, 2048);
    } else if (ab.ahead === 0) {
      lruSet(branchMetricsCache, `${repoKey}:${defaultBranch.sha}:${branchSha}`, { ahead: 0, behind: ab.behind, mergeBase: branchSha }, 2048);
      lruSet(behindBaseCache, `${repoKey}:${branchSha}:${defaultBranch.sha}`, ab.behind, 2048);
    } else if (!divergedBySha.has(branchSha)) {
      divergedBySha.set(branchSha, ab.ahead);
    }
  }

  if (divergedBySha.size > 0) {
    const mergeBases = batchMergeBases(
      repoDir,
      defaultBranch.sha,
      [...divergedBySha.entries()].map(([sha, ahead]) => ({ sha, ahead })),
    );
    for (const name of uncachedBranchNames) {
      const branchSha = heads.get(name)!;
      const ab = abByName.get(name);
      if (!ab || ab.behind === 0 || ab.ahead === 0) continue;
      const key = `${repoKey}:${defaultBranch.sha}:${branchSha}`;
      if (lruGet(branchMetricsCache, key) !== undefined) continue;
      const mb = mergeBases.get(branchSha) ?? { sha: null, unique: false };
      lruSet(branchMetricsCache, key, {
        ahead: ab.ahead,
        behind: ab.behind,
        mergeBase: mb.sha,
      }, 2048);
      // When Boundary(B) = { M } is a singleton, Reach(D) ∩ Reach(B) = Reach(M), so
      // rev-list --count M..D equals behindDefault(D, B) identically.
      if (mb.unique && mb.sha) {
        lruSet(behindBaseCache, `${repoKey}:${mb.sha}:${defaultBranch.sha}`, ab.behind, 2048);
      }
    }
  }

  // 4. Batch-diff all uncached (mergeBase -> defaultSha) and (mergeBase -> branchSha) pairs in ONE diff-tree call
  const diffPairs: Array<{ baseSha: string; targetSha: string }> = [];
  for (const branch of branches) {
    const branchSha = heads.get(branch.name);
    if (!branchSha || branchSha === defaultBranch.sha) continue;
    const metrics = lruGet(branchMetricsCache, `${repoKey}:${defaultBranch.sha}:${branchSha}`);
    if (!metrics || !metrics.mergeBase) continue;
    if (metrics.behind !== 0) {
      diffPairs.push({ baseSha: metrics.mergeBase, targetSha: defaultBranch.sha });
      if (metrics.ahead !== 0) {
        diffPairs.push({ baseSha: metrics.mergeBase, targetSha: branchSha });
      }
    }
  }
  batchAncestorTreeDiffs(repoDir, repoKey, diffPairs);

  const getBehindBase = (baseSha: string): number | null => {
    if (baseSha === defaultBranch.sha) return 0;
    const key = `${repoKey}:${baseSha}:${defaultBranch.sha}`;
    const cached = lruGet(behindBaseCache, key);
    if (cached !== undefined) return cached;
    const fromHead = behindByHeadSha.get(baseSha);
    if (fromHead !== undefined) {
      lruSet(behindBaseCache, key, fromHead, 2048);
      return fromHead;
    }
    const count = runGit(repoDir, ["rev-list", "--count", `${baseSha}..${defaultBranch.sha}`]);
    if (count !== null && /^\d+$/.test(count)) {
      const value = Number(count);
      lruSet(behindBaseCache, key, value, 2048);
      return value;
    }
    return null;
  };

  const getMetrics = (branchSha: string): BranchMetrics => {
    if (branchSha === defaultBranch.sha) {
      return { ahead: 0, behind: 0, mergeBase: defaultBranch.sha };
    }
    const key = `${repoKey}:${defaultBranch.sha}:${branchSha}`;
    const cached = lruGet(branchMetricsCache, key);
    if (cached !== undefined) return cached;

    let ahead: number | null = null;
    let behind: number | null = null;
    const counts = runGit(repoDir, ["rev-list", "--left-right", "--count", `${defaultBranch.sha}...${branchSha}`]);
    const match = counts ? /^(\d+)\s+(\d+)$/.exec(counts) : null;
    if (match) {
      behind = Number(match[1]);
      ahead = Number(match[2]);
    }
    const mergeBase =
      behind === 0
        ? defaultBranch.sha
        : ahead === 0
          ? branchSha
          : runGit(repoDir, ["merge-base", defaultBranch.sha, branchSha]);
    const metrics = { ahead, behind, mergeBase };
    lruSet(branchMetricsCache, key, metrics, 2048);
    return metrics;
  };

  const getAncestorDiff = (baseSha: string, targetSha: string): Set<string> => {
    if (baseSha === targetSha) return EMPTY_FILES;
    const key = `${repoKey}:anc:${baseSha}:${targetSha}`;
    const cached = lruGet(treeDiffCache, key);
    if (cached !== undefined) return cached;
    const raw = runGit(repoDir, ["-c", "core.quotePath=false", "diff", "--name-only", `${baseSha}...${targetSha}`, "--"]);
    const files = new Set(
      (raw ?? "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    );
    lruSet(treeDiffCache, key, files, 1024);
    return files;
  };

  const getThreeDotDefaultDiff = (baseSha: string): Set<string> => {
    if (baseSha === defaultBranch.sha) return EMPTY_FILES;
    // If baseSha was already proven to be an ancestor of defaultBranch (e.g. a merge-base),
    // its 3-dot diff against defaultBranch is identical to the cached ancestor tree diff.
    const ancCached = lruGet(treeDiffCache, `${repoKey}:anc:${baseSha}:${defaultBranch.sha}`);
    if (ancCached !== undefined) return ancCached;
    const key = `${repoKey}:3dot:${baseSha}:${defaultBranch.sha}`;
    const cached = lruGet(treeDiffCache, key);
    if (cached !== undefined) return cached;
    // Three-dot diff lists only files changed on defaultBranch since its merge-base with baseSha,
    // so stacked branches or non-ancestor bases never report baseSha's own commits as default changes.
    const raw = runGit(repoDir, ["-c", "core.quotePath=false", "diff", "--name-only", `${baseSha}...${defaultBranch.sha}`, "--"]);
    const files = new Set(
      (raw ?? "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    );
    lruSet(treeDiffCache, key, files, 1024);
    return files;
  };

  return {
    defaultBranch,
    inspect(branch, worklogFiles) {
      const branchSha = heads.get(branch.name) ?? null;
      const branchExists = branchSha !== null;

      let baseFound = false;
      let baseSha: string | null = null;
      if (branch.base && COMMIT_HEX.test(branch.base)) {
        let verified = verifiedBases.get(branch.base);
        if (verified === undefined) {
          const single = batchVerifyCommits(repoDir, repoKey, [branch.base], knownCommitShas);
          verified = single.get(branch.base) ?? null;
          verifiedBases.set(branch.base, verified);
        }
        if (verified) {
          baseFound = true;
          baseSha = verified;
        }
      }

      const behindBase = baseSha ? getBehindBase(baseSha) : null;

      let aheadOfDefault: number | null = null;
      let behindDefault: number | null = null;
      let mergeBase: string | null = null;
      if (branchSha) {
        const metrics = getMetrics(branchSha);
        aheadOfDefault = metrics.ahead;
        behindDefault = metrics.behind;
        mergeBase = metrics.mergeBase;
      }

      // When the local branch exists, its live merge-base with defaultBranch reflects any rebase or
      // merge of defaultBranch even if the stored base commit was not refreshed yet.
      const compareBase = mergeBase ?? baseSha;
      const overlappingFiles: string[] = [];
      if (compareBase) {
        const defaultFiles = mergeBase
          ? getAncestorDiff(mergeBase, defaultBranch.sha)
          : getThreeDotDefaultDiff(compareBase);
        if (defaultFiles.size > 0) {
          const touched = new Set<string>(worklogFiles);
          if (branchSha && aheadOfDefault !== 0) {
            const branchFiles = mergeBase
              ? getAncestorDiff(mergeBase, branchSha)
              : getAncestorDiff(compareBase, branchSha);
            for (const file of branchFiles) touched.add(file);
          }
          for (const file of touched) {
            if (defaultFiles.has(file)) overlappingFiles.push(file);
          }
          overlappingFiles.sort();
        }
      }

      return {
        defaultBranch: defaultBranch.name,
        baseFound,
        branchExists,
        behindBase,
        aheadOfDefault,
        behindDefault,
        overlappingFiles,
      };
    },
  };
}

interface DocSnapshot {
  key: string;
  revision: number;
  body: string;
  author: string | null;
  createdAt: string;
}

function readDocs(store: WorkspaceStore, issueIds: readonly string[]): Map<string, Map<string, DocSnapshot>> {
  const byIssue = new Map<string, Map<string, DocSnapshot>>();
  if (issueIds.length === 0) return byIssue;
  for (let at = 0; at < issueIds.length; at += 500) {
    const chunk = issueIds.slice(at, at + 500);
    const rows = store.db
      .prepare(
        `SELECT d.issue_id, d.key, d.current_revision AS revision, v.body, v.author, v.created_at
           FROM documents d
           JOIN document_revisions v
             ON v.issue_id = d.issue_id AND v.key = d.key AND v.revision = d.current_revision
          WHERE ${standingSql(store.db, "v")} AND d.key IN (?, ?) AND d.issue_id IN (${chunk.map(() => "?").join(",")})`,
      )
      .all(WORKLOG_KEY, PLAN_KEY, ...chunk) as Array<{
      issue_id: string;
      key: string;
      revision: number;
      body: string;
      author: string | null;
      created_at: string;
    }>;
    for (const row of rows) {
      let docs = byIssue.get(row.issue_id);
      if (!docs) {
        docs = new Map();
        byIssue.set(row.issue_id, docs);
      }
      docs.set(row.key, {
        key: row.key,
        revision: row.revision,
        body: row.body,
        author: row.author,
        createdAt: row.created_at,
      });
    }
  }
  return byIssue;
}

function readParentIdentifiers(store: WorkspaceStore, issues: readonly Issue[]): Map<string, string> {
  const parentIds = [...new Set(issues.map((issue) => issue.parentId).filter((id): id is string => id !== null))];
  const map = new Map<string, string>();
  for (let at = 0; at < parentIds.length; at += 500) {
    const chunk = parentIds.slice(at, at + 500);
    const rows = store.db
      .prepare(`SELECT id, identifier FROM issues WHERE id IN (${chunk.map(() => "?").join(",")}) AND ${visibleSql(store.db)}`)
      .all(...chunk) as Array<{ id: string; identifier: string }>;
    for (const row of rows) map.set(row.id, row.identifier);
  }
  return map;
}

function descendantIds(store: WorkspaceStore, rootId: string): string[] {
  const rows = store.db
    .prepare(
      `WITH RECURSIVE tree(id, depth) AS (
         SELECT id, 1 FROM issues WHERE parent_id = ?
         UNION
         SELECT i.id, t.depth + 1 FROM issues i JOIN tree t ON i.parent_id = t.id WHERE t.depth < ?
       )
       SELECT id FROM tree`,
    )
    .all(rootId, MAX_TREE_DEPTH) as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

function worklogStandingFor(
  issue: Issue,
  category: StatusCategory | null,
  worklog: DocSnapshot | undefined,
  lastActivityAt: string | null,
): WorklogState | null {
  if (!issue.checkoutAgent || !issue.checkoutAt || category !== "active") return null;
  if (!worklog || !(Date.parse(worklog.createdAt) >= Date.parse(issue.checkoutAt))) return "missing";
  if (!hasHandoffSections(worklog.body)) return "incomplete";
  if (lastActivityAt !== null && (Date.parse(lastActivityAt) - Date.parse(worklog.createdAt)) / 1000 >= WORKLOG_BEHIND_SECONDS) {
    return "behind";
  }
  return "current";
}

function toCatchupPr(pr: LinkedPullRequest): CatchupPullRequest {
  return {
    key: pr.key,
    url: pr.url,
    state: pr.state,
    title: pr.title,
    checks: pr.checks ? { state: pr.checks.state, failing: pr.checks.failing } : null,
    fetchedAt: pr.fetchedAt,
  };
}

function deriveSignalsAndPosture(input: {
  open: boolean;
  category: StatusCategory | null;
  claim: CatchupClaim | null;
  worklog: CatchupWorklog;
  branch: TicketBranch | null;
  git: CatchupGitDrift | null;
  pullRequests: CatchupPullRequest[];
  behindThreshold: number;
}): { signals: CatchupSignal[]; posture: CatchupPosture } {
  if (!input.open) return { signals: [], posture: "fresh" };

  const signals: CatchupSignal[] = [];
  const openOrDraft = input.pullRequests.filter((pr) => pr.state === "open" || pr.state === "draft");
  const merged = input.pullRequests.filter((pr) => pr.state === "merged");
  const closed = input.pullRequests.filter((pr) => pr.state === "closed");

  const hasPrMerged = merged.length > 0 && openOrDraft.length === 0;
  const hasPrClosed = closed.length > 0 && openOrDraft.length === 0 && merged.length === 0;

  if (hasPrMerged) {
    signals.push({
      code: "pr_merged",
      severity: "high",
      summary: `${merged.map((pr) => pr.key).join(", ")} merged while ticket is still ${input.category ?? "open"}`,
    });
  }
  if (hasPrClosed) {
    signals.push({
      code: "pr_closed",
      severity: "high",
      summary: `${closed.map((pr) => pr.key).join(", ")} closed without merging`,
    });
  }
  for (const pr of openOrDraft) {
    if (pr.checks?.state === "failing") {
      signals.push({
        code: "pr_checks_failing",
        severity: "high",
        summary: `checks failing on ${pr.key}${pr.checks.failing.length ? `: ${pr.checks.failing.join(", ")}` : ""}`,
      });
    }
  }
  if (input.git && input.git.overlappingFiles.length > 0 && !hasPrMerged) {
    const sample = input.git.overlappingFiles.slice(0, 3).join(", ");
    const more = input.git.overlappingFiles.length > 3 ? ` (+${input.git.overlappingFiles.length - 3} more)` : "";
    signals.push({
      code: "files_overlapped",
      severity: "high",
      summary: `${input.git.defaultBranch} modified ${input.git.overlappingFiles.length} overlapping file${input.git.overlappingFiles.length === 1 ? "" : "s"}: ${sample}${more}`,
    });
  }
  if (input.claim?.silent) {
    signals.push({
      code: "claim_silent",
      severity: "medium",
      summary: `held by ${input.claim.heldBy} · silent ${formatAgo(input.claim.idleSeconds)}`,
    });
  }
  if (input.git && !hasPrMerged) {
    // Prefer the live local branch's distance behind defaultBranch so a rebased branch is not
    // flagged just because its recorded base was not refreshed; fall back to behindBase when absent.
    const behind = input.git.branchExists
      ? (input.git.behindDefault ?? input.git.behindBase)
      : input.git.behindBase;
    if (behind !== null && behind >= input.behindThreshold) {
      const origin = input.git.branchExists && input.git.behindDefault !== null ? "branch" : "recorded base";
      signals.push({
        code: "branch_drifted",
        severity: "medium",
        summary: `${origin} is ${behind} commit${behind === 1 ? "" : "s"} behind ${input.git.defaultBranch}`,
      });
    }
  }
  if (input.branch && input.git && !input.git.branchExists && merged.length === 0 && openOrDraft.length === 0) {
    signals.push({
      code: "branch_missing",
      severity: "medium",
      summary: `recorded branch ${input.branch.name} not found locally`,
    });
  }
  if (input.worklog.standing && input.worklog.standing !== "current") {
    signals.push({
      code: "worklog_stale",
      severity: "info",
      summary: `worklog is ${input.worklog.standing}`,
    });
  }
  if (input.category === "review" && !hasPrMerged) {
    signals.push({
      code: "in_review",
      severity: "info",
      summary: "waiting in review",
    });
  }

  const codes = new Set(signals.map((s) => s.code));
  const posture: CatchupPosture = codes.has("pr_merged")
    ? "likely_done"
    : codes.has("pr_closed")
      ? "review_drop"
      : codes.has("files_overlapped") || codes.has("branch_drifted") || codes.has("branch_missing") || codes.has("pr_checks_failing")
        ? "needs_reconcile"
        : codes.has("claim_silent") || codes.has("worklog_stale") || codes.has("in_review")
          ? "resume"
          : "fresh";

  return { signals, posture };
}

function worstSeverity(signals: readonly CatchupSignal[]): number {
  if (signals.length === 0) return 99;
  return Math.min(...signals.map((s) => SEVERITY_RANK[s.severity]));
}

/** Build a read-only catch-up briefing for one ticket, an epic/parent subtree, or the workspace. */
export function catchupReport(store: WorkspaceStore, options: CatchupOptions = {}): CatchupReport {
  const behindThreshold = options.behindThreshold ?? DEFAULT_BEHIND_THRESHOLD;
  if (!Number.isInteger(behindThreshold) || behindThreshold < 1) {
    throw new StapleError("validation", `behindThreshold must be a positive integer; got ${String(options.behindThreshold)}.`);
  }
  if (options.ref !== undefined && !options.ref.trim()) {
    throw new StapleError("validation", "A ticket or epic ref cannot be blank.");
  }
  const asOf = options.now ?? nowIso();

  return store.readScope(() => {
    let scope: CatchupScope;
    let issues: Issue[];
    let targetId: string | null = null;

    if (options.ref !== undefined) {
      const target = store.getIssue(options.ref);
      targetId = target.id;
      scope = { kind: "issue", ref: target.identifier, title: target.title };
      const descIds = new Set(descendantIds(store, target.id));
      if (descIds.size > 0) {
        const openDescendants = store
          .listIssues({})
          .filter((issue) => descIds.has(issue.id) && issue.kind !== IDEA_KIND && issue.kind !== MILESTONE_KIND);
        issues = [target, ...openDescendants];
      } else {
        issues = [target];
      }
    } else {
      scope = { kind: "workspace" };
      issues = store
        .listIssues({})
        .filter((issue) => issue.kind !== IDEA_KIND && issue.kind !== MILESTONE_KIND);
    }

    const issueIds = issues.map((issue) => issue.id);
    const silentThresholdSeconds = Number(store.getSetting(SILENT_CLAIM_SETTING)) * 60;
    const activeIds = issues
      .filter((issue) => issue.checkoutAgent && store.categoryOf(issue.status) === "active")
      .map((issue) => issue.id);
    const claims = store.claimActivityFor(activeIds);
    const branches = ticketBranches(store, issueIds);
    const pullRequests = store.externalLinks().pullRequests();
    const blockers = store.unresolvedBlockersFor(issueIds);
    const dependents = store.openDependentsFor(issueIds);
    const docs = readDocs(store, issueIds);
    const parents = readParentIdentifiers(store, issues);

    const repoDir = inferRepoDir(store, options.repoDir);
    const gitInspector = createGitInspector(repoDir, [...branches.values()]);

    let entries: CatchupEntry[] = issues.map((issue) => {
      const category = store.categoryOf(issue.status);
      const open = category === null || !RESOLVED_CATEGORIES.has(category);
      const rawClaim = claims.get(issue.id);
      const claim: CatchupClaim | null = rawClaim
        ? (() => {
            const heldSeconds = issue.checkoutAt ? secondsBetween(issue.checkoutAt, asOf) : rawClaim.heldSeconds;
            const idleSeconds = secondsBetween(rawClaim.lastActivityAt, asOf);
            return {
              heldBy: rawClaim.heldBy,
              heldSeconds,
              idleSeconds,
              lastActivityAt: rawClaim.lastActivityAt,
              silent: idleSeconds >= silentThresholdSeconds,
            };
          })()
        : null;
      const issueDocs = docs.get(issue.id);
      const worklogDoc = issueDocs?.get(WORKLOG_KEY);
      const filesTouched = parseFilesTouched(worklogDoc?.body);
      const worklog: CatchupWorklog = {
        revision: worklogDoc?.revision ?? null,
        writtenAt: worklogDoc?.createdAt ?? null,
        author: worklogDoc?.author ?? null,
        standing: worklogStandingFor(issue, category, worklogDoc, rawClaim?.lastActivityAt ?? null),
        filesTouched,
      };
      const branch = branches.get(issue.id) ?? null;
      const git = branch ? gitInspector.inspect(branch, filesTouched) : null;
      const prs = (pullRequests.get(issue.id) ?? []).map(toCatchupPr);
      const { signals, posture } = deriveSignalsAndPosture({
        open,
        category,
        claim,
        worklog,
        branch,
        git,
        pullRequests: prs,
        behindThreshold,
      });

      return {
        ref: issue.identifier,
        title: issue.title,
        kind: issue.kind,
        status: issue.status,
        statusCategory: category,
        parent: issue.parentId ? (parents.get(issue.parentId) ?? null) : null,
        updatedAt: issue.updatedAt,
        ageSeconds: secondsBetween(issue.updatedAt, asOf),
        claim,
        worklog,
        hasPlan: issueDocs?.has(PLAN_KEY) ?? false,
        blockedBy: blockers.get(issue.id) ?? [],
        blocks: dependents.get(issue.id) ?? [],
        branch,
        git,
        pullRequests: prs,
        signals,
        posture,
      };
    });

    if (scope.kind === "workspace" && !options.all) {
      entries = entries.filter((entry) => entry.signals.length > 0);
    }

    entries.sort((a, b) => {
      if (targetId !== null) {
        const aIsTarget = a.ref === (scope.kind === "issue" ? scope.ref : "");
        const bIsTarget = b.ref === (scope.kind === "issue" ? scope.ref : "");
        if (aIsTarget !== bIsTarget) return aIsTarget ? -1 : 1;
      }
      return (
        POSTURE_RANK[a.posture] - POSTURE_RANK[b.posture] ||
        worstSeverity(a.signals) - worstSeverity(b.signals) ||
        b.ageSeconds - a.ageSeconds ||
        a.ref.localeCompare(b.ref)
      );
    });

    const counts = {
      total: entries.length,
      likely_done: 0,
      review_drop: 0,
      needs_reconcile: 0,
      resume: 0,
      fresh: 0,
    };
    for (const entry of entries) counts[entry.posture] += 1;

    return {
      workspace: store.slug,
      scope,
      asOf,
      behindThreshold,
      defaultBranch: gitInspector.defaultBranch?.name ?? null,
      counts,
      entries,
    };
  });
}

/** Crisp, scannable catch-up briefing for the terminal and MCP text responses. */
export function catchupText(report: CatchupReport): string {
  const lines: string[] = [];
  const header =
    report.scope.kind === "issue"
      ? `Catch-up: ${report.scope.ref} ${report.scope.title}`
      : `Catch-up: workspace ${report.workspace}`;
  const meta = report.defaultBranch ? ` (default: ${report.defaultBranch}, drift >= ${report.behindThreshold})` : "";
  lines.push(`${header}${meta}`);

  if (report.entries.length === 0) {
    lines.push("Nothing needs catch-up.");
    return lines.join("\n");
  }

  for (const entry of report.entries) {
    lines.push("");
    lines.push(`[${POSTURE_LABEL[entry.posture]}] ${entry.ref} (${entry.status}) · ${entry.title}`);
    for (const signal of entry.signals) {
      lines.push(`  ! ${signal.summary}`);
    }
    if (entry.signals.length === 0) {
      lines.push(`  ok  no drift or staleness signals (updated ${formatAgo(entry.ageSeconds)} ago)`);
    }
    if (entry.branch) {
      const parts = [`branch ${entry.branch.name}`];
      if (entry.branch.base) parts.push(`base ${entry.branch.base}`);
      if (entry.git) {
        const behind = entry.git.branchExists ? (entry.git.behindDefault ?? entry.git.behindBase) : entry.git.behindBase;
        if (behind !== null) parts.push(`${behind} behind ${entry.git.defaultBranch}`);
        if (entry.git.aheadOfDefault !== null) parts.push(`${entry.git.aheadOfDefault} ahead`);
        if (!entry.git.branchExists) parts.push("not local");
      }
      lines.push(`  git  ${parts.join(" · ")}`);
      if (entry.git && entry.git.overlappingFiles.length > 0) {
        lines.push(`  overlap  ${entry.git.overlappingFiles.join(", ")}`);
      }
    }
    if (entry.pullRequests.length > 0) {
      for (const pr of entry.pullRequests) {
        const checks = pr.checks ? ` · checks ${pr.checks.state}` : "";
        lines.push(`  pr   ${pr.key} (${pr.state ?? "unknown"}${checks}) ${pr.url}`);
      }
    }
    if (entry.claim) {
      lines.push(`  claim  @${entry.claim.heldBy} · held ${formatAgo(entry.claim.heldSeconds)} · silent ${formatAgo(entry.claim.idleSeconds)}`);
    }
    if (entry.worklog.revision !== null || entry.worklog.standing !== null) {
      const standing = entry.worklog.standing ? ` (${entry.worklog.standing})` : "";
      const rev = entry.worklog.revision !== null ? `r${entry.worklog.revision}` : "none";
      const files = entry.worklog.filesTouched.length > 0 ? ` · files: ${entry.worklog.filesTouched.join(", ")}` : "";
      lines.push(`  worklog  ${rev}${standing}${files}`);
    }
    if (entry.blockedBy.length > 0) lines.push(`  blocked by  ${entry.blockedBy.join(", ")}`);
    if (entry.blocks.length > 0) lines.push(`  blocks (check before DROP)  ${entry.blocks.join(", ")}`);
  }

  return lines.join("\n");
}
