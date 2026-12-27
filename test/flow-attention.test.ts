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
import { recordReview } from "../src/core/flow-evidence-store.js";
import { allowRound, decideAtStage, recordOutcome, type OutcomeInput } from "../src/core/flow-outcomes.js";
import { flowProposals, stageHistory, ticketFlowState } from "../src/core/flow-records.js";
import { addFlowRecord } from "../src/core/flow-store.js";
import type { Flow, Stage } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import type { ExternalItem } from "../src/core/integrations/contracts.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import type { Issue } from "../src/core/types.js";
import { buildAndReview, label, path, stage, withStage } from "./flow-fixtures.js";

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
        gates: [], pullRequests: [], decisions: [{ outcome: "pass", label: "Approve", back: false, approves: true }, { outcome: "send_back", label: "Send back to Build", back: true }],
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

  it("says whose it is where the flow names them, and how urgent the ticket is", async () => {
    publish(withStage("approval", { fields: { owner: "pat" } }, bare));
    publish(withStage("approval", { fields: { owner: "a person" } }, bare), "kind:bug");
    for (const kind of ["task", "bug"]) {
      const ticket = claim(store.createIssue({ title: kind, kind, priority: "high" }));
      await record(ticket, "done");
      await record(ticket, "pass");
    }
    expect(rows().map(({ title, triage }) => [title, triage])).toEqual([["task", { priority: "high", owner: "pat" }], ["bug", { priority: "high" }]]);
  });

  it("leaves a pickup hold on it a decision of its own", async () => {
    publish(bare);
    const ticket = await atApproval();
    store.updateIssue(ticket.id, { pickupHold: { owner: "sam", action: "Wait for the other branch" } }, "sam");
    expect(rows().map(({ kind, triage }) => [kind, triage?.hold ?? false])).toEqual([["stage_reached", false], ["person_blocked", true]]);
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
    await expect(decideAtStage(store, ticket.id, "approve", undefined, SAM)).rejects.toThrow(/^Approval has more than one outcome that approves a ticket\. Record the one you mean:\n  staple flow record APP-1 ship --person  \(to Finished\)\n/);
    await expect(decideAtStage(store, ticket.id, "approve", undefined, BOT)).rejects.toThrow(/An agent cannot make it/);
    // Nothing is the one to press, or to copy.
    expect(row().action.command).toBe(`staple flow show ${ticket.identifier} --ws test`);
  });

  it("has one to approve with only where one outcome passes it, wherever it is listed", async () => {
    publish(withStage("approval", { outcomes: [path("merged", "finished"), path("pass", "build", { name: "rework" }), path("send_back", "build")] }, bare));
    const ticket = await atApproval();
    expect(row().stage!.decisions).toEqual([
      { outcome: "merged", label: "Record merged", back: false }, { outcome: "rework", label: "Approve", back: false, approves: true }, { outcome: "send_back", label: "Send back to Build", back: true },
    ]);
    expect(row().action.command).toBe(`staple flow record ${ticket.identifier} rework --person --ws test`);
    expect((await decideAtStage(store, ticket.id, "approve", undefined, SAM))!.outcome.stage).toMatchObject({ id: "build" });
    publish(withStage("approval", { outcomes: [path("merged", "finished"), path("send_back", "build")] }, bare));
    const merges = await atApproval("Merged by hand");
    expect(rows().find(({ ref }) => ref === merges.identifier)!.stage!.decisions.map(({ approves }) => approves)).toEqual([undefined, undefined]);
    await expect(decideAtStage(store, merges.id, "approve", undefined, SAM)).rejects.toThrow(/^Approval has no outcome that approves a ticket/);
  });

  it("counts the findings nobody answered, by the numbers its reviews gave them", async () => {
    publish(bare);
    const ticket = claimed();
    const { id } = recordReview(store, ticket.id, { verdict: "changes", reviewer: "reviewer", findings: 2 }, "codex");
    const answer = (number: number) => addFlowRecord(store, { issueId: ticket.id, type: "finding", session: null, provider: null, model: null, flowId: null, versionId: null, stage: null, round: null, data: { reviewId: id, number, disposition: "note-only", ticket: null, note: null } } as never, "bot");
    await record(ticket, "done");
    await record(ticket, "pass");
    expect(row().stage!.openFindings).toBe(2);
    for (const number of [0, 3, 7]) answer(number);
    expect(row().stage!.openFindings).toBe(2);
    answer(2);
    expect(row().stage!.openFindings).toBe(1);
  });

  it("keeps two that came a moment apart in one order, however their ages round", async () => {
    publish(bare);
    for (const title of ["One", "Two"]) await atApproval(title);
    const [one, two] = rows().map(({ key, ref }) => ({ entry: key.split("@")[1]!, ref })).sort((a, b) => (a.entry < b.entry ? 1 : -1)) as [{ entry: string; ref: string }, { entry: string; ref: string }];
    const at = (entry: string, when: string) => store.db.prepare("UPDATE flow_stage_entries SET at = ? WHERE id = ?").run(when, entry);
    at(one.entry, "2030-01-01T00:00:00.900Z");
    at(two.entry, "2030-01-01T00:00:01.300Z");
    for (const now of ["2030-01-01T00:01:00.950Z", "2030-01-01T00:01:01.350Z", "2030-01-01T00:01:01.950Z"]) {
      expect(workspaceAttention(store, "test", { now }).filter(({ kind }) => kind === "stage_reached").map(({ ref }) => ref), now).toEqual([one.ref, two.ref]);
    }
  });

  it("is ready to claim again when a person moves it to an agent's stage", async () => {
    const flow = publish(bare);
    const ticket = await atApproval();
    const renamed = { ...bare, stages: bare.stages.map((each) => ({ ...(each as Stage), ...(each.id === "approval" ? { id: "signoff" } : {}), outcomes: each.outcomes.map((out) => (out.to === "approval" ? { ...out, to: "signoff" } : out)) })) } as Flow;
    write("draft", { flow, stored: serializeFlow(renamed), baseRevision: revision(flow) });
    const { moved } = write("publish", { flow, note: "Second", baseRevision: revision(flow), moves: [{ ref: ticket.id, stage: "build", stateVersion: ticketFlowState(store.db, ticket.id)!.flowStateVersion! }] });
    expect([moved[0].heldBy, now(ticket).status, rows()]).toEqual([null, "todo", []]);
    expect(claim(ticket)).toMatchObject({ checkoutAgent: "bot" });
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
    // What its history says is where it is, and the claim is not one it still has.
    expect(last(statused).detail).toMatchObject({ from: expect.any(String), to: "in_review" });
    expect(last(born).detail).toMatchObject({ to: "in_review" });
    expect(claimedFirst).toHaveProperty("waitsOnPerson", expect.stringMatching(/waits at Approval on a decision by sam\. An agent cannot make it\. Its flow begins there, so you do not hold it/));
    expect(rows().map(({ kind, detail }) => [kind, detail])).toEqual(Array(3).fill(["stage_reached", "reached Approval"]));
    expect((await record(claimedFirst, "pass", SAM)).stage).toMatchObject({ id: "build" });
    expect(claim(claimedFirst)).toMatchObject({ status: "in_progress", checkoutAgent: "bot" });
  });

  it("says when and how work that was on no flow, or on another, came to the stage, and keeps that entry from then on", async () => {
    const flow = publish(bare, "kind:spike");
    const loose = claimed("Begun before any flow");
    const news: string[] = [];
    const told = new Set<string>();
    /** What the Inbox notification would tell of: a key it has not. */
    const read = () => { for (const each of rows()) if (each.kind === "stage_reached" && !told.has(each.key)) news.push(each.ref!), told.add(each.key); };
    const version = (name: string) => {
      write("draft", { flow, stored: serializeFlow({ ...bare, name }), baseRevision: revision(flow) });
      write("publish", { flow, note: name, baseRevision: revision(flow) });
    };
    const move = ({ id }: Issue, more: object = {}) => write("move", { flow, version: "current", moves: [{ ref: id, stateVersion: ticketFlowState(store.db, id)!.flowStateVersion ?? 0, ...more }] });

    write("scope", { flow, scope: "workspace" });
    move(loose, { stage: "approval" });
    read();
    const entry = last(loose);
    expect(entry).toMatchObject({ kind: "move", stage: "approval", toStage: "approval", detail: { from: null } });
    expect(row()).toMatchObject({ key: `test/stage_reached/${loose.id}@${entry.id}`, since: entry.at, detail: "reached Approval · moved here by sam" });

    // The other flow has a stage of the same id, which is not this one.
    const other = publish({ ...bare, name: "Other" });
    const there = await atApproval("There first");
    read();
    write("scope", { flow: other, scope: "none" });
    write("scope", { flow, scope: "workspace" });
    move(there);
    read();
    expect(rows().find(({ ref }) => ref === there.identifier)).toMatchObject({ key: `test/stage_reached/${there.id}@${last(there).id}`, since: last(there).at });

    version("Second");
    for (const issue of [loose, there]) move(issue);
    read();
    expect(rows().find(({ ref }) => ref === loose.identifier)).toMatchObject({ key: `test/stage_reached/${loose.id}@${entry.id}`, since: entry.at, stage: { flow: "Second" } });
    expect(news).toEqual([loose.identifier, there.identifier, there.identifier]);
  });

  it("does not take where a ticket began for how it came here while the line that says has not synced", async () => {
    publish(bare);
    const ticket = await atApproval();
    store.db.prepare("DELETE FROM flow_stage_entries WHERE to_stage = 'approval'").run();
    expect(row()).toMatchObject({ key: `test/stage_reached/${ticket.id}@${ticketFlowState(store.db, ticket.id)!.flowStateVersion}`, detail: "reached Approval" });
  });

  it("is gone with a ticket that is voided, and so is a proposal for a flow set on one", async () => {
    store.setSetting("labs.retraction", true, "sam", { via: "cli" });
    publish(bare);
    const ticket = await atApproval();
    const holder = store.createIssue({ title: "Holder", kind: "epic" });
    const own = publish({ ...bare, name: "Its own" }, holder.id);
    write("propose", { flow: own, stored: serializeFlow({ ...bare, name: "Next" }), note: "Why" }, { actor: "claude" });
    expect(rows().map(({ kind }) => kind)).toEqual(["stage_reached", "flow_proposal"]);
    store.voids().void(holder.id, { reason: "by mistake" }, "sam", { person: { via: "cli" } });
    expect(rows().map(({ kind }) => kind)).toEqual(["stage_reached"]);
    // Work that has begun is only ever voided by a device that did not know of it.
    const arrives = (status: string) => store.db.prepare("UPDATE issues SET voided_at = ?, voided_by = 'sam', void_reason = 'by mistake', status = ? WHERE id = ?").run(new Date().toISOString(), status, ticket.id);
    arrives("cancelled");
    expect(rows()).toEqual([]);
    // Its status here won: the two disagree, so it is in sight, and nothing is written to it before a person settles that.
    arrives("in_review");
    expect(row().kind).toBe("stage_reached");
    await expect(decideAtStage(store, ticket.id, "approve", undefined, SAM)).rejects.toThrow(/was voided by sam/);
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
    const { key, triage } = row();
    expect(row()).toMatchObject({ detail: "reached the round cap at Checks (1 of 1)", stage: { name: "Approval", atCap: true, note: "Two tests fail" } });
    expect(row().stage!.decisions.map(({ outcome }) => outcome)).toEqual(["pass", "send_back"]);
    allowRound(store, ticket.id, SAM);
    // One more round is the same entry of the stage: nothing new to be told of.
    expect(row()).toMatchObject({ key, triage, detail: "reached Approval · past the round cap at Checks", stage: { atCap: false, round: 1, cap: 2 } });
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

  /** A parent sent back at its gate, then worked on a flow to the person's stage. */
  async function leftOver(): Promise<{ parent: Issue; child: Issue }> {
    const parent = store.createIssue({ title: "Parent" });
    const child = store.createIssue({ title: "Child", parent: parent.id });
    store.gateIssue(parent.id, { owner: "pat" }, "bot");
    store.requestChanges(parent.id, { comment: "Again" }, "pat");
    claim(parent);
    return { parent, child };
  }
  const queued = (issue: Issue) => store.queuedByFor([issue.id]).get(issue.id)?.identifier ?? null;

  it("are the stage's whatever gate the ticket was behind before, which neither of them settles", async () => {
    publish(bare);
    const { parent, child } = await leftOver();
    // Where an agent works too: the gate no longer parks it.
    for (const by of ["bot", "sam"]) {
      expect(() => store.approveGate(parent.id, {}, by)).toThrow(/is on a flow, which says who approves it/);
      expect(() => store.requestChanges(parent.id, { comment: "No" }, by)).toThrow(/is on a flow, which says who approves it/);
    }
    await record(parent, "done");
    await record(parent, "pass");
    expect(rows().map(({ kind, ref }) => [kind, ref])).toEqual([["stage_reached", parent.identifier]]);
    for (const decision of ["approve", "request_changes"] as const) await expect(decideAtStage(store, parent.id, decision, "Fine", BOT)).rejects.toThrow(/An agent cannot make it/);
    expect(await decideAtStage(store, parent.id, "request_changes", "Name the columns", SAM)).toMatchObject({ outcome: { outcome: "send_back" } });
    claim(parent);
    await record(parent, "done");
    await record(parent, "pass");
    expect(store.gate(parent.id)).toMatchObject({ state: "changes_requested", resolvedBy: "pat" });

    // It still holds what is under it: a person lets that through, or the ticket's end does.
    expect(queued(child)).toBe(parent.identifier);
    expect(() => store.approveGate(parent.id, { children: [child.id] }, "bot")).toThrow(/^Only a person lets tickets through the gate/);
    store.approveGate(parent.id, { children: [child.id], person: { via: "cli" } }, "sam");
    expect([queued(child), now(parent).status]).toEqual([null, "in_review"]);
    const later = store.createIssue({ title: "Later", parent: parent.id });
    expect(queued(later)).toBe(parent.identifier);
    expect(await decideAtStage(store, parent.id, "approve", undefined, SAM)).toMatchObject({ issue: { status: "done" } });
    expect(queued(later)).toBeNull();
    expect(store.gate(parent.id)).toMatchObject({ state: "changes_requested", resolvedBy: "pat" });
  });

  it("answer a gate that still parks a ticket a person put on a flow", async () => {
    const flow = publish(bare, "kind:spike");
    const parent = claimed("Parked");
    store.createIssue({ title: "Child", parent: parent.id });
    store.gateIssue(parent.id, { owner: "sam" }, "bot");
    write("scope", { flow, scope: "workspace" });
    write("move", { flow, version: "current", moves: [{ ref: parent.id, stage: "build", stateVersion: 0 }] });
    expect(await decideAtStage(store, parent.id, "approve", undefined, SAM)).toBeNull();
    expect(store.approveGate(parent.id, {}, "sam").status).toBe("todo");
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
      proposal: { flowId: flow, flow: "Build and review", proposalId: id, by: "claude", note: "Reproduce before fixing\n\nTwo fixes had no failing test.", stale: false, changes: ["Stage added: Reproduce · Agent work · 2 gates", "Build: gates added: Branch recorded; done goes to Reproduce, not Checks or Security"] },
    });
    // Not the list's own dismissal, which would say neither.
    expect(() => dismissAttention(store, row().key, "bot")).toThrow(/a person answers rather than dismisses/);
    expect(() => write("dismiss", { flow, proposal: id }, BOT)).toThrow(/^Only a person can dismiss a proposal/);
    write("dismiss", { flow, proposal: id, note: "Not now" });
    expect(flowProposals(store.db, flow)[0]!.decision).toMatchObject({ state: "dismissed", by: "sam", note: "Not now" });
    expect(rows()).toEqual([]);
  });

  it("says it cannot tell the changes while the version it was made from has not synced", () => {
    const flow = publish(bare);
    propose(flow);
    for (const stored of [["DELETE FROM flow_versions"], ["UPDATE flow_versions SET stored = '{'"]]) {
      store.db.exec("SAVEPOINT unsynced");
      store.db.exec(stored[0]!);
      expect(row()).toMatchObject({ detail: "Reproduce before fixing · changes this computer cannot read yet", proposal: { changes: [expect.stringMatching(/has not synced to this computer/)] } });
      store.db.exec("ROLLBACK TO unsynced; RELEASE unsynced");
    }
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
    // To the same places in another order: when each is taken is what differs.
    const [first, second] = [path("pass", "approval", { when: [label("ui")] }), path("pass", "build")];
    expect(flowChanges(withStage("checks", { outcomes: [first, second] }, bare), withStage("checks", { outcomes: [second, first] }, bare)).changes).toEqual(["Checks: the settings of pass changed"]);
    expect(flowChanges(withStage("checks", { outcomes: [second] }, bare), withStage("checks", { outcomes: [first, second] }, bare)).changes).toEqual(["Checks: pass goes to Approval or Build, not Build"]);
    const twin = withStage("security", { name: "Checks" }, bare);
    expect(flowChanges(withStage("build", { outcomes: [path("pass", "checks")] }, twin), withStage("build", { outcomes: [path("pass", "security")] }, twin)).changes).toEqual(["Build: the settings of pass changed"]);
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
