import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readConfig } from "../config/file.js";
import { stapleHome } from "../config/home.js";
import { withHub } from "./hub-read.js";
import { commonDirectory } from "./main-line-guard.js";
import { isCheckoutBacked } from "./repo-identity.js";
import { repositoryName } from "./repository-name.js";
import { sourceCache, sourceGit } from "./source-cache.js";
import { readRegistered } from "./workspace-tickets.js";

type Remote = { name: string; remote: string };
type Location = { gitDir: string; remote: string };
export type SourceRepo = Location & {
  ref: string; commit: string; lastFetchAt: string | null; shallow: boolean; boundary: string;
};
type Target = { repository: string; branch?: string };

async function stamp(path: string) {
  const file = await stat(path, { bigint: true }).catch(() => null);
  return file ? `${file.ino}:${file.mtimeNs}:${file.ctimeNs}:${file.size}` : "";
}

const remoteCache = sourceCache<Remote[]>();
async function remotes(gitDir: string) {
  const config = join(gitDir, "config");
  return remoteCache([gitDir, await stamp(config)], async () => {
    const raw = await sourceGit(gitDir, ["config", "--no-includes", "--file", config, "-z",
      "--get-regexp", "^remote\\..*\\.url$"]).catch(error => {
      if (error.code === 1) return "";
      throw error;
    });
    return raw.split("\0").flatMap(entry => {
      const match = /^remote\.(.+)\.url\n(.+)$/.exec(entry);
      if (!match) return [];
      const [, remote, url] = match;
      // An unqualified host/path in git config is a relative checkout.
      if (!/^(?:(?:https?|ssh|git):\/\/|[^/@:]+@[^:/]+:)/i.test(url!)) return [];
      const name = repositoryName(url!);
      return name && remote && !remote.includes("..") ? [{ name, remote }] : [];
    });
  });
}

async function registered(home: string) {
  const dirs = withHub(home, [] as string[], hub => {
    const rows = hub.prepare("SELECT prefix FROM workspaces WHERE repository_id IS NOT NULL ORDER BY last_seen_at DESC, slug").all();
    return rows.flatMap(row => {
      try {
        const dir = readRegistered(hub, "prefix", String(row.prefix), (_, ws) =>
          isCheckoutBacked(ws.path, home) ? commonDirectory(dirname(dirname(ws.path))) : null, { home });
        return dir ? [dir] : [];
      } catch { return []; } // One inaccessible checkout cannot hide the rest.
    });
  });
  return (await Promise.all([...new Set(dirs)].map(async gitDir =>
    (await remotes(gitDir).catch(() => [])).map(remote => ({ gitDir, ...remote }))))).flat();
}

export async function sourceRepositories() {
  const home = stapleHome();
  const names = Object.keys(readConfig(home).config.sources.repositories);
  return [...new Set([...names, ...(await registered(home)).map(r => r.name)])].sort();
}

