/**
 * THE RECORD PAGE'S MODEL — what a feature's or a milestone's page says, as data, from the
 * detail the drawer already reads (`/api/issue`). Nothing here asks the server anything more,
 * and nothing is invented: a figure the detail does not carry is left out, never filled in.
 *
 *   Which records are pages: an idea, an epic (with a plan or without one), and a milestone with its delivery plan.
 *   The track: a feature's five states, Raw → Exploring → Shaped → Started → Shipped, with a plain
 *     epic's first three drawn as one dashed "No plan" span; a milestone's checkpoints in order.
 *   The band: the figures that matter for where the record is, each with its label.
 *   The tabs: Overview first, then the record's own tabs in the page's order.
 *
 * DESIGN-SPEC §6.3 and §7.1 are the source for the words.
 */
import { checkpointStatus } from "./milestone-model";
import { dayLabel } from "@/views/plan/plan-model";
import type { FeatureState, IdeaData, PlainEpicState } from "@/lib/plan-types";
import type { IssueDetail, StatusCategory } from "@/lib/types";
import { formatEffort } from "@/lib/forecast-text";
import { isIdeaDetail, planRecordOf } from "../plan-record";
import { PAGE_TABS, TABS, UNIFIED_TABS, type PageRecord, type TabDefinition } from "../tabs/registry";
import type { RecordNoun } from "@/lib/record-page";

export type RecordKind = "feature" | "milestone";

/** Whether the detail is a record page's record, and which kind; null for a task or a milestone without a plan. */
export function recordKindOf(detail: IssueDetail): RecordKind | null {
  if (planRecordOf(detail)) return "feature";
  const kind = detail.issue.kind;
  if (kind === "epic" || kind === "idea") return "feature";
  if (kind === "milestone") return detail.milestonePlan ? "milestone" : null;
  return null;
}

export function recordNoun(kind: RecordKind): RecordNoun {
  return kind === "feature" ? "Features" : "Milestones";
}

/** The header and Work tab show the same placement, including inherited schedules. */
export function featurePlacement(detail: IssueDetail) {
  const scheduled = planRecordOf(detail)?.horizon ?? detail.epicHorizon?.effective;
  return {
    horizon: scheduled ? { name: scheduled.name, ref: scheduled.identifier || scheduled.id } : null,
    milestone: detail.milestone && detail.milestone.id !== scheduled?.id ? detail.milestone : null,
  };
}

/** The day part of an ISO instant, as the plan writes days (`Nov 24`). */
function day(iso: string | null | undefined): string | null {
  if (!iso) return null;
  return dayLabel(iso.slice(0, 10), false);
}

// ---------------------------------------------------------------- identifiers

/** The record's identifiers, each a copy button: the idea number it kept, then its ticket number. */
export function recordIdentifiers(detail: IssueDetail): string[] {
  const record = planRecordOf(detail);
  const idea = record?.idea.number ?? detail.issue.ideaNumber ?? null;
  if (isIdeaDetail(detail)) return idea ? [idea] : [];
  const ticket = detail.issue.identifier;
  return idea && idea !== ticket ? [idea, ticket] : [ticket];
}

// ---------------------------------------------------------------- a feature's state

/**
 * A plain epic's state from its status alone: done ships, cancelled drops, open is started. What a
 * detail without the plan's derived `epicState` (the unified workflow off, an older server) reads.
 */
export function plainEpicState(category: StatusCategory): Extract<PlainEpicState, "started" | "shipped" | "dropped"> {
  return category === "done" ? "shipped" : category === "cancelled" ? "dropped" : "started";
}

export interface FeatureFacts {
  state: FeatureState;
  /** No plan record: a plain epic. */
  noPlan: boolean;
  idea: IdeaData | null;
}

export function featureFacts(detail: IssueDetail, categoryOf: (status: string) => StatusCategory): FeatureFacts {
  const record = planRecordOf(detail);
  if (record) return { state: record.idea.state, noPlan: false, idea: record.idea };
  // The plan's own derivation (core/plan-store.ts `plainEpicState`): not started until work under it begins.
  return { state: detail.epicState ?? plainEpicState(categoryOf(detail.issue.status)), noPlan: true, idea: null };
}

/** A plain epic nothing under has begun, in words: "No plan · not started". */
export const NOT_STARTED_WORDS = "No plan · not started";

export const RUNGS = ["raw", "exploring", "shaped", "started", "shipped"] as const;
export type RungId = (typeof RUNGS)[number];

