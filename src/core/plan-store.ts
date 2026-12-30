/**
 * The plan layer in the store: the database half of `design/plan.md`.
 *
 * A plan record is an issue with a maturity: an idea (kind `idea`, a draft identifier, no ticket
 * number) or an idea the person promoted in place into an epic (a real number, the same row). A
 * horizon is a milestone with a plan rank. This service owns the plan columns migration 020
 * added to `issues`, the links in `plan_links` and the derived membership in `plan_members`;
 * title, description, parent, documents, comments, files and sync are the issue's own. Every
 * write runs inside the store's journaled scope, so the plan columns travel as fields of the
 * `issue` entity and links as fields of the idea's `milestone` entity.
 *
 * Three rules shape every write:
 *
 *  - The lifecycle decides what a record's state offers (`plan-lifecycle.ts`). Every write is
 *    one of its actions and is refused, naming the state and what it offers, when the state
 *    does not offer it. That check comes first, so the refusal says why for anyone.
 *  - Steering is the person's. Maturity, horizon assignment, horizon definitions and dates,
 *    planned dates, order and the baseline need a `PersonDecision`; a write without one is an
 *    agent's and is refused with `steeringRefusal`. Agents capture raw ideas, edit titles and
 *    briefs, add and resolve questions, add decisions, adopt and unlink work, and promote a
 *    shaped idea (the only state that offers promotion).
 *  - Derived facts are never stored: stage beyond maturity, progress, actual dates, forecast,
 *    lateness and a horizon's members are read or rebuilt from the work every time.
 */
import { horizonInstructionRoots, instructionMoves, trackInstructionMoves } from "./instructions.js";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { insertEvent } from "./event-log.js";
import { moveIdentifier } from "./identifier-moves.js";
import { isIdeaNumber, nextIdeaNumber } from "./idea-numbers.js";
import { newId } from "./ids.js";
import { SCAFFOLD_ORIGIN_KIND, SPARKED_ORIGIN_KIND, scaffoldOriginId, scaffoldScope, scaffoldTaskId, sparkedByOf, sparkedIdeasOf, sparkedOriginId, type SparkedBy, type SparkedIdea } from "./plan-provenance.js";
import { MILESTONE_KIND, MILESTONE_MEMBERSHIP, rankBetween, renumberedRanks } from "./milestones.js";
import {
  DEFAULT_HORIZONS,
  defaultHorizonId,
  DELIVERED_NOTE_KEY,
  MATURITY_READ,
  SHAPE_PROPOSAL_KEY,
  CLASSIFY_KEY,
  IMPORT_SOURCE_KEY,
  aKind,
  IDEA_KIND,
  PLAN_KINDS_MISSING_MESSAGE,
  PROMOTED_KIND,
  assertPlanWindow,
  deriveStage,
  displayRef,
  forecastEnd,
  isDelivered,
  isDraftIdentifier,
  isLate,
  isNotStarted,
  isPlanKind,
  parseDeliveredOn,
  parseMaturity,
  parsePlanDate,
  readMaturity,
  steeringRefusal,
  utcDay,
  addDays,
  type ActualWindow,
  type Maturity,
  type Stage,
  type SteeringWrite,
} from "./plan.js";
import {
  HORIZON_ACTIONS,
  IDEA_ACTIONS,
  archiveHeldBack,
  assertHorizonAction,
  horizonOffered,
  assertIdeaAction,
  horizonState,
  ideaOffered,
  ideaState,
  isRunMode,
  RUN_MODE_IDS,
  RUN_MODES,
  type RunMode,
  maturityAction,
  type HorizonAction,
  type HorizonState,
  type IdeaAction,
  type IdeaState,
  type OfferedAction,
} from "./plan-lifecycle.js";
import { createHash, randomUUID } from "node:crypto";
import { readStoredRepositoryId } from "./repo-identity.js";
import { readLocalLease } from "./cloud/lease-store.js";
import { allPlanLinks, planLinkField, planLinkPurposeOf, planLinkValue, planLinksOf, writePlanLink, type PlanLinkPurpose, type PlanLinkValue } from "./plan-links.js";
import { allPlanBlockers, planBlockerField, writePlanBlocker } from "./plan-blockers.js";
import { planRowsByRecord, planRowField, planRowsOf, planRowValue, writePlanRow, type PlanRowValue } from "./plan-rows.js";
import {
  BREAKDOWN_KEY,
  DOCUMENT_SECTIONS,
  LIST_KEYS,
  SECTION_KEYS,
  assertListBody,
  checkPlanPatch,
  completeness,
  dependencyOrder,
  emptySections,
  estimateProblem,
  estimateSeconds,
  gateSentence,
  normalizeRow,
  planWarnings,
  readSection,
  renderSection,
  dependencyResolver,
  shapedGate,
  type BreakdownRow,
  type BreakdownRowInput,
  type PlanPatch,
  type PlanSections,
} from "./plan-sections.js";
import { LISTED_HORIZON, SCHEDULED_ON_HORIZON, rebuildPlanMembers } from "./plan-members.js";
import { readImportFile } from "./plan-import.js";
import { DISCOVERY_LIMITS, discoverPlanFiles, planHashOf, type DiscoveredPlan, type DiscoveryLimits } from "./plan-discovery.js";
import { discoveryPaths, normalizeDiscoveryPath } from "./plan-discovery-paths.js";
import { cleanFilename } from "./attachments.js";
import { classifyStep, heldBySubIdeas, orderPlanSteps, planStepOf, type PlanStep, type PlanStepInput } from "./plan-steps.js";
import { holdsHorizon, horizonAccounting, isUmbrella, ownUnits, unitPercent, unitProgress, units, type HorizonAccounting, type OwnUnits, type RecordCounts, type RecordSize, type ScheduledRecord, type Units } from "./plan-accounting.js";
import type { MilestoneProgress } from "./milestones.js";
import type { CreateIssueInput, WorkspaceStore } from "./store.js";
import { standingSql, visibleSql, voidedSql } from "./visibility.js";
import { RESOLVED_CATEGORIES, StapleError, type PersonDecision, type StatusCategory, type VoidMark } from "./types.js";

/** Who is writing. A `person` is the distinction; without one the write is an agent's. */
/** The setting that says where discovery looks. */
export const DISCOVERY_PATHS_SETTING = "plan.discoveryPaths";

/** What a discovered plan file is to the tracker. */
export type PlanFileState = "new" | "imported" | "changed" | "ignored";

interface ImportSource {
  path: string;
  hash: string;
  idea: { id: string; number: string | null; identifier: string | null; title: string };
}

/** One plan file the workspace holds, and what it is to the tracker. */
export interface PlanFileView extends DiscoveredPlan {
  state: PlanFileState;
  /** The idea it was imported as: the unchanged import, else the latest from its path, else one with its content; null when none. */
  idea: ImportSource["idea"] | null;
  /** Whether an idea came from this path and the file has changed since (an ignored file can be both). */
  changedSinceImport: boolean;
  /** Other ideas imported from the same file as it stands, such as two devices importing it offline. */
  alsoImportedAs: Array<ImportSource["idea"]>;
}

/** The Plan files tray: where discovery looks, what it found, and how many of each state. */
export interface PlanFilesView {
  paths: string[];
  files: PlanFileView[];
  truncated: boolean;
  counts: Record<PlanFileState, number>;
  /** Why there is nothing to look in (a workspace outside a repository), or null. */
  unavailable: string | null;
}

export interface PlanWriteOptions {
  person?: PersonDecision | null;
}

interface ScheduleOptions extends PlanWriteOptions {
  reportPlacements?: boolean;
}

export interface ScheduleReport {
  stayedOnMilestone?: Array<{ identifier: string; title: string; milestoneIdentifier: string; milestoneTitle: string }>;
}

type HorizonFields = Pick<CreateIssueInput, "description" | "acceptanceCriteria" | "priority" | "parent" | "labels" |
  "paths" | "blockedBy" | "project" | "estimatedSeconds" | "foundIn" | "blocks">;

/** What the plan holds of one record (`PlanStore.holdingsOf`): part of what a void keeps. */
export interface PlanHoldings {
  /** The horizon it is on, by id. */
  horizon?: string;
  /** Links with it at either end, of either purpose. */
  links?: Array<{ idea: string; issue: string; value: PlanLinkValue }>;
  /** Idea blockers with it at either end: `idea` waits on `blocker`. */
  blockers?: Array<{ idea: string; blocker: string }>;
}

export interface HorizonView {
  id: string;
  /** The milestone's ticket number: a horizon is real work, so it has one. */
  identifier: string;
  name: string;
  /** YYYY-MM-DD, or null for an undated named horizon (the milestone's target date). */
  date: string | null;
  rank: number;
  /** The milestone's own status, derived from its members like any milestone's. */
  status: string;
  /** Its milestone is done: every member landed and nothing on its plan holds it (`heldByPlan`). */
  shipped: boolean;
  /** Members it holds, put there or derived from its plan records. */
  memberCount: number;
  /** Unified Roadmap only. Direct members outside this section's feature rows. */
  otherWorkCount?: number;
  openOtherWorkCount?: number;
  ideaCount: number;
  /** Plan records on it whose work is past its line. */
  lateCount: number;
  /** Plan records on it with nothing started whose planned start has passed. */
  notStartedCount: number;
  /** Plan records on it whose work has all landed. */
  shippedCount: number;
  /**
   * Its work items (design/plan.md, "Accounting"): the ticket leaves under its members, done and
   * open, and the breakdown rows of the ideas it carries that have no tickets yet, planned.
   */
  units: Units;
  /** Ideas it carries with nothing to count yet: no work, no rows, no sub-ideas. */
  unsizedCount: number;
  /** The non-dropped leaf records it carries by state, and the parents among its records. */
  records: RecordCounts;
  /** Done units over all its units, 0..1; null while it has none. */
  progress: number | null;
  /** `progress` as every surface prints it: whole percent, rounded down; null while it has none. */
  percent: number | null;
  /** All its units are done and nothing on its plan holds it: what derives its milestone done. */
  complete: boolean;
  /** How far agents take it when they pick its work up; null until the person sets it. */
  runMode: RunMode | null;
  /** Its goal: the milestone's acceptance criteria, set by the person. */
  goal: string[];
  /** Its close waits for the person's approval (a goal run gated it, or a person did). */
  awaitingApproval: boolean;
  late: boolean;
  /** Its lifecycle state, and the actions that state offers (`plan-lifecycle.ts`). */
  state: HorizonState;
  actions: OfferedAction[];
  /** What its planned work still needs, in plan order (`plan-steps.ts`); [] when nothing does. */
  planSteps: PlanStep[];
  /** How many of those steps wait on the person (`who` is person): the "Needs you" its header prints. */
  needsYou: number;
  /** Members it holds that are not resolved: what makes it active. */
  openWork: number;
  /** Records it carries that keep it from shipping (`holdOf`). */
  held: number;
  /** It sits in the queue. */
  queued: boolean;
  /** The person archived it (migration 041). Stored; derivation never writes it. */
  archived: boolean;
  /** Archived and finished with: no open work, no hold, no approval waiting, not queued. Drawn in History and offered as no move target. */
  effectivelyArchived: boolean;
  /** Archived, and work or a hold came back to it since (a member reopened, a record scheduled offline): drawn on the Roadmap again until the person restores or re-archives it. */
  reopened: boolean;
  /** When its milestone closed, while it is shipped; null otherwise. */
  shippedAt: string | null;
}

/**
 * The records a horizon's tree draws (design/plan.md, "Presentation"): every non-dropped record it
 * carries, the ancestors of those (a sub-idea's parent names its group), and each carried record's
 * non-dropped sub-records wherever they are (shown dimmed, with where). In plan order.
 */
export function horizonTreeRecords(ideas: readonly IdeaView[], horizonId: string): IdeaView[] {
  const byId = new Map(ideas.map((idea) => [idea.id, idea]));
  const live = (idea: IdeaView) => idea.stage !== "dropped";
  const carried = ideas.filter((idea) => idea.carriedBy === horizonId && live(idea));
  const wanted = new Set(carried.map((idea) => idea.id));
  for (const idea of carried) {
    for (let parent = idea.parentId === null ? undefined : byId.get(idea.parentId); parent && !wanted.has(parent.id); parent = parent.parentId === null ? undefined : byId.get(parent.parentId)) wanted.add(parent.id);
    for (const child of idea.childIds) if (byId.has(child) && live(byId.get(child)!)) wanted.add(child);
  }
  return ideas.filter((idea) => wanted.has(idea.id));
}

/** The horizon a task's work belongs to, as the task list shows it. */
export interface RowHorizon {
  id: string;
  identifier: string;
  name: string;
  date: string | null;
  rank: number;
}

/**
 * A plain epic's horizon: an epic created directly, with no plan record behind it, scheduled on a
 * horizon by a person (`PlanStore.scheduleEpic`). `horizon` is the one it is scheduled on, null
 * when it is on none.
 */
export interface EpicHorizonView {
  id: string;
  identifier: string;
  title: string;
  horizon: { id: string; identifier: string; name: string; date: string | null } | null;
}

export interface PlanWindow {
  start: string | null;
  target: string | null;
}

export interface IdeaView extends FeatureActivity {
  id: string;
  /** The ticket number once promoted; null while it is an idea, which has none to show. */
  identifier: string | null;
  /**
   * Its permanent idea number, `I-<PREFIX>-<n>` (`idea-numbers.ts`), before and after promotion.
   * Null only on a record an earlier build left unnumbered, until this build numbers it.
   */
  number: string | null;
  /** Promoted in place: this record is now an epic in the tracker. */
  promoted: boolean;
  /** There is a scaffold of it to undo (`scaffoldScope`), as `unscaffold.ts` decides it too. */
  scaffolded: boolean;
  /** Its kind: `idea`, or the kind it was promoted to. */
  kind: string;
  title: string;
  description: string | null;
  /** The brief's first written line, for a card to show; null while it has none. The detail carries the whole brief. */
  briefLine: string | null;
  maturity: Maturity;
  stage: Stage;
  parentId: string | null;
  horizonId: string | null;
  planned: PlanWindow;
  /** The window kept when it was started; null before it is started or when it had no window. */
  baseline: PlanWindow | null;
  rank: number;
  /** The issues this record itself links for delivery, by id; some may be missing (see `missingLinks`). */
  links: string[];
  /**
   * The issues it links as exploration (research, a proof of concept), by id: listed on their
   * own, and nothing it is measured by. They do not start it, count toward its progress or dates,
   * or join its horizon. Some may be missing, as links may.
   */
  explorations: string[];
  /** Own links whose issue this device no longer holds (a rewind, say): shown as missing, still unlinkable. */
  missingLinks: string[];
  /** Work it stands for, rolled up from sub-ideas: itself once promoted, and every link. */
  linkCount: number;
  resolvedLinks: number;
  /**
   * Its rollup's work items: the ticket leaves of that work, done and open, and the breakdown rows
   * of itself and every non-dropped sub-record that has no work yet, planned.
   */
  units: Units;
  /** Its own size is unknown: no work, no breakdown rows and no live sub-records. */
  unsized: boolean;
  /**
   * Its own work items, without its sub-records': its own tickets' leaves, else none for an
   * umbrella, else its breakdown rows as planned (`ownUnits`). What a leaf's row in the tree draws.
   */
  own: Units;
  /** An umbrella: no own work, over live sub-records that carry its size. */
  umbrella: boolean;
  /** The horizon that carries it: the one it is scheduled on, else its nearest scheduled ancestor's; null for none. */
  carriedBy: string | null;
  /** Done units over its rollup's units, 0..1; null before any of that work is started. */
  progress: number | null;
  /** `progress` as every surface prints it: whole percent, rounded down; null with it. */
  percent: number | null;
  actual: ActualWindow;
  /** Its work landed, or is forecast to land, past the planned end or the horizon line. */
  late: boolean;
  /** Nothing started yet and the planned start has passed. */
  notStarted: boolean;
  /**
   * The person's mark that it was delivered outside the tracker: the day, which is its actual
   * end, and the note kept with it (the `delivered-note` document). A marked record reads shipped
   * with no ticket. Null while it is not marked.
   */
  delivered: { on: string; note: string | null } | null;
  childIds: string[];
  /** Questions not yet resolved, from the `questions` document. */
  openQuestions: number;
  /**
   * A shaped record whose plan no longer passes the shaped gate (it was edited since): what it
   * lacks. Its maturity stays; Scaffold and Promote are held back until the plan passes again.
   * Empty otherwise.
   */
  planIncomplete: string[];
  /** How much of its plan is written: the starred sections and all ten. */
  completeness: { starred: number; starredTotal: number; filled: number; total: number };
  /**
   * The records it waits on, by id: the ones it is blocked by (`blockedBy`), then those its
   * dependencies and outside depends-on cells name.
   */
  dependsOn: string[];
  /**
   * The plan records it is blocked by, by id: its structured edges (`staple idea block`,
   * update_idea's add_blockers), in the order of their ids. One its ancestors or descendants hold
   * is kept but holds nothing.
   */
  blockedBy: string[];
  /**
   * What holds its Scaffold and Promote back, or null when nothing does: the ideas above it that
   * are not shaped (still raw or exploring, or dropped), nearest first, and the records it or an
   * idea above it is blocked by that have neither shipped nor been dropped. A shaped record held
   * reads `shaped · waiting on parent` (or on its blockers). On a record already promoted it is
   * the flag that an idea above it went back to exploring or was dropped since: its tickets stay.
   */
  heldBy: IdeaHold | null;
  /** Its lifecycle state, and the actions that state offers (`plan-lifecycle.ts`). */
  state: IdeaState;
  actions: OfferedAction[];
  /**
   * An agent's standing proposal that it is ready to be marked shaped (`propose_shape`): shown
   * under Needs you while the record can still be marked shaped, accepted by the person with Mark
   * shaped. Null otherwise.
   */
  shapeProposal: ShapeProposal | null;
  /** What it needs next from planning, while a horizon carries it (`plan-steps.ts`); else null. */
  nextStep: PlanStep | null;
  createdAt: string;
  updatedAt: string;
  /**
   * Present on a voided record: who voided it, when, why, and the id of the record it went with.
   * No plan read lists one unless it asks for them (`view`, `voided`) or names it by its ref. Its
   * state is what it was, and it offers nothing: a person restores it. Present too on one that is
   * open all the same, which another device was working on: that one is listed (`visibility.ts`).
   */
  voided?: VoidMark;
}

/** What holds a record back from being built (`IdeaView.heldBy`). */
export interface IdeaHold {
  parents: Array<{ id: string; title: string; maturity: Maturity }>;
  blockers: Array<{ id: string; title: string; state: IdeaState }>;
}

/** A hold in a few words: `waiting on parent`, `waiting on parents`, `waiting on blockers`. */
export function holdLabel(hold: IdeaHold): string {
  if (hold.parents.length > 0) return hold.parents.length === 1 ? "waiting on parent" : "waiting on parents";
  return hold.blockers.length === 1 ? "waiting on blocker" : "waiting on blockers";
}

/** A hold as a sentence's object: `parent "SSO" (exploring)`, `"Audit log" (shaped)`. */
export function holdWords(hold: IdeaHold): string {
  const parents = hold.parents.map((parent) => `"${parent.title}" (${parent.maturity})`);
  const blockers = hold.blockers.map((blocker) => `"${blocker.title}" (${blocker.state})`);
  return [
    ...(parents.length > 0 ? [`${parents.length === 1 ? "parent" : "parents"} ${parents.join(", ")}`] : []),
    ...(blockers.length > 0 ? [`${blockers.length === 1 ? "blocker" : "blockers"} ${blockers.join(", ")}`] : []),
  ].join(" and ");
}

/** A record's size and its own units: what a horizon's accounting and its hold read. */
interface RecordSizeView {
  size: RecordSize;
  own: OwnUnits;
}

/**
 * A record's own facts, derived once: its own work, maturity, horizon and stage. The one stage
 * derivation the record's view, its size and a horizon's hold all read, so a link whose issue
 * this device lacks is treated the same way by each (`deriveStage`'s missing links).
 */
interface RecordFacts {
  promoted: boolean;
  /** Voided, and reads as it: it counts as a dropped one does. */
  voided: boolean;
  ownLinks: string[];
  ownWork: string[];
  ownPresent: string[];
  own: ReturnType<PlanStore["measure"]>;
  maturity: Maturity;
  /** The listed horizon it is scheduled on, or null. */
  horizonId: string | null;
  stage: Stage;
  state: IdeaState;
}

/**
 * The plan's facts, derived once per state of the database from a constant number of reads:
 * the records, the horizons, the work, every link and every breakdown row count. The records'
 * views, each horizon's accounting and each horizon's hold are read from it.
 */
interface PlanFacts {
  rows: PlanRow[];
  byId: Map<string, PlanRow>;
  childIds: Map<string, string[]>;
  horizons: HorizonRow[];
  activity?: Map<string, { members: Map<string, boolean>; openWork: number }>;
  horizonDates: Map<string, string | null>;
  work: ReturnType<PlanStore["work"]>;
  links: Map<string, string[]>;
  /** Each record's exploration links, read in the same pass: shown, never measured. */
  explorations: Map<string, string[]>;
  /** Each record's structured blockers, by blocked record, read in one statement (`plan-blockers.ts`). */
  blockers: Map<string, string[]>;
  /** What holds each record back (`IdeaView.heldBy`); absent when nothing does. */
  held: Map<string, IdeaHold>;
  /**
   * Each record's standing proposal to be marked shaped (`shape-proposal`), read in one statement
   * on the first view that asks: a pull that re-derives only the horizons never reads it.
   */
  proposals: () => Map<string, ShapeProposal>;
  /**
   * Each record imported from a file that waits to be classified (`classify`): the file's name, by
   * record id, read in one statement on the first view that asks.
   */
  classifications: () => Map<string, string>;
  /** Every record's breakdown rows, read once in {@link buildPlanFacts}. */
  breakdowns: Map<string, BreakdownRow[]>;
  /**
   * Every plan record's standing plan documents (sections, brief, questions, decisions, delivered
   * note, proposal, classify), read in one statement on first use and shared by `stepInputsOf` and
   * `buildIdeaViews`.
   */
  planDocs: () => Map<string, Map<string, string>>;
  /** Every plan record's parsed sections, derived once on first use and shared by `stepInputsOf` and `buildIdeaViews`. */
  sections: () => Map<string, PlanSections>;
  /** The workspace's status categories, read once for the build. */
  categoryOf: (status: string) => StatusCategory | null;
  records: Map<string, RecordFacts>;
  sizes: Map<string, RecordSizeView>;
  /** Each horizon's carried records: those scheduled on it, and their descendants scheduled on none. */
  carried: Map<string, ScheduledRecord[]>;
  /** The horizon carrying each carried record, by record id. */
  carrier: Map<string, string>;
  /** What each carried record's plan step reads, all but the day (`plan-steps.ts`). */
  stepInputs: Map<string, Omit<PlanStepInput, "today">>;
  /** The carried records' steps on the day they were last derived for. */
  steps: { today: string; byRecord: Map<string, PlanStep> } | null;
  /** Each horizon's accounting, filled on first read in this state (its tickets cost a read). */
  accounting: Map<string, HorizonAccounting>;
  /** The plain epics as features, derived on the first read that asks in this state on this day (`plainEpics`): whether one is moving reads the day. */
  plainEpics: { today: string; list: PlainEpicFeature[] } | null;
}

export type RoadmapMilestone = Pick<HorizonView, "rank" | "archived" | "reopened" | "ideaCount"> & {
  /** Non-dropped records carried on the roadmap, including sub-ideas, plus its plain epics. */
  featureCount: number;
  queueDisabledReason?: string;
};

export interface PlanView {
  enabled: boolean;
  today: string;
  horizons: HorizonView[];
  ideas: IdeaView[];
}

/**
 * A plain epic's state, derived and never stored: `shipped` once done, `dropped` once cancelled,
 * and while open `started` once work under it has begun (`plainEpicStateOf`), else `not_started`.
 */
export type PlainEpicState = "not_started" | "started" | "shipped" | "dropped";

/** One ref a batch write refused, and why: the refusal it would have answered alone. */
export interface BatchRefusal {
  ref: string;
  message: string;
}

/** What a batch write did: the ids it wrote, in order, the ids it left as they were (already there), and the refs it refused. */
export interface BatchResult {
  done: string[];
  unchanged: string[];
  refused: BatchRefusal[];
}

/** The ticket a feature's work is moving on: its number, who holds or is assigned it, and its status. */
export interface ActiveWork {
  ref: string;
  agent: string | null;
  status: string;
}

/**
 * Where a feature's work stands right now, read from its tickets (a plan record's rolled-up work,
 * or a plain epic and everything beneath it). Derived on every read and written nowhere.
 */
export interface FeatureActivity {
  /** An open ticket under it is in progress, in review or awaiting approval, or checked out: work is being done now. Never an edit alone. */
  underway: boolean;
  /** The ticket that makes it underway (checked out first, then the most recently changed); null while it is not. */
  activeWork: ActiveWork | null;
  /** The rail's sense of moving: underway, or anything under it changed in the last `RAIL_ACTIVITY_DAYS` days. */
  moving: boolean;
  /** The newest change to it or anything beneath it. */
  lastActivityAt: string;
}

/**
 * A plain epic as a feature (design/plan.md): an epic created directly, with no plan record behind
 * it (`plan: null`). Nothing is stored for it beyond the epic: its state is derived from the epic
 * and the work under it. It has no plan to be raw, exploring or shaped in, so while open it is
 * `not_started` until work under it begins and `started` after; `shipped` once done and `dropped`
 * once cancelled. An epic that is part of a plan record's work (beneath a promoted epic, or linked
 * by a record) is that record's work and is not one. Listed by `/api/plan` while the unified
 * workflow is on.
 */
export interface PlainEpicFeature {
  id: string;
  identifier: string;
  title: string;
  kind: string;
  status: string;
  /** It has no plan record; the field a feature list tells plain epics from plan records by. */
  plan: null;
  /** Derived, never stored (`PlainEpicState`): `not_started` or `started` while open, `shipped` once done, `dropped` once cancelled. */
  state: PlainEpicState;
  /** The plain epic it sits under, when it is a sub-feature; null at the top. */
  parentId: string | null;
  /** The horizon it is on: one a person scheduled it on, else its own or its nearest ancestor's horizon membership, past any plain milestone; null for none. */
  horizonId: string | null;
  /** Its ticket leaves, done and not cancelled, as a linked issue measures them. */
  leaves: number;
  doneLeaves: number;
  /** Done leaves over leaves, 0..1; 1 once resolved with no leaves left to count. */
  progress: number;
  /** `progress` as every surface prints it: whole percent, rounded down. */
  percent: number;
  /** The first day its work started and, once all of it is resolved, the last day it finished. */
  actual: { start: string | null; end: string | null };
  /** The newest change to it or anything beneath it. */
  lastActivityAt: string;
  createdAt: string;
  updatedAt: string;
  /** Present on one voided on another device while it was worked on here: listed all the same, and nothing may be written to it. */
  voided?: VoidMark;
  /** Is work under it being done now, by whom, and when it last changed (`FeatureActivity`). */
  underway: boolean;
  activeWork: ActiveWork | null;
  moving: boolean;
  /** What may be done with it from a feature list: Schedule on a horizon (the person's), held back with the reason once it is finished. */
  actions: OfferedAction[];
  /** The plain milestone it is in (by hand, itself or the nearest ancestor), apart from any horizon; null for none. */
  milestone: { id: string; identifier: string; title: string } | null;
  /** Linked to an idea only as research or a proof of concept (itself or an epic above it): no delivery of its own to schedule. */
  researchOnly: boolean;
}

/** A voided plain epic, as `PlanStore.voidedEpics` lists it: it stands nowhere, so it has no state or progress to say. */
export interface VoidedEpic {
  id: string;
  identifier: string;
  title: string;
  voided: VoidMark;
}

/**
 * A started feature as the rail lists it: a started plan record or a started plain epic whose work
 * is moving, that no such feature holds (`allStartedFeatures`).
 */
export interface StartedFeature {
  id: string;
  /** Its ticket number; null for an idea started through linked work, which is shown by its number. */
  identifier: string | null;
  /** Its idea number; null for a plain epic, which has no plan. */
  number: string | null;
  title: string;
  /** Whole percent done, rounded down. */
  percent: number;
  lastActivityAt: string;
  /** The workspace it is in, on a read of every workspace (`/api/plan?scope=all&summary=started`). */
  workspace?: string;
}

/** The rail's read: the started features with work moving, newest activity first, capped, and how many more there are. */
export interface StartedFeatures {
  features: StartedFeature[];
  more: number;
}

/** The most started features the rail is sent: it draws a few and holds the rest in a menu, so it needs them all. */
export const RAIL_FEATURE_LIMIT = 50;

/** How far back a change under a started feature still counts as its work moving, for the rail. */
export const RAIL_ACTIVITY_DAYS = 7;

/**
 * Since when a change still counts as a feature's work moving, for a feature list: the start of
 * the day `RAIL_ACTIVITY_DAYS` days before `today`. By the day, so a list derived once a day reads
 * the same all day.
 */
function activitySince(today: string): string {
  return `${addDays(today, -RAIL_ACTIVITY_DAYS)}T00:00:00.000Z`;
}

/** Categories that mean work has begun on an issue, short of it being done: in progress, in review, awaiting approval. */
const UNDERWAY_CATEGORIES: ReadonlySet<StatusCategory> = new Set(["active", "review", "gated"]);

/**
 * A plain epic's state from the epic and everything beneath it (`subtree`, the epic first): done
 * ships it and cancelled drops it; open, it is `started` once work under it has begun, else
 * `not_started`. Begun: anything beneath it done, underway, or ever started (a task started and
 * then blocked has begun), or the epic itself underway, as a person may move it. Cancelled work
 * beneath it never starts it.
 */
function plainEpicStateOf(subtree: ReadonlyArray<Pick<WorkRow, "status" | "started_at">>, categoryOf: (status: string) => StatusCategory | null): PlainEpicState {
  const own = categoryOf(subtree[0]!.status);
  if (own === "done") return "shipped";
  if (own === "cancelled") return "dropped";
  if (own !== null && UNDERWAY_CATEGORIES.has(own)) return "started";
  const begun = subtree.slice(1).some((row) => {
    const category = categoryOf(row.status);
    if (category === "cancelled") return false;
    return row.started_at !== null || category === "done" || (category !== null && UNDERWAY_CATEGORIES.has(category));
  });
  return begun ? "started" : "not_started";
}

export interface LinkView {
  /** The linked issue is gone from this device (a rewind, say); it can still be unlinked. */
  missing: boolean;
  id: string;
  identifier: string;
  title: string;
  kind: string;
  status: string;
  resolved: boolean;
  leaves: number;
  doneLeaves: number;
  progress: number;
  /** `progress` as every surface prints it: whole percent, rounded down. */
  percent: number;
  startedAt: string | null;
  completedAt: string | null;
  milestone: { identifier: string; title: string; state: string; run: { state: string; actor: string } | null } | null;
}

