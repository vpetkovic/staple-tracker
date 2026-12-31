import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Hub } from "../src/core/hub.js";
import { HUB_SCHEMA_VERSION, WORKSPACE_SCHEMA_VERSION, migrateWorkspace } from "../src/core/schema.js";
import { rehearseMigrations } from "../src/core/updates/rehearsal.js";
import { installRuntime } from "../src/install/index.js";
import { bareEnv, CLI_ENTRY, MCP_ENTRY, REPO_ROOT, tempDir } from "./fixtures/characterize-support.js";
import { testPackageDir } from "./fixtures/package-payload.js";
import { writeCurrentWorkspace } from "./fixtures/schema/generate.js";
import { FIXTURES, fixturePath, rawMeta } from "./fixtures/schema/support.js";

const loader = pathToFileURL(join(REPO_ROOT, "node_modules/tsx/dist/loader.mjs")).href;
let root: string;
let env: Record<string, string>;
let path: string;

beforeEach(() => {
  root = realpathSync(tempDir("unreleased"));
  // Only these children run outside the test sandbox. Even their cwd and HOME are decoys.
  env = bareEnv({ HOME: root, STAPLE_HOME: join(root, "scratch"), STAPLE_TEST_SANDBOX: "" });
  mkdirSync(env.STAPLE_HOME!);
  path = join(root, ".staple", "staple.db");
  mkdirSync(dirname(path));
  copyFileSync(fixturePath(FIXTURES.workspaceV5), path);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

function unchanged(file: string) {
  const bytes = readFileSync(file);
  const names = readdirSync(dirname(file));
  return () => {
    expect(readdirSync(dirname(file))).toEqual(names);
    expect(readFileSync(file).equals(bytes)).toBe(true);
  };
}

function node(args: string[], extra: Record<string, string> = {}) {
  const run = spawnSync(process.execPath, args, {
    cwd: root, env: { ...env, ...extra }, encoding: "utf8", timeout: 30_000,
  });
  if (run.error) throw run.error;
  return run;
}

function refusal(file = path, from = 5, to = WORKSPACE_SCHEMA_VERSION) {
  return `This unreleased build cannot upgrade ${file} from schema ${from} to ${to}. ` +
    "Use the installed staple or a scratch copy. To upgrade a scratch copy on purpose, " +
    "set STAPLE_ALLOW_SCHEMA_UPGRADE to the absolute path of that copy for this command only.";
}

function registerWorkspaces() {
  const good = writeCurrentWorkspace(join(root, "good.db"));
  const hub = Hub.openAt(env.STAPLE_HOME!);
  try {
    hub.register({ slug: "old", prefix: "OLD", path, kind: "repo" });
    hub.register({ slug: "good", prefix: "LEG", path: good, kind: "repo" });
  } finally {
    hub.close();
  }
}

it.each(["home", "linked worktree"])("refuses MCP walk-up through a %s and still serves another workspace", async (kind) => {
  const cwd = join(root, ".cache");
  if (kind === "linked worktree") {
    const main = join(root, "main");
    mkdirSync(join(main, ".staple"), { recursive: true });
    const decoy = join(main, ".staple", "staple.db");
    copyFileSync(path, decoy);
    path = decoy;
    const git = (...args: string[]) => execFileSync("git", [
      "-c", "user.name=test", "-c", "user.email=test@example.org", ...args,
    ], { cwd: main, env });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "initial");
    git("worktree", "add", "-q", "-b", "linked", cwd);
  } else mkdirSync(cwd);
  registerWorkspaces();
  const check = unchanged(path);
  const client = new Client({ name: "probe", version: "1" });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: ["--import", loader, MCP_ENTRY], cwd, env, stderr: "pipe",
    }));
    const result = await client.callTool({ name: "list_tasks", arguments: {} });
    check();
    expect(result.isError).toBe(true);
    expect(result.content).toMatchObject([{ text: expect.stringContaining("ERROR(conflict): " + refusal()) }]);
    expect((await client.callTool({ name: "list_tasks", arguments: { ws: "good" } })).isError).not.toBe(true);
  } finally {
    await client.close();
  }
  check();
});

it("serves a clear UI error and another workspace in the same server process", () => {
  registerWorkspaces();
  const check = unchanged(path);
  const run = node(["--import", loader, "--input-type=module", "-e", `
    import { startUiServer } from "${pathToFileURL(join(REPO_ROOT, "src/ui/server.ts")).href}";
    import { once } from "node:events";
    const ui = startUiServer({ hub: true, port: 0 });
    try {
      await once(ui.server, "listening");
      const get = ws => fetch("http://127.0.0.1:" + ui.server.address().port + "/api/issues?ws=" + ws,
        { headers: { "x-staple-token": ui.token } });
      const old = await get("old");
      console.log(JSON.stringify([old.status, (await old.json()).message, (await get("good")).status]));
    } finally { ui.close(); }
  `]);
  expect(run.status, run.stderr).toBe(0);
  check();
  expect(JSON.parse(run.stdout.trim().split("\n").at(-1)!)).toEqual([409, expect.stringContaining(refusal()), 200]);
});

