/**
 * Phase 4 verdicts, checkpoints and gates: filing a follow-up for a behind consumer (idempotent,
 * never reopening it), bulk answers on one base revision with partial failures that retry
 * cleanly, person-only withdrawal through the retraction registry, checkpoint revision snapshots
 * that lapse to To re-verify on a confirmed move (never on a draft), foreign ticket evidence,
 * and the composable coordination gate blocks.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { updateConfig } from "../src/config/file.js";
import {
  COORDINATION_FLOW_GATE_BLOCKS, checkCoordinationFlowGates, evaluateCoordinationFlowGate, evaluateCoordinationFlowGates,
} from "../src/core/coordination/flow-gates.js";
import { listRetractableActions, retractAction } from "../src/core/coordination/retract.js";
import { forgetRevisions, primeStanding, standingFromMemory } from "../src/core/coordination/standing.js";
import { answerSource, bulkAnswerSource, checkpointRevisions, followUpKey, sourceReviewOriginId, verifySource } from "../src/core/coordination/verify.js";
import { writeFlows } from "../src/core/flow-actions.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { bindJournal } from "../src/core/journal.js";
import { heldMarks } from "../src/core/milestone-marks.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { listVerdicts, pinnedEdges, recordVerdict } from "../src/core/source-verdicts.js";
import { bumpSource, editSource } from "../src/core/sources.js";
import { checkStageGates } from "../src/core/stage-gates.js";
import { initWorkspace } from "../src/core/workspace.js";
import { gated } from "./flow-fixtures.js";

let home: string;
const workspace = (slug: string) => {
  const { store } = initWorkspace({ global: true, slug });
  store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  return store;
};
let store: ReturnType<typeof workspace>;
let peer: typeof store;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "phase4-verdicts-"));
  vi.stubEnv("STAPLE_HOME", home);
  store = workspace("client");
  peer = workspace("other");
});
afterEach(() => {
  store.db.close();
  peer.db.close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const ci = "https://ci.example.org/run/42";
const person = { via: "ui" };

/** A manual source API in `client`, a local contract consumer and a may-affect consumer in `other`. */
function setup() {
  const producer = store.createIssue({ title: "API schema" });
  const source = producer.identifier;
  editSource(store, source, { action: "agree", definition: { name: "API", kind: "manual" } }, "lee");
  const bump = () => bumpSource(store, source, "Changed schema", "lee");
  bump();
  const local = store.createIssue({ title: "Use schema" });
  const remote = peer.createIssue({ title: "Generate bindings" });
  store.relation("set", { producer: source, consumer: local.id, type: "contract" });
  peer.relation("set", { producer: source, consumer: remote.id, type: "may-affect" });
  const identity = { repositoryId: readStoredRepositoryId(store.db)!, issueId: producer.id, identifier: source };
  const pin = (number: number, on: typeof store = store, consumer = local.id) =>
    recordVerdict(on, { consumer, source: identity, kind: "pin", number }, "lee");
  return { producer, source, identity, local, consumer: local.identifier, remote, bump, pin };
}

const issueCount = (on: typeof store, title: string) =>
  (on.db.prepare("SELECT COUNT(*) AS n FROM issues WHERE title = ?").get(title) as { n: number }).n;
const milestoneOf = (on: typeof store, id: string) =>
  (on.db.prepare("SELECT milestone_id AS id FROM milestone_members WHERE issue_id = ?").get(id) as { id: string } | undefined)?.id;

