import { readGitRevision, resolveHistoricalCommit } from "../src/core/source-revisions.js";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { startUiServer } from "../src/ui/server.js";
import { editSource } from "../src/core/sources.js";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readConfig, updateConfig } from "../src/config/file.js";
import { repositoryName } from "../src/core/sources.js";
import { resolveSourceRepository, sourceRepositories } from "../src/core/source-repositories.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";

let fleet: Fleet;
let machine: Machine;
const repository = "github.com/team/api";
const paths = { name: "API", kind: "paths" as const, repository, paths: ["api"] };
function git(...args: string[]) {
  return execFileSync("git", args, { cwd: machine.dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function commit(text: string, file = "api/schema") {
  writeFileSync(join(machine.dir, file), text);
  git("add", file);
  git("commit", "-m", text);
  return git("rev-parse", "HEAD");
}
function map(path: string) {
  updateConfig(machine.home, { sources: { repositories: { [repository]: path } } });
}
beforeEach(() => {
  const id = randomUUID();
  fleet = new Fleet(new FakeSyncServer({ repositoryId: id }), id);
  machine = fleet.machine("a");
  git("init", "-b", "main");
  git("config", "user.name", "Tester");
  git("config", "user.email", "test@example.org");
  git("config", "commit.gpgsign", "false");
  mkdirSync(join(machine.dir, "api"));
  commit("initial");
});
afterEach(() => { vi.restoreAllMocks(); fleet.close(); });

it("normalizes portable remote URLs and keeps self-hosted path case", () => {
  for (const raw of ["git@GitHub.COM:Team/API.git", "ssh://user@GITHUB.COM/Team/API", "https://github.com/Team/API.git/"]) {
    expect(repositoryName(raw)).toBe(repository);
  }
  expect(repositoryName("git@h:o/r")).toBe("h/o/r");
  expect(repositoryName("ssh://user@Git.EXAMPLE.org/Team/API")).toBe("git.example.org/Team/API");
});

it("discovers every remote, notices config edits and follows remote HEAD ahead of main/master", async () => {
  expect(await resolveSourceRepository(paths)).toBeNull();
  git("remote", "add", "origin", "git@github.com:other/other.git");
  git("remote", "add", "upstream", "git@github.com:TEAM/API.git");
  expect(await sourceRepositories()).toEqual(["github.com/other/other", repository]);
  const resolve = async (branch?: string) => (await resolveSourceRepository({ ...paths, branch }))?.ref;
  expect(await resolve()).toBe("refs/heads/main");
  for (const name of ["master", "main", "default"]) git("update-ref", "refs/remotes/upstream/" + name, "HEAD");
  expect(await resolve()).toBe("refs/remotes/upstream/main");
  git("symbolic-ref", "refs/remotes/upstream/HEAD", "refs/remotes/upstream/default");
  expect(await resolve()).toBe("refs/remotes/upstream/default");
  expect(await resolve("master")).toBe("refs/remotes/upstream/master");
  git("remote", "remove", "upstream");
  expect(await resolve()).toBeUndefined();
});

it("prefers the machine map, resolves bare and detached worktree clones, and reports only local fetch time", async () => {
  git("remote", "add", "origin", "git@github.com:Team/API.git");
  const bare = join(machine.home, "bare");
  git("clone", "--bare", ".", bare);
  const original = git("rev-parse", "main");
  commit("new");
  map(bare);
  updateConfig(machine.home, { port: 5555 });
  expect(readConfig(machine.home).config.sources.repositories[repository]).toBe(bare);
  expect(await resolveSourceRepository(paths)).toMatchObject({ gitDir: bare, commit: original, lastFetchAt: null });
  const worktree = join(machine.home, "detached");
  git("worktree", "add", "--detach", worktree, original);
  map(worktree);
  const fetchHead = join(machine.dir, ".git", "FETCH_HEAD");
  writeFileSync(fetchHead, "");
  expect(await resolveSourceRepository(paths)).toMatchObject({ gitDir: join(machine.dir, ".git"), commit: git("rev-parse", "main"),
    lastFetchAt: statSync(fetchHead).mtime.toISOString() });
  expect(() => map("")).toThrow(/repositories/);
});

it("polls from memory and refreshes after a tracked ref moves, ignoring fetch timestamps and repacking", async () => {
  map(machine.dir);
  const { store } = machine;
  store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const issue = store.createIssue({ title: "Publish" });
  editSource(store, issue.id, { action: "set", definition: paths }, "sam");
  const ui = startUiServer({ port: 0, hub: true, discoverPullRequests: false });
  try {
    await once(ui.server, "listening");
    const address = ui.server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const poll = async () => {
      const response = await fetch("http://127.0.0.1:" + address.port + "/api/poll", { headers: { "x-staple-token": ui.token } });
      return (await response.json() as { fingerprint: string }).fingerprint;
    };
    const first = await poll();
    expect(first).toContain("|sources0");
    await delay(400);
    git("pack-refs", "--all");
    writeFileSync(join(machine.dir, ".git", "FETCH_HEAD"), "");
    await delay(1000);
    expect(await poll()).toBe(first);
    await delay(400);
    expect(await poll()).toBe(first);
    commit("new");
    await vi.waitFor(async () => expect(await poll()).toContain("|sources1"), { timeout: 5000, interval: 150 });
  } finally { ui.close(); }
}, 12_000);

it("pins default-branch trees, counts a five-commit merge once and recognizes reverts", async () => {
  expect(await readGitRevision(paths)).toMatchObject({ state: "not_tracked_here" });
  map(machine.dir);
  const initial = await readGitRevision(paths);
  const tree = git("ls-tree", "-r", "main", "--", "api") + "\n";
  expect(initial).toMatchObject({ state: "current", number: 1, digest: createHash("sha256").update(tree).digest("hex") });
  git("switch", "-c", "feature");
  for (let n = 0; n < 5; n++) commit("change " + n);
  writeFileSync(join(machine.dir, "api/schema"), "dirty");
  expect(await readGitRevision(paths, initial)).toMatchObject({ state: "current", number: 1, commit: initial.commit });
  git("restore", "api/schema");
  git("switch", "main");
  git("merge", "--no-ff", "feature", "-m", "merge");
  const merged = await readGitRevision(paths, initial);
  expect(merged).toMatchObject({ state: "behind", number: 2, delta: 1 });
  expect(merged.history).toHaveLength(1);
  git("revert", "-m", "1", "--no-edit", "HEAD");
  expect(await readGitRevision(paths, initial)).toMatchObject({ state: "current", number: 3, digest: initial.digest });
  expect(await readGitRevision({ ...paths, paths: ["api/**", "gone"] })).toMatchObject({
    digest: initial.digest, warnings: [expect.stringContaining("gone")] });
  expect(await resolveHistoricalCommit(join(machine.dir, ".git"), "refs/heads/main", "2000-01-01T00:00:00Z")).toBeNull();
  expect(await resolveHistoricalCommit(join(machine.dir, ".git"), "refs/heads/main", "2099-01-01T00:00:00Z")).toBe(git("rev-parse", "main"));
});

it("never calls an unfetched, ahead or rewritten pin behind", async () => {
  map(machine.dir);
  const initial = await readGitRevision(paths);
  const ahead = commit("future");
  git("branch", "-f", "old", initial.commit!);
  const old = { ...paths, branch: "old" };
  expect(await readGitRevision(old, { commit: ahead })).toMatchObject({ state: "ahead", message: expect.stringMatching(/another computer/) });
  expect(await readGitRevision(old, { commit: "b".repeat(40) })).toMatchObject({ state: "ahead", message: "Ahead of this computer, fetch to compare" });
  git("switch", "old");
  commit("different history");
  expect(await readGitRevision(old, { commit: ahead })).toMatchObject({ state: "unknown", message: expect.stringContaining("not in") });
});

it("omits numbering on shallow clones and recovers the full count when deepened", async () => {
  const before = git("rev-parse", "HEAD");
  const tip = commit("new");
  const path = join(machine.home, "shallow");
  git("clone", "--depth=1", "file://" + machine.dir, path);
  map(path);
  const result = await readGitRevision(paths, { commit: before });
  expect(result).toMatchObject({ state: "ahead", label: tip.slice(0, 7) });
  expect(result.number).toBeUndefined();
  git("-C", path, "fetch", "--unshallow");
  expect(await readGitRevision(paths, { commit: before })).toMatchObject({ state: "behind", number: 2 });
});
