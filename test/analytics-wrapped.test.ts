import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { readCostModel } from "../src/core/analytics/home.js";
import { readHubLocalUsage } from "../src/core/analytics/local-usage.js";
import type { AnalyticsAttempt, AnalyticsIssue, WorkspaceRows } from "../src/core/analytics/rows.js";
import { readRoi, readWrapped, readWrappedYears, type AnalyticsScope } from "../src/core/analytics/service.js";
import { wrappedReport, wrappedYears } from "../src/core/analytics/wrapped.js";
import { CONSOLIDATED_DDL as hubSchema } from "../src/core/migrations/hub/consolidated.js";
import { CONSOLIDATED_DDL as workspaceSchema } from "../src/core/migrations/workspace/consolidated.js";

const query = { now: "2025-01-01T12:00:00Z", year: 2024, edition: "overall", tz: "UTC" } as const;
const hub = { kind: "hub", workspaces: [{ slug: "a", prefix: "A", available: true }] } as const;
const workspace = { ...hub, kind: "workspace" } as const;

function issue(id: string, date: string, changes: Partial<AnalyticsIssue> = {}): AnalyticsIssue {
  return {
    id, identifier: "A-" + id, title: "Ticket " + id, kind: "task", status: "done", category: "done", priority: "medium",
    parentId: null, labels: [], createdAt: date + "T10:00:00Z", startedAt: date + "T10:00:00Z",
    completedAt: date + "T12:00:00Z", cancelledAt: null, estimatedSeconds: null, ...changes,
  };
}

function attempt(id: string, date: string, changes: Partial<AnalyticsAttempt> = {}): AnalyticsAttempt {
  return {
    id, issueId: id, agent: "builder", role: "worker", harness: "codex", model: "first", startedAt: date + "T10:00:00Z",
    endAt: date + "T12:00:00Z", effortSeconds: 7200, standing: "completed", provenance: "recorded", ...changes,
  };
}

const rows = (issues: AnalyticsIssue[], attempts: AnalyticsAttempt[] = []): WorkspaceRows => ({ slug: "a", prefix: "A", issues, attempts });

