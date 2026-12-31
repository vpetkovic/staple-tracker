/**
 * The Labs gate contract: a CLI command, an MCP tool and an HTTP route behind one experiment
 * refuse with the same `feature_off` code, retry bit, detail and sentence while it is off, and
 * all answer once a person turns it on.
 *
 * The flags and gates are test-only fixtures (`fixtures/labs-gate-fixture.ts`), registered in
 * this process for the in-process HTTP server and in the CLI and MCP children through
 * `fixtures/labs-gate-entry.ts`: nothing real is gated in this build.
 */
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { configPath, updateConfig } from "../src/config/file.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { spawnAsync } from "./fixtures/spawn-async.js";
import { bundleEntryNodeArgs } from "./fixtures/test-bundles.js";
import {
  CONTRACT_AGENT,
  REPO_ROOT,
  cleanEnv,
  cliEnvelope,
  mcpEnvelope,
  mcpErrorProse,
  toolPayload,
  type CliResult,
  type ToolCallResult,
} from "./fixtures/contract-support.js";
import { CLI_EXIT_CODES, ERROR_CONTRACT, httpStatusFor, tripleOf } from "./fixtures/error-contract.js";
import { COMPUTER_GATE, GATED, OWN_HELP_GATED, WORKSPACE_GATE, registerLabsGateFixture } from "./fixtures/labs-gate-fixture.js";
import { featureGates } from "../src/core/labs-gates.js";

const WS = "contract";
const ENTRY = join(REPO_ROOT, "test/fixtures/labs-gate-entry.ts");

let home: string;
let emptyDir: string;
let mcp: Client;
let ui: UiHandle;
let origin: string;
let token: string;

function childEnv(): Record<string, string> {
  return cleanEnv({ STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT });
}

async function cli(...args: string[]): Promise<CliResult> {
  const result = await spawnAsync(process.execPath, bundleEntryNodeArgs("STAPLE_TEST_LABS_GATE_ENTRY", ENTRY, ["cli", ...args]), { cwd: REPO_ROOT, env: childEnv(), encoding: "utf8" });
  return { status: result.status ?? 0, stdout: result.stdout, stderr: result.stderr };
}

async function tool(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
  return (await mcp.callTool({ name, arguments: args })) as unknown as ToolCallResult;
}

