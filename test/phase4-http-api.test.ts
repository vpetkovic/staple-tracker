/**
 * Phase 4 over HTTP: the source review's narrowed change, watched-path scope on relations, the
 * four answers (single and bulk, with their revision checks and partial failures), the
 * coordination gate blocks, the retraction registry, and the Phase 4 fields the drawer, the
 * milestone page and the Queue read. Real UI server, real workspaces and git repositories.
 */
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import { sourceReviewOriginId } from "../src/core/coordination/verify.js";
import { recordVerdict } from "../src/core/source-verdicts.js";
import { bumpSource, editSource } from "../src/core/sources.js";
import type { WorkspaceStore } from "../src/core/store.js";
import type { Issue } from "../src/core/types.js";
import { startUiServer } from "../src/ui/server.js";
import { sourceOf, standingHome, verify } from "./fixtures/standing-support.js";

let env: ReturnType<typeof standingHome>;
let ui: ReturnType<typeof startUiServer> | null = null;
beforeEach(() => {
  env = standingHome();
  updateConfig(env.home, { labs: { unifiedWorkflow: true } });
});
afterEach(() => {
  ui?.close();
  ui = null;
  env.close();
});

type Reply = { status: number; body: any };

async function serve() {
  ui = startUiServer({ port: 0, hub: true, discoverPullRequests: false });
  await once(ui.server, "listening");
  const origin = "http://127.0.0.1:" + (ui.server.address() as AddressInfo).port;
  const headers = { "x-staple-token": ui.token, "content-type": "application/json" };
  const call = async (path: string, init?: RequestInit): Promise<Reply> => {
    const response = await fetch(origin + "/api/" + path, { headers, ...init });
    return { status: response.status, body: await response.json() };
  };
  return {
    call,
    get: (path: string) => call(path),
    patch: (path: string, body: Record<string, unknown>) => call(path, { method: "PATCH", body: JSON.stringify(body) }),
    post: (path: string, body: Record<string, unknown>) => call(path, { method: "POST", body: JSON.stringify(body) }),
  };
}

const ok = (reply: Reply) => {
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return reply.body;
};

const ci = "https://ci.example.org/run/42";

/** A paths source in `fds` over a real repository, used by tickets in `api` (DESIGN-SPEC §9.3). */
function vocabulary() {
  const repo = env.repository("fds");
  env.map(repo.name, repo.dir);
  const fds = env.workspace("fds");
  const api = env.workspace("api");
  const producer = fds.createIssue({ title: "Equipment vocabulary" });
  editSource(fds, producer.id, { action: "agree", definition: {
    name: "Vocabulary", kind: "paths", repository: repo.name, paths: ["schemas", "docs"],
  } }, "vp");
  const put = (path: string, content: string) => {
    mkdirSync(dirname(join(repo.dir, path)), { recursive: true });
    writeFileSync(join(repo.dir, path), content);
  };
  const commit = (message: string) => {
    repo.git(["add", "-A"]);
    repo.git(["commit", "-m", message]);
    return repo.git(["rev-parse", "HEAD"]);
  };
  return { repo, fds, api, producer, source: sourceOf(fds, producer), put, commit };
}

/** A manual source in `client`, a contract consumer there and a may-affect consumer in `other`. */
function manual() {
  const store = env.workspace("client");
  const peer = env.workspace("other");
  const producer = store.createIssue({ title: "API schema" });
  const source = producer.identifier;
  editSource(store, source, { action: "agree", definition: { name: "API", kind: "manual" } }, "lee");
  const bump = () => bumpSource(store, source, "Changed schema", "lee");
  bump();
  const local = store.createIssue({ title: "Use schema" });
  const remote = peer.createIssue({ title: "Generate bindings" });
  store.relation("set", { producer: source, consumer: local.id, type: "contract" });
  peer.relation("set", { producer: source, consumer: remote.id, type: "may-affect" });
  const identity = sourceOf(store, producer);
  const pin = (number: number, on: WorkspaceStore = store, consumer = local.id) =>
    recordVerdict(on, { consumer, source: identity, kind: "pin", number }, "lee");
  return { store, peer, producer, source, identity, local, consumer: local.identifier, remote, bump, pin };
}

