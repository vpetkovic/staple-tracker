/**
 * What changed on a conversation's followed items since the reader last looked.
 *
 * A snapshot reads one page of a selection (`thread-selections.ts`) or of a one-off list of
 * explicit references, and answers for each item: what it is now, whether it needs the person
 * (a pending gate, a review, an idea's open questions), what holds it back, and what is new
 * since the reader's last acknowledged read. It is a timestamped, bounded read: a page of the
 * selection (at most {@link THREAD_PAGE_MAX} items) with its total and a continuation, a fixed
 * number of batched queries per page whatever its size plus a milestone's own progress read for
 * each milestone on it, one hub write for every first-read baseline, and no provider call (a
 * linked pull request's status is the copy this machine last read, with its age).
 *
 * ## Read positions
 *
 * An item's position is a token of its state as one snapshot saw it: the newest event on the
 * item, the newest comment row, its status, its gate, a milestone's progress and its pull
 * requests' checks. Comments are followed by their row, not their date, so a comment synced in
 * late from another device, dated before the last read, still counts as new.
 *
 * - The first read of a saved item, one with no position, records the snapshot's token as the
 *   baseline and reports no change: that is where its history starts.
 * - Every later read compares the item with its stored position and reports the difference. A
 *   read never moves a stored position, so a refresh, a failed refresh or a second card can
 *   never clear a change: only an acknowledgement does ({@link acknowledgeReads}).
 * - An acknowledgement records the token the reader was shown. A token older than the stored one
 *   (an older card) is refused as stale, so a stored position only moves forward.
 * - A one-off list has no saved items, so it records nothing and reports no change.
 *
 * ## Missing items
 *
 * A followed issue that is gone from the workspace, or a pull request no longer linked to any
 * record here, is reported as missing in its place, last; the rest of the page reads as usual. An
 * item whose facts cannot be read is reported the same way rather than failing the page.
 */
import { createHash } from "node:crypto";
import { tx } from "./db.js";
import { MILESTONE_KIND } from "./milestones.js";
import { IDEA_KIND } from "./plan.js";
import { parseQuestions } from "./plan-store.js";
import { isIdeaNumber } from "./idea-numbers.js";
import type { WorkspaceStore } from "./store.js";
import {
  THREAD_PAGE_DEFAULT,
  THREAD_PAGE_MAX,
  type ThreadItem,
  type ThreadItemRef,
  type ThreadItemSource,
  type ThreadSelections,
} from "./thread-selections.js";
import { StapleError, nowIso, type StatusCategory } from "./types.js";
import { standingSql, visibleSql, voidedSql } from "./visibility.js";

/** Presentation order: what needs the person, what is held back, what changed, the rest, then what is gone. */
export const THREAD_GROUPS = ["needs_you", "blocked", "changed", "unchanged", "missing"] as const;
export type ThreadGroup = (typeof THREAD_GROUPS)[number];

/**
 * How the item's changes were read: `baseline` (this read recorded where its history starts),
 * `read` (compared with the last acknowledged position), `unsaved` (a one-off list keeps no
 * history) or `unknown` (the stored position is not one this build reads; the next
 * acknowledgement replaces it).
 */
export type ThreadReadState = "baseline" | "read" | "unsaved" | "unknown";

export type ThreadNeed = "gate" | "review" | "questions";

export type CheckState = "passing" | "failing" | "pending";

export interface ThreadPullRequest {
  resourceId: string;
  key: string;
  url: string;
  title: string | null;
  /** The provider's state as last read here (`open`, `draft`, `merged`, `closed`), or null when none was read. */
  state: string | null;
  checks: { state: CheckState; failing: string[] } | null;
  /** When this machine last read it, and how long before the snapshot; null when it never was. */
  fetchedAt: string | null;
  ageSeconds: number | null;
}

export interface ThreadMilestoneProgress {
  done: number;
  countable: number;
  percent: number | null;
  criteriaMet: number;
  criteriaTotal: number;
}

export type ThreadChange =
  | { type: "comments"; count: number; latest: { author: string; preview: string; at: string } | null }
  | { type: "events"; count: number; kinds: Record<string, number> }
  | { type: "status"; from: string | null; to: string }
  | { type: "gate"; from: string | null; to: string | null }
  | { type: "milestone_progress"; from: ThreadMilestoneProgress; to: ThreadMilestoneProgress }
  | { type: "pull_requests"; checks: { from: CheckState | null; to: CheckState | null }; state: { from: string | null; to: string | null } | null; keys: string[] };

export interface ThreadIssueFacts {
  identifier: string;
  /** Its idea number when it is or was an idea (an epic promoted from one keeps it); else null. */
  ideaNumber: string | null;
  title: string;
  kind: string;
  status: string;
  statusCategory: StatusCategory | null;
  assignee: string | null;
  holder: string | null;
  /** `requestedAt` names the gate cycle, so a decision can say which one it saw. */
  gate: { state: string; owner: string | null; requestedBy: string | null; requestedAt: string | null; resolvedBy: string | null } | null;
  unblockOwner: string | null;
}

/**
 * A record another one names (a child, a blocker, the record a pull request is linked to), as
 * far as a card draws its row; its page is read when it is opened.
 */
export interface ThreadRelatedRecord {
  id: string;
  identifier: string;
  /** Its idea number when it is or was an idea; null otherwise. */
  ideaNumber: string | null;
  title: string;
  kind: string;
  status: string;
  statusCategory: StatusCategory | null;
}

/**
 * Where a record stands in Staple's review: its gate (`pending`, `approved`,
 * `changes_requested`), else `in_review` while its status is a review status, else null. A
 * provider's own review decision on a pull request is not in the copy this machine keeps, so it
 * is never claimed here.
 */
export type ThreadReviewState = "pending" | "approved" | "changes_requested" | "in_review";

export interface ThreadMilestoneCriterion {
  position: number;
  text: string;
  verdict: "met" | "unmet" | "unknown";
  /** Why a criterion reads unknown (not marked yet, reworded, evidence no longer holds); null otherwise. */
  why: string | null;
}

export interface ThreadSnapshotItem {
  ref: ThreadItemRef;
  /** Its place in the selection (or the one-off list); the continuation counts in these. */
  seq: number;
  source: ThreadItemSource | null;
  group: ThreadGroup;
  missing: { reason: "removed" | "unlinked" | "unreadable"; message: string } | null;
  issue: ThreadIssueFacts | null;
  /**
   * For a followed pull request: its own facts and the records it is linked to, `linked` naming
   * the first {@link LINKED_SHOWN} of them with their review state in Staple.
   */
  pullRequest: (ThreadPullRequest & { linkedTo: string[]; linked: Array<ThreadRelatedRecord & { review: ThreadReviewState | null }> }) | null;
  needsYou: ThreadNeed[];
  /** What still holds it back; `items` names the first {@link BLOCKERS_SHOWN} so a card can open them. */
  blockedBy: { count: number; identifiers: string[]; items: ThreadRelatedRecord[] };
  openQuestions: { count: number; first: string[] } | null;
  /** A record with children (an epic): how many, how many are resolved, and the first {@link CHILDREN_SHOWN}. */
  children: { count: number; resolved: number; items: ThreadRelatedRecord[] } | null;
  milestone: ThreadMilestoneProgress | null;
  /** A milestone's criteria as its check reads them, the first {@link CRITERIA_SHOWN}; null for anything else. */
  milestoneCriteria: ThreadMilestoneCriterion[] | null;
  /** An issue's linked pull requests, newest link last, at most {@link PULL_REQUESTS_SHOWN}. */
  pullRequests: { count: number; items: ThreadPullRequest[] };
  read: { state: ThreadReadState; at: string | null };
  changes: ThreadChange[];
  /** The token to acknowledge this item as read at this snapshot; null for a missing item. */
  position: string | null;
}

