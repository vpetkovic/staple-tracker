/** What the server answers, as the chapters read it: every figure arrives, and none is made up. */
import { describe, expect, it } from "vitest";
import type { Caveat, ModelRow, WrappedReport as Answer } from "@/lib/analytics-api";
import { adaptWrapped } from "./adapt";
import { buildChapters, SHOW_ALL, toMarkdown, type Chapter } from "./chapters";
import { posterFacts } from "./poster";

const HUB = [{ slug: "api", prefix: "API" }, { slug: "web", prefix: "WEB" }, { slug: "docs", prefix: "DOC" }];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const lens = (name: "measured" | "planned", multiple: number | null, over: object = {}) => ({ lens: name, valueHours: 100, value: 9000, totalCost: 3000, returnOnTotalCost: multiple, director: { hours: 10, hourlyRate: 100, cost: 1000 }, ...over });
const model = (name: string | null, agentHours: number, attempts = 10): ModelRow => ({ model: name, harness: "codex", attempts, completed: attempts - 1, agentHours });

/** A whole answer for a year in progress. The parts of the wire nothing here reads are left out. */
function answer(over: Partial<Record<keyof Answer, unknown>> = {}): Answer {
  return {
    year: 2026,
    edition: "overall",
    complete: false,
    availableYears: [2026, 2025],
    scope: { kind: "hub", workspaces: HUB.map((row) => ({ ...row, available: true })) },
    definitions: { attemptCapHours: 8, fteHoursPerWeek: 40, fteHoursPerDay: 8, sprintGapDays: 2, sprintMinDone: 5, importWindowSeconds: 60 },
    period: { from: "2026-01-01", to: "2026-12-26", tz: "America/New_York", days: 360, inProgress: true },
    delivery: { done: 90, created: 120, cancelled: 2, byKind: { task: 60, bug: 20, epic: 4, probe: 6 }, byPriority: { medium: 50, high: 30, critical: 10 }, epicsDone: 4, bugsFixed: 20, daysWithDone: 70, bestDay: { date: "2026-11-17", done: 9 }, openNow: {} },
    capacity: { agentHours: 200, orchestrationHours: 30, attempts: 150, attemptsCapped: 3, agents: 12, activeDays: 88, peakConcurrency: { count: 15, at: "2026-11-18T03:40:00.000Z" }, byModel: [model("claude-opus-5-5", 80), model("opus-5.6", 20), model("gpt-6.1-sol", 60), model(null, 40)] },
    comparison: { previousYear: 2025, from: "2025-01-01", to: "2025-12-26", hasPriorActivity: true, deltas: { done: 50, epicsDone: 1, bugsFixed: 5, agentHours: 120.5, medianCycleHours: null, activeDays: 30 } },
    months: MONTHS.map((label, index) => ({ month: String(index + 1).padStart(2, "0"), label, done: index, created: 0, agentHours: index * 2, peakConcurrency: 1, byWorkspace: {}, topModel: null, previousDone: 11 - index })),
    dailyDone: Array.from({ length: 360 }, (_, index) => index % 3),
    streaks: { longestShippingDays: 12, longestShippingSpan: { from: "2026-03-01", to: "2026-03-12" }, longestActiveAgentDays: 20, longestActiveAgentSpan: null, quietestGapDays: 4, quietestGapSpan: null },
    records: {
      fastestTicket: { workspace: "api", identifier: "API-7", title: "Rename a field", completedOn: "2026-02-01", cycleHours: 0 },
      marathonTicket: { workspace: "web", identifier: "WEB-3", title: "Rebuild the board", completedOn: "2026-06-01", agentHours: 31.4, attempts: 6 },
    },
    workspaces: [
      { slug: "web", prefix: "WEB", done: 30, epicsDone: 1, agentHours: 50 },
      { slug: "api", prefix: "API", done: 60, epicsDone: 3, agentHours: 150 },
      { slug: "docs", prefix: "DOC", done: 0, epicsDone: 0, agentHours: 0 },
    ],
    epics: [
      { workspace: "api", identifier: "API-1", title: "Search", descendantsDone: 9, completedOn: "2026-05-01", agentHours: 12 },
      { workspace: "web", identifier: "WEB-1", title: "The board", descendantsDone: 14, completedOn: "2026-07-01", agentHours: 40 },
      { workspace: "api", identifier: "API-2", title: "Still open", descendantsDone: 5, completedOn: null, agentHours: 99 },
      { workspace: "api", identifier: "API-3", title: "Closed last year", descendantsDone: 5, completedOn: "2025-12-30", agentHours: 99 },
    ],
    milestones: { completed: 2, criteriaVerified: 5, items: [
      { workspace: "api", identifier: "API-50", title: "Beta", completedOn: "2026-06-26", targetDate: null, criteriaTotal: 7, criteriaVerified: 5 },
      { workspace: "web", identifier: "WEB-50", title: "No criteria", completedOn: "2026-08-01", targetDate: null, criteriaTotal: 0, criteriaVerified: 0 },
    ] },
    sprints: [{ start: "2026-03-01", end: "2026-03-12", days: 12, done: 40, agentHours: 60, bestDay: { date: "2026-03-04", done: 8 }, features: [], workspaces: ["api"] }],
    peakMoment: { windowStart: "2026-11-18T02:10:00.000Z", windowMinutes: 180, peakMinute: 90 },
    peakLanes: Array.from({ length: 12 }, (_, index) => ({ workspace: index < 8 ? "api" : "web", prefix: "X", agent: "secret-agent", identifier: `X-${index}`, startMinute: 10 * index, endMinute: 100 + index })),
    record: { comments: 300, documents: 80, files: 20, fileBytes: 1, byDocumentKey: [] },
    decisions: { gatesResolved: 9, byResolver: [{ resolver: "someone", count: 9 }] },
    rhythm: { heatmap: Array.from({ length: 7 }, () => new Array<number>(24).fill(1)), night: 0, weekend: 0 },
    reliability: { started: 150, outcomes: { completed: 120, yielded: 10, interrupted: 6, failed: 4, orphaned: 3, open: 7 }, successRate: 0.84 },
    estimates: { planned: { hours: 1, tickets: 1, ofDone: 1 }, pairs: { n: 60, estimateHours: 1, workHours: 1, medianRatio: 0.42, underEstimate: 45 } },
    autopilot: { runs: 5, ticketsLanded: 25, longestRunTickets: 11, longestRunId: "run", longestRunHours: 6.5 },
    ai: {
      workerHours: 170, orchestrationHours: 30, distinctAgents: 12, topModels: [],
      modelShift: [{ month: "01", model: "claude-opus-5-5", agentHours: 60, share: 0.6 }, { month: "01", model: "opus-5.6", agentHours: 10, share: 0.1 }, { month: "01", model: null, agentHours: 40, share: 0.3 }, { month: "09", model: "gpt-6.1-sol", agentHours: 60, share: 0.8 }, { month: "09", model: "opus-5.6", agentHours: 30, share: 0.2 }],
      harnesses: [{ harness: "claude_code", attempts: 90, agentHours: 120 }, { harness: "my_harness", attempts: 10, agentHours: 40 }],
      calibrationBins: [{ label: "<0.25×", count: 10 }, { label: "0.25–0.5×", count: 25 }, { label: "0.5–1×", count: 10 }, { label: "1–1.5×", count: 9 }, { label: "1.5–2×", count: 4 }, { label: "2×+", count: 2 }],
    },
    localUsage: { scope: "this_computer", since: "2026-04-02", totalTokens: 5_000_000_000, requestsCount: 10, inputTokens: 500_000_000, cacheReadTokens: 4_000_000_000, cacheWriteTokens: null, outputTokens: 480_000_000, reasoningTokens: null, cacheHitRate: 0.889, recordedCost: 1234, currency: "EUR", heaviestDay: { date: "2026-11-17", totalTokens: 90_000_000 }, byHarness: [], byModel: [], caveats: [] },
    shareOfHub: null,
    highlights: { equivalents: { workWeeks: 5, fteMonths: 1.15, outputTokenNovels: 4800 }, archetype: { id: "parallel", title: "Conductor", summary: "Multiple attempts ran together.", evidence: "15 simultaneous attempts at peak" } },
    roi: { measured: lens("measured", 3), planned: lens("planned", 6, { value: 18_000 }), currency: "EUR", mode: "solo" },
    caveats: [],
    ...over,
  } as unknown as Answer;
}
const chapterOf = (id: string, over: Parameters<typeof answer>[0] = {}): Chapter | undefined => buildChapters(adaptWrapped(answer(over), HUB), SHOW_ALL).find((chapter) => chapter.id === id);
const AI = { edition: "ai" };
const workspaceScope = { edition: "workspace", scope: { kind: "workspace", workspaces: [{ slug: "web", prefix: "WEB", available: true }] }, workspaces: [{ slug: "web", prefix: "WEB", done: 30, epicsDone: 1, agentHours: 50 }], localUsage: null };

