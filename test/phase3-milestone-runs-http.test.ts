/**
 * Phase 3 milestone runs (STA-802): a workspace's part of a milestone another workspace owns
 * (`milestone-ref` runs), waiting on other workspaces rather than ending, the owner-only goal
 * check, deferral and overlap holds at take time, the grouped view of every run on one
 * milestone, and the HTTP routes the web UI reads and writes them through.
 */
import { once } from "node:events";
import { rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import {
  listGroupedMilestoneRuns, pauseMilestoneRunGroup, repositoryOf, stopMilestoneRunGroup, type MilestoneRunStore,
} from "../src/core/coordination/milestone-runs.js";
import { listWorkspaceOverlaps, recordOverlapDecision } from "../src/core/coordination/overlap.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { databaseFile } from "../src/core/run-attachment.js";
import { buildBrief } from "../src/core/run-brief.js";
import { editSource } from "../src/core/sources.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { StapleError, type Issue } from "../src/core/types.js";
import { startUiServer } from "../src/ui/server.js";
import { contract, standingHome } from "./fixtures/standing-support.js";

let env: ReturnType<typeof standingHome>;
let ui: ReturnType<typeof startUiServer> | null = null;
beforeEach(() => {
  env = standingHome();
  updateConfig(env.home, { humanName: "Vlad" });
});
afterEach(() => {
  ui?.close();
  ui = null;
  env.close();
});

const SDK = { name: "SDK contract", kind: "manual" as const };

/** Make a workspace's database unreadable on this computer, as a clone that was moved away. */
function remove(store: WorkspaceStore) {
  const path = databaseFile(store.db)!;
  store.db.close();
  rmSync(path, { force: true });
}

/**
 * The owner `api` holds milestone M; `fds` holds two of its tickets by reference; `lib` holds an
 * agreed contract one of them is built against, so taking it is speculative.
 */
function world() {
  const api = env.workspace("api");
  const fds = env.workspace("fds");
  const lib = env.workspace("lib");
  const producer = lib.createIssue({ title: "Ship SDK" });
  editSource(lib, producer.id, { action: "agree", definition: SDK }, "sam");
  const t1 = fds.createIssue({ title: "Vocabulary schema" });
  const t2 = fds.createIssue({ title: "Vocabulary docs" });
  contract(fds, producer, t1);
  const milestone = api.createIssue({ title: "FDS v1.21 rollout", kind: "milestone", acceptanceCriteria: ["Conformance green"] });
  const ms = api.milestones();
  ms.addMember(milestone.id, t1.identifier, {}, "vp");
  ms.addMember(milestone.id, t2.identifier, {}, "vp");
  return { api, fds, lib, producer, t1, t2, milestone, ms };
}

const stores = (...list: WorkspaceStore[]): MilestoneRunStore[] => list.map((store) => ({ slug: store.slug, store }));

describe("a workspace's part of a milestone another workspace owns", () => {
  it("reports remote-only branches once across the milestone workspaces and pickup predictions", () => {
    const { api, fds, t1, t2, milestone } = world();
    fds.runs().start({ actor: "fds-bot", scope: `api:${milestone.identifier}` });
    expect(fds.runs().continue({ actor: "fds-bot" })).toMatchObject({ action: "take", ref: t1.identifier });
    setTicketBranch(fds, t1.id, { branch: "elsewhere" }, "fds-bot");
    setTicketBranch(fds, t2.id, { branch: "remote-docs" }, "lee");
    fds.queue().enqueue(t2.id);
    const [group] = listGroupedMilestoneRuns(null, stores(api, fds));
    expect(group!.uncheckedBranches).toEqual([{
      identifier: t1.identifier, workspace: "fds", branch: "elsewhere", reason: "branch_not_on_this_computer",
    }, {
      identifier: t2.identifier, workspace: "fds", branch: "remote-docs", reason: "branch_not_on_this_computer",
    }]);
  });

  it("starts a milestone-ref run, records who started it, where each ticket was taken and its speculative cue", () => {
    const { api, fds, lib, producer, t1, milestone } = world();
    const runs = fds.runs();
    const run = runs.start({ actor: "fds-bot", scope: `api:${milestone.identifier}` });
    expect(run).toMatchObject({
      startedBy: "Vlad", goal: null,
      scope: { kind: "milestone-ref", repositoryId: repositoryOf(api), issueId: milestone.id, identifier: milestone.identifier, ownerWorkspace: "api" },
    });
    // Its own identifier names the same milestone; an explicit person wins over humanName.
    expect(runs.start({ actor: "other", scope: milestone.identifier, startedBy: "Ada" })).toMatchObject({ startedBy: "Ada", scope: { kind: "milestone-ref" } });
    // Only the owner checks the goal.
    expect(() => runs.start({ actor: "third", scope: `api:${milestone.identifier}`, gateOwner: "VP" })).toThrow(/Only api checks/);

    const take = runs.continue({ actor: "fds-bot" });
    expect(take).toMatchObject({ action: "take", ref: t1.identifier });
    if (take.action !== "take") throw new Error("expected a take");
    expect(take.coordination?.speculative).toMatchObject([{ producerIdentifier: producer.identifier, sourceName: "SDK contract" }]);
    // The brief carries the Coordination section the take answered with.
    expect(buildBrief({ ref: take.ref, title: take.title, workspace: "/w", db: "/w/db", runId: run.id, actor: "fds-bot", finish: "in_review",
      instructions: null, coordination: take.coordination })).toContain("You are working speculatively.");
    expect(take.run.tickets[0]).toMatchObject({ workspace: "fds", speculative: [{ producerIdentifier: producer.identifier }] });

    // The producer finishes: the derived cue clears, the take keeps its snapshot.
    lib.updateIssue(producer.id, { status: "done" });
    expect(runs.get(run.id).tickets[0]!.speculative).toMatchObject([{ producerIdentifier: producer.identifier }]);
    // A non-owner run never gates the milestone.
    expect(api.gate(milestone.id)).toBeNull();
  });

  it("waits on a foreign block or an unagreed contract, and ends only when its own part is done", () => {
    const { fds, lib, t1, t2, milestone } = world();
    const hard = lib.createIssue({ title: "Schema migration" });
    fds.relation("set", { type: "blocks", producer: hard.identifier, consumer: t1.id });
    const pending = lib.createIssue({ title: "Docs contract" });
    editSource(lib, pending.id, { action: "set", definition: { name: "Docs contract", kind: "manual" } }, "sam");
    contract(fds, pending, t2);
    const runs = fds.runs();
    runs.start({ actor: "fds-bot", scope: `api:${milestone.identifier}` });

    const wait = runs.continue({ actor: "fds-bot" });
    expect(wait).toMatchObject({ action: "wait", reason: "waiting_on_others" });
    expect((wait as unknown as { detail: { rows: Array<{ identifier: string }> } }).detail.rows.map((row) => row.identifier).sort()).toEqual([t1.identifier, t2.identifier].sort());

    lib.updateIssue(hard.id, { status: "done" });
    expect(runs.continue({ actor: "fds-bot" })).toMatchObject({ action: "take", ref: t1.identifier });
    fds.updateIssue(t1.id, { status: "done" });
    // t2 still waits on its agreement: not scope_empty.
    expect(runs.continue({ actor: "fds-bot" })).toMatchObject({ action: "wait", reason: "waiting_on_others" });
    editSource(lib, pending.id, { action: "agree" }, "sam");
    expect(runs.continue({ actor: "fds-bot" })).toMatchObject({ action: "take", ref: t2.identifier });
    fds.updateIssue(t2.id, { status: "done" });
    expect(runs.continue({ actor: "fds-bot" })).toMatchObject({ action: "stop", reason: "scope_empty", run: { state: "completed" } });
  });

  it("keeps the owner's goal run waiting on members still open elsewhere, then checks the goal itself", () => {
    const { api, fds, t1, t2, milestone } = world();
    const own = api.createIssue({ title: "Conformance suite" });
    api.milestones().addMember(milestone.id, own.id, {}, "vp");
    const runs = api.runs();
    const run = runs.start({ actor: "api-bot", scope: milestone.identifier });
    expect(runs.continue({ actor: "api-bot" })).toMatchObject({ action: "take", ref: own.identifier });
    api.updateIssue(own.id, { status: "done" });

    const wait = runs.continue({ actor: "api-bot" });
    expect(wait).toMatchObject({ action: "wait", reason: "waiting_on_others",
      detail: { foreign: [{ identifier: t1.identifier, workspace: "fds" }, { identifier: t2.identifier, workspace: "fds" }] } });
    expect(runs.get(run.id).goal?.children).toEqual([]);

    fds.updateIssue(t1.id, { status: "done" });
    fds.updateIssue(t2.id, { status: "done" });
    const check = runs.continue({ actor: "api-bot" });
    expect(check).toMatchObject({ action: "take", why: expect.stringContaining("goal check") });
    expect(runs.get(run.id).goal?.children).toMatchObject([{ purpose: "goal_check" }]);
  });

  it("reports an owner or member workspace that is not on this computer as not_here, never as done", () => {
    const { api, fds, t1, milestone } = world();
    const own = api.createIssue({ title: "Conformance suite" });
    api.milestones().addMember(milestone.id, own.id, {}, "vp");
    const runs = fds.runs();
    runs.start({ actor: "fds-bot", scope: `api:${milestone.identifier}` });
    expect(runs.continue({ actor: "fds-bot" })).toMatchObject({ action: "take", ref: t1.identifier });
    fds.updateIssue(t1.id, { status: "done" });

    // The owner's goal run: fds's part is gone from this computer.
    const ownerRuns = api.runs();
    ownerRuns.start({ actor: "api-bot", scope: milestone.identifier });
    ownerRuns.continue({ actor: "api-bot" });
    api.updateIssue(own.id, { status: "done" });
    const milestoneIdentifier = milestone.identifier;
    remove(fds);
    expect(ownerRuns.continue({ actor: "api-bot" })).toMatchObject({ action: "wait", reason: "waiting_on_others",
      detail: { notHere: [{ status: "not_here", workspace: "fds" }] } });

    // fds's run, from the other side: the owner is gone.
    const web = env.workspace("web");
    const shared = web.createIssue({ title: "Viewer" });
    api.milestones().addMember(milestone.id, shared.identifier, {}, "vp");
    web.runs().start({ actor: "web-bot", scope: `api:${milestoneIdentifier}` });
    remove(api);
    const wait = web.runs().continue({ actor: "web-bot" });
    expect(wait).toMatchObject({ action: "wait", reason: "waiting_on_others", detail: { notHere: [{ status: "not_here", workspace: "api" }] } });
    try {
      web.runs().start({ actor: "late", scope: `api:${milestoneIdentifier}` });
      throw new Error("expected a refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(StapleError);
      expect((error as StapleError).detail).toMatchObject({ code: "not_here", workspace: "api" });
    }
  });
});

describe("overlap holds at take time", () => {
  function overlapWorld() {
    const app = env.workspace("app");
    const milestone = app.createIssue({ title: "Rollout", kind: "milestone", acceptanceCriteria: ["Done"] });
    const live = app.checkoutIssue(app.createIssue({ title: "Live API claim", paths: ["src/a.ts"] }).id, "ada");
    const deferred = app.createIssue({ title: "Rename vocabulary field", paths: ["src/a.ts"] });
    const next = app.createIssue({ title: "Widen equipment enum", paths: ["src/a.ts"] });
    for (const issue of [deferred, next]) app.milestones().addMember(milestone.id, issue.id, {}, "vp");
    return { app, milestone, live, deferred, next };
  }

  function defer(store: WorkspaceStore, issue: Issue, other: Issue) {
    const pair = listWorkspaceOverlaps(store).overlaps.find((row) => [row.issue.issueId, row.other.issueId].includes(issue.id) && [row.issue.issueId, row.other.issueId].includes(other.id))!;
    return recordOverlapDecision(store, { issueId: issue.id, otherRepositoryId: repositoryOf(store), otherIssueId: other.id, otherIdentifier: other.identifier,
      files: pair.files, decision: "defer", actor: "vp", person: { via: "web" } });
  }

  it("never hands a deferred ticket out fresh, and asks the holder to release one deferred mid-claim", () => {
    const { app, milestone, live, deferred, next } = overlapWorld();
    app.updateIssue(deferred.id, { paths: ["src/a.ts"] });
    // A Defer recorded while nobody holds it: it waits on the live claim.
    app.checkoutIssue(deferred.id, "probe");
    defer(app, deferred, live);
    app.releaseIssue(deferred.id, "probe");
    expect(app.milestones().get(milestone.id).next?.identifier).toBe(next.identifier);
    const runs = app.runs();
    const run = runs.start({ actor: "bot", scope: milestone.identifier });
    const facts = runs.facts(run);
    expect(facts.waiting).toMatchObject([{ identifier: deferred.identifier, eligibility: "deferred", reason: expect.stringContaining(`Held · deferred for ${live.identifier}`) }]);
    const take = runs.continue({ actor: "bot" });
    expect(take).toMatchObject({ action: "take", ref: next.identifier, coordination: { overlaps: [{ otherRef: live.identifier, files: ["src/a.ts"] }] } });

    defer(app, next, live);
    const resumed = runs.continue({ actor: "bot" });
    expect(resumed).toMatchObject({ action: "take", ref: next.identifier, resumed: true,
      releaseRequested: { otherIdentifier: live.identifier, by: "vp" },
      coordination: { releaseRequested: { by: "vp", otherRef: live.identifier, files: ["src/a.ts"] } } });
    // The session released it at its handoff: the run steps over it and waits, never retaking it.
    app.releaseIssue(next.id, "bot");
    expect(runs.continue({ actor: "bot", outcome: "failed", reason: "released for the overlap" })).toMatchObject({ action: "wait", reason: "waiting_on_others" });
  });

  it("holds a predicted overlap under the hold policy", () => {
    const { app, milestone, deferred } = overlapWorld();
    app.setSetting("queue.overlapPolicy", "hold");
    expect(app.milestones().get(milestone.id).next).toBeNull();
    const runs = app.runs();
    const run = runs.start({ actor: "bot", scope: milestone.identifier });
    expect(runs.facts(run).waiting).toEqual(expect.arrayContaining([expect.objectContaining({ identifier: deferred.identifier, eligibility: "overlap_hold" })]));
    expect(runs.continue({ actor: "bot" })).toMatchObject({ action: "wait", reason: "waiting_on_others" });
  });
});

/**
 * One milestone worked from three runs: the owner's run, a stream epic's run in the owner, and
 * `fds`'s part. `gone` holds a member and is not on this computer.
 */
function groupWorld() {
  const w = world();
  const { api, fds, milestone, ms, t1, t2 } = w;
  const a1 = api.createIssue({ title: "Conformance suite", paths: ["src/models.ts"] });
  const a2 = api.createIssue({ title: "Publish models" });
  const a3 = api.createIssue({ title: "Codegen fix" });
  const a4 = api.createIssue({ title: "Changelog" });
  api.relation("set", { type: "blocks", producer: a3.identifier, consumer: a2.id });
  const epic = api.createIssue({ title: "Client bindings", kind: "epic" });
  const e1 = api.createChild(epic.id, { title: "Generate client", paths: ["src/models.ts"] });
  for (const issue of [a1, a2, a4, e1]) ms.addMember(milestone.id, issue.id, {}, "vp");
  ms.editStream(milestone.id, { action: "add", epic: epic.identifier, name: "Bindings" }, "vp");
  fds.updateIssue(t1.id, { paths: ["lib/vocab.ts"] });
  fds.updateIssue(t2.id, { paths: ["lib/vocab.ts"] });
  fds.setSetting("queue.overlapPolicy", "hold");
  const gone = env.workspace("gone");
  const lost = gone.createIssue({ title: "Lost ticket" });
  ms.addMember(milestone.id, lost.identifier, {}, "vp");
  remove(gone);

  const epicRun = api.runs().start({ actor: "epic-bot", scope: epic.identifier });
  expect(api.runs().continue({ run: epicRun.id })).toMatchObject({ action: "take", ref: e1.identifier });
  const ownerRun = api.runs().start({ actor: "api-bot", scope: milestone.identifier });
  const take = api.runs().continue({ run: ownerRun.id });
  expect(take).toMatchObject({ action: "take", ref: a1.identifier, coordination: { overlaps: [{ otherRef: e1.identifier, otherAgent: "epic-bot" }] } });
  const fdsRun = fds.runs().start({ actor: "fds-bot", scope: `api:${milestone.identifier}` });
  expect(fds.runs().continue({ run: fdsRun.id })).toMatchObject({ action: "take", ref: t1.identifier });
  return { ...w, a1, a2, a3, a4, epic, e1, epicRun, ownerRun, fdsRun };
}

describe("grouped milestone runs", () => {
  it("groups the owner's, a stream epic's and another workspace's runs into one milestone group", () => {
    const g = groupWorld();
    const groups = listGroupedMilestoneRuns(null, stores(g.api, g.fds, g.lib));
    expect(groups).toHaveLength(1);
    const [group] = groups;
    expect(group).toMatchObject({
      groupKey: `${repositoryOf(g.api)}:${g.milestone.id}`,
      milestone: { identifier: g.milestone.identifier, title: "FDS v1.21 rollout", ownerWorkspace: "api" },
      startedBy: "Vlad",
      state: "active",
      scopeSummary: `3 runs · 2 on the milestone, 1 on epic ${g.epic.identifier}`,
      overlapPoliciesDiffer: true,
      absentWorkspaces: [{ slug: "gone", status: "not_here", memberCount: 1 }],
    });
    expect(group!.workspaces).toEqual(expect.arrayContaining([
      expect.objectContaining({ slug: "api", overlapPolicy: "warn", runCount: 2 }),
      expect.objectContaining({ slug: "fds", overlapPolicy: "hold", runCount: 1 }),
    ]));
    // Working now, in the milestone's stream order: api's own stream, then fds, then the epic stream added last.
    expect(group!.runs.map((run) => [run.actor, run.via, run.stream?.name, run.currentTicket?.identifier])).toEqual([
      ["api-bot", "milestone", "API", g.a1.identifier],
      ["fds-bot", "milestone-ref", "FDS", g.t1.identifier],
      ["epic-bot", "epic", "Bindings", g.e1.identifier],
    ]);
    const ownerRun = group!.runs[0]!;
    expect(ownerRun.currentTicket).toMatchObject({ title: "Conformance suite", overlaps: [{ otherRef: g.e1.identifier, files: ["src/models.ts"] }] });
    expect(group!.runs[1]!.currentTicket!.speculative).toMatchObject([{ producerIdentifier: g.producer.identifier }]);

    // The OverlapPanel: the observed overlap with both runs, and fds's ready ticket held before take.
    expect(group!.overlaps).toMatchObject([{ policy: "warn", files: ["src/models.ts"],
      provenance: [{ path: "src/models.ts", issue: { source: "declared" }, other: { source: "declared" } }] }]);
    expect(group!.overlaps[0]!.tickets.map((side) => [side.identifier, side.runId]).sort()).toEqual([
      [g.a1.identifier, g.ownerRun.id], [g.e1.identifier, g.epicRun.id],
    ].sort());
    expect(group!.heldBeforeTake).toMatchObject([{ files: ["lib/vocab.ts"],
      candidate: { identifier: g.t2.identifier, workspace: "fds" }, liveClaim: { identifier: g.t1.identifier, workspace: "fds", agent: "fds-bot" } }]);

    expect(group!.upNext.map((row) => row.identifier)).toEqual([g.a4.identifier]);
    expect(group!.heldByGraph).toEqual(expect.arrayContaining([
      expect.objectContaining({ identifier: g.a2.identifier, kind: "blocked", reason: `Waiting on ${g.a3.identifier}` }),
      expect.objectContaining({ identifier: g.t2.identifier, kind: "overlap", reason: `Held · overlaps ${g.t1.identifier}` }),
    ]));
    expect(group!.tiles).toMatchObject({ done: 0, total: 6, openTotal: 6, atWork: 3, ready: 1, heldByGraph: 2, inReview: 0 });

    // Tickets taken, merged across runs by when they were taken; the speculative cue outlives the producer.
    g.lib.updateIssue(g.producer.id, { status: "done" });
    const again = listGroupedMilestoneRuns(null, stores(g.api, g.fds, g.lib))[0]!;
    expect(again.ticketsTaken.map((ticket) => [ticket.identifier, ticket.workspace])).toEqual([
      [g.e1.identifier, "api"], [g.a1.identifier, "api"], [g.t1.identifier, "fds"],
    ]);
    expect(again.ticketsTaken[2]!.speculative).toMatchObject([{ producerIdentifier: g.producer.identifier }]);
  });

  it("pauses and stops every run in the group across workspaces", () => {
    const g = groupWorld();
    const all = stores(g.api, g.fds, g.lib);
    const repo = repositoryOf(g.api);
    expect(pauseMilestoneRunGroup(all, repo, g.milestone.id, "vp").runIds.sort()).toEqual([g.ownerRun.id, g.epicRun.id, g.fdsRun.id].sort());
    expect(listGroupedMilestoneRuns(null, all)[0]).toMatchObject({ state: "paused" });
    expect(g.fds.runs().get(g.fdsRun.id).state).toBe("paused");
    stopMilestoneRunGroup(all, repo, g.milestone.id, "vp", "Rolling back");
    expect(listGroupedMilestoneRuns(null, all)).toEqual([]);
    expect(g.api.runs().get(g.ownerRun.id)).toMatchObject({ state: "stopped", stop: { by: "vp", note: "Rolling back" } });
    // A stopped run holds nothing.
    expect(g.fds.getIssue(g.t1.id).checkoutAgent ?? null).toBeNull();
    expect(() => pauseMilestoneRunGroup(all, repo, g.milestone.id, "vp")).toThrow(/No live runs/);
  });
});

describe("HTTP", () => {
  async function serve() {
    ui = startUiServer({ port: 0, hub: true, discoverPullRequests: false });
    await once(ui.server, "listening");
    const origin = "http://127.0.0.1:" + (ui.server.address() as AddressInfo).port;
    const token = ui.token;
    const get = async (path: string) => {
      const response = await fetch(origin + "/api/" + path, { headers: { "x-staple-token": token } });
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);
      return body;
    };
    const post = async (path: string, body: Record<string, unknown>) => {
      const response = await fetch(origin + "/api/" + path, {
        method: "POST", headers: { "x-staple-token": token, "content-type": "application/json", origin }, body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };
    return { get, post };
  }

  it.each(["warn", "hold"] as const)("accepts Queue Defer for the current unclaimed candidate under %s", async policy => {
    const store = env.workspace("api");
    const worker = store.checkoutIssue(store.createIssue({ title: "Current editor", paths: ["a.ts"] }).id, "ada");
    const next = store.createIssue({ title: "Queued overlap candidate", paths: ["a.ts"] });
    store.queue().enqueue(next.id);
    store.setSetting("queue.overlapPolicy", policy);
    const { post } = await serve();
    const overlap = store.queue().effectiveQueue().rows.find(row => row.issueId === next.id)?.detail?.coordination?.overlap;
    expect(overlap?.otherIdentifier).toBe(worker.identifier);
    const payload = { ws: "api", issueId: next.id, otherRepositoryId: overlap!.otherRepositoryId, otherIssueId: overlap!.otherIssueId,
      otherIdentifier: overlap!.otherIdentifier, files: overlap!.files, decision: "defer", actor: "VP" };
    expect((await post("overlaps/decide", { ...payload, files: ["stale.ts"] })).status).toBe(409);
    const result = await post("overlaps/decide", payload);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(store.queue().effectiveQueue().rows.find(row => row.issueId === next.id)?.detail?.coordination?.deferred).toBeTruthy();
  });

  it("keeps advisory comparisons intact even if an old web client dismisses by ticket", async () => {
    const store = env.workspace("api");
    for (const actor of ["ada", "bea"]) store.checkoutIssue(store.createIssue({ title: actor, paths: ["a.ts"] }).id, actor);
    const { get, post } = await serve();
    const advisory = (await get("attention?ws=api")).rows.find((r: { kind: string }) => r.kind === "overlap");
    expect((await post("attention/dismiss", { ws: "api", target: advisory.ref })).status).toBe(409);
    expect((await get("attention?ws=api")).rows).toContainEqual(expect.objectContaining({ key: advisory.key }));
  });

  it("validates the Inbox's exact held pair and claim before Defer or Proceed", async () => {
    const store = env.workspace("api");
    const actor = "ada";
    const worker = store.checkoutIssue(store.createIssue({ title: "Worker", paths: ["a.ts"] }).id, actor);
    const next = store.createIssue({ title: "Candidate", paths: ["a.ts"] });
    store.queue().enqueue(next.id);
    store.setSetting("queue.overlapPolicy", "hold");
    const { get, post } = await serve();
    const read = async () => (await get("attention?ws=api")).rows.find((r: { kind: string }) => r.kind === "overlap");
    const held = await read();
    expect(held.meta.state).toBe("held");
    const payload = { ws: "api", issueId: next.id, otherRepositoryId: held.meta.otherRepositoryId,
      otherIssueId: worker.id, otherIdentifier: worker.identifier, files: ["a.ts"], inboxVersion: held.meta.version };
    expect((await post("attention/dismiss", { ws: "api", target: held.key })).status).toBe(409);
    const reversed = { ...payload, issueId: worker.id, otherIssueId: next.id, otherIdentifier: next.identifier };
    expect((await post("overlaps/decide", { ...reversed, decision: "defer" })).status).toBe(409);
    store.releaseIssue(worker.id, actor);
    store.checkoutIssue(worker.id, "new owner");
    expect((await post("overlaps/decide", { ...payload, decision: "proceed" })).status).toBe(409);
    const active = { ...payload, inboxVersion: (await read()).meta.version };
    expect((await post("overlaps/decide", { ...active, decision: "defer" })).status).toBe(200);
    const waiting = await read();
    expect(waiting.meta.state).toBe("deferred");
    expect((await post("overlaps/decide", { ...reversed, decision: "proceed", inboxVersion: waiting.meta.version })).status).toBe(409);
    expect((await post("overlaps/decide", { ...active, decision: "proceed" })).status).toBe(409);
    expect((await post("overlaps/decide", { ...active, decision: "proceed", inboxVersion: waiting.meta.version })).status).toBe(200);
    expect(await read()).toBeUndefined();
    expect(store.queue().effectiveQueue().next?.identifier).toBe(next.identifier);
  });

  it("reads and decides overlaps, groups runs, pauses and stops a group, and enriches the drawer and the milestone", async () => {
    const g = groupWorld();
    const { get, post } = await serve();

    // Overlaps, one workspace and hub-wide.
    const scoped = await get("overlaps?ws=api");
    expect(scoped).toMatchObject({ policy: "warn", workspaces: [{ slug: "api", policy: "warn" }], overlaps: [{ files: ["src/models.ts"], policy: "warn" }] });
    const everywhere = await get("overlaps");
    expect(everywhere.policy).toBeUndefined();
    expect(everywhere.workspaces.map((ws: { slug: string }) => ws.slug)).toEqual(expect.arrayContaining(["api", "fds", "lib"]));
    // Only live claims overlap: fds's ready ticket is held before take, which the group reports.
    expect(everywhere.overlaps.map((pair: { files: string[] }) => pair.files)).toEqual([["src/models.ts"]]);

    // The drawer: overlap and speculative notices, the ticket's paths and the files it shares.
    const drawer = await get(`issue?ws=api&ref=${g.a1.identifier}`);
    expect(drawer.issue.paths).toEqual(["src/models.ts"]);
    expect(drawer.overlapFiles).toEqual(["src/models.ts"]);
    const notice = drawer.coordination.notices.find((card: { kind: string }) => card.kind === "overlap");
    expect(notice).toMatchObject({ heading: "Overlap", otherIdentifier: g.e1.identifier, otherWorkspace: "api", otherAgent: "epic-bot",
      files: ["src/models.ts"], runId: g.epicRun.id, groupKey: `${repositoryOf(g.api)}:${g.milestone.id}`,
      overlap: { ref: g.e1.identifier, workspace: "api", agent: "epic-bot", files: ["src/models.ts"] } });
    const fdsDrawer = await get(`issue?ws=fds&ref=${g.t1.identifier}`);
    // Speculative, and no overlap: the ticket sharing its file is not claimed yet.
    expect(fdsDrawer.coordination.notices.map((card: { kind: string }) => card.kind)).toEqual(["speculative"]);
    expect(fdsDrawer.overlapFiles).toBeUndefined();

    // The milestone's live overlaps among its members, each with its View run.
    const page = await get(`milestone?ws=api&ref=${g.milestone.id}`);
    expect(page.overlaps).toHaveLength(1);
    expect(page.overlaps[0].tickets.map((side: { runId: string }) => side.runId).sort()).toEqual([g.ownerRun.id, g.epicRun.id].sort());

    // Runs: the group, and each run's overlap policy and who started it.
    const listed = await get("runs");
    expect(listed.groups).toHaveLength(1);
    expect(listed.groups[0]).toMatchObject({ scopeSummary: `3 runs · 2 on the milestone, 1 on epic ${g.epic.identifier}`, startedBy: "Vlad" });
    const fdsEntry = listed.runs.find((entry: { run: { id: string } }) => entry.run.id === g.fdsRun.id);
    expect(fdsEntry).toMatchObject({ workspace: "fds", overlapPolicy: "hold", run: { startedBy: "Vlad", scope: { kind: "milestone-ref" } } });
    expect((await get("runs?ws=lib")).groups).toEqual([]);

    // Defer, then Proceed: each a person's decision on this computer.
    const before = (await get("poll")).fingerprint;
    const pair = scoped.overlaps[0];
    const mine = pair.issue.issueId === g.a1.id ? pair.issue : pair.other;
    const theirs = mine === pair.issue ? pair.other : pair.issue;
    const shared = { ws: "api", issueId: mine.issueId, otherRepositoryId: theirs.repositoryId, otherIssueId: theirs.issueId, otherIdentifier: theirs.identifier, files: pair.files };
    const deferred = await post("overlaps/decide", { ...shared, decision: "defer" });
    expect(deferred.status).toBe(200);
    expect(deferred.body.decision).toMatchObject({ decision: "defer", actor: "Vlad" });
    expect((await get("poll")).fingerprint).not.toBe(before);
    // A staple refusal other than not_found answers 409 on this server.
    expect((await post("overlaps/decide", { ...shared, decision: "maybe" })).body).toMatchObject({ code: "validation" });
    // Neither old clients nor a stale Inbox decision can silently replace that handoff.
    const dismissed = await post("attention/dismiss", { ...shared, kind: "overlap", actor: "Ada" });
    expect(dismissed.status).toBe(409);
    const stale = await post("overlaps/decide", { ...shared, decision: "proceed", files: ["not-shared.ts"] });
    expect(stale.status).toBe(409);
    expect((await post("overlaps/decide", { ...shared, otherIdentifier: "wrong", decision: "proceed" })).status).toBe(409);
    expect((await get("overlaps?ws=api")).decisions).toMatchObject([{ decision: "defer" }]);
    const explicit = await post("overlaps/decide", { ...shared, decision: "proceed", actor: "Ada" });
    expect(explicit.body.decision).toMatchObject({ decision: "proceed", actor: "Ada" });
    expect((await post("overlaps/decide", { ...shared, decision: "defer" })).status).toBe(409);
    expect((await get("overlaps?ws=api")).overlaps).toEqual([]);
    expect(g.api.listEvents(0, 1000).filter((event) => event.kind.startsWith("overlap_")).map((event) => event.kind)).toEqual(["overlap_deferred", "overlap_proceeded"]);

    // Pause all and Stop all, across workspaces.
    const groupKey = listed.groups[0].groupKey;
    const paused = await post("runs/group/pause", { groupKey, actor: "vp" });
    expect(paused.status).toBe(200);
    expect(paused.body).toMatchObject({ groupKey, groups: [{ state: "paused" }] });
    expect(paused.body.runIds).toHaveLength(3);
    const stopped = await post("runs/group/stop", { groupKey, actor: "vp", note: "Enough" });
    expect(stopped.body).toMatchObject({ groupKey, groups: [] });
    expect(g.fds.runs().get(g.fdsRun.id)).toMatchObject({ state: "stopped", stop: { by: "vp", note: "Enough" } });
    expect((await post("runs/group/stop", { groupKey })).status).toBe(404);
  });

  it("refuses the group and overlap writes without a POST", async () => {
    world();
    const { get } = await serve();
    expect(await get("runs")).toMatchObject({ groups: [] });
    for (const path of ["overlaps/decide", "runs/group/pause", "runs/group/stop"]) {
      const response = await fetch(`http://127.0.0.1:${(ui!.server.address() as AddressInfo).port}/api/${path}`, { headers: { "x-staple-token": ui!.token } });
      expect(response.status).toBe(405);
    }
  });
});
