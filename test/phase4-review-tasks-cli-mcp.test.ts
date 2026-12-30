import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { updateConfig } from "../src/config/file.js";
import { workspaceAttention } from "../src/core/attention.js";
import { markAnyCriterion, reconcileSourceReviewTasks, sourceReviewMeta } from "../src/core/coordination/review-tasks.js";
import { forgetRevisions, primeStanding } from "../src/core/coordination/standing.js";
import { answerSource, sourceReviewOriginId } from "../src/core/coordination/verify.js";
import { markCriterion } from "../src/core/criterion-marks.js";
import type { PeerReaders } from "../src/core/hub-read.js";
import { Hub } from "../src/core/hub.js";
import { moveIdentifier } from "../src/core/identifier-moves.js";
import { heldMarks } from "../src/core/milestone-marks.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { databaseFile } from "../src/core/run-attachment.js";
import { bumpSource, editSource } from "../src/core/sources.js";
import { runCli, runCliAsync, startMcpClient, type McpHarness } from "./fixtures/contract-support.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";
import { at, contract, sourceOf, standingHome, verify } from "./fixtures/standing-support.js";

let env: ReturnType<typeof standingHome>;
let sharedMcp: McpHarness;
let seq = 0;
let currentWs = "client";

beforeAll(async () => {
  env = standingHome();
  sharedMcp = await startMcpClient({ home: env.home, cwd: env.home, agent: "lee" });
}, 30_000);

afterAll(async () => {
  await sharedMcp?.close();
  env?.close();
});

beforeEach(() => {
  forgetRevisions();
  currentWs = `client-${++seq}`;
});

function setup(ws = currentWs) {
  const store = env.workspace(ws);
  const producer = store.createIssue({ title: "Schema" });
  const source = producer.identifier;
  editSource(store, source, { action: "agree", definition: { kind: "manual", name: "API" } }, "lee");
  const bump = () => bumpSource(store, source, "Schema change", "lee");
  bump();
  const ticket = store.createIssue({ title: "Build client" });
  contract(store, producer, ticket);
  const verdict = verify(store, ticket, sourceOf(store, producer), { number: 1 });
  return { store, producer, source, ticket, consumer: ticket.identifier, bump, verdict, ws };
}

it("coalesces one queued review, guards done, and resolves it without reopening the consumer", async () => {
  const { store, producer, source, ticket, consumer, bump } = setup();
  const feature = store.createIssue({ title: "Feature" });
  store.queue().enqueue(feature.id);
  store.updateIssue(consumer, { status: "done" });
  bump();
  await Promise.all([reconcileSourceReviewTasks(store), reconcileSourceReviewTasks(store)]);
  const row = store.queue().effectiveQueue().next!;
  const review = store.getIssue(row.issueId);
  expect(review).toMatchObject({ title: `Check ${consumer} against API r2`, originKind: "source_review",
    originId: sourceReviewOriginId(ticket.id, sourceOf(store, producer)) });
  expect(store.context(review.id).foundIn?.identifier).toBe(consumer);
  expect(() => store.updateIssue(review.id, { status: "done" })).toThrow(/answer/i);
  bump();
  await reconcileSourceReviewTasks(store);
  expect(store.queue().entries().map(r => r.issueId)).toEqual([review.id, feature.id]);
  store.queue().enqueue(feature.id, { at: 1 });
  expect(store.queue().effectiveQueue().next?.issueId).toBe(review.id);
  expect(store.getIssue(review.id).description).toContain("r1 → r3");
  expect(sourceReviewMeta(store, review)).toMatchObject({ consumerRef: consumer, sourceRef: source, toLabel: "r3" });
  await answerSource(store, { source, consumer, kind: "follow_up" }, "lee");
  expect(store.getIssue(review.id).status).toBe("done");
  expect(store.getIssue(consumer).status).toBe("done");
  await reconcileSourceReviewTasks(store);
  expect(store.queue().entries().map(r => r.issueId)).toEqual([feature.id]);
  expect(workspaceAttention(store).some(r => r.kind === "behind_source")).toBe(false);
});

