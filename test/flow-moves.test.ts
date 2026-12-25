/**
 * Moving tickets to another version of a flow (`core/flow-moves.ts`): what a publish could take
 * along, the stage each keeps, and one transaction for the version and every ticket moved to it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openDb } from "../src/core/db.js";
import { readFlows, writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { flowPublications, flowVersions, readFlow, stageHistory, ticketFlowState } from "../src/core/flow-records.js";
import { setTicketFlow } from "../src/core/flow-store.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { assertPlaceRead } from "../src/core/ticket-flow.js";
import { StapleError, type Issue } from "../src/core/types.js";
import { buildAndReview } from "./flow-fixtures.js";

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
let store: WorkspaceStore;
let flow: string;
let first: string;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "APP");
  flow = write("duplicate", { flow: "staple-default" }).flow.id;
});

const write = (action: string, command: Record<string, unknown>, by = SAM): any => writeFlows(store, { action, ...command }, by);
const read = (action: string, command: Record<string, unknown>): any => readFlows(store, { action, ...command });
const revision = (): string => read("show", { flow }).revision;
const draft = (next: Flow) => write("draft", { flow, stored: serializeFlow(next), baseRevision: revision() });
const publish = (more: Record<string, unknown> = {}) => write("publish", { flow, note: "Next", baseRevision: revision(), ...more });
/** The flow with its Build stage renamed: a ticket there has no stage in it. */
const rebuilt: Flow = JSON.parse(JSON.stringify({ ...buildAndReview, name: "Make and review" }).replaceAll('"build"', '"make"').replaceAll('"Build"', '"Make"')) as Flow;
const checked: Flow = { ...buildAndReview, name: "Build, check and review" };

const ticket = (title: string): Issue => store.createIssue({ title });
const claimed = (title: string, agent = "bot"): Issue => store.checkoutIssue(ticket(title).id, agent);
const state = (issue: Issue) => ticketFlowState(store.db, issue.id)!;
/** The ticket to move, as it is now. */
const as = (issue: Issue, more: { stage?: string; stateVersion?: number } = {}) => ({ ref: issue.identifier, stateVersion: state(issue).flowStateVersion ?? 0, ...more });
/** Where an outcome would leave the ticket. */
const at = (issue: Issue, stage: string, round = 1, flowCapExtra: number | null = null) => setTicketFlow(store, issue.id, { ...state(issue), flowStage: stage, flowRound: round, flowCapExtra }, state(issue).flowStateVersion, "bot");

function refusal(call: () => unknown): { code: string; message: string; detail: any } {
  try {
    call();
  } catch (error) {
    if (error instanceof StapleError) return { code: error.code, message: error.message, detail: error.detail };
    throw error;
  }
  throw new Error("expected a refusal");
}
/** Everything a publish and a move write. */
const everything = () => ({
  issues: store.db.prepare("SELECT * FROM issues ORDER BY id").all(), stages: store.db.prepare("SELECT * FROM flow_stage_entries ORDER BY id").all(),
  flow: readFlow(store.db, flow), versions: flowVersions(store.db, flow), publications: flowPublications(store.db, flow),
  events: store.db.prepare("SELECT COUNT(*) AS n FROM events").get(), settings: store.db.prepare("SELECT * FROM meta WHERE key LIKE 'setting:%'").all(),
});

