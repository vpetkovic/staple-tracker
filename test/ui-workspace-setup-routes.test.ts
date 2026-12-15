/**
 * Setting workspaces up from the page, over HTTP: the folder browser, the preview (every
 * verdict), adding with the preview's consent, locating, Find in a folder, the list itself,
 * and what the routes refuse to whom.
 *
 *   - Every route needs the token; every POST is refused from a foreign Origin without the
 *     token header; the folder reads are POST-only.
 *   - `POST /api/fs/list` lists directories and nothing else, through `realpath`, bounded.
 *   - `inspect` writes nothing. `add` and `locate` act only on its ticket and refuse (409) when
 *     the folder or the list changed in between, including the previewed prefix being taken.
 *   - Adding or removing a workspace is served (or closed) at once, without a restart.
 */
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hub } from "../src/core/hub.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { WORKSPACE_CLASSIFICATIONS } from "../src/onboarding/workspace-inspect.js";

let root: string;
let homeDir: string;
let saved: { HOME?: string; STAPLE_HOME?: string };
let ui: UiHandle | null = null;
let origin = "";

const asRoot = typeof process.getuid === "function" && process.getuid() === 0;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "staple-setup-routes-")));
  homeDir = join(root, "home");
  mkdirSync(join(homeDir, "code"), { recursive: true });
  saved = { HOME: process.env.HOME, STAPLE_HOME: process.env.STAPLE_HOME };
  process.env.HOME = homeDir;
  process.env.STAPLE_HOME = join(root, "staple-home");
});

afterEach(() => {
  ui?.close();
  ui = null;
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  // Undo any chmod so the tree can be removed.
  try {
    execFileSync("chmod", ["-R", "u+rwx", root]);
  } catch {
    /* best effort */
  }
  rmSync(root, { recursive: true, force: true });
});

async function start(options: { hub: boolean; db?: string } = { hub: true }): Promise<void> {
  ui = startUiServer({ port: 0, ...options });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
}

async function get(path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${origin}${path}`, { headers: { authorization: `Bearer ${ui!.token}`, ...headers } });
  return { status: response.status, body: await response.json() };
}

async function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${origin}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${ui!.token}`, "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

const inspect = (body: Record<string, unknown>) => post("/api/hub/workspaces/inspect", body);

/** A folder under `~/code`, made. */
function folder(...parts: string[]): string {
  const dir = join(homeDir, "code", ...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** A registered workspace in `~/code/<name>` with `tasks` tasks; answers its database path. */
function workspace(name: string, tasks = 1, slug = name): string {
  const dir = folder(name);
  const ws = initWorkspace({ dir, slug });
  for (let i = 0; i < tasks; i += 1) ws.store.createIssue({ title: `task ${i}` });
  ws.store.db.close();
  return ws.dbPath;
}

function withHub<T>(run: (hub: Hub) => T): T {
  const hub = Hub.open();
  try {
    return run(hub);
  } finally {
    hub.close();
  }
}

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "init.defaultBranch=main", ...args], { cwd, stdio: "ignore" });
}

/** Every path under `dir`, relative, sorted: what a "writes nothing" check compares. */
function tree(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      out.push(relative(dir, path));
      if (entry.isDirectory()) walk(path);
    }
  };
  walk(dir);
  return out.sort();
}

/** Whether this process holds `dbPath` open (Linux only; elsewhere the check is skipped). */
function holdsOpen(dbPath: string): boolean | null {
  if (!existsSync("/proc/self/fd")) return null;
  const real = realpathSync(dbPath);
  for (const fd of readdirSync("/proc/self/fd")) {
    try {
      if (readlinkSync(join("/proc/self/fd", fd)) === real) return true;
    } catch {
      /* closed between listing and reading */
    }
  }
  return false;
}

describe("who may call the setup routes", () => {
  const POSTS = [
    "/api/fs/list",
    "/api/hub/workspaces/inspect",
    "/api/hub/workspaces/add",
    "/api/hub/workspaces/locate",
    "/api/hub/discover",
    "/api/hub/discover/status",
    "/api/hub/discover/cancel",
    "/api/hub/discover/register",
  ];

  it("needs the token on every route", async () => {
    await start();
    for (const route of [...POSTS, "/api/hub/workspaces"]) {
      const response = await fetch(`${origin}${route}`, { method: route === "/api/hub/workspaces" ? "GET" : "POST", body: route === "/api/hub/workspaces" ? undefined : "{}" });
      expect(response.status, route).toBe(401);
    }
  });

  it("reads folders only by POST, and lists the workspaces only by GET", async () => {
    await start();
    for (const route of POSTS) {
      const response = await get(route);
      expect(response.status, route).toBe(405);
      expect(response.body.code).toBe("method_not_allowed");
    }
    expect((await post("/api/hub/workspaces", {})).status).toBe(405);
  });

  it("refuses a foreign page without the token header, and serves one holding it (the tailnet)", async () => {
    await start();
    for (const route of POSTS) {
      const refused = await post(route, { path: "~" }, { origin: "https://evil.example" });
      expect(refused.status, route).toBe(403);
      expect(refused.body.detail.reason).toBe("cross_origin");
    }
    const remote = await post("/api/fs/list", { path: "~" }, { origin: "https://vpnode01.tail.ts.net", "x-staple-token": ui!.token });
    expect(remote.status).toBe(200);
    expect(remote.body.host.remote).toBe(true);
    const local = await post("/api/fs/list", { path: "~" });
    expect(local.body.host.remote).toBe(false);
  });

  it("answers a malformed body 400, with nothing changed", async () => {
    await start();
    expect((await post("/api/fs/list", "{not json")).status).toBe(400);
    expect((await post("/api/hub/workspaces/inspect", [1, 2])).status).toBe(400);
    expect((await post("/api/hub/workspaces/inspect", {})).status).toBe(400);
    expect((await post("/api/hub/workspaces/add", {})).status).toBe(400);
    expect((await post("/api/hub/discover/register", { id: "x", dirs: "nope" })).status).toBe(400);
  });
});

