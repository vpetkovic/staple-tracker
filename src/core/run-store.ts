/**
 * Autopilot runs in the store: one agent working a scope (the whole queue, an epic or
 * parent, or a milestone) ticket after ticket until a stop rule says otherwise.
 *
 * THE TRACKER DECIDES, NEVER THE PROMPT. Whether a run may take another ticket is
 * {@link evaluateStopRules}: a pure function of the run and a set of facts read off the
 * store ({@link RunStore.facts}). Every surface that answers "may I continue" calls it, so
 * an agent cannot talk itself past a stop.
 *
 * ## The reason codes are a public contract
 *
 * `run status --json`, `run_status` and the next ticket's `run continue` all carry them,
 * so they are never renamed. First match wins, in this order:
 *
 *   stopped_by_human  somebody ran `run stop` (the run records who, and why)
 *   budget            a budget ran out: `detail.budget` is `tickets` (the run took its
 *                     `--max-tickets` distinct tickets; retrying one is not another),
 *                     `time` (`--until` has passed) or `ceiling` (a current rate-limit
 *                     window's high-water use reached `--ceiling`) or `sessions` (the ticket it
 *                     works went to a fresh session for a review too often, `sessionsHanded`)
 *   failure_streak    the last two recorded outcomes are both `failed`
 *   scope_gone        the scope no longer resolves: its issue was deleted, or it no
 *                     longer holds anything (a parent that lost every child)
 *   vp_blocked        a ticket this run took is blocked on a named person
 *                     (`unblockOwner`), or nothing in scope is workable and something in
 *                     it is
 *   gate_pending      the scope issue itself holds a pending review gate, or nothing in
 *                     scope is workable and something in it holds one
 *   planning_needed   (planning on) nothing in scope is left to take, but a horizon in scope
 *                     still lists plan steps (design/plan.md, "Plan steps"): `detail.planSteps`,
 *                     and `detail.earliestWait` when every step left waits. It wins over
 *                     `goal_met` and `scope_empty`: the horizon's planned work is not done
 *   goal_met          (a goal run) nothing unresolved is left in scope and every criterion
 *                     of the milestone is met; the milestone is left gated to its owner
 *   scope_empty       nothing unresolved is left in scope at all
 *
 * `scope_empty` and `goal_met` end the run `completed`; every other reason ends it `stopped`.
 *
 * ## Goal mode
 *
 * A run over a milestone is a GOAL run: the milestone's acceptance criteria are what it
 * works toward (`milestone-goal.ts`). Two rules follow from the milestone closing itself
 * when its last member lands:
 *
 *  - The run GATES the milestone to its owner (`goal.gateOwner`) when it starts, on every
 *    `continue`, before it adds a member, and at `goal_met`, whenever no gate is open on it
 *    (an empty milestone included). An open gate is the one thing that stops the derived
 *    close, and it replicates, so the milestone cannot close unreviewed while the run works,
 *    whoever lands its last member. The gate is a GOAL-RUN gate (`gate_requested_by`
 *    `goal-run:<actor>`, `isGoalRunGate`), recognised by every run on every device: it holds
 *    the close only, never the milestone's children, and it is no `gate_pending` stop for a
 *    goal run over that milestone, whichever run opened it. A gate a person opened still is.
 *  - When the scope empties, the GOAL CHECK replaces `scope_empty`: every criterion met is
 *    `goal_met` (the gate is reopened if a person answered it meanwhile); otherwise, with
 *    room under the run's cap, the run creates a goal-check ticket, makes it a member and
 *    takes it, and the session judges each criterion (`staple milestone criterion`), filing
 *    follow-ups for unmet ones; with no room left, the run stops `budget` with
 *    `detail.budget` `goal_children`. Every ticket the run creates counts against the cap.
 *
 * A milestone a person resolved while the run worked is their decision: the run ends
 * `scope_empty` as any run does.
 *
 * "Workable" is the pickup queue's own answer (`QueueStore.effectiveQueue` with the run's
 * scope): a row inside the scope that is `eligible`, or that the run's actor already
 * holds. The scope's own issue is never workable: a run works what is under the
 * container, not the container. "Inside the scope" has one definition, the queue's
 * (`QueueStore.scopeMembership`).
 *
 * ## Waiting is not stopping
 *
 * When nothing is workable, no gate or person-owned block explains it, but unresolved rows
 * remain in scope (claimed by another agent, blocked by a dependency, in review, in a
 * status nobody can check out), the scope is not empty: somebody else is moving it. The
 * rules then answer `{stop: false, wait}` with reason `waiting_on_others` and the rows,
 * and the run stays live. This is the queue's own contract: a null `next` with unresolved
 * rows skipped is stuck, not empty.
 *
 * A gate or a person-owned block elsewhere in the scope does not stop a run that still has
 * workable rows. The queue already steps over them; stopping on them would let one parked
 * row halt every run over the whole queue.
 *
 * ## One write path
 *
 * `run continue` ({@link RunStore.continue}) is the only way a surface or an adapter
 * records a ticket taken or finished. {@link RunStore.recordTicketTaken} and
 * {@link RunStore.recordTicketOutcome} stay public as the low-level record for tests and
 * for repairing a run by hand; no CLI verb or MCP tool exposes them, and an adapter that
 * called them would bypass the claim and the stop rules.
 *
 * ## Machine-local, never journaled
 *
 * A run is which agent on which machine is looping, and nothing about that is repository
 * state: another device sees the claims, statuses and attempts the run's tickets produce,
 * which replicate as they always did. So `runs` and `run_tickets` (workspace migration 015)
 * are not sync entities, no mutation here declares a journal intent, and the run events
 * name no issue, so the journal never re-emits them. Writes still run inside
 * `store.journaled()`, because an event must be written inside a transaction.
 */
import { FOLLOW_UP_RUN_CAP_MAX, FOLLOW_UP_RUN_POLICIES, FOLLOW_UPS_SCOPE, isFollowUpsScope, planDrain, type FollowUpRunPolicy, type FollowUpParkReason } from "./follow-ups.js";
import { VOIDED_CONFLICT, type EffectiveQueueRow } from "./queue-store.js";
import { earliestWait, type PlanStep } from "./plan-steps.js";
import { type InstructionChange, type ResolvedInstruction, type RunInstruction, instructionChangesSince, instructionSourceIds, latestEventSeq, normalizeRunInstructions, parseRunInstructions, resolveInstructions } from "./instructions.js";
import type { DatabaseSync } from "node:sqlite";
import { readConfig } from "../config/file.js";
import { stapleHome } from "../config/home.js";
import { queueReviews, reviewBrief } from "./coordination/review-tasks.js";
import { coordinationGuidanceLines, type CoordinationBriefContext, type ReleaseRequestedBrief } from "./coordination/brief-lines.js";
import { activeDeferralFor, detectObservedOverlaps, predictOverlap, releaseRequestedFor } from "./coordination/overlap.js";
import { resolveGates, ticketCoordination, type SpeculativeContract } from "./coordination/resolver.js";
import { insertEvent } from "./event-log.js";
import { withHub } from "./hub-read.js";
import { newId, ticketPrefix } from "./ids.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import { readRegistered } from "./workspace-tickets.js";
import type { MilestoneGoal } from "./milestone-store.js";
import { GOAL_CHILD_CAP_DEFAULT, type GoalCounts, RUN_ORIGIN_KIND } from "./milestone-goal.js";
import { MILESTONE_KIND, goalRunGateRequester, isGoalRunGate } from "./milestones.js";
import { RUN_MODES, isRunMode } from "./plan-lifecycle-table.js";
import { databaseFile, type DriverAttachment, readDriver } from "./run-attachment.js";
import { nextSessionStage, sessionsHanded, stageBlock, type TicketStage } from "./flow-stage-block.js";
import { standingSql } from "./visibility.js";
import type { SessionStamp } from "./session-identity.js";
import { flowRow, personFirst } from "./ticket-flow.js";
import type { WorkspaceStore } from "./store.js";
import { normalizeInstant, parseRelativeSeconds } from "./telemetry/formats.js";
import { readBudget, type BudgetView } from "./telemetry/read-budget.js";
import { type Issue, MAX_TREE_DEPTH, RESOLVED_CATEGORIES, RESOLVED_STATUSES, StapleError, nowIso } from "./types.js";
import { visibleSql } from "./visibility.js";
import { shownStatuses } from "./run-references.js";

export const RUN_STATES = ["active", "paused", "stopped", "completed"] as const;
export type RunState = (typeof RUN_STATES)[number];

/** A live run owns its scope: a second run for the same actor and scope is refused. */
export const LIVE_RUN_STATES: readonly RunState[] = ["active", "paused"];

/** The stop reasons, in evaluation order. A public JSON contract: never rename one. */
export const RUN_STOP_REASONS = [
  "stopped_by_human",
  "touched_main_line",
  "budget",
  "failure_streak",
  "scope_gone",
  "vp_blocked",
  "gate_pending",
  "planning_needed",
  "goal_met",
  "scope_empty",
] as const;
export type RunStopReason = (typeof RUN_STOP_REASONS)[number];

/**
 * Why a live run takes nothing right now without ending: a public JSON contract, like the
 * stop reasons. `paused` is a person's pause (`run pause`); `waiting_on_others` is the
 * rules' answer when the scope still holds unresolved work nobody lets this run take;
 * `out_of_order` is `queue.policy = strict` refusing the run's next row because an
 * eligible row earlier in the pickup plan lies outside its scope, and the run was not
 * started with an override.
 */
export const RUN_WAIT_REASONS = ["paused", "waiting_on_others", "out_of_order"] as const;
export type RunWaitReason = (typeof RUN_WAIT_REASONS)[number];

/** Which budget ran out, in `detail.budget` of a `budget` stop; `goal_children` is a goal run's cap, `sessions` how often one ticket goes to a fresh session. */
export type RunBudgetKind = "tickets" | "time" | "ceiling" | "goal_children" | "sessions";

export const RUN_TICKET_OUTCOMES = ["done", "failed"] as const;
export type RunTicketOutcome = (typeof RUN_TICKET_OUTCOMES)[number];

/**
 * Who a goal run gates its milestone to when `--gate-owner` names nobody: the person who
 * reviews goals in this tracker. The milestone's assignee is not consulted: an assignee owns
 * the plan, and the reviewer of a goal is one fixed person unless a run says otherwise.
 */
export const DEFAULT_GATE_OWNER = "VP";

/** Consecutive failed outcomes that stop a run. */
export const FAILURE_STREAK_LIMIT = 2;

export type RunScopeKind = "queue" | "follow_ups" | "issue" | "milestone" | "milestone-ref";

/**
 * What a run works. `issue` is an epic or any parent; `identifier` is resolved on every read.
 *
 * `milestone-ref` is this workspace's part of a milestone another workspace owns: the tickets
 * of this workspace that milestone references (its `milestone_refs` rows), and their
 * descendants. `issueId` is the milestone's id in its owner workspace (`repositoryId`), never
 * a local issue; `identifier` and `ownerWorkspace` are what the run was started against. Only
 * the owner workspace runs a goal check, so a `milestone-ref` run is never a goal run.
 */
export type RunScope =
  | { kind: "queue" }
  | { kind: "follow_ups" }
  | { kind: "issue" | "milestone"; issueId: string; identifier: string | null }
  | { kind: "milestone-ref"; repositoryId: string; issueId: string; identifier: string | null; ownerWorkspace: string | null };

/** A workspace a milestone run needs that this computer cannot read: it waits on it, never ends. */
export interface RunNotHere {
  status: "not_here";
  workspace: string;
  repositoryId: string;
}

/** A milestone member in another workspace that is still open: the owner's run waits for it. */
export interface RunForeignMember {
  workspace: string;
  repositoryId: string;
  issueId: string;
  identifier: string;
  status: string | null;
}

export interface RunTicket {
  seq: number;
  issueId: string;
  /** The identifier when the run took it. */
  identifier: string;
  takenAt: string;
  /** Null while the ticket is still being worked. */
  outcome: RunTicketOutcome | null;
  reason: string | null;
  /** The attempt the outcome was read from, when it was derived rather than stated. */
  attemptId: string | null;
  recordedAt: string | null;
  /** The workspace the ticket was taken in; null on a ticket taken before it was recorded. */
  workspace: string | null;
  /**
   * The contracts the ticket was built against speculatively when the run took it (agreed,
   * producer not done). A snapshot: it keeps the Speculative cue after the producer finishes.
   */
  speculative: SpeculativeContract[] | null;
}

export interface RunBudget {
  maxTickets: number | null;
  /** The instant after which the run takes nothing more. */
  until: string | null;
  /** A current window's high-water use, in percent, at which the run stops. */
  ceilingPercent: number | null;
  /** The account the ceiling reads; null means every account on this machine. */
  ceilingAccount: string | null;
}

export interface RunStop {
  reason: RunStopReason;
  detail: Record<string, unknown>;
  /** Who stopped it; null when a stop rule did. */
  by: string | null;
  note: string | null;
  at: string;
}

/** What makes a run over a milestone a goal run; null on any other run. */
export interface RunGoal {
  /** The person the milestone is gated to. */
  gateOwner: string;
  /** How many tickets the run may create itself: goal checks and follow-ups. */
  childCap: number;
  /** The tickets it created, oldest first. */
  children: Array<{ identifier: string; title: string; status: string; purpose: RunGoalChildPurpose }>;
  /** `gate_requested_at` of the gate the run opened on the milestone; null when it opened none. */
  gatedAt: string | null;
}

/** Why a goal run created a ticket; the ticket carries it as its label. */
export type RunGoalChildPurpose = "goal_check" | "follow_up";

const GOAL_CHILD_LABELS: Record<RunGoalChildPurpose, string> = { goal_check: "goal-check", follow_up: "goal-follow-up" };

interface FollowUpMeta {
  v: 1;
  policy: FollowUpRunPolicy | null;
  cap: number | null;
  drained: string[];
}

interface RunFollowUps {
  policy: FollowUpRunPolicy;
  cap: number;
  drained: string[];
  invalid?: true;
}

type DrainRow = NonNullable<EffectiveQueueRow["followUp"]> & {
  issueId: string;
  identifier: string;
  held: boolean;
  eligible: boolean;
};
interface DrainFacts extends RunFollowUps {
  parked: Array<DrainRow & { why: FollowUpParkReason }>;
}

export interface Run {
  followUps?: RunFollowUps;
  id: string;
  actor: string;
  /** The person who started the run (`machine.humanName` when it was set), else null. */
  startedBy: string | null;
  scope: RunScope;
  state: RunState;
  budget: RunBudget;
  /** Null unless the run is over a milestone. */
  goal: RunGoal | null;
  /**
   * Why a person let this run step over the pickup plan (`run start --override -m`), or
   * null: under `queue.policy = strict` each out-of-order take is then an override checkout
   * recorded as `queue_overridden`; without one such a take waits (`out_of_order`).
   */
  override: string | null;
  /**
   * The run's own instructions (`run start --instructions <file>`), handed to every ticket it
   * takes after the ticket's own, its parents' and its milestone's (`core/instructions.ts`).
   * Machine-local, like the run; they end when it does.
   */
  instructions: RunInstruction[];
  tickets: RunTicket[];
  /**
   * `tickets` is the distinct tickets taken, what `--max-tickets` counts; `taken` counts every
   * take, so a ticket retried after a failure is one ticket and two takes. `done`, `failed`
   * and `open` count takes by how each ended.
   */
  counts: { tickets: number; taken: number; done: number; failed: number; open: number };
  /** Null while the run is live. */
  stop: RunStop | null;
  startedAt: string;
  updatedAt: string;
  endedAt: string | null;
}

