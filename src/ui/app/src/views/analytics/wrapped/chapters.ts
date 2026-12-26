/**
 * THE YEAR AS CHAPTERS: one figure, one sentence, up to four facts and one picture each.
 *
 * Pure: a report and what to hide in, chapters out. The Story, the Wall, the share cards and the
 * Markdown all read these, so they say the same thing in the same words, and hiding names happens
 * once, here, before anything is drawn. A chapter with nothing to say is not in the list.
 */
import { formatCount, formatDay, formatDayRange, formatEffortHours, formatHours, formatMoney, formatMultiple, formatNumber, formatPercent } from "@/components/analytics/format";
import type { WrappedReport } from "./types";

export interface Hiding {
  /** Workspace names become letters; epic, milestone and ticket titles become their numbers. */
  readonly names: boolean;
  readonly money: boolean;
}
export const SHOW_ALL: Hiding = { names: false, money: false };

/** A colour by the thing it stands for. Five fixed slots and a neutral. */
export type Tone = "s1" | "s2" | "s3" | "s4" | "s5" | "other" | "accent";

export interface Fact {
  readonly label: string;
  readonly value: string;
}
export interface Part {
  readonly label: string;
  readonly value: number;
  readonly text: string;
  readonly tone: Tone;
}

export type Visual =
  | { readonly kind: "columns"; readonly points: readonly { readonly label: string; readonly name: string; readonly value: number; readonly text: string; readonly ghost: number | null }[]; readonly ghostLabel: string | null; readonly unit: string }
  | { readonly kind: "bars"; readonly rows: readonly (Part & { readonly detail?: string })[]; readonly caption: string }
  | { readonly kind: "splits"; readonly splits: readonly { readonly title: string; readonly parts: readonly Part[] }[] }
  | { readonly kind: "shift"; readonly series: readonly { readonly label: string; readonly tone: Tone; readonly months: readonly number[] }[]; readonly months: number }
  | { readonly kind: "calendar"; readonly from: string; readonly days: readonly number[]; readonly mark: { readonly from: string; readonly to: string } }
  | { readonly kind: "list"; readonly rows: readonly { readonly title: string; readonly meta: string; readonly value: string; readonly tone: Tone; readonly checks?: { readonly met: number; readonly of: number } }[] }
  | { readonly kind: "lanes"; readonly lanes: readonly { readonly tone: Tone; readonly from: number; readonly to: number }[]; readonly legend: readonly Part[]; readonly moment: string }
  | { readonly kind: "heat"; readonly cells: readonly (readonly number[])[] }
  | { readonly kind: "range"; readonly low: number; readonly high: number; /** The same in money, unless it is hidden. */ readonly money: readonly Part[] }
  | { readonly kind: "receipt"; readonly lines: readonly { readonly label: string; readonly value: string; readonly detail?: string }[]; readonly total: { readonly label: string; readonly value: string } | null }
  | { readonly kind: "rules"; readonly rules: readonly { readonly name: string; readonly rule: string; readonly yours: string; readonly met: boolean }[] };

export interface Chapter {
  readonly id: string;
  /** Its short name, in the progress bar and the Markdown. */
  readonly name: string;
  readonly kicker: string;
  /** The one figure, already said. */
  readonly hero: string;
  readonly unit: string;
  readonly headline: string;
  readonly facts: readonly Fact[];
  readonly visual: Visual;
  /** How it was counted, or what limits it. */
  readonly note: string | null;
  /** Read from this computer's own ledger, which does not sync. */
  readonly local: boolean;
}

export const THIS_COMPUTER = "This computer only";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const SLOTS: readonly Tone[] = ["s1", "s2", "s3", "s4", "s5"];
const MODEL_SLOTS = ["claude-opus", "gpt-codex", "claude-sonnet", "claude-fable", "gemini"];
const total = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);
const whole = (value: number): string => Math.round(value).toLocaleString("en-US");
const plural = (count: number, one: string, many = `${one}s`): string => `${whole(count)} ${count === 1 ? one : many}`;

/** 61.4B, 486M, 9.2K: tokens are said in billions, which nothing else here reaches. */
export function formatTokens(value: number): string {
  return value >= 1e9 ? `${(value / 1e9).toLocaleString("en-US", { maximumFractionDigits: 1 })}B` : formatCount(value);
}

/** "10 pm", "midnight", "noon". */
export function hourName(hour: number): string {
  if (hour === 0) return "midnight";
  if (hour === 12) return "noon";
  return hour < 12 ? `${hour} am` : `${hour - 12} pm`;
}

