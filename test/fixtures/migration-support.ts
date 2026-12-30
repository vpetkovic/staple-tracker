/**
 * A5 harness: build genuine legacy `.tasks/tasks.db` workspaces and drive
 * migrations through real child processes.
 *
 * The legacy workspaces are built by running the real `staple init` and then
 * renaming its output, rather than by hand-writing a database. That matters:
 * a hand-built fixture proves the migrator handles a file the test author
 * imagined, while a renamed real one proves it handles the file the product
 * actually shipped — including the schema, the meta rows and the hub
 * registration that came with it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { findWorkspace, initWorkspace, openWorkspace } from "../../src/core/workspace.js";
import { bareEnv, runCliAt, tempDir, REPO_ROOT, type CliResult } from "./characterize-support.js";
import { migrateChildNodeArgs } from "./test-bundles.js";

export const MIGRATE_CHILD = join(REPO_ROOT, "test/fixtures/migrate-child.ts");

/**
 * tsx's `cli.mjs` forks a grandchild to run the loader, so a SIGKILL delivered
 * to the process spawnSync started reaches the launcher, not the code — and the
 * launcher exits normally, reporting `signal: null`. Loading tsx as an import
 * hook instead keeps the migration in the one process we spawned, which is the
 * only way the test can observe the kill it asked for.
 */
const TSX_LOADER = join(REPO_ROOT, "node_modules/tsx/dist/loader.mjs");

export interface Sandbox {
  /** A temporary STAPLE_HOME, so the hub under test is never the developer's. */
  home: string;
  /** The repository root. */
  repo: string;
  env: Record<string, string>;
  legacyDb: string;
  currentDb: string;
  journal: string;
}

const trash: string[] = [];

export function cleanupSandboxes(): void {
  while (trash.length > 0) rmSync(trash.pop()!, { recursive: true, force: true });
}

function track(dir: string): string {
  trash.push(dir);
  return dir;
}

function withHome<T>(home: string, fn: () => T): T {
  const prevStapleHome = process.env.STAPLE_HOME;
  const prevHome = process.env.HOME;
  process.env.STAPLE_HOME = home;
  process.env.HOME = home;
  try {
    return fn();
  } finally {
    if (prevStapleHome === undefined) delete process.env.STAPLE_HOME;
    else process.env.STAPLE_HOME = prevStapleHome;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
  }
}

/** A repository whose staple state lives in the CURRENT `.staple/staple.db` layout. */
export function makeCurrentRepo(prefix = "a5"): Sandbox {
  const home = track(tempDir(`${prefix}-home`));
  const repo = track(tempDir(`${prefix}-repo`));
  const env = { HOME: home, STAPLE_HOME: home };
  withHome(home, () => {
    const ws = initWorkspace({ dir: repo });
    ws.store.db.close();
  });
  return {
    home,
    repo,
    env,
    legacyDb: join(repo, ".tasks", "tasks.db"),
    currentDb: join(repo, ".staple", "staple.db"),
    journal: join(repo, ".staple", "migration.json"),
  };
}

/**
 * A repository in the LEGACY layout: `initWorkspace`, then the directory and file
 * are renamed to what the previous release wrote, then `initWorkspace` runs again so
 * the hub row points at the legacy path exactly as it would have.
 */
export function makeLegacyRepo(prefix = "a5"): Sandbox {
  const box = makeCurrentRepo(prefix);
  renameSync(join(box.repo, ".staple"), join(box.repo, ".tasks"));
  renameSync(join(box.repo, ".tasks", "staple.db"), box.legacyDb);
  for (const suffix of ["-wal", "-shm"]) {
    const from = join(box.repo, ".tasks", `staple.db${suffix}`);
    if (existsSync(from)) renameSync(from, `${box.legacyDb}${suffix}`);
  }
  withHome(box.home, () => {
    const ws = initWorkspace({ dir: box.repo });
    ws.store.db.close();
  });
  return box;
}

export function cli(box: Sandbox, args: string[], extraEnv: Record<string, string> = {}): CliResult {
  return runCliAt(box.repo, args, { ...box.env, ...extraEnv });
}

/** Create `count` issues directly in the workspace store, returning their titles. */
export function seedIssues(box: Sandbox, count: number, prefix = "task"): string[] {
  return withHome(box.home, () => {
    const found = findWorkspace(box.repo);
    if (!found) throw new Error(`No workspace found at ${box.repo}`);
    const ws = openWorkspace(found.dbPath);
    try {
      const titles: string[] = [];
      for (let i = 1; i <= count; i += 1) {
        const title = `${prefix} ${i}`;
        ws.store.createIssue({ title });
        titles.push(title);
      }
      return titles;
    } finally {
      ws.store.db.close();
    }
  });
}

/** Issue titles as resolved from the workspace root (including default horizons). */
export function issueTitles(box: Sandbox): string[] {
  return withHome(box.home, () => {
    const found = findWorkspace(box.repo);
    if (!found) throw new Error(`No workspace found at ${box.repo}`);
    const ws = openWorkspace(found.dbPath);
    try {
      return ws.store.listIssues({ includeResolved: true }).map((issue) => issue.title).sort();
    } finally {
      ws.store.db.close();
    }
  });
}

export interface ChildOutcome {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  payload: { ok: boolean; result?: Record<string, unknown>; code?: string; message?: string } | null;
}

/**
 * Run one migration in a child process, optionally killing it at a journal
 * state boundary.
 */
export function migrateInChild(box: Sandbox, crashAt?: string): ChildOutcome {
  const result = spawnSync(process.execPath, migrateChildNodeArgs([box.repo]), {
    cwd: box.repo,
    env: bareEnv({ ...box.env, ...(crashAt ? { STAPLE_MIGRATE_CRASH_AT: crashAt } : {}) }),
    encoding: "utf8",
    timeout: 30_000,
  });
  const stdout = result.stdout ?? "";
  let payload: ChildOutcome["payload"] = null;
  const line = stdout.trim().split("\n").filter(Boolean).pop();
  if (line?.startsWith("{")) {
    try {
      payload = JSON.parse(line) as ChildOutcome["payload"];
    } catch {
      payload = null;
    }
  }
  return { status: result.status, signal: result.signal, stdout, stderr: result.stderr ?? "", payload };
}

/** Hub rows straight out of the registry file, bypassing every product surface. */
export function hubRows(box: Sandbox): Array<{ slug: string; prefix: string; path: string }> {
  const path = join(box.home, "hub.db");
  if (!existsSync(path)) return [];
  const db = new DatabaseSync(path);
  try {
    return db.prepare("SELECT slug, prefix, path FROM workspaces ORDER BY slug").all() as Array<{
      slug: string;
      prefix: string;
      path: string;
    }>;
  } finally {
    db.close();
  }
}

export function walSize(dbPath: string): number {
  const wal = `${dbPath}-wal`;
  return existsSync(wal) ? statSync(wal).size : 0;
}

/** Make a directory that is a plausible repository but holds no staple state. */
export function nestedDir(box: Sandbox, ...segments: string[]): string {
  const dir = join(box.repo, ...segments);
  mkdirSync(dir, { recursive: true });
  return dir;
}
