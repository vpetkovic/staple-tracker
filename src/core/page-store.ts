import { stmt, tx } from "./db.js";
import { newId } from "./ids.js";
import { parseEvidenceDocument } from "./legacy-evidence.js";
import {
  assertPageName, pageReason, pageSearchMatch, pageSnippet, pageTags, pageTitle, pageTokens, requirePerson, searchTerms,
  type PageDecision, type PageDetails, type PageState, type PageTakeBack, type PageWrite, type RevisionRef,
} from "./pages.js";
import type { WorkspaceStore } from "./store.js";
import { nowIso, StapleError } from "./types.js";
import { standingSql, visibleSql, voidedSql } from "./visibility.js";

interface PageRow {
  id: string;
  name: string;
  title: string;
  tags: string;
  projectId: string | null;
  currentRevision: number;
  headRevisionId: string;
  state: PageState;
  archivedAt: string | null;
  archivedBy: string | null;
  sourceIssueId: string | null;
  sourceDocumentKey: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  retractedReason: string | null;
}

interface RevisionRow {
  revisionId: string;
  revision: number;
  baseRevisionId: string | null;
  author: string | null;
  changeSummary: string | null;
  revisionAt: string;
  restoredFromRevisionId: string | null;
  retracted: number;
}

interface Filters {
  project?: string;
  tag?: string;
}

interface Draft {
  body: string;
  author?: string | null;
  changeSummary?: string | null;
  retractedReason?: string;
  restoredFromRevisionId?: string;
}

const HEADS = "pages p JOIN page_revisions h ON h.id = p.head_revision_id";
const ACTIVE = "p.archived_at IS NULL AND h.retracted = 0";
const STATE = "CASE WHEN h.retracted THEN 'retracted' WHEN p.archived_at IS NOT NULL THEN 'archived' ELSE 'active' END";
const PAGE = `p.id, p.name, p.title, p.tags, p.project_id AS projectId, p.current_revision AS currentRevision,
  p.head_revision_id AS headRevisionId, p.archived_at AS archivedAt, p.archived_by AS archivedBy,
  p.source_issue_id AS sourceIssueId, p.source_document_key AS sourceDocumentKey,
  p.created_by AS createdBy, p.created_at AS createdAt, p.updated_at AS updatedAt,
  h.retracted_reason AS retractedReason,
  ${STATE} AS state`;
const REVISION = `r.id AS revisionId, r.revision, r.base_revision_id AS baseRevisionId, r.author,
  r.change_summary AS changeSummary, r.created_at AS revisionAt, r.retracted,
  r.restored_from_revision_id AS restoredFromRevisionId`;
const SUMMARY = `${PAGE}, h.author, h.change_summary AS changeSummary`;
type Summary = PageRow & Pick<RevisionRow, "author" | "changeSummary">;

function summary<T extends PageRow>(row: T) {
  const { tags, ...rest } = row;
  return { ...rest, tags: JSON.parse(tags) as string[] };
}

function assertEditable(page: { state: PageState }): void {
  if (page.state === "retracted") throw new StapleError("validation", "A person must restore this page before it can be edited.");
}

/** Pages, revisions, links and FTS are machine-local. Use the guarded workspace transaction without recording sync operations. */
export class PageStore {
  constructor(private readonly store: WorkspaceStore) {}

  private get db() {
    return this.store.db;
  }

  getPage(ref: string, revision?: RevisionRef) {
    const target = revision === undefined ? "r.id = p.head_revision_id" : typeof revision === "number" ? "r.revision = ?" : "r.id = ?";
    const row = stmt(this.db, `SELECT ${PAGE}, ${REVISION}, CASE WHEN r.retracted THEN '' ELSE r.body END AS body FROM ${HEADS}
      JOIN page_revisions r ON r.page_id = p.id AND ${target}
      WHERE p.name = ? OR p.id = ?`).get(...(revision === undefined ? [] : [revision]), ref, ref) as
      | (PageRow & RevisionRow & { body: string }) | undefined;
    if (!row) {
      const what = revision === undefined ? "page" : `revision ${revision} of page`;
      throw new StapleError("not_found", `No ${what} "${ref}" on this computer.`, { ref, revision });
    }
    return { ...summary(row), retracted: row.retracted === 1, tokens: pageTokens(row.body) };
  }