/** How names, titles and money are said while something is hidden. */
export function masks(report: Pick<WrappedReport, "hub">, hide: Hiding) {
  const letter = (slug: string): string => String.fromCharCode(65 + Math.max(0, report.hub.findIndex((workspace) => workspace.slug === slug)));
  return {
    workspace: (slug: string): string => (hide.names ? `Workspace ${letter(slug)}` : slug),
    /** The prefix names the workspace, so a hidden EXE-412 is A-412. */
    ref: (slug: string, ref: string): string => (hide.names ? `${letter(slug)}-${ref.split("-").pop()}` : ref),
    title: (slug: string, ref: string, title: string): string => (hide.names ? `${letter(slug)}-${ref.split("-").pop()}` : title),
    money: (amount: number): string => (hide.money ? "hidden" : formatMoney(amount)),
    tone: (slug: string): Tone => SLOTS[report.hub.findIndex((workspace) => workspace.slug === slug)] ?? "other",
  };
}
type Masks = ReturnType<typeof masks>;

/** "+143% on 2025", or null with no earlier year to stand on. */
export function yearOnYear(report: WrappedReport, pick: (figures: NonNullable<WrappedReport["before"]>) => number): string | null {
  if (!report.before) return null;
  const before = pick(report.before);
  if (before === 0) return null;
  const change = pick(report.now) / before - 1;
  return `${change < 0 ? "−" : "+"}${formatPercent(Math.abs(change))} on ${report.year - 1}`;
}

export function busiestHour(report: Pick<WrappedReport, "rhythm">): { weekday: string; hour: string; count: number; night: number; weekend: number } | null {
  const cells = report.rhythm.flat();
  const count = Math.max(...cells, 0);
  if (count === 0) return null;
  const index = cells.indexOf(count);
  const all = total(cells);
  const night = total(report.rhythm.flatMap((row) => [...row.slice(22), ...row.slice(0, 6)])) / all;
  const weekend = total(report.rhythm.slice(5).flat()) / all;
  return { weekday: WEEKDAYS[Math.floor(index / 24)]!, hour: hourName(index % 24), count, night, weekend };
}

const cacheHits = (tokens: NonNullable<WrappedReport["tokens"]>): number => tokens.cacheRead / (tokens.cacheRead + tokens.cacheWrite + tokens.input);
export const allTokens = (tokens: NonNullable<WrappedReport["tokens"]>): number => tokens.input + tokens.cacheRead + tokens.cacheWrite + tokens.output + tokens.reasoning;
/** A novel of 90,000 words, at three quarters of a word a token. */
const NOVEL_TOKENS = 120_000;
const WORK_WEEK = 40;

export interface Archetype {
  readonly name: string;
  readonly rule: string;
  readonly yours: string;
  readonly met: boolean;
}

/** The tags a year can earn, in order. The first one whose rule the year's own figures meet is the year's. */
export function archetypes(report: WrappedReport): Archetype[] {
  const busy = busiestHour(report);
  const fleet = report.fleet;
  const autopilot = fleet?.autopilot ? fleet.autopilot.landed / report.now.done : 0;
  const conducted = fleet ? fleet.orchestratorHours / (fleet.orchestratorHours + fleet.workerHours) : 0;
  return [
    { name: "The Conductor", rule: "10 or more agents at once, and 15% of hours spent directing others", yours: `${report.peak?.count ?? 0} at once, ${formatPercent(conducted)} directing`, met: (report.peak?.count ?? 0) >= 10 && conducted >= 0.15 },
    { name: "The Night Shift", rule: "A quarter of tickets finished between 10 pm and 6 am", yours: formatPercent(busy?.night ?? 0), met: (busy?.night ?? 0) >= 0.25 },
    { name: "The Autopilot", rule: "Half of tickets landed by autopilot runs", yours: formatPercent(autopilot), met: autopilot >= 0.5 },
    { name: "The Steady Hand", rule: "Something finished on 200 days or more", yours: `${report.now.activeDays} days`, met: report.now.activeDays >= 200 },
  ];
}

// ------------------------------------------------------------------ the chapters

type Draft = Omit<Chapter, "note" | "local" | "unit"> & Partial<Pick<Chapter, "note" | "local" | "unit">>;

function monthsVisual(report: WrappedReport, pick: "done" | "agentHours" = "done"): Visual {
  return {
    kind: "columns",
    unit: pick === "done" ? "tickets" : "agent hours",
    ghostLabel: pick === "done" && report.before ? String(report.year - 1) : null,
    points: report.months.map((point) => ({
      label: MONTHS[point.month]!.slice(0, 1),
      name: MONTHS[point.month]!,
      value: point[pick],
      text: pick === "done" ? plural(point.done, "ticket") : formatEffortHours(point.agentHours),
      ghost: pick === "done" ? point.previousDone : null,
    })),
  };
}

