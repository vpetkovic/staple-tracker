import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { commonDirectory } from "../main-line-guard.js";
import { repositoryName } from "../repository-name.js";
import type { TicketBranch } from "../ticket-branch.js";

// These calls run on synchronous store reads. Never fetch a missing object or inherit
// the caller's checkout. Use the common Git directory so linked worktrees share refs.
function git(dir: string, args: string[]) {
  const result = spawnSync("git", ["--git-dir", dir, ...args], {
    cwd: dir, encoding: "utf8", timeout: 3000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_DIR: undefined, GIT_COMMON_DIR: undefined, GIT_WORK_TREE: undefined,
      GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" },
  });
  return result.status === 0 ? result.stdout : null;
}

export function gitDirectory(path: string | undefined) {
  try { return path ? commonDirectory(path) : null; } catch { return null; }
}

const remoteCache = new Map<string, { stamp: string; names: Set<string> }>();
function remotes(dir: string) {
  const config = join(dir, "config");
  const info = statSync(config, { throwIfNoEntry: false, bigint: true });
  const stamp = `${info?.ino}:${info?.ctimeNs}`;
  const cached = remoteCache.get(dir);
  if (cached?.stamp === stamp) return cached.names;
  const raw = git(dir, ["config", "--no-includes", "--file", config, "-z", "--get-regexp", "^remote\\..*\\.url$"]);
  const names = new Set<string>();
  for (const entry of raw?.split("\0") ?? []) {
    const url = entry.split("\n")[1];
    if (!url || !/^(?:(?:https?|ssh|git):\/\/|[^/@:]+@[^:/]+:)/i.test(url)) continue;
    const name = repositoryName(url);
    if (name) names.add(name);
  }
  remoteCache.set(dir, { stamp, names });
  return names;
}

export function sameCheckout(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const names = remotes(a);
  return names.size > 0 && [...remotes(b)].some(name => names.has(name));
}

const FULL_COMMIT_HEX = /^[0-9a-f]{40,64}$/i;
const EMPTY_PATHS = new Set<string>();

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

function gitDirKey(dir: string): string {
  const info = statSync(dir, { throwIfNoEntry: false, bigint: true });
  return info ? `${dir}:${info.dev}:${info.ino}` : dir;
}

const diffs = new Map<string, Set<string>>();
const verifiedCommits = new Map<string, string>();
const ancestorCache = new Map<string, boolean>();

function changedFiles(dir: string, dirKey: string, base: string, head: string, compareTrees = false) {
  if (base === head) return EMPTY_PATHS;
  const key = JSON.stringify([dirKey, base, head, compareTrees]);
  const cached = lruGet(diffs, key);
  if (cached) return cached;
  const range = compareTrees ? ["--no-renames", base, head] : [base + "..." + head];
  const output = git(dir, ["diff", "--name-only", "-z", "--no-ext-diff", ...range, "--"]);
  if (output === null) return null;
  const paths = new Set(output.split("\0").filter(Boolean));
  lruSet(diffs, key, paths, 512);
  return paths;
}

function verifyCommit(dir: string, dirKey: string, ref: string, knownShas: ReadonlySet<string>): string | null {
  const key = `${dirKey}:${ref}`;
  const cached = lruGet(verifiedCommits, key);
  if (cached !== undefined) return cached;
  if (FULL_COMMIT_HEX.test(ref) && knownShas.has(ref.toLowerCase())) {
    const sha = ref.toLowerCase();
    lruSet(verifiedCommits, key, sha, 2048);
    return sha;
  }
  const verified = git(dir, ["rev-parse", "--verify", ref + "^{commit}"])?.trim();
  if (!verified) return null;
  lruSet(verifiedCommits, key, verified, 2048);
  return verified;
}

function isAncestor(dir: string, dirKey: string, ancestorSha: string, descendantSha: string): boolean {
  if (ancestorSha === descendantSha) return true;
  const key = `${dirKey}:${ancestorSha}:${descendantSha}`;
  const cached = lruGet(ancestorCache, key);
  if (cached !== undefined) return cached;
  const result = git(dir, ["merge-base", "--is-ancestor", ancestorSha, descendantSha]) !== null;
  lruSet(ancestorCache, key, result, 4096);
  return result;
}