export interface ThreadSnapshot {
  asOf: string;
  workspace: string;
  /** A saved selection, a one-off list of explicit references, or a binding nothing is followed under yet. */
  kind: "selection" | "list" | "unbound";
  /** The saved selection read, or null for a one-off list. */
  collection: { key: string; bound: boolean } | null;
  /** `total` items in the selection or list; `next` is the `after` of the next page, null at the end. */
  page: { total: number; shown: number; next: number | null };
  /** Over this page's items. */
  counts: Record<ThreadGroup, number> & { changed: number };
  items: ThreadSnapshotItem[];
  /** Explicit references of a one-off list that named nothing here. */
  unresolved: string[];
}

export const PULL_REQUESTS_SHOWN = 5;
const BLOCKERS_SHOWN = 5;
const QUESTIONS_SHOWN = 3;
export const CHILDREN_SHOWN = 8;
export const CRITERIA_SHOWN = 10;
const LINKED_SHOWN = 5;
const POSITION_PREFIX = "rp1";
/** How far ahead of this machine's clock an acknowledged token may claim to be. */
const FUTURE_SKEW_MS = 1000;
const RESOLVED: ReadonlySet<StatusCategory> = new Set(["done", "cancelled"]);
const CHECK_RANK: Record<CheckState, number> = { passing: 1, pending: 2, failing: 3 };

// ---------- positions ----------

interface Position {
  /** Which item the token is for (a digest of its reference), so one item's token never lands on another. */
  i: string;
  /** The snapshot's time, ms. */
  t: number;
  /** Newest event seq on the item, and newest comment row. */
  e: number;
  c: number;
  /** Status id, gate state, and a digest of the gate's fields. */
  s: string;
  g: string;
  gd: string;
  /** Milestone progress: done, countable, criteria met, criteria total. */
  m: [number, number, number, number] | null;
  /** Pull requests: worst check state ("" for none), the state of a followed one, a digest of them all. */
  pc: string;
  px: string;
  pd: string;
}

const digest = (value: string, length = 8): string => createHash("sha256").update(value).digest("hex").slice(0, length);
/** The item a token is for, within one selection (or within no selection, for a one-off list). */
const refDigest = (scope: string, ref: ThreadItemRef): string => digest(`${scope}\0${ref.kind}:${ref.id}`);
/**
 * A state word as a token holds it: itself when it is short and plain, otherwise a digest marked
 * with `~`, so a token always fits its 256 characters whatever a status or provider state is
 * called. A digest still tells a change; it only cannot name what the state was.
 */
const short = (value: string): string => (/^[A-Za-z0-9_.-]{0,32}$/.test(value) ? value : `~${digest(value, 10)}`);
const named = (value: string): string | null => (value === "" || value.startsWith("~") ? null : value);

export function encodePosition(position: Position): string {
  return [
    POSITION_PREFIX,
    `i=${position.i}`,
    `t=${position.t}`,
    `e=${position.e}`,
    `c=${position.c}`,
    `s=${position.s}`,
    `g=${position.g}`,
    `gd=${position.gd}`,
    `m=${position.m ? position.m.join(".") : ""}`,
    `pc=${position.pc}`,
    `px=${position.px}`,
    `pd=${position.pd}`,
  ].join("|");
}

/** A token this build wrote, or null for anything else. */
export function decodePosition(token: string | null | undefined): Position | null {
  if (typeof token !== "string" || token.length > 256) return null;
  const [prefix, ...parts] = token.split("|");
  if (prefix !== POSITION_PREFIX) return null;
  const fields = new Map<string, string>();
  for (const part of parts) {
    const at = part.indexOf("=");
    if (at <= 0) return null;
    fields.set(part.slice(0, at), part.slice(at + 1));
  }
  const int = (name: string): number | null => {
    const raw = fields.get(name);
    if (raw === undefined || !/^\d{1,16}$/.test(raw)) return null;
    return Number(raw);
  };
  const hex = (name: string): string | null => {
    const raw = fields.get(name);
    return raw !== undefined && /^[0-9a-f]{0,16}$/.test(raw) ? raw : null;
  };
  {
    const i = hex("i"), t = int("t"), e = int("e"), c = int("c"), gd = hex("gd"), pd = hex("pd");
    const s = fields.get("s"), g = fields.get("g"), m = fields.get("m"), pc = fields.get("pc"), px = fields.get("px");
    if (i === null || !i || t === null || e === null || c === null || gd === null || pd === null) return null;
    if (s === undefined || g === undefined || m === undefined || pc === undefined || px === undefined) return null;
    if (pc !== "" && !(pc in CHECK_RANK)) return null;
    let progress: Position["m"] = null;
    if (m !== "") {
      const numbers = m.split(".");
      if (numbers.length !== 4 || numbers.some((n) => !/^\d{1,9}$/.test(n))) return null;
      progress = numbers.map(Number) as [number, number, number, number];
    }
    const word = /^(~[0-9a-f]{10}|[A-Za-z0-9_.-]{0,32})$/;
    if (!word.test(s) || !word.test(g) || !word.test(px)) return null;
    return { i, t, e, c, s, g, gd, m: progress, pc, px, pd };
  }
}

// ---------- the snapshot ----------

export type ThreadSnapshotSource =
  | { kind: "selection"; selections: ThreadSelections; key: string; bound: boolean }
  | { kind: "list"; items: readonly ThreadItemRef[]; unresolved?: readonly string[] };

export interface ThreadSnapshotOptions {
  after?: number | null;
  limit?: number;
  now?: () => string;
  /** An empty list standing for a conversation binding nothing is followed under yet. */
  unbound?: boolean;
}

interface IssueRow {
  id: string;
  identifier: string;
  title: string;
  kind: string;
  status: string;
  assignee: string | null;
  checkout_agent: string | null;
  gate_state: string | null;
  gate_owner: string | null;
  gate_requested_by: string | null;
  gate_requested_at: string | null;
  gate_resolved_by: string | null;
  gate_resolved_at: string | null;
  unblock_owner: string | null;
  acceptance_criteria: string | null;
  plan_idea_number: string | null;
  plan_maturity: string | null;
  plan_delivered_on: string | null;
  hidden: number;
}

type LinkedPullRequestFacts = PullRequestRow & { state: string | null; checks: ThreadPullRequest["checks"]; headSha: string | null };

