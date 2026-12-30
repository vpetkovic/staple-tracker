/**
 * Regression tests for detached CLI cloud auto-sync triggers.
 *
 * Verifies that:
 *  1. `staple ls --json` and `staple comment ... --json` with `auto: true`
 *     against a blackholed TCP socket exit promptly without waiting for the
 *     2-3s auto-sync network budget.
 *  2. `spawnCommandTrigger` enforces cheap local gates (recursion guard,
 *     no-connections, manual, backoff, cooldown) before spawning any child.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUTO_SYNC_BOUNDS } from "../src/core/cloud/auto.js";
import { writeAutoSyncState } from "../src/core/cloud/auto-state.js";
import { spawnCommandTrigger } from "../src/core/cloud/auto-triggers.js";
import { writeConnection } from "../src/core/cloud/connection.js";
import { initWorkspace } from "../src/core/workspace.js";
import { bareEnv } from "./fixtures/characterize-support.js";
import { testPackageDir } from "./fixtures/package-payload.js";
import { spawnAsync } from "./fixtures/spawn-async.js";

let home: string;
let repoDir: string;
let dbPath: string;
let repositoryId: string;
let previousHome: string | undefined;

function connect(endpoint: string, auto: boolean): void {
  writeConnection(home, {
    schemaVersion: 1,
    repositoryId,
    endpoint,
    deviceId: "11111111-2222-3333-4444-555555555555",
    label: "detached-test-device",
    credentialMechanism: "file",
    connectedAt: new Date().toISOString(),
    auto,
    backup: false,
    protocol: 1,
  });
  writeFileSync(join(home, "cloud", `${repositoryId}.token`), "stpl_test_token\n", { mode: 0o600 });
}

beforeEach(() => {
  previousHome = process.env.STAPLE_HOME;
  home = mkdtempSync(join(tmpdir(), "staple-detached-home-"));
  repoDir = mkdtempSync(join(tmpdir(), "staple-detached-repo-"));
  process.env.STAPLE_HOME = home;
  mkdirSync(join(repoDir, ".staple"), { recursive: true });
  const ws = initWorkspace({ dir: repoDir, slug: "detached-test" });
  dbPath = ws.dbPath;
  ws.store.createIssue({ title: "Detached trigger task", assignee: "agent-a" });
  ws.store.db.close();
  repositoryId = (JSON.parse(readFileSync(join(dirname(dbPath), "repository.json"), "utf8")) as {
    repositoryId: string;
  }).repositoryId;
});

afterEach(() => {
  if (previousHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
  rmSync(repoDir, { recursive: true, force: true });
});

describe("detached CLI auto-sync trigger", () => {
  it("guards against recursion and skips spawning when gated locally", () => {
    // 1. No connections at all
    expect(spawnCommandTrigger("ls", ["--db", dbPath], { home, dbPath })).toEqual({
      spawned: false,
      reason: "no-connections",
    });

    // 2. Manual mode
    connect("http://127.0.0.1:1", false);
    expect(spawnCommandTrigger("comment", ["--db", dbPath], { home, dbPath })).toEqual({
      spawned: false,
      reason: "manual",
    });

    // 3. Auto enabled, but recursion guard is set
    connect("http://127.0.0.1:1", true);
    const savedChild = process.env.STAPLE_AUTO_SYNC_CHILD;
    process.env.STAPLE_AUTO_SYNC_CHILD = "1";
    try {
      expect(spawnCommandTrigger("ls", ["--db", dbPath], { home, dbPath })).toEqual({
        spawned: false,
        reason: "cancelled",
      });
    } finally {
      if (savedChild === undefined) delete process.env.STAPLE_AUTO_SYNC_CHILD;
      else process.env.STAPLE_AUTO_SYNC_CHILD = savedChild;
    }

    // 4. Auto enabled, but inside backoff window
    const now = Date.now();
    writeAutoSyncState(home, repositoryId, {
      lastAttemptAt: new Date(now - 120_000).toISOString(),
      lastOkAt: null,
      consecutiveFailures: 2,
      nextEligibleAt: new Date(now + 60_000).toISOString(),
      lastOutcome: "failed",
    });
    expect(spawnCommandTrigger("ls", ["--db", dbPath], { home, dbPath, now })).toEqual({
      spawned: false,
      reason: "backoff",
    });

    // 5. Auto enabled, but inside cooldown/floor window
    writeAutoSyncState(home, repositoryId, {
      lastAttemptAt: new Date(now - 1_000).toISOString(),
      lastOkAt: new Date(now - 1_000).toISOString(),
      consecutiveFailures: 0,
      nextEligibleAt: null,
      lastOutcome: "synced",
    });
    expect(spawnCommandTrigger("ls", ["--db", dbPath], { home, dbPath, now })).toEqual({
      spawned: false,
      reason: "too-soon",
    });
  });

  it("does not block CLI exit on a blackholed socket for reads or writes", async () => {
    const sockets = new Set<net.Socket>();
    const blackhole = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => blackhole.listen(0, "127.0.0.1", resolve));
    const { port } = blackhole.address() as net.AddressInfo;

    const stapleMjs = join(testPackageDir(), "staple.mjs");
    expect(existsSync(stapleMjs)).toBe(true);

    try {
      connect(`http://127.0.0.1:${port}`, true);
      const env = bareEnv({ STAPLE_HOME: home, STAPLE_AGENT: "detached-test" });

      // Read command (`startup` budget is 2,000ms) must return far below the budget.
      const lsStart = performance.now();
      const lsRes = await spawnAsync(process.execPath, [stapleMjs, "ls", "--db", dbPath, "--json"], {
        cwd: repoDir,
        env,
        encoding: "utf8",
      });
      const lsMs = performance.now() - lsStart;
      expect(lsRes.status, lsRes.stderr).toBe(0);
      const issues = JSON.parse(lsRes.stdout) as Array<{ identifier: string; title: string }>;
      const task = issues.find((issue) => issue.title === "Detached trigger task");
      expect(task).toBeDefined();
      expect(lsMs).toBeLessThan(AUTO_SYNC_BOUNDS.startup.budgetMs - 500);

      // Clear clock so post-write trigger is eligible too.
      rmSync(join(home, "cloud", `${repositoryId}.autosync`), { force: true });

      // Write command (`post-write` budget is 3,000ms) must also return far below the budget.
      const commentStart = performance.now();
      const commentRes = await spawnAsync(
        process.execPath,
        [stapleMjs, "comment", task!.identifier, "hello offline", "--db", dbPath, "--json"],
        { cwd: repoDir, env, encoding: "utf8" },
      );
      const commentMs = performance.now() - commentStart;
      expect(commentRes.status, commentRes.stderr).toBe(0);
      expect(commentMs).toBeLessThan(AUTO_SYNC_BOUNDS["post-write"].budgetMs - 1_500);
    } finally {
      for (const socket of sockets) socket.destroy();
      blackhole.close();
      await new Promise((r) => setTimeout(r, 100));
    }
  }, 15_000);
});