describe("POST /api/fs/list", () => {
  it("lists directories only: never a file, never a link to one", async () => {
    const at = folder("browse");
    mkdirSync(join(at, "beta"));
    mkdirSync(join(at, "alpha"));
    mkdirSync(join(at, ".hidden"));
    writeFileSync(join(at, "secret.txt"), "contents");
    symlinkSync(join(at, "secret.txt"), join(at, "link-to-file"));
    symlinkSync(join(at, "alpha"), join(at, "link-to-dir"));
    symlinkSync(join(at, "gone"), join(at, "broken-link"));
    await start();

    const listed = await post("/api/fs/list", { path: at });
    expect(listed.status).toBe(200);
    expect(listed.body.entries.map((e: { name: string }) => e.name)).toEqual(["alpha", "beta", "link-to-dir"]);
    expect(JSON.stringify(listed.body)).not.toContain("secret");
    expect(listed.body).toMatchObject({ path: at, displayPath: "~/code/browse", parent: join(homeDir, "code"), hidden: 1, total: 3, truncated: false, limit: 500, denied: null });

    const shown = await post("/api/fs/list", { path: at, showHidden: true });
    expect(shown.body.entries.map((e: { name: string }) => e.name)).toEqual([".hidden", "alpha", "beta", "link-to-dir"]);
  });

  it("expands ~, resolves links to the real folder, and refuses a relative path", async () => {
    const real = folder("real-place");
    symlinkSync(real, join(homeDir, "shortcut"));
    await start();
    const home = await post("/api/fs/list", { path: "~" });
    expect(home.body).toMatchObject({ path: homeDir, displayPath: "~" });
    expect((await post("/api/fs/list", {})).body.path).toBe(homeDir);
    expect((await post("/api/fs/list", { path: "~/shortcut" })).body.path).toBe(real);
    const relativePath = await post("/api/fs/list", { path: "code" });
    expect(relativePath.status).toBe(400);
    expect(relativePath.body.detail.reason).toBe("relative");
  });

  it("says what is not there, what is a file, and what it may not read", async () => {
    const at = folder("browse");
    writeFileSync(join(at, "file.txt"), "x");
    await start();
    const missing = await post("/api/fs/list", { path: join(at, "nope") });
    expect(missing.status).toBe(404);
    expect(missing.body.detail.reason).toBe("not_found");
    const file = await post("/api/fs/list", { path: join(at, "file.txt") });
    expect(file.status).toBe(400);
    expect(file.body.detail.reason).toBe("not_directory");
    if (asRoot) return; // root reads everything; the refusal cannot be staged
    const locked = folder("browse", "locked");
    chmodSync(locked, 0o000);
    const denied = await post("/api/fs/list", { path: locked });
    expect(denied.status).toBe(200);
    expect(denied.body.denied.code).toBe("EACCES");
    expect(denied.body.entries).toEqual([]);
    const parent = await post("/api/fs/list", { path: at });
    expect(parent.body.entries.find((e: { name: string }) => e.name === "locked")).toMatchObject({ readable: false, workspace: null, git: false });
  });

  it("caps a listing at 500 folders and says so", async () => {
    const at = folder("many");
    for (let i = 0; i < 505; i += 1) mkdirSync(join(at, `d${String(i).padStart(3, "0")}`));
    await start();
    const listed = await post("/api/fs/list", { path: at });
    expect(listed.body.entries).toHaveLength(500);
    expect(listed.body).toMatchObject({ total: 505, truncated: true });
  });

  it("badges git, a workspace, an older workspace and one on the list", async () => {
    workspace("listed");
    const unlisted = workspace("unlisted");
    withHub((hub) => hub.unregister("unlisted"));
    const older = folder("older");
    mkdirSync(join(older, ".tasks"));
    copyFileSync(unlisted, join(older, ".tasks", "tasks.db"));
    git(folder("repo"), "init", "-q");
    await start();
    const listed = await post("/api/fs/list", { path: join(homeDir, "code") });
    const byName = Object.fromEntries(listed.body.entries.map((e: { name: string }) => [e.name, e]));
    expect(byName.listed).toMatchObject({ workspace: "current", registered: "listed", readable: true });
    expect(byName.unlisted).toMatchObject({ workspace: "current", registered: null });
    expect(byName.older).toMatchObject({ workspace: "legacy", registered: null });
    expect(byName.repo).toMatchObject({ git: true, workspace: null });
  });
});

