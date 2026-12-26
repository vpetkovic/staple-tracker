/**
 * SAMPLE YEARS, for the tests of everything that draws. The app reads the server (`use-wrapped.ts`)
 * and never imports this file, so no invented figure ships with it.
 *
 * The inputs are a few authored tables: tickets a month for four workspaces, their epics and
 * milestones, the model mix. Everything else is derived from them (days, streaks, shares, bursts,
 * the busiest hour), so no two chapters can disagree. The spread over days and hours is a seeded
 * shuffle: the same year always comes out the same.
 *
 * Every title here is invented. `wrappedSample` returns the shape the pages read (`types.ts`).
 */
import type { Archetype, Burst, EpicHighlight, FleetYear, LocalTokens, MilestoneHighlight, PeakMoment, TicketExtreme, WrappedAsk, WrappedReport, YearFigures } from "./types";

/** The day the sample's current year has reached. */
export const SAMPLE_TODAY = "2026-12-26";
export const SAMPLE_YEARS: readonly number[] = [2026, 2025];
export const SAMPLE_WORKSPACES = [
  { slug: "exercises-api", prefix: "EXE" },
  { slug: "staple", prefix: "STA" },
  { slug: "flagship", prefix: "FLG" },
  { slug: "workshop-docs", prefix: "DOC" },
] as const;

type Slug = (typeof SAMPLE_WORKSPACES)[number]["slug"];

interface WorkspaceYear {
  /** Tickets finished, by month. */
  done: readonly number[];
  /** Agent hours for each finished ticket. */
  rate: number;
  kinds: Readonly<Record<string, number>>;
  priorities: readonly [critical: number, high: number, medium: number, low: number];
  returns: readonly [low: number, high: number];
  fastest: Omit<TicketExtreme, "workspace">;
  marathon: Omit<TicketExtreme, "workspace">;
}

const YEARS: Readonly<Record<number, Partial<Record<Slug, WorkspaceYear>>>> = {
  2026: {
    "exercises-api": {
      done: [62, 71, 88, 104, 121, 143, 158, 149, 171, 186, 203, 142],
      rate: 1.3,
      kinds: { Tasks: 0.58, Bugs: 0.21, Chores: 0.13, Spikes: 0.08 },
      priorities: [0.06, 0.27, 0.49, 0.18],
      returns: [2.3, 5.6],
      fastest: { ref: "EXE-1187", title: "Return 404 for an unknown muscle group", hours: 0.07 },
      marathon: { ref: "EXE-412", title: "Backfill movement patterns across the library", hours: 31.4 },
    },
    staple: {
      done: [38, 45, 41, 57, 66, 72, 85, 118, 132, 141, 128, 96],
      rate: 1.02,
      kinds: { Tasks: 0.52, Bugs: 0.29, Chores: 0.11, Spikes: 0.08 },
      priorities: [0.04, 0.31, 0.47, 0.18],
      returns: [1.9, 4.4],
      fastest: { ref: "STA-655", title: "Name the empty queue in the tooltip", hours: 0.05 },
      marathon: { ref: "STA-209", title: "Two devices, one ticket: resolve a sync conflict", hours: 26.8 },
    },
    flagship: {
      done: [0, 0, 12, 24, 38, 44, 51, 62, 70, 81, 76, 58],
      rate: 1.24,
      kinds: { Tasks: 0.66, Bugs: 0.19, Chores: 0.09, Spikes: 0.06 },
      priorities: [0.03, 0.24, 0.55, 0.18],
      returns: [1.4, 3.8],
      fastest: { ref: "FLG-318", title: "Fix the plural in the streak label", hours: 0.06 },
      marathon: { ref: "FLG-77", title: "Coach dashboard: week view", hours: 18.2 },
    },
    "workshop-docs": {
      done: [6, 9, 14, 8, 12, 16, 11, 15, 19, 14, 22, 12],
      rate: 0.48,
      kinds: { Tasks: 0.71, Bugs: 0.08, Chores: 0.21 },
      priorities: [0, 0.12, 0.5, 0.38],
      returns: [1.1, 2.2],
      fastest: { ref: "DOC-141", title: "Correct a dead link in the setup guide", hours: 0.05 },
      marathon: { ref: "DOC-88", title: "Rewrite the handbook's first chapter", hours: 6.1 },
    },
  },
  2025: {
    "exercises-api": {
      done: [22, 31, 44, 58, 63, 71, 84, 92, 101, 118, 126, 88],
      rate: 1.05,
      kinds: { Tasks: 0.61, Bugs: 0.24, Chores: 0.1, Spikes: 0.05 },
      priorities: [0.09, 0.33, 0.42, 0.16],
      returns: [1.3, 3.1],
      fastest: { ref: "EXE-96", title: "Rename a field in the health check", hours: 0.09 },
      marathon: { ref: "EXE-140", title: "First import of the exercise catalogue", hours: 22.6 },
    },
    staple: {
      done: [0, 0, 0, 0, 0, 0, 0, 24, 61, 88, 97, 64],
      rate: 0.92,
      kinds: { Tasks: 0.69, Bugs: 0.17, Chores: 0.09, Spikes: 0.05 },
      priorities: [0.05, 0.35, 0.44, 0.16],
      returns: [1.2, 2.9],
      fastest: { ref: "STA-31", title: "Print the version with one flag", hours: 0.06 },
      marathon: { ref: "STA-12", title: "Claims that two agents cannot both win", hours: 14.9 },
    },
    "workshop-docs": {
      done: [8, 11, 9, 12, 10, 9, 7, 12, 14, 11, 13, 9],
      rate: 0.4,
      kinds: { Tasks: 0.78, Bugs: 0.06, Chores: 0.16 },
      priorities: [0, 0.1, 0.52, 0.38],
      returns: [0.8, 1.7],
      fastest: { ref: "DOC-22", title: "Fix a heading level", hours: 0.05 },
      marathon: { ref: "DOC-9", title: "Collect every setup note in one place", hours: 5.2 },
    },
  },
};

