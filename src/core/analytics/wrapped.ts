/** Calendar-year analytics. All instants, rows and optional local measurements come from the caller. */
import { StapleError } from "../types.js";
import type {
  AnalyticsReport, Caveat, RoiResponse, WrappedEdition, WrappedLocalUsage, WrappedMilestoneRow, WrappedModelShiftPoint,
  WrappedMonth, WrappedReport, WrappedYearsResponse, WrappedYearSummary,
} from "./contract.js";
import { eachDate, isDateKey, nextDate, Zone } from "./local-time.js";
import {
  ANALYTICS_DEFINITIONS, attemptsFor, attemptTiming, cappedWithin, computeWindow, indexScope, round2, seriesOf, windowOf, type AnalyticsQuery,
} from "./metrics.js";
import type { WorkspaceRows } from "./rows.js";

type ScopeInfo = AnalyticsReport["scope"];
type Scope = ReturnType<typeof indexScope>;
type Window = ReturnType<typeof windowOf>;
type AttemptTiming = ReturnType<typeof attemptTiming>;
type Figures = ReturnType<typeof computeWindow>;

export type WrappedYearsQuery = Pick<AnalyticsQuery, "now" | "tz">;
export interface WrappedQuery extends WrappedYearsQuery {
  readonly year: number;
  readonly edition: WrappedEdition;
  readonly rules?: AnalyticsQuery["rules"];
}

export interface WrappedExtras {
  readonly hubRows?: readonly WorkspaceRows[];
  readonly hubRefs?: ScopeInfo["workspaces"];
  readonly localUsage?: WrappedLocalUsage | null;
  readonly roi?: Pick<RoiResponse, "model" | "measured" | "planned" | "caveats">;
}

const yearOf = (day: string) => Number(day.slice(0, 4));
const start = (year: number) => year + "-01-01";
const end = (year: number, today: string) => year === yearOf(today) ? today : year + "-12-31";

export function wrappedPeriod(query: WrappedQuery) {
  const zone = Zone.of(query.tz);
  const today = zone.dateOf(query.now);
  const year = query.year;
  if (!Number.isInteger(year) || year < 1001 || year > yearOf(today)) {
    throw new StapleError("validation", `year takes a calendar year from 1001 through ${yearOf(today)}.`);
  }
  const to = end(year, today);
  const previous = (year - 1) + to.slice(4);
  return {
    zone, today, from: start(year), to, previousFrom: start(year - 1),
    previousTo: isDateKey(previous) ? previous : (year - 1) + "-02-28",
  };
}

/** Sparse activity index. Do not generate years between unrelated events, or let
 * machine-local usage and autopilot runs change the calendar on another device. */
function activityOf(rows: readonly WorkspaceRows[], attempts: readonly AttemptTiming[], zone: Zone, today: string) {
  const days = new Set<string>();
  const active = new Set<string>();
  const done = new Map<number, number>();
  function see(instant: string | null) {
    if (!instant) return;
    const day = zone.dateOf(instant);
    if (day > today) return;
    days.add(day);
    return yearOf(day);
  }
  for (const ws of rows) {
    for (const issue of ws.issues) {
      if (issue.horizon) continue;
      see(issue.createdAt);
      see(issue.cancelledAt);
      const year = see(issue.completedAt);
      if (year && issue.category === "done" && issue.kind !== "milestone") done.set(year, (done.get(year) ?? 0) + 1);
    }
    ws.record?.comments.forEach(see);
    ws.record?.documents.forEach((doc) => see(doc.createdAt));
    ws.record?.files.forEach((file) => see(file.createdAt));
    ws.gates?.forEach((gate) => see(gate.resolvedAt));
    ws.milestones?.forEach((m) => {
      see(m.completedAt);
      m.verifiedAt.forEach(see);
    });
  }
  for (const attempt of attempts) {
    const first = zone.dateOf(attempt.startMs);
    const last = zone.dateOf(Math.max(attempt.startMs, attempt.endMs - 1));
    for (const day of eachDate(first, last > today ? today : last)) {
      active.add(day);
      days.add(day);
    }
  }
  const years = [...new Set([...days].map(yearOf))].sort((a, b) => b - a);
  return { years, days, active, done };
}