it("routes the move to a live claimant on resume without creating another ticket", async () => {
  const { store, consumer, bump } = setup();
  store.queue().enqueue(consumer);
  const run = store.runs().start({ actor: "lee", scope: "queue" });
  const next = () => store.runs().continue({ actor: "lee", run: run.id });
  expect(next()).toMatchObject({ action: "take", ref: consumer });
  bump();
  await reconcileSourceReviewTasks(store);
  expect(store.queue().entries()).toHaveLength(1);
  expect(next()).toMatchObject({ action: "take", resumed: true,
    coordination: { guidanceLines: expect.arrayContaining([expect.stringMatching(/r1 → r2.*source_change.*answer_source/)]) } });
  const expected = store.agentContextCoordination(store.getIssue(consumer)).coordination?.guidanceLines;
  expect(expected?.join(" ")).toContain("r1 → r2");
  for (const [name, input] of [["get_task", { ref: consumer }], ["continue_run", { run_id: run.id }]] as const) {
    const result = await sharedMcp.call(name, { ws: currentWs, ...input });
    expect(result.structuredContent, JSON.stringify(result.content)).toMatchObject({ coordination: { guidanceLines: expected } });
  }
});

it("takes reviews through a milestone without adding them to its progress", async () => {
  const { store, consumer, bump } = setup();
  const goal = store.createIssue({ title: "Ship", kind: "milestone", acceptanceCriteria: ["Ready"] });
  store.milestones().addMember(goal.id, consumer, {}, "lee");
  const run = store.runs().start({ actor: "lee", scope: goal.identifier });
  store.updateIssue(consumer, { status: "done" });
  const progress = store.milestones().get(goal.id).progress;
  bump();
  await reconcileSourceReviewTasks(store);
  const review = store.queue().entries()[0]!;
  expect(store.runs().continue({ actor: "lee", run: run.id })).toMatchObject({ action: "take", ref: review.identifier });
  expect(store.milestones().get(goal.id).progress).toEqual(progress);
  store.milestones().addMember(goal.id, review.issueId, {}, "lee");
  expect(store.milestones().get(goal.id).progress).toEqual(progress);
});

