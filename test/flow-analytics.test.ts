/**
 * The Flows lens' figures (`core/analytics/flows.ts`), from tickets walked through real flows under
 * a clock of the test's own, and what the read of them costs and leaves out.
 */
import { StatementSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowsReport } from "../src/core/analytics/contract.js";
import { readFlowFigure, readFlowInsights, type AnalyticsScope } from "../src/core/analytics/service.js";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { openDb } from "../src/core/db.js";
import { writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { stageHistory, ticketFlowState } from "../src/core/flow-records.js";
import { addStageEntry } from "../src/core/flow-store.js";
import { allowRound, recordOutcome, type OutcomeInput } from "../src/core/flow-outcomes.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { attemptsOfIssue, insertAttempt } from "../src/core/telemetry/attempt-records.js";
import { issueEffort } from "../src/core/telemetry/effort.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { settlePlace } from "../src/core/ticket-flow.js";
import { setClock, type Issue } from "../src/core/types.js";
import { buildAndReview, path, stage, withStage } from "./flow-fixtures.js";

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
  private revision = "";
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
    world.store.updateIssue(ticket.id, { status: "done" }, "sam", undefined, { writer: { person: { via: "cli" } } });
    expect(read(world)).toMatchObject({ finished: { count: 1, pastFlow: 1, medianHours: 4 }, stages: [{ name: "Build", visits: 1, medianHours: 4 }], waiting: [] });
    at(6);
    world.store.updateIssue(ticket.id, { status: "todo" }, "sam", undefined, { writer: { person: { via: "cli" } } });
    const reopened = read(world, { now: "2026-12-01T17:00:00.000Z" });
    expect(reopened.finished).toMatchObject({ count: 0, medianHours: null, averageRounds: null });
    expect(reopened.waiting).toMatchObject([{ identifier: ticket.identifier, stage: "Build", waitedHours: 2 }]);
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
    setTicketBranch(world.store, one.id, { branch: "feature/report" }, "bot");
    at(3);
    expect((await world.record(one, "done")).outcome.stage.id).toBe("checks");
    at(4);
    // Checks asks for the worklog and not for the branch.
    expect((await world.record(one, "pass")).outcome.stage.id).toBe("approval");
    const { refusals, gates } = read(world);
    const tickets = [one.identifier];
    expect(refusals).toEqual({ count: 2, outcomes: 4, tickets });
    expect(gates).toEqual([
      { gate: "branch-set", label: "Branch recorded", refused: 2, of: 3, missing: 2, unverifiable: 0, tickets },
      { gate: "worklog-current", label: "Worklog current", refused: 1, of: 4, missing: 1, unverifiable: 0, tickets },
    ]);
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
      waiting: [{ identifier: blocked.identifier, stage: "Checks", atCap: true, person: false }], refusals: { count: 0, outcomes: 2 },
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
      { workspace: "orchard", identifier: early.identifier, title: "Export the report", stage: "Build", person: false, round: 1, atCap: false, since: "2026-12-01T09:00:00.000Z", waitedHours: 144 },
      { identifier: person.identifier, stage: "Approval", person: true, waitedHours: 139 },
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

it("lets clocks differ by a second before it says that they disagree, and flags half an hour", async () => {
  const world = new World("orchard", "APP");
  world.publish(buildAndReview);
  const ticket = await straight(world, 10);
  const claimed = stageHistory(world.store.db, ticket.id)[0]!.at;
  const flagged = (behindMs: number): number => {
    world.store.db.prepare("UPDATE flow_stage_entries SET at = ? WHERE issue_id = ? AND outcome = 'done'").run(new Date(Date.parse(claimed) - behindMs).toISOString(), ticket.id);
    return read(world).skewedVisits;
  };
  expect([flagged(900), flagged(30 * 60_000)]).toEqual([0, 2]);
});

it("goes by the ticket's own status and clock where its history is behind them", async () => {
  const world = new World("orchard", "APP");
  world.publish(buildAndReview);
  const ticket = world.claim("Export the report");
  // The device that claimed it is ahead of the one that reads.
  expect(read(world, { now: "2026-12-01T08:00:00.000Z" }).waiting).toMatchObject([{ identifier: ticket.identifier, waitedHours: 0 }]);
  world.store.db.prepare("UPDATE issues SET status = 'done' WHERE id = ?").run(ticket.id);
  expect(read(world).waiting).toEqual([]);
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
  at(6);
  // What the first one writes after that is no sign of its work.
  world.store.addComment(ticket.id, "Left you a note", "bot");
  at(7);
  writeCheckpoint(world.store, ticket.id, { done: "built", next: "ship", filesTouched: "a.ts" }, "second");
  await world.record(ticket, "done", { actor: "second" });
  const { workers } = issueEffort(world.store.db, ticket.id);
  expect(workers.attempts).toHaveLength(2);
  expect(read(world).stages).toMatchObject([{ name: "Build", medianHours: 7, medianAgentHours: workers.seconds! / 3600 }]);
});

describe("the time agents worked", () => {
  const ended = { state: "ended", outcome: "completed", endReason: "handoff", endDetection: "reported" };
  const hour = (hours: number): string => new Date(T0 + hours * 3_600_000).toISOString();

  it("shares the twelve hours one attempt counts for out over all of it, and not over its first twelve", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const ticket = world.claim("Export the report");
    at(13);
    world.log(ticket);
    await world.record(ticket, "done");
    at(16);
    await world.record(ticket, "pass");
    // Twelve of sixteen hours: three quarters of each stage, the one after the twelfth hour too.
    expect(read(world).stages.map(({ name, medianHours, medianAgentHours }) => [name, medianHours, medianAgentHours])).toEqual([["Build", 13, 9.75], ["Checks", 3, 2.25]]);
  });

  it("goes on to the last sign of work, which a deleted comment is not", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const ticket = world.claim("Export the report");
    at(13);
    world.log(ticket);
    await world.record(ticket, "done");
    at(20);
    const { id } = world.store.addComment(ticket.id, "Wrong ticket", "bot");
    // Twelve of the twenty hours it seems to have run, then of the thirteen it did.
    expect(read(world).stages).toMatchObject([{ medianAgentHours: 7.8 }]);
    world.store.db.prepare("UPDATE comments SET deleted_at = created_at WHERE id = ?").run(id);
    expect(read(world).stages).toMatchObject([{ medianAgentHours: 12 }]);
  });

  it("counts a comment that was retracted, whose work was done all the same", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const ticket = world.claim("Export the report");
    at(13);
    world.log(ticket);
    await world.record(ticket, "done");
    at(20);
    const { id } = world.store.addComment(ticket.id, "The export works", "bot");
    world.store.setSetting("labs.retraction", true, "sam", { via: "cli" });
    world.store.retractComment(id, { reason: "wrong ticket" }, "bot");
    expect(read(world).stages).toMatchObject([{ medianAgentHours: 7.8 }]);
  });

  it("counts an hour two attempts share once", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const ticket = await straight(world, 0);
    const [first] = attemptsOfIssue(world.store.db, ticket.id);
    insertAttempt(world.store.db, { ...first!, ...ended, id: "other-device", agent: "other", startedAt: hour(1), endedAt: hour(3) });
    expect(read(world).stages.map(({ name, medianAgentHours }) => [name, medianAgentHours])).toEqual([["Build", 2], ["Checks", 1], ["Approval", null]]);
  });

  it("leaves out an orchestrator's", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const ticket = world.claim("Export the report");
    at(1);
    world.store.releaseIssue(ticket.id, "bot");
    const [first] = attemptsOfIssue(world.store.db, ticket.id);
    insertAttempt(world.store.db, { ...first!, ...ended, id: "lead", agent: "lead", role: "orchestrator", startedAt: hour(1), endedAt: hour(5) });
    at(5);
    world.again(ticket);
    at(6);
    world.log(ticket);
    await world.record(ticket, "done");
    expect(read(world).stages).toMatchObject([{ name: "Build", medianHours: 6, medianAgentHours: 2 }]);
  });
});