/** Facts about the scope and the budget, read off the store at one instant. */
export interface RunFacts {
  followUps?: DrainFacts;
  drainable?: DrainRow[];
  now: string;
  /** Rows in scope the run could take (`held: false`) or the actor already holds (`held: true`), in scoped order. */
  workable: Array<{ issueId: string; identifier: string; held: boolean }>;
  /** Unresolved rows in scope the run cannot take, with the queue's eligibility and reason. */
  waiting: Array<{ issueId: string; identifier: string; eligibility: string; reason: string | null }>;
  /** Exact totals when `/api/runs?summary=1` trims `workable`/`waiting` arrays for list views. */
  counts?: { left: number; ready: number; waiting: number };
  /** True when `/api/runs?summary=1` truncated `workable`/`waiting` arrays. */
  truncated?: boolean;
  /** Unresolved issues in scope (the scope issue included) holding a pending review gate. */
  /**
   * Unresolved issues in scope holding an open gate that holds work: `pending`, or a person's
   * `changes_requested` (which still holds the children beneath it). A goal run's own kind of
   * gate on its milestone is not one. `state` says which.
   */
  pendingGates: Array<{ issueId: string; identifier: string; owner: string | null; state?: string }>;
  /** Unresolved issues in scope blocked on a named person. */
  personBlocks: Array<{ issueId: string; identifier: string; owner: string; action: string | null }>;
  /** Null when the run has no ceiling. */
  ceiling: RunCeilingFact | null;
  /** The run's current ticket, on a flow: how often it went to a fresh session for a review, and how often it may. */
  sessions?: { identifier: string; handed: number; limit: number };
  /**
   * Why the scope can no longer be resolved (its issue was deleted, or it no longer holds
   * anything: a parent that lost every child), or null. Nothing is inside a gone scope.
   */
  scopeGone?: string | null;
  /** A goal run over an unresolved milestone: its criteria and its cap. Null (or absent) otherwise. */
  goal?: RunGoalFacts | null;
  /**
   * With planning on: the plan steps of the horizons in scope (the scope's, or every queued one
   * for a run over the queue), in plan order. Absent or [] otherwise.
   */
  planSteps?: PlanStep[];
  /**
   * A milestone run with nothing left here: the milestone's members in other workspaces that are
   * still open. The run waits for them before its goal check or `scope_empty`. Absent otherwise.
   */
  foreignWaiting?: RunForeignMember[];
  /** Workspaces the milestone needs that this computer cannot read. The run waits; it never ends on them. */
  notHere?: RunNotHere[];
}

/** What the goal check reads: the criteria counts and the room left under the cap. */
export interface RunGoalFacts {
  milestone: string;
  counts: GoalCounts;
  met: boolean;
  childCap: number;
  childrenCreated: number;
}

/** The highest current-window use the ceiling is read against, or why it is unknown. */
export interface RunCeilingFact {
  usedPercent: number | null;
  accountRef: string | null;
  limitKey: string | null;
  /** Why `usedPercent` is null: `no_current_reading`, or the budget read's refusal. */
  missing: string | null;
}

/** Why a live run takes nothing now, without ending. */
export interface RunWait {
  reason: RunWaitReason;
  detail: Record<string, unknown>;
  message: string;
}

/** A goal run's scope emptied short of its goal: the next take is a new goal-check ticket. */
export interface RunGoalCheck {
  counts: GoalCounts;
  message: string;
}

export type StopDecision =
  | { stop: false; wait?: RunWait; goalCheck?: RunGoalCheck }
  | { stop: true; reason: RunStopReason; state: "stopped" | "completed"; detail: Record<string, unknown>; message: string };

/**
 * What `run status` answers per run: the run, the stop decision now, the facts behind it
 * (null once ended), and the `staple run drive` process attached to it, if any
 * (`run-attachment.ts`; null when no driver is attached).
 */
export interface RunStatus {
  run: Run;
  decision: StopDecision;
  facts: RunFacts | null;
  driver: DriverAttachment | null;
  /** A goal run's goal check now; null on any other run. */
  goal: RunGoalReport | null;
  /**
   * Instruction edits and inheritance changes in the run's scope since its last take, which the next
   * take reports; [] once the run has ended.
   */
  instructionsChanged: InstructionChange[];
}

/**
 * A goal run's goal, as every answer carries it: the milestone, each criterion's verdict with
 * its evidence, the pace against the target date, the tickets the run created against its
 * cap, and the gate on the milestone.
 */
export interface RunGoalReport extends MilestoneGoal {
  milestone: { identifier: string; title: string; status: string };
  children: { cap: number; created: number; left: number; refs: string[] };
  /**
   * The gate on the milestone. `byGoalRun`: a goal run's gate (any run's, on any device), which
   * holds the close and nothing else; `ownedByRun`: this run opened it.
   */
  gate: { state: string; owner: string; requestedAt: string; requestedBy: string | null; byGoalRun: boolean; ownedByRun: boolean } | null;
}

/** What `evaluateStopRules` reads of a run. */
export type RunForRules = Pick<Run, "state" | "scope" | "budget" | "tickets" | "stop">;

/**
 * THE stop rules, as a pure function: same run, same facts, same answer. See the module
 * comment for the order and the meaning of each code.
 *
 * A run that has already ended answers the reason it ended with. A paused run is not
 * stopped: pausing is not a stop rule, and whether a paused run waits is the caller's call.
 */
export function evaluateStopRules(run: RunForRules, facts: RunFacts): StopDecision {
  return selectNextAction(run, facts).decision;
}

type RunPick = RunFacts["workable"][number];
type ProspectiveAction = { decision: StopDecision; pick?: RunPick; drain?: DrainRow };

/** Decide on one ticket before checking its cost. A goal may drain only in idle time. */
export function selectNextAction(run: RunForRules, facts: RunFacts, resume?: RunPick | null): ProspectiveAction {
  const current = run.tickets.find(t => t.outcome === null);
  const held = resume ?? [...facts.workable, ...(facts.drainable ?? [])].find(r => r.held && r.issueId === current?.issueId);
  const primary = facts.workable.find(r => r.held) ?? facts.workable[0];
  // Evaluate all unconditional stops in one place. For a goal the only opening
  // for optional work is the ordinary waiting_on_others decision.
  const optional = !primary && !facts.goal ? facts.drainable?.[0] : undefined;
  const heldDrain = held && facts.drainable?.find(r => r.issueId === held.issueId);
  const ordinary = ordinaryDecision(run, facts, heldDrain || optional ? "drain" : held || primary ? "primary" : null);
  if (run.state === "completed" || run.state === "stopped") return { decision: ordinary };
  const idle = !ordinary.stop && ordinary.wait?.reason === "waiting_on_others";
  const drain = held ? heldDrain : idle ? facts.drainable?.[0] : optional;
  const pick = ordinary.stop ? undefined : held ?? primary ?? drain;
  const decision: StopDecision = pick ? { stop: false } : ordinary;
  const taken = new Set(run.tickets.map(ticket => ticket.issueId)).size;
  const retry = pick && run.tickets.some(ticket => ticket.issueId === pick.issueId && ticket.outcome !== null)
    && !run.tickets.some(ticket => ticket.issueId === pick.issueId && ticket.outcome === null);
  const finishing = decision.stop && (decision.reason === "goal_met" || decision.reason === "scope_empty");
  const { maxTickets } = run.budget;
  if (maxTickets !== null && taken >= maxTickets && !retry && !held && !finishing &&
      !(decision.stop && decision.reason === "failure_streak")) {
    return { decision: { stop: true, reason: "budget", state: "stopped", detail: { budget: "tickets", maxTickets, taken },
      message: `The run took ${taken} of its ${maxTickets} ticket(s).` } };
  }
  if (decision.stop && (finishing || decision.detail.budget === "goal_children") && facts.followUps) {
    const parked = [...facts.followUps.parked, ...(facts.drainable ?? []).map(row => ({ ...row, why: "policy" as const }))];
    if (parked.length || facts.followUps.drained.length) decision.detail.followUps = { ...facts.followUps, parked };
  }
  return pick ? { decision, pick, drain } : { decision };
}

function parkOutOfOrder(run: Run, facts: RunFacts, drain: DrainRow): ProspectiveAction {
  const parked = [...facts.followUps!.parked, { ...drain, why: "out_of_order" as const },
    ...(facts.drainable ?? []).filter(r => r.issueId !== drain.issueId).map(r => ({ ...r, why: "out_of_order" as const }))];
  return selectNextAction(run, { ...facts, drainable: [], followUps: { ...facts.followUps!, parked } });
}

function ordinaryDecision(run: RunForRules, facts: RunFacts, pick: "drain" | "primary" | null): StopDecision {
  const stop = (reason: RunStopReason, detail: Record<string, unknown>, message: string): StopDecision => ({
    stop: true,
    reason,
    state: reason === "scope_empty" || reason === "goal_met" ? "completed" : "stopped",
    detail,
    message,
  });

  if (run.state === "stopped" || run.state === "completed") {
    const ended = run.stop ?? { reason: "stopped_by_human" as const, detail: {}, by: null, note: null, at: facts.now };
    return {
      stop: true,
      reason: ended.reason,
      state: run.state,
      detail: ended.detail,
      message: `The run already ended (${ended.reason}).`,
    };
  }

  const { until, ceilingPercent } = run.budget;
  const elsewhere = (facts.foreignWaiting?.length ?? 0) + (facts.notHere?.length ?? 0);
  if (until !== null && Date.parse(facts.now) >= Date.parse(until)) {
    return stop("budget", { budget: "time", until, now: facts.now }, `The run's time ran out at ${until}.`);
  }
  const used = facts.ceiling?.usedPercent ?? null;
  if (ceilingPercent !== null && used !== null && used >= ceilingPercent) {
    const accountRef = facts.ceiling?.accountRef ?? null;
    const limitKey = facts.ceiling?.limitKey ?? null;
    const which = [accountRef, limitKey].filter((part) => part !== null).join(" ") || "A rate limit";
    return stop(
      "budget",
      { budget: "ceiling", ceilingPercent, usedPercent: used, accountRef, limitKey },
      `${which} is at ${used}% used, at or over the run's ${ceilingPercent}% ceiling.`,
    );
  }

  if (facts.sessions && facts.sessions.handed > facts.sessions.limit) {
    const { identifier, handed, limit } = facts.sessions;
    return stop("budget", { budget: "sessions", ticket: identifier, handed, limit },
      `${identifier} went to a fresh session for a review ${handed} times in this run, more than the ${limit} it may. Look at the ticket, or at its flow: one that sends work back without counting a round never ends.`);
  }

  const recorded = run.tickets.filter((ticket) => ticket.outcome !== null);
  const streak = recorded.slice(-FAILURE_STREAK_LIMIT);
  if (streak.length === FAILURE_STREAK_LIMIT && streak.every((ticket) => ticket.outcome === "failed")) {
    const refs = streak.map((ticket) => ticket.identifier);
    // A retried ticket fails twice as itself: named once, as the web UI words it (run-text.ts).
    const named = [...new Set(refs)];
    const message = named.length === 1 ? `${named[0]} failed twice in a row.` : `${named.join(" and ")} both failed in a row.`;
    return stop("failure_streak", { tickets: refs, limit: FAILURE_STREAK_LIMIT }, message);
  }

  if (facts.scopeGone) {
    return stop("scope_gone", { why: facts.scopeGone }, `The run's scope ${"issueId" in run.scope ? `${run.scope.identifier ?? run.scope.issueId} ` : ""}can no longer be worked: ${facts.scopeGone}`);
  }

  const takenIds = new Set(run.tickets.map((ticket) => ticket.issueId));
  const ownBlock = facts.personBlocks.find((block) => takenIds.has(block.issueId));
  if (ownBlock && pick !== "drain") {
    return stop("vp_blocked", { blocks: [ownBlock] }, `${ownBlock.identifier}, which this run took, is blocked on ${ownBlock.owner}.`);
  }
  const rootId = "issueId" in run.scope ? run.scope.issueId : null;
  /** What a gate holds the work on: approval, or the changes its owner asked for. */
  const waitsOn = (gate: RunFacts["pendingGates"][number]): string =>
    gate.state === "changes_requested"
      ? `has changes requested${gate.owner ? ` by ${gate.owner}` : ""}`
      : `is awaiting approval${gate.owner ? ` by ${gate.owner}` : ""}`;
  const rootGate = rootId === null ? undefined : facts.pendingGates.find((gate) => gate.issueId === rootId);
  if (rootGate) return stop("gate_pending", { gates: [rootGate] }, `${rootGate.identifier} ${waitsOn(rootGate)}.`);

  if (pick) return { stop: false };
  if (facts.pendingGates.length > 0) {
    return stop("gate_pending", { gates: facts.pendingGates }, `Nothing in scope is workable: ${facts.pendingGates.map((gate) => `${gate.identifier} ${waitsOn(gate)}`).join("; ")}.`);
  }
  if (facts.personBlocks.length > 0) {
    return stop(
      "vp_blocked",
      { blocks: facts.personBlocks },
      `Nothing in scope is workable: ${facts.personBlocks.map((block) => `${block.identifier} (${block.owner})`).join(", ")} blocked on a person.`,
    );
  }
  /**
   * Work waiting on others is not an empty scope: rows here held by the graph (a cross-workspace
   * block, a contract not agreed, a deferral, an overlap hold), a milestone's members still open
   * in other workspaces, or a workspace this computer cannot read. None of them ends the run, and
   * all of them come before the goal check, which runs only once nothing is open anywhere.
   */
  if (facts.waiting.length > 0 || elsewhere > 0) {
    const rows = facts.waiting.map(({ identifier, eligibility, reason }) => ({ identifier, eligibility, reason }));
    const foreign = facts.foreignWaiting ?? [];
    const notHere = facts.notHere ?? [];
    const parts = [
      ...(rows.length ? [`${rows.map((row) => `${row.identifier} (${row.eligibility})`).join(", ")} still open`] : []),
      ...(foreign.length ? [`${foreign.map((row) => `${row.identifier} in ${row.workspace}`).join(", ")} still open in other workspaces`] : []),
      ...(notHere.length ? [`${notHere.map((row) => row.workspace).join(", ")} not on this computer`] : []),
    ];
    return {
      stop: false,
      wait: {
        reason: "waiting_on_others",
        detail: { rows, ...(foreign.length ? { foreign } : {}), ...(notHere.length ? { notHere } : {}) },
        message: `Nothing in scope is workable for this run now; ${parts.join("; ")}.`,
      },
    };
  }
  const steps = facts.planSteps ?? [];
  if (steps.length > 0) {
    const waiting = steps.every((step) => step.need === "wait");
    const count = (who: string) => steps.filter((step) => step.who === who).length;
    const until = waiting ? earliestWait(steps) : null;
    return stop(
      "planning_needed",
      { planSteps: steps, ...(waiting ? { earliestWait: until } : {}) },
      waiting
        ? `Nothing in scope is left to take, and every plan step left waits${until ? ` (the earliest until ${until})` : " on work that has not shipped"}.`
        : `Nothing in scope is left to take, and ${steps.length} plan step(s) are pending: ${count("agent")} for an agent, ${count("person")} for the person, ${count("nobody")} waiting.`,
    );
  }
  const goal = facts.goal ?? null;
  if (goal !== null) {
    const tally = `${goal.counts.met} of ${goal.counts.total} criteria met`;
    if (goal.met) {
      return stop("goal_met", { milestone: goal.milestone, counts: goal.counts }, `${goal.milestone}'s goal is met (${tally}); it waits for its gate.`);
    }
    if (goal.childrenCreated < goal.childCap) {
      return { stop: false, goalCheck: { counts: goal.counts, message: `Nothing in scope is left to take and ${goal.milestone}'s goal is not met (${tally}): check it.` } };
    }
    return stop(
      "budget",
      { budget: "goal_children", childCap: goal.childCap, created: goal.childrenCreated, milestone: goal.milestone, counts: goal.counts },
      `${goal.milestone}'s goal is not met (${tally}) and the run created its cap of ${goal.childCap} ticket(s).`,
    );
  }
  return stop("scope_empty", {}, "Nothing in scope is left to take.");
}

// ---------------------------------------------------------------- storage

interface RunRow {
  id: string;
  actor: string;
  scope_kind: string;
  scope_key: string;
  scope_issue_id: string | null;
  state: string;
  max_tickets: number | null;
  until_at: string | null;
  ceiling_percent: number | null;
  ceiling_account: string | null;
  goal_gate_owner: string | null;
  goal_child_cap: number | null;
  goal_gated_at: string | null;
  override_reason: string | null;
  instructions: string | null;
  instructions_seq: number | null;
  started_by: string | null;
  scope_milestone_ref: string | null;
  stop_reason: string | null;
  stop_detail: string;
  stopped_by: string | null;
  stop_note: string | null;
  started_at: string;
  updated_at: string;
  ended_at: string | null;
  /** Joined in by `list`; absent from a plain `SELECT * FROM runs`. */
  scope_identifier?: string | null;
}

interface TicketRow {
  run_id: string;
  seq: number;
  issue_id: string;
  identifier: string;
  taken_at: string;
  outcome: string | null;
  reason: string | null;
  attempt_id: string | null;
  recorded_at: string | null;
  workspace: string | null;
  speculative: string | null;
}

export interface StartRunInput {
  followUps?: FollowUpRunPolicy;
  followUpCap?: number;
  actor: string;
  /** The person starting the run; default this machine's `machine.humanName`, else nobody. */
  startedBy?: string | null;
  /** A new worker team must never adopt a ticket already held under a worker name. */
  parallel?: boolean;
  /**
   * `queue`, or the reference of an epic, a parent or a milestone. A milestone another workspace
   * owns is named `<workspace>:<ID>` or by its own identifier (`EXE-512`): the run is then this
   * workspace's part of it (`milestone-ref`).
   */
  scope: string;
  maxTickets?: number;
  /** An ISO instant with a zone, or a duration from now (`90m`, `2h`, `1d`). */
  until?: string;
  ceilingPercent?: number;
  ceilingAccount?: string;
  /** A milestone run: who the milestone is gated to. Else {@link DEFAULT_GATE_OWNER}. */
  gateOwner?: string;
  /** A milestone run: how many tickets it may create itself. Default {@link GOAL_CHILD_CAP_DEFAULT}. */
  goalChildCap?: number;
  /**
   * A person's reason for letting the run step over the pickup plan: under
   * `queue.policy = strict` each out-of-order take is an override checkout with it.
   */
  override?: string;
  /** The run's own instructions: each a key (`rules`) and its text. Keys are distinct. */
  instructions?: readonly RunInstruction[];
}