export const RUNG_NAMES: Record<RungId, string> = {
  raw: "Raw",
  exploring: "Exploring",
  shaped: "Shaped",
  started: "Started",
  shipped: "Shipped",
};

/**
 *   passed   — reached and left behind: a filled circle with a check
 *   current  — where it is: a ring with a filled centre, the name in bold
 *   ahead    — not reached: a hollow circle
 *   proposed — someone proposed it (shaped): a hollow circle with a dot
 *   skipped  — left behind without being reached (started while still exploring): hollow, "not shaped"
 */
export type RungStatus = "passed" | "current" | "ahead" | "proposed" | "skipped";

export interface Rung {
  id: RungId;
  name: string;
  status: RungStatus;
  caption: string | null;
  /** What the rung's popover says. */
  about: string;
  /** The tab that shows this part of the story, or null. */
  tab: string | null;
}

export interface FeatureTrackModel {
  rungs: Rung[];
  /** A plain epic: Raw, Exploring and Shaped are one dashed span captioned "No plan". */
  noPlan: { about: string } | null;
  /** Dropped, and when: every rung is quiet and the track ends in the word. */
  dropped: { on: string | null } | null;
  /** The compact form's words: "State: Started, 4 of 11 tasks done". */
  summary: string;
}

/** Done and total of the work under a feature, as the detail knows it. */
export function featureWork(detail: IssueDetail, categoryOf: (status: string) => StatusCategory): { done: number; total: number } {
  const idea = planRecordOf(detail)?.idea;
  if (idea && idea.units.total > 0) return { done: idea.units.done, total: idea.units.total };
  const counts = detail.timing?.childStatusCounts ?? {};
  let done = 0;
  let total = 0;
  for (const [status, count] of Object.entries(counts)) {
    const category = categoryOf(status);
    if (category === "cancelled") continue;
    total += count;
    if (category === "done") done += count;
  }
  if (total === 0 && detail.children.length > 0) {
    for (const child of detail.children) {
      const category = categoryOf(child.status);
      if (category === "cancelled") continue;
      total += 1;
      if (category === "done") done += 1;
    }
  }
  return { done, total };
}