export interface Question {
  text: string;
  resolved: boolean;
  /** Left open on purpose: it does not hold the idea back from being shaped. */
  deferred?: boolean;
}

export interface IdeaDetail {
  idea: IdeaView;
  parent: { id: string; identifier: string | null; title: string } | null;
  children: IdeaView[];
  horizon: HorizonView | null;
  brief: string | null;
  questions: Question[];
  decisions: string[];
  /** Its delivery links: the work it stands for. */
  linked: LinkView[];
  /** Its exploration links (research, proofs of concept): its own list, nothing it is measured by. */
  exploration: LinkView[];
  /** The plan sections (design/plan.md, "Plan sections"). */
  plan: PlanSections;
  /** How much of the plan is written: starred sections and all ten. */
  completeness: { starred: number; starredTotal: number; filled: number; total: number };
  /** What the shaped gate still needs; empty when it may be shaped. */
  missingForShaped: string[];
  /** What is worth a look in the plan without stopping it: estimates that are not durations. */
  planWarnings: string[];
  /**
   * The breakdown as this read saw it. A breakdown write that names it (`breakdownBase`) is
   * refused when the breakdown changed since, so a stale editor never overwrites a newer edit.
   */
  breakdownRevision: string;
  /** What scaffolding it would create, while its state offers scaffolding (held back or not); else null. */
  scaffold: ScaffoldPreview | null;
  /** The ticket whose work sparked it (`capture`'s `sparkedBy`); null when none was named or it is gone. */
  sparkedBy: SparkedBy | null;
  /** The ideas its own work sparked, once it is tracker work (promoted); oldest first. */
  sparked: SparkedIdea[];
  /** The records it is blocked by (`IdeaView.blockedBy`), named; one this device no longer holds is `missing`. */
  blockedBy: BlockerRef[];
  /** The records blocked by it. */
  blocks: BlockerRef[];
  today: string;
}

/** A plan record one is blocked by, or that it blocks, as a detail names it. */
export interface BlockerRef {
  id: string;
  /** Its idea number; null on a record this device does not hold. */
  number: string | null;
  /** Its ticket number once promoted; null while it is an idea. */
  identifier: string | null;
  title: string;
  /** Its lifecycle state; null on a record this device does not hold. */
  state: IdeaState | null;
  missing: boolean;
}

/** One task Scaffold creates from a breakdown row. */
export interface ScaffoldTask {
  paths?: string[];
  /** The breakdown row it comes from; its task's identity follows from it and the idea's. */
  rowId: string;
  key: string;
  title: string;
  estimate: string | null;
  estimatedSeconds: number | null;
  /** Why the estimate as written reads as none; null when it reads, or none was written. */
  estimateWarning: string | null;
  /** Keys of rows in this breakdown it waits on: they become its blockers. */
  blockedBy: string[];
  /** What it waits on outside this breakdown: carried in its context, not as blockers. */
  waitsOutside: string[];
  acceptance: string[];
  /** Its row had no "done when", so it takes the plan's acceptance criteria, flagged to be sharpened. */
  acceptanceInherited: boolean;
  /** The context document it gets: workable from the ticket alone. */
  context: string;
  /** Already created by an earlier scaffold of this idea (then it is not created again). */
  existing: string | null;
}

/** What Scaffold creates: the idea promoted into the epic, its tasks, and its shaped sub-ideas'. */
export interface ScaffoldPreview {
  idea: { id: string; title: string };
  epic: { identifier: string | null; kind: string; planDocument: string; acceptance: string[]; promoted: boolean };
  tasks: ScaffoldTask[];
  children: ScaffoldPreview[];
  /** What the plan lacks, here or in a sub-idea it carries: while any is listed, confirming is refused. */
  problems: string[];
  /** Worth a look, not a stop: estimates that are not durations. */
  warnings: string[];
  /** Exactly what this preview shows. Confirming names it, and is refused when the plan changed since. */
  fingerprint: string;
}

/** The label on a task whose acceptance came from the plan's, until someone sharpens it. */
export const INHERITED_ACCEPTANCE_LABEL = "acceptance-inherited";

export interface CaptureInput {
  title: string;
  /** Plan sections to start with; the shaped gate reads them when it is captured shaped. */
  plan?: PlanPatch | null;
  parent?: string | null;
  brief?: string | null;
  maturity?: string;
  horizon?: string | null;
  plannedStart?: string | null;
  plannedTarget?: string | null;
  /** The ticket whose work sparked it: kept on the idea and listed on the ticket (`plan-provenance.ts`). */
  sparkedBy?: string | null;
  /** A retry with the same key answers the idea the first capture made instead of a second one. */
  idempotencyKey?: string | null;
  /** The view a person captured it from (`thread_card`), kept on its capture event. */
  via?: string | null;
}

export interface IdeaPatch {
  title?: string;
  brief?: string | null;
  maturity?: string;
  horizon?: string | null;
  parent?: string | null;
  plannedStart?: string | null;
  plannedTarget?: string | null;
  /** Place this record immediately before that one in the plan order; null moves it to the end. */
  before?: string | null;
  /**
   * The person's mark that it was delivered outside the tracker: the day (required) and an
   * optional note; null clears the mark. A record not marked is cleared as no change.
   */
  delivered?: { on: string; note?: string | null } | null;
  /** Plan sections to replace, each whole; a section left out is left alone. The edit action. */
  plan?: PlanPatch;
  /**
   * The `breakdownRevision` the writer read. Given with a breakdown, the write is refused when
   * the breakdown changed since; left out, the breakdown given replaces it (rows matched by id,
   * else by key).
   */
  breakdownBase?: string;
  /**
   * Propose it shaped: anyone's, held to the shaped gate as the plan stands after this write. The
   * note says why; the person accepts it with Mark shaped or dismisses it (`shapeProposal`).
   */
  proposeShaped?: { note?: string | null };
  /** The person sets a standing proposal aside without shaping it. */
  dismissProposal?: boolean;
  /**
   * Anyone's: the idea imported from a file was read and stays raw on purpose, which settles its
   * `classify` step. Refused when no classify step stands.
   */
  classified?: boolean;
}

export interface HorizonPatch {
  name?: string;
  date?: string | null;
  /** Place this horizon immediately before that one; null moves it to the end. */
  before?: string | null;
}

interface PlanRow {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  kind: string;
  status: string;
  parent_id: string | null;
  depth: number;
  created_at: string;
  updated_at: string;
  plan_maturity: string | null;
  plan_horizon_id: string | null;
  plan_start: string | null;
  plan_target: string | null;
  plan_baseline_start: string | null;
  plan_baseline_target: string | null;
  plan_rank: number | null;
  plan_run_mode: string | null;
  plan_delivered_on: string | null;
  /** The idea number a promoted record kept (migration 026), for good; null on an idea never promoted, which holds it as its identifier. */
  plan_idea_number: string | null;
  /** 1 once a write made it more complete while raw (migration 029); `plan_maturity` already reads it (`MATURITY_READ`). */
  plan_explored: number | null;
  /** 1 while the person has a horizon archived (migration 041); a presentation flag, never a reason it stops being a horizon. */
  plan_archived: number | null;
  /** When it was voided (`void-store.ts`): its state then offers nothing but a restore, which is no plan action. */
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  void_root: string | null;
  /** How often its scaffold was undone (`unscaffold.ts`); null and 0 are never. The tasks Scaffold makes carry it. */
  scaffold_generation: number | null;
  /** 1 while it is an epic because Scaffold made it one, and only then does undoing the scaffold return it to an idea. */
  scaffold_promoted: number | null;
}

interface HorizonRow extends PlanRow {
  gate_state: string | null;
  acceptance_criteria: string | null;
  queued: number;
  target_date: string | null;
  /** When its milestone last closed; what `shippedAt` reads while it is shipped. */
  completed_at: string | null;
}

interface WorkRow {
  id: string;
  identifier: string;
  title: string;
  kind: string;
  status: string;
  parent_id: string | null;
  started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
  /** A plain epic's horizon, once a person sets one; never written by this read. */
  plan_horizon_id: string | null;
  /** Who holds it checked out, or null: a claimed ticket is work moving (`allStartedFeatures`). */
  checkout_agent: string | null;
  /** Who it is assigned to: who a row names on its underway work when nobody holds it checked out. */
  assignee: string | null;
  /** Where it came from: a task a scaffold made names its idea there (`plan-provenance.ts`). */
  origin_kind: string;
  origin_id: string | null;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  void_root: string | null;
}

const RANK_STEP = 1024;
// `plan_maturity` is read as every surface sees it: a raw record made more complete reads exploring.
const PLAN_COLUMNS = `id, identifier, title, description, kind, status, parent_id, depth, created_at, updated_at,
  ${MATURITY_READ} AS plan_maturity, plan_horizon_id, plan_start, plan_target, plan_baseline_start, plan_baseline_target, plan_rank, plan_run_mode, plan_delivered_on, plan_idea_number, plan_explored, plan_archived,
  voided_at, voided_by, void_reason, void_root, scaffold_generation, scaffold_promoted`;

/** Column name to the payload field the issue entity carries it as. */
const FIELD_OF: Record<string, string> = {
  plan_maturity: "planMaturity",
  plan_horizon_id: "planHorizonId",
  plan_start: "planStart",
  plan_target: "planTarget",
  plan_baseline_start: "planBaselineStart",
  plan_baseline_target: "planBaselineTarget",
  plan_rank: "planRank",
  plan_run_mode: "planRunMode",
  plan_delivered_on: "planDeliveredOn",
  plan_explored: "planExplored",
  plan_archived: "planArchived",
  parent_id: "parentId",
};

const QUESTIONS_KEY = "questions";
const DECISIONS_KEY = "decisions";
const BRIEF_KEY = "brief";

/**
 * The document keys whose write makes a record more complete (design/plan.md, "Maturity moves by
 * enrichment"): its plan sections, questions and decisions. Not its brief, which a capture writes,
 * and not the delivered note or a proposal, which are not the plan.
 */
const ENRICHING_KEYS: ReadonlySet<string> = new Set([...DOCUMENT_SECTIONS.map((name) => SECTION_KEYS[name]), QUESTIONS_KEY, DECISIONS_KEY]);

/** An agent's proposal that a record is ready to be marked shaped: who, when, and why. */
export interface ShapeProposal {
  by: string | null;
  at: string;
  note: string | null;
}

/** The change summary of every document Scaffold writes, which is how undoing it knows its own (`unscaffold.ts`). */
export const SCAFFOLDED_SUMMARY = "scaffolded from the idea";

/**
 * The summary of a plan document written by a scaffold that also gave the epic its acceptance
 * criteria. It is the one record of that which every device holds: `idea_scaffolded` is an event,
 * and an epic whose criteria were there already looks the same. It names the generation, so a
 * document that outlived an undo says nothing about a later scaffold.
 */
export const scaffoldedCriteriaSummary = (generation: number | null): string => `${SCAFFOLDED_SUMMARY}, acceptance criteria included${(generation ?? 0) > 0 ? ` (scaffold ${generation! + 1})` : ""}`;

/** What a proposal says when its author gave no reason. */
const PROPOSAL_DEFAULT_NOTE = "Ready to be marked shaped.";

export { scaffoldTaskId };

/** A short digest of a value, as previews and the breakdown name what they showed. */
function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

export function parseQuestions(body: string | null): Question[] {
  if (!body) return [];
  const out: Question[] = [];
  for (const line of body.split("\n")) {
    const match = /^\s*[-*]\s+\[( |x|X|~)\]\s+(.*)$/.exec(line);
    if (match) out.push({ text: match[2]!.trim(), resolved: match[1] === "x" || match[1] === "X", ...(match[1] === "~" ? { deferred: true } : {}) });
  }
  return out;
}

export function renderQuestions(questions: readonly Question[]): string {
  return questions.map((q) => `- [${q.resolved ? "x" : q.deferred ? "~" : " "}] ${q.text}`).join("\n") + "\n";
}

export function parseDecisions(body: string | null): string[] {
  if (!body) return [];
  return body
    .split("\n")
    .map((line) => /^\s*[-*]\s+(.*)$/.exec(line)?.[1]?.trim() ?? "")
    .filter((line) => line.length > 0);
}

/** A record's plan sections from its document bodies by key and its breakdown rows. */
function sectionsFrom(body: (key: string) => string | null, breakdown: BreakdownRow[]): PlanSections {
  const sections = emptySections();
  for (const name of DOCUMENT_SECTIONS) (sections as unknown as Record<string, unknown>)[name] = readSection(name, body(SECTION_KEYS[name]));
  sections.breakdown = breakdown;
  return sections;
}

function oneLine(text: string, what: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) throw new StapleError("validation", `${what} cannot be empty.`);
  return clean;
}

/** A plan record's ticket number to show: none while it is an idea, whose number is its idea number. */
function shownIdentifier(identifier: string): string | null {
  return isDraftIdentifier(identifier) || isIdeaNumber(identifier) ? null : identifier;
}

/** A plan record's permanent idea number (`idea-numbers.ts`): its identifier while an idea, then the one it kept. */
function ideaNumberOf(row: { identifier: string; plan_idea_number?: string | null }): string | null {
  return row.plan_idea_number ?? (isIdeaNumber(row.identifier) ? row.identifier : null);
}

/** The steering word a person-only idea action is refused with (`steeringRefusal`). */
const STEERED_AS: Partial<Record<IdeaAction, SteeringWrite>> = {
  explore: "maturity",
  shape: "maturity",
  dismiss_proposal: "proposal",
  unshape: "maturity",
  drop: "maturity",
  restore: "maturity",
  schedule: "horizon",
  plan_dates: "planned dates",
  reorder: "horizon",
  reparent: "parent",
  reset_baseline: "baseline",
  mark_delivered: "delivery",
  clear_delivered: "delivery",
};

export class PlanStore {
  /** The clock the derived dates read; replaceable so tests can stand on a fixed day. */
  clock: () => Date = () => new Date();

  constructor(private readonly store: WorkspaceStore) {}

  private get db(): DatabaseSync {
    return this.store.db;
  }

  today(): string {
    return utcDay(this.clock());
  }

  // ---------- guards ----------

  enabled(): boolean {
    return this.store.planningOn();
  }

  assertEnabled(): void {
    if (!this.store.planningOn()) throw new StapleError("validation", PLAN_KINDS_MISSING_MESSAGE, { kinds: [IDEA_KIND, MILESTONE_KIND] });
  }

  private steer(what: SteeringWrite, subject: string | null, options: PlanWriteOptions): void {
    if (!options.person) throw steeringRefusal(what, subject);
  }

  /** A record's lifecycle state, read from the same derivation every view uses. */
  stateOf(ref: string): IdeaState {
    return this.ideaView(ref).state;
  }

  /**
   * Refuse an idea action its record's state does not offer, naming the state and what it offers;
   * then a person-only action taken without a person. In that order, so the first refusal says why
   * for anyone, and the second only once the action itself is possible.
   */
  private allowIdea(row: PlanRow, action: IdeaAction, options: PlanWriteOptions, state: IdeaState = this.stateOf(row.id)): void {
    assertIdeaAction(displayRef(row), state, action, row.kind !== IDEA_KIND, readMaturity(row.plan_maturity), isDelivered(row.plan_delivered_on));
    if (IDEA_ACTIONS[action].who === "person") this.steer(STEERED_AS[action] ?? "maturity", displayRef(row), options);
  }

  /**
   * A write on an idea's own content from outside the plan: the tracker's edit of its title or
   * description (`staple set`, `update_task`), and any document, file or restore on it. Each is
   * the edit action, held to its state and to who may take it, as `update_idea` is. A promoted
   * record is an ordinary epic, edited by the epic's rules.
   */
  assertEditable(ref: string): void {
    const row = this.row(ref, false);
    if (row.plan_maturity === null || row.kind !== IDEA_KIND) return;
    this.assertEnabled();
    this.allowIdea(row, "edit", {});
  }

  /**
   * A raw document write (`put_document`, `staple doc put`, a restore) on a plan record's section
   * keys, checked before it lands: the breakdown is rows, never a document, and a list section
   * must read as the list it holds. A body that would read as fewer items is refused, not stored.
   */
  assertDocumentWrite(ref: string, key: string, body: string): void {
    const row = this.row(ref, false);
    if (row.plan_maturity === null) return;
    if (key === BREAKDOWN_KEY) {
      throw new StapleError(
        "validation",
        `The task breakdown of ${displayRef(row)} is structured rows, not a document. Edit it with update_idea (plan.breakdown), \`staple idea task\`, or the Plan tab.`,
        { key },
      );
    }
    if (key === DELIVERED_NOTE_KEY) {
      throw new StapleError(
        "validation",
        `The delivered note of ${displayRef(row)} is written with the mark that it was delivered outside the tracker, which is the person's (the Plan view, or staple idea set --delivered YYYY-MM-DD --note T --person).`,
        { key },
      );
    }
    if (key === SHAPE_PROPOSAL_KEY) {
      throw new StapleError(
        "validation",
        `The shaped proposal of ${displayRef(row)} is written by proposing it (update_idea with propose_shaped, or staple idea propose), and the person accepts or dismisses it.`,
        { key },
      );
    }
    if (key === CLASSIFY_KEY) {
      throw new StapleError(
        "validation",
        `The classify request of ${displayRef(row)} is written by importing a file, and settled by filling its plan, proposing it shaped, or leaving it raw (update_idea with classified, or staple idea set --classified).`,
        { key },
      );
    }
    if (key === IMPORT_SOURCE_KEY) {
      throw new StapleError(
        "validation",
        `Where ${displayRef(row)} was imported from is written by importing a plan file (the Plan view's Plan files, or staple idea files import --person), not by a document write.`,
        { key },
      );
    }
    if (LIST_KEYS.has(key)) assertListBody(key, body);
    if (key === QUESTIONS_KEY && body.split("\n").some((line) => line.trim() !== "" && !/^\s*[-*]\s+\[( |x|X|~)\]\s+\S/.test(line))) {
      throw new StapleError("validation", `The questions of ${displayRef(row)} are a checklist, one "- [ ] question" per line ("- [x]" resolved, "- [~]" deferred).`, { key });
    }
  }

  /**
   * A raw document write on a record (`put_document`, `staple doc put`, a restore) that wrote one
   * of its plan sections, its questions or its decisions made it more complete: a raw idea moves to
   * exploring (`explore`). Called by the store after the write, in its transaction; the plan
   * layer's own writes move it themselves.
   */
  noteDocumentWrite(id: string, key: string, actor: string | null): void {
    if (!ENRICHING_KEYS.has(key) || !this.enabled()) return;
    this.explore(id, actor, "document");
  }

  /**
   * A write that made a raw idea more complete moves it to exploring, whoever made it (design/plan.md,
   * "Maturity moves by enrichment"): its plan sections or rows, a question, a decision, linked research.
   * Capture, import and title or brief edits never do, and nothing moves an idea to shaped.
   *
   * It writes the synced flag `plan_explored`, never `plan_maturity`, which stays the person's:
   * two devices that enrich one idea offline write the same value, and one that enriches it while
   * the person shapes or drops it on another touches a different field, so every device, a fresh
   * one included, reads the person's maturity with no conflict. Read fresh, after the write it
   * follows: a write that also set the maturity is read as set, and moves nothing.
   */
  private explore(id: string, actor: string | null, cause: string): void {
    const row = this.db.prepare(`SELECT ${PLAN_COLUMNS} FROM issues WHERE id = ?`).get(id) as unknown as PlanRow | undefined;
    if (!row || row.kind !== IDEA_KIND || row.plan_maturity !== "raw") return;
    this.write(row.id, { plan_explored: 1 }, actor, "idea_explored", { from: "raw", to: "exploring", cause });
  }

  /** The file it waits to be classified from, or null (an emptied `classify` is none). */
  private classifyOf(id: string): string | null {
    const body = this.documentBody(id, CLASSIFY_KEY);
    return body && body.trim() !== "" ? body.trim() : null;
  }

  /** Its standing proposal to be marked shaped, or null (an emptied `shape-proposal` is none). */
  private proposalOf(id: string): string | null {
    const body = this.documentBody(id, SHAPE_PROPOSAL_KEY);
    return body && body.trim() !== "" ? body : null;
  }

  private horizonStateOf(id: string): HorizonState {
    return this.horizonOf(id).state;
  }

  /** Refuse a horizon action its state does not offer. Every horizon write but queueing is the person's, checked first by the caller. */
  private allowHorizon(row: PlanRow, action: HorizonAction): void {
    assertHorizonAction(`"${row.title}"`, this.horizonStateOf(row.id), action, row.plan_archived === 1);
  }

  /** Whether a queue may take this milestone: any milestone that is not a horizon, or a horizon whose state offers queueing. */
  assertQueueable(issueId: string): void {
    if (!this.store.isHorizon(issueId)) return;
    const row = this.row(issueId, false);
    assertHorizonAction(`"${row.title}"`, this.horizonStateOf(row.id), "queue");
  }

  private row(ref: string, forWrite = true): PlanRow {
    const issue = forWrite ? this.store.writeTarget(ref) : this.store.getIssue(ref);
    return this.db.prepare(`SELECT ${PLAN_COLUMNS} FROM issues WHERE id = ?`).get(issue.id) as unknown as PlanRow;
  }

  /** A plan record: an idea, or one already promoted. */
  private recordRow(ref: string, forWrite = true): PlanRow {
    const row = this.row(ref, forWrite);
    if (row.plan_maturity === null) {
      throw new StapleError("validation", `${displayRef(row)} is not part of the plan (it is ${aKind(row.kind)}). Adopt it onto an idea to link it.`);
    }
    return row;
  }


  /** Whether the plan still lists this horizon: a removed one (a cancelled milestone) holds nothing, as the plan reads it. */
  private listedHorizon(id: string | null): boolean {
    return id !== null && this.db.prepare(`SELECT 1 AS hit FROM issues WHERE id = ? AND ${LISTED_HORIZON}`).get(id) !== undefined;
  }

  private horizonRow(ref: string, forWrite = true): PlanRow {
    const row = this.row(ref, forWrite);
    if (row.kind !== MILESTONE_KIND || row.plan_rank === null) {
      throw new StapleError("validation", `${displayRef(row)} is not a horizon: a horizon is a milestone the plan shows as a column.`);
    }
    if (!this.db.prepare(`SELECT 1 AS hit FROM issues WHERE id = ? AND ${LISTED_HORIZON}`).get(row.id)) {
      throw new StapleError("validation", `${row.title} (${row.identifier}) was removed from the plan; it is a cancelled milestone now.`, { horizon: row.identifier });
    }
    return row;
  }

  /**
   * A horizon work is moved onto. An archived one is refused, naming the way back: it is History,
   * and no place to move work to until the person restores it to the Roadmap. A record already on
   * it may stay (`current`), so a write that does not move it is no refusal.
   */
  private scheduleTargetRow(ref: string, current: string | null = null): PlanRow {
    const row = this.horizonRow(ref);
    if (row.plan_archived === 1 && row.id !== current) {
      throw new StapleError(
        "validation",
        `${row.title} (${row.identifier}) is archived. Unarchive the horizon first (Restore to the Roadmap, or staple horizon unarchive ${row.identifier} --person), then move work onto it.`,
        { horizon: row.identifier, archived: true },
      );
    }
    return row;
  }

  // ---------- writes: one place the plan columns change ----------

