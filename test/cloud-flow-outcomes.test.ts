/**
 * An outcome across devices: the place, the status it leads to and its line of history land together,
 * on a device that replays the log, one that joins from a snapshot, the service and the tail fold,
 * whichever device's operations land first (`design/sync.md`, "Flows").
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { workspaceAttention } from "../src/core/attention.js";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { foldOperations } from "../src/core/cloud/tail-fold.js";
import type { RemoteOperation, SnapshotEntity } from "../src/core/cloud/wire.js";
import { readFlows, writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { flowProposals, stageHistory, ticketFlowState } from "../src/core/flow-records.js";
import { allowRound, recordOutcome } from "../src/core/flow-outcomes.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { judgeAgain, type StageEvaluation } from "../src/core/stage-gates.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { differences, stateOf } from "./fixtures/synchronized-state.js";
import { ENDPOINT, Fleet, type Machine } from "./fixtures/sync-machines.js";
import { buildAndReview } from "./flow-fixtures.js";

let fleet: Fleet | undefined;
afterEach(() => {
  fleet?.close();
  fleet = undefined;
});

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
const flow: Flow = { ...buildAndReview, fields: { ...buildAndReview.fields, roundCap: 1 } };

/** Two devices that hold a ticket claimed at Build, and its worklog. */
async function twoDevices() {
  const repo = randomUUID();
  const server = new FakeSyncServer({ repositoryId: repo });
  fleet = new Fleet(server, repo);
  const a = fleet.machine("a");
  a.use();
  const id = (writeFlows(a.store, { action: "duplicate", flow: "staple-default" }, SAM) as any).flow.id as string;
  const revision = () => (readFlows(a.store, { action: "show", flow: id }) as { revision: string }).revision;
  writeFlows(a.store, { action: "draft", flow: id, stored: serializeFlow(flow), baseRevision: revision() }, SAM);
  writeFlows(a.store, { action: "publish", flow: id, note: "First", baseRevision: revision(), scope: "workspace" }, SAM);
  const ticket = a.store.createIssue({ title: "Export the report" }).id;
  a.store.checkoutIssue(ticket, "bot");
  writeCheckpoint(a.store, ticket, { done: "built", next: "ship it", filesTouched: "a.ts" }, "bot");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  return { repo, server, a, b, ticket };
}
const record = (machine: Machine, ticket: string, outcome: string, by: FlowActor = { actor: "bot" }, note?: string) => {
  machine.use();
  return recordOutcome(machine.store, ticket, { outcome, note }, by);
};
async function sync(...machines: Machine[]): Promise<void> {
  for (const machine of machines) await machine.sync();
}
const place = (machine: Machine, ticket: string) => ticketFlowState(machine.db, ticket)!;
const held = (machine: Machine, ticket: string) => {
  const { status, checkoutAgent, unblockOwner, completedAt } = machine.store.getIssue(ticket);
  return { status, checkoutAgent, unblockOwner, completedAt };
};
const outcomes = (machine: Machine, ticket: string) => stageHistory(machine.db, ticket).map(({ kind, outcome, toStage, actor }) => [kind, outcome, toStage, actor].join(" "));

async function expectConverged(server: FakeSyncServer, repo: string, ticket: string, ...machines: Machine[]): Promise<Machine> {
  const fresh = fleet!.machine(`fresh-${randomUUID().slice(0, 4)}`);
  await fresh.sync();
  const [first, ...others] = machines;
  for (const machine of [...others, fresh]) {
    expect(differences(machine.label, stateOf(first!.db), stateOf(machine.db)).filter((line) => /flow/.test(line)), machine.label).toEqual([]);
    expect(held(machine, ticket), machine.label).toEqual(held(first!, ticket));
    expect(stageHistory(machine.db, ticket)).toEqual(stageHistory(first!.db, ticket));
  }
  const response = await server.fetch(`${ENDPOINT}/v1/repos/${repo}/snapshot`, { headers: { authorization: `Bearer token-${first!.deviceId}`, "staple-protocol": "7" } });
  const service = ((await response.json()) as { entities: SnapshotEntity[] }).entities;
  const tail = foldOperations(server.ops.map((op) => ({ ...op, serverTs: 0 }) as unknown as RemoteOperation));
  for (const folded of [service, tail]) {
    expect(folded.find(({ entityId }) => entityId === ticket)!.state).toMatchObject({ ...place(first!, ticket), status: held(first!, ticket).status });
    expect(folded.filter(({ entity }) => entity === "flowStage").map(({ entityId }) => entityId).sort()).toEqual(stageHistory(first!.db, ticket).map(({ id }) => id).sort());
  }
  return fresh;
}