function gitRepository() {
  const repository = "github.com/team/api";
  const git = (...args: string[]) => execFileSync("git", args, { cwd: home, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  const commit = (message: string) => git("-c", "user.name=Tester", "-c", "user.email=test@example.org", "commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", message);
  updateConfig(home, { sources: { repositories: { [repository]: home } } });
  return { repository, git, commit };
}

function taggedSource(source: string) {
  const { repository, git, commit } = gitRepository();
  commit("draft");
  editSource(store, source, { action: "set", definition: { kind: "tags", repository, pattern: "v*", name: "API" } }, "sam");
  return { git, commit };
}

describe("follow-up filing", () => {
  it("files one follow-up in the consumer's workspace, on the same edge and milestone, and never reopens the consumer", async () => {
    const { source, consumer, local, identity, bump, pin } = setup();
    const goal = store.createIssue({ title: "Release", kind: "milestone", acceptanceCriteria: ["Ship"] });
    store.milestones().addMember(goal.id, local.id, {}, "sam");
    store.milestones().editCheckpoint(goal.id, { action: "add", checkpoint: 1, ticket: consumer }, "sam");
    store.updateIssue(consumer, { status: "done" });
    pin(1);
    bump();
    const before = store.getIssue(consumer);

    const first = await answerSource(store, { source, consumer, kind: "follow_up" }, "sam");
    expect(first).toMatchObject({ status: "created", verdict: { kind: "follow_up", number: 2 },
      issue: { title: `Follow up ${consumer} for API r2`, workspace: store.slug } });
    const followUp = store.getIssue((first as { issue: { id: string } }).issue.id);
    expect(store.db.prepare("SELECT origin_kind AS kind, origin_id AS id, idempotency_key AS key FROM issues WHERE id = ?").get(followUp.id))
      .toMatchObject({ kind: "finding", id: `${local.id}/${followUp.id}`, key: followUpKey(identity, { commit: null, digest: null, tag: null, number: 2 }, local.id) });
    expect(pinnedEdges(store.db, followUp.id)).toEqual([{ type: "contract", source: identity }]);
    expect(listVerdicts(store.db, { consumerIssueIds: [followUp.id] })).toEqual([]);
    expect(milestoneOf(store, followUp.id)).toBe(goal.id);
    expect(listVerdicts(store.db, { kinds: ["follow_up"] })).toMatchObject([{ consumerIssueId: local.id, followUpIssueId: followUp.id, number: 2 }]);
    expect(store.getIssue(consumer)).toEqual(before);

    const retry = await answerSource(store, { source, consumer, kind: "follow_up" }, "sam");
    expect(retry).toMatchObject({ status: "replayed", issue: { id: followUp.id } });
    expect(issueCount(store, followUp.title)).toBe(1);
    expect(listVerdicts(store.db, { kinds: ["follow_up"] })).toHaveLength(1);
    expect(store.getIssue(consumer)).toEqual(before);
  });

  it("journals the watched scope copied to the follow-up's local relation", async () => {
    bindJournal(store.db, "device-client");
    const { source, producer, consumer, pin, bump } = setup();
    const scope = ["sdk/api/**"];
    store.relation("scope", { producer: source, consumer, scope }, "sam");
    pin(1);
    bump();
    const result = await answerSource(store, { source, consumer, kind: "follow_up" }, "sam");
    if (result.status !== "created") throw new Error("Expected a new follow-up");
    const followUp = result.issue.id;
    expect(store.relation("check", { producer: source, consumer: followUp, type: "contract" }).scope).toEqual(scope);
    const op = store.db.prepare(`SELECT payload FROM sync_outbox WHERE entity = 'relation' AND entity_id = ?
      ORDER BY client_seq DESC LIMIT 1`).get(followUp);
    expect(JSON.parse(String(op?.payload))).toMatchObject({
      typed: [{ type: "contract" }], scope: [{ issueId: producer.id, type: "contract", scope, createdAt: expect.any(String) }],
    });
  });

  it("files a follow-up against an unreleased draft while Verify and Not affected stay closed", async () => {
    const { source, consumer, identity, local } = setup();
    taggedSource(source);
    await expect(verifySource(store, { source, consumer, evidence: [ci] }, "sam")).rejects.toThrow(/tagged release/);
    await expect(answerSource(store, { source, consumer, kind: "not_affected", reason: "unused" }, "sam")).rejects.toThrow(/tagged release/);
    const filed = await answerSource(store, { source, consumer, kind: "follow_up", title: "Prepare for v1.21" }, "sam");
    expect(filed).toMatchObject({ status: "created", issue: { title: "Prepare for v1.21" }, verdict: { kind: "follow_up", tag: null, commit: null } });
    const id = (filed as { issue: { id: string } }).issue.id;
    expect((store.db.prepare("SELECT idempotency_key AS key FROM issues WHERE id = ?").get(id) as { key: string }).key)
      .toBe(`follow-up:${identity.repositoryId}/${identity.issueId}@draft:${local.id}`);
    expect((await answerSource(store, { source, consumer, kind: "follow_up", title: "Prepare for v1.21" }, "sam")).status).toBe("replayed");
  });

  it("adds the follow-up to a milestone in another workspace that references the consumer", async () => {
    const { source, remote, pin } = setup();
    const goal = store.createIssue({ title: "Cross release", kind: "milestone" });
    store.milestones().addMember(goal.id, remote.identifier, {}, "sam");
    pin(1, peer, remote.id);
    const result = await bulkAnswerSource(store, { source, answers: [{ consumer: remote.identifier, kind: "follow_up" }] }, "sam");
    expect(result.results).toMatchObject([{ status: "created", workspace: peer.slug, issue: { workspace: peer.slug } }]);
    const filed = result.results[0]!.issue!;
    const refs = () => (store.db.prepare("SELECT issue_id AS id FROM milestone_refs WHERE milestone_id = ?").all(goal.id) as Array<{ id: string }>).map(row => row.id);
    expect(refs()).toEqual(expect.arrayContaining([remote.id, filed.id]));
    const again = await bulkAnswerSource(store, { source, answers: [{ consumer: remote.identifier, kind: "follow_up" }] }, "sam");
    expect(again.results).toMatchObject([{ status: "replayed", issue: { id: filed.id } }]);
    expect(refs()).toHaveLength(2);
  });
});

describe("bulk answers", () => {
  it("refuses a selection on different base revisions and accepts one checked against expectedFrom", async () => {
    const { source, consumer, remote, bump, pin } = setup();
    pin(1);
    bump();
    pin(2, peer, remote.id);
    bump();
    const answers = [{ consumer, kind: "verify" as const, evidence: [ci] }, { consumer: remote.identifier, kind: "verify" as const, evidence: [ci] }];
    await expect(bulkAnswerSource(store, { source, answers }, "sam")).rejects.toMatchObject({
      code: "conflict", message: `${remote.identifier} was started at r2, review it on its own.`,
    });
    await expect(bulkAnswerSource(store, { source, expectedFrom: "r2", answers: [answers[0]!] }, "sam")).rejects.toThrow(/review it on its own/);
    expect(listVerdicts(store.db, { kinds: ["verify"] })).toEqual([]);
    const one = await bulkAnswerSource(store, { source, expectedFrom: "r1", answers: [answers[0]!] }, "sam");
    expect(one.results).toMatchObject([{ status: "recorded", verdict: { number: 3 } }]);
  });

  it("checks the revision before writing and tells a concurrent answer from a retry", async () => {
    const { source, consumer, remote, pin, bump } = setup();
    pin(1);
    pin(1, peer, remote.id);
    bump();
    const answers = [{ consumer, kind: "verify" as const, evidence: [ci] }, { consumer: remote.identifier, kind: "not_affected" as const, reason: "unused" }];
    await expect(bulkAnswerSource(store, { source, expected: "r1", answers }, "sam")).rejects.toMatchObject({
      code: "revision_conflict", message: "API moved to r2 while you were reviewing. Nothing was recorded.", detail: { currentRevision: { label: "r2" } },
    });
    expect(listVerdicts(store.db, { kinds: ["verify"] })).toEqual([]);
    const first = await bulkAnswerSource(store, { source, expected: "r2", answers }, "sam");
    expect(first.results.map(r => r.status)).toEqual(["recorded", "recorded"]);
    const retry = await bulkAnswerSource(store, { source, expected: "r2", answers }, "sam");
    expect(retry.results.map(r => r.status)).toEqual(["replayed", "replayed"]);
    const other = await bulkAnswerSource(store, { source, answers: [{ consumer, kind: "not_affected", reason: "unused" }] }, "claude");
    expect(other.results).toEqual([expect.objectContaining({ status: "already_decided", existing: first.results[0]!.verdict })]);
  });

  it("keeps follow-ups already filed when another consumer refuses, and a retry files the rest without duplicates", async () => {
    const { source, consumer, remote, pin, bump } = setup();
    pin(1);
    pin(1, peer, remote.id);
    bump();
    const title = "Adopt API r2";
    const blocking = peer.createIssue({ title });
    const answers = [{ consumer, kind: "follow_up" as const, title }, { consumer: remote.identifier, kind: "follow_up" as const, title }];
    const first = await bulkAnswerSource(store, { source, answers }, "sam");
    expect(first.results).toMatchObject([
      { status: "created", workspace: store.slug, issue: { title } },
      { status: "refused", workspace: peer.slug, error: { code: "duplicate", message: expect.stringContaining(blocking.identifier) } },
    ]);
    peer.updateIssue(blocking.id, { status: "done" });
    const retry = await bulkAnswerSource(store, { source, answers }, "sam");
    expect(retry.results).toMatchObject([
      { status: "replayed", issue: { id: first.results[0]!.issue!.id } },
      { status: "created", workspace: peer.slug, issue: { title, workspace: peer.slug } },
    ]);
    expect(issueCount(store, title)).toBe(1);
    expect(issueCount(peer, title)).toBe(2);
    expect(listVerdicts(peer.db, { kinds: ["follow_up"] })).toHaveLength(1);
  });

  it("closes the open source review task when an answer is recorded", async () => {
    const { source, consumer, local, identity, pin, bump } = setup();
    pin(1);
    bump();
    const review = store.createIssue({ title: "Review API r2 for Use schema", originKind: "source_review", originId: sourceReviewOriginId(local.id, identity) });
    const unrelated = store.createIssue({ title: "Another review", originKind: "source_review", originId: sourceReviewOriginId(review.id, identity) });
    await verifySource(store, { source, consumer, evidence: [ci] }, "sam");
    expect(store.categoryOf(store.getIssue(review.id).status)).toBe("done");
    expect(store.listComments(review.id).at(-1)?.body).toMatch(/Verified for .* at r2 by sam/);
    expect(store.categoryOf(store.getIssue(unrelated.id).status)).not.toBe("done");
  });
});

describe("withdrawal", () => {
  it("is a person-only retractable action that records the withdrawal and its event", async () => {
    const { source, consumer, local } = setup();
    const { verdict } = await verifySource(store, { source, consumer, evidence: [ci] }, "sam") as { verdict: { id: string } };
    expect(listRetractableActions()).toContainEqual({ kind: "source_verdict", label: "Withdraw a verdict", personOnly: true });
    const input = { source, consumer, supersedes: verdict.id, reason: "wrong build" };
    await expect(retractAction(store, "source_verdict", input, "claude")).rejects.toMatchObject({ code: "forbidden", message: "Only a person can withdraw a verdict." });
    await expect(answerSource(store, { ...input, kind: "withdraw" }, "claude")).rejects.toMatchObject({ code: "forbidden" });
    await expect(retractAction(store, "nothing", input, "sam", person)).rejects.toMatchObject({ code: "not_found" });
    const withdrawn = await retractAction(store, "source_verdict", input, "sam", person);
    expect(withdrawn).toMatchObject({ status: "recorded", verdict: { kind: "withdraw", supersedes: verdict.id } });
    expect(await retractAction(store, "source_verdict", input, "sam", person)).toMatchObject({ status: "replayed" });
    const events = store.listEvents(0, 500).filter(event => event.kind === "verdict_withdrawn");
    expect(events).toEqual([expect.objectContaining({ issueId: local.id, actor: "sam", payload: expect.objectContaining({
      supersedes: verdict.id, withdrawnKind: "verify", reason: "wrong build", via: "ui", actor: "sam", source: expect.objectContaining({ identifier: source }),
    }) })]);
  });
});

describe("checkpoints", () => {
  function goalWith(consumer: string) {
    const goal = store.createIssue({ title: "Release", kind: "milestone", acceptanceCriteria: ["Ship", "Docs"] });
    store.milestones().editCheckpoint(goal.id, { action: "add", checkpoint: 1, ticket: consumer }, "sam");
    return goal;
  }

  function goalRun(consumer: string) {
    const goal = goalWith(consumer);
    const ms = store.milestones();
    ms.addMember(goal.id, consumer, {}, "sam");
    const run = store.runs().start({ actor: "lee", scope: goal.identifier, gateOwner: "sam" });
    store.updateIssue(consumer, { status: "done" });
    ms.markCriterion(goal.id, 2, { verdict: "met", evidence: ["Docs published"] }, "sam");
    const mark = async () => ms.markCriterion(goal.id, 1, {
      verdict: "met", evidence: [ci], ...await checkpointRevisions(store, goal.id, 1),
    }, "sam");
    return { mark, next: () => store.runs().continue({ actor: "lee", run: run.id }) };
  }

  it.each(["manual", "paths"])("takes a goal check after a %s move even when the consumer is verified again", async kind => {
    const { source, consumer, bump } = setup();
    let move: () => void = bump;
    if (kind === "paths") {
      const { repository, git, commit } = gitRepository();
      const change = (text: string) => {
        writeFileSync(join(home, "schema.json"), text);
        git("add", "schema.json");
        commit(text);
      };
      change("first");
      editSource(store, source, { action: "set", definition: { kind, repository, paths: ["schema.json"], name: "API" } }, "sam");
      move = () => change("second");
    }
    const { mark, next } = goalRun(consumer);
    expect((await mark()).goal.met).toBe(true);
    move();
    expect(await verifySource(store, { source, consumer, evidence: [ci] }, "sam")).toMatchObject({ verdict: { number: 2 } });
    forgetRevisions();
    await primeStanding([store]);
    const check = next();
    expect(check).toMatchObject({ action: "take", title: "Goal check: Release", goal: { met: false } });
    if (check.action !== "take") throw new Error("Expected a goal check");
    expect(check.goal?.criteria[0]).toMatchObject({ verdict: "unknown", toReverify: true });
    expect(store.getIssue(check.ref).labels).toContain("goal-check");
    expect((await mark()).goal.criteria[0]).not.toHaveProperty("toReverify");
    store.updateIssue(check.ref, { status: "done" }, "lee");
    expect(next()).toMatchObject({ action: "stop", reason: "goal_met", goal: { met: true } });
  });

  it("stops a goal run with a met checkpoint when only an unreleased draft follows the tag", async () => {
    const { source, consumer } = setup();
    const { git, commit } = taggedSource(source);
    git("tag", "v1.20");
    const { mark, next } = goalRun(consumer);
    const marked = await mark();
    expect(heldMarks(store.db, marked.milestone.id).get(1)?.revisions).toMatchObject([{ tag: "v1.20" }]);
    commit("unreleased work");
    forgetRevisions();
    await primeStanding([store]);
    expect(standingFromMemory(store, { consumers: "local" }).edges[0]?.now).toMatchObject({ state: "may_be_behind", draft: { count: 1 } });
    expect(next()).toMatchObject({ action: "stop", reason: "goal_met", goal: { met: true } });
  });

  it("ignores malformed checkpoint revision rows while priming standing", async () => {
    const { consumer } = setup();
    const goal = goalWith(consumer);
    store.milestones().markCriterion(goal.id, 1, { verdict: "met", evidence: [ci] }, "sam");
    store.db.prepare("UPDATE milestone_criterion_marks SET revisions = ? WHERE milestone_id = ? AND position = 1")
      .run("{not-json", goal.id);
    await expect(primeStanding([store])).resolves.toBeUndefined();
    store.db.prepare("UPDATE milestone_criterion_marks SET revisions = ? WHERE milestone_id = ? AND position = 1")
      .run("null", goal.id);
    await expect(primeStanding([store])).resolves.toBeUndefined();
  });

  it("snapshots linked revisions on met, lapses to To re-verify on a confirmed move, and re-verifying clears it", () => {
    const { consumer, producer, bump } = setup();
    const goal = goalWith(consumer);
    const ms = store.milestones();
    ms.markCriterion(goal.id, 1, { verdict: "met", evidence: [ci] }, "sam");
    ms.markCriterion(goal.id, 2, { verdict: "met", evidence: ["docs published"] }, "sam");
    expect(heldMarks(store.db, goal.id).get(1)?.revisions).toMatchObject([{ sourceIssueId: producer.id, number: 1 }]);
    expect(ms.criteriaCheck(goal.id)).toMatchObject({ met: true, counts: { met: 2 } });
    bump();
    const lapsed = ms.criteriaCheck(goal.id);
    expect(lapsed.criteria[0]).toMatchObject({ marked: "met", verdict: "unknown", toReverify: true, why: "source moved r1→r2 after this was met" });
    expect(lapsed).toMatchObject({ met: false, counts: { met: 1, unknown: 1 } });
    expect(evaluateCoordinationFlowGate(store, goal.id, "checkpoints-met")).toMatchObject({
      passed: false, blocking: [{ position: 1, state: "To re-verify" }],
    });
    ms.markCriterion(goal.id, 1, { verdict: "met", evidence: [ci] }, "sam");
    expect(heldMarks(store.db, goal.id).get(1)?.revisions).toMatchObject([{ number: 2 }]);
    const again = ms.criteriaCheck(goal.id);
    expect(again.criteria[0]).toMatchObject({ verdict: "met" });
    expect(again.criteria[0]).not.toHaveProperty("toReverify");
    expect(again.met).toBe(true);
  });

  it("reopens a met checkpoint only with a reason", () => {
    const { consumer } = setup();
    const goal = goalWith(consumer);
    const ms = store.milestones();
    ms.markCriterion(goal.id, 1, { verdict: "met", evidence: [ci] }, "sam");
    expect(() => ms.markCriterion(goal.id, 1, { verdict: "unmet" }, "sam")).toThrow(/Say why checkpoint 1/);
    const reopened = ms.markCriterion(goal.id, 1, { verdict: "unmet", note: "the build was flaky" }, "sam");
    expect(reopened.goal.criteria[0]).toMatchObject({ verdict: "unmet", note: "the build was flaky" });
    expect(ms.markCriterion(goal.id, 2, { verdict: "unmet" }, "sam").goal.criteria[1]).toMatchObject({ verdict: "unmet" });
  });

  it("keeps a checkpoint met past an unreleased draft and lapses it once the release is tagged", async () => {
    const { source, consumer, producer, identity } = setup();
    const { git, commit } = taggedSource(source);
    git("tag", "v1.20");
    const goal = goalWith(consumer);
    const ms = store.milestones();
    const head = git("rev-parse", "HEAD");
    ms.markCriterion(goal.id, 1, { verdict: "met", evidence: [ci], revisions: [{
      sourceRepositoryId: identity.repositoryId, sourceIssueId: producer.id, sourceIdentifier: source, commit: head, digest: null, number: null, tag: "v1.20",
    }] }, "sam");
    commit("unreleased work");
    const draft = await checkCoordinationFlowGates(store, goal.id, ["checkpoints-met"]);
    expect(ms.criteriaCheck(goal.id).criteria[0]).toMatchObject({ verdict: "met" });
    expect(draft.results[0]!.blocking.map(b => b.position)).toEqual([2]);
    git("tag", "v1.21");
    const released = await checkCoordinationFlowGates(store, goal.id, ["checkpoints-met"]);
    expect(ms.criteriaCheck(goal.id).criteria[0]).toMatchObject({ verdict: "unknown", toReverify: true, why: "source moved v1.20→v1.21 after this was met" });
    expect(released.results[0]!.blocking).toContainEqual(expect.objectContaining({ position: 1, state: "To re-verify" }));
  });

  it("accepts workspace-qualified ticket evidence: done is met, open waits, absent is unknown here", () => {
    setup();
    const goal = store.createIssue({ title: "Standard", kind: "milestone", acceptanceCriteria: ["Conformance"] });
    const remote = peer.createIssue({ title: "Conformance suite" });
    const ms = store.milestones();
    expect(() => ms.markCriterion(goal.id, 1, { verdict: "met", evidence: [`${store.slug}:${remote.identifier}`] }, "sam")).toThrow(/is not in client/);
    const marked = ms.markCriterion(goal.id, 1, { verdict: "met", evidence: [`${peer.slug}:${remote.identifier}`] }, "sam");
    expect(heldMarks(store.db, goal.id).get(1)).toMatchObject({ evidence: [remote.identifier], tickets: [{ issueId: remote.id }] });
    expect(marked.goal.criteria[0]).toMatchObject({ verdict: "unknown", waitingOn: [remote.identifier],
      evidence: [{ holds: false, problem: expect.stringMatching(new RegExp(`^waits on ${remote.identifier}`)) }] });
    peer.updateIssue(remote.id, { status: "done" });
    expect(ms.criteriaCheck(goal.id)).toMatchObject({ met: true, criteria: [{ verdict: "met" }] });
    const hub = new DatabaseSync(join(home, "hub.db"));
    try { hub.prepare("UPDATE workspaces SET path = '' WHERE slug = ?").run(peer.slug); } finally { hub.close(); }
    expect(ms.criteriaCheck(goal.id).criteria[0]).toMatchObject({ verdict: "unknown",
      evidence: [{ holds: false, problem: `${remote.identifier} · Not on this computer, unknown here` }] });
  });
});

describe("flow gate blocks", () => {
  it("lists its blocks and refuses an unknown one", () => {
    expect(COORDINATION_FLOW_GATE_BLOCKS).toEqual(["sources-current", "verified-current", "checkpoints-met"]);
    const { consumer } = setup();
    expect(() => evaluateCoordinationFlowGates(store, consumer, ["sources-current", "nope" as never])).toThrow(/one of/);
  });

  it("reads Behind, follow-ups, verification, Not affected and withdrawal on a ticket", async () => {
    const { source, consumer, pin, bump } = setup();
    const gates = () => evaluateCoordinationFlowGates(store, consumer, ["sources-current", "verified-current"]);
    pin(1);
    expect(gates()).toMatchObject({ passed: false, results: [{ passed: true }, { passed: false, blocking: [{ state: "Not verified" }] }] });
    bump();
    expect(gates().results).toMatchObject([
      { block: "sources-current", passed: false, blocking: [{ ref: consumer, source: "API", state: "Behind", detail: "r1 → r2" }] },
      { block: "verified-current", passed: false, blocking: [{ state: "Behind" }] },
    ]);
    const filed = await answerSource(store, { source, consumer, kind: "follow_up" }, "sam") as { issue: { id: string; identifier: string } };
    expect(gates().results[0]).toMatchObject({ passed: false, blocking: [{ state: "Follow-up open", detail: expect.stringContaining(filed.issue.identifier) }] });
    store.updateIssue(filed.issue.id, { status: "done" });
    // An unverified done follow-up returns the consumer to Behind until verified.
    expect(gates().results).toMatchObject([
      { block: "sources-current", passed: false, blocking: [{ state: "Behind" }] },
      { block: "verified-current", passed: false, blocking: [{ state: "Behind" }] },
    ]);
    await verifySource(store, { source, consumer: filed.issue.id, evidence: [ci] }, "sam");
    expect(gates()).toMatchObject({ passed: true });
    bump();
    const { verdict } = await verifySource(store, { source, consumer, evidence: [ci] }, "sam") as { verdict: { id: string } };
    expect(gates()).toMatchObject({ passed: true });
    await answerSource(store, { source, consumer, kind: "withdraw", supersedes: verdict.id }, "sam", person);
    expect(gates().results[1]).toMatchObject({ passed: false, blocking: [{ state: "Behind" }] });
    await answerSource(store, { source, consumer, kind: "not_affected", reason: "unused" }, "lee");
    expect(gates()).toMatchObject({ passed: true });
  });

  it("does not let a draft fail sources-current, and checks a ticket's met and lapsed checkpoints", async () => {
    const { source, consumer, local, producer, identity, bump } = setup();
    const goal = store.createIssue({ title: "Release", kind: "milestone", acceptanceCriteria: ["Ship"] });
    store.milestones().editCheckpoint(goal.id, { action: "add", checkpoint: 1, ticket: consumer }, "sam");
    expect(evaluateCoordinationFlowGate(store, consumer, "checkpoints-met")).toMatchObject({ passed: false, blocking: [{ position: 1, state: "Open" }] });
    store.milestones().markCriterion(goal.id, 1, { verdict: "met", evidence: [ci] }, "sam");
    expect(evaluateCoordinationFlowGate(store, consumer, "checkpoints-met")).toMatchObject({ passed: true, reason: "Every checkpoint is met" });
    bump();
    expect(evaluateCoordinationFlowGate(store, consumer, "checkpoints-met")).toMatchObject({ passed: false, blocking: [{ position: 1, state: "To re-verify" }] });

    const { git, commit } = taggedSource(source);
    git("tag", "v1.20");
    recordVerdict(store, { consumer: local.id, source: identity, kind: "pin", tag: "v1.20", commit: git("rev-parse", "HEAD") }, "sam");
    commit("unreleased");
    const draft = await checkCoordinationFlowGates(store, consumer, ["sources-current"]);
    expect(draft).toMatchObject({ passed: true, results: [{ blocking: [] }] });
    git("tag", "v1.21");
    const released = await checkCoordinationFlowGates(store, consumer, ["sources-current"]);
    expect(released.results[0]).toMatchObject({ passed: false, blocking: [{ state: "Behind", detail: "v1.20 → v1.21" }] });
    expect(producer.id).toBeTruthy();
  });

  it("is read off git for a stage that asks it, and for no other", async () => {
    const { source, consumer, local, identity } = setup();
    const { git } = taggedSource(source);
    git("tag", "v1.20");
    recordVerdict(store, { consumer: local.id, source: identity, kind: "pin", tag: "v1.20", commit: git("rev-parse", "HEAD") }, "sam");
    const by = { actor: "sam", person: { via: "cli" } };
    const { flow } = writeFlows(store, { action: "duplicate", flow: "staple-default" }, by) as { flow: { id: string; revision: string } };
    const drafted = writeFlows(store, { action: "draft", flow: flow.id, stored: serializeFlow(gated()), baseRevision: flow.revision }, by) as { flow: { revision: string } };
    writeFlows(store, { action: "publish", flow: flow.id, note: "First", baseRevision: drafted.flow.revision, scope: "workspace" }, by);
    store.checkoutIssue(consumer, "bot");
    const sources = async () => (await checkStageGates(store, local.id))!.gates.find(({ gate }) => gate === "sources-current");
    expect(await sources()).toMatchObject({ state: "met" });
    git("-c", "user.name=Tester", "-c", "user.email=test@example.org", "commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "next");
    git("tag", "v1.21");
    expect(await sources()).toMatchObject({ state: "missing", message: `1 source is not current: ${consumer} (Behind). Settle each one.` });
  });

  it("passes with a note when coordination is off", () => {
    const { consumer } = setup();
    store.setSetting("labs.coordination", false, "sam", { via: "settings" });
    expect(evaluateCoordinationFlowGate(store, consumer, "sources-current")).toMatchObject({ passed: true, reason: "Coordination is off in this workspace" });
  });
});
