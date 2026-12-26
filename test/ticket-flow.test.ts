/**
 * A ticket on a flow (`core/ticket-flow.ts`): the first claim puts it at a stage, and nothing but an
 * outcome or a person's move takes it off. Every other thing that happens to it is one more line of
 * its history.
 */
import { StatementSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openDb } from "../src/core/db.js";
import { readFlows, writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { stageHistory, ticketFlowState } from "../src/core/flow-records.js";
import { addFlowVersion, addStageEntry, createFlow, updateFlow } from "../src/core/flow-store.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { bindJournal } from "../src/core/journal.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import type { Issue } from "../src/core/types.js";
import { writeStoredRepositoryId } from "../src/core/repo-identity.js";
import { buildAndReview, label, path, withStage } from "./flow-fixtures.js";

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
let store: WorkspaceStore;
beforeEach(() => {
  store = workspace();
});

function workspace(): WorkspaceStore {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  const made = new WorkspaceStore(db, "test", "APP");
  made.addKind({ id: "milestone", label: "Milestone" });
  return made;
}

/** A flow published where `scope` says. */
function published(scope = "workspace", flow: Flow = buildAndReview): { id: string; versionId: string } {
  const made = write("duplicate", { flow: "staple-default" }).flow as { id: string; revision: string };
  const { revision } = write("draft", { flow: made.id, stored: serializeFlow(flow), baseRevision: made.revision }).flow;
  return { id: made.id, versionId: write("publish", { flow: made.id, note: "First", baseRevision: revision, scope }).version.versionId };
}
const write = (action: string, command: Record<string, unknown>): any => writeFlows(store, { action, ...command }, SAM);
const ticket = (input: Partial<Parameters<WorkspaceStore["createIssue"]>[0]> = {}): Issue => store.createIssue({ title: "Export the report", allowDuplicate: true, ...input });
const claimed = (input: Parameters<typeof ticket>[0] = {}): Issue => store.checkoutIssue(ticket(input).id, "bot");
const state = (issue: Issue) => ticketFlowState(store.db, issue.id)!;
const history = (issue: Issue) => stageHistory(store.db, issue.id);
const kinds = (issue: Issue) => history(issue).map(({ kind }) => kind);
const OFF = { flowId: null, flowVersionId: null, flowStage: null, flowRound: null, flowCapExtra: null, flowStateVersion: null };

describe("the first claim under a flow", () => {
  it("pins the version in effect, enters its first stage and writes one line of history", () => {
    const flow = published();
    const issue = ticket();
    expect(state(issue)).toEqual(OFF);
    store.checkoutIssue(issue.id, "bot", undefined, { attempt: { harness: "claude_code", harnessSession: "abc" } });
    expect(state(issue)).toEqual({ flowId: flow.id, flowVersionId: flow.versionId, flowStage: "build", flowRound: 1, flowCapExtra: null, flowStateVersion: 1 });
    expect(history(issue)).toMatchObject([{ kind: "enter", flowId: flow.id, versionId: flow.versionId, stage: "build", round: 1, stateVersion: 1, actor: "bot", session: expect.stringMatching(/./) }]);
  });

  it("takes the first path out of the start that the ticket meets", () => {
    published("workspace", withStage("start", { outcomes: [path("pass", "security", { when: [label("security")] }), path("pass", "build")] }));
    expect(state(claimed({ labels: ["security"] })).flowStage).toBe("security");
    expect(state(claimed()).flowStage).toBe("build");
  });

  it("refuses a flow a newer Staple wrote, and claims nothing", () => {
    const flow = createFlow(store, { scope: { kind: "issue", id: ticket().id } }, "sam");
    const version = addFlowVersion(store, { flowId: flow.id, stored: serializeFlow(buildAndReview).replace('"schema":1', '"schema":99'), note: null }, "sam");
    updateFlow(store, flow.id, { headVersionId: version.versionId }, "sam");
    const issue = store.listIssues()[0]!;
    expect(() => store.checkoutIssue(issue.id, "bot")).toThrow(expect.objectContaining({ code: "conflict", message: expect.stringMatching(/newer Staple/) }));
    expect(store.getIssue(issue.id)).toEqual(issue);
  });

  it("leaves out for good what was ever started before the flow came, whatever happens to it since", () => {
    const review = (issue: Issue) => store.updateIssue(issue.id, { status: "in_review" }, "bot");
    const to = (status: string, by = "sam") => (issue: Issue) => store.updateIssue(issue.id, { status }, by);
    const routes: Array<[string, (issue: Issue) => unknown, (issue: Issue) => unknown]> = [
      ["released", () => undefined, (issue) => store.releaseIssue(issue.id, "bot")],
      ["blocked", to("blocked", "bot"), () => undefined],
      ["sent back", review, to("todo")],
      ["finished and reopened", to("done"), to("todo")],
      ["stolen", () => undefined, (issue) => store.checkoutIssue(issue.id, "thief", undefined, { stealIfIdleSeconds: 0 })],
    ];
    const begun = routes.map(([, before]) => {
      const issue = claimed();
      before(issue);
      return issue;
    });
    // Neither of these has a start the ticket itself records.
    const reviewed = ticket();
    review(reviewed);
    store.updateIssue(reviewed.id, { status: "todo" }, "sam");
    const born = ticket({ status: "in_review" });
    // A device that joined from a snapshot has no timeline to read it off.
    store.db.prepare("DELETE FROM events WHERE issue_id = ?").run(born.id);
    published();
    routes.forEach(([, , after], index) => after(begun[index]!));
    for (const issue of [...begun, reviewed]) if (store.getIssue(issue.id).status !== "in_progress") store.checkoutIssue(issue.id, "other");
    store.checkoutIssue(born.id, "other", ["in_review"]);
    [...routes.map(([what]) => what), "reviewed and sent back", "born in review"].forEach((what, index) => {
      const issue = [...begun, reviewed, born][index]!;
      expect([store.getIssue(issue.id).status, state(issue), history(issue)], what).toEqual(["in_progress", OFF, []]);
    });
  });

  it("is the first start by any road, and one no claim made says which status it wrote", () => {
    published();
    const [active, reviewed, expected] = [ticket(), ticket(), ticket({ status: "todo" })];
    store.updateIssue(active.id, { status: "in_progress", assignee: "bot" }, "sam");
    store.updateIssue(reviewed.id, { status: "in_review" }, "bot");
    store.checkoutIssue(expected.id, "bot", ["todo"]);
    const born = ["in_progress", "in_review"].map((status) => ticket({ status, assignee: "bot", createdBy: "sam" }));
    const reopened = ticket();
    store.updateIssue(reopened.id, { status: "done" }, "sam");
    expect(state(reopened)).toEqual(OFF);
    store.checkoutIssue(reopened.id, "bot", ["done"]);
    for (const [issue, detail] of [
      [active, { from: "backlog", to: "in_progress" }], [reviewed, { from: "backlog", to: "in_review" }], [expected, null],
      [born[0]!, { from: null, to: "in_progress" }], [born[1]!, { from: null, to: "in_review" }], [reopened, null],
    ] as const) {
      expect(state(issue)).toMatchObject({ flowStage: "build", flowRound: 1, flowStateVersion: 1 });
      expect(history(issue)).toMatchObject([{ kind: "enter", stage: "build", detail }]);
    }
    // It is on it already: a later claim is a line of its own.
    store.checkoutIssue(reviewed.id, "other", ["in_review"]);
    expect(kinds(reviewed)).toEqual(["enter", "claim"]);
  });

  it("is not a parent's, whose status its tickets give it", () => {
    published();
    const parent = ticket({ title: "Epic", kind: "epic" });
    claimed({ parent: parent.id });
    expect([store.getIssue(parent.id).status, state(parent), history(parent)]).toEqual(["in_progress", OFF, []]);
  });
});

describe("a workspace with no flow of its own", () => {
  /** Everything a claim, a release, a review and a close write: rows, events and operations. */
  function written(prepare: (made: WorkspaceStore) => void) {
    store = workspace();
    writeStoredRepositoryId(store.db, "0e77fa01-0000-4000-8000-000000000001");
    bindJournal(store.db, "device-a");
    prepare(store);
    const before = (store.db.prepare("SELECT COALESCE(MAX(rowid), 0) AS at FROM sync_outbox").get() as { at: number }).at;
    const issue = ticket();
    store.checkoutIssue(issue.id, "bot");
    store.releaseIssue(issue.id, "bot");
    store.checkoutIssue(issue.id, "bot");
    store.updateIssue(issue.id, { status: "in_review" }, "bot");
    store.updateIssue(issue.id, { status: "done", kind: "bug" }, "sam");
    const shown = store.context(issue.id);
    const ops = store.db.prepare("SELECT entity, verb, payload FROM sync_outbox WHERE rowid > ? ORDER BY rowid").all(before) as Array<{ entity: string; verb: string; payload: string }>;
    return {
      columns: ops.map((op) => [op.entity, op.verb, Object.keys(JSON.parse(op.payload) as object).sort()]),
      events: (store.db.prepare("SELECT kind FROM events WHERE issue_id = ? ORDER BY seq").all(issue.id) as Array<{ kind: string }>).map(({ kind }) => kind),
      shown: Object.keys(shown).sort(), state: state(issue), history: history(issue),
    };
  }

  it("writes what it wrote before: no state, no history, no field of a flow in any operation or answer", () => {
    const plain = written(() => undefined);
    expect([plain.state, plain.history]).toEqual([OFF, []]);
    expect(JSON.stringify(plain.columns)).not.toMatch(/flow/i);
    expect(plain.shown.filter((key) => /flow/i.test(key))).toEqual([]);
    expect(plain.events.filter((kind) => /flow/.test(kind))).toEqual([]);
    // Pinned from the build before tickets followed flows.
    expect(plain.events).toEqual(["issue_created", "checkout", "attempt_started", "release", "attempt_ended", "checkout", "attempt_started", "status_changed", "attempt_ended", "status_changed"]);
    expect(plain.columns.map(([entity, verb]) => `${entity as string}.${verb as string}`)).toEqual([
      "issue.create",
      "issue.update", "attempt.create", "attemptTransition.create",
      "issue.update", "attempt.update", "attemptTransition.create",
      "issue.update", "attempt.create", "attemptTransition.create",
      "issue.update", "attempt.update", "attemptTransition.create",
      "issue.update",
    ]);
    // A flow that is only a draft, and Staple's own named as the default, are no flow either.
    expect(written((made) => {
      writeFlows(made, { action: "duplicate", flow: "staple-default" }, SAM);
      made.resetSetting("flows.default", "sam", { via: "cli" });
    })).toEqual(plain);
  });
});

describe("what happens to a ticket outside its flow", () => {
  let issue: Issue;
  beforeEach(() => {
    published();
    issue = claimed();
  });
  const held = () => ({ ...state(issue) });
  const last = () => history(issue).at(-1)!;

  it("keeps its stage, round and pin through a release and the next claim", () => {
    const before = held();
    store.releaseIssue(issue.id, "bot");
    expect(last()).toMatchObject({ kind: "release", stage: "build", round: 1, stateVersion: 1, actor: "bot", detail: { from: "in_progress", to: "todo", holder: "bot" } });
    store.checkoutIssue(issue.id, "other");
    expect(held()).toEqual(before);
    expect(kinds(issue)).toEqual(["enter", "release", "claim"]);
    expect(last()).toMatchObject({ kind: "claim", stage: "build", round: 1, actor: "other" });
  });

  it("reads in the order it happened, however fast it does", () => {
    const { flowId, flowVersionId, flowStateVersion } = held();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(last().at) });
    for (let round = 1; round <= 20; round += 1) {
      addStageEntry(store, { ...last(), id: undefined, flowId: flowId!, versionId: flowVersionId!, stateVersion: flowStateVersion!, kind: "release", round }, "bot");
    }
    vi.useRealTimers();
    expect(history(issue).slice(1).map(({ round }) => round)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
  });

  it("hides its place and history while it is voided, and gives them back with it", () => {
    store.setSetting("labs.retraction", true, "sam", { via: "cli" });
    // Started by a status alone, so nothing says a claim was ever at work and a person may void it.
    const mistake = ticket({ title: "A mistake" });
    store.updateIssue(mistake.id, { status: "in_review" }, "bot");
    store.updateIssue(mistake.id, { status: "todo" }, "sam");
    const [place, lines] = [state(mistake), history(mistake)];
    store.voids().void(mistake.id, { reason: "Filed twice" }, "sam", { person: { via: "cli" } });
    const hidden = readFlows(store, { action: "resolve", ref: mistake.id });
    expect([store.context(mistake.id).flow, hidden]).toEqual([undefined, { ref: mistake.identifier, flow: null, shadowed: [], ignored: [] }]);
    store.voids().restore(mistake.id, "sam", { person: { via: "cli" } });
    expect([state(mistake), history(mistake)]).toEqual([place, lines]);
    expect(store.context(mistake.id).flow).toMatchObject({ stage: "build", round: 1 });
  });

  for (const [how, end] of [
    ["the holder lets go", () => store.releaseIssue(issue.id, "bot")],
    ["a person restores it", () => store.voids().restore(issue.id, "sam", { person: { via: "cli" } })],
  ] as const) {
    it(`shows a ticket another device voided under its holder, and logs the claim that ends when ${how}`, () => {
      store.setSetting("labs.retraction", true, "sam", { via: "cli" });
      // What a sync leaves when the void wins the status and the claim stands.
      store.db.prepare("UPDATE issues SET status = 'cancelled', cancelled_at = updated_at, voided_at = updated_at, void_root = id, void_prior = ? WHERE id = ?")
        .run(JSON.stringify({ status: "todo" }), issue.id);
      expect(store.context(issue.id).flow).toMatchObject({ stage: "build" });
      end();
      expect(last()).toMatchObject({ kind: "release", detail: { from: "cancelled", holder: "bot" } });
      expect(kinds(issue)).toEqual(["enter", "release"]);
      expect(store.context(issue.id).flow === undefined).toBe(how === "the holder lets go");
    });
  }

  it("logs no release where nobody held it, and the claim that reopens it", () => {
    store.releaseIssue(issue.id, "bot");
    store.updateIssue(issue.id, { status: "in_progress" }, "sam");
    store.releaseIssue(issue.id, "zed");
    expect(last()).toMatchObject({ kind: "override", actor: "zed", detail: { from: "in_progress", to: "todo", holder: null } });
    store.updateIssue(issue.id, { status: "done" }, "sam");
    const lines = kinds(issue).length;
    store.checkoutIssue(issue.id, "other", ["done"]);
    expect(kinds(issue).slice(lines)).toEqual(["override", "claim"]);
    expect(history(issue).at(-2)).toMatchObject({ kind: "override", actor: "other", detail: { from: "done", to: "in_progress", toCategory: "active", holder: null } });
  });

  it("names the session its holder worked in, not one that coordinated", () => {
    store.releaseIssue(issue.id, "bot");
    store.checkoutIssue(issue.id, "bot", undefined, { attempt: { harness: "claude_code", harnessSession: "worked" } });
    const worked = store.attemptSummary(issue.id).current!.harness!.sessionRef;
    store.openOrchestratorAttempt(issue.id, "bot", "orchestrator", { harness: "claude_code", harnessSession: "coordinated" });
    store.releaseIssue(issue.id, "bot");
    expect(last().session).toBe(worked);
  });

  it("logs a steal and a stale release as the holder's release, by whoever did it", () => {
    const before = held();
    store.checkoutIssue(issue.id, "thief", undefined, { stealIfIdleSeconds: 0 });
    expect(history(issue).slice(-2)).toMatchObject([
      { kind: "release", actor: "thief", detail: { from: "in_progress", to: "in_progress", holder: "bot" } }, { kind: "claim", actor: "thief" },
    ]);
    store.releaseIssue(issue.id, "sweeper", { ifIdleSeconds: 0 });
    expect(last()).toMatchObject({ kind: "release", actor: "sweeper", detail: { holder: "thief" } });
    expect(held()).toEqual(before);
  });

  for (const status of ["todo", "backlog", "blocked"]) {
    it(`logs the holder putting it back to ${status} as a release`, () => {
      const before = held();
      store.updateIssue(issue.id, { status }, "bot");
      expect(last()).toMatchObject({ kind: "release", actor: "bot", detail: { from: "in_progress", to: status, holder: "bot" } });
      expect(held()).toEqual(before);
    });
  }

  it("says nothing of a dependency that blocks it", () => {
    const before = held();
    store.setBlockedBy(issue.id, [ticket({ title: "First" }).id], "sam");
    expect([held(), kinds(issue)]).toEqual([before, ["enter"]]);
  });

  it("logs a status somebody else wrote as an override, and freezes the state of a finished ticket", () => {
    const before = held();
    store.updateIssue(issue.id, { status: "todo" }, "sam");
    expect(last()).toMatchObject({ kind: "override", actor: "sam", detail: { from: "in_progress", to: "todo", toCategory: "ready", holder: "bot" } });
    store.updateIssue(issue.id, { status: "cancelled" }, "sam");
    expect(last()).toMatchObject({ kind: "override", stage: "build", round: 1, detail: { from: "todo", to: "cancelled", toCategory: "cancelled", holder: null } });
    // Reopened, it is where it was, and a claim resumes it there.
    store.updateIssue(issue.id, { status: "todo" }, "sam");
    store.checkoutIssue(issue.id, "other");
    expect(held()).toEqual(before);
    store.updateIssue(issue.id, { status: "done" }, "other");
    expect(kinds(issue)).toEqual(["enter", "override", "override", "override", "claim", "override"]);
    expect(held()).toEqual(before);
  });

  it("takes no parent gate, which would ask again what its flow decides", () => {
    ticket({ title: "Child", parent: issue.id });
    const elsewhere = new RegExp(`${issue.identifier} is on a flow, which says who approves it.*staple flow record ${issue.identifier}`);
    expect(() => store.gateIssue(issue.id, { owner: "sam" }, "bot")).toThrow(elsewhere);
    expect(() => store.approveGate(issue.id, {}, "sam")).toThrow(elsewhere);
    expect(() => store.requestChanges(issue.id, { comment: "Not yet" }, "sam")).toThrow(elsewhere);
    expect(kinds(issue)).toEqual(["enter"]);
  });

  it("opens to be worked when a gate it had before it was put on a flow is answered, whatever its children did", () => {
    const child = ticket({ title: "Child", parent: issue.id });
    store.db.prepare("UPDATE issues SET status = 'awaiting_approval', checkout_agent = NULL, checkout_at = NULL, gate_state = 'pending', gate_owner = 'sam' WHERE id = ?").run(issue.id);
    store.updateIssue(child.id, { status: "done" }, "sam", undefined, { writer: { person: { via: "cli" } } });
    expect(store.approveGate(issue.id, {}, "sam").status).toBe("todo");
    expect(last()).toMatchObject({ kind: "override", actor: "sam", detail: { to: "todo" } });
  });

  it("writes no line for an edit that moves nothing", () => {
    store.updateIssue(issue.id, { title: "Export", status: "in_progress", priority: "high" }, "bot");
    store.addComment(issue.id, "Still at it", "bot");
    expect(kinds(issue)).toEqual(["enter"]);
  });

  it("leaves the history of an outcome to the outcome", () => {
    store.updateIssue(issue.id, { status: "in_review" }, "bot", undefined, { flowOutcome: true });
    expect(kinds(issue)).toEqual(["enter"]);
  });
});

