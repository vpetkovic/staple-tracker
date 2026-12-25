/**
 * What the holder of a ticket on a flow is told of its stage (`core/flow-stage-block.ts`): what each
 * part of it says, and that a ticket on no flow is told nothing.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { openDb } from "../src/core/db.js";
import { writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { recordFinding, recordReview } from "../src/core/flow-evidence-store.js";
import { recordOutcome, type OutcomeRecorder } from "../src/core/flow-outcomes.js";
import { blockText, landsByFlow, nextSessionStage, stageBlock, stageBlockText } from "../src/core/flow-stage-block.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { sessionStamp, type StampSource } from "../src/core/session-identity.js";
import { WorkspaceStore } from "../src/core/store.js";
import type { Issue } from "../src/core/types.js";
import { buildAndReview, label, path, reviewer, withStage } from "./flow-fixtures.js";

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
const claude = (id: string): StampSource => ({ env: { CLAUDE_CODE_SESSION_ID: id }, process: `${id}-program` });
const by = (session: string): OutcomeRecorder => ({ actor: "bot", stamp: () => sessionStamp(claude(session)) });
const EVER = "2000";

let store: WorkspaceStore;
let ticket: Issue;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "APP");
});

const write = (action: string, command: object): any => writeFlows(store, { action, ...command }, SAM);
function publish(flow: Flow, scope = "workspace"): string {
  const made = write("duplicate", { flow: "staple-default" }).flow;
  const { revision } = write("draft", { flow: made.id, stored: serializeFlow(flow), baseRevision: made.revision }).flow;
  write("publish", { flow: made.id, note: "First", baseRevision: revision, scope });
  return made.id;
}
function claimed(input: Partial<Parameters<WorkspaceStore["createIssue"]>[0]> = {}): Issue {
  ticket = store.createIssue({ title: "Export the report", ...input });
  store.checkoutIssue(ticket.id, "bot", undefined, { stamp: () => sessionStamp(claude("builder")) });
  return ticket;
}
const checkpoint = () => writeCheckpoint(store, ticket.id, { done: "built", next: "ship it", filesTouched: "a.ts" }, "bot");
const record = (outcome: string, who: OutcomeRecorder = by("builder"), note?: string) => recordOutcome(store, ticket.id, { outcome, note }, who);
const block = () => stageBlock(store, ticket.id)!;
const review = (verdict: "pass" | "changes", findings: number, session = "critic") => recordReview(store, ticket.id, { verdict, reviewer: "security", findings }, "critic", claude(session));

/** Build, then a security review by another session, which sends back or passes to sam. */
const reviewed = (more: Flow["fields"] = {}, change: Parameters<typeof withStage>[1] = {}): Flow =>
  withStage("build", { outcomes: [path("pass", "security")] }, withStage("security", {
    fields: { instructions: "Judge it.\n\nSay why.", reviewers: [reviewer("security", { suggestedAgent: "codex" }), reviewer("legal", { when: [label("legal")] })] },
    outcomes: [path("pass", "approval"), path("changes", "build")], ...change,
  }, { ...buildAndReview, fields: { ...buildAndReview.fields, ...more }, stages: buildAndReview.stages.filter(({ id }) => id !== "checks") }));

describe("a ticket on no flow", () => {
  it("is told nothing: with no flow there, before its first claim, and begun before a flow applied", () => {
    claimed();
    expect(stageBlock(store, ticket.id)).toBeNull();
    publish(buildAndReview);
    expect([stageBlock(store, ticket.id), stageBlockText(store, ticket.id), nextSessionStage(store, ticket.id, EVER), landsByFlow(store, ticket.id, EVER)]).toEqual([null, null, null, false]);
    expect(stageBlock(store, store.createIssue({ title: "Not started" }).id)).toBeNull();
  });
});