async function http(path: string, init?: RequestInit): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${origin}${path}`, {
    ...init,
    headers: { "x-staple-token": token, "content-type": "application/json", ...(init?.headers as Record<string, string> | undefined) },
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** The HTTP error body as an envelope: the same keys an MCP or CLI envelope carries. */
function httpEnvelope(body: Record<string, unknown>): Record<string, unknown> {
  return { code: body.code, message: body.message, retryable: body.retryable, ...(body.detail === undefined ? {} : { detail: body.detail }) };
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-labs-gates-home-"));
  emptyDir = mkdtempSync(join(tmpdir(), "staple-labs-gates-cwd-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  registerLabsGateFixture();

  const init = await cli("init", "--global", WS);
  expect(init.status, init.stderr).toBe(0);

  const transport = new StdioClientTransport({ command: process.execPath, args: bundleEntryNodeArgs("STAPLE_TEST_LABS_GATE_ENTRY", ENTRY, ["mcp"]), cwd: emptyDir, env: childEnv(), stderr: "ignore" });
  mcp = new Client({ name: "staple-labs-gates", version: "0.0.0" });
  await mcp.connect(transport);
  await mcp.listTools();

  ui = startUiServer({ port: 0, hub: false, ws: WS });
  await once(ui.server, "listening");
  token = ui.token;
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
}, 90_000);

afterAll(async () => {
  await mcp?.close();
  ui?.close();
  rmSync(home, { recursive: true, force: true });
  rmSync(emptyDir, { recursive: true, force: true });
});

describe.each([
  {
    flag: WORKSPACE_GATE,
    expected: ERROR_CONTRACT.featureOff(WORKSPACE_GATE, "workspace", "experimental", `staple labs on ${WORKSPACE_GATE} --ws ${WS} --person`, WS),
    mcp: () => tool(GATED[WORKSPACE_GATE].mcp, { key: "queue.policy", ws: WS }),
    cli: () => cli(GATED[WORKSPACE_GATE].cli, "ls", "--ws", WS, "--json"),
    http: () => http(`${GATED[WORKSPACE_GATE].http}?ws=${WS}`),
  },
  {
    flag: COMPUTER_GATE,
    expected: ERROR_CONTRACT.featureOff(COMPUTER_GATE, "computer", "beta", `staple labs on ${COMPUTER_GATE} --person`),
    mcp: () => tool(GATED[COMPUTER_GATE].mcp, { ws: WS }),
    cli: () => cli(GATED[COMPUTER_GATE].cli, "ls", "--ws", WS, "--json"),
    http: () => http(GATED[COMPUTER_GATE].http),
  },
])("while $flag is off", (testCase) => {
  it("CLI, MCP and HTTP refuse with the same triple and the same sentence", async () => {
    const mcpResult = await testCase.mcp();
    expect(mcpResult.isError).toBe(true);
    const mcpError = mcpEnvelope(mcpResult);
    const cliResult = await testCase.cli();
    expect(cliResult.status).toBe(CLI_EXIT_CODES.feature_off);
    expect(cliResult.stdout).toBe("");
    const cliError = cliEnvelope(cliResult);
    const httpResult = await testCase.http();
    expect(httpResult.status).toBe(httpStatusFor("feature_off"));
    const httpError = httpEnvelope(httpResult.body);

    expect(tripleOf(mcpError)).toEqual(testCase.expected);
    expect(tripleOf(cliError)).toEqual(testCase.expected);
    expect(tripleOf(httpError)).toEqual(testCase.expected);
    expect(cliError.message).toBe(mcpError.message);
    expect(httpError.message).toBe(mcpError.message);
    expect(mcpErrorProse(mcpResult)).toBe(`ERROR(feature_off): ${String(mcpError.message)}`);
    expect(String(mcpError.message)).toContain(`Only a person turns it on: Settings → Labs, or \`${String(testCase.expected.detail!.enable)}\`.`);
  });
});

describe("the MCP tool list", () => {
  it("lists the gated tools whatever the flags say, each described as a Labs experiment", async () => {
    const { tools } = await mcp.listTools();
    for (const name of [GATED[WORKSPACE_GATE].mcp, GATED[COMPUTER_GATE].mcp]) {
      const listed = tools.find((t) => t.name === name);
      expect(listed, name).toBeDefined();
      expect(listed!.description).toMatch(/^Labs experiment "Contract (computer )?gate" \((experimental|beta)\): refused with feature_off while it is off; only a person turns it on\. \S/);
    }
    // An ungated tool keeps its description.
    expect(tools.find((t) => t.name === "get_task")!.description).not.toContain("Labs experiment");
  });

  it("never puts a flag in the startup instructions", () => {
    const instructions = mcp.getInstructions() ?? "";
    expect(instructions).not.toMatch(/labs|experiment|contractGate|contractComputerGate/i);
  });
});

describe("once a person turns the workspace flag on", () => {
  beforeAll(() => {
    resolveWorkspace({ ws: WS }).store.setSetting(`labs.${WORKSPACE_GATE}`, true, "A Person", { via: "cli" });
  });

  it("the tool, the command and the route answer, and the other surfaces are untouched", async () => {
    const mcpResult = await tool(GATED[WORKSPACE_GATE].mcp, { key: "queue.policy", ws: WS });
    expect(mcpResult.isError).toBeFalsy();
    expect(toolPayload(mcpResult)).toMatchObject({ key: "queue.policy" });

    const cliResult = await cli(GATED[WORKSPACE_GATE].cli, "ls", "--ws", WS, "--json");
    expect(cliResult.status, cliResult.stderr).toBe(0);
    expect(Array.isArray(JSON.parse(cliResult.stdout))).toBe(true);

    const httpResult = await http(`${GATED[WORKSPACE_GATE].http}?ws=${WS}`);
    expect(httpResult.status).toBe(200);
    expect(httpResult.body).toMatchObject({ workspace: WS });
  });

  it("a gated POST still reaches its route with the whole body the gate read", async () => {
    const answer = await http(GATED[WORKSPACE_GATE].http, { method: "POST", body: JSON.stringify({ ws: WS, target: "settings", ops: [] }) });
    expect(answer.body).toMatchObject({ code: "validation", message: "settings requires a non-empty ops array" });
  });

  it("the computer flag still refuses: it is a different store", async () => {
    expect((await cli(GATED[COMPUTER_GATE].cli, "--ws", WS, "--json")).status).toBe(CLI_EXIT_CODES.feature_off);
  });
});

