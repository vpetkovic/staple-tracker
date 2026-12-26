/**
 * Recording what came of a stage (`core/flow-outcomes.ts`): who may, which gates hold it, the path it
 * takes, the rounds it counts and what is kept of it.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { openDb } from "../src/core/db.js";
import { readFlows, writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { recordEvidence, recordReview } from "../src/core/flow-evidence-store.js";
import { stageHistory, ticketFlowState } from "../src/core/flow-records.js";
import { throughFlow, type StatusWrite } from "../src/core/flow-guard.js";
import { addStageEntry, setTicketFlow } from "../src/core/flow-store.js";
import { allowRound, recordOutcome, settleOutcome, type OutcomeInput, type OutcomeRecorder } from "../src/core/flow-outcomes.js";
import type { Flow, Stage } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import type { ExternalItem } from "../src/core/integrations/contracts.js";
import type { DiscoveryReport } from "../src/core/integrations/pr-discovery.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { sessionStamp, type StampSource } from "../src/core/session-identity.js";
import { evaluateStageGates, judgeAgain, type StageEvaluation } from "../src/core/stage-gates.js";
import { WorkspaceStore } from "../src/core/store.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { capBlock, flowRow } from "../src/core/ticket-flow.js";
import type { Issue } from "../src/core/types.js";
import { buildAndReview, gated, label, path, reviewer, stage, withStage } from "./flow-fixtures.js";

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
/** `process` is always given: the tests may themselves run under an agent. */
const claude = (id: string): StampSource => ({ env: { CLAUDE_CODE_SESSION_ID: id }, process: `${id}-program` });
const BOT: OutcomeRecorder = { actor: "bot", stamp: () => sessionStamp(claude("builder")) };

let store: WorkspaceStore;
let ticket: Issue;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "APP");
});

const write = (action: string, command: Record<string, unknown>): any => writeFlows(store, { action, ...command }, SAM);
function publish(flow: Flow): string {
  const made = write("duplicate", { flow: "staple-default" }).flow;
  const { revision } = write("draft", { flow: made.id, stored: serializeFlow(flow), baseRevision: made.revision }).flow;
  write("publish", { flow: made.id, note: "First", baseRevision: revision, scope: "workspace", replace: true });
  return made.id;
}
function claim(actor = "bot"): void {
  store.checkoutIssue(ticket.id, actor, undefined, { stamp: () => sessionStamp(claude("builder")) });
  writeCheckpoint(store, ticket.id, { done: "built", next: "ship it", filesTouched: "a.ts" }, actor);
}
function claimed(input: Partial<Parameters<WorkspaceStore["createIssue"]>[0]> = {}): Issue {
  ticket = store.createIssue({ title: "Export the report", allowDuplicate: true, ...input });
  claim();
  return ticket;
}
const record = async (outcome: string, by: OutcomeRecorder = BOT, input: Partial<OutcomeInput> = {}) => (await recordOutcome(store, ticket.id, { outcome, ...input }, by)).outcome;
/** The refusal, which no test takes for granted. */
async function refused(outcome: string, by?: OutcomeRecorder, input?: Partial<OutcomeInput>): Promise<{ code: string; message: string; detail: any }> {
  const error = await record(outcome, by, input).then(() => null, (thrown) => thrown);
  expect(error, `${outcome} was not refused`).not.toBeNull();
  return error;
}
const lines = () => stageHistory(store.db, ticket.id);
const place = () => ticketFlowState(store.db, ticket.id)!;
const now = () => store.getIssue(ticket.id);
/** All of the ticket a refusal must leave alone. */
const whole = () => JSON.stringify([store.db.prepare("SELECT * FROM issues WHERE id = ?").get(ticket.id), store.listComments(ticket.id)]);
/** Never two in one instant: which came last would be read off their ids. */
const review = (verdict: "pass" | "changes", session: string, input: Partial<Parameters<typeof recordReview>[2]> = {}) => {
  for (const at = Date.now(); Date.now() === at;) { /* a millisecond */ }
  return recordReview(store, ticket.id, { verdict, reviewer: "reviewer", findings: 0, ...input }, "critic", claude(session));
};

it("walks a ticket from its claim to its end, naming each path, and keeps the status of the place", async () => {
  publish(buildAndReview);
  claimed();
  expect(await record("done", BOT, { note: "Built it" })).toMatchObject({
    ref: ticket.identifier, outcome: "done", from: { id: "build", name: "Build" }, stage: { id: "checks", name: "Checks" }, round: 1, cap: 3, stateVersion: 2,
    path: { outcome: "done", to: { id: "checks" }, conditional: false }, status: "in_progress", heldBy: "bot", gates: [{ gate: "worklog-current", state: "met" }],
  });
  expect(now()).toMatchObject({ status: "in_progress", checkoutAgent: "bot" });
  expect(store.listComments(ticket.id).map(({ body, author }) => [author, body])).toEqual([["bot", "Built it"]]);

  expect(await record("pass")).toMatchObject({ stage: { id: "approval" }, status: "in_review", heldBy: null });
  expect(now()).toMatchObject({ status: "in_review", checkoutAgent: null });
  expect(await record("pass", SAM)).toMatchObject({ stage: { id: "finished" }, status: "done" });
  expect(now()).toMatchObject({ status: "done", completedAt: expect.any(String) });
  expect(lines().map(({ kind, outcome, stage: from, toStage, actor, round, stateVersion }) => [kind, outcome, from, toStage, actor, round, stateVersion])).toEqual([
    ["enter", null, "build", null, "bot", 1, 1], ["outcome", "done", "build", "checks", "bot", 1, 2], ["outcome", "pass", "checks", "approval", "bot", 1, 3], ["outcome", "pass", "approval", "finished", "sam", 1, 4],
  ]);
  expect(store.attemptSummary(ticket.id).current).toBeNull();
  // The status an outcome leads to is no decision past the flow, and the ticket is finished with it.
  expect(await refused("pass", SAM)).toMatchObject({ code: "conflict", message: expect.stringMatching(/is done\. Reopen it/) });
});