  private checkedHead(ref: string, base: RevisionRef) {
    const page = this.getPage(ref);
    const { currentRevision, headRevisionId, author, changeSummary, revisionAt, body } = page;
    if (base !== currentRevision && base !== headRevisionId) {
      throw new StapleError("revision_conflict", `Page "${page.name}" is at revision ${currentRevision}. Re-read it before writing.`,
        { currentRevision, headRevisionId, author, changeSummary, updatedAt: revisionAt, body });
    }
    return page;
  }

  putPage(name: string, body: string, options: PageWrite = {}) {
    return tx(this.db, () => {
      if (options.baseRevision == null || options.baseRevision === 0) return this.create(name, body, options);
      const head = this.checkedHead(name, options.baseRevision);
      assertEditable(head);
      if (options.title !== undefined || options.tags !== undefined || options.projectId !== undefined) {
        this.writeDetails(head, options);
      }
      return this.append(head, { body, author: options.author, changeSummary: options.changeSummary });
    });
  }

  private projectId(ref?: string | null) {
    return ref == null ? null : this.store.projects().get(ref).id;
  }

  private create(name: string, body: string, options: PageWrite, source?: { issueId: string; key: string }) {
    assertPageName(name, this.store.prefix);
    const taken = stmt(this.db, `SELECT ${STATE} AS existingState FROM ${HEADS} WHERE p.name = ? OR p.id = ?`).get(name, name);
    if (taken) {
      // An explicit base of zero means the writer last saw an absent page.
      if (options.baseRevision === 0) this.checkedHead(name, 0);
      const { existingState } = taken;
      throw new StapleError("conflict", `The name "${name}" is taken by a page (${existingState}).`, { name, existingState });
    }
    const id = newId();
    const now = nowIso();
    stmt(this.db, `INSERT INTO pages (id, name, title, project_id, tags, source_issue_id, source_document_key, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, name, pageTitle(options.title ?? name), this.projectId(options.projectId),
      JSON.stringify(pageTags(options.tags ?? [])), source?.issueId ?? null, source?.key ?? null, options.author ?? null, now, now);
    return this.append({ id, currentRevision: 0, headRevisionId: null }, { body, author: options.author, changeSummary: options.changeSummary });
  }

  private append(page: { id: string; currentRevision: number; headRevisionId: string | null }, draft: Draft) {
    const id = newId();
    const now = nowIso();
    const revision = page.currentRevision + 1;
    stmt(this.db, `INSERT INTO page_revisions
      (id, page_id, revision, base_revision_id, body, author, change_summary, retracted, retracted_reason, restored_from_revision_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, page.id, revision, page.headRevisionId, draft.body,
      draft.author ?? null, draft.changeSummary ?? null, draft.retractedReason ? 1 : 0, draft.retractedReason ?? null,
      draft.restoredFromRevisionId ?? null, now);
    stmt(this.db, "UPDATE pages SET current_revision = ?, head_revision_id = ?, updated_at = ? WHERE id = ?").run(revision, id, now, page.id);
    return this.refresh(page.id);
  }

  private writeDetails(page: { id: string } & Required<PageDetails>, patch: PageDetails) {
    const projectId = patch.projectId === undefined ? page.projectId : this.projectId(patch.projectId);
    stmt(this.db, "UPDATE pages SET title = ?, tags = ?, project_id = ?, updated_at = ? WHERE id = ?")
      .run(pageTitle(patch.title ?? page.title), JSON.stringify(pageTags(patch.tags ?? page.tags)), projectId, nowIso(), page.id);
  }

  updateDetails(ref: string, patch: PageDetails) {
    return tx(this.db, () => {
      if ("name" in patch) throw new StapleError("validation", "A page name is fixed once created.");
      const page = this.getPage(ref);
      assertEditable(page);
      this.writeDetails(page, patch);
      return this.refresh(page.id);
    });
  }

  archivePage(ref: string, options: PageDecision = {}) {
    return this.setArchived(ref, true, options);
  }

  unarchivePage(ref: string, options: PageDecision = {}) {
    return this.setArchived(ref, false, options);
  }

  private setArchived(ref: string, archived: boolean, options: PageDecision) {
    requirePerson(options);
    return tx(this.db, () => {
      const page = this.getPage(ref);
      assertEditable(page);
      if ((page.archivedAt !== null) === archived) return page;
      const now = nowIso();
      stmt(this.db, "UPDATE pages SET archived_at = ?, archived_by = ?, updated_at = ? WHERE id = ?")
        .run(archived ? now : null, archived ? options.author ?? null : null, now, page.id);
      return this.refresh(page.id);
    });
  }

  revertPage(ref: string, toRevision: RevisionRef, options: PageTakeBack) {
    requirePerson(options);
    const reason = pageReason(options.reason);
    return tx(this.db, () => {
      const head = this.checkedHead(ref, options.baseRevision);
      assertEditable(head);
      const target = this.getPage(head.id, toRevision);
      if (target.retracted || target.revisionId === head.headRevisionId) {
        throw new StapleError("validation", "Choose an earlier revision that was not a retraction.");
      }
      return this.append(head, { body: target.body, author: options.author, changeSummary: `Revert to r${target.revision}: ${reason}` });
    });
  }

  retractPage(ref: string, options: PageTakeBack) {
    requirePerson(options);
    const reason = pageReason(options.reason);
    return tx(this.db, () => {
      const head = this.checkedHead(ref, options.baseRevision);
      assertEditable(head);
      return this.append(head, { body: "", author: options.author, changeSummary: reason, retractedReason: reason });
    });
  }

  restorePage(ref: string, options: PageTakeBack) {
    requirePerson(options);
    return tx(this.db, () => {
      const head = this.checkedHead(ref, options.baseRevision);
      if (!head.retracted) throw new StapleError("validation", "Only a retracted page can be restored.");
      const target = stmt(this.db, `SELECT id, revision, body FROM page_revisions
        WHERE page_id = ? AND retracted = 0 ORDER BY revision DESC LIMIT 1`).get(head.id) as
        { id: string; revision: number; body: string } | undefined;
      if (!target) throw new StapleError("not_found", "No earlier text to restore.");
      return this.append(head, {
        body: target.body, author: options.author, restoredFromRevisionId: target.id,
        changeSummary: options.reason?.trim() || `Restore r${target.revision}`,
      });
    });
  }

  private refresh(pageId: string) {
    stmt(this.db, "DELETE FROM pages_fts WHERE page_id = ?").run(pageId);
    this.indexHeads(pageId);
    return this.getPage(pageId);
  }

  private indexHeads(pageId: string | null) {
    // Normalize only the index copy. Revision text must round-trip byte for byte.
    const rows = stmt(this.db, `SELECT p.id, p.name, p.title, h.change_summary, h.body,
      (SELECT COALESCE(group_concat(value, ' '), '') FROM json_each(p.tags)) AS tags
      FROM ${HEADS} WHERE ${ACTIVE} AND (? IS NULL OR p.id = ?)`).iterate(pageId, pageId);
    const insert = stmt(this.db, `INSERT INTO pages_fts (page_id, name, title, tags, change_summary, body)
      VALUES (?, ?, ?, ?, ?, ?)`);
    for (const row of rows) {
      const { id, name, title, tags, change_summary, body } = row as {
        id: string; name: string; title: string; tags: string; change_summary: string | null; body: string;
      };
      insert.run(id, name, title.normalize("NFC"), tags.normalize("NFC"), change_summary?.normalize("NFC") ?? null, body.normalize("NFC"));
    }
  }

  rebuildSearchIndex(): void {
    tx(this.db, () => {
      this.db.exec("DELETE FROM pages_fts");
      this.indexHeads(null);
    });
  }

  private filters({ project, tag }: Filters) {
    const clauses: string[] = [];
    const args: string[] = [];
    if (project != null) {
      clauses.push("p.project_id = ?");
      args.push(this.store.projects().get(project).id);
    }
    if (tag != null) {
      clauses.push("EXISTS (SELECT 1 FROM json_each(p.tags) WHERE value = ?)");
      args.push(tag);
    }
    return { sql: clauses.map(clause => ` AND ${clause}`).join(""), args };
  }

  listPages(options: Filters & { state?: PageState | "all" } = {}) {
    const { sql, args } = this.filters(options);
    const rows = stmt(this.db, `SELECT ${SUMMARY} FROM ${HEADS} WHERE 1${sql} ORDER BY p.updated_at DESC, p.name`)
      .all(...args) as unknown as Summary[];
    const state = options.state ?? "active";
    const count = (s: PageState) => rows.filter(row => row.state === s).length;
    return {
      pages: rows.filter(row => state === "all" || state === row.state).map(summary),
      activeCount: count("active"), archivedCount: count("archived"), retractedCount: count("retracted"),
    };
  }

  searchPages(query: string, options: Filters & { limit?: number; includeTicketDocs?: boolean } = {}) {
    const terms = searchTerms(query);
    if (!terms.length) return { pages: [], ticketDocuments: [] };
    const { sql, args } = this.filters(options);
    const limit = options.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 0) throw new StapleError("validation", "Use a non-negative integer for the search limit.");
    const delimiter = newId();
    const match = pageSearchMatch(terms);
    const rows = stmt(this.db, `SELECT ${SUMMARY},
      bm25(pages_fts, 0, 3.0, 4.0, 2.0, 1.5, 1.0) AS score,
      snippet(pages_fts, -1, ?, ?, '…', 24) AS marked
      FROM ${HEADS} JOIN pages_fts ON p.id = pages_fts.page_id
      WHERE pages_fts MATCH ? AND ${ACTIVE}${sql}
      ORDER BY score, p.updated_at DESC, p.name LIMIT ?`).all(delimiter, delimiter, match, ...args, limit) as unknown as
      (Summary & { score: number; marked: string })[];
    const pages = rows.map(({ marked, ...row }) => ({ ...summary(row), ...pageSnippet(marked, delimiter) }));
    const ticketDocuments = options.includeTicketDocs ? this.documents({ terms, project: options.project, limit }) : [];
    return { pages, ticketDocuments };
  }

