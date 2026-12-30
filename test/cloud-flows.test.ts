/**
 * Agent flows across devices (`design/sync.md`, "Flows"; protocol 7): the six entities and a
 * ticket's place in its flow, through the client applier, the service's fold and the tail fold.
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyToDatabase, operationToInput } from "../src/core/cloud/apply.js";
import { createBackup, restoreFromBackup, setBackupConsent } from "../src/core/cloud/backup.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { countQuarantined, readQuarantine } from "../src/core/cloud/quarantine.js";
import { minProtocolFor } from "../src/core/cloud/protocol.js";
import { foldOperations } from "../src/core/cloud/tail-fold.js";
import type { RemoteOperation, SnapshotEntity } from "../src/core/cloud/wire.js";
import {
  FLOW_ENTITIES, flowProposals, flowRecords, flowRows, flowVersions, listFlows, readFlow, readFlowRow, stageHistory, ticketFlowState, ticketFlowUnit,
} from "../src/core/flow-records.js";
import {
  addFlowProposal, addFlowPublication, addFlowRecord, addFlowVersion, addStageEntry, createFlow, decideFlowProposal, setTicketFlow, updateFlow,
} from "../src/core/flow-store.js";
import { recordEvidence, recordFinding, recordReview } from "../src/core/flow-evidence-store.js";
import { flowReviewRecords } from "../src/core/flow-evidence.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { flowVersionId } from "../src/core/flows/version-id.js";
import { journalFor } from "../src/core/journal.js";
import { sessionRefOf } from "../src/core/telemetry/formats.js";
import { FLOW_FOLDED, FLOW_OPS, FLOW_TICKET } from "../worker/test/flow-fixture.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { differences, stateOf } from "./fixtures/synchronized-state.js";
import { ENDPOINT, Fleet, type Machine } from "./fixtures/sync-machines.js";
import { buildAndReview } from "./flow-fixtures.js";

let fleet: Fleet | undefined;
afterEach(() => {
  vi.useRealTimers();
  fleet?.close();
  fleet = undefined;
});

const byId = (one: { id: string }, other: { id: string }) => (one.id < other.id ? -1 : 1);
const named = (name: string, flow: Flow = buildAndReview): string => serializeFlow({ ...flow, name });

async function sync(...machines: Machine[]): Promise<void> {
  for (const machine of machines) await machine.sync();
}

/** Two connected devices that hold one published flow and one ticket at its Build stage. */
async function twoDevices() {
  const repo = randomUUID();
  const server = new FakeSyncServer({ repositoryId: repo });
  fleet = new Fleet(server, repo);
  const a = fleet.machine("a");
  const ticket = a.store.createIssue({ title: "Export the report" });
  a.store.checkoutIssue(ticket.id, "bot");
  const flow = createFlow(a.store, { scope: { kind: "workspace", id: "workspace" } }, "sam");
  const version = publish(a, flow.id, named("Build and review"), "sam");
  setTicketFlow(a.store, ticket.id, at(flow.id, version.versionId, "build"), null, "bot-a");
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  return { repo, server, a, b, ticket, flow, version };
}

function publish(machine: Machine, flowId: string, stored: string, actor: string) {
  machine.use();
  return machine.store.journaled(() => {
    const version = addFlowVersion(machine.store, { flowId, stored, note: `published by ${actor}` }, actor);
    addFlowPublication(machine.store, { flowId, versionId: version.versionId, note: `published by ${actor}` }, actor);
    updateFlow(machine.store, flowId, { headVersionId: version.versionId, draft: null }, actor);
    return version;
  });
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 3));