interface PullRequestRow {
  id: string;
  display_key: string;
  url: string;
  title: string | null;
  status_json: string | null;
  fetched_at: string | null;
}

/** One page of a selection or a one-off list, with what changed on each item since the reader's last read. */
export function threadSnapshot(store: WorkspaceStore, source: ThreadSnapshotSource, options: ThreadSnapshotOptions = {}): ThreadSnapshot {
  const asOf = (options.now ?? nowIso)();
  const limit = pageLimit(options.limit);
  const after = pageAfter(options.after);
  let held: Held[];
  let total: number;
  let next: number | null;
  if (source.kind === "selection") {
    const page = source.selections.items(source.key, { after, limit });
    held = page.items;
    total = page.total;
    next = page.next;
  } else {
    const all = source.items.map((ref, index) => ({ ...ref, seq: index + 1, source: null, readPosition: null, readAt: null }));
    const rest = all.filter((item) => item.seq > after);
    held = rest.slice(0, limit);
    total = all.length;
    next = rest.length > limit ? held[held.length - 1]!.seq : null;
  }

  const items = store.readScope(() => {
    const facts = readFacts(store, held);
    const described = held.map((item): Described => {
      try {
        return describe(store, source.kind === "selection" ? source.key : "", item, facts, asOf);
      } catch (error) {
        return missingItem(item, "unreadable", `Its facts could not be read: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    return withChanges(store, source, held, described, asOf);
  });
  items.sort((a, b) => THREAD_GROUPS.indexOf(a.group) - THREAD_GROUPS.indexOf(b.group) || a.seq - b.seq);

  const counts = Object.fromEntries(THREAD_GROUPS.map((group) => [group, 0])) as Record<ThreadGroup, number> & { changed: number };
  for (const item of items) counts[item.group] += 1;
  counts.changed = items.filter((item) => item.changes.length > 0).length;
  return {
    asOf,
    workspace: store.slug,
    kind: source.kind === "selection" ? "selection" : options.unbound ? "unbound" : "list",
    collection: source.kind === "selection" ? { key: source.key, bound: source.bound } : null,
    page: { total, shown: items.length, next },
    counts,
    items,
    unresolved: source.kind === "list" ? [...(source.unresolved ?? [])] : [],
  };
}

function pageLimit(limit: number | undefined): number {
  if (limit === undefined) return THREAD_PAGE_DEFAULT;
  if (typeof limit !== "number" || !Number.isFinite(limit)) throw new StapleError("validation", "A page limit is a number.");
  return Math.min(Math.max(1, Math.trunc(limit)), THREAD_PAGE_MAX);
}

function pageAfter(after: number | null | undefined): number {
  if (after === undefined || after === null) return 0;
  if (typeof after !== "number" || !Number.isInteger(after) || after < 0) {
    throw new StapleError("validation", "A continuation is the `next` of an earlier page.");
  }
  return after;
}

/** Everything a page needs, in a fixed number of batched reads whatever the page's size. */
interface PageFacts {
  issues: Map<string, IssueRow>;
  lastEvent: Map<string, number>;
  lastComment: Map<string, number>;
  blockers: Map<string, ThreadRelatedRecord[]>;
  children: Map<string, { count: number; resolved: number; items: ThreadRelatedRecord[] }>;
  questions: Map<string, string>;
  linked: Map<string, LinkedPullRequestFacts[]>;
  pullRequests: Map<string, FollowedPullRequestRow>;
}

type FollowedPullRequestRow = PullRequestRow & { linkedTo: string[]; linked: Array<ThreadRelatedRecord & { review: ThreadReviewState | null }> };

function readFacts(store: WorkspaceStore, held: readonly ThreadItemRef[]): PageFacts {
  const issueIds = held.filter((item) => item.kind === "issue").map((item) => item.id);
  const resourceIds = held.filter((item) => item.kind === "pull_request").map((item) => item.id);
  const ids = JSON.stringify(issueIds);
  const issues = new Map(
    (
      store.db
        .prepare(
          `SELECT id, identifier, title, kind, status, assignee, checkout_agent, gate_state, gate_owner, gate_requested_by, gate_requested_at,
                  gate_resolved_by, gate_resolved_at, unblock_owner, acceptance_criteria, plan_idea_number, plan_maturity, plan_delivered_on, ${voidedSql(store.db)} AS hidden
             FROM issues WHERE id IN (SELECT value FROM json_each(?))`,
        )
        .all(ids) as unknown as IssueRow[]
    ).map((row) => [row.id, row]),
  );
  const maxBy = (sql: string): Map<string, number> =>
    new Map((store.db.prepare(sql).all(ids) as Array<{ issue_id: string; n: number }>).map((row) => [row.issue_id, Number(row.n)]));
  const lastEvent = maxBy("SELECT issue_id, MAX(seq) AS n FROM events WHERE issue_id IN (SELECT value FROM json_each(?)) GROUP BY issue_id");
  const lastComment = maxBy("SELECT issue_id, MAX(rowid) AS n FROM comments WHERE issue_id IN (SELECT value FROM json_each(?)) GROUP BY issue_id");
  const related = (row: { id: string; identifier: string; title: string; kind: string; status: string; plan_idea_number: string | null }): ThreadRelatedRecord => ({
    id: row.id,
    identifier: row.identifier,
    ideaNumber: row.plan_idea_number ?? (row.kind === IDEA_KIND && isIdeaNumber(row.identifier) ? row.identifier : null),
    title: row.title,
    kind: row.kind,
    status: row.status,
    statusCategory: store.categoryOf(row.status),
  });
  const blockers = new Map<string, ThreadRelatedRecord[]>();
  for (const row of store.db
    .prepare(
      `SELECT r.blocked_id, i.id, i.identifier, i.title, i.kind, i.status, i.plan_idea_number FROM relations r JOIN issues i ON i.id = r.blocker_id
        WHERE r.type = 'blocks' AND r.blocked_id IN (SELECT value FROM json_each(?)) ORDER BY r.blocked_id, i.identifier`,
    )
    .all(ids) as Array<{ blocked_id: string; id: string; identifier: string; title: string; kind: string; status: string; plan_idea_number: string | null }>) {
    const list = blockers.get(row.blocked_id) ?? [];
    list.push(related(row));
    blockers.set(row.blocked_id, list);
  }
  // Each record's children: the count and how many are resolved over all of them, and the first
  // few in the tree's order. One windowed read for the page, however many children there are.
  const children = new Map<string, { count: number; resolved: number; items: ThreadRelatedRecord[] }>();
  const resolvedStatuses = JSON.stringify(store.getStatuses().filter((status) => RESOLVED.has(status.category)).map((status) => status.id));
  for (const row of store.db
    .prepare(
      `SELECT parent_id, id, identifier, title, kind, status, plan_idea_number, n, total, resolved FROM (
         SELECT c.parent_id, c.id, c.identifier, c.title, c.kind, c.status, c.plan_idea_number,
                ROW_NUMBER() OVER (PARTITION BY c.parent_id ORDER BY c.created_at, c.identifier) AS n,
                COUNT(*) OVER (PARTITION BY c.parent_id) AS total,
                SUM(CASE WHEN c.status IN (SELECT value FROM json_each(?)) THEN 1 ELSE 0 END) OVER (PARTITION BY c.parent_id) AS resolved
           FROM issues c WHERE c.parent_id IN (SELECT value FROM json_each(?)) AND ${visibleSql(store.db, "c")})
        WHERE n <= ? ORDER BY parent_id, n`,
    )
    .all(resolvedStatuses, ids, CHILDREN_SHOWN) as Array<{ parent_id: string; id: string; identifier: string; title: string; kind: string; status: string; plan_idea_number: string | null; total: number; resolved: number }>) {
    const entry = children.get(row.parent_id) ?? { count: Number(row.total), resolved: Number(row.resolved), items: [] };
    entry.items.push(related(row));
    children.set(row.parent_id, entry);
  }
  const questions = new Map(
    (
      store.db
        .prepare(
          `SELECT d.issue_id, v.body FROM documents d
             JOIN document_revisions v ON v.issue_id = d.issue_id AND v.key = d.key AND v.revision = d.current_revision
            WHERE d.key = 'questions' AND ${standingSql(store.db, "v")} AND d.issue_id IN (SELECT value FROM json_each(?))`,
        )
        .all(ids) as Array<{ issue_id: string; body: string }>
    ).map((row) => [row.issue_id, row.body]),
  );
  // Each ticket's linked pull requests, from the saved copy this machine reads (its own, or a
  // newer shared one), newest link last. A copy this build cannot read is state unknown, never a
  // failed page.
  const linked = new Map<string, LinkedPullRequestFacts[]>();
  for (const row of store.db
    .prepare(
      `SELECT l.issue_id, r.id, r.display_key, r.url,
              CASE WHEN p.fetched_at IS NOT NULL AND (r.fetched_at IS NULL OR p.fetched_at >= r.fetched_at) THEN p.title ELSE r.title END AS title,
              CASE WHEN p.fetched_at IS NOT NULL AND (r.fetched_at IS NULL OR p.fetched_at >= r.fetched_at) THEN p.status_json ELSE r.status_json END AS status_json,
              CASE WHEN p.fetched_at IS NOT NULL AND (r.fetched_at IS NULL OR p.fetched_at >= r.fetched_at) THEN p.fetched_at ELSE r.fetched_at END AS fetched_at
         FROM external_links l JOIN external_resources r ON r.id = l.resource_id LEFT JOIN external_private_cache p ON p.resource_id = r.id
        WHERE r.kind = 'pull_request' AND l.issue_id IN (SELECT value FROM json_each(?))
        ORDER BY l.issue_id, l.position, l.created_at, l.rowid`,
    )
    .all(ids) as unknown as Array<PullRequestRow & { issue_id: string }>) {
    let status: ReturnType<typeof parseStatus>;
    try {
      status = parseStatus(row.status_json);
    } catch {
      status = { state: null, checks: null, headSha: null };
    }
    const list = linked.get(row.issue_id) ?? [];
    list.push({ ...row, ...status });
    linked.set(row.issue_id, list);
  }
  const pullRequests = new Map<string, FollowedPullRequestRow>();
  if (resourceIds.length > 0) {
    // A followed pull request, from the saved copy this machine reads (its own, or a newer shared one).
    const rows = store.db
      .prepare(
        `SELECT r.id, r.display_key, r.url,
                CASE WHEN p.fetched_at IS NOT NULL AND (r.fetched_at IS NULL OR p.fetched_at >= r.fetched_at) THEN p.title ELSE r.title END AS title,
                CASE WHEN p.fetched_at IS NOT NULL AND (r.fetched_at IS NULL OR p.fetched_at >= r.fetched_at) THEN p.status_json ELSE r.status_json END AS status_json,
                CASE WHEN p.fetched_at IS NOT NULL AND (r.fetched_at IS NULL OR p.fetched_at >= r.fetched_at) THEN p.fetched_at ELSE r.fetched_at END AS fetched_at
           FROM external_resources r LEFT JOIN external_private_cache p ON p.resource_id = r.id
          WHERE r.kind = 'pull_request' AND r.id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(resourceIds)) as unknown as PullRequestRow[];
    for (const row of rows) pullRequests.set(row.id, { ...row, linkedTo: [], linked: [] });
    for (const row of store.db
      .prepare(
        `SELECT l.resource_id, i.id, i.identifier, i.title, i.kind, i.status, i.gate_state, i.plan_idea_number FROM external_links l JOIN issues i ON i.id = l.issue_id
          WHERE l.resource_id IN (SELECT value FROM json_each(?)) AND ${visibleSql(store.db, "i")} ORDER BY l.created_at, i.identifier`,
      )
      .all(JSON.stringify(resourceIds)) as Array<{ resource_id: string; id: string; identifier: string; title: string; kind: string; status: string; gate_state: string | null; plan_idea_number: string | null }>) {
      const pr = pullRequests.get(row.resource_id);
      if (!pr) continue;
      pr.linkedTo.push(row.identifier);
      if (pr.linked.length < LINKED_SHOWN) {
        const record = related(row);
        pr.linked.push({ ...record, review: reviewState(row.gate_state, record.statusCategory) });
      }
    }
  }
  return { issues, lastEvent, lastComment, blockers, children, questions, linked, pullRequests };
}

type Held = ThreadItem | (ThreadItemRef & { seq: number; source: null; readPosition: null; readAt: null });

interface Described {
  out: ThreadSnapshotItem;
  /** The item's state as this snapshot saw it; null for a missing item. */
  current: Position | null;
}

/** One item's facts as they stand, and its position at this snapshot. Changes come later, batched. */
function describe(store: WorkspaceStore, scope: string, item: Held, facts: PageFacts, asOf: string): Described {
  const ref: ThreadItemRef = { kind: item.kind, id: item.id };
  const at = Date.parse(asOf);
  let issue: ThreadIssueFacts | null = null;
  let pullRequest: ThreadSnapshotItem["pullRequest"] = null;
  const needsYou: ThreadNeed[] = [];
  let blockedBy: ThreadSnapshotItem["blockedBy"] = { count: 0, identifiers: [], items: [] };
  let openQuestions: ThreadSnapshotItem["openQuestions"] = null;
  let children: ThreadSnapshotItem["children"] = null;
  let milestone: ThreadMilestoneProgress | null = null;
  let milestoneCriteria: ThreadMilestoneCriterion[] | null = null;
  let pullRequests: ThreadSnapshotItem["pullRequests"] = { count: 0, items: [] };
  let current: Position;

  if (ref.kind === "issue") {
    const row = facts.issues.get(ref.id);
    if (!row) return missingItem(item, "removed", "It is no longer in this workspace.");
    if (row.hidden === 1) return missingItem(item, "removed", `${row.identifier} was voided: it should never have existed. Drop what you read of it.`);
    const category = store.categoryOf(row.status);
    const gate = row.gate_state
      ? { state: row.gate_state, owner: row.gate_owner, requestedBy: row.gate_requested_by, requestedAt: row.gate_requested_at, resolvedBy: row.gate_resolved_by }
      : null;
    issue = {
      identifier: row.identifier,
      ideaNumber: row.plan_idea_number ?? (row.kind === IDEA_KIND && isIdeaNumber(row.identifier) ? row.identifier : null),
      title: row.title,
      kind: row.kind,
      status: row.status,
      statusCategory: category,
      assignee: row.assignee,
      holder: row.checkout_agent,
      gate,
      unblockOwner: row.unblock_owner,
    };
    const resolved = category !== null && RESOLVED.has(category);
    if (gate?.state === "pending") needsYou.push("gate");
    else if (category === "review") needsYou.push("review");
    const open = parseQuestions(facts.questions.get(ref.id) ?? null).filter((q) => !q.resolved && !q.deferred);
    if (open.length > 0 || row.kind === IDEA_KIND) openQuestions = { count: open.length, first: open.slice(0, QUESTIONS_SHOWN).map((q) => q.text) };
    // A dropped or delivered idea takes no answers: its questions wait on nobody.
    const settled = row.plan_maturity === "dropped" || row.plan_delivered_on !== null;
    if (open.length > 0 && !resolved && !settled) needsYou.push("questions");
    const holding = (facts.blockers.get(ref.id) ?? []).filter((b) => !(b.statusCategory !== null && RESOLVED.has(b.statusCategory)));
    blockedBy = { count: holding.length, identifiers: holding.slice(0, BLOCKERS_SHOWN).map((b) => b.identifier), items: holding.slice(0, BLOCKERS_SHOWN) };
    children = facts.children.get(ref.id) ?? null;
    if (row.kind === MILESTONE_KIND) {
      // A milestone's progress is its members' and its criteria's; a page holds few milestones.
      const progress = store.milestones().leafProgress(ref.id);
      const check = store.milestones().criteriaCheck(ref.id);
      const criteria = check.counts;
      milestone = { done: progress.counts.done, countable: progress.countable, percent: progress.percent, criteriaMet: criteria.met, criteriaTotal: criteria.total };
      milestoneCriteria = check.criteria.slice(0, CRITERIA_SHOWN).map((c) => ({ position: c.position, text: c.text, verdict: c.verdict, why: c.why }));
    }
    const linked = facts.linked.get(ref.id) ?? [];
    pullRequests = { count: linked.length, items: linked.slice(-PULL_REQUESTS_SHOWN).map((pr) => linkedPullRequest(pr, at)) };
    current = {
      i: refDigest(scope, ref),
      t: at,
      e: facts.lastEvent.get(ref.id) ?? 0,
      c: facts.lastComment.get(ref.id) ?? 0,
      s: short(row.status),
      g: short(row.gate_state ?? ""),
      gd: digest(JSON.stringify([row.gate_state, row.gate_owner, row.gate_requested_at, row.gate_resolved_by, row.gate_resolved_at])),
      m: milestone ? [milestone.done, milestone.countable, milestone.criteriaMet, milestone.criteriaTotal] : null,
      pc: worstChecks(linked.map((pr) => pr.checks?.state ?? null)) ?? "",
      px: "",
      pd: linked.length > 0 ? digest(JSON.stringify(linked.map((pr) => [pr.id, pr.state, pr.checks, pr.headSha]))) : "",
    };
  } else {
    const row = facts.pullRequests.get(ref.id);
    if (!row) return missingItem(item, "removed", "That pull request is no longer known here.");
    if (row.linkedTo.length === 0) return missingItem(item, "unlinked", "That pull request is no longer linked to any record here.");
    let status: ReturnType<typeof parseStatus>;
    try {
      status = parseStatus(row.status_json);
    } catch {
      status = { state: null, checks: null, headSha: null }; // a saved copy this build cannot read: state unknown
    }
    pullRequest = {
      resourceId: row.id,
      key: row.display_key,
      url: row.url,
      title: row.title,
      state: status.state,
      checks: status.checks,
      fetchedAt: row.fetched_at,
      ageSeconds: ageSeconds(row.fetched_at, at),
      linkedTo: row.linkedTo,
      linked: row.linked,
    };
    current = {
      i: refDigest(scope, ref),
      t: at,
      e: 0,
      c: 0,
      s: "",
      g: "",
      gd: "",
      m: null,
      pc: status.checks?.state ?? "",
      px: short(status.state ?? ""),
      pd: digest(JSON.stringify([status.state, status.checks, status.headSha])),
    };
  }

  return {
    out: {
      ref,
      seq: item.seq,
      source: item.source,
      group: "unchanged",
      missing: null,
      issue,
      pullRequest,
      needsYou,
      blockedBy,
      openQuestions,
      children,
      milestone,
      milestoneCriteria,
      pullRequests,
      read: { state: "unsaved", at: null },
      changes: [],
      position: encodePosition(current),
    },
    current,
  };
}

/**
 * Read each item against its stored position, and record a baseline for those read for the
 * first time. Batched: one hub write for every baseline, and one workspace read each for new
 * comments, the newest of them, and new events, whatever the page's size.
 */
function withChanges(store: WorkspaceStore, source: ThreadSnapshotSource, held: readonly Held[], described: readonly Described[], asOf: string): ThreadSnapshotItem[] {
  const refKey = (ref: ThreadItemRef) => `${ref.kind}:${ref.id}`;
  const stored = new Map<string, { token: string | null; at: string | null }>();
  const baselines = new Set<string>();
  if (source.kind === "selection") {
    for (const item of held) stored.set(refKey(item), { token: item.readPosition, at: item.readAt });
    const first = described.filter((d) => d.current !== null && stored.get(refKey(d.out.ref))?.token === null);
    if (first.length > 0) {
      const recorded = source.selections.startReads(source.key, first.map((d) => ({ ref: d.out.ref, position: d.out.position! })));
      for (const d of first) {
        const key = refKey(d.out.ref);
        if (recorded.has(key)) baselines.add(key);
        else {
          // A concurrent first read landed first: compare with the baseline it recorded.
          const now = source.selections.item(source.key, d.out.ref);
          stored.set(key, { token: now?.readPosition ?? null, at: now?.readAt ?? null });
        }
      }
    }
  }

  // What each issue's stored position counts from, for the batched reads below. A comment is new
  // when its row is newer than the position's (a comment synced in late writes a row and no event)
  // or its own event is (a comment written here, even under a row number a removed one had).
  const cursors: Array<[string, number, number]> = [];
  const decoded = new Map<string, Position | null>();
  for (const d of described) {
    if (d.current === null || source.kind === "list") continue;
    const key = refKey(d.out.ref);
    if (baselines.has(key)) continue;
    const position = decodePosition(stored.get(key)?.token);
    const usable = position && position.i === d.current.i ? position : null;
    decoded.set(key, usable);
    if (usable && d.out.ref.kind === "issue") cursors.push([d.out.ref.id, usable.c, usable.e]);
  }
  const newComments = new Map<string, { n: number; last: number }>();
  const latestComment = new Map<number, { author: string; preview: string; at: string }>();
  const newEvents = new Map<string, Map<string, number>>();
  if (cursors.length > 0) {
    const pairs = JSON.stringify(cursors);
    const cursorTable = "WITH b(id, c, e) AS (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(?))";
    for (const row of store.db
      .prepare(
        `${cursorTable} SELECT b.id AS issue_id, COUNT(*) AS n, MAX(c.rowid) AS last FROM b JOIN comments c ON c.issue_id = b.id AND c.deleted_at IS NULL
           AND (c.rowid > b.c OR c.id IN (SELECT json_extract(v.payload, '$.commentId') FROM events v WHERE v.issue_id = b.id AND v.kind = 'comment_added' AND v.seq > b.e))
         GROUP BY b.id`,
      )
      .all(pairs) as Array<{ issue_id: string; n: number; last: number }>) {
      newComments.set(row.issue_id, { n: Number(row.n), last: Number(row.last) });
    }
    if (newComments.size > 0) {
      for (const row of store.db
        .prepare("SELECT rowid AS r, author, substr(body, 1, 120) AS preview, created_at FROM comments WHERE rowid IN (SELECT value FROM json_each(?))")
        .all(JSON.stringify([...newComments.values()].map((c) => c.last))) as Array<{ r: number; author: string; preview: string; created_at: string }>) {
        latestComment.set(Number(row.r), { author: row.author, preview: row.preview, at: row.created_at });
      }
    }
    // A comment is counted from its own row above, so its event is not counted twice.
    for (const row of store.db
      .prepare(`${cursorTable} SELECT b.id AS issue_id, v.kind, COUNT(*) AS n FROM b JOIN events v ON v.issue_id = b.id AND v.seq > b.e AND v.kind <> 'comment_added' GROUP BY b.id, v.kind ORDER BY b.id, v.kind`)
      .all(pairs) as Array<{ issue_id: string; kind: string; n: number }>) {
      const kinds = newEvents.get(row.issue_id) ?? new Map<string, number>();
      kinds.set(row.kind, Number(row.n));
      newEvents.set(row.issue_id, kinds);
    }
  }

  return described.map(({ out, current }) => {
    if (current === null) return out;
    const key = refKey(out.ref);
    let read: ThreadSnapshotItem["read"];
    let changes: ThreadChange[] = [];
    if (source.kind === "list") read = { state: "unsaved", at: null };
    else if (baselines.has(key)) read = { state: "baseline", at: asOf };
    else {
      const position = decoded.get(key) ?? null;
      const at = stored.get(key)?.at ?? null;
      if (!position) read = { state: "unknown", at };
      else {
        read = { state: "read", at };
        changes = diff(out, position, current, newComments.get(out.ref.id) ?? null, latestComment, newEvents.get(out.ref.id) ?? null);
      }
    }
    const group: ThreadGroup =
      out.needsYou.length > 0 ? "needs_you" : out.blockedBy.count > 0 || out.issue?.statusCategory === "blocked" ? "blocked" : changes.length > 0 ? "changed" : "unchanged";
    return { ...out, read, changes, group };
  });
}

function diff(
  out: ThreadSnapshotItem,
  stored: Position,
  current: Position,
  comments: { n: number; last: number } | null,
  latestComment: ReadonlyMap<number, { author: string; preview: string; at: string }>,
  events: ReadonlyMap<string, number> | null,
): ThreadChange[] {
  const changes: ThreadChange[] = [];
  const checks = { from: (stored.pc || null) as CheckState | null, to: (current.pc || null) as CheckState | null };
  if (out.ref.kind === "pull_request") {
    if (current.pd !== stored.pd) {
      changes.push({
        type: "pull_requests",
        checks,
        state: stored.px !== current.px ? { from: named(stored.px), to: out.pullRequest?.state ?? null } : null,
        keys: out.pullRequest ? [out.pullRequest.key] : [],
      });
    }
    return changes;
  }
  if (comments) changes.push({ type: "comments", count: comments.n, latest: latestComment.get(comments.last) ?? null });
  if (current.s !== stored.s) changes.push({ type: "status", from: named(stored.s), to: out.issue!.status });
  if (current.gd !== stored.gd) changes.push({ type: "gate", from: named(stored.g), to: out.issue!.gate?.state ?? null });
  if (current.m && (stored.m === null || current.m.join(".") !== stored.m.join("."))) {
    changes.push({ type: "milestone_progress", from: progressOf(stored.m ?? [0, 0, 0, 0]), to: progressOf(current.m) });
  }
  if (current.pd !== stored.pd) changes.push({ type: "pull_requests", checks, state: null, keys: out.pullRequests.items.map((pr) => pr.key) });
  if (events && events.size > 0) {
    let count = 0;
    for (const n of events.values()) count += n;
    changes.push({ type: "events", count, kinds: Object.fromEntries(events) });
  }
  return changes;
}

const progressOf = ([done, countable, criteriaMet, criteriaTotal]: [number, number, number, number]): ThreadMilestoneProgress => ({
  done,
  countable,
  percent: countable > 0 ? Math.floor((done * 100) / countable) : null,
  criteriaMet,
  criteriaTotal,
});

function missingItem(
  item: { kind: ThreadItemRef["kind"]; id: string; seq: number; source: ThreadItemSource | null; readAt: string | null },
  reason: "removed" | "unlinked" | "unreadable",
  message: string,
): Described {
  const out: ThreadSnapshotItem = {
    ref: { kind: item.kind, id: item.id },
    seq: item.seq,
    source: item.source,
    group: "missing",
    missing: { reason, message },
    issue: null,
    pullRequest: null,
    needsYou: [],
    blockedBy: { count: 0, identifiers: [], items: [] },
    openQuestions: null,
    children: null,
    milestone: null,
    milestoneCriteria: null,
    pullRequests: { count: 0, items: [] },
    read: { state: item.source === null ? "unsaved" : "read", at: item.readAt },
    changes: [],
    position: null,
  };
  return { out, current: null };
}

/** A record's place in Staple's review: its gate first, else a review status, else none. */
export function reviewState(gateState: string | null, category: StatusCategory | null): ThreadReviewState | null {
  if (gateState === "pending" || gateState === "approved" || gateState === "changes_requested") return gateState;
  return category === "review" ? "in_review" : null;
}

function worstChecks(states: ReadonlyArray<CheckState | null>): CheckState | null {
  let worst: CheckState | null = null;
  for (const state of states) if (state && (worst === null || CHECK_RANK[state] > CHECK_RANK[worst])) worst = state;
  return worst;
}

function ageSeconds(fetchedAt: string | null, at: number): number | null {
  if (!fetchedAt) return null;
  const fetched = Date.parse(fetchedAt);
  return Number.isFinite(fetched) ? Math.max(0, Math.floor((at - fetched) / 1000)) : null;
}

function linkedPullRequest(pr: LinkedPullRequestFacts, at: number): ThreadPullRequest {
  return {
    resourceId: pr.id,
    key: pr.display_key,
    url: pr.url,
    title: pr.title,
    state: pr.state,
    checks: pr.checks,
    fetchedAt: pr.fetched_at,
    ageSeconds: ageSeconds(pr.fetched_at, at),
  };
}

/** The state and checks of a saved pull request read, tolerating a copy this build cannot read. */
function parseStatus(json: string | null): { state: string | null; checks: ThreadPullRequest["checks"]; headSha: string | null } {
  if (json === null) return { state: null, checks: null, headSha: null };
  const value = JSON.parse(json) as { id?: unknown; pullRequest?: { headSha?: unknown; checks?: { state?: unknown; failing?: unknown } | null } };
  const state = typeof value.id === "string" ? value.id : null;
  const raw = value.pullRequest?.checks;
  const checks =
    raw && typeof raw.state === "string" && raw.state in CHECK_RANK
      ? { state: raw.state as CheckState, failing: Array.isArray(raw.failing) ? raw.failing.filter((f): f is string => typeof f === "string").slice(0, 10) : [] }
      : null;
  return { state, checks, headSha: typeof value.pullRequest?.headSha === "string" ? value.pullRequest.headSha : null };
}

// ---------- acknowledging ----------

export type AcknowledgeOutcome = "advanced" | "unchanged" | "stale" | "not_held";

export interface AcknowledgeResult {
  ref: ThreadItemRef;
  outcome: AcknowledgeOutcome;
  readAt: string | null;
}

/**
 * Whether `token` is from an older read than `stored`: it counts from an earlier event or
 * comment, or from the same ones at an earlier time. Event seqs and comment rows only grow, so
 * this does not rest on the clock alone.
 */
function older(token: Position, stored: Position): boolean {
  return token.e < stored.e || token.c < stored.c || (token.e === stored.e && token.c === stored.c && token.t < stored.t);
}

/**
 * Record that the reader saw these items as the snapshot that issued each `position` showed
 * them. A position only moves forward: a token from an older read than the stored one (an older
 * card) is `stale` and changes nothing, and the same token again is `unchanged`. An item this
 * selection no longer holds is `not_held`. Refused before anything is recorded: a token this
 * build did not write, one issued for another item or another selection, one dated ahead of this
 * machine's clock, and one counting from events or comments the item does not have, which only a
 * made-up token could, and which would hide changes nobody saw yet.
 */
export function acknowledgeReads(
  store: WorkspaceStore,
  selections: ThreadSelections,
  key: string,
  entries: ReadonlyArray<{ ref: ThreadItemRef; position: string }>,
  now: () => string = nowIso,
): AcknowledgeResult[] {
  if (entries.length === 0) throw new StapleError("validation", "Name at least one item to mark read.");
  if (entries.length > THREAD_PAGE_MAX) throw new StapleError("validation", `At most ${THREAD_PAGE_MAX} items at a time.`);
  const limit = Date.parse(now()) + FUTURE_SKEW_MS;
  const ids = JSON.stringify(entries.filter((entry) => entry.ref.kind === "issue").map((entry) => entry.ref.id));
  const ceiling = (sql: string) => new Map((store.db.prepare(sql).all(ids) as Array<{ issue_id: string; n: number }>).map((row) => [row.issue_id, Number(row.n)]));
  const lastEvent = ceiling("SELECT issue_id, MAX(seq) AS n FROM events WHERE issue_id IN (SELECT value FROM json_each(?)) GROUP BY issue_id");
  const lastComment = ceiling("SELECT issue_id, MAX(rowid) AS n FROM comments WHERE issue_id IN (SELECT value FROM json_each(?)) GROUP BY issue_id");
  const decoded = entries.map(({ ref, position }) => {
    const token = decodePosition(position);
    if (!token) throw new StapleError("validation", "A read position is the `position` a thread snapshot returned for the item.");
    if (token.i !== refDigest(key, ref)) throw new StapleError("validation", "That read position was issued for a different item or conversation.");
    if (token.t > limit) throw new StapleError("validation", "That read position is dated in the future.");
    const events = ref.kind === "issue" ? (lastEvent.get(ref.id) ?? 0) : 0;
    const comments = ref.kind === "issue" ? (lastComment.get(ref.id) ?? 0) : 0;
    if (token.e > events || token.c > comments) throw new StapleError("validation", "That read position counts from activity the item does not have.");
    return { ref, position, token };
  });
  return tx(selections.db, () => {
    selections.require(key);
    return decoded.map(({ ref, position, token }) => {
      const held = selections.item(key, ref);
      if (!held) return { ref, outcome: "not_held" as const, readAt: null };
      if (held.readPosition === position) return { ref, outcome: "unchanged" as const, readAt: held.readAt };
      const stored = decodePosition(held.readPosition);
      if (stored && stored.i === token.i && older(token, stored)) return { ref, outcome: "stale" as const, readAt: held.readAt };
      const { item } = selections.markRead(key, ref, position);
      return { ref, outcome: "advanced" as const, readAt: item.readAt };
    });
  });
}

// ---------- text ----------

const GROUP_HEADINGS: Record<ThreadGroup, string> = {
  needs_you: "Needs you",
  blocked: "Blocked",
  changed: "Changed since the last read",
  unchanged: "No change since the last read",
  missing: "Missing",
};

const NEED_WORDS: Record<ThreadNeed, string> = { gate: "a gate decision", review: "a review", questions: "open questions" };

/** A duration as prose: `45s`, `20m`, `3h`, `2d`. */
function ago(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

const REVIEW_WORDS: Record<ThreadReviewState | "none", string> = {
  pending: "approval waiting",
  approved: "approved",
  changes_requested: "changes requested",
  in_review: "in review",
  none: "not in review",
};

function relatedWords(record: ThreadRelatedRecord): string {
  return `${record.identifier} ${record.title} (${record.status})`;
}

function pullRequestWords(pr: ThreadPullRequest): string {
  const parts = [pr.key, pr.state ?? "state unknown"];
  if (pr.checks) parts.push(`checks ${pr.checks.state}${pr.checks.failing.length > 0 ? ` (${pr.checks.failing.join(", ")})` : ""}`);
  else parts.push("checks unknown");
  parts.push(pr.ageSeconds === null ? "never read here" : `read ${ago(pr.ageSeconds)} ago`);
  parts.push("provider review unknown");
  return parts.join(", ");
}

function changeWords(change: ThreadChange): string {
  switch (change.type) {
    case "comments":
      return `${change.count} new comment${change.count === 1 ? "" : "s"}${change.latest ? ` (latest from ${change.latest.author}: "${change.latest.preview.replace(/\s+/g, " ").trim()}")` : ""}`;
    case "status":
      return `status ${change.from ?? "(a status with a long name)"} → ${change.to}`;
    case "gate":
      return `gate ${change.from ?? "none"} → ${change.to ?? "none"}`;
    case "milestone_progress": {
      const { from, to } = change;
      const parts: string[] = [];
      if (from.done !== to.done || from.countable !== to.countable) parts.push(`progress ${from.done}/${from.countable} → ${to.done}/${to.countable} done`);
      if (from.criteriaMet !== to.criteriaMet || from.criteriaTotal !== to.criteriaTotal) parts.push(`criteria ${from.criteriaMet}/${from.criteriaTotal} → ${to.criteriaMet}/${to.criteriaTotal} met`);
      return parts.join(", ");
    }
    case "pull_requests": {
      const parts = [`pull request${change.keys.length === 1 ? "" : "s"} updated${change.keys.length > 0 ? ` (${change.keys.join(", ")})` : ""}`];
      if (change.state) parts.push(`state ${change.state.from ?? "unknown"} → ${change.state.to ?? "unknown"}`);
      if (change.checks.from !== change.checks.to) parts.push(`checks ${change.checks.from ?? "unknown"} → ${change.checks.to ?? "unknown"}`);
      return parts.join(", ");
    }
    case "events":
      return `${change.count} event${change.count === 1 ? "" : "s"} (${Object.entries(change.kinds)
        .map(([kind, n]) => `${kind.replace(/_/g, " ")}${n > 1 ? ` ×${n}` : ""}`)
        .join(", ")})`;
  }
}

function itemLine(item: ThreadSnapshotItem): string[] {
  if (item.missing) {
    const name = item.ref.kind === "issue" ? `issue ${item.ref.id}` : `pull request ${item.ref.id}`;
    return [`- ${name}: ${item.missing.message}`];
  }
  const lines: string[] = [];
  if (item.issue) {
    const i = item.issue;
    const facts = [i.status];
    if (i.gate) facts.push(`gate ${i.gate.state}${i.gate.owner ? `, owner ${i.gate.owner}` : ""}${i.gate.state === "pending" && i.gate.requestedBy ? `, asked by ${i.gate.requestedBy}` : ""}`);
    if (i.holder) facts.push(`held by ${i.holder}`);
    else if (i.assignee) facts.push(`assigned to ${i.assignee}`);
    if (item.needsYou.length > 0) facts.push(`needs ${item.needsYou.map((need) => NEED_WORDS[need]).join(" and ")}`);
    if (item.blockedBy.count > 0) facts.push(`blocked by ${item.blockedBy.identifiers.join(", ")}${item.blockedBy.count > item.blockedBy.identifiers.length ? ` and ${item.blockedBy.count - item.blockedBy.identifiers.length} more` : ""}`);
    else if (i.statusCategory === "blocked" && i.unblockOwner) facts.push(`waiting on ${i.unblockOwner}`);
    if (item.milestone) {
      const m = item.milestone;
      facts.push(`${m.done}/${m.countable} done${m.criteriaTotal > 0 ? `, criteria ${m.criteriaMet}/${m.criteriaTotal} met` : ""}`);
    }
    lines.push(`- ${i.identifier} [${i.kind}] ${i.title} — ${facts.join(" · ")}`);
    if (i.ideaNumber && i.ideaNumber !== i.identifier) lines.push(`    from idea ${i.ideaNumber}`);
    if (item.openQuestions && item.openQuestions.count > 0) {
      lines.push(`    open questions (${item.openQuestions.count}): ${item.openQuestions.first.join(" | ")}`);
    }
    if (item.blockedBy.items.length > 0) lines.push(`    blockers: ${item.blockedBy.items.map(relatedWords).join("; ")}`);
    if (item.children) {
      const c = item.children;
      lines.push(`    children (${c.resolved}/${c.count} resolved): ${c.items.map(relatedWords).join("; ")}${c.count > c.items.length ? `; and ${c.count - c.items.length} more` : ""}`);
    }
    if (item.milestoneCriteria) {
      for (const c of item.milestoneCriteria) lines.push(`    criterion ${c.position} ${c.verdict}${c.why ? ` (${c.why})` : ""}: ${c.text}`);
      if (item.milestone && item.milestone.criteriaTotal > item.milestoneCriteria.length) lines.push(`    and ${item.milestone.criteriaTotal - item.milestoneCriteria.length} more criteria`);
    }
    for (const pr of item.pullRequests.items) lines.push(`    PR ${pullRequestWords(pr)}`);
    if (item.pullRequests.count > item.pullRequests.items.length) lines.push(`    and ${item.pullRequests.count - item.pullRequests.items.length} more linked pull requests`);
  } else if (item.pullRequest) {
    const pr = item.pullRequest;
    lines.push(`- PR ${pr.title ? `${pr.title} — ` : ""}${pullRequestWords(pr)}; linked to ${pr.linkedTo.join(", ")}`);
    if (pr.linked.length > 0) lines.push(`    in Staple: ${pr.linked.map((r) => `${r.identifier} ${REVIEW_WORDS[r.review ?? "none"]}`).join("; ")}`);
  }
  if (item.read.state === "baseline") lines.push("    first read: changes are counted from now");
  else if (item.read.state === "unknown") lines.push("    the last read position is not readable; marking it read starts afresh");
  if (item.changes.length > 0) lines.push(`    changed: ${item.changes.map(changeWords).join("; ")}`);
  return lines;
}

/** The snapshot as prose, for a host without views and for the model: the same facts as the structured result. */
export function threadSnapshotText(snapshot: ThreadSnapshot): string {
  const { page, counts } = snapshot;
  const lines: string[] = [];
  const range = page.shown === page.total ? `${page.total} item${page.total === 1 ? "" : "s"}` : `${page.shown} of ${page.total} items`;
  lines.push(
    [
      `In this conversation, workspace ${snapshot.workspace}, as of ${snapshot.asOf}`,
      range,
      `${counts.needs_you} need you${page.shown < page.total ? " on this page" : ""}`,
      `${counts.blocked} blocked`,
      ...(snapshot.kind === "selection" ? [`${counts.changed} changed since the last read`] : []),
      ...(counts.missing > 0 ? [`${counts.missing} missing`] : []),
    ].join(" · "),
  );
  if (snapshot.kind === "unbound") lines.push("Nothing is followed in this conversation yet.");
  else if (snapshot.kind === "list") lines.push("A one-off list: nothing is saved, so it has no read history.");
  else if (page.total === 0) lines.push("Nothing is followed here yet.");
  for (const group of THREAD_GROUPS) {
    const items = snapshot.items.filter((item) => item.group === group);
    if (items.length === 0) continue;
    // A one-off list keeps no read history, so its other items are not "unchanged since" anything.
    lines.push(`${group === "unchanged" && snapshot.kind !== "selection" ? "Other items" : GROUP_HEADINGS[group]}:`);
    for (const item of items) lines.push(...itemLine(item));
  }
  if (snapshot.unresolved.length > 0) lines.push(`Named nothing here: ${snapshot.unresolved.join(", ")}`);
  if (page.next !== null) lines.push(`More: ${page.total - page.shown} not shown; pass after: ${page.next} for the next page.`);
  const positions = snapshot.items.filter((item) => item.position !== null && snapshot.collection !== null);
  if (positions.length > 0) {
    lines.push("To mark read, pass each item's position to mark_thread_read:");
    for (const item of positions) lines.push(`  ${item.issue?.identifier ?? item.pullRequest?.key ?? item.ref.id} ${item.ref.kind}:${item.ref.id} ${item.position}`);
  }
  return lines.join("\n");
}
