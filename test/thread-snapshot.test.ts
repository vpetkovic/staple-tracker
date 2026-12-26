/**
 * What changed on a conversation's followed items since the last read
 * (`src/core/thread-snapshot.ts`, the `thread_snapshot` and `mark_thread_read` tools).
 * Real workspaces in a scratch staple home; the selections and read positions live in its hub.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ExternalItem } from "../src/core/integrations/contracts.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { acknowledgeReads, decodePosition, threadSnapshot, threadSnapshotText, type ThreadSnapshot, type ThreadSnapshotItem } from "../src/core/thread-snapshot.js";
import { ThreadSelections, threadScope, type ThreadItemRef } from "../src/core/thread-selections.js";
import { initWorkspace, resolveWorkspace } from "../src/core/workspace.js";
import { CONTRACT_AGENT, runCliAsync, startMcpClient, type McpHarness } from "./fixtures/contract-support.js";

let home: string;
let root: string;
const previousHome = process.env.STAPLE_HOME;
const opened: Array<{ close(): void }> = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "staple-thread-snap-home-"));
  root = mkdtempSync(join(tmpdir(), "staple-thread-snap-root-"));
  process.env.STAPLE_HOME = home;
});
afterEach(() => {
  for (const handle of opened.splice(0)) {
    try {
      handle.close();
    } catch {
      // closed by the test
    }
  }
  rmSync(home, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
  if (previousHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = previousHome;
});

function workspace(slug: string): WorkspaceStore {
  const dir = join(root, slug);
  mkdirSync(dir, { recursive: true });
  const { store } = initWorkspace({ dir, slug });
  opened.push({ close: () => store.db.close() });
  return store;
}

function selections(slug: string, localUser = "ada", host = "host-1"): ThreadSelections {
  const handle = ThreadSelections.openAt(home, threadScope(slug, { localUser, host }));
  opened.push(handle);
  return handle;
}

const issue = (id: string): ThreadItemRef => ({ kind: "issue", id });

/** A ticket a gate can stand on: a gate queues children, so it has one. */
function gateable(store: WorkspaceStore, title: string) {
  const parent = store.createIssue({ title });
  store.createIssue({ title: `${title} child`, parent: parent.id });
  return parent;
}

/** A clock the test moves: every snapshot and acknowledgement is dated by it. */
function clock(start = Date.parse("2026-12-16T10:00:00.000Z")) {
  let at = start;
  return {
    now: () => new Date(at).toISOString(),
    tick: (ms = 1000) => {
      at += ms;
    },
  };
}

function snap(store: WorkspaceStore, sel: ThreadSelections, key: string, now: () => string, page: { after?: number; limit?: number } = {}): ThreadSnapshot {
  return threadSnapshot(store, { kind: "selection", selections: sel, key, bound: false }, { ...page, now });
}

const itemOf = (snapshot: ThreadSnapshot, id: string): ThreadSnapshotItem => {
  const found = snapshot.items.find((item) => item.ref.id === id);
  if (!found) throw new Error(`no item ${id}`);
  return found;
};
const changeTypes = (item: ThreadSnapshotItem) => item.changes.map((change) => change.type);
const ack = (store: WorkspaceStore, sel: ThreadSelections, key: string, items: ThreadSnapshotItem[], now?: () => string) =>
  acknowledgeReads(store, sel, key, items.map((item) => ({ ref: item.ref, position: item.position! })), now);

function pr(id: number, state: string, checks: { state: "passing" | "failing" | "pending"; failing?: string[] } | null, fetchedAt: string, headSha = "abc1234"): ExternalItem {
  return {
    ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: String(id), kind: "pull_request" },
    key: `team/repo#${id}`,
    url: `https://github.com/team/repo/pull/${id}`,
    title: `PR ${id}`,
    body: null,
    status: { id: state, name: state },
    fetchedAt,
    pullRequest: { headBranch: `feature/${id}`, headSha, checks: checks ? { state: checks.state, failing: checks.failing ?? [], completedAt: null } : null },
  };
}

/** Everything a snapshot or an acknowledgement must never touch in the workspace. */
function workspaceFacts(store: WorkspaceStore): unknown {
  const all = (sql: string) => store.db.prepare(sql).all();
  return {
    issues: all("SELECT id, status, gate_state, updated_at FROM issues ORDER BY id"),
    events: all("SELECT COUNT(*) AS n, MAX(seq) AS last FROM events"),
    outbox: all("SELECT COUNT(*) AS n FROM sync_outbox"),
    comments: all("SELECT COUNT(*) AS n FROM comments"),
  };
}

describe("the first read", () => {
  it("records a baseline and reports no change, and the next read compares with it", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = store.createIssue({ title: "Alpha" });
    store.addComment(a.identifier, "an early comment", "ada");
    const { key } = sel.create([issue(a.id)]);
    const t = clock();

    const first = snap(store, sel, key, t.now);
    expect(itemOf(first, a.id)).toMatchObject({ read: { state: "baseline" }, changes: [], group: "unchanged" });
    const stored = sel.item(key, issue(a.id))!;
    expect(stored.readPosition).toBe(itemOf(first, a.id).position);

    t.tick();
    const second = snap(store, sel, key, t.now);
    expect(itemOf(second, a.id)).toMatchObject({ read: { state: "read" }, changes: [], group: "unchanged" });
    // A read never moves a recorded position.
    expect(sel.item(key, issue(a.id))!.readPosition).toBe(stored.readPosition);
  });
});

