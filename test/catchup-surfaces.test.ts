/**
 * CLI (`staple catchup`) and MCP (`catch_up`) surface parity tests.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { initWorkspace } from "../src/core/workspace.js";
import { cleanEnv, mcpEnvelope, startMcpClient } from "./fixtures/contract-support.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";

const tempRoots: string[] = [];
let home: string;
let repoDir: string;
let taskRef: string;
let epicRef: string;

function scratch(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `staple-catchup-surface-${label}-`));
  tempRoots.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();
}

function runCliRaw(args: string[], cwd = repoDir) {
  return spawnSync(process.execPath, cliNodeArgs(args), {
    cwd,
    env: cleanEnv({ STAPLE_HOME: home, STAPLE_AGENT: "catchup-cli" }),
    encoding: "utf8",
  });
}

beforeAll(() => {
  home = scratch("home");
  process.env.STAPLE_HOME = home;
  repoDir = scratch("repo");
  git(repoDir, "init", "-b", "main");
  writeFileSync(join(repoDir, "app.ts"), "export const v = 1;\n");
  git(repoDir, "add", ".");
  git(repoDir, "commit", "-m", "init");
  const baseSha = git(repoDir, "rev-parse", "--short=12", "HEAD");

  git(repoDir, "checkout", "-b", "feat/drift");
  writeFileSync(join(repoDir, "app.ts"), "export const v = 2;\n");
  git(repoDir, "add", "app.ts");
  git(repoDir, "commit", "-m", "branch edit");

  git(repoDir, "checkout", "main");
  writeFileSync(join(repoDir, "app.ts"), "export const v = 9;\n");
  git(repoDir, "add", "app.ts");
  git(repoDir, "commit", "-m", "main edit");

  const ws = initWorkspace({ dir: repoDir, slug: "cu" });
  const epic = ws.store.createIssue({ title: "Catchup Epic", kind: "epic" });
  epicRef = epic.identifier;
  const task = ws.store.createIssue({ title: "Drifted Task", parent: epic.identifier });
  taskRef = task.identifier;
  ws.store.createIssue({ title: "Dependent Task", parent: epic.identifier, blockedBy: [task.identifier] });
  ws.store.checkoutIssue(task.identifier, "eng-1");
  setTicketBranch(ws.store, task.identifier, { branch: "feat/drift", base: baseSha }, "eng-1");
  writeCheckpoint(ws.store, task.identifier, { done: "started", next: "finish", filesTouched: "app.ts" }, "eng-1");
  ws.store.db.close();
});

afterAll(() => {
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
  delete process.env.STAPLE_HOME;
});

describe("catchup CLI and MCP parity", () => {
  it("matches between staple catchup --json and MCP catch_up for workspace and issue scopes", async () => {
    const harness = await startMcpClient({ home, cwd: repoDir, agent: "catchup-mcp" });
    try {
      const cliWs = JSON.parse(runCliRaw(["catchup", "--behind", "1", "--json"]).stdout) as Record<string, unknown>;
      const mcpWsRes = await harness.call("catch_up", { behind: 1 });
      const mcpWs = mcpWsRes.structuredContent as Record<string, unknown>;
      const normalize = (r: Record<string, unknown>) => ({ ...r, asOf: "<ts>", entries: (r.entries as Array<Record<string, unknown>>).map((e) => ({ ...e, ageSeconds: 0, claim: e.claim ? { ...(e.claim as Record<string, unknown>), heldSeconds: 0, idleSeconds: 0 } : null })) });
      expect(normalize(mcpWs)).toEqual(normalize(cliWs));
      expect((cliWs.counts as Record<string, number>).needs_reconcile).toBe(1);
      expect((mcpWsRes.content as Array<{ text?: string }>)[0]?.text).toContain(`[RECONCILE] ${taskRef}`);

      const cliEpic = JSON.parse(runCliRaw(["catchup", epicRef, "--behind", "1", "--json"]).stdout) as Record<string, unknown>;
      const mcpEpic = (await harness.call("catch_up", { ref: epicRef, behind: 1 })).structuredContent as Record<string, unknown>;
      expect(normalize(mcpEpic)).toEqual(normalize(cliEpic));
      expect((cliEpic.entries as Array<{ ref: string }>).map((e) => e.ref)).toContain(taskRef);

      // Human-readable CLI output prints posture, overlap, and blocks.
      const human = runCliRaw(["catchup", taskRef, "--behind", "1"]);
      expect(human.status).toBe(0);
      expect(human.stdout).toContain(`[RECONCILE] ${taskRef}`);
      expect(human.stdout).toContain("overlap  app.ts");
      expect(human.stdout).toContain("blocks (check before DROP)");

      // Unknown ref returns not_found on MCP and non-zero on CLI; blank ref returns validation on both.
      const missingMcp = mcpEnvelope(await harness.call("catch_up", { ref: "CU-9999" }));
      expect(missingMcp.code).toBe("not_found");
      expect(runCliRaw(["catchup", "CU-9999"]).status).not.toBe(0);

      const blankMcp = mcpEnvelope(await harness.call("catch_up", { ref: "  " }));
      expect(blankMcp.code).toBe("validation");
      expect(runCliRaw(["catchup", ""]).status).toBe(2);
    } finally {
      await harness.close();
    }
  }, 60_000);

  it("prints help with exit 0 and refuses invalid --behind or extra positionals", () => {
    const help = runCliRaw(["catchup", "--help"], scratch("help-only"));
    expect(help.status).toBe(0);
    expect(help.stdout.startsWith("staple catchup ")).toBe(true);

    const badBehind = runCliRaw(["catchup", "--behind", "0"]);
    expect(badBehind.status).toBe(2);
    expect(badBehind.stderr).toContain("positive integer");

    const extra = runCliRaw(["catchup", taskRef, epicRef]);
    expect(extra.status).toBe(2);
  });
});