  // Only a pin's UUID is stable. Read the number and text from that revision on every lookup.
  private links(by: "page_id" | "issue_id", id: string, otherId?: string) {
    const rows = stmt(this.db, `SELECT l.id, l.page_id AS pageId, l.issue_id AS issueId, l.pinned_revision_id AS pinnedRevisionId,
      i.identifier, i.title AS issueTitle, i.kind, i.status, p.name, p.title, p.current_revision AS currentRevision,
      p.head_revision_id AS headRevisionId, h.retracted_reason AS retractedReason,
      ${STATE} AS state,
      r.id AS revisionId, r.revision, r.change_summary AS changeSummary, r.author, r.created_at AS revisionAt,
      CASE WHEN h.retracted = 0 AND r.retracted = 0 THEN r.body END AS body,
      CASE WHEN l.pinned_revision_id IS NULL OR h.retracted = 1 OR i.plan_maturity = 'dropped'
        OR ${voidedSql(this.db, "i")} OR i.status IN ${this.store.resolvedSql()}
        THEN 0 ELSE max(0, p.current_revision - r.revision) END AS behind
      FROM page_links l JOIN issues i ON i.id = l.issue_id
      JOIN pages p ON p.id = l.page_id JOIN page_revisions h ON h.id = p.head_revision_id
      JOIN page_revisions r ON r.id = coalesce(l.pinned_revision_id, p.head_revision_id) AND r.page_id = p.id
      WHERE l.${by} = ? AND (? IS NULL OR l.issue_id = ?)
        ${by === "page_id" ? `AND ${visibleSql(this.db, "i")}` : ""}
      ORDER BY p.name, i.identifier`)
      .all(id, otherId ?? null, otherId ?? null) as unknown as Array<{
        id: string; pageId: string; issueId: string; pinnedRevisionId: string | null;
        identifier: string; issueTitle: string; kind: string; status: string; name: string; title: string;
        currentRevision: number; headRevisionId: string; retractedReason: string | null; state: PageState;
        revisionId: string; revision: number; author: string | null; revisionAt: string;
        changeSummary: string | null; body: string | null; behind: number;
      }>;
    return rows.map(row => {
      const missedRevisions = row.behind === 0 ? [] : stmt(this.db, `SELECT revision, change_summary AS changeSummary
        FROM page_revisions WHERE page_id = ? AND revision > ? AND revision <= ? ORDER BY revision`)
        .all(row.pageId, row.revision, row.currentRevision) as Array<{ revision: number; changeSummary: string | null }>;
      return {
        ...row, mode: row.pinnedRevisionId ? "pinned" as const : "live" as const,
        tokens: row.body === null ? 0 : pageTokens(row.body), missedRevisions,
      };
    });
  }

