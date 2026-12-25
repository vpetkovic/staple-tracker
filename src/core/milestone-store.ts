/**
 * Milestones in the store — the database half of `design/milestones.md` (STA-172, R3b).
 *
 * A milestone is an ordinary issue of the reserved `milestone` kind. This
 * service owns the two tables migration 007 added — `milestone_meta` (two
 * calendar dates and the per-milestone `members_revision`) and
 * `milestone_members` (an ORDERED relation that never touches `parent_id`) —
 * and nothing else: title, description, assignee, status, comments, documents
 * and every guard stay exactly what `WorkspaceStore` gives any issue.
 *
 * Every rule with a shape to it — UTC inclusive-day dates, the sparse-rank
 * encoding, membership refusals, the count-each-leaf-once rollup, the derived
 * state — is a pure function in `milestones.ts` and is pinned there. What lives
 * here is the SQL around those functions, the events, and the CAS: each
 * membership mutation bumps the milestone's own `members_revision`, and a
 * caller that passes a stale `baseRevision` is refused with `revision_conflict`
 * and the order stands.
 *
 * One shape everywhere. `get`, every mutation, and every surface (CLI `--json`,
 * MCP, HTTP) return the same `MilestoneView`, so the Milestones page (R3c) and
 * the queue (R3d) consume one structure. `planPosition` and `next` are the
 * QUEUE's two fields on it and R3d (STA-174) fills them from
 * `store.queue()`: the milestone's own row in the plan, and the first eligible
 * effective row that reports it in its `milestonePath`. The traffic runs both
 * ways and does not loop — `queueSeam()` is the one thing the resolver reads
 * here, and it builds no view.
 */
import { z } from "zod";
import { checkpointEdit, checkpointFacts, checkpointIds, checkpointPlacement, checkpointTicket, checkpointViews, editedCheckpoints } from "./milestone-checkpoints.js";
import { standingFromMemory } from "./coordination/standing.js";
import { withHub, type PeerReaders } from "./hub-read.js";
import { stapleHome } from "../config/home.js";
import { milestoneCheckpointLinks, milestoneReferences, milestoneStreams, reconcileStoredStreams, writeMilestoneCoordination } from "./cloud/coordination.js";
import { foreignTicket, referenceCandidate } from "./workspace-tickets.js";
import { editedStreams, parseStreamEdit } from "./milestone-streams.js";
import { milestoneGroups, withStreamMatches, type MilestoneReference, type MilestoneStream } from "./milestone-references.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import { trackInstructionMoves } from "./instructions.js";
import type { DatabaseSync } from "node:sqlite";
import { insertEvent } from "./event-log.js";
import type { Journal } from "./journal.js";
import { parseIdentifier, ticketPrefix } from "./ids.js";
import {
  MILESTONE_KIND,
  MILESTONE_MEMBERSHIP,
  type MilestoneProgress,
  type MilestoneState,
  type ProgressNode,
  assertMembershipAllowed,
  assertMilestoneDates,
  assertMilestoneKindConfigured,
  milestoneLeaves,
  progressOfLeaves,
  milestoneState,
  parseMilestoneDate,
  rankBetween,
  renumberedRanks,
} from "./milestones.js";
import { planKindRefusal, steeringRefusal } from "./plan.js";
import type { PlanInternal } from "./store.js";
import {
  type ListPlace,
  listPlaces,
  positionBeside,
} from "./milestones.js";
import {
  CRITERION_VERDICTS,
  type TicketCitation,
  type CriterionVerdict,
  type CriterionMarkValue,
  criterionMarkField,
  criterionMarkPosition,
  criterionMarkValue,
  type EvidenceItem,
  type GoalCounts,
  type GoalCriterion,
  type GoalPace,
  type MemberPlan,
  goalCounts,
  goalPace,
  isGoalMet,
  judgeCriterion,
  parseEvidence,
  parseRevisionSnapshots,
  type RevisionSnapshot,
  placeCriterionMarks,
  type CriterionMark,
} from "./milestone-goal.js";
import { COMPARE_MAX_REFS } from "./plan-rollup.js";
import type { PlanStep } from "./plan-steps.js";
import { heldMarks, placeMarksBeforeMark, writeCriterionMark } from "./milestone-marks.js";
import { withPlannedUnits } from "./plan-accounting.js";
import type { WorkspaceStore } from "./store.js";
import { type Issue, MAX_TREE_DEPTH, StapleError, type StatusCategory, nowIso } from "./types.js";
import { visibleSql, voidedSql } from "./visibility.js";

/** The milestone half of the view: the issue fields a plan needs plus its own metadata. */
export interface MilestoneSummary {
  /** The milestone's issue id: what a write names it by, whatever number it holds. */
  id: string;
  identifier: string;
  title: string;
  status: string;
  kind: string;
  assignee: string | null;
  /** The issue's own description: what the milestone is for. */
  description: string | null;
  /** The issue's own acceptance criteria: the milestone's goal (design/milestones.md "Goal"). Empty when none. */
  acceptanceCriteria: string[];
  targetDate: string | null;
  startDate: string | null;
  /** Derived on every read; never stored. */
  state: MilestoneState;
  /** The milestone's own row in the pickup plan; null when it is not queued. */
  planPosition: number | null;
  /** When it was closed: its `completedAt` when done, its `cancelledAt` when cancelled; else null. */
  closedAt: string | null;
}

/** One ordered member, as every surface prints it. */
export interface MilestoneMemberRow {
  /** The member's issue id: what a write names it by, whatever number it holds. */
  issueId: string;
  identifier: string;
  title: string;
  kind: string;
  status: string;
  /** 1-based, in rank order. */
  position: number;
  /** The sparse encoding behind `position`; an implementation detail nobody types. */
  rank: number;
  /** The member's real parent, untouched by membership. */
  parent: string | null;
  /** The nearest ancestor that is ALSO a direct member here, so a view can indent. */
  nestedUnder: string | null;
  addedBy: string;
  addedAt: string;
  note: string | null;
}

export interface MilestoneView {
  checkpointLinks?: ReturnType<typeof checkpointViews>;
  coordination?: { checkpointEdges: Array<{ from: string; checkpoint: number }> };
  milestone: MilestoneSummary;
  progress: MilestoneProgress;
  /** The `members_revision` CAS base. */
  revision: number;
  members: MilestoneMemberRow[];
  /** Portable links are independent of home membership, progress and pickup. */
  references?: MilestoneReference[];
  /** Ordered display groups. No effect on the membership, progress or pickup plan. */
  streams?: MilestoneStream[];
  /** Empty saved definitions remain editable by name or key. */
  inactiveStreams?: MilestoneStream[];
  /**
   * The first `eligible` row of the effective queue that reports this milestone
   * in its `milestonePath` — the real next work under this plan, in the position
   * an agent sees it at. Null when nothing under the milestone is takeable.
   */
  next: { identifier: string; position: number } | null;
  /** The goal check: each criterion's verdict with its evidence, and the pace against the target date. */
  goal: MilestoneGoal;
  /** The work still open in it, from its estimates: what a projected finish date reads. */
  remaining: MilestoneRemaining;
  /**
   * A horizon's only, present only while records on its plan keep it from shipping (they are
   * not dropped, not shipped and not an umbrella): how many. In both flag states.
   */
  heldByPlan?: number;
  /**
   * A horizon's only, with planning on only: what its planned work still needs, in plan order
   * (design/plan.md, "Plan steps"); [] when nothing does.
   */
  planSteps?: PlanStep[];
}

/**
 * The work still open in a milestone, from the estimates of its open LEAVES (not done, not
 * cancelled; the tasks `progress` counts). Derived on every read, never stored. Distinct from
 * `goal.pace.remainingSeconds`, which is the remaining critical path of each member's plan: this
 * is the plain sum, the work that is left whatever order it is done in.
 */
export interface MilestoneRemaining {
  /** Open leaves with an estimate, and open leaves without one. */
  estimated: number;
  unestimated: number;
  /**
   * Open leaves whose remaining work `forecast` cannot weigh (no estimate, no samples for its
   * class, or beyond its class's range): not in `forecastSeconds`, which is then a lower bound.
   */
  unknown: number;
  /** Their own estimates, summed; null when none has one. */
  estimateSeconds: number | null;
  /**
   * Their remaining work exactly as `staple forecast` adds its units into the labor
   * (`Store.remainingForecasts`, `unitRemaining`): the estimate scaled by its class's calibrated
   * ratio, the conditional remainder once started, 0 while waiting for review. Null when no open
   * leaf can be weighed.
   */
  forecastSeconds: number | null;
}

/** The milestone's goal as a check reads it now (`milestone-goal.ts`). */
export interface MilestoneGoal {
  criteria: GoalCriterion[];
  counts: GoalCounts;
  /** Every criterion met; true when the milestone has none. */
  met: boolean;
  pace: GoalPace;
  /**
   * Present only while a stored mark counts for nothing (`placeCriterionMarks`): judged on one
   * device while another removed its criterion (`removed`), or a second judgement of a criterion
   * made concurrently on another device, where the later one reads (`superseded`). It stays
   * reported until the next criteria edit clears it.
   */
  cleared?: ClearedCriterionMark[];
}

/** A mark that counts for nothing: what was judged, how, by whom, when, and why it does not count. */
export interface ClearedCriterionMark {
  criterion: string;
  verdict: CriterionVerdict;
  markedBy: string;
  markedAt: string;
  reason: "removed" | "superseded";
}

/** Just the criteria half of {@link MilestoneGoal}: what the run's stop rules read. */
export type MilestoneCriteriaCheck = Omit<MilestoneGoal, "pace">;

/** `milestone criterion`: one criterion judged. */
export interface MarkCriterionInput {
  criterionId?: string;
  verdict: CriterionVerdict;
  /**
   * An issue reference, `<ref>:<document key>`, an `https://` URL, `attachment:<id>`,
   * `revision:<ref>@<revision>`, or free text; a `met` mark needs at least one.
   */
  evidence?: readonly string[];
  /** The source revisions the mark was judged against (`milestone-goal.ts`). */
  revisions?: readonly RevisionSnapshot[] | null;
  note?: string | null;
  /**
   * A follow-up ticket for an `unmet` criterion. Created by the marker's live goal run over
   * this milestone (or `run`), attributed to it, made a member, and counted against its cap.
   */
  followUp?: { title: string; description?: string | null } | null;
  /** The goal run the mark and its follow-up belong to; else the marker's live run over this milestone. */
  run?: string | null;
}

/**
 * The whole milestone side of the pickup queue, in two queries (R3d, STA-174).
 *
 * The resolver needs three facts and needs them for the WHOLE workspace at once:
 * what a queued milestone expands to, the date those rows inherit, and which
 * milestone any given issue belongs to. It deliberately does NOT read
 * `MilestoneView` for them — the view is what the resolver FILLS (`planPosition`
 * and `next`), so building it from the resolver would recur — and it deliberately
 * does not ask per milestone, because a resolver call would then cost one query
 * per plan row.
 */
export interface MilestoneQueueSeam {
  /** Milestone issue id → its DIRECT members' issue ids, in rank order. */
  membersOf: ReadonlyMap<string, readonly string[]>;
  /** Milestone issue id → its target date: the `dueAt` every row it reaches inherits. */
  targetDateOf: ReadonlyMap<string, string | null>;
  /** Issue id → the milestone it is a direct member of; the input to `nearestMilestone`. */
  milestoneOf: ReadonlyMap<string, string>;
}

/**
 * The queue's answer, read ONCE and shared by every view a `list` builds: the
 * plan positions of the milestones in it, and each milestone's next eligible row.
 */
interface QueueFacts {
  /** Milestone issue id → its 1-based row in the plan; absent when it is not queued. */
  planPositionOf: ReadonlyMap<string, number>;
  /** Milestone identifier → the first eligible effective row that names it. */
  nextOf: ReadonlyMap<string, { identifier: string; position: number }>;
}

/**
 * A plain milestone a task-list row belongs to, beside its horizon: its own membership or an
 * ancestor's. `via` names the ancestor that is the member, null when the row is one itself.
 */
export interface RowMilestone {
  id: string;
  identifier: string;
  title: string;
  via: string | null;
}

/**
 * Which milestone an issue belongs to, for a detail view: its own direct membership,
 * else the nearest ancestor's. `via` names that ancestor, so a view can say why an
 * issue that was never added still counts toward the plan; null for a direct member.
 */
export interface EffectiveMilestone {
  id: string;
  identifier: string;
  title: string;
  status: string;
  targetDate: string | null;
  via: { identifier: string; title: string } | null;
}

/** A `milestone ls` row: the view without its members, plus how many there are. */
export type MilestoneListRow = Omit<MilestoneView, "members" | "goal"> & { memberCount: number };

/** Where a member goes: before/after another member, at a 1-based position, or (none) appended. */
export interface MemberPosition {
  before?: string;
  after?: string;
  at?: number;
}

export interface MilestoneDatePatch {
  targetDate?: string | null;
  startDate?: string | null;
  /** The issue's description; null clears it. */
  description?: string | null;
  /** The issue's acceptance criteria, whole; an empty list clears them. */
  acceptanceCriteria?: string[];
}

export interface CreateMilestoneInput {
  /** Defaults to the epic's title when `fromEpic` is given. */
  title?: string;
  description?: string | null;
  /** The milestone's goal: its acceptance criteria. */
  acceptanceCriteria?: string[];
  targetDate?: string | null;
  startDate?: string | null;
  /** The epic that becomes the one member; its children come along by descent. */
  fromEpic?: string | null;
}