describe("Wrapped calendar", () => {
  const ten = Array.from({ length: 10 }, (_, i) => issue(String(i), "2024-11-01"));
  it.each([
    ["2024-12-14", null], ["2024-12-15", "live"], ["2024-12-31", "live"],
    ["2025-01-01", "complete"], ["2025-01-31", "complete"], ["2025-02-01", null],
  ])("checks the promo date on %s", (date, state) => {
    const result = wrappedYears([rows(ten)], hub, { now: date + "T12:00:00Z" });
    expect(result.promo).toEqual(state ? expect.objectContaining({ year: 2024, state, done: 10 }) : null);
  });

  it("requires ten completions or five distinct agent days, using local midnight", () => {
    const q = { now: "2025-02-01T04:59:59Z", tz: "America/New_York" };
    const days = Array.from({ length: 5 }, (_, i) => attempt(String(i), "2024-11-0" + (i + 1)));
    expect(wrappedYears([rows(ten.slice(1), days.slice(1))], hub, q).promo).toBeNull();
    expect(wrappedYears([rows([], days)], hub, q).promo).toMatchObject({ year: 2024, activeDays: 5 });
  });

  it("counts shipping days across local month boundaries and only active workspaces in the promo year", () => {
    const a = rows([...ten, issue("leap", "2024-02-29"), issue("march", "2024-03-01")]);
    const b = { ...rows([issue("next", "2025-01-01", { completedAt: "2025-01-01T01:00Z" })]), slug: "b" };
    const notes = { ...rows([]), slug: "notes", record: { comments: ["2024-03-02"], documents: [], files: [] } };
    const old = { ...rows([issue("old", "2023-12-31")]), slug: "old" };
    const agents = { ...rows([], [attempt("a", "2024-05-01")]), slug: "agents" };
    const data = [a, b, notes, old, agents];
    const local = { ...query, tz: "America/New_York" };
    const report = wrappedReport(data, hub, local);
    const promo = wrappedYears(data, hub, local).promo;
    expect(promo).toMatchObject({ months: [0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 10, 1], streak: 2, workspacesActive: 4 });
    expect(promo?.months).toEqual(report.months.map((m) => m.done));
    expect(promo?.streak).toBe(report.streaks.longestShippingDays);
    expect(report.dailyDone).toHaveLength(366);
    expect(report.dailyDone.slice(58, 62)).toEqual([0, 1, 1, 0]);
    expect(report.dailyDone.at(-1)).toBe(1);
  });

  it("discovers sparse years, ignores future rows and horizons and splits effort at midnight", () => {
    const data = rows([
      issue("h", "2019-02-01", { kind: "milestone", horizon: true }),
      issue("o", "2020-02-01", { status: "backlog", category: "unstarted", completedAt: null }),
      issue("f", "2025-01-02"),
    ], [attempt("x", "2023-12-31", { startedAt: "2023-12-31T23:00Z", endAt: "2024-01-01T01:00Z" })]);
    const result = wrappedYears([data], hub, query);
    expect(result.years.map((row) => row.year)).toEqual([2024, 2023, 2020]);
    expect(result.years[0]).toMatchObject({ complete: true, done: 0, activeDays: 1, agentHours: 1, promoEligible: false });
    expect(wrappedReport([data], hub, query).availableYears).toEqual([2024, 2023, 2020]);
  });

  it("uses the reader's year across New Year and keeps local runs out of replicated activity", () => {
    const at = { ...query, now: "2025-01-01T03:00:00Z", tz: "America/New_York" };
    const data = { ...rows(ten), runs: [{ id: "old", startedAt: "2023-03-01T12:00Z", endedAt: null, landedAt: [] }] };
    expect(wrappedYears([data], hub, at)).toMatchObject({ currentYear: 2024, promo: { year: 2024, state: "live" } });
    const result = wrappedReport([data], hub, at);
    expect(result.availableYears).toEqual([2024]);
    expect(result.comparison.hasPriorActivity).toBe(false);
    expect(result.months.map((m) => m.previousDone)).toEqual(Array(12).fill(null));
    expect(result.complete).toBe(false);
    expect(() => wrappedReport([data], hub, { ...at, year: 2025 })).toThrow(/year/);
  });

  it("compares a full leap year with exactly the preceding calendar year", () => {
    const report = wrappedReport([rows([
      issue("0", "2022-12-31"), issue("1", "2023-01-01"), issue("2", "2023-12-31"),
      issue("3", "2024-12-31", { kind: "epic", startedAt: "2024-12-31T11:00Z" }),
    ], [attempt("3", "2024-12-31")])], hub, query);
    expect(report.period).toEqual({ from: "2024-01-01", to: "2024-12-31", days: 366, tz: "UTC", inProgress: false });
    expect(report.months.map((m) => m.previousDone)).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    expect(report.comparison).toEqual({
      previousYear: 2023, from: "2023-01-01", to: "2023-12-31", hasPriorActivity: true,
      deltas: { done: -1, epicsDone: 1, bugsFixed: 0, agentHours: 2, activeDays: 1, medianCycleHours: -1 },
    });
  });

  it.each([["2024-02-29", "2023-02-28"], ["2024-03-01", "2023-03-01"], ["2025-03-01", "2024-03-01"]])(
    "matches the local month and day on %s", (today, prior) => {
      const report = wrappedReport([rows([issue("1", prior), issue("2", prior.slice(0, 4) + "-03-02")])], hub,
        { ...query, now: today + "T23:00Z", year: Number(today.slice(0, 4)) });
      expect(report.complete).toBe(false);
      expect(report.period).toMatchObject({ to: today, inProgress: true });
      expect(report.comparison).toMatchObject({ to: prior, deltas: { done: -1, medianCycleHours: null } });
      expect(report.dailyDone).toEqual(Array(today === "2024-03-01" ? 61 : 60).fill(0));
      expect(report.months.map((m) => m.previousDone)).toEqual(
        Array.from({ length: 12 }, (_, i) => i + 1 === Number(prior.slice(5, 7)) ? 1 : 0),
      );
      expect(report.months).toHaveLength(12);
      expect(report.months[11]).toMatchObject({ month: "12", done: 0, agentHours: 0, topModel: null });
    },
  );
});