it("finishes a ticket as cancelled where its flow ends so, and in no new round", async () => {
  const end = stage("end", "dropped", { resolution: "cancelled" }, []);
  const flow = withStage("build", { outcomes: [path("pass", "security"), path("fail", "dropped")] }, withStage("security", { outcomes: [path("pass", "checks")] }));
  publish({ ...flow, stages: [...flow.stages, end], fields: { ...flow.fields, roundCap: 1 } });
  claimed();
  expect(await record("fail")).toMatchObject({ stage: { id: "dropped" }, status: "cancelled", round: 1 });
});

describe("what an outcome is called", () => {
  it("is its name, else its kind, and one word never means two", async () => {
    publish(withStage("build", { outcomes: [path("pass", "checks", { name: "done" }), path("pass", "security", { name: "skip" }), path("needs_info", "approval")] }));
    claimed();
    expect((await refused("pass")).message).toBe('"pass" is more than one outcome of Build: done, skip. Say which.');
    expect(await refused("ship")).toMatchObject({ code: "validation", message: expect.stringContaining(`Build has no outcome "ship". Record one it has: staple flow record ${ticket.identifier} <done|skip|needs_info>`) });
    expect(lines()).toHaveLength(1);
    expect(await record("needs-info")).toMatchObject({ outcome: "needs_info", stage: { id: "approval" } });
  });

  it("is refused at another place than its caller read", async () => {
    publish(buildAndReview);
    claimed();
    await record("done");
    expect(await refused("pass", BOT, { stateVersion: 1 })).toMatchObject({ code: "conflict", message: expect.stringContaining("is not where you read it: it is at Checks") });
    ticket = store.createIssue({ title: "Never claimed" });
    expect((await refused("done")).message).toMatch(/is on no flow/);
  });
});

describe("who records it", () => {
  it("is the holder where an agent works, a person or not", async () => {
    publish(buildAndReview);
    claimed();
    for (const by of [{ actor: "other" }, SAM]) expect((await refused("done", by)).message).toBe(`bot holds ${ticket.identifier}, and only its holder records what came of Build.`);
    store.releaseIssue(ticket.id, "bot");
    expect((await refused("done")).message).toBe(`Nobody holds ${ticket.identifier}. Claim it first: staple checkout ${ticket.identifier}`);
    expect(lines().map(({ kind }) => kind)).toEqual(["enter", "release"]);
  });

  it("is a person at a stage that waits on one, with a note to send it back", async () => {
    publish(buildAndReview);
    claimed();
    await record("done");
    await record("pass");
    expect((await refused("pass")).message).toBe(`${ticket.identifier} waits at Approval on a decision by sam. An agent cannot make it. A person records it: staple flow record ${ticket.identifier} pass --person`);
    expect(await refused("send_back", SAM, { note: "  " })).toMatchObject({ message: expect.stringMatching(/^Say what has to change/), detail: { field: "note" } });
    expect(await record("send_back", SAM, { note: "Name the columns" })).toMatchObject({ stage: { id: "build" }, round: 2, status: "todo", heldBy: null });
    expect(lines().at(-1)).toMatchObject({ outcome: "send_back", note: "Name the columns", detail: { person: "cli" } });
    expect(store.listComments(ticket.id).at(-1)).toMatchObject({ body: "Name the columns", author: "sam", authorType: "user" });
    claim("second");
    expect(place()).toMatchObject({ flowStage: "build", flowRound: 2 });
  });
});

