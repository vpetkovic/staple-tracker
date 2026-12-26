/**
 * Undoing a scaffold on every surface: `staple idea unscaffold`, MCP's `unscaffold_idea` with the
 * undo card's app-only button, and the web UI's routes. Each refuses with the same `feature_off`
 * while the experiment is off, previews the same thing without a person, and only ever writes as one.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import type { WorkspaceStore } from "../src/core/store.js";
import type { UnscaffoldPreview } from "../src/core/unscaffold.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { CONTRACT_AGENT, cliEnvelope, mcpEnvelope, runCliAsync, startMcpClient, toolPayload, type CliResult, type McpHarness } from "./fixtures/contract-support.js";
import { CLI_EXIT_CODES, ERROR_CONTRACT, httpStatusFor, tripleOf } from "./fixtures/error-contract.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const WS = "undows";
const PERSON = "Ada Person";
const REASON = "wrong breakdown";

let home: string;
let emptyDir: string;
let mcp: McpHarness;
let ui: UiHandle;
let origin: string;
let store: WorkspaceStore;

async function cli(...args: string[]): Promise<CliResult> {
  return await runCliAsync([...args, "--ws", WS], { STAPLE_HOME: home, STAPLE_AGENT: CONTRACT_AGENT });
}

async function http(path: string, body?: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${origin}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "x-staple-token": ui.token, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify({ ws: WS, ...body }) } : {}),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const turn = (on: boolean) => store.setSetting("labs.retraction", on, PERSON, { via: "cli" });

/** A scaffolded idea: its epic's number, its idea number and its tasks. */
function scaffolded() {
  const plan = store.plan();
  const person = { person: { via: "cli" } };
  const { id, number } = plan.capture({ title: "Checkout", maturity: "shaped", plan: READY_PLAN }, PERSON, person);
  plan.scaffold(id, plan.scaffoldPreview(id).fingerprint, "agent", person);
  return { id, number: number!, epic: store.getIssue(id).identifier, tasks: store.listIssues({ parent: id }) };
}