function cover(report: WrappedReport, say: Masks): Draft {
  const where = report.workspace ? say.workspace(report.workspace.slug) : null;
  const facts: Fact[] =
    report.edition === "ai" && report.fleet
      ? [
          { label: "Agent hours", value: whole(report.now.agentHours) },
          { label: "Agents", value: String(report.fleet.agents) },
          { label: "Attempts", value: whole(report.fleet.attempts) },
          { label: "Model families", value: String(report.fleet.models.length) },
        ]
      : [
          { label: "Tickets finished", value: whole(report.now.done) },
          { label: "Agent hours", value: whole(report.now.agentHours) },
          { label: "Epics shipped", value: String(report.now.epicsDone) },
          { label: "Days shipping", value: String(report.now.activeDays) },
        ];
  return {
    id: "cover",
    name: "Cover",
    kicker: report.edition === "ai" ? "Your year in AI" : "Year in review",
    hero: String(report.year),
    headline: where ? `What ${where} did ${report.period.complete ? "all year" : "this year"}.` : report.edition === "ai" ? "How you directed agents, and what they got done." : `Everything you shipped, across ${plural(report.workspaces.length, "workspace")}.`,
    facts,
    visual: monthsVisual(report, report.edition === "ai" ? "agentHours" : "done"),
    note: report.period.complete ? null : `So far: ${formatDayRange(report.period.from, report.period.to)}.`,
  };
}

function volume(report: WrappedReport): Draft | null {
  if (report.now.done === 0) return null;
  const change = yearOnYear(report, (figures) => figures.done);
  const best = report.months.reduce((top, point) => (point.done > top.done ? point : top));
  return {
    id: "volume",
    name: "The year",
    kicker: "Finished",
    hero: whole(report.now.done),
    unit: "tickets",
    headline: `${change ? `${change}. ` : `${report.year} is the first year on record. `}${MONTHS[best.month]} was the biggest month, with ${whole(best.done)}.`,
    facts: [
      { label: "Created", value: whole(report.now.created) },
      { label: "Bugs fixed", value: whole(report.now.bugsFixed) },
      { label: "Epics shipped", value: String(report.now.epicsDone) },
      { label: "Best day", value: report.bestDay ? `${report.bestDay.done} on ${formatDay(report.bestDay.date)}` : "None" },
    ],
    visual: monthsVisual(report),
    note: report.before && !report.period.complete ? `Compared with the same days of ${report.year - 1}.` : null,
  };
}

function streak(report: WrappedReport): Draft | null {
  if (!report.streak || report.streak.days < 3) return null;
  return {
    id: "streak",
    name: "Streak",
    kicker: "Longest streak",
    hero: String(report.streak.days),
    unit: "days in a row",
    headline: `Something shipped every day from ${formatDay(report.streak.from)} to ${formatDay(report.streak.to)}${report.streak.days > 6 ? ", weekends included" : ""}.`,
    facts: [
      { label: "Days with a ticket finished", value: `${report.now.activeDays} of ${report.period.days}` },
      { label: "A day, on average", value: formatNumber(report.now.done / report.now.activeDays) },
    ],
    visual: { kind: "calendar", from: report.period.from, days: report.days, mark: report.streak },
  };
}

function footprint(report: WrappedReport, say: Masks): Draft | null {
  if (report.workspaces.length < 2) return null;
  const top = report.workspaces[0]!;
  const hours = total(report.workspaces.map((row) => row.agentHours));
  return {
    id: "workspaces",
    name: "Workspaces",
    kicker: "Where the hours went",
    hero: formatPercent(top.agentHours / hours),
    unit: "in one workspace",
    headline: `${say.workspace(top.slug)} took ${formatEffortHours(top.agentHours)} of your ${formatEffortHours(hours)} of agent time.`,
    facts: [
      { label: "Workspaces", value: String(report.workspaces.length) },
      { label: "Most tickets", value: say.workspace(report.workspaces.reduce((best, row) => (row.done > best.done ? row : best)).slug) },
    ],
    visual: {
      kind: "bars",
      caption: "Agent hours",
      rows: report.workspaces.map((row) => ({ label: say.workspace(row.slug), value: row.agentHours, text: formatEffortHours(row.agentHours), detail: `${whole(row.done)} tickets`, tone: say.tone(row.slug) })),
    },
  };
}

function shareOfYear(report: WrappedReport, say: Masks): Draft | null {
  if (!report.share || !report.workspace) return null;
  const { slug } = report.workspace;
  const change = yearOnYear(report, (figures) => figures.agentHours);
  return {
    id: "share",
    name: "Share",
    kicker: `Its part of your ${report.year}`,
    hero: formatPercent(report.share.hours),
    unit: "of your agent hours",
    headline: `${formatEffortHours(report.now.agentHours)} went into ${say.workspace(slug)}${change ? `, ${change}` : ""}. It finished ${formatPercent(report.share.tickets)} of your tickets.`,
    facts: [
      { label: "Tickets finished", value: whole(report.now.done) },
      { label: "Rank by hours", value: `${report.share.rank} of ${report.share.of}` },
      { label: "Epics shipped", value: String(report.now.epicsDone) },
      { label: "Best day", value: report.bestDay ? `${report.bestDay.done} on ${formatDay(report.bestDay.date)}` : "None" },
    ],
    visual: {
      kind: "bars",
      caption: "Agent hours by workspace",
      rows: report.workspaces.map((row) => ({ label: say.workspace(row.slug), value: row.agentHours, text: formatEffortHours(row.agentHours), detail: `${whole(row.done)} tickets`, tone: row.slug === slug ? "accent" : "other" })),
    },
  };
}

