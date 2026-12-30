/**
 * The pickup queue in the store — `design/queue.md` (STA-167 R2b, STA-168 R2c).
 *
 * TWO HALVES, in this order and deliberately not mixed.
 *
 * The PLAN (R2b, everything up to `prune`) is an explicit, human-ordered list:
 * the rows a person put in it, in the order they put them. Nothing in it is
 * derived from priority, `created_at` or the configured status order, and
 * nothing in it reads the issue tree — it owns exactly the one table migration
 * 008 added (`queue_entries`) and the plan's `meta.queue_revision`, and it
 * answers exactly two questions: what is in the plan, and in what order.
 *
 * The RESOLVER (R2c, from `effectiveQueue` down) turns that plan into what an
 * AGENT sees: containers expanded to leaf work, the eligibility ladder, the
 * unqueued band. It READS the plan and never writes it, which is why a plan can
 * be reordered without re-deriving anything and why a checkout can change
 * eligibility without touching the plan. `strict` enforcement and the human
 * override live where the claim happens — `store.checkoutIssue` — and call in
 * here for the order.
 *
 * The rank encoding is the one `milestones.ts` already implements — sparse
 * integers with a step of 1024, a midpoint insert, and a whole-table renumber in
 * the same transaction when a gap is exhausted. It is imported rather than
 * re-derived so the queue and milestone membership can never drift apart.
 *
 * Concurrency is the same shape as milestone membership: every mutation runs in
 * one `BEGIN IMMEDIATE` transaction and bumps `meta.queue_revision`, and a
 * caller that passes a stale `baseRevision` is refused with `revision_conflict`
 * carrying `{ currentRevision }` while the server order stands untouched.
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import { stapleHome } from "../config/home.js";
import { flowRow, personStageWords } from "./ticket-flow.js";
import { queueReviews, SOURCE_REVIEW_ORIGIN_KIND, type SourceReviewMeta } from "./coordination/review-tasks.js";
import { coordinationGuidanceLines, matchSummary } from "./coordination/brief-lines.js";
import { activeDeferrals, firstObservedOverlaps, predictOverlap, predictOverlaps, type OverlapPair } from "./coordination/overlap.js";
import { memoryBook, standingFromMemory } from "./coordination/standing.js";
import { withHub, type PeerReaders } from "./hub-read.js";
import { milestoneGroups } from "./milestone-references.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import type { OverlapPolicy } from "./settings-registry.js";
import { readRegistered } from "./workspace-tickets.js";
import { type AgreementRevoked, type SpeculativeContract, describeCrossBlocker, holdingCrossBlockers, resolveGates } from "./coordination/resolver.js";
import type { DatabaseSync } from "node:sqlite";
import { insertEvent } from "./event-log.js";
import type { Journal } from "./journal.js";
import type { MemberLens } from "./cloud/member-lens.js";
import { compareFollowUps, FOLLOW_UPS_SCOPE, isFollowUpsScope, type FollowUpKey, type FollowUpProximity } from "./follow-ups.js";
import { ticketPrefix } from "./ids.js";
import { type ListPlace, listPlaces, milestoneProgress, milestoneDateBounds, MILESTONE_KIND, nearestMilestone, positionBeside, rankBetween, renumberedRanks } from "./milestones.js";
import { isPlanKind, planKindRefusal } from "./plan.js";
import { WorkspaceStore } from "./store.js";
import { type BuiltinIssueKind, type ClaimActivity, type Issue, MAX_TREE_DEPTH, type StatusCategory, StapleError, nowIso } from "./types.js";
import { hasColumn, standingSql, visibleSql, voidedSql } from "./visibility.js";

/**
 * The kind an `epicPath` names. `epic` is the SEEDED id (`BUILTIN_KIND_SEED`),
 * typed against that vocabulary so a typo fails the build; a workspace whose
 * operator removed it simply reports an empty epic path for every row.
 */
const EPIC_KIND: BuiltinIssueKind = "epic";

interface ReviewRow {
  originKind?: typeof SOURCE_REVIEW_ORIGIN_KIND;
  review?: SourceReviewMeta;
  reviewSummary?: string;
}

function reviewRow(review?: SourceReviewMeta): ReviewRow {
  if (!review) return {};
  const summary = matchSummary(review);
  return { originKind: SOURCE_REVIEW_ORIGIN_KIND, review, reviewSummary: summary ? `a review, ${summary}` : "a review" };
}

/**
 * One row of the plan, as every surface prints it.
 *
 * `issueId` is the entry's real identity — the table references `issues.id` and
 * never the identifier — so a rename, a status change or a re-parent leaves the
 * row exactly where it was. `identifier` is what a human types and is resolved
 * on every read.
 */
export interface QueueEntry extends ReviewRow {
  /** `issues.id`: what the entry actually references, and what survives a rename. */
  issueId: string;
  identifier: string;
  title: string;
  kind: string;
  status: string;
  /** 1-based position in the WHOLE plan, resolved rows included. */
  planPosition: number;
  /** The sparse encoding behind `planPosition`; an implementation detail nobody types. */
  rank: number;
  /** The issue's parent, untouched by being queued. */
  parent: string | null;
  /** `done` or `cancelled`: kept at its rank, hidden by default, pruned on request. */
  resolved: boolean;
  addedBy: string;
  addedAt: string;
  note: string | null;
}

/**
 * What every mutation answers: the CAS base and the WHOLE plan, resolved rows
 * included. A listing hides resolved rows by asking `entries()` without `all`;
 * a mutation reports what the table now holds, so a caller never has to guess
 * whether a row it just touched was filtered out of the reply.
 */
export interface QueuePlan {
  /** `meta.queue_revision` — the `baseRevision` a mutation is checked against. */
  revision: number;
  entries: QueueEntry[];
}

/** Where an entry goes: before/after another entry, at a 1-based position, or (none) appended. */
export interface QueuePosition {
  before?: string;
  after?: string;
  at?: number;
}

interface EntryRow {
  issue_id: string;
  rank: number;
  added_by: string;
  added_at: string;
  note: string | null;
  identifier: string;
  title: string;
  kind: string;
  status: string;
  parent_id: string | null;
  parent_identifier: string | null;
  /** 1 for a voided issue: queued on another device while this one voided it, and shown nowhere. */
  hidden: number;
}

const entrySelect = (db: DatabaseSync): string => `SELECT q.issue_id, q.rank, q.added_by, q.added_at, q.note,
                             i.identifier, i.title, i.kind, i.status, i.parent_id,
                             p.identifier AS parent_identifier, ${voidedSql(db, "i")} AS hidden
                        FROM queue_entries q JOIN issues i ON i.id = q.issue_id
                        LEFT JOIN issues p ON p.id = i.parent_id AND ${visibleSql(db, "p")}`;

/** The `meta` key holding the plan's revision. Absent means 0; see `revision()`. */
const QUEUE_REVISION_KEY = "queue_revision";

/**
 * The entity id the plan replicates under.
 *
 * There is exactly one plan per workspace, so it needs a name rather than an id.
 * A UUID would imply there could be a second.
 */
const QUEUE_PLAN_ENTITY_ID = "@plan";

function hasPosition(position: QueuePosition): boolean {
  return position.before !== undefined || position.after !== undefined || position.at !== undefined;
}

/**
 * THE definition of "inside a scope", shared by the scoped pickup answer and by
 * everything that asks it of one issue ({@link QueueStore.scopeMembership}):
 * what queueing the scope would reach, over the whole tree rather than the open
 * one — every child at any depth, and every member of any milestone met on the
 * way (the scope's own, or a milestone parented under it), with their
 * descendants. The scope is never inside itself.
 */
function insideScope(
  scopeId: string,
  nodes: ReadonlyMap<string, IssueNode>,
  membersOf: ReadonlyMap<string, readonly string[]>,
): (id: string) => boolean {
  // The expansion rule without the "open" filter, so a resolved parent does
  // not hide the open work under it.
  const allChildren = new Map<string, string[]>();
  for (const node of nodes.values()) {
    if (node.parent_id === null) continue;
    const siblings = allChildren.get(node.parent_id) ?? [];
    siblings.push(node.id);
    allChildren.set(node.parent_id, siblings);
  }
  const reached = new Set<string>([scopeId]);
  const pending = [scopeId];
  while (pending.length > 0) {
    const id = pending.pop()!;
    const members = nodes.get(id)?.kind === MILESTONE_KIND ? (membersOf.get(id) ?? []) : [];
    for (const next of [...(allChildren.get(id) ?? []), ...members]) {
      if (reached.has(next)) continue;
      reached.add(next);
      pending.push(next);
    }
  }
  return (id) => id !== scopeId && reached.has(id);
}

export type ScopeProgress = { total: number; done: number; active: number; review: number };

export interface QueueRowCoordination {
  speculative?: Array<Pick<SpeculativeContract, "producerIdentifier" | "producerWorkspace" | "sourceName" | "revisionLabel" | "commitSha">>;
  waitsOnAgreement?: Array<{
    producerIdentifier: string; workspace: string | null; missingWorkspace?: string | null; state: string; reason: string;
  }>;
  agreementRevoked?: AgreementRevoked[];
  overlap?: {
    otherIdentifier: string; otherWorkspace: string; otherAgent: string | null; files: string[];
    predicted: boolean; held: boolean; pairKey: string; otherRepositoryId: string; otherIssueId: string;
  };
  deferred?: { otherIdentifier: string; otherWorkspace: string; files: string[]; by: string; at: string; pairKey: string };
  mayBeBehind?: { sourceName: string; fromLabel: string; draftLabel: string };
  predictionSkipped?: "no_declared_paths_or_branch" | null;
}

export interface PickupFeedback {
  coordination?: {
    reviews?: SourceReviewMeta[];
    speculative?: QueueRowCoordination["speculative"];
    guidanceLines: string[];
    overlapWarnings?: OverlapPair[];
  };
  overlapWarnings?: OverlapPair[];
  predictionSkipped?: "no_declared_paths_or_branch";
}

export function pickupFeedback(ref: string, speculative: QueueRowCoordination["speculative"],
  overlapWarnings: OverlapPair[], predictionSkipped?: QueueRowCoordination["predictionSkipped"], reviews?: SourceReviewMeta[]): PickupFeedback {
  if (!reviews?.length && !speculative?.length && !overlapWarnings.length) return predictionSkipped ? { predictionSkipped } : {};
  const guidanceLines = coordinationGuidanceLines({ ref, speculative, reviews,
    overlaps: overlapWarnings.map(({ other, files }) => ({ otherRef: other.identifier, otherAgent: other.checkoutAgent, files })) });
  const warnings = overlapWarnings.length ? { overlapWarnings } : {};
  return { ...warnings, ...(predictionSkipped ? { predictionSkipped } : {}),
    coordination: { ...(reviews?.length ? { reviews } : {}), ...(speculative?.length ? { speculative } : {}), guidanceLines, ...warnings } };
}

function overlapDetail({ other, files, pairKey }: OverlapPair, predicted: boolean, held: boolean) {
  return { otherIdentifier: other.identifier, otherWorkspace: other.workspace, otherAgent: other.checkoutAgent,
    files, predicted, held, pairKey, otherRepositoryId: other.repositoryId, otherIssueId: other.issueId };
}

export class QueueStore {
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

  /**
   * A queue belongs to ONE workspace file and references only its own issues, so
   * a foreign identifier is refused by name — before any lookup could call it
   * `not_found` — and the refusal says which workspace it belongs to. Other
   * workspaces reach the queue only as blockers, through the hub's cross links.
   */
  private assertLocalRef(ref: string): void {
    const prefix = ticketPrefix(ref);
    if (prefix && prefix !== this.store.prefix) {
      throw new StapleError(
        "validation",
        `${ref.trim().toUpperCase()} belongs to workspace prefix ${prefix}, not ${this.store.slug} (${this.store.prefix}); a queue holds only its own workspace's issues.`,
        { identifier: ref.trim().toUpperCase(), prefix, workspace: this.store.slug },
      );
    }
  }

  /**
   * Every issue a plan write names — the entry, and a `--before`/`--after` neighbour — and
   * refused through a number this device's issue moved off while that one may be meant
   * (`WorkspaceStore.writeTarget`).
   */
  private requireIssue(ref: string, options: { voided?: boolean } = {}): Issue {
    this.assertLocalRef(ref);
    return this.store.writeTarget(ref, options);
  }

  // ---------- revision ----------

  /**
   * The revision the plan is currently at.
   *
   * ABSENT means `0`, which is why nothing writes the row until the plan is
   * actually mutated: a freshly initialised workspace keeps exactly the three
   * `meta` keys `characterize-layout.test.ts` pins, and migration 008 seeds
   * nothing.
   */
  revision(): number {
    const row = this.store.stmt("SELECT value FROM meta WHERE key = ?").get(QUEUE_REVISION_KEY) as
      | { value: string }
      | undefined;
    const value = Number(row?.value ?? 0);
    return Number.isFinite(value) ? value : 0;
  }

  /** Every mutation bumps it exactly once, including a renumber. */
  private bumpRevision(): number {
    this.store.stmt(`INSERT INTO meta (key, value) VALUES (?, '1')
         ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(meta.value AS INTEGER) + 1 AS TEXT)`)
      .run(QUEUE_REVISION_KEY);
    return this.revision();
  }

