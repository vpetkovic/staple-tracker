import { execFileSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { updateConfig } from "../src/config/file.js";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { reconcileSourceReviewTasks } from "../src/core/coordination/review-tasks.js";
import { answerSource, assertCloseBehindReason, bulkAnswerSource, verifySource } from "../src/core/coordination/verify.js";
import { writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { recordOutcome } from "../src/core/flow-outcomes.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { heldMarks } from "../src/core/milestone-marks.js";
import { bumpSource, editSource } from "../src/core/sources.js";
import { listVerdicts, recordVerdict } from "../src/core/source-verdicts.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer } from "../src/ui/server.js";
import { runCliAsync, startMcpClient } from "./fixtures/contract-support.js";
import { buildAndReview, path, stage } from "./flow-fixtures.js";

let home: string;
const workspace = (slug: string) => {
  const { store } = initWorkspace({ global: true, slug });
  store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  return store;
};
let store: ReturnType<typeof workspace>;
let peer: typeof store;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "verify-source-"));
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
  const behind = () => {
    recordVerdict(store, { consumer: local.id, source: identity, kind: "pin", number: 1 }, "lee");
    bump();
  };
  return { producer, source, local, consumer: local.identifier, remote, bump, behind };
}
const cli = (...args: string[]) => runCliAsync([...args, "--ws", store.slug, "--json"], { STAPLE_HOME: home, STAPLE_AGENT: "sam" });
const ci = "https://ci.example.org/run/23";

it("verifies one or several CLI refs with CI, portable tickets, file and note evidence", async () => {
  const { source, consumer, remote, bump } = setup();
  const file = store.attachFile(consumer, { filename: "result.txt", bytes: Buffer.from("passed") });
  const evidence = [ci, consumer, remote.identifier, "attachment:" + file.id, "checked by hand"];
  const one = await cli("verify", consumer, "--source", source, "--expected", "r1", "--note", "green",
    ...evidence.flatMap(value => ["--evidence", value]));
  expect(one.status, one.stderr).toBe(0);
  expect(JSON.parse(one.stdout)).toMatchObject({ status: "recorded", verdict: { actor: "sam", evidence, reason: "green", number: 1 } });
  bump();
  const many = await cli("verify", consumer, remote.identifier, "--source", "client:" + source, "--evidence", ci);
  expect(JSON.parse(many.stdout)).toMatchObject({ results: [{ status: "recorded" }, { status: "recorded", workspace: peer.slug }] });
  expect(listVerdicts(peer.db)).toMatchObject([{ number: 2, evidence: [ci] }]);
  bump();
  expect((await cli("verify", consumer, "--source", source, "--not-affected", "-m", "unused")).status).toBe(0);
  expect(listVerdicts(store.db).at(-1)).toMatchObject({ kind: "not_affected", reason: "unused" });
});

it("refuses closing behind via done and update, then records the reason in the closing transaction", async () => {
  const { consumer, behind } = setup();
  behind();
  expect((await cli("done", consumer)).status).toBe(4);
  expect((await cli("update", consumer, "--status", "done")).status).toBe(4);
  expect((await cli("status", consumer, "done")).status).toBe(4);
  expect((await cli("done", consumer, "--behind-reason", "rolled back")).status).toBe(0);
  expect(store.getIssue(consumer).status).toBe("done");
  expect(store.listEvents(0, 100)).toContainEqual(expect.objectContaining({
    kind: "closed_behind_source", payload: { reason: "rolled back", sources: [expect.stringContaining("API")] },
  }));
});

