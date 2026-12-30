/**
 * Attention events shared by `staple attention`, MCP and the web Inbox.
 * Each registry entry defines a collector, label and dismissal policy. The
 * registry orders the raw feed. The browser classifies it for the current
 * viewer, grouping repeated evidence and applying personal reminders.
 *
 * The pickup queue is separate. A ready ticket enters this feed only when
 * something specific warrants attention, such as a dependency clearing.
 *
 * A ticket on a flow that waits on a person is one row, At your stage, whatever its status, its
 * blocker or its pull request would list it as besides (`flow-attention.ts`).
 *
 * ## Who is a person
 *
 * A gate owner is a person by definition (`staple gate --owner` names who must act). For an
 * unblock owner the codebase has no stored flag, so the rule is the evidence the workspace
 * already holds, in this order:
 *
 *  1. A name the workspace already treats as a person is one: this machine's `humanName`, a
 *     member of the shared workspace, or the owner of any gate.
 *  2. Otherwise a name the workspace has seen ACTING as an agent is not one: a claim holder,
 *     an attempt's agent, a run's actor, or the author of an agent comment.
 *  3. Anything else is a person: `staple block --owner` names who must act, and the run
 *     rules already read a named owner as a person (`vp_blocked`).
 *
 * Names are compared trimmed and case-insensitively, the way member names are.
 *
 * ## Dismissal
 *
 * People can dismiss cross-workspace unblocks, run notices and urgent or stale
 * findings. Urgent keys include priority so an escalation is a new notice.
 * A dismissal is an `attention_dismissed` event naming the row's key, a
 * local fact like the `cross_blockers_resolved` event it answers.
 */
import { matchSummary } from "./coordination/brief-lines.js";
import { inboxOverlaps, type InboxOverlap, type OverlapTicket } from "./coordination/overlap.js";
import { holdingCrossBlockers, resolveGates } from "./coordination/resolver.js";
import { listWords, revisionKey, sourceName, standingFromMemory, type EdgeStanding, type PillState, type Standing } from "./coordination/standing.js";
import { FOLLOW_UPS_SCOPE, DRAIN_HIGH_PRIORITIES } from "./follow-ups.js";
import { pendingReports, type IncomingReport } from "./integrations/issue-inbox.js";
import { InboxRecords } from "./integrations/issue-inbox-store.js";
import { storedMapping } from "./integrations/mapping.js";
import { targetKey } from "./integrations/mapping-format.js";
import type { WorkspaceHandle } from "./integrations/mapping.js";
import { userInfo } from "node:os";
import { readConfig } from "../config/file.js";
import { stapleHome } from "../config/home.js";
import { listConflicts } from "./cloud/conflicts.js";
import { currentMembers } from "./cloud/members-cache.js";
import { insertEvent } from "./event-log.js";
import { proposalsWaiting, SOMEBODY, stagesReached, type AttentionProposal, type AttentionStage } from "./flow-attention.js";
import { taskSession } from "./hook-pairing.js";
import { Hub } from "./hub.js";
import { criterionMarkPosition } from "./milestone-goal.js";
import { isGoalRunGate } from "./milestones.js";
import { databaseFile, readDriver } from "./run-attachment.js";
import { runSubject } from "./run-references.js";
import { LIVE_RUN_STATES } from "./run-store.js";
import type { Run, RunStopReason } from "./run-store.js";
import type { WorkspaceStore } from "./store.js";
import { type ClaimActivity, type Issue, StapleError, formatAgo, nowIso } from "./types.js";

/** The setting that says how long a claim's holder may stay silent before the list shows it. */
export const SILENT_CLAIM_SETTING = "queue.silentClaimMinutes";

/** The event a dismissal writes. */
export const ATTENTION_DISMISSED_EVENT = "attention_dismissed";

/** Who a stop was recorded by when `staple run drive` itself stopped the run (not a person). */
const DRIVER_ACTOR = "staple run drive";

export type AttentionVerb = "decide" | "review" | "open" | "unblock" | "inspect" | "resolve" | "assess" | "view_run";

/** The one thing a person does with a row: what it is called, and the command that does it. */
export interface AttentionAction {
  verb: AttentionVerb;
  label: string;
  command: string;
}

/** Evidence for personal Inbox routing. A workflow decision always uses the original record. */
export interface AttentionTriage {
  owner?: string;
  mine?: boolean;
  revision?: string;
  priority?: Issue["priority"];
  issueId?: string;
  statusVersion?: number;
  hold?: boolean;
  draft?: boolean;
  pending?: boolean;
  reviewReady?: boolean;
  headSha?: string;
  fetchedAt?: string;
  stopReason?: RunStopReason;
  stopRefs?: string[];
  position?: "first" | "checks" | "last";
}

export interface AttentionRow {
  triage?: AttentionTriage;
  incoming?: IncomingReport;
  meta?: Partial<InboxOverlap> & {
    issueWorkspace?: string; otherWorkspace?: string; filesKey?: string;
    pairKey: string; issueId: string; otherRepositoryId: string; otherIssueId: string;
    otherIdentifier: string; files: string[]; runId?: string;
  };
  /** Stable across reads: `<workspace>/<kind>/<id>`. The browser keeps this key for server writes. */
  key: string;
  workspace: string;
  kind: AttentionKind;
  /** The kind's heading, so a surface never keeps its own copy of the words. */
  label: string;
  /** The ticket the row is about; null for a run over the whole queue. */
  ref: string | null;
  /** Set on a stopped-run row. */
  runId: string | null;
  /** Set on a cloud-conflict row. */
  conflictId: string | null;
  /** A cloud-conflict row's two values, as values (the detail line truncates them); null on every other row. */
  conflict: AttentionConflict | null;
  title: string;
  /** One line saying why it waits: "awaiting VP", "held by eng-1 · silent 2h". */
  detail: string;
  /** When it started waiting. */
  since: string;
  ageSeconds: number;
  action: AttentionAction;
  /** A person may take it off the list without acting on it. */
  dismissible: boolean;
  /**
   * Rows that share a group are one fact seen from several workspaces: All workspaces merges
   * them into one row whose `children` are the union (`behind:<source>@<revision>`).
   */
  group?: string;
  /** The tickets a grouped row is about, each with its own revision pill. */
  children?: AttentionChild[];
  /** On a ticket that waits on a person at its stage: what they decide by, and what they can record. */
  stage?: AttentionStage;
  /** On a proposed version of a flow: what it would change. */
  proposal?: AttentionProposal;
}

/** One ticket under a grouped row: a ticket behind its source, or one whose contract was revoked. */
export interface AttentionChild {
  workspace: string | null;
  issueId: string;
  identifier: string;
  title: string | null;
  status: string | null;
  category: string | null;
  matchSummary?: string;
  narrowed?: EdgeStanding["narrowed"];
  fromRevision: string | null;
  toRevision: string | null;
  pillState: PillState;
  verifiedAt: string | null;
  isDone: boolean;
  /** The agent holding it, on an agreement-revoked row. */
  claimedBy?: string | null;
}

/** What two devices disagree about: one field of one record, and each side's value. */
export interface AttentionConflict {
  entity: string;
  field: string;
  localValue: unknown;
  remoteValue: unknown;
}

/** What a kind's collector gets: one workspace, read at one instant. */
interface AttentionOptions {
  home?: string;
  now?: string;
  position?: "first" | "checks" | "last";
  minutes?: number;
  peers?: WorkspaceHandle[];
}