  linkPage(ref: string, issueRef: string, options: { mode?: "live" | "pinned"; revision?: RevisionRef; author?: string | null } = {}) {
    return tx(this.db, () => {
      const issue = this.store.writeTarget(issueRef);
      if (options.mode !== undefined && options.mode !== "live" && options.mode !== "pinned") {
        throw new StapleError("validation", "Choose a live or pinned link.");
      }
      const pinned = options.mode === "pinned";
      if (!pinned && options.revision !== undefined) throw new StapleError("validation", "Choose a pinned link to name a revision.");
      const page = this.getPage(ref, options.revision);
      if (pinned && (page.retracted || page.state === "retracted")) {
        throw new StapleError("validation", "A pin needs a standing revision of a page that has not been retracted.");
      }
      const now = nowIso();
      stmt(this.db, `INSERT INTO page_links (id, page_id, issue_id, pinned_revision_id, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(page_id, issue_id) DO UPDATE SET pinned_revision_id = excluded.pinned_revision_id, updated_at = excluded.updated_at
        WHERE ? IS NOT NULL`)
        .run(newId(), page.id, issue.id, pinned ? page.revisionId : null, options.author ?? null, now, now, options.mode ?? null);
      return this.links("page_id", page.id, issue.id)[0]!;
    });
  }