describe("POST /api/hub/workspaces/inspect: every verdict, and nothing written", () => {
  it("knows seventeen classifications", () => {
    expect(WORKSPACE_CLASSIFICATIONS).toHaveLength(17);
  });

  it("create: the files, the allocated prefix and a ticket; the folder and the list untouched", async () => {
    const dir = folder("acme-app");
    writeFileSync(join(dir, "README.md"), "hello");
    await start();
    const before = tree(homeDir);
    const rowsBefore = withHub((hub) => hub.list().length);
    const { status, body } = await inspect({ path: "~/code/acme-app" });
    expect(status).toBe(200);
    expect(body.verdict).toMatchObject({
      classification: "create",
      actionable: true,
      path: dir,
      displayPath: "~/code/acme-app",
      workspace: { slug: "acme-app", prefix: "ACM", layout: "current" },
      prefix: { allocated: "ACM", natural: "ACM", heldBy: null },
    });
    expect(body.verdict.writes).toEqual([
      { path: join(dir, ".staple", "staple.db"), role: "database", optional: false },
      { path: join(dir, ".staple", "AGENTS.md"), role: "guide", optional: false },
      { path: join(dir, ".staple", ".gitignore"), role: "gitignore", optional: true },
      { path: join(dir, ".staple", "repository.json"), role: "manifest", optional: false },
    ]);
    expect(body.ticket.id).toBeTruthy();
    expect(body.ticket.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(tree(homeDir)).toEqual(before);
    expect(withHub((hub) => hub.list().length)).toBe(rowsBefore);
  });

  it("allocates past a taken prefix and names who holds it", async () => {
    workspace("acme");
    folder("acme-two");
    await start();
    const { body } = await inspect({ path: "~/code/acme-two" });
    expect(body.verdict.prefix).toEqual({ allocated: "ACMA", natural: "ACM", heldBy: "acme" });
  });

  it("registered, register, legacy, moved and the two conflicts", async () => {
    workspace("listed", 3);
    const unlisted = workspace("unlisted", 2);
    withHub((hub) => hub.unregister("unlisted"));
    const older = folder("older");
    mkdirSync(join(older, ".tasks"));
    renameSync(unlisted, join(older, ".tasks", "tasks.db"));
    rmSync(join(homeDir, "code", "unlisted"), { recursive: true, force: true });
    workspace("roamer");
    renameSync(join(homeDir, "code", "roamer"), join(homeDir, "code", "roamer-moved"));
    workspace("original");
    execFileSync("cp", ["-r", join(homeDir, "code", "original"), join(homeDir, "code", "copy")]);
    // A database stamped with a prefix that another listed workspace holds.
    const thief = workspace("thief");
    withHub((hub) => hub.unregister("thief"));
    withHub((hub) => hub.register({ slug: "holder", prefix: "THI", path: join(root, "elsewhere.db"), kind: "repo" }));
    await start();

    const verdictOf = async (path: string) => (await inspect({ path })).body;
    const registered = await verdictOf("~/code/listed");
    expect(registered.verdict).toMatchObject({ classification: "registered", actionable: false, listed: { slug: "listed", state: "available" }, stats: { tasks: 3 } });
    expect(registered.ticket).toBeNull();

    const legacy = await verdictOf("~/code/older");
    expect(legacy.verdict).toMatchObject({ classification: "legacy", actionable: true, workspace: { slug: "unlisted", layout: "legacy" }, migration: { from: join(older, ".tasks", "tasks.db"), to: join(older, ".staple", "staple.db") }, stats: { tasks: 2 } });

    const moved = await verdictOf("~/code/roamer-moved");
    expect(moved.verdict).toMatchObject({ classification: "moved", actionable: true, listed: { slug: "roamer", state: "missing" } });

    const copy = await verdictOf("~/code/copy");
    expect(copy.verdict).toMatchObject({ classification: "conflict", actionable: false, listed: { slug: "original", state: "available" } });

    const prefixConflict = await verdictOf(join(thief, "..", ".."));
    expect(prefixConflict.verdict).toMatchObject({ classification: "conflict", listed: { slug: "holder", prefix: "THI" } });

    withHub((hub) => hub.unregister("listed"));
    const register = await verdictOf("~/code/listed");
    expect(register.verdict).toMatchObject({ classification: "register", actionable: true, workspace: { slug: "listed", layout: "current" }, writes: [] });
  });

  it("absent_match and absent_mismatch, for a row listed with no folder here", async () => {
    const db = workspace("field-notes");
    const repositoryId = withHub((hub) => hub.findBySlug("field-notes")!.repositoryId);
    expect(repositoryId).toBeTruthy();
    withHub((hub) => hub.db.prepare("UPDATE workspaces SET path = '' WHERE slug = 'field-notes'").run());
    await start();
    const match = await inspect({ path: "~/code/field-notes" });
    expect(match.body.verdict).toMatchObject({ classification: "absent_match", actionable: true, listed: { slug: "field-notes", state: "absent", path: null } });
    withHub((hub) => hub.db.prepare("UPDATE workspaces SET repository_id = 'someone-else' WHERE slug = 'field-notes'").run());
    const mismatch = await inspect({ path: "~/code/field-notes" });
    expect(mismatch.body.verdict).toMatchObject({ classification: "absent_mismatch", actionable: false });
    expect(mismatch.body.ticket).toBeNull();
    expect(existsSync(db)).toBe(true);
  });

  it("worktree, inside_workspace (and its way out), git_subdir", async () => {
    const main = folder("staple-tracker");
    git(main, "init", "-q");
    git(main, "commit", "-q", "--allow-empty", "-m", "init");
    initWorkspace({ dir: main, slug: "staple" }).store.db.close();
    const worktree = join(homeDir, "code", "staple-feature");
    git(main, "worktree", "add", "-q", worktree);
    mkdirSync(join(main, "src", "deep"), { recursive: true });
    const repo = folder("pdf-tools");
    git(repo, "init", "-q");
    folder("pdf-tools", "packages", "core");
    await start();

    const wt = await inspect({ path: worktree });
    expect(wt.body.verdict).toMatchObject({ classification: "worktree", actionable: false, redirect: { kind: "worktree", path: main, workspace: { slug: "staple" } } });

    const inside = await inspect({ path: join(main, "src", "deep") });
    expect(inside.body.verdict).toMatchObject({ classification: "inside_workspace", redirect: { kind: "inside_workspace", path: main, workspace: { slug: "staple" } } });
    // "Make this folder its own workspace": still inside the repository, so the root is offered.
    const ownWorkspace = await inspect({ path: join(main, "src", "deep"), nested: true });
    expect(ownWorkspace.body.verdict).toMatchObject({ classification: "git_subdir", actionable: true, workspace: { slug: "deep" } });
    const plainFolder = folder("notes");
    initWorkspace({ dir: plainFolder, slug: "notes" }).store.db.close();
    folder("notes", "inner");
    expect((await inspect({ path: "~/code/notes/inner" })).body.verdict.classification).toBe("inside_workspace");
    expect((await inspect({ path: "~/code/notes/inner", nested: true })).body.verdict).toMatchObject({ classification: "create", workspace: { slug: "inner" } });

    const sub = await inspect({ path: "~/code/pdf-tools/packages/core" });
    expect(sub.body.verdict).toMatchObject({ classification: "git_subdir", actionable: true, redirect: { kind: "repository_root", path: repo } });
    expect(sub.body.ticket).not.toBeNull();
  });

  it("name_taken, blocked, resume, unsafe, not_found and denied", async () => {
    workspace("vitness");
    folder("other", "vitness");
    const forked = workspace("forked");
    withHub((hub) => hub.unregister("forked"));
    mkdirSync(join(homeDir, "code", "forked", ".tasks"));
    copyFileSync(forked, join(homeDir, "code", "forked", ".tasks", "tasks.db"));
    // An interrupted move: both databases and a journal that says how far it got.
    const resumed = workspace("halfway");
    withHub((hub) => hub.unregister("halfway"));
    const halfway = join(homeDir, "code", "halfway");
    mkdirSync(join(halfway, ".tasks"));
    copyFileSync(resumed, join(halfway, ".tasks", "tasks.db"));
    const legacyStat = statSync(join(halfway, ".tasks", "tasks.db"));
    writeFileSync(
      join(halfway, ".staple", "migration.json"),
      JSON.stringify({
        schemaVersion: 1,
        migrationId: "m-1",
        state: "target_installed",
        sourcePath: join(halfway, ".tasks", "tasks.db"),
        targetPath: resumed,
        snapshotPath: join(halfway, ".staple", "snapshot.db"),
        backupPath: join(halfway, ".tasks", "tasks.db.bak"),
        source: { slug: "halfway", prefix: "HAL", schemaVersion: 1, identity: { dev: legacyStat.dev, ino: legacyStat.ino }, rowCounts: {} },
      }),
    );
    await start();

    const taken = await inspect({ path: "~/code/other/vitness" });
    expect(taken.body.verdict).toMatchObject({ classification: "name_taken", actionable: false, listed: { slug: "vitness" } });
    expect(taken.body.ticket).toBeNull();
    const renamed = await inspect({ path: "~/code/other/vitness", slug: "vitness-two" });
    expect(renamed.body.verdict).toMatchObject({ classification: "create", workspace: { slug: "vitness-two" } });

    const blocked = await inspect({ path: "~/code/forked" });
    expect(blocked.body.verdict).toMatchObject({ classification: "blocked", actionable: false, repair: { command: `staple doctor --dir ${join(homeDir, "code", "forked")}` } });

    const resume = await inspect({ path: halfway });
    expect(resume.body.verdict).toMatchObject({ classification: "resume", actionable: true, workspace: { slug: "halfway", prefix: "HAL" } });

    const home = await inspect({ path: "~" });
    expect(home.body.verdict).toMatchObject({ classification: "unsafe", actionable: false, unsafe: { kind: "home" } });
    const stapleHome = await inspect({ path: process.env.STAPLE_HOME! });
    expect(stapleHome.body.verdict).toMatchObject({ classification: "unsafe", unsafe: { kind: "staple_home" } });
    expect((await inspect({ path: "/" })).body.verdict).toMatchObject({ classification: "unsafe", unsafe: { kind: "root" } });

    const missing = await inspect({ path: "~/code/no-such-folder" });
    expect(missing.body.verdict).toMatchObject({ classification: "not_found", cause: "no_folder", actionable: false });
    writeFileSync(join(homeDir, "code", "a-file"), "x");
    expect((await inspect({ path: "~/code/a-file" })).body.verdict).toMatchObject({ classification: "not_found", cause: "not_directory" });

    if (!asRoot) {
      chmodSync(folder("locked"), 0o000);
      expect((await inspect({ path: "~/code/locked" })).body.verdict).toMatchObject({ classification: "denied", cause: "permission" });
    }
  });

  it("global: a workspace without a folder, and its name taken", async () => {
    workspace("personal-notes");
    await start();
    const fresh = await inspect({ global: true, slug: "Reading List" });
    expect(fresh.body.verdict).toMatchObject({
      classification: "create",
      path: null,
      workspace: { slug: "reading-list", prefix: "REA", layout: "global", dbPath: join(process.env.STAPLE_HOME!, "workspaces", "reading-list.db") },
      writes: [{ role: "database", optional: false }],
    });
    const taken = await inspect({ global: true, slug: "personal-notes" });
    expect(taken.body.verdict.classification).toBe("name_taken");
    expect((await inspect({ global: true })).status).toBe(400);
  });
});

describe("inspect gives nothing away and leaves the folder as it was", () => {
  it("never answers with the name of a file a link points at", async () => {
    writeFileSync(join(homeDir, "code", "salary-2026.xlsx"), "private");
    symlinkSync(join(homeDir, "code", "salary-2026.xlsx"), join(homeDir, "code", "innocent"));
    await start();
    const { body } = await inspect({ path: "~/code/innocent" });
    expect(body.verdict).toMatchObject({ classification: "not_found", cause: "not_directory", path: join(homeDir, "code", "innocent") });
    expect(JSON.stringify(body)).not.toContain("salary");
  });

  it("writes no file in a folder it looks into, current or older layout", async () => {
    workspace("existing", 2);
    withHub((hub) => hub.unregister("existing"));
    const legacyDb = workspace("older", 1);
    withHub((hub) => hub.unregister("older"));
    mkdirSync(join(homeDir, "code", "older", ".tasks"));
    renameSync(legacyDb, join(homeDir, "code", "older", ".tasks", "tasks.db"));
    await start();
    const before = tree(join(homeDir, "code"));
    expect((await inspect({ path: "~/code/existing" })).body.verdict.classification).toBe("register");
    expect((await inspect({ path: "~/code/older" })).body.verdict.classification).toBe("legacy");
    expect((await inspect({ intent: "add", path: "~/code/older" })).body.verdict.stats).toEqual({ tasks: 1, lastChange: expect.any(String) });
    expect(tree(join(homeDir, "code"))).toEqual(before);
  });

  it("lists only the files it will write: a guide already there is kept, not written", async () => {
    const dir = folder("clone");
    mkdirSync(join(dir, ".staple"));
    writeFileSync(join(dir, ".staple", "AGENTS.md"), "# committed guide");
    await start();
    const { body } = await inspect({ path: dir });
    expect(body.verdict.writes.map((w: { role: string }) => w.role)).toEqual(["database", "gitignore", "manifest"]);
    const added = await post("/api/hub/workspaces/add", { ticket: body.ticket.id, digest: body.ticket.digest });
    expect(added.body).toMatchObject({ guideWritten: false, gitignoreWritten: true });
  });

  it("lists the files adding an existing workspace writes back, and the add writes only those", async () => {
    const db = workspace("lost-guide", 1);
    withHub((hub) => hub.unregister("lost-guide"));
    const dir = join(homeDir, "code", "lost-guide");
    rmSync(join(dir, ".staple", "AGENTS.md"));
    // An existing workspace with every companion lists none, and its add changes no file.
    workspace("complete", 1);
    withHub((hub) => hub.unregister("complete"));
    await start();

    const whole = await inspect({ path: "~/code/complete" });
    expect(whole.body.verdict).toMatchObject({ classification: "register", writes: [] });
    const unchanged = tree(join(homeDir, "code", "complete"));
    expect((await post("/api/hub/workspaces/add", { ticket: whole.body.ticket.id, digest: whole.body.ticket.digest, gitignore: false })).status).toBe(200);
    expect(tree(join(homeDir, "code", "complete"))).toEqual(unchanged);

    const { body } = await inspect({ path: "~/code/lost-guide" });
    expect(body.verdict).toMatchObject({ classification: "register", writes: [{ path: join(dir, ".staple", "AGENTS.md"), role: "guide", optional: false }] });
    const before = tree(dir);
    const added = await post("/api/hub/workspaces/add", { ticket: body.ticket.id, digest: body.ticket.digest, gitignore: false });
    expect(added.body).toMatchObject({ classification: "register", created: false, guideWritten: true, gitignoreWritten: false });
    expect(tree(dir).filter((path) => !before.includes(path) && !/-(wal|shm)$/.test(path))).toEqual([join(".staple", "AGENTS.md")]);
    expect(db).toBe(join(dir, ".staple", "staple.db"));
  });
});

describe("POST /api/hub/workspaces/add", () => {
  it("creates what the preview showed, with its prefix, and the server serves it at once", async () => {
    const dir = folder("acme-app");
    await start();
    const boot = await get("/api/bootstrap");
    expect(boot.body.workspaces).toEqual([]);
    const { body: preview } = await inspect({ path: dir });
    const added = await post("/api/hub/workspaces/add", { ticket: preview.ticket.id, digest: preview.ticket.digest });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body).toMatchObject({ classification: "create", created: true, gitignoreWritten: true, workspace: { slug: "acme-app", prefix: preview.verdict.workspace.prefix, kind: "repo" } });
    for (const write of preview.verdict.writes) expect(existsSync(write.path), write.path).toBe(true);
    expect(added.body.registryVersion).not.toBe(boot.body.registryVersion);

    const after = await get("/api/bootstrap");
    expect(after.body.workspaces).toEqual([{ slug: "acme-app", prefix: "ACM" }]);
    expect(after.body.registryVersion).toBe(added.body.registryVersion);
    expect((await get("/api/issues?ws=acme-app")).status).toBe(200);
  });

  it("spends a ticket once, and refuses a digest that is not the preview's", async () => {
    folder("acme-app");
    folder("beta-app");
    await start();
    const { body: first } = await inspect({ path: "~/code/acme-app" });
    const wrong = await post("/api/hub/workspaces/add", { ticket: first.ticket.id, digest: "0".repeat(64) });
    expect(wrong.status).toBe(400);
    expect(wrong.body.detail.reason).toBe("consent_digest");
    // The refused attempt spent it.
    expect((await post("/api/hub/workspaces/add", { ticket: first.ticket.id, digest: first.ticket.digest })).status).toBe(404);
    expect(existsSync(join(homeDir, "code", "acme-app", ".staple"))).toBe(false);

    const { body: second } = await inspect({ path: "~/code/beta-app" });
    expect((await post("/api/hub/workspaces/add", { ticket: second.ticket.id, digest: second.ticket.digest, gitignore: false })).status).toBe(200);
    expect(existsSync(join(homeDir, "code", "beta-app", ".staple", ".gitignore"))).toBe(false);
    const replay = await post("/api/hub/workspaces/add", { ticket: second.ticket.id, digest: second.ticket.digest });
    expect(replay.status).toBe(404);
    expect(replay.body.detail.reason).toBe("consent_expired");
  });

  it("refuses (409) when the previewed prefix was taken in between, and writes nothing", async () => {
    const dir = folder("acme-app");
    await start();
    const { body: preview } = await inspect({ path: dir });
    expect(preview.verdict.workspace.prefix).toBe("ACM");
    workspace("acme-other"); // takes ACM
    const refused = await post("/api/hub/workspaces/add", { ticket: preview.ticket.id, digest: preview.ticket.digest });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("conflict");
    expect(refused.body.detail.reason).toBe("changed");
    expect(refused.body.detail.verdict.workspace.prefix).toBe("ACMA");
    expect(existsSync(join(dir, ".staple"))).toBe(false);
    expect(withHub((hub) => hub.findBySlug("acme-app"))).toBeUndefined();
  });

  it("refuses (409) when the folder changed in between", async () => {
    const dir = folder("acme-app");
    await start();
    const { body: preview } = await inspect({ path: dir });
    initWorkspace({ dir, slug: "someone-else" }).store.db.close();
    const refused = await post("/api/hub/workspaces/add", { ticket: preview.ticket.id, digest: preview.ticket.digest });
    expect(refused.status).toBe(409);
    expect(refused.body.detail.reason).toBe("changed");
    expect(refused.body.detail.verdict.classification).toBe("registered");
  });

  it("adds an older workspace where it is, or moves it only when asked", async () => {
    const dbA = workspace("old-a");
    const dbB = workspace("old-b");
    for (const [name, db] of [["old-a", dbA], ["old-b", dbB]] as const) {
      withHub((hub) => hub.unregister(name));
      const dir = join(homeDir, "code", name);
      mkdirSync(join(dir, ".tasks"));
      renameSync(db, join(dir, ".tasks", "tasks.db"));
      rmSync(join(dir, ".staple"), { recursive: true, force: true });
    }
    await start();
    const { body: a } = await inspect({ path: "~/code/old-a" });
    const kept = await post("/api/hub/workspaces/add", { ticket: a.ticket.id, digest: a.ticket.digest });
    expect(kept.body).toMatchObject({ classification: "legacy", migrated: false, workspace: { layout: "legacy" } });
    expect(existsSync(join(homeDir, "code", "old-a", ".staple", "staple.db"))).toBe(false);

    const { body: b } = await inspect({ path: "~/code/old-b" });
    const movedB = await post("/api/hub/workspaces/add", { ticket: b.ticket.id, digest: b.ticket.digest, migrate: true });
    expect(movedB.status, JSON.stringify(movedB.body)).toBe(200);
    expect(movedB.body).toMatchObject({ migrated: true, workspace: { layout: "current" } });
    expect(existsSync(join(homeDir, "code", "old-b", ".staple", "staple.db"))).toBe(true);
    expect(existsSync(join(homeDir, "code", "old-b", ".tasks"))).toBe(true);

    folder("fresh");
    const { body: c } = await inspect({ path: "~/code/fresh" });
    const notLegacy = await post("/api/hub/workspaces/add", { ticket: c.ticket.id, digest: c.ticket.digest, migrate: true });
    expect(notLegacy.status).toBe(400);
    expect(notLegacy.body.code).toBe("validation");
  });

  it("puts a moved workspace's new place on the list", async () => {
    workspace("roamer");
    renameSync(join(homeDir, "code", "roamer"), join(homeDir, "code", "roamer-moved"));
    await start();
    const { body } = await inspect({ path: "~/code/roamer-moved" });
    const added = await post("/api/hub/workspaces/add", { ticket: body.ticket.id, digest: body.ticket.digest });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(withHub((hub) => hub.findBySlug("roamer")!.path)).toBe(join(homeDir, "code", "roamer-moved", ".staple", "staple.db"));
    expect((await get("/api/bootstrap")).body.workspaces).toEqual([{ slug: "roamer", prefix: "ROA" }]);
  });

  it("creates a workspace without a folder", async () => {
    await start();
    const { body } = await inspect({ global: true, slug: "reading-list" });
    const added = await post("/api/hub/workspaces/add", { ticket: body.ticket.id, digest: body.ticket.digest });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.workspace).toMatchObject({ slug: "reading-list", prefix: "REA", kind: "global" });
    expect(existsSync(join(process.env.STAPLE_HOME!, "workspaces", "reading-list.db"))).toBe(true);
    expect(withHub((hub) => hub.findBySlug("reading-list")!.kind)).toBe("global");
    expect((await inspect({ global: true, slug: "reading-list" })).body.verdict.classification).toBe("name_taken");
  });
});