describe("later reads", () => {
  it("report new comments, status, gate and events on a followed ticket, and a refresh does not clear them", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = gateable(store, "Alpha");
    const { key } = sel.create([issue(a.id)]);
    const t = clock();
    snap(store, sel, key, t.now);

    store.addComment(a.identifier, "first late thought", "ada");
    store.addComment(a.identifier, "second thought", "bo");
    store.updateIssue(a.identifier, { status: "todo" }, "agent-a");
    store.gateIssue(a.identifier, { owner: "VP" }, "agent-a");
    t.tick();
    const later = snap(store, sel, key, t.now);
    const item = itemOf(later, a.id);
    expect(item.group).toBe("needs_you");
    expect(item.needsYou).toEqual(["gate"]);
    expect(item.changes).toEqual(
      expect.arrayContaining([
        { type: "comments", count: 2, latest: expect.objectContaining({ author: "bo", preview: "second thought" }) },
        { type: "gate", from: null, to: "pending" },
        expect.objectContaining({ type: "events" }),
      ]),
    );
    // The gate parks the ticket, so its status moved too.
    expect(changeTypes(item)).toContain("status");
    const events = item.changes.find((c) => c.type === "events") as { kinds: Record<string, number> };
    expect(events.kinds).not.toHaveProperty("comment_added");

    t.tick();
    const refreshed = snap(store, sel, key, t.now);
    expect(changeTypes(itemOf(refreshed, a.id))).toEqual(changeTypes(item));
  });

  it("counts a comment synced in late, dated before the last read, as new", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = store.createIssue({ title: "Alpha" });
    const { key } = sel.create([issue(a.id)]);
    const t = clock();
    snap(store, sel, key, t.now);
    // What applying another device's comment does (cloud/apply.ts): a new row, dated at its origin,
    // which is before this reader's baseline; no local event is written for it.
    const eventsBefore = store.db.prepare("SELECT COUNT(*) AS n FROM events").get();
    store.db
      .prepare("INSERT INTO comments (id, issue_id, author, author_type, body, created_at) VALUES (?, ?, ?, 'agent', ?, ?)")
      .run("late-comment", a.id, "far-device", "written offline yesterday", "2026-12-15T08:00:00.000Z");
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM events").get()).toEqual(eventsBefore);

    t.tick();
    const item = itemOf(snap(store, sel, key, t.now), a.id);
    expect(item.changes).toEqual([{ type: "comments", count: 1, latest: { author: "far-device", preview: "written offline yesterday", at: "2026-12-15T08:00:00.000Z" } }]);
    expect(item.group).toBe("changed");
  });

  it("leaves out a new comment that was retracted, and its words with it", () => {
    const store = workspace("app");
    store.setSetting("labs.retraction", true, "ada", { via: "test" });
    const sel = selections("app");
    const a = store.createIssue({ title: "Alpha" });
    const { key } = sel.create([issue(a.id)]);
    const t = clock();
    snap(store, sel, key, t.now);
    store.addComment(a.identifier, "a right note", "bo");
    const wrong = store.addComment(a.identifier, "a mistaken note", "bo");
    store.retractComment(wrong.id, { reason: "mistaken", person: { via: "test" } }, "ada");
    t.tick();
    const later = snap(store, sel, key, t.now);
    expect(itemOf(later, a.id).changes).toContainEqual({ type: "comments", count: 1, latest: expect.objectContaining({ preview: "a right note" }) });
    expect(JSON.stringify(later)).not.toContain("a mistaken note");
  });

  it("counts a new comment written under the row number of a removed one", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = store.createIssue({ title: "Alpha" });
    store.addComment(a.identifier, "will be removed", "ada");
    const { key } = sel.create([issue(a.id)]);
    const t = clock();
    snap(store, sel, key, t.now);
    // A restore removes comments outright (cloud/rewind.ts); SQLite then hands the top row number out again.
    const removed = store.db.prepare("SELECT rowid AS r FROM comments WHERE issue_id = ?").get(a.id) as { r: number };
    store.db.prepare("DELETE FROM comments WHERE issue_id = ?").run(a.id);
    store.addComment(a.identifier, "written after the restore", "bo");
    expect((store.db.prepare("SELECT rowid AS r FROM comments WHERE issue_id = ?").get(a.id) as { r: number }).r).toBe(removed.r);
    t.tick();
    expect(itemOf(snap(store, sel, key, t.now), a.id).changes).toEqual([
      { type: "comments", count: 1, latest: expect.objectContaining({ preview: "written after the restore" }) },
    ]);
  });

  it("fits the longest status and a long non-ASCII provider state into a position, and still tells their change", () => {
    const store = workspace("app");
    const sel = selections("app");
    const status = "awaiting_final_quality_assurance";
    store.addStatus({ id: status, label: "Long review", category: "review" }, null);
    const a = store.createIssue({ title: "Alpha" });
    const links = store.externalLinks();
    links.link(a.id, pr(5, "検証中・".repeat(60), { state: "pending" }, "2026-12-16T09:00:00.000Z"), "ada");
    const resource = (store.db.prepare("SELECT id FROM external_resources").get() as { id: string }).id;
    const { key } = sel.create([issue(a.id), { kind: "pull_request", id: resource }]);
    const t = clock();
    const first = snap(store, sel, key, t.now);
    for (const item of first.items) {
      expect(item.position!.length).toBeLessThanOrEqual(256);
      expect(item.read.state).toBe("baseline");
    }
    store.updateIssue(a.identifier, { status }, "agent-a");
    links.remember(pr(5, "マージ済み・".repeat(60), { state: "passing" }, "2026-12-16T09:30:00.000Z"));
    t.tick();
    const later = snap(store, sel, key, t.now);
    expect(itemOf(later, a.id).changes).toEqual(expect.arrayContaining([{ type: "status", from: "backlog", to: status }]));
    expect(itemOf(later, resource).changes).toEqual([
      { type: "pull_requests", checks: { from: "pending", to: "passing" }, state: { from: null, to: "マージ済み・".repeat(60) }, keys: ["team/repo#5"] },
    ]);
    for (const item of later.items) expect(item.position!.length).toBeLessThanOrEqual(256);
    expect(ack(store, sel, key, later.items, t.now).map((r) => r.outcome)).toEqual(["advanced", "advanced"]);
  });

  it("reports a gate decision", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = gateable(store, "Alpha");
    store.gateIssue(a.identifier, { owner: "VP" }, "agent-a");
    const { key } = sel.create([issue(a.id)]);
    const t = clock();
    expect(itemOf(snap(store, sel, key, t.now), a.id).group).toBe("needs_you");
    store.approveGate(a.identifier, { comment: "ship it" }, "VP");
    t.tick();
    const item = itemOf(snap(store, sel, key, t.now), a.id);
    expect(item.changes).toEqual(expect.arrayContaining([{ type: "gate", from: "pending", to: "approved" }]));
    expect(item.needsYou).toEqual([]);
  });

  it("reports a milestone's progress and its criteria", () => {
    const store = workspace("app");
    const sel = selections("app");
    const created = store.milestones().create({ title: "October", acceptanceCriteria: ["Docs written"] }, "vp");
    if (created.preview) throw new Error("unreachable");
    const m = created.milestone;
    const one = store.createIssue({ title: "One" });
    const two = store.createIssue({ title: "Two" });
    store.milestones().addMember(m.identifier, one.identifier, {}, "vp");
    store.milestones().addMember(m.identifier, two.identifier, {}, "vp");
    const { key } = sel.create([issue(m.id)]);
    const t = clock();
    const first = itemOf(snap(store, sel, key, t.now), m.id);
    expect(first.milestone).toEqual({ done: 0, countable: 2, percent: 0, criteriaMet: 0, criteriaTotal: 1 });

    store.updateIssue(one.identifier, { status: "done" }, "agent-a");
    store.milestones().markCriterion(m.identifier, 1, { verdict: "met", evidence: [one.identifier] }, "vp");
    t.tick();
    const item = itemOf(snap(store, sel, key, t.now), m.id);
    expect(item.changes).toEqual(
      expect.arrayContaining([
        {
          type: "milestone_progress",
          from: { done: 0, countable: 2, percent: 0, criteriaMet: 0, criteriaTotal: 1 },
          to: { done: 1, countable: 2, percent: 50, criteriaMet: 1, criteriaTotal: 1 },
        },
      ]),
    );
  });

  it("reports updated checks on a ticket's linked pull request and on a followed one, from the cached copy with its age", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = store.createIssue({ title: "Alpha" });
    const links = store.externalLinks();
    links.link(a.id, pr(7, "open", { state: "pending" }, "2026-12-16T09:00:00.000Z"), "ada");
    const resourceId = store.db.prepare("SELECT id FROM external_resources").get() as { id: string };
    const { key } = sel.create([issue(a.id), { kind: "pull_request", id: resourceId.id }]);
    const t = clock();
    const first = snap(store, sel, key, t.now);
    expect(itemOf(first, a.id).pullRequests.items).toEqual([
      expect.objectContaining({ key: "team/repo#7", state: "open", checks: { state: "pending", failing: [] }, ageSeconds: 3600 }),
    ]);
    expect(itemOf(first, resourceId.id).pullRequest).toMatchObject({ key: "team/repo#7", linkedTo: [a.identifier], ageSeconds: 3600 });

    links.remember(pr(7, "merged", { state: "failing", failing: ["unit"] }, "2026-12-16T09:59:00.000Z", "def5678"));
    t.tick();
    const later = snap(store, sel, key, t.now);
    expect(itemOf(later, a.id).changes).toEqual(
      expect.arrayContaining([{ type: "pull_requests", checks: { from: "pending", to: "failing" }, state: null, keys: ["team/repo#7"] }]),
    );
    expect(itemOf(later, resourceId.id).changes).toEqual([
      { type: "pull_requests", checks: { from: "pending", to: "failing" }, state: { from: "open", to: "merged" }, keys: ["team/repo#7"] },
    ]);
    expect(itemOf(later, resourceId.id).pullRequest!.ageSeconds).toBe(61);
    expect(threadSnapshotText(later)).toContain("team/repo#7, merged, checks failing (unit), read 1m ago");
  });
});