it("an outcome is one operation of the ticket and one line, and is read with its facts anywhere", async () => {
  const { server, repo, a, b, ticket } = await twoDevices();
  const before = server.ops.length;
  await record(a, ticket, "done", undefined, "Built");
  await record(a, ticket, "pass");
  await sync(a, b);
  const sent = server.ops.slice(before).filter(({ entityId, entity }) => entityId === ticket && entity === "issue");
  expect(sent.map(({ payload }) => [(payload as any).flowStage, (payload as any).flowStatus, (payload as any).status])).toEqual([["checks", "in_progress", undefined], ["approval", "in_review", "in_review"]]);
  const fresh = await expectConverged(server, repo, ticket, a, b);
  expect(held(fresh, ticket)).toMatchObject({ status: "in_review", checkoutAgent: null });
  const { gates } = stageHistory(fresh.db, ticket)[1]! as unknown as StageEvaluation;
  expect(judgeAgain({ ref: "APP-1", stageName: "Build", round: 1, gates })).toMatchObject([{ gate: "worklog-current", state: "met" }]);
  // The other device goes on from there.
  await record(b, ticket, "pass", SAM);
  await sync(b, a);
  await expectConverged(server, repo, ticket, a, b);
  expect(held(a, ticket)).toMatchObject({ status: "done", completedAt: expect.any(String) });
  expect([...listConflicts(a.db), ...listConflicts(b.db)]).toEqual([]);
}, 60_000);

it("a refusal reaches every device as a line and changes nothing of the ticket there", async () => {
  const { server, repo, a, b, ticket } = await twoDevices();
  a.use();
  a.store.setSetting("flows.floor", { agent: ["branch-set"] }, "sam", { via: "cli" });
  await sync(a, b);
  const before = [place(b, ticket), held(b, ticket)];
  await expect(record(a, ticket, "done")).rejects.toThrow(/branch-set \(missing\)/);
  await sync(a, b);
  await expectConverged(server, repo, ticket, a, b);
  expect([place(b, ticket), held(b, ticket)]).toEqual(before);
  expect(stageHistory(b.db, ticket).at(-1)).toMatchObject({ kind: "refused", outcome: "done", toStage: "checks", gates: [{ gate: "worklog-current", state: "met" }, { gate: "branch-set", state: "missing", floor: true }] });
}, 60_000);

it("a block at the cap, and the round a person allows on another device, reach every one", async () => {
  const { server, repo, a, b, ticket } = await twoDevices();
  await record(a, ticket, "done");
  await record(a, ticket, "fail");
  await sync(a, b);
  expect(held(b, ticket)).toMatchObject({ status: "blocked", unblockOwner: "sam" });
  b.use();
  allowRound(b.store, ticket, SAM);
  await sync(b, a);
  const fresh = await expectConverged(server, repo, ticket, a, b);
  expect(place(fresh, ticket)).toMatchObject({ flowStage: "build", flowRound: 2, flowCapExtra: 1 });
  expect(held(fresh, ticket)).toMatchObject({ status: "todo", unblockOwner: null });
  expect(outcomes(fresh, ticket)).toEqual(["enter   bot", "outcome done checks bot", "cap fail  bot", "cap  build sam"]);
}, 60_000);

it.each(["a", "b"] as const)("a status contested on a ticket on a flow is a person's to settle, and one on no flow is anybody's (%s first)", async (first) => {
  const { a, b, ticket } = await twoDevices();
  a.use();
  const plain = a.store.createIssue({ title: "On no flow", kind: "epic" }).id;
  await record(a, ticket, "done");
  await sync(a, b);
  for (const id of [ticket, plain]) for (const [machine, status] of [[a, "cancelled"], [b, "done"]] as const) {
    machine.use();
    machine.store.updateIssue(id, { status }, "sam");
  }
  await sync(...(first === "a" ? [a, b, a] : [b, a, b]));
  const held = listConflicts(b.db).filter(({ field }) => field === "status");
  expect(held.map(({ entityId }) => entityId).sort()).toEqual([ticket, plain].sort());
  b.use();
  const settle = (id: string, person?: { via: string }) => resolveConflict(b.db, { id: held.find(({ entityId }) => entityId === id)!.id, choice: "local", actor: "bot", person });
  expect(() => settle(ticket)).toThrow(/^Only a person can settle where a ticket on a flow stands: .*--person/);
  expect(settle(plain).changed).toBe(true);
  expect(settle(ticket, { via: "cli" }).changed).toBe(true);
}, 60_000);

