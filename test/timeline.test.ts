/**
 * The activity timeline merge. Pure input -> pure output, no server and no DOM.
 *
 * What is worth pinning is the stuff that is invisible in a screenshot: that the three
 * sources actually interleave by time rather than concatenating, that the two lossy
 * duplicate event kinds are dropped in favour of the richer source, and that an event
 * kind nobody has written yet still produces a row.
 */
import { describe, expect, it } from "vitest";
import { buildTimeline, dayLabel, describeEvent, foldTimelineRuns, groupByDay, humanizeStatus } from "../src/ui/app/src/detail/timeline.js";
import type { DocumentRevision, IssueComment, StapleEvent } from "../src/ui/app/src/lib/types.js";

const comment = (id: string, at: string, body: string, author = "vpetkovic"): IssueComment => ({
  id,
  issueId: "issue-1",
  author,
  authorType: author.includes("-") ? "agent" : "user",
  body,
  idempotencyKey: null,
  deletedAt: null,
  createdAt: at,
});

const event = (
  seq: number,
  kind: string,
  at: string,
  payload: Record<string, unknown> = {},
  actor: string | null = "opus-detail",
): StapleEvent => ({
  seq,
  kind,
  issueId: "issue-1",
  actor,
  payload,
  dedupKey: null,
  createdAt: at,
});

const revision = (
  n: number,
  at: string,
  summary: string | null,
  author: string | null = "opus-detail",
  key = "plan",
) =>
  ({ key, revision: n, author, changeSummary: summary, createdAt: at }) as DocumentRevision & {
    key: string;
  };

const worklog = (n: number, at: string, summary: string | null, author: string | null = "opus-detail") =>
  revision(n, at, summary, author, "worklog");

describe("describeEvent", () => {
  it("drops comment_added — the comment row carries the body, the event carries 120 chars", () => {
    expect(describeEvent(event(1, "comment_added", "2026-09-01T10:00:00Z", { preview: "hi" }))).toBeNull();
  });

  it("says a comment was retracted or restored, never its raw kind", () => {
    const at = "2026-09-01T10:00:00Z";
    expect(describeEvent(event(1, "comment_retracted", at, { commentId: "c-1", reason: "wrong" }))?.summary).toBe("retracted a comment");
    expect(describeEvent(event(2, "retraction_restored", at, { commentId: "c-1" }))?.summary).toBe("restored a retracted comment");
    expect(describeEvent(event(3, "retraction_restored", at, { key: "plan", revision: 3 }))?.summary).toBe("restored plan");
  });

  it("drops doc_updated — the revision row carries the change summary and the author", () => {
    expect(describeEvent(event(1, "doc_updated", "2026-09-01T10:00:00Z", { key: "plan", revision: 2 }))).toBeNull();
  });

  it("says a document was taken back in plain words, with the reason", () => {
    const say = (kind: string, payload: Record<string, unknown>) => describeEvent(event(1, kind, "2026-09-01T10:00:00Z", payload))!.summary;
    expect(say("document_retracted", { key: "plan", revision: 3, reason: "wrong ticket" })).toBe("retracted plan: wrong ticket");
    expect(say("document_reverted", { key: "plan", revision: 3, to: 1, reason: "wrong text" })).toBe("reverted plan to revision 1: wrong text");
    expect(say("retraction_restored", { key: "plan", revision: 4, from: 2 })).toBe("restored plan");
  });

  it("phrases a status change in plain words, and keeps where it came from", () => {
    const described = describeEvent(event(1, "status_changed", "2026-09-01T10:00:00Z", {
      from: "todo",
      to: "in_progress",
    }))!;
    expect(described.kind).toBe("status");
    expect(described.status).toBe("in_progress");
    expect(described.summary).toBe("moved to In progress");
    expect(described.from).toBe("todo");
  });

  it("carries the blocker list on a blockers_resolved wake", () => {
    const described = describeEvent(event(1, "blockers_resolved", "2026-09-01T10:00:00Z", {
      identifier: "STA-15",
      blockers: ["STA-13", "STA-14"],
    }))!;
    expect(described.kind).toBe("blocker");
    expect(described.chips).toEqual(["STA-13", "STA-14"]);
  });

  it("unwraps children_complete, whose payload holds objects rather than strings", () => {
    const described = describeEvent(event(1, "children_complete", "2026-09-01T10:00:00Z", {
      children: [
        { identifier: "STA-14", title: "U2", status: "done" },
        { identifier: "STA-15", title: "U3", status: "done" },
      ],
    }))!;
    expect(described.chips).toEqual(["STA-14", "STA-15"]);
  });

  it("distinguishes setting dependencies from clearing them", () => {
    expect(describeEvent(event(1, "blockers_changed", "2026-09-01T10:00:00Z", { blockedBy: [] }))!.summary).toBe(
      "no longer waits on anything",
    );
    expect(
      describeEvent(event(1, "blockers_changed", "2026-09-01T10:00:00Z", { blockedBy: ["STA-13"] }))!.summary,
    ).toBe("now waits on");
  });

  it("fails soft on a kind it has never seen rather than dropping history", () => {
    const described = describeEvent(event(1, "some_future_event", "2026-09-01T10:00:00Z"))!;
    expect(described).not.toBeNull();
    expect(described.summary).toBe("some future event");
  });

  it("says the other lifecycle events in plain words", () => {
    expect(describeEvent(event(1, "estimate_changed", "2026-09-01T10:00:00Z", { from: 18000, to: 28800 }))!.summary).toBe(
      "set the estimate to 8 hours",
    );
    expect(describeEvent(event(1, "estimate_changed", "2026-09-01T10:00:00Z", { to: 5400 }))!.summary).toBe(
      "set the estimate to 1½ hours",
    );
    expect(describeEvent(event(1, "criterion_marked", "2026-09-01T10:00:00Z", { criterion: "Tests pass", verdict: "unmet" }))!.summary).toBe(
      "marked “Tests pass” as not met",
    );
    expect(describeEvent(event(1, "attempt_started", "2026-09-01T10:00:00Z"))!.summary).toBe("began a work session");
    expect(describeEvent(event(1, "gate_requested", "2026-09-01T10:00:00Z"))!.summary).toBe("asked for a review");
    expect(describeEvent(event(1, "file_attached", "2026-09-01T10:00:00Z", { filename: "before.png" }))!.summary).toBe(
      "attached before.png",
    );
    expect(describeEvent(event(1, "file_removed", "2026-09-01T10:00:00Z", {}))!.summary).toBe("removed a file");
  });

  it("survives a payload that is missing the fields it expects", () => {
    const described = describeEvent(event(1, "status_changed", "2026-09-01T10:00:00Z", {}))!;
    expect(described.summary).toBe("changed the status");
    expect(described.from).toBeUndefined();
    expect(described.status).toBeUndefined();
  });
});