describe("what a publish could move", () => {
  it("is every active ticket on an older version, with the stage it would keep, and work begun before the flow came", () => {
    const [legacy, unstarted] = [claimed("Begun before"), ticket("Not begun")];
    draft(buildAndReview);
    // Before the first publish too: it is asked where the flow would apply.
    expect(read("moves", { flow }).tickets).toEqual([]);
    expect(read("moves", { flow, scope: "workspace" }).tickets).toMatchObject([{ ref: legacy.identifier, from: null, to: null, stateVersion: 0, heldBy: "bot" }]);
    expect(read("moves", { flow, scope: "kind:bug" }).tickets).toEqual([]);
    expect(read("moves", { flow, scope: legacy.identifier }).tickets).toHaveLength(1);
    publish({ scope: "workspace" });

    const [building, checking, done] = [claimed("Building"), claimed("Checking"), claimed("Finished")];
    at(checking, "checks", 2);
    store.releaseIssue(checking.id, "bot");
    store.updateIssue(done.id, { status: "done" }, "sam");
    const parent = store.createIssue({ title: "Parent", kind: "epic" });
    store.checkoutIssue(store.createIssue({ title: "Child", parent: parent.id }).id, "bot");
    store.updateIssue(store.listIssues().find(({ title }) => title === "Child")!.id, { status: "cancelled" }, "sam");
    draft(rebuilt);
    const before = everything();
    const { stages, tickets, revision: at1 } = read("moves", { flow });
    expect(at1).toBe(revision());
    expect(stages).toEqual([{ id: "make", name: "Make" }, { id: "checks", name: "Checks" }, { id: "security", name: "Security" }, { id: "approval", name: "Approval" }]);
    expect(tickets).toMatchObject([
      { ref: legacy.identifier, from: null, to: null },
      { ref: building.identifier, from: { number: 1, stage: "build", stageName: "Build" }, to: null, heldBy: "bot", round: 1, stateVersion: 1 },
      { ref: checking.identifier, from: { number: 1, stage: "checks" }, to: "checks", heldBy: null, round: 2, stateVersion: 2 },
    ]);
    expect(tickets).toHaveLength(3);
    expect(JSON.stringify(tickets)).not.toContain(unstarted.identifier);
    expect(everything()).toEqual(before);
  });

  it("leaves out a parent whose status its tickets give it, and one that is on the version already", () => {
    const parent = store.createIssue({ title: "Parent", kind: "epic" });
    store.checkoutIssue(store.createIssue({ title: "Child", parent: parent.id }).id, "bot");
    expect(store.getIssue(parent.id).status).toBe("in_progress");
    draft(buildAndReview);
    publish({ scope: "workspace" });
    const claimedNow = claimed("Building");
    expect(read("moves", { flow }).tickets.map(({ title }: { title: string }) => title)).toEqual(["Child"]);
    expect(refusal(() => write("move", { version: "current", moves: [as(parent, { stage: "build" })] }))).toMatchObject({ code: "conflict", message: expect.stringMatching(/only worked through the tickets in it/) });
    expect(refusal(() => write("move", { version: "1", moves: [as(claimedNow)] })).message).toMatch(/v1 is|already on/);
  });
});

describe("publishing and moving", () => {
  let building: Issue;
  let checking: Issue;
  beforeEach(() => {
    draft(buildAndReview);
    first = publish({ scope: "workspace" }).version.versionId;
    [building, checking] = [claimed("Building"), claimed("Checking", "other")];
    at(checking, "checks", 2);
    draft(rebuilt);
  });

  it("puts each chosen ticket on the new version, at its own stage or the one named, and leaves the rest", () => {
    const left = claimed("Left");
    const answer = publish({ moves: [{ ref: building.identifier, stage: "make", stateVersion: 1 }, { ref: checking.identifier, stateVersion: 2 }] });
    const versionId = answer.version.versionId as string;
    expect(answer).not.toHaveProperty("flowChanged");
    expect(answer.moved).toMatchObject([
      { ref: building.identifier, heldBy: "bot", from: { versionId: first, number: 1, stage: "build" }, to: { versionId, number: 2, name: "Make and review", stage: "make", stageName: "Make" }, round: 1, stateVersion: 2 },
      { ref: checking.identifier, heldBy: "other", to: { stage: "checks" }, round: 2, stateVersion: 3 },
    ]);
    expect(state(building)).toEqual({ flowId: flow, flowVersionId: versionId, flowStage: "make", flowRound: 1, flowCapExtra: null, flowStateVersion: 2 });
    expect(state(left)).toMatchObject({ flowVersionId: first, flowStage: "build", flowStateVersion: 1 });
    expect(stageHistory(store.db, building.id).at(-1)).toMatchObject({
      kind: "move", versionId, stage: "build", toStage: "make", round: 1, stateVersion: 2, actor: "sam", detail: { from: { flowId: flow, versionId: first, stage: "build" }, holder: "bot" },
    });
    expect(flowPublications(store.db, flow)).toHaveLength(2);
    expect(store.getIssue(building.id)).toMatchObject({ status: "in_progress", checkoutAgent: "bot" });
  });

  const cases: Array<[string, (moves: { ref: string; stage?: string; stateVersion?: number }[]) => void, string, RegExp]> = [
    ["has no stage in it", (moves) => { delete moves[1]!.stage; }, "validation", /is at Build, which Make and review v2 does not have\. Choose its stage: make \(Make\), checks/],
    ["is sent to a stage it does not have", (moves) => { moves[1]!.stage = "finished"; }, "validation", /cannot go to "finished", which Make and review v2 does not have/],
    ["moved since it was read", () => { at(building, "security"); }, "revision_conflict", /moved since you read it: it is at Security in Build and review v1 now/],
    ["was finished since", () => { store.updateIssue(building.id, { status: "done" }, "sam"); }, "conflict", /is done, and a finished ticket keeps the version/],
    ["would be moved off a stage the version has", (moves) => { moves[0]!.stage = "make"; }, "validation", /stays at Checks/],
  ];
  for (const [what, change, code, message] of cases) {
    it(`publishes nothing and moves nobody when one ticket ${what}`, () => {
      const moves = [{ ref: checking.identifier, stateVersion: 2 }, { ref: building.identifier, stage: "make", stateVersion: 1 }];
      change(moves);
      const before = everything();
      const refused = refusal(() => publish({ moves }));
      expect(refused).toMatchObject({ code, message: expect.stringMatching(message), detail: { ref: expect.any(String) } });
      expect(refused.message).toContain(refused.detail.ref);
      expect(everything()).toEqual(before);
    });
  }

  it("rolls the version, the settings and the moves back when a write fails half way", () => {
    store.db.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON flow_stage_entries WHEN NEW.issue_id = '${building.id}' BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    const before = everything();
    expect(() => publish({ scope: "kind:task", moves: [as(checking), as(building, { stage: "make" })] })).toThrow(/disk full/);
    expect(everything()).toEqual(before);
    store.db.exec("DROP TRIGGER fail_second");
    expect(publish({ scope: "kind:task", moves: [as(checking), as(building, { stage: "make" })] }).moved).toHaveLength(2);
  });
});