describe("the figures the server added for the review", () => {
  it("draws the calendar from each day's count", () => {
    const visual = chapterOf("streak")!.visual;
    expect(visual.kind === "calendar" && [visual.days.length, visual.days.slice(0, 4), visual.from]).toEqual([360, [0, 1, 2, 0], "2026-01-01"]);
  });

  it("ghosts the months of the year before, and none when it is not on record", () => {
    const visual = chapterOf("volume")!.visual;
    expect(visual.kind === "columns" && [visual.points.map((point) => point.ghost), visual.ghostLabel]).toEqual([[11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0], "2025"]);
    const first = adaptWrapped(answer({ comparison: { ...answer().comparison, hasPriorActivity: false } }), HUB);
    expect(first.before).toBeNull();
    expect(buildChapters(first, SHOW_ALL)[1]!.headline).toContain("2026 is the first year on record.");
  });

  it("takes the year before from the server's differences", () => {
    expect(adaptWrapped(answer(), HUB).before).toEqual({ done: 40, epicsDone: 3, bugsFixed: 15, agentHours: 79.5 });
  });

  it("turns the peak's lanes round the peak, says its time in the report's zone, and counts the lanes not sent", () => {
    const { peak } = adaptWrapped(answer(), HUB);
    expect(peak).toMatchObject({ count: 15, date: "2026-11-17", time: "10:40 pm", windowMinutes: 180 });
    expect(peak!.lanes[1]).toEqual({ workspace: "api", from: -80, to: 11 });
    const chapter = chapterOf("peak")!;
    expect(chapter).toMatchObject({ hero: "15", headline: "Nov 17, 10:40 pm, in at least 2 workspaces at the same moment.", facts: [] });
    expect(chapter.visual.kind === "lanes" && chapter.visual.legend.map((part) => [part.label, part.text])).toEqual([["api", "8"], ["web", "4"], ["Not drawn", "3"]]);
    expect(JSON.stringify(chapter)).not.toContain("secret-agent");
    expect(chapterOf("peak", { capacity: { ...answer().capacity, peakConcurrency: { count: 1, at: "2026-11-18T03:40:00.000Z" } } })).toBeUndefined();
  });

  it("counts a milestone's criteria in full, and copes with one that has none", () => {
    const chapter = chapterOf("milestones")!;
    expect(chapter).toMatchObject({ hero: "5 of 7", headline: "2 milestones reached. 2 criteria had no verified mark this year." });
    expect(chapter.visual.kind === "list" && chapter.visual.rows.map((row) => [row.value, row.checks])).toEqual([["5 of 7", { met: 5, of: 7 }], ["", undefined]]);
    const [, bare] = answer().milestones.items;
    expect(chapterOf("milestones", { milestones: { completed: 1, criteriaVerified: 0, items: [bare] } })).toMatchObject({ hero: "1", unit: "milestone", headline: "1 milestone reached." });
  });

  it("says how long the longest autopilot run took, when that is known", () => {
    expect(chapterOf("autopilot", AI)).toMatchObject({ hero: "25", headline: "They came out of 5 autopilot runs. The longest one landed 11 tickets in 6.5 h.", local: true });
    expect(chapterOf("autopilot", { ...AI, autopilot: { ...answer().autopilot, longestRunHours: null } })!.headline).toMatch(/landed 11 tickets\.$/);
  });

  it("draws the server's own bins for the estimates", () => {
    const chapter = chapterOf("estimates", AI)!;
    expect(chapter.hero).toBe("0.42×");
    expect(chapter.visual.kind === "bars" && chapter.visual.rows.map((row) => row.value)).toEqual([10, 25, 10, 9, 4, 2]);
  });

  it("says since when tokens were recorded, only when that is not the whole year", () => {
    expect(chapterOf("tokens")!.note).toBe("Recorded since Apr 2.");
    expect(chapterOf("tokens", { localUsage: { ...answer().localUsage, since: "2026-01-01" } })!.note).toBeNull();
  });

  it("ranks a workspace in the hub, and says nothing of a hub of one", () => {
    const share = { doneShare: 1 / 3, agentHoursShare: 0.25, hubDone: 90, hubAgentHours: 200, rank: 2, of: 3 };
    const over = { ...workspaceScope, capacity: { ...answer().capacity, agentHours: 50 }, delivery: { ...answer().delivery, done: 30 }, shareOfHub: share };
    const chapter = chapterOf("share", over)!;
    expect(chapter.hero).toBe("25%");
    expect(chapter.facts).toContainEqual({ label: "Rank by hours", value: "2 of 3" });
    expect(chapter.visual.kind === "splits" && chapter.visual.splits.map((split) => split.parts.map((part) => part.text))).toEqual([["50 h", "150 h"], ["30", "60"]]);
    const alone = adaptWrapped(answer({ ...over, shareOfHub: { ...share, rank: 1, of: 1 } }), HUB);
    expect([alone.share, alone.returns!.prorated]).toEqual([null, false]);
  });

  it("counts the gates decided and claims no more than that", () => {
    const chapter = chapterOf("record")!;
    expect(chapter.visual.kind === "receipt" && chapter.visual.lines.at(-1)).toEqual({ label: "Approval gates decided", value: "9" });
    expect(JSON.stringify(chapter)).not.toMatch(/sent back|approved|someone/i);
  });

  it("uses the server's type and its count of novels", () => {
    expect(chapterOf("archetype", AI)).toMatchObject({ hero: "Conductor", headline: "Multiple attempts ran together. 15 simultaneous attempts at peak." });
    expect(chapterOf("receipt", AI)).toMatchObject({ hero: "4,800", unit: "novels written" });
  });
});