export function featureTrack(detail: IssueDetail, categoryOf: (status: string) => StatusCategory): FeatureTrackModel {
  const facts = featureFacts(detail, categoryOf);
  const { state, idea, noPlan } = facts;
  const record = planRecordOf(detail);
  const work = featureWork(detail, categoryOf);
  const at = state === "dropped" ? -1 : RUNGS.indexOf(state as RungId);
  const planTab = record ? "plan" : null;
  const maturity = idea?.maturity ?? null;

  const captionNow = (id: RungId): string | null => {
    switch (id) {
      case "raw":
        return day(detail.issue.createdAt) ? `captured ${day(detail.issue.createdAt)}` : null;
      case "exploring":
        return idea ? `${idea.completeness.filled} of ${idea.completeness.total} written` : null;
      case "shaped":
        return record && record.plan.breakdown.length > 0 ? `${plural(record.plan.breakdown.length, "task")} planned` : null;
      case "started":
        return work.total > 0 ? `${work.done} of ${work.total} tasks` : null;
      case "shipped":
        return day(idea?.delivered?.on ?? idea?.actual.end ?? detail.issue.completedAt);
    }
  };
  const captionPassed = (id: RungId): string | null => {
    if (id === "raw") return day(detail.issue.createdAt);
    if (id === "started") return day(idea?.actual.start ?? detail.issue.startedAt);
    return null;
  };
  const captionAhead = (id: RungId): string | null => {
    if (id === "shipped" && idea?.planned.target) return `planned ${dayLabel(idea.planned.target, false)}`;
    if (id === "started" && idea?.planned.start) return `planned ${dayLabel(idea.planned.start, false)}`;
    return null;
  };
  const about = (id: RungId, status: RungStatus): string => {
    const name = RUNG_NAMES[id];
    if (status === "proposed") {
      const proposal = idea?.shapeProposal;
      const who = proposal?.by ? `${proposal.by} proposed` : "Proposed";
      return `${who} marking this shaped on ${day(proposal?.at) ?? "a recent day"}.`;
    }
    if (status === "skipped") return `${name} was never reached. Work started before the plan was ${id === "shaped" ? "shaped" : "explored"}.`;
    if (status === "ahead") return `Not ${name.toLowerCase()} yet.`;
    if (id === "raw") return `Captured on ${day(detail.issue.createdAt) ?? "an unknown day"}.`;
    if (id === "started") return status === "current" ? `Started. ${work.total > 0 ? `${work.done} of ${work.total} tasks done.` : "No tasks yet."}` : "Started.";
    if (id === "shipped") return `Shipped${captionNow("shipped") ? ` on ${captionNow("shipped")}` : ""}.`;
    return `${name}.`;
  };
  const tabOf = (id: RungId): string | null => (id === "started" || id === "shipped" ? "overview" : planTab);

  const rungs: Rung[] = RUNGS.map((id, index) => {
    let status: RungStatus;
    if (at < 0) status = "ahead";
    else if (index < at) status = "passed";
    else if (index === at) status = "current";
    else status = "ahead";
    // Started (or shipped) without the plan being shaped: the rungs it never reached say so.
    if (!noPlan && at >= 3 && status === "passed" && maturity !== null) {
      if (id === "shaped" && maturity !== "shaped") status = "skipped";
      if (id === "exploring" && maturity === "raw") status = "skipped";
    }
    if (state === "exploring" && id === "shaped" && idea?.shapeProposal) status = "proposed";
    const caption =
      status === "current"
        ? captionNow(id)
        : status === "passed"
          ? captionPassed(id)
          : status === "proposed"
            ? `proposed ${day(idea?.shapeProposal?.at) ?? ""}`.trim()
            : status === "skipped"
              ? id === "shaped"
                ? "not shaped"
                : "not explored"
              : captionAhead(id);
    return { id, name: RUNG_NAMES[id], status, caption, about: about(id, status), tab: tabOf(id) };
  });

  const current = at >= 0 ? rungs[at] : null;
  const summary =
    state === "dropped"
      ? "State: Dropped"
      : state === "not_started"
        ? `State: ${NOT_STARTED_WORDS}${work.total > 0 ? `, ${plural(work.total, "task")}` : ""}`
        : `State: ${current?.name ?? ""}${state === "started" && work.total > 0 ? `, ${work.done} of ${work.total} tasks done` : current?.caption ? `, ${current.caption}` : ""}`;

  return {
    rungs,
    noPlan: noPlan
      ? { about: `Created directly as an epic on ${day(detail.issue.createdAt) ?? "an unknown day"}. A plan is optional.` }
      : null,
    dropped: state === "dropped" ? { on: day(detail.issue.cancelledAt) } : null,
    summary,
  };
}

/** The compact track's words (the drawer's header): the state, and its figure when it has one. */
export function compactTrackWords(model: FeatureTrackModel): { state: string; figure: string | null } {
  const words = model.summary.replace(/^State: /, "");
  const comma = words.indexOf(", ");
  return comma < 0 ? { state: words, figure: null } : { state: words.slice(0, comma), figure: words.slice(comma + 2) };
}

/** A milestone's compact track: "2 of 5 checkpoints met", or that it has none. */
export function compactCheckpointWords(model: CheckpointTrackModel): string {
  return model.total === 0 ? "No checkpoints yet" : `${model.met} of ${model.total} checkpoint${model.total === 1 ? "" : "s"} met`;
}

/**
 * The track of a record known only by its state (a sub-feature's row, a Work section's header):
 * enough for the five-bar glyph and its words, nothing a popover would need.
 */
export function stateGlyphModel(state: FeatureState, noPlan: boolean, standing: string | null = null): FeatureTrackModel {
  const at = state === "dropped" || state === "not_started" ? -1 : RUNGS.indexOf(state as RungId);
  const rungs: Rung[] = RUNGS.map((id, index) => ({
    id,
    name: RUNG_NAMES[id],
    status: at < 0 || index > at ? "ahead" : index < at ? "passed" : "current",
    caption: null,
    about: "",
    tab: null,
  }));
  const words = state === "dropped" ? "Dropped" : state === "not_started" ? "Not started" : RUNG_NAMES[state as RungId];
  return {
    rungs,
    noPlan: noPlan ? { about: "" } : null,
    dropped: state === "dropped" ? { on: null } : null,
    summary: `State: ${words}${noPlan ? ", no plan" : ""}${standing ? `, ${standing}` : ""}`,
  };
}

// ---------------------------------------------------------------- a milestone's checkpoints

export type CheckpointStatus = "met" | "reverify" | "unmet";

export interface CheckpointMarker {
  position: number;
  text: string;
  status: CheckpointStatus;
}