function mix(report: WrappedReport): Draft | null {
  const count = total(report.byKind.map((row) => row.count));
  const bugs = report.byKind.find((row) => row.label === "Bugs");
  if (count === 0 || report.byKind.length < 2) return null;
  const urgent = total(report.byPriority.filter((row) => row.label === "Critical" || row.label === "High").map((row) => row.count));
  const parts = (rows: WrappedReport["byKind"]): Part[] => rows.map((row, index) => ({ label: row.label, value: row.count, text: whole(row.count), tone: SLOTS[index] ?? "other" }));
  return {
    id: "mix",
    name: "The mix",
    kicker: "Kinds of work",
    hero: whole(bugs?.count ?? 0),
    unit: "bugs fixed",
    headline: `${bugs ? `One ticket in ${Math.round(count / Math.max(1, bugs.count))} was a bug.` : "No bugs on record."} ${formatPercent(urgent / count)} of the work was high priority or critical.`,
    facts: [],
    visual: { kind: "splits", splits: [{ title: "By kind", parts: parts(report.byKind) }, { title: "By priority", parts: parts(report.byPriority) }] },
  };
}

function epics(report: WrappedReport, say: Masks): Draft | null {
  const first = report.epics[0];
  if (!first) return null;
  const change = yearOnYear(report, (figures) => figures.epicsDone);
  return {
    id: "epics",
    name: "Epics",
    kicker: "Shipped",
    hero: String(report.epics.length),
    unit: report.epics.length === 1 ? "epic" : "epics",
    headline: `The biggest was ${say.title(first.workspace, first.ref, first.title)}: ${first.tickets} tickets, ${formatEffortHours(first.agentHours)} of agent time.`,
    facts: [
      { label: "Tickets inside them", value: whole(total(report.epics.map((epic) => epic.tickets))) },
      ...(change ? [{ label: "Against last year", value: change }] : []),
    ],
    visual: {
      kind: "list",
      rows: report.epics.slice(0, 5).map((epic) => ({ title: say.title(epic.workspace, epic.ref, epic.title), meta: `${report.edition === "workspace" ? "" : `${say.workspace(epic.workspace)} · `}${formatDay(epic.closedOn)} · ${epic.tickets} tickets`, value: formatEffortHours(epic.agentHours), tone: say.tone(epic.workspace) })),
    },
  };
}

function milestones(report: WrappedReport, say: Masks): Draft | null {
  if (report.milestones.length === 0) return null;
  const criteria = total(report.milestones.map((row) => row.criteria));
  const verified = total(report.milestones.map((row) => row.verified));
  return {
    id: "milestones",
    name: "Milestones",
    kicker: "Milestones reached",
    hero: `${verified} of ${criteria}`,
    unit: "criteria verified",
    headline: `${plural(report.milestones.length, "milestone")} reached. ${verified === criteria ? "Every criterion has evidence behind it." : `${plural(criteria - verified, "criterion", "criteria")} closed without a verified mark.`}`,
    facts: [],
    visual: {
      kind: "list",
      rows: [...report.milestones].sort((a, b) => a.reachedOn.localeCompare(b.reachedOn)).map((row) => ({ title: say.title(row.workspace, row.ref, row.title), meta: `${report.edition === "workspace" ? "" : `${say.workspace(row.workspace)} · `}${formatDay(row.reachedOn)}`, value: `${row.verified} of ${row.criteria}`, tone: say.tone(row.workspace), checks: { met: row.verified, of: row.criteria } })),
    },
  };
}

function bursts(report: WrappedReport): Draft | null {
  const top = report.bursts.reduce<WrappedReport["bursts"][number] | null>((best, burst) => (best === null || burst.done > best.done ? burst : best), null);
  if (!top) return null;
  return {
    id: "bursts",
    name: "Bursts",
    kicker: "Biggest burst",
    hero: String(top.done),
    unit: `tickets in ${top.days} days`,
    headline: `${formatDayRange(top.from, top.to)}. The best day finished ${top.best.done}, on ${formatDay(top.best.date)}.`,
    facts: [
      { label: "Agent time in it", value: formatEffortHours(top.agentHours) },
      { label: "Pace against the year", value: formatMultiple(top.done / top.days / (report.now.done / report.period.days)) },
    ],
    visual: {
      kind: "bars",
      caption: "Tickets finished in each burst",
      rows: [...report.bursts].sort((a, b) => b.done - a.done).map((burst, index) => ({ label: formatDayRange(burst.from, burst.to), value: burst.done, text: String(burst.done), detail: `${formatNumber(burst.done / burst.days)} a day`, tone: index === 0 ? "accent" : "other" })),
    },
  };
}

