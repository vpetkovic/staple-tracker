/**
 * Flow actions made on two devices apart (`core/flow-actions.ts` over `design/sync.md`, "Flows"):
 * a draft edited on both is a conflict and never an overwrite, publishes and proposals lose no
 * version, and a device that joins afterwards says the same as the ones that were there.
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { foldOperations } from "../src/core/cloud/tail-fold.js";
import type { RemoteOperation } from "../src/core/cloud/wire.js";
import { readFlows, writeFlows, type FlowActor, type FlowSummary } from "../src/core/flow-actions.js";
import { readFlowRow } from "../src/core/flow-records.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";
import { buildAndReview } from "./flow-fixtures.js";

let fleet: Fleet | undefined;
afterEach(() => {
  fleet?.close();
  fleet = undefined;
});

const SAM: FlowActor = { actor: "sam", person: { via: "flows" } };
const BOT: FlowActor = { actor: "bot" };
const named = (name: string) => serializeFlow({ ...buildAndReview, name });

function write(machine: Machine, action: string, command: Record<string, unknown>, by = SAM): any {
  machine.use();
  return writeFlows(machine.store, { action, ...command }, by);
}
const read = (machine: Machine, action: string, command: Record<string, unknown>): any => readFlows(machine.store, { action, ...command });
const revision = (machine: Machine, flow: string): string => read(machine, "show", { flow }).revision;
const save = (machine: Machine, flow: string, name: string) => write(machine, "draft", { flow, stored: named(name), baseRevision: revision(machine, flow) });
const publish = (machine: Machine, flow: string, more = {}) => write(machine, "publish", { flow, baseRevision: revision(machine, flow), note: `From ${machine.label}`, ...more });
const contested = (machine: Machine) => listConflicts(machine.db).map(({ entity, field }) => `${entity}.${field}`).sort();

async function sync(...machines: Machine[]): Promise<void> {
  for (const machine of machines) await machine.sync();
}

/** Two devices holding one published flow that applies to one ticket. */
async function twoDevices() {
  const repo = randomUUID();
  const server = new FakeSyncServer({ repositoryId: repo });
  fleet = new Fleet(server, repo);
  const a = fleet.machine("a");
  a.use();
  const ticket = a.store.createIssue({ title: "Export the report" });
  const { flow } = write(a, "duplicate", { flow: "staple-default" }) as { flow: FlowSummary };
  save(a, flow.id, "Build and review");
  publish(a, flow.id, { scope: ticket.identifier });
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  return { server, a, b, ticket, flow: flow.id };
}

/** Every device, one that joins now and the folded log say the same of the flow. */
async function expectConverged(server: FakeSyncServer, flow: string, ...machines: Machine[]) {
  const fresh = fleet!.machine(`fresh-${randomUUID().slice(0, 4)}`);
  await fresh.sync();
  const said = (machine: Machine) => ({ show: read(machine, "show", { flow }), versions: read(machine, "versions", { flow }) });
  for (const machine of [...machines, fresh]) expect(said(machine), machine.label).toEqual(said(machines[0]!));
  const folded = foldOperations(server.ops.map((op) => ({ ...op, serverTs: 0 }) as unknown as RemoteOperation));
  expect(folded.find(({ entityId }) => entityId === flow)!.state).toEqual(readFlowRow(machines[0]!.db, "flow", flow));
  return said(fresh);
}