describe("the period", () => {
  /** Dates the finish of a ticket exactly. */
  const finishAt = (world: World, ticket: Issue, iso: string) => world.store.db.prepare("UPDATE flow_stage_entries SET at = ? WHERE issue_id = ? AND to_stage = 'finished'").run(iso, ticket.id);

  it("begins at midnight and ends before the next, where the reader is", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const ticket = await straight(world, 0);
    const on = (day: string, tz = "UTC") => read(world, { from: day, to: day, tz });
    finishAt(world, ticket, "2026-12-02T00:00:00.000Z");
    expect(["2026-12-01", "2026-12-02", "2026-12-03"].map((day) => on(day).finished.count)).toEqual([0, 1, 0]);
    // Two in the morning in Greenwich is still the day before in New York.
    finishAt(world, ticket, "2026-12-02T02:00:00.000Z");
    expect(read(world, { tz: "America/New_York" }).series.filter(({ finished }) => finished > 0)).toEqual([{ start: "2026-12-01", end: "2026-12-01", finished: 1, tickets: [ticket.identifier] }]);
    expect([on("2026-12-01", "America/New_York"), on("2026-12-02", "America/New_York")].map(({ finished }) => finished.count)).toEqual([1, 0]);
  });

  it("has a visit on the day it ended", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const ticket = world.claim("Export the report");
    at(20);
    world.log(ticket);
    await world.record(ticket, "done");
    expect(read(world, { from: "2026-12-01", to: "2026-12-01" }).stages).toEqual([]);
    expect(read(world, { from: "2026-12-02", to: "2026-12-02" }).stages).toMatchObject([{ name: "Build", medianHours: 20 }]);
  });

  it("is drawn by the week and the month as well", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const [one, two] = [await straight(world, 0), await straight(world, 24 * 6)];
    const drawn = (bucket: string) => read(world, { from: "2026-11-30", to: "2026-12-09", bucket }).series.map(({ start, end, tickets }) => [start, end, tickets]);
    expect(drawn("week")).toEqual([["2026-11-30", "2026-12-06", [one.identifier]], ["2026-12-07", "2026-12-09", [two.identifier]]]);
    expect(drawn("month")).toEqual([["2026-11-30", "2026-11-30", []], ["2026-12-01", "2026-12-09", [one.identifier, two.identifier]]]);
  });
});