  private write(id: string, columns: Record<string, unknown>, actor: string | null, event: string, detail: Record<string, unknown> = {}): void {
    const names = Object.keys(columns);
    if (names.length === 0) return;
    const now = this.store.journal.mutationAt();
    this.db
      .prepare(`UPDATE issues SET ${names.map((name) => `${name} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
      .run(...(names.map((name) => columns[name]) as never[]), now, id);
    const payload: Record<string, unknown> = { updatedAt: now };
    for (const name of names) payload[FIELD_OF[name] ?? name] = columns[name];
    this.store.journal.record({ entity: "issue", entityId: id, verb: "update", payload, actor: actor ?? null });
    insertEvent(this.db, { kind: event, issueId: id, actor, payload: detail });
  }

  /**
   * After a plan write, the horizons' derived members are rebuilt (`plan-members.ts`), and every
   * milestone whose membership moved re-derives its status as one that gained or lost a member does.
   * Then every horizon whose plan hold the write changed re-derives (`rederivePlanHolds`).
   */
  private settleMembership(actor: string | null, moves = instructionMoves(this.store)): void {
    const changed = rebuildPlanMembers(this.db, (ids) => moves.capture(ids, actor));
    moves.report();
    if (changed.length > 0) this.store.rederiveMilestones(changed, "plan", actor);
    this.store.rederivePlanHolds("plan", actor);
  }

  // ---------- setting up ----------

  /**
   * Planning is part of every workspace: one that is not set up for it yet (a new one, or one an
   * earlier build left without it) is, the next time it is opened or synchronized (`upgradeRecords`).
   *
   * Passed over, to be tried on the next open, where setting up cannot or must not happen now:
   * - issues use the reserved `idea` kind for other work (`initialize` refuses; a person re-kinds
   *   them first, and planning stays unavailable until then);
   * - the workspace is connected and its device is not bound yet, so the records could not be
   *   journaled (the rule `migrateLegacyLater` follows).
   *
   * Two devices that set up the same workspace before hearing of each other make the same
   * records (the default horizons take the repository's stable ids), and a device that joins a
   * repository which plans already gives up its untouched defaults (`seed.ts`).
   */
  private setUp(): void {
    if (this.store.planningInitialized()) return;
    // A store opened without the workspace's prefix (one a sync builds) cannot number horizons.
    if (!this.store.prefix) return;
    // An earlier build's own `idea` kind, used for work that is not a plan record.
    if (this.store.stmt("SELECT 1 AS hit FROM issues WHERE kind = ? AND plan_maturity IS NULL LIMIT 1").get(IDEA_KIND) !== undefined) return;
    const sync = this.store.stmt("SELECT epoch FROM sync_state WHERE id = 1").get() as { epoch: number } | undefined;
    if ((sync?.epoch ?? 0) > 0 && !this.store.journal.deviceIdentity()) return;
    this.store.journaled(() => {
      const ids = this.store.getKinds().map((kind) => kind.id);
      if (!ids.includes(IDEA_KIND)) this.store.addKind({ id: IDEA_KIND, label: "Idea" }, null);
      if (!ids.includes(MILESTONE_KIND)) this.store.addKind({ id: MILESTONE_KIND, label: "Milestone" }, null);
      // A workspace that kept its horizons and lost a kind takes the kind back, not a second set:
      // any ranked milestone counts, a removed (cancelled) horizon too, as `planningInitialized` reads it.
      if (this.store.stmt("SELECT 1 AS hit FROM issues WHERE kind = ? AND plan_rank IS NOT NULL LIMIT 1").get(MILESTONE_KIND) !== undefined) return;
      const repositoryId = readStoredRepositoryId(this.db);
      this.keepIssueCounterPastExisting();
      const exists = this.store.stmt("SELECT 1 AS hit FROM issues WHERE id = ?");
      DEFAULT_HORIZONS.forEach((name, index) => {
        // Two devices that set up before hearing of each other make the same records.
        // Isolated in-memory stores without repository identity keep independent random ids.
        const id = repositoryId === null ? undefined : defaultHorizonId(repositoryId, name);
        // A record already under that id (an unranked one) is the person's; it is not made twice.
        if (id !== undefined && exists.get(id) !== undefined) return;
        this.insertHorizon(name, null, (index + 1) * RANK_STEP, null, id);
      });
    });
  }

  /**
   * Setting up runs on open, so it must never fail on a number: a database whose ticket counter is
   * missing or behind its issues (one an older tool wrote rows into directly) would hand Now a
   * number an issue holds. The counter moves past the highest number in use first, as the applier
   * keeps it clear of every identifier it holds (`claims.ts`).
   */
  private keepIssueCounterPastExisting(): void {
    const prefix = this.store.prefix;
    if (!prefix) return;
    const stored = this.store.stmt("SELECT value FROM meta WHERE key = 'next_issue_number'").get() as { value: string } | undefined;
    let next = Number(stored?.value ?? "1");
    for (const row of this.store.stmt("SELECT identifier FROM issues WHERE identifier LIKE ?").all(`${prefix}-%`) as Array<{ identifier: string }>) {
      const number = Number(row.identifier.slice(prefix.length + 1));
      if (Number.isInteger(number) && number >= next) next = number + 1;
    }
    if (String(next) === stored?.value) return;
    this.store.stmt("INSERT INTO meta (key, value) VALUES ('next_issue_number', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(next));
  }

  /** Upgrade the old default bucket through ordinary synchronized issue updates.
   * Keep hand membership, queue and history on a plain milestone rather than cancel open work.
   * Dated Later is intentional and stays. No marker is needed: clearing rank is idempotent.
   */
  migrateLegacyLater(): void {
    if (!this.enabled()) return;
    const sync = this.store.stmt("SELECT epoch FROM sync_state WHERE id = 1").get() as { epoch: number } | undefined;
    // A connected workspace must journal this upgrade. If its device is unavailable, sync
    // retries after binding the real journal, rather than making local-only data changes.
    if ((sync?.epoch ?? 0) > 0 && !this.store.journal.deviceIdentity()) return;
    const legacy = this.horizonRows().filter(row => row.title === "Later" && row.target_date === null);
    if (legacy.length === 0) return;
    this.store.journaled(() => {
      // Clearing rank removes the rules before the derived members move. Compare once
      // through the rebuild, including members placed by hand that never move.
      const moves = instructionMoves(this.store);
      moves.capture(legacy.flatMap(row => horizonInstructionRoots(this.db, row.id)), null);
      for (const row of legacy) {
        const ideas = this.store.stmt("SELECT id FROM issues WHERE plan_horizon_id = ?").all(row.id) as Array<{ id: string }>;
        for (const idea of ideas) this.write(idea.id, { plan_horizon_id: null }, null, "idea_updated", { fields: ["plan_horizon_id"], upgrade: "unscheduled" });
        this.write(row.id, { plan_rank: null }, null, "horizon_updated", { fields: ["plan_rank"], upgrade: "unscheduled" });
      }
      this.settleMembership(null, moves);
    });
  }

  /**
   * The structural upgrades a workspace owes whenever it is opened or synchronized: planning
   * itself (`setUp`), the old default horizon (`migrateLegacyLater`) and the idea numbers
   * (`numberIdeas`).
   *
   * On ordinary workspace opens (`onOpen: true`), skips the upgrade scans when the database's
   * `(schema_version, max event seq)` matches the last verified stamp in `meta`, so repeated
   * CLI opens do not full-scan `issues` on every read. Direct callers (tests, sync pulls)
   * always run unconditionally.
   */
  upgradeRecords(options: { onOpen?: boolean } = {}): void {
    const STAMP_KEY = "plan_records_upgraded_stamp";
    const UPGRADE_LOGIC_VERSION = 1;
    const readStamp = (): { stamp: string; epoch: number } => {
      const schema = (this.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined)?.value ?? "0";
      const seq = (this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM events").get() as { s: number }).s;
      const sync = this.db.prepare("SELECT epoch, head_seq, cursor FROM sync_state WHERE id = 1").get() as
        | { epoch: number; head_seq: number; cursor: string | null }
        | undefined;
      const applied = (this.db.prepare("SELECT COALESCE(MAX(rowid), 0) AS r FROM sync_applied").get() as { r: number }).r;
      const issues = (this.db.prepare("SELECT COUNT(*) AS c FROM issues").get() as { c: number }).c;
      const epoch = sync?.epoch ?? 0;
      return {
        stamp: `${UPGRADE_LOGIC_VERSION}:${schema}:${seq}:${epoch}:${sync?.head_seq ?? 0}:${sync?.cursor ?? ""}:${applied}:${issues}`,
        epoch,
      };
    };
    if (options.onOpen) {
      const stored = (this.db.prepare("SELECT value FROM meta WHERE key = ?").get(STAMP_KEY) as { value: string } | undefined)?.value;
      if (stored !== undefined && stored === readStamp().stamp) return;
    }
    this.setUp();
    this.migrateLegacyLater();
    this.numberIdeas();
    if (options.onOpen) {
      const after = readStamp();
      // If a connected workspace has not bound its device identity yet, upgrade steps
      // intentionally wait; do not stamp until they are eligible to settle.
      if (after.epoch > 0 && !this.store.journal.deviceIdentity()) return;
      try {
        this.db
          .prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
          .run(STAMP_KEY, after.stamp);
      } catch {
        // Read-only database or concurrent writer: skip stamping, next open simply re-checks.
      }
    }
  }

  /**
   * Every plan record an earlier build left without an idea number takes one, in the order the
   * records were created (design/plan.md, "Idea numbers"): an idea under a draft identifier, or
   * one an older build gave a ticket number, is renumbered to it, and a promoted one keeps it
   * beside its ticket number. The old identifier keeps resolving (`recordIdentifierMove`).
   *
   * Journaled by `staple`, as a settlement is: a renumber `staple` writes is a claim on the
   * number, settled by the log like a create's (`claims.ts`), so two devices that number before
   * hearing of each other converge on one number per idea with no conflict left open; the kept
   * number is exempt from field contests for the same reason (`conflicts.ts`). A record that keeps
   * a number has one for good and is never given another, whatever it is now. A connected
   * workspace whose device is not bound yet waits, as `migrateLegacyLater` does. Idempotent: a
   * workspace with nothing to number costs one indexed-free read.
   */
  numberIdeas(): void {
    if (!this.enabled()) return;
    const owed = this.store.stmt(`SELECT id, identifier, kind, plan_idea_number FROM issues
          WHERE plan_maturity IS NOT NULL
            AND plan_idea_number IS NULL AND (kind <> ? OR identifier NOT GLOB 'I-[A-Z]*-[0-9]*')
          ORDER BY created_at, id`)
      .all(IDEA_KIND) as Array<{ id: string; identifier: string; kind: string; plan_idea_number: string | null }>;
    if (owed.length === 0) return;
    const sync = this.store.stmt("SELECT epoch FROM sync_state WHERE id = 1").get() as { epoch: number } | undefined;
    if ((sync?.epoch ?? 0) > 0 && !this.store.journal.deviceIdentity()) return;
    this.store.journaled(() => {
      for (const record of owed) {
        const number = nextIdeaNumber(this.db, this.store.prefix);
        const now = this.store.journal.mutationAt();
        if (record.kind === IDEA_KIND) {
          moveIdentifier(this.db, record.id, number, now);
          this.store.stmt("UPDATE issues SET updated_at = ? WHERE id = ?").run(now, record.id);
          this.store.journal.record({ entity: "issue", entityId: record.id, verb: "renumber", payload: { identifier: number }, actor: "staple" });
        } else {
          this.store.stmt("UPDATE issues SET plan_idea_number = ?, updated_at = ? WHERE id = ?").run(number, now, record.id);
          this.store.journal.record({ entity: "issue", entityId: record.id, verb: "update", payload: { planIdeaNumber: number, updatedAt: now }, actor: "staple" });
        }
        insertEvent(this.db, { kind: "idea_numbered", issueId: record.id, actor: "staple", payload: { number, ...(record.kind === IDEA_KIND ? { from: record.identifier } : {}) } });
      }
    });
  }

  // ---------- reads ----------

  private horizonRows(): HorizonRow[] {
    return (
      this.db
        .prepare(
          `SELECT ${PLAN_COLUMNS}, completed_at, gate_state, acceptance_criteria,
                  EXISTS (SELECT 1 FROM queue_entries WHERE issue_id = issues.id) AS queued,
                  (SELECT target_date FROM milestone_meta m WHERE m.issue_id = issues.id) AS target_date
             FROM issues WHERE ${LISTED_HORIZON}`,
        )
        .all() as unknown as HorizonRow[]
    ).sort((a, b) => (a.plan_rank ?? Number.MAX_SAFE_INTEGER) - (b.plan_rank ?? Number.MAX_SAFE_INTEGER) || a.created_at.localeCompare(b.created_at));
  }

  /**
   * The horizon each issue's work belongs to: the milestone it is a member of (put there or
   * derived from the plan), else its nearest ancestor's, when that milestone is a horizon.
   * What the task list reads for its ◇ chip, its Horizon grouping and its horizon filter.
   *
   * By default the walk ends at the first membership it meets, so an issue put in a plain
   * milestone reports no horizon even when the epic above it is on one. `decoupled` reads the
   * horizon on its own axis: the horizon an issue is in by hand, else the one the plan puts it
   * on, even when a person also put it in a plain milestone; a plain milestone's membership is
   * passed over and the walk goes on to the ancestors. So a task under an epic on H, put in M,
   * reports H and keeps M. Nothing stored changes: membership, progress and status derivation
   * read `MILESTONE_MEMBERSHIP` as before.
   */
  horizonsOf(ids: readonly string[], options: { decoupled?: boolean } = {}): Map<string, RowHorizon> {
    const out = new Map<string, RowHorizon>();
    if (ids.length === 0 || !this.enabled()) return out;
    const horizons = new Map(this.horizonRows().map((row) => [row.id, { id: row.id, identifier: row.identifier, name: row.title, date: row.target_date, rank: row.plan_rank ?? 0 }]));
    if (horizons.size === 0) return out;
    const memberOf = options.decoupled === true ? this.horizonMembership(horizons) : new Map((this.db.prepare(`SELECT issue_id, milestone_id FROM ${MILESTONE_MEMBERSHIP}`).all() as Array<{ issue_id: string; milestone_id: string }>).map((row) => [row.issue_id, row.milestone_id]));
    if (memberOf.size === 0) {
      for (const id of ids) {
        const own = horizons.get(id);
        if (own) out.set(id, own);
      }
      return out;
    }
    const above = new Map((this.store.stmt(`SELECT id, parent_id, ${voidedSql(this.db)} AS hidden FROM issues`).all() as Array<{ id: string; parent_id: string | null; hidden: number }>).map((row) => [row.id, row]));
    for (const id of ids) {
      // A horizon is its own: it never falls under "No horizon".
      const own = horizons.get(id);
      if (own) {
        out.set(id, own);
        continue;
      }
      let cursor: string | null = id;
      for (let hops = 0; cursor !== null && hops < 64; hops += 1) {
        // A voided ancestor puts nothing on a horizon: the one above it still does.
        const milestone = above.get(cursor)?.hidden === 1 ? undefined : memberOf.get(cursor);
        if (milestone !== undefined) {
          const horizon = horizons.get(milestone);
          if (horizon) {
            out.set(id, horizon);
            break;
          }
          if (options.decoupled !== true) break;
        }
        cursor = above.get(cursor)?.parent_id ?? null;
      }
    }
    return out;
  }

  /** Issue id to the horizon it is on by its own membership: put there by hand, else by the plan. */
  private horizonMembership(horizons: ReadonlyMap<string, RowHorizon>): Map<string, string> {
    const out = new Map<string, string>();
    const rows = this.store.stmt(`SELECT issue_id, milestone_id, 0 AS derived FROM milestone_members
       UNION ALL SELECT issue_id, milestone_id, 1 AS derived FROM plan_members ORDER BY derived`).all() as Array<{ issue_id: string; milestone_id: string }>;
    for (const row of rows) if (horizons.has(row.milestone_id) && !out.has(row.issue_id)) out.set(row.issue_id, row.milestone_id);
    return out;
  }

  /** The horizons' issue ids: the task list leaves them out of its rows, and shows each as a heading or a chip. */
  horizonIds(): Set<string> {
    if (!this.enabled()) return new Set();
    return new Set(this.horizonRows().map((row) => row.id));
  }

  /** Every plan record: unpromoted ideas while open, promoted ones whatever their status. */
  private recordRows(resolved: ReadonlySet<string> = this.resolvedStatuses()): PlanRow[] {
    return (this.db.prepare(`SELECT ${PLAN_COLUMNS} FROM issues WHERE plan_maturity IS NOT NULL`).all() as unknown as PlanRow[])
      .filter((row) => row.kind !== IDEA_KIND || !resolved.has(row.status))
      .sort((a, b) => (a.plan_rank ?? Number.MAX_SAFE_INTEGER) - (b.plan_rank ?? Number.MAX_SAFE_INTEGER) || a.created_at.localeCompare(b.created_at));
  }

  private resolvedStatuses(): Set<string> {
    return new Set(this.store.getStatuses().filter((status) => this.store.isResolvedStatus(status.id)).map((status) => status.id));
  }

  /**
   * The whole plan: every horizon in order and every record with its derived facts. A voided
   * record is not in it: `voided` lists those instead of the rest, as `staple ls --voided` does,
   * each saying who voided it, when and why (`IdeaView.voided`). The horizons read the same.
   */
  view(options: { voided?: boolean; unified?: boolean } = {}): PlanView {
    return this.store.readScope(() => this.viewInScope(options.voided === true, options.unified === true));
  }

  private viewInScope(voided: boolean, unified: boolean): PlanView {
    const today = this.today();
    if (!this.enabled()) return { enabled: false, today, horizons: [], ideas: [] };
    const facts = this.facts();
    const ideas = this.viewsOf(facts, today);
    // A member may be linked by several features or pinned to a different milestone.
    // Only the feature rows on this particular roadmap section stand for it.
    const represented = new Map<string, Set<string>>();
    if (unified) {
      for (const row of facts.horizons) represented.set(row.id, new Set());
      for (const [id, horizon] of facts.carrier) {
        this.includeWork(represented.get(horizon)!, facts.records.get(id)!.ownPresent, facts.work.children);
      }
      for (const epic of this.plainEpics()) {
        const work = epic.horizonId && represented.get(epic.horizonId);
        if (work && epic.state !== "dropped") this.includeWork(work, [epic.id], facts.work.children);
      }
    }
    const horizons = facts.horizons.map(row => this.horizonView(row, ideas, facts, represented.get(row.id)));
    return { enabled: true, today, horizons, ideas: voided ? this.voidedViews(facts, today) : ideas };
  }

  /**
   * The plain epics as features (`PlainEpicFeature`), oldest first: every epic with no plan record
   * that is not a plan record's own work. Derived from the plan's facts once per state of the
   * database, from a constant number of reads, and written nowhere. [] while planning is not set up.
   */
  plainEpics(): PlainEpicFeature[] {
    return this.store.readScope(() => {
      if (!this.enabled()) return [];
      const facts = this.facts();
      const today = this.today();
      if (facts.plainEpics?.today !== today) facts.plainEpics = { today, list: this.buildPlainEpics(facts, today) };
      return facts.plainEpics.list;
    });
  }

  /**
   * The voided plain epics, oldest first: what Features' Show voided lists beside the voided plan
   * records (`view`, `voided`), since no feature list holds one. [] while planning is not set up.
   */
  voidedEpics(): VoidedEpic[] {
    if (!this.enabled()) return [];
    return (this.store.stmt(`SELECT id, identifier, title, voided_at, voided_by, void_reason, void_root FROM issues
        WHERE kind = ? AND plan_maturity IS NULL AND ${voidedSql(this.db)} ORDER BY created_at, id`)
      .all(PROMOTED_KIND) as Array<Pick<PlanRow, "id" | "identifier" | "title" | "voided_at" | "voided_by" | "void_reason" | "void_root">>)
      .map((row) => ({ id: row.id, identifier: row.identifier, title: row.title, voided: voidMark(row).voided! }));
  }

  /**
   * An epic's state as a feature with no plan record (`PlainEpicState`): what its detail says while
   * the unified workflow is on, so its page and drawer read the state the Roadmap lists. One read of
   * the epic and the tickets beneath it (as `work()` reads them: the plan's own kinds left out, and
   * what lies under them), never the whole plan. Null for anything that is not an epic without a
   * plan record, and while planning is not set up.
   */
  plainEpicState(issueId: string): PlainEpicState | null {
    return this.store.readScope(() => {
      if (!this.enabled()) return null;
      const rows = this.store
        .stmt(
          `WITH RECURSIVE under(id) AS (SELECT id FROM issues WHERE id = ? AND kind = '${PROMOTED_KIND}' AND plan_maturity IS NULL
             UNION SELECT issues.id FROM issues JOIN under ON issues.parent_id = under.id WHERE ${visibleSql(this.db)})
           SELECT issues.id, issues.kind, issues.status, issues.parent_id, issues.started_at FROM issues JOIN under ON issues.id = under.id`,
        )
        .all(issueId) as unknown as Array<Pick<WorkRow, "id" | "kind" | "status" | "parent_id" | "started_at">>;
      const root = rows.find((row) => row.id === issueId);
      if (!root) return null;
      const children = new Map<string, string[]>();
      for (const row of rows) {
        if (row.id === issueId || isPlanKind(row.kind) || row.parent_id === null) continue;
        children.set(row.parent_id, [...(children.get(row.parent_id) ?? []), row.id]);
      }
      const byId = new Map(rows.map((row) => [row.id, row]));
      return plainEpicStateOf(this.subtree(issueId, children).map((id) => byId.get(id)!), (status) => this.store.categoryOf(status));
    });
  }

  private buildPlainEpics(facts: PlanFacts, today: string): PlainEpicFeature[] {
    const { work, records, byId, categoryOf, horizonDates } = facts;
    // What the plan records already stand for: their own work and everything beneath it. A voided one stands for none.
    const planWork = new Set<string>();
    for (const record of records.values()) if (!record.voided) for (const root of record.ownPresent) for (const id of this.subtree(root, work.children)) planWork.add(id);
    const plain = [...work.rows.values()]
      .filter((row) => row.kind === PROMOTED_KIND && !byId.has(row.id) && !planWork.has(row.id))
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    if (plain.length === 0) return [];
    const plainIds = new Set(plain.map((row) => row.id));
    // The horizon on its own axis, as the unified workflow reads it: a plain milestone it was put in does not hide the horizon above it.
    const membership = this.horizonsOf(plain.map((row) => row.id), { decoupled: true });
    /** The nearest plain epic above it, through whatever lies between. */
    const parentOf = (row: WorkRow): string | null => {
      const seen = new Set<string>([row.id]);
      for (let cursor = row.parent_id; cursor !== null && !seen.has(cursor); cursor = work.rows.get(cursor)?.parent_id ?? null) {
        if (plainIds.has(cursor)) return cursor;
        seen.add(cursor);
      }
      return null;
    };
    const since = activitySince(today);
    const research = new Set<string>();
    for (const [recordId, ids] of facts.explorations) if (!records.get(recordId)?.voided) for (const id of ids) research.add(id);
    const milestones = this.plainMilestones();
    /** The nearest of it and its ancestors that `test` holds, through whatever lies between. */
    const nearest = <T>(row: WorkRow, test: (id: string) => T | undefined): T | undefined => {
      const seen = new Set<string>();
      for (let cursor: string | null = row.id; cursor !== null && !seen.has(cursor); cursor = work.rows.get(cursor)?.parent_id ?? null) {
        const hit = test(cursor);
        if (hit !== undefined) return hit;
        seen.add(cursor);
      }
      return undefined;
    };
    return plain.map((row) => {
      const measured = this.measure([row.id], work, categoryOf);
      const scheduled = row.plan_horizon_id !== null && horizonDates.has(row.plan_horizon_id) ? row.plan_horizon_id : null;
      const category = categoryOf(row.status);
      const finished = category === "done" || category === "cancelled";
      const activity = this.activityOf([row.id], work, categoryOf, row.updated_at, since);
      return {
        id: row.id,
        identifier: row.identifier,
        title: row.title,
        kind: row.kind,
        status: row.status,
        plan: null,
        state: plainEpicStateOf(this.subtree(row.id, work.children).map((id) => work.rows.get(id)!), categoryOf),
        parentId: parentOf(row),
        horizonId: scheduled ?? membership.get(row.id)?.id ?? null,
        leaves: measured.leaves,
        doneLeaves: measured.done,
        progress: measured.progress ?? 0,
        percent: measured.leaves > 0 ? (unitPercent({ done: measured.done, total: measured.leaves }) ?? 0) : measured.progress === 1 ? 100 : 0,
        actual: { start: measured.start, end: measured.end },
        lastActivityAt: activity.lastActivityAt,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        ...voidMark(row),
        underway: activity.underway,
        activeWork: activity.activeWork,
        moving: activity.moving,
        actions:
          row.voided_at !== null
            ? []
            : [
                {
                  id: "schedule",
                  label: IDEA_ACTIONS.schedule.label,
                  who: IDEA_ACTIONS.schedule.who,
                  ...(finished ? { disabledReason: `${row.identifier} is ${row.status}: a finished epic keeps the horizon it finished on.` } : {}),
                },
              ],
        milestone: nearest(row, (id) => milestones.get(id)) ?? null,
        researchOnly: nearest(row, (id) => (research.has(id) ? true : undefined)) ?? false,
      };
    });
  }

  /**
   * Each issue put in a plain milestone by hand (a milestone that is not a horizon, and not
   * cancelled), to the milestone: the other axis a feature list names beside its horizon.
   */
  private plainMilestones(): Map<string, { id: string; identifier: string; title: string }> {
    const rows = this.store
      .stmt(
        `SELECT m.issue_id, i.id, i.identifier, i.title FROM milestone_members m JOIN issues i ON i.id = m.milestone_id
          WHERE i.kind = '${MILESTONE_KIND}' AND i.plan_rank IS NULL AND ${visibleSql(this.db, "i")}
            AND i.status NOT IN (SELECT id FROM workspace_statuses WHERE category = 'cancelled')`,
      )
      .all() as Array<{ issue_id: string; id: string; identifier: string; title: string }>;
    return new Map(rows.map((row) => [row.issue_id, { id: row.id, identifier: row.identifier, title: row.title }]));
  }

  /**
   * Where the work under `roots` stands (`FeatureActivity`): underway while an open leaf under them
   * is in progress, in review or awaiting approval, or checked out; the ticket that makes it so,
   * a checked-out one first, then the most recently changed; and the newest change, no older than `floor`.
   */
  private activityOf(roots: Iterable<string>, work: PlanFacts["work"], categoryOf: (status: string) => StatusCategory | null, floor: string, since: string): FeatureActivity {
    let lastActivityAt = floor;
    let active: WorkRow | null = null;
    const seen = new Set<string>();
    for (const root of roots) {
      if (!work.rows.has(root)) continue;
      for (const id of this.subtree(root, work.children)) {
        if (seen.has(id)) continue;
        seen.add(id);
        const row = work.rows.get(id)!;
        if (row.updated_at > lastActivityAt) lastActivityAt = row.updated_at;
        if ((work.children.get(id) ?? []).length > 0) continue;
        const category = categoryOf(row.status);
        if (category === "done" || category === "cancelled") continue;
        if (!((category !== null && UNDERWAY_CATEGORIES.has(category)) || row.checkout_agent !== null)) continue;
        const better =
          active === null ||
          (row.checkout_agent !== null && active.checkout_agent === null) ||
          ((row.checkout_agent !== null) === (active.checkout_agent !== null) && (row.updated_at > active.updated_at || (row.updated_at === active.updated_at && row.id < active.id)));
        if (better) active = row;
      }
    }
    const underway = active !== null;
    return {
      underway,
      activeWork: active === null ? null : { ref: active.identifier, agent: active.checkout_agent ?? active.assignee, status: active.status },
      moving: underway || lastActivityAt >= since,
      lastActivityAt,
    };
  }

  /** The newest `updated_at` among the roots and everything beneath them, no older than `floor`. */
  private lastActivity(roots: Iterable<string>, work: PlanFacts["work"], floor: string): string {
    let newest = floor;
    for (const root of roots) {
      if (!work.rows.has(root)) continue;
      for (const id of this.subtree(root, work.children)) {
        const at = work.rows.get(id)!.updated_at;
        if (at > newest) newest = at;
      }
    }
    return newest;
  }

  /**
   * What the rail lists under Features: the started features with work moving
   * (`allStartedFeatures`), plan records and plain epics both, newest activity first, at most
   * `limit`, and how many more there are. Read from the plan's facts alone, never the records' documents, so it costs a
   * constant number of reads whatever the plan holds. Empty while planning is not set up.
   */
  startedFeatures(limit = RAIL_FEATURE_LIMIT): StartedFeatures {
    return this.store.readScope(() => {
      if (!this.enabled()) return { features: [], more: 0 };
      const all = this.allStartedFeatures();
      return { features: all.slice(0, limit), more: Math.max(0, all.length - limit) };
    });
  }

  /**
   * Every started feature the rail lists, newest activity first; `startedFeatures` caps it. Only a
   * feature whose work is moving is listed: an open leaf under it in progress, in review or awaiting
   * approval, or checked out, or any change under it in the last `RAIL_ACTIVITY_DAYS` days. A
   * started feature with nothing moving (stalled since long ago) is left to Features. One beneath
   * another listed feature (a record or a plain epic, at any depth) is that one's work and is left
   * to it; beneath one that is not listed, it is listed itself.
   */
  allStartedFeatures(): StartedFeature[] {
    return this.store.readScope(() => {
      if (!this.enabled()) return [];
      const facts = this.facts();
      const { rows, byId, work, categoryOf, records } = facts;
      const { rolledWork, rolledPlanned, rolledDelivered } = this.rollup(facts);
      const plain = this.plainEpics();
      const since = new Date(this.clock().getTime() - RAIL_ACTIVITY_DAYS * 86_400_000).toISOString();
      /** An open leaf under it underway or checked out: a ticket being worked, not a status set on a parent. */
      const underway = (roots: Iterable<string>): boolean => {
        for (const root of roots) {
          if (!work.rows.has(root)) continue;
          for (const id of this.subtree(root, work.children)) {
            if ((work.children.get(id) ?? []).length > 0) continue;
            const row = work.rows.get(id)!;
            const category = categoryOf(row.status);
            if (category === "done" || category === "cancelled") continue;
            if ((category !== null && UNDERWAY_CATEGORIES.has(category)) || row.checkout_agent !== null) return true;
          }
        }
        return false;
      };
      const candidates: StartedFeature[] = [];
      for (const row of rows) {
        if (records.get(row.id)!.state !== "started") continue;
        const workIds = [...rolledWork(row.id)];
        const lastActivityAt = this.lastActivity(workIds, work, row.updated_at);
        if (lastActivityAt < since && !underway(workIds)) continue;
        const measured = this.measure(workIds.filter((id) => work.rows.has(id)), work, categoryOf);
        const rolled = units(measured.done + rolledDelivered(row.id), measured.leaves - measured.done, rolledPlanned(row.id));
        candidates.push({
          id: row.id,
          identifier: shownIdentifier(row.identifier),
          number: ideaNumberOf(row),
          title: row.title,
          percent: unitPercent(rolled) ?? 0,
          lastActivityAt,
        });
      }
      for (const epic of plain) {
        if (epic.state !== "started") continue;
        if (epic.lastActivityAt < since && !underway([epic.id])) continue;
        candidates.push({ id: epic.id, identifier: epic.identifier, number: null, title: epic.title, percent: epic.percent, lastActivityAt: epic.lastActivityAt });
      }
      const listed = new Set(candidates.map((feature) => feature.id));
      /** A listed feature above it, through whatever lies between: records, plain epics and tasks alike. */
      const underListed = (id: string): boolean => {
        const seen = new Set<string>([id]);
        for (let cursor = byId.get(id)?.parent_id ?? work.rows.get(id)?.parent_id ?? null; cursor !== null && !seen.has(cursor); cursor = byId.get(cursor)?.parent_id ?? work.rows.get(cursor)?.parent_id ?? null) {
          if (listed.has(cursor)) return true;
          seen.add(cursor);
        }
        return false;
      };
      return candidates.filter((feature) => !underListed(feature.id)).sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt) || a.id.localeCompare(b.id));
    });
  }

  private horizonView(row: HorizonRow, ideas: readonly IdeaView[], facts: PlanFacts, represented?: ReadonlySet<string>): HorizonView {
    const on = ideas.filter((idea) => idea.horizonId === row.id && idea.stage !== "dropped");
    const lateCount = on.filter((idea) => idea.late).length;
    const { members, memberCount, openWork: open, held, queued, awaitingApproval, archived, reopened } = this.horizonActivity(row, facts);
    let otherWorkCount = 0;
    let openOtherWorkCount = 0;
    if (represented) {
      for (const [id, isOpen] of members) {
        if (represented.has(id)) continue;
        otherWorkCount++;
        if (isOpen) openOtherWorkCount++;
      }
    }
    const accounting = this.accountingIn(facts, row.id);
    // Its status never derives done while a record it carries holds it (`heldByPlan`).
    const shipped = this.store.categoryOf(row.status) === "done";
    const planSteps = this.stepsIn(facts, row.id);
    return {
      id: row.id,
      identifier: row.identifier,
      name: row.title,
      date: row.target_date,
      rank: row.plan_rank ?? 0,
      status: row.status,
      shipped,
      memberCount,
      ...(represented && { otherWorkCount, openOtherWorkCount }),
      ideaCount: on.length,
      lateCount,
      notStartedCount: on.filter((idea) => idea.notStarted).length,
      shippedCount: on.filter((idea) => idea.stage === "shipped").length,
      units: accounting.units,
      unsizedCount: accounting.unsizedCount,
      records: accounting.records,
      progress: accounting.progress,
      percent: accounting.percent,
      complete: accounting.complete,
      runMode: isRunMode(row.plan_run_mode) ? row.plan_run_mode : null,
      goal: row.acceptance_criteria ? (JSON.parse(row.acceptance_criteria) as string[]) : [],
      awaitingApproval,
      late: lateCount > 0,
      ...horizonLifecycle({ shipped, openWork: open, queued, held, awaitingApproval, archived }),
      planSteps,
      needsYou: planSteps.filter((step) => step.who === "person").length,
      openWork: open,
      held,
      queued,
      archived,
      effectivelyArchived: archived && !reopened,
      reopened,
      shippedAt: shipped ? row.completed_at : null,
    };
  }

  /** A horizon's plan steps in plan order, from the records it carries. */
  private stepsIn(facts: PlanFacts, horizonId: string): PlanStep[] {
    const steps = this.stepsOn(facts, this.today());
    const carried = facts.rows.filter((row) => facts.carrier.get(row.id) === horizonId);
    return orderPlanSteps(carried.map((row) => ({ id: row.id, rank: row.plan_rank ?? 0, parentId: row.parent_id, step: steps.get(row.id) ?? null })));
  }

  /**
   * A horizon's units (design/plan.md, "Accounting"): the ticket leaves its milestone counts, and
   * the planned units of every non-dropped record it carries. What the plan's horizon, the
   * milestone view of it and every surface over either read. `tickets` is the caller's own count
   * of those leaves, when it has one; derived once per state of the database either way.
   */
  accountingOf(horizonId: string, tickets?: MilestoneProgress): HorizonAccounting {
    return this.accountingIn(this.facts(), horizonId, tickets);
  }

  private accountingIn(facts: PlanFacts, horizonId: string, tickets?: MilestoneProgress): HorizonAccounting {
    const known = facts.accounting.get(horizonId);
    if (known) return known;
    const counted = horizonAccounting(tickets ?? this.store.milestones().leafProgress(horizonId), facts.carried.get(horizonId) ?? []);
    facts.accounting.set(horizonId, counted);
    return counted;
  }

  /**
   * How many records keep this horizon from shipping (design/plan.md, "Accounting"): those it
   * carries that are not dropped, not shipped and not an umbrella (`holdsHorizon`). Read by the
   * horizon's status derivation in both flag states, from the plan's facts.
   */
  holdOf(horizonId: string): number {
    return (this.facts().carried.get(horizonId) ?? []).filter((record) => record.holds).length;
  }

  heldByPlan(horizonId: string): boolean {
    return this.holdOf(horizonId) > 0;
  }

  /**
   * What a listed horizon's status is derived from beside its members: each one's hold. The
   * store compares it, with the horizons' statuses and members, against what it last settled,
   * so a write or a pull that changed none of it re-derives nothing (`rederivePlanHolds`).
   */
  holdsByHorizon(): Map<string, number> {
    const facts = this.facts();
    return new Map(facts.horizons.map((row) => [row.id, (facts.carried.get(row.id) ?? []).filter((record) => record.holds).length]));
  }

  /** One horizon's plan steps in plan order (`plan-steps.ts`); [] while planning is not set up, or for an issue that is not a horizon. */
  planStepsOf(horizonId: string): PlanStep[] {
    return this.pickupSteps([horizonId]);
  }

  /**
   * The plan steps a pickup answer carries (design/plan.md, "Plan steps"): those of the horizon it
   * is scoped to, of the horizon of the ticket it answers, and, unscoped, of every queued horizon;
   * each horizon once, in the plan's horizon order. Undefined while planning is not set up, so the answer
   * carries no field at all.
   */
  pickupPlanSteps(input: { scope: string | null; next: string | null }): PlanStep[] | undefined {
    if (!this.enabled()) return undefined;
    const wanted: string[] = [];
    if (input.scope !== null) wanted.push(input.scope);
    else {
      const queued = this.store.stmt("SELECT issue_id FROM queue_entries").all() as Array<{ issue_id: string }>;
      wanted.push(...queued.map((row) => row.issue_id));
    }
    if (input.next !== null) {
      const horizon = this.horizonsOf([input.next]).get(input.next);
      if (horizon) wanted.push(horizon.id);
    }
    return this.pickupSteps(wanted);
  }

  /** The steps of each horizon named (anything else is skipped), in the plan's horizon order. */
  private pickupSteps(horizonIds: Iterable<string>): PlanStep[] {
    if (!this.enabled()) return [];
    const wanted = new Set(horizonIds);
    if (wanted.size === 0) return [];
    const facts = this.facts();
    return facts.horizons.filter((row) => wanted.has(row.id)).flatMap((row) => this.stepsIn(facts, row.id));
  }

  /** Both views read the same lifecycle. Work placed elsewhere by hand still holds its
   * scheduled horizon open, but is only counted as a member where it was placed. */
  private horizonActivity(row: HorizonRow, facts: PlanFacts) {
    if (!facts.activity) {
      const activity = new Map(facts.horizons.map(h => [h.id, { members: new Map<string, boolean>(), openWork: 0 }]));
      const work = this.store.stmt(`SELECT m.milestone_id, m.issue_id, i.status, m.member FROM (
          SELECT milestone_id, issue_id, 1 AS member FROM milestone_members
          UNION ALL
          SELECT p.milestone_id, p.issue_id, m.issue_id IS NULL AS member
            FROM plan_members p LEFT JOIN milestone_members m ON m.issue_id = p.issue_id
            WHERE m.milestone_id IS NULL OR m.milestone_id <> p.milestone_id
        ) m JOIN issues i ON i.id = m.issue_id WHERE ${visibleSql(this.db, "i")}`)
        .all() as Array<{ milestone_id: string; issue_id: string; status: string; member: number }>;
      for (const item of work) {
        const counts = activity.get(item.milestone_id);
        if (!counts) continue;
        const open = !isResolvedCategory(facts.categoryOf(item.status));
        if (item.member) counts.members.set(item.issue_id, open);
        if (open) counts.openWork++;
      }
      facts.activity = activity;
    }
    const { members, openWork } = facts.activity.get(row.id)!;
    const held = (facts.carried.get(row.id) ?? []).filter(record => record.holds).length;
    const queued = row.queued === 1;
    const awaitingApproval = row.gate_state === "pending";
    const archived = row.plan_archived === 1;
    const reopened = archived && (openWork > 0 || held > 0 || awaitingApproval || queued);
    return { members, memberCount: members.size, openWork, held, queued, awaitingApproval, archived, reopened };
  }

  /** Roadmap milestones with delivery work or a delivery commitment. No per-horizon
   * plan views, forecasts or document reads are needed to select snapshot owners. */
  deliveryHorizons() {
    const facts = this.facts();
    const counts = new Map(facts.horizons.map(h => [h.id, {
      ideaCount: 0, featureCount: facts.carried.get(h.id)?.length ?? 0,
    }]));
    for (const record of facts.records.values()) {
      if (record.horizonId && record.stage !== "dropped") counts.get(record.horizonId)!.ideaCount++;
    }
    for (const epic of this.plainEpics()) {
      if (epic.horizonId && epic.state !== "dropped") counts.get(epic.horizonId)!.featureCount++;
    }
    const horizons = new Map<string, RoadmapMilestone>();
    for (const row of facts.horizons) {
      const activity = this.horizonActivity(row, facts);
      const { archived, reopened, memberCount, queued } = activity;
      const { ideaCount, featureCount } = counts.get(row.id)!;
      if (!isResolvedCategory(facts.categoryOf(row.status)) && !reopened) {
        if (archived) continue;
        const hasGoal = row.acceptance_criteria && (JSON.parse(row.acceptance_criteria) as string[]).length > 0;
        if (row.target_date === null && !featureCount && !memberCount && !queued && !hasGoal) continue;
      }
      const { state, actions } = horizonLifecycle({ ...activity, shipped: facts.categoryOf(row.status) === "done" });
      const queue = actions.find(action => action.id === "queue");
      const queueDisabledReason = queue ? queue.disabledReason : state === "shipped" ? "This milestone has shipped." : "No open work to queue.";
      horizons.set(row.id, { rank: row.plan_rank!, archived, reopened, ideaCount, featureCount, ...(queueDisabledReason && { queueDisabledReason }) });
    }
    return horizons;
  }

  /**
   * Every tracker issue that stands (never an unpromoted idea, nor a voided one), read once per
   * view: the work's subtrees come from this. `voided` holds the voided records, ideas included,
   * each with what is above it. `children` counts nothing beneath one, as a milestone does; a row
   * that sits there all the same names the nearest ancestor that stands as its parent.
   */
  private work(): { rows: Map<string, WorkRow>; children: Map<string, string[]>; voided: Map<string, string | null>; allIds: Set<string> } {
    const all = this.store.stmt(`SELECT id, identifier, title, kind, status, parent_id, started_at, completed_at, cancelled_at, created_at, updated_at, plan_horizon_id, checkout_agent, assignee, origin_kind, origin_id, voided_at, voided_by, void_reason, void_root, ${voidedSql(this.db)} AS hidden FROM issues`)
      .all() as unknown as Array<WorkRow & { hidden: number }>;
    const rows = new Map<string, WorkRow>();
    const children = new Map<string, string[]>();
    const voided = new Map<string, string | null>();
    const allIds = new Set<string>();
    for (const row of all) {
      allIds.add(row.id);
      if (row.hidden === 1) voided.set(row.id, row.parent_id);
      else if (!isPlanKind(row.kind)) rows.set(row.id, row);
    }
    for (const row of rows.values()) {
      if (row.parent_id === null || !rows.has(row.parent_id)) continue;
      const list = children.get(row.parent_id) ?? [];
      list.push(row.id);
      children.set(row.parent_id, list);
    }
    for (const row of rows.values()) row.parent_id = standingAbove(row.parent_id, voided);
    return { rows, children, voided, allIds };
  }

  private subtree(root: string, children: Map<string, string[]>): string[] {
    const ids = new Set<string>();
    this.includeWork(ids, [root], children);
    return [...ids];
  }

  private includeWork(seen: Set<string>, roots: readonly string[], children: Map<string, string[]>): void {
    const stack = [...roots];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const child of children.get(id) ?? []) stack.push(child);
    }
  }

  /** Progress and dates over a set of roots, each leaf counted once. */
  private measure(
    roots: readonly string[],
    work: ReturnType<PlanStore["work"]>,
    categoryOf: (status: string) => StatusCategory | null = (status) => this.store.categoryOf(status),
  ): { leaves: number; done: number; resolved: number; start: string | null; end: string | null; progress: number | null } {
    const live = roots.filter((id) => work.rows.has(id));
    if (live.length === 0) return { leaves: 0, done: 0, resolved: 0, start: null, end: null, progress: null };
    const nodes = new Set<string>();
    for (const root of live) for (const id of this.subtree(root, work.children)) nodes.add(id);
    let leaves = 0;
    let done = 0;
    let start: string | null = null;
    let end: string | null = null;
    for (const id of nodes) {
      const row = work.rows.get(id)!;
      if (row.started_at && (start === null || row.started_at < start)) start = row.started_at;
      const finished = row.completed_at ?? row.cancelled_at;
      if (finished && (end === null || finished > end)) end = finished;
      if ((work.children.get(id) ?? []).length > 0) continue;
      const category = categoryOf(row.status);
      if (category === "cancelled") continue;
      leaves += 1;
      if (category === "done") done += 1;
    }
    const resolved = live.filter((id) => isResolvedCategory(categoryOf(work.rows.get(id)!.status))).length;
    const allResolved = resolved === live.length;
    const progress = leaves > 0 ? done / leaves : allResolved ? 1 : 0;
    return {
      leaves,
      done,
      resolved,
      start: start === null ? null : utcDay(start),
      end: allResolved && end !== null ? utcDay(end) : null,
      progress,
    };
  }

  /**
   * The plan's facts and every record's view, derived once per state of the database: a request
   * that checks a state, writes, and answers the plan and a record's detail rebuilds them only
   * when something changed. The key moves with any change this connection makes
   * (`total_changes()`) and any commit another connection makes (`data_version`); the views are
   * rebuilt too when the day they read dates against moves.
   */
  private facts(): PlanFacts {
    const { changes } = this.store.stmt("SELECT total_changes() AS changes").get() as { changes: number };
    const { data_version: version } = this.store.stmt("PRAGMA data_version").get() as { data_version: number };
    const key = `${changes}:${version}`;
    if (this.viewMemo?.key === key) return this.viewMemo.facts;
    const facts = this.buildPlanFacts();
    this.viewMemo = { key, facts, views: null };
    return facts;
  }

  /** The views a record named by its ref is read among: with the voided ones only when it is one, which a person restores from there. */
  private viewsFor(id: string, facts: PlanFacts, today: string): IdeaView[] {
    return facts.records.get(id)?.voided ? this.everyView(facts, today) : this.viewsOf(facts, today);
  }

  /** The views of the records that stand, from the facts the memo holds (`facts()` was just read). */
  private viewsOf(facts: PlanFacts, today: string): IdeaView[] {
    const memo = this.viewMemo!;
    if (memo.views?.today === today) return memo.views.list;
    const list = this.buildIdeaViews(today, facts);
    memo.views = { today, list, voided: null };
    return list;
  }

  /** {@link viewsOf} with the voided records in their places, which only a read that asks for them builds. */
  private everyView(facts: PlanFacts, today: string): IdeaView[] {
    const byId = new Map([...this.viewsOf(facts, today), ...this.voidedViews(facts, today)].map((view) => [view.id, view]));
    return facts.rows.map((row) => byId.get(row.id)!);
  }

  /** The views of the voided records alone. */
  private voidedViews(facts: PlanFacts, today: string): IdeaView[] {
    this.viewsOf(facts, today);
    return (this.viewMemo!.views!.voided ??= this.buildIdeaViews(today, facts, true));
  }

  private viewMemo: { key: string; facts: PlanFacts; views: { today: string; list: IdeaView[]; voided: IdeaView[] | null } | null } | null = null;

  private buildPlanFacts(): PlanFacts {
    const categories = new Map(this.store.getStatuses().map((status) => [status.id, status.category]));
    const categoryOf = (status: string): StatusCategory | null => categories.get(status) ?? null;
    const rows = this.recordRows(new Set([...categories.keys()].filter((status) => isResolvedCategory(categoryOf(status)))));
    const byId = new Map(rows.map((row) => [row.id, row]));
    const work = this.work();
    const { voided: gone } = work;
    // A record left out of the plan does not take what sits beneath it along: an idea another device
    // filed under a voided one reads as under the nearest one that stands, whose rollup and horizon
    // reach it through the voided one as through a dropped one. It is no sub-idea of that one.
    const lifted = new Set<string>();
    for (const row of rows) {
      if (row.parent_id === null || gone.has(row.id) || !gone.has(row.parent_id)) continue;
      row.parent_id = standingAbove(row.parent_id, gone);
      lifted.add(row.id);
    }
    const childIds = new Map<string, string[]>();
    for (const row of rows) {
      if (row.parent_id === null || !byId.has(row.parent_id)) continue;
      // A voided sub-idea is none of its parent's; beneath a voided record it is still what went with it.
      if (gone.has(row.id) && !gone.has(row.parent_id)) continue;
      const list = childIds.get(row.parent_id) ?? [];
      list.push(row.id);
      childIds.set(row.parent_id, list);
    }
    const horizons = this.horizonRows();
    const horizonDates = new Map(horizons.map((row) => [row.id, row.target_date]));
    // What a voided record leaves behind (another device named it while this one voided it) is no part of one that stands.
    const standing = (edges: Map<string, string[]>): Map<string, string[]> =>
      gone.size === 0 ? edges : new Map([...edges].map(([id, others]) => [id, gone.has(id) ? others : others.filter((other) => !gone.has(other))]));
    const planLinks = allPlanLinks(this.db);
    const [links, explorations] = [standing(planLinks.delivery), standing(planLinks.exploration)];
    const breakdowns = planRowsByRecord(this.db);
    // Its own facts first: a record's size reads whether its sub-records are dropped.
    const records = new Map<string, RecordFacts>();
    for (const row of rows) {
      const promoted = row.kind !== IDEA_KIND;
      const ownLinks = links.get(row.id) ?? [];
      // Its own state reads its own work only: itself once promoted, and its own links. Linked
      // work whose issue is gone (a rewind, say) still counts, so the state does not slip back.
      const ownWork = [...(promoted ? [row.id] : []), ...ownLinks];
      const ownPresent = ownWork.filter((id) => work.rows.has(id));
      const own = this.measure(ownPresent, work, categoryOf);
      // A voided record counts as a dropped one does: nowhere. One that is open all the same is shown (`voidedSql`).
      const voided = gone.has(row.id);
      const maturity = voided ? "dropped" : readMaturity(row.plan_maturity);
      const horizonId = row.plan_horizon_id !== null && horizonDates.has(row.plan_horizon_id) ? row.plan_horizon_id : null;
      const stage = voided ? "dropped" : deriveStage({
        maturity,
        scheduled: horizonId !== null,
        links: ownWork.length,
        resolvedLinks: own.resolved,
        missingLinks: ownWork.length - ownPresent.length,
        deliveredOn: row.plan_delivered_on,
      });
      records.set(row.id, { promoted, voided, ownLinks, ownWork, ownPresent, own, maturity, horizonId, stage, state: ideaState({ stage, maturity }) });
    }
    const sizes = new Map<string, RecordSizeView>();
    for (const row of rows) {
      const facts = records.get(row.id)!;
      const liveSubRecords = (childIds.get(row.id) ?? []).some((child) => records.get(child)!.stage !== "dropped" && !lifted.has(child));
      const size: RecordSize = {
        work: facts.ownPresent.length > 0 ? { done: facts.own.done, open: facts.own.leaves - facts.own.done } : null,
        rows: breakdowns.get(row.id)?.length ?? 0,
        liveSubRecords,
        delivered: isDelivered(row.plan_delivered_on),
      };
      sizes.set(row.id, { size, own: ownUnits(size) });
    }
    /**
     * The horizon that carries a record: the one it is scheduled on, else its nearest scheduled
     * ancestor's, unless that ancestor is dropped. A sub-idea scheduled on another horizon is
     * carried there, and so is everything beneath it that is scheduled on none.
     */
    const carrierOf = (id: string): string | null => {
      const seen = new Set<string>();
      for (let cursor: string | null = id; cursor !== null && !seen.has(cursor); cursor = byId.get(cursor)?.parent_id ?? null) {
        seen.add(cursor);
        const facts = records.get(cursor);
        if (facts === undefined) return null;
        if (facts.horizonId !== null) return facts.stage === "dropped" ? null : facts.horizonId;
      }
      return null;
    };
    const carried = new Map<string, ScheduledRecord[]>();
    const carrier = new Map<string, string>();
    for (const row of rows) {
      const facts = records.get(row.id)!;
      if (facts.stage === "dropped") continue;
      const horizonId = carrierOf(row.id);
      if (horizonId === null) continue;
      carrier.set(row.id, horizonId);
      const { size, own } = sizes.get(row.id)!;
      const list = carried.get(horizonId) ?? [];
      // Delivered outside the tracker with no own work: its done units are counted by no member's leaf.
      list.push({ state: facts.state, own, liveSubRecords: size.liveSubRecords, holds: holdsHorizon(facts.stage, size), delivered: size.delivered === true && size.work === null });
      carried.set(horizonId, list);
    }
    const blockers = standing(allPlanBlockers(this.db));
    const held = holdsOf(rows, byId, records, blockers);
    let docsCache: Map<string, Map<string, string>> | null = null;
    const planDocs = (): Map<string, Map<string, string>> => (docsCache ??= this.allPlanDocuments());
    let sectionsCache: Map<string, PlanSections> | null = null;
    const sections = (): Map<string, PlanSections> => {
      if (sectionsCache !== null) return sectionsCache;
      const heads = planDocs();
      sectionsCache = new Map(
        rows.map((row) => [row.id, sectionsFrom((key) => heads.get(row.id)?.get(key) ?? null, breakdowns.get(row.id) ?? [])]),
      );
      return sectionsCache;
    };
    const stepInputs = this.stepInputsOf(rows, byId, records, sizes, carrier, held, planDocs, sections);
    let proposals: Map<string, ShapeProposal> | null = null;
    let classifications: Map<string, string> | null = null;
    const classificationsOf = (): Map<string, string> => {
      if (classifications !== null) return classifications;
      classifications = new Map<string, string>();
      for (const [issueId, docs] of planDocs()) {
        const body = (docs.get(CLASSIFY_KEY) ?? "").trim();
        if (body !== "") classifications.set(issueId, body);
      }
      return classifications;
    };
    return { rows, byId, childIds, horizons, horizonDates, work, links, explorations, blockers, held, proposals: () => (proposals ??= this.proposals()), classifications: classificationsOf, breakdowns, planDocs, sections, categoryOf, records, sizes, carried, carrier, stepInputs, steps: null, accounting: new Map(), plainEpics: null };
  }

  /** Every plan record's standing plan documents in one statement, reused by both steps and views. */
  private allPlanDocuments(): Map<string, Map<string, string>> {
    const keys = [
      BRIEF_KEY,
      QUESTIONS_KEY,
      DECISIONS_KEY,
      DELIVERED_NOTE_KEY,
      SHAPE_PROPOSAL_KEY,
      CLASSIFY_KEY,
      ...DOCUMENT_SECTIONS.map((name) => SECTION_KEYS[name]),
    ];
    const heads = new Map<string, Map<string, string>>();
    for (const row of this.store
      .stmt(
        `SELECT d.issue_id, d.key, r.body FROM documents d
           JOIN document_revisions r ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
          WHERE d.key IN (${keys.map(() => "?").join(", ")}) AND ${standingSql(this.db)} AND d.issue_id IN (SELECT id FROM issues WHERE plan_maturity IS NOT NULL)`,
      )
      .all(...keys) as Array<{ issue_id: string; key: string; body: string }>) {
      let docs = heads.get(row.issue_id);
      if (!docs) heads.set(row.issue_id, (docs = new Map<string, string>()));
      docs.set(row.key, row.body);
    }
    return heads;
  }

  /** Every record's standing proposal to be marked shaped, in one statement: an emptied one is none. */
  private proposals(): Map<string, ShapeProposal> {
    const out = new Map<string, ShapeProposal>();
    for (const row of this.store.stmt(`SELECT d.issue_id, r.body, r.author, r.created_at FROM documents d
           JOIN document_revisions r ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
          WHERE d.key = ? AND ${standingSql(this.db)} AND trim(r.body) <> ''`)
      .all(SHAPE_PROPOSAL_KEY) as Array<{ issue_id: string; body: string; author: string | null; created_at: string }>) {
      out.set(row.issue_id, { by: row.author, at: row.created_at, note: row.body.trim() === PROPOSAL_DEFAULT_NOTE ? null : row.body.trim() });
    }
    return out;
  }

  /**
   * What each carried record's plan step reads (design/plan.md, "Plan steps"), from the facts and
   * one read of every plan record's plan documents: a horizon's steps cost a constant, whatever it
   * carries.
   */
  private stepInputsOf(
    rows: readonly PlanRow[],
    byId: ReadonlyMap<string, PlanRow>,
    records: ReadonlyMap<string, RecordFacts>,
    sizes: ReadonlyMap<string, RecordSizeView>,
    carrier: ReadonlyMap<string, string>,
    held: ReadonlyMap<string, IdeaHold>,
    planDocs: () => Map<string, Map<string, string>>,
    getSections: () => Map<string, PlanSections>,
  ): Map<string, Omit<PlanStepInput, "today">> {
    const out = new Map<string, Omit<PlanStepInput, "today">>();
    if (carrier.size === 0) return out;
    const heads = planDocs();
    const sectionsOf = getSections();
    const dependsOn = dependencyResolver(
      rows.filter((row) => !records.get(row.id)!.voided).map((row) => ({ id: row.id, identifier: shownIdentifier(row.identifier), title: row.title, rowKeys: sectionsOf.get(row.id)!.breakdown.map((entry) => entry.key), parentId: row.parent_id })),
    );
    /** The day a record may start: its own planned start, else its nearest ancestor's. */
    const startOf = (id: string): string | null => {
      const seen = new Set<string>();
      for (let cursor = byId.get(id); cursor !== undefined && !seen.has(cursor.id); cursor = cursor.parent_id === null ? undefined : byId.get(cursor.parent_id)) {
        seen.add(cursor.id);
        // A dropped or shipped ancestor's start holds nothing, as a dropped dependency holds nothing.
        const stage = cursor.id === id ? null : records.get(cursor.id)?.stage;
        if (stage === "dropped" || stage === "shipped") continue;
        if (cursor.plan_start !== null) return cursor.plan_start;
      }
      return null;
    };
    for (const [id, horizonId] of carrier) {
      const row = byId.get(id)!;
      const { ownWork, maturity, horizonId: scheduledOn, state } = records.get(id)!;
      const sections = sectionsOf.get(id)!;
      const questions = parseQuestions(heads.get(id)?.get(QUESTIONS_KEY) ?? null);
      const subIdea = sizes.get(id)!.size.liveSubRecords;
      const parentId = row.parent_id !== null && byId.has(row.parent_id) ? row.parent_id : null;
      out.set(id, {
        id,
        ref: shownIdentifier(row.identifier) ?? id,
        title: row.title,
        parentId,
        parentTitle: parentId === null ? null : byId.get(parentId)!.title,
        horizonId,
        scheduled: scheduledOn !== null,
        state,
        maturity,
        proposed: (heads.get(id)?.get(SHAPE_PROPOSAL_KEY) ?? "").trim() !== "",
        classify: (heads.get(id)?.get(CLASSIFY_KEY) ?? "").trim() || null,
        ownWork: ownWork.length > 0,
        openQuestions: questions.filter((q) => !q.resolved && !q.deferred).map((q) => q.text),
        gate: () => shapedGate(sections, questions, { subIdea }),
        // Only a shaped record with no own work reads it, and that one is held to the gate as its view is.
        planIncomplete: maturity === "shaped" && state === "shaped" ? shapedGate(sections, questions, { subIdea }) : [],
        start: startOf(id),
        // The records it is blocked by (its own and its ancestors'), then the ones its text names.
        dependsOn: [
          ...(held.get(id)?.blockers ?? []),
          ...dependsOn(id, sections).flatMap((dep) => {
            const facts = records.get(dep);
            return facts === undefined ? [] : [{ id: dep, title: byId.get(dep)!.title, state: facts.state }];
          }),
        ].filter((dep, index, all) => all.findIndex((other) => other.id === dep.id) === index),
        parents: held.get(id)?.parents ?? [],
        blockerIds: (held.get(id)?.blockers ?? []).map((blocker) => blocker.id),
      });
    }
    return out;
  }

  /** The carried records' plan steps on `today`, derived once per state of the database and day. */
  private stepsOn(facts: PlanFacts, today: string): Map<string, PlanStep> {
    if (facts.steps?.today === today) return facts.steps.byRecord;
    const byRecord = new Map<string, PlanStep>();
    for (const [id, input] of facts.stepInputs) {
      const step = planStepOf({ ...input, today });
      if (step !== null) byRecord.set(id, step);
    }
    /**
     * The waiting records beneath one, which its Scaffold would build too. A sub-idea that is held
     * (`heldBy`) is left out of its parent's Scaffold, which would then make the parent without it:
     * the parent waits for it all the same.
     */
    const waitingBeneath = (id: string, seen = new Set<string>()): PlanStep[] =>
      (facts.childIds.get(id) ?? []).flatMap((child) => {
        if (seen.has(child)) return [];
        seen.add(child);
        const step = byRecord.get(child);
        return [...(step?.need === "wait" ? [step] : []), ...waitingBeneath(child, seen)];
      });
    for (const [id, step] of byRecord) {
      if (step.need !== "scaffold") continue;
      const waiting = waitingBeneath(id);
      if (waiting.length > 0) byRecord.set(id, heldBySubIdeas(step, waiting));
    }
    facts.steps = { today, byRecord };
    return byRecord;
  }

  /**
   * What a record's rollup reads, from the facts alone: the work it stands for (itself once
   * promoted, its links and its sub-records' work), the planned units of it and every non-dropped
   * record beneath it, and the done units of those delivered outside the tracker with no own work.
   * The records' views and the rail's started features read the same rollup, so both print the
   * same percent.
   */
  private rollup(facts: PlanFacts): {
    rolledWork: (id: string) => Set<string>;
    rolledPlanned: (id: string) => number;
    rolledDelivered: (id: string) => number;
  } {
    const { byId, childIds, links, records, sizes } = facts;
    /** The work a record stands for: itself once promoted, its links, and its sub-records' work. */
    const rolledWork = (id: string, seen = new Set<string>()): Set<string> => {
      const out = new Set<string>();
      if (seen.has(id)) return out;
      seen.add(id);
      const row = byId.get(id);
      if (!row) return out;
      if (row.kind !== IDEA_KIND && records.get(id)!.stage !== "dropped") out.add(row.id);
      for (const link of links.get(row.id) ?? []) out.add(link);
      for (const child of childIds.get(id) ?? []) for (const item of rolledWork(child, seen)) out.add(item);
      return out;
    };
    /** Planned units of a record and every non-dropped record beneath it. */
    const rolledPlanned = (id: string, seen = new Set<string>()): number => {
      if (seen.has(id)) return 0;
      seen.add(id);
      const own = records.get(id)!.stage === "dropped" ? 0 : sizes.get(id)!.own.planned;
      return own + (childIds.get(id) ?? []).reduce((sum, child) => sum + rolledPlanned(child, seen), 0);
    };
    /** Done units of records delivered outside the tracker with no own work, itself and beneath it: no ticket leaf counts those. */
    const rolledDelivered = (id: string, seen = new Set<string>()): number => {
      if (seen.has(id)) return 0;
      seen.add(id);
      const { size, own } = sizes.get(id)!;
      const ownDone = records.get(id)!.stage !== "dropped" && size.delivered === true && size.work === null ? own.done : 0;
      return ownDone + (childIds.get(id) ?? []).reduce((sum, child) => sum + rolledDelivered(child, seen), 0);
    };
    return { rolledWork: (id) => rolledWork(id), rolledPlanned: (id) => rolledPlanned(id), rolledDelivered: (id) => rolledDelivered(id) };
  }

  /** What {@link scaffoldScope} asks, from the facts and sections already read: the offer costs no statement. */
  private scaffoldFacts(facts: PlanFacts, rowsOf: (id: string) => ReadonlyArray<{ id: string }>): Parameters<typeof scaffoldScope<PlanRow>>[1] {
    const { work, byId } = facts;
    const named = new Set<string>();
    for (const row of work.rows.values()) if (row.origin_kind === SCAFFOLD_ORIGIN_KIND && row.origin_id !== null) named.add(row.origin_id.slice(0, row.origin_id.indexOf("/")));
    return {
      childrenOf: (id) => (work.children.get(id) ?? []).flatMap((child) => byId.get(child) ?? []),
      // One an earlier build made carries no origin: its id says so.
      hasTasks: (id) => named.has(id) || rowsOf(id).some((row) => work.rows.get(scaffoldTaskId(id, row.id, 0))?.origin_kind === "manual"),
      hasRows: (id) => rowsOf(id).length > 0,
    };
  }

  /** The views of the records that stand, or of the voided ones alone: a read that leaves those out pays nothing for them. */
  private buildIdeaViews(today: string, facts: PlanFacts, voidedOnes = false): IdeaView[] {
    const { byId, childIds, horizonDates, work, categoryOf, records, sizes } = facts;
    const { rolledWork, rolledPlanned, rolledDelivered } = this.rollup(facts);
    const rows = facts.rows.filter((row) => records.get(row.id)!.voided === voidedOnes);
    const heads = rows.length === 0 ? new Map<string, Map<string, string>>() : facts.planDocs();
    const docBody = (id: string, key: string): string | null => heads.get(id)?.get(key) ?? null;
    // Every record's sections first: a depends-on cell may name a row of another record's breakdown.
    const sectionsOf = rows.length === 0 ? new Map<string, PlanSections>() : facts.sections();
    const dependsOn = dependencyResolver(
      rows.map((row) => ({ id: row.id, identifier: shownIdentifier(row.identifier), title: row.title, rowKeys: sectionsOf.get(row.id)!.breakdown.map((entry) => entry.key), parentId: row.parent_id })),
    );
    const steps = this.stepsOn(facts, today);
    const scaffoldFacts = this.scaffoldFacts(facts, (id) => sectionsOf.get(id)?.breakdown ?? []);
    const since = activitySince(today);
    return rows.map((row) => {
      const { promoted, voided, ownLinks, ownWork, maturity, horizonId, stage, state } = records.get(row.id)!;
      const sized = sizes.get(row.id)!;
      const sections = sectionsOf.get(row.id)!;
      const questions = parseQuestions(docBody(row.id, QUESTIONS_KEY));
      const delivered = isDelivered(row.plan_delivered_on) ? { on: row.plan_delivered_on, note: docBody(row.id, DELIVERED_NOTE_KEY) || null } : null;
      // The rollup adds its sub-records' work: what the record displays, never its state.
      const rec = records.get(row.id)!;
      const workIds = [...rolledWork(row.id)];
      const present = workIds.filter((id) => work.rows.has(id));
      const hasSubRecords = (childIds.get(row.id)?.length ?? 0) > 0;
      const measured = !hasSubRecords && stage !== "dropped" && workIds.length === ownWork.length ? rec.own : this.measure(present, work, categoryOf);
      const rolled = units(measured.done + rolledDelivered(row.id), measured.leaves - measured.done, rolledPlanned(row.id));
      const activity = this.activityOf(present, work, categoryOf, row.updated_at, since);
      const rolledShipped = present.length > 0 && measured.resolved >= present.length;
      // Delivered outside the tracker with no work present: the delivery day is its actual end,
      // and nothing is forecast. Once work is linked, the window is that work's, as for any
      // record, ending no earlier than the delivery day once it has all landed.
      const deliveredAlone = delivered !== null && present.length === 0;
      const actual: ActualWindow = deliveredAlone
        ? { start: null, end: delivered.on, forecastEnd: null }
        : {
            start: measured.start,
            end: delivered !== null && measured.end !== null && delivered.on > measured.end ? delivered.on : measured.end,
            forecastEnd: forecastEnd({ start: measured.start, end: measured.end, progress: measured.progress ?? 0, today }),
          };
      const started = workIds.length > 0;
      const hasBaseline = ownWork.length > 0 && (row.plan_baseline_start !== null || row.plan_baseline_target !== null);
      // An umbrella: a sub-idea that is not dropped stands in for its own rows.
      const subIdea = sizes.get(row.id)!.size.liveSubRecords;
      // Scaffolded before: a started record scaffolds again only then, to add new rows and sub-ideas
      // shaped since, or to make afresh the tasks of a scaffold undone on a record that stayed an
      // epic. A task of one of its rows exists, or it is a promoted umbrella with no rows, whose
      // Scaffold made the same epic Promote makes and builds nothing but its sub-ideas.
      const hasScaffoldTasks =
        state === "started" && promoted && sections.breakdown.length > 0 && sections.breakdown.some((planRow) => work.allIds.has(scaffoldTaskId(row.id, planRow.id, row.scaffold_generation)));
      const scaffolded =
        state === "started" && promoted && (hasScaffoldTasks || (row.scaffold_generation ?? 0) > 0 || (sections.breakdown.length === 0 && subIdea));
      // A shaped plan is held to the gate again before anything is built from it.
      const planIncomplete = maturity === "shaped" && (state === "shaped" || scaffolded) ? shapedGate(sections, questions, { subIdea }) : [];
      const heldBy = facts.held.get(row.id) ?? null;
      const blockedBy = facts.blockers.get(row.id) ?? [];
      // A voided record counts as a dropped one, and shows what it was: nobody dropped it, and a restore brings that back.
      const own = readMaturity(row.plan_maturity);
      const was: Stage = !voided ? stage : promoted ? "started" : own;
      const shown = { stage: was, state: voided ? ideaState({ stage: was, maturity: own }) : state };
      const lifecycle = row.voided_at !== null ? { state: shown.state, actions: [] } : ideaLifecycle({
        state,
        promoted,
        maturity,
        delivered: delivered !== null,
        ownLinks: ownLinks.length,
        gate: maturity === "raw" || maturity === "exploring" ? () => shapedGate(sections, questions, { subIdea }) : () => [],
        scaffolded,
        planIncomplete,
        heldBy,
        proposed: facts.proposals().has(row.id),
      });
      return {
        id: row.id,
        identifier: shownIdentifier(row.identifier),
        number: ideaNumberOf(row),
        promoted: row.kind !== IDEA_KIND,
        scaffolded: !voided && row.voided_at === null && scaffoldScope(row, scaffoldFacts).undoable,
        kind: row.kind,
        title: row.title,
        description: row.description,
        briefLine: firstLine(docBody(row.id, BRIEF_KEY)),
        maturity: own,
        stage: shown.stage,
        parentId: row.parent_id !== null && byId.has(row.parent_id) ? row.parent_id : null,
        horizonId,
        planned: { start: row.plan_start, target: row.plan_target },
        baseline: hasBaseline ? { start: row.plan_baseline_start, target: row.plan_baseline_target } : null,
        rank: row.plan_rank ?? 0,
        links: ownLinks,
        explorations: facts.explorations.get(row.id) ?? [],
        missingLinks: ownLinks.filter((id) => !work.rows.has(id)),
        linkCount: workIds.length,
        resolvedLinks: measured.resolved,
        units: rolled,
        unsized: sized.own.unsized,
        own: units(sized.own.done, sized.own.open, sized.own.planned),
        umbrella: isUmbrella(sized.size),
        carriedBy: facts.carrier.get(row.id) ?? null,
        progress: started || deliveredAlone ? (unitProgress(rolled) ?? measured.progress) : null,
        percent: started || deliveredAlone ? unitPercent(rolled) : null,
        actual,
        late: isLate({
          plannedTarget: row.plan_target,
          horizonDate: horizonId === null ? null : (horizonDates.get(horizonId) ?? null),
          actual,
          links: workIds.length,
          open: !rolledShipped && stage !== "dropped",
          today,
          // With work present, late reads that work's window, which the delivery day already bounds.
          deliveredOn: deliveredAlone ? delivered.on : null,
        }),
        notStarted: isNotStarted({ plannedStart: row.plan_start, links: workIds.length, dropped: maturity === "dropped", today, deliveredOn: row.plan_delivered_on }),
        delivered,
        childIds: childIds.get(row.id) ?? [],
        openQuestions: questions.filter((q) => !q.resolved).length,
        completeness: completeness(sections, questions, parseDecisions(docBody(row.id, DECISIONS_KEY))),
        dependsOn: [...new Set([...blockedBy.filter((id) => byId.has(id) && !relatedRecords(byId, id, row.id)), ...dependsOn(row.id, sections)])],
        blockedBy,
        heldBy,
        planIncomplete,
        ...lifecycle,
        // A proposal stands while the record can still be marked shaped; once shaped or dropped it is history.
        shapeProposal: lifecycle.actions.some((action) => action.id === "shape") ? (facts.proposals().get(row.id) ?? null) : null,
        // A horizon carries most steps; an import waiting to be classified has its step wherever it is.
        nextStep: steps.get(row.id) ?? this.uncarriedClassifyStep(facts, row, state),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        ...voidMark(row),
        ...activity,
      };
    });
  }

  /** The `classify` step of a raw record no horizon carries, imported and not classified yet; else null. */
  private uncarriedClassifyStep(facts: PlanFacts, row: PlanRow, state: IdeaState): PlanStep | null {
    if (state !== "raw" || facts.carrier.has(row.id)) return null;
    const file = facts.classifications().get(row.id);
    if (file === undefined) return null;
    const parentId = row.parent_id !== null && facts.byId.has(row.parent_id) ? row.parent_id : null;
    return classifyStep({
      id: row.id,
      ref: shownIdentifier(row.identifier) ?? ideaNumberOf(row) ?? row.id,
      title: row.title,
      parentId,
      parentTitle: parentId === null ? null : facts.byId.get(parentId)!.title,
      horizonId: null,
      state,
      classify: file,
    });
  }

  ideaView(ref: string): IdeaView {
    const row = this.recordRow(ref, false);
    const idea = this.viewsFor(row.id, this.facts(), this.today()).find((view) => view.id === row.id);
    if (!idea) throw new StapleError("not_found", `${displayRef(row)} is not an open idea.`);
    return idea;
  }

  /** One record with its brief, questions, decisions, children and linked work. */
  detail(ref: string): IdeaDetail {
    this.assertEnabled();
    const row = this.recordRow(ref, false);
    const today = this.today();
    const facts = this.facts();
    const ideas = this.viewsFor(row.id, facts, today);
    const idea = ideas.find((view) => view.id === row.id);
    if (!idea) throw new StapleError("not_found", `${displayRef(row)} is not an open idea.`);
    const horizonRow = facts.horizons.find((h) => h.id === idea.horizonId);
    const parentRow = idea.parentId === null ? undefined : ideas.find((view) => view.id === idea.parentId);
    const work = this.work();
    return {
      idea,
      parent: parentRow ? { id: parentRow.id, identifier: parentRow.identifier, title: parentRow.title } : null,
      children: ideas.filter((view) => view.parentId === idea.id),
      horizon: horizonRow ? this.horizonView(horizonRow, this.viewsOf(facts, today), facts) : null,
      brief: this.documentBody(row.id, BRIEF_KEY),
      questions: parseQuestions(this.documentBody(row.id, QUESTIONS_KEY)),
      decisions: parseDecisions(this.documentBody(row.id, DECISIONS_KEY)),
      linked: idea.links.map((id) => this.linkView(id, work)),
      exploration: idea.explorations.map((id) => this.linkView(id, work)),
      ...this.planOf(row.id, idea),
      ...this.provenanceOf(row.id),
      blockedBy: idea.blockedBy.map((id) => blockerRef(id, ideas.find((view) => view.id === id))),
      blocks: ideas.filter((view) => view.blockedBy.includes(idea.id)).map((view) => blockerRef(view.id, view)),
      today,
    };
  }

  /** The ticket that sparked a record, and the ideas its own work sparked (`plan-provenance.ts`). */
  private provenanceOf(id: string): Pick<IdeaDetail, "sparkedBy" | "sparked"> {
    const origin = this.store.stmt("SELECT id, parent_id, origin_kind, origin_id FROM issues WHERE id = ?").get(id) as {
      id: string;
      parent_id: string | null;
      origin_kind: string;
      origin_id: string | null;
    };
    return { sparkedBy: sparkedByOf(this.db, origin), sparked: sparkedIdeasOf(this.db, id) };
  }

  /** A record's plan sections, as stored: the document sections and the breakdown's rows. */
  sectionsOf(id: string): PlanSections {
    return sectionsFrom(
      (key) => this.documentBody(id, key),
      planRowsOf(this.db, id).map(({ rank: _rank, ...row }) => row),
    );
  }

  /**
   * What the shaped gate finds missing in a record's plan as it stands, its sub-ideas included. The
   * plan read passes whether it has a sub-idea from the records it already holds.
   */
  private gateOf(id: string, sections: PlanSections = this.sectionsOf(id), subIdea: boolean = this.hasSubIdea(id)): string[] {
    return shapedGate(sections, parseQuestions(this.documentBody(id, QUESTIONS_KEY)), { subIdea });
  }

  /**
   * Whether a record has a sub-idea that is neither dropped nor voided, as the plan lists its records: an umbrella
   * passes the gate's breakdown on its sub-ideas.
   */
  private hasSubIdea(id: string): boolean {
    const children = this.store.stmt(`SELECT kind, status FROM issues WHERE parent_id = ? AND plan_maturity IS NOT NULL AND plan_maturity <> 'dropped' AND ${visibleSql(this.db)}`)
      .all(id) as Array<{ kind: string; status: string }>;
    if (children.length === 0) return false;
    const resolved = this.resolvedStatuses();
    return children.some((child) => child.kind !== IDEA_KIND || !resolved.has(child.status));
  }

  /** The breakdown's revision: a digest of its rows, ids and order. */
  private breakdownRevision(id: string): string {
    return digest(planRowsOf(this.db, id).map(({ rank: _rank, ...row }) => row));
  }

  private isVoided(id: string): boolean {
    return this.store.stmt("SELECT 1 AS hit FROM issues WHERE id = ? AND voided_at IS NOT NULL").get(id) !== undefined;
  }

  private issueExists(id: string): boolean {
    return this.store.stmt("SELECT 1 AS hit FROM issues WHERE id = ?").get(id) !== undefined;
  }

  private planOf(id: string, idea: IdeaView): Pick<IdeaDetail, "plan" | "completeness" | "missingForShaped" | "planWarnings" | "breakdownRevision" | "scaffold"> {
    const plan = this.sectionsOf(id);
    const questions = parseQuestions(this.documentBody(id, QUESTIONS_KEY));
    const decisions = parseDecisions(this.documentBody(id, DECISIONS_KEY));
    const offersScaffold = idea.actions.some((action) => action.id === "scaffold");
    return {
      plan,
      completeness: completeness(plan, questions, decisions),
      missingForShaped: shapedGate(plan, questions, { subIdea: this.hasSubIdea(id) }),
      planWarnings: planWarnings(plan),
      breakdownRevision: this.breakdownRevision(id),
      scaffold: offersScaffold ? this.scaffoldPreview(id) : null,
    };
  }

  private linkView(id: string, work: ReturnType<PlanStore["work"]>): LinkView {
    const row = work.rows.get(id);
    if (!row) {
      return {
        missing: true,
        id,
        identifier: id,
        title: "Missing: this issue is no longer on this device",
        kind: "",
        status: "",
        resolved: false,
        leaves: 0,
        doneLeaves: 0,
        progress: 0,
        percent: 0,
        startedAt: null,
        completedAt: null,
        milestone: null,
      };
    }
    const measured = this.measure([id], work);
    return {
      missing: false,
      id,
      identifier: row.identifier,
      title: row.title,
      kind: row.kind,
      status: row.status,
      resolved: this.store.isResolvedStatus(row.status),
      leaves: measured.leaves,
      doneLeaves: measured.done,
      progress: measured.progress ?? 0,
      // Its leaves when it has any, else whether it landed: whole percent, as every surface prints it.
      percent: measured.leaves > 0 ? unitPercent({ done: measured.done, total: measured.leaves }) ?? 0 : measured.progress === 1 ? 100 : 0,
      startedAt: measured.start,
      completedAt: measured.end,
      milestone: this.milestoneOf(id),
    };
  }

  /** The milestone holding a linked issue, and a live run on it, read-only. */
  private milestoneOf(id: string): LinkView["milestone"] {
    try {
      const milestoneId = this.store.milestones().milestoneOf(id);
      if (milestoneId === null) return null;
      const milestone = this.store.milestones().get(milestoneId).milestone;
      const run =
        this.store
          .runs()
          .list({ all: true })
          .find((candidate) => candidate.scope.kind === "milestone" && candidate.scope.issueId === milestone.id && (candidate.state === "active" || candidate.state === "paused")) ?? null;
      return {
        identifier: milestone.identifier,
        title: milestone.title,
        state: milestone.state,
        run: run === null ? null : { state: run.state, actor: run.actor },
      };
    } catch {
      return null;
    }
  }

  /**
   * A document's head body by the record's id, or null when it has none or it is retracted. One indexed read: the
   * plan reads several documents of every record it shows, so this never resolves a reference.
   */
  private documentBody(id: string, key: string): string | null {
    this.headBody ??= this.store.stmt(`SELECT r.body FROM documents d JOIN document_revisions r ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
        WHERE d.issue_id = ? AND d.key = ? AND ${standingSql(this.db)}`);
    const row = this.headBody.get(id, key) as { body: string } | undefined;
    return row === undefined ? null : row.body;
  }

  private headBody: StatementSync | null = null;

  // ---------- records ----------

  /** Capture an idea. An agent captures raw ideas only: title, parent and brief. No ticket number. */
  capture(input: CaptureInput, actor: string | null, options: PlanWriteOptions = {}): IdeaView {
    return this.captureWith(input, { questions: [], decisions: [] }, actor, options);
  }

  /**
   * Capture with the questions and decisions it starts with (an import's): the shaped gate reads
   * everything the capture writes, questions included, before any of it is written.
   */
  private captureWith(input: CaptureInput, extra: { questions: Question[]; decisions: string[] }, actor: string | null, options: PlanWriteOptions): IdeaView {
    this.assertEnabled();
    const title = oneLine(input.title ?? "", "An idea's title");
    const maturity = input.maturity === undefined ? "raw" : parseMaturity(input.maturity);
    if (maturity !== "raw") this.steer("maturity", null, options);
    // Captured straight into a maturity, it is in that state: what it may carry follows the table.
    const subject = `the idea "${title}"`;
    if (input.horizon) {
      assertIdeaAction(subject, maturity, "schedule");
      this.steer("horizon", null, options);
    }
    if (input.plannedStart || input.plannedTarget) {
      assertIdeaAction(subject, maturity, "plan_dates");
      this.steer("planned dates", null, options);
    }
    const patch = checkPlanPatch(input.plan);
    const sections = mergeSections(emptySections(), patch);
    // A record captured here has no sub-idea yet, so its own rows are its breakdown.
    if (maturity === "shaped") assertShaped(subject, shapedGate(sections, extra.questions));
    if (input.sparkedBy !== undefined && input.sparkedBy !== null && input.sparkedBy.trim() === "") {
      throw new StapleError("validation", "sparkedBy names the ticket whose work sparked the idea; it was empty. Leave it out to capture an idea no ticket sparked.");
    }
    const sparkedBy = input.sparkedBy ? this.sparkingTicket(input.sparkedBy) : null;
    const id = this.store.journaled(() => {
      const ideaId = newId();
      const issue = this.store.createIssue(
        {
          title,
          kind: IDEA_KIND,
          parent: input.parent ?? null,
          createdBy: actor,
          allowDuplicate: true,
          idempotencyKey: input.idempotencyKey ?? null,
          // The ticket that sparked it rides in its own create, as a finding's origin does.
          ...(sparkedBy ? { originKind: SPARKED_ORIGIN_KIND, originId: sparkedOriginId(sparkedBy.id, ideaId) } : {}),
        },
        { plan: true, id: ideaId },
      );
      // A retry of a committed capture (the same idempotency key) is answered with that idea, as it stands.
      if (issue.id !== ideaId) return issue.id;
      const columns: Record<string, unknown> = { plan_maturity: maturity, plan_rank: this.nextRecordRank() };
      if (input.horizon) columns.plan_horizon_id = this.scheduleTargetRow(input.horizon).id;
      const window = {
        start: input.plannedStart ? parsePlanDate(input.plannedStart) : null,
        target: input.plannedTarget ? parsePlanDate(input.plannedTarget) : null,
      };
      assertPlanWindow(window);
      if (window.start) columns.plan_start = window.start;
      if (window.target) columns.plan_target = window.target;
      this.write(issue.id, columns, actor, "idea_captured", { maturity, ...(input.via ? { via: input.via } : {}) });
      if (input.brief?.trim()) this.store.putDocument(issue.id, BRIEF_KEY, input.brief, { author: actor }, { plan: true });
      if (input.plan) this.writeSections(issue.id, emptySections(), sections, patch, actor);
      if (extra.questions.length > 0) {
        this.store.putDocument(issue.id, QUESTIONS_KEY, renderQuestions(extra.questions), { author: actor, changeSummary: "imported" }, { plan: true });
      }
      if (extra.decisions.length > 0) {
        this.store.putDocument(issue.id, DECISIONS_KEY, extra.decisions.map((line) => `- ${line}`).join("\n") + "\n", { author: actor, changeSummary: "imported" }, { plan: true });
      }
      this.settleMembership(actor);
      return issue.id;
    });
    return this.ideaView(id);
  }

  /**
   * The ticket an idea names as sparking it: tracker work that exists here. An idea is not one
   * (one part of another is its sub-idea, `parent`), nor is a milestone or a horizon, which hold
   * work rather than do it.
   */
  private sparkingTicket(ref: string): { id: string; identifier: string } {
    const target = this.store.liveTarget(ref.trim());
    if (target.kind === IDEA_KIND) {
      throw new StapleError("validation", `${ref.trim()} is an idea, not a ticket. An idea is sparked by the ticket whose work turned it up; to make it part of another idea, give that idea as its parent.`);
    }
    if (target.kind === MILESTONE_KIND) {
      throw new StapleError("validation", `${target.identifier} is a milestone, not a ticket. An idea is sparked by the ticket whose work turned it up.`);
    }
    return { id: target.id, identifier: target.identifier };
  }

  update(ref: string, patch: IdeaPatch, actor: string | null, options: ScheduleOptions = {}): IdeaView & ScheduleReport {
    this.assertEnabled();
    const row = this.recordRow(ref);
    const previous = options.reportPlacements && patch.horizon !== undefined ? this.facts() : null;
    const before = this.stateOf(row.id);
    let state = before;
    const allow = (action: IdeaAction) => this.allowIdea(row, action, options, state);
    if (patch.title !== undefined || patch.brief !== undefined || patch.plan !== undefined) allow("edit");
    const planPatch = patch.plan === undefined ? undefined : checkPlanPatch(patch.plan);
    if (planPatch?.breakdown !== undefined && patch.breakdownBase !== undefined && patch.breakdownBase !== this.breakdownRevision(row.id)) {
      throw new StapleError(
        "revision_conflict",
        `The task breakdown of ${displayRef(row)} changed since it was read (it is at ${this.breakdownRevision(row.id)}, not ${patch.breakdownBase}). Re-read it and make the edit again.`,
        { current: this.breakdownRevision(row.id) },
      );
    }
    const current = this.sectionsOf(row.id);
    const sections = planPatch ? mergeSections(current, planPatch) : current;
    // A maturity it already has is no change: nothing to allow and nothing to write.
    const maturity = patch.maturity === undefined ? undefined : parseMaturity(patch.maturity);
    const moves = maturity !== undefined && maturity !== readMaturity(row.plan_maturity);
    if (moves) {
      const action = maturityAction({ state: before, maturity: readMaturity(row.plan_maturity) }, maturity);
      if (action !== null) allow(action);
      // Shaped only when the plan, as this write leaves it, passes the gate: marked shaped, or restored into shaped.
      if (action === "shape" || (action === "restore" && maturity === "shaped")) assertShaped(displayRef(row), this.gateOf(row.id, sections));
      // Restored into raw, it is raw: what it holds follows the table, as a capture into raw does (never scheduled, no dates).
      // A record made more complete reads exploring once restored into raw, which may hold them.
      if (action === "restore" && maturity === "raw" && row.plan_explored === null) assertRestorableToRaw(row, this.listedHorizon(row.plan_horizon_id), planLinksOf(this.db, row.id, "exploration").length > 0);
      // The rest of one write is held to the state its maturity change leads to: shaping a raw idea
      // and scheduling it is one decision. A started or shipped record keeps its state.
      // Restored into raw, a record made more complete reads exploring, and is held to that.
      if (before !== "started" && before !== "shipped") state = maturity === "raw" && row.plan_explored !== null ? "exploring" : maturity;
    }
    if (patch.horizon !== undefined) allow("schedule");
    if (patch.parent !== undefined) allow("reparent");
    if (patch.plannedStart !== undefined || patch.plannedTarget !== undefined) allow("plan_dates");
    if (patch.before !== undefined) allow("reorder");
    // Clearing a mark the record does not carry is no change, as a maturity it already has is.
    const marked = isDelivered(row.plan_delivered_on);
    const delivery = patch.delivered === undefined || (patch.delivered === null && !marked) ? undefined : patch.delivered;
    if (delivery !== undefined) allow(delivery === null ? "clear_delivered" : "mark_delivered");
    const deliveredOn = delivery ? parseDeliveredOn(delivery.on, this.today()) : null;
    if (patch.proposeShaped !== undefined) {
      allow("propose_shape");
      const missing = this.gateOf(row.id, sections);
      if (missing.length > 0) {
        throw new StapleError("validation", `${capitalized(displayRef(row))} cannot be proposed shaped yet: ${gateSentence(missing)}.`, { missing });
      }
    }
    const proposed = this.proposalOf(row.id) !== null;
    if (patch.dismissProposal && patch.proposeShaped !== undefined) throw new StapleError("validation", "One write proposes an idea shaped or dismisses the proposal, not both.");
    if (patch.dismissProposal) {
      allow("dismiss_proposal");
      if (!proposed) throw new StapleError("validation", `Nothing is proposed for ${displayRef(row)}; there is no proposal to dismiss.`);
    }
    // An import waiting to be classified: while it reads raw. Proposing it shaped classifies it too.
    const classifying = before === "raw" && this.classifyOf(row.id) !== null;
    if (patch.classified && !classifying) {
      throw new StapleError("validation", `Nothing waits to be classified on ${displayRef(row)}: only an idea imported from a file with no maturity chosen, still raw, is classified.`);
    }
    this.store.journaled(() => {
      if (patch.title !== undefined) this.store.updateIssue(row.id, { title: oneLine(patch.title, "An idea's title") }, actor);
      if (patch.brief !== undefined) this.store.putDocument(row.id, BRIEF_KEY, patch.brief ?? "", { author: actor }, { plan: true });
      const enriched = planPatch ? this.writeSections(row.id, current, sections, planPatch, actor) : false;
      const columns: Record<string, unknown> = {};
      if (moves) columns.plan_maturity = maturity;
      if (patch.horizon !== undefined) columns.plan_horizon_id = patch.horizon === null ? null : this.scheduleTargetRow(patch.horizon, row.plan_horizon_id).id;
      if (patch.plannedStart !== undefined || patch.plannedTarget !== undefined) {
        const window = {
          start: patch.plannedStart === undefined ? row.plan_start : patch.plannedStart === null ? null : parsePlanDate(patch.plannedStart),
          target: patch.plannedTarget === undefined ? row.plan_target : patch.plannedTarget === null ? null : parsePlanDate(patch.plannedTarget),
        };
        assertPlanWindow(window);
        columns.plan_start = window.start;
        columns.plan_target = window.target;
      }
      if (patch.before !== undefined) columns.plan_rank = this.rankBefore("records", row.id, patch.before, actor);
      if (delivery !== undefined) {
        columns.plan_delivered_on = deliveredOn;
        // The note goes with the mark: written with it, and emptied when the mark is cleared or given none.
        const note = typeof delivery?.note === "string" ? delivery.note.trim() : "";
        if (note !== "" || this.documentBody(row.id, DELIVERED_NOTE_KEY)) this.store.putDocument(row.id, DELIVERED_NOTE_KEY, note, { author: actor }, { plan: true });
      }
      this.write(row.id, columns, actor, "idea_updated", { fields: Object.keys(columns) });
      if (enriched) this.explore(row.id, actor, "plan");
      // The person moved its maturity, marked it delivered (or cleared that), or set the proposal aside: a proposal no longer stands.
      if (proposed && (moves || delivery !== undefined || patch.dismissProposal)) this.store.putDocument(row.id, SHAPE_PROPOSAL_KEY, "", { author: actor, changeSummary: moves ? "proposal settled" : "proposal dismissed" }, { plan: true });
      if (classifying && (patch.classified || patch.proposeShaped !== undefined)) {
        this.store.putDocument(row.id, CLASSIFY_KEY, "", { author: actor, changeSummary: patch.classified ? "classified: stays raw" : "classified: proposed shaped" }, { plan: true });
      }
      if (patch.proposeShaped !== undefined) {
        const note = typeof patch.proposeShaped.note === "string" && patch.proposeShaped.note.trim() !== "" ? patch.proposeShaped.note.trim() : PROPOSAL_DEFAULT_NOTE;
        this.store.putDocument(row.id, SHAPE_PROPOSAL_KEY, note, { author: actor, changeSummary: "proposed shaped" }, { plan: true });
      }
      if (patch.parent !== undefined) this.reparent(row, patch.parent, actor);
      this.keepBaselines(row.id, actor);
      this.settleMembership(actor);
    });
    const idea = this.ideaView(row.id);
    return previous ? { ...idea, ...this.placementsAfterMove([row], previous) } : idea;
  }

  /** Compare effective schedules across the whole batch. A carried sub-idea follows its
   * parent, but one with its own unchanged schedule leaves no work behind. */
  private placementsAfterMove(rows: PlanRow[], previous: PlanFacts): ScheduleReport {
    if (!rows.length) return {};
    const current = this.facts();
    const candidates: [string, string, number][] = [];
    const visited = new Set<string>();
    for (const [order, row] of rows.entries()) {
      const from = previous.carrier.get(row.id) ?? row.plan_horizon_id;
      if (!from) continue;
      const tickets = new Set<string>();
      if (row.plan_maturity === null) {
        if (current.work.rows.get(row.id)?.plan_horizon_id === from) continue;
        this.includeWork(tickets, [row.id], previous.work.children);
      } else {
        for (const id of this.subtree(row.id, previous.childIds)) {
          if (visited.has(id) || previous.carrier.get(id) !== from || current.carrier.get(id) === from) continue;
          visited.add(id);
          this.includeWork(tickets, previous.records.get(id)!.ownPresent, previous.work.children);
        }
      }
      for (const id of tickets) candidates.push([id, from, order]);
    }
    if (!candidates.length) return {};
    // Only manual membership on the old milestone counts, once per ticket even for shared links.
    const stayedOnMilestone = this.store.stmt(`
      SELECT i.identifier, i.title, h.identifier AS milestoneIdentifier, h.title AS milestoneTitle
        FROM json_each(?) moved
        JOIN milestone_members m ON m.issue_id = json_extract(moved.value, '$[0]') AND m.milestone_id = json_extract(moved.value, '$[1]')
        JOIN issues h ON h.id = m.milestone_id
        JOIN issues i ON i.id = m.issue_id
       WHERE ${visibleSql(this.db, "i")}
       GROUP BY i.id ORDER BY MIN(json_extract(moved.value, '$[2]')), m.rank`).all(JSON.stringify(candidates)) as NonNullable<ScheduleReport["stayedOnMilestone"]>;
    return stayedOnMilestone.length ? { stayedOnMilestone } : {};
  }

  /**
   * Whether `ref` is a plain epic: an epic with no plan record behind it (never an idea, never a
   * promoted one). False for a ref that names nothing, so the caller's own write refuses it as before.
   */
  isPlainEpic(ref: string): boolean {
    try {
      const row = this.row(ref, false);
      return row.kind === PROMOTED_KIND && row.plan_maturity === null;
    } catch {
      return false;
    }
  }

  /**
   * Schedule a plain epic on a horizon, or take it off (`horizon` null). The person's, as an idea's
   * horizon is: an agent is refused. The epic's work then belongs to the horizon the way a promoted
   * record's does (`derivePlanMembers`): its tasks carry the horizon's ◇ and count toward its
   * progress. Refused for anything but an open plain epic, and for one that is already a plan
   * record's work (linked to an idea, or beneath one), whose horizon is that record's.
   */
  scheduleEpic(ref: string, horizon: string | null, actor: string | null, options: ScheduleOptions = {}): EpicHorizonView & ScheduleReport {
    this.assertEnabled();
    const row = this.row(ref);
    const refusal = this.epicRefusal(row);
    // A horizon kept from before the epic became a record's work, or finished: the person may still take it off.
    const leftover = horizon === null && row.plan_horizon_id !== null && refusal?.detail?.kind === undefined;
    if (refusal !== null && !leftover) throw refusal;
    const target = horizon === null ? null : this.scheduleTargetRow(horizon, row.plan_horizon_id);
    this.steer("horizon", row.identifier, options);
    const previous = options.reportPlacements && row.plan_horizon_id ? this.facts() : null;
    if ((target?.id ?? null) !== row.plan_horizon_id) {
      this.store.journaled(() => {
        this.write(row.id, { plan_horizon_id: target?.id ?? null }, actor, "epic_scheduled", { fields: ["plan_horizon_id"] });
        this.settleMembership(actor);
      });
    }
    const epic = this.epicHorizon(row.id);
    return previous ? { ...epic, ...this.placementsAfterMove([row], previous) } : epic;
  }

  /** Why `scheduleEpic` refuses this issue whoever asks, as its sentence; null when a person may schedule it. */
  epicScheduleRefusal(ref: string): string | null {
    return this.epicRefusal(this.row(ref, false))?.message ?? null;
  }

  private epicRefusal(row: PlanRow): StapleError | null {
    if (row.kind !== PROMOTED_KIND || row.plan_maturity !== null) {
      return new StapleError(
        "validation",
        row.plan_maturity !== null
          ? `${capitalized(displayRef(row))} is part of the plan: set its horizon as an idea's (staple idea set ${row.identifier} --horizon H --person, or the Plan view).`
          : `${row.identifier} is ${aKind(row.kind)}: only an epic is scheduled on a horizon. Its work follows the epic it is under.`,
        { kind: row.kind },
      );
    }
    const owner = this.planOwnerOf(row);
    if (owner !== null) return new StapleError("validation", `${row.identifier} is the work of ${owner}: its horizon is that record's. Schedule ${owner} instead.`, { record: owner });
    const category = this.store.categoryOf(row.status);
    if (category === "done" || category === "cancelled") {
      return new StapleError("validation", `${row.identifier} is ${row.status}: a finished epic keeps the horizon it finished on.`, { status: row.status });
    }
    return null;
  }

  /** The horizons in the plan's order, as a picker lists them. */
  horizonChoices(): Array<{ id: string; identifier: string; name: string; date: string | null }> {
    // An archived horizon is no place to move work to: restore it to the Roadmap first.
    return this.horizonRows().filter((h) => h.plan_archived !== 1).map((h) => ({ id: h.id, identifier: h.identifier, name: h.title, date: h.target_date }));
  }

  /** A plain epic's horizon as `scheduleEpic` answers it; a horizon the plan no longer lists reads as none. */
  epicHorizon(ref: string): EpicHorizonView {
    const row = this.row(ref, false);
    const on = row.plan_horizon_id === null ? undefined : this.horizonRows().find((h) => h.id === row.plan_horizon_id);
    return {
      id: row.id,
      identifier: row.identifier,
      title: row.title,
      horizon: on ? { id: on.id, identifier: on.identifier, name: on.title, date: on.target_date } : null,
    };
  }

  /**
   * The plan record whose work an issue already is, named for a sentence: one that links it, or it
   * or an ancestor's, for delivery, or an ancestor that is a record itself. Null when none is.
   */
  private planOwnerOf(row: PlanRow): string | null {
    const linker = this.store.stmt(
      `SELECT i.identifier, i.title, i.plan_idea_number FROM plan_links l JOIN issues i ON i.id = l.idea_id WHERE l.issue_id = ? AND l.purpose = 'delivery' AND ${visibleSql(this.db, "i")} ORDER BY l.linked_at LIMIT 1`,
    );
    const seen = new Set<string>();
    for (let cursor: string | null = row.id; cursor !== null && !seen.has(cursor); ) {
      seen.add(cursor);
      const at = this.store.stmt(`SELECT identifier, title, plan_maturity, plan_idea_number, parent_id, ${voidedSql(this.db)} AS hidden FROM issues WHERE id = ?`).get(cursor) as
        | { identifier: string; title: string; plan_maturity: string | null; plan_idea_number: string | null; parent_id: string | null; hidden: number }
        | undefined;
      if (at === undefined) break;
      if (cursor !== row.id && at.plan_maturity !== null && at.hidden === 0) return displayRef(at);
      const link = linker.get(cursor) as { identifier: string; title: string; plan_idea_number: string | null } | undefined;
      if (link) return displayRef(link);
      cursor = at.parent_id;
    }
    return null;
  }

  /**
   * Each document section that changed, as its own revisioned document (an emptied one keeps an
   * empty revision); and the breakdown, when the patch names it, one row field at a time.
   */
  private writeSections(id: string, before: PlanSections, after: PlanSections, patch: PlanPatch, actor: string | null): boolean {
    let changed = false;
    for (const name of DOCUMENT_SECTIONS) {
      const body = renderSection(name, after);
      if (body === renderSection(name, before)) continue;
      this.store.putDocument(id, SECTION_KEYS[name], body, { author: actor, changeSummary: `${name} updated` }, { plan: true });
      changed = true;
    }
    if (patch.breakdown !== undefined && this.writeBreakdown(id, after.breakdown, actor)) changed = true;
    return changed;
  }

  /**
   * The breakdown as `rows` says, written as only the rows that changed: each is one field of
   * the idea's `milestone` entity (`plan-rows.ts`), a removed row a null. A row keeps its rank
   * while the order allows, so an edit to one row never rewrites the others. One operation.
   */
  private writeBreakdown(id: string, rows: readonly BreakdownRow[], actor: string | null): boolean {
    const current = new Map(planRowsOf(this.db, id).map((row) => [row.id, row]));
    const payload: Record<string, PlanRowValue | null> = {};
    const counts = { added: 0, changed: 0, removed: 0 };
    let previous = -Infinity;
    rows.forEach((row, index) => {
      const held = current.get(row.id);
      let rank: number;
      if (held !== undefined && held.rank > previous) {
        rank = held.rank;
      } else {
        const following = rows.slice(index + 1).map((next) => current.get(next.id)?.rank).find((value): value is number => value !== undefined);
        const floor = previous === -Infinity ? 0 : previous;
        rank = following !== undefined && following > floor + 1e-6 ? (previous === -Infinity ? following - 1024 : (floor + following) / 2) : floor + 1024;
      }
      previous = rank;
      const value = planRowValue(row, rank);
      if (held !== undefined && JSON.stringify(planRowValue(held, held.rank)) === JSON.stringify(value)) return;
      writePlanRow(this.db, id, row.id, value);
      payload[planRowField(row.id)] = value;
      counts[held === undefined ? "added" : "changed"] += 1;
    });
    const kept = new Set(rows.map((row) => row.id));
    for (const rowId of current.keys()) {
      if (kept.has(rowId)) continue;
      writePlanRow(this.db, id, rowId, null);
      payload[planRowField(rowId)] = null;
      counts.removed += 1;
    }
    if (Object.keys(payload).length === 0) return false;
    this.store.journal.record({ entity: "milestone", entityId: id, verb: "update", payload, actor: actor ?? null });
    insertEvent(this.db, { kind: "idea_breakdown_updated", issueId: id, actor, payload: counts });
    return true;
  }

  /** Re-file a record under another record (or at the top), moving its subtree's depth with it. */
  private reparent(row: PlanRow, parentRef: string | null, actor: string | null): void {
    const parent = parentRef === null ? null : this.recordRow(parentRef);
    if (parent !== null) {
      let cursor: string | null = parent.id;
      for (let hops = 0; cursor !== null && hops < 64; hops += 1) {
        if (cursor === row.id) throw new StapleError("validation", `${displayRef(parent)} sits under ${displayRef(row)}; an idea cannot be its own ancestor.`);
        cursor = (this.store.stmt("SELECT parent_id FROM issues WHERE id = ?").get(cursor) as { parent_id: string | null } | undefined)?.parent_id ?? null;
      }
    }
    const depth = parent === null ? 0 : parent.depth + 1;
    this.write(row.id, { parent_id: parent?.id ?? null, depth }, actor, "idea_moved", {});
    const walk = (id: string, level: number): void => {
      for (const child of this.store.stmt("SELECT id FROM issues WHERE parent_id = ?").all(id) as Array<{ id: string }>) {
        this.store.stmt("UPDATE issues SET depth = ? WHERE id = ?").run(level, child.id);
        walk(child.id, level + 1);
      }
    };
    walk(row.id, depth + 1);
  }

  /** Add an open question. `via` names the view a person asked it from, kept in the revision's summary. */
  addQuestion(ref: string, text: string, actor: string | null, via?: string): IdeaDetail {
    const row = this.recordRow(ref);
    this.allowIdea(row, "ask", {});
    const questions = parseQuestions(this.documentBody(row.id, QUESTIONS_KEY));
    questions.push({ text: oneLine(text, "A question"), resolved: false });
    this.store.journaled(() => {
      this.store.putDocument(row.id, QUESTIONS_KEY, renderQuestions(questions), { author: actor, changeSummary: via ? `question added from ${via}` : "question added" }, { plan: true });
      this.explore(row.id, actor, "question");
    });
    return this.detail(row.id);
  }

  /** Resolve (or reopen) the question at a 1-based position; `via` as {@link addQuestion}'s. */
  resolveQuestion(ref: string, position: number, actor: string | null, resolved = true, via?: string): IdeaDetail {
    const row = this.recordRow(ref);
    this.allowIdea(row, "ask", {});
    const questions = parseQuestions(this.documentBody(row.id, QUESTIONS_KEY));
    const question = questions[position - 1];
    if (!question) {
      throw new StapleError("validation", `${displayRef(row)} has ${questions.length} question${questions.length === 1 ? "" : "s"}; there is no #${position}.`);
    }
    question.resolved = resolved;
    this.store.journaled(() => {
      this.store.putDocument(row.id, QUESTIONS_KEY, renderQuestions(questions), { author: actor, changeSummary: `${resolved ? "question resolved" : "question reopened"}${via ? ` from ${via}` : ""}` }, { plan: true });
      this.explore(row.id, actor, "question");
    });
    return this.detail(row.id);
  }

  /** Defer (or un-defer) the question at a 1-based position: left open on purpose, it no longer holds shaping back. */
  deferQuestion(ref: string, position: number, actor: string | null, deferred = true): IdeaDetail {
    const row = this.recordRow(ref);
    this.allowIdea(row, "ask", {});
    const questions = parseQuestions(this.documentBody(row.id, QUESTIONS_KEY));
    const question = questions[position - 1];
    if (!question) {
      throw new StapleError("validation", `${displayRef(row)} has ${questions.length} question${questions.length === 1 ? "" : "s"}; there is no #${position}.`);
    }
    question.deferred = deferred;
    if (deferred) question.resolved = false;
    this.store.journaled(() => {
      this.store.putDocument(row.id, QUESTIONS_KEY, renderQuestions(questions), { author: actor, changeSummary: deferred ? "question deferred" : "question reopened" }, { plan: true });
      this.explore(row.id, actor, "question");
    });
    return this.detail(row.id);
  }

  addDecision(ref: string, text: string, actor: string | null): IdeaDetail {
    const row = this.recordRow(ref);
    this.allowIdea(row, "decide", {});
    const decisions = parseDecisions(this.documentBody(row.id, DECISIONS_KEY));
    decisions.push(`${this.today()}: ${oneLine(text, "A decision")}`);
    this.store.journaled(() => {
      this.store.putDocument(row.id, DECISIONS_KEY, decisions.map((line) => `- ${line}`).join("\n") + "\n", { author: actor, changeSummary: "decision added" }, { plan: true });
      this.explore(row.id, actor, "decision");
    });
    return this.detail(row.id);
  }

  // ---------- into the tracker: Promote, Adopt, Unlink ----------

  /**
   * Promote in place: the idea becomes the epic on the same record. It takes the next ticket
   * number then, and keeps its documents, comments, files, events, links and plan fields; its
   * sub-ideas stay under it. Only a shaped idea offers promotion, to a person or an agent alike,
   * whether or not its parent is promoted.
   *
   * The plan's tree is the tracker's: a record's parent stays its parent through promotion. An
   * epic whose parent is still an idea is top-level work to the tracker (`WorkspaceStore.tree`,
   * and ideas derive nothing), and the moment that parent is promoted the same write makes it the
   * epic above them, so its status is derived from theirs here, in this transaction.
   */
  promote(ref: string, actor: string | null, options: PlanWriteOptions = {}): IdeaView {
    this.assertEnabled();
    const row = this.recordRow(ref);
    // A record already promoted says what it is now, which tells more than its state does.
    if (row.kind !== IDEA_KIND) {
      throw new StapleError("validation", `${row.identifier} is already promoted: it is ${aKind(row.kind)} in the tracker now.`, { identifier: row.identifier });
    }
    this.allowIdea(row, "promote", options);
    this.assertPlanComplete(row, "promoted");
    this.assertNotHeld(row, "promoted");
    this.store.journaled(() => {
      this.promoteRecord(row.id, this.promotedKind(), actor);
      this.settleMembership(actor);
    });
    return this.ideaView(row.id);
  }

  /**
   * A shaped record is built from only while its plan passes the gate: an edit since it was
   * shaped (a cleared goal, an open question, a removed row) holds Scaffold and Promote back,
   * naming what is missing. Its maturity is left as it is; the person decides that.
   */
  private assertPlanComplete(row: PlanRow, verb: "promoted" | "scaffolded"): void {
    const missing = this.gateOf(row.id);
    if (missing.length === 0) return;
    throw new StapleError(
      "validation",
      `${displayRef(row)} is shaped, but its plan is incomplete, so it cannot be ${verb}: ${gateSentence(missing).replace(/ before it is shaped$/, "")}.`,
      { missing },
    );
  }

  /**
   * A shaped sub-idea is built from only once every idea above it is shaped and what it (or an
   * idea above it) is blocked by has shipped: until then Scaffold and Promote are refused, naming
   * what it waits on. Scheduling it, on any horizon, stays open.
   */
  private assertNotHeld(row: PlanRow, verb: "promoted" | "scaffolded"): void {
    const hold = this.ideaView(row.id).heldBy;
    if (hold === null) return;
    throw new StapleError(
      "validation",
      `${displayRef(row)} cannot be ${verb} yet: it is ${this.stateOf(row.id)} · ${holdLabel(hold)}, ${holdWords(hold)}. It waits until every idea above it is shaped and what it is blocked by has shipped.`,
      { heldBy: hold },
    );
  }

  /**
   * The record becomes its epic in place, and sub-records promoted before it now hang under that
   * epic, which derives its status from theirs in the same write. Promotion and Scaffold share it.
   */
  private promoteRecord(id: string, kind: string, actor: string | null, scaffolding = false): void {
    this.store.promoteInPlace(id, kind, actor, { scaffolding });
    const promotedChildren = this.store.stmt("SELECT id FROM issues WHERE parent_id = ? AND plan_maturity IS NOT NULL AND kind <> ?")
      .all(id, IDEA_KIND) as Array<{ id: string }>;
    if (promotedChildren.length > 0) this.store.rederiveParents(promotedChildren.map((child) => child.id), "plan", actor);
    this.keepBaselines(id, actor);
  }

  // ---------- a misfiled ticket becomes an idea ----------

  /**
   * Convert a ticket that should have been an idea into one (design/plan.md, "Converting a ticket
   * into an idea"). The same record becomes a raw idea at the end of the plan, keeping its
   * comments, documents, files, history and external links, and its ticket number names it still.
   * Its children convert with it, as its sub-ideas, each keeping its own. A person or an agent may
   * do it, as either may capture a raw idea.
   *
   * Refused, naming every reason, unless the ticket and everything under it is open, unclaimed and
   * not started, with nothing that would make a plan record wait or be waited on: no dependency,
   * no place in the pickup queue or a milestone, no link to an idea. A parent that is ordinary
   * tracker work is left (an idea's parent is an idea); a parent in the plan stays its parent.
   */
  convertTicket(ref: string, actor: string | null): { idea: IdeaView; converted: Array<{ from: string; to: string; title: string }>; detachedFrom: string | null } {
    this.assertEnabled();
    const root = this.row(ref);
    const subject = `${root.identifier} "${root.title}"`;
    if (root.kind === IDEA_KIND || root.plan_maturity !== null) {
      throw new StapleError("validation", `${displayRef(root)} is already part of the plan; only a ticket can be converted into an idea.`, { identifier: root.identifier });
    }
    const all = this.subtreeRows(root.id);
    // A voided child stays where it is, voided: it is no part of what the ticket stands for. One somebody holds is.
    const voided = new Set(all.filter((row) => row.hidden === 1).map((row) => row.id));
    const subtree = all.filter((row) => !voided.has(row.id));
    const reasons = subtree.flatMap((row) => this.conversionProblems(row, row.id === root.id).map((problem) => (row.id === root.id ? problem : `${row.identifier} "${row.title}" under it ${problem}`)));
    for (const row of subtree) {
      if (row.parent_id !== null && voided.has(row.parent_id)) reasons.push(`${row.identifier} "${row.title}" sits under a voided ticket (move it out first)`);
    }
    if (reasons.length > 0) {
      throw new StapleError("validation", `${subject} cannot be converted into an idea: ${reasons.join("; ")}.`, { identifier: root.identifier, reasons });
    }
    const parent = root.parent_id === null ? null : (this.store.stmt("SELECT identifier, kind, plan_maturity FROM issues WHERE id = ?").get(root.parent_id) as { identifier: string; kind: string; plan_maturity: string | null });
    const detachedFrom = parent !== null && parent.kind !== IDEA_KIND && parent.plan_maturity === null ? parent.identifier : null;
    const converted: Array<{ from: string; to: string; title: string }> = [];
    this.store.journaled(() => {
      // Top down, so each child's parent is an idea before the child becomes one.
      for (const row of subtree) {
        const issue = this.store.convertToIdea(row.id, this.nextRecordRank(), actor);
        // A ticket's own document of that key is not an import's request: it would read as a classify step.
        if (this.classifyOf(row.id) !== null) this.store.putDocument(row.id, CLASSIFY_KEY, "", { author: actor, changeSummary: "converted: not an import" }, { plan: true });
        converted.push({ from: row.identifier, to: issue.identifier, title: row.title });
      }
      this.settleMembership(actor);
    });
    return { idea: this.ideaView(root.id), converted, detachedFrom };
  }

  /** A record and everything under it, parents before their children; `hidden` is 1 on one that reads as voided. */
  private subtreeRows(id: string): Array<PlanRow & { hidden: number }> {
    const rows: Array<PlanRow & { hidden: number }> = [];
    const columns = `${PLAN_COLUMNS}, ${voidedSql(this.db)} AS hidden`;
    const children = this.db.prepare(`SELECT ${columns} FROM issues WHERE parent_id = ? ORDER BY created_at, id`);
    const queue = [this.db.prepare(`SELECT ${columns} FROM issues WHERE id = ?`).get(id) as unknown as PlanRow & { hidden: number }];
    while (queue.length > 0) {
      const row = queue.shift()!;
      rows.push(row);
      queue.push(...(children.all(row.id) as unknown as Array<PlanRow & { hidden: number }>));
    }
    return rows;
  }

  /** Why one record of a conversion cannot become an idea, each as a clause; empty when it can. */
  private conversionProblems(row: PlanRow, isRoot: boolean): string[] {
    const problems: string[] = [];
    const full = this.store.stmt("SELECT status, started_at, checkout_agent, branch, gate_state FROM issues WHERE id = ?").get(row.id) as {
      status: string;
      started_at: string | null;
      checkout_agent: string | null;
      branch: string | null;
      gate_state: string | null;
    };
    if (row.kind === MILESTONE_KIND) problems.push("is a milestone");
    else if (!isRoot && (row.kind === IDEA_KIND || row.plan_maturity !== null)) problems.push("is already part of the plan");
    if (row.identifier.includes("+")) problems.push(`holds a stand-in number until sync settles it; sync first`);
    const category = this.store.categoryOf(full.status);
    if (category === "done" || category === "cancelled") problems.push(`is ${full.status}`);
    // A review gate parks a parent until a person answers it; that is not work started.
    else if (full.gate_state === "pending") problems.push("is parked behind a review gate (approve it or request changes first)");
    else if (category !== "unstarted" && category !== "ready") problems.push(`was started (it is ${full.status})`);
    else if (full.started_at !== null) problems.push(`was started on ${full.started_at.slice(0, 10)}`);
    if (full.checkout_agent !== null) problems.push(`is checked out by ${full.checkout_agent}`);
    else if (readLocalLease(this.db, row.id) !== null) problems.push("is leased by this device");
    if (this.store.stmt("SELECT 1 FROM issues WHERE id=? AND source IS NOT NULL").get(row.id)) problems.push("has a source agreement record");
    if (full.branch !== null) problems.push(`has work on branch ${full.branch}`);
    const named = (sql: string): string[] => (this.db.prepare(sql).all(row.id) as Array<{ identifier: string }>).map((other) => other.identifier);
    const blocks = named("SELECT i.identifier FROM relations r JOIN issues i ON i.id = r.blocked_id WHERE r.blocker_id = ? AND r.type = 'blocks' ORDER BY i.identifier");
    const waits = named("SELECT i.identifier FROM relations r JOIN issues i ON i.id = r.blocker_id WHERE r.blocked_id = ? AND r.type = 'blocks' ORDER BY i.identifier");
    if (blocks.length > 0) problems.push(`blocks ${blocks.join(", ")} (an idea neither blocks nor waits; remove the dependency first)`);
    if (waits.length > 0) problems.push(`waits on ${waits.join(", ")} (an idea neither blocks nor waits; remove the dependency first)`);
    if (this.store.stmt(`SELECT 1 FROM relations WHERE type IN ('contract', 'may-affect')
          AND (blocker_id = ? OR blocked_id = ?)
        UNION ALL SELECT 1 FROM foreign_relations WHERE local_issue_id = ? LIMIT 1`).get(row.id, row.id, row.id)) {
      problems.push("has a typed dependency (remove the relation first)");
    }
    if (this.store.stmt("SELECT 1 AS hit FROM queue_entries WHERE issue_id = ?").get(row.id)) problems.push("is in the pickup queue (dequeue it first)");
    const milestones = named("SELECT i.identifier FROM milestone_members m JOIN issues i ON i.id = m.milestone_id WHERE m.issue_id = ?");
    if (milestones.length > 0) problems.push(`is a member of milestone ${milestones.join(", ")} (remove it first)`);
    // A person scheduled it, as a plain epic, on a horizon: a raw idea is never scheduled, so the person takes it off first.
    const scheduled = row.plan_maturity === null && row.plan_horizon_id !== null ? named("SELECT identifier FROM issues WHERE id = (SELECT plan_horizon_id FROM issues WHERE id = ?)") : [];
    if (scheduled.length > 0) problems.push(`is scheduled on horizon ${scheduled.join(", ")} (the person takes it off first)`);
    const ideas = this.store.stmt("SELECT i.identifier, i.plan_idea_number, i.title FROM plan_links l JOIN issues i ON i.id = l.idea_id WHERE l.issue_id = ? ORDER BY i.created_at")
      .all(row.id) as Array<{ identifier: string; plan_idea_number: string | null; title: string }>;
    if (ideas.length > 0) problems.push(`is linked to ${ideas.map((idea) => displayRef(idea)).join(", ")} (unlink it first)`);
    return problems;
  }

  // ---------- import: a plan file becomes an idea ----------

  /**
   * Import a file as an idea (`staple idea import`, `import_idea`, the Plan view's Import): a plan
   * written as Markdown maps to the idea's title, sections, open questions and decisions; an HTML
   * page gives its title, a JSX file its name. The original is attached under Files as given.
   * Captured raw unless a maturity is given (a person's call, held to the shaped gate like any:
   * the gate reads everything the import writes, its open questions included). With none given,
   * the idea waits to be classified (`classify`): its plan step asks an agent to read the file,
   * fill the plan and set or propose its stage. One transaction. Answers the idea, how many
   * breakdown rows were read, and what the parser kept elsewhere.
   */
  importPlan(
    file: { name: string; content: string | Uint8Array },
    input: { parent?: string | null; horizon?: string | null; maturity?: string },
    actor: string | null,
    options: PlanWriteOptions = {},
  ): { idea: IdeaDetail; rows: number; warnings: string[] } {
    this.assertEnabled();
    const name = cleanFilename(file.name);
    const read = readImportFile(name, file.content);
    const id = this.store.journaled(() => this.importRead(name, read, input, actor, options, null));
    return { idea: this.detail(id), rows: read.parsed.sections.breakdown.length, warnings: read.parsed.warnings };
  }

  /**
   * One import, inside the caller's transaction: the idea, its original under Files, the classify
   * step when no maturity was chosen and, for a plan file found in the workspace, where it came
   * from (`IMPORT_SOURCE_KEY`) and every other file of its folder, attached beside it.
   */
  private importRead(
    name: string,
    { bytes, parsed }: ReturnType<typeof readImportFile>,
    input: { parent?: string | null; horizon?: string | null; maturity?: string },
    actor: string | null,
    options: PlanWriteOptions,
    source: { path: string; main: string; hash: string; others: Array<{ path: string; bytes: Uint8Array }> } | null,
  ): string {
    const sources = [`${source?.path ?? name} (attached)`, ...parsed.sections.sources];
    const idea = this.captureWith(
      {
        title: parsed.title,
        brief: parsed.brief,
        parent: input.parent ?? null,
        horizon: input.horizon ?? null,
        maturity: input.maturity,
        plan: { ...parsed.sections, sources },
      },
      { questions: parsed.questions, decisions: parsed.decisions },
      actor,
      options,
    );
    this.store.attachFile(idea.id, { filename: name, bytes, caption: source ? `The file this idea was imported from: ${source.main}` : "The file this idea was imported from", author: actor });
    for (const other of source?.others ?? []) {
      this.store.attachFile(idea.id, { filename: cleanFilename(other.path.split("/").pop() ?? other.path), bytes: other.bytes, caption: `Imported with the plan: ${other.path}`, author: actor });
    }
    if (input.maturity === undefined) this.store.putDocument(idea.id, CLASSIFY_KEY, name, { author: actor, changeSummary: "imported: to classify" }, { plan: true });
    if (source) {
      const body = JSON.stringify({ path: source.path, hash: source.hash, files: source.others.map((other) => other.path) });
      this.store.putDocument(idea.id, IMPORT_SOURCE_KEY, body, { author: actor, changeSummary: `imported from ${source.path}` }, { plan: true });
    }
    return idea.id;
  }

  // ---------- Plan files: discovered in the workspace, imported only by the person ----------

  /** The walk's bounds; a test narrows them. */
  discoveryLimits: DiscoveryLimits = DISCOVERY_LIMITS;

  /**
   * Every record imported from a plan file, with where from, in one statement: a tray read, never a
   * list path. A voided one is none: its file reads as if it had never been imported, and may be again.
   */
  private importSources(): ImportSource[] {
    const rows = this.store.stmt(`SELECT i.id, i.identifier, i.plan_idea_number, i.title, r.body FROM documents d
           JOIN document_revisions r ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
           JOIN issues i ON i.id = d.issue_id
          WHERE d.key = ? AND ${standingSql(this.db)} AND trim(r.body) <> '' AND ${visibleSql(this.db, "i")}
          ORDER BY r.created_at, i.id`)
      .all(IMPORT_SOURCE_KEY) as Array<{ id: string; identifier: string | null; plan_idea_number: string | null; title: string; body: string }>;
    const out: ImportSource[] = [];
    for (const row of rows) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.body);
      } catch {
        continue;
      }
      const { path, hash } = (parsed ?? {}) as { path?: unknown; hash?: unknown };
      if (typeof path !== "string" || typeof hash !== "string") continue;
      out.push({
        path,
        hash,
        idea: { id: row.id, number: ideaNumberOf({ identifier: row.identifier ?? "", plan_idea_number: row.plan_idea_number }), identifier: row.identifier === null || isIdeaNumber(row.identifier) ? null : row.identifier, title: row.title },
      });
    }
    return out;
  }

  /**
   * The plan files under the workspace root that the discovery paths reach, each with what it is
   * to the tracker: `new`, `imported` (an idea came from it as it stands: by its path, or by its
   * content found at another path), `changed` (an idea came from this path, and the file has
   * changed since) or `ignored` (the person ignored this path, or this content). An unchanged
   * import outranks an ignore, and an ignore outranks a change. Reads; imports nothing.
   *
   * `root` is the directory that holds `.staple/`; null for a workspace outside any repository,
   * which has none to find.
   */
  discoverFiles(root: string | null): PlanFilesView {
    this.assertEnabled();
    const paths = discoveryPaths(this.store.getSetting(DISCOVERY_PATHS_SETTING));
    const empty = { new: 0, changed: 0, imported: 0, ignored: 0 };
    if (root === null) return { paths, files: [], truncated: false, counts: empty, unavailable: "This workspace is not inside a repository, so there are no plan files to find." };
    const found = discoverPlanFiles(root, paths, this.discoveryLimits);
    const sources = this.importSources();
    // An ignore of content some idea was imported from is spent: an import on another device,
    // offline, outranks it on every device alike, so a later change reads as changed.
    const importedHashes = new Set(sources.map((source) => source.hash));
    const ignored = this.store.ignoredPlanFiles().filter((entry) => !importedHashes.has(entry.hash));
    const counts = { ...empty };
    const files = found.plans.map((plan): PlanFileView => {
      const samePath = sources.filter((source) => source.path === plan.path);
      const exacts = samePath.filter((source) => source.hash === plan.hash);
      const moved = sources.filter((source) => source.hash === plan.hash);
      const ignore = ignored.some((entry) => entry.path === plan.path || entry.hash === plan.hash);
      const changedSinceImport = samePath.length > 0 && exacts.length === 0;
      const state: PlanFileState = exacts.length > 0 ? "imported" : ignore ? "ignored" : changedSinceImport ? "changed" : moved.length > 0 ? "imported" : "new";
      counts[state] += 1;
      const chosen = exacts.at(-1) ?? samePath.at(-1) ?? moved.at(-1);
      const same = exacts.length > 0 ? exacts : moved;
      return { ...plan, state, idea: chosen?.idea ?? null, changedSinceImport, alsoImportedAs: same.filter((source) => source !== chosen).map((source) => source.idea) };
    });
    return { paths, files, truncated: found.truncated, counts, unavailable: null };
  }

  private assertPlanFilesPerson(options: PlanWriteOptions, what: string): void {
    if (!options.person) {
      throw new StapleError("validation", `${what} is the person's: the Plan view's Plan files, or staple idea files with --person. Nothing is imported on its own.`);
    }
  }

  /** A listed plan file by its path as spelled, else by the one path that matches it in any case. */
  private listed(view: PlanFilesView, path: string): PlanFileView | undefined {
    const exact = view.files.find((file) => file.path === path);
    if (exact) return exact;
    const loose = view.files.filter((file) => file.path.toLowerCase() === path.toLowerCase());
    return loose.length === 1 ? loose[0] : undefined;
  }

  private discovered(root: string | null, path: string): PlanFileView | undefined {
    if (root === null) throw new StapleError("validation", "This workspace is not inside a repository, so there are no plan files to import or ignore.");
    return this.listed(this.discoverFiles(root), path);
  }

  /**
   * Import the plan files the person picked, one or many, all or none: each must be one discovery
   * finds now (no other file is read), importable, and not already imported as it stands. Each
   * becomes an idea like an uploaded file does, with its original and, for a folder, every file
   * in it under Files, and remembers where it came from. Importing a file ends its ignore.
   */
  importDiscovered(
    root: string | null,
    paths: readonly string[],
    input: { horizon?: string | null; maturity?: string },
    actor: string | null,
    options: PlanWriteOptions = {},
  ): { imported: Array<{ path: string; idea: ImportSource["idea"] }>; files: PlanFilesView } {
    this.assertEnabled();
    this.assertPlanFilesPerson(options, "Importing plan files");
    const wanted = [...new Set(paths.map(normalizeDiscoveryPath).filter((path) => path !== ""))];
    if (wanted.length === 0) throw new StapleError("validation", "Name at least one plan file to import.");
    if (root === null) throw new StapleError("validation", "This workspace is not inside a repository, so there are no plan files to import.");
    const view = this.discoverFiles(root);
    const picked = wanted.map((path) => {
      const file = this.listed(view, path);
      if (file === undefined) {
        throw new StapleError("not_found", `"${path}" is not a plan file this workspace finds. staple idea files lists them; the paths it looks in are the plan.discoveryPaths setting.`, { path });
      }
      if (file.problem !== null) throw new StapleError("validation", `"${path}" cannot be imported: ${file.problem}.`, { path });
      if (file.state === "imported") {
        throw new StapleError("validation", `"${path}" is already imported, as ${file.idea?.identifier ?? file.idea?.number ?? file.idea?.title}.`, { path, idea: file.idea });
      }
      return file;
    });
    const realRoot = realpathSync(root);
    const reads = [...new Map(picked.map((file) => [file.path, file])).values()].map((file) => {
      // Read only inside the root, through no link, and only what discovery hashed a moment ago.
      const bytesOf = (path: string) => {
        const real = realpathSync(join(root, path));
        if (real !== join(realRoot, path)) throw new StapleError("validation", `"${path}" is reached through a link, so it is not imported.`, { path });
        return new Uint8Array(readFileSync(real));
      };
      const contents = new Map(file.files.map((path) => [path, bytesOf(path)]));
      if (planHashOf(file, contents) !== file.hash) throw new StapleError("conflict", `"${file.path}" changed while it was being imported. Look again, then import it.`, { path: file.path });
      const ext = file.main.slice(file.main.lastIndexOf("."));
      const name = cleanFilename(file.main.split("/").pop()!);
      // A folder's idea is titled for the folder when its main file has no title of its own.
      const read = readImportFile(file.kind === "folder" ? `${file.path.split("/").pop()}${ext}` : name, contents.get(file.main)!);
      return { file, name, read, others: file.files.filter((path) => path !== file.main).map((path) => ({ path, bytes: contents.get(path)! })) };
    });
    const ids = this.store.journaled(() => {
      const out = reads.map(({ file, name, read, others }) => ({
        path: file.path,
        id: this.importRead(name, read, input, actor, options, { path: file.path, main: file.main, hash: file.hash, others }),
      }));
      for (const entry of this.store.ignoredPlanFiles()) {
        if (picked.some((file) => entry.path === file.path || entry.hash === file.hash)) this.store.setIgnoredPlanFile(entry, false, actor);
      }
      return out;
    });
    const files = this.discoverFiles(root);
    const ideas = new Map(this.importSources().map((source) => [source.idea.id, source.idea]));
    return { imported: ids.map(({ path, id }) => ({ path, idea: ideas.get(id)! })), files };
  }

  /**
   * Ignore a discovered plan file, or stop ignoring one: the person's, kept by path and content
   * hash in the synchronized `plan.ignoredFiles`. An ignored file stays listed as ignored, and is
   * never imported unless the person imports it. Stopping an ignore takes a path that is no
   * longer found, too.
   */
  ignoreDiscovered(root: string | null, path: string, ignore: boolean, actor: string | null, options: PlanWriteOptions = {}): PlanFilesView {
    this.assertEnabled();
    this.assertPlanFilesPerson(options, ignore ? "Ignoring plan files" : "Ending an ignore");
    const clean = normalizeDiscoveryPath(path);
    const file = this.discovered(root, clean);
    this.store.journaled(() => {
      if (ignore) {
        if (file === undefined) throw new StapleError("not_found", `"${clean}" is not a plan file this workspace finds, so there is nothing to ignore.`, { path: clean });
        this.store.setIgnoredPlanFile({ path: file.path, hash: file.hash }, true, actor);
        return;
      }
      const at = file?.path ?? clean;
      for (const entry of this.store.ignoredPlanFiles()) {
        if (entry.path === at || (file !== undefined && entry.hash === file.hash)) this.store.setIgnoredPlanFile(entry, false, actor);
      }
    });
    return this.discoverFiles(root);
  }

  // ---------- Scaffold: promote, and the breakdown becomes the epic's tasks ----------

  private promotedKind(): string {
    return this.store.getKinds().some((kind) => kind.id === PROMOTED_KIND) ? PROMOTED_KIND : this.store.defaultKind();
  }

  /**
   * What Scaffold would create, read from the plan as it stands: the epic (this record, promoted),
   * its plan document and acceptance criteria, one task per breakdown row with its estimate,
   * blockers, acceptance and context, and the same for each shaped sub-idea; what the plan lacks
   * (`problems`, which hold the confirm back) and what is worth a look (`warnings`); and the
   * fingerprint of all of it, which the confirm names. The create path builds from this very
   * preview, so what is shown is what is made. Only a record whose state offers Scaffold has one.
   */
  scaffoldPreview(ref: string): ScaffoldPreview {
    this.assertEnabled();
    const row = this.recordRow(ref, false);
    this.scaffoldOffer(row);
    return this.previewOf(row);
  }

  /** The state's offer of Scaffold, refused by name where the state makes none. */
  private scaffoldOffer(row: PlanRow): OfferedAction {
    const offer = this.ideaView(row.id).actions.find((action) => action.id === "scaffold");
    if (offer !== undefined) return offer;
    const state = this.stateOf(row.id);
    if (state === "started") {
      throw new StapleError("validation", `${displayRef(row)} cannot be scaffolded: it was started by promotion or linked work, not by a scaffold. Add tasks to its epic, or adopt more work.`);
    }
    assertIdeaAction(displayRef(row), state, "scaffold", row.kind !== IDEA_KIND);
    throw new StapleError("validation", `${displayRef(row)} offers no Scaffold in its state (${state}).`);
  }

  private previewOf(row: PlanRow): ScaffoldPreview {
    const sections = this.sectionsOf(row.id);
    const decisions = parseDecisions(this.documentBody(row.id, DECISIONS_KEY));
    const keys = new Set(sections.breakdown.map((task) => task.key));
    const titles = new Map(sections.breakdown.map((task) => [task.key, task.title]));
    const identifierOf = (id: string) => (this.store.stmt("SELECT identifier FROM issues WHERE id = ?").get(id) as { identifier: string } | undefined)?.identifier ?? null;
    const children = (this.store.stmt(`SELECT id FROM issues WHERE parent_id = ? AND plan_maturity IS NOT NULL AND ${visibleSql(this.db)} ORDER BY plan_rank`).all(row.id) as Array<{ id: string }>)
      .map((child) => this.ideaView(child.id))
      // A held sub-idea waits for its own turn: its parent's Scaffold leaves it, and what is beneath it.
      .filter((child) => child.heldBy === null && child.actions.some((action) => action.id === "scaffold"))
      .map((child) => this.previewOf(this.row(child.id, false)));
    const hold = this.ideaView(row.id).heldBy;
    const problems = [
      ...(hold === null ? [] : [`${holdLabel(hold)}: ${holdWords(hold)}`]),
      ...this.gateOf(row.id),
      ...children.flatMap((child) => child.problems.map((problem) => `sub-idea "${child.idea.title}": ${problem}`)),
    ];
    // A held sub-idea is left out, and the preview says so: its parent's epic is made without it.
    const left = (this.store.stmt(`SELECT id FROM issues WHERE parent_id = ? AND plan_maturity IS NOT NULL AND ${visibleSql(this.db)} ORDER BY plan_rank`).all(row.id) as Array<{ id: string }>)
      .map((child) => this.ideaView(child.id))
      .filter((child) => child.heldBy !== null && child.state === "shaped")
      .map((child) => `sub-idea "${child.title}" is left out until its turn: ${holdLabel(child.heldBy!)}, ${holdWords(child.heldBy!)}`);
    const warnings = [...planWarnings(sections), ...left, ...children.flatMap((child) => child.warnings.map((warning) => `sub-idea "${child.idea.title}": ${warning}`))];
    const preview: Omit<ScaffoldPreview, "fingerprint"> = {
      idea: { id: row.id, title: row.title },
      epic: {
        identifier: row.kind === IDEA_KIND ? null : row.identifier,
        kind: row.kind === IDEA_KIND ? this.promotedKind() : row.kind,
        planDocument: epicPlanDocument(row.title, sections, decisions),
        acceptance: sections.acceptance,
        promoted: row.kind !== IDEA_KIND,
      },
      tasks: sections.breakdown.map((task) => {
        const inherited = !task.acceptance && sections.acceptance.length > 0;
        return {
          rowId: task.id,
          ...(task.paths ? { paths: task.paths } : {}),
          key: task.key,
          title: taskTitle(task),
          estimate: task.estimate,
          estimatedSeconds: estimateSeconds(task.estimate),
          estimateWarning: estimateProblem(task.estimate),
          blockedBy: task.dependsOn.filter((dep) => keys.has(dep)),
          waitsOutside: task.dependsOn.filter((dep) => !keys.has(dep)),
          acceptance: task.acceptance ? [task.acceptance] : [...sections.acceptance],
          acceptanceInherited: inherited,
          context: taskContextDocument(row.title, ideaNumberOf(row), sections, task, titles),
          existing: identifierOf(scaffoldTaskId(row.id, task.id, row.scaffold_generation)),
        };
      }),
      children,
      problems,
      warnings,
    };
    return { ...preview, fingerprint: digest(preview) };
  }

  /**
   * Scaffold: the idea promotes in place into the epic (stage A), takes its plan document and
   * acceptance criteria, and each breakdown row becomes a child task with its estimate, its
   * blockers (the rows it depends on), its acceptance and a context document. Each shaped
   * sub-idea is scaffolded under it as a child epic.
   *
   * Confirmed only against a preview: `fingerprint` is the one the preview answered, and the
   * write is refused when the plan changed since, or when the plan (here or in a sub-idea it
   * carries) no longer passes the shaped gate. A row's task has an id that follows from the idea
   * and the row, so a retry, a scaffold after rows were added, or a second device scaffolding the
   * same idea offline makes each task once. Scaffold adds the blockers its rows' depends-on name
   * and never removes a blocker someone else set.
   */
  scaffold(ref: string, fingerprint: string | null | undefined, actor: string | null, options: PlanWriteOptions = {}): ScaffoldPreview {
    this.assertEnabled();
    const row = this.recordRow(ref);
    this.allowIdea(row, "scaffold", options);
    this.scaffoldOffer(row);
    if (!fingerprint) {
      throw new StapleError("validation", `Preview ${displayRef(row)}'s scaffold first, then confirm it with the preview's fingerprint: what is created is what was shown.`);
    }
    this.assertNotHeld(row, "scaffolded");
    const preview = this.previewOf(row);
    if (preview.problems.length > 0) {
      throw new StapleError("validation", `${displayRef(row)} is shaped, but its plan is incomplete, so it cannot be scaffolded: ${gateSentence(preview.problems).replace(/^it needs /, "").replace(/ before it is shaped$/, "")}.`, {
        missing: preview.problems,
      });
    }
    if (preview.fingerprint !== fingerprint) {
      throw new StapleError("revision_conflict", `Not scaffolded: the plan changed since the preview (it is at ${preview.fingerprint}, not ${fingerprint}). Preview ${displayRef(row)} again and confirm what it shows now.`, {
        fingerprint: preview.fingerprint,
      });
    }
    this.store.journaled(() => {
      this.build(row, preview, actor, options);
      this.assertMadeWork(row, preview);
    });
    return this.previewOf(this.row(row.id, false));
  }

  /**
   * A scaffold that leaves no task standing made an epic with nothing to work on: every task its
   * rows name was made before and voided. Undone, so nothing is written. The count of undone
   * scaffolds, which keeps the ids of the next one new, only goes up (`cloud/apply.ts`), so this is
   * reached when each task was voided by itself, or the count is wrong.
   */
  private assertMadeWork(row: PlanRow, preview: ScaffoldPreview): void {
    const all = (entry: ScaffoldPreview): string[] => {
      const { generation } = this.store.stmt("SELECT scaffold_generation AS generation FROM issues WHERE id = ?").get(entry.idea.id) as { generation: number | null };
      return [...entry.tasks.map((task) => scaffoldTaskId(entry.idea.id, task.rowId, generation)), ...entry.children.flatMap(all)];
    };
    const ids = all(preview);
    if (ids.length === 0 || ids.some((id) => !this.isVoided(id))) return;
    throw new StapleError(
      "conflict",
      `Scaffolding ${displayRef(row)} would make no task: every one of its breakdown was made before and voided. ` +
        `Restore the ones that were right (staple void restore <ref> --person), or undo the scaffold and scaffold it again. If it was undone already, sync first (staple cloud sync).`,
      { voided: ids.length },
    );
  }

  /** Make what a checked preview shows, its sub-ideas' after its own. */
  private build(row: PlanRow, preview: ScaffoldPreview, actor: string | null, options: PlanWriteOptions): void {
    // Said on the record, so undoing this scaffold returns it to an idea; an epic Promote made stays one.
    if (row.kind === IDEA_KIND) this.promoteRecord(row.id, preview.epic.kind, actor, true);
    const epic = this.store.getIssue(row.id);
    const givesCriteria = preview.epic.acceptance.length > 0 && (epic.acceptanceCriteria ?? []).length === 0;
    if (this.documentBody(row.id, "plan") === null) {
      this.store.putDocument(row.id, "plan", preview.epic.planDocument, { author: actor, changeSummary: givesCriteria ? scaffoldedCriteriaSummary(row.scaffold_generation) : SCAFFOLDED_SUMMARY });
    }
    if (givesCriteria) {
      this.store.updateIssue(row.id, { acceptanceCriteria: preview.epic.acceptance }, actor);
    }
    const idOf = new Map(preview.tasks.map((task) => [task.key, scaffoldTaskId(row.id, task.rowId, row.scaffold_generation)]));
    const byKey = new Map(preview.tasks.map((task) => [task.key, task]));
    let made = 0;
    // Each after the tasks it waits on, so its blockers ride in its own create.
    for (const task of dependencyOrder(preview.tasks.map((task) => ({ key: task.key, dependsOn: task.blockedBy })))) {
      const planned = byKey.get(task.key)!;
      const id = idOf.get(task.key)!;
      const blockers = planned.blockedBy.map((key) => idOf.get(key)!).filter((blocker) => this.issueExists(blocker) && !this.isVoided(blocker));
      if (!this.issueExists(id)) {
        this.store.createIssueResult(
          {
            title: planned.title,
            parent: epic.identifier,
            createdBy: actor,
            acceptanceCriteria: planned.acceptance,
            paths: planned.paths,
            labels: planned.acceptanceInherited ? [INHERITED_ACCEPTANCE_LABEL] : [],
            estimatedSeconds: planned.estimatedSeconds,
            blockedBy: blockers,
            allowDuplicate: true,
            // Its provenance rides in its own create: every device reads the idea and row it came from.
            originKind: SCAFFOLD_ORIGIN_KIND,
            originId: scaffoldOriginId(row.id, planned.rowId, row.scaffold_generation),
          },
          { plan: true, id },
        );
        this.store.putDocument(id, "context", planned.context, { author: actor, changeSummary: SCAFFOLDED_SUMMARY });
        made += 1;
        continue;
      }
      // One a person voided since is a task that should not exist: neither made again nor written to.
      if (this.isVoided(id)) continue;
      const held = new Set(this.store.blockersOf(id).map((blocker) => blocker.id));
      const missing = blockers.filter((blocker) => !held.has(blocker));
      if (missing.length > 0) this.store.setBlockedBy(id, [...held, ...missing], actor ?? "staple");
    }
    insertEvent(this.db, { kind: "idea_scaffolded", issueId: row.id, actor, payload: { tasks: preview.tasks.length, created: made } });
    this.settleMembership(actor);
    for (const child of preview.children) {
      const childRow = this.row(child.idea.id);
      this.allowIdea(childRow, "scaffold", options);
      this.build(childRow, child, actor, options);
    }
  }

  /**
   * Adopt: link an existing issue (an epic or a ticket) to a plan record. For delivery (the
   * default) it is the work the record stands for, and starts it; as exploration it is research
   * or a proof of concept, listed on its own and nothing the record is measured by. An issue the
   * record already links the other way is relinked for this purpose, one field either way.
   */
  adopt(ref: string, issueRef: string, actor: string | null, options: { purpose?: PlanLinkPurpose } = {}): IdeaView {
    this.assertEnabled();
    const purpose = options.purpose ?? "delivery";
    const row = this.recordRow(ref);
    this.allowIdea(row, purpose === "exploration" ? "link_research" : "adopt", {});
    const target = this.store.writeTarget(issueRef);
    if (isPlanKind(target.kind) || target.id === row.id) {
      throw new StapleError("validation", `${displayRef(target)} is an idea; only tracker work can be ${purpose === "exploration" ? "linked as research" : "adopted"}.`);
    }
    if (planLinkPurposeOf(this.db, row.id, target.id) === purpose) return this.ideaView(row.id);
    this.store.journaled(() => {
      this.link(row, target.id, actor, purpose);
      if (purpose === "exploration") this.explore(row.id, actor, "research");
      this.settleMembership(actor);
    });
    return this.ideaView(row.id);
  }

  /**
   * Unlink one issue, whichever way it is linked. The issue may be gone (a rewind removed it): a
   * link names it by id, and that id is accepted here even when nothing resolves it any more.
   * Unlinking delivery work is what a started record offers; unlinking research, what any record
   * that links research offers.
   */
  unlink(ref: string, issueRef: string, actor: string | null): IdeaView {
    this.assertEnabled();
    const row = this.recordRow(ref);
    const linked = [...planLinksOf(this.db, row.id), ...planLinksOf(this.db, row.id, "exploration")];
    const issueId = linked.includes(issueRef.trim()) ? issueRef.trim() : this.store.getIssue(issueRef).id;
    const purpose = planLinkPurposeOf(this.db, row.id, issueId);
    const notLinked = `${issueRef.trim()} is not linked to ${displayRef(row)}.`;
    try {
      this.allowIdea(row, purpose === "exploration" ? "unlink_research" : "unlink", {});
    } catch (error) {
      // Nothing to unlink, in a state that offers no unlinking of work: say both, the missing link first.
      if (purpose === null && error instanceof StapleError) throw new StapleError(error.code, `${notLinked} ${error.message}`, error.detail);
      throw error;
    }
    if (purpose === null) throw new StapleError("validation", notLinked);
    const identifier = (this.store.stmt("SELECT identifier FROM issues WHERE id = ?").get(issueId) as { identifier: string } | undefined)?.identifier ?? issueId;
    this.store.journaled(() => {
      this.writeLink(row.id, issueId, null, actor);
      insertEvent(this.db, { kind: "idea_unlinked", issueId: row.id, actor, payload: { issue: identifier, ...(purpose === "exploration" ? { purpose } : {}) } });
      this.settleMembership(actor);
    });
    return this.ideaView(row.id);
  }

  /** One link, one row, one field of the record's `milestone` entity (`plan-links.ts`). */
  /**
   * Block a plan record on another (`staple idea block`, update_idea's add_blockers, the Plan tab):
   * it waits on that one, and while it has not shipped (or been dropped) the record's Scaffold and
   * Promote are refused and its plan step waits. One field of the record's `milestone` entity
   * (`plan-blockers.ts`). Either may be an idea or a promoted record; an edit, as its state offers
   * one. Refused for itself, a record above or beneath it (a parent's work holds its sub-ideas',
   * so either wait is a cycle), one that is not part of the plan, and an edge that closes a loop.
   * Blocking it on one it is blocked by already changes nothing.
   */
  block(ref: string, blockerRef: string, actor: string | null): IdeaView {
    this.assertEnabled();
    const row = this.recordRow(ref);
    this.allowIdea(row, "edit", {});
    const blocker = this.recordRow(this.store.liveTarget(blockerRef).id, false);
    if ((this.facts().blockers.get(row.id) ?? []).includes(blocker.id)) return this.ideaView(row.id);
    this.assertBlockable(row, blocker);
    this.store.journaled(() => {
      this.writeBlocker(row.id, blocker.id, true, actor);
      insertEvent(this.db, { kind: "idea_blocked", issueId: row.id, actor, payload: { blocker: blocker.id, title: blocker.title } });
    });
    return this.ideaView(row.id);
  }

  /** Refuse an edge that makes a record wait on itself, on one above or beneath it, or on one that waits on it. */
  private assertBlockable(row: PlanRow, blocker: PlanRow): void {
    if (blocker.id === row.id) throw new StapleError("cycle", `${displayRef(row)} cannot be blocked by itself.`);
    const facts = this.facts();
    if (relatedRecords(facts.byId, blocker.id, row.id)) {
      throw new StapleError(
        "validation",
        `${displayRef(row)} cannot be blocked by ${displayRef(blocker)}: one is above the other in the plan, and a parent's work already holds its sub-ideas'.`,
      );
    }
    /**
     * A loop: the blocker already waits on this record, or on one above or beneath it. A record
     * waits on what it is blocked by, on what the ideas above it are blocked by (it is held with
     * them), and on what the records beneath it are blocked by (its work holds theirs).
     */
    const above = (id: string): string[] => {
      const out: string[] = [];
      const seenUp = new Set<string>([id]);
      for (let at = facts.byId.get(id)?.parent_id ?? null; at !== null && facts.byId.has(at) && !seenUp.has(at); at = facts.byId.get(at)!.parent_id) {
        seenUp.add(at);
        out.push(at);
      }
      return out;
    };
    const beneath = (id: string): string[] => {
      const out: string[] = [];
      const queue = [...(facts.childIds.get(id) ?? [])];
      while (queue.length > 0) {
        const at = queue.shift()!;
        if (out.includes(at)) continue;
        out.push(at);
        queue.push(...(facts.childIds.get(at) ?? []));
      }
      return out;
    };
    const seen = new Set<string>();
    const stack = [blocker.id];
    while (stack.length > 0) {
      const at = stack.pop()!;
      if (relatedRecords(facts.byId, at, row.id)) {
        throw new StapleError("cycle", `${displayRef(row)} cannot be blocked by ${displayRef(blocker)}: ${displayRef(blocker)} already waits on it, or on an idea above or beneath it.`);
      }
      if (seen.has(at)) continue;
      seen.add(at);
      for (const holder of [at, ...above(at), ...beneath(at)]) stack.push(...(facts.blockers.get(holder) ?? []));
    }
  }

  /** Remove one edge `block` made. The other record is untouched. */
  unblock(ref: string, blockerRef: string, actor: string | null): IdeaView {
    this.assertEnabled();
    const row = this.recordRow(ref);
    this.allowIdea(row, "edit", {});
    // A blocker this device no longer holds is still removable by its id.
    const held = this.facts().blockers.get(row.id) ?? [];
    const blockerId = held.includes(blockerRef) ? blockerRef : this.row(blockerRef, false).id;
    if (!held.includes(blockerId)) throw new StapleError("validation", `${displayRef(row)} is not blocked by ${blockerRef}.`);
    this.store.journaled(() => {
      this.writeBlocker(row.id, blockerId, null, actor);
      insertEvent(this.db, { kind: "idea_unblocked", issueId: row.id, actor, payload: { blocker: blockerId } });
    });
    return this.ideaView(row.id);
  }

  private link(row: PlanRow, issueId: string, actor: string | null, purpose: PlanLinkPurpose = "delivery"): void {
    const previous = planLinkPurposeOf(this.db, row.id, issueId);
    if (previous === purpose) return;
    const identifier = (this.store.stmt("SELECT identifier FROM issues WHERE id = ?").get(issueId) as { identifier: string }).identifier;
    const value = planLinkValue(actor ?? "unknown", this.store.journal.mutationAt(), purpose);
    this.writeLink(row.id, issueId, value, actor);
    // A relink from the other purpose says so: moving work to research can un-start the record.
    insertEvent(this.db, { kind: "idea_linked", issueId: row.id, actor, payload: { issue: identifier, ...(purpose === "exploration" ? { purpose } : {}), ...(previous !== null ? { from: previous } : {}) } });
    if (purpose === "delivery") this.keepBaselines(row.id, actor);
  }

  // ---------- a voided record leaves the plan (`void-store.ts`) ----------

  /**
   * What the plan holds of these issues, by issue: the horizon each is on, and every link and idea
   * blocker with one of them at either end, listed once, on the first of its ends asked about. What
   * a void keeps, so {@link putBack} can return it. Reads only.
   */
  holdingsOf(ids: readonly string[]): Map<string, PlanHoldings> {
    const out = new Map<string, PlanHoldings>();
    const asked = new Set(ids);
    const owner = (first: string, second: string): PlanHoldings => {
      const id = asked.has(first) ? first : second;
      let held = out.get(id);
      if (!held) out.set(id, (held = {}));
      return held;
    };
    const list = JSON.stringify(ids);
    const among = "IN (SELECT value FROM json_each(?))";
    for (const row of this.store.stmt(`SELECT id, plan_horizon_id AS horizon FROM issues WHERE id ${among} AND plan_horizon_id IS NOT NULL`).all(list) as Array<{ id: string; horizon: string }>) {
      owner(row.id, row.id).horizon = row.horizon;
    }
    for (const row of this.store.stmt(`SELECT idea_id, issue_id, linked_by, linked_at, purpose FROM plan_links WHERE idea_id ${among} OR issue_id ${among} ORDER BY linked_at, idea_id, issue_id`)
      .all(list, list) as Array<{ idea_id: string; issue_id: string; linked_by: string; linked_at: string; purpose: PlanLinkPurpose }>) {
      (owner(row.idea_id, row.issue_id).links ??= []).push({ idea: row.idea_id, issue: row.issue_id, value: planLinkValue(row.linked_by, row.linked_at, row.purpose) });
    }
    for (const row of this.store.stmt(`SELECT idea_id AS idea, blocker_id AS blocker FROM plan_blockers WHERE idea_id ${among} OR blocker_id ${among} ORDER BY idea_id, blocker_id`)
      .all(list, list) as Array<{ idea: string; blocker: string }>) {
      (owner(row.idea, row.blocker).blockers ??= []).push(row);
    }
    return out;
  }

  /**
   * Take voided issues out of the plan: off their horizons, and out of every link and idea blocker.
   * One that names nothing in it may still have held a horizon open, through the record above it.
   */
  withdraw(held: ReadonlyMap<string, PlanHoldings>, actor: string | null): void {
    if (held.size === 0 && !this.store.planningOn()) return;
    for (const [id, holdings] of held) {
      if (holdings.horizon) this.place(id, null, actor);
      for (const link of holdings.links ?? []) this.writeLink(link.idea, link.issue, null, actor);
      for (const edge of holdings.blockers ?? []) this.writeBlocker(edge.idea, edge.blocker, null, actor);
    }
    this.settleMembership(actor);
  }

  /**
   * Return what {@link withdraw} took of one issue. Answers what could not go back, each as a
   * sentence, and what only waits for its other end to be restored: that belongs to the other end now.
   */
  putBack(id: string, holdings: PlanHoldings, actor: string | null): { lost: string[]; waiting: Map<string, PlanHoldings> } {
    const lost: string[] = [];
    const waiting = new Map<string, PlanHoldings>();
    const row = (of: string) => this.store.stmt("SELECT id, identifier, title, voided_at FROM issues WHERE id = ?").get(of) as
      | { id: string; identifier: string; title: string; voided_at: string | null }
      | undefined;
    const later = (of: string): PlanHoldings => {
      let held = waiting.get(of);
      if (!held) waiting.set(of, (held = {}));
      return held;
    };
    if (holdings.horizon) {
      if (this.listedHorizon(holdings.horizon)) this.place(id, holdings.horizon, actor);
      else lost.push("the horizon it was on is gone");
    }
    for (const link of holdings.links ?? []) {
      const other = row(link.idea === id ? link.issue : link.idea);
      if (!other) lost.push("a record it was linked to in the plan is gone");
      else if (other.voided_at !== null) (later(other.id).links ??= []).push(link);
      else if (planLinkPurposeOf(this.db, link.idea, link.issue) === null) this.writeLink(link.idea, link.issue, link.value, actor);
    }
    for (const edge of holdings.blockers ?? []) {
      const other = row(edge.idea === id ? edge.blocker : edge.idea);
      if (!other) lost.push("an idea it waited on, or that waited on it, is gone");
      else if (other.voided_at !== null) (later(other.id).blockers ??= []).push(edge);
      else {
        try {
          // The same rules as a new one: the plan may have grown a loop through here meanwhile.
          this.assertBlockable(this.row(edge.idea, false), this.row(edge.blocker, false));
          this.writeBlocker(edge.idea, edge.blocker, true, actor);
        } catch (error) {
          if (!(error instanceof StapleError)) throw error;
          lost.push(error.message);
        }
      }
    }
    return { lost, waiting };
  }

  /** Rebuild the horizons' members after records came back ({@link settleMembership}). */
  settle(actor: string | null): void {
    this.settleMembership(actor);
  }

  private place(id: string, horizonId: string | null, actor: string | null): void {
    const now = this.store.journal.mutationAt();
    this.store.stmt("UPDATE issues SET plan_horizon_id = ?, updated_at = ? WHERE id = ?").run(horizonId, now, id);
    this.store.journal.record({ entity: "issue", entityId: id, verb: "update", payload: { planHorizonId: horizonId, updatedAt: now }, actor });
  }

  private writeLink(ideaId: string, issueId: string, value: PlanLinkValue | null, actor: string | null): void {
    writePlanLink(this.db, ideaId, issueId, value);
    this.store.journal.record({ entity: "milestone", entityId: ideaId, verb: "update", payload: { [planLinkField(issueId)]: value }, actor });
  }

  private writeBlocker(ideaId: string, blockerId: string, value: true | null, actor: string | null): void {
    writePlanBlocker(this.db, ideaId, blockerId, value);
    this.store.journal.record({ entity: "milestone", entityId: ideaId, verb: "update", payload: { [planBlockerField(blockerId)]: value }, actor });
  }

  // ---------- the baseline ----------

  /**
   * The first planned window a record has once it is started itself is kept as its baseline. Run
   * after anything that can start it (a promotion, a link) or give a started record its first
   * window. A sub-idea's start is its own and starts no baseline above it. A baseline that exists
   * is never moved here.
   */
  private keepBaselines(id: string, actor: string | null): void {
    const row = this.db.prepare(`SELECT ${PLAN_COLUMNS} FROM issues WHERE id = ?`).get(id) as unknown as PlanRow | undefined;
    if (!row || row.plan_maturity === null) return;
    const hasWindow = row.plan_start !== null || row.plan_target !== null;
    const hasBaseline = row.plan_baseline_start !== null || row.plan_baseline_target !== null;
    const started = row.kind !== IDEA_KIND || planLinksOf(this.db, row.id).length > 0;
    if (hasWindow && !hasBaseline && started) {
      this.write(row.id, { plan_baseline_start: row.plan_start, plan_baseline_target: row.plan_target }, actor, "idea_baseline_kept", {
        start: row.plan_start,
        target: row.plan_target,
      });
    }
  }

  /** Reset baseline: the current planned window becomes the baseline. The person's, and only on request. */
  resetBaseline(ref: string, actor: string | null, options: PlanWriteOptions = {}): IdeaView {
    this.assertEnabled();
    const row = this.recordRow(ref);
    this.allowIdea(row, "reset_baseline", options);
    this.store.journaled(() =>
      this.write(row.id, { plan_baseline_start: row.plan_start, plan_baseline_target: row.plan_target }, actor, "idea_baseline_reset", {
        from: { start: row.plan_baseline_start, target: row.plan_baseline_target },
        to: { start: row.plan_start, target: row.plan_target },
      }),
    );
    return this.ideaView(row.id);
  }

  // ---------- horizons: milestones the plan shows as columns (all the person's) ----------

  private insertHorizon(name: string, date: string | null, rank: number, actor: string | null, id?: string, fields?: HorizonFields): string {
    const issue = this.store.createIssue({ ...fields, title: name, kind: MILESTONE_KIND, createdBy: actor, allowDuplicate: true }, { plan: true, id });
    this.write(issue.id, { plan_rank: rank }, actor, "horizon_created", { date });
    if (date !== null) this.store.milestones().update(issue.id, { targetDate: date }, actor, { plan: true });
    return issue.id;
  }

  /** A name names one horizon: the surfaces that take a horizon by name (`--horizon`, list_ideas) resolve it. */
  private assertHorizonNameFree(name: string, except: string | null): void {
    const taken = this.horizonRows().find((row) => row.id !== except && row.title.trim().toLowerCase() === name.toLowerCase());
    if (taken) throw new StapleError("validation", `A horizon is already named ${taken.title} (${taken.identifier}); give this one another name.`, { horizon: taken.identifier });
  }

  /** A dated horizon goes in date order among the dated ones; an undated one goes last. */
  createHorizon(input: { name: string; date?: string | null } & HorizonFields, actor: string | null, options: PlanWriteOptions = {}): HorizonView {
    this.assertEnabled();
    this.steer("horizons", null, options);
    const { name: title, date: target, ...fields } = input;
    const name = oneLine(title ?? "", "A horizon's name");
    this.assertHorizonNameFree(name, null);
    const date = target ? parsePlanDate(target) : null;
    const id = this.store.journaled(() => {
      const rows = this.horizonRows();
      const next = date === null ? undefined : rows.find((row) => row.target_date === null || row.target_date > date);
      const rank = next === undefined ? (rows.at(-1)?.plan_rank ?? 0) + RANK_STEP : this.rankBefore("horizons", null, next.id, actor);
      return this.insertHorizon(name, date, rank, actor, undefined, fields);
    });
    return this.horizonOf(id);
  }

  updateHorizon(ref: string, patch: HorizonPatch, actor: string | null, options: PlanWriteOptions = {}): HorizonView {
    this.assertEnabled();
    const row = this.horizonRow(ref);
    this.steer("horizons", row.identifier, options);
    if (patch.name !== undefined) this.allowHorizon(row, "rename");
    if (patch.date !== undefined) this.allowHorizon(row, "date");
    if (patch.before !== undefined) this.allowHorizon(row, "reorder");
    const name = patch.name === undefined ? undefined : oneLine(patch.name, "A horizon's name");
    if (name !== undefined) this.assertHorizonNameFree(name, row.id);
    this.store.journaled(() => {
      if (name !== undefined) {
        const report = trackInstructionMoves(this.store, horizonInstructionRoots(this.db, row.id), actor);
        this.store.updateIssue(row.id, { title: name }, actor, undefined, { plan: true });
        report();
      }
      if (patch.date !== undefined) {
        this.store.milestones().update(row.id, { targetDate: patch.date === null ? null : parsePlanDate(patch.date) }, actor, { plan: true });
      }
      if (patch.before !== undefined) this.write(row.id, { plan_rank: this.rankBefore("horizons", row.id, patch.before, actor) }, actor, "horizon_updated", { fields: ["plan_rank"] });
    });
    return this.horizonOf(row.id);
  }

  /**
   * A horizon's run setting: how far agents take it when they pick its work up (`mode`), and its
   * goal, the milestone's acceptance criteria. Both are the person's; nothing runs from here.
   * Agents read them in every take of the horizon's work (`instructions.ts`, "horizon-run").
   */
  setHorizonRun(ref: string, patch: { mode?: RunMode | null; goal?: readonly string[] }, actor: string | null, options: PlanWriteOptions = {}): HorizonView {
    this.assertEnabled();
    const row = this.horizonRow(ref);
    this.allowHorizon(row, "run");
    this.steer("horizons", row.identifier, options);
    if (patch.mode !== undefined && patch.mode !== null && !isRunMode(patch.mode)) {
      throw new StapleError("validation", `A horizon runs ${RUN_MODE_IDS.map((id) => `${id} (${RUN_MODES[id].label.toLowerCase()})`).join(", ")}; not "${String(patch.mode)}".`);
    }
    this.store.journaled(() => {
      const report = trackInstructionMoves(this.store, horizonInstructionRoots(this.db, row.id), actor);
      if (patch.mode !== undefined && patch.mode !== row.plan_run_mode) this.write(row.id, { plan_run_mode: patch.mode }, actor, "horizon_updated", { fields: ["plan_run_mode"] });
      if (patch.goal !== undefined) this.store.milestones().update(row.id, { acceptanceCriteria: [...patch.goal] }, actor, { plan: true });
      report();
    });
    return this.horizonOf(row.id);
  }

  /**
   * Archive a horizon the person is done with (design/plan.md, "Archiving a horizon"): it moves to
   * History and out of every place work is moved to. Nothing else changes: it stays a listed
   * horizon, so what it carries stays carried, its members stay its members and its accounting is
   * unchanged; nothing it delivered lands in Not scheduled. The person's, offered while its state
   * does (planned or shipped, never active) and refused, with the reason, while an idea on it is
   * not shipped, its close waits for approval or it is in the queue (`archiveHeldBack`).
   */
  archiveHorizon(ref: string, actor: string | null, options: PlanWriteOptions = {}): HorizonView {
    this.assertEnabled();
    const row = this.horizonRow(ref);
    this.steer("horizons", row.identifier, options);
    this.allowHorizon(row, "archive");
    const view = this.horizonOf(row.id);
    const held = archiveHeldBack(view);
    if (held !== null) throw new StapleError("validation", `${row.title} (${row.identifier}) cannot be archived yet. ${held}`, { horizon: row.identifier, held: view.held, queued: view.queued, awaitingApproval: view.awaitingApproval });
    this.store.journaled(() => this.write(row.id, { plan_archived: 1 }, actor, "horizon_archived", { fields: ["plan_archived"] }));
    return this.horizonOf(row.id);
  }

  /**
   * Archive each horizon named, as `archiveHorizon` does one: the visible ones the page offers an
   * Archive all over, never every horizon in the workspace. Each is its own write, and one that is
   * refused (held back, active, archived already) leaves the rest to go ahead; the answer says which.
   */
  archiveHorizons(refs: readonly string[], actor: string | null, options: PlanWriteOptions = {}): BatchResult {
    return this.batch(refs, "Archiving needs the horizons to archive: ref, or refs.", (ref) => this.archiveHorizon(ref, actor, options).id);
  }

  /**
   * Move each record or plain epic named onto `horizon`, or off every horizon (null), as `update`
   * and `scheduleEpic` do one: the person's, and held to each one's own state. One that is refused
   * (its state does not offer a move, a finished epic, a record's work) leaves the rest to move,
   * and the answer names each with why, so a bulk triage or a Finish horizon says what it left.
   */
  bulkSchedule(refs: readonly string[], horizon: string | null, actor: string | null, options: ScheduleOptions & { plainEpics?: boolean } = {}): BatchResult & ScheduleReport {
    this.assertEnabled();
    this.steer("horizon", null, options);
    const target = horizon === null ? null : this.scheduleTargetRow(horizon).id;
    const previous = options.reportPlacements ? this.facts() : null;
    const moved: PlanRow[] = [];
    const single = { person: options.person };
    const result = this.batch(refs, "Moving needs the ideas or epics to move: refs.", (ref) => {
      const row = this.row(ref, false);
      const plain = row.kind === PROMOTED_KIND && row.plan_maturity === null;
      if (plain && options.plainEpics === false) {
        throw new StapleError("validation", `${row.identifier} is a plain epic (no idea behind it): scheduling one on a horizon is part of the unified workflow, which is off here.`, { kind: row.kind });
      }
      // Already where it is asked to go: nothing moves, and it is not counted as moved.
      // Anything that is neither (a task, say) goes on to the write, which refuses it with why.
      const record = plain ? undefined : this.facts().records.get(row.id);
      const at = plain ? (this.listedHorizon(row.plan_horizon_id) ? row.plan_horizon_id : null) : record?.horizonId;
      if (at !== undefined && at === target) return { id: row.id, changed: false };
      const id = plain ? this.scheduleEpic(row.id, target, actor, single).id : this.update(row.id, { horizon: target }, actor, single).id;
      if (options.reportPlacements) moved.push(row);
      return { id, changed: true };
    });
    return previous ? { ...result, ...this.placementsAfterMove(moved, previous) } : result;
  }

  /**
   * Run `one` for each issue named once, in order: what it changed, what it left as it was, and
   * what it refused with why. Two refs naming one issue (its id and its number) are one.
   */
  private batch(refs: readonly string[], none: string, one: (ref: string) => string | { id: string; changed: boolean }): BatchResult {
    const named = [...new Set(refs.map((ref) => (typeof ref === "string" ? ref.trim() : "")).filter((ref) => ref !== ""))];
    if (named.length === 0) throw new StapleError("validation", none);
    const done: string[] = [];
    const unchanged: string[] = [];
    const refused: BatchRefusal[] = [];
    const seen = new Set<string>();
    for (const ref of named) {
      try {
        const id = this.store.getIssue(ref).id;
        if (seen.has(id)) continue;
        seen.add(id);
        const result = one(ref);
        if (typeof result === "string") done.push(result);
        else (result.changed ? done : unchanged).push(result.id);
      } catch (error) {
        if (!(error instanceof StapleError)) throw error;
        refused.push({ ref, message: error.message });
      }
    }
    return { done, unchanged, refused };
  }

  /** Restore an archived horizon to the Roadmap: the person's, whatever its state. Nothing else changes. */
  unarchiveHorizon(ref: string, actor: string | null, options: PlanWriteOptions = {}): HorizonView {
    this.assertEnabled();
    const row = this.horizonRow(ref);
    this.steer("horizons", row.identifier, options);
    this.allowHorizon(row, "unarchive");
    this.store.journaled(() => this.write(row.id, { plan_archived: null }, actor, "horizon_unarchived", { fields: ["plan_archived"] }));
    return this.horizonOf(row.id);
  }

  /**
   * Remove a horizon: the milestone is cancelled (issues are never deleted) and the records and
   * plain epics on it that are still to be delivered become unscheduled. What it delivered keeps
   * the horizon it shipped on: a shipped or dropped record, and a finished plain epic, which no
   * one may schedule again. Refused while it holds open work or sits in the queue: cancelling
   * it then would leave that work inside a cancelled milestone, or take the horizon off the queue
   * without anyone deciding to, so the refusal names what to move first. A voided record that
   * still names it is written to by nothing but a restore, which finds the horizon gone.
   */
  removeHorizon(ref: string, actor: string | null, options: PlanWriteOptions = {}): PlanView {
    this.assertEnabled();
    const row = this.horizonRow(ref);
    this.steer("horizons", row.identifier, options);
    // The lifecycle's remove cell, said with what to move first: an active horizon is one holding
    // open work, and this refuses exactly that, and a queued one; planned and done ones may go.
    this.assertRemovable(row);
    this.store.journaled(() => {
      const on = this.store.stmt(`SELECT id, plan_maturity, status FROM issues WHERE ${SCHEDULED_ON_HORIZON} AND plan_horizon_id = ? AND ${visibleSql(this.db)}`).all(row.id) as Array<{ id: string; plan_maturity: string | null; status: string }>;
      const records = this.facts().records;
      const delivered = (item: { id: string; plan_maturity: string | null; status: string }): boolean => {
        if (item.plan_maturity === null) {
          const category = this.store.categoryOf(item.status);
          return category === "done" || category === "cancelled";
        }
        const state = records.get(item.id)?.state;
        return state === "shipped" || state === "dropped";
      };
      for (const idea of on.filter((item) => !delivered(item))) this.write(idea.id, { plan_horizon_id: null }, actor, idea.plan_maturity === null ? "epic_scheduled" : "idea_updated", { fields: ["plan_horizon_id"] });
      this.settleMembership(actor);
      this.store.updateIssue(row.id, { status: this.store.primaryStatusFor("cancelled") }, actor, undefined, { plan: true });
    });
    return this.view();
  }

  private assertRemovable(row: PlanRow): void {
    const name = `${row.title} (${row.identifier})`;
    if (this.store.stmt("SELECT 1 AS hit FROM queue_entries WHERE issue_id = ?").get(row.id)) {
      throw new StapleError("validation", `${name} is in the queue. Take it off first (staple queue rm ${row.identifier}), then remove the horizon.`, {
        horizon: row.identifier,
        queued: true,
      });
    }
    const resolved = this.resolvedStatuses();
    const byHand = (
      this.store.stmt("SELECT i.identifier, i.status FROM milestone_members m JOIN issues i ON i.id = m.issue_id WHERE m.milestone_id = ? ORDER BY m.rank")
        .all(row.id) as Array<{ identifier: string; status: string }>
    )
      .filter((member) => !resolved.has(member.status))
      .map((member) => member.identifier);
    const placedBy = new Map<string, string>();
    for (const record of this.db.prepare(`SELECT ${PLAN_COLUMNS} FROM issues WHERE ${SCHEDULED_ON_HORIZON} AND plan_horizon_id = ? AND ${visibleSql(this.db)}`).all(row.id) as unknown as PlanRow[]) {
      // A plain epic holds the horizon only where the plan places it: one that is a record's work since is that record's.
      if (record.plan_maturity === null && !this.store.stmt("SELECT 1 AS hit FROM plan_members WHERE issue_id = ? AND milestone_id = ?").get(record.id, row.id)) continue;
      const work = [...(record.kind === IDEA_KIND ? [] : [record.id]), ...planLinksOf(this.db, record.id)];
      const open = work.some((id) => {
        const status = (this.store.stmt("SELECT status FROM issues WHERE id = ?").get(id) as { status: string } | undefined)?.status;
        return status !== undefined && !resolved.has(status);
      });
      if (open) placedBy.set(record.id, record.kind === IDEA_KIND ? `the idea "${record.title}" (${record.id})` : record.identifier);
    }
    if (byHand.length === 0 && placedBy.size === 0) return;
    const moves = [
      ...[...placedBy.values()].map((what) => `${what}: move it to another horizon or unschedule it (staple idea set <id> --horizon <other|none> --person)`),
      ...byHand.map((identifier) => `${identifier}, placed by hand: staple milestone rm ${row.identifier} ${identifier}`),
    ];
    throw new StapleError("validation", `${name} holds open work, which removing it would leave inside a cancelled milestone. Move it first: ${moves.join("; ")}.`, {
      horizon: row.identifier,
      records: [...placedBy.keys()],
      members: byHand,
    });
  }

  private horizonOf(id: string): HorizonView {
    const horizon = this.view().horizons.find((view) => view.id === id);
    if (!horizon) throw new StapleError("not_found", "That horizon is not open.");
    return horizon;
  }

  // ---------- order ----------

  private nextRecordRank(): number {
    const row = this.store.stmt("SELECT MAX(plan_rank) AS rank FROM issues WHERE plan_maturity IS NOT NULL").get() as { rank: number | null };
    return (row.rank ?? 0) + RANK_STEP;
  }

  /**
   * The rank that puts `id` immediately before `beforeRef` among the plan's records or its
   * horizons (`null`: at the end). Ranks are sparse; when two neighbours leave no room, the rows
   * are renumbered in their current order first.
   */
  private rankBefore(among: "records" | "horizons", id: string | null, beforeRef: string | null, actor: string | null): number {
    const ordered = (among === "records" ? this.recordRows() : this.horizonRows()).filter((row) => row.id !== id);
    if (beforeRef === null) return (ordered.at(-1)?.plan_rank ?? 0) + RANK_STEP;
    const before = among === "records" ? this.recordRow(beforeRef) : this.horizonRow(beforeRef);
    const index = ordered.findIndex((row) => row.id === before.id);
    const lower = index > 0 ? (ordered[index - 1]!.plan_rank ?? null) : null;
    const rank = rankBetween(lower, before.plan_rank ?? null);
    if (rank !== null && before.plan_rank !== null) return rank;
    const ranks = renumberedRanks(ordered.length);
    ordered.forEach((row, position) => {
      if (row.plan_rank !== ranks[position]) this.write(row.id, { plan_rank: ranks[position] }, actor, "plan_renumbered");
      row.plan_rank = ranks[position]!;
    });
    return rankBetween(index > 0 ? ranks[index - 1]! : null, ranks[index]!) ?? ranks[index]! - 1;
  }
}