describe("an idea", () => {
  it("needs the person while it has open questions, and an answered one is a change", () => {
    const store = workspace("app");
    const sel = selections("app");
    const idea = store.plan().capture({ title: "Gift wrap" }, "agent");
    store.plan().addQuestion(idea.id, "Which carriers?", "agent");
    store.plan().addQuestion(idea.id, "Paper or reusable?", "agent");
    const { key } = sel.create([issue(idea.id)]);
    const t = clock();
    const first = itemOf(snap(store, sel, key, t.now), idea.id);
    expect(first).toMatchObject({ group: "needs_you", needsYou: ["questions"], openQuestions: { count: 2, first: ["Which carriers?", "Paper or reusable?"] } });
    store.plan().resolveQuestion(idea.id, 1, "vp");
    store.plan().resolveQuestion(idea.id, 2, "vp");
    t.tick();
    const later = itemOf(snap(store, sel, key, t.now), idea.id);
    expect(later).toMatchObject({ group: "changed", needsYou: [], openQuestions: { count: 0, first: [] } });
    expect(changeTypes(later)).toContain("events");
  });
});

describe("related records", () => {
  it("names an epic's children (counted over all, the first few listed) and a ticket's blockers, so a card can open them", () => {
    const store = workspace("app");
    const sel = selections("app");
    const epic = store.createIssue({ title: "Offline mode", kind: "epic" });
    const kids = Array.from({ length: 10 }, (_, n) => store.createIssue({ title: `Step ${n + 1}`, parent: epic.id, status: "todo" }));
    store.updateIssue(kids[0]!.identifier, { status: "done" }, "agent");
    store.updateIssue(kids[1]!.identifier, { status: "cancelled" }, "agent");
    const blocker = store.createIssue({ title: "Storage quota API", status: "todo" });
    const settled = store.createIssue({ title: "Old quota API", status: "todo" });
    const blocked = store.createIssue({ title: "Queue uploads", status: "todo", blockedBy: [blocker.identifier, settled.identifier] });
    store.updateIssue(settled.identifier, { status: "done" }, "agent");
    const plain = store.createIssue({ title: "Plain" });
    const { key } = sel.create([issue(epic.id), issue(blocked.id), issue(plain.id)]);
    const t = clock();
    const snapshot = snap(store, sel, key, t.now);
    const e = itemOf(snapshot, epic.id);
    expect(e.children).toMatchObject({ count: 10, resolved: 2 });
    expect(e.children!.items).toHaveLength(8);
    expect(e.children!.items[0]).toEqual({ id: kids[0]!.id, identifier: kids[0]!.identifier, ideaNumber: null, title: "Step 1", kind: "task", status: "done", statusCategory: "done" });
    const b = itemOf(snapshot, blocked.id);
    // Only what still holds it back: the resolved blocker is gone from both.
    expect(b.blockedBy).toEqual({
      count: 1,
      identifiers: [blocker.identifier],
      items: [{ id: blocker.id, identifier: blocker.identifier, ideaNumber: null, title: "Storage quota API", kind: "task", status: "todo", statusCategory: "ready" }],
    });
    expect(itemOf(snapshot, plain.id).children).toBeNull();
    const text = threadSnapshotText(snapshot);
    expect(text).toContain(`children (2/10 resolved): ${kids[0]!.identifier} Step 1 (done)`);
    expect(text).toContain("; and 2 more");
    expect(text).toContain(`blockers: ${blocker.identifier} Storage quota API (todo)`);
  });

  it("lists a milestone's criteria with their verdicts and why one is not known", () => {
    const store = workspace("app");
    const sel = selections("app");
    const created = store.milestones().create({ title: "October", acceptanceCriteria: ["Docs written", "Burst test passes"] }, "vp");
    if (created.preview) throw new Error("unreachable");
    const m = created.milestone;
    const one = store.createIssue({ title: "One" });
    store.milestones().addMember(m.identifier, one.identifier, {}, "vp");
    store.updateIssue(one.identifier, { status: "done" }, "agent");
    store.milestones().markCriterion(m.identifier, 1, { verdict: "met", evidence: [one.identifier] }, "vp");
    const { key } = sel.create([issue(m.id)]);
    const snapshot = snap(store, sel, key, clock().now);
    expect(itemOf(snapshot, m.id).milestoneCriteria).toEqual([
      { position: 1, text: "Docs written", verdict: "met", why: null },
      { position: 2, text: "Burst test passes", verdict: "unknown", why: "not marked yet" },
    ]);
    expect(threadSnapshotText(snapshot)).toContain("criterion 2 unknown (not marked yet): Burst test passes");
  });

  it("gives a followed pull request its records' review state in Staple, and labels what the saved copy lacks unknown", () => {
    const store = workspace("app");
    const sel = selections("app");
    const reviewed = gateable(store, "Retry uploads");
    store.gateIssue(reviewed.identifier, { owner: "mira" }, "claude");
    const links = store.externalLinks();
    links.link(reviewed.id, pr(9, "open", null, "2026-12-16T09:00:00.000Z"), "ada");
    const other = store.createIssue({ title: "Docs", status: "in_review" });
    links.link(other.id, pr(9, "open", null, "2026-12-16T09:00:00.000Z"), "ada");
    const resourceId = (store.db.prepare("SELECT id FROM external_resources").get() as { id: string }).id;
    const { key } = sel.create([{ kind: "pull_request", id: resourceId }, issue(reviewed.id)]);
    const snapshot = snap(store, sel, key, clock().now);
    const followed = itemOf(snapshot, resourceId).pullRequest!;
    expect(followed.linked.map((record) => [record.identifier, record.review])).toEqual([
      [reviewed.identifier, "pending"],
      [other.identifier, "in_review"],
    ]);
    expect(followed.checks).toBeNull();
    const text = threadSnapshotText(snapshot);
    expect(text).toContain("team/repo#9, open, checks unknown, read 1h ago, provider review unknown");
    expect(text).toContain(`in Staple: ${reviewed.identifier} approval waiting; ${other.identifier} in review`);
  });

  it("has no open questions once they are retracted, whatever text the retraction carries", () => {
    const store = workspace("app");
    store.setSetting("labs.retraction", true, "vp", { via: "settings" });
    const sel = selections("app");
    const idea = store.plan().capture({ title: "Gift wrap" }, "agent");
    store.plan().addQuestion(idea.id, "Which carriers?", "agent");
    const { key } = sel.create([issue(idea.id)]);
    const t = clock();
    expect(itemOf(snap(store, sel, key, t.now), idea.id).openQuestions).toMatchObject({ count: 1 });
    const { body } = store.getDocument(idea.id, "questions");
    store.retractDocument(idea.id, "questions", { reason: "wrong idea", person: { via: "test" } }, "vp");
    store.db.prepare("UPDATE document_revisions SET body = ? WHERE retracted = 1").run(body);
    const later = itemOf(snap(store, sel, key, t.now), idea.id);
    expect(later.openQuestions).toMatchObject({ count: 0 });
    expect(later.needsYou).toEqual([]);
  });

  it("a dropped idea's open questions need nobody", () => {
    const store = workspace("app");
    const sel = selections("app");
    const idea = store.plan().capture({ title: "Gift wrap" }, "agent");
    store.plan().addQuestion(idea.id, "Which carriers?", "agent");
    store.plan().update(idea.id, { maturity: "dropped" }, "vp", { person: { via: "plan_view" } });
    const { key } = sel.create([issue(idea.id)]);
    const item = itemOf(snap(store, sel, key, clock().now), idea.id);
    expect(item).toMatchObject({ needsYou: [], openQuestions: { count: 1 } });
  });

  it("names an idea's number, and an epic promoted from it keeps it", () => {
    const store = workspace("app");
    const sel = selections("app");
    const idea = store.plan().capture({ title: "Gift wrap" }, "agent");
    const { key } = sel.create([issue(idea.id)]);
    const item = itemOf(snap(store, sel, key, clock().now), idea.id);
    expect(item.issue).toMatchObject({ kind: "idea", identifier: idea.number, ideaNumber: idea.number });
  });
});

