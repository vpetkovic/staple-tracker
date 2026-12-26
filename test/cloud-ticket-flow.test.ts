/**
 * A ticket's place in its flow and what happened to it there, across devices: whichever device's
 * operations land first, every device, one that joins from a snapshot, the service's fold and the
 * tail fold hold the same place, status and history (`design/sync.md`, "Flows").
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { foldOperations } from "../src/core/cloud/tail-fold.js";
import type { RemoteOperation, SnapshotEntity } from "../src/core/cloud/wire.js";
import { readFlows, writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { flowVersions, stageHistory, ticketFlowState } from "../src/core/flow-records.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { evaluateStageGates } from "../src/core/stage-gates.js";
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
/** Two versions of a flow, the second without the first one's Build stage. */
const rebuilt: Flow = JSON.parse(JSON.stringify({ ...buildAndReview, name: "Make and review" }).replaceAll('"build"', '"make"').replaceAll('"Build"', '"Make"')) as Flow;

function write(machine: Machine, action: string, command: Record<string, unknown>): any {
  machine.use();
  return writeFlows(machine.store, { action, ...command }, SAM);
}
const read = (machine: Machine, action: string, command: Record<string, unknown>): any => readFlows(machine.store, { action, ...command });
async function sync(...machines: Machine[]): Promise<void> {
  for (const machine of machines) await machine.sync();
}

function publish(machine: Machine, flow: string, next: Flow, more: Record<string, unknown> = {}) {
  write(machine, "draft", { flow, stored: serializeFlow(next), baseRevision: read(machine, "show", { flow }).revision });
  return write(machine, "publish", { flow, note: "Next", baseRevision: read(machine, "show", { flow }).revision, ...more });
}

/** Two devices, one published flow on the workspace, and a ticket claimed at its first stage. */
async function twoDevices() {
  const repo = randomUUID();
  const server = new FakeSyncServer({ repositoryId: repo });
  fleet = new Fleet(server, repo);
  const a = fleet.machine("a");
  const flow = write(a, "duplicate", { flow: "staple-default" }).flow.id as string;
  publish(a, flow, buildAndReview, { scope: "workspace" });
  const ticket = a.store.createIssue({ title: "Export the report" });
  a.store.checkoutIssue(ticket.id, "bot");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  return { repo, server, a, b, flow, ticket: ticket.id, ref: ticket.identifier };
}

const place = (machine: Machine, ticket: string) => ticketFlowState(machine.db, ticket)!;
const status = (machine: Machine, ticket: string) => machine.store.getIssue(ticket).status;

async function expectConverged(server: FakeSyncServer, repo: string, ticket: string, ...machines: Machine[]): Promise<Machine> {
  const fresh = fleet!.machine(`fresh-${randomUUID().slice(0, 4)}`);
  await fresh.sync();
  const [first, ...others] = machines;
  for (const machine of [...others, fresh]) {
    expect(differences(machine.label, stateOf(first!.db), stateOf(machine.db)).filter((line) => /flow/.test(line)), machine.label).toEqual([]);
    expect(status(machine, ticket), machine.label).toBe(status(first!, ticket));
  }
  const response = await server.fetch(`${ENDPOINT}/v1/repos/${repo}/snapshot`, { headers: { authorization: `Bearer token-${first!.deviceId}`, "staple-protocol": "7" } });
  const service = ((await response.json()) as { entities: SnapshotEntity[] }).entities;
  const tail = foldOperations(server.ops.map((op) => ({ ...op, serverTs: 0 }) as unknown as RemoteOperation));
  for (const folded of [service, tail]) {
    expect(folded.find(({ entityId }) => entityId === ticket)!.state).toMatchObject({ ...place(first!, ticket), status: status(first!, ticket) });
    expect(folded.filter(({ entity }) => entity === "flowStage").map(({ entityId }) => entityId).sort()).toEqual(stageHistory(first!.db, ticket).map(({ id }) => id).sort());
  }
  return fresh;
}

type Step = (machine: Machine, ticket: string) => unknown;
const LIFE: Array<[string, Step, string[]]> = [
  ["a release", (m, t) => m.store.releaseIssue(t, "bot"), ["enter", "release"]],
  ["a steal", (m, t) => m.store.checkoutIssue(t, "thief", undefined, { stealIfIdleSeconds: 0 }), ["enter", "release", "claim"]],
  ["the holder blocking it", (m, t) => m.store.updateIssue(t, { status: "blocked" }, "bot"), ["enter", "release"]],
  ["a dependency", (m, t) => m.store.setBlockedBy(t, [m.store.createIssue({ title: "First" }).id], "sam"), ["enter"]],
  ["a cancel", (m, t) => m.store.updateIssue(t, { status: "cancelled" }, "sam"), ["enter", "override"]],
  ["a cancel, a reopen and a new claim", (m, t) => {
    m.store.updateIssue(t, { status: "cancelled" }, "sam");
    m.store.updateIssue(t, { status: "todo" }, "sam");
    m.store.checkoutIssue(t, "other");
  }, ["enter", "override", "override", "claim"]],
  ["a new parent", (m, t) => m.store.updateIssue(t, { parent: m.store.createIssue({ title: "Epic", kind: "epic" }).id }, "sam"), ["enter"]],
  ["another task type", (m, t) => m.store.updateIssue(t, { kind: "bug" }, "sam"), ["enter"]],
  ["a person finishing it past the flow", (m, t) => m.store.updateIssue(t, { status: "done" }, "sam"), ["enter", "override"]],
];