  /** The CAS. Absent base = write blind (the CLI's default); present and stale = refused, order untouched. */
  private assertBase(base: number | undefined): void {
    if (base === undefined) return;
    const current = this.revision();
    if (current !== base) {
      throw new StapleError(
        "revision_conflict",
        `The queue is at revision ${current}, not ${base}. Re-read the queue and retry.`,
        { currentRevision: current },
      );
    }
  }

  // ---------- rows ----------

  /** Every stored entry. A position is counted over the shown ones ({@link entries}). */
  private rows(): readonly EntryRow[] {
    return this.store.inScope("queue.rows", () => this.store.stmt(`${entrySelect(this.db)} ORDER BY q.rank`).all() as unknown as EntryRow[]);
  }

  private entryOf(issueId: string): EntryRow | undefined {
    return this.store.stmt(`${entrySelect(this.db)} WHERE q.issue_id = ?`).get(issueId) as unknown as EntryRow | undefined;
  }

  private positionOf(issueId: string): number {
    return this.rows().filter((row) => row.hidden === 0 || row.issue_id === issueId).findIndex((row) => row.issue_id === issueId) + 1;
  }

  private toEntry(row: EntryRow, index: number, reviews: ReadonlyMap<string, SourceReviewMeta>): QueueEntry {
    const parent = row.parent_identifier;
    return {
      ...reviewRow(reviews.get(row.issue_id)),
      issueId: row.issue_id,
      identifier: row.identifier,
      title: row.title,
      kind: row.kind,
      status: row.status,
      planPosition: index + 1,
      rank: row.rank,
      parent,
      resolved: this.store.isResolvedStatus(row.status),
      addedBy: row.added_by,
      addedAt: row.added_at,
      note: row.note,
    };
  }

  /**
   * The plan, in rank order.
   *
   * A resolved entry is KEPT at its rank and hidden from the default listing
   * (`{ all: true }` shows it), because the plan is also the record of what was
   * planned and because an issue that comes back out of `done` resumes its
   * position with nothing to re-queue. `planPosition` is numbered over the whole
   * plan BEFORE hiding, so hiding a resolved row never renumbers the rows after
   * it — position 3 stays position 3 whether or not position 1 is done. A voided entry has no
   * position at all: it should never have been in the plan.
   */
  entries(options: { all?: boolean } = {}): QueueEntry[] {
    return this.store.readScope(() => {
      const reviews = queueReviews(this.store);
      const all = this.rows().filter((row) => row.hidden === 0).map((row, index) => this.toEntry(row, index, reviews));
      return options.all === true ? all : all.filter((entry) => !entry.resolved);
    });
  }

  private plan(): QueuePlan {
    return { revision: this.revision(), entries: this.entries({ all: true }) };
  }

  // ---------- ranks ----------

  /**
   * Clean ranks for the rows in their current order. Two passes because
   * `UNIQUE (rank)` is checked per statement: writing `1024` onto row one while
   * row two still holds `1024` would collide, so every row first takes a
   * negative placeholder nothing else can hold.
   */
  private renumber(orderedIssueIds: readonly string[]): void {
    const ranks = renumberedRanks(orderedIssueIds.length);
    const write = this.store.stmt("UPDATE queue_entries SET rank = ? WHERE issue_id = ?");
    orderedIssueIds.forEach((issueId, index) => write.run(-(index + 1), issueId));
    orderedIssueIds.forEach((issueId, index) => write.run(ranks[index]!, issueId));
  }