/** The previous ticket's outcome as one `continue` call recorded it; null when it recorded none. */
export interface ContinueRecorded {
  ref: string;
  outcome: RunTicketOutcome;
  reason: string | null;
  /** How the outcome was known: `stated`, read off the actor's ended `attempt`, or from the ticket's `status`. */
  source: "stated" | "attempt" | "status";
}

/** `no_run` is the one stop reason that ends no run: the actor has none live. */
export const CONTINUE_STOP_REASONS = [...RUN_STOP_REASONS, "no_run"] as const;
export type ContinueStopReason = (typeof CONTINUE_STOP_REASONS)[number];

/** What a caller waits for before asking again after a `wait` answer. */
export const CONTINUE_RETRY_AFTER_SECONDS = 60;

/**
 * THE answer `run continue` / `continue_run` gives a driver: a public JSON contract
 * (design/runs.md). Exactly one of three actions.
 */
export type ContinueAnswer =
  | (Partial<TicketStage> & {
      action: "take";
      followUp?: NonNullable<EffectiveQueueRow["followUp"]>;
      ref: string;
      issueId: string;
      title: string;
      why: string;
      /** True when this is the run's current ticket handed back (still held, no outcome yet). */
      resumed: boolean;
      recorded: ContinueRecorded | null;
      run: Run;
      /** A goal run's goal check; null on any other run. */
      goal: RunGoalReport | null;
      /**
       * Every instruction this ticket is worked under, nearest first: its own, its parents',
       * its milestone's, then the run's (`core/instructions.ts`).
       */
      instructions: ResolvedInstruction[];
      /**
       * Instruction edits and inheritance changes in the run's scope since the run last took a ticket
       * (`instructions_changed` events): the rules moved under the run, exactly what `run status`
       * listed as pending. `instructions` is already the current text for this ticket.
       */
      instructionsChanged: InstructionChange[];
      /** With planning on only: the plan steps beside the ticket, in plan order (design/plan.md, "Plan steps"). */
      planSteps?: PlanStep[];
      /**
       * What the session is told about coordination (`brief-lines.ts`): working speculatively, other
       * tickets changing the same files, a contract revoked mid-claim, a release a person asked for.
       * Absent when none applies.
       */
      coordination?: CoordinationBriefContext;
      /** A person deferred this ticket for an overlap: release it at the next handoff. Absent otherwise. */
      releaseRequested?: NonNullable<ReturnType<typeof releaseRequestedFor>>;
    })
  | {
      action: "wait";
      reason: RunWaitReason;
      detail: Record<string, unknown>;
      message: string;
      retryAfterSeconds: number;
      recorded: ContinueRecorded | null;
      run: Run;
      goal: RunGoalReport | null;
    }
  | {
      action: "stop";
      reason: ContinueStopReason;
      detail: Record<string, unknown>;
      message: string;
      recorded: ContinueRecorded | null;
      /** Null only for `no_run`. */
      run: Run | null;
      goal: RunGoalReport | null;
    };

export interface ContinueInput {
  /** Whose run; with `run` given it must be that run's actor when stated. */
  actor?: string | null;
  /** A run id or prefix; without it, the actor's one live run. */
  run?: string | null;
  /** The previous ticket's outcome, when the caller knows it. */
  outcome?: RunTicketOutcome;
  reason?: string | null;
  /** What the program asking says of its session, when the ticket it takes is for itself. A driver takes it for a session it has yet to start. */
  stamp?: () => SessionStamp;
}

/** Reads this machine's budget; injected by tests, `readBudget` over the staple home otherwise. */
export type BudgetReader = (query: { account?: string; now: string }) => BudgetView;

/** The shortest run-id prefix a caller may type. */
const RUN_ID_PREFIX_MIN = 8;

export class RunStore {
  constructor(
    private readonly store: WorkspaceStore,
    private readonly budget: BudgetReader = (query) => readBudget(stapleHome(), query),
  ) {}

  private get db(): DatabaseSync {
    return this.store.db;
  }

  // ---------- reads ----------

  /** One run by its id or an unambiguous prefix of at least eight characters. */
  get(ref: string): Run {
    return this.toRun(this.requireRow(ref));
  }

  /** The actor's live runs, with `live` every actor's live runs, or with `all` every run of every actor, newest first. */
  list(options: { actor?: string | null; all?: boolean; live?: boolean } = {}): Run[] {
    // The scope's identifier joined in, and every run's tickets and goal children read once
    // for the page: these were three reads per run.
    const select = `SELECT r.*, s.identifier AS scope_identifier FROM runs r LEFT JOIN issues s ON s.id = r.scope_issue_id`;
    const rows =
      options.all === true
        ? (this.store.stmt(`${select} ORDER BY r.started_at DESC, r.id DESC`).all() as unknown as RunRow[])
        : options.live === true
        ? (this.store.stmt(`${select} WHERE r.state IN (${LIVE_RUN_STATES.map(() => "?").join(", ")}) ORDER BY r.started_at DESC, r.id DESC`)
            .all(...LIVE_RUN_STATES) as unknown as RunRow[])
        : (this.store
            .stmt(`${select} WHERE r.actor = ? AND r.state IN (${LIVE_RUN_STATES.map(() => "?").join(", ")}) ORDER BY r.started_at DESC, r.id DESC`)
            .all(options.actor ?? "", ...LIVE_RUN_STATES) as unknown as RunRow[]);
    if (rows.length === 0) return [];
    const ticketsOf = new Map<string, TicketRow[]>();
    for (let at = 0; at < rows.length; at += 500) {
      const ids = rows.slice(at, at + 500).map((row) => row.id);
      const tickets = this.db
        .prepare(`SELECT * FROM run_tickets WHERE run_id IN (${ids.map(() => "?").join(",")}) ORDER BY run_id, seq`)
        .all(...ids) as unknown as TicketRow[];
      for (const ticket of tickets) {
        const list = ticketsOf.get(ticket.run_id);
        if (list) list.push(ticket);
        else ticketsOf.set(ticket.run_id, [ticket]);
      }
    }
    const goals = rows.some((row) => row.goal_gate_owner !== null && row.goal_child_cap !== null);
    const childrenOf = goals ? this.childrenByRun() : new Map<string, RunGoal["children"]>();
    return rows.map((row) => this.toRun(row, { tickets: ticketsOf.get(row.id) ?? [], children: childrenOf.get(row.id) ?? [] }));
  }

  /**
   * The live runs that hold any of these issues, by issue, each named as a person reads it: a run
   * whose scope is one of them, or holds it, or that took it. A run over the whole queue holds what
   * it took and nothing else: every ticket is in its scope.
   */
  liveRunsHolding(ids: ReadonlySet<string>): Map<string, string> {
    const out = new Map<string, string>();
    for (const run of this.list({ live: true })) {
      const taken = new Set(run.tickets.map((ticket) => ticket.issueId));
      const inside = this.scopeContains(run);
      const scopeId = run.scope.kind === "issue" || run.scope.kind === "milestone" ? run.scope.issueId : null;
      for (const id of ids) {
        if (!out.has(id) && (taken.has(id) || scopeId === id || inside?.(id) === true)) out.set(id, `${run.id.slice(0, 8)} (${scopeLabel(run.scope)})`);
      }
    }
    return out;
  }

  /**
   * The run a command without a run id means: the actor's one live run. None is
   * `not_found`; more than one (different scopes) is refused naming them.
   */
  liveRunOf(actor: string): Run {
    const live = this.list({ actor });
    if (live.length === 1) return live[0]!;
    if (live.length === 0) throw new StapleError("not_found", `${actor} has no active or paused run. Name one by id (staple run status --all lists every run).`, { actor });
    throw new StapleError(
      "validation",
      `${actor} has ${live.length} live runs; name one: ${live.map((run) => `${run.id} (${scopeLabel(run.scope)})`).join(", ")}.`,
      { actor, runs: live.map((run) => run.id) },
    );
  }

  /**
   * The run, the facts at this instant and what the stop rules make of them: what `run
   * status` answers. Writes nothing, so a stop rule that trips here does not end the run;
   * the caller that acts on the decision does (`finish`). An ended run reads no facts and
   * answers the reason it ended with. What it names that is voided is left out
   * (`run-references.ts`), after the rules have read all of it.
   */
  status(ref: string, now = nowIso()): RunStatus {
    return shownStatuses(this.store, [this.statusOf(this.get(ref), now)])[0]!;
  }

  /** {@link status} for every run {@link list} returns (optionally pre-filtered before computing facts). */
  statuses(options: { actor?: string | null; all?: boolean; filter?: (run: Run) => boolean } = {}, now = nowIso()): RunStatus[] {
    return this.store.readScope(() => {
      const listed = this.list(options);
      const selected = options.filter ? listed.filter(options.filter) : listed;
      return shownStatuses(this.store, selected.map((run) => this.statusOf(run, now)));
    });
  }

  private statusOf(run: Run, now: string): RunStatus {
    const driver = readDriver(databaseFile(this.db), run.id);
    const goal = this.goalReport(run);
    if (!isLive(run.state)) {
      return { run, decision: evaluateStopRules(run, { now, workable: [], waiting: [], pendingGates: [], personBlocks: [], ceiling: null, goal: null }), facts: null, driver, goal, instructionsChanged: [] };
    }
    const facts = this.facts(run, now);
    return { run, decision: evaluateStopRules(run, facts), facts, driver, goal, instructionsChanged: this.pendingInstructionChanges(run) };
  }

  /**
   * The `instructions_changed` events after the run's watermark that touch its scope: the scope
   * issue, what it inherits from, or anything inside it. The whole workspace for a queue run.
   */
  private pendingInstructionChanges(run: Run): InstructionChange[] {
    const row = this.requireRow(run.id);
    if (row.instructions_seq === null) return [];
    if (run.scope.kind === "milestone-ref") {
      const contains = this.scopeContains(run);
      return instructionChangesSince(this.db, row.instructions_seq, run.instructions, (id) => contains === null || contains(id));
    }
    if (run.scope.kind === "follow_ups") {
      const work = this.store.queue().scopeMembership(FOLLOW_UPS_SCOPE);
      return instructionChangesSince(this.db, row.instructions_seq, run.instructions, id => work.contains(id));
    }
    if (run.scope.kind === "queue" || row.scope_issue_id === null) return instructionChangesSince(this.db, row.instructions_seq, run.instructions);
    const scopeId = row.scope_issue_id;
    const sources = instructionSourceIds(this.db, scopeId);
    let membership: ReturnType<ReturnType<WorkspaceStore["queue"]>["scopeMembership"]> | null = null;
    try {
      membership = this.store.queue().scopeMembership(scopeId);
    } catch {
      membership = null;
    }
    // A move already emitted one change per affected ticket. Treating that ticket as
    // a source too would notify descendants that override the changed rule.
    // The last take can have left the scope. Keep its pending changes even after
    // continue settles that ticket, until the next take advances the watermark.
    const lastTaken = run.tickets.at(-1)?.issueId;
    return instructionChangesSince(this.db, row.instructions_seq, run.instructions, (id, inheritance) =>
      (inheritance ? id === scopeId || id === lastTaken : sources.has(id)) || (membership !== null && (membership.contains(id) || membership.pulledBlockers.has(id) || membership.scopeFollowUps.has(id))),
    );
  }

  /**
   * What a take hands over about instructions: the ticket's resolved set with the run's own,
   * and every change in the run's scope since the last take, the same set `run status` showed
   * as pending. Then the watermark moves past them. Filtering the take to the ticket's own
   * sources while moving the watermark past everything would drop, for good, a change to an
   * instruction document on a sibling the run has not reached yet.
   */
  private takeInstructions(row: RunRow, issueId: string, run: Run): { instructions: ResolvedInstruction[]; instructionsChanged: InstructionChange[] } {
    const instructions = resolveInstructions(this.db, issueId, { runId: row.id, planning: this.store.planningOn() });
    const instructionsChanged = this.pendingInstructionChanges(run);
    this.store.stmt("UPDATE runs SET instructions_seq = ? WHERE id = ?").run(latestEventSeq(this.db), row.id);
    return { instructions, instructionsChanged };
  }

  /**
   * The facts {@link evaluateStopRules} reads, gathered from the store.
   *
   * The scope is the queue's: the whole workspace for `queue`, else exactly the rows
   * `queue next --scope` answers with and the issues `QueueStore.scopeMembership` holds
   * (for gates and blocks, which sit on containers too), plus the scope issue itself for
   * a gate on it. One definition of "inside", so the run and the pickup answer never
   * disagree about what a run may take.
   */
  facts(run: Run, now = nowIso()): RunFacts {
    // One read scope: the live claims overlap holds compare against are read once, not per candidate.
    return this.store.readScope(() => this.readFacts(run, now));
  }

