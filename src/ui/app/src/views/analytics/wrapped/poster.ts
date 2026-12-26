/**
 * WHAT A POSTER IS MADE OF. A poster is a list of marks (rectangles, lines, circles, text) on a
 * 1080 × 1350 sheet, with every colour named by its theme role. `PosterSvg` draws the list on the
 * page and `poster-export.ts` paints the same list on a canvas, so the PNG is the picture that was
 * on screen, with no HTML to rasterise and no library to do it.
 *
 * `summaryPoster` is the year on one sheet, laid out differently for each theme. `chapterCard` is
 * one chapter on one sheet. Type is never under 28 units, which is about 10px on a phone.
 */
import { formatDay, formatDayRange, formatEffortHours, formatHours, formatMultiple, formatPercent } from "@/components/analytics/format";
import { colophon, editionTitle, endedAttempts, formatTokens, masks, returnRange, THIS_COMPUTER, yearOnYear, type Chapter, type Hiding, type Tone, type Visual } from "./chapters";
import type { ThemeSpec } from "./themes";
import type { WrappedReport } from "./types";

export const SHEET = { w: 1080, h: 1350 } as const;

/** A `--w-*` role. `b1` to `b6` are Signal's solid blocks and `on1` to `on6` the text on them. */
export type Ink = "bg" | "ink" | "soft" | "faint" | "rule" | "panel" | "track" | "glow" | "ink2" | Tone | `b${1 | 2 | 3 | 4 | 5 | 6}` | `on${1 | 2 | 3 | 4 | 5 | 6}`;

export type Mark =
  | { readonly t: "rect"; readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly r?: number; readonly fill: Ink; readonly alpha?: number; readonly multiply?: boolean }
  | { readonly t: "line"; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly stroke: Ink; readonly w: number; readonly dash?: readonly [number, number]; readonly alpha?: number }
  | { readonly t: "circle"; readonly cx: number; readonly cy: number; readonly r: number; readonly fill: Ink; readonly alpha?: number; readonly multiply?: boolean }
  | { readonly t: "glow"; readonly cx: number; readonly cy: number; readonly r: number; readonly fill: Ink; readonly alpha: number }
  | { readonly t: "text"; readonly x: number; readonly y: number; readonly text: string; readonly size: number; readonly weight: number; readonly fill: Ink; readonly mono?: boolean; readonly anchor?: "start" | "middle" | "end"; readonly tracking?: number; readonly alpha?: number; readonly multiply?: boolean };

export interface Scene {
  readonly theme: ThemeSpec;
  /** What it says, for a reader who cannot see it and for the file's name. */
  readonly title: string;
  readonly marks: readonly Mark[];
}

type Type = { size: number; weight: number; mono?: boolean; tracking?: number };

/** The families `styles/geist-tokens.css` declares, by the names a canvas needs. */
export const FONT = { sans: '"Geist Sans", Inter, system-ui, sans-serif', mono: '"Geist Mono", ui-monospace, Menlo, monospace' } as const;

let ruler: CanvasRenderingContext2D | null | undefined;
/** How wide a line of text is. Measured where there is a canvas; a fair guess where there is not (tests). */
function widthOf(text: string, type: Type): number {
  if (ruler === undefined) ruler = typeof document === "undefined" ? null : (document.createElement("canvas").getContext?.("2d") ?? null);
  const spacing = (type.tracking ?? 0) * type.size * text.length;
  if (!ruler) return text.length * type.size * (type.mono ? 0.6 : 0.56) + spacing;
  ruler.font = `${type.weight} ${type.size}px ${type.mono ? FONT.mono : FONT.sans}`;
  return ruler.measureText(text).width + spacing;
}
const fit = (text: string, type: Type, width: number): number => Math.min(type.size, (type.size * width) / Math.max(1, widthOf(text, type)));

function clip(text: string, type: Type, width: number): string {
  if (widthOf(text, type) <= width) return text;
  let end = text.length;
  while (end > 1 && widthOf(`${text.slice(0, end).trimEnd()}…`, type) > width) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
}

function wrap(text: string, type: Type, width: number, lines: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (line && widthOf(next, type) > width) {
      out.push(line);
      line = word;
    } else line = next;
  }
  out.push(line);
  if (out.length <= lines) return out;
  return [...out.slice(0, lines - 1), clip(out.slice(lines - 1).join(" "), type, width)];
}