function peak(report: WrappedReport, say: Masks): Draft | null {
  if (!report.peak) return null;
  const { lanes, count, date, time } = report.peak;
  const names = [...new Set(lanes.map((lane) => lane.workspace))];
  const hours = total(lanes.map((lane) => lane.to - lane.from)) / 60;
  return {
    id: "peak",
    name: "Peak",
    kicker: "Most at once",
    hero: String(count),
    unit: "agents working",
    headline: `${formatDay(date)}, ${time}${names.length > 1 ? `, in ${names.length} workspaces at the same moment` : ""}.`,
    facts: [
      { label: "Agent time round that moment", value: formatEffortHours(hours) },
    ],
    visual: {
      kind: "lanes",
      moment: time,
      lanes: lanes.map((lane) => ({ tone: say.tone(lane.workspace), from: lane.from, to: lane.to })),
      legend: names.map((slug) => {
        const own = lanes.filter((lane) => lane.workspace === slug).length;
        return { label: say.workspace(slug), value: own, text: String(own), tone: say.tone(slug) };
      }),
    },
  };
}

function record(report: WrappedReport): Draft | null {
  const { record: paper } = report;
  if (!paper || paper.comments === 0) return null;
  const decided = paper.approved + paper.sentBack;
  return {
    id: "record",
    name: "Paper trail",
    kicker: "Written down",
    hero: whole(paper.comments),
    unit: "comments",
    headline: `About ${formatNumber(paper.comments / report.now.done)} for every finished ticket, so the reasons are still there to read.`,
    facts: [],
    visual: {
      kind: "receipt",
      lines: [
        { label: "Comments", value: whole(paper.comments) },
        { label: "Documents written", value: whole(paper.documents) },
        { label: "Evidence files attached", value: whole(paper.files) },
        { label: "Approvals given", value: whole(paper.approved) },
        { label: "Sent back for changes", value: whole(paper.sentBack) },
      ],
      total: decided === 0 ? null : { label: "Decisions only you could make", value: whole(decided) },
    },
  };
}

function extremes(report: WrappedReport, say: Masks): Draft | null {
  const { fastest, marathon } = report;
  if (!fastest || !marathon) return null;
  const line = (row: typeof fastest) => ({ title: say.title(row.workspace, row.ref, row.title), meta: say.ref(row.workspace, row.ref), value: formatHours(row.hours), tone: say.tone(row.workspace) });
  return {
    id: "extremes",
    name: "Extremes",
    kicker: "Fastest and longest",
    hero: formatHours(fastest.hours),
    unit: "start to finish",
    headline: `The fastest ticket. The longest one took ${formatHours(marathon.hours)} of agent time, ${whole(marathon.hours / fastest.hours)} times as much.`,
    facts: [],
    visual: { kind: "list", rows: [{ ...line(fastest), meta: `Fastest · ${line(fastest).meta}` }, { ...line(marathon), meta: `Longest · ${line(marathon).meta}` }] },
  };
}

function rhythm(report: WrappedReport): Draft | null {
  const busy = busiestHour(report);
  if (!busy) return null;
  return {
    id: "rhythm",
    name: "Rhythm",
    kicker: "Peak shipping hour",
    hero: `${busy.weekday.slice(0, 3)} ${busy.hour}`,
    unit: "",
    headline: `${plural(busy.count, "ticket")} finished in that hour of the week. ${formatPercent(busy.night)} of the year landed between 10 pm and 6 am.`,
    facts: [
      { label: "At night", value: formatPercent(busy.night) },
      { label: "On weekends", value: formatPercent(busy.weekend) },
    ],
    visual: { kind: "heat", cells: report.rhythm },
  };
}

function returns(report: WrappedReport, say: Masks, hide: Hiding): Draft | null {
  if (!report.returns) return null;
  const { low, high, spend, prorated } = report.returns;
  return {
    id: "return",
    name: "Return",
    kicker: "Return on spend",
    hero: `${formatMultiple(low).replace("×", "")}–${formatMultiple(high)}`,
    unit: "what it cost",
    headline: `The work was worth ${formatMultiple(low)} the spend by the time agents worked, and ${formatMultiple(high)} by the effort you planned.`,
    facts: [],
    visual: {
      kind: "range",
      low,
      high,
      money: hide.money ? [] : [
        { label: "Spent", value: spend, text: say.money(spend), tone: "other" },
        { label: "Worth, by time worked", value: low * spend, text: say.money(low * spend), tone: "accent" },
        { label: "Worth, by effort planned", value: high * spend, text: say.money(high * spend), tone: "accent" },
      ],
    },
    note: prorated ? "Spend is shared between workspaces by agent hours." : null,
  };
}

function tokens(report: WrappedReport, say: Masks): Draft | null {
  if (!report.tokens) return null;
  const row = report.tokens;
  const all = allTokens(row);
  const detail = (value: number): string => formatPercent(value / all, value / all < 0.01 ? 1 : 0);
  return {
    id: "tokens",
    name: "Tokens",
    kicker: "Tokens",
    hero: formatTokens(all),
    unit: "tokens",
    headline: `${formatPercent(cacheHits(row), 1)} of what was read came from cache. The heaviest day was ${formatDay(row.heaviest.date)}, with ${formatTokens(row.heaviest.tokens)}.`,
    facts: [],
    visual: {
      kind: "receipt",
      lines: [
        { label: "Read from cache", value: formatTokens(row.cacheRead), detail: detail(row.cacheRead) },
        { label: "Written to cache", value: formatTokens(row.cacheWrite), detail: detail(row.cacheWrite) },
        { label: "Fresh input", value: formatTokens(row.input), detail: detail(row.input) },
        { label: "Output", value: formatTokens(row.output), detail: detail(row.output) },
        { label: "Reasoning", value: formatTokens(row.reasoning), detail: detail(row.reasoning) },
      ],
      total: { label: "Recorded cost", value: say.money(row.cost) },
    },
    note: row.since ? `Recorded since ${formatDay(row.since)}.` : null,
    local: true,
  };
}