it("returns contract and may-affect consumers with the same standing as the producer counts", async () => {
  const { source, local, remote, peer, bump, pin } = manual();
  pin(1);
  bump();
  pin(2, peer, remote.id);
  const { get } = await serve();
  const { producer } = ok(await get(`issue?ws=client&ref=${source}`));
  expect(producer).toMatchObject({ behindCount: 1, currentCount: 1, mayBeBehindCount: 0 });
  expect(producer.usedBy).toHaveLength(2);
  expect(producer.usedBy).toEqual(expect.arrayContaining([
    expect.objectContaining({ identifier: local.identifier, type: "contract", workspace: "client", state: "behind", pin: "r1" }),
    expect.objectContaining({ identifier: remote.identifier, type: "may-affect", workspace: "other", state: "current", pin: "r2" }),
  ]));
});

it("round-trips declared paths through issue creation and PATCH, preserving omitted paths and rejecting invalid edits", async () => {
  env.workspace("app");
  const { get, post, patch, call } = await serve();
  const created = ok(await post("issues?ws=app", { title: "Build app", paths: ["./src/**", "src/**"] }));
  expect(created.paths).toEqual(["src/**"]);
  const path = `issues/${created.identifier}`;
  expect((await call(path, { method: "PATCH", headers: {} })).status).toBe(401);
  expect((await call(path + "?token=" + ui!.token, {
    method: "PATCH", headers: { origin: "https://other.example.org" }, body: JSON.stringify({ ws: "app", paths: [] }),
  })).status).toBe(403);
  expect((await post(path, { ws: "app", paths: [] })).status).toBe(405);
  expect(ok(await patch(path, { ws: "app", paths: ["lib/"] })).paths).toEqual(["lib/"]);
  expect(ok(await patch(path, { ws: "app", title: "Build library" })).paths).toEqual(["lib/"]);
  expect(await patch(path, { ws: "app", paths: ["../bad"] })).toMatchObject({ status: 409, body: { code: "validation" } });
  expect(await post("issues", { ws: "app", title: "Invalid", paths: "bad" })).toMatchObject({ status: 409, body: { code: "validation" } });
  expect(ok(await get(`issue?ws=app&ref=${created.identifier}`)).issue.paths).toEqual(["lib/"]);
  expect(ok(await patch(path, { ws: "app", paths: [] })).paths).toBeUndefined();
});

