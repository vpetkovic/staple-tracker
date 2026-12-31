import type { ExternalLink, ExternalRowSummary } from "../../../../core/integrations/link-store.js";
import type { BranchDiscoveryNotice, RowPullRequestCounts } from "../../../../core/integrations/pr-discovery.js";
import type { SubtreePullRequest } from "../../../../core/subtree-pull-requests.js";
import type { TicketBranch } from "../../../../core/ticket-branch.js";
import type { HorizonData, IdeaData, IdeaDetailData, PlainEpicState, PlanStepData } from "./plan-types.js";
/**
 * The wire vocabulary — one mirror of src/core/types.ts plus the envelopes
 * src/ui/server.ts actually returns.
 *
 * This is a hand-kept mirror, not an import: the app builds under a DOM tsconfig
 * with `moduleResolution: bundler`, and src/core is Node-only (`node:crypto`,
 * `node:sqlite`). Pulling core in would drag Node types into the browser build.
 *
 * WAVE 2: extend this file. Do not re-declare an issue shape inside a view.
 */

/**
 * The BUILT-IN statuses — the seed, not the vocabulary.
 *
 * O7 (STA-139/140) made the status set workspace DATA: a status can be added,
 * renamed, recategorised, reordered and removed, so a status id is a string that
 * came off the wire and not a member of a compile-time union. This tuple is what
 * a fresh workspace is seeded with and what a surface with no `/api/settings`
 * answer in hand may name as a default; the live list is `lib/settings.ts`.
 *
 * `awaiting_approval` (STA-143) is one of the seeded rows, in category `gated`:
 * the issue is PARKED behind a human review gate, its open descendants are
 * queued, and nothing underneath it can be claimed until somebody approves.
 * Mirrors src/core/types.ts, including the position in the list — `board`
 * renders columns in this order.
 */
export const ISSUE_STATUSES = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "awaiting_approval",
  "done",
  "blocked",
  "cancelled",
] as const;
/** The eight ids staple ships. */
export type BuiltinIssueStatus = (typeof ISSUE_STATUSES)[number];

/**
 * Column order on the board and the order the old page listed things in — and,
 * through `GROUP_ORDER` and the Status filter, the order statuses are enumerated
 * in EVERYWHERE.
 *
 * `awaiting_approval` sits DIRECTLY AFTER `in_review` (Q2, STA-144), which is
 * where `ISSUE_STATUSES` puts it and where the lifecycle puts it: in_review is
 * work a human is reading, awaiting_approval is work a human is deciding on, and
 * a reader scanning group headers should meet them as the pair they are. It is
 * also exactly where the server's category tiering lands it — `gated` sits
 * between `review` and `blocked` in the list rank — so this seed and
 * `configuredGroupOrder()` agree on a default workspace, which is what
 * `lib/settings.test.ts` pins.
 *
 * ── WHY THIS IS STILL THE BUILT-IN UNION, AND WHAT IT COSTS ───────────────────────────
 *
 * `src/core/types.ts` widened `IssueStatus` to `string` in O7a, and this mirror SHOULD
 * follow — a configured id is not knowable at compile time. O7b deliberately did not,
 * and the reason is mechanical rather than a preference.
 *
 * Widening it here forces exactly one edit outside this file that cannot be avoided from
 * inside it: `views/tree/TreeGrid.tsx` reads `STATUS_LABEL[group.status]`, and
 * `STATUS_LABEL` is declared `Record<IssueStatus, string>` in
 * `components/task-list/model.ts`. Widen the key and that record grows an index
 * signature, so under `noUncheckedIndexedAccess` the lookup becomes `string | undefined`
 * and the `label` prop stops accepting it. Both files belong to the O3 chain, which is
 * live on another branch this sprint; a one-token change in the middle of them buys a
 * merge conflict for a type-level improvement with no runtime effect.
 *
 * Nothing is broken by leaving it. Values arrive off the wire through `request<T>()`,
 * which casts rather than validates, so a custom status flows through every surface at
 * runtime today — and everything that has to REASON about one (`lib/settings.ts`, the
 * settings editor, `StatusIcon`, `StatusBadge`) takes `StatusId` below, which is a
 * string. What the union costs is honesty in the type, not behaviour.
 *
 * TO FINISH IT — one commit, after O3 lands, four lines:
 *   1. `export type IssueStatus = StatusId;`
 *   2. `OPEN_STATUS_ORDER` / `RESOLVED_STATUSES` are already `readonly StatusId[]`.
 *   3. `TreeGrid.tsx`: `STATUS_LABEL[group.status] ?? statusLabel(group.status)`.
 *   4. `GraphView.tsx`: key `MINIMAP_COLORS` off `statusCategory(...)`.
 */
export type IssueStatus = BuiltinIssueStatus;

/**
 * A status id AS SERVED — any string, because the vocabulary is workspace data.
 *
 * This is the type every O7 surface speaks. It is separate from `IssueStatus` only for
 * the transitional reason argued above; when that union widens, this becomes its alias
 * and every signature below is already correct.
 */
export type StatusId = string;
/** A kind id — a string for exactly the reason `StatusId` is one. */
export type KindId = string;

/**
 * Group-header order for a DEFAULT workspace. The live answer is
 * `configuredGroupOrder()` in lib/settings.ts, which is what a surface that has
 * fetched `/api/settings` must ask; this is the seed it falls back to before the
 * fetch resolves, and it is byte-identical to what `store.statusOrder()` produces
 * for a default workspace.
 *
 * Still typed `IssueStatus[]` rather than `StatusId[]`, and for the same reason the
 * union survives above: `views/tree/tree-model.ts` declares
 * `GROUP_ORDER: readonly IssueStatus[] = [...OPEN_STATUS_ORDER, ...RESOLVED_STATUSES]`,
 * so widening the element type here breaks a file O3 owns. It widens with the union,
 * in the same one commit.
 */
export const OPEN_STATUS_ORDER: readonly IssueStatus[] = [
  "in_progress",
  "in_review",
  "awaiting_approval",
  "blocked",
  "todo",
  "backlog",
];

/** Where a review gate is in its life. Mirrors `GateState` in src/core/types.ts. */
export const GATE_STATES = ["pending", "approved", "changes_requested"] as const;
export type GateState = (typeof GATE_STATES)[number];

/**
 * The review gate ON an issue (STA-143), mirroring `IssueGate` in
 * src/core/types.ts. A SIBLING of the issue on the wire for the same reason
 * `claim` is one.
 *
 * `state: "pending"` is the only one that parks the parent and queues the
 * subtree; the other two are history, kept so a surface can still say who
 * decided what and when.
 */
export interface IssueGate {
  state: GateState;
  owner: string;
  requestedBy: string | null;
  requestedAt: string;
  resolvedBy: string | null;
  resolvedAt: string | null;
}

/**
 * The gate an issue is QUEUED BEHIND, mirroring `QueuedBy` in src/core/types.ts.
 * Derived server-side by walking ancestors; the UI must never recompute it.
 *
 * Non-null means checkout is refused. `gate` and `queuedBy` are complementary
 * and at most one is ever set on a row: one says "holds a queue", the other says
 * "stands in one".
 */
export interface QueuedBy {
  identifier: string;
  owner: string;
}

export const RESOLVED_STATUSES: readonly IssueStatus[] = ["done", "cancelled"];

/**
 * The BUILT-IN issue kinds — the seed of `workspace_kinds`, O7a (STA-140).
 * Like the statuses, the live list is served; this is what it starts as.
 */
export const ISSUE_KINDS = ["epic", "task", "bug", "chore", "spike"] as const;
export type BuiltinIssueKind = (typeof ISSUE_KINDS)[number];
/** A kind id, as served. */
export type IssueKind = KindId;
export const DEFAULT_ISSUE_KIND = "task";

/**
 * Sort/group rank for the seeded kinds — what a view grouping a board or a list
 * by kind orders its buckets on (O1c). Mirror of `KIND_RANK` in core/types.ts.
 *
 * A configured kind the operator added is absent here. Sort it LAST rather than
 * first (`KIND_RANK[k] ?? ISSUE_KINDS.length`): a value this mirror has never
 * heard of belongs at the bottom of the list, not the top of everyone's board.
 */
export const KIND_RANK: Readonly<Record<string, number>> = Object.fromEntries(
  ISSUE_KINDS.map((kind, index) => [kind, index]),
);

/**
 * The eight status CATEGORIES — fixed, non-configurable, and the thing every
 * behaviour keys off (src/core/types.ts `STATUS_CATEGORIES`).
 *
 * This is the constant that makes a custom status renderable. Colour and glyph are a
 * property of the CATEGORY, never of the id, so a workspace that adds `pairing` in
 * `active` gets the in_progress half-ring and the in_progress hue without a single new
 * token — see styles/app.css and components/task-list/StatusIcon.tsx.
 *
 * `/api/settings` serves the same list back on every response; this copy is the
 * fallback for a surface rendering before that fetch resolves.
 */
export const STATUS_CATEGORIES = [
  "unstarted",
  "ready",
  "active",
  "review",
  "gated",
  "blocked",
  "done",
  "cancelled",
] as const;
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];

/** Categories that mean "finished", in either direction. */
export const RESOLVED_CATEGORIES: readonly StatusCategory[] = ["done", "cancelled"];

/**
 * The mirror of core's `VOCABULARY_ID_PATTERN`: lowercase snake_case, starting with a
 * letter, at most 32 characters.
 *
 * Ids are interpolated into `IN (…)` and `CASE` SQL fragments the store builds per query,
 * they are dictionary keys on the wire, and they end up in URLs — a closed character set
 * is what makes all three safe at once. It is mirrored here, in the leaf module with no
 * imports, so the settings editor can say what is wrong BEFORE the round trip. The store
 * still refuses independently, and its sentence is the one a refusal renders.
 */
export const VOCABULARY_ID_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;

/** One configured status row, in configured order. Mirrors core `WorkspaceStatus`. */
export interface WorkspaceStatus {
  id: string;
  label: string;
  category: StatusCategory;
  sortOrder: number;
  /** True for a row staple seeded. Informational — built-ins are editable. */
  isBuiltin: boolean;
}

/** One configured kind row, in configured order. Mirrors core `WorkspaceKind`. */
export interface WorkspaceKind {
  id: string;
  label: string;
  sortOrder: number;
  isBuiltin: boolean;
}

/**
 * One edit in an ordered `/api/settings` batch — the wire mirror of core's
 * `VocabularyOp`, and the same shape MCP's `update_statuses` takes.
 *
 * A BATCH rather than a verb per request because "add `pairing` and put it after
 * `in_progress`" is one intention, and splitting it over two round trips leaves a
 * window where every list in the workspace is visibly wrong.
 */
export type VocabularyOp =
  | { op: "add"; id: string; label?: string; category?: StatusCategory; after?: string | null }
  | { op: "rename"; id: string; label: string }
  | { op: "recategorize"; id: string; category: StatusCategory }
  | { op: "reorder"; ids: string[] }
  | { op: "remove"; id: string; migrateTo?: string | null };

/**
 * What GET /api/settings answers — and what POST answers too, identically.
 *
 * The two being the SAME envelope is the point: after a write the editor re-derives
 * from the response rather than merging it into a list it fetched earlier, which is
 * where a settings screen usually stops matching what the store believes.
 */
export interface WorkspaceSettings {
  workspace: string;
  /** CONFIGURED order — what the settings editor's drag produces and paints. */
  statuses: WorkspaceStatus[];
  kinds: WorkspaceKind[];
  /**
   * GROUP-HEADER AND SORT ORDER — `store.statusOrder()`, computed server-side.
   *
   * Not the same list as `statuses` and deliberately so. It tiers by CATEGORY (active,
   * review, gated, blocked, ready, unstarted, done, cancelled) and lets the configured
   * order break ties inside a tier, which is the identical rank the store's own SQL
   * `CASE` fragment sorts rows by. A client that re-derived the tiering would be a
   * second authority on it, and the first disagreement would be a group header sitting
   * above rows sorted the other way.
   *
   * For a default workspace it is byte-identical to `[...OPEN_STATUS_ORDER,
   * ...RESOLVED_STATUSES]`, which is what makes it a drop-in for tree-model's
   * `GROUP_ORDER`.
   */
  groupOrder: StatusId[];
  /** `groupOrder` minus the resolved categories. */
  openOrder: StatusId[];
  /** The agent inbox's pickup tiers, for a surface that wants to mirror them. */
  pickupOrder: StatusId[];
  categories: StatusCategory[];
  /** Categories the code writes into: the last member of one may not be removed. */
  requiredCategories: string[];
  /**
   * How many issues still carry each id. What makes the migrate-to picker REQUIRED
   * rather than merely offered — the store still owns the refusal.
   */
  usage: { statuses: Record<string, number>; kinds: Record<string, number> };
}
export const ISSUE_PRIORITIES = ["critical", "high", "medium", "low"] as const;
export type IssuePriority = (typeof ISSUE_PRIORITIES)[number];

export type CommentAuthorType = "user" | "agent" | "system";

/** What `POST /api/void/preview` answers (src/core/void-store.ts `VoidPreview`). */
export interface VoidPreview {
  root: { id: string; identifier: string; title: string; kind: string };
  /** The record and everything under it, a parent before its children. */
  records: Array<{ id: string; identifier: string; title: string; kind: string; from: string; to: string }>;
  /** Why it is refused, by record; empty when it may be voided. */
  blockers: Array<{ identifier: string; title: string; problems: string[] }>;
  /** What leaves the rest of the workspace, as sentences. */
  removes: string[];
  fingerprint: string;
}

/** One record whose scaffold is undone (src/core/unscaffold.ts `UnscaffoldedRecord`). */
export interface UnscaffoldedRecord {
  id: string;
  title: string;
  /** Its ticket number before; null on an idea that holds none. */
  identifier: string | null;
  /** Its permanent idea number, which it goes back to. */
  number: string | null;
  becomesIdea: boolean;
}

/** What `POST /api/unscaffold/preview` answers (src/core/unscaffold.ts `UnscaffoldPreview`). */
export interface UnscaffoldPreview {
  root: UnscaffoldedRecord;
  /** The sub-ideas scaffolded under it as child epics, undone with it. */
  subIdeas: UnscaffoldedRecord[];
  /** Every task the scaffolds made, voided. */
  records: VoidPreview["records"];
  blockers: VoidPreview["blockers"];
  /** What else goes, and what the scaffold touched and this leaves, as sentences. */
  removes: string[];
  keeps: string[];
  fingerprint: string;
}

interface RetractedItem {
  issueId: string;
  identifier: string;
  title: string;
}

/** What taking one actor's work back does, or did (src/core/actor-retraction.ts `ActorRetractionResult`). */
export interface ActorRetraction {
  actor: string;
  since: string;
  until: string | null;
  /** The records left standing, by number. */
  except: string[];
  records: Array<RetractedItem & { records: VoidPreview["records"]; others: Array<{ identifier: string; title: string; createdBy: string | null }> }>;
  scaffolds: Array<RetractedItem & Pick<UnscaffoldPreview, "root" | "subIdeas" | "records" | "removes" | "keeps">>;
  comments: Array<RetractedItem & { commentId: string; at: string; excerpt: string; warning: string | null }>;
  documents: Array<RetractedItem & { key: string; revision: number; to: number | null; toAuthor: string | null }>;
  covered: { comments: number; documents: number };
  /** Theirs on the tasks of an undone scaffold, which do not come back. */
  onTasks: { comments: number; documents: number };
  /** What somebody else, or they at another time, wrote on the records that go. */
  hidden: Array<RetractedItem & { kind: "comment" | "document" | "file"; what: string; by: string | null; at: string }>;
  removes: string[];
  left: Array<RetractedItem & { what: string; why: string }>;
  changes: { items: Array<{ kind: string; identifier: string | null; title: string | null; count: number; at: string }>; groups: number; total: number; disclosure: string };
}

/** What `POST /api/retract-actor/preview` answers. */
export interface ActorRetractionPreview extends ActorRetraction {
  /** `leave`: leaving it standing clears it. Else `needs` is what has to happen first. */
  blockers: Array<VoidPreview["blockers"][number] & { leave: boolean; needs: string | null }>;
  fingerprint: string;
}

