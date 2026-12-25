/**
 * A ticket on a flow on the CLI, over MCP and over HTTP: each reads the same place, a person moves
 * tickets from each, and the write that brings another flow to a ticket says so.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { mcpEnvelope, runCliAsync, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import { buildAndReview } from "./flow-fixtures.js";

const WS = "orchard";
let home: string;
let ui: UiHandle;
let origin: string;
let mcp: McpHarness;
let flow: string;
let begun: string;
let ticket: string;

const cli = (...args: string[]) => runCliAsync([...args, "--ws", WS], { STAPLE_HOME: home, STAPLE_AGENT: "agent-x" });
async function cliJson(...args: string[]): Promise<any> {
  const result = await cli(...args, "--json");
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}
async function said(...args: string[]): Promise<string> {
  const result = await cli(...args);
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}
const tool = async (name: string, input: Record<string, unknown>) => toolPayload(await mcp.call(name, { ws: WS, ...input })) as any;
async function http(path: string, body?: object) {
  const response = await fetch(`${origin}${path}`, {
    method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-staple-token": ui.token, origin }, body: body && JSON.stringify({ ws: WS, ...body }),
  });
  return { status: response.status, body: (await response.json()) as any };
}
const revision = async () => (await cliJson("flow", "show", flow)).revision as string;
async function draft(next: Flow): Promise<string> {
  const path = join(home, "flow.json");
  writeFileSync(path, serializeFlow(next));
  return (await cliJson("flow", "draft", flow, "--put", path, "--base", await revision())).flow.revision;
}
const rebuilt: Flow = JSON.parse(JSON.stringify({ ...buildAndReview, name: "Make and review" }).replaceAll('"build"', '"make"').replaceAll('"Build"', '"Make"')) as Flow;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-ticket-flow-"));
  process.env.STAPLE_HOME = home;
  const env = { STAPLE_HOME: home, STAPLE_AGENT: "agent-x" };
  expect((await runCliAsync(["init", "--global", WS], env)).status).toBe(0);
  expect((await runCliAsync(["config", "set", "humanName", "Pat Example"], env)).status).toBe(0);
  begun = (await cliJson("new", "Begun before")).identifier;
  await cliJson("checkout", begun);
  ticket = (await cliJson("new", "Export the report")).identifier;
  flow = (await cliJson("flow", "duplicate", "staple-default")).flow.id;
  await cliJson("flow", "publish", flow, "--base", await draft(buildAndReview), "-m", "First", "--scope", "workspace", "--person");
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
  mcp = await startMcpClient({ home, cwd: home, agent: "agent-x" });
}, 90_000);

afterAll(async () => {
  await mcp?.close();
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

describe("a claimed ticket", () => {
  it("reads the same place from each, beside the ticket and with its history", async () => {
    await cliJson("checkout", ticket);
    const shown = (await cliJson("show", ticket)).flow;
    expect(shown).toMatchObject({ flowId: flow, name: "Build and review", number: 1, stage: "build", stageName: "Build", round: 1, cap: 3, stateVersion: 1, source: { kind: "workspace" } });
    expect((await tool("get_task", { ref: ticket })).flow).toEqual(shown);
    expect((await http(`/api/issue?ref=${ticket}&ws=${WS}`)).body.flow).toEqual(shown);
    const resolved = await tool("flow_read", { action: "resolve", ref: ticket });
    expect(resolved.history).toMatchObject([{ kind: "enter", stage: "build", actor: "agent-x" }]);
    expect(await cliJson("flow", "show", ticket)).toEqual(resolved);
    expect((await http(`/api/flow/resolve?ref=${ticket}&ws=${WS}`)).body).toEqual(resolved);
    expect(await said("show", ticket)).toMatch(/\nflow {3}Build and review v1 · at Build · round 1 of 3\n/);
    expect(await said("flow", "show", ticket)).toMatch(/follows Build and review v1 · workspace default\n {2}at Build · round 1 of 3\n[\s\S]*history:\n.* enter · build · round 1 · agent-x/);
  }, 90_000);

  it("says nothing of a flow while it is on none, although one applies", async () => {
    const plain = await cliJson("show", begun);
    expect(JSON.stringify(plain)).not.toMatch(/flow/i);
    expect(JSON.stringify(await tool("get_task", { ref: begun }))).not.toMatch(/"flow/);
    expect(await said("show", begun)).not.toMatch(/^flow/m);
  }, 90_000);
});

describe("a first start that is no claim", () => {
  it("puts the ticket on its flow from each, and so does the claim of one in an unusual status", async () => {
    const starts: Array<[string, (ref: string) => Promise<unknown>]> = [
      ["staple status", (ref) => cliJson("status", ref, "in_review", "--person")],
      ["update_task", (ref) => tool("update_task", { ref, status: "in_progress", assignee: "agent-x" })],
      ["checkout_task", (ref) => tool("checkout_task", { ref, expected_statuses: ["backlog"] })],
      ["POST /api/issue/status", (ref) => http("/api/issue/status", { ref, status: "in_review" })],
      ["POST /api/action", (ref) => http("/api/action", { type: "status", ref, status: "in_review" })],
    ];
    for (const [road, start] of starts) {
      const { identifier } = await cliJson("new", `Started by ${road}`);
      expect(await cliJson("show", identifier), road).not.toHaveProperty("flow");
      await start(identifier);
      expect((await cliJson("show", identifier)).flow, road).toMatchObject({ stage: "build", round: 1, stateVersion: 1 });
      await cliJson("status", identifier, "cancelled", "--person");
    }
  }, 90_000);
});

describe("moving tickets", () => {
  it("shows what a publish could take along, the same on each, and publishes and moves in one go", async () => {
    const base = await draft(rebuilt);
    const listed = await cliJson("flow", "moves", flow);
    expect(listed).toMatchObject({ flow, revision: base, tickets: [{ ref: begun, from: null, to: null }, { ref: ticket, to: null, stateVersion: 1 }] });
    expect(await tool("flow_read", { action: "moves", flow })).toEqual(listed);
    expect((await http(`/api/flow/moves?flow=${flow}&ws=${WS}`)).body).toEqual(listed);
    expect(await said("flow", "moves", flow)).toContain(`choose its stage: --move ${ticket}@1=<make|checks|security|approval>`);

    const refused = await cli("flow", "publish", flow, "--base", base, "-m", "Second", "--person", "--move", ticket);
    expect([refused.status, refused.stderr]).toEqual([2, expect.stringMatching(/is at Build, which Make and review v2 does not have/)]);
    const stale = await cli("flow", "publish", flow, "--base", base, "-m", "Second", "--person", "--move", `${ticket}@4=make`);
    expect([stale.status, stale.stderr]).toEqual([7, expect.stringContaining(`${ticket} moved since you read it`)]);
    expect(await revision()).toBe(base);
    const published = await said("flow", "publish", flow, "--base", base, "-m", "Second", "--person", "--move", `${ticket}@1=make`);
    expect(published).toContain(`${ticket} moved from Build in Build and review v1 to Make in Make and review v2 · agent-x holds it and is told`);
  }, 90_000);

  it("tells the holder on the next read", async () => {
    const { flowMoved } = await tool("get_task", { ref: ticket });
    expect(flowMoved).toMatchObject({ by: "Pat Example", from: { number: 1, stage: "build" }, to: { number: 2, stage: "make" } });
    expect((await cliJson("show", ticket)).flowMoved).toEqual(flowMoved);
    expect(await said("show", ticket)).toContain("Pat Example moved it from Build in Build and review v1 to Make in Make and review v2");
  }, 60_000);

  it("is a person's on each, and moves one ticket to the version in effect", async () => {
    const command = { action: "move", version: "current", moves: [{ ref: begun, stage: "make", stateVersion: 0 }] };
    const agent = mcpEnvelope(await mcp.call("flow_write", { ws: WS, ...command }));
    expect(agent).toMatchObject({ code: "validation", message: expect.stringMatching(/^Only a person can move a ticket to another version/) });
    expect((await http("/api/flow/write", { ...command, actor: "agent-x" })).body.message).toBe(agent.message);
    expect((await cli("flow", "move", begun, "--to-version", "current", "--stage", "make")).stderr).toContain(agent.message);
    expect(await said("flow", "move", begun, "--to-version", "current", "--stage", "make", "--person")).toBe(`${begun} moved to Make in Make and review v2 · agent-x holds it and is told\n`);

    await cliJson("flow", "publish", flow, "--base", await draft({ ...rebuilt, name: "Third" }), "-m", "Third", "--person");
    const moved = await http("/api/flow/write", { ...command, moves: [{ ref: begun, stateVersion: 1 }], person: true });
    expect(moved).toMatchObject({ status: 200, body: { moved: [{ ref: begun, to: { number: 3, stage: "make" }, stateVersion: 2 }] } });
    const unread = await http("/api/flow/write", { ...command, moves: [{ ref: begun }], person: true });
    expect(unread).toMatchObject({ status: 409, body: { code: "validation", message: expect.stringMatching(/stateVersion: say where you read the ticket/) } });
    expect((await mcp.call("flow_write", { ws: WS, ...command, moves: [{ ref: begun }] })).isError).toBe(true);
    expect((await cli("flow", "move", "=make", "--to-version", "3", "--person")).status).toBe(2);
    expect((await cli("flow", "move", "--person")).stderr).toMatch(/needs a ticket/);
  }, 90_000);
});

it("a write that brings another flow to a ticket says which, on each", async () => {
  const epic = (await cliJson("new", "Epic", "--kind", "epic")).identifier;
  const other = (await cliJson("flow", "duplicate", flow, "--name", "Hotfix")).flow;
  await cliJson("flow", "publish", other.id, "--base", other.revision, "-m", "First", "--scope", epic, "--person");
  const expected = { from: { flowId: flow }, to: { flowId: other.id, name: "Hotfix", number: 1 }, source: { kind: "parent", ref: epic } };
  expect((await cliJson("move", ticket, "--parent", epic)).flowChanged).toMatchObject(expected);
  expect((await cliJson("show", ticket)).flowChanged).toMatchObject(expected);
  await cliJson("move", ticket, "--none");
  expect(await said("move", ticket, "--parent", epic)).toMatch(/\n {2}keeps Make and review v2; Hotfix v1 applies now · parent /);
  await cliJson("move", ticket, "--none");
  expect((await tool("update_task", { ref: ticket, parent: epic })).flowChanged).toMatchObject(expected);
  await cliJson("move", ticket, "--none");
  expect((await http("/api/issue/update", { ref: ticket, parent: epic })).body.flowChanged).toMatchObject(expected);
  // A ticket under the one that moved is named too, and `--flow` says whose version is meant.
  await cliJson("move", ticket, "--none");
  const middle = (await cliJson("new", "Middle", "--kind", "epic")).identifier;
  await cliJson("move", ticket, "--parent", middle);
  expect(await said("move", middle, "--parent", epic)).toContain(`\n  ${ticket} keeps Make and review v2; Hotfix v1 applies now`);
  await cliJson("move", middle, "--none");
  expect(await tool("update_task", { ref: middle, parent: epic })).toMatchObject({ flowChangedBelow: [{ ref: ticket }], flowChangedBelowTotal: 1 });
  expect(await said("flow", "move", ticket, "--to-version", "current", "--flow", flow, "--person")).toContain("to Make in Third v3");
  expect(await said("flow", "move", ticket, "--to-version", "current", "--person")).toContain("to Make in Hotfix v1");
  await cliJson("flow", "scope", other.id, "none", "--person");
  await cliJson("flow", "move", ticket, "--to-version", "current", "--person");
  await cliJson("flow", "scope", other.id, epic, "--person");
  expect(await said("flow", "scope", other.id, "none", "--person")).not.toContain(" keeps ");
  expect(await said("flow", "scope", other.id, epic, "--person")).toMatch(new RegExp(`\n${ticket} keeps Third v3; Hotfix v1 applies now`));
}, 90_000);

it("reads a ticket pinned to a version this build cannot", async () => {
  const { store } = resolveWorkspace({ ws: WS });
  const pinned = store.context(store.getIssue(ticket).id).flow!.versionId;
  for (const stored of ['{"schema":99,"name":"Later","stages":[{"id":"make"}]}', '{"schema":99,"stages":7}', '{"schema":1}', "not a flow"]) {
    store.db.prepare("UPDATE flow_versions SET stored = ? WHERE version_id = ?").run(stored, pinned);
    const shown = await cli("flow", "show", ticket);
    expect([shown.status, shown.stdout], stored).toEqual([0, expect.stringMatching(/ v3[\s\S]*at (?:make|Unknown block) · round 1\n[\s\S]*history:/)]);
    expect((await cli("show", ticket)).status, stored).toBe(0);
  }
  store.db.close();
}, 60_000);
