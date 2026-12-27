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

const diffs = new Map<string, Set<string>>();
function changedFiles(dir: string, base: string, head: string, compareTrees = false) {
  const key = JSON.stringify([dir, base, head, compareTrees]);
  const cached = diffs.get(key);
  if (cached) return cached;
  const range = compareTrees ? ["--no-renames", base, head] : [base + "..." + head];
  const output = git(dir, ["diff", "--name-only", "-z", "--no-ext-diff", ...range, "--"]);
  if (output === null) return null;
  const paths = new Set(output.split("\0").filter(Boolean));
  if (diffs.size >= 256) diffs.delete(diffs.keys().next().value!);
  diffs.set(key, paths);
  return paths;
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
  if (dir) {
    const output = git(dir, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/remotes"]);
    for (const line of output?.split("\n") ?? []) {
      const [ref, sha] = line.split(" ");
      if (ref && sha) refs.set(ref, sha);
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
  return (branch: TicketBranch, review: boolean, inbox?: { parent?: StackParent }) => {
    const head = resolve(branch.name);
    if (!dir || !head) return null;
    const merged = review && !!main && git(dir, ["merge-base", "--is-ancestor", head, main]) !== null;
    if (merged) return { merged, paths: [], head };
    const base = (branch.base && /^[0-9a-f]{7,64}$/i.test(branch.base)
      ? git(dir, ["rev-parse", "--verify", branch.base + "^{commit}"])?.trim() : null) || main;
    const paths = base && changedFiles(dir, base, head);
    if (!paths) return null;
    // Three-dot history can include a squash already on main or a stack parent's edits.
    // Only attach context to Inbox reads. Do not subtract paths from pickup predictions.
    const inherited = new Map<string, string>();
    if (inbox && paths.size) {
      const parent = inbox.parent;
      const hasParent = parent && parent.branch === branch.name && parent.head === head
        && resolve(parent.parentBranch) === parent.parentHead && parent.parentHead !== head
        && git(dir, ["merge-base", "--is-ancestor", parent.parentHead, head]) !== null;
      const targetChanges = main && changedFiles(dir, main, head, true);
      const parentChanges = hasParent && changedFiles(dir, parent.parentHead, head, true);
      for (const path of paths) {
        if (targetChanges && !targetChanges.has(path)) inherited.set(path, "default branch");
        else if (parentChanges && !parentChanges.has(path)) inherited.set(path, parent.parentBranch);
      }
    }
    return { merged, paths, inherited, head };
  };
}
