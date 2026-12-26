/**
 * The one place a status meets a flow (`core/flow-guard.ts`), driven from every road that writes one
 * or judges one: the CLI, MCP, HTTP, the stop hook and the run driver. Beside each ticket on a flow
 * there is one on none, for which nothing is different.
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
import { assertFlowSilent, flowSettles } from "../src/core/flow-guard.js";
import { stageHistory, ticketFlowState } from "../src/core/flow-records.js";
import { setTicketFlow } from "../src/core/flow-store.js";
import type { Flow, Stage } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { bindSession, stopHook, type HookVerdict } from "../src/core/run-hook.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { runCliAtAsync } from "./fixtures/characterize-support.js";
import { REPO_ROOT, cliEnvelope, mcpEnvelope, runCliAsync, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";
import { buildAndReview, path, stage } from "./flow-fixtures.js";

const WS = "orchard";
const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
let home: string;
let store: WorkspaceStore;
let ui: UiHandle;
let origin: string;
let mcp: McpHarness;

/** Build, a person, the end; and an end for what is dropped. Two outcomes of Build lead to the person. */
const lean: Flow = {
  ...buildAndReview, name: "Build and approve", fields: { roundCap: 2, escalationOwner: "sam", merge: "person" },
  stages: [
    buildAndReview.stages[0]!,
    { ...stage("agent", "build", {}, [path("pass", "approval", { name: "done" }), path("fail", "dropped", { name: "drop" })]), gates: ["worklog-current", "branch-set"].map((kind) => ({ kind, fields: {} })) },
    { ...stage("person", "approval", { owner: "sam" }, [path("pass", "finished"), path("send_back", "build")]), gates: [{ kind: "person-decision", fields: {} }] },
    stage("end", "finished", {}, []),
    stage("end", "dropped", { resolution: "cancelled" }, []),
  ],
};
const forked: Flow = { ...lean, name: "Two ways", stages: lean.stages.map((each) => (each.id === "build" ? { ...(each as Stage), outcomes: [path("pass", "approval", { name: "done" }), path("pass", "approval", { name: "quick" }), path("needs_info", "approval"), path("pass", "finished", { name: "ship" })] } : each)).filter(({ id }) => id !== "dropped") };

function publish(flow: Flow, scope: string): void {
  const write = (action: string, command: Record<string, unknown>): any => writeFlows(store, { action, ...command }, SAM);
  const made = write("duplicate", { flow: "staple-default" }).flow;
  const { revision } = write("draft", { flow: made.id, stored: serializeFlow(flow), baseRevision: made.revision }).flow;
  write("publish", { flow: made.id, note: "First", baseRevision: revision, scope });
}

/** One answer of any road: what it says, or the refusal. */
interface Answer { readonly refused: { code: string; message: string; detail?: any } | null; readonly body: any }
interface Road {
  readonly name: string;
  readonly write: (ref: string, status: string, actor: string, note?: string) => Promise<Answer>;
}
async function cli(actor: string, ...args: string[]): Promise<Answer & { exit: number | null }> {
  const result = await runCliAsync([...args, "--ws", WS, "--json"], { STAPLE_HOME: home, STAPLE_AGENT: actor });
  return result.status === 0 ? { refused: null, body: JSON.parse(result.stdout), exit: 0 } : { refused: cliEnvelope(result) as never, body: null, exit: result.status };
}
async function http(url: string, body: object): Promise<Answer> {
  const response = await fetch(`${origin}${url}`, { method: "POST", headers: { "content-type": "application/json", "x-staple-token": ui.token, origin }, body: JSON.stringify({ ws: WS, ...body }) });
  const answer = (await response.json()) as any;
  return response.ok ? { refused: null, body: answer } : { refused: answer, body: null };
}
const ROADS: readonly Road[] = [
  { name: "staple status", write: (ref, status, actor, note) => cli(actor, "status", ref, status, ...(note ? ["-m", note] : [])) },
  { name: "staple update", write: (ref, status, actor, note) => cli(actor, "update", ref, "--status", status, ...(note ? ["-m", note] : [])) },
  {
    name: "update_task", write: async (ref, status, actor, note) => {
      const result = await mcp.call("update_task", { ws: WS, ref, status, actor, comment: note });
      return result.isError ? { refused: mcpEnvelope(result) as never, body: null } : { refused: null, body: toolPayload(result) };
    },
  },
  { name: "POST /api/action", write: (ref, status, actor, note) => http("/api/action", { type: "status", ref, status, actor, comment: note }) },
  { name: "POST /api/issue/status", write: (ref, status, actor, note) => http("/api/issue/status", { ref, status, actor, comment: note }) },
  { name: "POST /api/issue/update", write: (ref, status, actor, note) => http("/api/issue/update", { ref, status, actor, comment: note, priority: "high" }) },
];

