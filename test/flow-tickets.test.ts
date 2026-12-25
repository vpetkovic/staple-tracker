/**
 * The tickets on a flow as the Flows page lists them, and one ticket's trail (`core/flow-tickets.ts`):
 * who has to act next, what was recorded on the way, what a page may do about it, and what it costs.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { openDb } from "../src/core/db.js";
import { readFlows, writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { recordEvidence, recordFinding, recordReview } from "../src/core/flow-evidence-store.js";
import { recordOutcome, type OutcomeRecorder } from "../src/core/flow-outcomes.js";
import { flowsWaiting, flowTickets, flowTrail } from "../src/core/flow-tickets.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { sessionStamp, type StampSource } from "../src/core/session-identity.js";
import { WorkspaceStore } from "../src/core/store.js";
import { setClock } from "../src/core/types.js";
import { initWorkspace, resolveWorkspace } from "../src/core/workspace.js";
import { startUiServer } from "../src/ui/server.js";
import { buildAndReview, gated, path, withStage } from "./flow-fixtures.js";

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
const claude = (id: string): StampSource => ({ env: { CLAUDE_CODE_SESSION_ID: id }, process: `${id}-program` });
const by = (actor: string, session = "builder"): OutcomeRecorder => ({ actor, stamp: () => sessionStamp(claude(session)) });

/** Build, Check, Review, Approval, in one line: the review never skipped. */
const inLine: Flow = withStage("build", { outcomes: [path("pass", "checks", { name: "done" })] },
  withStage("checks", { outcomes: [path("pass", "security"), path("fail", "build")] },
    withStage("security", { gates: gated().stages.find(({ id }) => id === "security")!.gates.slice(0, 2) })));

let store: WorkspaceStore;
let clock = Date.parse("2026-03-02T09:00:00.000Z");
beforeEach(() => {
  clock = Date.parse("2026-03-02T09:00:00.000Z");
  setClock(() => (clock += 1));
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "APP");
});
afterEach(() => setClock(null));
const wait = (minutes: number) => void (clock += minutes * 60_000);

const write = (command: Record<string, unknown>, on = store): any => writeFlows(on, command, SAM);
function publish(flow: Flow, scope = "workspace", on = store): string {
  const made = write({ action: "duplicate", flow: "staple-default" }, on).flow;
  const { revision } = write({ action: "draft", flow: made.id, stored: serializeFlow(flow), baseRevision: made.revision }, on).flow;
  write({ action: "publish", flow: made.id, note: "First", baseRevision: revision, scope, replace: true }, on);
  return made.id;
}
function claim(title: string, actor = "bot", on = store): string {
  const { id } = on.createIssue({ title });
  on.checkoutIssue(id, actor, undefined, { stamp: () => sessionStamp(claude("builder")) });
  writeCheckpoint(on, id, { done: "built", next: "ship it", filesTouched: "a.ts" }, actor);
  return id;
}
async function to(stage: "checks" | "security" | "approval", id: string, actor = "bot"): Promise<void> {
  await recordOutcome(store, id, { outcome: "done" }, by(actor));
  if (stage === "checks") return;
  await recordOutcome(store, id, { outcome: "pass" }, by(actor));
  if (stage === "security") return;
  recordReview(store, id, { verdict: "pass", reviewer: "Reviewer", findings: 0 }, "critic", claude("critic"));
  await recordOutcome(store, id, { outcome: "pass" }, by(actor));
}
const list = (query = {}) => flowTickets(store, query).map(({ title, state, stage, heldBy, waitsOn, round }) => [title, state, stage.name, heldBy, waitsOn, round]);
const statements = () => {
  const spies = (["get", "all"] as const).map((method) => vi.spyOn(StatementSync.prototype, method));
  return (read: () => unknown) => {
    const before = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    read();
    return spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0) - before;
  };
};