function secondsIn(attempts: readonly AttemptTiming[], from: number, to: number) {
  return attempts.reduce((sum, attempt) => sum + cappedWithin(attempt, from, to), 0);
}

export function wrappedYears(rows: readonly WorkspaceRows[], scopeInfo: ScopeInfo, query: WrappedYearsQuery): WrappedYearsResponse {
  const zone = Zone.of(query.tz);
  const today = zone.dateOf(query.now);
  const currentYear = yearOf(today);
  const attempts = rows.flatMap((ws) => ws.attempts.map(attemptTiming));
  const activity = activityOf(rows, attempts, zone, today);
  const years = activity.years.map((year): WrappedYearSummary => {
    const from = start(year);
    const to = end(year, today);
    const done = activity.done.get(year) ?? 0;
    const activeDays = [...activity.active].filter((day) => yearOf(day) === year).length;
    const seconds = secondsIn(attempts, zone.startOf(from), zone.startOf(nextDate(to)));
    return { year, complete: year < currentYear, from, to, done, activeDays, agentHours: round2(seconds / 3600), promoEligible: done >= 10 || activeDays >= 5 };
  });
  const md = today.slice(5);
  const target = md >= "12-15" ? currentYear : md <= "01-31" ? currentYear - 1 : null;
  const promo = years.find((row) => row.year === target && row.promoEligible);
  return {
    asOf: query.now, scope: scopeInfo, currentYear, years,
    promo: promo ? { ...promo, state: promo.complete ? "complete" : "live" } : null,
  };
}

