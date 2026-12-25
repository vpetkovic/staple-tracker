/**
 * Voiding and restoring on every surface: the CLI's `staple void`, MCP's `void_issue` with the
 * card's two app-only buttons, and the web UI's routes. Each refuses with the same `feature_off`
 * while the experiment is off, previews the same thing, and only ever writes as the person.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import type { WorkspaceStore } from "../src/core/store.js";
import type { VoidPreview } from "../src/core/void-store.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { CONTRACT_AGENT, cliEnvelope, mcpEnvelope, runCliAsync, startMcpClient, toolPayload, type CliResult, type McpHarness } from "./fixtures/contract-support.js";
import { CLI_EXIT_CODES, ERROR_CONTRACT, httpStatusFor, tripleOf } from "./fixtures/error-contract.js";

const WS = "voidws";
const PERSON = "Ada Person";
const REASON = "filed twice";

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
/** An epic with one ticket another waits on, all of it a mistake but the last. */
function mistake() {
  const epic = store.createIssue({ title: "Wrong epic", kind: "epic", allowDuplicate: true });
  const child = store.createIssue({ title: "Wrong task", parent: epic.id, status: "todo", allowDuplicate: true });
  const waits = store.createIssue({ title: "Waits", allowDuplicate: true });
  store.setBlockedBy(waits.id, [child.id], "agent");
  return { epic, child, waits };
}

const previousHome = process.env.STAPLE_HOME;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-void-surfaces-home-"));
  emptyDir = mkdtempSync(join(tmpdir(), "staple-void-surfaces-cwd-"));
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
  it("every surface refuses with the same feature_off, and nothing is voided", async () => {
    const { epic } = mistake();
    turn(false);
    const expected = ERROR_CONTRACT.featureOff("retraction", "workspace", "experimental", `staple labs on retraction --ws ${WS} --person`, WS);
    for (const args of [["void", epic.identifier], ["void", epic.identifier, "--reason", REASON, "--person"], ["void", "restore", epic.identifier, "--person"]]) {
      const result = await cli(...args, "--json");
      expect(result.status, args.join(" ")).toBe(CLI_EXIT_CODES.feature_off);
      expect(tripleOf(cliEnvelope(result)), args.join(" ")).toEqual(expected);
    }
    for (const [name, args] of [
      ["void_issue", { reason: REASON }],
      ["void_from_view", { reason: REASON, expect: "x" }],
      ["restore_from_view", {}],
    ] as const) {
      const result = await mcp.call(name, { ws: WS, ref: epic.identifier, ...args });
      expect(tripleOf(mcpEnvelope(result)), name).toEqual(expected);
    }
    for (const path of ["/api/void", "/api/void/preview", "/api/void/restore"]) {
      const { status, body } = await http(path, { ref: epic.identifier, reason: REASON });
      expect(status, path).toBe(httpStatusFor("feature_off"));
      expect({ code: body.code, detail: body.detail }, path).toEqual({ code: expected.code, detail: expected.detail });
    }
    expect(store.getIssue(epic.id).voided).toBeUndefined();
  }, 60_000);

  it("a record voided before stays voided, refuses writes and can still be read on every surface", async () => {
    const { epic, child } = mistake();
    store.voids().void(epic.id, { reason: REASON }, PERSON, { person: { via: "cli" } });
    turn(false);
    const comment = await cli("comment", child.identifier, "hello", "--json");
    expect(comment.status).toBe(CLI_EXIT_CODES.validation);
    expect(cliEnvelope(comment).message).toMatch(/was voided by Ada Person/);
    const shown = await cli("show", child.identifier);
    expect(shown.stdout).toMatch(new RegExp(`VOIDED by Ada Person on \\d{4}-\\d\\d-\\d\\d with ${epic.identifier}: ${REASON}`));
    expect(shown.stdout).toContain(`staple void restore ${epic.identifier} --person`);
    const task = toolPayload(await mcp.call("get_task", { ws: WS, ref: child.identifier })) as { issue: { voided: unknown } };
    expect(task.issue.voided).toMatchObject({ by: PERSON, reason: REASON, root: epic.id });
    const card = await mcp.call("show_ticket", { ws: WS, ref: child.identifier });
    expect((card.structuredContent as { ticket: { voided: unknown } }).ticket.voided).toMatchObject({ by: PERSON, reason: REASON, root: epic.identifier, restorable: false });
    expect((card.content as Array<{ text: string }>)[0]!.text).toMatch(/^.*\nVOIDED by Ada Person/);
    expect(((await http(`/api/issue?ws=${WS}&ref=${child.identifier}`)).body.issue as { voided: unknown }).voided).toMatchObject({ by: PERSON, reason: REASON });
  }, 60_000);
});