describe("the gates", () => {
  const strict = withStage("build", { gates: [{ kind: "worklog-current", fields: {} }, { kind: "branch-set", fields: {} }, { kind: "plan-present", fields: {} }] });

  it("hold it, say what each wants, and leave a line and nothing else", async () => {
    publish(strict);
    claimed();
    const before = whole();
    const error = await refused("done", BOT, { note: "Try" });
    expect(error.code).toBe("validation");
    expect(error.message).toBe([
      `Staple refused done: 2 gates are not met. ${ticket.identifier} stays at Build.`,
      `  branch-set (missing): ${ticket.identifier} names no branch. Record it: staple branch ${ticket.identifier} <name>`,
      `  plan-present (missing): ${ticket.identifier} has no plan document. Write one: staple doc ${ticket.identifier} plan --put <file>`,
    ].join("\n"));
    expect(error.detail).toMatchObject({ refused: true, stage: "build", outcome: "done", gates: [{ gate: "branch-set", state: "missing" }, { gate: "plan-present", state: "missing" }] });
    expect(whole()).toBe(before);
    expect(lines().at(-1)).toMatchObject({ kind: "refused", outcome: "done", stage: "build", toStage: "checks", round: 1, stateVersion: 1, note: "Try", session: expect.any(String), detail: { process: "builder-program" } });

    // Tried again as it stands: the same refusal. With one gate met, another.
    await refused("done", BOT, { note: "Again" });
    expect(lines()).toHaveLength(2);
    setTicketBranch(store, ticket.id, { branch: "feat/export" }, "bot");
    expect((await refused("done")).detail.gates).toHaveLength(1);
    expect(lines()).toHaveLength(3);
    store.putDocument(ticket.id, "plan", "Do it.", { author: "bot" });
    expect(await record("done")).toMatchObject({ stage: { id: "checks" } });
  });

  it("of the workspace hold it too, on a version published without them", async () => {
    publish(buildAndReview);
    claimed();
    store.setSetting("flows.floor", { agent: ["branch-set"] }, "sam", { via: "cli" });
    expect((await refused("done")).detail.gates).toMatchObject([{ gate: "branch-set", floor: true }]);
  });

  it("that cannot be told refuse as one that is missing does", async () => {
    publish(gated());
    claimed();
    const { gates } = (await refused("done")).detail as { gates: Array<{ gate: string; state: string }> };
    expect(gates.map(({ gate }) => gate)).toContain("pr-linked");
    store.db.prepare("UPDATE flow_versions SET stored = replace(stored, '\"branch-set\"', '\"moon-phase\"')").run();
    expect((await refused("done")).detail.gates).toContainEqual(expect.objectContaining({ gate: "moon-phase", state: "unverifiable", message: expect.stringMatching(/Update Staple/) }));
  });

  it("do not keep failed work from going back, but its worklog does", async () => {
    publish(withStage("checks", { gates: [{ kind: "worklog-current", fields: {} }, { kind: "check-evidence", fields: {} }] }));
    claimed();
    await record("done");
    recordEvidence(store, ticket.id, { command: "npm test", exitCode: 1, summary: "2 failed" }, "bot", claude("builder"));
    expect((await refused("pass")).detail.gates).toMatchObject([{ gate: "check-evidence" }]);
    expect(await record("fail")).toMatchObject({ stage: { id: "build" }, round: 2, gates: [{ state: "met" }, { gate: "check-evidence", state: "missing" }] });

    ticket = store.createIssue({ title: "No worklog" });
    store.checkoutIssue(ticket.id, "bot");
    store.setSetting("flows.floor", {}, "sam", { via: "cli" });
    expect((await refused("done")).detail.gates).toMatchObject([{ gate: "worklog-current", state: "missing" }]);
  });

  it("hold any outcome that finishes the ticket as done, whatever its kind", async () => {
    publish(withStage("build", { gates: strict.stages[1]!.gates as Stage["gates"], outcomes: [path("pass", "security"), path("pass", "checks", { name: "quick" }), path("needs_info", "finished")] }));
    claimed();
    expect((await refused("needs_info")).detail.gates).toMatchObject([{ gate: "branch-set" }, { gate: "plan-present" }]);
  });

  it("are kept as they were judged, so the verdicts read the same from the line", async () => {
    publish(gated());
    claimed({ labels: ["security"] });
    await refused("done");
    const kept = lines().at(-1)! as unknown as StageEvaluation;
    const about = { ref: ticket.identifier, stageName: "Build", round: 1 };
    expect(judgeAgain({ ...about, gates: kept.gates })).toEqual(kept.gates.map(({ gate, state, message }) => ({ gate, state, message })));
    expect(kept.gates.map(({ gate }) => gate)).toEqual(evaluateStageGates(store, ticket.id)!.gates.map(({ gate }) => gate));
  });
});

describe("a review", () => {
  const asked = [reviewer("reviewer"), reviewer("privacy", { when: [label("personal-data")] }), reviewer("style", { independence: "none" })];
  const toReview = async (labels = ["security"], reviewers = [asked[0]!]) => {
    publish(withStage("security", { fields: { instructions: "", reviewers }, gates: [{ kind: "worklog-current", fields: {} }, { kind: "independent-review", fields: {} }] }));
    claimed({ labels });
    await record("done");
  };

  it("passes only once every reviewer asked for has said pass", async () => {
    await toReview(["security", "personal-data"], asked);
    review("pass", "critic");
    expect((await refused("pass")).detail.gates.find(({ gate }: { gate: string }) => gate === "reviewers-pass").message).toMatch(/^Privacy has given no verdict .* Style has given no verdict/);
    review("changes", "other", { reviewer: "privacy", findings: 1 });
    review("pass", "builder", { reviewer: "Style" });
    const { detail } = await refused("pass");
    expect(detail.gates).toMatchObject([{ gate: "reviewers-pass", outcome: true, state: "missing", message: expect.stringMatching(/^Privacy asks for changes\. Record the outcome that sends/) }]);
    review("pass", "other", { reviewer: "privacy" });
    expect(await record("pass")).toMatchObject({ stage: { id: "approval" } });
    const kept = lines().at(-1)!;
    expect(kept.reviewIds).toHaveLength(4);
    expect(judgeAgain({ ref: ticket.identifier, stageName: "Security", round: 1, gates: kept.gates as never }).at(-1)).toMatchObject({ gate: "reviewers-pass", state: "met" });
  });

  it("is not passed by the builder over somebody else's changes, and the last word counts", async () => {
    await toReview();
    review("changes", "critic", { findings: 1 });
    // Met by the critic's review, which asks for changes. The builder's own does not take that back.
    review("pass", "builder");
    expect((await refused("pass")).detail.gates).toMatchObject([{ gate: "reviewers-pass", state: "missing" }]);
    review("pass", "critic");
    review("changes", "builder");
    expect((await refused("pass")).detail.gates).toMatchObject([{ gate: "reviewers-pass", state: "missing" }]);
    review("pass", "third");
    await record("pass");
  });

  it("is not passed on a history that has not all arrived, or work under a version this build cannot read", async () => {
    publish(withStage("security", { gates: [{ kind: "worklog-current", fields: {} }] }));
    claimed({ labels: ["security"] });
    await record("done");
    review("pass", "critic");
    const passed = async () => (await refused("pass")).detail.gates;
    store.db.prepare("UPDATE issues SET flow_state_version = 9 WHERE id = ?").run(ticket.id);
    expect(await passed()).toMatchObject([{ gate: "reviewers-pass", state: "unverifiable", message: expect.stringMatching(/has synced to this computer/) }]);
    store.db.prepare("UPDATE issues SET flow_state_version = 2 WHERE id = ?").run(ticket.id);
    store.db.prepare("UPDATE flow_stage_entries SET version_id = 'fv_elsewhere' WHERE issue_id = ? AND kind = 'enter'").run(ticket.id);
    expect(await passed()).toMatchObject([{ gate: "reviewers-pass", state: "unverifiable", message: expect.stringMatching(/a version of its flow this computer cannot read/) }]);
  });

  it("of an earlier round does not count in the next", async () => {
    await toReview();
    review("pass", "critic");
    expect(await record("changes")).toMatchObject({ stage: { id: "build" }, round: 2 });
    expect(await record("done")).toMatchObject({ stage: { id: "security" }, round: 2 });
    expect((await refused("pass")).detail.gates.map(({ gate }: { gate: string }) => gate)).toEqual(["independent-review", "reviewers-pass"]);
  });

  it("that was retracted is none", async () => {
    publish(withStage("security", { gates: [{ kind: "worklog-current", fields: {} }, { kind: "review-recorded", fields: {} }] }));
    claimed({ labels: ["security"] });
    await record("done");
    for (const at = Date.now(); Date.now() <= at + 1;) { /* after the line that brought it here */ }
    const { id } = store.addComment(ticket.id, "review: looks fine", "critic", "agent");
    store.db.prepare("UPDATE comments SET deleted_at = created_at WHERE id = ?").run(id);
    expect((await refused("pass")).detail.gates).toMatchObject([{ gate: "review-recorded", state: "missing" }, { gate: "reviewers-pass" }]);
    store.db.prepare("UPDATE comments SET deleted_at = NULL WHERE id = ?").run(id);
    // Back again, it is a review. It gives no verdict, which only a recorded one does.
    expect((await refused("pass")).detail.gates).toMatchObject([{ gate: "reviewers-pass", state: "missing" }]);
  });

  it("is not made of the note the build was handed on with", async () => {
    publish(withStage("security", { gates: [{ kind: "worklog-current", fields: {} }, { kind: "review-recorded", fields: {} }] }));
    claimed({ labels: ["security"] });
    await record("done", BOT, { note: "review: looks fine to me" });
    expect((await refused("pass")).detail.gates).toMatchObject([{ gate: "review-recorded" }, { gate: "reviewers-pass" }]);
  });
});