it("exposes both decisions, CAS and the close guard over MCP without changing get_task", async () => {
  const { source, consumer, remote, behind, bump } = setup();
  behind();
  const mcp = await startMcpClient({ home, cwd: home, agent: "sam" });
  try {
    const task = { ws: store.slug, ref: consumer };
    const update = { ...task, status: "done" };
    expect((await mcp.call("update_task", update)).isError).toBe(true);
    expect((await mcp.call("update_task", { ...update, behind_reason: "shipping early" })).structuredContent?.status).toBe("done");
    expect((await mcp.call("verify_source", { ...task, source, evidence: [ci], expected: "r1" })).isError).toBe(true);
    expect((await mcp.call("verify_source", { ...task, source, evidence: [ci] })).structuredContent).toMatchObject({ status: "recorded" });
    bump();
    const result = await mcp.call("verify_source", { ws: store.slug, refs: [consumer, remote.identifier], source, kind: "not_affected", reason: "unused" });
    expect(result.structuredContent).toMatchObject({ results: [{ status: "recorded" }, { status: "recorded" }] });
    expect(store.getIssue(consumer).status).toBe("done");
    const singleBatch = await mcp.call("verify_source", { ws: store.slug, source, refs: [consumer], kind: "not_affected", reason: "unused" });
    expect(singleBatch.structuredContent).toMatchObject({ results: [{ status: "replayed" }] });
    expect((await mcp.call("verify_source", { ...task, source, refs: [consumer], evidence: [ci] })).isError).toBe(true);
  } finally { await mcp.close(); }
});

async function http() {
  const ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  const origin = "http://127.0.0.1:" + (ui.server.address() as AddressInfo).port;
  return { close: () => ui.close(), post: (path: string, body: object) => fetch(origin + "/api/" + path, {
    method: "POST", headers: { "content-type": "application/json", "x-staple-token": ui.token },
    body: JSON.stringify({ ws: store.slug, ...body }),
  }) };
}

it("guards the existing status action and both aliases, answers in bulk and supports person withdrawal", async () => {
  const { behind, source, consumer, remote } = setup();
  behind();
  const { post, close } = await http();
  try {
    for (const path of ["action", "issue/status", "issue/update"]) {
      expect((await post(path, { type: "status", ref: consumer, status: "done" })).status).toBe(409);
    }
    const answer = { consumer, source, evidence: [ci] };
    const stale = await post("sources/verify", { ...answer, expected: "r1" });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "revision_conflict", detail: { currentRevision: { label: "r2" } } });
    const invalid = await post("sources/answer", { source, consumer, kind: "not_affected" });
    expect(await invalid.json()).toMatchObject({ code: "validation" });
    const result = await post("sources/verify", answer);
    expect(result.status).toBe(200);
    const { verdict } = await result.json() as { verdict: { id: string } };
    const batch = await post("sources/answer", { source, to: "r2", answers: [
      { consumer, verdict: "verify", evidence: [ci] }, { consumer: remote.identifier, kind: "not_affected", reason: "unused" },
    ] });
    expect(await batch.json()).toMatchObject({ results: [{ status: "replayed" }, { status: "recorded" }] });
    const withdraw = await post("sources/answer", { source, consumer, kind: "withdraw", supersedes: verdict.id });
    expect(await withdraw.json()).toMatchObject({ status: "recorded", verdict: { kind: "withdraw" } });
    expect((await post("issue/status", { ref: consumer, status: "done" })).status).toBe(409);
    expect((await post("issue/update", { ref: consumer, status: "done", behindReason: "accepted", title: "Shipped" })).status).toBe(200);
    expect(store.getIssue(consumer)).toMatchObject({ title: "Shipped", status: "done" });
  } finally { close(); }
});

