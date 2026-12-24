/**
 * Where work stands against its sources (STA-797): Compatibility and Verification per edge and
 * per ticket for all four source kinds, the drawer's notices, a producer's Source standing,
 * checkpoints that lapse to To re-verify, and the grouped Inbox rows.
 */
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attentionList, workspaceAttention } from "../src/core/attention.js";
import { dayOf, forgetRevisions, primeStanding, readStanding, resolveStandingPins, standingFromMemory } from "../src/core/coordination/standing.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { readGitRevision } from "../src/core/source-revisions.js";
import { bindJournal } from "../src/core/journal.js";
import { currentPins, listVerdicts } from "../src/core/source-verdicts.js";
import { bumpSource, editSource } from "../src/core/sources.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { at, contract, read, refOf, sourceOf, standingHome, verify } from "./fixtures/standing-support.js";

let env: ReturnType<typeof standingHome>;
beforeEach(() => { env = standingHome(); });
afterEach(() => env.close());
const workspace = (slug: string) => env.workspace(slug);
const repository = (name: string) => env.repository(name);
const mapRepository = (name: string, dir: string) => env.map(name, dir);
const behindRows = (store: WorkspaceStore) => workspaceAttention(store).filter(row => row.kind === "behind_source");

describe("a source on repository paths", () => {
  it("reads Current, then Behind on a merged change, keeps one Inbox row per revision, and clears it on an answer", async () => {
    const fdsRepo = repository("fds");
    fdsRepo.commit("schemas/equipment.json", "v1", at(-20));
    mapRepository(fdsRepo.name, fdsRepo.dir);
    const fds = workspace("fds");
    const api = workspace("api");
    const producer = fds.createIssue({ title: "Equipment vocabulary" });
    const definition = { name: "FDS equipment vocabulary", kind: "paths" as const, repository: fdsRepo.name, paths: ["schemas"] };
    editSource(fds, producer.id, { action: "agree", definition }, "vp");
    const src = sourceOf(fds, producer);
    const conformance = api.createIssue({ title: "Conformance suite" });
    const dropped = api.createIssue({ title: "Dropped importer" });
    for (const ticket of [conformance, dropped]) contract(api, producer, ticket);
    const r1 = await readGitRevision(definition);
    expect(r1).toMatchObject({ state: "current", number: 1 });
    const verified = verify(api, conformance, src, { commit: r1.commit, digest: r1.digest, number: 1 });
    verify(api, dropped, src, { commit: r1.commit, digest: r1.digest, number: 1 });
    api.updateIssue(conformance.id, { status: "done" });
    api.updateIssue(dropped.id, { status: "cancelled" });

    let standing = await read(api, conformance);
    let [edge] = standing.uses(refOf(api, conformance));
    expect(edge).toMatchObject({ state: "current", pill: { state: "current", text: "r1" }, verifiedAt: "r1" });
    expect(edge!.compatibility.text).toBe("Current · r1");
    expect(standing.verification(refOf(api, conformance)).text).toBe("Verified · r1");
    const owner = await read(fds, producer);
    expect(owner.compatibility(refOf(fds, producer)).text).toBe(`Source · r1, ${dayOf(at(-20))}`);
    expect(owner.verification(refOf(fds, producer)).text).toBe("Not needed");
    expect(behindRows(api)).toEqual([]);

    const r2commit = fdsRepo.commit("schemas/equipment.json", "v2", at(-5));
    standing = await read(api, conformance);
    [edge] = standing.uses(refOf(api, conformance));
    expect(edge).toMatchObject({ state: "behind", pill: { state: "behind", text: "r1 → r2" } });
    expect(standing.compatibility(refOf(api, conformance))).toMatchObject({ text: "Behind · at r1, source r2", tone: "warn" });
    expect(standing.verification(refOf(api, conformance))).toMatchObject({ text: "Re-verify · verified at r1", tone: "warn" });
    expect(standing.notices(refOf(api, conformance))).toEqual([expect.objectContaining({
      kind: "behind", tone: "warn", heading: "Behind its source",
      body: `FDS equipment vocabulary moved to r2 on ${dayOf(at(-5))}. This ticket was verified at r1 on ${dayOf(verified.at)}. Nothing was reopened.`,
      actions: [{ verb: "verify", label: "Verify at r2" }, { verb: "follow_up", label: "File follow-up" }, { verb: "not_affected", label: "Not affected" }],
      link: { label: "See what changed", verb: "see_changes" },
    })]);
    // A cancelled ticket is never behind and never asked.
    const cancelled = (await read(api, dropped)).uses(refOf(api, dropped))[0]!;
    expect(cancelled.state).toBe("current");

    // The producer reads its Source standing: revision, history and who is behind.
    const source = (await read(fds, producer)).producer(`${src.repositoryId}/${producer.id}`)!;
    expect(source).toMatchObject({
      name: "FDS equipment vocabulary", kind: "paths", revision: "r2", commit: r2commit, behindCount: 1, currentCount: 1,
      verdict: { text: `Source · r2, ${dayOf(at(-5))}` },
      history: [expect.objectContaining({ label: "r2", commit: r2commit }), expect.objectContaining({ label: "r1" })],
    });
    expect(source.usedBy).toEqual(expect.arrayContaining([
      expect.objectContaining({ ref: conformance.identifier, state: "behind", pin: "r1", verifiedAt: "r1", isDone: true, workspace: "api" }),
      expect.objectContaining({ ref: dropped.identifier, state: "current" }),
    ]));

    // The Inbox row lives in the workspace of the ticket that is behind, subject the source's ticket.
    await primeStanding([api, fds]);
    const rows = behindRows(api);
    expect(rows).toEqual([expect.objectContaining({
      ref: producer.identifier, title: "FDS equipment vocabulary moved to r2", detail: "1 ticket is behind it. Nothing was reopened",
      action: expect.objectContaining({ verb: "assess", label: "Review" }), dismissible: false,
      children: [expect.objectContaining({ identifier: conformance.identifier, fromRevision: "r1", toRevision: "r2", pillState: "behind", verifiedAt: "r1", isDone: true })],
    })]);
    const group = rows[0]!.group!;
    expect(group).toMatch(new RegExp(`^behind:${src.repositoryId}/${producer.id}@r2:`));
    expect(behindRows(fds)).toEqual([]);

    // A commit outside the paths is not a new revision: the same row stays.
    fdsRepo.commit("README.md", "docs", at(-4));
    await primeStanding([api]);
    expect(behindRows(api).map(row => row.group)).toEqual([group]);

    // r3 before r2 is answered: the r2 row is replaced by one r3 row.
    fdsRepo.commit("schemas/equipment.json", "v3", at(-3));
    await primeStanding([api]);
    expect(behindRows(api)).toEqual([expect.objectContaining({ title: "FDS equipment vocabulary moved to r3",
      children: [expect.objectContaining({ fromRevision: "r1", toRevision: "r3" })] })]);

    // Verified at r3: the ticket leaves the row, and the row leaves with it.
    const r3 = await readGitRevision(definition);
    verify(api, conformance, src, { commit: r3.commit, digest: r3.digest, number: 3 });
    standing = await read(api, conformance);
    expect(standing.compatibility(refOf(api, conformance)).text).toBe("Current · r3");
    expect(standing.verification(refOf(api, conformance)).text).toBe("Verified · r3");
    await primeStanding([api]);
    expect(behindRows(api)).toEqual([]);
  });

  it("settles a foreign override checkout at agreement and journals its historical revision once", async () => {
    const repo = repository("schema");
    const commit = repo.commit("schema.json", "agreed", at(-1));
    mapRepository(repo.name, repo.dir);
    const fds = workspace("fds");
    const api = workspace("api");
    bindJournal(api.db, "device-api");
    const producer = fds.createIssue({ title: "Schema" });
    const consumer = api.createIssue({ title: "Generate client" });
    contract(api, producer, consumer);
    api.checkoutIssue(consumer.id, "sam", undefined, { overrideReason: "Proceed before agreement" });
    const [waiting] = currentPins(api.db);
    expect(waiting?.reason).toBe("awaiting_agreement");
    expect(await resolveStandingPins(api)).toEqual([]);

    const agreed = editSource(fds, producer.id, { action: "agree", definition: {
      kind: "paths", name: "Schema", repository: repo.name, paths: ["schema.json"],
    } }, "lee");
    const instant = agreed.source!.agreement!.at;
    repo.commit("schema.json", "later", at(1));
    await resolveStandingPins(api);
    const pins = listVerdicts(api.db, { kinds: ["pin"] });
    const agreement = pins.find(pin => pin.reason === "agreement");
    expect(agreement).toMatchObject({ at: instant, supersedes: waiting!.id, sourceIssueId: producer.id });
    expect(currentPins(api.db)).toMatchObject([{ reason: "resolved", commit, at: instant, supersedes: agreement!.id }]);
    expect(await resolveStandingPins(api)).toEqual([]);
    expect(api.db.prepare(`SELECT json_extract(payload, '$.reason') AS reason, json_extract(payload, '$.commit') AS sha
      FROM sync_outbox WHERE entity = 'verdict' AND verb = 'create' ORDER BY client_seq`).all()).toEqual([
      { reason: "awaiting_agreement", sha: null }, { reason: "agreement", sha: null }, { reason: "resolved", sha: commit },
    ]);
  });

  it("resolves a checkout pin lazily, reads an in-progress ticket as behind without reopening, and records the pin when writable", async () => {
    const fdsRepo = repository("fds");
    fdsRepo.commit("schemas/a.json", "v1", at(-10));
    const r1commit = fdsRepo.commit("schemas/a.json", "v1b", at(-9));
    mapRepository(fdsRepo.name, fdsRepo.dir);
    const fds = workspace("fds");
    const api = workspace("api");
    const producer = fds.createIssue({ title: "OpenAPI" });
    editSource(fds, producer.id, { action: "agree", definition: { name: "OpenAPI /exercises", kind: "paths", repository: fdsRepo.name, paths: ["schemas"] } }, "vp");
    const wip = api.createIssue({ title: "Equipment filter" });
    contract(api, producer, wip);
    api.checkoutIssue(wip.id, "claude");
    expect(currentPins(api.db, [wip.id])).toEqual([expect.objectContaining({ commit: null, reason: "checkout" })]);
    // A merge after the checkout instant.
    fdsRepo.commit("schemas/a.json", "v3", at(1 / 24));

    const standing = await read(api, wip);
    const [edge] = standing.uses(refOf(api, wip));
    expect(edge).toMatchObject({ state: "behind", baseline: { basis: "pin", label: "r2" }, pill: { text: "r2 → r3" } });
    expect(standing.verification(refOf(api, wip)).text).toBe("Not verified");
    expect(standing.notices(refOf(api, wip))).toEqual([expect.objectContaining({
      kind: "behind_in_progress", heading: "Behind its source",
      body: `OpenAPI /exercises moved to r3 on ${dayOf(at(1 / 24))}. This ticket started against r2 and is still in progress. claude is told at its next handoff.`,
      actions: [{ verb: "verify", label: "Verify at r3" }, { verb: "not_affected", label: "Not affected" }],
    })]);
    // Reading never wrote: the pin is still pending until a writer records it.
    expect(currentPins(api.db, [wip.id])[0]!.commit).toBeNull();
    const written = await resolveStandingPins(api, "staple");
    expect(written).toEqual([expect.objectContaining({ kind: "pin", reason: "resolved", commit: r1commit, number: 2 })]);
    expect(currentPins(api.db, [wip.id])[0]).toMatchObject({ commit: r1commit, number: 2 });
  });

  it("reads Current with a hint for a newer check elsewhere, Unknown for rewritten history, Not tracked here, and a short commit on a shallow clone", async () => {
    const fdsRepo = repository("fds");
    fdsRepo.commit("schemas/a.json", "v1", at(-3));
    const head = fdsRepo.commit("schemas/a.json", "v2", at(-2));
    fdsRepo.git(["checkout", "--orphan", "rewritten"]);
    const orphan = fdsRepo.commit("schemas/a.json", "elsewhere", at(-2));
    fdsRepo.git(["checkout", "main"]);
    mapRepository(fdsRepo.name, fdsRepo.dir);
    const fds = workspace("fds");
    const api = workspace("api");
    const producer = fds.createIssue({ title: "Vocabulary" });
    editSource(fds, producer.id, { action: "agree", definition: { name: "Vocabulary", kind: "paths", repository: fdsRepo.name, paths: ["schemas"] } }, "vp");
    const offline = fds.createIssue({ title: "Offline" });
    editSource(fds, offline.id, { action: "agree", definition: { name: "Offline schemas", kind: "paths", repository: "github.com/team/elsewhere", paths: ["x"] } }, "vp");
    const src = sourceOf(fds, producer);
    const ahead = api.createIssue({ title: "Checked elsewhere" });
    const rewritten = api.createIssue({ title: "Checked on rewritten history" });
    const untracked = api.createIssue({ title: "Uses an offline source" });
    contract(api, producer, ahead);
    contract(api, producer, rewritten);
    contract(api, offline, untracked);
    verify(api, ahead, src, { commit: "0123456789abcdef0123456789abcdef01234567", number: 5 });
    verify(api, rewritten, src, { commit: orphan, number: 1 });
    verify(api, untracked, sourceOf(fds, offline), { commit: head, number: 1 });

    const aheadEdge = (await read(api, ahead)).uses(refOf(api, ahead))[0]!;
    expect(aheadEdge).toMatchObject({ state: "current", hint: "Verified at r5 on another computer. fds here is at r2." });
    expect(aheadEdge.compatibility.text).toBe("Current · r5");
    expect((await read(api, ahead)).notices(refOf(api, ahead))).toEqual([expect.objectContaining({
      kind: "verified_elsewhere", heading: "Verified at r5 on another computer", body: "The fds repository on this computer is at r2. Nothing is behind.",
    })]);

    const lost = (await read(api, rewritten)).uses(refOf(api, rewritten))[0]!;
    expect(lost.state).toBe("unknown");
    expect(lost.compatibility.text).toBe("Unknown · its recorded revision is not in fds");

    const away = await read(api, untracked);
    expect(away.uses(refOf(api, untracked))[0]!.compatibility.text).toBe("Not tracked here");
    expect(away.notices(refOf(api, untracked))).toEqual([expect.objectContaining({
      kind: "not_tracked_here", body: "The elsewhere repository is not on this computer, so Staple cannot tell whether this ticket is current.",
    })]);
    await primeStanding([api]);
    expect(behindRows(api)).toEqual([]);

    // A shallow clone cannot count path revisions: the revision reads by its short commit.
    const shallow = env.tempDir("fds-shallow-");
    execFileSync("git", ["clone", "--quiet", "--depth", "1", "file://" + fdsRepo.dir, shallow], { stdio: "ignore" });
    mapRepository(fdsRepo.name, shallow);
    forgetRevisions();
    const source = (await read(fds, producer)).producer(`${src.repositoryId}/${producer.id}`)!;
    expect(source.revision).toBe(head.slice(0, 7));
  });
});