/** What `--preview` returns: the exact plan, and the promise that nothing is re-parented. */
export interface MilestoneCreatePreview {
  preview: true;
  milestone: { title: string; targetDate: string | null; startDate: string | null };
  members: Array<{ identifier: string; position: number }>;
  /** Always empty — returned anyway so the promise is visible rather than inferred. */
  hierarchyChanges: never[];
}

export type MilestoneCreateResult = MilestoneView & { preview: false; hierarchyChanges: never[] };

interface MetaRow {
  issue_id: string;
  target_date: string | null;
  start_date: string | null;
  members_revision: number;
  updated_at: string;
}

interface MemberRow {
  issue_id: string;
  milestone_id: string;
  rank: number;
  added_by: string;
  added_at: string;
  note: string | null;
  identifier: string;
  title: string;
  kind: string;
  status: string;
  parent_id: string | null;
  /** 1 for a voided issue, which no view lists. */
  hidden: number;
}

interface TreeRow {
  id: string;
  parent_id: string | null;
  status: string;
}

/** Every issue's place in the tree, read once for a whole view (`MilestoneStore.treeIndex`). */
interface TreeIndex {
  byId: ReadonlyMap<string, TreeRow & { identifier: string; hidden: number }>;
  /** Children in row order, voided ones too: work may sit beneath them ({@link MilestoneStore.descendants}). Row order is the order a `parent_id IN (...)` read returns them per parent. */
  childrenOf: ReadonlyMap<string, ReadonlyArray<TreeRow & { identifier: string; hidden: number }>>;
}

const META_COLUMNS = "issue_id, target_date, start_date, members_revision, updated_at";
const memberSelect = (db: DatabaseSync): string => `SELECT m.issue_id, m.milestone_id, m.rank, m.added_by, m.added_at, m.note,
                              i.identifier, i.title, i.kind, i.status, i.parent_id, ${voidedSql(db, "i")} AS hidden
                         FROM milestone_members m JOIN issues i ON i.id = m.issue_id`;

function article(word: string): string {
  return /^[aeiou]/i.test(word) ? "an" : "a";
}

/** When a milestone was closed: its `completedAt` when done, its `cancelledAt` when cancelled, else null. */
export function closedAtOf(
  category: string,
  issue: { completedAt: string | null; cancelledAt: string | null },
): string | null {
  if (category === "done") return issue.completedAt;
  if (category === "cancelled") return issue.cancelledAt;
  return null;
}

/** Criteria as `staple new --criteria` leaves them: trimmed, blanks dropped. */
function cleanCriteria(criteria: readonly string[]): string[] {
  return criteria.map((criterion) => criterion.trim()).filter(Boolean);
}

/** What the milestones hold of one issue (`MilestoneStore.holdingsOf`): part of what a void keeps. */
export interface MilestoneHoldings {
  member?: ListPlace & { milestone: string };
  references?: Array<{ milestone: string; by: string; at: string; note: string | null }>;
  /** The marks that cited it, as they were, and the pieces of their evidence that did. */
  evidence?: Array<{ milestone: string; mark: CriterionMarkValue; values: string[] }>;
}

/** A mark citing this evidence and no other: a ticket's portable identity goes with its citation. */
function citing(mark: CriterionMarkValue, evidence: string[]): CriterionMarkValue {
  const refs = new Set(evidence.map((value) => parseEvidence(value, true).ref));
  return criterionMarkValue({ ...mark, evidence, tickets: mark.tickets?.filter((ticket) => refs.has(ticket.identifier)) });
}

function hasPosition(position: MemberPosition): boolean {
  return position.before !== undefined || position.after !== undefined || position.at !== undefined;
}

/**
 * Refuse re-declaring a milestone as something else while it still owns
 * members, references or dates: an issue that is not a milestone cannot own them. Called
 * from `updateIssue` on a kind change; the reverse direction is always allowed
 * (the metadata row appears on first write).
 */
export function assertRekindAllowed(
  db: DatabaseSync,
  row: { id: string; identifier: string; kind: string },
  nextKind: string,
): void {
  if (row.kind !== MILESTONE_KIND || nextKind === MILESTONE_KIND) return;
  if (db.prepare("SELECT 1 FROM milestone_refs WHERE milestone_id = ? LIMIT 1").get(row.id)) {
    throw new StapleError("validation", `Remove the references from ${row.identifier} before changing its kind.`);
  }
  if (db.prepare("SELECT 1 FROM milestone_checkpoint_links WHERE milestone_id = ? LIMIT 1").get(row.id)) {
    throw new StapleError("validation", `Remove the checkpoint links from ${row.identifier} before changing its kind.`);
  }
  if (db.prepare("SELECT 1 FROM milestone_streams WHERE milestone_id = ? LIMIT 1").get(row.id)) {
    throw new StapleError("validation", `Remove the streams from ${row.identifier} before changing its kind.`);
  }
  const members = (
    db.prepare("SELECT COUNT(*) AS n FROM milestone_members WHERE milestone_id = ?").get(row.id) as { n: number }
  ).n;
  const meta = db
    .prepare("SELECT target_date, start_date FROM milestone_meta WHERE issue_id = ?")
    .get(row.id) as Pick<MetaRow, "target_date" | "start_date"> | undefined;
  const dated = meta !== undefined && (meta.target_date !== null || meta.start_date !== null);
  if (members === 0 && !dated) return;
  throw new StapleError(
    "validation",
    `${row.identifier} is a milestone with ${members} member${members === 1 ? "" : "s"}${dated ? " and dates" : ""}; ` +
      `remove them (\`staple milestone rm\`) and clear its dates before re-declaring it as ${article(nextKind)} ${nextKind}.`,
    { identifier: row.identifier, members, dated },
  );
}

const referencePicks = z.array(z.object({
  ref: z.string().trim().min(1), issueId: z.string().min(1), stream: z.string().trim().min(1).optional(),
}).strict()).min(1).max(100);

export class MilestoneStore {
  constructor(private readonly store: WorkspaceStore) {}

  private get db(): DatabaseSync {
    return this.store.db;
  }

  /** The connection's one journal seam. Shared with every other store. */
  private get journal(): Journal {
    return this.store.journal;
  }

  /** One logical mutation: one transaction, one journal scope. Re-entrant. */
  private journaled<T>(fn: () => T): T {
    return this.store.journaled(fn);
  }

  // ---------- guards ----------

  private assertKindConfigured(): void {
    assertMilestoneKindConfigured(this.store.getKinds().map((kind) => kind.id));
  }

  /** A foreign identifier is refused by name, before any lookup could say `not_found`. */
  private assertLocalRef(ref: string): void {
    const prefix = ticketPrefix(ref);
    if (prefix && prefix !== this.store.prefix) {
      throw new StapleError(
        "validation",
        `${ref.trim().toUpperCase()} belongs to workspace prefix ${prefix}, not ${this.store.slug} (${this.store.prefix}); use a local reference for this operation.`,
        { identifier: ref.trim().toUpperCase(), prefix, workspace: this.store.slug },
      );
    }
  }

  /**
   * An issue a milestone call names. For a write — the milestone, a member, a neighbour, the
   * epic it is made from — refused through a number this device's issue moved off while that
   * one may be meant (`WorkspaceStore.writeTarget`); a read is answered with the notice.
   */
  private requireIssue(ref: string, forWrite = true, options: { voided?: boolean } = {}): Issue {
    this.assertLocalRef(ref);
    return forWrite ? this.store.writeTarget(ref, options) : this.store.getIssue(ref);
  }

  private requireMilestone(ref: string, forWrite = true): Issue {
    if (typeof ref !== "string" || !ref.trim()) throw new StapleError("validation", "Supply a milestone reference.");
    const issue = this.requireIssue(ref, forWrite);
    if (issue.kind !== MILESTONE_KIND) {
      throw new StapleError(
        "validation",
        `${issue.identifier} is ${article(issue.kind)} ${issue.kind}, not a milestone.`,
        { identifier: issue.identifier, kind: issue.kind },
      );
    }
    return issue;
  }

  // ---------- meta + revision ----------

  private meta(id: string): MetaRow | undefined {
    return this.store.stmt(`SELECT ${META_COLUMNS} FROM milestone_meta WHERE issue_id = ?`).get(id) as
      | MetaRow
      | undefined;
  }

  /** The row is lazy: it appears on the first write, so a dateless, memberless milestone is just an issue. */
  private ensureMeta(id: string, now: string): void {
    this.store.stmt("INSERT OR IGNORE INTO milestone_meta (issue_id, updated_at) VALUES (?, ?)").run(id, now);
  }

  private revisionOf(id: string): number {
    return this.meta(id)?.members_revision ?? 0;
  }

  private bumpRevision(id: string, now: string): number {
    this.ensureMeta(id, now);
    const row = this.store.stmt(`UPDATE milestone_meta SET members_revision = members_revision + 1, updated_at = ?
          WHERE issue_id = ? RETURNING members_revision`)
      .get(now, id) as { members_revision: number };
    return row.members_revision;
  }

  /** The CAS. Absent base = write blind (the CLI's default); present and stale = refused, order untouched. */
  private assertBase(milestone: Issue, base: number | undefined): void {
    if (base === undefined) return;
    const current = this.revisionOf(milestone.id);
    if (current !== base) {
      throw new StapleError(
        "revision_conflict",
        `${milestone.identifier} members are at revision ${current}, not ${base}. Re-read the milestone and retry.`,
        { currentRevision: current },
      );
    }
  }

  // ---------- members ----------

  private memberRows(milestoneId: string): MemberRow[] {
    return this.store
      .stmt(`${memberSelect(this.db)} WHERE m.milestone_id = ? ORDER BY m.rank`)
      .all(milestoneId) as unknown as MemberRow[];
  }

  /**
   * A view's members: the ones put in it, in their order, then the ones the plan derives for a
   * horizon (`plan_members`), in the plan's order and after them. Derived rows are read-only:
   * every edit below reads `memberRows`, which holds only the members a person or agent added. A
   * voided member (added on another device while this one voided it) is in `memberRows` and in no view.
   */
  private viewRows(milestoneId: string): MemberRow[] {
    const derived = this.store.stmt(`SELECT p.issue_id, p.milestone_id, 1000000000 + p.position AS rank, 'plan' AS added_by, '' AS added_at, NULL AS note,
                i.identifier, i.title, i.kind, i.status, i.parent_id, 0 AS hidden
           FROM plan_members p JOIN issues i ON i.id = p.issue_id
          WHERE p.milestone_id = ? AND ${visibleSql(this.db, "i")} AND p.issue_id NOT IN (SELECT issue_id FROM milestone_members)
          ORDER BY p.position`)
      .all(milestoneId) as unknown as MemberRow[];
    return [...this.memberRows(milestoneId).filter((row) => row.hidden === 0), ...derived];
  }

  /** The milestone an issue is in, put there or derived by the plan. A voided one is in none, and passes none down. */
  private effectiveMembershipOf(issueId: string): { milestone_id: string } | undefined {
    return this.db.prepare(`SELECT m.milestone_id FROM ${MILESTONE_MEMBERSHIP} m JOIN issues i ON i.id = m.issue_id WHERE m.issue_id = ? AND ${visibleSql(this.db, "i")}`).get(issueId) as { milestone_id: string } | undefined;
  }

  private membershipOf(issueId: string): MemberRow | undefined {
    return this.db.prepare(`${memberSelect(this.db)} WHERE m.issue_id = ?`).get(issueId) as unknown as
      | MemberRow
      | undefined;
  }

  private positionOf(milestoneId: string, issueId: string): number {
    return this.memberRows(milestoneId).filter((row) => row.hidden === 0 || row.issue_id === issueId).findIndex((row) => row.issue_id === issueId) + 1;
  }

  /**
   * Clean ranks for the rows in their current order. Two passes because
   * `UNIQUE (milestone_id, rank)` is checked per statement: writing `1024` onto
   * row one while row two still holds `1024` would collide, so every row first
   * takes a negative placeholder nothing else can hold.
   */
  private renumber(milestoneId: string, orderedIssueIds: readonly string[]): void {
    const ranks = renumberedRanks(orderedIssueIds.length);
    const write = this.store.stmt("UPDATE milestone_members SET rank = ? WHERE milestone_id = ? AND issue_id = ?");
    orderedIssueIds.forEach((issueId, index) => write.run(-(index + 1), milestoneId, issueId));
    orderedIssueIds.forEach((issueId, index) => write.run(ranks[index]!, milestoneId, issueId));
  }

  /** The 0-based insertion index `position` names among `rows`, or the end. */
  private slotIndex(milestone: Issue, rows: readonly MemberRow[], position: MemberPosition): number {
    const indexOf = (ref: string): number => {
      const target = this.requireIssue(ref, true, { voided: true });
      const index = rows.findIndex((row) => row.issue_id === target.id);
      if (index < 0) {
        throw new StapleError("not_found", `${target.identifier} is not a member of ${milestone.identifier}.`, {
          identifier: target.identifier,
          milestone: milestone.identifier,
        });
      }
      return index;
    };
    if (position.before !== undefined) return indexOf(position.before);
    if (position.after !== undefined) return indexOf(position.after) + 1;
    if (position.at !== undefined) {
      if (!Number.isInteger(position.at) || position.at < 1) {
        throw new StapleError("validation", `--at is a 1-based position; got ${position.at}.`);
      }
      const there = rows.filter((row) => row.hidden === 0)[position.at - 1];
      return there === undefined ? rows.length : rows.indexOf(there);
    }
    return rows.length;
  }