export interface StackParent {
  branch: string;
  head: string;
  parentBranch: string;
  parentHead: string;
}

/** Resolve all local and remote-tracking names once per scan, including packed refs. */
export function branchReader(dir: string | null) {
  const refs = new Map<string, string>();
  const knownShas = new Set<string>();
  const dirKey = dir ? gitDirKey(dir) : "";
  if (dir) {
    const output = git(dir, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/remotes"]);
    for (const line of output?.split("\n") ?? []) {
      const [ref, sha] = line.split(" ");
      if (ref && sha) {
        refs.set(ref, sha);
        knownShas.add(sha);
      }
    }
  }
  const main = refs.get("refs/remotes/origin/HEAD") ?? refs.get("refs/heads/main") ?? refs.get("refs/heads/master")
    ?? refs.get("refs/remotes/origin/main") ?? refs.get("refs/remotes/origin/master");
  const tracking = new Map<string, string>();
  for (const [ref, sha] of refs) {
    const name = /^refs\/remotes\/[^/]+\/(.+)$/.exec(ref)?.[1];
    if (name && (!tracking.has(name) || ref.startsWith("refs/remotes/origin/"))) tracking.set(name, sha);
  }
  const resolve = (name: string) => refs.get("refs/heads/" + name) ?? tracking.get(name);
  let mergedBatched = false;
  const isMergedIntoMain = (head: string): boolean => {
    if (!dir || !main) return false;
    if (head === main) return true;
    const key = `${dirKey}:${head}:${main}`;
    const cached = lruGet(ancestorCache, key);
    if (cached !== undefined) return cached;
    // Batch all ref merge-checks against main in ONE `for-each-ref %(ahead-behind:main)` call
    // on the first cache miss of a scan (Git 2.41+); falls back to `merge-base --is-ancestor`.
    if (!mergedBatched) {
      mergedBatched = true;
      const out = git(dir, ["for-each-ref", `--format=%(objectname)\t%(ahead-behind:${main})`, "refs/heads", "refs/remotes"]);
      if (out !== null) {
        for (const line of out.split("\n")) {
          if (!line) continue;
          const [sha, pair] = line.split("\t");
          const match = pair ? /^(\d+)\s+(\d+)$/.exec(pair.trim()) : null;
          if (sha && match) {
            lruSet(ancestorCache, `${dirKey}:${sha}:${main}`, Number(match[1]) === 0, 4096);
          }
        }
        const populated = lruGet(ancestorCache, key);
        if (populated !== undefined) return populated;
      }
    }
    return isAncestor(dir, dirKey, head, main);
  };
  return (branch: TicketBranch, review: boolean, inbox?: { parent?: StackParent }) => {
    const head = resolve(branch.name);
    if (!dir || !head) return null;
    const merged = review && !!main && isMergedIntoMain(head);
    if (merged) return { merged, paths: [], head };
    const base = (branch.base && /^[0-9a-f]{7,64}$/i.test(branch.base)
      ? verifyCommit(dir, dirKey, branch.base, knownShas) : null) || main;
    const paths = base && changedFiles(dir, dirKey, base, head);
    if (!paths) return null;
    // Three-dot history can include a squash already on main or a stack parent's edits.
    // Only attach context to Inbox reads. Do not subtract paths from pickup predictions.
    const inherited = new Map<string, string>();
    if (inbox && paths.size) {
      const parent = inbox.parent;
      const hasParent = parent && parent.branch === branch.name && parent.head === head
        && resolve(parent.parentBranch) === parent.parentHead && parent.parentHead !== head
        && isAncestor(dir, dirKey, parent.parentHead, head);
      const targetChanges = main && changedFiles(dir, dirKey, main, head, true);
      const parentChanges = hasParent && changedFiles(dir, dirKey, parent.parentHead, head, true);
      for (const path of paths) {
        if (targetChanges && !targetChanges.has(path)) inherited.set(path, "default branch");
        else if (parentChanges && !parentChanges.has(path)) inherited.set(path, parent.parentBranch);
      }
    }
    return { merged, paths, inherited, head };
  };
}