describe("once a person turns the computer flag on in this computer's config.json", () => {
  beforeAll(() => {
    updateConfig(home, { labs: { [COMPUTER_GATE]: true } });
  });

  it("the tool, the command and the route answer, from any workspace", async () => {
    const mcpResult = await tool(GATED[COMPUTER_GATE].mcp, { ws: WS });
    expect(mcpResult.isError).toBeFalsy();
    const cliResult = await cli(GATED[COMPUTER_GATE].cli, "--ws", WS, "--json");
    expect(cliResult.status, cliResult.stderr).toBe(0);
    expect(Array.isArray(JSON.parse(cliResult.stdout))).toBe(true);
    expect((await http(GATED[COMPUTER_GATE].http)).status).toBe(200);
  });

  it("an unreadable config.json reads it as off again, the same on every surface", async () => {
    const path = configPath(home);
    const kept = readFileSync(path, "utf8");
    writeFileSync(path, "{ not json");
    try {
      const mcpError = mcpEnvelope(await tool(GATED[COMPUTER_GATE].mcp, { ws: WS }));
      const cliResult = await cli(GATED[COMPUTER_GATE].cli, "--ws", WS, "--json");
      const httpResult = await http(GATED[COMPUTER_GATE].http);
      expect(cliResult.status).toBe(CLI_EXIT_CODES.feature_off);
      expect(tripleOf(mcpError)).toEqual(tripleOf(cliEnvelope(cliResult)));
      expect(tripleOf(httpEnvelope(httpResult.body))).toEqual(tripleOf(mcpError));
      expect(String(mcpError.message)).toMatch(/reads as off: .+ on this computer\./);
    } finally {
      writeFileSync(path, kept);
    }
  });
});

describe("once the workspace flag is off again", () => {
  beforeAll(() => {
    resolveWorkspace({ ws: WS }).store.setSetting(`labs.${WORKSPACE_GATE}`, false, "A Person", { via: "cli" });
  });

  it("a gated POST is refused before its route reads anything", async () => {
    const answer = await http(GATED[WORKSPACE_GATE].http, { method: "POST", body: JSON.stringify({ ws: WS, target: "settings", ops: [] }) });
    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({ code: "feature_off", detail: { flag: WORKSPACE_GATE, ws: WS } });
  });

  it("the CLI's help still answers, a command with its own help page included: help never acts", async () => {
    const help = await cli(GATED[WORKSPACE_GATE].cli, "--help");
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("statuses ls");
    const own = await cli(OWN_HELP_GATED, "--help");
    expect(own.status, own.stderr).toBe(0);
    expect(own.stdout).toContain("queue");
    expect((await cli(OWN_HELP_GATED, "ls", "--ws", WS, "--json")).status).toBe(CLI_EXIT_CODES.feature_off);
  });

  it("the CLI refuses the command however it is spelled: options first, a default subcommand, global flags before it", async () => {
    const spellings = [
      [GATED[WORKSPACE_GATE].cli, "--json", "ls", "--ws", WS],
      [GATED[WORKSPACE_GATE].cli, "--ws", WS, "--json"],
      [GATED[WORKSPACE_GATE].cli, `--ws=${WS}`, "--json", "ls"],
      ["--ws", WS, "--json", GATED[WORKSPACE_GATE].cli, "ls"],
    ];
    for (const args of spellings) {
      const result = await cli(...args);
      expect(result.status, args.join(" ")).toBe(CLI_EXIT_CODES.feature_off);
      expect(cliEnvelope(result)).toMatchObject({ code: "feature_off", detail: { flag: WORKSPACE_GATE, ws: WS } });
    }
  });
});