function ticket(kind: string, { branch = false, checkpoint = true } = {}): string {
  const { id, identifier } = store.createIssue({ title: `A ${kind}`, kind, allowDuplicate: true });
  store.checkoutIssue(id, "bot");
  if (checkpoint) writeCheckpoint(store, id, { done: "built", next: "ship it", filesTouched: "a.ts" }, "bot");
  if (branch) setTicketBranch(store, id, { branch: "feat/export" }, "bot");
  return identifier;
}
const lines = (ref: string) => stageHistory(store.db, store.getIssue(ref).id);
/** All of the ticket a refusal must leave alone, its history included. */
const whole = (ref: string) => JSON.stringify([store.db.prepare("SELECT * FROM issues WHERE identifier = ?").get(ref), lines(ref), store.listComments(ref)]);
const at = (ref: string) => ({ stage: ticketFlowState(store.db, store.getIssue(ref).id)!.flowStage, status: store.getIssue(ref).status, holder: store.getIssue(ref).checkoutAgent });

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-flow-guard-"));
  process.env.STAPLE_HOME = home;
  expect((await runCliAsync(["init", "--global", WS], { STAPLE_HOME: home, STAPLE_AGENT: "bot" })).status).toBe(0);
  expect((await runCliAsync(["config", "set", "humanName", "sam"], { STAPLE_HOME: home })).status).toBe(0);
  store = resolveWorkspace({ ws: WS }).store;
  publish(lean, "kind:bug");
  publish(forked, "kind:chore");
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

