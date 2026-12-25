/**
 * `staple flow review|evidence|finding` and the `record_flow_evidence` MCP tool write one record
 * through one operation, stamped from their own process, and `show`, `get_task` and
 * `/api/agent-context` list them. Exit codes follow the rest of the CLI.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sessionRefOf } from "../src/core/telemetry/formats.js";
import { bareEnv, removeDir, tempDir } from "./fixtures/characterize-support.js";
import { cliEnvelope, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import { spawnAsync } from "./fixtures/spawn-async.js";
import { cliNodeArgs } from "./fixtures/test-bundles.js";

const WS = "app";
const SESSION = "builder-session";
type Json = Record<string, any>;

let home: string;
let mcp: McpHarness;

async function run(args: string[], env: Record<string, string> = {}) {
  const { status, stdout, stderr } = await spawnAsync(process.execPath, cliNodeArgs([...args, "--ws", WS]), {
    cwd: home, env: bareEnv({ STAPLE_HOME: home, HOME: home, STAPLE_AGENT: "reviewer", ...env }), encoding: "utf8",
  });
  return { status, stdout, stderr };
}
async function cli(args: string[], env: Record<string, string> = {}): Promise<Json> {
  const result = await run([...args, "--json"], env);
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as Json;
}
const newRef = async (title: string) => String((await cli(["new", title])).identifier);
const tool = async (input: Json) => toolPayload(await mcp.call("record_flow_evidence", { ws: WS, ...input })) as Json;

beforeAll(async () => {
  home = tempDir("flow-evidence");
  await spawnAsync(process.execPath, cliNodeArgs(["init", "--global", WS]), { cwd: home, env: bareEnv({ STAPLE_HOME: home, HOME: home }), encoding: "utf8" });
  mcp = await startMcpClient({ home, cwd: home, agent: "sub-agent", env: { CLAUDE_CODE_SESSION_ID: SESSION } });
}, 60_000);
afterAll(async () => {
  await mcp?.close();
  removeDir(home);
});

describe("staple flow", () => {
  it("records a review, a check and an answer, stamped with the shell's session, and shows them", async () => {
    const ref = await newRef("Export the report");
    expect(await cli(["show", ref])).not.toHaveProperty("flowRecords");
    await cli(["checkout", ref, "--agent", "bot"]);

    const env = { CODEX_THREAD_ID: "second-opinion" };
    const review = await cli(["flow", "review", ref, "--verdict", "changes", "--reviewer", "security", "--findings", "2", "-m", "Rows are dropped"], env);
    expect(review).toMatchObject({
      ref, source: "record", actor: "reviewer", reviewer: "security", verdict: "changes", findings: 2, note: "Rows are dropped",
      session: sessionRefOf("codex", "second-opinion"), provider: "openai", model: null, stage: null,
    });
    const check = await cli(["flow", "evidence", ref, "--command", "npm test", "--exit", "1", "--summary", "12 passed, 1 failed"]);
    expect(check).toMatchObject({ command: "npm test", exitCode: 1, summary: "12 passed, 1 failed", session: null, provider: null, model: null });
    const filed = await newRef("Rows are dropped");
    const answer = await cli(["flow", "finding", ref, "--review", review.id.slice(0, 8), "--n", "2", "--disposition", "blocker", "--ticket", filed]);
    expect(answer).toMatchObject({ reviewId: review.id, number: 2, disposition: "blocker", ticket: filed });

    const shown = await cli(["show", ref]);
    const recorded = ({ ref: _, ...record }: Json) => record;
    expect(shown.flowRecords).toEqual({ reviews: [recorded(review)], evidence: [recorded(check)], findings: [recorded(answer)] });
    // The reviewer is not the holder, so its session is not given to the holder's attempt.
    expect(shown.attempts.current).toMatchObject({ agent: "bot", harness: null });

    const text = (await run(["show", ref])).stdout;
    expect(text).toContain(`review ${review.id}  changes · 2 findings · by security · session ${review.session} (openai)\n      Rows are dropped`);
    expect(text).toContain("check  exit 1 · npm test · by reviewer · session unknown\n      12 passed, 1 failed");
    expect(text).toContain(`finding 2 of review ${review.id.slice(0, 8)}  blocker ${filed} · by reviewer`);
    expect(text + JSON.stringify(shown)).not.toContain("second-opinion");
  }, 60_000);

  it("refuses with exit 2 what is missing or wrong, 3 what does not exist, and writes nothing", async () => {
    const ref = await newRef("Refusals");
    const refused: Array<[string[], number, RegExp]> = [
      [["flow"], 2, /needs a subcommand/],
      [["flow", "approve", ref], 2, /Unknown subcommand "approve"/],
      [["flow", "review"], 2, /needs an issue reference/],
      [["flow", "review", ref, "--verdict", "pass"], 2, /needs --reviewer, --findings/],
      [["flow", "review", ref, "--verdict", "fine", "--reviewer", "x", "--findings", "0"], 2, /one of pass, changes/],
      [["flow", "evidence", ref, "--command", "npm test", "--exit", "ok", "--summary", "s"], 2, /--exit is a whole number/],
      [["flow", "evidence", ref, "npm", "test"], 2, /takes one reference/],
      [["flow", "finding", ref, "--review", "00000000", "--n", "1", "--disposition", "fix-here"], 3, /No review/],
      [["flow", "review", "APP-999", "--verdict", "pass", "--reviewer", "x", "--findings", "0"], 3, /APP-999/],
    ];
    for (const [args, status, message] of refused) {
      const result = await run([...args, "--json"]);
      expect(result.status, args.join(" ")).toBe(status);
      expect(cliEnvelope(result as never).message, args.join(" ")).toMatch(message);
    }
    expect(await cli(["show", ref])).not.toHaveProperty("flowRecords");
  }, 60_000);

  it("is in staple flow --help and staple help", async () => {
    for (const args of [["flow", "--help"], ["help"]]) {
      const { stdout } = await run(args);
      for (const verb of ["review", "evidence", "finding"]) expect(stdout).toContain(`flow ${verb} <ref>`);
    }
  });
});

describe("record_flow_evidence", () => {
  it("writes what the CLI writes, stamped with the server's session: a sub-agent's is its parent's", async () => {
    const ref = await newRef("Same session");
    const session = sessionRefOf("claude_code", SESSION);
    const claimed = await cli(["checkout", ref, "--agent", "builder"], { CLAUDE_CODE_SESSION_ID: SESSION });
    expect(claimed.attempt.harness.sessionRef).toBe(session);

    const review = await tool({ ref, type: "review", verdict: "pass", reviewer: "adversarial", findings: 1 });
    expect(review).toMatchObject({ ref, actor: "sub-agent", reviewer: "adversarial", verdict: "pass", session, provider: "anthropic" });
    const check = await tool({ ref, type: "evidence", command: "npm test", exit_code: 0, summary: "13 passed" });
    const answer = await tool({ ref, type: "finding", review: review.id, number: 1, disposition: "note-only", note: "Style" });
    const viaCli = await cli(["flow", "evidence", ref, "--command", "npm test", "--exit", "0", "--summary", "13 passed"], { CLAUDE_CODE_SESSION_ID: SESSION, STAPLE_AGENT: "sub-agent" });
    const content = ({ id: _id, at: _at, ...record }: Json) => record;
    expect(content(check)).toEqual(content(viaCli));

    const { flowRecords } = toolPayload(await mcp.call("get_task", { ref, ws: WS })) as Json;
    expect(flowRecords).toEqual((await cli(["show", ref])).flowRecords);
    expect(flowRecords).toMatchObject({ reviews: [{ id: review.id }], findings: [{ id: answer.id }] });
    expect(flowRecords.evidence).toHaveLength(2);
  }, 60_000);

  it("gives the holder's attempt a session it did not have, as the holder's comment does", async () => {
    const ref = await newRef("Unknown until now");
    await cli(["checkout", ref, "--agent", "late"]);
    await cli(["flow", "evidence", ref, "--command", "npm test", "--exit", "0", "--summary", "ok", "--agent", "late"], { CLAUDE_CODE_SESSION_ID: "late-session" });
    expect((await cli(["show", ref])).attempts.current.harness).toMatchObject({ sessionRef: sessionRefOf("claude_code", "late-session") });
  }, 60_000);

  it("refuses a field its type needs and lacks, or does not take", async () => {
    const ref = await newRef("Typed");
    const refuse = async (input: Json) => {
      const result = await mcp.call("record_flow_evidence", { ref, ws: WS, ...input });
      expect(result.isError).toBe(true);
      return JSON.stringify(result.content);
    };
    expect(await refuse({ type: "evidence", command: "npm test" })).toMatch(/type evidence needs exit_code, summary/);
    expect(await refuse({ type: "review", verdict: "pass", reviewer: "x", findings: 0, disposition: "blocker" })).toMatch(/type review does not take disposition/);
    expect(toolPayload(await mcp.call("get_task", { ref, ws: WS }))).not.toHaveProperty("flowRecords");
  });
});