/** A sheet being drawn. Text goes down by its baseline. */
class Sheet {
  readonly marks: Mark[] = [];
  constructor(readonly theme: ThemeSpec) {}
  get base() {
    return this.theme.base;
  }
  rect(x: number, y: number, w: number, h: number, fill: Ink, more: { r?: number; alpha?: number; multiply?: boolean } = {}) {
    if (w > 0 && h > 0) this.marks.push({ t: "rect", x, y, w, h, fill, ...more });
  }
  line(x1: number, y1: number, x2: number, y2: number, stroke: Ink, w = 2, more: { dash?: readonly [number, number]; alpha?: number } = {}) {
    this.marks.push({ t: "line", x1, y1, x2, y2, stroke, w, ...more });
  }
  circle(cx: number, cy: number, r: number, fill: Ink, more: { alpha?: number; multiply?: boolean } = {}) {
    this.marks.push({ t: "circle", cx, cy, r, fill, ...more });
  }
  glow(cx: number, cy: number, r: number, fill: Ink, alpha: number) {
    this.marks.push({ t: "glow", cx, cy, r, fill, alpha });
  }
  text(x: number, y: number, text: string, type: Type, fill: Ink, more: { anchor?: "start" | "middle" | "end"; alpha?: number; multiply?: boolean; max?: number } = {}) {
    const { max, ...rest } = more;
    this.marks.push({ t: "text", x, y, text: max ? clip(text, type, max) : text, fill, ...type, ...rest });
  }
  /** The big figure, as large as the width allows. Answers the size it came out at. */
  numeral(x: number, top: number, text: string, width: number, size: number, fill: Ink): number {
    const { weight, tracking, mono } = this.theme.numeral;
    const fitted = fit(text, { size, weight, tracking, mono }, width);
    const y = top + fitted * 0.72;
    // Two inks, slightly out of register: the second plate goes down first.
    if (this.base === "print") this.text(x + fitted * 0.028, y + fitted * 0.022, text, { size: fitted, weight, tracking, mono }, "accent", { multiply: true });
    this.text(x, y, text, { size: fitted, weight, tracking, mono }, fill, { multiply: this.base === "print" });
    return fitted;
  }
  scene(title: string): Scene {
    return { theme: this.theme, title, marks: this.marks };
  }
}

/** Where the words under a figure sit: clear of a comma's tail, which hangs a seventh of the figure's size below the line. */
const below = (top: number, size: number): number => top + size * 0.87 + 46;

// ------------------------------------------------------------------ the year on one sheet

export interface PosterFacts {
  readonly title: string;
  readonly range: string;
  readonly hero: string;
  readonly unit: string;
  readonly change: string | null;
  readonly stats: readonly { readonly label: string; readonly value: string }[];
  readonly months: readonly number[];
  readonly monthsLabel: string;
  readonly topLabel: string;
  readonly top: readonly { readonly label: string; readonly value: string; readonly tone: Tone }[];
}

export function posterFacts(report: WrappedReport, hide: Hiding): PosterFacts {
  const say = masks(report, hide);
  const { fleet, tokens, returns, peak, streak } = report;
  const ai = report.edition === "ai" && fleet !== null;
  const criteria = report.milestones.reduce((sum, row) => sum + row.criteria, 0);
  const verified = report.milestones.reduce((sum, row) => sum + row.verified, 0);
  const back = returns ? { label: "Return on spend", value: returnRange(returns) } : null;
  const hours = { label: "Agent hours", value: Math.round(report.now.agentHours).toLocaleString("en-US") };
  const shipped = { label: "Epics shipped", value: String(report.now.epicsDone) };
  const run = streak ? { label: "Longest streak", value: `${streak.days} ${streak.days === 1 ? "day" : "days"}` } : null;
  const at = peak ? { label: "Agents at once", value: String(peak.count) } : null;
  const best = report.bestDay ? { label: `Best day, ${formatDay(report.bestDay.date)}`, value: String(report.bestDay.done) } : null;
  const candidates =
    ai && fleet
      ? [
          at,
          endedAttempts(fleet) > 0 ? { label: "Attempts finished", value: formatPercent(fleet.outcomes.completed / endedAttempts(fleet)) } : null,
          tokens ? { label: "Tokens, this computer", value: formatTokens(tokens.total) } : null,
          fleet.autopilot ? { label: "Landed on autopilot", value: fleet.autopilot.landed.toLocaleString("en-US") } : null,
          fleet.calibration ? { label: "Of the estimate", value: formatMultiple(fleet.calibration.medianRatio) } : null,
          back,
          { label: "Agents", value: String(fleet.agents) },
          { label: "Attempts", value: fleet.attempts.toLocaleString("en-US") },
        ]
      : report.share
        ? [{ label: "Of your agent hours", value: formatPercent(report.share.hours) }, hours, shipped, run, report.fastest ? { label: "Fastest ticket", value: formatHours(report.fastest.hours) } : null, back, best]
        : [hours, shipped, run, at, criteria > 0 ? { label: "Criteria verified", value: `${verified} of ${criteria}` } : null, back, best, { label: "Bugs fixed", value: report.now.bugsFixed.toLocaleString("en-US") }];
  return {
    title: editionTitle(report, hide),
    range: formatDayRange(report.period.from, report.period.to),
    hero: Math.round(ai ? report.now.agentHours : report.now.done).toLocaleString("en-US"),
    unit: ai ? "agent hours" : "tickets finished",
    change: yearOnYear(report, (figures) => (ai ? figures.agentHours : figures.done)),
    stats: candidates.filter((stat) => stat !== null).slice(0, 6),
    months: report.months.map((point) => (ai ? point.agentHours : point.done)),
    monthsLabel: ai ? "Agent hours by month" : "Tickets by month",
    topLabel: ai ? "Models by hours" : "Biggest epics",
    top: ai && fleet ? fleet.models.slice(0, 3).map((row, index) => ({ label: row.label, value: formatEffortHours(row.agentHours), tone: (["s1", "s2", "s3"] as const)[index]! })) : report.epics.slice(0, 3).map((row) => ({ label: say.title(row.workspace, row.ref, row.title), value: `${row.tickets} ${row.tickets === 1 ? "ticket" : "tickets"}`, tone: say.tone(row.workspace) })),
  };
}