describe("the path", () => {
  it("is the first whose conditions hold, kept with what each one said and the labels taken off on the way", async () => {
    publish(buildAndReview);
    claimed({ labels: ["security", "ui"] });
    expect(await record("done")).toMatchObject({ stage: { id: "security" }, path: { conditional: true } });
    expect(lines().at(-1)).toMatchObject({
      conditions: [{ outcome: "done", kind: "pass", to: "security", holds: true, when: [{ of: "label", anyOf: ["security"], holds: true }] }],
      detail: { ticket: { kind: "task", priority: "medium", labels: ["security", "ui"] }, labels: ["security", "ui"], reviewers: [{ id: "reviewer" }] },
    });
    expect(lines().at(-1)!.detail).not.toHaveProperty("removedLabels");

    claimed({ labels: ["security", "ui"] });
    store.updateIssue(ticket.id, { labels: ["ui", "late"] }, "bot");
    expect(await record("done")).toMatchObject({ stage: { id: "checks" } });
    expect(lines().at(-1)).toMatchObject({ conditions: [{ to: "security", holds: false }, { to: "checks", holds: true, when: [] }], detail: { ticket: { labels: ["late", "ui"] }, removedLabels: ["security"] } });
  });

  it("is refused, with a line, where none takes the ticket or a condition cannot be read", async () => {
    publish(buildAndReview);
    claimed();
    const stored = (from: string, to: string) => store.db.prepare("UPDATE flow_versions SET stored = replace(stored, ?, ?)").run(from, to);
    stored('"kind":"label"', '"kind":"moon"');
    const unread = await refused("done");
    expect(unread.message).toMatch(/refused done: no path takes it\. APP-1 stays at Build\.\n {2}This Staple cannot read where done leads from Build\. Update Staple\./);
    expect(lines().at(-1)).toMatchObject({ kind: "refused", toStage: null, conditions: [{ to: "security", holds: null }] });
  });
});

describe("one name over paths of two kinds", () => {
  /** A stage where an agent finishes: `land` passes a security ticket on, and merges any other. */
  const landing = (merge: string): Flow => {
    const flow = withStage("checks", { gates: [{ kind: "worklog-current", fields: {} }], outcomes: [path("pass", "approval", { name: "land", when: [label("security")] }), path("merged", "finished", { name: "land" })] }, withStage("build", { outcomes: [path("pass", "checks"), path("fail", "security")] }));
    return { ...flow, fields: { ...flow.fields, merge } };
  };

  it("is held to the kind of the path it takes, who may say so included", async () => {
    publish(landing("person"));
    claimed();
    await record("pass");
    expect((await refused("land")).message).toBe(`A person merges in this flow, so an agent cannot record that ${ticket.identifier} is merged. A person records it: staple flow record ${ticket.identifier} land --person`);
    expect(now().status).toBe("in_progress");
    claimed({ labels: ["security"] });
    await record("pass");
    expect(await record("land")).toMatchObject({ stage: { id: "approval" } });

    publish(landing("agent-when-gates-pass"));
    claimed();
    await record("pass");
    expect((await refused("land")).detail.gates).toMatchObject([{ gate: "pull-request-merged", state: "missing" }]);
  });

  it("is read again in the mutation, where another path may take the ticket by then", async () => {
    publish(landing("person"));
    claimed({ labels: ["security"] });
    await record("pass");
    const relabel: OutcomeRecorder = { ...BOT, stamp: () => { store.updateIssue(ticket.id, { labels: [] }, "other"); return sessionStamp(claude("builder")); } };
    expect((await refused("land", relabel)).message).toMatch(/^A person merges in this flow/);
    expect(place().flowStage).toBe("checks");
    // And to that path's own checks, where the flow lets an agent take it.
    publish(landing("agent-when-gates-pass"));
    claimed({ labels: ["security"] });
    await record("pass");
    expect((await refused("land", relabel)).detail.gates).toMatchObject([{ gate: "pull-request-merged" }]);
  });

  it("is refused in the mutation when the ticket moved meanwhile", async () => {
    publish(buildAndReview);
    claimed();
    const overtaken: OutcomeRecorder = { ...BOT, stamp: () => {
      setTicketFlow(store, ticket.id, { ...place(), flowStage: "checks" }, place().flowStateVersion, "sam");
      return sessionStamp(claude("builder"));
    } };
    expect(await refused("pass", overtaken)).toMatchObject({ code: "conflict", message: expect.stringContaining("is not where you read it") });
    expect(lines().map(({ kind }) => kind)).toEqual(["enter"]);
  });
});