/** Sundays rest, except inside these stretches of shipping every day. */
const EVERY_DAY: Readonly<Record<number, readonly [string, string][]>> = {
  2026: [["2026-05-04", "2026-05-23"], ["2026-08-10", "2026-09-26"], ["2026-11-02", "2026-11-28"]],
  2025: [["2025-06-09", "2025-06-28"], ["2025-10-13", "2025-11-08"]],
};
/** Days nothing shipped. */
const AWAY: Readonly<Record<number, readonly [string, string][]>> = {
  2026: [["2026-01-01", "2026-01-04"], ["2026-02-13", "2026-02-15"], ["2026-04-03", "2026-04-06"], ["2026-07-03", "2026-07-12"], ["2026-10-09", "2026-10-11"], ["2026-12-24", "2026-12-25"]],
  2025: [["2025-01-01", "2025-01-06"], ["2025-04-18", "2025-04-21"], ["2025-07-25", "2025-08-05"], ["2025-12-23", "2025-12-31"]],
};
const BURSTS: Readonly<Record<number, readonly [string, string][]>> = {
  2026: [["2026-05-11", "2026-05-23"], ["2026-09-07", "2026-09-26"], ["2026-11-09", "2026-11-28"]],
  2025: [["2025-06-16", "2025-06-28"], ["2025-10-20", "2025-11-08"]],
};

type EpicSeed = readonly [workspace: Slug, ref: string, title: string, closedOn: string, tickets: number, agentHours: number];
const EPICS: Readonly<Record<number, readonly EpicSeed[]>> = {
  2026: [
    ["exercises-api", "EXE-301", "Movement library, second edition", "2026-06-19", 84, 148],
    ["staple", "STA-420", "Autopilot: an agent works the queue", "2026-09-22", 61, 96],
    ["exercises-api", "EXE-744", "Program builder API", "2026-09-04", 72, 131],
    ["flagship", "FLG-40", "Onboarding in four screens", "2026-08-14", 47, 71],
    ["exercises-api", "EXE-902", "Search that knows synonyms", "2026-10-30", 39, 58],
    ["staple", "STA-540", "Plan view with horizons", "2026-10-16", 52, 63],
    ["exercises-api", "EXE-1010", "Offline workouts that sync later", "2026-11-26", 66, 112],
    ["staple", "STA-690", "Analytics and the return on AI spend", "2026-11-13", 34, 41],
    ["flagship", "FLG-190", "Coach dashboard", "2026-11-20", 58, 88],
    ["exercises-api", "EXE-233", "Media pipeline for exercise clips", "2026-04-17", 41, 67],
    ["staple", "STA-88", "Continue on another computer", "2026-05-22", 44, 57],
    ["workshop-docs", "DOC-60", "The handbook, rewritten", "2026-09-18", 26, 12],
    ["exercises-api", "EXE-188", "One response shape for every endpoint", "2026-03-06", 28, 33],
    ["flagship", "FLG-260", "Streaks and gentle reminders", "2026-12-11", 31, 39],
  ],
  2025: [
    ["exercises-api", "EXE-12", "The exercise catalogue goes live", "2025-05-30", 58, 74],
    ["exercises-api", "EXE-70", "Accounts, roles and sign-in", "2025-08-22", 46, 55],
    ["staple", "STA-1", "A tracker agents can share", "2025-10-03", 63, 61],
    ["exercises-api", "EXE-121", "Workout history that never loses a set", "2025-11-07", 52, 68],
    ["staple", "STA-40", "The board in a browser", "2025-11-28", 38, 34],
    ["workshop-docs", "DOC-4", "One guide to set up a machine", "2025-09-12", 19, 8],
  ],
};

