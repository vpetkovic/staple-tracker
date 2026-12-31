/**
 * The unified workflow experiment: a computer experiment, off on a fresh computer, that only a
 * person turns on, and that changes nothing while it is off. Every surface the consolidated
 * workflow adds reads it through `unifiedWorkflowOn` (server) or the bootstrap's `labs` map
 * (page); while it is off each answers what it answered before the experiment existed, however
 * it came to be off.
 */
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { configPath } from "../src/config/file.js";
import { computerFlagReader } from "../src/config/labs.js";
import { featureGates } from "../src/core/labs-gates.js";
import { flagRecordReader, flagState, labFlag, overrideLabsEnvForTests, type FlagStoreReader } from "../src/core/labs-registry.js";
import { settingDefinition } from "../src/core/settings-registry.js";
import { UNIFIED_WORKFLOW, unifiedWorkflowOn } from "../src/core/unified-workflow.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { runCliAsync, startMcpClient, type McpHarness } from "./fixtures/contract-support.js";

const WS = "acme";
const PERSON = "Pat Example";

let home: string;
let emptyDir: string;
let ui: UiHandle;
let origin: string;
let mcp: McpHarness;

const cli = (...args: string[]) => runCliAsync(args, { STAPLE_HOME: home, STAPLE_AGENT: "agent-x" });

async function cliJson<T = any>(...args: string[]): Promise<T> {
  const result = await cli(...args, "--json");
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as T;
}

async function ok(...args: string[]): Promise<void> {
  const result = await cli(...args);
  expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(0);
}

async function get(path: string): Promise<any> {
  const response = await fetch(`${origin}${path}`, { headers: { "x-staple-token": ui.token, origin } });
  expect(response.status, path).toBe(200);
  return response.json();
}

const configLabs = (): Record<string, unknown> | undefined =>
  existsSync(configPath(home)) ? (JSON.parse(readFileSync(configPath(home), "utf8")) as { labs?: Record<string, unknown> }).labs : undefined;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-unified-workflow-"));
  emptyDir = mkdtempSync(join(tmpdir(), "staple-unified-workflow-cwd-"));
  process.env.STAPLE_HOME = home;
  await ok("init", "--global", WS);
  await ok("config", "set", "humanName", PERSON);
  // Invented work on every axis the consolidated workflow reads: a milestone with members, an
  // epic with a child and a blocked task.
  const epic = await cliJson("new", "Checkout redesign", "--kind", "epic", "--ws", WS);
  const child = await cliJson("new", "Card form", "--parent", epic.identifier, "--ws", WS);
  const other = await cliJson("new", "Receipt email", "--blocked-by", child.identifier, "--ws", WS);
  const { milestone } = await cliJson("milestone", "new", "Spring launch", "--target", "2027-03-01", "--ws", WS);
  await ok("milestone", "add", milestone.identifier, epic.identifier, "--ws", WS);
  await ok("milestone", "add", milestone.identifier, other.identifier, "--ws", WS);
  ui = startUiServer({ port: 0, hub: false, ws: WS });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
  mcp = await startMcpClient({ home, cwd: emptyDir, agent: "agent-x" });
}, 60_000);

afterAll(async () => {
  overrideLabsEnvForTests(null);
  await mcp?.close();
  ui?.close();
  for (const path of [home, emptyDir]) if (path) rmSync(path, { recursive: true, force: true });
});

describe("the registry entry", () => {
  it("is one computer experiment, off until a person turns it on, behind no command, tool or route of its own", () => {
    const flag = labFlag(UNIFIED_WORKFLOW)!;
    expect(flag).toMatchObject({ id: "unifiedWorkflow", scope: "computer", stage: "experimental", takesEffect: "immediately", requires: [], schemaImpact: "none" });
    expect(flag.default).toBeUndefined();
    expect([...flag.surfaces].sort()).toEqual(["http", "ui"]);
    // CLI and MCP answer as they always did: nothing is refused with feature_off because of it.
    expect(Object.values(featureGates()).flatMap((table) => Object.values(table))).not.toContain(UNIFIED_WORKFLOW);
    // A computer experiment lives in config.json, never as a synced workspace setting.
    expect(settingDefinition("labs.unifiedWorkflow")).toBeUndefined();
  });
});