describe("flow actions on two devices apart", () => {
  it("reach the other device as they were made", async () => {
    const { server, a, b, ticket, flow } = await twoDevices();
    write(b, "propose", { flow, stored: named("Proposed"), note: "Adds a check" }, BOT);
    save(a, flow, "Second");
    await sync(a, b, a);
    const { show } = await expectConverged(server, flow, a, b);
    expect(show).toMatchObject({ appliesTo: [{ ref: ticket.identifier }], published: { number: 1 }, draft: { name: "Second", author: "sam" }, waitingProposals: 1 });
    expect(read(b, "resolve", { ref: ticket.identifier }).flow).toMatchObject({ flowId: flow, number: 1, source: { kind: "ticket" } });
  }, 60_000);

  for (const first of ["a", "b"] as const) {
    it(`keep both drafts and ask a person which stands (${first} first)`, async () => {
      const { server, a, b, flow } = await twoDevices();
      save(a, flow, "From A");
      save(b, flow, "From B");
      await sync(...(first === "a" ? [a, b, a] : [b, a, b]));
      for (const machine of [a, b]) {
        expect(contested(machine)).toEqual(["flow.draft"]);
        expect(read(machine, "show", { flow }).draft.name).toBe(`From ${machine.label.toUpperCase()}`);
      }
      const { id } = listConflicts(b.db)[0]!;
      b.use();
      expect(() => resolveConflict(b.db, { id, choice: "remote", actor: "bot" })).toThrow(/^Only a person can settle/);
      expect(() => resolveConflict(b.db, { id, choice: "custom", value: null, actor: "sam", person: { via: "cli" } })).toThrow(/Take one side/);
      resolveConflict(b.db, { id, choice: "remote", actor: "sam", person: { via: "cli" } });
      await sync(b, a, b);
      const { show } = await expectConverged(server, flow, a, b);
      expect(show.draft.name).toBe("From A");
      expect([...contested(a), ...contested(b)]).toEqual([]);
    }, 60_000);

    it(`refuse a draft made on the version the other device has replaced (${first} first)`, async () => {
      const { server, a, b, flow } = await twoDevices();
      save(a, flow, "Same on both");
      await sync(a, b);
      const readAt = revision(b, flow);
      write(b, "propose", { flow, stored: named("Proposed"), note: "Adds a check" }, BOT);
      publish(a, flow);
      await sync(...(first === "a" ? [a, b, a] : [b, a, b]));
      expect(() => write(b, "draft", { flow, stored: named("Late"), baseRevision: readAt })).toThrow(expect.objectContaining({ code: "revision_conflict" }));
      const { show } = await expectConverged(server, flow, a, b);
      expect(show).toMatchObject({ name: "Same on both", published: { number: 2 }, draft: null, proposals: [{ stale: true }] });
    }, 60_000);
  }

  it("keep both versions published apart, and one device's word for which is in effect until a person says", async () => {
    const { server, a, b, flow } = await twoDevices();
    save(a, flow, "From A");
    save(b, flow, "From B");
    const [fromA, fromB] = [publish(a, flow).version, publish(b, flow).version];
    expect(fromA.versionId).not.toBe(fromB.versionId);
    await sync(a, b, a);
    for (const machine of [a, b]) {
      expect(contested(machine)).toContain("flow.headVersionId");
      const { versions } = read(machine, "versions", { flow });
      expect(versions.map((held: { versionId: string }) => held.versionId)).toEqual(expect.arrayContaining([fromA.versionId, fromB.versionId]));
    }
    a.use();
    for (const conflict of listConflicts(a.db)) resolveConflict(a.db, { id: conflict.id, choice: "local", actor: "sam", person: { via: "cli" } });
    await sync(a, b, a);
    const { show, versions } = await expectConverged(server, flow, a, b);
    expect(show).toMatchObject({ name: "From A", published: { versionId: fromA.versionId } });
    expect(versions.versions).toHaveLength(3);
  }, 60_000);

  it("agree on a proposal both dismissed, and ask when one published it", async () => {
    const { server, a, b, flow } = await twoDevices();
    const ids = ["One", "Two"].map((name) => write(a, "propose", { flow, stored: named(name), note: "Why" }, BOT).proposal.id as string);
    await sync(a, b);
    for (const machine of [a, b]) write(machine, "dismiss", { flow, proposal: ids[0], note: `From ${machine.label}` });
    publish(a, flow, { proposal: ids[1] });
    write(b, "dismiss", { flow, proposal: ids[1] });
    await sync(a, b, a);
    expect(contested(a)).toEqual(["flowProposal.decision"]);
    a.use();
    expect(() => resolveConflict(a.db, { id: listConflicts(a.db)[0]!.id, choice: "remote", actor: "sam" })).toThrow(/^Only a person can settle/);
    resolveConflict(a.db, { id: listConflicts(a.db)[0]!.id, choice: "local", actor: "sam", person: { via: "cli" } });
    await sync(a, b, a);
    const { show } = await expectConverged(server, flow, a, b);
    expect(show.proposals.map((proposal: { decision: { state: string } }) => proposal.decision.state)).toEqual(["dismissed", "published"]);
  }, 60_000);

  for (const first of ["a", "b"] as const) {
    it(`say on both who took the flow back to a version, and why (${first} first)`, async () => {
      const { server, a, b, flow } = await twoDevices();
      save(a, flow, "Second");
      publish(a, flow);
      write(a, "restore", { flow, version: "1", baseRevision: revision(a, flow) });
      publish(a, flow, { note: "The second broke reviews" });
      write(b, "propose", { flow, stored: named("Proposed"), note: "Adds a check" }, BOT);
      await sync(...(first === "a" ? [a, b, a] : [b, a, b]));
      const { show, versions } = await expectConverged(server, flow, a, b);
      expect(show.published).toMatchObject({ number: 1, author: "sam", note: "The second broke reviews" });
      expect(versions.versions[0].publications.map((each: { note: string }) => each.note)).toEqual(["The second broke reviews", "From a"]);
      expect(contested(b)).toEqual([]);
    }, 60_000);
  }

  it("leave no ticket on a flow one removed as the other set it, and say the setting names it", async () => {
    const { a, b, flow } = await twoDevices();
    write(a, "remove", { flow });
    write(b, "scope", { flow, scope: "workspace" });
    await sync(a, b, a);
    for (const machine of [a, b]) {
      machine.use();
      const ticket = machine.store.createIssue({ title: `New on ${machine.label}` });
      expect(machine.store.getSetting("flows.default")).toBe(flow);
      expect(read(machine, "resolve", { ref: ticket.identifier })).toMatchObject({
        flow: { flowId: "staple-default" }, ignored: [{ flowId: flow, name: "Build and review", source: { kind: "workspace" }, reason: "removed" }],
      });
    }
  }, 60_000);

  it("settle a contested default on a flow, never on nothing", async () => {
    const { a, b, flow } = await twoDevices();
    const { flow: other } = write(a, "duplicate", { flow });
    publish(a, other.id);
    await sync(a, b);
    write(a, "scope", { flow, scope: "workspace" });
    write(b, "scope", { flow: other.id, scope: "workspace" });
    await sync(a, b, a);
    const { id } = listConflicts(a.db).find(({ entity }) => entity === "setting")!;
    a.use();
    expect(() => resolveConflict(a.db, { id, choice: "custom", value: "", actor: "sam", person: { via: "cli" } })).toThrow(/must name a flow/);
  }, 60_000);

  it("retire a flow everywhere its ticket is gone, whoever deleted it", async () => {
    const { server, a, b, ticket, flow } = await twoDevices();
    a.use();
    a.store.journaled(() => {
      a.db.prepare("DELETE FROM issues WHERE id = ?").run(ticket.id);
      a.store.journal.record({ entity: "issue", entityId: ticket.id, verb: "delete", payload: {}, actor: "sam" });
    });
    await sync(a, b, a);
    const { show } = await expectConverged(server, flow, a, b);
    expect(show).toMatchObject({ retired: true, appliesTo: [], published: { number: 1 } });
  }, 60_000);

  it("carry the settings that point at a flow", async () => {
    const { a, b, flow } = await twoDevices();
    write(a, "scope", { flow, scope: "kind:bug" });
    await sync(a, b);
    b.use();
    const bug = b.store.createIssue({ title: "Broken", kind: "bug" });
    expect(read(b, "resolve", { ref: bug.identifier }).flow).toMatchObject({ flowId: flow, source: { kind: "kind", ref: "bug" } });
    b.store.removeKind("bug", { migrateTo: "task" }, "bot");
    await sync(b, a);
    expect(a.store.getSetting("flows.byKind")).toEqual({});
  }, 60_000);
});