  /**
   * The rank for a row slotted at `position`, renumbering the milestone first
   * when the gap there is exhausted. Runs inside the caller's transaction, and
   * the row being placed must not be in the table (a move deletes first).
   */
  private rankFor(milestone: Issue, position: MemberPosition): number {
    const rows = this.memberRows(milestone.id);
    const index = this.slotIndex(milestone, rows, position);
    const rank = rankBetween(rows[index - 1]?.rank ?? null, rows[index]?.rank ?? null);
    if (rank !== null) return rank;
    this.renumber(
      milestone.id,
      rows.map((row) => row.issue_id),
    );
    const clean = renumberedRanks(rows.length);
    return rankBetween(clean[index - 1] ?? null, clean[index] ?? null)!;
  }

  private insertMember(
    milestoneId: string,
    issueId: string,
    rank: number,
    by: { addedBy: string; addedAt: string; note: string | null },
  ): void {
    if (this.store.stmt(`SELECT 1 FROM milestone_refs WHERE milestone_id = ? AND issue_id = ?
        AND repository_id = (SELECT repository_id FROM sync_state WHERE id = 1)`).get(milestoneId, issueId)) {
      throw new StapleError("validation", "This ticket is already referenced by the milestone. Remove the reference before moving its home here.");
    }
    this.store.stmt(`INSERT INTO milestone_members (issue_id, milestone_id, rank, added_by, added_at, note)
         VALUES (?, ?, ?, ?, ?, ?)`)
      .run(issueId, milestoneId, rank, by.addedBy, by.addedAt, by.note);
  }

  private deleteMember(issueId: string): void {
    this.store.stmt("DELETE FROM milestone_members WHERE issue_id = ?").run(issueId);
  }

  // ---------- events ----------

  /**
   * One of the four emitters, now delegating to the single writer.
   *
   * None of these is level-triggered, so no explicit dedup key is supplied and
   * `insertEvent` derives one from the enclosing mutation. It used to hardcode
   * `NULL`, which left an at-least-once transport one retry away from a
   * duplicated timeline.
   */
  private emit(kind: string, issueId: string, actor: string | null, payload: Record<string, unknown>): void {
    insertEvent(this.db, { kind, issueId, actor, payload });
  }

  // ---------- journal ----------

  /**
   * Declare a membership change as a whole-order `replace`, on the milestone.
   *
   * Not one operation per member, and the reason is in the schema.
   * `milestone_members` has `UNIQUE (milestone_id, rank)` over dense-ish
   * integers assigned by `renumberedRanks`, so two devices each inserting a
   * member offline produce rows that collide on arrival — a per-member `create`
   * would replicate a constraint violation. Sending the resulting ORDER instead
   * makes the merge a list merge, which is a problem with answers, rather than a
   * unique-index conflict, which is not.
   *
   * It also collapses the four membership mutators into one shape: add, remove,
   * move and reorder all end with "this milestone's members are now these, in
   * this order", which is exactly what a receiver needs and all it needs.
   */
  private recordMembership(milestoneId: string, actor: string | null): void {
    const rows = this.store.stmt("SELECT issue_id, added_by, added_at, note FROM milestone_members WHERE milestone_id = ? ORDER BY rank")
      .all(milestoneId) as Array<{ issue_id: string; added_by: string; added_at: string; note: string | null }>;
    this.journal.record({
      entity: "milestone",
      entityId: milestoneId,
      verb: "replace",
      // Who added each member, when, and its note ride beside the order; see `recordPlan`.
      payload: {
        members: rows.map((row) => row.issue_id),
        ...this.streamContext(milestoneId, "members"),
        entries: Object.fromEntries(
          rows.map((row) => [row.issue_id, { addedBy: row.added_by, addedAt: row.added_at, note: row.note }]),
        ),
      },
      actor,
    });
  }

  // ---------- reads ----------

  /** The parent chain of `id`, nearest first, bounded like every other walk. */
  /**
   * The whole tree in one read, inside a view's read scope; null outside one, where a single
   * walk is cheaper by the row than reading every issue. A list visits every member of every
   * milestone and walked each one's ancestors and descendants a query per hop.
   */
  private treeIndex(): TreeIndex | null {
    if (!this.store.inReadScope) return null;
    return this.store.inScope("milestones.tree", () => {
      const rows = this.store.stmt(`SELECT id, parent_id, identifier, status, ${voidedSql(this.db)} AS hidden FROM issues`).all() as unknown as Array<
        TreeRow & { identifier: string; hidden: number }
      >;
      const childrenOf = new Map<string, Array<TreeRow & { identifier: string; hidden: number }>>();
      for (const row of rows) {
        if (row.parent_id === null) continue;
        const siblings = childrenOf.get(row.parent_id);
        if (siblings) siblings.push(row);
        else childrenOf.set(row.parent_id, [row]);
      }
      return { byId: new Map(rows.map((row) => [row.id, row])), childrenOf };
    });
  }

  /** The identifier of an issue by id, or null when there is none, or it is voided. */
  private identifierOf(id: string, index = this.treeIndex()): string | null {
    if (index !== null) {
      const row = index.byId.get(id);
      return row === undefined || row.hidden === 1 ? null : row.identifier;
    }
    return (this.store.stmt(`SELECT identifier FROM issues WHERE id = ? AND ${visibleSql(this.db)}`).get(id) as { identifier: string } | undefined)?.identifier ?? null;
  }

  private ancestorIds(id: string, index = this.treeIndex()): string[] {
    const out: string[] = [];
    let current = id;
    for (let depth = 0; depth < MAX_TREE_DEPTH; depth += 1) {
      const row =
        index !== null
          ? index.byId.get(current)
          : (this.store.stmt("SELECT parent_id FROM issues WHERE id = ?").get(current) as
              | { parent_id: string | null }
              | undefined);
      if (!row || row.parent_id === null || out.includes(row.parent_id)) break;
      out.push(row.parent_id);
      current = row.parent_id;
    }
    return out;
  }