describe("acknowledging", () => {
  it("clears exactly what the reader was shown; a change after that card stays", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = store.createIssue({ title: "Alpha" });
    const { key } = sel.create([issue(a.id)]);
    const t = clock();
    snap(store, sel, key, t.now);
    store.addComment(a.identifier, "seen on the card", "ada");
    t.tick();
    const card = snap(store, sel, key, t.now);
    // Something lands after the card was drawn, before the person marks it read.
    store.addComment(a.identifier, "arrived after the card", "bo");
    t.tick();
    expect(ack(store, sel, key, [itemOf(card, a.id)], t.now).map((r) => r.outcome)).toEqual(["advanced"]);
    t.tick();
    const after = itemOf(snap(store, sel, key, t.now), a.id);
    expect(after.changes).toEqual([{ type: "comments", count: 1, latest: expect.objectContaining({ preview: "arrived after the card" }) }]);
  });

  it("refuses an older card's position as stale, so it cannot erase a newer read's changes", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = store.createIssue({ title: "Alpha" });
    const { key } = sel.create([issue(a.id)]);
    const t = clock();
    snap(store, sel, key, t.now);
    store.addComment(a.identifier, "one", "ada");
    t.tick();
    const older = snap(store, sel, key, t.now);
    store.addComment(a.identifier, "two", "ada");
    t.tick();
    const newer = snap(store, sel, key, t.now);
    t.tick();
    expect(ack(store, sel, key, [itemOf(newer, a.id)], t.now)[0]!.outcome).toBe("advanced");
    const recorded = sel.item(key, issue(a.id))!.readPosition;
    expect(ack(store, sel, key, [itemOf(older, a.id)], t.now)[0]!.outcome).toBe("stale");
    expect(sel.item(key, issue(a.id))!.readPosition).toBe(recorded);
    // The same card twice changes nothing more.
    expect(ack(store, sel, key, [itemOf(newer, a.id)], t.now)[0]!.outcome).toBe("unchanged");
  });

  it("an older card acknowledged first still leaves the newer changes unseen", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = gateable(store, "Alpha");
    const { key } = sel.create([issue(a.id)]);
    const t = clock();
    snap(store, sel, key, t.now);
    store.addComment(a.identifier, "one", "ada");
    t.tick();
    const older = snap(store, sel, key, t.now);
    store.gateIssue(a.identifier, { owner: "VP" }, "agent-a");
    t.tick();
    snap(store, sel, key, t.now);
    expect(ack(store, sel, key, [itemOf(older, a.id)], t.now)[0]!.outcome).toBe("advanced");
    t.tick();
    const item = itemOf(snap(store, sel, key, t.now), a.id);
    expect(changeTypes(item)).toEqual(expect.arrayContaining(["gate", "status", "events"]));
    expect(changeTypes(item)).not.toContain("comments");
  });

  it("refuses a position from another item, a forged one and one dated in the future, recording nothing", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = store.createIssue({ title: "Alpha" });
    const b = store.createIssue({ title: "Beta" });
    const { key } = sel.create([issue(a.id), issue(b.id)]);
    const t = clock();
    const card = snap(store, sel, key, t.now);
    const before = [sel.item(key, issue(a.id)), sel.item(key, issue(b.id))];
    const ofB = itemOf(card, b.id).position!;
    expect(() => acknowledgeReads(store, sel, key, [{ ref: issue(a.id), position: ofB }], t.now)).toThrow(/different item/);
    expect(() => acknowledgeReads(store, sel, key, [{ ref: issue(a.id), position: "anything" }], t.now)).toThrow(/position/);
    const future = itemOf(card, a.id).position!.replace(/\|t=\d+/, `|t=${Date.parse(t.now()) + 3_600_000}`);
    expect(() => acknowledgeReads(store, sel, key, [{ ref: issue(a.id), position: future }], t.now)).toThrow(/future/);
    // A bad entry refuses the whole call: the good one beside it is not recorded either.
    expect(() =>
      acknowledgeReads(store, sel, key, [{ ref: issue(b.id), position: ofB }, { ref: issue(a.id), position: "x" }], t.now),
    ).toThrow();
    expect([sel.item(key, issue(a.id)), sel.item(key, issue(b.id))]).toEqual(before);
  });

  it("refuses a made-up position that counts from activity the item does not have, so it cannot hide changes to come", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = store.createIssue({ title: "Alpha" });
    const { key } = sel.create([issue(a.id)]);
    const t = clock();
    const real = itemOf(snap(store, sel, key, t.now), a.id).position!;
    const before = sel.item(key, issue(a.id));
    for (const forged of [real.replace(/\|e=\d+/, "|e=9999999999"), real.replace(/\|c=\d+/, "|c=9999999999")]) {
      expect(() => acknowledgeReads(store, sel, key, [{ ref: issue(a.id), position: forged }], t.now)).toThrow(/activity the item does not have/);
    }
    expect(sel.item(key, issue(a.id))).toEqual(before);
    store.addComment(a.identifier, "still news", "ada");
    t.tick();
    expect(changeTypes(itemOf(snap(store, sel, key, t.now), a.id))).toContain("comments");
  });

  it("refuses a position shown in another conversation", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = store.createIssue({ title: "Alpha" });
    const one = sel.create([issue(a.id)]).key;
    const two = sel.create([issue(a.id)]).key;
    const t = clock();
    snap(store, sel, two, t.now);
    store.addComment(a.identifier, "not yet seen in two", "ada");
    t.tick();
    const shownInOne = itemOf(snap(store, sel, one, t.now), a.id).position!;
    expect(() => acknowledgeReads(store, sel, two, [{ ref: issue(a.id), position: shownInOne }], t.now)).toThrow(/different item or conversation/);
    t.tick();
    expect(changeTypes(itemOf(snap(store, sel, two, t.now), a.id))).toEqual(["comments"]);
  });

  it("judges an older card by its activity, not the clock alone", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = store.createIssue({ title: "Alpha" });
    const { key } = sel.create([issue(a.id)]);
    const t = clock();
    snap(store, sel, key, t.now);
    const earlier = itemOf(snap(store, sel, key, t.now), a.id);
    store.addComment(a.identifier, "later", "ada");
    // The clock steps back between the two cards: the newer one is still newer by its comment.
    t.tick(-60_000);
    const newer = itemOf(snap(store, sel, key, t.now), a.id);
    t.tick(120_000);
    expect(ack(store, sel, key, [newer], t.now)[0]!.outcome).toBe("advanced");
    expect(ack(store, sel, key, [earlier], t.now)[0]!.outcome).toBe("stale");
  });

  it("answers not_held for an item the selection no longer holds", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = store.createIssue({ title: "Alpha" });
    const { key } = sel.create([issue(a.id)]);
    const t = clock();
    const card = snap(store, sel, key, t.now);
    sel.remove(key, issue(a.id));
    expect(ack(store, sel, key, [itemOf(card, a.id)], t.now)[0]!.outcome).toBe("not_held");
  });
});

