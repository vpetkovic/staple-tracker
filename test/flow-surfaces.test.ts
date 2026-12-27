/**
 * Flows on the CLI, over MCP and over HTTP, driven as each is used: one service behind them
 * (`core/flow-actions.ts`), one answer from each read, and an agent refused the same things
 * everywhere.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFlow } from "../src/core/flow-store.js";
import type { Stage } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { cliEnvelope, mcpEnvelope, runCliAsync, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import { buildAndReview } from "./flow-fixtures.js";

const WS = "orchard";
let home: string;
let ui: UiHandle;
let origin: string;
let mcp: McpHarness;
let flow: string;
let ticket: string;

const named = (name: string) => serializeFlow({ ...buildAndReview, name });
const cli = (...args: string[]) => runCliAsync([...args, "--ws", WS], { STAPLE_HOME: home, STAPLE_AGENT: "agent-x" });

async function cliJson(...args: string[]): Promise<any> {
  const result = await cli(...args, "--json");
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}
const tool = (name: "flow_read" | "flow_write", command: Record<string, unknown>) => mcp.call(name, { ws: WS, ...command });
const mcpRead = async (action: string, command = {}) => toolPayload(await tool("flow_read", { action, ...command })) as any;

async function http(path: string, body?: object, headers: Record<string, string> = { origin }) {
  const response = await fetch(`${origin}${path}`, {
    method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-staple-token": ui.token, ...headers }, body: body && JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}
const post = (body: object) => http("/api/flow/write", { ws: WS, ...body });

/** A file with a flow in it, as `--put` takes one. */
function file(name: string): string {
  const path = join(home, `${name}.json`);
  writeFileSync(path, named(name));
  return path;
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-flow-surfaces-"));
  process.env.STAPLE_HOME = home;
  const env = { STAPLE_HOME: home, STAPLE_AGENT: "agent-x" };
  expect((await runCliAsync(["init", "--global", WS], env)).status).toBe(0);
  expect((await runCliAsync(["config", "set", "humanName", "Pat Example"], env)).status).toBe(0);
  ticket = (await cliJson("new", "Export the report")).identifier;
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
  mcp = await startMcpClient({ home, cwd: home, agent: "agent-x" });
}, 60_000);

