/**
 * Taking an actor's work back on every surface: `staple retract`, MCP's `retract_actor` with the
 * retract card's app-only button, and the web UI's routes. Each refuses with the same `feature_off`
 * while the experiment is off, previews the same thing without a person, and only ever writes as one.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import type { ActorRetractionPreview } from "../src/core/actor-retraction.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { CONTRACT_AGENT, cliEnvelope, mcpEnvelope, runCliAsync, startMcpClient, toolPayload, type CliResult, type McpHarness } from "./fixtures/contract-support.js";
import { CLI_EXIT_CODES, ERROR_CONTRACT, httpStatusFor, tripleOf } from "./fixtures/error-contract.js";

const WS = "retracts";
const PERSON = "Ada Person";
const REASON = "it misread the brief";

let home: string;
let emptyDir: string;
let mcp: McpHarness;
let ui: UiHandle;
let origin: string;
let store: WorkspaceStore;
let made = 0;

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

/** A bot of its own, with a record, a comment and a document to take back. */
function mess() {
  const bot = `bot-${(made += 1)}`;
  const ours = store.createIssue({ title: `Ours ${made}`, createdBy: PERSON });
  store.putDocument(ours.id, "notes", "Right", { author: PERSON });
  const junk = store.createIssue({ title: `Junk ${made}`, createdBy: bot });
  const comment = store.addComment(ours.id, "Wrong", bot, "agent");
  store.putDocument(ours.id, "notes", "Wrong", { author: bot });
  store.setEstimate(ours.id, 60, bot);
  return { bot, ours, junk, comment, window: { actor: bot, since: "2020-01-01T00:00:00.000Z" } };
}
const shown = (window: { actor: string; since: string }) => JSON.parse(JSON.stringify(store.actorRetractions().preview(window, PERSON))) as ActorRetractionPreview;
const untouched = ({ ours, junk }: ReturnType<typeof mess>) => {
  expect(store.getIssue(junk.id).voided).toBeFalsy();
  expect(store.listComments(ours.id)).toHaveLength(1);
  expect(store.getDocument(ours.id, "notes").body).toBe("Wrong");
};
const taken = ({ ours, junk }: ReturnType<typeof mess>, reason = REASON) => {
  expect(store.getIssue(junk.id).voided).toMatchObject({ by: PERSON, reason });
  expect(store.retractedOutput(ours.id).comments).toMatchObject([{ retractedBy: PERSON, retractionReason: reason }]);
  expect(store.getDocument(ours.id, "notes")).toMatchObject({ body: "Right", author: PERSON });
};

const previousHome = process.env.STAPLE_HOME;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-actor-surfaces-home-"));
  emptyDir = mkdtempSync(join(tmpdir(), "staple-actor-surfaces-cwd-"));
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
  it("every surface refuses with the same feature_off, preview included, and nothing is taken back", async () => {
    const it = mess();
    turn(false);
    const expected = ERROR_CONTRACT.featureOff("retraction", "workspace", "experimental", `staple labs on retraction --ws ${WS} --person`, WS);
    for (const args of [["retract"], ["retract", "--actor", it.bot, "--since", "1h"], ["retract", "--actor", it.bot, "--since", "1h", "--confirm", "x", "--reason", REASON, "--person"]]) {
      const result = await cli(...args, "--json");
      expect(result.status, args.join(" ")).toBe(CLI_EXIT_CODES.feature_off);
      expect(result.status).toBe(22);
      expect(tripleOf(cliEnvelope(result)), args.join(" ")).toEqual(expected);
    }
    for (const [name, args] of [["retract_actor", {}], ["retract_actor_from_view", { expect: "x" }]] as const) {
      expect(tripleOf(mcpEnvelope(await mcp.call(name, { ws: WS, target_actor: it.bot, since: "1h", reason: REASON, ...args }))), name).toEqual(expected);
    }
    for (const path of ["/api/retract-actor", "/api/retract-actor/preview"]) {
      const { status, body } = await http(path, { targetActor: it.bot, since: "1h", reason: REASON });
      expect(status, path).toBe(httpStatusFor("feature_off"));
      expect({ code: body.code, detail: body.detail }, path).toEqual({ code: expected.code, detail: expected.detail });
    }
    untouched(it);
  }, 60_000);
});

