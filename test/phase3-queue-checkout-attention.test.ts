import { existsSync, rmSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { attentionList, dismissAttention, workspaceAttention } from "../src/core/attention.js";
import { primeStanding } from "../src/core/coordination/standing.js";
import { bumpSource, editSource } from "../src/core/sources.js";
import { initWorkspace } from "../src/core/workspace.js";
import { contract, standingHome } from "./fixtures/standing-support.js";
import { runCliAsync, startMcpClient, toolPayload, type McpHarness } from "./fixtures/contract-support.js";

let env: ReturnType<typeof standingHome>;
let mcp: McpHarness | undefined;
beforeEach(() => { env = standingHome(); });
afterEach(async () => {
  await mcp?.close();
  mcp = undefined;
  env.close();
});

async function call(name: string, args: Record<string, unknown> = {}) {
  mcp ??= await startMcpClient({ home: env.home, cwd: env.home, agent: "bot" });
  const result = await mcp.call(name, { ws: "app", ...args });
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  return toolPayload(result);
}

function cli(...args: string[]) {
  return runCliAsync([...args, "--ws", "app"], { STAPLE_HOME: env.home, STAPLE_AGENT: "bot" });
}

it("two workers skip hard and contract holds in one milestone and take verified-with and may-affect work", async () => {
  const app = env.workspace("app");
  const lib = env.workspace("lib");
  const producer = lib.createIssue({ title: "Library" });
  const local = app.createIssue({ title: "Base" });
  const goal = app.createIssue({ title: "Ship", kind: "milestone", acceptanceCriteria: ["Works"] });
  const add = (title: string) => {
    const issue = app.createIssue({ title });
    app.milestones().addMember(goal.id, issue.id, {}, "vp");
    return issue;
  };
  const blocked = add("Local block"), remote = add("Remote block"), waiting = add("Contract");
  const verified = add("Verify"), advisory = add("Advisory");
  app.relation("set", { type: "blocks", producer: local.identifier, consumer: blocked.id });
  app.relation("set", { type: "blocks", producer: producer.identifier, consumer: remote.id });
  contract(app, producer, waiting);
  contract(app, producer, advisory, "may-affect");
  app.milestones().editCheckpoint(goal.id, { action: "add", checkpoint: 1, ticket: verified.identifier }, "vp");
  for (const [actor, issue] of [["one", verified], ["two", advisory]] as const) {
    expect(await call("next_task", { scope: goal.identifier, actor })).toMatchObject({
      next: { identifier: issue.identifier }, skipped: expect.arrayContaining([
        expect.objectContaining({ identifier: waiting.identifier, detail: expect.objectContaining({
          coordination: { waitsOnAgreement: [expect.objectContaining({ producerIdentifier: producer.identifier })] },
        }) }),
      ]),
    });
    app.checkoutIssue(issue.id, actor);
  }
  expect(app.queue().effectiveQueue({ scope: goal.id }).next).toBeNull();
  for (const issue of [blocked, remote, waiting]) expect(() => app.checkoutIssue(issue.id, "three")).toThrow();
});

it.each(["revoked", "cancelled"] as const)("shares speculative instructions and keeps the claim when a contract is %s", async state => {
  const app = env.workspace("app"), lib = env.workspace("lib");
  const producer = lib.createIssue({ title: "Library" });
  editSource(lib, producer.id, { action: "agree", definition: { kind: "manual", name: "SDK" } }, "vp");
  bumpSource(lib, producer.id, "First", "vp");
  const issue = app.createIssue({ title: "First" }), waiting = app.createIssue({ title: "Second" });
  app.queue().enqueue(issue.id);
  for (const consumer of [issue, waiting]) contract(app, producer, consumer);
  const ref = issue.identifier;
  const coordination = {
    speculative: [expect.objectContaining({ producerIdentifier: producer.identifier, revisionLabel: "r1" })],
    guidanceLines: ["You are working speculatively.\n" +
      `${ref} is built against SDK r1, which ${producer.identifier} has agreed and not finished. ` +
      `Do not treat ${producer.identifier} as done. If r1 changes you will be asked to check again.`],
  };
  expect(app.queue().view().effective[0]?.detail?.coordination?.speculative).toEqual(coordination.speculative);
  expect(await call("next_task")).toMatchObject({ next: { coordination } });
  expect(await call("checkout_task", { ref })).toMatchObject({ coordination });
  expect(await call("checkout_task", { ref })).toMatchObject({ coordination });
  expect(await call("get_task", { ref })).toMatchObject({ coordination });
  if (state === "revoked") editSource(lib, producer.id, { action: "revoke", reason: "API changed" }, "vp");
  else lib.updateIssue(producer.id, { status: "cancelled" });
  expect(await call("get_task", { ref })).toMatchObject({
    issue: { checkoutAgent: "bot" }, coordination: { agreementRevoked: [{ state }], guidanceLines: [expect.stringContaining("Your claim stays intact")] },
  });
  expect(app.queue().effectiveQueue().next).toBeNull();
  const inbox = () => workspaceAttention(app).filter(row => row.kind === "agreement_revoked");
  expect(inbox()).toMatchObject([{ detail: expect.stringContaining(`${ref} keeps its claim. ${waiting.identifier} waits again.`) }]);
  app.releaseIssue(issue.id, "bot");
  expect(inbox()).toEqual([]);
});

it("reports skipped predictions, warns on paths and requires an audited override under hold", async () => {
  const app = env.workspace("app");
  const first = app.createIssue({ title: "First", paths: ["src/**"] });
  app.checkoutIssue(first.id, "one");
  const issue = app.createIssue({ title: "Second" });
  const ref = issue.identifier;
  expect(await call("next_task")).toMatchObject({ next: { predictionSkipped: "no_declared_paths_or_branch" } });
  expect(await call("update_task", { ref, paths: ["src/a"] })).toMatchObject({ paths: ["src/a"] });
  const overlapWarnings = [{ files: ["src/a"], other: { identifier: first.identifier } }];
  expect(await call("next_task")).toMatchObject({
    next: { overlapWarnings, detail: { coordination: { overlap: { predicted: true, held: false, otherIssueId: first.id } } } },
  });
  expect(await call("checkout_task", { ref })).toMatchObject({ overlapWarnings });
  app.releaseIssue(issue.id, "bot");
  app.setSetting("queue.overlapPolicy", "hold");
  expect(app.queue().view()).toMatchObject({ overlapPolicy: "hold" });
  expect(app.queue().effectiveQueue().rows.find(row => row.issueId === issue.id)).toMatchObject({
    eligibility: "blocked", reason: `Held · overlaps ${first.identifier}`, detail: { coordination: { overlap: { held: true } } },
  });
  expect(JSON.stringify((await mcp!.call("checkout_task", { ws: "app", ref })).content)).toContain("overlap_hold");
  expect(await call("next_task")).toMatchObject({ next: null });
  const refused = await cli("checkout", ref, "--json");
  expect(refused.status).toBe(10);
  expect(JSON.parse(refused.stderr)).toMatchObject({ detail: { code: "overlap_hold", policy: "hold", overlaps: overlapWarnings } });
  expect(JSON.parse((await cli("checkout", ref, "--override", "-m", "pairing", "--json")).stdout)).toMatchObject({ overlapWarnings });
  expect(app.listEvents(0).filter(e => e.kind === "overlap_overridden")).toMatchObject([{ payload: { reason: "pairing" } }]);
});

it("reports late overlaps under hold, requests release on progress writes and defers until the other claim ends", async () => {
  const app = env.workspace("app");
  app.setSetting("queue.overlapPolicy", "hold");
  const a = app.createIssue({ title: "First", paths: ["a.ts"] });
  app.checkoutIssue(a.id, "one");
  const b = app.createIssue({ title: "Second" });
  const ref = b.identifier;
  expect(app.checkoutIssue(b.id, "bot")).toMatchObject({ predictionSkipped: "no_declared_paths_or_branch" });
  const overlapWarnings = [{ files: ["a.ts"] }];
  expect(await call("checkpoint", { ref, filesTouched: "a.ts" })).toMatchObject({ overlapWarnings });
  expect(workspaceAttention(app).find(row => row.kind === "overlap")).toMatchObject({ ref, label: "Overlap", detail: "a.ts" });
  const args = { ref, with: a.identifier, decision: "defer", files: ["a.ts"] };
  expect(JSON.stringify((await mcp!.call("overlap_decide", { ...args, ws: "app" })).content)).toContain("Only a person can decide an overlap.");
  await call("overlap_decide", { ...args, person: true });
  const feedback = { overlapWarnings, releaseRequested: { otherIdentifier: a.identifier } };
  expect(await call("set_branch", { ref, branch: "topic" })).toMatchObject(feedback);
  expect(app.queue().view().effective.find(row => row.issueId === b.id)).toMatchObject({
    eligibility: "claimed", detail: { coordination: { overlap: { predicted: false, held: false }, deferred: { otherIdentifier: a.identifier } } },
  });
  expect(JSON.parse((await cli("branch", ref, "branch-two", "--json")).stdout)).toMatchObject(feedback);
  for (const args of [["attempt", "heartbeat", ref], ["checkpoint", ref, "--files", "a.ts"], ["branch", ref, "branch-three"]]) {
    const result = await cli(...args);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Overlap with " + a.identifier);
    expect(result.stdout).toContain("asks you to release");
  }
  expect(await call("record_attempt_event", { ref, event: "heartbeat" })).toMatchObject(feedback);
  expect(await call("get_task", { ref })).toMatchObject({ coordination: { overlaps: overlapWarnings, releaseRequested: feedback.releaseRequested } });
  app.releaseIssue(b.id, "bot");
  app.setSetting("queue.overlapPolicy", "warn");
  expect(await call("next_task")).toMatchObject({ next: null, skipped: expect.arrayContaining([
    expect.objectContaining({ identifier: ref, reason: `Held · deferred for ${a.identifier}` }),
  ]) });
  expect(() => app.checkoutIssue(b.id, "bot")).toThrow(expect.objectContaining({ detail: expect.objectContaining({ reason: "overlap_deferred" }) }));
  expect(await call("checkout_task", { ref, override: true, override_reason: "paired handoff" })).toMatchObject({ overlapWarnings });
  expect(app.listEvents().filter(e => e.kind === "overlap_overridden")).toMatchObject([{ payload: { reason: "paired handoff" } }]);
  app.releaseIssue(b.id, "bot");
  app.releaseIssue(a.id, "one");
  expect(app.queue().effectiveQueue().rows.find(row => row.issueId === b.id)?.eligibility).toBe("eligible");
});

it("shows paths on CLI, suppresses a proceeded pair until its files change, and dismisses the new pair", async () => {
  const app = env.workspace("app");
  const a = app.createIssue({ title: "First", paths: ["src/**"] });
  app.checkoutIssue(a.id, "one");
  const result = await cli("create", "Second", "--paths", "src/a,b", "--paths", "c", "--json");
  expect(result.status, result.stderr).toBe(0);
  const ref = JSON.parse(result.stdout).identifier;
  expect((await cli("show", ref)).stdout).toContain("src/a, b, c");
  expect((await cli("next")).stdout).toContain("Overlap.");
  app.checkoutIssue(ref, "bot");
  const inbox = () => workspaceAttention(app).filter(row => row.kind === "overlap");
  expect((await cli("overlaps")).stdout).not.toMatch(/conflict/i);
  expect(inbox()).toMatchObject([{ ref, title: `${a.identifier} and ${ref} change the same file`, meta: { otherIssueId: a.id } }]);
  expect((await cli("overlap", "proceed", ref, "--with", a.identifier, "--files", "src/a", "--person")).status).toBe(0);
  expect(inbox()).toEqual([]);
  expect(await call("overlaps")).toMatchObject({ policy: "warn", overlaps: [], decisions: [{ decision: "proceed" }] });
  app.releaseIssue(ref, "bot");
  expect(app.queue().effectiveQueue().next?.overlapWarnings).toBeUndefined();
  expect(app.checkoutIssue(ref, "bot").overlapWarnings).toBeUndefined();
  expect((await cli("update", ref, "--paths", "src/a,src/b")).status).toBe(0);
  expect(inbox()).toMatchObject([{ detail: "src/a, src/b", dismissible: true }]);
  dismissAttention(app, inbox()[0]!.key, "vp");
  expect(inbox()).toEqual([]);
});

it("merges an observed pair once across workspaces sharing a repository", () => {
  const stores = ["app", "lib"].map(slug => {
    const repo = env.repository(slug);
    repo.git(["remote", "add", "origin", "https://github.com/team/common.git"]);
    return initWorkspace({ dir: repo.dir, slug }).store;
  });
  try {
    for (const store of stores) store.checkoutIssue(store.createIssue({ title: "Work", paths: ["a"] }).id, store.slug);
    const rows = attentionList(stores.map(store => ({ store, slug: store.slug }))).rows.filter(row => row.kind === "overlap");
    expect(rows).toMatchObject([{ group: expect.stringMatching(/^overlap:/), detail: "a" }]);
  } finally { for (const store of stores) store.db.close(); }
});

it("shows the foreign stream and its own queue state without dispatching it, including offline", async () => {
  const app = env.workspace("app");
  const { store: lib, dbPath } = initWorkspace({ global: true, slug: "lib" });
  const member = lib.createIssue({ title: "Member" });
  const goal = app.createIssue({ title: "Ship", kind: "milestone" });
  const local = app.createIssue({ title: "Local" });
  app.milestones().addMember(goal.id, local.id, {}, "vp");
  app.milestones().addMember(goal.id, member.identifier, {}, "vp");
  app.queue().enqueue(goal.id);
  app.checkoutIssue(local.id, "bot");
  const rows = () => app.queue().view().effective;
  try {
    expect(rows()).toMatchObject([
      { identifier: local.identifier, streamKey: expect.any(String), streamName: app.prefix },
      { identifier: member.identifier, streamKey: expect.any(String), streamName: lib.prefix, foreign: true, workspace: "lib", eligibility: "eligible" },
    ]);
    expect(await call("next_task", { scope: goal.identifier })).toMatchObject({ next: null });
    lib.checkoutIssue(member.id, "two");
    expect(rows()[1]).toMatchObject({ eligibility: "claimed" });
  } finally { lib.db.close(); }
  rmSync(dbPath);
  expect(rows()[1]).toMatchObject({ foreign: true, status: "not_here", eligibility: "unavailable" });
  expect(await call("list_queue")).toMatchObject({ effective: [{ streamName: "APP" }, { foreign: true, status: "not_here" }] });
});

it("holds both unreadable gates even when the last known contract was agreed", () => {
  const app = env.workspace("app");
  const { store: lib, dbPath } = initWorkspace({ global: true, slug: "lib" });
  lib.setSetting("labs.coordination", true, "vp", { via: "settings" });
  const producer = lib.createIssue({ title: "Ship" });
  editSource(lib, producer.id, { action: "agree", definition: { name: "SDK", kind: "manual" } }, "vp");
  const blocked = app.createIssue({ title: "Blocked" }), waiting = app.createIssue({ title: "Wait" });
  app.relation("set", { type: "blocks", producer: producer.identifier, consumer: blocked.id });
  contract(app, producer, waiting);
  lib.db.close();
  rmSync(dbPath);
  const result = app.queue().effectiveQueue();
  expect(result.next).toBeNull();
  expect(result.skipped.find(row => row.issueId === waiting.id)?.detail?.coordination?.waitsOnAgreement)
    .toMatchObject([{ state: "unavailable", missingWorkspace: "lib" }]);
  for (const issue of [blocked, waiting]) expect(() => app.checkoutIssue(issue.id, "bot")).toThrow();
});

it("uses a warm repository revision without running git from the queue", async () => {
  const repo = env.repository("sdk");
  const sha = repo.commit("src/sdk.ts", "export {}");
  env.map(repo.name, repo.dir);
  const app = env.workspace("app"), lib = env.workspace("lib");
  const producer = lib.createIssue({ title: "Library" });
  editSource(lib, producer.id, { action: "agree", definition: {
    name: "SDK", kind: "paths", repository: repo.name, paths: ["src"],
  } }, "vp");
  const candidate = app.createIssue({ title: "Consume", status: "todo" });
  contract(app, producer, candidate);
  const speculative = () => app.queue().effectiveQueue().next?.detail?.coordination?.speculative;
  expect(speculative()).toMatchObject([{ revisionLabel: null }]);
  await primeStanding([app]);
  const trace = process.env.GIT_TRACE;
  const path = process.env.GIT_TRACE = env.home + "/queue-git.log";
  try {
    expect(speculative()).toMatchObject([{ revisionLabel: "r1", commitSha: sha }]);
    expect(existsSync(path)).toBe(false);
  } finally {
    if (trace === undefined) delete process.env.GIT_TRACE;
    else process.env.GIT_TRACE = trace;
  }
});

it("links the Inbox action to a live run on either side of an overlap", async () => {
  const app = env.workspace("app");
  const epic = app.createIssue({ title: "Build", kind: "epic" });
  const first = app.createIssue({ title: "Child", parent: epic.id, paths: ["a.ts"] });
  const run = app.runs().start({ actor: "agent", scope: epic.id });
  app.runs().continue({ actor: "agent" });
  expect(app.getIssue(first.id).checkoutAgent).toBe("agent");
  expect(await call("create_task", { title: "Other", paths: ["a.ts"] })).toMatchObject({ paths: ["a.ts"] });
  const second = app.queue().effectiveQueue().next!;
  app.checkoutIssue(second.issueId, "bot");
  expect(workspaceAttention(app).find(row => row.kind === "overlap")).toMatchObject({
    action: { verb: "view_run" }, runId: run.id, meta: { issueId: second.issueId, otherIssueId: first.id, runId: run.id },
  });
});
