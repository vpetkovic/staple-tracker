import { coordinationGuidanceLines } from "./coordination/brief-lines.js";
import { foreignTicket, readRegistered } from "./workspace-tickets.js";
import { activeDeferralFor, detectObservedOverlaps, overlapFeedback, predictOverlap, recordOverlapDecision, releaseRequestedFor, type OverlapFeedback } from "./coordination/overlap.js";
import { startGateSql } from "./coordination/gates.js";
import { agentCoordination, crossBlockerSummary, describeCrossBlocker, holdingCrossBlockers, resolveGates } from "./coordination/resolver.js";
import { assertReviewAnswered, reviewBrief, SOURCE_REVIEW_ORIGIN_KIND } from "./coordination/review-tasks.js";
import { localCloseDecision } from "./coordination/close-decision.js";
import { pinAtCheckout } from "./source-verdicts.js";
import { pathsOverlap } from "./coordination/overlap-paths.js";
import { producerFact } from "./sources.js";
import { withHub, type PeerReaders } from "./hub-read.js";
import { relationScopes } from "./cloud/apply.js";
import { blockerFacts, readTypedEdges } from "./cloud/coordination.js";
import { editRelation, type RelationAction } from "./typed-relations.js";
import { horizonInstructionRoots, type ResolvedInstruction, resolveInstructions, trackInstructionMoves } from "./instructions.js";
import { existsSync } from "node:fs";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { afterCommit, StatementCache } from "./db.js";
import { notifyHubResolvedSafe } from "./hub.js";
import { EVENT_ORDER, EVENT_ORDER_DESC, insertEvent } from "./event-log.js";
import { ticketRecords, type TicketRecordsPage } from "./flow-evidence.js";
import { canonicalIdeaRef, isIdeaNumber, nextIdeaNumber } from "./idea-numbers.js";
import { guardedFormerHolders, aliasedIssueId, removedByRestore, formerHolderOf, formerHolders, formerMove, noteRenumber, recordIdentifierMove, renumbersAcknowledged } from "./identifier-moves.js";
import { connectionPath } from "./cloud/connection.js";
import { assertPlaced, isRetracted, isRetraction, noLongerFits, restoreDraft, retractDraft, retractedDocumentsOf, revertDraft, type RetractedDocument, type RevisionDraft, type TakeBackOptions } from "./document-retraction.js";
import { MemberLens, withEventMembers } from "./cloud/member-lens.js";
import { readMembersCache } from "./cloud/members-cache.js";
import { REPOSITORY_PREFIX_SETTING } from "./cloud/repository-prefix.js";
import { IGNORED_FILE_SETTING_PREFIX, ignoredFileKey, isIgnoredPlanFile, normalizeDiscoveryPath, type IgnoredPlanFile } from "./plan-discovery-paths.js";
import { JOURNAL_MAX_OP_BYTES, type Journal, journalFor, resolveDeviceId } from "./journal.js";
import {
  type AttachmentMeta,
  type ByteSync,
  assertAttachable,
  attachmentPayload,
  byteSyncFor,
  cleanFilename,
  insertAttachment,
  listAttachments,
  readAttachment,
  readAttachmentBytes,
  sha256Hex,
  sniffMediaType,
} from "./attachments.js";
import { evidenceFilename, movedFileSha, movedToFileNote, parseEvidenceDocument, type ParsedEvidence } from "./legacy-evidence.js";
import {
  blockersResolvedDedupKey,
  childrenCompleteDedupKey,
  newId,
  parseIdentifier,
  ticketPrefix,
} from "./ids.js";
import {
  CHECKOUT_EXPECTED_CATEGORY_ORDER,
  type ClaimActivity,
  DEFAULT_ISSUE_KIND,
  type GateQueueEntry,
  type GateRelease,
  type GateState,
  INBOX_PICKUP_CATEGORY_ORDER,
  type Issue,
  type IssueComment,
  type RetractedComment,
  type RetractedCommentNotes,
  type RetractedOutput,
  type IssueDocumentMeta,
  type IssueGate,
  type GateDecision,
  type PersonDecision,
  type IssueKind,
  type IssuePriority,
  type IssueStatus,
  type IssueTiming,
  type TimingQuality,
  type WallTiming,
  type WorkQualityState,
  LIST_CATEGORY_ORDER,
  MAX_TREE_DEPTH,
  type QueuedBy,
  REQUIRED_STATUS_CATEGORIES,
  RESOLVED_CATEGORIES,
  holdsLiveOrigin,
  StapleError,
  type StapleEvent,
  type StatusCategory,
  WORKABLE_CATEGORIES,
  WORKLOG_KEY,
  type WorklogSummary,
  type WorkspaceKind,
  type WorkspaceStatus,
  assertEstimateSeconds,
  assertPriority,
  assertStatusCategory,
  assertVocabularyId,
  claimGuardMessage,
  normalizeTitle,
  nowIso,
  nowMs,
} from "./types.js";
import { SORT_ORDER_STEP } from "./migrations/workspace/004-workspace-settings.js";
import {
  encodeStoredSetting,
  readStoredSetting,
  FLOWS_FLOOR,
  personOnlyRefusal,
  requireSettingDefinition,
  settingDefinitionsFor,
  settingKeyFromMetaKey,
  settingMetaKey,
  settingRegistryGeneration,
  validateSettingValue,
  workspaceSettingView,
  FLOWS_BY_KIND,
  WORKSPACE_SETTING_META_PREFIX,
  type QueuePolicy,
  type SettingValueView,
} from "./settings-registry.js";
import {
  LAB_KEY_PREFIX,
  flagState,
  flagStates,
  labFlag,
  labFlagIdFromKey,
  labFlagKey,
  type FlagConflict,
  type FlagProvenance,
  type FlagSources,
  type FlagState,
  type FlagStoreReader,
} from "./labs-registry.js";
import { assertFlag } from "./labs-gates.js";
import { assertFloor } from "./flow-floor.js";
import { stageBlock, type TicketStage } from "./flow-stage-block.js";
import { assertFlowPointers, writeFlowsByKind } from "./flow-resolution.js";
import type { GateFloor } from "./flows/validate.js";
import type { SessionStamp } from "./session-identity.js";
import { capBlock, capWords, flowDecidesRefusal, flowsBelow, noteClaim, noteReclaim, noteRelease, noteStatusWrite, onFlow, personStageWords, watchFlow, watchFlows, watchStart, type FlowChanged, type FlowChangedTicket, type StatusWriter } from "./ticket-flow.js";
import { MilestoneStore, assertRekindAllowed } from "./milestone-store.js";
import { criteriaMarks, type CriteriaCheck } from "./criterion-marks.js";
import type { CriterionMarkMoves } from "./milestone-goal.js";
import { followMarksAcrossEdit } from "./milestone-marks.js";
import { rederiveSubtreeDepths, subtreeHeight } from "./tree-depth.js";
import {
  resolveKindAppearance,
  type KindAppearance,
  type KindAppearanceMap,
  type KindWithAppearance,
} from "./kind-appearance.js";
import { MILESTONE_KIND, MILESTONE_MEMBERSHIP, assertNotReservedActor, isGoalRunGate } from "./milestones.js";
import { IDEA_KIND, PLAN_KINDS_MISSING_MESSAGE, PLAN_KINDS, assertPlanParent, assertPlanRekind, displayRef, isPlanKind, planKindRefusal, steeringRefusal } from "./plan.js";
import { PlanStore } from "./plan-store.js";
import { scaffoldedFromOf, undoneScaffoldOf, sparkedByOf, sparkedIdeasOf, unsettledAbove, unsettledParentOf, type ScaffoldedFrom, type SparkedBy, type SparkedIdea } from "./plan-provenance.js";
import { ActorRetractionStore } from "./actor-retraction.js";
import { isHidden, retractedSql, standingSql, visibleSql, voidedSql } from "./visibility.js";
import { UnscaffoldStore } from "./unscaffold.js";
import { VoidStore } from "./void-store.js";
import { ExternalLinkStore } from "./integrations/link-store.js";
import { LISTED_HORIZON } from "./plan-members.js";
import { fallbackTarget, recordRemovalTarget, voidedTarget } from "./vocabulary-targets.js";
import { ProjectStore } from "./project-store.js";
import { QueueStore, pickupFeedback, type EffectiveQueueRow, type PickupFeedback } from "./queue-store.js";
import { normalizePaths } from "./ticket-paths.js";
import { assertNoHubCycle } from "./hub-cross-blockers.js";
import { databaseFile, readDriver } from "./run-attachment.js";
import { RunStore } from "./run-store.js";
/**
 * `scope.js`, NOT `status.js`. See the header of `cloud/scope.ts`: `status.ts`
 * statically imports `client.ts`, which owns the only outbound `fetch` in the
 * runtime, and this module is on the path of `staple ls`. The scope resolver is
 * split out precisely so the claim payload can name its scope without dragging
 * the fetch module onto the most-used command in the product.
 */
import { claimScopeResolver, type ClaimScopeResolver } from "./cloud/scope.js";
import {
  AttemptLedger,
  assertAttemptOptions,
  failsAttempt,
  refreshPresence,
  type AttemptOptions,
  type AttemptView,
  type IssueFacts,
  viewAttempt,
} from "./telemetry/attempts.js";
import { reconstructAttempts, type ReconstructReport } from "./telemetry/reconstruct.js";
import { EMPTY_ISSUE_EFFORT, batchIssueTelemetry, hasCaptureGap, inferredEndsOf, issueEffort, pausesOf, type BatchIssueTelemetry } from "./telemetry/effort.js";
import { WORK_REASON_LEVEL, WORK_STATES, wallQuality, workQuality, type EffortInput, type WorkMissingReason, type WorkState } from "./telemetry/quality.js";
import { WORK_ORDER, cohortKey, cohortReport, type CohortMember, type TimingQualityReport } from "./telemetry/cohort.js";
import { parseSince } from "./telemetry/read-budget.js";
import { qualifyAttempt, qualifyAttempts, type QualifiedAttempt } from "./telemetry/attempt-quality.js";
import { intersect, partition, union, type CoverageAttempt, type PathEntry } from "./telemetry/wall.js";
import { EFFECTIVE_BINDING, attemptsOfIssue, isWorkerAttempt, readAttempt, transitionsOf, type AttemptRecord, type AttemptTransition } from "./telemetry/attempt-records.js";
import {
  ANY,
  CALIBRATION_ALGORITHM,
  EVIDENCE_SETS,
  LABEL_PREFIX,
  calibrationReport,
  classRatios,
  forecastDuration,
  isSample,
  snapshotId,
  labelDimension,
  modelDimension,
  type CalibrationMember,
  type DurationForecast,
  type CohortKey,
  type CalibrationReport,
  type EstimateAtStartMissing,
  type EvidenceSet,
} from "./telemetry/calibration.js";
import { InboxRecords } from "./integrations/issue-inbox-store.js";
import { storedMapping, MAPPING_SETTING, LEGACY_MAPPING_SETTING } from "./integrations/mapping.js";
import { targetKey } from "./integrations/mapping-format.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import { resumeGapsOf, viewsOfIssue } from "./telemetry/attempt-derive.js";
import { attemptDetail, attemptSummary, inWorkerLane, listAttempts, type AttemptDetail, type AttemptSummary } from "./telemetry/read-attempts.js";
import { FORECAST_ALGORITHM, FORECAST_DRAWS, FORECAST_SEED, completionForecast, completionSnapshotId, unitRemaining, type ForecastUnitInput } from "./telemetry/forecast.js";
import { RATE_ATTEMPT_LIMIT, budgetForecast, budgetSnapshotId, parseReserve, type AttemptSpanInput, type BudgetAccountInput } from "./telemetry/forecast-budget.js";
import { FORECAST_METHOD, type ForecastReport } from "./telemetry/forecast-report.js";
import { readBudget, windowReadings } from "./telemetry/read-budget.js";
import { decodeKeysetCursor, pageLimit, type PageRequest, type TelemetryPage } from "./telemetry/read-page.js";
import { stapleHome } from "../config/home.js";
import {
  COMPARE_MAX_REFS,
  planGraphOf,
  planStructureOf,
  type CrossSubtreeBlocker,
  type PlanComparison,
  type PlanEdge,
  type PlanLabor,
  type PlanNode,
  type PlanSummary,
} from "./plan-rollup.js";

/**
 * The `origin_kind` of a ticket filed for a finding; its `origin_id` is '<origin id>/<own id>',
 * unique by construction, so two devices filing findings at once never contend for it.
 */
export const FINDING_ORIGIN_KIND = "finding";

/** Where a finding stands toward the ticket it was found in, derived from the blocked-by relation. */
export type FindingDisposition = "blocker" | "follow-up";

export interface FindingRef {
  identifier: string;
  title: string;
  status: IssueStatus;
  disposition: FindingDisposition;
}

export interface CreateIssueInput {
  title: string;
  description?: string | null;
  status?: IssueStatus;
  /** Declared kind; omit for the workspace's default (see `defaultKind`). */
  kind?: IssueKind;
  priority?: IssuePriority;
  parent?: string | null;
  assignee?: string | null;
  createdBy?: string | null;
  labels?: string[];
  acceptanceCriteria?: string[];
  paths?: string[];
  blockedBy?: string[];
  blockParentUntilDone?: boolean;
  unblockOwner?: string | null;
  unblockAction?: string | null;
  originKind?: string;
  originId?: string | null;
  /**
   * The ticket this one was found in, for a review finding: recorded on the origin columns
   * (`origin_kind` {@link FINDING_ORIGIN_KIND}, `origin_id` '<origin id>/<new id>').
   */
  foundIn?: string | null;
  /**
   * With `foundIn`, make the finding a blocker: `true` blocks the found-in ticket, a ref blocks
   * that scope instead (the found-in ticket, an ancestor of it, or its milestone). The scope
   * gains the finding as a blocker in the same create.
   */
  blocks?: boolean | string | null;
  idempotencyKey?: string | null;
  allowDuplicate?: boolean;
  /** Plan-time estimate in whole seconds; omit or null for none. */
  estimatedSeconds?: number | null;
  /** The project to file it under — an id or a slug; omit or null for none. */
  project?: string | null;
}

export interface UpdateIssueInput {
  behindReason?: string;
  /** Foreign and git sources checked before opening the status transaction. */
  closedBehind?: { reason: string; sources: string[] };
  /**
   * A person's edit from a view (`via` names it): a title or description it changes is recorded
   * as an `issue_edited` event under the person, as a gate event carries the view a person decided in.
   */
  person?: PersonDecision;
  /**
   * Move the issue: a ref puts it under that parent, null makes it top-level, absent leaves it.
   * Its subtree comes with it (`planMove`, `afterMove`).
   */
  parent?: string | null;
  title?: string;
  description?: string | null;
  status?: IssueStatus;
  /**
   * Re-declare the kind. Two-state, not three: absent leaves it alone and a
   * string sets it. There is no null, because there is no "no kind" — the
   * column is NOT NULL with a DEFAULT, so clearing it is not a state the
   * tracker can represent (unlike `estimatedSeconds`, where the absence of an
   * estimate is a real and distinct fact).
   */
  kind?: IssueKind;
  priority?: IssuePriority;
  assignee?: string | null;
  labels?: string[];
  /** Replace the acceptance criteria whole (trimmed, blanks dropped; [] clears them). */
  acceptanceCriteria?: string[];
  paths?: string[];
  /** Append criteria, after any removals in the same write. Not with `acceptanceCriteria`. */
  addCriteria?: string[];
  /** Remove criteria by 1-based position in the list as it stands. Not with `acceptanceCriteria`. */
  removeCriteria?: number[];
  unblockOwner?: string | null;
  unblockAction?: string | null;
  pickupHold?: Issue["pickupHold"] | null;
  expectedStatusVersion?: number;
  comment?: string;
  /**
   * Same three-state convention every other nullable patch field uses (see
   * `assignee`): absent leaves the estimate alone, a number sets it, and an
   * explicit null clears it. There is no in-band "clear" value — 0 is a
   * validation error precisely so that an accidental empty/unset variable
   * cannot masquerade as a deliberate erase.
   */
  estimatedSeconds?: number | null;
}

/**
 * Idempotent writes report whether they created anything. `replayed: true` means
 * the key had been used before and the ORIGINAL row is being returned — the
 * caller's retry was absorbed, not applied twice.
 */
/**
 * A write the plan layer itself makes (`PlanStore`), which has already applied the person rule.
 * The tracker's own create and update refuse a horizon and an idea's status without it.
 */
export interface PlanInternal {
  plan?: boolean;
  /** The id the plan layer chose: a task Scaffold makes (`scaffoldTaskId`), or an idea whose origin names it; a create otherwise mints one. */
  id?: string;
  /** The status an outcome of the ticket's flow leads to: the outcome writes its own line of history. */
  flowOutcome?: boolean;
  /** Whose status write this is, for the ticket's history on its flow (`flow-guard.ts`). */
  writer?: StatusWriter;
}

/** What an update did to the criteria, when it named them, and to the marks on them (`followCriterionMarks`). */
export interface CriteriaChange {
  from: string[];
  to: string[];
  changed: boolean;
  marks: CriterionMarkMoves;
}

/** What an update did to the parent, when it named one: identifiers, null for top-level. */
export interface ParentChange {
  from: string | null;
  to: string | null;
  changed: boolean;
}

/** `updateIssueResult`: the issue, and what the update said about its criteria and parent. */
export interface UpdateIssueResult {
  /**
   * `flowChanged`: the write brought the ticket under another flow, and it keeps the one it is on.
   * `flowChangedBelow`: the same of the tickets under it, the first of `flowChangedBelowTotal`.
   */
  issue: Issue & { flowChanged?: FlowChanged; flowChangedBelow?: FlowChangedTicket[]; flowChangedBelowTotal?: number };
  criteriaChange: CriteriaChange | null;
  parentChange: ParentChange | null;
}

export interface CreateIssueResult {
  issue: Issue;
  replayed: boolean;
}

export interface AddCommentResult {
  comment: IssueComment;
  replayed: boolean;
}

/**
 * What `setEstimate` did. `from`/`to` are the estimate before and after, in seconds
 * (null = none recorded); `changed` is false exactly when the write was a no-op
 * because the issue already carried `to`. Every surface prints this beside the issue
 * as `estimateChange`, so a retry can tell "applied" from "already so" without a
 * second read.
 */
export interface SetEstimateResult {
  issue: Issue;
  from: number | null;
  to: number | null;
  changed: boolean;
}

/**
 * What a text query (`q`) matches: every place words are written on a ticket. The title,
 * identifier, description, assignee, each label and acceptance criterion, every comment
 * still standing, and the CURRENT revision of every document (plan, worklog, any key).
 * One predicate, so `staple ls -q`, the MCP list tool and the toolbar search
 * (`/api/search`) cannot disagree about what a word finds. Each `?` takes the same
 * `%q%` pattern (text trimmed, wildcards escaped). LIKE, not an FTS index: substring and
 * case-insensitive (ASCII), which is what the toolbar always did, and the subqueries ride
 * the issue_id primary keys.
 */
const textMatchSql = (standing: string): string => `(
    issues.title LIKE ? ESCAPE '\\' OR issues.identifier LIKE ? ESCAPE '\\' OR issues.plan_idea_number LIKE ? ESCAPE '\\'
    OR issues.plan_ticket_number LIKE ? ESCAPE '\\' OR issues.description LIKE ? ESCAPE '\\' OR issues.assignee LIKE ? ESCAPE '\\'
    OR (json_valid(issues.labels) AND EXISTS (SELECT 1 FROM json_each(issues.labels) l WHERE l.value LIKE ? ESCAPE '\\'))
    OR (json_valid(issues.acceptance_criteria)
        AND EXISTS (SELECT 1 FROM json_each(issues.acceptance_criteria) ac WHERE ac.value LIKE ? ESCAPE '\\'))
    OR EXISTS (SELECT 1 FROM comments c WHERE c.issue_id = issues.id AND c.deleted_at IS NULL AND c.body LIKE ? ESCAPE '\\')
    OR EXISTS (SELECT 1 FROM documents d JOIN document_revisions r
                 ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
               WHERE d.issue_id = issues.id AND ${standing} AND r.body LIKE ? ESCAPE '\\')
)`;
const TEXT_MATCH_PARAMS = textMatchSql("").split("?").length - 1;

export interface IssueFilters {
  status?: IssueStatus[];
  kind?: IssueKind[];
  assignee?: string;
  parent?: string | null;
  q?: string;
  includeResolved?: boolean;
  /**
   * Leave out issues whose assignee is exactly one of these strings (`--mine`: the
   * assignees naming another member, from `otherMemberAssignees`). Unassigned issues stay.
   */
  excludeAssignees?: readonly string[];
  /** List ideas and horizons too. Without it (and without a `kind` filter) they are left out. */
  includePlan?: boolean;
  /**
   * Leave out the horizons while planning is on (the inbox): a horizon is the plan's slot,
   * tracked by the work on it, never work to pick up. Where planning is not set up it is a plain milestone.
   */
  excludeHorizons?: boolean;
  /**
   * The voided records and nothing else (`--voided`), whatever their status, ideas included:
   * how a person finds what was taken out, by whom and why. Without it no filter lists one,
   * `includeResolved` least of all.
   */
  voided?: boolean;
}

/**
 * One row of `inbox()`. The issue, plus the three reasons it might not be
 * pickable, each as its own field so a surface never has to infer one from
 * another:
 *
 *  - `unresolvedBlockers` — waiting on other WORK.
 *  - `queuedBy`           — waiting on a HUMAN, somewhere above it.
 *  - `gate`               — the gate this issue itself is holding, if any.
 *
 * `queuedBy` and `gate` are additive (STA-143): every field that was on an inbox
 * entry before is still there, in the same place.
 */
export type InboxEntry = Issue & {
  band: EffectiveQueueRow["band"] | null;
  followUp: EffectiveQueueRow["followUp"];
  ridesWith: string | null;
  unresolvedBlockers: string[];
  contractHolds?: string[];
  queuedBy: QueuedBy | null;
  gate: IssueGate | null;
  /**
   * Where this row sits in the EFFECTIVE pickup order (R2c, STA-168) — the
   * number `queue next` and an `out_of_order` refusal speak. Null for a row the
   * resolver does not emit, which is exactly the containers: an epic with open
   * children is in the inbox but is not a thing an agent may be told to take.
   */
  position: number | null;
  /**
   * Where the human put it in the PLAN — its own entry, or the queued container
   * it was expanded out of. Null for unqueued work. Reported beside `position`
   * because the two answer different questions, and a QUEUED or BLOCKED row
   * carries it as a cue that the plan is waiting on this.
   */
  planPosition: number | null;
};

interface IssueRow {
  plan_maturity: string | null;
  id: string;
  identifier: string;
  title: string;
  normalized_title: string;
  description: string | null;
  status: string;
  status_version: number;
  kind: string;
  priority: string;
  parent_id: string | null;
  depth: number;
  assignee: string | null;
  created_by: string | null;
  labels: string;
  acceptance_criteria: string | null;
  block_parent_until_done: number;
  pickup_hold: string | null;
  paths: string | null;
  unblock_owner: string | null;
  unblock_action: string | null;
  origin_kind: string;
  origin_id: string | null;
  idempotency_key: string | null;
  checkout_agent: string | null;
  checkout_at: string | null;
  blocked_transition_at: string | null;
  estimated_seconds: number | null;
  project_id: string | null;
  gate_state: string | null;
  gate_owner: string | null;
  gate_requested_by: string | null;
  gate_requested_at: string | null;
  gate_resolved_by: string | null;
  gate_resolved_at: string | null;
  gate_released: number;
  started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
  /** The status derivation last wrote here; NULL once anything else moved the row (migration 017). */
  derived_status?: string | null;
  /** The number a promoted idea keeps (migration 026); absent on a database from before it. */
  plan_idea_number?: string | null;
  /** The ticket number a ticket converted into an idea keeps (migration 028); absent on a database from before it. */
  plan_ticket_number?: string | null;
  /** Migration 039: how often its scaffold was undone, and whether a scaffold promoted it. */
  scaffold_generation?: number | null;
  scaffold_promoted?: number | null;
  /** The flow a ticket is on (migration 040, `ticket-flow.ts`); null on every ticket that is on none. */
  flow_id?: string | null;
  /** When it was voided, by whom, why, and with which record (migration 039); absent on a database from before it. */
  voided_at?: string | null;
  voided_by?: string | null;
  void_reason?: string | null;
  void_root?: string | null;
}

/** An issue's stored criteria as a list: none stored reads as an empty one. */
function parseCriteria(stored: string | null): string[] {
  if (!stored) return [];
  const parsed = JSON.parse(stored) as unknown;
  return Array.isArray(parsed) ? parsed.filter((criterion): criterion is string => typeof criterion === "string") : [];
}

const NO_MARK_MOVES: CriterionMarkMoves = { kept: [], reworded: [], cleared: [] };

function rowToIssue(row: IssueRow): Issue {
  return rowToIssueWithLabels(row, row.labels === "[]" ? [] : (JSON.parse(row.labels) as string[]));
}

function rowToIssueWithLabels(row: IssueRow, labels: string[]): Issue {
  return {
    id: row.id,
    identifier: row.identifier,
    title: row.title,
    description: row.description,
    status: row.status as IssueStatus,
    statusVersion: row.status_version,
    kind: row.kind as IssueKind,
    priority: row.priority as IssuePriority,
    parentId: row.parent_id,
    depth: row.depth,
    assignee: row.assignee,
    createdBy: row.created_by,
    labels,
    acceptanceCriteria: row.acceptance_criteria
      ? (JSON.parse(row.acceptance_criteria) as string[])
      : null,
    blockParentUntilDone: row.block_parent_until_done === 1,
    ...(row.paths ? { paths: JSON.parse(row.paths) as string[] } : {}),
    ...(row.pickup_hold ? { pickupHold: JSON.parse(row.pickup_hold) as Issue["pickupHold"] } : {}),
    unblockOwner: row.unblock_owner,
    unblockAction: row.unblock_action,
    originKind: row.origin_kind,
    originId: row.origin_id,
    idempotencyKey: row.idempotency_key,
    checkoutAgent: row.checkout_agent,
    checkoutAt: row.checkout_at,
    blockedTransitionAt: row.blocked_transition_at,
    // SQLite hands back whatever was stored; a legacy row is NULL, never 0.
    estimatedSeconds: row.estimated_seconds ?? null,
    projectId: row.project_id ?? null,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    cancelledAt: row.cancelled_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...ideaNumberOf(row),
    // The number it had before; an epic scaffolded again holds it once more.
    ...(row.plan_ticket_number && row.plan_ticket_number !== row.identifier ? { ticketNumber: row.plan_ticket_number } : {}),
    ...(row.voided_at ? { voided: { at: row.voided_at, by: row.voided_by ?? null, reason: row.void_reason ?? null, root: row.void_root ?? row.id } } : {}),
  };
}

/**
 * A plan record's permanent number (`idea-numbers.ts`): an idea's identifier, or the number a
 * promoted one kept. Only present on a record that has one, so every other issue's shape is as it was.
 */
function ideaNumberOf(row: IssueRow): { ideaNumber?: string } {
  const kept = row.plan_idea_number ?? null;
  if (kept !== null) return { ideaNumber: kept };
  return isIdeaNumber(row.identifier) ? { ideaNumber: row.identifier } : {};
}

interface EventRow {
  seq: number;
  kind: string;
  issue_id: string | null;
  actor: string | null;
  payload: string;
  dedup_key: string | null;
  created_at: string;
  origin_device?: string | null;
}

/** A comment beside its ticket's gate, as {@link WorkspaceStore.gateStanding} reads them. */
export interface GateComment {
  id: string;
  issue_id: string;
  author: string;
  created_at: string;
  idempotency_key: string | null;
  identifier: string;
  gate_state: string | null;
  gate_resolved_at: string | null;
  gate_resolved_by: string | null;
}

interface CommentRow {
  id: string;
  issue_id: string;
  author: string;
  author_type: string;
  body: string;
  idempotency_key: string | null;
  deleted_at: string | null;
  created_at: string;
  retracted_by: string | null;
  retraction_reason: string | null;
}

/**
 * The retry key a gate decision's own comment is written under, `gate-decision:<uuid>`. It says
 * on every device, a hydrated one included, that the comment records an approval or a send-back,
 * which retracting it would not undo. The gate's columns name only the newest decision, and the
 * events that name the earlier ones and the child approvals stay on the device that made them.
 */
const GATE_DECISION_KEY = "gate-decision:";
const gateDecisionKey = (): string => `${GATE_DECISION_KEY}${newId()}`;

function rowToRetractedComment(row: CommentRow): RetractedComment {
  return { ...rowToComment(row), retractedBy: row.retracted_by, retractionReason: row.retraction_reason };
}

function rowToComment(row: CommentRow): IssueComment {
  return {
    id: row.id,
    issueId: row.issue_id,
    author: row.author,
    authorType: row.author_type as never,
    body: row.body,
    idempotencyKey: row.idempotency_key,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
  };
}

/**
 * The memoized vocabulary of ONE open workspace, plus every list the store's
 * guards derive from it. Built once per (connection, settings revision).
 */
interface SettingsSnapshot {
  /** The revision it was built at; see `WorkspaceStore.settings`. */
  revision: string;
  statuses: WorkspaceStatus[];
  kinds: WorkspaceKind[];
  byId: Map<string, WorkspaceStatus>;
  /** Configured ids grouped by category, each group in configured order. */
  byCategory: Map<StatusCategory, string[]>;
  /** Ids in list rank: `LIST_CATEGORY_ORDER` tiers, configured order within. */
  listOrder: string[];
  /** `listOrder` minus the resolved categories — the server-side open status order. */
  openOrder: string[];
  resolved: string[];
  active: string[];
  review: string[];
  workable: string[];
  blocked: string[];
  checkoutExpected: string[];
  pickupOrder: string[];
  /**
   * Registered workspace setting values (R6a, STA-176), keyed by setting key.
   * Only keys with a definition are here — decoded and validated at this READ
   * boundary — so a setting the registry does not know can never reach a caller.
   */
  values: Map<string, { value: unknown; version: number }>;
  /**
   * Registered keys whose stored row could not be read (malformed, or written by a newer
   * build), each with its refusal. Kept apart from `values` so one unreadable row refuses
   * only the reads of ITS key: a cost-model part synced from a newer device must not stop
   * this one from listing issues. The row is preserved, never rewritten.
   */
  unreadable: Map<string, StapleError>;
  /** `setting:*` meta rows nobody in this binary has a definition for. Preserved, never read. */
  unknownSettingKeys: string[];
  /** `settingRegistryGeneration()` when it was built: a definition registered since is read on the next call. */
  registryGeneration: number;
}

/** One op in an `update_statuses` / `update_kinds` batch. */
export type VocabularyOp =
  | { op: "add"; id: string; label?: string; category?: string; after?: string | null }
  | { op: "rename"; id: string; label: string }
  | { op: "recategorize"; id: string; category: string }
  | { op: "reorder"; ids: string[] }
  | { op: "remove"; id: string; migrateTo?: string | null };

/**
 * One op in a `target: "settings"` batch: set a registered workspace value, or clear it.
 * `expect` writes nothing: it refuses the whole batch (`conflict`) unless the setting's
 * effective value is still `value`. A client that edits a list by writing the whole list back
 * (the saved filters) puts it first, so a change made on another device in between is never
 * silently overwritten.
 */
export type SettingOp =
  | { op: "set"; key: string; value: unknown }
  | { op: "reset"; key: string }
  | { op: "expect"; key: string; value: unknown };

/** A value as canonical JSON: object keys sorted, so two equal values compare equal as strings. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner,
  );
}

/**
 * SQL literal list for an `IN (…)` fragment.
 *
 * Ids reach the database only through `assertVocabularyId`, so they are already
 * `[a-z][a-z0-9_]*` and cannot carry a quote. The escape is here anyway, because
 * "a validator upstream makes this safe" is exactly the sentence that precedes an
 * injection — the fragment has to be safe to read on its own line.
 */
function sqlIdList(ids: readonly string[]): string {
  if (ids.length === 0) return "(NULL)";
  return `(${ids.map((id) => `'${id.replace(/'/g, "''")}'`).join(",")})`;
}

/** `awaiting_approval` -> `Awaiting Approval`, so `--label` is optional, not required. */
/**
 * The entity id a whole-vocabulary reorder names.
 *
 * A reorder is a fact about the ordered collection, not about any one status or
 * kind — the same reason `queue_reordered` carries a null `issue_id`. It needs
 * an id because the outbox is keyed by one, and a sentinel that cannot collide
 * with a real vocabulary id is the honest way to say "all of them": every real
 * id is validated by `assertVocabularyId`, which rejects `@`.
 */
const VOCABULARY_ORDER_ID = "@order";

function defaultLabel(id: string): string {
  return id
    .split("_")
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * The gate states that QUEUE the descendants underneath them (STA-143).
 *
 * `pending` is obvious. `changes_requested` is VP's explicit decision and the
 * one rule here somebody will want to re-litigate, so the reasoning is written
 * down rather than left to be inferred:
 *
 * A reviewer who asks for changes has NOT released the work. The parent comes
 * back to `todo` so whoever picks up the reviewer's comment can act on it, but
 * the children stay behind the queue, because the alternative — releasing an
 * entire subtree the reviewer just objected to — is the exact stampede the gate
 * exists to prevent. The queue therefore ends in exactly two ways: `approve`
 * (whole or per-child), or a fresh `gate` cycle that supersedes this one.
 *
 * `approved` is deliberately NOT here: an approved gate is history, and history
 * does not hold a queue.
 */
const GATE_QUEUEING_STATES: readonly GateState[] = ["pending", "changes_requested"];

/** `gate` and `request-changes` and `approve` all act on a gate that is not yet finished. */
const GATE_STATE_WORDS: Record<string, string> = { pending: "pending", approved: "approved", changes_requested: "sent back" };

/**
 * A decision made against the gate as the caller last saw it (`expectGateState`, a view's click):
 * refused, with nothing written, once the gate stands otherwise. A second click, a stale card or a
 * retry after a lost answer lands here instead of deciding twice.
 */
function assertExpectedGate(row: IssueRow, expected: string | undefined, requestedAt?: string): void {
  if (expected !== undefined && requestedAt !== undefined && row.gate_state === expected && row.gate_requested_at !== requestedAt) {
    // The same state, but another gate: decided and requested again since the caller read it.
    throw new StapleError(
      "conflict",
      `${row.identifier}'s gate was requested again${row.gate_requested_by ? ` by ${row.gate_requested_by}` : ""} since the card read it. Nothing was written; read it again before you decide.`,
      { gateState: row.gate_state, expectedGateRequestedAt: requestedAt, gateRequestedAt: row.gate_requested_at },
    );
  }
  if (expected === undefined || row.gate_state === expected) return;
  const now = row.gate_state ? GATE_STATE_WORDS[row.gate_state] ?? row.gate_state.replace(/_/g, " ") : null;
  throw new StapleError(
    "conflict",
    now === null
      ? `${row.identifier} has no gate any more. Nothing was written.`
      : `${row.identifier}'s gate is no longer ${GATE_STATE_WORDS[expected] ?? expected}: it was ${now}${row.gate_resolved_by && row.gate_state !== "pending" ? ` by ${row.gate_resolved_by}` : ""}. Nothing was written.`,
    { gateState: row.gate_state, expectedGateState: expected, resolvedBy: row.gate_resolved_by },
  );
}

function isActiveGate(state: string | null): boolean {
  return state !== null && (GATE_QUEUEING_STATES as readonly string[]).includes(state);
}

/**
 * One row as the gate walks need it (STA-143, widened by STA-154).
 *
 * `hasChildren` and `hasOpenDescendant` are computed once for the whole
 * workspace by `gateWalkIndex` rather than queried per row, because the
 * eligibility rules in `isQueueEligible` need them for EVERY id in a batch and
 * a per-row `EXISTS (SELECT …)` would put N queries behind one list render.
 */
interface GateWalkNode {
  id: string;
  parentId: string | null;
  identifier: string;
  title: string;
  status: IssueStatus;
  gateState: string | null;
  gateOwner: string;
  /** A goal run's gate (`isGoalRunGate`): it holds its milestone's close, never the work beneath. */
  runGate: boolean;
  released: boolean;
  recalledBy: readonly string[] | null;
  startedAt: string | null;
  claimedBy: string | null;
  /** Voided (`visibility.ts`): walked through, since work may still sit beneath it, and never listed. */
  hidden: boolean;
  /** Does it hold any child a reader shows? */
  hasChildren: boolean;
  /** Is any descendant of this row still open? False for a leaf. */
  hasOpenDescendant: boolean;
}

interface GateWalkIndex {
  nodes: Map<string, GateWalkNode>;
  /** `parent id -> child ids`, in row order, for the pre-order walk in `gateQueueOf`. */
  children: Map<string, string[]>;
}

/**
 * The gate half of a row, or null when no gate was ever requested.
 *
 * A SIBLING of the issue rather than fields on it — see `IssueGate` in
 * core/types.ts. The practical consequence is that `Issue`, `issueShape` in
 * src/mcp.ts, and every payload pinned against them are untouched by this
 * feature: `gate` rides beside them exactly as `claim` does.
 */
function rowToGate(row: Pick<IssueRow, "gate_state" | "gate_owner" | "gate_requested_by" | "gate_requested_at" | "gate_resolved_by" | "gate_resolved_at">): IssueGate | null {
  if (!row.gate_state) return null;
  return {
    state: row.gate_state as GateState,
    // Written non-null by `gateIssue`; the fallback exists only so a row
    // hand-edited into a half-state renders as a string rather than crashing.
    owner: row.gate_owner ?? "?",
    requestedBy: row.gate_requested_by,
    requestedAt: row.gate_requested_at ?? "",
    resolvedBy: row.gate_resolved_by,
    resolvedAt: row.gate_resolved_at,
  };
}

/** Whole seconds between two ISO-8601 instants, floored at 0 (clocks can skew). */
/** A calibration key, by one rule for a sample and for an issue being forecast (`calibrate`'s). */
function cohortDimensions(row: { kind: string; priority: string; labels: string }, contributing: readonly AttemptRecord[]): CohortKey {
  const labels = JSON.parse(row.labels) as string[];
  return {
    kind: row.kind,
    priority: row.priority,
    workType: labelDimension(labels, LABEL_PREFIX.workType),
    area: labelDimension(labels, LABEL_PREFIX.area),
    model: modelDimension(contributing.map((attempt) => attempt.harness?.model ?? null)),
  };
}

function secondsBetween(from: string, to: string): number {
  const delta = (Date.parse(to) - Date.parse(from)) / 1000;
  return Number.isFinite(delta) ? Math.max(0, Math.floor(delta)) : 0;
}

/**
 * Every event kind that MOVES an issue's status — the replay's input filter, and
 * a list that must stay exhaustive.
 *
 * If a new status-writing site is added to this file without adding its event
 * kind here, the replay silently stops reproducing the row's status, every
 * affected issue quietly degrades to `approximate`, and the numbers get worse
 * without anything failing. `test/store-timing.test.ts` pins the set against the
 * store's actual behaviour precisely because a stale list here is invisible.
 *
 * See `WorkspaceStore.statusAfterEvent` for what each one means.
 */
const STATUS_MOVING_EVENT_KINDS = [
  "issue_created",
  "status_changed",
  "checkout",
  "claim_stolen",
  "release",
  "claim_released_stale",
  "issue_voided",
  "retraction_restored",
] as const;

/**
 * The events the replay reads, as a condition on `events`. `retraction_restored` also says a
 * comment or a document came back, and then it names no status and moved none.
 */
const STATUS_MOVING_SQL = `kind IN (${STATUS_MOVING_EVENT_KINDS.map((kind) => `'${kind}'`).join(", ")}) AND (kind <> 'retraction_restored' OR json_extract(payload, '$.to') IS NOT NULL)`;

/**
 * The `payload.derived` marker written on each rung of the parent-status
 * derivation (STA-98). Present on a `status_changed` event, it means "this was a
 * REPORT about the children, not a human acting on this issue" — which is what
 * `isDerivationOwned` reads to decide reversibility, what the timing replay
 * reads to refuse to bill the interval, and what a timeline can render as
 * provenance.
 *
 * The value names the RUNG so a reader can see WHY, and `in_progress` keeps
 * STA-79's exact `child_started`: that rung's behaviour did not change, so its
 * wire format must not either.
 *
 * Anything consuming these must test for "is a string", never for one value —
 * a new rung must never silently fall out of an exclusion.
 */
const DERIVED_MARKERS = {
  active: "child_started",
  review: "child_in_review",
  workable: "children_workable",
  blocked: "children_blocked",
  done: "children_resolved",
  cancelled: "children_cancelled",
} as const satisfies Record<DerivedRung, string>;

/** The `meta` stamp that says every milestone has been re-derived from its members once. */
const MILESTONE_REDERIVE_KEY = "milestone_status_rederived";

/** Connections whose milestone repair threw in this process: not tried again until a restart. */
const milestoneRepairFailed = new WeakSet<DatabaseSync>();

/**
 * The milestone repair a synchronized workspace owes, run by a sync once its pull has reached
 * the head of the log (`sync.ts`): see `WorkspaceStore.rederiveEveryMilestone`.
 */
export function rederiveMilestonesAfterPull(db: DatabaseSync): number {
  return new WorkspaceStore(db, "", "").rederiveEveryMilestone();
}

/**
 * After a pull, the milestones whose plan-derived membership it changed (`rebuildPlanMembers`)
 * re-derive here, from the membership this device now holds. Two devices that moved ideas offline
 * each derived from their own half; neither status is the one the merged membership implies, and
 * no device but this one can know which rows changed here. Derivation is a function of synced
 * facts, so every device that re-derives writes the same status. Logged and skipped, never
 * thrown: the sync that ran it is the user's.
 */
export function rederivePlanMilestonesAfterPull(db: DatabaseSync, changed: readonly string[]): void {
  /**
   * And every horizon derivation left cancelled. No build derives one there now, but an older
   * one could, and its write arrives by a pull; re-derived here it reads its work again.
   */
  const cancelledByDerivation = (
    db
      .prepare(
        `SELECT id FROM issues WHERE kind = ? AND plan_rank IS NOT NULL AND derived_status = status
            AND status IN (SELECT id FROM workspace_statuses WHERE category = 'cancelled')`,
      )
      .all(MILESTONE_KIND) as Array<{ id: string }>
  ).map((row) => row.id);
  const ids = [...new Set([...changed, ...cancelledByDerivation])].sort();
  const store = new WorkspaceStore(db, "", "");
  try {
    // And each horizon whose status inputs the pull moved, its plan's hold among them: a pull that moved none writes nothing.
    if (ids.length === 0 && !store.owesPlanHolds()) return;
    store.journal.run(() => {
      if (ids.length > 0) store.rederiveMilestones(ids, "plan", null);
      store.rederivePlanHolds("plan", null);
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`staple: could not re-derive the plan's horizons after the pull (${detail}); the next change re-derives them.`);
  }
}

/**
 * What this device last settled each horizon's plan hold from (`rederivePlanHolds`): device-local,
 * never sent. A cache of a derivation, never a fact: removing it costs one full settle.
 */
const PLAN_HOLDS_SETTLED_KEY = "plan_holds_settled";

/** Set by migration 017 on a database it backfilled `derived_status` on. */
const DERIVED_STATUS_PUBLISH_KEY = "derived_status_publish_owed";

/**
 * Send the service the `derived_status` migration 017 backfilled from this device's event log,
 * once, after a pull reached the head (`sync.ts`). Written before the column existed, nothing
 * in the log carries it, so without this a device that hydrates reads every derived parent as
 * set by hand. After the pull, so a row another device has since moved by hand has already
 * been cleared here and is not sent. Each is an ordinary `issue` update of that one field. One
 * that lands after a person moved the row elsewhere is dropped by the applier, which takes a
 * `derivedStatus` only when it is the status the row holds, and the schema's triggers would
 * clear it besides: bookkeeping nobody made is never made a conflict for a person to settle.
 * Two devices that backfilled the same row send the same value, which is no conflict.
 * A failure is logged and left owed, never thrown: the sync that ran it is the user's.
 */
export function publishDerivedStatuses(db: DatabaseSync): number {
  if (!db.prepare("SELECT 1 AS hit FROM meta WHERE key = ?").get(DERIVED_STATUS_PUBLISH_KEY)) return 0;
  const journal = new WorkspaceStore(db, "", "").journal;
  try {
    return journal.run(() => {
      const rows = db.prepare("SELECT id, status, derived_status FROM issues WHERE derived_status IS NOT NULL ORDER BY id").all() as Array<{
        id: string;
        status: string;
        derived_status: string;
      }>;
      for (const row of rows) {
        journal.record({ entity: "issue", entityId: row.id, verb: "update", payload: { derivedStatus: row.derived_status }, actor: null });
      }
      db.prepare("DELETE FROM meta WHERE key = ?").run(DERIVED_STATUS_PUBLISH_KEY);
      return rows.length;
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`staple: could not send the derived statuses this upgrade backfilled (${detail}); the next sync tries again.`);
    return 0;
  }
}

/**
 * Owe the milestone repair again. A join does this: a workspace that never synchronized repairs
 * at its first write, and the milestones it then joins came from devices that may not have.
 */
export function owedMilestoneRederive(db: DatabaseSync): void {
  db.prepare("DELETE FROM meta WHERE key = ?").run(MILESTONE_REDERIVE_KEY);
}

/**
 * What the ladder decided, as a CATEGORY-shaped verdict rather than a status id
 * (STA-140). `workable` is the two-member band {unstarted, ready}; the others
 * name the category the parent should be moved into. Which concrete status that
 * becomes is the workspace's business — see `primaryStatusFor`.
 *
 * `done`/`cancelled` are STA-153's two closing rungs: a parent whose children
 * have ALL landed is finished, and saying so is the same kind of report as
 * saying it is in progress.
 */
type DerivedRung = "active" | "review" | "workable" | "blocked" | "done" | "cancelled";

/**
 * What the interval replay produces for ONE issue, before rollups: the issue's
 * own numbers with no opinion yet about children.
 */
/**
 * `attempt open|end` take `--role orchestrator` and nothing else: the orchestrator lane is the
 * only lane a caller opens or ends by hand.
 */
function assertOrchestratorRole(role: string | undefined, verb: "open" | "end"): void {
  if (role === "orchestrator") return;
  throw new StapleError(
    "validation",
    role === undefined
      ? `staple attempt ${verb} needs --role orchestrator (MCP role: "orchestrator"): it is how an orchestrator ${verb === "open" ? "opens" : "ends"} its lane on the issue it coordinates.`
      : `staple attempt ${verb} takes --role orchestrator only; got "${role}". A worker attempt ${verb === "open" ? "opens with a checkout or a status write into the active category" : "ends with the write that clears the claim"}.`,
  );
}

/**
 * A status two devices set differently, offline, and somebody then resolved: between the first
 * of the two writes and the decision, each device holds its own side's events and not the
 * other's, and no history both hold says what the issue was doing. Every resolution writes a
 * canonical `status_changed` on every device naming where the disagreement began
 * (`conflictStartedAt`, `cloud/conflicts.ts`). The replay drops what either side wrote in that
 * span and reads the decision from its start, so every device reads the same partition, and the
 * record says the span is the decision's reading (`conflict_resolved`, approximate).
 */
function settleResolvedSpans<T extends { kind: string; createdAt: string; payload: Record<string, unknown> }>(events: readonly T[]): { events: T[]; resolved: boolean } {
  const resolutions = events.filter((event) => typeof event.payload.resolvesConflict === "string" && typeof event.payload.conflictStartedAt === "string");
  if (resolutions.length === 0) return { events: [...events], resolved: false };
  const isResolution = new Set<T>(resolutions);
  const ordinary = (event: T): boolean => !isResolution.has(event) && event.kind !== "issue_created";
  /**
   * Each disagreement's span runs from the first of the two contested writes to the first event
   * both sides hold after the second of them — a later move made once the two devices had each
   * other's writes — or to the decision when there is none. Only that span is replaced: history
   * both devices agree on, before it and after it, stays, however late the decision came.
   */
  const spans = new Map<string, { from: string; to: string; status: T }>();
  for (const resolution of resolutions) {
    const from = resolution.payload.conflictStartedAt as string;
    const lastWrite = typeof resolution.payload.conflictLastWriteAt === "string" ? resolution.payload.conflictLastWriteAt : from;
    const after = events.find((event) => ordinary(event) && event.createdAt > lastWrite);
    const until = after !== undefined && after.createdAt < resolution.createdAt ? after.createdAt : resolution.createdAt;
    const key = `${from}\n${lastWrite}`;
    const held = spans.get(key);
    // Two decisions of one disagreement: the span reads as the later one.
    if (!held || resolution.createdAt > held.status.createdAt) spans.set(key, { from, to: until > (held?.to ?? "") ? until : held!.to, status: resolution });
  }
  const inSpan = (event: T): boolean => [...spans.values()].some((span) => span.from <= event.createdAt && event.createdAt < span.to);
  const kept = events.filter((event) => !ordinary(event) || !inSpan(event));
  const opened = [...spans.values()].map((span) => ({ ...span.status, createdAt: span.from }));
  const born = kept.filter((event) => event.kind === "issue_created");
  const rest = [...opened, ...kept.filter((event) => event.kind !== "issue_created")].map((event, index) => ({ event, index }));
  rest.sort((x, y) => (x.event.createdAt < y.event.createdAt ? -1 : x.event.createdAt > y.event.createdAt ? 1 : x.index - y.index));
  return { events: [...born, ...rest.map((entry) => entry.event)], resolved: true };
}

/** What a parent reads of a child's own orchestration. */
interface OwnEffort {
  orchestration: number | null;
}

/** The new timing fields, null, for a caller that asked for the plan alone (`telemetry: false`). */
function noTelemetry(): Pick<
  IssueTiming,
  "workSeconds" | "ownWorkSeconds" | "orchestrationSeconds" | "leadSeconds" | "estimateRatio" | "wall" | "resumeGaps" | "quality" | "missing"
> {
  return {
    workSeconds: null,
    ownWorkSeconds: null,
    orchestrationSeconds: null,
    leadSeconds: null,
    estimateRatio: null,
    wall: null,
    resumeGaps: null,
    quality: { work: { state: null, inputs: [], reasons: [], coverage: null, missingInputs: [] }, wall: { state: null, inputs: [], reasons: [] } },
    missing: {},
  };
}

interface OwnTiming {
  ownActiveSeconds: number | null;
  reviewSeconds: number | null;
  approximate: boolean;
  countedThrough: string | null;
  /** Every entry the replay walked, in order: what the elapsed partition reads. Absent on the fallback. */
  path?: PathEntry[];
}

/**
 * Idleness thresholds are a promise about time, so a NaN or a negative one must
 * fail loudly: `stealIfIdleSeconds: -1` would otherwise mean "steal anything",
 * which is exactly the automatic behaviour this ticket exists to prevent.
 * 0 is allowed and honest — "take it however fresh it is" — but it has to be typed.
 */
function assertIdleThreshold(value: number | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value) || value < 0) {
    throw new StapleError("validation", `${name} must be a non-negative number of seconds`);
  }
  return value;
}

/**
 * The unblock descriptor says who must act and what they must do, so it is written whole or
 * not at all: a write that names either half names both, non-blank (stored trimmed). Null is
 * as missing as blank; the descriptor clears when the ticket leaves the blocked category.
 * Half of one used to land as `? must act`, and a blank owner over a full descriptor kept the
 * old action under nobody.
 *
 * Undefined when the write leaves the descriptor alone.
 */
function wholeUnblockDescriptor(
  owner: string | null | undefined,
  action: string | null | undefined,
): { owner: string; action: string } | undefined {
  if (owner === undefined && action === undefined) return undefined;
  const missing = [
    typeof owner === "string" && owner.trim() !== "" ? null : "unblockOwner",
    typeof action === "string" && action.trim() !== "" ? null : "unblockAction",
  ].filter((name) => name !== null);
  if (missing.length > 0) {
    throw new StapleError(
      "validation",
      `an unblock descriptor needs a non-blank ${missing.join(" and ")}: give unblockOwner and unblockAction together`,
      { fields: missing },
    );
  }
  return { owner: owner!.trim(), action: action!.trim() };
}

/** The filters of {@link WorkspaceStore.calibration}. */
export interface CalibrationQuery extends PageRequest {
  readonly kind?: readonly string[];
  readonly priority?: readonly string[];
  readonly parent?: string;
  readonly since?: string;
  /** Evidence sets beyond `exact`, which is always read: `reconstructed`. */
  readonly include?: readonly string[];
  /** What the page lists: `cohorts` (default) or `samples`. */
  readonly list?: string;
  /** Issues to forecast a duration for, from the cohort each one's key reads (`forecasts`). */
  readonly for?: readonly string[];
  /** The model the forecast issues will run on, when the caller knows it: pins their key's model. */
  readonly model?: string;
}

/** The arguments of {@link WorkspaceStore.forecast}. */
export interface ForecastQuery {
  /** The issue to forecast: a leaf, or a parent whose plan units are forecast. */
  readonly ref: string;
  /** The protected reserve, a percent of each limit (`20` or `"20%"`); a provisional default otherwise. */
  readonly reserve?: string | number;
  /** Only this provider account's budget. */
  readonly account?: string;
  /** The model the work will run on: pins the model of every unit's key, as `calibrate --model` does. */
  readonly model?: string;
}

/** An issue row as the analytics reads (`timingQuality`, `calibration`) take it. */
interface AnalyticsRow {
  id: string;
  identifier: string;
  title: string;
  kind: string;
  priority: string;
  /** The JSON array, as stored. */
  labels: string;
  status: string;
  parent_id: string | null;
  estimated_seconds: number | null;
  completed_at: string | null;
  cancelled_at: string | null;
}

/** The filters of {@link WorkspaceStore.timingQuality}. */
export interface TimingQualityQuery extends PageRequest {
  readonly kind?: readonly string[];
  readonly parent?: string;
  readonly since?: string;
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly excludeReasons?: readonly string[];
}

/**
 * The newest instant the claim's HOLDER produced on an issue: the one definition of a claim's
 * liveness, which `claimActivityFor` (a page) and `claimActivity` (one issue) both read, so
 * show/get_task, attention's silent claims, the queue, the stale badge and the steal guards
 * cannot disagree. Correlated on `i.id` and `i.checkout_agent`; NULL when the holder left
 * nothing, and the caller floors it at the checkout.
 *
 * The sources, each counted only when written by the holder (another agent commenting on your
 * ticket, or beating its own attempt, must not make a dead holder look alive):
 *
 *   - their events, comments and document revisions on the issue. Comments and revisions
 *     replicate while events do not, so reading them keeps a device that read the tail on the
 *     writer's instant; a deleted comment still counts, through its `comment_added` event;
 *   - the heartbeat of their OPEN attempt on the issue (`staple attempt heartbeat`, migration
 *     025): a session working without writing stays live, and one that exited goes quiet. An
 *     ended attempt's heartbeat never counts. Heartbeats are machine-local, so this source
 *     holds where the attempt lives.
 *
 * One correlated MAX per source rather than a join onto their union, so each is an index
 * lookup on `issue_id` instead of a scan of every table per call (the union defeats the
 * indexes; it was most of a timing read's cost).
 */
const HOLDER_LAST_ACTIVITY = `(SELECT MAX(t) FROM (
     SELECT MAX(e.created_at) AS t FROM events e WHERE e.issue_id = i.id AND e.actor = i.checkout_agent
     UNION ALL
     SELECT MAX(c.created_at) FROM comments c WHERE c.issue_id = i.id AND c.author = i.checkout_agent
     UNION ALL
     SELECT MAX(r.created_at) FROM document_revisions r WHERE r.issue_id = i.id AND r.author = i.checkout_agent
     UNION ALL
     SELECT MAX(h.at) FROM attempts a JOIN attempt_heartbeats h ON h.attempt_id = a.id
      WHERE a.issue_id = i.id AND a.agent = i.checkout_agent AND a.state <> 'ended'
   ))`;

/** What `WorkspaceStore.inbox` answers: open work in three buckets, one window over the scan. */
export interface InboxBuckets {
  ready: Array<InboxEntry>;
  queued: Array<InboxEntry>;
  blocked: Array<InboxEntry>;
  hasMore: boolean;
}

export interface HookTarget {
  issueId: string;
  actor: string;
  attemptId: string;
  runId: string | null;
}

export class WorkspaceStore {
  externalLinks(): ExternalLinkStore { return new ExternalLinkStore(this); }

  constructor(
    readonly db: DatabaseSync,
    readonly slug: string,
    private readonly openedPrefix: string,
  ) {
    // Made now, not on first use, so code that holds only `db` (`stmt` in db.ts) finds it.
    this.statementCache = new StatementCache(db);
  }

  /**
   * The prefix this workspace mints identifiers under, read from the database each time.
   *
   * Not the value it was opened with: joining a repository re-stamps the workspace with the
   * repository's prefix (`cloud/repository-prefix.ts`), and that can happen in another
   * process while this one — a UI or MCP server — keeps running. A remembered prefix would
   * mint the old one from then on, into a repository that has settled on the new one.
   * A closed store mints nothing, and answers with the prefix it was opened with.
   */
  get prefix(): string {
    if (!this.db.isOpen) return this.openedPrefix;
    if (this.readScopeDepth > 0 && this.scopePrefix !== null) return this.scopePrefix;
    const row = this.stmt("SELECT value FROM meta WHERE key = 'prefix'").get() as { value: string } | undefined;
    const prefix = row?.value ?? this.openedPrefix;
    if (this.readScopeDepth > 0) this.scopePrefix = prefix;
    return prefix;
  }

  // ---------- statements ----------

  /** This connection's statements; set in the constructor, after `db` is assigned. */
  private readonly statementCache: StatementCache;

  /**
   * This connection's compiled statement for a fixed SQL text (`StatementCache`).
   * Shared by the sub-stores (`queue()`, `milestones()`, ...) that run on this
   * connection, so a statement compiles once per open workspace.
   */
  stmt(sql: string): StatementSync {
    return this.statementCache.get(sql);
  }

  // ---------- read scopes ----------

  /** How many `readScope` calls are open on this store. */
  private readScopeDepth = 0;
  /** The prefix read once inside the open read scope, or null outside one. */
  private scopePrefix: string | null = null;
  /** True once `settings()` has checked the revision inside the open read scope. */
  private scopeSettingsChecked = false;
  /** Reads computed once inside the open read scope (`inScope`). */
  private readonly scopeMemo = new Map<string, unknown>();
  /** This connection's `total_changes()` when `scopeMemo` was last known good. */
  private scopeMemoChanges = -1;
  /** True once `scopeMemoChanges` has been stamped in the current read scope. */
  private scopeMemoStamped = false;

  /**
   * Run a read-only computation against one view of this workspace's settings and prefix.
   *
   * Outside a scope every `settings()` and `prefix` call re-reads `meta` so a second
   * process's vocabulary change shows on the very next call. A list or view calls
   * `isResolvedStatus`/`categoryOf` once per row, thousands of times, and each of those
   * reads was most of what the row cost. Inside a scope the revision is checked once,
   * at the first call, and reused until the outermost scope returns; the next call after
   * it checks again. A vocabulary write made through this store inside the scope still
   * drops the snapshot at once (`bumpSettingsRevision`).
   *
   * A view was never one SQLite snapshot anyway — each statement reads the latest
   * commit — so pinning the vocabulary for one call loses no consistency it had.
   */
  readScope<T>(fn: () => T): T {
    this.readScopeDepth += 1;
    try {
      return fn();
    } finally {
      this.readScopeDepth -= 1;
      if (this.readScopeDepth === 0) {
        this.scopePrefix = null;
        this.scopeSettingsChecked = false;
        this.scopeMemo.clear();
        this.scopeMemoStamped = false;
      }
    }
  }

  /**
   * `compute()` once per read scope: a whole-workspace read that several parts of one
   * view need (`inbox` and the queue resolver under it both walk the gate index and read
   * the plan). Outside a scope it simply computes.
   *
   * Any write on this connection inside the scope drops every memo: `total_changes()`
   * counts each row this connection inserted, updated or deleted, triggers included, and
   * costs no table read. The memoized value is shared, so callers treat it as read-only.
   */
  /** True while a `readScope` is open on this store. */
  get inReadScope(): boolean {
    return this.readScopeDepth > 0;
  }

  private refreshScopeMemo(): void {
    const changes = (this.stmt("SELECT total_changes() AS n").get() as { n: number }).n;
    if (!this.scopeMemoStamped || changes !== this.scopeMemoChanges) {
      this.scopeMemo.clear();
      this.scopeMemoChanges = changes;
      this.scopeMemoStamped = true;
    }
  }

  private stampScopeMemo(): void {
    if (!this.scopeMemoStamped) {
      this.scopeMemoChanges = (this.stmt("SELECT total_changes() AS n").get() as { n: number }).n;
      this.scopeMemoStamped = true;
    }
  }

  inScope<T>(key: string, compute: () => T): T {
    if (this.readScopeDepth === 0) return compute();
    if (this.scopeMemo.has(key)) {
      this.refreshScopeMemo();
      if (this.scopeMemo.has(key)) return this.scopeMemo.get(key) as T;
    }
    this.stampScopeMemo();
    const value = compute();
    this.scopeMemo.set(key, value);
    return value;
  }

  // ---------- workspace settings: statuses and kinds (STA-140) ----------

  /** Per-connection memo. Never read directly — go through `settings()`. */
  private settingsCache: SettingsSnapshot | null = null;

  /**
   * The journal seam for this connection. Shared with `MilestoneStore`,
   * `QueueStore` and `ProjectStore`, which hold the same `DatabaseSync` — "one
   * seam" is only true if they share one journal.
   */
  get journal(): Journal {
    return journalFor(this.db);
  }

  /**
   * This workspace's member list, as this machine last fetched it, or null.
   *
   * Read fresh on every call from the members cache (`cloud/members-cache.ts`) of the
   * repository this workspace is bound to, so a long-running UI or MCP server sees a
   * sync's refresh on its next read. Never a network call. Null means not a shared
   * workspace here, and every caller then behaves exactly as it did before members.
   */
  members(home: string = stapleHome()): MemberLens | null {
    let repositoryId: string | null = null;
    try {
      const row = this.stmt("SELECT repository_id FROM sync_state WHERE id = 1").get() as
        | { repository_id: string | null }
        | undefined;
      repositoryId = row?.repository_id ?? null;
    } catch {
      // A database without sync state has no members: the single-person answer.
      return null;
    }
    if (repositoryId === null) return null;
    const cache = readMembersCache(home, repositoryId);
    return cache === null ? null : new MemberLens(cache);
  }

  /**
   * What a claim (checkout, or a steal) writes into `assignee`.
   *
   * Unless the workspace preserves free-text assignments, a claim replaces them.
   * Only the claim path does this: release keeps even a mid-claim reassignment.
   * In a shared workspace a ticket
   * assigned to a member stays theirs while an agent works it, because `checkout_agent`
   * already says who holds it ("@VP · held by claude-ab12"). Overwriting the member with
   * the agent would lose whose work it is, and once released the ticket would read as
   * nobody's to the other member's pickup. A removed member's name is not kept: nobody
   * can act for them any more.
   */
  private assigneeOnClaim(current: string | null, agent: string): string {
    if (current === null || current.trim() === "") return agent;
    const member = this.members()?.memberNamed(current) ?? null;
    if (member) return member.removed ? agent : current;
    return this.getSetting("queue.preserveAssignee") === true ? current : agent;
  }

  /**
   * The exact assignee strings in this workspace that name another member — what
   * `IssueFilters.excludeAssignees` takes for "mine". Matched in JavaScript, because
   * member names fold case beyond ASCII and SQLite's `lower` does not.
   */
  otherMemberAssignees(lens: MemberLens): string[] {
    const rows = this.stmt("SELECT DISTINCT assignee FROM issues WHERE assignee IS NOT NULL").all() as Array<{
      assignee: string;
    }>;
    return rows.map((r) => r.assignee).filter((assignee) => lens.otherMember(assignee) !== null);
  }

  /**
   * Run one logical mutation: one transaction, one journal scope.
   *
   * Every public mutator on this class goes through here. Re-entrant, so a
   * mutator composing another joins the outer scope instead of splitting the
   * mutation across two transactions and two operations — the second of which
   * would be worse than a failure, because it converges wrongly rather than
   * loudly.
   */
  journaled<T>(fn: () => T): T {
    if (this.journal.inScope) return this.journal.run(fn);
    /**
     * A mutating command begins by writing down the end of any attempt this device opened
     * that the read-time rule now closes (`AttemptLedger.writeOrphanEnds`,
     * `design/execution-telemetry.md`): at the start of the command, in a scope of its own, so
     * a read never writes to the journal and a refused mutation does not take it back.
     */
    if (this.attempts().mayOweOrphanEnds()) this.journal.run(() => this.attempts().writeOrphanEnds());
    /**
     * Likewise the one-shot milestone re-derivation an upgrade owes — on a workspace that does
     * not synchronize. One that does runs it after a pull reaches the head (`sync.ts`): its own
     * members may be stale until then, however recently it last reached the head.
     */
    if (!this.synchronizes()) this.rederiveEveryMilestone();
    this.attempts().forgetResult();
    try {
      return this.journal.run(fn);
    } finally {
      /**
       * The machine's presence index is written after the workspace transaction commits,
       * outside the journal seam, and best effort (`telemetry/presence.ts`).
       */
      if (this.attempts().takeDirty()) refreshPresence(this.db);
    }
  }

  private ledger: AttemptLedger | null = null;

  /**
   * The attempts of this workspace (`telemetry/attempts.ts`): the side effects the mutators
   * below run, and the attempt a surface returns after one of them.
   */
  attempts(): AttemptLedger {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const store = this;
    this.ledger ??= new AttemptLedger({
      db: this.db,
      // Resolved on every use: a connection's journal is rebound when a sync arms it (`bindJournal`).
      get journal() {
        return store.journal;
      },
      estimateReading: (issueId, firstWorker, model, at) => {
        const timing = this.timingFor([issueId], at, { telemetry: false }).get(issueId);
        const plan = timing?.subtreePlan;
        const reading = { estimatedSeconds: plan?.estimatedSeconds ?? null, source: plan?.source ?? "none" };
        if (!firstWorker || timing?.childCount !== 0 || reading.source !== "own" || !reading.estimatedSeconds) return reading;
        // Freeze the same whole-task expectation as forecast --model, before any work
        // contributes. A timing-floor bound is never a point prediction.
        const row = this.requireRow(issueId);
        const duration = forecastDuration("exact", {
          identifier: row.identifier, title: row.title, status: row.status, estimateSeconds: reading.estimatedSeconds,
          dimensions: this.forecastKeyOf(row, new Map(), model?.trim() || null),
        }, this.forecastPopulation(at));
        return duration.state === "ratio" && duration.expected
          ? { ...reading, forecastSeconds: duration.expected.seconds }
          : reading;
      },
      claimOf: (issueId) => {
        const scopes = claimScopeResolver(this.db);
        return { scope: scopes.scopeOf(issueId), fencingToken: scopes.leaseOf(issueId)?.fencingToken ?? null };
      },
    });
    return this.ledger;
  }

  /** Resolve the run from the current take, never from the current directory. */
  hookTarget(ref: string, actor: string): HookTarget {
    const issue = this.getIssue(ref);
    const current = this.attemptSummary(issue.id).current;
    if (!actor || issue.checkoutAgent !== actor || current?.agent !== actor || current.state !== "running" || !this.isActiveStatus(issue.status)) {
      throw new StapleError("conflict", "No running worker attempt for this claim.");
    }
    const runs = this.runs().list({ actor }).filter(run => run.tickets.some(t => t.issueId === issue.id && t.outcome === null));
    const run = runs[0];
    const take = run?.tickets.find(t => t.issueId === issue.id && t.outcome === null);
    if (take && current.startedAt > take.takenAt) throw new StapleError("conflict", "The worker changed since this run took the ticket.");
    const db = databaseFile(this.db);
    const driver = run && db ? readDriver(db, run.id) : null;
    if (runs.length > 1 || (run && run.state !== "active") || (driver && driver.alive !== false)) {
      throw new StapleError("conflict", "The run is ambiguous, paused or controlled by a driver.");
    }
    return { issueId: issue.id, actor, attemptId: current.id, runId: run?.id ?? null };
  }

  /** `onlyIfMissing`: add nothing to an attempt that already names a session. */
  attachHookSession(target: HookTarget, session: { harness: string; sessionRef: string; model?: string; observedBinding?: string | null; onlyIfMissing?: boolean }): boolean {
    return this.journaled(() => {
      const live = this.hookTarget(target.issueId, target.actor);
      if (live.attemptId !== target.attemptId || live.runId !== target.runId) {
        throw new StapleError("conflict", "The claim or run changed. Verify the session again.");
      }
      return this.attempts().attachSession(live.issueId, live.attemptId, live.actor, session.harness, session.sessionRef, session.model, session.observedBinding, session.onlyIfMissing);
    });
  }

  /**
   * `staple attempt pause|resume|milestone|heartbeat|interrupt <ref>` and MCP `record_attempt_event`:
   * one store method for every surface. Returns the attempt as it now reads.
   */
  recordAttemptEvent(
    ref: string,
    event: string,
    actor: string,
    input: {
      reason?: string;
      label?: string;
      commentId?: string;
      document?: { key: string; revision: number };
      /** The lane to act in (`--role`), when the actor holds an attempt in each. */
      role?: string;
      /** The attempt to act on, by id: the other way to say which lane. */
      attemptId?: string;
    } = {},
  ): QualifiedAttempt & Partial<OverlapFeedback> {
    if (!actor?.trim()) throw new StapleError("validation", "An attempt event needs an actor: pass --agent, or set STAPLE_AGENT.");
    const result = this.journaled(() => {
      const row = this.requireTarget(ref);
      const attempt = this.attempts().record(row, event, actor, input);
      return qualifyAttempt(this.db, viewAttempt(this.db, attempt.id)!);
    });
    return event === "heartbeat" ? { ...result, ...overlapFeedback(this, ref) } : result;
  }

  /**
   * `staple attempt open <ref> --role orchestrator` and MCP `record_attempt_event` with
   * `event: "open"`: an orchestrator attempt on the issue being coordinated
   * (`design/timing-semantics.md`, "The orchestrator lane"). The only way an attempt gets
   * `role: orchestrator`, and an exception to "no caller writes an attempt directly". It
   * changes neither the issue's status nor its claim. Refused for any other role: a worker
   * attempt opens with a checkout or a status write, never by hand.
   */
  openOrchestratorAttempt(ref: string, actor: string, role: string | undefined, opts: AttemptOptions = {}): QualifiedAttempt {
    if (!actor?.trim()) throw new StapleError("validation", "An orchestrator attempt needs an actor: pass --agent, or set STAPLE_AGENT.");
    assertOrchestratorRole(role, "open");
    assertAttemptOptions(opts);
    if (opts.outcome !== undefined) throw new StapleError("validation", "--outcome goes on the write that clears a claim; an orchestrator attempt ends with staple attempt end.");
    return this.journaled(() => {
      const row = this.requireTarget(ref);
      const attempt = this.attempts().openOrchestrator(row, actor, opts);
      return qualifyAttempt(this.db, viewAttempt(this.db, attempt.id)!);
    });
  }

  /**
   * `staple attempt end <ref> --role orchestrator`: the actor's open orchestrator attempt on the
   * issue ends `yielded`, reason `coordination_ended` — a real end.
   */
  endOrchestratorAttempt(ref: string, actor: string, role: string | undefined, attemptId?: string): QualifiedAttempt {
    if (!actor?.trim()) throw new StapleError("validation", "Ending an orchestrator attempt needs an actor: pass --agent, or set STAPLE_AGENT.");
    assertOrchestratorRole(role, "end");
    return this.journaled(() => {
      const row = this.requireTarget(ref);
      const attempt = this.attempts().endOrchestrator(row, actor, attemptId);
      return qualifyAttempt(this.db, viewAttempt(this.db, attempt.id)!);
    });
  }

  /**
   * Rebuild attempts for work done before they were recorded, from the event log
   * (`telemetry/reconstruct.ts`). Idempotent: a second run rebuilds nothing.
   */
  reconstructAttemptHistory(): ReconstructReport {
    return this.journaled(() => reconstructAttempts(this.db, this.journal, this.journal.deviceIdentity()));
  }

  /**
   * The attempt read surfaces (`telemetry/read-attempts.ts`), one method each for the CLI, MCP
   * and HTTP alike. Pure reads: none of them journals anything, a stored orphan end included.
   *
   * `attemptSummary` is `attempts: {current, last, count}` on `show`/`get_task`.
   */
  attemptSummary(ref: string): AttemptSummary {
    return attemptSummary(this.db, this.requireRow(ref).id);
  }

  /**
   * `orchestration: {current, count}` on `show`/`get_task`, beside `attempts`
   * (`design/timing-semantics.md`, "The orchestrator lane"): the orchestrator lane of this
   * issue, read with that lane's own clauses — the newest effectively open orchestrator
   * attempt, and how many there are. A pure read.
   */
  orchestrationSummary(ref: string): { current: QualifiedAttempt | null; count: number } {
    const issueId = this.requireRow(ref).id;
    const views = viewsOfIssue(this.db, issueId).filter((view) => view.role === "orchestrator");
    const current = [...views].reverse().find((view) => view.state !== "ended") ?? null;
    return { current: current === null ? null : qualifyAttempts(this.db, issueId, [current])[0]!, count: views.length };
  }

  /** `staple attempts <ref>` / `list_attempts`: bounded, with coverage. */
  listAttempts(ref: string, page: PageRequest = {}): TelemetryPage<QualifiedAttempt> {
    return listAttempts(this.db, this.requireRow(ref).id, page);
  }

  /** `staple attempt <attempt-id>` / `get_attempt`: the attempt, its transitions, its chain and its burn. */
  getAttempt(attemptId: string, page: PageRequest = {}, home: string = stapleHome()): AttemptDetail {
    return attemptDetail(this.db, attemptId, { ...page, home, device: this.journal.deviceIdentity(), slug: this.slug });
  }

  /**
   * One attempt's transitions, oldest first, unbounded: what the progress view draws its
   * timeline from. A pure read; `getAttempt` pages the same rows and adds the burn.
   */
  attemptTransitions(attemptId: string): AttemptTransition[] {
    return transitionsOf(this.db, attemptId);
  }

  /** The issue as the attempt rules read it, from a row read before a mutation. */
  private factsOf(row: IssueRow): IssueFacts {
    return { exists: true, active: this.isActiveStatus(row.status), checkoutAgent: row.checkout_agent };
  }

  /**
   * The settings writers' historical name for {@link mutate}.
   *
   * It used to carry its own savepoint implementation, because `tx` was not
   * re-entrant and `applyStatusOps` composes ops — "add awaiting_approval, then
   * reorder" is one intention and must not half-apply, while each op also has to
   * work on its own from the CLI. `tx` nests now, so this is the same thing as
   * every other mutation and the duplicate implementation is gone.
   */
  private atomically<T>(fn: () => T): T {
    return this.journaled(fn);
  }

  /**
   * The revision the vocabulary is currently at.
   *
   * A single primary-key read of `meta.settings_revision`, and ABSENT means "0" —
   * which is why nothing writes the row until a setting actually changes, so a
   * freshly initialised workspace still has exactly the three `meta` keys
   * `characterize-layout.test.ts` pins.
   *
   * The row exists because the cache below has to survive a SECOND PROCESS. A
   * long-lived UI or MCP server holds one `WorkspaceStore` for hours; a CLI
   * `staple statuses add` runs in a different process against the same file.
   * Invalidating only on our own writes would leave that server serving a
   * vocabulary the operator has already changed — the exact failure that makes
   * caches worse than no cache.
   */
  private settingsRevision(): string {
    const row = this.stmt("SELECT value FROM meta WHERE key = 'settings_revision'").get() as
      | { value: string }
      | undefined;
    return row?.value ?? "0";
  }

  /** Bump the revision so every other connection's snapshot is stale. */
  private bumpSettingsRevision(): void {
    this.stmt(`INSERT INTO meta (key, value) VALUES ('settings_revision', '1')
         ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(meta.value AS INTEGER) + 1 AS TEXT)`)
      .run();
    this.settingsCache = null;
    this.scopeSettingsChecked = false;
  }

  /**
   * The configured vocabulary and everything derived from it, memoized.
   *
   * Rebuilt only when the revision moved. This is on the hot path — `issuesQuery`
   * needs the resolved-status list on every list call — so the steady state is
   * one indexed `meta` read and a map lookup.
   */
  private settings(): SettingsSnapshot {
    const cached = this.settingsCache;
    if (cached && this.scopeSettingsChecked) return cached;
    const revision = this.settingsRevision();
    if (this.readScopeDepth > 0) this.scopeSettingsChecked = true;
    const registryGeneration = settingRegistryGeneration();
    if (cached && cached.revision === revision && cached.registryGeneration === registryGeneration) return cached;

    const statuses = (
      this.stmt(`SELECT id, label, category, sort_order, is_builtin FROM workspace_statuses
            ORDER BY sort_order, id`)
        .all() as Array<{
        id: string;
        label: string;
        category: string;
        sort_order: number;
        is_builtin: number;
      }>
    ).map((row) => ({
      id: row.id,
      label: row.label,
      category: row.category as StatusCategory,
      sortOrder: row.sort_order,
      isBuiltin: row.is_builtin === 1,
    }));

    const kinds = (
      this.stmt(`SELECT id, label, sort_order, is_builtin FROM workspace_kinds ORDER BY sort_order, id`)
        .all() as Array<{ id: string; label: string; sort_order: number; is_builtin: number }>
    ).map((row) => ({
      id: row.id,
      label: row.label,
      sortOrder: row.sort_order,
      isBuiltin: row.is_builtin === 1,
    }));

    const byId = new Map(statuses.map((status) => [status.id, status]));
    const byCategory = new Map<StatusCategory, string[]>();
    for (const status of statuses) {
      const list = byCategory.get(status.category);
      if (list) list.push(status.id);
      else byCategory.set(status.category, [status.id]);
    }
    /**
     * Tiered by CATEGORY first, configured order second. That split is the whole
     * ordering contract: reordering statuses reorders the tree, but it can never
     * lift `done` above `in_progress`, because the tier is not configurable.
     */
    const inCategories = (categories: readonly StatusCategory[]): string[] =>
      categories.flatMap((category) => byCategory.get(category) ?? []);

    /**
     * Registered values, decoded through the registry. An unreadable row is held
     * with its refusal, which names the key, and every read of THAT key throws it;
     * reads of other keys and everything else the snapshot serves go on working.
     * Rows for keys with no definition are counted, not parsed.
     */
    const values = new Map<string, { value: unknown; version: number }>();
    const unreadable = new Map<string, StapleError>();
    const unknownSettingKeys: string[] = [];
    const stored = new Map(
      (
        this.stmt("SELECT key, value FROM meta WHERE key LIKE ? ORDER BY key")
          .all(`${WORKSPACE_SETTING_META_PREFIX}%`) as Array<{ key: string; value: string }>
      ).map((row) => [settingKeyFromMetaKey(row.key) ?? row.key, row.value]),
    );
    const where = `workspace ${this.slug}`;
    for (const definition of settingDefinitionsFor("workspace")) {
      const text = stored.get(definition.key);
      if (text === undefined) continue;
      try {
        const decoded = readStoredSetting(definition, text, where);
        values.set(definition.key, { value: decoded.value, version: decoded.version });
      } catch (error) {
        if (!(error instanceof StapleError)) throw error;
        unreadable.set(definition.key, error);
      }
      stored.delete(definition.key);
    }
    // The repository's prefix rides a setting key so older builds preserve it unread
    // (`cloud/repository-prefix.ts`); this one knows it, and it is not a workspace setting.
    stored.delete(REPOSITORY_PREFIX_SETTING);
    // So do the person's ignored plan files, one entity each (`plan-discovery-paths.ts`).
    for (const key of stored.keys()) if (!key.startsWith(IGNORED_FILE_SETTING_PREFIX)) unknownSettingKeys.push(key);

    const snapshot: SettingsSnapshot = {
      revision,
      statuses,
      kinds,
      values,
      unreadable,
      unknownSettingKeys,
      registryGeneration,
      byId,
      byCategory,
      listOrder: inCategories(LIST_CATEGORY_ORDER),
      openOrder: inCategories(LIST_CATEGORY_ORDER.filter((c) => !RESOLVED_CATEGORIES.includes(c))),
      resolved: inCategories(RESOLVED_CATEGORIES),
      active: byCategory.get("active") ?? [],
      review: byCategory.get("review") ?? [],
      workable: inCategories(WORKABLE_CATEGORIES),
      blocked: inCategories(["gated", "blocked"]),
      checkoutExpected: inCategories(CHECKOUT_EXPECTED_CATEGORY_ORDER),
      pickupOrder: inCategories(INBOX_PICKUP_CATEGORY_ORDER),
    };
    this.settingsCache = snapshot;
    return snapshot;
  }

  /** The workspace's statuses, in configured order. */
  getStatuses(): WorkspaceStatus[] {
    return this.settings().statuses.map((status) => ({ ...status }));
  }

  /** The workspace's kind vocabulary, in configured order. O1a reads this. */
  getKinds(): WorkspaceKind[] {
    return this.settings().kinds.map((kind) => ({ ...kind }));
  }

  /** The operator's stored glyph choices (R5a, STA-181), keyed by kind id. Empty until one is set. */
  private kindAppearanceMap(): KindAppearanceMap {
    return this.getSetting("kinds.appearance") as KindAppearanceMap;
  }

  /**
   * One kind's resolved appearance (R5a, STA-181): the stored record, the
   * built-in mark for a seeded id, or the generic mark. Total — an id this
   * workspace has not configured still gets an answer, with a title-cased label,
   * because a render path is the wrong place to discover a kind.
   */
  kindAppearance(id: string): KindAppearance {
    const kind = this.settings().kinds.find((row) => row.id === id) ?? { id, label: defaultLabel(id) };
    return resolveKindAppearance(kind, this.kindAppearanceMap()[id]);
  }

  /** `getKinds()` with each row's resolved appearance — what `kinds ls --json`, `list_kinds` and `/api/settings` serve. */
  getKindsWithAppearance(): KindWithAppearance[] {
    const stored = this.kindAppearanceMap();
    return this.settings().kinds.map((kind) => ({ ...kind, appearance: resolveKindAppearance(kind, stored[kind.id]) }));
  }

  /**
   * The configured kind ids in configured order — `KIND_RANK` for THIS
   * workspace, where the rank of a kind is simply its index (STA-124).
   *
   * The seed twin in `core/types.ts` is the static `KIND_RANK` map, which is
   * what a surface with no store (the browser) uses instead.
   */
  kindOrder(): string[] {
    return this.settings().kinds.map((kind) => kind.id);
  }

  /**
   * The kind a create with no `kind` writes.
   *
   * `DEFAULT_ISSUE_KIND` when the workspace still has it, and otherwise the
   * FIRST configured kind — because `removeKind` is allowed to delete `task`,
   * and a default pointing at a kind that no longer exists would write rows
   * that fail their own validation.
   *
   * Deliberately NOT "the first configured kind" unconditionally. That would
   * mean reordering the vocabulary silently changed what every new issue is:
   * move `epic` to the front to make it sort first on a board, and suddenly
   * every ticket anyone files is an epic. Ordering is a display decision and it
   * must not double as a semantic one.
   */
  defaultKind(): string {
    const kinds = this.settings().kinds;
    /**
     * `kinds.default` (R6a) is the operator's choice, and it is honoured only
     * while it names a configured kind: `removeKind` resets it in the same
     * transaction, so a stale value here means a hand-edited row, and the seed
     * rule below is the right answer for that rather than a refusal on create.
     */
    const chosen = this.getSetting("kinds.default") as string;
    if (kinds.some((kind) => kind.id === chosen)) return chosen;
    if (kinds.some((kind) => kind.id === DEFAULT_ISSUE_KIND)) return DEFAULT_ISSUE_KIND;
    const first = kinds[0]?.id;
    if (first === undefined) {
      throw new StapleError(
        "validation",
        `This workspace has no kinds configured, and an issue must declare one. ` +
          `Add one with: staple kinds add ${DEFAULT_ISSUE_KIND}`,
      );
    }
    return first;
  }

  /** The configured status ids in list rank; the tree/board group order. */
  statusOrder(): string[] {
    return [...this.settings().listOrder];
  }

  /** Configured open statuses in list rank — the per-workspace OPEN_STATUS_ORDER. */
  openStatusOrder(): string[] {
    return [...this.settings().openOrder];
  }

  /** Configured pickup order for the agent inbox: active, review, ready, unstarted. */
  inboxPickupOrder(): string[] {
    return [...this.settings().pickupOrder];
  }

  /** What a bare `checkout` claims from, in the order the refusal sentence names. */
  checkoutExpectedStatuses(): string[] {
    return [...this.settings().checkoutExpected];
  }

  /** The category of a configured status, or null when the id is not configured. */
  categoryOf(status: string): StatusCategory | null {
    return this.settings().byId.get(status)?.category ?? null;
  }

  /** Is this status one of the "finished" categories (done/cancelled)? */
  isResolvedStatus(status: string): boolean {
    const category = this.categoryOf(status);
    return category !== null && RESOLVED_CATEGORIES.includes(category);
  }

  isActiveStatus(status: string): boolean {
    return this.categoryOf(status) === "active";
  }

  /**
   * The status a code path that means a CATEGORY should actually write.
   *
   * The first configured status of that category — so `release` lands in whatever
   * the operator calls "ready" and the derivation's rung 4 lands in whatever they
   * call "blocked". Throws rather than guessing when the category is empty:
   * `removeStatus` refuses to empty a `REQUIRED_STATUS_CATEGORIES` member, so
   * reaching this is a bug or a hand-edited database, and either deserves a
   * sentence rather than a silent write to the wrong column.
   */
  primaryStatusFor(category: StatusCategory): string {
    const first = this.settings().byCategory.get(category)?.[0];
    if (first === undefined) {
      throw new StapleError(
        "validation",
        `This workspace has no status in the "${category}" category, and one is required here. ` +
          `Add one with: staple statuses add <id> --category ${category}`,
      );
    }
    return first;
  }

  /** Validate a status id against THIS workspace's configuration. */
  assertConfiguredStatus(value: string): void {
    if (this.settings().byId.has(value)) return;
    throw new StapleError(
      "validation",
      `Unknown status "${value}" in workspace ${this.slug}. Valid: ${this.settings().listOrder.join(", ")}`,
    );
  }

  /** Validate a kind id against THIS workspace's configuration. */
  assertConfiguredKind(value: string): void {
    if (this.settings().kinds.some((kind) => kind.id === value)) return;
    throw new StapleError(
      "validation",
      `Unknown kind "${value}" in workspace ${this.slug}. Valid: ${this.settings().kinds.map((k) => k.id).join(", ")}`,
    );
  }

  /** The same open-title check for previews and the transactional create guard. */
  openSibling(title: string, parentId: string | null = null) {
    return this.stmt(`SELECT identifier FROM issues WHERE normalized_title = ?
      AND status NOT IN ${this.resolvedSql()} AND ${visibleSql(this.db)} AND parent_id IS ?`)
      .get(normalizeTitle(title), parentId) as { identifier: string } | undefined;
  }

  /** `('done','cancelled')` for the seeded seven — configured ids otherwise. */
  resolvedSql(): string {
    return sqlIdList(this.settings().resolved);
  }

  /**
   * `CASE status WHEN … THEN n … ELSE n END` in list rank.
   *
   * Generated rather than written out, which is what makes "reorder the statuses
   * and the tree reorders" true. A status not in the table sorts last rather than
   * first: a row carrying an id nobody configured is a data problem, and burying
   * it is better than putting it at the top of everyone's inbox.
   */
  private statusRankSql(column = "status"): string {
    const order = this.settings().listOrder;
    const arms = order.map((id, index) => `WHEN '${id.replace(/'/g, "''")}' THEN ${index}`).join(" ");
    return `CASE ${column} ${arms} ELSE ${order.length} END`;
  }

  // ---------- workspace settings: writes ----------

  private requireStatusRow(id: string): WorkspaceStatus {
    const row = this.settings().byId.get(id);
    if (!row) {
      throw new StapleError(
        "not_found",
        `No status "${id}" in workspace ${this.slug}. Configured: ${this.settings().listOrder.join(", ")}`,
      );
    }
    return row;
  }

  private requireKindRow(id: string): WorkspaceKind {
    const row = this.settings().kinds.find((kind) => kind.id === id);
    if (!row) {
      throw new StapleError(
        "not_found",
        `No kind "${id}" in workspace ${this.slug}. Configured: ${this.settings().kinds.map((k) => k.id).join(", ")}`,
      );
    }
    return row;
  }

  /** How many issues currently carry this status. The remove guard's evidence. */
  statusUsageCount(id: string): number {
    const row = this.stmt("SELECT COUNT(*) AS n FROM issues WHERE status = ?").get(id) as
      | { n: number }
      | undefined;
    return row?.n ?? 0;
  }

  /** Counts of issues per status for a list of configured status ids, in one GROUP BY scan. */
  statusUsageCounts(ids: readonly string[]): Record<string, number> {
    const counts = new Map<string, number>();
    for (const row of this.stmt("SELECT status, COUNT(*) AS n FROM issues GROUP BY status").all() as Array<{
      status: string;
      n: number;
    }>) {
      counts.set(row.status, row.n);
    }
    return Object.fromEntries(ids.map((id) => [id, counts.get(id) ?? 0]));
  }

  /**
   * How many issues carry this kind — 0 until O1a (STA-124) adds `issues.kind`.
   *
   * The column probe is deliberate rather than a hardcoded 0: O1a lands on this
   * same branch right after O7a, and a counter that starts telling the truth the
   * moment the column exists is one fewer edit for it to remember.
   */
  kindUsageCount(id: string): number {
    const hasColumn = (
      this.stmt("SELECT name FROM pragma_table_info('issues')").all() as Array<{ name: string }>
    ).some((column) => column.name === "kind");
    if (!hasColumn) return 0;
    const row = this.stmt("SELECT COUNT(*) AS n FROM issues WHERE kind = ?").get(id) as
      | { n: number }
      | undefined;
    return row?.n ?? 0;
  }

  /** Counts of issues per kind for a list of configured kind ids, in one GROUP BY scan. */
  kindUsageCounts(ids: readonly string[]): Record<string, number> {
    const hasColumn = (
      this.stmt("SELECT name FROM pragma_table_info('issues')").all() as Array<{ name: string }>
    ).some((column) => column.name === "kind");
    if (!hasColumn) return Object.fromEntries(ids.map((id) => [id, 0]));
    const counts = new Map<string, number>();
    for (const row of this.stmt("SELECT kind, COUNT(*) AS n FROM issues GROUP BY kind").all() as Array<{
      kind: string;
      n: number;
    }>) {
      counts.set(row.kind, row.n);
    }
    return Object.fromEntries(ids.map((id) => [id, counts.get(id) ?? 0]));
  }

  /**
   * `sort_order` for a row inserted after `after` (or at the end when null).
   *
   * Rows are seeded ten apart precisely so this is an arithmetic mean rather than
   * a rewrite of the column. When the gap is exhausted the whole table is
   * renormalised, which is rare and cheap on a table this size.
   */
  private insertionOrder(rows: Array<{ id: string; sortOrder: number }>, after: string | null | undefined): number {
    if (rows.length === 0) return SORT_ORDER_STEP;
    if (after === undefined || after === null) {
      return rows[rows.length - 1]!.sortOrder + SORT_ORDER_STEP;
    }
    const index = rows.findIndex((row) => row.id === after);
    if (index === -1) {
      throw new StapleError("not_found", `Cannot place after "${after}": no such entry in workspace ${this.slug}`);
    }
    const previous = rows[index]!.sortOrder;
    const next = rows[index + 1]?.sortOrder;
    if (next === undefined) return previous + SORT_ORDER_STEP;
    if (next - previous > 1) return Math.floor((previous + next) / 2);
    return Number.NaN; // caller renormalises, then retries
  }

  private renormalize(table: "workspace_statuses" | "workspace_kinds"): void {
    const ids = (
      this.db.prepare(`SELECT id FROM ${table} ORDER BY sort_order, id`).all() as Array<{ id: string }>
    ).map((row) => row.id);
    const update = this.db.prepare(`UPDATE ${table} SET sort_order = ? WHERE id = ?`);
    ids.forEach((id, index) => update.run((index + 1) * SORT_ORDER_STEP, id));
  }

  addStatus(
    input: { id: string; label?: string; category: string; after?: string | null },
    actor?: string | null,
  ): WorkspaceStatus {
    const id = assertVocabularyId(input.id, "status");
    const category = input.category.trim().toLowerCase();
    assertStatusCategory(category);
    const label = (input.label ?? "").trim() || defaultLabel(id);
    return this.atomically(() => {
      if (this.settings().byId.has(id)) {
        throw new StapleError("duplicate", `Status "${id}" already exists in workspace ${this.slug}`);
      }
      let order = this.insertionOrder(this.settings().statuses, input.after);
      if (Number.isNaN(order)) {
        this.renormalize("workspace_statuses");
        this.settingsCache = null;
        order = this.insertionOrder(this.settings().statuses, input.after);
      }
      this.stmt(`INSERT INTO workspace_statuses (id, label, category, sort_order, is_builtin) VALUES (?, ?, ?, ?, 0)`)
        .run(id, label, category, order);
      this.bumpSettingsRevision();
      this.emitEvent({
        kind: "status_config_changed",
        actor: actor ?? null,
        payload: { action: "add", id, label, category },
      });
      this.journal.record({
        entity: "status",
        entityId: id,
        verb: "create",
        // Added here, never a built-in — even one removed and added back (`applyVocabulary`).
        payload: { id, label, category, isBuiltin: false },
        actor: actor ?? null,
      });
      this.journalPlacement("status", input.after, actor);
      return this.requireStatusRow(id);
    });
  }

  renameStatus(id: string, label: string, actor?: string | null): WorkspaceStatus {
    const next = label.trim();
    if (!next) throw new StapleError("validation", "Status label cannot be empty");
    return this.atomically(() => {
      const before = this.requireStatusRow(id);
      this.stmt("UPDATE workspace_statuses SET label = ? WHERE id = ?").run(next, id);
      this.bumpSettingsRevision();
      this.emitEvent({
        kind: "status_config_changed",
        actor: actor ?? null,
        payload: { action: "rename", id, from: before.label, to: next },
      });
      this.journal.record({
        entity: "status",
        entityId: id,
        verb: "update",
        payload: { label: next },
        actor: actor ?? null,
      });
      return this.requireStatusRow(id);
    });
  }

  /**
   * Move a status to a different category — i.e. give it different BEHAVIOUR.
   *
   * Included because "I called it `in_review` but it should behave as blocked" is
   * a real correction, and the alternative is remove-and-re-add, which forces a
   * migrate-to and rewrites every row twice.
   */
  recategorizeStatus(id: string, category: string, actor?: string | null): WorkspaceStatus {
    const next = category.trim().toLowerCase();
    assertStatusCategory(next);
    return this.atomically(() => {
      const before = this.requireStatusRow(id);
      if (before.category === next) return before;
      this.assertCategoryStaysPopulated(before, next);
      if (before.category === "cancelled") this.keepVoidedCancelled(id, id, actor);
      this.stmt("UPDATE workspace_statuses SET category = ? WHERE id = ?").run(next, id);
      this.bumpSettingsRevision();
      this.emitEvent({
        kind: "status_config_changed",
        actor: actor ?? null,
        payload: { action: "recategorize", id, from: before.category, to: next },
      });
      this.journal.record({
        entity: "status",
        entityId: id,
        verb: "update",
        payload: { category: next },
        actor: actor ?? null,
      });
      return this.requireStatusRow(id);
    });
  }

  /**
   * The one rule protecting the code paths that write a CATEGORY rather than an
   * id: `release` needs a `ready`, `checkout` needs an `active`, `done` needs a
   * `done`. Emptying one of those is not a preference, it is a workspace that
   * cannot complete a task.
   */
  private assertCategoryStaysPopulated(row: WorkspaceStatus, movingTo: StatusCategory | null): void {
    if (!REQUIRED_STATUS_CATEGORIES.includes(row.category)) return;
    if (movingTo === row.category) return;
    const remaining = (this.settings().byCategory.get(row.category) ?? []).filter((id) => id !== row.id);
    if (remaining.length > 0) return;
    throw new StapleError(
      "validation",
      `"${row.id}" is the only status in the "${row.category}" category, and staple writes into that ` +
        `category (checkout, release, done, cancel and the derived parent rungs all do). ` +
        `Add another "${row.category}" status first, then retry.`,
    );
  }

  /**
   * Set the whole order at once. `ids` must be a PERMUTATION of the configured
   * ids — a partial list is refused rather than interpreted, because "the ones
   * you left out go… somewhere" is the kind of guess that silently reorders a
   * board nobody touched.
   */
  reorderStatuses(ids: string[], actor?: string | null): WorkspaceStatus[] {
    return this.atomically(() => {
      const normalized = ids.map((id) => assertVocabularyId(id, "status"));
      this.assertPermutation(normalized, this.settings().statuses.map((s) => s.id), "status");
      const update = this.stmt("UPDATE workspace_statuses SET sort_order = ? WHERE id = ?");
      normalized.forEach((id, index) => update.run((index + 1) * SORT_ORDER_STEP, id));
      this.bumpSettingsRevision();
      this.emitEvent({
        kind: "status_config_changed",
        actor: actor ?? null,
        payload: { action: "reorder", order: normalized },
      });
      /**
       * `update` on the singleton `@order` entity, not `replace`.
       *
       * `replace` is not a generic "the whole value changed" verb. It is the
       * ordered-collection mechanism, it has a defined payload
       * (`{ entries, baseRevision }` / `{ milestoneId, members, baseRevision }`),
       * and it exists so that `rank` is never transported and the `UNIQUE` rank
       * constraints on `queue_entries` and `milestone_members` are structurally
       * unreachable. Neither of those constraints exists here, and this payload
       * carries no `baseRevision`, so this was never that verb —
       * `worker/src/envelope.ts` refuses it for exactly that reason.
       *
       * The vocabulary order IS one entity. "The order changed" is an update to
       * it, and an update payload already carries only what changed.
       */
      this.journal.record({
        entity: "status",
        entityId: VOCABULARY_ORDER_ID,
        verb: "update",
        payload: { order: normalized },
        actor: actor ?? null,
      });
      return this.getStatuses();
    });
  }

  private assertPermutation(given: string[], configured: string[], what: "status" | "kind"): void {
    const seen = new Set<string>();
    for (const id of given) {
      if (seen.has(id)) throw new StapleError("validation", `"${id}" appears twice in the new ${what} order`);
      seen.add(id);
    }
    const missing = configured.filter((id) => !seen.has(id));
    const unknown = given.filter((id) => !configured.includes(id));
    if (unknown.length > 0) {
      throw new StapleError("validation", `Unknown ${what}${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}`);
    }
    if (missing.length > 0) {
      throw new StapleError(
        "validation",
        `A reorder must list every ${what}. Missing: ${missing.join(", ")}. ` +
          `Send all ${configured.length} in the order you want.`,
      );
    }
  }

  /**
   * Remove a status. Two independent guards, and neither is a warning:
   *
   *  - rows still carry it -> `--migrate-to <status>` is REQUIRED, and every such
   *    row is moved in the same transaction. Without it the issues would keep an
   *    id with no configuration, which is the state every guard in this file
   *    would then have to have an opinion about.
   *  - it is the last member of a category the code writes into -> refused
   *    outright. See `assertCategoryStaysPopulated`.
   *
   * The migration is a bare status rewrite: no events per issue, no timestamps,
   * no derivation. It is a RENAME of a vocabulary entry from the rows' point of
   * view, not seven hundred status transitions, and logging it as transitions
   * would poison every interval the timing replay reconstructs.
   */
  removeStatus(id: string, opts: { migrateTo?: string | null } = {}, actor?: string | null): { migrated: number } {
    return this.atomically(() => {
      const row = this.requireStatusRow(id);
      this.assertCategoryStaysPopulated(row, null);
      const used = this.statusUsageCount(id);
      let migrated = 0;
      if (used > 0) {
        const target = opts.migrateTo?.trim();
        if (!target) {
          throw new StapleError(
            "conflict",
            `${used} issue${used === 1 ? "" : "s"} still ${used === 1 ? "has" : "have"} status "${id}". ` +
              `Pass --migrate-to <status> to move ${used === 1 ? "it" : "them"} first.`,
            { status: id, issues: used },
          );
        }
        if (target === id) {
          throw new StapleError("validation", "--migrate-to must name a different status");
        }
        this.requireStatusRow(target);
        migrated = (row.category === "cancelled" ? this.keepVoidedCancelled(id, target, actor) : 0) + this.migrateVocabularyRows("status", id, target, actor);
      }
      /**
       * Every removal names where its issues go, even one nothing here held: another device
       * may be moving an issue into it right now, and that issue goes where this removal says
       * (`vocabulary-targets.ts`).
       */
      const target = opts.migrateTo?.trim() || fallbackTarget(this.db, "status", id, row.category);
      this.stmt("DELETE FROM workspace_statuses WHERE id = ?").run(id);
      if (target) recordRemovalTarget(this.db, "status", id, target, true);
      this.bumpSettingsRevision();
      this.emitEvent({
        kind: "status_config_changed",
        actor: actor ?? null,
        payload: { action: "remove", id, migrateTo: opts.migrateTo ?? null, migrated },
      });
      this.journal.record({
        entity: "status",
        entityId: id,
        verb: "delete",
        payload: { migrateTo: target ?? null },
        actor: actor ?? null,
      });
      return { migrated };
    });
  }

  /**
   * An entry added `--after` another is placed there on every device, not only this one.
   *
   * A `create` says nothing about position — a receiver puts a status it has never seen at
   * the end, which is right for an entry added at the end and wrong for every other. So an
   * entry placed anywhere else also journals the whole order, as the `@order` update a
   * reorder sends; the receiver applies the create, then the order. An entry added at the
   * end sends no order: the end is where every receiver already puts it, and an order sent
   * for nothing would contest another device's concurrent, unrelated reorder.
   */
  private journalPlacement(entity: "status" | "kind", after: string | null | undefined, actor: string | null | undefined): void {
    if (after === undefined || after === null) return;
    this.settingsCache = null;
    const order = (entity === "status" ? this.settings().statuses : this.settings().kinds).map((row) => row.id);
    if (order[order.length - 1] !== undefined && order.indexOf(after) === order.length - 2) return;
    this.journal.record({
      entity,
      entityId: VOCABULARY_ORDER_ID,
      verb: "update",
      payload: { order },
      actor: actor ?? null,
    });
  }

  /**
   * Move every issue carrying a vocabulary entry being removed onto `target`.
   *
   * A bare column rewrite — no events, no status transitions, for the reason given on
   * `removeStatus` — but each moved issue IS journaled, as the one field that changed. The
   * applier on every other device deliberately does not re-run the migration from the
   * delete's `migrateTo` (a second authority over rows the origin decided about), so it
   * relies on these; before they were written, every other device kept those issues on a
   * status or kind that no longer existed there.
   */
  private migrateVocabularyRows(
    column: "status" | "kind",
    from: string,
    target: string,
    actor: string | null | undefined,
    where = "1",
  ): number {
    const ids = (
      this.db.prepare(`SELECT id FROM issues WHERE ${column} = ? AND ${where}`).all(from) as Array<{ id: string }>
    ).map((row) => row.id);
    const now = this.journal.mutationAt();
    const update = this.db.prepare(`UPDATE issues SET ${column} = ?, updated_at = ? WHERE id = ?`);
    for (const issueId of ids) {
      update.run(target, now, issueId);
      this.journal.record({
        entity: "issue",
        entityId: issueId,
        verb: "update",
        payload: { [column]: target, updatedAt: now },
        actor: actor ?? null,
      });
    }
    return ids.length;
  }

  /**
   * The voided tickets of a cancelled status that is going away stay in a cancelled one
   * ({@link voidedTarget}), whatever the rest move to: anywhere else they would read as open, and
   * a restore reads what they were from the void, never from here.
   */
  private keepVoidedCancelled(from: string, target: string, actor: string | null | undefined): number {
    return this.migrateVocabularyRows("status", from, voidedTarget(this.db, from, target), actor, `voided_at IS NOT NULL AND kind <> '${IDEA_KIND}'`);
  }

  addKind(input: { id: string; label?: string; after?: string | null }, actor?: string | null): WorkspaceKind {
    const id = assertVocabularyId(input.id, "kind");
    const label = (input.label ?? "").trim() || defaultLabel(id);
    return this.atomically(() => {
      if (this.settings().kinds.some((kind) => kind.id === id)) {
        throw new StapleError("duplicate", `Kind "${id}" already exists in workspace ${this.slug}`);
      }
      let order = this.insertionOrder(this.settings().kinds, input.after);
      if (Number.isNaN(order)) {
        this.renormalize("workspace_kinds");
        this.settingsCache = null;
        order = this.insertionOrder(this.settings().kinds, input.after);
      }
      // Setup can restore a missing kind while the horizons and their members remain.
      const report = id === IDEA_KIND || id === MILESTONE_KIND
        ? trackInstructionMoves(this, horizonInstructionRoots(this.db), actor ?? null)
        : null;
      this.stmt("INSERT INTO workspace_kinds (id, label, sort_order, is_builtin) VALUES (?, ?, ?, 0)")
        .run(id, label, order);
      this.bumpSettingsRevision();
      report?.();
      this.emitEvent({
        kind: "kind_config_changed",
        actor: actor ?? null,
        payload: { action: "add", id, label },
      });
      this.journal.record({
        entity: "kind",
        entityId: id,
        verb: "create",
        payload: { id, label, isBuiltin: false },
        actor: actor ?? null,
      });
      this.journalPlacement("kind", input.after, actor);
      return this.requireKindRow(id);
    });
  }

  renameKind(id: string, label: string, actor?: string | null): WorkspaceKind {
    const next = label.trim();
    if (!next) throw new StapleError("validation", "Kind label cannot be empty");
    return this.atomically(() => {
      const before = this.requireKindRow(id);
      this.stmt("UPDATE workspace_kinds SET label = ? WHERE id = ?").run(next, id);
      this.bumpSettingsRevision();
      this.emitEvent({
        kind: "kind_config_changed",
        actor: actor ?? null,
        payload: { action: "rename", id, from: before.label, to: next },
      });
      this.journal.record({
        entity: "kind",
        entityId: id,
        verb: "update",
        payload: { label: next },
        actor: actor ?? null,
      });
      return this.requireKindRow(id);
    });
  }

  reorderKinds(ids: string[], actor?: string | null): WorkspaceKind[] {
    return this.atomically(() => {
      const normalized = ids.map((id) => assertVocabularyId(id, "kind"));
      this.assertPermutation(normalized, this.settings().kinds.map((k) => k.id), "kind");
      const update = this.stmt("UPDATE workspace_kinds SET sort_order = ? WHERE id = ?");
      normalized.forEach((id, index) => update.run((index + 1) * SORT_ORDER_STEP, id));
      this.bumpSettingsRevision();
      this.emitEvent({
        kind: "kind_config_changed",
        actor: actor ?? null,
        payload: { action: "reorder", order: normalized },
      });
      // `update` on the singleton `@order` entity. Same reasoning as
      // `reorderStatuses` above: `replace` is the ordered-collection verb and
      // this is not an ordered collection with a transported rank.
      this.journal.record({
        entity: "kind",
        entityId: VOCABULARY_ORDER_ID,
        verb: "update",
        payload: { order: normalized },
        actor: actor ?? null,
      });
      return this.getKinds();
    });
  }

  /**
   * Same contract as `removeStatus`, minus the category guard — kinds have no
   * behaviour, so emptying the list is merely useless rather than incoherent.
   * The last kind is still protected: O1a's `issues.kind` is NOT NULL, so a
   * workspace with no kinds could not create an issue.
   */
  removeKind(id: string, opts: { migrateTo?: string | null } = {}, actor?: string | null): { migrated: number } {
    return this.atomically(() => {
      this.requireKindRow(id);
      /**
       * The bulk half of `assertRekindAllowed` (design/milestones.md): `--migrate-to`
       * re-kinds every milestone at once, so the same rule applies at once — an issue
       * that is not a milestone cannot own members, references, streams, checkpoint links or dates. Refused outright rather
       * than migrated, and the refusal names the milestones so the operator knows
       * which `staple milestone rm`/`set --target none` to run first.
       */
      if (id === IDEA_KIND || id === MILESTONE_KIND) {
        const records = this.stmt("SELECT identifier, title FROM issues WHERE kind = ? OR (kind = ? AND plan_rank IS NOT NULL) ORDER BY identifier").all(IDEA_KIND, MILESTONE_KIND) as Array<{ identifier: string; title: string }>;
        if (records.length) throw new StapleError("validation", `Cannot remove the ${id} kind while planning records ${records.map(r => `${r.title} (${displayRef(r)})`).join(", ")} still exist.`);
      }
      if (id === MILESTONE_KIND) {
        const owning = this.stmt(`SELECT i.identifier FROM issues i
               WHERE i.kind = ?
                 AND (EXISTS (SELECT 1 FROM milestone_members m WHERE m.milestone_id = i.id)
                   OR EXISTS (SELECT 1 FROM milestone_refs r WHERE r.milestone_id = i.id)
                   OR EXISTS (SELECT 1 FROM milestone_checkpoint_links c WHERE c.milestone_id = i.id)
                   OR EXISTS (SELECT 1 FROM milestone_streams s WHERE s.milestone_id = i.id)
                   OR EXISTS (SELECT 1 FROM milestone_meta t
                                WHERE t.issue_id = i.id
                                  AND (t.target_date IS NOT NULL OR t.start_date IS NOT NULL)))`)
          .all(id)
          .map((row) => (row as { identifier: string }).identifier);
        if (owning.length > 0) {
          throw new StapleError(
            "validation",
            `Cannot remove the milestone kind while ${owning.join(", ")} still ` +
              `${owning.length === 1 ? "has" : "have"} members, references, streams, checkpoint links or dates.`,
            { milestones: owning },
          );
        }
      }
      if (this.settings().kinds.length === 1) {
        throw new StapleError("validation", `"${id}" is the only kind left; a workspace needs at least one.`);
      }
      const used = this.kindUsageCount(id);
      let migrated = 0;
      if (used > 0) {
        const target = opts.migrateTo?.trim();
        if (!target) {
          throw new StapleError(
            "conflict",
            `${used} issue${used === 1 ? "" : "s"} still ${used === 1 ? "has" : "have"} kind "${id}". ` +
              `Pass --migrate-to <kind> to move ${used === 1 ? "it" : "them"} first.`,
            { kind: id, issues: used },
          );
        }
        if (target === id) throw new StapleError("validation", "--migrate-to must name a different kind");
        this.requireKindRow(target);
        migrated = this.migrateVocabularyRows("kind", id, target, actor);
      }
      // As `removeStatus`: the removal names where an issue moved into it elsewhere goes.
      const target = opts.migrateTo?.trim() || fallbackTarget(this.db, "kind", id, null);
      this.stmt("DELETE FROM workspace_kinds WHERE id = ?").run(id);
      if (target) recordRemovalTarget(this.db, "kind", id, target, true);
      this.bumpSettingsRevision();
      this.emitEvent({
        kind: "kind_config_changed",
        actor: actor ?? null,
        payload: { action: "remove", id, migrateTo: opts.migrateTo ?? null, migrated },
      });
      this.journal.record({
        entity: "kind",
        entityId: id,
        verb: "delete",
        payload: { migrateTo: target ?? null },
        actor: actor ?? null,
      });
      // A default that names a kind which no longer exists is not a setting, it
      // is a dangling pointer; clear it here so `defaultKind()` never has to guess.
      if (this.getSetting("kinds.default") === id) this.resetSetting("kinds.default", actor);
      // And its glyph entry, for the same reason: `kinds.appearance` may only name configured kinds.
      const appearance = this.kindAppearanceMap();
      if (id in appearance) {
        const rest = Object.fromEntries(Object.entries(appearance).filter(([kind]) => kind !== id));
        if (Object.keys(rest).length > 0) this.setSetting("kinds.appearance", rest, actor);
        else this.resetSetting("kinds.appearance", actor);
      }
      // And the flow it followed. The setting is a person's to change, but this one no longer names anything.
      const { [id]: followed, ...flowsByKind } = this.getSetting(FLOWS_BY_KIND) as Record<string, string>;
      if (followed !== undefined) writeFlowsByKind(this, flowsByKind, actor, { via: "kind_removed" });
      return { migrated };
    });
  }

  /**
   * Apply a batch of ops in ONE transaction, in the order given.
   *
   * The MCP write tools take a batch rather than one op per call because "add
   * `awaiting_approval` and put it after `in_review`" is one intention, and
   * splitting it across two round trips leaves a window where the board is
   * visibly wrong. Ordered, not set-based: `add` then `reorder` in the same
   * batch has to see the added row.
   */
  applyStatusOps(ops: readonly VocabularyOp[], actor?: string | null): WorkspaceStatus[] {
    return this.atomically(() => {
      for (const op of ops) {
        switch (op.op) {
          case "add":
            this.addStatus(
              { id: op.id, label: op.label, category: op.category ?? "", after: op.after },
              actor,
            );
            break;
          case "rename":
            this.renameStatus(op.id, op.label, actor);
            break;
          case "recategorize":
            this.recategorizeStatus(op.id, op.category, actor);
            break;
          case "reorder":
            this.reorderStatuses(op.ids, actor);
            break;
          case "remove":
            this.removeStatus(op.id, { migrateTo: op.migrateTo }, actor);
            break;
          default:
            throw new StapleError("validation", `Unknown status op "${(op as { op: string }).op}"`);
        }
      }
      return this.getStatuses();
    });
  }

  applyKindOps(ops: readonly VocabularyOp[], actor?: string | null): WorkspaceKind[] {
    return this.atomically(() => {
      for (const op of ops) {
        switch (op.op) {
          case "add":
            this.addKind({ id: op.id, label: op.label, after: op.after }, actor);
            break;
          case "rename":
            this.renameKind(op.id, op.label, actor);
            break;
          case "reorder":
            this.reorderKinds(op.ids, actor);
            break;
          case "remove":
            this.removeKind(op.id, { migrateTo: op.migrateTo }, actor);
            break;
          case "recategorize":
            throw new StapleError("validation", "Kinds have no category — only statuses do.");
          default:
            throw new StapleError("validation", `Unknown kind op "${(op as { op: string }).op}"`);
        }
      }
      return this.getKinds();
    });
  }

  // ---------- workspace settings: registered values (R6a, STA-176) ----------

  /**
   * The effective value of ONE registered workspace setting: the stored value
   * when there is one, the definition's default otherwise. Refuses a key the
   * registry does not know or one that is global — a global preference lives in
   * config.json and asking a workspace for it would be asking the wrong store.
   */
  getSetting(key: string): unknown {
    const definition = requireSettingDefinition(key, "workspace");
    return this.storedSetting(key)?.value ?? definition.default;
  }

  /**
   * ONE registered workspace setting with its provenance — the object every
   * surface answers for `get`, byte-identical to the matching entry of
   * `settingValues()`. Refuses an unknown or global key like `getSetting`.
   */
  settingValue(key: string): SettingValueView {
    const definition = requireSettingDefinition(key, "workspace");
    return workspaceSettingView(definition, this.storedSetting(key));
  }

  /** The decoded stored value of a registered key, or undefined; throws that key's refusal when its row is unreadable. */
  private storedSetting(key: string): { value: unknown; version: number } | undefined {
    const snapshot = this.settings();
    const refusal = snapshot.unreadable.get(key);
    if (refusal) throw refusal;
    return snapshot.values.get(key);
  }

  /** Every registered workspace setting with its provenance, in registry order. */
  /**
   * Every registered workspace setting with its provenance, in registry order. A key whose
   * stored row this build cannot read is left out (and listed by `unknownSettingKeys`), so one
   * such row never takes the whole listing, and the Settings screen with it, down.
   */
  settingValues(): SettingValueView[] {
    const snapshot = this.settings();
    return settingDefinitionsFor("workspace")
      .filter((definition) => !snapshot.unreadable.has(definition.key))
      .map((definition) => workspaceSettingView(definition, snapshot.values.get(definition.key)));
  }

  /**
   * `setting:*` rows this binary does not read: keys it has no definition for, and registered
   * keys whose row it cannot read (malformed, or written by a newer build). Reported, preserved,
   * never rewritten; an unreadable registered row can be reset.
   */
  unknownSettingKeys(): string[] {
    const snapshot = this.settings();
    return [...snapshot.unknownSettingKeys, ...snapshot.unreadable.keys()].sort();
  }

  // ---------- Labs: this workspace's experiments ----------

  /**
   * This workspace's `labs.<id>` values as the Labs evaluator reads them: from the settings
   * snapshot, so a gate costs what any setting read costs, and nothing inside a `readScope`.
   * A row this build cannot read answers `unreadable`, and the flag reads as off.
   */
  private labFlagReader(): FlagStoreReader {
    return {
      read: (id) => {
        const snapshot = this.settings();
        const key = labFlagKey(id);
        const refusal = snapshot.unreadable.get(key);
        if (refusal) return { state: "unreadable", reason: refusal.message };
        const stored = snapshot.values.get(key);
        return stored === undefined ? { state: "unset" } : { state: "set", value: stored.value as boolean };
      },
    };
  }

  /**
   * One experiment's state, its workspace flags read from this workspace. `sources` carries what
   * this store cannot know: this computer's flags, the environment, the running values. With
   * `detail`, the last local change and any open sync conflict too (one read each).
   */
  labFlagState(id: string, sources: Omit<FlagSources, "workspace"> & { detail?: boolean } = {}): FlagState {
    return this.readScope(() => flagState(id, this.labSources(sources)));
  }

  /**
   * Refuse with `feature_off` unless the experiment is on in this workspace (`labs-gates.ts`).
   * The gate every surface uses, and a write boundary's: read through the settings snapshot,
   * so it costs what a setting read costs.
   */
  assertLabFlag(id: string, sources: Omit<FlagSources, "workspace"> = {}): FlagState {
    return this.readScope(() => assertFlag(id, this.labSources(sources), { ws: this.slug }));
  }

  /** Every experiment's state, in registry order, as `labFlagState` reads each. */
  labFlagStates(sources: Omit<FlagSources, "workspace"> & { detail?: boolean } = {}): FlagState[] {
    return this.readScope(() => flagStates(this.labSources(sources)));
  }

  private labSources({ detail, ...sources }: Omit<FlagSources, "workspace"> & { detail?: boolean }): FlagSources {
    return {
      ...sources,
      workspace: this.labFlagReader(),
      ...(detail ? { provenance: this.labFlagProvenance(), conflicts: this.labFlagConflicts() } : {}),
    };
  }

  /**
   * Who last changed each setting under `prefix` here, and when: its newest `setting_changed`
   * event, but only while that event still explains what is stored. A change that arrived by sync,
   * or a conflict resolution, writes no event on this device, so the newest local one can describe
   * a value that has since been replaced; then nothing is reported rather than the wrong person.
   */
  settingChanges(prefix: string): Map<string, { by: string | null; at: string }> {
    const { values, unreadable } = this.settings();
    const out = new Map<string, { by: string | null; at: string }>();
    const decided = new Set<string>();
    const rows = this.stmt(`SELECT payload, actor, created_at FROM events
         WHERE kind = 'setting_changed' AND substr(json_extract(payload, '$.key'), 1, ?) = ?
         ORDER BY seq DESC`)
      .all(prefix.length, prefix) as Array<{ payload: string; actor: string | null; created_at: string }>;
    for (const row of rows) {
      const { key, action, to } = JSON.parse(row.payload) as { key: string; action?: string; to?: unknown };
      if (decided.has(key)) continue;
      decided.add(key);
      // A row this build cannot read was written by nobody it can name: no event explains it.
      if (unreadable.has(key)) continue;
      const stored = values.get(key);
      const explains = action === "reset" ? stored === undefined : stored !== undefined && canonicalJson(to) === canonicalJson(stored.value);
      if (explains) out.set(key, { by: row.actor, at: row.created_at });
    }
    return out;
  }

  private labFlagProvenance(): Map<string, FlagProvenance> {
    return new Map([...this.settingChanges(LAB_KEY_PREFIX)].flatMap(([key, change]) => {
      const id = labFlagIdFromKey(key);
      return id === null ? [] : [[id, change] as const];
    }));
  }

  /**
   * Refuse turning an experiment on while a flag it requires is not on in this workspace. Read
   * from the workspace's own values only, never this process's `STAPLE_LABS`: a requirement
   * forced on here is still off for every other member, who would get a paused flag.
   */
  private assertLabRequirementsOn(key: string): void {
    const id = labFlagIdFromKey(key);
    const flag = id === null ? undefined : labFlag(id);
    if (!flag || flag.requires.length === 0) return;
    // Already stored on (and paused): writing it again changes nothing a requirement guards.
    if (this.settings().values.get(key)?.value === true) return;
    const states = new Map(this.labFlagStates({ env: new Map() }).map((state) => [state.id, state]));
    const missing = flag.requires.filter((required) => !states.get(required)?.effective);
    if (missing.length === 0) return;
    /**
     * What to turn on: a requirement that is itself off, or, for one that is on and paused, the
     * requirements below it that are off. Turning a paused one on again would change nothing.
     */
    const rootsOf = (required: string): string[] =>
      states.get(required)?.paused ? (labFlag(required)?.requires ?? []).filter((next) => !states.get(next)?.effective).flatMap(rootsOf) : [required];
    const title = (required: string) => labFlag(required)?.title ?? required;
    const list = (ids: readonly string[]) => ids.map(title).join(" and ");
    const turnOn = [...new Set(missing.flatMap(rootsOf))];
    const needs = missing
      .map((required) => {
        if (!states.get(required)?.paused) return title(required);
        const off = [...new Set(rootsOf(required))];
        return `${title(required)}, which is paused while ${list(off)} ${off.length === 1 ? "is" : "are"} off`;
      })
      .join(" and ");
    const what = turnOn.every((root) => missing.includes(root)) ? (turnOn.length === 1 ? "it" : "them") : list(turnOn);
    throw new StapleError(
      "validation",
      `${flag.title} needs ${needs}: turn ${what} on in this workspace first.`,
      { key, flag: flag.id, ws: this.slug, requires: turnOn },
    );
  }

  /** Open sync conflicts on `labs.<id>` settings. Until one is resolved the flag reads as this device's value. */
  private labFlagConflicts(): Map<string, FlagConflict> {
    const decode = (raw: string | null): unknown => {
      if (raw === null) return null;
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return raw;
      }
    };
    const out = new Map<string, FlagConflict>();
    const rows = this.stmt(`SELECT id, entity_id, local_value, remote_value, remote_at, detected_at FROM sync_conflicts
         WHERE resolved_at IS NULL AND entity = 'setting' AND field = 'value' AND entity_id LIKE '${LAB_KEY_PREFIX}%'
         ORDER BY detected_at, id`)
      .all() as Array<{ id: string; entity_id: string; local_value: string | null; remote_value: string | null; remote_at: string | null; detected_at: string }>;
    for (const row of rows) {
      const id = labFlagIdFromKey(row.entity_id);
      if (id !== null && !out.has(id)) {
        out.set(id, { id: row.id, local: decode(row.local_value), remote: decode(row.remote_value), remoteAt: row.remote_at, detectedAt: row.detected_at });
      }
    }
    return out;
  }

  private intakeMapping(key: string) {
    return key === MAPPING_SETTING || key === LEGACY_MAPPING_SETTING ? storedMapping(this).map(targetKey) : [];
  }

  private retireRemovedSources(previous: string[]) {
    if (previous.length === 0) return;
    const remaining = new Set(storedMapping(this).map(targetKey));
    const records = new InboxRecords(this);
    for (const key of previous) if (!remaining.has(key)) records.retire(key);
  }

  /**
   * Persist a registered workspace value. The WRITE boundary: the registry
   * validates the shape, and the store adds the rules only it can check —
   * `kinds.default` must name a configured kind, a `personOnly` setting needs a
   * person's decision, and an experiment is not turned on while a flag it requires
   * is off. Bumps the settings revision so every other connection's snapshot is
   * stale, and logs actor, previous and new value as a `setting_changed` event.
   */
  setSetting(key: string, value: unknown, actor?: string | null, person?: PersonDecision | null): SettingValueView {
    const definition = requireSettingDefinition(key, "workspace");
    if (definition.personOnly && !person) throw personOnlyRefusal(key, this.slug);
    const next = validateSettingValue(definition, value, `workspace ${this.slug}`);
    if (key === "kinds.default") this.assertConfiguredKind(next as string);
    // Same rule for the glyph map: an entry for a kind that does not exist is a dangling pointer.
    if (key === "kinds.appearance") for (const id of Object.keys(next as KindAppearanceMap)) this.assertConfiguredKind(id);
    assertFlowPointers(this, key, next);
    if (key === FLOWS_FLOOR) assertFloor(this, next as GateFloor);
    return this.atomically(() => {
      if (next === true) this.assertLabRequirementsOn(key);
      const from = this.getSetting(key);
      const mapped = this.intakeMapping(key);
      this.stmt(`INSERT INTO meta (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
        .run(settingMetaKey(key), encodeStoredSetting(definition, next));
      this.bumpSettingsRevision();
      this.retireRemovedSources(mapped);
      this.emitEvent({
        kind: "setting_changed",
        actor: actor ?? null,
        payload: { action: "set", key, from, to: next },
      });
      /**
       * `create` when the setting's last word here was a reset: after a delete, only a
       * create brings an entity back, on this device and in the service's fold alike
       * (`cloud/apply.ts`, `worker/src/fold.ts`). Sent as an `update`, a setting reset and
       * then set again stayed reset on every device that hydrated from the snapshot.
       */
      this.journal.record({
        entity: "setting",
        entityId: key,
        verb: this.journal.isTombstoned("setting", key) ? "create" : "update",
        payload: { value: next },
        actor: actor ?? null,
      });
      return workspaceSettingView(definition, { value: next });
    });
  }

  /**
   * The plan files the person ignored, in one statement. Each is its own `setting`
   * entity keyed by its path (`plan-discovery-paths.ts`), applied and hydrated as any setting is;
   * a row this build cannot read is passed over.
   */
  ignoredPlanFiles(): IgnoredPlanFile[] {
    const out: IgnoredPlanFile[] = [];
    for (const row of this.stmt("SELECT value FROM meta WHERE key >= ? AND key < ? ORDER BY key")
      .all(settingMetaKey(IGNORED_FILE_SETTING_PREFIX), settingMetaKey(`${IGNORED_FILE_SETTING_PREFIX.slice(0, -1)};`)) as Array<{ value: string }>) {
      try {
        const value = (JSON.parse(row.value) as { value?: unknown }).value;
        if (isIgnoredPlanFile(value)) out.push({ path: value.path, hash: value.hash });
      } catch {
        /* passed over */
      }
    }
    return out;
  }

  /**
   * Ignore one plan file as it stands (`ignored`), or end that ignore: the entity keyed by its path
   * and hash is set, or deleted with a tombstone. A create when its last word here was a delete, as
   * `setSetting` does, so an ignore ended and set again lands on every device. Writes nothing when
   * it would change nothing.
   */
  setIgnoredPlanFile(entry: IgnoredPlanFile, ignored: boolean, actor: string | null): void {
    const key = ignoredFileKey(entry);
    const metaKey = settingMetaKey(key);
    this.atomically(() => {
      const row = this.stmt("SELECT value FROM meta WHERE key = ?").get(metaKey) as { value: string } | undefined;
      if (!ignored) {
        if (row === undefined) return;
        this.stmt("DELETE FROM meta WHERE key = ?").run(metaKey);
        this.journal.record({ entity: "setting", entityId: key, verb: "delete", payload: {}, actor });
        return;
      }
      const value = { path: normalizeDiscoveryPath(entry.path), hash: entry.hash };
      const encoded = JSON.stringify({ v: 1, value });
      if (row?.value === encoded) return;
      this.stmt("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(metaKey, encoded);
      this.journal.record({ entity: "setting", entityId: key, verb: row === undefined && this.journal.isTombstoned("setting", key) ? "create" : "update", payload: { value }, actor });
    });
  }

  /**
   * Clear a stored value so the definition's default applies again. A no-op when nothing is
   * stored. A `personOnly` setting needs a person's decision here too, stored or not.
   */
  resetSetting(key: string, actor?: string | null, person?: PersonDecision | null): SettingValueView {
    const definition = requireSettingDefinition(key, "workspace");
    if (definition.personOnly && !person) throw personOnlyRefusal(key, this.slug);
    return this.atomically(() => {
      const snapshot = this.settings();
      const stored = snapshot.values.get(key);
      // An unreadable row can be reset: deleting it is the one repair this build can make.
      if (stored || snapshot.unreadable.has(key)) {
        const mapped = this.intakeMapping(key);
        this.stmt("DELETE FROM meta WHERE key = ?").run(settingMetaKey(key));
        this.bumpSettingsRevision();
        this.retireRemovedSources(mapped);
        this.emitEvent({
          kind: "setting_changed",
          actor: actor ?? null,
          payload: { action: "reset", key, from: stored?.value ?? null, to: definition.default },
        });
        this.journal.record({
          entity: "setting",
          entityId: key,
          verb: "delete",
          payload: {},
          actor: actor ?? null,
        });
      }
      return workspaceSettingView(definition, undefined);
    });
  }

  /**
   * Apply a batch of setting ops in ONE transaction, in order — the `target: "settings"` twin of
   * `applyStatusOps`. `person` is the decision every op in the batch carries.
   */
  applySettingOps(ops: readonly SettingOp[], actor?: string | null, person?: PersonDecision | null): SettingValueView[] {
    return this.atomically(() => {
      for (const op of ops) {
        switch (op.op) {
          case "set":
            this.setSetting(op.key, op.value, actor, person);
            break;
          case "reset":
            this.resetSetting(op.key, actor, person);
            break;
          case "expect":
            if (canonicalJson(this.getSetting(op.key)) !== canonicalJson(op.value)) {
              throw new StapleError("conflict", `"${op.key}" changed since it was read; read it again and make the change on the current value`, { key: op.key });
            }
            break;
          default:
            throw new StapleError("validation", `Unknown setting op "${(op as { op: string }).op}"`);
        }
      }
      return this.settingValues();
    });
  }

  // ---------- lookup ----------

  /** Resolve a reference — uuid, identifier (WS-12), or bare number — to a row. */
  private findRow(ref: string): IssueRow | undefined {
    const row = this.lookupRow(ref);
    if (row) this.noteIfRenumbered(ref, row);
    return row;
  }

  /**
   * The identifier this caller used, if an issue moved off it here: the move, the issue that
   * moved, and whether the identifier now names another issue (`identifier-moves.ts`).
   */
  private renumberedFrom(ref: string, resolved: IssueRow): { identifier: string; issueId: string; at: string } | null {
    for (const identifier of this.spellingsOf(ref, resolved)) {
      const move = formerMove(this.db, identifier);
      if (move !== null) return { identifier, ...move };
    }
    return null;
  }

  /** The identifiers a reference spells, when it is not the resolved issue's id. */
  private spellingsOf(ref: string, resolved: IssueRow): string[] {
    const trimmed = ref.trim();
    if (trimmed === resolved.id) return [];
    const parsed = parseIdentifier(trimmed) ?? parseIdentifier(`${this.prefix}-${trimmed}`);
    // An idea number in any spelling, `I-12` included (`idea-numbers.ts`).
    const idea = canonicalIdeaRef(trimmed, this.prefix);
    return [...new Set([trimmed.toUpperCase(), ...(parsed ? [`${parsed.prefix}-${parsed.number}`] : []), ...(idea ? [idea] : [])])];
  }

  /**
   * Leave the caller a notice when the identifier it used was renumbered here — or when a
   * restore removed the issue that held it (`recordRemovedHolder`), and the identifier now
   * names another issue. Either way the caller may have meant the issue that left it, and a
   * read or a write that goes through says so.
   */
  private noteIfRenumbered(ref: string, resolved: IssueRow): void {
    const moved = this.renumberedFrom(ref, resolved);
    if (moved !== null) {
      const now = this.stmt("SELECT identifier FROM issues WHERE id = ?").get(moved.issueId) as { identifier: string } | undefined;
      if (now && now.identifier !== moved.identifier) {
        noteRenumber({
          identifier: moved.identifier,
          renumberedAt: moved.at,
          issueId: moved.issueId,
          nowIdentifier: now.identifier,
          nowNamesAnother: moved.issueId !== resolved.id,
        });
      }
    }
    const exists = this.stmt("SELECT 1 AS hit FROM issues WHERE id = ?");
    for (const identifier of this.spellingsOf(ref, resolved)) {
      for (const holder of formerHolders(this.db, identifier)) {
        if (holder.removed === undefined || holder.issueId === resolved.id || exists.get(holder.issueId) !== undefined) continue;
        noteRenumber({
          identifier,
          renumberedAt: holder.at,
          issueId: holder.issueId,
          nowIdentifier: null,
          nowNamesAnother: true,
          removedByRestore: { title: holder.removed.title },
          nowNames: { id: resolved.id, identifier: resolved.identifier, title: resolved.title },
        });
      }
    }
  }

  /**
   * A write's target — refused when the number it was named by is one an issue on this
   * device has left, and the caller may well mean that issue rather than what the number
   * names now.
   *
   * Sync renumbers an issue two devices numbered alike (`cloud/claims.ts`), a decision
   * elsewhere moves one, a resolution swaps two; the number then names another issue, or
   * nothing. Whoever learned the number before — an agent between `checkout` and `done`, a
   * handoff, a script — and writes through it after would write to the wrong issue. Who is
   * writing proves nothing: the actor is `--agent`, `$STAPLE_AGENT` or `$USER`, and the
   * step that learned the number and the step that writes need not agree. What the issues
   * that left it say about themselves does. EVERY issue that has left the number on this
   * device counts (`formerHolders`) — this device's own, and any other that passed through
   * and moved on; remembering only the last let a write by a number this device's issue left
   * land on one that held it after — and the write is refused when any of them other than the
   * issue it resolves to:
   *
   *   - is checked out, by any agent, or leased by this device — somebody is working on it by
   *     some name, and that name may be this one; or
   *   - left the number within {@link RENUMBER_GUARD_MS} — anything that learned the number
   *     yesterday may still be using it.
   *
   * Refused, it names every such issue and the one the number resolves to, and nothing is
   * written. It goes through when the caller names the issue by id — which no renumber
   * changes — or acknowledges the move (`--ack-renumber`, `acknowledgeRenumber`); then the
   * number means what it resolves to now, with the notice every read of it leaves
   * (`noteIfRenumbered`). Outside the window, with nothing held, that is also what happens
   * without asking.
   *
   * A voided record is refused first, whatever the caller, whatever `labs.retraction` says and
   * whatever its status reads: only a restore writes to it (`voided`, `void-store.ts`), and the
   * writes that take a leftover row for it off a list somebody ordered.
   */
  private requireTarget(ref: string, options: { voided?: boolean } = {}): IssueRow {
    const row = this.requireRow(ref);
    if (options.voided !== true) this.assertNotVoided(row);
    if (row.kind === IDEA_KIND) this.plan().assertEnabled();
    else if (this.isHorizon(row.id) && !this.planningOn()) {
      // Hidden while planning is not set up, a horizon its plan holds open says why: its ideas are hidden too.
      const held = this.plan().holdOf(row.id);
      if (held === 0) this.plan().assertEnabled();
      const ideas = held === 1 ? "idea that has not shipped, shown once planning is set up" : "ideas that have not shipped, shown once planning is set up";
      throw new StapleError("validation", `${PLAN_KINDS_MISSING_MESSAGE} ${displayRef(row)} is held by ${held} scheduled ${ideas}.`, {
        kinds: [IDEA_KIND, MILESTONE_KIND],
        heldByPlan: held,
      });
    }
    if (renumbersAcknowledged()) return row;
    const trimmed = ref.trim();
    if (trimmed === row.id) return row;
    const parsed = parseIdentifier(trimmed) ?? parseIdentifier(`${this.prefix}-${trimmed}`);
    const ideaSpelling = canonicalIdeaRef(trimmed, this.prefix);
    const spellings = [...new Set([trimmed.toUpperCase(), ...(parsed ? [`${parsed.prefix}-${parsed.number}`] : []), ...(ideaSpelling ? [ideaSpelling] : [])])];
    const hot = guardedFormerHolders(this.db, spellings, row.id, resolveDeviceId());
    if (hot.length === 0) return row;
    const number = hot[0]!.number;
    const held = row.identifier === number;
    const others = hot.map((entry) =>
      entry.removed
        ? `"${entry.issue.title}" (${entry.issue.id}), is gone — ${entry.reasons.join(", ")}`
        : `"${entry.issue.title}", is now ${entry.issue.identifier} (${entry.issue.id}) — ${entry.reasons.join(", and ")}`,
    );
    throw new StapleError(
      "conflict",
      `${number} ${hot[0]!.removed ? "lost its issue to a restore" : "was renumbered"} here at ${hot[0]!.at}. The issue that held it, ${others.join("; and another that held it, ")}. ` +
        `${number} now ${held ? "names" : "names nothing, and its last move leads to"} "${row.title}" (${row.id}). ` +
        `Nothing was written, because you may mean ${hot.length === 1 ? "the first" : "one of the others"}. ` +
        `Name the issue by its id, or pass --ack-renumber (MCP: acknowledgeRenumber) to write to ${number} as it is now.`,
      {
        renumbered: {
          from: number,
          at: hot[0]!.at,
          movedIssue: { id: hot[0]!.issue.id, identifier: hot[0]!.issue.identifier, title: hot[0]!.issue.title },
          formerHolders: hot.map((entry) => ({
            id: entry.issue.id,
            identifier: entry.removed ? null : entry.issue.identifier,
            title: entry.issue.title,
            leftAt: entry.at,
            reasons: entry.reasons,
            ...(entry.removed ? { removedByRestore: true } : {}),
          })),
          nowNames: { id: row.id, identifier: row.identifier, title: row.title },
          reasons: hot[0]!.reasons,
        },
      },
    );
  }

  /**
   * The issue a write by another store names — {@link requireTarget}'s refusal included — for
   * the milestone, plan and project stores, whose writes take an issue reference too.
   */
  writeTarget(ref: string, options: { voided?: boolean } = {}): Issue {
    return this.toIssue(this.requireTarget(ref, options));
  }

  /** Refuse a write to a voided record, saying who voided it, why, and what brings it back. */
  private assertNotVoided(row: IssueRow): void {
    if (!row.voided_at) return;
    const root = row.void_root && row.void_root !== row.id ? this.lookupRow(row.void_root) : undefined;
    const back = root ?? row;
    const undone = this.scaffoldUndone(row.id);
    throw new StapleError(
      "validation",
      `${row.identifier} "${row.title}" was voided by ${row.voided_by ?? "somebody"} on ${row.voided_at.slice(0, 10)}${root ? ` with ${root.identifier}` : ""}: ${row.void_reason ?? "no reason recorded"}. ` +
        `It should never have existed, so nothing is written to it. Stop any work on it. ` +
        (undone !== null ? `Its scaffold was undone: scaffolding ${undone} again makes the task afresh.` : `Only a person brings it back: staple void restore ${back.identifier} --person.`),
      { voided: { identifier: row.identifier, at: row.voided_at, by: row.voided_by ?? null, reason: row.void_reason ?? null, root: back.identifier } },
    );
  }

  /**
   * The idea to scaffold again when the scaffold that made this voided ticket was undone, by the
   * number it goes by now; null when a restore brings the ticket back.
   */
  scaffoldUndone(id: string): string | null {
    const row = this.stmt("SELECT id, parent_id, origin_kind, origin_id, void_root, voided_at FROM issues WHERE id = ?").get(id) as (Pick<IssueRow, "id" | "parent_id" | "origin_kind" | "origin_id"> & { void_root: string | null; voided_at: string | null }) | undefined;
    const from = row?.voided_at ? undoneScaffoldOf(this.db, row) : null;
    return from === null ? null : (from.identifier ?? from.ideaNumber ?? `the idea "${from.title}"`);
  }

  /** The issue a write names that never goes through a renumber guard of its own (a branch, a link): refused when voided. */
  liveTarget(ref: string): Issue {
    const row = this.requireRow(ref);
    this.assertNotVoided(row);
    return this.toIssue(row);
  }

  /**
   * The issue that moved off the identifier `ref` names here, when `ref` now resolves to a
   * different one — for a caller that holds something of its own on the issue that moved (a
   * lease, `cloud/lease.ts`) and must not act on the new holder by the old number.
   */
  movedOff(ref: string): { identifier: string; issueId: string; nowIdentifier: string; at: string } | null {
    const row = this.lookupRow(ref);
    if (!row) return null;
    const moved = this.renumberedFrom(ref, row);
    if (moved === null || moved.issueId === row.id) return null;
    const now = this.stmt("SELECT identifier FROM issues WHERE id = ?").get(moved.issueId) as { identifier: string } | undefined;
    return now ? { ...moved, nowIdentifier: now.identifier } : null;
  }

  /**
   * Every column a status move writes, as the row it left holds them — what a gate, an
   * approval, a send-back or a checkout journals, rather than a hand-picked few: journaled
   * as `{ status, gateState, … }`, `status_version`, `updated_at` and the gate's times changed
   * on the device that moved it only. `oneSpelling` in the journal gives the field names.
   */
  private movedColumns(row: IssueRow): Record<string, unknown> {
    return {
      status: row.status,
      status_version: row.status_version,
      updated_at: row.updated_at,
      started_at: row.started_at,
      completed_at: row.completed_at,
      cancelled_at: row.cancelled_at,
      blocked_transition_at: row.blocked_transition_at,
      unblock_owner: row.unblock_owner,
      unblock_action: row.unblock_action,
      checkout_agent: row.checkout_agent,
      checkout_at: row.checkout_at,
      gate_state: row.gate_state,
      gate_owner: row.gate_owner,
      gate_requested_by: row.gate_requested_by,
      gate_requested_at: row.gate_requested_at,
      gate_resolved_by: row.gate_resolved_by,
      gate_resolved_at: row.gate_resolved_at,
      gate_released: row.gate_released === 1,
    };
  }

  private lookupRow(ref: string): IssueRow | undefined {
    const trimmed = ref.trim();
    const byId = this.stmt("SELECT * FROM issues WHERE id = ?").get(trimmed) as
      | IssueRow
      | undefined;
    if (byId) return byId;
    /**
     * The identifier exactly as stored, before any parsing. Sync gives an incoming issue
     * a provisional `STA-5+1` when two devices minted `STA-5`, and a `+` is not in the
     * `PREFIX-N` grammar — so without this an issue could be shown in `ls` and then not
     * be found by the identifier `ls` printed.
     */
    const exact = this.stmt("SELECT * FROM issues WHERE identifier = ?").get(trimmed.toUpperCase()) as
      | IssueRow
      | undefined;
    if (exact) return exact;
    const parsed = parseIdentifier(trimmed) ?? parseIdentifier(`${this.prefix}-${trimmed}`);
    const ideaRef = canonicalIdeaRef(trimmed, this.prefix);
    const canonical = parsed ? `${parsed.prefix}-${parsed.number}` : ideaRef;
    // `I-5` parses as a ticket of a workspace prefixed `I` too; that one is asked first.
    for (const spelling of new Set([canonical, ideaRef])) {
      if (spelling === null) continue;
      const row = this.stmt("SELECT * FROM issues WHERE identifier = ?").get(spelling) as unknown as
        | IssueRow
        | undefined;
      if (row) return row;
    }
    /**
     * The number a promoted idea kept (`idea-numbers.ts`): a record that went on to become an
     * epic answers to the idea number it had, on every device, before any alias is asked.
     */
    if (ideaRef !== null) {
      const kept = this.stmt("SELECT * FROM issues WHERE plan_idea_number = ? ORDER BY created_at, id LIMIT 1").get(ideaRef) as unknown as
        | IssueRow
        | undefined;
      if (kept) return kept;
    }
    /**
     * And the ticket number a ticket converted into an idea kept (migration 028): the idea answers
     * to it on every device, the one that converted it and one that received the conversion by
     * sync or hydrated after it, while no live issue holds the number.
     */
    if (parsed !== null) {
      const kept = this.stmt("SELECT * FROM issues WHERE plan_ticket_number = ? ORDER BY created_at, id LIMIT 1").get(`${parsed.prefix}-${parsed.number}`) as unknown as
        | IssueRow
        | undefined;
      if (kept) return kept;
    }
    /**
     * An identifier this issue used to carry, before sync or a conflict resolution moved
     * it — only when no issue carries it now (`identifier-moves.ts`). Without this, the
     * `TST-2+1` somebody copied into a handoff stopped naming anything the moment the
     * issue was given its settled number.
     */
    const aliased =
      aliasedIssueId(this.db, trimmed.toUpperCase()) ??
      (canonical ? aliasedIssueId(this.db, canonical) : null) ??
      (ideaRef ? aliasedIssueId(this.db, ideaRef) : null);
    if (aliased) return this.stmt("SELECT * FROM issues WHERE id = ?").get(aliased) as unknown as IssueRow | undefined;
    return undefined;
  }

  private requireRow(ref: string): IssueRow {
    const row = this.findRow(ref);
    if (!row) {
      const gone = this.removedByRestore(ref);
      throw new StapleError("not_found", gone ? gone.message : `No issue matches "${ref}" in workspace ${this.slug}`, gone ? { removedByRestore: gone } : undefined);
    }
    return row;
  }

  /**
   * When `ref` is the id of an issue a restore removed here (`cloud/rewind.ts`): what was
   * removed, and a sentence saying so. Its checkout went with its row, and this device's lease
   * on it went too — forgotten here and given back to the service by the next sync — so a
   * release by its id has nothing left to give back, and the surfaces say that instead of
   * failing (`release`, MCP `release_task`, `cloud lease release`).
   */
  removedByRestore(ref: string): { id: string; identifier: string; title: string; removedAt: string; checkedOutBy: string | null; message: string } | null {
    const id = ref.trim();
    const gone = removedByRestore(this.db, id);
    if (gone === null) return null;
    return {
      id,
      identifier: gone.identifier,
      title: gone.title,
      removedAt: gone.at,
      checkedOutBy: gone.checkedOutBy,
      message:
        `"${gone.title}" (${id}, ${gone.identifier}) was removed by a restore here at ${gone.at}. ` +
        `Its checkout went with it, and so did this device's lease on it, so there is nothing left to release.`,
    };
  }

  getIssue(ref: string): Issue {
    return this.toIssue(this.requireRow(ref));
  }

  /** Whether a row already read is one no reader shows ({@link visibleSql}, asked without a query). */
  private hides(row: IssueRow): boolean {
    return !!row.voided_at && isHidden(this.toIssue(row), this.categoryOf(row.status));
  }

  /** The issues with these ids, by id, in one cached read; an id with no issue is absent. */
  issuesById(ids: readonly string[]): Map<string, Issue> {
    const out = new Map<string, Issue>();
    if (ids.length === 0) return out;
    const rows = this.stmt("SELECT * FROM issues WHERE id IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify([...new Set(ids)])) as unknown as IssueRow[];
    for (const row of rows) out.set(row.id, this.toIssue(row));
    return out;
  }

  // ---------- events ----------

  /**
   * The fourth of the four emitters, now delegating to the single writer.
   *
   * This one already supplied dedup keys for the two level-triggered events
   * (`blockers_resolved`, `children_complete`), and those still win. Everything
   * else gets a key derived from the enclosing mutation.
   */
  private emitEvent(input: {
    kind: string;
    issueId?: string | null;
    actor?: string | null;
    payload?: Record<string, unknown>;
    dedupKey?: string | null;
  }): void {
    insertEvent(this.db, input);
  }

  /**
   * The feed. A voided record's events are out of it with the record, all but the void itself:
   * whoever read about it before is told to drop it. Its own page still reads all of them.
   */
  listEvents(since = 0, limit = 200): StapleEvent[] {
    return this.toEvents(this.stmt(`SELECT e.* FROM events e LEFT JOIN issues i ON i.id = e.issue_id
        WHERE e.seq > ? AND (i.id IS NULL OR e.kind = 'issue_voided' OR ${visibleSql(this.db, "i")}) ORDER BY e.seq LIMIT ?`).all(since, limit) as unknown as EventRow[]);
  }

  /** The newest `limit` events of one issue after `since`, in the order every device reads its history. */
  listIssueEvents(ref: string, opts: { since?: number; limit: number }): StapleEvent[] {
    const rows = this.stmt(`SELECT * FROM (
         SELECT * FROM events WHERE issue_id = ? AND seq > ? ORDER BY ${EVENT_ORDER_DESC} LIMIT ?
       ) ORDER BY ${EVENT_ORDER}`)
      .all(this.requireRow(ref).id, opts.since ?? 0, opts.limit) as unknown as EventRow[];
    return this.toEvents(rows);
  }

  /**
   * Event rows as every feed hands them out: the one place a payload is read for a reader. A
   * retracted comment's words are blanked here (`preview: null, retracted: true`) and nowhere
   * stored that way: the row stays the audit trail, and a restore brings them back.
   */
  private toEvents(rows: readonly EventRow[]): StapleEvent[] {
    const events = rows.map((row) => ({
      seq: row.seq,
      kind: row.kind,
      issueId: row.issue_id,
      actor: row.actor,
      payload: JSON.parse(row.payload) as Record<string, unknown>,
      dedupKey: row.dedup_key,
      createdAt: row.created_at,
    }));
    const named = events.flatMap((event) => (event.kind === "comment_added" && typeof event.payload.commentId === "string" ? [event.payload.commentId] : []));
    const retracted = new Set(
      named.length === 0
        ? []
        : (this.stmt("SELECT id FROM comments WHERE deleted_at IS NOT NULL AND id IN (SELECT value FROM json_each(?))").all(JSON.stringify(named)) as Array<{ id: string }>).map((row) => row.id),
    );
    for (const event of events) {
      if (event.kind === "comment_added" && retracted.has(event.payload.commentId as string)) {
        event.payload = { ...event.payload, preview: null, retracted: true };
      }
      // A send-back's event repeats its note, and does not name the comment that holds it.
      if (event.kind === "gate_changes_requested" && typeof event.payload.comment === "string" && this.stmt(
        "SELECT 1 FROM comments WHERE issue_id = ? AND created_at = ? AND body = ? AND deleted_at IS NOT NULL LIMIT 1").get(event.issueId, event.createdAt, event.payload.comment)) {
        event.payload = { ...event.payload, comment: null, retracted: true };
      }
    }
    return withEventMembers(this.members(), events, rows.map((row) => row.origin_device ?? null));
  }

  // ---------- creation ----------

  createIssue(input: CreateIssueInput, internal: PlanInternal = {}): Issue {
    return this.createIssueResult(input, internal).issue;
  }

  /** The issue an idempotency key already created, as a replay; null for no key or a new one. */
  private replayedCreate(key: string | null | undefined): CreateIssueResult | null {
    if (!key) return null;
    const existing = this.stmt("SELECT * FROM issues WHERE idempotency_key = ?")
      .get(key) as unknown as IssueRow | undefined;
    return existing ? { issue: this.toIssue(existing), replayed: true } : null;
  }

  /** createIssue, plus whether an idempotency key replayed an earlier create. */
  createIssueResult(input: CreateIssueInput, internal: PlanInternal = {}): CreateIssueResult {
    /**
     * Idempotency replay comes before anything about the input is judged: the same key
     * always returns the original issue, whatever has happened since to what it was
     * created with. A retry of a committed create whose project was deleted, or whose
     * kind or status has left the vocabulary, gets its issue back, not a refusal.
     */
    const earlier = this.replayedCreate(input.idempotencyKey);
    if (earlier) return earlier;
    const title = input.title?.trim();
    if (!title) throw new StapleError("validation", "Title is required");
    if (input.priority) assertPriority(input.priority);
    if (input.status) this.assertConfiguredStatus(input.status);
    // Validated against THIS workspace's vocabulary, not a compile-time union —
    // which is what makes `staple kinds add milestone` work with no code change.
    // Before the transaction, like status and priority above, so a bad kind
    // cannot be discovered halfway through a create that has already consumed
    // an issue number.
    if (input.kind) this.assertConfiguredKind(input.kind);
    const kind = input.kind ?? this.defaultKind();
    // Validated BEFORE the transaction, like priority and status above: a bad
    // estimate must not be discovered halfway through a create that has already
    // consumed an issue number.
    const estimatedSeconds =
      input.estimatedSeconds == null ? null : assertEstimateSeconds(input.estimatedSeconds);

    /**
     * Default status: the workspace's READY status when the issue is assigned,
     * its UNSTARTED one otherwise. Same rule as before ("todo when assigned,
     * backlog otherwise") stated in categories, so a renamed vocabulary keeps it.
     */
    const status: IssueStatus =
      input.status ?? this.primaryStatusFor(input.assignee ? "ready" : "unstarted");
    const statusCategory = this.categoryOf(status);
    if ((input.unblockOwner || input.unblockAction) && statusCategory !== "blocked") {
      throw new StapleError("validation", "unblockOwner/unblockAction require a status in the \"blocked\" category");
    }
    // On a create, null is as good as absent: there is no descriptor yet to replace.
    const descriptor =
      statusCategory === "blocked"
        ? wholeUnblockDescriptor(input.unblockOwner ?? undefined, input.unblockAction ?? undefined)
        : undefined;

    return this.journaled(() => {
      // Asked again inside the transaction, first: another writer may have committed
      // this key since the check above, and its issue is the answer, not a second one.
      const committed = this.replayedCreate(input.idempotencyKey);
      if (committed) return committed;

      // The project is resolved INSIDE the transaction, before the insert, so the lookup
      // and the insert cannot straddle a delete: a project removed between the two would
      // leave a pointer at nothing. Still before the issue number is spent, so an unknown
      // project is `not_found` in the project store's own words and consumes nothing.
      const project = input.project ? this.projects().get(input.project) : null;

      let parent: IssueRow | null = null;
      if (input.parent) {
        parent = this.requireTarget(input.parent);
        if (parent.pickup_hold) throw new StapleError("conflict", "Resolve the pickup hold before adding children.");
        if (parent.depth + 1 > MAX_TREE_DEPTH) {
          throw new StapleError("validation", `Tree depth cap (${MAX_TREE_DEPTH}) exceeded`);
        }
      }
      if (kind === IDEA_KIND && !internal.plan && !this.planningOn()) throw new StapleError("validation", PLAN_KINDS_MISSING_MESSAGE);
      // Parent authority follows record identity, including while planning is hidden.
      assertPlanParent({ kind }, parent === null ? null : { ...parent, planRecord: parent.plan_maturity !== null });

      // Duplicate guard: same normalized title among open siblings.
      const normalized = normalizeTitle(title);
      if (!input.allowDuplicate) {
        const dup = this.openSibling(title, parent?.id ?? null);
        if (dup) {
          throw new StapleError(
            "duplicate",
            `An open issue with this title already exists (${dup.identifier}). Pass allowDuplicate to bypass, or use an idempotencyKey for safe retries.`,
            { identifier: dup.identifier },
          );
        }
      }

      const blockerRows = (input.blockedBy ?? []).map((ref) => this.requireTarget(ref));
      this.assertNoPlanDependency(kind, blockerRows);
      const finding = this.findingOf(input);

      const id = internal.id ?? newId();
      const originKind = finding ? FINDING_ORIGIN_KIND : (input.originKind ?? "manual");
      const originId = finding ? `${finding.origin.id}/${id}` : (input.originId ?? null);
      /**
       * An idea holds no ticket number until it is promoted: a draft identifier made from its own
       * UUID, which consumes nothing from the counter and is never shown (design/plan.md, "Identity").
       */
      const identifier = kind === IDEA_KIND ? nextIdeaNumber(this.db, this.prefix) : `${this.prefix}-${this.nextIssueNumber()}`;
      const now = this.journal.mutationAt();
      const paths = normalizePaths(input.paths);
      const row = this.stmt(`INSERT INTO issues (
             id, identifier, title, normalized_title, description, status, kind, priority,
             parent_id, depth, assignee, created_by, labels, acceptance_criteria,
             block_parent_until_done, unblock_owner, unblock_action, origin_kind, origin_id,
             idempotency_key, blocked_transition_at, estimated_seconds, started_at,
             project_id, created_at, updated_at, paths
           ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           RETURNING *`)
        .get(
          id,
          identifier,
          title,
          normalized,
          input.description ?? null,
          status,
          kind,
          input.priority ?? "medium",
          parent?.id ?? null,
          parent ? parent.depth + 1 : 0,
          input.assignee ?? null,
          input.createdBy ?? null,
          JSON.stringify(input.labels ?? []),
          input.acceptanceCriteria ? JSON.stringify(input.acceptanceCriteria) : null,
          input.blockParentUntilDone ? 1 : 0,
          descriptor?.owner ?? null,
          descriptor?.action ?? null,
          originKind,
          originId,
          input.idempotencyKey ?? null,
          statusCategory === "blocked" ? now : null,
          estimatedSeconds,
          statusCategory === "active" ? now : null,
          project?.id ?? null,
          now,
          now,
          paths ? JSON.stringify(paths) : null,
        ) as unknown as IssueRow;

      for (const blocker of blockerRows) {
        this.insertEdge(blocker.id, id, input.createdBy ?? null);
      }
      // "Block parent until done" is a real dependency edge: child blocks parent.
      if (input.blockParentUntilDone && parent) {
        this.assertNoCycle(parent.id, [id]);
        this.insertEdge(id, parent.id, input.createdBy ?? null);
      }
      /**
       * A blocker finding is added to its scope's set exactly as such a child is to its parent's:
       * one edge, carried by the finding's own create (`foundInBlocks`) and added, never a
       * replacement of the scope's set, so blockers two devices file against one scope at once
       * both stand (`applyIssue`, `cloud/apply.ts`).
       */
      if (finding?.scope) {
        this.assertNoPlanDependency(finding.scope.kind, [{ identifier: identifier, kind, title }], finding.scope);
        this.assertNoCycle(finding.scope.id, [id]);
        this.insertEdge(id, finding.scope.id, input.createdBy ?? null);
      }

      this.emitEvent({
        kind: "issue_created",
        issueId: id,
        actor: input.createdBy ?? null,
        payload: { identifier, title, status },
      });
      /**
       * Every edge-writing path says what the blocker set became (`blockers_changed`, the
       * full set), so the elapsed partition's `blocked` bucket never has to fall back to
       * `relations.created_at` (`design/timing-semantics.md`, "Dependency edge history"): the
       * new issue's own set, and the parent's when this child blocks it until done.
       */
      if (blockerRows.length > 0) this.emitBlockerSet(id, input.createdBy ?? null);
      if (input.blockParentUntilDone && parent) this.emitBlockerSet(parent.id, input.createdBy ?? null);
      if (finding?.scope) this.emitBlockerSet(finding.scope.id, input.createdBy ?? null);
      /**
       * One operation for the whole create, declared after the replay guard so a
       * replayed idempotency key journals nothing — obligation 5 is "no second
       * outbound operation", not merely "no second row", and the early return
       * above is what makes that true here.
       *
       * The blocker edges are part of this operation rather than operations of
       * their own: `blockedBy` is an argument to the create, and a receiver that
       * applied the issue and the edges separately could observe an issue whose
       * declared blockers had not arrived.
       *
       * The payload is the contract's `issues` field inventory
       * (`design/sync.md`, "What synchronizes"), and it has to be. A create is the
       * only operation that will ever carry these columns: nothing journals an
       * update for a field that was set once at birth and never touched again, so
       * a field missing here is a field that never reaches another device at all.
       * `test/sync-issue-field-coverage.test.ts` reads the `issues` schema and
       * fails if a column is neither here nor on its documented exclusion list,
       * so the next column added to this table has to make that decision
       * explicitly.
       *
       * What is deliberately absent, and why:
       *
       *   id                     — this is `entityId`, not a payload field
       *   status_version         — 0 by schema default on every device; it is the
       *                            optimistic-concurrency token, carried by the
       *                            operations that move status
       *   checkout_agent/_at     — never a plain field write. They are the
       *                            projection of a lease (design/sync.md, "Claims")
       *   blocked_transition_at  — null at create; every transition into or out of
       *                            a blocked status journals it
       *   completed_at,          — null at create by construction; the status
       *   cancelled_at             transitions that set them journal updates
       *   gate_* (seven)         — null or 0 at create; every gate transition
       *                            journals its own update
       */
      this.journal.record({
        entity: "issue",
        entityId: id,
        verb: "create",
        payload: {
          identifier,
          title,
          normalizedTitle: normalized,
          description: input.description ?? null,
          status,
          kind,
          priority: input.priority ?? "medium",
          parentId: parent?.id ?? null,
          depth: parent ? parent.depth + 1 : 0,
          assignee: input.assignee ?? null,
          createdBy: input.createdBy ?? null,
          labels: input.labels ?? [],
          acceptanceCriteria: input.acceptanceCriteria ?? null,
          ...(paths ? { paths } : {}),
          blockParentUntilDone: input.blockParentUntilDone ?? false,
          unblockOwner: row.unblock_owner,
          unblockAction: row.unblock_action,
          originKind,
          originId,
          idempotencyKey: input.idempotencyKey ?? null,
          estimatedSeconds: estimatedSeconds,
          projectId: project?.id ?? null,
          startedAt: row.started_at,
          createdAt: now,
          updatedAt: now,
          blockedBy: blockerRows.map((blocker) => blocker.id),
          ...(blockerRows.length > 0 ? { edges: blockerFacts(this.db, id) } : {}),
          // Not a column: the scope a blocker finding adds itself to, as the applier adds it.
          ...(finding?.scope ? { foundInBlocks: finding.scope.id } : {}),
        },
        actor: input.createdBy ?? null,
      });
      /**
       * The child-to-parent edge travels with the child's create (`blockParentUntilDone` and
       * `parentId`), and every applier adds it to the parent's set rather than replacing the set
       * (`insertIssue`, `cloud/apply.ts`): two children created offline on two devices both keep
       * their edge. It used to travel nowhere, and existed only on the device that made it.
       */
      /**
       * An idea made through the tracker's own create (`create_task` with kind idea) is a captured
       * idea: raw, at the end of the plan, as `capture_idea` would make it.
       */
      if (kind === IDEA_KIND && !internal.plan) {
        const rank = (this.stmt("SELECT MAX(plan_rank) AS rank FROM issues WHERE kind = ?").get(IDEA_KIND) as { rank: number | null }).rank;
        this.stmt("UPDATE issues SET plan_maturity = 'raw', plan_rank = ? WHERE id = ?").run((rank ?? 0) + 1024, id);
      }
      // Transition site 1 of 5: a child appearing under a parent changes the
      // child landscape as surely as one moving does. The rule is about state,
      // not about which call produced it — so this is no longer gated on the
      // child being born `in_progress` (STA-98 widened it from STA-79's flip).
      // A backlog child born under a backlog/todo parent is still a no-op: the
      // workable band absorbs it without a write.
      // Born in the active category is a status write into it: an attempt with no claim.
      if (statusCategory === "active") {
        this.attempts().statusMoved(row, { exists: true, active: false, checkoutAgent: null }, null, "active", input.createdBy ?? null);
      }
      const onFlow = watchStart(this, null, status)(id, input.createdBy ?? null);
      if (parent) {
        this.recomputeAncestorStatuses(row, input.createdBy ?? null);
      }
      return { issue: this.toIssue(onFlow ? this.requireRow(id) : row), replayed: false };
    });
  }

  createChild(parentRef: string, input: Omit<CreateIssueInput, "parent">): Issue {
    return this.createIssue({ ...input, parent: parentRef });
  }

  private nextIssueNumber(): number {
    const row = this.stmt(`INSERT INTO meta (key, value) VALUES ('next_issue_number', '2')
         ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)
         RETURNING CAST(value AS INTEGER) - 1 AS n`)
      .get() as { n: number };
    return row.n;
  }

  // ---------- relations ----------

  relation(action: RelationAction | "scope", input: unknown, actor: string | null = null) {
    const request = input && typeof input === "object" ? input as Record<string, unknown> : {};
    const specified = request.scope !== undefined;
    if (action === "scope" && !specified) throw new StapleError("validation", "Supply watched paths or null to clear scope.");
    const scope = normalizePaths(request.scope ?? undefined) ?? null;
    if (scope && action !== "scope" && request.type !== "contract" && request.type !== "may-affect") {
      throw new StapleError("validation", "Scope is only available on contract and may-affect relations.");
    }
    const edit = () => {
      // A scope edit addresses the existing pair. Checking an advisory edge resolves
      // both portable identities without creating a new dependency or checkout pin.
      const pair = action === "scope" ? editRelation(this, "check", { ...request, type: "may-affect" }, actor)
        : editRelation(this, action, input, actor);
      if (action === "remove" || pair.type === "verified-with") return { ...pair, scope: null };
      const type = action === "scope" ? pair.existing : pair.type;
      if (type !== "contract" && type !== "may-affect") {
        if (action === "scope") throw new StapleError("validation", "Scope requires an existing contract or may-affect relation.");
        return { ...pair, scope: null };
      }
      const owner = this.writeTarget(pair.consumer).id;
      const { repositoryId, issueId } = pair;
      const table = repositoryId ? "foreign_relations" : "relations";
      const predicate = repositoryId
        ? "local_issue_id = ? AND other_repository_id = ? AND other_issue_id = ? AND type = ?"
        : "blocked_id = ? AND blocker_id = ? AND type = ?";
      const args = repositoryId ? [owner, repositoryId, issueId, type] : [owner, issueId, type];
      const previous = this.stmt(`SELECT scope FROM ${table} WHERE ${predicate}`).get(...args)?.scope ?? null;
      if (scope) {
        const source = (db: DatabaseSync) => producerFact(db, issueId)?.source?.definition;
        const definition = repositoryId ? withHub(stapleHome(), null, hub => readRegistered(hub, "repository_id", repositoryId, source)) : source(this.db);
        if (definition && "paths" in definition && definition.paths?.length) {
          const tracked = definition.paths;
          const outside = scope.find(watch => !tracked.some(path =>
            pathsOverlap(watch, path) || (!/[*?]/.test(path) && pathsOverlap(watch, path + "/"))));
          if (outside) throw new StapleError("validation", `Watched path ${outside} is outside the paths tracked by ${definition.name}.`);
        }
      }
      const encoded = scope && JSON.stringify(scope);
      if (!specified || action === "check" || encoded === previous) {
        return { ...pair, type, scope: typeof previous === "string" ? JSON.parse(previous) as string[] : null };
      }
      this.assertLabFlag("coordination");
      this.stmt(`UPDATE ${table} SET scope = ? WHERE ${predicate}`).run(encoded, ...args);
      const payload = repositoryId ? { typed: readTypedEdges(this.db, owner), observedBlockers: blockerFacts(this.db, owner) }
        : { scope: relationScopes(this.db, owner) };
      this.journal.record({ entity: "relation", entityId: owner, verb: "update", payload, actor });
      return { ...pair, type, scope, changed: true };
    };
    return action === "scope" || (action === "set" && specified) ? this.journaled(edit) : edit();
  }

  private insertEdge(blockerId: string, blockedId: string, createdBy: string | null): void {
    this.stmt(`INSERT OR IGNORE INTO relations (blocker_id, blocked_id, type, created_by, created_at)
         VALUES (?, ?, 'blocks', ?, ?)`)
      .run(blockerId, blockedId, createdBy, this.journal.mutationAt());
  }

  /** Include implicit child and finding edges in the same graph as explicit blockers.
   * This connection can already see the new child and its own blockers mid-create. */
  private assertNoCycle(issueId: string, blockerIds: string[]): void {
    if (blockerIds.length === 0) return;
    const target = this.requireRow(issueId);
    const held = this.stmt(`SELECT type FROM relations WHERE blocked_id = ? AND blocker_id = ? AND type IN ${startGateSql}`);
    const added: Array<[string, string]> = [];
    for (const id of blockerIds) {
      if (id === issueId) throw new StapleError("cycle", "Issue cannot be blocked by itself");
      const existing = held.get(issueId, id);
      if (existing?.type === "contract") {
        throw new StapleError("conflict", "A contract already guards this pair. Replace it explicitly before adding a blocker.");
      }
      // Restating a set must not fail on a loop that already exists.
      if (!existing) added.push([this.requireRow(id).identifier, target.identifier]);
    }
    assertNoHubCycle(added, { own: this });
  }

  /**
   * `blockers_changed` on `blockedId`, carrying the whole set it holds now: identifiers (what
   * a timeline prints) and ids (what the edge history replays, stable across a renumber).
   */
  private emitBlockerSet(blockedId: string, actor: string | null): void {
    const set = this.stmt(`SELECT i.id AS id, i.identifier AS identifier FROM relations r JOIN issues i ON i.id = r.blocker_id
          WHERE r.blocked_id = ? AND r.type = 'blocks' ORDER BY r.created_at, i.identifier`)
      .all(blockedId) as Array<{ id: string; identifier: string }>;
    const identifier = (this.stmt("SELECT identifier FROM issues WHERE id = ?").get(blockedId) as { identifier: string } | undefined)?.identifier ?? null;
    this.emitEvent({
      kind: "blockers_changed",
      issueId: blockedId,
      actor,
      payload: { identifier, blockedBy: set.map((row) => row.identifier), blockedByIds: set.map((row) => row.id) },
    });
  }

  /** Replace the full blocked-by set — set replacement, never incremental add. */
  setBlockedBy(ref: string, blockerRefs: string[], actor?: string | null): Issue {
    return this.journaled(() => {
      const row = this.requireTarget(ref);
      const blockers = blockerRefs.map((blockerRef) => this.requireTarget(blockerRef));
      this.assertNoPlanDependency(row.kind, blockers, row);
      const deduped = [...new Map(blockers.map((b) => [b.id, b])).values()];
      this.assertNoCycle(
        row.id,
        deduped.map((b) => b.id),
      );
      /**
       * Only the edges that leave are deleted, and only the ones that arrive inserted: an edge
       * the new set keeps keeps its `created_at`, which the edge history reads as a lower bound
       * on how long it has existed (`design/timing-semantics.md`, "Dependency edge history").
       */
      const keep = new Set(deduped.map((b) => b.id));
      const held = this.stmt("SELECT blocker_id FROM relations WHERE blocked_id = ? AND type = 'blocks'")
        .all(row.id) as Array<{ blocker_id: string }>;
      const drop = this.stmt("DELETE FROM relations WHERE blocker_id = ? AND blocked_id = ? AND type = 'blocks'");
      for (const edge of held) if (!keep.has(edge.blocker_id)) drop.run(edge.blocker_id, row.id);
      for (const blocker of deduped) this.insertEdge(blocker.id, row.id, actor ?? null);
      this.emitBlockerSet(row.id, actor ?? null);
      /**
       * One operation carrying the WHOLE blocker set, not a create or delete per
       * edge. Blockers are set-replacement here — the mutation deletes the whole
       * set and re-inserts it — and the envelope has to say the same thing, or a
       * receiver that applied N creates would never learn about the edges that
       * were removed.
       *
       * The entity is the BLOCKED issue, because the blocked issue is what owns
       * the set. `relations.id` is a local AUTOINCREMENT surrogate and is not
       * transported; the natural key is the triple the UNIQUE constraint
       * declares.
       *
       * The verb is `update`, not `replace`. `blockedBy` is a set-valued field of
       * one entity, and `replace` is reserved for the ordered collections whose
       * transported `rank` would collide — see `reorderStatuses`, and
       * `worker/src/envelope.ts`, which refuses `replace` for anything else.
       */
      this.journal.record({
        entity: "relation",
        entityId: row.id,
        verb: "update",
        payload: { blockedBy: deduped.map((blocker) => blocker.id), edges: blockerFacts(this.db, row.id) },
        actor: actor ?? null,
      });
      // Removing the last external finding can release an otherwise complete container.
      if (held.some(edge => !keep.has(edge.blocker_id) && this.requireRow(edge.blocker_id).origin_kind === FINDING_ORIGIN_KIND)
          && (row.kind === "epic" || row.kind === MILESTONE_KIND)) {
        this.deriveHolders([row.id], row.identifier, actor ?? null, new Set([row.id]), { mayCloseStart: true });
      }
      // Level check: the new set may already be fully resolved.
      this.maybeEmitBlockersResolved(row);
      return this.toIssue(this.requireRow(row.id));
    });
  }

  // ---------- findings ----------

  /**
   * The origin a create names with `foundIn`, and the scope it blocks, validated before an issue
   * number is spent. The scope is the origin or a scope above it ({@link scopesAbove}); resolved
   * work cannot be held up, so a resolved scope is refused naming the open scopes above it.
   */
  private findingOf(input: CreateIssueInput): { origin: IssueRow; scope: IssueRow | null } | null {
    const blocks = input.blocks ?? false;
    if (!input.foundIn) {
      if (blocks !== false) throw new StapleError("validation", "blocks needs foundIn: a finding blocks the ticket it was found in, or a scope above it");
      return null;
    }
    if (input.originKind !== undefined || input.originId !== undefined) {
      throw new StapleError("validation", "foundIn records the origin itself; pass it without originKind or originId");
    }
    const origin = this.requireTarget(input.foundIn);
    if (blocks === false) return { origin, scope: null };
    const scope = blocks === true || blocks.trim() === "" ? origin : this.requireTarget(blocks);
    const above = this.scopesAbove(origin);
    if (!above.some((row) => row.id === scope.id)) {
      throw new StapleError(
        "validation",
        `${scope.identifier} is not ${origin.identifier} or a scope above it. A finding blocks the ticket it was found in, its parent chain or its milestone.`,
      );
    }
    if (this.isResolvedStatus(scope.status)) {
      const open = this.scopesAbove(scope)
        .slice(1)
        .filter((row) => !this.isResolvedStatus(row.status));
      const instead =
        open.length > 0
          ? `Block ${open.map((row) => `its ${row.kind === MILESTONE_KIND ? "milestone" : "parent"} ${row.identifier}`).join(" or ")} instead (--blocks ${open[0]!.identifier}), or file it as a follow-up.`
          : "Nothing above it is open; file it as a follow-up.";
      throw new StapleError("validation", `${scope.identifier} is ${scope.status}, and a blocker cannot hold up resolved work. ${instead}`, {
        scopes: open.map((row) => row.identifier),
      });
    }
    return { origin, scope };
  }

  /** The issue, its ancestors nearest first, then the milestone it counts toward: what a finding in it may block. */
  private scopesAbove(row: IssueRow): IssueRow[] {
    const scopes = [row];
    let cursor = row.parent_id;
    while (cursor && scopes.length <= MAX_TREE_DEPTH) {
      const parent = this.stmt("SELECT * FROM issues WHERE id = ?").get(cursor) as IssueRow | undefined;
      if (!parent) break;
      scopes.push(parent);
      cursor = parent.parent_id;
    }
    const milestone = this.milestones().effectiveMilestone(row.id);
    if (milestone && !scopes.some((scope) => scope.id === milestone.id)) scopes.push(this.requireRow(milestone.id));
    return scopes;
  }

  /** Whether each finding blocks its origin or a scope above it, from the relation as it stands. */
  private dispositionOf(origin: IssueRow, findingIds: string[]): Map<string, FindingDisposition> {
    const scopes = this.scopesAbove(origin).map((row) => row.id);
    const blocking = new Set(
      findingIds.length === 0
        ? []
        : (
            this.db
              .prepare(
                `SELECT DISTINCT blocker_id FROM relations WHERE type = 'blocks'
                  AND blocker_id IN (${findingIds.map(() => "?").join(",")}) AND blocked_id IN (${scopes.map(() => "?").join(",")})`,
              )
              .all(...findingIds, ...scopes) as Array<{ blocker_id: string }>
          ).map((edge) => edge.blocker_id),
    );
    return new Map(findingIds.map((id) => [id, blocking.has(id) ? "blocker" : "follow-up"]));
  }

  /** The ticket `row` was found in, or null for one that is not a finding (or whose origin is gone). */
  private foundInOf(row: IssueRow): FindingRef | null {
    if ((row.origin_kind !== FINDING_ORIGIN_KIND && row.origin_kind !== SOURCE_REVIEW_ORIGIN_KIND) || !row.origin_id) return null;
    const originId = row.origin_id.slice(0, row.origin_id.indexOf("/"));
    const origin = this.stmt(`SELECT * FROM issues WHERE id = ? AND ${visibleSql(this.db)}`).get(originId) as IssueRow | undefined;
    if (!origin) return null;
    return {
      identifier: origin.identifier,
      title: origin.title,
      status: origin.status as IssueStatus,
      disposition: this.dispositionOf(origin, [row.id]).get(row.id)!,
    };
  }

  /** The findings filed against `row`, oldest first. */
  private findingsOf(row: IssueRow): FindingRef[] {
    const prefix = `${row.id}/`;
    const rows = this.stmt(`SELECT * FROM issues WHERE origin_kind = ? AND substr(origin_id, 1, ?) = ? AND ${visibleSql(this.db)} ORDER BY created_at, identifier`)
      .all(FINDING_ORIGIN_KIND, prefix.length, prefix) as unknown as IssueRow[];
    const dispositions = this.dispositionOf(row, rows.map((finding) => finding.id));
    return rows.map((finding) => ({
      identifier: finding.identifier,
      title: finding.title,
      status: finding.status as IssueStatus,
      disposition: dispositions.get(finding.id)!,
    }));
  }

  blockersOf(issueId: string): IssueRow[] {
    return this.stmt(`SELECT i.* FROM relations r JOIN issues i ON i.id = r.blocker_id
         WHERE r.blocked_id = ? AND r.type = 'blocks' AND ${visibleSql(this.db, "i")} ORDER BY i.identifier`)
      .all(issueId) as unknown as IssueRow[];
  }

  dependentsOf(issueId: string): IssueRow[] {
    return this.stmt(`SELECT i.* FROM relations r JOIN issues i ON i.id = r.blocked_id
         WHERE r.blocker_id = ? AND r.type = 'blocks' AND ${visibleSql(this.db, "i")} ORDER BY i.identifier`)
      .all(issueId) as unknown as IssueRow[];
  }

  unresolvedBlockersOf(issueId: string): IssueRow[] {
    return this.blockersOf(issueId).filter(
      (b) => !this.isResolvedStatus(b.status),
    );
  }

  /**
   * Unresolved blocker identifiers for a whole set of issues in ONE query.
   * The inbox used to call unresolvedBlockersOf() per issue (two round trips
   * each); a page of 50 issues is now a single scan of the relations index.
   */
  unresolvedBlockersFor(issueIds: string[]): Map<string, string[]> {
    const byIssue = new Map<string, string[]>(issueIds.map((id) => [id, []]));
    if (issueIds.length === 0) return byIssue;
    if (this.readScopeDepth > 0) {
      // Inside a view, every unresolved edge once: `inbox` and the resolver under it each ask
      // about most of the workspace.
      const all = this.inScope("unresolvedBlockers", () =>
        this.stmt(
          `SELECT r.blocked_id AS blocked_id, b.identifier AS identifier
             FROM relations r JOIN issues b ON b.id = r.blocker_id
            WHERE r.type = 'blocks' AND b.status NOT IN ${this.resolvedSql()}
            ORDER BY b.identifier`,
        ).all() as Array<{ blocked_id: string; identifier: string }>,
      );
      for (const row of all) byIssue.get(row.blocked_id)?.push(row.identifier);
      return byIssue;
    }
    const rows = this.db
      .prepare(
        `SELECT r.blocked_id AS blocked_id, b.identifier AS identifier
         FROM relations r JOIN issues b ON b.id = r.blocker_id
         WHERE r.type = 'blocks' AND b.status NOT IN ${this.resolvedSql()}
           AND r.blocked_id IN (${issueIds.map(() => "?").join(",")})
         ORDER BY b.identifier`,
      )
      .all(...(issueIds as never[])) as Array<{ blocked_id: string; identifier: string }>;
    for (const row of rows) byIssue.get(row.blocked_id)?.push(row.identifier);
    return byIssue;
  }

  /**
   * The OPEN issues each of `issueIds` blocks, by identifier, in ONE query — O6 (STA-138).
   *
   * The mirror image of `unresolvedBlockersFor`, and it is deliberately written as its
   * reflection rather than as a generalised helper with a direction flag: the two SELECTs
   * differ in which end of the edge they join and WHICH END'S STATUS they filter on, and a
   * flag hides exactly that distinction. Here it is the DEPENDENT's status that matters — a
   * cancelled task waiting on you is not waiting on you.
   *
   * The badge could have been fed a bare count. Identifiers cost the same query, and they
   * are what lets the badge's tooltip name what it is counting without a second fetch.
   */
  openDependentsFor(issueIds: readonly string[]): Map<string, string[]> {
    const byIssue = new Map<string, string[]>(issueIds.map((id) => [id, []]));
    if (issueIds.length === 0) return byIssue;
    if (this.readScopeDepth > 0) {
      const all = this.inScope("openDependents", () =>
        this.stmt(
          `SELECT r.blocker_id AS blocker_id, d.identifier AS identifier
             FROM relations r JOIN issues d ON d.id = r.blocked_id
            WHERE r.type = 'blocks' AND d.status NOT IN ${this.resolvedSql()}
            ORDER BY d.identifier`,
        ).all() as Array<{ blocker_id: string; identifier: string }>,
      );
      for (const row of all) byIssue.get(row.blocker_id)?.push(row.identifier);
      return byIssue;
    }
    const rows = this.db
      .prepare(
        `SELECT r.blocker_id AS blocker_id, d.identifier AS identifier
         FROM relations r JOIN issues d ON d.id = r.blocked_id
         WHERE r.type = 'blocks' AND d.status NOT IN ${this.resolvedSql()}
           AND r.blocker_id IN (${issueIds.map(() => "?").join(",")})
         ORDER BY d.identifier`,
      )
      .all(...(issueIds as never[])) as Array<{ blocker_id: string; identifier: string }>;
    for (const row of rows) byIssue.get(row.blocker_id)?.push(row.identifier);
    return byIssue;
  }

  private maybeEmitBlockersResolved(dependent: IssueRow): void {
    const all = this.blockersOf(dependent.id);
    if (all.length === 0) return;
    const unresolved = all.filter(
      (b) => !this.isResolvedStatus(b.status),
    );
    if (unresolved.length > 0) return;
    this.emitEvent({
      kind: "blockers_resolved",
      issueId: dependent.id,
      payload: {
        identifier: dependent.identifier,
        assignee: dependent.assignee,
        blockers: all.map((b) => b.identifier),
      },
      dedupKey: blockersResolvedDedupKey({
        dependentId: dependent.id,
        blockerIds: all.map((b) => b.id),
        blockedTransitionAt: dependent.blocked_transition_at,
      }),
    });
  }

  /**
   * The blocked OPEN children of each of `issueIds`, with the descriptor the
   * child was blocked with — one query for the whole set.
   *
   * This is what a derived-blocked parent renders instead of an unblock
   * descriptor of its own (STA-98). The parent deliberately has none: the fact
   * being reported lives on the child, and copying it onto the parent would
   * create a second copy that goes stale the moment the child moves.
   *
   * Ordered by `created_at`, so a parent waiting on several children reads them
   * in the order they were raised.
   */
  blockingChildrenOf(
    issueIds: readonly string[],
  ): Map<string, Array<{ identifier: string; title: string; unblockOwner: string | null; unblockAction: string | null }>> {
    const byParent = new Map<
      string,
      Array<{ identifier: string; title: string; unblockOwner: string | null; unblockAction: string | null }>
    >(issueIds.map((id) => [id, []]));
    if (issueIds.length === 0) return byParent;
    const rows = this.db
      .prepare(
        `SELECT parent_id, identifier, title, unblock_owner, unblock_action
           FROM issues
          WHERE status = 'blocked'
            AND parent_id IN (${issueIds.map(() => "?").join(",")})
          ORDER BY created_at, rowid`,
      )
      .all(...(issueIds as never[])) as Array<{
      parent_id: string;
      identifier: string;
      title: string;
      unblock_owner: string | null;
      unblock_action: string | null;
    }>;
    for (const row of rows) {
      byParent.get(row.parent_id)?.push({
        identifier: row.identifier,
        title: row.title,
        unblockOwner: row.unblock_owner,
        unblockAction: row.unblock_action,
      });
    }
    return byParent;
  }

  /**
   * Is this row's CURRENT status something derivation wrote, rather than
   * something a human or an agent asserted?
   *
   * Read from the row: `derived_status` is the status derivation last wrote, and
   * the schema clears it the moment anything else moves the status or the claim
   * (migration 017). So it answers as the event log used to — a manual
   * `status_changed`, a checkout, a release, a steal all make the row manual, and
   * an agent checking an epic out makes it immune — but it replicates, where
   * events do not: a device that hydrated from a snapshot or a join seed holds no
   * events for what it pulled, and read every derived parent as set by hand.
   *
   * The row as the caller read it must still be the row as it stands: a status
   * the caller decided from that has moved since is not derivation's to change.
   */
  private isDerivationOwned(row: Pick<IssueRow, "id" | "status">): boolean {
    const held = this.stmt("SELECT status, derived_status FROM issues WHERE id = ?").get(row.id) as
      | { status: string; derived_status: string | null }
      | undefined;
    return held !== undefined && held.derived_status !== null && held.derived_status === row.status && held.status === row.status;
  }

  /**
   * The ladder: what a parent's status SHOULD read, given its children.
   *
   * The OPEN rungs are computed over open children only — a `done` child
   * contributes nothing to rungs 1-4. Returns null for "no derivation applies",
   * which is a distinct outcome from any status: it means leave the parent
   * exactly as it is.
   *
   * Every rung is stated in CATEGORIES since STA-140, never in status ids, so a
   * renamed, added or reordered status keeps exactly these semantics:
   *
   *  0. NO CHILDREN AT ALL            -> null
   *  1. any open child `active`       -> `active`
   *  2. else any open `review`        -> `review`
   *  3. else any open `unstarted`/`ready` -> the WORKABLE BAND
   *  4. else (all open blocked/gated) -> `blocked`
   *  5. nothing open, every child `cancelled` -> `cancelled`
   *  6. nothing open, at least one `done`     -> `done`
   *
   * Rung 4 is why `blocked` is EXCLUSIVE: it is last of the open rungs, so it
   * wins only when it is all that remains. One blocked child beside one backlog
   * child derives the workable band, because there is still work an agent can
   * pick up underneath. `gated` falls into the same rung as `blocked` — an
   * approval nobody has given is not work an agent can pick up, and it is not a
   * reason to demote a parent.
   *
   * That rung is also where a GATED CHILD lands (STA-143). The approval-gates
   * branch used to drop `awaiting_approval` children from the list entirely, so
   * a gate was invisible upward; the category ladder makes that both unnecessary
   * and unsafe. Unnecessary, because rung 4 exists and says the true thing — an
   * epic parked behind a review is not pickable, exactly like a blocked one.
   * Unsafe, because dropping it would empty `open` and hand the parent to rungs
   * 5/6, which read "nothing open" as FINISHED: a grandparent whose only
   * remaining child is parked behind a human review would auto-close. A gate is
   * the one thing that must never be mistaken for a completion.
   *
   * Rungs 5 and 6 are STA-153, and they REPLACE STA-98's refinement 2 ("resolved
   * never derives upward"). A parent whose every child has landed is finished:
   * leaving it in `in_progress` was the lie the ticket exists to remove. The two
   * rungs are asymmetric on purpose — `cancelled` needs unanimity, because one
   * shipped child means the parent shipped something, so any mix of done and
   * cancelled reads `done`. `children_complete` still fires: it is the wake that
   * tells the owner to write the summary the automatic close cannot write.
   *
   * Rung 0 is now the ONLY "nothing to say" answer, and it is the ticket's
   * explicit carve-out: a leaf — an issue with no children at all — is untouched
   * by every rule here, forever.
   */
  private deriveStatusFromChildren(childStatuses: readonly string[]): DerivedRung | null {
    if (childStatuses.length === 0) return null; // rung 0: a leaf is nobody's parent
    const open = childStatuses.filter((status) => !this.isResolvedStatus(status));
    if (open.length === 0) {
      return childStatuses.every((status) => this.categoryOf(status) === "cancelled")
        ? "cancelled"
        : "done";
    }
    const categories = new Set(open.map((status) => this.categoryOf(status)));
    if (categories.has("active")) return "active";
    if (categories.has("review")) return "review";
    if (WORKABLE_CATEGORIES.some((category) => categories.has(category))) return "workable";
    return "blocked";
  }

  /**
   * A horizon's rung (design/plan.md, "Derived, never stored"): read from its open and done
   * work only. Cancelled work is not work it ships, so a horizon never derives to cancelled,
   * nor to done on the strength of cancelled work; with nothing else in it, it is planned (the
   * unstarted band) until the person removes it. Reopening the work derives it again.
   */
  private deriveHorizonStatus(horizonId: string, inputs: readonly string[]): DerivedRung | null {
    // Not shipped while a record it carries is not (design/plan.md, "Accounting"): its landed
    // work, or none, leaves it in the unstarted band, as a parent with work still to start reads.
    if (inputs.length === 0) return this.plan().heldByPlan(horizonId) ? "workable" : null;
    const live = inputs.filter((status) => this.categoryOf(status) !== "cancelled");
    const rung = live.length === 0 ? "workable" : this.deriveStatusFromChildren(live);
    return rung === "done" && this.plan().heldByPlan(horizonId) ? "workable" : rung;
  }

  /**
   * Recompute every ancestor's derived status after a child transition, and
   * write the ones derivation is allowed to write. (STA-98, generalizing
   * STA-79's one-way `in_progress` flip.)
   *
   * ## This is a derivation, not a claim — and that is why it skips the guard
   *
   * Starting work normally requires an assignee and zero unresolved blockers.
   * Both rules are deliberately NOT applied here, and the exemption is explicit:
   * this method writes the ancestor row itself instead of routing through
   * `updateIssue`, precisely so the bypass is visible at the write rather than
   * hidden behind a flag threaded through the guard.
   *
   * The guard governs *permission to claim*. This status is a *report*.
   *
   * - **Assignee.** An epic has none and usually should not — nobody claims an
   *   epic, they claim its children. Synthesising one would be a lie with teeth:
   *   the epic would look held, would surface in that agent's assigned work, and
   *   would acquire claim liveness. So `assignee`, `checkout_agent` and
   *   `checkout_at` are all left exactly as they were. That is load-bearing —
   *   `claimActivityOfRow` returns null without a `checkout_agent`, so a derived
   *   ancestor can never look held, never look stale, and can never be stolen.
   * - **Blockers.** A blocker answers "may this be started". It does not make the
   *   observed fact — work IS happening underneath — untrue. Refusing the flip
   *   there would reinstate exactly the lie this exists to remove.
   *
   * Manual and direct transitions keep the guard untouched. Only this
   * system-driven path is exempt.
   *
   * ## Which ancestors may be written — the reversibility law
   *
   * Derivation may only change what derivation set, so:
   *
   * - `backlog`/`todo`: always. This is STA-79's law unchanged: the pre-work band
   *   is the ABSENCE of a statement about the parent, not a statement, so
   *   derivation is free to speak into it.
   * - EVERYTHING ELSE — `in_progress`, `in_review`, `blocked`, and since STA-153
   *   `done`/`cancelled` too: only when `isDerivationOwned` says derivation
   *   itself wrote it. A manual `blocked` with an unblockOwner, a manual
   *   `in_review`, a genuinely claimed epic, an epic a human closed by hand —
   *   all immune, permanently, until whoever set them moves them.
   *
   * STA-153 deleted the one exception this law used to carry ("resolved is
   * terminal in both directions") rather than adding a second rule beside it, so
   * closing and re-opening a parent are governed by the same sentence as every
   * other rung. What follows from that is the whole of the new behaviour:
   * a parent the tracker put in `in_progress` closes itself when its last child
   * lands, and re-opens when a child comes back; a parent a HUMAN closed, or
   * cancelled, or parked, stays where the human put it. The parents VP saw stuck
   * in `in_progress` are in the first set by construction — they got there
   * through STA-79's derivation, never through a human.
   *
   * ## The workable band
   *
   * Rung 3 targets a BAND — {`backlog`, `todo`} — rather than a value. A parent
   * already in either is left completely alone: no write, no version bump, no
   * event. That is what stops the rule generating churn in the two directions
   * that would only ever be noise: a `todo` epic a human deliberately readied is
   * never demoted to `backlog`, and creating a `backlog` child under a
   * `backlog`/`todo` parent changes nothing at all.
   *
   * Entering the band writes `backlog`, not `todo`. `todo` in this tracker means
   * READY FOR PICKUP — `inbox` orders the ready list in_progress -> in_review ->
   * todo -> backlog — and an epic is never picked up, its children are. Deriving
   * epics into `todo` would seed the top of the pickup queue with rows no agent
   * should ever claim. `backlog` says the honest thing: there is open, workable,
   * unstarted work underneath, and nothing is in flight.
   *
   * ## The walk
   *
   * Iterative, bounded by `MAX_TREE_DEPTH`, and cycle-proof — `createIssue` caps
   * depth, but a walk over possibly-corrupt `parent_id` links must not be the
   * thing that hangs. It CONTINUES past an ancestor it did not write rather than
   * stopping at it: stopping would make the outcome depend on history, where an
   * epic parked in `in_review` would permanently shield its own parent. What
   * propagates upward is each ancestor's CURRENT status, so an immune ancestor
   * stops propagating its own value without stopping the walk.
   *
   * Runs inside the caller's transaction, so every ancestor write commits with
   * the child's own transition — there is no window where the child has moved
   * and an epic still reports the old thing.
   */
  private recomputeAncestorStatuses(
    child: Pick<IssueRow, "id" | "identifier" | "parent_id">,
    actor: string | null,
  ): void {
    this.deriveHolders([child.id], child.identifier, actor, new Set());
  }

  /**
   * Re-derive the milestones named, and everything above them, after their membership
   * changed. `MilestoneStore` calls this inside its own mutation, so the status moves in
   * the same transaction as the membership that caused it.
   *
   * A membership edit may move a milestone between the open rungs, but never closes it:
   * a milestone being built out would otherwise close the moment its first member is one
   * that already landed, and drop out of `milestone ls` between two adds. It closes when
   * a member LANDS, as a parent does, or when a person closes it.
   */
  rederiveMilestones(milestoneIds: readonly string[], trigger: string, actor: string | null): void {
    this.deriveHolders(milestoneIds, trigger, actor, new Set(milestoneIds));
  }

  /**
   * After a plan write or a pull, each horizon re-derives its status the way a parent does when a
   * child moves, closing included (design/plan.md, "Accounting"): reopened while a record it
   * carries holds it, closed on its landed work once nothing does. One derivation from
   * synchronized facts, so every device that holds the same facts writes the same status; it
   * writes only where that status differs, and a gate or a status a person set outside the
   * pre-work band is left as it is (`deriveOneAncestor`).
   *
   * What a horizon's status is derived from (its status, its members' statuses and its hold) is
   * compared with what this device last settled (device-local, in `meta`), and only a horizon
   * whose inputs moved re-derives: a write or a pull that changed none of them reads a constant
   * number of statements and writes nothing.
   */
  rederivePlanHolds(trigger: string, actor: string | null): void {
    const owed = this.planHoldsOwed();
    if (owed === null) return;
    const { settled, moved } = owed;
    for (const id of moved) {
      this.deriveHolders([id], trigger, actor, new Set([id]), { mayCloseStart: true, mayCancel: false });
      this.clearDerivedCompletion(id, actor);
    }
    const after = moved.length === 0 ? settled : this.planHoldInputs()!;
    this.stmt("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(PLAN_HOLDS_SETTLED_KEY, JSON.stringify(after));
  }

  /**
   * A horizon whose status derivation owns holds no completion time while it is open
   * (design/plan.md, "Accounting"). A pull can apply another device's derived reopen, which never
   * clears a completion time it did not stamp, and a re-derivation that leaves the status where
   * the pull put it writes nothing: a horizon two devices closed offline and a third reopened kept
   * a completion time on every device. A status still contested here is a person's to settle, and
   * its timestamps with it.
   */
  private clearDerivedCompletion(id: string, actor: string | null): void {
    const row = this.stmt("SELECT status, derived_status, completed_at FROM issues WHERE id = ?").get(id) as
      | { status: string; derived_status: string | null; completed_at: string | null }
      | undefined;
    if (row === undefined || row.derived_status === null || row.derived_status !== row.status) return;
    if (row.completed_at === null || this.categoryOf(row.status) === "done") return;
    const contested = this.stmt("SELECT 1 AS hit FROM sync_conflicts WHERE entity = 'issue' AND entity_id = ? AND field = 'status' AND resolved_at IS NULL")
      .get(id);
    if (contested !== undefined) return;
    const now = nowIso();
    this.stmt("UPDATE issues SET completed_at = NULL, updated_at = ? WHERE id = ?").run(now, id);
    this.journal.record({ entity: "issue", entityId: id, verb: "update", payload: { completed_at: null, updated_at: now }, actor });
  }

  /** Some horizon's status inputs moved since this device last settled them (`rederivePlanHolds`). */
  owesPlanHolds(): boolean {
    return this.planHoldsOwed() !== null;
  }

  /** The horizons whose inputs moved since the last settle, with every horizon's inputs now; null when nothing is owed. */
  private planHoldsOwed(): { settled: Record<string, string>; moved: string[] } | null {
    const settled = this.planHoldInputs();
    if (settled === null) return null;
    const before = this.stmt("SELECT value FROM meta WHERE key = ?").get(PLAN_HOLDS_SETTLED_KEY) as { value: string } | undefined;
    const known = before === undefined ? {} : (JSON.parse(before.value) as Record<string, string>);
    const moved = Object.keys(settled).filter((id) => known[id] !== settled[id]);
    if (moved.length === 0 && Object.keys(known).length === Object.keys(settled).length) return null;
    return { settled, moved };
  }

  /** Each listed horizon's derivation inputs as one string: its status, its members' statuses, its hold. Null with no horizon. */
  private planHoldInputs(): Record<string, string> | null {
    const horizons = this.db
      .prepare(`SELECT id, status, derived_status FROM issues WHERE ${LISTED_HORIZON} ORDER BY id`)
      .all() as Array<{ id: string; status: string; derived_status: string | null }>;
    if (horizons.length === 0) return null;
    const members = new Map<string, string[]>();
    for (const row of this.db
      .prepare(`SELECT m.milestone_id, m.issue_id, i.status FROM ${MILESTONE_MEMBERSHIP} m JOIN issues i ON i.id = m.issue_id ORDER BY m.issue_id`)
      .all() as Array<{ milestone_id: string; issue_id: string; status: string }>) {
      const list = members.get(row.milestone_id) ?? [];
      list.push(`${row.issue_id}=${row.status}`);
      members.set(row.milestone_id, list);
    }
    const holds = this.plan().holdsByHorizon();
    return Object.fromEntries(
      horizons.map((row) => [row.id, JSON.stringify([row.status, row.derived_status, holds.get(row.id) ?? 0, members.get(row.id) ?? []])]),
    );
  }

  /** Re-derive what holds these issues (their parents, their milestones), as a move of theirs would. */
  rederiveParents(issueIds: readonly string[], trigger: string, actor: string | null): void {
    this.journaled(() => this.deriveHolders(issueIds, trigger, actor, new Set()));
  }

  /**
   * True until this workspace has had its milestones brought up to the derivation that
   * reads their members, and false for the rest of a process in which the repair failed.
   *
   * A build before it left every milestone at whatever status it was given by hand, and
   * derivation only runs when something moves: a milestone whose members had all gone to
   * review before the upgrade would keep reading `backlog` until one of them moved again.
   * So the upgraded build re-derives every milestone once and stamps `meta` so it never runs
   * again: at the first mutating command on a workspace that does not synchronize
   * (`journaled`), and after the first pull that reaches the head on one that does
   * (`sync.ts`), so it derives from what every other device already holds.
   */
  private owesMilestoneRederive(): boolean {
    if (milestoneRepairFailed.has(this.db)) return false;
    const done = this.stmt("SELECT 1 AS hit FROM meta WHERE key = ?").get(MILESTONE_REDERIVE_KEY);
    if (done) return false;
    // A database a store was opened on before its migrations ran (a test, a repair path).
    const members = this.stmt("SELECT 1 AS hit FROM sqlite_master WHERE type = 'table' AND name = 'milestone_members'")
      .get();
    return members !== undefined;
  }

  /**
   * This workspace's journal is bound for the service: it has synchronized (a cursor, or an
   * epoch past the first), or this machine holds a connection to its repository. The same
   * rule the journal uses to decide that its queue will be sent (`boundForService`), and for
   * the same reason: whatever it writes goes out, on the next sync of this device or of a
   * re-connected one, whenever that is. So such a workspace repairs only in a sync, after its
   * pull reached the head. A workspace disconnected for good never does: its milestones keep
   * what the old build left until a member moves (`design/milestones.md`).
   */
  private synchronizes(): boolean {
    // A database a store was opened on before its migrations ran has no sync state at all.
    if (!this.stmt("SELECT 1 AS hit FROM sqlite_master WHERE type = 'table' AND name = 'sync_state'").get()) return false;
    const state = this.stmt("SELECT repository_id, epoch, cursor FROM sync_state WHERE id = 1").get() as
      | { repository_id: string | null; epoch: number; cursor: string | null }
      | undefined;
    if (!state) return false;
    if (state.epoch > 0 || state.cursor !== null) return true;
    if (!state.repository_id) return false;
    try {
      return existsSync(connectionPath(stapleHome(), state.repository_id));
    } catch {
      // `stapleHome` refuses a home it cannot resolve (see `resolveDeviceId`); `existsSync`
      // never throws. A home that cannot be resolved cannot say the workspace is not
      // connected, so the repair is left to a sync.
      return true;
    }
  }

  /**
   * The one-shot repair `owesMilestoneRederive` asks for, when it is owed: every milestone
   * re-derived by the same walk a member's transition runs, so each write is an ordinary
   * derived `status_changed` event and journaled operation, and travels like one. Returns how
   * many milestones moved. Idempotent: a second run finds nothing owed, and a run with the
   * stamp taken away finds every status already where derivation puts it.
   *
   * It may close a milestone whose members have all landed, `done` as a parent would have
   * closed then, but never writes `cancelled`: a milestone whose members were all cancelled
   * keeps its status until a member moves. The pre-work band is derivation's, as on any
   * parent, so a hand-set `todo` or `backlog` is re-derived; a status set by hand outside it,
   * or a gate, is left alone.
   *
   * A repair that throws is logged and skipped for the rest of the process, never rethrown:
   * the command that ran it is somebody's own write, and must not fail for a repair it did
   * not ask for. Its own mutation, so the throw takes back whatever it wrote.
   */
  rederiveEveryMilestone(): number {
    if (!this.owesMilestoneRederive()) return 0;
    try {
      return this.journal.run(() => this.rederiveEveryMilestoneInScope());
    } catch (error) {
      milestoneRepairFailed.add(this.db);
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`staple: could not re-derive milestone statuses (${detail}); skipped until staple runs again.`);
      return 0;
    }
  }

  private rederiveEveryMilestoneInScope(): number {
    const milestones = this.stmt("SELECT id, status FROM issues WHERE kind = ? ORDER BY created_at")
      .all(MILESTONE_KIND) as Array<{ id: string; status: string }>;
    let moved = 0;
    for (const milestone of milestones) {
      const row = this.stmt("SELECT id, kind FROM issues WHERE id = ?").get(milestone.id) as Pick<IssueRow, "id" | "kind">;
      const cause = this.latestInputMove(row);
      this.deriveHolders([milestone.id], cause.trigger, cause.actor, new Set([milestone.id]), {
        mayCloseStart: true,
        mayCancel: false,
      });
      const now = this.stmt("SELECT status FROM issues WHERE id = ?").get(milestone.id) as { status: string };
      if (now.status !== milestone.status) moved += 1;
    }
    this.stmt("INSERT INTO meta (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(MILESTONE_REDERIVE_KEY);
    return moved;
  }

  /**
   * What a repaired milestone names as the cause of its move, as a member's transition would:
   * the input whose status moved last, and the actor who moved it. The first input, and no
   * actor, when none of them has moved.
   */
  private latestInputMove(milestone: Pick<IssueRow, "id" | "kind">): { trigger: string; actor: string | null } {
    const inputs = this.derivationInputRows(milestone);
    if (inputs.length === 0) return { trigger: "", actor: null };
    const byId = new Map(inputs.map((row) => [row.id, row.identifier]));
    const latest = this.db
      .prepare(
        `SELECT issue_id, actor FROM events
          WHERE ${STATUS_MOVING_SQL}
            AND issue_id IN (${inputs.map(() => "?").join(",")})
          ORDER BY seq DESC LIMIT 1`,
      )
      .get(...inputs.map((row) => row.id)) as
      | { issue_id: string; actor: string | null }
      | undefined;
    if (!latest) return { trigger: inputs[0]!.identifier, actor: null };
    return { trigger: byId.get(latest.issue_id)!, actor: latest.actor };
  }

  /**
   * The walk: every issue whose status is derived from what moved, re-derived until the
   * answers stop changing.
   *
   * An issue reports to two kinds of holder — its parent, and the milestone it is a
   * member of — and those holders report to theirs. The walk first collects that whole
   * upward closure (breadth-first, cycle-proof, bounded), then derives it nearest-first,
   * PASS AFTER PASS until a pass writes nothing. One pass is not enough once milestones
   * are in the graph: an epic can hold both a task's epic and a milestone that holds the
   * task, so the epic is reached before the milestone it reads has moved. Repeating the
   * pass is what makes the result independent of the order the closure was found in.
   *
   * `start` ids are derived themselves only when they are in `selfDerive` (the milestones
   * a membership edit names); the issue that transitioned is the cause, never re-derived.
   */
  private deriveHolders(
    start: readonly string[],
    trigger: string,
    actor: string | null,
    selfDerive: ReadonlySet<string>,
    options: { mayCloseStart?: boolean; mayCancel?: boolean; childless?: boolean } = {},
  ): void {
    const now = this.journal.mutationAt();
    const order: string[] = [];
    const reached = new Set<string>(start);
    // Include finding targets before the first pass. A blocker container may itself
    // derive done in this pass, releasing its target in the same transaction.
    const holdersOf = this.db.prepare(
      `SELECT parent_id AS id FROM issues WHERE id = ? AND parent_id IS NOT NULL
        UNION ALL
       SELECT milestone_id AS id FROM ${MILESTONE_MEMBERSHIP} WHERE issue_id = ?
        UNION ALL
       SELECT r.blocked_id AS id FROM relations r JOIN issues f ON f.id = r.blocker_id
         JOIN issues p ON p.id = r.blocked_id
        WHERE r.type = 'blocks' AND f.id = ? AND f.origin_kind = 'finding'
          AND p.kind IN ('epic', 'milestone')`,
    );
    let frontier = [...start];
    for (let depth = 0; frontier.length > 0 && depth < MAX_TREE_DEPTH; depth += 1) {
      const next: string[] = [];
      for (const id of frontier) {
        for (const { id: holder } of holdersOf.all(id, id, id) as Array<{ id: string }>) {
          if (reached.has(holder)) continue;
          reached.add(holder);
          order.push(holder);
          next.push(holder);
        }
      }
      frontier = next;
    }
    const derived = [...start.filter((id) => selfDerive.has(id)), ...order];
    const read = this.stmt("SELECT * FROM issues WHERE id = ?");
    for (let pass = 0; pass <= derived.length; pass += 1) {
      let wrote = false;
      for (const id of derived) {
        const row = read.get(id) as unknown as IssueRow | undefined;
        if (!row) continue;
        const mayClose = !selfDerive.has(id) || options.mayCloseStart === true;
        const childless = selfDerive.has(id) && options.childless === true;
        if (this.deriveOneAncestor(row, trigger, actor, now, { mayClose, mayCancel: options.mayCancel, childless })) wrote = true;
      }
      if (!wrote) break;
    }
  }

  /**
   * What a parent's status is derived from: its children, and for a milestone its
   * members as well. A member is counted once even when it is also a child. A voided one is
   * neither: it should never have existed, so it says nothing about the work that should.
   */
  private derivationInputs(ancestor: Pick<IssueRow, "id" | "kind">): string[] {
    return this.derivationInputRows(ancestor).map((row) => row.status);
  }

  private derivationInputRows(
    ancestor: Pick<IssueRow, "id" | "kind">,
  ): Array<{ id: string; identifier: string; status: string; title: string }> {
    /**
     * Plans carry no derived status, and a plan-kind row is never an input to tracker work's:
     * an idea or a horizon that reached a task's subtree (a sync from a device without the
     * parent guard, say) must not move that task's status.
     */
    if (isPlanKind(ancestor.kind)) return [];
    const rows =
      ancestor.kind === MILESTONE_KIND
        ? this.db
            .prepare(
              `SELECT id, identifier, status, title, kind FROM issues
                WHERE origin_kind <> 'source_review' AND ${visibleSql(this.db)} AND (parent_id = ?
                   OR id IN (SELECT issue_id FROM ${MILESTONE_MEMBERSHIP} WHERE milestone_id = ?))
                ORDER BY created_at`,
            )
            .all(ancestor.id, ancestor.id)
        : this.stmt(`SELECT id, identifier, status, title, kind FROM issues WHERE parent_id = ? AND ${visibleSql(this.db)}`)
            .all(ancestor.id);
    const typed = (rows as Array<{ id: string; identifier: string; status: string; title: string; kind: string }>)
      .filter((row) => !isPlanKind(row.kind))
      .map(({ kind: _kind, ...row }) => row);
    if (ancestor.kind !== MILESTONE_KIND) return typed;
    /**
     * A milestone filed under an issue it also holds does not read that issue. The
     * ancestor already reads the milestone as its child, so reading it back would make
     * the two a loop that keeps each other `active` after the work under them landed.
     */
    const above = new Set<string>();
    let cursor = (this.stmt("SELECT parent_id FROM issues WHERE id = ?").get(ancestor.id) as
      | { parent_id: string | null }
      | undefined)?.parent_id ?? null;
    for (let depth = 0; cursor !== null && depth < MAX_TREE_DEPTH && !above.has(cursor); depth += 1) {
      above.add(cursor);
      cursor = (this.stmt("SELECT parent_id FROM issues WHERE id = ?").get(cursor) as
        | { parent_id: string | null }
        | undefined)?.parent_id ?? null;
    }
    return above.size === 0 ? typed : typed.filter((row) => !above.has(row.id));
  }

  /** One rung of the walk: decide, check permission, CAS, and log. */
  private deriveOneAncestor(
    ancestor: IssueRow,
    trigger: string,
    actor: string | null,
    now: string,
    options: { mayClose?: boolean; mayCancel?: boolean; childless?: boolean } = {},
  ): boolean {
    /**
     * A PARKED parent is immune, in both directions (STA-143).
     *
     * The gate is a statement by a human about this issue — the strongest kind
     * of statement in the reversibility law — so derivation may not speak over
     * it. Concretely: a child that is still in flight when the gate goes up
     * would otherwise derive the active rung and un-park the parent the moment
     * it moved, silently discarding the review.
     *
     * Stated as a CATEGORY (STA-140), not as the id `awaiting_approval`, so a
     * workspace that renamed the row or added a second gated status gets the
     * same immunity with no line changing here. And stated explicitly rather
     * than left to `isDerivationOwned` returning false — it would, since the
     * newest status-moving event on a parked parent is a plain `status_changed`
     * with no `derived` marker, but "only the gate's own transitions may leave
     * the gated category" is a rule of this feature, not an accident of what the
     * log happens to hold, and a rule nobody can see is a rule that gets
     * refactored away.
     */
    if (ancestor.pickup_hold || this.categoryOf(ancestor.status) === "gated") return false;
    // Nor is a voided one: nothing under it is its work until a person restores it.
    if (ancestor.voided_at) return false;
    // A ticket on a flow finishes, and goes on, by its own outcomes (`flow-outcomes.ts`).
    if (onFlow(this, ancestor)) return false;

    const inputs = this.derivationInputs(ancestor);
    let target = this.isHorizon(ancestor.id) ? this.deriveHorizonStatus(ancestor.id, inputs) : this.deriveStatusFromChildren(inputs);
    /**
     * Rung 0: no children, so nothing to report — unless the last one just moved away
     * (`childless`, `afterMove`). Then an open status derivation gave it reported children it
     * no longer has, and it goes back to the start of the band; the reversibility law below
     * still keeps a status a person set, and a closed parent stays closed.
     */
    if (target === null && options.childless && inputs.length === 0 && !this.isResolvedStatus(ancestor.status)) target = "workable";
    if (target === null) return false;

    /**
     * AN OPEN GATE OUTRANKS THE CLOSING RUNGS (STA-143 x STA-153).
     *
     * STA-153 made a parent close itself when its last child lands. STA-143 made
     * a parent something a human has to sign off. Where those meet, the human
     * wins: an issue whose gate is `pending` or `changes_requested` may not be
     * closed by rungs 5/6, because the review IS the remaining work and an
     * automatic `done` would answer the question the gate was asked to put to a
     * person.
     *
     * `pending` is already covered by the category immunity above — the parent
     * sits in the gated category while it waits. `changes_requested` is not, and
     * it is the case that matters: `requestChanges` deliberately moves the parent
     * back into the workable band so the work can resume, so the parent is in
     * `todo` with an unanswered gate on it, and the last child landing again
     * would otherwise close it out from under the reviewer who asked for the
     * changes. Re-gating is the resubmit loop; auto-closing would skip it.
     *
     * Only the CLOSING rungs are refused. Rungs 1-4 still apply, so a parent
     * with changes requested still reports that work has restarted underneath —
     * that is a report, and reports are what derivation is for.
     */
    // Child completion is not a decision on the source.
    if (target === "done" && ancestor.origin_kind === SOURCE_REVIEW_ORIGIN_KIND) return false;
    if ((target === "done" || target === "cancelled") && isActiveGate(ancestor.gate_state)) return false;
    // An external blocker holds the close without contributing to child progress.
    // Parent edges generated for children are already represented in the ladder.
    if ((target === "done" || target === "cancelled") && (ancestor.kind === "epic" || ancestor.kind === MILESTONE_KIND)
        && this.stmt(`SELECT 1 FROM relations r JOIN issues f ON f.id = r.blocker_id
          WHERE r.blocked_id = ? AND r.type = 'blocks' AND f.origin_kind = 'finding'
            AND f.status NOT IN ${this.resolvedSql()}
            AND NOT (f.block_parent_until_done = 1 AND f.parent_id IS r.blocked_id) LIMIT 1`).get(ancestor.id)) return false;
    // A membership edit reports, it never closes: see `rederiveMilestones`.
    if ((target === "done" || target === "cancelled") && options.mayClose === false) return false;
    // The upgrade's repair closes as `done` only: see `rederiveEveryMilestone`.
    if (target === "cancelled" && options.mayCancel === false) return false;

    /**
     * Everything below is stated in CATEGORIES (STA-140). The band, the
     * reversibility law and the write target were literal ids; they are now the
     * `unstarted`/`ready` pair, the ancestor's own category, and the FIRST
     * configured status of the target category — so a workspace that renamed
     * `blocked` to `waiting` derives into `waiting` without a line changing here.
     */
    const ancestorCategory = this.categoryOf(ancestor.status);
    const inPreWorkBand =
      ancestorCategory !== null && WORKABLE_CATEGORIES.includes(ancestorCategory);

    // The workable band is satisfied by either of its members.
    if (target === "workable" && inPreWorkBand) return false;
    /**
     * Entering the band writes the UNSTARTED status, never the READY one, and
     * that is the same decision as before under a different name: `ready` means
     * READY FOR PICKUP and heads the inbox, while an epic is never picked up —
     * its children are. Deriving epics into `ready` would seed the top of every
     * agent's queue with rows nobody should claim.
     */
    const next = this.primaryStatusFor(target === "workable" ? "unstarted" : target);
    if (next === ancestor.status) return false;

    // Reversibility law: outside the pre-work band, only what derivation set.
    if (!inPreWorkBand && !this.isDerivationOwned(ancestor)) return false;

    /**
     * `started_at` is stamped once and never rewound, so an epic that lights up,
     * goes quiet and lights up again keeps the instant work FIRST began under it.
     *
     * A derived `blocked` gets `blocked_transition_at` but explicitly NO
     * descriptor: `unblock_owner`/`unblock_action` are forced NULL, because the
     * fact belongs to the blocking child and the UI borrows it from there. Any
     * descriptor left over from an earlier manual block would be a stale lie, so
     * leaving `blocked` clears all three exactly as `updateIssue` does.
     *
     * A derived close stamps the SAME timestamp a manual one does —
     * `completed_at` for the done category, `cancelled_at` for cancelled — so
     * every consumer that reads "when did this finish" keeps working without
     * learning that a parent finishes differently from a leaf (STA-153).
     *
     * A derived RE-OPEN clears both, for the same reason the blocked descriptor
     * is cleared on the way out: a row that is open again while still carrying
     * the instant it completed is a stale lie, and derivation cleans up exactly
     * what derivation stamped.
     *
     * Nothing here touches `assignee`, `checkout_agent` or `checkout_at`. That
     * omission is the guard exemption made structural rather than promised.
     */
    const columns: Record<string, unknown> = {
      status: next,
      // Written with the status, so the row says derivation owns it (migration 017).
      derived_status: next,
      updated_at: now,
    };
    if (target === "active") columns.started_at = ancestor.started_at ?? now;
    const wasResolved = ancestorCategory !== null && RESOLVED_CATEGORIES.includes(ancestorCategory);
    if (target === "done") {
      columns.completed_at = now;
      if (wasResolved) columns.cancelled_at = null;
    } else if (target === "cancelled") {
      columns.cancelled_at = now;
      if (wasResolved) columns.completed_at = null;
    } else if (wasResolved) {
      columns.completed_at = null;
      columns.cancelled_at = null;
    }
    if (target === "blocked") {
      columns.blocked_transition_at = now;
      columns.unblock_owner = null;
      columns.unblock_action = null;
    } else if (ancestorCategory === "blocked" || ancestorCategory === "gated") {
      columns.blocked_transition_at = null;
      columns.unblock_owner = null;
      columns.unblock_action = null;
    }

    // Compare-and-swap on the status the decision was made from, and gate the
    // event on the write, so an event can never claim a transition that did not
    // land. `status_version` bumps because anyone holding an
    // `expectedStatusVersion` for this epic must be forced to re-read.
    // `RETURNING *` because a close has to hand the FRESH row to
    // `afterResolution` below — the row as it now is, not as it was decided from.
    // `RETURNING` reports the row before any trigger ran on it (migration 017's), so the row
    // handed on is read again once the statement is done.
    const assignments = Object.keys(columns).map((c) => `${c} = ?`).join(", ");
    const landed = this.db
      .prepare(
        `UPDATE issues SET ${assignments}, status_version = status_version + 1
          WHERE id = ? AND status = ? RETURNING id`,
      )
      .get(...(Object.values(columns) as never[]), ancestor.id, ancestor.status) as { id: string } | undefined;
    if (!landed) return false;
    const written = this.stmt("SELECT * FROM issues WHERE id = ?").get(landed.id) as unknown as IssueRow;

    /**
     * Reuses `status_changed` rather than minting a kind, for a concrete reason:
     * the UI timeline already renders `status_changed` as "status backlog →
     * in_progress", while an unknown kind falls to its fail-soft branch and
     * prints raw underscore-prose. Reuse renders correctly with no UI change;
     * `derived`/`derivedFrom` are additive, and they are what tells a consumer —
     * the timeline, the timing replay, and `isDerivationOwned` itself — that this
     * was not a human acting on the epic. The actor is the child's actor, because
     * they caused it.
     *
     * The marker names the RUNG that fired, not just "derived", so a timeline can
     * say why. `in_progress` keeps STA-79's exact `child_started` value: that
     * rung's behaviour did not change, so neither should its wire format.
     */
    this.emitEvent({
      kind: "status_changed",
      issueId: ancestor.id,
      actor,
      payload: {
        identifier: ancestor.identifier,
        from: ancestor.status,
        to: next,
        derived: DERIVED_MARKERS[target],
        derivedFrom: trigger,
      },
    });

    /**
     * A derived ancestor status is its own operation, on its own entity.
     *
     * It looks like part of the mutation that triggered it, and it is not: the
     * row that changed is a different issue, and a receiver applying the child's
     * operation would re-derive the parent locally anyway. Journalling it
     * separately is what makes the two devices agree about the parent even when
     * their derivation rules differ across a version skew — the operation says
     * what happened, not what to recompute.
     *
     * Declared after the compare-and-swap and gated on it, exactly as the event
     * is: an operation must never claim a transition that did not land.
     */
    this.journal.record({
      entity: "issue",
      entityId: ancestor.id,
      verb: "update",
      payload: {
        /**
         * Every column the compare-and-swap wrote — status, `status_version`, `updated_at`,
         * the timestamps and the blocked cycle — not the status alone: journaled as
         * `{ status, derived }`, the rest changed on this device only (measured on real
         * data), although every one of them is a synchronized field. `oneSpelling` in the
         * journal gives them their field names.
         */
        ...columns,
        status_version: written.status_version,
        derived: DERIVED_MARKERS[target],
        // A derived reopen says so too (`reopens`, `updateIssue`).
        ...(wasResolved && target !== "done" && target !== "cancelled" ? { reopens: true } : {}),
      },
      actor,
    });

    /**
     * A derived close is a resolution like any other, so it runs the WHOLE
     * resolution hook rather than a hand-picked half of it (STA-153):
     *
     *  - anything `blocks`-dependent on this epic is woken, because "the epic is
     *    done" is exactly the fact those dependents were waiting for, and an
     *    automatic close that skipped the wake would strand them;
     *  - the epic's OWN parent gets `children_complete` when this was its last
     *    open child, which is what makes the wake transitive up a chain that is
     *    closing itself level by level.
     *
     * It cannot recurse: `afterResolution` only emits events. The walk in
     * `recomputeAncestorStatuses` is what climbs, and it is bounded.
     */
    if (this.isResolvedStatus(next)) this.afterDerivedResolution(written);
    return true;
  }

  /** Surfaces notify for their explicit target. Parents closed by derivation or approval
   * have no such caller, and other connections must see the outer transaction commit first. */
  private afterDerivedResolution(row: IssueRow): void {
    this.afterResolution(row);
    if (this.slug) afterCommit(this.db, () => notifyHubResolvedSafe(this.slug, row.identifier, this.db));
  }

  /**
   * Fires after an issue reaches done/cancelled: dependency wakes + parent
   * completion. Called from the manual transition in `updateIssue` and from a
   * derived close in `deriveOneAncestor` — the two ways an issue can resolve.
   */
  private afterResolution(row: IssueRow): void {
    for (const dependent of this.dependentsOf(row.id)) {
      this.maybeEmitBlockersResolved(dependent);
    }
    /**
     * The completion wake goes to every holder the row reports to: its parent, and the
     * milestone it is a member of, whose inputs are its children and its members.
     */
    const holders = this.db
      .prepare(
        `SELECT id FROM issues WHERE id = ?
          UNION
         SELECT milestone_id AS id FROM ${MILESTONE_MEMBERSHIP} WHERE issue_id = ?`,
      )
      .all(row.parent_id ?? "", row.id) as Array<{ id: string }>;
    for (const { id: holderId } of holders) this.wakeIfChildrenComplete(holderId);
  }

  /** `children_complete` on an open holder whose every input has landed: its owner writes the summary. */
  private wakeIfChildrenComplete(holderId: string): void {
    const parent = this.stmt("SELECT * FROM issues WHERE id = ?").get(holderId) as unknown as IssueRow | undefined;
    if (!parent) return;
    const siblings = this.derivationInputRows(parent);
    const open = siblings.filter((s) => !this.isResolvedStatus(s.status));
    if (open.length === 0 && siblings.length > 0 && !this.isResolvedStatus(parent.status)) {
      this.emitEvent({
        kind: "children_complete",
        issueId: parent.id,
        payload: {
          identifier: parent.identifier,
          assignee: parent.assignee,
          children: siblings.map((s) => ({
            identifier: s.identifier,
            title: s.title,
            status: s.status,
          })),
        },
        dedupKey: childrenCompleteDedupKey(
          parent.id,
          siblings.map((s) => s.id),
        ),
      });
    }
  }

  // ---------- approval gates (STA-143) ----------

  /**
   * The gate on one issue, or null when none was ever requested.
   *
   * A read of stored columns, unlike `queuedBy` below which is a derivation.
   * Both are siblings of the issue on every surface, which is deliberate: a
   * caller looking at one row wants "is this parked" and "is this queued" side
   * by side, and conflating them into one field would lose the distinction
   * between holding a queue and standing in one.
   */
  gate(ref: string): IssueGate | null {
    return rowToGate(this.requireRow(ref));
  }

  /** One batched read of `gate` for a whole page. Absent id => absent key. */
  gateFor(issueIds: readonly string[]): Map<string, IssueGate> {
    const gates = new Map<string, IssueGate>();
    if (issueIds.length === 0) return gates;
    // Every gated row, then the asked-for ones: gates are few and partially indexed, and an
    // `IN` list of every open issue compiled a new statement per call.
    const wanted = new Set(issueIds);
    const rows = (this.stmt(
      `SELECT id, gate_state, gate_owner, gate_requested_by, gate_requested_at,
              gate_resolved_by, gate_resolved_at
         FROM issues
        WHERE gate_state IS NOT NULL`,
    ).all() as Array<{ id: string }>).filter((row) => wanted.has(row.id)) as Array<
      Pick<
        IssueRow,
        | "id"
        | "gate_state"
        | "gate_owner"
        | "gate_requested_by"
        | "gate_requested_at"
        | "gate_resolved_by"
        | "gate_resolved_at"
      >
    >;
    for (const row of rows) {
      const gate = rowToGate(row);
      if (gate) gates.set(row.id, gate);
    }
    return gates;
  }

  /**
   * The narrow projection the ancestor walks run against: one scan of the four
   * facts a gate walk needs, for the whole workspace.
   *
   * A recursive CTE per issue would be the textbook answer and is the wrong one
   * here. `queuedByFor` is called on every list, every inbox and every checkout,
   * usually for tens to hundreds of ids at once, and the ancestor chains overlap
   * almost completely — the same epic is the parent of everything on the page.
   * One narrow scan shared by the whole batch beats N walks through the b-tree,
   * and it is the same trade `claimActivityFor` and `worklogSummaryFor` already
   * make.
   */
  private gateWalkIndex(): GateWalkIndex {
    return this.inScope("gateWalkIndex", () => this.readGateWalkIndex());
  }

  private readGateWalkIndex(): GateWalkIndex {
    return this.readScope(() => {
    const rows = this.stmt(`SELECT id, parent_id, identifier, title, kind, status, gate_state, gate_owner, gate_requested_by, gate_released, gate_recalled_by, started_at, checkout_agent, flow_id, ${voidedSql(this.db)} AS hidden FROM issues`)
      .all() as Array<{
      id: string;
      parent_id: string | null;
      identifier: string;
      title: string;
      status: string;
      gate_state: string | null;
      gate_owner: string | null;
      gate_requested_by: string | null;
      gate_released: number;
      gate_recalled_by: string | null;
      started_at: string | null;
      checkout_agent: string | null;
      flow_id: string | null;
      kind: string;
      hidden: number;
    }>;
    const nodes = new Map<string, GateWalkNode>();
    for (const row of rows) {
      nodes.set(row.id, {
        id: row.id,
        parentId: row.parent_id,
        identifier: row.identifier,
        title: row.title,
        status: row.status as IssueStatus,
        // One left over on a ticket its flow has finished holds nothing: nobody could settle it (`assertGateHasSay`).
        gateState: isActiveGate(row.gate_state) && row.flow_id && this.isResolvedStatus(row.status) ? null : row.gate_state,
        gateOwner: row.gate_owner ?? "?",
        // Only on a milestone: that is the one row the run path gates (`RunStore.ensureGoalGate`).
        runGate: row.kind === MILESTONE_KIND && isGoalRunGate(row.gate_requested_by),
        released: row.gate_released === 1,
        recalledBy: row.gate_recalled_by ? JSON.parse(row.gate_recalled_by) : null,
        startedAt: row.started_at,
        claimedBy: row.checkout_agent,
        hidden: row.hidden === 1,
        hasChildren: false,
        hasOpenDescendant: false,
      });
    }

    /** Child ids in insertion order, which is `createChild` order — see `gateQueueOf`. */
    const children = new Map<string, string[]>();
    for (const row of rows) {
      if (!row.parent_id) continue;
      const parent = nodes.get(row.parent_id);
      if (!parent) continue;
      if (row.hidden !== 1) parent.hasChildren = true;
      const siblings = children.get(row.parent_id);
      if (siblings) siblings.push(row.id);
      else children.set(row.parent_id, [row.id]);
    }

    /**
     * `hasOpenDescendant` for every node, in one pass — NOT one subtree walk per
     * node.
     */
    for (const node of nodes.values()) {
      let cursor: string | null = node.parentId;
      if (!cursor || node.hidden || this.isResolvedStatus(node.status)) continue;
      const seen = new Set<string>([node.id]);
      let hops = 0;
      while (cursor && hops < MAX_TREE_DEPTH && !seen.has(cursor)) {
        seen.add(cursor);
        const ancestor = nodes.get(cursor);
        if (!ancestor || ancestor.hasOpenDescendant) break;
        ancestor.hasOpenDescendant = true;
        cursor = ancestor.parentId;
        hops += 1;
      }
    }

    return { nodes, children };
    });
  }

  /**
   * IS THIS ROW ELIGIBLE TO STAND IN A QUEUE AT ALL — VP's review, STA-154.
   *
   * Two rules, both learned from one screen on which neither held:
   *
   *  1. **A resolved row is never queued.** A queue is a queue of work still to
   *     do. Holding back something already finished releases nobody and blocks
   *     nobody, and a `done` row reading "Queued · awaiting VP on STA-119" is a
   *     claim the reviewer cannot act on. VP's snapshot had four of them under
   *     one parent, and they are what made the real queue unreadable.
   *
   *  2. **A parent that has children but nothing open underneath is not
   *     queued.** It has nothing to release, so approving it is a no-op — and a
   *     reviewer who ticks a no-op, approves it, and finds the row unchanged
   *     concludes the gate is broken. That was STA-122, exactly.
   *
   * The second rule is deliberately scoped to rows that HAVE children. An open
   * leaf also has an empty subtree, and it is the single most important thing a
   * gate holds: it IS the work. "Nothing open underneath" is only ever a
   * statement about a container.
   */
  private isQueueEligible(node: GateWalkNode): boolean {
    if (node.hidden || this.isResolvedStatus(node.status)) return false;
    if (node.hasChildren && !node.hasOpenDescendant) return false;
    return true;
  }

  /**
   * Which gate, if any, each of `issueIds` is QUEUED BEHIND.
   *
   * ## The walk
   *
   * Start at the issue and climb. The first ancestor holding an ACTIVE gate
   * (`GATE_QUEUEING_STATES`) is the answer. The issue's own gate is never the
   * answer — a parent holding a gate is not standing in its own queue — so the
   * search starts at `parent_id`.
   *
   * ## Release is a property of the SUBTREE, not of one row
   *
   * `gate_released` is set on the children a reviewer named, but a released
   * child's own descendants have to come with it: releasing STA-113 and leaving
   * its three subtasks queued behind the same gate would release nothing an
   * agent could actually work.
   *
   * So the walk carries a `released` flag upward. Any node on the path from the
   * issue to the gate — including the issue itself — that is flagged releases
   * everything below it from the NEXT gate encountered. The flag is then spent
   * (`released = false`) and the climb continues, because a release granted by
   * one reviewer says nothing about an OUTER gate somebody else is holding: a
   * child released from its epic's gate is still queued behind a gate on the
   * program above it.
   *
   * Bounded by `MAX_TREE_DEPTH` with a `seen` set, like every other walk in this
   * file: a corrupt `parent_id` cycle must not be the thing that hangs a list.
   */
  /** Whether any active-gated issue has a child. Uses partial `issues_gate_state_idx` + `issues_parent_idx`. */
  private queryHasGatedParent(): boolean {
    const row = this.stmt(
      `SELECT 1 FROM issues g
        WHERE g.gate_state IN ('pending', 'changes_requested')
          AND EXISTS (SELECT 1 FROM issues c WHERE c.parent_id = g.id)
        LIMIT 1`,
    ).get();
    return row !== undefined;
  }

  /**
   * Direct recursive SQL ancestor walk for small batches (`issueIds.length <= 64`) when
   * `gateWalkIndex` has not already been materialized in the current `readScope`.
   * Preserves exact `isQueueEligible` + `gate_released` + `gate_recalled_by` + `runGate`
   * + resolved-flow-gate semantics without scanning the entire `issues` table.
   */
  private queuedByForSmallBatch(issueIds: readonly string[]): Map<string, QueuedBy> {
    const queued = new Map<string, QueuedBy>();
    const uniqueIds = [...new Set(issueIds)];
    const rows = this.stmt(
      `WITH RECURSIVE anc(id, depth) AS (
         SELECT id, 0 FROM issues WHERE id IN (SELECT value FROM json_each(?))
         UNION
         SELECT i.parent_id, a.depth + 1
           FROM anc a
           JOIN issues i ON i.id = a.id
          WHERE i.parent_id IS NOT NULL AND a.depth < ?
       )
       SELECT DISTINCT i.id, i.parent_id, i.identifier, i.kind, i.status,
              i.gate_state, i.gate_owner, i.gate_requested_by,
              i.gate_released, i.gate_recalled_by, i.flow_id,
              ${voidedSql(this.db, "i")} AS hidden,
              EXISTS (
                SELECT 1 FROM issues c
                 WHERE c.parent_id = i.id AND ${visibleSql(this.db, "c")}
              ) AS has_children
         FROM anc
         JOIN issues i ON i.id = anc.id`,
    ).all(JSON.stringify(uniqueIds), MAX_TREE_DEPTH) as Array<{
      id: string;
      parent_id: string | null;
      identifier: string;
      kind: string;
      status: string;
      gate_state: string | null;
      gate_owner: string | null;
      gate_requested_by: string | null;
      gate_released: number;
      gate_recalled_by: string | null;
      flow_id: string | null;
      hidden: number;
      has_children: number;
    }>;

    const nodes = new Map(
      rows.map((row) => [
        row.id,
        {
          id: row.id,
          parentId: row.parent_id,
          identifier: row.identifier,
          status: row.status as IssueStatus,
          gateState:
            isActiveGate(row.gate_state) && row.flow_id && this.isResolvedStatus(row.status)
              ? null
              : row.gate_state,
          gateOwner: row.gate_owner ?? "?",
          runGate: row.kind === MILESTONE_KIND && isGoalRunGate(row.gate_requested_by),
          released: row.gate_released === 1,
          recalledBy: row.gate_recalled_by ? (JSON.parse(row.gate_recalled_by) as string[]) : null,
          hidden: row.hidden === 1,
          hasChildren: row.has_children === 1,
        },
      ]),
    );

    const candidates = new Map<string, QueuedBy>();
    for (const id of uniqueIds) {
      const self = nodes.get(id);
      if (!self || self.hidden || this.isResolvedStatus(self.status)) continue;
      let releaseDepth = self.released ? 0 : Infinity;
      let recalls: Map<string, number> | undefined;
      for (const gate of self.recalledBy ?? []) (recalls ??= new Map()).set(gate, 0);
      let cursor = self.parentId;
      const seen = new Set<string>([id]);
      let hops = 0;
      while (cursor && hops < MAX_TREE_DEPTH && !seen.has(cursor)) {
        seen.add(cursor);
        const node = nodes.get(cursor);
        if (!node) break;
        if (isActiveGate(node.gateState) && !node.runGate) {
          if (releaseDepth >= (recalls?.get(node.id) ?? Infinity)) {
            candidates.set(id, { identifier: node.identifier, owner: node.gateOwner });
            break;
          }
          releaseDepth = Infinity;
        } else if (node.released && releaseDepth === Infinity) {
          releaseDepth = hops + 1;
        }
        for (const gate of node.recalledBy ?? []) {
          if (!recalls?.has(gate)) (recalls ??= new Map()).set(gate, hops + 1);
        }
        cursor = node.parentId;
        hops += 1;
      }
    }

    if (candidates.size === 0) return queued;

    // Enforce rule 2 of isQueueEligible: a parent that has non-hidden children but no open
    // non-hidden descendant within MAX_TREE_DEPTH is not queued. Leaves skip recursion.
    const parentCandidates: string[] = [];
    for (const [id, gate] of candidates) {
      if (!nodes.get(id)!.hasChildren) {
        queued.set(id, gate);
      } else {
        parentCandidates.push(id);
      }
    }

    if (parentCandidates.length > 0) {
      const resolvedJson = JSON.stringify(this.settings().resolved);
      const openRoots = new Set(
        (
          this.stmt(
            `WITH RECURSIVE sub(root_id, id, depth) AS (
               SELECT parent_id, id, 1
                 FROM issues
                WHERE parent_id IN (SELECT value FROM json_each(?))
               UNION
               SELECT s.root_id, i.id, s.depth + 1
                 FROM issues i
                 JOIN sub s ON i.parent_id = s.id
                WHERE s.depth < ?
             )
             SELECT DISTINCT s.root_id
               FROM sub s
               JOIN issues i ON i.id = s.id
              WHERE ${visibleSql(this.db, "i")}
                AND i.id != s.root_id
                AND i.status NOT IN (SELECT value FROM json_each(?))`,
          ).all(JSON.stringify(parentCandidates), MAX_TREE_DEPTH, resolvedJson) as Array<{ root_id: string }>
        ).map((row) => row.root_id),
      );
      for (const id of parentCandidates) {
        if (openRoots.has(id)) queued.set(id, candidates.get(id)!);
      }
    }

    return queued;
  }

  queuedByFor(issueIds: readonly string[]): Map<string, QueuedBy> {
    const queued = new Map<string, QueuedBy>();
    if (issueIds.length === 0) return queued;
    if (this.readScopeDepth === 0) {
      if (!this.queryHasGatedParent()) return queued;
      return this.readScope(() => {
        if (issueIds.length <= 64) return this.queuedByForSmallBatch(issueIds);
        const index = this.readGateWalkIndex();
        for (const id of issueIds) {
          const answer = this.queuedByIn(index, id);
          if (answer) queued.set(id, answer);
        }
        return queued;
      });
    }
    // Only validate `total_changes()` when one of the memo keys is already cached;
    // a cold miss stamps once for the whole scope without redundant round-trips.
    if (this.scopeMemo.has("gateWalkIndex") || this.scopeMemo.has("hasGatedParent")) {
      this.refreshScopeMemo();
    }
    const existing = this.scopeMemo.get("gateWalkIndex") as GateWalkIndex | undefined;
    if (existing) {
      for (const id of issueIds) {
        const answer = this.queuedByIn(existing, id);
        if (answer) queued.set(id, answer);
      }
      return queued;
    }
    let active = this.scopeMemo.get("hasGatedParent") as boolean | undefined;
    if (active === undefined) {
      this.stampScopeMemo();
      active = this.queryHasGatedParent();
      this.scopeMemo.set("hasGatedParent", active);
    }
    if (!active) return queued;
    if (issueIds.length <= 64) return this.queuedByForSmallBatch(issueIds);
    const index = this.readGateWalkIndex();
    this.scopeMemo.set("gateWalkIndex", index);
    for (const id of issueIds) {
      const answer = this.queuedByIn(index, id);
      if (answer) queued.set(id, answer);
    }
    return queued;
  }

  /** The walk itself, against an index the caller already built. */
  private queuedByIn(index: GateWalkIndex, id: string): QueuedBy | null {
    const self = index.nodes.get(id);
    if (!self || !self.parentId) return null;
    // Eligibility comes FIRST. A resolved row and an emptied-out parent are not
    // queued no matter what stands above them — see `isQueueEligible`.
    if (!this.isQueueEligible(self)) return null;
    // The closest decision wins for each gate. A recalled leaf may later
    // acquire children, and another gate may open below the original one.
    let releaseDepth = self.released ? 0 : Infinity;
    let recalls: Map<string, number> | undefined;
    for (const gate of self.recalledBy ?? []) (recalls ??= new Map()).set(gate, 0);
    let cursor: string | null = self.parentId;
    const seen = new Set<string>([id]);
    let hops = 0;
    while (cursor && hops < MAX_TREE_DEPTH && !seen.has(cursor)) {
      seen.add(cursor);
      const node = index.nodes.get(cursor);
      if (!node) break;
      // A goal run's gate holds its milestone's close for review, not the milestone's children.
      if (isActiveGate(node.gateState) && !node.runGate) {
        if (releaseDepth >= (recalls?.get(node.id) ?? Infinity)) {
          return { identifier: node.identifier, owner: node.gateOwner };
        }
        // Released from THIS gate only. Keep climbing for an outer one.
        releaseDepth = Infinity;
      } else if (node.released && releaseDepth === Infinity) {
        releaseDepth = hops + 1;
      }
      for (const gate of node.recalledBy ?? []) {
        if (!recalls?.has(gate)) (recalls ??= new Map()).set(gate, hops + 1);
      }
      cursor = node.parentId;
      hops += 1;
    }
    return null;
  }

  /**
   * THE QUEUE THIS GATE IS HOLDING — the reviewer's checklist (STA-154).
   *
   * `queuedByFor` answers "is this row queued" for a page of rows. This answers
   * the reviewer's question from the other end: standing at the gate, what am I
   * actually deciding about? Both go through `queuedByIn`, so the checklist and
   * every row caption on the page cannot disagree about one ticket — which is
   * the whole reason this is a store method and not a filter in the browser.
   *
   * A row is in the queue when it is a descendant of `ref`, it is eligible
   * (open, and not a container with nothing open underneath), and the gate it
   * stands in is THIS one. That last clause is what stops an inner gate's
   * subtree appearing here: `store.approveGate` would happily release it — it
   * is a descendant — but the decision belongs to whoever holds the inner gate,
   * and offering it is offering to overrule them.
   *
   * The result is a flat PRE-ORDER list, and `depth` counts the LISTED chain
   * rather than the real one. A row whose real parent was skipped is re-parented
   * onto the nearest listed ancestor, because an indent under a row that is not
   * on screen is a hole, and a hole in a checklist is a decision nobody can
   * reason about. See `GateQueueEntry`.
   *
   * Answers `[]` rather than refusing when there is no active gate: the detail
   * panel asks this of every issue it renders.
   */
  gateQueueOf(ref: string): GateQueueEntry[] {
    const row = this.requireRow(ref);
    if (!isActiveGate(row.gate_state)) return [];
    const index = this.gateWalkIndex();

    const out: GateQueueEntry[] = [];
    const walk = (parentId: string, depth: number): void => {
      if (depth > MAX_TREE_DEPTH) return;
      for (const childId of index.children.get(parentId) ?? []) {
        const node = index.nodes.get(childId);
        if (!node) continue;
        const listed = this.queuedByIn(index, childId)?.identifier === row.identifier;
        if (listed) {
          out.push({
            id: node.id,
            identifier: node.identifier,
            title: node.title,
            status: node.status,
            parentId: node.parentId,
            depth,
          });
        }
        // Recurse either way. A skipped row may still have listed work beneath
        // it (a done parent with an open subtask), and that work is re-parented
        // onto this level rather than left indented under nothing.
        walk(childId, listed ? depth + 1 : depth);
      }
    };
    walk(row.id, 1);
    return out;
  }

  /** The leaves released by this gate. A nested gate owns its own release flags. */
  gateReleasesOf(ref: string): GateRelease[] {
    const gate = this.requireRow(ref);
    if (!isActiveGate(gate.gate_state)) return [];
    return this.gateReleasesIn(gate, this.gateWalkIndex());
  }

  private gateReleasesIn(gate: IssueRow, index: GateWalkIndex): GateRelease[] {
    if (isGoalRunGate(gate.gate_requested_by)) return [];
    const releases: GateRelease[] = [];
    const visit = (parent: string, inherited: boolean, depth: number): void => {
      if (depth > MAX_TREE_DEPTH) return;
      for (const id of index.children.get(parent) ?? []) {
        const node = index.nodes.get(id)!;
        if (isActiveGate(node.gateState) && !node.runGate) continue;
        const released = !node.recalledBy?.includes(gate.id) && (node.released || inherited);
        if (node.hasChildren || node.hidden) {
          visit(id, released, depth + 1);
        } else if (released) {
          const state = this.isResolvedStatus(node.status) ? "completed"
            : node.claimedBy ? "claimed"
            : node.startedAt || this.isActiveStatus(node.status) || this.categoryOf(node.status) === "review" ? "started"
            : "unstarted";
          releases.push({ id, identifier: node.identifier, title: node.title, inherited: !node.released,
            state, claimedBy: node.claimedBy });
        }
      }
    };
    visit(gate.id, false, 1);
    return releases;
  }

  /** Validate the entire selection under the same write lock as checkout. */
  recallGate(ref: string, children: readonly string[], actor: string, expectedRequestedAt?: string, expectedOwner?: string): Issue {
    return this.journaled(() => {
      const gate = this.requireTarget(ref);
      if (!isActiveGate(gate.gate_state)) throw new StapleError("conflict", "This gate is no longer active.");
      assertExpectedGate(gate, gate.gate_state!, expectedRequestedAt);
      if (expectedOwner !== undefined && gate.gate_owner !== expectedOwner) {
        throw new StapleError("conflict", "The gate owner changed. Refresh before recalling approvals.");
      }
      if (children.length === 0) throw new StapleError("validation", "Select unstarted tickets to recall.");
      // A read scope can predate a checkout committed by another connection.
      const index = this.readGateWalkIndex();
      const releases = new Map(this.gateReleasesIn(gate, index).map(entry => [entry.id, entry]));
      const ids = new Set(children.map(child => this.requireTarget(child).id));
      for (const id of ids) {
        if (releases.get(id)?.state !== "unstarted") {
          throw new StapleError("conflict", "Recall requires unstarted tickets released by this gate. Refresh the selection.");
        }
      }
      const now = this.journal.mutationAt();
      for (const id of ids) {
        const entry = releases.get(id)!;
        this.stmt("UPDATE issues SET gate_released = 0, gate_recalled_by = ?, updated_at = ? WHERE id = ?")
          .run(JSON.stringify([...(index.nodes.get(id)!.recalledBy ?? []), gate.id]), now, id);
        this.emitEvent({
          kind: "gate_child_recalled", issueId: id, actor,
          payload: { identifier: entry.identifier, gate: gate.identifier, owner: gate.gate_owner, inherited: entry.inherited },
        });
      }
      return this.toIssue(gate);
    });
  }

  /** Reapproval clears only this reviewer's exceptions, including inherited ones. */
  private clearGateRecalls(gateId: string, now: string, roots?: readonly string[]): void {
    const rows = this.stmt("SELECT id, gate_recalled_by FROM issues WHERE gate_recalled_by IS NOT NULL")
      .all() as Array<{ id: string; gate_recalled_by: string }>;
    if (!rows.length) return;
    const selected = roots && new Set(roots.flatMap(root => [root, ...this.descendantIds(root)]));
    for (const row of rows) {
      if (selected && !selected.has(row.id)) continue;
      const gates: string[] = JSON.parse(row.gate_recalled_by);
      if (!gates.includes(gateId)) continue;
      const remaining = gates.filter(id => id !== gateId);
      this.stmt("UPDATE issues SET gate_recalled_by = ?, updated_at = ? WHERE id = ?")
        .run(remaining.length ? JSON.stringify(remaining) : null, now, row.id);
    }
  }

  /** Single-issue `queuedByFor`. Accepts any ref the rest of the store accepts. */
  queuedBy(ref: string): QueuedBy | null {
    const row = this.requireRow(ref);
    return this.queuedByFor([row.id]).get(row.id) ?? null;
  }

  /** Every descendant id of `rootId`, bounded like every other walk here. */
  private descendantIds(rootId: string): string[] {
    const out: string[] = [];
    let frontier = [rootId];
    const seen = new Set<string>([rootId]);
    for (let depth = 0; depth < MAX_TREE_DEPTH && frontier.length > 0; depth += 1) {
      const rows = this.db
        .prepare(
          `SELECT id FROM issues WHERE parent_id IN (${frontier.map(() => "?").join(",")})`,
        )
        .all(...(frontier as never[])) as Array<{ id: string }>;
      frontier = [];
      for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        out.push(row.id);
        frontier.push(row.id);
      }
    }
    return out;
  }

  /**
   * Park a parent behind a human review gate.
   *
   * Refusals, both deliberate:
   *
   *  - **No children.** A gate exists to queue the work underneath it. On a leaf
   *    there is nothing to queue, and the thing the caller actually wants is
   *    `in_review` — which already means "finished, waiting on a human" and
   *    already ranks READY in the inbox. Two statuses that mean review with no
   *    way to tell which one you need is exactly the confusion this refusal
   *    prevents.
   *    A MILESTONE with members is not a leaf: its gate is a person's sign-off
   *    on the goal, and it is what keeps the milestone from closing itself
   *    when its last member lands (`deriveOneAncestor`). What it queues is
   *    what any gate queues, the tree beneath it by `parent_id`, and nothing
   *    through membership: members are other issues' work, planned rather
   *    than parented (design/milestones.md), and they stay workable, which is
   *    what lets a goal run gate its milestone at the start and keep working
   *    the members (design/runs.md "Goal mode").
   *  - **A gate that is still PENDING.** Re-gating would move the owner out
   *    from under a reviewer who has not answered yet.
   *
   * Note which state is NOT refused: `changes_requested`. That is the main loop
   * of this whole feature — the reviewer said "fix it", somebody fixed it, and
   * `staple gate` again is how it goes back for a re-read. Refusing it would
   * leave a subtree queued behind an objection with no way to answer it. An
   * `approved` gate can be re-gated too; that is simply a new review cycle.
   *
   * The claim is cleared. Nobody is working a parked parent by definition, and
   * leaving `checkout_agent` set would make the epic accrue idle time and show
   * up as a stale claim somebody should steal — the precise misreading (STA-108
   * sitting in_progress for 56 minutes while it waited on a human) that this
   * whole feature exists to end. `assignee` is left alone: who owns the work is
   * still true while it waits.
   */
  gateIssue(
    ref: string,
    opts: { owner: string; comment?: string; requestedBy?: string },
    actor?: string | null,
  ): Issue {
    const owner = opts.owner?.trim();
    // Who asked, when it is not the actor: a goal run's marker (`goalRunGateRequester`), which
    // only the run path passes; an actor may not claim the reserved prefix itself.
    assertNotReservedActor(actor);
    const requestedBy = opts.requestedBy ?? actor ?? null;
    if (!owner) {
      throw new StapleError("validation", "gate requires --owner: name the human who must approve");
    }
    return this.journaled(() => {
      const row = this.requireTarget(ref);
      if (this.isPlanIssue(row.kind)) throw planKindRefusal(row, "gated");
      if (onFlow(this, row)) throw flowDecidesRefusal(row);
      if (this.isResolvedStatus(row.status)) {
        throw new StapleError(
          "conflict",
          `Cannot gate ${row.identifier}: it is already ${row.status}.`,
          { currentStatus: row.status },
        );
      }
      /**
       * WHERE THE GATE PARKS ITS PARENT IS A CONFIGURATION QUESTION (STA-140).
       *
       * The first status in the `gated` category, which on a default workspace
       * is `awaiting_approval`. Resolved before the write so a workspace that
       * has no gated status fails HERE, with `primaryStatusFor`'s sentence
       * naming the command that fixes it, rather than writing an id the
       * workspace does not have and failing a validation somewhere downstream.
       */
      const parkedStatus = this.primaryStatusFor("gated");
      const children = (
        this.stmt(`SELECT id FROM issues WHERE parent_id = ? AND ${visibleSql(this.db)}`).all(row.id) as Array<{
          id: string;
        }>
      ).length;
      const members =
        row.kind === MILESTONE_KIND
          ? (this.db.prepare(`SELECT COUNT(*) AS n FROM ${MILESTONE_MEMBERSHIP} m JOIN issues i ON i.id = m.issue_id WHERE m.milestone_id = ? AND ${visibleSql(this.db, "i")}`).get(row.id) as { n: number }).n
          : 0;
      // A goal run's gate may stand on an empty milestone: it exists to hold the close.
      if (children === 0 && members === 0 && !(row.kind === MILESTONE_KIND && isGoalRunGate(requestedBy))) {
        throw new StapleError(
          "validation",
          row.kind === MILESTONE_KIND
            ? `Cannot gate ${row.identifier}: it has no members and no children, so there is nothing to review. Add members first (staple milestone add ${row.identifier} <ref>).`
            : `Cannot gate ${row.identifier}: it has no children, so there is nothing to queue. Use \`staple status ${row.identifier} in_review\` for a leaf awaiting a human.`,
        );
      }
      /**
       * A pending gate is not replaced, except a goal run's by a person: their gate wins over
       * the run's (it holds the milestone's children and stops the run `gate_pending`), and the
       * run never re-gates over a pending gate (`RunStore.ensureGoalGate`).
       */
      const personOverRun = row.kind === MILESTONE_KIND && isGoalRunGate(row.gate_requested_by) && !isGoalRunGate(requestedBy);
      if (row.gate_state === "pending" && !personOverRun) {
        throw new StapleError(
          "conflict",
          `${row.identifier} is already gated, awaiting ${row.gate_owner ?? "?"}. Resolve that gate before opening another.`,
          { currentStatus: row.status, gateState: row.gate_state, gateOwner: row.gate_owner },
        );
      }
      const now = this.journal.mutationAt();
      const updated = this.stmt(`UPDATE issues SET
             status = ?,
             status_version = status_version + 1,
             gate_state = 'pending',
             gate_owner = ?,
             gate_requested_by = ?,
             gate_requested_at = ?,
             gate_resolved_by = NULL,
             gate_resolved_at = NULL,
             checkout_agent = NULL,
             checkout_at = NULL,
             unblock_owner = NULL, unblock_action = NULL, blocked_transition_at = NULL,
             updated_at = ?
           WHERE id = ? RETURNING *`)
        .get(parkedStatus, owner, requestedBy, now, now, row.id) as unknown as IssueRow;

      /**
       * TWO events, and the pairing is load-bearing.
       *
       * `status_changed` keeps the timing replay exact: every status-writing
       * site in this file must emit a kind in `STATUS_MOVING_EVENT_KINDS`, or
       * the replay silently stops explaining the row and every affected issue
       * degrades to `approximate` with nothing going red. Emitting the status
       * move under the kind that already means "status moved" costs nothing and
       * needs no new case in `statusAfterEvent`.
       *
       * `gate_requested` carries the SEMANTICS — who was asked, by whom — which
       * `status_changed` has no field for and no business inventing one for.
       */
      this.emitEvent({
        kind: "status_changed",
        issueId: row.id,
        actor,
        payload: { identifier: row.identifier, from: row.status, to: parkedStatus },
      });
      this.emitEvent({
        kind: "gate_requested",
        issueId: row.id,
        actor,
        payload: {
          identifier: row.identifier,
          owner,
          previousStatus: row.status,
          previousHolder: row.checkout_agent,
        },
      });
      /**
       * Two events, one operation. The pairing of `status_changed` and
       * `gate_requested` exists so the timing replay and the semantics each have
       * a home locally; on the wire this is one thing that happened to one
       * issue, and journalling it twice would make a receiver apply it twice.
       */
      this.journal.record({
        entity: "issue",
        entityId: row.id,
        verb: "update",
        payload: this.movedColumns(updated),
        actor: actor ?? null,
      });
      // Parked by a gate: the claim is cleared, which ends a checked-out parent's attempt.
      this.attempts().statusMoved(row, this.factsOf(row), this.categoryOf(row.status), "gated", actor ?? null);
      if (opts.comment) {
        this.insertComment(row.id, actor ?? "unknown", actor ? "agent" : "system", opts.comment);
      }
      // Transition site 6 of 7: parking a parent changes its status, so its own
      // ancestors have to be recomputed like any other transition. The gated row
      // reaches their ladder at rung 4 — an approval nobody has given is not
      // work anyone can pick up — so a grandparent with nothing else open reads
      // `blocked`, never `done` (see deriveStatusFromChildren).
      this.recomputeAncestorStatuses(updated, actor ?? null);
      return this.toIssue(updated);
    });
  }

  /**
   * Resolve a gate by approving it — wholly, or one named child at a time.
   *
   * ## Whole-gate approve
   *
   * The gate becomes `approved`, every descendant's `gate_released` is reset to
   * 0 (the per-child flags have done their job and a stale one would leak into
   * the NEXT gate cycle), and the parent's status is re-derived from its
   * children by the ordinary ladder — so an epic whose children are all backlog
   * comes back as `backlog`, not as whatever it happened to be before it was
   * parked. With nothing open underneath, it lands in `todo`: the work is
   * approved and somebody should close it, which is a pickup-able fact.
   *
   * ## Per-child approve
   *
   * Each named ref must be a DESCENDANT of the gated issue — approving a
   * stranger's ticket "as part of" this gate is a typo, not an intention, and
   * refusing it is cheaper than explaining the released row later. The parent
   * stays parked and the gate stays active, which is the entire point: the
   * reviewer is letting one thread proceed, not ending the review.
   *
   * ## What "an active gate" means here
   *
   * Both `pending` and `changes_requested` are accepted. Requesting changes does
   * not end the review — the children are still queued behind it (see
   * `GATE_QUEUEING_STATES`) — so approve has to be able to end it, or a reviewer
   * who asks for changes has trapped the subtree until somebody opens a whole
   * new gate cycle.
   */
  approveGate(
    ref: string,
    opts: { children?: readonly string[]; comment?: string; person?: PersonDecision; expectGateState?: string; expectGateRequestedAt?: string } = {},
    actor?: string | null,
  ): Issue {
    const via = opts.person ? { via: opts.person.via } : {};
    const commentAuthorType = opts.person ? "user" : actor ? "agent" : "system";
    return this.journaled(() => {
      const row = this.requireTarget(ref);
      this.assertGateHasSay(row, opts);
      assertExpectedGate(row, opts.expectGateState, opts.expectGateRequestedAt);
      if (!isActiveGate(row.gate_state)) {
        throw new StapleError(
          "conflict",
          row.gate_state === "approved"
            ? `${row.identifier} has no gate awaiting approval — it was already approved${row.gate_resolved_by ? ` by ${row.gate_resolved_by}` : ""}.`
            : `${row.identifier} has no gate to approve. Park it first with \`staple gate ${row.identifier} --owner <who>\`.`,
          { currentStatus: row.status, gateState: row.gate_state },
        );
      }
      const now = this.journal.mutationAt();

      if (opts.children && opts.children.length > 0) {
        const descendants = new Set(this.descendantIds(row.id));
        const selectedIds: string[] = [];
        const released: string[] = [];
        for (const childRef of opts.children) {
          const child = this.requireTarget(childRef);
          if (!descendants.has(child.id)) {
            throw new StapleError(
              "validation",
              `${child.identifier} is not underneath ${row.identifier}, so this gate cannot release it.`,
              { identifier: child.identifier, gate: row.identifier },
            );
          }
          this.stmt("UPDATE issues SET gate_released = 1, updated_at = ? WHERE id = ?")
            .run(now, child.id);
          selectedIds.push(child.id);
          released.push(child.identifier);
          this.emitEvent({
            kind: "gate_child_approved",
            issueId: child.id,
            actor,
            payload: { identifier: child.identifier, gate: row.identifier, owner: row.gate_owner, ...via },
          });
        }
        this.clearGateRecalls(row.id, now, selectedIds);
        if (opts.comment) {
          this.insertComment(row.id, actor ?? "unknown", commentAuthorType, opts.comment, gateDecisionKey());
        }
        // The parent does not move: partial approval is not resolution. Re-read
        // so the caller sees the row as it now stands rather than as it was.
        return this.toIssue(this.requireRow(row.id));
      }

      // ---- whole-gate approve ----
      this.clearGateRecalls(row.id, now);
      const descendants = this.descendantIds(row.id);
      if (descendants.length > 0) {
        this.db
          .prepare(
            `UPDATE issues SET gate_released = 0, updated_at = ?
              WHERE gate_released = 1 AND id IN (${descendants.map(() => "?").join(",")})`,
          )
          .run(now, ...(descendants as never[]));
      }

      // One gated before it was put on a flow opens to be worked: its children do not finish it.
      const derived = onFlow(this, row) ? null : this.deriveStatusFromChildren(this.derivationInputs(row));
      /**
       * WHERE AN APPROVED PARENT LANDS.
       *
       * The ladder decides, because "what does this parent's own work look like
       * now" is exactly the ladder's question and the gate has stopped being the
       * answer to it. Three cases and each is deliberate:
       *
       *  - The ladder declines (rung 0: no children at all). Its "leave it
       *    alone" answer is not available to us — leaving it alone means leaving
       *    it parked, which is precisely the state this call exists to clear —
       *    so the READY status, the same landing request-changes uses. `gate`
       *    refuses a childless issue, so this is only reachable if the children
       *    were reparented or deleted while the gate was open.
       *  - The workable band, which enters at the UNSTARTED status for the same
       *    reason rung 3 does: an epic is never picked up, its children are.
       *  - Anything else, including `done` and `cancelled` (STA-153). A gate
       *    whose whole subtree landed while the reviewer was reading it SHOULD
       *    close on approval — that is the normal auto-close rule resuming the
       *    moment the human answers, and the auto-close guard in
       *    `deriveOneAncestor` is scoped to gates that are still OPEN precisely
       *    so that this one is not.
       */
      const next: IssueStatus =
        derived === null
          ? this.primaryStatusFor("ready")
          : this.primaryStatusFor(derived === "workable" ? "unstarted" : derived);
      const nextCategory = this.categoryOf(next);
      if (nextCategory === "done" && row.origin_kind === SOURCE_REVIEW_ORIGIN_KIND) assertReviewAnswered(this, row.origin_id);

      const updated = this.stmt(`UPDATE issues SET
             status = ?,
             status_version = status_version + 1,
             gate_state = 'approved',
             gate_resolved_by = ?,
             gate_resolved_at = ?,
             gate_released = 0,
             started_at = CASE WHEN ? = 1 THEN COALESCE(started_at, ?) ELSE started_at END,
             blocked_transition_at = CASE WHEN ? = 1 THEN ? ELSE NULL END,
             completed_at = CASE WHEN ? = 1 THEN ? ELSE completed_at END,
             cancelled_at = CASE WHEN ? = 1 THEN ? ELSE cancelled_at END,
             unblock_owner = NULL, unblock_action = NULL,
             updated_at = ?
           WHERE id = ? RETURNING *`)
        .get(
          next,
          actor ?? null,
          now,
          nextCategory === "active" ? 1 : 0,
          now,
          nextCategory === "blocked" ? 1 : 0,
          now,
          nextCategory === "done" ? 1 : 0,
          now,
          nextCategory === "cancelled" ? 1 : 0,
          now,
          now,
          row.id,
        ) as unknown as IssueRow;

      this.emitEvent({
        kind: "status_changed",
        issueId: row.id,
        actor,
        payload: { identifier: row.identifier, from: row.status, to: next },
      });
      this.emitEvent({
        kind: "gate_approved",
        issueId: row.id,
        actor,
        payload: {
          identifier: row.identifier,
          owner: row.gate_owner,
          releasedDescendants: descendants.length,
          to: next,
          ...via,
        },
      });
      this.journal.record({
        entity: "issue",
        entityId: row.id,
        verb: "update",
        payload: this.movedColumns(updated),
        actor: actor ?? null,
      });
      noteStatusWrite(this, row, next, actor ?? null);
      if (opts.comment) {
        this.insertComment(row.id, actor ?? "unknown", commentAuthorType, opts.comment, gateDecisionKey());
      }
      /**
       * An approval that CLOSES the parent is a resolution like any other, so it
       * runs the whole hook before the walk, in the order STA-153 established:
       * dependents of a just-finished epic get woken, and the level above gets
       * its own `children_complete` before `recomputeAncestorStatuses` closes
       * it — the reverse order swallows the wake exactly when it matters.
       */
      if (this.isResolvedStatus(next)) this.afterDerivedResolution(updated);
      // Transition site 7 of 7 — unparking is a transition like any other.
      this.recomputeAncestorStatuses(updated, actor ?? null);
      return this.toIssue(updated);
    });
  }

  /**
   * A ticket on a flow is approved and sent back by its outcomes. A gate it was behind before the flow
   * took it on answers for it only while it still parks it (`gated`); once the ticket is worked, the gate
   * is left over and settles nothing. What it does do until the ticket is finished is hold the tickets
   * under it, and a person lets those through by name.
   */
  private assertGateHasSay(row: IssueRow, { children, person }: { children?: readonly string[]; person?: PersonDecision } = {}): void {
    if (!onFlow(this, row) || (isActiveGate(row.gate_state) && this.categoryOf(row.status) === "gated")) return;
    if (!isActiveGate(row.gate_state) || !children?.length) throw flowDecidesRefusal(row);
    if (person) return;
    throw new StapleError("validation", `Only a person lets tickets through the gate ${row.identifier} was behind before its flow took it on: staple approve ${row.identifier} --children ${children.join(",")} --person`, { ref: row.identifier });
  }

  /**
   * Resolve a gate by sending it back with a comment.
   *
   * The comment is MANDATORY, and it is stored as a real comment rather than
   * only as event payload. A reviewer's objection is the single most important
   * thing anyone picking this ticket up next needs to read, and event payloads
   * are not where anyone reads. It rides in the `gate_changes_requested` event
   * too, so a timeline can render the objection inline without a second query.
   *
   * The parent returns to `todo` — pickable by ANYONE, with no automatic
   * re-checkout of whoever last held it. Nobody is woken up; the work simply
   * becomes available again with the reviewer's note attached.
   *
   * The children STAY QUEUED. See `GATE_QUEUEING_STATES` for why: "changes
   * requested" is not "released", and draining the queue on an objection is the
   * opposite of what the reviewer asked for.
   */
  requestChanges(ref: string, opts: { comment: string; person?: PersonDecision; expectGateState?: string; expectGateRequestedAt?: string }, actor?: string | null): Issue {
    const comment = opts.comment?.trim();
    if (!comment) {
      throw new StapleError(
        "validation",
        "request-changes requires a comment (-m): say what has to change, or approve instead.",
      );
    }
    return this.journaled(() => {
      const row = this.requireTarget(ref);
      this.assertGateHasSay(row);
      assertExpectedGate(row, opts.expectGateState, opts.expectGateRequestedAt);
      if (!isActiveGate(row.gate_state)) {
        throw new StapleError(
          "conflict",
          `${row.identifier} has no gate awaiting a decision. Park it first with \`staple gate ${row.identifier} --owner <who>\`.`,
          { currentStatus: row.status, gateState: row.gate_state },
        );
      }
      const now = this.journal.mutationAt();
      // The READY status of this workspace, not the literal `todo` — the same
      // resolution `release` makes, for the same reason: this row is now
      // somebody's to pick up.
      const next = this.primaryStatusFor("ready");
      const updated = this.stmt(`UPDATE issues SET
             status = ?,
             status_version = status_version + 1,
             gate_state = 'changes_requested',
             gate_resolved_by = ?,
             gate_resolved_at = ?,
             checkout_agent = NULL,
             checkout_at = NULL,
             unblock_owner = NULL, unblock_action = NULL, blocked_transition_at = NULL,
             updated_at = ?
           WHERE id = ? RETURNING *`)
        .get(next, actor ?? null, now, now, row.id) as unknown as IssueRow;

      this.emitEvent({
        kind: "status_changed",
        issueId: row.id,
        actor,
        payload: { identifier: row.identifier, from: row.status, to: next },
      });
      this.emitEvent({
        kind: "gate_changes_requested",
        issueId: row.id,
        actor,
        payload: { identifier: row.identifier, owner: row.gate_owner, comment, ...(opts.person ? { via: opts.person.via } : {}) },
      });
      this.journal.record({
        entity: "issue",
        entityId: row.id,
        verb: "update",
        payload: this.movedColumns(updated),
        actor: actor ?? null,
      });
      noteStatusWrite(this, row, next, actor ?? null);
      this.insertComment(row.id, actor ?? "unknown", opts.person ? "user" : actor ? "agent" : "system", comment, gateDecisionKey());
      this.recomputeAncestorStatuses(updated, actor ?? null);
      return this.toIssue(updated);
    });
  }

  /**
   * How the decision the gate stands on was made: its state, who it is recorded under and when
   * (the gate's own columns, which sync), and the view a person made it from (`via`, null for
   * a decision through approve_task, request_changes, the CLI or the web UI). null while the
   * gate is pending or was never decided.
   *
   * `via` rides on the `gate_approved` / `gate_changes_requested` event, and events do not
   * replicate. So it is taken only from the event that IS this decision: same state, same
   * actor, same instant as `gate_resolved_by` / `gate_resolved_at`. A decision pulled from
   * another device has no such event here and reads `via: null`, never the mark of an older
   * cycle's click; the comment the click wrote carries the mark on every device.
   */
  gateDecision(ref: string): GateDecision | null {
    const row = this.requireRow(ref);
    if (row.gate_state !== "approved" && row.gate_state !== "changes_requested") return null;
    const kind = row.gate_state === "approved" ? "gate_approved" : "gate_changes_requested";
    const event = this.db
      .prepare(
        `SELECT actor, payload, created_at FROM events
          WHERE issue_id = ? AND kind = ?
          ORDER BY ${EVENT_ORDER_DESC} LIMIT 1`,
      )
      .get(row.id, kind) as { actor: string | null; payload: string; created_at: string } | undefined;
    let via: string | null = null;
    if (event && event.actor === row.gate_resolved_by && event.created_at === row.gate_resolved_at) {
      try {
        const value = (JSON.parse(event.payload) as Record<string, unknown>).via;
        if (typeof value === "string" && value !== "") via = value;
      } catch {
        // An unreadable payload is a decision with no view recorded.
      }
    }
    return { state: row.gate_state, by: row.gate_resolved_by, via, at: row.gate_resolved_at ?? "" };
  }

  // ---------- update ----------

  /**
   * Re-estimate one issue without touching anything else — the ONE store method behind
   * `staple estimate`, MCP `set_estimate` and the HTTP `estimate` action.
   *
   * It exists because the only other path, a same-status `updateIssue`, made a caller
   * restate a status it did not mean to change. That path still works and is not routed
   * through here: a status move with an estimate is one transaction, and splitting it
   * would be two operations.
   *
   * ## No value is not a clear
   *
   * `seconds` is REQUIRED: a number sets, null clears, and undefined is refused rather
   * than read as either. Each surface keeps the same property its own way — the CLI
   * clears only on `--clear`, MCP and HTTP only on an explicit JSON null — so nothing an
   * unset variable or a dropped key produces erases an estimate.
   *
   * ## Idempotent by value, not by key
   *
   * The write is an absolute set, so repeating it cannot compound. A write of the value
   * the issue already carries is a no-op: no row write, no journal operation (so nothing
   * to sync), no `estimate_changed` event and no `updated_at` bump, and the result says
   * `changed: false`. No idempotency key is taken — keys exist on creates and comments,
   * where a repeat would duplicate a row; here it cannot.
   *
   * ## Guards: the ones a status write has, no more
   *
   * `updateIssue` does not ask who holds the claim, and a same-status write is allowed in
   * every status (gated and resolved included), so this does not either: any actor may
   * re-estimate any issue, and the event names who did. The claim, the status and the
   * attempt ledger are untouched — an attempt's `estimateAtStart` stays what it read at
   * its start. A change goes through `updateIssue` inside this scope, so its journal
   * payload and its `estimate_changed` event are exactly the old path's.
   */
  setEstimate(ref: string, seconds: number | null, actor?: string | null): SetEstimateResult {
    if (seconds === undefined) {
      throw new StapleError("validation", "setEstimate needs a number of seconds, or null to clear the estimate");
    }
    const to = seconds === null ? null : assertEstimateSeconds(seconds);
    return this.journaled(() => {
      const row = this.requireTarget(ref);
      const from = row.estimated_seconds ?? null;
      if (from === to) return { issue: this.toIssue(row), from, to, changed: false };
      const issue = this.updateIssue(row.id, { estimatedSeconds: to }, actor);
      return { issue, from, to, changed: true };
    });
  }

  updateIssue(ref: string, patch: UpdateIssueInput, actor?: string | null, attempt?: AttemptOptions, internal: PlanInternal = {}): UpdateIssueResult["issue"] {
    return this.updateIssueResult(ref, patch, actor, attempt, internal).issue;
  }

  /**
   * `updateIssue`, also saying what the patch did to the criteria and the parent when it named
   * them (`criteriaChange`, `parentChange`; null when it did not), as `setEstimate` says what it
   * did to the estimate: what `update_task`, `staple criteria` and `staple move` print.
   */
  updateIssueResult(
    ref: string,
    patch: UpdateIssueInput,
    actor?: string | null,
    attempt?: AttemptOptions,
    internal: PlanInternal = {},
  ): UpdateIssueResult {
    assertAttemptOptions(attempt);
    if (patch.status) this.assertConfiguredStatus(patch.status);
    if (patch.kind) this.assertConfiguredKind(patch.kind);
    if (patch.priority) assertPriority(patch.priority);
    return this.journaled(() => {
      const row = this.requireTarget(ref);
      /**
       * Through the tracker's own update a horizon is never edited (it is the person's, and the
       * plan layer edits it) and an idea's status never moves (maturity is its state; it leaves
       * the board by being dropped, from the plan). Its title and description are its edit
       * action, which its lifecycle state offers or not (`plan-lifecycle.ts`).
       */
      if (!internal.plan) {
        if (this.isHorizon(row.id)) throw steeringRefusal("horizons", row.identifier);
        if (isPlanKind(row.kind) && patch.status !== undefined && patch.status !== row.status) throw steeringRefusal("status", displayRef(row));
        if (isPlanKind(row.kind) && (patch.title !== undefined || patch.description !== undefined)) this.plan().assertEditable(row.id);
      }
      const move = patch.parent === undefined ? null : this.planMove(row, patch.parent, patch.kind, internal);
      const criteria = this.planCriteriaEdit(row, patch);
      if (
        patch.expectedStatusVersion !== undefined &&
        patch.expectedStatusVersion !== row.status_version
      ) {
        throw new StapleError(
          "conflict",
          `Status version mismatch: expected ${patch.expectedStatusVersion}, current ${row.status_version}. Re-read the issue first.`,
          { currentStatusVersion: row.status_version, currentStatus: row.status },
        );
      }

      const now = this.journal.mutationAt();
      const next: Record<string, unknown> = { updated_at: now };
      if (patch.title !== undefined) {
        const title = patch.title.trim();
        if (!title) throw new StapleError("validation", "Title cannot be empty");
        next.title = title;
        next.normalized_title = normalizeTitle(title);
      }
      if (patch.description !== undefined) next.description = patch.description;
      // Two-state: absent leaves it alone, a string sets it. Re-declaring the
      // kind is a plain field write with no guard of its own — unlike status, a
      // kind carries no category and therefore no behaviour to violate. The one
      // documented exception (design/milestones.md): a milestone that still owns
      // members or dates cannot stop being one.
      if (patch.kind !== undefined && patch.kind !== row.kind) {
        if (row.pickup_hold && patch.kind === MILESTONE_KIND) throw new StapleError("conflict", "Resolve the pickup hold before converting to a milestone.");
        assertPlanRekind(row, patch.kind);
        assertRekindAllowed(this.db, row, patch.kind);
      }
      if (patch.kind !== undefined) next.kind = patch.kind;
      if (patch.priority !== undefined) next.priority = patch.priority;
      if (patch.assignee !== undefined) next.assignee = patch.assignee;
      if (patch.labels !== undefined) next.labels = JSON.stringify(patch.labels);
      if (patch.paths !== undefined) {
        const paths = normalizePaths(patch.paths);
        next.paths = paths ? JSON.stringify(paths) : null;
      }
      if (criteria?.changed) next.acceptance_criteria = JSON.stringify(criteria.to);
      if (move?.changed) next.parent_id = move.to?.id ?? null;
      // Three-state, exactly like assignee above: absent -> untouched,
      // null -> cleared, number -> validated and set.
      if (patch.estimatedSeconds !== undefined) {
        next.estimated_seconds =
          patch.estimatedSeconds === null ? null : assertEstimateSeconds(patch.estimatedSeconds);
      }

      const statusAfter = patch.status ?? (row.status as IssueStatus);
      const statusChanging = patch.status !== undefined && patch.status !== row.status;
      /**
       * Every guard below reads a CATEGORY (STA-140). `in_progress requires an
       * assignee` is really "the ACTIVE category requires an assignee", and
       * `completed_at` is stamped by entering the DONE category, so a workspace
       * that renamed `done` to `shipped` still stamps it.
       */
      const categoryBefore = this.categoryOf(row.status);
      const categoryAfter = this.categoryOf(statusAfter);
      /**
       * `failed` is only ever said by the agent, and only on the write that clears the claim:
       * a failed attempt that kept its claim would be a claim nobody is working.
       */
      if (failsAttempt(attempt) && !(statusChanging && categoryBefore === "active" && categoryAfter !== "active")) {
        throw new StapleError(
          "validation",
          "--outcome failed goes on the write that takes the issue out of the active category (or on release): it ends the attempt, and a failed attempt cannot keep its claim.",
        );
      }

      if ((patch.unblockOwner !== undefined || patch.unblockAction !== undefined) &&
          categoryAfter !== "blocked") {
        throw new StapleError(
          "validation",
          "unblockOwner/unblockAction require a status in the \"blocked\" category",
        );
      }
      const descriptor = wholeUnblockDescriptor(patch.unblockOwner, patch.unblockAction);
      // A human hold is independent of status and of any inherited approval.
      // Clearing it and recording the decision are one journaled operation.
      if (patch.pickupHold !== undefined) {
        if (patch.pickupHold === null) {
          if (!row.pickup_hold) throw new StapleError("conflict", "There is no pickup hold to resolve.");
          if (!patch.comment?.trim()) throw new StapleError("validation", "Record a resolution comment to lift the hold.");
          next.pickup_hold = null;
        } else {
          if (row.pickup_hold) throw new StapleError("conflict", "Resolve the existing pickup hold first.");
          if (row.checkout_agent || categoryAfter === "active" || this.isActiveStatus(row.status)) {
            throw new StapleError("conflict", "A pickup hold cannot interrupt claimed or active work.");
          }
          if (this.isResolvedStatus(statusAfter) || categoryAfter === "gated" ||
              this.isPlanIssue(row.kind) || (patch.kind ?? row.kind) === MILESTONE_KIND ||
              this.stmt(`SELECT 1 FROM issues WHERE parent_id = ? AND ${visibleSql(this.db)} LIMIT 1`).get(row.id)) {
            throw new StapleError("validation", "Only an open individual ticket can be put on hold.");
          }
          const hold = wholeUnblockDescriptor(patch.pickupHold.owner, patch.pickupHold.action);
          if (!hold) throw new StapleError("validation", "A pickup hold requires an owner and action.");
          next.pickup_hold = JSON.stringify(hold);
        }
        next.status_version = row.status_version + 1;
      }
      if (row.pickup_hold && patch.pickupHold !== null && statusChanging &&
          (categoryAfter === "active" || this.isResolvedStatus(statusAfter))) {
        throw new StapleError("conflict", "Resolve the pickup hold before starting or closing this ticket.");
      }

      if (statusChanging) {
        /**
         * THE GATED CATEGORY is reachable and leavable ONLY through the gate
         * commands (STA-143). Both directions are refused here, and both matter:
         *
         *  - INTO it, because a status written without a gate would be a parked
         *    parent with no owner, no requester and no way to approve it — a
         *    dead end that looks like a review.
         *  - OUT OF it, because a parked parent is a promise to a human that
         *    nothing moves until they answer. `staple status <ref> todo` must
         *    not be a quieter `approve` that leaves the gate row saying
         *    `pending` forever while the queue silently drains.
         *
         * This includes `done` and `cancelled`: resolve the gate first, then
         * close the ticket. That is one extra command in exchange for never
         * having a resolved issue that still carries an unanswered gate.
         *
         * Keyed off the CATEGORY (STA-140), so a workspace that renamed
         * `awaiting_approval`, or added a second gated status of its own, gets
         * the same protection — and so does a workspace that removed the gated
         * vocabulary entirely, where the guard simply never fires because no
         * status can be in a category with no members.
         */
        if (categoryAfter === "gated") {
          throw new StapleError(
            "validation",
            `Cannot set "${statusAfter}" directly — park the issue with \`staple gate <ref> --owner <who>\`, which records who must approve it.`,
          );
        }
        if (categoryBefore === "gated") {
          throw new StapleError(
            "validation",
            `${row.identifier} is parked behind a review gate${row.gate_owner ? ` awaiting ${row.gate_owner}` : ""}; resolve it with \`staple approve ${row.identifier}\` or \`staple request-changes ${row.identifier} -m "..."\` before changing its status.`,
            { currentStatus: row.status, gateOwner: row.gate_owner },
          );
        }
        const assigneeAfter =
          patch.assignee !== undefined ? patch.assignee : row.assignee;
        if (categoryAfter === "active") {
          if (!assigneeAfter) {
            throw new StapleError("validation", `${statusAfter} requires an assignee`);
          }
          if (!row.checkout_agent && categoryBefore !== "active") {
            const gates = resolveGates(this, { ids: [row.id], target: row.identifier });
            const cross = holdingCrossBlockers(gates.crossBlockers.get(row.identifier) ?? []);
            if (cross.length) {
              throw new StapleError(
                "validation",
                "Cannot start: unresolved blockers " + cross.map(describeCrossBlocker).join(", "),
                { blockers: [], crossBlockers: cross.map(crossBlockerSummary) },
              );
            }
            const contracts = gates.contracts.get(row.id);
            if (contracts) throw new StapleError("validation", contracts.map(hold => hold.reason).join(" · "), { contracts });
          }
          const unresolved = this.unresolvedBlockersOf(row.id);
          if (unresolved.length > 0) {
            throw new StapleError(
              "validation",
              `Cannot start: unresolved blockers ${unresolved.map((b) => b.identifier).join(", ")}`,
              { blockers: unresolved.map((b) => b.identifier) },
            );
          }
          next.started_at = row.started_at ?? now;
        }
        if (categoryAfter === "done") {
          if (categoryBefore !== "done") {
            if (row.origin_kind === SOURCE_REVIEW_ORIGIN_KIND) assertReviewAnswered(this, row.origin_id);
            const closed = patch.closedBehind ?? localCloseDecision(this, row.id, patch.behindReason);
            if (closed) this.emitEvent({ kind: "closed_behind_source", issueId: row.id, actor, payload: closed });
          }
          next.completed_at = now;
        }
        if (categoryAfter === "cancelled") next.cancelled_at = now;
        if (categoryAfter === "blocked") {
          next.blocked_transition_at = now;
          if (descriptor) {
            next.unblock_owner = descriptor.owner;
            next.unblock_action = descriptor.action;
          }
        }
        if (categoryBefore === "blocked" && categoryAfter !== "blocked") {
          next.unblock_owner = null;
          next.unblock_action = null;
          next.blocked_transition_at = null;
        }
        if (categoryBefore === "active" && categoryAfter !== "active") {
          next.checkout_agent = null;
          next.checkout_at = null;
        }
        next.status = patch.status;
        next.status_version = row.status_version + 1;
      } else if (categoryAfter === "blocked" && descriptor) {
        next.unblock_owner = descriptor.owner;
        next.unblock_action = descriptor.action;
      }

      const flowChange = move?.changed || (patch.kind !== undefined && patch.kind !== row.kind) ? watchFlow(this, row) : null;
      const changesBelow = move?.changed ? watchFlows(this, flowsBelow(this.db, row.id)) : null;
      const start = statusChanging ? watchStart(this, row, patch.status!) : null;
      const reportInstructions = move?.changed ? trackInstructionMoves(this, [row.id], actor ?? null) : null;
      const columns = Object.keys(next);
      let updated = this.db
        .prepare(
          `UPDATE issues SET ${columns.map((c) => `${c} = ?`).join(", ")} WHERE id = ? RETURNING *`,
        )
        .get(...columns.map((c) => next[c] as never), row.id) as unknown as IssueRow;
      // `depth` is derived, never journaled: the receiver derives it from `parent_id` as this does.
      if (move?.changed) {
        this.stmt("UPDATE issues SET depth = ? WHERE id = ?").run(move.to === null ? 0 : move.to.depth + 1, row.id);
        rederiveSubtreeDepths(this.db, row.id);
        updated = this.requireRow(row.id);
      }

      /**
       * The payload is the CHANGED columns and nothing else — `next` is exactly
       * the patch this call resolved, which is why it is the right thing to send.
       *
       * Full-row payloads would turn every concurrent edit into a conflict on
       * fields nobody touched: two devices, one renaming and one reprioritizing,
       * would each claim authority over the other's field and the merge would
       * have to invent a winner. `status_version` is carried because it is the
       * optimistic-concurrency token a receiver checks against, not decoration.
       */
      /**
       * A reopen says so. It is what makes a live external origin this issue's claim again
       * (`cloud/claims.ts`), and only the operation knows the status it moved from — a
       * device that inferred it from its own outbox missed every close another device made.
       */
      const reopens = statusChanging && !holdsLiveOrigin(row.status) && holdsLiveOrigin(statusAfter);
      this.journal.record({
        entity: "issue",
        entityId: row.id,
        verb: "update",
        payload: {
          ...next,
          ...(reopens ? { reopens: true } : {}),
          // A resolver can restore the incumbent without making this move a claim edit.
          ...(statusChanging && categoryBefore === "active" && categoryAfter === "active" && row.checkout_agent
            ? { incumbentCheckout: { checkoutAgent: row.checkout_agent, checkoutAt: row.checkout_at } } : {}),
        },
        actor: actor ?? null,
      });

      /**
       * The estimate has no history of its own — it is overwritten in place — so a change says
       * what it was and what it became (`design/execution-telemetry.md`, "The estimate reading").
       */
      if (patch.pickupHold !== undefined) {
        this.emitEvent({
          kind: patch.pickupHold ? "pickup_hold_set" : "pickup_hold_resolved",
          issueId: row.id, actor,
          payload: { identifier: row.identifier, hold: this.toIssue(patch.pickupHold ? updated : row).pickupHold,
            resolution: patch.pickupHold ? undefined : patch.comment },
        });
      }
      const marks = criteria?.changed ? this.followMarks(row, criteria, actor ?? null) : null;
      if (criteria?.changed) {
        this.emitEvent({
          kind: "criteria_changed",
          issueId: row.id,
          actor,
          payload: { identifier: row.identifier, from: criteria.from, to: criteria.to, marks },
        });
      }
      if (move?.changed) {
        this.emitEvent({
          kind: "parent_changed",
          issueId: row.id,
          actor,
          payload: { identifier: row.identifier, from: move.from?.identifier ?? null, to: move.to?.identifier ?? null },
        });
        this.moveParentEdge(updated, move.from, move.to, actor ?? null);
        reportInstructions?.();
      }
      const edited = [
        next.title !== undefined && next.title !== row.title ? "title" : null,
        next.description !== undefined && next.description !== row.description ? "description" : null,
      ].filter((field): field is string => field !== null);
      if (patch.person && edited.length > 0) {
        this.emitEvent({
          kind: "issue_edited",
          issueId: row.id,
          actor,
          payload: { identifier: row.identifier, fields: edited, via: patch.person.via },
        });
      }
      if (patch.estimatedSeconds !== undefined && (next.estimated_seconds ?? null) !== (row.estimated_seconds ?? null)) {
        this.emitEvent({
          kind: "estimate_changed",
          issueId: row.id,
          actor,
          payload: { identifier: row.identifier, from: row.estimated_seconds ?? null, to: next.estimated_seconds ?? null },
        });
      }
      if (statusChanging) {
        this.emitEvent({
          kind: "status_changed",
          issueId: row.id,
          actor,
          payload: { identifier: row.identifier, from: row.status, to: patch.status },
        });
        this.attempts().statusMoved(updated, this.factsOf(row), categoryBefore, categoryAfter, actor ?? null, attempt);
        if (!start!(row.id, actor ?? null) && !internal.flowOutcome) noteStatusWrite(this, row, patch.status!, actor ?? null, internal.writer);
        // Work started by a status move pins its sources as a checkout does (`source-verdicts.ts`).
        if (categoryAfter === "active" && categoryBefore !== "active") {
          pinAtCheckout(this, row.id, actor ?? updated.assignee ?? "staple", now);
        }
        /**
         * The wake goes FIRST, and the order is load-bearing since STA-153.
         * `afterResolution` asks "is the parent still open?" before it wakes it,
         * and the parent is exactly what the recompute below is about to close.
         * Running the recompute first would mean the last child of an epic
         * silently swallowed the `children_complete` that tells the epic's owner
         * to go and write the summary. Reading the world as it was when the
         * child landed, then reacting to it, also makes the log read
         * cause-then-effect: child moved -> children complete -> epic closed.
         */
        if (this.isResolvedStatus(patch.status!)) {
          this.afterResolution(updated);
        }
        // Transition site 2 of 5, and the one the generalization widened most:
        // EVERY status change recomputes the ancestors, not only a start.
        // Guarded above like any manual transition; the ancestors it derives
        // from it are not (see the method). Emitted after the child's own event,
        // so the log reads cause-then-effect.
        this.recomputeAncestorStatuses(updated, actor ?? null);
      }
      if (move?.changed) this.afterMove(updated, move.from, statusChanging, actor ?? null);
      if (patch.comment) {
        this.insertComment(row.id, actor ?? "unknown", actor ? "agent" : "system", patch.comment);
      }
      const flowChanged = flowChange?.();
      const below = changesBelow?.();
      return {
        issue: { ...this.toIssue(this.requireRow(row.id)), ...(flowChanged ? { flowChanged } : {}), ...(below?.total ? { flowChangedBelow: below.tickets, flowChangedBelowTotal: below.total } : {}) },
        criteriaChange: criteria === null ? null : { from: criteria.from, to: criteria.to, changed: criteria.changed, marks: marks ?? NO_MARK_MOVES },
        parentChange:
          move === null ? null : { from: move.from?.identifier ?? null, to: move.to?.identifier ?? null, changed: move.changed },
      };
    });
  }

  /**
   * Where a patch's criteria edit leaves the list, validated before anything is written: a
   * replace (`acceptanceCriteria`), or removals by position in the list as it stands followed by
   * additions. Criteria are trimmed and blanks dropped from a replace, as `staple new --criteria`
   * splits them; an added blank is refused, since it can only be a mistake. Null when the patch
   * names no criteria.
   */
  private planCriteriaEdit(
    row: IssueRow,
    patch: UpdateIssueInput,
  ): { from: string[]; to: string[]; changed: boolean; positions?: Map<number, number | null> } | null {
    const { acceptanceCriteria: replace, addCriteria: add, removeCriteria: remove } = patch;
    if (replace === undefined && add === undefined && remove === undefined) return null;
    if (replace !== undefined && (add !== undefined || remove !== undefined)) {
      throw new StapleError("validation", "Either replace the acceptance criteria whole, or add and remove them; not both in one write.");
    }
    const from = parseCriteria(row.acceptance_criteria);
    let to: string[];
    if (replace !== undefined) {
      to = replace.map((criterion) => criterion.trim()).filter(Boolean);
    } else {
      const positions = remove ?? [];
      for (const position of positions) {
        if (!Number.isInteger(position) || position < 1 || position > from.length) {
          throw new StapleError(
            "validation",
            from.length === 0
              ? `${row.identifier} has no acceptance criteria to remove.`
              : `${row.identifier} has criteria 1 to ${from.length}; got ${String(position)}.`,
            { identifier: row.identifier, criteria: from.length },
          );
        }
      }
      if (new Set(positions).size !== positions.length) {
        throw new StapleError("validation", `A criterion can be removed once; a position was named twice (${positions.join(", ")}).`);
      }
      const added = (add ?? []).map((criterion) => criterion.trim());
      if (added.some((criterion) => criterion === "")) throw new StapleError("validation", "An added criterion cannot be empty.");
      to = [...from.filter((_, index) => !positions.includes(index + 1)), ...added];
      // Where each criterion went, which the marks follow exactly (`followCriterionMarks`).
      const moved = new Map<number, number | null>();
      let removed = 0;
      for (let position = 1; position <= from.length; position += 1) {
        if (positions.includes(position)) {
          removed += 1;
          moved.set(position, null);
        } else {
          moved.set(position, position - removed);
        }
      }
      return { from, to, changed: JSON.stringify(from) !== JSON.stringify(to), positions: moved };
    }
    return { from, to, changed: JSON.stringify(from) !== JSON.stringify(to) };
  }

  /**
   * Carry the marks on an issue's criteria across an edit, replicated as the fields a mark travels
   * as (`criterion-marks.ts`).
   */
  private followMarks(
    row: IssueRow,
    edit: { from: string[]; to: string[]; positions?: Map<number, number | null> },
    actor: string | null,
  ): CriterionMarkMoves {
    const { moves, fields } = followMarksAcrossEdit(this.db, row.id, edit.from, edit.to, edit.positions);
    if (Object.keys(fields).length > 0) {
      if (row.kind === MILESTONE_KIND) {
        // A mark's move is a change to the milestone and says when, as `markCriterion` does.
        const now = this.journal.mutationAt();
        this.stmt("INSERT OR IGNORE INTO milestone_meta (issue_id, updated_at) VALUES (?, ?)").run(row.id, now);
        this.stmt("UPDATE milestone_meta SET updated_at = ? WHERE issue_id = ?").run(now, row.id);
      }
      this.journal.record({ entity: "milestone", entityId: row.id, verb: "update", payload: fields, actor });
    }
    return moves;
  }

  /**
   * Check a move before anything is written. Refused: an idea or a plan record (its parent is
   * the person's, set in the plan), tracker work under an idea (`assertPlanParent`), the issue
   * itself or anything beneath it as its parent (a loop), a subtree that would pass the depth
   * cap, and leaving or entering the tree of a pending gate — a gate is a promise that what it
   * queues does not change until a person answers it.
   */
  private planMove(
    row: IssueRow,
    parentRef: string | null,
    kind: IssueKind | undefined,
    internal: PlanInternal,
  ): { from: IssueRow | null; to: IssueRow | null; changed: boolean } {
    // The parent rule speaks first, naming the idea, even while planning is hidden.
    const to = parentRef === null ? null : this.requireRow(parentRef);
    if (to?.pickup_hold) throw new StapleError("conflict", "Resolve the pickup hold before adding children.");
    assertPlanParent({ kind: kind ?? row.kind }, to === null ? null : { ...to, planRecord: to.plan_maturity !== null });
    const from = row.parent_id === null ? null : this.requireRow(row.parent_id);
    if ((to?.id ?? null) === row.parent_id) return { from, to: from, changed: false };
    if (parentRef !== null) this.requireTarget(parentRef);
    if (!internal.plan && (isPlanKind(row.kind) || row.plan_maturity !== null)) throw steeringRefusal("parent", displayRef(row));
    if (to !== null) {
      if (to.id === row.id) throw new StapleError("cycle", `${row.identifier} cannot be its own parent.`);
      let cursor: string | null = to.parent_id;
      for (let hops = 0; cursor !== null && hops < MAX_TREE_DEPTH; hops += 1) {
        if (cursor === row.id) {
          throw new StapleError("cycle", `${to.identifier} sits under ${row.identifier}; a ticket cannot move beneath itself.`, {
            identifier: row.identifier,
            parent: to.identifier,
          });
        }
        cursor = (this.stmt("SELECT parent_id FROM issues WHERE id = ?").get(cursor) as { parent_id: string | null } | undefined)?.parent_id ?? null;
      }
      if (to.depth + 1 + subtreeHeight(this.db, row.id) > MAX_TREE_DEPTH) {
        throw new StapleError("validation", `Tree depth cap (${MAX_TREE_DEPTH}) exceeded: ${row.identifier} and what sits under it would be deeper than that under ${to.identifier}.`);
      }
    }
    for (const [holder, direction] of [[from, "out of"], [to, "into"]] as const) {
      const gate = holder === null ? null : this.pendingGateAtOrAbove(holder.id);
      if (gate !== null) {
        throw new StapleError(
          "conflict",
          `${gate.identifier} is parked behind a review gate${gate.gate_owner ? ` awaiting ${gate.gate_owner}` : ""}, which queues the tree beneath it; moving ${row.identifier} ${direction} that tree would change what it holds. Resolve it first: \`staple approve ${gate.identifier}\` or \`staple request-changes ${gate.identifier} -m "..."\`.`,
          { gated: gate.identifier, gateOwner: gate.gate_owner },
        );
      }
    }
    return { from, to, changed: true };
  }

  /** The nearest issue at or above `id` holding a pending gate, or null. */
  private pendingGateAtOrAbove(id: string): IssueRow | null {
    let cursor: string | null = id;
    for (let hops = 0; cursor !== null && hops <= MAX_TREE_DEPTH; hops += 1) {
      const holder = this.stmt("SELECT * FROM issues WHERE id = ?").get(cursor) as unknown as IssueRow | undefined;
      if (!holder) return null;
      if (holder.gate_state === "pending") return holder;
      cursor = holder.parent_id;
    }
    return null;
  }

  /**
   * A child made to block its parent until done blocks whichever parent it has: the edge leaves
   * the old parent's blocker set and joins the new one's, and each says so (`blockers_changed`).
   * The edge travels with the move itself, as it travels with the child's create: every applier
   * moves that one edge (`moveChildEdge`, `cloud/apply.ts`) rather than replacing either set, so
   * a blocker another device gave either parent meanwhile stands.
   */
  private moveParentEdge(row: IssueRow, from: IssueRow | null, to: IssueRow | null, actor: string | null): void {
    if (row.block_parent_until_done !== 1) return;
    if (from !== null) {
      const dropped = this.stmt("DELETE FROM relations WHERE blocker_id = ? AND blocked_id = ? AND type = 'blocks'").run(row.id, from.id);
      if (Number(dropped.changes) > 0) {
        this.emitBlockerSet(from.id, actor);
        this.maybeEmitBlockersResolved(this.requireRow(from.id));
      }
    }
    if (to !== null) {
      this.assertNoCycle(to.id, [row.id]);
      // Dated at the child's create, by its author, as every applier and a hydrating device date it.
      this.stmt(`INSERT OR IGNORE INTO relations (blocker_id, blocked_id, type, created_by, created_at) VALUES (?, ?, 'blocks', ?, ?)`)
        .run(row.id, to.id, row.created_by, row.created_at);
      this.emitBlockerSet(to.id, actor);
    }
  }

  /**
   * After a move the two parents re-derive, as they would if the child had changed status. The
   * one it left loses an input: when everything left under it has landed its owner hears
   * `children_complete` first, as for a last child landing, and then it may close. The one it
   * joined (and everything above) gains one, and may start or reopen; a status change in the
   * same patch has already walked that chain.
   */
  private afterMove(row: IssueRow, from: IssueRow | null, walkedNewChain: boolean, actor: string | null): void {
    if (from !== null) this.childLeft(from.id, row.identifier, actor);
    if (row.parent_id === null) return;
    // A landed ticket arriving where nothing else is open: the owner hears it before the parent closes.
    if (this.isResolvedStatus(row.status)) this.wakeIfChildrenComplete(row.parent_id);
    if (!walkedNewChain) this.recomputeAncestorStatuses(row, actor);
  }

  // ---------- claim liveness (derived, never stored) ----------

  /**
   * Newest timestamp the HOLDER produced on this issue, floored at the checkout itself — the
   * single-issue form of {@link HOLDER_LAST_ACTIVITY}, the one definition both reads share.
   * Computed at read time: there is no `last_activity_at` column and deliberately so, since
   * every write path would have to remember to touch it.
   */
  private lastActivityOf(issueId: string, holder: string, checkoutAt: string): string {
    const row = this.db
      .prepare(`WITH i (id, checkout_agent) AS (SELECT ?, ?) SELECT ${HOLDER_LAST_ACTIVITY} AS t FROM i`)
      .get(issueId, holder) as { t: string | null } | undefined;
    const newest = row?.t ?? null;
    // ISO-8601 UTC from nowIso() sorts lexicographically == chronologically.
    return newest && newest > checkoutAt ? newest : checkoutAt;
  }

  private claimActivityOfRow(
    row: IssueRow,
    now: string = nowIso(),
    scopes: ClaimScopeResolver = claimScopeResolver(this.db),
  ): ClaimActivity | null {
    if (!this.isActiveStatus(row.status) || !row.checkout_agent || !row.checkout_at) return null;
    const lastActivityAt = this.lastActivityOf(row.id, row.checkout_agent, row.checkout_at);
    return {
      heldBy: row.checkout_agent,
      checkoutAt: row.checkout_at,
      lastActivityAt,
      heldSeconds: secondsBetween(row.checkout_at, now),
      idleSeconds: secondsBetween(lastActivityAt, now),
      scope: scopes.scopeOf(row.id),
      lease: scopes.leaseOf(row.id),
    };
  }

  /** Liveness for one issue; null when nobody is holding it. */
  claimActivity(ref: string): ClaimActivity | null {
    return this.claimActivityOfRow(this.requireRow(ref));
  }

  /**
   * Batch liveness for a list, keyed by issue id — mirrors unresolvedBlockersFor:
   * ONE query for a whole page instead of N+1. Ids that are not held are simply
   * absent from the map.
   */
  claimActivityFor(issueIds: string[]): Map<string, ClaimActivity> {
    const out = new Map<string, ClaimActivity>();
    if (issueIds.length === 0) return out;
    const all = this.inScope("claimActivityAll", () => {
      const now = nowIso();
      // ONE resolver for the whole page, for the same reason this method exists at
      // all: per-row scope resolution would be one connection-file read and one
      // `sync_leases` query per row, which is the N+1 the batching removes.
      const scopes = claimScopeResolver(this.db);
      // Every live claim, then the asked-for ones: claims are few, and an `IN` list of a whole
      // page compiled a new statement on every call.
      const rows = this.stmt(
        // The holder's latest act on the issue (HOLDER_LAST_ACTIVITY), in the same query as the page.
        `SELECT i.id AS id, i.checkout_agent AS holder, i.checkout_at AS checkout_at,
                COALESCE(
                  ${HOLDER_LAST_ACTIVITY},
                  i.checkout_at
                ) AS last_activity_at
           FROM issues i
          WHERE i.status IN ${sqlIdList(this.settings().active)}
            AND i.checkout_agent IS NOT NULL
            AND i.checkout_at IS NOT NULL`,
      ).all() as Array<{
        id: string;
        holder: string;
        checkout_at: string;
        last_activity_at: string;
      }>;
      const map = new Map<string, ClaimActivity>();
      for (const row of rows) {
        const lastActivityAt =
          row.last_activity_at > row.checkout_at ? row.last_activity_at : row.checkout_at;
        map.set(row.id, {
          heldBy: row.holder,
          checkoutAt: row.checkout_at,
          lastActivityAt,
          heldSeconds: secondsBetween(row.checkout_at, now),
          idleSeconds: secondsBetween(lastActivityAt, now),
          scope: scopes.scopeOf(row.id),
          lease: scopes.leaseOf(row.id),
        });
      }
      return map;
    });
    for (const id of issueIds) {
      const activity = all.get(id);
      if (activity) out.set(id, activity);
    }
    return out;
  }

  /**
   * Batch "latest worklog" for a list, keyed by issue id — the same batching shape and
   * the same contract as `claimActivityFor` above, and for the same reason: a list of 114
   * rows against a page polled every 1.5s cannot afford one lookup per row.
   *
   * ## The contract, which is the point of the method
   *
   * This is the ONE definition of "latest worklog" on the server. The row cue, the
   * Overview panel and the handoff filter all read it, so they cannot disagree about
   * which revision is current or how old it is — a disagreement that would otherwise
   * appear as the list and the drawer telling you different things about one ticket.
   *
   * An issue with no worklog, or a retracted one, is **absent from the map**, not present with a null value —
   * identical to `claimActivityFor`, so callers already know the shape. Routes turn that
   * absence into an explicit `worklog: null` on the wire; the map itself stays honest.
   *
   * ## Why the LEFT JOIN, and why on all three key columns
   *
   * `documents` holds the current revision number but not who wrote it; the author lives
   * on `document_revisions`. Both sides are primary-key lookups — `documents(issue_id,
   * key)` and `document_revisions(issue_id, key, revision)` — so this stays one indexed
   * query and needs no new index and no schema change. It is a LEFT join rather than an
   * inner one so an unsigned revision (`author IS NULL`, which `putDocument` permits)
   * still yields a summary instead of silently dropping the row: "there is a worklog and
   * nobody signed it" is a true and useful answer, and losing it would understate
   * coverage in exactly the direction this epic exists to fix.
   */
  worklogSummaryFor(issueIds: string[]): Map<string, WorklogSummary> {
    const out = new Map<string, WorklogSummary>();
    if (issueIds.length === 0) return out;
    const placeholders = issueIds.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT d.issue_id AS issue_id, d.key AS key, d.current_revision AS revisions,
                d.updated_at AS updated_at, r.author AS author
           FROM documents d
           LEFT JOIN document_revisions r
             ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
          WHERE d.key = ? AND d.issue_id IN (${placeholders}) AND ${standingSql(this.db)}`,
      )
      .all(WORKLOG_KEY, ...(issueIds as never[])) as Array<{
      issue_id: string;
      key: string;
      revisions: number;
      updated_at: string;
      author: string | null;
    }>;
    for (const row of rows) {
      out.set(row.issue_id, {
        key: row.key,
        revisions: row.revisions,
        updatedAt: row.updated_at,
        author: row.author,
      });
    }
    return out;
  }

  // ---------- estimate vs actual (derived, never stored) ----------

  /**
   * The status an event leaves the issue in, or null if it is not a transition
   * this replay can read.
   *
   * ## Why this is a table and not "`status_changed` events"
   *
   * The obvious implementation of interval reconstruction reads `status_changed`
   * and nothing else. It is wrong, and it is wrong in the direction that hurts
   * most: `checkoutIssue` sets `status = 'in_progress'` in its own atomic UPDATE
   * and emits `checkout`, never `status_changed` — and `staple checkout` is HOW
   * WORK STARTS. A replay that watched only `status_changed` would miss the
   * beginning of nearly every interval in the database.
   *
   * The full set, one row per status-writing site in this file:
   *
   *  - `issue_created`         -> `payload.status` (createIssue; an issue can be
   *                               born `in_progress`, which opens an interval)
   *  - `status_changed`        -> `payload.to` (updateIssue's patch, and
   *                               recomputeAncestorStatuses' derived flips)
   *  - `checkout`              -> `in_progress` (the claim UPDATE)
   *  - `claim_stolen`          -> `in_progress` (the takeover UPDATE)
   *  - `release`,
   *    `claim_released_stale`  -> `todo` (the release UPDATE)
   *
   * Returning null for an unreadable payload is load-bearing: it is what routes
   * a history this code cannot trust into the `approximate` fallback instead of
   * silently producing a confident wrong number.
   */
  private statusAfterEvent(kind: string, payload: Record<string, unknown>): IssueStatus | null {
    /**
     * A status the replay can TRUST is one this workspace still configures. A
     * removed status is deliberately unreadable here rather than passed through:
     * the replay's whole contract is that it either reproduces the row's current
     * status exactly or declines and routes to `approximate`, and reasoning about
     * a vocabulary entry that no longer exists is precisely the guessing that
     * contract exists to forbid. (`removeStatus` migrates the ROWS, never the
     * event log — history is what happened.)
     */
    const asStatus = (value: unknown): IssueStatus | null =>
      typeof value === "string" && this.settings().byId.has(value) ? value : null;
    switch (kind) {
      case "issue_created":
        return asStatus(payload.status);
      case "status_changed":
      // Both name the status they left the record on, the one it already had included (an idea's).
      case "issue_voided":
      case "retraction_restored":
        return asStatus(payload.to);
      case "checkout":
      case "claim_stolen":
        return this.primaryStatusFor("active");
      case "release":
      case "claim_released_stale":
        return this.primaryStatusFor("ready");
      default:
        return null;
    }
  }

  /**
   * Replay one issue's status-moving events into summed intervals, or null when
   * the log cannot support the answer.
   *
   * ## The rules, and what each one buys
   *
   * **Entering `in_progress` opens an interval, leaving it closes one.** That is
   * the whole fix for "blocked time counts as work": a blocked window is not an
   * interval, so it costs nothing, and no special case had to be written for it.
   * `in_review` runs through the identical machinery into a separate bucket.
   *
   * **A transition to the status we are already in is a no-op.** `claim_stolen`
   * fires on an issue that is already `in_progress`; a takeover changes who is
   * working, not whether work is happening, and treating it as close-then-reopen
   * would round the interval twice for no reason.
   *
   * **An interval opened by a derived flip is dropped, not counted.** A parent's
   * status is derived from its children (STA-79, generalized by STA-98), and any
   * such flip carries a `payload.derived` marker. That is a REPORT about the
   * children, and billing the epic's own clock for it is defect #1 of the old
   * scheme. The interval is still tracked (it has to be, so the next transition
   * closes the right thing) — it simply contributes nothing.
   *
   * The test is "carries a `derived` marker", NOT equality against one value.
   * STA-98 added rungs beyond `child_started`, and matching one string would
   * have silently started billing epics again for the new ones — a regression
   * that changes numbers without failing anything. It applies to `in_review`
   * too: a derived review window is the identical lie in a different bucket.
   *
   * **An OPEN interval ends at `clampAt`, never at `now`.** See `timingFor` for
   * where `clampAt` comes from and what it costs.
   *
   * **The replay must land on the row's actual status.** If it does not, the log
   * and the row disagree — an import, a hand-edit, a history written by another
   * tool — and this function declines rather than guesses. Same for a log that
   * does not begin with `issue_created`.
   *
   * Zero is not null: an interval that opened and closed inside the same second
   * reports 0 seconds, because it happened. Null is reserved for "never ran".
   */
  private reconstructIntervals(
    currentStatus: string,
    events: readonly { kind: string; createdAt: string; payload: Record<string, unknown> }[],
    clampAt: string,
    /**
     * The read instant. An OPEN review interval ends here (Q3 of `design/timing-semantics.md`):
     * review is a queue, and a queue's clock does not stop because nobody writes.
     */
    asOf: string = clampAt,
  ): OwnTiming | null {
    const first = events[0];
    if (!first || first.kind !== "issue_created") return null;
    let status = this.statusAfterEvent(first.kind, first.payload);
    if (!status) return null;
    const path: PathEntry[] = [{ at: first.createdAt, category: this.categoryOf(status), derived: false }];

    let openAt: string | null = null;
    // A derived open interval is tracked but never counted, in EITHER bucket.
    // Creation is never derived — nothing flips an issue that does not exist yet.
    let openDerived = false;
    let active = 0;
    let review = 0;
    let sawActive = false;
    let sawReview = false;
    /**
     * Which bucket an interval belongs to is a CATEGORY question (STA-140): the
     * `active` category accrues the actual, `review` accrues the queue, and every
     * other category is simply not an interval — which is still how blocked and
     * parked time costs nothing without a special case.
     */
    const opensInterval = (id: string): boolean => {
      const category = this.categoryOf(id);
      return category === "active" || category === "review";
    };
    if (opensInterval(status)) openAt = first.createdAt;

    for (let i = 1; i < events.length; i += 1) {
      const event = events[i]!;
      const to = this.statusAfterEvent(event.kind, event.payload);
      if (!to) return null;
      if (to === status) continue;
      if (openAt !== null) {
        const seconds = secondsBetween(openAt, event.createdAt);
        if (!openDerived) {
          if (this.categoryOf(status) === "active") {
            active += seconds;
            sawActive = true;
          } else {
            review += seconds;
            sawReview = true;
          }
        }
        openAt = null;
      }
      if (opensInterval(to)) {
        openAt = event.createdAt;
        openDerived = typeof event.payload.derived === "string";
      }
      path.push({ at: event.createdAt, category: this.categoryOf(to), derived: typeof event.payload.derived === "string" });
      status = to;
    }

    if (status !== currentStatus) return null;

    let countedThrough: string | null = null;
    if (openAt !== null) {
      // Guard against a clock that ran backwards between two writes: the clamp
      // can never pull an interval's end before its own start.
      const reviewing = this.categoryOf(status) !== "active";
      const limit = reviewing ? asOf : clampAt;
      const end = limit > openAt ? limit : openAt;
      const seconds = secondsBetween(openAt, end);
      if (!openDerived) {
        if (this.categoryOf(status) === "active") {
          active += seconds;
          sawActive = true;
          countedThrough = end;
        } else {
          review += seconds;
          sawReview = true;
        }
      }
    }

    return {
      ownActiveSeconds: sawActive ? active : null,
      reviewSeconds: sawReview ? review : null,
      approximate: false,
      countedThrough,
      path,
    };
  }

  /**
   * The pre-STA-90 answer, kept as the FALLBACK for histories the replay cannot
   * read — and only reachable behind `approximate: true`.
   *
   *  - `done`                      -> `completedAt - startedAt`. A `done` row
   *                                   with no `completed_at` is null rather than
   *                                   "now minus started", which would report a
   *                                   finished task as still running.
   *  - `in_progress` / `in_review` -> `now - startedAt`.
   *  - `cancelled`, `backlog`,
   *    `todo`, `blocked`,
   *    never started               -> null.
   *
   * Every defect this shape has is exactly why STA-90 replaced it: `started_at`
   * is never cleared, so a task parked in `todo` or pushed to `blocked` and then
   * restarted is billed for the whole span. It survives here because a foreign
   * database with no usable event log still deserves a number, and a number
   * labelled approximate is more useful than a blank column.
   */
  private approximateActiveOf(
    row: Pick<IssueRow, "status" | "started_at" | "completed_at">,
    now: string,
  ): number | null {
    if (!row.started_at) return null;
    const category = this.categoryOf(row.status);
    if (category === "done") {
      return row.completed_at ? secondsBetween(row.started_at, row.completed_at) : null;
    }
    if (category === "active" || category === "review") {
      return secondsBetween(row.started_at, now);
    }
    return null;
  }

  /**
   * Every CONFIGURED status at zero — so a caller can index any status the
   * workspace has without a guard.
   *
   * Keys follow `sort_order`, NOT the list rank, and that is deliberate: for the
   * seeded seven it reproduces the previous `ISSUE_STATUSES` key order byte for
   * byte, so nothing that compares this object as JSON moves. The list rank is
   * for SORTING ROWS; this is a dictionary, and a dictionary reordering itself
   * because somebody added a status would be a gratuitous wire change.
   */
  private zeroStatusCounts(): Record<string, number> {
    return Object.fromEntries(this.settings().statuses.map((s) => [s.id, 0]));
  }

  /** The all-absent struct, for an id that no longer resolves to a row. */
  private emptyTiming(): IssueTiming {
    return {
      estimatedSeconds: null,
      ownActiveSeconds: null,
      activeSeconds: null,
      reviewSeconds: null,
      approximate: false,
      countedThrough: null,
      childCount: 0,
      childrenEstimatedSeconds: null,
      childrenActiveSeconds: null,
      childStatusCounts: this.zeroStatusCounts(),
      subtreePlan: {
        estimatedSeconds: null,
        source: "none",
        descendantsEstimatedSeconds: null,
        contributingCount: 0,
        unplannedCount: 0,
        totalCount: 0,
      },
      ...noTelemetry(),
    };
  }

  /**
   * Estimate-vs-actual for a set of issues, keyed by issue id. FOUR queries,
   * whatever the size of the tree underneath them.
   *
   * Unlike `claimActivityFor`, EVERY requested id gets an entry. A claim is
   * absent when nobody holds the issue; timing always has something true to say
   * (an unestimated, unstarted leaf is all-nulls with `childCount: 0`), and a
   * surface that must render a row for every issue should not have to invent
   * the empty case itself.
   *
   * ## Where the clamp comes from, and what it costs
   *
   * An open `in_progress` interval has no end yet, and the tempting end is `now`.
   * `now` is the bug VP reported: an agent that died on Friday is several days
   * into its estimate by Monday, and an epic auto-flipped by a child ticks
   * forever with nobody working it.
   *
   * So an open interval is counted through the last moment there is EVIDENCE of
   * work:
   *
   *  - **Held issue** -> the holder's `lastActivityAt`, straight out of
   *    `claimActivityFor` — the same C1 derivation the stale-claim badge and the
   *    steal threshold use. Reused rather than reimplemented so "this claim is
   *    dead" and "this clock has stopped" can never become two different
   *    judgements about the same silence.
   *  - **No holder** (reachable: `staple status X in_progress` with an assignee
   *    but no checkout) -> the newest event on the issue. Weaker, since any
   *    actor's event counts, but it is the only evidence there is.
   *
   * THE RESOLUTION LIMIT, stated plainly: this measures an agent's WRITE CADENCE,
   * not its thinking. An agent that works silently for twenty minutes and then
   * comments is credited from its previous write to that comment — so a long
   * silent stretch before a crash is not counted at all. The trade is deliberate
   * and one-directional: under-counting silence beats billing a dead process for
   * a weekend, because the second error compounds without limit and the first
   * one cannot.
   *
   * ## Rollup: DIRECT children, but each child contributes its HEADLINE
   *
   * 1. The parent view renders its direct children as a table. A total that does
   *    not equal the sum of the rows on screen is a table that lies; depth-1 is
   *    the only depth whose arithmetic a reader can audit.
   * 2. A child that is itself a parent contributes its own aggregate, because
   *    that IS the number its row shows. The table still adds up, and an
   *    epic-of-epics reports its grandchildren's work instead of the zero it
   *    would report if parents had no stopwatch and no aggregate either.
   * 3. Estimates do NOT cascade that way: `childrenEstimatedSeconds` sums the
   *    children's own estimates only. A parent's estimate is a plan for its whole
   *    subtree, so folding it together with its children's would double-count it.
   * 4. The RECURSIVE plan (STA-192) lives beside it as `subtreePlan`, and gets
   *    through the same double-count problem with one rule: an issue contributes
   *    its own estimate if it has one, otherwise its children's contributions.
   *    Own wins, so the estimates under an estimated parent are shadowed for
   *    every ancestor rather than added — and a parent with no estimate passes
   *    its children's plan straight up. A cancelled child's own estimate
   *    contributes nothing; live work beneath it still does.
   *    Coverage is counted in plan units (`unplannedCount`), not descendants.
   *    See `SubtreePlan` in core/types.ts; `planSummary` / `comparePlans` build
   *    the critical path over the same units (core/plan-rollup.ts).
   *
   * That recursion is why this resolves a bounded DESCENDANT CLOSURE up front
   * (one recursive CTE, capped at MAX_TREE_DEPTH) and then rolls up deepest-first
   * — rather than issuing a query per level, which is precisely the N+1 this file
   * batches away everywhere else.
   *
   * Sums skip nulls and stay null when NOTHING contributed: `childrenEstimated`
   * is null when no child recorded an estimate, never 0. The two are different
   * facts and a surface has to be able to say the first one.
   */
  timingFor(
    issueIds: string[],
    /**
     * The read instant every derivation is measured at (`design/timing-semantics.md`: `asOf` is a
     * parameter). Surfaces pass nothing and get the clock; a fixture passes an explicit instant.
     */
    asOf: string = nowIso(),
    /**
     * `telemetry: false` skips the effort and elapsed-partition fields (null, with no reasons):
     * for a caller that wants only the plan, such as the attempt ledger's `estimateAtStart`
     * inside a mutation.
     */
    opts: {
      telemetry?: boolean;
      /**
       * Filled, when given, with the worker attempts behind each issue's `workSeconds`, by the
       * rule that sums it: a leaf's own worker attempts; a parent's, those of the children its
       * rollup counts (never a cancelled child, never a non-leaf's own attempts, Q5). A cancelled
       * issue has none. Read by calibration, whose model and evidence must describe that sum.
       */
      contributing?: Map<string, string[]>;
      /**
       * Filled, when given, with every fetched `AttemptRecord` keyed by attempt id so callers
       * reading `contributing` do not re-query attempts one by one.
       */
      attemptRecords?: Map<string, AttemptRecord>;
      /**
       * `wall: false` skips event-log interval replay, attempt views, blocker edge history and
       * elapsed-wall partitioning (only work/orchestration effort & `subtreePlan` are computed).
       * Used by `calibrationBasis` and `remainingForecasts`, which never read `wall`.
       */
      wall?: boolean;
    } = {},
  ): Map<string, IssueTiming> {
    return this.readScope(() => {
    const out = new Map<string, IssueTiming>();
    if (issueIds.length === 0) return out;
    const now = asOf;
    const telemetry = opts.telemetry !== false;
    const computeWall = opts.wall !== false;
    const jsonRoots = JSON.stringify(issueIds);

    // 1/4 — the descendant closure. UNION (not UNION ALL) dedupes, so a corrupt
    // parent cycle terminates on its own; the depth cap is the belt to that
    // braces.
    const rows = this.stmt(
      `WITH RECURSIVE closure(id, depth) AS (
           SELECT id, 0 FROM issues WHERE id IN (SELECT value FROM json_each(?))
           UNION
           SELECT i.id, closure.depth + 1
             FROM issues i JOIN closure ON i.parent_id = closure.id
            WHERE closure.depth < ? AND ${visibleSql(this.db, "i")}
         )
         SELECT i.id AS id, i.parent_id AS parent_id, i.status AS status,
                i.estimated_seconds AS estimated_seconds,
                i.started_at AS started_at, i.completed_at AS completed_at,
                i.cancelled_at AS cancelled_at, i.created_at AS created_at, i.identifier AS identifier,
                i.checkout_agent AS checkout_agent,
                MAX(closure.depth) AS depth
           FROM closure JOIN issues i ON i.id = closure.id
          GROUP BY i.id`,
    ).all(jsonRoots, MAX_TREE_DEPTH) as Array<
      Pick<
        IssueRow,
        "id" | "parent_id" | "status" | "estimated_seconds" | "started_at" | "completed_at" | "cancelled_at" | "created_at" | "identifier" | "checkout_agent"
      > & { depth: number }
    >;
    if (rows.length === 0) return out;
    const ids = rows.map((row) => row.id);
    const jsonIds = JSON.stringify(ids);

    const resolvedSpans = new Set<string>();
    const ownTimings = new Map<string, OwnTiming>();
    if (computeWall) {
      /**
       * 2/4 — every status-moving event over the closure, in time order, then `seq`. Time, and
       * not `seq` alone, because a pulled operation re-emits its events dated at the ORIGIN's
       * instant (`cloud/reemit.ts`): applied after this device's own later change, such an event
       * has a higher `seq` and an earlier time, and only the time order is the one every device
       * that holds the same events replays alike. Within one database the two agree. The birth
       * is first whatever its instant: nothing happens to an issue before it exists, and a clock
       * on another device that reads earlier than the creating one does not change that.
       */
      const eventRows = this.stmt(
        `SELECT issue_id, kind, payload, created_at
           FROM events
          WHERE issue_id IN (SELECT value FROM json_each(?))
            AND ${STATUS_MOVING_SQL}
          ORDER BY issue_id, kind <> 'issue_created', ${EVENT_ORDER}`,
      ).all(jsonIds) as Array<{
        issue_id: string;
        kind: string;
        payload: string;
        created_at: string;
      }>;
      const eventsByIssue = new Map<
        string,
        Array<{ kind: string; createdAt: string; payload: Record<string, unknown> }>
      >();
      for (const row of eventRows) {
        let list = eventsByIssue.get(row.issue_id);
        if (!list) eventsByIssue.set(row.issue_id, (list = []));
        let payload: Record<string, unknown> = {};
        try {
          payload = JSON.parse(row.payload) as Record<string, unknown>;
        } catch {
          // A payload that will not parse is a payload the replay cannot read;
          // `statusAfterEvent` sees {} and refuses, routing to the fallback.
        }
        list.push({ kind: row.kind, createdAt: row.created_at, payload });
      }
      // A status two devices disagreed about reads as the decision from where the disagreement began.
      for (const [issueId, list] of eventsByIssue) {
        const settled = settleResolvedSpans(list);
        if (settled.resolved) resolvedSpans.add(issueId);
        eventsByIssue.set(issueId, settled.events);
      }

      /**
       * 3/4 — the no-holder clamp: the newest event of ANY kind on the issue, or comment or
       * document revision by anyone. Comments and revisions replicate and their events do not,
       * so without them a device that read the tail would stop an unheld issue's open interval
       * at its last re-emitted status change, where the writer counts through the latest
       * comment. The held clamp below reads both for the same reason. A deleted comment still
       * counts, as its event on the writer does.
       */
      const newestEvent = new Map<string, string>();
      for (const row of this.stmt(
        `SELECT issue_id, MAX(t) AS t FROM (
           SELECT issue_id, created_at AS t FROM events WHERE issue_id IN (SELECT value FROM json_each(?))
           UNION ALL
           SELECT issue_id, created_at AS t FROM comments WHERE issue_id IN (SELECT value FROM json_each(?))
           UNION ALL
           SELECT issue_id, created_at AS t FROM document_revisions WHERE issue_id IN (SELECT value FROM json_each(?))
         ) GROUP BY issue_id`,
      ).all(jsonIds, jsonIds, jsonIds) as Array<{ issue_id: string; t: string | null }>) {
        if (row.t) newestEvent.set(row.issue_id, row.t);
      }

      // 4/4 — the held clamp, from C1 itself.
      const claims = this.claimActivityFor(ids);

      for (const row of rows) {
        const clampAt = claims.get(row.id)?.lastActivityAt ?? newestEvent.get(row.id) ?? now;
        ownTimings.set(
          row.id,
          this.reconstructIntervals(row.status, eventsByIssue.get(row.id) ?? [], clampAt, asOf) ?? {
            ownActiveSeconds: this.approximateActiveOf(row, now),
            reviewSeconds: null,
            approximate: true,
            countedThrough: null,
          },
        );
      }
    } else {
      const skippedOwn: OwnTiming = { ownActiveSeconds: null, reviewSeconds: null, approximate: true, countedThrough: null };
      for (const row of rows) ownTimings.set(row.id, skippedOwn);
    }

    const childrenOf = new Map<string, typeof rows>();
    for (const row of rows) {
      if (!row.parent_id) continue;
      let list = childrenOf.get(row.parent_id);
      if (!list) childrenOf.set(row.parent_id, (list = []));
      list.push(row);
    }

    // Deepest first, so a parent always reads children that are already final.
    const timings = new Map<string, IssueTiming>();
    const effortOf = new Map<string, OwnEffort>();
    /**
     * Children carrying live work, per issue — not cancelled, or with a live issue beneath. A live
     * issue with none is a unit of work itself.
     */
    const liveChildCount = new Map<string, number>();
    /** The issue is not cancelled, or live work lies beneath it. */
    const carriesLive = new Map<string, boolean>();
    // One settings read for the whole walk: `categoryOf` re-checks the settings revision per call.
    const byStatus = this.settings().byId;
    const isCancelled = (status: string): boolean => byStatus.get(status)?.category === "cancelled";

    // Batch-fetch all telemetry data (attempts, transitions, evidence, views, blocker histories) once for the closure.
    let batchTelemetry: BatchIssueTelemetry | null = null;
    let edgeHistories: Map<string, { blocked: Array<[number, number]>; unexplained: Array<[number, number]>; settled: boolean }> | null = null;
    if (telemetry) {
      const factsByIssue = new Map<string, IssueFacts>();
      const identifiersByIssue = new Map<string, string | null>();
      const wallIssueIds: string[] = [];
      for (const row of rows) {
        const category = byStatus.get(row.status)?.category ?? null;
        factsByIssue.set(row.id, {
          exists: true,
          active: category === "active",
          checkoutAgent: row.checkout_agent,
          category,
          completedAt: row.completed_at,
          cancelledAt: row.cancelled_at,
        });
        identifiersByIssue.set(row.id, row.identifier);
        if (computeWall) {
          const own = ownTimings.get(row.id)!;
          if (!own.approximate && own.path !== undefined) wallIssueIds.push(row.id);
        }
      }
      batchTelemetry = batchIssueTelemetry(this.db, ids, factsByIssue, identifiersByIssue, asOf, computeWall);
      if (opts.attemptRecords) {
        for (const [id, record] of batchTelemetry.attemptsById) opts.attemptRecords.set(id, record);
      }
      edgeHistories = computeWall ? this.batchEdgeHistories(wallIssueIds, asOf) : new Map();
    }
    for (const row of [...rows].sort((a, b) => b.depth - a.depth)) {
      const own = ownTimings.get(row.id)!;
      const children = childrenOf.get(row.id) ?? [];
      const childStatusCounts = this.zeroStatusCounts();
      let childrenEstimatedSeconds: number | null = null;
      let childrenActiveSeconds: number | null = null;
      let childApproximate = false;
      // The recursive plan (STA-192), accumulated from each child's already-final
      // `subtreePlan` — the same deepest-first order the actuals rely on.
      let descendantsEstimatedSeconds: number | null = null;
      let contributingCount = 0;
      let unplannedCount = 0;
      let totalCount = 0;
      let liveChildren = 0;
      for (const child of children) {
        // Only configured statuses get a bucket; an orphaned id is counted
        // nowhere rather than inventing a key no consumer's schema knows about.
        const bucket = childStatusCounts[child.status];
        if (bucket !== undefined) childStatusCounts[child.status] = bucket + 1;
        if (child.estimated_seconds != null) {
          childrenEstimatedSeconds = (childrenEstimatedSeconds ?? 0) + child.estimated_seconds;
        }
        const childTiming = timings.get(child.id);
        if (childTiming?.activeSeconds != null) {
          childrenActiveSeconds = (childrenActiveSeconds ?? 0) + childTiming.activeSeconds;
        }
        if (childTiming?.approximate) childApproximate = true;
        const childPlan = childTiming?.subtreePlan;
        if (childPlan) {
          totalCount += 1 + childPlan.totalCount;
          // A child with no live work in it (cancelled, and everything beneath it
          // cancelled too) owes nothing: no labor and no gap. It is still on its
          // own timing, and in `totalCount`.
          if (!liveChildCount.has(child.id) || !carriesLive.get(child.id)) continue;
          liveChildren += 1;
          const cancelledChild = isCancelled(child.status);
          // The child's EFFECTIVE plan is its contribution — own if it has one,
          // else what flowed up through it. Never both, which is the whole rule.
          // A CANCELLED child's own estimate drops out, but cancelling a parent
          // does not cancel its children: the live ones beneath still flow up.
          const contribution =
            !cancelledChild && child.estimated_seconds != null
              ? child.estimated_seconds
              : liveChildCount.get(child.id)! > 0
                ? childPlan.descendantsEstimatedSeconds
                : null;
          if (contribution != null) {
            descendantsEstimatedSeconds = (descendantsEstimatedSeconds ?? 0) + contribution;
          }
          // A child that contributed its own estimate is ONE contributing unit,
          // and shadows whatever its subtree counted; otherwise its counts flow
          // up. A live, unestimated child with no live work beneath it is itself
          // a unit of work nobody planned: one gap.
          if (!cancelledChild && child.estimated_seconds != null) contributingCount += 1;
          else if (liveChildCount.get(child.id)! > 0) {
            contributingCount += childPlan.contributingCount;
            unplannedCount += childPlan.unplannedCount;
          } else unplannedCount += 1;
        }
      }
      liveChildCount.set(row.id, liveChildren);
      carriesLive.set(row.id, !isCancelled(row.status) || liveChildren > 0);
      const hasChildren = children.length > 0;
      const ownEstimate = row.estimated_seconds ?? null;
      timings.set(row.id, {
        estimatedSeconds: ownEstimate,
        ownActiveSeconds: own.ownActiveSeconds,
        // The headline. `cancelled` declines to report an actual at all — see
        // IssueTiming — and a parent reports its aggregation, never a stopwatch.
        activeSeconds:
          row.status === "cancelled" ? null : hasChildren ? childrenActiveSeconds : own.ownActiveSeconds,
        reviewSeconds: own.reviewSeconds,
        // OR, not "whichever fed the headline": if anything in this struct came
        // from the fallback, the struct says so. Over-flagging is safe;
        // under-flagging is a number claiming a provenance it does not have.
        approximate: own.approximate || childApproximate,
        // A parent's headline is an aggregate, so an instant describing the
        // parent's OWN open interval would be labelling the wrong number. Its
        // children carry their own liveness, which is where a reader should look.
        countedThrough: hasChildren ? null : own.countedThrough,
        childCount: children.length,
        childrenEstimatedSeconds,
        childrenActiveSeconds,
        childStatusCounts,
        subtreePlan: {
          // Own wins; otherwise the children's plan flows up unchanged.
          estimatedSeconds: ownEstimate ?? descendantsEstimatedSeconds,
          source:
            ownEstimate != null ? "own" : descendantsEstimatedSeconds != null ? "descendants" : "none",
          descendantsEstimatedSeconds,
          contributingCount,
          unplannedCount,
          totalCount,
        },
        ...noTelemetry(),
      });
      if (telemetry) {
        const timing = timings.get(row.id)!;
        Object.assign(
          timing,
          this.telemetryOf(
            row,
            own,
            children,
            timings,
            effortOf,
            asOf,
            timing,
            resolvedSpans.has(row.id),
            opts.contributing,
            batchTelemetry!,
            edgeHistories!,
          ),
        );
      }
    }

    for (const id of issueIds) {
      const timing = timings.get(id);
      if (timing) out.set(id, timing);
    }
    return out;
    });
  }

  /**
   * The effort and elapsed fields of one issue's timing (`design/timing-semantics.md`), from its
   * own replay, its attempts and its children's already-final timings.
   */
  private telemetryOf(
    row: Pick<IssueRow, "id" | "status" | "estimated_seconds" | "started_at" | "created_at" | "identifier">,
    own: OwnTiming,
    children: ReadonlyArray<Pick<IssueRow, "id" | "status" | "identifier">>,
    timings: Map<string, IssueTiming>,
    effortOf: Map<string, OwnEffort>,
    asOf: string,
    timing: IssueTiming,
    /** A status conflict was resolved on this issue: part of its history is the decision's reading (`settleResolvedSpans`). */
    conflictResolved = false,
    /** See `timingFor`'s `contributing`: filled with the attempts behind `workSeconds`. */
    contributing?: Map<string, string[]>,
    batchTelemetry?: BatchIssueTelemetry,
    edgeHistories?: ReadonlyMap<string, { blocked: Array<[number, number]>; unexplained: Array<[number, number]>; settled: boolean }>,
  ): Partial<IssueTiming> {
    const missing: Record<string, string> = {};
    const category = this.categoryOf(row.status);
    const cancelled = category === "cancelled";
    const parent = children.length > 0;
    const effort = batchTelemetry ? (batchTelemetry.effortByIssue.get(row.id) ?? EMPTY_ISSUE_EFFORT) : issueEffort(this.db, row.id);
    effortOf.set(row.id, { orchestration: effort.orchestrators.seconds });

    // ---- work
    const ownWorkSeconds = effort.workers.seconds;
    const ownReason: WorkMissingReason | null = ownWorkSeconds !== null ? null : row.started_at ? "no_worker_attempt" : "never_started";
    if (ownReason !== null) missing.ownWorkSeconds = ownReason;
    let workSeconds: number | null;
    let inputs = new Set<EffortInput>();
    /** Why a work record's figure is null, typed so every code has a level (`WORK_REASON_LEVEL`). */
    let workMissing: WorkMissingReason | null = null;
    let reconstructed = false;
    let coverage: TimingQuality["work"]["coverage"] = null;
    const missingInputs: string[] = [];
    const behind: string[] = [];
    if (!parent) {
      for (const attempt of effort.workers.attempts) behind.push(attempt.id);
      workSeconds = ownWorkSeconds;
      workMissing = ownReason;
      if (ownReason !== null) missing.workSeconds = ownReason;
      for (const input of effort.workers.inputs) inputs.add(input);
      if (hasCaptureGap(row.started_at, effort.firstWorkerStart)) inputs.add("capture_gap");
      reconstructed = effort.workers.reconstructed;
    } else {
      let known = 0;
      let total = 0;
      let sum = 0;
      for (const child of children) {
        const childTiming = timings.get(child.id);
        if (!childTiming || this.categoryOf(child.status) === "cancelled") continue;
        if (childTiming.missing.workSeconds === "never_started") continue;
        total += 1;
        if (childTiming.workSeconds === null) {
          missingInputs.push(child.identifier);
          continue;
        }
        known += 1;
        sum += childTiming.workSeconds;
        behind.push(...(contributing?.get(child.id) ?? []));
        // A child's inputs came out of this same method, typed as EffortInput when they were made.
        for (const input of childTiming.quality.work.inputs) inputs.add(input as EffortInput);
        if (childTiming.quality.work.state === "reconstructed") reconstructed = true;
      }
      coverage = { known, total, partial: known < total };
      if (known < total) inputs.add("partial");
      if (total === 0) {
        workSeconds = null;
        workMissing = "never_started";
        missing.workSeconds = workMissing;
      } else if (known === 0) {
        workSeconds = null;
        workMissing = "input_missing";
        missing.workSeconds = workMissing;
      } else workSeconds = sum;
    }
    if (cancelled) {
      workSeconds = null;
      missing.workSeconds = "not_applicable_cancelled";
      inputs = new Set();
    }
    contributing?.set(row.id, cancelled ? [] : behind);
    // The precedence lives in one place (`telemetry/quality.ts`); a cancelled issue owes no work and has no state.
    const work = cancelled ? null : workQuality({ workSeconds, missingReason: workMissing, reconstructed, inputs: [...inputs] });
    const state: WorkQualityState | null = work?.state ?? null;

    // ---- orchestration: own orchestrator attempts plus the children's
    let orchestrationSeconds: number | null = effort.orchestrators.seconds;
    for (const child of children) {
      const childSeconds = timings.get(child.id)?.orchestrationSeconds ?? null;
      if (childSeconds !== null) orchestrationSeconds = (orchestrationSeconds ?? 0) + childSeconds;
    }
    if (orchestrationSeconds === null) missing.orchestrationSeconds = "no_orchestrator_attempt";

    // ---- the elapsed partition, device-local
    const views = batchTelemetry ? (batchTelemetry.viewsByIssue.get(row.id) ?? []) : viewsOfIssue(this.db, row.id, asOf);
    const inferredEnds = inferredEndsOf(views, effort.workers);
    let wall: WallTiming | null = null;
    const wallInputs = new Set<string>();
    if (own.approximate || own.path === undefined) {
      missing.wall = "replay_unavailable";
    } else {
      const edges = edgeHistories?.get(row.id) ?? this.edgeHistory(row.id, asOf);
      const result = partition({
        parent,
        path: own.path,
        asOf,
        attempts: parent ? [] : this.coverageOf(views, asOf, inferredEnds, batchTelemetry?.transitionsByAttempt),
        blocked: edges.blocked,
        unexplainedBlocked: edges.unexplained,
      });
      if (result === null) missing.wall = "never_started";
      else {
        wall = { startAt: result.startAt, endAt: result.endAt, through: result.through, seconds: result.seconds, buckets: result.buckets };
        for (const input of result.inputs) wallInputs.add(input);
        // Its own resolved status conflict, or a blocker's: part of the span is a decision's reading.
        if (conflictResolved || edges.settled) wallInputs.add("conflict_resolved");
      }
    }
    const leadSeconds = wall === null ? null : secondsBetween(row.created_at, wall.startAt);
    if (wall === null) missing.leadSeconds = missing.wall!;

    // ---- the estimate ratio, for the eligible population only
    const eligible =
      timing.subtreePlan.source === "own" && category === "done" && state === "exact" && workSeconds !== null && (row.estimated_seconds ?? 0) > 0;
    const estimateRatio = eligible ? workSeconds! / row.estimated_seconds! : null;

    return {
      workSeconds,
      ownWorkSeconds,
      orchestrationSeconds,
      leadSeconds,
      estimateRatio,
      wall,
      resumeGaps: resumeGapsOf(views, inferredEnds),
      quality: {
        work: { state, inputs: [...inputs].sort(), reasons: work?.reasons ?? [], coverage, missingInputs },
        wall: this.wallQualityOf(wall, missing.wall ?? null, timing.approximate, wallInputs),
      },
      missing,
    };
  }

  /**
   * The wall record's one state: `missing` with `missing.wall`'s code when there is no `wall`;
   * otherwise `approximate` on any device-local input, or when `timing.approximate` is set (a
   * parent whose children fell back to the two-timestamp reading: reason `timing_approximate`).
   */
  private wallQualityOf(wall: WallTiming | null, missingReason: string | null, timingApproximate: boolean, inputs: ReadonlySet<string>): TimingQuality["wall"] {
    const sorted = [...inputs].sort();
    const quality = wallQuality({ present: wall !== null, missingReason, inputs: wall !== null && timingApproximate ? [...sorted, "timing_approximate"] : sorted });
    return { state: quality.state, inputs: sorted, reasons: quality.reasons };
  }

  /**
   * A leaf's worker attempts as this device's ledger reads them, for the elapsed partition:
   * each one's end (stored, the orphan's `endedAtBound`, or `asOf` while open), its evidence
   * limit, and its pauses.
   */
  private coverageOf(
    views: readonly AttemptView[],
    asOf: string,
    inferredEnds: ReadonlyMap<string, string>,
    transitionsByAttempt?: ReadonlyMap<string, readonly AttemptTransition[]>,
  ): CoverageAttempt[] {
    return views
      .filter((view) => view.role === "worker")
      .map((view) => {
        const open = view.state !== "ended";
        /**
         * A steal's or a stale release's end is the later of the stored end and the replicated
         * evidence, as `workSeconds` reads it: the stored one can miss evidence that had not
         * reached the ending device. An orphan's is its `endedAtBound` or stored end, its
         * agent's last activity: this axis is elapsed, and where that overlaps a successor's
         * tenure (two offline checkouts) both really held the issue, which the precedence
         * resolves. The successor limit is effort's rule against counting seconds twice.
         */
        const stolenOrReleased = view.storedState === "ended" && view.endDetection === "inferred" && (view.endReason === "claim_stolen" || view.endReason === "released_stale");
        const end = open ? asOf : ((stolenOrReleased ? inferredEnds.get(view.id) : undefined) ?? view.endedAt ?? view.endedAtBound ?? view.startedAt);
        const transitions = transitionsByAttempt ? (transitionsByAttempt.get(view.id) ?? []) : transitionsOf(this.db, view.id);
        return {
          id: view.id,
          resumesAttemptId: view.resumesAttemptId,
          chainEnd: open ? null : (inferredEnds.get(view.id) ?? view.endedAt ?? null),
          startedAt: view.startedAt,
          end,
          countedThrough: open ? (view.countedThrough ?? view.startedAt) : end,
          open,
          interruptedOrOrphaned: view.outcome === "interrupted" || view.outcome === "orphaned",
          pauses: pausesOf(transitions, view.startedAt, end),
        };
      });
  }

  /**
   * Batched version of {@link edgeHistory} for all issues in a `timingFor` closure that compute
   * wall time: 2 SQL queries when no blockers exist, 4-5 when blockers exist, instead of N+1.
   */
  private batchEdgeHistories(
    issueIds: readonly string[],
    asOf: string,
  ): Map<string, { blocked: Array<[number, number]>; unexplained: Array<[number, number]>; settled: boolean }> {
    const out = new Map<string, { blocked: Array<[number, number]>; unexplained: Array<[number, number]>; settled: boolean }>();
    if (issueIds.length === 0) return out;
    const forever = Math.max(Date.parse(asOf), nowMs()) + 1;
    const jsonIds = JSON.stringify(issueIds);

    const rawEvents = this.stmt(
      `SELECT issue_id, payload, created_at FROM events
        WHERE issue_id IN (SELECT value FROM json_each(?)) AND kind = 'blockers_changed'
        ORDER BY issue_id, ${EVENT_ORDER}`,
    ).all(jsonIds) as Array<{ issue_id: string; payload: string; created_at: string }>;

    const parsedByIssue = new Map<string, Array<{ at: number; byId: string[] | null; byIdent: string[] }>>();
    const neededIdentifiers = new Set<string>();
    for (const row of rawEvents) {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(row.payload) as Record<string, unknown>;
      } catch {
        // Unreadable: an empty set, which the relations below then explain or do not.
      }
      const byId = Array.isArray(payload.blockedByIds) ? payload.blockedByIds.filter((id): id is string => typeof id === "string") : null;
      const byIdent =
        byId === null && Array.isArray(payload.blockedBy)
          ? payload.blockedBy.filter((identifier): identifier is string => typeof identifier === "string")
          : [];
      for (const ident of byIdent) neededIdentifiers.add(ident);
      let list = parsedByIssue.get(row.issue_id);
      if (!list) parsedByIssue.set(row.issue_id, (list = []));
      list.push({ at: Date.parse(row.created_at), byId, byIdent });
    }

    const idByIdentifier = new Map<string, string>();
    if (neededIdentifiers.size > 0) {
      const identRows = this.stmt("SELECT id, identifier FROM issues WHERE identifier IN (SELECT value FROM json_each(?))").all(
        JSON.stringify([...neededIdentifiers]),
      ) as Array<{ id: string; identifier: string }>;
      for (const row of identRows) idByIdentifier.set(row.identifier, row.id);
    }

    const relationRows = this.stmt(
      "SELECT blocked_id, blocker_id, created_at FROM relations WHERE blocked_id IN (SELECT value FROM json_each(?)) AND type = 'blocks'",
    ).all(jsonIds) as Array<{ blocked_id: string; blocker_id: string; created_at: string }>;
    const heldByIssue = new Map<string, Array<{ blocker_id: string; created_at: string }>>();
    for (const row of relationRows) {
      let list = heldByIssue.get(row.blocked_id);
      if (!list) heldByIssue.set(row.blocked_id, (list = []));
      list.push({ blocker_id: row.blocker_id, created_at: row.created_at });
    }

    const allBlockerIds = new Set<string>();
    const issuePresence = new Map<string, { presence: Map<string, Array<[number, number]>>; unexplainedIds: Set<string> }>();
    for (const issueId of issueIds) {
      const raw = parsedByIssue.get(issueId);
      const held = heldByIssue.get(issueId) ?? [];
      if (!raw && held.length === 0) {
        out.set(issueId, { blocked: [], unexplained: [], settled: false });
        continue;
      }
      const events = (raw ?? []).map((ev) => {
        const ids =
          ev.byId ??
          ev.byIdent.map((identifier) => idByIdentifier.get(identifier)).filter((id): id is string => id !== undefined);
        return { at: ev.at, ids: new Set(ids) };
      });
      const presence = new Map<string, Array<[number, number]>>();
      const add = (id: string, from: number, to: number): void => {
        let list = presence.get(id);
        if (!list) presence.set(id, (list = []));
        list.push([from, to]);
        allBlockerIds.add(id);
      };
      events.forEach((event, index) => {
        const to = index + 1 < events.length ? events[index + 1]!.at : forever;
        for (const id of event.ids) add(id, event.at, to);
      });
      const lastSet = events.length > 0 ? events[events.length - 1]!.ids : new Set<string>();
      const unexplainedIds = new Set<string>();
      for (const edge of held) {
        if (lastSet.has(edge.blocker_id)) continue;
        unexplainedIds.add(edge.blocker_id);
        add(edge.blocker_id, Date.parse(edge.created_at), forever);
      }
      const heldIds = new Set(held.map((edge) => edge.blocker_id));
      for (const id of lastSet) if (!heldIds.has(id)) unexplainedIds.add(id);
      issuePresence.set(issueId, { presence, unexplainedIds });
    }

    const unresolvedByBlocker = new Map<string, { intervals: Array<[number, number]>; settled: boolean }>();
    if (allBlockerIds.size > 0) {
      const jsonBlockers = JSON.stringify([...allBlockerIds]);
      const blockerRows = this.stmt(
        "SELECT id, status, created_at, completed_at, cancelled_at, updated_at FROM issues WHERE id IN (SELECT value FROM json_each(?))",
      ).all(jsonBlockers) as Array<{
        id: string;
        status: string;
        created_at: string;
        completed_at: string | null;
        cancelled_at: string | null;
        updated_at: string;
      }>;
      const blockerEvents = this.stmt(
        `SELECT issue_id, kind, payload, created_at FROM events
          WHERE issue_id IN (SELECT value FROM json_each(?)) AND ${STATUS_MOVING_SQL}
          ORDER BY issue_id, ${EVENT_ORDER}`,
      ).all(jsonBlockers) as Array<{ issue_id: string; kind: string; payload: string; created_at: string }>;
      const eventsByBlocker = new Map<string, Array<{ kind: string; createdAt: string; payload: Record<string, unknown> }>>();
      for (const ev of blockerEvents) {
        let list = eventsByBlocker.get(ev.issue_id);
        if (!list) eventsByBlocker.set(ev.issue_id, (list = []));
        let payload: Record<string, unknown> = {};
        try {
          payload = JSON.parse(ev.payload) as Record<string, unknown>;
        } catch {
          // unreadable: the replay below skips it
        }
        list.push({ kind: ev.kind, createdAt: ev.created_at, payload });
      }
      const byStatus = this.settings().byId;
      const resolvedCategory = (status: string | null): boolean => {
        const category = status === null ? null : (byStatus.get(status)?.category ?? null);
        return category === "done" || category === "cancelled";
      };
      for (const row of blockerRows) {
        const settled = settleResolvedSpans(eventsByBlocker.get(row.id) ?? []);
        const events = settled.events;
        let intervals: Array<[number, number]>;
        if (events.length === 0) {
          if (!resolvedCategory(row.status)) intervals = [[Number.MIN_SAFE_INTEGER, forever]];
          else {
            const at = row.completed_at ?? row.cancelled_at ?? row.updated_at;
            intervals = [[Number.MIN_SAFE_INTEGER, Date.parse(at)]];
          }
        } else {
          const spans: Array<[number, number]> = [];
          let openFrom: number | null = Number.MIN_SAFE_INTEGER;
          for (const event of events) {
            const status = this.statusAfterEvent(event.kind, event.payload);
            if (status === null) continue;
            const at = Date.parse(event.createdAt);
            if (resolvedCategory(status)) {
              if (openFrom !== null) spans.push([openFrom, at]);
              openFrom = null;
            } else if (openFrom === null) openFrom = at;
          }
          if (openFrom !== null) spans.push([openFrom, forever]);
          intervals = union(spans);
        }
        unresolvedByBlocker.set(row.id, { intervals, settled: settled.resolved });
      }
    }

    for (const [issueId, { presence, unexplainedIds }] of issuePresence) {
      const blocked: Array<[number, number]> = [];
      const unexplained: Array<[number, number]> = [];
      let anySettled = false;
      for (const [blockerId, spans] of presence) {
        const resolved = unresolvedByBlocker.get(blockerId);
        if (!resolved) continue;
        if (resolved.settled) anySettled = true;
        const both = intersect(union(spans), resolved.intervals);
        blocked.push(...both);
        if (unexplainedIds.has(blockerId)) unexplained.push(...both);
      }
      out.set(issueId, { blocked: union(blocked), unexplained: union(unexplained), settled: anySettled });
    }
    return out;
  }

  /**
   * When an issue had an unresolved blocker (`design/timing-semantics.md`, "Dependency edge
   * history"), as half-open intervals in milliseconds. The sources, in order of authority:
   * the issue's `blockers_changed` events (each the whole set after the change); for an edge
   * none of them explains, its `relations.created_at` onwards (and that time is reported
   * separately, as `edge_history_incomplete`); and each blocker's own status-moving events
   * for when it resolved and reopened.
   */
  private edgeHistory(issueId: string, asOf: string): { blocked: Array<[number, number]>; unexplained: Array<[number, number]>; settled: boolean } {
    const forever = Math.max(Date.parse(asOf), nowMs()) + 1;
    const events = (
      this.db
        .prepare(`SELECT payload, created_at FROM events WHERE issue_id = ? AND kind = 'blockers_changed' ORDER BY ${EVENT_ORDER}`)
        .all(issueId) as Array<{ payload: string; created_at: string }>
    ).map((row) => {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(row.payload) as Record<string, unknown>;
      } catch {
        // Unreadable: an empty set, which the relations below then explain or do not.
      }
      const byId = Array.isArray(payload.blockedByIds) ? payload.blockedByIds.filter((id): id is string => typeof id === "string") : null;
      const ids =
        byId ??
        (Array.isArray(payload.blockedBy) ? payload.blockedBy : [])
          .filter((identifier): identifier is string => typeof identifier === "string")
          .map((identifier) => (this.stmt("SELECT id FROM issues WHERE identifier = ?").get(identifier) as { id: string } | undefined)?.id)
          .filter((id): id is string => id !== undefined);
      return { at: Date.parse(row.created_at), ids: new Set(ids) };
    });
    const presence = new Map<string, Array<[number, number]>>();
    const add = (id: string, from: number, to: number): void => {
      const list = presence.get(id) ?? [];
      list.push([from, to]);
      presence.set(id, list);
    };
    events.forEach((event, index) => {
      const to = index + 1 < events.length ? events[index + 1]!.at : forever;
      for (const id of event.ids) add(id, event.at, to);
    });
    const lastSet = events.length > 0 ? events[events.length - 1]!.ids : new Set<string>();
    const unexplainedIds = new Set<string>();
    const held = this.stmt("SELECT blocker_id, created_at FROM relations WHERE blocked_id = ? AND type = 'blocks'")
      .all(issueId) as Array<{ blocker_id: string; created_at: string }>;
    for (const edge of held) {
      if (lastSet.has(edge.blocker_id)) continue;
      unexplainedIds.add(edge.blocker_id);
      add(edge.blocker_id, Date.parse(edge.created_at), forever);
    }
    /**
     * And the other way round: the newest event names an edge this device no longer holds. Its
     * removal was narrated nowhere (a cascade, a rewind by an older build), so the time it is
     * taken to go on existing is the history's guess, and the record says so.
     */
    const heldIds = new Set(held.map((edge) => edge.blocker_id));
    for (const id of lastSet) if (!heldIds.has(id)) unexplainedIds.add(id);
    const blocked: Array<[number, number]> = [];
    const unexplained: Array<[number, number]> = [];
    const settledBlockers = new Set<string>();
    for (const [blockerId, spans] of presence) {
      const unresolved = this.unresolvedIntervalsOf(blockerId, forever, settledBlockers);
      if (unresolved === null) {
        // A blocker this device does not hold: nothing says when it resolved.
        continue;
      }
      const both = intersect(union(spans), unresolved);
      blocked.push(...both);
      if (unexplainedIds.has(blockerId)) unexplained.push(...both);
    }
    return { blocked: union(blocked), unexplained: union(unexplained), settled: settledBlockers.size > 0 };
  }

  /** When an issue was open (not `done`/`cancelled`), from its own status-moving events; its row when it has none. */
  private unresolvedIntervalsOf(issueId: string, forever: number, settledBlockers?: Set<string>): Array<[number, number]> | null {
    const row = this.stmt("SELECT status, created_at, completed_at, cancelled_at, updated_at FROM issues WHERE id = ?").get(issueId) as
      | { status: string; created_at: string; completed_at: string | null; cancelled_at: string | null; updated_at: string }
      | undefined;
    if (!row) return null;
    const rawEvents = this.db
      .prepare(
        `SELECT kind, payload, created_at FROM events WHERE issue_id = ?
            AND ${STATUS_MOVING_SQL} ORDER BY ${EVENT_ORDER}`,
      )
      .all(issueId) as Array<{ kind: string; payload: string; created_at: string }>;
    // A blocker's resolved status conflict reads as its decision, as the blocker's own replay reads it.
    const parsed = rawEvents.map((event) => {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(event.payload) as Record<string, unknown>;
      } catch {
        // unreadable: the replay below skips it
      }
      return { kind: event.kind, createdAt: event.created_at, payload };
    });
    const settled = settleResolvedSpans(parsed);
    if (settled.resolved) settledBlockers?.add(issueId);
    const events = settled.events;
    const resolvedCategory = (status: string | null): boolean => {
      const category = status === null ? null : this.categoryOf(status);
      return category === "done" || category === "cancelled";
    };
    if (events.length === 0) {
      if (!resolvedCategory(row.status)) return [[Number.MIN_SAFE_INTEGER, forever]];
      const at = row.completed_at ?? row.cancelled_at ?? row.updated_at;
      return [[Number.MIN_SAFE_INTEGER, Date.parse(at)]];
    }
    const out: Array<[number, number]> = [];
    let openFrom: number | null = Number.MIN_SAFE_INTEGER;
    for (const event of events) {
      const status = this.statusAfterEvent(event.kind, event.payload);
      if (status === null) continue;
      const at = Date.parse(event.createdAt);
      if (resolvedCategory(status)) {
        if (openFrom !== null) out.push([openFrom, at]);
        openFrom = null;
      } else if (openFrom === null) openFrom = at;
    }
    if (openFrom !== null) out.push([openFrom, forever]);
    return union(out);
  }

  /**
   * Timing for one issue. Always returns a value — see `timingFor` for why this
   * differs from `claimActivity`, which returns null for an unheld issue.
   */
  timing(ref: string): IssueTiming {
    const row = this.requireRow(ref);
    return this.timingFor([row.id]).get(row.id) ?? this.emptyTiming();
  }

  /**
   * The `{ timing, childrenTiming }` pair every DETAIL surface attaches beside a
   * context payload — MCP `get_task`, HTTP `/api/issue`, HTTP `/api/agent-context`
   * and CLI `show --json`.
   *
   * It exists as ONE store method rather than as four hand-assembled literals for
   * the same reason `/api/agent-context` calls `store.context()` instead of
   * rebuilding it: the surfaces are held equal by sharing the code, not by four
   * authors remembering the same shape. `test/ui-agent-context.test.ts` asserts
   * deep equality between get_task and that route, and it can only keep doing so
   * if both spread the identical expression.
   *
   * `childrenTiming` is keyed by child IDENTIFIER (`STA-42`), not by the internal
   * uuid. Both join fine against the `children: Issue[]` already in the payload,
   * so the tiebreak is legibility: this is a document an agent reads and a human
   * debugs, and a map keyed by `4408738e-7edd-…` is unreadable in both roles —
   * and unpinnable in a golden, where uuids are tokenized as values but keys are
   * not. Identifier is the handle every other cross-referencing payload in this
   * codebase uses (see the graph route's `parent`).
   *
   * DIRECT children only — see `timingFor` for why depth-1 is the honest rollup.
   */
  detailTiming(ref: string): {
    predictionsAtStart?: { estimateSeconds: number | null; forecastSeconds: number | null };
    timing: IssueTiming;
    childrenTiming: Record<string, IssueTiming>;
  } {
    return this.readScope(() => {
    const row = this.requireRow(ref);
    const children = this.stmt(`SELECT id, identifier FROM issues WHERE parent_id = ? AND ${visibleSql(this.db)} ORDER BY created_at`)
      .all(row.id) as Array<{ id: string; identifier: string }>;
    const all = this.timingFor([row.id, ...children.map((child) => child.id)]);
    const childrenTiming: Record<string, IssueTiming> = {};
    for (const child of children) {
      const timing = all.get(child.id);
      if (timing) childrenTiming[child.identifier] = timing;
    }
    const timing = all.get(row.id) ?? this.emptyTiming();
    if (children.length || this.categoryOf(row.status) !== "done") return { timing, childrenTiming };
    // Reopened tasks keep the first worker's baseline. Never substitute a later edit
    // or a forecast calibrated on the very outcome being scored.
    const start = attemptsOfIssue(this.db, row.id).find(isWorkerAttempt)?.estimateAtStart;
    const positive = (seconds?: number | null) => typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? seconds : null;
    const predictionsAtStart = {
      estimateSeconds: start?.source === "own" ? positive(start.estimatedSeconds) : null,
      forecastSeconds: positive(start?.forecastSeconds),
    };
    return { timing, childrenTiming, predictionsAtStart };
    });
  }

  /**
   * The CERTIFIED plan of a parent (`core/plan-rollup.ts`): labor, coverage and the critical
   * path, on every detail surface as `planSummary`. Null for an issue with no children: its plan
   * is its own estimate, already on `timing`.
   */
  planSummary(ref: string): PlanSummary | null {
    const row = this.requireRow(ref);
    const hasChildren = this.stmt(`SELECT 1 FROM issues WHERE parent_id = ? AND ${visibleSql(this.db)} LIMIT 1`).get(row.id);
    return hasChildren ? this.planSummariesFor([row.id]).get(row.id)! : null;
  }

  /**
   * `staple compare` / MCP `compare_plans` / HTTP `/api/compare`: the certified plan of each
   * named issue, side by side, with no tree in the payload. `overlaps` names every compared issue
   * that lies inside another one, whose labor is therefore already part of the other's.
   */
  comparePlans(refs: readonly string[]): PlanComparison {
    if (refs.length === 0) throw new StapleError("validation", "compare needs at least one issue");
    if (refs.length > COMPARE_MAX_REFS) {
      throw new StapleError("validation", `compare takes at most ${COMPARE_MAX_REFS} issues, got ${refs.length}`);
    }
    const rows = [...new Map(refs.map((ref) => this.requireRow(ref)).map((row) => [row.id, row])).values()];
    const ids = rows.map(row => row.id);
    const trees = this.subtrees(ids);
    const summaries = this.summariesOf(ids, trees);
    const overlaps: PlanComparison["overlaps"] = [];
    const within = new Map(rows.map((row) => [row.id, new Set(trees.get(row.id)?.map((node) => node.id))]));
    for (const row of rows) {
      for (const other of rows) {
        if (other.id !== row.id && within.get(other.id)!.has(row.id)) {
          overlaps.push({ ref: row.identifier, within: other.identifier });
        }
      }
    }
    return {
      plans: rows.map((row) => ({
        ref: row.identifier,
        title: row.title,
        kind: row.kind,
        status: row.status,
        ...summaries.get(row.id)!,
      })),
      overlaps,
    };
  }

  /**
   * `staple timing quality` / MCP `timing_quality` / `GET /api/timing/quality`: the quality
   * states of a filtered population's timing records, the coverage of each over the ELIGIBLE
   * population (the leaves resolved `done`), the estimate-ratio aggregates over the ratio
   * population, and the eligible records the selection admits, bounded and keyset-cursored
   * (`telemetry/cohort.ts`). A pure read.
   *
   * Filters: `kind` (any of), `parent` (every issue beneath it), `since` (resolved at or after:
   * an ISO instant or a duration meaning that long ago; open issues then fall outside). The
   * selection: `include` (the admitted states, default all), `exclude` (states removed from
   * them) and `excludeReasons` (reason codes that drop a record). A record is admitted when its
   * state and the level of every reason it carries are admitted. Counts and coverage never move.
   *
   * Errors name the fields (`exclude`, `excludeReasons`, `since`), not a surface's spelling of
   * them, since the CLI, MCP and HTTP all answer them.
   */
  timingQuality(query: TimingQualityQuery = {}, asOf: string = nowIso()): TimingQualityReport {
    return this.readScope(() => {
    const kinds = query.kind === undefined || query.kind.length === 0 ? null : [...new Set(query.kind)];
    for (const kind of kinds ?? []) this.assertConfiguredKind(kind);
    const states = (field: string, values: readonly string[] | undefined): WorkState[] => {
      const out = [...new Set(values ?? [])];
      for (const state of out) {
        if (!(WORK_STATES as readonly string[]).includes(state)) {
          throw new StapleError(
            "validation",
            `${field} takes work quality states (${WORK_STATES.join(", ")}); got "${state}". provider-unavailable is a budget state and no issue carries it.`,
          );
        }
      }
      return WORK_ORDER.filter((state) => out.includes(state));
    };
    const include = query.include === undefined || query.include.length === 0 ? [...WORK_ORDER] : states("include", query.include);
    const exclude = states("exclude", query.exclude);
    if (!include.some((state) => !exclude.includes(state))) {
      throw new StapleError("validation", `The selection admits no state: include (${include.join(", ")}) minus exclude (${exclude.join(", ")}) is empty.`);
    }
    const excludeReasons = [...new Set(query.excludeReasons ?? [])].sort();
    for (const reason of excludeReasons) {
      if (!(reason in WORK_REASON_LEVEL)) {
        throw new StapleError("validation", `excludeReasons takes work reason codes (${Object.keys(WORK_REASON_LEVEL).join(", ")}); got "${reason}".`);
      }
    }
    const limit = pageLimit(query.limit);
    const parentRow = query.parent === undefined ? null : this.requireRow(query.parent);
    const since = parseSince(query.since, asOf, "since");
    const filter: TimingQualityReport["filter"] = { kind: kinds, parent: parentRow?.identifier ?? null, since, include, exclude, excludeReasons };
    // Fingerprinted as given, so a relative `since` keeps naming the same walk.
    const scope = { kind: kinds, parent: parentRow?.id ?? null, since: query.since ?? null, include, exclude, excludeReasons };
    const after = query.cursor === undefined ? null : decodeKeysetCursor("timing_quality", scope, query.cursor);

    const { inFilter, eligibleRows, ratioParentRows, notEligible } = this.analyticsPopulation({ kinds, priorities: null, parentRow, since });
    const timings = this.timingFor([...eligibleRows, ...ratioParentRows].map((row) => row.id), asOf);
    const memberOf = (row: AnalyticsRow): CohortMember => {
      const timing = timings.get(row.id)!;
      return {
        id: row.id,
        identifier: row.identifier,
        title: row.title,
        kind: row.kind,
        status: row.status,
        completedAt: row.completed_at,
        estimatedSeconds: row.estimated_seconds ?? null,
        workSeconds: timing.workSeconds,
        estimateRatio: timing.estimateRatio,
        work: { state: timing.quality.work.state!, reasons: timing.quality.work.reasons },
        wall: { state: timing.quality.wall.state!, reasons: timing.quality.wall.reasons },
      };
    };
    const byKey = (a: CohortMember, b: CohortMember): number => {
      const x = cohortKey(a);
      const y = cohortKey(b);
      return x.at === y.at ? (x.id < y.id ? -1 : x.id > y.id ? 1 : 0) : x.at < y.at ? -1 : 1;
    };
    const members = eligibleRows.map(memberOf).sort(byKey);
    const ratioMembers = [
      ...members.filter((member) => (member.estimatedSeconds ?? 0) > 0),
      ...ratioParentRows.map(memberOf),
    ].sort(byKey);
    return cohortReport({
      asOf,
      filter,
      population: { issues: inFilter.length, eligible: members.length, notEligible },
      members,
      ratioMembers,
      ratioParents: ratioParentRows.length,
      after,
      limit,
      scope,
    });
    });
  }

  /**
   * `staple calibrate` / MCP `calibration_cohorts` / `GET /api/calibration`: calibration cohorts
   * over the trusted samples of a filtered population (`telemetry/calibration.ts`,
   * design/timing-semantics.md "Calibration cohorts"). The population is the ratio population
   * of {@link timingQuality}; the `exact` set is always read, and `include: ["reconstructed"]`
   * adds the reconstructed set beside it, never pooled. Lists cohorts (default) or samples,
   * bounded and keyset-cursored. A pure read.
   *
   * Filters: `kind` and `priority` (any of), `parent` (every issue beneath it), `since`
   * (resolved at or after). Errors name the fields, not a surface's spelling of them.
   */
  calibration(query: CalibrationQuery = {}, asOf: string = nowIso()): CalibrationReport {
    return this.readScope(() => {
    const kinds = query.kind === undefined || query.kind.length === 0 ? null : [...new Set(query.kind)].sort();
    for (const kind of kinds ?? []) this.assertConfiguredKind(kind);
    const priorities = query.priority === undefined || query.priority.length === 0 ? null : [...new Set(query.priority)].sort();
    for (const priority of priorities ?? []) assertPriority(priority);
    for (const set of query.include ?? []) {
      if (!(EVIDENCE_SETS as readonly string[]).includes(set)) {
        throw new StapleError(
          "validation",
          `include takes evidence sets (reconstructed; exact is always read); got "${set}". Approximate, timing-floor and missing records are never calibration samples.`,
        );
      }
    }
    const include: EvidenceSet[] = (query.include ?? []).includes("reconstructed") ? ["exact", "reconstructed"] : ["exact"];
    const list = query.list ?? "cohorts";
    if (list !== "cohorts" && list !== "samples") throw new StapleError("validation", `list takes cohorts or samples; got "${list}".`);
    const limit = pageLimit(query.limit);
    const parentRow = query.parent === undefined ? null : this.requireRow(query.parent);
    const since = parseSince(query.since, asOf, "since");
    // Fingerprinted as given, so a relative `since` keeps naming the same walk.
    const scope = { kind: kinds, priority: priorities, parent: parentRow?.id ?? null, since: query.since ?? null, include, list };
    const after = query.cursor === undefined ? null : decodeKeysetCursor(list === "samples" ? "calibration_samples" : "calibration_cohorts", scope, query.cursor);

    const forRows = (query.for ?? []).map((ref) => this.requireRow(ref));
    const pinnedModel = query.model === undefined ? null : query.model.trim();
    if (pinnedModel === "") throw new StapleError("validation", "model must name a model (as --model on checkout does); got an empty value.");
    if (pinnedModel !== null && forRows.length === 0) throw new StapleError("validation", "model pins the model of the issues to forecast; name them with for.");
    if (forRows.length > limit) throw new StapleError("validation", `for takes at most ${limit} issues (the limit); got ${forRows.length}.`);
    const { inFilter, ratioParentRows, members, forecastKey } = this.calibrationBasis({ kinds, priorities, parentRow, since, forRows, pinnedModel }, asOf);
    return calibrationReport({
      asOf,
      filter: { kind: kinds, priority: priorities, parent: parentRow?.identifier ?? null, since, include },
      // As given: a relative `since` resolves against the read's clock, and the members already pin the population.
      sinceGiven: query.since ?? null,
      repositoryId: readStoredRepositoryId(this.db),
      parentId: parentRow?.id ?? null,
      population: { issues: inFilter.length, ratio: members.length, parents: ratioParentRows.length },
      members,
      list,
      after,
      limit,
      scope,
      forecast: forRows.map((row) => ({
        identifier: row.identifier,
        title: row.title,
        status: row.status,
        estimateSeconds: row.estimated_seconds,
        dimensions: forecastKey(row),
      })),
    });
    });
  }

  /**
   * Each issue's remaining work exactly as `staple forecast` weighs it as a unit
   * (`telemetry/forecast.ts` `unitRemaining`): its estimate scaled by its class's calibrated
   * ratio (`forecastDuration`, the `exact` set, the unfiltered population `staple calibrate`
   * reads — the "a forecast scales an estimate by" figure of the Estimates view); the
   * conditional remainder once work has started; 0 while it waits for review; null when it is
   * unknown (no estimate, no samples, beyond its class's range). `estimateSeconds` is its own
   * estimate. The calibration population is read once and reused until the data it is built
   * from changes (`forecastPopulation`).
   */
  remainingForecasts(ids: readonly string[], asOf: string = nowIso()): Map<string, { estimateSeconds: number | null; seconds: number | null }> {
    return this.readScope(() => {
    const out = new Map<string, { estimateSeconds: number | null; seconds: number | null }>();
    if (ids.length === 0) return out;
    // One read for the rows and one for the statuses: a list asks about every open task of every
    // milestone at once, and a lookup per id was most of that read's cost.
    const byId = new Map<string, IssueRow>();
    for (const row of this.stmt("SELECT * FROM issues WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(ids)) as unknown as IssueRow[]) {
      byId.set(row.id, row);
    }
    const rows = ids.map((id) => byId.get(id) ?? this.requireRow(id));
    const statuses = this.settings().byId;
    const categoryOf = (status: string): StatusCategory | null => statuses.get(status)?.category ?? null;
    const members = this.forecastPopulation(asOf);
    // Rows of one class and one estimate read one duration; the class's ratios are read once.
    const durations = new Map<string, DurationForecast>();
    const ratiosOf = new Map<string, number[]>();
    // Work, and the attempts that name a model, exist only where someone has held the task,
    // and matter only for a unit the forecast weighs by its duration (not one in review): time
    // only those (the timing read is most of this method's cost), and read the rest as no work
    // yet and no model, exactly what the timing read would say of them.
    const weighed = rows.filter((row) => {
      const category = categoryOf(row.status);
      return category !== "done" && category !== "cancelled" && category !== "review" && category !== "gated";
    });
    const held = new Set(
      weighed.length === 0
        ? []
        : (
            this.stmt("SELECT DISTINCT issue_id FROM attempts WHERE issue_id IN (SELECT value FROM json_each(?))")
              .all(JSON.stringify(weighed.map((row) => row.id))) as Array<{ issue_id: string }>
          ).map((row) => row.issue_id),
    );
    const behind = new Map<string, string[]>();
    const attemptRecords = new Map<string, AttemptRecord>();
    const timings = held.size === 0 ? new Map<string, IssueTiming>() : this.timingFor([...held], asOf, { contributing: behind, attemptRecords, wall: false });
    for (const row of rows) {
      const category = categoryOf(row.status);
      const node: PlanNode = {
        id: row.id,
        identifier: row.identifier,
        parentId: row.parent_id,
        estimatedSeconds: row.estimated_seconds,
        status: row.status,
        cancelled: category === "cancelled",
        done: category === "done",
      };
      // The unit rule of `forecast`: a duration only for work not done and not waiting for review.
      const needsDuration = !node.done && category !== "review" && category !== "gated";
      let duration: DurationForecast | null = null;
      if (needsDuration) {
        const key = this.forecastKeyOf(row, behind, null, attemptRecords);
        const memo = `${JSON.stringify(key)}|${row.estimated_seconds ?? ""}`;
        duration = durations.get(memo) ?? null;
        if (duration === null) {
          duration = forecastDuration(
            "exact",
            { identifier: row.identifier, title: row.title, status: row.status, estimateSeconds: row.estimated_seconds, dimensions: key },
            members,
          );
          durations.set(memo, duration);
        }
      }
      let ratios: number[] = [];
      if (duration !== null) {
        const klass = JSON.stringify(duration.cohort.class);
        ratios = ratiosOf.get(klass) ?? classRatios("exact", duration.cohort.class, members);
        ratiosOf.set(klass, ratios);
      }
      const unit = unitRemaining({ node, title: row.title, category, workSeconds: timings.get(row.id)?.workSeconds ?? null, duration, ratios });
      out.set(row.id, { estimateSeconds: row.estimated_seconds ?? null, seconds: unit.seconds });
    }
    return out;
    });
  }



  /**
   * `staple forecast <ref>` / MCP `forecast` / `GET /api/forecast`: the completion forecast of
   * an issue (its remaining labor and the longest dependency chain of remaining work over the
   * certified plan's units, from each unit's calibrated duration, with resampled bands) and,
   * apart from it, the budget forecast of that work against this machine's provider limits
   * (`telemetry/forecast.ts`, `telemetry/forecast-budget.ts`, design/timing-semantics.md
   * "Forecasts"). A pure read.
   */
  forecast(query: ForecastQuery, asOf: string = nowIso(), home: string = stapleHome()): ForecastReport {
    return this.readScope(() => {
    if (typeof query.ref !== "string" || query.ref.trim() === "") throw new StapleError("validation", "forecast needs ref: the issue to forecast (identifier or id).");
    const root = this.requireRow(query.ref.trim());
    const reserve = parseReserve(query.reserve);
    const pinnedModel = query.model === undefined ? null : query.model.trim();
    if (pinnedModel === "") throw new StapleError("validation", "model must name a model (as --model on checkout does); got an empty value.");

    // ---- the plan's units, exactly as the certified rollup counts them
    const rootTiming = this.timingFor([root.id], asOf).get(root.id) ?? this.emptyTiming();
    const { nodes, edges, outside, labor } = this.planInputsOf(root.id, rootTiming);
    const graph = planGraphOf(root.id, nodes, edges);
    const unitById = new Map<string, IssueRow>();
    if (graph.units.length > 0) {
      for (const row of this.stmt("SELECT * FROM issues WHERE id IN (SELECT value FROM json_each(?))").all(
        JSON.stringify(graph.units.map((unit) => unit.id)),
      ) as unknown as IssueRow[]) {
        unitById.set(row.id, row);
      }
    }
    const unitRows = graph.units.map((unit) => unitById.get(unit.id) ?? this.requireRow(unit.id));

    // ---- every unit's calibrated duration, from the unfiltered calibration `staple calibrate` reads
    const { members, forecastKey, timings } = this.calibrationBasis(
      { kinds: null, priorities: null, parentRow: null, since: null, forRows: unitRows, pinnedModel },
      asOf,
    );
    const repositoryId = readStoredRepositoryId(this.db);
    const calibrationId = snapshotId({ repositoryId, selection: { kind: null, priority: null, parentId: null, since: null, include: ["exact"] }, members });
    const units = new Map<string, ForecastUnitInput>();
    for (const row of unitRows) {
      const node = graph.unitById.get(row.id)!;
      const category = this.categoryOf(row.status);
      const needsDuration = !node.done && category !== "review" && category !== "gated";
      const duration = needsDuration
        ? forecastDuration("exact", { identifier: row.identifier, title: row.title, status: row.status, estimateSeconds: row.estimated_seconds, dimensions: forecastKey(row) }, members)
        : null;
      units.set(row.id, {
        node,
        title: row.title,
        category,
        workSeconds: timings.get(row.id)?.workSeconds ?? null,
        duration,
        ratios: duration === null ? [] : classRatios("exact", duration.cohort.class, members),
      });
    }
    const completion = completionForecast({ graph, units, labor, outside, seed: FORECAST_SEED, draws: FORECAST_DRAWS });

    // ---- the budget, from this machine's hub, for that work
    const view = readBudget(home, { account: query.account, now: asOf });
    const accounts: BudgetAccountInput[] = view.accounts.map((account) => {
      const currentWindows = account.limits.filter((limit) => limit.status === "current" && limit.window !== null).map((limit) => limit.window!.id);
      const readings = windowReadings(home, currentWindows, asOf);
      const attemptRows = this.stmt(`SELECT id, issue_id FROM attempts AS a
            WHERE json_extract(${EFFECTIVE_BINDING}, '$.accountRef') = ?
              AND (? IS NULL OR json_extract(${EFFECTIVE_BINDING}, '$.provider') = ?) AND started_at <= ?
            ORDER BY started_at DESC, id DESC`)
        .all(account.accountRef, account.provider, account.provider, asOf) as Array<{ id: string; issue_id: string }>;
      const byIssue = new Map<string, Set<string>>();
      for (const row of attemptRows) byIssue.set(row.issue_id, (byIssue.get(row.issue_id) ?? new Set()).add(row.id));
      const views = [...byIssue.entries()].flatMap(([issueId, ids]) =>
        qualifyAttempts(this.db, issueId, viewsOfIssue(this.db, issueId, asOf).filter((attempt) => ids.has(attempt.id) && inWorkerLane(attempt))),
      );
      views.sort((a, b) => (a.startedAt === b.startedAt ? (a.id < b.id ? 1 : -1) : a.startedAt < b.startedAt ? 1 : -1));
      /** The hashed sessions each attempt ran in (its harness's, and every one added later), as presence reads them. */
      const sessionsOf = (attemptId: string): string[] =>
        (
          this.stmt(`SELECT ref FROM (
                 SELECT json_extract(a.harness, '$.sessionRef') AS ref FROM attempts a WHERE a.id = ?
                 UNION
                 SELECT json_extract(t.detail, '$.sessionRef') FROM attempt_transitions t WHERE t.attempt_id = ? AND t.kind = 'attempt_session_added'
               ) WHERE ref IS NOT NULL ORDER BY ref`)
            .all(attemptId, attemptId) as Array<{ ref: string }>
        ).map((row) => row.ref);
      /** The last instant an attempt's record speaks for: its end, a derived end's bound, or `asOf` while it runs. */
      const endOf = (attempt: (typeof views)[number]): string =>
        attempt.endedAt ?? attempt.endedAtBound ?? (attempt.state === "ended" ? attempt.lastActivityAt : asOf);
      return {
        provider: account.provider,
        accountRef: account.accountRef,
        bound: account.bound,
        missing: account.missing,
        limits: account.limits.map((reading) => {
          const window = reading.status === "current" ? reading.window : null;
          const begins = window === null ? null : (window.startsAt ?? window.firstSampleAt);
          const inside = window === null || begins === null ? [] : views.filter((attempt) => attempt.startedAt >= begins);
          const spanning = window === null || begins === null ? 0 : views.filter((attempt) => attempt.startedAt < begins && endOf(attempt) > begins).length;
          const attempts: AttemptSpanInput[] = inside.slice(0, RATE_ATTEMPT_LIMIT).map((attempt) => ({
            id: attempt.id,
            ref: attempt.identifier,
            startedAt: attempt.startedAt,
            endAt: endOf(attempt),
            effortSeconds: attempt.effortSeconds,
            sessionRefs: sessionsOf(attempt.id),
          }));
          return {
            reading,
            readings: window === null ? [] : (readings.get(window.id) ?? []),
            attempts,
            attemptsTruncated: inside.length > RATE_ATTEMPT_LIMIT,
            attemptsSpanningReset: spanning,
          };
        }),
      };
    });
    const budget = budgetForecast({
      asOf,
      budgetCapture: view.budgetCapture,
      accounts,
      labor: { expectedSeconds: completion.labor.expectedSeconds, partial: completion.labor.partial, draws: completion.labor.simulated === null ? null : completion.laborDraws },
      reserve,
      seed: FORECAST_SEED,
      absent: view.budgetCapture ? "no_sample_yet" : "source_unavailable",
    });

    const { laborDraws: _draws, ...published } = completion;
    return {
      asOf,
      subject: { ref: root.identifier, title: root.title, kind: root.kind, status: root.status, scope: graph.units.length === 1 && graph.units[0]!.id === root.id ? "unit" : "subtree" },
      filter: { model: pinnedModel, account: query.account ?? null },
      snapshot: {
        id: completionSnapshotId({ calibrationSnapshotId: calibrationId, rootId: root.id, seed: FORECAST_SEED, draws: FORECAST_DRAWS, units, graph, outside }),
        algorithm: FORECAST_ALGORITHM,
        calibration: { id: calibrationId, algorithm: CALIBRATION_ALGORITHM, members: members.length, samples: members.filter((member) => isSample(member, "exact")).length },
        budget: { id: budgetSnapshotId(asOf, accounts, reserve.percent), machineLocal: true },
      },
      method: FORECAST_METHOD,
      completion: published,
      budget,
    };
    });
  }

  /** The worker attempts behind an issue's `workSeconds` (`timingFor`'s `contributing`), oldest first. */
  private contributingAttempts(
    behind: ReadonlyMap<string, readonly string[]>,
    issueId: string,
    attemptRecords?: ReadonlyMap<string, AttemptRecord>,
  ): AttemptRecord[] {
    return (behind.get(issueId) ?? [])
      .map((id) => attemptRecords?.get(id) ?? readAttempt(this.db, id))
      .filter((attempt): attempt is AttemptRecord => attempt !== null)
      .sort((x, y) => (x.startedAt === y.startedAt ? (x.id < y.id ? -1 : 1) : x.startedAt < y.startedAt ? -1 : 1));
  }

  /**
   * A forecast issue's key: the sample rules, except the model. Pinned by the caller, or read
   * from its attempts; with none, `*`, so an unstarted issue never matches the samples that
   * named no model as if "no model" were one.
   */
  private forecastKeyOf(
    row: { id: string; kind: string; priority: string; labels: string },
    behind: ReadonlyMap<string, readonly string[]>,
    pinnedModel: string | null,
    attemptRecords?: ReadonlyMap<string, AttemptRecord>,
  ): CohortKey {
    const contributing = this.contributingAttempts(behind, row.id, attemptRecords);
    const key = cohortDimensions(row, contributing);
    if (pinnedModel !== null) return { ...key, model: pinnedModel };
    return contributing.length === 0 ? { ...key, model: ANY } : key;
  }

  /** The unfiltered calibration population `forecastPopulation` last built, and what it was built from. */
  private forecastPopulationCache: { fingerprint: string; members: CalibrationMember[] } | null = null;

  /**
   * The unfiltered calibration population (`calibrate`'s, no filter), built once and reused
   * while the database has not changed at all since.
   *
   * THE FINGERPRINT IS SQLITE'S OWN WRITE COUNTERS, not a reading of the tables. A reading of
   * "the rows the population comes from" can be fooled: a synced edit keeps the other device's
   * older `updated_at`, a reopened sample keeps its `completed_at`, and every future input to
   * calibration would have to be added to it by hand. Instead:
   *
   *   - `total_changes()` counts every row this connection has inserted, updated or deleted,
   *     triggers included — every local write, sync apply, hydrate, restore and migration that
   *     runs through this store's handle moves it;
   *   - `PRAGMA data_version` moves whenever ANOTHER connection commits to the file — another
   *     process, the CLI beside a running UI, a backup written into place.
   *
   * No write reaches the file without moving one of the two, so no write path can leave the
   * cache stale, whatever it touches. The price is a rebuild on the first read after any write;
   * reads with nothing written in between — the page's polls — reuse it.
   */
  private forecastPopulation(asOf: string): CalibrationMember[] {
    const version = this.stmt("PRAGMA data_version").get() as { data_version: number };
    const changes = this.stmt("SELECT total_changes() AS n").get() as { n: number };
    const fingerprint = `${version.data_version}:${changes.n}`;
    if (this.forecastPopulationCache?.fingerprint === fingerprint) return this.forecastPopulationCache.members;
    const { members } = this.calibrationBasis({ kinds: null, priorities: null, parentRow: null, since: null, forRows: [], pinnedModel: null }, asOf);
    this.forecastPopulationCache = { fingerprint, members };
    return members;
  }

  /**
   * The calibration population of a filter, and the key a forecast issue reads, by the rules
   * `calibration` states: one derivation for `staple calibrate` and `staple forecast`, so a
   * forecast's classes and snapshot are exactly the ones `calibrate --for` reads.
   */
  private calibrationBasis(
    filter: {
      readonly kinds: readonly string[] | null;
      readonly priorities: readonly string[] | null;
      readonly parentRow: { readonly id: string } | null;
      readonly since: string | null;
      readonly forRows: readonly IssueRow[];
      readonly pinnedModel: string | null;
    },
    asOf: string,
  ): {
    inFilter: AnalyticsRow[];
    ratioParentRows: AnalyticsRow[];
    members: CalibrationMember[];
    forecastKey: (row: AnalyticsRow | IssueRow) => CohortKey;
    /** The timing of every member and every forecast row, at `asOf`. */
    timings: Map<string, IssueTiming>;
  } {
    const { kinds, priorities, parentRow, since, forRows, pinnedModel } = filter;
    const { inFilter, eligibleRows, ratioParentRows } = this.analyticsPopulation({ kinds, priorities, parentRow, since });
    const ratioRows = [...eligibleRows.filter((row) => (row.estimated_seconds ?? 0) > 0), ...ratioParentRows];
    const parentIds = new Set(ratioParentRows.map((row) => row.id));
    /** The worker attempts behind each member's `workSeconds`, by the rule that sums it. */
    const behind = new Map<string, string[]>();
    const attemptRecords = new Map<string, AttemptRecord>();
    const timings = this.timingFor([...new Set([...ratioRows, ...forRows].map((row) => row.id))], asOf, { contributing: behind, attemptRecords, wall: false });
    const contributingTo = (issueId: string): AttemptRecord[] => this.contributingAttempts(behind, issueId, attemptRecords);
    const dimensionsOf = (row: { kind: string; priority: string; labels: string }, contributing: readonly AttemptRecord[]): CohortKey =>
      cohortDimensions(row, contributing);
    const forecastKey = (row: AnalyticsRow | IssueRow): CohortKey => this.forecastKeyOf(row, behind, pinnedModel, attemptRecords);
    const members: CalibrationMember[] = ratioRows.map((row) => {
      const timing = timings.get(row.id)!;
      const contributing = contributingTo(row.id);
      const current = row.estimated_seconds!;
      /**
       * The estimate the work started from: the first contributing attempt ON THIS ISSUE whose
       * reading is its own estimate above 0 (an earlier reconstructed attempt read none). A parent
       * data point has no contributing attempt of its own (Q5): its work is its children's, and
       * their readings are of their own estimates, so it divides by its current estimate.
       */
      const readings = contributing.filter((attempt) => attempt.issueId === row.id);
      const reading = readings.find((attempt) => attempt.estimateAtStart.source === "own" && (attempt.estimateAtStart.estimatedSeconds ?? 0) > 0);
      let atStartMissing: EstimateAtStartMissing | null = null;
      if (reading === undefined) {
        if (parentIds.has(row.id)) atStartMissing = "parent";
        else if (readings.length === 0) atStartMissing = "no_worker_attempt";
        else if (readings.some((attempt) => attempt.estimateAtStart.source === "descendants")) atStartMissing = "not_own";
        else atStartMissing = "not_recorded";
      }
      const atStartSeconds = reading === undefined ? null : reading.estimateAtStart.estimatedSeconds!;
      return {
        id: row.id,
        identifier: row.identifier,
        title: row.title,
        completedAt: row.completed_at,
        workSeconds: timing.workSeconds,
        estimate: {
          seconds: atStartSeconds ?? current,
          source: atStartSeconds === null ? "current" : "at_start",
          atStartSeconds,
          currentSeconds: current,
          missing: atStartMissing === null ? {} : { atStart: atStartMissing },
        },
        dimensions: dimensionsOf(row, contributing),
        evidence: {
          state: timing.quality.work.state!,
          reasons: timing.quality.work.reasons,
          workerAttempts: contributing.length,
          provenance: [...new Set(contributing.map((attempt) => attempt.provenance))].sort(),
          harnessSupplied: contributing.filter((attempt) => attempt.harness !== null).length,
        },
      };
    });
    return { inFilter, ratioParentRows, members, forecastKey, timings };
  }

  /**
   * The populations every analytics read counts over (`timingQuality`, `calibration`;
   * design/timing-semantics.md, "Cohort coverage"): the issues in the filter (milestones never),
   * the ELIGIBLE leaves (resolved `done`), and the parents that are ratio data points (done,
   * their own estimate above 0, no live estimated descendant). The ratio population is those
   * parents plus the eligible leaves with their own estimate. `notEligible` says why the rest
   * of the filter is not eligible. A voided record is in none of them, cancelled included. A pure read.
   */
  private analyticsPopulation(filter: {
    readonly kinds: readonly string[] | null;
    readonly priorities: readonly string[] | null;
    readonly parentRow: { readonly id: string } | null;
    readonly since: string | null;
  }): {
    inFilter: AnalyticsRow[];
    eligibleRows: AnalyticsRow[];
    ratioParentRows: AnalyticsRow[];
    notEligible: { parents: number; open: number; cancelled: number };
  } {
    const { kinds, priorities, parentRow, since } = filter;
    const rows = this.stmt(`SELECT id, identifier, title, kind, priority, labels, status, parent_id, estimated_seconds, completed_at, cancelled_at
           FROM issues WHERE ${visibleSql(this.db)} ORDER BY id`)
      .all() as unknown as AnalyticsRow[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const withChildren = new Set(rows.map((row) => row.parent_id).filter((id): id is string => id !== null));
    /**
     * Issues with a live estimated descendant: walk up from every live issue with its own
     * estimate. A parent in this set is not a ratio data point: its descendants already are.
     */
    const overEstimated = new Set<string>();
    for (const row of rows) {
      if ((row.estimated_seconds ?? 0) <= 0 || this.categoryOf(row.status) === "cancelled") continue;
      let up = row.parent_id;
      for (let depth = 0; up !== null && depth < MAX_TREE_DEPTH && !overEstimated.has(up); depth += 1) {
        overEstimated.add(up);
        up = byId.get(up)?.parent_id ?? null;
      }
    }
    const beneath = parentRow === null ? null : new Set(this.subtreeRows(parentRow.id).map((node) => node.id).filter((id) => id !== parentRow.id));
    const inFilter = rows.filter((row) => {
      if (row.kind === MILESTONE_KIND) return false;
      if (kinds !== null && !kinds.includes(row.kind)) return false;
      if (priorities !== null && !priorities.includes(row.priority)) return false;
      if (beneath !== null && !beneath.has(row.id)) return false;
      if (since !== null) {
        const resolvedAt = row.completed_at ?? row.cancelled_at;
        if (resolvedAt === null || resolvedAt < since) return false;
      }
      return true;
    });
    let parents = 0;
    let open = 0;
    let cancelled = 0;
    const eligibleRows: AnalyticsRow[] = [];
    const ratioParentRows: AnalyticsRow[] = [];
    for (const row of inFilter) {
      const done = this.categoryOf(row.status) === "done";
      if (withChildren.has(row.id)) {
        parents += 1;
        if (done && (row.estimated_seconds ?? 0) > 0 && !overEstimated.has(row.id)) ratioParentRows.push(row);
      } else if (done) eligibleRows.push(row);
      else if (this.categoryOf(row.status) === "cancelled") cancelled += 1;
      else open += 1;
    }
    return { inFilter, eligibleRows, ratioParentRows, notEligible: { parents, open, cancelled } };
  }

  /** The issue and every descendant, capped at MAX_TREE_DEPTH like `timingFor`'s closure. */
  private subtreeRows(rootId: string): PlanNode[] {
    return this.subtrees([rootId]).get(rootId) ?? [];
  }

  /** Keep each root's depth bound and membership independent, even for overlapping trees. */
  private subtrees(rootIds: string[]) {
    const rows = this.stmt(`WITH RECURSIVE closure(root, id, depth) AS (
             SELECT id, id, 0 FROM issues WHERE id IN (SELECT value FROM json_each(?))
             UNION
             SELECT closure.root, i.id, closure.depth + 1
               FROM issues i JOIN closure ON i.parent_id = closure.id
              WHERE closure.depth < ? AND ${visibleSql(this.db, "i")}
           )
           SELECT DISTINCT closure.root, i.id, i.identifier, i.parent_id, i.estimated_seconds, i.status
             FROM closure JOIN issues i ON i.id = closure.id`)
      .all(JSON.stringify(rootIds), MAX_TREE_DEPTH) as Array<{
        root: string; id: string; identifier: string; parent_id: string | null; estimated_seconds: number | null; status: string;
      }>;
    const byStatus = this.settings().byId;
    const trees = new Map<string, PlanNode[]>();
    for (const row of rows) {
      const tree = trees.get(row.root) ?? [];
      tree.push({
        id: row.id, identifier: row.identifier, parentId: row.parent_id, estimatedSeconds: row.estimated_seconds ?? null,
        status: row.status, cancelled: byStatus.get(row.status)?.category === "cancelled", done: byStatus.get(row.status)?.category === "done",
      });
      trees.set(row.root, tree);
    }
    return trees;
  }

  /** One certified plan per issue, without resolving display references or computing pairwise overlaps. */
  planSummariesFor(rootIds: string[]): Map<string, PlanSummary> {
    return this.summariesOf(rootIds, this.subtrees(rootIds));
  }

  private summariesOf(rootIds: string[], trees: Map<string, PlanNode[]>): Map<string, PlanSummary> {
    const timings = this.timingFor(rootIds, undefined, { telemetry: false });
    const relations = this.planRelations([...trees.values()].flat());
    const out = new Map<string, PlanSummary>();
    for (const rootId of rootIds) {
      const { nodes, edges, outside, labor } = this.planInputsOf(rootId, timings.get(rootId) ?? this.emptyTiming(), trees.get(rootId), relations);
      out.set(rootId, { labor, ...planStructureOf(rootId, nodes, edges, outside, labor) });
    }
    return out;
  }

  private planRelations(subtree: PlanNode[]) {
    const rows = this.stmt(`SELECT r.blocker_id, r.blocked_id, b.identifier AS blocker_identifier, b.status AS blocker_status
      FROM relations r JOIN issues b ON b.id = r.blocker_id
      WHERE r.type = 'blocks' AND r.blocked_id IN (SELECT value FROM json_each(?)) AND ${visibleSql(this.db, "b")}`)
      .all(JSON.stringify(subtree.map(node => node.id))) as Array<{
        blocker_id: string; blocked_id: string; blocker_identifier: string; blocker_status: string;
      }>;
    const byBlocked = new Map<string, typeof rows>();
    for (const row of rows) {
      const group = byBlocked.get(row.blocked_id) ?? [];
      group.push(row);
      byBlocked.set(row.blocked_id, group);
    }
    return byBlocked;
  }

  /** The same subtree, blockers and labor feed the certified plan and the forecast. */
  private planInputsOf(
    rootId: string,
    timing: IssueTiming,
    subtree = this.subtreeRows(rootId),
    relations = this.planRelations(subtree),
  ): { nodes: Map<string, PlanNode>; edges: PlanEdge[]; outside: CrossSubtreeBlocker[]; labor: PlanLabor } {
    const nodes = new Map(subtree.map((node) => [node.id, node]));
    const relationRows = subtree.flatMap(node => relations.get(node.id) ?? []);
    const edges: PlanEdge[] = [];
    const outside: CrossSubtreeBlocker[] = [];
    for (const relation of relationRows) {
      if (nodes.has(relation.blocker_id)) {
        edges.push({ blockerId: relation.blocker_id, blockedId: relation.blocked_id });
      } else if (!nodes.get(relation.blocked_id)!.cancelled) {
        // A cancelled issue waits on nothing; a live one under a cancelled parent still does.
        outside.push({
          blocked: nodes.get(relation.blocked_id)!.identifier,
          blocker: relation.blocker_identifier,
          blockerStatus: relation.blocker_status,
          resolved: this.isResolvedStatus(relation.blocker_status),
        });
      }
    }
    const plan = timing.subtreePlan;
    // A cancelled issue's own estimate is no labor: named directly, it is what is live beneath it.
    const rootCancelled = nodes.get(rootId)?.cancelled === true;
    const labor: PlanLabor = {
      seconds: rootCancelled ? plan.descendantsEstimatedSeconds : plan.estimatedSeconds,
      source: rootCancelled ? (plan.descendantsEstimatedSeconds != null ? "descendants" : "none") : plan.source,
      ownSeconds: nodes.get(rootId)?.estimatedSeconds ?? null,
      descendantsSeconds: plan.descendantsEstimatedSeconds,
    };
    return { nodes, edges, outside, labor };
  }
  // ---------- checkout / release ----------

  /**
   * What the plan says about claiming ONE issue, for ONE actor: the eligible
   * plan rows that come before it, its own effective position, and theirs.
   *
   * "Earlier" is measured against the PLAN BAND only. Rows in the unqueued band
   * are ordered — they are still printed in presentation sort — but they are not
   * a human's statement that this comes before that, so they never refuse
   * anything. That single restriction is what makes `strict` a no-op on an empty
   * queue and what makes "refuses unqueued work while any plan row is eligible"
   * true, out of the same expression.
   */
  queueOrderCheck(
    issueId: string,
    actor: string,
  ): { expected: string[]; position: number | null; expectedPosition: number | null } {
    // The member rule applies here as on `next`: another member's ticket is not ahead of
    // anything this machine may take, so strict never refuses `next`'s own answer.
    const { rows } = this.queue().effectiveQueue({ actor, pickup: this.members() });
    const target = rows.find((row) => row.issueId === issueId) ?? null;
    const earlier = rows.filter(
      (row) =>
        !row.unqueued &&
        row.eligibility === "eligible" &&
        row.issueId !== issueId &&
        (target === null || target.unqueued || row.position < target.position),
    );
    return {
      expected: earlier.map((row) => row.identifier),
      position: target?.position ?? null,
      expectedPosition: earlier[0]?.position ?? null,
    };
  }

  /** The agent sees the same coordination messages on the CLI and in get_task. */
  agentContextCoordination(issue: Issue, options?: { openByPath?: ReadonlyMap<string, DatabaseSync> }) {
    const result = agentCoordination(this, issue, options);
    const observed = detectObservedOverlaps(this, issue, options);
    const releaseRequested = releaseRequestedFor(this, issue.id, { ...options, observed });
    const overlaps = observed.overlaps;
    const reviews = reviewBrief(this, issue, options);
    if (!releaseRequested && !overlaps.length && !reviews.length) return result;
    const guidanceLines = coordinationGuidanceLines({
      ref: issue.identifier, reviews, speculative: result.coordination?.speculative, agreementRevoked: result.coordination?.agreementRevoked,
      overlaps: overlaps.map(({ other, files }) => ({ otherRef: other.identifier, otherAgent: other.checkoutAgent, files })),
      releaseRequested: releaseRequested && { ...releaseRequested, otherRef: releaseRequested.otherIdentifier },
    });
    return { ...result, coordination: { ...result.coordination, ...(reviews.length ? { reviews } : {}), ...(overlaps.length ? { overlaps } : {}),
      ...(releaseRequested ? { releaseRequested } : {}), guidanceLines } };
  }

  decideOverlap(ref: string, otherRef: string, files: string[], decision: "defer" | "proceed",
    actor: string, person?: PersonDecision) {
    const prefix = ticketPrefix(otherRef);
    const other = prefix && prefix !== this.prefix ? foreignTicket(prefix, otherRef, "link") : null;
    const issueId = this.requireTarget(ref).id;
    const ticket = other ?? this.requireTarget(otherRef);
    return recordOverlapDecision(this, { issueId, files, decision, actor, person,
      otherRepositoryId: other?.repositoryId ?? readStoredRepositoryId(this.db) ?? "local:" + this.slug,
      otherIssueId: "issueId" in ticket ? ticket.issueId : ticket.id, otherIdentifier: ticket.identifier });
  }

  /**
   * Atomic claim: wins iff status is in expectedStatuses
   * AND no unresolved blockers — otherwise a conflict that callers must treat
   * as "pick a different task", never retry. Idempotent when the same agent
   * already holds the issue.
   *
   * `stealIfIdleSeconds` opts into ONE extra, explicit outcome: if the issue is
   * held by someone else whose last activity is at least that old, take it. This
   * is the only way a claim ever changes hands without its holder releasing it,
   * and nothing invokes it on its own — no sweeper, no TTL, no daemon. A caller
   * passes it because a human said "that agent is dead, continue".
   */
  checkoutIssue(
    ref: string,
    agent: string,
    /**
     * Defaults to the CONFIGURED claimable set (`ready`, `unstarted`, `blocked`,
     * in that order) rather than the built-in triple, so a workspace that renamed
     * or added a queue status can still claim out of it. Callers that pass an
     * explicit list are validated against the workspace's own vocabulary.
     */
    expectedStatuses?: readonly IssueStatus[],
    opts: { stealIfIdleSeconds?: number; override?: boolean; overrideReason?: string; attempt?: AttemptOptions; stamp?: () => SessionStamp; /** Called for a ticket on a flow, which has a stage to hand out with it. */ onFlow?: () => void } = {},
    /** `waitsOnPerson`: why whoever claimed it does not hold it, in a flow that begins with a person. */
  ): Issue & PickupFeedback & { waitsOnPerson?: string } {
    if (!agent?.trim()) throw new StapleError("validation", "agent is required for checkout");
    assertAttemptOptions(opts.attempt);
    if (opts.attempt?.outcome !== undefined) {
      throw new StapleError("validation", "--outcome goes on the write that clears the claim (release, status, done), never on a checkout.");
    }
    /**
     * The human override (design/queue.md "Human override"). The store cannot tell
     * a human from an agent and does not try — THE FLAG IS THE DISTINCTION, and
     * the reason is mandatory exactly as it is for `request-changes`, so an
     * override can never be triggered by adding one boolean to a script.
     */
    const overrideReason = opts.override === false ? undefined
      : opts.overrideReason?.trim() ?? (opts.override ? "" : undefined);
    if (overrideReason !== undefined && overrideReason.length === 0) {
      throw new StapleError(
        "validation",
        "An override needs a reason. Pass a non-empty reason (CLI `--override -m \"<why>\"`, MCP `override_reason`, HTTP `overrideReason`).",
      );
    }
    const expected = expectedStatuses ?? this.checkoutExpectedStatuses();
    for (const status of expected) this.assertConfiguredStatus(status);
    const activeStatus = this.primaryStatusFor("active");
    const stealIfIdleSeconds = assertIdleThreshold(opts.stealIfIdleSeconds, "stealIfIdleSeconds");
    return this.journaled(() => {
      const row = this.requireTarget(ref);
      // Ideas and horizons are plans, never work an agent holds (design/plan.md, "Guards").
      if (this.isPlanIssue(row.kind)) throw planKindRefusal(row, "checked out");
      if (row.pickup_hold) {
        const pickupHold = this.toIssue(row).pickupHold!;
        throw new StapleError("conflict",
          `${row.identifier} is on hold for ${pickupHold.owner}: ${pickupHold.action}. Resolve the hold before checkout.`,
          { pickupHold, currentStatus: row.status });
      }
      if (this.isActiveStatus(row.status) && row.checkout_agent === agent) {
        // crash-recovery re-claim: the open attempt stays open, or a new one resumes an ended one
        this.attempts().reclaimed(row, agent, opts.attempt);
        noteReclaim(this, row, agent, opts.stamp);
        if (row.flow_id) opts.onFlow?.();
        const issue = this.toIssue(row);
        const { coordination } = agentCoordination(this, issue);
        const { overlapWarnings } = overlapFeedback(this, issue.id);
        return { ...issue, ...pickupFeedback(issue.identifier, coordination?.speculative, overlapWarnings ?? [], undefined, reviewBrief(this, issue)) };
      }
      const capped = capBlock(this, row);
      if (capped) throw new StapleError("gated", `${capWords(row.identifier, capped)}. Pick a different task.`, { currentStatus: row.status, waitsOn: capped.waitsOn });
      const waits = personStageWords(this, row);
      if (waits) throw new StapleError("gated", `${waits} Pick a different task.`, { currentStatus: row.status });
      /**
       * A milestone is a container, a plan's horizon included: the queue expands it to its open
       * work and never hands it out, so a claim on one is a claim on nothing. After the re-claim
       * above, so a holder an older build let claim one keeps what it has.
       */
      if (row.kind === MILESTONE_KIND) {
        const what = this.isHorizon(row.id) ? "horizon" : "milestone";
        throw new StapleError(
          "validation",
          `${row.identifier} is a ${what}: it holds work and is never checked out itself. Take one of its open tickets instead (\`staple milestone show ${row.identifier}\` lists them, \`staple queue next --scope ${row.identifier}\` picks one).`,
          { kind: row.kind, currentStatus: row.status },
        );
      }
      /**
       * The queue guard (STA-143), and its position in this method is the whole
       * design:
       *
       *  - AFTER the crash-recovery re-claim, so an agent already holding a
       *    ticket when a gate went up above it can still resume after a crash.
       *    It is mid-flight work, not a fresh pickup, and refusing it would
       *    orphan the claim it is trying to recover.
       *  - BEFORE everything else, so `--steal-if-stale` cannot route around it.
       *    A stale holder and a closed gate are unrelated facts, and a takeover
       *    is an answer to the first one only. The reviewer's decision does not
       *    become less binding because some other agent went quiet.
       *
       * Its own error code — `gated`, non-retryable — because the instruction it
       * carries is not "pick a different task right now" but "this one opens
       * when a human opens it". The message names both the gate and its owner so
       * an agent reading only the sentence knows exactly who to chase.
       */
      const queued = this.queuedByFor([row.id]).get(row.id);
      if (queued) {
        throw new StapleError(
          "gated",
          `${row.identifier} is queued behind ${queued.identifier}, awaiting approval by ${queued.owner}. Pick a different task — approval is a human action, not a retry.`,
          {
            currentStatus: row.status,
            queuedBy: { identifier: queued.identifier, owner: queued.owner },
          },
        );
      }
      /**
       * THE CROSS-REPOSITORY GUARD. A blocker in another workspace lives in the hub or
       * the consumer's foreign_relations, so the claiming UPDATE below cannot see it; this is where
       * it holds the ticket. After the gate (the more binding fact), before the order guard,
       * and like it inside the claim's transaction. A blocker this machine cannot read holds
       * the ticket too, and says so.
       *
       * Unlike a local blocker, a person can step over it with the override, because the hub
       * is this machine's view of another repository and can be stale or absent. The step is
       * never silent: it is recorded as `cross_blocker_overridden` with the reason.
       */
      const dependencies = resolveGates(this, { ids: [row.id], target: row.identifier });
      const crossHeld = holdingCrossBlockers(dependencies.crossBlockers.get(row.identifier) ?? []);
      // Here a fresh claim only: work someone holds, or a status checkout refuses, is answered below.
      const freshClaim = row.checkout_agent === null && expected.includes(row.status);
      const contracts = (expected.includes(row.status) || (row.checkout_agent !== null && stealIfIdleSeconds !== undefined))
        ? dependencies.contracts.get(row.id) : undefined;
      if (contracts && overrideReason === undefined) {
        throw new StapleError("conflict", contracts.map(hold => hold.reason).join(" · "), { contracts, heldBy: row.checkout_agent });
      }
      if (freshClaim && crossHeld.length > 0 && overrideReason === undefined) {
        throw new StapleError(
          "conflict",
          `Checkout refused: ${row.identifier} is blocked across repositories by ${crossHeld.map(describeCrossBlocker).join(", ")}. Pick a different task, or ask a person to step over it with --override -m "<why>".`,
          {
            currentStatus: row.status,
            heldBy: row.checkout_agent,
            blockers: [],
            crossBlockers: crossHeld.map(crossBlockerSummary),
          },
        );
      }
      // Check inside the claiming transaction. A stale takeover is also a new start,
      // while resuming one's own claim above remains possible after a late overlap.
      const starting = freshClaim || (row.checkout_agent !== null && stealIfIdleSeconds !== undefined);
      const deferral = starting ? activeDeferralFor(this, row.id) : null;
      if (deferral && overrideReason === undefined) {
        throw new StapleError("conflict", row.identifier + " is deferred for " + deferral.otherIdentifier + ".",
          { reason: "overlap_deferred", deferral });
      }
      const prediction = starting ? predictOverlap(this, this.toIssue(row)) : null;
      if (prediction?.held && overrideReason === undefined) {
        throw new StapleError("conflict", row.identifier + " overlaps " + prediction.overlaps.map(pair => pair.other.identifier).join(", ")
          + '. Ask a person before taking it with --override -m "<why>".',
          { code: "overlap_hold", reason: "overlap_hold", overlaps: prediction.overlaps, policy: "hold" });
      }
      // An ordinary first claim in a workspace without coordination retains its
      // historical payload. Once there is work to compare, say when we could not.
      const skipped = prediction?.predictionSkipped && (dependencies.hasTypedGates || this.labFlagState("coordination").effective
        || prediction.policy === "hold" || this.stmt("SELECT 1 FROM issues WHERE checkout_agent IS NOT NULL LIMIT 1").get())
        ? prediction.predictionSkipped : null;
      const feedback = pickupFeedback(row.identifier, dependencies.speculative.get(row.id), prediction?.overlaps ?? [], skipped, reviewBrief(this, this.toIssue(row)));
      /**
       * THE ORDER GUARD (STA-168), and its position is the whole design, exactly
       * as the gate guard's above is:
       *
       *  - AFTER the crash-recovery re-claim: an agent resuming its own held
       *    ticket is mid-flight work, not a pickup, and the plan has nothing to
       *    say about it.
       *  - AFTER the `gated` guard: a gate is the more binding fact, and an
       *    agent told "this is out of order" when the truth is "a human must
       *    approve it" would chase the wrong person.
       *  - INSIDE the same immediate transaction as the claiming UPDATE below,
       *    which is what makes `strict` serializable: two agents racing for the
       *    head row are the ordinary `conflict` case, and the loser's next read
       *    sees that row as `claimed` and is handed the second one. Two agents
       *    therefore never both pass the same next-item check.
       *
       * `--steal-if-stale` does not route around it either: a stale holder and a
       * plan are unrelated facts.
       */
      const policy = this.getSetting("queue.policy") as QueuePolicy;
      const order =
        policy === "strict" || overrideReason !== undefined
          ? this.queueOrderCheck(row.id, agent)
          : null;
      if (policy === "strict" && overrideReason === undefined && order !== null && order.expected.length > 0) {
        const first = order.expected[0]!;
        throw new StapleError(
          "out_of_order",
          `${row.identifier} is later in the queue than ${first}, which is ready. Take ${first}, or ask a human to reorder or override.`,
          {
            policy,
            expected: order.expected,
            position: order.position,
            expectedPosition: order.expectedPosition,
          },
        );
      }
      /**
       * Written on EVERY successful override, in both policies: under `advisory`
       * nothing was refused, but the audit trail is the point of the flag, not
       * the refusal. It does not modify the plan — the displaced rows keep their
       * positions and the next agent still gets them first.
       */
      const emitOverride = (): void => {
        if (overrideReason === undefined) return;
        if (deferral || prediction?.held) {
          this.emitEvent({ kind: "overlap_overridden", actor: agent, issueId: row.id,
            payload: { identifier: row.identifier, reason: overrideReason, deferral, overlaps: prediction?.overlaps ?? [] } });
          if (!contracts && !crossHeld.length && !order?.expected.length) return;
        }
        if (contracts) {
          this.emitEvent({ kind: "contract_overridden", actor: agent, issueId: row.id,
            payload: { identifier: row.identifier, contracts, reason: overrideReason } });
          if (!crossHeld.length && !order?.expected.length) return;
        }
        if (crossHeld.length > 0) {
          this.emitEvent({
            kind: "cross_blocker_overridden",
            issueId: row.id,
            actor: agent,
            payload: {
              identifier: row.identifier,
              reason: overrideReason,
              crossBlockers: crossHeld.map(crossBlockerSummary),
            },
          });
          // Stepped over the link and nothing in the queue: one event says it all.
          if ((order?.expected ?? []).length === 0) return;
        }
        this.emitEvent({
          kind: "queue_overridden",
          issueId: row.id,
          actor: agent,
          payload: {
            identifier: row.identifier,
            reason: overrideReason,
            policy,
            expected: order?.expected ?? [],
            position: order?.position ?? null,
            expectedPosition: order?.expectedPosition ?? null,
          },
        });
      };
      const now = this.journal.mutationAt();
      // Contracts this checkout steps over with an override: their pins wait for the agreement.
      const awaitingAgreement = new Set(overrideReason !== undefined ? (contracts ?? []).map(hold => hold.producer) : []);
      const placeholders = expected.map(() => "?").join(",");
      const start = watchStart(this, row, activeStatus);
      const claimed = this.db
        .prepare(
          `UPDATE issues SET
             status = ?,
             status_version = status_version + 1,
             assignee = ?,
             checkout_agent = ?,
             checkout_at = ?,
             started_at = COALESCE(started_at, ?),
             unblock_owner = NULL, unblock_action = NULL, blocked_transition_at = NULL,
             updated_at = ?
           WHERE id = ? AND status IN (${placeholders})
             AND NOT EXISTS (
               SELECT 1 FROM relations r JOIN issues b ON b.id = r.blocker_id
               WHERE r.blocked_id = issues.id AND r.type = 'blocks'
                 AND b.status NOT IN ${this.resolvedSql()}
             )
           RETURNING *`,
        )
        .get(activeStatus, this.assigneeOnClaim(row.assignee, agent), agent, now, now, now, row.id, ...expected) as unknown as
        | IssueRow
        | undefined;
      if (!claimed) {
        const unresolved = this.unresolvedBlockersOf(row.id).map((b) => b.identifier);
        /**
         * A takeover is a fresh claim of held work, so a cross-repository blocker holds it as
         * the guard above holds an unheld ticket: only the override steps over it, recorded.
         */
        if (stealIfIdleSeconds !== undefined && unresolved.length === 0 && overrideReason === undefined && crossHeld.length > 0 && row.checkout_agent !== null) {
          throw new StapleError(
            "conflict",
            `Checkout refused: ${row.identifier} is blocked across repositories by ${crossHeld.map(describeCrossBlocker).join(", ")}. A takeover does not step over it; ask a person to override with --override -m "<why>".`,
            {
              currentStatus: row.status,
              heldBy: row.checkout_agent,
              blockers: [],
              crossBlockers: crossHeld.map(crossBlockerSummary),
            },
          );
        }
        // Explicit takeover. Blockers still win: taking over dead work must not
        // bypass a dependency the dead agent was correctly waiting on.
        if (stealIfIdleSeconds !== undefined && unresolved.length === 0) {
          const claim = this.claimActivityOfRow(row, now);
          if (claim) {
            if (claim.idleSeconds >= stealIfIdleSeconds) {
              /**
               * Compare-and-swap on the HOLDER, not just the id: two agents
               * racing to rescue the same dead claim both see it as stale, but
               * only one UPDATE matches `checkout_agent = <previousHolder>`. The
               * loser gets 0 rows and falls through to a conflict built from the
               * re-read row, naming the winner — never a silent double-steal.
               */
              const stolen = this.db
                .prepare(
                  `UPDATE issues SET
                     status = ?,
                     status_version = status_version + 1,
                     assignee = ?,
                     checkout_agent = ?,
                     checkout_at = ?,
                     started_at = COALESCE(started_at, ?),
                     unblock_owner = NULL, unblock_action = NULL, blocked_transition_at = NULL,
                     updated_at = ?
                   WHERE id = ? AND status IN ${sqlIdList(this.settings().active)} AND checkout_agent = ?
                   RETURNING *`,
                )
                .get(activeStatus, this.assigneeOnClaim(row.assignee, agent), agent, now, now, now, row.id, claim.heldBy) as unknown as
                | IssueRow
                | undefined;
              if (stolen) {
                /**
                 * A steal emits ONLY `claim_stolen` — never also `checkout`. One
                 * transition, one event, strictly more information: a timeline
                 * consumer gets an unambiguous takeover marker instead of a
                 * checkout it would have to infer was hostile.
                 */
                this.emitEvent({
                  kind: "claim_stolen",
                  issueId: row.id,
                  actor: agent,
                  payload: {
                    identifier: row.identifier,
                    previousHolder: claim.heldBy,
                    previousLastActivityAt: claim.lastActivityAt,
                    previousIdleSeconds: claim.idleSeconds,
                    stealIfIdleSeconds,
                  },
                });
                /**
                 * A steal and a plain claim are the same operation on the wire:
                 * the issue is now held by this agent. `claim_stolen` is a local
                 * timeline distinction, re-derived on apply like every other
                 * event, and is not a second verb.
                 */
                this.journal.record({
                  entity: "issue",
                  entityId: row.id,
                  verb: "update",
                  payload: { ...this.movedColumns(stolen), previousHolder: claim.heldBy, previousCheckoutAt: row.checkout_at },
                  actor: agent,
                });
                emitOverride();
                pinAtCheckout(this, row.id, agent, now, awaitingAgreement);
                this.attempts().stolen(stolen, agent, this.factsOf(row), opts.attempt);
                noteRelease(this, row, activeStatus, agent);
                noteClaim(this, row, activeStatus, agent, opts.stamp);
                if (row.flow_id) opts.onFlow?.();
                // Transition site 4 of 5. A takeover is a fresh start by a new
                // agent; if the epic went quiet in the meantime it must light up
                // again, attributed to whoever took over.
                this.recomputeAncestorStatuses(stolen, agent);
                return { ...this.toIssue(stolen), ...feedback };
              }
            }
            // Too fresh to steal, or we lost the race — refuse against whatever
            // the CURRENT state is, so the sentence never names a stale holder.
            const current = this.claimActivityOfRow(this.requireRow(ref), now) ?? claim;
            throw new StapleError("conflict", claimGuardMessage("Checkout", current), {
              currentStatus: row.status,
              heldBy: current.heldBy,
              blockers: [],
              lastActivityAt: current.lastActivityAt,
              idleSeconds: current.idleSeconds,
              heldSeconds: current.heldSeconds,
              stealIfIdleSeconds,
            });
          }
        }
        throw new StapleError(
          "conflict",
          unresolved.length > 0
            ? `Checkout refused: unresolved blockers ${unresolved.join(", ")}. Pick a different task.`
            : `Checkout refused: status is "${row.status}"${row.checkout_agent ? ` (held by ${row.checkout_agent})` : ""}, expected one of ${expected.join(", ")}. Pick a different task — do not retry.`,
          { currentStatus: row.status, heldBy: row.checkout_agent, blockers: unresolved },
        );
      }
      this.emitEvent({
        kind: "checkout",
        issueId: row.id,
        actor: agent,
        payload: { identifier: row.identifier },
      });
      /**
       * One `issue.update`, not one per column. `checkoutIssue` writes status,
       * assignee, the claim pair, `started_at` and three blocked-descriptor
       * columns and emits up to two events; the contract names this exact case
       * as the shape of obligation 2.
       *
       * Declared after the claim UPDATE and gated on it, so a refused checkout —
       * blockers unresolved, wrong status, lost race — journals nothing. It also
       * means the crash-recovery re-claim above, which returns the row unchanged
       * before reaching here, mints no operation for a claim that did not move.
       */
      this.journal.record({
        entity: "issue",
        entityId: row.id,
        verb: "update",
        // Row capture includes an assignee only when it changed. Reasserting an
        // unchanged team would compete with an explicit reassignment on another device.
        payload: this.movedColumns(claimed),
        actor: agent,
      });
      emitOverride();
      /**
       * One pin per contract or may-affect edge that has none yet (`source-verdicts.ts`): two
       * indexed reads in this transaction and never git, so pickup stays fast. A pin resolves to
       * a revision later, on a machine that can read the source.
       */
      pinAtCheckout(this, row.id, agent, now, awaitingAgreement);
      this.attempts().checkedOut(claimed, agent, opts.attempt, this.factsOf(row));
      const started = start(row.id, agent, opts.stamp);
      if (!started) noteClaim(this, row, activeStatus, agent, opts.stamp);
      if (started || row.flow_id) opts.onFlow?.();
      // Transition site 3 of 5, and the one that matters most in practice: a
      // plain `staple checkout` IS how work starts, and its UPDATE above sets
      // status = 'in_progress' directly. Hooking only `updateIssue` would have
      // missed the common case entirely.
      this.recomputeAncestorStatuses(claimed, agent);
      if (!started) return { ...this.toIssue(claimed), ...feedback };
      // A flow that begins with a person took the claim it was started by, and says so.
      const left = this.requireRow(row.id);
      const words = left.checkout_agent === null ? personStageWords(this, left) : null;
      return { ...this.toIssue(left), ...feedback, ...(words ? { waitsOnPerson: `${words} Its flow begins there, so you do not hold it. Pick a different task.` } : {}) };
    });
  }

  /**
   * Give a claim back. `ifIdleSeconds` turns this into the explicit
   * release-if-stale affordance: free a claim held by an agent that has been
   * silent at least that long. Passing it means "only if it is genuinely idle",
   * so the idleness gate is applied to the CURRENT HOLDER whoever asks — and it
   * stands in for the ownership check, since freeing a dead agent's claim is the
   * entire point. Without it, behaviour is exactly as before.
   */
  releaseIssue(ref: string, agent?: string | null, opts: { ifIdleSeconds?: number; attempt?: AttemptOptions } = {}): Issue {
    const ifIdleSeconds = assertIdleThreshold(opts.ifIdleSeconds, "ifIdleSeconds");
    assertAttemptOptions(opts.attempt);
    return this.journaled(() => {
      // A voided record too: a release only gives up a claim, and one a run holds must end with the run.
      const row = this.requireTarget(ref, { voided: true });
      const active = this.isActiveStatus(row.status);
      /**
       * A void that won the status leaves the holder's claim standing, and the record in sight for
       * it (`visibility.ts`). Giving that claim up is all that is left to do with it, for its holder
       * or for whoever finds it stale: nobody is working a cancelled ticket, so it has no idle time.
       */
      const leftover = !active && !!row.voided_at && row.checkout_agent !== null;
      if (!active && !leftover) {
        throw new StapleError("conflict", `Cannot release: status is "${row.status}"`);
      }
      const claim = ifIdleSeconds === undefined ? null : this.claimActivityOfRow(row);
      if (ifIdleSeconds !== undefined && !leftover) {
        // Same guard, same sentence shape as the checkout steal — one formatter,
        // so the two refusals can never drift apart.
        if (!claim || claim.idleSeconds < ifIdleSeconds) {
          throw new StapleError(
            "conflict",
            claimGuardMessage("Release", claim ?? this.claimActivityOfRow(row)!),
            {
              currentStatus: row.status,
              heldBy: row.checkout_agent,
              lastActivityAt: claim?.lastActivityAt,
              idleSeconds: claim?.idleSeconds,
              heldSeconds: claim?.heldSeconds,
              ifIdleSeconds,
            },
          );
        }
      } else if (ifIdleSeconds === undefined && agent && row.checkout_agent && row.checkout_agent !== agent) {
        throw new StapleError(
          "conflict",
          `Cannot release: held by ${row.checkout_agent}, not ${agent}`,
        );
      }
      const updated = this.stmt(`UPDATE issues SET status = ?, status_version = status_version + 1,
             checkout_agent = NULL, checkout_at = NULL, updated_at = ?
           WHERE id = ? RETURNING *`)
        .get(leftover ? row.status : this.primaryStatusFor("ready"), this.journal.mutationAt(), row.id) as unknown as IssueRow;
      // Dedicated event for the stale path, mirroring claim_stolen: a plain
      // `release` cannot say whose claim was cut short, or how dead it looked.
      this.emitEvent(
        claim
          ? {
              kind: "claim_released_stale",
              issueId: row.id,
              actor: agent ?? null,
              payload: {
                identifier: row.identifier,
                previousHolder: claim.heldBy,
                previousLastActivityAt: claim.lastActivityAt,
                previousIdleSeconds: claim.idleSeconds,
                ifIdleSeconds,
              },
            }
          : {
              kind: "release",
              issueId: row.id,
              actor: agent ?? null,
              payload: { identifier: row.identifier },
            },
      );
      /**
       * `claim_released_stale` and `release` are two events and one operation,
       * for the same reason a steal and a claim are: the replicated fact is that
       * the issue is no longer held, and which local event narrated it is
       * re-derived on apply.
       */
      this.journal.record({
        entity: "issue",
        entityId: row.id,
        verb: "update",
        payload: {
          ...(leftover ? {} : { status: updated.status }),
          checkoutAgent: null,
          checkoutAt: null,
          previousHolder: claim?.heldBy ?? row.checkout_agent,
        },
        actor: agent ?? null,
      });
      this.attempts().released(row.id, this.factsOf(row), agent ?? null, claim !== null, opts.attempt);
      noteRelease(this, row, updated.status, agent ?? null);
      // Transition site 5 of 5, and one STA-79 structurally could not have: a
      // release writes `todo`, which its one-way flip into in_progress had
      // nothing to say about. A recompute must see it, or an epic keeps
      // reporting in_progress after its last child was handed back.
      this.recomputeAncestorStatuses(updated, agent ?? null);
      return this.toIssue(updated);
    });
  }

  // ---------- comments ----------

  private insertComment(
    issueId: string,
    author: string,
    authorType: string,
    body: string,
    idempotencyKey: string | null = null,
    /** The view a person wrote it from: on the comment_added event, as a gate event carries it. */
    via: string | null = null,
  ): IssueComment {
    const id = newId();
    const now = this.journal.mutationAt();
    this.stmt(`INSERT INTO comments (id, issue_id, author, author_type, body, idempotency_key, created_at)
         VALUES (?,?,?,?,?,?,?)`)
      .run(id, issueId, author, authorType, body, idempotencyKey, now);
    this.emitEvent({
      kind: "comment_added",
      issueId,
      actor: author,
      payload: { commentId: id, preview: body.slice(0, 120), ...(via ? { via } : {}) },
    });
    /**
     * The comment is its own entity, not a field of the issue. It is
     * append-only, it already carries a per-issue `idempotency_key`, and
     * `deleted_at` is a soft-delete tombstone — so it replicates cleanly on its
     * own id and a delete replicates as an update rather than a disappearance.
     *
     * Comments written as a side effect of `gateIssue`, `approveGate`,
     * `requestChanges` and `updateIssue` land here too, which is correct: those
     * are two entities changing in one transaction, and the receiver needs both.
     */
    this.journal.record({
      entity: "comment",
      entityId: id,
      verb: "create",
      /**
       * `createdAt` travels. A comment arriving in the ordered tail could take its time
       * from the operation, but one arriving in a SNAPSHOT has no operation behind it,
       * and without this every hydrated comment read as written at the moment of
       * hydration — the whole thread collapsed onto one instant.
       */
      payload: { issueId, author, authorType, body, idempotencyKey, createdAt: now },
      actor: author,
    });
    return {
      id,
      issueId,
      author,
      authorType: authorType as never,
      body,
      idempotencyKey,
      deletedAt: null,
      createdAt: now,
    };
  }

  addComment(
    ref: string,
    body: string,
    author = "user",
    authorType: "user" | "agent" | "system" = "user",
    opts: { idempotencyKey?: string | null } = {},
  ): IssueComment {
    return this.addCommentResult(ref, body, author, authorType, opts).comment;
  }

  /**
   * addComment, plus whether an idempotency key replayed an earlier comment.
   * The key is scoped to the issue (partial unique index), so the same retry
   * token used on two different issues posts to both — which is what a caller
   * retrying two distinct calls means.
   *
   * A key whose comment was retracted since replays it as it stands, `deletedAt` set: a late
   * retry neither brings it back nor posts it again.
   */
  addCommentResult(
    ref: string,
    body: string,
    author = "user",
    authorType: "user" | "agent" | "system" = "user",
    opts: { idempotencyKey?: string | null; person?: PersonDecision } = {},
  ): AddCommentResult {
    if (!body?.trim()) throw new StapleError("validation", "Comment body is required");
    const key = opts.idempotencyKey?.trim() || null;
    if (key?.startsWith(GATE_DECISION_KEY)) {
      throw new StapleError("validation", `"${key}" is not a usable retry key: the "${GATE_DECISION_KEY}" prefix is reserved for the comment a gate decision writes.`);
    }
    return this.journaled(() => {
      const row = this.requireTarget(ref);
      if (key) {
        const existing = this.stmt("SELECT * FROM comments WHERE issue_id = ? AND idempotency_key = ?")
          .get(row.id, key) as CommentRow | undefined;
        if (existing) return { comment: rowToComment(existing), replayed: true };
      }
      return { comment: this.insertComment(row.id, author, authorType, body, key, opts.person?.via ?? null), replayed: false };
    });
  }

  private commentRow(id: string): CommentRow {
    const row = this.stmt("SELECT * FROM comments WHERE id = ?").get(id.trim()) as CommentRow | undefined;
    if (!row) throw new StapleError("not_found", `No comment ${id.trim() || "(blank id)"} in workspace "${this.slug}". staple show <ref> --json lists a ticket's comments with their ids.`);
    return row;
  }

  /**
   * What each of these comments may have to do with a gate decision, by comment id; one that has
   * nothing to do with any is not in it. Read once for all of them.
   *
   * `decision`: the comment a gate decision wrote. One written by this build says so in its key; an
   * older one is told by the gate's own columns (the decision it stands on), or by the decision's
   * event where this device has it.
   *
   * `unknown`: it carries no key and its ticket stood behind a gate (its gate columns, which sync
   * and are never cleared, or a gate event here), so it may be a decision's from before the key,
   * and only the device that decided it could tell.
   */
  gateStanding(comments: ReadonlyArray<GateComment>): Map<string, "decision" | "unknown"> {
    const out = new Map<string, "decision" | "unknown">();
    if (comments.length === 0) return out;
    const events = this.stmt(`SELECT issue_id AS issueId, kind, created_at AS at, COALESCE(actor, 'unknown') AS actor, json_extract(payload, '$.gate') AS gate
        FROM events WHERE kind IN ('gate_requested', 'gate_approved', 'gate_changes_requested', 'gate_child_approved')`)
      .all() as Array<{ issueId: string | null; kind: string; at: string; actor: string; gate: string | null }>;
    const gated = new Set(events.filter((event) => event.kind !== "gate_child_approved").map((event) => event.issueId));
    const decided = new Set(
      events.filter((event) => event.kind !== "gate_requested").map((event) => JSON.stringify([event.kind === "gate_child_approved" ? event.gate : event.issueId, event.at, event.actor])),
    );
    for (const comment of comments) {
      const at = (gate: string) => decided.has(JSON.stringify([gate, comment.created_at, comment.author]));
      if (
        comment.idempotency_key?.startsWith(GATE_DECISION_KEY) ||
        (comment.gate_resolved_at === comment.created_at && (comment.gate_resolved_by ?? "unknown") === comment.author) ||
        at(comment.issue_id) ||
        at(comment.identifier)
      ) {
        out.set(comment.id, "decision");
      } else if (comment.idempotency_key === null && (comment.gate_state !== null || gated.has(comment.issue_id))) out.set(comment.id, "unknown");
    }
    return out;
  }

  /** A retraction or a restore is always somebody's. */
  private assertRetractionActor(actor: string): void {
    if (!actor?.trim()) throw new StapleError("validation", "Retracting or restoring a comment needs an actor: who did it is part of the record.");
    assertNotReservedActor(actor);
  }

  /**
   * Take one comment out of what agents read, keeping the row: `deleted_at` hides it from every
   * content reader, the event feed included (`toEvents`), `retracted_by` and
   * `retraction_reason` say who and why, and `restoreComment` clears the three. Timing and
   * liveness keep reading it (`HOLDER_LAST_ACTIVITY`, `replicatedEvidence`): the work happened,
   * whatever was said about it.
   *
   * A person may retract any comment. An agent may retract its own, on the ticket it holds; an
   * idea cannot be held, so a comment on one is a person's to retract.
   *
   * A comment known to record a gate decision is refused for everybody. One that may record one
   * ({@link gateStanding}) is refused for an agent, and for a person until `acknowledgeGate`
   * says they were warned that the decision stands: the refusal is `conflict` with
   * `detail.gateHistory`, and its message is the warning.
   */
  retractComment(commentId: string, input: { reason: string; person?: PersonDecision; acknowledgeGate?: boolean }, actor: string): RetractedComment {
    this.assertLabFlag("retraction");
    const reason = input.reason?.trim();
    if (!reason) throw new StapleError("validation", "Retracting a comment needs a reason (--reason): say why it should not be read.");
    this.assertRetractionActor(actor);
    return this.journaled(() => {
      const comment = this.commentRow(commentId);
      const issue = this.requireTarget(comment.issue_id);
      const detail = { commentId: comment.id, identifier: issue.identifier };
      if (!input.person) {
        const refused =
          comment.author !== actor
            ? `it was written by ${comment.author}, not ${actor}`
            : issue.kind === IDEA_KIND
              ? `${issue.identifier} is an idea, which nobody holds`
              : issue.checkout_agent !== actor
                ? `${issue.identifier} is ${issue.checkout_agent ? `held by ${issue.checkout_agent}` : "not checked out"}`
                : null;
        if (refused) {
          throw new StapleError(
            "validation",
            `Retraction refused: ${refused}. An agent retracts its own comment on the ticket it holds; anything else is a person's to retract: staple comment retract ${comment.id} --reason "..." --person.`,
            { ...detail, author: comment.author, heldBy: issue.checkout_agent },
          );
        }
      }
      if (comment.deleted_at !== null) {
        throw new StapleError("conflict", `Already retracted${comment.retracted_by ? ` by ${comment.retracted_by}` : ""} at ${comment.deleted_at}. Nothing was written.`, {
          ...detail,
          retractedBy: comment.retracted_by,
          retractedAt: comment.deleted_at,
        });
      }
      const { identifier, gate_state, gate_resolved_at, gate_resolved_by } = issue;
      const standing = this.gateStanding([{ ...comment, identifier, gate_state, gate_resolved_at, gate_resolved_by }]).get(comment.id);
      if (standing === "decision") {
        throw new StapleError(
          "validation",
          `That comment records ${comment.author}'s decision on ${issue.identifier}'s gate. Retracting it would hide the words and leave the decision standing, so it stays; decide the gate again instead (staple gate, approve or request-changes).`,
          { ...detail, gateDecision: true },
        );
      }
      if (standing === "unknown" && !(input.person && input.acknowledgeGate)) {
        const warning = `${issue.identifier} has been through a gate, and nothing on this comment says whether a gate decision wrote it. Retracting it hides the words; any gate decision it records stands.`;
        if (input.person) throw new StapleError("conflict", warning, { ...detail, gateHistory: true });
        throw new StapleError("validation", `Retraction refused: ${warning} That makes it a person's to retract: staple comment retract ${comment.id} --reason "..." --person.`, { ...detail, gateHistory: true });
      }
      const at = this.journal.mutationAt();
      this.stmt("UPDATE comments SET deleted_at = ?, retracted_by = ?, retraction_reason = ? WHERE id = ?").run(at, actor, reason, comment.id);
      this.emitEvent({
        kind: "comment_retracted",
        issueId: issue.id,
        actor,
        payload: { identifier: issue.identifier, commentId: comment.id, author: comment.author, reason, ...(input.person ? { via: input.person.via } : {}) },
      });
      return rowToRetractedComment({ ...comment, deleted_at: at, retracted_by: actor, retraction_reason: reason });
    });
  }

  /**
   * Give a retracted comment back, as it was. A person's, always. Reads nothing but the row, so
   * a device that joined from a snapshot, which has no events, restores like any other.
   */
  restoreComment(commentId: string, input: { person?: PersonDecision }, actor: string): IssueComment {
    this.assertLabFlag("retraction");
    const person = input.person;
    if (!person) {
      throw new StapleError("validation", `Restoring a retracted comment is a person's decision: staple comment restore ${commentId.trim() || "<comment-id>"} --person, or Restore in the web UI.`);
    }
    this.assertRetractionActor(actor);
    return this.journaled(() => {
      const comment = this.commentRow(commentId);
      const issue = this.requireTarget(comment.issue_id);
      if (comment.deleted_at === null) {
        throw new StapleError("conflict", `That comment on ${issue.identifier} is not retracted. Nothing was written.`, { commentId: comment.id, identifier: issue.identifier });
      }
      this.stmt("UPDATE comments SET deleted_at = NULL, retracted_by = NULL, retraction_reason = NULL WHERE id = ?").run(comment.id);
      this.emitEvent({
        kind: "retraction_restored",
        issueId: issue.id,
        actor,
        payload: { identifier: issue.identifier, commentId: comment.id, author: comment.author, via: person.via },
      });
      return rowToComment({ ...comment, deleted_at: null });
    });
  }

  /**
   * What was retracted on `ref`, for a reader who asks for it: never part of `context`, and
   * readable whatever the experiment says, so what is hidden can always be inspected.
   */
  retractedOutput(ref: string): RetractedOutput {
    const row = this.requireRow(ref);
    const comments = this.stmt("SELECT * FROM comments WHERE issue_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, rowid DESC")
      .all(row.id) as unknown as CommentRow[];
    return { comments: comments.map(rowToRetractedComment), documents: retractedDocumentsOf(this.db, row.id) };
  }

  /**
   * How many comments were retracted on `ref`, and the newest `limit` of them without their
   * words, which are not read: for an answer that reaches an agent (the ticket card).
   */
  retractedCommentNotes(ref: string, limit: number): RetractedCommentNotes {
    const row = this.requireRow(ref);
    const { n } = this.stmt("SELECT COUNT(*) AS n FROM comments WHERE issue_id = ? AND deleted_at IS NOT NULL").get(row.id) as { n: number };
    const latest = this.stmt(`SELECT id, author, created_at AS at, retracted_by AS retractedBy, deleted_at AS retractedAt, retraction_reason AS reason
         FROM comments WHERE issue_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, rowid DESC LIMIT ?`)
      .all(row.id, limit) as unknown as RetractedCommentNotes["latest"];
    return { total: Number(n), latest: latest.map((comment) => ({ ...comment })) };
  }

  listComments(ref: string, limit = 100): IssueComment[] {
    const row = this.requireRow(ref);
    const rows = this.stmt(`SELECT * FROM comments WHERE issue_id = ? AND deleted_at IS NULL
         ORDER BY created_at, rowid LIMIT ?`)
      .all(row.id, limit) as unknown as CommentRow[];
    return rows.map(rowToComment);
  }

  /** The newest `limit` comments, oldest first: what a reader looking for the latest note needs. */
  latestComments(ref: string, limit: number): IssueComment[] {
    const row = this.requireRow(ref);
    const rows = this.stmt(`SELECT * FROM comments WHERE issue_id = ? AND deleted_at IS NULL
         ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(row.id, limit) as unknown as CommentRow[];
    return rows.reverse().map(rowToComment);
  }

  /** How many comments `ref` has (soft-deleted ones aside): one count, no rows read. */
  commentCount(ref: string): number {
    const row = this.requireRow(ref);
    const counted = this.stmt("SELECT COUNT(*) AS n FROM comments WHERE issue_id = ? AND deleted_at IS NULL").get(row.id) as { n: number };
    return Number(counted.n);
  }

  /** One page of listComments. Comments are appended, so offsets stay stable unless one is retracted or restored between pages. */
  listCommentsPage(
    ref: string,
    page: { limit: number; offset: number },
  ): { items: IssueComment[]; hasMore: boolean } {
    const row = this.requireRow(ref);
    const rows = this.stmt(`SELECT * FROM comments WHERE issue_id = ? AND deleted_at IS NULL
         ORDER BY created_at, rowid LIMIT ? OFFSET ?`)
      .all(row.id, page.limit + 1, page.offset) as unknown as CommentRow[];
    return { items: rows.slice(0, page.limit).map(rowToComment), hasMore: rows.length > page.limit };
  }

  // ---------- documents (keyed, revisioned) ----------

  /**
   * Every document, restore and file on an unpromoted idea is that idea's edit action
   * (design/plan.md, "Lifecycle"): whatever the key, it is refused where the idea's state offers
   * no edit, as `update_idea` refuses a brief. The plan layer's own writes have already asked.
   */
  private assertIdeaContentWrite(row: Pick<IssueRow, "id" | "kind">): void {
    if (row.kind === IDEA_KIND) this.plan().assertEditable(row.id);
  }

  putDocument(
    ref: string,
    key: string,
    body: string,
    opts: {
      baseRevision?: number | null;
      author?: string | null;
      changeSummary?: string | null;
      title?: string | null;
      /**
       * Whether the new revision is an instruction document. Left out, it keeps what the
       * head revision says (a fresh document is not one), so an edit by somebody who never
       * heard of the flag does not quietly stop a document being instructions.
       */
      instructions?: boolean;
    } = {},
    internal: PlanInternal = {},
  ): { key: string; revision: number; instructions: boolean } {
    const cleanKey = key.trim().toLowerCase();
    if (!/^[a-z0-9._-]{1,64}$/.test(cleanKey)) {
      throw new StapleError("validation", "Document key must be 1-64 chars of a-z 0-9 . _ -");
    }
    return this.journaled(() => {
      const row = this.requireTarget(ref);
      if (!internal.plan) {
        this.assertIdeaContentWrite(row);
        this.plan().assertDocumentWrite(row.id, cleanKey, body);
      }
      const result = this.writeRevision(row, cleanKey, { ...opts, body });
      // A plan section, questions or decisions written on a raw idea move it to exploring (design/plan.md).
      if (!internal.plan && row.kind === IDEA_KIND) this.plan().noteDocumentWrite(row.id, cleanKey, opts.author ?? null);
      return result;
    });
  }

  /**
   * The next revision of a document, whatever writes it: an ordinary write, or one that takes
   * the document back (`document-retraction.ts`), which names its own event. Inside the caller's
   * mutation, which has checked that the write is allowed.
   */
  private writeRevision(
    row: Pick<IssueRow, "id">,
    cleanKey: string,
    opts: {
      body: string;
      baseRevision?: number | null;
      author?: string | null;
      changeSummary?: string | null;
      title?: string | null;
      instructions?: boolean;
      retracted?: boolean;
      event?: { kind: RevisionDraft["event"]; detail: Record<string, unknown> };
    },
  ): { key: string; revision: number; instructions: boolean } {
    const { body, retracted = false } = opts;
    const current = this.stmt(`SELECT d.current_revision, COALESCE(r.instructions, 0) AS instructions, COALESCE(r.retracted, 0) AS retracted
           FROM documents d
           LEFT JOIN document_revisions r
             ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
          WHERE d.issue_id = ? AND d.key = ?`)
      .get(row.id, cleanKey) as { current_revision: number; instructions: number; retracted: number } | undefined;
    /**
     * An ordinary write on a retracted key starts a new document, which has no title until it is
     * given one. Said as "", not null: here and on every device a null title keeps the one held.
     */
    const title = opts.title ?? (current?.retracted === 1 && opts.event === undefined ? "" : null);
    const currentRevision = current?.current_revision ?? 0;
    const wasInstructions = current?.instructions === 1;
    const instructions = opts.instructions ?? wasInstructions;
    if (opts.baseRevision != null && opts.baseRevision !== currentRevision) {
      throw new StapleError(
        "revision_conflict",
        `Document "${cleanKey}" is at revision ${currentRevision}, not ${opts.baseRevision}. Re-read it and merge before writing.`,
        { currentRevision },
      );
    }
    const revision = currentRevision + 1;
    const now = this.journal.mutationAt();
    this.stmt(`INSERT INTO document_revisions (issue_id, key, revision, body, author, change_summary, created_at, instructions, retracted)
         VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(row.id, cleanKey, revision, body, opts.author ?? null, opts.changeSummary ?? null, now, instructions ? 1 : 0, retracted ? 1 : 0);
    this.stmt(`INSERT INTO documents (issue_id, key, current_revision, title, updated_at)
         VALUES (?,?,?,?,?)
         ON CONFLICT(issue_id, key) DO UPDATE SET
           current_revision = excluded.current_revision,
           title = COALESCE(excluded.title, documents.title),
           updated_at = excluded.updated_at`)
      .run(row.id, cleanKey, revision, title, now);
    this.emitEvent({
      kind: opts.event?.kind ?? "doc_updated",
      issueId: row.id,
      actor: opts.author ?? null,
      payload: opts.event ? { key: cleanKey, revision, ...opts.event.detail } : { key: cleanKey, revision, changeSummary: opts.changeSummary ?? null, instructions },
    });
    if (instructions || wasInstructions) {
      /**
       * Every ticket beneath this issue now reads different instructions, and a live run
       * reports it on its next take (`RunStore.continue`). Raised for a document that is
       * or was instructions, so turning the flag off is news too.
       */
      this.emitEvent({
        kind: "instructions_changed",
        issueId: row.id,
        actor: opts.author ?? null,
        payload: { key: cleanKey, revision, instructions, was: wasInstructions },
      });
    }
    /**
     * ONE operation, on the revision, not two.
     *
     * The write touches two tables, and the split is a pointer and its target:
     * `document_revisions` holds the immutable body and `documents.current_revision`
     * points at it. Journalling both would let a receiver apply the pointer
     * before the body and expose a head revision whose content had not arrived.
     * The revision carries the head it establishes, so applying it moves both.
     *
     * The entity id is `<issueId>/<key>/<revision>`, which is the natural key —
     * `document_revisions` has no surrogate and, unlike `documents`, no foreign
     * key to `issues`.
     */
    this.journal.record({
      entity: "documentRevision",
      entityId: `${row.id}/${cleanKey}/${revision}`,
      verb: "create",
      payload: {
        issueId: row.id,
        key: cleanKey,
        revision,
        body,
        title,
        changeSummary: opts.changeSummary ?? null,
        // For the same reason a comment carries `createdAt`: a snapshot has no
        // operation to take them from. See `applyDocumentRevision`.
        author: opts.author ?? null,
        createdAt: now,
        // Migration 019. An operation without it, from an older device, reads as false.
        instructions,
        // Migration 039: only a retraction names it.
        ...(retracted ? { retracted: true } : {}),
      },
      actor: opts.author ?? null,
    });
    return { key: cleanKey, revision, instructions };
  }

  getDocument(
    ref: string,
    key: string,
    revision?: number,
  ): {
    key: string;
    revision: number;
    body: string;
    title: string | null;
    author: string | null;
    createdAt: string;
    /** Whether THIS revision is an instruction document. */
    instructions: boolean;
    /** The document is retracted and this is its history, read by number. Absent otherwise. */
    retracted?: true;
  } {
    const row = this.requireRow(ref);
    const meta = this.stmt(`SELECT d.key, d.current_revision, NULLIF(d.title, '') AS title, ${retractedSql(this.db)} AS retracted
           FROM documents d
           LEFT JOIN document_revisions r
             ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
          WHERE d.issue_id = ? AND d.key = ?`)
      .get(row.id, key.trim().toLowerCase()) as
      | { key: string; current_revision: number; title: string | null; retracted: number }
      | undefined;
    if (!meta) throw new StapleError("not_found", `No document "${key}" on ${row.identifier}`);
    if (meta.retracted === 1 && revision === undefined) {
      throw new StapleError("not_found", `No document "${key}" on ${row.identifier}: it was retracted (staple show ${row.identifier} --retracted says by whom and why).`, { key: meta.key, retracted: true });
    }
    const target = revision ?? meta.current_revision;
    const rev = this.stmt("SELECT * FROM document_revisions WHERE issue_id = ? AND key = ? AND revision = ?")
      .get(row.id, meta.key, target) as
      | { body: string; author: string | null; created_at: string; instructions: number }
      | undefined;
    if (!rev) throw new StapleError("not_found", `No revision ${target} of "${key}"`);
    return {
      key: meta.key,
      revision: target,
      body: rev.body,
      title: meta.title,
      author: rev.author,
      createdAt: rev.created_at,
      instructions: rev.instructions === 1,
      ...(meta.retracted === 1 ? { retracted: true as const } : {}),
    };
  }

  listDocuments(ref: string): IssueDocumentMeta[] {
    const row = this.requireRow(ref);
    const rows = this.stmt(`SELECT d.issue_id, d.key, d.current_revision, NULLIF(d.title, '') AS title, d.updated_at, COALESCE(r.instructions, 0) AS instructions
           FROM documents d
           LEFT JOIN document_revisions r
             ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
          WHERE d.issue_id = ? AND ${standingSql(this.db)} ORDER BY d.key`)
      .all(row.id) as Array<{
      issue_id: string;
      key: string;
      current_revision: number;
      title: string | null;
      updated_at: string;
      instructions: number;
    }>;
    return rows.map((r) => ({
      issueId: r.issue_id,
      key: r.key,
      currentRevision: r.current_revision,
      title: r.title,
      updatedAt: r.updated_at,
      instructions: r.instructions === 1,
    }));
  }

  listDocumentRevisions(
    ref: string,
    key: string,
  ): Array<{
    revision: number;
    author: string | null;
    changeSummary: string | null;
    createdAt: string;
    /** This revision retracted the document. */
    retracted: boolean;
  }> {
    const row = this.requireRow(ref);
    return (
      this.stmt(`SELECT revision, author, change_summary, created_at, ${retractedSql(this.db, "document_revisions")} AS retracted FROM document_revisions
           WHERE issue_id = ? AND key = ? ORDER BY revision DESC`)
        .all(row.id, key.trim().toLowerCase()) as Array<{
        revision: number;
        author: string | null;
        change_summary: string | null;
        created_at: string;
        retracted: number;
      }>
    ).map((r) => ({
      revision: r.revision,
      author: r.author,
      changeSummary: r.change_summary,
      createdAt: r.created_at,
      retracted: r.retracted === 1,
    }));
  }

  /** The documents of `ref` that are retracted now, with who, when and why. Read whatever `labs.retraction` says. */
  retractedDocuments(ref: string): RetractedDocument[] {
    return retractedDocumentsOf(this.db, this.requireRow(ref).id);
  }

  // ---------- files (typed attachments, migration 018) ----------

  /**
   * Attach a file to an issue.
   *
   * The media type is sniffed. A file over the cap is refused before any write.
   * Bytes at or under the inline limit travel in the operation when the payload
   * fits the journal cap; otherwise the metadata syncs and the bytes stay here.
   */
  attachFile(
    ref: string,
    input: { filename: string; bytes: Uint8Array; caption?: string | null; author?: string | null },
  ): AttachmentMeta {
    assertAttachable(input.bytes);
    const filename = cleanFilename(input.filename);
    const caption = input.caption?.trim() ? input.caption.trim() : null;
    if (caption !== null && caption.length > 280) {
      throw new StapleError("validation", "A caption is at most 280 characters.");
    }
    return this.journaled(() => {
      const row = this.requireTarget(ref);
      this.assertIdeaContentWrite(row);
      const now = this.journal.mutationAt();
      let byteSync: ByteSync = byteSyncFor(input.bytes.byteLength);
      const meta: AttachmentMeta = {
        id: newId(),
        issueId: row.id,
        filename,
        mediaType: sniffMediaType(input.bytes),
        size: input.bytes.byteLength,
        sha256: sha256Hex(input.bytes),
        author: input.author ?? null,
        caption,
        byteSync,
        createdAt: now,
      };
      let payload = attachmentPayload(meta, byteSync === "inline" ? input.bytes : null);
      if (byteSync === "inline" && Buffer.byteLength(JSON.stringify(payload), "utf8") > JOURNAL_MAX_OP_BYTES) {
        byteSync = "local";
        meta.byteSync = "local";
        payload = attachmentPayload(meta, null);
      }
      insertAttachment(this.db, meta, input.bytes);
      this.emitEvent({
        kind: "file_attached",
        issueId: row.id,
        actor: input.author ?? null,
        payload: { id: meta.id, filename: meta.filename, mediaType: meta.mediaType, size: meta.size, byteSync },
      });
      this.journal.record({
        entity: "attachment",
        entityId: meta.id,
        verb: "create",
        payload,
        actor: input.author ?? null,
      });
      return meta;
    });
  }

  listFiles(ref: string): AttachmentMeta[] {
    const row = this.requireRow(ref);
    return listAttachments(this.db, row.id);
  }

  /**
   * The bytes of one attachment.
   *
   * Missing bytes are a fact about sync, not a missing row: the metadata arrived
   * and the file was local-only on the device that attached it.
   */
  readFile(id: string): { meta: AttachmentMeta; bytes: Buffer } {
    const meta = readAttachment(this.db, id);
    if (!meta) throw new StapleError("not_found", `No file ${id}.`);
    const bytes = readAttachmentBytes(this.db, meta.sha256);
    if (!bytes) {
      // An `inline` file's bytes travel; they have not arrived yet (`cloud/blob-sync.ts`).
      throw new StapleError(
        "not_found",
        meta.byteSync === "inline"
          ? `File ${meta.filename} (${id}) has not been downloaded to this device yet. The next \`staple cloud sync\` fetches it.`
          : `File ${meta.filename} (${id}) has no bytes on this device. It was stored local-only and did not travel with sync.`,
        { id, byteSync: meta.byteSync, sha256: meta.sha256 },
      );
    }
    return { meta, bytes };
  }

  removeFile(id: string, actor?: string | null): AttachmentMeta {
    return this.journaled(() => {
      const meta = readAttachment(this.db, id);
      if (!meta) throw new StapleError("not_found", `No file ${id}.`);
      const owner = this.stmt("SELECT * FROM issues WHERE id = ?").get(meta.issueId) as unknown as IssueRow | undefined;
      if (owner) this.assertNotVoided(owner);
      if (owner) this.assertIdeaContentWrite(owner);
      this.stmt("DELETE FROM attachments WHERE id = ?").run(id);
      this.emitEvent({
        kind: "file_removed",
        issueId: meta.issueId,
        actor: actor ?? null,
        payload: { id, filename: meta.filename },
      });
      this.journal.record({
        entity: "attachment",
        entityId: id,
        verb: "delete",
        payload: { issueId: meta.issueId, filename: meta.filename },
        actor: actor ?? null,
      });
      return meta;
    });
  }

  /**
   * A document an agent wrote as base64 evidence, checked (`legacy-evidence.ts`).
   * Null when the document is not that shape. Reads only.
   */
  documentEvidence(
    ref: string,
    key: string,
    revision?: number,
  ): { document: { key: string; revision: number }; evidence: ParsedEvidence } | null {
    const doc = this.getDocument(ref, key, revision);
    const evidence = parseEvidenceDocument(doc.body);
    return evidence ? { document: { key: doc.key, revision: doc.revision }, evidence } : null;
  }

  /**
   * Turn a base64 evidence document into a real file on the same ticket.
   *
   * The old revision stays, so the document history still holds the bytes.
   * When that revision is the current one and the file's bytes sync, the
   * current body becomes a short note naming the file. A file too large to
   * sync its bytes leaves the document as it is, so every machine can still
   * see the evidence.
   * A document whose bytes do not match the SHA-256 or the media type it
   * claims is refused and nothing is written. Running it again is a no-op.
   */
  adoptDocumentFile(
    ref: string,
    key: string,
    opts: { revision?: number; author?: string | null } = {},
  ): { file: AttachmentMeta; created: boolean; document: { key: string; revision: number } } {
    return this.journaled(() => {
      const row = this.requireRow(ref);
      if (opts.revision === undefined) {
        const current = this.getDocument(row.id, key);
        const sha = movedFileSha(current.body);
        if (sha) {
          const existing = listAttachments(this.db, row.id).find((file) => file.sha256 === sha);
          if (existing) return { file: existing, created: false, document: { key: current.key, revision: current.revision } };
        }
      }
      const found = this.documentEvidence(row.id, key, opts.revision);
      if (!found) {
        throw new StapleError(
          "validation",
          `Document "${key}" on ${row.identifier} is not base64 evidence (no Media type and SHA-256 header with a base64 body). Nothing was written.`,
        );
      }
      const { evidence, document } = found;
      if (evidence.status !== "verified" || evidence.bytes === null) {
        throw new StapleError(
          "validation",
          `Document "${document.key}" revision ${document.revision} on ${row.identifier} was not converted: ${evidence.problem} Nothing was written.`,
          { status: evidence.status, declaredSha256: evidence.declaredSha256, sha256: evidence.sha256 },
        );
      }
      const existing = listAttachments(this.db, row.id).find((file) => file.sha256 === evidence.sha256);
      const file =
        existing ??
        this.attachFile(row.id, {
          filename: evidenceFilename(document.key, evidence.mediaType!),
          bytes: evidence.bytes,
          caption: `From document ${document.key}, revision ${document.revision}`,
          author: opts.author ?? null,
        });
      const current = this.getDocument(row.id, key);
      // A file whose bytes stay on this machine (over the inline cap) would leave
      // other machines with neither the bytes nor the document, so the body stays.
      if (current.revision === document.revision && file.byteSync === "inline") {
        const note = movedToFileNote(file.filename, file.sha256);
        if (current.body !== note) {
          this.putDocument(row.id, key, note, {
            author: opts.author ?? null,
            changeSummary: `moved to file ${file.filename}`,
          });
        }
      }
      return { file, created: existing === undefined, document };
    });
  }

  /**
   * Restore an old revision by writing its body and its instruction flag as a new one.
   *
   * The read and the write are in ONE transaction, so no write lands between them. `baseRevision`
   * is the revision the caller read, as on `putDocument`.
   *
   * The plain form, without a reason and behind no experiment. `revertDocument` is the recorded
   * one. Neither brings a retracted document back: that is `restoreDocument`, the person's.
   */
  restoreDocumentRevision(
    ref: string,
    key: string,
    revision: number,
    author?: string,
    opts: { baseRevision?: number | null } = {},
  ): { key: string; revision: number; instructions: boolean } {
    return this.journaled(() => {
      const { id, identifier } = this.requireRow(ref);
      const old = this.getDocument(id, key, revision);
      if (old.retracted) throw isRetracted(identifier, old.key);
      if (this.listDocumentRevisions(id, key).some((held) => held.revision === revision && held.retracted)) throw isRetraction(identifier, old.key, revision);
      return this.putDocument(ref, key, old.body, {
        baseRevision: opts.baseRevision,
        author: author ?? null,
        changeSummary: `restore revision ${revision}`,
        // Left out, the write would keep what the head says, and an ordinary revision would go on instructing.
        instructions: old.instructions,
      });
    });
  }

  /** Revert a document to an earlier revision, with a reason (`document-retraction.ts`). */
  revertDocument(ref: string, key: string, revision: number, opts: TakeBackOptions, actor: string | null): { key: string; revision: number; instructions: boolean; revertedTo: number } {
    return { ...this.takeBack(ref, key, opts, actor, (row, cleanKey) => revertDraft(this.db, row, cleanKey, revision, opts, actor)), revertedTo: revision };
  }

  /** Retract a document, with a reason: it reads as absent everywhere until it is restored. */
  retractDocument(ref: string, key: string, opts: TakeBackOptions, actor: string | null): { key: string; revision: number; restores: number } {
    return this.journaled(() => {
      const { key: cleanKey, revision } = this.takeBack(ref, key, opts, actor, (row, clean) => retractDraft(this.db, row, clean, opts, actor));
      // What it held is the revision under the retraction, which is never one itself.
      return { key: cleanKey, revision, restores: revision - 1 };
    });
  }

  /** Bring a retracted document back as it last read. The person's. */
  restoreDocument(ref: string, key: string, opts: TakeBackOptions, actor: string | null): { key: string; revision: number; instructions: boolean; restoredFrom: number } {
    let from = 0;
    const written = this.takeBack(ref, key, opts, actor, (row, cleanKey) => {
      const draft = restoreDraft(this.db, row, cleanKey, opts);
      from = draft.detail.from as number;
      return draft;
    });
    return { ...written, restoredFrom: from };
  }

  /**
   * Why a person could not take this document back, to `revision` or altogether (null), or null
   * when they could: what the write itself asks, for a preview. Nothing is written.
   */
  takeBackRefusal(issueId: string, key: string, revision: number | null, by: string | null): StapleError | null {
    const opts: TakeBackOptions = { reason: "preview", person: { via: "preview" } };
    // Nobody named yet: a name no revision carries, so none reads as theirs already.
    const actor = by ?? "";
    try {
      this.allowedDraft(this.requireTarget(issueId), key, actor, (row) => (revision === null ? retractDraft(this.db, row, key, opts, actor) : revertDraft(this.db, row, key, revision, opts, actor)));
      return null;
    } catch (error) {
      if (error instanceof StapleError) return error;
      throw error;
    }
  }

  /** The revision a document's rules drafted, or their refusal. Reads only. */
  private allowedDraft(row: IssueRow, key: string, actor: string | null, draft: (row: IssueRow, key: string) => RevisionDraft): RevisionDraft {
    this.assertIdeaContentWrite(row);
    this.plan().assertDocumentWrite(row.id, key, "");
    const drafted = draft(row, key);
    assertPlaced(this.db, row, key, drafted, actor);
    try {
      this.plan().assertDocumentWrite(row.id, key, drafted.body);
    } catch (error) {
      throw drafted.event === "retraction_restored" && error instanceof StapleError ? noLongerFits(row.identifier, key, error) : error;
    }
    return drafted;
  }

  /**
   * One of the three writes above: refused while the experiment is off, on a document the plan
   * writes itself and on an idea that takes no edit, then the revision its rules drafted.
   */
  private takeBack(
    ref: string,
    key: string,
    opts: TakeBackOptions,
    actor: string | null,
    draft: (row: IssueRow, key: string) => RevisionDraft,
  ): { key: string; revision: number; instructions: boolean } {
    return this.journaled(() => {
      this.assertLabFlag("retraction");
      const cleanKey = key.trim().toLowerCase();
      const row = this.requireTarget(ref);
      const { event, detail, from: _from, ...revision } = this.allowedDraft(row, cleanKey, actor, draft);
      const written = this.writeRevision(row, cleanKey, {
        ...revision,
        baseRevision: opts.baseRevision,
        author: actor,
        event: { kind: event, detail: { ...detail, ...(opts.person ? { via: opts.person.via } : {}) } },
      });
      // Text put back on a raw idea makes it more complete, as any write of it does.
      if (!revision.retracted && row.kind === IDEA_KIND) this.plan().noteDocumentWrite(row.id, cleanKey, actor);
      return written;
    });
  }

  // ---------- queries ----------

  /**
   * The ids and kinds `listIssues({})` would list, in its order, without building an
   * `Issue` per row. The queue resolver needs only the order and the kind, and building
   * every open issue to read those was most of its cost.
   */
  presentationOrder(): ReadonlyArray<{ id: string; kind: string }> {
    return this.inScope("presentationOrder", () => {
      const { sql, params } = this.issuesQuery({}, "id, kind");
      return this.stmt(sql).all(...(params as never[])) as unknown as Array<{ id: string; kind: string }>;
    });
  }

  /**
   * The graph's view of `listIssues(filters)`: the same rows in the same order, as the six
   * fields a node draws, without building an `Issue` per row.
   */
  listGraphNodes(filters: IssueFilters = {}): Array<{ id: string; identifier: string; title: string; status: string; kind: string; parentId: string | null }> {
    return this.readScope(() => {
      const { sql, params } = this.issuesQuery(filters, "id, identifier, title, status, kind, parent_id");
      return (this.db.prepare(sql).all(...(params as never[])) as Array<{ id: string; identifier: string; title: string; status: string; kind: string; parent_id: string | null }>).map(
        (row) => ({ id: row.id, identifier: row.identifier, title: row.title, status: row.status, kind: row.kind, parentId: row.parent_id }),
      );
    });
  }

  /** Status id order used by `listIssues` / `presentationOrder` (matches `statusRankSql`). */
  listOrder(): readonly string[] {
    return this.settings().listOrder;
  }

  /** Exact `ORDER BY` expression `listIssues` / `presentationOrder` uses, so fast queue paths sort identically. */
  presentationOrderBySql(alias?: string): string {
    const col = (name: string) => (alias ? `${alias}.${name}` : name);
    return `${this.statusRankSql(col("status"))}, CASE ${col("priority")} WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, ${col("created_at")}, ${col("rowid")}`;
  }

  /** SQL + params for iterating open issues in presentation order with a custom column list. */
  presentationQuery(columns: string): { sql: string; params: unknown[] } {
    return this.issuesQuery({}, columns);
  }

  private bodylessIssueColumnsCache: string | null = null;

  private bodylessIssueColumns(): string {
    if (this.bodylessIssueColumnsCache === null) {
      const cols = (this.db.prepare("PRAGMA table_info(issues)").all() as Array<{ name: string }>).map((row) =>
        row.name === "description" || row.name === "acceptance_criteria" ? `NULL AS ${row.name}` : row.name,
      );
      this.bodylessIssueColumnsCache = cols.join(", ");
    }
    return this.bodylessIssueColumnsCache;
  }

  listIssues(filters: IssueFilters = {}, options?: { omitBody?: boolean }): Issue[] {
    return this.readScope(() => {
      const { sql, params } = this.issuesQuery(filters, options?.omitBody ? this.bodylessIssueColumns() : "*");
      const rows = this.stmt(sql).all(...(params as never[])) as unknown as IssueRow[];
      if (rows.length <= 16) return rows.map(this.toIssue);
      // Labels repeat heavily across large workspaces; memoize parsed label arrays per call
      // (copying on read isn't needed for read-only list projections, but slice to keep distinct arrays).
      const labelCache = new Map<string, string[]>();
      const out = new Array<Issue>(rows.length);
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i]!;
        let labels = labelCache.get(row.labels);
        if (labels === undefined) {
          labels = row.labels === "[]" ? [] : (JSON.parse(row.labels) as string[]);
          labelCache.set(row.labels, labels);
        }
        out[i] = rowToIssueWithLabels(row, labels.length === 0 ? [] : labels.slice());
      }
      return out;
    });
  }

  /**
   * One page of listIssues. Reads limit + 1 rows so hasMore costs nothing extra
   * (no second COUNT), then trims. Ordering is the same computed rank as
   * listIssues, which is why the page is addressed by offset — see the cursor
   * note in types.ts.
   */
  listIssuesPage(filters: IssueFilters, page: { limit: number; offset: number }): {
    items: Issue[];
    hasMore: boolean;
  } {
    return this.readScope(() => {
      const { sql, params } = this.issuesQuery(filters);
      const rows = this.db
        .prepare(`${sql} LIMIT ? OFFSET ?`)
        .all(...([...params, page.limit + 1, page.offset] as never[])) as unknown as IssueRow[];
      return { items: rows.slice(0, page.limit).map(this.toIssue), hasMore: rows.length > page.limit };
    });
  }

  private issuesQuery(filters: IssueFilters = {}, columns = "*"): { sql: string; params: unknown[] } {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filters.status && filters.status.length > 0) {
      where.push(`status IN (${filters.status.map(() => "?").join(",")})`);
      params.push(...filters.status);
    } else if (!filters.includeResolved && !filters.voided) {
      where.push(`status NOT IN ${this.resolvedSql()}`);
    }
    where.push(filters.voided ? voidedSql(this.db) : visibleSql(this.db));
    if (!this.planningOn()) {
      where.push("kind <> ?");
      params.push(IDEA_KIND);
    }
    if (filters.kind && filters.kind.length > 0) {
      where.push(`kind IN (${filters.kind.map(() => "?").join(",")})`);
      params.push(...filters.kind);
    } else if (!filters.includePlan && !filters.voided) {
      // Ideas and horizons live in the Plan view; a task view lists them only when asked by kind.
      where.push(`kind NOT IN (${[...PLAN_KINDS].map(() => "?").join(",")})`);
      params.push(...PLAN_KINDS);
    }
    if (filters.excludeHorizons && this.planningOn()) {
      where.push("NOT (kind = ? AND plan_rank IS NOT NULL)");
      params.push(MILESTONE_KIND);
    }
    if (filters.assignee) {
      where.push("assignee = ?");
      params.push(filters.assignee);
    }
    if (filters.excludeAssignees && filters.excludeAssignees.length > 0) {
      where.push(`(assignee IS NULL OR assignee NOT IN (${filters.excludeAssignees.map(() => "?").join(",")}))`);
      params.push(...filters.excludeAssignees);
    }
    if (filters.parent !== undefined) {
      if (filters.parent === null) where.push("parent_id IS NULL");
      else {
        where.push("parent_id = ?");
        params.push(this.requireRow(filters.parent).id);
      }
    }
    const q = filters.q?.trim();
    if (q) {
      /**
       * And the issue an identifier used to name here, when `q` is exactly one: a number an
       * issue was renumbered off, or a stand-in it held (`identifier-moves.ts`). Searching
       * for the identifier somebody wrote down finds the issue it meant, beside whichever
       * issue holds that number now.
       */
      where.push(`(${textMatchSql(standingSql(this.db))} OR id = ?)`);
      // `%`, `_` and `\` in the text are literal: a search for `100%` is not a wildcard.
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const match = Array<string>(TEXT_MATCH_PARAMS).fill(like);
      params.push(...match, formerHolderOf(this.db, q.toUpperCase()));
    }
    /**
     * The status rank is GENERATED from the workspace's configuration (STA-140)
     * rather than written out, which is what makes "reorder the statuses and the
     * list reorders" true. For the seeded statuses it produces exactly the
     * hardcoded `CASE` it replaced, with the gated band (STA-143) slotted where
     * `LIST_CATEGORY_ORDER` puts it — beside `blocked`, above the workable band.
     * That is the same judgement `blocked` has always had: work that needs
     * somebody's attention ranks above work that is merely waiting to be picked
     * up, and a parked parent is the most attention-needing row on the list.
     */
    const sql = `SELECT ${columns} FROM issues ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY
        ${this.statusRankSql()},
        CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
        created_at,
        rowid`;
    // rowid breaks created_at ties in insertion order. Without it two issues
    // written in the same millisecond order arbitrarily, which offset paging
    // turns into a skipped or duplicated row.
    return { sql, params };
  }

  /**
   * Agent inbox: ready work in pickup order (in_progress -> in_review -> todo
   * -> backlog), dependency-aware — an issue with unresolved blockers is not
   * ready even if its status says todo. Blocked work and gate-held work are
   * listed separately.
   *
   * ## Three buckets, and what each one MEANS to an agent
   *
   *  - `ready`   — take one of these.
   *  - `queued`  — real, unclaimed work that a HUMAN has to release. Checkout is
   *                refused (`gated`), and no amount of waiting or retrying moves
   *                it: the queue drains when a person approves.
   *  - `blocked` — waiting on other WORK (a blocker, or a manual block with a
   *                descriptor). It drains when that work lands.
   *
   * The distinction is the reason `queued` is not folded into `blocked`. Both
   * mean "not now", but they answer "who unsticks this" with different kinds of
   * answer, and an agent that cannot tell them apart either nags a human about a
   * dependency or waits patiently for a human who was never told.
   *
   * ## Why a parked parent lands in `queued` and not in `blocked`
   *
   * An `awaiting_approval` issue has no `queuedBy` — it is not standing in a
   * queue, it IS the queue — but it is gate-held work all the same, and its
   * `gate` field names the owner. Putting it in `blocked` would render it as
   * "? must act", because a parked parent has no unblock descriptor and
   * deliberately never gets one. Putting it beside the children it is holding
   * reads correctly on every surface: one QUEUED section, the gate at the top of
   * it, the work it is holding underneath.
   *
   * `ready` therefore excludes both, and that is the whole "gated is never
   * ready" rule. It is enforced by CATEGORY (STA-140): `gated` is absent from
   * `INBOX_PICKUP_CATEGORY_ORDER`, so any status an operator files under it
   * inherits the rule without a line changing here.
   */
  inbox(
    assignee?: string,
    page?: { limit: number; offset: number },
    /** `--mine`: leave out work assigned to these exact assignee strings. */
    excludeAssignees?: readonly string[],
  ): InboxBuckets {
    return this.readScope(() => this.inboxInScope(assignee, page, excludeAssignees));
  }

  private inboxInScope(
    assignee: string | undefined,
    page: { limit: number; offset: number } | undefined,
    excludeAssignees: readonly string[] | undefined,
  ): InboxBuckets {
    // Horizons are the plan's slots, not pickup work: `next` never takes one, so the inbox
    // never lists one first for an agent to start.
    const filters: IssueFilters = assignee ? { assignee, excludeHorizons: true } : { excludeHorizons: true };
    if (excludeAssignees && excludeAssignees.length > 0) filters.excludeAssignees = excludeAssignees;
    // The three buckets partition ONE window over the open issues, so the page
    // is over the scan, not over any one list.
    const { items, hasMore } = page
      ? this.listIssuesPage(filters, page)
      : { items: this.listIssues(filters), hasMore: false };
    const ids = items.map((i) => i.id);
    const blockersByIssue = this.unresolvedBlockersFor(ids);
    const { contracts, crossBlockers, speculative } = resolveGates(this);
    const queuedByIssue = this.queuedByFor(ids);
    const gatesByIssue = this.gateFor(ids);
    /**
     * READY TAKES ITS ORDER FROM THE RESOLVER AND KEEPS ITS MEMBERSHIP (R2c,
     * STA-168). The three buckets still partition open work exactly as they did;
     * what changed is that READY is printed in EFFECTIVE order rather than in
     * presentation sort, and every row carries its `position` and, when the plan
     * reaches it, its `planPosition`.
     *
     * The sort key is (plan-band rank, presentation index), which is why an
     * empty queue leaves this list byte-identical to what it was: nothing is in
     * the plan band, every rank is the same sentinel, and the stable fallback is
     * the presentation index the query already produced. "The queue is a prefix,
     * not a filter" is that sentence expressed as a comparator.
     *
     * A CONTAINER is not an effective row — the resolver never emits one — but it
     * IS in this list, so it ranks at the earliest plan-band position among its
     * descendants: a queued epic and the child that made it urgent stay together
     * instead of the parent sinking to the bottom.
     */
    // Read once and handed to the resolver, so the BLOCKED bucket and the effective order agree.
    const effective = this.queue().effectiveQueue({ actor: assignee ?? null, crossBlockers, contracts, speculative });
    const effectiveByIssue = new Map(effective.rows.map((row) => [row.issueId, row]));
    const planPositions = new Map(
      this.queue().entries({ all: true }).map((entry) => [entry.issueId, entry.planPosition]),
    );
    const NOT_IN_PLAN = Number.MAX_SAFE_INTEGER;
    const planRank = new Map<string, number>();
    let gateNodes: Map<string, GateWalkNode> | null = null;
    for (const row of effective.rows) {
      if (row.band === "unqueued") continue;
      // Lazily load the gate index only when at least one row sits in a plan band.
      gateNodes ??= this.gateWalkIndex().nodes;
      let cursor: string | null = row.issueId;
      for (let hops = 0; cursor !== null && hops < MAX_TREE_DEPTH; hops += 1) {
        const seen = planRank.get(cursor);
        // An ancestor already ranked earlier ranks its own ancestors earlier too.
        if (seen !== undefined && seen <= row.position) break;
        planRank.set(cursor, row.position);
        cursor = gateNodes.get(cursor)?.parentId ?? null;
      }
    }
    const ready: InboxEntry[] = [];
    const queued: InboxEntry[] = [];
    const blocked: InboxEntry[] = [];
    for (const issue of items) {
      // A cross-repository blocker is named beside the local ones, by its hub identifier.
      const unresolved = [
        ...(blockersByIssue.get(issue.id) ?? []),
        ...holdingCrossBlockers(crossBlockers.get(issue.identifier) ?? []).map((blocker) => blocker.identifier),
      ];
      const row = effectiveByIssue.get(issue.id) ?? null;
      const entry: InboxEntry = {
        ...issue,
        band: row?.band ?? null,
        followUp: row?.followUp ?? null,
        ridesWith: row?.ridesWith ?? null,
        unresolvedBlockers: unresolved,
        ...(!issue.checkoutAgent && contracts.has(issue.id) ? { contractHolds: contracts.get(issue.id)!.map(hold => hold.reason) } : {}),
        queuedBy: queuedByIssue.get(issue.id) ?? null,
        gate: gatesByIssue.get(issue.id) ?? null,
        position: row?.position ?? null,
        planPosition: planPositions.get(issue.id) ?? row?.planPosition ?? null,
      };
      /**
       * "Not ready" is a CATEGORY question since STA-140: `gated` and `blocked`
       * both mean an agent cannot pick this up, and an unresolved dependency
       * means it regardless of what the status says. Everything left is ready,
       * already in `inboxPickupOrder()` because `issuesQuery` sorted it there.
       *
       * Which of the two NOT-READY buckets it lands in is the STA-143 question,
       * and gate first: a queued issue with unresolved blockers is still gated,
       * and naming the gate is the more actionable of the two facts — the
       * blocker cannot even be worked until the gate opens.
       */
      const category = this.categoryOf(issue.status);
      if (entry.queuedBy || category === "gated") queued.push(entry);
      // `issue.voided` on an open row: a person has to settle it before anyone may take it.
      else if (issue.voided || row?.eligibility === "blocked" || issue.pickupHold || entry.contractHolds || category === "blocked" || unresolved.length > 0) blocked.push(entry);
      else ready.push(entry);
    }
    // Stable by construction: equal ranks fall back to the index `issuesQuery`
    // already put them in, which IS presentation sort.
    const ordered = ready
      .map((entry, index) => ({ entry, index }))
      .sort(
        (a, b) =>
          (planRank.get(a.entry.id) ?? NOT_IN_PLAN) - (planRank.get(b.entry.id) ?? NOT_IN_PLAN) ||
          a.index - b.index,
      )
      .map((row) => row.entry);
    return { ready: ordered, queued, blocked, hasMore };
  }

  /**
   * Every instruction that reaches this issue, nearest first, with its source and whether it
   * is in effect for its key (`core/instructions.ts`). With `runId`, the run's own come last.
   */
  instructions(ref: string, opts: { runId?: string | null } = {}): ResolvedInstruction[] {
    const row = this.requireRow(ref);
    return resolveInstructions(this.db, row.id, { runId: opts.runId ?? null, planning: this.planningOn() });
  }

  /**
   * Issue + everything an agent needs to act: ancestry, children, relations,
   * comments, docs. Document BODIES are opt-in (`includeDocuments`) — they are
   * the largest thing in this payload and most callers only need to know which
   * documents exist before fetching one.
   */
  context(
    ref: string,
    opts: { includeDocuments?: boolean; runId?: string | null; commentsBefore?: number; recordsBefore?: number; readers?: PeerReaders } = {},
  ): {
    issue: Issue;
    ancestors: Issue[];
    children: Issue[];
    blockedBy: Array<{ identifier: string; title: string; status: IssueStatus }>;
    blocks: Array<{ identifier: string; title: string; status: IssueStatus }>;
    /** The ticket this one was found in, when it was filed for a finding. */
    foundIn: FindingRef | null;
    /** The tickets filed for findings in this one, each a blocker or a follow-up. */
    findings: FindingRef[];
    /** The idea and breakdown row Scaffold made it from; null otherwise, and while planning is not set up. */
    scaffoldedFrom: ScaffoldedFrom | null;
    /** The ticket whose work sparked this idea; null otherwise, and while planning is not set up. */
    sparkedBy: SparkedBy | null;
    /** The ideas this ticket's work sparked, oldest first; empty while planning is not set up. */
    sparked: SparkedIdea[];
    comments: IssueComment[];
    commentPage?: { total: number; before: number };
    gateReleases?: GateRelease[];
    documents: Array<IssueDocumentMeta & { body?: string }>;
    /** Metadata only. The bytes are never part of this payload. */
    attachments: AttachmentMeta[];
    /** The instructions that reach this issue, nearest first (`instructions`). */
    instructions: ResolvedInstruction[];
    /** The newest 20 reviews, checks and findings recorded on it, oldest first; absent while there are none. */
    flowRecords?: TicketRecordsPage;
    /** A ticket's criteria with their marks, once one is marked. A milestone's are its goal's. */
    criteriaMarks?: CriteriaCheck;
  } & Partial<TicketStage> {
    const row = this.requireRow(ref);
    if (row.kind === IDEA_KIND) this.plan().assertEnabled();
    const planningVisible = this.planningOn();
    const ancestors: Issue[] = [];
    let cursor = row.parent_id;
    let hops = 0;
    while (cursor && hops < MAX_TREE_DEPTH) {
      const parent = this.stmt("SELECT * FROM issues WHERE id = ?").get(cursor) as
        | IssueRow
        | undefined;
      if (!parent) break;
      if ((planningVisible || parent.kind !== IDEA_KIND) && !this.hides(parent)) ancestors.unshift(this.toIssue(parent));
      cursor = parent.parent_id;
      hops += 1;
    }
    const children = (
      this.stmt(`SELECT * FROM issues WHERE parent_id = ? AND ${visibleSql(this.db)} ORDER BY created_at`)
        .all(row.id) as unknown as IssueRow[]
    ).filter(child => planningVisible || child.kind !== IDEA_KIND).map(this.toIssue);
    const toRef = (r: IssueRow) => ({
      identifier: r.identifier,
      title: r.title,
      status: r.status as IssueStatus,
    });
    const documents: Array<IssueDocumentMeta & { body?: string }> = this.listDocuments(row.id);
    const gateReleases = isActiveGate(row.gate_state) ? this.gateReleasesOf(row.id) : [];
    const flowRecords = ticketRecords(this.db, row.id, opts.recordsBefore);
    const pageSize = 20;
    const total = this.commentCount(row.id);
    // An exclusive, zero-based end keeps earlier pages stable as new comments arrive.
    const end = Math.min(opts.commentsBefore ?? total, total);
    const before = Math.max(0, end - pageSize);
    const comments = this.listCommentsPage(row.id, { limit: end - before, offset: before }).items;
    const issue = this.toIssue(row);
    const marks = row.kind === MILESTONE_KIND ? null : criteriaMarks(this, issue, opts.readers);
    return {
      issue,
      ...(marks ? { criteriaMarks: marks } : {}),
      ancestors,
      children,
      blockedBy: this.blockersOf(row.id).map(toRef),
      blocks: this.dependentsOf(row.id).map(toRef),
      foundIn: this.foundInOf(row),
      findings: this.findingsOf(row),
      // Plan provenance, hidden with the plan while planning is not set up: kept, unread.
      scaffoldedFrom: planningVisible ? this.flagScaffolded(scaffoldedFromOf(this.db, row), row) : null,
      sparkedBy: planningVisible ? sparkedByOf(this.db, row) : null,
      sparked: planningVisible ? sparkedIdeasOf(this.db, row.id) : [],
      comments,
      ...(gateReleases.length ? { gateReleases } : {}),
      ...(flowRecords ? { flowRecords } : {}),
      ...(before > 0 || opts.commentsBefore !== undefined ? { commentPage: { total, before } } : {}),
      ...stageBlock(this, row),
      documents: opts.includeDocuments
        ? documents.map((doc) => ({ ...doc, body: this.getDocument(row.id, doc.key).body }))
        : documents,
      attachments: listAttachments(this.db, row.id),
      instructions: resolveInstructions(this.db, row.id, { runId: opts.runId ?? null, planning: this.planningOn() }),
    };
  }

  /**
   * Nested subtree (or all roots when no ref given). With `voided`, the voided records instead,
   * nested as they were.
   */
  tree(ref?: string, options: { voided?: boolean } = {}): Array<{ issue: Issue; children: unknown[] }> {
    return this.readScope(() => this.treeInScope(ref, options.voided === true));
  }

  private treeInScope(ref: string | undefined, voided: boolean): Array<{ issue: Issue; children: unknown[] }> {
    const planningVisible = this.planningOn();
    const target = ref ? this.requireRow(ref) : null;
    if (target?.kind === IDEA_KIND) this.plan().assertEnabled();
    /**
     * One read for the whole tree, then the hierarchy in memory. It used to be one
     * `parent_id = ?` query per node, which was nearly all a tree's cost. The order
     * within a parent is still `created_at`, now with the row id breaking ties so two
     * issues created in the same millisecond keep one order.
     */
    const rows = (
      target === null
        ? this.stmt("SELECT * FROM issues ORDER BY created_at, rowid").all()
        : this.stmt(
            `WITH RECURSIVE sub(id, depth) AS (
               SELECT id, 1 FROM issues WHERE parent_id = ?
               UNION ALL
               SELECT i.id, sub.depth + 1 FROM issues i JOIN sub ON i.parent_id = sub.id WHERE sub.depth < ?
             )
             SELECT * FROM issues WHERE id IN (SELECT id FROM sub) ORDER BY created_at, rowid`,
          ).all(target.id, MAX_TREE_DEPTH)
    ) as unknown as IssueRow[];
    // A record left out of this tree does not take what sits beneath it along: work another device
    // filed under a voided ticket stands under the nearest ancestor shown, or at the top.
    const taken = new Map(rows.filter((row) => this.hides(row) === voided).map((row) => [row.id, row]));
    const parentOf = new Map(rows.map((row) => [row.id, row.parent_id]));
    const parentShown = (row: IssueRow): string | null => {
      let parent = row.parent_id;
      for (let hops = 0; parent !== null && parent !== target?.id && !taken.has(parent) && hops <= MAX_TREE_DEPTH; hops += 1) {
        parent = parentOf.get(parent) ?? null;
      }
      return parent;
    };
    const childrenOf = new Map<string, IssueRow[]>();
    for (const row of taken.values()) {
      const parent = parentShown(row);
      if (parent === null) continue;
      const siblings = childrenOf.get(parent);
      if (siblings) siblings.push(row);
      else childrenOf.set(parent, [row]);
    }
    // Plan records show only inside a subtree asked for by ref, or among the voided, and only while planning is visible.
    const shown = (row: IssueRow): boolean => !isPlanKind(row.kind) || (planningVisible && (voided || target !== null));
    const build = (parentId: string, depth: number): Array<{ issue: Issue; children: unknown[] }> => {
      if (depth > MAX_TREE_DEPTH) return [];
      return (childrenOf.get(parentId) ?? [])
        .filter(shown)
        .map((row) => ({ issue: this.toIssue(row), children: build(row.id, depth + 1) }));
    };
    if (target !== null) return [{ issue: this.toIssue(target), children: build(target.id, 1) }];
    // A sub-idea promoted before its parent is top-level work until that parent is promoted too.
    const atTop = (row: IssueRow): boolean => {
      const parent = parentShown(row);
      return parent === null || (!voided && row.kind !== IDEA_KIND && taken.get(parent)?.kind === IDEA_KIND);
    };
    return [...taken.values()]
      .filter((row) => shown(row) && atTop(row))
      .map((row) => ({ issue: this.toIssue(row), children: build(row.id, 1) }));
  }

  /** All blocks edges, for graph rendering. */
  edges(): Array<{ blocker: string; blocked: string }> {
    const rows = this.stmt(`SELECT b.identifier AS blocker, d.identifier AS blocked
         FROM relations r
         JOIN issues b ON b.id = r.blocker_id
         JOIN issues d ON d.id = r.blocked_id
         WHERE r.type = 'blocks' AND ${visibleSql(this.db, "b")} AND ${visibleSql(this.db, "d")}`)
      .all() as Array<{ blocker: string; blocked: string }>;
    return rows;
  }

  // ---------- milestones (design/milestones.md) ----------

  private milestoneStore: MilestoneStore | null = null;

  /** The milestone service over this store: dates, ordered membership, progress. Built on first use. */
  milestones(): MilestoneStore {
    return (this.milestoneStore ??= new MilestoneStore(this));
  }

  // ---------- the pickup queue (design/queue.md) ----------

  private queueStore: QueueStore | null = null;

  /** The queue service over this store: the ordered plan and its revision. Built on first use. */
  queue(): QueueStore {
    return (this.queueStore ??= new QueueStore(this));
  }

  /** Portable and legacy hard blockers, keyed by the consumer's current number. */
  crossBlockers(home: string = stapleHome()) {
    return resolveGates(this, { home }).crossBlockers;
  }

  /**
   * Record, on the waiting ticket, that its cross-repository blockers have all resolved: the
   * hook a person's attention list reads. Called by the hub's fan-out after a blocker in
   * another workspace closes; the dedup key makes a repeated fan-out for the same set a no-op.
   */
  recordCrossBlockersResolved(ref: string, blockers: ReadonlyArray<{ identifier: string; workspace: string }>, dedupKey: string): void {
    this.journaled(() => {
      const row = this.requireRow(ref);
      this.emitEvent({
        kind: "cross_blockers_resolved",
        issueId: row.id,
        payload: {
          identifier: row.identifier,
          assignee: row.assignee,
          crossBlockers: blockers.map((blocker) => ({ identifier: blocker.identifier, workspace: blocker.workspace })),
        },
        dedupKey,
      });
    });
  }

  // ---------- the plan layer (design/plan.md) ----------

  /**
   * Planning is part of every workspace; it works once the workspace is set up for it
   * (`PlanStore.upgradeRecords`, on every open and sync). Record identity alone protects ideas and
   * horizons, including during partial sync.
   */
  planningOn(): boolean {
    return this.planningInitialized();
  }

  /** Structural readiness for feature use and initialization, never record protection. */
  planningInitialized(): boolean {
    const kinds = this.settings().kinds;
    if (!kinds.some((k) => k.id === IDEA_KIND) || !kinds.some((k) => k.id === MILESTONE_KIND)) return false;
    return this.stmt("SELECT 1 AS hit FROM issues WHERE kind = ? AND plan_rank IS NOT NULL LIMIT 1").get(MILESTONE_KIND) !== undefined;
  }

  /**
   * Promote an idea in place (design/plan.md, "Idea numbers"): the same row takes the next ticket
   * number and the given kind. Everything that hangs on the row (documents, comments, files,
   * events, links, its plan fields) stays. The number travels as an `identifier` write on the
   * issue, which is a claim like a create's: two devices that promote offline settle by the log,
   * the earlier claim keeps the number and the later device renumbers its own (`claims.ts`).
   * Only the plan layer calls this, after its own rules (shaped, person, parent promoted).
   *
   * An idea whose scaffold was undone (`returnToIdea`) takes the ticket number it had, kept in
   * `plan_ticket_number`, while no issue holds it: scaffolding it again burns no number, two
   * devices that do so offline write the same one, and what was written about the epic by that
   * number still names it. A number held elsewhere since is let go, so the record never claims
   * another's. `scaffolding` says Scaffold promotes it (`scaffold_promoted`).
   */
  promoteInPlace(issueId: string, kind: string, actor: string | null, options: { scaffolding?: boolean } = {}): Issue {
    this.assertConfiguredKind(kind);
    return this.journaled(() => {
      const row = this.requireRow(issueId);
      const now = this.journal.mutationAt();
      const released = (row.scaffold_generation ?? 0) > 0 ? (row.plan_ticket_number ?? null) : null;
      const free = released !== null && this.stmt("SELECT 1 AS hit FROM issues WHERE identifier = ? OR (plan_ticket_number = ? AND id <> ?)").get(released, released, row.id) === undefined;
      const identifier = free ? released! : `${this.prefix}-${this.nextIssueNumber()}`;
      /**
       * Its idea number stays on the row (`idea-numbers.ts`), written with the move in one
       * journaled update, so every device that receives the promotion, or hydrates after it,
       * reads the same number beside the ticket's. The alias below is this device's only.
       */
      const kept = row.plan_idea_number ?? (isIdeaNumber(row.identifier) ? row.identifier : null);
      this.stmt("UPDATE issues SET identifier = ?, kind = ?, plan_idea_number = ?, scaffold_promoted = CASE WHEN ? THEN 1 ELSE scaffold_promoted END, plan_ticket_number = ?, updated_at = ? WHERE id = ?")
        .run(identifier, kind, kept, options.scaffolding ? 1 : 0, released !== null && !free ? null : (row.plan_ticket_number ?? null), now, row.id);
      recordIdentifierMove(this.db, { issueId: row.id, from: row.identifier, to: identifier, at: now });
      // The kept number travels with the update as the column it is (`cloud/row-diff.ts`).
      this.journal.record({ entity: "issue", entityId: row.id, verb: "update", payload: { identifier, kind, updatedAt: now }, actor: actor ?? null });
      this.emitEvent({ kind: "idea_promoted", issueId: row.id, actor, payload: { identifier, kind } });
      return this.toIssue(this.requireRow(row.id));
    });
  }

  /**
   * Convert a ticket into an idea in place (design/plan.md, "Converting a ticket into an idea"):
   * promotion run backwards. The same row takes the next idea number, the kind `idea` and the
   * plan columns a capture gives it (raw, at the end of the plan); everything that hangs on the row
   * (comments, documents, files, events, external links) stays. Its ticket number stays on the row
   * in `plan_ticket_number`, written with the move in one journaled update, so every device that
   * receives the conversion, or hydrates after it, resolves the old number; the alias below is
   * this device's only. A parent that is ordinary tracker work is left first, by the tracker's own
   * move, since an idea's parent must be an idea. Only the plan layer calls this, after its own
   * rules (open, unclaimed, nothing started, nothing depending on it).
   */
  convertToIdea(issueId: string, rank: number, actor: string | null): Issue {
    this.assertConfiguredKind(IDEA_KIND);
    return this.journaled(() => {
      let row = this.requireRow(issueId);
      if (row.pickup_hold) throw new StapleError("conflict", "Resolve the pickup hold before converting to an idea.");
      const parent = row.parent_id === null ? null : this.requireRow(row.parent_id);
      if (parent !== null && !isPlanKind(parent.kind) && parent.plan_maturity === null) {
        this.updateIssueResult(row.id, { parent: null }, actor, undefined, { plan: true });
        row = this.requireRow(row.id);
      }
      const now = this.journal.mutationAt();
      const identifier = nextIdeaNumber(this.db, this.prefix);
      const kept = row.identifier;
      this.stmt("UPDATE issues SET identifier = ?, kind = ?, plan_maturity = 'raw', plan_rank = ?, plan_ticket_number = ?, updated_at = ? WHERE id = ?")
        .run(identifier, IDEA_KIND, rank, kept, now, row.id);
      recordIdentifierMove(this.db, { issueId: row.id, from: kept, to: identifier, at: now });
      this.journal.record({
        entity: "issue",
        entityId: row.id,
        verb: "update",
        payload: { identifier, kind: IDEA_KIND, planMaturity: "raw", planRank: rank, planTicketNumber: kept, updatedAt: now },
        actor: actor ?? null,
      });
      this.emitEvent({ kind: "ticket_converted", issueId: row.id, actor, payload: { from: kept, identifier, kind: row.kind } });
      return this.toIssue(this.requireRow(row.id));
    });
  }

  /**
   * Undo what a scaffold made of one record (`unscaffold.ts`, which asked everything first): the
   * next scaffold is another generation, and the acceptance criteria it wrote go. `toIdea`, on a
   * record Scaffold promoted, is that promotion run backwards: the same row takes back the idea
   * number it kept, the kind `idea` and the status a captured idea has. No number is minted, and
   * the kept one stays kept: it is the record's for good, so a promotion another device makes
   * meanwhile finds it still there whichever write of the kind wins. The ticket number it gives up is kept in `plan_ticket_number`, for the next scaffold
   * (`promoteInPlace`) and so that every device resolves it, unless a conversion's number is
   * there already: that one stays, and this one is an alias on the devices that saw it move.
   * What a person decided about the plan (its horizon, dates, baseline and maturity) stays.
   */
  undoScaffold(issueId: string, input: { toIdea: boolean; clearAcceptance: boolean; event: Record<string, unknown> }, actor: string | null): Issue {
    return this.journaled(() => {
      const row = this.requireRow(issueId);
      const now = this.journal.mutationAt();
      const columns: Record<string, unknown> = { scaffold_generation: (row.scaffold_generation ?? 0) + 1, updated_at: now };
      if (input.clearAcceptance) {
        columns.acceptance_criteria = null;
        // And the marks on them: one left behind would read on the same criterion the next scaffold writes.
        this.followMarks(row, { from: parseCriteria(row.acceptance_criteria), to: [] }, actor);
      }
      const number = row.plan_idea_number ?? null;
      if (input.toIdea) {
        if (number === null) throw new StapleError("conflict", `${row.identifier} keeps no idea number to go back to.`, { identifier: row.identifier });
        const status = this.primaryStatusFor("unstarted");
        Object.assign(columns, {
          identifier: number,
          kind: IDEA_KIND,
          plan_ticket_number: row.plan_ticket_number ?? row.identifier,
          scaffold_promoted: 0,
          derived_status: null,
          started_at: null,
          completed_at: null,
          cancelled_at: null,
          blocked_transition_at: null,
          unblock_owner: null,
          unblock_action: null,
          ...(status === row.status ? {} : { status, status_version: row.status_version + 1 }),
        });
      }
      const names = Object.keys(columns);
      this.db.prepare(`UPDATE issues SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`).run(...(names.map((name) => columns[name]) as never[]), row.id);
      if (input.toIdea) recordIdentifierMove(this.db, { issueId: row.id, from: row.identifier, to: number!, at: now });
      this.journal.record({ entity: "issue", entityId: row.id, verb: "update", payload: columns, actor });
      if (typeof columns.status === "string") {
        this.emitEvent({ kind: "status_changed", issueId: row.id, actor, payload: { identifier: number, from: row.status, to: columns.status } });
      }
      this.emitEvent({ kind: "idea_unscaffolded", issueId: row.id, actor, payload: { identifier: row.identifier, generation: columns.scaffold_generation, ...input.event } });
      return this.toIssue(this.requireRow(row.id));
    });
  }

  /** A horizon: a milestone the plan ranks as a column. Its name, date, order and removal are the person's. */
  isHorizon(issueId: string): boolean {
    // Migration fixtures may predate the plan columns. Without a rank a row cannot be
    // a horizon; SELECT * keeps the identity check valid on those earlier schemas too.
    const row = this.stmt("SELECT * FROM issues WHERE id = ? AND kind = ?").get(issueId, MILESTONE_KIND) as { plan_rank?: number | null } | undefined;
    return row?.plan_rank != null;
  }

  /** Reserved idea identity is independent of feature state and structural readiness. */
  isPlanIssue(kind: string): boolean {
    return isPlanKind(kind);
  }

  /** Dependencies are tracker work: a plan neither blocks nor waits (design/plan.md, "Guards"). */
  private assertNoPlanDependency(
    kind: string,
    blockers: ReadonlyArray<{ identifier: string; kind: string; title: string }>,
    self?: { identifier: string; title: string },
  ): void {
    if (blockers.length === 0) return;
    if (isPlanKind(kind)) {
      throw planKindRefusal({ identifier: self?.identifier ?? "~", title: self?.title ?? "this one", kind }, "blocked by other work");
    }
    const plan = blockers.find((blocker) => isPlanKind(blocker.kind));
    if (plan) throw planKindRefusal(plan, "a blocker");
  }

  /** An issue as every read returns it, a promoted record's kept idea number included (`idea-numbers.ts`). */
  private readonly toIssue = (row: IssueRow): Issue => rowToIssue(row);

  /**
   * A scaffolded ticket whose idea has an idea above it that went back to exploring or was dropped
   * is flagged, never cancelled (design/plan.md, "Sub-ideas and blockers"). Derived on the read, so
   * every device that holds the plan reads the same flag and nothing is written that could
   * conflict. The plan's derivation is consulted only when a cheap walk up the tree finds a
   * candidate; a resolved ticket carries no flag.
   */
  private flagScaffolded(from: ScaffoldedFrom | null, row: IssueRow): ScaffoldedFrom | null {
    if (from === null || this.isResolvedStatus(row.status) || !unsettledAbove(this.db, from.ideaId)) return from;
    const parent = this.plan().ideaView(from.ideaId).heldBy?.parents[0];
    return parent === undefined ? from : { ...from, parentUnsettled: unsettledParentOf(this.db, parent) };
  }

  private voidStore: VoidStore | null = null;

  /** Voiding a record that should never have existed, and restoring it. Built on first use. */
  voids(): VoidStore {
    return (this.voidStore ??= new VoidStore(this, {
      target: (ref) => this.requireTarget(ref, { voided: true }).id,
      blockersMoved: (blockedId, finding, actor) => this.blockersMoved(blockedId, finding, actor),
      assertNoCycle: (blockedId, blockerId) => this.assertNoCycle(blockedId, [blockerId]),
      childLeft: (parentId, trigger, actor) => this.childLeft(parentId, trigger, actor),
      rederive: (ids, trigger, actor) => this.deriveHolders(ids, trigger, actor, new Set(ids), { mayCloseStart: true }),
    }));
  }

  /**
   * After edges into `blockedId` were written or removed one by one: its whole set travels as one
   * operation and one event, as {@link setBlockedBy} says it, and it is woken or released if that
   * left it with nothing to wait for. `finding`: one of the blockers that moved was a finding.
   */
  private blockersMoved(blockedId: string, finding: boolean, actor: string | null): void {
    this.emitBlockerSet(blockedId, actor);
    const edges = blockerFacts(this.db, blockedId);
    // The stored set, whatever a reader shows of it: a receiver replaces its own with this one.
    const blockedBy = Object.keys(edges);
    this.journal.record({ entity: "relation", entityId: blockedId, verb: "update", payload: { blockedBy, edges }, actor });
    const row = this.requireRow(blockedId);
    if (row.voided_at) return;
    // Losing its last open finding can release a container that is otherwise complete.
    if (finding && (row.kind === "epic" || row.kind === MILESTONE_KIND)) {
      this.deriveHolders([blockedId], row.identifier, actor, new Set([blockedId]), { mayCloseStart: true });
    }
    this.maybeEmitBlockersResolved(row);
  }

  /** Undoing a scaffold: its tasks voided, its epic an idea again (`unscaffold.ts`). Built on first use. */
  unscaffolds(): UnscaffoldStore {
    return (this.unscaffoldStore ??= new UnscaffoldStore(this));
  }

  private unscaffoldStore: UnscaffoldStore | null = null;

  /** Taking back everything one actor wrote in a time window, in one write (`actor-retraction.ts`). Built on first use. */
  actorRetractions(): ActorRetractionStore {
    return (this.actorRetractionStore ??= new ActorRetractionStore(this));
  }

  private actorRetractionStore: ActorRetractionStore | null = null;

  /**
   * A child left this parent, moved away or voided. A milestone a child leaves reports and never
   * closes, as a membership edit (`rederiveMilestones`). A parent left with no children at all goes
   * back to the start of the band when it holds a status derivation gave it (`childless`); a status
   * a person set stays.
   */
  private childLeft(parentId: string, trigger: string, actor: string | null): void {
    const parent = this.requireRow(parentId);
    this.wakeIfChildrenComplete(parent.id);
    this.deriveHolders([parent.id], trigger, actor, new Set([parent.id]), {
      mayCloseStart: parent.kind !== MILESTONE_KIND,
      childless: true,
    });
  }

  private planStore: PlanStore | null = null;

  /** Ideas, horizons and the links from ideas to work. Built on first use. */
  plan(): PlanStore {
    return (this.planStore ??= new PlanStore(this));
  }

  // ---------- autopilot runs (migration 015) ----------

  private runStore: RunStore | null = null;

  /** The run service over this store: runs, their tickets and the stop rules. Built on first use. */
  runs(): RunStore {
    return (this.runStore ??= new RunStore(this));
  }

  // ---------- projects (migration 009) ----------

  private projectStore: ProjectStore | null = null;

  /** The project service over this store: the named containers issues file under. Built on first use. */
  projects(): ProjectStore {
    return (this.projectStore ??= new ProjectStore(this));
  }
}