type MilestoneSeed = readonly [workspace: Slug, ref: string, title: string, reachedOn: string, criteria: number, verified: number];
const MILESTONES: Readonly<Record<number, readonly MilestoneSeed[]>> = {
  2026: [
    ["exercises-api", "EXE-300", "Public beta", "2026-06-26", 9, 9],
    ["staple", "STA-400", "First public release", "2026-09-25", 8, 8],
    ["exercises-api", "EXE-900", "Library complete: 1,200 movements", "2026-11-27", 7, 6],
    ["flagship", "FLG-39", "First hundred coaches", "2026-11-21", 6, 5],
    ["staple", "STA-680", "Two computers, one plan", "2026-12-04", 5, 5],
  ],
  2025: [
    ["exercises-api", "EXE-11", "First endpoint in production", "2025-06-06", 5, 5],
    ["staple", "STA-39", "Used every day for a month", "2025-11-30", 4, 4],
  ],
};

/** Share of each month's agent hours by model family; what is left logged no model. */
const MODEL_MIX: Readonly<Record<number, Readonly<Record<string, readonly number[]>>>> = {
  2026: {
    "Claude Opus": [0.24, 0.26, 0.29, 0.33, 0.38, 0.41, 0.4, 0.42, 0.44, 0.43, 0.41, 0.42],
    "Claude Sonnet": [0.43, 0.41, 0.38, 0.33, 0.27, 0.22, 0.19, 0.15, 0.12, 0.1, 0.09, 0.08],
    "Codex (GPT)": [0.17, 0.17, 0.18, 0.21, 0.24, 0.27, 0.31, 0.32, 0.29, 0.26, 0.24, 0.22],
    "Claude Fable": [0, 0, 0, 0, 0, 0, 0, 0.02, 0.08, 0.15, 0.2, 0.23],
    Gemini: [0.06, 0.07, 0.08, 0.07, 0.06, 0.06, 0.06, 0.05, 0.05, 0.05, 0.05, 0.04],
  },
  2025: {
    "Claude Opus": [0, 0, 0, 0, 0.08, 0.12, 0.16, 0.2, 0.22, 0.24, 0.26, 0.25],
    "Claude Sonnet": [0.68, 0.7, 0.71, 0.7, 0.64, 0.6, 0.55, 0.48, 0.45, 0.42, 0.41, 0.43],
    "Codex (GPT)": [0, 0, 0, 0, 0, 0.04, 0.09, 0.14, 0.17, 0.18, 0.18, 0.17],
    Gemini: [0, 0, 0.04, 0.05, 0.06, 0.06, 0.05, 0.05, 0.05, 0.06, 0.06, 0.06],
  },
};
const COMPLETED: Readonly<Record<string, number>> = { "Claude Opus": 0.91, "Claude Sonnet": 0.84, "Codex (GPT)": 0.88, "Claude Fable": 0.94, Gemini: 0.79 };

const TOKENS: Readonly<Record<number, LocalTokens>> = {
  2026: {
    since: null,
    total: 64_017_000_000,
    cacheHitRate: 0.9195,
    input: 2_140_000_000,
    cacheRead: 58_300_000_000,
    cacheWrite: 2_960_000_000,
    output: 486_000_000,
    reasoning: 131_000_000,
    cost: { amount: 11_840, currency: "USD" },
    heaviest: { date: "2026-11-17", tokens: 742_000_000 },
  },
  2025: {
    since: "2025-10-14",
    total: 4_427_000_000,
    cacheHitRate: 0.8836,
    input: 212_000_000,
    cacheRead: 3_870_000_000,
    cacheWrite: 298_000_000,
    output: 41_000_000,
    reasoning: 6_000_000,
    cost: { amount: 1_190, currency: "USD" },
    heaviest: { date: "2025-11-06", tokens: 118_000_000 },
  },
};

