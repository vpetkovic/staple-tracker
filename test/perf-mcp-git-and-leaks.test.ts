import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { catchupReport } from "../src/core/catchup.js";
import { branchReader, gitDirectory } from "../src/core/coordination/overlap-git.js";
import { Hub } from "../src/core/hub.js";
import { draftIdentifier, publicOutput, publicValue } from "../src/core/plan.js";
import { writeTicketBranch } from "../src/core/ticket-branch.js";
import { initWorkspace, resolveWorkspace } from "../src/core/workspace.js";
import { McpWorkspaceCache } from "../src/mcp-workspace-cache.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("queuedBy small-batch recursive CTE parity with full gateWalkIndex", () => {
  it("matches full gateWalkIndex across nested epics, partial releases, recalls, emptied parents, and done intermediates", () => {
    const root = makeTempDir("staple-queuedby-parity-");
    const prevHome = process.env.STAPLE_HOME;
    process.env.STAPLE_HOME = join(root, "home");
    try {
      const wsDir = join(root, "ws");
      mkdirSync(wsDir, { recursive: true });
      const { dbPath } = initWorkspace({ dir: wsDir, slug: "parity" });
      const { store } = resolveWorkspace({ db: dbPath });
      try {
        // Outer gated program -> inner gated epic + released epic + emptied-out epic
        const program = store.createIssue({ title: "Program", kind: "epic", createdBy: "agent" });
        const innerGated = store.createChild(program.id, { title: "Inner gated epic", kind: "epic", createdBy: "agent" });
        const innerLeaf = store.createChild(innerGated.id, { title: "Inner leaf", kind: "task", createdBy: "agent" });
        const innerReleasedLeaf = store.createChild(innerGated.id, { title: "Inner released leaf", kind: "task", createdBy: "agent" });

        const releasedEpic = store.createChild(program.id, { title: "Released epic", kind: "epic", createdBy: "agent" });
        const releasedChild = store.createChild(releasedEpic.id, { title: "Released child", kind: "task", createdBy: "agent" });
        const recalledChild = store.createChild(releasedEpic.id, { title: "Recalled child", kind: "task", createdBy: "agent" });

        // Parent with only done children -> NOT eligible (emptied-out parent)
        const emptiedEpic = store.createChild(program.id, { title: "Emptied epic", kind: "epic", createdBy: "agent" });
        const doneChild = store.createChild(emptiedEpic.id, { title: "Done child", kind: "task", createdBy: "agent" });
        store.updateIssue(doneChild.id, { status: "done" }, "agent");

        // Parent with done intermediate that STILL has an open grandchild -> STILL eligible
        const deepEpic = store.createChild(program.id, { title: "Deep epic", kind: "epic", createdBy: "agent" });
        const doneMid = store.createChild(deepEpic.id, { title: "Done mid", kind: "epic", createdBy: "agent" });
        const openGrandchild = store.createChild(doneMid.id, { title: "Open grandchild", kind: "task", createdBy: "agent" });
        store.updateIssue(doneMid.id, { status: "done" }, "agent");
        // Re-open deepEpic (parent status derivation marks it done when its direct child doneMid completes)
        store.updateIssue(deepEpic.id, { status: "todo" }, "agent");

        // Gate both program and innerGated
        store.gateIssue(program.id, { owner: "vp" }, "agent");
        store.gateIssue(innerGated.id, { owner: "lead" }, "agent");

        // Partial release on program for releasedEpic, then recall recalledChild from program's gate
        store.approveGate(program.id, { children: [releasedEpic.id] }, "vp");
        store.recallGate(program.id, [recalledChild.id], "vp");

        // Partial release on innerGated for innerReleasedLeaf (should now be queued behind program, NOT innerGated!)
        store.approveGate(innerGated.id, { children: [innerReleasedLeaf.id] }, "lead");

        // Add 70 ungated filler tasks so passing allIds (> 64) forces the full gateWalkIndex path
        const fillerIds: string[] = [];
        for (let i = 0; i < 70; i++) {
          fillerIds.push(store.createIssue({ title: `Filler ${i}`, kind: "task", createdBy: "agent" }).id);
        }

        const interesting = [
          program.id,
          innerGated.id,
          innerLeaf.id,
          innerReleasedLeaf.id,
          releasedEpic.id,
          releasedChild.id,
          recalledChild.id,
          emptiedEpic.id,
          doneChild.id,
          deepEpic.id,
          doneMid.id,
          openGrandchild.id,
        ];
        const allIds = [...interesting, ...fillerIds];

        // Full gateWalkIndex path (> 64 IDs)
        const fullResult = store.queuedByFor(allIds);
        // Small-batch CTE path (<= 64 IDs)
        const batchResult = store.queuedByFor(interesting);

        for (const id of interesting) {
          const single = store.queuedBy(id);
          const expected = fullResult.get(id) ?? null;
          expect(single, `single queuedBy mismatch for ${id}`).toEqual(expected);
          expect(batchResult.get(id) ?? null, `small-batch queuedByFor mismatch for ${id}`).toEqual(expected);
        }

        // Spot-check key domain semantics explicitly
        expect(store.queuedBy(innerLeaf.id)).toEqual({ identifier: innerGated.identifier, owner: "lead" });
        expect(store.queuedBy(innerReleasedLeaf.id)).toEqual({ identifier: program.identifier, owner: "vp" });
        expect(store.queuedBy(releasedChild.id)).toBeNull();
        expect(store.queuedBy(recalledChild.id)).toEqual({ identifier: program.identifier, owner: "vp" });
        expect(store.queuedBy(emptiedEpic.id)).toBeNull();
        expect(store.queuedBy(deepEpic.id)).toEqual({ identifier: program.identifier, owner: "vp" });
        expect(store.queuedBy(doneMid.id)).toBeNull();
        expect(store.queuedBy(openGrandchild.id)).toEqual({ identifier: program.identifier, owner: "vp" });
      } finally {
        store.db.close();
      }
    } finally {
      if (prevHome === undefined) delete process.env.STAPLE_HOME;
      else process.env.STAPLE_HOME = prevHome;
    }
  });
});