describe("where it is and what to do", () => {
  it("is the pinned version, the stage, its round and what the stage says", () => {
    const flowId = publish(buildAndReview);
    claimed();
    expect(block()).toMatchObject({
      flow: { flowId, name: "Build and review", number: 1, versionId: expect.any(String), source: { kind: "workspace" }, stage: "build", round: 1, cap: 3 },
      stage: { id: "build", name: "Build", kind: "agent", instructions: "Work on the branch.", suggestedAgent: null, newSession: false, waitsOn: null, fix: [], merge: "person" },
    });
    expect(block()).not.toHaveProperty("flowChanged");
    expect(block().stage).not.toHaveProperty("command");
  });

  it("names the command of a check", async () => {
    publish(buildAndReview);
    claimed();
    checkpoint();
    await record("done");
    expect(block().stage).toMatchObject({ id: "checks", kind: "check", command: "npm test", instructions: null });
    expect(blockText(block())).toContain("\nrun        npm test\n");
  });

  it("names the reviewers this ticket is asked for, as it came, and that they are another session's", async () => {
    publish(reviewed());
    claimed();
    checkpoint();
    await record("pass");
    store.updateIssue(ticket.id, { labels: ["legal"] }, "bot");
    expect(block().stage).toMatchObject({ newSession: true, reviewers: [{ id: "security", name: "Security", suggestedAgent: "codex", independence: "session" }] });
    expect(blockText(block())).toContain("\nsuggested  codex (your call) · a new session\n");
  });

  it("says a person decides, or the round cap holds it, and marks what is theirs to record", async () => {
    publish(reviewed({ roundCap: 1 }));
    claimed();
    checkpoint();
    await record("pass");
    await record("changes", by("critic"));
    expect(block().stage).toMatchObject({ id: "security", waitsOn: expect.stringMatching(/is at its round cap and waits on sam/) });
    publish(withStage("build", { outcomes: [path("pass", "approval")] }, { ...buildAndReview, stages: buildAndReview.stages.filter(({ id }) => id !== "checks" && id !== "security") }), "kind:bug");
    claimed({ title: "Other", kind: "bug" });
    checkpoint();
    await record("pass");
    expect(block().stage).toMatchObject({ kind: "person", waitsOn: expect.stringMatching(/on a decision by sam/), outcomes: [{ outcome: "pass", person: true, command: `staple flow record ${ticket.identifier} pass --person` }, { outcome: "send_back", person: true }] });
  });

  it("asks nothing more of a finished ticket", () => {
    publish(buildAndReview);
    claimed();
    store.updateIssue(ticket.id, { status: "done" }, "sam", undefined, { person: { via: "cli" } });
    expect(block()).toMatchObject({ flow: { stage: "build" }, stage: { id: "build", instructions: null, gates: [], outcomes: [], fix: [] } });
  });

  it("says that this computer cannot read a version it does not hold, and nothing it would have to guess", () => {
    publish(buildAndReview);
    claimed();
    store.db.prepare("DELETE FROM flow_versions").run();
    expect(block().stage).toMatchObject({ id: "build", name: null, kind: null, gates: [{ gate: "stage", state: "unverifiable" }], outcomes: [], merge: "person" });
    expect(stageBlockText(store, ticket.id)).toBeNull();
  });
});

