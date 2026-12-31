import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceAttention } from "../src/core/attention.js";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import {
  activeDeferralFor, clearOverlapDecision, detectObservedOverlaps, listWorkspaceOverlaps,
  pairKeyOf, pathsOverlap, predictOverlap, recordOverlapDecision, releaseRequestedFor, worklogPaths,
} from "../src/core/coordination/overlap.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { initWorkspace } from "../src/core/workspace.js";
import { openDb } from "../src/core/db.js";
import { describeSchema, runMigrations } from "../src/core/migrations/runner.js";
import { WORKSPACE_TARGET } from "../src/core/migrations/workspace/index.js";
import { planRowsOf } from "../src/core/plan-rows.js";
import { parsePlanMarkdown } from "../src/core/plan-sections.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";
import { FIXTURES, withFixture } from "./fixtures/schema/support.js";
import { Fleet } from "./fixtures/sync-machines.js";

const stores: WorkspaceStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.db.close();
});

function memory() {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  const store = new WorkspaceStore(db, "test", "TST");
  stores.push(store);
  return store;
}

describe("scheduling storage", () => {
  it("creates a fresh workspace with the partial decision index and validated policy", () => {
    const store = memory();
    expect(describeSchema(store.db, WORKSPACE_TARGET).current).toBe(42);
    expect(store.db.prepare("SELECT sql FROM sqlite_master WHERE name='overlap_decisions_issue_idx'").get()?.sql).toContain("WHERE cleared_at IS NULL");
    expect(store.getSetting("queue.overlapPolicy")).toBe("warn");
    expect(() => store.setSetting("queue.overlapPolicy", "refuse")).toThrow(/warn, hold/);
    store.setSetting("queue.overlapPolicy", "hold");
    expect(store.getSetting("queue.overlapPolicy")).toBe("hold");
  });

  it("preserves tickets and taken work when migrating a populated v36 workspace", () => {
    withFixture(FIXTURES.workspaceV6, path => {
      const db = openDb(path);
      try {
        runMigrations(db, { ...WORKSPACE_TARGET, migrations: WORKSPACE_TARGET.migrations.slice(0, 36) });
        const issue = db.prepare("SELECT id, identifier FROM issues LIMIT 1").get()!;
        db.exec(`INSERT INTO runs(id,actor,scope_kind,scope_key,state,started_at,updated_at)
          VALUES ('run','worker','queue','queue','active','now','now')`);
        db.prepare("INSERT INTO run_tickets(run_id,seq,issue_id,identifier,taken_at) VALUES ('run',1,?,?,'now')").run(issue.id!, issue.identifier!);
        expect(describeSchema(db, WORKSPACE_TARGET).pending).toEqual([37, 38, 39, 40, 41, 42]);
        runMigrations(db, WORKSPACE_TARGET);
        expect(db.prepare("SELECT id, identifier, paths FROM issues WHERE id=?").get(issue.id!)).toEqual({ ...issue, paths: null });
        expect(db.prepare("SELECT actor, started_by, scope_milestone_ref FROM runs").get()).toEqual({ actor: "worker", started_by: null, scope_milestone_ref: null });
        expect(db.prepare("SELECT issue_id, workspace, speculative FROM run_tickets").get()).toEqual({ issue_id: issue.id, workspace: null, speculative: null });
      } finally { db.close(); }
    });
  });

  it("normalizes, deduplicates and clears paths and rejects non-relative paths", () => {
    const store = memory();
    const issue = store.createIssue({ title: "Files", paths: [" ./src/a.ts ", "src/a.ts", "schema/**"] });
    expect(store.getIssue(issue.id).paths).toEqual(["src/a.ts", "schema/**"]);
    for (const bad of ["", " ", "./", "src/../a", "../b", "/etc", "C:\\a", "..\\a"]) {
      expect(() => store.updateIssue(issue.id, { paths: [bad] })).toThrow(/path/i);
    }
    expect(store.updateIssue(issue.id, { paths: [] }).paths).toBeUndefined();
    expect(store.db.prepare("SELECT paths FROM issues").get()).toEqual({ paths: null });
  });

  it("carries Markdown and plan row paths through Scaffold, sync, edit and clear", async () => {
    const repo = "5eed0000-0000-4000-8000-0000000001a2";
    const fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
    try {
      const a = fleet.machine("a");
      const plan = a.store.plan();
      plan.upgradeRecords();
      const parsed = parsePlanMarkdown("## Task breakdown\n| Key | Task | Paths |\n|---|---|---|\n| 1 | Build | `./src/**`, schemas/** |");
      const paths = parsed.sections.breakdown[0]!.paths;
      expect(paths).toEqual(["src/**", "schemas/**"]);
      const idea = plan.capture({ title: "Ship", maturity: "shaped", plan: { ...READY_PLAN,
        breakdown: [{ ...READY_PLAN.breakdown![0]!, paths }] } }, "vp", { person: { via: "plan_view" } });
      const preview = plan.scaffoldPreview(idea.id);
      const id = plan.scaffold(idea.id, preview.fingerprint, "worker").tasks[0]!.existing!;
      expect(a.store.getIssue(id).paths).toEqual(paths);
      await a.sync();
      const b = fleet.machine("b");
      await b.sync();
      expect(b.store.getIssue(id).paths).toEqual(paths);
      expect(planRowsOf(b.db, idea.id)[0]?.paths).toEqual(paths);
      for (const next of [["./lib/file.ts"], []]) {
        a.use();
        a.store.updateIssue(id, { paths: next });
        await a.sync();
        b.use();
        await b.sync();
        expect(b.store.getIssue(id).paths).toEqual(next.length ? ["lib/file.ts"] : undefined);
      }
    } finally { fleet.close(); }
  });
});