describe.each(ROADS)("a status its holder writes: $name", ({ write }) => {
  it("is held to the gates of the outcome it is, and is that outcome once they are met", async () => {
    const ref = ticket("bug");
    const { refused } = await write(ref, "in_review", "bot", "Ready");
    expect(refused).toMatchObject({ code: "validation", message: expect.stringContaining(`Staple refused done: 1 gate is not met. ${ref} stays at Build.\n  branch-set (missing): ${ref} names no branch. Record it: staple branch ${ref} <name>`) });
    expect(refused!.detail).toMatchObject({ refused: true, gates: [{ gate: "branch-set", state: "missing" }] });
    expect(at(ref)).toEqual({ stage: "build", status: "in_progress", holder: "bot" });
    expect(lines(ref).map(({ kind }) => kind)).toEqual(["enter", "refused"]);
    expect(store.listComments(ref)).toEqual([]);

    setTicketBranch(store, ref, { branch: "feat/export" }, "bot");
    const { body } = await write(ref, "in_review", "bot", "Ready");
    expect(body).toMatchObject({ identifier: ref, status: "in_review", flowOutcome: { outcome: "done", stage: { id: "approval" }, round: 1, cap: 2 } });
    expect(at(ref)).toEqual({ stage: "approval", status: "in_review", holder: null });
    expect(lines(ref).at(-1)).toMatchObject({ kind: "outcome", outcome: "done", toStage: "approval", actor: "bot", note: "Ready" });
    expect(store.listComments(ref).map(({ body }) => body)).toEqual(["Ready"]);

    // No agent takes the person's decision by a status, whoever it is, nor the ticket from where it waits on them.
    const before = whole(ref);
    for (const actor of ["bot", "someone"]) for (const status of ["done", "cancelled", "todo", "in_progress", "blocked"]) {
      expect((await write(ref, status, actor)).refused, `${actor} ${status}`).toMatchObject({ code: status === "in_progress" ? "gated" : "validation", message: expect.stringMatching(/waits at Approval on a decision by sam\. An agent cannot make it/) });
    }
    expect((await write(ref, "done", "someone")).refused!.message).toMatch(/\n {2}staple flow record \S+ pass --person {2}\(to Finished\)/);
    expect(whole(ref)).toBe(before);
  }, 60_000);

  it("is refused where no outcome leads there, or more than one does, naming what can be recorded", async () => {
    const ref = ticket("bug", { branch: true });
    expect((await write(ref, "done", "bot")).refused!.message).toBe(`${ref} is at Build in Build and approve v1, which says how it goes on: no outcome there leads to done. Record what came of Build:\n  staple flow record ${ref} done  (to Approval)\n  staple flow record ${ref} drop  (to Dropped)`);
    const other = ticket("chore", { branch: true });
    const { refused } = await write(other, "in_review", "bot");
    expect(refused!.message).toMatch(/: 2 outcomes lead to in_review\. Record what came of Build:\n.* done {2}\(to Approval\)\n.* quick {2}\(to Approval\)$/);
    expect(refused!.detail.outcomes).toEqual([{ name: "done", to: "approval", person: false }, { name: "quick", to: "approval", person: false }, { name: "needs_info", to: "approval", person: false }, { name: "ship", to: "finished", person: false }]);
    for (const each of [ref, other]) {
      expect(at(each)).toMatchObject({ stage: "build", holder: "bot" });
      expect(lines(each)).toHaveLength(1);
    }
    expect((await write(ref, "cancelled", "bot")).body).toMatchObject({ status: "cancelled", flowOutcome: { outcome: "drop", round: 1 } });
    expect((await write(other, "done", "bot")).body).toMatchObject({ status: "done", flowOutcome: { outcome: "ship" } });
  }, 60_000);

  it("is not got around by giving the claim back first, which puts it back and moves nothing", async () => {
    const ref = ticket("bug", { branch: true });
    expect((await write(ref, "todo", "bot")).body).toMatchObject({ status: "todo" });
    expect(lines(ref).map(({ kind }) => kind)).toEqual(["enter", "release"]);
    expect((await write(ref, "in_review", "bot")).refused!.message).toMatch(/Nobody holds \S+ Claim it first: staple checkout/);
    expect(at(ref)).toEqual({ stage: "build", status: "todo", holder: null });
  }, 60_000);

  it("does not hand on a ticket its flow has yet to take, by anybody, and can cancel one", async () => {
    const make = () => store.createIssue({ title: "Not begun", kind: "bug", allowDuplicate: true }).identifier;
    const ref = make();
    for (const status of ["in_review", "done"]) {
      expect((await write(ref, status, "someone")).refused, status).toMatchObject({ code: "validation", message: `${ref} follows Build and approve v1, which begins with a claim. Claim it first: staple checkout ${ref}` });
    }
    expect(at(ref)).toEqual({ stage: null, status: "backlog", holder: null });
    expect((await write(ref, "cancelled", "someone")).body).toMatchObject({ status: "cancelled" });
    // Cancelled, it was never begun either.
    expect((await write(ref, "done", "someone")).refused!.message).toMatch(/begins with a claim/);
    expect((await write(make(), "todo", "someone")).body).toMatchObject({ status: "todo" });
  }, 60_000);

  it("reopens a finished ticket and does nothing else to it", async () => {
    const ref = ticket("chore", { branch: true });
    expect((await write(ref, "done", "bot")).body).toMatchObject({ status: "done" });
    const before = whole(ref);
    for (const status of ["cancelled", "in_review"]) expect((await write(ref, status, "bot")).refused!.message, status).toBe(`${ref} is done. Reopen it and work it again: staple status ${ref} todo`);
    expect((await write(ref, "done", "bot")).body).toMatchObject({ status: "done" });
    expect(whole(ref).replace(/"(updated_at|completed_at|status_version)":[^,]*/g, "")).toBe(before.replace(/"(updated_at|completed_at|status_version)":[^,]*/g, ""));
    expect((await write(ref, "todo", "bot")).body).toMatchObject({ status: "todo" });
    expect(at(ref).stage).toBe("build");
  }, 60_000);

  it("is what it always was on a ticket that is on no flow", async () => {
    const ref = ticket("task");
    const { body } = await write(ref, "in_review", "bot", "Ready");
    expect(body).toMatchObject({ status: "in_review" });
    expect(JSON.stringify(body)).not.toMatch(/flow/i);
    expect((await write(ref, "done", "bot")).body).toMatchObject({ status: "done" });
    const dropped = ticket("task", { checkpoint: false });
    expect((await write(dropped, "cancelled", "bot")).body).toMatchObject({ status: "cancelled" });
    for (const each of [ref, dropped]) {
      expect(lines(each)).toEqual([]);
      expect(Object.values(ticketFlowState(store.db, store.getIssue(each).id)!)).toEqual(Array(6).fill(null));
    }
  }, 60_000);
});

