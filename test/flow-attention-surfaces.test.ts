/**
 * What a flow leaves to a person, over the CLI, MCP and HTTP: one list, a person's answer recorded as
 * theirs, an agent refused everywhere, and a parent's gate answered as it always was.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { recordOutcome } from "../src/core/flow-outcomes.js";
import { stageHistory, ticketFlowState } from "../src/core/flow-records.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { Hub } from "../src/core/hub.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { cliEnvelope, mcpEnvelope, runCliAsync, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import { buildAndReview, path, withStage } from "./flow-fixtures.js";

const WS = "orchard";
const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
let home: string;
let store: WorkspaceStore;
let ui: UiHandle;
let origin: string;
let mcp: McpHarness;
let flow: string;

/** Two rounds, so the first send back is not at the cap. */
const twoRounds: Flow = withStage("approval", { gates: [{ kind: "person-decision", fields: {} }] }, { ...buildAndReview, fields: { ...buildAndReview.fields, roundCap: 2 } });

interface Answer { readonly refused: { code: string; message: string } | null; readonly body: any }
async function cli(...args: string[]): Promise<Answer> {
  const result = await runCliAsync([...args, "--ws", WS, "--json"], { STAPLE_HOME: home, STAPLE_AGENT: "bot" });
  return result.status === 0 ? { refused: null, body: JSON.parse(result.stdout) } : { refused: cliEnvelope(result) as never, body: null };
}
async function tool(name: string, args: Record<string, unknown>): Promise<Answer> {
  const result = await mcp.call(name, { ws: WS, ...args });
  return result.isError ? { refused: mcpEnvelope(result) as never, body: null } : { refused: null, body: result.structuredContent ?? toolPayload(result) };
}
async function http(path: string, body?: object): Promise<Answer> {
  const response = await fetch(`${origin}${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-staple-token": ui.token, origin }, body: body && JSON.stringify({ ws: WS, ...body }) });
  const answer = (await response.json()) as any;
  return response.ok ? { refused: null, body: answer } : { refused: answer, body: null };
}

async function work(id: string): Promise<void> {
  store.checkoutIssue(id, "bot");
  writeCheckpoint(store, id, { done: "built", next: "ship it", filesTouched: "a.ts" }, "bot");
  for (const outcome of ["done", "pass"]) await recordOutcome(store, id, { outcome }, { actor: "bot" });
}
/** A ticket at Approval. */
async function atApproval(): Promise<{ id: string; ref: string }> {
  const { id, identifier: ref } = store.createIssue({ title: "Export the report", allowDuplicate: true });
  await work(id);
  return { id, ref };
}
function gated(): string {
  const epic = store.createIssue({ title: "Epic", kind: "epic", allowDuplicate: true });
  store.createIssue({ title: "Part", parent: epic.id, allowDuplicate: true });
  store.gateIssue(epic.id, { owner: "sam" }, "bot");
  return epic.identifier;
}
const last = (id: string) => stageHistory(store.db, id).at(-1)!;
/** All of the ticket a refusal must leave alone. */
const whole = (id: string) => JSON.stringify([store.db.prepare("SELECT * FROM issues WHERE id = ?").get(id), stageHistory(store.db, id), store.listComments(id)]);

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-flow-attention-"));
  process.env.STAPLE_HOME = home;
  expect((await runCliAsync(["init", "--global", WS], { STAPLE_HOME: home, STAPLE_AGENT: "bot" })).status).toBe(0);
  expect((await runCliAsync(["config", "set", "humanName", "sam"], { STAPLE_HOME: home })).status).toBe(0);
  store = resolveWorkspace({ ws: WS }).store;
  const write = (action: string, command: Record<string, unknown>): any => writeFlows(store, { action, ...command }, SAM);
  const copy = write("duplicate", { flow: "staple-default" }).flow;
  flow = copy.id;
  const { revision } = write("draft", { flow, stored: serializeFlow(twoRounds), baseRevision: copy.revision }).flow;
  write("publish", { flow, note: "First", baseRevision: revision, scope: "workspace" });
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
  mcp = await startMcpClient({ home, cwd: home, agent: "bot" });
}, 90_000);

afterAll(async () => {
  await mcp?.close();
  ui?.close();
  store?.db.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

it("lists the same rows on the CLI, over MCP and over HTTP, with what a person can record", async () => {
  const { id, ref } = await atApproval();
  const { proposal } = writeFlows(store, { action: "propose", flow, stored: serializeFlow({ ...twoRounds, name: "Second" }), note: "A better name" }, { actor: "bot" }) as any;
  const stable = ({ body }: Answer) => body.rows.map(({ ageSeconds: _, ...row }: any) => row);
  const listed = stable(await cli("attention"));
  expect(listed).toMatchObject([
    { key: `${WS}/stage_reached/${id}@${last(id).id}`, ref, stage: { name: "Approval", decisions: [{ outcome: "pass" }, { outcome: "send_back" }] } },
    { key: `${WS}/flow_proposal/${proposal.id}`, proposal: { flowId: flow, changes: ["Name: Build and review to Second"] } },
  ]);
  expect(stable(await tool("attention", {}))).toEqual(listed);
  expect(stable(await http(`/api/attention?ws=${WS}`))).toEqual(listed);
  writeFlows(store, { action: "dismiss", flow, proposal: proposal.id }, SAM);
}, 60_000);

it("refuses an agent every answer, wherever it gives it, and changes nothing", async () => {
  const { id, ref } = await atApproval();
  const { proposal } = writeFlows(store, { action: "propose", flow, stored: serializeFlow({ ...twoRounds, name: "Third" }), note: "Another" }, { actor: "bot" }) as any;
  const { flowStateVersion: stateVersion } = ticketFlowState(store.db, id)!;
  const before = whole(id);
  const only = /An agent cannot make it\. A person records it: staple flow record \S+ (pass|send_back) --person$/;
  for (const answer of [
    await cli("approve", ref), await cli("request-changes", ref, "-m", "Again"), await cli("flow", "record", ref, "pass"),
    await tool("approve_task", { ref }), await tool("request_changes", { ref, comment: "Again" }), await tool("record_flow_outcome", { ref, outcome: "send_back", note: "Again" }),
    await http("/api/gate/approve", { ref, actor: "bot" }), await http("/api/gate/request-changes", { ref, actor: "bot", comment: "Again" }),
    await http("/api/flow/record", { ref, actor: "bot", outcome: "pass", stateVersion }), await http("/api/flow/record", { ref, actor: "bot", outcome: "send_back", note: "Again", allowRound: true, stateVersion, person: "true" }),
  ]) expect(answer.refused).toMatchObject({ code: "validation", message: expect.stringMatching(only) });
  expect((await http("/api/flow/allow-round", { ref, actor: "bot" })).refused!.message).toMatch(/^Only a person allows another round/);
  expect((await http("/api/flow/write", { action: "dismiss", flow, proposal: proposal.id, actor: "bot" })).refused!.message).toMatch(/^Only a person can dismiss/);
  expect(whole(id)).toBe(before);
  writeFlows(store, { action: "dismiss", flow, proposal: proposal.id }, SAM);
}, 90_000);

describe("a person", () => {
  it("approves and asks for changes on the CLI under their own name", async () => {
    const { id, ref } = await atApproval();
    expect((await cli("request-changes", ref, "--person")).refused!.message).toMatch(/^Say what has to change/);
    expect((await cli("request-changes", ref, "--person", "-m", "Name the columns")).body).toMatchObject({ status: "todo", flowOutcome: { outcome: "send_back", stage: { id: "build" }, round: 2 } });
    expect(last(id)).toMatchObject({ actor: "sam", note: "Name the columns", detail: { person: "cli" } });
    await work(id);
    expect((await cli("approve", ref, "--person")).body).toMatchObject({ status: "done", flowOutcome: { outcome: "pass" } });
  }, 60_000);

  it("answers on the page as sam, at the state it was read, with another round at the cap alone", async () => {
    const { id, ref } = await atApproval();
    const at = () => ticketFlowState(store.db, id)!.flowStateVersion;
    const read = at();
    expect((await http("/api/flow/record", { ref, outcome: "send_back", stateVersion: read, person: true })).refused!.message).toMatch(/^Say what has to change/);
    expect((await http("/api/flow/allow-round", { ref, person: true })).refused!.message).toMatch(/is in round 1 of 2\. Another one is allowed once it is at the cap/);
    expect((await http("/api/flow/record", { ref, outcome: "send_back", note: "Again", stateVersion: read, person: true })).body).toMatchObject({ stage: { id: "build" }, round: 2 });
    expect(last(id)).toMatchObject({ actor: "sam", detail: { person: "ui" } });
    await work(id);
    expect((await http("/api/flow/record", { ref, outcome: "pass", stateVersion: read, person: true })).refused).toMatchObject({ code: "conflict" });
    expect((await http("/api/flow/record", { ref, outcome: "pass", person: true })).refused!.message).toMatch(/its stateVersion/);
    expect((await http("/api/flow/allow-round", { ref, person: true, actor: "Pat" })).body).toMatchObject({ stage: { id: "approval" }, round: 2, cap: 3 });
    expect(last(id).actor).toBe("Pat");
    expect((await http("/api/gate/request-changes", { ref, comment: "Once more", actor: "ui" })).body.issue).toMatchObject({ status: "todo" });
    expect(last(id)).toMatchObject({ actor: "sam", outcome: "send_back", round: 2 });
    await work(id);
    expect((await http("/api/gate/approve", { ref, person: true, actor: "Pat" })).body.issue).toMatchObject({ status: "done" });
    expect(last(id)).toMatchObject({ actor: "Pat", outcome: "pass" });
  }, 60_000);
});

describe("a gate left over from before the flow", () => {
  /** A parent sent back at its gate, then worked to the person's stage. */
  async function leftOver(): Promise<{ id: string; ref: string }> {
    const ref = gated();
    const { id } = store.requestChanges(ref, { comment: "Again" }, "pat");
    // An epic follows no flow; the same ticket as a task does.
    store.updateIssue(id, { kind: "task" }, "pat");
    await work(id);
    expect(store.getIssue(id).status).toBe("in_review");
    return { id, ref };
  }
  const gate = (id: string) => store.gate(id);

  it("has no say at a person's stage, and no agent has one either", async () => {
    const { id, ref } = await leftOver();
    const before = whole(id);
    for (const answer of [
      await cli("approve", ref), await cli("request-changes", ref, "-m", "Again"),
      await tool("approve_task", { ref }), await tool("request_changes", { ref, comment: "Again" }),
      await http("/api/gate/approve", { ref, actor: "bot" }), await http("/api/gate/request-changes", { ref, actor: "bot", comment: "Again" }),
    ]) expect(answer.refused).toMatchObject({ code: "validation", message: expect.stringMatching(/An agent cannot make it/) });
    const child = store.listIssues({ parent: ref })[0]!.identifier;
    for (const answer of [await cli("approve", ref, "--children", child), await tool("approve_task", { ref, children: [child] }), await http("/api/gate/approve", { ref, actor: "bot", children: [child] })]) {
      expect(answer.refused!.message).toMatch(/^Only a person lets tickets through the gate/);
    }
    expect(whole(id)).toBe(before);
    expect((await http("/api/gate/approve", { ref, children: [child], actor: "ui" })).body.issue.status).toBe("in_review");
    expect(gate(id)).toMatchObject({ state: "changes_requested", resolvedBy: "pat" });
  }, 90_000);

  it("is left as it is while the person decides the stage, on the CLI, in a card and on the page", async () => {
    for (const [approve, back] of [
      [(ref: string) => cli("approve", ref, "--person"), (ref: string) => cli("request-changes", ref, "--person", "-m", "Again")],
      [(ref: string) => tool("approve_gate_from_view", { ref, view: "ticket_card" }), (ref: string) => tool("request_changes_from_view", { ref, comment: "Again", view: "ticket_card" })],
      [(ref: string) => http("/api/gate/approve", { ref, actor: "ui" }), (ref: string) => http("/api/gate/request-changes", { ref, actor: "ui", comment: "Again" })],
    ] as const) {
      const { id, ref } = await leftOver();
      expect((await back(ref)).refused).toBeNull();
      expect(last(id)).toMatchObject({ actor: "sam", outcome: "send_back", toStage: "build", detail: { person: expect.any(String) } });
      await work(id);
      expect((await approve(ref)).refused).toBeNull();
      expect(last(id)).toMatchObject({ actor: "sam", outcome: "pass", toStage: "finished" });
      expect(store.getIssue(id).status).toBe("done");
      expect(gate(id)).toMatchObject({ state: "changes_requested", resolvedBy: "pat" });
    }
  }, 90_000);
});

it("tells the tickets of other workspaces that waited on it, whichever way a person approves it", async () => {
  expect((await runCliAsync(["init", "--global", "harbour"], { STAPLE_HOME: home, STAPLE_AGENT: "bot" })).status).toBe(0);
  const harbour = resolveWorkspace({ ws: "harbour" }).store;
  try {
    for (const approve of [
      (ref: string) => cli("approve", ref, "--person"),
      (ref: string) => http("/api/gate/approve", { ref, actor: "ui" }),
      (ref: string) => http("/api/flow/record", { ref, outcome: "pass", person: true, stateVersion: ticketFlowState(store.db, store.getIssue(ref).id)!.flowStateVersion }),
    ]) {
      const { ref } = await atApproval();
      const waits = harbour.createIssue({ title: "Uses the report", allowDuplicate: true });
      const hub = Hub.open();
      try { hub.addCrossLink(ref, waits.identifier); } finally { hub.close(); }
      const told = () => harbour.db.prepare("SELECT COUNT(*) AS n FROM events WHERE issue_id = ? AND kind = 'cross_blockers_resolved'").get(waits.id);
      expect(told()).toEqual({ n: 0 });
      expect((await approve(ref)).refused).toBeNull();
      expect(told(), approve.toString()).toEqual({ n: 1 });
    }
  } finally {
    harbour.db.close();
  }
}, 90_000);

it("a claim in a flow that begins with a person says on each surface that it is none", async () => {
  const write = (action: string, command: Record<string, unknown>): any => writeFlows(store, { action, ...command }, SAM);
  const copy = write("duplicate", { flow: "staple-default" }).flow;
  const first = withStage("start", { outcomes: [path("pass", "approval")] }, twoRounds);
  const { revision } = write("draft", { flow: copy.id, stored: serializeFlow({ ...first, name: "Ask first" }), baseRevision: copy.revision }).flow;
  write("publish", { flow: copy.id, note: "First", baseRevision: revision, scope: "kind:spike" });
  const spike = () => store.createIssue({ title: "Try it", kind: "spike", allowDuplicate: true }).identifier;
  const why = expect.stringMatching(/waits at Approval on a decision by sam\. .* you do not hold it\. Pick a different task\.$/);
  expect((await cli("checkout", spike())).body).toMatchObject({ status: "in_review", checkoutAgent: null, waitsOnPerson: why });
  expect((await tool("checkout_task", { ref: spike() })).body).toMatchObject({ status: "in_review", checkoutAgent: null, waitsOnPerson: why });
  const ref = spike();
  const said = await runCliAsync(["checkout", ref, "--ws", WS], { STAPLE_HOME: home, STAPLE_AGENT: "bot" });
  expect(said.stdout).toMatch(new RegExp(`not claimed: .*${ref}[\\s\\S]*waits at Approval on a decision by sam`));
  expect(said.stdout).not.toMatch(/(^|\n)claimed/);
}, 60_000);

it("a parent's gate is answered as it was, by whoever answered it before", async () => {
  expect((await cli("approve", gated())).body.gate).toMatchObject({ state: "approved", resolvedBy: "bot" });
  expect((await tool("approve_task", { ref: gated() })).body.gate).toMatchObject({ state: "approved" });
  expect((await tool("request_changes", { ref: gated(), comment: "Again" })).body).toMatchObject({ status: "todo", gate: { state: "changes_requested" } });
  expect((await http("/api/gate/approve", { ref: gated(), actor: "ui" })).refused).toBeNull();
  // And under a person's name where they say so.
  expect((await cli("approve", gated(), "--person")).body.gate).toMatchObject({ state: "approved", resolvedBy: "sam" });
  const plain = store.createIssue({ title: "A leaf on no flow", kind: "spike", allowDuplicate: true }).identifier;
  expect((await cli("approve", plain)).refused!.message).toMatch(/has no gate to approve/);
}, 60_000);
