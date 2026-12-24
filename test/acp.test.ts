import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnAsync } from "./fixtures/spawn-async.js";
import { packageEntryNodeArgs } from "./fixtures/test-bundles.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { AcpBridge, bridgeIdentity, agentName } from "../src/core/acp.js";
import { readUsageLedger } from "../src/core/telemetry/usage-ledger.js";
import { readAcpUsage } from "../src/core/telemetry/acp-usage.js";
import { sessionRefOf } from "../src/core/telemetry/formats.js";
import { setBudgetCapture } from "../src/core/telemetry/budget-config.js";
import { readBudget } from "../src/core/telemetry/read-budget.js";
import { removeDir, tempDir } from "./fixtures/characterize-support.js";
import { startMcpClient, toolPayload } from "./fixtures/contract-support.js";

let home: string;
let bridge: AcpBridge;
const sessionId = "private-session";
const ref = sessionRefOf("opencode", sessionId);
const request = (method: string, id: number, params: object = {}) => JSON.parse(bridge.request(JSON.stringify({ jsonrpc: "2.0", method, id, params })));
const reply = (id: number, result: object) => bridge.observe(JSON.stringify({ jsonrpc: "2.0", id, result }));
const update = (update: object) => bridge.observe(JSON.stringify({ method: "session/update", params: { sessionId, update } }));
function open() {
  request("initialize", 1);
  reply(1, { agentInfo: { name: "OpenCode", version: "1.1" } });
  const frame = request("session/new", 2, { cwd: home, mcpServers: [{ name: "other" }] });
  expect(frame.params.mcpServers.map((s: { name: string }) => s.name)).toEqual(["other", "staple"]);
  reply(2, { sessionId, models: { currentModelId: "initial" } });
  return Object.fromEntries(frame.params.mcpServers[1].env.map(({ name, value }: { name: string; value: string }) => [name, value]));
}
beforeEach(() => {
  home = tempDir("acp-bridge");
  bridge = new AcpBridge(home, { provider: "google", account: "studio" });
});
afterEach(() => {
  bridge.close();
  removeDir(home);
});