describe("a finished ticket that is reopened", () => {
  const finished = async () => {
    publish(buildAndReview);
    claimed();
    await record("done");
    await record("pass");
    await record("pass", SAM);
  };

  it("is back where an agent worked it last, in its round, and is worked from there", async () => {
    await finished();
    store.updateIssue(ticket.id, { status: "todo" }, "sam");
    expect(place()).toMatchObject({ flowStage: "checks", flowRound: 1, flowStateVersion: 5 });
    expect(lines().at(-1)).toMatchObject({ kind: "override", stage: "finished", toStage: "checks", round: 1, stateVersion: 5, detail: { from: "done", to: "todo" } });
    claim();
    expect(await record("pass")).toMatchObject({ stage: { id: "approval" }, status: "in_review" });
    expect(await record("pass", SAM)).toMatchObject({ status: "done" });
  });

  it("by a claim as by a status, and waits on a person again when it is reopened for review", async () => {
    await finished();
    store.checkoutIssue(ticket.id, "bot", ["done"]);
    expect(place().flowStage).toBe("checks");
    writeCheckpoint(store, ticket.id, { done: "a", next: "b", filesTouched: "c" }, "bot");
    await record("fail");
    expect(place()).toMatchObject({ flowStage: "build", flowRound: 2 });
    await finished();
    store.updateIssue(ticket.id, { status: "in_review" }, "sam");
    expect(place().flowStage).toBe("approval");
  });

  it("asks a review for its reviewers again, and keeps a place it was finished past", async () => {
    publish(withStage("security", { outcomes: [path("pass", "finished"), path("changes", "build")] }));
    claimed({ labels: ["security"] });
    await record("done");
    review("pass", "critic");
    await record("pass");
    store.updateIssue(ticket.id, { status: "todo", labels: ["security", "late"] }, "sam");
    expect(lines().at(-1)).toMatchObject({ toStage: "security", detail: { reviewers: [{ id: "reviewer" }], labels: ["late", "security"] } });
    claim();
    expect((await refused("pass")).detail.gates).toContainEqual(expect.objectContaining({ gate: "reviewers-pass", state: "missing" }));

    claimed();
    store.updateIssue(ticket.id, { status: "done" }, "sam");
    store.updateIssue(ticket.id, { status: "todo" }, "sam");
    expect(place()).toMatchObject({ flowStage: "build", flowStateVersion: 1 });
  });
});

it("the next stage is entered with the ticket as the write leaves it", async () => {
  publish(withStage("build", { outcomes: [path("pass", "security"), path("fail", "checks")] }, withStage("security", { fields: { instructions: "", reviewers: [reviewer("reviewer"), reviewer("privacy", { when: [label("personal-data")] })] }, outcomes: [path("pass", "approval")] })));
  claimed({ labels: ["ui"] });
  await settleOutcome(store, ticket.id, { outcome: "pass" }, BOT, ({ patch, internal }) => store.updateIssue(ticket.id, { ...patch, labels: ["personal-data"] }, "bot", undefined, internal));
  expect(lines().at(-1)).toMatchObject({ toStage: "security", detail: { ticket: { labels: ["ui"] }, labels: ["personal-data"], reviewers: [{ id: "reviewer" }, { id: "privacy" }] } });
});

it("a holder a person's move was told to is not told again once the cap has ended the claim", async () => {
  const flow = publish({ ...buildAndReview, fields: { ...buildAndReview.fields, roundCap: 1 } });
  claimed();
  const head = () => (readFlows(store, { action: "show", flow }) as { revision: string }).revision;
  write("draft", { flow, stored: serializeFlow({ ...buildAndReview, name: "Second", fields: { ...buildAndReview.fields, roundCap: 1 } }), baseRevision: head() });
  await record("done");
  write("publish", { flow, note: "Second", baseRevision: head(), moves: [{ ref: ticket.identifier, stateVersion: place().flowStateVersion! }] });
  expect(store.context(ticket.id).flowMoved).toMatchObject({ by: "sam" });
  await record("fail");
  allowRound(store, ticket.id, SAM);
  claim();
  expect(store.context(ticket.id)).not.toHaveProperty("flowMoved");
});

it("a status a person settled another way is no block at the cap any more", async () => {
  publish({ ...buildAndReview, fields: { ...buildAndReview.fields, roundCap: 1 } });
  claimed();
  await record("done");
  await record("fail");
  // As a conflict decided for the other side leaves it: no line of history.
  store.db.prepare("UPDATE issues SET status = 'todo' WHERE id = ?").run(ticket.id);
  expect(allowRound(store, ticket.id, SAM)).toMatchObject({ stage: { id: "checks" }, round: 1, cap: 2, status: "todo" });
  claim();
});

