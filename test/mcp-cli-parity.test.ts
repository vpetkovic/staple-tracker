import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import { recordAcpUsage } from "../src/core/telemetry/acp-usage.js";
import { initWorkspace, resolveWorkspace } from "../src/core/workspace.js";
import { cleanEnv, mcpEnvelope, startMcpClient, toolPayload } from "./fixtures/contract-support.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";

const tempRoots: string[] = [];
let home: string;
let repoDir: string;
let repoSlug: string;
let globalSlug: string;

function scratch(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `staple-mcp-parity-${label}-`));
  tempRoots.push(dir);
  return dir;
}

function runCli(args: string[], options: { cwd?: string; env?: Record<string, string> } = {}): unknown {
  const result = spawnSync(process.execPath, cliNodeArgs(args), {
    cwd: options.cwd ?? repoDir,
    env: cleanEnv({ STAPLE_HOME: home, STAPLE_AGENT: "parity-cli", ...options.env }),
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`staple ${args.join(" ")} failed (${result.status}): ${result.stderr || result.stdout}`);
  }
  return JSON.parse(result.stdout);
}

beforeAll(() => {
  home = scratch("home");
  process.env.STAPLE_HOME = home;

  repoDir = scratch("repo");
  const repoWs = initWorkspace({ dir: repoDir, slug: "parity-repo" });
  repoSlug = repoWs.store.slug;
  repoWs.store.db.close();

  const globalWs = initWorkspace({ global: true, slug: "parity-global" });
  globalSlug = globalWs.store.slug;
  globalWs.store.db.close();
});

afterAll(() => {
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
  delete process.env.STAPLE_HOME;
});