describe("what happens to a ticket on a flow", () => {
  for (const [what, step, kinds] of LIFE) {
    it(`reaches every device with its place kept: ${what}`, async () => {
      const { server, repo, a, b, ticket } = await twoDevices();
      const before = place(a, ticket);
      // The other device writes at the same time, and its operations land first.
      b.use();
      b.store.updateIssue(ticket, { priority: "high" }, "sam");
      a.use();
      step(a, ticket);
      await sync(b, a, b, a);
      await expectConverged(server, repo, ticket, a, b);
      for (const machine of [a, b]) {
        expect(place(machine, ticket)).toEqual(before);
        expect(stageHistory(machine.db, ticket).map(({ kind }) => kind)).toEqual(kinds);
        expect(listConflicts(machine.db).filter(({ field }) => field === "flow")).toEqual([]);
      }
    }, 60_000);
  }

  it("reaches every device with a ticket born under way, in the create itself", async () => {
    const { server, a, b } = await twoDevices();
    a.use();
    const { id } = a.store.createIssue({ title: "Born under way", status: "in_progress", assignee: "bot", createdBy: "sam" });
    await sync(a, b);
    expect(server.ops.filter(({ entityId }) => entityId === id).map(({ verb }) => verb)).toEqual(["create"]);
    for (const machine of [b, fleet!.machine("joined")]) {
      await machine.sync();
      expect(place(machine, id)).toEqual(place(a, id));
      expect(stageHistory(machine.db, id)).toEqual(stageHistory(a.db, id));
      expect(stageHistory(machine.db, id)).toMatchObject([{ kind: "enter", stage: "build", detail: { from: null, to: "in_progress" } }]);
    }
  }, 60_000);

  for (const first of ["a", "b"] as const) {
    it(`agrees on the place of a ticket one device started while the other voided it (${first} first)`, async () => {
      const { server, a, b } = await twoDevices();
      a.use();
      a.store.setSetting("labs.retraction", true, "sam", { via: "cli" });
      const { id } = a.store.createIssue({ title: "Voided while claimed" });
      await sync(a, b);
      a.use();
      a.store.voids().void(id, { reason: "Filed twice" }, "sam", { person: { via: "cli" } });
      b.use();
      b.store.checkoutIssue(id, "bot");
      await sync(...(first === "a" ? [a, b, a, b] : [b, a, b, a]));
      const fresh = fleet!.machine("joined");
      await fresh.sync();
      expect(place(b, id)).toMatchObject({ flowStage: "build", flowStateVersion: 1 });
      for (const machine of [a, fresh]) {
        expect(place(machine, id), machine.label).toEqual(place(b, id));
        expect(stageHistory(machine.db, id), machine.label).toEqual(stageHistory(b.db, id));
      }
      expect([...listConflicts(a.db), ...listConflicts(b.db)].filter(({ field }) => field === "flow")).toEqual([]);
      expect(server.ops.filter(({ entity }) => entity === "flowStage").filter(({ payload }) => (payload as { issueId: string }).issueId === id)).toHaveLength(1);
    }, 60_000);
  }

  it("agrees on one place when both devices make the first claim", async () => {
    const { a, b } = await twoDevices();
    a.use();
    const { id } = a.store.createIssue({ title: "Claimed twice" });
    await sync(a, b);
    for (const machine of [a, b]) {
      machine.use();
      machine.store.checkoutIssue(id, `bot-${machine.label}`);
    }
    await sync(a, b, a);
    for (const machine of [a, b]) {
      expect(listConflicts(machine.db).map(({ field }) => field)).not.toContain("flow");
      expect(place(machine, id)).toMatchObject({ flowStage: "build", flowRound: 1, flowStateVersion: 1 });
      expect(stageHistory(machine.db, id).map(({ kind, actor }) => [kind, actor]).sort()).toEqual([["enter", "bot-a"], ["enter", "bot-b"]]);
    }
  }, 60_000);
});