export interface Issue {
  id: string;
  /**
   * Its ticket number, or an unpromoted idea's idea number (`I-STA-12`). An idea an earlier build
   * left under a draft has none: the server sends null with `draft: true`, and the page addresses it by `id` (`getIssue`).
   */
  identifier: string;
  /** An unpromoted idea with no number yet (an earlier build's draft). */
  draft?: boolean;
  /** A plan record's permanent idea number: an idea's identifier, kept once it is promoted. Absent on other issues. */
  ideaNumber?: string;
  title: string;
  description: string | null;
  status: IssueStatus;
  statusVersion: number;
  /** Declared kind (STA-124). Never null — the column is NOT NULL with a default. */
  kind: IssueKind;
  priority: IssuePriority;
  parentId: string | null;
  depth: number;
  assignee: string | null;
  createdBy: string | null;
  labels: string[];
  acceptanceCriteria: string[] | null;
  blockParentUntilDone: boolean;
  pickupHold?: { owner: string; action: string };
  /** Present only on a voided record: who declared it should never have existed, when and why, and the id of the record it was voided with. */
  voided?: { at: string; by: string | null; reason: string | null; root: string };
  unblockOwner: string | null;
  unblockAction: string | null;
  originKind: string;
  originId: string | null;
  idempotencyKey: string | null;
  checkoutAgent: string | null;
  checkoutAt: string | null;
  blockedTransitionAt: string | null;
  /** The files or globs the ticket declares it will change (`staple update --paths`). Absent when none. */
  paths?: string[];
  /**
   * Plan-time estimate in seconds. STORED, unlike everything in `IssueTiming`
   * below, so it belongs on the entity — it is a fact somebody asserted, not a
   * reading off a clock.
   *
   * null means "no estimate recorded", which is NOT the same as zero. Anything
   * rendering this must say the first thing rather than draw the second.
   */
  estimatedSeconds: number | null;
  /**
   * The project this issue is filed under — a `Project.id` — or null for none
   * (migration 009). Optional on the TYPE and always present on the WIRE, the
   * discipline `IssueRow.deps` follows: a fixture that has no opinion about
   * projects passes nothing, and every reader treats absent as null.
   */
  projectId?: string | null;
  startedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Estimate vs actual, mirroring `IssueTiming` in src/core/types.ts.
 *
 * A SIBLING of the issue on the wire, for exactly the reason `ClaimActivity` is
 * one: it is derived against the server's data at response time. The UI never
 * recomputes it and never ticks it forward locally — it re-reads it on the
 * existing fingerprint poll, the same way the claim durations are re-read.
 *
 * The actual is a sum of reconstructed `in_progress` INTERVALS, so blocked and
 * parked windows cost nothing, and an open interval is counted through the
 * holder's last activity rather than through `now`. That is why a page can now
 * say "idle" instead of "still running" about a task whose agent went quiet: the
 * server hands it the instant the clock stopped (`countedThrough`).
 *
 * Every nullable number distinguishes "not recorded" from "recorded as nothing".
 * `childrenEstimatedSeconds` is null when NO direct child carries an estimate,
 * so a parent view prints "no estimates recorded" instead of a fabricated 0 and
 * a delta computed against it.
 *
 * Rollups cover DIRECT children, and each child contributes its own headline —
 * so the totals equal the sum of the rows a parent view actually lists.
 */
export interface IssueTiming {
  /** Echo of `Issue.estimatedSeconds`; null when none was recorded. */
  estimatedSeconds: number | null;
  /**
   * Seconds this issue itself was in_progress, EXCLUDING intervals opened by a
   * derived flip of ANY rung. Usually null for an epic — nobody claims an
   * epic, they claim its children.
   */
  ownActiveSeconds: number | null;
  /**
   * The headline actual: `ownActiveSeconds` for a leaf, `childrenActiveSeconds`
   * for a parent (a parent has no independent stopwatch), null when cancelled or
   * never run.
   */
  activeSeconds: number | null;
  /** in_review time, deliberately NOT part of the actual; null when never reviewed. */
  reviewSeconds: number | null;
  /** True when the numbers fell back to the two-timestamp span — render "approx". */
  approximate: boolean;
  /**
   * The instant an open interval was counted through — never `now`. null when
   * nothing is accumulating, which is what lets the page stop saying "still
   * running" under an epic nobody is working.
   */
  countedThrough: string | null;
  /** Direct children only. 0 for a leaf. */
  childCount: number;
  childrenEstimatedSeconds: number | null;
  childrenActiveSeconds: number | null;
  /** Direct children per status; every status present, zeros included. */
  childStatusCounts: Record<IssueStatus, number>;
  /** The recursive plan for the subtree, beside the depth-1 fields above. */
  subtreePlan: SubtreePlan;
  /**
   * Agent work from worker attempts, replicated data only: the estimate ratio's actual. A
   * parent's is its children's sum. Null with a reason (never started, no attempt, cancelled).
   */
  workSeconds: number | null;
  /** `workSeconds / estimatedSeconds` for a done issue with its own estimate and exact work; else null. */
  estimateRatio: number | null;
  /** One quality state per record, and the reasons that produced it. */
  quality: TimingQuality;
}

/** `missing` > `reconstructed` > `approximate` > `timing-floor` > `exact`, mirroring core. */
export type WorkQualityState = "missing" | "reconstructed" | "approximate" | "timing-floor" | "exact";

/** Mirrors `TimingQuality` in src/core/types.ts (pinned in test/contract-ui-types.test.ts). */
export interface TimingQuality {
  work: {
    /** Null for a cancelled issue, which owes no work. */
    state: WorkQualityState | null;
    inputs: string[];
    /** Every reason that produced the state, highest precedence first. */
    reasons: string[];
    coverage: { known: number; total: number; partial: boolean } | null;
    missingInputs: string[];
  };
  wall: {
    state: "missing" | "approximate" | "exact" | null;
    inputs: string[];
    reasons: string[];
  };
}

/** The work states an analysis can exclude, and the elapsed states. */
export type WorkState = WorkQualityState;
export type WallState = "missing" | "approximate" | "exact";

/** A ratio over the members of the ratio population in `states`, mirroring core's `RatioAggregate`. */
export interface RatioAggregate {
  readonly states: WorkState[];
  readonly count: number;
  readonly workSeconds: number | null;
  readonly estimatedSeconds: number | null;
  readonly ratio: number | null;
  readonly coverage: { readonly known: number; readonly total: number; readonly partial: boolean };
  readonly missing: Record<string, string>;
}

/** One eligible record of a cohort. */
export interface CohortItem {
  readonly identifier: string;
  readonly title: string;
  readonly kind: string;
  readonly status: string;
  readonly completedAt: string | null;
  readonly estimatedSeconds: number | null;
  readonly workSeconds: number | null;
  readonly estimateRatio: number | null;
  readonly work: { readonly state: WorkQualityState; readonly reasons: string[] };
  readonly wall: { readonly state: WallState; readonly reasons: string[] };
}

/**
 * `GET /api/timing/quality`, mirroring `TimingQualityReport` in src/core/telemetry/cohort.ts
 * (pinned in test/contract-ui-types.test.ts): the quality states of the done leaves in a
 * filter, their coverage over that eligible population, and the ratio aggregates.
 */
export interface TimingQualityReport {
  readonly asOf: string;
  readonly filter: {
    readonly kind: string[] | null;
    readonly parent: string | null;
    readonly since: string | null;
    readonly include: WorkState[];
    readonly exclude: WorkState[];
    readonly excludeReasons: string[];
  };
  readonly population: {
    readonly issues: number;
    readonly eligible: number;
    readonly notEligible: { readonly parents: number; readonly open: number; readonly cancelled: number };
  };
  readonly work: {
    readonly counts: Record<WorkState, number>;
    readonly coverage: Record<WorkState, number> | null;
    readonly reasons: Record<string, number>;
    readonly missing: Record<string, string>;
  };
  readonly wall: {
    readonly counts: Record<WallState, number>;
    readonly coverage: Record<WallState, number> | null;
    readonly reasons: Record<string, number>;
    readonly missing: Record<string, string>;
  };
  readonly ratio: { readonly total: number; readonly parents: number; readonly exact: RatioAggregate; readonly admitted: RatioAggregate };
  readonly excluded: { readonly count: number; readonly counts: Partial<Record<WorkState, number>>; readonly reasons: Record<string, number> };
  readonly items: CohortItem[];
  readonly truncated: boolean;
  readonly nextCursor: string | null;
}

/** Where a `SubtreePlan.estimatedSeconds` came from. */
export type PlanSource = "own" | "descendants" | "none";

/**
 * The estimate rollup that survives an epic-of-epics, mirroring `SubtreePlan`
 * in src/core/types.ts. One rule keeps it from counting anything twice: an
 * issue contributes its own estimate if it has one, otherwise the sum of its
 * children's contributions — never both.
 */
export interface SubtreePlan {
  /** The effective (top-down) plan: own estimate if recorded, else `descendantsEstimatedSeconds`. */
  estimatedSeconds: number | null;
  source: PlanSource;
  /** The bottom-up plan: sum of the direct children's contributions (a cancelled child's own estimate drops out, live work beneath it counts); null when no live descendant has one. */
  descendantsEstimatedSeconds: number | null;
  /** Planned units: descendants at any depth whose own estimate is a term of the bottom-up sum. */
  contributingCount: number;
  /** Unplanned units: live descendants with no live work beneath, no estimate and no estimated ancestor beneath this issue. */
  unplannedCount: number;
  /** Descendants at any depth, whatever their status. 0 for a leaf. */
  totalCount: number;
}

/**
 * Derived liveness for a HELD issue, mirroring `ClaimActivity` in src/core/types.ts.
 *
 * Not part of `Issue`, on either side of the wire: `heldSeconds` and `idleSeconds` are
 * readings taken against the server's clock at response time, and freezing a clock
 * reading into an entity is a lie waiting to happen. Every surface attaches it as a
 * SIBLING field, and it is null whenever nobody holds the issue.
 *
 * `lastActivityAt` is the newest of the checkout itself and anything the HOLDER did on
 * that issue afterwards. Another agent commenting on your ticket does not make you look
 * alive — which is the whole reason this number can be trusted to mean "silent".
 *
 * The UI never recomputes these. It re-reads them: see lib/claim.ts.
 */
export interface ClaimActivity {
  heldBy: string;
  checkoutAt: string;
  lastActivityAt: string;
  /** Wall-clock seconds since the claim was taken. */
  heldSeconds: number;
  /** Wall-clock seconds since the holder last did anything here. */
  idleSeconds: number;
  /**
   * How exclusive the claim is: `"local"` = this database only, `"lease"` = a
   * fenced server lease is held and the claim is globally exclusive.
   *
   * An unconnected workspace always reports `"local"`, which is every workspace
   * until somebody runs `staple cloud connect`. A UI must not render a badge for
   * `"local"` — it is the norm, and decorating the norm is how a page acquires
   * cloud furniture on a machine that has no cloud.
   */
  scope: ClaimScope;
  /** The lease behind `scope: "lease"`. Null whenever scope is `"local"`. */
  lease: ClaimLease | null;
}

/** Mirrors `ClaimScope` in src/core/cloud/lease-store.ts. */
export type ClaimScope = "local" | "lease";

/** Mirrors `ClaimLease` in src/core/cloud/lease-store.ts. */
export interface ClaimLease {
  fencingToken: number;
  /** When the SERVICE says the lease expires. The browser's clock has no say. */
  serverExpiresAt: string;
}

/**
 * What `inbox()` adds on top of an issue.
 *
 * `claim` is attached by the server ONTO each inbox entry (it spreads the liveness in
 * beside the issue's own fields) rather than sitting beside it as it does on IssueRow.
 * The two endpoints genuinely differ in shape here; this type follows the wire.
 */
/**
 * A child that is blocking its parent, with the descriptor the CHILD was blocked
 * with (STA-98).
 *
 * A parent whose `blocked` was derived from its children deliberately carries no
 * `unblockOwner`/`unblockAction` of its own — copying them onto the parent would
 * be a second copy that goes stale the moment the child moves. So the parent
 * borrows the child's at render time, and this is what it borrows.
 */
export interface BlockingChild {
  identifier: string;
  title: string;
  unblockOwner: string | null;
  unblockAction: string | null;
}

export interface InboxIssue extends Issue {
  band?: EffectiveQueueRow["band"] | null;
  followUp?: EffectiveQueueRow["followUp"];
  ridesWith?: string | null;
  unresolvedBlockers: string[];
  claim: ClaimActivity | null;
  /**
   * Latest worklog, or null when nothing has been checkpointed. Spread onto the entry
   * beside `claim` because that is the shape this route has — see the note above.
   * Optional here for the same reason it is optional on `IssueRow`.
   */
  worklog?: WorklogSummary | null;
  /** Blocked open children, when this row is in the blocked bucket. */
  derivedBlockers: BlockingChild[];
  /**
   * The gate pair (STA-143). Spread onto the entry beside `claim`, following the
   * wire like everything else on this type.
   *
   * Optional HERE for the reason `worklog` is: fixtures and synthesised rows
   * have no opinion about gates, and a required field would be a pair of nulls
   * in every one of them. The SERVER always sends both.
   */
  gate?: IssueGate | null;
  queuedBy?: QueuedBy | null;
  /**
   * The pickup queue's two numbers (STA-168), following the wire like everything
   * else on this type. `position` is EFFECTIVE order — what checkout enforces
   * under `strict` — and is null for a container, which is never a pickup
   * target; `planPosition` is where a human put it, or the queued container it
   * came from. Optional for the same reason `gate` is: a fixture has no opinion
   * about the queue, and the server always sends both.
   */
  position?: number | null;
  planPosition?: number | null;
}

export interface IssueComment {
  id: string;
  issueId: string;
  author: string;
  authorType: CommentAuthorType;
  body: string;
  idempotencyKey: string | null;
  deletedAt: string | null;
  createdAt: string;
}

/** A comment taken out of what agents read: `deletedAt` says when. */
export interface RetractedComment extends IssueComment {
  retractedBy: string | null;
  retractionReason: string | null;
}

export interface IssueDocumentMeta {
  issueId: string;
  key: string;
  currentRevision: number;
  title: string | null;
  updatedAt: string;
  /** The head revision is an instruction document, handed to every ticket beneath this issue. */
  instructions: boolean;
  /** Only present when the server was asked for bodies. */
  body?: string;
}

/** Mirror of `core/instructions.ts`. */
export type InstructionSourceKind = "self" | "parent" | "milestone" | "run";

export interface InstructionSource {
  kind: InstructionSourceKind;
  ref: string | null;
  issueId: string | null;
  title: string | null;
  runId: string | null;
}

/** One instruction that reaches an issue: what `instructions` on the detail and agent context carry. */
export interface ResolvedInstruction {
  key: string;
  revision: number | null;
  title: string | null;
  body: string;
  author: string | null;
  updatedAt: string | null;
  source: InstructionSource;
  effective: boolean;
  shadowedBy: InstructionSource | null;
}

export interface RunInstruction {
  key: string;
  body: string;
}

export interface InstructionChange {
  seq: number;
  ref: string | null;
  issueId: string;
  key: string;
  revision: number | null;
  instructions: boolean;
  actor: string | null;
  at: string;
}

/**
 * The document key agents checkpoint under, and the ONE place the app writes that
 * string down.
 *
 * A hand-kept mirror of `WORKLOG_KEY` in src/core/types.ts, for the same reason
 * everything else in this file is one: the app cannot import Node-only `src/core`.
 * If the canonical value there changes, change it here.
 *
 * Every app-side module that needs the key should import it from HERE rather than
 * declaring its own — including `lib/worklog.ts`, which STA-108's spec §5d originally
 * nominated as the owner. A second literal is the exact grep-across-files problem the
 * constant exists to prevent, and this module is pure and import-free, so a relative
 * import of it stays typecheckable from `test/` under the Node tsconfig.
 */
export const WORKLOG_KEY = "worklog";

/**
 * The server's summary of the latest worklog, mirroring `WorklogSummary` in
 * src/core/types.ts. Attached by `/api/issues` and `/api/inbox` (STA-113).
 *
 * This is NOT a second reading of claim liveness and must never be rendered as one.
 * `claim.lastActivityAt` says the holder did something; `updatedAt` says the holder
 * left a handoff. An agent who is busy and has stopped checkpointing looks live on the
 * first and stale on the second, and that gap is the entire point of the field.
 *
 * Read it, never recompute it: like the claim durations, this is a server reading
 * refreshed by the fingerprint poll, not something the page ticks locally.
 */
export interface WorklogSummary {
  /** `WORKLOG_KEY` today. A field, not an assumption — do not hardcode it in a view. */
  key: string;
  /** How many checkpoints exist, not merely whether one does. */
  revisions: number;
  /** ISO-8601. The ONE freshness reading. */
  updatedAt: string;
  /** Author of the current revision; null when the writer did not sign it. */
  author: string | null;
}

export interface IssueDocument {
  key: string;
  revision: number;
  body: string;
  title: string | null;
  author: string | null;
  createdAt: string;
  /** Present when the body is base64 evidence (`core/legacy-evidence.ts`). */
  evidence?: DocumentEvidence;
}

/**
 * A document an agent wrote as a `Media type:` + `SHA-256:` header over base64.
 * Only `verified` has bytes worth showing: `GET /api/document-file` refuses the rest.
 */
export interface DocumentEvidence {
  status: "verified" | "sha256_mismatch" | "type_mismatch" | "undecodable";
  declaredMediaType: string;
  declaredSha256: string;
  mediaType: string | null;
  sha256: string | null;
  size: number | null;
  problem: string | null;
  /** What the file downloads as: `evidence-before-png` holding a PNG is `evidence-before.png`. */
  filename: string;
}

/**
 * One entry in a document's history, as GET /api/revisions returns it (newest first).
 * Mirrors store.listDocumentRevisions().
 */
export interface DocumentRevision {
  revision: number;
  author: string | null;
  changeSummary: string | null;
  createdAt: string;
  /** This revision retracted the document; its summary is the reason. Absent from an older server. */
  retracted?: boolean;
}

/** A retracted document of a ticket. Mirrors `core/document-retraction.ts`. */
export interface RetractedDocument {
  key: string;
  title: string | null;
  /** The revision that retracted it. */
  revision: number;
  by: string | null;
  at: string;
  reason: string | null;
  /** The revision a restore copies forward. */
  restores: number | null;
}

export interface StapleEvent {
  seq: number;
  kind: string;
  issueId: string | null;
  actor: string | null;
  payload: Record<string, unknown>;
  dedupKey: string | null;
  createdAt: string;
  /** The member whose device made the change; only in a shared workspace with a member list. */
  member?: MemberRef;
}

/**
 * A member as an event names one: from the server-stamped origin device, so it cannot be
 * typed in. Mirrors `MemberRef` in src/core/cloud/member-lens.ts.
 */
export interface MemberRef {
  memberId: string;
  name: string;
  /** Removed members still name their history; drawn muted. */
  removed: boolean;
}

/**
 * This machine's copy of a shared workspace's member list, exactly as
 * `src/core/cloud/members-cache.ts` stores it. `GET /api/members-cache` answers it (or
 * null: not a shared workspace here), and the members routes answer the same shape after
 * refreshing it from the service. One shape, one name: see `CloudMemberList`.
 */
export type UiMembersCache = CloudMemberList;

/** A relation as the detail endpoint returns it: identifier + enough to render a chip. */
export interface IssueRef {
  identifier: string;
  title: string;
  status: IssueStatus;
}

/** A finding and the ticket it was found in: a blocker while it blocks that ticket or a scope above it. */
export interface FindingRef extends IssueRef {
  disposition: "blocker" | "follow-up";
}

/** The idea and breakdown row Scaffold made a ticket from (core/plan-provenance.ts). */
export interface ScaffoldedFromRef {
  ideaId: string;
  ideaNumber: string | null;
  /** The idea's ticket number since it became the epic; null while it is an idea. */
  identifier: string | null;
  title: string;
  rowId: string;
  /** The row's key as the breakdown holds it now; null once the row was removed. */
  rowKey: string | null;
  /** Set when an idea above its idea went back to exploring (or raw) or was dropped since; absent from an older server. */
  parentUnsettled?: { ideaId: string; ideaNumber: string | null; identifier: string | null; title: string; maturity: "raw" | "exploring" | "dropped" } | null;
}

/** An idea a ticket's work sparked. */
export interface SparkedIdeaRef {
  id: string;
  ideaNumber: string | null;
  identifier: string | null;
  title: string;
  maturity: string | null;
}

/** A blocker living in another workspace file, resolved through the hub. */
export interface CrossBlocker {
  identifier: string;
  workspace: string;
  /** null means the workspace file is not on this machine. */
  status: string | null;
  resolved: boolean;
  unresolvable: boolean;
}

// ---------- endpoint payloads ----------

export type UiMode = "workspace" | "hub";

export interface WorkspaceRef {
  slug: string;
  prefix: string;
}

/** GET /api/bootstrap */
export interface Bootstrap {
  /** Whether planning is set up in each workspace. Not an experiment: those are in `labs`. */
  features?: Record<string, { planning: boolean }>;
  /** Every Labs experiment's effective value, `id -> on`: this computer's, and each workspace's. */
  labs?: { computer: Record<string, boolean>; workspaces: Record<string, Record<string, boolean>> };
  mode: UiMode;
  workspaces: WorkspaceRef[];
  /** Which workspace a fresh hub page opens on (`machine.startupWorkspace`). */
  startupWorkspace?: string;
  /** The order of the navigation saved for this computer (`machine.navigation`); empty for the default. */
  navigation?: string;
  /** The page origins the server accepts writes from (its Origin check). */
  writeOrigins?: string[];
  /** The computer the server runs on, and whether this page is open from another device. */
  host?: { name: string; remote: boolean };
  /** A digest of this computer's list of workspaces (all-workspaces server; null otherwise). */
  registryVersion?: string | null;
  /** Where this computer's All workspaces page is, from a single-workspace page; null when unknown or here. */
  allWorkspaces?: { url: string; reachable: boolean } | null;
}

/**
 * The part of `POST /api/hub/workspaces/inspect`'s verdict the shell reads (the whole verdict is
 * `WorkspaceVerdict` in src/onboarding/workspace-inspect.ts): which kind of folder it is, whether
 * an add would act on it, why, and the workspace it holds.
 */
export interface WorkspaceVerdictLite {
  classification: string;
  actionable: boolean;
  reason: string;
  workspace: { slug: string; prefix: string } | null;
}

/** GET /api/poll — the whole auto-refresh contract, one string. */
export interface Poll {
  fingerprint: string;
  /**
   * 30-second clock bucket read from the `x-staple-clock` response header on `GET /api/poll`
   * while any workspace has active, review or gated work, else null. Decoupled from `fingerprint`
   * so elapsed/idle clocks tick locally without triggering a full refetch.
   */
  clock?: number | null;
  /** The list's digest on an all-workspaces server; the fingerprint already carries it. */
  registryVersion?: string | null;
  /** The build that answered and where its update is (lib/update.ts). Absent from an older server. */
  runtime?: import("./update-types.js").RuntimePoll;
}

/**
 * A pull request linked to an issue, as the row's PR slot (V5 §9) draws it. `/api/issues`
 * builds these from the integrations link store (`rowPullRequests`, core/integrations/
 * pr-discovery.ts): every linked GitHub pull request, one whose state was never read drawn as
 * `unknown`. The row renders nothing at all when the array is absent or empty.
 */
export interface PullRequestRef {
  provider: "github" | "gitlab" | "bitbucket";
  /** Display number, e.g. 1423 for #1423. */
  number: number;
  /** Absolute URL to the PR. Opened in a new tab; never fetched by the UI. */
  url: string;
  /** `unknown` while no state was read on this machine or shared (linked by URL, or synced without context). */
  state: "draft" | "open" | "merged" | "closed" | "unknown";
  /** Optional; tooltip only. */
  title?: string | null;
  /** How the head commit's checks stand; absent when none were read, and for a merged or closed pull request. */
  checks?: "passing" | "failing" | "pending";
  /** On a parent's row, the tickets of its subtree this pull request is linked on; absent on a leaf's. */
  tickets?: string[];
  /** ISO-8601. Optional; tooltip only. */
  updatedAt?: string | null;
}

/**
 * A parent row's whole subtree set, counted (core/integrations/pr-discovery.ts). The row
 * carries only the first of its pull requests; these say how many there are in all.
 */
export type PullRequestCounts = RowPullRequestCounts;

/** GET /api/issues */
/**
 * What this row is waiting on, and what is waiting on it — O6 (STA-138).
 *
 * IDENTIFIERS, NOT COUNTS. They cost the same query server-side and they are what lets a
 * badge's tooltip name what it is counting without a second fetch. A count is `.length`.
 *
 * Both lists are already FILTERED to what still matters: `blockedBy` holds blockers that are
 * not resolved, `blocks` holds dependents that are still open. That filtering happens in SQL,
 * once for the page, because the alternative is every surface re-deriving "does done count"
 * and one of them eventually getting it wrong.
 *
 * Titles and statuses are deliberately absent. The badge does not need them; the Dependencies
 * dialog does, and it fetches `/api/issue` on open — which is the endpoint that already has
 * them. Putting them here would multiply the list payload to serve a dialog most rows never
 * open.
 */
export interface IssueDeps {
  /** Unresolved blockers. `[]` means nothing is in the way. */
  blockedBy: string[];
  /** Open issues this one blocks. `[]` means nothing is waiting on it. */
  blocks: string[];
}

/**
 * WHETHER AN AGENT COULD TAKE THIS ROW RIGHT NOW — R4b (STA-187), design/queue.md "Policy".
 *
 * Five words, one per row, first match wins, mirroring the resolver's eligibility ladder:
 * `gated` and `blocked` are the hard constraints it names before anything else, `claimed`
 * is somebody else already inside the work, and what is left is takeable. `queued` is the
 * one the browser cannot derive on its own — it means "eligible, but the plan puts another
 * row first", and order is the resolver's knowledge.
 *
 * A resolved row has NO pickup state (`null`): finished work is not waiting for anything and
 * saying it is "not pickable" would file it beside work that is stuck.
 */
export const PICKUP_STATES = ["pickable", "queued", "waiting", "gated", "in_flight"] as const;
export type PickupState = (typeof PICKUP_STATES)[number];

export interface IssueRow {
  workspace: string;
  issue: Issue;
  /** Liveness of the holder, or null when the issue is not held. One batched query per workspace. */
  claim: ClaimActivity | null;
  /**
   * Latest worklog, or null when nothing has been checkpointed (STA-113). One batched
   * query per workspace, exactly like `claim`.
   *
   * A SIBLING of `issue` and not a field on it, for the reason given on `pullRequests`
   * below: a different clock than the entity.
   *
   * The SERVER always sends this field — `/api/issues` writes an explicit null rather
   * than omitting it, and `test/ui-worklog-summary.test.ts` pins that. It is optional
   * HERE for the reason §5c of the STA-108 spec gives: a caller that has no summary
   * (a fixture, a synthesised row) passes nothing, and every view is then obliged to
   * *check* the field rather than assume it — which is the same discipline that keeps
   * a missing worklog from ever rendering as a present-but-empty one.
   */
  worklog?: WorklogSummary | null;
  /**
   * Dependency edges, as a SIBLING of `issue` for the same reason `claim` is one: these are
   * relations, not fields, and freezing them onto the entity would be a copy that goes stale
   * the moment an edge moves.
   *
   * Optional on the TYPE and always present on the WIRE. Optional because three other places
   * construct an `IssueRow` (fixtures, the palette's synthesised rows, tests) and none of
   * them has an opinion about dependencies; a required field there would be six `deps: {
   * blockedBy: [], blocks: [] }` literals saying nothing.
   */
  deps?: IssueDeps;
  /**
   * The issue id of the milestone this row is a DIRECT member of, or null. Membership is a
   * relation, not a parent link, so `issue.parentId` never carries it; the list reads this to
   * nest a parentless member under its milestone. Optional for the reason `deps` is.
   */
  milestoneId?: string | null;
  /**
   * The horizon this row's work belongs to: its milestone (put there or derived from the
   * plan), else its nearest ancestor's, when that milestone is a horizon. The ◇ chip, the
   * Horizon grouping and the horizon filter all read it. Optional for the reason `deps` is.
   * With the unified workflow on it is read on its own axis: a row put in a plain milestone
   * keeps the horizon of the epic above it.
   */
  horizon?: RowHorizon | null;
  /**
   * The unified workflow's milestone axis, present only while it is on: every plain milestone
   * this row or an ancestor is a member of, nearest first, never a horizon. `via` names the
   * ancestor that is the member, null for the row itself.
   */
  milestones?: RowMilestone[];
  /** Where the ticket is in its flow. Only on a row that wears a cue: an active ticket on a flow `flows.rowCue` shows. */
  flow?: import("../../../../core/flow-rows.js").RowFlow;
  /**
   * Linked pull requests, the ones still moving first (open, draft, unknown, merged, closed),
   * newest first within a state. Absent when the row has none — see `PullRequestRef`.
   *
   * A SIBLING of `issue` rather than a field on it, for the same reason `claim` is one:
   * this is externally sourced and refreshed on a different clock than the issue, and
   * freezing it into the entity would be a lie waiting to happen.
   */
  pullRequests?: PullRequestRef[];
  /**
   * On a parent's row only: counts by state over its whole subtree set, of which
   * `pullRequests` lists the first eight (failing checks first). `inside` counts the ones
   * only its descendants carry. Absent on a leaf's row and on a row with none.
   */
  pullRequestCounts?: PullRequestCounts;
  externalLinks?: ExternalRowSummary;
  /**
   * The review gate ON this row, and the gate this row is QUEUED BEHIND
   * (STA-143). Two SIBLINGS of `issue` rather than one wrapper: they are
   * complementary facts, at most one is ever non-null, and which one it is
   * changes what the row should say completely.
   *
   * Optional on the TYPE and always present on the WIRE, for the reason `deps`
   * gives above.
   */
  gate?: IssueGate | null;
  queuedBy?: QueuedBy | null;
  /**
   * WHERE THIS ROW SITS IN THE PICKUP PLAN — R2's queue, as a READING (STA-186).
   *
   * Two fields because R4c (STA-188) has to tell two things apart on the same row and the
   * queue contract keeps them apart: `queuePosition` is the EFFECTIVE position an actionable
   * row holds in the pickup queue, `planPosition` is the plan position a CONTAINER carries.
   * A row can have both, one, or neither.
   *
   * SIBLINGS of `issue`, like `claim` and `gate`, and for the same reason: the plan is a
   * relation on a different clock, and freezing it onto the entity would be a copy that goes
   * stale the moment somebody reorders the queue.
   *
   * OPTIONAL ON THE TYPE and supplied by `/api/issues` — the same discipline `deps` and
   * `worklog` follow, so a fixture or a synthesised row need not have an opinion and every
   * consumer is obliged to check rather than assume. `null` means "not in the plan", which is
   * NOT the same as position 0, and `lib/sort-modes.ts` treats absent and null identically.
   *
   * READ ONLY, EVERYWHERE IN THE UI. `design/queue.md` is explicit that presentation sort is
   * not the queue: the list may display and order by these numbers and may never set them.
   * The one write path is the queue's own API.
   */
  planPosition?: number | null;
  queuePosition?: number | null;
  /**
   * WHETHER THIS ROW CAN BE PICKED UP, AND WHY NOT — R4b (STA-187).
   *
   * The queue resolver's own answer, as one word. It is a SIBLING of `issue` for the reason
   * `planPosition` is one: eligibility is re-derived against the store's clock on every read
   * (a claim taken a second ago changes it), so freezing it onto the entity would be a copy
   * that is wrong within a poll.
   *
   * OPTIONAL AND ABSENT UNTIL R2c SERVES IT, which is why every reader must treat absence as
   * "unknown" rather than as "not pickable". `lib/filter-dimensions.ts` does: it prefers this
   * field and falls back to deriving four of the five states from the gate, the blockers, the
   * claim and the status when it is missing. `pickupReason` is the resolver's `detail`
   * rendered as a sentence — the blocker identifiers, the gate owner, the holder — and is
   * null whenever there is nothing to explain.
   */
  pickupState?: PickupState | null;
  pickupReason?: string | null;
  /**
   * WHAT THE UNGROUPED ROW SAYS ABOUT THE PLAN — R4c (STA-188).
   *
   * A SIBLING of `issue` like every field above it, and OPTIONAL for the reason `deps` and
   * `worklog` are: three other places build an `IssueRow` and none of them has an opinion
   * about the queue. Absent means "nobody joined the plan onto this row", which the row
   * renders as silence rather than as "unqueued" — see `components/task-list/row-cues.ts`.
   *
   * NOT SERVED. It is DERIVED in the browser by joining the list against `GET /api/queue`,
   * which is why it is not `pickupState`/`queuePosition` above: those two are the wire's
   * own fields and stay reserved for the day the list route sends them.
   */
  cues?: RowCues | null;
}

/**
 * WHAT AN UNGROUPED ROW DISCLOSES ABOUT THE PICKUP PLAN — R4c (STA-188).
 *
 * Six words, one per row. Five of them are `PICKUP_STATES` above, unchanged and meaning
 * exactly what design/queue.md says they mean; the sixth, `unqueued`, is the queue's own
 * sixth answer — `EffectiveQueueRow.unqueued`, "a row after the last plan row: still work,
 * just later". It is a state rather than the absence of one because "nothing is stopping
 * this and nobody planned it" is a different fact from "this is next", and a reader who
 * cannot tell them apart cannot trust the plan.
 *
 * A resolved row has no cue at all. Finished work is not waiting for anything.
 */
export const ROW_CUE_STATES = [
  "pickable",
  "queued",
  "waiting",
  "gated",
  "in_flight",
  "unavailable",
  "unqueued",
] as const;
export type RowCueState = (typeof ROW_CUE_STATES)[number];

export interface RowPickupCue {
  state: RowCueState;
  /**
   * The number the cue prints, or null when the state has no number.
   *
   * `scope` says WHICH number it is, and the pair is the whole point of the field: an
   * actionable row carries its EFFECTIVE position (`scope: "effective"`), a container
   * carries the PLAN position it sits at (`scope: "plan"`). The queue contract keeps those
   * apart and so does this — printing one under the other's name would be a lie about where
   * an agent would actually start.
   */
  position: number | null;
  scope: "effective" | "plan";
  /** The resolver's own sentence for why, or null when there is nothing to explain. */
  reason: string | null;
}

/** The milestone a row is planned under — its own membership, else its nearest ancestor's. */
export interface RowMilestoneCue {
  identifier: string;
  /** From `/api/milestones`; null when the page has not listed that milestone. */
  title: string | null;
  /** The milestone is a horizon of the plan: the chip reads `◇ <horizon>`. */
  horizon?: boolean;
}

/** A horizon as a task row carries it (`/api/issues`, `horizon`). */
export interface RowHorizon {
  id: string;
  identifier: string;
  name: string;
  date: string | null;
  rank: number;
}

/**
 * Reserved for Flows: the flow a feature's tickets follow (the Overview's
 * Process card, DESIGN-SPEC §6.7), where it is set, and how many of the feature's tickets are in
 * each stage. Nothing sends it today, so no Overview draws the card.
 */
export interface FeatureProcess {
  flow: string;
  version?: string | number | null;
  /** "feature": set on this feature; "workspace": the workspace's own flow. */
  source: "feature" | "workspace";
  stages: ReadonlyArray<{ name: string; count: number }>;
}

/** One of a row's plain milestones (`IssueRow.milestones`). */
export interface RowMilestone {
  id: string;
  identifier: string;
  title: string;
  via: string | null;
}

export interface RowCues {
  pickup: RowPickupCue | null;
  milestone: RowMilestoneCue | null;
}

/** GET /api/inbox */
export interface InboxRow {
  workspace: string;
  /**
   * `queued` (STA-143) is gate-held work: never `ready`, and checkout of it is
   * refused. An entry with `queuedBy` is waiting on the gate it names; an entry
   * with a pending `gate` and no `queuedBy` IS the gate.
   */
  inbox: { ready: InboxIssue[]; queued: InboxIssue[]; blocked: InboxIssue[]; hasMore: boolean };
}

/** One file on a ticket. Metadata only — the bytes are `GET /api/file`. */
export interface IssueAttachment {
  id: string;
  issueId: string;
  filename: string;
  mediaType: string;
  size: number;
  sha256: string;
  author: string | null;
  caption: string | null;
  byteSync: "inline" | "local";
  createdAt: string;
}

/** GET /api/issue. What each `state` and `assist` means: `taskSession` in `src/core/hook-pairing.ts`. */
export interface SessionUsageCost {
  amount: number;
  currency: string;
  costProvenance: "reported" | "api_equivalent" | "model_priced";
  sessionLifetime?: boolean;
}

export interface AgentSession {
  provider: string | null;
  model: string | null;
  code: string | null;
  state: "connected" | "paused" | "identified" | "observe_only" | "unreported" | "ended";
  assist: "on" | "off" | "unsupported" | null;
  ref: string;
  checkpoint: "missing" | "incomplete" | "behind" | "current" | null;
  reminders: boolean;
  seen: string | null;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    cacheReadTokens: number | null;
    cacheWriteTokens: number | null;
    reasoningTokens: number | null;
    tokens: number | null;
    cost: SessionUsageCost | null;
    sessionCost: SessionUsageCost | null;
    costs: SessionUsageCost[];
    shared: boolean;
    observedAt: string;
  } | null;
}