const directories = sourceCache<string>();
async function mappedDirectory(path: string) {
  // No accidental walk up to an unrelated parent when the configured clone is gone.
  const dot = await stat(join(path, ".git")).catch(() => null);
  if (!dot && !await stamp(join(path, "HEAD"))) return null;
  return directories([path, dot?.ino, dot?.isFile() && dot.mtimeMs], async () =>
    (await sourceGit(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim());
}

const refs = sourceCache<Map<string, string>>();
const shallow = sourceCache<boolean>();
async function resolveRef(location: Location, branch?: string): Promise<SourceRepo | null> {
  const { gitDir, remote } = location;
  const prefix = "refs/remotes/" + remote + "/";
  const head = await readFile(join(gitDir, prefix, "HEAD"), "utf8").catch(() => "");
  const target = head.trim().replace(/^ref: /, "");
  const explicit = !branch ? [] : branch.startsWith("refs/") ? [branch] :
    branch.startsWith(remote + "/") ? ["refs/remotes/" + branch] : [prefix + branch, "refs/heads/" + branch];
  const candidates = [...new Set([
    ...explicit,
    ...(target.startsWith(prefix) && !target.includes("..") ? [target] : []),
    prefix + "HEAD", prefix + "main", prefix + "master", "refs/heads/main", "refs/heads/master",
  ])];
  const files = ["packed-refs", "reftable/tables.list", ...candidates];
  const [signature, fetch, boundary] = await Promise.all([
    Promise.all(files.map(file => stamp(join(gitDir, file)))),
    stat(join(gitDir, "FETCH_HEAD")).catch(() => null),
    stamp(join(gitDir, "shallow")),
  ]);
  // One batch covers the whole fallback chain. No per-ref rev-parse, even on a cold poll.
  const found = await refs([gitDir, candidates, signature], async () => {
    const result = new Map<string, string>();
    const raw = await sourceGit(gitDir, ["--git-dir", gitDir, "for-each-ref", "--format=%(refname) %(objectname)", ...candidates]);
    for (const row of raw.trim().split("\n")) {
      const [name, sha] = row.split(" ");
      if (name && sha) result.set(name, sha);
    }
    return result;
  });
  const ref = candidates.find(name => found.has(name));
  if (!ref) return null;
  const isShallow = await shallow([gitDir, boundary], async () =>
    (await sourceGit(gitDir, ["--git-dir", gitDir, "rev-parse", "--is-shallow-repository"])).trim() === "true");
  return { ...location, ref, commit: found.get(ref)!, lastFetchAt: fetch?.mtime.toISOString() ?? null, shallow: isShallow, boundary };
}

// Share one registry walk across a scan. A later scan sees new and moved workspaces.
export function sourceResolver() {
  const home = stapleHome();
  const local = readConfig(home).config.sources.repositories;
  let discovered: ReturnType<typeof registered> | undefined;
  return (source: Target) => resolve(source, local, () => discovered ??= registered(home));
}

export function resolveSourceRepository(source: Target) {
  return sourceResolver()(source);
}

async function resolve(source: Target, local: Record<string, string>, discover: () => ReturnType<typeof registered>): Promise<SourceRepo | null> {
  const name = repositoryName(source.repository);
  if (!name) return null;
  const path = local[name];
  if (path) {
    const gitDir = await mappedDirectory(path).catch(() => null);
    if (gitDir) {
      const known = await remotes(gitDir).catch(() => []);
      const remote = known.find(r => r.name === name)?.remote ?? (known.length === 1 ? known[0]!.remote : "origin");
      const result = await resolveRef({ gitDir, remote }, source.branch).catch(() => null);
      if (result) return result;
    }
  }
  for (const repo of await discover()) {
    if (repo.name !== name) continue;
    const result = await resolveRef(repo, source.branch).catch(() => null);
    if (result) return result;
  }
  return null;
}

// Directory mtime alone misses replacement of an existing loose tag and
// changes under namespaced tags. Packed tags may change without moving a branch.
async function tagStamp(gitDir: string) {
  const dir = join(gitDir, "refs/tags");
  const files = await readdir(dir, { recursive: true }).catch(() => []);
  return Promise.all([join(gitDir, "packed-refs"), join(gitDir, "reftable/tables.list"), dir, ...files.sort().map(file => join(dir, file))].map(stamp));
}

const tags = sourceCache<string>(64);
export async function tagRefs(repo: SourceRepo, pattern: string, sort = "-v:refname", merged = true) {
  const { gitDir, commit, boundary } = repo;
  return tags([gitDir, commit, boundary, pattern, sort, merged, await tagStamp(gitDir)], () =>
    sourceGit(gitDir, ["--git-dir", gitDir, "tag", "--list", pattern, ...(merged ? ["--merged", commit] : []), "--sort=" + sort,
      "--format=%(refname:strip=2) %(objectname) %(*objectname)"]));
}
