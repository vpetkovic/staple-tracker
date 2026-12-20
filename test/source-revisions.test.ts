import { execFileSync, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readConfig, updateConfig } from "../src/config/file.js";
import { sourceGit } from "../src/core/source-cache.js";
import { resolveSourceRepository, sourceRepositories } from "../src/core/source-repositories.js";
import * as revisions from "../src/core/source-revisions.js";
import { readGitRevision, resolveHistoricalCommit } from "../src/core/source-revisions.js";
import { editSource, repositoryName } from "../src/core/sources.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer } from "../src/ui/server.js";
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
  expect(repositoryName("git@GitLab.COM:Org/Project.git")).toBe("gitlab.com/org/project");
  expect(repositoryName("https://BITBUCKET.org/Org/Project.git")).toBe("bitbucket.org/org/project");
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

const tags = { kind: "tags" as const, repository, pattern: "v*", name: "API release", paths: ["api"] };

it("separates path-scoped drafts, prereleases and released changes, even with a stationary branch tip", async () => {
  map(machine.dir);
  expect(await readGitRevision(tags)).toMatchObject({ state: "may_be_behind", message: "No release yet", draftCount: 1 });
  git("tag", "v1.9");
  git("tag", "-a", "v1.20", "-m", "published");
  const pin = await readGitRevision(tags);
  expect(pin).toMatchObject({ state: "current", tag: "v1.20", commit: git("rev-parse", "HEAD") });
  commit("irrelevant", "README");
  expect(await readGitRevision(tags, pin)).toMatchObject({ state: "current", draftCount: 0 });
  const draft = commit("draft");
  git("tag", "v1.21-rc.1");
  expect(await readGitRevision(tags, pin)).toMatchObject({ state: "may_be_behind", tag: "v1.20", draftCount: 1, newestDraftAt: expect.any(String) });
  expect(await readGitRevision({ ...tags, prereleases: true }, pin)).toMatchObject({ state: "behind", tag: "v1.21-rc.1" });
  git("tag", "v1.21");
  expect(await readGitRevision(tags, pin)).toMatchObject({ state: "behind", tag: "v1.21", commit: draft, delta: 1 });
  git("tag", "-f", "v1.20");
  expect((await readGitRevision(tags, pin)).warnings).toContain("v1.20 was moved");
});

it("warns on a moved tag and compares commits even when the release name did not change", async () => {
  map(machine.dir);
  git("tag", "v1.20");
  const pin = await readGitRevision(tags);
  commit("replacement");
  git("tag", "-f", "v1.20");
  expect(await readGitRevision(tags, pin)).toMatchObject({ state: "behind", tag: "v1.20", warnings: ["v1.20 was moved"] });
  git("switch", "-c", "unmerged");
  commit("on feature");
  git("tag", "v2.0");
  expect((await readGitRevision(tags)).tag).toBe("v1.20");
});

it("uses creator dates for non-version releases", async () => {
  map(machine.dir);
  for (const [name, date] of [["release-z", "2021-01-01"], ["release-a", "2022-01-01"]] as const) {
    execFileSync("git", ["tag", "-a", name, "-m", name], { cwd: machine.dir, env: { ...process.env, GIT_COMMITTER_DATE: date + "T12:00:00Z" } });
  }
  expect((await readGitRevision({ ...tags, pattern: "release-*" })).tag).toBe("release-a");
});