export interface CheckpointTrackModel {
  markers: CheckpointMarker[];
  met: number;
  total: number;
  /** More than eight: drawn as "3 of 12 met" and a bar instead of markers. */
  collapsed: boolean;
  target: string | null;
}

export const MAX_MARKERS = 8;

/** `reverify`: checkpoints verified with work that is behind its source (milestone-model.ts), drawn as to verify again. */
export function checkpointTrack(detail: IssueDetail, reverify: ReadonlySet<number> = new Set()): CheckpointTrackModel {
  const plan = detail.milestonePlan;
  const criteria = plan?.goal.criteria ?? [];
  const markers = criteria.map((criterion) => ({
    position: criterion.position,
    text: criterion.text,
    status: checkpointStatus(criterion, reverify.has(criterion.position)),
  }));
  const met = markers.filter((marker) => marker.status === "met").length;
  return {
    markers,
    met,
    total: markers.length,
    collapsed: markers.length > MAX_MARKERS,
    target: plan?.milestone.targetDate ?? null,
  };
}

// ---------------------------------------------------------------- the band

export interface BandCell {
  id: string;
  /** The figure, at 15px semibold. */
  figure: string;
  /** Its label, beside it. A figure never stands without one. */
  label: string;
  /** One supporting line under them, or null. */
  line: string | null;
  tone?: "warn" | "accent";
  /** 0..100: a small bar beside the figure (Progress). */
  bar?: number;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * The feature's live work as the Overview reads it (every ticket under it, from the page's rows):
 * when given, Needs you, Waiting and In flight count it, so the band and the Overview agree.
 */
export interface BandWork {
  tickets: ReadonlyArray<{ issue: { status: string; kind: string }; deps?: { blockedBy: string[] } }>;
  openQuestions: number;
}