describe("MCP / CLI parity tools", () => {
  it("list_document_revisions matches staple doc --revisions --json", async () => {
    const harness = await startMcpClient({ home, cwd: repoDir, agent: "parity-mcp" });
    try {
      const created = toolPayload(
        await harness.call("create_task", { title: "Document revisions test" }),
      ) as { identifier: string };
      const ref = created.identifier;

      await harness.call("put_document", {
        ref,
        key: "plan",
        body: "# v1\n",
        change_summary: "initial draft",
      });
      await harness.call("put_document", {
        ref,
        key: "plan",
        body: "# v2\n",
        change_summary: "added rollout",
      });

      const mcpResult = toolPayload(
        await harness.call("list_document_revisions", { ref, key: "plan" }),
      ) as { revisions: Array<{ revision: number; author: string | null; changeSummary: string | null; createdAt: string }> };
      const cliResult = runCli(["doc", ref, "plan", "--revisions", "--json"]);

      expect(mcpResult.revisions).toEqual(cliResult);
      expect(mcpResult.revisions.map((r) => r.revision)).toEqual([2, 1]);
      expect(mcpResult.revisions[0]!.changeSummary).toBe("added rollout");

      // Unknown key returns empty list, not an error.
      const empty = toolPayload(
        await harness.call("list_document_revisions", { ref, key: "nonexistent" }),
      ) as { revisions: unknown[] };
      expect(empty.revisions).toEqual([]);

      // Blank key is refused with validation.
      const err = mcpEnvelope(await harness.call("list_document_revisions", { ref, key: "   " }));
      expect(err.code).toBe("validation");
    } finally {
      await harness.close();
    }
  }, 60_000);

  it("list_settings matches staple settings ls --json and supports ws targeting", async () => {
    const harness = await startMcpClient({ home, cwd: scratch("cold-settings"), agent: "parity-mcp" });
    try {
      await harness.call("set_setting", { key: "queue.policy", value: "strict", ws: repoSlug });

      const mcpResult = toolPayload(await harness.call("list_settings", { ws: repoSlug })) as {
        settings: Array<{ key: string; value?: unknown; source: string }>;
      };
      const cliResult = runCli(["settings", "ls", "--ws", repoSlug, "--json"]);

      expect(mcpResult.settings).toEqual(cliResult);
      expect(mcpResult.settings.find((s) => s.key === "queue.policy")).toMatchObject({
        value: "strict",
        source: "workspace",
      });

      // Restore default so later tests stay clean.
      await harness.call("set_setting", { key: "queue.policy", value: "advisory", ws: repoSlug });
    } finally {
      await harness.close();
    }
  }, 60_000);

  it("dismiss_attention dismisses stopped runs, refuses non-dismissible rows, and requires actor", async () => {
    const harness = await startMcpClient({ home, cwd: repoDir, agent: "parity-mcp" });
    try {
      // Create an epic + child so we can start and stop a run, plus gate an epic for the refusal check.
      const epic = toolPayload(
        await harness.call("create_task", { title: "Parity run epic", kind: "epic" }),
      ) as { identifier: string };
      await harness.call("create_task", { title: "Parity leaf", parent: epic.identifier });

      const started = toolPayload(
        await harness.call("start_run", { scope: epic.identifier }),
      ) as { id: string };
      // Stop via an automatic stop reason (a human-stopped run intentionally stays off attention).
      const { store } = resolveWorkspace({ ws: repoSlug });
      try {
        store.runs().stop(started.id, "staple run drive", null, "touched_main_line");
      } finally {
        store.db.close();
      }

      const before = (await harness.call("attention", {})).structuredContent as {
        rows: Array<{ kind: string; runId: string | null; key: string; dismissible: boolean }>;
      };
      const stoppedRow = before.rows.find((row) => row.kind === "run_stopped" && row.runId === started.id);
      expect(stoppedRow).toBeDefined();
      expect(stoppedRow!.dismissible).toBe(true);

      const dismissed = toolPayload(
        await harness.call("dismiss_attention", { target: started.id }),
      ) as { dismissed: { kind: string; runId: string | null; key: string } };
      expect(dismissed.dismissed.kind).toBe("run_stopped");
      expect(dismissed.dismissed.runId).toBe(started.id);

      const after = (await harness.call("attention", {})).structuredContent as {
        rows: Array<{ runId: string | null }>;
      };
      expect(after.rows.some((row) => row.runId === started.id)).toBe(false);

      // Dismissing again is not_found.
      expect(mcpEnvelope(await harness.call("dismiss_attention", { target: started.id })).code).toBe("not_found");

      // Blank target is validation.
      expect(mcpEnvelope(await harness.call("dismiss_attention", { target: "   " })).code).toBe("validation");

      // Pending gate is non-dismissible and refused with validation.
      const gatedEpic = toolPayload(
        await harness.call("create_task", { title: "Gated epic", kind: "epic" }),
      ) as { identifier: string };
      await harness.call("create_task", { title: "Gated child", parent: gatedEpic.identifier });
      const gated = await harness.call("gate_task", { ref: gatedEpic.identifier, owner: "VP" });
      expect(gated.isError).toBeFalsy();
      expect(mcpEnvelope(await harness.call("dismiss_attention", { target: gatedEpic.identifier })).code).toBe("validation");
    } finally {
      await harness.close();
    }

    // Without STAPLE_AGENT or explicit actor, dismiss_attention refuses with validation.
    const anon = await startMcpClient({ home, cwd: repoDir });
    try {
      const err = mcpEnvelope(await anon.call("dismiss_attention", { target: "anything" }));
      expect(err.code).toBe("validation");
      expect(String(err.message)).toContain("actor");
    } finally {
      await anon.close();
    }
  }, 60_000);

  it("list_acp_usage matches staple acp usage --json and filters by session_refs", async () => {
    const acpHome = scratch("acp-home");
    updateConfig(acpHome, { telemetry: { budgetCapture: true, bindings: [] } });

    const harness = await startMcpClient({ home: acpHome, cwd: scratch("acp-cwd"), agent: "parity-mcp" });
    try {
      const empty = toolPayload(await harness.call("list_acp_usage", {})) as { sessions: unknown[] };
      expect(empty.sessions).toEqual([]);

      recordAcpUsage(acpHome, "codex-acp", "sess-a", {
        snapshot: { used: 12000, size: 200000, cost: { amount: 0.42, currency: "USD" } },
      });
      recordAcpUsage(acpHome, "codex-acp", "sess-a", {
        usage: { totalTokens: 1500, inputTokens: 1000, outputTokens: 500 },
      });
      recordAcpUsage(acpHome, "claude-acp", "sess-b", {
        snapshot: { used: 4000, size: 100000 },
      });

      const all = toolPayload(await harness.call("list_acp_usage", {})) as {
        sessions: Array<{ sessionRef: string; harness: string; totalTokens: number | null }>;
      };
      const cliAll = runCli(["acp", "usage", "--json"], { env: { STAPLE_HOME: acpHome } });

      expect(all.sessions).toEqual(cliAll);
      expect(all.sessions).toHaveLength(2);
      expect(all.sessions.map((s) => s.sessionRef).sort()).toEqual(["sess-a", "sess-b"]);

      const filtered = toolPayload(
        await harness.call("list_acp_usage", { session_refs: ["sess-a"] }),
      ) as { sessions: Array<{ sessionRef: string; totalTokens: number | null; cost: { amount: number; currency: string } | null }> };
      expect(filtered.sessions).toHaveLength(1);
      expect(filtered.sessions[0]!.sessionRef).toBe("sess-a");
      expect(filtered.sessions[0]!.totalTokens).toBe(1500);
      expect(filtered.sessions[0]!.cost).toEqual({ amount: 0.42, currency: "USD" });
    } finally {
      await harness.close();
    }
  }, 60_000);

  it("check_guide matches staple guide --json across current, different, missing, global, ws and worktree cases", async () => {
    const guideRepo = scratch("guide-repo");
    const init = initWorkspace({ dir: guideRepo, slug: "guide-parity" });
    const guideSlug = init.store.slug;
    const guidePath = init.guidePath as string;
    init.store.db.close();

    const harness = await startMcpClient({ home, cwd: guideRepo, agent: "parity-mcp" });
    try {
      // Current
      const currentMcp = toolPayload(await harness.call("check_guide", {})) as {
        guidePath: string;
        slug: string;
        prefix: string;
        status: string;
        diff: string;
      };
      const currentCli = runCli(["guide", "--json"], { cwd: guideRepo }) as Record<string, unknown>;
      expect(currentMcp).toEqual({
        guidePath: currentCli.guidePath,
        slug: currentCli.slug,
        prefix: currentCli.prefix,
        status: "current",
        diff: "",
      });

      // Different
      writeFileSync(guidePath, "# Custom local guide\n");
      const diffMcp = toolPayload(await harness.call("check_guide", {})) as {
        status: string;
        diff: string;
      };
      const diffCli = runCli(["guide", "--json"], { cwd: guideRepo }) as { status: string; diff: string };
      expect(diffMcp.status).toBe("different");
      expect(diffMcp.diff).toBe(diffCli.diff);
      expect(diffMcp.diff).toContain("-# Custom local guide");

      // Missing
      unlinkSync(guidePath);
      const missingMcp = toolPayload(await harness.call("check_guide", {})) as {
        status: string;
        diff: string;
      };
      const missingCli = runCli(["guide", "--json"], { cwd: guideRepo }) as { status: string; diff: string };
      expect(missingMcp.status).toBe("missing");
      expect(missingMcp.diff).toBe(missingCli.diff);
      expect(missingMcp.diff).toContain("--- /dev/null");

      // Global workspace is refused with validation
      const globalErr = mcpEnvelope(await harness.call("check_guide", { ws: globalSlug }));
      expect(globalErr.code).toBe("validation");
      expect(String(globalErr.message)).toMatch(/Global workspaces have no AGENTS\.md guide/);
    } finally {
      await harness.close();
    }

    // Cold server with no workspace: not_found without ws, works with ws targeting.
    const cold = await startMcpClient({ home, cwd: scratch("guide-cold"), agent: "parity-mcp" });
    try {
      expect(mcpEnvelope(await cold.call("check_guide", {})).code).toBe("not_found");
      const viaWs = toolPayload(await cold.call("check_guide", { ws: guideSlug })) as {
        slug: string;
        status: string;
      };
      expect(viaWs.slug).toBe(guideSlug);
      expect(viaWs.status).toBe("missing");
    } finally {
      await cold.close();
    }

    // Linked git worktree: prefers the worktree's own branch guide when present.
    const mainGit = scratch("guide-git-main");
    const linkedGit = scratch("guide-git-wt");
    rmSync(linkedGit, { recursive: true, force: true });
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: mainGit, env: gitEnv });
    const wtInit = initWorkspace({ dir: mainGit, slug: "guide-wt" });
    wtInit.store.db.close();
    execFileSync("git", ["add", ".staple/AGENTS.md", ".staple/.gitignore"], { cwd: mainGit, env: gitEnv });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: mainGit, env: gitEnv });
    execFileSync("git", ["worktree", "add", "-q", "-b", "branch-guide", linkedGit], { cwd: mainGit, env: gitEnv });
    writeFileSync(join(linkedGit, ".staple", "AGENTS.md"), "# Worktree branch edit\n");

    const wtHarness = await startMcpClient({ home, cwd: linkedGit, agent: "parity-mcp" });
    try {
      const wtResult = toolPayload(await wtHarness.call("check_guide", {})) as {
        guidePath: string;
        status: string;
        diff: string;
      };
      expect(wtResult.guidePath).toBe(join(linkedGit, ".staple", "AGENTS.md"));
      expect(wtResult.status).toBe("different");
      expect(wtResult.diff).toContain("-# Worktree branch edit");
    } finally {
      await wtHarness.close();
      execFileSync("git", ["worktree", "remove", "--force", linkedGit], { cwd: mainGit, env: gitEnv });
    }
  }, 60_000);
});