describe("moving one ticket", () => {
  it("is a person's, to a newer version of its flow or the one in effect", () => {
    draft(buildAndReview);
    publish({ scope: "workspace" });
    const issue = claimed("Building");
    draft(checked);
    publish();
    draft({ ...checked, name: "Third" });
    publish();
    const move = (version: string, by = SAM) => write("move", { version, moves: [as(issue)] }, by);
    expect(refusal(() => move("3", { actor: "bot" }))).toMatchObject({ code: "validation", message: expect.stringMatching(/^Only a person can move a ticket .*staple flow move <ref> --to-version/) });
    expect(refusal(() => move("1")).message).toMatch(/the version APP-1 is on/);
    expect(refusal(() => move("9")).code).toBe("not_found");
    expect(refusal(() => write("move", { version: "2" })).message).toMatch(/needs moves/);
    expect(refusal(() => write("move", { moves: [as(issue)] })).message).toMatch(/needs version/);
    expect(move("2").moved).toMatchObject([{ to: { number: 2, stage: "build" } }]);
    expect(refusal(() => move("1")).message).toMatch(/older version/);
    move("current");
    store.updateIssue(issue.id, { status: "done" }, "sam");
    expect(refusal(() => move("current")).code).toBe("conflict");
    expect(state(issue).flowStateVersion).toBe(3);
  });

  it("puts work begun before the flow at the stage named, on round 1", () => {
    const [begun, reviewed] = [claimed("Begun"), claimed("Reviewed")];
    store.updateIssue(reviewed.id, { status: "in_review" }, "bot");
    const idle = ticket("Not begun");
    draft(buildAndReview);
    publish({ scope: "workspace" });
    const move = (issue: Issue, more = {}) => write("move", { version: "current", moves: [as(issue, more)] }).moved[0];
    expect(refusal(() => move(begun)).message).toMatch(/on no flow yet.*Choose its stage/);
    expect(move(begun, { stage: "build", stateVersion: 0 })).toMatchObject({ from: null, to: { stage: "build" }, round: 1, stateVersion: 1 });
    expect(move(reviewed, { stage: "approval" })).toMatchObject({ to: { stage: "approval" }, heldBy: null });
    expect(refusal(() => move(idle, { stage: "build" })).message).toMatch(/has not been started/);
    expect(stageHistory(store.db, begun.id)).toMatchObject([{ kind: "move", stage: "build", toStage: "build", detail: { from: null } }]);
  });

  it("reads a version's number in the flow that applies now, then in the one the ticket is on, or in the one named", () => {
    draft(buildAndReview);
    publish({ scope: "workspace" });
    const issue = claimed("Building");
    const other = write("duplicate", { flow, name: "Hotfix" }).flow;
    write("publish", { flow: other.id, note: "First", baseRevision: other.revision, scope: issue.identifier });
    draft(checked);
    publish();
    const move = (version: string, more = {}) => write("move", { version, moves: [as(issue)], ...more }).moved[0];
    // Each on a ticket put back where it was: only the first move counts.
    const back = state(issue);
    const reset = () => setTicketFlow(store, issue.id, back, state(issue).flowStateVersion, "bot");
    for (const version of ["current", "1", "v1"]) {
      expect(move(version).to, version).toMatchObject({ flowId: other.id, number: 1 });
      reset();
    }
    expect(move("2").to).toMatchObject({ flowId: flow, number: 2 });
    reset();
    expect(move("current", { flow }).to).toMatchObject({ flowId: flow, number: 2 });
    reset();
    expect(refusal(() => move("1", { flow }))).toMatchObject({ code: "validation", message: expect.stringMatching(/the version APP-1 is on/) });
    write("draft", { flow: other.id, stored: serializeFlow({ ...buildAndReview, name: "Hotfix two" }), baseRevision: read("show", { flow: other.id }).revision });
    write("publish", { flow: other.id, note: "Second", baseRevision: read("show", { flow: other.id }).revision });
    expect(refusal(() => move("1")).message).toMatch(/an older version.*name the one you mean with --flow/);
  });

  it("asks where the ticket was read, for a publish and a move alike", () => {
    draft(buildAndReview);
    publish({ scope: "workspace" });
    const { identifier: ref } = claimed("Building");
    draft(checked);
    for (const call of [() => write("move", { version: "current", moves: [{ ref }] }), () => publish({ moves: [{ ref }] })]) {
      expect(refusal(call)).toMatchObject({ code: "validation", message: expect.stringMatching(/^moves\.0\.stateVersion: say where you read the ticket/) });
    }
  });

  it("keeps the rounds a person added, and says on the ticket's timeline that it moved", () => {
    draft(buildAndReview);
    publish({ scope: "workspace" });
    const issue = claimed("Building");
    at(issue, "build", 4, 2);
    expect(store.context(issue.id).flow).toMatchObject({ round: 4, cap: 5, capExtra: 2 });
    draft(checked);
    publish({ moves: [as(issue)] });
    expect(store.context(issue.id).flow).toMatchObject({ number: 2, round: 4, cap: 5, capExtra: 2 });
    const moved = store.listEvents(0, 1000).filter(({ kind }) => kind === "flow_moved");
    expect(moved).toMatchObject([{ issueId: issue.id, actor: "sam", payload: { identifier: issue.identifier, from: { number: 1, stage: "build" }, to: { number: 2, stage: "build" } } }]);
  });

  it("moves nothing that holds work and nothing that was voided, and offers neither", () => {
    draft(buildAndReview);
    publish({ scope: "workspace" });
    const [holds, voided] = [claimed("Holds work"), claimed("Voided")];
    store.releaseIssue(holds.id, "bot");
    store.addKind({ id: "milestone", label: "Milestone" });
    store.updateIssue(holds.id, { kind: "milestone" }, "sam");
    store.db.exec("ALTER TABLE issues ADD COLUMN voided_at TEXT");
    store.db.prepare("UPDATE issues SET voided_at = created_at WHERE id = ?").run(voided.id);
    draft(checked);
    publish();
    expect(read("moves", { flow }).tickets).toEqual([]);
    for (const [issue, why] of [[holds, /holds work and follows no flow itself/], [voided, /was voided/]] as const) {
      expect(refusal(() => write("move", { version: "current", moves: [as(issue)] }))).toMatchObject({ code: "conflict", message: expect.stringMatching(why) });
    }
    // Its place and history are hidden with it.
    expect(store.context(voided.id)).not.toHaveProperty("flow");
    expect(read("resolve", { ref: voided.id })).not.toHaveProperty("history");
  });

  it("takes work in review that no claim ever started", () => {
    const [straight, sentBack] = [ticket("Straight to review"), ticket("Sent back")];
    for (const issue of [straight, sentBack]) store.updateIssue(issue.id, { status: "in_review" }, "bot");
    expect(store.getIssue(straight.id).startedAt).toBeNull();
    store.updateIssue(sentBack.id, { status: "todo" }, "sam");
    draft(buildAndReview);
    publish({ scope: "workspace" });
    expect(read("moves", { flow }).tickets.map(({ ref }: { ref: string }) => ref)).toEqual([straight.identifier, sentBack.identifier]);
    expect(write("move", { version: "current", moves: [as(straight, { stage: "approval" }), as(sentBack, { stage: "build" })] }).moved).toHaveLength(2);
  });

  it("takes a ticket to the flow it would follow now, and to no other", () => {
    draft(buildAndReview);
    publish({ scope: "workspace" });
    const issue = claimed("Building");
    const other = write("duplicate", { flow, name: "Hotfix" }).flow;
    const { version } = write("publish", { flow: other.id, note: "First", baseRevision: other.revision });
    const move = () => write("move", { version: version.versionId, moves: [as(issue)] });
    expect(refusal(move).code).toBe("not_found");
    write("scope", { flow: other.id, scope: "kind:bug" });
    // A publish of a flow the ticket neither is on nor would follow takes it nowhere either.
    write("draft", { flow: other.id, stored: serializeFlow({ ...buildAndReview, name: "Hotfix two" }), baseRevision: read("show", { flow: other.id }).revision });
    expect(refusal(() => write("publish", { flow: other.id, note: "Second", baseRevision: read("show", { flow: other.id }).revision, moves: [as(issue)] }))).toMatchObject({ code: "validation", message: expect.stringMatching(/neither is on Hotfix two nor would follow it/) });
    expect(write("scope", { flow: other.id, scope: issue.identifier }).flowChanged).toMatchObject([{ ref: issue.identifier }]);
    expect(move().moved).toMatchObject([{ from: { flowId: flow, stage: "build" }, to: { flowId: other.id, stage: "build" } }]);
    expect(store.context(issue.id)).not.toHaveProperty("flowChanged");
    write("remove", { flow: other.id });
    expect(refusal(move).code).toBe("not_found");
  });
});