/** The hours of a working day, midnight first: a morning, an afternoon and a long late evening. */
const HOURS = [3.2, 1.4, 0.6, 0.2, 0.1, 0.1, 0.3, 0.9, 2.6, 5.1, 6.2, 5.4, 3.6, 4.4, 6, 6.6, 5.9, 4.2, 2.8, 3.1, 4.7, 6.9, 8.1, 6];

// ------------------------------------------------------------------ days and dice

const DAY = 86_400_000;
const at = (key: string): number => Date.parse(`${key}T00:00:00Z`);
const dayKey = (time: number): string => new Date(time).toISOString().slice(0, 10);
const inside = (key: string, ranges: readonly [string, string][] | undefined): boolean => (ranges ?? []).some(([from, to]) => key >= from && key <= to);
const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

function dice(seed: string): () => number {
  let state = 2166136261;
  for (const char of seed) state = Math.imul(state ^ char.charCodeAt(0), 16777619);
  return () => {
    state = Math.imul(state ^ (state >>> 15), 2246822507);
    state = Math.imul(state ^ (state >>> 13), 3266489909);
    state ^= state >>> 16;
    return (state >>> 0) / 4294967296;
  };
}

/** `total` whole things over the weights, exactly: the largest remainders get the last ones. */
export function apportion(total: number, weights: readonly number[]): number[] {
  const all = sum(weights);
  if (all === 0) return weights.map(() => 0);
  const exact = weights.map((weight) => (total * weight) / all);
  const whole = exact.map(Math.floor);
  const order = exact.map((value, index) => ({ index, rest: value - Math.floor(value) })).sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (let left = total - sum(whole), next = 0; left > 0; left -= 1, next += 1) whole[order[next]!.index]! += 1;
  return whole;
}

const lastDay = (year: number): string => (year === Number(SAMPLE_TODAY.slice(0, 4)) ? SAMPLE_TODAY : `${year}-12-31`);

/** Tickets finished on each day of the year so far, in one workspace. */
function daysOf(slug: Slug, year: number): number[] {
  const months = YEARS[year]?.[slug]?.done;
  const from = at(`${year}-01-01`);
  const length = (at(lastDay(year)) - from) / DAY + 1;
  const out = new Array<number>(length).fill(0);
  if (!months) return out;
  const roll = dice(`${slug}:${year}`);
  for (let month = 0; month < 12; month += 1) {
    const days: number[] = [];
    const weights: number[] = [];
    for (let index = 0; index < length; index += 1) {
      const key = dayKey(from + index * DAY);
      if (Number(key.slice(5, 7)) !== month + 1) continue;
      const weekday = (new Date(at(key)).getUTCDay() + 6) % 7;
      const everyDay = inside(key, EVERY_DAY[year]);
      const rests = inside(key, AWAY[year]) || (weekday === 6 && !everyDay);
      const pace = weekday === 1 ? 1.35 : weekday === 5 ? 0.55 : weekday === 6 ? 0.5 : 1;
      days.push(index);
      weights.push(rests ? 0 : pace * (inside(key, BURSTS[year]) ? 1.7 : 1) * (0.55 + roll() * 0.9));
    }
    apportion(months[month] ?? 0, weights).forEach((count, index) => (out[days[index]!] = count));
  }
  return out;
}

const addUp = (lists: readonly (readonly number[])[]): number[] => (lists[0] ?? []).map((_, index) => sum(lists.map((list) => list[index] ?? 0)));

function longestStreak(days: readonly number[], from: string): WrappedReport["streak"] {
  let best = { start: 0, length: 0 };
  let start = 0;
  days.forEach((count, index) => {
    if (count === 0) start = index + 1;
    else if (index - start + 1 > best.length) best = { start, length: index - start + 1 };
  });
  return best.length < 2 ? null : { days: best.length, from: dayKey(at(from) + best.start * DAY), to: dayKey(at(from) + (best.start + best.length - 1) * DAY) };
}

