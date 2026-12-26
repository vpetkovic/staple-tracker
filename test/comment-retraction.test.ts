/**
 * Retracting and restoring a comment, at the store: who may, what is refused, and that a
 * retracted comment leaves every channel agents read (and comes back to each on a restore)
 * while the readers that time work and judge a claim's life keep counting it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readWorkspaceRows } from "../src/core/analytics/rows.js";
import { reviewedSince } from "../src/core/flow-evidence.js";
import { ExternalWork } from "../src/core/integrations/external-work.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { lastActivityOf } from "../src/core/telemetry/attempt-derive.js";
import { setClock } from "../src/core/types.js";
import { ticketBranch } from "../src/core/ticket-branch.js";
import { initWorkspace } from "../src/core/workspace.js";
import { ticketCard, ticketCardText } from "../src/mcp-ticket-card.js";
import { ticketProgress } from "../src/mcp-progress.js";

const PERSON = { person: { via: "cli" } };

let home: string;
let store: WorkspaceStore;

const flag = (on: boolean) => store.setSetting("labs.retraction", on, "sam", { via: "settings" });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "staple-comment-retraction-"));
  process.env.STAPLE_HOME = home;
  store = initWorkspace({ global: true, slug: "app" }).store;
  flag(true);
});

afterEach(() => {
  setClock(null);
  store.db.close();
  delete process.env.STAPLE_HOME;
  rmSync(home, { recursive: true, force: true });
});

/** A ticket `bot` holds, with one comment by it. */
function held(body = "the cache is safe to delete") {
  const issue = store.createIssue({ title: "Tidy the cache", status: "todo" });
  store.checkoutIssue(issue.id, "bot");
  return { issue, comment: store.addComment(issue.id, body, "bot", "agent") };
}

const refusal = (code: string, message: RegExp) => expect.objectContaining({ code, message: expect.stringMatching(message) });
const rowOf = (id: string) => store.db.prepare("SELECT body, deleted_at, retracted_by, retraction_reason FROM comments WHERE id = ?").get(id);
const events = (kind: string) => store.listEvents(0, 1000).filter((event) => event.kind === kind);