describe("who has to act next", () => {
  it("is the person at a person stage, whoever holds the ticket, or nobody yet", async () => {
    publish(inLine);
    await to("approval", claim("At Approval"));
    claim("Being built");
    const left = claim("Put back");
    store.releaseIssue(left, "bot");
    await to("security", claim("In review", "critic"), "critic");
    store.createIssue({ title: "Never claimed" });
    expect(list()).toEqual([
      ["Being built", "working", "Build", "bot", null, 1],
      ["Put back", "waiting", "Build", null, null, 1],
      ["In review", "working", "Security", "critic", null, 1],
      ["At Approval", "needs_you", "Approval", null, "sam", 1],
    ]);
    expect(Object.values(flowsWaiting(store))).toEqual([1]);
  });

  it("is a person once the round cap blocks a ticket, until another round is allowed", async () => {
    publish(withStage("security", { outcomes: [path("pass", "approval"), path("changes", "build")] }, { ...inLine, fields: { ...inLine.fields, roundCap: 1 } }));
    const id = claim("Never good enough");
    await to("security", id);
    await recordOutcome(store, id, { outcome: "changes" }, by("bot"));
    expect(flowTickets(store)[0]).toMatchObject({ state: "needs_you", blockedAtCap: true, waitsOn: "sam", round: 1, cap: 1, stage: { name: "Security" } });
    expect(flowTrail(store, id)).toMatchObject({ roundsSpent: true, decisions: [], steps: [{ kind: "outcome" }, { kind: "outcome" }, { kind: "cap", outcome: "changes", to: null }] });
    const { allowRound } = await import("../src/core/flow-outcomes.js");
    allowRound(store, id, SAM);
    expect(flowTickets(store)[0]).toMatchObject({ state: "waiting", blockedAtCap: false, waitsOn: null, round: 2, cap: 2 });
    expect(flowTrail(store, id)!.steps.at(-1)).toMatchObject({ kind: "allowed", person: true, actor: "sam", to: { name: "Build" } });
    // Nor is it once somebody else took it on and blocked it for a reason of their own.
    store.checkoutIssue(id, "second");
    store.updateIssue(id, { status: "blocked", unblockOwner: "vendor", unblockAction: "Send the key" }, "second");
    expect(flowTickets(store)[0]).toMatchObject({ state: "waiting", blockedAtCap: false });
    expect(flowTrail(store, id)!.steps.map(({ kind, actor }) => [kind, actor]).slice(-2)).toEqual([["claim", "second"], ["release", "second"]]);
  });

  it("counts the time in a stage from when the ticket came to it, not from a move to another version", async () => {
    const flow = publish(inLine);
    const id = claim("Long build");
    const { since } = flowTickets(store)[0]!;
    wait(60);
    const revision = write({ action: "draft", flow, stored: serializeFlow({ ...inLine, fields: { ...inLine.fields, roundCap: 5 } }), baseRevision: (readFlows(store, { action: "show", flow }) as any).revision }).flow.revision;
    write({ action: "publish", flow, note: "Five rounds", baseRevision: revision });
    expect(flowTickets(store)[0]).toMatchObject({ version: { number: 1 }, newer: { number: 2 }, cap: 3, since });
    const trail = flowTrail(store, id)!;
    expect(trail.move).toMatchObject({ version: { number: 2 }, keeps: "build" });
    write({ action: "move", version: "current", moves: [{ ref: id, stateVersion: trail.ticket.stateVersion }] });
    expect(flowTickets(store)[0]).toMatchObject({ version: { number: 2 }, newer: null, cap: 5, since });
    expect(flowTrail(store, id)!.steps).toMatchObject([{ kind: "move", person: true, from: "v1", into: "v2", startedAt: null }]);
  });

  it("is nobody once it is finished, which is listed only when asked for since then", async () => {
    publish(inLine);
    const id = claim("Shipped");
    await to("approval", id);
    await recordOutcome(store, id, { outcome: "pass" }, SAM);
    expect(list()).toEqual([]);
    expect(flowTickets(store, { finishedSince: "2026-03-02T00:00:00.000Z" })).toMatchObject([{ state: "finished", place: null, finishedAt: expect.stringMatching(/^2026-03-02T09/) }]);
    expect(flowTickets(store, { finishedSince: "2026-03-03T00:00:00.000Z" })).toEqual([]);
    expect(flowTrail(store, id)).toMatchObject({ told: null, gates: null, decisions: [], move: null });
  });

  it("is asked of one flow, or of every one", () => {
    const epic = store.createIssue({ title: "Epic", kind: "epic" });
    const [mine, everyone] = [publish({ ...inLine, name: "Mine" }, epic.identifier), publish(inLine)];
    claim("Outside");
    const { id } = store.createIssue({ title: "Inside", parent: epic.id });
    store.checkoutIssue(id, "bot");
    expect(flowTickets(store, { flowId: mine }).map(({ title }) => title)).toEqual(["Inside"]);
    expect(flowTickets(store, { flowId: everyone }).map(({ title }) => title)).toEqual(["Outside"]);
    expect(flowTickets(store)).toHaveLength(2);
  });
});