describe("staple retract", () => {
  it("previews without --confirm, exit 2, writes nothing and prints the command that confirms that very preview", async () => {
    const it = mess();
    const json = await cli("retract", "--actor", it.bot, "--since", it.window.since, "--json");
    expect(json.status, json.stderr).toBe(2);
    expect(JSON.parse(json.stdout)).toEqual({ retracted: false, ...shown(it.window) });
    // A window that slides with the clock is printed as the instant it was.
    const text = await cli("retract", "--actor", it.bot, "--since", "1h");
    expect(text.status).toBe(2);
    expect(text.stdout).toContain("Nothing was written");
    expect(text.stdout).toContain("this device's event log");
    untouched(it);
    const command = /staple retract (--actor .* --person)$/m.exec(text.stdout)![1]!.replace('"what was wrong with it"', "wrong").split(" ");
    expect(command).toContain("--confirm");
    expect(command[command.indexOf("--since") + 1]).toMatch(/^\d{4}-.*Z$/);
    const done = await cli(...["retract", ...command]);
    expect(done.status, done.stderr).toBe(0);
    expect(done.stdout).toContain(`staple void restore ${it.junk.identifier} --person`);
    taken(it, "wrong");
  }, 60_000);

  it("is the person's, with a reason and a fingerprint that still holds, and leaves out what it is told to", async () => {
    const it = mess();
    const { fingerprint } = shown(it.window);
    const base = ["retract", "--actor", it.bot, "--since", it.window.since];
    const refused = async (...args: string[]) => cliEnvelope(await cli(...base, ...args, "--json"));
    expect(await refused("--confirm", fingerprint, "--reason", REASON)).toMatchObject({ code: "validation", detail: { personOnly: true } });
    expect(await refused("--confirm", fingerprint, "--person")).toMatchObject({ code: "validation", message: expect.stringContaining("needs a reason") });
    expect(await refused("--reason", REASON, "--person")).toMatchObject({ code: "validation", message: expect.stringContaining("Preview it first") });
    expect(await refused("--confirm", "", "--reason", REASON, "--person")).toMatchObject({ code: "validation" });
    const stale = await cli(...base, "--confirm", "0123456789abcdef", "--reason", REASON, "--person", "--json");
    expect([stale.status, cliEnvelope(stale).code]).toEqual([7, "revision_conflict"]);
    updateConfig(home, { humanName: "" });
    try {
      expect((await refused("--confirm", fingerprint, "--reason", REASON, "--person")).message).toContain("staple config set humanName");
    } finally {
      updateConfig(home, { humanName: PERSON });
    }
    expect((await cli("retract", "--since", "1h")).stderr).toContain("needs --actor");
    expect((await cli("retract", "--actor", it.bot)).stderr).toContain("needs --since");
    untouched(it);

    store.checkoutIssue(it.junk.id, "carol");
    const blocked = await cli(...base);
    expect(blocked.stdout).toContain("is checked out by carol");
    expect(blocked.stdout).toContain(`--except ${it.junk.identifier}`);
    const around = JSON.parse((await cli(...base, "--except", it.junk.identifier, "--json")).stdout) as ActorRetractionPreview;
    expect(around).toMatchObject({ blockers: [], records: [], left: [{ identifier: it.junk.identifier }] });
    const done = await cli(...base, "--except", it.junk.identifier, "--confirm", around.fingerprint, "--reason", REASON, "--person", "--json");
    expect(JSON.parse(done.stdout)).toMatchObject({ retracted: true, reason: REASON, warnings: [] });
    expect(store.getIssue(it.junk.id).voided).toBeFalsy();
    expect(store.listComments(it.ours.id)).toEqual([]);
  }, 60_000);
});