  /**
   * Every descendant of `rootId`, at any depth, as progress nodes. One beneath a voided ticket
   * stands under the nearest ancestor shown, as in the tree and in pickup.
   */
  private descendants(rootId: string, index: TreeIndex | null = this.treeIndex()): ProgressNode[] {
    const out: ProgressNode[] = [];
    let frontier = [rootId];
    const seen = new Set<string>([rootId]);
    const shownAbove = new Map<string, string>();
    for (let depth = 0; depth < MAX_TREE_DEPTH && frontier.length > 0; depth += 1) {
      // From the index, in the order the query returns them: parents by id, children by row.
      const rows =
        index !== null
          ? [...frontier].sort().flatMap((parentId) => index.childrenOf.get(parentId) ?? [])
          : (this.db
              .prepare(`SELECT id, parent_id, status, ${voidedSql(this.db)} AS hidden FROM issues WHERE parent_id IN (${frontier.map(() => "?").join(",")})`)
              .all(...(frontier as never[])) as unknown as Array<TreeRow & { hidden: number }>);
      frontier = [];
      for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        const parentId = shownAbove.get(row.parent_id!) ?? row.parent_id!;
        if (row.hidden === 1) shownAbove.set(row.id, parentId);
        else out.push({ id: row.id, parentId, category: this.category(row.status) });
        frontier.push(row.id);
      }
    }
    return out;
  }

  /** Categories come from the configured statuses at read time, never from the ids. */
  private category(status: string): StatusCategory {
    return this.store.categoryOf(status) ?? "unstarted";
  }

  /**
   * Everything the queue resolver needs from milestones, for the whole
   * workspace, in two queries — see `MilestoneQueueSeam`. This is the ONLY
   * method the resolver calls here.
   */
  queueSeam(): MilestoneQueueSeam {
    const rows = this.store.stmt(`SELECT milestone_id, issue_id FROM (
           SELECT milestone_id, issue_id, rank FROM milestone_members
           UNION ALL
           SELECT milestone_id, issue_id, 1000000000 + position AS rank FROM plan_members
            WHERE issue_id NOT IN (SELECT issue_id FROM milestone_members)
         ) ORDER BY milestone_id, rank`)
      .all() as Array<{ milestone_id: string; issue_id: string }>;
    const membersOf = new Map<string, string[]>();
    const milestoneOf = new Map<string, string>();
    for (const row of rows) {
      const members = membersOf.get(row.milestone_id) ?? [];
      members.push(row.issue_id);
      membersOf.set(row.milestone_id, members);
      milestoneOf.set(row.issue_id, row.milestone_id);
    }
    const dates = this.store.stmt("SELECT issue_id, target_date FROM milestone_meta").all() as Array<{
      issue_id: string;
      target_date: string | null;
    }>;
    return {
      membersOf,
      targetDateOf: new Map(dates.map((row) => [row.issue_id, row.target_date])),
      milestoneOf,
    };
  }

  /**
   * The milestone axis of each issue, apart from its horizon: every plain milestone the issue or
   * one of its ancestors is a member of (put there or derived), nearest first, each once. A
   * milestone in `horizonIds` is a horizon and is the other axis, so it is never listed, and it
   * never hides a plain milestone further up. A voided ancestor's membership does not count, and
   * the walk goes on past it. Two reads for any number of ids.
   */
  milestonesOf(ids: readonly string[], horizonIds: ReadonlySet<string>): Map<string, RowMilestone[]> {
    const out = new Map<string, RowMilestone[]>();
    if (ids.length === 0) return out;
    const memberOf = new Map(
      (this.store.stmt(`SELECT m.issue_id, m.milestone_id FROM ${MILESTONE_MEMBERSHIP} m JOIN issues i ON i.id = m.issue_id WHERE ${visibleSql(this.db, "i")}`).all() as Array<{ issue_id: string; milestone_id: string }>)
        .filter((row) => !horizonIds.has(row.milestone_id))
        .map((row) => [row.issue_id, row.milestone_id]),
    );
    if (memberOf.size === 0) return out;
    const issues = new Map(
      (this.store.stmt("SELECT id, parent_id, identifier, title FROM issues").all() as Array<{ id: string; parent_id: string | null; identifier: string; title: string }>)
        .map((row) => [row.id, row]),
    );
    for (const id of ids) {
      const found: RowMilestone[] = [];
      const seen = new Set<string>();
      let cursor: string | null = id;
      for (let depth = 0; cursor !== null && depth < MAX_TREE_DEPTH && !seen.has(cursor); depth += 1) {
        seen.add(cursor);
        const milestoneId = memberOf.get(cursor);
        const milestone = milestoneId === undefined ? undefined : issues.get(milestoneId);
        if (milestone && !found.some((entry) => entry.id === milestone.id)) {
          found.push({ id: milestone.id, identifier: milestone.identifier, title: milestone.title, via: cursor === id ? null : (issues.get(cursor)?.identifier ?? null) });
        }
        cursor = issues.get(cursor)?.parent_id ?? null;
      }
      if (found.length > 0) out.set(id, found);
    }
    return out;
  }

  /**
   * The queue's half of the view (R3d). One `queue().view()` read answers both
   * numbers for every milestone at once, which is why `list` builds it once and
   * hands it to each row rather than resolving the queue per milestone.
   */
  private queueFacts(readers?: PeerReaders, milestoneId?: string): QueueFacts {
    const queue = this.store.queue();
    /**
     * `next` is the row a pickup scoped to the milestone takes (`queue next --scope`,
     * `run continue`): the plan's rows in effective order first, then its unqueued work
     * in the milestone's own order, members by rank. The unqueued band of the whole
     * queue is in presentation sort, which a `milestone mv` does not move.
     */
    return {
      planPositionOf: new Map(queue.entries({ all: true }).map((entry) => [entry.issueId, entry.planPosition])),
      nextOf: queue.milestoneNext(readers, milestoneId),
    };
  }

  private view(id: string, readers?: PeerReaders): MilestoneView {
    const { base, openIds } = this.baseView(id, this.queueFacts(readers, id));
    const view = { ...base, remaining: this.remainingOf(openIds, this.store.remainingForecasts(openIds)) };
    // A horizon its plan holds open says so in both flag states: protection, never hidden (design/plan.md, "Feature flag").
    const horizon = this.store.isHorizon(id);
    const held = horizon ? this.store.plan().holdOf(id) : 0;
    const steps = horizon && this.store.planningOn() ? { planSteps: this.store.plan().planStepsOf(id) } : {};
    const { references, streams, inactiveStreams } = milestoneGroups(this.store, id, view.members, undefined, readers);
    const links = milestoneCheckpointLinks(this.db, id);
    const checkpointLinks = links.length ? checkpointViews(this.store, id, view.milestone.acceptanceCriteria, links, readers) : [];
    const checkpointEdges = checkpointLinks.flatMap(link => link.checkpoint === null ? [] : [{ from: link.identifier, checkpoint: link.checkpoint }]);
    return {
      ...view,
      ...(streams.length ? { streams } : {}),
      ...(inactiveStreams.length ? { inactiveStreams } : {}),
      ...(references.length ? { references } : {}),
      ...(checkpointLinks.length ? { checkpointLinks } : {}),
      ...(checkpointEdges.length ? { coordination: { checkpointEdges } } : {}),
      goal: this.goalOf(id, view, readers),
      ...(held > 0 ? { heldByPlan: held } : {}),
      ...steps,
    };
  }

  /** `remaining` from the open leaves and each one's remaining work as `forecast` weighs it. */
  private remainingOf(
    openIds: readonly string[],
    forecasts: ReadonlyMap<string, { estimateSeconds: number | null; seconds: number | null }>,
  ): MilestoneRemaining {
    let estimated = 0;
    let unknown = 0;
    let known = 0;
    let estimateSeconds = 0;
    let forecastSeconds = 0;
    for (const id of openIds) {
      const forecast = forecasts.get(id);
      if (forecast?.estimateSeconds != null) {
        estimated += 1;
        estimateSeconds += forecast.estimateSeconds;
      }
      if (forecast?.seconds == null) unknown += 1;
      else {
        known += 1;
        forecastSeconds += forecast.seconds;
      }
    }
    return {
      estimated,
      unestimated: openIds.length - estimated,
      unknown,
      estimateSeconds: estimated === 0 ? null : estimateSeconds,
      forecastSeconds: known === 0 ? null : forecastSeconds,
    };
  }

  /** The view without its goal: what `list` returns per row, and what the goal's pace reads. */
  private baseView(
    id: string,
    facts: QueueFacts,
    options: { members?: boolean } = {},
  ): { base: Omit<MilestoneView, "goal" | "remaining">; openIds: string[]; memberCount: number } {
    const issue = this.store.getIssue(id);
    const meta = this.meta(id);
    const rows = this.viewRows(id);
    const memberIds = new Set(rows.map((row) => row.issue_id));
    const identifierOf = new Map(rows.map((row) => [row.issue_id, row.identifier]));

    // A list shows only the count, so it skips each member's ancestor walk.
    const tree = options.members === false ? null : this.treeIndex();
    const members: MilestoneMemberRow[] = options.members === false ? [] : rows.map((row, index) => {
      const nestedUnder = this.ancestorIds(row.issue_id, tree).find((ancestor) => memberIds.has(ancestor)) ?? null;
      const parent = row.parent_id === null ? null : this.identifierOf(row.parent_id, tree);
      return {
        issueId: row.issue_id,
        identifier: row.identifier,
        title: row.title,
        kind: row.kind,
        status: row.status,
        position: index + 1,
        rank: row.rank,
        parent,
        nestedUnder: nestedUnder === null ? null : (identifierOf.get(nestedUnder) ?? null),
        addedBy: row.added_by,
        addedAt: row.added_at,
        note: row.note,
      };
    });

    const leaves = this.leavesOf(rows);
    // A horizon's progress, with planning on, counts its plan's planned work too (design/plan.md, "Accounting").
    const progress = this.store.planningOn() && this.store.isHorizon(id) ? withPlannedUnits(leaves.progress, this.store.plan().accountingOf(id, leaves.progress)) : leaves.progress;
    const openIds = leaves.openIds;

    const targetDate = meta?.target_date ?? null;
    const startDate = meta?.start_date ?? null;
    const base = {
      milestone: {
        id: issue.id,
        identifier: issue.identifier,
        title: issue.title,
        status: issue.status,
        kind: issue.kind,
        assignee: issue.assignee,
        description: issue.description,
        acceptanceCriteria: issue.acceptanceCriteria ?? [],
        targetDate,
        startDate,
        state: milestoneState({ category: this.category(issue.status), targetDate, startDate }, progress, nowIso()),
        planPosition: facts.planPositionOf.get(id) ?? null,
        // From the status's category, not from whichever stamp is set: a reopened milestone
        // keeps its old `cancelledAt`, and is not closed.
        closedAt: closedAtOf(this.category(issue.status), issue),
      },
      progress,
      revision: meta?.members_revision ?? 0,
      members,
      next: facts.nextOf.get(issue.identifier) ?? null,
    };
    return { base, openIds, memberCount: rows.length };
  }

  /** The leaves under a milestone's members, each once, and the open ones among them. */
  private leavesOf(rows: readonly MemberRow[]): { progress: MilestoneProgress; openIds: string[] } {
    // A source review is pickup work only, even if explicitly added or nested under a member.
    const reviews = this.store.inScope("milestones.reviews", () => new Set(
      this.store.stmt("SELECT id FROM issues WHERE origin_kind = 'source_review'").all().map(row => row.id),
    ));
    rows = rows.filter(row => !reviews.has(row.issue_id));
    const nodes: ProgressNode[] = rows.map((row) => ({
      id: row.issue_id,
      parentId: row.parent_id,
      category: this.category(row.status),
    }));
    const index = this.treeIndex();
    const descendantsByMember = new Map(rows.map((row) => [row.issue_id, this.descendants(row.issue_id, index).filter(node => !reviews.has(node.id))]));
    const leaves = milestoneLeaves(nodes, descendantsByMember);
    const openIds = leaves
      .filter((node) => node.category !== "done" && node.category !== "cancelled")
      .map((node) => node.id);
    return { progress: progressOfLeaves(leaves), openIds };
  }

  /** The ticket leaves a milestone counts, without the plan's planned work: what a horizon's accounting starts from. */
  leafProgress(id: string): MilestoneProgress {
    return this.leavesOf(this.viewRows(id)).progress;
  }

  /** One milestone, one shape. `validation` for a non-milestone, `not_found` for nothing. */
  get(ref: string, readers?: PeerReaders): MilestoneView {
    this.assertKindConfigured();
    return this.store.readScope(() => this.view(this.requireMilestone(ref, false).id, readers));
  }

  /**
   * Every milestone, open ones unless `all`, sorted by plan position (null last —
   * an unqueued milestone follows every queued one), then target date (null
   * last), then identifier. With planning on, a horizon is listed only when it has a date, and
   * `horizons: false` leaves out every horizon the plan lists, dated or not.
   */
  list(options: { all?: boolean; horizons?: boolean } = {}): MilestoneListRow[] {
    this.assertKindConfigured();
    return this.store.readScope(() => this.listInScope(options));
  }

  /** Select snapshot owners without constructing a queue and forecast before the Git read. */
  listedIds(options: { all?: boolean; horizons?: boolean }): string[] {
    return this.store.readScope(() => this.listedRows(options).map(row => row.id));
  }

  private listedRows(options: { all?: boolean; horizons?: boolean }) {
    const planningOn = this.store.planningOn();
    const rows = this.store.stmt(`SELECT id, status FROM issues WHERE kind = ? AND
        (? = 0 OR plan_rank IS NULL OR EXISTS (SELECT 1 FROM milestone_meta m WHERE m.issue_id = issues.id AND m.target_date IS NOT NULL))`)
      .all(MILESTONE_KIND, planningOn ? 1 : 0) as Array<{ id: string; status: string }>;
    const horizonIds = options.horizons === false && planningOn ? this.store.plan().horizonIds() : null;
    return rows.filter((row) => (options.all === true || !this.store.isResolvedStatus(row.status)) && !horizonIds?.has(row.id));
  }

  private listInScope(options: { all?: boolean; horizons?: boolean }): MilestoneListRow[] {
    const listed = this.listedRows(options);
    // One resolver read for the whole list, not one per milestone.
    const facts = this.queueFacts();
    // Each milestone's walk once, then one forecast read for every open leaf of every one.
    const bases = listed.map((row) => this.baseView(row.id, facts, { members: false }));
    const forecasts = this.store.remainingForecasts([...new Set(bases.flatMap((b) => b.openIds))]);
    const views = bases
      .map(({ base, openIds, memberCount }) => {
        const { members: _members, ...rest } = { ...base, remaining: this.remainingOf(openIds, forecasts) };
        return { ...rest, memberCount };
      });
    const nullsLast = (a: number | string | null, b: number | string | null): number => {
      if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
      return a < b ? -1 : a > b ? 1 : 0;
    };
    const number = (identifier: string): number => parseIdentifier(identifier)?.number ?? 0;
    return views.sort(
      (a, b) =>
        nullsLast(a.milestone.planPosition, b.milestone.planPosition) ||
        nullsLast(a.milestone.targetDate, b.milestone.targetDate) ||
        number(a.milestone.identifier) - number(b.milestone.identifier),
    );
  }

  /** `milestoneOf` with the names a detail view prints; see `EffectiveMilestone`. */
  effectiveMilestone(ref: string): EffectiveMilestone | null {
    const issue = this.requireIssue(ref, false);
    const titled = (id: string) =>
      this.store.stmt("SELECT identifier, title FROM issues WHERE id = ?").get(id) as {
        identifier: string;
        title: string;
      };
    for (const id of [issue.id, ...this.ancestorIds(issue.id)]) {
      const membership = this.effectiveMembershipOf(id);
      if (!membership) continue;
      const milestone = this.store.getIssue(membership.milestone_id);
      return {
        id: membership.milestone_id,
        identifier: milestone.identifier,
        title: milestone.title,
        status: milestone.status,
        targetDate: this.meta(membership.milestone_id)?.target_date ?? null,
        via: id === issue.id ? null : titled(id),
      };
    }
    return null;
  }

  /** The effective milestone of an issue: its own direct membership, else the nearest ancestor's. */
  milestoneOf(ref: string): string | null {
    const issue = this.requireIssue(ref, false);
    for (const id of [issue.id, ...this.ancestorIds(issue.id)]) {
      const membership = this.effectiveMembershipOf(id);
      if (membership) {
        return (this.store.stmt("SELECT identifier FROM issues WHERE id = ?").get(membership.milestone_id) as {
          identifier: string;
        }).identifier;
      }
    }
    return null;
  }

  // ---------- goal (milestone-goal.ts) ----------

  /** The issue a ticket or document evidence names, in this workspace; null when there is none. A voided one is none, except to a restore, and to a mark being made, which says why it is refused. */
  private evidenceIssue(ref: string, options: { voided?: boolean } = {}): { id: string; identifier: string; status: string } | null {
    const parsed = parseIdentifier(ref);
    if (parsed === null || parsed.prefix !== this.store.prefix) return null;
    return (
      (this.store.stmt(`SELECT id, identifier, status FROM issues WHERE identifier = ?${options.voided ? "" : ` AND ${visibleSql(this.db)}`}`).get(ref) as
        | { id: string; identifier: string; status: string }
        | undefined) ?? null
    );
  }

  /**
   * Whether one piece of evidence holds: a ticket while it is done, a document while it
   * exists. `markedAt` is when it was cited, for `lapsed`.
   */
  private evidenceItem(value: string, markedAt: string, factOf: ReturnType<typeof checkpointFacts>, tickets?: TicketCitation[], local: string | null = null): EvidenceItem {
    const parsed = parseEvidence(value, !!tickets);
    // A note, a CI run's URL and a revision snapshot are what they say, and always hold.
    if (parsed.kind === "text" || parsed.kind === "url" || parsed.kind === "revision") {
      return { ...parsed, status: null, holds: true, problem: null, lapsed: false };
    }
    if (parsed.kind === "attachment") {
      // A mark cites only a file that exists, so a cited file that is gone was there and has lapsed.
      const exists = this.store.stmt(`SELECT 1 AS hit FROM attachments a JOIN issues i ON i.id = a.issue_id WHERE a.id = ? AND ${visibleSql(this.db, "i")}`).get(parsed.target!);
      return exists
        ? { ...parsed, status: null, holds: true, problem: null, lapsed: false }
        : { ...parsed, status: null, holds: false, problem: `attachment ${parsed.target} is gone`, lapsed: true };
    }
    const ticket = parsed.kind === "ticket" && tickets?.find(item => item.identifier === parsed.ref);
    if (ticket) {
      const fact = factOf(ticket);
      // Another workspace's ticket: open, the checkpoint waits on it; not here, it is unknown here.
      const foreign = ticket.repositoryId !== local;
      const problem = fact.unavailable === "Not on this computer" ? `${fact.identifier} · ${fact.unavailable}, unknown here`
        : fact.unavailable ? `${fact.identifier} · ${fact.unavailable}`
        : fact.done ? null : foreign ? `waits on ${fact.identifier} (${fact.status})` : `${fact.identifier} is ${fact.status}, not done`;
      return { ...parsed, ref: fact.identifier, status: fact.status, holds: fact.done, problem, lapsed: fact.lapsed };
    }
    if (parsed.kind === "ticket" && tickets) {
      // Do not let an incomplete identity from a previous writer resolve by a reused number.
      return { ...parsed, status: null, holds: false, problem: `${parsed.ref} · Missing ticket identity`, lapsed: true };
    }
    const issue = this.evidenceIssue(parsed.ref!);
    // A mark cites only what exists, so a cited issue that is gone was there and has lapsed.
    if (issue === null) return { ...parsed, status: null, holds: false, problem: `${parsed.ref} is not an issue in this workspace`, lapsed: true };
    if (parsed.kind === "document") {
      const exists = this.hasDocument(issue.id, parsed.document!);
      return exists
        ? { ...parsed, ref: issue.identifier, status: issue.status, holds: true, problem: null, lapsed: false }
        : { ...parsed, ref: issue.identifier, status: issue.status, holds: false, problem: `${issue.identifier} has no document "${parsed.document}"`, lapsed: true };
    }
    const done = this.store.categoryOf(issue.status) === "done";
    return {
      ...parsed,
      ref: issue.identifier,
      status: issue.status,
      holds: done,
      problem: done ? null : `${issue.identifier} is ${issue.status}, not done`,
      lapsed: !done && this.leftDoneSince(issue.id, markedAt),
    };
  }

  /** Whether an issue has this document standing: one that is retracted is evidence of nothing. */
  private hasDocument(issueId: string, key: string): boolean {
    return this.store.stmt(`SELECT 1 AS hit FROM documents d
         JOIN document_revisions r ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
        WHERE d.issue_id = ? AND d.key = ? AND r.retracted = 0`).get(issueId, key.toLowerCase()) !== undefined;
  }

  /**
   * Whether a ticket that is not done now was done at some point since `since`: it then left
   * done after that instant, and every status change writes a `status_changed` event naming
   * the status it left. A change in the very millisecond of the mark, and a device without
   * the event (history it never received), read false: the cautious "does not hold yet".
   */
  private leftDoneSince(issueId: string, since: string): boolean {
    const rows = this.store.stmt("SELECT payload FROM events WHERE issue_id = ? AND kind = 'status_changed' AND created_at > ?")
      .all(issueId, since) as Array<{ payload: string }>;
    return rows.some((row) => {
      const from = (JSON.parse(row.payload) as { from?: unknown }).from;
      return typeof from === "string" && this.store.categoryOf(from) === "done";
    });
  }

  /**
   * Each criterion of the milestone as a check reads it now: the stop rules of a goal run
   * read this (`run-store.ts`), and it is the criteria half of every view's `goal`.
   */
  criteriaCheck(ref: string, readers?: PeerReaders): MilestoneCriteriaCheck {
    this.assertKindConfigured();
    const issue = this.requireMilestone(ref, false);
    const texts = issue.acceptanceCriteria ?? [];
    const marks = Array.from(heldMarks(this.db, issue.id), ([position, mark]) => ({ position, ...mark }));
    const { placed, superseded, cleared } = placeCriterionMarks(texts, marks);
    const ids = texts.length && this.store.labFlagState("coordination").effective ? checkpointIds(issue.id, texts) : [];
    const reported = [
      ...cleared.map((mark) => ({ mark, reason: "removed" as const })),
      ...superseded.map((mark) => ({ mark, reason: "superseded" as const })),
    ].sort((a, b) => a.mark.position - b.mark.position);
    const factOf = checkpointFacts(this.store, [...placed.values()].flatMap(mark =>
      (mark.tickets ?? []).map(ticket => ({ ticket, since: mark.markedAt }))), readers);
    const local = readStoredRepositoryId(this.db);
    const judgedAll = texts.map((text, index) => {
      const mark = placed.get(index + 1) ?? null;
      const judged = judgeCriterion(index + 1, text, mark, (mark?.evidence ?? []).map(value => this.evidenceItem(value, mark!.markedAt, factOf, mark!.tickets, local)));
      if (!ids[index]) return judged;
      const waitingOn = mark?.criterion === text && mark.verdict === "met" && !judged.evidence.some(item => item.lapsed)
        ? judged.evidence.flatMap(item => item.kind === "ticket" && item.status !== null && !item.holds && item.ref ? [item.ref] : [])
        : [];
      return { ...judged, criterionId: ids[index], ...(waitingOn.length ? { waitingOn } : {}) };
    });
    const criteria = ids.length ? this.checkpointLapses(issue.id, texts, ids, judgedAll, placed, readers) : judgedAll;
    const counts = goalCounts(criteria);
    return {
      criteria,
      counts,
      met: isGoalMet(counts),
      ...(reported.length > 0
        ? {
            cleared: reported.map(({ mark: { criterion, verdict, markedBy, markedAt }, reason }) => ({ criterion, verdict, markedBy, markedAt, reason })),
          }
        : {}),
    };
  }

  /** The tickets Verified with each checkpoint position, by portable identity. */
  private checkpointTickets(milestoneId: string, words: readonly string[], ids: string[]) {
    const linked = new Map<number, Array<{ repositoryId: string; issueId: string }>>();
    for (const link of milestoneCheckpointLinks(this.db, milestoneId)) {
      const position = checkpointPlacement(link, words, ids);
      if (position === null) continue;
      linked.set(position, [...linked.get(position) ?? [], { repositoryId: link.repositoryId, issueId: link.issueId }]);
    }
    return linked;
  }

  /**
   * A met checkpoint lapses to To re-verify when a source it was judged against moved,
   * confirmed, after the mark: a revision in its snapshot, or a source a ticket Verified with it
   * uses. A draft (May be behind) never lapses one. Git revisions are read from what this
   * process last loaded (`standingFromMemory`), never by running git here. A lapsed checkpoint
   * reads `unknown`, so the goal is not met until it is verified again.
   */
  private checkpointLapses(milestoneId: string, words: readonly string[], ids: string[], criteria: GoalCriterion[],
    placed: ReadonlyMap<number, CriterionMark>, readers?: PeerReaders): Array<GoalCriterion & { toReverify?: boolean }> {
    const met = criteria.filter(criterion => criterion.verdict === "met");
    if (!met.length) return criteria;
    const linked = this.checkpointTickets(milestoneId, words, ids);
    const snapshots = met.flatMap(criterion => placed.get(criterion.position)?.revisions ?? []);
    const consumers = met.flatMap(criterion => linked.get(criterion.position) ?? []);
    if (!snapshots.length && !consumers.length) return criteria;
    const standing = standingFromMemory(this.store, { snapshots, consumers }, readers);
    return criteria.map(criterion => {
      if (criterion.verdict !== "met") return criterion;
      const mark = placed.get(criterion.position);
      const edges = (linked.get(criterion.position) ?? []).flatMap(ticket => standing.uses(ticket));
      const lapse = standing.lapse({ met: true, markedAt: mark?.markedAt ?? null, revisions: mark?.revisions ?? [] }, edges);
      return lapse.toReverify ? { ...criterion, verdict: "unknown" as const, why: lapse.why, toReverify: true } : criterion;
    });
  }

  /**
   * The revisions a checkpoint is judged against when it is marked met without any given: each
   * source the tickets Verified with it use, as this process last read it. A git source not
   * read yet is left out; the web surface reads them first (`checkpointRevisions`).
   */
  private memoryCheckpointRevisions(milestoneId: string, words: readonly string[], position: number): RevisionSnapshot[] {
    const tickets = this.checkpointTickets(milestoneId, words, checkpointIds(milestoneId, words)).get(position) ?? [];
    if (!tickets.length) return [];
    const standing = standingFromMemory(this.store, { consumers: tickets });
    const out = new Map<string, RevisionSnapshot>();
    for (const ticket of tickets) {
      for (const edge of standing.uses(ticket)) {
        const now = edge.now.revision;
        if (!now || out.has(edge.source.key)) continue;
        const read = parseRevisionSnapshots([{ sourceRepositoryId: edge.source.ref.repositoryId, sourceIssueId: edge.source.ref.issueId,
          sourceIdentifier: edge.source.ref.identifier, commit: now.commit, digest: now.digest, number: now.number, tag: now.tag }]);
        if (read?.[0]) out.set(edge.source.key, read[0]);
      }
    }
    return [...out.values()];
  }

  /** `<workspace>:<ticket>` names a ticket in a workspace; null when the text is not that form. */
  private qualifiedTicket(value: string): { identifier: string } | null {
    const match = /^([A-Za-z0-9][A-Za-z0-9_-]*):([A-Za-z][A-Za-z0-9]*-\d+)$/.exec(value);
    if (!match) return null;
    const workspace = match[1]!.toLowerCase();
    const ticket = checkpointTicket(this.store, match[2]!.toUpperCase());
    const names = ticket.repositoryId === readStoredRepositoryId(this.db) ? [this.store.slug, this.store.prefix]
      : withHub(stapleHome(), [] as string[], hub => (hub.prepare("SELECT slug, prefix FROM workspaces WHERE repository_id = ?")
        .all(ticket.repositoryId) as Array<{ slug: string; prefix: string }>).flatMap(row => [row.slug, row.prefix]));
    if (!names.some(name => name.toLowerCase() === workspace)) {
      throw new StapleError("validation", `Evidence ${value}: ${ticket.identifier} is not in ${match[1]}.`, { evidence: value });
    }
    return { identifier: ticket.identifier };
  }

  /**
   * Pace against the target date, from the certified plans `compare` reads: one per member
   * that is not nested under another member (a nested one is inside that member's plan).
   */
  private paceOf(view: Omit<MilestoneView, "goal" | "remaining">): GoalPace {
    const top = view.members.filter((member) => member.nestedUnder === null);
    const plans: MemberPlan[] = [];
    for (let index = 0; index < top.length; index += COMPARE_MAX_REFS) {
      const chunk = top.slice(index, index + COMPARE_MAX_REFS);
      const summaries = this.store.planSummariesFor(chunk.map(member => member.issueId));
      const plansOfChunk = chunk.map(member => ({
        ref: member.identifier, status: member.status, ...summaries.get(member.issueId)!,
      }));
      // Every unplanned ref of the chunk's plans in one read, not one lookup per ref.
      const unplanned = [...new Set(plansOfChunk.flatMap((plan) => plan.coverage.unplannedRefs))];
      const statusOf = new Map<string, string>();
      for (let at = 0; at < unplanned.length; at += 500) {
        const refs = unplanned.slice(at, at + 500);
        const rows = this.db
          .prepare(`SELECT identifier, status FROM issues WHERE identifier IN (${refs.map(() => "?").join(",")})`)
          .all(...refs) as Array<{ identifier: string; status: string }>;
        for (const row of rows) statusOf.set(row.identifier, row.status);
      }
      for (const plan of plansOfChunk) {
        const openUnplanned = plan.coverage.unplannedRefs.filter((ref) => {
          const status = statusOf.get(ref);
          return status !== undefined && !this.store.isResolvedStatus(status);
        });
        plans.push({
          ref: plan.ref,
          // Resolved only when nothing is left under it: a done epic can still hold an open
          // task (added or reopened after it closed), and that work is not done.
          resolved: this.store.isResolvedStatus(plan.status) && plan.remainingPath.chain.length === 0 && !plan.remainingPath.partial,
          laborSeconds: plan.labor.seconds,
          remainingSeconds: plan.remainingPath.seconds,
          // Open work only: a finished task with no estimate is not work left to estimate, so it
          // is neither named as "not estimated yet" nor a reason to call the figure a lower bound.
          partial: plan.remainingPath.partial || openUnplanned.length > 0,
          unplannedRefs: openUnplanned,
        });
      }
    }
    return goalPace({ targetDate: view.milestone.targetDate, now: nowIso(), progress: view.progress, plans });
  }

  private goalOf(id: string, view: Omit<MilestoneView, "goal" | "remaining">, readers?: PeerReaders): MilestoneGoal {
    return { ...this.criteriaCheck(id, readers), pace: this.paceOf(view) };
  }

  /**
   * Judge one criterion (`milestone criterion`): a verdict, the evidence it rests on, and for
   * an unmet one optionally a follow-up ticket. The tracker records the judgement and decides
   * what it is still worth at each check (`judgeCriterion`); it never judges the criterion
   * itself. A `met` mark needs evidence. A ticket or document cited must exist in this
   * workspace (or a registered workspace for coordinated ticket evidence). A cited open ticket reads `unknown`
   * until it is.
   *
   * A mark replicates, as the milestone field `criterion<n>`; two devices judging the same
   * criterion concurrently are a field conflict, preserved until someone picks a side. A
   * follow-up is an ordinary issue and membership, created by the goal run
   * (`RunStore.createGoalChild`), which enforces the run's cap. The run stays machine-local.
   */
  markCriterion(ref: string, position: number, input: MarkCriterionInput, actor: string | null): MilestoneView {
    this.assertKindConfigured();
    if (!(CRITERION_VERDICTS as readonly string[]).includes(input.verdict)) {
      throw new StapleError("validation", `A criterion's verdict is met, unmet or unknown; got "${String(input.verdict)}".`);
    }
    const milestone = this.requireMilestone(ref);
    const criteria = milestone.acceptanceCriteria ?? [];
    if (criteria.length === 0) {
      throw new StapleError(
        "validation",
        `${milestone.identifier} has no acceptance criteria to judge; give it some with \`staple milestone set ${milestone.identifier} --criteria "a;b"\`.`,
        { identifier: milestone.identifier },
      );
    }
    if (!Number.isInteger(position) || position < 1 || position > criteria.length) {
      throw new StapleError("validation", `${milestone.identifier} has criteria 1 to ${criteria.length}; got ${position}.`, {
        identifier: milestone.identifier,
        criteria: criteria.length,
      });
    }
    if (input.criterionId !== undefined) this.store.assertLabFlag("coordination");
    if (input.criterionId !== undefined && checkpointIds(milestone.id, criteria)[position - 1] !== input.criterionId) {
      throw new StapleError("revision_conflict", "Checkpoint changed. Re-read the milestone before marking it.");
    }
    if (input.evidence !== undefined && (!Array.isArray(input.evidence) || !input.evidence.every(value => typeof value === "string"))) {
      throw new StapleError("validation", "Evidence must be a list of tickets, documents or notes.");
    }
    if (input.note != null && typeof input.note !== "string") throw new StapleError("validation", "Supply a text note.");
    const coordinated = this.store.labFlagState("coordination").effective;
    // Marked met with nothing given, a checkpoint snapshots what its sources hold now.
    const revisions = input.revisions == null
      ? (input.revisions === undefined && input.verdict === "met" && coordinated ? this.memoryCheckpointRevisions(milestone.id, criteria, position) : [])
      : parseRevisionSnapshots(input.revisions);
    if (revisions === null) {
      throw new StapleError("validation", "Each revision names its source (repository, issue and identifier) and a commit, digest, number or tag.");
    }
    const tickets: TicketCitation[] = [];
    const portable = this.store.labFlagState("coordination").effective && readStoredRepositoryId(this.db);
    const evidence = (input.evidence ?? []).map((value) => value.trim()).filter(Boolean);
    for (const [index, given] of evidence.entries()) {
      // A ticket named with its workspace (`fds:FDS-43`) is stored by its number, like any other.
      const qualified = portable ? this.qualifiedTicket(given) : null;
      if (qualified) evidence[index] = qualified.identifier;
      const value = evidence[index]!;
      // Check foreign numbers before the legacy parser can accept SDK-3+1 as a note.
      // Saved notes and local provisional numbers keep their original interpretation.
      if (!portable && this.isReference(value)) {
        this.store.assertLabFlag("coordination");
        throw new StapleError("validation", "Run staple init to give this workspace a repository identity.");
      }
      const parsed = parseEvidence(value, !!portable);
      if (parsed.kind === "text" || parsed.kind === "url" || parsed.kind === "revision") continue;
      if (parsed.kind === "attachment") {
        const file = this.store.stmt("SELECT issue_id FROM attachments WHERE id = ?").get(parsed.target!) as { issue_id: string } | undefined;
        if (!file) throw new StapleError("not_found", `Evidence ${value}: no file ${parsed.target} in this workspace.`, { evidence: value });
        this.store.liveTarget(file.issue_id);
        continue;
      }
      if (parsed.kind === "ticket" && portable) {
        const { repositoryId, issueId, identifier } = checkpointTicket(this.store, parsed.ref!);
        if (identifier !== parsed.ref) {
          throw new StapleError("not_found", `Evidence ${value} does not match the current ticket number. Use ${identifier} instead.`);
        }
        tickets.push({ repositoryId, issueId, identifier });
        continue;
      }
      this.assertLocalRef(parsed.ref!);
      const issue = this.evidenceIssue(parsed.ref!, { voided: true });
      if (issue === null) throw new StapleError("not_found", `Evidence ${value}: ${parsed.ref} is not an issue in this workspace.`, { evidence: value });
      this.store.liveTarget(issue.id);
      if (parsed.kind === "document" && !this.hasDocument(issue.id, parsed.document!)) {
        throw new StapleError("not_found", `Evidence ${value}: ${issue.identifier} has no document "${parsed.document}".`, { evidence: value });
      }
    }
    const followUp = input.followUp ?? null;
    if (followUp !== null && input.verdict !== "unmet") {
      throw new StapleError("validation", "A follow-up ticket is for an unmet criterion; mark it unmet.");
    }
    if (input.verdict === "met" && evidence.length === 0) {
      throw new StapleError(
        "validation",
        `A met criterion needs evidence: --evidence <ticket, ticket:document, URL, attachment:<id>, revision:<ticket>@<revision>, or text> (${milestone.identifier} criterion ${position}).`,
      );
    }
    const text = criteria[position - 1]!;
    if (coordinated && input.verdict === "unmet" && !input.note?.trim()) {
      // Reopening a met checkpoint says why, so whoever met it can see what changed.
      const held = Array.from(heldMarks(this.db, milestone.id), ([at, mark]) => ({ position: at, ...mark }));
      if (placeCriterionMarks(criteria, held).placed.get(position)?.verdict === "met") {
        throw new StapleError("validation", `Say why checkpoint ${position} of ${milestone.identifier} is reopened (--note).`);
      }
    }
    return this.journaled(() => {
      const runs = this.store.runs();
      const run = input.run != null ? runs.get(input.run) : actor === null ? null : runs.liveGoalRunOf(actor, milestone.id);
      if (run !== null && (run.scope.kind !== "milestone" || run.scope.issueId !== milestone.id)) {
        throw new StapleError("validation", `Run ${run.id} is not a goal run over ${milestone.identifier}.`, { runId: run.id });
      }
      if (followUp !== null) {
        if (run === null) {
          throw new StapleError(
            "validation",
            `A follow-up is created by a goal run over ${milestone.identifier}, and ${actor ?? "you"} has none live; file it with \`staple new\` and \`staple milestone add\`.`,
            { identifier: milestone.identifier },
          );
        }
        const child = runs.createGoalChild(run.id, "follow_up", {
          title: followUp.title,
          description: followUp.description ?? null,
          criterion: { position, text },
        });
        evidence.push(child.identifier);
        if (portable) tickets.push({ repositoryId: portable, issueId: child.id, identifier: child.identifier });
      }
      const mark = criterionMarkValue({
        criterion: text,
        verdict: input.verdict,
        evidence,
        tickets,
        revisions,
        note: input.note?.trim() ? input.note.trim() : null,
        markedBy: actor ?? "user",
        runId: run?.id ?? null,
        markedAt: this.journal.mutationAt(),
      });
      // Each mark stored where it reads first, so this one cannot land on a mark judged
      // elsewhere by an old position (`placeMarksBeforeMark`); the moves journal with it.
      const placedFields = placeMarksBeforeMark(this.db, milestone.id, criteria, position);
      writeCriterionMark(this.db, milestone.id, position, mark);
      // A mark is a change to the milestone, and says when, as a date edit does: the row diff
      // carries `updatedAt` with it, so a device hydrating from the log holds the same time.
      this.ensureMeta(milestone.id, mark.markedAt);
      this.store.stmt("UPDATE milestone_meta SET updated_at = ? WHERE issue_id = ?").run(mark.markedAt, milestone.id);
      /**
       * The mark replicates as one field of the milestone (`criterion<n>`, see
       * `criterionMarkField`): a field of an entity the protocol already carries, so no new
       * entity and no protocol change. The run it names is this machine's; the id travels as
       * a label and is never looked up elsewhere.
       */
      this.journal.record({
        entity: "milestone",
        entityId: milestone.id,
        verb: "update",
        payload: { ...placedFields, [criterionMarkField(position)]: mark },
        actor: actor ?? null,
      });
      // The event names no issue: it is this device's note of the judgement, never transported.
      insertEvent(this.db, {
        kind: "milestone_criterion_marked",
        issueId: null,
        actor,
        payload: { milestone: milestone.identifier, position, criterion: text, verdict: input.verdict, evidence, runId: run?.id ?? null },
      });
      return this.view(milestone.id);
    });
  }

  // ---------- writes ----------

  /** `set`: the two dates, and the goal (description, criteria) kept on the issue itself. */
  update(ref: string, patch: MilestoneDatePatch, actor: string | null, internal: PlanInternal = {}): MilestoneView {
    this.assertKindConfigured();
    const goalPatch = patch.description !== undefined || patch.acceptanceCriteria !== undefined;
    if (patch.targetDate === undefined && patch.startDate === undefined && !goalPatch) {
      throw new StapleError(
        "validation",
        "update requires targetDate, startDate (null clears one), description (null clears it) or acceptanceCriteria (empty clears them).",
      );
    }
    const milestone = this.requireMilestone(ref);
    // A horizon's dates are the person's, set from the plan (design/plan.md, "Who steers").
    // So is its goal: what agents work it toward is the person's, set with its run setting.
    if (!internal.plan && (patch.targetDate !== undefined || patch.startDate !== undefined || goalPatch) && this.store.isHorizon(milestone.id)) {
      throw steeringRefusal("horizons", milestone.identifier);
    }
    return this.journaled(() => {
      this.applyUpdate(milestone, patch, goalPatch, actor);
      return this.view(milestone.id);
    });
  }

  /** `update`'s write, for a caller that reads the view once after several writes (`create`). */
  private applyUpdate(milestone: Issue, patch: MilestoneDatePatch, goalPatch: boolean, actor: string | null): void {
    /**
     * The goal lives on the issue: description and criteria are the issue's own fields,
     * edited through `updateIssue` so they journal and replicate as any issue edit does.
     * Criteria are trimmed and emptied of blanks, as `staple new --criteria` splits them.
     */
    if (goalPatch) {
      this.store.updateIssue(
        milestone.id,
        {
          ...(patch.description !== undefined ? { description: patch.description?.trim() ? patch.description.trim() : null } : {}),
          ...(patch.acceptanceCriteria !== undefined ? { acceptanceCriteria: cleanCriteria(patch.acceptanceCriteria) } : {}),
        },
        actor,
        undefined,
        // A horizon's goal reaches here only from the plan (checked above); a milestone's is its own.
        { plan: true },
      );
    }
    if (patch.targetDate === undefined && patch.startDate === undefined) return;
    const meta = this.meta(milestone.id);
    const previous = { targetDate: meta?.target_date ?? null, startDate: meta?.start_date ?? null };
    const next = {
      targetDate:
        patch.targetDate === undefined
          ? previous.targetDate
          : patch.targetDate === null
            ? null
            : parseMilestoneDate(patch.targetDate),
      startDate:
        patch.startDate === undefined
          ? previous.startDate
          : patch.startDate === null
            ? null
            : parseMilestoneDate(patch.startDate),
    };
    assertMilestoneDates(next);
    const now = nowIso();
    this.ensureMeta(milestone.id, now);
    this.store.stmt("UPDATE milestone_meta SET target_date = ?, start_date = ?, updated_at = ? WHERE issue_id = ?")
      .run(next.targetDate, next.startDate, now, milestone.id);
    this.emit("milestone_updated", milestone.id, actor, { ...next, previous });
    this.journal.record({
      entity: "milestone",
      entityId: milestone.id,
      verb: "update",
      payload: { targetDate: next.targetDate, startDate: next.startDate },
      actor: actor ?? null,
    });
  }

  editCheckpoint(ref: string, input: unknown, actor: string | null): MilestoneView {
    this.assertKindConfigured();
    this.store.assertLabFlag("coordination");
    if (actor !== null && (typeof actor !== "string" || !actor.trim())) throw new StapleError("validation", "Supply a valid actor name.");
    const request = checkpointEdit(input);
    const milestone = this.requireMilestone(ref);
    return this.journaled(() => {
      this.assertBase(milestone, request.baseRevision);
      const at = this.journal.mutationAt();
      const checkpointLinks = editedCheckpoints(this.store, milestone, request, actor ?? "user", at);
      if (checkpointLinks) {
        const payload = { checkpointLinks };
        writeMilestoneCoordination(this.db, milestone.id, payload);
        const revision = this.bumpRevision(milestone.id, at);
        this.emit("milestone_checkpoint_links_changed", milestone.id, actor, { action: request.action, revision });
        this.journal.record({ entity: "milestone", entityId: milestone.id, verb: "update", payload, actor });
      }
      return this.view(milestone.id);
    });
  }

  editStream(milestoneRef: string, input: unknown, actor: string | null): MilestoneView {
    this.assertKindConfigured();
    this.store.assertLabFlag("coordination");
    if (actor !== null && (typeof actor !== "string" || !actor.trim())) throw new StapleError("validation", "Supply a valid actor name.");
    const request = parseStreamEdit(input);
    const milestone = this.requireMilestone(milestoneRef);
    return this.journaled(() => {
      this.assertBase(milestone, request.baseRevision);
      this.applyStream(milestone.id, request, actor);
      return this.view(milestone.id);
    });
  }

  private applyStream(id: string, request: ReturnType<typeof parseStreamEdit>, actor: string | null,
    picked?: ReturnType<typeof foreignTicket>) {
    const members = this.streamMembers(id);
    const streams = editedStreams(this.store, id, members, request, picked);
    if (!streams) return;
    this.saveStreams(id, withStreamMatches(this.store, id, members, streams), actor);
    const revision = this.bumpRevision(id, nowIso());
    this.emit("milestone_streams_changed", id, actor, { action: request.action, revision });
  }

  streamMembers(id: string) {
    return this.viewRows(id).map(row => ({ issueId: row.issue_id, identifier: row.identifier, rank: row.rank }));
  }

  private saveStreams(id: string, streams: ReturnType<typeof milestoneStreams>, actor: string | null) {
    const payload = { streams };
    writeMilestoneCoordination(this.db, id, payload);
    this.journal.record({ entity: "milestone", entityId: id, verb: "update", payload, actor });
  }

  /** Cleanup accompanies the list that changed. It is never an independent
   * replacement of stream names and ranks that could compete with a rename. */
  private streamContext(id: string, field: "members" | "refs") {
    const rules = milestoneStreams(this.db, id);
    if (!rules.length) return {};
    const streamContext = withStreamMatches(this.store, id, this.streamMembers(id), rules);
    reconcileStoredStreams(this.db, id, { [field]: true, streamContext });
    return { streamContext };
  }

  /** A foreign number always denotes a reference. Local membership remains the default. */
  private isReference(ref: string, explicit?: boolean): boolean {
    if (typeof ref !== "string" || !ref.trim()) throw new StapleError("validation", "Supply a ticket reference.");
    const prefix = ticketPrefix(ref);
    return explicit === true || (prefix !== undefined && prefix !== this.store.prefix);
  }

  /** The picker adds references only. Recheck each displayed number under the
   * owner's write lock and roll back the entire selection on a stale pick. */
  addReferences(ref: string, input: unknown, base: number | undefined, actor: string | null) {
    this.assertKindConfigured();
    this.store.assertLabFlag("coordination");
    const picks = referencePicks.safeParse(input);
    if (!picks.success || base === undefined) throw new StapleError("validation", "Choose 1 to 100 tickets and supply the milestone revision.");
    const milestone = this.requireMilestone(ref);
    return this.journaled(() => {
      this.assertBase(milestone, base);
      for (const pick of picks.data) {
        const candidate = referenceCandidate(this.store, pick.ref);
        if (!candidate || candidate.issue.id !== pick.issueId) {
          throw new StapleError("conflict", `${pick.ref} has changed. Choose the ticket again.`);
        }
        // A foreign workspace can change during our transaction. Use the
        // same verified identity for the reference and the optional stream.
        const { id: issueId, identifier, kind } = candidate.issue;
        const picked = { repositoryId: candidate.repositoryId, issueId, identifier, kind };
        this.changeReference(milestone, pick.ref, "add", {}, actor, picked);
        if (pick.stream) this.applyStream(milestone.id, {
          action: "add", epic: pick.ref, name: pick.stream,
        }, actor, picked);
      }
      return this.view(milestone.id);
    });
  }

  private changeReference(
    milestone: Issue,
    ref: string,
    change: "add" | "remove",
    options: MemberPosition & { baseRevision?: number; note?: string | null },
    actor: string | null,
    picked?: ReturnType<typeof foreignTicket>,
  ): boolean {
    this.store.assertLabFlag("coordination");
    if (actor !== null && (typeof actor !== "string" || !actor.trim())) throw new StapleError("validation", "Supply a valid actor name.");
    if (options.note != null && typeof options.note !== "string") throw new StapleError("validation", "The reference note must be text.");
    if (hasPosition(options)) throw new StapleError("validation", "Member positions do not apply to milestone references.");
    const rows = milestoneReferences(this.db, milestone.id);
    ref = ref.trim();
    const prefix = ticketPrefix(ref);
    // A saved UUID also lets the owner remove a reference while offline.
    const saved = change === "remove" ? rows.filter((row) => row.issueId === ref) : [];
    if (saved.length > 1) throw new StapleError("conflict", "Several workspaces use this ticket ID. Specify its workspace-prefixed number.");
    const target = picked ?? saved[0] ?? (prefix && prefix !== this.store.prefix ? foreignTicket(prefix, ref, change) : this.localReference(ref));
    const { repositoryId, issueId, identifier } = target;
    const present = rows.some((row) => row.repositoryId === repositoryId && row.issueId === issueId);
    if (change === "add" && present) return true;
    this.assertBase(milestone, options.baseRevision);
    const now = nowIso();
    if (change === "add") {
      if ("kind" in target && (target.kind === MILESTONE_KIND || target.kind === "idea")) {
        throw new StapleError("validation", "Reference a task or epic, not a milestone or idea.");
      }
      if (repositoryId === readStoredRepositoryId(this.db) && this.membershipOf(issueId)?.milestone_id === milestone.id) {
        throw new StapleError("validation", `${identifier} is already a member of ${milestone.identifier}.`);
      }
      const rank = rankBetween(rows.at(-1)?.rank ?? null, null);
      if (!Number.isSafeInteger(rank)) throw new StapleError("validation", "No space left to rank this reference.");
      this.store.stmt(`INSERT INTO milestone_refs
        (milestone_id, repository_id, issue_id, identifier, rank, added_by, added_at, note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(milestone.id, repositoryId, issueId, identifier, rank, actor ?? "user", now, options.note ?? null);
    } else {
      if (!present) throw new StapleError("not_found", `${identifier} is not referenced by ${milestone.identifier}.`);
      this.store.stmt("DELETE FROM milestone_refs WHERE milestone_id = ? AND repository_id = ? AND issue_id = ?")
        .run(milestone.id, repositoryId, issueId);
    }
    const revision = this.bumpRevision(milestone.id, now);
    this.emit(change === "add" ? "milestone_reference_added" : "milestone_reference_removed",
      milestone.id, actor, { repositoryId, issueId, identifier, revision });
    this.journal.record({ entity: "milestone", entityId: milestone.id, verb: "update",
      payload: { refs: milestoneReferences(this.db, milestone.id), ...this.streamContext(milestone.id, "refs") }, actor });
    return false;
  }

  private localReference(ref: string) {
    const repositoryId = readStoredRepositoryId(this.db);
    if (!repositoryId) throw new StapleError("validation", "Run staple init to give this workspace a repository identity.");
    const issue = this.store.writeTarget(ref);
    return { repositoryId, issueId: issue.id, identifier: issue.identifier, kind: issue.kind };
  }

  /**
   * Add a member at a position (or append). A present member with no position
   * is an idempotent replay — `replayed: true`, no event; with a position it is
   * a move. Both directions of the guard live in `assertMembershipAllowed`.
   */
  addMember(
    milestoneRef: string,
    ref: string,
    options: MemberPosition & { baseRevision?: number; note?: string | null; reference?: boolean } = {},
    actor: string | null,
  ): MilestoneView & { replayed: boolean } {
    this.assertKindConfigured();
    const milestone = this.requireMilestone(milestoneRef);
    return this.journaled(() => {
      const replayed = this.isReference(ref, options.reference)
        ? this.changeReference(milestone, ref, "add", options, actor)
        : this.applyAddMember(milestone, this.requireIssue(ref), options, actor);
      return { ...this.view(milestone.id), replayed };
    });
  }

  /** `addMember`'s write, answering whether it was an idempotent replay; the caller reads the view. */
  private applyAddMember(
    milestone: Issue,
    member: Issue,
    options: MemberPosition & { baseRevision?: number; note?: string | null },
    actor: string | null,
  ): boolean {
    const current = this.membershipOf(member.id);
    const currentMilestone =
      current === undefined
        ? null
        : { id: current.milestone_id, identifier: this.store.getIssue(current.milestone_id).identifier };
    assertMembershipAllowed(milestone, member, currentMilestone);
    if (this.store.isPlanIssue(member.kind)) throw planKindRefusal(member, "added to a milestone");
    if (current !== undefined && !hasPosition(options)) return true;
    this.assertBase(milestone, options.baseRevision);
    if (current !== undefined) {
      this.moveWithin(milestone, member, current, options, actor);
      return false;
    }
    const now = nowIso();
    const rank = this.rankFor(milestone, options);
    const reportInstructions = trackInstructionMoves(this.store, [member.id], actor);
    this.insertMember(milestone.id, member.id, rank, { addedBy: actor ?? "user", addedAt: now, note: options.note ?? null });
    const revision = this.bumpRevision(milestone.id, now);
    const position = this.positionOf(milestone.id, member.id);
    this.emit("milestone_member_added", milestone.id, actor, {
      identifier: member.identifier,
      rank,
      position,
      revision,
    });
    this.emit("milestone_joined", member.id, actor, { milestone: milestone.identifier, revision });
    reportInstructions();
    // Declared only on the write path: the idempotent replay above returns
    // before reaching here, so a repeated add mints no second operation.
    this.recordMembership(milestone.id, actor ?? null);
    // A member reports upward like a child, so joining can move the milestone's status.
    this.store.rederiveMilestones([milestone.id], member.identifier, actor ?? null);
    return false;
  }

  /** Move a row inside one milestone: delete, re-rank, re-insert with its original attribution. */
  private moveWithin(
    milestone: Issue,
    member: Issue,
    current: MemberRow,
    position: MemberPosition,
    actor: string | null,
  ): void {
    const fromPosition = this.positionOf(milestone.id, member.id);
    this.deleteMember(member.id);
    const rank = this.rankFor(milestone, position);
    this.insertMember(milestone.id, member.id, rank, {
      addedBy: current.added_by,
      addedAt: current.added_at,
      note: current.note,
    });
    const revision = this.bumpRevision(milestone.id, nowIso());
    const toPosition = this.positionOf(milestone.id, member.id);
    this.recordMembership(milestone.id, actor ?? null);
    this.emit("milestone_member_moved", milestone.id, actor, {
      identifier: member.identifier,
      fromPosition,
      toPosition,
      rank,
      revision,
    });
  }

  /** Remove a member; the others keep their ranks (sparse, so no renumber). `not_found` for a non-member. */
  removeMember(
    milestoneRef: string,
    ref: string,
    options: { baseRevision?: number; reference?: boolean } = {},
    actor: string | null,
  ): MilestoneView {
    this.assertKindConfigured();
    const milestone = this.requireMilestone(milestoneRef);
    return this.journaled(() => {
      if (this.isReference(ref, options.reference)) {
        this.changeReference(milestone, ref, "remove", options, actor);
        return this.view(milestone.id);
      }
      // A voided one too: added on another device while this one voided it, its row is a leftover.
      const member = this.requireIssue(ref, true, { voided: true });
      const current = this.membershipOf(member.id);
      if (current === undefined || current.milestone_id !== milestone.id) {
        throw new StapleError("not_found", `${member.identifier} is not a member of ${milestone.identifier}.`, {
          identifier: member.identifier,
          milestone: milestone.identifier,
        });
      }
      this.assertBase(milestone, options.baseRevision);
      const position = this.positionOf(milestone.id, member.id);
      const reportInstructions = trackInstructionMoves(this.store, [member.id], actor);
      this.deleteMember(member.id);
      const revision = this.bumpRevision(milestone.id, nowIso());
      this.emit("milestone_member_removed", milestone.id, actor, { identifier: member.identifier, position, revision });
      this.emit("milestone_left", member.id, actor, { milestone: milestone.identifier, revision });
      reportInstructions();
      this.recordMembership(milestone.id, actor ?? null);
      this.store.rederiveMilestones([milestone.id], member.identifier, actor ?? null);
      return this.view(milestone.id);
    });
  }

  // ---------- a voided ticket leaves its milestones (`void-store.ts`) ----------

  /**
   * What the milestones hold of these issues: each one's membership and where it stood in it, the
   * references by portable identity a milestone here holds to it, and the criterion marks that
   * cite it. What a void keeps, so {@link putBack} can return it. Reads only.
   */
  holdingsOf(ids: ReadonlySet<string>): Map<string, MilestoneHoldings> {
    const out = new Map<string, MilestoneHoldings>();
    const of = (id: string): MilestoneHoldings => {
      let held = out.get(id);
      if (!held) out.set(id, (held = {}));
      return held;
    };
    const list = JSON.stringify([...ids]);
    const homes = this.store.stmt("SELECT DISTINCT milestone_id AS id FROM milestone_members WHERE issue_id IN (SELECT value FROM json_each(?))")
      .all(list) as Array<{ id: string }>;
    for (const { id } of homes) {
      for (const [issueId, place] of listPlaces(this.memberRows(id), ids)) of(issueId).member = { milestone: id, ...place };
    }
    const refs = this.store.stmt(`SELECT milestone_id AS milestone, issue_id AS issueId, added_by AS "by", added_at AS at, note FROM milestone_refs
        WHERE issue_id IN (SELECT value FROM json_each(?)) AND repository_id = ? ORDER BY milestone_id, rank`)
      .all(list, readStoredRepositoryId(this.db) ?? "") as Array<{ milestone: string; issueId: string; by: string; at: string; note: string | null }>;
    for (const { issueId, ...reference } of refs) (of(issueId).references ??= []).push(reference);
    for (const { id: milestone } of this.store.stmt("SELECT DISTINCT milestone_id AS id FROM milestone_criterion_marks ORDER BY milestone_id").all() as Array<{ id: string }>) {
      for (const mark of heldMarks(this.db, milestone).values()) {
        const cited = this.citedIn(mark);
        for (const issueId of new Set(cited.values())) {
          if (!ids.has(issueId)) continue;
          const values = [...cited].filter(([, id]) => id === issueId).map(([value]) => value);
          (of(issueId).evidence ??= []).push({ milestone, mark, values });
        }
      }
    }
    return out;
  }

  /** The issues of this workspace a mark's evidence names, by the evidence that names each: a ticket, or a document or a file on one. */
  private citedIn(mark: CriterionMarkValue): Map<string, string> {
    const own = readStoredRepositoryId(this.db);
    const cited = new Map<string, string>();
    for (const value of mark.evidence) {
      const parsed = parseEvidence(value, !!mark.tickets);
      if (parsed.kind === "attachment") {
        const file = this.store.stmt("SELECT issue_id AS id FROM attachments WHERE id = ?").get(parsed.target!) as { id: string } | undefined;
        if (file) cited.set(value, file.id);
      }
      if (parsed.ref === null) continue;
      const portable = mark.tickets?.find((ticket) => ticket.identifier === parsed.ref);
      const id = portable ? (portable.repositoryId === own ? portable.issueId : null) : (this.evidenceIssue(parsed.ref, { voided: true })?.id ?? null);
      if (id !== null) cited.set(value, id);
    }
    return cited;
  }

  /** Write a milestone's marks and say so once: what `markCriterion` journals, without a new judgement. */
  private saveMarks(milestoneId: string, fields: Record<string, CriterionMarkValue | null>, actor: string | null): void {
    const now = this.journal.mutationAt();
    for (const [field, mark] of Object.entries(fields)) writeCriterionMark(this.db, milestoneId, criterionMarkPosition(field)!, mark);
    this.ensureMeta(milestoneId, now);
    this.store.stmt("UPDATE milestone_meta SET updated_at = ? WHERE issue_id = ?").run(now, milestoneId);
    this.journal.record({ entity: "milestone", entityId: milestoneId, verb: "update", payload: fields, actor });
  }

  private saveReferences(milestoneId: string, actor: string | null): void {
    this.bumpRevision(milestoneId, this.journal.mutationAt());
    this.journal.record({ entity: "milestone", entityId: milestoneId, verb: "update",
      payload: { refs: milestoneReferences(this.db, milestoneId), ...this.streamContext(milestoneId, "refs") }, actor });
  }

  /**
   * Take voided issues out of every milestone: their memberships, the references to them, and the
   * evidence that cites them. A criterion marked met that cites nothing else is unmarked: nothing
   * is left to show it is met.
   */
  withdraw(held: ReadonlyMap<string, MilestoneHoldings>, actor: string | null): void {
    const left = new Set<string>();
    const unreferenced = new Set<string>();
    const cited = new Map<string, Set<string>>();
    for (const [issueId, holdings] of held) {
      if (holdings.member) {
        const milestone = holdings.member.milestone;
        const position = this.positionOf(milestone, issueId);
        this.deleteMember(issueId);
        const revision = this.bumpRevision(milestone, this.journal.mutationAt());
        this.emit("milestone_member_removed", milestone, actor, { identifier: this.store.getIssue(issueId).identifier, position, revision, reason: "voided" });
        left.add(milestone);
      }
      for (const reference of holdings.references ?? []) {
        this.store.stmt("DELETE FROM milestone_refs WHERE milestone_id = ? AND repository_id = ? AND issue_id = ?")
          .run(reference.milestone, readStoredRepositoryId(this.db) ?? "", issueId);
        unreferenced.add(reference.milestone);
      }
      for (const { milestone, values } of holdings.evidence ?? []) {
        const gone = cited.get(milestone) ?? new Set<string>();
        for (const value of values) gone.add(value);
        cited.set(milestone, gone);
      }
    }
    for (const milestone of left) this.recordMembership(milestone, actor);
    for (const milestone of unreferenced) this.saveReferences(milestone, actor);
    for (const [milestone, gone] of cited) {
      const fields: Record<string, CriterionMarkValue | null> = {};
      for (const [position, mark] of heldMarks(this.db, milestone)) {
        if (!mark.evidence.some((value) => gone.has(value))) continue;
        const kept = citing(mark, mark.evidence.filter((value) => !gone.has(value)));
        fields[criterionMarkField(position)] = kept.verdict === "met" && kept.evidence.length === 0 ? null : kept;
      }
      this.saveMarks(milestone, fields, actor);
    }
    if (left.size > 0) this.store.rederiveMilestones([...left], "void", actor);
  }

  /** Return what {@link withdraw} took of one issue. Answers what could not go back, each as a sentence. */
  putBack(issueId: string, holdings: MilestoneHoldings, actor: string | null): string[] {
    const lost: string[] = [];
    const issueRow = (id: string) => this.store.issuesById([id]).get(id) ?? null;
    const milestoneRow = (id: string) => {
      const row = issueRow(id);
      return row?.kind === MILESTONE_KIND ? row : null;
    };
    const { member } = holdings;
    if (member) {
      const milestone = milestoneRow(member.milestone);
      if (milestone === null) lost.push("its milestone is gone");
      else if (this.membershipOf(issueId) === undefined) {
        const position = positionBeside(member, new Set(this.memberRows(milestone.id).map((row) => row.issue_id)));
        this.insertMember(milestone.id, issueId, this.rankFor(milestone, position ?? {}), { addedBy: member.by, addedAt: member.at, note: member.note });
        const revision = this.bumpRevision(milestone.id, this.journal.mutationAt());
        this.emit("milestone_member_added", milestone.id, actor, { identifier: this.store.getIssue(issueId).identifier, position: this.positionOf(milestone.id, issueId), revision });
        this.recordMembership(milestone.id, actor);
        this.store.rederiveMilestones([milestone.id], this.store.getIssue(issueId).identifier, actor);
      }
    }
    const own = readStoredRepositoryId(this.db);
    for (const reference of holdings.references ?? []) {
      const milestone = milestoneRow(reference.milestone);
      if (milestone === null || own === null) {
        lost.push("a milestone that referenced it is gone");
        continue;
      }
      const rank = rankBetween(milestoneReferences(this.db, milestone.id).at(-1)?.rank ?? null, null);
      this.store.stmt(`INSERT OR IGNORE INTO milestone_refs (milestone_id, repository_id, issue_id, identifier, rank, added_by, added_at, note)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(milestone.id, own, issueId, this.store.getIssue(issueId).identifier, rank, reference.by, reference.at, reference.note);
      this.saveReferences(milestone.id, actor);
    }
    for (const { milestone: milestoneId, mark, values } of holdings.evidence ?? []) {
      const milestone = issueRow(milestoneId);
      const words = JSON.stringify(mark.criterion);
      if (milestone === null) {
        lost.push(`the milestone whose criterion ${words} it was evidence for is gone`);
        continue;
      }
      const marks = heldMarks(this.db, milestoneId);
      // The mark it left, wherever an edit of the criteria has moved it since.
      const same = [...marks].find(([, held]) => held.criterion === mark.criterion && held.markedAt === mark.markedAt && held.markedBy === mark.markedBy);
      const open = (milestone.acceptanceCriteria ?? []).findIndex((text, index) => text === mark.criterion && !marks.has(index + 1)) + 1;
      if (same === undefined && open === 0) {
        lost.push(`${milestone.identifier}'s criterion ${words} was marked again or changed, so it is not its evidence any more`);
        continue;
      }
      // Whatever else the mark cited that is still voided comes back with that record.
      const cited = this.citedIn(mark);
      const voided = this.store.issuesById([...new Set(cited.values())]);
      const kept = same?.[1] ?? citing(mark, mark.evidence.filter((value) => !voided.get(cited.get(value) ?? "")?.voided));
      const evidence = [...new Set([...mark.evidence.filter((value) => values.includes(value) || kept.evidence.includes(value)), ...kept.evidence])];
      const tickets = [...new Map([...(mark.tickets ?? []), ...(kept.tickets ?? [])].map((ticket) => [ticket.identifier, ticket])).values()];
      const back = citing({ ...mark, tickets }, evidence);
      this.saveMarks(milestoneId, { [criterionMarkField(same?.[0] ?? open)]: back }, actor);
    }
    return lost;
  }

  /**
   * Move a member within its milestone (`before`/`after`/`at`) or to another one
   * (`to`, optionally positioned). The base revision is checked against the
   * milestone whose order the caller is editing: the destination for `to`, the
   * member's own milestone otherwise.
   */
  moveMember(
    ref: string,
    options: MemberPosition & { to?: string; baseRevision?: number } = {},
    actor: string | null,
  ): MilestoneView {
    this.assertKindConfigured();
    const member = this.requireIssue(ref);
    const target = options.to === undefined ? null : this.requireMilestone(options.to);
    if (target === null && !hasPosition(options)) {
      throw new StapleError("validation", `mv ${member.identifier} needs one of --before, --after, --at or --to.`);
    }
    return this.journaled(() => {
      const current = this.membershipOf(member.id);
      if (current === undefined) {
        throw new StapleError("not_found", `${member.identifier} is not a member of any milestone.`, {
          identifier: member.identifier,
        });
      }
      const from = this.store.writeTarget(current.milestone_id);
      if (target === null || target.id === from.id) {
        if (!hasPosition(options)) return this.view(from.id);
        this.assertBase(from, options.baseRevision);
        this.moveWithin(from, member, current, options, actor);
        return this.view(from.id);
      }
      assertMembershipAllowed(target, member, null);
      this.assertBase(target, options.baseRevision);
      const now = nowIso();
      const fromPosition = this.positionOf(from.id, member.id);
      const reportInstructions = trackInstructionMoves(this.store, [member.id], actor);
      this.deleteMember(member.id);
      const fromRevision = this.bumpRevision(from.id, now);
      this.emit("milestone_member_removed", from.id, actor, {
        identifier: member.identifier,
        position: fromPosition,
        movedTo: target.identifier,
        revision: fromRevision,
      });
      const rank = this.rankFor(target, options);
      this.insertMember(target.id, member.id, rank, { addedBy: actor ?? "user", addedAt: now, note: current.note });
      const revision = this.bumpRevision(target.id, now);
      const toPosition = this.positionOf(target.id, member.id);
      this.emit("milestone_member_moved", target.id, actor, {
        identifier: member.identifier,
        from: from.identifier,
        to: target.identifier,
        fromPosition,
        toPosition,
        rank,
        revision,
      });
      this.emit("milestone_left", member.id, actor, { milestone: from.identifier, revision: fromRevision });
      this.emit("milestone_joined", member.id, actor, { milestone: target.identifier, revision });
      reportInstructions();
      // Two milestones changed, so two operations: the source lost a member and
      // the destination gained one, and a receiver that saw only the second
      // would show the member in both places.
      this.recordMembership(from.id, actor ?? null);
      this.recordMembership(target.id, actor ?? null);
      this.store.rederiveMilestones([from.id, target.id], member.identifier, actor ?? null);
      return this.view(target.id);
    });
  }

  /** Bulk reorder: the whole membership, as a permutation, atomically, one revision bump, one event. */
  reorderMembers(
    milestoneRef: string,
    refs: readonly string[],
    options: { baseRevision?: number } = {},
    actor: string | null,
  ): MilestoneView {
    this.assertKindConfigured();
    const milestone = this.requireMilestone(milestoneRef);
    return this.journaled(() => {
      const rows = this.memberRows(milestone.id);
      const given = refs.map((ref) => this.requireIssue(ref, true, { voided: true }));
      const configured = new Set(rows.map((row) => row.issue_id));
      const seen = new Set<string>();
      for (const issue of given) {
        if (!configured.has(issue.id)) {
          throw new StapleError("validation", `${issue.identifier} is not a member of ${milestone.identifier}.`, {
            identifier: issue.identifier,
            milestone: milestone.identifier,
          });
        }
        if (seen.has(issue.id)) {
          throw new StapleError("validation", `${issue.identifier} is listed twice.`, { identifier: issue.identifier });
        }
        seen.add(issue.id);
      }
      const missing = rows.filter((row) => row.hidden === 0 && !seen.has(row.issue_id)).map((row) => row.identifier);
      if (missing.length > 0) {
        throw new StapleError(
          "validation",
          `reorder needs every member of ${milestone.identifier}, in the new order; missing ${missing.join(", ")}.`,
          { milestone: milestone.identifier, missing },
        );
      }
      this.assertBase(milestone, options.baseRevision);
      // A voided member is in no view a caller read, so it is not asked for: it stays, last.
      this.renumber(milestone.id, [
        ...given.map((issue) => issue.id),
        ...rows.filter((row) => !seen.has(row.issue_id)).map((row) => row.issue_id),
      ]);
      const revision = this.bumpRevision(milestone.id, nowIso());
      this.emit("milestone_members_reordered", milestone.id, actor, {
        order: given.map((issue) => issue.identifier),
        revision,
      });
      this.recordMembership(milestone.id, actor ?? null);
      return this.view(milestone.id);
    });
  }

  /**
   * Create a milestone, optionally from an epic: the epic becomes the ONE
   * member and its children come along by descent, so re-parenting is
   * impossible by construction. `preview` validates everything and writes
   * nothing, returning the exact plan the commit will make.
   */
  create(
    input: CreateMilestoneInput & { preview?: boolean },
    actor: string | null,
  ): MilestoneCreatePreview | MilestoneCreateResult {
    this.assertKindConfigured();
    const targetDate = input.targetDate == null ? null : parseMilestoneDate(input.targetDate);
    const startDate = input.startDate == null ? null : parseMilestoneDate(input.startDate);
    assertMilestoneDates({ startDate, targetDate });

    const epic = input.fromEpic == null ? null : this.requireIssue(input.fromEpic);
    if (epic !== null) {
      const current = this.membershipOf(epic.id);
      assertMembershipAllowed(
        { id: "", identifier: input.title?.trim() || epic.title, kind: MILESTONE_KIND },
        epic,
        current === undefined
          ? null
          : { id: current.milestone_id, identifier: this.store.getIssue(current.milestone_id).identifier },
      );
    }
    const title = input.title?.trim() || epic?.title;
    if (!title) throw new StapleError("validation", "A milestone needs a title, or --from-epic to take the epic's.");
    const members = epic === null ? [] : [{ identifier: epic.identifier, position: 1 }];

    if (input.preview === true) {
      return { preview: true, milestone: { title, targetDate, startDate }, members, hierarchyChanges: [] };
    }

    /**
     * Three writes, now ONE transaction.
     *
     * They used to be three, and the comment that stood here said why:
     * "createIssue owns its own transaction, which is why they are not one." So
     * a crash between them left a milestone issue with no dates and no member —
     * a milestone in name only, which every read path then had to tolerate. The
     * reason was `tx`'s non-re-entrancy, and `tx` nests now, so the reason is
     * gone and the hole closes without restructuring any of the three.
     *
     * The composition also journals correctly by construction: the inner calls
     * join this scope rather than opening their own, so the create, the dates
     * and the membership are three operations on two entities committed
     * together, not three transactions a receiver could see a prefix of.
     */
    return this.journaled(() => {
      const criteria = cleanCriteria(input.acceptanceCriteria ?? []);
      const issue = this.store.createIssue({
        title,
        description: input.description?.trim() ? input.description.trim() : null,
        kind: MILESTONE_KIND,
        createdBy: actor,
        ...(criteria.length > 0 ? { acceptanceCriteria: criteria } : {}),
      });
      // The writes `update` and `addMember` make, without the view each of them would build:
      // the milestone is read once, below, after both.
      if (targetDate !== null || startDate !== null) this.applyUpdate(issue, { targetDate, startDate }, false, actor);
      if (epic !== null) this.applyAddMember(issue, this.requireIssue(epic.id), {}, actor);
      return { ...this.view(issue.id), preview: false, hierarchyChanges: [] };
    });
  }
}
