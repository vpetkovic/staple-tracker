/**
 * Retracting and restoring a comment through the CLI, MCP and the web server: one store write
 * behind all three, refused by all three with `feature_off` while the experiment is off, and
 * what was retracted readable on all three whatever it says.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { cliEnvelope, mcpEnvelope, runCliAsync, startMcpClient, type McpHarness, type ToolCallResult } from "./fixtures/contract-support.js";
import { CLI_EXIT_CODES, httpStatusFor } from "./fixtures/error-contract.js";

const WS = "app";
const AGENT = "bot";
const PERSON = "Pat Example";

let home: string;
let cwd: string;
let store: WorkspaceStore;
let mcp: McpHarness;
let ui: UiHandle;
let origin: string;

const env = { STAPLE_HOME: "", STAPLE_AGENT: AGENT };
const cli = (...args: string[]) => runCliAsync([...args, "--ws", WS], env);
const flag = (on: boolean) => store.setSetting("labs.retraction", on, "sam", { via: "settings" });
const structured = (result: ToolCallResult) => {
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent as Record<string, any>;
};

async function http(path: string, body?: object): Promise<{ status: number; body: any }> {
  const response = await fetch(`${origin}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", "x-staple-token": ui.token, origin },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

/** A ticket the agent holds, with a wrong comment and a right one. */
function held() {
  const issue = store.createIssue({ title: `Tidy the cache ${Math.random()}`, status: "todo" });
  store.checkoutIssue(issue.id, AGENT);
  const wrong = store.addComment(issue.id, "the cache is safe to delete", AGENT, "agent");
  store.addComment(issue.id, "looking at the cache", AGENT, "agent");
  return { ref: issue.identifier, id: wrong.id, wrong };
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-retraction-surfaces-"));
  cwd = mkdtempSync(join(tmpdir(), "staple-retraction-surfaces-cwd-"));
  process.env.STAPLE_HOME = home;
  env.STAPLE_HOME = home;
  const init = await runCliAsync(["init", "--global", WS], env);
  expect(init.status, init.stderr).toBe(0);
  updateConfig(home, { humanName: PERSON });
  store = resolveWorkspace({ ws: WS }).store;
  mcp = await startMcpClient({ home, cwd, agent: AGENT });
  ui = startUiServer({ port: 0, hub: false, ws: WS });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
}, 90_000);

