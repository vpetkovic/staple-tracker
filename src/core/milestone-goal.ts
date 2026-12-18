/**
 * Milestone goal mode, the pure half (design/runs.md "Goal mode", design/milestones.md "Goal").
 *
 * A run scoped to a milestone treats the milestone as its goal: the milestone's own
 * acceptance criteria are the definition of done. Whether each criterion is met is judged
 * by the agent driving the run, never inside the tracker (there is no model here), and
 * recorded as a MARK: a verdict with the evidence it rests on. What the tracker does is
 * decide, deterministically, what a mark is still worth at the moment of the check:
 *
 *  - no mark is `unknown`: unknown is the default, never met;
 *  - a mark on different words is `unknown`: the criterion was reworded after it was judged;
 *  - a `met` mark whose evidence does not hold is `unknown`: a cited ticket that is not
 *    done, or a cited document that is gone, does not show what the mark says. The `why`
 *    says "no longer holds" when a piece held at some point since the mark (it `lapsed`:
 *    a ticket done since and reopened, a document or ticket deleted) and "does not hold
 *    yet" when none ever did (a ticket cited while still in review);
 *  - otherwise the mark stands.
 *
 * Everything here is a function of its arguments. The store reads the rows and the
 * evidence facts; `milestone-store.ts` and `run-store.ts` act on the answer.
 */
import { daysUntil, isOverdue, parseMilestoneDate, type MilestoneProgress } from "./milestones.js";

export const CRITERION_VERDICTS = ["met", "unmet", "unknown"] as const;
export type CriterionVerdict = (typeof CRITERION_VERDICTS)[number];

/** How many tickets a goal run may create itself (goal checks and follow-ups) unless told otherwise. */
export const GOAL_CHILD_CAP_DEFAULT = 5;

/** The `origin_kind` of a ticket a run created; its `origin_id` is `<run id>/<n>`, n counting from 1. */
export const RUN_ORIGIN_KIND = "run";

export interface TicketCitation {
  repositoryId: string;
  issueId: string;
  identifier: string;
}

/** One stored mark, as `milestone_criterion_marks` holds it. */
export interface CriterionMark {
  position: number;
  /** The criterion's text when it was marked. */
  criterion: string;
  verdict: CriterionVerdict;
  /** As given: an issue reference, `<ref>:<document key>`, or free text. */
  evidence: string[];
  tickets?: TicketCitation[];
  note: string | null;
  markedBy: string;
  runId: string | null;
  markedAt: string;
}

/** What a piece of evidence names, read off its text. */
export type EvidenceKind = "ticket" | "document" | "text";

/** One piece of evidence and whether it still holds at the check. */
export interface EvidenceItem {
  kind: EvidenceKind;
  /** The text as it was given. */
  value: string;
  /** The issue it names, for a ticket or a document. */
  ref: string | null;
  /** The document key, for a document. */
  document: string | null;
  /** The cited ticket's status now, for a ticket. */
  status: string | null;
  /** Text always holds; a ticket holds while it is done; a document while it exists. */
  holds: boolean;
  /** Why it does not hold; null when it does. */
  problem: string | null;
  /**
   * It does not hold now, but did at some point since the mark: a cited ticket that was done
   * at or after the mark and has left done, or a cited ticket or document that is gone (both
   * had to exist to be cited). False while it holds, and for a ticket not done since the mark.
   */
  lapsed: boolean;
}

/** One criterion as the goal check reads it. */
export interface GoalCriterion {
  /** 1-based, in the milestone's criteria order. */
  position: number;
  text: string;
  criterionId?: string;
  waitingOn?: string[];
  /** What the check makes of it now. */
  verdict: CriterionVerdict;
  /** What was marked, when anything was; it differs from `verdict` when the mark no longer stands. */
  marked: CriterionVerdict | null;
  evidence: EvidenceItem[];
  note: string | null;
  markedBy: string | null;
  markedAt: string | null;
  runId: string | null;
  /** Why `verdict` reads `unknown` over a mark, or that nothing was marked; null when the mark stands. */
  why: string | null;
}