it("snapshots unique sources behind local and foreign Verified with links on met, preserving explicit revisions", async () => {
  const { producer, consumer, remote, bump } = setup();
  const goal = store.createIssue({ title: "Release", kind: "milestone", acceptanceCriteria: ["Ship", "Check"] });
  for (const ticket of [consumer, remote.identifier]) store.milestones().editCheckpoint(goal.id, { action: "add", checkpoint: 1, ticket }, "sam");
  const { post, close } = await http();
  try {
    const mark = { ref: goal.identifier, position: 1, verdict: "met", evidence: [ci] };
    const revisions = () => heldMarks(store.db, goal.id).get(1)?.revisions;
    expect((await post("milestone/criterion", mark)).status).toBe(200);
    const first = revisions();
    expect(first).toMatchObject([{ number: 1, sourceIssueId: producer.id }]);
    bump();
    await post("milestone/criterion", { ...mark, revisions: first });
    expect(revisions()).toEqual(first);
    await post("milestone/criterion", mark);
    expect(revisions()).toMatchObject([{ number: 2 }]);
    const another = peer.createIssue({ title: "Independent component" });
    editSource(peer, another.id, { action: "set", definition: { name: "Other", kind: "manual" } }, "sam");
    bumpSource(peer, another.id, "published", "sam");
    peer.relation("set", { consumer: remote.id, producer: another.id, type: "contract" });
    await post("milestone/criterion", mark);
    expect(revisions()).toHaveLength(2);
    expect(revisions()).toContainEqual(expect.objectContaining({ sourceIssueId: another.id, number: 1 }));
    expect((await post("milestone/criterion", { ...mark, revisions: [{}] })).status).toBe(409);
    await post("milestone/criterion", { ...mark, position: 2 });
    expect(heldMarks(store.db, goal.id).get(2)?.revisions ?? []).toEqual([]);
  } finally { close(); }
});

it("rejects invalid decisions before replay and validates the edge, consumer flag and file ownership", async () => {
  const { source, consumer, remote } = setup();
  const verify = (evidence?: string[]) => verifySource(store, { source, consumer, evidence }, "sam");
  await verify([ci]);
  for (const evidence of [undefined, [], [" "], [ci, ""], ["attachment:bad"], ["https://"], ["http://ci.example.org/1"]]) {
    await expect(verify(evidence)).rejects.toMatchObject({ code: "validation" });
  }
  const otherFile = peer.attachFile(remote.id, { filename: "report", bytes: Buffer.from("x") });
  await expect(verify(["attachment:" + otherFile.id])).rejects.toMatchObject({ code: "not_found" });
  for (const reason of [undefined, " ", "x".repeat(2001)]) {
    await expect(answerSource(store, { source, consumer, kind: "not_affected", reason }, "sam")).rejects.toMatchObject({ code: "validation" });
  }
  const missing = store.createIssue({ title: "Independent" });
  await expect(verifySource(store, { source, consumer: missing.id, evidence: [ci] }, "sam")).rejects.toThrow(/contract or may-affect/);
  store.setSetting("labs.coordination", false, "sam", { via: "settings" });
  await expect(verify([ci])).rejects.toMatchObject({ code: "feature_off" });
  expect(listVerdicts(store.db)).toHaveLength(1);
});

it("checks CAS before any write and keeps successful rows when a later workspace refuses", async () => {
  const { source, consumer, remote, bump } = setup();
  bump();
  const answers = [
    { consumer, kind: "verify" as const, evidence: [ci] },
    { consumer: remote.id, workspace: peer.slug, kind: "not_affected" as const, reason: "unused" },
    { consumer, kind: "not_affected" as const },
  ];
  const conflict = { code: "revision_conflict", detail: { currentRevision: { label: "r2" } },
    message: "API moved to r2 while you were reviewing. Nothing was recorded." };
  await expect(verifySource(store, { source, consumer, expected: 1, evidence: [ci] }, "sam")).rejects.toMatchObject(conflict);
  await expect(bulkAnswerSource(store, { source, expected: "r1", answers }, "sam")).rejects.toMatchObject(conflict);
  expect(listVerdicts(store.db)).toEqual([]);
  expect(listVerdicts(peer.db)).toEqual([]);
  const result = await bulkAnswerSource(store, { source, expected: "2", answers }, "sam");
  expect(result.results).toMatchObject([{ status: "recorded" }, { status: "recorded", workspace: peer.slug },
    { status: "refused", error: { code: "validation" } }]);
  expect(listVerdicts(peer.db)).toMatchObject([{ number: 2, reason: "unused" }]);
});