function streaks(window: Window, figures: Figures): WrappedReport["streaks"] {
  const shipping = figures.daily.map((day) => day.done > 0);
  const active = figures.daily.map((day) => day.ranBy.size > 0);
  function longest(matches: boolean[]) {
    let length = 0;
    let best = 0;
    let span = null;
    for (const [i, match] of matches.entries()) {
      length = match ? length + 1 : 0;
      if (length > best) {
        best = length;
        span = { from: window.days[i - best + 1]!, to: window.days[i]! };
      }
    }
    return { days: best, span };
  }
  const first = shipping.indexOf(true);
  const last = shipping.lastIndexOf(true);
  const gap = longest(shipping.map((shipped, i) => !shipped && i > first && i < last));
  const agent = longest(active);
  const shipped = longest(shipping);
  return {
    longestShippingDays: shipped.days, longestShippingSpan: shipped.span,
    longestActiveAgentDays: agent.days, longestActiveAgentSpan: agent.span,
    quietestGapDays: gap.days, quietestGapSpan: gap.span,
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fleet(window: Window, figures: Figures): Pick<WrappedReport, "months" | "ai"> {
  const { capacity } = figures.report;
  const series = seriesOf(window, figures.daily, "month");
  const modelShift: WrappedModelShiftPoint[] = [];
  const months = MONTHS.map((label, index): WrappedMonth => {
    const month = String(index + 1).padStart(2, "0");
    const point = series[index];
    if (!point) return { month, label, done: 0, created: 0, agentHours: 0, peakConcurrency: 0, byWorkspace: {}, topModel: null };
    const from = window.edges[window.days.indexOf(point.start)]!;
    const to = window.edges[window.days.indexOf(point.end) + 1]!;
    const models = new Map<string | null, number>();
    let total = 0;
    for (const attempt of figures.running) {
      const seconds = cappedWithin(attempt, from, to);
      if (!seconds) continue;
      total += seconds;
      models.set(attempt.model, (models.get(attempt.model) ?? 0) + seconds);
    }
    const ranked = [...models].sort(([a, x], [b, y]) => y - x || String(a).localeCompare(String(b)));
    for (const [model, seconds] of ranked) modelShift.push({ month, model, agentHours: round2(seconds / 3600), share: seconds / total });
    const { done, created, agentHours, peakConcurrency, byWorkspace } = point;
    return { month, label, done, created, agentHours, peakConcurrency, byWorkspace, topModel: ranked.find(([model]) => model !== null)?.[0] ?? null };
  });

  let workerSeconds = 0;
  const harnesses = new Map<string, { attempts: number; seconds: number }>();
  for (const attempt of figures.running) {
    const seconds = cappedWithin(attempt, window.startMs, window.endMs);
    if (attempt.role !== "orchestrator") workerSeconds += seconds;
    if (attempt.harness === null) continue;
    const group = harnesses.get(attempt.harness) ?? { attempts: 0, seconds: 0 };
    group.attempts++;
    group.seconds += seconds;
    harnesses.set(attempt.harness, group);
  }
  return {
    months,
    ai: {
      workerHours: round2(workerSeconds / 3600), orchestrationHours: capacity.orchestrationHours,
      modelShift, distinctAgents: capacity.agents,
      topModels: capacity.byModel.filter((m) => m.model !== null).sort((a, b) => b.agentHours - a.agentHours || b.attempts - a.attempts),
      harnesses: [...harnesses].map(([harness, row]) => ({ harness, attempts: row.attempts, agentHours: round2(row.seconds / 3600) }))
        .sort((a, b) => b.agentHours - a.agentHours || b.attempts - a.attempts || a.harness.localeCompare(b.harness)),
    },
  };
}

function records(scope: Scope, zone: Zone, figures: Figures, months: readonly WrappedMonth[]): WrappedReport["records"] {
  const { delivery, sprints, capacity, rhythm } = figures.report;
  let busiestSlot: WrappedReport["records"]["busiestSlot"] = null;
  for (const [weekday, hours] of rhythm.heatmap.entries()) {
    for (const [hour, done] of hours.entries()) {
      if (done > (busiestSlot?.done ?? 0)) busiestSlot = { weekday, hour, done };
    }
  }
  let fastestTicket: WrappedReport["records"]["fastestTicket"] = null;
  let marathonTicket: WrappedReport["records"]["marathonTicket"] = null;
  let shortest = Infinity;
  let longest = 0;
  for (const issue of figures.settled) {
    const { workspace, identifier, title } = issue;
    const ticket = { workspace, identifier, title, completedOn: zone.dateOf(issue.completedAt!) };
    if (issue.startedAt) {
      const cycle = Date.parse(issue.completedAt!) - Date.parse(issue.startedAt);
      if (cycle >= 0 && cycle < shortest) {
        shortest = cycle;
        fastestTicket = { ...ticket, cycleHours: round2(cycle / 3_600_000) };
      }
    }
    const attempts = attemptsFor(scope, issue);
    const seconds = attempts.reduce((sum, attempt) => sum + attempt.cappedSeconds, 0);
    if (seconds > longest || (seconds === longest && marathonTicket && attempts.length > marathonTicket.attempts)) {
      longest = seconds;
      marathonTicket = { ...ticket, agentHours: round2(seconds / 3600), attempts: attempts.length };
    }
  }
  const shipping = months.filter((m) => m.done > 0);
  return {
    bestMonth: shipping.reduce<WrappedMonth | null>((best, m) => !best || m.done > best.done ? m : best, null),
    quietestActiveMonth: shipping.reduce<WrappedMonth | null>((least, m) => !least || m.done < least.done ? m : least, null),
    bestDay: delivery.bestDay, biggestBurst: [...sprints].sort((a, b) => b.done - a.done)[0] ?? null,
    fastestTicket, marathonTicket, peakConcurrency: capacity.peakConcurrency, busiestSlot,
  };
}

function outcomes(rows: readonly WorkspaceRows[], window: Window, zone: Zone): Pick<WrappedReport, "milestones" | "autopilot" | "decisions"> {
  const inside = (instant: string) => {
    const at = Date.parse(instant);
    return at >= window.startMs && at < window.endMs;
  };
  const items: WrappedMilestoneRow[] = [];
  let criteriaVerified = 0;
  const resolvers = new Map<string, number>();
  let gatesResolved = 0;
  let runs = 0;
  let ticketsLanded = 0;
  let longestRunTickets = 0;
  let longestRunId: string | null = null;
  for (const ws of rows) {
    for (const milestone of ws.milestones ?? []) {
      const verified = milestone.verifiedAt.filter(inside).length;
      criteriaVerified += verified;
      const { completedAt, identifier, targetDate, title } = milestone;
      if (completedAt && inside(completedAt)) {
        items.push({ workspace: ws.slug, identifier, title, targetDate, completedOn: zone.dateOf(completedAt), criteriaVerified: verified });
      }
    }
    for (const gate of ws.gates ?? []) {
      if (!inside(gate.resolvedAt)) continue;
      gatesResolved++;
      const resolver = gate.resolver ?? "unknown";
      resolvers.set(resolver, (resolvers.get(resolver) ?? 0) + 1);
    }
    for (const run of ws.runs ?? []) {
      const landed = run.landedAt.filter(inside).length;
      if (inside(run.startedAt) || landed > 0) runs++;
      ticketsLanded += landed;
      if (landed > longestRunTickets) {
        longestRunTickets = landed;
        longestRunId = run.id;
      }
    }
  }
  items.sort((a, b) => a.completedOn.localeCompare(b.completedOn) || a.identifier.localeCompare(b.identifier));
  const byResolver = [...resolvers].map(([resolver, count]) => ({ resolver, count }))
    .sort((a, b) => b.count - a.count || a.resolver.localeCompare(b.resolver));
  return {
    milestones: { completed: items.length, criteriaVerified, items },
    autopilot: { runs, ticketsLanded, longestRunTickets, longestRunId },
    decisions: { gatesResolved, byResolver },
  };
}

function archetype(figures: Figures, edition: WrappedEdition): WrappedReport["highlights"]["archetype"] {
  const { capacity, rhythm, headline, delivery } = figures.report;
  const { peakConcurrency, done } = headline;
  if (peakConcurrency >= 2 && (edition === "ai" || peakConcurrency >= 4)) {
    return { id: "parallel", title: "Conductor", summary: "Multiple attempts ran together.", evidence: `${peakConcurrency} simultaneous attempts at peak` };
  }
  if (done > 0 && rhythm.night * 2 >= done) {
    return { id: "night", title: "Night owl", summary: "At least half of your tickets shipped at night.", evidence: `${rhythm.night} of ${done} shipped between 22:00 and 06:00` };
  }
  if (done > 0) {
    return { id: "shipper", title: "Shipper", summary: "You finished tickets this year.", evidence: `${done} shipped across ${delivery.daysWithDone} shipping days` };
  }
  if (capacity.attempts > 0) {
    return { id: "builder", title: "Builder", summary: "Agents worked on tickets this year.", evidence: `${capacity.attempts} attempts across ${capacity.activeDays} active days` };
  }
  return { id: "empty", title: "No shipping pattern", summary: "There is too little activity to identify a pattern.", evidence: "0 tickets shipped and 0 attempts" };
}

function shareOfHub(scope: Scope, window: Window, done: number, hubRows: readonly WorkspaceRows[]): WrappedReport["shareOfHub"] {
  const hubDone = hubRows.flatMap((ws) => ws.issues).filter((i) => {
    if (i.kind === "milestone" || i.category !== "done" || !i.completedAt) return false;
    const at = Date.parse(i.completedAt);
    return at >= window.startMs && at < window.endMs;
  }).length;
  const seconds = secondsIn(hubRows.flatMap((ws) => ws.attempts.map(attemptTiming)), window.startMs, window.endMs);
  return {
    hubDone, hubAgentHours: round2(seconds / 3600),
    doneShare: hubDone ? done / hubDone : null,
    agentHoursShare: seconds ? secondsIn(scope.attempts, window.startMs, window.endMs) / seconds : null,
  };
}

export function wrappedReport(rows: readonly WorkspaceRows[], scopeInfo: ScopeInfo, query: WrappedQuery, extras: WrappedExtras = {}): WrappedReport {
  const { zone, today, from, to, previousFrom, previousTo } = wrappedPeriod(query);
  const { year, edition } = query;
  const complete = year < yearOf(today);
  const scope = indexScope(rows, query.rules ?? []);
  const activity = activityOf(rows, scope.attempts, zone, today);
  const window = windowOf(zone, from, to);
  const current = computeWindow(scope, window, zone);
  const priorWindow = windowOf(zone, previousFrom, previousTo);
  const prior = computeWindow(scope, priorWindow, zone);
  const { capacity, headline } = current.report;
  const previous = prior.headline;
  const { months, ai } = fleet(window, current);
  const sections = outcomes(rows, window, zone);
  const localUsage = scopeInfo.kind === "hub" ? extras.localUsage ?? null : null;
  const roi = extras.roi;
  const caveats: Caveat[] = [...current.caveats];
  const unavailable = scopeInfo.workspaces.filter((ref) => !ref.available).length;
  if (unavailable) caveats.push({ code: "workspace_unavailable", count: unavailable, of: scopeInfo.workspaces.length });
  if (scopeInfo.kind === "workspace" && extras.hubRefs) {
    const missing = extras.hubRefs.filter((ref) => !ref.available).length;
    if (missing) caveats.push({ code: "hub_incomplete", count: missing, of: extras.hubRefs.length });
  }
  if (!activity.years.includes(year)) caveats.push({ code: "no_activity", count: 1, of: null });
  if (sections.autopilot.runs) caveats.push({ code: "autopilot_this_computer", count: sections.autopilot.runs, of: null });
  caveats.push(...(roi?.caveats ?? []), ...(localUsage?.caveats ?? []));
  return {
    asOf: query.now, year, edition, complete, scope: scopeInfo, definitions: ANALYTICS_DEFINITIONS,
    period: { from, to, tz: zone.name, days: window.days.length, inProgress: !complete },
    availableYears: activity.years,
    comparison: {
      previousYear: year - 1, from: previousFrom, to: previousTo,
      hasPriorActivity: priorWindow.days.some((day) => activity.days.has(day)),
      deltas: {
        done: headline.done - previous.done, epicsDone: headline.epicsDone - previous.epicsDone, bugsFixed: headline.bugsFixed - previous.bugsFixed,
        agentHours: round2(headline.agentHours - previous.agentHours), activeDays: capacity.activeDays - prior.report.capacity.activeDays,
        medianCycleHours: headline.medianCycleHours === null || previous.medianCycleHours === null ? null : round2(headline.medianCycleHours - previous.medianCycleHours),
      },
    },
    shareOfHub: scopeInfo.kind === "workspace" && extras.hubRows ? shareOfHub(scope, window, headline.done, extras.hubRows) : null,
    ...current.report, ...sections, months, ai,
    streaks: streaks(window, current), records: records(scope, zone, current, months),
    highlights: {
      equivalents: {
        workWeeks: capacity.workWeeks,
        fteMonths: round2(capacity.agentHours * 12 / (52 * ANALYTICS_DEFINITIONS.fteHoursPerWeek)),
        outputTokenNovels: localUsage?.outputTokens == null ? null : round2(localUsage.outputTokens / 100_000),
      },
      archetype: archetype(current, edition),
    },
    localUsage,
    roi: roi ? { measured: roi.measured, planned: roi.planned, currency: roi.model.model.scenario.currency, mode: roi.model.model.scenario.mode } : null,
    caveats,
  };
}