describe("GET /api/sources/change", () => {
  it("narrows to what each consumer watches, coalesces unreviewed revisions and selects with for=", async () => {
    const { api, producer, source, put, commit } = vocabulary();
    put("schemas/equipment/a", "old\nline\n");
    const r1 = commit("initial");
    const { get, post } = await serve();
    const consumer = async (title: string, scope: string[]) => {
      const ticket = api.createIssue({ title });
      ok(await post("relations/set", { ws: "api", producer: producer.identifier, consumer: ticket.identifier, type: "contract", scope }));
      verify(api, ticket, source, { commit: r1, number: 1 });
      api.updateIssue(ticket.id, { status: "done" });
      return ticket;
    };
    const equipment = await consumer("Equipment", ["schemas/equipment/**"]);
    const exercise = await consumer("Exercise", ["schemas/exercise/"]);
    put("schemas/equipment/a", "new\nline\n");
    put("schemas/equipment/b", "new");
    for (let i = 0; i < 7; ++i) put("docs/rfc/" + i, "notes");
    const r2 = commit("update (#42)");

    const path = `sources/change?ws=api&source=fds:${producer.identifier}&for=${equipment.identifier}`;
    const change = ok(await get(path));
    expect(change).toMatchObject({
      state: "ready", fromCommit: r1, fromLabel: "r1", toCommit: r2, toLabel: "r2", totalFiles: 9, matchedCount: 2, sparedCount: 1,
      prNumber: 42, commitCount: 1, watches: ["schemas/equipment/**"], watchesWholeSource: false, draft: false,
      source: { identifier: producer.identifier, workspace: "fds", name: "Vocabulary" },
    });
    expect(change.consumers).toEqual(expect.arrayContaining([
      expect.objectContaining({ identifier: equipment.identifier, state: "behind", matchedCount: 2, totalCount: 9, spared: false,
        watches: ["schemas/equipment/**"], baseLabel: "r1", sameBaseAsSelected: true }),
      expect.objectContaining({ identifier: exercise.identifier, state: "current", spared: true, matchedCount: 0 }),
    ]));
    const inScope = change.files.filter((file: { inScope: boolean }) => file.inScope);
    expect(inScope.map((file: { path: string }) => file.path).sort()).toEqual(["schemas/equipment/a", "schemas/equipment/b"]);
    expect(inScope.find((file: { path: string }) => file.path === "schemas/equipment/a").hunks[0].lines).toEqual([
      { oldNo: 1, newNo: null, sign: "-", text: "old" },
      { oldNo: null, newNo: 1, sign: "+", text: "new" },
      { oldNo: 2, newNo: 2, sign: " ", text: "line" },
    ]);
    // Outside what it watches: listed, folded, unless all=1 asks for them drawn too.
    const outside = (files: Array<{ inScope: boolean; hunks: unknown }>) => files.filter(file => !file.inScope);
    expect(outside(change.files)).toHaveLength(7);
    expect(outside(change.files).every(file => file.hunks === null)).toBe(true);
    for (const all of ["1", "true"]) {
      expect(outside(ok(await get(`${path}&all=${all}`)).files).every(file => Array.isArray(file.hunks))).toBe(true);
    }

    // for= repeats or is comma-separated; both name the same selection.
    const both = [equipment.identifier, exercise.identifier];
    const repeated = ok(await get(`sources/change?ws=api&source=fds:${producer.identifier}&for=${both[0]}&for=${both[1]}`));
    const joined = ok(await get(`sources/change?ws=api&source=fds:${producer.identifier}&for=${both.join(",")}`));
    expect(joined).toEqual(repeated);
    // Two tickets on one base: the scope is what they watch together.
    expect(joined.watches.sort()).toEqual(["schemas/equipment/**", "schemas/exercise/"]);
    expect(await get(`sources/change?ws=api&source=fds:${producer.identifier}&for=API-999`)).toMatchObject({
      status: 409, body: { code: "validation", message: "API-999 does not use this source." },
    });
    expect(await get("sources/change?ws=api")).toMatchObject({ status: 409, body: { code: "validation" } });

    // r3 lands unreviewed: the review widens to r1 → r3 rather than adding a second.
    put("schemas/equipment/c", "added");
    const r3 = commit("third");
    expect(ok(await get(path))).toMatchObject({ fromCommit: r1, toCommit: r3, toLabel: "r3", totalFiles: 10, matchedCount: 3, commitCount: 2 });
    // A verdict at r2 closes r1 → r2 and leaves r2 → r3.
    ok(await post("sources/answer", { ws: "api", source: `fds:${producer.identifier}`, consumer: equipment.identifier,
      kind: "verify", evidence: [ci], expected: "r3" }));
    expect(ok(await get(path))).toMatchObject({ fromCommit: r3, toCommit: r3, totalFiles: 0 });
    // The producer's own workspace reads it with the bare reference.
    expect(ok(await get(`sources/change?ws=fds&source=${producer.identifier}&from=r1&to=r2`))).toMatchObject({
      fromCommit: r1, toCommit: r2, totalFiles: 9,
    });
  }, 30_000);

  it("answers not_here when the repository is not on this computer, and is refused while coordination is off", async () => {
    const store = env.workspace("fds");
    const producer = store.createIssue({ title: "Offline" });
    const ticket = store.createIssue({ title: "Importer" });
    editSource(store, producer.id, { action: "agree", definition: {
      name: "Offline", kind: "paths", repository: "github.com/team/missing", paths: ["schemas"],
    } }, "vp");
    store.relation("set", { type: "contract", producer: producer.identifier, consumer: ticket.id });
    verify(store, ticket, sourceOf(store, producer), { number: 1, commit: "a".repeat(40) });
    const { get } = await serve();
    expect(ok(await get(`sources/change?ws=fds&source=${producer.identifier}`))).toMatchObject({
      state: "not_here", files: null, repository: "github.com/team/missing",
      consumers: [expect.objectContaining({ identifier: ticket.identifier, baseLabel: "r1" })],
    });
    store.setSetting("labs.coordination", false, "vp", { via: "settings" });
    expect((await get(`sources/change?ws=fds&source=${producer.identifier}`)).status).toBe(409);
  });
});