const cli = ["--import", loader, CLI_ENTRY];
it.each(["ls", "migrate-check"])("refuses CLI %s before touching a closed WAL database", (command) => {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL");
  db.close();
  const other = join(root, "other.db");
  copyFileSync(path, other);
  const check = unchanged(path);
  const run = node([...cli, command, "--db", path, "--json"], { STAPLE_ALLOW_SCHEMA_UPGRADE: other });
  check();
  expect(run.status).toBe(4);
  expect(JSON.parse(run.stderr)).toMatchObject({ code: "conflict", message: refusal() });
});

it("refuses an unstamped hub before changing its journal mode", () => {
  const file = join(env.STAPLE_HOME!, "hub.db");
  copyFileSync(fixturePath(FIXTURES.hubV1), file);
  const check = unchanged(file);
  const run = node([...cli, "hub", "ls", "--json"]);
  check();
  expect(run.status).toBe(4);
  expect(JSON.parse(run.stderr)).toMatchObject({ code: "conflict", message: refusal(file, 1, HUB_SCHEMA_VERSION) });
});

it("guards the runner even for a caller with its own SQLite handle", () => {
  vi.stubEnv("STAPLE_TEST_SANDBOX", "");
  const db = new DatabaseSync(path);
  try {
    const exec = vi.spyOn(db, "exec");
    expect(() => migrateWorkspace(db)).toThrow(refusal());
    expect(exec).not.toHaveBeenCalledWith(expect.stringMatching(/BEGIN/i));
  } finally {
    db.close();
  }
  expect(rawMeta(path, "schema_version")).toBe("5");
});

it.each(["stable", "nightly"])("allows a %s build to upgrade", (channel) => {
  vi.stubEnv("STAPLE_TEST_SANDBOX", "");
  vi.stubGlobal("__STAPLE_BUILD__", { channel });
  const db = new DatabaseSync(path);
  try { migrateWorkspace(db); } finally { db.close(); }
  expect(rawMeta(path, "schema_version")).toBe(String(WORKSPACE_SCHEMA_VERSION));
});

it("allows one named copy and then opens it without permission once current", () => {
  const args = [...cli, "ls", "--db", path, "--json"];
  const run = node(args, { STAPLE_ALLOW_SCHEMA_UPGRADE: path });
  expect(run.status, run.stderr).toBe(0);
  expect(rawMeta(path, "schema_version")).toBe(String(WORKSPACE_SCHEMA_VERSION));
  expect(node(args).status).toBe(0);
});

it("distinguishes a local package from its installed runtime even with unrelated argv and home", () => {
  const from = testPackageDir();
  const { versionPath } = installRuntime({ home: join(root, "moved"), binDir: join(root, "bin"), from, env });
  const run = (dir: string, argv: string) => node(["--input-type=module", "-e", `
    process.argv = [process.execPath, ${JSON.stringify(argv)}, "ls", "--db", ${JSON.stringify(path)}, "--json"];
    await import("${pathToFileURL(join(dir, "staple.mjs")).href}");
  `]);
  const check = unchanged(path);
  const local = run(from, join(versionPath, "staple.mjs"));
  check();
  expect(local.status, local.stderr).toBe(4);
  const installed = run(versionPath, "hook");
  expect(installed.status, installed.stderr).toBe(0);
  expect(rawMeta(path, "schema_version")).toBe(String(WORKSPACE_SCHEMA_VERSION));
});

it("reads a lone WAL without rebuilding shared memory beside the database", () => {
  const writer = new DatabaseSync(path);
  writer.exec("PRAGMA journal_mode=WAL; UPDATE meta SET value='4' WHERE key='schema_version'");
  const file = join(root, "copy", "copy.db");
  mkdirSync(dirname(file));
  copyFileSync(path, file);
  copyFileSync(path + "-wal", file + "-wal");
  writer.close();
  const check = unchanged(file);
  const wal = readFileSync(file + "-wal");
  const run = node([...cli, "ls", "--db", file, "--json"]);
  check();
  expect(readFileSync(file + "-wal").equals(wal)).toBe(true);
  expect(JSON.parse(run.stderr)).toMatchObject({ code: "conflict", message: refusal(file, 4) });
});

it("checks a legacy workspace before journaling its move, then upgrades only the allowed copy", () => {
  const legacy = join(root, "legacy");
  const file = join(legacy, ".tasks", "tasks.db");
  mkdirSync(dirname(file), { recursive: true });
  copyFileSync(path, file);
  const check = unchanged(file);
  const args = [...cli, "migrate", "--dir", legacy, "--yes", "--json"];
  const run = node(args);
  check();
  expect(readdirSync(legacy)).toEqual([".tasks"]);
  expect(JSON.parse(run.stderr)).toMatchObject({ code: "conflict", message: refusal(file) });
  const allowed = node(args, { STAPLE_ALLOW_SCHEMA_UPGRADE: file });
  expect(allowed.status, allowed.stderr).toBe(0);
  expect(rawMeta(join(legacy, ".staple", "staple.db"), "schema_version")).toBe(String(WORKSPACE_SCHEMA_VERSION));
});