it("serializes concurrent answers, replays retries and never reopens a done consumer", async () => {
  const { source, consumer, remote } = setup();
  store.updateIssue(consumer, { status: "done" });
  const before = store.getIssue(consumer);
  const verify = () => verifySource(store, { source, consumer, evidence: [ci] }, "sam");
  const [first, second] = await Promise.all([verify(), verify()]);
  expect(first.status).toBe("recorded");
  const [verdict] = listVerdicts(store.db);
  expect(second).toEqual({ status: "replayed", verdict });
  await expect(answerSource(store, { source, consumer, kind: "not_affected", reason: "unused" }, "lee"))
    .resolves.toEqual({ status: "already_decided", existing: verdict });
  expect(listVerdicts(store.db)).toHaveLength(1);
  expect(store.getIssue(consumer)).toEqual(before);
  const withdraw = { source, consumer, kind: "withdraw" as const, supersedes: verdict!.id };
  await expect(answerSource(store, withdraw, "sam")).rejects.toMatchObject({ code: "forbidden" });
  for (const change of [{ consumer: remote.identifier }, { supersedes: randomUUID() }]) {
    await expect(answerSource(store, { ...withdraw, ...change }, "sam", { via: "ui" })).rejects.toMatchObject({ code: "not_found" });
  }
  await answerSource(store, withdraw, "sam", { via: "ui" });
  expect((await answerSource(store, withdraw, "sam", { via: "ui" })).status).toBe("replayed");
  expect((await verify()).status).toBe("recorded");
  expect(store.getIssue(consumer).status).toBe("done");
});

function taggedSource(source: string) {
  const repository = "github.com/team/api";
  const git = (...args: string[]) => execFileSync("git", args, { cwd: home, encoding: "utf8" }).trim();
  git("init", "-b", "main");
  git("-c", "user.name=Tester", "-c", "user.email=test@example.org", "commit", "--no-gpg-sign", "--allow-empty", "-m", "draft");
  updateConfig(home, { sources: { repositories: { [repository]: home } } });
  editSource(store, source, { action: "set", definition: { kind: "tags", repository, pattern: "v*", name: "API" } }, "sam");
  return git;
}

it("refuses both decisions before the first tag and verifies a released commit by tag or SHA", async () => {
  const { source, consumer } = setup();
  const git = taggedSource(source);
  const verify = (expected?: string) => verifySource(store, { source, consumer, expected, evidence: [ci] }, "sam");
  await expect(verify()).rejects.toThrow(/tagged release/);
  await expect(answerSource(store, { source, consumer, kind: "not_affected", reason: "unused" }, "sam")).rejects.toThrow(/tagged release/);
  git("tag", "v1.21");
  const commit = git("rev-parse", "HEAD");
  await expect(verify("v1.20")).rejects.toMatchObject({ code: "revision_conflict" });
  await expect(verify("v1.21")).resolves.toMatchObject({ status: "recorded", verdict: { tag: "v1.21", commit } });
  await expect(verify(commit)).resolves.toMatchObject({ status: "replayed" });
});

it("checks only confirmed active pins and lets either current answer clear the close guard", async () => {
  const { consumer, source, remote, behind, producer } = setup();
  behind();
  expect(() => store.updateIssue(consumer, { status: "done" })).toThrow(/API/);
  await expect(assertCloseBehindReason(store, consumer, " ")).rejects.toMatchObject({ code: "conflict" });
  await verifySource(store, { consumer, source, evidence: [ci] }, "sam");
  expect(store.updateIssue(consumer, { status: "done" }).status).toBe("done");
  recordVerdict(peer, { consumer: remote.id, kind: "pin", number: 1, source: {
    repositoryId: readStoredRepositoryId(store.db)!, issueId: producer.id, identifier: source,
  } }, "sam");
  await expect(assertCloseBehindReason(peer, remote.id)).rejects.toThrow(/API/);
  await answerSource(peer, { consumer: remote.id, source: "client:" + source, kind: "not_affected", reason: "unused" }, "lee");
  await expect(assertCloseBehindReason(peer, remote.id)).resolves.toBeUndefined();
});