describe("a ticket's trail", () => {
  it("says what was recorded at each stage, round by round, with what Staple refused", async () => {
    publish(inLine);
    const id = claim("Export the report");
    recordEvidence(store, id, { command: "npm test", exitCode: 0, summary: "12 passed" }, "bot", claude("builder"));
    await recordOutcome(store, id, { outcome: "done", note: "Built it" }, by("bot"));
    wait(5);
    await recordOutcome(store, id, { outcome: "pass" }, by("bot"));
    const record = recordReview(store, id, { verdict: "changes", reviewer: "Reviewer", findings: 2 }, "critic", claude("critic"));
    await expect(recordOutcome(store, id, { outcome: "pass" }, by("bot"))).rejects.toThrow(/refused/);
    recordFinding(store, id, { review: record.id, number: 1, disposition: "fix-here", note: "Totals are off by one" } as any, "bot", claude("builder"));
    const filed = store.createIssue({ title: "Later" });
    recordFinding(store, id, { review: record.id, number: 2, disposition: "follow-up", ticket: filed.identifier, note: "Dates need a zone" } as any, "bot", claude("builder"));
    await recordOutcome(store, id, { outcome: "changes" }, by("bot"));

    const trail = flowTrail(store, id)!;
    expect(trail.steps.map(({ round, stage, kind, outcome, line, to: next }) => [round, stage.name, kind, outcome, line, next?.name])).toEqual([
      [1, "Build", "outcome", "done", "forward", "Checks"], [1, "Checks", "outcome", "pass", "forward", "Security"],
      [1, "Security", "refused", "pass", "forward", "Approval"], [1, "Security", "outcome", "changes", "back", "Build"],
    ]);
    const [built, , refused, changes] = trail.steps;
    expect(built).toMatchObject({ session: sessionStamp(claude("builder")).session, note: "Built it", checks: [{ command: "npm test", exitCode: 0 }], gates: [{ label: "Worklog current", state: "met" }], person: false });
    expect(trail.steps[1]!.startedAt).toBe(built!.at);
    expect(refused!.gates.filter(({ state }) => state !== "met").map(({ label }) => label)).toEqual(["A pass from every reviewer"]);
    // The review it was refused over is told where it was taken.
    expect(refused).toMatchObject({ findings: [], reviews: [] });
    expect(changes!.reviews).toMatchObject([{ reviewer: "Reviewer", session: sessionStamp(claude("critic")).session, verdict: "changes", findings: 2 }]);
    expect(changes!.findings.map(({ number, disposition, ticket, note }) => [number, disposition, ticket, note])).toEqual([
      [1, "fix-here", null, "Totals are off by one"], [2, "follow-up", filed.identifier, "Dates need a zone"],
    ]);
    expect(trail).toMatchObject({ ticket: { round: 2, state: "working" }, flow: { name: "Build and review" }, decisions: [], roundsSpent: false, gates: [{ gate: "worklog-current" }] });
    expect(trail.told!.split("\n").map((line) => line.trimEnd())).toEqual([
      "flow       Build and review v1 · workspace default", "stage      Build · round 2 of 3", "do         Work on the branch.", "fix        Totals are off by one",
      expect.stringMatching(/^to leave   . Worklog current$/), expect.stringMatching(/^record     staple flow record APP-\d+ done {2}goes to Checks$/),
    ]);
  });

  it("offers a person what the stage lets one decide, and nobody anything elsewhere", async () => {
    publish(inLine);
    const id = claim("Approve me");
    expect(flowTrail(store, id)!.decisions).toEqual([]);
    await to("approval", id);
    expect(flowTrail(store, id)!.decisions).toEqual([{ outcome: "pass", kind: "pass", to: "Finished" }, { outcome: "send_back", kind: "send_back", to: "Build" }]);
    expect(flowTrail(store, id)!.roundsSpent).toBe(false);
  });

  it("is null for a ticket on no flow, and says so little of a version that is not here that nothing fails", () => {
    const plain = claim("Plain");
    expect(flowTrail(store, plain)).toBeNull();
    publish(inLine);
    const id = claim("Pinned");
    store.db.prepare("DELETE FROM flow_versions").run();
    expect(flowTickets(store)[0]).toMatchObject({ version: { number: null }, stage: { name: "build", kind: null }, place: null, state: "working" });
    expect(flowTrail(store, id)).toMatchObject({ gates: [{ gate: "stage", state: "unverifiable" }], told: null, move: null, steps: [] });
  });
});

