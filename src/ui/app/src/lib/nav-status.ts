/**
 * WHAT THE NAVIGATION SAYS about the runs and the queue, written once: the rail, the phone's More,
 * its run chip and the sheet behind it all read these answers, so one thing is never counted or
 * worded two ways. Pure functions of the page's reads (`lib/runs.ts`, `GET /api/queues?summary=1`),
 * tested without a DOM (nav-status.test.ts). A run's own words stay in `lib/run-text.ts`.
 *
 *   liveScopes(live, groups, scope)  one entry per scope agents work, in the order a person needs them
 *   autopilotStatus(scopes)          "4 live", its dot's tone, and the one line under it
 *   queueStatus(answer, workspace)   "8 ready", and the next pick
 *   autopilotHint, queueHint         the same in one string, for a tooltip and a spoken name
 */
import { groupRunTarget } from "./run-link";
import { liveRunItems } from "./runs";
import { liveStateText, refsText, scopeText, type LiveState } from "./run-text";
import type { MilestoneRunGroup, QueueSummaries, RunEntry, WorkspaceQueueSummary } from "./types";

// ---------------------------------------------------------------- the scopes agents work

/**
 * A SCOPE is what agents work: an epic, a milestone or the queue, however many agents are on it.
 * It works while any of them does.
 */
export interface LiveScope {
  /** The same scope from one read to the next: a list keyed by it keeps its focus. */
  key: string;
  title: string;
  /** The workspaces it is worked in: one, or each of a shared milestone's. */
  workspaces: readonly string[];
  /** How many agents are on it, working or not. */
  agents: number;
  state: LiveState;
  /** What it is doing, as a line of its own: "Working on APP-12 · Draw the form". */
  sentence: string;
  /** The same in a word or a ticket, for a narrow line: "APP-12", "3 at work", "Waiting". */
  aside: string;
  /** What `session.openRun` and `runHref` take: the one agent's run, a shared milestone's group, or null for the Autopilot page, which lists several agents. */
  target: string | null;
  /** When its first agent started. */
  startedAt: string;
}

/** What needs a person first, then the rest. */
const STATE_ORDER: readonly LiveState[] = ["waiting", "paused", "working", "stopping"];

/**
 * The live scopes: waiting, paused, working, then stopping, newest first inside each. Built on the
 * items the Autopilot page lists (`liveRunItems`), with every agent on a workspace's queue in one,
 * which on All workspaces is named with its workspace.
 */