function cli(...args: string[]) {
  const result = runCli([...args, "--ws", currentWs, "--json"], { STAPLE_HOME: env.home, STAPLE_AGENT: "lee" });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

async function cliAsync(...args: string[]) {
  const result = await runCliAsync([...args, "--ws", currentWs, "--json"], { STAPLE_HOME: env.home, STAPLE_AGENT: "lee" });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

async function warmMcp(name: string, args: object) {
  const result = await sharedMcp.call(name, { ws: currentWs, ...args });
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  return result.structuredContent;
}

async function coldMcp(name: string, args: object) {
  const mcp = await startMcpClient({ home: env.home, cwd: env.home, agent: "lee" });
  try {
    const result = await mcp.call(name, { ws: currentWs, ...args });
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    return result.structuredContent;
  } finally { await mcp.close(); }
}

function gitConsumer() {
  const { store, producer, source, ticket, consumer } = setup();
  const repo = env.repository(`schema-${seq}`);
  env.map(repo.name, repo.dir);
  const first = repo.commit("schema/a", "old");
  editSource(store, source, { action: "set", definition: { kind: "paths", repository: repo.name, name: "API", paths: ["schema"] } }, "lee");
  verify(store, ticket, sourceOf(store, producer), { number: 1, commit: first });
  return { store, producer, source, ticket, consumer, repo, first };
}

it.each(["CLI", "MCP"])("%s snapshots a Git checkpoint and checks it on cold milestone and goal run reads", async surface => {
  const { store, producer, ticket, consumer, repo, first } = gitConsumer();
  const goal = store.createIssue({ title: "Ship", kind: "milestone", acceptanceCriteria: ["Ready"] });
  const ref = goal.identifier;
  store.milestones().addMember(ref, consumer, {}, "lee");
  store.milestones().editCheckpoint(ref, { action: "add", checkpoint: 1, ticket: consumer }, "lee");
  const run = store.runs().start({ actor: "lee", scope: ref, gateOwner: "Sam" });
  store.updateIssue(consumer, { status: "done" });
  const isCli = surface === "CLI";
  const marked = isCli ? cli("milestone", "criterion", ref, "1", "--met", "--evidence", "tested")
    : await warmMcp("mark_milestone_criterion", { ref, position: 1, verdict: "met", evidence: ["tested"] });
  expect(marked).toMatchObject({ goal: { met: true } });
  expect(heldMarks(store.db, goal.id).get(1)?.revisions).toMatchObject([{ sourceIssueId: producer.id, number: 1, commit: first }]);
  const second = repo.commit("schema/a", "new");
  verify(store, ticket, sourceOf(store, producer), { number: 2, commit: second });
  const lapsed = { met: false, criteria: [{
    marked: "met", verdict: "unknown", why: "source moved r1→r2 after this was met", ...(isCli ? { toReverify: true } : {}),
  }] };
  if (isCli) {
    const [view, status] = await Promise.all([
      (() => cliAsync("milestone", "show", ref))(),
      (() => cliAsync("run", "status"))(),
    ]);
    expect(view).toMatchObject({ goal: lapsed });
    expect(status).toMatchObject({ runs: [{ goal: lapsed, decision: { stop: false } }] });
    expect(cli("run", "continue", "--run", run.id)).toMatchObject({ action: "take", title: "Goal check: Ship", goal: lapsed });
  } else {
    // Run the two read-only cold MCP probes in parallel, then reuse the now-warm get_milestone process
    // to verify update_milestone strips toReverify cleanly, and run continue_run on its own cold process.
    const milestoneAndUpdate = (async () => {
      const mcp = await startMcpClient({ home: env.home, cwd: env.home, agent: "lee" });
      try {
        const view = await mcp.call("get_milestone", { ws: currentWs, ref });
        expect(view.isError, JSON.stringify(view.content)).toBeFalsy();
        expect(view.structuredContent).toMatchObject({ goal: lapsed });
        const updated = await mcp.call("update_milestone", { ws: currentWs, ref, description: "Updated while lapsed" });
        expect(updated.isError, JSON.stringify(updated.content)).toBeFalsy();
        expect(updated.structuredContent).toMatchObject({ goal: lapsed });
      } finally { await mcp.close(); }
    })();
    const [status] = await Promise.all([
      (() => coldMcp("run_status", { run_id: run.id }))(),
      milestoneAndUpdate,
    ]);
    expect(status).toMatchObject({ runs: [{ goal: lapsed, decision: { stop: false } }] });
    const next = await coldMcp("continue_run", { run_id: run.id });
    expect(next).toMatchObject({ action: "take", title: "Goal check: Ship", goal: lapsed });
  }
}, 30000);

it.each(["CLI", "MCP"])("%s marks a milestone through the call every issue takes, with its sources read", async surface => {
  const { store, producer, ticket, consumer, repo, first } = gitConsumer();
  const goal = store.createIssue({ title: "Ship", kind: "milestone", acceptanceCriteria: ["Ready", "Announced"] });
  const ref = goal.identifier;
  store.milestones().editCheckpoint(ref, { action: "add", checkpoint: 1, ticket: consumer }, "lee");
  const mark = (position: number, verdict: string, cold: boolean, ...evidence: string[]) => surface === "CLI"
    ? cli("criteria", ref, "--mark", String(position), verdict, ...evidence.flatMap(value => ["--evidence", value]))
    : (cold ? coldMcp : warmMcp)("mark_criterion", { ref, position, verdict, evidence });
  expect(await mark(1, "met", false, "tested")).toMatchObject({ criteriaMarks: { counts: { met: 1 } } });
  expect(heldMarks(store.db, goal.id).get(1)?.revisions).toMatchObject([{ sourceIssueId: producer.id, number: 1, commit: first }]);
  const second = repo.commit("schema/a", "new");
  verify(store, ticket, sourceOf(store, producer), { number: 2, commit: second });
  // A cold process weighs the other checkpoint against its moved source in the same answer.
  expect(await mark(2, "unmet", true)).toMatchObject({ criteriaMarks: { counts: { met: 0, unmet: 1, unknown: 1 }, criteria: [{ marked: "met", verdict: "unknown", toReverify: true }, {}] } });
}, 30000);

it("refuses a milestone mark whose checkpoint changed while its sources were read, and a bad one before reading any", async () => {
  const { store } = setup();
  const goal = store.createIssue({ title: "Ship", kind: "milestone", acceptanceCriteria: ["Ready", "Announced"] });
  const flag = vi.spyOn(store, "labFlagState");
  await expect(markAnyCriterion(store, goal.id, 1, { verdict: "maybe" as never }, "lee")).rejects.toMatchObject({ code: "validation" });
  expect(flag).not.toHaveBeenCalled();
  flag.mockRestore();

  const { writeTarget } = store;
  let calls = 0;
  // The second lookup is the one that reads the checkpoint's sources; the edit lands just after it.
  store.writeTarget = (ref) => {
    if ((calls += 1) === 2) queueMicrotask(() => store.updateIssue(goal.id, { removeCriteria: [1] }, "kim"));
    return writeTarget.call(store, ref);
  };
  await expect(markAnyCriterion(store, goal.id, 1, { verdict: "met", evidence: ["tested"] }, "lee")).rejects.toMatchObject({ code: "revision_conflict" });
  expect(heldMarks(store.db, goal.id).size).toBe(0);
});

it("weighs a ticket cited from another workspace, follows its new number, and opens nothing a server already holds", () => {
  const { store } = setup();
  const lib = env.workspace(`library-${seq}`);
  const cited = lib.createIssue({ title: "Bindings" });
  const ticket = store.createIssue({ title: "Client", acceptanceCriteria: ["Bindings published"] });
  const read = (readers?: PeerReaders) => store.context(ticket.id, { readers }).criteriaMarks!.criteria[0]!;
  markCriterion(store, ticket.id, 1, { verdict: "met", evidence: [cited.identifier] }, "lee");
  expect(heldMarks(store.db, ticket.id).get(1)?.tickets).toEqual([{ repositoryId: readStoredRepositoryId(lib.db), issueId: cited.id, identifier: cited.identifier }]);
  expect(read()).toMatchObject({ verdict: "unknown", marked: "met", why: expect.stringContaining(`waits on ${cited.identifier}`) });

  const number = cited.identifier;
  moveIdentifier(lib.db, cited.id, "LIB-40");
  moveIdentifier(lib.db, lib.createIssue({ title: "Took the number" }).id, number);
  lib.updateIssue(cited.id, { status: "done" }, "kim");
  expect(read()).toMatchObject({ verdict: "met", evidence: [{ ref: "LIB-40", holds: true }] });

  const hub = Hub.open();
  const close = vi.spyOn(DatabaseSync.prototype, "close");
  try {
    expect(read({ borrowedHub: hub.db, openByPath: new Map([[databaseFile(lib.db)!, lib.db]]) }).verdict).toBe("met");
    expect(close).not.toHaveBeenCalled();
    read();
    expect(close).toHaveBeenCalled();
  } finally {
    close.mockRestore();
    hub.db.close();
  }
});

it("primes a linked consumer in another workspace for a checkpoint without a saved revision", async () => {
  const { consumer, repo } = gitConsumer();
  const owner = env.workspace(`release-${seq}`);
  const goal = owner.createIssue({ title: "Ship", kind: "milestone", acceptanceCriteria: ["Ready"] });
  const ms = owner.milestones();
  ms.editCheckpoint(goal.id, { action: "add", checkpoint: 1, ticket: consumer }, "lee");
  ms.markCriterion(goal.id, 1, { verdict: "met", evidence: ["tested"], revisions: [] }, "lee");
  repo.commit("schema/a", "new", at(1));
  forgetRevisions();
  await primeStanding([owner]);
  expect(ms.criteriaCheck(goal.id).criteria[0]).toMatchObject({ verdict: "unknown", toReverify: true });
});

it("narrows a git change over CLI and MCP, then retires the review when its scope is spared", async () => {
  const { store, source, consumer, repo } = gitConsumer();
  repo.commit("schema/a", "new");
  repo.commit("schema/b", "other");
  cli("relate", consumer, source, "--type", "contract", "--watches", "schema/a", "--watches", "schema/c");
  expect(cli("relate", "scope", consumer, source, "--clear-watches").scope).toBeNull();
  cli("relate", "scope", consumer, source, "--watches", "schema/a,schema/c");
  const change = cli("source", "change", source, "--for", consumer);
  expect(change).toMatchObject({ totalFiles: 2, matchedCount: 1, files: [{ path: "schema/a" }] });
  expect(cli("source", "change", source, "--for", consumer, "--all").files).toHaveLength(2);
  await reconcileSourceReviewTasks(store);
  const review = store.queue().entries()[0]!;
  expect(review).toMatchObject({ originKind: "source_review", review: { matched: 1, total: 2 } });
  expect(workspaceAttention(store).find(r => r.kind === "behind_source")?.children?.[0]?.matchSummary).toBe("1 of 2 changed files match");
  const call = (name: string, args = {}) => sharedMcp.call(name, { ws: currentWs, ...args });
  expect((await call("source_change", { source, for: [consumer] })).structuredContent).toMatchObject({ matchedCount: 1 });
  expect((await call("get_task", { ref: review.identifier })).structuredContent).toMatchObject({
    coordination: { guidanceLines: [expect.stringMatching(/schema\/a.*verify.*follow_up.*not_affected/)] },
  });
  expect((await call("relate", { action: "scope", producer: source, consumer, scope: ["schema/c"] })).isError).toBeFalsy();
  expect((await call("reconcile_reviews")).isError).toBeFalsy();
  expect(store.queue().entries()).toHaveLength(0);
  expect(store.isResolvedStatus(store.getIssue(review.issueId).status)).toBe(true);
  cli("relate", "scope", consumer, source, "--watches", "schema/a");
  await reconcileSourceReviewTasks(store);
  const fresh = store.queue().entries()[0]!;
  expect(cli("verify", consumer, "--source", source, "--evidence", "tested").status).toBe("recorded");
  expect(store.getIssue(fresh.issueId).status).toBe("done");
}, 30000);

it("selects a review in the consumer workspace for a milestone that references it from elsewhere", async () => {
  const { store, consumer, bump } = setup();
  const owner = env.workspace(`release-${seq}`);
  const goal = owner.createIssue({ title: "Release", kind: "milestone" });
  owner.milestones().addMember(goal.id, consumer, { reference: true }, "lee");
  store.updateIssue(consumer, { status: "done" });
  bump();
  await reconcileSourceReviewTasks(store);
  const run = store.runs().start({ actor: "lee", scope: goal.identifier });
  expect(store.runs().continue({ actor: "lee", run: run.id })).toMatchObject({
    action: "take", ref: store.queue().entries()[0]!.identifier,
  });
});

it.each(["STAPLE_AGENT", "--agent"])("refuses withdrawal with %s even when given a person's name", flag => {
  const { store, source, consumer, verdict } = setup();
  const args = ["verdict", "withdraw", consumer, "--source", source, "--verdict", verdict.id, "--person", "Sam", "--ws", currentWs, "--json"];
  const result = flag === "--agent" ? runCli(["--agent", "lee", ...args], { STAPLE_HOME: env.home })
    : runCli(args, { STAPLE_HOME: env.home, STAPLE_AGENT: "lee" });
  expect(result.status).not.toBe(0);
  expect(JSON.parse(result.stderr)).toMatchObject({ code: "forbidden", message: expect.stringContaining("Unset STAPLE_AGENT") });
  expect(store.listEvents(0, 500).some(event => event.kind === "verdict_withdrawn")).toBe(false);
});

it("requires a person to withdraw a verdict and attributes the withdrawal to the named person", () => {
  const { store, source, consumer, verdict } = setup();
  const args = ["verdict", "withdraw", consumer, "--source", source, "--verdict", verdict.id, "--ws", currentWs, "--json"];
  const refused = runCli(args, { STAPLE_HOME: env.home });
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).toContain("--person");
  const misplaced = runCli([...args, "extra", "--person"], { STAPLE_HOME: env.home });
  expect(misplaced.status).not.toBe(0);
  expect(store.listEvents(0, 500).some(event => event.kind === "verdict_withdrawn")).toBe(false);
  const result = runCli([...args, "--person", "Sam"], { STAPLE_HOME: env.home });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ status: "recorded", verdict: { actor: "Sam", supersedes: verdict.id } });
});