describe("POST /api/relations/scope and set with scope", () => {
  it("validates, sets, replays and clears watched paths, and the drawer reads them", async () => {
    const fds = env.workspace("fds");
    const api = env.workspace("api");
    const producer = fds.createIssue({ title: "Source" });
    editSource(fds, producer.id, { action: "agree", definition: {
      name: "Vocabulary", kind: "paths", repository: "github.com/team/fds", paths: ["schemas", "docs/**"],
    } }, "vp");
    const ticket = api.createIssue({ title: "Consumer" });
    const pair = { ws: "api", producer: producer.identifier, consumer: ticket.identifier };
    const { get, post } = await serve();
    const watches = async () => ok(await get(`issue?ws=api&ref=${ticket.identifier}`)).uses[0];

    expect(await post("relations/set", { ...pair, type: "blocks", scope: ["schemas/"] })).toMatchObject({
      status: 409, body: { code: "validation", message: "Scope is only available on contract and may-affect relations." },
    });
    expect(await post("relations/set", { ...pair, type: "contract", scope: ["other/**"] })).toMatchObject({
      status: 409, body: { code: "validation", message: expect.stringMatching(/other.*outside the paths tracked by Vocabulary/) },
    });
    expect(await post("relations/scope", { ...pair, scope: ["docs/"] })).toMatchObject({
      status: 409, body: { message: "Scope requires an existing contract or may-affect relation." },
    });
    expect(ok(await post("relations/set", { ...pair, type: "contract", scope: [" ./schemas/equipment/** "] })))
      .toMatchObject({ type: "contract", scope: ["schemas/equipment/**"] });
    expect(await watches()).toMatchObject({ watches: ["schemas/equipment/**"], sourceTracks: ["schemas", "docs/**"] });

    expect(ok(await post("relations/scope", { ...pair, scope: ["docs/"] }))).toMatchObject({ type: "contract", scope: ["docs/"], changed: true });
    expect(ok(await post("relations/scope", { ...pair, scope: ["docs/"] }))).toMatchObject({ scope: ["docs/"], changed: false });
    expect((await watches()).watches).toEqual(["docs/"]);
    expect(await post("relations/scope", pair)).toMatchObject({
      status: 409, body: { message: "Supply watched paths or null to clear scope." },
    });
    ok(await post("relations/scope", { ...pair, scope: [] }));
    expect((await watches()).watches).toEqual([]);
    ok(await post("relations/set", { ...pair, type: "contract", scope: ["schemas/"] }));
    expect(ok(await post("relations/scope", { ...pair, scope: null }))).toMatchObject({ scope: null, changed: true });
    expect((await watches()).watches).toEqual([]);
    expect(ok(await post("relations/check", { ...pair, type: "contract" }))).toMatchObject({ existing: "contract" });
    expect((await post("relations/nope", pair)).status).toBe(404);
    expect((await get(`relations/scope?ws=api`)).status).toBe(405);
  });
});