describe("Wrapped records and fleet", () => {
  it("counts internal quiet days, calendar streaks, best burst and busiest slot", () => {
    const dates = ["01", "02", "03", "07", "08", "08", "08", "08", "08", "08"];
    const data = rows(dates.map((day, i) => issue(String(i), "2024-01-" + day)), [
      attempt("1", "2024-01-02"), attempt("2", "2024-01-03"),
    ]);
    const result = wrappedReport([data], hub, query);
    expect(result.streaks).toMatchObject({
      longestShippingDays: 3, longestShippingSpan: { from: "2024-01-01", to: "2024-01-03" },
      longestActiveAgentDays: 2, quietestGapDays: 3, quietestGapSpan: { from: "2024-01-04", to: "2024-01-06" },
    });
    expect(result.records).toMatchObject({
      biggestBurst: { done: 10 }, bestMonth: { month: "01", done: 10 },
      busiestSlot: { weekday: 0, hour: 12, done: 7 }, bestDay: { date: "2024-01-08", done: 6 },
    });
    expect(result.months[0]?.byWorkspace.a).toEqual({ done: 10, agentHours: 4 });
    expect(result.highlights.archetype.evidence).toBe("10 shipped across 5 shipping days");
  });

  it("inflects the number of attempts and days independently", () => {
    const date = "2024-01-01";
    const evidence = (data: WorkspaceRows) => wrappedReport([data], hub, query).highlights.archetype.evidence;
    expect(evidence(rows([issue("1", date)]))).toBe("1 shipped across 1 shipping day");
    expect(evidence(rows([], [attempt("1", date)]))).toBe("1 attempt across 1 active day");
    expect(evidence(rows([], [attempt("1", date), attempt("2", date)]))).toBe("2 attempts across 1 active day");
  });

  it("bins the same positive uncapped lifetime ratios as estimates, with inclusive lower bounds", () => {
    const date = "2024-02-01";
    const effort = [1, 7200, 14400, 28800, 43200, 57600, 86400, 0];
    const issues = effort.map((_, i) => issue(String(i), date, { estimatedSeconds: 28800 }));
    const attempts = effort.map((effortSeconds, i) => attempt(String(i), "2023-12-31", { effortSeconds }));
    issues.push(issue("none", date), issue("zero", date, { estimatedSeconds: 0 }), issue("prior", "2023-12-31", { estimatedSeconds: 1 }));
    attempts.push(attempt("none", date), attempt("zero", date), attempt("prior", "2023-12-31"));
    const report = wrappedReport([rows(issues, attempts)], hub, query);
    expect(report.estimates.pairs.n).toBe(7);
    expect(report.ai.calibrationBins).toEqual([
      { label: "<0.25×", count: 1 }, { label: "0.25–0.5×", count: 1 }, { label: "0.5–1×", count: 1 },
      { label: "1–1.5×", count: 1 }, { label: "1.5–2×", count: 1 }, { label: "2×+", count: 2 },
    ]);
  });

  it("shows the first twelve half-open spans at peak and clips them to the report boundary", () => {
    const date = "2024-01-01";
    const starts = Array.from({ length: 12 }, (_, i) => attempt(String(i), date, {
      startedAt: date + "T00:00:30Z", agent: "worker-" + i,
    }));
    const data = rows([issue("early", date)], [
      ...starts, attempt("early", date, { startedAt: "2023-12-31T23:00Z", endAt: date + "T00:01Z" }),
      attempt("ended", date, { startedAt: date + "T00:00Z", endAt: date + "T00:00:30Z" }),
    ]);
    const result = wrappedReport([data], hub, query);
    expect(result.records.peakConcurrency.count).toBe(13);
    expect(result.peakMoment).toEqual({ windowStart: "2024-01-01T00:00:00.000Z", windowMinutes: 90.5, peakMinute: 0.5 });
    expect(result.peakLanes).toHaveLength(12);
    expect(result.peakLanes[0]).toEqual({ workspace: "a", prefix: "A", agent: "builder", identifier: "A-early", startMinute: 0, endMinute: 1 });
    for (const lane of result.peakLanes.slice(1)) {
      expect(lane).toMatchObject({ agent: expect.stringMatching(/^worker-/), startMinute: 0.5, endMinute: 90.5 });
    }
  });

  it("clips a sub-minute lane at local New Year without rounding it away", () => {
    const data = rows([], [attempt("1", "2025-01-01", {
      startedAt: "2025-01-01T04:59:45Z", endAt: "2025-01-01T05:00:15Z", effortSeconds: 30,
    })]);
    const report = wrappedReport([data], hub, { ...query, tz: "America/New_York" });
    expect(report.peakMoment).toEqual({ windowStart: "2025-01-01T03:29:45.000Z", windowMinutes: 90.25, peakMinute: 90 });
    expect(report.peakLanes).toMatchObject([{ startMinute: 90, endMinute: 90.25 }]);
  });

  it("reports elapsed time for the run with the most landings, ignoring longer low-volume runs", () => {
    const startedAt = "2024-02-01T10:00Z";
    const runs = [
      { id: "slow", startedAt, endedAt: "2024-02-02T11:00Z", landedAt: ["2024-02-01T12:00Z"] },
      { id: "many", startedAt, endedAt: "2024-02-01T11:10Z", landedAt: ["2024-02-01T10:10Z", "2024-02-01T11:00Z"] },
    ];
    const result = wrappedReport([{ ...rows([]), runs }], hub, query);
    expect(result.autopilot).toMatchObject({ longestRunId: "many", longestRunTickets: 2, longestRunHours: 1.17 });
  });

  it("excludes imports from fastest and ranks marathon by capped lifetime effort then attempts", () => {
    const date = "2024-01-01";
    const result = wrappedReport([rows([
      issue("1", date, { completedAt: date + "T10:00Z" }),
      issue("2", date, { completedAt: date + "T10:20Z" }), issue("3", date),
    ], [
      attempt("2", "2023-12-31", { effortSeconds: 20 * 3600 }),
      attempt("3", date, { effortSeconds: 10 * 3600 }), attempt("4", date, { issueId: "3" }),
    ])], hub, query);
    expect(result.records.fastestTicket).toMatchObject({ identifier: "A-2", cycleHours: 0.33 });
    expect(result.records.marathonTicket).toMatchObject({ identifier: "A-3", attempts: 2, agentHours: 12 });
    expect(result.caveats).toContainEqual({ code: "closed_on_import", count: 1, of: 3 });
  });

  it("measures a single workspace against the hub, even with overlapping ticket IDs", () => {
    const a = rows([issue("1", "2024-01-01")], [attempt("1", "2024-01-01")]);
    const b = { ...a, slug: "b", prefix: "B", attempts: [attempt("1", "2024-02-01", { effortSeconds: 3600 })] };
    const report = wrappedReport([a], workspace, { ...query, edition: "workspace" }, { hubRows: [a, b] });
    expect(report.shareOfHub).toEqual({ rank: 1, of: 2, doneShare: 0.5, agentHoursShare: 2 / 3, hubDone: 2, hubAgentHours: 3 });
    expect(wrappedReport([a, b], hub, query).shareOfHub).toBeNull();
  });

  it("keeps the single-workspace share defined even for an empty year", () => {
    const a = rows([]);
    expect(wrappedReport([a], workspace, query, { hubRows: [a] }).shareOfHub).toEqual({
      rank: 1, of: 1, doneShare: null, agentHoursShare: null, hubDone: 0, hubAgentHours: 0,
    });
  });

  it("ranks active workspaces by effort, then completions, then slug", () => {
    const date = "2024-02-01";
    const a = rows([issue("1", date)], [attempt("1", date)]);
    const hubRows = [
      { ...a, slug: "z" }, a, { ...a, slug: "b", issues: [...a.issues, issue("2", date)] },
      { ...a, slug: "c", issues: [], attempts: [...a.attempts, attempt("2", date)] },
      { ...rows([issue("old", "2023-02-01")]), slug: "old" },
      { ...rows([]), slug: "notes", record: { comments: [date], documents: [], files: [] } },
    ];
    expect(wrappedReport([a], workspace, query, { hubRows }).shareOfHub).toMatchObject({ rank: 3, of: 5 });
  });

  it("splits model hours across months, counts agents and separates worker and orchestrator time", () => {
    const data = rows([], [
      attempt("1", "2024-01-31", { startedAt: "2024-01-31T23:00Z", endAt: "2024-02-01T01:00Z" }),
      attempt("2", "2024-02-01", { startedAt: "2024-02-01T00:00Z", endAt: "2024-02-01T02:00Z",
        agent: "lead", role: "orchestrator", model: "second" }),
    ]);
    const report = wrappedReport([data], hub, { ...query, edition: "ai" });
    expect(report.ai).toMatchObject({ workerHours: 2, orchestrationHours: 2, distinctAgents: 2,
      harnesses: [{ harness: "codex", attempts: 2, agentHours: 4 }] });
    expect(report.ai.modelShift).toContainEqual({ month: "02", model: "second", agentHours: 2, share: 2 / 3 });
    expect(report.months[1]).toMatchObject({ agentHours: 3, topModel: "second", peakConcurrency: 2 });
    expect(report.records.peakConcurrency).toEqual({ count: 2, at: "2024-02-01T00:00:00.000Z" });
    expect(report.peakMoment).toEqual({ windowStart: "2024-01-31T22:30:00.000Z", windowMinutes: 180, peakMinute: 90 });
    expect(report.peakLanes).toMatchObject([
      { agent: "builder", startMinute: 30, endMinute: 150 }, { agent: "lead", startMinute: 90, endMinute: 180 },
    ]);
    expect(report.highlights.equivalents).toEqual({ workWeeks: 0.1, fteMonths: 0.02, outputTokenNovels: null });
  });

  it("keeps missing measurements unknown and flags empty or incomplete scopes", () => {
    const result = wrappedReport([], { ...hub, workspaces: [{ slug: "missing", prefix: "M", available: false }] }, query);
    expect(result.caveats.map((c) => c.code)).toEqual(expect.arrayContaining(["workspace_unavailable", "no_activity"]));
    expect(result.comparison.hasPriorActivity).toBe(false);
    expect(result.records).toMatchObject({ fastestTicket: null, marathonTicket: null, bestMonth: null, busiestSlot: null });
    expect(result.highlights.archetype.id).toBe("empty");
    expect(result.peakMoment).toBeNull();
    expect(result.peakLanes).toEqual([]);
    expect(result.autopilot.longestRunHours).toBeNull();
    expect(result.localUsage).toBeNull();
    expect(result.roi).toBeNull();
    const partial = wrappedReport([rows([], [attempt("1", "2024-01-01", { model: null })])], hub, query);
    expect(partial.caveats).toContainEqual({ code: "no_model", count: 1, of: 1 });
    expect(partial.months[0]?.topModel).toBeNull();
  });
});

