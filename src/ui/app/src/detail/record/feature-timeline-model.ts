/**
 * The feature's Timeline as data: one row for the feature, one per sub-feature from its plan, and
 * one per task, each with the planned window, the actual span and the forecast the payloads carry.
 * Nothing is drawn for a day the payloads do not hold: a task has no planned window, and a row
 * that neither was planned nor ran says so in words.
 */
import type { IdeaData } from "@/lib/plan-types";
import type { IssueDetail, IssueRow, StatusCategory } from "@/lib/types";
import { dayLabel } from "@/views/plan/plan-model";
import { planRecordOf } from "../plan-record";

export interface TimelineRow {
  id: string;
  level: "feature" | "sub-feature" | "task";
  ref: string | null;
  title: string;
  planned: { start: string; end: string } | null;
  actual: { start: string; end: string; done: boolean } | null;
  forecast: { start: string; end: string } | null;
  /** What the lane says when nothing is drawn. */
  quiet: string;
  /** The row in one sentence, for a screen reader. */
  sentence: string;
}

const day = (iso: string | null | undefined): string | null => (iso ? iso.slice(0, 10) : null);
const words = (iso: string) => dayLabel(iso, false);

function sentenceOf(row: Omit<TimelineRow, "sentence">): string {
  const parts = [row.ref ? `${row.ref} ${row.title}` : row.title];
  if (row.planned) parts.push(row.planned.start === row.planned.end ? `planned ${words(row.planned.end)}` : `planned ${words(row.planned.start)} to ${words(row.planned.end)}`);
  if (row.actual) parts.push(row.actual.done ? `ran ${words(row.actual.start)} to ${words(row.actual.end)}` : `started ${words(row.actual.start)}`);
  if (row.forecast) parts.push(`forecast ${words(row.forecast.end)}`);
  if (!row.planned && !row.actual) parts.push(row.quiet.toLowerCase());
  return parts.join(", ");
}

function finish(row: Omit<TimelineRow, "sentence">): TimelineRow {
  return { ...row, sentence: sentenceOf(row) };
}

/** A plan record's row: its planned window, its actual span to its end or today, and the forecast past it. */
function ideaRow(idea: IdeaData, level: TimelineRow["level"], today: string): TimelineRow {
  const plannedStart = idea.planned.start ?? idea.planned.target;
  const plannedEnd = idea.planned.target ?? idea.planned.start;
  const start = idea.actual.start ?? (idea.actual.end ? idea.actual.end : null);
  const end = idea.actual.end ?? (start ? today : null);
  const forecastEnd = !idea.actual.end && idea.actual.forecastEnd && end && idea.actual.forecastEnd > end ? idea.actual.forecastEnd : null;
  return finish({
    id: idea.id,
    level,
    ref: idea.identifier ?? idea.number,
    title: idea.title,
    planned: plannedStart && plannedEnd ? { start: plannedStart, end: plannedEnd } : null,
    actual: start && end ? { start, end, done: idea.actual.end !== null } : null,
    forecast: forecastEnd && end ? { start: end, end: forecastEnd } : null,
    quiet: idea.state === "dropped" ? "Dropped" : "Not planned yet",
  });
}

/** A ticket's row: the days it ran, from its start to its finish or today. */
function ticketRow(id: string, ref: string, title: string, startedAt: string | null, completedAt: string | null, category: StatusCategory, level: TimelineRow["level"], today: string): TimelineRow {
  const start = day(startedAt) ?? (category === "done" ? day(completedAt) : null);
  const end = day(completedAt) ?? (start ? today : null);
  return finish({
    id,
    level,
    ref,
    title,
    planned: null,
    actual: start && end && category !== "cancelled" ? { start, end, done: category === "done" } : null,
    forecast: null,
    quiet: category === "cancelled" ? "Cancelled" : "Not started",
  });
}

export function timelineRows(detail: IssueDetail, live: readonly IssueRow[], categoryOf: (status: string) => StatusCategory, today: string): TimelineRow[] {
  const record = planRecordOf(detail);
  const rows: TimelineRow[] = [];
  const { issue } = detail;
  rows.push(
    record
      ? ideaRow(record.idea, "feature", today)
      : ticketRow(issue.id, issue.identifier, issue.title, issue.startedAt, issue.completedAt, categoryOf(issue.status), "feature", today),
  );
  const subIds = new Set<string>();
  for (const child of record?.children ?? []) {
    if (child.state === "dropped") continue;
    subIds.add(child.id);
    rows.push(ideaRow(child, "sub-feature", today));
  }
  for (const row of live) {
    if (subIds.has(row.issue.id)) continue;
    const category = categoryOf(row.issue.status);
    if (category === "cancelled") continue;
    const feature = row.issue.kind === "epic" || row.issue.kind === "idea";
    rows.push(ticketRow(row.issue.id, row.issue.identifier, row.issue.title, row.issue.startedAt, row.issue.completedAt, category, feature ? "sub-feature" : "task", today));
  }
  return rows;
}

/** The days the axis covers: every drawn day and today, with a day's margin each side; null when nothing is drawn. */
export function timelineSpan(rows: readonly TimelineRow[], today: string): { start: number; days: number; first: string; last: string } | null {
  const days: string[] = [];
  for (const row of rows) {
    for (const part of [row.planned, row.actual, row.forecast]) if (part) days.push(part.start, part.end);
  }
  if (days.length === 0) return null;
  days.push(today);
  const index = (value: string) => Date.parse(`${value}T00:00:00.000Z`) / 86_400_000;
  const first = Math.min(...days.map(index)) - 1;
  const last = Math.max(...days.map(index)) + 1;
  const iso = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);
  return { start: first, days: last - first + 1, first: iso(first), last: iso(last) };
}