it("rejects an in-flight manual bump before the first answer lands", async () => {
  const { source, consumer, bump } = setup();
  const result = bulkAnswerSource(store, { source, expected: "r1", answers: [{ consumer, kind: "verify", evidence: [ci] }] }, "sam");
  bump();
  await expect(result).rejects.toMatchObject({ code: "revision_conflict", detail: { currentRevision: { label: "r2" } } });
  expect(listVerdicts(store.db)).toEqual([]);
});

it("reports the resolved consumer workspace even on a refusal", async () => {
  const { source, remote } = setup();
  peer.setSetting("labs.coordination", false, "sam", { via: "settings" });
  const { results } = await bulkAnswerSource(store, { source, answers: [{ consumer: remote.identifier, kind: "verify", evidence: [ci] }] }, "sam");
  expect(results).toMatchObject([{ workspace: peer.slug, status: "refused", error: { code: "feature_off" } }]);
});

it("does not flag a current pin just because a verification predated the checkout", async () => {
  const { consumer, source, producer, bump } = setup();
  await verifySource(store, { source, consumer, evidence: [ci] }, "sam");
  bump();
  recordVerdict(store, { consumer, kind: "pin", number: 2, source: {
    repositoryId: readStoredRepositoryId(store.db)!, issueId: producer.id, identifier: source,
  } }, "sam");
  await expect(assertCloseBehindReason(store, consumer)).resolves.toBeUndefined();
  expect(store.updateIssue(consumer, { status: "done" }).status).toBe("done");
});

it("allows drafts, checks released drift outside SQLite and closes with a reason through HTTP", async () => {
  const { source, consumer, producer } = setup();
  const git = taggedSource(source);
  git("tag", "v1.20");
  recordVerdict(store, { consumer, kind: "pin", tag: "v1.20", commit: git("rev-parse", "HEAD"), source: {
    repositoryId: readStoredRepositoryId(store.db)!, issueId: producer.id, identifier: source,
  } }, "sam");
  git("-c", "user.name=Tester", "-c", "user.email=test@example.org", "commit", "--no-gpg-sign", "--allow-empty", "-m", "next");
  const running = channel("child_process");
  const transactions: boolean[] = [];
  const capture = () => { transactions.push(store.db.isTransaction); };
  running.subscribe(capture);
  try {
    await expect(assertCloseBehindReason(store, consumer)).resolves.toBeUndefined();
    git("tag", "v1.21");
    await expect(assertCloseBehindReason(store, consumer)).rejects.toThrow(/API/);
    expect(transactions.length).toBeGreaterThan(0);
    expect(transactions.every(held => !held)).toBe(true);
  } finally { running.unsubscribe(capture); }
  const { post, close } = await http();
  try {
    const body = { ref: consumer, status: "done" };
    expect((await post("issue/status", body)).status).toBe(409);
    expect((await post("issue/status", { ...body, behindReason: "deferred" })).status).toBe(200);
    expect(store.listEvents()).toContainEqual(expect.objectContaining({
      kind: "closed_behind_source", payload: { reason: "deferred", sources: ["API"] },
    }));
  } finally { close(); }
});

it("ignores a disconnected source and disabled coordination when deciding whether a reason is needed", async () => {
  const { consumer, source, behind } = setup();
  behind();
  store.setSetting("labs.coordination", false, "sam", { via: "settings" });
  await expect(assertCloseBehindReason(store, consumer)).resolves.toBeUndefined();
  store.setSetting("labs.coordination", true, "sam", { via: "settings" });
  store.relation("remove", { consumer, producer: source, type: "contract" });
  await expect(assertCloseBehindReason(store, consumer)).resolves.toBeUndefined();
  expect(store.updateIssue(consumer, { status: "done" }).status).toBe("done");
  expect(store.listEvents().some(e => e.kind === "closed_behind_source")).toBe(false);
});