export interface GoalCounts {
  met: number;
  unmet: number;
  unknown: number;
  total: number;
}

const TICKET_PATTERN = /^([A-Za-z][A-Za-z0-9]*-\d+)$/;
const PROVISIONAL_TICKET_PATTERN = /^([A-Za-z][A-Za-z0-9]*-\d+\+\d+)$/;
const DOCUMENT_PATTERN = /^([A-Za-z][A-Za-z0-9]*-\d+):([A-Za-z0-9][A-Za-z0-9_.-]*)$/;

/**
 * What a piece of evidence text names: `ABC-12` a ticket, `ABC-12:plan` a document on it,
 * anything else free text. Whether the ticket is in this workspace is the store's question.
 */
export function parseEvidence(raw: string, portable = false): { kind: EvidenceKind; value: string; ref: string | null; document: string | null } {
  const value = raw.trim();
  const document = DOCUMENT_PATTERN.exec(value);
  if (document) return { kind: "document", value, ref: document[1]!.toUpperCase(), document: document[2]! };
  // Earlier builds treated provisional numbers as notes. Only reinterpret
  // them when writing a portable citation or reading its saved identity.
  const ticket = TICKET_PATTERN.exec(value) ?? (portable ? PROVISIONAL_TICKET_PATTERN.exec(value) : null);
  if (ticket) return { kind: "ticket", value, ref: ticket[1]!.toUpperCase(), document: null };
  return { kind: "text", value, ref: null, document: null };
}

/** What one criterion's mark is worth now. See the module comment for the rules. */
export function judgeCriterion(position: number, text: string, mark: CriterionMark | null, evidence: readonly EvidenceItem[]): GoalCriterion {
  const base = {
    position,
    text,
    marked: mark?.verdict ?? null,
    evidence: [...evidence],
    note: mark?.note ?? null,
    markedBy: mark?.markedBy ?? null,
    markedAt: mark?.markedAt ?? null,
    runId: mark?.runId ?? null,
  };
  if (mark === null) return { ...base, verdict: "unknown", why: "not marked yet" };
  if (mark.criterion !== text) {
    return { ...base, verdict: "unknown", why: `the criterion was reworded after it was marked ${mark.verdict} (it read "${mark.criterion}")` };
  }
  if (mark.verdict === "met") {
    const failing = evidence.filter((item) => !item.holds);
    if (failing.length > 0) {
      const state = failing.some((item) => item.lapsed) ? "no longer holds" : "does not hold yet";
      return { ...base, verdict: "unknown", why: `marked met, but its evidence ${state}: ${failing.map((item) => item.problem).join("; ")}` };
    }
  }
  return { ...base, verdict: mark.verdict, why: null };
}

export function goalCounts(criteria: readonly GoalCriterion[]): GoalCounts {
  const count = (verdict: CriterionVerdict) => criteria.filter((criterion) => criterion.verdict === verdict).length;
  return { met: count("met"), unmet: count("unmet"), unknown: count("unknown"), total: criteria.length };
}

/** Every criterion met. A milestone with no criteria has nothing left to show: its goal is its members. */
export function isGoalMet(counts: GoalCounts): boolean {
  return counts.met === counts.total;
}

// ---------- where a stored mark reads ----------