const previousHome = process.env.STAPLE_HOME;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-undo-surfaces-home-"));
  emptyDir = mkdtempSync(join(tmpdir(), "staple-undo-surfaces-cwd-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  expect((await runCliAsync(["init", "--global", WS], { STAPLE_HOME: home })).status).toBe(0);
  updateConfig(home, { humanName: PERSON });
  store = resolveWorkspace({ ws: WS }).store;
  mcp = await startMcpClient({ home, cwd: emptyDir, agent: CONTRACT_AGENT });
  ui = startUiServer({ port: 0, hub: false, ws: WS });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await mcp?.close();
  ui?.close();
  if (previousHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
  rmSync(emptyDir, { recursive: true, force: true });
});

beforeEach(() => turn(true));

describe("while the experiment is off", () => {
  it("every surface refuses with the same feature_off, preview included, and nothing is undone", async () => {
    const { id, epic } = scaffolded();
    turn(false);
    const expected = ERROR_CONTRACT.featureOff("retraction", "workspace", "experimental", `staple labs on retraction --ws ${WS} --person`, WS);
    for (const args of [["idea", "unscaffold", epic], ["idea", "unscaffold", epic, "--reason", REASON, "--person"]]) {
      const result = await cli(...args, "--json");
      expect(result.status, args.join(" ")).toBe(CLI_EXIT_CODES.feature_off);
      expect(result.status).toBe(22);
      expect(tripleOf(cliEnvelope(result)), args.join(" ")).toEqual(expected);
    }
    for (const [name, args] of [["unscaffold_idea", { reason: REASON }], ["unscaffold_from_view", { reason: REASON, expect: "x" }]] as const) {
      expect(tripleOf(mcpEnvelope(await mcp.call(name, { ws: WS, ref: epic, ...args }))), name).toEqual(expected);
    }
    for (const path of ["/api/unscaffold", "/api/unscaffold/preview"]) {
      const { status, body } = await http(path, { ref: epic, reason: REASON });
      expect(status, path).toBe(httpStatusFor("feature_off"));
      expect({ code: body.code, detail: body.detail }, path).toEqual({ code: expected.code, detail: expected.detail });
    }
    expect(store.getIssue(id).kind).toBe("epic");
    // The rest of `staple idea` is not part of the experiment.
    expect((await cli("idea", "show", epic)).status).toBe(0);
  }, 60_000);
});

describe("staple idea unscaffold", () => {
  it("previews without --person, exit 2, naming what goes and writing nothing", async () => {
    const { id, epic, number, tasks } = scaffolded();
    const text = await cli("idea", "unscaffold", epic);
    expect(text.status).toBe(2);
    expect(text.stdout).toContain(`Undoing the scaffold of ${epic} "Checkout" would void ${tasks.length === 1 ? "1 task" : `${tasks.length} tasks`}`);
    expect(text.stdout).toContain(`${epic} "Checkout" would be the idea ${number} again`);
    expect(text.stdout).toContain(`staple idea unscaffold ${epic} --reason`);
    const json = await cli("idea", "unscaffold", number, "--json");
    expect(json.status).toBe(2);
    expect(JSON.parse(json.stdout)).toEqual({ unscaffolded: false, ...JSON.parse(JSON.stringify(store.unscaffolds().preview(id))) });
    expect(store.getIssue(id).kind).toBe("epic");
  }, 60_000);

  it("undoes it as the person, never as the agent whose shell it is, and says how to scaffold again", async () => {
    const { id, epic, number, tasks } = scaffolded();
    const done = await cli("idea", "unscaffold", epic, "--reason", REASON, "--person", "--json");
    expect(done.status, done.stderr).toBe(0);
    expect(JSON.parse(done.stdout)).toMatchObject({ unscaffolded: true, reason: REASON, root: { identifier: epic, number, becomesIdea: true }, warnings: [] });
    expect(store.getIssue(id)).toMatchObject({ identifier: number, kind: "idea" });
    expect(store.getIssue(tasks[0]!.id).voided).toMatchObject({ by: PERSON, reason: REASON, root: id });
    const shown = await cli("show", tasks[0]!.identifier);
    expect(shown.stdout).toContain(`VOIDED by ${PERSON}`);
    expect(shown.stdout).toContain(`Its scaffold was undone; scaffolding ${number} again makes the task afresh`);
    expect(shown.stdout).not.toContain("staple void restore");
    expect((await cli("show", number)).stdout).toContain(`${number} · was ${epic} · Checkout`);

    // Scaffolded again by the CLI: the epic's number, once more its own.
    const preview = await cli("idea", "scaffold", number, "--json");
    const again = await cli("idea", "scaffold", number, "--confirm", (JSON.parse(preview.stdout) as { fingerprint: string }).fingerprint);
    expect(again.status, again.stderr).toBe(0);
    expect((await cli("show", epic)).stdout).toContain(`${epic} · ${number} · Checkout`);
    const words = await cli("idea", "unscaffold", epic, "--reason", REASON, "--person");
    expect(words.stdout).toContain(`undid the scaffold of ${epic} "Checkout"`);
    expect(words.stdout).toContain(`staple idea scaffold ${number}`);
  }, 60_000);

  it("names every reason it is refused, and needs a name, a reason and its own flags", async () => {
    const { id, epic, tasks } = scaffolded();
    store.checkoutIssue(tasks[0]!.id, "bot");
    const preview = await cli("idea", "unscaffold", epic);
    expect(preview.status).toBe(2);
    expect(preview.stdout).toMatch(/cannot be undone:[\s\S]*is checked out by bot[\s\S]*Nothing was written/);
    const refused = await cli("idea", "unscaffold", epic, "--reason", REASON, "--person", "--json");
    expect(refused.status).toBe(2);
    expect(cliEnvelope(refused).message).toContain("is checked out by bot");
    expect((await cli("idea", "unscaffold", epic, "--person")).stderr).toMatch(/needs a reason/);
    expect((await cli("idea", "show", epic, "--reason", "x")).stderr).toMatch(/--reason and --expect go with staple idea unscaffold/);
    updateConfig(home, { humanName: "" });
    try {
      expect((await cli("idea", "unscaffold", epic, "--reason", REASON, "--person")).stderr).toContain("staple config set humanName");
    } finally {
      updateConfig(home, { humanName: PERSON });
    }
    expect(store.getIssue(id).kind).toBe("epic");
  }, 60_000);
});

describe("MCP", () => {
  it("unscaffold_idea writes nothing, draws its own card and tells a host without views what the person does", async () => {
    const { id, epic, number } = scaffolded();
    const result = await mcp.call("unscaffold_idea", { ws: WS, ref: number, reason: REASON });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ reason: REASON, person: PERSON, preview: { root: { identifier: epic, number }, blockers: [] } });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    expect(text).toContain(`staple idea unscaffold ${epic} --reason`);
    expect(text).toContain("web UI");
    expect(store.getIssue(id).kind).toBe("epic");
    const { tools } = await mcp.client.listTools();
    const tool = (name: string) => tools.find((entry) => entry.name === name)!;
    expect((tool("unscaffold_idea")._meta as { ui: Record<string, unknown> }).ui).toMatchObject({ resourceUri: "ui://staple/unscaffold" });
    expect(tool("unscaffold_idea").annotations?.readOnlyHint).toBe(true);
    expect((tool("unscaffold_from_view")._meta as { ui: Record<string, unknown> }).ui.visibility).toEqual(["app"]);
    expect(tool("unscaffold_from_view").inputSchema.properties!.expect).toMatchObject({ minLength: 1 });
  }, 60_000);

  it("the card's button writes as the person, only for the preview they confirmed", async () => {
    const { id, epic, number, tasks } = scaffolded();
    const { preview } = (await mcp.call("unscaffold_idea", { ws: WS, ref: epic, reason: REASON })).structuredContent as unknown as { preview: UnscaffoldPreview };
    store.updateIssue(tasks[0]!.id, { status: "todo" }, "agent");
    const stale = await mcp.call("unscaffold_from_view", { ws: WS, ref: epic, reason: REASON, expect: preview.fingerprint });
    expect(mcpEnvelope(stale)).toMatchObject({ code: "revision_conflict" });
    const { fingerprint } = store.unscaffolds().preview(id);
    updateConfig(home, { humanName: "" });
    try {
      expect(mcpEnvelope(await mcp.call("unscaffold_from_view", { ws: WS, ref: epic, reason: REASON, expect: fingerprint })).message).toContain("staple config set humanName");
    } finally {
      updateConfig(home, { humanName: PERSON });
    }
    expect(store.getIssue(id).kind).toBe("epic");
    const undone = toolPayload(await mcp.call("unscaffold_from_view", { ws: WS, ref: epic, reason: "changed by the person", expect: fingerprint })) as Record<string, unknown>;
    expect(undone).toMatchObject({ by: PERSON, reason: "changed by the person", root: { number }, notes: [] });
    expect(store.getIssue(tasks[0]!.id).voided).toMatchObject({ by: PERSON });
    // A voided task's card offers no Restore: scaffolding again is the way back.
    const card = await mcp.call("show_ticket", { ws: WS, ref: tasks[0]!.identifier });
    expect((card.structuredContent as { ticket: { voided: unknown } }).ticket.voided).toMatchObject({ root: number, scaffoldUndone: number, restorable: false });
    expect((card.content as Array<{ text: string }>)[0]!.text).toContain(`scaffolding ${number} again makes the task afresh`);
  }, 60_000);
});

