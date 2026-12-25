/**
 * What a flow leaves to a person on the attention list (`core/flow-attention.ts`), and what answering
 * it does: a ticket at a person's stage, one at its round cap, and a proposed version.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { attentionList, attentionText, dismissAttention, sortAttention, workspaceAttention, type AttentionRow } from "../src/core/attention.js";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { openDb } from "../src/core/db.js";
import { readFlows, writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { flowChanges } from "../src/core/flow-changes.js";
import { allowRound, decideAtStage, recordOutcome, type OutcomeInput } from "../src/core/flow-outcomes.js";
import { flowProposals, stageHistory, ticketFlowState } from "../src/core/flow-records.js";
import type { Flow, Stage } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import type { ExternalItem } from "../src/core/integrations/contracts.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import type { Issue } from "../src/core/types.js";
import { buildAndReview, path, stage, withStage } from "./flow-fixtures.js";

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
const BOT: FlowActor = { actor: "bot" };

let store: WorkspaceStore;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "APP");
});

const gates = (...kinds: string[]) => kinds.map((kind) => ({ kind, fields: {} }));
const bare = withStage("approval", { gates: gates("person-decision") });
const cappedAt = (roundCap: number, flow = bare): Flow => ({ ...flow, fields: { ...flow.fields, roundCap } });

const write = (action: string, command: Record<string, unknown>, by = SAM): any => writeFlows(store, { action, ...command }, by);
const revision = (flow: string): string => (readFlows(store, { action: "show", flow }) as any).revision;
function publish(flow: Flow, scope = "workspace"): string {
  const { id } = write("duplicate", { flow: "staple-default" }).flow;
  write("draft", { flow: id, stored: serializeFlow(flow), baseRevision: revision(id) });
  write("publish", { flow: id, note: "First", baseRevision: revision(id), scope, replace: true });
  return id;
}
function claim({ id }: Issue): Issue {
  const held = store.checkoutIssue(id, "bot");
  writeCheckpoint(store, id, { done: "built", next: "ship it", filesTouched: "a.ts" }, "bot");
  return held;
}
const claimed = (title = "Export the report"): Issue => claim(store.createIssue({ title, allowDuplicate: true }));
const record = async (ticket: Issue, outcome: string, by = BOT, input: Partial<OutcomeInput> = {}) => (await recordOutcome(store, ticket.id, { outcome, ...input }, by)).outcome;
/** Claimed, and taken to the person. */
async function atApproval(title?: string): Promise<Issue> {
  const ticket = claimed(title);
  await record(ticket, "done");
  await record(ticket, "pass");
  return ticket;
}
const rows = (): AttentionRow[] => workspaceAttention(store);
const row = (): AttentionRow => {
  const all = rows();
  expect(all).toHaveLength(1);
  return all[0]!;
};
const now = (ticket: Issue) => store.getIssue(ticket.id);
const last = (ticket: Issue) => stageHistory(store.db, ticket.id).at(-1)!;
const linkPullRequest = (ticket: Issue, state: "open" | "merged", checks: "passing" | "failing") => store.externalLinks().link(ticket.id, {
  ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: "7", kind: "pull_request" },
  key: "acme/api#7", url: "https://github.com/acme/api/pull/7", title: "Export", body: null, status: { id: state, name: state }, fetchedAt: new Date().toISOString(),
  pullRequest: { headBranch: "feat/export", headSha: "a".repeat(40), checks: { state: checks, failing: checks === "failing" ? ["test"] : [], completedAt: null } },
} as ExternalItem, "bot");