describe("unifiedWorkflowOn", () => {
  const unreadable: FlagStoreReader = { read: () => ({ state: "unreadable", reason: "config.json: bad labs" }) };

  it("is off on a computer that stored nothing, and follows this computer's stored choice", () => {
    expect(unifiedWorkflowOn({ computer: computerFlagReader(emptyDir), env: new Map() })).toBe(false);
    expect(unifiedWorkflowOn({ computer: flagRecordReader({ unifiedWorkflow: true }), env: new Map() })).toBe(true);
    expect(unifiedWorkflowOn({ computer: flagRecordReader({ unifiedWorkflow: false }), env: new Map() })).toBe(false);
  });

  it("fails closed: no store, an unreadable one, or one forced off by the environment reads off", () => {
    expect(unifiedWorkflowOn({ env: new Map() })).toBe(false);
    expect(unifiedWorkflowOn({ computer: unreadable, env: new Map() })).toBe(false);
    expect(unifiedWorkflowOn({ computer: flagRecordReader({ unifiedWorkflow: true }), env: new Map([[UNIFIED_WORKFLOW, false]]) })).toBe(false);
    expect(unifiedWorkflowOn({ computer: flagRecordReader({}), env: new Map([[UNIFIED_WORKFLOW, true]]) })).toBe(true);
  });
});

describe("only a person turns it on", () => {
  it("refuses staple labs without --person and MCP's set_setting, and writes nothing", async () => {
    const refused = await cli("labs", "on", UNIFIED_WORKFLOW, "--json");
    expect(refused.status).not.toBe(0);
    expect(JSON.parse(refused.stderr || refused.stdout).code).toBe("validation");
    const tool = await mcp.call("set_setting", { ws: WS, key: "labs.unifiedWorkflow", value: true });
    expect(tool.isError).toBe(true);
    expect(configLabs()?.unifiedWorkflow).toBeUndefined();
    // The CLI runs in the checkout, which may resolve a real workspace through its main worktree.
    const report = await cliJson("labs", "--ws", WS);
    expect(report.computer.flags.find((flag: { id: string }) => flag.id === UNIFIED_WORKFLOW)).toMatchObject({ effective: false, stored: null, source: "default" });
  });

  it("turns on and off with --person, in this computer's config.json only, and the bootstrap follows at once", async () => {
    try {
      await cliJson("labs", "on", UNIFIED_WORKFLOW, "--person");
      expect(configLabs()).toEqual({ unifiedWorkflow: true });
      expect((await get("/api/bootstrap")).labs.computer).toEqual({ pages: false, unifiedWorkflow: true });
      expect(unifiedWorkflowOn()).toBe(true);
      await cliJson("labs", "off", UNIFIED_WORKFLOW, "--person");
      expect(configLabs()).toEqual({ unifiedWorkflow: false });
      expect((await get("/api/bootstrap")).labs.computer).toEqual({ pages: false, unifiedWorkflow: false });
      expect(unifiedWorkflowOn()).toBe(false);
    } finally {
      await cliJson("labs", "reset", UNIFIED_WORKFLOW, "--person");
    }
    expect(configLabs()?.unifiedWorkflow).toBeUndefined();
  });
});

describe("off changes nothing", () => {
  /** What the page and an agent read, without the labs map that names the experiment. */
  async function surfaces(): Promise<Record<string, unknown>> {
    const { labs: _labs, ...bootstrap } = await get("/api/bootstrap");
    const about = await mcp.call("show_about", { ws: WS });
    const { labs: _aboutLabs, ...aboutRest } = (about as unknown as { structuredContent: Record<string, unknown> }).structuredContent;
    return {
      bootstrap,
      milestones: await get(`/api/milestones?ws=${WS}`),
      milestonesAll: await get(`/api/milestones?ws=${WS}&all=1`),
      plan: await get(`/api/plan?ws=${WS}`),
      graph: await get("/api/graph"),
      issues: await get(`/api/issues?ws=${WS}`),
      cliMilestones: await cliJson("milestone", "ls", "--ws", WS),
      about: aboutRest,
    };
  }

  it("answers the same on every surface whether nothing is stored, off is stored, or the environment forces it off", async () => {
    const unset = await surfaces();
    expect((unset.milestones as unknown[]).length).toBe(1);
    try {
      await cliJson("labs", "off", UNIFIED_WORKFLOW, "--person");
      expect(flagState(UNIFIED_WORKFLOW, { computer: computerFlagReader(home) })).toMatchObject({ stored: false, effective: false });
      expect(await surfaces()).toEqual(unset);

      // Stored on, forced off for this process: still off, and still the same answers.
      await cliJson("labs", "on", UNIFIED_WORKFLOW, "--person");
      overrideLabsEnvForTests("unifiedWorkflow=off");
      expect(unifiedWorkflowOn()).toBe(false);
      expect((await get("/api/bootstrap")).labs.computer).toEqual({ pages: false, unifiedWorkflow: false });
      const forced = await surfaces();
      // The CLI and MCP children read their own environment; this process's server is the one forced.
      expect({ ...forced, cliMilestones: unset.cliMilestones, about: unset.about }).toEqual(unset);
    } finally {
      overrideLabsEnvForTests(null);
      await cliJson("labs", "reset", UNIFIED_WORKFLOW, "--person");
    }
  });
});
