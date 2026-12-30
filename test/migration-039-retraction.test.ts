/**
 * Migration 039: the columns a retraction records, added to a workspace that has work in it, and
 * read past by the cross-workspace readers when a sibling database has not taken it yet.
 */
import { mkdtempSync, rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readWorkspaceRows } from "../src/core/analytics/rows.js";
import { readAnalytics } from "../src/core/analytics/service.js";
import { openDb, openReadOnlyDb } from "../src/core/db.js";
import { Hub } from "../src/core/hub.js";
import { describeSchema, runMigrations } from "../src/core/migrations/runner.js";
import { WORKSPACE_TARGET } from "../src/core/migrations/workspace/index.js";
import { WorkspaceStore } from "../src/core/store.js";
import { nowIso } from "../src/core/types.js";
import { hasColumn } from "../src/core/visibility.js";
import { initWorkspace, type OpenedWorkspace } from "../src/core/workspace.js";
import { FIXTURES } from "./fixtures/schema/generate.js";
import { withFixture } from "./fixtures/schema/support.js";

const ISSUE_COLUMNS = ["voided_at", "voided_by", "void_reason", "void_root", "void_prior", "scaffold_generation", "scaffold_promoted"];
const before039 = { ...WORKSPACE_TARGET, migrations: WORKSPACE_TARGET.migrations.filter((migration) => migration.version < 39) };
const at039 = { ...WORKSPACE_TARGET, migrations: WORKSPACE_TARGET.migrations.filter((migration) => migration.version <= 39) };

/** Put a workspace back to the shape version 38 left it in. */
function unmigrate(db: DatabaseSync): void {
  for (const column of ISSUE_COLUMNS) db.exec(`ALTER TABLE issues DROP COLUMN ${column}`);
  db.exec("ALTER TABLE document_revisions DROP COLUMN retracted; ALTER TABLE comments DROP COLUMN retracted_by; ALTER TABLE comments DROP COLUMN retraction_reason");
  db.prepare("UPDATE meta SET value = '38' WHERE key = 'schema_version'").run();
}

describe("the walk from 38", () => {
  it("keeps every ticket, comment and revision, and retracts none of them", () => {
    withFixture(FIXTURES.workspaceV6, (path) => {
      const db = openDb(path);
      try {
        runMigrations(db, before039);
        const read = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
        const held = { issues: read("issues"), comments: read("comments"), document_revisions: read("document_revisions") };
        for (const [table, rows] of Object.entries(held)) expect(rows.length, table).toBeGreaterThan(0);
        expect(describeSchema(db, at039).pending).toEqual([39]);

        runMigrations(db, at039);
        const added = Object.fromEntries(ISSUE_COLUMNS.map((column) => [column, null]));
        expect(read("issues")).toEqual(held.issues.map((row) => ({ ...row, ...added })));
        expect(read("comments")).toEqual(held.comments.map((row) => ({ ...row, retracted_by: null, retraction_reason: null })));
        expect(read("document_revisions")).toEqual(held.document_revisions.map((row) => ({ ...row, retracted: 0 })));
        expect(() => db.exec("UPDATE document_revisions SET retracted = 2")).toThrow(/CHECK/);
        expect(() => db.exec("UPDATE issues SET scaffold_promoted = 2")).toThrow(/CHECK/);
      } finally {
        db.close();
      }
    });
  });
});

