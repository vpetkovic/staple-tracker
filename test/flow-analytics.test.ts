/**
 * The Flows lens' figures (`core/analytics/flows.ts`), from tickets walked through real flows under
 * a clock of the test's own, and what the read of them costs and leaves out.
 */
import { StatementSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowsReport } from "../src/core/analytics/contract.js";
import { readFlowInsights, type AnalyticsScope } from "../src/core/analytics/service.js";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { openDb } from "../src/core/db.js";
import { writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { allowRound, recordOutcome, type OutcomeInput } from "../src/core/flow-outcomes.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { issueEffort } from "../src/core/telemetry/effort.js";
import { setClock, type Issue } from "../src/core/types.js";
import { buildAndReview, withStage } from "./flow-fixtures.js";

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
const BOT: FlowActor = { actor: "bot" };
/** Tuesday morning. Every time below is hours after it. */
const T0 = Date.parse("2026-12-01T09:00:00.000Z");
let clock = T0;
const at = (hours: number): void => void (clock = T0 + hours * 3_600_000);

/** One workspace, its flow, and the few things that happen to a ticket. */
class World {
  readonly store: WorkspaceStore;
  flow = "";
  constructor(readonly slug: string, readonly prefix: string) {
    const db = openDb(":memory:");
    migrateWorkspace(db);
    this.store = new WorkspaceStore(db, slug, prefix);
  }
  private act = (action: string, command: Record<string, unknown>): any => writeFlows(this.store, { action, ...command }, SAM);
  private revision = 0 as unknown as string;
  publish(flow: Flow, more: Record<string, unknown> = {}): string {
    if (this.flow === "") ({ id: this.flow, revision: this.revision } = this.act("duplicate", { flow: "staple-default" }).flow);
    const { revision } = this.act("draft", { flow: this.flow, stored: serializeFlow(flow), baseRevision: this.revision }).flow;
    const done = this.act("publish", { flow: this.flow, note: "Next", baseRevision: revision, scope: "workspace", replace: true, ...more });
    this.revision = done.flow.revision;
    return done.flow.versionId ?? done.version?.versionId;
  }
  claim(title: string, agent = "bot"): Issue {
    const { id } = this.store.createIssue({ title, allowDuplicate: true });
    this.store.checkoutIssue(id, agent);
    return this.store.getIssue(id);
  }
  again = (ticket: Issue): void => void this.store.checkoutIssue(ticket.id, "bot");
  log = (ticket: Issue): void => void writeCheckpoint(this.store, ticket.id, { done: "built", next: "ship", filesTouched: "a.ts" }, "bot");
  record = (ticket: Issue, outcome: string, by = BOT, input: Partial<OutcomeInput> = {}) => recordOutcome(this.store, ticket.id, { outcome, ...input }, by);
  refused = async (ticket: Issue, outcome: string, by = BOT): Promise<void> => void (await expect(this.record(ticket, outcome, by)).rejects.toThrow(/refused/));
}

const scopeOf = (...worlds: World[]): AnalyticsScope => ({
  kind: worlds.length > 1 ? "hub" : "workspace",
  sources: worlds.map(({ slug, prefix, store }) => ({ slug, prefix, db: store.db })),
  refs: worlds.map(({ slug, prefix }) => ({ slug, prefix, available: true })),
});
const PERIOD = { from: "2026-12-01", to: "2026-12-07", tz: "UTC", now: "2026-12-07T09:00:00.000Z" };
const read = (worlds: World | World[], more: Partial<Parameters<typeof readFlowInsights>[1]> = {}): FlowsReport => readFlowInsights(scopeOf(...[worlds].flat()), { ...PERIOD, ...more });

beforeEach(() => {
  at(0);
  setClock(() => clock);
});
afterEach(() => setClock(null));

/** Build 2h, Checks 1h, Approval 5h: done at 8h in one round. */
async function straight(world: World, start: number, title = "Export the report"): Promise<Issue> {
  at(start);
  const ticket = world.claim(title);
  at(start + 2);
  world.log(ticket);
  await world.record(ticket, "done");
  at(start + 3);
  await world.record(ticket, "pass");
  at(start + 8);
  await world.record(ticket, "pass", SAM);
  return ticket;
}

/** Sent back once by a failed check: done at 10h in two rounds. Build 2h and 3h, Checks 1h and 1h, Approval 3h. */
async function twice(world: World, start: number): Promise<Issue> {
  at(start);
  const ticket = world.claim("Name the columns");
  at(start + 2);
  world.log(ticket);
  await world.record(ticket, "done");
  at(start + 3);
  await world.record(ticket, "fail");
  at(start + 6);
  world.log(ticket);
  await world.record(ticket, "done");
  at(start + 7);
  await world.record(ticket, "pass");
  at(start + 10);
  await world.record(ticket, "pass", SAM);
  return ticket;
}

describe("the figures", () => {
  it("count the finished tickets once, from the claim, with their rounds and their days", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const one = await straight(world, 0);
    const two = await twice(world, 24);
    const three = await straight(world, 48, "Sort by name");
    const { finished, rounds, series } = read(world);
    expect(finished).toEqual({ count: 3, pastFlow: 0, medianHours: 8, averageRounds: 1.33, tickets: [one.identifier, two.identifier, three.identifier] });
    expect(rounds).toEqual([{ rounds: 1, count: 2, tickets: [one.identifier, three.identifier] }, { rounds: 2, count: 1, tickets: [two.identifier] }]);
    expect(series.map(({ start, finished: n, tickets }) => [start, n, tickets])).toEqual([
      ["2026-12-01", 1, [one.identifier]], ["2026-12-02", 1, [two.identifier]], ["2026-12-03", 1, [three.identifier]], ["2026-12-04", 0, []], ["2026-12-05", 0, []], ["2026-12-06", 0, []], ["2026-12-07", 0, []],
    ]);
    // Another period has its own.
    expect(read(world, { from: "2026-12-02", to: "2026-12-02" }).finished).toMatchObject({ count: 1, tickets: [two.identifier] });
  });

  it("count a ticket a person closed past the flow, say so, and drop one that was reopened", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const ticket = world.claim("Export the report");
    at(4);
    world.store.updateIssue(ticket.id, { status: "done" }, "sam", undefined, { person: { via: "cli" } });
    expect(read(world)).toMatchObject({ finished: { count: 1, pastFlow: 1, medianHours: 4 }, stages: [{ name: "Build", visits: 1, medianHours: 4 }], waiting: [] });
    at(6);
    world.store.updateIssue(ticket.id, { status: "todo" }, "sam", undefined, { person: { via: "cli" } });
    const reopened = read(world, { now: "2026-12-01T17:00:00.000Z" });
    expect(reopened.finished).toMatchObject({ count: 0, medianHours: null, averageRounds: null });
    expect(reopened.waiting).toMatchObject([{ identifier: ticket.identifier, stage: "Build", hours: 2 }]);
  });

  it("say how long a visit to each stage takes and how much of it an agent worked, a person's stage without", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const one = await straight(world, 0);
    const two = await twice(world, 24);
    const { stages, skewedVisits } = read(world);
    const [workspace, flowId] = ["orchard", world.flow];
    expect(stages).toEqual([
      // The second Build began in an attempt that had not ended, so it is worked throughout.
      { workspace, flowId, stage: "build", name: "Build", person: false, visits: 3, medianHours: 2, medianAgentHours: 2, tickets: [one.identifier, two.identifier] },
      { workspace, flowId, stage: "checks", name: "Checks", person: false, visits: 3, medianHours: 1, medianAgentHours: 1, tickets: [one.identifier, two.identifier] },
      { workspace, flowId, stage: "approval", name: "Approval", person: true, visits: 2, medianHours: 3, medianAgentHours: null, tickets: [one.identifier, two.identifier] },
    ]);
    expect(skewedVisits).toBe(0);
  });

  it("leave the time nobody held a ticket out of the agent's", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const ticket = world.claim("Export the report");
    at(1);
    world.store.releaseIssue(ticket.id, "bot");
    at(5);
    world.again(ticket);
    at(6);
    world.store.recordAttemptEvent(ticket.id, "pause", "bot", { reason: "operator" });
    at(9);
    world.store.recordAttemptEvent(ticket.id, "resume", "bot", {});
    at(10);
    world.log(ticket);
    await world.record(ticket, "done");
    expect(read(world).stages).toMatchObject([{ name: "Build", medianHours: 10, medianAgentHours: 3 }]);
  });

  it("count at most twelve hours of one attempt, whatever its pauses", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const ticket = world.claim("Export the report");
    at(5);
    world.store.recordAttemptEvent(ticket.id, "pause", "bot", { reason: "operator" });
    at(6);
    world.store.recordAttemptEvent(ticket.id, "resume", "bot", {});
    at(40);
    world.log(ticket);
    await world.record(ticket, "done");
    expect(read(world).stages).toMatchObject([{ name: "Build", medianHours: 40, medianAgentHours: 12 }]);
  });

  it("count what gates refused by gate, of the outcomes each held", async () => {
    const world = new World("orchard", "APP");
    world.publish(withStage("build", { gates: [{ kind: "worklog-current", fields: {} }, { kind: "branch-set", fields: {} }] }));
    const one = world.claim("Export the report");
    at(1);
    await world.refused(one, "done"); // no worklog, no branch
    // The same again with nothing changed is not a second refusal.
    await world.refused(one, "done");
    world.log(one);
    at(2);
    await world.refused(one, "done"); // no branch
    world.store.updateIssue(one.id, { branch: "feature/report" } as never, "bot");
    at(3);
    await world.record(one, "done").catch(() => undefined);
    const { refusals, gates } = read(world);
    expect(refusals.tickets).toEqual([one.identifier]);
    expect(refusals).toMatchObject({ count: 2 });
    expect(gates.map(({ gate, label, refused, missing }) => [gate, label, refused, missing])).toEqual([["branch-set", "Branch recorded", 2, 2], ["worklog-current", "Worklog current", 1, 1]]);
    for (const { of } of gates) expect(of).toBe(refusals.outcomes);
  });

  it("hold an outcome that sends work back to the mandatory gates alone, and count one no path takes", async () => {
    const world = new World("orchard", "APP");
    world.publish(withStage("checks", { gates: [{ kind: "worklog-current", fields: {} }, { kind: "check-evidence", fields: {} }] }));
    const ticket = world.claim("Export the report");
    world.log(ticket);
    at(1);
    await world.record(ticket, "done");
    await world.refused(ticket, "pass"); // no evidence
    at(2);
    // The same missing evidence does not hold an outcome that says the check failed.
    await world.record(ticket, "fail");
    const evidence = { gate: "check-evidence", label: "Check output recorded", refused: 1, of: 1, missing: 1, unverifiable: 0, tickets: [ticket.identifier] };
    expect(read(world)).toMatchObject({ refusals: { count: 1, outcomes: 3 }, gates: [evidence] });
    // A newer Staple published conditions this one cannot read.
    world.store.db.prepare(`UPDATE flow_versions SET stored = replace(stored, '"kind":"label"', '"kind":"moon"')`).run();
    world.log(ticket);
    at(3);
    await world.refused(ticket, "done");
    expect(read(world).gates).toEqual([evidence, { gate: null, label: "No path takes it", refused: 1, of: 4, missing: 0, unverifiable: 0, tickets: [ticket.identifier] }]);
  });

  it("name the tickets that reached the round cap and who they went to", async () => {
    const world = new World("orchard", "APP");
    world.publish({ ...buildAndReview, fields: { ...buildAndReview.fields, roundCap: 1 } });
    const blocked = world.claim("Export the report");
    world.log(blocked);
    await world.record(blocked, "done");
    at(1);
    await world.record(blocked, "fail");
    expect(read(world)).toMatchObject({
      caps: { tickets: [blocked.identifier], rows: [{ workspace: "orchard", identifier: blocked.identifier, at: expect.stringMatching(/^2026-12-01T10:00:00/), stage: "Checks", escalatedTo: "sam" }] },
      waiting: [{ identifier: blocked.identifier, stage: "Checks", atCap: true, person: false }],
    });
    at(2);
    allowRound(world.store, blocked.id, SAM);
    // The round a person allowed is not another time at the cap.
    expect(read(world)).toMatchObject({ caps: { rows: [{ stage: "Checks" }] }, waiting: [{ stage: "Build", round: 2, atCap: false }] });
    expect(read(world).caps.rows).toHaveLength(1);
  });

  it("count the tickets moved between versions, which go on with their visit, and narrow to one version", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const ticket = world.claim("Export the report");
    at(3);
    world.publish({ ...buildAndReview, name: "Build, check and review" });
    const { flows } = read(world);
    const [first, second] = flows[0]!.versions;
    expect(flows).toEqual([{ workspace: "orchard", flowId: world.flow, name: "Build, check and review", versions: [{ versionId: expect.any(String), number: 1 }, { versionId: expect.any(String), number: 2 }] }]);
    writeFlows(world.store, { action: "move", flow: world.flow, version: "current", moves: [{ ref: ticket.identifier, stateVersion: 1 }] }, SAM);
    at(4);
    world.log(ticket);
    await world.record(ticket, "done");
    const flow = `orchard:${world.flow}`;
    const report = read(world, { flow });
    expect(report.moves).toEqual([{ workspace: "orchard", flowId: world.flow, from: 1, to: 2, count: 1, lastAt: expect.stringMatching(/^2026-12-01T12:00:00/), tickets: [ticket.identifier] }]);
    expect(report.stages).toMatchObject([{ name: "Build", visits: 1, medianHours: 4 }]);
    expect(report.selected).toEqual({ workspace: "orchard", flowId: world.flow, versionId: null });
    // The visit ended under the second version, and the move belongs to both.
    expect(read(world, { flow, version: first!.versionId })).toMatchObject({ stages: [], waiting: [], refusals: { outcomes: 0 }, moves: [{ from: 1, to: 2 }], selected: { versionId: first!.versionId } });
    expect(read(world, { flow, version: second!.versionId })).toMatchObject({ stages: [{ name: "Build" }], waiting: [{ stage: "Checks" }], moves: [{ from: 1, to: 2 }] });
  });

  it("list what waits now, longest first, whatever the period", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const early = world.claim("Export the report");
    at(2);
    const person = world.claim("Name the columns");
    world.log(person);
    await world.record(person, "done");
    at(5);
    await world.record(person, "pass");
    await straight(world, 6);
    const { waiting } = read(world, { from: "2026-12-05", to: "2026-12-07" });
    expect(waiting).toMatchObject([
      { workspace: "orchard", identifier: early.identifier, title: "Export the report", stage: "Build", person: false, round: 1, atCap: false, since: "2026-12-01T09:00:00.000Z", hours: 144 },
      { identifier: person.identifier, stage: "Approval", person: true, hours: 139 },
    ]);
  });
});

