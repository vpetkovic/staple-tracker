import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { updateConfig } from "../src/config/file.js";
import { computerFlagReader } from "../src/config/labs.js";
import { CLIENT_PROTOCOL } from "../src/core/cloud/protocol.js";
import { localInventory } from "../src/core/cloud/seed.js";
import { openDb } from "../src/core/db.js";
import { bindJournal } from "../src/core/journal.js";
import { labFlag, parseLabsEnv } from "../src/core/labs-registry.js";
import { schemaRows } from "../src/core/migrations/dump.js";
import { PAGES_LAB, pagesOn } from "../src/core/pages-flag.js";
import { writeStoredRepositoryId } from "../src/core/repo-identity.js";
import { migrateWorkspace, WORKSPACE_TARGET } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";

let store: WorkspaceStore;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "TST");
});
afterEach(() => store.db.close());

it("upgrades v41 to the same schema as a fresh workspace, including FTS5 shadows", () => {
  const db = openDb(":memory:");
  try {
    for (const migration of WORKSPACE_TARGET.migrations) {
      if (migration.version <= 41) migration.up(db);
    }
    db.exec("INSERT OR REPLACE INTO meta VALUES ('schema_version', '41')");
    migrateWorkspace(db);
    expect(schemaRows(db)).toEqual(schemaRows(store.db));
    expect(schemaRows(db).map(row => row.name)).toContain("pages_fts_data");
    db.exec("INSERT INTO pages_fts(page_id, body) VALUES ('one', 'running')");
    expect(db.prepare("SELECT page_id FROM pages_fts WHERE pages_fts MATCH 'run'").get()).toEqual({ page_id: "one" });
  } finally {
    db.close();
  }
});

const person = { via: "test" };
const human = { person, author: "Sam" };
const validation = expect.objectContaining({ code: "validation" });