describe("a ticket that reached a person's stage", () => {
  it("waits in review with nobody holding it, as one row that says how it got there and what can be decided", async () => {
    publish(withStage("approval", { fields: { owner: "sam", instructions: "Is the export safe to ship?" } }, bare));
    const ticket = await atApproval();
    expect(now(ticket)).toMatchObject({ status: "in_review", checkoutAgent: null });
    const entry = last(ticket);
    expect(row()).toMatchObject({
      key: `test/stage_reached/${ticket.id}@${entry.id}`, kind: "stage_reached", label: "At your stage", ref: ticket.identifier, title: "Export the report",
      detail: "reached Approval · Checks passed in round 1, by bot", since: entry.at, dismissible: false,
      action: { verb: "decide", label: "Decide", command: `staple flow record ${ticket.identifier} pass --person --ws test` },
      stage: {
        name: "Approval", flow: "Build and review", version: 1, owner: "sam", asked: "Is the export safe to ship?", round: 1, cap: 3, atCap: false, stateVersion: ticketFlowState(store.db, ticket.id)!.flowStateVersion,
        gates: [], pullRequests: [], decisions: [{ outcome: "pass", label: "Approve", back: false }, { outcome: "send_back", label: "Send back to Build", back: true }],
      },
    });
    expect(attentionText(attentionList([{ slug: "test", store }]))).toMatch(new RegExp(`^AT YOUR STAGE \\(1\\)\n  ${ticket.identifier}  test .*Export the report\n +reached Approval · Checks passed in round 1, by bot\n +Decide: staple flow record`));
  });

  it("uses the workspace's own review status", async () => {
    store.addStatus({ id: "signoff", label: "Sign-off", category: "review" });
    store.removeStatus("in_review", { migrateTo: "signoff" });
    publish(bare);
    expect(now(await atApproval())).toMatchObject({ status: "signoff", checkoutAgent: null });
    expect(row().kind).toBe("stage_reached");
  });

  it("comes before gates, and is listed once whatever else is true of it", async () => {
    publish(bare);
    const ticket = await atApproval();
    const epic = store.createIssue({ title: "Epic", kind: "epic" });
    store.createIssue({ title: "Part", parent: epic.id });
    store.gateIssue(epic.id, { owner: "sam" }, "bot");
    const plain = store.createIssue({ title: "On no flow", kind: "epic" });
    store.updateIssue(plain.id, { status: "in_review" }, "bot");
    const listed = () => rows().map(({ kind, ref }) => [kind, ref]);
    const expected = [["stage_reached", ticket.identifier], ["gate_pending", epic.identifier], ["in_review", plain.identifier]];
    expect(listed()).toEqual(expected);
    linkPullRequest(ticket, "open", "failing");
    expect(listed()).toEqual(expected);
    expect(rows()[0]!.stage!.pullRequests).toMatchObject([{ number: 7, state: "open", checks: "failing" }]);
    linkPullRequest(ticket, "merged", "passing");
    expect(listed()).toEqual(expected);
  });

  it("comes before external issues a person placed first", async () => {
    publish(bare);
    await atApproval();
    const external = { ...row(), key: "test/external_issue/1", kind: "external_issue" as const, ageSeconds: 9_000_000 };
    expect(sortAttention([external, row()]).map(({ kind }) => kind)).toEqual(["stage_reached", "external_issue"]);
  });

  it("shows its gates, met or not, and not the decision itself", async () => {
    publish(withStage("approval", { gates: gates("person-decision", "criteria-marked", "pr-linked") }, bare));
    await atApproval();
    expect(row().stage!.gates).toEqual([
      { gate: "criteria-marked", label: "Acceptance criteria marked", state: "met", message: expect.any(String) },
      { gate: "pr-linked", label: "Pull request linked", state: "missing", message: expect.any(String) },
    ]);
  });

  it("offers each outcome the stage has, by what it does", async () => {
    publish(withStage("approval", { outcomes: [path("pass", "finished", { name: "ship" }), path("pass", "checks", { name: "recheck" }), path("merged", "finished"), path("send_back", "build")] }, bare));
    const ticket = await atApproval();
    expect(row().stage!.decisions).toEqual([
      { outcome: "ship", label: "Approve as ship", back: false }, { outcome: "recheck", label: "Approve as recheck", back: false },
      { outcome: "merged", label: "Record merged", back: false }, { outcome: "send_back", label: "Send back to Build", back: true },
    ]);
    await expect(decideAtStage(store, ticket.id, "approve", undefined, SAM)).rejects.toThrow(/more than one outcome of Approval: ship, recheck/);
  });

  it("is a new row each time it comes back, and the same one on every read between", async () => {
    publish(bare);
    const ticket = await atApproval();
    const first = row().key;
    store.addComment(ticket.id, "Looking", "sam", "user");
    store.updateIssue(ticket.id, { priority: "high" }, "sam");
    expect(row().key).toBe(first);
    await record(ticket, "send_back", SAM, { note: "Name the columns" });
    expect(rows()).toEqual([]);
    claim(ticket);
    await record(ticket, "done");
    await record(ticket, "pass");
    expect(row().key).not.toBe(first);
    expect(row().detail).toBe("reached Approval · Checks passed in round 2, by bot");
  });

  it("stays the same row when it is moved to a version with the same stage", async () => {
    const flow = publish(bare);
    const ticket = await atApproval();
    const { key } = row();
    write("draft", { flow, stored: serializeFlow({ ...bare, name: "Second" }), baseRevision: revision(flow) });
    write("publish", { flow, note: "Second", baseRevision: revision(flow), moves: [{ ref: ticket.id, stateVersion: ticketFlowState(store.db, ticket.id)!.flowStateVersion! }] });
    expect(row()).toMatchObject({ key, stage: { flow: "Second", version: 2 } });
  });

  it("waits there too when a person moved it, whoever held it", () => {
    const flow = publish(bare);
    const ticket = claimed();
    const approveFirst: Flow = { ...bare, stages: bare.stages.map((each) => (each.id === "build" ? { ...(each as Stage), id: "make", name: "Make" } : { ...(each as Stage), outcomes: each.outcomes.map((out) => (out.to === "build" ? { ...out, to: "make" } : out)) })) } as Flow;
    write("draft", { flow, stored: serializeFlow(approveFirst), baseRevision: revision(flow) });
    const { moved } = write("publish", { flow, note: "Second", baseRevision: revision(flow), moves: [{ ref: ticket.id, stage: "approval", stateVersion: 1 }] });
    expect(moved).toMatchObject([{ heldBy: null, to: { stage: "approval" } }]);
    expect(now(ticket)).toMatchObject({ status: "in_review", checkoutAgent: null });
    expect(last(ticket)).toMatchObject({ kind: "move", toStage: "approval", detail: { holder: "bot" } });
    expect(row().detail).toBe("reached Approval · moved here by sam");
  });

  it("waits there from the start in a flow that begins with a person, however it was started", async () => {
    publish(withStage("start", { outcomes: [path("pass", "approval")] }, withStage("approval", { outcomes: [path("pass", "build"), path("send_back", "finished")] }, bare)));
    const claimedFirst = store.checkoutIssue(store.createIssue({ title: "Claimed" }).id, "bot");
    const statused = store.updateIssue(store.createIssue({ title: "Started by a status", assignee: "bot" }).id, { status: "in_progress" }, "bot");
    const born = store.createIssue({ title: "Born started", status: "in_progress", assignee: "bot" });
    for (const issue of [claimedFirst, statused, born]) {
      expect(issue, issue.title).toMatchObject({ status: "in_review", checkoutAgent: null });
      expect(now(issue)).toMatchObject({ status: "in_review", checkoutAgent: null });
      expect(stageHistory(store.db, issue.id).map(({ kind, stage: at }) => [kind, at])).toEqual([["enter", "approval"]]);
    }
    expect(rows().map(({ kind, detail }) => [kind, detail])).toEqual(Array(3).fill(["stage_reached", "reached Approval"]));
    expect((await record(claimedFirst, "pass", SAM)).stage).toMatchObject({ id: "build" });
    expect(claim(claimedFirst)).toMatchObject({ status: "in_progress", checkoutAgent: "bot" });
  });

  it("is listed by its status where this device cannot read the version", async () => {
    publish(bare);
    const ticket = await atApproval();
    store.db.prepare("UPDATE flow_versions SET stored = '{'").run();
    expect(row()).toMatchObject({ kind: "in_review", ref: ticket.identifier });
  });
});