it("counts a visit between clocks that disagree for no less than nothing, never overlapping the next, and flags it", async () => {
  const world = new World("orchard", "APP");
  world.publish(buildAndReview);
  const ticket = await straight(world, 10);
  // The device that recorded Build's outcome was five hours behind the one that claimed the ticket.
  world.store.db.prepare("UPDATE flow_stage_entries SET at = ? WHERE issue_id = ? AND outcome = 'done'").run(new Date(T0 + 5 * 3_600_000).toISOString(), ticket.id);
  const report = read(world);
  // Checks begins where Build did, and still ends at 13h: together they are the three hours there were.
  expect(report.stages.map(({ name, medianHours }) => [name, medianHours])).toEqual([["Build", 0], ["Checks", 3], ["Approval", 5]]);
  expect(report.stages[1]).toMatchObject({ medianAgentHours: 3 });
  expect(report.skewedVisits).toBe(2);
  expect(report.finished).toMatchObject({ count: 1, medianHours: 8 });
});

it("reads an attempt's end as every other reading of effort does", async () => {
  const world = new World("orchard", "APP");
  world.publish(buildAndReview);
  const ticket = world.claim("Export the report");
  at(2);
  world.store.addComment(ticket.id, "Half way", "bot");
  at(5);
  // Taken over: the first attempt ended at its last sign of work, not here.
  world.store.checkoutIssue(ticket.id, "second", undefined, { stealIfIdleSeconds: 60 });
  at(7);
  writeCheckpoint(world.store, ticket.id, { done: "built", next: "ship", filesTouched: "a.ts" }, "second");
  await world.record(ticket, "done", { actor: "second" });
  const { workers } = issueEffort(world.store.db, ticket.id);
  expect(workers.attempts).toHaveLength(2);
  expect(read(world).stages).toMatchObject([{ name: "Build", medianHours: 7, medianAgentHours: workers.seconds! / 3600 }]);
});