it("the holder of a ticket on no flow is asked for its worklog where it always was", async () => {
  const asked = async (road: Road) => (await road.write(ticket("task", { checkpoint: false }), "in_review", "bot")).refused?.message ?? null;
  const [status, update, tool, ...pages] = await Promise.all(ROADS.map(asked));
  for (const message of [status, update, tool]) expect(message).toMatch(/^Checkpoint before you hand this on \(status in_review\)/);
  expect(pages).toEqual([null, null, null]);
}, 60_000);

it("keeps the status its writer named, where the workspace has more than one that will do", async () => {
  expect((await cli("sam", "statuses", "add", "shipped", "--category", "done")).refused).toBeNull();
  const ref = ticket("chore", { branch: true });
  expect((await cli("bot", "status", ref, "shipped")).body).toMatchObject({ status: "shipped", flowOutcome: { outcome: "ship", status: "shipped" } });
}, 60_000);

it("asks a holder for its worklog as a gate on a flow, with the line that says so", async () => {
  for (const { write } of ROADS) {
    const ref = ticket("bug", { branch: true, checkpoint: false });
    expect((await write(ref, "in_review", "bot")).refused!.message).toMatch(/^Staple refused done: 1 gate is not met[^]*worklog-current \(missing\)/);
    expect(lines(ref).at(-1)).toMatchObject({ kind: "refused" });
  }
}, 60_000);

it("a person says on the CLI that the status is theirs, and it stands past the flow", async () => {
  const ref = ticket("bug");
  expect((await cli("bot", "done", ref, "--person", "-m", "Not worth more")).body).toMatchObject({ status: "done" });
  expect(lines(ref).at(-1)).toMatchObject({ kind: "override", actor: "sam", detail: { person: "cli" } });
  const other = store.createIssue({ title: "Not begun", kind: "bug", allowDuplicate: true }).identifier;
  expect((await cli("bot", "status", other, "in_review", "--person")).body).toMatchObject({ status: "in_review" });
  expect((await cli("bot", "cancel", other, "--person")).body).toMatchObject({ status: "cancelled" });
}, 60_000);

it("a block at the round cap keeps who it waits on, whichever way an agent would change it", async () => {
  const ref = ticket("bug", { branch: true });
  const { id } = store.getIssue(ref);
  const sendBack = (allow = false) => recordOutcome(store, id, { outcome: "send_back", note: "Again", allowRound: allow }, SAM);
  const hand = () => recordOutcome(store, id, { outcome: "done" }, { actor: "bot" });
  await hand();
  await sendBack();
  store.checkoutIssue(id, "bot");
  writeCheckpoint(store, id, { done: "a", next: "b", filesTouched: "c" }, "bot");
  await hand();
  await sendBack();
  const before = whole(ref);
  const waits = expect.stringMatching(/is at its round cap and waits on sam/);
  expect((await cli("bot", "block", ref, "--owner", "bot", "--action", "nothing")).refused).toMatchObject({ message: waits });
  expect(mcpEnvelope(await mcp.call("update_task", { ws: WS, ref, unblock_owner: "bot", unblock_action: "nothing" }))).toMatchObject({ message: waits });
  expect(mcpEnvelope(await mcp.call("checkout_task", { ws: WS, ref }))).toMatchObject({ code: "gated", message: waits });
  expect((await cli("bot", "checkout", ref)).exit).toBe(9);
  for (const { write } of ROADS) expect((await write(ref, "todo", "bot")).refused).toMatchObject({ message: waits });
  expect(whole(ref)).toBe(before);
  // Sent back with the round it takes, in the one step.
  expect((await cli("bot", "flow", "record", ref, "send_back", "--allow-round", "--person", "-m", "Last one")).body).toMatchObject({ stage: { id: "build" }, round: 3, cap: 3, status: "todo" });
  expect((await cli("bot", "flow", "allow-round", ref, "--allow-round", "--person")).refused!.message).toMatch(/goes with staple flow record/);
}, 90_000);

it("a ticket begun before a flow applied to it is on none, and is finished as it always was", async () => {
  const ref = ticket("task");
  store.updateIssue(ref, { kind: "bug" }, "bot");
  expect((await cli("someone", "done", ref)).body).toMatchObject({ status: "done" });
  expect(lines(ref)).toEqual([]);
}, 60_000);

