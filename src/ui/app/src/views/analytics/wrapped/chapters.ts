/**
 * THE YEAR AS CHAPTERS: one figure, one sentence, up to four facts and one picture each.
 *
 * Pure: a report and what to hide in, chapters out. The Story, the Wall, the share cards and the
 * Markdown all read these, so they say the same thing in the same words, and hiding names happens
 * once, here, before anything is drawn. A chapter with nothing to say is not in the list.
 */
import { formatCount, formatDay, formatDayRange, formatEffortHours, formatHours, formatMoney, formatMultiple, formatNumber, formatPercent } from "@/components/analytics/format";
import type { CaveatCode } from "@/lib/analytics-api";
import { OUTCOME_WORDS } from "../overview-data";
import { currencySymbol } from "../return-model";
import type { ComparedFigures, Outcome, WrappedReport } from "./types";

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
  | { readonly kind: "range"; readonly measured: number; readonly planned: number | null; /** The same in money, unless it is hidden. */ readonly money: readonly Part[] }
  | { readonly kind: "receipt"; readonly lines: readonly { readonly label: string; readonly value: string; readonly detail?: string }[]; readonly total: { readonly label: string; readonly value: string } | null };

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
const MODEL_SLOTS = ["claude-opus", "codex-gpt", "claude-sonnet", "claude-fable", "gemini"];
/** What the server counts a novel at (`highlights.equivalents.outputTokenNovels`): said, never divided by. */
const NOVEL_TOKENS = 100_000;
const total = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);
const whole = (value: number): string => Math.round(value).toLocaleString("en-US");
const plural = (count: number, one: string, many = `${one}s`): string => `${whole(count)} ${count === 1 ? one : many}`;

/** A year with a few hours in it still says them: "0.4", "7.5", "391". */
const hoursHero = (hours: number): string => (hours < 10 ? formatNumber(hours, 1) : whole(hours));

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

/** A, B … Z, AA, AB …, as a sheet names its columns: a hub of any size has a name for each workspace. */
export function letters(index: number): string {
  const last = String.fromCharCode(65 + (index % 26));
  return index < 26 ? last : letters(Math.floor(index / 26) - 1) + last;
}

/** "$9,640", "€9,640", "CHF 9,640": the sign the currency is written with, or its code and a space. */
export function amountOf(value: number, currency: string): string {
  const sign = currencySymbol(currency);
  return formatMoney(value, /^[a-z]+$/i.test(sign) ? `${sign} ` : sign);
}

/** How names, titles and money are said while something is hidden. */
export function masks(report: Pick<WrappedReport, "hub"> & Partial<Pick<WrappedReport, "workspaces">>, hide: Hiding) {
  const places = new Map(report.hub.map((workspace, index) => [workspace.slug, index]));
  // The five with the most hours have a colour each, so the year's biggest are never the grey ones.
  const ranks = new Map((report.workspaces ?? report.hub).map((workspace, index) => [workspace.slug, index]));
  /** Null for a workspace the hub does not list: it must not pass for the first one. */
  const letter = (slug: string): string | null => {
    const place = places.get(slug);
    return place === undefined ? null : letters(place);
  };
  const masked = (slug: string, ref: string): string => `${letter(slug) ?? "?"}-${/\d+$/.exec(ref)?.[0] ?? "?"}`;
  return {
    workspace: (slug: string): string => (hide.names ? (letter(slug) === null ? "Another workspace" : `Workspace ${letter(slug)}`) : slug),
    /** The prefix names the workspace, so a hidden EXE-412 is A-412. */
    ref: (slug: string, ref: string): string => (hide.names ? masked(slug, ref) : ref),
    title: (slug: string, ref: string, title: string): string => (hide.names ? masked(slug, ref) : title),
    tone: (slug: string): Tone => SLOTS[ranks.get(slug) ?? -1] ?? "other",
  };
}
type Masks = ReturnType<typeof masks>;