// ---- the AI edition's own

function workWeeks(report: WrappedReport): Draft | null {
  if (!report.fleet) return null;
  const weeks = report.now.agentHours / WORK_WEEK;
  const change = yearOnYear(report, (figures) => figures.agentHours);
  return {
    id: "hours",
    name: "Hours",
    kicker: "Agent time",
    hero: whole(report.now.agentHours),
    unit: "agent hours",
    headline: `${whole(weeks)} working weeks, in a year with ${Math.round(report.period.days / 7)}. ${change ? `${change}.` : `${report.year} is the first year on record.`}`,
    facts: [
      { label: "Full-time people, all year", value: formatNumber(weeks / (report.period.days / 7)) },
      { label: "For each finished ticket", value: formatHours(report.now.agentHours / report.now.done) },
    ],
    visual: monthsVisual(report, "agentHours"),
    note: "A working week is 40 hours.",
  };
}

function lanesSplit(report: WrappedReport): Draft | null {
  if (!report.fleet || report.fleet.orchestratorHours === 0) return null;
  const { orchestratorHours, workerHours, harnesses } = report.fleet;
  const all = orchestratorHours + workerHours;
  return {
    id: "lanes",
    name: "Who did what",
    kicker: "Workers and orchestrators",
    hero: formatPercent(orchestratorHours / all),
    unit: "spent directing",
    headline: `Orchestrators spent ${formatEffortHours(orchestratorHours)} handing out and checking work. Workers did the other ${formatEffortHours(workerHours)}.`,
    facts: [],
    visual: {
      kind: "splits",
      splits: [
        { title: "By role", parts: [{ label: "Workers", value: workerHours, text: formatEffortHours(workerHours), tone: "s1" }, { label: "Orchestrators", value: orchestratorHours, text: formatEffortHours(orchestratorHours), tone: "s2" }] },
        { title: "By harness", parts: harnesses.map((row, index) => ({ label: row.label, value: row.agentHours, text: formatEffortHours(row.agentHours), tone: SLOTS[index] ?? "other" })) },
      ],
    },
  };
}

const modelTone = (id: string): Tone => SLOTS[MODEL_SLOTS.indexOf(id)] ?? "other";

function models(report: WrappedReport): Draft | null {
  const top = report.fleet?.models[0];
  if (!report.fleet || !top) return null;
  const all = total(report.fleet.models.map((row) => row.agentHours)) + report.fleet.unloggedHours;
  return {
    id: "models",
    name: "Models",
    kicker: "Most used model",
    hero: formatPercent(top.agentHours / all),
    unit: top.label,
    headline: `${top.label} worked ${formatEffortHours(top.agentHours)} over ${whole(top.attempts)} attempts, and finished ${formatPercent(top.completed / top.attempts)} of them.`,
    facts: [],
    visual: {
      kind: "bars",
      caption: "Agent hours, and attempts that finished the job",
      rows: [
        ...report.fleet.models.map((row) => ({ label: row.label, value: row.agentHours, text: formatEffortHours(row.agentHours), detail: `${formatPercent(row.completed / row.attempts)} finished`, tone: modelTone(row.id) })),
        ...(report.fleet.unloggedHours > 0 ? [{ label: "No model logged", value: report.fleet.unloggedHours, text: formatEffortHours(report.fleet.unloggedHours), tone: "other" as const }] : []),
      ],
    },
  };
}

/** The model family with the most hours in a quarter (0 to 3), or null when nothing ran. */
export function leader(report: WrappedReport, quarter: number): { label: string; share: number } | null {
  if (!report.fleet) return null;
  const inQuarter = (months: readonly number[]): number => total(months.slice(quarter * 3, quarter * 3 + 3));
  const all = total(report.fleet.models.map((row) => inQuarter(row.months))) + inQuarter(report.fleet.unloggedMonths);
  if (all === 0) return null;
  const top = report.fleet.models.reduce((best, row) => (inQuarter(row.months) > inQuarter(best.months) ? row : best));
  return { label: top.label, share: inQuarter(top.months) / all };
}

/** "Opus" for Claude Opus, where the maker goes without saying. */
const family = (label: string): string => label.replace(/^(Claude|GPT) /, "");