it("a ticket that waits on a person is claimed by no agent, by any road, and is still the person's to decide", async () => {
  const waiting = async (): Promise<string> => {
    const ref = ticket("bug", { branch: true });
    await recordOutcome(store, store.getIssue(ref).id, { outcome: "done" }, { actor: "bot" });
    return ref;
  };
  const refusedAsHeld = (ref: string) => ({ code: "gated", message: expect.stringContaining(`${ref} waits at Approval on a decision by sam. An agent cannot make it.`) });
  const ref = await waiting();
  const before = whole(ref);
  const tool = async (input: object) => mcpEnvelope(await mcp.call("checkout_task", { ws: WS, ref, actor: "other", ...input }));
  for (const input of [{}, { expected_statuses: ["in_review"] }, { override_reason: "In a hurry" }, { expected_statuses: ["in_review"], steal_if_idle_seconds: 0 }]) expect(await tool(input), JSON.stringify(input)).toMatchObject(refusedAsHeld(ref));
  for (const args of [["checkout", ref], ["checkout", ref, "--steal-if-stale", "0s"], ["checkout", ref, "--override", "-m", "In a hurry"], ["status", ref, "in_progress"], ["update", ref, "--status", "in_progress"]]) {
    expect(await cli("other", ...args), args.join(" ")).toMatchObject({ exit: 9, refused: refusedAsHeld(ref) });
  }
  expect(mcpEnvelope(await mcp.call("update_task", { ws: WS, ref, status: "in_progress", assignee: "other" }))).toMatchObject(refusedAsHeld(ref));
  expect((await http("/api/action", { type: "checkout", ref, actor: "other" })).refused).toMatchObject(refusedAsHeld(ref));
  expect(whole(ref)).toBe(before);

  // Put back in the queue by a person it still waits on them, and no pickup is handed it.
  expect((await cli("bot", "status", ref, "todo", "--person")).refused).toBeNull();
  expect((await cli("other", "checkout", ref)).exit).toBe(9);
  expect(store.queue().effectiveQueue().rows.find(({ identifier }) => identifier === ref)).toMatchObject({ eligibility: "unavailable", reason: refusedAsHeld(ref).message });
  expect((await cli("bot", "flow", "record", ref, "pass", "--person")).body).toMatchObject({ status: "done" });

  // Moved there under its holder, it is not taken over from them.
  const held = ticket("bug");
  const { id } = store.getIssue(held);
  const { flowStateVersion, ...place } = ticketFlowState(store.db, id)!;
  setTicketFlow(store, id, { ...place, flowStage: "approval" }, flowStateVersion, "sam");
  expect(await cli("other", "checkout", held, "--steal-if-stale", "0s")).toMatchObject({ exit: 9, refused: refusedAsHeld(held) });
  expect(at(held).holder).toBe("bot");
}, 90_000);

it("one a person finished on the page as it waited on them is worked again once it is reopened", async () => {
  const ref = ticket("bug", { branch: true });
  await recordOutcome(store, store.getIssue(ref).id, { outcome: "done" }, { actor: "bot" });
  for (const status of ["done", "todo"]) expect((await http("/api/action", { type: "status", ref, status })).refused).toBeNull();
  expect(at(ref)).toEqual({ stage: "build", status: "todo", holder: null });
  expect(lines(ref).at(-1)).toMatchObject({ kind: "override", stage: "approval", toStage: "build", round: 1 });
  expect((await cli("bot", "checkout", ref)).exit).toBe(0);
}, 60_000);

it("staple done and staple cancel are the same writes, and exit 2 when refused", async () => {
  const ref = ticket("bug", { checkpoint: false });
  expect(await cli("bot", "done", ref)).toMatchObject({ exit: 2, refused: { message: expect.stringContaining("no outcome there leads to done") } });
  expect(await cli("bot", "cancel", ref)).toMatchObject({ exit: 2, refused: { message: expect.stringContaining("worklog-current (missing)") } });
  writeCheckpoint(store, ref, { done: "a", next: "b", filesTouched: "c" }, "bot");
  setTicketBranch(store, ref, { branch: "feat/export" }, "bot");
  const said = await runCliAsync(["cancel", ref, "--ws", WS], { STAPLE_HOME: home, STAPLE_AGENT: "bot" });
  expect(said.stdout).toMatch(new RegExp(`${ref} +cancelled .*\\n +${ref} +drop · Build -> Dropped · round 1 of 2 · cancelled\\n$`));
}, 60_000);