export interface AttentionContext {
  options: AttentionOptions;
  store: WorkspaceStore;
  workspace: string;
  now: string;
  home: string;
  /** The open issues, read once and shared by every collector. */
  issues: Issue[];
  /** `<kind>/<id>` of every row a person dismissed. */
  dismissed: ReadonlySet<string>;
  isPerson(name: string): boolean;
}

type RowDraft = Omit<AttentionRow, "key" | "workspace" | "kind" | "label" | "ageSeconds" | "dismissible" | "runId" | "conflictId" | "conflict" | "group" | "children"> & {
  group?: string;
  children?: AttentionChild[];
  id: string;
  runId?: string;
  conflictId?: string;
  conflict?: AttentionConflict;
};

export interface AttentionKindSpec {
  kind: string;
  /** The section heading every surface prints. */
  label: string;
  dismissible: boolean;
  collect(context: AttentionContext): RowDraft[];
}

const ws = (context: AttentionContext): string => `--ws ${context.workspace}`;

/** Reads two collectors share, made once per context: the pending gates, the runs. */
const sharedReads = new WeakMap<AttentionContext, Map<string, unknown>>();

function once<T>(context: AttentionContext, key: string, read: () => T): T {
  let reads = sharedReads.get(context);
  if (reads === undefined) {
    reads = new Map();
    sharedReads.set(context, reads);
  }
  if (!reads.has(key)) reads.set(key, read());
  return reads.get(key) as T;
}

/**
 * When each issue last moved into the status it has now, from the event log; else its last
 * update. One read per 500 issues, not one per issue.
 */
function enteredStatusAt(context: AttentionContext, issues: readonly Issue[]): Map<string, string> {
  if (issues.length === 0) return new Map();
  const latest = new Map<string, string>();
  const rows = context.store.stmt(
    `SELECT issue_id, json_extract(payload, '$.to') AS status, MAX(created_at) AS at FROM events
      WHERE kind = 'status_changed' AND issue_id IN (SELECT value FROM json_each(?))
      GROUP BY issue_id, json_extract(payload, '$.to')`,
  ).all(JSON.stringify(issues.map((issue) => issue.id))) as Array<{ issue_id: string; status: unknown; at: string | null }>;
  for (const row of rows) {
    if (row.at !== null && typeof row.status === "string") latest.set(`${row.issue_id}\u0000${row.status}`, row.at);
  }
  return new Map(issues.map((issue) => [issue.id, latest.get(`${issue.id}\u0000${issue.status}`) ?? issue.updatedAt]));
}

/** Which pending gate issues are resubmissions: the gate request before the latest one was answered with changes requested. */
function resubmittedIssues(context: AttentionContext, issueIds: readonly string[]): Set<string> {
  const result = new Set<string>();
  if (issueIds.length === 0) return result;
  const rows = context.store.stmt(
    `SELECT issue_id, kind FROM events
      WHERE kind IN ('gate_requested', 'gate_changes_requested', 'gate_approved')
        AND issue_id IN (SELECT value FROM json_each(?))
      ORDER BY issue_id, seq DESC`,
  ).all(JSON.stringify(issueIds)) as Array<{ issue_id: string; kind: string }>;
  let currentId: string | null = null;
  let first: string | null = null;
  let count = 0;
  for (const row of rows) {
    if (row.issue_id !== currentId) {
      currentId = row.issue_id;
      first = row.kind;
      count = 1;
    } else {
      count += 1;
      if (count === 2 && first === "gate_requested" && row.kind === "gate_changes_requested") {
        result.add(currentId);
      }
    }
  }
  return result;
}

interface PendingGate {
  resubmitted: boolean;
  row: RowDraft;
}

function gateRows(context: AttentionContext, wantResubmitted: boolean): RowDraft[] {
  return pendingGates(context).filter((gate) => gate.resubmitted === wantResubmitted).map((gate) => gate.row);
}

/** Every pending gate a person answers now, read once for both gate kinds. */
function pendingGates(context: AttentionContext): PendingGate[] {
  return once(context, "pendingGates", () => readPendingGates(context));
}

function readPendingGates(context: AttentionContext): PendingGate[] {
  // One left over on a ticket that waits at a person's stage is not what they answer there.
  const issues = elsewhere(context);
  const gates = context.store.gateFor(issues.map((issue) => issue.id));
  // A goal run's gate holds its milestone while the run works; it is the person's once the run ends.
  const liveRunScopes = new Set(
    (
      context.store.stmt(`SELECT scope_issue_id FROM runs WHERE scope_issue_id IS NOT NULL AND state IN (${LIVE_RUN_STATES.map(() => "?").join(", ")})`)
        .all(...LIVE_RUN_STATES) as Array<{ scope_issue_id: string }>
    ).map((row) => row.scope_issue_id),
  );
  const candidates: Array<{ issue: Issue; gate: NonNullable<ReturnType<typeof gates.get>> }> = [];
  for (const issue of issues) {
    const gate = gates.get(issue.id);
    if (gate?.state !== "pending") continue;
    if (isGoalRunGate(gate.requestedBy) && liveRunScopes.has(issue.id)) continue;
    candidates.push({ issue, gate });
  }
  const resubmitted = resubmittedIssues(context, candidates.map(({ issue }) => issue.id));
  return candidates.map(({ issue, gate }) => {
    const again = resubmitted.has(issue.id);
    return {
      resubmitted: again,
      row: {
        id: issue.identifier,
        ref: issue.identifier,
        title: issue.title,
        detail: again ? `resubmitted for ${gate.owner} after changes were requested` : `awaiting ${gate.owner}`,
        since: gate.requestedAt || issue.updatedAt,
        triage: { owner: gate.owner, revision: gate.requestedAt, priority: issue.priority },
        action: { verb: "review", label: "Approve or request changes", command: `staple approve ${issue.identifier} ${ws(context)}` },
      },
    };
  });
}

/** Every run of the workspace, read once for both run kinds. */
const allRuns = (context: AttentionContext): Run[] => once(context, "runs", () => context.store.runs().list({ all: true }));

/** Each ticket a live run holds or works now, and that run's id. */
const liveRunTickets = (context: AttentionContext): Map<string, string> => once(context, "liveRunTickets", () => {
  const live = new Map<string, string>();
  for (const run of allRuns(context)) if (LIVE_RUN_STATES.includes(run.state)) {
    for (const ticket of run.tickets) if (!ticket.outcome) live.set(ticket.issueId, run.id);
  }
  return live;
});

/** The claim on every active ticket an agent holds, by issue id, read once for both kinds that judge its silence. */
const activeClaims = (context: AttentionContext): Map<string, ClaimActivity> => once(context, "activeClaims", () =>
  context.store.claimActivityFor(
    context.issues.filter((issue) => issue.checkoutAgent && context.store.categoryOf(issue.status) === "active").map((issue) => issue.id),
  ));

const silentThresholdSeconds = (context: AttentionContext): number => Number(context.store.getSetting(SILENT_CLAIM_SETTING)) * 60;

/**
 * What the `pr_merged` row of an open ticket says, or null while work on it is still live: a
 * live run works it, or its claim or connected session was active within the silent-claim
 * threshold. A pull request merged along the way is progress then, not finished work nobody closed.
 */