it("answers in bulk, withdraws only from CLI, and checks the gates on the same standing", async () => {
  const { store, producer, source, consumer, bump } = setup();
  const second = store.createIssue({ title: "Also uses API" });
  contract(store, producer, second);
  verify(store, second, sourceOf(store, producer), { number: 1 });
  bump();
  expect(cli("source", "reconcile").created).toHaveLength(2);
  expect(cli("gate", "check", consumer, "--blocks", "sources-current").passed).toBe(false);
  const call = (name: string, args: object) => sharedMcp.call(name, { ws: currentWs, ...args });
  const first = store.queue().effectiveQueue().next!;
  expect((await call("next_task", {})).structuredContent).toMatchObject({ next: { originKind: "source_review" } });
  expect((await call("checkout_task", { ref: first.identifier })).structuredContent).toMatchObject({
    coordination: { guidanceLines: [expect.stringContaining("answer_source")] },
  });
  const refs = [consumer, second.identifier];
  const answer = await call("answer_source", { source, refs, kind: "not_affected", reason: "No client change", expected: "r2" });
  expect(answer.structuredContent).toMatchObject({ results: [{ status: "recorded" }, { status: "recorded" }] });
  const verdict = JSON.parse(answer.content[0]!.text!).results[0].verdict.id;
  expect((await call("answer_source", { ref: consumer, source, kind: "withdraw", supersedes: verdict })).isError).toBe(true);
  expect((await call("check_flow_gate", { ref: consumer, blocks: ["sources-current"] })).structuredContent).toMatchObject({ passed: true });
  expect(store.queue().entries()).toHaveLength(0);
  const configPath = join(env.home, "config.json");
  const prevConfig = existsSync(configPath) ? readFileSync(configPath, "utf8") : null;
  updateConfig(env.home, { humanName: "Sam" });
  try {
    const withdrawal = runCli([
      "verdict", "withdraw", consumer, "--source", source, "--verdict", verdict, "--person", "--ws", currentWs, "--json",
    ], { STAPLE_HOME: env.home });
    expect(withdrawal.status, withdrawal.stderr).toBe(0);
    expect(JSON.parse(withdrawal.stdout))
      .toMatchObject({ status: "recorded", verdict: { actor: "Sam" } });
  } finally {
    if (prevConfig === null) rmSync(configPath, { force: true });
    else writeFileSync(configPath, prevConfig);
  }
  expect(cli("source", "reconcile").created).toHaveLength(1);
  expect(cli("verify", consumer, "--source", source, "--follow-up", "--title", "Adapt client", "--expected", "r2")).toMatchObject({
    status: "created", issue: { title: "Adapt client" },
  });
  expect(store.queue().entries()).toHaveLength(0);
}, 30000);