describe("POST /api/sources/answer", () => {
  it("records, replays and refuses single answers, and a person on the page withdraws one", async () => {
    const { source, consumer, pin, bump } = manual();
    pin(1);
    bump();
    const { get, post } = await serve();
    const answer = (body: Record<string, unknown>) => post("sources/answer", { ws: "client", source, consumer, ...body });

    // The source moved since the dialog opened: nothing is recorded, and it says where it is now.
    expect(await answer({ kind: "verify", evidence: [ci], expected: "r1" })).toMatchObject({
      status: 409, body: { code: "revision_conflict", message: "API moved to r2 while you were reviewing. Nothing was recorded.",
        detail: { currentRevision: { label: "r2" } } },
    });
    expect(await answer({ kind: "verify" })).toMatchObject({ status: 409, body: { code: "validation", message: "Verification requires evidence." } });
    expect(await answer({ kind: "not_affected" })).toMatchObject({ status: 409, body: { message: "Not affected requires a reason." } });

    const recorded = ok(await answer({ kind: "verify", evidence: [ci], note: "green", to: "r2", actor: "claude" }));
    expect(recorded).toMatchObject({ status: "recorded", verdict: { kind: "verify", number: 2, actor: "claude", evidence: [ci] } });
    expect(ok(await answer({ kind: "verify", evidence: [ci], expected: "r2", actor: "claude" }))).toMatchObject({ status: "replayed" });
    // Someone else answered first: their answer, and no second one.
    expect(ok(await answer({ kind: "not_affected", reason: "unused", actor: "sam" }))).toEqual({
      status: "already_decided", existing: recorded.verdict,
    });

    // The drawer's Verification list carries the id the Withdraw button names.
    const listed = () => get(`issue?ws=client&ref=${consumer}`).then(ok);
    expect((await listed()).verifications).toEqual([expect.objectContaining({ id: recorded.verdict.id, kind: "verify", revision: "r2", withdrawn: false })]);
    const withdrawn = ok(await answer({ kind: "withdraw", supersedes: recorded.verdict.id, reason: "wrong build", actor: "sam" }));
    expect(withdrawn).toMatchObject({ status: "recorded", verdict: { kind: "withdraw", supersedes: recorded.verdict.id, actor: "sam" } });
    expect(ok(await answer({ kind: "withdraw", supersedes: recorded.verdict.id, actor: "sam" }))).toMatchObject({ status: "replayed" });
    expect((await listed()).verifications).toEqual([expect.objectContaining({ id: recorded.verdict.id, withdrawn: true })]);
    expect((await listed()).uses[0]).toMatchObject({ state: "behind" });
  });

  it("answers concurrently once: the second reads the first, and an identical retry replays", async () => {
    const { source, consumer, pin, bump } = manual();
    pin(1);
    bump();
    const { post } = await serve();
    const answer = (body: Record<string, unknown>) => post("sources/answer", { ws: "client", source, consumer, expected: "r2", ...body });
    const bodies = [{ kind: "verify", evidence: [ci], actor: "claude" }, { kind: "not_affected", reason: "unused", actor: "sam" }];
    const both = (await Promise.all(bodies.map(answer))).map(ok);
    expect(both.map(result => result.status).sort()).toEqual(["already_decided", "recorded"]);
    const won = both.findIndex(result => result.status === "recorded");
    expect(both[1 - won]).toEqual({ status: "already_decided", existing: both[won].verdict });
    const again = (await Promise.all([1, 2].map(() => answer(bodies[won]!)))).map(ok);
    expect(again).toEqual([1, 2].map(() => ({ status: "replayed", verdict: both[won].verdict })));
  });

  it("answers several at once on one base, checks expectedFrom, and keeps partial follow-up failures retryable", async () => {
    const { store, peer, source, consumer, remote, pin, bump } = manual();
    pin(1);
    bump();
    pin(2, peer, remote.id);
    bump();
    const { get, post } = await serve();
    const answers = [{ consumer, kind: "verify", evidence: [ci] }, { consumer: `other:${remote.identifier}`, kind: "verify", evidence: [ci] }];
    // Not the same base: one review cannot cover both.
    expect(await post("sources/answer", { ws: "client", source, answers })).toMatchObject({
      status: 409, body: { code: "conflict", message: `${remote.identifier} was started at r2, review it on its own.` },
    });
    // expectedFrom on a single answer is checked the same way.
    expect(await post("sources/answer", { ws: "client", source, expectedFrom: "r2", ...answers[0] })).toMatchObject({
      status: 409, body: { code: "conflict", message: `${consumer} was started at r1, review it on its own.` },
    });
    expect(ok(await post("sources/answer", { ws: "client", source, expectedFrom: "r2", ...answers[1] }))).toMatchObject({
      status: "recorded", verdict: { kind: "verify", number: 3 },
    });
    expect(ok(await post("sources/answer", { ws: "client", source, expectedFrom: "r1", expected: "r3", answers: [answers[0]] }))).toMatchObject({
      revision: { label: "r3" }, results: [{ consumer, workspace: "client", status: "recorded", verdict: { number: 3 } }],
    });

    // A move to r4, then a follow-up for each: one workspace refuses, the other files and stays filed.
    bump();
    const title = "Adopt API r4";
    const blocking = peer.createIssue({ title });
    const followUps = [{ consumer, kind: "follow_up", title }, { ref: remote.identifier, workspace: "other", kind: "follow_up", title }];
    const first = ok(await post("sources/answer", { ws: "client", source, expectedFrom: "r3", answers: followUps }));
    expect(first.results).toMatchObject([
      { status: "created", workspace: "client", issue: { title, workspace: "client" }, verdict: { kind: "follow_up", number: 4 } },
      { status: "refused", workspace: "other", error: { code: "duplicate", message: expect.stringContaining(blocking.identifier) } },
    ]);
    peer.updateIssue(blocking.id, { status: "done" });
    const retry = ok(await post("sources/answer", { ws: "client", source, answers: followUps }));
    expect(retry.results).toMatchObject([
      { status: "replayed", issue: { id: first.results[0].issue.id } },
      { status: "created", workspace: "other", issue: { title, workspace: "other" } },
    ]);
    const filed = first.results[0].issue;

    // The consumer reads Behind · follow-up, stays done-or-not as it was, and derives Verified via once the follow-up is.
    expect(ok(await get(`issue?ws=client&ref=${consumer}`)).uses[0]).toMatchObject({
      state: "follow_up", followUpRef: filed.identifier, compatibility: { text: `Behind · follow-up ${filed.identifier}` },
    });
    ok(await post("sources/answer", { ws: "client", source, consumer: filed.identifier, kind: "verify", evidence: [ci] }));
    store.updateIssue(filed.id, { status: "done" });
    expect(ok(await get(`issue?ws=client&ref=${consumer}`)).uses[0]).toMatchObject({
      state: "current", verifiedVia: filed.identifier, verification: { text: `Verified (r4) via ${filed.identifier}` },
    });
    expect(ok(await get(`issue?ws=client&ref=${filed.identifier}`)).issue).toMatchObject({ originKind: "finding" });
  }, 30_000);

  it("files a follow-up against an unreleased draft while Verify and Not affected stay closed", async () => {
    // Nothing tagged yet: the next release is a draft that can still change.
    const repo = env.repository("release");
    repo.commit("models/index.ts", "draft");
    env.map(repo.name, repo.dir);
    const store = env.workspace("client");
    const producer = store.createIssue({ title: "Release" });
    editSource(store, producer.id, { action: "agree", definition: { name: "Release", kind: "tags", repository: repo.name, pattern: "v*", nextRelease: "v1.21" } }, "vp");
    const ticket = store.createIssue({ title: "Models" });
    store.relation("set", { type: "contract", producer: producer.identifier, consumer: ticket.id });
    const { post } = await serve();
    const answer = (body: Record<string, unknown>) => post("sources/answer", { ws: "client", source: producer.identifier, consumer: ticket.identifier, ...body });
    expect(await answer({ kind: "verify", evidence: [ci] })).toMatchObject({
      status: 409, body: { message: "No release yet. Verify and Not affected open after a tagged release." },
    });
    expect(await answer({ kind: "not_affected", reason: "unused" })).toMatchObject({ status: 409 });
    const filed = ok(await answer({ kind: "follow_up", title: "Prepare for v1.21" }));
    expect(filed).toMatchObject({ status: "created", issue: { title: "Prepare for v1.21" }, verdict: { kind: "follow_up", tag: null, commit: null } });
    expect(ok(await answer({ kind: "follow_up", title: "Prepare for v1.21" }))).toMatchObject({ status: "replayed", issue: { id: filed.issue.id } });
  });
});