describe("buildTimeline", () => {
  it("interleaves all three sources by time rather than concatenating them", () => {
    const merged = buildTimeline({
      comments: [
        comment("c1", "2026-09-01T10:05:00Z", "picking this up"),
        comment("c2", "2026-09-01T10:30:00Z", "diff view is in"),
      ],
      events: [
        event(1, "issue_created", "2026-09-01T10:00:00Z", { identifier: "STA-15" }),
        event(2, "status_changed", "2026-09-01T10:10:00Z", { from: "todo", to: "in_progress" }),
        event(3, "doc_updated", "2026-09-01T10:20:00Z", { key: "plan", revision: 1 }),
      ],
      revisions: [revision(1, "2026-09-01T10:20:00Z", "first draft")],
    });

    expect(merged.map((e) => e.kind)).toEqual(["lifecycle", "comment", "status", "revision", "comment"]);
    expect(merged.map((e) => e.at)).toEqual([
      "2026-09-01T10:00:00Z",
      "2026-09-01T10:05:00Z",
      "2026-09-01T10:10:00Z",
      "2026-09-01T10:20:00Z",
      "2026-09-01T10:30:00Z",
    ]);
  });

  it("renders the revision, not the doc_updated event that duplicates it", () => {
    const merged = buildTimeline({
      comments: [],
      events: [event(1, "doc_updated", "2026-09-01T10:20:00Z", { key: "plan", revision: 2 })],
      revisions: [revision(2, "2026-09-01T10:20:00Z", "restore revision 1")],
    });
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      kind: "revision",
      summary: "restore revision 1",
      chips: ["plan r2"],
    });
  });

  it("borrows the doc_updated actor when the revision row has no author", () => {
    const merged = buildTimeline({
      comments: [],
      events: [event(9, "doc_updated", "2026-09-01T10:20:00Z", { key: "plan", revision: 3 }, "ui")],
      revisions: [revision(3, "2026-09-01T10:20:00Z", "restore revision 1", null)],
    });
    expect(merged[0]!.actor).toBe("ui");
  });

  it("falls back to a phrase when a revision has no change summary", () => {
    const merged = buildTimeline({
      comments: [],
      events: [],
      revisions: [revision(1, "2026-09-01T10:20:00Z", null)],
    });
    expect(merged[0]!.summary).toBe("wrote plan");
  });

  it("keeps the comment body and author type, which is the whole reason not to use the event", () => {
    const merged = buildTimeline({
      comments: [comment("c1", "2026-09-01T10:05:00Z", "a **long** body that no preview would hold", "opus-detail")],
      events: [event(1, "comment_added", "2026-09-01T10:05:00Z", { commentId: "c1", preview: "a **long** body" })],
      revisions: [],
    });
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      kind: "comment",
      authorType: "agent",
      actor: "opus-detail",
      body: "a **long** body that no preview would hold",
    });
  });

  it("orders creation first when everything shares a timestamp", () => {
    const at = "2026-09-01T10:00:00Z";
    const merged = buildTimeline({
      comments: [comment("c1", at, "same second")],
      events: [
        event(2, "status_changed", at, { from: "backlog", to: "todo" }),
        event(1, "issue_created", at, { identifier: "STA-15" }),
      ],
      revisions: [revision(1, at, "same second too")],
    });
    expect(merged.map((e) => e.kind)).toEqual(["lifecycle", "status", "comment", "revision"]);
  });

  it("gives every entry a stable, unique id so React keys do not thrash on refetch", () => {
    const input = {
      comments: [comment("c1", "2026-09-01T10:05:00Z", "one")],
      events: [event(1, "checkout", "2026-09-01T10:06:00Z")],
      revisions: [revision(1, "2026-09-01T10:07:00Z", "first")],
    };
    const first = buildTimeline(input).map((e) => e.id);
    const second = buildTimeline(input).map((e) => e.id);
    expect(first).toEqual(second);
    expect(new Set(first).size).toBe(first.length);
  });

  it("returns an empty thread rather than throwing when nothing has happened", () => {
    expect(buildTimeline({ comments: [], events: [], revisions: [] })).toEqual([]);
  });
});