it("a person who started a ticket on the page finishes it there, past its flow", async () => {
  const { identifier: ref } = store.createIssue({ title: "Dragged across", kind: "bug", assignee: "sam", allowDuplicate: true });
  for (const status of ["in_progress", "done"]) expect((await http("/api/action", { type: "status", ref, status })).refused).toBeNull();
  expect(lines(ref)).toMatchObject([{ kind: "enter" }, { kind: "override", actor: "ui", detail: { to: "done", person: "ui" } }]);
  // The same two writes that name an agent are work. So are they on the CLI, without --person.
  for (const write of [ROADS[0]!.write, ROADS[2]!.write, ROADS[3]!.write]) {
    const other = store.createIssue({ title: "Typed across", kind: "bug", assignee: "bot", allowDuplicate: true }).identifier;
    expect((await write(other, "in_progress", "bot")).refused).toBeNull();
    expect((await write(other, "done", "bot")).refused!.message).toMatch(/Nobody holds \S+ Claim it first/);
  }
  // Under a name of their own, the page says it is a person's.
  const named = ticket("bug");
  expect((await http("/api/action", { type: "status", ref: named, status: "done", actor: "bot" })).refused).not.toBeNull();
  expect((await http("/api/action", { type: "status", ref: named, status: "done", actor: "Kim", person: true })).body).toMatchObject({ status: "done" });
  expect(lines(named).at(-1)).toMatchObject({ kind: "override", actor: "Kim", detail: { person: "ui" } });
}, 60_000);

it("a batch of cancels leaves the row its flow speaks for, and says so", async () => {
  const [ref, plain] = [ticket("bug"), ticket("task")];
  const { body } = await http("/api/batch", { op: "cancel", items: [{ ref }, { ref: plain }], actor: "bot" });
  expect(body).toEqual({ changed: [plain], unchanged: [{ ref, reason: `${ref} is on a flow. Record its outcome by itself: staple flow record ${ref} <outcome>` }] });
  expect(() => assertFlowSilent(store, ref, "cancelled", { actor: "bot", person: { via: "ui" } })).not.toThrow();
  expect((await http("/api/batch", { op: "cancel", items: [{ ref }], actor: "sam", person: true })).body).toMatchObject({ changed: [ref] });
  expect(lines(ref).at(-1)).toMatchObject({ kind: "override", actor: "sam", detail: { person: "ui" } });
}, 60_000);

describe("recording by name", () => {
  it("answers the same on the CLI and over MCP", async () => {
    const [one, two] = [ticket("bug"), ticket("bug")];
    const tool = async (ref: string, input: object = {}) => mcp.call("record_flow_outcome", { ws: WS, ref, outcome: "done", ...input });
    const same = (value: unknown, ref: string) => JSON.parse(JSON.stringify(value).replaceAll(ref, "REF").replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "THEN"));
    const refusal = await cli("bot", "flow", "record", one, "done");
    expect(refusal.exit).toBe(2);
    expect(same(refusal.refused, one)).toEqual(same(mcpEnvelope(await tool(two)), two));
    for (const ref of [one, two]) setTicketBranch(store, ref, { branch: "feat/export" }, "bot");
    expect(mcpEnvelope(await tool(two, { state_version: 7 }))).toMatchObject({ code: "conflict" });
    const recorded = (await cli("bot", "flow", "record", one, "done", "-m", "Built")).body;
    expect(recorded).toMatchObject({ outcome: "done", path: { to: { id: "approval" } }, round: 1, cap: 2, status: "in_review", heldBy: null, gates: [{ gate: "worklog-current" }, { gate: "branch-set" }] });
    expect(same(recorded, one)).toEqual(same(toolPayload(await tool(two, { note: "Built" })), two));
    expect(same(lines(one).at(-1)!.gates, one)).toEqual(same(lines(two).at(-1)!.gates, two));

    // A person's stage: never over MCP, and on the CLI with --person alone.
    const agents = mcpEnvelope(await tool(two, { outcome: "pass" }));
    expect(agents.message).toMatch(/An agent cannot make it/);
    expect(same((await cli("bot", "flow", "record", one, "pass")).refused, one)).toEqual(same(agents, two));
    expect((await cli("bot", "flow", "record", one, "send_back", "--person", "-m", "Name the columns")).body).toMatchObject({ stage: { id: "build" }, round: 2, status: "todo" });
    expect(lines(one).at(-1)).toMatchObject({ actor: "sam", detail: { person: "cli" } });
  }, 60_000);

  it("prints the path, the round and the gates, and allows one more round at the cap", async () => {
    const said = async (...args: string[]) => {
      const result = await runCliAsync([...args, "--ws", WS], { STAPLE_HOME: home, STAPLE_AGENT: "bot" });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout;
    };
    const ref = ticket("bug", { branch: true });
    expect(await said("flow", "record", ref, "done")).toMatch(new RegExp(`^${ref}  done · Build -> Approval · round 1 of 2 · in_review\n  met           worklog-current · .*\n  met           branch-set · The branch is feat/export\\.\n$`));
    await said("flow", "record", ref, "send_back", "--person", "-m", "Again");
    store.checkoutIssue(ref, "bot");
    writeCheckpoint(store, ref, { done: "a", next: "b", filesTouched: "c" }, "bot");
    await said("flow", "record", ref, "done");
    expect(await said("flow", "record", ref, "send_back", "--person", "-m", "And again")).toMatch(new RegExp(`^${ref}  send_back · stays at Approval · round 2 of 2 · blocked\n  the round cap is reached, so it waits on sam\n`));
    expect((await cli("bot", "flow", "allow-round", ref)).refused!.message).toMatch(/^Only a person allows another round/);
    expect(await said("flow", "allow-round", ref, "--person")).toBe(`${ref}  one more round · Build · round 3 of 3 · todo\n`);
    const history = await said("flow", "show", ref);
    expect(history).toMatch(/ outcome · done · build -> approval · round 1 · bot\n/);
    expect(history).toMatch(/ cap · send_back · approval · round 2 · sam · And again\n/);
    for (const verb of ["record", "allow-round"]) expect(await said("flow", verb, "-h")).toMatch(/^staple flow record <ref> <outcome>[^]*\nstaple flow allow-round <ref>/);
    expect(await said("flow", "--help")).toContain("staple flow record <ref> <outcome>");
    expect((await cli("bot", "flow", "nothing")).refused!.message).toMatch(/move, record, allow-round, review, evidence, finding/);
    expect((await cli("bot", "flow", "record", ref)).refused!.message).toMatch(/needs a ticket and an outcome/);
    expect((await cli("bot", "flow", "allow-round", ref, "extra", "--person")).refused!.message).toMatch(/takes fewer words/);
  }, 90_000);
});