describe("POST /api/hub/workspaces/locate", () => {
  it("attaches an absent row only to the folder whose identity matches", async () => {
    const db = workspace("field-notes", 2);
    withHub((hub) => hub.db.prepare("UPDATE workspaces SET path = '' WHERE slug = 'field-notes'").run());
    folder("empty");
    await start();
    const nothing = await inspect({ intent: "locate", target: "field-notes", path: "~/code/empty" });
    expect(nothing.body.verdict).toMatchObject({ classification: "not_found", cause: "no_workspace" });
    const { body } = await inspect({ intent: "locate", target: "field-notes", path: "~/code/field-notes" });
    expect(body.verdict).toMatchObject({ intent: "locate", classification: "absent_match", listed: { state: "absent" } });
    // An add ticket is not a locate ticket.
    expect((await post("/api/hub/workspaces/add", { ticket: body.ticket.id, digest: body.ticket.digest })).body.detail.reason).toBe("consent_intent");

    const again = (await inspect({ intent: "locate", target: "field-notes", path: "~/code/field-notes" })).body;
    const located = await post("/api/hub/workspaces/locate", { ticket: again.ticket.id, digest: again.ticket.digest });
    expect(located.status, JSON.stringify(located.body)).toBe(200);
    expect(located.body.workspace).toMatchObject({ slug: "field-notes", dbPath: db });
    expect((await get("/api/bootstrap")).body.workspaces).toEqual([{ slug: "field-notes", prefix: "FIE" }]);

    const available = await inspect({ intent: "locate", target: "field-notes", path: "~/code/field-notes" });
    expect(available.status).toBe(400);
    expect(available.body.detail.reason).toBe("available");
  });

  it("refuses an absent row's look-alike, and repoints a missing row that moved", async () => {
    workspace("field-notes");
    withHub((hub) => hub.db.prepare("UPDATE workspaces SET path = '', repository_id = 'another' WHERE slug = 'field-notes'").run());
    workspace("infra-ops");
    renameSync(join(homeDir, "code", "infra-ops"), join(homeDir, "code", "infra-ops-now"));
    await start();
    const mismatch = await inspect({ intent: "locate", target: "field-notes", path: "~/code/field-notes" });
    expect(mismatch.body.verdict.classification).toBe("absent_mismatch");
    expect(mismatch.body.ticket).toBeNull();

    const { body } = await inspect({ intent: "locate", target: "infra-ops", path: "~/code/infra-ops-now" });
    expect(body.verdict).toMatchObject({ classification: "moved", listed: { slug: "infra-ops", state: "missing", path: join(homeDir, "code", "infra-ops", ".staple", "staple.db") } });
    const located = await post("/api/hub/workspaces/locate", { ticket: body.ticket.id, digest: body.ticket.digest });
    expect(located.status, JSON.stringify(located.body)).toBe(200);
    expect(withHub((hub) => hub.findBySlug("infra-ops")!.path)).toBe(join(homeDir, "code", "infra-ops-now", ".staple", "staple.db"));
  });
});