export function liveScopes(live: readonly RunEntry[], groups: readonly MilestoneRunGroup[], { allWorkspaces = false }: { allWorkspaces?: boolean } = {}): LiveScope[] {
  const shared: LiveScope[] = [];
  const worked = new Map<string, [RunEntry, ...RunEntry[]]>();
  for (const item of liveRunItems(live, groups)) {
    if (item.kind === "group") {
      shared.push(sharedMilestone(item.key, item.group, live));
      continue;
    }
    // The page lists each run over a queue by its own work: here they are agents on one queue.
    const { workspace, run } = item.workers[0];
    const key = "issueId" in run.scope ? item.key : `${run.scope.kind}/${workspace}`;
    const workers = worked.get(key);
    if (workers) workers.push(...item.workers);
    else worked.set(key, [...item.workers]);
  }
  return [...shared, ...[...worked].map(([key, workers]) => workedScope(key, workers, allWorkspaces))].sort(
    (a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || b.startedAt.localeCompare(a.startedAt) || a.key.localeCompare(b.key),
  );
}

interface Ticket {
  ref: string;
  /** Null when the page does not hold it. */
  title: string | null;
}

/** The ticket a live run has open, by its identifier now (a renumber moves it), else the one it was taken as. */
export function openTicket(entry: Pick<RunEntry, "run" | "issues">): Ticket | null {
  const open = [...entry.run.tickets].reverse().find((ticket) => ticket.outcome === null);
  if (!open) return null;
  const now = entry.issues.find((issue) => issue.issueId === open.issueId);
  return { ref: now?.identifier ?? open.identifier, title: now?.title ?? null };
}

function workedScope(key: string, workers: readonly [RunEntry, ...RunEntry[]], allWorkspaces: boolean): LiveScope {
  const [first] = workers;
  return {
    key,
    title: "issueId" in first.run.scope ? first.title : queueName(first, allWorkspaces),
    workspaces: [first.workspace],
    agents: workers.length,
    ...whatTheyDo(workers),
    target: workers.length === 1 ? first.run.id : null,
    startedAt: workers.map((entry) => entry.run.startedAt).sort()[0]!,
  };
}

/** "Queue" and "Follow-ups"; on All workspaces "acme queue" and "acme follow-ups". */
function queueName({ workspace, run }: RunEntry, allWorkspaces: boolean): string {
  const name = scopeText(run);
  return allWorkspaces ? `${workspace} ${name.toLowerCase()}` : name;
}

/** A scope's state and words, from the agents on it. */
function whatTheyDo(workers: readonly RunEntry[]): Pick<LiveScope, "state" | "sentence" | "aside"> {
  const doing = workers.map((entry) => ({ ...liveStateText(entry), ticket: openTicket(entry) }));
  const state = (["working", "waiting", "paused", "stopping"] as const).find((each) => doing.some((agent) => agent.state === each))!;
  // The agents that make it so: the ones at work, or the first that waits.
  const acting = doing.filter((agent) => agent.state === state);
  const tickets = acting.map((agent) => agent.ticket).filter((ticket) => ticket !== null);
  return { state, ...stateWords(state, tickets, workers.length === 1 ? null : acting.length, acting[0]!.text) };
}

/**
 * A milestone shared across workspaces. While the page holds every run on it, it is what those runs
 * do, as any scope is, so it never says otherwise than a run's own page. With some of them in a
 * workspace the page does not read, only what the milestone itself reports is known: worked, or paused.
 */
function sharedMilestone(key: string, group: MilestoneRunGroup, live: readonly RunEntry[]): LiveScope {
  const held = live.filter((entry) => group.runs.some((run) => run.runId === entry.run.id));
  return {
    key,
    title: group.milestone.title ?? group.milestone.identifier ?? "Milestone",
    workspaces: group.workspaces.map((workspace) => workspace.slug),
    agents: group.runs.length,
    ...(held.length === group.runs.length ? whatTheyDo(held) : whatItReports(group)),
    target: groupRunTarget(group.groupKey),
    startedAt: group.startedAt,
  };
}

function whatItReports(group: MilestoneRunGroup): Pick<LiveScope, "state" | "sentence" | "aside"> {
  const paused = group.state === "paused";
  const tickets = group.runs.map((run) => run.currentTicket).filter((ticket) => ticket !== null).map(({ identifier, title }) => ({ ref: identifier, title }));
  const state = paused ? "paused" : "working";
  return { state, ...stateWords(state, tickets, group.runs.length === 1 ? null : agentsAtWork(group), paused ? "Paused" : "Working") };
}

/** A shared milestone's agents at work; the runs holding a ticket when none is counted at work. */
export function agentsAtWork(group: Pick<MilestoneRunGroup, "tiles" | "runs">): number {
  return group.tiles.atWork || group.runs.filter((run) => run.currentTicket !== null).length;
}

/**
 * A scope's two wordings. `atWork` is null for one agent, which is named by its ticket; several are
 * counted. `words` is the state as the run's own page says it (`liveStateText`).
 */
function stateWords(state: LiveState, tickets: readonly Ticket[], atWork: number | null, words: string): Pick<LiveScope, "sentence" | "aside"> {
  const [ticket] = tickets;
  const refs = refsText(tickets.map(({ ref }) => ref));
  if (state === "waiting") return { sentence: words, aside: "Waiting" };
  if (state === "paused") return { sentence: words, aside: "Paused" };
  if (state === "stopping") return { sentence: ticket ? `Stopping after ${refs}` : "Stopping", aside: "Stopping" };
  // Several, and none of them has a ticket yet: there is no number to say.
  if (atWork) return { sentence: [`${atWork} at work`, refs].filter(Boolean).join(" · "), aside: `${atWork} at work` };
  if (atWork === null && ticket) return { sentence: [`Working on ${ticket.ref}`, ticket.title].filter(Boolean).join(" · "), aside: ticket.ref };
  return { sentence: words, aside: "Working" };
}

// ---------------------------------------------------------------- Autopilot's row

/** The dot: green while something is getting done, amber while everything is held. */
export type StatusTone = "ok" | "tight";

/** A scope's own dot, by the rule `AutopilotStatus.tone` follows. */
export function scopeTone(state: LiveState): StatusTone {
  return state === "working" || state === "stopping" ? "ok" : "tight";
}

export interface AutopilotStatus {
  /** Live scopes, not agents. */
  count: number;
  /** "4 live"; null while nothing is. */
  countText: string | null;
  tone: StatusTone | null;
  /** One line of what is going on; null while nothing is. */
  line: string | null;
  /** The target of the only scope, when one agent works it: the row opens that instead of the page. */
  soleRun: string | null;
}

/** "2 live"; null while nothing is. */
export function liveText(count: number): string | null {
  return count > 0 ? `${count} live` : null;
}

export function autopilotStatus(scopes: readonly LiveScope[]): AutopilotStatus {
  const [first] = scopes;
  if (!first) return { count: 0, countText: null, tone: null, line: null, soleRun: null };
  const alone = scopes.length === 1;
  const counted = STATE_ORDER.map((state) => ({ state, n: scopes.filter((scope) => scope.state === state).length })).filter(({ n }) => n > 0);
  // What needs a look: the first that waits, by what it waits on, else the first that is paused, by name.
  const waiting = scopes.find((scope) => scope.state === "waiting");
  const paused = scopes.find((scope) => scope.state === "paused");
  return {
    count: scopes.length,
    countText: liveText(scopes.length),
    tone: scopes.some((scope) => scopeTone(scope.state) === "ok") ? "ok" : "tight",
    line: alone ? `${first.sentence} · ${first.title}` : [counted.map(({ state, n }) => `${n} ${state}`).join(", "), waiting?.sentence ?? paused?.title].filter(Boolean).join(" · "),
    soleRun: alone && first.agents === 1 ? first.target : null,
  };
}

/** "4 live · 1 waiting, 3 working · Waiting on APP-3": what a tooltip says after the row's name; null while nothing is live. */
export function autopilotHint({ countText, line }: Pick<AutopilotStatus, "countText" | "line">): string | null {
  return [countText, line].filter(Boolean).join(" · ") || null;
}

// ---------------------------------------------------------------- Queue's row

export interface QueueNextPick {
  ref: string;
  title: string;
  /** "Next", or "Next, not in the plan". */
  lead: string;
  /** Why it is the one: "First in the order". */
  why: string;
}

export interface QueueStatus {
  /** "8 ready", or "none ready" while the plan holds work and none of it can be taken; null without open work in a plan. */
  mark: string | null;
  /** `mark` is "none ready": it wears the amber dot. */
  warn: boolean;
  /** What an agent asking now is handed. Null on All workspaces: each has its own. */
  next: QueueNextPick | null;
}

export const NO_QUEUE_STATUS: QueueStatus = { mark: null, warn: false, next: null };

/**
 * Queue's row for the workspace on screen (its slug), or for all of them (null). A workspace whose
 * read failed has no numbers, so on All workspaces there is no total either: a sum without it would
 * be wrong, and "none ready" untrue. One this computer cannot open at all is not part of the page's
 * All workspaces, so it is in neither list and takes nothing away.
 */
export function queueStatus({ workspaces, failed }: Pick<QueueSummaries, "workspaces" | "failed">, workspace: string | null): QueueStatus {
  if (workspace === null && failed.length > 0) return NO_QUEUE_STATUS;
  const plans = workspace === null ? workspaces : workspaces.filter(({ slug }) => slug === workspace);
  const open = plans.filter(({ ready, active, waiting }) => ready + active + waiting > 0);
  const ready = open.reduce((sum, plan) => sum + plan.ready, 0);
  return {
    mark: open.length === 0 ? null : ready > 0 ? `${ready} ready` : "none ready",
    warn: open.length > 0 && ready === 0,
    next: workspace === null ? null : nextPick(plans[0]?.next ?? null),
  };
}

function nextPick(next: WorkspaceQueueSummary["next"]): QueueNextPick | null {
  if (next === null) return null;
  const { ref, title, fromPlan, position, ahead } = next;
  if (!fromPlan) return { ref, title, lead: "Next, not in the plan", why: "Agents take open work when the plan has nothing ready" };
  return { ref, title, lead: "Next", why: ahead === 0 ? "First in the order" : `#${position} in the order` };
}

/** "8 ready · next: APP-12 Draw the form": what a tooltip says after the row's name, the parts there are; null without any. */
export function queueHint({ mark, next }: Pick<QueueStatus, "mark" | "next">): string | null {
  return [mark, next && `${next.lead.toLowerCase()}: ${next.ref} ${next.title}`].filter(Boolean).join(" · ") || null;
}