it.each(["a", "b"] as const)("a finished ticket reopened on one device is at the stage it is worked from on every one (%s first)", async (first) => {
  const { server, repo, a, b, ticket } = await twoDevices();
  await record(a, ticket, "done");
  await record(a, ticket, "pass");
  await record(a, ticket, "pass", SAM);
  await sync(a, b);
  b.use();
  b.store.updateIssue(ticket, { status: "todo" }, "sam");
  a.use();
  a.store.updateIssue(ticket, { priority: "high" }, "sam");
  await sync(...(first === "a" ? [a, b, a] : [b, a, b]));
  const fresh = await expectConverged(server, repo, ticket, a, b);
  expect(place(fresh, ticket)).toMatchObject({ flowStage: "checks", flowRound: 1 });
  expect(held(fresh, ticket).status).toBe("todo");
}, 60_000);

describe.each(["a", "b"] as const)("two devices that record different outcomes apart, %s landing first", (first) => {
  it("hold one conflict on the place, both lines, and the pair a person picks", async () => {
    const { server, repo, a, b, ticket } = await twoDevices();
    await record(a, ticket, "done");
    await sync(a, b);
    // One finishes the check and hands the ticket to a person; the other sends it back at the cap, and blocks it.
    await record(a, ticket, "pass");
    await record(b, ticket, "fail");
    await sync(...(first === "a" ? [a, b, a] : [b, a, b]));
    expect(outcomes(a, ticket).slice(2).sort()).toEqual(["cap fail  bot", "outcome pass approval bot"]);
    expect(outcomes(b, ticket).sort()).toEqual(outcomes(a, ticket).sort());

    for (const [machine, pair] of [[a, ["approval", "in_review"]], [b, ["checks", "blocked"]]] as const) {
      expect(listConflicts(machine.db).map(({ field }) => field), machine.label).toContain("flow");
      expect([place(machine, ticket).flowStage, held(machine, ticket).status], machine.label).toEqual(pair);
    }
    a.use();
    resolveConflict(a.db, { id: listConflicts(a.db).find(({ field }) => field === "flow")!.id, choice: "local", actor: "sam", person: { via: "cli" } });
    await sync(a, b, a);
    const fresh = await expectConverged(server, repo, ticket, a, b);
    expect([place(fresh, ticket).flowStage, held(fresh, ticket).status]).toEqual(["approval", "in_review"]);
  }, 60_000);

  it("keep the block at the cap from agents when a person settles on it", async () => {
    const { server, repo, a, b, ticket } = await twoDevices();
    await record(a, ticket, "done");
    await sync(a, b);
    await record(a, ticket, "pass");
    await record(b, ticket, "fail");
    await sync(...(first === "a" ? [a, b, a] : [b, a, b]));
    b.use();
    resolveConflict(b.db, { id: listConflicts(b.db).find(({ field }) => field === "flow")!.id, choice: "local", actor: "sam", person: { via: "cli" } });
    await sync(b, a, b);
    const fresh = await expectConverged(server, repo, ticket, a, b);
    for (const machine of [a, b, fresh]) {
      machine.use();
      expect([place(machine, ticket).flowStage, held(machine, ticket).status], machine.label).toEqual(["checks", "blocked"]);
      expect(() => machine.store.checkoutIssue(ticket, "bot"), machine.label).toThrow(/is at its round cap/);
    }
    a.use();
    expect(allowRound(a.store, ticket, SAM)).toMatchObject({ stage: { id: "build" }, round: 2, status: "todo" });
  }, 60_000);

  it("to different stages hold one conflict on the place, and the pair a person picks", async () => {
    const { server, repo, a, b, ticket } = await twoDevices();
    a.use();
    a.store.updateIssue(ticket, { labels: ["security"] }, "bot");
    await sync(a, b);
    b.use();
    b.store.updateIssue(ticket, { labels: [] }, "bot");
    await record(a, ticket, "done");
    await record(b, ticket, "done");
    await record(b, ticket, "pass");
    await sync(...(first === "a" ? [a, b, a] : [b, a, b]));
    for (const [machine, stage, status] of [[a, "security", "in_progress"], [b, "approval", "in_review"]] as const) {
      expect(listConflicts(machine.db).map(({ field }) => field), machine.label).toContain("flow");
      expect([place(machine, ticket).flowStage, held(machine, ticket).status], machine.label).toEqual([stage, status]);
      expect(outcomes(machine, ticket).sort(), machine.label).toEqual(["enter   bot", "outcome done checks bot", "outcome done security bot", "outcome pass approval bot"]);
    }
    b.use();
    resolveConflict(b.db, { id: listConflicts(b.db).find(({ field }) => field === "flow")!.id, choice: "local", actor: "sam", person: { via: "cli" } });
    await sync(b, a, b);
    const fresh = await expectConverged(server, repo, ticket, a, b);
    expect([place(fresh, ticket).flowStage, held(fresh, ticket).status]).toEqual(["approval", "in_review"]);
    for (const machine of [a, b, fresh]) {
      expect(machine.store.getIssue(ticket), machine.label).toMatchObject({ checkoutAgent: null, checkoutAt: null });
    }
    // Going on from the place a person picked, on the device that had lost.
    await record(a, ticket, "pass", SAM);
    await sync(a, b);
    expect(held(b, ticket).status).toBe("done");
  }, 60_000);
});