describe("what it costs", () => {
  it("is the tickets on a flow and the statuses, and no more, in a workspace with none on one", () => {
    for (const title of ["One", "Two", "Three"]) claim(title);
    store.getStatuses();
    const cost = statements();
    expect(cost(() => flowTickets(store))).toBe(2);
    expect(cost(() => flowsWaiting(store))).toBe(2);
  });

  it("is the same for one ticket and for many", () => {
    publish(inLine);
    claim("One");
    const cost = statements();
    const read = () => [cost(() => flowTickets(store)), cost(() => flowsWaiting(store))];
    const one = read();
    for (const title of ["Two", "Three", "Four", "Five"]) claim(title);
    expect(read()).toEqual(one);
    expect(one).toEqual([6, 5]);
  });
});

describe("over HTTP", () => {
  it("lists tickets, reads a trail, and records a person's decision under the person's name", async () => {
    setClock(null);
    const home = mkdtempSync(join(tmpdir(), "staple-flow-tickets-"));
    const previous = process.env.STAPLE_HOME;
    process.env.STAPLE_HOME = home;
    for (const slug of ["orchard", "quiet"]) initWorkspace({ global: true, slug }).store.db.close();
    const { store: orchard } = resolveWorkspace({ ws: "orchard" });
    store = orchard;
    const flow = publish(inLine);
    const id = claim("Export the report");
    await to("approval", id);
    const ui = startUiServer({ port: 0, hub: true });
    await once(ui.server, "listening");
    const origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
    const http = async (route: string, body?: object) => {
      const response = await fetch(`${origin}${route}`, { method: body ? "POST" : "GET", headers: { origin, "content-type": "application/json", "x-staple-token": ui.token }, body: body && JSON.stringify(body) });
      return { status: response.status, body: (await response.json()) as any };
    };
    try {
      expect((await http("/api/flows/waiting")).body).toEqual({ workspaces: [{ workspace: "orchard", flows: { [flow]: 1 } }, { workspace: "quiet", flows: {} }] });
      expect((await http(`/api/flow/tickets?ws=orchard&flow=${flow}`)).body.tickets).toMatchObject([{ state: "needs_you", waitsOn: "sam" }]);
      expect((await http("/api/flow/tickets?ws=orchard&since=yesterday")).body.message).toMatch(/since is a date/);
      const { ticket, decisions } = (await http(`/api/flow/trail?ws=orchard&ref=${id}`)).body.trail;
      expect(decisions).toHaveLength(2);
      const decide = (body: object) => http("/api/flow/record", { ws: "orchard", ref: ticket.ref, stateVersion: ticket.stateVersion, actor: "Pat Example", person: true, ...body });
      // A write that does not say a person made it is the agent's it names, whatever that name is.
      expect((await decide({ outcome: "pass", person: undefined })).body.message).toMatch(/An agent cannot make it/);
      expect((await http("/api/flow/allow-round", { ws: "orchard", ref: ticket.ref })).body.message).toMatch(/Only a person allows another round/);
      expect((await decide({ outcome: "send_back" })).body.message).toMatch(/Say what has to change/);
      expect((await decide({ outcome: "pass", stateVersion: 1 })).status).toBe(409);
      expect((await decide({ outcome: "send_back", note: "Again", allowRound: true })).body.message).toMatch(/Another one is allowed once it is at the cap/);
      expect((await http("/api/flow/allow-round", { ws: "orchard", ref: ticket.ref, person: true })).body.message).toMatch(/Another one is allowed once it is at the cap/);
      expect((await decide({ outcome: "send_back", note: "Round the totals" })).body).toMatchObject({ stage: { name: "Build" }, round: 2 });
      expect((await http(`/api/flow/trail?ws=orchard&ref=${id}`)).body.trail.steps.at(-1)).toMatchObject({ outcome: "send_back", actor: "Pat Example", person: true, note: "Round the totals" });
      for (const route of ["/api/flow/record", "/api/flow/allow-round"]) expect((await http(route)).status).toBe(405);
    } finally {
      ui.close();
      orchard.db.close();
      if (previous === undefined) delete process.env.STAPLE_HOME;
      else process.env.STAPLE_HOME = previous;
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);
});