it("keeps the experiment off by default and reads only this computer and STAPLE_LABS", () => {
  const home = mkdtempSync(join(tmpdir(), "pages-"));
  try {
    const computer = computerFlagReader(home);
    expect(labFlag(PAGES_LAB)).toMatchObject({
      scope: "computer", stage: "experimental", surfaces: ["cli", "mcp", "http", "ui"], schemaImpact: "additive-migration",
    });
    expect(pagesOn({ computer, env: new Map() })).toBe(false);
    expect(pagesOn({ computer, env: parseLabsEnv("pages").overrides })).toBe(true);
    updateConfig(home, { labs: { pages: true } });
    expect(pagesOn({ computer: computerFlagReader(home), env: new Map() })).toBe(true);
    expect(pagesOn({ computer, env: parseLabsEnv("pages=off").overrides })).toBe(false);
    expect(() => store.setSetting("labs.pages", true, "Sam", person)).toThrow();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

describe("page identity and history", () => {
  it("accepts stable names up to 80 characters and rejects commands and this workspace's references", () => {
    const pages = store.pages();
    for (const name of ["q3-competitor-notes", "v2-plan", "a", "x".repeat(80), "other-1"]) {
      expect(pages.putPage(name, "Body").name).toBe(name);
    }
    for (const name of [
      "", "-x", "x-", "x y", "Upper", "x".repeat(81), "1", "123", "i-7", "tst-3", "i-tst-7",
      "ls", "list", "search", "show", "get", "put", "new", "edit", "link", "unlink", "promote", "history",
      "revisions", "archive", "unarchive", "revert", "retract", "restore", "rm", "delete", "help",
    ]) {
      expect(() => pages.putPage(name, "Body")).toThrow(validation);
    }
    expect(() => pages.updateDetails("a", { title: "Title", ...{ name: "b" } })).toThrow(validation);
  });

  it("reports the state of the page reserving a name, even after it leaves the list", () => {
    const pages = store.pages();
    pages.putPage("guide", "First");
    const taken = (existingState: string) => expect(() => pages.putPage("guide", "Other")).toThrow(expect.objectContaining({
      code: "conflict", detail: { name: "guide", existingState },
    }));
    taken("active");
    pages.archivePage("guide", human);
    taken("archived");
    pages.unarchivePage("guide", human);
    pages.retractPage("guide", { ...human, baseRevision: 1, reason: "Wrong" });
    taken("retracted");
  });

  it("checks the base under the write lock and gives the editor the entire conflicting head", () => {
    const pages = store.pages();
    const first = pages.putPage("guide", "First", { title: "Guide" });
    expect(first).toMatchObject({ revision: 1, tokens: 2, baseRevisionId: null });
    const head = pages.putPage("guide", "Second", { baseRevision: first.revisionId, author: "Ada", changeSummary: "Added cost" });
    expect(head).toMatchObject({ revision: 2, baseRevisionId: first.revisionId, title: "Guide" });
    expect(head.revisionId).not.toBe(first.revisionId);
    // A later metadata change must not be attributed to the revision author.
    store.db.exec("UPDATE pages SET updated_at = '2099-01-01' WHERE name = 'guide'");
    for (const baseRevision of [0, 1, first.revisionId]) {
      expect(() => pages.putPage("guide", "Lost update", { baseRevision })).toThrow(expect.objectContaining({
        code: "revision_conflict", detail: expect.objectContaining({
          currentRevision: 2, headRevisionId: head.revisionId, author: "Ada", changeSummary: "Added cost",
          updatedAt: head.revisionAt, body: "Second",
        }),
      }));
    }
    expect(pages.getPage(first.id, 1)).toEqual({ ...first, currentRevision: 2, headRevisionId: head.revisionId, updatedAt: "2099-01-01" });
    expect(pages.listRevisions("guide")).toHaveLength(2);
    expect(pages.searchPages("lost").pages).toHaveLength(0);
  });

  it("applies details and text together or rolls the entire revision back", () => {
    const pages = store.pages();
    const project = store.projects().create({ name: "Work" }, "Sam");
    pages.putPage("guide", "Old", { title: "Before", tags: ["early"] });
    const head = pages.putPage("guide", "New", {
      baseRevision: 1, projectId: project.id, title: "After", tags: ["late"],
    });
    expect(head).toMatchObject({ revision: 2, body: "New", projectId: project.id, title: "After", tags: ["late"] });
    expect(pages.searchPages("after late new").pages).toHaveLength(1);
    expect(pages.searchPages("early").pages).toEqual([]);
    expect(() => pages.putPage("guide", "Invalid", { baseRevision: 2, projectId: "missing", title: "Lost" }))
      .toThrow(expect.objectContaining({ code: "not_found" }));
    expect(() => pages.putPage("guide", "Invalid", { baseRevision: 2, tags: [" "] })).toThrow(validation);
    expect(pages.getPage("guide")).toEqual(head);
    expect(pages.listRevisions("guide")).toHaveLength(2);
    expect(pages.searchPages("invalid").pages).toEqual([]);
    expect(pages.updateDetails("guide", { projectId: null })).toMatchObject({ projectId: null, revision: 2, tags: ["late"] });
  });

  it("never exposes withdrawn text in a head read or stale edit response, while preserving history", () => {
    const pages = store.pages();
    const original = pages.putPage("guide", "Withdrawn");
    const retraction = pages.retractPage("guide", { ...human, reason: "Wrong", baseRevision: 1 });
    expect(store.db.prepare("SELECT body FROM page_revisions WHERE id = ?").get(retraction.revisionId)).toEqual({ body: "" });
    expect(pages.getPage("guide")).toMatchObject({
      body: "", tokens: 0, retracted: true, retractedReason: "Wrong", author: human.author, revisionAt: retraction.revisionAt,
    });
    expect(() => pages.putPage("guide", "Edit", { baseRevision: 1 })).toThrow(expect.objectContaining({
      code: "revision_conflict", detail: expect.objectContaining({ currentRevision: 2, body: "" }),
    }));
    for (const ref of [1, original.revisionId]) expect(pages.getPage("guide", ref).body).toBe("Withdrawn");
    expect(pages.restorePage("guide", { ...human, baseRevision: 2 })).toMatchObject({ body: "Withdrawn", revision: 3 });
    expect(pages.getPage("guide", retraction.revisionId).body).toBe("");
  });

  it("refuses invalid lifecycle transitions without advancing history", () => {
    const pages = store.pages();
    pages.putPage("guide", "First");
    const decision = { ...human, baseRevision: 1, reason: "Wrong" };
    expect(() => pages.restorePage("guide", decision)).toThrow(validation);
    expect(() => pages.revertPage("guide", 1, decision)).toThrow(validation);
    pages.retractPage("guide", decision);
    expect(() => pages.retractPage("guide", { ...decision, baseRevision: 2 })).toThrow(validation);
    expect(() => pages.archivePage("guide", human)).toThrow(validation);
    expect(() => pages.unarchivePage("guide", human)).toThrow(validation);
    expect(pages.restorePage("guide", { ...human, baseRevision: 2 }).state).toBe("active");
    expect(() => pages.revertPage("guide", 2, { ...decision, baseRevision: 3 })).toThrow(validation);
    expect(pages.listRevisions("guide")).toHaveLength(3);
  });

  it("requires a person for each lifecycle action and refuses stale or empty reasons", () => {
    const pages = store.pages();
    pages.putPage("guide", "First");
    pages.putPage("guide", "Second", { baseRevision: 1 });
    const agent = { author: "agent", baseRevision: 2, reason: "Wrong" };
    expect(() => pages.archivePage("guide", agent)).toThrow(validation);
    expect(() => pages.revertPage("guide", 1, agent)).toThrow(validation);
    expect(() => pages.retractPage("guide", agent)).toThrow(validation);
    expect(() => pages.retractPage("guide", { ...agent, person, reason: " " })).toThrow(validation);
    expect(() => pages.revertPage("guide", 1, { ...agent, person, baseRevision: 1 })).toThrow(expect.objectContaining({ code: "revision_conflict" }));
    pages.archivePage("guide", human);
    expect(() => pages.unarchivePage("guide", agent)).toThrow(validation);
    pages.unarchivePage("guide", human);
    pages.retractPage("guide", { ...agent, person });
    expect(() => pages.restorePage("guide", { ...agent, baseRevision: 3 })).toThrow(validation);
  });

  it("writes forward on revert, retract and restore, keeping retracted text out of linked work and search", () => {
    const pages = store.pages();
    const issue = store.createIssue({ title: "Ship" });
    const first = pages.putPage("guide", "First");
    pages.linkPage("guide", issue.id, { mode: "pinned" });
    pages.putPage("guide", "Second", { baseRevision: 1 });
    const reverted = pages.revertPage("guide", first.revisionId, { ...human, baseRevision: 2, reason: "Undo" });
    expect(reverted).toMatchObject({ revision: 3, body: "First" });
    expect(pages.getPage("guide", 2).body).toBe("Second");
    expect(pages.retractPage("guide", { ...human, baseRevision: 3, reason: "Wrong" }))
      .toMatchObject({ revision: 4, state: "retracted", retractedReason: "Wrong" });
    expect(() => pages.putPage("guide", "Replacement", { baseRevision: 4 })).toThrow(validation);
    expect(() => pages.updateDetails("guide", { title: "New" })).toThrow(validation);
    expect(() => pages.revertPage("guide", 1, { ...human, baseRevision: 4, reason: "Undo" })).toThrow(validation);
    expect(pages.listIssuePages(issue.id)[0]).toMatchObject({ body: null, retractedReason: "Wrong", behind: 0, missedRevisions: [] });
    expect(pages.listPageLinks("guide")).toMatchObject([{ behind: 0, missedRevisions: [] }]);
    pages.rebuildSearchIndex();
    expect(pages.searchPages("First").pages).toEqual([]);
    expect(pages.listPages({ state: "retracted" })).toMatchObject({ retractedCount: 1, pages: [{ name: "guide" }] });
    expect(pages.restorePage("guide", { ...human, baseRevision: 4 }))
      .toMatchObject({ revision: 5, body: "First", restoredFromRevisionId: reverted.revisionId, state: "active" });
    expect(pages.searchPages("First").pages).toHaveLength(1);
    expect(pages.listRevisions("guide")).toHaveLength(5);
  });
});

describe("local search", () => {
  it("prefixes words of at least two characters without interpreting user-supplied FTS syntax", () => {
    const pages = store.pages();
    pages.putPage("guide", "Business margin");
    expect(pages.searchPages("mar").pages[0]?.matchedTerms).toEqual(["margin"]);
    expect(pages.searchPages('bu "mar":*').pages).toHaveLength(1);
    expect(pages.searchPages("m*").pages).toEqual([]);
    expect(pages.searchPages("mar OR missing").pages).toEqual([]);
  });

  it("ranks titles above body matches and returns text spans for literal, stemmed queries", () => {
    const pages = store.pages();
    pages.putPage("one", "Details", { title: "Running" });
    pages.putPage("two", "<b>Running</b>", { title: "Details" });
    const result = pages.searchPages('"run":*');
    expect(result.pages.map(p => p.name)).toEqual(["one", "two"]);
    expect(result.pages[1]).toMatchObject({
      matchedTerms: ["Running"],
      snippet: [{ text: "<b>", match: false }, { text: "Running", match: true }, { text: "</b>", match: false }],
    });
    expect(pages.searchPages("run", { limit: 1 }).pages).toHaveLength(1);
    for (const query of ["", " ", '"', "?!*:%", "AND OR not (", "a+b -c", "\0"]) {
      expect(pages.searchPages(query).pages).toEqual([]);
    }
    store.db.exec("DELETE FROM pages_fts");
    expect(pages.searchPages("run").pages).toHaveLength(0);
    pages.rebuildSearchIndex();
    expect(pages.searchPages("run").pages).toHaveLength(2);
  });

  it("weights title and name above repeated body hits even when lower-weight ties would sort first", () => {
    const pages = store.pages();
    pages.putPage("alpha", "cost cost", { title: "Summary" });
    pages.putPage("cost", "Other notes", { title: "Summary" });
    pages.putPage("zulu", "Other notes", { title: "Cost" });
    store.db.exec("UPDATE pages SET updated_at = '2026-01-01'");
    expect(pages.searchPages("cost").pages.map(hit => hit.name)).toEqual(["zulu", "cost", "alpha"]);
  });

  it("indexes NFC text and plain tag values, including characters with several diacritics", () => {
    const pages = store.pages();
    const body = "cộng résumé".normalize("NFD");
    pages.putPage("guide", body, { title: "Café", tags: ["coût", "pricing"], changeSummary: "révisé".normalize("NFD") });
    for (const query of ["cong", "cộng", "résumé", "café".normalize("NFD"), "révisé"]) {
      expect(pages.searchPages(query).pages, query).toHaveLength(1);
    }
    const hit = pages.searchPages("cout").pages[0]!;
    expect(hit.snippet.map(span => span.text).join("")).toBe("coût pricing");
    expect(hit.matchedTerms).toEqual(["coût"]);
    pages.rebuildSearchIndex();
    expect(pages.searchPages("resume").pages[0]?.matchedTerms).toEqual(["résumé"]);
    expect(pages.getPage("guide").body).toBe(body);
  });

  it("reindexes details without writing a revision, filters by project and tag and unfiles on project removal", () => {
    const pages = store.pages();
    const project = store.projects().create({ name: "Team" }, "Sam");
    pages.putPage("one", "Cost", { title: "Old" });
    pages.putPage("two", "Cost", { projectId: project.id });
    pages.putPage("three", "Cost", { tags: ["pay"] });
    const filters = { project: project.slug, tag: "pay" };
    expect(pages.updateDetails("one", { projectId: project.id, tags: ["pay"], title: "Annual" }))
      .toMatchObject({ revision: 1, title: "Annual", tags: ["pay"], projectId: project.id });
    expect(pages.listPages(filters)).toMatchObject({ activeCount: 1, pages: [{ name: "one" }] });
    expect(pages.searchPages("Cost", filters).pages.map(p => p.name)).toEqual(["one"]);
    expect(pages.searchPages("annual pay").pages).toHaveLength(1);
    expect(pages.searchPages("old").pages).toHaveLength(0);
    store.db.exec("UPDATE pages SET updated_at = '2000' WHERE name = 'one'");
    store.projects().remove(project.id, "Sam");
    expect(pages.getPage("one")).toMatchObject({ projectId: null, body: "Cost" });
    expect(pages.getPage("one").updatedAt).not.toBe("2000");
  });

  it("orders by the most recent change and counts all three states independently of the selected fold", () => {
    const pages = store.pages();
    for (const name of ["first", "last", "old", "wrong"]) pages.putPage(name, "Details");
    store.db.exec("UPDATE pages SET updated_at = '2000' WHERE name = 'first'");
    pages.archivePage("old", human);
    pages.retractPage("wrong", { ...human, baseRevision: 1, reason: "Wrong" });
    expect(pages.listPages()).toMatchObject({
      activeCount: 2, archivedCount: 1, retractedCount: 1, pages: [{ name: "last" }, { name: "first" }],
    });
    expect(pages.listPages({ state: "archived" }).pages).toMatchObject([{ name: "old" }]);
  });

  it("archives without breaking links and returns the page to search on unarchive", () => {
    const pages = store.pages();
    const issue = store.createIssue({ title: "Check" });
    pages.putPage("guide", "Margins");
    pages.linkPage("guide", issue.id);
    expect(pages.archivePage("guide", human)).toMatchObject({ state: "archived", archivedBy: "Sam" });
    expect(pages.listPages()).toMatchObject({ activeCount: 0, archivedCount: 1, pages: [] });
    expect(pages.listPages({ state: "all" }).pages).toHaveLength(1);
    expect(pages.listIssuePages(issue.id)[0]).toMatchObject({ state: "archived", body: "Margins" });
    pages.rebuildSearchIndex();
    expect(pages.searchPages("Margins").pages).toEqual([]);
    pages.unarchivePage("guide", human);
    expect(pages.searchPages("Margins").pages).toHaveLength(1);
  });

  it("folds only visible current documents into a separate result without changing page ranking", () => {
    const pages = store.pages();
    const ticket = store.createIssue({ title: "Research" });
    const hidden = store.createIssue({ title: "Void" });
    store.plan().upgradeRecords();
    const idea = store.plan().capture({ title: "A new idea" }, "Sam");
    store.putDocument(idea.id, "proposal", "Margin estimates");
    store.putDocument(ticket.id, "cost", "Details", { title: "Margin" });
    store.putDocument(ticket.id, "old", "Margin");
    store.putDocument(ticket.id, "old", "Replaced");
    store.putDocument(ticket.id, "withdrawn", "Margin");
    store.setSetting("labs.retraction", true, "Sam", person);
    store.retractDocument(ticket.id, "withdrawn", { reason: "Wrong", person }, "Sam");
    store.putDocument(hidden.id, "cost", "Margin");
    store.db.prepare("UPDATE issues SET voided_at = 'now', status = 'cancelled' WHERE id = ?").run(hidden.id);
    pages.putPage("guide", "Margin");
    const active = pages.searchPages("margin");
    expect(active.ticketDocuments).toEqual([]);
    const folded = pages.searchPages("margin", { includeTicketDocs: true });
    expect(folded.pages).toEqual(active.pages);
    expect(pages.searchPages("margin", { includeTicketDocs: true, limit: 1 }).ticketDocuments).toHaveLength(1);
    const project = store.projects().create({ name: "Pricing" }, "Sam");
    store.projects().assign(ticket.id, project.id, "Sam");
    expect(pages.searchPages("margin", { includeTicketDocs: true, project: project.slug }).ticketDocuments)
      .toMatchObject([{ issueId: ticket.id, key: "cost" }]);
    expect(folded.ticketDocuments.map(doc => doc.key).sort()).toEqual(["cost", "proposal"]);
    expect(folded.ticketDocuments.find(doc => doc.key === "proposal")?.issueId).toBe(idea.id);
  });
});

describe("linked work", () => {
  it("pins by UUID even after renumbering, annotates history and moves a pin without duplicating the link", () => {
    const pages = store.pages();
    const ticket = store.createIssue({ title: "Research" });
    const epic = store.createIssue({ title: "Parent", kind: "epic" });
    const first = pages.putPage("guide", "First");
    pages.linkPage("guide", ticket.identifier, { mode: "pinned" });
    pages.linkPage("guide", epic.id);
    pages.putPage("guide", "Middle", { baseRevision: 1, changeSummary: "Correction" });
    const last = pages.putPage("guide", "Last", { baseRevision: 2, changeSummary: "Update" });
    expect(pages.listIssuePages(ticket.id)).toMatchObject([{
      body: "First", behind: 2, pinnedRevisionId: first.revisionId,
      missedRevisions: [{ revision: 2, changeSummary: "Correction" }, { revision: 3, changeSummary: "Update" }],
    }]);
    expect(pages.listIssuePages(epic.id)).toMatchObject([{ mode: "live", body: "Last", behind: 0 }]);
    expect(pages.listRevisions("guide").at(-1)?.pinnedBy).toMatchObject([{ identifier: ticket.identifier }]);
    store.db.exec("UPDATE page_revisions SET revision = 9 WHERE revision = 2; UPDATE page_revisions SET revision = 2 WHERE revision = 1; UPDATE page_revisions SET revision = 1 WHERE revision = 9");
    expect(pages.listIssuePages(ticket.id)).toMatchObject([{ revision: 2, body: "First", behind: 1 }]);
    expect(pages.linkPage("guide", ticket.id, { mode: "pinned", revision: 1 })).toMatchObject({ body: "Middle" });
    expect(pages.linkPage("guide", ticket.id, { mode: "pinned", revision: last.revisionId })).toMatchObject({ behind: 0 });
    expect(pages.listPageLinks("guide")).toHaveLength(2);
    pages.unlinkPage("guide", ticket.id);
    expect(pages.listIssuePages(ticket.id)).toEqual([]);
    expect(pages.listPageLinks("guide")).toMatchObject([{ issueId: epic.id }]);
  });

  it("keeps a pin until explicitly changed and rejects ambiguous link modes", () => {
    const pages = store.pages();
    const issue = store.createIssue({ title: "Plan" });
    const first = pages.putPage("guide", "Original");
    pages.linkPage("guide", issue.id, { mode: "pinned" });
    pages.putPage("guide", "New", { baseRevision: 1 });
    expect(() => pages.linkPage("guide", issue.id, { mode: "unknown" as "live" })).toThrow(validation);
    expect(() => pages.linkPage("guide", issue.id, { mode: "live", revision: 1 })).toThrow(validation);
    expect(pages.linkPage("guide", issue.id)).toMatchObject({ mode: "pinned", pinnedRevisionId: first.revisionId, body: "Original" });
    expect(pages.linkPage("guide", issue.id, { mode: "live" })).toMatchObject({ mode: "live", body: "New" });
  });

  it("refuses withdrawn pins and suppresses the body of an existing pin to a retraction after restore", () => {
    const pages = store.pages();
    const issue = store.createIssue({ title: "Plan" });
    pages.putPage("guide", "First");
    pages.linkPage("guide", issue.id);
    const withdrawn = pages.retractPage("guide", { ...human, baseRevision: 1, reason: "Wrong" });
    expect(() => pages.linkPage("guide", issue.id, { mode: "pinned" })).toThrow(validation);
    expect(() => pages.linkPage("guide", issue.id, { mode: "pinned", revision: 1 })).toThrow(validation);
    pages.restorePage("guide", { ...human, baseRevision: 2 });
    for (const revision of [2, withdrawn.revisionId]) {
      expect(() => pages.linkPage("guide", issue.id, { mode: "pinned", revision })).toThrow(validation);
    }
    // A link written by an earlier build may target a retraction that still carries text.
    store.db.prepare("UPDATE page_revisions SET body = 'Withdrawn' WHERE id = ?").run(withdrawn.revisionId);
    store.db.prepare("UPDATE page_links SET pinned_revision_id = ?").run(withdrawn.revisionId);
    expect(pages.getPage("guide", withdrawn.revisionId)).toMatchObject({ body: "", tokens: 0 });
    expect(pages.listIssuePages(issue.id)).toMatchObject([{ body: null, tokens: 0 }]);
  });

  it("keeps open void conflicts visible for documents and missed work, with empty titles read as null", () => {
    const pages = store.pages();
    const issue = store.createIssue({ title: "Research" });
    store.putDocument(issue.id, "notes", "Margin", { title: "" });
    pages.putPage("guide", "First");
    pages.linkPage("guide", issue.id, { mode: "pinned" });
    pages.putPage("guide", "Last", { baseRevision: 1 });
    store.db.prepare("UPDATE issues SET voided_at = 'now' WHERE id = ?").run(issue.id);
    expect(pages.listPageLinks("guide")).toMatchObject([{ behind: 1 }]);
    expect(pages.listRevisions("guide")[1]?.pinnedBy).toMatchObject([{ id: issue.id }]);
    expect(pages.searchPages("margin", { includeTicketDocs: true }).ticketDocuments)
      .toMatchObject([{ issueId: issue.id, title: null }]);
  });

  it("stops reporting missed revisions when an idea is dropped", () => {
    const pages = store.pages();
    store.plan().upgradeRecords();
    const idea = store.plan().capture({ title: "Research" }, "Sam", { person });
    pages.putPage("guide", "First");
    pages.linkPage("guide", idea.id, { mode: "pinned" });
    pages.putPage("guide", "Last", { baseRevision: 1 });
    expect(pages.listIssuePages(idea.id)).toMatchObject([{ behind: 1 }]);
    store.plan().update(idea.id, { maturity: "dropped" }, "Sam", { person });
    expect(pages.listIssuePages(idea.id)).toMatchObject([{ behind: 0, missedRevisions: [] }]);
    expect(pages.listPageLinks("guide")).toMatchObject([{ behind: 0, missedRevisions: [] }]);
  });

  it.each(["done", "shipped", "cancelled", "voided"])("shows no missed work on a %s issue", status => {
    const pages = store.pages();
    const issue = store.createIssue({ title: "Research" });
    pages.putPage("guide", "First");
    pages.linkPage("guide", issue.id, { mode: "pinned" });
    pages.putPage("guide", "Last", { baseRevision: 1 });
    if (status === "shipped") store.addStatus({ id: status, category: "done" });
    if (status === "voided") store.db.exec("UPDATE issues SET voided_at = 'now', status = 'cancelled'");
    else store.db.prepare("UPDATE issues SET status = ? WHERE id = ?").run(status, issue.id);
    expect(pages.listIssuePages(issue.identifier)).toMatchObject([{ behind: 0, missedRevisions: [] }]);
    if (status === "voided") {
      expect(pages.listPageLinks("guide")).toEqual([]);
      expect(pages.listRevisions("guide")[1]?.pinnedBy).toEqual([]);
    } else {
      expect(pages.listPageLinks("guide")).toMatchObject([{ behind: 0, missedRevisions: [] }]);
      expect(pages.listRevisions("guide")[1]?.pinnedBy).toMatchObject([{ id: issue.id }]);
    }
  });

  it("resolves an idea number and a milestone and refuses another page's revision", () => {
    store.plan().upgradeRecords();
    const idea = store.plan().capture({ title: "Proposal" }, "Sam");
    const result = store.milestones().create({ title: "Release" }, "Sam");
    if (result.preview) throw new Error("Expected a persisted milestone");
    const pages = store.pages();
    pages.putPage("guide", "First");
    const other = pages.putPage("notes", "Other");
    expect(() => pages.linkPage("guide", idea.id, { mode: "pinned", revision: other.revisionId })).toThrow();
    pages.linkPage("guide", "I-TST-1");
    pages.linkPage("guide", result.milestone.id);
    expect(pages.listIssuePages(idea.id)).toMatchObject([{ name: "guide" }]);
    expect(pages.listPageLinks("guide")).toHaveLength(2);
  });
});

it("promotes by copying and linking atomically without touching the ticket's document or its history", () => {
  const pages = store.pages();
  const issue = store.createIssue({ title: "Research" });
  store.putDocument(issue.id, "findings", "Draft");
  store.putDocument(issue.id, "findings", "Final", { title: "Results" });
  const history = store.listDocumentRevisions(issue.id, "findings");
  const doc = store.getDocument(issue.id, "findings");
  for (const key of ["brief", "worklog", "evidence"]) {
    store.putDocument(issue.id, key, key === "evidence" ? `Media type: image/png\nSHA-256: ${"0".repeat(64)}\ndata:image/png;base64,${"A".repeat(80)}` : "Text");
    expect(() => pages.promoteDocumentToPage(issue.id, key, { name: key })).toThrow(validation);
  }
  expect(pages.listPromotableDocuments(issue.id)).toMatchObject([{ key: "findings", promotedToPage: null }]);
  const promote = () => pages.promoteDocumentToPage(issue.identifier, "findings", { name: "guide", tags: ["cost"], author: "Ada" });
  store.db.exec("CREATE TRIGGER refuse_link BEFORE INSERT ON page_links BEGIN SELECT RAISE(ABORT, 'test failure'); END");
  expect(promote).toThrow("test failure");
  expect(pages.listPages().activeCount).toBe(0);
  expect(store.db.prepare("SELECT * FROM pages_fts").all()).toEqual([]);
  store.db.exec("DROP TRIGGER refuse_link");
  expect(promote()).toMatchObject({ title: "Results", body: "Final", tags: ["cost"], revision: 1, sourceIssueId: issue.id, sourceDocumentKey: "findings" });
  expect(pages.listPageLinks("guide")).toMatchObject([{ issueId: issue.id, mode: "live" }]);
  expect(pages.listIssuePages(issue.id)).toMatchObject([{ name: "guide" }]);
  expect(pages.listPromotableDocuments()).toMatchObject([{ promotedToPage: { name: "guide", title: "Results" } }]);
  expect(store.listDocumentRevisions(issue.id, "findings")).toEqual(history);
  expect(store.getDocument(issue.id, "findings")).toEqual(doc);
});

it("leaves sync inventory and the connected outbox unchanged across page operations", () => {
  const issue = store.createIssue({ title: "Research" });
  store.putDocument(issue.id, "notes", "Promote this");
  writeStoredRepositoryId(store.db, "0e77fa01-1111-4222-8333-444455556666");
  bindJournal(store.db, "device-alpha");
  expect(store.journal.armed()).toBe(true);
  const before = localInventory(store.db, "now");
  const pages = store.pages();
  pages.putPage("guide", "Local only");
  pages.linkPage("guide", issue.id, { mode: "pinned" });
  pages.putPage("guide", "Local update", { baseRevision: 1 });
  pages.updateDetails("guide", { title: "Details" });
  pages.revertPage("guide", 1, { ...human, baseRevision: 2, reason: "Undo" });
  pages.retractPage("guide", { ...human, baseRevision: 3, reason: "Wrong" });
  pages.restorePage("guide", { ...human, baseRevision: 4 });
  pages.archivePage("guide", human);
  pages.unarchivePage("guide", human);
  pages.unlinkPage("guide", issue.id);
  pages.promoteDocumentToPage(issue.id, "notes", { name: "notes" });
  pages.rebuildSearchIndex();
  expect(localInventory(store.db, "now")).toEqual(before);
  expect(store.db.prepare("SELECT * FROM sync_outbox").all()).toEqual([]);
  store.addComment(issue.id, "Positive control");
  expect(store.db.prepare("SELECT entity FROM sync_outbox WHERE entity = 'comment'").get()).toBeDefined();
  expect(CLIENT_PROTOCOL).toBe(7);
});