describe("catchupReport and overlap-git batching & caching parity", () => {
  it("produces exact git drift and overlap results across cold and warm scans including merged, missing, short-base, and multi-merge branches", () => {
    const root = makeTempDir("staple-git-parity-");
    const prevHome = process.env.STAPLE_HOME;
    process.env.STAPLE_HOME = join(root, "home");
    try {
      const repo = join(root, "repo");
      mkdirSync(repo, { recursive: true });
      const git = (args: string[]) =>
        execFileSync("git", args, {
          cwd: repo,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Test",
            GIT_AUTHOR_EMAIL: "test@example.com",
            GIT_COMMITTER_NAME: "Test",
            GIT_COMMITTER_EMAIL: "test@example.com",
          },
        }).trim();

      git(["init", "-b", "main"]);
      writeFileSync(join(repo, "a.ts"), "export const a = 1;\n");
      writeFileSync(join(repo, "b.ts"), "export const b = 1;\n");
      writeFileSync(join(repo, "c.ts"), "export const c = 1;\n");
      git(["add", "."]);
      git(["commit", "-m", "init"]);
      const baseSha = git(["rev-parse", "HEAD"]);
      const shortBase = baseSha.slice(0, 8);

      // Branch 1: diverged + overlapping file a.ts
      git(["checkout", "-q", "-b", "feat/diverged", baseSha]);
      writeFileSync(join(repo, "a.ts"), "export const a = 2;\n");
      git(["add", "."]);
      git(["commit", "-m", "diverged edit a"]);

      // Branch 2: merged into main
      git(["checkout", "-q", "-b", "feat/merged", baseSha]);
      writeFileSync(join(repo, "b.ts"), "export const b = 2;\n");
      git(["add", "."]);
      git(["commit", "-m", "merged edit b"]);

      // Advance main with merge + overlapping edit to a.ts
      git(["checkout", "-q", "main"]);
      git(["merge", "-q", "--no-ff", "feat/merged", "-m", "merge feat/merged"]);
      const midMain = git(["rev-parse", "HEAD"]);
      writeFileSync(join(repo, "a.ts"), "export const a = 99;\n");
      git(["add", "."]);
      git(["commit", "-m", "main edit a"]);
      writeFileSync(join(repo, "c.ts"), "export const c = 99;\n");
      git(["add", "."]);
      git(["commit", "-m", "main edit c"]);

      // Branch 3: merged main mid-way (multi-parent boundary test)
      git(["checkout", "-q", "-b", "feat/multi-merge", baseSha]);
      writeFileSync(join(repo, "d.ts"), "export const d = 1;\n");
      git(["add", "."]);
      git(["commit", "-m", "d1"]);
      git(["merge", "-q", "--no-ff", midMain, "-m", "merge midMain"]);
      writeFileSync(join(repo, "c.ts"), "export const c = 77;\n");
      git(["add", "."]);
      git(["commit", "-m", "d2"]);

      git(["checkout", "-q", "main"]);

      const { dbPath } = initWorkspace({ dir: repo, slug: "git-parity" });
      const { store } = resolveWorkspace({ db: dbPath });
      try {
        const t1 = store.createIssue({ title: "Diverged", kind: "task", createdBy: "agent" });
        writeTicketBranch(store, t1.id, { branch: "feat/diverged", base: shortBase }, "agent");

        const t2 = store.createIssue({ title: "Merged", kind: "task", createdBy: "agent" });
        writeTicketBranch(store, t2.id, { branch: "feat/merged", base: baseSha }, "agent");

        const t3 = store.createIssue({ title: "Missing", kind: "task", createdBy: "agent" });
        writeTicketBranch(store, t3.id, { branch: "feat/gone", base: baseSha }, "agent");
        store.putDocument(t3.id, "worklog", "## Done\nx\n\n## Next\ny\n\n## Files touched\n- a.ts\n", { author: "agent" });

        const t4 = store.createIssue({ title: "Multi-merge", kind: "task", createdBy: "agent" });
        writeTicketBranch(store, t4.id, { branch: "feat/multi-merge", base: baseSha }, "agent");

        const now = "2026-12-30T00:00:00.000Z";
        const cold = catchupReport(store, { all: true, repoDir: repo, now });
        const warm = catchupReport(store, { all: true, repoDir: repo, now });
        expect(warm).toEqual(cold);

        const byRef = new Map(cold.entries.map((e) => [e.ref, e]));
        expect(byRef.get(t1.identifier)?.git).toEqual({
          defaultBranch: "main",
          baseFound: true,
          branchExists: true,
          behindBase: 4,
          aheadOfDefault: 1,
          behindDefault: 4,
          overlappingFiles: ["a.ts"],
        });
        expect(byRef.get(t2.identifier)?.git).toEqual({
          defaultBranch: "main",
          baseFound: true,
          branchExists: true,
          behindBase: 4,
          aheadOfDefault: 0,
          behindDefault: 3,
          overlappingFiles: [],
        });
        expect(byRef.get(t3.identifier)?.git).toEqual({
          defaultBranch: "main",
          baseFound: true,
          branchExists: false,
          behindBase: 4,
          aheadOfDefault: null,
          behindDefault: null,
          overlappingFiles: ["a.ts"],
        });
        expect(byRef.get(t4.identifier)?.git).toEqual({
          defaultBranch: "main",
          baseFound: true,
          branchExists: true,
          behindBase: 4,
          aheadOfDefault: 3,
          behindDefault: 2,
          overlappingFiles: ["c.ts"],
        });

        // overlap-git cold vs warm parity
        const dir = gitDirectory(repo);
        const readCold = branchReader(dir);
        const readWarm = branchReader(dir);
        const sampleBranches = [
          { name: "feat/diverged", base: shortBase, review: false },
          { name: "feat/merged", base: baseSha, review: true },
          { name: "feat/multi-merge", base: baseSha, review: true },
        ];
        for (const b of sampleBranches) {
          const branchArg = { name: b.name, base: b.base, source: "field" as const, setBy: "agent", setAt: now };
          const c = readCold(branchArg, b.review, {});
          const w = readWarm(branchArg, b.review, {});
          expect(w).toEqual(c);
        }
        const mergedRes = readWarm({ name: "feat/merged", base: baseSha, source: "field", setBy: "agent", setAt: now }, true, {});
        expect(mergedRes?.merged).toBe(true);
        const divRes = readWarm({ name: "feat/diverged", base: shortBase, source: "field", setBy: "agent", setAt: now }, false, {});
        expect(divRes?.merged).toBe(false);
        expect([...(divRes?.paths ?? [])]).toEqual(["a.ts"]);
      } finally {
        store.db.close();
      }
    } finally {
      if (prevHome === undefined) delete process.env.STAPLE_HOME;
      else process.env.STAPLE_HOME = prevHome;
    }
  });
});