/**
 * Which criterion each stored mark is on, read from the criteria as they stand. A mark is stored
 * by position, and a device that edits the criteria moves the marks it holds; a mark judged
 * concurrently on another device still lands by its old position, where its words may no longer
 * be. So a mark reads by its words, the same rule an edit moves marks by
 * (`followCriterionMarks`):
 *
 *  1. on its own position while that still holds its words;
 *  2. else on the first position that holds them and no other mark;
 *  3. else, when its words are a criterion that already holds a mark, it is a second judgement
 *     of that criterion, made concurrently on another device: the later one (`markedAt`) reads
 *     there and the earlier one is `superseded`. It is never read as a reword of another one;
 *  4. else (its words are no criterion now) on its own position as a reword, reading unknown
 *     there, while that position is in the list and holds no other mark;
 *  5. else it is `cleared`: its criterion was removed.
 *
 * A function of the stored state alone, so every device, a fresh one included, reads the same
 * marks once they hold the same rows.
 */
export function placeCriterionMarks<T extends Pick<CriterionMark, "position" | "criterion" | "markedAt" | "markedBy">>(
  criteria: readonly string[],
  marks: Iterable<T>,
): { placed: Map<number, T>; superseded: T[]; cleared: T[] } {
  const ordered = [...marks].sort((a, b) => a.position - b.position);
  const placed = new Map<number, T>();
  const rest: T[] = [];
  for (const mark of ordered) {
    if (criteria[mark.position - 1] === mark.criterion) placed.set(mark.position, mark);
    else rest.push(mark);
  }
  const later = (a: T, b: T): boolean =>
    a.markedAt !== b.markedAt ? a.markedAt > b.markedAt : a.markedBy !== b.markedBy ? a.markedBy > b.markedBy : a.position > b.position;
  const superseded: T[] = [];
  const reworded: T[] = [];
  for (const mark of rest) {
    const index = criteria.findIndex((text, i) => text === mark.criterion && !placed.has(i + 1));
    if (index >= 0) {
      placed.set(index + 1, mark);
      continue;
    }
    // Its criterion is there but holds a mark already: the later judgement reads, against the
    // earliest holder when the words stand more than once.
    let held: number | null = null;
    criteria.forEach((text, i) => {
      if (text !== mark.criterion) return;
      if (held === null || later(placed.get(held)!, placed.get(i + 1)!)) held = i + 1;
    });
    if (held === null) {
      reworded.push(mark);
    } else if (later(mark, placed.get(held)!)) {
      superseded.push(placed.get(held)!);
      placed.set(held, mark);
    } else {
      superseded.push(mark);
    }
  }
  const cleared: T[] = [];
  for (const mark of reworded) {
    if (mark.position <= criteria.length && !placed.has(mark.position)) placed.set(mark.position, mark);
    else cleared.push(mark);
  }
  superseded.sort((a, b) => a.position - b.position);
  return { placed, superseded, cleared };
}

// ---------- marks across a criteria edit ----------

/** What a criteria edit did to the marks on them. Every list is in the marks' old position order. */
export interface CriterionMarkMoves {
  /** The mark's criterion is still there: the mark follows it (`from` and `to` may be equal). */
  kept: Array<{ criterion: string; verdict: CriterionVerdict; from: number; to: number }>;
  /** Its words are gone but its position holds new words: the mark stays there and reads unknown ("reworded"). */
  reworded: Array<{ criterion: string; verdict: CriterionVerdict; position: number; now: string }>;
  /** Its criterion was removed: the mark is gone. */
  cleared: Array<{ criterion: string; verdict: CriterionVerdict; position: number }>;
}

/**
 * Where each mark goes when a list of criteria becomes another. A mark is keyed by position and
 * holds the words it judged, so it follows those words: first where they still stand at the same
 * position, then to the first position that holds them and no other mark. A mark whose words are
 * gone stays where it is only when that position was reworded in place (or already read other
 * words): it keeps reading unknown there, as a reword always has. Otherwise — its position was
 * removed, or now holds a criterion that moved there — the mark is cleared. `placement` maps each
 * old position to its new one, or null when the mark is cleared.
 *
 * An edit by position (remove these, append those) knows where every criterion went, so it passes
 * `positions` (old position to new, null for removed) and the words are not consulted: removing
 * one of two identical criteria clears the mark on the one removed.
 */