function bestOf(days: readonly number[], from: string): WrappedReport["bestDay"] {
  const done = Math.max(...days, 0);
  return done === 0 ? null : { date: dayKey(at(from) + days.indexOf(done) * DAY), done };
}

function rhythmOf(days: readonly number[], from: string, seed: string): number[][] {
  const roll = dice(`hours:${seed}`);
  const byWeekday = new Array<number>(7).fill(0);
  days.forEach((count, index) => (byWeekday[(new Date(at(from) + index * DAY).getUTCDay() + 6) % 7]! += count));
  return byWeekday.map((total) => apportion(total, HOURS.map((weight) => weight * (0.75 + roll() * 0.5))));
}

/** A lane per agent at the year's busiest moment: when each started and stopped, in minutes round it. */
function peakOf(year: number, only: Slug | null): PeakMoment | null {
  const crew: readonly [Slug, number][] = year === 2026 ? [["exercises-api", 7], ["staple", 4], ["flagship", 3]] : [["exercises-api", 4], ["staple", 2]];
  const roll = dice(`peak:${year}`);
  const lanes = crew.flatMap(([workspace, count]) => Array.from({ length: count }, () => ({ workspace, from: -Math.round(20 + roll() * 190), to: Math.round(15 + roll() * 170) }))).filter((lane) => only === null || lane.workspace === only);
  if (lanes.length < 2) return null;
  return { count: lanes.length, date: year === 2026 ? "2026-11-17" : "2025-11-04", time: year === 2026 ? "10:40 pm" : "3:15 pm", windowMinutes: 400, lanes };
}

// ------------------------------------------------------------------ the report

function kindsOf(slug: Slug, year: number, total: number): Record<string, number> {
  const kinds = YEARS[year]?.[slug]?.kinds ?? {};
  const counts = apportion(total, Object.values(kinds));
  return Object.fromEntries(Object.keys(kinds).map((label, index) => [label, counts[index]!]));
}

function figures(slugs: readonly Slug[], year: number, length?: number): YearFigures {
  const lists = slugs.map((slug) => daysOf(slug, year).slice(0, length));
  const done = sum(lists.flat());
  const cut = length === undefined ? lastDay(year) : dayKey(at(`${year}-01-01`) + (length - 1) * DAY);
  return {
    done,
    created: Math.round(done * 1.13),
    epicsDone: (EPICS[year] ?? []).filter((epic) => slugs.includes(epic[0]) && epic[3] <= cut).length,
    bugsFixed: sum(slugs.map((slug, index) => kindsOf(slug, year, sum(lists[index]!)).Bugs ?? 0)),
    agentHours: Math.round(sum(slugs.map((slug, index) => sum(lists[index]!) * (YEARS[year]?.[slug]?.rate ?? 0)))),
    activeDays: addUp(lists).filter((count) => count > 0).length,
  };
}