afterAll(async () => {
  await mcp?.close();
  ui?.close();
  store?.db.close();
  delete process.env.STAPLE_HOME;
  for (const dir of [home, cwd]) rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => flag(true));

describe("the CLI", () => {
  it("retracts the agent's own comment, lists it with show --retracted, and a person restores it", async () => {
    const { ref, id, wrong } = held();
    const shown = await cli("show", ref);
    expect(shown.stdout).toContain(`${AGENT} (agent) ${id}: ${wrong.body}`);

    const retracted = await cli("comment", "retract", id, "--reason", "wrong cache");
    expect(retracted.status, retracted.stderr).toBe(0);
    expect(retracted.stdout).toBe(`retracted ${AGENT}'s comment on ${ref}. Bring it back with: staple comment restore ${id} --person\n`);
    expect((await cli("show", ref)).stdout).not.toContain(wrong.body);
    expect(JSON.parse((await cli("show", ref, "--json")).stdout)).not.toHaveProperty("retracted");

    const at = (store.retractedOutput(ref).comments[0]!.deletedAt ?? "").slice(0, 16);
    const listed = await cli("show", ref, "--retracted");
    expect(listed.stdout).toContain(`retracted comments:\n  [${wrong.createdAt.slice(0, 16)}] ${AGENT} (agent) ${id}: ${wrong.body}\n    retracted by ${AGENT} ${at}: wrong cache\n`);
    expect(JSON.parse((await cli("show", ref, "--retracted", "--json")).stdout).retracted).toEqual(store.retractedOutput(ref));

    const agentRestore = await cli("comment", "restore", id, "--json");
    expect([agentRestore.status, cliEnvelope(agentRestore).code]).toEqual([2, "validation"]);
    const restored = await cli("comment", "restore", id, "--person");
    expect(restored.stdout).toBe(`restored ${AGENT}'s comment on ${ref}.\n`);
    expect((await cli("show", ref)).stdout).toContain(wrong.body);
    expect((await cli("show", ref, "--retracted")).stdout).toContain("retracted comments: none");
    expect(store.listEvents(0, 10_000).filter((event) => event.kind === "retraction_restored").at(-1)).toMatchObject({ actor: PERSON, payload: { commentId: id, via: "cli" } });
  }, 60_000);

  it("refuses an agent's retraction of another's comment with exit 2, and takes it with --person", async () => {
    const { ref, id } = held();
    const other = store.addComment(ref, "a colleague's note", "other", "agent");
    const refused = await cli("comment", "retract", other.id, "--reason", "wrong", "--json");
    expect([refused.status, cliEnvelope(refused).code]).toEqual([2, "validation"]);
    expect(String(cliEnvelope(refused).message)).toContain("--person");
    expect((await cli("comment", "retract", other.id, "--reason", "wrong", "--person")).status).toBe(0);
    expect(store.retractedOutput(ref).comments).toMatchObject([{ id: other.id, retractedBy: PERSON }]);

    for (const args of [["retract", id], ["retract"], ["retract", id, "extra", "--reason", "x"], ["restore", id, "--reason", "x", "--person"], [ref, "a note", "--reason", "x"], [ref, "a note", "--person"]]) {
      const result = await cli("comment", ...args, "--json");
      expect([args.join(" "), result.status]).toEqual([args.join(" "), 2]);
    }
    expect(store.listComments(ref).map((comment) => comment.body)).not.toContain("a note");
  }, 60_000);
});

describe("a comment a gate decision may have written", () => {
  /** A ticket that has been through a gate, and an ordinary comment on it. */
  function gated() {
    const epic = store.createIssue({ title: `Release ${Math.random()}` });
    store.createIssue({ title: `Step ${Math.random()}`, parent: epic.id });
    const comment = store.addComment(epic.id, "ship on Friday", AGENT, "agent");
    store.gateIssue(epic.id, { owner: "vp" }, AGENT);
    store.approveGate(epic.id, {}, "vp");
    return { ref: epic.identifier, id: comment.id };
  }
  const warning = /has been through a gate.*any gate decision it records stands\./;

  it("the CLI warns a person before it retracts it, and says nothing for a ticket never gated", async () => {
    const { ref, id } = gated();
    const result = await cli("comment", "retract", id, "--reason", "wrong", "--person", "--json");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toMatch(new RegExp(`warning: ${ref} ${warning.source}`));
    expect(JSON.parse(result.stdout)).toMatchObject({ id, retractedBy: PERSON });
    const plain = await cli("comment", "retract", held().id, "--reason", "wrong", "--person");
    expect([plain.status, plain.stderr]).toEqual([0, expect.not.stringContaining("warning")]);
  }, 60_000);

  it("the web server refuses it with the warning until the page says it was given", async () => {
    const { ref, id } = gated();
    const send = (extra: object) => http("/api/action", { type: "comment_retract", ref, commentId: id, reason: "wrong", ...extra });
    expect(await send({})).toMatchObject({ status: httpStatusFor("conflict"), body: { code: "conflict", message: expect.stringMatching(warning), detail: { gateHistory: true } } });
    expect(await send({ acknowledgeGate: "yes" })).toMatchObject({ status: httpStatusFor("conflict") });
    expect(await send({ acknowledgeGate: true })).toMatchObject({ status: 200, body: { id, retractedBy: PERSON } });
  });

  it("retract_comment refuses the agent and sends it to a person", async () => {
    const issue = store.createIssue({ title: `Release ${Math.random()}` });
    store.createIssue({ title: `Step ${Math.random()}`, parent: issue.id });
    store.gateIssue(issue.id, { owner: "vp" }, AGENT);
    store.requestChanges(issue.id, { comment: "rename it" }, "vp");
    store.checkoutIssue(issue.id, AGENT);
    const comment = store.addComment(issue.id, "ship on Friday", AGENT, "agent");
    const result = await mcp.call("retract_comment", { comment_id: comment.id, reason: "wrong", ws: WS });
    expect(mcpEnvelope(result)).toMatchObject({ code: "validation", message: expect.stringMatching(warning), detail: { gateHistory: true } });
  });
});

it("every events surface blanks a retracted comment's words and gives them back on a restore", async () => {
  const { ref, id } = held();
  store.retractComment(id, { reason: "x" }, AGENT);
  store.restoreComment(id, { person: { via: "cli" } }, PERSON);
  const body = `quokka ${Math.random()}`;
  const comment = store.addComment(ref, body, AGENT, "agent");
  const since = store.listEvents(0, 100_000).find((event) => event.payload.commentId === comment.id)!.seq - 1;
  const surfaces = async () => ({
    "staple events": (await cli("events", "--since", String(since))).stdout.includes(body),
    "staple events --json": (await cli("events", "--since", String(since), "--json")).stdout.includes(body),
    events_since: JSON.stringify(await mcp.call("events_since", { since, ws: WS })).includes(body),
    "/api/events": JSON.stringify((await http(`/api/events?since=${since}`)).body).includes(body),
    "/api/events?issue=": JSON.stringify((await http(`/api/events?issue=${ref}`)).body).includes(body),
  });
  const all = (value: boolean) => Object.fromEntries(["staple events", "staple events --json", "events_since", "/api/events", "/api/events?issue="].map((name) => [name, value]));
  const shown = await surfaces();
  store.retractComment(comment.id, { reason: "wrong" }, AGENT);
  expect(await surfaces()).toEqual(all(false));
  store.restoreComment(comment.id, { person: { via: "cli" } }, PERSON);
  expect(await surfaces()).toEqual(shown);
  expect(shown).toMatchObject({ "staple events --json": true, events_since: true, "/api/events": true, "/api/events?issue=": true });
}, 60_000);

describe("MCP", () => {
  it("retract_comment hides it, get_task lists it only when asked, and restore_comment is the card's", async () => {
    const { ref, id, wrong } = held();
    const retracted = structured(await mcp.call("retract_comment", { comment_id: id, reason: "wrong cache", ws: WS }));
    expect(retracted).toMatchObject({ id, retractedBy: AGENT, retractionReason: "wrong cache" });
    const task = structured(await mcp.call("get_task", { ref, ws: WS }));
    expect(task).not.toHaveProperty("retracted");
    expect(JSON.stringify(task)).not.toContain(wrong.body);
    expect(structured(await mcp.call("get_task", { ref, retracted: true, ws: WS })).retracted).toEqual(store.retractedOutput(ref));
    expect(JSON.stringify(await mcp.call("show_ticket", { ref, ws: WS }))).not.toContain(wrong.body);

    const { tools } = await mcp.client.listTools();
    const tool = (name: string) => tools.find((candidate) => candidate.name === name)!;
    expect(tool("restore_comment")._meta).toEqual({ ui: { visibility: ["app"] } });
    expect(Object.keys(tool("restore_comment").inputSchema.properties ?? {})).not.toContain("actor");
    expect(tool("retract_comment")._meta).toBeUndefined();
    expect(tool("retract_comment").inputSchema.required).toEqual(expect.arrayContaining(["comment_id", "reason"]));

    const restored = structured(await mcp.call("restore_comment", { comment_id: id, view: "ticket_card", ws: WS }));
    expect(restored).toMatchObject({ comment: { id, deletedAt: null }, by: PERSON, via: "ticket_card", ticket: { identifier: ref, comments: { total: 2, retracted: { total: 0, latest: [] } } } });
  }, 60_000);

  it("refuses a restore while nobody is named on this computer", async () => {
    const { ref, id } = held();
    store.retractComment(id, { reason: "wrong" }, AGENT);
    updateConfig(home, { humanName: "" });
    try {
      const result = await mcp.call("restore_comment", { comment_id: id, view: "ticket_card", ws: WS });
      expect(mcpEnvelope(result)).toMatchObject({ code: "validation", message: expect.stringContaining("humanName") });
      expect(store.retractedOutput(ref).comments).toHaveLength(1);
    } finally {
      updateConfig(home, { humanName: PERSON });
    }
  });
});

describe("the web server", () => {
  it("retracts and restores as the person, and carries what was retracted in the detail alone", async () => {
    const { ref, id, wrong } = held();
    expect((await http(`/api/issue?ref=${ref}`)).body).not.toHaveProperty("retracted");
    const retracted = await http("/api/action", { type: "comment_retract", ref, commentId: id, reason: "wrong cache" });
    expect(retracted).toMatchObject({ status: 200, body: { id, retractedBy: PERSON, retractionReason: "wrong cache" } });
    const detail = (await http(`/api/issue?ref=${ref}`)).body;
    expect(detail.retracted).toEqual(store.retractedOutput(ref));
    expect(detail.comments.map((comment: { id: string }) => comment.id)).not.toContain(id);
    expect(JSON.stringify((await http(`/api/agent-context?ref=${ref}`)).body)).not.toContain(wrong.body);

    const restored = await http("/api/action", { type: "comment_restore", ref, commentId: id, actor: "Mira Lane" });
    expect(restored).toMatchObject({ status: 200, body: { id, deletedAt: null } });
    expect(store.listEvents(0, 10_000).filter((event) => event.kind === "retraction_restored").at(-1)).toMatchObject({ actor: "Mira Lane", payload: { via: "ui" } });
  });

  it("names the person when the page sends a blank actor, trims one it names, and never makes a reason of something else", async () => {
    const { ref, id } = held();
    const send = (extra: object) => http("/api/action", { type: "comment_retract", ref, commentId: id, ...extra });
    for (const reason of [undefined, null, 5, {}, ["x"], "  "]) {
      expect(await send({ reason }), JSON.stringify(reason)).toMatchObject({ body: { code: "validation", message: expect.stringContaining("needs a reason") } });
    }
    expect((await send({ actor: "   ", reason: "wrong" })).body).toMatchObject({ retractedBy: PERSON });
    await http("/api/action", { type: "comment_restore", ref, commentId: id });
    expect((await send({ actor: " Mira Lane ", reason: "wrong" })).body).toMatchObject({ retractedBy: "Mira Lane" });
    await http("/api/action", { type: "comment_restore", ref, commentId: id });
    updateConfig(home, { humanName: "" });
    try {
      expect((await send({ actor: " ", reason: "wrong" })).body).toMatchObject({ retractedBy: "ui" });
    } finally {
      updateConfig(home, { humanName: PERSON });
    }
  });

  it("moves the page's poll, so another page drops the comment too", async () => {
    const { ref, id } = held();
    const poll = async () => (await http("/api/poll")).body.fingerprint as string;
    const before = await poll();
    expect(await poll()).toBe(before);
    store.retractComment(id, { reason: "wrong" }, AGENT);
    expect(await poll()).not.toBe(before);
    expect(store.retractedOutput(ref).comments).toHaveLength(1);
  });
});

it("refuses every write with feature_off while the experiment is off, and still shows what was retracted", async () => {
  const { ref, id } = held();
  const other = store.addComment(ref, "also wrong", AGENT, "agent");
  store.retractComment(id, { reason: "wrong cache" }, AGENT);
  flag(false);
  for (const args of [["retract", other.id, "--reason", "x"], ["restore", id, "--person"]]) {
    const result = await cli("comment", ...args, "--json");
    expect([args[0], result.status, cliEnvelope(result).code]).toEqual([args[0], CLI_EXIT_CODES.feature_off, "feature_off"]);
  }
  for (const [name, args] of [["retract_comment", { comment_id: other.id, reason: "x" }], ["restore_comment", { comment_id: id, view: "ticket_card" }]] as const) {
    expect(mcpEnvelope(await mcp.call(name, { ...args, ws: WS })), name).toMatchObject({ code: "feature_off", detail: { flag: "retraction", ws: WS } });
  }
  for (const body of [{ type: "comment_retract", commentId: other.id, reason: "x" }, { type: "comment_restore", commentId: id }]) {
    const result = await http("/api/action", { ref, ...body });
    expect([body.type, result.status, result.body.code]).toEqual([body.type, httpStatusFor("feature_off"), "feature_off"]);
  }
  expect(store.listComments(ref).map((comment) => comment.id)).toContain(other.id);

  // Off comes before anything else that is wrong with the call: no name set, a stray flag, no id.
  updateConfig(home, { humanName: "" });
  try {
    for (const args of [["restore", id, "--person"], ["retract", other.id, "--reason", "x", "--person"], ["restore", id, "--reason", "x"], ["retract"]]) {
      const result = await cli("comment", ...args, "--json");
      expect([args.join(" "), result.status, cliEnvelope(result).code]).toEqual([args.join(" "), CLI_EXIT_CODES.feature_off, "feature_off"]);
    }
  } finally {
    updateConfig(home, { humanName: PERSON });
  }

  const expected = store.retractedOutput(ref);
  expect(expected.comments.map((comment) => comment.id)).toEqual([id]);
  expect(JSON.parse((await cli("show", ref, "--retracted", "--json")).stdout).retracted).toEqual(expected);
  // Nothing can be retracted, so a plain show does not spend a line's width on ids.
  expect((await cli("show", ref)).stdout).toContain(`${AGENT} (agent): also wrong`);
  expect(structured(await mcp.call("get_task", { ref, retracted: true, ws: WS })).retracted).toEqual(expected);
  expect((await http(`/api/issue?ref=${ref}`)).body.retracted).toEqual(expected);
}, 60_000);