describe("a source on release tags", () => {
  async function setup(nextRelease?: string) {
    const fdsRepo = repository("fds");
    const v120 = fdsRepo.commit("schemas/a.json", "v1.20", at(-30));
    fdsRepo.git(["tag", "v1.20"]);
    mapRepository(fdsRepo.name, fdsRepo.dir);
    const fds = workspace("fds");
    const api = workspace("api");
    const producer = fds.createIssue({ title: "FDS release" });
    const definition = { name: "FDS release", kind: "tags" as const, repository: fdsRepo.name, pattern: "v*", ...(nextRelease ? { nextRelease } : {}) };
    editSource(fds, producer.id, { action: "agree", definition }, "vp");
    const models = api.createIssue({ title: "Generated models" });
    contract(api, producer, models);
    verify(api, models, sourceOf(fds, producer), { commit: v120, tag: "v1.20" });
    return { fdsRepo, fds, api, producer, models, v120 };
  }

  it("reads a draft as May be behind with no Inbox row, then a new tag as Behind with one", async () => {
    const { fdsRepo, fds, api, producer, models } = await setup("v1.21");
    let standing = await read(api, models);
    expect(standing.compatibility(refOf(api, models)).text).toBe("Current · v1.20");
    expect((await read(fds, producer)).compatibility(refOf(fds, producer)).text).toBe(`Source · v1.20, ${dayOf(at(-30))}`);

    for (let n = 0; n < 3; n++) fdsRepo.commit("schemas/a.json", "draft " + n, at(-2));
    standing = await read(api, models);
    const [edge] = standing.uses(refOf(api, models));
    expect(edge).toMatchObject({ state: "may_be_behind", pill: { state: "may_be_behind", text: "v1.20 → v1.21 draft" } });
    expect(edge!.compatibility).toMatchObject({ text: "May be behind · v1.21 draft", tone: "hollow" });
    expect(standing.verification(refOf(api, models)).text).toBe("Verified · v1.20");
    expect(standing.notices(refOf(api, models))).toEqual([expect.objectContaining({
      kind: "may_be_behind", tone: "neutral", heading: "May be behind",
      body: "FDS release has unreleased changes past v1.20. Nothing to decide until v1.21 is tagged.",
    })]);
    await primeStanding([api]);
    expect(behindRows(api)).toEqual([]);
    expect((await read(fds, producer)).producer(`${readStoredRepositoryId(fds.db)}/${producer.id}`)).toMatchObject({
      revision: "v1.20", draftCount: 3, draft: { label: "v1.21 draft" }, mayBeBehindCount: 1, behindCount: 0,
    });

    fdsRepo.git(["tag", "v1.21"]);
    standing = await read(api, models);
    expect(standing.compatibility(refOf(api, models)).text).toBe("Behind · at v1.20, source v1.21");
    expect(standing.verification(refOf(api, models)).text).toBe("Re-verify · verified at v1.20");
    await primeStanding([api]);
    expect(behindRows(api)).toEqual([expect.objectContaining({ title: "FDS release moved to v1.21", group: expect.stringMatching(/@v1\.21$/) })]);
  });

  it("names the draft by its count without a next release, and reads No release yet before the first tag", async () => {
    const { fdsRepo, api, models } = await setup();
    fdsRepo.commit("schemas/a.json", "draft", at(-1));
    fdsRepo.commit("schemas/a.json", "draft 2", at(-1));
    expect((await read(api, models)).compatibility(refOf(api, models)).text).toBe("May be behind · v1.20 +2");

    fdsRepo.git(["tag", "-d", "v1.20"]);
    const standing = await read(api, models);
    const [edge] = standing.uses(refOf(api, models));
    expect(edge).toMatchObject({ state: "may_be_behind", pill: { text: "no release yet" } });
    expect(edge!.compatibility.text).toBe("May be behind · No release yet");
  });
});