const LETTERS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
const REG = (size: number, weight = 400): Type => ({ size, weight });
const MONO = (size: number, weight = 400, tracking = 0): Type => ({ size, weight, mono: true, tracking });

function obsidianPoster(sheet: Sheet, facts: PosterFacts, stamp: string) {
  const [left, right] = [72, 1008];
  sheet.glow(930, 90, 820, "glow", 0.55);
  sheet.text(left, 104, facts.title, REG(34, 500), "ink", { max: 560 });
  sheet.text(right, 104, facts.range, REG(30), "soft", { anchor: "end" });
  sheet.line(left, 136, right, 136, "rule");
  const size = sheet.numeral(left - 10, 178, facts.hero, right - left + 10, 350, "ink");
  const under = below(178, size);
  sheet.text(left, under, facts.unit, REG(44, 400), "ink");
  if (facts.change) sheet.text(right, under, facts.change, REG(44, 400), "accent", { anchor: "end" });
  // A thread for each month, with a bead where it ends.
  const [top, base] = [under + 48, 742];
  const max = Math.max(...facts.months, 1);
  facts.months.forEach((value, index) => {
    const x = left + 26 + (index * (right - left - 52)) / 11;
    const y = base - (value / max) * (base - top - 10);
    const peak = value === max;
    sheet.line(x, base, x, y, peak ? "accent" : "ink", peak ? 3 : 2, { alpha: peak ? 1 : 0.55 });
    sheet.circle(x, y, peak ? 11 : 6, peak ? "accent" : "ink");
    sheet.text(x, base + 40, LETTERS[index]!, REG(28), peak ? "accent" : "faint", { anchor: "middle" });
  });
  const cell = (right - left) / 3;
  facts.stats.forEach((stat, index) => {
    const x = left + (index % 3) * cell;
    const y = 822 + Math.floor(index / 3) * 142;
    if (index % 3 === 0) sheet.line(left, y, right, y, "rule");
    sheet.text(x, y + 76, stat.value, { size: fit(stat.value, { size: 68, weight: 300, tracking: -0.04 }, cell - 28), weight: 300, tracking: -0.04 }, "ink");
    sheet.text(x, y + 116, stat.label, REG(fit(stat.label, REG(28), cell - 20)), "soft");
  });
  const list = 822 + Math.ceil(facts.stats.length / 3) * 142;
  sheet.line(left, list, right, list, "rule");
  facts.top.slice(0, 2).forEach((row, index) => {
    const y = list + 54 + index * 50;
    sheet.text(left, y, row.label, REG(32), "ink", { max: 700 });
    sheet.text(right, y, row.value, REG(32), "soft", { anchor: "end" });
  });
  sheet.line(left, 1246, right, 1246, "rule");
  sheet.text(left, 1296, stamp, { size: 28, weight: 500, tracking: 0.12 }, "soft");
}

function cropMarks(sheet: Sheet) {
  for (const [x, y, dx, dy] of [[36, 36, 1, 1], [1044, 36, -1, 1], [36, 1314, 1, -1], [1044, 1314, -1, -1]] as const) {
    sheet.line(x, y, x + dx * 34, y, "ink", 2);
    sheet.line(x, y, x, y + dy * 34, "ink", 2);
  }
}

