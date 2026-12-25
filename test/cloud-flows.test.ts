/**
 * Agent flows across devices (`design/sync.md`, "Flows"; protocol 7): the five entities and a
 * ticket's place in its flow, through the client applier, the service's fold and the tail fold.
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyToDatabase, operationToInput } from "../src/core/cloud/apply.js";
import { createBackup, restoreFromBackup, setBackupConsent } from "../src/core/cloud/backup.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { countQuarantined } from "../src/core/cloud/quarantine.js";
import { foldOperations } from "../src/core/cloud/tail-fold.js";
import type { RemoteOperation, SnapshotEntity } from "../src/core/cloud/wire.js";
import {
  FLOW_ENTITIES, flowProposals, flowRecords, flowRows, flowVersions, listFlows, readFlow, readFlowRow, stageHistory, ticketFlowState,
} from "../src/core/flow-records.js";
import {
  addFlowProposal, addFlowRecord, addFlowVersion, addStageEntry, createFlow, decideFlowProposal, setTicketFlow, updateFlow,
} from "../src/core/flow-store.js";
import { recordEvidence, recordFinding, recordReview } from "../src/core/flow-evidence-store.js";
import { flowReviewRecords } from "../src/core/flow-evidence.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { flowVersionId } from "../src/core/flows/version-id.js";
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
    updateFlow(machine.store, flowId, { headVersionId: version.versionId, draft: null }, actor);
    return version;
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
      machine.store.updateIssue(ticketId, { status }, machine.label);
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
      updateFlow(a.store, flow.id, { draft: { stored: named("Build, check, review"), baseVersionId: version.versionId, author: "sam", savedAt: "2026-12-01T10:00:00.000Z" } }, "sam");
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
      const broken = createFlow(b.store, { draft: { stored: "not a flow", baseVersionId: null, author: "blake", savedAt: "2026-12-01T10:00:00.000Z" } }, "blake");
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
    expect(ticketFlowState(a.db, FLOW_TICKET)).toEqual(ticket);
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

  it("refuses a version whose id is not its text's", async () => {
    const { a, flow, version } = await twoDevices();
    const stored = named("Another text");
    expect(() => applyToDatabase(a.db, {
      entity: "flowVersion", entityId: `${flow.id}/${version.versionId}`, verb: "create", payload: { ...version, stored }, actor: "x", deviceId: "other", at: version.publishedAt, opId: "op",
    })).toThrow(/hashes to another id/);
    expect(flowVersions(a.db, flow.id)).toEqual([version]);
  }, 60_000);

  it("sets history aside until its ticket arrives, and an edit until the flow does", async () => {
    const { a, b, flow, version } = await twoDevices();
    const ticket = randomUUID();
    const [, created, , , edited] = FLOW_OPS;
    const stage = { ...FLOW_FOLDED.flowStage, issueId: ticket, flowId: flow.id, versionId: version.versionId };
    const send = async (...ops: Array<{ entity: string; entityId: string; verb: string; payload: object }>) => {
      const { epoch } = b.db.prepare("SELECT epoch FROM sync_state").get() as { epoch: number };
      const schema = Number((b.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value);
      const response = await fleet!.server.fetch(`${ENDPOINT}/v1/repos/${fleet!.repositoryId}/ops`, {
        method: "POST",
        headers: { authorization: "Bearer token-raw", "staple-protocol": "7", "staple-device": "device-raw", "content-type": "application/json" },
        body: JSON.stringify({
          protocol: 7, deviceId: "device-raw",
          ops: ops.map((op) => ({
            ...op, opId: `raw-${sent += 1}`, repoId: fleet!.repositoryId, protocol: 7, schema, epoch, baseVersion: op.verb === "create" ? null : 1,
            deviceId: "device-raw", actor: "raw", clientSeq: sent, createdAt: "2026-12-01T12:00:00.000Z",
          })),
        }),
      });
      expect(response.status, await response.clone().text()).toBe(200);
    };
    let sent = 0;
    fleet!.server.enroll("device-raw", "token-raw");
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
    }
  }, 60_000);

  it("keeps the first of two rows written under one history id, and says another was refused", async () => {
    const { a, ticket } = await twoDevices();
    const entry = outcome(a, ticket.id, "checks", 1, "in_progress");
    const { id, ...payload } = entry;
    const input = { entity: "flowStage", entityId: id, verb: "create", actor: "x", deviceId: "other", at: entry.at, opId: "op-other" };
    expect(applyToDatabase(a.db, { ...input, payload })).toBe(false);
    expect(a.db.prepare("SELECT 1 FROM events WHERE kind = 'flow_history_refused'").all()).toEqual([]);

    const rewrite = { ...payload, outcome: "changes" };
    a.db.exec("BEGIN");
    expect(applyToDatabase(a.db, { ...input, payload: rewrite })).toBe(false);
    a.db.exec("COMMIT");
    expect(stageHistory(a.db, ticket.id)).toEqual([entry]);
    expect(a.db.prepare("SELECT issue_id FROM events WHERE kind = 'flow_history_refused'").all()).toEqual([{ issue_id: ticket.id }]);
    expect(() => addStageEntry(a.store, { ...rewrite, id }, entry.actor)).toThrow(/never rewritten/);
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
    resolveConflict(b.db, { id: conflict!.id, choice: "remote", actor: "sam" });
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
      expect(listConflicts(machine.db).map(({ field }) => field).sort()).toEqual(["end", "flow", "status"]);
      expect(stageHistory(machine.db, ticket.id).map(({ toStage }) => toStage).sort()).toEqual(["approval", "build"]);
    }
    const conflict = listConflicts(a.db).find(({ field }) => field === "flow")!;
    expect(conflict).toMatchObject({
      localValue: { flowId: flow.id, flowVersionId: version.versionId, flowStage: "approval", flowRound: 1, flowStateVersion: 2 },
      remoteValue: { flowStage: "build", flowRound: 2, flowStateVersion: 2 },
      baseValue: { flowStage: "build", flowRound: 1, flowStateVersion: 1 },
    });
    // Neither side was overwritten.
    expect(ticketFlowState(a.db, ticket.id)).toMatchObject({ flowStage: "approval", flowRound: 1 });
    expect(ticketFlowState(b.db, ticket.id)).toMatchObject({ flowStage: "build", flowRound: 2 });

    // One decision settles the stage, the status it came with and the end of the work.
    a.use();
    resolveConflict(a.db, { id: conflict.id, choice: "remote", actor: "sam" });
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

  it("refuses a move made from an old read, and never reuses a state version", async () => {
    const { a, ticket, flow, version } = await twoDevices();
    a.use();
    expect(() => setTicketFlow(a.store, ticket.id, at(flow.id, version.versionId, "checks"), 7, "a")).toThrow(/moved in its flow/);
    const off = setTicketFlow(a.store, ticket.id, { flowId: null, flowVersionId: null, flowStage: null, flowRound: null, flowCapExtra: null }, 1, "a");
    expect(off.flowStateVersion).toBe(2);
  }, 60_000);

  it("sends all six fields whenever one changes", async () => {
    const { a, server, ticket, flow, version } = await twoDevices();
    a.use();
    a.store.journaled(() => a.db.prepare("UPDATE issues SET flow_cap_extra = 1 WHERE id = ?").run(ticket.id));
    await a.sync();
    expect(server.ops.at(-1)!.payload).toMatchObject({ ...at(flow.id, version.versionId, "build"), flowCapExtra: 1, flowStateVersion: 1 });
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
    expect(report.seed!.uploadedByEntity).toMatchObject({ flow: 1, flowVersion: 1, flowProposal: 1, flowStage: 1, flowRecord: 1 });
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

  it("never sends this build's operations to a Worker that tops out at protocol 6", async () => {
    const repo = randomUUID();
    fleet = new Fleet(new FakeSyncServer({ repositoryId: repo, protocol: { min: 1, max: 6 } }), repo);
    const a = fleet.machine("a");
    a.store.createIssue({ title: "Held back" });
    await expect(a.sync()).rejects.toMatchObject({ detail: { cloudCode: "protocol_unsupported", min: 1, max: 6 } });
    expect(fleet.server.ops).toHaveLength(0);
  }, 60_000);
});