describe("a ticket-outcome source", () => {
  it("moves when its ticket is done again, and groups one Inbox row across workspaces on All workspaces", async () => {
    const fds = workspace("fds");
    const api = workspace("api");
    const web = workspace("web");
    const producer = fds.createIssue({ title: "Publish vocabulary" });
    editSource(fds, producer.id, { action: "agree", definition: { name: "Vocabulary outcome", kind: "outcome" } }, "vp");
    const src = sourceOf(fds, producer);
    const before = await read(fds, producer);
    expect(before.compatibility(refOf(fds, producer)).text).toBe("Source · no revision yet");

    fds.updateIssue(producer.id, { status: "done" });
    const importer = api.createIssue({ title: "Importer" });
    const page = web.createIssue({ title: "Equipment page" });
    contract(api, producer, importer);
    contract(web, producer, page);
    verify(api, importer, src, { number: 1 });
    verify(web, page, src, { number: 1 });
    expect((await read(api, importer)).compatibility(refOf(api, importer)).text).toBe("Current · r1");

    fds.updateIssue(producer.id, { status: "todo" });
    fds.updateIssue(producer.id, { status: "done" });
    const standing = await read(api, importer);
    expect(standing.compatibility(refOf(api, importer)).text).toBe("Behind · at r1, source r2");

    // Collected in each consumer's workspace; merged by source revision across workspaces.
    expect(behindRows(api)).toEqual([expect.objectContaining({ workspace: "api", children: [expect.objectContaining({ identifier: importer.identifier })] })]);
    expect(behindRows(web)).toEqual([expect.objectContaining({ workspace: "web", children: [expect.objectContaining({ identifier: page.identifier })] })]);
    const all = attentionList([{ slug: "api", store: api }, { slug: "web", store: web }, { slug: "fds", store: fds }]).rows
      .filter(row => row.kind === "behind_source");
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ ref: producer.identifier, title: "Vocabulary outcome moved to r2", detail: "2 tickets are behind it. Nothing was reopened" });
    expect(all[0]!.children!.map(child => `${child.workspace}/${child.identifier}`).sort()).toEqual([`api/${importer.identifier}`, `web/${page.identifier}`]);
  });
});