export type ProducerView = ReturnType<typeof import("../../../../core/sources.js").sourceView>;
export type SourceDefinition = NonNullable<ProducerView["source"]>["definition"];

/**
 * WHERE WORK STANDS AGAINST ITS SOURCES (I-STA-9, STA-797): the drawer's readiness strip, notice
 * cards, Uses rows, Verification list and the Source card's revisions. Mirrors
 * `src/core/coordination/standing.ts` and `issue-standing.ts`; every field is additive.
 */
type StandingModule = typeof import("../../../../core/coordination/standing.js");
/** One readiness cell or compatibility verdict: `Behind · at r1, source r2`. */
export type StandingVerdict = import("../../../../core/coordination/standing.js").Verdict;
/** `good`, `warn`, `bad`, `neutral`, and `hollow`: the amber ring of May be behind. */
export type StandingTone = import("../../../../core/coordination/standing.js").Tone;
export type PillState = import("../../../../core/coordination/standing.js").PillState;
/** A revision pill: `r2`, `r1 → r2`, `v1.20 → v1.21 draft`, `not tracked here`. */
export type RevisionPill = import("../../../../core/coordination/standing.js").Pill;
/** The five cells of one ticket, in their fixed order. */
export type TicketReadiness = import("../../../../core/coordination/standing.js").Readiness;
/** A drawer notice card about a source. The server picks them and their order (at most three). */
export type CoordinationNotice = import("../../../../core/coordination/standing.js").Notice;
/**
 * An Overlap notice card (Phase 3): another live ticket changing the same files. The fields past
 * the card's own are what `/api/issue` adds so the card can record Defer or Proceed and link the run.
 */
export type OverlapNotice = import("../../../../core/coordination/standing.js").OverlapNotice & {
  pairKey: string;
  policy: OverlapPolicy;
  otherRepositoryId: string;
  otherIssueId: string;
  otherIdentifier: string;
  otherWorkspace: string;
  otherAgent: string | null;
  files: string[];
  provenance: Array<{ issue: OverlapFileProvenance; other: OverlapFileProvenance }>;
  /** The live run working the other ticket, and its milestone group, when one is. */
  runId: string | null;
  groupKey: string | null;
};
/** Every notice card the drawer may get. */
export type AnyNotice = CoordinationNotice | OverlapNotice;
/** Where a ticket's claim on a file comes from: its branch diff, its worklog or its declared paths. */
export interface OverlapFileProvenance {
  path: string;
  source: "branch" | "worklog" | "declared";
  branchName: string | null;
  at: string | null;
}
/** `queue.overlapPolicy`: warn lets both claims run, hold keeps the second from being handed out. */
export type OverlapPolicy = import("../../../../core/settings-registry.js").OverlapPolicy;
/** A recorded verification, not-affected or follow-up answer on a ticket. */
export type VerificationRecord = ReturnType<StandingModule["verificationRecords"]>[number];
export type SourceRevisionEntry = import("../../../../core/coordination/standing.js").ProducerStanding["history"][number];

/**
 * PHASE 4: THE SOURCE REVIEW (DESIGN-SPEC §4.10). The narrowed change of a source, the answers to
 * it, the coordination gate blocks and the retraction registry. Aliases of core's own types where
 * core exports them; the hand-written ones are pinned in test/contract-ui-types.test.ts.
 */
type SourceChangeModule = typeof import("../../../../core/coordination/source-change.js");
type VerifyModule = typeof import("../../../../core/coordination/verify.js");
/** One diff row: old and new line numbers, the sign column and the text. */
export type DiffLine = import("../../../../core/coordination/source-change.js").DiffLine;
/** A hunk: its `@@` header line and its rows. */
export type DiffHunk = import("../../../../core/coordination/source-change.js").DiffHunk;
/** A changed file: whether it is in what the selection watches, and its hunks when drawn open. */
export type SourceChangeFile = import("../../../../core/coordination/source-change.js").SourceChangeFile;
/** A ticket that uses the source, with its own coalesced base and how many changed files match it. */
export type SourceChangeConsumer = import("../../../../core/coordination/source-change.js").SourceChangeConsumer;
/** `GET /api/sources/change`: the comparison, its consumers and its files (`files: null` when not drawable here). */
export type SourceChange = Awaited<ReturnType<SourceChangeModule["readSourceChange"]>>;
/** How the change narrows to what an edge watches: `2 of 9 changed files match`, or spared entirely. */
export type NarrowedMatch = import("../../../../core/coordination/standing.js").Narrowed;

/** The four answers to a source revision. `withdraw` is a person's, never an agent's. */
export type SourceAnswerKind = "verify" | "follow_up" | "not_affected" | "withdraw";
/** One consumer's answer, as `answers[]` carries it. */
export interface SourceAnswerRow {
  /** The consumer ticket, `<workspace>:<ref>` from elsewhere. */
  consumer: string;
  workspace?: string;
  kind: SourceAnswerKind;
  /** Verify: a CI run URL (https), a ticket ref in any workspace, `attachment:<uuid>` or a note. */
  evidence?: string[];
  /** Not affected (required) and Withdraw. */
  reason?: string;
  /** Verify: a note beside the evidence; File follow-up: recorded on the follow-up verdict. */
  note?: string;
  /** Withdraw: the verdict id withdrawn (`VerificationRecord.id`). */
  supersedes?: string;
  /** File follow-up: the new ticket's title (defaults to one naming the consumer and revision) and description. */
  title?: string;
  description?: string;
  allowDuplicate?: boolean;
}
/**
 * `POST /api/sources/answer`. `expected` is the revision reviewed (a source that moved since is
 * refused, `revision_conflict`); `expectedFrom` the base the change was measured from (a
 * consumer no longer at it is refused, `conflict`). One answer inline, or several in `answers`.
 */
export type SourceAnswerInput = {
  ws?: string;
  /** The source's ticket, `<workspace>:<ref>` from elsewhere. */
  source: string;
  expected?: string | number;
  expectedFrom?: string | number;
  actor?: string;
  acknowledgeRenumber?: boolean;
} & (SourceAnswerRow | { answers: SourceAnswerRow[] });
/** A recorded answer (`source_verdicts` row). */
export type SourceVerdictRecord = import("../../../../core/source-verdicts.js").SourceVerdict;
/** The follow-up ticket a `follow_up` answer filed, in the consumer's workspace. */
export type FollowUpIssueRef = import("../../../../core/coordination/verify.js").FollowUpIssue;
/** One answer's outcome. `already_decided` is someone else's answer at the same revision (E10). */
export type SourceAnswerResult =
  | { status: "recorded" | "replayed"; verdict: SourceVerdictRecord; issue?: FollowUpIssueRef; warnings?: string[] }
  | { status: "created"; verdict: SourceVerdictRecord; issue: FollowUpIssueRef; warnings?: string[] }
  | { status: "already_decided"; existing: SourceVerdictRecord };
/** One consumer's outcome in a bulk answer; `refused` carries the error and never undoes the others (E9). */
export type BulkSourceAnswerRow = import("../../../../core/coordination/verify.js").BulkAnswerResult;
/** The bulk answer: the source, the revision answered and each consumer's outcome. */
export type BulkSourceAnswerResult = Awaited<ReturnType<VerifyModule["bulkAnswerSource"]>>;

/** The coordination gate blocks a flow can compose. Pinned against core in test/contract-ui-types.test.ts. */
export const FLOW_GATE_BLOCKS = ["sources-current", "verified-current", "checkpoints-met"] as const;
export type FlowGateBlock = (typeof FLOW_GATE_BLOCKS)[number];
export type FlowGateBlocker = import("../../../../core/coordination/flow-gates.js").FlowGateBlocker;
export type FlowGateResult = import("../../../../core/coordination/flow-gates.js").FlowGateResult;
/** `GET /api/flow-gates/check`: whether every block passed, and each block's blockers and notes. */
export interface FlowGateCheckResponse {
  ref: string;
  passed: boolean;
  results: FlowGateResult[];
}
/** `GET /api/retractable`: what can be withdrawn, and whether only a person may. */
export type RetractableActionInfo = import("../../../../core/coordination/retract.js").RetractableActionInfo;

/** A Uses row: one source this ticket uses, where it stands against it. */
export interface SourceUse {
  type: "contract" | "may-affect";
  source: string;
  ref: string;
  workspace: string | null;
  kind: SourceDefinition["kind"] | null;
  /** The paths this edge watches; empty watches the whole source. */
  watches: string[];
  /** What the source tracks (its paths, or its tag pattern), for the scope editor. Absent from an older server. */
  sourceTracks?: string[];
  /** How the move narrows to what it watches. Absent when nothing moved or the repository is not here. */
  narrowed?: NarrowedMatch;
  /** The open follow-up filed for the move: `Behind · follow-up EXE-563`. */
  followUpRef?: string;
  /** The follow-up that verified it: `Verified (r2) via EXE-563`. */
  verifiedVia?: string;
  pin: string | null;
  verifiedAt: string | null;
  revision: string | null;
  state: PillState;
  pill: RevisionPill;
  compatibility: StandingVerdict;
  verification: StandingVerdict;
  hint: string | null;
  speculative: boolean;
}

/** A Used by row on a source's card, with where that ticket stands (absent on an older server). */
export type ProducerUsedBy = ProducerView["usedBy"][number] & Partial<{
  pin: string | null; verifiedAt: string | null; state: PillState; pill: RevisionPill; compatibility: string; speculative: boolean;
  watches: string[]; narrowed: NarrowedMatch; followUpRef: string; verifiedVia: string;
}>;

/** The Source card's view: the agreement, plus the revision now, its history and who is behind. */
export type ProducerStandingView = Omit<ProducerView, "usedBy"> & { usedBy: ProducerUsedBy[] } & Partial<{
  revision: string | null;
  revisedAt: string | null;
  commit: string | null;
  verdict: StandingVerdict;
  draft: { count: number; label: string; newestAt: string | null } | null;
  lastFetchAt: string | null;
  history: SourceRevisionEntry[];
  behindCount: number;
  mayBeBehindCount: number;
  currentCount: number;
  /** Tickets the narrowing spared: what they watch did not change. */
  sparedCount: number;
  standingIncomplete: boolean;
}>;

/** The resolver's gates on a ticket, and the notice cards standing adds to them. */
export type TicketCoordinationView = Partial<import("../../../../core/coordination/resolver.js").TicketCoordination> & {
  notices?: AnyNotice[];
};
export type SpeculativeContract = import("../../../../core/coordination/resolver.js").SpeculativeContract;
export type AgreementRevoked = import("../../../../core/coordination/resolver.js").AgreementRevoked;

interface PageMetadata {
  name: string;
  title: string;
  state: "active" | "archived" | "retracted";
  linkKind: "live" | "pinned";
  changeSummary: string | null;
  revision: number;
  revisionId: string;
  latestRevision: number;
  behind: number;
  tokens: number;
  retractedReason?: string | null;
}

export interface LinkedPage extends PageMetadata {
  pageId: string;
  headRevisionId: string;
  author: string | null;
  revisionAt: string;
  missedRevisions: { revision: number; changeSummary: string | null }[];
  body?: string;
}

export interface IssueDetail {
  pages?: LinkedPage[];
  promotions?: { key: string; name: string; title: string }[];
  producer?: ProducerStandingView;
  /** The files another live ticket is also changing (Files touched cue). Absent when none. */
  overlapFiles?: string[];
  /** The readiness strip's five cells; null on a ticket with nothing to coordinate. Absent from an older server. */
  readiness?: TicketReadiness | null;
  /** Its recorded answers against its sources, newest first. */
  verifications?: VerificationRecord[];
  /** The sources it uses, each with its pill and verdict. */
  uses?: SourceUse[];
  contractHolds?: import("../../../../core/coordination/resolver.js").ContractHold[];
  agentSession?: AgentSession;
  /** First worker checkout on a finished leaf. Absent on older servers. */
  predictionsAtStart?: { estimateSeconds: number | null; forecastSeconds: number | null };
  externalLinks?: ExternalLink[];
  /** The branch the work lives on (`staple branch`), else the newest branch-pointer comment; null when neither. */
  branch?: TicketBranch | null;
  /**
   * Why the branch has no pull request, from the web UI poll's last discovery run: its note
   * (nothing mapped) and failures (signed out, forbidden), each with the connection's action.
   * Both empty when the branch was read and none was found; absent when there is nothing to say.
   */
  pullRequestDiscovery?: BranchDiscoveryNotice;
  /**
   * A parent's pull requests and every descendant's (core/subtree-pull-requests.ts): its own
   * first, then its descendants' in tree order, each once with the tickets it is linked on.
   * Absent on a ticket with no children; empty on a parent whose subtree has none.
   */
  subtreePullRequests?: SubtreePullRequest[];
  workspace: string;
  issue: Issue;
  ancestors: Issue[];
  children: Issue[];
  blockedBy: IssueRef[];
  blocks: IssueRef[];
  /** The ticket this one was filed from as a finding. Absent from an older server. */
  foundIn?: FindingRef | null;
  /** Tickets filed for findings in this one, oldest first. Absent from an older server. */
  findings?: FindingRef[];
  /** The idea and row Scaffold made this ticket from; null otherwise and while planning is not set up. Absent from an older server. */
  scaffoldedFrom?: ScaffoldedFromRef | null;
  /** The ticket whose work sparked this idea (or the epic it became). Absent from an older server. */
  sparkedBy?: IssueRef | null;
  /** The ideas this ticket's work sparked, oldest first. Absent from an older server. */
  sparked?: SparkedIdeaRef[];
  comments: IssueComment[];
  commentPage?: { total: number; before: number };
  /** What was retracted on this issue, which no agent's read carries. Absent when nothing was. */
  retracted?: { comments: RetractedComment[]; documents: RetractedDocument[] };
  documents: IssueDocumentMeta[];
  /** File metadata. Empty when the ticket has no files. The bytes are a separate request. */
  attachments: IssueAttachment[];
  /** The instructions that reach this issue, nearest first: its own, its parents', its milestone's. */
  instructions: ResolvedInstruction[];
  crossBlockers: CrossBlocker[];
  coordination?: TicketCoordinationView;
  claim: ClaimActivity | null;
  /** Estimate vs actual for this issue. What the Analytics tab renders. */
  timing: IssueTiming;
  /**
   * Estimate vs actual per DIRECT child, keyed by child IDENTIFIER (`STA-42`),
   * not by the internal uuid. Joins against `children` on `.identifier`.
   */
  childrenTiming: Record<string, IssueTiming>;
  /**
   * The gate pair for THIS issue (STA-143), as siblings — same argument `claim`
   * makes. At most one is ever non-null: `gate` says this issue holds a queue,
   * `queuedBy` says it stands in one.
   */
  gate: IssueGate | null;
  queuedBy: QueuedBy | null;
  /**
   * WHAT THIS GATE IS HOLDING — the review checklist (Q2/STA-144, rewritten by
   * Q5/STA-154).
   *
   * A flat PRE-ORDER list of the OPEN descendants this issue's gate still holds
   * and has not released, each carrying the `depth` the checklist indents by. Not
   * a map of direct children any more: approving a parent releases its whole
   * subtree, so a list that could not show the subtree could not show what a tick
   * does. Empty when this issue holds no active gate, which is every issue but
   * one.
   *
   * The SERVER filters it, and that is not an implementation detail: per-child
   * approval sets a release flag no client can see, and eligibility (open, and
   * not a container with nothing open underneath) is the store's rule. The
   * browser renders this list; it does not re-derive it.
   *
   * On `/api/issue` only. `/api/agent-context` is pinned byte-for-byte against
   * the MCP `get_task` tool and this is a UI affordance, so it stays on the UI's
   * own route — the same line `deps` draws on `/api/issues`.
   */
  childrenQueued: GateQueueEntry[];
  /** The record another's void took this one along with; absent when its own void, or none, is on it. */
  voidedWith?: { id: string; identifier: string; title: string };
  /** The idea to scaffold again when the scaffold that made this voided ticket was undone: that is the way back, not a restore. */
  scaffoldUndone?: string;
  gateReleases?: GateRelease[];
  /**
   * The milestone this issue counts toward: its own membership, else the nearest
   * ancestor's, which `via` then names. Optional on the type so fixtures need not care.
   */
  milestone?: EffectiveMilestone | null;
  /** On a milestone's own detail: its plan (dates, state, progress, members). Else null. */
  milestonePlan?: MilestoneView | null;
  /** A ticket's criteria with their marks; absent while none was marked, and on a milestone. */
  criteriaMarks?: CriteriaMarks;
  /**
   * A plan record's plan detail (state, offered actions, brief, questions, decisions, links), or
   * null when the issue is not part of the plan. An unpromoted idea is drawn from this, never from
   * `issue.identifier`, which it holds only for lookups.
   */
  planRecord?: IdeaDetailData | null;
  /** On a horizon's own detail: the horizon as the plan reads it, and the records on it. Else null. */
  /** A horizon's plan: its view, the records its tree draws, and every horizon's name (where a sub-idea carried elsewhere is). */
  horizonPlan?: { horizon: HorizonData; ideas: IdeaData[]; horizons: Array<{ id: string; name: string }> } | null;
  /** With the unified workflow on, on a plain epic (no idea behind it): its horizon and what the person may pick. Else absent. */
  epicHorizon?: EpicHorizonDetail;
  /** With the unified workflow on, on a plain epic: its state as the Roadmap lists it (not started until work under it begins). Else absent. */
  epicState?: PlainEpicState | null;
  /** Where it is in its flow. Absent on none. */
  flow?: import("../../../../core/ticket-flow.js").TicketFlow;
  /** Reserved for Flows (`FeatureProcess`): the flow a feature's tickets follow. Not sent today. */
  process?: FeatureProcess | null;
}