function mergedDetail(context: AttentionContext, issue: Issue, keys: string): string | null {
  const claim = activeClaims(context).get(issue.id);
  if (!claim) return `${keys} merged — verify and mark done`;
  const threshold = silentThresholdSeconds(context);
  if (claim.idleSeconds < threshold || liveRunTickets(context).has(issue.id)) return null;
  // Read last, and only for a silent claim: it opens the session files. A session stays
  // `connected` for weeks after its last turn, so the state alone is not evidence of work.
  const session = taskSession(context.store, issue.id);
  const connected = session?.state === "connected";
  const recent = [session?.seen, session?.usage?.observedAt].some((at) => at && secondsBetween(at, context.now) < threshold);
  if (connected && recent) return null;
  return `${keys} merged · still in progress, held by ${claim.heldBy} (silent ${formatAgo(claim.idleSeconds)})${connected ? " · connected session" : ""}`;
}

/** Every linked pull request in the workspace, read once for both pull-request kinds. */
const allPullRequests = (context: AttentionContext) => once(context, "pullRequests", () => context.store.externalLinks().pullRequests());

const REASON_WORDS: Readonly<Record<RunStopReason, string>> = {
  stopped_by_human: "driver requested a stop",
  touched_main_line: "a session changed master or main",
  budget: "reached its limit",
  failure_streak: "two tickets in a row failed",
  scope_gone: "its work no longer exists",
  vp_blocked: "waiting on a person",
  gate_pending: "waiting for approval",
  planning_needed: "the plan needs work",
  goal_met: "goal met",
  scope_empty: "nothing left to do",
};