export function followCriterionMarks(
  before: readonly string[],
  after: readonly string[],
  marks: ReadonlyArray<Pick<CriterionMark, "position" | "criterion" | "verdict">>,
  positions?: ReadonlyMap<number, number | null>,
): { moves: CriterionMarkMoves; placement: Map<number, number | null> } {
  const ordered = [...marks].sort((a, b) => a.position - b.position);
  if (positions !== undefined) {
    const moves: CriterionMarkMoves = { kept: [], reworded: [], cleared: [] };
    const placement = new Map<number, number | null>();
    for (const mark of ordered) {
      const to = positions.get(mark.position) ?? null;
      placement.set(mark.position, to);
      if (to === null) moves.cleared.push({ criterion: mark.criterion, verdict: mark.verdict, position: mark.position });
      else if (mark.criterion === before[mark.position - 1]) moves.kept.push({ criterion: mark.criterion, verdict: mark.verdict, from: mark.position, to });
      else moves.reworded.push({ criterion: mark.criterion, verdict: mark.verdict, position: to, now: after[to - 1]! });
    }
    return { moves, placement };
  }
  const claimed = new Set<number>();
  const placement = new Map<number, number | null>();
  for (const mark of ordered) {
    if (after[mark.position - 1] === mark.criterion) {
      claimed.add(mark.position);
      placement.set(mark.position, mark.position);
    }
  }
  for (const mark of ordered) {
    if (placement.has(mark.position)) continue;
    const index = after.findIndex((text, i) => text === mark.criterion && !claimed.has(i + 1));
    if (index >= 0) {
      claimed.add(index + 1);
      placement.set(mark.position, index + 1);
    }
  }
  const moves: CriterionMarkMoves = { kept: [], reworded: [], cleared: [] };
  for (const mark of ordered) {
    const to = placement.get(mark.position);
    if (to !== undefined && to !== null) {
      moves.kept.push({ criterion: mark.criterion, verdict: mark.verdict, from: mark.position, to });
      continue;
    }
    const now = after[mark.position - 1];
    const inPlace = now !== undefined && !claimed.has(mark.position) && (now === before[mark.position - 1] || !before.includes(now));
    if (inPlace) {
      claimed.add(mark.position);
      placement.set(mark.position, mark.position);
      moves.reworded.push({ criterion: mark.criterion, verdict: mark.verdict, position: mark.position, now });
    } else {
      placement.set(mark.position, null);
      moves.cleared.push({ criterion: mark.criterion, verdict: mark.verdict, position: mark.position });
    }
  }
  return { moves, placement };
}

// ---------- pace against the target date ----------

export const PACE_VERDICTS = ["done", "no_target", "overdue", "no_estimate", "behind", "on_track"] as const;
export type PaceVerdict = (typeof PACE_VERDICTS)[number];

/** One top-level member's certified plan, as `compare` reads it (`plan-rollup.ts`). */
export interface MemberPlan {
  ref: string;
  /** The member landed or was cancelled: nothing of it remains. */
  resolved: boolean;
  /** `labor.seconds`: the member's whole plan. Null when nothing under it is planned. */
  laborSeconds: number | null;
  /** `remainingPath.seconds`: its longest chain of work not yet done. Null when unplanned. */
  remainingSeconds: number | null;
  /** Its plan has unplanned units, a broken cycle, or none at all. */
  partial: boolean;
  unplannedRefs: readonly string[];
}

/** Where the milestone stands against its target date: done work, remaining estimate, days left. */
export interface GoalPace {
  targetDate: string | null;
  /** Whole UTC calendar days to the target: 0 on the day, negative after. Null without a target. */
  daysToTarget: number | null;
  /** Leaves done, of the countable ones (the milestone's progress). */
  leaves: { done: number; countable: number; percent: number | null };
  /** The members' plans added up: every member worked one after another. */
  laborSeconds: number | null;
  /** The members' remaining paths added up; 0 when every member landed. Null when nothing open is planned. */
  remainingSeconds: number | null;
  /** Some open member is unplanned or partly planned: the estimates are lower bounds. */
  partial: boolean;
  unplannedRefs: string[];
  verdict: PaceVerdict;
  message: string;
}

