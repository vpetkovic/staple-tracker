/**
 * Retracting and restoring a comment, at the store: who may, what is refused, and that a
 * retracted comment leaves every channel agents read (and comes back to each on a restore)
 * while the readers that time work and judge a claim's life keep counting it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readWorkspaceRows } from "../src/core/analytics/rows.js";
import { ExternalWork } from "../src/core/integrations/external-work.js";
import { reviewedSince } from "../src/core/run-hook.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { lastActivityOf } from "../src/core/telemetry/attempt-derive.js";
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
    expect(store.retractedOutput(issue.id)).toEqual({ comments: [retracted] });
    expect(events("comment_retracted")).toMatchObject([
      { issueId: issue.id, actor: "bot", payload: { identifier: issue.identifier, commentId: comment.id, author: "bot", reason: "wrong cache" } },
    ]);

    expect(store.restoreComment(comment.id, PERSON, "Pat Example")).toEqual(comment);
    expect(rowOf(comment.id)).toEqual({ body: comment.body, deleted_at: null, retracted_by: null, retraction_reason: null });
    expect(store.retractedOutput(issue.id)).toEqual({ comments: [] });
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
  /** A gated epic decided four ways, each leaving its own comment. */
  function decided() {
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
    return { epic, request, child, sentBack, approved: newest() };
  }
  const retract = (id: string) => store.retractComment(id, { reason: "changed my mind", ...PERSON }, "Pat Example");

  it("is refused, for an approval, a child's approval and a send-back, on a device that has no events", () => {
    const { epic, request, child, sentBack, approved } = decided();
    store.db.exec("DELETE FROM events");
    for (const comment of [child, sentBack, approved]) {
      expect(() => retract(comment.id), comment.body).toThrow(refusal("validation", /records vp's decision on .* gate.*leave the decision standing/s));
    }
    expect(store.commentCount(epic.id)).toBe(4);
    // The note that asked for the review decided nothing.
    retract(request.id);
    expect(store.commentCount(epic.id)).toBe(3);
  });

  it("is refused when an older build wrote it, told by the gate's columns or the decision's event", () => {
    const { child, sentBack, approved } = decided();
    store.db.exec("UPDATE comments SET idempotency_key = NULL");
    for (const comment of [child, sentBack, approved]) expect(() => retract(comment.id), comment.body).toThrow(refusal("validation", /decision/));
    store.db.exec("DELETE FROM events");
    expect(() => retract(approved.id)).toThrow(refusal("validation", /decision/));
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
      "run driver and run hook": reviewedSince(store, issue.id, since),
      "branch discovery": ticketBranch(store, issue.id)?.name === `feat/${PHRASE}`,
      analytics: readWorkspaceRows(store.db, { slug: "app", prefix: "APP" }).record!.comments.length > 0,
      "external work matching": new ExternalWork(store).preview(item).candidates.length > 0,
      "the ticket card": JSON.stringify(ticketCard(store, issue.id)).includes(PHRASE) || ticketCardText(ticketCard(store, issue.id)).includes(PHRASE),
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
    expect(ticketCard(store, issue.id)).toMatchObject({ comments: { retracted: [] }, actions: { restoreComments: false } });
    store.retractComment(comments[0]!.id, { reason: "not that branch" }, "bot");
    const card = ticketCard(store, issue.id);
    expect(card.comments.retracted).toEqual([
      { id: comments[0]!.id, author: "bot", at: comments[0]!.createdAt, retractedBy: "bot", retractedAt: expect.any(String), reason: "not that branch" },
    ]);
    expect(card.actions.restoreComments).toBe(true);
    expect(ticketCardText(card)).toContain("1 retracted comment. Only a person brings one back: staple comment restore <comment-id> --person, or Restore in the web UI.");
    flag(false);
    expect(ticketCard(store, issue.id).actions.restoreComments).toBe(false);
    expect(ticketCardText(ticketCard(store, issue.id))).toContain("once the retraction experiment is on");
  });
});

describe("timing and liveness keep reading a retracted comment", () => {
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