describe("file evidence", () => {
  it("only reads file tokens from Files touched", () => {
    expect(worklogPaths([
      "## Done", "- ignored.ts", "## Files touched", "- `src/a.ts` — new enum", "* ./src/b.ts (new)",
      "1. packages/api/schema.json — changed", "README.md, src/b.ts", "Reviewed `docs/guide.md` and `tools/x.ts`.",
      "none", "- n/a", "- N/A", "- This is a sentence.", "No changes to src/foo.ts", "- https://example.org/a",
      "- ../escape.ts", "- src/a.ts", "## Notes", "- unrelated.ts",
    ].join("\n"))).toEqual(["src/a.ts", "src/b.ts", "packages/api/schema.json", "README.md", "docs/guide.md", "tools/x.ts"]);
  });

  it.each([
    ["src/a.ts", "src/a.ts", true], ["src/a.ts", "src/b.ts", false], ["dir/", "directory/a", false],
    ["dir/", "dir", false], ["dir/", "dir/sub/a", true], ["src/*.ts", "src/sub/a.ts", false], ["src/?.ts", "src/a.ts", true],
    ["src/?.ts", "src/ab.ts", false], ["src/**/*.ts", "src/a.ts", true], ["src/**", "src/a/b.ts", true],
    ["src/**/a*.ts", "src/x/*b.ts", true], ["lib/*.ts", "lib/*.js", false], ["lib/a*/x", "lib/b*/x", false],
    ["**/models/*.ts", "packages/**/item.*", true],
  ] as const)("matches %s against %s symmetrically", (a, b, expected) => {
    expect(pathsOverlap(a, b)).toBe(expected);
    expect(pathsOverlap(b, a)).toBe(expected);
  });
});

function live(store: WorkspaceStore, title: string, paths?: string[]) {
  return store.checkoutIssue(store.createIssue({ title, paths }).id, title);
}