describe("a ticket whose nearest flow changed", () => {
  const flowOf = (issue: Issue) => store.context(issue.id).flow!;

  it("keeps its pin through a new parent and a new task type, and the write says which flow it would follow", () => {
    const flow = published();
    const epic = ticket({ title: "Epic", kind: "epic" });
    const other = published(epic.identifier, { ...buildAndReview, name: "Hotfix" });
    const bugs = published("kind:bug", { ...buildAndReview, name: "Bugs" });
    const issue = claimed();
    const before = state(issue);
    const from = { flowId: flow.id, name: "Build and review", versionId: flow.versionId, number: 1 };

    const moved = store.updateIssueResult(issue.id, { parent: epic.identifier }, "sam").issue as Issue & { flowChanged?: unknown };
    expect(moved.flowChanged).toEqual({ from, to: { flowId: other.id, name: "Hotfix", versionId: other.versionId, number: 1 }, source: { kind: "parent", ref: epic.identifier } });
    // The nearer parent still hides it: nothing changed, so nothing is said.
    expect(store.updateIssue(issue.id, { kind: "bug" }, "sam")).not.toHaveProperty("flowChanged");
    expect(store.updateIssue(issue.id, { parent: null }, "sam")).toMatchObject({ flowChanged: { from, to: { flowId: bugs.id }, source: { kind: "kind", ref: "bug" } } });
    expect(store.updateIssue(issue.id, { kind: "task" }, "sam")).not.toHaveProperty("flowChanged");
    expect(state(issue)).toEqual(before);
    expect(kinds(issue)).toEqual(["enter"]);
  });

  it("is not said of a ticket the same write finishes", () => {
    published();
    const epic = ticket({ title: "Epic", kind: "epic" });
    published(epic.identifier, { ...buildAndReview, name: "Hotfix" });
    expect(store.updateIssue(claimed().id, { status: "done", parent: epic.identifier }, "sam")).not.toHaveProperty("flowChanged");
  });

  it("is said of the tickets under one that moved, the first fifty and how many there were", () => {
    published();
    const [top, epic, target] = ["Top", "Epic", "Target"].map((title) => ticket({ title, kind: "epic" })) as [Issue, Issue, Issue];
    store.updateIssue(epic.id, { parent: top.id }, "sam");
    const other = published(target.identifier, { ...buildAndReview, name: "Hotfix" });
    const below = Array.from({ length: 51 }, () => claimed({ parent: epic.id }));
    const [unstarted, done] = [ticket({ parent: epic.id }), claimed({ parent: epic.id })];
    store.updateIssue(done.id, { status: "done" }, "sam");
    const answer = store.updateIssue(top.id, { parent: target.id }, "sam");
    expect(answer).not.toHaveProperty("flowChanged");
    expect(answer.flowChangedBelowTotal).toBe(51);
    expect(answer.flowChangedBelow!.map(({ ref }) => ref)).toEqual(below.slice(0, 50).map(({ identifier }) => identifier));
    expect(answer.flowChangedBelow![0]).toMatchObject({ to: { flowId: other.id }, source: { kind: "parent", ref: target.identifier } });
    expect(JSON.stringify(answer)).not.toContain(unstarted.identifier + '"');
    expect(write("scope", { flow: other.id, scope: "none" })).not.toHaveProperty("flowChangedTotal");
    expect(write("scope", { flow: other.id, scope: target.identifier })).toMatchObject({ flowChangedTotal: 51, flowChanged: { length: 50 } });
  });

  it("says so on each read while it lasts, and in the answer of the write that brought the flow", () => {
    const flow = published();
    const epic = ticket({ title: "Epic", kind: "epic" });
    const [issue, done] = [claimed({ parent: epic.id }), claimed({ parent: epic.id })];
    store.updateIssue(done.id, { status: "done" }, "sam");
    expect(store.context(issue.id)).not.toHaveProperty("flowChanged");
    const { flow: copy } = write("duplicate", { flow: flow.id, name: "Hotfix" });
    const answer = write("publish", { flow: copy.id, note: "First", baseRevision: copy.revision, scope: epic.identifier });
    expect(answer.flowChanged).toMatchObject([{ ref: issue.identifier, from: { flowId: flow.id }, to: { flowId: copy.id }, source: { kind: "parent", ref: epic.identifier } }]);
    expect(store.context(issue.id)).toMatchObject({ flow: { flowId: flow.id, source: null, shadowed: [] }, flowChanged: { to: { flowId: copy.id } } });
    expect(store.context(done.id)).not.toHaveProperty("flowChanged");
    expect(write("scope", { flow: copy.id, scope: "none" })).not.toHaveProperty("flowChanged");
    expect(flowOf(issue).source).toEqual({ kind: "workspace", ref: null });
  });
});