describe("how a ticket ends and goes on", () => {
  it("finishes nothing at an end that cancels it", async () => {
    const world = new World("orchard", "APP");
    const dropping = withStage("build", { outcomes: [path("pass", "security"), path("fail", "dropped")] }, withStage("security", { outcomes: [path("pass", "checks")] }));
    world.publish({ ...dropping, stages: [...dropping.stages, stage("end", "dropped", { resolution: "cancelled" }, [])] });
    const ticket = world.claim("Export the report");
    at(2);
    world.log(ticket);
    await world.record(ticket, "fail");
    expect(world.store.getIssue(ticket.id).status).toBe("cancelled");
    expect(read(world)).toMatchObject({ finished: { count: 0 }, stages: [{ name: "Build", medianHours: 2 }], waiting: [] });
  });

  it("is not finished once it is reopened from the end of its flow", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const ticket = await straight(world, 0);
    at(9);
    world.store.updateIssue(ticket.id, { status: "todo" }, "sam", undefined, { writer: { person: { via: "cli" } } });
    expect(read(world)).toMatchObject({ finished: { count: 0 }, waiting: [{ identifier: ticket.identifier, stage: "Checks" }] });
  });

  it("stays finished when it was, from one finished status to another", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const ticket = await straight(world, 0);
    at(30);
    const last = stageHistory(world.store.db, ticket.id).at(-1)!;
    const { id: _, at: __, actor, ...line } = last;
    addStageEntry(world.store, { ...line, stage: "finished", kind: "override", outcome: null, toStage: null, detail: { from: "done", to: "released", toCategory: "done" } }, actor);
    expect(read(world).finished).toMatchObject({ count: 1, pastFlow: 0, medianHours: 8 });
  });

  it("is timed from the claim that came before its flow", async () => {
    const world = new World("orchard", "APP");
    const ticket = world.claim("Export the report");
    at(2);
    world.publish(buildAndReview);
    at(3);
    writeFlows(world.store, { action: "move", flow: world.flow, version: "current", moves: [{ ref: ticket.identifier, stage: "build", stateVersion: 0 }] }, SAM);
    world.log(ticket);
    await world.record(ticket, "done");
    at(4);
    await world.record(ticket, "pass");
    at(9);
    await world.record(ticket, "pass", SAM);
    expect(read(world)).toMatchObject({ finished: { count: 1, medianHours: 9 }, moves: [] });
  });

  it("begins another visit on another flow, which is no move between versions, and neither is a settled one", async () => {
    const world = new World("orchard", "APP");
    const first = world.publish(buildAndReview) && world.flow;
    const ticket = world.claim("Export the report");
    world.flow = "";
    world.publish({ ...buildAndReview, name: "Quick look" });
    at(3);
    writeFlows(world.store, { action: "move", flow: world.flow, version: "current", moves: [{ ref: ticket.identifier, stateVersion: 1 }] }, SAM);
    at(5);
    world.log(ticket);
    await world.record(ticket, "done");
    // A sync brought two places together, and a person chose this one.
    const here = ticketFlowState(world.store.db, ticket.id)!;
    world.store.journaled(() => settlePlace(world.store, ticket.id, { ...here, flowVersionId: "fv_elsewhere" }, "sam"));
    const report = read(world);
    expect(report.moves).toEqual([]);
    expect(report.stages.map(({ flowId, name, visits, medianHours }) => [flowId, name, visits, medianHours])).toEqual([[first, "Build", 1, 3], [world.flow, "Build", 1, 2]]);
  });
});