function printPoster(sheet: Sheet, facts: PosterFacts, stamp: string) {
  const [left, right] = [84, 996];
  sheet.circle(800, 300, 292, "accent", { multiply: true });
  sheet.circle(560, 452, 150, "ink2", { multiply: true });
  // A halftone, thinning out down the sheet.
  for (let row = 0; row < 9; row += 1) for (let column = 0; column < 16; column += 1) sheet.circle(right - column * 22, 640 + row * 22, Math.max(0.6, 6.4 - row * 0.7), "ink", { alpha: 0.8 });
  cropMarks(sheet);
  const [first = "", ...rest] = facts.title.split(" ");
  const heading = facts.title.length > 14 && rest.length > 0 ? [first, rest.join(" ")] : [facts.title];
  const type: Type = { size: 84, weight: 800, tracking: -0.045 };
  const size = Math.min(...heading.map((line) => fit(line, type, 640)));
  heading.forEach((line, index) => sheet.text(left, 150 + index * size, line, { ...type, size }, "ink", { multiply: true }));
  sheet.text(left, 150 + heading.length * size, facts.range, MONO(30, 500), "ink", { multiply: true });
  sheet.numeral(left - 8, 384, facts.hero, right - left, 350, "ink");
  sheet.text(left, 738, facts.unit, { size: 46, weight: 700, tracking: -0.02 }, "ink");
  if (facts.change) {
    const width = widthOf(facts.change, MONO(30, 600)) + 32;
    sheet.rect(left, 758, width, 50, "ink");
    sheet.text(left + 16, 793, facts.change, MONO(30, 600), "bg");
  }
  let y = 858;
  sheet.line(left, y - 28, right, y - 28, "ink", 3);
  for (const stat of facts.stats) {
    const value = MONO(32, 700);
    const label = MONO(30, 400, -0.03);
    y += 12;
    sheet.text(left, y, stat.label, label, "ink");
    sheet.text(right, y, stat.value, value, "ink", { anchor: "end" });
    sheet.line(left + widthOf(stat.label, label) + 18, y - 6, right - widthOf(stat.value, value) - 18, y - 6, "ink", 3, { dash: [3, 9], alpha: 0.6 });
    y += 34;
  }
  sheet.line(left, y, right, y, "ink", 3);
  // The months, set as a bar code: twelve bars, the biggest in the second ink.
  const max = Math.max(...facts.months, 1);
  const [top, base] = [y + 22, 1228];
  facts.months.forEach((value, index) => {
    const step = (right - left) / 12;
    const height = (value / max) * (base - top);
    sheet.rect(left + index * step, base - height, step - 10, height, value === max ? "accent" : "ink");
  });
  sheet.text(left, 1280, stamp, MONO(28, 600, 0.02), "ink");
}

function signalPoster(sheet: Sheet, facts: PosterFacts, stamp: string) {
  const [left, right, gap] = [32, 1048, 16];
  sheet.rect(left, 32, right - left, 508, "b1", { r: 36 });
  sheet.text(76, 104, facts.title, REG(38, 700), "on1", { max: 560 });
  sheet.text(1004, 104, facts.range, REG(30, 600), "on1", { anchor: "end" });
  const size = sheet.numeral(66, 156, facts.hero, 946, 350, "on1");
  const under = below(156, size);
  sheet.text(76, under, facts.unit, { size: 48, weight: 800, tracking: -0.03 }, "on1");
  if (facts.change) sheet.text(1004, under, facts.change, { size: 48, weight: 800, tracking: -0.03 }, "on1", { anchor: "end" });
  const cell = (right - left - gap * 2) / 3;
  facts.stats.forEach((stat, index) => {
    const row = Math.floor(index / 3);
    const x = left + (index % 3) * (cell + gap);
    const y = row === 0 ? 556 : 1026;
    const height = row === 0 ? 190 : 168;
    const block = (["b2", "b4", "b3"] as const)[index];
    const on = (["on2", "on4", "on3"] as const)[index];
    const type: Type = { size: row === 0 ? 92 : 68, weight: 900, tracking: -0.055 };
    sheet.rect(x, y, cell, height, block ?? "panel", { r: 28 });
    sheet.text(x + 26, y + height - 72, stat.value, { ...type, size: fit(stat.value, type, cell - 50) }, on ?? "ink");
    sheet.text(x + 26, y + height - 28, stat.label, REG(fit(stat.label, REG(28, 600), cell - 48), 600), on ?? "soft");
  });
  sheet.rect(left, 762, right - left, 248, "panel", { r: 28 });
  const max = Math.max(...facts.months, 1);
  facts.months.forEach((value, index) => {
    const step = 952 / 12;
    const height = Math.max(4, (value / max) * 158);
    sheet.rect(64 + index * step, 952 - height, step - 12, height, value === max ? "accent" : "ink", { r: 10, alpha: value === max ? 1 : 0.28 });
    sheet.text(64 + index * step + (step - 12) / 2, 990, LETTERS[index]!, REG(28, 700), value === max ? "accent" : "soft", { anchor: "middle" });
  });
  sheet.rect(left, 1210, right - left, 108, "b6", { r: 28 });
  sheet.text(60, 1277, stamp, { size: 34, weight: 800, tracking: 0.02 }, "on6");
}

