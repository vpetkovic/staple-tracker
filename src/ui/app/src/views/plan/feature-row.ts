/**
 * ONE FEATURE ROW, AS WORDS AND MARKS (Features, unified workflow): what the Roadmap, Not
 * scheduled, History and All workspaces print for a row, an idea's and a plain epic's alike. Its
 * ring and title weight, at most one cue and one chip beside the title, its stage, its progress,
 * the one signal its Next cell leads with (and the rest, for the tooltip), and its date words.
 * Pure, so every rule is pinned without a DOM; it computes no percent: each one is the server's.
 */
import type { IdeaData, PlainEpicFeatureData } from "../../lib/plan-types.js";
import type { UnifiedRow } from "./roadmap-model";
import { daysSince } from "./roadmap-model";
import { dayLabel } from "./plan-model";
import { stepLabel } from "./plan-tree";

/** What a row's ring draws: filled to the server's percent, an empty ring, the dashed thinking ring, or the shipped check. */
export type RingKind = "filled" | "hollow" | "dashed" | "check";

export interface RowRing {
  kind: RingKind;
  /** A filled ring's tone: `live` while work under it is being done now (the in-progress blue), else `quiet`. */
  tone: "live" | "quiet" | null;
  /** The server's percent; null on a started row that has none (the ring then shows a centre dot). */
  percent: number | null;
}

/** How a row's title reads: medium and foreground while it moves, regular otherwise, secondary while it is thought or done. */
export interface TitleCue {
  strong: boolean;
  quiet: boolean;
}

const idea = (row: UnifiedRow): IdeaData | null => (row.item.kind === "idea" ? row.item.idea : null);
const epic = (row: UnifiedRow): PlainEpicFeatureData | null => (row.item.kind === "epic" ? row.item.feature : null);

/** The server's percent for the row: an idea's, or a plain epic's when it has tasks. */
export function rowPercent(row: UnifiedRow): number | null {
  const plain = epic(row);
  if (plain) return plain.leaves > 0 ? plain.percent : null;
  return idea(row)?.percent ?? null;
}

export function rowRing(row: UnifiedRow): RowRing {
  if (row.state === "shipped") return { kind: "check", tone: null, percent: null };
  if (row.state === "raw" || row.state === "exploring") return { kind: "dashed", tone: null, percent: null };
  if (row.state === "started") return { kind: "filled", tone: row.underway ? "live" : "quiet", percent: rowPercent(row) };
  // Shaped, a plain epic nothing under has begun, or dropped.
  return { kind: "hollow", tone: null, percent: null };
}

export function titleCue(row: UnifiedRow): TitleCue {
  const ring = rowRing(row);
  return { strong: ring.kind === "filled", quiet: ring.kind === "dashed" || ring.kind === "check" || row.where !== null };
}

/** What a row needs to know beyond itself: the plan's day, and a horizon's date (a plain epic is overdue once its horizon's date passes). */
export interface RowContext {
  today: string;
  horizonDate?: (horizonId: string) => string | null;
}

const open = (row: UnifiedRow) => row.state !== "shipped" && row.state !== "dropped";

/** Whether the next step is the person's: only what the server says (`nextStep.who`). */
export function needsYou(row: UnifiedRow): boolean {
  return open(row) && idea(row)?.nextStep?.who === "person";
}

/** Past its date while it is open: an idea's own `late`, a plain epic's horizon date before today. */
export function overdue(row: UnifiedRow, context: RowContext): boolean {
  if (!open(row)) return false;
  const one = idea(row);
  if (one) return one.late;
  const plain = epic(row)!;
  if (plain.horizonId === null) return false;
  const date = context.horizonDate?.(plain.horizonId) ?? null;
  return date !== null && date < context.today;
}

export function startOverdue(row: UnifiedRow): boolean {
  return open(row) && (idea(row)?.notStarted ?? false);
}

