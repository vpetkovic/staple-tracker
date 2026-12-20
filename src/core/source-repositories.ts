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
      const dir = readRegistered(hub, "prefix", String(row.prefix), (_, ws) =>
        isCheckoutBacked(ws.path, home) ? commonDirectory(dirname(dirname(ws.path))) : null, { home });
      return dir ? [dir] : [];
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
  const candidates = [
    ...(branch ? branch.startsWith("refs/") ? [branch] : [prefix + branch, "refs/heads/" + branch] : []),
    ...(target.startsWith(prefix) && !target.includes("..") ? [target] : []),
    prefix + "HEAD", prefix + "main", prefix + "master", "refs/heads/main", "refs/heads/master",
  ];
  const files = ["packed-refs", ...candidates];
  const signature = await Promise.all(files.map(file => stamp(join(gitDir, file))));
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
  const fetch = await stat(join(gitDir, "FETCH_HEAD")).catch(() => null);
  const boundary = await stamp(join(gitDir, "shallow"));
  const isShallow = await shallow([gitDir, boundary], async () =>
    (await sourceGit(gitDir, ["--git-dir", gitDir, "rev-parse", "--is-shallow-repository"])).trim() === "true");
  return { ...location, ref, commit: found.get(ref)!, lastFetchAt: fetch?.mtime.toISOString() ?? null, shallow: isShallow, boundary };
}

export async function resolveSourceRepository(source: Target): Promise<SourceRepo | null> {
  const home = stapleHome();
  const name = repositoryName(source.repository);
  if (!name) return null;
  const path = readConfig(home).config.sources.repositories[name];
  if (path) {
    const gitDir = await mappedDirectory(path).catch(() => null);
    if (gitDir) {
      const remote = (await remotes(gitDir).catch(() => [])).find(r => r.name === name)?.remote ?? "origin";
      return resolveRef({ gitDir, remote }, source.branch).catch(() => null);
    }
  }
  for (const repo of await registered(home)) {
    if (repo.name !== name) continue;
    const result = await resolveRef(repo, source.branch).catch(() => null);
    if (result) return result;
  }
  return null;
}

// Directory mtime alone misses replacement of an existing loose tag and
// changes under namespaced tags. Packed tags may change without moving a branch.
export async function tagStamp(gitDir: string) {
  const dir = join(gitDir, "refs/tags");
  const files = await readdir(dir, { recursive: true }).catch(() => []);
  return Promise.all([join(gitDir, "packed-refs"), dir, ...files.sort().map(file => join(dir, file))].map(stamp));
}

const tags = sourceCache<string>(64);
export async function tagRefs(repo: SourceRepo, pattern: string, sort = "-v:refname", merged = true) {
  const { gitDir, commit, boundary } = repo;
  return tags([gitDir, commit, boundary, pattern, sort, merged, await tagStamp(gitDir)], () =>
    sourceGit(gitDir, ["--git-dir", gitDir, "tag", "--list", pattern, ...(merged ? ["--merged", commit] : []), "--sort=" + sort,
      "--format=%(refname:strip=2) %(objectname) %(*objectname)"]));
}