describe("the round cap", () => {
  /** A ticket Checks sent back in the only round it had. */
  async function atCap(world: World): Promise<Issue> {
    world.publish({ ...buildAndReview, fields: { ...buildAndReview.fields, roundCap: 1 } });
    const ticket = world.claim("Export the report");
    world.log(ticket);
    await world.record(ticket, "done");
    at(1);
    await world.record(ticket, "fail");
    return ticket;
  }
  const waits = (world: World) => read(world).waiting.map(({ atCap }) => atCap);

  it("still holds a ticket whose place a person settled on it", async () => {
    const world = new World("orchard", "APP");
    const ticket = await atCap(world);
    world.store.journaled(() => settlePlace(world.store, ticket.id, { ...ticketFlowState(world.store.db, ticket.id)!, flowStage: "build" }, "sam"));
    expect(waits(world)).toEqual([true]);
  });

  it("holds none that is not blocked any more, whatever its history has heard of it", async () => {
    const world = new World("orchard", "APP");
    const ticket = await atCap(world);
    expect(waits(world)).toEqual([true]);
    world.store.db.prepare("UPDATE issues SET status = 'todo' WHERE id = ?").run(ticket.id);
    expect(waits(world)).toEqual([false]);
  });

  it("is reached as well where the stage has a path for it, which the ticket took", async () => {
    const world = new World("orchard", "APP");
    world.publish({ ...withStage("security", { gates: [{ kind: "worklog-current", fields: {} }] }), fields: { ...buildAndReview.fields, roundCap: 1 } });
    const { id } = world.store.createIssue({ title: "Export the report", labels: ["security"] });
    world.store.checkoutIssue(id, "bot");
    const ticket = world.store.getIssue(id);
    world.log(ticket);
    await world.record(ticket, "done");
    await world.record(ticket, "changes");
    expect(read(world)).toMatchObject({
      caps: { tickets: [ticket.identifier], rows: [{ stage: "Security", escalatedTo: "Approval" }] }, waiting: [{ stage: "Approval", person: true, atCap: false }],
    });
  });
});