function swissPoster(sheet: Sheet, facts: PosterFacts, stamp: string) {
  const [left, middle, right] = [64, 330, 1016];
  sheet.rect(left, 64, right - left, 8, "ink");
  sheet.text(left, 128, facts.title, REG(36, 600), "ink", { max: 560 });
  sheet.text(right, 128, facts.range, REG(30), "soft", { anchor: "end" });
  const size = sheet.numeral(left - 8, 200, facts.hero, right - left, 340, "ink");
  const under = below(200, size);
  sheet.text(left, under, facts.unit, REG(44, 600), "ink");
  if (facts.change) sheet.text(right, under, facts.change, REG(44, 600), "accent", { anchor: "end" });
  const label = (y: number, words: string) => {
    sheet.line(left, y, right, y, "rule", 2);
    wrap(words, REG(28, 500), middle - left - 24, 2).forEach((line, index) => sheet.text(left, y + 46 + index * 34, line, REG(28, 500), "soft"));
  };
  const months = Math.max(under + 44, 600);
  label(months, facts.monthsLabel);
  const max = Math.max(...facts.months, 1);
  facts.months.forEach((value, index) => {
    const step = (right - middle) / 12;
    const height = Math.max(2, (value / max) * 150);
    sheet.rect(middle + index * step, months + 176 - height, step - 8, height, "accent", { r: 4, alpha: value === max ? 1 : 0.35 });
    sheet.text(middle + index * step + (step - 8) / 2, months + 212, LETTERS[index]!, REG(28), value === max ? "ink" : "faint", { anchor: "middle" });
  });
  const figures = months + 240;
  label(figures, "In figures");
  const cell = (right - middle) / 2;
  facts.stats.forEach((stat, index) => {
    const x = middle + (index % 2) * cell;
    const y = figures + 66 + Math.floor(index / 2) * 96;
    sheet.text(x, y, stat.value, { size: fit(stat.value, { size: 54, weight: 600, tracking: -0.04 }, cell - 20), weight: 600, tracking: -0.04 }, "ink");
    sheet.text(x, y + 36, stat.label, REG(fit(stat.label, REG(28), cell - 16)), "soft");
  });
  const list = figures + 34 + Math.ceil(facts.stats.length / 2) * 96;
  if (list < 1190) {
    label(list, facts.topLabel);
    facts.top.slice(0, list < 1130 ? 2 : 1).forEach((row, index) => {
      sheet.text(middle, list + 46 + index * 44, row.label, REG(30, 500), "ink", { max: 500 });
      sheet.text(right, list + 46 + index * 44, row.value, REG(30), "soft", { anchor: "end" });
    });
  }
  sheet.rect(left, 1242, right - left, 2, "ink");
  sheet.text(left, 1294, stamp, { size: 28, weight: 600, tracking: 0.06 }, "ink");
}

export function summaryPoster(report: WrappedReport, theme: ThemeSpec, hide: Hiding): Scene {
  const sheet = new Sheet(theme);
  const facts = posterFacts(report, hide);
  const draw = { obsidian: obsidianPoster, print: printPoster, signal: signalPoster, swiss: swissPoster }[theme.base];
  draw(sheet, facts, colophon(report.year));
  return sheet.scene(`${facts.title}, ${report.year} in review: ${facts.hero} ${facts.unit}. ${facts.stats.map((stat) => `${stat.label}: ${stat.value}`).join(". ")}.`);
}

// ------------------------------------------------------------------ one chapter on one sheet

interface Box { x: number; y: number; w: number; h: number }

/** Signal turns through its blocks, chapter by chapter. The same order as `[data-tone]` in the stylesheet. */
export const signalTone = (index: number): 1 | 2 | 3 | 4 | 5 | 6 => ((index % 6) + 1) as 1 | 2 | 3 | 4 | 5 | 6;