afterAll(async () => {
  await mcp?.close();
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

describe("a flow from the first copy to what a ticket follows", () => {
  it("is copied, edited and published on the CLI, each step on the revision the last one answered", async () => {
    const { flow: copy } = await cliJson("flow", "duplicate", "staple-default", "--name", "Build and review");
    flow = copy.id;
    expect(copy).toMatchObject({ published: null, appliesTo: [], draft: { author: "agent-x" } });
    const { flow: saved, problems } = await cliJson("flow", "draft", flow, "--put", file("Build and review"), "--base", copy.revision);
    expect(problems).toEqual([]);
    const { version } = await cliJson("flow", "publish", flow, "--base", saved.revision, "-m", "First version", "--scope", "workspace", "--person");
    expect(version.number).toBe(1);
    const shown = await cli("flow", "show", ticket);
    expect(shown.stdout).toMatch(new RegExp(`^${ticket} follows Build and review v1 · workspace default\n  Claimed \\(start\\)`));
  }, 60_000);

  it("reads the same from each", async () => {
    const pairs: Array<[string, any, string[], string]> = [
      ["list", {}, ["list"], "/api/flows?"],
      ["show", { flow }, ["show", flow], `/api/flow?flow=${flow}&`],
      ["resolve", { ref: ticket }, ["show", ticket], `/api/flow/resolve?ref=${ticket}&`],
      ["versions", { flow }, ["versions", flow], `/api/flow/versions?flow=${flow}&`],
      ["compare", { flow, from: "1", to: "current" }, ["diff", flow, "1", "current"], `/api/flow/compare?flow=${flow}&from=1&to=current&`],
    ];
    for (const [action, command, args, path] of pairs) {
      const fromMcp = await mcpRead(action, command);
      expect(await cliJson("flow", ...args), action).toEqual(fromMcp);
      expect((await http(`${path}ws=${WS}`)).body, action).toEqual(fromMcp);
    }
    const version = await mcpRead("version", { flow, version: "1" });
    expect((await http(`/api/flow/version?flow=${flow}&version=1&ws=${WS}`)).body).toEqual(version);
    expect((await cli("flow", "show", flow, "--stored")).stdout.trimEnd()).toBe(version.stored);
  }, 60_000);

  it("leaves what a ticket's own reads say alone", async () => {
    const shown = await cliJson("show", ticket);
    expect(JSON.stringify(shown)).not.toMatch(/flow/i);
    expect(JSON.stringify((await http(`/api/issue?ref=${ticket}&ws=${WS}`)).body)).not.toContain(flow);
  }, 60_000);
});

describe("a stage a version removed", () => {
  it("does not come back under its old id, on the CLI, over MCP or over HTTP, unless a person restores it", async () => {
    const { flow: { id, revision: first } } = await cliJson("flow", "duplicate", "staple-default", "--name", "Lint too");
    const revision = async () => (await mcpRead("show", { flow: id })).revision as string;
    const [start, build, ...rest] = buildAndReview.stages as [Stage, Stage, ...Stage[]];
    /** Build, then a stage of this id and name, then what followed Build. */
    const having = (stageId: string, name: string) => serializeFlow({ ...buildAndReview, name: "Lint too", stages: [start, { ...build, outcomes: build.outcomes.map((each) => ({ ...each, to: stageId })) }, { ...build, id: stageId, name }, ...rest] });
    const put = (stored: string) => {
      const path = join(home, "put.json");
      writeFileSync(path, stored);
      return path;
    };
    const draft = async (stored: string, ...args: string[]) => cli("flow", "draft", id, "--put", put(stored), "--base", await revision(), "--json", ...args);
    const publish = async (note: string) => cliJson("flow", "publish", id, "--base", await revision(), "-m", note, "--person");

    // v1 is without it, v2 adds it, v3 drops it.
    await cliJson("flow", "draft", id, "--put", put(named("Lint too")), "--base", first);
    await publish("One");
    expect((await draft(having("lint", "Lint"))).status).toBe(0);
    await publish("Two");
    expect((await draft(serializeFlow({ ...buildAndReview, name: "Lint too", fields: { ...buildAndReview.fields, roundCap: 6 } }))).status).toBe(0);
    await publish("Three");

    // v4 would have it again, as something else.
    const again = having("lint", "Load test");
    const before = await revision();
    const refused = { code: "validation", message: expect.stringMatching(/"Load test" has the id "lint", which a stage of v2 had.*Give it a new id/), detail: { stage: "lint" } };
    for (const args of [[], ["--person"]]) {
      const onCli = await draft(again, ...args);
      expect([onCli.status === 0, cliEnvelope(onCli)]).toMatchObject([false, refused]);
    }
    for (const action of ["draft", "propose"]) {
      expect(mcpEnvelope(await tool("flow_write", { action, flow: id, stored: again, note: "Load", baseRevision: before })), action).toMatchObject(refused);
    }
    expect(await post({ action: "draft", flow: id, stored: again, baseRevision: before, person: true })).toMatchObject({ status: 409, body: refused });
    expect(await revision()).toBe(before);

    // Under an id of its own it is saved and published, and the stages that stayed keep theirs.
    expect((await draft(having("load-test", "Load test"))).status).toBe(0);
    expect((await publish("Four")).version.number).toBe(4);

    // Restored it is the stage it was: it is changed, saved and published under its id.
    await cliJson("flow", "restore", id, "2", "--base", await revision(), "--person");
    expect((await draft(having("lint", "Lint everything"), "--person")).status).toBe(0);
    expect((await publish("Five")).version.number).toBe(5);
  }, 60_000);
});

describe("an agent and a person", () => {
  it("keeps a person's draft from an agent that acts under the person's name", async () => {
    const revision = async () => (await mcpRead("show", { flow })).revision as string;
    const drafted = await cliJson("flow", "draft", flow, "--put", file("Pats work"), "--base", await revision(), "--person");
    expect(drafted.flow.draft).toMatchObject({ author: "Pat Example", person: true });
    const asUser = (...args: string[]) => runCliAsync(["flow", ...args, "--ws", WS, "--json"], { STAPLE_HOME: home, USER: "Pat Example", STAPLE_AGENT: "" });
    for (const [action, args, more] of [["draft", ["--put", file("Theirs")], { stored: named("Theirs") }], ["discard", [], {}]] as const) {
      const onCli = await asUser(action, flow, ...args, "--base", await revision());
      expect([onCli.status, cliEnvelope(onCli).code], action).toEqual([4, "conflict"]);
      const overMcp = mcpEnvelope(await tool("flow_write", { action, flow, ...more, baseRevision: await revision(), actor: "Pat Example" }));
      expect(overMcp, action).toMatchObject({ code: "conflict", detail: { author: "Pat Example" } });
    }
    expect((await mcpRead("show", { flow })).draft.name).toBe("Pats work");
    await cliJson("flow", "discard", flow, "--base", await revision(), "--person");
  }, 60_000);

  it("proposes over MCP, and the person sees it, compares it and publishes it", async () => {
    const proposed = toolPayload(await tool("flow_write", { action: "propose", flow, stored: named("Build, check, review"), note: "Adds a check" })) as any;
    expect(proposed.proposal).toMatchObject({ proposedBy: "agent-x", stale: false, problems: [] });
    const { id } = proposed.proposal;
    const listed = await cli("flow", "list");
    expect(listed.stdout).toMatch(/Build and review · v1 · workspace · 1 proposed/);
    const diff = await cli("flow", "diff", flow, "current", id);
    expect(diff.stdout).toMatch(/-  "name": "Build and review",\n\+  "name": "Build, check, review",/);

    const { revision } = (await http(`/api/flow?flow=${flow}&ws=${WS}`)).body;
    const body = { action: "publish", flow, proposal: id, note: "Took the check", baseRevision: revision };
    const published = await post({ ...body, person: true });
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    expect(published.body).toMatchObject({ version: { number: 2 }, flow: { name: "Build, check, review", published: { author: "Pat Example", note: "Took the check" } } });
    // The page that read it before is told so.
    const late = await post({ action: "draft", flow, stored: named("Late"), baseRevision: revision, person: true });
    expect(late).toMatchObject({ status: 409, body: { code: "revision_conflict", detail: { revision: published.body.flow.revision } } });
    expect((await cli("flow", "draft", flow, "--put", file("Late"), "--base", revision)).status).toBe(7);
  }, 60_000);

  it("refuses an agent what is a person's, in the same words on each", async () => {
    const before = await mcpRead("show", { flow });
    for (const action of ["publish", "restore", "adopt", "dismiss", "scope", "remove"]) {
      const command = { action, flow, version: "1", proposal: "p", scope: "none", note: "Now", baseRevision: before.revision };
      const said = mcpEnvelope(await tool("flow_write", command));
      expect(said, action).toMatchObject({ code: "validation", message: expect.stringMatching(/^Only a person can .*An agent can propose/), detail: { action } });
      // The page says a person decided with `true`, and nothing that only looks like it.
      for (const person of [undefined, "true", 1]) {
        const refused = await post({ ...command, actor: "agent-x", person });
        expect(refused.status, action).toBe(409);
        expect(refused.body, action).toMatchObject({ code: said.code, message: said.message });
      }
      const second = { publish: [], restore: ["1"], adopt: ["p"], dismiss: ["p"], scope: ["none"], remove: [] }[action]!;
      const onCli = await cli("flow", action, flow, ...second, "--json");
      expect(onCli.status, action).toBe(2);
      expect(cliEnvelope(onCli).message, action).toBe(said.message);
    }
    for (const key of ["flows.default", "flows.agentProposals"]) {
      expect(mcpEnvelope(await mcp.call("set_setting", { ws: WS, key, value: key === "flows.default" ? "staple-default" : false })).message).toMatch(/^Only a person can change/);
    }
    expect(await mcpRead("show", { flow })).toEqual(before);
  }, 90_000);

  it("refuses everyone a change to Staple's default flow", async () => {
    const [agent, person] = [
      mcpEnvelope(await tool("flow_write", { action: "draft", flow: "staple-default", stored: named("Mine"), baseRevision: "fr_0" })),
      (await post({ action: "remove", flow: "staple-default", person: true })).body,
    ];
    const publish = cliEnvelope(await cli("flow", "publish", "staple-default", "--base", "fr_0", "-m", "Mine", "--person", "--json"));
    for (const refused of [agent, person, publish]) expect(refused).toMatchObject({ code: "validation", message: expect.stringMatching(/^Staple default is protected/) });
  }, 60_000);

  it("restores, adopts, dismisses, rescopes and removes, for a person", async () => {
    const revision = async () => (await mcpRead("show", { flow })).revision as string;
    const run = async (...args: string[]) => cliJson("flow", ...args, "--person");
    expect((await run("restore", flow, "v1", "--base", await revision())).flow.draft.name).toBe("Build and review");
    const propose = async (name: string) => (toolPayload(await tool("flow_write", { action: "propose", flow, stored: named(name), note: "Why" })) as any).proposal.id as string;
    const [one, two] = [await propose("One"), await propose("Two")];
    const asked = await cli("flow", "adopt", flow, one, "--base", await revision(), "--person");
    expect([asked.status, asked.stderr]).toEqual([4, expect.stringContaining("This replaces the draft Pat Example saved")]);
    expect((await run("adopt", flow, one, "--base", await revision(), "--replace")).flow.draft.name).toBe("One");
    await run("dismiss", flow, two, "-m", "Not yet");
    expect((await mcpRead("show", { flow })).proposals.slice(1)).toMatchObject([
      { decision: { state: "adopted", by: "Pat Example" } }, { decision: { state: "dismissed", by: "Pat Example", note: "Not yet" } },
    ]);
    expect((await run("scope", flow, ticket)).flow.appliesTo).toMatchObject([{ kind: "issue", ref: ticket }]);
    expect((await run("remove", flow)).flow.retired).toBe(true);
    expect((await cli("flow", "show", ticket)).stdout).toMatch(/follows Staple default v1 · built in/);
  }, 90_000);
});

describe("the edges of each surface", () => {
  it("takes a ticket's reference for the ticket, and refuses a write under a reserved name", async () => {
    // No surface lets a flow take such a name. Another device's can arrive with one.
    const { store } = resolveWorkspace({ ws: WS });
    createFlow(store, { draft: { stored: named(ticket), baseVersionId: null, author: "sam", person: true, savedAt: "2026-12-01T10:00:00.000Z" } }, "sam");
    store.db.close();
    expect((await mcpRead("show", { flow: ticket })).name).toBe(ticket);
    expect((await cliJson("flow", "show", ticket)).ref).toBe(ticket);
    for (const person of [true, false]) {
      const refused = await post({ action: "duplicate", flow: "staple-default", actor: "goal-run:bot", person });
      expect(refused, String(person)).toMatchObject({ status: 409, body: { code: "validation", message: expect.stringContaining("goal-run:") } });
    }
  }, 60_000);

  it("says what a wrong word is", async () => {
    for (const [args, status, message] of [
      [["flow", "nothing"], 2, /Unknown flow subcommand/], [["flow", "show"], 2, /needs a flow/], [["flow", "show", "Nobody"], 3, /No flow and no ticket "Nobody"/],
      [["flow", "versions", flow, "extra"], 2, /fewer words/],
    ] as const) {
      const result = await cli(...args);
      expect([result.status, result.stderr]).toEqual([status, expect.stringMatching(message)]);
    }
  }, 60_000);

  it("takes a write by POST from the page's own origin alone", async () => {
    expect((await http("/api/flow/write")).status).toBe(405);
    expect((await http("/api/flows", {})).status).toBe(405);
    const foreign = await fetch(`${origin}/api/flow/write`, { method: "POST", headers: { origin: "https://elsewhere.example", "content-type": "application/json", cookie: `staple_token=${ui.token}` }, body: "{}" });
    expect([401, 403]).toContain(foreign.status);
  }, 60_000);
});