describe("the stages of a flow", () => {
  it("are in its order whichever was left first, with one it no longer has at the end", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const early = world.claim("Export the report");
    at(10);
    world.log(early);
    await world.record(early, "done");
    const late = world.claim("Name the columns");
    at(20);
    await world.record(early, "pass");
    at(21);
    world.log(late);
    await world.record(late, "done");
    at(22);
    await world.record(early, "pass", SAM);
    const names = () => read(world, { from: "2026-12-02", to: "2026-12-02" }).stages.map(({ name }) => name);
    expect(names()).toEqual(["Build", "Checks", "Approval"]);
    const stages = buildAndReview.stages.filter(({ id }) => id !== "checks").map((each) => (each.id === "build" ? { ...each, outcomes: [path("pass", "security")] } : each.id === "security" ? { ...each, outcomes: [path("pass", "approval"), path("changes", "build")] } : each));
    world.publish({ ...buildAndReview, stages } as Flow);
    expect(names()).toEqual(["Build", "Approval", "Checks"]);
  });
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

  it("leaves a voided ticket out of every figure and of what each opens, and shows one somebody claimed meanwhile", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const kept = await straight(world, 0);
    const [done, open] = [await straight(world, 10, "Filed twice"), world.claim("Filed twice as well")];
    await world.refused(open, "done");
    const tickets = (name: string) => readFlowFigure(scopeOf(world), PERIOD, name).tickets;
    expect([tickets("finished"), tickets("waiting"), tickets("refusals")]).toEqual([[kept.identifier, done.identifier], [open.identifier], [open.identifier]]);
    // Another device voided them while this one worked: one that somebody holds may still be worked, and is in sight.
    const voided = world.store.db.prepare("UPDATE issues SET voided_at = ?, status = 'cancelled' WHERE id = ?");
    for (const { id } of [done, open]) voided.run("2026-12-02T00:00:00.000Z", id);
    expect(read(world).refusals.tickets).toEqual([open.identifier]);
    world.store.db.prepare("UPDATE issues SET checkout_agent = NULL WHERE id = ?").run(open.id);
    expect(read(world)).toMatchObject({
      finished: { count: 1, tickets: [kept.identifier] }, waiting: [], refusals: { count: 0, outcomes: 3 }, gates: [], stages: [{ name: "Build", visits: 1 }, { name: "Checks", visits: 1 }, { name: "Approval", visits: 1 }],
    });
    expect([tickets("finished"), tickets("waiting"), tickets("refusals"), tickets(`stage:orchard:${world.flow}:build`)]).toEqual([[kept.identifier], [], [], [kept.identifier]]);
  });

  it("offers no flow set on a ticket that was voided, until the ticket is restored", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const { id, identifier } = world.store.createIssue({ title: "Filed by mistake" });
    world.flow = "";
    world.publish({ ...buildAndReview, name: "For one ticket" }, { scope: identifier });
    const names = () => read(world).flows.map(({ name }) => name);
    expect(names()).toEqual(["Build and review", "For one ticket"]);
    world.store.setSetting("labs.retraction", true, "sam", { via: "cli" });
    world.store.voids().void(id, { reason: "a mistake" }, "sam", { person: { via: "cli" } });
    expect(names()).toEqual(["Build and review"]);
    world.store.voids().restore(id, "sam", { person: { via: "cli" } });
    expect(names()).toEqual(["Build and review", "For one ticket"]);
  });

  it("offers a removed flow while tickets have been on it, and one nobody followed not at all", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const used = world.flow;
    await straight(world, 0);
    world.flow = "";
    world.publish({ ...buildAndReview, name: "Never followed" });
    expect(read(world).flows.map(({ name }) => name)).toEqual(["Build and review", "Never followed"]);
    world.store.db.prepare("UPDATE flows SET retired_at = ?").run("2026-12-02T00:00:00.000Z");
    expect(read(world)).toMatchObject({ flows: [{ flowId: used }], finished: { count: 1 } });
    expect(read(world).flows).toHaveLength(1);
  });

  it("counts a finish under a version it cannot read, by the ticket's own status, and names its stages by id", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    const done = await straight(world, 0);
    const open = world.claim("Name the columns");
    world.store.db.prepare("UPDATE flow_versions SET stored = 'from a newer Staple'").run();
    expect(read(world)).toMatchObject({ flows: [{ name: null }], finished: { count: 1, tickets: [done.identifier] }, waiting: [{ identifier: open.identifier, stage: "build", person: false }] });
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

  it("is the same few statements however many tickets there are, and one with no flow", async () => {
    const world = new World("orchard", "APP");
    // The first read of a connection also asks which columns its database has.
    read(world);
    expect(statements(() => read(world))).toBe(1);
    world.publish(buildAndReview);
    await straight(world, 0);
    read(world);
    expect(statements(() => read(world))).toBe(6);
    for (const start of [24, 48, 72]) await twice(world, start);
    expect(statements(() => read(world))).toBe(6);
  });
});