describe("what it takes to leave", () => {
  it("is each gate as it stands now, the workspace's too", () => {
    publish(buildAndReview);
    claimed();
    store.setSetting("flows.floor", { agent: ["branch-set"] }, "sam", { via: "cli" });
    const states = () => block().stage.gates.map(({ gate, state, floor }) => [gate, state, floor]);
    expect(states()).toEqual([["worklog-current", "missing", undefined], ["branch-set", "missing", true]]);
    expect(block().stage.gates[1]).toMatchObject({ label: "Branch recorded", message: expect.stringContaining("staple branch") });
    expect(block().floorChanged).toMatchObject({ stage: "build", gates: [{ id: "branch-set" }] });
    checkpoint();
    expect(states()[0]).toEqual(["worklog-current", "met", undefined]);
    const text = blockText(block());
    expect(text).toContain("\nnote       this workspace also asks for Branch recorded here\n");
    expect(text).toContain("\nto leave   ✓ Worklog current\n           ○ Branch recorded\n");
  });

  it("is each outcome, where it leads this ticket now, and what decides between its paths", () => {
    publish(buildAndReview);
    const { identifier } = claimed({ labels: ["security"] });
    const [security, checks] = [{ id: "security", name: "Security" }, { id: "checks", name: "Checks" }];
    const done = { outcome: "done", command: `staple flow record ${identifier} done`, person: false, paths: [{ to: security, when: ["label is security"] }, { to: checks, when: [] }] };
    expect(block().stage.outcomes).toEqual([{ ...done, to: security }]);
    expect(blockText(block())).toMatch(/done {2}goes to Security\n {13}Security when label is security\n {13}Checks otherwise$/);
    store.updateIssue(ticket.id, { labels: [] }, "bot");
    expect(block().stage.outcomes).toEqual([{ ...done, to: checks }]);
  });

  it("says where an outcome past the round cap leads instead, as recording it does", async () => {
    publish(reviewed({ roundCap: 1 }));
    claimed();
    checkpoint();
    await record("pass");
    expect(block().stage.outcomes).toMatchObject([{ outcome: "pass", to: { id: "approval" } }, { outcome: "changes", to: null, pastCap: { waitsOn: "sam" } }]);
    expect(block().stage.outcomes[0]).not.toHaveProperty("pastCap");
    expect(blockText(block())).toContain("is past the round cap, so it waits on sam");
    expect((await record("changes", by("critic"))).outcome).toMatchObject({ path: null, atCap: { waitsOn: "sam" } });

    publish(reviewed({ roundCap: 1 }, { outcomes: [path("pass", "approval"), path("changes", "build"), path("escalate", "approval")] }), "kind:bug");
    claimed({ title: "Other", kind: "bug" });
    checkpoint();
    await record("pass");
    expect(block().stage.outcomes[1]).toMatchObject({ to: { id: "approval" }, pastCap: { waitsOn: null } });
    expect((await record("changes", by("critic"))).outcome).toMatchObject({ stage: { id: "approval" }, atCap: { waitsOn: null } });
  });
});

describe("the findings to fix", () => {
  async function sentBack(flow: Flow): Promise<void> {
    publish(flow);
    claimed();
    checkpoint();
    await record("pass");
    const { id } = review("changes", 3);
    /** Never two in one instant: which came last would be read off their ids. */
    const answer = (number: number, disposition: string, note: string) => {
      for (const at = Date.now(); Date.now() === at;) { /* a millisecond */ }
      recordFinding(store, ticket.id, { review: id, number, disposition, note } as Parameters<typeof recordFinding>[2], "bot", claude("critic"));
    };
    answer(1, "note-only", "Never mind");
    answer(1, "fix-here", "Totals are off by one");
    answer(2, "note-only", "A nit");
    expect(block().stage.fix).toEqual([]);
    await record("changes", by("critic"));
  }

  it("are the ones the last round kept, as they were answered last, and the ones nobody answered", async () => {
    await sentBack(reviewed());
    expect(block()).toMatchObject({ flow: { stage: "build", round: 2 }, stage: { fix: [{ number: 1, reviewer: "security", note: "Totals are off by one" }, { number: 3, note: null, unanswered: true }] } });
    expect(block().stage.fix).toHaveLength(2);
    expect(blockText(block())).toContain("\nfix        Totals are off by one\n           Finding 3 by security, which nobody has classified\n");
  });

  it("are there too where sending back counts no round", async () => {
    await sentBack(reviewed({}, { outcomes: [path("pass", "approval"), path("changes", "build", { countsRound: false })] }));
    expect(block()).toMatchObject({ flow: { round: 1 }, stage: { id: "build", fix: [{ number: 1 }, { number: 3 }] } });
  });
});