function fleetOf(year: number, monthHours: readonly number[], hours: number): FleetYear {
  const mix = MODEL_MIX[year] ?? {};
  const models = Object.entries(mix).map(([label, shares]) => {
    const months = shares.map((share, month) => Math.round(share * (monthHours[month] ?? 0)));
    const attempts = Math.round(sum(months) * 1.18);
    return { id: label.toLowerCase().replace(/[^a-z]+/g, "-").replace(/-$/, ""), label, months, agentHours: sum(months), attempts, completed: Math.round(attempts * (COMPLETED[label] ?? 0.85)) };
  }).sort((a, b) => b.agentHours - a.agentHours);
  const unloggedMonths = monthHours.map((hours, month) => Math.max(0, Math.round(hours) - sum(models.map((model) => model.months[month] ?? 0))));
  // Months are rounded one by one: what that leaves over goes with the hours that logged no model.
  unloggedMonths[11]! += hours - sum(models.map((model) => model.agentHours)) - sum(unloggedMonths);
  const attempts = Math.round(hours * 1.2);
  const [completed, yielded, interrupted, failed] = apportion(attempts, year === 2026 ? [0.88, 0.05, 0.04, 0.03] : [0.81, 0.08, 0.06, 0.05]) as [number, number, number, number];
  const [claude, codex, gemini, cursor] = apportion(hours, year === 2026 ? [0.66, 0.25, 0.05, 0.04] : [0.79, 0.12, 0.05, 0.04]) as [number, number, number, number];
  const orchestratorHours = Math.round(hours * (year === 2026 ? 0.19 : 0.06));
  const pairs = year === 2026 ? 2184 : 412;
  const bins = apportion(pairs, year === 2026 ? [0.28, 0.3, 0.24, 0.12, 0.06] : [0.14, 0.24, 0.31, 0.2, 0.11]);
  return {
    agents: year === 2026 ? 46 : 11,
    attempts,
    orchestratorHours,
    workerHours: hours - orchestratorHours,
    outcomes: { completed, yielded, interrupted, failed, orphaned: 0 },
    stillRunning: 0,
    models,
    modelFamilies: models.length,
    unloggedHours: sum(unloggedMonths),
    unloggedMonths,
    harnesses: [{ label: "Claude Code", agentHours: claude }, { label: "Codex", agentHours: codex }, { label: "Gemini CLI", agentHours: gemini }, { label: "Cursor", agentHours: cursor }],
    // Autopilot shipped in 2026: there is nothing to say about it for the year before.
    autopilot: year === 2026 ? { runs: 118, landed: 742, longestRunTickets: 31, longestRunHours: 19.5 } : null,
    calibration: {
      pairs,
      medianRatio: year === 2026 ? 0.42 : 0.71,
      under: bins[0]! + bins[1]! + bins[2]!,
      bins: ["Under a quarter", "A quarter to half", "Half to the estimate", "Up to double", "Over double"].map((label, index) => ({ label, count: bins[index]! })),
    },
  };
}

const CONDUCTOR: Archetype = { id: "parallel", title: "Conductor", summary: "Multiple attempts ran together.", evidence: "14 simultaneous attempts at peak" };

const cache = new Map<string, WrappedReport>();