export function featureBand(detail: IssueDetail, categoryOf: (status: string) => StatusCategory, today: string, live?: BandWork): BandCell[] {
  const { state, idea } = featureFacts(detail, categoryOf);
  const record = planRecordOf(detail);
  const questions = record?.questions ?? [];
  const open = questions.filter((question) => !question.resolved && !question.deferred).length;
  const answered = questions.filter((question) => question.resolved).length;

  if (state === "raw") {
    return [
      { id: "captured", figure: day(detail.issue.createdAt) ?? "Unknown", label: "Captured", line: detail.issue.createdBy ? `by ${detail.issue.createdBy}` : null },
      { id: "questions", figure: String(open), label: open === 1 ? "Open question" : "Open questions", line: `${answered} answered` },
    ];
  }

  if ((state === "exploring" || state === "shaped") && idea && record) {
    const acceptance = record.plan.acceptance?.length ?? 0;
    return [
      { id: "plan-written", figure: `${idea.completeness.filled} of ${idea.completeness.total}`, label: "Plan written", line: `${idea.completeness.starred} of ${idea.completeness.starredTotal} required sections` },
      { id: "tasks-planned", figure: String(record.plan.breakdown.length), label: "Tasks planned", line: null },
      { id: "acceptance", figure: String(acceptance), label: "Acceptance criteria", line: null },
      { id: "questions", figure: String(open), label: "Open questions", line: `${answered} answered` },
      { id: "decisions", figure: String(record.decisions.length), label: "Decisions", line: null },
    ];
  }

  const work = featureWork(detail, categoryOf);
  const percent = idea?.percent ?? (work.total > 0 ? Math.floor((work.done * 100) / work.total) : null);

  if (state === "shipped") {
    const end = idea?.delivered?.on ?? idea?.actual.end ?? detail.issue.completedAt?.slice(0, 10) ?? null;
    const start = idea?.actual.start ?? detail.issue.startedAt?.slice(0, 10) ?? null;
    const cells: BandCell[] = [{ id: "shipped", figure: end ? dayLabel(end.slice(0, 10), false) : "Shipped", label: "Shipped", line: null }];
    if (start && end) cells.push({ id: "took", figure: plural(Math.max(0, daysBetween(start, end)), "day"), label: "Took", line: `from ${dayLabel(start.slice(0, 10), false)}` });
    const target = idea?.planned.target ?? null;
    if (target && end) {
      const late = daysBetween(target, end);
      cells.push({ id: "against-plan", figure: late === 0 ? "On plan" : late > 0 ? `${plural(late, "day")} late` : `${plural(-late, "day")} early`, label: "Against plan", line: `planned ${dayLabel(target, false)}`, tone: late > 0 ? "warn" : undefined });
    }
    cells.push({ id: "tasks", figure: String(work.total), label: "Tasks", line: null });
    return cells;
  }

  if (state === "dropped") {
    return [{ id: "dropped", figure: day(detail.issue.cancelledAt) ?? "Dropped", label: "Dropped", line: null }];
  }

  // Started.
  const counts = categoryCounts(detail, categoryOf);
  let waitingCount = counts.blocked;
  let asked = 0;
  if (live) {
    for (const key of Object.keys(counts) as StatusCategory[]) counts[key] = 0;
    waitingCount = 0;
    for (const ticket of live.tickets) {
      if (ticket.issue.kind === "epic" || ticket.issue.kind === "idea") continue;
      const category = categoryOf(ticket.issue.status);
      counts[category] += 1;
      const open = category !== "done" && category !== "cancelled";
      if (open && (category === "blocked" || (ticket.deps?.blockedBy.length ?? 0) > 0)) waitingCount += 1;
    }
    asked = live.openQuestions;
  }
  const cells: BandCell[] = [
    { id: "progress", figure: percent === null ? "0%" : `${percent}%`, label: "Progress", line: work.total > 0 ? `${work.done} of ${work.total} tasks done` : "No tasks yet", bar: percent ?? 0 },
  ];
  const forecast = idea?.actual.forecastEnd ?? null;
  const target = idea?.planned.target ?? null;
  if (forecast) {
    const late = target ? daysBetween(target, forecast) : 0;
    cells.push({
      id: "forecast",
      figure: dayLabel(forecast, false),
      label: "Forecast",
      line: target ? (late > 0 ? `${plural(late, "day")} after plan` : "on plan") : null,
      tone: late > 0 ? "warn" : undefined,
    });
  } else if (target) {
    cells.push({ id: "forecast", figure: dayLabel(target, false), label: "Planned", line: today > target ? "past its planned day" : null });
  }
  const reviews = counts.review + counts.gated;
  const needs = reviews + asked;
  const needsLine = [...(reviews > 0 ? [`${plural(reviews, "task")} in review`] : []), ...(asked > 0 ? [plural(asked, "question")] : [])].join(", ");
  cells.push({ id: "needs-you", figure: String(needs), label: "Needs you", line: needsLine || null, tone: needs > 0 ? "accent" : undefined });
  cells.push({ id: "waiting", figure: String(waitingCount), label: "Waiting", line: waitingCount > 0 ? (live ? "waiting on other work" : "blocked tasks") : null });
  cells.push({ id: "in-flight", figure: String(counts.active), label: "In flight", line: null });
  // Nothing spent and nothing planned: no Effort cell rather than a bare "0s".
  const spent = detail.timing?.activeSeconds || null;
  const planned = detail.timing?.subtreePlan?.estimatedSeconds ?? detail.timing?.estimatedSeconds ?? null;
  if (spent !== null || planned !== null) {
    cells.push({
      id: "effort",
      figure: spent !== null ? formatEffort(spent) : "None yet",
      label: "Effort",
      line: planned !== null ? `of ${formatEffort(planned)} estimated` : null,
    });
  }
  return cells;
}

function categoryCounts(detail: IssueDetail, categoryOf: (status: string) => StatusCategory): Record<StatusCategory, number> {
  const out: Record<StatusCategory, number> = { unstarted: 0, ready: 0, active: 0, review: 0, gated: 0, blocked: 0, done: 0, cancelled: 0 };
  const counts = detail.timing?.childStatusCounts;
  if (counts && Object.keys(counts).length > 0) {
    for (const [status, count] of Object.entries(counts)) out[categoryOf(status)] += count;
    return out;
  }
  for (const child of detail.children) out[categoryOf(child.status)] += 1;
  return out;
}

/** Whole days from `a` to `b` (calendar days, `YYYY-MM-DD` or an ISO instant). */
function daysBetween(a: string, b: string): number {
  const at = (value: string) => Date.parse(`${value.slice(0, 10)}T00:00:00.000Z`);
  return Math.round((at(b) - at(a)) / 86_400_000);
}

export const PACE_WORDS: Record<string, string> = {
  on_track: "On track",
  behind: "Behind",
  overdue: "Overdue",
  no_target: "No target",
  no_estimate: "No estimate",
  done: "Done",
};