describe("ACP stdio bridge", () => {
  it("runs an installed command with literal arguments and keeps the stdio channel clean", async () => {
    const agent = `const readline = require("node:readline");
      if (process.argv[1] !== "$HOME && echo hello") process.exit(3);
      readline.createInterface({ input: process.stdin }).on("line", line => console.log(line));`;
    const input = JSON.stringify({ jsonrpc: "2.0", method: "session/new", id: 1, params: { cwd: home, mcpServers: [] } }) + "\n";
    const result = await spawnAsync(process.execPath,
      packageEntryNodeArgs(["acp", "--harness", "test-agent", "--", process.execPath, "-e", agent, "$HOME && echo hello"]),
      { cwd: home, input, env: { HOME: home, STAPLE_HOME: home }, timeout: 10000 });
    expect(result.status, result.stderr).toBe(0);
    const server = JSON.parse(result.stdout).params.mcpServers[0];
    expect(server).toMatchObject({ name: "staple", command: process.execPath });
    expect(server.type).toBeUndefined();
  });

  it("recognizes known MCP clients without guessing a generic host and accepts new ACP ids", () => {
    expect(agentName("Claude Code")).toBe("claude_code");
    expect(agentName("codex-mcp-client")).toBe("codex");
    expect(agentName("Gemini CLI")).toBe("gemini");
    expect(agentName("generic-sdk")).toBeUndefined();
    expect(agentName("Acme Local", true)).toBe("acme-local");
  });

  it("keeps the first prompt active when the agent rejects an overlapping request", () => {
    setBudgetCapture(home, true);
    open();
    request("session/prompt", 3, { sessionId });
    request("session/prompt", 4, { sessionId });
    bridge.observe(JSON.stringify({ id: 4, error: { code: -32000 } }));
    reply(3, { stopReason: "end_turn", usage: { inputTokens: 20, outputTokens: 4, totalTokens: 24 } });
    expect(readAcpUsage(home)).toMatchObject([{ reportedTurns: 1, totalTokens: 24 }]);
  });

  it("passes through permissions and existing MCP servers and never records usage without consent", () => {
    const env = open();
    expect(bridgeIdentity(env)).toMatchObject({ harness: "opencode", model: "initial", sessionRef: ref });
    const line = '{"jsonrpc":"2.0","id":7,"result":{"outcome":"cancelled"}}';
    expect(bridge.request(line)).toBe(line);
    const existing = { cwd: home, mcpServers: [{ name: "staple", command: "/mine" }] };
    expect(request("session/new", 8, existing).params).toEqual(existing);
    update({ sessionUpdate: "usage_update", size: 200, used: 20 });
    expect(existsSync(join(home, "hub.db"))).toBe(false);
    bridge.close();
    expect(bridgeIdentity(env)).toBeUndefined();
  });

  it("supplies the current model, session and provider to a real MCP checkout and reports session measurements separately", async () => {
    const env = open();
    setBudgetCapture(home, true);
    const client = await startMcpClient({ home, cwd: home, agent: "worker", env });
    try {
      await client.call("init", { global: true, slug: "acp" });
      const ws = "acp";
      const issue = toolPayload(await client.call("create_task", { title: "Run", ws })) as { identifier: string };
      update({ sessionUpdate: "config_option_update", configOptions: [{ category: "model", currentValue: "gemini-3" }] });
      const task = toolPayload(await client.call("checkout_task", { ws, ref: issue.identifier, harness_session: sessionId, account: "studio" })) as { attempt: { id: string } };
      expect(task.attempt).toMatchObject({
        harness: { name: "opencode", model: "gemini-3", sessionRef: ref },
        providerBinding: { provider: "google", accountRef: "studio" },
      });
      request("session/prompt", 3, { sessionId });
      const usage = { totalTokens: 50, inputTokens: 35, outputTokens: 15, cachedReadTokens: 20, extra: "private" };
      const snapshot = { sessionUpdate: "usage_update", used: 90, size: 100, cost: { amount: 1.25, currency: "USD" } };
      update(snapshot);
      update(snapshot);
      reply(3, { stopReason: "end_turn", usage });
      reply(3, { stopReason: "end_turn", usage });
      const detail = toolPayload(await client.call("get_attempt", { ws, attempt_id: task.attempt.id }));
      expect(detail).toMatchObject({ acpSessions: [{ context: { used: 90, size: 100 }, cost: snapshot.cost,
        reportedTurns: 1, totalTokens: 50, lastTurn: { cachedReadTokens: 20 } }] });
      expect(readUsageLedger(home)).toMatchObject({
        requests: [{ sessionRef: ref, source: "acp", totalTokens: 50, inputTokens: 15, cacheReadTokens: 20, model: "gemini-3" }],
        sessionCosts: [{ costAmount: 1.25, currency: "USD", costProvenance: "reported" }],
      });
      expect(JSON.stringify(detail)).not.toContain("private-session");
      expect(JSON.stringify(readAcpUsage(home))).not.toContain("private");
      expect(readBudget(home, {}).accounts).toEqual([]);
    } finally {
      await client.close();
    }
  });

  it("observes v2 agents without stdio MCP support without adding an unsupported server", () => {
    setBudgetCapture(home, true);
    request("initialize", 1);
    reply(1, { protocolVersion: 2, info: { name: "Remote" }, capabilities: { session: { mcp: { http: {} } } } });
    expect(request("session/new", 2, { cwd: home }).params).toEqual({ cwd: home });
    reply(2, { sessionId });
    update({ sessionUpdate: "usage_update", used: 100, size: 8000 });
    expect(readAcpUsage(home)).toMatchObject([{ harness: "remote", context: { used: 100, size: 8000 }, totalTokens: null }]);
  });

  it("merges partial v2 context updates and clears only fields explicitly set to null", () => {
    setBudgetCapture(home, true);
    request("initialize", 1);
    reply(1, { protocolVersion: 2, info: { name: "Acme" }, capabilities: { session: {} } });
    request("session/new", 2, { cwd: home });
    reply(2, { sessionId });
    const cost = { amount: 0.25, currency: "USD" };
    update({ sessionUpdate: "usage_update", size: 8000, cost });
    update({ sessionUpdate: "usage_update", used: 50 });
    expect(readAcpUsage(home)).toMatchObject([{ context: { used: 50, size: 8000 }, cost }]);
    update({ sessionUpdate: "usage_update", used: 20, cost: null });
    expect(readAcpUsage(home)).toMatchObject([{ context: { used: 20, size: 8000 }, cost: null }]);
    expect(readUsageLedger(home).sessionCosts).toEqual([]);
    update({ sessionUpdate: "usage_update", size: null });
    expect(readAcpUsage(home)).toMatchObject([{ context: { used: 20, size: null } }]);
    update({ sessionUpdate: "usage_update", used: null });
    expect(readAcpUsage(home)).toMatchObject([{ context: null }]);
  });

  it("handles v2 idle once, ignores replay and malformed readings, and rechecks capture", () => {
    setBudgetCapture(home, true);
    request("initialize", 1);
    reply(1, { protocolVersion: 2, info: { name: "Acme" }, capabilities: { session: { mcp: { stdio: {} } } } });
    const frame = request("session/new", 2, { cwd: home });
    expect(frame.params.mcpServers[0].type).toBe("stdio");
    reply(2, { sessionId });
    const idle = { sessionUpdate: "state_update", state: "idle", usage: { totalTokens: 19, inputTokens: 16, outputTokens: 3 } };
    update(idle);
    update({ sessionUpdate: "usage_update", used: -1, size: 0 });
    expect(readAcpUsage(home)).toEqual([]);
    request("session/prompt", 5, { sessionId });
    reply(5, {});
    update(idle);
    update(idle);
    setBudgetCapture(home, false);
    update({ sessionUpdate: "usage_update", used: 10, size: 20 });
    expect(readAcpUsage(home)).toMatchObject([{ totalTokens: 19, reportedTurns: 1, context: null, cost: null }]);
  });
});