describe("GET /api/flow-gates/check", () => {
  it("checks sources-current, verified-current and checkpoints-met, with a lapsed checkpoint To re-verify", async () => {
    const { store, consumer, producer, pin, bump } = manual();
    pin(1);
    const goal = store.createIssue({ title: "Release", kind: "milestone", acceptanceCriteria: ["Ship", "Docs"] });
    const ms = store.milestones();
    ms.addMember(goal.id, consumer, {}, "sam");
    ms.editCheckpoint(goal.id, { action: "add", checkpoint: 1, ticket: consumer }, "sam");
    ms.markCriterion(goal.id, 1, { verdict: "met", evidence: [ci] }, "sam");
    ms.markCriterion(goal.id, 2, { verdict: "met", evidence: ["docs published"] }, "sam");
    const { get } = await serve();
    const check = (ref: string, blocks?: string) => get(`flow-gates/check?ws=client&ref=${ref}${blocks ? `&blocks=${blocks}` : ""}`);

    expect(ok(await check(goal.identifier, "checkpoints-met"))).toEqual({
      ref: goal.identifier, passed: true, results: [expect.objectContaining({ block: "checkpoints-met", passed: true, blocking: [] })],
    });
    const before = ok(await check(consumer));
    expect(before.results.map((result: { block: string }) => result.block)).toEqual(["sources-current", "verified-current", "checkpoints-met"]);
    expect(before.results).toMatchObject([{ passed: true }, { passed: false, blocking: [{ state: "Not verified" }] }, { passed: true }]);

    bump();
    expect(ok(await check(consumer, "sources-current,verified-current"))).toMatchObject({ passed: false, results: [
      { block: "sources-current", passed: false, blocking: [{ ref: consumer, source: "API", state: "Behind", detail: "r1 → r2" }] },
      { block: "verified-current", passed: false, blocking: [{ state: "Behind" }] },
    ] });
    // Met at r1, and the source moved: To re-verify, which the gate and the milestone page both read.
    expect(ok(await check(goal.identifier, "checkpoints-met"))).toMatchObject({ passed: false, results: [{
      blocking: [{ position: 1, state: "To re-verify" }],
    }] });
    const page = ok(await get(`milestone?ws=client&ref=${goal.id}`));
    expect(page.goal.criteria[0]).toMatchObject({ verdict: "unknown", toReverify: true, why: "source moved r1→r2 after this was met" });
    expect(page.coordination.criteria).toContainEqual(expect.objectContaining({
      position: 1, toReverify: true, why: "source moved r1→r2 after this was met",
      revisions: [expect.objectContaining({ sourceIssueId: producer.id, number: 1 })],
    }));
    expect(page.goal.counts.met).toBe(1);

    expect(await check(consumer, "sources-current,nope")).toMatchObject({ status: 409, body: { code: "validation", message: expect.stringContaining("one of") } });
    expect(await get("flow-gates/check?ws=client")).toMatchObject({ status: 409, body: { code: "validation" } });
  });
});