describe("a failed refresh", () => {
  it("leaves every read position as it was", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = store.createIssue({ title: "Alpha" });
    const { key } = sel.create([issue(a.id)]);
    const t = clock();
    snap(store, sel, key, t.now);
    store.addComment(a.identifier, "unseen", "ada");
    const recorded = sel.item(key, issue(a.id));
    expect(() => snap(store, sel, key, t.now, { after: -1 })).toThrow(/continuation/);
    const broken = { ...store, readScope: () => { throw new Error("disk went away"); } } as unknown as WorkspaceStore;
    expect(() => threadSnapshot(broken, { kind: "selection", selections: sel, key, bound: false }, { now: t.now })).toThrow(/disk went away/);
    expect(sel.item(key, issue(a.id))).toEqual(recorded);
    t.tick();
    expect(changeTypes(itemOf(snap(store, sel, key, t.now), a.id))).toContain("comments");
  });
});

describe("missing and unreadable items", () => {
  it("report in their place, last, and the rest of the list reads as usual", () => {
    const store = workspace("app");
    const sel = selections("app");
    const gone = store.createIssue({ title: "Gone" });
    const kept = store.createIssue({ title: "Kept" });
    const other = store.createIssue({ title: "Other" });
    const links = store.externalLinks();
    links.link(other.id, pr(8, "open", null, "2026-12-16T09:00:00.000Z"), "ada");
    links.link(other.id, pr(9, "open", null, "2026-12-16T09:00:00.000Z"), "ada");
    const [unlinked, corrupt] = (store.db.prepare("SELECT id FROM external_resources ORDER BY display_key").all() as Array<{ id: string }>).map((r) => r.id) as [string, string];
    const created = store.milestones().create({ title: "Broken" }, "vp");
    if (created.preview) throw new Error("unreachable");
    const broken = created.milestone;
    const { key } = sel.create([issue(gone.id), { kind: "pull_request", id: unlinked! }, { kind: "pull_request", id: corrupt! }, issue(kept.id), issue("no-such-issue"), issue(broken.id)]);
    // A restore removed one issue; one pull request was unlinked; one saved copy is not readable.
    store.db.prepare("DELETE FROM issues WHERE id = ?").run(gone.id);
    store.db.prepare("DELETE FROM external_links WHERE resource_id = ?").run(unlinked);
    store.db.prepare("UPDATE external_resources SET status_json = '{not json' WHERE id = ?").run(corrupt);
    store.db.prepare("UPDATE external_private_cache SET status_json = '{not json' WHERE resource_id = ?").run(corrupt);
    // The same unreadable copy linked to a kept ticket reads as unknown there; the ticket still reads.
    store.db
      .prepare("INSERT INTO external_links (id, issue_id, resource_id, created_by, created_at, updated_at) VALUES ('l-kept', ?, ?, 'ada', '2026-12-16T09:00:00.000Z', '2026-12-16T09:00:00.000Z')")
      .run(kept.id, corrupt);
    // One item's facts fail to read: that item reports it, the page does not fail.
    const milestones = store.milestones();
    const leafProgress = milestones.leafProgress.bind(milestones);
    milestones.leafProgress = (id: string) => {
      if (id === broken.id) throw new Error("tree unreadable");
      return leafProgress(id);
    };
    const t = clock();
    const snapshot = snap(store, sel, key, t.now);
    expect(snapshot.items.map((item) => [item.ref.id, item.group, item.missing?.reason ?? null])).toEqual([
      [corrupt, "unchanged", null],
      [kept.id, "unchanged", null],
      [gone.id, "missing", "removed"],
      [unlinked, "missing", "unlinked"],
      ["no-such-issue", "missing", "removed"],
      [broken.id, "missing", "unreadable"],
    ]);
    expect(itemOf(snapshot, corrupt).pullRequest).toMatchObject({ key: "team/repo#9", state: null, checks: null });
    expect(itemOf(snapshot, broken.id).missing!.message).toContain("tree unreadable");
    expect(snapshot.counts).toMatchObject({ missing: 4, unchanged: 2 });
    expect(itemOf(snapshot, gone.id).position).toBeNull();
    expect(itemOf(snapshot, kept.id).pullRequests.items).toEqual([expect.objectContaining({ key: "team/repo#9", state: null, checks: null })]);
    expect(threadSnapshotText(snapshot)).toContain("Missing:");
  });
});