describe("a ticket at the round cap", () => {
  it("that its flow handed to the person says where it stopped, and takes the round a send back needs", async () => {
    publish(cappedAt(1, withStage("checks", { outcomes: [path("pass", "approval"), path("fail", "build"), path("escalate", "approval")] }, bare)));
    const ticket = claimed();
    await record(ticket, "done");
    await record(ticket, "fail", BOT, { note: "Two tests fail" });
    const { key } = row();
    expect(row()).toMatchObject({ detail: "reached the round cap at Checks (1 of 1)", stage: { name: "Approval", atCap: true, note: "Two tests fail" } });
    expect(row().stage!.decisions.map(({ outcome }) => outcome)).toEqual(["pass", "send_back"]);
    allowRound(store, ticket.id, SAM);
    // One more round is the same entry of the stage: nothing new to be told of.
    expect(row()).toMatchObject({ key, detail: "reached Approval · past the round cap at Checks", stage: { atCap: false, round: 1, cap: 2 } });
    await record(ticket, "send_back", SAM, { note: "Fix both" });
    expect(now(ticket).status).toBe("todo");
  });

  it("that was blocked where an agent works waits at the person's all the same, for another round alone", async () => {
    publish(cappedAt(1));
    const ticket = claimed();
    await record(ticket, "done");
    await record(ticket, "fail", BOT, { note: "Two tests fail" });
    expect(row()).toMatchObject({
      kind: "stage_reached", detail: "reached the round cap at Checks (1 of 1)", action: { command: `staple flow allow-round ${ticket.identifier} --person --ws test` },
      stage: { name: "Checks", owner: "sam", asked: null, atCap: true, decisions: [] },
    });
    allowRound(store, ticket.id, SAM);
    expect(rows()).toEqual([]);
  });
});