/** A conflicting value, short enough for one line. */
function shortValue(value: unknown): string {
  const text = value === undefined ? "nothing" : JSON.stringify(value);
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

/** `gh pr checks 12 --repo owner/repo`, from the pull request's key; its URL on another host or when the key is not that shape. */
function ghChecksCommand(pr: { key: string; url: string }): string {
  const match = /^([A-Za-z0-9-]+\/[A-Za-z0-9_.-]+)#([1-9][0-9]*)$/.exec(pr.key);
  return match && pr.url.startsWith("https://github.com/") ? `gh pr checks ${match[2]} --repo ${match[1]}` : `gh pr checks ${pr.url}`;
}

const openFollowUps = (context: AttentionContext) => once(context, "follow-ups", () =>
  context.issues.some((issue) => issue.originKind === "finding")
    ? context.store.queue().effectiveQueue({ scope: FOLLOW_UPS_SCOPE }).rows
    : []);

function findingNotices(context: AttentionContext, urgent: boolean): RowDraft[] {
  const alert = context.store.getSetting("queue.followUpUrgentAttention") === true;
  const days = Number(context.store.getSetting("queue.followUpStaleDays"));
  if (urgent ? !alert : !days) return [];
  const rows: RowDraft[] = [];
  for (const row of openFollowUps(context)) {
    if (row.eligibility !== "eligible" || !row.followUp) continue;
    const { priority, createdAt, foundIn } = row.followUp;
    // Classify before dismissal so an old urgent row cannot reappear as stale.
    if ((alert && DRAIN_HIGH_PRIORITIES.includes(priority)) !== urgent) continue;
    if (!urgent && secondsBetween(createdAt, context.now) < days * 86400) continue;
    const id = urgent ? `${row.issueId}@${priority}` : row.issueId;
    if (context.dismissed.has(`${urgent ? "follow_up_urgent" : "follow_up_stale"}/${id}`)) continue;
    rows.push({
      id, ref: row.identifier, title: row.title, since: createdAt,
      detail: `${priority} priority · found in ${foundIn}`,
      triage: { priority },
      action: { verb: "open", label: "Open", command: `staple show ${row.identifier} ${ws(context)}` },
    });
  }
  return rows;
}

/** The tickets that wait on a person at their stage. Every other kind leaves them to that one row. */
const atStage = (context: AttentionContext) => once(context, "stages", () => stagesReached(context.store));
const elsewhere = (context: AttentionContext): Issue[] => context.issues.filter((issue) => !atStage(context).has(issue.id));

const scopeKey = (run: Run): string => ("issueId" in run.scope ? run.scope.issueId : run.scope.kind);

/**
 * THE KINDS, in presentation order. A person's stage, gates and blockers owned by a person come first.
 */
export const ATTENTION_KINDS = [
  {
    // The key names the entry into the stage: a ticket sent back and returned is a new row.
    kind: "stage_reached",
    label: "At your stage",
    dismissible: false,
    collect: (context) => context.issues.flatMap(({ id, priority }) => {
      const row = atStage(context).get(id);
      if (!row) return [];
      const { decisions, owner } = row.stage;
      const approve = decisions.find(({ approves }) => approves);
      const command = approve ? `staple flow record ${row.ref} ${approve.outcome} --person` : decisions.length ? `staple flow show ${row.ref}` : `staple flow allow-round ${row.ref} --person`;
      return [{
        ...row, action: { verb: "decide" as const, label: "Decide", command: `${command} ${ws(context)}` },
        // No revision: the key names the entry into the stage, and a round allowed there asks nothing new.
        triage: { priority, ...(owner === SOMEBODY ? {} : { owner }) },
      }];
    }),
  },
  {
    kind: "external_issue",
    label: "New external issues",
    dismissible: false,
    collect: ({ store, options }) => pendingReports(store, options.peers, options.minutes).map(incoming => ({
      id: incoming.id, incoming, ref: null, title: incoming.title, since: incoming.openedAt,
      triage: { position: options.position },
      detail: [incoming.key, incoming.state, incoming.stale && "Check overdue"].filter(Boolean).join(" · "),
      action: { verb: "open" as const, label: "Preview", command: incoming.url },
    })),
  },
  {
    kind: "gate_pending",
    label: "Gates waiting on approval",
    dismissible: false,
    collect: (context) => gateRows(context, false),
  },
  {
    kind: "gate_resubmitted",
    label: "Gates resubmitted",
    dismissible: false,
    collect: (context) => gateRows(context, true),
  },
  {
    kind: "flow_proposal",
    label: "Flow versions proposed",
    // Its own Dismiss answers the agent and says who and why, which taking the row off would not.
    dismissible: false,
    collect: (context) => proposalsWaiting(context.store).map((row) => ({
      ...row, ref: null,
      action: { verb: "review" as const, label: "Review", command: `staple flow diff ${row.proposal.flowId} current ${row.proposal.proposalId} ${ws(context)}` },
    })),
  },
  {
    kind: "behind_source",
    label: "Behind its source",
    dismissible: false,
    collect: (context) => behindRows(context),
  },
  {
    kind: "agreement_revoked",
    label: "Agreement revoked",
    dismissible: false,
    collect: (context) => revokedRows(context),
  },
  {
    kind: "overlap",
    label: "Overlap",
    dismissible: true,
    collect: overlapRows,
  },
  {
    kind: "person_blocked",
    label: "Blocked on a person",
    dismissible: false,
    collect: context => context.issues.flatMap(issue => {
      const rows: RowDraft[] = [];
      const owner = issue.unblockOwner?.trim();
      if (context.store.categoryOf(issue.status) === "blocked" && owner && !atStage(context).has(issue.id) && context.isPerson(owner)) {
        rows.push({
          id: issue.identifier, ref: issue.identifier, title: issue.title,
          detail: `waiting on ${owner}`, since: issue.blockedTransitionAt ?? issue.updatedAt,
          triage: { owner, priority: issue.priority, revision: String(issue.statusVersion) },
          action: { verb: "unblock", label: issue.unblockAction?.trim() || "Unblock", command: `staple show ${issue.identifier} ${ws(context)}` },
        });
      }
      // A pickup hold is independent of an ordinary block, even for the same owner.
      if (issue.pickupHold) {
        rows.push({
          id: issue.identifier + ":hold",
          ref: issue.identifier,
          title: issue.title,
          detail: `waiting on ${issue.pickupHold.owner}`,
          since: issue.updatedAt,
          triage: {
            owner: issue.pickupHold.owner, priority: issue.priority,
            revision: String(issue.statusVersion),
            hold: true, issueId: issue.id, statusVersion: issue.statusVersion,
          },
          action: { verb: "unblock", label: issue.pickupHold.action, command: `staple show ${issue.identifier} ${ws(context)}` },
        });
      }
      return rows;
    }),
  },
  {
    kind: "follow_up_urgent",
    label: "Urgent follow-ups",
    dismissible: true,
    collect: (context) => findingNotices(context, true),
  },
  {
    kind: "in_review",
    label: "In review",
    dismissible: false,
    collect: (context) => {
      const inReview = elsewhere(context).filter((issue) => context.store.categoryOf(issue.status) === "review");
      const since = enteredStatusAt(context, inReview);
      const links = allPullRequests(context);
      return inReview.map((issue) => {
        const active = (links.get(issue.id) ?? []).filter(pr => pr.state === "open" || pr.state === "draft");
        const ready = active.filter(pr => pr.state === "open" && pr.checks?.state !== "pending" && pr.checks?.state !== "failing");
        return {
          id: issue.identifier,
          ref: issue.identifier,
          title: issue.title,
          detail: ready.length && active.length > 1 ? "Ready for review · " + ready.map(pr => pr.key).join(", ")
            : issue.assignee ? `finished by ${issue.assignee}` : "finished, waiting for a review",
          since: since.get(issue.id)!,
          triage: {
            priority: issue.priority,
            revision: JSON.stringify([issue.statusVersion, ...active.map(pr => [pr.key, pr.headSha])]),
            reviewReady: ready.length > 0,
            draft: active.length > 0 && active.every(pr => pr.state === "draft"),
            pending: !ready.length && active.some(pr => pr.checks?.state === "pending"),
          },
          action: { verb: "review", label: "Open for review", command: `staple show ${issue.identifier} ${ws(context)}` },
        };
      });
    },
  },
  {
    /**
     * A pull request linked to an open ticket whose head's checks fail, from the saved copy the
     * last pull-request read left (`integrations discover`, the web UI's poll). It holds until a
     * read sees the checks pass, or the pull request merge or close.
     */
    kind: "pr_checks_failing",
    label: "Pull requests with failing checks",
    dismissible: false,
    collect: (context) => {
      const pullRequests = allPullRequests(context);
      return elsewhere(context).flatMap((issue) =>
        (pullRequests.get(issue.id) ?? [])
          .filter((pr) => pr.checks?.state === "failing" && (pr.state === "open" || pr.state === "draft"))
          .map((pr) => ({
            id: `${issue.identifier}:${pr.key}`,
            ref: issue.identifier,
            title: issue.title,
            detail: `checks failing on ${pr.key}${pr.checks!.failing.length ? `: ${pr.checks!.failing.join(", ")}` : ""}`,
            since: pr.checks!.completedAt ?? pr.fetchedAt ?? pr.linkedAt,
            triage: {
              owner: issue.assignee ?? undefined, priority: issue.priority,
              headSha: pr.headSha, fetchedAt: pr.fetchedAt ?? undefined,
              revision: JSON.stringify([pr.headSha, ...[...pr.checks!.failing].sort()]),
            },
            // Built from the key, never the synced URL, so the command is safe to copy.
            action: { verb: "open" as const, label: "Open", command: ghChecksCommand(pr) },
          })),
      );
    },
  },
  {
    /**
     * An open ticket whose linked pull request merged and that has no open or draft pull request
     * still in flight. A merged pull request never finishes the ticket on its own; this surfaces
     * it so a person can verify what landed and mark the ticket done (or file follow-up work).
     * A ticket someone is still working is left out, and one whose holder went silent says so
     * (`mergedDetail`).
     */
    kind: "pr_merged",
    label: "Pull requests merged on open tickets",
    dismissible: false,
    collect: (context) => {
      const pullRequests = allPullRequests(context);
      const rows: RowDraft[] = [];
      for (const issue of elsewhere(context)) {
        const linked = pullRequests.get(issue.id) ?? [];
        const merged = linked.filter((pr) => pr.state === "merged");
        if (merged.length === 0) continue;
        if (linked.some((pr) => pr.state === "open" || pr.state === "draft")) continue;
        const detail = mergedDetail(context, issue, merged.map((pr) => pr.key).join(", "));
        if (detail === null) continue;
        const since = merged
          .map((pr) => pr.fetchedAt ?? pr.linkedAt)
          .sort()
          .at(-1)!;
        rows.push({
          id: issue.identifier,
          ref: issue.identifier,
          title: issue.title,
          detail,
          since,
          triage: { priority: issue.priority, revision: JSON.stringify(merged.map(pr => [pr.key, pr.mergeCommit])) },
          action: { verb: "open", label: "Open", command: `staple show ${issue.identifier} ${ws(context)}` },
        });
      }
      return rows;
    },
  },
  {
    /** A ticket made ready because its cross-repository blockers closed (`cross_blockers_resolved`). */
    kind: "unblocked",
    label: "Ready again: blockers in other workspaces closed",
    dismissible: true,
    collect: (context) => {
      const open = new Map(context.issues.map((issue) => [issue.id, issue]));
      const events = context.store.db
        .prepare(
          `SELECT e.seq, e.issue_id, e.created_at FROM events e
            WHERE e.kind = 'cross_blockers_resolved'
              AND e.seq = (SELECT MAX(seq) FROM events WHERE kind = 'cross_blockers_resolved' AND issue_id = e.issue_id)
              AND NOT EXISTS (SELECT 1 FROM events c WHERE c.issue_id = e.issue_id AND c.kind = 'checkout' AND c.seq > e.seq)`,
        )
        .all() as Array<{ seq: number; issue_id: string; created_at: string }>;
      // Nothing resolved: no reason to open the hub and every workspace it links.
      if (events.length === 0) return [];
      const rows: RowDraft[] = [];
      // Ready means ready now: no local blocker open, and no cross-workspace blocker holding it again.
      const ids = events.map(event => event.issue_id);
      const local = context.store.unresolvedBlockersFor(ids);
      const queued = context.store.queuedByFor(ids);
      const { crossBlockers: cross, contracts } = resolveGates(context.store, { home: context.home, ids });
      for (const event of events) {
        const issue = open.get(event.issue_id);
        if (!issue || issue.checkoutAgent || issue.pickupHold || queued.has(issue.id)) continue;
        if (contracts.has(issue.id) || (local.get(issue.id) ?? []).length > 0) continue;
        if (holdingCrossBlockers(cross.get(issue.identifier) ?? []).length > 0) continue;
        const category = context.store.categoryOf(issue.status);
        if (category !== "ready" && category !== "unstarted") continue;
        const id = `${issue.id}@${event.seq}`;
        if (context.dismissed.has(`unblocked/${id}`)) continue;
        rows.push({
          id,
          ref: issue.identifier,
          title: issue.title,
          detail: "its blockers in other workspaces closed",
          since: event.created_at,
          action: { verb: "open", label: "Open", command: `staple show ${issue.identifier} ${ws(context)}` },
        });
      }
      return rows;
    },
  },
  {
    kind: "run_stopped",
    label: "Stopped autopilot runs",
    dismissible: true,
    collect: (context) => {
      const runs = allRuns(context);
      const openRefs = new Set(context.issues.map(issue => issue.identifier));
      const rows: RowDraft[] = [];
      for (const run of runs) {
        if (run.stop === null || run.endedAt === null) continue;
        let remaining = 0;
        if (run.state === "completed") {
          const summary = run.stop.detail.followUps as { parked?: Array<{ issueId: string }> } | undefined;
          if (!summary?.parked?.length) continue;
          const open = once(context, "follow-up-ids", () => new Set(openFollowUps(context).filter(row => row.followUp !== null).map(row => row.issueId)));
          remaining = summary.parked.filter(row => open.has(row.issueId)).length;
          if (!remaining) continue;
        } else if (run.state !== "stopped") continue;
        // A person who stopped a run knows; a stop the driver recorded is the driver's.
        if (run.stop.reason === "stopped_by_human" && run.stop.by !== DRIVER_ACTOR) continue;
        // A later run on the same scope by the same actor is the person having moved on.
        const superseded = runs.some(
          (other) => other.id !== run.id && other.actor === run.actor && scopeKey(other) === scopeKey(run) && other.startedAt >= run.endedAt!,
        );
        if (superseded || context.dismissed.has(`run_stopped/${run.id}`)) continue;
        const { title, ref, voided } = runSubject(context.store, run);
        // Whatever it stopped on went with the record it was over: nothing is left to look at.
        if (voided) continue;
        const targets = run.stop.detail.gates ?? run.stop.detail.blocks;
        const stopRefs = Array.isArray(targets)
          ? targets.flatMap(entry => typeof entry?.identifier === "string" && openRefs.has(entry.identifier)
            ? [entry.identifier as string] : [])
          : [];
        rows.push({
          triage: { stopReason: run.stop.reason, stopRefs },
          id: run.id,
          runId: run.id,
          ref,
          title,
          detail: remaining ? `Completed with ${remaining} parked follow-up${remaining === 1 ? "" : "s"} still open` : `stopped: ${REASON_WORDS[run.stop.reason] ?? run.stop.reason} · run by ${run.actor}`,
          since: run.endedAt,
          action: { verb: "inspect", label: "Inspect", command: `staple run status ${run.id} ${ws(context)}` },
        });
      }
      return rows;
    },
  },
  {
    /**
     * A live run whose `staple run drive` process on this machine ended without detaching
     * (crashed, killed, the machine slept through it): the run is still live and takes nothing,
     * and nothing else says so. A run with no driver at all is not one (a stop hook or a person
     * keeps it going), nor is a driver on another machine, whose process this one cannot see.
     * It holds until a driver attaches again or a person stops the run.
     */
    kind: "run_stalled",
    label: "Autopilot runs whose driver stopped",
    dismissible: false,
    collect: (context) => {
      const dbFile = databaseFile(context.store.db);
      return allRuns(context)
        .filter((run) => LIVE_RUN_STATES.includes(run.state))
        .flatMap((run) => {
          const driver = readDriver(dbFile, run.id);
          if (driver?.alive !== false) return [];
          // Over a voided record too: it is still live, and somebody has to stop it.
          const { title, ref } = runSubject(context.store, run);
          return [
            {
              id: run.id,
              runId: run.id,
              ref,
              title,
              detail: `its ${driver.agent} driver stopped responding; it takes nothing until a driver attaches or it is stopped · run by ${run.actor}`,
              since: driver.heartbeatAt || run.updatedAt,
              action: { verb: "inspect" as const, label: "Inspect", command: `staple run status ${run.id} ${ws(context)}` },
            },
          ];
        });
    },
  },
  {
    kind: "claim_silent",
    label: "Silent claims",
    dismissible: false,
    collect: (context) => {
      const threshold = silentThresholdSeconds(context);
      const claims = activeClaims(context);
      const rows: RowDraft[] = [];
      for (const issue of context.issues) {
        const claim = claims.get(issue.id);
        if (!claim || claim.idleSeconds < threshold) continue;
        rows.push({
          id: issue.identifier,
          ref: issue.identifier,
          title: issue.title,
          detail: `held by ${claim.heldBy} · silent ${formatAgo(claim.idleSeconds)}`,
          since: claim.lastActivityAt,
          // Never a steal: the list shows the silence, and taking the work over stays a separate, explicit act.
          action: { verb: "open", label: "Open", command: `staple show ${issue.identifier} ${ws(context)}` },
        });
      }
      return rows;
    },
  },
  {
    kind: "follow_up_stale",
    label: "Stale follow-ups",
    dismissible: true,
    collect: (context) => findingNotices(context, false),
  },
  {
    kind: "cloud_conflict",
    label: "Sync conflicts",
    dismissible: false,
    collect: (context) => {
      const conflicts = listConflicts(context.store.db);
      // Only the issues a conflict names, and no read at all without a conflict.
      // A criterion's mark travels under its issue's id too (`criterion-marks.ts`).
      const onIssue = (conflict: { entity: string; field: string }) => conflict.entity === "issue" || (conflict.entity === "milestone" && criterionMarkPosition(conflict.field) !== null);
      const issueIds = [...new Set(conflicts.filter(onIssue).map((conflict) => conflict.entityId))];
      const identifiers = new Map<string, { identifier: string; title: string }>();
      for (let at = 0; at < issueIds.length; at += 500) {
        const chunk = issueIds.slice(at, at + 500);
        const rows = context.store.db
          .prepare(`SELECT id, identifier, title FROM issues WHERE id IN (${chunk.map(() => "?").join(",")})`)
          .all(...chunk) as Array<{ id: string; identifier: string; title: string }>;
        for (const row of rows) identifiers.set(row.id, row);
      }
      return conflicts.map((conflict) => {
        const issue = onIssue(conflict) ? identifiers.get(conflict.entityId) : undefined;
        return {
          id: conflict.id,
          conflictId: conflict.id,
          conflict: { entity: conflict.entity, field: conflict.field, localValue: conflict.localValue, remoteValue: conflict.remoteValue },
          ref: issue?.identifier ?? null,
          title: issue ? issue.title : `${conflict.entity} ${conflict.entityId}`,
          detail: `${conflict.field}: ${shortValue(conflict.localValue)} here, ${shortValue(conflict.remoteValue)} on another device`,
          since: conflict.detectedAt,
          action: { verb: "resolve", label: "Resolve", command: `staple cloud resolve ${conflict.id} --take local|remote ${ws(context)}` },
        };
      });
    },
  },
] as const satisfies readonly AttentionKindSpec[];

export type AttentionKind = (typeof ATTENTION_KINDS)[number]["kind"];

const KIND_RANK = new Map<string, number>(ATTENTION_KINDS.map((spec, index) => [spec.kind, index]));

/** The heading a surface prints over a kind's rows. */
export function attentionKindLabel(kind: AttentionKind): string {
  return ATTENTION_KINDS.find((spec) => spec.kind === kind)!.label;
}

const normalize = (name: string): string => name.trim().toLowerCase();

/** The person rule (see the file header), over one workspace. */
export function personRule(store: WorkspaceStore, home: string = stapleHome()): (name: string) => boolean {
  const people = new Set<string>();
  try {
    const humanName = readConfig(home).config.humanName;
    if (humanName) people.add(normalize(humanName));
  } catch {
    // An unreadable config names nobody.
  }
  // The person at this terminal: the CLI records a claim without STAPLE_AGENT under $USER.
  try {
    people.add(normalize(userInfo().username));
  } catch {
    // No user database entry: nobody to add.
  }
  if (process.env.USER) people.add(normalize(process.env.USER));
  const lens = store.members(home);
  if (lens) for (const member of currentMembers(lens.cache)) people.add(normalize(member.name));

  const readNames = (sql: string): Set<string> => {
    const set = new Set<string>();
    for (const row of store.stmt(sql).all() as Array<{ name: string | null }>) {
      if (row.name) set.add(normalize(row.name));
    }
    return set;
  };

  // Lazy tiers: avoid scanning large tables when a name is already answered by config,
  // members, indexed gate owners, or smaller agent tables.
  let gateOwners: Set<string> | undefined;
  let runActors: Set<string> | undefined;
  let attemptAgents: Set<string> | undefined;
  let checkoutAgents: Set<string> | undefined;
  let commentAgents: Set<string> | undefined;

  return (name) => {
    const key = normalize(name);
    if (people.has(key)) return true;
    // Partial index `issues_gate_state_idx` covers every row with a gate.
    gateOwners ??= readNames("SELECT DISTINCT gate_owner AS name FROM issues WHERE gate_state IS NOT NULL AND gate_owner IS NOT NULL");
    if (gateOwners.has(key)) return true;
    runActors ??= readNames("SELECT DISTINCT actor AS name FROM runs");
    if (runActors.has(key)) return false;
    attemptAgents ??= readNames("SELECT DISTINCT agent AS name FROM attempts");
    if (attemptAgents.has(key)) return false;
    checkoutAgents ??= readNames("SELECT DISTINCT checkout_agent AS name FROM issues WHERE checkout_agent IS NOT NULL");
    if (checkoutAgents.has(key)) return false;
    commentAgents ??= readNames("SELECT DISTINCT author AS name FROM comments WHERE author_type = 'agent'");
    return !commentAgents.has(key);
  };
}

function dismissedKeys(store: WorkspaceStore): Set<string> {
  const rows = store
    .stmt(`SELECT issue_id, json_extract(payload, '$.key') AS key FROM events WHERE kind = '${ATTENTION_DISMISSED_EVENT}'`)
    .all() as Array<{ issue_id: string | null; key: string | null }>;
  // Older dismissals saved the display number before the sequence, but already had the issue ID.
  return new Set(rows.flatMap(({ issue_id, key }) => {
    if (!key) return [];
    if (issue_id && key.startsWith("unblocked/")) return `unblocked/${issue_id}@${key.split("@").at(-1)}`;
    return key;
  }));
}

// ------------------------------------------------------------------ sources (I-STA-12, STA-797)

/**
 * The workspace's edges and where each stands, read once per context. Revisions of a source in
 * a repository are those this process last read (the web server reads them before the list);
 * a ticket-outcome or manual source is always exact.
 */
const standingOf = (context: AttentionContext): Standing =>
  once(context, "standing", () => standingFromMemory(context.store, { consumers: "local" }, { home: context.home }));

function childOf(edge: EdgeStanding): AttentionChild {
  return {
    workspace: edge.consumer.workspace, issueId: edge.consumer.issueId, identifier: edge.consumer.identifier,
    title: edge.consumer.title, status: edge.consumer.status, category: edge.consumer.category,
    fromRevision: edge.baseline.label, toRevision: edge.now.revision?.label ?? null, pillState: edge.state,
    verifiedAt: edge.verifiedAt, isDone: edge.consumer.category === "done", claimedBy: edge.consumer.claimedBy,
  };
}

/** `2 tickets are behind it. Nothing was reopened`: a done ticket is never reopened by a move. */
export function behindDetail(children: readonly AttentionChild[]): string {
  const n = children.length;
  return `${n} ${n === 1 ? "ticket is" : "tickets are"} behind it. Nothing was reopened`;
}

/** `EXE-329 keeps its claim. EXE-328 waits again`, led by the cancellation when that is why. */
export function revokedDetail(children: readonly AttentionChild[], cancelled: boolean): string {
  const claimed = children.filter(child => child.claimedBy).map(child => child.identifier);
  const waiting = children.filter(child => !child.claimedBy).map(child => child.identifier);
  return [
    ...(cancelled ? ["Its ticket was cancelled"] : []),
    ...(claimed.length ? [`${listWords(claimed)} ${claimed.length === 1 ? "keeps its claim" : "keep their claims"}`] : []),
    ...(waiting.length ? [`${listWords(waiting)} ${waiting.length === 1 ? "waits" : "wait"} again`] : []),
  ].join(". ") + ".";
}

/**
 * One row per source revision that tickets here are behind. Collected in the workspace of the
 * tickets that are behind, because that is who acts; its subject is the source's ticket. A
 * draft (may be behind) raises nothing, and a cancelled ticket is never behind.
 */
function behindRows(context: AttentionContext): RowDraft[] {
  const groups = new Map<string, EdgeStanding[]>();
  for (const edge of standingOf(context).edges) {
    if (edge.state !== "behind" || edge.unread || edge.consumer.workspace !== context.workspace) continue;
    const id = `${edge.source.ref.repositoryId}/${edge.source.ref.issueId}@${revisionKey(edge.now.revision)}`;
    groups.set(id, [...groups.get(id) ?? [], edge]);
  }
  return [...groups].map(([id, edges]) => {
    const { source, now } = edges[0]!;
    const children = edges.map(edge => ({
      ...childOf(edge), ...(edge.narrowed ? { narrowed: edge.narrowed, matchSummary: matchSummary(edge.narrowed)! } : {}),
    }));
    const where = source.ticket?.workspace ? ` --ws ${source.ticket.workspace}` : "";
    return {
      id, ref: source.ref.identifier, title: `${sourceName(source)} moved to ${now.revision?.label}`,
      detail: behindDetail(children),
      since: now.revision?.at ?? edges.map(edge => edge.baseline.at).filter((at): at is string => !!at).sort()[0] ?? context.now,
      action: { verb: "assess" as const, label: "Review", command: `staple source show ${source.ref.identifier}${where}` },
      group: `behind:${id}`, children,
    };
  });
}

/**
 * A source whose agreement was revoked, or whose ticket was cancelled, while tickets here hold a
 * claim on work built against it. Unstarted tickets go back to waiting and the Queue says so:
 * without a live claim there is no row.
 */
function revokedRows(context: AttentionContext): RowDraft[] {
  const groups = new Map<string, EdgeStanding[]>();
  for (const edge of standingOf(context).edges) {
    const state = edge.source.fact?.state;
    const category = edge.consumer.category;
    if (edge.type !== "contract" || (state !== "revoked" && state !== "cancelled")) continue;
    if (edge.consumer.workspace !== context.workspace || category === "done" || category === "cancelled") continue;
    const since = state === "revoked" ? edge.source.fact?.source?.revocation?.at : edge.source.fact?.cancelledAt;
    const id = `${edge.source.ref.repositoryId}/${edge.source.ref.issueId}@${since ?? "unknown"}`;
    groups.set(id, [...groups.get(id) ?? [], edge]);
  }
  return [...groups].flatMap(([id, edges]) => {
    if (!edges.some(edge => edge.consumer.claimedBy)) return [];
    const { source } = edges[0]!;
    const cancelled = source.fact?.state === "cancelled";
    const children = edges.map(childOf);
    const where = source.ticket?.workspace ? ` --ws ${source.ticket.workspace}` : "";
    return [{
      id, ref: source.ref.identifier, title: `${sourceName(source)} is no longer agreed`,
      detail: revokedDetail(children, cancelled),
      since: (cancelled ? source.fact?.cancelledAt : source.fact?.source?.revocation?.at) ?? context.now,
      action: { verb: "open" as const, label: "Open", command: `staple show ${source.ref.identifier}${where}` },
      group: `${cancelled ? "cancelled" : "revoked"}:${id}`, children,
    }];
  });
}

/** Orient observations the same way in both workspaces. A held candidate is always the subject. */
function overlapRows(context: AttentionContext): RowDraft[] {
  const { store, home, dismissed } = context;
  const pairs = inboxOverlaps(store, { home }).filter(({ pair, state }) =>
    state !== "warning" || !dismissed.has("overlap/" + pair.pairKey));
  if (!pairs.length) return [];
  const live = liveRunTickets(context);
  const order = (ticket: OverlapTicket) => [ticket.checkoutAt ?? "", ticket.identifier, ticket.issueId].join("/");
  return pairs.map(evidence => {
    const { issue, other, files, pairKey } = evidence.pair;
    const subject = evidence.state === "held" ? issue : evidence.state === "deferred"
      ? (evidence.deferredIdentifier === issue.identifier ? issue : other) : (order(issue) < order(other) ? other : issue);
    const [first, second] = subject === issue ? [other, issue] : [issue, other];
    const runId = live.get(second.issueId) ?? live.get(first.issueId);
    const title = evidence.state === "held" ? second.identifier + " is held for " + first.identifier
      : evidence.state === "deferred" ? second.identifier + " is deferred for " + first.identifier
      : first.identifier + " and " + second.identifier + (files.length === 1 ? " change the same file" : " change " + files.length + " files");
    return {
      id: pairKey, group: "overlap:" + pairKey, ref: second.identifier, runId,
      title, detail: files.join(", "), since: second.checkoutAt ?? first.checkoutAt ?? context.now,
      action: runId ? { verb: "view_run", label: "View run", command: "staple run status " + runId + " " + ws(context) }
        : { verb: "open", label: "Open", command: "staple show " + second.identifier + " --ws " + second.workspace },
      meta: { ...evidence, pairKey, filesKey: pairKey.slice(pairKey.lastIndexOf(":") + 1), issueId: second.issueId,
        issueWorkspace: second.workspace, otherWorkspace: first.workspace, otherRepositoryId: first.repositoryId,
        otherIssueId: first.issueId, otherIdentifier: first.identifier, files, ...(runId ? { runId } : {}) },
    };
  });
}

/**
 * Rows of different workspaces that share a group are one fact: merge them into the first, its
 * children the union, so All workspaces shows and notifies it once.
 */
export function mergeAttentionGroups(rows: readonly AttentionRow[]): AttentionRow[] {
  const merged = new Map<string, AttentionRow>();
  const out: AttentionRow[] = [];
  for (const row of rows) {
    if (!row.group) { out.push(row); continue; }
    const first = merged.get(row.group);
    if (!first) {
      const copy = { ...row, children: [...row.children ?? []] };
      merged.set(row.group, copy);
      out.push(copy);
      continue;
    }
    if (row.kind === "overlap") {
      // Keep the copy with the actionable run when only one workspace has it.
      if (row.runId && !first.runId) Object.assign(first, row);
      continue;
    }
    const held = new Set(first.children!.map(child => `${child.workspace}/${child.issueId}`));
    for (const child of row.children ?? []) if (!held.has(`${child.workspace}/${child.issueId}`)) first.children!.push(child);
    first.detail = first.kind === "behind_source" ? behindDetail(first.children!)
      : revokedDetail(first.children!, row.group.startsWith("cancelled:"));
    if (row.ageSeconds > first.ageSeconds) { first.ageSeconds = row.ageSeconds; first.since = row.since; }
  }
  return out;
}

const secondsBetween = (from: string, to: string): number => {
  const delta = (Date.parse(to) - Date.parse(from)) / 1000;
  return Number.isFinite(delta) ? Math.max(0, Math.floor(delta)) : 0;
};

/** What a row is called on its first line: the ticket, the run, or nothing (a conflict on a non-ticket). */
export function attentionSubject(row: Pick<AttentionRow, "ref" | "runId">): string | null {
  return row.ref ?? (row.runId ? `run ${row.runId.slice(0, 8)}` : null);
}

/** One workspace's rows, in presentation order. */
export function workspaceAttention(
  store: WorkspaceStore,
  workspace: string = store.slug,
  options: AttentionOptions = {},
): AttentionRow[] {
  return store.readScope(() => workspaceAttentionInScope(store, workspace, options));
}

function workspaceAttentionInScope(
  store: WorkspaceStore,
  workspace: string,
  options: AttentionOptions,
): AttentionRow[] {
  const now = options.now ?? nowIso();
  const home = options.home ?? stapleHome();
  let isPerson: ((name: string) => boolean) | undefined;
  const context: AttentionContext = {
    options,
    store,
    workspace,
    now,
    home,
    issues: store.listIssues({}),
    dismissed: dismissedKeys(store),
    // Built on first use: only a blocked issue with an owner asks, and the rule reads five tables.
    isPerson: (name) => (isPerson ??= personRule(store, home))(name),
  };
  const rows: AttentionRow[] = [];
  for (const spec of ATTENTION_KINDS as readonly AttentionKindSpec[]) {
    for (const { id, runId, conflictId, conflict, group, children, ...draft } of spec.collect(context)) {
      rows.push({
        key: `${workspace}/${spec.kind}/${id}`,
        workspace,
        kind: spec.kind as AttentionKind,
        label: spec.label,
        runId: runId ?? null,
        conflictId: conflictId ?? null,
        conflict: conflict ?? null,
        ...draft,
        ageSeconds: secondsBetween(draft.since, now),
        dismissible: spec.dismissible && (spec.kind !== "overlap" || draft.meta?.state === "warning"),
        ...(group ? { group } : {}),
        ...(children ? { children } : {}),
      });
    }
  }
  return sortAttention(rows, options.position);
}

const EN_NUMERIC = new Intl.Collator("en", { numeric: true });

/** Kind order first; within a kind the longest waiting first, and of two that came together the one with the lower ticket number. */
export function sortAttention(rows: AttentionRow[], position: AttentionOptions["position"] = "first"): AttentionRow[] {
  const rank = (kind: AttentionKind) => kind !== "external_issue" ? KIND_RANK.get(kind)! :
    position === "last" ? ATTENTION_KINDS.length : position === "checks" ? KIND_RANK.get("pr_checks_failing")! + 0.5 : KIND_RANK.get(kind)!;
  // By the instant and not by the age, whose whole seconds two rows a moment apart share on one read and not on the next.
  const decorated = rows.map((row) => ({
    row,
    rank: rank(row.kind),
    since: Date.parse(row.since) || Infinity,
  }));
  decorated.sort(
    (a, b) =>
      a.rank - b.rank ||
      (a.since === b.since ? 0 : a.since - b.since) ||
      a.row.workspace.localeCompare(b.row.workspace) ||
      // What a person can see of them. A key can hold a random id, so it settles only what these leave equal.
      EN_NUMERIC.compare(a.row.ref ?? "", b.row.ref ?? "") ||
      EN_NUMERIC.compare(a.row.title, b.row.title) ||
      a.row.key.localeCompare(b.row.key),
  );
  return decorated.map((entry) => entry.row);
}

export interface AttentionList {
  rows: AttentionRow[];
  /** The workspaces read. */
  workspaces: string[];
  /** Workspaces that could not be read, each with why. Their rows are missing, never guessed. */
  failed: Array<{ workspace: string; message: string }>;
  now: string;
}

/** A workspace to read: its store, or how to open it (so one that cannot be opened is reported, not fatal). */
export type AttentionSource = { slug: string; store: WorkspaceStore } | { slug: string; open: () => WorkspaceStore };

/**
 * Every available workspace this machine's hub knows, each opened only when it is read, so a
 * workspace whose database cannot be opened lands in `failed` instead of failing the list.
 */
export function hubAttentionSources(open: (slug: string) => WorkspaceStore, borrowedHub?: Hub): AttentionSource[] {
  const hub = borrowedHub ?? Hub.open();
  try {
    return hub.list().filter((entry) => entry.available).map((entry) => ({ slug: entry.slug, open: () => open(entry.slug) }));
  } finally {
    if (!borrowedHub) hub.close();
  }
}

/** A narrowed query still needs applicable links in peers, never the foreign tickets. */
export function scopedAttention(store: WorkspaceStore, open: (slug: string) => WorkspaceStore, borrowedHub?: Hub): AttentionList {
  const scoped = [{ store, slug: store.slug }];
  const records = new InboxRecords(store);
  if (!storedMapping(store).some(t => records.config(targetKey(t))?.route === "everywhere")) return attentionList(scoped);
  const peers = hubAttentionSources(open, borrowedHub).flatMap(source => {
    if (source.slug === store.slug) return [];
    try { return [{ slug: source.slug, store: "store" in source ? source.store : source.open() }]; }
    catch { return []; }
  });
  return attentionList(scoped, { peers });
}

/** Every given workspace's rows, merged into one list in presentation order. */
export function attentionList(sources: ReadonlyArray<AttentionSource>, options: AttentionOptions = {}): AttentionList {
  const now = options.now ?? nowIso();
  const rows: AttentionRow[] = [];
  const failed: AttentionList["failed"] = [];
  const opened: WorkspaceHandle[] = [];
  for (const source of sources) {
    try {
      opened.push({ slug: source.slug, store: "store" in source ? source.store : source.open() });
    } catch (error) {
      failed.push({ workspace: source.slug, message: error instanceof Error ? error.message : String(error) });
    }
  }
  for (const source of opened) {
    try {
      rows.push(...workspaceAttention(source.store, source.slug, { ...options, now, peers: options.peers ?? opened }));
    } catch (error) {
      failed.push({ workspace: source.slug, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { rows: mergeAttentionGroups(sortAttention(rows, options.position)), workspaces: sources.map((source) => source.slug), failed, now };
}

/**
 * Take a dismissible notice off the list without acting on it.
 * `target` is the row's key, its ticket, or its run id. Refuses a
 * row of a kind a person cannot dismiss (a gate is answered, never dismissed).
 */
export function dismissAttention(
  store: WorkspaceStore,
  target: string,
  actor: string | null,
  options: { home?: string; slug?: string; allowOverlap?: boolean } = {},
): AttentionRow {
  const rows = workspaceAttention(store, options.slug ?? store.slug, options);
  const wanted = target.trim();
  const matches = rows.filter(
    (row) => row.key === wanted || row.runId === wanted || (row.ref !== null && row.ref.toUpperCase() === wanted.toUpperCase()),
  );
  const row = matches.find(candidate => candidate.dismissible && (options.allowOverlap !== false || candidate.kind !== "overlap"));
  if (!row) {
    if (matches.length > 0) {
      throw new StapleError(
        "validation",
        `${wanted} is on the attention list as ${attentionKindLabel(matches[0]!.kind).toLowerCase()}, which a person answers rather than dismisses: ${matches[0]!.action.command}`,
      );
    }
    throw new StapleError("not_found", `Nothing on the attention list matches ${wanted}. Run \`staple attention\` to see the rows.`);
  }
  const issue = row.ref && row.kind === "unblocked" ? (store.db.prepare("SELECT id FROM issues WHERE identifier = ?").get(row.ref) as { id: string } | undefined) : undefined;
  store.journaled(() =>
    insertEvent(store.db, {
      kind: ATTENTION_DISMISSED_EVENT,
      issueId: issue?.id ?? null,
      actor,
      payload: { key: row.key.slice(row.workspace.length + 1), kind: row.kind, ref: row.ref, runId: row.runId },
    }),
  );
  return row;
}

/** The list as the terminal prints it, and as the MCP tool's text answer reads. */
export function attentionText(list: AttentionList): string {
  const lines: string[] = [];
  if (list.rows.length === 0) {
    lines.push(`Nothing is waiting on a person${list.workspaces.length > 1 ? ` in ${list.workspaces.length} workspaces` : ""}.`);
  }
  const subjectOf = (row: AttentionRow): string => attentionSubject(row) ?? "-";
  const wsWidth = Math.max(0, ...list.rows.map((row) => row.workspace.length));
  const subjectWidth = Math.max(0, ...list.rows.map((row) => subjectOf(row).length));
  const indent = " ".repeat(2 + subjectWidth + 2 + wsWidth + 2 + 4 + 2);
  let kind: string | null = null;
  for (const row of list.rows) {
    if (row.kind !== kind) {
      kind = row.kind;
      if (lines.length > 0) lines.push("");
      lines.push(`${attentionKindLabel(row.kind).toUpperCase()} (${list.rows.filter((other) => other.kind === row.kind).length})`);
    }
    lines.push(`  ${subjectOf(row).padEnd(subjectWidth)}  ${row.workspace.padEnd(wsWidth)}  ${formatAgo(row.ageSeconds).padStart(4)}  ${row.title}`);
    lines.push(`${indent}${row.detail}`);
    for (const child of row.children ?? []) {
      lines.push(`${indent}  ${child.identifier}${child.workspace && child.workspace !== row.workspace ? ` (${child.workspace})` : ""}  ${child.fromRevision ?? "-"} → ${child.toRevision ?? "-"}  ${child.title ?? ""}${child.matchSummary ? " · " + child.matchSummary : ""}`.trimEnd());
    }
    lines.push(`${indent}${row.action.label}: ${row.action.command}`);
  }
  for (const failure of list.failed) lines.push(`(could not read ${failure.workspace}: ${failure.message})`);
  return lines.join("\n");
}