it("a block at the cap that another device's place outlived is no block here", async () => {
  publish(buildAndReview);
  claimed();
  await record("done");
  store.updateIssue(ticket.id, { status: "blocked", unblockOwner: "ops", unblockAction: "Give the key" }, "bot");
  // The line a device wrote that had the ticket somewhere else, or in an earlier state, when the two were settled.
  const { flowId, flowVersionId, flowStateVersion } = place();
  for (const [stage, stateVersion] of [["build", flowStateVersion!], ["build", flowStateVersion! + 1], ["checks", flowStateVersion! + 1]] as const) {
    addStageEntry(store, {
      issueId: ticket.id, flowId: flowId!, versionId: flowVersionId!, stage, round: 1, kind: "cap", outcome: "fail", toStage: null, stateVersion, session: null, gates: null, conditions: null,
      evidenceIds: null, reviewIds: null, note: null, detail: { cap: { rounds: 1, waitsOn: "sam", to: "build" } },
    }, "bot");
    expect(capBlock(store, flowRow(store.db, ticket.id)), `${stage} ${stateVersion}`).toBeNull();
  }
  claim();
});

it("reopened by an agent, its line is of the session that did", async () => {
  publish(buildAndReview);
  const finish = async () => {
    claimed();
    await record("done");
    await record("pass");
    await record("pass", SAM);
  };
  const stamped = { session: expect.any(String), detail: { process: "builder-program", sharedSession: false, provider: "anthropic" } };
  const reopen = (by: OutcomeRecorder) => throughFlow(store, { ref: ticket.id, status: "todo" }, by, (flow) => store.updateIssue(ticket.id, { status: "todo", ...flow.patch }, by.actor, undefined, flow.internal));
  await finish();
  await reopen(BOT);
  expect(lines().at(-1)).toMatchObject({ kind: "override", toStage: "checks", ...stamped });
  await finish();
  store.checkoutIssue(ticket.id, "bot", ["done"], { stamp: BOT.stamp });
  expect(lines().slice(-2)).toMatchObject([{ kind: "override", toStage: "checks", ...stamped }, { kind: "claim", ...stamped }]);
  await finish();
  await reopen({ ...SAM, stamp: BOT.stamp });
  expect(lines().at(-1)).toMatchObject({ kind: "override", session: null, detail: { person: "cli" } });
});

it("one voided on another device while it was held takes no outcome, no status and no round, and leaves no line", async () => {
  publish({ ...buildAndReview, fields: { ...buildAndReview.fields, roundCap: 1 } });
  claimed();
  store.db.prepare("UPDATE issues SET voided_at = updated_at, voided_by = 'sam', void_reason = 'A mistake' WHERE id = ?").run(ticket.id);
  const before = JSON.stringify([whole(), lines()]);
  const voided = /was voided by sam/;
  await expect(record("done")).rejects.toThrow(voided);
  for (const status of ["in_review", "done", "todo"]) {
    await expect(throughFlow(store, { ref: ticket.id, status }, BOT, (flow) => store.updateIssue(ticket.id, { status, ...flow.patch }, "bot", undefined, flow.internal)), status).rejects.toThrow(voided);
  }
  await expect(settleOutcome(store, ticket.id, { outcome: "done" }, BOT, () => null)).rejects.toThrow(voided);
  expect(() => allowRound(store, ticket.id, SAM)).toThrow(voided);
  expect(JSON.stringify([whole(), lines()])).toBe(before);
});

describe("a ticket with others beneath it", () => {
  const child = (parent?: string) => store.createIssue({ title: "Part", allowDuplicate: true, ...(parent ? { parent } : {}) });
  const finish = (id: string) => store.updateIssue(id, { status: "done" }, "sam");

  it("is not finished by them once it is on a flow, however they come to be there", async () => {
    publish(buildAndReview);
    const release = () => store.releaseIssue(ticket.id, "bot");
    // Added and finished; there before it was claimed; moved under it when it was finished already.
    claimed();
    release();
    finish(child(ticket.id).id);
    expect(now().status).toBe("todo");
    ticket = store.createIssue({ title: "Parent" });
    const part = child(ticket.id);
    claim();
    release();
    finish(part.id);
    expect(now().status).toBe("todo");
    const alone = child();
    finish(alone.id);
    claimed();
    release();
    store.updateIssue(alone.id, { parent: ticket.id }, "sam");
    expect(now().status).toBe("todo");
    // What is above it still follows it.
    const epic = store.createIssue({ title: "Epic", kind: "epic" });
    store.updateIssue(ticket.id, { parent: epic.id }, "sam");
    claim();
    expect(store.getIssue(epic.id).status).toBe("in_progress");
  });

  it("is finished by them as ever while it is on none", () => {
    const parent = child();
    const [one, two] = [child(parent.id), child(parent.id)];
    finish(one.id);
    finish(two.id);
    expect(store.getIssue(parent.id).status).toBe("done");
  });
});