describe("staple void", () => {
  it("previews without --person, exit 2, naming what it would take and writing nothing", async () => {
    const { epic, child, waits } = mistake();
    const text = await cli("void", epic.identifier);
    expect(text.status).toBe(2);
    expect(text.stdout).toContain(`Voiding ${epic.identifier} "Wrong epic" would take 2 records`);
    expect(text.stdout).toContain(`${waits.identifier} no longer waits on ${child.identifier}`);
    expect(text.stdout).toContain("--person");
    const json = await cli("void", epic.identifier, "--json");
    expect(json.status).toBe(2);
    expect(JSON.parse(json.stdout)).toMatchObject({ voided: false, blockers: [], records: [{ identifier: epic.identifier }, { identifier: child.identifier, from: "todo", to: "cancelled" }] });
    expect(store.getIssue(epic.id).voided).toBeUndefined();
  }, 60_000);

  it("names every reason it is refused, in the preview and when a person asks anyway", async () => {
    const { epic, child } = mistake();
    store.checkoutIssue(child.id, "bot");
    const preview = await cli("void", epic.identifier);
    expect(preview.status).toBe(2);
    expect(preview.stdout).toContain("cannot be voided");
    expect(preview.stdout).toContain("is checked out by bot");
    const refused = await cli("void", epic.identifier, "--reason", REASON, "--person", "--json");
    expect(refused.status).toBe(2);
    expect(cliEnvelope(refused).message).toContain(`${child.identifier} "Wrong task" is checked out by bot`);
  }, 60_000);

  it("voids and restores as the person, never as the agent whose shell it is", async () => {
    const { epic, child, waits } = mistake();
    const done = await cli("void", epic.identifier, "--reason", REASON, "--person", "--json");
    expect(done.status, done.stderr).toBe(0);
    expect(JSON.parse(done.stdout)).toMatchObject({ voided: true, reason: REASON, warnings: [] });
    expect(store.getIssue(child.id).voided).toMatchObject({ by: PERSON, reason: REASON, root: epic.id });
    expect(store.blockersOf(waits.id)).toEqual([]);

    const asAgent = await cli("void", "restore", epic.identifier, "--json");
    expect(asAgent.status).toBe(2);
    expect(cliEnvelope(asAgent).message).toMatch(/person's call/);
    const back = await cli("void", "restore", epic.identifier, "--person");
    expect(back.status, back.stderr).toBe(0);
    expect(back.stdout).toContain(`restored ${epic.identifier} "Wrong epic" · 2 records`);
    expect(store.getIssue(child.id)).toMatchObject({ status: "todo" });
    expect(store.blockersOf(waits.id).map((row) => row.id)).toEqual([child.id]);
  }, 60_000);

  it("needs a configured name, a reason and one reference", async () => {
    const { epic } = mistake();
    updateConfig(home, { humanName: "" });
    try {
      const nobody = await cli("void", epic.identifier, "--reason", REASON, "--person");
      expect(nobody.status).toBe(2);
      expect(nobody.stderr).toContain("staple config set humanName");
    } finally {
      updateConfig(home, { humanName: PERSON });
    }
    expect((await cli("void", epic.identifier, "--person")).stderr).toMatch(/needs a reason/);
    expect((await cli("void")).stderr).toMatch(/needs an issue reference/);
    expect((await cli("void", epic.identifier, "extra")).stderr).toMatch(/unexpected argument "extra"/);
    expect(store.getIssue(epic.id).voided).toBeUndefined();
  }, 60_000);
});

describe("MCP", () => {
  type Proposed = { reason: string; preview: VoidPreview; ticket: { identifier: string } };

  it("void_issue writes nothing, draws the ticket card and tells a host without views what the person does", async () => {
    const { epic, child } = mistake();
    const result = await mcp.call("void_issue", { ws: WS, ref: epic.identifier, reason: REASON });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ reason: REASON, preview: { records: [{ identifier: epic.identifier }, { identifier: child.identifier }], blockers: [] }, ticket: { identifier: epic.identifier, voided: null } });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    expect(text).toContain(`staple void ${epic.identifier} --reason`);
    expect(text).toContain("web UI");
    expect(store.getIssue(epic.id).voided).toBeUndefined();
    const { tools } = await mcp.client.listTools();
    const meta = (name: string) => tools.find((tool) => tool.name === name)!._meta as { ui: Record<string, unknown> };
    expect(meta("void_issue").ui).toMatchObject({ resourceUri: "ui://staple/ticket" });
    // The fingerprint is what the person confirmed: an empty one is not a value the tool takes.
    expect(tools.find((tool) => tool.name === "void_from_view")!.inputSchema.properties!.expect).toMatchObject({ minLength: 1 });
    for (const name of ["void_from_view", "restore_from_view"]) expect(meta(name).ui.visibility, name).toEqual(["app"]);
    expect(tools.find((tool) => tool.name === "void_issue")!.annotations?.readOnlyHint).toBe(true);
  }, 60_000);

  it("the card's buttons write as the person, only for the preview they confirmed", async () => {
    const { epic, child } = mistake();
    const { preview } = (await mcp.call("void_issue", { ws: WS, ref: epic.identifier, reason: REASON })).structuredContent as unknown as Proposed;
    const late = store.createIssue({ title: "Filed meanwhile", parent: epic.id });
    const stale = await mcp.call("void_from_view", { ws: WS, ref: epic.identifier, reason: REASON, expect: preview.fingerprint });
    expect(mcpEnvelope(stale)).toMatchObject({ code: "revision_conflict" });
    const { fingerprint } = store.voids().preview(epic.id);
    const voided = toolPayload(await mcp.call("void_from_view", { ws: WS, ref: epic.identifier, reason: "changed by the person", expect: fingerprint })) as Record<string, unknown>;
    expect(voided).toMatchObject({ by: PERSON, notes: [], ticket: { identifier: epic.identifier, voided: { by: PERSON, reason: "changed by the person", restorable: true } } });
    for (const id of [epic.id, child.id, late.id]) expect(store.getIssue(id).voided).toMatchObject({ by: PERSON });
    const restored = toolPayload(await mcp.call("restore_from_view", { ws: WS, ref: epic.identifier })) as Record<string, unknown>;
    expect(restored).toMatchObject({ by: PERSON, notes: [], ticket: { identifier: epic.identifier, voided: null } });

    updateConfig(home, { humanName: "" });
    try {
      const nobody = await mcp.call("void_from_view", { ws: WS, ref: epic.identifier, reason: REASON, expect: store.voids().preview(epic.id).fingerprint });
      expect(mcpEnvelope(nobody).message).toContain("staple config set humanName");
    } finally {
      updateConfig(home, { humanName: PERSON });
    }
    expect(store.getIssue(epic.id).voided).toBeUndefined();
  }, 60_000);
});