describe("paging", () => {
  it("returns a bounded page with the total and a continuation, groups ordered within it", () => {
    const store = workspace("app");
    const sel = selections("app");
    const made = ["A", "B", "C", "D", "E"].map((title) => (title === "B" ? gateable(store, title) : store.createIssue({ title })));
    store.gateIssue(made[1]!.identifier, { owner: "VP" }, "agent-a");
    const { key } = sel.create(made.map((i) => issue(i.id)));
    const t = clock();
    const first = snap(store, sel, key, t.now, { limit: 3 });
    expect(first.page).toEqual({ total: 5, shown: 3, next: 3 });
    expect(first.items.map((item) => item.issue!.title)).toEqual(["B", "A", "C"]);
    const second = snap(store, sel, key, t.now, { after: first.page.next!, limit: 3 });
    expect(second.page).toEqual({ total: 5, shown: 2, next: null });
    expect(second.items.map((item) => item.issue!.title)).toEqual(["D", "E"]);
    expect(threadSnapshotText(first)).toContain("pass after: 3");
  });
});

describe("a one-off list", () => {
  it("keeps no history and writes nothing on this machine", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = store.createIssue({ title: "Alpha" });
    const t = clock();
    const hubBefore = sel.db.prepare("SELECT (SELECT COUNT(*) FROM thread_collections) AS c, (SELECT COUNT(*) FROM thread_items) AS i").get();
    const snapshot = threadSnapshot(store, { kind: "list", items: [issue(a.id)], unresolved: ["APP-99"] }, { now: t.now });
    expect(snapshot).toMatchObject({ kind: "list", collection: null, unresolved: ["APP-99"] });
    expect(itemOf(snapshot, a.id)).toMatchObject({ read: { state: "unsaved" }, changes: [] });
    expect(sel.db.prepare("SELECT (SELECT COUNT(*) FROM thread_collections) AS c, (SELECT COUNT(*) FROM thread_items) AS i").get()).toEqual(hubBefore);
    expect(threadSnapshotText(snapshot)).toContain("one-off list");
  });
});