describe("the rest of the answer", () => {
  it("is never called a sample", () => {
    const report = adaptWrapped(answer(), HUB);
    expect(report.sample).toBe(false);
    expect(toMarkdown(report, buildChapters(report, SHOW_ALL), SHOW_ALL)).not.toContain("Sample");
  });

  it("writes every amount in the currency it was recorded in", () => {
    const text = JSON.stringify(buildChapters(adaptWrapped(answer(), HUB), SHOW_ALL));
    expect(text).toContain("€3,000");
    expect(text).toContain("€18K");
    expect(text).toContain("€1,234");
    expect(text).not.toContain("$");
    expect(JSON.stringify(chapterOf("return", { roi: { ...answer().roi!, currency: "CHF" } }))).toContain("CHF 3,000");
  });

  it("lists only the epics closed inside the year, and only the workspaces with something in them", () => {
    const report = adaptWrapped(answer(), HUB);
    expect(report.epics.map((epic) => epic.ref)).toEqual(["WEB-1", "API-1"]);
    expect(report.workspaces.map((row) => row.slug)).toEqual(["api", "web"]);
  });

  it("groups models into families, keeps unlogged hours apart, and folds a long tail", () => {
    const { fleet } = adaptWrapped(answer(AI), HUB);
    expect(fleet!.models.map((row) => [row.label, row.agentHours, row.months[0], row.months[8]])).toEqual([["Claude Opus", 100, 70, 30], ["Codex (GPT)", 60, 0, 60]]);
    expect([fleet!.unloggedHours, fleet!.unloggedMonths[0]]).toEqual([40, 40]);
    expect(fleet!.harnesses.map((row) => row.label)).toEqual(["Claude Code", "My harness"]);
    const many = adaptWrapped(answer({ ...AI, capacity: { ...answer().capacity, byModel: Array.from({ length: 9 }, (_, index) => model(`local-${index}`, 9 - index)) }, ai: { ...answer().ai, modelShift: [] } }), HUB).fleet!;
    expect([many.modelFamilies, many.models.length, many.models.at(-1)!.label, many.models.at(-1)!.agentHours]).toEqual([9, 6, "Other models", 10]);
  });

  it("names who led which quarter, and survives a year where no attempt logged a model", () => {
    expect(chapterOf("shift", AI)!.headline).toBe("Claude Opus led Q1 with 64% of the hours. Codex (GPT) led Q3 with 67%.");
    const silent = { ...AI, capacity: { ...answer().capacity, byModel: [model(null, 200)] }, ai: { ...answer().ai, modelShift: [{ month: "01", model: null, agentHours: 200, share: 1 }] } };
    expect(chapterOf("models", silent)).toBeUndefined();
    expect(chapterOf("shift", silent)).toBeUndefined();
  });

  it("takes the share that finished from the attempts that ended", () => {
    const chapter = chapterOf("reliability", AI)!;
    expect(chapter).toMatchObject({ hero: "84%", note: "7 attempts had not ended and are not counted." });
    expect(chapter.visual.kind === "splits" && chapter.visual.splits[0]!.parts.map((part) => part.label)).toEqual(["Finished the job", "Handed back", "Interrupted", "Failed", "Session lost"]);
  });

  it("leaves out what the ledger did not record", () => {
    const chapter = chapterOf("tokens")!;
    expect(chapter.visual.kind === "receipt" && chapter.visual.lines.map((line) => line.label)).toEqual(["Read from cache", "Fresh input", "Output"]);
    expect(chapterOf("tokens", { localUsage: null })).toBeUndefined();
    expect(chapterOf("receipt", { ...AI, localUsage: null, highlights: { ...answer().highlights, equivalents: { workWeeks: 5, fteMonths: 1, outputTokenNovels: null } } })).toMatchObject({ unit: "days without sleep", local: false });
  });

  it("carries what limits the figures to the chapter they limit, and names no workspace in it", () => {
    const caveats: Caveat[] = [{ code: "workspace_unavailable", count: 1, of: 3 }, { code: "no_model", count: 40, of: 150 }, { code: "default_cost_model", count: 5, of: 5 }, { code: "local_usage_partial", count: 2, of: 10 }];
    const scope = { kind: "hub", workspaces: [...answer().scope.workspaces, { slug: "phantom", prefix: "PHA", available: false }] };
    const over = { ...AI, caveats, scope };
    expect(chapterOf("cover", over)!.note).toMatch(/^So far: .+\. 1 workspace could not be opened on this computer, so its work is missing/);
    expect(chapterOf("models", over)!.note).toMatch(/^40 of 150 attempts did not log their model/);
    expect(chapterOf("return", over)!.note).toContain("Staple's own starting figures");
    expect(chapterOf("tokens", over)!.note).toContain("2 of 10 requests did not report their tokens.");
    expect(JSON.stringify(buildChapters(adaptWrapped(answer(over), HUB), SHOW_ALL))).not.toContain("phantom");
  });

  it("gives a workspace the page has not listed a place after the ones it has", () => {
    const report = adaptWrapped(answer({ scope: { kind: "hub", workspaces: [{ slug: "new", prefix: "NEW", available: true }] } }), HUB);
    expect(report.hub.map((row) => row.slug)).toEqual(["api", "web", "docs", "new"]);
  });

  it("never prints NaN or Infinity, however little the year holds", () => {
    const zero = { ...answer().delivery, done: 0, created: 0, byKind: {}, byPriority: {}, epicsDone: 0, bugsFixed: 0, daysWithDone: 0, bestDay: null };
    const bare = {
      delivery: zero, workspaces: [], epics: [], sprints: [], milestones: { completed: 0, criteriaVerified: 0, items: [] }, peakMoment: null, peakLanes: [], localUsage: null, roi: null,
      records: { fastestTicket: null, marathonTicket: null }, streaks: { ...answer().streaks, longestShippingDays: 0, longestShippingSpan: null }, rhythm: { heatmap: Array.from({ length: 7 }, () => new Array<number>(24).fill(0)), night: 0, weekend: 0 },
      dailyDone: [0], period: { ...answer().period, to: "2026-01-01", days: 1 },
    };
    for (const over of [{ ...AI, ...bare }, bare, { ...AI, ...bare, reliability: { started: 1, outcomes: { completed: 0, yielded: 0, interrupted: 0, failed: 0, orphaned: 0, open: 1 }, successRate: null } }]) {
      const report = adaptWrapped(answer(over), HUB);
      const text = JSON.stringify([buildChapters(report, SHOW_ALL), posterFacts(report, SHOW_ALL)]);
      expect(text).not.toMatch(/NaN|Infinity|∞|undefined/);
    }
  });
});

it("hides unknown spend even when an older server supplied a numeric return", () => {
  const roi = answer().roi!;
  const unknown = { ...roi, measured: { ...roi.measured, spendStatus: "unknown" } };
  expect(adaptWrapped(answer({ roi: unknown }), HUB).returns).toBeNull();
  expect(chapterOf("return", { roi: unknown })).toBeUndefined();
});