describe("the retraction registry", () => {
  it("lists what can be withdrawn and withdraws a verdict as the page's person", async () => {
    const { source, consumer } = manual();
    const { get, post } = await serve();
    expect(ok(await get("retractable")).actions).toContainEqual({ kind: "source_verdict", label: "Withdraw a verdict", personOnly: true });
    const { verdict } = ok(await post("sources/answer", { ws: "client", source, consumer, kind: "verify", evidence: [ci] }));
    const input = { source, consumer, supersedes: verdict.id, reason: "wrong build" };
    expect(ok(await post("retract", { ws: "client", kind: "source_verdict", input, actor: "sam" }))).toMatchObject({
      status: "recorded", verdict: { kind: "withdraw", supersedes: verdict.id, actor: "sam" },
    });
    expect(ok(await post("retract", { ws: "client", kind: "source_verdict", input, actor: "sam" }))).toMatchObject({ status: "replayed" });
    expect(await post("retract", { ws: "client", kind: "nothing", input })).toMatchObject({ status: 404, body: { code: "not_found" } });
    expect(await post("retract", { ws: "client", input })).toMatchObject({ status: 409, body: { code: "validation" } });
    expect(await post("retract", { ws: "client", kind: "source_verdict", input: {} })).toMatchObject({
      status: 409, body: { message: "Name the verdict to withdraw." },
    });
    expect((await get("retract")).status).toBe(405);
  });
});

