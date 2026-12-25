import { describe, expect, it } from "vitest";
import { buildTimeline, foldTimelineRuns, groupActivityDays, groupByDay, type TimelineEntry } from "./timeline";

const entry = (id: string, kind: TimelineEntry["kind"] = "checkpoint", actor = "Ada"): TimelineEntry => ({
  id, kind, actor, at: `2026-09-0${id[0]}T0${id[1]}:00:00Z`, summary: id,
});

describe("timeline order", () => {
  it("defaults Activity to newest and never folds across a day boundary", () => {
    const days = groupActivityDays([entry("11"), entry("21"), entry("22")], { timeZone: "UTC" });
    expect(days.map(day => day.runs.map(run => run.entries.map(row => row.id)))).toEqual([[["22", "21"]], [["11"]]]);
  });

  it("orders both days and their entries without changing the merge", () => {
    const rows = [entry("11"), entry("21"), entry("22")];
    const groups = (order: "newest" | "oldest") => groupByDay(rows, { timeZone: "UTC", order })
      .map(day => day.entries.map(item => item.id));
    expect(groups("newest")).toEqual([["22", "21"], ["11"]]);
    expect(groups("oldest")).toEqual([["11"], ["21", "22"]]);
  });
});

describe("timeline runs", () => {
  it("keeps comments, actor changes and different members separate", () => {
    const items = [entry("11"), entry("12"), entry("13"), entry("14", "checkpoint", "Bob"),
      entry("15", "comment"), entry("16", "comment"), entry("17"),
      { ...entry("18"), member: { memberId: "m", name: "Ada", removed: false } }];
    const runs = foldTimelineRuns(items);
    expect(runs.map(run => run.summary)).toEqual(["saved 3 checkpoints", "14", "15", "16", "17", "18"]);
    expect(runs.flatMap(run => run.entries)).toEqual(items);
  });

  it("lists distinct document names and counts every revision", () => {
    const items = ["plan", "notes", "plan"].map((key, i) => ({
      ...entry(`1${i}`, "revision"), document: { key, revision: i + 1 },
    }));
    expect(foldTimelineRuns(items)[0]?.summary).toBe("updated plan and notes · 3 revisions");
  });

  it("says what a review, a check and an answer to a finding came to", () => {
    const events = ([["review_recorded", { verdict: "pass" }], ["review_recorded", { verdict: "changes" }], ["evidence_recorded", { exitCode: 0 }],
      ["evidence_recorded", { exitCode: 2 }], ["finding_recorded", { number: 3, disposition: "fix-here" }]] as const)
      .map(([kind, payload], seq) => ({ kind, seq, actor: "Ada", createdAt: entry("11").at, payload }));
    const items = buildTimeline({ comments: [], revisions: [], events });
    // One person's, one after the other: a failed check never folds into a passed one.
    expect(foldTimelineRuns(items).map((run) => run.summary)).toEqual([
      "recorded a review: pass", "recorded a review: changes needed", "recorded a check that passed", "recorded a check that failed (exit 2)",
      "answered finding 3 of a review: fix here",
    ]);
  });

  it("groups attachment ids for thumbnails without absorbing other lifecycle events", () => {
    const items = buildTimeline({ comments: [], revisions: [], events: ["file_attached", "file_attached", "file_removed", "checkout"]
      .map((kind, seq) => ({ kind, seq, actor: "Ada", createdAt: entry("11").at, payload: { id: String(seq), filename: "a.png" } })) });
    const runs = foldTimelineRuns(items);
    expect(runs).toHaveLength(3);
    expect(runs[0]?.summary).toBe("attached 2 files");
    expect(runs[0]?.entries.map(item => item.attachmentId)).toEqual(["0", "1"]);
  });
});