  unlinkPage(ref: string, issueRef: string): boolean {
    return tx(this.db, () => {
      const issue = this.store.writeTarget(issueRef);
      const page = this.getPage(ref);
      return stmt(this.db, "DELETE FROM page_links WHERE page_id = ? AND issue_id = ?").run(page.id, issue.id).changes > 0;
    });
  }

  listPageLinks(ref: string) {
    return this.links("page_id", this.getPage(ref).id);
  }

  listIssuePages(issueRef: string) {
    return this.links("issue_id", this.store.getIssue(issueRef).id);
  }

  /** Promotion survives unlinking. Resolve the most recent copy first, as in document search. */
  documentPromotions(issueId: string) {
    return stmt(this.db, `SELECT source_document_key AS key, name, title FROM pages
      WHERE source_issue_id = ? ORDER BY created_at DESC, id`).all(issueId) as Array<{ key: string; name: string; title: string }>;
  }

  listRevisions(ref: string) {
    const { id } = this.getPage(ref);
    const pins = stmt(this.db, `SELECT l.pinned_revision_id AS pin, i.id, i.identifier, i.title
      FROM page_links l JOIN issues i ON i.id = l.issue_id
      WHERE l.page_id = ? AND l.pinned_revision_id IS NOT NULL AND ${visibleSql(this.db, "i")}
      ORDER BY i.identifier`).all(id) as Array<{ pin: string; id: string; identifier: string; title: string }>;
    const rows = stmt(this.db, `SELECT ${REVISION}, r.retracted_reason AS retractedReason
      FROM page_revisions r WHERE r.page_id = ? ORDER BY r.revision DESC`).all(id) as unknown as
      (RevisionRow & { retractedReason: string | null })[];
    return rows.map(row => ({
      ...row, retracted: row.retracted === 1,
      pinnedBy: pins.filter(issue => issue.pin === row.revisionId).map(({ pin, ...issue }) => issue),
    }));
  }