describe("overlap policy and handoff", () => {
  it("skips unknown predictions and uses only the current worklog when resuming", () => {
    const store = memory();
    const candidate = store.createIssue({ title: "Resume" });
    const other = live(store, "worker", ["src/**"]);
    expect(predictOverlap(store, candidate)).toMatchObject({ checked: false, predictionSkipped: "no_declared_paths_or_branch", policy: "warn", overlaps: [] });
    writeCheckpoint(store, candidate.id, { filesTouched: "src/a.ts" }, "ada");
    expect(predictOverlap(store, candidate)).toMatchObject({ checked: true, held: false, overlaps: [{
      other: { identifier: other.identifier }, files: ["src/a.ts"], matches: [{ issue: { source: "worklog" }, other: { source: "declared" } }],
    }] });
    store.setSetting("queue.overlapPolicy", "hold");
    expect(predictOverlap(store, candidate).held).toBe(true);
    writeCheckpoint(store, candidate.id, { filesTouched: "lib/b.ts" }, "ada");
    expect(predictOverlap(store, candidate)).toMatchObject({ checked: true, held: false, overlaps: [] });
    expect(detectObservedOverlaps(store, candidate).overlaps).toEqual([]);
  });

  it("takes no files from a retracted worklog, whatever text its row carries", () => {
    const store = memory();
    store.setSetting("labs.retraction", true, "vp", { via: "settings" });
    const candidate = store.createIssue({ title: "Resume" });
    const other = live(store, "worker", ["src/**"]);
    writeCheckpoint(store, candidate.id, { filesTouched: "src/a.ts" }, "ada");
    expect(predictOverlap(store, candidate).overlaps).toHaveLength(1);
    const { body } = store.getDocument(candidate.id, "worklog");
    store.retractDocument(candidate.id, "worklog", { reason: "wrong ticket", person: { via: "test" } }, "vp");
    store.db.prepare("UPDATE document_revisions SET body = ? WHERE retracted = 1").run(body);
    expect(predictOverlap(store, candidate)).toMatchObject({ checked: false, predictionSkipped: "no_declared_paths_or_branch", overlaps: [] });
    // Nor does the queue read such a ticket's files at all.
    const read = vi.spyOn(store, "issuesById");
    store.queue().effectiveQueue();
    const asked = read.mock.calls.flatMap(([ids]) => [...ids]);
    expect(asked).toContain(other.id);
    expect(asked).not.toContain(candidate.id);
  });

  it("keys Proceed by both tickets and the exact shared file set, including on prediction", () => {
    const store = memory();
    const a = live(store, "worker-a", ["src/**"]);
    const b = live(store, "worker-b", ["src/x.ts"]);
    const pair = listWorkspaceOverlaps(store).overlaps[0]!;
    expect(pairKeyOf("b", "2", "a", "1", ["x", "y"])).toBe(pairKeyOf("a", "1", "b", "2", ["y", "x"]));
    const input = { issueId: a.id, otherRepositoryId: pair.other.repositoryId, otherIssueId: b.id,
      otherIdentifier: b.identifier, files: pair.files, decision: "proceed" as const, actor: "vp" };
    expect(() => recordOverlapDecision(store, { ...input, actor: "worker-a" })).toThrow(/person/);
    const decision = recordOverlapDecision(store, { ...input, person: { via: "autopilot" } });
    expect(decision.pairKey).toBe(pair.pairKey);
    expect(listWorkspaceOverlaps(store)).toMatchObject({ overlaps: [], decisions: [{ decision: "proceed" }] });
    expect(predictOverlap(store, a, { policy: "hold" }).held).toBe(false);
    expect(detectObservedOverlaps(store, b).overlaps).toEqual([]);
    store.updateIssue(b.id, { paths: ["src/x.ts", "src/y.ts"] });
    expect(predictOverlap(store, a).overlaps[0]?.files).toEqual(["src/x.ts", "src/y.ts"]);
    clearOverlapDecision(store, { pairKey: decision.pairKey, actor: "vp", person: { via: "autopilot" } });
    expect(store.listEvents(0, 100).filter(e => e.kind.startsWith("overlap_")).map(e => e.kind))
      .toEqual(["overlap_proceeded", "overlap_decision_cleared"]);
  });

  it("asks for release only on the deferred claim, without refusing or ending any work", () => {
    const store = memory();
    const a = live(store, "ada");
    const b = live(store, "bob", ["src/a.ts"]);
    const first = writeCheckpoint(store, a.id, { filesTouched: "src/a.ts" }, "ada");
    const pair = first.overlapWarnings![0]!;
    recordOverlapDecision(store, { issueId: a.id, otherRepositoryId: pair.other.repositoryId, otherIssueId: b.id,
      otherIdentifier: b.identifier, files: pair.files, decision: "defer", actor: "vp", person: { via: "autopilot" } });
    expect(releaseRequestedFor(store, b.id)).toBeNull();
    expect(store.listEvents(0, 100).map(e => e.kind)).toContain("overlap_deferred");
    for (const result of [
      writeCheckpoint(store, a.id, { filesTouched: "src/a.ts" }, "ada"),
      setTicketBranch(store, a.id, { branch: "feature/a" }, "ada"),
      store.recordAttemptEvent(a.id, "heartbeat", "ada"),
    ]) {
      expect(result).toMatchObject({ overlapWarnings: [{ files: ["src/a.ts"] }],
        releaseRequested: { otherIdentifier: b.identifier, otherWorkspace: store.slug, files: ["src/a.ts"], by: "vp" } });
    }
    expect(store.getIssue(a.id).checkoutAgent).toBe("ada");
    store.releaseIssue(a.id, "ada");
    expect(releaseRequestedFor(store, a.id)).toBeNull();
    expect(activeDeferralFor(store, a.id)?.otherIssueId).toBe(b.id);
    store.releaseIssue(b.id, "bob");
    expect(activeDeferralFor(store, a.id)).toBeNull();
  });

  it("leaves decisions and their local events off the wire", async () => {
    const repo = "5eed0000-0000-4000-8000-0000000001a2";
    const fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
    try {
      const a = fleet.machine("a");
      const left = live(a.store, "left", ["a.ts"]);
      const right = live(a.store, "right", ["a.ts"]);
      await a.sync();
      const before = a.db.prepare("SELECT count(*) AS n FROM sync_outbox").get();
      recordOverlapDecision(a.store, { issueId: left.id, otherRepositoryId: repo, otherIssueId: right.id,
        otherIdentifier: right.identifier, files: ["a.ts"], decision: "proceed", actor: "vp", person: { via: "autopilot" } });
      expect(a.db.prepare("SELECT count(*) AS n FROM sync_outbox").get()).toEqual(before);
      await a.sync();
      const b = fleet.machine("b");
      await b.sync();
      expect(b.db.prepare("SELECT * FROM overlap_decisions").all()).toEqual([]);
      expect(b.db.prepare("SELECT * FROM events WHERE kind LIKE 'overlap_%'").all()).toEqual([]);
    } finally { fleet.close(); }
  });

  it("keeps all three writes even if the overlap reader fails", () => {
    const store = memory();
    const a = live(store, "ada", ["src/a.ts"]);
    store.db.exec("DROP TABLE overlap_decisions");
    expect(writeCheckpoint(store, a.id, { filesTouched: "src/a.ts" }, "ada").revision).toBe(1);
    expect(setTicketBranch(store, a.id, { branch: "feature/a" }, "ada").changed).toBe(true);
    store.recordAttemptEvent(a.id, "heartbeat", "ada");
    expect(store.db.prepare("SELECT count(*) AS n FROM attempt_heartbeats").get()?.n).toBe(1);
    expect(store.getIssue(a.id).checkoutAgent).toBe("ada");
  });
});