describe("moving a ticket to another version", () => {
  for (const first of ["a", "b"] as const) {
    it(`travels whole, and keeps the pin when a release lands around it (${first} first)`, async () => {
      const { server, repo, a, b, flow, ticket, ref } = await twoDevices();
      publish(a, flow, rebuilt, { moves: [{ ref, stage: "make", stateVersion: 1 }] });
      b.use();
      b.store.releaseIssue(ticket, "bot");
      await sync(...(first === "a" ? [a, b, a] : [b, a, b]));
      const fresh = await expectConverged(server, repo, ticket, a, b);
      const { versionId } = flowVersions(fresh.db, flow)[1]!;
      expect(place(fresh, ticket)).toMatchObject({ flowVersionId: versionId, flowStage: "make", flowStateVersion: 2 });
      expect(status(fresh, ticket)).toBe("todo");
      expect(stageHistory(fresh.db, ticket).map(({ kind }) => kind).sort()).toEqual(["enter", "move", "release"]);
      expect([...listConflicts(a.db), ...listConflicts(b.db)]).toEqual([]);
    }, 60_000);

    it(`is one conflict when two devices send it to different stages, and a person's choice settles it (${first} first)`, async () => {
      const { server, repo, a, b, flow, ticket, ref } = await twoDevices();
      publish(a, flow, rebuilt);
      await sync(a, b);
      write(a, "move", { version: "2", moves: [{ ref, stage: "make", stateVersion: 1 }] });
      write(b, "move", { version: "2", moves: [{ ref, stage: "checks", stateVersion: 1 }] });
      await sync(...(first === "a" ? [a, b, a] : [b, a, b]));
      for (const [machine, stage] of [[a, "make"], [b, "checks"]] as const) {
        expect(listConflicts(machine.db).map(({ field }) => field)).toEqual(["flow"]);
        expect(place(machine, ticket)).toMatchObject({ flowStage: stage, flowStateVersion: 2 });
        expect(status(machine, ticket)).toBe("in_progress");
        expect(stageHistory(machine.db, ticket).filter(({ kind }) => kind === "move").map(({ toStage }) => toStage).sort()).toEqual(["checks", "make"]);
      }
      a.use();
      resolveConflict(a.db, { id: listConflicts(a.db)[0]!.id, choice: "remote", actor: "sam", person: { via: "cli" } });
      await sync(a, b, a);
      const fresh = await expectConverged(server, repo, ticket, a, b);
      expect(place(fresh, ticket)).toMatchObject({ flowStage: "checks", flowStateVersion: 3 });
      expect(stageHistory(fresh.db, ticket).at(-1)).toMatchObject({ kind: "move", stage: "make", toStage: "checks", stateVersion: 3, actor: "sam", detail: { settled: true, holder: "bot" } });
      for (const machine of [a, b, fresh]) expect(evaluateStageGates(machine.store, ticket), machine.label).toMatchObject({ stage: "checks", since: expect.any(String) });
      expect(status(fresh, ticket)).toBe("in_progress");
      expect([...listConflicts(a.db), ...listConflicts(b.db)]).toEqual([]);
    }, 60_000);

    it(`stands beside a cancel made meanwhile: the ticket is finished everywhere (${first} first)`, async () => {
      const { server, repo, a, b, flow, ticket, ref } = await twoDevices();
      publish(a, flow, rebuilt);
      await sync(a, b);
      write(a, "move", { version: "2", moves: [{ ref, stage: "make", stateVersion: 1 }] });
      b.use();
      b.store.updateIssue(ticket, { status: "cancelled" }, "sam");
      await sync(...(first === "a" ? [a, b, a] : [b, a, b]));
      const fresh = await expectConverged(server, repo, ticket, a, b);
      expect(status(fresh, ticket)).toBe("cancelled");
      expect(place(fresh, ticket).flowStage).toBe("make");
      expect([...listConflicts(a.db), ...listConflicts(b.db)]).toEqual([]);
    }, 60_000);
  }

  it("has a line for where it is after two devices decided a contested place apart", async () => {
    const { server, repo, a, b, flow, ticket, ref } = await twoDevices();
    publish(a, flow, rebuilt);
    await sync(a, b);
    write(a, "move", { version: "2", moves: [{ ref, stage: "make", stateVersion: 1 }] });
    write(b, "move", { version: "2", moves: [{ ref, stage: "checks", stateVersion: 1 }] });
    await sync(a, b, a);
    for (const machine of [a, b]) {
      machine.use();
      resolveConflict(machine.db, { id: listConflicts(machine.db)[0]!.id, choice: "local", actor: "sam", person: { via: "cli" } });
    }
    await sync(b, a, b);
    const fresh = await expectConverged(server, repo, ticket, a, b);
    for (const machine of [a, b, fresh]) expect(evaluateStageGates(machine.store, ticket)!.since, machine.label).not.toBeNull();
  }, 60_000);

  it("tells a holder on another device", async () => {
    const { a, b, flow, ticket, ref } = await twoDevices();
    publish(b, flow, rebuilt, { moves: [{ ref, stage: "make", stateVersion: 1 }] });
    await sync(b, a);
    expect(a.store.context(ticket).flowMoved).toMatchObject({ by: "sam", from: { number: 1, stage: "build" }, to: { number: 2, stage: "make" } });
  }, 60_000);
});