export function milestoneBand(detail: IssueDetail): BandCell[] {
  const plan = detail.milestonePlan;
  if (!plan) return [];
  const { progress, goal } = plan;
  // The plan counts external deliveries as done units in addition to the ticket leaves.
  const planned = progress.planned ?? 0;
  const delivered = progress.delivered ?? 0;
  const done = (progress.counts.done ?? 0) + delivered;
  const total = progress.countable + planned + delivered;
  const cells: BandCell[] = [
    {
      id: "progress",
      figure: progress.percent === null ? "0%" : `${progress.percent}%`,
      label: "Progress",
      line: total > 0 ? `${done} of ${total} done${planned ? ` · ${planned} planned` : ""}` : "No work yet",
      bar: progress.percent ?? 0,
    },
    {
      id: "pace",
      figure: PACE_WORDS[goal.pace.verdict] ?? goal.pace.verdict,
      label: "Pace",
      line: null,
      tone: goal.pace.verdict === "behind" || goal.pace.verdict === "overdue" ? "warn" : undefined,
    },
  ];
  const target = plan.milestone.targetDate;
  const days = goal.pace.daysToTarget;
  cells.push({
    id: "target",
    figure: target ? dayLabel(target, false) : "None",
    label: "Target",
    line: target === null || days === null ? null : days === 0 ? "today" : days > 0 ? `in ${plural(days, "day")}` : `${plural(-days, "day")} ago`,
  });
  const counts = goal.counts;
  cells.push({
    id: "checkpoints",
    figure: counts.total === 0 ? "None" : `${counts.met} of ${counts.total}`,
    label: "Checkpoints",
    line: counts.total === 0 ? "nothing must be true yet" : "met",
  });
  return cells;
}

// ---------------------------------------------------------------- the tabs

/**
 * The page's tabs, in the page's order (Overview, Plan, Work, Map, Timeline, Activity,
 * Documents, Files, For agents for a feature; Overview, Work, Features (on the roadmap), Map, Readiness, Activity,
 * Documents, Files for a milestone): drawer tabs shown on the page, and the page's own
 * (detail/tabs/registry.ts `PAGE_TABS` says which, and why). Work's count is the page's: the
 * tickets under the feature among the rows it holds (`withWorkCount`).
 */
export interface RecordTab {
  id: string;
  label: string;
  component: TabDefinition["component"];
  count: number | null;
}

/** The page's tabs for this record, from the registry's `PAGE_TABS` (detail/tabs/registry.ts). */
export function recordTabs(detail: IssueDetail, kind: RecordKind): RecordTab[] {
  const record: PageRecord = kind === "milestone" ? "milestone" : isIdeaDetail(detail) ? "idea" : "feature";
  return PAGE_TABS.filter((definition) => definition.records.includes(record) && (definition.available?.(detail) ?? true)).map((definition) => {
    const component = definition.component ?? [...TABS, ...UNIFIED_TABS].find((candidate) => candidate.id === definition.from)?.component;
    if (!component) throw new Error(`no detail tab ${definition.from}`);
    return { id: definition.id, label: definition.label, component, count: definition.count?.(detail) ?? null };
  });
}

/** Work counts the feature's live tickets, the same ones its sections and summary list (sub-features and cancelled ones left out). */
export function withWorkCount(tabs: readonly RecordTab[], tickets: ReadonlyArray<{ issue: { status: string; kind: string } }>, categoryOf: (status: string) => StatusCategory): RecordTab[] {
  const count = tickets.filter((ticket) => ticket.issue.kind !== "epic" && ticket.issue.kind !== "idea" && categoryOf(ticket.issue.status) !== "cancelled").length;
  return tabs.map((tab) => (tab.id === "work" ? { ...tab, count: count || null } : tab));
}

/** The page's tab for a tab asked by id (the address, the drawer): the asked one when the page has it, else Overview. */
export function pageTabFor(tabs: readonly RecordTab[], asked: string | null): string {
  if (asked && tabs.some((entry) => entry.id === asked)) return asked;
  // The drawer's Plan is an idea's Overview on the page.
  return tabs[0]?.id ?? "overview";
}

/** The drawer's tab for the page's: the same tab when the drawer has it, else the drawer's first. */
export function drawerTabFor(drawerTabs: readonly { id: string }[], pageTab: string, idea: boolean): string | null {
  const asked = idea && pageTab === "overview" ? "plan" : pageTab === "timeline" ? (idea ? "plan-time" : "analytics") : pageTab;
  if (drawerTabs.some((entry) => entry.id === asked)) return asked;
  return drawerTabs[0]?.id ?? null;
}