function shift(report: WrappedReport): Draft | null {
  const quarters = [0, 1, 2, 3].map((quarter) => leader(report, quarter));
  const known = quarters.filter((quarter) => quarter !== null);
  if (!report.fleet || known.length < 2) return null;
  const [first, last] = [known[0]!, known[known.length - 1]!];
  const changes = known.filter((quarter, index) => index > 0 && quarter.label !== known[index - 1]!.label).length;
  return {
    id: "shift",
    name: "The shift",
    kicker: "Month by month",
    hero: changes === 0 ? formatPercent(last.share) : family(last.label),
    unit: changes === 0 ? `${last.label} in Q4` : `took the lead from ${family(first.label)}`,
    headline: changes === 0 ? `${last.label} led every quarter. Its share went from ${formatPercent(first.share)} to ${formatPercent(last.share)}.` : `${first.label} led the first quarter with ${formatPercent(first.share)} of the hours. ${last.label} led the last with ${formatPercent(last.share)}.`,
    facts: quarters.flatMap((quarter, index) => (quarter ? [{ label: `Q${index + 1}`, value: `${family(quarter.label)} ${formatPercent(quarter.share)}` }] : [])),
    visual: {
      kind: "shift",
      months: 12,
      series: [
        ...report.fleet.models.map((row) => ({ label: row.label, tone: modelTone(row.id), months: row.months })),
        { label: "No model logged", tone: "other" as const, months: report.fleet.unloggedMonths },
      ],
    },
  };
}

function reliability(report: WrappedReport): Draft | null {
  if (!report.fleet || report.fleet.attempts === 0) return null;
  const { outcomes, attempts } = report.fleet;
  const parts: Part[] = [
    { label: "Finished the job", value: outcomes.completed, text: whole(outcomes.completed), tone: "s1" },
    { label: "Handed back", value: outcomes.yielded, text: whole(outcomes.yielded), tone: "s2" },
    { label: "Interrupted", value: outcomes.interrupted, text: whole(outcomes.interrupted), tone: "s4" },
    { label: "Failed", value: outcomes.failed, text: whole(outcomes.failed), tone: "s5" },
  ];
  return {
    id: "reliability",
    name: "Reliability",
    kicker: "Attempts",
    hero: formatPercent(outcomes.completed / attempts),
    unit: "finished the job",
    headline: `${whole(attempts)} attempts. ${whole(outcomes.failed)} failed outright, about one in ${Math.round(attempts / Math.max(1, outcomes.failed))}.`,
    facts: [],
    visual: { kind: "splits", splits: [{ title: "How attempts ended", parts }] },
  };
}

function autopilot(report: WrappedReport): Draft | null {
  const auto = report.fleet?.autopilot;
  if (!auto || auto.runs === 0) return null;
  return {
    id: "autopilot",
    name: "Autopilot",
    kicker: "Landed on autopilot",
    hero: whole(auto.landed),
    unit: "tickets",
    headline: `They came out of ${auto.runs} autopilot runs. You decided ${auto.gatesDecided} gates along the way.`,
    facts: [],
    visual: {
      kind: "receipt",
      lines: [
        { label: "Runs", value: whole(auto.runs) },
        { label: "Tickets a run, on average", value: formatNumber(auto.landed / auto.runs) },
        { label: "Longest run", value: `${auto.longestRunTickets} tickets`, detail: formatEffortHours(auto.longestRunHours) },
        { label: "Gates you decided", value: whole(auto.gatesDecided) },
      ],
      total: { label: "Of the year's tickets", value: formatPercent(auto.landed / report.now.done) },
    },
  };
}

function calibration(report: WrappedReport): Draft | null {
  const row = report.fleet?.calibration;
  if (!row || row.pairs === 0) return null;
  return {
    id: "estimates",
    name: "Estimates",
    kicker: "Actual over estimate",
    hero: formatMultiple(row.medianRatio),
    unit: "the estimate",
    headline: `The middle ticket took ${formatPercent(row.medianRatio)} of the time you gave it. ${formatPercent(row.under / row.pairs)} came in at or under their estimate.`,
    facts: [],
    visual: { kind: "bars", caption: "Tickets by time taken, against the estimate", rows: row.bins.map((bin, index) => ({ label: bin.label, value: bin.count, text: whole(bin.count), tone: index < 3 ? "accent" : "other" })) },
    note: `${whole(row.pairs)} tickets with both an estimate and measured time.`,
  };
}