/**
 * Promotion of the worklog key (STA-114).
 *
 * The contract is narrow on purpose: worklog rows read as checkpoints, and every other
 * key comes out of the merge exactly as it did before, because an issue with three
 * documents must not bury its own comments under promoted rows.
 */
describe("buildTimeline — worklog checkpoints", () => {
  it("promotes a worklog revision to a checkpoint and renders its change summary", () => {
    const merged = buildTimeline({
      comments: [],
      events: [],
      revisions: [worklog(3, "2026-09-01T11:45:00Z", "guard ported, HTTP surface next")],
    });
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      kind: "checkpoint",
      summary: "checkpoint · guard ported, HTTP surface next",
      actor: "opus-detail",
      chips: ["worklog r3"],
    });
  });

  it("degrades a summary-less checkpoint to the old phrasing rather than to an empty row", () => {
    const merged = buildTimeline({
      comments: [],
      events: [],
      revisions: [worklog(1, "2026-09-01T11:45:00Z", null)],
    });
    expect(merged[0]!.kind).toBe("checkpoint");
    expect(merged[0]!.summary).toBe("checkpoint · wrote worklog");
  });

  it("leaves a revision of any other key exactly as it was — kind, words, chip and id", () => {
    const input = {
      comments: [],
      events: [],
      revisions: [revision(2, "2026-09-01T10:20:00Z", "restore revision 1"), revision(3, "2026-09-01T10:30:00Z", null)],
    };
    expect(buildTimeline(input)).toEqual([
      {
        id: "revision:plan@2",
        kind: "revision",
        at: "2026-09-01T10:20:00Z",
        actor: "opus-detail",
        summary: "restore revision 1",
        chips: ["plan r2"],
        document: { key: "plan", revision: 2 },
      },
      {
        id: "revision:plan@3",
        kind: "revision",
        at: "2026-09-01T10:30:00Z",
        actor: "opus-detail",
        summary: "wrote plan",
        chips: ["plan r3"],
        document: { key: "plan", revision: 3 },
      },
    ]);
  });

  it("still borrows the doc_updated actor on a checkpoint whose row has no author", () => {
    const merged = buildTimeline({
      comments: [],
      events: [event(9, "doc_updated", "2026-09-01T11:45:00Z", { key: "worklog", revision: 2 }, "opus-w2")],
      revisions: [worklog(2, "2026-09-01T11:45:00Z", "done: rail; next: tests", null)],
    });
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ kind: "checkpoint", actor: "opus-w2" });
  });

  it("promotes on the key the caller names, so the canonical constant can be passed in", () => {
    const merged = buildTimeline({
      comments: [],
      events: [],
      revisions: [worklog(1, "2026-09-01T11:45:00Z", "not the key in play"), revision(1, "2026-09-01T11:46:00Z", "is")],
      worklogKey: "plan",
    });
    expect(merged.map((e) => e.kind)).toEqual(["revision", "checkpoint"]);
  });

  it("keeps a checkpoint in its own place in the thread rather than floating it", () => {
    const at = "2026-09-01T11:45:00Z";
    const merged = buildTimeline({
      comments: [comment("c1", at, "same second")],
      events: [event(1, "status_changed", at, { from: "in_progress", to: "in_review" })],
      revisions: [worklog(2, at, "handing off")],
    });
    expect(merged.map((e) => e.kind)).toEqual(["status", "comment", "checkpoint"]);
  });
});