function git(dir: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", ...args], { cwd: dir, encoding: "utf8" }).trim();
}

function scratch() {
  const root = mkdtempSync(join(tmpdir(), "staple-overlap-"));
  const home = process.env.STAPLE_HOME;
  const trace = process.env.GIT_TRACE;
  process.env.STAPLE_HOME = join(root, "home");
  const close = () => {
    if (home === undefined) delete process.env.STAPLE_HOME;
    else process.env.STAPLE_HOME = home;
    if (trace === undefined) delete process.env.GIT_TRACE;
    else process.env.GIT_TRACE = trace;
    rmSync(root, { recursive: true, force: true });
  };
  function repo(name: string, remote?: string) {
    const dir = join(root, name);
    mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main");
    git(dir, "commit", "-qm", "base", "--allow-empty");
    if (remote) git(dir, "remote", "add", "origin", remote);
    return dir;
  }
  function workspace(dir: string, slug: string) {
    const { store } = initWorkspace({ dir, slug });
    stores.push(store);
    return store;
  }
  return { root, close, repo, workspace };
}

describe("Git evidence and workspace boundaries", () => {
  it("keeps an open stack parent actionable against another writer until the shared path lands", () => {
    const { close, repo, workspace } = scratch();
    try {
      const dir = repo("app");
      const store = workspace(dir, "app");
      const commit = (file: string, text: string) => {
        writeFileSync(join(dir, file), text);
        git(dir, "add", file);
        git(dir, "commit", "-qm", text);
      };
      git(dir, "switch", "-qc", "parent");
      commit("a.ts", "shared");
      git(dir, "switch", "-qc", "child");
      commit("b.ts", "own work");
      const review = live(store, "review");
      setTicketBranch(store, review.id, { branch: "child" }, "review");
      store.updateIssue(review.id, { status: "in_review" }, "review");
      const work = live(store, "worker", ["a.ts"]);
      const meta = () => workspaceAttention(store).find(r => r.kind === "overlap")?.meta;
      expect(meta()?.inherited).toBe(false);
      const links = store.externalLinks();
      const pr = (n: number, headBranch: string) => links.link(review.id, {
        ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: String(n), kind: "pull_request" },
        key: "team/app#" + n, url: "https://github.com/team/app/pull/" + n, title: headBranch,
        body: null, fetchedAt: "2026-12-01T00:00:00Z", status: { id: "open", name: "Open" },
        pullRequest: { headBranch, headSha: git(dir, "rev-parse", headBranch), checks: null },
      }, "review").resource.id;
      const parent = pr(1, "parent");
      links.setStack(review.id, pr(2, "child"), { parentResourceId: parent, position: 1 }, "review");
      // The only ticket representing the unmerged parent is the child. The path
      // still conflicts with a parallel writer even though the child did not edit it.
      git(dir, "switch", "-qc", "parallel", "main");
      commit("a.ts", "different change");
      setTicketBranch(store, work.id, { branch: "parallel" }, "worker");
      expect(() => git(dir, "merge-tree", "--write-tree", "child", "parallel")).toThrow();
      expect(meta()).toMatchObject({ state: "warning", inherited: false });
      git(dir, "switch", "-q", "child");
      const pair = meta()!.pair!;
      const child = [pair.issue, pair.other].find(ticket => ticket.issueId === review.id);
      expect(child?.pullRequests).toEqual(["team/app#2"]);
      // Only the comparison against the verified parent itself is redundant.
      const parentTicket = live(store, "parent writer");
      setTicketBranch(store, parentTicket.id, { branch: "parent" }, "parent writer");
      const inherited = workspaceAttention(store).filter(r => r.kind === "overlap" && r.meta?.inherited);
      expect(inherited).toHaveLength(1);
      const duplicate = inherited[0]!.meta!.pair!;
      expect(new Set([duplicate.issue.issueId, duplicate.other.issueId])).toEqual(new Set([review.id, parentTicket.id]));
      store.updateIssue(parentTicket.id, { status: "done" }, "parent writer");
      // Drift makes the recorded PR head uncertain. A squash with identical target content
      // is independent evidence even if history still includes the old commit.
      commit("c.ts", "new head");
      expect(meta()?.inherited).toBe(false);
      git(dir, "switch", "-q", "main");
      commit("d.ts", "independent release");
      commit("a.ts", "shared");
      expect(meta()?.inherited).toBe(true);
      expect(detectObservedOverlaps(store, work).overlaps[0]?.files).toEqual(["a.ts"]);
      store.updateIssue(work.id, { paths: ["a.ts", "b.ts"] });
      expect(meta()?.inherited).toBe(false);
      store.updateIssue(work.id, { paths: ["a.ts"] });
      writeCheckpoint(store, review.id, { filesTouched: "a.ts" }, "review");
      expect(meta()?.inherited).toBe(false);
      writeCheckpoint(store, review.id, { filesTouched: "none" }, "review");
      store.updateIssue(review.id, { paths: ["a.ts"] });
      expect(meta()?.inherited).toBe(false);
    } finally { close(); }
  });

  it("distinguishes held queue work from active warnings and a requested handoff", () => {
    const store = memory();
    const other = live(store, "ada", ["a.ts"]);
    const issue = store.createIssue({ title: "Candidate", paths: ["a.ts"] });
    store.queue().enqueue(issue.id);
    const pairs = () => workspaceAttention(store).filter(row => row.kind === "overlap");
    expect(pairs()).toEqual([]);
    store.setSetting("queue.overlapPolicy", "hold");
    expect(pairs()).toMatchObject([{ ref: issue.identifier, meta: {
      state: "held", policy: "hold", otherIdentifier: other.identifier, issueWorkspace: store.slug,
    } }]);
    store.setSetting("queue.overlapPolicy", "warn");
    store.checkoutIssue(issue.id, "lee");
    store.setSetting("queue.overlapPolicy", "hold");
    const [warning] = pairs();
    expect(warning?.meta?.state).toBe("warning");
    recordOverlapDecision(store, { ...warning!.meta!, actor: "vp", person: { via: "web" }, decision: "defer" });
    expect(pairs()).toMatchObject([{ meta: { state: "deferred", deferredIdentifier: issue.identifier } }]);
    store.releaseIssue(issue.id, "lee");
    expect(pairs()).toMatchObject([{ meta: { state: "deferred", deferredIdentifier: issue.identifier } }]);
    store.releaseIssue(other.id, "ada");
    expect(pairs()).toEqual([]);
  });

  it("only surfaces the actual queue gate when a deferral preempts another possible hold", () => {
    const store = memory();
    const first = live(store, "ada", ["a.ts"]);
    const second = live(store, "lee", ["b.ts"]);
    const issue = store.createIssue({ title: "Candidate", paths: ["a.ts", "b.ts"] });
    store.queue().enqueue(issue.id);
    store.setSetting("queue.overlapPolicy", "hold");
    const pairs = () => workspaceAttention(store).filter(row => row.kind === "overlap");
    const held = pairs();
    expect(held).toHaveLength(2);
    const selected = held.find(row => row.meta?.otherIdentifier === first.identifier)!;
    recordOverlapDecision(store, { ...selected.meta!, actor: "vp", person: { via: "web" }, decision: "defer" });
    expect(pairs()).toMatchObject([{ dismissible: false, meta: { state: "deferred", otherIdentifier: first.identifier } }]);
    store.releaseIssue(first.id, "ada");
    expect(pairs()).toMatchObject([{ dismissible: false, meta: { state: "held", otherIdentifier: second.identifier } }]);
  });

  it("observes an unmerged review branch in the Inbox under hold without blocking pickup", () => {
    const { close, repo, workspace } = scratch();
    try {
      const dir = repo("app");
      const store = workspace(dir, "app");
      store.setSetting("labs.coordination", true, "vp", { via: "settings" });
      store.setSetting("queue.overlapPolicy", "hold", "vp");
      const base = git(dir, "rev-parse", "HEAD");
      git(dir, "switch", "-qc", "topic");
      writeFileSync(join(dir, "a.ts"), "a");
      git(dir, "add", "a.ts");
      git(dir, "commit", "-qm", "change a");
      const review = live(store, "ada");
      setTicketBranch(store, review.id, { branch: "topic", base }, "ada");
      store.updateIssue(review.id, { status: "in_review" }, "ada");
      const next = store.createIssue({ title: "Edit a", paths: ["a.ts"] });
      expect(predictOverlap(store, next)).toMatchObject({ policy: "hold", held: false, overlaps: [] });
      const active = store.checkoutIssue(next.id, "lee");
      const scan = detectObservedOverlaps(store, active);
      expect(scan).toMatchObject({ policy: "hold", overlaps: [{ other: { issueId: review.id }, files: ["a.ts"] }] });
      const pairKey = scan.overlaps[0]!.pairKey;
      expect(listWorkspaceOverlaps(store).overlaps).toMatchObject([{ pairKey }]);
      expect(workspaceAttention(store).filter(row => row.kind === "overlap")).toMatchObject([{ group: "overlap:" + pairKey }]);
      git(dir, "branch", "-f", "main", "HEAD");
      expect(listWorkspaceOverlaps(store).overlaps).toEqual([]);
    } finally { close(); }
  });

  it("caches a branch diff by commit, reads tracking refs and notes missing branches", () => {
    const { root, close, repo, workspace } = scratch();
    try {
      const dir = repo("app");
      const store = workspace(dir, "app");
      const base = git(dir, "rev-parse", "HEAD");
      git(dir, "switch", "-qc", "topic");
      writeFileSync(join(dir, "a.ts"), "a");
      git(dir, "add", "a.ts");
      git(dir, "commit", "-qm", "add a");
      const claim = live(store, "ada");
      store.addComment(claim.id, "Branch pointer: branch topic, base " + base, "ada");
      const candidate = store.createIssue({ title: "Change TypeScript sources", paths: ["*.ts"] });
      const trace = process.env.GIT_TRACE = join(root, "git-trace");
      for (let poll = 0; poll < 2; poll++) {
        expect(predictOverlap(store, candidate).overlaps[0]).toMatchObject({ files: ["a.ts"],
          matches: [{ other: { path: "a.ts", source: "branch", branchName: "topic", at: expect.any(String) } }] });
      }
      expect(readFileSync(trace, "utf8").match(/git diff /g)).toHaveLength(1);
      writeFileSync(join(dir, "b.ts"), "b");
      git(dir, "add", "b.ts");
      git(dir, "commit", "-qm", "add b");
      git(dir, "update-ref", "refs/remotes/upstream/remote-only", "HEAD");
      setTicketBranch(store, claim.id, { branch: "remote-only", base: "abcdef1" }, "ada");
      expect(predictOverlap(store, candidate).overlaps[0]?.files).toEqual(["a.ts", "b.ts"]);
      store.updateIssue(claim.id, { status: "in_review", paths: ["a.ts"] }, "ada");
      expect(predictOverlap(store, candidate, { policy: "hold" }).overlaps).toEqual([]);
      expect(predictOverlap(store, candidate).overlaps).toHaveLength(1);
      git(dir, "branch", "-f", "main", "HEAD");
      expect(predictOverlap(store, candidate).overlaps).toEqual([]);
      setTicketBranch(store, claim.id, { branch: "elsewhere" }, "ada");
      expect(predictOverlap(store, candidate).overlaps[0]?.files).toEqual(["a.ts"]);
      expect(predictOverlap(store, candidate).uncheckedBranches).toEqual([{
        identifier: claim.identifier, workspace: store.slug, branch: "elsewhere", reason: "branch_not_on_this_computer",
      }]);
    } finally { close(); }
  });

  it("reads a peer's worklog, not a retracted one, and still reads a peer nobody migrated", () => {
    const { root, close, repo, workspace } = scratch();
    try {
      const dir = repo("app");
      const sibling = join(root, "sibling");
      git(dir, "worktree", "add", "-q", "-b", "side", sibling);
      const store = workspace(dir, "app");
      const candidate = live(store, "ada", ["src/**"]);
      const peer = workspace(sibling, "side");
      const theirs = live(peer, "side");
      writeCheckpoint(peer, theirs.id, { filesTouched: "src/a.ts" }, "side");
      const files = () => detectObservedOverlaps(store, candidate).overlaps.map((pair) => pair.files);
      expect(files()).toEqual([["src/a.ts"]]);
      const retracted = (to: 0 | 1) => peer.db.prepare("UPDATE document_revisions SET retracted = ?").run(to);
      retracted(1);
      expect(files()).toEqual([]);
      retracted(0);
      // As an older build left it: the column is not there to ask about.
      peer.db.exec("ALTER TABLE document_revisions DROP COLUMN retracted");
      expect(files()).toEqual([["src/a.ts"]]);
    } finally { close(); }
  });

  it("limits hub reads to matching worktrees, nested workspaces and equivalent remote URLs", () => {
    const { root, close, repo, workspace } = scratch();
    try {
      const dir = repo("app", "git@github.com:Org/APP.git");
      const sibling = join(root, "sibling");
      git(dir, "worktree", "add", "-q", "-b", "side", sibling);
      const store = workspace(dir, "app");
      const candidate = live(store, "ada", ["schema/**"]);
      for (const [slug, path] of [
        ["side", sibling], ["nested", join(dir, "pkg")], ["clone", repo("another", "https://github.com/org/app")],
        ["unrelated", repo("unrelated", "https://github.com/org/other")],
      ] as const) live(workspace(path, slug), slug, ["schema/file.json"]);
      const pairs = detectObservedOverlaps(store, candidate).overlaps;
      expect(pairs.map(pair => pair.other.workspace).sort()).toEqual(["clone", "nested", "side"]);
      const { other, files } = pairs.find(pair => pair.other.workspace === "nested")!;
      const nested = stores.find(peer => peer.slug === "nested")!;
      recordOverlapDecision(store, { issueId: candidate.id, otherRepositoryId: other.repositoryId, otherIssueId: other.issueId,
        otherIdentifier: other.identifier, files, decision: "defer", actor: "vp", person: { via: "autopilot" } });
      expect(releaseRequestedFor(store, candidate.id)?.otherWorkspace).toBe("nested");
      nested.releaseIssue(other.issueId, "nested");
      expect(activeDeferralFor(store, candidate.id)).toBeNull();
    } finally { close(); }
  });
});