/**
 * A record's state and the actions it offers, with the preconditions the table cannot know: the
 * epic opens only once promoted, and unlinking needs a link.
 */
function ideaLifecycle(input: {
  state: IdeaState;
  promoted: boolean;
  /** A started record still exploring offers Mark shaped on top of its row. */
  maturity: string;
  /** Marked delivered outside the tracker: its edits and clearing the mark on top of its row. */
  delivered: boolean;
  ownLinks: number;
  /** What the shaped gate still needs, read only when the state offers shaping. */
  gate: () => string[];
  /** Scaffolded before: a started record scaffolds again only then, to add new rows. */
  scaffolded: boolean;
  /** A shaped plan that no longer passes the gate: Scaffold and Promote are held back, saying why. */
  planIncomplete: readonly string[];
  /** Ideas above it not shaped, or blockers not shipped: Scaffold and Promote are held back, saying why. */
  heldBy: IdeaHold | null;
  /** A proposal to be marked shaped stands: only then is it offered for dismissal. */
  proposed: boolean;
}): { state: IdeaState; actions: OfferedAction[] } {
  const actions: OfferedAction[] = [];
  // Mark shaped and Propose shaped read the same gate: once.
  let gated: string[] | null = null;
  const gate = (): string[] => (gated ??= input.gate());
  for (const id of ideaOffered(input.state, input.promoted, input.maturity, input.delivered)) {
    if (id === "open_epic" && !input.promoted) continue;
    // A started record that was promoted or linked some other way has nothing to scaffold into.
    if (id === "scaffold" && input.state === "started" && !input.scaffolded) continue;
    // Nothing to dismiss while nothing is proposed.
    if (id === "dismiss_proposal" && !input.proposed) continue;
    const rule = IDEA_ACTIONS[id];
    const offered: OfferedAction = { id, label: rule.label, who: rule.who };
    if (id === "unlink" && input.ownLinks === 0) offered.disabledReason = "Nothing is linked to it.";
    if (id === "shape" || id === "propose_shape") {
      const missing = gate();
      if (missing.length > 0) offered.disabledReason = `It needs ${gateSentence(missing).replace(/^it needs /, "")}.`;
    }
    if ((id === "scaffold" || id === "promote") && input.planIncomplete.length > 0) {
      offered.disabledReason = `Plan incomplete: it needs ${gateSentence(input.planIncomplete).replace(/^it needs /, "").replace(/ before it is shaped$/, "")}.`;
    } else if ((id === "scaffold" || id === "promote") && input.heldBy !== null) {
      offered.disabledReason = `${capitalized(holdLabel(input.heldBy))}: ${holdWords(input.heldBy)}.`;
    }
    actions.push(offered);
  }
  return { state: input.state, actions };
}