describe("the web UI's routes", () => {
  it("preview and undo, recorded as the page's person", async () => {
    const { id, epic, number, tasks } = scaffolded();
    const preview = await http("/api/unscaffold/preview", { ref: epic });
    expect(preview.status).toBe(200);
    expect(preview.body).toEqual(JSON.parse(JSON.stringify(store.unscaffolds().preview(id))));
    for (const expected of [undefined, ""]) {
      expect((await http("/api/unscaffold", { ref: epic, reason: REASON, expect: expected })).body).toMatchObject({ code: "validation", message: expect.stringContaining("Preview it first") });
    }
    expect((await http("/api/unscaffold", { ref: epic, reason: " ", expect: preview.body.fingerprint })).body).toMatchObject({ code: "validation" });
    expect((await http("/api/unscaffold", { ref: epic, reason: REASON, expect: "0123456789abcdef" })).body).toMatchObject({ code: "revision_conflict" });
    expect(((await http(`/api/issue?ws=${WS}&ref=${epic}`)).body.planRecord as { idea: { scaffolded: boolean } }).idea.scaffolded).toBe(true);
    const undone = await http("/api/unscaffold", { ref: epic, reason: REASON, expect: preview.body.fingerprint });
    expect(undone.status, JSON.stringify(undone.body)).toBe(200);
    expect(store.getIssue(id)).toMatchObject({ kind: "idea", identifier: number });
    const task = (await http(`/api/issue?ws=${WS}&ref=${tasks[0]!.identifier}`)).body;
    expect(task).toMatchObject({ voidedWith: { id, identifier: number, title: "Checkout" }, scaffoldUndone: number });
    // Whatever is voided now: the idea too, which a restore brings back without its undone tasks.
    store.voids().void(id, { reason: "not ours" }, PERSON, { person: { via: "ui" } });
    expect((await http(`/api/issue?ws=${WS}&ref=${tasks[0]!.identifier}`)).body.scaffoldUndone).toBe(number);
    expect((await http("/api/void/restore", { ref: number })).body.records).toMatchObject([{ id }]);
    expect((await http(`/api/issue?ws=${WS}&ref=${epic}`)).body.scaffoldUndone).toBeUndefined();
    expect((await http("/api/unscaffold", {})).body).toMatchObject({ code: "validation" });
    expect((await http(`/api/unscaffold?ws=${WS}`)).status).toBe(405);
  }, 60_000);
});