describe("every gate names a real tool, command and route", () => {
  it("each MCP gate is a listed tool, each CLI gate a command the dispatcher runs, each HTTP gate a route the server serves", async () => {
    const gates = featureGates();
    const tools = new Set((await mcp.listTools()).tools.map((t) => t.name));
    for (const name of Object.keys(gates.mcp)) expect(tools.has(name), `mcp ${name}`).toBe(true);

    const cliSource = readFileSync(join(REPO_ROOT, "src/cli.ts"), "utf8");
    const dispatch = cliSource.slice(cliSource.indexOf("  switch (command) {"));
    const commands = new Set([...dispatch.matchAll(/^ {4}case "([a-z-]+)":/gm)].map((m) => m[1]!));
    for (const name of Object.keys(gates.cli)) expect(commands.has(name), `cli ${name}`).toBe(true);
    // An alias the gate does not read as its command would leave a spelling ungated.
    expect(commands.has("start") && commands.has("checkout") && commands.has("ui") && commands.has("open")).toBe(true);

    const serverSource = ["server.ts", "pages-routes.ts"].map(file => readFileSync(join(REPO_ROOT, "src/ui", file), "utf8")).join("\n");
    const routes = new Set([...serverSource.matchAll(/(?:url\.pathname === |case )"(\/api\/[a-z/-]+)"|"(\/api\/[a-z/-]+)": "/g)].map((m) => (m[1] ?? m[2])!));
    for (const name of Object.keys(gates.http)) expect(routes.has(name), `http ${name}`).toBe(true);
  });
});

describe("on a hub, the route gate asks every workspace a request can act on", () => {
  const OTHER = "contract-b";
  let hub: UiHandle;
  let hubOrigin: string;

  beforeAll(async () => {
    const init = await cli("init", "--global", OTHER);
    expect(init.status, init.stderr).toBe(0);
    resolveWorkspace({ ws: WS }).store.setSetting(`labs.${WORKSPACE_GATE}`, true, "A Person", { via: "cli" });
    resolveWorkspace({ ws: OTHER }).store.setSetting(`labs.${WORKSPACE_GATE}`, false, "A Person", { via: "cli" });
    hub = startUiServer({ port: 0, hub: true });
    await once(hub.server, "listening");
    hubOrigin = `http://127.0.0.1:${(hub.server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(() => {
    hub?.close();
  });

  async function hubHttp(path: string, init?: RequestInit) {
    const response = await fetch(`${hubOrigin}${path}`, { ...init, headers: { "x-staple-token": hub.token, "content-type": "application/json" } });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }

  it("answers for the workspace where it is on, and refuses where it is off", async () => {
    expect((await hubHttp(`${GATED[WORKSPACE_GATE].http}?ws=${WS}`)).status).toBe(200);
    expect((await hubHttp(`${GATED[WORKSPACE_GATE].http}?ws=${OTHER}`)).body).toMatchObject({ code: "feature_off", detail: { ws: OTHER } });
  });

  it("refuses a write whose body names a workspace where it is off, whatever the query names", async () => {
    const answer = await hubHttp(`${GATED[WORKSPACE_GATE].http}?ws=${WS}`, {
      method: "POST",
      body: JSON.stringify({ ws: OTHER, target: "settings", ops: [{ op: "set", key: "queue.policy", value: "strict" }] }),
    });
    expect(answer.body).toMatchObject({ code: "feature_off", detail: { ws: OTHER } });
    expect(resolveWorkspace({ ws: OTHER }).store.settingValue("queue.policy").value).toBe("advisory");
  });

  it("refuses a request that names no workspace while any workspace has it off", async () => {
    expect((await hubHttp(`${GATED[WORKSPACE_GATE].http}?all=1`)).body).toMatchObject({ code: "feature_off", detail: { ws: OTHER } });
  });
});
