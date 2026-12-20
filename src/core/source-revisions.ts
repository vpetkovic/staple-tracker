import { createHash } from "node:crypto";
import { matchesGlob } from "node:path";
import { sourceCache, sourceGit } from "./source-cache.js";
import { resolveSourceRepository, type SourceRepo } from "./source-repositories.js";
import type { SourceDefinition } from "./sources.js";

export type GitSource = Extract<SourceDefinition, { repository: string }>;
export interface SourcePin {
  commit?: string | null;
  digest?: string | null;
  number?: number | null;
  tag?: string | null;
  at?: string | null;
}
export interface RevisionEntry {
  at: string;
  commit?: string;
  message?: string;
  actor?: string;
  number?: number;
  prNumber?: number;
}
export interface SourceRevision extends SourcePin {
  state: "current" | "behind" | "may_be_behind" | "ahead" | "unknown" | "not_tracked_here";
  label?: string;
  message?: string;
  ref?: string;
  lastFetchAt?: string | null;
  newestAt?: string;
  delta?: number;
  history?: RevisionEntry[];
  warnings?: string[];
  draftCount?: number;
  newestDraftAt?: string;
}

const commands = sourceCache<string>(512);
function read(repo: SourceRepo, args: string[]) {
  return commands([repo.gitDir, repo.boundary, args], () => sourceGit(repo.gitDir, ["--git-dir", repo.gitDir, ...args]));
}

export async function resolveHistoricalCommit(gitDir: string, ref: string, beforeIso: string): Promise<string | null> {
  if (!Number.isFinite(Date.parse(beforeIso)) || ref.startsWith("-")) return null;
  const result = await sourceGit(gitDir, ["--git-dir", gitDir, "rev-list", "-1", "--before=" + beforeIso, ref, "--"]);
  return result.trim() || null;
}

const trees = sourceCache<{ digest: string; warnings: string[] }>();
function tree(repo: SourceRepo, commit: string, paths: string[]) {
  return trees([repo.gitDir, commit, paths], async () => {
    // ls-tree accepts directory prefixes, but unlike rev-list it does not expand
    // wildcard pathspecs. Read their common directories and filter the tree rows.
    const prefixes = paths.map(path => path.split(/[*?[]/, 1)[0]!).map((prefix, i) =>
      prefix === paths[i] ? prefix : prefix.slice(0, prefix.lastIndexOf("/") + 1));
    const args = [commit, "--", ...(prefixes.includes("") ? [] : new Set(prefixes))];
    const command = ["--git-dir", repo.gitDir, "ls-tree", "-r"];
    const raw = await sourceGit(repo.gitDir, [...command, ...args]);
    // Match quoted Unicode and special filenames by their unquoted spelling,
    // while hashing the original ls-tree output byte for byte.
    const names = raw.includes('\t"') ? (await sourceGit(repo.gitDir, [...command, "-z", "--name-only", ...args])).split("\0") : null;
    const missing = new Set(paths);
    const digest = createHash("sha256");
    for (const [index, row] of raw.split("\n").entries()) {
      if (!row) continue;
      const file = names?.[index] ?? row.slice(row.indexOf("\t") + 1);
      let selected = false;
      for (const path of paths) {
        if (file === path || file.startsWith(path + "/") || (/[*?[]/.test(path) && matchesGlob(file, path))) {
          missing.delete(path);
          selected = true;
        }
      }
      if (selected) digest.update(row + "\n");
    }
    return { digest: digest.digest("hex"), warnings: [...missing].map(path => `No files match ${path}`) };
  });
}

async function changes(repo: SourceRepo, range: string, paths: string[], firstParent: boolean, limit: number) {
  const flags = firstParent ? ["--first-parent"] : [];
  const args = [range, "--", ...paths];
  const [count, log] = await Promise.all([
    read(repo, ["rev-list", ...flags, "--count", ...args]),
    read(repo, ["log", ...flags, "-" + limit, "--format=%H%x00%aI%x00%s", ...args]),
  ]);
  const history = log.trimEnd().split("\n").filter(Boolean).map(line => {
    const [commit, at, message] = line.split("\0");
    return { commit: commit!, at: at!, message };
  });
  return { count: Number(count), history };
}

const ancestry = sourceCache<boolean>();
function ancestor(repo: SourceRepo, a: string, b: string) {
  return ancestry([repo.gitDir, repo.boundary, a, b], async () => {
    try { await read(repo, ["merge-base", "--is-ancestor", a, b]); return true; }
    catch (error) {
      if ((error as { code?: number }).code === 1) return false;
      throw error;
    }
  });
}

async function compare(repo: SourceRepo, source: GitSource, revision: SourceRevision, pin?: SourcePin): Promise<SourceRevision> {
  const current = revision.commit;
  if (!current || !pin?.commit || current === pin.commit || (revision.digest && revision.digest === pin.digest)) return revision;
  const previous = pin.commit;
  if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/i.test(previous)) return { ...revision, state: "unknown", message: "Invalid recorded commit" };
  try { await read(repo, ["cat-file", "-e", previous + "^{commit}"]); }
  catch { return { ...revision, state: "ahead", message: "Ahead of this computer, fetch to compare" }; }
  if (await ancestor(repo, current, previous)) {
    return { ...revision, state: "ahead",
      message: `Verified at ${pin.tag ?? previous.slice(0, 7)} on another computer; ${source.repository} here is at ${current.slice(0, 7)}` };
  }
  if (!await ancestor(repo, previous, current)) {
    return { ...revision, state: "unknown", message: `its recorded revision is not in ${source.repository}` };
  }
  const delta = await changes(repo, previous + ".." + current, source.paths ?? [], source.kind === "paths", 100);
  if (!delta.count && source.paths) return revision;
  return { ...revision, state: "behind", delta: delta.count, history: delta.history };
}

export async function readGitRevision(source: GitSource, pin?: SourcePin): Promise<SourceRevision> {
  const repo = await resolveSourceRepository(source);
  if (!repo) return { state: "not_tracked_here", message: "Not tracked here" };
  return revisionAt(repo, source, pin);
}

export async function revisionAt(repo: SourceRepo, source: GitSource, pin?: SourcePin): Promise<SourceRevision> {
  const { ref, commit, lastFetchAt } = repo;
  try {
    if (source.kind !== "paths") return { state: "unknown" };
    const [content, latest] = await Promise.all([
      tree(repo, commit, source.paths),
      changes(repo, commit, source.paths, true, 1),
    ]);
    return await compare(repo, source, {
      state: "current", ref, commit, lastFetchAt, ...content, newestAt: latest.history[0]?.at,
      ...(repo.shallow ? { label: commit.slice(0, 7) } : { label: "r" + latest.count, number: latest.count }),
    }, pin);
  } catch {
    // Git failures can contain private paths. Never expose stderr to a client.
    return { state: "unknown", ref, lastFetchAt, message: "Could not read this revision" };
  }
}