it("rehearses an upgrade with the staged dev package on its private copy only", () => {
  vi.stubEnv("STAPLE_TEST_SANDBOX", "");
  vi.stubEnv("STAPLE_HOME", env.STAPLE_HOME!);
  const check = unchanged(path);
  expect(rehearseMigrations({
    home: env.STAPLE_HOME!, stagedEntrypoint: join(testPackageDir(), "staple.mjs"),
    databases: [{ kind: "workspace", slug: "old", path, fromSchema: 5, toSchema: WORKSPACE_SCHEMA_VERSION, sizeBytes: 0 }],
  })).toEqual(["old"]);
  check();
});

it("creates a fresh workspace and hub without an opt-in", () => {
  const dir = join(root, "fresh");
  mkdirSync(dir);
  const run = node([...cli, "init", "--dir", dir, "--yes", "--json"]);
  expect(run.status, run.stderr).toBe(0);
  expect(rawMeta(join(dir, ".staple", "staple.db"), "schema_version")).toBe(String(WORKSPACE_SCHEMA_VERSION));
  expect(rawMeta(join(env.STAPLE_HOME!, "hub.db"), "schema_version")).toBe(String(HUB_SCHEMA_VERSION));
});

it("leaves the database and its WAL alone while another connection is open", () => {
  const writer = new DatabaseSync(path);
  try {
    writer.exec("PRAGMA journal_mode=WAL; UPDATE meta SET value='4' WHERE key='schema_version'");
    const check = unchanged(path);
    const wal = readFileSync(path + "-wal");
    const run = node([...cli, "ls", "--db", path, "--json"]);
    check();
    expect(readFileSync(path + "-wal").equals(wal)).toBe(true);
    expect(JSON.parse(run.stderr)).toMatchObject({ code: "conflict", message: refusal(path, 4) });
  } finally {
    writer.close();
  }
});

it.each(["released", "unreleased"])("inspects a workspace another process keeps opening and closing, in a %s build", async (build) => {
  const file = writeCurrentWorkspace(join(root, "busy.db"));
  // Closing removes the WAL index before the WAL, so a reader can meet a WAL without one.
  const churn = `
    const { DatabaseSync } = require("node:sqlite");
    for (const end = Date.now() + 3000; Date.now() < end;) {
      const db = new DatabaseSync(process.argv[1]);
      db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; UPDATE meta SET value=value WHERE key='slug'");
      db.close();
    }`;
  const inspect = `
    import { inspectWorkspaceSchema } from ${JSON.stringify(pathToFileURL(join(REPO_ROOT, "src/core/schema.ts")).href)};
    let reads = 0;
    for (const end = Date.now() + 1500; Date.now() < end; reads++) inspectWorkspaceSchema(process.argv[1]);
    console.log(reads);`;
  const writer = spawn(process.execPath, ["-e", churn, file], { env, stdio: "ignore" });
  try {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const run = node(["--import", loader, "--input-type=module", "-e", inspect, file], build === "released" ? { STAPLE_TEST_SANDBOX: root } : {});
    expect(run.stderr.replace(/^.*Warning.*\n/gm, "")).toBe("");
    expect(Number(run.stdout)).toBeGreaterThan(50);
  } finally {
    writer.kill();
  }
});

it("refuses reinitializing an old workspace without switching it to WAL", () => {
  const dir = join(root, "repo");
  const file = join(dir, ".staple", "staple.db");
  mkdirSync(dirname(file), { recursive: true });
  copyFileSync(path, file);
  const check = unchanged(file);
  const run = node([...cli, "init", "--dir", dir, "--yes", "--json"]);
  check();
  expect(JSON.parse(run.stderr)).toMatchObject({ code: "conflict", message: refusal(file) });
});

it("requires permission for an older restore destination and upgrades only its private replacement", () => {
  const backup = join(root, "backup.sqlite");
  copyFileSync(path, backup);
  const args = [...cli, "backup", "restore", backup, "--db", path, "--yes", "--json"];
  const check = unchanged(path);
  const run = node(args, { STAPLE_ALLOW_SCHEMA_UPGRADE: backup });
  check();
  expect(JSON.parse(run.stderr)).toMatchObject({ code: "conflict", message: refusal() });
  const allowed = node(args, { STAPLE_ALLOW_SCHEMA_UPGRADE: path });
  expect(allowed.status, allowed.stderr).toBe(0);
  expect(rawMeta(path, "schema_version")).toBe(String(WORKSPACE_SCHEMA_VERSION));
  expect(rawMeta(backup, "schema_version")).toBe("5");
});