describe("the tickets behind a figure", () => {
  const figure = (world: World, name: string, more = {}) => readFlowFigure(scopeOf(world), { ...PERIOD, ...more }, name);

  it("are the ones it counted, with what they are, what was asked and when", async () => {
    const world = new World("orchard", "APP");
    const first = world.publish(buildAndReview);
    const [one, two] = [await straight(world, 0), await twice(world, 24)];
    const open = world.claim("Sort by name");
    await world.refused(open, "done");
    const flow = `orchard:${world.flow}`;
    expect(figure(world, "finished")).toEqual({
      figure: "finished", label: "Finished", flow: null, scope: read(world).scope, period: { from: PERIOD.from, to: PERIOD.to }, asOf: PERIOD.now, tickets: [one.identifier, two.identifier],
    });
    const said = (name: string) => { const { label, tickets } = figure(world, name); return [label, tickets]; };
    expect(["rounds:1", "rounds:2", "rounds:9", "refusals", "gate:worklog-current", "gate:", "cap", "moves", "waiting", `stage:${flow}:build`].map(said)).toEqual([
      ["Finished in 1 round", [one.identifier]], ["Finished in 2 rounds", [two.identifier]], ["Finished in 9 rounds", []],
      ["Refused by a gate", [open.identifier]], ["Refused by Worklog current", [open.identifier]], ["Refused: no path took it", []],
      ["Reached the round cap", []], ["Moved between versions", []], ["At a stage", [open.identifier]], ["Left Build", [one.identifier, two.identifier]],
    ]);
    expect(figure(world, "finished:2026-12-02")).toMatchObject({ tickets: [two.identifier], period: { from: "2026-12-02", to: "2026-12-02" } });
    // What waits is about now, and no days.
    expect(figure(world, "waiting").period).toBeNull();
    expect(figure(world, "finished", { flow, version: first })).toMatchObject({ flow: { workspace: "orchard", name: "Build and review", version: 1 } });
  });

  it("are refused for a flow or a version that is gone, where all of them would have answered, and for no figure at all", async () => {
    const world = new World("orchard", "APP");
    world.publish(buildAndReview);
    await straight(world, 0);
    expect(() => figure(world, "finished", { flow: "orchard:gone" })).toThrow(/not on this computer any more/);
    expect(() => figure(world, "finished", { flow: `orchard:${world.flow}`, version: "fv_gone" })).toThrow(/not on this computer any more/);
    for (const name of ["", "speed", "rounds:none", "gate", "stage:orchard", "finished:2020-01-01"]) expect(() => figure(world, name), name).toThrow(/is no figure/);
  });
});