describe("a manual source", () => {
  it("moves on a raised revision, and Not affected makes it current while Verification keeps its record", async () => {
    const fds = workspace("fds");
    const api = workspace("api");
    const producer = fds.createIssue({ title: "SDK surface" });
    editSource(fds, producer.id, { action: "agree", definition: { name: "SDK surface for v1.21", kind: "manual" } }, "vp");
    bumpSource(fds, producer.id, "First cut", "vp");
    const src = sourceOf(fds, producer);
    const helpers = api.createIssue({ title: "Typed attachment helpers" });
    contract(api, producer, helpers, "may-affect");
    verify(api, helpers, src, { number: 1 });
    expect((await read(api, helpers)).compatibility(refOf(api, helpers)).text).toBe("Current · r1");

    bumpSource(fds, producer.id, "Attachment shapes change", "vp");
    let standing = await read(api, helpers);
    expect(standing.compatibility(refOf(api, helpers)).text).toBe("Behind · at r1, source r2");
    expect(standing.verification(refOf(api, helpers)).text).toBe("Re-verify · verified at r1");
    expect(behindRows(api)).toHaveLength(1);

    verify(api, helpers, src, { number: 2 }, "not_affected");
    standing = await read(api, helpers);
    expect(standing.compatibility(refOf(api, helpers)).text).toBe("Current · r2");
    expect(standing.verification(refOf(api, helpers)).text).toBe("Verified · r1");
    expect(behindRows(api)).toEqual([]);
    expect((await read(fds, producer)).producer(`${src.repositoryId}/${producer.id}`)!.history.map(entry => entry.label)).toEqual(["r2", "r1"]);
  });
});