const HOUR = 3600;

function hours(seconds: number): string {
  return `${Math.round((seconds / HOUR) * 10) / 10}h`;
}

/**
 * Done vs remaining estimate vs days to the target. The verdict, first match wins:
 * `done` (every countable leaf landed), `no_target`, `overdue` (past the target day),
 * `no_estimate` (nothing open is planned), `behind` (the remaining estimate is more than
 * the time left to the end of the target day, even worked around the clock: a certain
 * miss, not a forecast), else `on_track` (the remaining estimate fits in the time left; it
 * says nothing about whether anyone will work it).
 */
export function goalPace(input: {
  targetDate: string | null;
  now: string;
  progress: MilestoneProgress;
  plans: readonly MemberPlan[];
}): GoalPace {
  const { targetDate, now, progress } = input;
  const open = input.plans.filter((plan) => !plan.resolved);
  const sum = (values: Array<number | null>): number | null =>
    values.some((value) => value !== null) ? values.reduce<number>((total, value) => total + (value ?? 0), 0) : null;
  const laborSeconds = sum(input.plans.map((plan) => plan.laborSeconds));
  const remainingSeconds = open.length === 0 ? 0 : sum(open.map((plan) => plan.remainingSeconds));
  const partial = open.some((plan) => plan.partial || plan.remainingSeconds === null);
  const unplannedRefs = [...new Set(open.flatMap((plan) => plan.unplannedRefs))];

  const target = targetDate === null ? null : parseMilestoneDate(targetDate);
  const daysToTarget = target === null ? null : daysUntil(target, now);
  const secondsToTarget =
    target === null ? null : Math.max(0, Math.floor((Date.parse(`${target}T23:59:59.999Z`) - Date.parse(now)) / 1000));
  const leaves = { done: progress.counts.done, countable: progress.countable, percent: progress.percent };

  let verdict: PaceVerdict;
  let message: string;
  // A horizon's, with planning on: the planned work in its ideas is not done either, nor is an idea with no size yet.
  const planned = progress.planned ? `, ${progress.planned} planned in ideas with no tickets yet` : "";
  const unsized = progress.unsized ? `, ${progress.unsized} ${progress.unsized === 1 ? "idea" : "ideas"} not sized` : "";
  const doneText = `${leaves.done}/${leaves.countable} leaves done${planned}${unsized}`;
  // The estimates are the tickets'; planned rows carry none the pace reads.
  const workText = progress.planned ? "estimated ticket work" : "estimated work";
  if (progress.complete) {
    verdict = "done";
    message = `${doneText}.`;
  } else if (target === null) {
    verdict = "no_target";
    message = `${doneText}; no target date.`;
  } else if (isOverdue(target, now)) {
    verdict = "overdue";
    message = `${doneText}; the target ${target} passed ${-daysToTarget!} day(s) ago.`;
  } else if (remainingSeconds === null) {
    verdict = "no_estimate";
    message = `${doneText}; nothing open is estimated, ${daysToTarget} day(s) to ${target}.`;
  } else if (remainingSeconds > secondsToTarget!) {
    verdict = "behind";
    message = `${doneText}; ${hours(remainingSeconds)}${partial ? "+" : ""} of ${workText} remains, more than the time left to the end of ${target}.`;
  } else {
    verdict = "on_track";
    message = `${doneText}; ${hours(remainingSeconds)}${partial ? "+" : ""} of ${workText} remains, ${daysToTarget} day(s) to ${target}.`;
  }
  /**
   * No seconds-left field, so every field but `verdict` is a function of the UTC day and the
   * plan. The verdict is not: `behind` against `on_track` compares with the seconds left to the
   * end of the target day as of `now`, so it can flip within a day with nothing else changed.
   */
  return { targetDate: target, daysToTarget, leaves, laborSeconds, remainingSeconds, partial, unplannedRefs, verdict, message };
}