describe("retract and restore", () => {
  it("hides the comment, keeps the row, and says who, when and why", () => {
    const { issue, comment } = held();
    const retracted = store.retractComment(comment.id, { reason: "  wrong cache  " }, "bot");
    expect(retracted).toMatchObject({ id: comment.id, body: comment.body, retractedBy: "bot", retractionReason: "wrong cache", deletedAt: expect.any(String) });
    expect(rowOf(comment.id)).toEqual({ body: comment.body, deleted_at: retracted.deletedAt, retracted_by: "bot", retraction_reason: "wrong cache" });
    expect(store.retractedOutput(issue.id)).toEqual({ comments: [retracted], documents: [] });
    expect(events("comment_retracted")).toMatchObject([
      { issueId: issue.id, actor: "bot", payload: { identifier: issue.identifier, commentId: comment.id, author: "bot", reason: "wrong cache" } },
    ]);

    expect(store.restoreComment(comment.id, PERSON, "Pat Example")).toEqual(comment);
    expect(rowOf(comment.id)).toEqual({ body: comment.body, deleted_at: null, retracted_by: null, retraction_reason: null });
    expect(store.retractedOutput(issue.id)).toEqual({ comments: [], documents: [] });
    expect(events("retraction_restored")).toMatchObject([{ issueId: issue.id, actor: "Pat Example", payload: { commentId: comment.id, via: "cli" } }]);
  });

  it("refuses both while the experiment is off, and still lists what was retracted", () => {
    const { issue, comment } = held();
    const other = store.addComment(issue.id, "also wrong", "bot", "agent");
    store.retractComment(comment.id, { reason: "wrong" }, "bot");
    flag(false);
    expect(() => store.retractComment(other.id, { reason: "wrong" }, "bot")).toThrow(refusal("feature_off", /Retract mistaken output/));
    expect(() => store.restoreComment(comment.id, PERSON, "Pat Example")).toThrow(refusal("feature_off", /Retract mistaken output/));
    expect(store.retractedOutput(issue.id).comments.map((row) => row.id)).toEqual([comment.id]);
    expect(store.listComments(issue.id).map((row) => row.id)).toEqual([other.id]);
  });

  it("needs a reason, a comment that exists, and one in the state it changes", () => {
    const { comment } = held();
    expect(() => store.retractComment(comment.id, { reason: "  " }, "bot")).toThrow(refusal("validation", /needs a reason/));
    expect(() => store.retractComment("nope", { reason: "x" }, "bot")).toThrow(refusal("not_found", /No comment nope/));
    expect(() => store.restoreComment(comment.id, PERSON, "Pat Example")).toThrow(refusal("conflict", /not retracted/));
    store.retractComment(comment.id, { reason: "first" }, "bot");
    expect(() => store.retractComment(comment.id, { reason: "second", ...PERSON }, "Pat Example")).toThrow(refusal("conflict", /Already retracted by bot/));
    expect(rowOf(comment.id)).toMatchObject({ retracted_by: "bot", retraction_reason: "first" });
  });

  it("does not bring a retracted comment back when its retry key is replayed", () => {
    const { issue } = held();
    const key = { idempotencyKey: "note-1" };
    const { comment } = store.addCommentResult(issue.id, "posted once", "bot", "agent", key);
    const retracted = store.retractComment(comment.id, { reason: "wrong" }, "bot");
    const replay = store.addCommentResult(issue.id, "posted once", "bot", "agent", key);
    expect(replay).toMatchObject({ replayed: true, comment: { id: comment.id, deletedAt: retracted.deletedAt } });
    expect(store.listComments(issue.id).map((row) => row.body)).not.toContain("posted once");
    expect(store.commentCount(issue.id)).toBe(1);
  });
});

describe("names the store keeps for itself", () => {
  it("a caller cannot post under a gate decision's retry key, which would make the comment un-retractable", () => {
    const { issue } = held();
    const post = (idempotencyKey: string) => () => store.addCommentResult(issue.id, "a note", "bot", "agent", { idempotencyKey });
    for (const key of ["gate-decision:mine", "  gate-decision:mine"]) expect(post(key), key).toThrow(refusal("validation", /"gate-decision:" prefix is reserved/));
    expect(store.commentCount(issue.id)).toBe(1);
    expect(post("my-gate-decision:1")().replayed).toBe(false);
  });

  it("neither write is recorded under a blank or a reserved actor", () => {
    const { comment } = held();
    for (const [actor, words] of [["  ", /needs an actor/], ["goal-run:1", /reserved/]] as const) {
      expect(() => store.retractComment(comment.id, { reason: "wrong", ...PERSON }, actor), actor).toThrow(refusal("validation", words));
    }
    store.retractComment(comment.id, { reason: "wrong", ...PERSON }, "Pat Example");
    for (const [actor, words] of [["  ", /needs an actor/], ["goal-run:1", /reserved/]] as const) {
      expect(() => store.restoreComment(comment.id, PERSON, actor), actor).toThrow(refusal("validation", words));
    }
    expect(rowOf(comment.id)).toMatchObject({ retracted_by: "Pat Example" });
  });
});