  private readFacts(run: Run, now: string): RunFacts {
    // A `milestone-ref` scope is no local issue: the queue is read whole and limited to its members.
    const rootId = run.scope.kind === "issue" || run.scope.kind === "milestone" ? run.scope.issueId : null;
    const ceiling = run.budget.ceilingPercent === null ? null : this.ceilingFact(run.budget.ceilingAccount, now);
    const queue = this.store.queue();
    let membership: ReturnType<typeof queue.scopeMembership> | null = null;
    // A claim survives a provenance change. The ledger alone is insufficient:
    // a released or finished ticket must never be revived by a preview.
    const current = run.tickets.find(ticket => ticket.outcome === null);
    const retained: RunPick[] = [];
    if (current && run.followUps?.drained.includes(current.issueId)) {
      const claim = this.store.stmt("SELECT identifier, status FROM issues WHERE id = ? AND checkout_agent = ? AND voided_at IS NULL")
        .get(current.issueId, run.actor) as { identifier: string; status: string } | undefined;
      if (claim && this.store.isActiveStatus(claim.status)) retained.push({ issueId: current.issueId, identifier: claim.identifier, held: true });
    }
    const scopeRef = run.scope.kind === "follow_ups" ? FOLLOW_UPS_SCOPE : rootId;
    const options = { actor: run.actor, pickup: this.store.members(), forRunFacts: true };
    let effective;
    if (run.scope.kind === "milestone-ref") {
      const read = this.refMembership(run.scope);
      const empty = { now, workable: retained, waiting: [], pendingGates: [], personBlocks: [], ceiling };
      // The owner is not on this computer: what is left here is unknown, so the run waits.
      if (read.kind === "not_here") return { ...empty, scopeGone: null, notHere: [read.notHere] };
      if (read.kind === "gone") return { ...empty, scopeGone: read.why };
      membership = {
        scope: { issueId: run.scope.issueId, identifier: run.scope.identifier ?? run.scope.issueId, title: run.scope.identifier ?? run.scope.issueId, kind: "milestone", status: "active" },
        contains: (issueId) => read.ids.has(issueId),
        pulledBlockers: new Set(),
        scopeFollowUps: new Set(),
        followUps: [],
      };
    } else if (scopeRef !== null) {
      /**
       * A scope that no longer resolves (its issue deleted, or a parent that lost every
       * child) holds nothing. That is a fact the rules stop on (`scope_gone`), never an
       * error: a status listing or a driver's continue must not fail because of it.
       */
      try {
        ({ membership, effective } = queue.resolveScopeWork(scopeRef, options));
      } catch (error) {
        if (!(error instanceof StapleError) || (error.code !== "not_found" && error.code !== "validation")) throw error;
        return { now, workable: retained, waiting: [], pendingGates: [], personBlocks: [], ceiling, scopeGone: retained.length ? null : error.message };
      }
    }
    effective ??= queue.effectiveQueue(options);
    const inScope = (issueId: string): boolean => membership === null || issueId === rootId || membership.contains(issueId) || membership.pulledBlockers.has(issueId);
    // A ticket another live run of the same actor is working is that run's, not this one's.
    const elsewhere = new Set(
      (this.db
        .prepare(
          `SELECT t.issue_id FROM run_tickets t JOIN runs r ON r.id = t.run_id
            WHERE r.actor = ? AND r.id <> ? AND t.outcome IS NULL AND r.state IN (${LIVE_RUN_STATES.map(() => "?").join(", ")})`,
        )
        .all(run.actor, run.id, ...LIVE_RUN_STATES) as Array<{ issue_id: string }>).map((row) => row.issue_id),
    );

    const workable: RunFacts["workable"] = [];
    const waiting: RunFacts["waiting"] = [];
    const startHold = this.store.inScope("runs.startHolds", () => this.startHolds());
    // In a shared workspace, another member's ticket is theirs: it waits here as
    // `assigned_to_other_member` rather than being taken (`QueueStore`'s member rung).
    for (const row of effective.rows) {
      if (row.issueId === rootId || row.eligibility === "resolved") continue;
      if (rootId === null && membership !== null && !membership.contains(row.issueId)) continue;
      // One a person voided while it was open is nobody's to take nor to carry on with: a person settles it.
      if (row.detail?.conflict === VOIDED_CONFLICT) {
        waiting.push({ issueId: row.issueId, identifier: row.identifier, eligibility: VOIDED_CONFLICT, reason: row.reason });
        continue;
      }
      const held = row.eligibility === "claimed" && row.detail?.heldBy === run.actor && !elsewhere.has(row.issueId);
      // A deferred ticket, or one an overlap holds, is never a fresh take: it waits on the other ticket.
      const hold = row.eligibility === "eligible" ? startHold(row.issueId) : null;
      if (hold !== null) waiting.push({ issueId: row.issueId, identifier: row.identifier, eligibility: hold.eligibility, reason: hold.reason });
      else if (row.eligibility === "eligible" || held) workable.push({ issueId: row.issueId, identifier: row.identifier, held });
      else {
        const coord = row.detail?.coordination;
        const eligibility = coord?.deferred ? "deferred" : coord?.overlap?.held ? "overlap_hold" : row.eligibility;
        waiting.push({ issueId: row.issueId, identifier: row.identifier, eligibility, reason: row.reason });
      }
    }

    let drains: Pick<RunFacts, "followUps" | "drainable"> = {};
    if (membership && run.followUps && !run.followUps.invalid) {
      const { policy, cap, drained } = run.followUps;
      const candidates = membership.followUps.map(row => ({
        ...row.followUp!, issueId: row.issueId, identifier: row.identifier,
        held: row.eligibility === "claimed" && row.detail?.conflict !== VOIDED_CONFLICT && row.detail?.heldBy === run.actor && !elsewhere.has(row.issueId)
          && (drained.includes(row.issueId) || current?.issueId === row.issueId),
        eligible: row.eligibility === "eligible",
      }));
      const { take, parked } = planDrain(candidates, policy, cap, new Set(drained));
      drains = { followUps: { policy, cap, drained, parked }, drainable: take };
    }

    for (const held of retained) {
      if (!workable.some(r => r.issueId === held.issueId) && !drains.drainable?.some(r => r.issueId === held.issueId)) workable.push(held);
    }

    const attentionRows = this.store.inScope("runs.attentionRows", () =>
      this.store
        .stmt(
          `SELECT id, identifier, status, gate_state, gate_owner, gate_requested_by, pickup_hold, unblock_owner, unblock_action, flow_id
             FROM issues
            WHERE status NOT IN ${this.store.resolvedSql()}
              AND (gate_state IN ('pending', 'changes_requested') OR pickup_hold IS NOT NULL OR unblock_owner IS NOT NULL OR flow_id IS NOT NULL)
            ORDER BY identifier`,
        )
        .all() as Array<{
        flow_id: string | null;
        id: string;
        identifier: string;
        status: string;
        gate_state: string | null;
        gate_owner: string | null;
        gate_requested_by: string | null;
        pickup_hold: string | null;
        unblock_owner: string | null;
        unblock_action: string | null;
      }>,
    );
    const unresolved = attentionRows.filter((row) => inScope(row.id));
    // A goal run's gate on this goal run's milestone holds the close for review; it is not a stop.
    const ownGoalGate = (row: (typeof unresolved)[number]): boolean => row.id === rootId && run.goal !== null && isGoalRunGate(row.gate_requested_by);
    /**
     * `changes_requested` counts when a person's gate is in it: it still holds the work beneath
     * (`GATE_QUEUEING_STATES`), and without it here a run over that work would wait on it for
     * ever. A goal run's gate in that state holds nothing, so it explains nothing.
     */
    const pendingGates = unresolved
      .filter((row) => (row.gate_state === "pending" || (row.gate_state === "changes_requested" && !isGoalRunGate(row.gate_requested_by))) && !ownGoalGate(row))
      .map((row) => ({ issueId: row.id, identifier: row.identifier, owner: row.gate_owner, state: row.gate_state! }));
    const personBlocks: RunFacts["personBlocks"] = [];
    let sessions: Pick<RunFacts, "sessions"> = {};
    for (const row of unresolved) {
      if (row.flow_id && current?.issueId === row.id) {
        const handed = sessionsHanded(this.store, row.id, current.takenAt);
        if (handed) sessions = { sessions: { identifier: row.identifier, ...handed } };
      }
      const hold = row.pickup_hold ? this.store.getIssue(row.id).pickupHold : undefined;
      if (hold || (this.store.categoryOf(row.status) === "blocked" && row.unblock_owner?.trim())) {
        personBlocks.push({ issueId: row.id, identifier: row.identifier,
          owner: hold?.owner ?? row.unblock_owner!, action: hold?.action ?? row.unblock_action });
        continue;
      }
      // Nobody has worked it: its flow begins with a person, who decides in the Inbox before it is anyone's to take.
      const first = row.flow_id ? personFirst(this.store, flowRow(this.store.db, row.id)) : null;
      if (first) personBlocks.push({ issueId: row.id, identifier: row.identifier, owner: first.owner, action: `decide at ${first.stage}` });
    }

    // The owner's milestone run: nothing left here may still leave members open in other workspaces.
    const elsewhereOpen = run.scope.kind === "milestone" && workable.length === 0 && waiting.length === 0
      ? this.foreignMembers(run.scope.issueId) : { open: [], notHere: [] };

    return {
      now,
      workable,
      waiting,
      pendingGates,
      personBlocks,
      ceiling,
      scopeGone: null,
      goal: this.goalFacts(run),
      ...sessions,
      ...drains,
      ...queue.pickupSteps(effective.scope, null),
      ...(elsewhereOpen.open.length ? { foreignWaiting: elsewhereOpen.open } : {}),
      ...(elsewhereOpen.notHere.length ? { notHere: elsewhereOpen.notHere } : {}),
    };
  }

  // ---------- coordination ----------

  /**
   * The start holds the run applies before a fresh take, read once per `facts`: a person's
   * Defer on an overlap (`activeDeferralFor`), and under `queue.overlapPolicy = hold` a predicted
   * overlap with a live claim (`predictOverlap`). Advisory reads: one that fails holds nothing.
   */
  private startHolds(): (issueId: string) => { eligibility: "deferred" | "overlap_hold"; reason: string } | null {
    let hold = false;
    try {
      hold = this.store.getSetting("queue.overlapPolicy") === "hold";
    } catch {
      hold = false;
    }
    let deferredIds = new Set<string>();
    try {
      deferredIds = new Set(
        (
          this.store
            .stmt("SELECT issue_id FROM overlap_decisions WHERE decision='defer' AND cleared_at IS NULL")
            .all() as Array<{ issue_id: string }>
        ).map((row) => row.issue_id),
      );
    } catch {
      deferredIds = new Set();
    }
    let holdEvidenceIds: Set<string> | null = null;
    if (hold) {
      try {
        holdEvidenceIds = new Set(
          (
            this.store
              .stmt(
                `SELECT id FROM issues WHERE paths IS NOT NULL OR branch IS NOT NULL
                 UNION SELECT d.issue_id FROM documents d JOIN document_revisions r ON r.issue_id=d.issue_id AND r.key=d.key
                   AND r.revision=d.current_revision WHERE d.key='worklog' AND ${standingSql(this.db)}
                 UNION SELECT issue_id FROM comments WHERE deleted_at IS NULL AND lower(body) LIKE '%branch%'`,
              )
              .all() as Array<{ id: string }>
          ).map((row) => row.id),
        );
      } catch {
        holdEvidenceIds = null;
      }
    }
    return (issueId) => {
      try {
        if (deferredIds.has(issueId)) {
          const deferral = activeDeferralFor(this.store, issueId);
          if (deferral) {
            return { eligibility: "deferred", reason: `Held · deferred for ${deferral.otherIdentifier} by ${deferral.actor} (it overlaps on ${deferral.files.join(", ")}).` };
          }
        }
        if (!hold) return null;
        if (holdEvidenceIds !== null && !holdEvidenceIds.has(issueId)) return null;
        const prediction = predictOverlap(this.store, this.store.getIssue(issueId), { policy: "hold" });
        if (!prediction.held) return null;
        const others = [...new Set(prediction.overlaps.map((pair) => pair.other.identifier))];
        return { eligibility: "overlap_hold", reason: `Held · overlaps ${others.join(", ")} (queue.overlapPolicy is hold).` };
      } catch {
        return null;
      }
    };
  }

  /** Whether an issue is inside the run's scope; null for the queue, or a scope that cannot be read now. */
  private scopeContains(run: Pick<Run, "scope">): ((issueId: string) => boolean) | null {
    if (run.scope.kind === "queue") return null;
    if (run.scope.kind === "follow_ups") {
      const work = this.store.queue().scopeMembership(FOLLOW_UPS_SCOPE);
      return (id) => work.contains(id);
    }
    if (run.scope.kind === "milestone-ref") {
      const read = this.refMembership(run.scope);
      return read.kind === "ok" ? (issueId) => read.ids.has(issueId) : read.kind === "gone" ? () => false : null;
    }
    try {
      const work = this.store.queue().scopeMembership(run.scope.issueId);
      return (id) => work.contains(id) || work.pulledBlockers.has(id);
    } catch {
      return () => false;
    }
  }

  /** This workspace's repository identity, as overlap detection names it. */
  private ownRepository(): string {
    return readStoredRepositoryId(this.db) ?? `local:${this.store.slug}`;
  }

  /**
   * The local issues a `milestone-ref` run works: every ticket of this workspace the owner's
   * milestone references, and their descendants, read off the owner's database through the hub.
   * `not_here` when the owner is not readable on this computer; `gone` when the milestone is.
   */
  private refMembership(scope: Extract<RunScope, { kind: "milestone-ref" }>):
    | { kind: "ok"; ids: Set<string> }
    | { kind: "not_here"; notHere: RunNotHere }
    | { kind: "gone"; why: string } {
    const own = this.ownRepository();
    const read = withHub(stapleHome(), null, (hub) => {
      const found = readRegistered(hub, "repository_id", scope.repositoryId, (db) => {
        const milestone = db.prepare("SELECT identifier, status FROM issues WHERE id = ?").get(scope.issueId) as { identifier: string; status: string } | undefined;
        if (!milestone) return { kind: "gone" as const, why: `${scope.identifier ?? scope.issueId} no longer exists in ${scope.ownerWorkspace ?? scope.repositoryId}.` };
        if (resolvedIn(db, milestone.status)) return { kind: "ok" as const, refs: [] as string[] };
        const refs = (db.prepare("SELECT issue_id FROM milestone_refs WHERE milestone_id = ? AND repository_id = ?").all(scope.issueId, own) as Array<{ issue_id: string }>)
          .map((row) => row.issue_id);
        return { kind: "ok" as const, refs };
      });
      return { found, slug: found ? null : registeredSlug(hub, scope.repositoryId) };
    });
    if (read === null || read.found === null) {
      return { kind: "not_here", notHere: { status: "not_here", workspace: read?.slug ?? scope.ownerWorkspace ?? scope.repositoryId, repositoryId: scope.repositoryId } };
    }
    if (read.found.kind === "gone") return read.found;
    const ids = this.withDescendants(read.found.refs);
    for (const [id, review] of queueReviews(this.store)) if (ids.has(review.consumerId)) ids.add(id);
    return { kind: "ok", ids };
  }

  /** The issues and every local descendant of them. */
  private withDescendants(roots: readonly string[]): Set<string> {
    if (roots.length === 0) return new Set();
    const rows = this.db.prepare(`WITH RECURSIVE tree(id, depth) AS (
        SELECT id, 0 FROM issues WHERE id IN (SELECT value FROM json_each(?))
        UNION SELECT i.id, t.depth + 1 FROM issues i JOIN tree t ON i.parent_id = t.id WHERE t.depth < ${MAX_TREE_DEPTH}
      ) SELECT DISTINCT id FROM tree`).all(JSON.stringify(roots)) as Array<{ id: string }>;
    return new Set(rows.map((row) => row.id));
  }

  /**
   * The owner's view of a milestone's members in other workspaces (`milestone_refs`): those still
   * open, and the workspaces this computer cannot read (each still counts as open).
   */
  private foreignMembers(milestoneId: string): { open: RunForeignMember[]; notHere: RunNotHere[] } {
    const own = readStoredRepositoryId(this.db);
    const refs = (this.db.prepare("SELECT repository_id, issue_id, identifier FROM milestone_refs WHERE milestone_id = ? ORDER BY rank, repository_id, issue_id")
      .all(milestoneId) as Array<{ repository_id: string; issue_id: string; identifier: string }>)
      .filter((ref) => ref.repository_id !== own);
    if (refs.length === 0) return { open: [], notHere: [] };
    const byRepository = new Map<string, typeof refs>();
    for (const ref of refs) byRepository.set(ref.repository_id, [...byRepository.get(ref.repository_id) ?? [], ref]);
    const open: RunForeignMember[] = [];
    const notHere: RunNotHere[] = [];
    withHub(stapleHome(), null, (hub) => {
      for (const [repositoryId, group] of byRepository) {
        const read = readRegistered(hub, "repository_id", repositoryId, (db, row) => {
          const statuses = new Map((db.prepare("SELECT id, identifier, status FROM issues WHERE id IN (SELECT value FROM json_each(?))")
            .all(JSON.stringify(group.map((ref) => ref.issue_id))) as Array<{ id: string; identifier: string; status: string }>).map((issue) => [issue.id, issue]));
          for (const ref of group) {
            const issue = statuses.get(ref.issue_id);
            // A referenced ticket deleted in its workspace holds nothing.
            if (!issue || resolvedIn(db, issue.status)) continue;
            open.push({ workspace: row.slug, repositoryId, issueId: ref.issue_id, identifier: issue.identifier, status: issue.status });
          }
          return true;
        });
        if (read === null) notHere.push({ status: "not_here", workspace: registeredSlug(hub, repositoryId) ?? repositoryId, repositoryId });
        byRepository.delete(repositoryId);
      }
      return null;
    });
    // No hub on this computer: none of those workspaces can be read here.
    for (const repositoryId of byRepository.keys()) notHere.push({ status: "not_here", workspace: repositoryId, repositoryId });
    return { open, notHere };
  }

  /**
   * What a take tells the session about coordination, in the words `brief-lines.ts` shares:
   * working speculatively, a contract revoked mid-claim, another ticket changing the same files,
   * and a release a person asked for. Undefined when none applies; a failed read says nothing.
   */
  private takeCoordination(issueId: string): { coordination?: CoordinationBriefContext; releaseRequested?: NonNullable<ReturnType<typeof releaseRequestedFor>> } {
    try {
      const issue = this.store.getIssue(issueId);
      const { coordination } = ticketCoordination(this.store, issue);
      const observed = detectObservedOverlaps(this.store, issue);
      const overlaps = observed.overlaps.map((pair) => ({ otherRef: pair.other.identifier, otherAgent: pair.other.checkoutAgent, files: pair.files }));
      const release = releaseRequestedFor(this.store, issue.id, { observed });
      const releaseRequested: ReleaseRequestedBrief | null = release ? { by: release.by, otherRef: release.otherIdentifier, files: release.files } : null;
      const speculative = coordination?.speculative ?? [];
      const agreementRevoked = coordination?.agreementRevoked ?? [];
      const reviews = reviewBrief(this.store, issue);
      if (!reviews.length && !speculative.length && !agreementRevoked.length && !overlaps.length && !releaseRequested) return {};
      const context: CoordinationBriefContext = {
        ref: issue.identifier,
        ...(reviews.length ? { reviews } : {}),
        ...(speculative.length ? { speculative } : {}),
        ...(overlaps.length ? { overlaps } : {}),
        ...(agreementRevoked.length ? { agreementRevoked } : {}),
        ...(releaseRequested ? { releaseRequested } : {}),
      };
      if (reviews.length) context.guidanceLines = coordinationGuidanceLines(context);
      return { coordination: context, ...(release ? { releaseRequested: release } : {}) };
    } catch {
      return {};
    }
  }

  /** The contracts a ticket is built against speculatively now, for the take's snapshot; null when none. */
  private speculativeNow(issueId: string): SpeculativeContract[] | null {
    try {
      const list = resolveGates(this.store, { ids: [issueId], contractsOnly: true }).speculative.get(issueId) ?? [];
      return list.length ? list : null;
    } catch {
      return null;
    }
  }

  // ---------- goal mode ----------

