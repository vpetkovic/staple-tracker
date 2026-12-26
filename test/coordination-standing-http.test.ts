/**
 * Where work stands, as the web server reads it (STA-797): the milestone's readiness matrix,
 * behind strip, cues and checkpoints that lapse; the drawer's strip, notices and Source card;
 * the Map's lines; the Inbox; and a warm coordinated milestone read under 150 ms p95.
 */
import { once } from "node:events";
import { renameSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { updateConfig } from "../src/config/file.js";
import { markCriterion } from "../src/core/criterion-marks.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { databaseFile } from "../src/core/run-attachment.js";
import { readGitRevision } from "../src/core/source-revisions.js";
import { bumpSource, editSource } from "../src/core/sources.js";
import type { WorkspaceStore } from "../src/core/store.js";
import type { Issue } from "../src/core/types.js";
import { dayOf } from "../src/core/coordination/standing.js";
import { startUiServer } from "../src/ui/server.js";
import { at, contract, sourceOf, standingHome, verify } from "./fixtures/standing-support.js";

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

async function serve() {
  ui = startUiServer({ port: 0, hub: true, discoverPullRequests: false });
  await once(ui.server, "listening");
  const origin = "http://127.0.0.1:" + (ui.server.address() as AddressInfo).port;
  const token = ui.token;
  return async (path: string) => {
    const response = await fetch(origin + "/api/" + path, { headers: { "x-staple-token": token } });
    expect(response.status).toBe(200);
    return response.json();
  };
}

const byIdentifier = (rows: Array<{ identifier: string; cue?: unknown }>, issue: Issue) => rows.find(row => row.identifier === issue.identifier)!;

it("reads a coordinated milestone, its tickets, the Map and the Inbox as the sources move", async () => {
  const vocab = env.repository("fds");
  vocab.commit("schemas/equipment.json", "v1", at(-20));
  const release = env.repository("release");
  const v120 = release.commit("models/index.ts", "v1.20", at(-30));
  release.git(["tag", "v1.20"]);
  env.map(vocab.name, vocab.dir);
  env.map(release.name, release.dir);
  const fds = env.workspace("fds");
  const api = env.workspace("api");
  const producer = fds.createIssue({ title: "Equipment vocabulary" });
  const definition = { name: "FDS equipment vocabulary", kind: "paths" as const, repository: vocab.name, paths: ["schemas"] };
  editSource(fds, producer.id, { action: "agree", definition }, "vp");
  const releases = fds.createIssue({ title: "FDS release" });
  editSource(fds, releases.id, { action: "agree", definition: { name: "FDS release", kind: "tags", repository: release.name, pattern: "v*", nextRelease: "v1.21" } }, "vp");
  const conformance = api.createIssue({ title: "Conformance suite" });
  const models = api.createIssue({ title: "Generated models" });
  const plain = api.createIssue({ title: "Update help" });
  contract(api, producer, conformance);
  contract(api, releases, models);
  const r1 = await readGitRevision(definition);
  verify(api, conformance, sourceOf(fds, producer), { commit: r1.commit, digest: r1.digest, number: 1 });
  verify(api, models, sourceOf(fds, releases), { commit: v120, tag: "v1.20" });
  api.updateIssue(conformance.id, { status: "done" });
  api.checkoutIssue(models.id, "codex");

  const goal = api.createIssue({ title: "FDS v1.21 rollout", kind: "milestone", acceptanceCriteria: ["Conformance suite green", "Models published"] });
  const ms = api.milestones();
  ms.addMember(goal.id, conformance.id, {}, "vp");
  ms.addMember(goal.id, models.id, {}, "vp");
  ms.addMember(goal.id, producer.identifier, {}, "vp");
  ms.editCheckpoint(goal.id, { action: "add", checkpoint: 1, ticket: conformance.identifier }, "vp");
  ms.markCriterion(goal.id, 1, { verdict: "met", evidence: ["https://ci.example.org/runs/4611"], revisions: [{
    sourceRepositoryId: readStoredRepositoryId(fds.db)!, sourceIssueId: producer.id, sourceIdentifier: producer.identifier,
    commit: r1.commit!, digest: r1.digest!, number: 1, tag: null,
  }] }, "vp");
  // Unreleased changes past v1.20: worth knowing, never a decision.
  release.commit("models/index.ts", "draft", at(-1));

  const get = await serve();
  let page = await get(`milestone?ws=api&ref=${goal.id}`);
  expect(page.coordination.shows).toMatchObject({ readiness: true, sources: true, behind: false });
  expect(page.coordination.behind).toEqual([]);
  expect(page.goal.criteria[0]).toMatchObject({ verdict: "met", toReverify: false });
  expect(byIdentifier(page.coordination.tickets, models).cue).toEqual({ kind: "may_be_behind", text: "may be behind · v1.20", tone: "hollow" });
  expect(page.coordination.readiness.all.cells.compatibility).toMatchObject({ text: "1 may be behind", tone: "hollow" });

  vocab.commit("schemas/equipment.json", "v2", at(-5));
  page = await get(`milestone?ws=api&ref=${goal.id}`);
  const { coordination } = page;
  expect(coordination.shows.behind).toBe(true);
  expect(coordination.behind).toEqual([expect.objectContaining({
    revision: "r2", behindCount: 1, mayBeBehindCount: 0, outsideBehind: 0,
    source: expect.objectContaining({ name: "FDS equipment vocabulary", ref: producer.identifier, workspace: "fds" }),
    tickets: [expect.objectContaining({ ref: conformance.identifier, at: "r1", verifiedAt: "r1", isDone: true })],
  })]);
  expect(coordination.behindLine).toBe(`${conformance.identifier} at r1 · 1 may be behind`);
  expect(byIdentifier(coordination.tickets, conformance).cue).toEqual({ kind: "behind", text: "behind · r1", tone: "warn" });
  expect(byIdentifier(coordination.tickets, producer).cue).toEqual({ kind: "source_behind", text: "source · r2 · 1 behind", tone: "warn" });
  expect(byIdentifier(coordination.tickets, models).cue).toEqual({ kind: "may_be_behind", text: "may be behind · v1.20", tone: "hollow" });
  // The checkpoint was judged against r1: it reads To re-verify, and no longer counts as met.
  expect(page.goal.criteria[0]).toMatchObject({ toReverify: true, verdict: "unknown", why: "source moved r1→r2 after this was met" });
  expect(page.goal.counts.met).toBe(0);
  expect(coordination.sources).toEqual(expect.arrayContaining([expect.objectContaining({
    name: "FDS equipment vocabulary", revision: "r2", behindCount: 1, kind: "paths",
    verdict: expect.objectContaining({ text: `Source · r2, ${dayOf(at(-5))}` }),
    consumers: [expect.objectContaining({ ref: conformance.identifier, verifiedAt: "r1", state: "behind", pill: { state: "behind", text: "r1 → r2" } })],
  }), expect.objectContaining({ name: "FDS release", revision: "v1.20", draftCount: 1, mayBeBehindCount: 1 })]));
  // The matrix: a row per stream, and the All row.
  const { rows, all } = coordination.readiness;
  expect(rows.map((row: { workspace: string }) => row.workspace).sort()).toEqual(["api", "fds"]);
  const apiRow = rows.find((row: { workspace: string }) => row.workspace === "api");
  expect(apiRow.cells.compatibility).toMatchObject({ verdict: "Behind", detail: `${conformance.identifier} at r1` });
  expect(apiRow.cells.verification).toMatchObject({ text: "Re-verify · 1", tone: "warn" });
  expect(apiRow.cells.execution.text).toBe("Running · 1 of 2 done, 1 in flight");
  expect(apiRow.cells.integration.text).toBe("Open · 0 of 1");
  expect(all.cells).toMatchObject({
    execution: { text: "1 of 3 · 33%" }, compatibility: { text: "1 behind · 1 may be behind", tone: "warn" },
    integration: { text: "0 of 2 met" }, verification: { text: "1 to re-verify" },
  });
  // The milestone's own drawer reads the same page, its revisions read first.
  expect((await get(`issue?ws=api&ref=${goal.identifier}`)).milestonePlan.coordination).toEqual(coordination);
  const listed = (await get("milestones?ws=api")).find((row: { milestone: { id: string } }) => row.milestone.id === goal.id);
  expect(listed.coordination).toEqual(coordination);

  // The drawer: the strip, the cards, the Uses rows and the Verification list.
  const ticket = await get(`issue?ws=api&ref=${conformance.identifier}`);
  expect(ticket.readiness).toMatchObject({
    execution: { verdict: "Done" }, dependencies: { text: "Clear" },
    compatibility: { text: "Behind · at r1, source r2", tone: "warn" },
    integration: { text: "Open · checkpoint 1" }, verification: { text: "Re-verify · verified at r1" },
  });
  expect(ticket.coordination.notices).toEqual([expect.objectContaining({ kind: "behind", heading: "Behind its source" })]);
  expect(ticket.uses).toEqual([expect.objectContaining({ source: "FDS equipment vocabulary", ref: producer.identifier, watches: [], sourceTracks: ["schemas"], pill: { state: "behind", text: "r1 → r2" } })]);
  expect(ticket.verifications).toEqual([expect.objectContaining({ kind: "verify", revision: "r1", actor: "claude", evidence: ["CI run #4611"] })]);
  const running = await get(`issue?ws=api&ref=${models.identifier}`);
  expect(running.readiness.execution.text).toMatch(/^Running · codex, \d+m$/);
  expect(running.readiness.compatibility).toMatchObject({ text: "May be behind · v1.21 draft", tone: "hollow" });
  expect(running.readiness.dependencies.text).toBe("Clear · speculative");
  expect(running.coordination.notices).toEqual([expect.objectContaining({ kind: "may_be_behind" })]);
  expect((await get(`issue?ws=api&ref=${plain.identifier}`)).readiness).toBeNull();

  // The producer's Source card.
  const source = await get(`issue?ws=fds&ref=${producer.identifier}`);
  expect(source.readiness).toMatchObject({ compatibility: { text: `Source · r2, ${dayOf(at(-5))}` }, verification: { text: "Not needed" } });
  expect(source.producer).toMatchObject({ revision: "r2", behindCount: 1, mayBeBehindCount: 0,
    history: [expect.objectContaining({ label: "r2" }), expect.objectContaining({ label: "r1" })],
    usedBy: [expect.objectContaining({ identifier: conformance.identifier, state: "behind", verifiedAt: "r1", pin: "r1" })] });

  // Connections rows carry their pill.
  const connections = await get(`connections?ws=api&ref=${conformance.identifier}`);
  expect(connections.incoming).toContainEqual(expect.objectContaining({ type: "contract", state: "behind", compatibility: "Behind · at r1, source r2" }));

  // The Map: a contract line carries where its pin stands.
  const graph = await get(`graph?ws=api&root=${goal.identifier}`);
  expect(graph.edges).toEqual(expect.arrayContaining([
    expect.objectContaining({ from: producer.identifier, to: conformance.identifier, kind: "contract", state: "behind", revisionAt: "r1", sourceRevision: "r2", pill: "r1 → r2" }),
    expect.objectContaining({ from: releases.identifier, to: models.identifier, kind: "contract", state: "may_be_behind", pill: "v1.20 → v1.21 draft" }),
  ]));

  // The Inbox: one row for the revision in the workspace of the ticket behind, none for the draft.
  const attention = await get("attention?ws=api");
  expect(attention.rows.filter((row: { kind: string }) => row.kind === "behind_source")).toEqual([expect.objectContaining({
    ref: producer.identifier, workspace: "api", title: "FDS equipment vocabulary moved to r2", action: expect.objectContaining({ verb: "assess" }),
    children: [expect.objectContaining({ identifier: conformance.identifier, fromRevision: "r1", toRevision: "r2" })],
  })]);
  const everywhere = await get("attention");
  expect(everywhere.rows.filter((row: { kind: string }) => row.kind === "behind_source")).toHaveLength(1);

  api.relation("scope", { consumer: conformance.id, producer: producer.identifier, scope: ["schemas/exercise/"] });
  const narrowed = { matched: 0, total: 1, spared: true, watches: ["schemas/exercise/"] };
  const spared = await get(`milestone?ws=api&ref=${goal.id}`);
  expect(spared.coordination).toMatchObject({ sparedCount: 1, behind: [] });
  expect(spared.coordination.sources).toContainEqual(expect.objectContaining({
    name: "FDS equipment vocabulary", sparedCount: 1, behindCount: 0,
    consumers: [expect.objectContaining({ narrowed, state: "current" })],
  }));
  expect((await get(`issue?ws=api&ref=${conformance.identifier}`)).uses[0]).toMatchObject({
    narrowed, watches: ["schemas/exercise/"], sourceTracks: ["schemas"], hint: "r2 changed nothing it watches",
  });
  expect((await get(`issue?ws=fds&ref=${producer.identifier}`)).producer).toMatchObject({
    sparedCount: 1, behindCount: 0, usedBy: [expect.objectContaining({ narrowed, state: "current" })],
  });

  // A tag alone can change release standing, even when HEAD and all ticket rows stay put.
  release.git(["tag", "v1.21"]);
  const published = await get(`milestone?ws=api&ref=${goal.id}`);
  expect(published.coordination.sources).toContainEqual(expect.objectContaining({
    name: "FDS release", revision: "v1.21", mayBeBehindCount: 0, draftCount: 0,
  }));
}, 30_000);

it("borrows the open workspaces and batches member reads while peer changes stay live", async () => {
  const owner = env.workspace("app");
  const peer = env.workspace("lib");
  const producer = peer.createIssue({ title: "Library" });
  const definition = { name: "Library", kind: "manual" as const };
  editSource(peer, producer.id, { action: "agree", definition }, "vp");
  const goal = owner.createIssue({ title: "Release", kind: "milestone" });
  const ms = owner.milestones();
  ms.addMember(goal.id, producer.identifier, {}, "vp");
  const add = (n: number) => {
    const ticket = owner.createIssue({ title: "Consumer " + n });
    contract(owner, producer, ticket);
    ms.addMember(goal.id, ticket.id, {}, "vp");
    return ticket;
  };
  const first = add(0);
  const get = await serve();
  const path = `milestone?ws=app&ref=${goal.id}`;
  expect((await get(path)).next.identifier).toBe(first.identifier);

  async function measured() {
    const reads = [vi.spyOn(StatementSync.prototype, "get"), vi.spyOn(StatementSync.prototype, "all")];
    const close = vi.spyOn(DatabaseSync.prototype, "close");
    try {
      const page = await get(path);
      return { page, closes: close.mock.calls.length, queries: reads.reduce((n, spy) => n + spy.mock.calls.length, 0) };
    } finally {
      close.mockRestore();
      for (const spy of reads) spy.mockRestore();
    }
  }
  const small = await measured();
  for (let i = 0; i < 12; i++) add(i + 1);
  const large = await measured();
  expect(large.page.members).toHaveLength(13);
  expect(large.queries - small.queries).toBeLessThan(12);
  expect(large.closes).toBe(0);

  // An open SQLite handle can still read an unlinked database. The registry path must exist.
  const file = databaseFile(peer.db)!;
  renameSync(file, file + ".away");
  try {
    const missing = await get(path);
    expect(missing.references[0].unavailable).toBe("Not on this computer");
    expect(missing.next).toBeNull();
  } finally {
    renameSync(file + ".away", file);
  }

  peer.updateIssue(producer.id, { title: "Changed in another connection" });
  editSource(peer, producer.id, { action: "revoke", reason: "Breaking change" }, "vp");
  const changed = await get(path);
  expect(changed.references[0].title).toBe("Changed in another connection");
  expect(changed.next).toBeNull();
  expect(byIdentifier(changed.coordination.tickets, first)).toMatchObject({ needsAgreement: true });
});

it("reads a ticket that cites another workspace over the connections the server holds", async () => {
  const app = env.workspace("app");
  const lib = env.workspace("lib");
  const cited = lib.createIssue({ title: "Bindings" });
  const ticket = app.createIssue({ title: "Client", acceptanceCriteria: ["Bindings published"] });
  const get = await serve();
  const paths = [`issue?ws=app&ref=${ticket.id}`, `agent-context?ws=app&ref=${ticket.id}`];
  const closes = async (path: string) => {
    await get(path);
    const close = vi.spyOn(DatabaseSync.prototype, "close");
    try {
      return { body: await get(path), closes: close.mock.calls.length };
    } finally {
      close.mockRestore();
    }
  };
  const before = [];
  for (const path of paths) before.push((await closes(path)).closes);
  markCriterion(app, ticket.id, 1, { verdict: "met", evidence: [cited.identifier] }, "vp");
  for (const [index, path] of paths.entries()) {
    const marked = await closes(path);
    expect(marked.body.criteriaMarks.criteria[0].why, path).toContain(`waits on ${cited.identifier}`);
    expect(marked.closes, path).toBe(before[index]);
  }
});

it("keeps a warm coordinated milestone read under 150 ms p95 for 3 workspaces, 50 members and 5 sources", async () => {
  const lib = env.repository("lib");
  lib.commit("alpha/a.ts", "1", at(-10));
  lib.commit("beta/b.ts", "1", at(-10));
  const tags = env.repository("tags");
  const tagged = tags.commit("src/index.ts", "1", at(-10));
  tags.git(["tag", "v1.0"]);
  env.map(lib.name, lib.dir);
  env.map(tags.name, tags.dir);
  const [a, b, c] = ["alpha", "bravo", "charlie"].map(slug => env.workspace(slug)) as [WorkspaceStore, WorkspaceStore, WorkspaceStore];
  const definitions = [
    { name: "Alpha paths", kind: "paths" as const, repository: lib.name, paths: ["alpha"] },
    { name: "Beta paths", kind: "paths" as const, repository: lib.name, paths: ["beta"] },
    { name: "Release", kind: "tags" as const, repository: tags.name, pattern: "v*" },
    { name: "Outcome", kind: "outcome" as const },
    { name: "Manual", kind: "manual" as const },
  ];
  const producers = definitions.map((definition, i) => {
    const owner = i < 3 ? b : c;
    const issue = owner.createIssue({ title: "Source " + definition.name });
    editSource(owner, issue.id, { action: "agree", definition }, "vp");
    return { owner, issue, definition };
  });
  c.updateIssue(producers[3]!.issue.id, { status: "done" });
  bumpSource(c, producers[4]!.issue.id, "First", "vp");
  const revisions = await Promise.all(producers.slice(0, 2).map(p => readGitRevision(p.definition as Extract<typeof definitions[number], { kind: "paths" }>)));
  const goal = a.createIssue({ title: "Rollout", kind: "milestone", acceptanceCriteria: ["One", "Two", "Three"] });
  const ms = a.milestones();
  for (let n = 0; n < 50; n++) {
    const owner = n < 30 ? a : n < 40 ? b : c;
    const ticket = owner.createIssue({ title: "Work " + n });
    const { issue, owner: producerOwner } = producers[n % 5]!;
    contract(owner, issue, ticket, n % 7 === 0 ? "may-affect" : "contract");
    const src = sourceOf(producerOwner, issue);
    const revision = n % 5 < 2 ? { commit: revisions[n % 5]!.commit, digest: revisions[n % 5]!.digest, number: revisions[n % 5]!.number }
      : n % 5 === 2 ? { commit: tagged, tag: "v1.0" } : { number: 1 };
    if (n % 3) verify(owner, ticket, src, revision);
    if (n % 4 === 0) owner.updateIssue(ticket.id, { status: "done" });
    ms.addMember(goal.id, owner === a ? ticket.id : ticket.identifier, {}, "vp");
    if (n < 3) ms.editCheckpoint(goal.id, { action: "add", checkpoint: n + 1, ticket: ticket.identifier }, "vp");
  }
  lib.commit("alpha/a.ts", "2", at(-1));
  tags.commit("src/index.ts", "draft", at(-1));

  const get = await serve();
  const path = `milestone?ws=alpha&ref=${goal.id}`;
  const page = await get(path);
  expect(page.coordination.readiness.rows).toHaveLength(3);
  expect(page.coordination.sources).toHaveLength(5);
  expect(page.coordination.behind).toEqual([expect.objectContaining({ revision: "r2", source: expect.objectContaining({ name: "Alpha paths" }) })]);
  for (let n = 0; n < 3; n++) await get(path);
  const times: number[] = [];
  for (let n = 0; n < 20; n++) {
    const started = performance.now();
    await get(path);
    times.push(performance.now() - started);
  }
  times.sort((x, y) => x - y);
  const p95 = times[Math.ceil(times.length * 0.95) - 1]!;
  console.log(`warm coordinated milestone read: p50 ${times[9]!.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`);
  expect(p95).toBeLessThan(150);
}, 60_000);