it("converges to a single queued task when two offline machines see the same move", async () => {
  const repositoryId = "5eed0000-0000-4000-8000-0000000001a3";
  const fleet = new Fleet(new FakeSyncServer({ repositoryId }), repositoryId);
  try {
    const a = fleet.machine("a");
    const store = a.store;
    store.setSetting("labs.coordination", true, "lee", { via: "settings" });
    const producer = store.createIssue({ title: "API" });
    editSource(store, producer.id, { action: "agree", definition: { name: "API", kind: "manual" } }, "lee");
    bumpSource(store, producer.id, "Added API", "lee");
    const ticket = store.createIssue({ title: "Client" });
    contract(store, producer, ticket);
    verify(store, ticket, sourceOf(store, producer), { number: 1 });
    bumpSource(store, producer.id, "Changed API", "lee");
    await a.sync();
    const b = fleet.machine("b");
    await b.sync();
    for (const machine of [a, b]) {
      machine.use();
      expect((await reconcileSourceReviewTasks(machine.store)).created).toHaveLength(1);
    }
    await a.sync();
    await b.sync();
    await a.sync();
    for (const machine of [a, b]) {
      machine.use();
      expect(machine.db.prepare("SELECT id FROM issues WHERE origin_kind = 'source_review'").all()).toHaveLength(1);
      expect(machine.store.queue().entries().map(row => row.issueId)).toEqual([store.queue().entries()[0]!.issueId]);
    }
  } finally { fleet.close(); }
});