describe("a ticket on a flow", () => {
  /** Build, held to a named branch, straight to the end; claimed and with its worklog. */
  function onFlow(ref: string): string {
    const person: FlowActor = { actor: "sam", person: { via: "cli" } };
    const write = (action: string, command: object): any => writeFlows(store, { action, ...command }, person);
    const flow: Flow = { ...buildAndReview, stages: [
      buildAndReview.stages[0]!, { ...stage("agent", "build", {}, [path("pass", "finished", { name: "done" })]), gates: [{ kind: "worklog-current", fields: {} }, { kind: "branch-set", fields: {} }] }, stage("end", "finished", {}, []),
    ] };
    const made = write("duplicate", { flow: "staple-default" }).flow;
    write("publish", { flow: made.id, baseRevision: write("draft", { flow: made.id, stored: serializeFlow(flow), baseRevision: made.revision }).flow.revision, note: "First", scope: "workspace" });
    store.checkoutIssue(ref, "sam");
    writeCheckpoint(store, ref, { done: "a", next: "b", filesTouched: "c" }, "sam");
    return ref;
  }

  it("is asked for its gates first, and why it is finished behind a source once they are met", async () => {
    const { consumer, behind } = setup();
    onFlow(consumer);
    behind();
    // Whatever surface it comes by: the gate is what it says, not the source it never got to.
    for (const args of [["done", consumer], ["flow", "record", consumer, "done"]]) expect((await cli(...args)).stderr).toMatch(/branch-set \(missing\)/);
    const { post, close } = await http();
    try {
      expect((await (await post("issue/status", { ref: consumer, status: "done", actor: "sam" })).json() as { message: string }).message).toMatch(/branch-set \(missing\)/);
    } finally { close(); }
    setTicketBranch(store, consumer, { branch: "feat/schema" }, "sam");
    await expect(recordOutcome(store, consumer, { outcome: "done" }, { actor: "sam" })).rejects.toMatchObject({ code: "conflict", message: expect.stringMatching(/API/) });
    expect(store.getIssue(consumer).status).toBe("in_progress");
    expect((await cli("flow", "record", consumer, "done", "-m", "rolled back")).status).toBe(0);
    expect(store.listEvents(0, 200).filter(({ kind }) => kind === "closed_behind_source").map(({ payload }) => payload)).toEqual([{ reason: "rolled back", sources: [expect.stringContaining("API")] }]);
  }, 60_000);

  it("takes the reason a status gives before the note beside it", async () => {
    const { consumer, behind } = setup();
    onFlow(consumer);
    setTicketBranch(store, consumer, { branch: "feat/schema" }, "sam");
    behind();
    expect((await cli("done", consumer, "--behind-reason", "accepted", "-m", "All of it")).status).toBe(0);
    expect(store.listEvents(0, 200).find(({ kind }) => kind === "closed_behind_source")!.payload).toMatchObject({ reason: "accepted" });
  }, 60_000);

  it("that asks for a source's answer is not closed by the answer, and is finished with it", async () => {
    const { source, consumer, producer } = setup();
    const git = taggedSource(source);
    git("tag", "v1.20");
    recordVerdict(store, { consumer, kind: "pin", tag: "v1.20", commit: git("rev-parse", "HEAD"), source: { repositoryId: readStoredRepositoryId(store.db)!, issueId: producer.id, identifier: source } }, "sam");
    git("-c", "user.name=Tester", "-c", "user.email=test@example.org", "commit", "--no-gpg-sign", "--allow-empty", "-m", "next");
    git("tag", "v1.21");
    const { created } = await reconcileSourceReviewTasks(store);
    expect(created).toHaveLength(1);
    const review = onFlow(created[0]!);
    setTicketBranch(store, review, { branch: "feat/schema" }, "sam");
    // Its source is in git, which a command that has read nothing yet cannot tell it is behind.
    expect((await cli("done", review)).stderr).toMatch(/before closing this review/);
    await verifySource(store, { consumer, source, evidence: [ci] }, "sam");
    expect(store.getIssue(review).status).toBe("in_progress");
    expect(store.listComments(review).at(-1)!.body).toMatch(/^Verified for .* by sam\.$/);
    expect((await cli("flow", "record", review, "done")).status).toBe(0);
    expect(store.getIssue(review).status).toBe("done");
  }, 60_000);
});