const databases: DatabaseSync[] = [];
function fixture(schema: string) {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec(schema);
  return db;
}
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

describe("Wrapped SQLite readers", () => {
  const window = { from: "2024-01-01", to: "2024-12-31", tz: "America/New_York" };
  it("reads completed milestones, marks, recorded landings and gate decisions in their own calendar windows", () => {
    const db = fixture(workspaceSchema);
    db.exec(`
      INSERT INTO workspace_statuses VALUES ('done','Done','done',0,1);
      INSERT INTO issues (id,identifier,title,normalized_title,status,kind,created_at,updated_at,completed_at,plan_rank)
        VALUES ('m','A-1','Release','release','done','milestone','2023-12-01','2024-01-01','2024-01-01',NULL),
               ('h','A-2','Plan','plan','done','milestone','2024-01-01','2024-01-01','2024-01-01',1),
               ('t','A-3','Ship','ship','done','task','2024-01-01','2024-01-02','2024-01-02',NULL);
      INSERT INTO milestone_meta (issue_id,target_date,updated_at) VALUES ('m','2024-02-01','2024-01-01');
      INSERT INTO milestone_criterion_marks (milestone_id,position,criterion,verdict,marked_by,marked_at)
        VALUES ('m',1,'a','met','tester','2024-01-01'),('m',2,'b','unmet','tester','2024-01-01'),
               ('m',3,'c','met','tester','2023-12-01'),('h',1,'d','met','tester','2024-01-01');
      UPDATE issues SET gate_resolved_at='2024-06-10', gate_resolved_by='reviewer' WHERE id='t';
      UPDATE issues SET gate_resolved_at='2023-06-10', gate_resolved_by='other' WHERE id='m';
      INSERT INTO runs (id,actor,scope_kind,scope_key,state,started_at,updated_at)
        VALUES ('run','agent','queue','queue','ended','2024-01-01','2025-01-01');
      INSERT INTO run_tickets (run_id,seq,issue_id,identifier,taken_at,outcome,recorded_at)
        VALUES ('run',1,'t','A-3','2024-01-01','done','2024-01-02'),
               ('run',2,'x','A-4','2024-01-02','failed','2024-01-03'),
               ('run',3,'y','A-5','2024-12-31','done','2025-01-01');
    `);
    const scope: AnalyticsScope = { ...hub, refs: hub.workspaces, sources: [{ ...hub.workspaces[0], db }] };
    expect(readWrappedYears(scope, query).years[0]).toMatchObject({ year: 2024, done: 1 });
    const model = readCostModel([], null);
    const result = readWrapped({ scope, hub: scope, query, model });
    expect(result.milestones).toMatchObject({ completed: 1, criteriaVerified: 1, items: [{ identifier: "A-1", targetDate: "2024-02-01", criteriaVerified: 1, criteriaTotal: 3 }] });
    expect(result.autopilot).toEqual({ runs: 1, ticketsLanded: 1, longestRunTickets: 1, longestRunId: "run", longestRunHours: 8784 });
    expect(result.decisions).toEqual({ gatesResolved: 1, byResolver: [{ resolver: "reviewer", count: 1 }] });
    expect(result.roi).toMatchObject({ mode: model.model.scenario.mode, currency: model.model.scenario.currency, measured: { lens: "measured" } });
    expect(result.caveats.some((c) => c.code === "default_cost_model")).toBe(true);
  });

  it("prices the scoped year with the same prorated costs as ROI and reports missing hub coverage", () => {
    function source(slug: string) {
      const db = fixture(workspaceSchema);
      db.exec(`
        INSERT INTO workspace_statuses VALUES ('done','Done','done',0,1);
        INSERT INTO issues (id,identifier,title,normalized_title,status,created_at,updated_at,completed_at,estimated_seconds)
          VALUES ('1','A-1','Ship','ship','done','2024-01-01','2024-01-02','2024-01-02',3600);
      `);
      return { slug, prefix: slug.toUpperCase(), db };
    }
    const a = source("a");
    const b = source("b");
    const refs = [a, b].map(({ slug, prefix }) => ({ slug, prefix, available: true }));
    const all: AnalyticsScope = { kind: "hub", sources: [a, b], refs: [...refs, { slug: "missing", prefix: "M", available: false }] };
    const scope: AnalyticsScope = { kind: "workspace", sources: [a], refs: refs.slice(0, 1) };
    const model = readCostModel([], null);
    const result = readWrapped({ scope, hub: all, query: { ...query, edition: "workspace" }, model });
    const roi = readRoi({ scope, hub: all, query: { ...query, from: "2024-01-01", to: "2024-12-31" }, model });
    expect(result.roi?.expenditure).toEqual(roi.expenditure);
    const unknown = readWrapped({ scope, hub: all, query, model: { ...model, model: {
      ...model.model, scenario: { ...model.model.scenario, mode: "company" },
      company: { ...model.model.company, director: { ...model.model.company.director, monthlyHours: { "2024-01": 10 } } },
    } } });
    expect(unknown.roi?.planned.totalCost).toBeGreaterThan(0);
    expect(unknown.roi?.planned).toMatchObject({ spendStatus: "unknown", returnOnTotalCost: null, roiPercent: null });
    expect(result.roi?.planned).toEqual(roi.planned);
    expect(result.roi?.measured).toEqual(roi.measured);
    expect(result.shareOfHub).toEqual({ rank: 1, of: 2, doneShare: 0.5, agentHoursShare: null, hubDone: 2, hubAgentHours: 0 });
    expect(result.caveats).toContainEqual({ code: "hub_incomplete", count: 1, of: 3 });
  });

  it("groups local tokens by local day, model and harness and never adds a session snapshot to the same requests", () => {
    const db = fixture(hubSchema);
    db.exec(`
      INSERT INTO usage_requests (request_key,harness,session_ref,observed_at,model,input_tokens,cache_read_tokens,
        cache_write_tokens,output_tokens,reasoning_tokens,total_tokens,source,cost_amount,cost_currency,cost_provenance)
        VALUES ('1','a','s','2024-01-01T04:59:59.999Z','old',1,0,0,0,0,1,'host',4,'USD','reported'),
               ('2','a','s','2024-01-01T05:00:00.000Z','m',30,60,10,20,5,120,'host',1,'USD','reported'),
               ('3','b','t','2025-01-01T04:59:59.999Z','n',0,0,0,100000,0,100000,'host',2,'USD','reported'),
               ('4','b','t','2025-01-01T05:00:00.000Z','n',1,0,0,0,0,1,'host',8,'USD','reported');
      INSERT INTO usage_session_costs VALUES ('a','s','host','USD','2024-01-02T00:00:00Z',3,'reported'),
                                            ('a','x','host','USD','2023-01-01T00:00:00Z',20,'reported');
    `);
    const usage = readHubLocalUsage(db, window);
    expect(usage).toMatchObject({
      scope: "this_computer", since: "2024-01-01", requestsCount: 2, totalTokens: 100120, inputTokens: 30, outputTokens: 100020,
      cacheReadTokens: 60, cacheWriteTokens: 10, reasoningTokens: 5, cacheHitRate: 0.6, recordedCost: 5, currency: "USD",
      heaviestDay: { date: "2024-12-31", totalTokens: 100000 },
      byHarness: [{ harness: "b", totalTokens: 100000 }, { harness: "a", totalTokens: 120 }],
      byModel: [{ model: "n", totalTokens: 100000 }, { model: "m", totalTokens: 120 }],
    });
    const scope: AnalyticsScope = { kind: "hub", sources: [], refs: [] };
    const result = readWrapped({ scope, hub: scope, query: { ...query, tz: window.tz, edition: "ai" }, hubDb: db });
    expect(result.localUsage).toEqual(usage);
    expect(result.caveats).toContainEqual({ code: "local_cost_session_snapshot", count: 1, of: null });
    expect(result.highlights.equivalents.outputTokenNovels).toBe(1);
    expect(wrappedReport([], workspace, { ...query, edition: "workspace" }, { localUsage: usage }).localUsage).toBeNull();
  });

  it("uses an earlier local session cost even when the same session has later requests", () => {
    const db = fixture(hubSchema);
    db.exec(`
      INSERT INTO usage_session_costs VALUES ('a','s','host','USD','2024-02-01T03:00:00Z',2,'reported');
      INSERT INTO usage_requests (request_key,harness,session_ref,observed_at,total_tokens,source)
        VALUES ('1','a','s','2024-02-03T12:00Z',10,'host');
    `);
    expect(readHubLocalUsage(db, window)).toMatchObject({ since: "2024-01-31", requestsCount: 1, recordedCost: 2 });
  });

  it("reconciles overlapping sources before grouping, preserving unknowns and real zeroes", () => {
    const db = fixture(hubSchema);
    db.exec(`INSERT INTO usage_requests (request_key,harness,session_ref,observed_at,model,total_tokens,output_tokens,source)
      VALUES ('1','a','s','2024-03-01T12:00Z','first',10,0,'host'),
             ('2','a','s','2024-03-02T12:00Z','also',10,0,'acp'),
             ('3','b','s','2024-03-03T12:00Z',NULL,NULL,0,'acp')`);
    const usage = readHubLocalUsage(db, window);
    expect(usage).toMatchObject({
      totalTokens: 10, requestsCount: 2, outputTokens: 0, inputTokens: null, cacheHitRate: null,
      byModel: [{ model: "first", totalTokens: 10 }, { model: null, totalTokens: null }],
      caveats: [{ code: "local_usage_partial", count: 1, of: 2 }],
    });
  });

  it("returns null for an old or empty ledger and does not combine currencies or invent token measurements", () => {
    const db = fixture("");
    expect(readHubLocalUsage(db, window)).toBeNull();
    db.exec(hubSchema);
    expect(readHubLocalUsage(db, window)).toBeNull();
    db.exec(`INSERT INTO usage_session_costs VALUES
      ('a','s','host','USD','2024-06-01T00:00:00Z',2,'reported'), ('b','t','host','EUR','2024-05-01T00:00:00Z',3,'model_priced')`);
    expect(readHubLocalUsage(db, window)).toMatchObject({
      since: "2024-04-30", recordedCost: null, currency: null, totalTokens: null, requestsCount: 0,
      caveats: expect.arrayContaining([
        { code: "local_cost_mixed_currencies", count: 2, of: null },
        { code: "local_cost_session_snapshot", count: 2, of: null },
        { code: "local_cost_estimated", count: 1, of: null },
      ]),
    });
  });
});