describe("the workspace", () => {
  it("is untouched by snapshots and acknowledgements", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = gateable(store, "Alpha");
    store.gateIssue(a.identifier, { owner: "VP" }, "agent-a");
    const { key } = sel.create([issue(a.id)]);
    const before = workspaceFacts(store);
    const t = clock();
    snap(store, sel, key, t.now);
    t.tick();
    ack(store, sel, key, snap(store, sel, key, t.now).items, t.now);
    expect(workspaceFacts(store)).toEqual(before);
  });
});

describe("the text", () => {
  it("carries the same facts as the structured snapshot", () => {
    const store = workspace("app");
    const sel = selections("app");
    const a = gateable(store, "Alpha");
    const blocker = store.createIssue({ title: "Blocker" });
    const b = store.createIssue({ title: "Beta" });
    store.setBlockedBy(b.identifier, [blocker.identifier], "agent-a");
    const { key } = sel.create([issue(a.id), issue(b.id)]);
    const t = clock();
    snap(store, sel, key, t.now);
    store.gateIssue(a.identifier, { owner: "VP" }, "agent-a");
    t.tick();
    const snapshot = snap(store, sel, key, t.now);
    const text = threadSnapshotText(snapshot);
    expect(text).toContain(`as of ${snapshot.asOf}`);
    expect(text).toContain("1 need you · 1 blocked · 1 changed since the last read");
    expect(text).toMatch(new RegExp(`Needs you:\\n- ${a.identifier} \\[task\\] Alpha — .*gate pending, owner VP.*needs a gate decision`));
    expect(text).toContain(`blocked by ${blocker.identifier}`);
    expect(text).toContain("gate none → pending");
    expect(text).toContain(itemOf(snapshot, a.id).position!);
    expect(decodePosition(itemOf(snapshot, a.id).position!)).not.toBeNull();
  });
});