function equivalents(report: WrappedReport): Draft | null {
  if (!report.fleet) return null;
  const lines = [
    { label: `${whole(report.now.agentHours)} agent hours`, value: `${whole(report.now.agentHours / WORK_WEEK)} working weeks`, detail: "40 h a week" },
    { label: `${whole(report.now.agentHours)} agent hours`, value: `${formatNumber(report.now.agentHours / 24)} days`, detail: "end to end, no sleep" },
    ...(report.tokens ? [{ label: `${formatTokens(report.tokens.output)} output tokens`, value: `${whole(report.tokens.output / NOVEL_TOKENS)} novels`, detail: "90,000 words each" }] : []),
    ...(report.fastest ? [{ label: "Fastest ticket", value: formatHours(report.fastest.hours) }] : []),
    ...(report.marathon ? [{ label: "Longest ticket", value: formatHours(report.marathon.hours) }] : []),
  ];
  const novels = report.tokens ? report.tokens.output / NOVEL_TOKENS : null;
  return {
    id: "receipt",
    name: "In other words",
    kicker: "In other words",
    hero: novels === null ? whole(report.now.agentHours / 24) : whole(novels),
    unit: novels === null ? "days without sleep" : "novels written",
    headline: novels === null ? "That is what the year's agent hours come to, end to end." : `${formatTokens(report.tokens!.output)} output tokens is about ${whole((report.tokens!.output * 0.75) / 1e6)} million words.`,
    facts: [],
    visual: { kind: "receipt", lines, total: null },
    note: "Three quarters of a word a token.",
    local: novels !== null,
  };
}

function archetype(report: WrappedReport): Draft | null {
  if (!report.fleet) return null;
  const all = archetypes(report);
  const mine = all.find((row) => row.met);
  if (!mine) return null;
  return {
    id: "archetype",
    name: "Your type",
    kicker: "What the figures say you are",
    hero: mine.name.replace(/^The /, ""),
    unit: "",
    headline: `${mine.rule}. Yours: ${mine.yours}.`,
    facts: [],
    visual: { kind: "rules", rules: all.map((row) => ({ ...row, met: row === mine })) },
    note: "The first rule your year meets, in this order. No model decided it.",
  };
}

export function buildChapters(report: WrappedReport, hide: Hiding): Chapter[] {
  const say = masks(report, hide);
  const drafts: Record<WrappedReport["edition"], () => (Draft | null)[]> = {
    overall: () => [cover(report, say), volume(report), streak(report), footprint(report, say), epics(report, say), milestones(report, say), bursts(report), peak(report, say), rhythm(report), record(report), returns(report, say, hide), tokens(report, say)],
    workspace: () => [cover(report, say), shareOfYear(report, say), volume(report), mix(report), epics(report, say), milestones(report, say), streak(report), bursts(report), extremes(report, say), rhythm(report), returns(report, say, hide)],
    ai: () => [cover(report, say), workWeeks(report), lanesSplit(report), peak(report, say), models(report), shift(report), reliability(report), autopilot(report), calibration(report), tokens(report, say), returns(report, say, hide), equivalents(report), archetype(report)],
  };
  return drafts[report.edition]().flatMap((draft) => (draft ? [{ note: null, local: false, unit: "", ...draft }] : []));
}

/** "STAPLE · 2026 YEAR IN REVIEW", on everything that leaves the page. */
export const colophon = (year: number): string => `STAPLE · ${year} YEAR IN REVIEW`;

/** What the edition is about, for a title: "All workspaces", "exercises-api", "Your year in AI". */
export function editionTitle(report: Pick<WrappedReport, "edition" | "workspace" | "hub">, hide: Hiding): string {
  if (report.edition === "ai") return "Your year in AI";
  return report.workspace ? masks(report, hide).workspace(report.workspace.slug) : "All workspaces";
}

/** The recap as Markdown: a line for each chapter, its facts under it. */
export function toMarkdown(report: WrappedReport, chapters: readonly Chapter[], hide: Hiding): string {
  const lines = [`# ${report.year} in review: ${editionTitle(report, hide)}`, "", `${formatDayRange(report.period.from, report.period.to)}${report.period.complete ? "" : " (so far)"}`, ""];
  for (const chapter of chapters) {
    if (chapter.id === "cover") continue;
    lines.push(`## ${chapter.name}: ${chapter.hero}${chapter.unit ? ` ${chapter.unit}` : ""}`, "", chapter.headline, "");
    const { visual } = chapter;
    const rows =
      visual.kind === "list" ? visual.rows.map((row) => `${row.title}: ${row.value} (${row.meta})`)
      : visual.kind === "bars" ? visual.rows.map((row) => `${row.label}: ${row.text}${row.detail ? ` (${row.detail})` : ""}`)
      : visual.kind === "range" ? visual.money.map((row) => `${row.label}: ${row.text}`)
      : visual.kind === "receipt" ? [...visual.lines, ...(visual.total ? [visual.total] : [])].map((row) => `${row.label}: ${row.value}`)
      : visual.kind === "splits" ? visual.splits.map((split) => `${split.title}: ${split.parts.map((part) => `${part.label} ${part.text}`).join(", ")}`)
      : [];
    const all = [...chapter.facts.map((fact) => `${fact.label}: ${fact.value}`), ...rows];
    if (all.length > 0) lines.push(...all.map((row) => `- ${row}`), "");
    const small = [chapter.local ? THIS_COMPUTER : null, chapter.note].filter(Boolean).join(". ");
    if (small) lines.push(`_${small.replace(/\.$/, "")}._`, "");
  }
  lines.push("---", colophon(report.year), ...(report.sample ? ["", "Sample figures, not a real year."] : []));
  return `${lines.join("\n")}\n`;
}