describe("the scope", () => {
  it("keeps one flow id in two workspaces apart, and narrows to one of them", async () => {
    const [orchard, bakery] = [new World("orchard", "ORC"), new World("bakery", "BAK")];
    orchard.publish(buildAndReview);
    bakery.publish(buildAndReview);
    await straight(orchard, 0);
    await twice(bakery, 0);
    // What a workspace set up from another's export looks like: the same id in both.
    for (const table of ["flow_versions", "flow_publications", "flow_proposals"]) bakery.store.db.prepare(`UPDATE ${table} SET flow_id = ?`).run(orchard.flow);
    bakery.store.db.prepare("UPDATE flows SET id = ?").run(orchard.flow);
    bakery.store.db.prepare("UPDATE flow_stage_entries SET flow_id = ?").run(orchard.flow);
    bakery.store.db.prepare("UPDATE issues SET flow_id = ? WHERE flow_id IS NOT NULL").run(orchard.flow);
    const report = read([orchard, bakery]);
    expect(report.flows.map(({ workspace, flowId }) => [workspace, flowId])).toEqual([["orchard", orchard.flow], ["bakery", orchard.flow]]);
    expect(report.stages.map(({ workspace, name, visits }) => [workspace, name, visits])).toEqual([
      ["orchard", "Build", 1], ["orchard", "Checks", 1], ["orchard", "Approval", 1], ["bakery", "Build", 2], ["bakery", "Checks", 2], ["bakery", "Approval", 1],
    ]);
    expect(report.finished.tickets).toEqual(["ORC-1", "BAK-1"]);
    const one = read([orchard, bakery], { flow: `bakery:${orchard.flow}` });
    expect(one.finished.tickets).toEqual(["BAK-1"]);
    expect(one.stages.every(({ workspace }) => workspace === "bakery")).toBe(true);
  });

  it("answers for every flow when the one asked for is not there, and says so", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    await straight(world, 0);
    expect(read(world, { flow: "orchard:gone" })).toMatchObject({ selected: null, finished: { count: 1 } });
    expect(() => read(world, { flow: "gone" })).toThrow(/<workspace>:<flow id>/);
  });

  it("has nothing of tickets on Staple's own flow", async () => {
    const world = new World("orchard", "APP");
    const ticket = world.claim("Export the report");
    at(2);
    world.store.updateIssue(ticket.id, { status: "done" }, "bot");
    const report = read(world);
    expect(report).toMatchObject({ flows: [], finished: { count: 0, tickets: [] }, stages: [], waiting: [], gates: [], moves: [], refusals: { count: 0, outcomes: 0 } });
    // Nor once the workspace has a flow, for what was worked before it.
    world.publish(buildAndReview);
    expect(read(world)).toMatchObject({ flows: [{ name: "Build and review" }], finished: { count: 0 } });
  });

  it("reads a workspace from before flows as empty, beside one that has them", async () => {
    const [orchard, old] = [new World("orchard", "ORC"), new World("old", "OLD")];
    orchard.publish(buildAndReview);
    await straight(orchard, 0);
    old.claim("Kept on an earlier Staple");
    for (const table of ["flows", "flow_versions", "flow_publications", "flow_proposals", "flow_stage_entries", "flow_records"]) old.store.db.exec(`DROP TABLE ${table}`);
    for (const column of ["flow_id", "flow_version_id", "flow_stage", "flow_round", "flow_cap_extra", "flow_state_version", "flow_status"]) old.store.db.exec(`ALTER TABLE issues DROP COLUMN ${column}`);
    expect(read([orchard, old])).toMatchObject({ flows: [{ workspace: "orchard" }], finished: { tickets: ["ORC-1"] } });
  });
});

describe("what it costs", () => {
  /** The statements one read runs. */
  function statements(run: () => unknown): number {
    const spies = (["all", "get", "iterate"] as const).map((method) => vi.spyOn(StatementSync.prototype, method));
    try {
      run();
      return spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  it("is the same few statements however many tickets there are, and fewer with no flow", async () => {
    const world = new World("orchard", "APP");
    expect(statements(() => read(world))).toBe(2);
    world.publish(buildAndReview);
    await straight(world, 0);
    expect(statements(() => read(world))).toBe(7);
    for (const start of [24, 48, 72]) await twice(world, start);
    expect(statements(() => read(world))).toBe(7);
  });
});