describe("rounds", () => {
  const capped = (cap: number, flow: Flow = buildAndReview): Flow => ({ ...flow, fields: { ...flow.fields, roundCap: cap } });

  it("count what sends the work back, and not what asks or escalates", async () => {
    publish(capped(9, withStage("security", { outcomes: [path("pass", "approval"), path("changes", "build"), path("needs_info", "build"), path("escalate", "build"), path("fail", "build")] })));
    claimed({ labels: ["security"] });
    const rounds: number[] = [];
    for (const outcome of ["changes", "needs_info", "fail", "escalate"]) {
      await record("done");
      rounds.push((await record(outcome)).round);
    }
    expect(rounds).toEqual([2, 2, 3, 3]);
  });

  it("end at the cap in the stage's escalate path", async () => {
    publish(capped(1));
    claimed({ labels: ["security"] });
    await record("done");
    expect(await record("changes")).toMatchObject({ outcome: "changes", path: { outcome: "escalate", label: "round cap", to: { id: "approval" } }, stage: { id: "approval" }, round: 1, atCap: { waitsOn: null }, status: "in_review" });
    expect(lines().at(-1)).toMatchObject({ kind: "outcome", outcome: "changes", toStage: "approval", detail: { cap: { rounds: 1, to: "build" } }, conditions: [{ outcome: "changes", to: "build" }, { outcome: "escalate", to: "approval" }] });
  });

  it("end at the cap in a block on the escalation owner, which one more round lifts", async () => {
    publish(capped(1));
    claimed();
    await record("done");
    expect(await record("fail", BOT, { note: "Two tests fail" })).toMatchObject({ path: null, stage: { id: "checks" }, round: 1, cap: 1, atCap: { waitsOn: "sam" }, status: "blocked", heldBy: null, stateVersion: 3 });
    expect(now()).toMatchObject({ status: "blocked", checkoutAgent: null, unblockOwner: "sam", unblockAction: expect.stringContaining(`staple flow allow-round ${ticket.identifier} --person`) });
    expect(place()).toMatchObject({ flowStage: "checks", flowRound: 1, flowCapExtra: null });
    expect(lines().at(-1)).toMatchObject({ kind: "cap", outcome: "fail", toStage: null, note: "Two tests fail", detail: { cap: { rounds: 1, waitsOn: "sam", to: "build" } } });

    expect(() => allowRound(store, ticket.id, BOT)).toThrow(/^Only a person allows another round/);
    expect(allowRound(store, ticket.id, SAM, "Try once more")).toEqual({ ref: ticket.identifier, stage: { id: "build", name: "Build" }, round: 2, cap: 2, stateVersion: 4, status: "todo" });
    expect(now()).toMatchObject({ status: "todo", unblockOwner: null, unblockAction: null });
    expect(place()).toMatchObject({ flowStage: "build", flowRound: 2, flowCapExtra: 1 });
    expect(lines().at(-1)).toMatchObject({ kind: "cap", stage: "checks", toStage: "build", note: "Try once more", detail: { allowed: 2 } });
    claim();
    await record("done");
    expect(await record("fail")).toMatchObject({ atCap: { waitsOn: "sam" }, round: 2, cap: 2 });
  });

  const status = (to: string, by: OutcomeRecorder = BOT, more: Partial<StatusWrite> = {}) =>
    throughFlow(store, { ref: ticket.id, status: to, ...more }, by, (flow) => store.updateIssue(ticket.id, { status: to, ...flow.patch }, by.actor, undefined, flow.internal));

  it("end at the cap in a block no agent lifts, by a claim, a status or another name to wait on", async () => {
    publish(capped(1));
    claimed();
    await record("done");
    await record("fail");
    const before = whole() + JSON.stringify(lines());
    const waits = /is at its round cap and waits on sam\. Only a person takes it on: staple flow allow-round APP-1 --person/;
    expect(() => store.checkoutIssue(ticket.id, "bot")).toThrow(expect.objectContaining({ code: "gated", message: expect.stringMatching(waits) }));
    expect(() => store.checkoutIssue(ticket.id, "other", undefined, { overrideReason: "In a hurry" })).toThrow(waits);
    for (const to of ["todo", "backlog", "in_progress", "in_review", "done", "cancelled"]) await expect(status(to), to).rejects.toThrow(waits);
    await expect(status("blocked", BOT, { unblocks: true })).rejects.toThrow(waits);
    expect((await refused("pass")).message).toMatch(waits);
    expect(whole() + JSON.stringify(lines())).toBe(before);
    // A person's status does, and says so. What blocks it after that is not the cap's.
    await status("todo", SAM);
    expect(lines().at(-1)).toMatchObject({ kind: "override", actor: "sam", detail: { person: "cli" } });
    claim();
    store.updateIssue(ticket.id, { status: "blocked", unblockOwner: "ops", unblockAction: "Give the key" }, "bot");
    expect(allowRound(store, ticket.id, SAM)).toMatchObject({ stage: { id: "checks" }, round: 1, cap: 2, status: "blocked" });
    expect(now()).toMatchObject({ unblockOwner: "ops", unblockAction: "Give the key" });
  });

  it("are not taken for a block at the cap once a person has moved the ticket", async () => {
    const flow = publish(capped(1));
    claimed();
    await record("done");
    await record("fail");
    const head = () => (readFlows(store, { action: "show", flow }) as { revision: string }).revision;
    const renamed = JSON.parse(serializeFlow(capped(1)).replaceAll('"checks"', '"verify"').replaceAll('"Checks"', '"Verify"')) as unknown;
    write("draft", { flow, stored: JSON.stringify(renamed), baseRevision: head() });
    write("publish", { flow, note: "Second", baseRevision: head(), moves: [{ ref: ticket.identifier, stage: "verify", stateVersion: place().flowStateVersion! }] });
    expect(allowRound(store, ticket.id, SAM)).toMatchObject({ stage: { id: "verify" }, round: 1, cap: 2, status: "blocked" });
    expect(now().unblockOwner).toBe("sam");
  });

  it("let a person who sends the ticket back allow it that round, in one step or after the block", async () => {
    publish(capped(1));
    const back = { note: "Name the columns" };
    claimed();
    await record("done");
    await record("pass");
    expect(await record("send_back", SAM, { ...back, allowRound: true })).toMatchObject({ stage: { id: "build" }, round: 2, cap: 2, status: "todo", path: { to: { id: "build" } } });
    expect(place()).toMatchObject({ flowRound: 2, flowCapExtra: 1 });
    expect(lines().at(-1)).toMatchObject({ kind: "outcome", outcome: "send_back", detail: { allowed: 2, person: "cli" } });

    claimed();
    await record("done");
    await record("pass");
    expect(await record("send_back", SAM, back)).toMatchObject({ atCap: { waitsOn: "sam" }, stage: { id: "approval" }, status: "blocked" });
    expect(allowRound(store, ticket.id, SAM)).toMatchObject({ stage: { id: "build" }, round: 2, status: "todo" });

    claimed();
    await record("done");
    await record("pass");
    await record("send_back", SAM, back);
    expect(await record("send_back", SAM, { ...back, allowRound: true })).toMatchObject({ stage: { id: "build" }, round: 2, status: "todo" });
    claim();
    await record("done");
    for (const [outcome, by, why] of [["pass", BOT, /^Another round is allowed by a person, as they send/], ["fail", BOT, /^Another round is allowed by a person/]] as const) {
      expect((await refused(outcome, by, { allowRound: true })).message).toMatch(why);
    }
    await record("pass");
    expect((await refused("pass", SAM, { allowRound: true })).message).toMatch(/^Another round is allowed by a person, as they send/);
    publish(capped(2));
    claimed();
    await record("done");
    await record("pass");
    expect((await refused("send_back", SAM, { ...back, allowRound: true })).message).toMatch(/is in round 1 of 2/);
  });

  it("are only added to at the cap, by one, and leave a ticket that waits elsewhere where it is", async () => {
    publish(capped(2));
    claimed({ labels: ["security"] });
    expect(() => allowRound(store, ticket.id, SAM)).toThrow(/is in round 1 of 2/);
    await record("done");
    await record("changes");
    await record("done");
    await record("changes");
    expect(place()).toMatchObject({ flowStage: "approval", flowRound: 2 });
    expect(allowRound(store, ticket.id, SAM)).toMatchObject({ stage: { id: "approval" }, round: 2, cap: 3, status: "in_review" });
    expect(() => allowRound(store, ticket.id, SAM)).toThrow(/is in round 2 of 3/);
    expect(await record("send_back", SAM, { note: "Once more" })).toMatchObject({ stage: { id: "build" }, round: 3 });
  });
});