/**
 * The day grouping the Activity tab reads as a timeline: calendar days in a given zone,
 * labelled the way a person says them, with the merge's order untouched.
 */
describe("groupByDay", () => {
  const NOW = new Date("2026-09-27T15:00:00Z");
  const opts = { now: NOW, timeZone: "UTC" };

  it("labels today, yesterday, a weekday this week, then a short date", () => {
    expect(dayLabel("2026-09-27T09:00:00Z", opts)).toBe("Today");
    expect(dayLabel("2026-09-26T23:59:00Z", opts)).toBe("Yesterday");
    expect(dayLabel("2026-09-24T10:00:00Z", opts)).toBe("Thursday");
    expect(dayLabel("2026-09-12T10:00:00Z", opts)).toBe("Sep 12");
    expect(dayLabel("2025-10-09T10:00:00Z", opts)).toBe("Oct 9, 2025");
  });

  it("cuts on calendar days in the zone, not on a rolling 24 hours", () => {
    // 01:00 UTC on the 27th is still the 26th in New York.
    expect(dayLabel("2026-09-27T01:00:00Z", { now: NOW, timeZone: "America/New_York" })).toBe("Yesterday");
    expect(dayLabel("2026-09-27T01:00:00Z", opts)).toBe("Today");
  });

  it("groups consecutive entries of one day and keeps the merge's order", () => {
    const merged = buildTimeline({
      comments: [comment("c1", "2026-09-26T10:05:00Z", "yesterday"), comment("c2", "2026-09-27T14:00:00Z", "today")],
      events: [
        event(1, "issue_created", "2026-09-26T10:00:00Z"),
        event(2, "status_changed", "2026-09-27T13:00:00Z", { from: "todo", to: "in_progress" }),
      ],
      revisions: [],
    });
    const days = groupByDay(merged, opts);
    expect(days.map((day) => [day.label, day.today, day.entries.map((e) => e.kind)])).toEqual([
      ["Yesterday", false, ["lifecycle", "comment"]],
      ["Today", true, ["status", "comment"]],
    ]);
    expect(days.flatMap((day) => day.entries)).toEqual(merged);
  });

  it("returns no groups for an empty thread", () => {
    expect(groupByDay([], opts)).toEqual([]);
  });
});

describe("humanizeStatus", () => {
  it("turns a status id into sentence-case words", () => {
    expect(humanizeStatus("in_progress")).toBe("In progress");
    expect(humanizeStatus("done")).toBe("Done");
  });
});

describe("a document taken back", () => {
  const at = (hour: number) => `2026-09-01T1${hour}:00:00Z`;
  const retraction = { ...revision(2, at(1), "wrong ticket", "vp"), retracted: true };
  const events = [event(5, "document_retracted", at(1), { key: "plan", revision: 2, reason: "wrong ticket" }, "vp"), event(6, "retraction_restored", at(2), { key: "plan", revision: 3, from: 1 }, "vp")];

  it("is one row: the event's while its revisions are not listed, the revision's once they are", () => {
    const summaries = (revisions: DocumentRevision[]) => buildTimeline({ comments: [], events, revisions: revisions as never }).map((entry) => entry.summary);
    expect(summaries([])).toEqual(["retracted plan: wrong ticket", "restored plan"]);
    expect(summaries([revision(1, at(0), "first"), retraction, revision(3, at(2), "restore revision 1", "vp")])).toEqual(["first", "retracted plan: wrong ticket", "restore revision 1"]);
  });

  it("is never folded into the edits around it", () => {
    const entries = buildTimeline({ comments: [], events: [], revisions: [revision(1, at(0), "first", "vp"), retraction] as never });
    expect(foldTimelineRuns(entries).map((run) => run.summary)).toEqual(["first", "retracted plan: wrong ticket"]);
  });
});