/** A horizon as the epic's picker lists it. */
export interface EpicHorizonChoice {
  id: string;
  identifier: string;
  name: string;
  date: string | null;
}

/**
 * A plain epic's horizon on its detail (`epicHorizonDetail` in src/ui/server.ts): the horizon a
 * person scheduled it on, the one it sits on (that one, or one it takes from a plan record or an
 * epic above it), the horizons in the plan's order, and why it cannot be scheduled (a plan
 * record's work, or finished), null when the person may. With a reason and a horizon it kept,
 * the person may only take that horizon off.
 */
export interface EpicHorizonDetail {
  horizon: EpicHorizonChoice | null;
  effective: EpicHorizonChoice | null;
  horizons: EpicHorizonChoice[];
  refusal: string | null;
}

/** Mirror of `EffectiveMilestone` in src/core/milestone-store.ts. */
export interface EffectiveMilestone {
  id: string;
  identifier: string;
  title: string;
  status: string;
  targetDate: string | null;
  via: { identifier: string; title: string } | null;
}

export interface GateRelease {
  id: string;
  identifier: string;
  title: string;
  inherited: boolean;
  state: "unstarted" | "claimed" | "started" | "completed";
  claimedBy: string | null;
}

/**
 * One row of a gate's queue, mirroring `GateQueueEntry` in src/core/types.ts.
 *
 * `depth` counts the LISTED chain, not the real tree: a row whose real parent is
 * not in the list (it was resolved, or it had nothing open underneath) is
 * re-parented onto the nearest listed ancestor. So `depth` is always safe to use
 * directly as an indent — a row is never indented under something that is not on
 * screen. Direct children of the gate holder are depth 1.
 */
export interface GateQueueEntry {
  id: string;
  identifier: string;
  title: string;
  status: IssueStatus;
  parentId: string | null;
  depth: number;
}

/**
 * GET /api/agent-context — the payload the MCP `get_task` tool returns, verbatim.
 *
 * Deliberately NOT `IssueDetail`: that adds a `workspace` key the agent never sees, and
 * this type exists precisely so the difference stays visible. Document bodies are
 * present only when the route was called with `documents=1`, mirroring get_task's
 * `include_documents`.
 */
export interface AgentContext {
  pages?: PageMetadata[];
  predictionsAtStart?: IssueDetail["predictionsAtStart"];
  issue: Issue;
  ancestors: Issue[];
  children: Issue[];
  blockedBy: IssueRef[];
  blocks: IssueRef[];
  comments: IssueComment[];
  commentPage?: { total: number; before: number };
  documents: IssueDocumentMeta[];
  /** get_task carries the instructions an agent works under, so the pane shows them too. */
  instructions: ResolvedInstruction[];
  crossBlockers: CrossBlocker[];
  coordination?: import("../../../../core/coordination/resolver.js").TicketCoordination;
  /** get_task carries this, so the "what the agent sees" pane must show it too. */
  claim: ClaimActivity | null;
  /** So does the timing pair — both surfaces spread the same store expression. */
  timing: IssueTiming;
  childrenTiming: Record<string, IssueTiming>;
}

/** GET /api/graph */
export interface GraphNode {
  usedBy?: number;
  id: string;
  workspace: string;
  title: string;
  status: IssueStatus;
  /**
   * Holder liveness, IF the endpoint ever carries it. Optional because today it does
   * not: /api/graph returns id/workspace/title/status and nothing else.
   *
   * Declared anyway, and read by the canvas node (G2), because the alternative is worse.
   * A graph is exactly where "who is sitting on the thing everything else is waiting for"
   * should be visible, and wiring the badge later would mean touching the node component
   * again. With the field optional, adding `claim` to the server's graph payload is a
   * server-only change and the badge lights up on its own. Absent, nothing renders —
   * which reads identically to a healthy claim, the honest outcome when the page has no
   * liveness reading to show.
   */
  claim?: ClaimActivity | null;
  /**
   * The issue's declared kind (STA-124) — what the canvas draws its kind glyph from.
   *
   * Optional here for one reason only: BOTH producers send it (the workspace route
   * and `Hub.graph()` alike, unlike `parent` below), so absence never means "this
   * graph has no kind information" — it means the page is talking to an older
   * server. Treat a missing value as `DEFAULT_ISSUE_KIND` rather than as a hole.
   */
  kind?: IssueKind;
  /**
   * The parent ticket's IDENTIFIER (`STA-53`), not its uuid — this whole payload is
   * keyed by identifier. What epic clustering groups on (G3).
   *
   * Optional because one of the two producers does not send it: the workspace route
   * does, `Hub.graph()` does not. Absent is not an error and not a hole to paper over
   * — it means "this graph has no parent information", from which the client derives
   * no epics and draws the flat graph. That is exactly hub mode's behaviour today, so
   * the degradation is a real state rather than a fallback nobody has seen.
   */
  parent?: string | null;
  /**
   * One edge away from a scoped graph's work, not in it (`/api/graph?root=`): drawn at 45% with
   * a dashed border. Absent on the whole graph.
   */
  outside?: true;
  /** A breakdown row that is not a ticket yet, on a scoped graph: a dashed border and a hollow ring. */
  planned?: true;
  /** A planned row's estimate as written ("2d"), or null. */
  estimate?: string | null;
}

/**
 * What an edge holds, in the graph grammar: Blocks (solid), Contract (solid with a revision pill),
 * Verified with (dashed, ending on a checkpoint), May affect (dotted). An edge without a kind is Blocks.
 */
export type GraphEdgeKind = "blocks" | "contract" | "verified" | "affects";

export interface GraphEdge {
  from: string;
  to: string;
  cross: boolean;
  /** Absent on the whole graph, where every edge is a Blocks edge. */
  kind?: GraphEdgeKind;
  /** The edge comes from a breakdown row's depends-on, not a relation (scoped graph). */
  planned?: true;
  /** The revisions an edge is behind its source by ("r1 → r2"): drawn amber. */
  behind?: { at: string; source: string } | null;
  /** A contract or may-affect line's standing (STA-797): the revision it is at, the source's now, the state and the pill's words. */
  revisionAt?: string | null;
  sourceRevision?: string | null;
  state?: PillState;
  pill?: string;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** GET /api/graph?root=<ref>: one record's graph, and what its scope is. */
export interface ScopedGraph extends Graph {
  checkpoints?: Array<{ position: number; text: string; status: "met" | "reverify" | "unmet" }>;
  checkpointEdges?: Array<CheckpointEdge & { kind: "verified" }>;
  scope: { root: string; workspace: string; kind: "feature" | "milestone" | "ticket"; title: string };
}

// ---------- write actions ----------

/**
 * Every POST /api/action body. Discriminated on `type` so a bad action is a type
 * error here rather than a 409 at runtime.
 *
 * WAVE 2 (U5/U6): adding a write means adding a member here AND a branch in
 * src/ui/server.ts's /api/action handler. Keep them in step.
 */
export type ActionPayload =
  /** `behindReason`: why it is marked done while behind its source (I-STA-9 §4.6); the server refuses without one. */
  | { type: "status"; status: IssueStatus; comment?: string; behindReason?: string }
  /**
   * Claim the issue. `stealIfIdleSeconds` (C3) turns this into an explicit TAKEOVER: the
   * store hands the claim over only if the current holder has been silent at least that
   * long, and otherwise refuses with its own sentence. Absent, this is the plain
   * checkout it always was — which is exactly what the "claim" button still sends.
   *
   * The threshold is a request, not a verdict. The store re-checks it against its own
   * clock at write time, so a holder who wakes up between the render and the click keeps
   * their work and the page shows the refusal.
   */
  | { type: "checkout"; stealIfIdleSeconds?: number; overrideReason?: string }
  /**
   * Give a claim back. `ifIdleSeconds` (C3) lets a caller who is NOT the holder free a
   * claim whose holder has gone silent at least that long. Absent, only the holder may
   * release, as before.
   */
  | { type: "release"; ifIdleSeconds?: number }
  | { type: "comment"; body: string }
  | { type: "assignee"; assignee: string | null }
  /**
   * Restore an old document revision. Rides POST /api/action rather than getting its
   * own route, because at the time the server's method/Origin gate was a comparison
   * against that one literal path and a new route would have had to change it. Q2
   * (STA-144) turned that into an `isWrite` predicate for the `/api/gate` family, so
   * the constraint is gone — but this action is still one verb over one ref, which is
   * exactly the shape `/api/action` is for, and moving it would buy nothing.
   * `baseRevision` is the revision
   * the UI believed was current: if someone else wrote in between, the store answers
   * revision_conflict (409, retryable) instead of silently clobbering their work.
   */
  | { type: "doc_restore"; key: string; revision: number; baseRevision: number; /** Given, it is the recorded revert, which the `retraction` experiment gates. */ reason?: string }
  /** Retract a document, and bring a retracted one back (`core/document-retraction.ts`). */
  | { type: "doc_retract"; key: string; baseRevision: number; reason: string }
  | { type: "doc_unretract"; key: string; baseRevision: number; reason?: string }
  /** Take a mistaken comment out of what agents read, or give it back. Refused while the `retraction` experiment is off. */
  /** `acknowledgeGate`: the person was warned that a gate decision the comment may record stands. */
  | { type: "comment_retract"; commentId: string; reason: string; acknowledgeGate?: boolean }
  | { type: "comment_restore"; commentId: string }
  /**
   * Create a task from the page (U5). The only action with no `ref` — there is no
   * issue yet — which is why `action()`'s target type in lib/api.ts makes `ref`
   * optional. Everything absent here is a store default: no priority means medium,
   * no parent means a root task, and status is the store's own rule (todo when
   * assigned, backlog otherwise) rather than anything the dialog decides.
   *
   * The store owns every refusal this can produce: an empty title, the tree depth
   * cap, and the normalized-title duplicate guard. The dialog renders those
   * sentences verbatim through describeRefusal() and invents none of its own.
   */
  | {
      type: "create";
      title: string;
      /** Unified milestone creation via the person-steered roadmap. */
      onRoadmap?: boolean;
      targetDate?: string | null;
      acceptanceCriteria?: string[];
      description?: string;
      priority?: IssuePriority;
      /**
       * The declared kind (O1b, STA-125). Absent is the WORKSPACE's default, which is
       * `store.defaultKind()` and not necessarily `task` — a workspace that removed
       * `task` from its vocabulary has a different one, and hard-coding the string here
       * would make the dialog a second authority on it.
       */
      kind?: IssueKind;
      parent?: string;
      labels?: string[];
      paths?: string[] | null;
      blockedBy?: string[];
      /**
       * Refs the NEW task should block — the inverse of `blockedBy`, added by R7
       * (STA-103) for the create form's Blocking field.
       *
       * There is no store input for this and there never was: `CreateIssueInput` has no
       * `blocking`, and neither does the CLI's `new` nor MCP's `create_task`. The
       * inverse relation is only expressible as "rewrite the OTHER issue's blocked-by
       * set", which `store.setBlockedBy` does with REPLACE semantics — so it has to be
       * read-modify-written, and the server's `create` branch does that inside the same
       * request rather than letting the UI straddle a round trip with it.
       *
       * Absent is exactly the old behaviour, which is why this is a key on `create`
       * rather than a second action type.
       */
      blocking?: string[];
      /** The project to file it under — an id or a slug (migration 009). Absent is none. */
      project?: string;
      /** The ticket it was found in (a follow-up), as the server's create already reads it. Absent is none. */
      foundIn?: string;
    }
  /**
   * Inline property editing (U5). A partial patch: a key that is absent is left
   * alone by the store, so editing a title cannot blank the labels. `labels` is the
   * WHOLE next list, not a delta — adding or removing a chip sends the result.
   *
   * Status is not here on purpose. It has its own `status` member and its own server
   * branch, which is also the branch that fans a done/cancelled out to the hub.
   */
  /**
   * `kind` (O1b, STA-125) is TWO-STATE, not three, and that is `UpdateIssueInput`'s rule
   * carried onto the wire rather than a shortcut: `issues.kind` is NOT NULL with a
   * default, so "no kind" is not a state the tracker can represent and there is nothing
   * for a `null` to mean. Contrast `assignee`, which has its own action precisely
   * because clearing it IS a real and distinct fact.
   */
  | { type: "update"; title?: string; priority?: IssuePriority; kind?: IssueKind; labels?: string[]; paths?: string[] | null }
  /**
   * The explicit estimate write (`staple estimate`, MCP `set_estimate`): `estimateSeconds`
   * is required, and `null` is the only clear. Answers the issue plus
   * `estimateChange: {from, to, changed}`.
   */
  | { type: "estimate"; estimateSeconds: number | null };

/** The error envelope every staple surface speaks. */
export interface ErrorEnvelope {
  error: string;
  message: string;
  code: string;
  detail?: Record<string, unknown>;
  retryable: boolean;
}

// ---------- milestones (R3c / STA-173) ----------

/**
 * The milestone view as every surface prints it — the mirror of `MilestoneView` in
 * `src/core/milestone-store.ts` and the JSON shape in design/milestones.md. One shape for
 * `GET /api/milestone`, and for the result of every `POST /api/milestone/*` write, so the
 * page redraws from a write result exactly as it does from a read.
 */
export const MILESTONE_STATES = ["planned", "active", "overdue", "done", "cancelled"] as const;
export type MilestoneState = (typeof MILESTONE_STATES)[number];

export interface MilestoneSummary {
  /** The milestone's issue id: what a write names it by (`lib/write-ref.ts`). */
  id: string;
  identifier: string;
  title: string;
  status: StatusId;
  kind: KindId;
  assignee: string | null;
  /** The issue's own description: what the milestone is for. */
  description: string | null;
  /** The issue's own acceptance criteria: the milestone's goal. Empty when none. */
  acceptanceCriteria: string[];
  targetDate: string | null;
  startDate: string | null;
  /** Derived on every read; never stored. */
  state: MilestoneState;
  /** The milestone's own row in the pickup plan; null when it is not queued. */
  planPosition: number | null;
  /** When it was closed: `completedAt` when done, `cancelledAt` when cancelled; else null. */
  closedAt: string | null;
}

export interface MilestoneProgress {
  total: number;
  countable: number;
  counts: Record<StatusCategory, number>;
  /** `floor(done · 100 / countable)`, over `countable + planned` for a horizon; null when nothing is countable. */
  percent: number | null;
  complete: boolean;
  /** A horizon's, with planning on: its ideas' breakdown rows with no tickets yet, in `percent`'s denominator. */
  planned?: number;
  /** A horizon's, with planning on: its ideas with nothing to count yet. */
  unsized?: number;
  /** A horizon's, with planning on: done work items of its ideas delivered outside the tracker, counted by no task. */
  delivered?: number;
}

export interface MilestoneMemberRow {
  /** Present in the unified workflow. Only manual rows may be reordered or removed. */
  origin?: "manual" | "plan";
  /** The member's issue id: what a write names it by (`lib/write-ref.ts`). */
  issueId: string;
  identifier: string;
  title: string;
  kind: KindId;
  status: StatusId;
  /** 1-based, in rank order. */
  position: number;
  rank: number;
  /** The member's real parent, untouched by membership. */
  parent: string | null;
  /** The nearest ancestor that is ALSO a direct member here, so the view can indent. */
  nestedUnder: string | null;
  addedBy: string;
  addedAt: string;
  note: string | null;
  /**
   * The workspace the member's work is in, when it is not the milestone's own (the coordination
   * layer's work from anywhere). No producer sends it yet; absent, the member is the milestone's
   * workspace's.
   */
  workspace?: string;
}

export interface MilestoneNext {
  identifier: string;
  position: number;
}

export interface CheckpointLink {
  criterionId: string;
  criterionText: string;
  position: number;
  checkpoint: number | null;
  repositoryId: string;
  issueId: string;
  identifier: string;
  workspace: string | null;
  title: string | null;
  status: string | null;
  done: boolean;
  problem: string | null;
  unavailable: string | null;
  addedBy: string;
  addedAt: string;
}

export interface MilestoneView {
  /** Live overlaps among its members (Readiness, Worth knowing). Absent when none. */
  overlaps?: MilestoneOverlap[];
  references?: import("../../../../core/milestone-references.js").MilestoneReference[];
  streams?: import("../../../../core/milestone-references.js").MilestoneStream[];
  checkpointLinks?: CheckpointLink[];
  milestone: MilestoneSummary;
  progress: MilestoneProgress;
  /** The `members_revision` CAS base every write must carry back. */
  revision: number;
  members: MilestoneMemberRow[];
  /** The first eligible row of the effective queue planned under this milestone. */
  next: MilestoneNext | null;
  /** The goal check: each criterion's verdict with its evidence, and the pace against the target date. */
  goal: MilestoneGoal;
  /** The work still open in it, from its estimates. Mirrors core `MilestoneRemaining`. */
  remaining: MilestoneRemaining;
  /**
   * What the coordination layer knows about the milestone: its named streams, the sources its
   * work tracks and the checkpoints work is verified with. When absent or
   * empty, the milestone page shows none of the coordinated parts (DESIGN-SPEC §7.2).
   */
  coordination?: MilestoneCoordination;
}

/** The coordination layer's facts about a milestone (`MilestoneView.coordination`). Every part is optional. */
export interface MilestoneCoordination {
  workspaces?: string[];
  shows?: Record<"workspacesLine" | "streams" | "sources" | "readiness" | "checkpointsColumn" | "behind", boolean>;
  tickets?: Array<{ workspace: string; identifier: string; category: StatusCategory | null; waitsOn: string[]; needsAgreement: boolean; cue?: MemberCue }>;
  /** Lanes a person named: a workspace or an epic each, with the members that run in it. */
  streams?: MilestoneStream[];
  /** Sources the milestone's work tracks: what moved, and the revision each consumer was verified at. */
  sources?: TrackedSource[];
  /** "Verified with" edges: a ticket checked together with a checkpoint. */
  checkpointEdges?: CheckpointEdge[];
  /** The readiness matrix, computed by the server: a row per stream and the All row. */
  readiness?: MilestoneReadinessView;
  /** One item per source revision the milestone's work is behind. */
  behind?: BehindGroup[];
  /** The band's Behind source line: `EXE-418 at r1 · 1 may be behind`. */
  behindLine?: string | null;
  /** Each checkpoint's revisions and whether it is to verify again. */
  criteria?: CriterionStanding[];
  /** Tickets of the milestone the narrowing spared on a move. */
  sparedCount?: number;
}

/** A member's one cue on a stream card: `behind · r1` (warn), `may be behind · v1.20` (hollow). */
export interface MemberCue {
  text: string;
  tone: StandingTone;
  /** What the cue is about (core `CueKind`); absent on an older server and on a cue the page words itself. */
  kind?: import("../../../../core/coordination/milestone-page.js").CueKind;
  /** The producer a speculative cue is built against, for its tooltip and the Map. */
  producer?: { ref: string; workspace: string | null; source: string };
}

export interface MilestoneReadinessView {
  rows: StreamReadiness[];
  all: { count: number; cells: TicketReadiness };
}

export interface StreamReadiness {
  id: string;
  name: string;
  workspace: string;
  from: string;
  count: number;
  cells: TicketReadiness;
  tickets: Array<{ identifier: string; workspace: string; title: string | null; cells: TicketReadiness }>;
}

/** The work of a milestone behind one source revision. */
export interface BehindGroup {
  id: string;
  source: { key: string; name: string; ref: string; workspace: string | null };
  revision: string | null;
  revisedAt: string | null;
  tickets: Array<{
    ref: string; workspace: string | null; title: string | null; status: string | null; at: string | null; verifiedAt: string | null; isDone: boolean;
    watches?: string[]; narrowed?: NarrowedMatch;
  }>;
  behindCount: number;
  /** Its tickets the narrowing spared on this move. */
  sparedCount?: number;
  outsideBehind: number;
  mayBeBehindCount: number;
}

export interface CriterionStanding {
  position: number;
  revisions: import("../../../../core/milestone-goal.js").RevisionSnapshot[];
  toReverify: boolean;
  verdict?: "unknown";
  why?: string | null;
}

export interface MilestoneStream {
  id: string;
  name: string;
  /** The workspace the stream's work is in. */
  workspace: string;
  /** Where it comes from, in words: "workspace fds", "epic APP-530 in acme-app". */
  from: string;
  /** The member identifiers that run in it, in the milestone's order. */
  members: string[];
}

export interface TrackedSource {
  id: string;
  /** What the source is: "Equipment vocabulary". */
  name: string;
  /** The ticket that produces it, and where. */
  producer: { issueId?: string; ref: string; workspace: string; title: string };
  /** The source's revision now ("r2"), and the day it moved there. */
  revision?: string;
  revisedAt?: string | null;
  agreement?: ProducerView["state"] | "unavailable";
  usedBy?: number;
  incomplete?: boolean;
  consumers: SourceConsumer[];
  /** Where its revisions come from, and where it stands now (STA-797). */
  kind?: SourceDefinition["kind"] | null;
  /** What it tracks: the agreed definition (repository and paths, the tag pattern), when readable. */
  tracks?: SourceDefinition | null;
  state?: "current" | "may_be_behind" | "not_tracked_here" | "unknown" | "none" | "unread";
  verdict?: StandingVerdict;
  draft?: { count: number; label: string; newestAt: string | null } | null;
  draftCount?: number;
  /** Consumers the narrowing spared: what they watch did not change. */
  sparedCount?: number;
  lastFetchAt?: string | null;
  behindCount?: number;
  mayBeBehindCount?: number;
  outsideBehind?: number;
}

export interface SourceConsumer {
  issueId?: string;
  outside?: boolean;
  ref: string;
  workspace: string;
  title: string;
  status: StatusId;
  /** The revision it was verified at, or null when it never was. */
  verifiedAt: string | null;
  /** The revision it started or was last checked at, its pill and verdict (STA-797). */
  pin?: string | null;
  state?: PillState;
  pill?: RevisionPill;
  compatibility?: string;
  speculative?: boolean;
  watches?: string[];
  narrowed?: NarrowedMatch;
  followUpRef?: string;
  verifiedVia?: string;
}

export interface CheckpointEdge {
  /** The ticket. */
  from: string;
  /** The checkpoint's 1-based position in the milestone's criteria. */
  checkpoint: number;
}

/**
 * The work still open in a milestone, from the estimates of its open leaves (not done, not
 * cancelled). `forecastSeconds` scales each estimate by its class's calibrated ratio, as
 * `staple forecast` does; `goal.pace.remainingSeconds` is a different figure, the critical path.
 */
export interface MilestoneRemaining {
  estimated: number;
  unestimated: number;
  /** Open leaves `forecast` cannot weigh: `forecastSeconds` is then a lower bound. */
  unknown: number;
  estimateSeconds: number | null;
  forecastSeconds: number | null;
}

/** Hand-placed delivery work left behind after moving or unscheduling features. */
export interface PlanMoveResult {
  stayedOnMilestone?: Array<{ identifier: string; title: string; milestoneIdentifier: string; milestoneTitle: string }>;
  moved?: string[];
  unchanged?: string[];
  refused?: Array<{ ref: string; message: string }>;
}

/** A `GET /api/milestones` row: the view without its members or goal, plus how many members there are. */
export type MilestoneListRow = Omit<MilestoneView, "members" | "goal"> & {
  memberCount: number;
  /** In unified lists, null for plain milestones. Absent in the legacy workflow. */
  roadmap?: { rank: number; archived: boolean; reopened: boolean; ideaCount: number; featureCount: number; queueDisabledReason?: string } | null;
  /** Present only on a hub read with no workspace named: the workspace the row belongs to. */
  workspace?: string;
};

/**
 * The milestone's goal as the check reads it now (core/milestone-goal.ts, design/milestones.md
 * "Goal"). The tracker never judges a criterion: an agent marks it, and the check weighs the
 * mark at every read. Pinned against core in test/contract-ui-types.test.ts.
 */
export const CRITERION_VERDICTS = ["met", "unmet", "unknown"] as const;
export type CriterionVerdict = (typeof CRITERION_VERDICTS)[number];

export type EvidenceKind = "ticket" | "document" | "text" | "url" | "attachment" | "revision";

export interface EvidenceItem {
  kind: EvidenceKind;
  /** The text as it was given. */
  value: string;
  /** The issue it names, for a ticket or a document. */
  ref: string | null;
  /** The document key, for a document. */
  document: string | null;
  /** The attachment id, or `<ref>@<revision>` for a revision. Absent for the older kinds. */
  target?: string;
  /** The cited ticket's status now, for a ticket. */
  status: string | null;
  /**
   * Text, a URL and a revision always hold; a ticket holds while it is done; a document and an
   * attachment while they exist.
   */
  holds: boolean;
  /** Why it does not hold; null when it does. */
  problem: string | null;
  /** It does not hold now but did at some point since the mark; false while it holds. */
  lapsed: boolean;
}

export interface GoalCriterion {
  criterionId?: string;
  waitingOn?: string[];
  /** 1-based, in the milestone's criteria order. */
  position: number;
  text: string;
  /** What the check makes of it now. */
  verdict: CriterionVerdict;
  /** What was marked; differs from `verdict` when the mark no longer stands. */
  marked: CriterionVerdict | null;
  evidence: EvidenceItem[];
  note: string | null;
  markedBy: string | null;
  markedAt: string | null;
  runId: string | null;
  /** Why `verdict` reads `unknown`; null when the mark stands. */
  why: string | null;
  /** True when a met checkpoint lapsed because a linked source made a confirmed move. */
  toReverify?: boolean;
}

export interface GoalCounts {
  met: number;
  unmet: number;
  unknown: number;
  total: number;
}

export const PACE_VERDICTS = ["done", "no_target", "overdue", "no_estimate", "behind", "on_track"] as const;
export type PaceVerdict = (typeof PACE_VERDICTS)[number];

export interface GoalPace {
  targetDate: string | null;
  /** Whole UTC calendar days to the target: 0 on the day, negative after. Null without a target. */
  daysToTarget: number | null;
  leaves: { done: number; countable: number; percent: number | null };
  laborSeconds: number | null;
  /** 0 when every member landed; null when nothing open is planned. */
  remainingSeconds: number | null;
  /** Some open member is unplanned or partly planned: the estimates are lower bounds. */
  partial: boolean;
  unplannedRefs: string[];
  verdict: PaceVerdict;
  message: string;
}

/** Criteria as a check reads their marks. Mirrors core `CriteriaCheck`. */
export interface CriteriaMarks {
  criteria: GoalCriterion[];
  counts: GoalCounts;
  /** Every criterion met; true when there are none. */
  met: boolean;
  /**
   * Present only while a mark counts for nothing: judged on one device while another removed its
   * criterion (`removed`), or an earlier of two concurrent judgements of one criterion
   * (`superseded`). The next criteria edit clears it. Mirrors core.
   */
  cleared?: ClearedCriterionMark[];
}

export interface MilestoneGoal extends CriteriaMarks {
  pace: GoalPace;
}

/** A mark that counts for nothing, and why. Mirrors core `ClearedCriterionMark`. */
export interface ClearedCriterionMark {
  criterion: string;
  verdict: CriterionVerdict;
  markedBy: string;
  markedAt: string;
  reason: "removed" | "superseded";
}

// ---------- the pickup queue (R2c / STA-168) ----------

/**
 * The queue as every surface prints it — the mirror of `QueueView` in
 * `src/core/queue-store.ts` and the JSON shape in design/queue.md. ONE shape for
 * `GET /api/queue` and for the result of every `POST /api/queue/*` write, so the
 * editor (R2d) redraws from a write result exactly as it does from a read.
 *
 * TWO ORDERS and both are here on purpose. `entries` is PLAN order: the rows a
 * human put in the queue, containers included, in the order they put them —
 * what the editor edits. `effective` is the plan with every container expanded
 * to leaf work and every row classified — what agents receive, and what the
 * READY list derives its order from.
 */
export const QUEUE_ELIGIBILITIES = [
  "resolved",
  "gated",
  "blocked",
  "claimed",
  "unavailable",
  // Pickup answers only (`/api/queue/next`), in a shared workspace: another member's ticket.
  "assigned_to_other_member",
  "eligible",
] as const;
export type QueueEligibility = (typeof QUEUE_ELIGIBILITIES)[number];

/** A live overlap among a milestone's members, from `/api/milestone`. */
export interface MilestoneOverlap {
  pairKey: string;
  policy: OverlapPolicy;
  files: string[];
  tickets: Array<{
    repositoryId: string; workspace: string; issueId: string; identifier: string; title: string;
    agent: string | null; member: boolean; runId: string | null; groupKey: string | null;
  }>;
}

/** What the queue knows about a row's coordination (`detail.coordination`): every part is optional. */
export type QueueRowCoordination = import("../../../../core/queue-store.js").QueueRowCoordination;

export interface QueueEntry {
  issueId: string;
  identifier: string;
  title: string;
  kind: IssueKind;
  status: IssueStatus;
  /** 1-based position in the WHOLE plan, resolved rows included. */
  planPosition: number;
  /** The sparse encoding behind `planPosition`; an implementation detail nobody types. */
  rank: number;
  parent: string | null;
  resolved: boolean;
  addedBy: string;
  addedAt: string;
  note: string | null;
}

export interface EffectiveQueueRow {
  /**
   * Which part of the order the row is in: the plan (`unqueued: false`), the follow-up band (only
   * under `queue.followUps = band`), or the rest of the open work. Absent from an older server.
   */
  band?: "plan" | "follow_up" | "unqueued";
  /** A detached finding: where it was found, its priority, proximity and age. Null otherwise. */
  followUp?: import("../../../../core/queue-store.js").EffectiveQueueRow["followUp"];
  /** A finding riding ahead of the work it blocks: that work's identifier. Null otherwise. */
  ridesWith?: string | null;
  /** The issue id the rider is placed before: its plan entry's, else the blocked row's. */
  ridesBefore?: string | null;
  /** The plan entry (issue id) the rider sits above, when the work it blocks is planned. */
  ridesBeforeEntry?: string | null;
  issueId: string;
  identifier: string;
  title: string;
  kind: IssueKind;
  status: IssueStatus;
  /** 1-based position in EFFECTIVE order — the number a strict refusal speaks. */
  position: number;
  /** The plan row this came from, or the container's; null in the unqueued band. */
  planPosition: number | null;
  /** The queued container this row was expanded out of. */
  via: string | null;
  /** True for a row after the last plan row: still work, just later. */
  unqueued: boolean;
  eligibility: QueueEligibility;
  /** Current holder activity and scope, or null for a fresh pickup. */
  claim: ClaimActivity | null;
  /** A sentence for a human; null when the row is eligible. */
  reason: string | null;
  /** Machine-readable reasons and any coordination facts, including on eligible rows. */
  detail: (Record<string, unknown> & { coordination?: QueueRowCoordination }) | null;
  /** A milestone member in another workspace, shown read-only: it is taken from that workspace's queue. */
  foreign?: boolean;
  /** The row's workspace, on a milestone row placed in a stream. */
  workspace?: string | null;
  /** The milestone stream the row runs in, when the milestone names streams. */
  streamKey?: string | null;
  streamName?: string | null;
  /**
   * Where the ticket came from: `source_review` is a review Staple filed for a moved source,
   * `finding` a ticket found in another. Absent on a foreign row and from an older server.
   */
  originKind?: string;
  originId?: string | null;
  /** Source review metadata on a `source_review` queue row when coordination is on. */
  review?: {
    consumerId: string;
    consumerRef: string;
    sourceRepositoryId: string;
    sourceIssueId: string;
    sourceRef: string;
    sourceName: string;
    fromLabel: string;
    toLabel: string;
    matched: number | null;
    total: number | null;
    watches: string[];
  };
  reviewSummary?: string;
  /** The milestone target date this row inherits. Explains urgency; never reorders. */
  dueAt: string | null;
  /**
   * The milestone this row is planned under — its own membership, else the
   * nearest ancestor's — outermost first. At most one element, because a
   * milestone cannot be a member of a milestone; empty when there is none.
   */
  milestonePath: string[];
  /** The row's ANCESTOR epics, outermost first; empty for a top-level row. */
  epicPath: string[];
  parent: string | null;
}

export interface QueueView {
  /** The CAS base every mutation is checked against. */
  revision: number;
  /** The workspace's `queue.overlapPolicy`. Absent from an older server. */
  overlapPolicy?: OverlapPolicy;
  entries: QueueEntry[];
  effective: EffectiveQueueRow[];
  /** Only on an enqueue: the issue was already in the plan and nothing was written. */
  replayed?: boolean;
  /** The workspace's `queue.policy`: under `strict` a later row cannot be claimed. */
  policy?: QueuePolicy;
  /** The workspace's `queue.followUps`: `band` gives detached findings their own band after the plan. */
  followUps?: FollowUpPickup;
}

export type QueuePolicy = "advisory" | "strict";
export type FollowUpPickup = import("../../../../core/follow-ups.js").FollowUpPickup;

/** `GET /api/queues`: every workspace's plan, one section each, and the ones that could not be read. */
export interface HubQueues {
  workspaces: Array<QueueView & { slug: string; prefix: string; policy: QueuePolicy }>;
  failed: Array<{ workspace: string; message: string }>;
}

/** One workspace's plan in numbers, and what an agent asking now is handed. */
export type WorkspaceQueueSummary = import("../../../../core/queue-summary.js").WorkspaceQueueSummary;

/** `GET /api/queues?summary=1`: what the navigation says about each plan. */
export interface QueueSummaries {
  workspaces: WorkspaceQueueSummary[];
  failed: HubQueues["failed"];
}

/** `GET /api/queue/next`: the one row an agent should take, and what it stepped over. */
export interface QueueNext {
  scope?: import("../../../../core/queue-store.js").QueueScope;
  revision: number;
  next: EffectiveQueueRow | null;
  skipped: EffectiveQueueRow[];
}

// ---------- projects (migration 009) ----------

/** Mirrors `PROJECT_KINDS` / `PROJECT_SOURCE_KINDS` in src/core/types.ts. */
export const PROJECT_KINDS = ["unmanaged", "managed"] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];
export const PROJECT_SOURCE_KINDS = ["github", "local"] as const;
export type ProjectSourceKind = (typeof PROJECT_SOURCE_KINDS)[number];

