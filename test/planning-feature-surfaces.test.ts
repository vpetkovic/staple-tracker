import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { featureGate, labsNotice } from "../src/core/labs-gates.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { runCliAsync, startMcpClient, type McpHarness } from "./fixtures/contract-support.js";
const WS = "larkspur";
let home: string, cwd: string, mcp: McpHarness, ui: UiHandle, origin: string;
const cli = (...args: string[]) => runCliAsync([...args, "--ws", WS, "--json"], { STAPLE_HOME: home, STAPLE_AGENT: "worker" });
async function http(path: string, body?: object) {
  const response = await fetch(`${origin}${path}${path.includes("?") ? "&" : "?"}ws=${WS}`, { method: body ? "POST" : "GET", headers: { "x-staple-token": ui.token, origin, "content-type": "application/json" }, body: body ? JSON.stringify({ ws: WS, actor: "Larkspur owner", ...body }) : undefined });
  return { status: response.status, body: await response.json() };
}
beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "larkspur-flag-"));
  cwd = mkdtempSync(join(tmpdir(), "larkspur-cwd-"));
  process.env.STAPLE_HOME = home;
  expect((await runCliAsync(["init", "--global", WS], { STAPLE_HOME: home })).status).toBe(0);
  expect((await runCliAsync(["config", "set", "humanName", "Larkspur owner"], { STAPLE_HOME: home })).status).toBe(0);
  mcp = await startMcpClient({ home, cwd, agent: "worker" });
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(async () => { await mcp?.close(); ui?.close(); for (const path of [home, cwd]) if (path) rmSync(path, { recursive: true, force: true }); });

it("CLI, MCP and HTTP answer the plan at once, and nothing offers to switch it", async () => {
  for (const command of [["plan", "show"], ["idea", "ls"], ["horizon", "ls"]]) expect((await cli(...command)).status).toBe(0);
  expect((await mcp.call("list_ideas", { ws: WS })).isError).toBeFalsy();
  expect((await http("/api/plan")).status).toBe(200);
  expect((await http("/api/bootstrap")).body.features[WS]).toMatchObject({ planning: true });
  expect((await mcp.call("show_about", { ws: WS })).structuredContent).toMatchObject({ features: { planning: true } });
  // No switch: the key is unknown on every surface, and the old enable verb is gone.
  expect((await cli("settings", "get", "features.planning")).status).toBe(2);
  expect((await cli("settings", "set", "features.planning", "false", "--person")).status).toBe(2);
  expect((await mcp.call("get_setting", { ws: WS, key: "features.planning" })).isError).toBe(true);
  expect((await mcp.call("set_setting", { ws: WS, key: "features.planning", value: false, actor: "Larkspur owner" })).isError).toBe(true);
  expect((await http("/api/settings", { target: "settings", ops: [{ op: "set", key: "features.planning", value: false }] })).status).not.toBe(200);
  expect((await cli("plan", "enable", "--person")).status).toBe(2);
  expect((await http("/api/plan/enable", {})).status).toBe(404);
  expect((await http("/api/plan")).status).toBe(200);
});

it("no tool, instruction or about text calls planning experimental or names the old switch", async () => {
  const tools = await mcp.client.listTools();
  const descriptions = tools.tools.map(({ name, description = "" }) => {
    // Other features can still be experiments. Exempt only their exact Labs prefix.
    const flag = featureGate("mcp", name);
    if (!flag) return description;
    const notice = labsNotice(flag);
    expect(notice).not.toMatch(/planning/i);
    expect(description.startsWith(notice), name).toBe(true);
    return description.slice(notice.length);
  });
  const texts = [mcp.client.getInstructions() ?? "", ...descriptions, JSON.stringify((await mcp.call("show_about", { ws: WS })).content)];
  for (const text of texts) {
    expect(text).not.toMatch(/experimental/i);
    expect(text).not.toContain("features.planning");
  }
});

it("generic parent requests refuse idea parenting over MCP and HTTP", async () => {
  const task = JSON.parse((await cli("new", "Larkspur parent guard work")).stdout);
  const captured = await http("/api/plan/capture", { title: "Larkspur parent guard idea" });
  const idea = captured.body.idea.idea;
  const response = await mcp.call("update_task", { ws: WS, ref: task.id, parent: idea.id });
  expect(response.isError).toBe(true); expect(JSON.stringify(response)).toContain("idea");
  const page = await http("/api/action", { type: "update", ref: task.id, parent: idea.id });
  expect(page.status).toBe(409); expect(JSON.stringify(page.body)).toContain("idea");
});