// ---------- a mark on the wire (design/sync.md; `cloud/apply.ts`) ----------

/**
 * A mark replicates as ONE field of the milestone entity, keyed by the criterion's position:
 * `{ criterion2: {…} }`. The service folds a payload key by key, so each criterion is its own
 * field: two devices judging different criteria never touch each other, and two judging the
 * same one are a field conflict like any other (`cloud/conflicts.ts`), preserved, not settled
 * by arrival order. A null value clears the mark. No new entity, so no protocol change.
 */
export const CRITERION_MARK_FIELD = /^criterion([1-9][0-9]*)$/;

export function criterionMarkField(position: number): string {
  return `criterion${position}`;
}

/** The position a payload key names, or null when it is not a mark's key. */
export function criterionMarkPosition(field: string): number | null {
  const match = CRITERION_MARK_FIELD.exec(field);
  return match ? Number(match[1]) : null;
}

/** A mark's value on the wire. One builder, one key order: a conflict compares it as JSON. */
export interface CriterionMarkValue {
  criterion: string;
  verdict: CriterionVerdict;
  evidence: string[];
  tickets?: TicketCitation[];
  note: string | null;
  markedBy: string;
  runId: string | null;
  markedAt: string;
}

export function criterionMarkValue(mark: Omit<CriterionMark, "position">): CriterionMarkValue {
  return {
    criterion: mark.criterion,
    verdict: mark.verdict,
    evidence: [...mark.evidence],
    ...(mark.tickets?.length ? { tickets: mark.tickets } : {}),
    note: mark.note,
    markedBy: mark.markedBy,
    runId: mark.runId,
    markedAt: mark.markedAt,
  };
}

/** A wire value read back as a mark; null for a cleared mark or a value that is not one. */
export function criterionMarkFromValue(position: number, value: unknown): CriterionMark | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.criterion !== "string" || typeof v.markedBy !== "string" || typeof v.markedAt !== "string") return null;
  if (!(CRITERION_VERDICTS as readonly unknown[]).includes(v.verdict)) return null;
  const evidence = Array.isArray(v.evidence) ? v.evidence.filter((item): item is string => typeof item === "string") : [];
  // A partial identity list would cause the missing citation to be looked up
  // by number. Only legacy marks without the field may use that fallback.
  const tickets: TicketCitation[] = [];
  if (v.tickets !== undefined) {
    if (!Array.isArray(v.tickets)) return null;
    const refs = evidence.map(item => parseEvidence(item, true)).filter(item => item.kind === "ticket").map(item => item.ref);
    if (v.tickets.length !== refs.length) return null;
    for (const ticket of v.tickets) {
      if (!ticket || typeof ticket !== "object") return null;
      const { repositoryId, issueId, identifier } = ticket;
      if (typeof repositoryId !== "string" || !repositoryId.trim() || typeof issueId !== "string" || !issueId.trim()
        || identifier !== refs[tickets.length]) return null;
      const prior = tickets.find(item => item.identifier === identifier);
      if (prior && (prior.repositoryId !== repositoryId || prior.issueId !== issueId)) return null;
      tickets.push({ repositoryId, issueId, identifier });
    }
  }
  return {
    position,
    criterion: v.criterion,
    verdict: v.verdict as CriterionVerdict,
    evidence,
    ...(tickets.length ? { tickets } : {}),
    note: typeof v.note === "string" ? v.note : null,
    markedBy: v.markedBy,
    runId: typeof v.runId === "string" ? v.runId : null,
    markedAt: v.markedAt,
  };
}