describe("reading a ticket on a flow", () => {
  it("names the flow, the version, its source, the ones it hides, the stage and the round of its cap", () => {
    const everywhere = published();
    const issue = ticket();
    const own = published(issue.identifier, { ...buildAndReview, name: "Its own" });
    expect(store.context(issue.id)).not.toHaveProperty("flow");
    store.checkoutIssue(issue.id, "bot");
    expect(store.context(issue.id).flow).toEqual({
      flowId: own.id, name: "Its own", versionId: own.versionId, number: 1, source: { kind: "ticket", ref: issue.identifier },
      shadowed: [{ flowId: everywhere.id, name: "Build and review", versionId: everywhere.versionId, number: 1, source: { kind: "workspace", ref: null } }],
      stage: "build", stageName: "Build", round: 1, cap: 3, capExtra: 0, stateVersion: 1,
    });
    const shown = readFlows(store, { action: "resolve", ref: issue.id });
    expect(shown).toMatchObject({ flow: { flowId: own.id, stage: "build", stored: expect.any(String) }, shadowed: [{ flowId: everywhere.id }], history: [{ kind: "enter", stage: "build" }] });
  });

  it("still reads a ticket whose version this device does not hold yet", () => {
    const flow = published();
    const issue = claimed();
    store.db.prepare("DELETE FROM flow_versions").run();
    expect(store.context(issue.id).flow).toMatchObject({ flowId: flow.id, name: null, number: null, stage: "build", stageName: null, cap: null });
    expect(readFlows(store, { action: "resolve", ref: issue.id })).toMatchObject({ flow: { stored: null } });
  });

  it("costs a ticket on no flow nothing, and a list nothing at all", () => {
    const statements = (read: () => unknown): number => {
      const proto = StatementSync.prototype as unknown as Record<"all" | "get", (...args: unknown[]) => unknown>;
      const { all, get } = proto;
      let count = 0;
      proto.all = function (this: unknown, ...args: unknown[]) { count += 1; return all.apply(this, args); };
      proto.get = function (this: unknown, ...args: unknown[]) { count += 1; return get.apply(this, args); };
      try {
        read();
      } finally {
        Object.assign(proto, { all, get });
      }
      return count;
    };
    const plain = claimed();
    const [show, list] = [() => store.context(plain.id), () => store.listIssues()];
    show();
    const before = [statements(show), statements(list)];
    published();
    const flowed = claimed();
    expect([statements(show), statements(list)]).toEqual(before);
    // One flow and one version to read, however many tickets are on it.
    const one = statements(() => store.context(flowed.id));
    for (let more = 0; more < 5; more += 1) claimed();
    expect(statements(() => store.context(flowed.id))).toBe(one);
    expect(statements(list)).toBe(before[1]);
  });
});