/**
 * A horizon's state and offers (`horizonOffered`). Removing it is held back while it sits in the
 * queue: take it off first. Archiving is held back, with the reason, while anything keeps it from
 * being finished with (`archiveHeldBack`).
 */
function horizonLifecycle(input: { shipped: boolean; openWork: number; queued: boolean; held: number; awaitingApproval: boolean; archived: boolean }): { state: HorizonState; actions: OfferedAction[] } {
  const state = horizonState(input);
  const archiveHeld = archiveHeldBack(input);
  return {
    state,
    actions: horizonOffered(state, input.archived).map((id) => ({
      id,
      label: HORIZON_ACTIONS[id].label,
      who: HORIZON_ACTIONS[id].who,
      ...(id === "remove" && input.queued ? { disabledReason: "It is in the queue; take it off first." } : {}),
      ...(id === "queue" && input.queued ? { disabledReason: "It is in the queue already." } : {}),
      ...(id === "archive" && archiveHeld !== null ? { disabledReason: archiveHeld } : {}),
    })),
  };
}

/**
 * Sections with a checked patch applied: each section given replaces the stored one whole. A
 * breakdown row keeps its id: the one it names, else the stored row with its key, else a new one.
 */
export function mergeSections(base: PlanSections, patch: PlanPatch): PlanSections {
  const out: PlanSections = { ...base };
  const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : []);
  if (patch.goal !== undefined) out.goal = text(patch.goal);
  if (patch.context !== undefined) out.context = text(patch.context);
  if (patch.outOfScope !== undefined) out.outOfScope = text(patch.outOfScope);
  if (patch.risks !== undefined) out.risks = text(patch.risks);
  if (patch.acceptance !== undefined) out.acceptance = list(patch.acceptance);
  if (patch.dependencies !== undefined) out.dependencies = list(patch.dependencies);
  if (patch.sources !== undefined) out.sources = list(patch.sources);
  if (patch.breakdown !== undefined) {
    const inputs = patch.breakdown.map((row: BreakdownRowInput) => normalizeRow(row));
    const keys = new Set<string>();
    for (const row of inputs) {
      if (keys.has(row.key)) throw new StapleError("validation", `Two task breakdown rows share the key ${row.key}; each row needs its own.`);
      keys.add(row.key);
    }
    const named = new Set(inputs.map((row) => row.id).filter((id): id is string => id !== null));
    const used = new Set<string>();
    out.breakdown = inputs.map((row) => {
      let id = row.id;
      if (id !== null && used.has(id)) throw new StapleError("validation", `Two task breakdown rows share the id ${id}; each row has its own.`);
      id ??= base.breakdown.find((held) => held.key === row.key && !used.has(held.id) && !named.has(held.id))?.id ?? randomUUID();
      used.add(id);
      return { ...row, id };
    });
  }
  return out;
}