describe("approve and request changes", () => {
  it("record the decision of the stage, under the person's name", async () => {
    publish(bare);
    const ticket = await atApproval();
    await expect(decideAtStage(store, ticket.id, "request_changes", " ", SAM)).rejects.toThrow(/Say what has to change/);
    expect(now(ticket).status).toBe("in_review");
    const back = await decideAtStage(store, ticket.identifier, "request_changes", "Name the columns", SAM);
    expect(back).toMatchObject({ issue: { status: "todo" }, outcome: { outcome: "send_back", round: 2 } });
    expect(store.listComments(ticket.id).at(-1)).toMatchObject({ body: "Name the columns", author: "sam", authorType: "user" });
    claim(ticket);
    await record(ticket, "done");
    await record(ticket, "pass");
    expect(await decideAtStage(store, ticket.id, "approve", undefined, SAM)).toMatchObject({ issue: { status: "done" }, outcome: { outcome: "pass" } });
    expect(stageHistory(store.db, ticket.id).filter(({ detail }) => detail?.person).map(({ actor, outcome, detail }) => [actor, outcome, detail!.person])).toEqual([["sam", "send_back", "cli"], ["sam", "pass", "cli"]]);
  });

  it("are refused to an agent, and leave a gate and a stage an agent works at to themselves", async () => {
    publish(bare);
    const ticket = await atApproval();
    for (const decision of ["approve", "request_changes"] as const) await expect(decideAtStage(store, ticket.id, decision, "Fine", BOT)).rejects.toThrow(/An agent cannot make it/);
    expect(last(ticket).outcome).toBe("pass");
    expect(await decideAtStage(store, claimed("Elsewhere").id, "approve", undefined, SAM)).toBeNull();
    const epic = store.createIssue({ title: "Epic", kind: "epic" });
    store.createIssue({ title: "Part", parent: epic.id });
    store.gateIssue(epic.id, { owner: "sam" }, "bot");
    expect(await decideAtStage(store, epic.id, "approve", undefined, BOT)).toBeNull();
  });
});

describe("a proposed version", () => {
  const next: Flow = { ...bare, stages: [...withStage("build", { gates: gates("worklog-current", "branch-set"), outcomes: [path("pass", "reproduce", { name: "done" })] }, bare).stages, { ...stage("agent", "reproduce", {}, [path("pass", "checks")]), gates: gates("worklog-current", "check-evidence") }] };
  const propose = (flow: string, note = "Reproduce before fixing\n\nTwo fixes had no failing test.") => write("propose", { flow, stored: serializeFlow(next), note }, { actor: "claude" }).proposal.id as string;

  it("is one row that says who proposes what, and leaves with the person's answer, which keeps who and why", () => {
    const flow = publish(bare);
    const id = propose(flow);
    expect(row()).toMatchObject({
      key: `test/flow_proposal/${id}`, kind: "flow_proposal", label: "Flow versions proposed", ref: null, title: "claude proposes v2", detail: "Reproduce before fixing · 1 stage added, 1 changed", dismissible: false,
      action: { verb: "review", label: "Review", command: `staple flow diff ${flow} current ${id} --ws test` },
      proposal: { flowId: flow, flow: "Build and review", proposalId: id, by: "claude", note: "Reproduce before fixing\n\nTwo fixes had no failing test.", stale: false, changes: ["Stage added: Reproduce · Agent work · 2 gates", "Build: gates added: Branch recorded; done goes to Reproduce, not Security or Checks"] },
    });
    // Not the list's own dismissal, which would say neither.
    expect(() => dismissAttention(store, row().key, "bot")).toThrow(/a person answers rather than dismisses/);
    expect(() => write("dismiss", { flow, proposal: id }, BOT)).toThrow(/^Only a person can dismiss a proposal/);
    write("dismiss", { flow, proposal: id, note: "Not now" });
    expect(flowProposals(store.db, flow)[0]!.decision).toMatchObject({ state: "dismissed", by: "sam", note: "Not now" });
    expect(rows()).toEqual([]);
  });

  it("says when a version was published since, and goes with a flow that is removed", () => {
    const flow = publish(bare);
    propose(flow);
    write("draft", { flow, stored: serializeFlow({ ...bare, name: "Second" }), baseRevision: revision(flow) });
    write("publish", { flow, note: "Second", baseRevision: revision(flow) });
    expect(row()).toMatchObject({ title: "claude proposes v3", proposal: { stale: true } });
    write("remove", { flow });
    expect(rows()).toEqual([]);
  });

  it("comes after gates and before what is blocked on a person", async () => {
    const flow = publish(bare);
    propose(flow);
    const epic = store.createIssue({ title: "Epic", kind: "epic" });
    store.createIssue({ title: "Part", parent: epic.id });
    store.gateIssue(epic.id, { owner: "sam" }, "bot");
    store.updateIssue(store.createIssue({ title: "Needs a key", kind: "epic" }).id, { status: "blocked", unblockOwner: "sam", unblockAction: "add it" }, "bot");
    await atApproval();
    expect(rows().map(({ kind }) => kind)).toEqual(["stage_reached", "gate_pending", "flow_proposal", "person_blocked"]);
  });
});

