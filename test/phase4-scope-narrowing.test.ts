import { chmodSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { workspaceAttention } from "../src/core/attention.js";
import { readTypedEdges } from "../src/core/cloud/coordination.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { changedFilesBetween, narrowFiles, readSourceChange } from "../src/core/coordination/source-change.js";
import { openDb } from "../src/core/db.js";
import { describeSchema, runMigrations } from "../src/core/migrations/runner.js";
import { WORKSPACE_TARGET } from "../src/core/migrations/workspace/index.js";
import { recordVerdict } from "../src/core/source-verdicts.js";
import { editSource } from "../src/core/sources.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { FIXTURES, withFixture } from "./fixtures/schema/support.js";
import { OlderBuildDevice } from "./fixtures/older-build.js";
import { Fleet } from "./fixtures/sync-machines.js";
import { contract, read, refOf, sourceOf, standingHome, verify } from "./fixtures/standing-support.js";

let env: ReturnType<typeof standingHome>;
beforeEach(() => { env = standingHome(); });
afterEach(() => env.close());

describe("watched paths", () => {
  it("adds nullable scope to fresh databases and preserves v37 edges", () => {
    const store = env.workspace("fds");
    expect(describeSchema(store.db, WORKSPACE_TARGET).current).toBe(42);
    expect(store.db.prepare("SELECT scope FROM relations").all()).toEqual([]);
    withFixture(FIXTURES.workspaceV6, path => {
      const db = openDb(path);
      try {
        runMigrations(db, { ...WORKSPACE_TARGET, migrations: WORKSPACE_TARGET.migrations.slice(0, 37) });
        const rows = db.prepare("SELECT * FROM relations ORDER BY id").all();
        expect(rows.length).toBeGreaterThan(0);
        expect(describeSchema(db, WORKSPACE_TARGET).pending).toEqual([38, 39, 40, 41, 42]);
        runMigrations(db, WORKSPACE_TARGET);
        expect(db.prepare("SELECT * FROM relations ORDER BY id").all()).toEqual(rows.map(row => ({ ...row, scope: null })));
      } finally { db.close(); }
    });
  });

  it.each(["local", "foreign"])("validates, updates and clears %s scope without replacing the edge", async location => {
    const store = env.workspace("fds");
    const owner = location === "local" ? store : env.workspace("api");
    const producer = store.createIssue({ title: "Source" });
    editSource(store, producer.id, { action: "agree", definition: {
      name: "Vocabulary", kind: "paths", repository: "github.com/team/fds", paths: ["schemas", "docs/**"],
    } }, "vp");
    const consumer = owner.createIssue({ title: "Consumer" });
    const pair = { producer: producer.identifier, consumer: consumer.id };
    const scope = [" ./schemas/equipment/** ", "schemas/equipment/**"];
    expect(() => owner.relation("set", { ...pair, type: "blocks", scope })).toThrow(/scope/i);
    expect(() => owner.relation("set", { ...pair, type: "contract", scope: ["../bad"] })).toThrow(/path/i);
    expect(() => owner.relation("set", { ...pair, type: "contract", scope: ["other/**"] })).toThrow(/other.*track/i);
    const watches = async () => (await read(owner, consumer)).uses(refOf(owner, consumer))[0]!.watches;
    for (const type of ["contract", "may-affect"]) {
      owner.relation("set", { ...pair, type, scope });
      expect(await watches()).toEqual(["schemas/equipment/**"]);
      owner.relation("set", { ...pair, type });
      expect(await watches()).toEqual(["schemas/equipment/**"]);
      owner.relation("scope", { ...pair, scope: ["docs/"] });
      expect(await watches()).toEqual(["docs/"]);
      expect(owner.relation("check", { ...pair, type }).scope).toEqual(["docs/"]);
      expect(owner.relation("scope", { ...pair, scope: ["docs/"] }).changed).toBe(false);
      owner.relation("scope", { ...pair, scope: [] });
      expect(await watches()).toEqual([]);
      owner.relation("set", { ...pair, type, scope });
      owner.relation("set", { ...pair, type, scope: null });
      expect(await watches()).toEqual([]);
      owner.relation("remove", { ...pair, type });
    }
  });

  it("bounds watched paths on a tags source that tracks a subset of its repository", () => {
    const store = env.workspace("fds");
    const producer = store.createIssue({ title: "Release" });
    editSource(store, producer.id, { action: "agree", definition: {
      name: "SDK", kind: "tags", repository: "github.com/team/fds", pattern: "v*", paths: ["sdk"],
    } }, "vp");
    const pair = { producer: producer.id, consumer: store.createIssue({ title: "Client" }).id, type: "contract" };
    expect(() => store.relation("set", { ...pair, scope: ["docs/**"] })).toThrow(/docs.*outside.*SDK/);
    expect(store.relation("set", { ...pair, scope: ["sdk/api/**"] }).scope).toEqual(["sdk/api/**"]);
  });

  it("syncs seeded local scope, incremental edits and clears on protocol 6", async () => {
    const repo = "5eed0000-0000-4000-8000-0000000001a2";
    const server = new FakeSyncServer({ repositoryId: repo });
    const fleet = new Fleet(server, repo);
    try {
      const a = fleet.machine("a");
      a.store.setSetting("labs.coordination", true, "vp", { via: "settings" });
      const producer = a.store.createIssue({ title: "Source" }).id;
      const consumer = a.store.createIssue({ title: "Consumer" }).id;
      a.store.relation("set", { producer, consumer, type: "contract", scope: ["one/"] });
      await a.sync();
      const b = fleet.machine("b");
      await b.sync();
      const saved = () => b.db.prepare("SELECT scope FROM relations WHERE blocked_id = ?").get(consumer)?.scope;
      expect(saved()).toBe('["one/"]');
      const older = new OlderBuildDevice(server, repo, "old", 37);
      const typed = readTypedEdges(a.db, consumer);
      expect(typed[0]).not.toHaveProperty("scope");
      const baseVersion = server.ops.filter(op => op.entity === "relation" && op.entityId === consumer).length;
      await older.push([{ entity: "relation", entityId: consumer, verb: "update", baseVersion, payload: { typed } }]);
      await a.sync();
      await b.sync();
      expect(saved()).toBe('["one/"]');
      for (const scope of [["two/**"], null]) {
        a.use();
        a.store.relation("scope", { producer, consumer, scope });
        await a.sync();
        b.use();
        await b.sync();
        expect(saved()).toBe(scope && JSON.stringify(scope));
      }
      a.use();
      a.store.relation("scope", { producer, consumer, scope: ["left/"] });
      b.use();
      b.store.relation("scope", { producer, consumer, scope: ["right/"] });
      await a.sync();
      await b.sync();
      await a.sync();
      const [conflict] = listConflicts(a.db);
      expect(conflict).toMatchObject({ entity: "relation", field: "scope" });
      resolveConflict(a.db, { id: conflict!.id, choice: "local" });
      await a.sync();
      await b.sync();
      expect(saved()).toBe('["left/"]');
    } finally { fleet.close(); }
  });
});

function history() {
  const repo = env.repository("fds");
  env.map(repo.name, repo.dir);
  const store = env.workspace("fds");
  const api = env.workspace("api");
  const producer = store.createIssue({ title: "Source" });
  const source = sourceOf(store, producer);
  editSource(store, producer.id, { action: "agree", definition: {
    name: "Vocabulary", kind: "paths", repository: repo.name, paths: ["schemas", "docs"],
  } }, "vp");
  const put = (path: string, content: string | Buffer) => {
    mkdirSync(dirname(join(repo.dir, path)), { recursive: true });
    writeFileSync(join(repo.dir, path), content);
  };
  const commit = (message: string) => {
    repo.git(["add", "-A"]);
    repo.git(["commit", "-m", message]);
    return repo.git(["rev-parse", "HEAD"]);
  };
  const consumer = (title: string, base: string, scope?: string[]) => {
    const ticket = api.createIssue({ title });
    api.relation("set", { producer: producer.identifier, consumer: ticket.id, type: "contract", scope });
    verify(api, ticket, source, { commit: base, number: 1 });
    api.updateIssue(ticket.id, { status: "done" });
    return ticket;
  };
  return { repo, store, api, producer, source, put, commit, consumer };
}

it("coalesces each consumer's own baseline, narrows before counting and keeps spared tickets out of the Inbox", async () => {
  const { api, store, producer, source, put, commit, consumer } = history();
  put("schemas/equipment/a", "old\nline\n");
  const r1 = commit("initial");
  const equipment = consumer("Equipment", r1, ["schemas/equipment/**"]);
  const exercise = consumer("Exercise", r1, ["schemas/exercise/"]);
  const ref = refOf(api, equipment);
  put("schemas/equipment/a", "new\nline\n");
  put("schemas/equipment/b", "new");
  for (let i = 0; i < 7; ++i) put("docs/rfc/" + i, "notes");
  const r2 = commit("update (#42)");
  const standing = await read(store, producer);
  const narrowed = { matched: 2, total: 9, spared: false, watches: ["schemas/equipment/**"] };
  expect(standing.uses(ref)[0]).toMatchObject({ state: "behind", narrowed });
  expect(standing.notices(ref)[0]).toMatchObject({ narrowed, note: expect.stringContaining("2 of 9 changed files match") });
  const spared = refOf(api, exercise);
  expect(standing.uses(spared)[0]).toMatchObject({ state: "current", hint: "r2 changed nothing it watches", narrowed: { spared: true } });
  expect(standing.notices(spared)).toEqual([]);
  expect(standing.producer(source.repositoryId + "/" + source.issueId)).toMatchObject({
    behindCount: 1, currentCount: 1, sparedCount: 1, usedBy: expect.arrayContaining([expect.objectContaining({ narrowed })]),
  });
  expect(workspaceAttention(api).find(row => row.kind === "behind_source")?.children).toEqual([
    expect.objectContaining({ identifier: equipment.identifier }),
  ]);
  const readChange = () => readSourceChange(api, { source: producer.identifier, forConsumers: [equipment.identifier] });
  const change = await readChange();
  expect(change).toMatchObject({ fromCommit: r1, toCommit: r2, totalFiles: 9, matchedCount: 2, prNumber: 42, commitCount: 1,
    consumers: expect.arrayContaining([expect.objectContaining({ identifier: exercise.identifier, state: "current", spared: true })]) });
  expect(change.files?.[0]?.hunks?.[0]?.lines).toEqual([
    { oldNo: 1, newNo: null, sign: "-", text: "old" },
    { oldNo: null, newNo: 1, sign: "+", text: "new" },
    { oldNo: 2, newNo: 2, sign: " ", text: "line" },
  ]);
  put("schemas/equipment/c", "added");
  const r3 = commit("third");
  expect(await readChange()).toMatchObject({ fromCommit: r1, toCommit: r3, totalFiles: 10, matchedCount: 3, commitCount: 2 });
  verify(api, equipment, source, { number: 2, commit: r2 });
  expect(await readChange()).toMatchObject({ fromCommit: r2, toCommit: r3, totalFiles: 1, matchedCount: 1, consumers: expect.arrayContaining([
    expect.objectContaining({ identifier: exercise.identifier, sameBaseAsSelected: false, baseCommit: r1, spared: true, totalCount: 10 }),
  ]) });
});

it("reads literal filenames, renames on either side, binary, deleted, mode-only and oversize changes", async () => {
  const { repo, store, producer, put, commit, consumer } = history();
  for (const file of ["before", "delete", "mode"]) put("schemas/" + file, file);
  const from = commit("before");
  consumer("Everything", from);
  renameSync(join(repo.dir, "schemas/before"), join(repo.dir, "schemas/after"));
  unlinkSync(join(repo.dir, "schemas/delete"));
  chmodSync(join(repo.dir, "schemas/mode"), 0o755);
  put("schemas/file\tname", "real\n");
  put("schemas/binary", Buffer.from([0, 5, 6]));
  put("schemas/long", "a\n".repeat(2001));
  put("schemas/wide", "a".repeat(256 * 1024 + 1));
  const to = commit("after");
  const files = await changedFilesBetween(repo.dir, from, to);
  expect(narrowFiles(files, null)).toMatchObject({ watchesWholeSource: true, matchedCount: 7, outsideFiles: [] });
  for (const path of ["schemas/b?fore", "schemas/after"]) {
    expect(narrowFiles(files, [path]).matchedFiles).toEqual([expect.objectContaining({
      oldPath: "schemas/before", path: "schemas/after", status: "renamed",
    })]);
  }
  const change = await readSourceChange(store, { source: producer.id });
  const file = (name: string) => change.files?.find(f => f.path === "schemas/" + name);
  expect(file("binary")).toMatchObject({ binary: true, added: null, removed: null, hunks: null });
  expect(file("delete")).toMatchObject({ status: "deleted", hunks: null });
  expect(file("mode")).toMatchObject({ status: "mode", hunks: null });
  expect(file("file\tname")).toMatchObject({ status: "added", added: 1, removed: 0 });
  for (const name of ["long", "wide"]) expect(file(name)).toMatchObject({
    tooLarge: true, hunks: null, tooLargeCommand: `git show ${to} -- schemas/${name}`,
    tooLargeUrl: `https://github.com/team/fds/blob/${to}/schemas/${name}`,
  });
});

it("keeps true counts past both the 300-header and 20-unfolded caps", async () => {
  const { store, producer, put, commit, consumer } = history();
  put("schemas/start", "initial");
  consumer("Everything", commit("before"));
  for (let i = 0; i < 305; i++) put("schemas/" + i, "added");
  put("schemas/70", "w".repeat(256 * 1024 + 1));
  commit("many");
  const change = await readSourceChange(store, { source: producer.identifier });
  expect(change).toMatchObject({ totalFiles: 305, matchedCount: 305 });
  expect(change.files).toHaveLength(300);
  expect(change.files?.filter(f => f.hunks !== null)).toHaveLength(20);
  expect(change.files?.find(f => f.path === "schemas/70")?.tooLarge).toBe(true);
});

it("keeps consumers and recorded baselines when the repository is absent", async () => {
  const store = env.workspace("fds");
  const producer = store.createIssue({ title: "Offline" });
  const ticket = store.createIssue({ title: "Importer" });
  editSource(store, producer.id, { action: "agree", definition: {
    name: "Offline", kind: "paths", repository: "github.com/team/missing", paths: ["schemas"],
  } }, "vp");
  contract(store, producer, ticket);
  verify(store, ticket, sourceOf(store, producer), { number: 1, commit: "a".repeat(40) });
  expect(await readSourceChange(store, { source: producer.identifier })).toMatchObject({
    state: "not_here", repository: "github.com/team/missing", files: null,
    consumers: [expect.objectContaining({ identifier: ticket.identifier, baseLabel: "r1" })],
  });
});

it.each(["cancelled", "unverified", "stale", "verified", "pinned", "withdrawn"])("re-evaluates a %s follow-up on the consumer's workspace", async outcome => {
  const { api, source, put, commit, consumer } = history();
  put("schemas/a", "one");
  const r1 = commit("first");
  const ticket = consumer("Importer", r1);
  const ref = refOf(api, ticket);
  put("schemas/a", "two");
  const revision = { number: 2, commit: commit("second") };
  const follow = api.createIssue({ title: "Adapt importer" });
  api.relation("set", { consumer: follow.id, producer: source.identifier, type: "contract" });
  const answer = recordVerdict(api, { consumer: ticket.id, source, kind: "follow_up", followUpIssueId: follow.id, ...revision }, "vp");
  const edge = async () => (await read(api, ticket)).uses(ref)[0];
  expect(await edge()).toMatchObject({ state: "follow_up", compatibility: { text: "Behind · follow-up " + follow.identifier }, followUpRef: follow.identifier });
  expect(workspaceAttention(api).filter(row => row.kind === "behind_source")).toEqual([]);
  if (outcome === "verified" || outcome === "withdrawn") verify(api, follow, source, revision);
  if (outcome === "withdrawn") recordVerdict(api, { consumer: ticket.id, source, kind: "withdraw", supersedes: answer.id }, "vp");
  if (outcome === "pinned") recordVerdict(api, { consumer: follow.id, source, kind: "pin", ...revision }, "vp");
  if (outcome === "stale") verify(api, follow, source, { number: 1, commit: r1 });
  api.updateIssue(follow.id, { status: outcome === "cancelled" ? "cancelled" : "done" });
  if (outcome === "verified" || outcome === "pinned") {
    const change = await readSourceChange(api, { source: source.identifier, forConsumers: [ticket.identifier] });
    expect(change.consumers).toContainEqual(expect.objectContaining({
      identifier: ticket.identifier, state: "verified", decidedLabel: "Verified (r2) via " + follow.identifier,
    }));
    expect(await edge()).toMatchObject({ state: "current", verifiedVia: follow.identifier, verification: {
      verdict: "Verified", text: "Verified (r2) via " + follow.identifier,
    } });
  } else {
    expect(await edge()).toMatchObject({ state: "behind", baseline: { label: "r1" } });
    expect((await read(api, ticket)).notices(ref)[0]?.kind).toBe("behind");
  }
});

it("narrows tag drafts against HEAD and restricts diffs to the source's paths", async () => {
  const { store, api, repo, put, commit } = history();
  const producer = store.createIssue({ title: "Release" });
  const source = sourceOf(store, producer);
  editSource(store, producer.id, { action: "agree", definition: {
    name: "Release", kind: "tags", pattern: "v*", paths: ["schemas"], repository: repo.name, nextRelease: "v1.1",
  } }, "vp");
  put("schemas/equipment/a", "one");
  const r1 = commit("release");
  repo.git(["tag", "v1.0"]);
  const issue = api.createIssue({ title: "Equipment" });
  api.relation("set", { producer: producer.identifier, consumer: issue.id, type: "may-affect", scope: ["schemas/equipment/"] });
  verify(api, issue, source, { tag: "v1.0", commit: r1 });
  put("schemas/other", "new");
  put("docs/outside", "other");
  const draft = commit("draft");
  const edge = async () => (await read(api, issue)).uses(refOf(api, issue))[0];
  expect(await edge()).toMatchObject({ state: "current", narrowed: { spared: true, total: 1 } });
  const options = { source: "fds:" + producer.identifier, forConsumers: [issue.identifier] };
  const change = await readSourceChange(api, options);
  expect(change).toMatchObject({ draft: true, toCommit: draft, totalFiles: 1, matchedCount: 0,
    files: [{ path: "schemas/other", inScope: false, hunks: null }] });
  expect((await readSourceChange(api, { ...options, includeAll: true, to: "draft" })).files?.[0]?.hunks).toHaveLength(1);
  expect(await readSourceChange(api, { ...options, to: "v1.0" })).toMatchObject({ draft: false, totalFiles: 0 });
  put("schemas/equipment/a", "two");
  commit("draft again");
  expect(await edge()).toMatchObject({ state: "may_be_behind", narrowed: { matched: 1, total: 2 } });
  repo.git(["tag", "v1.1"]);
  expect(await edge()).toMatchObject({ state: "behind", narrowed: { matched: 1, total: 2 } });
});