/** What limits these figures, among `codes`, as the end of a note. */
const limits = (report: WrappedReport, ...codes: CaveatCode[]): string[] => codes.flatMap((code) => report.limits.filter((limit) => limit.code === code).map((limit) => limit.sentence));
const noteOf = (...parts: (string | null | readonly string[])[]): string | null => parts.flat().filter((part) => part !== null).join(" ") || null;

/** The most bars one picture carries. */
const MOST_BARS = 6;

/** "+143% on 2025", or null with no earlier year to stand on. */
export function yearOnYear(report: WrappedReport, pick: (figures: ComparedFigures) => number): string | null {
  if (!report.before) return null;
  const before = pick(report.before);
  if (before === 0) return null;
  const change = pick(report.now) / before - 1;
  return `${change < 0 ? "−" : "+"}${formatPercent(Math.abs(change))} on ${report.year - 1}`;
}

/** The same as a sentence. A year before with nothing in it is still on record, so it is not called the first. */
function comparedWith(report: WrappedReport, change: string | null): string {
  return change ? `${change}. ` : report.before ? "" : `${report.year} is the first year on record. `;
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
          { label: "Model families", value: String(report.fleet.modelFamilies) },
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
    note: noteOf(report.period.complete ? null : `So far: ${formatDayRange(report.period.from, report.period.to)}.`, limits(report, "workspace_unavailable")),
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
    headline: `${comparedWith(report, change)}${MONTHS[best.month]} was the biggest month, with ${whole(best.done)}.`,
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
  // Work nobody timed has no hours to share out.
  if (hours === 0) return null;
  const rest = report.workspaces.length > MOST_BARS ? report.workspaces.slice(MOST_BARS - 1) : [];
  const shown = rest.length > 0 ? report.workspaces.slice(0, MOST_BARS - 1) : report.workspaces;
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
      rows: [
        ...shown.map((row) => ({ label: say.workspace(row.slug), value: row.agentHours, text: formatEffortHours(row.agentHours), detail: plural(row.done, "ticket"), tone: say.tone(row.slug) })),
        ...(rest.length > 0 ? [{ label: `${rest.length} others`, value: total(rest.map((row) => row.agentHours)), text: formatEffortHours(total(rest.map((row) => row.agentHours))), detail: plural(total(rest.map((row) => row.done)), "ticket"), tone: "other" as const }] : []),
      ],
    },
    note: noteOf(limits(report, "done_without_agent_time")),
  };
}

function shareOfYear(report: WrappedReport, say: Masks): Draft | null {
  if (!report.share || !report.workspace) return null;
  const { slug } = report.workspace;
  const change = yearOnYear(report, (figures) => figures.agentHours);
  const name = say.workspace(slug);
  const split = (own: number, all: number, text: (value: number) => string): Part[] => [
    { label: name, value: own, text: text(own), tone: "accent" },
    { label: "Everything else", value: Math.max(0, all - own), text: text(Math.max(0, all - own)), tone: "other" },
  ];
  return {
    id: "share",
    name: "Share",
    kicker: `Its part of your ${report.year}`,
    hero: formatPercent(report.share.hours),
    unit: "of your agent hours",
    headline: `${formatEffortHours(report.now.agentHours)} went into ${name}${change ? `, ${change}` : ""}. It finished ${formatPercent(report.share.tickets)} of your tickets.`,
    facts: [
      { label: "Tickets finished", value: whole(report.now.done) },
      { label: "Rank by hours", value: `${report.share.rank} of ${report.share.of}` },
      { label: "Epics shipped", value: String(report.now.epicsDone) },
      { label: "Best day", value: report.bestDay ? `${report.bestDay.done} on ${formatDay(report.bestDay.date)}` : "None" },
    ],
    visual: { kind: "splits", splits: [{ title: "Agent hours", parts: split(report.now.agentHours, report.share.hubHours, formatEffortHours) }, { title: "Tickets finished", parts: split(report.now.done, report.share.hubDone, whole) }] },
    note: noteOf(limits(report, "hub_incomplete")),
  };
}