describe.each(["a", "b"] as const)("what a flow leaves to a person, answered on one device while the agent works on another, %s landing first", (first) => {
  const listed = (machine: Machine) => {
    machine.use();
    return workspaceAttention(machine.store, "repo").map(({ key, detail, stage }) => ({ key, detail, stage }));
  };
  const order = (a: Machine, b: Machine) => (first === "a" ? [a, b, a] : [b, a, b]);

  it("is one row on every device, gone once it is answered, and the same new one when the ticket is back", async () => {
    const { server, repo, a, b, ticket } = await twoDevices();
    await record(a, ticket, "done");
    await record(a, ticket, "pass");
    await sync(a, b);
    const [reached] = listed(a);
    expect(reached!.key).toContain(`/stage_reached/${ticket}@`);
    expect(listed(b)).toEqual([reached]);

    // The agent writes on the ticket while the person sends it back.
    b.use();
    await recordOutcome(b.store, ticket, { outcome: "send_back", note: "Name the columns", allowRound: true }, SAM);
    a.use();
    a.store.addComment(ticket, "The numbers are in the sheet", "bot", "agent");
    a.store.updateIssue(ticket, { priority: "high" }, "bot");
    await sync(...order(a, b));
    await expectConverged(server, repo, ticket, a, b);
    expect(held(a, ticket)).toMatchObject({ status: "todo", checkoutAgent: null });
    expect([listed(a), listed(b)]).toEqual([[], []]);

    a.use();
    a.store.checkoutIssue(ticket, "bot");
    writeCheckpoint(a.store, ticket, { done: "named", next: "ship it", filesTouched: "a.ts" }, "bot");
    await record(a, ticket, "done");
    await record(a, ticket, "pass");
    await sync(a, b);
    const fresh = await expectConverged(server, repo, ticket, a, b);
    const [again] = listed(a);
    expect(again!.key).not.toBe(reached!.key);
    expect([listed(b), listed(fresh)]).toEqual([[again], [again]]);
    expect([...listConflicts(a.db), ...listConflicts(b.db)]).toEqual([]);
  }, 60_000);

  it("a dismissed proposal is off the list of every device, with who dismissed it and why", async () => {
    const { a, b, ticket } = await twoDevices();
    a.use();
    const flowId = place(a, ticket).flowId!;
    const { proposal } = writeFlows(a.store, { action: "propose", flow: flowId, stored: serializeFlow({ ...flow, name: "Second" }), note: "A better name" }, { actor: "claude" }) as any;
    await sync(a, b);
    expect(listed(b)).toEqual(listed(a));
    expect(listed(b)[0]!.key).toBe(`repo/flow_proposal/${proposal.id}`);
    b.use();
    writeFlows(b.store, { action: "dismiss", flow: flowId, proposal: proposal.id, note: "Not now" }, SAM);
    await record(a, ticket, "done");
    await sync(...order(a, b));
    expect([listed(a), listed(b)]).toEqual([[], []]);
    expect(flowProposals(a.db, flowId)[0]!.decision).toMatchObject({ state: "dismissed", by: "sam", note: "Not now" });
  }, 60_000);
});