  /** The goal check's input: null unless the run is a goal run over a milestone nobody resolved. */
  private goalFacts(run: Run): RunGoalFacts | null {
    if (run.goal === null || run.scope.kind !== "milestone") return null;
    const milestone = this.store.stmt("SELECT identifier, status FROM issues WHERE id = ?").get(run.scope.issueId) as
      | { identifier: string; status: string }
      | undefined;
    if (!milestone || this.store.isResolvedStatus(milestone.status)) return null;
    const scopeId = run.scope.issueId;
    const check = this.goalRead(() => this.store.milestones().criteriaCheck(scopeId));
    if (check === null) return null;
    return { milestone: milestone.identifier, counts: check.counts, met: check.met, childCap: run.goal.childCap, childrenCreated: run.goal.children.length };
  }

  /**
   * What `start` would do with these options, for a preview (`run drive --dry-run --scope`):
   * every option is read and refused exactly as `start` reads it (the budget, the override's
   * reason, the scope, a live run of the actor's over it, the goal options), and nothing is
   * written. `goal` is the goal the run would carry; null when the scope is not a milestone.
   */
  previewStart(input: StartRunInput): { goal: RunGoalReport | null } {
    const { scope, goal } = this.checkStart(input, nowIso());
    if (goal === null) return { goal: null };
    return { goal: this.goalReport({ scope, goal: { gateOwner: goal.gateOwner, childCap: goal.childCap, children: [], gatedAt: null } }) };
  }

  /** A read-only candidate for the driver, including the same ticket and drain budgets. */
  previewAction(input: StartRunInput | Run): ProspectiveAction {
    const now = nowIso();
    let run: Run;
    if ("id" in input) run = input;
    else {
      const { actor, scope, budget, override, goal } = this.checkStart(input, now);
      const startedBy = input.startedBy === undefined ? this.humanName() : input.startedBy?.trim() || null;
      run = {
        id: "<new run>", actor, startedBy, scope, state: "active", budget, override, tickets: [], instructions: [],
        goal: goal && { ...goal, children: [], gatedAt: null },
        counts: { tickets: 0, taken: 0, done: 0, failed: 0, open: 0 },
        stop: null, startedAt: now, updatedAt: now, endedAt: null,
        ...(scope.kind === "issue" || scope.kind === "milestone" ? { followUps: this.effectiveFollowUps(this.initialFollowUps(input)) } : {}),
      };
    }
    if (run.state === "paused") return { decision: { stop: false, wait: { reason: "paused", detail: {}, message: "Run paused." } } };
    const facts = this.facts(run, now);
    const action = selectNextAction(run, facts);
    if (action.pick && !action.pick.held && !run.override && this.store.getSetting("queue.policy") === "strict") {
      const detail = this.store.queueOrderCheck(action.pick.issueId, run.actor);
      if (detail.expected.length) return action.drain ? parkOutOfOrder(run, facts, action.drain)
        : { decision: { stop: false, wait: { reason: "out_of_order", detail, message: `Take ${detail.expected[0]} first.` } } };
    }
    return action;
  }

  /** The goal as every answer carries it; null on a run that is not a goal run, or whose milestone is gone. */
  goalReport(run: Pick<Run, "scope" | "goal">): RunGoalReport | null {
    if (run.goal === null || run.scope.kind !== "milestone") return null;
    const row = this.store.stmt("SELECT identifier, title, status, gate_state, gate_owner, gate_requested_at, gate_requested_by FROM issues WHERE id = ?")
      .get(run.scope.issueId) as
      | { identifier: string; title: string; status: string; gate_state: string | null; gate_owner: string | null; gate_requested_at: string | null; gate_requested_by: string | null }
      | undefined;
    if (!row) return null;
    const scopeId = run.scope.issueId;
    const goal = this.goalRead(() => this.store.milestones().get(scopeId).goal);
    if (goal === null) return null;
    const created = run.goal.children.length;
    return {
      milestone: { identifier: row.identifier, title: row.title, status: row.status },
      ...goal,
      children: { cap: run.goal.childCap, created, left: Math.max(0, run.goal.childCap - created), refs: run.goal.children.map((child) => child.identifier) },
      gate:
        row.gate_state === null
          ? null
          : {
              state: row.gate_state,
              owner: row.gate_owner ?? "?",
              requestedAt: row.gate_requested_at ?? "",
              requestedBy: row.gate_requested_by,
              byGoalRun: isGoalRunGate(row.gate_requested_by),
              ownedByRun: isGoalRunGate(row.gate_requested_by) && run.goal.gatedAt !== null && row.gate_requested_at === run.goal.gatedAt,
            },
    };
  }

  /**
   * A goal read that must not throw: `run status` and `continue` never fail because the
   * milestone stopped being one (re-kinded, or the kind removed). Its scope then reads
   * as whatever it is now (`scope_gone` when it holds nothing), and the run has no goal.
   */
  private goalRead<T>(read: () => T): T | null {
    try {
      return read();
    } catch (error) {
      if (error instanceof StapleError && (error.code === "validation" || error.code === "not_found")) return null;
      throw error;
    }
  }

  /** The actor's live goal run over a milestone, if it has one: what a criterion mark is attributed to. */
  liveGoalRunOf(actor: string, milestoneId: string): Run | null {
    const row = this.db
      .prepare(`SELECT * FROM runs WHERE actor = ? AND scope_key = ? AND state IN (${LIVE_RUN_STATES.map(() => "?").join(", ")})`)
      .get(actor, milestoneId, ...LIVE_RUN_STATES) as unknown as RunRow | undefined;
    return row ? this.toRun(row) : null;
  }

  /**
   * Keep a gate open on a goal run's milestone, so that it cannot close unreviewed.
   *
   * Nothing to do when the milestone is resolved, when a gate is pending on it (the run's or
   * a person's, either one holds the close), or when it holds nothing a gate can accept yet.
   * A person's `changes_requested` also holds the close and is left standing while the run
   * works; `final` (the goal is met) answers it by gating again, which is the resubmit loop.
   * An approved gate is history: the run gates again, since it is about to add or finish work
   * nobody has reviewed. The run records the gate's `gate_requested_at` as its own.
   */
  private ensureGoalGate(row: RunRow, reason: string, final = false): void {
    if (row.scope_kind !== "milestone" || row.scope_issue_id === null || row.goal_gate_owner === null) return;
    const milestone = this.store.stmt("SELECT id, identifier, status, gate_state FROM issues WHERE id = ?")
      .get(row.scope_issue_id) as { id: string; identifier: string; status: string; gate_state: string | null } | undefined;
    if (!milestone || this.store.isResolvedStatus(milestone.status)) return;
    if (milestone.gate_state === "pending") return;
    if (milestone.gate_state === "changes_requested" && !final) return;
    // A goal-run gate, even on an empty milestone: a member added later cannot close it unreviewed.
    this.store.gateIssue(milestone.id, { owner: row.goal_gate_owner, comment: reason, requestedBy: goalRunGateRequester(row.actor) }, row.actor);
    const gatedAt = (this.store.stmt("SELECT gate_requested_at FROM issues WHERE id = ?").get(milestone.id) as { gate_requested_at: string }).gate_requested_at;
    this.store.stmt("UPDATE runs SET goal_gated_at = ?, updated_at = ? WHERE id = ?").run(gatedAt, nowIso(), row.id);
    this.emit("run_goal_gated", row.actor, { runId: row.id, actor: row.actor, milestone: milestone.identifier, owner: row.goal_gate_owner, final });
  }

  /**
   * Create a ticket for a goal run: a goal check (the run's own, when its scope empties short
   * of the goal) or a follow-up for an unmet criterion (`milestone criterion --follow-up`). It
   * is attributed to the run (`createdBy` the run's actor, `originKind` "run", `originId`
   * `<run id>/<n>`, a `goal-check` or `goal-follow-up` label), made a member of the milestone so it
   * is inside the run's scope, and counted against the run's cap; past the cap it is refused.
   * The gate is made sure of first, so the new member can never be the one that closes the
   * milestone unreviewed.
   */
  createGoalChild(
    runRef: string,
    purpose: RunGoalChildPurpose,
    input: { title: string; description?: string | null; criterion?: { position: number; text: string } | null },
  ): Issue {
    return this.store.journaled(() => {
      const row = this.requireRow(runRef);
      if (row.scope_kind !== "milestone" || row.scope_issue_id === null || row.goal_child_cap === null) {
        throw new StapleError("validation", `Run ${row.id} is not a goal run; only a run over a milestone creates tickets.`, { runId: row.id });
      }
      if (!isLive(row.state)) {
        throw new StapleError("conflict", `Run ${row.id} already ${row.state}; it creates nothing.`, { runId: row.id, state: row.state });
      }
      const created = this.childrenOf(row.id).length;
      if (created >= row.goal_child_cap) {
        throw new StapleError(
          "validation",
          `Run ${row.id} created its cap of ${row.goal_child_cap} ticket(s); a person decides what else the goal needs.`,
          { runId: row.id, childCap: row.goal_child_cap, created },
        );
      }
      const milestone = this.store.getIssue(row.scope_issue_id);
      this.ensureGoalGate(row, `Goal run ${row.id} (${row.actor}) holds ${milestone.identifier} for ${row.goal_gate_owner}'s review while it adds work, so the milestone cannot close unreviewed.`);
      const criterion = input.criterion ?? null;
      const issue = this.store.createIssue({
        title: input.title,
        description:
          input.description?.trim() ||
          (criterion === null ? null : `Follow-up for criterion ${criterion.position} of ${milestone.identifier} ("${milestone.title}"), judged unmet: ${criterion.text}`),
        createdBy: row.actor,
        labels: [GOAL_CHILD_LABELS[purpose]],
        ...(criterion === null ? {} : { acceptanceCriteria: [criterion.text] }),
        originKind: RUN_ORIGIN_KIND,
        // `(origin_kind, origin_id)` is unique, so each ticket is the run's id and its number.
        originId: `${row.id}/${this.lastChildNumber(row.id) + 1}`,
      });
      this.store.milestones().addMember(milestone.id, issue.id, { note: `created by goal run ${row.id}` }, row.actor);
      this.emit("run_goal_child_created", row.actor, { runId: row.id, actor: row.actor, milestone: milestone.identifier, identifier: issue.identifier, purpose, criterion: criterion?.position ?? null });
      return this.store.getIssue(issue.id);
    });
  }

  /** The tickets the run created that stand. A voided one is not listed, and gives its place under the cap back. */
  private childrenOf(runId: string): RunGoal["children"] {
    return (this.store.stmt(`SELECT identifier, title, status, labels FROM issues WHERE origin_kind = ? AND substr(origin_id, 1, ?) = ? AND ${visibleSql(this.db)} ORDER BY created_at, identifier`)
      .all(RUN_ORIGIN_KIND, runId.length + 1, `${runId}/`) as Array<{ identifier: string; title: string; status: string; labels: string }>).map(goalChild);
  }

  /** The highest number a ticket of the run's was given, a voided one's too: a restore brings its number back. */
  private lastChildNumber(runId: string): number {
    const { n } = this.store.stmt("SELECT COALESCE(MAX(CAST(substr(origin_id, ?) AS INTEGER)), 0) AS n FROM issues WHERE origin_kind = ? AND substr(origin_id, 1, ?) = ?")
      .get(runId.length + 2, RUN_ORIGIN_KIND, runId.length + 1, `${runId}/`) as { n: number };
    return n;
  }

  /** Every run's goal children, keyed by run id, in one read (`list`). */
  private childrenByRun(): Map<string, RunGoal["children"]> {
    const rows = this.store.stmt(`SELECT origin_id, identifier, title, status, labels FROM issues WHERE origin_kind = ? AND ${visibleSql(this.db)} ORDER BY created_at, identifier`)
      .all(RUN_ORIGIN_KIND) as Array<{ origin_id: string | null; identifier: string; title: string; status: string; labels: string }>;
    const out = new Map<string, RunGoal["children"]>();
    for (const row of rows) {
      const slash = row.origin_id?.indexOf("/") ?? -1;
      if (slash < 0) continue;
      const runId = row.origin_id!.slice(0, slash);
      const list = out.get(runId);
      if (list) list.push(goalChild(row));
      else out.set(runId, [goalChild(row)]);
    }
    return out;
  }

  /** The goal-check ticket's text: fixed, so the tracker stays deterministic; the session does the judging. */
  private goalCheckTicket(run: Run, milestoneId: string): { title: string; description: string } {
    const milestone = this.store.getIssue(milestoneId);
    const check = this.store.milestones().criteriaCheck(milestoneId);
    const lines = check.criteria.map((criterion) => `${criterion.position}. [${criterion.verdict}] ${criterion.text}${criterion.why ? ` (${criterion.why})` : ""}`);
    const left = run.goal!.childCap - run.goal!.children.length - 1;
    return {
      title: `Goal check: ${milestone.title}`,
      description: [
        `Every ticket in ${milestone.identifier} is resolved, but its goal is not met yet (${check.counts.met} of ${check.counts.total} criteria). Judge each criterion that is not met against the evidence (the members' done comments, documents, the code), and record the verdict:`,
        "",
        `  staple milestone criterion ${milestone.identifier} <n> --met --evidence <ticket | ticket:document | text>`,
        `  staple milestone criterion ${milestone.identifier} <n> --unmet --evidence <why> --follow-up "<title of the work that meets it>"`,
        "",
        `The run may create ${Math.max(0, left)} more ticket(s) after this one; every follow-up counts. Then close this ticket: staple done <this ticket>.`,
        "",
        "Criteria now:",
        ...lines,
      ].join("\n"),
    };
  }

  /**
   * The highest high-water use across the current windows the ceiling reads. An unknown
   * reading is reported as unknown with its reason and never trips the ceiling: no
   * reading is not a reading of 0, and not one of 100 either.
   */
  private ceilingFact(account: string | null, now: string): RunCeilingFact {
    let view: BudgetView;
    try {
      view = this.budget({ ...(account !== null ? { account } : {}), now });
    } catch (error) {
      const code = error instanceof StapleError ? error.code : "budget_unreadable";
      return { usedPercent: null, accountRef: account, limitKey: null, missing: code };
    }
    let best: RunCeilingFact | null = null;
    for (const entry of view.accounts) {
      for (const limit of entry.limits) {
        if (limit.status !== "current" || limit.highWaterPercent === null) continue;
        if (best === null || limit.highWaterPercent > best.usedPercent!) {
          best = { usedPercent: limit.highWaterPercent, accountRef: entry.accountRef, limitKey: limit.limitKey, missing: null };
        }
      }
    }
    return best ?? { usedPercent: null, accountRef: account, limitKey: null, missing: "no_current_reading" };
  }

  // ---------- writes ----------