export function blocked(row: UnifiedRow): boolean {
  const one = idea(row);
  if (!open(row) || !one) return false;
  return one.blockedBy.length > 0 || (one.heldBy?.blockers.length ?? 0) > 0;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** The one cue beside the title, first match: Needs you, Overdue, Start overdue, Blocked, then the open questions. */
export type CueTone = "you" | "late" | "warn";
export interface RowCue {
  text: string;
  tone: CueTone;
}

export function rowCue(row: UnifiedRow, context: RowContext): RowCue | null {
  if (needsYou(row)) return { text: "Needs you", tone: "you" };
  if (overdue(row, context)) return { text: "Overdue", tone: "late" };
  if (startOverdue(row)) return { text: "Start overdue", tone: "warn" };
  if (blocked(row)) return { text: "Blocked", tone: "late" };
  const questions = open(row) ? (idea(row)?.openQuestions ?? 0) : 0;
  if (questions > 0) return { text: plural(questions, "question"), tone: "warn" };
  return null;
}

/** The one chip beside the title, first match: where a sub-feature is carried instead, research, the parent it is part of, its milestone. */
export interface RowChip {
  kind: "horizon" | "research" | "part" | "milestone";
  text: string;
}

export function rowChip(row: UnifiedRow): RowChip | null {
  if (row.where !== null) return { kind: "horizon", text: row.where.startsWith("on ") ? row.where.slice(3) : "Not scheduled" };
  const plain = epic(row);
  if (plain?.researchOnly) return { kind: "research", text: "Research" };
  if (row.parentTitle) return { kind: "part", text: `Part of ${row.parentTitle}` };
  if (plain?.milestone) return { kind: "milestone", text: plain.milestone.title };
  return null;
}

/** A row's stage: the five-bar track and its word; a plain epic's first three bars are one dashed span, said only in the tooltip. */
export interface RowStage {
  word: string;
  plain: boolean;
  /** The tooltip and accessible name: the word, and "no plan" for a plain epic. */
  label: string;
}

const STAGE_WORDS: Record<string, string> = { raw: "Raw", exploring: "Exploring", shaped: "Shaped", started: "Started", shipped: "Shipped", dropped: "Dropped", not_started: "Not started" };

export function rowStage(row: UnifiedRow): RowStage {
  const word = STAGE_WORDS[row.state] ?? row.state;
  const plain = row.item.kind === "epic";
  return { word, plain, label: plain ? `${word}, no plan` : word };
}

/** A row's progress: the green bar and the server's percent, or words with no bar. */
export interface RowProgress {
  percent: number | null;
  text: string;
  /** The words are a warning (`100% incomplete`). */
  warn: boolean;
}

export function rowProgress(row: UnifiedRow): RowProgress {
  const plain = epic(row);
  if (plain) {
    if (plain.leaves === 0) return { percent: null, text: "Unsized", warn: false };
    if (row.state === "shipped" || row.state === "not_started") return { percent: null, text: plural(plain.leaves, "task"), warn: false };
    return { percent: plain.percent, text: `${plain.percent}%`, warn: false };
  }
  const one = idea(row)!;
  const units = row.tree?.units ?? one.own;
  if (row.state === "shipped") return { percent: null, text: units.total > 0 ? plural(units.total, "task") : "", warn: false };
  if (row.state === "raw" || row.state === "exploring") return { percent: null, text: "", warn: false };
  if (one.percent !== null && units.total > 0) {
    // Not shipped, so not complete: a whole 100 here says incomplete, as words, with no bar.
    if (one.percent === 100) return { percent: null, text: "100% incomplete", warn: true };
    return { percent: one.percent, text: `${one.percent}%`, warn: false };
  }
  if (units.planned > 0) return { percent: null, text: `${units.planned} planned`, warn: false };
  if (one.unsized && (row.tree?.children.length ?? 0) === 0) return { percent: null, text: "Unsized", warn: false };
  if (units.total > 0) return { percent: null, text: plural(units.total, "task"), warn: false };
  return { percent: null, text: row.state === "shaped" ? "Unsized" : "", warn: false };
}

/** One thing the Next cell can say, in the order it is chosen. */
export interface NextSignal {
  kind: "agent" | "you" | "late" | "start" | "waiting" | "step" | "activity";
  text: string;
  tone: "live" | "you" | "late" | "warn" | null;
}

const capital = (text: string) => (text === "" ? text : text[0]!.toUpperCase() + text.slice(1));
const day = (iso: string) => dayLabel(iso.slice(0, 10), false);

/** Open work left under the row: an idea's open units, a plain epic's open tasks. */
function openCount(row: UnifiedRow): number {
  const plain = epic(row);
  if (plain) return plain.leaves - plain.doneLeaves;
  return (row.tree?.units ?? idea(row)!.own).open;
}

/**
 * Every signal the row has, in the order the Next cell picks one: who is on it, the person's step,
 * overdue, start overdue, what it waits on, its plan step, then its activity. The cell shows the
 * first; the tooltip and screen-reader text list the rest.
 */
export function nextSignals(row: UnifiedRow, context: RowContext): NextSignal[] {
  if (!open(row)) return [];
  const out: NextSignal[] = [];
  const one = idea(row);
  if (row.activeWork) out.push({ kind: "agent", text: `${row.activeWork.agent ?? "Someone"} on ${row.activeWork.ref}`, tone: "live" });
  const step = one?.nextStep ?? null;
  if (step && step.who === "person") {
    const asked = step.questions?.length ?? one?.openQuestions ?? 0;
    out.push({ kind: "you", text: step.need === "answer_questions" ? `${plural(asked, "question")} for you` : capital(stepLabel(step)?.label ?? "Needs you"), tone: "you" });
  }
  if (overdue(row, context)) {
    const target = one?.planned.target ?? (epic(row)?.horizonId ? (context.horizonDate?.(epic(row)!.horizonId!) ?? null) : null);
    out.push({ kind: "late", text: target ? `Was due ${day(target)}` : "Overdue", tone: "late" });
  }
  if (startOverdue(row)) out.push({ kind: "start", text: one?.planned.start ? `Was to start ${day(one.planned.start)}` : "Start overdue", tone: "warn" });
  if (step && step.need === "wait" && step.who !== "person") {
    const on = [...(step.waitingOn?.records?.map((record) => record.title) ?? []), ...(step.waitingOn?.parents?.map((parent) => parent.title) ?? [])];
    // Waiting on other work is amber; a start still ahead ("Starts Jan 12") is only a date.
    if (on.length > 0) out.push({ kind: "waiting", text: `Waiting on ${on.join(", ")}`, tone: "warn" });
    else out.push({ kind: "step", text: capital(stepLabel(step)?.label ?? "Waiting"), tone: null });
  } else if (!step && one?.heldBy && (one.heldBy.blockers.length > 0 || one.heldBy.parents.length > 0)) {
    const on = [...one.heldBy.blockers, ...one.heldBy.parents].map((record) => record.title);
    out.push({ kind: "waiting", text: `Waiting on ${on.join(", ")}`, tone: "warn" });
  }
  if (step && step.who !== "person" && step.need !== "wait") out.push({ kind: "step", text: capital(stepLabel(step)?.label ?? ""), tone: null });
  if (row.state === "started" || row.state === "not_started") {
    const left = openCount(row);
    const days = daysSince(row.lastActivityAt, context.today);
    if (row.moving) out.push({ kind: "activity", text: `Moved ${days === 0 ? "today" : `${plural(days, "day")} ago`}${left > 0 ? ` · ${left} open` : ""}`, tone: null });
    else if (days > 0 && !row.underway && row.activeWork === null) out.push({ kind: "activity", text: `Quiet ${plural(days, "day")}${left > 0 ? ` · ${left} open` : ""}`, tone: null });
    else if (left > 0) out.push({ kind: "activity", text: `${plural(left, "task")} open`, tone: null });
  }
  return out;
}

/** The Next cell: the first signal, and the rest in words for the tooltip and a screen reader. */
export function nextCell(row: UnifiedRow, context: RowContext): { lead: NextSignal | null; rest: NextSignal[]; summary: string } {
  const all = nextSignals(row, context);
  const [lead = null, ...rest] = all;
  return { lead, rest, summary: all.map((signal) => signal.text).join(". ") };
}

/**
 * The row's dates: when it shipped, else By its target, From its start, or Started on the day
 * work began. In Not scheduled (`activeWhenUnplanned`), with nothing planned, how long since
 * anything changed under it.
 */
export function dateWords(row: UnifiedRow, context: RowContext & { activeWhenUnplanned?: boolean }): string {
  if (row.state === "shipped") return row.shippedAt ? day(row.shippedAt) : "";
  const one = idea(row);
  if (one?.planned.target) return `By ${day(one.planned.target)}`;
  if (one?.planned.start && one.planned.start >= context.today) return `From ${day(one.planned.start)}`;
  if (context.activeWhenUnplanned) {
    const days = daysSince(row.lastActivityAt, context.today);
    return days === 0 ? "Active today" : `Active ${days}d ago`;
  }
  const started = one ? one.actual.start : epic(row)!.actual.start;
  if (started && row.state === "started") return `Started ${day(started)}`;
  if (one?.planned.start) return `From ${day(one.planned.start)}`;
  return "";
}

/** A row's one mono number: its ticket number, else its idea number. */
export function rowNumber(row: UnifiedRow): string | null {
  return row.ref;
}

/** The phase a live row is listed under on a horizon. */
export type Phase = "inProgress" | "upNext" | "exploring";
export const PHASE_WORDS: Record<Phase, string> = { inProgress: "In progress", upNext: "Up next", exploring: "Exploring" };

/** In progress in the order the section lists it: what is being worked on now first, then the person's order. */
export function inProgressOrder(rows: readonly UnifiedRow[]): UnifiedRow[] {
  return [...rows.filter((row) => row.underway), ...rows.filter((row) => !row.underway)];
}

/** Shipped rows newest first, as a shipped line opens them. */
export function newestShippedFirst(rows: readonly UnifiedRow[]): UnifiedRow[] {
  return [...rows].sort((a, b) => (b.shippedAt ?? "").localeCompare(a.shippedAt ?? "") || a.key.localeCompare(b.key));
}

/**
 * A horizon's second line: by phase when several hold rows; `2 open · 6 shipped` when two or fewer
 * are open beside shipped ones; one phase with its units (`2 in progress · 12 done, 16 open`); nothing yet otherwise.
 */
export function horizonLine(counts: { open: number; inProgress: number; upNext: number; exploring: number; shipped: number }, units: { done: number; open: number; planned: number }): string {
  const phases: Array<[number, string]> = [
    [counts.inProgress, "in progress"],
    [counts.upNext, "up next"],
    [counts.exploring, "exploring"],
    [counts.shipped, "shipped"],
  ];
  const held = phases.filter(([count]) => count > 0);
  if (held.length === 0) return "Nothing here yet";
  if (held.length === 1) {
    const [count, word] = held[0]!;
    const work = units.done + units.open > 0 ? ` · ${units.done} done, ${units.open} open` : units.planned > 0 ? ` · ${units.planned} planned` : "";
    return `${count} ${word}${word === "shipped" ? "" : work}`;
  }
  if (counts.open <= 2 && counts.shipped > 0) return `${counts.open} open · ${counts.shipped} shipped`;
  return held.map(([count, word]) => `${count} ${word}`).join(" · ");
}
