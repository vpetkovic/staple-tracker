/**
 * Marking a ticket's criteria across the CLI and MCP: `staple criteria <ref> --mark`,
 * `staple show`, `mark_criterion` and `get_task`, as real child processes and a real MCP
 * connection against one scratch staple home. Both call one store, so they answer one shape.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeCriterionMark } from "../src/core/milestone-marks.js";
import { openWorkspace } from "../src/core/open.js";
import { REPO_ROOT, bareEnv, removeDir, tempDir } from "./fixtures/characterize-support.js";
import { startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import { spawnAsync } from "./fixtures/spawn-async.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";

let home: string;
let dbPath: string;
let mcp: McpHarness;
const WS = "marks";

async function cli(...args: string[]): Promise<{ status: number; stdout: string; stderr: string }> {
  const result = await spawnAsync(process.execPath, cliNodeArgs([...args, "--ws", WS]), {
    cwd: REPO_ROOT,
    env: bareEnv({ STAPLE_HOME: home, HOME: home, STAPLE_AGENT: "agent-cli" }),
    encoding: "utf8",
    timeout: 30_000,
  });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

async function json(...args: string[]): Promise<Record<string, unknown>> {
  const result = await cli(...args, "--json");
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

async function tool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await mcp.call(name, { ws: WS, ...args });
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  return toolPayload(result) as Record<string, unknown>;
}

const newTicket = async (title: string) => String((await json("new", title, "--criteria", "Tests pass;Docs written")).identifier);

beforeAll(async () => {
  home = tempDir("criterion-surfaces");
  const init = await spawnAsync(process.execPath, cliNodeArgs(["init", "--global", WS, "--json"]), {
    cwd: REPO_ROOT,
    env: bareEnv({ STAPLE_HOME: home, HOME: home }),
    encoding: "utf8",
  });
  expect(init.status).toBe(0);
  dbPath = (JSON.parse(init.stdout) as { dbPath: string }).dbPath;
  mcp = await startMcpClient({ home, cwd: home, agent: "agent-mcp" });
}, 60_000);

afterAll(async () => {
  await mcp?.close();
  removeDir(home);
});

describe("a ticket's criterion marks on the CLI and over MCP", () => {
  it("answer one shape, and show and get_task then carry it", async () => {
    const ref = await newTicket("Marked");
    expect(await json("criteria", ref)).toEqual({ identifier: ref, acceptanceCriteria: ["Tests pass", "Docs written"] });
    expect(await tool("get_task", { ref })).not.toHaveProperty("criteriaMarks");

    const viaCli = await json("criteria", ref, "--mark", "1", "met", "--evidence", "https://ci.example.com/runs/7", "--evidence", "seen", "-m", "green");
    expect(viaCli).toMatchObject({
      identifier: ref,
      criteriaMarks: {
        counts: { met: 1, unmet: 0, unknown: 1, total: 2 },
        criteria: [{ verdict: "met", markedBy: "agent-cli", note: "green", evidence: [{ kind: "url" }, { kind: "text", value: "seen" }] }, { verdict: "unknown", marked: null }],
      },
    });
    const viaMcp = await tool("mark_criterion", { ref, position: 2, verdict: "unmet", note: "no docs" });
    expect(viaMcp).toMatchObject({ identifier: ref, criteriaMarks: { counts: { met: 1, unmet: 1, unknown: 0, total: 2 }, criteria: [{}, { verdict: "unmet", markedBy: "agent-mcp" }] } });

    expect(await json("criteria", ref)).toEqual(viaMcp);
    expect((await json("show", ref)).criteriaMarks).toEqual(viaMcp.criteriaMarks);
    expect((await tool("get_task", { ref })).criteriaMarks).toEqual(viaMcp.criteriaMarks);

    const shown = (await cli("show", ref)).stdout;
    expect(shown).toContain("acceptance criteria: 1/2 met");
    expect(shown).toContain("   1. met     Tests pass  [https://ci.example.com/runs/7, seen]  - green\n");
    expect((await cli("criteria", ref)).stdout).toContain("   2. unmet   Docs written  - no docs\n");
  }, 60_000);

  it("print an unmarked ticket's criteria as before", async () => {
    const ref = await newTicket("Unmarked");
    expect((await cli("show", ref)).stdout).toContain("\nacceptance criteria:\n  - Tests pass\n  - Docs written\n");
    expect((await cli("criteria", ref)).stdout).toBe("  1. Tests pass\n  2. Docs written\n");
  }, 60_000);

  it("say which marks count for nothing", async () => {
    const ref = await newTicket("Cleared");
    const store = openWorkspace(dbPath).store;
    // A mark another device made on a criterion this one no longer has.
    const mark = { criterion: "Announced", verdict: "met" as const, evidence: ["seen"], note: null, markedBy: "bob", runId: null, markedAt: "2026-12-01T00:00:00.000Z" };
    writeCriterionMark(store.db, store.getIssue(ref).id, 3, mark);
    store.db.close();
    const cleared = `cleared: bob's met mark on "Announced" (the criterion was removed)`;
    expect((await cli("criteria", ref)).stdout).toContain(cleared);
    expect((await cli("show", ref)).stdout).toContain(cleared);
    expect((await tool("get_task", { ref })).criteriaMarks).toMatchObject({ cleared: [{ criterion: "Announced", reason: "removed" }] });
  }, 60_000);

  it("refuse the same mark the same way, and a mark the CLI cannot read", async () => {
    const ref = await newTicket("Refused");
    const noEvidence = await cli("criteria", ref, "--mark", "1", "met");
    expect(noEvidence.status).toBe(2);
    expect(noEvidence.stderr).toContain("needs evidence");
    const overMcp = await mcp.call("mark_criterion", { ws: WS, ref, position: 1, verdict: "met" });
    expect(overMcp.isError).toBe(true);
    expect(JSON.stringify(overMcp.content)).toContain("needs evidence");
    for (const [args, says] of [
      [["--mark", "1"], "--mark 2 met"],
      [["--mark", "one", "met"], "--mark 2 met"],
      [["--mark", "1", "done"], "met, unmet or unknown"],
      [["--mark", "1", "--mark", "2", "unmet"], "One mark at a time"],
      [["--mark", "1", "unmet", "--rm", "2"], "not both in one call"],
      [["--evidence", "seen"], "go with a mark"],
    ] as const) {
      const result = await cli("criteria", ref, ...args);
      expect([result.status, result.stderr], args.join(" ")).toEqual([2, expect.stringContaining(says)]);
    }
    expect(await json("criteria", ref)).not.toHaveProperty("criteriaMarks");
  }, 60_000);

  it("mark a milestone's criterion as its own mark, a cited URL included", async () => {
    const milestone = String((await json("milestone", "new", "October", "--criteria", "Ships;Announced") as { milestone: { identifier: string } }).milestone.identifier);
    await json("criteria", milestone, "--mark", "1", "met", "--evidence", "seen");
    const marked = await tool("mark_criterion", { ref: milestone, position: 2, verdict: "met", evidence: ["https://example.com/post"] });
    const { goal } = (await json("milestone", "show", milestone)) as { goal: { pace: unknown } };
    const { pace, ...check } = goal;
    expect(marked.criteriaMarks).toEqual(check);
    // The milestone tool answers for a URL too.
    expect((await tool("get_milestone", { ref: milestone })).goal).toEqual(goal);
  }, 60_000);
});