export function chapterCard(report: WrappedReport, chapter: Chapter, index: number, theme: ThemeSpec, hide: Hiding): Scene {
  const sheet = new Sheet(theme);
  const { base } = theme;
  const stamp = colophon(report.year);
  const title = editionTitle(report, hide);
  const signal = base === "signal";
  const mono = base === "print";
  const on: Ink = signal ? `on${signalTone(index)}` : "ink";
  const quiet: Ink = signal ? on : "soft";
  const [left, right] = signal ? [76, 1004] : base === "print" ? [84, 996] : [72, 1008];
  if (base === "obsidian") sheet.glow(930, 90, 820, "glow", 0.55);
  if (base === "print") {
    sheet.circle(846, 332, 186, "accent", { multiply: true });
    sheet.circle(684, 424, 84, "ink2", { multiply: true });
    cropMarks(sheet);
  }
  if (signal) sheet.rect(32, 32, 1016, 640, `b${signalTone(index)}`, { r: 36 });
  if (base === "swiss") sheet.rect(left, 64, right - left, 8, "ink");
  sheet.text(left, 130, chapter.kicker, mono ? MONO(34, 700) : REG(36, signal ? 700 : 500), on, { max: 560 });
  sheet.text(right, 130, title, mono ? MONO(30, 500) : REG(30, signal ? 600 : 400), base === "print" ? "ink" : quiet, { anchor: "end", max: 380 });
  if (base === "obsidian") sheet.line(left, 160, right, 160, "rule");
  sheet.numeral(left - 6, 210, chapter.hero, right - left, 300, on);
  // The words stay put however wide the figure was, so a row of cards lines up.
  const foot = 210 + 216 - (chapter.unit ? 0 : 44);
  if (chapter.unit) sheet.text(left, foot + 86, chapter.unit, REG(48, signal ? 800 : base === "obsidian" ? 400 : 600), base === "print" ? "ink" : on);
  const body = REG(34, signal ? 600 : 400);
  wrap(chapter.headline, body, right - left, 3).forEach((line, row) => sheet.text(left, foot + 144 + row * 44, line, body, quiet));
  const frame: Box = { x: left, y: 706, w: right - left, h: 500 };
  if (signal) sheet.rect(32, 688, 1016, 520, "panel", { r: 36 });
  else sheet.line(left, 684, right, 684, base === "print" ? "ink" : "rule", base === "print" ? 3 : 2);
  const inner: Box = signal ? { x: 76, y: 728, w: 928, h: 440 } : { ...frame, y: 722, h: 470 };
  drawVisual(sheet, chapter.visual, inner);
  if (signal) sheet.rect(32, 1224, 1016, 94, "b6", { r: 28 });
  else sheet.line(left, 1240, right, 1240, base === "print" ? "ink" : "rule", base === "print" ? 3 : 2);
  const [y, stampInk]: [number, Ink] = signal ? [1283, "on6"] : [1294, base === "obsidian" ? "soft" : "ink"];
  sheet.text(left, y, stamp, mono ? MONO(28, 600, 0.02) : { size: 28, weight: signal ? 800 : 500, tracking: 0.06 }, stampInk);
  const small = chapter.local ? THIS_COMPUTER : null;
  if (small) sheet.text(right, y, small, mono ? MONO(28, 600, -0.03) : REG(28, 500), stampInk, { anchor: "end" });
  return sheet.scene(`${chapter.kicker}: ${chapter.hero} ${chapter.unit}. ${chapter.headline}`);
}