describe("McpWorkspaceCache bounded LRU, call pinning, and stale-inode invalidation", () => {
  it("caps open handles via LRU, pins handles across active calls, and invalidates deleted or replaced DBs", async () => {
    const root = makeTempDir("staple-mcp-cache-");
    const prevHome = process.env.STAPLE_HOME;
    process.env.STAPLE_HOME = join(root, "home");
    try {
      const dbs = new Map<string, string>();
      for (let i = 0; i < 5; i++) {
        const slug = `ws-${i}`;
        const dir = join(root, slug);
        mkdirSync(dir, { recursive: true });
        const init = initWorkspace({ dir, slug });
        dbs.set(slug, init.dbPath);
      }

      const cache = new McpWorkspaceCache({
        maxOpen: 2,
        resolve: (ws) => resolveWorkspace({ ws }),
      });

      try {
        // Sequential calls keep at most maxOpen (2) open handles
        const w0 = cache.runWithCallScope(() => cache.workspaceFor("ws-0"));
        const w1 = cache.runWithCallScope(() => cache.workspaceFor("ws-1"));
        expect(cache.openCount).toBe(2);
        // Touch ws-0 so ws-1 becomes the LRU victim
        cache.runWithCallScope(() => cache.workspaceFor("ws-0"));
        cache.runWithCallScope(() => cache.workspaceFor("ws-2"));
        expect(cache.openCount).toBe(2);
        expect(w0.store.db.isOpen).toBe(true);
        expect(w1.store.db.isOpen).toBe(false);

        // Active async call touching 4 workspaces pins all 4 until the call completes, then evicts down to 2
        await cache.runWithCallScope(async () => {
          const opened = ["ws-0", "ws-1", "ws-2", "ws-3"].map((slug) => cache.workspaceFor(slug));
          await Promise.resolve();
          expect(cache.openCount).toBe(4);
          for (const ws of opened) expect(ws.store.db.isOpen).toBe(true);
        });
        expect(cache.openCount).toBe(2);

        // Deleted DB invalidation: delete ws-3 on disk -> must close stale handle and fail resolution
        const w3 = cache.runWithCallScope(() => cache.workspaceFor("ws-3"));
        expect(w3.store.db.isOpen).toBe(true);
        const ws3Path = dbs.get("ws-3")!;
        rmSync(ws3Path, { force: true });
        rmSync(`${ws3Path}-wal`, { force: true });
        rmSync(`${ws3Path}-shm`, { force: true });
        expect(() => cache.runWithCallScope(() => cache.workspaceFor("ws-3"))).toThrow();
        expect(w3.store.db.isOpen).toBe(false);

        // Persistent hub handle reuse & auto-reopen when hub.db is replaced on disk
        const hub1 = cache.sharedHub();
        const hub2 = cache.sharedHub();
        expect(hub2).toBe(hub1);
        const hubPath = Hub.hubPath();
        rmSync(hubPath, { force: true });
        rmSync(`${hubPath}-wal`, { force: true });
        rmSync(`${hubPath}-shm`, { force: true });
        const hub3 = cache.sharedHub();
        expect(hub3 === hub1).toBe(false);
        expect(hub1.db.isOpen).toBe(false);
        expect(hub3.db.isOpen).toBe(true);
      } finally {
        cache.reset();
      }
    } finally {
      if (prevHome === undefined) delete process.env.STAPLE_HOME;
      else process.env.STAPLE_HOME = prevHome;
    }
  });
});