describe("the MCP tools", () => {
  let mcpHome: string;
  let cwd: string;
  let mcp: McpHarness;
  const refs = { a: "", aId: "" };

  beforeAll(async () => {
    mcpHome = mkdtempSync(join(tmpdir(), "staple-thread-snap-mcp-"));
    cwd = mkdtempSync(join(tmpdir(), "staple-thread-snap-cwd-"));
    process.env.NODE_NO_WARNINGS = "1";
    expect((await runCliAsync(["init", "--global", "app"], { STAPLE_HOME: mcpHome })).status).toBe(0);
    expect((await runCliAsync(["init", "--global", "other"], { STAPLE_HOME: mcpHome })).status).toBe(0);
    mcp = await startMcpClient({ home: mcpHome, cwd, agent: CONTRACT_AGENT, env: { STAPLE_HOST_ID: "host-test" } });
  }, 60_000);
  afterAll(async () => {
    await mcp?.close();
    rmSync(mcpHome, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  });

  let seeded = 0;
  function seed(): { key: string; otherKey: string } {
    process.env.STAPLE_HOME = mcpHome;
    process.env.STAPLE_HOST_ID = "host-test";
    try {
      const { store } = resolveWorkspace({ ws: "app" });
      const a = store.createIssue({ title: `Alpha ${(seeded += 1)}` });
      Object.assign(refs, { a: a.identifier, aId: a.id });
      store.db.close();
      const sel = ThreadSelections.openAt(mcpHome, threadScope("app"));
      const other = ThreadSelections.openAt(mcpHome, threadScope("other"));
      try {
        return { key: sel.create([issue(a.id)]).key, otherKey: other.create([]).key };
      } finally {
        sel.close();
        other.close();
      }
    } finally {
      delete process.env.STAPLE_HOST_ID;
    }
  }

  it("reads a selection, records its baseline, reports a change, and marks it read", async () => {
    const { key, otherKey } = seed();
    const first = await mcp.call("thread_snapshot", { thread: { collection: key }, ws: "app" });
    expect(first.isError).toBeFalsy();
    const snapshot = (first.structuredContent as { snapshot: ThreadSnapshot }).snapshot;
    expect(snapshot.items[0]).toMatchObject({ ref: { kind: "issue", id: refs.aId }, read: { state: "baseline" } });

    expect((await mcp.call("add_comment", { ref: refs.a, body: "news", ws: "app" })).isError).toBeFalsy();
    const second = await mcp.call("thread_snapshot", { thread: { collection: key }, ws: "app" });
    const changed = (second.structuredContent as { snapshot: ThreadSnapshot }).snapshot.items[0]!;
    expect(changed.changes.map((c) => c.type)).toEqual(["comments"]);
    expect((second.content as Array<{ text: string }>)[0]!.text).toContain("1 new comment");

    const marked = await mcp.call("mark_thread_read", { thread: { collection: key }, items: [{ ...changed.ref, position: changed.position }], ws: "app" });
    expect(marked.isError).toBeFalsy();
    expect((marked.structuredContent as { results: Array<{ outcome: string }> }).results.map((r) => r.outcome)).toEqual(["advanced"]);
    const third = await mcp.call("thread_snapshot", { thread: { collection: key }, ws: "app" });
    expect((third.structuredContent as { snapshot: ThreadSnapshot }).snapshot.items[0]!.changes).toEqual([]);

    // Another workspace's key resolves nothing here, with the same answer as a guessed one.
    const foreign = await mcp.call("thread_snapshot", { thread: { collection: otherKey }, ws: "app" });
    const guessed = await mcp.call("thread_snapshot", { thread: { collection: `thr_${"A".repeat(32)}` }, ws: "app" });
    expect(foreign.isError).toBe(true);
    expect((foreign.content as Array<{ text: string }>)[0]!.text).toBe((guessed.content as Array<{ text: string }>)[0]!.text);
  });

  it("reads what follow_items followed under the same binding", async () => {
    seed();
    const followed = await mcp.call("follow_items", { thread: { binding: "host-conversation-2" }, refs: [refs.a], ws: "app" });
    expect(followed.isError).toBeFalsy();
    const read = await mcp.call("thread_snapshot", { thread: { binding: "host-conversation-2" }, ws: "app" });
    const snapshot = (read.structuredContent as { snapshot: ThreadSnapshot }).snapshot;
    expect(snapshot).toMatchObject({ kind: "selection", page: { total: 1 } });
    expect(snapshot.items[0]).toMatchObject({ ref: { kind: "issue", id: refs.aId }, source: "followed", read: { state: "baseline" } });
  });

  it("opens a one-off list from references and answers an unfollowed binding with an empty list", async () => {
    seed();
    const list = await mcp.call("thread_snapshot", { refs: [refs.a, "APP-404"], ws: "app" });
    const snapshot = (list.structuredContent as { snapshot: ThreadSnapshot }).snapshot;
    expect(snapshot).toMatchObject({ kind: "list", collection: null, unresolved: ["APP-404"] });
    const unbound = await mcp.call("thread_snapshot", { thread: { binding: "host-conversation-1" }, ws: "app" });
    expect((unbound.structuredContent as { snapshot: ThreadSnapshot }).snapshot).toMatchObject({ kind: "unbound", page: { total: 0 } });
    expect((unbound.content as Array<{ text: string }>)[0]!.text).toContain("Nothing is followed in this conversation yet.");
    const both = await mcp.call("thread_snapshot", { refs: [refs.a], thread: { binding: "x" }, ws: "app" });
    expect(both.isError).toBe(true);
  });
});