describe("what changed under its holder", () => {
  it("is said beside the stage", () => {
    const first = publish(buildAndReview);
    const epic = store.createIssue({ title: "Epic", kind: "epic" });
    claimed({ parent: epic.id });
    const other = publish({ ...buildAndReview, name: "Hotfix" }, epic.identifier);
    expect(block()).toMatchObject({ flowChanged: { from: { flowId: first }, to: { flowId: other, name: "Hotfix" } }, flow: { flowId: first, source: null } });
    expect(blockText(block())).toContain(`\nnote       keeps Build and review v1; Hotfix v1 applies now · parent ${epic.identifier}\n`);
    write("move", { version: "current", moves: [{ ref: ticket.identifier, stateVersion: 1 }] });
    expect(block()).toMatchObject({ flow: { flowId: other }, flowMoved: { by: "sam", to: { flowId: other } } });
    expect(block()).not.toHaveProperty("flowChanged");
    expect(blockText(block())).toContain("\nnote       sam moved it from Build in Build and review v1 to Build in Hotfix v1\n");
  });
});

describe("a stage another session has to do", () => {
  it("is one an outcome took the ticket to since then, and not one it was already at", async () => {
    publish(reviewed());
    claimed();
    checkpoint();
    expect(nextSessionStage(store, ticket.id, EVER)).toBeNull();
    await record("pass");
    expect(nextSessionStage(store, ticket.id, EVER)).toBe("Security");
    expect(nextSessionStage(store, ticket.id, "2999")).toBeNull();
    await record("changes", by("critic"));
    expect(nextSessionStage(store, ticket.id, EVER)).toBeNull();
  });

  it("is not one whose review is anyone's, nor any other kind of stage", async () => {
    publish(reviewed({}, { fields: { reviewers: [reviewer("security", { independence: "none" })] } }));
    claimed();
    checkpoint();
    await record("pass");
    expect(block().stage.newSession).toBe(false);
    expect(nextSessionStage(store, ticket.id, EVER)).toBeNull();
    publish(buildAndReview, "kind:bug");
    claimed({ title: "Other", kind: "bug" });
    checkpoint();
    await record("done");
    expect(nextSessionStage(store, ticket.id, EVER)).toBeNull();
  });
});

describe("merging", () => {
  /** Build, then a stage that merges, held to the branch it names. */
  const ships = (merge: string): Flow => withStage("build", { outcomes: [path("pass", "checks")] }, withStage("checks", {
    kind: "agent", name: "Ship", fields: { instructions: "Merge it." }, gates: [{ kind: "worklog-current", fields: {} }, { kind: "branch-set", fields: {} }], outcomes: [path("pass", "finished"), path("merged", "finished")],
  }, { ...buildAndReview, fields: { ...buildAndReview.fields, merge }, stages: buildAndReview.stages.filter(({ id }) => id !== "security" && id !== "approval") }));

  it("is a person's, unless the flow says the agent merges, and then at the stage that has it alone", async () => {
    publish(ships("agent-when-gates-pass"));
    claimed();
    checkpoint();
    expect(block().stage.merge).toBe("not-here");
    expect(landsByFlow(store, ticket.id, EVER)).toBe(false);
    await record("pass");
    expect(block().stage.merge).toBe("agent-when-gates-pass");
    // Not every gate is met there.
    expect(landsByFlow(store, ticket.id, EVER)).toBe(false);
    store.addComment(ticket.id, "working on branch feat/export", "bot");
    expect(block().stage.gates.map(({ state }) => state)).toEqual(["met", "met"]);
    expect(landsByFlow(store, ticket.id, EVER)).toBe(true);
    // And once the ticket went on from there, from the time it did.
    await record("pass");
    expect(store.getIssue(ticket.id).status).toBe("done");
    expect([landsByFlow(store, ticket.id, EVER), landsByFlow(store, ticket.id, "2999")]).toEqual([true, false]);
  });

  it("is never allowed by a flow where a person merges", async () => {
    publish(ships("person"));
    claimed();
    checkpoint();
    await record("pass");
    store.addComment(ticket.id, "working on branch feat/export", "bot");
    expect(block().stage).toMatchObject({ merge: "person", gates: [{ state: "met" }, { state: "met" }] });
    expect(landsByFlow(store, ticket.id, EVER)).toBe(false);
  });
});