/**
 * The horizon a reference names: its id, its identifier or its name, in any case. A name that
 * names none, or that several horizons carry (two devices can each create one), is refused
 * rather than read as no horizon, which would answer the unscheduled records instead.
 */
export function horizonNamed(view: Pick<PlanView, "horizons">, ref: string): HorizonView {
  const wanted = ref.trim().toLowerCase();
  const exact = view.horizons.find((horizon) => horizon.id === ref || horizon.identifier.toLowerCase() === wanted);
  if (exact) return exact;
  const named = view.horizons.filter((horizon) => horizon.name.trim().toLowerCase() === wanted);
  if (named.length === 1) return named[0]!;
  if (named.length > 1) {
    throw new StapleError("validation", `${named.length} horizons are named "${ref}": ${named.map((horizon) => horizon.identifier).join(", ")}. Name one by its identifier.`, { horizons: named.map((horizon) => horizon.identifier) });
  }
  const known = view.horizons.map((horizon) => `${horizon.name} (${horizon.identifier})`).join(", ");
  throw new StapleError("not_found", `No horizon is named "${ref}". The horizons are: ${known || "none"}.`);
}

/**
 * The records on a horizon: those it carries (`carriedBy`), scheduled on it or following a parent
 * scheduled on it, as its column and counts read them; and the dropped ones scheduled on it, which
 * keep their horizon though nothing carries them.
 */