  /** The 0-based insertion index `position` names among `rows`, or the end. */
  private slotIndex(rows: readonly EntryRow[], position: QueuePosition): number {
    const indexOf = (ref: string): number => {
      const target = this.requireIssue(ref, { voided: true });
      const index = rows.findIndex((row) => row.issue_id === target.id);
      if (index < 0) {
        throw new StapleError("not_found", `${target.identifier} is not in the queue.`, {
          identifier: target.identifier,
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
   * The rank for a row slotted at `position`, renumbering the whole table first
   * when the gap there is exhausted. Runs inside the caller's transaction — the
   * renumber and the insert are one atomic write — and the row being placed must
   * not be in the table (a move deletes first).
   */
  private rankFor(position: QueuePosition): number {
    const rows = this.rows();
    const index = this.slotIndex(rows, position);
    const rank = rankBetween(rows[index - 1]?.rank ?? null, rows[index]?.rank ?? null);
    if (rank !== null) return rank;
    this.renumber(rows.map((row) => row.issue_id));
    const clean = renumberedRanks(rows.length);
    return rankBetween(clean[index - 1] ?? null, clean[index] ?? null)!;
  }

  private insert(
    issueId: string,
    rank: number,
    by: { addedBy: string; addedAt: string; note: string | null },
  ): void {
    this.store.stmt(`INSERT INTO queue_entries (issue_id, rank, added_by, added_at, note) VALUES (?, ?, ?, ?, ?)`)
      .run(issueId, rank, by.addedBy, by.addedAt, by.note);
  }

  private remove(issueId: string): void {
    this.store.stmt("DELETE FROM queue_entries WHERE issue_id = ?").run(issueId);
  }

  // ---------- events ----------

  /**
   * One of the four emitters, now delegating to the single writer.
   *
   * None of these is level-triggered, so no explicit dedup key is supplied and
   * `insertEvent` derives one from the enclosing mutation; it used to hardcode
   * `NULL`. `issueId` is null for `queue_reordered`, which is a fact about the
   * plan rather than about any one row — the shape `status_config_changed`
   * uses. None of these moves a status, so none joins
   * `STATUS_MOVING_EVENT_KINDS`.
   */
  private emit(
    kind: string,
    issueId: string | null,
    actor: string | null,
    payload: Record<string, unknown>,
  ): void {
    insertEvent(this.db, { kind, issueId, actor, payload });
  }

  // ---------- journal ----------

  /**
   * Declare a plan change as a whole-order `replace`, on the plan.
   *
   * The plan is ONE ordered collection with `UNIQUE (rank)` scoped to the whole
   * table — table-global, not per-container as `milestone_members` at least is —
   * so it is the worst case in the schema for a per-row merge: two devices each
   * enqueueing offline produce two rows that cannot both land. The order is the
   * only shape of this fact that merges, so the order is what replicates.
   *
   * It is also what the plan MEANS. A human reordering the queue is not making N
   * independent statements about N issues; they are saying "this, then this,
   * then that", and every surface reads it back as one list against one
   * `queue_revision` CAS token.
   */
  private recordPlan(actor: string | null): void {
    const rows = this.store.stmt("SELECT issue_id, added_by, added_at, note FROM queue_entries ORDER BY rank")
      .all() as Array<{ issue_id: string; added_by: string; added_at: string; note: string | null }>;
    this.journal.record({
      entity: "queue",
      entityId: QUEUE_PLAN_ENTITY_ID,
      verb: "replace",
      /**
       * `entries` beside `order`, never inside it: the order is the contested value and
       * is compared whole, so a note written on one device must not make two identical
       * orders disagree. See `entryFor` in `cloud/apply.ts`.
       */
      payload: {
        order: rows.map((row) => row.issue_id),
        entries: Object.fromEntries(
          rows.map((row) => [row.issue_id, { addedBy: row.added_by, addedAt: row.added_at, note: row.note }]),
        ),
      },
      actor,
    });
  }

  // ---------- writes ----------

  /**
   * Put an issue in the plan at a position, or append it.
   *
   * An issue appears at most once (`PRIMARY KEY (issue_id)`), so enqueueing one
   * that is already there is not an error: with no position it is an idempotent
   * replay — `replayed: true`, no event, no revision bump — and with a position
   * it is a move. Containers are allowed on purpose: queueing an epic or a
   * milestone is how a human says "this whole thing next", and the resolver
   * expands it.
   */
  enqueue(
    ref: string,
    options: QueuePosition & { baseRevision?: number; note?: string | null; overrideReason?: string } = {},
    actor: string | null = null,
  ): QueuePlan & { replayed: boolean } {
    const issue = this.requireIssue(ref);
    const overrideReason = options.overrideReason === undefined ? undefined : options.overrideReason.trim();
    if (overrideReason !== undefined && overrideReason.length === 0) {
      throw new StapleError(
        "validation",
        "An override needs a reason. Pass a non-empty reason (CLI `queue add --override -m \"<why>\"`, MCP `override_reason`, HTTP `overrideReason`).",
      );
    }
    // Ideas and horizons are plans above the tracker; nothing queues them (design/plan.md).
    if (this.store.isPlanIssue(issue.kind)) throw planKindRefusal(issue, "queued");
    // A horizon is queued while it holds work; before that there is nothing to queue, and after it shipped nothing is left.
    if (this.store.isHorizon(issue.id)) this.store.plan().assertQueueable(issue.id);
    return this.journaled(() => {
      const current = this.entryOf(issue.id);
      if (current !== undefined && !hasPosition(options)) {
        return { ...this.plan(), replayed: true };
      }
      this.assertBase(options.baseRevision);
      if (current !== undefined) {
        this.moveEntry(issue, current, options, actor);
        return { ...this.plan(), replayed: false };
      }
      // Only a NEW entry is judged: a replay or a move of a queued row adds no work to the plan.
      const unestimated = this.store.getSetting("queue.requireEstimate") === true ? this.unestimatedLeaves(issue.id) : [];
      const steppedOver = unestimated.length > 0;
      if (steppedOver && overrideReason === undefined) {
        throw new StapleError(
          "validation",
          unestimated.length === 1 && unestimated[0] === issue.identifier
            ? `${issue.identifier} has no estimate, and queue.requireEstimate is on. Estimate it first (staple estimate, MCP set_estimate), or ask a person to queue it anyway with an override and a reason.`
            : `${issue.identifier} has open work with no estimate: ${unestimated.join(", ")}. queue.requireEstimate is on; estimate them first (staple estimate, MCP set_estimate), or ask a person to queue it anyway with an override and a reason.`,
          { identifier: issue.identifier, unestimated },
        );
      }
      const rank = this.rankFor(options);
      this.insert(issue.id, rank, {
        addedBy: actor ?? "user",
        addedAt: nowIso(),
        // The reason is the entry's note when none was given, so the plan listing shows why it is there.
        note: options.note ?? (steppedOver ? overrideReason! : null),
      });
      const revision = this.bumpRevision();
      this.emit("queue_enqueued", issue.id, actor, {
        identifier: issue.identifier,
        rank,
        position: this.positionOf(issue.id),
        revision,
      });
      // The audit trail of the override, written only when it stepped over something.
      if (steppedOver) {
        this.emit("queue_estimate_overridden", issue.id, actor, {
          identifier: issue.identifier,
          reason: overrideReason!,
          unestimated,
        });
      }
      // After the replay guard, so re-enqueueing a queued issue with no position
      // returns `replayed: true` above and mints no second operation.
      this.recordPlan(actor ?? null);
      return { ...this.plan(), replayed: false };
    });
  }

  /**
   * The open leaves `issueId` stands for that have no estimate, as identifiers in walk
   * order, for `queue.requireEstimate`. It walks exactly what STEP 1 of `effectiveQueue`
   * expands a queued row to, over the same `nodes()` (no plan records): a leaf (not a
   * milestone, no open child) is itself, a milestone its members then its open children,
   * any other container its open children, depth-first. So the rule judges the rows
   * queueing the issue hands to agents and nothing else; a resolved leaf has nothing left
   * to estimate, and a container's own estimate is not what counts.
   */
  private unestimatedLeaves(issueId: string): string[] {
    // `nodes()` and the estimates in one scan of `issues`.
    const rows = this.store.stmt("SELECT id, identifier, title, kind, status, parent_id, checkout_agent, pickup_hold, assignee, voided_at, estimated_seconds FROM issues")
      .all() as unknown as Array<IssueNode & { estimated_seconds: number | null }>;
    const nodes = new Map<string, IssueNode>();
    const estimates = new Map<string, number | null>();
    for (const { estimated_seconds, ...node } of rows) {
      estimates.set(node.id, estimated_seconds);
      if (!isPlanKind(node.kind)) nodes.set(node.id, node);
    }
    const openChildren = new Map<string, IssueNode[]>();
    for (const node of nodes.values()) {
      if (node.parent_id === null || this.store.isResolvedStatus(node.status)) continue;
      const siblings = openChildren.get(node.parent_id);
      if (siblings) siblings.push(node);
      else openChildren.set(node.parent_id, [node]);
    }
    const membersOf = this.store.milestones().queueSeam().membersOf;
    const seen = new Set<string>();
    const unestimated: string[] = [];
    const walk = (node: IssueNode, depth: number): void => {
      if (seen.has(node.id) || depth > MAX_TREE_DEPTH) return;
      seen.add(node.id);
      const children = openChildren.get(node.id) ?? [];
      if (node.kind === MILESTONE_KIND || children.length > 0) {
        const members = node.kind === MILESTONE_KIND ? (membersOf.get(node.id) ?? []) : [];
        for (const memberId of members) {
          const member = nodes.get(memberId);
          if (member) walk(member, depth + 1);
        }
        for (const child of children) walk(child, depth + 1);
        return;
      }
      // One a person voided is handed to nobody, and takes no estimate.
      if (node.voided_at === null && !this.store.isResolvedStatus(node.status) && (estimates.get(node.id) ?? null) === null) unestimated.push(node.identifier);
    };
    const root = nodes.get(issueId);
    if (root) walk(root, 0);
    return unestimated;
  }

  /**
   * Take an issue out of the plan; the others keep their ranks (sparse, so no renumber). A voided
   * one too: queued on another device while this one voided it, its entry is a leftover.
   */
  dequeue(
    ref: string,
    options: { baseRevision?: number } = {},
    actor: string | null = null,
  ): QueuePlan {
    const issue = this.requireIssue(ref, { voided: true });
    return this.journaled(() => {
      const current = this.entryOf(issue.id);
      if (current === undefined) {
        throw new StapleError("not_found", `${issue.identifier} is not in the queue.`, {
          identifier: issue.identifier,
        });
      }
      this.assertBase(options.baseRevision);
      const position = this.positionOf(issue.id);
      this.remove(issue.id);
      const revision = this.bumpRevision();
      this.emit("queue_dequeued", issue.id, actor, {
        identifier: issue.identifier,
        position,
        reason: "removed",
        revision,
      });
      this.recordPlan(actor ?? null);
      return this.plan();
    });
  }

  /**
   * Where each of these issues stands in the plan: beside which entries, and who put it there.
   * What a void keeps, so a restore can put the entry back ({@link putBack}).
   */
  placesOf(ids: ReadonlySet<string>): Map<string, ListPlace> {
    return listPlaces(this.rows(), ids);
  }

  /** Take these issues out of the plan because they were voided: one write, one revision. */
  withdraw(ids: ReadonlySet<string>, actor: string | null): void {
    const rows = this.rows();
    const leaving = rows.map((row, index) => ({ row, position: index + 1 })).filter(({ row }) => ids.has(row.issue_id));
    if (leaving.length === 0) return;
    for (const { row } of leaving) this.remove(row.issue_id);
    const revision = this.bumpRevision();
    for (const { row, position } of leaving) {
      this.emit("queue_dequeued", row.issue_id, actor, { identifier: row.identifier, position, reason: "voided", revision });
    }
    this.recordPlan(actor);
  }

  /**
   * Put a restored issue back where it stood: after the entry it followed, else before the one it
   * preceded, else at the end. Answers whether that is where it stood: false when it stood beside
   * tickets of which neither is queued now, though others are.
   */
  putBack(issueId: string, place: ListPlace, actor: string | null): boolean {
    if (this.entryOf(issueId) !== undefined) return true;
    const queued = new Set(this.rows().map((row) => row.issue_id));
    const position = positionBeside(place, queued);
    const rank = this.rankFor(position ?? {});
    this.insert(issueId, rank, { addedBy: place.by, addedAt: place.at, note: place.note });
    const revision = this.bumpRevision();
    this.emit("queue_enqueued", issueId, actor, { identifier: this.store.getIssue(issueId).identifier, rank, position: this.positionOf(issueId), revision });
    this.recordPlan(actor);
    return position !== null || queued.size === 0 || (place.after === null && place.before === null);
  }

  /** Move an entry to a new position. `not_found` if it is not in the plan. */
  move(
    ref: string,
    options: QueuePosition & { baseRevision?: number },
    actor: string | null = null,
  ): QueuePlan {
    const issue = this.requireIssue(ref);
    if (!hasPosition(options)) {
      throw new StapleError("validation", `mv ${issue.identifier} needs one of --before, --after or --at.`);
    }
    return this.journaled(() => {
      const current = this.entryOf(issue.id);
      if (current === undefined) {
        throw new StapleError("not_found", `${issue.identifier} is not in the queue.`, {
          identifier: issue.identifier,
        });
      }
      this.assertBase(options.baseRevision);
      this.moveEntry(issue, current, options, actor);
      return this.plan();
    });
  }

  /**
   * Delete, re-rank, re-insert with the entry's ORIGINAL attribution: moving a
   * row does not make the mover its author. Shared by `move` and by an
   * `enqueue` that named a position for an issue already in the plan.
   */
  private moveEntry(
    issue: Issue,
    current: EntryRow,
    position: QueuePosition,
    actor: string | null,
  ): void {
    const fromPosition = this.positionOf(issue.id);
    this.remove(issue.id);
    const rank = this.rankFor(position);
    this.insert(issue.id, rank, {
      addedBy: current.added_by,
      addedAt: current.added_at,
      note: current.note,
    });
    const revision = this.bumpRevision();
    this.emit("queue_moved", issue.id, actor, {
      identifier: issue.identifier,
      fromPosition,
      toPosition: this.positionOf(issue.id),
      rank,
      revision,
    });
    this.recordPlan(actor ?? null);
  }

  /**
   * Bulk reorder: the whole plan, as a permutation, atomically — one
   * transaction, one revision bump, one event. A partial list is refused by
   * name rather than being interpreted, because "the rows you did not mention"
   * has no obviously right answer and a drag-and-drop editor always knows the
   * whole order.
   */
  reorder(
    refs: readonly string[],
    options: { baseRevision?: number } = {},
    actor: string | null = null,
  ): QueuePlan {
    return this.journaled(() => {
      const rows = this.rows();
      const given = refs.map((ref) => this.requireIssue(ref, { voided: true }));
      const queued = new Set(rows.map((row) => row.issue_id));
      const seen = new Set<string>();
      for (const issue of given) {
        if (!queued.has(issue.id)) {
          throw new StapleError("validation", `${issue.identifier} is not in the queue.`, {
            identifier: issue.identifier,
          });
        }
        if (seen.has(issue.id)) {
          throw new StapleError("validation", `${issue.identifier} is listed twice.`, {
            identifier: issue.identifier,
          });
        }
        seen.add(issue.id);
      }
      const missing = rows.filter((row) => row.hidden === 0 && !seen.has(row.issue_id)).map((row) => row.identifier);
      if (missing.length > 0) {
        throw new StapleError(
          "validation",
          `reorder needs every queue entry, in the new order; missing ${missing.join(", ")}.`,
          { missing },
        );
      }
      this.assertBase(options.baseRevision);
      // A voided entry is in no list a caller read, so it is not asked for: it stays, last.
      this.renumber([...given.map((issue) => issue.id), ...rows.filter((row) => !seen.has(row.issue_id)).map((row) => row.issue_id)]);
      const revision = this.bumpRevision();
      this.emit("queue_reordered", null, actor, {
        order: given.map((issue) => issue.identifier),
        revision,
      });
      this.recordPlan(actor ?? null);
      return this.plan();
    });
  }

  /**
   * Drop every resolved entry in one transaction, one `queue_dequeued` per row
   * with `reason: "pruned"`. This is the ONLY thing that removes an entry
   * automatically-looking, and it is still a deliberate human act: until it
   * runs, a reopened issue resumes its position, and after it runs that issue is
   * unqueued and sits in the unqueued band. Pruning an already-clean queue
   * changes nothing and does not bump the revision.
   */
  prune(options: { baseRevision?: number } = {}, actor: string | null = null): QueuePlan {
    return this.journaled(() => {
      const rows = this.rows();
      this.assertBase(options.baseRevision);
      const resolved = rows
        .map((row, index) => ({ row, position: index + 1 }))
        .filter(({ row }) => this.store.isResolvedStatus(row.status));
      if (resolved.length === 0) return this.plan();
      // A bulk prune has the same record protections as an explicit dequeue.
      for (const { row } of resolved) this.requireIssue(row.issue_id, { voided: true });
      for (const { row } of resolved) this.remove(row.issue_id);
      const revision = this.bumpRevision();
      for (const { row, position } of resolved) {
        this.emit("queue_dequeued", row.issue_id, actor, {
          identifier: row.identifier,
          position,
          reason: "pruned",
          revision,
        });
      }
      // One operation for the whole prune, however many rows it dropped: the
      // plan is one entity, and N events narrating it locally is not N facts.
      this.recordPlan(actor ?? null);
      return this.plan();
    });
  }

  // ---------- the resolver (design/queue.md "The resolver") ----------

  /**
   * Every issue in the file but the voided ones, keyed by id: the tree the expansion walks. One
   * beneath a voided ticket stands under the nearest ancestor shown, as `WorkspaceStore.tree` has it,
   * so whoever works that ancestor finds it.
   */
  private nodes(): ReadonlyMap<string, IssueNode> {
    return this.tree().nodes;
  }

  private tree(): { nodes: ReadonlyMap<string, IssueNode>; voided: ReadonlySet<string> } {
    return this.store.inScope("queue.nodes", () => {
      const rows = this.store.stmt(`SELECT id, identifier, title, kind, status, parent_id, checkout_agent, pickup_hold, assignee, ${hasColumn(this.db, "issues", "voided_at") ? "voided_at" : "NULL AS voided_at"}, priority, created_at, origin_kind, origin_id, plan_rank, flow_id, ${voidedSql(this.db)} AS hidden FROM issues`)
        .all() as unknown as Array<IssueNode & { hidden: number }>;
      const above = new Map(rows.filter((row) => row.hidden === 1).map((row) => [row.id, row.parent_id]));
      for (const row of rows) {
        for (let hops = 0; row.parent_id !== null && above.has(row.parent_id) && hops <= MAX_TREE_DEPTH; hops += 1) row.parent_id = above.get(row.parent_id)!;
      }
      // The resolver never sees a plan: no idea or horizon is ever an effective row.
      return {
        nodes: new Map(rows.filter((row) => row.hidden === 0 && !isPlanKind(row.kind)).map((row) => [row.id, row])),
        voided: new Set(above.keys()),
      };
    });
  }

  /**
   * `store.queue().effectiveQueue()` — the ONE deterministic next-item
   * algorithm, and the only thing in the codebase that computes effective order.
   *
   * Inputs are exactly the ones design/queue.md names: the `queue_entries` table,
   * the issue tree, status categories, local `blocks` edges and (injected) hub
   * cross links, gates, live claims, milestone membership order and the calling
   * actor. Same inputs, same output, on every surface and after a restart —
   * there is no clock, no random tiebreak and no per-surface fallback in here.
   */
  effectiveQueue(options: EffectiveQueueOptions | string | null = {}): EffectiveQueue {
    return this.store.readScope(() => this.effectiveQueueInScope(options));
  }

  /**
   * Like {@link effectiveQueue}, plus the whole-plan first eligible planned row (for `strict`
   * policy callers such as `queueLanes` that otherwise had to evaluate the queue twice when scoped).
   */
  effectiveQueueWithPlanHead(options: EffectiveQueueOptions | string | null = {}): {
    queue: EffectiveQueue;
    planHead: EffectiveQueueRow | null;
  } {
    let planHead: EffectiveQueueRow | null = null;
    const queue = this.store.readScope(() =>
      this.effectiveQueueInScope(options, undefined, undefined, (head) => {
        planHead = head;
      }),
    );
    return { queue, planHead };
  }

  /** Use the pickup ladder and ordering, without computing display-only feedback for every row. */
  milestoneNext(readers: PeerReaders = {}, milestoneId?: string) {
    return this.store.readScope(() => this.effectiveQueueInScope({ memberOrder: true }, undefined, { readers, milestoneId }).memberNext!);
  }

  private summaryCache: { key: string; value: EffectiveQueue } | null = null;
  private runFactsBaseCache: { key: string; value: unknown } | null = null;

  /**
   * Cheap cache key covering workspace SQLite writes (both same-connection `total_changes()`
   * and external-connection `PRAGMA data_version`), the caller's member lens, and hub DB stats.
   * Returns `null` when caching is unsafe (overlapPolicy === "hold" or foreign_relations exist).
   */
  private queueCacheKey(pickup: MemberLens | null | undefined): string | null {
    if (this.store.getSetting("queue.overlapPolicy") === "hold") return null;
    const hasForeign =
      (this.store.stmt("SELECT EXISTS(SELECT 1 FROM foreign_relations) AS any").get() as { any: number }).any === 1;
    if (hasForeign) return null;
    const dv = (this.store.stmt("PRAGMA data_version").get() as { data_version: number }).data_version;
    const changes = (this.store.stmt("SELECT total_changes() AS n").get() as { n: number }).n;
    const home = stapleHome();
    const hubPath = join(home, "hub.db");
    const hubStat = statSync(hubPath, { throwIfNoEntry: false });
    const hubWalStat = hubStat ? statSync(`${hubPath}-wal`, { throwIfNoEntry: false }) : undefined;
    const hubPart = hubStat
      ? `${hubStat.mtimeMs}:${hubStat.size}:${hubWalStat?.mtimeMs ?? 0}:${hubWalStat?.size ?? 0}`
      : "0";
    const pickupPart = pickup
      ? `${pickup.cache.self.memberId}|${pickup.cache.members.map((m) => `${m.memberId}=${m.name}:${m.removed ? 1 : 0}`).join(",")}`
      : "plain";
    return `${dv}:${changes}:${home}:${hubPart}:${pickupPart}`;
  }

  private effectiveQueueInScope(
    options: EffectiveQueueOptions | string | null,
    capture?: (work: ScopeWork) => void,
    milestones?: { readers: PeerReaders; milestoneId?: string },
    capturePlanHead?: (head: EffectiveQueueRow | null) => void,
  ): EffectiveQueue {
    const opts: EffectiveQueueOptions =
      typeof options === "string" || options === null ? { actor: options } : options;
    if (
      opts.summaryOnly &&
      opts.scope == null &&
      !opts.memberOrder &&
      !capture &&
      !milestones &&
      !capturePlanHead &&
      !opts.crossBlockers &&
      !opts.contracts &&
      !opts.speculative
    ) {
      const ck = this.queueCacheKey(opts.pickup);
      if (ck !== null && this.summaryCache?.key === ck) return this.summaryCache.value;
      const fast = this.effectiveQueueSummaryFast(opts);
      if (fast !== null) {
        if (ck !== null && !fast.hasCrossBlockers) this.summaryCache = { key: ck, value: fast.result };
        return fast.result;
      }
    }
    const slim = Boolean(opts.summaryOnly || opts.forRunFacts);
    const cacheKey =
      opts.forRunFacts && !opts.memberOrder && !milestones && !opts.crossBlockers && !opts.contracts && !opts.speculative
        ? `queue.runFactsBase.${opts.pickup ? "pickup" : "plain"}`
        : null;
    const persistKey = cacheKey !== null ? this.queueCacheKey(opts.pickup) : null;
    const canShare = !slim && !opts.crossBlockers && !opts.contracts && !opts.speculative && !opts.pickup && !milestones;

    const buildBase = () => {
      const { nodes, voided } = this.tree();
      /**
       * The milestone side, for the whole workspace, in two queries (R3d,
       * STA-174): what a queued milestone expands to, the date those rows inherit,
       * and which milestone an issue belongs to. Deliberately not `milestones().get()`
       * — that view's `planPosition` and `next` are computed from THIS function.
       */
      const seam = this.store.milestones().queueSeam();

      /**
       * PRESENTATION SORT, borrowed whole rather than restated: `listIssues` is
       * what the inbox and the list already order by, so "siblings inside a
       * container expand in presentation sort" and "the unqueued band is in
       * presentation sort" are the SAME sort by construction, not by agreement.
       */
      const presentation = this.store.presentationOrder();
      const presentationIndex = new Map(presentation.map((issue, index) => [issue.id, index]));
      const statusCategory = new Map<string, StatusCategory | null>();
      const resolvedStatuses = new Set<string>();
      for (const s of this.store.getStatuses()) {
        statusCategory.set(s.id, s.category);
        if (s.category === "done" || s.category === "cancelled") resolvedStatuses.add(s.id);
      }
      const categoryOf = (status: string): StatusCategory | null => statusCategory.get(status) ?? null;
      const isResolved = (status: string): boolean => resolvedStatuses.has(status);
      const open = (node: IssueNode | undefined): node is IssueNode => !!node && !isResolved(node.status);
      const openChildren = new Map<string, IssueNode[]>();
      for (const node of nodes.values()) {
        if (node.parent_id === null || isResolved(node.status)) continue;
        const siblings = openChildren.get(node.parent_id);
        if (siblings) siblings.push(node);
        else openChildren.set(node.parent_id, [node]);
      }
      for (const siblings of openChildren.values()) {
        siblings.sort(
          (a, b) =>
            (presentationIndex.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
            (presentationIndex.get(b.id) ?? Number.MAX_SAFE_INTEGER),
        );
      }

      interface Raw {
        node: IssueNode;
        planPosition: number | null;
        via: string | null;
        dueAt: string | null;
        unqueued: boolean;
      }
      const emitted = new Set<string>();
      const raw: Raw[] = [];

      /**
       * STEP 1 — EXPAND. A leaf is one effective row. A container (an issue with
       * at least one OPEN child — the same "nothing open underneath" test gates
       * use, so a parent a human resolved after its children finished is a leaf)
       * is never emitted as itself; it expands in place, depth-first, to its open
       * leaf descendants. An issue reached twice is emitted once, at its FIRST
       * occurrence, which is what `emitted` enforces. It holds the containers a walk
       * has entered too, which is what keeps a cycle finite.
       */
      const expand = (
        node: IssueNode,
        planPosition: number | null,
        via: string | null,
        dueAt: string | null,
        depth: number,
        seen: Set<string> = emitted,
        emit: (node: IssueNode, planPosition: number | null, via: string | null, dueAt: string | null) => void = (
          leaf,
          position,
          container,
          due,
        ) => raw.push({ node: leaf, planPosition: position, via: container, dueAt: due, unqueued: false }),
      ): void => {
        if (seen.has(node.id) || depth > MAX_TREE_DEPTH) return;
        const container = node.kind === MILESTONE_KIND || (openChildren.get(node.id) ?? []).length > 0;
        if (container) seen.add(node.id);
        if (node.kind === MILESTONE_KIND) {
          const target = seam.targetDateOf.get(node.id) ?? null;
          const due = target === null ? null : milestoneDateBounds(target).endsAt;
          for (const memberId of seam.membersOf.get(node.id) ?? []) {
            const memberNode = nodes.get(memberId);
            if (memberNode) expand(memberNode, planPosition, via ?? node.identifier, due, depth + 1, seen, emit);
          }
          for (const child of openChildren.get(node.id) ?? []) {
            expand(child, planPosition, via ?? node.identifier, due, depth + 1, seen, emit);
          }
          return;
        }
        const children = openChildren.get(node.id) ?? [];
        if (children.length > 0) {
          for (const child of children) expand(child, planPosition, via ?? node.identifier, dueAt, depth + 1, seen, emit);
          return;
        }
        seen.add(node.id);
        emit(node, planPosition, via, dueAt);
      };

      const planEntries = this.entries({ all: true });
      for (const entry of planEntries) {
        const node = nodes.get(entry.issueId);
        if (node) expand(node, entry.planPosition, null, null, 0);
      }

      /**
       * STEP 2 — THE UNQUEUED BAND. Every open leaf not reached by step 1 follows,
       * in presentation sort.
       */
      const planReached = new Set(emitted);
      for (const issue of presentation) {
        if (emitted.has(issue.id)) continue;
        if ((openChildren.get(issue.id) ?? []).length > 0) continue;
        if (issue.kind === MILESTONE_KIND) continue;
        const node = nodes.get(issue.id);
        if (!node) continue;
        emitted.add(node.id);
        raw.push({ node, planPosition: null, via: null, dueAt: null, unqueued: true });
      }

      /**
       * STEP 3 — CLASSIFY. Hard constraints only, first match wins.
       */
      const reviews = queueReviews(this.store);
      if (reviews.size) {
        const unstarted = ({ node }: typeof raw[number]) => !node.checkout_agent &&
          ["ready", "unstarted"].includes(categoryOf(node.status) ?? "");
        const pending = raw.filter(unstarted).sort((a, b) => Number(reviews.has(b.node.id)) - Number(reviews.has(a.node.id)));
        let next = 0;
        for (const [index, row] of raw.entries()) if (unstarted(row)) raw[index] = pending[next++]!;
      }
      const ids = raw.map((row) => row.node.id);
      const blockers = this.store.inScope("queue.sparseBlockers", () => {
        const byIssue = new Map<string, string[]>();
        // Share the raw relation scan with `WorkspaceStore.unresolvedBlockersFor()` inside a
        // readScope so callers like `inbox()` don't run the exact same query twice.
        const all = this.store.inScope("unresolvedBlockers", () =>
          this.store
            .stmt(
              `SELECT r.blocked_id AS blocked_id, b.identifier AS identifier
                 FROM relations r JOIN issues b ON b.id = r.blocker_id
                WHERE r.type = 'blocks' AND b.status NOT IN ${this.store.resolvedSql()}
                ORDER BY b.identifier`,
            )
            .all() as Array<{ blocked_id: string; identifier: string }>,
        );
        for (const row of all) {
          const list = byIssue.get(row.blocked_id);
          if (list) list.push(row.identifier);
          else byIssue.set(row.blocked_id, [row.identifier]);
        }
        return byIssue;
      });
      const findings = new Map<string, IssueNode>();
      const origins = new Map<string, string>();
      let horizon: IssueNode | undefined;
      for (const node of nodes.values()) {
        if (node.origin_kind === "finding") {
          findings.set(node.identifier, node);
          const origin = node.origin_id?.split("/")[0];
          if (origin && !voided.has(origin)) origins.set(node.id, origin);
        }
        if (node.kind === MILESTONE_KIND && node.plan_rank !== null && open(node) &&
            (!horizon || node.plan_rank < horizon.plan_rank! || (node.plan_rank === horizon.plan_rank && node.id < horizon.id))) horizon = node;
      }
      if (!this.store.planningOn()) horizon = undefined;
      const reverse = new Map<string, IssueNode[]>();
      const blocksOpen = new Set<string>();
      for (const [id, refs] of blockers) {
        if (!refs.length || !open(nodes.get(id))) continue;
        const incoming = refs.map(ref => findings.get(ref)).filter(open).sort((a, b) => a.id.localeCompare(b.id));
        if (incoming.length) reverse.set(id, incoming);
        for (const node of incoming) blocksOpen.add(node.id);
      }
      const band = this.store.getSetting("queue.followUps") === "band";
      // Inbox supplies both maps from the same read, including items outside its page.
      const dependencies = opts.crossBlockers && opts.contracts ? null : resolveGates(this.store, { ids, ...milestones?.readers, holdsOnly: !!milestones || slim });
      const contracts = opts.contracts ?? dependencies!.contracts;
      const crossBlockers = opts.crossBlockers ?? dependencies!.crossBlockers;
      const overlapPolicy = this.store.getSetting("queue.overlapPolicy") as OverlapPolicy;
      const reportPredictionSkipped = !slim && (
        this.store.labFlagState("coordination").effective
        || overlapPolicy === "hold"
        || raw.some(({ node }) => Boolean(node.checkout_agent) || categoryOf(node.status) === "active")
      );
      const speculative = opts.speculative ?? dependencies?.speculative;
      // A warm standing book can fill an unpinned repository revision without invoking git.
      const standing = !milestones && !slim && memoryBook().now.size ? standingFromMemory(this.store, { consumers: "local" }) : null;
      const own = standing && readStoredRepositoryId(this.db);
      const checkPaths = (!milestones && !slim) || overlapPolicy === "hold";
      const deferredRows = this.store.stmt("SELECT issue_id FROM overlap_decisions WHERE decision='defer' AND cleared_at IS NULL").all() as Array<{ issue_id: string }>;
      const deferrals = deferredRows.length ? activeDeferrals(this.store) : null;
      const gates = this.store.queuedByFor(ids);
      const claims = slim
        ? new Map<string, ClaimActivity>()
        : this.store.claimActivityFor(
            raw
              .filter(({ node }) => node.checkout_agent !== null && categoryOf(node.status) === "active")
              .map(({ node }) => node.id),
          );
      const checkoutStatuses = new Set(this.store.checkoutExpectedStatuses());

      /** The row's own id first, then its parent, then the grandparent — one walk, two paths. */
      const chainOf = (id: string): string[] => {
        const chain = [id];
        let current = nodes.get(id)?.parent_id ?? null;
        for (let depth = 0; depth < MAX_TREE_DEPTH && current !== null; depth += 1) {
          if (chain.includes(current)) break;
          chain.push(current);
          current = nodes.get(current)?.parent_id ?? null;
        }
        return chain;
      };

      const proximity = (origin: string): FollowUpProximity => {
        const chain = chainOf(origin);
        if (chain.some(id => planReached.has(id) && open(nodes.get(id)))) return "active_commitment";
        const milestone = nodes.get(nearestMilestone(chain, seam.milestoneOf) ?? "");
        if (open(milestone) && (milestone === horizon || ["active", "review"].includes(categoryOf(milestone.status) ?? ""))) {
          return "active_commitment";
        }
        return chain.some((id, index) => {
          const ancestor = nodes.get(id);
          return open(ancestor) && (index === 0 || ancestor.kind === EPIC_KIND);
        }) ? "open_work" : "shipped";
      };

      const waitsOnPerson = (node: IssueNode) => (node.flow_id ? personStageWords(this.store, flowRow(this.store.db, node.id)) : null);
      const hasCrossBlockers = crossBlockers.size > 0;
      const hasContracts = contracts.size > 0;
      const hasGates = gates.size > 0;
      const EMPTY_ARR: string[] = [];

      type DraftRow = {
        row: Raw;
        index: number;
        category: StatusCategory | null;
        followUp: EffectiveQueueRow["followUp"];
        milestonePath: string[];
        epicPath: string[];
        claim: EffectiveQueueRow["claim"];
        eligibility: QueueEligibility;
        reason: string | null;
        detail: EffectiveQueueRow["detail"];
        coordination: QueueRowCoordination | null;
      };

      const activeOverlapIds: string[] = [];
      const eligibleCandidateIds: string[] = [];
      const drafts: DraftRow[] = raw.map((row, index) => {
        const node = row.node;
        const origin = origins.get(node.id);
        const needChain = !slim || origin !== undefined;
        const chain = needChain ? chainOf(node.id) : EMPTY_ARR;
        const milestoneId = needChain ? nearestMilestone(chain, seam.milestoneOf) : null;
        const followUp = origin && row.unqueued && milestoneId === null && !blocksOpen.has(node.id) && open(node)
          ? { foundIn: nodes.get(origin)?.identifier ?? origin, priority: node.priority, proximity: proximity(origin), createdAt: node.created_at }
          : null;
        const milestonePath = slim ? EMPTY_ARR : (milestoneId === null ? [] : [nodes.get(milestoneId)?.identifier ?? milestoneId]);
        const epicPath = slim ? EMPTY_ARR : chain
          .slice(1)
          .filter((id) => nodes.get(id)?.kind === EPIC_KIND)
          .map((id) => nodes.get(id)!.identifier)
          .reverse();
        const category = categoryOf(node.status);
        const local = blockers.get(node.id) ?? EMPTY_ARR;
        const cross = hasCrossBlockers ? holdingCrossBlockers(crossBlockers.get(node.identifier) ?? []) : [];
        const gate = hasGates ? (gates.get(node.id) ?? null) : null;
        const claim = slim ? null : (claims.get(node.id) ?? null);
        let eligibility: QueueEligibility = "eligible";
        let reason: string | null = null;
        let detail: EffectiveQueueRow["detail"] = null;
        if (isResolved(node.status)) {
          eligibility = "resolved";
          if (!slim) {
            reason = `${node.identifier} is ${node.status}.`;
            detail = { status: node.status };
          }
        } else if (node.voided_at !== null && node.checkout_agent === null) {
          eligibility = "unavailable";
          reason = `${node.identifier} ${VOIDED_CONFLICT_REASON}`;
          detail = { status: node.status, conflict: VOIDED_CONFLICT };
        } else if (gate !== null || category === "gated") {
          eligibility = "gated";
          reason = gate
            ? `${node.identifier} is queued behind ${gate.identifier}, awaiting approval by ${gate.owner}.`
            : `${node.identifier} is awaiting approval.`;
          if (!slim) detail = gate ? { queuedBy: { identifier: gate.identifier, owner: gate.owner } } : { status: node.status };
        } else if (node.pickup_hold) {
          const pickupHold = JSON.parse(node.pickup_hold) as NonNullable<Issue["pickupHold"]>;
          eligibility = "blocked";
          reason = `${node.identifier} is on hold for ${pickupHold.owner}: ${pickupHold.action}.`;
          if (!slim) detail = { pickupHold };
        } else if (local.length > 0 || cross.length > 0 || category === "blocked") {
          eligibility = "blocked";
          const named = cross.length > 0 ? [...local, ...cross.map(describeCrossBlocker)] : local;
          reason =
            named.length > 0
              ? `${node.identifier} is blocked by ${named.join(", ")}.`
              : `${node.identifier} is blocked.`;
          if (!slim) {
            detail = {
              blockers: local,
              crossBlockers: cross.map((blocker) => ({
                identifier: blocker.identifier,
                ...(blocker.workspace === undefined ? {} : { workspace: blocker.workspace }),
                unresolvable: blocker.unresolvable,
              })),
            };
          }
        } else if (node.checkout_agent !== null) {
          eligibility = "claimed";
          reason = `${node.identifier} is held by ${node.checkout_agent}.`;
          detail = { heldBy: node.checkout_agent, idleSeconds: claim?.idleSeconds ?? null, ...(node.voided_at !== null ? { conflict: VOIDED_CONFLICT } : {}) };
          if (node.voided_at !== null) reason = `${node.identifier} ${VOIDED_CONFLICT_REASON} ${node.checkout_agent} still holds it.`;
        } else if (hasContracts && contracts.has(node.id)) {
          const holds = contracts.get(node.id)!;
          eligibility = "blocked";
          reason = holds.map(hold => hold.reason).join(" · ");
          if (!slim) detail = { contracts: holds };
        } else if (!checkoutStatuses.has(node.status)) {
          eligibility = "unavailable";
          reason = `${node.identifier} is ${node.status}, which cannot be checked out.`;
          if (!slim) detail = { status: node.status };
        } else {
          const flowWait = waitsOnPerson(node);
          if (flowWait) {
            eligibility = "unavailable";
            reason = flowWait;
            if (!slim) detail = { status: node.status };
          } else if (opts.pickup) {
            const other = opts.pickup.otherMember(node.assignee);
            if (other !== null) {
              eligibility = "assigned_to_other_member";
              reason = `${node.identifier} is assigned to ${other.name}, another member.`;
              if (!slim) detail = { assignee: node.assignee, memberId: other.memberId };
            }
          }
        }
        let coordination: QueueRowCoordination | null = null;
        if (eligibility !== "resolved") {
          if (!slim) {
            const edges = own ? standing!.uses({ repositoryId: own, issueId: node.id }) : [];
            const draft = edges.find(edge => edge.state === "may_be_behind" && edge.now.draft && edge.baseline.label);
            if (draft) (coordination ??= {}).mayBeBehind = { sourceName: draft.source.fact?.source?.definition.name ?? draft.source.ref.identifier,
              fromLabel: draft.baseline.label!, draftLabel: draft.now.draft!.label };
            const agreed = speculative?.get(node.id);
            if (agreed?.length) (coordination ??= {}).speculative = agreed.map(item => {
              const cached = edges.find(edge => edge.source.ref.issueId === item.producerIssueId
                && edge.source.ref.repositoryId === (item.producerRepositoryId ?? own))?.now.revision;
              return { producerIdentifier: item.producerIdentifier, producerWorkspace: item.producerWorkspace, sourceName: item.sourceName,
                revisionLabel: item.revisionLabel ?? cached?.label ?? null,
                commitSha: item.revisionLabel ? item.commitSha : cached?.commit ?? null };
            });
            const holds = hasContracts ? contracts.get(node.id) : undefined;
            if (holds && !node.checkout_agent) {
              (coordination ??= {}).waitsOnAgreement = holds.map(({ identifier, workspace, missingWorkspace, state, reason }) =>
                ({ producerIdentifier: identifier, workspace, ...(missingWorkspace ? { missingWorkspace } : {}), state, reason }));
            } else if (holds) {
              const revoked = holds.flatMap<AgreementRevoked>(hold => hold.state === "revoked" || hold.state === "cancelled"
                ? [{ producerIdentifier: hold.identifier, state: hold.state, sourceName: hold.sourceName ?? null,
                    by: hold.revokedBy ?? null, reason: hold.revokedReason ?? null, at: hold.since }] : []);
              if (revoked.length) (coordination ??= {}).agreementRevoked = revoked;
            }
          }
          const deferral = deferrals?.get(node.id);
          if (deferral) {
            const { otherIdentifier, otherWorkspace, files, actor: by, at, pairKey } = deferral;
            (coordination ??= {}).deferred = { otherIdentifier, otherWorkspace, files, by, at, pairKey };
            if (eligibility === "eligible") {
              eligibility = "blocked";
              reason = "Held · deferred for " + otherIdentifier;
            }
          }
          if (checkPaths) {
            if (!slim && (node.checkout_agent || category === "active")) activeOverlapIds.push(node.id);
            else if (eligibility === "eligible") eligibleCandidateIds.push(node.id);
          }
        }
        return { row, index, category, followUp, milestonePath, epicPath, claim, eligibility, reason, detail, coordination };
      });

      // Most unstarted leaves have no file evidence. Scope the evidence check to only
      // open eligible candidates instead of scanning all comments/documents/issues.
      const evidence = new Set<string>();
      if (checkPaths && eligibleCandidateIds.length) {
        const eligibleJson = JSON.stringify(eligibleCandidateIds);
        for (const row of this.store.stmt(`SELECT id FROM issues WHERE id IN (SELECT value FROM json_each(?)) AND (paths IS NOT NULL OR branch IS NOT NULL)
          UNION SELECT d.issue_id FROM documents d JOIN document_revisions r ON r.issue_id=d.issue_id AND r.key=d.key
            AND r.revision=d.current_revision WHERE d.key='worklog' AND d.issue_id IN (SELECT value FROM json_each(?)) AND ${standingSql(this.db)}
          UNION SELECT issue_id FROM comments WHERE issue_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL AND lower(body) LIKE '%branch%'`)
          .all(eligibleJson, eligibleJson, eligibleJson) as Array<{ id: string }>) {
          evidence.add(row.id);
        }
      }
      const neededIssueIds = checkPaths
        ? [...activeOverlapIds, ...eligibleCandidateIds.filter(id => evidence.has(id))]
        : [];
      const issues = this.store.issuesById(neededIssueIds);
      const observedMap = !slim && !milestones && activeOverlapIds.length
        ? firstObservedOverlaps(this.store, activeOverlapIds.filter(id => issues.has(id)), { policy: overlapPolicy })
        : null;
      const predictedIssues = checkPaths
        ? eligibleCandidateIds.filter(id => evidence.has(id)).map(id => issues.get(id)).filter((issue): issue is Issue => !!issue)
        : [];
      const predictionMap = predictedIssues.length
        ? predictOverlaps(this.store, predictedIssues, { policy: overlapPolicy })
        : null;

      const rows: EffectiveQueueRow[] = drafts.map((draft) => {
        const { row, index, category, followUp, milestonePath, epicPath, claim } = draft;
        const node = row.node;
        let { eligibility, reason, detail, coordination } = draft;
        let feedback: PickupFeedback | null = null;
        if (eligibility !== "resolved") {
          const issue = checkPaths ? issues.get(node.id) : undefined;
          if (!slim && issue && (node.checkout_agent || category === "active")) {
            const pair = observedMap?.get(node.id);
            if (pair) (coordination ??= {}).overlap = overlapDetail(pair, false, false);
          } else if (checkPaths && eligibility === "eligible") {
            const prediction = issue ? predictionMap?.get(node.id) ?? null : null;
            const first = prediction?.overlaps[0];
            if (reportPredictionSkipped && (!prediction || prediction.predictionSkipped)) (coordination ??= {}).predictionSkipped = "no_declared_paths_or_branch";
            if (first && prediction) {
              (coordination ??= {}).overlap = overlapDetail(first, true, prediction.held);
              if (prediction.held) {
                eligibility = "blocked";
                reason = "Held · overlaps " + first.other.identifier;
              }
            }
            if (!slim && eligibility === "eligible") feedback = pickupFeedback(node.identifier, coordination?.speculative,
              prediction?.overlaps ?? [], coordination?.predictionSkipped, reviews.has(node.id) ? [reviews.get(node.id)!] : undefined);
          }
          if (coordination !== null) detail = detail ? { ...detail, coordination } : { coordination };
        }
        if (slim) {
          return {
            issueId: node.id,
            identifier: node.identifier,
            title: node.title,
            kind: node.kind,
            status: node.status,
            position: index + 1,
            planPosition: row.planPosition,
            via: row.via,
            unqueued: row.unqueued,
            band: !row.unqueued ? "plan" : band && followUp ? "follow_up" : "unqueued",
            followUp,
            ridesWith: null,
            eligibility,
            claim: null,
            reason,
            detail,
            dueAt: row.dueAt,
            milestonePath: EMPTY_ARR,
            epicPath: EMPTY_ARR,
            parent: null,
          };
        }
        return {
          ...(feedback ?? {}),
          ...reviewRow(reviews.get(node.id)),
          issueId: node.id,
          identifier: node.identifier,
          title: node.title,
          kind: node.kind,
          status: node.status,
          position: index + 1,
          planPosition: row.planPosition,
          via: row.via,
          unqueued: row.unqueued,
          band: !row.unqueued ? "plan" : band && followUp ? "follow_up" : "unqueued",
          followUp,
          ridesWith: null,
          eligibility,
          claim,
          reason,
          detail,
          dueAt: row.dueAt,
          milestonePath,
          epicPath,
          parent: row.node.parent_id === null ? null : (nodes.get(row.node.parent_id)?.identifier ?? null),
        };
      });

      const byId = new Map(rows.map(row => [row.issueId, row]));
      const children = new Map<string, string[]>();
      const leavesOf = (node: IssueNode): string[] => {
        let leaves = children.get(node.id);
        if (!leaves) {
          leaves = [];
          expand(node, null, null, null, 0, new Set(), leaf => { if (open(leaf)) leaves!.push(leaf.id); });
          children.set(node.id, leaves);
        }
        return leaves;
      };
      const closure = (targets: Iterable<string>, visit: (id: string, target: string) => void, ridingSeen?: Set<string>) => {
        const seen = ridingSeen ?? new Set<string>();
        const stack = Array.from(targets, id => ({ id, target: id, emit: false }));
        while (stack.length) {
          const { id, target, emit } = stack.pop()!;
          if (emit) { visit(id, target); continue; }
          if (seen.has(id)) continue;
          seen.add(id);
          for (const node of [...(reverse.get(id) ?? [])].reverse()) {
            if (ridingSeen && planReached.has(node.id)) continue;
            stack.push({ id: node.id, target: id, emit: true });
            for (const leaf of [...leavesOf(node)].reverse()) {
              if (ridingSeen && planReached.has(leaf)) continue;
              if (leaf !== node.id) stack.push({ id: leaf, target: id, emit: true }, { id: leaf, target: id, emit: false });
            }
            stack.push({ id: node.id, target: id, emit: false });
          }
        }
      };
      const compareRows = (a: EffectiveQueueRow, b: EffectiveQueueRow) =>
        compareFollowUps({ id: a.issueId, ...a.followUp! }, { id: b.issueId, ...b.followUp! });
      const ordered = [
        ...rows.filter(row => !row.unqueued),
        ...rows.filter(row => row.band === "follow_up").sort(compareRows),
        ...rows.filter(row => row.band === "unqueued"),
      ];
      const before = new Map<string, EffectiveQueueRow[]>();
      const riders = new Set<string>();
      const visited = new Set<string>();
      const intermediate = new Set<string>();
      for (const id of blocksOpen) {
        for (const leaf of leavesOf(nodes.get(id)!)) if (!planReached.has(leaf)) intermediate.add(leaf);
      }
      const anchors = ordered.filter(row => !intermediate.has(row.issueId));
      for (const target of [...anchors, ...ordered.filter(row => intermediate.has(row.issueId))]) {
        if (!reverse.has(target.issueId) || riders.has(target.issueId)) continue;
        const targetNode = nodes.get(target.issueId);
        if (!target.unqueued && (target.eligibility !== "blocked" || targetNode?.checkout_agent || targetNode?.pickup_hold)) continue;
        closure([target.issueId], (id, blockedId) => {
          const rider = byId.get(id);
          if (!rider || id === target.issueId || planReached.has(id) || riders.has(id)) return;
          riders.add(id);
          rider.band = target.band;
          rider.unqueued = target.unqueued;
          rider.planPosition = null;
          rider.ridesWith = nodes.get(blockedId)!.identifier;
          rider.ridesBeforeEntry = target.planPosition === null ? null : planEntries[target.planPosition - 1]?.issueId ?? null;
          rider.ridesBefore = rider.ridesBeforeEntry ?? target.issueId;
          rider.followUp = null;
          const bucket = before.get(target.issueId) ?? [];
          bucket.push(rider);
          before.set(target.issueId, bucket);
        }, visited);
      }
      const whole = ordered.filter(row => !riders.has(row.issueId)).flatMap(row => [...(before.get(row.issueId) ?? []), row]);
      whole.forEach((row, index) => { row.position = index + 1; });
      const detached = whole.filter(row => row.followUp !== null).sort(compareRows);
      return { nodes, seam, openChildren, expand, reverse, origins, byId, closure, whole, detached, overlapPolicy, hasCrossBlockers };
    };

    const virtual = isFollowUpsScope(opts.scope);
    const base = cacheKey
      ? this.store.inScope(cacheKey, () => {
          if (persistKey !== null && this.runFactsBaseCache?.key === persistKey) {
            return this.runFactsBaseCache.value as ReturnType<typeof buildBase>;
          }
          const built = buildBase();
          if (persistKey !== null && !built.hasCrossBlockers) this.runFactsBaseCache = { key: persistKey, value: built };
          return built;
        })
      : canShare
        ? this.store.inScope("queue.whole", buildBase)
        : buildBase();
    const { nodes, seam, openChildren, expand, reverse, origins, byId, closure, whole, detached, overlapPolicy } = base;
    // Resolved before any scope slicing, so a bad scope costs one lookup.
    const scope = opts.scope == null || virtual ? null : this.scopeOf(opts.scope, nodes);
    if (capturePlanHead) {
      capturePlanHead(whole.find((row) => !row.unqueued && row.eligibility === "eligible") ?? null);
    }

    /**
     * The order queueing `container` would give its leaves, as leaf id → index: a
     * milestone's membership order, then the tree rule. A walk of its own, so it
     * neither reads nor marks what the plan already emitted.
     */
    const shapeRank = (container: IssueNode): Map<string, number> => {
      const walked: string[] = [];
      const seen = new Set<string>();
      const walk = (leaf: IssueNode): void => {
        walked.push(leaf.id);
      };
      // A milestone expands over its membership; any other container over its
      // open children — never the container itself, which is not inside itself.
      const starts = container.kind === MILESTONE_KIND ? [container] : (openChildren.get(container.id) ?? []);
      for (const start of starts) expand(start, null, null, null, 0, seen, walk);
      return new Map(walked.map((id, index) => [id, index]));
    };

    // Structural membership alone determines progress. Mandatory blockers are
    // primary work. Provenance can cross closed findings and never creates membership.
    const scopedRows = (root: IssueNode, ranks: Map<string, number>, report?: (work: ScopeWork) => void) => {
      const contains = this.pickupScope(root, nodes, seam.membersOf);
      const pulledBlockers = new Set<string>();
      const roots = [root.id, ...Array.from(reverse.keys()).filter(contains)];
      closure(roots, id => { if (id !== root.id && !contains(id)) pulledBlockers.add(id); });
      if (report) {
        const scopeFollowUps = new Set<string>();
        for (const row of detached) {
          if (contains(row.issueId) || pulledBlockers.has(row.issueId)) continue;
          const seen = new Set<string>();
          let id = origins.get(row.issueId);
          while (id && !seen.has(id)) {
            if (id === root.id || contains(id) || pulledBlockers.has(id)) {
              scopeFollowUps.add(row.issueId);
              break;
            }
            seen.add(id);
            id = origins.get(id);
          }
        }
        report({
          scope: { issueId: root.id, identifier: root.identifier, title: root.title, kind: root.kind, status: root.status },
          contains, pulledBlockers, scopeFollowUps, followUps: detached.filter(row => scopeFollowUps.has(row.issueId)),
        });
      }
      const scoped = whole.filter(row => contains(row.issueId) || pulledBlockers.has(row.issueId));
      const rank = (row: EffectiveQueueRow) => ranks.get(row.ridesBefore ?? row.issueId) ?? Number.MAX_SAFE_INTEGER;
      return [...scoped.filter(row => !row.unqueued), ...scoped.filter(row => row.unqueued)
        .sort((a, b) => rank(a) - rank(b) || a.position - b.position)];
    };
    const virtualRows = (): EffectiveQueueRow[] => {
      const detachedIds = new Set(detached.map(row => row.issueId));
      const seenOut = new Set<string>();
      const out: EffectiveQueueRow[] = [];
      for (const row of detached) {
        const ridersBefore: EffectiveQueueRow[] = [];
        closure([row.issueId], id => {
          if (id === row.issueId || detachedIds.has(id) || seenOut.has(id)) return;
          const r = byId.get(id);
          if (!r) return;
          seenOut.add(id);
          ridersBefore.push(r);
        });
        for (const r of ridersBefore) out.push(r);
        if (!seenOut.has(row.issueId)) {
          seenOut.add(row.issueId);
          out.push(row);
        }
      }
      return out;
    };
    const answer = virtual ? virtualRows() : scope ? scopedRows(scope, shapeRank(scope), capture) : [...whole];
    const memberOrder = new Map<string, Map<string, number>>();
    const memberNext = new Map<string, { identifier: string; position: number }>();
    if (opts.memberOrder) {
      for (const node of nodes.values()) {
        if (node.kind !== MILESTONE_KIND || (milestones?.milestoneId && node.id !== milestones.milestoneId)) continue;
        const ranks = shapeRank(node);
        memberOrder.set(node.identifier, ranks);
        const next = scopedRows(node, ranks).find(row => row.eligibility === "eligible");
        if (next) memberNext.set(node.identifier, { identifier: next.identifier, position: next.position });
      }
    }

    const nextIndex = answer.findIndex((row) => row.eligibility === "eligible");
    return {
      revision: this.revision(),
      overlapPolicy,
      rows: answer,
      next: nextIndex < 0 ? null : answer[nextIndex]!,
      ...(nextIndex >= 0 && nodes.get(answer[nextIndex]!.issueId)?.flow_id ? { nextOnFlow: true as const } : {}),
      skipped: nextIndex < 0 ? answer : answer.slice(0, nextIndex),
      ...(opts.memberOrder ? { memberOrder, memberNext } : {}),
      ...(virtual ? { scope: VIRTUAL_SCOPE } : {}),
      ...(scope === null
        ? {}
        : {
            scope: {
              issueId: scope.id,
              identifier: scope.identifier,
              title: scope.title,
              kind: scope.kind,
              status: scope.status,
            },
          }),
    };
  }

  /**
   * Fast path for `GET /api/queues?summary=1` (`workspaceQueueSummary`): only counts the
   * planned rows and finds the first eligible row (`next`), avoiding full-table tree/order
   * scans and display-only coordination/overlap work. Returns `null` to fall back to the
   * full resolver when open findings, queued reviews, voided records, or queued milestones
   * require full graph traversal.
   */
  private effectiveQueueSummaryFast(opts: EffectiveQueueOptions): { result: EffectiveQueue; hasCrossBlockers: boolean } | null {
    const planEntries = this.entries({ all: true });
    if (planEntries.some((entry) => entry.kind === MILESTONE_KIND)) return null;
    if (queueReviews(this.store).size > 0) return null;
    const resolvedSql = this.store.resolvedSql();
    const visible = visibleSql(this.db);
    const hasFindings =
      (
        this.store
          .stmt(`SELECT EXISTS(SELECT 1 FROM issues WHERE origin_kind = 'finding' AND status NOT IN ${resolvedSql} AND ${visible}) AS any`)
          .get() as { any: number }
      ).any === 1;
    if (hasFindings) return null;
    const hasVoided =
      (this.store.stmt(`SELECT EXISTS(SELECT 1 FROM issues WHERE ${voidedSql(this.db)}) AS any`).get() as { any: number }).any === 1;
    if (hasVoided) return null;

    const overlapPolicy = this.store.getSetting("queue.overlapPolicy") as OverlapPolicy;
    const checkoutStatuses = new Set(this.store.checkoutExpectedStatuses());
    const deferredRows = this.store
      .stmt("SELECT issue_id FROM overlap_decisions WHERE decision='defer' AND cleared_at IS NULL")
      .all() as Array<{ issue_id: string }>;
    const deferrals = deferredRows.length ? activeDeferrals(this.store) : null;
    const evidence =
      overlapPolicy === "hold"
        ? new Set(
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
          )
        : new Set<string>();
    const hasVoidedCol = hasColumn(this.db, "issues", "voided_at");
    const voidedExpr = hasVoidedCol ? "i.voided_at" : "NULL AS voided_at";

    const toRow = (
      node: Pick<IssueNode, "id" | "identifier" | "title" | "kind" | "status" | "checkout_agent" | "pickup_hold" | "assignee" | "voided_at" | "flow_id">,
      unqueued: boolean,
      position: number,
      planPosition: number | null,
      via: string | null,
      eligibility: QueueEligibility,
    ): EffectiveQueueRow => ({
      issueId: node.id,
      identifier: node.identifier,
      title: node.title,
      kind: node.kind,
      status: node.status,
      position,
      planPosition,
      via,
      unqueued,
      band: unqueued ? "unqueued" : "plan",
      followUp: null,
      ridesWith: null,
      eligibility,
      claim: null,
      reason: null,
      detail: null,
      dueAt: null,
      milestonePath: [],
      epicPath: [],
      parent: null,
    });

    const classifyNode = (
      node: Pick<IssueNode, "id" | "identifier" | "status" | "checkout_agent" | "pickup_hold" | "assignee" | "voided_at" | "flow_id">,
      localBlocked: boolean,
      cross: readonly CrossBlockerLite[],
      hasGate: boolean,
      hasContract: boolean,
      holdPredictions: ReadonlyMap<string, { held: boolean }> | null,
    ): QueueEligibility => {
      const category = this.store.categoryOf(node.status);
      if (this.store.isResolvedStatus(node.status)) return "resolved";
      if (node.voided_at !== null && node.checkout_agent === null) return "unavailable";
      if (hasGate || category === "gated") return "gated";
      if (node.pickup_hold) return "blocked";
      if (localBlocked || cross.length > 0 || category === "blocked") return "blocked";
      if (node.checkout_agent !== null) return "claimed";
      if (hasContract) return "blocked";
      if (!checkoutStatuses.has(node.status)) return "unavailable";
      if (node.flow_id && personStageWords(this.store, flowRow(this.store.db, node.id))) return "unavailable";
      if (opts.pickup && opts.pickup.otherMember(node.assignee) !== null) return "assigned_to_other_member";
      if (deferrals?.has(node.id)) return "blocked";
      if (overlapPolicy === "hold" && evidence.has(node.id)) {
        if (holdPredictions !== null) {
          if (holdPredictions.get(node.id)?.held) return "blocked";
        } else {
          const issue = this.store.getIssue(node.id);
          if (issue && predictOverlap(this.store, issue, { policy: "hold" }).held) return "blocked";
        }
      }
      return "eligible";
    };

    const planEmitted = new Set<string>();
    const planRows: EffectiveQueueRow[] = [];
    if (planEntries.length > 0) {
      const visibleI = visibleSql(this.db, "i");
      const subtreeRows = this.store
        .stmt(
          `WITH RECURSIVE tree(id, depth) AS (
             SELECT issue_id, 0 FROM queue_entries
             UNION ALL
             SELECT i.id, t.depth + 1
               FROM issues i JOIN tree t ON i.parent_id = t.id
              WHERE t.depth < ${MAX_TREE_DEPTH}
                AND i.status NOT IN ${resolvedSql}
                AND ${visibleI}
           )
           SELECT i.id, i.identifier, i.title, i.kind, i.status, i.parent_id,
                  i.checkout_agent, i.pickup_hold, i.assignee, ${voidedExpr}, i.flow_id,
                  i.priority, i.created_at, i.rowid
             FROM (SELECT DISTINCT id FROM tree) t
             CROSS JOIN issues i ON i.id = t.id
            WHERE ${visibleI}`,
        )
        .all() as unknown as Array<IssueNode & { rowid: number }>;

      const statusRank = new Map<string, number>();
      const statuses = this.store.getStatuses();
      // Match WorkspaceStore.statusRankSql(): listOrder index, fallback to listOrder.length.
      const listOrder = this.store.statusOrder();
      for (let i = 0; i < listOrder.length; i += 1) statusRank.set(listOrder[i]!, i);
      const fallbackStatusRank = listOrder.length;
      const priorityRank = (p: string): number => (p === "critical" ? 0 : p === "high" ? 1 : p === "medium" ? 2 : 3);
      const resolvedSet = new Set(statuses.filter((s) => s.category === "done" || s.category === "cancelled").map((s) => s.id));

      const planNodes = new Map<string, IssueNode & { rowid: number }>();
      const openChildren = new Map<string, Array<IssueNode & { rowid: number }>>();
      for (const row of subtreeRows) {
        if (isPlanKind(row.kind)) continue;
        planNodes.set(row.id, row);
        if (row.parent_id !== null && !resolvedSet.has(row.status)) {
          const siblings = openChildren.get(row.parent_id);
          if (siblings) siblings.push(row);
          else openChildren.set(row.parent_id, [row]);
        }
      }
      for (const siblings of openChildren.values()) {
        if (siblings.length > 1) {
          siblings.sort(
            (a, b) =>
              (statusRank.get(a.status) ?? fallbackStatusRank) - (statusRank.get(b.status) ?? fallbackStatusRank) ||
              priorityRank(a.priority) - priorityRank(b.priority) ||
              (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0) ||
              a.rowid - b.rowid,
          );
        }
      }
      // If any descendant inside a queued epic is a milestone, fall back to full resolver.
      for (const row of planNodes.values()) {
        if (row.kind === MILESTONE_KIND) return null;
      }

      const planRaw: Array<{ node: IssueNode; planPosition: number; via: string | null }> = [];
      const expandPlan = (node: IssueNode, planPosition: number, via: string | null, depth: number): void => {
        if (planEmitted.has(node.id) || depth > MAX_TREE_DEPTH) return;
        const children = openChildren.get(node.id);
        if (children && children.length > 0) {
          planEmitted.add(node.id);
          for (const child of children) expandPlan(child, planPosition, via ?? node.identifier, depth + 1);
          return;
        }
        planEmitted.add(node.id);
        planRaw.push({ node, planPosition, via });
      };
      for (const entry of planEntries) {
        const node = planNodes.get(entry.issueId);
        if (node) expandPlan(node, entry.planPosition, null, 0);
      }

      const planIds = planRaw.map((row) => row.node.id);
      const blockers = this.store.unresolvedBlockersFor(planIds);
      const gates = this.store.queuedByFor(planIds);
      const deps = resolveGates(this.store, { ids: planIds, holdsOnly: true });
      const holdIssues =
        overlapPolicy === "hold" && evidence.size > 0
          ? this.store.issuesById(
              planRaw
                .filter(({ node }) => evidence.has(node.id) && !node.checkout_agent && this.store.categoryOf(node.status) !== "active")
                .map(({ node }) => node.id),
            )
          : new Map<string, Issue>();

      const holdPredictions =
        holdIssues.size > 0
          ? predictOverlaps(this.store, [...holdIssues.values()], { policy: "hold" })
          : new Map<string, { held: boolean }>();

      let firstEligibleIndex = -1;
      for (let i = 0; i < planRaw.length; i += 1) {
        const { node, planPosition, via } = planRaw[i]!;
        const local = blockers.get(node.id);
        const cross = holdingCrossBlockers(deps.crossBlockers.get(node.identifier) ?? []);
        const eligibility = classifyNode(
          node,
          Boolean(local && local.length > 0),
          cross,
          gates.has(node.id),
          deps.contracts.has(node.id),
          holdPredictions,
        );
        planRows.push(toRow(node, false, i + 1, planPosition, via, eligibility));
        if (firstEligibleIndex < 0 && eligibility === "eligible") firstEligibleIndex = i;
      }

      if (firstEligibleIndex >= 0) {
        const picked = planRows[firstEligibleIndex]!;
        return {
          hasCrossBlockers: deps.crossBlockers.size > 0,
          result: {
            revision: this.revision(),
            overlapPolicy,
            rows: planRows,
            next: picked,
            ...(planNodes.get(picked.issueId)?.flow_id ? { nextOnFlow: true as const } : {}),
            skipped: planRows.slice(0, firstEligibleIndex),
          },
        };
      }
    }

    // No eligible row in the plan (or plan is empty): stream open issues in presentation order
    // and stop at the very first eligible unqueued leaf.
    const parentIdsWithOpenChildren = new Set(
      (
        this.store
          .stmt(`SELECT DISTINCT parent_id FROM issues WHERE parent_id IS NOT NULL AND status NOT IN ${resolvedSql} AND ${visible}`)
          .all() as Array<{ parent_id: string }>
      ).map((row) => row.parent_id),
    );
    const locallyBlocked = new Set(
      (
        this.store
          .stmt(
            `SELECT DISTINCT r.blocked_id FROM relations r JOIN issues b ON b.id = r.blocker_id
              WHERE r.type = 'blocks' AND b.status NOT IN ${resolvedSql}`,
          )
          .all() as Array<{ blocked_id: string }>
      ).map((row) => row.blocked_id),
    );
    const deps = resolveGates(this.store, { holdsOnly: true });
    const cols = `id, identifier, title, kind, status, checkout_agent, pickup_hold, assignee, ${hasVoidedCol ? "voided_at" : "NULL AS voided_at"}, flow_id`;
    const { sql, params } = this.store.presentationQuery(cols);
    let pos = planRows.length;
    let next: EffectiveQueueRow | null = null;
    let nextFlowId: string | null = null;
    for (const row of this.db.prepare(sql).iterate(...(params as never[])) as Iterable<
      Pick<IssueNode, "id" | "identifier" | "title" | "kind" | "status" | "checkout_agent" | "pickup_hold" | "assignee" | "voided_at" | "flow_id">
    >) {
      if (planEmitted.has(row.id)) continue;
      if (parentIdsWithOpenChildren.has(row.id)) continue;
      if (row.kind === MILESTONE_KIND || isPlanKind(row.kind)) continue;
      pos += 1;
      const hasGate = this.store.queuedByFor([row.id]).has(row.id);
      const cross = holdingCrossBlockers(deps.crossBlockers.get(row.identifier) ?? []);
      const eligibility = classifyNode(row, locallyBlocked.has(row.id), cross, hasGate, deps.contracts.has(row.id), null);
      if (eligibility === "eligible") {
        next = toRow(row, true, pos, null, null, eligibility);
        nextFlowId = row.flow_id;
        break;
      }
    }

    return {
      hasCrossBlockers: deps.crossBlockers.size > 0,
      result: {
        revision: this.revision(),
        overlapPolicy,
        rows: next ? [...planRows, next] : planRows,
        next,
        ...(next && nextFlowId ? { nextOnFlow: true as const } : {}),
        skipped: planRows,
      },
    };
  }

  private pickupScope(scope: IssueNode, nodes: ReadonlyMap<string, IssueNode>, members: ReadonlyMap<string, readonly string[]>) {
    const inside = insideScope(scope.id, nodes, members);
    if (scope.kind !== MILESTONE_KIND) return inside;
    const reviews = queueReviews(this.store);
    if (!reviews.size) return inside;
    const own = readStoredRepositoryId(this.db);
    const refs = this.store.stmt("SELECT issue_id FROM milestone_refs WHERE milestone_id = ? AND repository_id = ?")
      .all(scope.id, own) as Array<{ issue_id: string }>;
    const referenced = new Set(refs.map(row => row.issue_id));
    return (id: string) => {
      const review = reviews.get(id);
      return inside(id) || !!review && (inside(review.consumerId) || referenced.has(review.consumerId));
    };
  }

  /** Whether anything stands directly under this issue in the tree pickup walks. */
  holdsWork(issueId: string): boolean {
    return [...this.nodes().values()].some((node) => node.parent_id === issueId);
  }

  /** Structural pickup membership, including source reviews, without resolving queue eligibility. */
  scopeContains(ref: string) {
    return this.store.readScope(() => {
      const nodes = this.nodes();
      const contains = this.pickupScope(this.scopeOf(ref, nodes), nodes, this.store.milestones().queueSeam().membersOf);
      return (id: string) => nodes.has(id) && contains(id);
    });
  }

  /**
   * Which issues a scope holds, for a caller that asks it of one issue at a time
   * (an autopilot run checking that a ticket is its own, or gathering the gates
   * and blocks under it). The same resolution and the same {@link insideScope}
   * as `effectiveQueue({scope})`, so "inside" has one definition. `contains`
   * answers false for the scope itself, as the pickup answer does.
   */
  scopeMembership(ref: string): ScopeWork {
    return this.resolveScopeWork(ref).membership;
  }

  resolveScopeWork(ref: string, options: EffectiveQueueOptions = {}) {
    return this.store.readScope(() => {
      let membership!: ScopeWork;
      const effective = this.effectiveQueueInScope({ ...options, scope: ref }, work => { membership = work; });
      if (effective.scope?.virtual) {
        const ids = new Set(effective.rows.map(row => row.issueId));
        membership = { scope: effective.scope, contains: id => ids.has(id), pulledBlockers: new Set(), scopeFollowUps: new Set(), followUps: [] };
      }
      return { effective, membership };
    });
  }

  pickupSteps(scope: QueueScope | { kind: "queue" | "follow_ups" | "milestone-ref" } | { kind: "issue" | "milestone"; issueId: string } | undefined, next: string | null) {
    if (scope?.kind === "milestone-ref" || (scope?.kind === "follow_ups" && (!("issueId" in scope) || scope.issueId === null))) return {};
    const planSteps = this.store.plan().pickupPlanSteps({ scope: scope && "issueId" in scope ? scope.issueId : null, next });
    return planSteps === undefined ? {} : { planSteps };
  }

  /** Current ticket progress, independent of who took each ticket or how often it was retried. */
  scopeProgress(scopeId: string): ScopeProgress | null {
    return this.store.inScope(`queue.scopeProgress.${scopeId}`, () => {
      const nodes = this.nodes();
      if (!nodes.has(scopeId)) return null;
      const allChildren = this.store.inScope("queue.allChildren", () => {
        const map = new Map<string, string[]>();
        for (const node of nodes.values()) {
          if (node.parent_id === null) continue;
          const siblings = map.get(node.parent_id);
          if (siblings) siblings.push(node.id);
          else map.set(node.parent_id, [node.id]);
        }
        return map;
      });
      const membersOf = this.store.milestones().queueSeam().membersOf;
      const reached = new Set<string>([scopeId]);
      const pending = [scopeId];
      const members: Array<{ id: string; parentId: string | null; category: StatusCategory }> = [];
      while (pending.length > 0) {
        const id = pending.pop()!;
        const current = nodes.get(id);
        const childIds = allChildren.get(id);
        if (childIds) {
          for (const next of childIds) {
            if (reached.has(next)) continue;
            reached.add(next);
            pending.push(next);
            const node = nodes.get(next);
            if (node) members.push({ id: node.id, parentId: node.parent_id, category: this.store.categoryOf(node.status) ?? "unstarted" });
          }
        }
        if (current?.kind === MILESTONE_KIND) {
          const msMembers = membersOf.get(id);
          if (msMembers) {
            for (const next of msMembers) {
              if (reached.has(next)) continue;
              reached.add(next);
              pending.push(next);
              const node = nodes.get(next);
              if (node) members.push({ id: node.id, parentId: node.parent_id, category: this.store.categoryOf(node.status) ?? "unstarted" });
            }
          }
        }
      }
      const { countable, counts } = milestoneProgress(members, new Map());
      return { total: countable, done: counts.done, active: counts.active, review: counts.review };
    });
  }

  /**
   * The container a scoped pickup is limited to. A foreign identifier is refused
   * by name, as every plan write refuses one; an unknown one is `not_found`,
   * exactly as `show` answers it. What is accepted is anything that can HOLD
   * work: an epic or a milestone whatever it holds today (an empty one is an
   * empty scope, not an error), or any other issue that has children. A leaf is
   * refused with `validation` — there is nothing under it to pick up, and a
   * caller that meant "take this one" wants `checkout`, not a scope.
   */
  private scopeOf(ref: string, nodes: ReadonlyMap<string, IssueNode>): IssueNode {
    if (!ref.trim()) {
      throw new StapleError("validation", "A scope needs an issue reference: an epic, a milestone, or any issue with children.");
    }
    this.assertLocalRef(ref);
    const issue = this.store.getIssue(ref);
    const node = nodes.get(issue.id)!;
    if (node === undefined && issue.voided) {
      throw new StapleError("validation", `${issue.identifier} was voided by ${issue.voided.by ?? "somebody"}, so there is nothing inside it to pick up.`, { identifier: issue.identifier });
    }
    const container =
      node.kind === MILESTONE_KIND ||
      node.kind === EPIC_KIND ||
      this.holdsWork(node.id);
    if (!container) {
      throw new StapleError(
        "validation",
        `${node.identifier} is a ${node.kind} with no children, so there is nothing inside it to pick up. A scope is an epic, a milestone, or any issue with children; to take ${node.identifier} itself, check it out.`,
        { identifier: node.identifier, kind: node.kind },
      );
    }
    return node;
  }

  /** Display only. Never put foreign work in the resolver, even when it is ready at home. */
  private displayRows(entries: QueueEntry[], effective: EffectiveQueue): EffectiveQueueRow[] {
    const milestones = entries.filter(entry => entry.kind === MILESTONE_KIND &&
      (!effective.scope || effective.scope.issueId === entry.issueId));
    if (!milestones.length) return effective.rows;
    const own = readStoredRepositoryId(this.db);
    const peers = new Map<string, Map<string, EffectiveQueueRow> | null>();
    const nodes = this.nodes();
    const rows = [...effective.rows];
    for (const owner of milestones) {
      const { streams, references } = milestoneGroups(this.store, owner.issueId, this.store.milestones().streamMembers(owner.issueId));
      if (!streams.length) continue;
      const local = new Map(streams.filter(stream => stream.repositoryId === own)
        .flatMap(stream => stream.members.map(ref => [ref, stream] as const)));
      for (const row of rows) {
        if (row.foreign || !row.milestonePath.includes(owner.identifier)) continue;
        let node = nodes.get(row.issueId);
        for (let depth = 0; node && depth <= MAX_TREE_DEPTH; depth++) {
          const stream = local.get(node.identifier);
          if (stream) {
            row.streamKey = stream.key;
            row.streamName = stream.name;
            row.workspace = this.store.slug;
            break;
          }
          node = node.parent_id ? nodes.get(node.parent_id) : undefined;
        }
      }
      const foreign: EffectiveQueueRow[] = [];
      for (const ref of references) {
        if (ref.repositoryId === own) continue;
        if (!peers.has(ref.repositoryId)) {
          peers.set(ref.repositoryId, withHub(stapleHome(), null, hub =>
            readRegistered(hub, "repository_id", ref.repositoryId, (db, registration) => {
              const store = new WorkspaceStore(db, registration.slug, ref.identifier.split("-")[0]!);
              return new Map(store.queue().effectiveQueue().rows.map(row => [row.issueId, row]));
            })));
        }
        const source = peers.get(ref.repositoryId)?.get(ref.issueId);
        foreign.push({
          issueId: ref.issueId, identifier: ref.identifier, title: ref.title ?? ref.identifier, kind: ref.kind ?? "task",
          status: ref.status ?? "not_here", eligibility: "unavailable", reason: ref.unavailable, claim: null, detail: null,
          position: owner.planPosition, dueAt: null, epicPath: [], parent: null, band: "plan", followUp: null, ridesWith: null, ...source,
          foreign: true, workspace: ref.workspace, streamKey: ref.streamKey,
          streamName: streams.find(stream => stream.key === ref.streamKey)?.name ?? null,
          via: owner.identifier, planPosition: owner.planPosition, unqueued: false, milestonePath: [owner.identifier],
        });
      }
      const after = rows.findIndex(row => (row.planPosition ?? Infinity) > owner.planPosition);
      rows.splice(after < 0 ? rows.length : after, 0, ...foreign);
    }
    return rows;
  }

  /**
   * THE listing every surface answers — `{revision, entries, effective}` — so a
   * script reading the CLI's `--json`, a tool call and an HTTP GET parse the
   * same object. `all` shows resolved plan rows; `actor` is whose eligibility
   * the effective half is computed for.
   */
  view(options: { all?: boolean } & EffectiveQueueOptions = {}): QueueView {
    return this.store.readScope(() => {
      const effective = this.effectiveQueue(options);
      const entries = this.entries({ all: options.all });
      return {
        revision: effective.revision,
        overlapPolicy: effective.overlapPolicy,
        entries,
        effective: this.displayRows(entries, effective),
      };
    });
  }

  /**
   * ONE entry point for every mutation, on every surface. CLI, MCP and HTTP each
   * parse their own arguments into `QueueMutationInput` and hand them here, so
   * the verb set, the refusals and the answer shape cannot drift between them —
   * a cross-surface contract test is then checking one code path from three
   * directions rather than three implementations against each other.
   */
  mutate(verb: QueueVerb, input: QueueMutationInput = {}, actor: string | null = null): QueueView {
    const position: QueuePosition = { before: input.before, after: input.after, at: input.at };
    const ref = (): string => {
      if (!input.ref?.trim()) {
        throw new StapleError("validation", `staple queue ${verb} needs an issue reference.`);
      }
      return input.ref;
    };
    const baseRevision = input.baseRevision;
    let replayed = false;
    switch (verb) {
      case "add":
        replayed = this.enqueue(ref(), { ...position, baseRevision, note: input.note, overrideReason: input.overrideReason }, actor).replayed;
        break;
      case "rm":
        this.dequeue(ref(), { baseRevision }, actor);
        break;
      case "mv":
        this.move(ref(), { ...position, baseRevision }, actor);
        break;
      case "reorder":
        this.reorder(input.order ?? [], { baseRevision }, actor);
        break;
      case "prune":
        this.prune({ baseRevision }, actor);
        break;
      default:
        throw new StapleError("validation", `Unknown queue verb "${verb as string}". Use: ls, add, rm, mv, reorder, next, prune`);
    }
    const view = this.view({ all: input.all, actor, pickup: input.pickup });
    return verb === "add" ? { ...view, replayed } : view;
  }
}

/**
 * ────────────────────────────────────────────────────────────────────────────
 * THE RESOLVER — R2c (STA-168), design/queue.md "The resolver".
 *
 * Everything above this line is the PLAN: rows a human put in a table, in the
 * order they put them. Everything below is the one deterministic function that
 * turns that plan into what an AGENT sees — containers expanded to leaf work,
 * every row classified by the eligibility ladder, and the unqueued band after
 * the plan. `inbox`, `queue`, `queue next`, the strict checkout guard, MCP,
 * HTTP and the editor's preview all read THIS and nothing else, which is what
 * makes "the same revision and the same order on every surface" structural
 * rather than aspirational.
 * ────────────────────────────────────────────────────────────────────────────
 */

/** `detail.conflict` of a row a person voided that is open all the same: nobody may take it, nor carry on with it. */
export const VOIDED_CONFLICT = "voided_conflict";
const VOIDED_CONFLICT_REASON = "was voided while open on another device; only a person can restore it.";

/** The eligibility ladder, in order. The first rule that matches wins. */
export type QueueEligibility =
  | "resolved"
  | "gated"
  | "blocked"
  | "claimed"
  | "unavailable"
  /** Only on a pickup answer in a shared workspace: another member's ticket. */
  | "assigned_to_other_member"
  | "eligible";

/** One row of the effective order — what an agent receives. */
export interface EffectiveQueueRow extends PickupFeedback, ReviewRow {
  band: "plan" | "follow_up" | "unqueued";
  followUp: { foundIn: string; priority: FollowUpKey["priority"]; proximity: FollowUpProximity; createdAt: string } | null;
  ridesWith: string | null;
  ridesBefore?: string | null;
  ridesBeforeEntry?: string | null;
  foreign?: boolean;
  workspace?: string | null;
  streamKey?: string | null;
  streamName?: string | null;
  issueId: string;
  identifier: string;
  title: string;
  kind: string;
  status: string;
  /** 1-based position in EFFECTIVE order — the number `next` and `out_of_order` speak. */
  position: number;
  /**
   * The PLAN row this came from: its own entry, or the container's. Null in the
   * unqueued band. Reported beside `position` wherever the two differ, because
   * they answer different questions — what a human wrote, and what an agent gets.
   */
  planPosition: number | null;
  /** The queued container this row was expanded out of; null when queued directly or unqueued. */
  via: string | null;
  /** True for a row after the last plan row: still work, just later. */
  unqueued: boolean;
  eligibility: QueueEligibility;
  /** Liveness of a held row, null for an unclaimed pickup candidate. */
  claim: ClaimActivity | null;
  /** A sentence for a human; null when the row is eligible. */
  reason: string | null;
  /** Machine-readable reasons and any coordination guidance, including on eligible rows. */
  detail: (Record<string, unknown> & { coordination?: QueueRowCoordination }) | null;
  /**
   * The target date of the milestone this row was reached through, as the
   * inclusive END of that day (`2026-10-31T23:59:59.999Z`). It explains urgency
   * and is NEVER an input to order or eligibility — a date does not get to
   * reorder a plan somebody wrote by hand.
   */
  dueAt: string | null;
  /**
   * The milestone this row belongs to — its own membership, else the nearest
   * ancestor's — as identifiers, outermost first. At most one element today,
   * because a milestone cannot be a member of a milestone; an array because it
   * is a path, and because `epicPath` beside it is genuinely a path.
   */
  milestonePath: string[];
  /** The row's ANCESTOR epics, outermost first. The row itself is never in it. */
  epicPath: string[];
  parent: string | null;
}

/** What `effectiveQueue` answers: the whole order, plus the pickup decision. */
export interface EffectiveQueue {
  overlapPolicy: OverlapPolicy;
  revision: number;
  rows: EffectiveQueueRow[];
  /** The first `eligible` row for the actor, or null when nothing is takeable. */
  next: EffectiveQueueRow | null;
  /** `next` is on a flow, so there is a stage to hand out with it (`flow-stage-block.ts`). */
  nextOnFlow?: true;
  /** The rows before `next`, each carrying why it was passed over. */
  skipped: EffectiveQueueRow[];
  /**
   * Present only on a scoped answer: the container the rows were limited to.
   * `rows`, `next` and `skipped` are then all inside it, and a null `next` with
   * no non-resolved row in `skipped` means the scope has no open work left.
   */
  scope?: QueueScope;
  /**
   * Present only when asked (`memberOrder: true`): per milestone identifier, the order
   * queueing that milestone would give its leaves (leaf issue id → index), the order a
   * scoped answer puts its unqueued rows in.
   */
  memberOrder?: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /** The same scoped pickup as queue next, including external finding blockers. */
  memberNext?: ReadonlyMap<string, { identifier: string; position: number }>;
}

/** The container a scoped answer was limited to, as `queue next --scope` echoes it. */
const VIRTUAL_SCOPE = {
  issueId: null, identifier: FOLLOW_UPS_SCOPE, title: "Follow-ups", kind: "follow_ups", status: null, virtual: "follow_ups",
} as const;

export type QueueScope = IssueQueueScope | typeof VIRTUAL_SCOPE;
export interface ScopeWork {
  scope: QueueScope;
  contains: (id: string) => boolean;
  pulledBlockers: ReadonlySet<string>;
  scopeFollowUps: ReadonlySet<string>;
  followUps: EffectiveQueueRow[];
}

export interface IssueQueueScope {
  virtual?: never;
  issueId: string;
  identifier: string;
  title: string;
  kind: string;
  status: string;
}

/**
 * THE one shape every surface answers, for a read and for a mutation alike:
 * the plan, the effective order, and the revision both were computed at.
 */
export interface QueueView {
  overlapPolicy: OverlapPolicy;
  revision: number;
  entries: QueueEntry[];
  effective: EffectiveQueueRow[];
  /** Only on `add`: the issue was already in the plan and nothing was written. */
  replayed?: boolean;
}

/** The mutating verbs, spelled the same on every surface. */
export type QueueVerb = "add" | "rm" | "mv" | "reorder" | "prune";

/** Everything any verb can take. Each surface parses its own arguments into this. */
export interface QueueMutationInput extends QueuePosition {
  ref?: string;
  order?: readonly string[];
  baseRevision?: number;
  note?: string | null;
  /**
   * `add` only: a person queues work `queue.requireEstimate` would refuse, for this reason.
   * Recorded as `queue_estimate_overridden`; an empty reason is refused.
   */
  overrideReason?: string;
  /** Passed through to the view: show resolved entries too. */
  all?: boolean;
  /** Passed through to the view: the member rung, as a pickup answer applies it. */
  pickup?: MemberLens | null;
}

/**
 * A cross-workspace blocker as the hub reports it. The resolver reads them from
 * this machine's hub once per answer (`WorkspaceStore.crossBlockers`, one
 * read-only open per blocker workspace, never one per row), unless a caller
 * injects them. `unresolvable` (the blocker cannot be read on this machine)
 * reads as blocked, exactly as it does everywhere else.
 */
export interface CrossBlockerLite {
  identifier: string;
  /** The blocker's workspace slug, named in the row's reason when known. */
  workspace?: string;
  resolved: boolean;
  unresolvable: boolean;
}

export interface EffectiveQueueOptions {
  /** Accepted for caller compatibility; held rows remain claimed, including the actor's own. */
  actor?: string | null;
  /** Cross-workspace blockers by issue identifier; absent means read them from the hub. */
  crossBlockers?: ReadonlyMap<string, readonly CrossBlockerLite[]>;
  /** All workspace contract holds, including rows outside the caller's page. */
  contracts?: ReturnType<typeof resolveGates>["contracts"];
  speculative?: ReturnType<typeof resolveGates>["speculative"];
  /**
   * Limit the answer to one container's work: an epic, a milestone, or any issue
   * with children (`queue next --scope`). Absent or null is the whole queue.
   */
  scope?: string | null;
  /**
   * The pickup rule for a shared workspace: skip tickets assigned to another member
   * (`assigned_to_other_member`). Passed by pickup answers only, from
   * `store.members()`; absent or null is the single-person answer, unchanged.
   */
  pickup?: MemberLens | null;
  /** Also answer `memberOrder`: each milestone's own order over its leaves. */
  memberOrder?: boolean;
  /** Internal fast path for `GET /api/queues?summary=1`: only planned counts and `next` are needed. */
  summaryOnly?: boolean;
  /** Internal fast path for `RunStore.readFacts`: skip display-only overlap/feedback/claim decoration and share base evaluation across live runs in one read scope. */
  forRunFacts?: boolean;
}

interface IssueNode {
  priority: FollowUpKey["priority"];
  created_at: string;
  origin_kind: string;
  origin_id: string | null;
  plan_rank: number | null;
  id: string;
  identifier: string;
  title: string;
  kind: string;
  status: string;
  parent_id: string | null;
  checkout_agent: string | null;
  pickup_hold: string | null;
  assignee: string | null;
  /** Set on an open row where two devices disagree: one voided it while the other took or moved it. */
  voided_at: string | null;
  /** Set while the ticket is on a flow. */
  flow_id: string | null;
}