function drawVisual(sheet: Sheet, visual: Visual, box: Box) {
  const mono = sheet.base === "print";
  const label: Type = mono ? MONO(30, 500, -0.03) : REG(32, 500);
  const value: Type = mono ? MONO(30, 700) : REG(32, 600);
  const small: Type = mono ? MONO(28, 400, -0.03) : REG(28);
  const right = box.x + box.w;
  const swatch = (x: number, y: number, tone: Ink) => sheet.rect(x, y - 20, 20, 20, tone, { r: mono ? 0 : 5 });
  const legend = (y: number, parts: readonly { label: string; text: string; tone: Tone }[]) => {
    let x = box.x;
    let row = y;
    for (const part of parts) {
      const words = `${part.label} ${part.text}`.trim();
      const width = 32 + widthOf(words, small) + 34;
      if (x > box.x && x + width - 34 > right) {
        x = box.x;
        row += 42;
      }
      swatch(x, row, part.tone);
      sheet.text(x + 32, row, words, small, "ink");
      x += width;
    }
    return row;
  };
  switch (visual.kind) {
    case "columns": {
      const max = Math.max(...visual.points.map((point) => point.value), 1);
      const step = box.w / visual.points.length;
      const [top, base] = [box.y + 20, box.y + box.h - 46];
      visual.points.forEach((point, index) => {
        const height = Math.max(point.value > 0 ? 4 : 0, (point.value / max) * (base - top));
        const best = point.value === max;
        sheet.rect(box.x + index * step, base - height, step - 12, height, best ? "accent" : "ink", { r: mono ? 0 : 8, alpha: best || mono ? 1 : 0.32 });
        sheet.text(box.x + index * step + (step - 12) / 2, base + 40, point.label, small, best ? "ink" : "soft", { anchor: "middle" });
      });
      return;
    }
    case "bars": {
      const rows = visual.rows.slice(0, 6);
      const max = Math.max(...rows.map((row) => row.value), 1);
      const step = Math.min(104, box.h / rows.length);
      rows.forEach((row, index) => {
        const y = box.y + index * step + 30;
        sheet.text(box.x, y, row.label, label, "ink", { max: box.w * 0.58 });
        sheet.text(right, y, row.text, value, "ink", { anchor: "end" });
        sheet.rect(box.x, y + 16, box.w, 18, "track", { r: mono ? 0 : 9 });
        sheet.rect(box.x, y + 16, Math.max(8, (row.value / max) * box.w), 18, row.tone, { r: mono ? 0 : 9 });
      });
      return;
    }
    case "splits": {
      let y = box.y;
      const bar = visual.splits.length > 1 ? 56 : 110;
      for (const split of visual.splits) {
        const all = split.parts.reduce((sum, part) => sum + part.value, 0) || 1;
        sheet.text(box.x, y + 28, split.title, small, "soft");
        let x = box.x;
        for (const part of split.parts) {
          const width = (part.value / all) * box.w;
          sheet.rect(x, y + 48, width - 4, bar, part.tone, { r: mono ? 0 : 8 });
          x += width;
        }
        y = legend(y + 48 + bar + 48, split.parts.map((part) => ({ ...part, text: `${part.text}` }))) + 46;
      }
      return;
    }
    case "shift": {
      const step = box.w / visual.months;
      const height = box.h - 120;
      for (let month = 0; month < visual.months; month += 1) {
        const all = visual.series.reduce((sum, row) => sum + (row.months[month] ?? 0), 0);
        let y = box.y + height;
        for (const row of visual.series) {
          const part = all === 0 ? 0 : ((row.months[month] ?? 0) / all) * height;
          y -= part;
          sheet.rect(box.x + month * step, y + 3, step - 6, part - 3, row.tone);
        }
      }
      legend(box.y + height + 56, visual.series.map((row) => ({ label: row.label, text: "", tone: row.tone })));
      return;
    }
    case "calendar": {
      const start = Date.parse(`${visual.from}T00:00:00Z`);
      const lead = (new Date(start).getUTCDay() + 6) % 7;
      const max = Math.max(...visual.days, 1);
      const from = (Date.parse(`${visual.mark.from}T00:00:00Z`) - start) / 86_400_000;
      const to = (Date.parse(`${visual.mark.to}T00:00:00Z`) - start) / 86_400_000;
      // Two rows of half a year: one row of 53 weeks would be too fine to read on a phone.
      const half = 27;
      const cell = box.w / half;
      visual.days.forEach((count, index) => {
        const at = lead + index;
        const week = Math.floor(at / 7);
        const y = box.y + (week >= half ? 7 * 29 + 30 : 0) + (at % 7) * 29;
        const streak = index >= from && index <= to;
        sheet.rect(box.x + (week % half) * cell, y, cell - 6, 24, count === 0 ? "track" : streak ? "accent" : "ink", { r: mono ? 0 : 5, alpha: count === 0 || streak ? 1 : 0.2 + 0.5 * (count / max) });
      });
      sheet.text(box.x, box.y + 7 * 58 + 30 + 38, `${formatDay(visual.mark.from)} to ${formatDay(visual.mark.to)}`, small, "ink");
      return;
    }
    case "list": {
      const rows = visual.rows.slice(0, 5);
      const step = Math.min(118, box.h / rows.length);
      rows.forEach((row, index) => {
        const y = box.y + index * step + 34;
        const taken = widthOf(row.value, value) + 40;
        swatch(box.x, y, row.tone);
        sheet.text(box.x + 38, y, row.title, label, "ink", { max: box.w - 38 - taken });
        sheet.text(right, y, row.value, value, "ink", { anchor: "end" });
        sheet.text(box.x + 38, y + 40, row.meta, small, "soft", { max: box.w - 60 });
      });
      return;
    }
    case "lanes": {
      const start = Math.min(...visual.lanes.map((lane) => lane.from));
      const end = Math.max(...visual.lanes.map((lane) => lane.to));
      const place = (minute: number): number => box.x + ((minute - start) / (end - start || 1)) * box.w;
      const height = box.h - 116;
      const step = height / visual.lanes.length;
      visual.lanes.forEach((lane, index) => sheet.rect(place(lane.from), box.y + 34 + index * step, place(lane.to) - place(lane.from), Math.min(step - 6, 34), lane.tone, { r: mono ? 0 : 8 }));
      sheet.line(place(0), box.y + 6, place(0), box.y + 30 + height, "ink", 3);
      sheet.text(place(0) + 14, box.y + 20, visual.moment, small, "ink");
      legend(box.y + height + 88, visual.legend);
      return;
    }
    case "heat": {
      const max = Math.max(...visual.cells.flat(), 1);
      const step = (box.w - 76) / 24;
      visual.cells.forEach((row, day) => {
        const y = box.y + day * 56;
        sheet.text(box.x, y + 36, ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][day]!, small, "soft");
        row.forEach((count, hour) => {
          sheet.rect(box.x + 76 + hour * step, y, step - 5, 50, "track", { r: mono ? 0 : 6 });
          if (count > 0) sheet.rect(box.x + 76 + hour * step, y, step - 5, 50, "accent", { r: mono ? 0 : 6, alpha: 0.15 + 0.85 * (count / max) });
        });
      });
      [["midnight", 0], ["6 am", 6], ["noon", 12], ["6 pm", 18]].forEach(([words, hour]) => sheet.text(box.x + 76 + (hour as number) * step, box.y + 7 * 56 + 36, words as string, small, "soft"));
      return;
    }
    case "range": {
      if (visual.money.length > 0) {
        drawVisual(sheet, { kind: "bars", caption: "", rows: visual.money }, { ...box, h: 260 });
        box = { ...box, y: box.y + 270 };
      }
      const ends = [visual.measured, ...(visual.planned === null ? [] : [visual.planned])].sort((a, b) => a - b);
      const [low, high] = [ends[0]!, ends[ends.length - 1]!];
      // Break-even stays on the sheet when the work did not reach it.
      const max = Math.max(high, 1) * 1.12;
      const at = (multiple: number): number => box.x + (multiple / max) * box.w;
      const y = box.y + 66;
      sheet.rect(box.x, y, box.w, 34, "track", { r: mono ? 0 : 17 });
      sheet.rect(Math.min(at(low), right - 12), y, Math.max(12, at(high) - at(low)), 34, "accent", { r: mono ? 0 : 17 });
      sheet.line(at(1), y - 16, at(1), y + 50, "ink", 4);
      sheet.text(at(1), y + 88, "1× break-even", small, "ink", { anchor: at(1) < box.x + 120 ? "start" : "middle" });
      const figure: Type = { ...value, size: 38 };
      const near = (x: number): "start" | "middle" | "end" => (x < box.x + 60 ? "start" : x > right - 60 ? "end" : "middle");
      // Two figures too close to stand side by side are said once, over the middle.
      if (ends.length === 1 || at(high) - at(low) < 130) {
        const x = (at(low) + at(high)) / 2;
        const [from, to] = [formatMultiple(low), formatMultiple(high)];
        sheet.text(x, y - 20, from === to ? to : `${from.replace("×", "")}–${to}`, figure, "ink", { anchor: near(x) });
      } else {
        sheet.text(at(low), y - 20, formatMultiple(low), figure, "ink", { anchor: near(at(low)) });
        sheet.text(at(high), y - 20, formatMultiple(high), figure, "ink", { anchor: "end" });
      }
      return;
    }
    case "receipt": {
      const lines = [...visual.lines, ...(visual.total ? [visual.total] : [])];
      const step = Math.min(78, box.h / lines.length);
      lines.forEach((line, index) => {
        const y = box.y + index * step + 40;
        const strong = visual.total !== null && index === lines.length - 1;
        const [a, b] = strong ? [{ ...label, weight: 700 }, { ...value, weight: 800 }] : [label, value];
        if (strong) sheet.line(box.x, y - 46, right, y - 46, "ink", 3);
        sheet.text(box.x, y, line.label, a, "ink");
        sheet.text(right, y, line.value, b, "ink", { anchor: "end" });
        const [from, to] = [box.x + widthOf(line.label, a) + 18, right - widthOf(line.value, b) - 18];
        if (!strong && to > from) sheet.line(from, y - 6, to, y - 6, "ink", 3, { dash: [3, 9], alpha: 0.45 });
      });
      return;
    }
  }
}