describe("an agreement that is revoked", () => {
  it("raises one row for the tickets holding a claim, and none when no ticket holds one", async () => {
    const fds = workspace("fds");
    const api = workspace("api");
    const producer = fds.createIssue({ title: "SDK surface" });
    editSource(fds, producer.id, { action: "agree", definition: { name: "SDK surface for v1.21", kind: "manual" } }, "vp");
    const claimed = api.createIssue({ title: "TypeScript SDK" });
    const waiting = api.createIssue({ title: "Smoke tests" });
    contract(api, producer, claimed);
    contract(api, producer, waiting);
    api.checkoutIssue(claimed.id, "claude");
    editSource(fds, producer.id, { action: "revoke", reason: "Attachment shapes change with vocabulary r2" }, "vp");
    const rows = workspaceAttention(api).filter(row => row.kind === "agreement_revoked");
    expect(rows).toEqual([expect.objectContaining({
      ref: producer.identifier, title: "SDK surface for v1.21 is no longer agreed",
      detail: `${claimed.identifier} keeps its claim. ${waiting.identifier} waits again.`, action: expect.objectContaining({ verb: "open" }),
      group: expect.stringMatching(/^revoked:/),
    })]);
    const standing = await read(api, claimed);
    expect(standing.notices(refOf(api, claimed))).toEqual([expect.objectContaining({
      kind: "agreement_revoked", heading: "Its contract is no longer agreed", actions: [{ verb: "open", label: `Open ${producer.identifier}` }],
    })]);
    expect(standing.notices(refOf(api, claimed))[0]!.body).toMatch(/^vp revoked the agreement on SDK surface for v1\.21 on \w{3} \d+\. claude keeps the claim\.$/);

    api.releaseIssue(claimed.id, "claude");
    expect(workspaceAttention(api).filter(row => row.kind === "agreement_revoked")).toEqual([]);
  });
});