it("detects unsaved candidates read-only, handles invalid paths and returns slow after 1.5 seconds", async () => {
  map(machine.dir);
  const { store } = machine;
  store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const ui = startUiServer({ port: 0, hub: true });
  try {
    await once(ui.server, "listening");
    const address = ui.server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const get = async (query: string) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/sources/detect?ws=${store.slug}&repo=${repository}&${query}`,
        { headers: { "x-staple-token": ui.token } });
      return response.json();
    };
    const before = store.listEvents();
    expect(await get("type=paths&paths=api")).toMatchObject({ state: "current", number: 1, commit: git("rev-parse", "main") });
    expect(await get("type=paths&paths=../private")).toMatchObject({ code: "validation" });
    git("tag", "v1.20");
    expect(await get("type=tags&tagPattern=v*")).toMatchObject({ state: "current", tag: "v1.20" });
    vi.spyOn(revisions, "readGitRevision").mockImplementationOnce(() => new Promise(() => {}));
    const started = Date.now();
    expect(await get("type=paths&paths=api")).toEqual({ state: "slow" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(1450);
    expect(store.listEvents()).toEqual(before);
  } finally { ui.close(); }
}, 8000);

it("caps asynchronous Git reads at four and coalesces concurrent and warm reads of the same tree", async () => {
  map(machine.dir);
  const launched: string[][] = [];
  let active = 0;
  let peak = 0;
  const children = channel("child_process");
  function observe(event: unknown) {
    const child = (event as { process: ChildProcess }).process;
    child.once("spawn", () => {
      if (child.spawnfile !== "git") return;
      launched.push(child.spawnargs);
      peak = Math.max(peak, ++active);
      child.once("close", () => active--);
    });
  }
  children.subscribe(observe);
  try {
    await Promise.all(Array.from({ length: 15 }, () => sourceGit(machine.dir, ["--version"])));
    expect(peak).toBe(4);
    await Promise.all(Array.from({ length: 12 }, () => readGitRevision(paths)));
    expect(launched.filter(args => args.includes("ls-tree"))).toHaveLength(1);
    expect(launched.filter(args => args.includes("for-each-ref"))).toHaveLength(1);
    const before = launched.length;
    await readGitRevision(paths);
    expect(launched).toHaveLength(before);
  } finally { children.unsubscribe(observe); }
});

it("falls back to local master and reports no tracked reference when only feature branches exist", async () => {
  map(machine.dir);
  git("branch", "-m", "master");
  expect(await readGitRevision(paths)).toMatchObject({ ref: "refs/heads/master" });
  git("branch", "-m", "feature");
  expect(await readGitRevision(paths)).toMatchObject({ state: "not_tracked_here" });
  expect(await readGitRevision({ ...paths, branch: "feature" })).toMatchObject({ ref: "refs/heads/feature" });
});

it("tracks matching tags on a mapped global producer from a standalone consumer poll", async () => {
  const { store } = machine;
  const fds = initWorkspace({ global: true, slug: "fds" }).store;
  map(machine.dir);
  for (const ws of [store, fds]) ws.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const producer = fds.createIssue({ title: "Publish" });
  editSource(fds, producer.id, { action: "agree", definition: tags }, "sam");
  const consumer = store.createIssue({ title: "Adopt" });
  store.relation("set", { type: "contract", producer: producer.identifier, consumer: consumer.id });
  git("tag", "v1.20");
  const ui = startUiServer({ port: 0, hub: false, db: machine.dbPath, discoverPullRequests: false });
  try {
    await once(ui.server, "listening");
    const address = ui.server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const poll = async () => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/poll`, { headers: { "x-staple-token": ui.token } });
      return (await response.json() as { fingerprint: string }).fingerprint;
    };
    const spy = vi.spyOn(revisions, "revisionAt");
    expect(await poll()).toContain("|sources0");
    await vi.waitFor(() => expect(spy).toHaveBeenCalled(), { timeout: 3000 });
    git("tag", "unrelated");
    await vi.waitFor(async () => { await poll(); expect(spy).toHaveBeenCalledTimes(2); }, { interval: 150, timeout: 4000 });
    expect(await poll()).toContain("|sources0");
    git("tag", "v1.21");
    await vi.waitFor(async () => expect(await poll()).toContain("|sources1"), { interval: 150, timeout: 4000 });
  } finally { ui.close(); fds.db.close(); }
}, 15_000);

it("ignores releases outside the selected paths and keeps draft information alongside confirmed drift", async () => {
  map(machine.dir);
  git("tag", "v1.0");
  const pin = await readGitRevision(tags);
  commit("other component", "README");
  git("tag", "v1.1");
  expect(await readGitRevision(tags, pin)).toMatchObject({ state: "current", tag: "v1.1" });
  commit("API update");
  git("tag", "v1.2");
  commit("future API");
  expect(await readGitRevision(tags, pin)).toMatchObject({ state: "behind", tag: "v1.2", draftCount: 1 });
});

it("recognizes reverts on lazy pins without a saved digest and resolves historical revisions", async () => {
  map(machine.dir);
  const initial = await readGitRevision(paths);
  commit("changed");
  git("revert", "--no-edit", "HEAD");
  expect(await readGitRevision(paths, { commit: initial.commit })).toMatchObject({ state: "current", digest: initial.digest });
  const resolved = await revisions.resolveHistoricalRevision(paths, "2099-01-01T00:00:00Z");
  expect(resolved).toMatchObject({ commit: git("rev-parse", "main"), digest: initial.digest, number: 3, tag: null });
});

it("orders every final tag ahead of its own prereleases when prereleases are enabled", async () => {
  map(machine.dir);
  git("tag", "v1.20-rc.1");
  git("tag", "v1.20");
  commit("next");
  git("tag", "v1.21-rc.1");
  git("tag", "v1.21");
  const repo = await resolveSourceRepository(paths);
  expect((await revisions.releases(repo!, { ...tags, prereleases: true })).map(r => r.tag))
    .toEqual(["v1.21", "v1.21-rc.1", "v1.20", "v1.20-rc.1"]);
});

it("preserves manual revision bumps across fresh cloud snapshot hydration", async () => {
  const { bumpSource } = await import("../src/core/sources.js");
  const { store } = machine;
  store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  const issue = store.createIssue({ title: "Manual spec" });
  editSource(store, issue.id, { action: "agree", definition: { name: "Spec", kind: "manual" } }, "sam");
  bumpSource(store, issue.id, "First manual cut", "sam");
  bumpSource(store, issue.id, "Second manual cut", "sam");
  await machine.sync();
  const second = fleet.machine("b");
  await second.sync();
  expect(revisions.ticketRevision(second.store, issue.id, "manual")).toMatchObject({ state: "current", number: 2, label: "r2" });
});