describe("the web UI's routes", () => {
  it("preview, void and restore, recorded as the page's person", async () => {
    const { epic, child } = mistake();
    const preview = await http("/api/void/preview", { ref: epic.identifier });
    expect(preview.status).toBe(200);
    expect(preview.body).toEqual(JSON.parse(JSON.stringify(store.voids().preview(epic.id))));
    expect((await http("/api/void", { ref: epic.identifier, reason: " ", expect: preview.body.fingerprint })).body).toMatchObject({ code: "validation" });
    // It confirms what the page showed: without its fingerprint, or with an old one, nothing is voided.
    for (const expected of [undefined, ""]) {
      expect((await http("/api/void", { ref: epic.identifier, reason: REASON, expect: expected })).body).toMatchObject({ code: "validation", message: expect.stringContaining("Preview it first") });
    }
    expect((await http("/api/void", { ref: epic.identifier, reason: REASON, expect: "0123456789abcdef" })).body).toMatchObject({ code: "revision_conflict" });
    expect(store.getIssue(epic.id).voided).toBeUndefined();
    const voided = await http("/api/void", { ref: epic.identifier, reason: REASON, expect: preview.body.fingerprint });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);
    expect(store.getIssue(child.id).voided).toMatchObject({ by: PERSON, reason: REASON });
    expect((await http("/api/void/restore", { ref: child.identifier })).body.message).toContain(`Restore ${epic.identifier} instead`);
    expect((await http("/api/void/restore", { ref: epic.identifier })).status).toBe(200);
    expect(store.getIssue(child.id).voided).toBeUndefined();
    expect((await http("/api/void", {})).body).toMatchObject({ code: "validation" });
    expect((await http(`/api/void?ws=${WS}`)).status).toBe(405);
  }, 60_000);
});