  /**
   * Start a run. Refused with `conflict`, naming the run, while the actor already has a
   * live run over the same scope; the partial unique index `runs_live_scope_uq` is what
   * makes that hold under two racing starts.
   */
  start(input: StartRunInput): Run {
    const now = nowIso();
    return this.store.journaled(() => {
      const { actor, budget, override, scope, key, goal } = this.checkStart(input, now);
      const instructions = normalizeRunInstructions(input.instructions ?? []);
      const startedBy = input.startedBy === undefined ? this.humanName() : input.startedBy?.trim() || null;
      const id = newId();
      // A `milestone-ref` scope names no local issue: its portable reference is stored on its own.
      const localScope = scope.kind === "issue" || scope.kind === "milestone" ? scope.issueId : null;
      const milestoneRef = scope.kind === "milestone-ref"
        ? JSON.stringify({ repositoryId: scope.repositoryId, issueId: scope.issueId, identifier: scope.identifier, ownerWorkspace: scope.ownerWorkspace })
        : null;
      this.store.stmt(`INSERT INTO runs (id, actor, scope_kind, scope_key, scope_issue_id, state, max_tickets, until_at, ceiling_percent, ceiling_account, override_reason,
                             goal_gate_owner, goal_child_cap, instructions, instructions_seq, started_by, scope_milestone_ref, started_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, actor, scope.kind, key, localScope, budget.maxTickets, budget.until, budget.ceilingPercent, budget.ceilingAccount, override, goal?.gateOwner ?? null, goal?.childCap ?? null, instructions.length === 0 ? null : JSON.stringify(instructions), latestEventSeq(this.db), startedBy, milestoneRef, now, now);
      if (localScope !== null) this.writeFollowUps(id, this.initialFollowUps(input));
      this.emit("run_started", actor, { runId: id, actor, startedBy, scope: scopeJson(scope), budget, override, goal, instructions: instructions.map((entry) => entry.key) });
      if (goal !== null && scope.kind === "milestone") {
        this.ensureGoalGate(
          this.requireRow(id),
          `Goal run ${id} (${actor}) started over ${scope.identifier}: it holds the milestone for ${goal.gateOwner}'s review while it works, so it cannot close unreviewed when its last member lands. The run ends goal_met, leaving this gate for you, once every criterion is met (staple milestone show ${scope.identifier}).`,
        );
      }
      return this.get(id);
    });
  }

  /**
   * A person stops a run: `stopped_by_human`, with who and why. Stopping a run that has
   * already ended changes nothing and answers the run as it stands, so a second press of
   * a Stop button is harmless.
   */
  stop(
    ref: string,
    by: string,
    note: string | null = null,
    reason: Extract<RunStopReason, "stopped_by_human" | "touched_main_line"> = "stopped_by_human",
    detail: Record<string, unknown> = {},
  ): Run {
    return this.store.journaled(() => {
      const row = this.requireRow(ref);
      if (!isLive(row.state)) return this.toRun(row);
      const cleanNote = note?.trim() ? note.trim() : null;
      /**
       * A stopped run holds nothing: the ticket it is still working fails for the stop's
       * reason and is released, on every path that stops a run (a person, the UI, a driver),
       * so no ticket stays claimed by a run that will never come back to it.
       */
      this.releaseHeldCurrent(row, `${reason}: ${cleanNote ?? `stopped by ${by}`}`);
      this.end(row, { reason, state: "stopped", detail, by, note: cleanNote });
      return this.get(row.id);
    });
  }

  /** This machine's person (`machine.humanName`), or null while it is unset. */
  private humanName(): string | null {
    try {
      return readConfig(stapleHome()).config.humanName?.trim() || null;
    } catch {
      return null;
    }
  }

  /** Fail and release the run's current ticket when its actor still holds it; else leave it to `continue`. */
  private releaseHeldCurrent(row: RunRow, why: string): void {
    const open = this.store.stmt("SELECT issue_id FROM run_tickets WHERE run_id = ? AND outcome IS NULL ORDER BY seq DESC LIMIT 1")
      .get(row.id) as { issue_id: string } | undefined;
    if (!open) return;
    const issue = this.store.stmt("SELECT checkout_agent, status FROM issues WHERE id = ?").get(open.issue_id) as
      | { checkout_agent: string | null; status: string }
      | undefined;
    if (issue === undefined || issue.checkout_agent !== row.actor || !this.store.isActiveStatus(issue.status)) return;
    this.settleCurrent(row, "failed", why);
  }

  /**
   * End a live run because a stop rule tripped (what `run continue` calls with the
   * decision it evaluated). The run records the reason and its detail; nobody stopped it.
   */
  finish(ref: string, decision: Extract<StopDecision, { stop: true }>): Run {
    return this.store.journaled(() => {
      const row = this.requireRow(ref);
      if (!isLive(row.state)) return this.toRun(row);
      this.end(row, { reason: decision.reason, state: decision.state, detail: decision.detail, by: null, note: null });
      return this.get(row.id);
    });
  }

  /** Never apply a confirmed action to an unseen worker or a subset of the displayed team. */
  controlScope(scopeId: string, ids: string[], action: "pause" | "resume" | "stop", by: string): void {
    this.store.journaled(() => {
      const live = this.store.stmt("SELECT id FROM runs WHERE scope_issue_id = ? AND state IN ('active', 'paused')")
        .all(scopeId) as Array<{ id: string }>;
      const expected = new Set(ids);
      if (!live.length || live.length !== ids.length || live.some(({ id }) => !expected.has(id))) {
        throw new StapleError("conflict", "The workers on this initiative changed. Check the current list and try again.");
      }
      for (const { id } of live) {
        if (action === "stop") this.stop(id, by, "Stopped all workers on the initiative");
        else this.setState(id, action === "pause" ? "paused" : "active", by);
      }
    });
  }

  /** Pause a live run, or resume a paused one. Same state is a no-op without an event. */
  setState(ref: string, state: "active" | "paused", by: string): Run {
    return this.store.journaled(() => {
      const row = this.requireRow(ref);
      if (!isLive(row.state)) {
        throw new StapleError("conflict", `Run ${row.id} already ${row.state} (${row.stop_reason ?? "no reason"}); start a new one.`, { runId: row.id, state: row.state });
      }
      if (row.state === state) return this.toRun(row);
      const now = nowIso();
      this.store.stmt("UPDATE runs SET state = ?, updated_at = ? WHERE id = ?").run(state, now, row.id);
      this.emit("run_state_changed", by, { runId: row.id, actor: row.actor, from: row.state, to: state, by });
      return this.get(row.id);
    });
  }

  /**
   * `run continue`: THE decision point every provider calls after finishing, or failing,
   * a ticket. One transaction, so two drivers asking at once are serialized and never
   * both take the same row. In order:
   *
   *  1. Resolve the run: `run`, else the actor's one live run. With none live, the
   *     actor's most recently ended run that still has an unsettled ticket (stopped by a
   *     person or a budget mid-ticket), so the ticket is settled and the driver hears why
   *     the run ended. With neither, `{action: "stop", reason: "no_run"}`, not an error: a
   *     driver's loop has one exit, the stop answer. Several live runs without `run` are
   *     refused (validation): name one.
   *  2. Record the current ticket (the run's last open one), in any run state, by
   *     {@link settleCurrent}. A ticket the actor still holds, with no outcome stated, is
   *     not finished: it is RESUMED below rather than recorded.
   *  3. Ended run: answer `stop` with the reason it ended with. Paused run: answer `wait`
   *     (`paused`) and change nothing else: pausing is not stopping, and the run resumes
   *     where it was on `run resume`.
   *  4. Evaluate the stop rules. A trip ends the run (`finish`) and answers `stop`; a wait
   *     answers `wait` (`waiting_on_others`) and leaves the run live. Before that, a ticket
   *     the actor is still working that is no longer inside the scope (the scope is gone,
   *     or the ticket left it) is failed and released rather than resumed.
   *  5. Take, in this order: the current ticket if it is resumed; another row in scope the
   *     actor already holds (finish your own work before claiming more); else the scoped
   *     queue's `next`. The take IS the claim: `checkoutIssue` runs in this same
   *     transaction, so a take is a held ticket or nothing. Under `queue.policy = strict`
   *     the checkout's order guard reads the WHOLE plan, as for any agent: a scope is not
   *     a licence to jump the queue. A run started with an override (`run start --override
   *     -m <why>`) retakes a refused row as an override checkout with that reason, recorded
   *     as `queue_overridden` exactly as `checkout --override` records it; a run without
   *     one answers `wait` (`out_of_order`, with the refusal's detail). A ticket whose flow
   *     begins with a person is started for them, never handed out and never counted; when
   *     nothing else is left the run stops on it (`vp_blocked`).
   *
   * A ticket its actor's outcome took to a stage whose review has to come from another session is
   * one the actor still holds, so it is handed back the same way: whoever asks next is to be a
   * fresh session (`run drive` always is, and the stop hook lets the old one go).
   *
   * On a resume the ticket budget is not read: `--max-tickets` caps what a run TAKES, and
   * handing back the ticket it is still working takes nothing. Every other rule applies.
   */
  continue(input: ContinueInput): ContinueAnswer {
    if (input.outcome !== undefined && !(RUN_TICKET_OUTCOMES as readonly string[]).includes(input.outcome)) {
      throw new StapleError("validation", `A ticket's outcome is done or failed; got "${String(input.outcome)}".`);
    }
    const actor = input.actor?.trim() ? input.actor.trim() : null;
    if (input.run == null && actor === null) throw new StapleError("validation", "run continue needs an actor (--actor or STAPLE_AGENT) or a run id (--run).");
    return this.store.journaled(() => {
      let row: RunRow;
      if (input.run != null) {
        row = this.requireRow(input.run);
        if (actor !== null && actor !== row.actor) {
          throw new StapleError("validation", `Run ${row.id} is ${row.actor}'s, not ${actor}'s; only its actor continues it.`, { runId: row.id, actor: row.actor });
        }
      } else if (this.list({ actor }).length > 0) {
        row = this.requireRow(this.liveRunOf(actor!).id);
      } else {
        const unsettled = this.db
          .prepare(
            `SELECT * FROM runs r WHERE r.actor = ? AND r.state NOT IN (${LIVE_RUN_STATES.map(() => "?").join(", ")})
               AND EXISTS (SELECT 1 FROM run_tickets t WHERE t.run_id = r.id AND t.outcome IS NULL)
             ORDER BY r.ended_at DESC, r.updated_at DESC, r.id DESC LIMIT 1`,
          )
          .get(actor, ...LIVE_RUN_STATES) as unknown as RunRow | undefined;
        if (!unsettled) {
          return {
            action: "stop",
            reason: "no_run",
            detail: { actor },
            message: `${actor} has no active or paused run (staple run start --scope <queue|follow-ups|ref>).`,
            recorded: null,
            run: null,
            goal: null,
          };
        }
        row = unsettled;
      }

      let { recorded, resume } = this.settleCurrent(row, input.outcome, input.reason ?? null);
      /**
       * Every continue of a live goal run makes sure its gate stands (idempotent): one missing
       * since the start (a person approved it) would let a member landing now close the
       * milestone unreviewed.
       */
      if (isLive(row.state)) {
        this.ensureGoalGate(
          row,
          `Goal run ${row.id} (${row.actor}) holds this milestone for ${row.goal_gate_owner ?? "its owner"}'s review while it works, so it cannot close unreviewed.`,
        );
      }
      let run = this.get(row.id);

      if (!isLive(run.state)) {
        const ended = run.stop!;
        return { action: "stop", reason: ended.reason, detail: ended.detail, message: `The run already ended (${ended.reason}).`, recorded, run, goal: this.goalReport(run) };
      }
      if (run.state === "paused") {
        return {
          action: "wait",
          reason: "paused",
          detail: {},
          message: `Run ${run.id} is paused; it takes nothing until it is resumed (staple run resume ${run.id}).`,
          retryAfterSeconds: CONTINUE_RETRY_AFTER_SECONDS,
          recorded,
          run,
          goal: this.goalReport(run),
        };
      }
      if (row.scope_issue_id && run.followUps?.invalid) this.readFollowUps(row.id);

      const now = nowIso();
      const facts = this.facts(run, now);
      /**
       * A ticket the actor is still working that is no longer inside the scope (its scope is
       * gone, or it was moved out) is not this run's to resume, and must not stay claimed by a
       * run that will never come back to it: it fails and is released, on the record.
       */
      if (resume !== null && run.scope.kind !== "queue") {
        const id = resume.issueId;
        // A `milestone-ref` owner this computer cannot read says nothing about the ticket: keep it.
        const outside = facts.notHere?.length ? false : (facts.scopeGone ? true : !run.followUps?.drained.includes(id) && !facts.workable.some(r => r.issueId === id)
          && !facts.waiting.some(r => r.issueId === id) && !facts.drainable?.some(r => r.issueId === id)
          && !facts.followUps?.parked.some(r => r.issueId === id));
        if (outside) {
          const why = `${resume.identifier} is no longer inside ${scopeLabel(run.scope)}${facts.scopeGone ? `: ${facts.scopeGone}` : "."}`;
          ({ recorded } = this.settleCurrent(row, "failed", why));
          resume = null;
          run = this.get(row.id);
        }
      }
      const dispatch = (prospective: ProspectiveAction): ContinueAnswer => {
        const { decision, drain } = prospective;
        if (decision.stop) {
          if (decision.reason === "goal_met") {
            const identifier = String(decision.detail.milestone);
            this.ensureGoalGate(
              row,
              `Goal run ${run.id} (${run.actor}): every criterion of ${identifier} is met. Review the goal check (staple milestone show ${identifier}) and approve, or request changes.`,
              true,
            );
          }
          run = this.finish(run.id, decision);
          // An ended run holds nothing: the ticket it would have handed back fails for the stop's reason.
          if (resume !== null) {
            ({ recorded } = this.settleCurrent(this.requireRow(row.id), undefined, null));
            run = this.get(row.id);
          }
          return { action: "stop", reason: decision.reason, detail: decision.detail, message: decision.message, recorded, run, goal: this.goalReport(run) };
        }
        if (decision.wait) {
          return { action: "wait", ...decision.wait, retryAfterSeconds: CONTINUE_RETRY_AFTER_SECONDS, recorded, run, goal: this.goalReport(run) };
        }

        let pick: RunFacts["workable"][number];
        let why: string;
        if (decision.goalCheck) {
          // The goal check: the scope is empty short of the goal, so the run creates the ticket
          // that judges it, inside this transaction, and takes it like any other.
          const ticket = this.createGoalChild(run.id, "goal_check", this.goalCheckTicket(run, row.scope_issue_id!));
          pick = { issueId: ticket.id, identifier: ticket.identifier, held: false };
          why = `${ticket.identifier} is the goal check: ${decision.goalCheck.message}`;
        } else {
          pick = prospective.pick!;
          why =
            resume !== null
              ? facts.sessions && nextSessionStage(this.store, pick.issueId, "") !== null
                ? `${pick.identifier} is this run's current ticket, at a stage whose review has to come from another session than the work: a session that did none of it carries on.`
                : `${pick.identifier} is this run's current ticket and you still hold it: carry on with it.`
              : pick.held
                ? `${pick.identifier} is in scope and already held by you: finish it before taking more.`
                : `${pick.identifier} is next in ${scopeLabel(run.scope)} by the pickup queue's order.`;
        }
        let issue;
        let onFlow = false;
        const claim = {
          stamp: (): SessionStamp => ({ ...(input.stamp?.() ?? { session: null, sharedSession: false, process: null, provider: null, model: null }), run: true }),
          onFlow: () => { onFlow = true; },
        };
        try {
          issue = this.store.checkoutIssue(pick.issueId, run.actor, undefined, claim);
        } catch (error) {
          if (!(error instanceof StapleError) || error.code !== "out_of_order") throw error;
          if (run.override === null) {
            if (drain) return dispatch(parkOutOfOrder(run, facts, drain));
            /**
             * A goal-check ticket the plan refuses stays created and in scope: the next
             * continue offers it again as ordinary work (and creates no second one), so the
             * cap counts it once.
             */
            return {
              action: "wait",
              reason: "out_of_order",
              detail: error.detail ?? {},
              message: `${error.message} This run follows the plan: queue its scope ahead, or start it with --override -m <why>.`,
              retryAfterSeconds: CONTINUE_RETRY_AFTER_SECONDS,
              recorded,
              run: (run = this.get(row.id)),
              goal: this.goalReport(run),
            };
          }
          // The refused checkout wrote nothing (its savepoint rolled back): take it again, on the record.
          issue = this.store.checkoutIssue(pick.issueId, run.actor, undefined, { ...claim, overrideReason: run.override });
          why = `${why} It steps over the plan by this run's override: ${run.override}`;
        }
        /**
         * A flow that begins with a person took the claim (`waitsOnPerson`): the ticket is in their
         * Inbox and is nobody's to work, so it is not this run's. It is neither handed out nor
         * counted, and the run goes on to what is next with it among the blocks on a person.
         */
        if (issue.checkoutAgent === null) return dispatch(selectNextAction(run, this.facts(run, now), null));
        if (this.writeTaken(row, issue.id, issue.identifier) && drain) {
          const meta = this.readFollowUps(run.id);
          if (!meta.drained.includes(issue.id)) this.writeFollowUps(run.id, { ...meta, drained: [...meta.drained, issue.id] });
        }
        const handed = this.takeInstructions(row, issue.id, run);
        const taken = this.get(row.id);
        const steps = this.store.queue().pickupSteps(run.scope, issue.id);
        const followUp = drain ?? (issue.originKind === "finding" || run.followUps?.drained.includes(issue.id)
          ? this.store.queue().effectiveQueue({ scope: FOLLOW_UPS_SCOPE }).rows.find(r => r.issueId === issue.id)?.followUp : null);
        const context = followUp ? { followUp: { foundIn: followUp.foundIn, priority: followUp.priority, proximity: followUp.proximity, createdAt: followUp.createdAt } } : {};
        if (followUp) why += ` Follow-up from ${followUp.foundIn} (${followUp.priority}).`;
        const coordination = this.takeCoordination(issue.id);
        if (coordination.releaseRequested) {
          why = `${why} ${coordination.releaseRequested.message} Checkpoint and release it at your next handoff; the run will not hand it back until ${coordination.releaseRequested.otherIdentifier} is done.`;
        }
        return { action: "take", ref: issue.identifier, issueId: issue.id, title: issue.title, why, resumed: resume !== null, recorded, run: taken, goal: this.goalReport(taken), ...context, ...handed, ...(onFlow ? stageBlock(this.store, issue.id) : {}), ...steps, ...coordination };
      };
      return dispatch(selectNextAction(run, facts, resume));
    });
  }

  /**
   * Settle the run's current ticket (its last open one) before anything is decided.
   *
   *  - An outcome stated by the caller wins. `failed` on a ticket the actor still holds
   *    also releases the claim, ending its attempt `failed` with the reason, so a dead
   *    session's ticket goes back to the queue instead of staying held. `done` on a
   *    ticket the actor still holds is refused: move it first (review or done).
   *  - Nothing stated and the actor still holds it, in an active status: not finished.
   *    Nothing is recorded and the ticket is returned to be resumed.
   *  - The actor still holds it and a person voided it meanwhile: failed and released, whatever
   *    the caller said but `failed`.
   *  - Else the actor's attempt that ended on it after the take: `completed` is done,
   *    `failed` is failed.
   *  - Else the ticket's status: done, review or gated means the work was handed on
   *    (done); anything else means it left the actor's hands unfinished (failed, with
   *    why). Counting that as a failure is the safe direction: two in a row stop the run
   *    for a person to look.
   */
  private settleCurrent(
    row: RunRow,
    stated: RunTicketOutcome | undefined,
    statedReason: string | null,
  ): { recorded: ContinueRecorded | null; resume: RunFacts["workable"][number] | null } {
    const ticket = this.store.stmt("SELECT * FROM run_tickets WHERE run_id = ? AND outcome IS NULL ORDER BY seq DESC LIMIT 1")
      .get(row.id) as unknown as TicketRow | undefined;
    if (!ticket) return { recorded: null, resume: null };
    const issue = this.store.stmt("SELECT id, identifier, status, checkout_agent, voided_at, voided_by FROM issues WHERE id = ?").get(ticket.issue_id) as
      | { id: string; identifier: string; status: string; checkout_agent: string | null; voided_at: string | null; voided_by: string | null }
      | undefined;
    const ref = issue?.identifier ?? ticket.identifier;
    const stillHeld = issue !== undefined && issue.checkout_agent === row.actor && this.store.isActiveStatus(issue.status);
    const reasonText = statedReason?.trim() ? statedReason.trim() : null;
    const record = (outcome: RunTicketOutcome, reason: string | null, source: ContinueRecorded["source"], attemptId: string | null = null) => {
      this.writeOutcome(row, ticket, outcome, reason, attemptId);
      return { recorded: { ref, outcome, reason, source }, resume: null };
    };

    // Voided while the actor worked it: every write to it is refused, so there is nothing to resume
    // or to hand on. The claim is given back, and what it was is on the record.
    if (stillHeld && issue!.voided_at !== null && stated !== "failed") {
      const why = `${ref} was voided${issue!.voided_by ? ` by ${issue!.voided_by}` : ""} while ${row.actor} worked it`;
      this.store.releaseIssue(issue!.id, row.actor, { attempt: { outcome: "failed", reason: why } });
      return record("failed", why, "status");
    }

    if (stated !== undefined) {
      if (stillHeld && stated === "done") {
        throw new StapleError(
          "validation",
          `${ref} is still ${issue!.status} and held by ${row.actor}; move it to review or done before recording it done (staple status ${ref} in_review).`,
          { runId: row.id, identifier: ref, status: issue!.status },
        );
      }
      if (stillHeld && stated === "failed") {
        const why = reasonText ?? "the run's driver reported the ticket failed";
        this.store.releaseIssue(issue!.id, row.actor, { attempt: { outcome: "failed", reason: why } });
        return record("failed", why, "stated");
      }
      return record(stated, reasonText, "stated");
    }
    if (stillHeld && isLive(row.state)) {
      return { recorded: null, resume: { issueId: issue!.id, identifier: issue!.identifier, held: true } };
    }
    /**
     * The run ended while its actor still holds the ticket, and nobody said how it went. No
     * run will ever come back to it, so leaving it held would park it for good (and a later
     * run could take it while this row stays open). It failed for the reason the run ended,
     * and goes back to the queue: what the driver states when a stop ends its session.
     */
    if (stillHeld) {
      const why = `${row.stop_reason ?? row.state}: the run ended while ${ref} was still held`;
      this.store.releaseIssue(issue!.id, row.actor, { attempt: { outcome: "failed", reason: why } });
      return record("failed", why, "status");
    }

    const attempt = this.store.stmt(`SELECT id, outcome, end_reason FROM attempts
          WHERE issue_id = ? AND agent = ? AND role = 'worker' AND state = 'ended' AND ended_at >= ?
          ORDER BY ended_at DESC, id DESC LIMIT 1`)
      .get(ticket.issue_id, row.actor, ticket.taken_at) as { id: string; outcome: string | null; end_reason: string | null } | undefined;
    if (attempt?.outcome === "completed") return record("done", null, "attempt", attempt.id);
    if (attempt?.outcome === "failed") return record("failed", attempt.end_reason, "attempt", attempt.id);

    if (issue === undefined) return record("failed", `${ref} no longer exists here.`, "status");
    const category = this.store.categoryOf(issue.status);
    if (category === "done" || category === "review" || category === "gated") return record("done", null, "status");
    const ended = attempt ? `, its attempt ended ${attempt.outcome ?? "without an outcome"}${attempt.end_reason ? ` (${attempt.end_reason})` : ""}` : "";
    const holder = issue.checkout_agent && issue.checkout_agent !== row.actor ? `, now held by ${issue.checkout_agent}` : "";
    return record("failed", `${ref} left ${row.actor}'s hands unfinished: ${issue.status}${holder}${ended}.`, "status");
  }

  /**
   * LOW-LEVEL, not an adapter API (module comment, "One write path"): `continue` takes and
   * claims in one step. Record that the run took a ticket. The run must be active and the issue inside its
   * scope. Taking a ticket the run already holds open is a replay and writes nothing.
   */
  recordTicketTaken(ref: string, issueRef: string): Run {
    return this.store.journaled(() => {
      const row = this.requireRow(ref);
      if (row.state !== "active") {
        throw new StapleError("conflict", `Run ${row.id} is ${row.state}; it takes no tickets.`, { runId: row.id, state: row.state });
      }
      const issue = this.store.liveTarget(issueRef);
      const scopeId = row.scope_kind === "follow_ups" ? FOLLOW_UPS_SCOPE : row.scope_issue_id;
      const contains = row.scope_kind === "milestone-ref" ? this.scopeContains(this.toRun(row)) : null;
      const work = scopeId ? this.store.queue().scopeMembership(scopeId) : null;
      if ((work && !work.contains(issue.id) && !work.pulledBlockers.has(issue.id)) || (contains !== null && !contains(issue.id))) {
        throw new StapleError("validation", `${issue.identifier} is not work inside ${scopeLabel(this.scopeOf(row))}.`, { identifier: issue.identifier, runId: row.id });
      }
      this.writeTaken(row, issue.id, issue.identifier);
      return this.get(row.id);
    });
  }

  /** Append a taken ticket, unless the run already holds it open (a replay writes nothing). */
  private writeTaken(row: RunRow, issueId: string, identifier: string): boolean {
    const open = this.store.stmt("SELECT seq FROM run_tickets WHERE run_id = ? AND issue_id = ? AND outcome IS NULL").get(row.id, issueId);
    if (open) return false;
    const seq = ((this.store.stmt("SELECT MAX(seq) AS seq FROM run_tickets WHERE run_id = ?").get(row.id) as { seq: number | null }).seq ?? 0) + 1;
    const now = nowIso();
    // The speculative contracts at take time stay with the take, after the producer finishes.
    const speculative = this.speculativeNow(issueId);
    this.store.stmt("INSERT INTO run_tickets (run_id, seq, issue_id, identifier, taken_at, workspace, speculative) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(row.id, seq, issueId, identifier, now, this.store.slug, speculative === null ? null : JSON.stringify(speculative));
    this.store.stmt("UPDATE runs SET updated_at = ? WHERE id = ?").run(now, row.id);
    this.emit("run_ticket_taken", row.actor, { runId: row.id, actor: row.actor, identifier, seq });
    return true;
  }

  /**
   * LOW-LEVEL, not an adapter API (module comment, "One write path"): `continue` settles
   * the current ticket itself. Record the outcome of the ticket the run took on
   * `issueRef`: `done` or `failed`.
   *
   * Without an outcome it is read from the execution attempt the run's actor ended on that
   * issue after taking it: `failed` (`--outcome failed`) is failed and `completed` is done.
   * Any other ending (yielded, interrupted) or no ended attempt says nothing about success
   * and is refused, asking for the outcome to be stated.
   */
  recordTicketOutcome(ref: string, issueRef: string, outcome?: RunTicketOutcome, reason?: string | null): Run {
    if (outcome !== undefined && !(RUN_TICKET_OUTCOMES as readonly string[]).includes(outcome)) {
      throw new StapleError("validation", `A ticket's outcome is done or failed; got "${String(outcome)}".`);
    }
    return this.store.journaled(() => {
      const row = this.requireRow(ref);
      const issue = this.store.getIssue(issueRef);
      const ticket = this.store.stmt("SELECT * FROM run_tickets WHERE run_id = ? AND issue_id = ? AND outcome IS NULL ORDER BY seq DESC LIMIT 1")
        .get(row.id, issue.id) as unknown as TicketRow | undefined;
      if (!ticket) {
        throw new StapleError("not_found", `Run ${row.id} has no open ticket on ${issue.identifier}.`, { runId: row.id, identifier: issue.identifier });
      }
      let resolved = outcome ?? null;
      let why = reason?.trim() ? reason.trim() : null;
      let attemptId: string | null = null;
      if (resolved === null) {
        const attempt = this.store.stmt(`SELECT id, outcome, end_reason FROM attempts
              WHERE issue_id = ? AND agent = ? AND role = 'worker' AND state = 'ended' AND ended_at >= ?
              ORDER BY ended_at DESC, id DESC LIMIT 1`)
          .get(issue.id, row.actor, ticket.taken_at) as { id: string; outcome: string | null; end_reason: string | null } | undefined;
        resolved = attempt?.outcome === "failed" ? "failed" : attempt?.outcome === "completed" ? "done" : null;
        if (resolved === null) {
          throw new StapleError(
            "validation",
            `No outcome to read for ${issue.identifier}: ${row.actor}'s attempt on it ${attempt ? `ended ${attempt.outcome ?? "without an outcome"}` : "has not ended"}. State it: done or failed.`,
            { runId: row.id, identifier: issue.identifier, attemptId: attempt?.id ?? null },
          );
        }
        attemptId = attempt!.id;
        why ??= resolved === "failed" ? attempt!.end_reason : null;
      }
      this.writeOutcome(row, ticket, resolved, why, attemptId);
      return this.get(row.id);
    });
  }

  private writeOutcome(row: RunRow, ticket: TicketRow, outcome: RunTicketOutcome, reason: string | null, attemptId: string | null): void {
    const now = nowIso();
    this.store.stmt("UPDATE run_tickets SET outcome = ?, reason = ?, attempt_id = ?, recorded_at = ? WHERE run_id = ? AND seq = ?")
      .run(outcome, reason, attemptId, now, row.id, ticket.seq);
    this.store.stmt("UPDATE runs SET updated_at = ? WHERE id = ?").run(now, row.id);
    this.emit("run_ticket_recorded", row.actor, { runId: row.id, actor: row.actor, identifier: ticket.identifier, seq: ticket.seq, outcome, reason });
  }

  // ---------- internals ----------

  private end(row: RunRow, stop: { reason: RunStopReason; state: "stopped" | "completed"; detail: Record<string, unknown>; by: string | null; note: string | null }): void {
    const now = nowIso();
    if (row.scope_issue_id) {
      const read = this.readFollowUpsSafe(row.id);
      if (!read.invalid) this.writeFollowUps(row.id, { v: 1, ...this.effectiveFollowUps(read.meta) });
    }
    this.store.stmt("UPDATE runs SET state = ?, stop_reason = ?, stop_detail = ?, stopped_by = ?, stop_note = ?, updated_at = ?, ended_at = ? WHERE id = ?")
      .run(stop.state, stop.reason, JSON.stringify(stop.detail), stop.by, stop.note, now, now, row.id);
    this.emit("run_stopped", stop.by ?? row.actor, {
      runId: row.id,
      actor: row.actor,
      from: row.state,
      state: stop.state,
      reason: stop.reason,
      detail: stop.detail,
      by: stop.by,
      note: stop.note,
    });
  }

  /** Run events name no issue: a run is not a fact about one issue, and nothing re-emits them. */
  private emit(kind: string, actor: string, payload: Record<string, unknown>): void {
    insertEvent(this.db, { kind, issueId: null, actor, payload });
  }

  /**
   * A milestone run's goal settings: the gate owner (`gateOwner`, else
   * {@link DEFAULT_GATE_OWNER}, whatever the milestone's assignee) and the cap. Goal settings
   * on any other scope are refused rather than ignored.
   */
  /**
   * Every check `start` makes before it writes, in its order: the actor, the budget, the
   * override's reason, the scope, no live run of the actor's over it, the goal options.
   */
  private checkStart(input: StartRunInput, now: string) {
    const actor = input.actor.trim();
    if (actor === "") throw new StapleError("validation", "A run needs an actor: pass --actor or set STAPLE_AGENT.");
    const budget = this.parseBudget(input, now);
    // As on checkout: an override is a person's decision, so it always carries a reason.
    const override = input.override === undefined ? null : input.override.trim();
    if (override === "") {
      throw new StapleError("validation", "An override needs a reason. Pass a non-empty reason (CLI `run start --override -m \"<why>\"`, MCP `override_reason`).");
    }
    const scope = this.resolveScope(input.scope);
    if ((input.followUps !== undefined || input.followUpCap !== undefined) && scope.kind !== "issue" && scope.kind !== "milestone") {
      throw new StapleError("validation", "--followups and --followup-cap require an issue or milestone scope.");
    }
    if (input.followUps !== undefined && !FOLLOW_UP_RUN_POLICIES.includes(input.followUps)) {
      throw new StapleError("validation", "--followups must be park, drain_high or drain_all.");
    }
    if (input.followUpCap !== undefined && !validCap(input.followUpCap)) {
      throw new StapleError("validation", `--followup-cap must be an integer from 0 to ${FOLLOW_UP_RUN_CAP_MAX}.`);
    }
    if (input.parallel) {
      if (scope.kind !== "issue" || budget.maxTickets !== null) {
        throw new StapleError("validation", "Parallel workers need a new epic or parent scope without --max-tickets.");
      }
      const held = this.store.stmt("SELECT id, identifier, status FROM issues WHERE checkout_agent = ?")
        .all(actor) as Array<{ id: string; identifier: string; status: string }>;
      if (held.length > 0) {
        const membership = this.store.queue().scopeMembership(scope.issueId);
        const claim = held.find((row) => this.store.isActiveStatus(row.status) &&
          (membership.contains(row.id) || membership.pulledBlockers.has(row.id) || membership.scopeFollowUps.has(row.id)));
        if (claim) throw new StapleError("conflict", `${actor} already holds ${claim.identifier}. Choose a different --actor for the worker team.`);
      }
    }
    const key = scope.kind === "follow_ups" ? FOLLOW_UPS_SCOPE : runScopeKey(scope);
    const live = this.db
      .prepare(`SELECT * FROM runs WHERE actor = ? AND scope_key = ? AND state IN (${LIVE_RUN_STATES.map(() => "?").join(", ")})`)
      .get(actor, key, ...LIVE_RUN_STATES) as unknown as RunRow | undefined;
    if (live) {
      throw new StapleError(
        "conflict",
        `${actor} already has a live run over ${scopeLabel(scope)}: ${live.id} (${live.state}, started ${live.started_at}). Stop it first (staple run stop ${live.id}).`,
        { runId: live.id, state: live.state, actor, scope: scopeJson(scope) },
      );
    }
    const goal = this.parseGoal(input, scope);
    if (scope.kind === "milestone") this.assertHorizonRunsToGoal(scope.issueId, scope.identifier ?? scope.issueId);
    return { actor, budget, override, scope, key, goal };
  }

  /**
   * A goal run over a horizon only when the person set it to run until its goal is met: a goal
   * run gates the close for a goal check, which a horizon set to stop at its work, or at each
   * epic, is not to get (design/plan.md, "Lenses"). Its work is taken from the queue instead.
   */
  private assertHorizonRunsToGoal(issueId: string, identifier: string): void {
    const row = this.store.stmt("SELECT plan_run_mode FROM issues WHERE id = ? AND kind = ? AND plan_rank IS NOT NULL").get(issueId, MILESTONE_KIND) as
      | { plan_run_mode: string | null }
      | undefined;
    if (row === undefined) return;
    this.store.plan().assertEnabled();
    if (row.plan_run_mode === "goal") return;
    throw new StapleError(
      "validation",
      `${identifier} is a horizon set to run ${isRunMode(row.plan_run_mode) ? RUN_MODES[row.plan_run_mode].label.toLowerCase() : "not set"}, and a goal run would hold it for a goal check it is not set to make. Take its work from the queue (staple queue next); the person changes how far it runs in the Plan view.`,
      { runMode: row.plan_run_mode },
    );
  }

  private parseGoal(input: Pick<StartRunInput, "gateOwner" | "goalChildCap">, scope: RunScope): { gateOwner: string; childCap: number } | null {
    const owner = input.gateOwner?.trim() ? input.gateOwner.trim() : null;
    if (scope.kind === "milestone-ref" && (owner !== null || input.goalChildCap !== undefined)) {
      throw new StapleError("validation", `Only ${scope.ownerWorkspace ?? "the milestone's own workspace"} checks ${scope.identifier ?? "the milestone"}'s goal; a run here works this workspace's part of it, without --gate-owner or --goal-cap.`);
    }
    if (scope.kind !== "milestone") {
      if (owner !== null || input.goalChildCap !== undefined) {
        throw new StapleError("validation", "--gate-owner and --goal-cap set a goal run; they need a milestone --scope.");
      }
      return null;
    }
    const childCap = input.goalChildCap ?? GOAL_CHILD_CAP_DEFAULT;
    if (!Number.isInteger(childCap) || childCap < 0) {
      throw new StapleError("validation", `--goal-cap is a whole number of tickets, 0 or more; got ${childCap}.`);
    }
    return { gateOwner: owner ?? DEFAULT_GATE_OWNER, childCap };
  }

  private parseBudget(input: StartRunInput, now: string): RunBudget {
    const maxTickets = input.maxTickets ?? null;
    if (maxTickets !== null && (!Number.isInteger(maxTickets) || maxTickets < 1)) {
      throw new StapleError("validation", `--max-tickets is a whole number of at least 1; got ${maxTickets}.`);
    }
    let until: string | null = null;
    if (input.until !== undefined) {
      const seconds = parseRelativeSeconds(input.until);
      until = seconds !== null ? new Date(Date.parse(now) + seconds * 1000).toISOString() : normalizeInstant(input.until.trim());
      if (until === null) {
        throw new StapleError("validation", `--until takes an ISO-8601 instant with a zone (2026-09-28T18:00:00Z) or a duration from now (90m, 2h, 1d); got "${input.until}".`);
      }
      if (Date.parse(until) <= Date.parse(now)) throw new StapleError("validation", `--until ${until} is not in the future.`);
    }
    const ceilingPercent = input.ceilingPercent ?? null;
    if (ceilingPercent !== null && (!Number.isFinite(ceilingPercent) || ceilingPercent <= 0 || ceilingPercent > 100)) {
      throw new StapleError("validation", `--ceiling is a used percentage above 0 and at most 100; got ${ceilingPercent}.`);
    }
    const ceilingAccount = input.ceilingAccount?.trim() ? input.ceilingAccount.trim() : null;
    if (ceilingAccount !== null && ceilingPercent === null) {
      throw new StapleError("validation", "--ceiling-account names the account --ceiling reads; pass --ceiling too.");
    }
    return { maxTickets, until, ceilingPercent, ceilingAccount };
  }

  /**
   * `queue`, or an issue that can hold work: a milestone, or an epic or parent with at
   * least one child. A leaf is refused (check it out instead) and so is a resolved scope,
   * whose goal is already met.
   */
  private resolveScope(raw: string): RunScope {
    const text = raw.trim();
    if (text === "") throw new StapleError("validation", "--scope is queue, follow-ups or the reference of an epic, a parent or a milestone.");
    if (isFollowUpsScope(text)) return { kind: "follow_ups" };
    if (text.toLowerCase() === "queue") return { kind: "queue" };
    const foreign = this.foreignMilestoneScope(text);
    if (foreign !== null) return foreign;
    const issue = this.store.liveTarget(text.replace(new RegExp(`^${escapeRegExp(this.store.slug)}:`), ""));
    if (this.store.isResolvedStatus(issue.status)) {
      throw new StapleError("validation", `${issue.identifier} is ${issue.status}; a run over it would have nothing to do.`, { identifier: issue.identifier, status: issue.status });
    }
    if (issue.kind === MILESTONE_KIND) return { kind: "milestone", issueId: issue.id, identifier: issue.identifier };
    const child = this.store.stmt(`SELECT 1 AS hit FROM issues WHERE parent_id = ? AND ${visibleSql(this.db)} LIMIT 1`).get(issue.id);
    // One beneath a voided child of it is work of its own scope too (`QueueStore.holdsWork`).
    if (!child && !this.store.queue().holdsWork(issue.id)) {
      throw new StapleError(
        "validation",
        `${issue.identifier} has no children, so there is nothing to run over; check it out instead (staple checkout ${issue.identifier}).`,
        { identifier: issue.identifier },
      );
    }
    return { kind: "issue", issueId: issue.id, identifier: issue.identifier };
  }

  /**
   * A milestone another workspace owns, named `<workspace>:<ID>` or by an identifier with another
   * workspace's prefix: a `milestone-ref` scope over this workspace's part of it. Null when the
   * reference is this workspace's own. Refused `not_found` with `detail.code` `not_here` when the
   * owner is registered but its database is not readable on this computer.
   */
  private foreignMilestoneScope(text: string): RunScope | null {
    const colon = /^([^:\s]+):(\S+)$/.exec(text);
    const slug = colon?.[1] ?? null;
    const ref = (colon?.[2] ?? text).toUpperCase();
    if (slug === this.store.slug) return null;
    const prefix = ticketPrefix(ref);
    if (slug === null && (!prefix || prefix === this.store.prefix)) return null;
    const answer = withHub(stapleHome(), null, (hub) => {
      const where = slug !== null ? { column: "slug", key: slug } : { column: "prefix", key: prefix! };
      const registration = hub.prepare(`SELECT slug, prefix, repository_id AS repositoryId FROM workspaces WHERE ${where.column} = ? AND repository_id IS NOT NULL ORDER BY last_seen_at DESC LIMIT 1`)
        .get(where.key) as { slug: string; prefix: string; repositoryId: string } | undefined;
      if (!registration) return { kind: "unknown" as const };
      const found = readRegistered(hub, "repository_id", registration.repositoryId, (db, row) => {
        const issue = db.prepare("SELECT id, identifier, kind, status FROM issues WHERE identifier = ?").get(ref) as { id: string; identifier: string; kind: string; status: string } | undefined;
        return { issue: issue ?? null, slug: row.slug, resolved: issue ? resolvedIn(db, issue.status) : false };
      });
      return found === null ? { kind: "not_here" as const, slug: registration.slug } : { kind: "found" as const, repositoryId: registration.repositoryId, ...found };
    });
    const named = slug !== null ? `${slug}:${ref}` : ref;
    if (answer === null || answer.kind === "unknown") {
      throw new StapleError("not_found", `${named} · no workspace ${slug ?? `with prefix ${prefix}`} is registered on this computer (staple hub ls).`, { ref: named });
    }
    if (answer.kind === "not_here") {
      throw new StapleError("not_found", `${named} is in ${answer.slug}, which is not on this computer; run its part of the milestone where ${answer.slug} is.`, { code: "not_here", workspace: answer.slug, ref: named });
    }
    if (answer.issue === null) throw new StapleError("not_found", `No milestone ${ref} in ${answer.slug}.`, { ref: named, workspace: answer.slug });
    if (answer.issue.kind !== MILESTONE_KIND) {
      throw new StapleError("validation", `${answer.issue.identifier} in ${answer.slug} is a ${answer.issue.kind}; a run here takes only this workspace's part of a milestone another workspace owns.`, { ref: named });
    }
    if (answer.resolved) {
      throw new StapleError("validation", `${answer.issue.identifier} in ${answer.slug} is ${answer.issue.status}; a run over it would have nothing to do.`, { ref: named, status: answer.issue.status });
    }
    return { kind: "milestone-ref", repositoryId: answer.repositoryId, issueId: answer.issue.id, identifier: answer.issue.identifier, ownerWorkspace: answer.slug };
  }

  private requireRow(ref: string): RunRow {
    const text = ref.trim();
    const exact = this.store.stmt("SELECT * FROM runs WHERE id = ?").get(text) as unknown as RunRow | undefined;
    if (exact) return exact;
    if (text.length < RUN_ID_PREFIX_MIN) {
      throw new StapleError("not_found", `No run has the id "${text}"; a run id prefix needs at least ${RUN_ID_PREFIX_MIN} characters.`, { runId: text });
    }
    const hits = this.store.stmt("SELECT * FROM runs WHERE substr(id, 1, ?) = ? LIMIT 2").all(text.length, text) as unknown as RunRow[];
    if (hits.length === 1) return hits[0]!;
    if (hits.length === 0) throw new StapleError("not_found", `No run matches "${text}".`, { runId: text });
    throw new StapleError("validation", `"${text}" names more than one run; type more of the id.`, { runId: text });
  }

  private scopeOf(row: RunRow): RunScope {
    if (row.scope_kind === "follow_ups") return { kind: "follow_ups" };
    if (row.scope_kind === "milestone-ref" && row.scope_milestone_ref !== null) {
      const ref = JSON.parse(row.scope_milestone_ref) as { repositoryId: string; issueId: string; identifier: string | null; ownerWorkspace: string | null };
      return { kind: "milestone-ref", repositoryId: ref.repositoryId, issueId: ref.issueId, identifier: ref.identifier ?? null, ownerWorkspace: ref.ownerWorkspace ?? null };
    }
    if (row.scope_kind === "queue" || row.scope_issue_id === null) return { kind: "queue" };
    const identifier =
      row.scope_identifier !== undefined
        ? row.scope_identifier
        : ((this.store.stmt("SELECT identifier FROM issues WHERE id = ?").get(row.scope_issue_id) as { identifier: string } | undefined)?.identifier ?? null);
    return { kind: row.scope_kind === "milestone" ? "milestone" : "issue", issueId: row.scope_issue_id, identifier };
  }

  private initialFollowUps(input: StartRunInput): FollowUpMeta {
    return { v: 1, policy: input.followUps ?? null, cap: input.followUpCap ?? null, drained: [] };
  }

  private writeFollowUps(id: string, meta: FollowUpMeta): void {
    this.store.stmt("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(`run_follow_ups:${id}`, JSON.stringify(meta));
  }

  private readFollowUpsSafe(id: string): { meta: FollowUpMeta; invalid: boolean } {
    const row = this.store.stmt("SELECT value FROM meta WHERE key = ?").get(`run_follow_ups:${id}`) as { value: string } | undefined;
    if (!row) return { meta: { v: 1, policy: null, cap: null, drained: [] }, invalid: false };
    let meta: FollowUpMeta | null = null;
    try { meta = JSON.parse(row.value); } catch { /* fail closed below */ }
    if (!meta || meta.v !== 1 || (meta.policy !== null && !FOLLOW_UP_RUN_POLICIES.includes(meta.policy)) ||
        (meta.cap !== null && !validCap(meta.cap)) || !Array.isArray(meta.drained) ||
        !meta.drained.every(item => typeof item === "string" && item.length > 0) || new Set(meta.drained).size !== meta.drained.length) {
      return { meta: { v: 1, policy: null, cap: null, drained: [] }, invalid: true };
    }
    return { meta, invalid: false };
  }

  private readFollowUps(id: string): FollowUpMeta {
    const { meta, invalid } = this.readFollowUpsSafe(id);
    if (invalid) throw new StapleError("validation", `Invalid follow-up metadata for run ${id}.`);
    return meta;
  }

  private effectiveFollowUps(meta: FollowUpMeta, invalid = false): RunFollowUps {
    return {
      policy: meta.policy ?? this.store.getSetting("queue.followUpRuns") as FollowUpRunPolicy,
      cap: meta.cap ?? this.store.getSetting("queue.followUpRunCap") as number,
      drained: meta.drained,
      ...(invalid ? { invalid: true as const } : {}),
    };
  }

  private toRun(row: RunRow, read?: { tickets: readonly TicketRow[]; children: RunGoal["children"] }): Run {
    const tickets = (read?.tickets ?? (this.store.stmt("SELECT * FROM run_tickets WHERE run_id = ? ORDER BY seq").all(row.id) as unknown as TicketRow[])).map(
      (ticket): RunTicket => ({
        seq: ticket.seq,
        issueId: ticket.issue_id,
        identifier: ticket.identifier,
        takenAt: ticket.taken_at,
        outcome: ticket.outcome as RunTicketOutcome | null,
        reason: ticket.reason,
        attemptId: ticket.attempt_id,
        recordedAt: ticket.recorded_at,
        workspace: ticket.workspace ?? null,
        speculative: ticket.speculative ? (JSON.parse(ticket.speculative) as SpeculativeContract[]) : null,
      }),
    );
    const followUpRead = row.scope_issue_id ? this.readFollowUpsSafe(row.id) : null;
    return {
      id: row.id,
      actor: row.actor,
      startedBy: row.started_by ?? null,
      scope: this.scopeOf(row),
      ...(followUpRead ? { followUps: this.effectiveFollowUps(followUpRead.meta, followUpRead.invalid) } : {}),
      state: row.state as RunState,
      budget: { maxTickets: row.max_tickets, until: row.until_at, ceilingPercent: row.ceiling_percent, ceilingAccount: row.ceiling_account },
      override: row.override_reason,
      instructions: parseRunInstructions(row.instructions),
      goal:
        row.goal_gate_owner === null || row.goal_child_cap === null
          ? null
          : { gateOwner: row.goal_gate_owner, childCap: row.goal_child_cap, children: read?.children ?? this.childrenOf(row.id), gatedAt: row.goal_gated_at },
      tickets,
      counts: {
        tickets: new Set(tickets.map((ticket) => ticket.issueId)).size,
        taken: tickets.length,
        done: tickets.filter((ticket) => ticket.outcome === "done").length,
        failed: tickets.filter((ticket) => ticket.outcome === "failed").length,
        open: tickets.filter((ticket) => ticket.outcome === null).length,
      },
      stop:
        row.stop_reason === null
          ? null
          : { reason: row.stop_reason as RunStopReason, detail: JSON.parse(row.stop_detail) as Record<string, unknown>, by: row.stopped_by, note: row.stop_note, at: row.ended_at ?? row.updated_at },
      startedAt: row.started_at,
      updatedAt: row.updated_at,
      endedAt: row.ended_at,
    };
  }
}

/** One goal child as a run reports it: a goal check or a follow-up, by its label. */
function validCap(cap: number): boolean {
  return Number.isInteger(cap) && cap >= 0 && cap <= FOLLOW_UP_RUN_CAP_MAX;
}

function goalChild(row: { identifier: string; title: string; status: string; labels: string }): RunGoal["children"][number] {
  return {
    identifier: row.identifier,
    title: row.title,
    status: row.status,
    purpose: (JSON.parse(row.labels) as string[]).includes(GOAL_CHILD_LABELS.goal_check) ? "goal_check" : "follow_up",
  };
}

/** Whether a status is resolved in another workspace's database: its category, else the built-in names. */
function resolvedIn(db: DatabaseSync, status: string): boolean {
  try {
    const row = db.prepare("SELECT category FROM workspace_statuses WHERE id = ?").get(status) as { category: string } | undefined;
    if (row) return (RESOLVED_CATEGORIES as readonly string[]).includes(row.category);
  } catch {
    // An older database without categories: the built-in names below.
  }
  return (RESOLVED_STATUSES as readonly string[]).includes(status);
}

/** The hub's name for a registered workspace, even when its database is gone. */
function registeredSlug(hub: DatabaseSync, repositoryId: string): string | null {
  try {
    const row = hub.prepare("SELECT slug FROM workspaces WHERE repository_id = ? ORDER BY last_seen_at DESC, slug LIMIT 1").get(repositoryId) as { slug: string } | undefined;
    return row?.slug ?? null;
  } catch {
    return null;
  }
}

function isLive(state: string): boolean {
  return (LIVE_RUN_STATES as readonly string[]).includes(state);
}

/** The scope as events carry it. */
function scopeJson(scope: RunScope): Record<string, unknown> {
  return { ...scope };
}

/** `runs.scope_key`: what one live run per actor and scope is unique on. */
export function runScopeKey(scope: RunScope): string {
  if (scope.kind === "queue") return "queue";
  if (scope.kind === "follow_ups") return FOLLOW_UPS_SCOPE;
  if (scope.kind === "milestone-ref") return `milestone-ref:${scope.repositoryId}:${scope.issueId}`;
  return scope.issueId;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** `the queue`, `issue ABC-12`, `milestone ABC-40`, `milestone EXE-512 in exercises-api`: the scope in a sentence. */
export function scopeLabel(scope: RunScope): string {
  if (scope.kind === "queue") return "the queue";
  if (scope.kind === "follow_ups") return "follow-ups";
  if (scope.kind === "milestone-ref") return `milestone ${scope.identifier ?? scope.issueId}${scope.ownerWorkspace ? ` in ${scope.ownerWorkspace}` : ""}`;
  return `${scope.kind === "milestone" ? "milestone" : "issue"} ${scope.identifier ?? scope.issueId}`;
}