describe("a merge", () => {
  /** The pull request on the ticket's branch as this computer last read it. */
  const link = (state: string, minutesOld = 0) => store.externalLinks().link(ticket.id, {
    ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: "7", kind: "pull_request" },
    key: "acme/api#7", url: "https://github.com/acme/api/pull/7", title: "Export", body: null, status: { id: state, name: state },
    fetchedAt: new Date(Date.now() - minutesOld * 60_000).toISOString(), pullRequest: { headBranch: "feat/export", headSha: "a".repeat(40), checks: null },
  } satisfies ExternalItem, "bot");
  const merging = (merge: string): Flow => {
    const flow = withStage("approval", { outcomes: [path("merged", "finished"), path("send_back", "build")], gates: [] });
    return { ...flow, fields: { ...flow.fields, merge } };
  };
  const toApproval = async (merge: string) => {
    publish(merging(merge));
    claimed();
    setTicketBranch(store, ticket.id, { branch: "feat/export" }, "bot");
    await record("done");
    await record("pass");
  };

  it("is a person's to record unless the flow lets an agent", async () => {
    await toApproval("person");
    expect((await refused("merged")).message).toBe(`A person merges in this flow, so an agent cannot record that ${ticket.identifier} is merged. A person records it: staple flow record ${ticket.identifier} merged --person`);
    expect(lines().at(-1)!.kind).toBe("outcome");
    expect(await record("merged", SAM)).toMatchObject({ status: "done" });
  });

  it("asks an agent for a pull request read as merged just now", async () => {
    await toApproval("agent-when-gates-pass");
    let provider = () => {};
    const asked: unknown[] = [];
    const by: OutcomeRecorder = { ...BOT, operations: () => ({ discover: async (input) => { asked.push(input); provider(); return {} as DiscoveryReport; } }) };
    expect((await refused("merged", by)).detail.gates).toMatchObject([{ gate: "pull-request-merged", outcome: true, state: "missing" }]);
    // Merged by the copy here, which is too old to go by, and the provider does not answer.
    link("merged", 11);
    provider = () => { throw new Error("offline"); };
    expect((await refused("merged", by)).detail.gates).toMatchObject([{ state: "unverifiable", message: expect.stringMatching(/11 minutes old/) }]);
    link("open", 1);
    expect((await refused("merged", by)).detail.gates).toMatchObject([{ message: "acme/api#7 is open, not merged. Merge it, then record this again." }]);
    provider = () => link("merged");
    expect(await record("merged", by)).toMatchObject({ status: "done", stage: { id: "finished" } });
    expect(asked).toEqual(Array(4).fill({ ref: ticket.identifier }));
    expect(lines().at(-1)!.gates).toMatchObject([{ gate: "pull-request-merged", facts: { key: "acme/api#7", state: "merged", headSha: "a".repeat(40), fetchedAt: expect.any(String) } }]);
  });

  it("passes a person's stage for no other status, and none while somebody else holds the ticket", async () => {
    publish(merging("agent-when-gates-pass"));
    claimed();
    setTicketBranch(store, ticket.id, { branch: "feat/export" }, "bot");
    link("merged");
    // Moved there by a person, under its holder.
    setTicketFlow(store, ticket.id, { ...place(), flowStage: "approval" }, place().flowStateVersion, "sam");
    const done = () => throughFlow(store, { ref: ticket.id, status: "done" }, { actor: "other" }, (flow) => store.updateIssue(ticket.id, { status: "done", ...flow.patch }, "other", undefined, flow.internal));
    expect((await refused("merged", { actor: "other" })).message).toBe(`bot holds ${ticket.identifier}.`);
    store.releaseIssue(ticket.id, "bot");
    expect((await done()).outcome).toMatchObject({ outcome: "merged", stage: { id: "finished" } });
  });

  it("takes a person's word for it, and an agent's gates either way", async () => {
    await toApproval("agent-when-gates-pass");
    expect(await record("merged", SAM)).toMatchObject({ status: "done", gates: [] });
    publish({ ...merging("agent-when-gates-pass"), stages: merging("agent-when-gates-pass").stages.map((each) => (each.id === "approval" ? { ...(each as Stage), gates: [{ kind: "person-decision", fields: {} }] } : each)) });
    claimed();
    setTicketBranch(store, ticket.id, { branch: "feat/export" }, "bot");
    link("merged");
    await record("done");
    await record("pass");
    expect((await refused("merged")).detail.gates).toMatchObject([{ gate: "person-decision", state: "missing" }]);
  });
});