describe("a run", () => {
  /** An epic with one ticket in it, and its run. */
  function begin(kind: string) {
    const epic = store.createIssue({ title: "Epic", kind: "epic", allowDuplicate: true });
    const { id, identifier: ref } = store.createIssue({ title: "In a run", kind, parent: epic.identifier, allowDuplicate: true });
    return { epic: epic.identifier, id, ref };
  }

  describe("in a session with the stop hook", () => {
    let session = 0;
    function bound(kind: string) {
      const begun = begin(kind);
      const actor = `hook-${(session += 1)}`;
      const run = store.runs().start({ scope: begun.epic, actor });
      bindSession({ store, run, provider: "claude", session: actor });
      const stop = (): HookVerdict => stopHook({
        provider: "claude", event: { session: actor, cwd: home, continuing: false, subagent: false }, limits: { maxRepeats: 2, maxBlocks: 20 }, env: {}, open: () => ({ store, runs: store.runs() }),
      });
      expect(stop()).toMatchObject({ action: "block", why: "take", ref: begun.ref });
      return { ...begun, actor, stop, run: run.id };
    }

    it("is held to the outcomes of its ticket's flow, and to no review the flow does not ask for", async () => {
      const { ref, actor, stop, run } = bound("bug");
      expect(stop()).toMatchObject({ why: "unfinished", reason: expect.stringMatching(new RegExp(`It is on a flow[\\s\\S]*staple flow record ${ref} done {2}\\(to Approval\\)`)) });
      writeCheckpoint(store, ref, { done: "a", next: "b", filesTouched: "c" }, actor);
      setTicketBranch(store, ref, { branch: "feat/export" }, actor);
      expect((await cli(actor, "status", ref, "in_review")).body.flowOutcome).toMatchObject({ outcome: "done" });
      expect(stop()).toMatchObject({ action: "allow" });
      expect(store.runs().get(run).tickets).toMatchObject([{ identifier: ref, outcome: "done" }]);
    }, 60_000);

    it("is told of a ticket somebody finished past its flow, and not let on with it", () => {
      const { ref, stop } = bound("bug");
      store.updateIssue(ref, { status: "in_review" }, "someone");
      expect(stop()).toMatchObject({ action: "block", why: "past_flow", reason: expect.stringContaining(`${ref} is in_review by a status someone wrote past its flow`) });
    });

    it("is let on with a ticket a person finished on the page, after its own outcome or before any", async () => {
      for (const own of [true, false]) {
        const { ref, id, actor, stop, run } = bound("bug");
        if (own) {
          writeCheckpoint(store, ref, { done: "a", next: "b", filesTouched: "c" }, actor);
          setTicketBranch(store, ref, { branch: "feat/export" }, actor);
          await recordOutcome(store, id, { outcome: "done" }, { actor });
        }
        expect((await http("/api/action", { type: "status", ref, status: "done" })).refused).toBeNull();
        expect(flowSettles(store, id, actor, "2000")).toMatchObject({ past: null });
        expect(stop()).toMatchObject({ action: "allow" });
        expect(store.runs().get(run).tickets).toMatchObject([{ identifier: ref, outcome: "done" }]);
      }
    }, 60_000);

    it("counts a status past the flow from when the ticket was taken, and until somebody works it again", () => {
      const { ref, id, actor } = bound("bug");
      store.updateIssue(ref, { status: "in_review" }, "someone");
      expect(flowSettles(store, id, actor, "2000")!.past).toMatch(/by a status someone wrote past its flow/);
      expect(flowSettles(store, id, actor, "2999")!.past).toBeNull();
      store.checkoutIssue(id, actor, ["in_review"]);
      expect(flowSettles(store, id, actor, "2000")!.past).toBeNull();
      expect(flowSettles(store, store.getIssue(ticket("task")).id, actor, "2000")).toBeNull();
    });

    it("asks for the review and the worklog where there is no flow", () => {
      const { ref, actor, stop } = bound("task");
      expect(stop()).toMatchObject({ why: "unfinished", reason: expect.stringContaining(`staple status ${ref} in_review`) });
      expect(stop()).toMatchObject({ reason: expect.not.stringMatching(/on a flow/) });
      store.updateIssue(ref, { status: "in_review" }, actor);
      expect(stop()).toMatchObject({ why: "no_review" });
      store.addComment(ref, "review: nothing found", actor, "agent");
      expect(stop()).toMatchObject({ why: "no_worklog" });
    });
  });

  describe("driven headless", () => {
    const FAKE = join(REPO_ROOT, "test/fixtures/run-drive/fake-agent.mjs");
    async function drive(kind: string, mode: string, prepare: (id: string) => void = () => {}) {
      const { epic, id, ref } = begin(kind);
      prepare(id);
      const actor = `drive-${ref.toLowerCase()}`;
      // In the scratch home: a session writes its files where it runs.
      const result = await runCliAtAsync(home, ["run", "drive", "--scope", epic, "--max-tickets", "1", "--agent", "custom", "--command", `${process.execPath} ${FAKE} ${mode} {ref} {brief_file}`, "--poll", "0.2", "--json", "--ws", WS], { STAPLE_HOME: home, HOME: home, STAPLE_AGENT: actor }, 60_000);
      expect(result.status, result.stderr).toBe(0);
      const ended = result.stdout.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line)).find(({ event }) => event === "session_ended");
      return { ref, outcome: ended.outcome, reason: ended.reason ?? null };
    }
    const branch = (id: string) => setTicketBranch(store, id, { branch: "feat/export" }, "sam");

    it("counts the outcome its session recorded, by the status its brief names", async () => {
      const { ref, outcome } = await drive("bug", "review", branch);
      expect(outcome).toBeNull();
      expect(at(ref)).toEqual({ stage: "approval", status: "in_review", holder: null });
    }, 90_000);

    it("needs no review where the flow asks for none, and still does on no flow", async () => {
      expect((await drive("bug", "unreviewed", branch)).outcome).toBeNull();
      expect(await drive("task", "unreviewed")).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/^no_review/) });
    }, 90_000);

    it("fails a session a gate refused, one that left its ticket held, and one that used another name", async () => {
      const refused = await drive("bug", "review");
      expect(refused).toMatchObject({ outcome: "failed", reason: "session exited 2" });
      expect(lines(refused.ref).map(({ kind }) => kind).slice(0, 3)).toEqual(["enter", "refused", "release"]);
      expect(await drive("bug", "idle")).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/still held\. Its flow goes on by an outcome: staple flow record \S+ done/) });
      // Under another name, which gets it no further.
      expect(await drive("bug", "uncheckpointed", branch)).toMatchObject({ outcome: "failed", reason: "session exited 2" });
    }, 120_000);
  });
});
