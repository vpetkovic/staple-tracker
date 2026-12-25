/** Which of the Activity filters a row falls under, for the rows a document taken back writes. */
import { describe, expect, it } from "vitest";
import { buildTimeline, type TimelineEvent, type TimelineRevision } from "../timeline";
import { activityCategory } from "./use-activity-tab";

const at = (hour: number) => `2026-09-01T1${hour}:00:00Z`;
const event = (seq: number, kind: string, payload: Record<string, unknown>): TimelineEvent => ({ seq, kind, actor: "vp", createdAt: at(seq), payload });
const revision = (n: number, retracted = false): TimelineRevision => ({ key: "plan", revision: n, author: "vp", changeSummary: "r", createdAt: at(n), retracted });

const EVENTS = [
  event(1, "document_retracted", { key: "plan", revision: 2, reason: "r" }),
  event(2, "retraction_restored", { key: "plan", revision: 3, from: 1 }),
  event(3, "document_reverted", { key: "plan", revision: 4, to: 1, reason: "r" }),
];
const categories = (events: TimelineEvent[], revisions: TimelineRevision[] = []) => buildTimeline({ comments: [], events, revisions }).map(activityCategory);

describe("Documents and files", () => {
  it("holds every way a document is taken back, its revisions listed or not", () => {
    expect(categories(EVENTS)).toEqual(["docs", "docs", "docs"]);
    expect(categories(EVENTS, [revision(1), revision(2, true), revision(3), revision(4)])).toEqual(["docs", "docs", "docs", "docs"]);
  });

  it("does not hold a ticket or a comment restored, which the same event narrates", () => {
    expect(categories([event(1, "retraction_restored", { from: "cancelled", to: "todo" }), event(2, "retraction_restored", { commentId: "c1" })])).toEqual([null, null]);
  });
});