type RawOp = { entity: string; entityId: string; verb: string; payload: object };
let rawSent = 0;
/** Push operations as they stand, as another build might. `like` lends its epoch and schema. */
function rawPush(like: Machine, ...ops: RawOp[]): Promise<Response> {
  const { epoch } = like.db.prepare("SELECT epoch FROM sync_state").get() as { epoch: number };
  const schema = Number((like.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value);
  fleet!.server.enroll("device-raw", "token-raw");
  return fleet!.server.fetch(`${ENDPOINT}/v1/repos/${fleet!.repositoryId}/ops`, {
    method: "POST",
    headers: { authorization: "Bearer token-raw", "staple-protocol": "7", "staple-device": "device-raw", "content-type": "application/json" },
    body: JSON.stringify({
      protocol: 7, deviceId: "device-raw",
      ops: ops.map((op) => ({
        ...op, opId: `raw-${rawSent += 1}`, repoId: fleet!.repositoryId, protocol: 7, schema, epoch, baseVersion: op.verb === "create" ? null : 1,
        deviceId: "device-raw", actor: "raw", clientSeq: rawSent, createdAt: "2026-12-01T12:00:00.000Z",
      })),
    }),
  });
}

const at = (flowId: string, flowVersionId: string, flowStage: string, flowRound = 1) => ({ flowId, flowVersionId, flowStage, flowRound, flowCapExtra: null });

/** What recording an outcome writes: the state, the status and one stage entry, in one mutation. */
function outcome(machine: Machine, ticketId: string, stage: string, round: number, status: string, kind: "outcome" | "refused" = "outcome") {
  machine.use();
  return machine.store.journaled(() => {
    const held = ticketFlowState(machine.db, ticketId)!;
    if (kind === "outcome") {
      setTicketFlow(machine.store, ticketId, { ...held, flowStage: stage, flowRound: round }, held.flowStateVersion, machine.label);
      machine.store.updateIssue(ticketId, { status }, machine.label, undefined, { flowOutcome: true });
    }
    return addStageEntry(machine.store, {
      issueId: ticketId, flowId: held.flowId!, versionId: held.flowVersionId!, stage: held.flowStage!, round: held.flowRound!, kind,
      outcome: "pass", toStage: kind === "outcome" ? stage : null, stateVersion: (held.flowStateVersion ?? 0) + (kind === "outcome" ? 1 : 0),
      session: "claude-code:1234", gates: [{ kind: "worklog-current", state: kind === "outcome" ? "met" : "missing" }], conditions: null,
      evidenceIds: [], reviewIds: null, note: null, detail: { from: machine.label },
    }, machine.label);
  });
}

/** Everything the flow tables and the ticket's flow columns hold, on every device and a fresh one. */
async function expectConverged(...machines: Machine[]): Promise<Machine> {
  const fresh = fleet!.machine(`fresh-${machines.length}-${randomUUID().slice(0, 4)}`);
  await fresh.sync();
  for (const machine of [...machines.slice(1), fresh]) {
    expect(differences(machine.label, stateOf(machines[0]!.db), stateOf(machine.db)).filter((line) => /flow/.test(line))).toEqual([]);
  }
  return fresh;
}

const snapshotOf = async (server: FakeSyncServer, repo: string, token: string): Promise<SnapshotEntity[]> => {
  const response = await server.fetch(`${ENDPOINT}/v1/repos/${repo}/snapshot`, { headers: { authorization: `Bearer ${token}`, "staple-protocol": "7" } });
  return ((await response.json()) as { entities: SnapshotEntity[] }).entities;
};

describe("flow entities across devices", () => {
  for (const first of ["a", "b"] as const) {
    it(`hold the same rows whichever device's operations land first (${first})`, async () => {
      const { repo, server, a, b, ticket, flow, version } = await twoDevices();
      a.use();
      updateFlow(a.store, flow.id, { draft: { stored: named("Build, check, review"), baseVersionId: version.versionId, author: "sam", person: true, savedAt: "2026-12-01T10:00:00.000Z" } }, "sam");
      const review = addFlowRecord(a.store, {
        issueId: ticket.id, type: "review", flowId: flow.id, versionId: version.versionId, stage: "security", round: 1,
        session: "codex:77", provider: "openai", model: null, data: { reviewer: "security", verdict: "changes", findings: 1, note: null },
      }, "reviewer");
      outcome(a, ticket.id, "checks", 1, "in_progress", "refused");
      b.use();
      const proposal = addFlowProposal(b.store, { flowId: flow.id, baseVersionId: version.versionId, stored: named("Proposed"), note: "Adds a check" }, "bot-b");
      decideFlowProposal(b.store, proposal.id, "dismissed", "Not yet", "sam");
      addFlowRecord(b.store, {
        issueId: ticket.id, type: "evidence", flowId: null, versionId: null, stage: null, round: null, session: null, provider: null, model: null,
        data: { command: "npm test", exitCode: 0, summary: "12 passed" },
      }, "bot-b");
      addFlowRecord(b.store, {
        issueId: ticket.id, type: "finding", flowId: flow.id, versionId: version.versionId, stage: "security", round: 1, session: null, provider: null, model: null,
        data: { reviewId: review.id, number: 1, disposition: "follow-up", ticket: "APP-12", note: null },
      }, "bot-b");
      const broken = createFlow(b.store, { draft: { stored: "not a flow", baseVersionId: null, author: "blake", person: true, savedAt: "2026-12-01T10:00:00.000Z" } }, "blake");
      const second = createFlow(b.store, { settings: { colour: "blue" }, protected: true }, "blake");

      await sync(...(first === "a" ? [a, b, a] : [b, a, b]));
      const fresh = await expectConverged(a, b);
      expect(listConflicts(a.db)).toEqual([]);
      expect(listFlows(fresh.db).map(({ id, name, settings, protected: kept }) => ({ id, name, settings, kept })).sort(byId)).toEqual([
        { id: flow.id, name: "Build and review", settings: null, kept: false },
        { id: second.id, name: null, settings: { colour: "blue" }, kept: true },
        // A draft nobody can read has no name, and hides no other flow.
        { id: broken.id, name: null, settings: null, kept: false },
      ].sort(byId));
      expect(flowProposals(a.db, flow.id)).toMatchObject([{ id: proposal.id, proposedBy: "bot-b", decision: { state: "dismissed", by: "sam", note: "Not yet" } }]);
      expect(flowRecords(a.db, ticket.id).map((record) => record.type).sort()).toEqual(["evidence", "finding", "review"]);
      // A refusal is history every device can count.
      expect(stageHistory(b.db, ticket.id)).toMatchObject([{ kind: "refused", actor: "a", gates: [{ kind: "worklog-current", state: "missing" }] }]);

      // The service's fold and the one a device computes from the ordered tail are the same fold.
      const flows = (entities: readonly SnapshotEntity[]) =>
        entities.filter(({ entity }) => (FLOW_ENTITIES as string[]).includes(entity)).map(({ entity, entityId, version: folded, state, fieldWrites }) => ({ entity, entityId, folded, state, fieldWrites }));
      const tail = foldOperations(server.ops.map((op) => ({ ...op, serverTs: 0 }) as unknown as RemoteOperation));
      expect(flows(tail)).toEqual(flows(await snapshotOf(server, repo, `token-${a.deviceId}`)));
      expect(flows(tail).map(({ entity }) => entity)).toEqual(expect.arrayContaining(FLOW_ENTITIES));
    }, 60_000);
  }

  it("folds the shared log to the rows the service folds it to, in the tail fold and in a database", async () => {
    const ops = FLOW_OPS.map((op, index) => ({
      ...op, seq: index + 1, opId: `op-${index + 1}`, deviceId: "other", actor: "sam", baseVersion: op.verb === "create" ? null : 1,
      createdAt: "2026-12-01T12:00:00.000Z", clientSeq: index + 1, serverTs: 0,
    })) as unknown as RemoteOperation[];
    const folded = foldOperations(ops);
    const { a } = await twoDevices();
    a.db.exec("BEGIN");
    for (const op of ops) applyToDatabase(a.db, operationToInput(op));
    a.db.exec("COMMIT");
    const ticket = FLOW_FOLDED.ticket;
    expect(folded.find(({ entityId }) => entityId === FLOW_TICKET)!.state).toMatchObject(ticket);
    expect(ticketFlowUnit(a.db, FLOW_TICKET)).toEqual(ticket);
    for (const entity of FLOW_ENTITIES) {
      const [only, ...more] = folded.filter((each) => each.entity === entity);
      expect(more, entity).toEqual([]);
      expect(only!.state, entity).toEqual(FLOW_FOLDED[entity]);
      expect(readFlowRow(a.db, entity, only!.entityId), entity).toEqual(FLOW_FOLDED[entity]);
    }
  }, 60_000);

  it("carries a version's text byte for byte, with a block this build does not know", async () => {
    const { a, b, flow } = await twoDevices();
    const stored = named("Newer").replace('"gates":[]', '"gates":[{"kind":"from-the-future","weight":1.0,"why":"\\u00e9"}]');
    const version = publish(a, flow.id, stored, "sam");
    await sync(a, b);
    expect(flowRows(b.db, "flowVersion").map(({ payload }) => payload.stored)).toContain(stored);
    expect(version.versionId).toBe(flowVersionId(stored));
  }, 60_000);

  it("never takes a version whose id is not its text's: the service refuses it, and one in the log stops no sync", async () => {
    const { a, b, server, flow, version } = await twoDevices();
    const { versionId } = version;
    const bad = { entity: "flowVersion", entityId: `${flow.id}/${versionId}`, verb: "create", payload: { ...version, stored: named("Another text") } };
    expect((await rawPush(b, bad)).status).toBe(400);
    server.ops.push({ ...server.ops.at(-1)!, ...bad, seq: server.ops.at(-1)!.seq + 1, opId: "op-bad", deviceId: "other" } as never);
    await sync(a, a);
    expect(readQuarantine(a.db)).toMatchObject([{ entity: "flowVersion", what: expect.stringContaining(versionId) }]);
    expect(flowVersions(a.db, flow.id)).toEqual([version]);
  }, 60_000);

  for (const first of ["a", "b"] as const) {
    it(`keep, everywhere, the first in the log of two rows two devices wrote under one history id (${first} first)`, async () => {
      const { a, b, ticket, flow, version } = await twoDevices();
      const row = {
        id: "retry-1", issueId: ticket.id, flowId: flow.id, versionId: version.versionId, stage: "build", round: 1, kind: "enter" as const, outcome: null, toStage: null,
        stateVersion: 1, session: null, gates: null, conditions: null, evidenceIds: null, reviewIds: null, detail: null,
      };
      for (const machine of [a, b]) {
        machine.use();
        addStageEntry(machine.store, { ...row, note: machine.label }, "bot");
        // The same content at another instant is one row too, and nobody's refusal.
        addStageEntry(machine.store, { ...row, id: "retry-2", note: null }, "bot");
        await tick();
      }
      await sync(...(first === "a" ? [a, b, a, b] : [b, a, b, a]));
      const fresh = await expectConverged(a, b);
      expect(stageHistory(fresh.db, ticket.id).find(({ id }) => id === "retry-1")).toMatchObject({ note: first });
      for (const machine of [a, b]) {
        const refused = machine.db.prepare("SELECT json_extract(payload, '$.entityId') AS id FROM events WHERE kind = 'flow_history_refused'").all();
        expect(refused, machine.label).toEqual([{ id: "retry-1" }]);
      }
    }, 60_000);
  }

  it("changes only what an update may change, on every device and in both folds", async () => {
    const { a, b, flow, version } = await twoDevices();
    a.use();
    const proposal = addFlowProposal(a.store, { flowId: flow.id, baseVersionId: version.versionId, stored: named("Proposed"), note: null }, "bot");
    await sync(a, b);
    const at_ = "2027-01-01T00:00:00.000Z";
    const sent = await rawPush(b,
      { entity: "flowProposal", entityId: proposal.id, verb: "update", payload: { stored: named("Swapped"), proposedBy: "x", updatedAt: at_, decision: { state: "adopted", by: "x", at: at_, note: null } } },
      { entity: "flow", entityId: flow.id, verb: "update", payload: { createdBy: "x", updatedAt: at_, protected: true } });
    expect(sent.status).toBe(200);
    await sync(a, b);
    const fresh = await expectConverged(a, b);
    expect(flowProposals(fresh.db, flow.id)).toMatchObject([{ stored: proposal.stored, proposedBy: "bot", decision: { state: "adopted" } }]);
    expect(readFlow(fresh.db, flow.id)).toMatchObject({ createdBy: "sam", protected: true });
  }, 60_000);

  it("leaves a flow as it was, its last-change time included, while everything an edit says is contested", async () => {
    const { a, b, flow } = await twoDevices();
    a.use();
    updateFlow(a.store, flow.id, { settings: { from: "a" } }, "a");
    await tick();
    b.use();
    updateFlow(b.store, flow.id, { settings: { from: "b" } }, "b");
    const held = readFlow(a.db, flow.id);
    await sync(a, b, a);
    expect(listConflicts(a.db)).toHaveLength(1);
    expect(readFlow(a.db, flow.id)).toEqual(held);
  }, 60_000);

  it("sets history aside until its ticket arrives, and an edit until the flow does", async () => {
    const { a, b, flow, version } = await twoDevices();
    const ticket = randomUUID();
    const [, created, , , edited] = FLOW_OPS;
    const stage = { ...FLOW_FOLDED.flowStage, issueId: ticket, flowId: flow.id, versionId: version.versionId };
    const send = async (...ops: RawOp[]) => {
      const response = await rawPush(b, ...ops);
      expect(response.status, await response.clone().text()).toBe(200);
    };
    await send({ entity: "flowStage", entityId: "early-entry", verb: "create", payload: stage }, edited!);
    await sync(a);
    const joined = fleet!.machine("joined");
    await joined.sync();
    expect(countQuarantined(a.db)).toBe(2);
    expect(stageHistory(a.db, ticket)).toEqual([]);

    await send(
      { entity: "issue", entityId: ticket, verb: "create", payload: { identifier: "TRA-90", title: "Late", status: "todo", kind: "task", priority: "medium" } },
      created!,
    );
    await sync(a, b, joined);
    for (const machine of [a, b, joined]) {
      expect(countQuarantined(machine.db), machine.label).toBe(0);
      expect(stageHistory(machine.db, ticket), machine.label).toEqual([{ id: "early-entry", ...stage }]);
      // The create that came after the edit carries the whole flow, met in one page (b) or in two.
      expect(readFlowRow(machine.db, "flow", created!.entityId), machine.label).toEqual(created!.payload);
    }
    await expectConverged(a, b, joined);
  }, 60_000);

  it("keeps the first of two rows written under one history id, and says another was refused", async () => {
    const { a, ticket } = await twoDevices();
    const entry = outcome(a, ticket.id, "checks", 1, "in_progress");
    const { id, ...payload } = entry;
    const input = { entity: "flowStage", entityId: id, verb: "create", actor: "x", deviceId: "other", at: entry.at, opId: "op-other", seq: 0 };
    // Sent: this device's row is in the log, and what arrives now is later there.
    await a.sync();
    input.seq = 1_000;
    expect(applyToDatabase(a.db, { ...input, payload })).toBe(false);
    expect(a.db.prepare("SELECT 1 FROM events WHERE kind = 'flow_history_refused'").all()).toEqual([]);

    const rewrite = { ...payload, outcome: "changes" };
    a.db.exec("BEGIN");
    expect(applyToDatabase(a.db, { ...input, payload: rewrite })).toBe(false);
    a.db.exec("COMMIT");
    expect(stageHistory(a.db, ticket.id)).toEqual([entry]);
    expect(a.db.prepare("SELECT issue_id FROM events WHERE kind = 'flow_history_refused'").all()).toEqual([{ issue_id: ticket.id }]);
    expect(() => addStageEntry(a.store, { ...rewrite, id }, entry.actor)).toThrow(/never rewritten/);
    // Written again as it was, it is the same row, whatever the caller left undefined in it.
    const { actor: _, at: __, ...again } = payload;
    expect(addStageEntry(a.store, { ...again, id, detail: { ...again.detail, retry: undefined } }, entry.actor)).toEqual(entry);
    // Both folds keep the first too.
    const op = (seq: number, body: object) => ({ ...input, seq, opId: `op-${seq}`, payload: body, createdAt: entry.at, baseVersion: null, serverTs: 0 }) as unknown as RemoteOperation;
    expect(foldOperations([op(1, payload), op(2, rewrite)])[0]!.state).toEqual(payload);
  }, 60_000);
});

describe("two devices publishing one flow offline", () => {
  it("keep both versions and both pins, and ask which is in effect", async () => {
    const { a, b, flow, version } = await twoDevices();
    a.use();
    const onA = a.store.createIssue({ title: "Started on A" });
    b.use();
    const onB = b.store.createIssue({ title: "Started on B" });
    const fromA = publish(a, flow.id, named("From A"), "alex");
    a.use();
    setTicketFlow(a.store, onA.id, at(flow.id, fromA.versionId, "build"), null, "alex");
    const fromB = publish(b, flow.id, named("From B"), "blake");
    b.use();
    setTicketFlow(b.store, onB.id, at(flow.id, fromB.versionId, "build"), null, "blake");
    expect([fromA.number, fromB.number]).toEqual([2, 2]);
    expect(fromA.versionId).not.toBe(fromB.versionId);

    await sync(a, b, a);
    const versions = flowVersions(a.db, flow.id);
    // Published again, a text answers with the number it is listed under.
    a.use();
    expect(addFlowVersion(a.store, { flowId: flow.id, stored: fromB.stored, note: null }, "alex")).toEqual(versions[2]);
    expect(versions.map(({ versionId }) => versionId)).toEqual([version.versionId, fromA.versionId, fromB.versionId]);
    expect(versions.map(({ number }) => number)).toEqual([1, 2, 3]);
    expect(flowVersions(b.db, flow.id)).toEqual(versions);
    for (const machine of [a, b]) {
      expect(ticketFlowState(machine.db, onA.id)!.flowVersionId).toBe(fromA.versionId);
      expect(ticketFlowState(machine.db, onB.id)!.flowVersionId).toBe(fromB.versionId);
      expect(listConflicts(machine.db).map(({ entity, field }) => ({ entity, field }))).toEqual([{ entity: "flow", field: "headVersionId" }]);
    }
    b.use();
    const [conflict] = listConflicts(b.db);
    resolveConflict(b.db, { id: conflict!.id, choice: "remote", actor: "sam", person: { via: "cli" } });
    await sync(b, a, b);
    const fresh = await expectConverged(a, b);
    expect(readFlow(fresh.db, flow.id)).toMatchObject({ headVersionId: fromA.versionId, name: "From A" });
    expect(listConflicts(a.db)).toEqual([]);
  }, 60_000);

  for (const first of ["a", "b"] as const) {
    it(`agree on one version when the text is the same, and the earlier publication stands (${first} first)`, async () => {
      const { a, b, flow } = await twoDevices();
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-01T10:00:00.000Z") });
      const early = publish(a, flow.id, named("Same"), "alex");
      vi.setSystemTime(new Date("2027-01-01T11:00:00.000Z"));
      publish(b, flow.id, named("Same"), "blake");
      vi.useRealTimers();
      await sync(...(first === "a" ? [a, b, a] : [b, a, b]));
      const fresh = await expectConverged(a, b);
      for (const machine of [a, b, fresh]) {
        expect(flowVersions(machine.db, flow.id).filter(({ versionId }) => versionId === early.versionId)).toEqual([early]);
      }
      expect(listConflicts(a.db)).toEqual([]);
    }, 60_000);
  }
});

describe("a ticket's place in its flow", () => {
  it("becomes one conflict when two devices record different outcomes, beside both history rows", async () => {
    const { a, b, ticket, flow, version } = await twoDevices();
    outcome(a, ticket.id, "approval", 1, "in_review");
    outcome(b, ticket.id, "build", 2, "blocked");
    await sync(a, b, a);
    for (const machine of [a, b]) {
      expect(listConflicts(machine.db).map(({ field }) => field).sort()).toEqual(["end", "flow"]);
      expect(stageHistory(machine.db, ticket.id).map(({ toStage }) => toStage).sort()).toEqual(["approval", "build"]);
    }
    const conflict = listConflicts(a.db).find(({ field }) => field === "flow")!;
    expect(conflict).toMatchObject({
      localValue: { flowId: flow.id, flowVersionId: version.versionId, flowStage: "approval", flowRound: 1, flowStateVersion: 2, flowStatus: "in_review" },
      remoteValue: { flowStage: "build", flowRound: 2, flowStateVersion: 2, flowStatus: "blocked" },
      baseValue: { flowStage: "build", flowRound: 1, flowStateVersion: 1 },
    });
    // Neither side was overwritten, in its status either.
    expect([a, b].map((machine) => machine.store.getIssue(ticket.id).status)).toEqual(["in_review", "blocked"]);
    expect(ticketFlowState(a.db, ticket.id)).toMatchObject({ flowStage: "approval", flowRound: 1 });
    expect(ticketFlowState(b.db, ticket.id)).toMatchObject({ flowStage: "build", flowRound: 2 });

    // One decision settles the stage, the status it came with and the end of the work.
    a.use();
    resolveConflict(a.db, { id: conflict.id, choice: "remote", actor: "sam", person: { via: "cli" } });
    expect(listConflicts(a.db)).toEqual([]);
    await sync(a, b, a);
    const fresh = await expectConverged(a, b);
    for (const machine of [a, b, fresh]) {
      expect(ticketFlowState(machine.db, ticket.id)).toEqual({ ...at(flow.id, version.versionId, "build", 2), flowStateVersion: 3 });
      expect(machine.store.getIssue(ticket.id).status).toBe("blocked");
      expect(listConflicts(machine.db)).toEqual([]);
    }

    // And whoever moves it next, from there, contests nothing.
    outcome(b, ticket.id, "checks", 2, "blocked");
    await sync(b, a);
    outcome(a, ticket.id, "approval", 2, "blocked");
    await sync(a, b);
    await expectConverged(a, b);
    expect([...listConflicts(a.db), ...listConflicts(b.db)]).toEqual([]);
  }, 60_000);

  it("catches a second offline move as it caught the first", async () => {
    const { a, b, ticket } = await twoDevices();
    outcome(a, ticket.id, "security", 1, "in_progress");
    b.use();
    b.store.updateIssue(ticket.id, { priority: "high" }, "b");
    outcome(b, ticket.id, "checks", 1, "in_progress");
    outcome(b, ticket.id, "approval", 1, "in_progress");
    await sync(a, b, a);
    for (const [machine, local, remote] of [[a, "security", "approval"], [b, "approval", "security"]] as const) {
      expect(ticketFlowState(machine.db, ticket.id)!.flowStage).toBe(local);
      const conflicts = listConflicts(machine.db).filter(({ field }) => field === "flow");
      expect(conflicts.map(({ remoteValue }) => remoteValue)).toMatchObject([{ flowStage: remote }]);
      // B moved twice. A holds none of it, and counts it all the same.
      expect(ticketFlowState(machine.db, ticket.id)!.flowStateVersion).toBe(3);
    }
    expect(a.store.getIssue(ticket.id).priority).toBe("high");
  }, 60_000);

  it("does not conflict when both devices reach the same place, or edit something else", async () => {
    const { a, b, ticket } = await twoDevices();
    outcome(a, ticket.id, "checks", 1, "in_progress");
    outcome(b, ticket.id, "security", 1, "in_progress");
    outcome(b, ticket.id, "checks", 1, "in_progress");
    a.use();
    a.store.updateIssue(ticket.id, { title: "Export the monthly report" }, "a");
    await sync(a, b, a);
    await expectConverged(a, b);
    expect(listConflicts(a.db)).toEqual([]);
    expect(listConflicts(b.db)).toEqual([]);
  }, 60_000);

  for (const first of ["a", "b"] as const) {
    it(`never takes a state version back when the device that moved less lands ${first === "a" ? "first" : "last"}`, async () => {
      const { a, b, ticket, flow, version } = await twoDevices();
      outcome(a, ticket.id, "checks", 1, "in_progress");
      outcome(b, ticket.id, "security", 1, "in_progress");
      const read = ticketFlowState(b.db, ticket.id)!.flowStateVersion;
      outcome(b, ticket.id, "checks", 1, "in_progress");
      await sync(...(first === "a" ? [a, b, a, b] : [b, a, b, a]));
      const fresh = await expectConverged(a, b);
      for (const machine of [a, b, fresh]) {
        expect(ticketFlowState(machine.db, ticket.id)!.flowStateVersion, machine.label).toBe(3);
        machine.use();
        expect(() => setTicketFlow(machine.store, ticket.id, at(flow.id, version.versionId, "approval"), read, "late")).toThrow(/moved in its flow/);
      }
    }, 60_000);
  }

  it("refuses a move made from an old read, and never reuses a state version", async () => {
    const { a, ticket, flow, version } = await twoDevices();
    a.use();
    expect(() => setTicketFlow(a.store, ticket.id, at(flow.id, version.versionId, "checks"), 7, "a")).toThrow(/moved in its flow/);
    const off = setTicketFlow(a.store, ticket.id, { flowId: null, flowVersionId: null, flowStage: null, flowRound: null, flowCapExtra: null }, 1, "a");
    expect(off.flowStateVersion).toBe(2);
  }, 60_000);

  it("screens the state named by its columns as it does by its fields", async () => {
    const { a, b, ticket, flow, version } = await twoDevices();
    outcome(a, ticket.id, "approval", 1, "in_review");
    const sent = await rawPush(b, {
      entity: "issue", entityId: ticket.id, verb: "update",
      payload: { flow_id: flow.id, flow_version_id: version.versionId, flow_stage: "checks", flow_round: 1, flow_cap_extra: null, flow_state_version: 2, flow_status: "blocked", status: "blocked" },
    });
    expect(sent.status).toBe(200);
    await a.sync();
    expect(ticketFlowState(a.db, ticket.id)!.flowStage).toBe("approval");
    expect(listConflicts(a.db)).toMatchObject([{ field: "flow", remoteValue: { flowStage: "checks", flowStatus: "blocked" } }]);
  }, 60_000);

  it("sends the whole state whenever a part of it changes", async () => {
    const { a, server, ticket, flow, version } = await twoDevices();
    a.use();
    a.store.journaled(() => a.db.prepare("UPDATE issues SET flow_cap_extra = 1 WHERE id = ?").run(ticket.id));
    await a.sync();
    expect(server.ops.at(-1)!.payload).toMatchObject({ ...at(flow.id, version.versionId, "build"), flowCapExtra: 1, flowStateVersion: 1, flowStatus: "in_progress" });
  }, 60_000);
});

/**
 * A place in a flow and the status the ticket had there are decided together: whichever side is
 * chosen, on whichever device, every device ends with the pair that side held.
 */
describe("a contested place and the status that goes with it", () => {
  type Pair = readonly [stage: string, status: string];
  interface Race {
    readonly name: string;
    /** What the two devices do before either syncs, and the pair each then holds. */
    readonly run: (a: Machine, b: Machine, ticket: string) => Promise<void>;
    readonly a: Pair;
    readonly b: Pair;
  }
  const setStatus = (machine: Machine, ticket: string, status: string) => {
    machine.use();
    machine.store.updateIssue(ticket, { status }, machine.label);
  };
  const RACES: readonly Race[] = [
    {
      name: "only one side changed the status",
      run: async (a, b, ticket) => { outcome(a, ticket, "approval", 1, "in_review"); await tick(); outcome(b, ticket, "build", 2, "in_progress"); },
      a: ["approval", "in_review"], b: ["build", "in_progress"],
    },
    {
      name: "only one side changed the status, last",
      run: async (a, b, ticket) => { outcome(b, ticket, "build", 2, "in_progress"); await tick(); outcome(a, ticket, "approval", 1, "in_review"); },
      a: ["approval", "in_review"], b: ["build", "in_progress"],
    },
    {
      name: "one side moved twice",
      run: async (a, b, ticket) => { outcome(b, ticket, "build", 2, "blocked"); await tick(); outcome(a, ticket, "approval", 1, "in_review"); await tick(); outcome(b, ticket, "checks", 2, "in_progress"); },
      a: ["approval", "in_review"], b: ["checks", "in_progress"],
    },
    {
      name: "one side set a status after its move",
      run: async (a, b, ticket) => { outcome(a, ticket, "approval", 1, "in_review"); outcome(b, ticket, "build", 2, "blocked"); await tick(); setStatus(b, ticket, "todo"); },
      a: ["approval", "in_review"], b: ["build", "todo"],
    },
    {
      name: "one side set a status after its move and before the other's",
      run: async (a, b, ticket) => { outcome(b, ticket, "build", 2, "blocked"); await tick(); setStatus(b, ticket, "todo"); await tick(); outcome(a, ticket, "approval", 1, "in_review"); outcome(a, ticket, "finished", 1, "in_review"); },
      a: ["finished", "in_review"], b: ["build", "todo"],
    },
    {
      name: "both had set a status before they moved",
      run: async (a, b, ticket) => { setStatus(a, ticket, "todo"); setStatus(b, ticket, "blocked"); await tick(); outcome(a, ticket, "approval", 1, "in_review"); outcome(b, ticket, "build", 2, "backlog"); },
      a: ["approval", "in_review"], b: ["build", "backlog"],
    },
  ];
  const pairOn = (machine: Machine, ticket: string): Pair => [ticketFlowState(machine.db, ticket)!.flowStage!, machine.store.getIssue(ticket).status];
  const orders = [["a", "b"], ["b", "a"]] as const;

  async function race(run: Race["run"]) {
    const made = await twoDevices();
    outcome(made.a, made.ticket.id, "review", 1, "in_progress");
    await sync(made.a, made.b);
    await run(made.a, made.b, made.ticket.id);
    const by = { a: made.a, b: made.b };
    const land = async (order: readonly ("a" | "b")[]) => { for (const label of [...order, ...order]) await by[label].sync(); };
    const decide = (on: "a" | "b", side: "a" | "b") => {
      by[on].use();
      const [conflict] = listConflicts(by[on].db).filter(({ field }) => field === "flow");
      resolveConflict(by[on].db, { id: conflict!.id, choice: on === side ? "local" : "remote", actor: "sam", person: { via: "cli" } });
    };
    const expectPair = async (pair: Pair) => {
      const fresh = await expectConverged(made.a, made.b);
      expect([made.a, made.b, fresh].map((machine) => pairOn(machine, made.ticket.id))).toEqual([pair, pair, pair]);
      expect([made.a, made.b].flatMap((machine) => listConflicts(machine.db)).filter(({ field }) => field === "flow" || field === "status")).toEqual([]);
    };
    return { ...made, land, decide, expectPair };
  }

  for (const each of RACES) {
    for (const order of orders) {
      it(`${each.name} (${order[0]} first): the pair of the side chosen, on every device`, async () => {
        for (const side of ["a", "b"] as const) {
          for (const on of ["a", "b"] as const) {
            const { land, decide, expectPair } = await race(each.run);
            await land(order);
            decide(on, side);
            await land(order);
            await expectPair(each[side]);
            fleet!.close();
          }
        }
      }, 60_000);
    }
  }

  for (const order of orders) {
    it(`both devices decide offline, opposite ways (${order[0]} first): the later decision's pair, everywhere`, async () => {
      const { a, b, ticket, land, decide, expectPair } = await race(async (a, b, ticket) => {
        outcome(a, ticket, "approval", 1, "in_review");
        await tick();
        outcome(b, ticket, "build", 2, "blocked");
      });
      await land(order);
      // Until somebody decides, each device goes on holding the pair it wrote.
      expect([pairOn(a, ticket.id), pairOn(b, ticket.id)]).toEqual([["approval", "in_review"], ["build", "blocked"]]);
      decide("a", "a");
      await tick();
      decide("b", "b");
      await land(order);
      await expectPair(order[1] === "a" ? ["approval", "in_review"] : ["build", "blocked"]);
    }, 60_000);
  }

  for (const order of orders) {
    it(`a device that read both moves in the log decides, and a status it set after them stands (${order[0]} first)`, async () => {
      for (const side of ["a", "b"] as const) {
        for (const later of [null, "todo"]) {
          let c!: Machine;
          const by = await race(async (a, b, ticket) => {
            c = fleet!.machine("c");
            await c.sync();
            outcome(a, ticket, "approval", 1, "in_review");
            await tick();
            outcome(b, ticket, "build", 2, "blocked");
          });
          await by.land(order);
          await c.sync();
          await tick();
          if (later !== null) {
            setStatus(c, by.ticket.id, later);
            await sync(c, by.a, by.b);
            by.decide("a", side);
          } else {
            const [conflict] = listConflicts(c.db).filter(({ field }) => field === "flow");
            resolveConflict(c.db, { id: conflict!.id, choice: order[0] === side ? "local" : "remote", actor: "sam", person: { via: "cli" } });
          }
          await sync(c, by.a, by.b, c, by.a, by.b);
          const pair: Pair = side === "a" ? ["approval", later ?? "in_review"] : ["build", later ?? "blocked"];
          await by.expectPair(pair);
          expect(pairOn(c, by.ticket.id)).toEqual(pair);
          fleet!.close();
        }
      }
    }, 60_000);
  }

  it("keeps a pending flow decision's status while pulling an earlier status decision", async () => {
    const { a, b, ticket, server, land, decide, expectPair } = await race(async (a, b, id) => {
      setStatus(a, id, "todo");
      setStatus(b, id, "blocked");
    });
    await land(["a", "b"]);
    outcome(a, ticket.id, "approval", 1, "in_review");
    outcome(b, ticket.id, "build", 2, "backlog");
    await land(["a", "b"]);
    const status = listConflicts(a.db).find(record => record.field === "status")!;
    expect(listConflicts(b.db).some(record => record.id === status.id)).toBe(true);
    a.use();
    resolveConflict(a.db, { id: status.id, choice: "local", actor: "sam", person: { via: "cli" } });
    decide("b", "b");
    // Acknowledged, but the pull stopped before either decision came back.
    await a.sync();
    server.failNext = { route: "GET /v1/repos/:id/ops", times: 1, status: 503, code: "unavailable" };
    await expect(b.sync({ attempts: 1 })).rejects.toMatchObject({ code: "unavailable" });
    journalFor(b.db).compact("2999-01-01T00:00:00.000Z");
    expect(b.db.prepare("SELECT 1 FROM sync_outbox WHERE entity = 'conflict'").get()).toBeUndefined();
    await land(["a", "b"]);
    await expectPair(["build", "backlog"]);
    const flow = server.ops.find(op => op.entity === "conflict" && op.deviceId === b.deviceId)!;
    expect(b.db.prepare("SELECT resolution, decided_seq FROM sync_conflicts WHERE id = ?").get(status.id))
      .toEqual({ resolution: '"backlog"', decided_seq: flow.seq });
  }, 60_000);

  it("ends everywhere with the later of two decisions made from different records", async () => {
    let c!: Machine;
    const { a, b, ticket, flow, expectPair } = await race(async (a, b, id) => {
      c = fleet!.machine("c");
      await c.sync();
      outcome(a, id, "approval", 1, "in_review");
      outcome(b, id, "build", 2, "blocked");
      outcome(c, id, "checks", 1, "todo");
    });
    // The flow's own fields follow the same rule.
    for (const machine of [a, b, c]) {
      machine.use();
      updateFlow(machine.store, flow.id, { settings: { from: machine.label } }, machine.label);
    }
    await sync(a, b, c, a, b, c);
    const openOn = (machine: Machine, stage: string) =>
      listConflicts(machine.db).find(({ field, remoteValue }) => field === "flow" && (remoteValue as { flowStage: string }).flowStage === stage)!;
    const settingsOn = (machine: Machine, from: string) =>
      listConflicts(machine.db).find(({ field, remoteValue }) => field === "settings" && (remoteValue as { from: string }).from === from)!;
    // A decides for B, from its record of the two; B, without having heard, for C, from its own.
    a.use();
    resolveConflict(a.db, { id: openOn(a, "build").id, choice: "remote", actor: "sam", person: { via: "cli" } });
    resolveConflict(a.db, { id: settingsOn(a, "b").id, choice: "remote", actor: "sam", person: { via: "cli" } });
    await tick();
    b.use();
    resolveConflict(b.db, { id: openOn(b, "checks").id, choice: "remote", actor: "sam", person: { via: "cli" } });
    resolveConflict(b.db, { id: settingsOn(b, "c").id, choice: "remote", actor: "sam", person: { via: "cli" } });
    await sync(a, c, b, a, c, b);
    await expectPair(["checks", "todo"]);
    expect(pairOn(c, ticket.id)).toEqual(["checks", "todo"]);
    expect([a, b, c].map((machine) => readFlow(machine.db, flow.id)!.settings)).toEqual([{ from: "c" }, { from: "c" }, { from: "c" }]);
  }, 60_000);

  it("keeps a status somebody set with the conflict in front of them", async () => {
    const { a, ticket, land, decide, expectPair } = await race(RACES[0]!.run);
    await land(["a", "b"]);
    await tick();
    setStatus(a, ticket.id, "todo");
    decide("a", "b");
    await land(["a", "b"]);
    await expectPair(["build", "todo"]);
  }, 60_000);

  for (const order of orders) {
    it(`keeps a status set on the way when the two devices end at one place (${order[0]} first)`, async () => {
      // Only A changed the status: there is nothing to ask, and nothing may be lost.
      const agreed = await race(async (a, b, id) => {
        outcome(b, id, "build", 2, "in_progress");
        outcome(a, id, "approval", 1, "in_review");
        await tick();
        const held = ticketFlowState(a.db, id)!;
        a.use();
        setTicketFlow(a.store, id, { ...held, flowStage: "build", flowRound: 2 }, held.flowStateVersion, "a");
      });
      await agreed.land(order);
      await agreed.expectPair(["build", "in_review"]);
      const moved = agreed.b.db.prepare("SELECT json_extract(payload, '$.to') AS status, created_at AS at FROM events WHERE kind = 'status_changed' AND issue_id = ? ORDER BY seq DESC LIMIT 1").get(agreed.ticket.id);
      expect(moved).toMatchObject({ status: "in_review" });
      fleet!.close();

      // Both did: that is a question, on both, and either answer reaches both.
      for (const choice of ["in_review", "blocked"]) {
        const { a, b, ticket, land, expectPair } = await race(async (a, b, id) => {
          outcome(b, id, "build", 2, "blocked");
          outcome(a, id, "approval", 1, "in_review");
          await tick();
          const held = ticketFlowState(a.db, id)!;
          a.use();
          setTicketFlow(a.store, id, { ...held, flowStage: "build", flowRound: 2 }, held.flowStateVersion, "a");
        });
        await land(order);
        for (const machine of [a, b]) {
          expect(listConflicts(machine.db).map(({ field }) => field).filter((field) => field === "flow" || field === "status"), machine.label).toEqual(["status"]);
        }
        a.use();
        const [open] = listConflicts(a.db).filter(({ field }) => field === "status");
        resolveConflict(a.db, { id: open!.id, choice: open!.localValue === choice ? "local" : "remote", actor: "sam", person: { via: "cli" } });
        await land(order);
        await expectPair(["build", choice]);
        expect(pairOn(b, ticket.id)).toEqual(["build", choice]);
        fleet!.close();
      }
    }, 60_000);

    it(`keeps the last status set on the way, wherever on the way it was set (${order[0]} first)`, async () => {
      const move = (machine: Machine, id: string, stage: string, round: number) => {
        machine.use();
        const held = ticketFlowState(machine.db, id)!;
        setTicketFlow(machine.store, id, { ...held, flowStage: stage, flowRound: round }, held.flowStateVersion, machine.label);
      };
      const ways: ReadonlyArray<readonly [status: string, walk: (a: Machine, id: string) => void]> = [
        // Another place in between, with no status of its own.
        ["in_review", (a, id) => { outcome(a, id, "approval", 1, "in_review"); move(a, id, "finished", 1); move(a, id, "build", 2); }],
        // A status set between two moves.
        ["todo", (a, id) => { outcome(a, id, "approval", 1, "in_review"); setStatus(a, id, "todo"); move(a, id, "build", 2); }],
        // The last move brings its own, and the one before it is over.
        ["todo", (a, id) => { outcome(a, id, "approval", 1, "in_review"); outcome(a, id, "build", 2, "todo"); }],
      ];
      for (const [status, walk] of ways) {
        const { b, ticket, land, expectPair } = await race(async (a, b, id) => { outcome(b, id, "build", 2, "in_progress"); await tick(); walk(a, id); });
        await land(order);
        await expectPair(["build", status]);
        const landed = b.db.prepare("SELECT json_extract(payload, '$.to') AS status FROM events WHERE kind = 'status_changed' AND issue_id = ? AND json_extract(payload, '$.deviceId') IS NOT NULL ORDER BY seq").all(ticket.id) as Array<{ status: string }>;
        expect(landed.map((event) => event.status).slice(-1)).toEqual([status]);
        // A status that was already over is never written, nor asked about.
        if (status === "todo") expect(landed.map((event) => event.status)).not.toContain("in_review");
        fleet!.close();
      }
    }, 60_000);

    it(`does not bring back a withheld status over one set since (${order[0]} first)`, async () => {
      const { a, b, ticket, land } = await race(async (a, b, id) => { outcome(b, id, "build", 2, "in_progress"); await tick(); outcome(a, id, "approval", 1, "in_review"); });
      await land(order);
      const c = fleet!.machine("c");
      await c.sync();
      setStatus(c, ticket.id, "todo");
      await sync(c, a, b);
      expect(pairOn(b, ticket.id)).toEqual(["build", "todo"]);
      a.use();
      const held = ticketFlowState(a.db, ticket.id)!;
      setTicketFlow(a.store, ticket.id, { ...held, flowStage: "build", flowRound: 2 }, held.flowStateVersion, "a");
      await sync(a, b, c);
      expect([a, b, c].map((machine) => pairOn(machine, ticket.id))).toEqual([["build", "todo"], ["build", "todo"], ["build", "todo"]]);
      expect(listConflicts(b.db).filter(({ field }) => field === "flow" || field === "status")).toEqual([]);
    }, 60_000);

    it(`leaves a voided ticket cancelled, whichever place is chosen (${order[0]} first)`, async () => {
      for (const side of ["a", "b"] as const) {
        const { a, b, ticket, land, decide } = await race(async (a, b, id) => {
          outcome(a, id, "approval", 1, "in_review");
          outcome(b, id, "build", 2, "blocked");
          await tick();
          // As a void is written: the mark, and the status that goes with it, in one mutation.
          b.use();
          b.store.journaled(() => {
            const at = b.store.journal.mutationAt();
            b.db.prepare("UPDATE issues SET status = 'cancelled', status_version = status_version + 1, cancelled_at = ?, updated_at = ?, voided_at = ?, voided_by = 'sam', void_reason = 'mistake', void_root = id WHERE id = ?")
              .run(at, at, at, id);
          });
        });
        await land(order);
        decide("a", side);
        await land(order);
        // Where the void's status was contested, that is a question of its own, and stays one.
        for (const machine of [a, b]) {
          machine.use();
          for (const { id, localValue } of listConflicts(machine.db).filter(({ field }) => field === "status")) {
            resolveConflict(machine.db, { id, choice: localValue === "cancelled" ? "local" : "remote", actor: "sam", person: { via: "cli" } });
            await land(order);
          }
        }
        const fresh = await expectConverged(a, b);
        for (const machine of [a, b, fresh]) {
          expect(pairOn(machine, ticket.id), `${machine.label}, for ${side}`).toEqual([side === "a" ? "approval" : "build", "cancelled"]);
          expect(machine.db.prepare("SELECT voided_by FROM issues WHERE id = ?").get(ticket.id)).toEqual({ voided_by: "sam" });
        }
        fleet!.close();
      }
    }, 60_000);
  }

  it("settles the end of the work that those two moves made, and no other end", async () => {
    const { a, b, land, decide } = await race(async (a, b, ticket) => {
      setStatus(b, ticket, "blocked"); // ends the work on its own
      await tick();
      outcome(b, ticket, "build", 2, "blocked");
      outcome(a, ticket, "approval", 1, "in_review");
    });
    await land(["a", "b"]);
    decide("a", "b");
    await land(["a", "b"]);
    for (const machine of [a, b]) expect(listConflicts(machine.db).map(({ entity, field }) => `${entity}.${field}`)).toContain("attempt.end");
  }, 60_000);
});

describe("reviews, checks and findings recorded on two devices", () => {
  for (const first of ["a", "b"] as const) {
    it(`read alike everywhere, a device that joins later included, whichever is sent first (${first})`, async () => {
      const { repo, server, a, b, ticket, flow, version } = await twoDevices();
      const filed = a.store.createIssue({ title: "Rows are dropped" });
      await sync(a, b);
      a.use();
      const review = recordReview(a.store, ticket.id, { verdict: "changes", reviewer: "security", findings: 1 }, "reviewer", { env: { CODEX_THREAD_ID: "one" }, process: "program" });
      await sync(...(first === "a" ? [a, b] : []));
      b.use();
      recordEvidence(b.store, ticket.id, { command: "npm test", exitCode: 1, summary: "1 failed" }, "bot-b", { env: { CLAUDE_CODE_SESSION_ID: "two" } });
      if (first === "a") recordFinding(b.store, ticket.id, { review: review.id, number: 1, disposition: "follow-up", ticket: filed.identifier }, "bot-b", { env: {} });
      a.use();
      recordFinding(a.store, ticket.id, { review: review.id, number: 1, disposition: "fix-here", note: "Decided on the other device" }, "bot-a", { env: {} });
      await sync(...(first === "a" ? [a, b, a] : [b, a, b]));
      const fresh = await expectConverged(a, b);

      const here = flowReviewRecords(a.db, ticket.id);
      expect(here.reviews).toMatchObject([{ id: review.id, session: sessionRefOf("codex", "one"), process: "program", provider: "openai", flowId: flow.id, versionId: version.versionId, stage: "build", round: 1 }]);
      expect(here.evidence).toMatchObject([{ actor: "bot-b", session: sessionRefOf("claude_code", "two"), exitCode: 1 }]);
      expect(here.findings.map(({ disposition, ticket: ref }) => [disposition, ref]).sort()).toEqual(
        first === "a" ? [["fix-here", null], ["follow-up", filed.identifier]] : [["fix-here", null]],
      );
      // Each is on every timeline once, dated by the record.
      const told = (machine: Machine) => machine.db.prepare("SELECT kind, actor, created_at, origin_device, payload FROM events WHERE kind LIKE '%_recorded' ORDER BY created_at, dedup_key").all();
      expect(told(a)).toHaveLength(first === "a" ? 4 : 3);
      const wrote = { reviewer: a, "bot-a": a, "bot-b": b };
      for (const { actor, origin_device } of told(a) as Array<{ actor: keyof typeof wrote; origin_device: string }>) expect(origin_device, actor).toBe(wrote[actor].deviceId);
      for (const machine of [b, fresh]) {
        expect(flowReviewRecords(machine.db, ticket.id)).toEqual(here);
        // A snapshot does not say which device wrote what it folds.
        expect(told(machine)).toEqual(told(a).map((event) => (machine === fresh ? { ...event, origin_device: null } : event)));
      }
      const records = (entities: readonly SnapshotEntity[]) =>
        entities.filter(({ entity }) => entity === "flowRecord").map(({ entityId, state }) => ({ id: entityId, ...state })).sort(byId);
      const tail = records(foldOperations(server.ops.map((op) => ({ ...op, serverTs: 0 }) as unknown as RemoteOperation)));
      expect(tail).toEqual(records(await snapshotOf(server, repo, `token-${a.deviceId}`)));
      expect(tail).toEqual(flowRecords(a.db, ticket.id).sort(byId));
    }, 60_000);
  }
});

describe("a workspace with no flow", () => {
  it("sends nothing it did not send before", async () => {
    const repo = randomUUID();
    const server = new FakeSyncServer({ repositoryId: repo });
    fleet = new Fleet(server, repo);
    const a = fleet.machine("a");
    a.store.createIssue({ title: "Before it connected" });
    await a.sync();
    a.use();
    const issue = a.store.createIssue({ title: "Plain" });
    a.store.checkoutIssue(issue.id, "bot");
    a.store.updateIssue(issue.id, { status: "done" }, "bot");
    await a.sync();
    expect(server.ops.length).toBeGreaterThan(3);
    for (const op of server.ops) {
      expect(FLOW_ENTITIES).not.toContain(op.entity);
      expect(Object.keys(op.payload as object).filter((key) => /flow/i.test(key))).toEqual([]);
      expect(Object.keys((op.payload as { collectionBases?: object }).collectionBases ?? {})).not.toContain("flowStateVersion");
    }
  }, 60_000);
});

describe("joining and restoring", () => {
  it("uploads the flows a workspace held before it connected", async () => {
    const repo = randomUUID();
    fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
    const prepared = fleet.prepare("a");
    const a = fleet.connect("a", prepared);
    const ticket = a.store.createIssue({ title: "Held" });
    a.store.checkoutIssue(ticket.id, "bot");
    const flow = createFlow(a.store, {}, "sam");
    const version = publish(a, flow.id, named("Held before"), "sam");
    setTicketFlow(a.store, ticket.id, at(flow.id, version.versionId, "build"), null, "bot");
    outcome(a, ticket.id, "checks", 1, "in_progress");
    addFlowProposal(a.store, { flowId: flow.id, baseVersionId: version.versionId, stored: named("Next"), note: null }, "bot");
    addFlowRecord(a.store, { issueId: ticket.id, type: "evidence", flowId: null, versionId: null, stage: null, round: null, session: null, provider: null, model: null, data: { command: "npm test", exitCode: 1, summary: null } }, "bot");
    const report = await a.sync();
    expect(report.seed!.uploadedByEntity).toMatchObject({ flow: 1, flowVersion: 1, flowPublication: 1, flowProposal: 1, flowStage: 1, flowRecord: 1 });
    const fresh = await expectConverged(a);
    expect(ticketFlowState(fresh.db, ticket.id)).toMatchObject({ flowStage: "checks", flowStateVersion: 2 });
  }, 60_000);

  for (const unsent of [false, true]) {
    it(`${unsent ? "keeps an unsent" : "rewinds a sent"} move made after the backup, with the version it pins`, async () => {
      const { repo, server, a, b, ticket, flow, version } = await twoDevices();
      a.use();
      await setBackupConsent(a.home, repo, true, { fetchImpl: server.fetch });
      const backup = await createBackup(a.home, repo, null, { fetchImpl: server.fetch });
      const later = publish(a, flow.id, named("After the backup"), "sam");
      await sync(a, b);
      const plain = (machine: Machine) => { machine.use(); return machine.store.createIssue({ title: "Never on a flow before" }); };
      const move = (machine: Machine, issueId: string, from: number | null) => {
        machine.use();
        setTicketFlow(machine.store, issueId, at(flow.id, later.versionId, "checks"), from, "bot");
      };
      move(b, ticket.id, 1);
      const other = plain(b);
      move(b, other.id, null);
      if (!unsent) await sync(b, a);

      a.use();
      await restoreFromBackup(a.db, a.home, repo, backup.backupId, { fetchImpl: server.fetch });
      await sync(a, b, a, b);
      const fresh = await expectConverged(a, b);
      const pinned = unsent ? later.versionId : version.versionId;
      for (const machine of [a, b, fresh]) {
        expect(ticketFlowState(machine.db, ticket.id)!.flowVersionId, machine.label).toBe(pinned);
        // Whatever a ticket is pinned to, the device can read.
        expect(flowVersions(machine.db, flow.id).map(({ versionId }) => versionId), machine.label).toContain(pinned);
      }
    }, 60_000);
  }

  it("rewinds a raised round cap on a ticket the first sync uploaded", async () => {
    const repo = randomUUID();
    const server = new FakeSyncServer({ repositoryId: repo });
    fleet = new Fleet(server, repo);
    const a = fleet.connect("a", fleet.prepare("a"));
    const ticket = a.store.createIssue({ title: "Held" });
    const off = a.store.createIssue({ title: "Taken off its flow" });
    const plain = a.store.createIssue({ title: "Never on one" });
    const flow = createFlow(a.store, {}, "sam");
    const version = publish(a, flow.id, named("Held before"), "sam");
    const place = at(flow.id, version.versionId, "build");
    setTicketFlow(a.store, ticket.id, place, null, "bot");
    setTicketFlow(a.store, off.id, place, null, "bot");
    setTicketFlow(a.store, off.id, { flowId: null, flowVersionId: null, flowStage: null, flowRound: null, flowCapExtra: null }, 1, "bot");
    await a.sync();
    // The first upload carries the state whole, or not at all.
    const flowKeys = (id: string) => Object.keys(server.ops.find((op) => op.entityId === id)!.payload as object).filter((key) => key.startsWith("flow"));
    expect([ticket, off, plain].map(({ id }) => flowKeys(id).length)).toEqual([7, 7, 0]);

    const b = fleet.machine("b");
    await b.sync();
    a.use();
    await setBackupConsent(a.home, repo, true, { fetchImpl: server.fetch });
    const backup = await createBackup(a.home, repo, null, { fetchImpl: server.fetch });
    setTicketFlow(a.store, ticket.id, { ...place, flowCapExtra: 2 }, 1, "sam");
    await sync(a, b);
    a.use();
    await restoreFromBackup(a.db, a.home, repo, backup.backupId, { fetchImpl: server.fetch });
    await sync(a, b, a, b);
    const fresh = await expectConverged(a, b);
    for (const machine of [a, b, fresh]) expect(ticketFlowState(machine.db, ticket.id), machine.label).toEqual({ ...place, flowStateVersion: 1 });
  }, 60_000);

  it("keeps the version an unsent draft is based on, and the ticket an unsent flow is for", async () => {
    const { repo, server, a, b, flow } = await twoDevices();
    a.use();
    await setBackupConsent(a.home, repo, true, { fetchImpl: server.fetch });
    const backup = await createBackup(a.home, repo, null, { fetchImpl: server.fetch });
    const second = publish(a, flow.id, named("After the backup"), "sam");
    const later = a.store.createIssue({ title: "After the backup" });
    await sync(a, b);
    b.use();
    updateFlow(b.store, flow.id, { draft: { stored: named("Draft"), baseVersionId: second.versionId, author: "blake", person: true, savedAt: "2026-12-01T10:00:00.000Z" } }, "blake");
    createFlow(b.store, { scope: { kind: "issue", id: later.id } }, "blake");
    a.use();
    await restoreFromBackup(a.db, a.home, repo, backup.backupId, { fetchImpl: server.fetch });
    await sync(a, b, a, b);
    const fresh = await expectConverged(a, b);
    for (const machine of [a, b, fresh]) {
      expect(readFlow(machine.db, flow.id)!.draft!.baseVersionId, machine.label).toBe(second.versionId);
      expect(flowVersions(machine.db, flow.id).map(({ versionId }) => versionId), machine.label).toContain(second.versionId);
      expect(machine.store.getIssue(later.id).title, machine.label).toBe("After the backup");
    }
  }, 60_000);

  it("closes a contested place whose version the restore took away", async () => {
    const { repo, server, a, b, ticket, flow } = await twoDevices();
    a.use();
    await setBackupConsent(a.home, repo, true, { fetchImpl: server.fetch });
    const backup = await createBackup(a.home, repo, null, { fetchImpl: server.fetch });
    const later = publish(a, flow.id, named("After the backup"), "sam");
    setTicketFlow(a.store, ticket.id, at(flow.id, later.versionId, "checks"), 1, "a");
    outcome(b, ticket.id, "approval", 1, "in_progress");
    await sync(a, b, a);
    expect(listConflicts(a.db).map(({ field }) => field)).toEqual(["flow"]);
    a.use();
    await restoreFromBackup(a.db, a.home, repo, backup.backupId, { fetchImpl: server.fetch });
    await sync(a, b, a, b);
    await expectConverged(a, b);
    for (const machine of [a, b]) expect(listConflicts(machine.db), machine.label).toEqual([]);
  }, 60_000);

  it("takes a ticket off a flow the restored epoch never put it on", async () => {
    const { repo, server, a, b, flow, version } = await twoDevices();
    a.use();
    const plain = a.store.createIssue({ title: "On no flow at the backup" });
    await sync(a, b);
    a.use();
    await setBackupConsent(a.home, repo, true, { fetchImpl: server.fetch });
    const backup = await createBackup(a.home, repo, null, { fetchImpl: server.fetch });
    setTicketFlow(a.store, plain.id, at(flow.id, version.versionId, "build"), null, "bot");
    await sync(a, b);
    a.use();
    await restoreFromBackup(a.db, a.home, repo, backup.backupId, { fetchImpl: server.fetch });
    await sync(a, b);
    const fresh = await expectConverged(a, b);
    for (const machine of [a, b, fresh]) expect(ticketFlowState(machine.db, plain.id)!.flowId).toBeNull();
  }, 60_000);
});

describe("an older protocol", () => {
  it("admits none of the flow entities, by the one table the client and the service share", () => {
    for (const entity of FLOW_ENTITIES) expect(minProtocolFor(entity), entity).toBe(7);
  });

  const read = (server: FakeSyncServer, repo: string, token: string, path: string, protocol: number) =>
    server.fetch(`${ENDPOINT}/v1/repos/${repo}${path}`, { headers: { authorization: `Bearer ${token}`, "staple-protocol": String(protocol) } });

  it("is served until the log holds a flow, then refused whole and told which version reads it", async () => {
    const repo = randomUUID();
    const server = new FakeSyncServer({ repositoryId: repo });
    fleet = new Fleet(server, repo);
    const a = fleet.machine("a");
    a.store.createIssue({ title: "Plain" });
    await a.sync();
    const token = `token-${a.deviceId}`;
    for (const path of ["/ops", "/snapshot"]) expect((await read(server, repo, token, path, 6)).status).toBe(200);
    a.use();
    createFlow(a.store, {}, "sam");
    await a.sync();
    for (const path of ["/ops", "/snapshot"]) {
      const refused = await read(server, repo, token, path, 6);
      expect(refused.status).toBe(426);
      expect(await refused.json()).toMatchObject({ code: "protocol_unsupported", requiredProtocol: 7 });
      expect((await read(server, repo, token, path, 7)).status).toBe(200);
    }
  }, 60_000);

  /** A protocol-6 service with master's fold: what a workspace meets before its service is updated. */
  function behindService() {
    const repo = randomUUID();
    const protocol = { min: 1, max: 6 };
    const server = new FakeSyncServer({ repositoryId: repo, protocol, foldVersion: 2 });
    fleet = new Fleet(server, repo);
    return { server, a: fleet.machine("a"), update: () => void (protocol.max = 7) };
  }
  const HELD = {
    message: "Queued flow changes require protocol 7, but your sync service supports up to 6. Ask the operator to upgrade your sync service first.",
    detail: { cloudCode: "protocol_unsupported", min: 1, max: 6, requiredProtocol: 7, entity: "flow", clientProtocol: 7 },
  };

  it("goes on syncing with a service behind it, until a flow is queued: then nothing goes, and it says why", async () => {
    const { server, a, update } = behindService();
    a.store.createIssue({ title: "Before any flow" });
    await a.sync();
    const sent = server.ops.length;
    expect(sent).toBeGreaterThan(0);
    a.use();
    a.store.createIssue({ title: "Queued ahead of it" });
    createFlow(a.store, {}, "sam");
    server.calls.length = 0;
    await expect(a.sync()).rejects.toMatchObject(HELD);
    expect(server.calls).toEqual(["GET /v1/capabilities"]);
    expect(server.ops).toHaveLength(sent);
    update();
    await a.sync();
    expect(server.ops.map(({ entity }) => entity)).toContain("flow");
  }, 60_000);

  it("holds a ticket's place in a flow back too, which travels on the ticket and needs the newer fold", async () => {
    const { server, a, update } = behindService();
    const ticket = a.store.createIssue({ title: "On a flow" });
    await a.sync();
    const sent = server.ops.length;
    a.use();
    setTicketFlow(a.store, ticket.id, at("flow-1", "fv_1", "build"), null, "bot");
    await expect(a.sync()).rejects.toMatchObject(HELD);
    expect(server.ops).toHaveLength(sent);
    update();
    await a.sync();
    expect(server.ops.at(-1)!.payload).toMatchObject({ flowStage: "build", flowStateVersion: 1 });
  }, 60_000);
});