export function ideasOnHorizon(view: PlanView, ref: string): IdeaView[] {
  const horizon = horizonNamed(view, ref);
  return view.ideas.filter((idea) => idea.carriedBy === horizon.id || (idea.state === "dropped" && idea.horizonId === horizon.id));
}

/** Where a record sits, in words: its horizon, `<horizon> (via parent)` when it follows one, else `unscheduled`. */
export function horizonWords(idea: Pick<IdeaView, "horizonId" | "carriedBy">, view: Pick<PlanView, "horizons">): string {
  const on = view.horizons.find((horizon) => horizon.id === idea.horizonId);
  if (on) return on.name;
  const via = view.horizons.find((horizon) => horizon.id === idea.carriedBy);
  return via ? `${via.name} (via parent)` : "unscheduled";
}

/** The first line with text in it, trimmed and without the Markdown marker that opens it (a heading, quote or list item); null for none. */
function firstLine(text: string | null): string | null {
  return text?.split("\n").map((line) => line.trim().replace(/^(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, "").trim()).find((line) => line !== "") ?? null;
}

/**
 * A dropped record keeps its horizon and planned dates. Raw holds neither (it offers no schedule
 * and no plan dates), and a record restored into raw could not shed them: so it is restored to
 * exploring or shaped instead, which hold both.
 */
function assertRestorableToRaw(row: Pick<PlanRow, "identifier" | "title" | "plan_start" | "plan_target">, onHorizon: boolean, research = false): void {
  const held = [onHorizon ? "a horizon" : null, row.plan_start !== null || row.plan_target !== null ? "planned dates" : null, research ? "linked research" : null].filter(
    (part): part is string => part !== null,
  );
  if (held.length === 0) return;
  const subject = displayRef(row);
  throw new StapleError(
    "validation",
    `${subject.charAt(0).toUpperCase()}${subject.slice(1)} cannot be restored to raw while it holds ${held.join(" and ")}, which a raw idea never has: restore it to exploring or shaped.`,
    { state: "dropped", action: "restore", held },
  );
}

/** The shaped gate as a refusal: what the plan still needs, named. */
function capitalized(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function assertShaped(subject: string, missing: readonly string[]): void {
  if (missing.length === 0) return;
  throw new StapleError("validation", `${subject.charAt(0).toUpperCase()}${subject.slice(1)} cannot be marked shaped yet: ${gateSentence(missing)}.`, { missing });
}

/** A task's title from its row: the key leads, so the plan and the tracker name it alike. */
function taskTitle(row: BreakdownRow): string {
  const clean = row.title.replace(/\*\*(.*?)\*\*/g, "$1").replace(/\s+/g, " ").trim();
  return /^\d/.test(row.key) ? `${row.key} ${clean}` : clean;
}

/** The epic's plan document: the idea's goal, context, decisions, scope and risks, as one page. */
function epicPlanDocument(title: string, sections: PlanSections, decisions: readonly string[]): string {
  const parts = [`# ${title}`];
  if (sections.goal) parts.push(`## Goal\n\n${sections.goal}`);
  if (sections.context) parts.push(`## Context and constraints\n\n${sections.context}`);
  if (decisions.length > 0) parts.push(`## Decisions\n\n${decisions.map((decision) => `- ${decision}`).join("\n")}`);
  if (sections.dependencies.length > 0) parts.push(`## Dependencies\n\n${sections.dependencies.map((dep) => `- ${dep}`).join("\n")}`);
  if (sections.outOfScope) parts.push(`## Out of scope\n\n${sections.outOfScope}`);
  if (sections.risks) parts.push(`## Risks\n\n${sections.risks}`);
  if (sections.sources.length > 0) parts.push(`## Sources\n\n${sections.sources.map((source) => `- ${source}`).join("\n")}`);
  return parts.join("\n\n") + "\n";
}

/** The most of the idea's context a task's own page carries; the epic's plan holds all of it. */
const CONTEXT_EXCERPT = 2000;

/**
 * A task's context document: workable from the ticket alone. What the epic is for, this task,
 * what done means, what it waits on, and the constraints and scope it must respect.
 */
function taskContextDocument(epicTitle: string, ideaNumber: string | null, sections: PlanSections, row: BreakdownRow, titles: ReadonlyMap<string, string>): string {
  // A snapshot, written once: the number and key as they read at scaffold. A stand-in number
  // (`I-STA-5+12`) is not one to keep; the ticket's provenance reads both as they stand now.
  const number = ideaNumber !== null && isIdeaNumber(ideaNumber) && !ideaNumber.includes("+") ? ideaNumber : null;
  const from = `${number === null ? `Scaffolded from breakdown row ${row.key} of the idea` : `Scaffolded from idea ${number}, breakdown row ${row.key}`}, as numbered at scaffold; \`staple show\` names both as they stand now.`;
  const parts = [`# ${taskTitle(row)}`, `Part of **${epicTitle}**. ${from} The epic's plan document holds the whole plan.`];
  if (sections.goal) parts.push(`## What the epic is for\n\n${sections.goal}`);
  const facts = [row.estimate ? `Estimate: ${row.estimate}` : null, row.owner ? `Owner: ${row.owner}` : null, row.notes ? `Notes: ${row.notes}` : null].filter(Boolean);
  if (facts.length > 0) parts.push(`## This task\n\n${facts.join("\n\n")}`);
  if (row.acceptance) parts.push(`## Done when\n\n${row.acceptance}`);
  else if (sections.acceptance.length > 0) {
    parts.push(
      `## Done when (inherited)\n\nThis row had no "done when" of its own, so it takes the plan's acceptance criteria. Sharpen them to this task, then remove the \`${INHERITED_ACCEPTANCE_LABEL}\` label.\n\n${sections.acceptance.map((item) => `- ${item}`).join("\n")}`,
    );
  } else parts.push("## Done when\n\nNo acceptance was written for this row; agree it before starting.");
  if (row.dependsOn.length > 0) {
    const lines = row.dependsOn.map((dep) => (titles.has(dep) ? `- ${dep} ${titles.get(dep)} (a blocker in this epic)` : `- ${dep} (outside this plan)`));
    parts.push(`## Waits on\n\n${lines.join("\n")}`);
  }
  if (sections.context) {
    const excerpt = sections.context.length > CONTEXT_EXCERPT ? `${sections.context.slice(0, CONTEXT_EXCERPT).trimEnd()}\n\n(continued in the epic's plan document)` : sections.context;
    parts.push(`## Context and constraints\n\n${excerpt}`);
  }
  if (sections.outOfScope) parts.push(`## Out of scope\n\n${sections.outOfScope}`);
  return parts.join("\n\n") + "\n";
}

function blockerRef(id: string, view: IdeaView | undefined): BlockerRef {
  if (view === undefined) return { id, number: null, identifier: null, title: "Missing: this record is no longer on this device", state: null, missing: true };
  return { id, number: view.number, identifier: view.identifier, title: view.title, state: view.state, missing: false };
}

/** What a row says of its void, for a view to spread; nothing on one that is not voided. */
function voidMark(row: { id: string; voided_at: string | null; voided_by: string | null; void_reason: string | null; void_root: string | null }): { voided?: VoidMark } {
  return row.voided_at === null ? {} : { voided: { at: row.voided_at, by: row.voided_by, reason: row.void_reason, root: row.void_root ?? row.id } };
}

/** The nearest ancestor that is not voided, from a parent and the voided records with what is above each. */
function standingAbove(parent: string | null, voided: ReadonlyMap<string, string | null>): string | null {
  const seen = new Set<string>();
  let at = parent;
  while (at !== null && voided.has(at) && !seen.has(at)) {
    seen.add(at);
    at = voided.get(at)!;
  }
  return at !== null && voided.has(at) ? null : at;
}

/** Whether one record is the other, or above or beneath it, in the plan's tree. */
function relatedRecords(byId: ReadonlyMap<string, Pick<PlanRow, "parent_id">>, a: string, b: string): boolean {
  if (a === b) return true;
  const above = (of: string, ancestor: string): boolean => {
    const seen = new Set<string>();
    for (let at = byId.get(of)?.parent_id ?? null; at !== null && !seen.has(at); at = byId.get(at)?.parent_id ?? null) {
      if (at === ancestor) return true;
      seen.add(at);
    }
    return false;
  };
  return above(a, b) || above(b, a);
}

/**
 * What holds each record back (design/plan.md, "Sub-ideas and blockers"), from facts already read:
 * the ideas above it that are not shaped and have not shipped (a dropped one included), nearest
 * first, and the records it or an idea above it is blocked by that have neither shipped nor been
 * dropped. A blocker this device does not hold, or one above or beneath the record, holds nothing.
 */
function holdsOf(
  rows: readonly PlanRow[],
  byId: ReadonlyMap<string, PlanRow>,
  records: ReadonlyMap<string, RecordFacts>,
  blockers: ReadonlyMap<string, readonly string[]>,
): Map<string, IdeaHold> {
  const out = new Map<string, IdeaHold>();
  for (const row of rows) {
    // A shipped or dropped record is built from no more: nothing holds it.
    const own = records.get(row.id)!.state;
    if (own === "shipped" || own === "dropped") continue;
    const chain: string[] = [];
    const seen = new Set<string>([row.id]);
    for (let at = row.parent_id; at !== null && byId.has(at) && !seen.has(at); at = byId.get(at)!.parent_id) {
      seen.add(at);
      chain.push(at);
    }
    const parents = chain
      .filter((id) => {
        const facts = records.get(id)!;
        return facts.maturity !== "shaped" && facts.state !== "shipped";
      })
      .map((id) => ({ id, title: byId.get(id)!.title, maturity: records.get(id)!.maturity }));
    const waiting: IdeaHold["blockers"] = [];
    for (const holder of [row.id, ...chain]) {
      for (const blocker of blockers.get(holder) ?? []) {
        const facts = records.get(blocker);
        if (facts === undefined || facts.state === "shipped" || facts.state === "dropped") continue;
        if (relatedRecords(byId, blocker, holder) || relatedRecords(byId, blocker, row.id) || waiting.some((entry) => entry.id === blocker)) continue;
        waiting.push({ id: blocker, title: byId.get(blocker)!.title, state: facts.state });
      }
    }
    if (parents.length > 0 || waiting.length > 0) out.set(row.id, { parents, blockers: waiting });
  }
  return out;
}

function isResolvedCategory(category: StatusCategory | null): boolean {
  return category !== null && RESOLVED_CATEGORIES.includes(category);
}