/** Mirrors `Project` in src/core/types.ts. */
export interface Project {
  id: string;
  slug: string;
  name: string;
  kind: ProjectKind;
  /** Null exactly when `kind` is `unmanaged`. */
  sourceKind: ProjectSourceKind | null;
  /** The GitHub URL or the local path; null exactly when `kind` is `unmanaged`. */
  source: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * One `/api/projects` row. Labelled with its workspace for the reason `IssueRow`
 * is: in hub mode the read answers every workspace at once, and two projects
 * called `docs` in two workspaces have to be tellable apart.
 */
export interface ProjectRow {
  workspace: string;
  project: Project;
}

/** What `/api/project/delete` answers: the row that went, and how many issues it let go of. */
export interface ProjectRemoval extends ProjectRow {
  unassigned: number;
}

/** What a create or an update says about a project. Absent fields keep their value on update. */
export interface ProjectFieldsInput {
  name?: string | null;
  kind?: ProjectKind | null;
  sourceKind?: ProjectSourceKind | null;
  source?: string | null;
}

/** Failed automatic runs in a row, since when, and what the last one said (`auto-state.ts`). */
export interface AutoSyncFailing {
  attempts: number;
  since: string;
  at: string;
  code: string | null;
  message: string;
}

/**
 * `GET /api/cloud/status` — mirrors `CloudSurfaceReport` in
 * src/core/cloud/surface.ts, the ONE contract the CLI, MCP, HTTP and this page
 * all render.
 *
 * Hand-kept like the rest of this file, but NOT unchecked:
 * `test/contract-ui-types.test.ts` asserts this interface exactly equal to the
 * core one at compile time, so the two cannot drift the way a hand-kept mirror
 * otherwise silently does.
 *
 * Every field is present in every state. The page therefore never asks "does
 * this repository have a cursor" — it asks what the cursor IS, and gets null
 * when there has not been one.
 */
export interface CloudSurfaceReport {
  state: "disconnected" | "manual" | "automatic" | "offline" | "revoked" | "removed" | "auth_failed";
  /** What this page may OFFER. offline/revoked/auth_failed are still connected. */
  mode: "disconnected" | "manual" | "automatic";
  detail: string;
  repositoryId: string | null;
  endpoint: string | null;
  deviceId: string | null;
  label: string | null;
  credentialMechanism: "keychain" | "secret-tool" | "file" | null;
  credentialPresent: boolean;
  auto: boolean;
  backup: boolean;
  /** The current members when the workspace is shared (2+), automatic sync locked on; null otherwise. */
  shared: { members: Array<{ name: string; memberId: string; self: boolean }>; autoSync: "locked-on" } | null;
  connectedAt: string | null;
  checked: boolean;
  pending: number;
  cursor: string | null;
  epoch: number | null;
  lastSyncAt: string | null;
  conflicts: { open: number; resolved: number };
  /** Entities set aside, naming what this device does not hold yet (`quarantine.ts`). */
  quarantined: number;
  leases: { held: number };
  warnings: string[];
  failure: {
    code: "offline" | "revoked" | "removed" | "auth_failed" | "no_identity" | "sync_failing";
    summary: string;
    remedy: string;
  } | null;
  /** Automatic sync failing on this device; null unless `failure.code` is `sync_failing`. */
  autoSyncFailing: AutoSyncFailing | null;
  /**
   * Static text, and ONLY when disconnected.
   *
   * The page deliberately does not render it. `design/sync.md` permits a static
   * hint before connect, but permitting is not requiring, and this page's
   * requirement is the stronger one: *"The UI does not prompt."* The field is
   * mirrored because it is part of the contract, and left unrendered because
   * rendering it is precisely the nag the invariant forbids.
   */
  hint: string | null;
}

/**
 * One row of `GET /api/hub/workspaces` (`WorkspaceInventoryRow` in src/ui/workspace-routes.ts,
 * pinned equal by test/contract-ui-types.test.ts): a workspace on this computer's list and its
 * state here. The Workspaces page draws it.
 */
export interface WorkspaceInventoryRow {
  slug: string;
  prefix: string;
  kind: string;
  /** The registered database; null for a row with no path on this computer. */
  path: string | null;
  /** The project folder; null for a workspace without one, and for an absent row. */
  folder: string | null;
  displayPath: string | null;
  state: "available" | "missing" | "absent" | "unreadable";
  /** Why it cannot be opened, for `unreadable`. */
  problem: string | null;
  layout: "current" | "legacy" | "global" | null;
  git: boolean;
  addedAt: string;
  lastSeenAt: string | null;
  /** Its sync connection here, and how many people share it (from the members cache; null when unknown). */
  sync: { state: string; auto: boolean; members: number | null } | null;
  /** From the workspace itself, when this server has it open. */
  tasks: number | null;
  open: number | null;
  lastActivity: string | null;
}

/** `GET /api/hub/workspaces`: every row on this computer's list. */
export interface WorkspaceInventory {
  mode: UiMode;
  workspaces: WorkspaceInventoryRow[];
  counts: { total: number; available: number; missing: number; absent: number; unreadable: number };
  registryVersion: string | null;
  host: { name: string; remote: boolean };
}

/**
 * Setting a workspace up from the page: the Add workspace dialog's wire types, mirrors of
 * src/core/folder-list.ts, src/onboarding/workspace-inspect.ts and src/onboarding/discover-jobs.ts,
 * pinned equal by test/contract-ui-types.test.ts.
 */
export interface FolderEntry {
  name: string;
  path: string;
  git: boolean;
  workspace: "current" | "legacy" | null;
  registered: string | null;
  readable: boolean;
}

/** `POST /api/fs/list`: one folder of the computer that runs Staple, directories only. */
export interface FolderListing {
  path: string;
  displayPath: string;
  parent: string | null;
  entries: FolderEntry[];
  total: number;
  hidden: number;
  truncated: boolean;
  limit: number;
  denied: { code: string; message: string } | null;
}

export const WORKSPACE_CLASSIFICATIONS = [
  "create",
  "register",
  "registered",
  "legacy",
  "resume",
  "absent_match",
  "absent_mismatch",
  "moved",
  "worktree",
  "inside_workspace",
  "git_subdir",
  "name_taken",
  "conflict",
  "blocked",
  "unsafe",
  "not_found",
  "denied",
] as const;
export type WorkspaceClassification = (typeof WORKSPACE_CLASSIFICATIONS)[number];

/** `POST /api/hub/workspaces/inspect`'s verdict: what adding or locating a folder would do. */
export interface WorkspaceVerdict {
  intent: "add" | "locate";
  classification: WorkspaceClassification;
  path: string | null;
  displayPath: string | null;
  reason: string;
  cause: "no_folder" | "not_directory" | "no_workspace" | "permission" | null;
  actionable: boolean;
  workspace: { slug: string; prefix: string; layout: "current" | "legacy" | "global"; dbPath: string } | null;
  prefix: { allocated: string; natural: string; heldBy: string | null } | null;
  writes: Array<{ path: string; role: "database" | "guide" | "gitignore" | "manifest"; optional: boolean }>;
  listed: { slug: string; prefix: string; path: string | null; state: "available" | "missing" | "absent" } | null;
  redirect: { kind: "worktree" | "inside_workspace" | "repository_root"; path: string | null; workspace: { slug: string; prefix: string } | null } | null;
  migration: { from: string; to: string } | null;
  unsafe: { kind: string } | null;
  repair: { command: string } | null;
  stats: { tasks: number; lastChange: string | null } | null;
}

export interface WorkspaceConsentTicket {
  readonly id: string;
  readonly digest: string;
  readonly expiresAt: string;
}

export interface WorkspaceInspectResponse {
  verdict: WorkspaceVerdict;
  ticket: WorkspaceConsentTicket | null;
  host: { name: string; remote: boolean };
}

/** `POST /api/hub/workspaces/add`: what was done. */
export interface WorkspaceAddResult {
  classification: WorkspaceClassification;
  workspace: { slug: string; prefix: string; dbPath: string; layout: string; kind: string };
  created: boolean;
  guideWritten: boolean;
  gitignoreWritten: boolean;
  migrated: boolean;
  warnings: string[];
  hub: string;
  hubError: string | null;
  registryVersion: string | null;
}

/** `POST /api/hub/workspaces/locate`. */
export interface WorkspaceLocateResult {
  classification: WorkspaceClassification;
  workspace: { slug: string; prefix: string; dbPath: string; kind: string };
  registryVersion: string | null;
}

export type DiscoverCandidateState = "registered" | "moved" | "unregistered" | "prefix-conflict" | "slug-conflict" | "ambiguous" | "in-migration" | "unreadable";

/** One workspace a search found, classified against the list. */
export interface DiscoverCandidate {
  dir: string;
  dbPath: string | null;
  layout: "current" | "legacy" | null;
  ambiguous: boolean;
  aliased: boolean;
  /** A move's journal found here (`JournalState` in src/core/path-migration.ts). */
  journalState: "planned" | "locked" | "snapshotted" | "target_installed" | "hub_repaired" | "complete" | "rollback_required" | null;
  slug: string | null;
  prefix: string | null;
  readError: string | null;
  state: DiscoverCandidateState;
  registeredPath: string | null;
  registrable: boolean;
  reason: string;
}

/** A Find in a folder job as a request sees it (`POST /api/hub/discover`, `/status`, `/cancel`). */
export interface DiscoverJobView {
  id: string;
  root: string;
  displayRoot: string;
  state: "running" | "done" | "cancelled" | "failed";
  scannedDirs: number;
  maxDirs: number;
  maxDepth: number;
  truncated: boolean;
  limitReached: boolean;
  elapsedMs: number;
  candidates: DiscoverCandidate[];
  denied: Array<{ path: string; reason: string }>;
  deniedCount: number;
  skipped: Record<string, number>;
  error: string | null;
}

/** `POST /api/hub/discover/register`. */
export interface DiscoverRegisterResult {
  registered: Array<{ dir: string; slug: string; prefix: string; path: string; outcome: string }>;
  failed: Array<{ dir: string; slug: string | null; state: string; reason: string }>;
  registryVersion: string | null;
}

/**
 * `GET /api/cloud/workspaces` — every registered workspace with its OWN
 * connection state. S16 (STA-275). Mirrors `HubCloudReport` in
 * src/core/cloud/hub-surface.ts, and pinned equal to it by
 * `test/contract-ui-types.test.ts`.
 *
 * ## Why the rows are not `CloudSurfaceReport`s
 *
 * `CloudSurfaceReport` carries `pending`, `cursor`, `epoch`, conflicts and
 * leases, all of which come out of a workspace's DATABASE. An array of them
 * would mean this page opened — and migrated — every workspace on the machine,
 * on every poll. So a row is a connection state and nothing more; the
 * single-workspace `/api/cloud/status` is still where counters come from, for
 * the one workspace being looked at.
 *
 * A list is for choosing. Choosing needs to know which workspaces are connected,
 * to what, and whether background sync is on. It does not need each one's
 * outbox depth.
 */
export interface HubWorkspaceReport {
  slug: string;
  prefix: string;
  /** The workspace database path, as the hub registered it. */
  path: string;
  kind: string;
  /** False is `hub ls`'s MISSING: the file is not on this machine right now. */
  available: boolean;
  /**
   * True when staple records this workspace's sync identity the next time it
   * opens it — every workspace outside a version control checkout. S17.
   *
   * The field the settings page needed and did not have. Without it there is one
   * "no identity" state and one sentence for it, and that sentence has to name
   * `staple init` — which for this half of the rows is wrong advice that mints a
   * SECOND identity. With it, a row here needs no instruction at all: pressing
   * Connect opens the workspace, which records one.
   */
  recordsIdentityOnOpen: boolean;
  /**
   * Can any control on this row do anything? Decided in `hub-surface.ts`.
   *
   * NOT `skip === null`, and the browser must not re-derive it. A row that will
   * record its identity on its next open is skipped by a hub-wide fan-out and is
   * still connectable from its own button — a rule about `repo-identity.ts` that
   * has no business being restated in a React component.
   *
   * The surface GROUPS on `available` and COUNTS on this. They are different
   * questions: a reachable workspace inside a checkout with no manifest is
   * `available: true, actionable: false`, and it must stay in the main list.
   */
  actionable: boolean;
  repositoryId: string | null;
  /**
   * A deliberate SUBSET of `CloudSurfaceReport["state"]`. `offline` and
   * `revoked` need an authenticated round trip, and this route makes none — so
   * a union admitting them would promise information the server cannot produce.
   */
  state: "disconnected" | "manual" | "automatic" | "auth_failed" | "removed";
  mode: "disconnected" | "manual" | "automatic";
  endpoint: string | null;
  deviceId: string | null;
  label: string | null;
  credentialMechanism: "keychain" | "secret-tool" | "file" | null;
  /**
   * `null` means NOT ASKED, not "no credential".
   *
   * Establishing it is a keychain subprocess per workspace, and this page polls.
   * The route deliberately does not probe, so this is always null here; the
   * field exists because `staple cloud status --all` does probe and shares the
   * type.
   */
  credentialPresent: boolean | null;
  /** Who removed this device's member, when `state` is `removed`. */
  removedBy?: string | null;
  auto: boolean;
  /** When automatic sync next tries, if it is waiting; else null (`hub-surface.ts`). */
  autoWaitingUntil: string | null;
  /** Automatic sync failing for this workspace on this device, else null. */
  autoSyncFailing: AutoSyncFailing | null;
  backup: boolean;
  connectedAt: string | null;
  /**
   * Why a hub-wide operation would not act on this row, or null.
   *
   * Orthogonal to `state`: a workspace whose disk is unmounted but which has a
   * connection record is genuinely `manual` AND genuinely not something a
   * fan-out will touch. Two facts, two fields.
   */
  skip: "unavailable" | "no_identity" | "problem" | null;
  skipDetail: string | null;
}

export interface HubCloudReport {
  workspaces: HubWorkspaceReport[];
  counts: {
    total: number;
    connected: number;
    disconnected: number;
    skipped: number;
    /**
     * Rows a control could act on. THE number the header leads with.
     *
     * `total - skipped` is not this: a workspace that records its identity on its
     * next open is skipped by a fan-out and actionable from a button. "7
     * workspaces" said about a list of which four point at paths that no longer
     * exist is a true number answering a question nobody asked.
     */
    actionable: number;
    automatic: number;
    /** Of those, the ones whose automatic sync is failing. */
    failing: number;
  };
  /**
   * The hub itself, as opposed to the workspaces under it. S18 (STA-279).
   *
   * Deliberately not folded into `counts`. `counts` answers questions about the
   * LIST; this answers questions about the THING the list hangs off, and the old
   * page's core readability problem was that it never distinguished them — it
   * showed the current workspace's connection above a list of other workspaces,
   * so the state on screen belonged to something other than the list it sat on.
   *
   * The backup sentences travel on the report rather than being written in the
   * component, so that whatever decides what a hub backup CONTAINS is the same
   * thing that decides what the UI SAYS it contains. A component that wrote its
   * own copy of that sentence would be a second source of truth for a promise
   * about somebody's data.
   */
  self: {
    registered: number;
    present: number;
    /** Registered here, database not on this machine. What a new machine lacks. */
    absent: number;
    crossLinks: number;
    backupHeadline: string;
    backupContents: readonly string[];
    backupExclusions: readonly string[];
    /**
     * The HUB's own connection — S22 (STA-283). Mirrors `HubSelfReport.registry`
     * in src/core/cloud/hub-surface.ts.
     *
     * Every field is locally establishable. There is deliberately no `epoch`
     * and no `lastPublishedAt`: `hubCloudReport` makes no authenticated round
     * trip, and an epoch is only knowable from a push or snapshot response. A
     * mirror that grew either would be a type promising the page information the
     * route cannot produce, which is the same failure the narrow
     * `HubWorkspaceReport["state"]` union is written to avoid.
     *
     * `consent` is false whenever `connected` is false, and the panel must
     * DISABLE the toggle rather than let it error: `setRegistryConsent` refuses
     * `not_found` on an unconnected hub rather than springing a record into
     * existence, so there is nowhere for a true to live.
     */
    registry: {
      /**
       * The hub's registry identity, or null when it has none — STA-289. Read with
       * `storedHubId()`, so a page that looks at this never mints one.
       */
      hubId: string | null;
      connected: boolean;
      endpoint: string | null;
      /**
       * The sentence that must appear wherever this consent is granted, carried
       * on the report for the same reason `backupHeadline` is: the browser
       * cannot import `src/core`, so a client-side copy would be a second
       * wording with nothing holding it in step.
       */
      disclosure: string;
      consent: boolean;
      /**
       * This machine's hub BACKUP consent — STA-289. The local half only; the
       * service's half is learned from a button that asks, never from this read.
       */
      backup: boolean;
    };
  };
  /** Sorted and deduped. A hub spanning two services is legitimate. */
  endpoints: string[];
}

/**
 * What one row's control just did — S19 (STA-280). Mirrors `HubWorkspaceOutcome`
 * in src/core/cloud/hub-surface.ts, and pinned equal to it by
 * `test/contract-ui-types.test.ts`.
 *
 * One shape for all six verbs, so the surface renders one outcome line rather
 * than six written by whoever added each verb last.
 *
 * `slug` is on it although the caller knew which row it pressed, and it is not
 * redundant: it is the EVIDENCE. An outcome whose slug does not match the row it
 * is rendered against is the exact defect S19 asks to be prevented, and a result
 * that carried no name could not be checked. The panel keys its outcome map on
 * `outcome.slug` for that reason, not on the slug it sent.
 */
export interface HubWorkspaceOutcome {
  slug: string;
  /** S22 (STA-283): `registry` is the hub's own consent, and arrives with the empty slug. */
  action: "connect" | "sync" | "auto" | "backup" | "disconnect" | "remove" | "registry";
  status: "ok" | "skipped" | "failed";
  /** One sentence for a human. Never parsed — decisions come from `status`. */
  detail: string;
  /** ISO 8601. */
  at: string;
}

/** What every per-row route answers with: the act's outcome, plus the refreshed list. */
export interface HubActionResult {
  outcome: HubWorkspaceOutcome;
  report: HubCloudReport;
}

/**
 * `POST /api/hub/backup` — what a hub backup wrote.
 *
 * Carries no `outcome`, unlike every per-row result, because there is no row it
 * happened to. The counts are the receipt: they are what the operator can check
 * against the panel to see that the backup covered what the panel said it would.
 */
export interface HubBackupResult {
  /** Where it was written, on this machine. */
  path: string;
  workspaces: number;
  crossLinks: number;
  report: HubCloudReport;
}

/**
 * `POST /api/cloud/workspace/connect/preview` — one row's connect preview.
 *
 * `preview` and `consent` are BOTH null when the fan-out would skip this row,
 * and `reason` is the fan-out's own sentence for why. A ticket for something
 * that will not happen would be a consent with no subject.
 */
export interface HubConnectPreviewResult {
  slug: string;
  action: "connect" | "reconnect" | "skip";
  reason: string;
  preview: ConnectPreview | null;
  consent: ConsentTicket | null;
  report: HubCloudReport;
}

/**
 * ─── THE HUB-WIDE FAN-OUT — S18 (STA-279) ─────────────────────────────────────
 *
 * `POST /api/hub/connect/preview` — what connecting EVERY registered workspace
 * would do, before anything has been sent. Mirrors `HubConnectPreview` in
 * src/core/cloud/hub-preview.ts, and pinned equal to it by
 * `test/contract-ui-types.test.ts`.
 *
 * ## Why this one is pinned, when `HubActionResult` and `HubBackupResult` are not
 *
 * Those two are response ENVELOPES this file invented. This is the CONSENT
 * MECHANISM, and it earns its pin by the same rule `ConnectPreview` does, at N
 * times the stake: *"showing the endpoint and repository identity before any
 * remote call is the consent mechanism, not a courtesy."*
 *
 * A field dropped from this mirror is not a stale type — it is a disclosure that
 * stopped being made about somebody's whole machine. `entries[].preview` is
 * where each workspace's endpoint, repository id and credential store live, and
 * `entries[].reason` is the sentence explaining why a row will be skipped rather
 * than connected. A hub-wide consent screen that silently stopped rendering
 * either of those would be asking for agreement to a count, which is the exact
 * objection this feature was refused on twice before it was built.
 */
export type HubConnectAction = "connect" | "reconnect" | "skip";

/** What a fan-out would do to ONE workspace, and why. */
export interface HubConnectEntry {
  slug: string;
  prefix: string;
  path: string;
  kind: string;
  available: boolean;
  repositoryId: string | null;
  action: HubConnectAction;
  /** Always present, for every action. A sentence, not a code. */
  reason: string;
  /**
   * Why this row is not actionable at all, or null.
   *
   * Distinct from `action: "skip"`, which is broader: a workspace skipped only
   * because it is ALREADY CONNECTED is perfectly actionable and carries
   * `skip: null`. Collapsing the two would make "not connected because something
   * is wrong" and "not connected because nothing needs doing" indistinguishable,
   * and they have opposite remedies.
   */
  skip: "unavailable" | "no_identity" | "problem" | null;
  /**
   * The per-workspace preview this fan-out would act on, or null for a skipped
   * row. **This is what the consent screen renders per row**, and it is the
   * answer to "one enrollment secret against N services": each row names the
   * endpoint and credential store its own secret would go to.
   */
  preview: ConnectPreview | null;
}

export interface HubConnectPreview {
  /** The normalized origin every actionable entry would be connected to. */
  readonly endpoint: string;
  readonly entries: readonly HubConnectEntry[];
  readonly willConnect: number;
  readonly willReconnect: number;
  readonly willSkip: number;
  /**
   * Always false, for every workspace. A field rather than prose for the same
   * reason `ConnectPreview.autoAfterConnect` is one: a hub-wide connect is not a
   * hub-wide automatic-sync consent, and there is no argument on this path that
   * could make it one.
   */
  readonly autoAfterConnect: false;
}

/**
 * `POST /api/hub/connect/preview` — the preview, and ONE TICKET PER ACTIONABLE
 * ROW.
 *
 * A ticket per row rather than one for the gesture, because the confirm step has
 * to be over the ENUMERATION and not over a number. Each row's endpoint,
 * repository, device, label and credential store are inside its own digest, so a
 * row whose facts changed while the screen was up is refused by name.
 *
 * A skipped row gets no ticket at all: a consent for something that will not
 * happen is a consent with no subject.
 */
export interface HubConnectPreviewResponse {
  preview: HubConnectPreview;
  consents: Array<{ slug: string; consent: ConsentTicket }>;
  report: HubCloudReport;
}

/**
 * What a hub-wide verb did, per workspace — S18 (STA-279).
 *
 * A TABLE, and that is the resolution of the recorded refusal that a fan-out
 * *"produces a per-workspace outcome a dialog has nowhere to put"*. It is true
 * that a toast has nowhere to put it. `HubConnectOutcome`, `HubSyncOutcome` and
 * `HubDisconnectOutcome` are already per-workspace shapes precisely because a
 * fan-out had no other way to report, and the server normalizes all three into
 * the row shape S19 pinned — so the page renders one table with one renderer,
 * and a fourth verb cannot invent a fifth wording for a failure.
 *
 * `ok + skipped + failed === workspaces.length`, always. Every registered
 * workspace gets a row including the ones nothing happened to: a report that
 * listed only the failures would be indistinguishable, on a good day, from a
 * button that did nothing.
 */
export interface HubFanOut {
  action: "connect" | "sync" | "disconnect";
  /** ISO 8601, so the panel can say "a moment ago" without guessing. */
  at: string;
  ok: number;
  skipped: number;
  failed: number;
  workspaces: HubWorkspaceOutcome[];
}

/** What `/api/hub/connect`, `/api/hub/sync` and `/api/hub/disconnect` answer with. */
export interface HubFanOutResult {
  fanOut: HubFanOut;
  report: HubCloudReport;
}

/**
 * `POST /api/hub/unregister` without `confirm` — what removal WOULD do, having
 * written nothing. The same previews-by-default discipline as the `hub_prune`
 * tool, and what lets the confirmation state a fact rather than a hope.
 */
export interface HubUnregisterPreviewResult {
  preview: {
    slug: string;
    prefix: string;
    path: string;
    available: boolean;
    /** Removal is refused while true: it would orphan this machine's credential. */
    connected: boolean;
    crossLinks: Array<{
      blockerWs: string;
      blockerIdentifier: string;
      blockedWs: string;
      blockedIdentifier: string;
    }>;
  };
  report: HubCloudReport;
}

/**
 * The endpoint half of a connect preview — S13 (STA-258). Mirrors `CloudEndpoint`
 * in src/core/cloud/endpoint.ts.
 */
export interface CloudEndpointView {
  readonly origin: string;
  readonly host: string;
  readonly loopback: boolean;
}

/**
 * `POST /api/cloud/connect/preview` — mirrors `ConnectPreview` in
 * src/core/cloud/preview.ts, and pinned equal to it by
 * test/contract-ui-types.test.ts.
 *
 * This one is pinned for a stronger reason than convenience. The preview IS the
 * consent mechanism: *"showing the endpoint and repository identity before any
 * remote call is the consent mechanism, not a courtesy."* A mirror that quietly
 * lost a field would be a consent screen that had stopped disclosing something —
 * `credentialFallbackReason`, say, which is the sentence explaining that the
 * secret is about to go into a file because the keychain would not open. Silent
 * divergence here is not a stale type; it is an under-informed human.
 */
export interface ConnectPreview {
  readonly endpoint: CloudEndpointView;
  readonly repositoryId: string;
  /** Null when this machine has never minted one; connecting mints it. */
  readonly deviceId: string | null;
  readonly label: string;
  readonly credentialMechanism: "keychain" | "secret-tool" | "file";
  /** Why the OS store was not chosen, when it was not. Shown, never swallowed. */
  readonly credentialFallbackReason: string | null;
  readonly alreadyConnected: boolean;
  /** The endpoint the existing connection names, when it differs from this one. */
  readonly existingEndpoint: string | null;
  /** Always false, as a FIELD rather than as prose: connecting does not start syncing. */
  readonly autoAfterConnect: false;
}

/**
 * The ticket returned beside a preview — the only thing `/api/cloud/connect`
 * accepts. See src/core/cloud/consent.ts: that route has no endpoint parameter,
 * so a client cannot connect without having been handed, in a prior response,
 * the preview describing what it would connect to.
 */
export interface ConsentTicket {
  id: string;
  digest: string;
  expiresAt: string;
}

export interface ConnectPreviewResponse {
  preview: ConnectPreview;
  consent: ConsentTicket;
}

/**
 * One row of `POST /api/cloud/devices` — mirrors `RemoteDevice` in
 * src/core/cloud/client.ts. The server's list is the authority; this page never
 * derives it from local state.
 */
export interface RemoteDevice {
  deviceId: string;
  label: string | null;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
  self: boolean;
}

/** What every cloud mutation answers with: the act's outcome, plus the refreshed report. */
export interface CloudMutationResult {
  report: CloudSurfaceReport;
}

// ─── THE HUB REGISTRY LEG — STA-289 ──────────────────────────────────────────
//
// Mirrors of what `src/core/cloud/hub-registry.ts`, `hub-registry-ops.ts`,
// `hub-scope.ts`, `client.ts` and `hub-registry-service.ts` return, for the
// eleven `/api/hub/registry/*` routes. The four a person agrees to something
// over, or reads to decide what to do next — the adoption preview, the restore
// report, the backup a restore is confirmed against, and the publish report —
// are pinned equal to core by `test/contract-ui-types.test.ts`.

/** One workspace in a registry. Mirrors `RegistryEntry`. */
export interface RegistryEntry {
  readonly repositoryId: string | null;
  readonly slug: string;
  readonly prefix: string;
  readonly kind: string;
  readonly addedAt: string;
}

/** One cross-workspace link in a registry. Mirrors `RegistryCrossLink`. */
export interface RegistryCrossLink {
  /** Null when that end cannot be identified; such a link is reported, never adopted. */
  readonly blockerRepositoryId: string | null;
  readonly blockerWs: string;
  readonly blockerIdentifier: string;
  readonly blockedRepositoryId: string | null;
  readonly blockedWs: string;
  readonly blockedIdentifier: string;
  readonly type: "blocks";
}

/** Mirrors `HubRegistryPayload`. */
export interface HubRegistryPayload {
  readonly format: number;
  readonly hubId: string;
  readonly capturedAt: string;
  readonly workspaces: readonly RegistryEntry[];
  readonly crossLinks: readonly RegistryCrossLink[];
  /** Only on a registry read from the service: links it holds as removed. */
  readonly retractedCrossLinks?: readonly RegistryCrossLink[];
}

/** What adoption does with one incoming workspace. Mirrors `AdoptionOutcome`. */
export type AdoptionOutcome = "current" | "adopted" | "absent" | "declined" | "conflict" | "unmatchable";

/** Mirrors `AdoptionDecision`. `reason` is a sentence for every outcome, never a code. */
export interface AdoptionDecision {
  readonly entry: RegistryEntry;
  readonly outcome: AdoptionOutcome;
  readonly reason: string;
  readonly localSlug: string | null;
  readonly conflict: {
    readonly field: "prefix" | "slug";
    readonly value: string;
    readonly heldBySlug: string;
    readonly heldByRepositoryId: string | null;
  } | null;
}

/** What adoption does with one link. Mirrors `CrossLinkOutcome`. */
export type CrossLinkOutcome = "added" | "current" | "skipped" | "removed" | "kept_removed" | "kept_linked";

/** Mirrors `CrossLinkDecision`. */
export interface CrossLinkDecision {
  readonly link: RegistryCrossLink;
  readonly outcome: CrossLinkOutcome;
  readonly reason: string;
}

/**
 * Mirrors `AdoptionReport`. **A preview of this is what an apply is agreed to**, so it
 * is pinned: one decision per incoming workspace and one per link, and a mirror that
 * dropped either list would be a consent screen that stopped listing what it changes.
 */
export interface AdoptionReport {
  readonly hubId: string;
  readonly capturedAt: string;
  readonly decisions: readonly AdoptionDecision[];
  readonly crossLinks: {
    readonly added: number;
    readonly skipped: number;
    readonly current: number;
    readonly removed: number;
    readonly keptRemoved: number;
    readonly keptLinked: number;
  };
  readonly crossLinkDecisions: readonly CrossLinkDecision[];
  /** True when nothing was written. */
  readonly dryRun: boolean;
}

/**
 * One hub backup on the service. Mirrors `RemoteBackup` in src/core/cloud/client.ts.
 *
 * A restore is confirmed over `backupId`, `epoch` and `entityCount` from one of these,
 * and the server refuses if its own list disagrees — so a mirror that lost a field
 * would make the confirmation name something the server then checks against nothing.
 */
export interface RemoteBackup {
  backupId: string;
  epoch: number;
  cutoffSeq: number;
  entityCount: number;
  opCount: number;
  schemaVersion: number;
  protocol: number;
  /** `manual` for one a person took; `pre-restore` for the undo a restore takes. */
  kind: string;
  createdAt: number;
  createdByDevice: string;
}

/** Mirrors `HubRestoreReport`. The service half is done; `adoption` is a preview. */
export interface HubRestoreReport {
  readonly hubId: string;
  readonly backupId: string;
  readonly fromEpoch: number | null;
  readonly toEpoch: number | null;
  readonly entityCount: number;
  /** The undo: an ordinary hub backup, restorable the same way. */
  readonly preRestoreBackupId: string | null;
  readonly turns: number;
  readonly registry: HubRegistryPayload;
  readonly adoption: AdoptionReport;
}

/** A workspace that could not be published. Mirrors `UnpublishableEntry`. */
export interface UnpublishableEntry {
  readonly entry: RegistryEntry;
  readonly reason: string;
}

/** A link that could not be published. Mirrors `UnpublishableLink`. */
export interface UnpublishableLink {
  readonly link: RegistryCrossLink;
  readonly reason: string;
}

/** Mirrors `RetainedEdge`. */
export interface RetainedEdge {
  readonly entityId: string;
  readonly reason: string;
}

/** Mirrors `LinkRef`. */
export interface LinkRef {
  readonly entityId: string;
  readonly blockerIdentifier: string;
  readonly blockedIdentifier: string;
}

/**
 * "This machine calls it X; the registry calls it Y." Mirrors `RenamedEntry`.
 * Informational only: names are create-only, so nothing was overwritten.
 */
export interface RenamedEntry {
  readonly entityId: string;
  readonly local: string;
  readonly published: string;
  readonly localPrefix?: string;
  readonly publishedPrefix?: string;
  readonly localKind?: string;
  readonly publishedKind?: string;
}

/** Mirrors `RegistryIdentityReconciliation` in src/core/cloud/hub-scope.ts. */
export interface RegistryIdentityReconciliation {
  readonly updated: readonly { slug: string; repositoryId: string }[];
  readonly problems: readonly { slug: string; problem: string }[];
  readonly duplicates: readonly { repositoryId: string; slugs: readonly string[] }[];
}

/** What one publish did. Mirrors `PublishReport` in src/core/cloud/hub-registry-service.ts. */
export interface PublishReport {
  readonly hubId: string;
  readonly endpoint: string;
  readonly epoch: number;
  readonly published: number;
  readonly created: number;
  readonly updated: number;
  readonly batches: number;
  readonly applied: number;
  /** Should always be zero; non-zero means the service may not match this machine. */
  readonly deduplicated: number;
  readonly unpublishable: readonly UnpublishableEntry[];
  readonly unpublishableLinks: readonly UnpublishableLink[];
  readonly retained: readonly RetainedEdge[];
  readonly retracted: readonly LinkRef[];
  readonly relinked: readonly LinkRef[];
  readonly renamed: readonly RenamedEntry[];
  /** What the service holds that this machine lacks. Adopting takes it on. */
  readonly unadopted: {
    readonly registrations: readonly { entityId: string; slug: string }[];
    readonly crossLinks: readonly LinkRef[];
  };
  readonly identities: RegistryIdentityReconciliation;
  readonly upToDate: boolean;
}

/** What the page shows before a restore: the CLI's disclosure, carried by the server. */
export interface HubRestoreNotice {
  readonly headline: string;
  readonly bullets: readonly string[];
}

/** `POST /api/hub/registry/identity/mint`. */
export interface HubIdentityMintResult {
  hubId: string;
  minted: boolean;
  report: HubCloudReport;
}

/**
 * `POST /api/hub/registry/identity`. `needsConfirm` means nothing changed yet and
 * `notice` is the orphan disclosure to show before asking again with `confirm`.
 */
export interface HubIdentityResult {
  hubId: string;
  adopted: boolean;
  needsConfirm: boolean;
  previousHubId: string | null;
  /** The orphan notice, whenever a previous id is being or was replaced. */
  notice: string | null;
  report: HubCloudReport;
}

/** `POST /api/hub/registry/connect/preview`. */
export interface HubRegistryConnectPreviewResult {
  preview: ConnectPreview;
  consent: ConsentTicket;
  report: HubCloudReport;
}

/** `POST /api/hub/registry/connect`. */
export interface HubRegistryConnectResult {
  connection: { endpoint: string; deviceId: string; repositoryId: string };
  credentialLocation: string;
  report: HubCloudReport;
}

/** `POST /api/hub/registry/disconnect`. */
export interface HubRegistryDisconnectResult {
  wasConnected: boolean;
  credentialRemoved: boolean;
  recordRemoved: boolean;
  report: HubCloudReport;
}

/** `POST /api/hub/registry/publish`. */
export interface HubPublishResult {
  publish: PublishReport;
  report: HubCloudReport;
}

/** `POST /api/hub/registry/backup/consent`. */
export interface HubBackupConsentResult {
  backup: { enabled: boolean; serverAcknowledged: boolean; warning: string | null };
  report: HubCloudReport;
}

/** `POST /api/hub/registry/backups`, and `backup/create` with the new one on it. */
export interface HubBackupsResult {
  backups: RemoteBackup[];
  restoreNotice: HubRestoreNotice;
  report: HubCloudReport;
  backup?: RemoteBackup;
}

/** `POST /api/hub/registry/restore`. `digest` is what applying the adoption locally hands back. */
export interface HubRestoreResult {
  restore: HubRestoreReport;
  digest: string;
  /** Identities whose stale opt-out applying the adoption would clear. */
  retiresOptOuts: string[];
  backups: RemoteBackup[];
  report: HubCloudReport;
}

/** `POST /api/hub/registry/adopt`, preview or apply. */
export interface HubAdoptResult {
  adoption: AdoptionReport;
  registry: HubRegistryPayload;
  digest: string;
  /**
   * Identities whose stale opt-out this apply clears — on a `current` row, whose
   * outcome alone would say there is nothing to write.
   */
  retiresOptOuts: string[];
  report: HubCloudReport;
}

// ------------------------------------------------------------------ calibration and forecasts

/**
 * `GET /api/calibration` and `GET /api/forecast`, mirroring `CalibrationReport` in
 * src/core/telemetry/calibration.ts and `ForecastReport` in src/core/telemetry/forecast-report.ts
 * (both pinned in test/contract-ui-types.test.ts). design/timing-semantics.md, "Calibration
 * cohorts", "Confidence ranges" and "Forecasts", says what every field means. The browser renders
 * these; it never recomputes one of them.
 */
export type QuantileName = "p10" | "p25" | "p50" | "p75" | "p90";
export type EvidenceSet = "exact" | "reconstructed";
export type CalibrationWarning =
  | "small_sample"
  | "bounds_below_confidence"
  | "quantile_below_confidence"
  | "fallback_used"
  | "heavy_tail"
  | "floor_dominated"
  | "floors_excluded"
  | "reconstructed_only"
  | "no_samples";
export type ForecastWarning =
  | "unknown_units"
  | "beyond_class_range"
  | "overrun"
  | "few_admissible"
  | "awaiting_review"
  | "independent_draws"
  | "dependency_cycle"
  | "unresolved_outside_blockers";
export type CohortDimension = "kind" | "priority" | "workType" | "area" | "model";
export type CohortKey = Record<CohortDimension, string>;
export type EstimateAtStartMissing = "parent" | "no_worker_attempt" | "not_recorded" | "not_own";

export interface SampleEstimate {
  readonly seconds: number;
  readonly source: "at_start" | "current";
  readonly atStartSeconds: number | null;
  readonly currentSeconds: number;
  readonly missing: { readonly atStart?: EstimateAtStartMissing };
}

export interface SampleEvidence {
  readonly state: WorkState;
  readonly reasons: string[];
  readonly workerAttempts: number;
  readonly provenance: string[];
  readonly harnessSupplied: number;
}

export interface CalibrationSample {
  readonly set: EvidenceSet;
  readonly identifier: string;
  readonly title: string;
  readonly completedAt: string | null;
  readonly workSeconds: number;
  readonly estimate: SampleEstimate;
  readonly ratio: number;
  readonly dimensions: CohortKey;
  readonly evidence: SampleEvidence;
}

export interface CalibrationExcluded {
  readonly count: number;
  readonly counts: Partial<Record<WorkState, number>>;
  readonly reasons: Record<string, number>;
}

/** `samples / eligible`, with the denominator named. */
export interface CalibrationCoverage {
  readonly samples: number;
  readonly eligible: number;
  readonly fraction: number | null;
  readonly denominator: "ratio_population";
}

export type ExpectedMethod = "pooled" | "fence_clipped_pooled";

/** A distribution-free interval between two order statistics, with the confidence it reaches. */
export interface OrderInterval {
  readonly lower: number;
  readonly upper: number;
  readonly ranks: readonly [number, number];
  readonly confidence: number;
  readonly reached: boolean;
}

export interface CalibrationTail {
  readonly tested: boolean;
  readonly outliers: { readonly lower: number; readonly upper: number };
  readonly share: number | null;
  readonly heavy: boolean;
  readonly fences: { readonly lower: number; readonly upper: number } | null;
  readonly scale: "mad" | "mean_absolute_deviation" | null;
  readonly fenceClippedPooled: number | null;
}

export interface CalibrationFloors {
  readonly count: number;
  readonly share: number | null;
  readonly dominated: boolean;
  readonly seconds: number;
  readonly refs: string[];
  readonly truncated: boolean;
}

/** One cohort: an observed key, and the class (possibly broader) it reads. */
export interface CalibrationCohort {
  readonly set: EvidenceSet;
  readonly key: CohortKey;
  readonly keySamples: number;
  readonly level: number;
  readonly levelName: string;
  readonly class: CohortKey;
  readonly path: Array<{ readonly level: number; readonly name: string; readonly samples: number; readonly floors: number }>;
  readonly fallback: "none" | "below_minimum" | "below_minimum_everywhere";
  readonly samples: number;
  readonly coverage: CalibrationCoverage;
  readonly ratio: {
    readonly median: number;
    readonly pooled: number;
    readonly min: number;
    readonly max: number;
    readonly expected: { readonly value: number; readonly method: ExpectedMethod };
    readonly quantiles: Record<QuantileName, number> | null;
    readonly intervals: Record<QuantileName, OrderInterval> | null;
    readonly bounds: OrderInterval | null;
  };
  readonly workSeconds: {
    readonly median: number;
    readonly total: number;
    readonly min: number;
    readonly max: number;
    readonly quantiles: Record<QuantileName, number> | null;
    readonly intervals: Record<QuantileName, OrderInterval> | null;
    readonly bounds: OrderInterval | null;
  };
  readonly tail: CalibrationTail;
  readonly floors: CalibrationFloors;
  readonly rangeConfidence: number;
  readonly estimatedSeconds: { readonly total: number };
  readonly estimateSources: { readonly at_start: number; readonly current: number };
  readonly members: { readonly total: number; readonly refs: string[]; readonly truncated: boolean };
  readonly excluded: CalibrationExcluded;
  readonly warnings: CalibrationWarning[];
}

/** A duration forecast for one issue from one evidence set (`for=`). */
export interface DurationForecast {
  readonly set: EvidenceSet;
  readonly identifier: string;
  readonly title: string;
  readonly status: string;
  readonly estimate: { readonly seconds: number | null };
  readonly key: CohortKey;
  readonly cohort: Pick<CalibrationCohort, "level" | "levelName" | "class" | "path" | "fallback" | "samples" | "coverage">;
  readonly state: "ratio" | "floor" | "no_samples" | "no_estimate";
  readonly seconds: Record<QuantileName, number> | null;
  readonly bounds: OrderInterval | null;
  readonly expected: { readonly seconds: number; readonly ratio: number | null; readonly method: ExpectedMethod | "floor_bound" } | null;
  readonly heavyTail: boolean;
  readonly floors: Pick<CalibrationFloors, "count" | "share" | "dominated" | "seconds">;
  readonly warnings: CalibrationWarning[];
  readonly missing: Record<string, string>;
}

export interface CalibrationSetSummary {
  readonly set: EvidenceSet;
  readonly samples: number;
  readonly coverage: CalibrationCoverage;
  readonly excluded: CalibrationExcluded;
  readonly cohorts: number;
}

export interface CalibrationReport {
  readonly asOf: string;
  readonly filter: {
    readonly kind: string[] | null;
    readonly priority: string[] | null;
    readonly parent: string | null;
    readonly since: string | null;
    readonly include: EvidenceSet[];
  };
  /** The identity of the data the report was computed from. */
  readonly snapshot: {
    readonly id: string;
    readonly algorithm: string;
    readonly repositoryId: string | null;
    readonly members: number;
    readonly samples: Partial<Record<EvidenceSet, number>>;
  };
  readonly method: {
    readonly minSamples: number;
    readonly levels: string[];
    readonly median: "lower";
    readonly estimate: "at_start_else_current";
    readonly quantile: "lower";
    readonly quantiles: QuantileName[];
    readonly confidence: number;
    readonly intervals: "order_statistic";
    readonly minBoundsSamples: number;
    readonly heavyTail: {
      readonly rule: "log_mad_z";
      readonly z: 3.5;
      readonly minSamples: 10;
      readonly minOutliers: 3;
      readonly minShare: 0.05;
      readonly minLogDeviation: number;
    };
    readonly floorSeconds: number;
  };
  readonly population: { readonly issues: number; readonly ratio: number; readonly parents: number };
  readonly sets: CalibrationSetSummary[];
  readonly list: "cohorts" | "samples";
  readonly items: CalibrationCohort[] | CalibrationSample[];
  readonly forecasts: DurationForecast[];
  readonly truncated: boolean;
  readonly nextCursor: string | null;
  readonly missing: Record<string, string>;
}

/** The spread of a set of draws: the mean, the lower quantiles, and the 90% band (p5 to p95). */
export interface SimulatedSpread {
  readonly mean: number;
  readonly p10: number;
  readonly p50: number;
  readonly p90: number;
  readonly band: { readonly lower: number; readonly upper: number; readonly nominal: number };
}

/** One plan unit's remaining work. */
export interface UnitForecast {
  readonly ref: string;
  readonly title: string;
  readonly status: string;
  readonly treatment: "done" | "awaiting_review" | "forecast";
  readonly estimateSeconds: number | null;
  readonly workSeconds: number | null;
  readonly state: DurationForecast["state"] | "done" | "awaiting_review" | "beyond_class_range";
  readonly expected: { readonly durationSeconds: number; readonly remainingSeconds: number; readonly method: string } | null;
  readonly simulated: SimulatedSpread | null;
  readonly cohort: { readonly levelName: string; readonly class: CohortKey; readonly samples: number } | null;
  readonly admissibleSamples: number | null;
  readonly overrun: boolean;
  readonly warnings: Array<CalibrationWarning | ForecastWarning>;
  readonly missing: Record<string, string>;
}

/** A sum or path of remaining work. `partial`: some unit is unknown, so it is a lower bound. */
export interface RemainingFigure {
  readonly expectedSeconds: number | null;
  readonly partial: boolean;
  readonly missing: string[];
  readonly simulated: SimulatedSpread | null;
}

export interface ForecastPathStep {
  ref: string;
  seconds: number | null;
  status: string;
}

export interface CrossSubtreeBlocker {
  blocked: string;
  blocker: string;
  blockerStatus: string;
  resolved: boolean;
}

export interface CompletionPath extends RemainingFigure {
  readonly chain: ForecastPathStep[];
  readonly chainLength: number;
  readonly edgeCount: number;
  readonly cycle: string[];
  readonly crossSubtreeBlockerCount: number;
  readonly unresolvedCrossSubtreeBlockerCount: number;
  readonly crossSubtreeBlockers: CrossSubtreeBlocker[];
}

export interface CompletionConfidence {
  readonly label: "high" | "medium" | "low";
  readonly nominal: number;
  readonly achieved: number | null;
  readonly reached: boolean;
  readonly reasons: string[];
}

export interface PlanLabor {
  seconds: number | null;
  source: PlanSource;
  ownSeconds: number | null;
  descendantsSeconds: number | null;
}

export interface CompletionForecast {
  readonly set: "exact";
  readonly units: {
    readonly total: number;
    readonly done: number;
    readonly awaitingReview: number;
    readonly forecast: number;
    readonly known: number;
    readonly unknownRefs: string[];
    readonly awaitingReviewRefs: string[];
    readonly items: UnitForecast[];
    readonly truncated: boolean;
  };
  readonly settled: boolean;
  readonly review: { readonly units: number; readonly refs: string[]; readonly seconds: number | null; readonly missing: Record<string, string> };
  readonly plan: PlanLabor;
  readonly labor: RemainingFigure;
  readonly path: CompletionPath;
  readonly confidence: CompletionConfidence;
  readonly warnings: Array<CalibrationWarning | ForecastWarning>;
}

export type BudgetState = "provider-unavailable" | "missing" | "approximate" | "exact";
export type ReserveSource = "argument" | "provisional_default";

export interface BudgetPace {
  readonly percentPerHour: number;
  readonly fromPercent: number;
  readonly toPercent: number;
  readonly from: string;
  readonly to: string;
  readonly spanSeconds: number;
  readonly readings: number;
}

export interface BudgetExhaustion {
  readonly atPace: "before_reset" | "after_reset" | "never";
  readonly seconds: number | null;
  readonly at: string | null;
}

export interface RateConfidence {
  readonly label: "low" | "medium";
  readonly spans: number;
  readonly minimum: number;
  readonly warnings: string[];
}

export interface BudgetWorkRate {
  readonly percentPerWorkHour: number;
  readonly spans: number;
  readonly attempts: number;
  readonly concurrentSpans: number;
  readonly sparseSpans: number;
  readonly sharedSpans: number;
  readonly sharedExcluded: number;
  readonly burnPercent: number;
  readonly workSeconds: number;
  readonly lowerBound: boolean;
  readonly excluded: number;
  readonly spanningReset: number;
  readonly truncated: boolean;
  readonly simulated: SimulatedSpread;
  readonly confidence: RateConfidence;
}

export interface BudgetOtherUse {
  readonly percentPerHour: number;
  readonly risePercent: number;
  readonly seconds: number;
  readonly readings: number;
  readonly confidence: { readonly label: "low" | "medium"; readonly warnings: string[] };
}

type ExpectedSpread = { readonly expected: number; readonly simulated: SimulatedSpread };

export interface BudgetWorkProjection {
  readonly consumedPercent: ExpectedSpread;
  readonly beforeResetPercent: ExpectedSpread;
  readonly remainingAtResetPercent: ExpectedSpread;
  readonly outlastsResetProbability: number;
  readonly nextWindowRemainingPercent: ExpectedSpread | null;
  readonly windows: SimulatedSpread;
  readonly exhaustionProbability: number;
  readonly currentWindowExhaustionProbability: number;
  readonly lowerBound: boolean;
}

export interface BudgetReserveCheck {
  readonly percent: number;
  readonly source: ReserveSource;
  readonly note: string | null;
  readonly basis: "work_alone";
  readonly scope: "through_the_work";
  readonly breachProbability: number | null;
  readonly currentWindowBreachProbability: number;
  readonly alreadyBelow: boolean;
  readonly draws: number;
  readonly withOtherUse: {
    readonly basis: "work_and_other_use";
    readonly otherPercentPerHour: number;
    readonly otherConfidence: BudgetOtherUse["confidence"];
    readonly breachProbability: number | null;
    readonly currentWindowBreachProbability: number;
    readonly remainingAtResetPercent: ExpectedSpread;
    readonly nextWindowRemainingPercent: ExpectedSpread | null;
  } | null;
  readonly confidence: RateConfidence;
  readonly missing: Record<string, string>;
  readonly missingInputs: Record<string, string[]>;
}

export interface BudgetLimitForecast {
  readonly limitKey: string;
  readonly windowId: string | null;
  readonly status: string | null;
  readonly resetsAt: string | null;
  readonly secondsToReset: number | null;
  readonly windowSeconds: number | null;
  readonly remainingPercent: number | null;
  readonly highWaterPercent: number | null;
  readonly stale: boolean | null;
  readonly observedAt: string | null;
  readonly readingAgeSeconds: number | null;
  readonly quality: { readonly state: BudgetState; readonly reasons: string[] };
  readonly pace: BudgetPace | null;
  readonly exhaustion: BudgetExhaustion | null;
  readonly workRate: BudgetWorkRate | null;
  readonly otherUse: BudgetOtherUse | null;
  readonly work: BudgetWorkProjection | null;
  readonly reserve: BudgetReserveCheck | null;
  readonly missing: Record<string, string>;
  readonly missingInputs: Record<string, string[]>;
}

export interface BudgetAccountForecast {
  readonly provider: string | null;
  readonly accountRef: string;
  readonly bound: boolean;
  readonly limits: BudgetLimitForecast[];
  readonly missing: Record<string, string>;
}

export interface BudgetForecast {
  readonly machineLocal: true;
  readonly budgetCapture: boolean;
  readonly reserve: { readonly percent: number; readonly source: ReserveSource; readonly note: string | null };
  readonly work: { readonly expectedSeconds: number | null; readonly partial: boolean; readonly schedule: "serial_from_as_of" };
  readonly accounts: BudgetAccountForecast[];
  readonly missing: Record<string, string>;
}

/**
 * The forecast report. `method` (the rules as prose constants) is not mirrored field by field:
 * the page renders none of it, and the contract test pins every other field exactly.
 */
export interface ForecastReport {
  readonly asOf: string;
  readonly subject: {
    readonly ref: string;
    readonly title: string;
    readonly kind: string;
    readonly status: string;
    readonly scope: "unit" | "subtree";
  };
  readonly filter: { readonly model: string | null; readonly account: string | null };
  readonly snapshot: {
    readonly id: string;
    readonly algorithm: string;
    readonly calibration: { readonly id: string; readonly algorithm: string; readonly members: number; readonly samples: number };
    readonly budget: { readonly id: string; readonly machineLocal: true };
  };
  readonly method: Readonly<Record<string, unknown>>;
  readonly completion: CompletionForecast;
  readonly budget: BudgetForecast;
}

// ------------------------------------------------------------------ this machine's budget

/**
 * `GET /api/budget` (`staple budget --json`, MCP `get_budget`), mirroring `BudgetView` in
 * src/core/telemetry/read-budget.ts and `LimitPressure` in src/core/telemetry/budget-pressure.ts.
 * design/execution-telemetry.md, "Pressure", says what every field means. Machine-level: it reads
 * this machine's hub, never a workspace, and never synchronizes.
 */
/** The fields of a stored sample the page reads; the payload carries the whole record. */
export interface BudgetSampleView {
  readonly id: string;
  readonly observedAt: string;
  readonly recordedAt: string;
  readonly usedPercent: number | null;
  readonly source: { readonly kind: string; readonly harnessVersion: string | null; readonly field: string };
  readonly heartbeat: boolean;
}

/** The fields of a limit window the page reads. */
export interface BudgetWindowView {
  readonly id: string;
  readonly label: string | null;
  readonly resetsAt: string | null;
  readonly windowSeconds: number | null;
  readonly status: "current" | "elapsed" | "superseded";
}

export interface ReserveReach {
  readonly atPace: "already" | "before_reset" | "after_reset" | "never";
  readonly seconds: number | null;
  readonly at: string | null;
}

export interface PressureConfidence {
  readonly label: "low" | "medium";
  readonly readings: number;
  readonly spanSeconds: number;
  readonly warnings: string[];
}

export interface LimitPressure {
  readonly provisional: true;
  readonly observed: BudgetPace | null;
  readonly lastReadingAgeSeconds: number | null;
  readonly secondsToReset: number | null;
  readonly reservePercent: number;
  readonly sustainablePercentPerHour: number | null;
  readonly ratio: number | null;
  readonly state: "within" | "unsafe" | null;
  readonly exhaustion: BudgetExhaustion | null;
  readonly reserveReach: ReserveReach | null;
  readonly safeConcurrency: null;
  readonly confidence: PressureConfidence | null;
  readonly missing: Record<string, string>;
  readonly missingInputs: Record<string, string[]>;
}

export interface BudgetLimitReading {
  readonly limitKey: string;
  readonly status: string | null;
  readonly window: BudgetWindowView | null;
  readonly latestSample: BudgetSampleView | null;
  readonly highWaterPercent: number | null;
  readonly remainingPercent: number | null;
  readonly regressionCount: number | null;
  readonly sampleCount: number | null;
  readonly stale: boolean | null;
  readonly missing: Record<string, string>;
  readonly quality: { readonly state: BudgetState; readonly reasons: string[] };
  readonly pressure: LimitPressure;
}

/**
 * How a plan-limit account is named (`PlanAccountDisplay` in src/core/telemetry/read-usage.ts):
 * never the raw `accountRef`, never an email. Optional: an older server sends none.
 */
export interface PlanAccountDisplay {
  /** `Claude #1`, the hub's own label for the sign-in, or a local account's ref. */
  readonly label: string;
  /** `Claude`, `Codex`, `Antigravity`, `Gemini`, else the provider in words. */
  readonly providerLabel: string;
  /** The hub family it was read as (`claude`, `codex`, `antigravity`, `gemini`); null when not read through a hub. */
  readonly family: string | null;
  readonly sourceKind: "cliproxy" | "local";
  /** The hub's id; null for a local account. */
  readonly sourceId: string | null;
  /** The hub's label (`NAS`), or `This computer`. */
  readonly sourceLabel: string;
  /** 1-based among the hub's accounts of one provider; null when local or no longer listed. */
  readonly ordinal: number | null;
  /** False when the hub no longer lists the sign-in: old readings stay until their windows end, nothing new arrives. */
  readonly listed: boolean;
  /** The `accountRef` this account is the same subscription as (signed in twice on the hub): not a second allowance. */
  readonly duplicateOf?: string | null;
  /** The subscription tier in words (`Pro Lite`, `Max 20x`); null when unknown. Never a raw provider value. */
  readonly planLabel?: string | null;
}

export interface BudgetAccountView {
  readonly provider: string | null;
  readonly accountRef: string;
  readonly bound: boolean;
  readonly limits: BudgetLimitReading[];
  readonly missing: Record<string, string>;
  /** Present from `GET /api/usage` and `GET /api/budget` on a current server. */
  readonly display?: PlanAccountDisplay;
}

/** One local ACP session's newest usage reading (`AcpUsage` in src/core/telemetry/acp-usage.ts). */
export interface AcpUsage {
  harness: string;
  sessionRef: string;
  observedAt: string;
  context: { used: number | null; size: number | null } | null;
  cost: { amount: number; currency: string } | null;
  reportedTurns: number;
  totalTokens: number | null;
}

export interface BudgetView {
  /** Recent local sessions, only on the unfiltered Usage page. */
  readonly acpSessions?: readonly AcpUsage[];
  readonly asOf: string;
  readonly budgetCapture: boolean;
  readonly reserve: { readonly percent: number; readonly source: ReserveSource; readonly note: string | null };
  readonly pressureRule: { readonly provisional: true; readonly unsafeAtRatio: number; readonly note: string };
  readonly accounts: BudgetAccountView[];
}

// ---------------------------------------------------------------- autopilot runs

/**
 * An autopilot run, as `staple run status --json` prints it under `run` (core/run-store.ts,
 * design/runs.md). The reason codes are a public contract and never renamed; the page words
 * them in lib/run-text.ts. Pinned against core in test/contract-ui-types.test.ts.
 */
export type RunState = "active" | "paused" | "stopped" | "completed";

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

export const RUN_WAIT_REASONS = ["paused", "waiting_on_others", "out_of_order"] as const;
export type RunWaitReason = (typeof RUN_WAIT_REASONS)[number];

/**
 * `milestone-ref`: this workspace's part of a milestone another workspace owns. `issueId` is the
 * milestone's id in its owner workspace, never a local issue.
 */
export type RunScope =
  | { kind: "queue" }
  | { kind: "follow_ups" }
  | { kind: "issue" | "milestone"; issueId: string; identifier: string | null }
  | { kind: "milestone-ref"; repositoryId: string; issueId: string; identifier: string | null; ownerWorkspace: string | null };

/** A contract a ticket was built against while its producer was agreed and not done. */
export interface RunSpeculativeContract {
  producerIssueId: string;
  producerRepositoryId: string | null;
  producerWorkspace: string | null;
  producerIdentifier: string;
  sourceName: string;
  revisionLabel: string | null;
  commitSha: string | null;
  producerStatus: string | null;
}

export interface RunTicket {
  seq: number;
  issueId: string;
  identifier: string;
  takenAt: string;
  outcome: "done" | "failed" | null;
  reason: string | null;
  attemptId: string | null;
  recordedAt: string | null;
  /** The workspace the ticket was taken in; null on a ticket taken before it was recorded. */
  workspace: string | null;
  /** The speculative contracts when the run took it: the cue stays after the producer finishes. */
  speculative: RunSpeculativeContract[] | null;
}

/** A workspace a milestone run needs that this computer cannot read. */
export interface RunNotHere {
  status: "not_here";
  workspace: string;
  repositoryId: string;
}

/** A milestone member in another workspace that is still open. */
export interface RunForeignMember {
  workspace: string;
  repositoryId: string;
  issueId: string;
  identifier: string;
  status: string | null;
}

export interface RunBudget {
  maxTickets: number | null;
  until: string | null;
  ceilingPercent: number | null;
  ceilingAccount: string | null;
}

export interface RunStop {
  reason: RunStopReason;
  detail: Record<string, unknown>;
  by: string | null;
  note: string | null;
  at: string;
}

/** What makes a run over a milestone a goal run; null on any other run. */
export interface RunGoal {
  gateOwner: string;
  childCap: number;
  children: Array<{ identifier: string; title: string; status: string; purpose: RunGoalChildPurpose }>;
  gatedAt: string | null;
}

export type RunGoalChildPurpose = "goal_check" | "follow_up";

export interface Run {
  followUps?: import("../../../../core/run-store.js").Run["followUps"];
  id: string;
  actor: string;
  /** The person who started the run, else null. */
  startedBy: string | null;
  scope: RunScope;
  state: RunState;
  budget: RunBudget;
  /** Null unless the run is over a milestone. */
  goal: RunGoal | null;
  override: string | null;
  /** The run's own instructions (`run start --instructions`), handed to every ticket it takes. */
  instructions: RunInstruction[];
  tickets: RunTicket[];
  /** `tickets` distinct tickets taken (what `--max-tickets` counts); `taken` every take, retries included. */
  counts: { tickets: number; taken: number; done: number; failed: number; open: number };
  stop: RunStop | null;
  startedAt: string;
  updatedAt: string;
  endedAt: string | null;
}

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

export type RunDecision =
  | { stop: false; wait?: RunWait; goalCheck?: RunGoalCheck }
  | { stop: true; reason: RunStopReason; state: "stopped" | "completed"; detail: Record<string, unknown>; message: string };

export interface RunFacts {
  followUps?: import("../../../../core/run-store.js").RunFacts["followUps"];
  drainable?: import("../../../../core/run-store.js").RunFacts["drainable"];
  sessions?: import("../../../../core/run-store.js").RunFacts["sessions"];
  now: string;
  workable: Array<{ issueId: string; identifier: string; held: boolean }>;
  waiting: Array<{ issueId: string; identifier: string; eligibility: string; reason: string | null }>;
  /** Exact totals when `/api/runs?summary=1` trims `workable`/`waiting` arrays for list views. */
  counts?: { left: number; ready: number; waiting: number };
  /** True when `/api/runs?summary=1` truncated `workable`/`waiting` arrays. */
  truncated?: boolean;
  /** `state` is `pending` or a person's `changes_requested`. */
  pendingGates: Array<{ issueId: string; identifier: string; owner: string | null; state?: string }>;
  personBlocks: Array<{ issueId: string; identifier: string; owner: string; action: string | null }>;
  ceiling: { usedPercent: number | null; accountRef: string | null; limitKey: string | null; missing: string | null } | null;
  scopeGone?: string | null;
  goal?: RunGoalFacts | null;
  planSteps?: PlanStepData[];
  foreignWaiting?: RunForeignMember[];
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

/**
 * A goal run's goal, as every run answer carries it: the milestone's goal check, the tickets
 * the run created against its cap, and the gate on the milestone. `byGoalRun`: a goal run
 * asked for the gate (it holds the close and nothing else); `ownedByRun`: this run did.
 */
export interface RunGoalReport extends MilestoneGoal {
  milestone: { identifier: string; title: string; status: string };
  children: { cap: number; created: number; left: number; refs: string[] };
  gate: { state: string; owner: string; requestedAt: string; requestedBy: string | null; byGoalRun: boolean; ownedByRun: boolean } | null;
}

/** The `staple run drive` process attached to a run (core/run-attachment.ts). */
export interface RunDriver {
  pid: number;
  host: string;
  agent: string;
  startedAt: string;
  heartbeatAt: string;
  ticket: string | null;
  sessionPid: number | null;
  /** When that session started; null between sessions. */
  sessionStartedAt?: string | null;
  logDir: string;
  /** Null when the driver is on another host and this one cannot tell. */
  alive: boolean | null;
}

/** One row of `GET /api/runs`, and what each run verb answers: `run status --json` plus the workspace. */
/** An issue a run names, as it stands now (core/run-references.ts). Join on `issueId`. */
export interface RunIssue {
  issueId: string;
  /** The identifier NOW: a ticket's own `identifier` is the one it had when the run took it. */
  identifier: string;
  title: string;
  status: string;
  /** The status's category; null for a status the vocabulary no longer has. */
  category: StatusCategory | null;
  kind: string;
}

/** Grouped milestone runs (`/api/runs` `groups`): the live runs working one milestone across workspaces. */
type MilestoneRunsModule = typeof import("../../../../core/coordination/milestone-runs.js");
export type UncheckedBranch = import("../../../../core/coordination/overlap.js").UncheckedBranch;
/** Older group responses omit the list when a branch could not be checked. */
export type MilestoneRunGroup = Omit<import("../../../../core/coordination/milestone-runs.js").MilestoneRunGroup, "uncheckedBranches"> & {
  uncheckedBranches?: UncheckedBranch[];
};
type OverlapPair = import("../../../../core/coordination/overlap.js").OverlapPair;
/** GET /api/overlaps adds each workspace's policy to its observed pairs. */
export interface WorkspaceOverlaps {
  overlaps: Array<OverlapPair & { policy: OverlapPolicy }>;
  uncheckedBranches: UncheckedBranch[];
}
export type GroupedRun = import("../../../../core/coordination/milestone-runs.js").GroupedRun;
export type GroupedOverlap = import("../../../../core/coordination/milestone-runs.js").GroupedOverlap;
export type HeldBeforeTake = import("../../../../core/coordination/milestone-runs.js").HeldBeforeTake;
export type GroupedTiles = import("../../../../core/coordination/milestone-runs.js").GroupedTiles;
export type GroupedTicketTaken = import("../../../../core/coordination/milestone-runs.js").GroupedTicketTaken;
export type GroupedUpNext = import("../../../../core/coordination/milestone-runs.js").GroupedUpNext;
export type GroupedHeld = import("../../../../core/coordination/milestone-runs.js").GroupedHeld;
/** What Pause all and Stop all answer: the runs acted on, and the groups as they now stand. */
export type RunGroupAction = ReturnType<MilestoneRunsModule["pauseMilestoneRunGroup"]> & { groups: MilestoneRunGroup[] };

/** A person's Defer or Proceed on an overlap (`POST /api/overlaps/decide`). */
export type OverlapDecision = import("../../../../core/coordination/overlap.js").OverlapDecision;
export interface OverlapDecisionInput {
  /** From the Inbox comparison. A new claim or a changed file set requires a fresh confirmation. */
  inboxVersion?: string;
  /** The workspace of `issueId`: the ticket being deferred or let proceed. */
  ws?: string;
  issueId: string;
  otherRepositoryId: string;
  otherIssueId: string;
  otherIdentifier: string;
  files: string[];
  decision: "defer" | "proceed";
  actor?: string;
}

export interface RunEntry {
  agentSession?: AgentSession;
  /** The run's workspace's `queue.overlapPolicy`. */
  overlapPolicy?: "warn" | "hold";
  scopeProgress: { total: number; done: number; active: number; review: number } | null;
  workspace: string;
  /** The run's name: its epic or milestone's title, or for a queue run the work it took ("Queue: …"). */
  title: string;
  /** Every issue the run names (scope, tickets, facts, stop detail, goal), current; a deleted one is absent. */
  issues: RunIssue[];
  run: Run;
  decision: RunDecision;
  /** Null once the run has ended. */
  facts: RunFacts | null;
  driver: RunDriver | null;
  /** A goal run's goal check now; null on any other run. */
  goal: RunGoalReport | null;
  /** Instruction documents in scope that changed since the run's last take; [] once it ended. */
  instructionsChanged: InstructionChange[];
}

// ---------------------------------------------------------------- members and joining

/**
 * The local member list, as `src/core/cloud/members-cache.ts` stores it and the members
 * routes return it (`src/ui/cloud-members-routes.ts`). `UiMembersCache` is the same type.
 */
export interface CloudMemberDevice {
  deviceId: string;
  label: string | null;
  /** Unix milliseconds. Null when the device has never made a request. */
  lastSeenAt: number | null;
  revoked: boolean;
}

export interface CloudMember {
  memberId: string;
  name: string;
  isOwner: boolean;
  removed: boolean;
  devices: CloudMemberDevice[];
}

export interface CloudMemberList {
  version: 1;
  repositoryId: string;
  fetchedAt: string;
  self: { memberId: string; deviceId: string };
  members: CloudMember[];
}

/** One pending join request, as `GET /join-requests` lists it. Times in unix milliseconds. */
export interface CloudJoinRequest {
  requestId: string;
  code: string;
  label: string | null;
  /** The name the share link suggested for this person, if it came from one. A hint only. */
  invitedAs?: string | null;
  createdAt: number | null;
  expiresAt: number | null;
}

/** What every members route answers with: the refreshed list, and the requests when it read them. */
export interface CloudMembersResponse {
  members: CloudMemberList | null;
  requests?: CloudJoinRequest[];
  /** `false` only from opening Members on a workspace this computer never connected. Absent: connected. */
  connected?: false;
}

/** `GET /api/cloud/workspace/join/offer`: whether the empty state should offer to join. Local. */
export interface CloudJoinOffer {
  slug: string;
  repositoryId: string;
  /** The endpoint the committed manifest names (`staple cloud share-endpoint`), or null. */
  endpoint: string | null;
  connected: boolean;
  removedBy: string | null;
}

/** The join consent preview. `endpoint` is the origin string; the rest mirrors `ConnectPreview`. */
export interface CloudJoinPreview {
  endpoint: string;
  repositoryId: string;
  deviceId: string | null;
  label: string;
  credentialMechanism: "keychain" | "secret-tool" | "file";
  credentialFallbackReason: string | null;
  alreadyConnected: boolean;
  existingEndpoint: string | null;
  autoAfterConnect: false;
  endpointSource: "flag" | "manifest" | "link";
  /** Set when joining from a share link: who invited whom, to what. */
  link?: CloudShareLink | null;
  /** A join always ends in a shared workspace, which syncs automatically. */
  autoSync?: "on (shared workspace)";
}

export interface CloudJoinPreviewResponse {
  slug: string;
  preview: CloudJoinPreview;
  consent: ConsentTicket;
}

export interface CloudJoinStarted {
  /** Names the join in this server's memory. The request secret never leaves the server. */
  joinId: string;
  code: string;
  /** Unix milliseconds. */
  expiresAt: number;
  label: string;
  endpoint: string;
}

export type CloudJoinPoll =
  | { status: "pending"; code: string; expiresAt: number; transient?: boolean }
  | {
      status: "joined";
      code: string;
      member: { memberId: string; name: string } | null;
      endpoint: string;
      deviceId: string;
      auto: boolean;
      membersCached: boolean;
    }
  | { status: "denied" | "expired" | "cancelled"; code: string; expiresAt: number }
  | { status: "failed"; code: string; message: string };

// ---------------------------------------------------------------- sharing by link

/** A share link's fields, as `src/core/cloud/share-link.ts` reads them. */
export interface CloudShareLink {
  endpoint: string;
  repositoryId: string;
  name: string;
  prefix: string | null;
  sharedBy: string | null;
  invitedAs: string | null;
}

/** `POST /api/cloud/workspace/share`: everything a person sends a teammate. Built locally. */
export interface CloudShareOffer {
  link: string;
  command: string;
  message: string;
  name: string;
  prefix: string | null;
  invitedAs: string | null;
  autoSyncMandatory: true;
}

/** One registered workspace's sharing, from the members list on this machine. Local. */
export interface CloudSharedWorkspace {
  slug: string;
  shared: boolean;
  autoSyncLocked: boolean;
  members: Array<{ memberId: string; name: string; isOwner: boolean; self: boolean }>;
}

/** The join preview for a share link: the ordinary preview, plus who invited whom, and sync. */
export interface CloudLinkJoinPreview extends CloudJoinPreview {
  endpointSource: "link";
  link: CloudShareLink;
  autoSync: "on (shared workspace)";
}

export interface CloudLinkJoinPreviewResponse {
  preview: CloudLinkJoinPreview;
  consent: ConsentTicket;
  /** Where the join lands. `created` true: a workspace will be made for it, after consent. */
  target: { name: string; created: boolean; fromCheckout: boolean };
}

export interface CloudLinkJoinStarted extends CloudJoinStarted {
  /** The workspace the join connects, under the owner's name for it. */
  workspace: string;
  created: boolean;
}

/**
 * The attention list: the work waiting on a person. A hand-kept mirror of the row shape in
 * `src/core/attention.ts`, which `/api/attention`, `staple attention --json` and the
 * `attention` MCP tool all answer. `kind` is an open string and every row carries its kind's
 * `label`, so a kind added to the core registry needs no change here.
 */
export interface AttentionRow {
  triage?: import("../../../../core/attention.js").AttentionTriage;
  incoming?: import("../../../../core/integrations/issue-inbox.js").IncomingReport;
  /** The exact evidence for a pair. Only an explicit decision affects scheduling. */
  meta?: AttentionOverlapMeta;
  key: string;
  workspace: string;
  kind: string;
  label: string;
  ref: string | null;
  runId: string | null;
  conflictId: string | null;
  /** A cloud-conflict row's field and both devices' values; null on every other row. */
  conflict: { entity: string; field: string; localValue: unknown; remoteValue: unknown } | null;
  title: string;
  detail: string;
  since: string;
  ageSeconds: number;
  action: { verb: AttentionVerb; label: string; command: string };
  dismissible: boolean;
  /** Rows that share a group are one fact seen from several workspaces (`behind:<source>@<revision>`). */
  group?: string;
  /** The tickets a grouped row is about: one row per source revision unfolds into them. */
  children?: AttentionChild[];
  /** A ticket that waits on a person at a stage of its flow: the row opens in place, on what they decide by. */
  stage?: AttentionStage;
  /** A version of a flow an agent proposed: the row opens in place, on what it changes. */
  proposal?: AttentionProposal;
}

export type AttentionStage = import("../../../../core/flow-attention.js").AttentionStage;
export type StageDecision = import("../../../../core/flow-attention.js").StageDecision;
export type AttentionProposal = import("../../../../core/flow-attention.js").AttentionProposal;
export type AttentionChild = import("../../../../core/attention.js").AttentionChild;
export type AttentionVerb = import("../../../../core/attention.js").AttentionVerb;
export type AttentionOverlapMeta = NonNullable<import("../../../../core/attention.js").AttentionRow["meta"]>;

export interface AttentionList {
  rows: AttentionRow[];
  workspaces: string[];
  failed: Array<{ workspace: string; message: string }>;
  now: string;
}

// ---------- Labs (`GET`/`POST /api/labs`, src/core/labs-report.ts) ----------

export type LabScope = "computer" | "workspace";
export type LabStage = "experimental" | "beta" | "graduated" | "retired";
export type LabSurface = "ui" | "cli" | "mcp" | "http" | "sync";
export type LabFlagSource = "default" | "workspace" | "config" | "env" | "graduated" | "retired";

/** An open sync conflict on a workspace experiment. Mirrors `FlagConflict`. */
export interface LabFlagConflict {
  readonly id: string;
  /** This device's value: what the flag reads as until it is resolved. */
  readonly local: unknown;
  readonly remote: unknown;
  readonly remoteAt: string | null;
  readonly detectedAt: string;
}

/** One experiment in one place (this computer, or one workspace). Mirrors `LabFlagReport`. */
export interface LabFlagReport {
  readonly id: string;
  readonly scope: LabScope;
  readonly stage: LabStage;
  readonly stored: boolean | null;
  readonly effective: boolean;
  readonly source: LabFlagSource;
  readonly lockedBy?: "env" | "requires";
  readonly paused?: true;
  readonly running?: boolean;
  readonly unreadable?: string;
  readonly changedBy?: string | null;
  readonly changedAt?: string;
  readonly conflict?: LabFlagConflict;
  readonly title: string;
  readonly summary: string;
  readonly whenOn: string;
  readonly whenOff: string;
  readonly surfaces: readonly LabSurface[];
  readonly takesEffect: "immediately" | "next-start";
  readonly requires: readonly string[];
  readonly since: string;
  readonly ideaRef?: string;
  readonly docsUrl?: string;
  readonly ws?: string;
  readonly restartPending?: true;
  readonly command: string;
}

export interface LabsMembers {
  readonly shared: boolean;
  /** Current members, this computer's own first. */
  readonly names: readonly string[];
  readonly count: number;
  readonly devices: number | null;
}

export interface LabsWorkspaceReport {
  readonly slug: string;
  readonly prefix: string;
  readonly members: LabsMembers;
  readonly flags: readonly LabFlagReport[];
}

export interface LabsFormerFlag {
  readonly id: string;
  readonly scope: LabScope;
  readonly title: string | null;
  readonly outcome: "graduated" | "removed";
  readonly in: string;
}

/** `GET /api/labs`. Mirrors `LabsReport`. */
export interface LabsReport {
  readonly computer: { readonly name: string; readonly flags: readonly LabFlagReport[] };
  readonly release: string;
  readonly workspaces: readonly LabsWorkspaceReport[];
  readonly env: {
    readonly overrides: ReadonlyArray<{ readonly id: string; readonly on: boolean }>;
    readonly ignored: ReadonlyArray<{ readonly entry: string; readonly id: string | null; readonly reason: "malformed" | "unknown" | "left" | "graduated" | "retired" | "repeated"; readonly message: string }>;
  };
  readonly noLongerExperiments: readonly LabsFormerFlag[];
}

/** `POST /api/labs`. */
export type LabsWrite =
  | { op: "set"; id: string; value: boolean; ws?: string; all?: boolean }
  | { op: "reset"; id: string; ws?: string; all?: boolean }
  | { op: "resolve"; id: string; take: "local" | "remote"; ws?: string; all?: boolean };