  promoteDocumentToPage(issueRef: string, key: string, options: PageDetails & { name: string; author?: string | null }) {
    return tx(this.db, () => {
      const issue = this.store.writeTarget(issueRef);
      const doc = this.store.getDocument(issue.id, key);
      if (doc.key === "worklog" || doc.key === "brief" || this.store.documentEvidence(issue.id, doc.key)) {
        throw new StapleError("validation", "A worklog, brief or evidence file cannot become a page.", { key: doc.key });
      }
      const page = this.create(options.name, doc.body, { ...options, title: options.title ?? doc.title ?? doc.key },
        { issueId: issue.id, key: doc.key });
      this.linkPage(page.id, issue.id, { author: options.author });
      return page;
    });
  }

  listPromotableDocuments(issueRef?: string, limit?: number) {
    return this.documents({ limit, issueId: issueRef == null ? undefined : this.store.getIssue(issueRef).id });
  }

  /** A separate fold of current ticket and idea documents. Nothing here enters the page index. */
  private documents(options: { issueId?: string; terms?: string[]; project?: string; limit?: number }) {
    const project = this.projectId(options.project);
    const rows = stmt(this.db, `SELECT d.issue_id AS issueId, i.identifier, i.title AS issueTitle, i.project_id AS projectId, d.key,
      NULLIF(d.title, '') AS title, d.current_revision AS revision, r.body, p.name, p.title AS pageTitle
      FROM documents d JOIN issues i ON i.id = d.issue_id
      JOIN document_revisions r ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
      LEFT JOIN pages p ON p.id = (
        SELECT id FROM pages WHERE source_issue_id = d.issue_id AND source_document_key = d.key
        ORDER BY created_at DESC, id LIMIT 1
      )
      WHERE ${visibleSql(this.db, "i")} AND ${standingSql(this.db)}
        AND (? IS NULL OR d.issue_id = ?) AND (? IS NULL OR i.project_id = ?)
      ORDER BY d.updated_at DESC, i.identifier, d.key`).iterate(options.issueId ?? null, options.issueId ?? null, project, project);
    const results = [];
    for (const row of rows) {
      if (results.length === options.limit) break;
      const { body, name, pageTitle, ...doc } = row as {
        issueId: string; identifier: string; issueTitle: string; projectId: string | null; key: string; title: string | null; revision: number;
        body: string; name: string | null; pageTitle: string | null;
      };
      if (options.terms) {
        const text = `${doc.title ?? ""}\n${body}`.toLowerCase().normalize("NFC");
        if (!options.terms.every(term => text.includes(term))) continue;
      } else if (doc.key === "brief" || doc.key === "worklog" || parseEvidenceDocument(body)) continue;
      results.push({ ...doc, promotedToPage: name ? { name, title: pageTitle } : null });
    }
    return results;
  }
}