/** The sample answer for one edition of one year. */
export function wrappedSample(ask: WrappedAsk): WrappedReport {
  const year = SAMPLE_YEARS.includes(ask.year) ? ask.year : SAMPLE_YEARS[0]!;
  const active = SAMPLE_WORKSPACES.filter((workspace) => YEARS[year]?.[workspace.slug]);
  const one = ask.edition === "workspace" ? (active.find((workspace) => workspace.slug === ask.workspace) ?? active[0]!) : null;
  const key = `${ask.edition}:${year}:${one?.slug ?? ""}`;
  const known = cache.get(key);
  if (known) return known;

  const slugs = one ? [one.slug] : active.map((workspace) => workspace.slug);
  const from = `${year}-01-01`;
  const lists = slugs.map((slug) => daysOf(slug, year));
  const days = addUp(lists);
  const before = YEARS[year - 1] && slugs.some((slug) => YEARS[year - 1]?.[slug]) ? figures(slugs, year - 1, days.length) : null;
  // The same days a year earlier, so a December that is not over is compared with as much of the last one.
  const beforeMonths = new Array<number>(12).fill(0);
  if (before) addUp(slugs.map((slug) => daysOf(slug, year - 1))).slice(0, days.length).forEach((count, index) => (beforeMonths[new Date(at(`${year - 1}-01-01`) + index * DAY).getUTCMonth()]! += count));
  const monthHours = Array.from({ length: 12 }, (_, month) => sum(slugs.map((slug) => (YEARS[year]![slug]!.done[month] ?? 0) * YEARS[year]![slug]!.rate)));
  const months = Array.from({ length: 12 }, (_, month) => ({
    month,
    done: sum(slugs.map((slug) => YEARS[year]![slug]!.done[month] ?? 0)),
    agentHours: monthHours[month]!,
    previousDone: before ? beforeMonths[month]! : null,
  }));
  const now = figures(slugs, year);
  const hub = figures(active.map((workspace) => workspace.slug), year);
  const workspaces = active.map(({ slug, prefix }) => {
    const own = figures([slug], year);
    return { slug, prefix, done: own.done, agentHours: own.agentHours, epicsDone: own.epicsDone };
  }).sort((a, b) => b.agentHours - a.agentHours);
  const mine = <T extends readonly [Slug, ...unknown[]]>(rows: readonly T[] | undefined): T[] => (rows ?? []).filter((row) => (slugs as readonly string[]).includes(row[0]));

  const kinds: Record<string, number> = {};
  const priorities = [0, 0, 0, 0];
  for (const slug of slugs) {
    const seed = YEARS[year]![slug]!;
    const total = sum(seed.done);
    for (const [label, count] of Object.entries(kindsOf(slug, year, total))) kinds[label] = (kinds[label] ?? 0) + count;
    apportion(total, seed.priorities).forEach((count, index) => (priorities[index]! += count));
  }

  const extremes = slugs.map((workspace) => ({ workspace, seed: YEARS[year]![workspace]! }));
  const fastest = extremes.map(({ workspace, seed }) => ({ workspace, ...seed.fastest })).sort((a, b) => a.hours - b.hours)[0] ?? null;
  const marathon = extremes.map(({ workspace, seed }) => ({ workspace, ...seed.marathon })).sort((a, b) => b.hours - a.hours)[0] ?? null;

  const bursts: Burst[] = (BURSTS[year] ?? []).flatMap(([start, end]) => {
    const first = (at(start) - at(from)) / DAY;
    const run = days.slice(first, (at(end) - at(from)) / DAY + 1);
    const done = sum(run);
    // A small workspace has no burst: a dozen tickets in a fortnight is its ordinary pace.
    return done < 40 ? [] : [{ from: start, to: end, days: run.length, done, agentHours: Math.round((done * now.agentHours) / now.done), best: bestOf(run, start)! }];
  });

  const spend = year === 2026 ? 9_640 : 2_280;
  const share = now.agentHours / hub.agentHours;
  const spent = Math.round(one ? spend * share : spend);
  const range = one ? YEARS[year]![one.slug]!.returns : year === 2026 ? ([2.1, 4.9] as const) : ([1.3, 3] as const);

  const report: WrappedReport = {
    sample: true,
    edition: ask.edition,
    year,
    workspace: one ? { slug: one.slug, prefix: one.prefix } : null,
    hub: SAMPLE_WORKSPACES,
    period: { from, to: lastDay(year), days: days.length, complete: lastDay(year).endsWith("12-31") },
    activeYears: SAMPLE_YEARS,
    now,
    before,
    months,
    days,
    streak: longestStreak(days, from),
    bestDay: bestOf(days, from),
    workspaces: one ? workspaces.filter((row) => row.slug === one.slug) : workspaces,
    share: one ? { hours: share, tickets: now.done / hub.done, rank: workspaces.findIndex((row) => row.slug === one.slug) + 1, of: workspaces.length, hubHours: hub.agentHours, hubDone: hub.done } : null,
    byKind: Object.entries(kinds).map(([label, count]) => ({ id: label.toLowerCase().replace(/s$/, ""), label, count })).sort((a, b) => b.count - a.count),
    byPriority: ["Critical", "High", "Medium", "Low"].map((label, index) => ({ id: label.toLowerCase(), label, count: priorities[index]! })).filter((row) => row.count > 0),
    epics: mine(EPICS[year]).map(([workspace, ref, title, closedOn, tickets, agentHours]): EpicHighlight => ({ workspace, ref, title, closedOn, tickets, agentHours })).sort((a, b) => b.agentHours - a.agentHours),
    milestones: mine(MILESTONES[year]).map(([workspace, ref, title, reachedOn, criteria, verified]): MilestoneHighlight => ({ workspace, ref, title, reachedOn, criteria, verified })),
    bursts,
    peak: peakOf(year, one?.slug ?? null),
    record: { comments: Math.round(now.done * 5.4), documents: Math.round(now.done * 1.3), files: Math.round(now.done * 0.42) },
    gates: Math.round(now.done * 0.05),
    rhythm: rhythmOf(days, from, key),
    fastest,
    marathon,
    returns: { measured: { multiple: range[0], worth: range[0] * spent }, planned: { multiple: range[1], worth: range[1] * spent }, spend: spent, currency: "USD", ownTime: true, prorated: one !== null },
    fleet: one ? null : fleetOf(year, monthHours, now.agentHours),
    tokens: one ? null : (TOKENS[year] ?? null),
    equivalents: { weekHours: 40, workWeeks: now.agentHours / 40, novels: one ? null : (TOKENS[year]?.output ?? 0) / 100_000 },
    archetype: ask.edition === "ai" && year === 2026 ? CONDUCTOR : { id: "shipper", title: "Shipper", summary: "You finished tickets this year.", evidence: `${now.done} shipped across ${now.activeDays} shipping days` },
    limits: [],
  };
  cache.set(key, report);
  return report;
}