it("does not prompt on an unreleased draft and cancels a stale review after unlinking", async () => {
  const { store, producer, ticket, source, consumer } = setup();
  const repo = env.repository("release");
  env.map(repo.name, repo.dir);
  const commit = repo.commit("schema", "first");
  repo.git(["tag", "v1.0"]);
  editSource(store, source, { action: "set", definition: { kind: "tags", name: "API", repository: repo.name, pattern: "v*" } }, "lee");
  verify(store, ticket, sourceOf(store, producer), { tag: "v1.0", commit });
  repo.commit("schema", "draft");
  expect((await reconcileSourceReviewTasks(store)).created).toEqual([]);
  repo.git(["tag", "v1.1"]);
  const { created } = await reconcileSourceReviewTasks(store);
  expect(created).toHaveLength(1);
  store.relation("remove", { type: "contract", consumer, producer: source });
  expect((await reconcileSourceReviewTasks(store)).closed).toEqual(created);
  expect(store.queue().entries()).toEqual([]);
});

it("keeps the queue payload and ordering plain with coordination off", async () => {
  const { store, bump } = setup();
  bump();
  await reconcileSourceReviewTasks(store);
  const feature = store.createIssue({ title: "Feature" });
  store.queue().enqueue(feature.id, { at: 1 });
  store.setSetting("labs.coordination", false, "lee", { via: "settings" });
  expect(store.queue().effectiveQueue().next?.issueId).toBe(feature.id);
  expect(store.queue().entries()[1]).not.toHaveProperty("originKind");
  await expect(reconcileSourceReviewTasks(store)).rejects.toMatchObject({ code: "feature_off" });
});