describe("who may", () => {
  it("an agent retracts its own comment on the ticket it holds, and nothing else", () => {
    const { issue, comment } = held();
    const theirs = store.addComment(issue.id, "a colleague's note", "other", "agent");
    const retract = (id: string, actor: string) => () => store.retractComment(id, { reason: "wrong" }, actor);
    expect(retract(theirs.id, "bot")).toThrow(refusal("validation", /written by other, not bot.*--person/s));
    // Its own, on a ticket somebody else holds; then on one nobody holds.
    expect(retract(theirs.id, "other")).toThrow(refusal("validation", /held by bot.*--person/s));
    store.releaseIssue(issue.id, "bot");
    expect(retract(comment.id, "bot")).toThrow(refusal("validation", /not checked out.*--person/s));
    expect(store.commentCount(issue.id)).toBe(2);
    // A person retracts either, held or not.
    for (const id of [comment.id, theirs.id]) store.retractComment(id, { reason: "wrong", ...PERSON }, "Pat Example");
    expect(store.commentCount(issue.id)).toBe(0);
  });

  it("leaves a comment on an idea to a person, since nobody holds an idea", () => {
    const idea = store.plan().capture({ title: "Faster cache" }, "bot");
    const ref = store.getIssue(idea.id).id;
    const comment = store.addComment(ref, "a wrong guess", "bot", "agent");
    expect(() => store.retractComment(comment.id, { reason: "wrong" }, "bot")).toThrow(refusal("validation", /is an idea, which nobody holds.*--person/s));
    store.retractComment(comment.id, { reason: "wrong", ...PERSON }, "Pat Example");
    expect(store.commentCount(ref)).toBe(0);
    store.restoreComment(comment.id, PERSON, "Pat Example");
    expect(store.commentCount(ref)).toBe(1);
  });

  it("leaves every restore to a person, the retraction's own author included", () => {
    const { comment } = held();
    store.retractComment(comment.id, { reason: "wrong" }, "bot");
    expect(() => store.restoreComment(comment.id, {}, "bot")).toThrow(refusal("validation", /a person's decision: staple comment restore .* --person/));
    expect(rowOf(comment.id)).toMatchObject({ retracted_by: "bot" });
  });
});

describe("a comment that records a gate decision", () => {
  /** A gated epic decided five ways, each leaving its own comment, a minute apart. */
  function decided() {
    let at = Date.parse("2026-12-20T10:00:00.000Z");
    setClock(() => (at += 60_000));
    const epic = store.createIssue({ title: "Release" });
    const children = ["One", "Two"].map((title) => store.createIssue({ title, parent: epic.id }));
    const newest = () => store.latestComments(epic.id, 1)[0]!;
    store.gateIssue(epic.id, { owner: "vp", comment: "please look" }, "bot");
    const request = newest();
    store.approveGate(epic.id, { children: [children[0]!.identifier], comment: "this one is fine" }, "vp");
    const child = newest();
    store.requestChanges(epic.id, { comment: "rename it" }, "vp");
    const sentBack = newest();
    store.gateIssue(epic.id, { owner: "vp" }, "bot");
    store.approveGate(epic.id, { comment: "good now" }, "vp");
    const superseded = newest();
    store.gateIssue(epic.id, { owner: "vp" }, "bot");
    store.approveGate(epic.id, { comment: "still good" }, "vp");
    return { epic, request, child, sentBack, superseded, approved: newest() };
  }
  const retract = (id: string, acknowledgeGate = false) => store.retractComment(id, { reason: "changed my mind", acknowledgeGate, ...PERSON }, "Pat Example");

  it("is refused, for an approval, a superseded one, a child's approval and a send-back, on a device that has no events", () => {
    const { epic, request, child, sentBack, superseded, approved } = decided();
    store.db.exec("DELETE FROM events");
    for (const comment of [child, sentBack, superseded, approved]) {
      expect(() => retract(comment.id), comment.body).toThrow(refusal("validation", /records vp's decision on .* gate.*leave the decision standing/s));
      expect(() => retract(comment.id, true), comment.body).toThrow(refusal("validation", /leave the decision standing/));
    }
    expect(store.commentCount(epic.id)).toBe(5);
    // The note that asked for the review decided nothing, but nothing on it says so.
    retract(request.id, true);
    expect(store.commentCount(epic.id)).toBe(4);
  });

  it("is refused when an older build wrote it, told by the gate's columns or the decision's event", () => {
    const { child, sentBack, superseded, approved } = decided();
    store.db.exec("UPDATE comments SET idempotency_key = NULL");
    for (const comment of [child, sentBack, superseded, approved]) expect(() => retract(comment.id, true), comment.body).toThrow(refusal("validation", /leave the decision standing/));
    store.db.exec("DELETE FROM events");
    expect(() => retract(approved.id, true)).toThrow(refusal("validation", /leave the decision standing/));
  });

  it("cannot be ruled out for an unmarked comment on a ticket with a gate's history: an agent is refused and a person is warned first", () => {
    const { epic, sentBack } = decided();
    store.db.exec("UPDATE comments SET idempotency_key = NULL");
    store.db.exec("DELETE FROM events");
    store.updateIssue(epic.id, { status: "todo" }, "vp");
    store.checkoutIssue(epic.id, "bot");
    const own = store.addComment(epic.id, "an ordinary note", "bot", "agent");
    expect(() => store.retractComment(own.id, { reason: "wrong", acknowledgeGate: true }, "bot")).toThrow(refusal("validation", /a person's to retract.*--person/s));
    expect(() => retract(sentBack.id)).toThrow(
      expect.objectContaining({ code: "conflict", message: expect.stringMatching(/any gate decision it records stands/), detail: expect.objectContaining({ gateHistory: true }) }),
    );
    expect(rowOf(sentBack.id)).toMatchObject({ deleted_at: null });
    retract(sentBack.id, true);
    expect(rowOf(sentBack.id)).toMatchObject({ retracted_by: "Pat Example" });
    // One posted under a caller's own key was written by no gate.
    const keyed = store.addCommentResult(epic.id, "another note", "bot", "agent", { idempotencyKey: "note-1" }).comment;
    store.retractComment(keyed.id, { reason: "wrong" }, "bot");
  });

  it("counts a gate only this device's events remember", () => {
    const { epic, request } = decided();
    store.db.exec("UPDATE issues SET gate_state = NULL, gate_owner = NULL, gate_requested_at = NULL, gate_requested_by = NULL, gate_resolved_at = NULL, gate_resolved_by = NULL");
    expect(() => retract(request.id)).toThrow(expect.objectContaining({ code: "conflict" }));
    store.db.exec("DELETE FROM events");
    retract(request.id);
    expect(store.commentCount(epic.id)).toBe(4);
  });
});

describe("every channel an agent reads", () => {
  const URL = "https://github.com/acme/shop/issues/7";
  const PHRASE = "quokka";

  /** One comment that would show in each channel, and what each says about it. */
  function channels() {
    const issue = store.createIssue({ title: "Ship the page", status: "todo" });
    store.checkoutIssue(issue.id, "bot");
    const since = store.getIssue(issue.id).checkoutAt!;
    const comment = store.addComment(issue.id, `Branch pointer: branch feat/${PHRASE}, base 3f2a1bc.\n\nFrom ${URL}`, "bot", "agent");
    const review = store.addComment(issue.id, `review: looks fine, ${PHRASE}`, "bot", "agent");
    const item = { ref: { providerId: "github", host: "github.com", scopeId: "github.com", containerId: "acme/shop", kind: "issue", id: "7" }, url: URL } as never;
    const read = () => ({
      "show and get_task": JSON.stringify(store.context(issue.id)).includes(PHRASE),
      "list_comments": JSON.stringify(store.listCommentsPage(issue.id, { limit: 50, offset: 0 })).includes(PHRASE),
      search: store.listIssues({ q: PHRASE }).length > 0,
      "run driver and run hook": reviewedSince(store.db, issue.id, since),
      "branch discovery": ticketBranch(store, issue.id)?.name === `feat/${PHRASE}`,
      analytics: readWorkspaceRows(store.db, { slug: "app", prefix: "APP" }).record!.comments.length > 0,
      "external work matching": new ExternalWork(store).preview(item).candidates.length > 0,
      "the ticket card": JSON.stringify(ticketCard(store, issue.id)).includes(PHRASE) || ticketCardText(ticketCard(store, issue.id)).includes(PHRASE),
      events: JSON.stringify(store.listEvents(0, 1000)).includes(PHRASE),
      "one ticket's events": JSON.stringify(store.listIssueEvents(issue.id, { limit: 1000 })).includes(PHRASE),
      "the progress card": JSON.stringify(ticketProgress(store, issue.id)).includes(PHRASE),
    });
    return { issue, comments: [comment, review], read };
  }

  it("drops a retracted comment and gets it back on a restore", () => {
    const { comments, read } = channels();
    const all = (value: boolean) => Object.fromEntries(Object.keys(read()).map((name) => [name, value]));
    expect(read()).toEqual(all(true));
    for (const comment of comments) store.retractComment(comment.id, { reason: "wrong" }, "bot");
    expect(read()).toEqual(all(false));
    // Turning the experiment off never un-hides one.
    flag(false);
    expect(read()).toEqual(all(false));
    flag(true);
    for (const comment of comments) store.restoreComment(comment.id, PERSON, "Pat Example");
    expect(read()).toEqual(all(true));
  });

  it("the ticket card names it without its text, and offers Restore only while the experiment is on", () => {
    const { issue, comments } = channels();
    expect(ticketCard(store, issue.id)).toMatchObject({ comments: { retracted: { total: 0, latest: [] } }, actions: { restoreComments: false } });
    store.retractComment(comments[0]!.id, { reason: "not that branch" }, "bot");
    const card = ticketCard(store, issue.id);
    expect(card.comments.retracted).toEqual({
      total: 1,
      latest: [{ id: comments[0]!.id, author: "bot", at: comments[0]!.createdAt, retractedBy: "bot", retractedAt: expect.any(String), reason: "not that branch" }],
    });
    expect(card.actions.restoreComments).toBe(true);
    expect(ticketCardText(card)).toContain("1 retracted comment. Only a person brings one back: staple comment restore <comment-id> --person, or Restore in the web UI.");
    flag(false);
    expect(ticketCard(store, issue.id).actions.restoreComments).toBe(false);
    expect(ticketCardText(ticketCard(store, issue.id))).toContain("once the retraction experiment is on");
  });

  it("the ticket card names the newest five retractions, counts the rest and reads no text to do it", () => {
    let at = Date.parse("2026-12-20T10:00:00.000Z");
    setClock(() => (at += 60_000));
    const { issue } = held();
    const ids = Array.from({ length: 7 }, (_, n) => store.addComment(issue.id, `wrong ${n}`, "bot", "agent").id);
    for (const id of ids) store.retractComment(id, { reason: "wrong" }, "bot");
    const card = ticketCard(store, issue.id);
    expect(card.comments.retracted.total).toBe(7);
    expect(card.comments.retracted.latest.map((comment) => comment.id)).toEqual(ids.slice(2).reverse());
    expect(ticketCardText(card)).toContain("7 retracted comments, the newest 5.");
    expect(store.retractedCommentNotes(issue.id, 1).latest).toEqual([
      { id: ids[6], author: "bot", at: expect.any(String), retractedBy: "bot", retractedAt: expect.any(String), reason: "wrong" },
    ]);
  });
});

describe("the event feed", () => {
  it("blanks a retracted comment's preview when it is read, and never the row", () => {
    const { issue, comment } = held();
    const kept = store.addComment(issue.id, "a right note", "bot", "agent");
    const stored = () => store.db.prepare("SELECT payload FROM events WHERE kind = 'comment_added' ORDER BY seq").all();
    const before = stored();
    const feed = () => events("comment_added").map((event) => event.payload);
    const whole = feed();
    expect(whole).toEqual([{ commentId: comment.id, preview: comment.body }, { commentId: kept.id, preview: "a right note" }]);
    store.retractComment(comment.id, { reason: "wrong" }, "bot");
    expect(feed()).toEqual([{ commentId: comment.id, preview: null, retracted: true }, { commentId: kept.id, preview: "a right note" }]);
    expect(stored()).toEqual(before);
    store.restoreComment(comment.id, PERSON, "Pat Example");
    expect(feed()).toEqual(whole);
  });
});

describe("timing and liveness keep reading a retracted comment", () => {
  it("as evidence of work, which a plain deletion is not", () => {
    // Checked out at 0, a comment at 40 minutes, then the claim cleared where nothing swept it:
    // the comment is all that dates the work.
    let at = Date.parse("2026-12-20T10:00:00.000Z");
    setClock(() => at);
    const { issue, comment } = held();
    at += 40 * 60_000;
    store.db.prepare("UPDATE comments SET created_at = ? WHERE id = ?").run(new Date(at).toISOString(), comment.id);
    at += 60 * 60_000;
    store.db.prepare("UPDATE issues SET status = 'todo', checkout_agent = NULL, checkout_at = NULL WHERE id = ?").run(issue.id);
    const work = () => {
      const { workSeconds, workQuality } = store.detailTiming(issue.id).timing as unknown as { workSeconds: number | null; workQuality: unknown };
      return { workSeconds, workQuality };
    };
    const before = work();
    expect(before.workSeconds).toBe(2400);
    store.retractComment(comment.id, { reason: "wrong", ...PERSON }, "Pat Example");
    expect(work()).toEqual(before);
    store.db.prepare("UPDATE comments SET retracted_by = NULL, retraction_reason = NULL WHERE id = ?").run(comment.id);
    expect(work().workSeconds).toBe(0);
    // A workspace an older build last opened, read as analytics reads a sibling: it has no such column.
    const path = (store.db.prepare("SELECT file FROM pragma_database_list WHERE name = 'main'").get() as { file: string }).file;
    store.db.exec("ALTER TABLE comments DROP COLUMN retracted_by");
    const sibling = new DatabaseSync(path, { readOnly: true });
    try {
      expect(readWorkspaceRows(sibling, { slug: "app", prefix: "APP" }).attempts).toMatchObject([{ effortSeconds: 0 }]);
    } finally {
      sibling.close();
    }
  });

  /** A device that joined from a snapshot has the comment and no event of it. */
  const later = (id: string, minutes: number): string => {
    const at = new Date(Date.now() + minutes * 60_000).toISOString();
    store.db.prepare("UPDATE comments SET created_at = ? WHERE id = ?").run(at, id);
    return at;
  };

  it("for the claim's and the attempt's last activity", () => {
    const { issue, comment } = held();
    const at = later(comment.id, 5);
    store.retractComment(comment.id, { reason: "wrong", ...PERSON }, "Pat Example");
    expect(store.claimActivity(issue.id)?.lastActivityAt).toBe(at);
    expect(lastActivityOf(store.db, issue.id, "bot", store.getIssue(issue.id).checkoutAt!)).toBe(at);
  });

  it("for how far an unheld ticket's open work is counted", () => {
    const issue = store.createIssue({ title: "Unheld", status: "todo" });
    store.updateIssue(issue.id, { status: "in_progress", assignee: "bot" }, "bot");
    store.db.prepare("UPDATE issues SET checkout_agent = NULL, checkout_at = NULL WHERE id = ?").run(issue.id);
    const comment = store.addComment(issue.id, "still at it", "bot", "agent");
    const at = later(comment.id, 5);
    const before = store.timing(issue.id).activeSeconds;
    expect(before).toBeGreaterThanOrEqual(299);
    store.retractComment(comment.id, { reason: "wrong", ...PERSON }, "Pat Example");
    expect(store.timing(issue.id)).toMatchObject({ activeSeconds: before, countedThrough: at });
  });
});