describe("checkpoints and the synchronous read", () => {
  it("lapses a met checkpoint on a confirmed move, never on a draft", async () => {
    const fdsRepo = repository("fds");
    const v120 = fdsRepo.commit("schemas/a.json", "v1.20", at(-30));
    fdsRepo.git(["tag", "v1.20"]);
    mapRepository(fdsRepo.name, fdsRepo.dir);
    const fds = workspace("fds");
    const producer = fds.createIssue({ title: "FDS release" });
    editSource(fds, producer.id, { action: "agree", definition: { name: "FDS release", kind: "tags", repository: fdsRepo.name, pattern: "v*" } }, "vp");
    const snapshot = { sourceRepositoryId: readStoredRepositoryId(fds.db)!, sourceIssueId: producer.id, sourceIdentifier: producer.identifier,
      commit: v120, digest: null, number: null, tag: "v1.20" };
    const mark = { met: true, markedAt: at(0), revisions: [snapshot] };
    const load = () => readStanding(fds, { snapshots: [snapshot] });

    expect((await load()).lapse(mark, [])).toEqual({ toReverify: false, why: null });
    fdsRepo.commit("schemas/a.json", "draft", at(-1));
    expect((await load()).lapse(mark, [])).toEqual({ toReverify: false, why: null });
    fdsRepo.git(["tag", "v1.21"]);
    expect((await load()).lapse(mark, [])).toEqual({ toReverify: true, why: "source moved v1.20→v1.21 after this was met" });
    // A synchronous reader sees what the last load in this process read.
    expect(standingFromMemory(fds, { snapshots: [snapshot] }).lapse(mark, [])).toMatchObject({ toReverify: true });
    forgetRevisions();
    expect(standingFromMemory(fds, { snapshots: [snapshot] }).lapse(mark, [])).toMatchObject({ toReverify: false });
  });
});