describe("what a version changes, in words", () => {
  it("names stages, gates, settings and paths, and says when there is nothing but the layout", () => {
    const renamed = withStage("build", { name: "Make", fields: { instructions: "Work on main." } }, bare);
    expect(flowChanges(bare, { ...renamed, name: "Ship it", fields: { ...bare.fields, roundCap: 5, merge: "agent-when-gates-pass" }, stages: renamed.stages.filter(({ id }) => id !== "security") })).toEqual({
      summary: "1 stage removed, 1 changed",
      changes: ["Stage removed: Security", "Make: renamed from Build; what the agent is told changed", "Name: Build and review to Ship it", "Round cap: 3 to 5", "Merging: A person merges to The agent may merge once every gate passes"],
    });
    expect(flowChanges(bare, withStage("build", { position: { x: 9, y: 9 } }, bare))).toEqual({ summary: "the diagram's layout changed", changes: ["The stages were moved on the diagram."] });
    expect(flowChanges(bare, withStage("checks", { outcomes: [path("pass", "approval", { label: "green" }), path("changes", "build")] }, bare)).changes).toEqual(["Checks: the settings of pass changed; fail is gone; changes goes to Build"]);
    expect(flowChanges(null, bare).summary).toBe("6 stages added");
    expect(flowChanges(bare, null).summary).toBe("changes this Staple cannot read");
  });
});

describe("a workspace with no flow of its own", () => {
  /** A row of each kind a ticket at a stage is taken off. */
  function seed(): void {
    const epic = store.createIssue({ title: "Epic", kind: "epic" });
    store.createIssue({ title: "Part", parent: epic.id });
    store.gateIssue(epic.id, { owner: "sam" }, "bot");
    const reviewed = store.createIssue({ title: "Reviewed" });
    store.checkoutIssue(reviewed.id, "bot");
    store.updateIssue(reviewed.id, { status: "in_review" }, "bot");
    linkPullRequest(reviewed, "open", "failing");
    store.updateIssue(store.createIssue({ title: "Blocked" }).id, { status: "blocked", unblockOwner: "sam", unblockAction: "answer" }, "bot");
  }

  it("lists what it always did, with no new key on any row", () => {
    seed();
    const listed = rows();
    expect(listed.map(({ kind }) => kind)).toEqual(["gate_pending", "person_blocked", "in_review", "pr_checks_failing"]);
    for (const each of listed) {
      expect(each).not.toHaveProperty("stage");
      expect(each).not.toHaveProperty("proposal");
    }
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM flow_stage_entries").get()).toEqual({ n: 0 });
  });

  it("is not changed by a flow that applies to other tickets", () => {
    seed();
    const { now: _, ...before } = attentionList([{ slug: "test", store }], { now: "2030-01-01T00:00:00.000Z" });
    publish(bare, "kind:spike");
    const { now: __, ...after } = attentionList([{ slug: "test", store }], { now: "2030-01-01T00:00:00.000Z" });
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
  });
});