describe("Phase 4 fields on existing reads", () => {
  it("words spared tickets on the milestone and the Inbox, and the Queue carries each row's origin", async () => {
    const { api, producer, source, put, commit } = vocabulary();
    put("schemas/equipment/a", "one");
    const r1 = commit("initial");
    const ticket = (title: string, scope: string[]) => {
      const issue = api.createIssue({ title });
      api.relation("set", { producer: producer.identifier, consumer: issue.id, type: "contract", scope });
      verify(api, issue, source, { commit: r1, number: 1 });
      return issue;
    };
    const equipment = ticket("Equipment", ["schemas/equipment/"]);
    const exercise = ticket("Exercise", ["schemas/exercise/"]);
    const goal = api.createIssue({ title: "Rollout", kind: "milestone", acceptanceCriteria: ["Ship"] });
    for (const issue of [equipment, exercise]) api.milestones().addMember(goal.id, issue.id, {}, "vp");
    put("schemas/equipment/a", "two");
    put("docs/notes", "more");
    commit("move");
    const { get } = await serve();

    const page = ok(await get(`milestone?ws=api&ref=${goal.id}`));
    const narrowed = { matched: 1, total: 2, spared: false, watches: ["schemas/equipment/"] };
    expect(page.coordination).toMatchObject({ sparedCount: 1, behind: [expect.objectContaining({
      sparedCount: 1, behindCount: 1, tickets: [expect.objectContaining({ ref: equipment.identifier, watches: ["schemas/equipment/"], narrowed })],
    })] });
    const tracked = page.coordination.sources.find((row: { name: string }) => row.name === "Vocabulary");
    expect(tracked).toMatchObject({ sparedCount: 1, behindCount: 1 });
    expect(tracked.consumers).toEqual(expect.arrayContaining([
      expect.objectContaining({ ref: equipment.identifier, state: "behind", narrowed }),
      expect.objectContaining({ ref: exercise.identifier, state: "current", watches: ["schemas/exercise/"], narrowed: expect.objectContaining({ spared: true }) }),
    ]));
    expect(ok(await get(`issue?ws=api&ref=${equipment.identifier}`)).uses[0]).toMatchObject({ narrowed, watches: ["schemas/equipment/"] });
    // The Inbox asks only the ticket whose watched paths changed.
    const behind = ok(await get("attention?ws=api")).rows.filter((row: { kind: string }) => row.kind === "behind_source");
    expect(behind).toEqual([expect.objectContaining({ ref: producer.identifier, children: [expect.objectContaining({ identifier: equipment.identifier })] })]);

    // A review task Staple filed reads as one on the Queue.
    const originId = sourceReviewOriginId(equipment.id, source);
    const review = api.createIssue({ title: "Review Vocabulary r2 for Equipment", originKind: "source_review", originId });
    api.queue().mutate("add", { ref: review.identifier }, "vp");
    api.queue().mutate("add", { ref: exercise.identifier }, "vp");
    const queue = ok(await get("queue?ws=api"));
    const row = (issue: Issue) => queue.effective.find((entry: { identifier: string }) => entry.identifier === issue.identifier);
    expect(row(review)).toMatchObject({ originKind: "source_review", originId });
    expect(row(exercise)).toMatchObject({ originKind: "manual", originId: null });
    const everywhere = ok(await get("queues?ws=api")).workspaces[0];
    expect(everywhere.effective.find((entry: { identifier: string }) => entry.identifier === review.identifier)).toMatchObject({ originKind: "source_review" });
  }, 30_000);
});