describe("MCP", () => {
  it("retract_actor writes nothing, draws its own card and tells a host without views what the person does", async () => {
    const it = mess();
    const result = await mcp.call("retract_actor", { ws: WS, target_actor: it.bot, since: it.window.since, reason: REASON });
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    const { fingerprint, blockers, comments, documents, changes } = shown(it.window);
    expect(result.structuredContent).toMatchObject({
      reason: REASON, person: PERSON,
      preview: { fingerprint, blockers, comments, documents, changes, counts: { records: 1, voided: 1, scaffolds: 0, comments: 1, documents: 1, hidden: 0, left: 0 }, records: [{ identifier: it.junk.identifier, size: 1 }] },
    });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    expect(text).toContain(`--confirm ${fingerprint} --reason`);
    expect(text).toContain("Activity tab in the web UI");
    expect(text).toContain(changes.disclosure);
    expect(text).toContain(`Your reason: ${REASON}`);
    untouched(it);
    const { tools } = await mcp.client.listTools();
    const tool = (name: string) => tools.find((entry) => entry.name === name)!;
    expect((tool("retract_actor")._meta as { ui: Record<string, unknown> }).ui).toMatchObject({ resourceUri: "ui://staple/retract" });
    expect(tool("retract_actor").annotations?.readOnlyHint).toBe(true);
    expect((tool("retract_actor_from_view")._meta as { ui: Record<string, unknown> }).ui.visibility).toEqual(["app"]);
    expect(tool("retract_actor_from_view").inputSchema.properties!.expect).toMatchObject({ minLength: 1 });
    // `actor` on every other tool is who is writing.
    for (const name of ["retract_actor", "retract_actor_from_view"]) expect(tool(name).inputSchema.properties).not.toHaveProperty("actor");
  }, 60_000);

  it("lists the first of many and counts them all", async () => {
    const it = mess();
    for (let i = 0; i < 60; i += 1) store.addComment(it.ours.id, `Comment ${i}`, it.bot, "agent");
    const result = await mcp.call("retract_actor", { ws: WS, target_actor: it.bot, since: it.window.since, reason: REASON });
    const { preview } = result.structuredContent as unknown as { preview: { comments: unknown[]; counts: { comments: number } } };
    expect([preview.comments.length, preview.counts.comments]).toEqual([50, 61]);
    expect((result.content as Array<{ text: string }>)[0]!.text).toContain("… and 11 more");
  }, 60_000);

  it("the card's button writes as the person, only for the preview they confirmed", async () => {
    const it = mess();
    const args = { ws: WS, target_actor: it.bot, since: it.window.since, reason: REASON };
    const { fingerprint } = shown(it.window);
    store.updateIssue(it.junk.id, { status: "todo" }, "agent");
    expect(mcpEnvelope(await mcp.call("retract_actor_from_view", { ...args, expect: fingerprint }))).toMatchObject({ code: "revision_conflict" });
    const current = shown(it.window).fingerprint;
    updateConfig(home, { humanName: "" });
    try {
      expect(mcpEnvelope(await mcp.call("retract_actor_from_view", { ...args, expect: current })).message).toContain("staple config set humanName");
    } finally {
      updateConfig(home, { humanName: PERSON });
    }
    untouched(it);
    const done = toolPayload(await mcp.call("retract_actor_from_view", { ...args, reason: "changed by the person", expect: current })) as Record<string, unknown>;
    expect(done).toMatchObject({ by: PERSON, reason: "changed by the person", counts: { records: 1, comments: 1, documents: 1 }, notes: [] });
    taken(it, "changed by the person");
  }, 60_000);
});

describe("the web UI's routes", () => {
  it("preview and take back, recorded as the page's person", async () => {
    const it = mess();
    const window = { targetActor: it.bot, since: it.window.since };
    const preview = await http("/api/retract-actor/preview", window);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toEqual(shown(it.window));
    for (const expected of [undefined, ""]) {
      expect((await http("/api/retract-actor", { ...window, reason: REASON, expect: expected })).body).toMatchObject({ code: "validation", message: expect.stringContaining("Preview it first") });
    }
    expect((await http("/api/retract-actor", { ...window, reason: " ", expect: preview.body.fingerprint })).body).toMatchObject({ code: "validation" });
    expect((await http("/api/retract-actor", { ...window, reason: REASON, expect: "0123456789abcdef" })).body).toMatchObject({ code: "revision_conflict" });
    expect((await http("/api/retract-actor", { targetActor: it.bot, reason: REASON })).body).toMatchObject({ code: "validation", detail: { field: "since" } });
    expect((await http(`/api/retract-actor?ws=${WS}`)).status).toBe(405);
    untouched(it);
    const done = await http("/api/retract-actor", { ...window, reason: REASON, expect: preview.body.fingerprint });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    taken(it);
  }, 60_000);
});