describe("a sibling workspace an older build last opened", () => {
  let home: string | null = null;
  const opened: OpenedWorkspace[] = [];
  const previous = process.env.STAPLE_HOME;
  afterEach(() => {
    for (const workspace of opened.splice(0)) {
      try {
        workspace.store.db.close();
      } catch {
        // Closed by the test.
      }
    }
    if (home) rmSync(home, { recursive: true, force: true });
    home = null;
    if (previous === undefined) delete process.env.STAPLE_HOME;
    else process.env.STAPLE_HOME = previous;
  });

  /**
   * Two workspaces, the sibling back at 38 and closed. `first` blocks `blocker` in the sibling,
   * and across the two `blocker` blocks `blocked` and `last` blocks `first`. Linked before the
   * sibling goes back, because linking opens it as a workspace, which would migrate it.
   */
  function twoWorkspaces(): { mine: OpenedWorkspace; sibling: string; blocker: string; blocked: string; last: string } {
    home = mkdtempSync(join(tmpdir(), "staple-039-"));
    process.env.STAPLE_HOME = home;
    const mine = initWorkspace({ global: true, slug: "mine" });
    const theirs = initWorkspace({ global: true, slug: "theirs" });
    opened.push(mine, theirs);
    const issue = (workspace: OpenedWorkspace, title: string) => workspace.store.createIssue({ title, status: "todo" }).identifier;
    const first = issue(theirs, "Theirs, first");
    const blocker = issue(theirs, "Theirs");
    theirs.store.setBlockedBy(blocker, [first], "agent");
    theirs.store.addComment(blocker, "a note", "agent");
    theirs.store.putDocument(blocker, "plan", "a plan", { author: "agent" });
    const blocked = issue(mine, "Mine");
    const last = issue(mine, "Mine, last");
    const hub = Hub.open();
    try {
      hub.addCrossLink(blocker, blocked);
      hub.addCrossLink(last, first);
    } finally {
      hub.close();
    }
    unmigrate(theirs.store.db);
    theirs.store.db.close();
    return { mine, sibling: theirs.dbPath, blocker, blocked, last };
  }

  it("still answers analytics, and the read leaves it at 38", () => {
    const { sibling } = twoWorkspaces();
    const db = openReadOnlyDb(sibling);
    try {
      expect(hasColumn(db, "issues", "voided_at")).toBe(false);
      const scope = { kind: "workspace" as const, sources: [{ slug: "theirs", prefix: "THE", db }], refs: [] };
      expect(readAnalytics(scope, { now: nowIso() }).workspaces).toMatchObject([{ slug: "theirs", created: 2 }]);
      const rows = readWorkspaceRows(db, { slug: "theirs", prefix: "THE" });
      expect(rows.issues.map((issue) => issue.title)).toContain("Theirs");
      expect(rows.record?.comments).toHaveLength(1);
      expect(rows.record?.documents.map((document) => document.key)).toEqual(["plan"]);
      expect(describeSchema(db, WORKSPACE_TARGET)).toMatchObject({ current: 38, pending: [39, 40, 41, 42] });
    } finally {
      db.close();
    }
  });

  it("still answers the reads a milestone here makes of it, with nothing in it voided", () => {
    const { sibling, blocker } = twoWorkspaces();
    const db = openReadOnlyDb(sibling);
    try {
      const theirs = new WorkspaceStore(db, "theirs", "THE");
      expect(theirs.queue().effectiveQueue().rows.map((row) => row.identifier)).toContain(blocker);
      expect(theirs.listIssues().map((issue) => issue.identifier)).toContain(blocker);
      expect(theirs.listIssues({ voided: true })).toEqual([]);
      expect(theirs.context(blocker).blockedBy).toHaveLength(1);
      // Its documents too: nothing there is retracted, and nothing asks for the column that would say so.
      expect(theirs.context(blocker, { includeDocuments: true }).documents).toMatchObject([{ key: "plan", body: "a plan" }]);
      expect(theirs.listIssues({ q: "a plan" }).map((issue) => issue.identifier)).toEqual([blocker]);
      expect(theirs.listDocumentRevisions(blocker, "plan")).toMatchObject([{ revision: 1, retracted: false }]);
      expect(theirs.retractedOutput(blocker)).toEqual({ comments: [], documents: [] });
    } finally {
      db.close();
    }
  });

  it("still holds what it blocks, and still closes a loop through its own edge", () => {
    const { mine, sibling, blocker, blocked, last } = twoWorkspaces();
    expect(() => mine.store.checkoutIssue(blocked, "agent")).toThrow(new RegExp(blocker));
    const hub = Hub.open();
    try {
      expect(hub.shownCrossLinks()).toHaveLength(2);
      expect(hub.listHubEvents()).toEqual([]);
      hub.db.prepare("INSERT INTO hub_events (kind, payload, created_at) VALUES ('cross_blockers_resolved', ?, ?)").run(JSON.stringify({ workspace: "mine", identifier: blocked, blockers: [blocker] }), nowIso());
      expect(hub.listHubEvents()).toMatchObject([{ payload: { identifier: blocked, blockers: [blocker] } }]);
    } finally {
      hub.close();
    }
    // blocked -> last -> first -> blocker -> blocked: only the sibling's file knows first -> blocker.
    expect(() => mine.store.setBlockedBy(last, [blocked], "agent")).toThrow(/cycle/i);
    const db = openReadOnlyDb(sibling);
    try {
      expect(describeSchema(db, WORKSPACE_TARGET)).toMatchObject({ current: 38, pending: [39, 40, 41, 42] });
    } finally {
      db.close();
    }
  });
});

describe("hasColumn", () => {
  it("answers for the database as it is now, before and after the same connection migrates", () => {
    withFixture(FIXTURES.workspaceV6, (path) => {
      const db = openDb(path);
      try {
        expect(hasColumn(db, "issues", "voided_at")).toBe(false);
        runMigrations(db, WORKSPACE_TARGET);
        expect(hasColumn(db, "issues", "voided_at")).toBe(true);
        expect(hasColumn(db, "issues", "retracted")).toBe(false);
      } finally {
        db.close();
      }
    });
  });

  it("answers for each database apart, however many are open", () => {
    withFixture(FIXTURES.workspaceV6, (path) => {
      const old = openDb(path);
      const current = openDb(":memory:");
      try {
        runMigrations(current, WORKSPACE_TARGET);
        expect(hasColumn(current, "issues", "voided_at")).toBe(true);
        expect(hasColumn(old, "issues", "voided_at")).toBe(false);
      } finally {
        old.close();
        current.close();
      }
    });
  });

  it("asks once per connection", () => {
    const db = openDb(":memory:");
    try {
      runMigrations(db, WORKSPACE_TARGET);
      expect(hasColumn(db, "issues", "voided_at")).toBe(true);
      let prepared = 0;
      const prepare = db.prepare.bind(db);
      db.prepare = (sql: string) => {
        prepared += 1;
        return prepare(sql);
      };
      expect(hasColumn(db, "issues", "voided_at")).toBe(true);
      expect(prepared).toBe(0);
    } finally {
      db.close();
    }
  });
});