function mix(report: WrappedReport): Draft | null {
  const count = total(report.byKind.map((row) => row.count));
  if (count === 0 || report.byKind.length < 2) return null;
  const { bugsFixed } = report.now;
  const top = report.byKind[0]!;
  const urgent = total(report.byPriority.filter((row) => row.id === "critical" || row.id === "high").map((row) => row.count));
  const parts = (rows: WrappedReport["byKind"]): Part[] => rows.map((row, index) => ({ label: row.label, value: row.count, text: whole(row.count), tone: SLOTS[index] ?? "other" }));
  return {
    id: "mix",
    name: "The mix",
    kicker: "Kinds of work",
    hero: bugsFixed > 0 ? whole(bugsFixed) : formatPercent(top.count / count),
    unit: bugsFixed > 0 ? (bugsFixed === 1 ? "bug fixed" : "bugs fixed") : top.label.toLowerCase(),
    headline: `${bugsFixed > 0 ? `One ticket in ${Math.max(1, Math.round(count / bugsFixed))} was a bug.` : "No bugs on record."} ${formatPercent(urgent / count)} of the work was high priority or critical.`,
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
    headline: `The biggest was ${say.title(first.workspace, first.ref, first.title)}: ${plural(first.tickets, "ticket")}${first.agentHours > 0 ? `, ${formatEffortHours(first.agentHours)} of agent time` : ""}.`,
    facts: [
      { label: "Tickets inside them", value: whole(total(report.epics.map((epic) => epic.tickets))) },
      ...(change ? [{ label: "Against last year", value: change }] : []),
    ],
    visual: {
      kind: "list",
      rows: report.epics.slice(0, 5).map((epic) => ({ title: say.title(epic.workspace, epic.ref, epic.title), meta: `${report.edition === "workspace" ? "" : `${say.workspace(epic.workspace)} · `}${formatDay(epic.closedOn)} · ${plural(epic.tickets, "ticket")}`, value: formatEffortHours(epic.agentHours), tone: say.tone(epic.workspace) })),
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
    // A milestone need not have criteria: then how many were reached is the figure.
    hero: criteria > 0 ? `${verified} of ${criteria}` : String(report.milestones.length),
    unit: criteria > 0 ? "criteria verified" : report.milestones.length === 1 ? "milestone" : "milestones",
    headline: `${plural(report.milestones.length, "milestone")} reached.${criteria === 0 ? "" : verified === criteria ? " Every criterion was verified this year." : ` ${plural(criteria - verified, "criterion", "criteria")} had no verified mark this year.`}`,
    facts: [],
    visual: {
      kind: "list",
      rows: [...report.milestones].sort((a, b) => a.reachedOn.localeCompare(b.reachedOn)).map((row) => ({ title: say.title(row.workspace, row.ref, row.title), meta: `${report.edition === "workspace" ? "" : `${say.workspace(row.workspace)} · `}${formatDay(row.reachedOn)}`, value: row.criteria > 0 ? `${row.verified} of ${row.criteria}` : "", tone: say.tone(row.workspace), ...(row.criteria > 0 ? { checks: { met: row.verified, of: row.criteria } } : {}) })),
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
    unit: `tickets in ${plural(top.days, "day")}`,
    headline: `${formatDayRange(top.from, top.to)}. The best day finished ${top.best.done}, on ${formatDay(top.best.date)}.`,
    facts: [
      { label: "Agent time in it", value: formatEffortHours(top.agentHours) },
      { label: "Pace against the year", value: formatMultiple(top.done / top.days / (report.now.done / report.period.days)) },
    ],
    visual: {
      kind: "bars",
      caption: report.bursts.length > MOST_BARS ? `Tickets finished in the ${MOST_BARS} biggest of ${report.bursts.length} bursts` : "Tickets finished in each burst",
      rows: [...report.bursts].sort((a, b) => b.done - a.done).slice(0, MOST_BARS).map((burst, index) => ({ label: formatDayRange(burst.from, burst.to), value: burst.done, text: String(burst.done), detail: `${formatNumber(burst.done / burst.days)} a day`, tone: index === 0 ? "accent" : "other" })),
    },
  };
}

/** A lane for each agent at the year's busiest moment, and how many more there were than lanes. */
function lanesVisual(peak: NonNullable<WrappedReport["peak"]>, say: Masks): Visual {
  const names = [...new Set(peak.lanes.map((lane) => lane.workspace))];
  const more = peak.count - peak.lanes.length;
  return {
    kind: "lanes",
    moment: peak.time,
    lanes: peak.lanes.map((lane) => ({ tone: say.tone(lane.workspace), from: lane.from, to: lane.to })),
    legend: [
      ...names.map((slug): Part => {
        const own = peak.lanes.filter((lane) => lane.workspace === slug).length;
        return { label: say.workspace(slug), value: own, text: String(own), tone: say.tone(slug) };
      }),
      ...(more > 0 ? [{ label: "Not drawn", value: more, text: String(more), tone: "other" as const }] : []),
    ],
  };
}

function peak(report: WrappedReport, say: Masks): Draft | null {
  if (!report.peak) return null;
  const { lanes, count, date, time, windowMinutes } = report.peak;
  const names = new Set(lanes.map((lane) => lane.workspace)).size;
  const all = lanes.length === count;
  return {
    id: "peak",
    name: "Peak",
    kicker: "Most at once",
    hero: String(count),
    unit: "agents working",
    headline: `${formatDay(date)}, ${time}${names > 1 ? `, in ${all ? "" : "at least "}${names} workspaces at the same moment` : ""}.`,
    facts: all ? [{ label: `Agent time in the ${formatHours(windowMinutes / 60)} round it`, value: formatEffortHours(total(lanes.map((lane) => lane.to - lane.from)) / 60) }] : [],
    visual: lanesVisual(report.peak, say),
  };
}

function record(report: WrappedReport): Draft | null {
  const { record: paper, gates } = report;
  if (!paper || paper.comments === 0) return null;
  return {
    id: "record",
    name: "Paper trail",
    kicker: "Written down",
    hero: whole(paper.comments),
    unit: paper.comments === 1 ? "comment" : "comments",
    headline: report.now.done > 0 ? `About ${formatNumber(paper.comments / report.now.done)} for every finished ticket, so the reasons are still there to read.` : "So the reasons are still there to read.",
    facts: [],
    visual: {
      kind: "receipt",
      lines: [
        { label: "Comments", value: whole(paper.comments) },
        { label: "Documents written", value: whole(paper.documents) },
        { label: "Evidence files attached", value: whole(paper.files) },
        ...(gates > 0 ? [{ label: "Approval gates decided", value: whole(gates) }] : []),
      ],
      total: null,
    },
  };
}

function extremes(report: WrappedReport, say: Masks): Draft | null {
  const { fastest, marathon } = report;
  if (!fastest || !marathon) return null;
  const line = (what: string, row: typeof fastest, value: string) => ({ title: say.title(row.workspace, row.ref, row.title), meta: `${what} · ${say.ref(row.workspace, row.ref)}`, value, tone: say.tone(row.workspace) });
  return {
    id: "extremes",
    name: "Extremes",
    kicker: "Fastest and longest",
    hero: formatHours(fastest.hours),
    unit: "start to finish",
    headline: `The fastest ticket, by the clock. The longest one took ${formatEffortHours(marathon.hours)} of agent time.`,
    facts: [],
    visual: { kind: "list", rows: [line("Fastest", fastest, formatHours(fastest.hours)), line("Longest", marathon, formatEffortHours(marathon.hours))] },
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

/** "2.1–4.9×", the smaller first whichever way it was counted, or the one there is. */
export function returnRange({ measured, planned }: NonNullable<WrappedReport["returns"]>): string {
  if (!planned) return formatMultiple(measured.multiple);
  const [low, high] = [measured.multiple, planned.multiple].sort((a, b) => a - b) as [number, number];
  const [from, to] = [formatMultiple(low), formatMultiple(high)];
  return from === to ? to : `${from.replace("×", "")}–${to}`;
}

function returns(report: WrappedReport, hide: Hiding): Draft | null {
  if (!report.returns) return null;
  const { measured, planned, spend, currency, ownTime, prorated, localOnly, invoice } = report.returns;
  const amount = (label: string, value: number, tone: Tone): Part => ({ label, value, text: amountOf(value, currency), tone });
  return {
    id: "return",
    name: "Return",
    kicker: "Return on spend",
    hero: returnRange(report.returns),
    unit: "what it cost",
    headline: `The work was worth ${formatMultiple(measured.multiple)} the spend by the time agents worked${planned ? `, and ${formatMultiple(planned.multiple)} by the effort you planned` : ""}.`,
    facts: [],
    visual: {
      kind: "range",
      measured: measured.multiple,
      planned: planned?.multiple ?? null,
      money: hide.money ? [] : [amount("Spent", spend, "other"), amount("Worth, by time worked", measured.worth, "accent"), ...(planned ? [amount("Worth, by effort planned", planned.worth, "accent")] : [])],
    },
    local: Boolean(localOnly),
    note: noteOf(ownTime ? "The spend counts your own time beside the AI bill." : null, prorated ? "Spend is this workspace’s allocated share." : null,
      localOnly ? "This computer only for automatic charges." : null, invoice ? "Includes reconciled invoices." : null, limits(report, "default_cost_model", "no_ai_spend")),
  };
}

function tokens(report: WrappedReport, hide: Hiding): Draft | null {
  if (!report.tokens) return null;
  const row = report.tokens;
  const line = (label: string, value: number | null) => (value === null ? [] : [{ label, value: formatTokens(value), detail: formatPercent(value / row.total, value / row.total < 0.01 ? 1 : 0) }]);
  const said = [
    row.cacheHitRate === null ? null : `${formatPercent(row.cacheHitRate, 1)} of what was read came from cache.`,
    row.heaviest ? `The heaviest day was ${formatDay(row.heaviest.date)}, with ${formatTokens(row.heaviest.tokens)}.` : null,
  ];
  return {
    id: "tokens",
    name: "Tokens",
    kicker: "Tokens",
    hero: formatTokens(row.total),
    unit: "tokens",
    headline: noteOf(...said) ?? "Everything the agents on this computer read and wrote.",
    facts: [],
    visual: {
      kind: "receipt",
      lines: [...line("Read from cache", row.cacheRead), ...line("Written to cache", row.cacheWrite), ...line("Fresh input", row.input), ...line("Output", row.output), ...line("Reasoning", row.reasoning)],
      // Hidden money is left out, not blacked out: a line that says "hidden" says there was one.
      total: hide.money || !row.cost ? null : { label: "Recorded cost", value: amountOf(row.cost.amount, row.cost.currency) },
    },
    note: noteOf(row.since ? `Recorded since ${formatDay(row.since)}.` : null, limits(report, "local_usage_partial"), hide.money ? null : limits(report, "local_cost_mixed_currencies", "local_cost_session_snapshot", "local_cost_estimated")),
    local: true,
  };
}

// ---- the AI edition's own

function workWeeks(report: WrappedReport): Draft | null {
  if (!report.fleet || report.now.agentHours === 0) return null;
  const { workWeeks: weeks, weekHours } = report.equivalents;
  const change = yearOnYear(report, (figures) => figures.agentHours);
  const { done } = report.now;
  return {
    id: "hours",
    name: "Hours",
    kicker: "Agent time",
    hero: hoursHero(report.now.agentHours),
    unit: "agent hours",
    headline: `${weeks < 10 ? formatNumber(weeks) : whole(weeks)} working weeks, in ${plural(Math.max(1, Math.round(report.period.days / 7)), "week")} on the calendar. ${comparedWith(report, change)}`.trim(),
    facts: [
      { label: report.period.complete ? "Full-time people, all year" : "Full-time people, so far", value: formatNumber(weeks / (report.period.days / 7)) },
      ...(done > 0 ? [{ label: "For each finished ticket", value: formatHours(report.now.agentHours / done) }] : []),
    ],
    visual: monthsVisual(report, "agentHours"),
    note: noteOf(`A working week is ${weekHours} hours.`, limits(report, "capped_attempts")),
  };
}

function lanesSplit(report: WrappedReport): Draft | null {
  if (!report.fleet || report.fleet.orchestratorHours === 0) return null;
  const { orchestratorHours, workerHours, harnesses } = report.fleet;
  const all = orchestratorHours + workerHours;
  const hours = (label: string, value: number, tone: Tone): Part[] => (value >= 0.1 ? [{ label, value, text: formatEffortHours(value), tone }] : []);
  const byHarness = [
    ...harnesses.slice(0, SLOTS.length).flatMap((row, index) => hours(row.label, row.agentHours, SLOTS[index]!)),
    ...hours("Others", total(harnesses.slice(SLOTS.length).map((row) => row.agentHours)), "other"),
    ...hours("Not logged", all - total(harnesses.map((row) => row.agentHours)), "other"),
  ];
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
        ...(byHarness.length > 0 ? [{ title: "By harness", parts: byHarness }] : []),
      ],
    },
  };
}

const modelTone = (id: string): Tone => SLOTS[MODEL_SLOTS.indexOf(id)] ?? "other";

function models(report: WrappedReport): Draft | null {
  const top = report.fleet?.models[0];
  if (!report.fleet || !top || top.agentHours === 0) return null;
  const all = total(report.fleet.models.map((row) => row.agentHours)) + report.fleet.unloggedHours;
  return {
    id: "models",
    name: "Models",
    kicker: "Most used model",
    hero: formatPercent(top.agentHours / all),
    unit: top.label,
    headline: `${top.label} worked ${formatEffortHours(top.agentHours)} over ${plural(top.attempts, "attempt")}, and finished ${formatPercent(top.completed / Math.max(1, top.attempts))} of them.`,
    facts: [],
    visual: {
      kind: "bars",
      caption: "Agent hours, and attempts that finished the job",
      rows: [
        ...report.fleet.models.map((row) => ({ label: row.label, value: row.agentHours, text: formatEffortHours(row.agentHours), detail: `${formatPercent(row.completed / Math.max(1, row.attempts))} finished`, tone: modelTone(row.id) })),
        ...(report.fleet.unloggedHours > 0 ? [{ label: "No model logged", value: report.fleet.unloggedHours, text: formatEffortHours(report.fleet.unloggedHours), tone: "other" as const }] : []),
      ],
    },
    note: noteOf(limits(report, "no_model")),
  };
}

type FleetModel = NonNullable<WrappedReport["fleet"]>["models"][number];

/** The model family with the most hours in a quarter (0 to 3), or null when no model was logged. */
export function leader(report: WrappedReport, quarter: number): { label: string; share: number } | null {
  if (!report.fleet) return null;
  const inQuarter = (months: readonly number[]): number => total(months.slice(quarter * 3, quarter * 3 + 3));
  const all = total(report.fleet.models.map((row) => inQuarter(row.months))) + inQuarter(report.fleet.unloggedMonths);
  const top = report.fleet.models.reduce<FleetModel | null>((best, row) => (best === null || inQuarter(row.months) > inQuarter(best.months) ? row : best), null);
  // Hours that logged no model have no leader.
  if (top === null || inQuarter(top.months) === 0) return null;
  return { label: top.label, share: inQuarter(top.months) / all };
}

/** "Opus" for Claude Opus, where the maker goes without saying. */
const family = (label: string): string => label.replace(/^(Claude|GPT) /, "");

function shift(report: WrappedReport): Draft | null {
  const quarters = [0, 1, 2, 3].map((quarter) => leader(report, quarter));
  const known = quarters.flatMap((quarter, index) => (quarter ? [{ ...quarter, name: `Q${index + 1}` }] : []));
  if (!report.fleet || known.length < 2) return null;
  const [first, last] = [known[0]!, known[known.length - 1]!];
  const changes = known.filter((quarter, index) => index > 0 && quarter.label !== known[index - 1]!.label).length;
  const same = first.label === last.label;
  return {
    id: "shift",
    name: "The shift",
    kicker: "Month by month",
    hero: same ? formatPercent(last.share) : family(last.label),
    unit: same ? `${last.label} in ${last.name}` : `took the lead from ${family(first.label)}`,
    headline: same
      ? `${last.label} led ${changes > 0 ? `${first.name} and ${last.name}` : known.length === 4 ? "every quarter" : `from ${first.name} to ${last.name}`}. Its share went from ${formatPercent(first.share)} to ${formatPercent(last.share)}.`
      : `${first.label} led ${first.name} with ${formatPercent(first.share)} of the hours. ${last.label} led ${last.name} with ${formatPercent(last.share)}.`,
    facts: quarters.flatMap((quarter, index) => (quarter ? [{ label: `Q${index + 1}`, value: `${family(quarter.label)} ${formatPercent(quarter.share)}` }] : [])),
    visual: {
      kind: "shift",
      months: 12,
      series: [
        ...report.fleet.models.map((row) => ({ label: row.label, tone: modelTone(row.id), months: row.months })),
        ...(report.fleet.unloggedHours > 0 ? [{ label: "No model logged", tone: "other" as const, months: report.fleet.unloggedMonths }] : []),
      ],
    },
    note: noteOf(limits(report, "no_model")),
  };
}

const OUTCOME_TONES: readonly (readonly [Outcome, Tone])[] = [["completed", "s1"], ["yielded", "s2"], ["interrupted", "s4"], ["failed", "s5"], ["orphaned", "other"]];
/** Attempts that ended, out of which the share that finished is taken. */
export const endedAttempts = (fleet: NonNullable<WrappedReport["fleet"]>): number => total(Object.values(fleet.outcomes));

function reliability(report: WrappedReport): Draft | null {
  if (!report.fleet) return null;
  const { outcomes, stillRunning } = report.fleet;
  const ended = endedAttempts(report.fleet);
  if (ended === 0) return null;
  const parts = OUTCOME_TONES.flatMap(([id, tone]): Part[] => (outcomes[id] > 0 ? [{ label: OUTCOME_WORDS[id], value: outcomes[id], text: whole(outcomes[id]), tone }] : []));
  return {
    id: "reliability",
    name: "Reliability",
    kicker: "Attempts",
    hero: formatPercent(outcomes.completed / ended),
    unit: "finished the job",
    headline: `${plural(ended, "attempt")} ended. ${outcomes.failed === 0 ? "None failed outright." : `${whole(outcomes.failed)} failed outright, about one in ${whole(ended / outcomes.failed)}.`}`,
    facts: [],
    visual: { kind: "splits", splits: [{ title: "How attempts ended", parts }] },
    note: stillRunning > 0 ? `${plural(stillRunning, "attempt")} had not ended and ${stillRunning === 1 ? "is" : "are"} not counted.` : null,
  };
}

function autopilot(report: WrappedReport): Draft | null {
  const auto = report.fleet?.autopilot;
  if (!auto || auto.runs === 0) return null;
  const { done } = report.now;
  return {
    id: "autopilot",
    name: "Autopilot",
    kicker: "Landed on autopilot",
    hero: whole(auto.landed),
    unit: auto.landed === 1 ? "ticket" : "tickets",
    headline: `They came out of ${plural(auto.runs, "autopilot run")}. The longest one landed ${plural(auto.longestRunTickets, "ticket")}${auto.longestRunHours ? ` in ${formatEffortHours(auto.longestRunHours)}` : ""}.`,
    facts: [],
    visual: {
      kind: "receipt",
      lines: [
        { label: "Runs", value: whole(auto.runs) },
        { label: "Tickets a run, on average", value: formatNumber(auto.landed / auto.runs) },
        { label: "Longest run", value: plural(auto.longestRunTickets, "ticket"), ...(auto.longestRunHours ? { detail: formatEffortHours(auto.longestRunHours) } : {}) },
        ...(report.gates > 0 ? [{ label: "Approval gates decided all year", value: whole(report.gates) }] : []),
      ],
      // A ticket can land twice: past the year's own count, a share would say nothing.
      total: auto.landed <= done ? { label: "Of the year's tickets", value: formatPercent(auto.landed / done) } : null,
    },
    local: true,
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
    headline: `The middle ticket took ${formatPercent(row.medianRatio)} of the time you gave it. ${formatPercent(row.under / row.pairs)} took less than their estimate.`,
    facts: [],
    visual: { kind: "bars", caption: "Tickets by time taken, against the estimate", rows: row.bins.map((bin, index) => ({ label: bin.label, value: bin.count, text: whole(bin.count), tone: index < 3 ? "accent" : "other" })) },
    note: `Counted over ${plural(row.pairs, "ticket")} with both an estimate and measured time.`,
  };
}

function equivalents(report: WrappedReport): Draft | null {
  if (!report.fleet || report.now.agentHours === 0) return null;
  const { workWeeks: weeks, weekHours, novels } = report.equivalents;
  const hours = `${hoursHero(report.now.agentHours)} agent hours`;
  const days = report.now.agentHours / 24;
  const output = report.tokens?.output ?? null;
  // Less than one novel is not a figure to lead with.
  const written = novels !== null && novels >= 1 && output !== null ? { novels: hoursHero(novels), output: `${formatTokens(output)} output tokens` } : null;
  return {
    id: "receipt",
    name: "In other words",
    kicker: "In other words",
    hero: written ? written.novels : hoursHero(days),
    unit: written ? "novels written" : "days without sleep",
    headline: written ? `${written.output}, at ${whole(NOVEL_TOKENS)} for a novel.` : "That is what the year's agent hours come to, end to end.",
    facts: [],
    visual: {
      kind: "receipt",
      lines: [
        { label: hours, value: `${hoursHero(weeks)} working weeks`, detail: `${weekHours} h a week` },
        { label: hours, value: `${formatNumber(days)} days`, detail: "end to end, no sleep" },
        ...(written ? [{ label: written.output, value: `${written.novels} novels`, detail: `${whole(NOVEL_TOKENS)} tokens each` }] : []),
        ...(report.fastest ? [{ label: "Fastest ticket", value: formatHours(report.fastest.hours) }] : []),
        ...(report.marathon ? [{ label: "Longest ticket", value: formatEffortHours(report.marathon.hours) }] : []),
      ],
      total: null,
    },
    local: written !== null,
  };
}

/** The year's type as the server worked it out, with the picture its evidence comes from. */
function archetype(report: WrappedReport, say: Masks): Draft | null {
  const mine = report.archetype;
  if (!mine) return null;
  return {
    id: "archetype",
    name: "Your type",
    kicker: "What the figures say you are",
    hero: mine.title,
    headline: `${mine.summary} ${mine.evidence}.`,
    facts: [],
    visual: mine.id === "parallel" && report.peak ? lanesVisual(report.peak, say) : mine.id === "night" ? { kind: "heat", cells: report.rhythm } : monthsVisual(report, mine.id === "builder" ? "agentHours" : "done"),
    note: "Worked out from the year's own figures. No model decided it.",
  };
}

export function buildChapters(report: WrappedReport, hide: Hiding): Chapter[] {
  const say = masks(report, hide);
  const drafts: Record<WrappedReport["edition"], () => (Draft | null)[]> = {
    overall: () => [cover(report, say), volume(report), streak(report), footprint(report, say), epics(report, say), milestones(report, say), bursts(report), peak(report, say), rhythm(report), record(report), returns(report, hide), tokens(report, hide)],
    workspace: () => [cover(report, say), shareOfYear(report, say), volume(report), mix(report), epics(report, say), milestones(report, say), streak(report), bursts(report), extremes(report, say), rhythm(report), returns(report, hide)],
    ai: () => [cover(report, say), workWeeks(report), lanesSplit(report), peak(report, say), models(report), shift(report), reliability(report), autopilot(report), calibration(report), tokens(report, hide), returns(report, hide), equivalents(report), archetype(report, say)],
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