describe("publicValue and publicOutput fast-path draft redaction", () => {
  it("skips double-JSON cloning when no draft identifier is present and still redacts every draft form", () => {
    const clean = {
      items: [
        { identifier: "STA-1", title: "Fast ~10ms path at ~/work" },
        { identifier: "I-STA-2", title: "Numbered idea" },
      ],
    };
    expect(publicValue(clean)).toBe(clean);
    const cleanJson = JSON.stringify(clean);
    expect(publicOutput(cleanJson)).toBe(cleanJson);

    const uuid = "12345678-9abc-def0-1234-56789abcdef0";
    const draft = draftIdentifier(uuid);
    const withDraft = {
      idea: { id: uuid, identifier: draft, title: `Mentioning ${draft} in prose` },
      nested: [{ ref: draft }],
    };
    expect(publicValue(withDraft)).toEqual({
      idea: { id: uuid, identifier: null, draft: true, title: `Mentioning ${uuid} in prose` },
      nested: [{ ref: uuid }],
    });
    expect(JSON.parse(publicOutput(JSON.stringify(withDraft)))).toEqual({
      idea: { id: uuid, identifier: null, draft: true, title: `Mentioning ${uuid} in prose` },
      nested: [{ ref: uuid }],
    });

    // Objects with custom toJSON (e.g. Date) still serialize identically
    const dt = new Date("2026-12-30T00:00:00.000Z");
    expect(publicValue({ at: dt })).toEqual({ at: "2026-12-30T00:00:00.000Z" });
  });
});