describe("the holder of a ticket somebody moved", () => {
  let issue: Issue;
  beforeEach(() => {
    draft(buildAndReview);
    first = publish({ scope: "workspace" }).version.versionId;
    issue = claimed("Building");
    draft(rebuilt);
    publish({ moves: [as(issue, { stage: "make" })] });
  });

  it("is told on each read, until it goes on from there or lets go", () => {
    expect(store.context(issue.id).flowMoved).toMatchObject({ by: "sam", from: { number: 1, stage: "build", stageName: "Build" }, to: { number: 2, stage: "make", stageName: "Make" } });
    at(issue, "checks");
    store.db.prepare(`INSERT INTO flow_stage_entries (id, issue_id, flow_id, version_id, stage, round, kind, state_version, actor, at)
      SELECT 'o', issue_id, flow_id, version_id, 'make', 1, 'outcome', 3, 'bot', at FROM flow_stage_entries WHERE kind = 'move'`).run();
    expect(store.context(issue.id)).not.toHaveProperty("flowMoved");
  });

  it("is not told of a move before their claim, or after it ended, whatever the clocks say", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const clock = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);
    const told = () => store.context(issue.id).flowMoved !== undefined;
    const move = (stage: string) => {
      // No version takes back an id another removed, so each stage here is new.
      draft({ ...JSON.parse(JSON.stringify(rebuilt).replaceAll('"make"', `"${stage}"`)) as Flow, name: `To ${stage}` });
      publish();
      write("move", { version: "current", moves: [as(issue, { stage })] });
    };
    try {
      store.releaseIssue(issue.id, "bot");
      expect(told()).toBe(false);
      // The mover's clock is an hour behind the next holder's, then an hour ahead.
      store.checkoutIssue(issue.id, "bot");
      expect(told()).toBe(false);
      clock(-60);
      move("second");
      expect(told()).toBe(true);
      clock(60);
      store.checkoutIssue(issue.id, "thief", undefined, { stealIfIdleSeconds: 0 });
      expect(told()).toBe(false);
      store.releaseIssue(issue.id, "thief");
      clock(60);
      move("third");
      clock(-60);
      store.checkoutIssue(issue.id, "bot");
      expect(told()).toBe(false);
      store.updateIssue(issue.id, { status: "todo" }, "sam");
      store.checkoutIssue(issue.id, "bot");
      move("fourth");
      expect(told()).toBe(true);
      // Somebody else's status ends the claim as a release does.
      store.updateIssue(issue.id, { status: "todo" }, "sam");
      store.checkoutIssue(issue.id, "bot");
      expect(told()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cannot record what it judged at the stage it was moved from", () => {
    for (const stale of [{ stage: "build" }, { stateVersion: 1 }, { stage: "make", stateVersion: 1 }]) {
      expect(refusal(() => assertPlaceRead(store, issue.id, stale))).toMatchObject({
        code: "conflict", message: expect.stringMatching(/sam moved it to Make in Make and review v2/), detail: { stage: "make", stateVersion: 2, flowMoved: { by: "sam" } },
      });
    }
    expect(assertPlaceRead(store, issue.id, { stage: "make", stateVersion: 2 })).toEqual(state(issue));
    expect(refusal(() => assertPlaceRead(store, ticket("On none").id, {})).code).toBe("validation");
    store.updateIssue(issue.id, { status: "done" }, "sam");
    expect(refusal(() => assertPlaceRead(store, issue.id, { stage: "make", stateVersion: 2 }))).toMatchObject({ code: "conflict", message: expect.stringMatching(/is done\. Reopen it/) });
  });
});