describe("Find in a folder", () => {
  it("searches as a job, classifies what it found, and adds only what was chosen", async () => {
    workspace("listed");
    const a = workspace("found-a");
    const b = workspace("found-b");
    withHub((hub) => {
      hub.unregister("found-a");
      hub.unregister("found-b");
    });
    await start();
    const started = await post("/api/hub/discover", { path: "~/code" });
    expect(started.status).toBe(200);
    expect(started.body.job).toMatchObject({ state: "running", root: join(homeDir, "code"), displayRoot: "~/code", maxDirs: 20000 });
    let job = started.body.job;
    for (let tries = 0; job.state === "running" && tries < 400; tries += 1) {
      await new Promise((r) => setTimeout(r, 5));
      job = (await post("/api/hub/discover/status", { id: job.id })).body.job;
    }
    expect(job.state).toBe("done");
    expect(job.candidates.map((c: { slug: string; state: string }) => [c.slug, c.state])).toEqual([
      ["found-a", "unregistered"],
      ["found-b", "unregistered"],
      ["listed", "registered"],
    ]);
    const registered = await post("/api/hub/discover/register", { id: job.id, dirs: [join(homeDir, "code", "found-a"), join(homeDir, "code", "listed"), join(homeDir, "code", "nowhere")] });
    expect(registered.status).toBe(200);
    expect(registered.body.registered.map((r: { slug: string }) => r.slug)).toEqual(["found-a"]);
    expect(registered.body.failed.map((f: { slug: string | null }) => f.slug)).toEqual(["listed", null]);
    expect((await get("/api/bootstrap")).body.workspaces.map((w: { slug: string }) => w.slug)).toEqual(["found-a", "listed"]);
    expect(existsSync(a) && existsSync(b)).toBe(true);
  });

  it("adds what is in the folder now: a database swapped in since the search is refused", async () => {
    workspace("alpha");
    const zulu = workspace("zulu");
    withHub((hub) => {
      hub.unregister("alpha");
      hub.unregister("zulu");
    });
    await start();
    let job = (await post("/api/hub/discover", { path: "~/code/alpha" })).body.job;
    for (let tries = 0; job.state === "running" && tries < 200; tries += 1) {
      await new Promise((r) => setTimeout(r, 5));
      job = (await post("/api/hub/discover/status", { id: job.id })).body.job;
    }
    expect(job.candidates.map((c: { slug: string }) => c.slug)).toEqual(["alpha"]);
    const alphaDb = join(homeDir, "code", "alpha", ".staple", "staple.db");
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${alphaDb}${suffix}`, { force: true });
    copyFileSync(zulu, alphaDb);
    const registered = await post("/api/hub/discover/register", { id: job.id, dirs: [join(homeDir, "code", "alpha")] });
    expect(registered.body.registered).toEqual([]);
    expect(registered.body.failed).toMatchObject([{ slug: "alpha", state: "changed" }]);
    expect(withHub((hub) => hub.findBySlug("alpha"))).toBeUndefined();
  });

  it("will not put a workspace in the home folder on the list, as inspect will not", async () => {
    const made = workspace("seed");
    withHub((hub) => hub.unregister("seed"));
    mkdirSync(join(homeDir, ".staple"));
    copyFileSync(made, join(homeDir, ".staple", "staple.db"));
    rmSync(join(homeDir, "code", "seed"), { recursive: true, force: true });
    await start();
    expect((await inspect({ path: "~" })).body.verdict.classification).toBe("unsafe");
    let job = (await post("/api/hub/discover", { path: "~" })).body.job;
    for (let tries = 0; job.state === "running" && tries < 200; tries += 1) {
      await new Promise((r) => setTimeout(r, 5));
      job = (await post("/api/hub/discover/status", { id: job.id })).body.job;
    }
    expect(job.candidates).toMatchObject([{ dir: homeDir, registrable: false }]);
    const registered = await post("/api/hub/discover/register", { id: job.id, dirs: [homeDir] });
    expect(registered.body.registered).toEqual([]);
    expect(registered.body.failed).toMatchObject([{ dir: homeDir, state: "unregistered" }]);
    expect(withHub((hub) => hub.list())).toEqual([]);
  });

  it("stops when cancelled, and will not add from a search still running", async () => {
    const at = folder("wide");
    for (let i = 0; i < 40; i += 1) for (let j = 0; j < 40; j += 1) mkdirSync(join(at, `d${i}`, `e${j}`), { recursive: true });
    await start();
    const { body } = await post("/api/hub/discover", { path: at });
    const busy = await post("/api/hub/discover/register", { id: body.job.id, dirs: [at] });
    const cancelled = await post("/api/hub/discover/cancel", { id: body.job.id });
    // Either it was still running (the usual case) and refused, or it had already finished.
    if (cancelled.body.job.state === "cancelled") {
      expect(busy.status).toBe(409);
      expect(busy.body.detail.reason).toBe("running");
      expect(cancelled.body.job.scannedDirs).toBeLessThan(1681);
      await new Promise((r) => setTimeout(r, 50));
      const later = (await post("/api/hub/discover/status", { id: body.job.id })).body.job;
      expect(later.scannedDirs).toBe(cancelled.body.job.scannedDirs);
    } else {
      expect(cancelled.body.job.state).toBe("done");
    }
  });
});

describe("GET /api/hub/workspaces", () => {
  it("lists every row with its state here: available, missing, absent, unreadable", async () => {
    workspace("acme-app", 3);
    workspace("gone");
    rmSync(join(homeDir, "code", "gone"), { recursive: true, force: true });
    workspace("away");
    withHub((hub) => hub.db.prepare("UPDATE workspaces SET path = '' WHERE slug = 'away'").run());
    const broken = folder("broken", ".staple");
    writeFileSync(join(broken, "staple.db"), "this is not a database, it is long enough to fail the header check of sqlite files");
    withHub((hub) => hub.register({ slug: "broken", prefix: "BRO", path: join(broken, "staple.db"), kind: "repo" }));
    git(join(homeDir, "code", "acme-app"), "init", "-q");
    await start();
    const { status, body } = await get("/api/hub/workspaces");
    expect(status).toBe(200);
    const bySlug = Object.fromEntries(body.workspaces.map((w: { slug: string }) => [w.slug, w]));
    expect(bySlug["acme-app"]).toMatchObject({ state: "available", folder: join(homeDir, "code", "acme-app"), displayPath: "~/code/acme-app", layout: "current", git: true, tasks: 3, open: 3, sync: { state: "disconnected", auto: false, members: null } });
    expect(bySlug.gone).toMatchObject({ state: "missing", tasks: null });
    expect(bySlug.away).toMatchObject({ state: "absent", path: null, folder: null });
    expect(bySlug.broken.state).toBe("unreadable");
    expect(bySlug.broken.problem).toBeTruthy();
    expect(body.counts).toEqual({ total: 4, available: 1, missing: 1, absent: 1, unreadable: 1 });
    expect(body.registryVersion).toBeTruthy();
  });
});

describe("POST /api/hub/unregister closes the removed workspace at once", () => {
  it("evicts its store with the answer, before any other request", async () => {
    const db = workspace("alpha");
    workspace("bravo");
    await start();
    expect((await get("/api/issues?ws=alpha")).status).toBe(200);
    const held = holdsOpen(db);
    if (held === null) return; // no /proc: nothing to observe the handle through
    expect(held).toBe(true);
    const removed = await post("/api/hub/unregister", { slug: "alpha", confirm: true });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(holdsOpen(db)).toBe(false);
  });
});
