/**
 * The seed: a workspace's existing state reaches the service when it first synchronizes.
 *
 * Contract: `design/sync.md`, "A workspace's history reaches the service when it first
 * synchronizes".
 *
 * ## The gap this closes
 *
 * The journal records what CHANGED after it was armed, and it is armed only once the
 * machine has a device id, which only `connect` mints. Everything a workspace held
 * before that — which, for a real workspace, is all of it — had no operation behind
 * it, so nothing ever sent it. Measured against a local workerd before this module:
 * a first sync reported *"Pushed nothing"*, a second device hydrated an empty
 * repository, and the first edit to a pre-connect issue reached that device as an
 * operation on an entity it had never received.
 *
 * ## The shape of the fix
 *
 * `syncRepository` reads the whole snapshot once (the survey), and {@link seedRepository}
 * then does everything in ONE transaction: yield the local names the repository
 * already uses, record which local values the repository's replace, apply the
 * repository's state, journal a `create` for every local entity the repository does
 * not hold, and write the record that the seed happened. The push that follows is the
 * ordinary outbox push. So the decision is made once, with everything the repository
 * holds in hand, and it is atomic: a database has either seeded or it has not.
 *
 * ## Why not at connect, and why not lazily
 *
 * At connect: deciding needs the repository's state, and connecting is not consent to
 * synchronize — manual stays manual. Lazily, entity by entity: the first thing to go
 * would be whichever row somebody touched, ahead of the rows it names, and "which rows
 * has this device sent" would have to be derived from a journal that was never armed.
 * The first sync is the one moment that has the consent, the repository's state and
 * the whole local state together.
 */
import { coordinationRows, coordinationMilestones, milestoneOwners, milestoneCoordination, milestoneTables, readTypedEdges, relationOwners } from "./coordination.js";
import type { DatabaseSync } from "node:sqlite";
import { resourcePayload, linkPayload, stackPayload, type ResourceRow, type LinkRow } from "../integrations/link-store.js";
import { attachmentPayload, byteSyncFor, readAttachment, readAttachmentBytes } from "../attachments.js";
import { tx } from "../db.js";
import { moveIdentifier } from "../identifier-moves.js";
import { IDEA_COUNTER_KEY, formatIdeaNumber, isIdeaNumber, nextIdeaNumber, parseIdeaNumber } from "../idea-numbers.js";
import { DEFAULT_HORIZONS, defaultHorizonId, isDraftIdentifier } from "../plan.js";
import { newId } from "../ids.js";
import { replayOutboxFieldWrites, type Journal, type SeedIntent, type SyncEntity } from "../journal.js";
import { WORKSPACE_SETTING_META_PREFIX } from "../settings-registry.js";
import { BUILTIN_KIND_SEED, BUILTIN_STATUS_SEED, holdsLiveOrigin, normalizeTitle, nowIso } from "../types.js";
import { COMMENT_COLUMNS, ISSUE_COLUMNS, PROJECT_COLUMNS, applyToDatabase, relationScopes, payloadFromRow } from "./apply.js";
import { settleOwedClaims } from "./claims.js";
import { cloudError } from "./errors.js";
import { REPOSITORY_PREFIX_SETTING, localPrefix, repositoryPrefixOf } from "./repository-prefix.js";
import { VOCABULARY_ORDER_ID, hydrate } from "./hydrate.js";
import { completeSnapshot, recordReconciledEpoch } from "./sync-state.js";
import { attemptPayload, noteAttemptsSeededHere, readAttempt, readTransition, transitionPayload } from "../telemetry/attempt-records.js";
import type { SnapshotEntity } from "./wire.js";
import { listVerdicts, verdictPayload } from "../source-verdict-records.js";
import { FLOW_ENTITIES, countFlowRows, flowAuthor, flowRows } from "../flow-records.js";
import { criterionMarkPosition } from "../milestone-goal.js";
import { criterionMarkFields } from "../milestone-marks.js";
import { planLinkFields, planLinkIssue } from "../plan-links.js";
import { planRowFields, planRowId } from "../plan-rows.js";
import { planBlockerFields, planBlockerId } from "../plan-blockers.js";

/** The plan's singleton entity id. Mirrors `queue-store.ts`. */
const QUEUE_PLAN_ID = "@plan";

/** The device-local `meta` row that records the seed happened. See {@link readSeedMarker}. */
export const SEED_MARKER_KEY = "sync_seed";

/**
 * `join` — this database has never synchronized with any repository.
 * `heal` — it synchronized under a build that did not seed, and never did.
 */
export type SeedMode = "join" | "heal";

/** What the service held when this device looked: one full read of `GET /snapshot`. */
export interface RepositorySurvey {
  readonly epoch: number;
  readonly cutoffSeq: number;
  readonly tailCursor: string;
  readonly entities: readonly SnapshotEntity[];
  readonly pages: number;
  /** True when the service could not fold a log this large and the tail was folded here. */
  readonly fromTail?: boolean;
  /** How many operations of that tail an earlier, stopped read had already folded. */
  readonly resumedFrom?: number;
  /**
   * When the restore that made this epoch committed, as the service recorded it: the one
   * instant every device that rewinds into the epoch dates what the rewind changed by. Null on
   * an epoch no restore made, and absent from a service before this build.
   */
  readonly restoredAt?: string | null;
}

export interface SeedItem {
  readonly entity: string;
  readonly entityId: string;
  /** How a human refers to it: an identifier, a slug, a setting key. */
  readonly label: string;
}

/** A display key a local entity gave up because the repository already used it. */
export interface SeedRename extends SeedItem {
  /** `planIdeaNumber`: the idea number a promoted record kept (`idea-numbers.ts`). */
  readonly field: "identifier" | "slug" | "planIdeaNumber";
  readonly from: string;
  readonly to: string;
}

/** A dedup token a local entity gave up because a repository entity already held it. */
export interface SeedCleared extends SeedItem {
  readonly field: "idempotencyKey" | "originId";
  readonly value: string;
  /** The repository entity that holds it. */
  readonly heldBy: string;
}

/** A value this device held before joining that the repository's value replaced. */
export interface SeedReplaced extends SeedItem {
  readonly field: string;
  readonly local: unknown;
  readonly repository: unknown;
}

/** Something that could not be uploaded, and why. */
export interface SeedSkipped extends SeedItem {
  readonly reason: string;
}

export interface SeedReport {
  readonly repositoryId: string;
  readonly mode: SeedMode;
  /** Live entities the repository already held when this device looked. */
  readonly repositoryEntities: number;
  /** Entities uploaded as `create`s because the repository did not hold them. */
  readonly uploaded: number;
  readonly uploadedByEntity: Readonly<Record<string, number>>;
  /** Repository collections that gained this device's items: the plan, a milestone, a blocker set, an order. */
  readonly merged: readonly SeedItem[];
  readonly renamed: readonly SeedRename[];
  readonly cleared: readonly SeedCleared[];
  readonly replaced: readonly SeedReplaced[];
  readonly skipped: readonly SeedSkipped[];
  /** The prefix this workspace took from the repository on joining, or null. */
  readonly prefix?: { readonly from: string; readonly to: string } | null;
  readonly at: string;
}

// -------------------------------------------------------------------- marker

/**
 * The record that this database has seeded a repository, or null.
 *
 * A `meta` row rather than a column, and the reason is the envelope, not tidiness. A
 * column is a workspace migration, and the migration number is what every operation
 * carries as `schema`: a receiver refuses a page stamped above its own schema with
 * `schema_ahead`. One bookkeeping column would make every device on an older build
 * refuse every operation this build emits. `meta` keys outside `setting:*` are
 * default-deny for replication, so this row never leaves the machine, exactly like
 * `next_issue_number` and `queue_revision` beside it.
 *
 * Keyed by repository id inside the value: `staple cloud fork-id` mints a new id, and
 * the new repository has received nothing, so a fork owes a seed of its own.
 */
export function readSeedMarker(db: DatabaseSync): SeedReport | null {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(SEED_MARKER_KEY) as
    | { value: string }
    | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as SeedReport;
    return typeof parsed?.repositoryId === "string" ? parsed : null;
  } catch {
    return null;
  }
}

/** True until this database has seeded `repositoryId`. */
export function seedOwed(db: DatabaseSync, repositoryId: string): boolean {
  return readSeedMarker(db)?.repositoryId !== repositoryId;
}

function writeSeedMarker(db: DatabaseSync, report: SeedReport): void {
  db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(SEED_MARKER_KEY, JSON.stringify(report));
}

// ------------------------------------------------------------------- wording

const NOUNS: Record<string, [string, string]> = {
  issue: ["issue", "issues"],
  comment: ["comment", "comments"],
  documentRevision: ["document revision", "document revisions"],
  relation: ["blocker set", "blocker sets"],
  project: ["project", "projects"],
  status: ["status", "statuses"],
  kind: ["kind", "kinds"],
  setting: ["setting", "settings"],
  milestone: ["milestone", "milestones"],
  queue: ["plan", "plans"],
  attempt: ["attempt", "attempts"],
  attemptTransition: ["attempt transition", "attempt transitions"],
  attachment: ["file", "files"],
  externalResource: ["external resource", "external resources"],
  externalLink: ["external link", "external links"],
  verdict: ["source verdict", "source verdicts"],
  flow: ["flow", "flows"],
  flowVersion: ["flow version", "flow versions"],
  flowPublication: ["flow publication", "flow publications"],
  flowProposal: ["flow proposal", "flow proposals"],
  flowStage: ["stage entry", "stage entries"],
  flowRecord: ["flow record", "flow records"],
};

function counted(n: number, entity: string): string {
  const [one, many] = NOUNS[entity] ?? [entity, `${entity}s`];
  return `${n} ${n === 1 ? one : many}`;
}

function breakdown(byEntity: Readonly<Record<string, number>>): string {
  return Object.keys(NOUNS)
    .filter((entity) => (byEntity[entity] ?? 0) > 0)
    .map((entity) => counted(byEntity[entity]!, entity))
    .join(", ");
}

/**
 * The seed in words: one sentence for the report line, and one line per thing a human
 * has to know about — a number that changed, a token given up, a value replaced,
 * something that could not go. Shared by `staple cloud sync` and `sync --all` so the two
 * cannot describe the same seed differently.
 */
export function describeSeed(seed: SeedReport): { summary: string; details: string[] } {
  const items = `${seed.uploaded} ${seed.uploaded === 1 ? "item" : "items"}`;
  const parts = breakdown(seed.uploadedByEntity);
  const listed = parts ? ` (${parts})` : "";
  let summary: string;
  if (seed.mode === "heal") {
    summary =
      seed.uploaded === 0
        ? "Checked this workspace against the repository once: nothing it holds was missing from it."
        : `Uploaded ${items} this workspace held from before it connected${listed}. An earlier ` +
          `version of staple synchronized it without ever sending them.`;
  } else if (seed.repositoryEntities === 0) {
    summary =
      seed.uploaded === 0
        ? "This workspace and the repository were both empty, so there was nothing to upload."
        : `Uploaded ${seed.uploaded} existing ${seed.uploaded === 1 ? "item" : "items"}${listed}. ` +
          `The repository was empty, so this workspace's history is now the repository's.`;
  } else {
    summary =
      `This repository already had data (${seed.repositoryEntities} ` +
      `${seed.repositoryEntities === 1 ? "item" : "items"}); bootstrapped from it, and ` +
      (seed.uploaded === 0 ? "this workspace had no items of its own to add." : `${items} of this workspace's were added${listed}.`);
  }

  const details: string[] = [];
  const prefix = seed.prefix ?? null;
  /**
   * A prefix taken with nothing renumbered is not news: a clone numbered nothing, and
   * adopting the repository's prefix changed no identifier anybody has seen. It is in the
   * report, and said only when it moved something.
   */
  const movedForPrefix = prefix !== null && seed.renamed.some((rename) => rename.field === "identifier" && rename.from.startsWith(`${prefix.from}-`));
  if (prefix !== null && movedForPrefix) {
    details.push(`this workspace now numbers issues ${prefix.to}-N, as the repository does (it was ${prefix.from}-N)`);
  }
  for (const rename of seed.renamed) {
    const forPrefix = prefix !== null && rename.field === "identifier" && rename.from.startsWith(`${prefix.from}-`);
    details.push(
      forPrefix
        ? `renumbered ${rename.from} -> ${rename.to}: into the repository's ${prefix!.to} numbering`
        : rename.field === "identifier"
        ? `renumbered ${rename.from} -> ${rename.to}: the repository already had a ${rename.from}`
        : `renamed project ${rename.from} -> ${rename.to}: the repository already had a project called ${rename.from}`,
    );
  }
  for (const item of seed.cleared) {
    details.push(
      item.field === "idempotencyKey"
        ? `${item.label} gave up its retry key "${item.value}": a repository item already uses it`
        : `${item.label} was detached from ${item.value}: a repository issue already tracks it`,
    );
  }
  for (const item of seed.merged) details.push(`appended this workspace's items to ${item.label}`);
  if (seed.replaced.length > 0) {
    details.push(
      `${seed.replaced.length} ${seed.replaced.length === 1 ? "value" : "values"} this workspace held ` +
        `before joining ${seed.replaced.length === 1 ? "was" : "were"} replaced by the repository's:`,
    );
    for (const item of seed.replaced) {
      details.push(`  ${item.label} ${item.field}: had ${JSON.stringify(item.local)}, now ${JSON.stringify(item.repository)}`);
    }
  }
  for (const item of seed.skipped) details.push(`not uploaded: ${item.label} — ${item.reason}`);
  return { summary, details };
}

/**
 * What a workspace holds that a seed would consider, counted locally. Read by
 * `staple cloud connect`, which says before anything is uploaded that the first sync
 * will upload it — connecting is the consent, and a consent is only informed if it
 * says what it is for.
 */
export function workspaceHoldings(db: DatabaseSync): { total: number; summary: string } {
  const count = (sql: string): number => (db.prepare(sql).get() as { n: number }).n;
  const byEntity: Record<string, number> = {
    issue: count("SELECT COUNT(*) AS n FROM issues"),
    comment: count("SELECT COUNT(*) AS n FROM comments"),
    documentRevision: count("SELECT COUNT(*) AS n FROM document_revisions"),
    relation: count(`SELECT COUNT(*) AS n FROM (${relationOwners})`),
    project: count("SELECT COUNT(*) AS n FROM projects"),
    // Everything the seed sends as this entity (`inventory`): a ticket's marks and an idea's links too.
    milestone: count(`SELECT COUNT(*) AS n FROM (${milestoneOwners})`),
    queue: count("SELECT CASE WHEN EXISTS (SELECT 1 FROM queue_entries) THEN 1 ELSE 0 END AS n"),
    attempt: count("SELECT COUNT(*) AS n FROM attempts"),
    attemptTransition: count("SELECT COUNT(*) AS n FROM attempt_transitions"),
    externalResource: count("SELECT COUNT(*) AS n FROM external_resources"),
    externalLink: count("SELECT COUNT(*) AS n FROM external_links"),
    attachment: count("SELECT COUNT(*) AS n FROM attachments"),
    verdict: count("SELECT COUNT(*) AS n FROM source_verdicts"),
    ...Object.fromEntries(FLOW_ENTITIES.map((entity) => [entity, countFlowRows(db, entity)])),
  };
  const total = Object.values(byEntity).reduce((sum, n) => sum + n, 0);
  return { total, summary: breakdown(byEntity) };
}

// -------------------------------------------------------------------- survey

function keyOf(entity: string, entityId: string): string {
  return `${entity} ${entityId}`;
}

/**
 * Whether the service's state for an entity is enough to recreate it.
 *
 * Only a `create` carries an entity's identifying fields, so a state without them is
 * an entity the log holds updates for and no create — which an earlier build produced
 * by pushing edits to rows it had never uploaded. A device hydrating that state fails
 * on it (`insertIssue` refuses an issue with no identifier), so for the seed such an
 * entity counts as NOT held, and its create is sent.
 */
function isComplete(entity: SnapshotEntity): boolean {
  if (entity.deletedAt !== null) return true;
  const state = entity.state;
  switch (entity.entity) {
    case "issue":
      return typeof state.identifier === "string";
    case "comment":
      return typeof (state.issueId ?? state.issue_id) === "string";
    case "project":
      return typeof state.slug === "string";
    case "status":
      return (
        entity.entityId === VOCABULARY_ORDER_ID ||
        (typeof state.label === "string" && typeof state.category === "string")
      );
    case "documentRevision":
      return typeof state.issueId === "string";
    case "attempt":
      return typeof state.issueId === "string";
    case "attemptTransition":
      return typeof state.attemptId === "string";
    case "attachment":
      return typeof state.issueId === "string" && typeof state.filename === "string";
    case "verdict":
      return typeof state.consumerIssueId === "string";
    case "flow":
      return typeof state.createdAt === "string";
    case "flowProposal":
      return typeof state.flowId === "string";
    default:
      return true;
  }
}

/**
 * What planning's setup makes on every device (`PlanStore.upgradeRecords`): the `idea` and
 * `milestone` kinds and the default horizons under the repository's stable ids. Not data: an empty
 * device that joined first sent them, and counted, its repository looked like one holding data, so
 * the next device's join gave up its own vocabulary order and its removals of built-ins.
 */
function isPlanningSetup(entity: SnapshotEntity, repositoryId: string): boolean {
  if (entity.entity === "kind") return entity.entityId === "idea" || entity.entityId === "milestone";
  if (entity.entity !== "issue") return false;
  const title = entity.state.title;
  return typeof title === "string" && DEFAULT_HORIZONS.includes(title) && entity.entityId === defaultHorizonId(repositoryId, title);
}

class SurveyIndex {
  readonly byKey = new Map<string, SnapshotEntity>();
  /**
   * The live items the repository holds: what "the repository is empty" asks about.
   *
   * Not the repository's prefix declaration. Every first device sends one, the empty ones
   * too (`repository-prefix.ts`), and it is not data: counted, a repository an empty device
   * joined first looked like one holding data, and the next device's join — the one with
   * the real work — gave up its own vocabulary order and its removals of built-ins.
   */
  readonly live: number;

  constructor(readonly survey: RepositorySurvey, repositoryId: string) {
    let live = 0;
    for (const entity of survey.entities) {
      this.byKey.set(keyOf(entity.entity, entity.entityId), entity);
      if (entity.deletedAt !== null) continue;
      if (entity.entity === "setting" && entity.entityId === REPOSITORY_PREFIX_SETTING) continue;
      if (isPlanningSetup(entity, repositoryId)) continue;
      live += 1;
    }
    this.live = live;
  }

  get(entity: string, entityId: string): SnapshotEntity | undefined {
    return this.byKey.get(keyOf(entity, entityId));
  }

  /** The service holds this entity completely — or has deleted it. */
  holds(entity: string, entityId: string): boolean {
    const found = this.get(entity, entityId);
    return found !== undefined && isComplete(found);
  }

  /** The service holds a state for it that cannot recreate it. */
  holdsIncomplete(entity: string, entityId: string): boolean {
    const found = this.get(entity, entityId);
    return found !== undefined && !isComplete(found);
  }

  version(entity: string, entityId: string): number {
    return this.get(entity, entityId)?.version ?? 0;
  }

  liveOf(entity: string): SnapshotEntity[] {
    return this.survey.entities.filter(
      (candidate) => candidate.entity === entity && candidate.deletedAt === null && isComplete(candidate),
    );
  }
}

// ----------------------------------------------------------------- inventory

export interface LocalEntity {
  readonly entity: SyncEntity;
  readonly entityId: string;
  readonly label: string;
  readonly payload: Record<string, unknown>;
  readonly actor: string | null;
  readonly at: string;
  /**
   * Every device already holds this, exactly, by construction: a built-in status or kind
   * still carrying the label and category migration 004 installed it with. Sending it
   * would tell no receiver anything, so it is not sent.
   */
  readonly implied?: boolean;
}

type Row = Record<string, unknown>;

/**
 * One field of a folded state, by its payload name. A state naming it in both spellings —
 * a restored create from before one spelling — is read by the column's, the edit
 * (`columnSpellingWins`, `apply.ts`).
 */
function field(state: Record<string, unknown>, name: string): unknown {
  const column = name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
  return column in state ? state[column] : state[name];
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function latest(values: Array<string | null>, fallback: string): string {
  const present = values.filter((value): value is string => value !== null).sort();
  return present[present.length - 1] ?? fallback;
}

function identifierOf(db: DatabaseSync, issueId: string): string {
  const row = db.prepare("SELECT identifier FROM issues WHERE id = ?").get(issueId) as
    | { identifier: string }
    | undefined;
  return row?.identifier ?? issueId;
}

/** An ordered collection's per-entry facts, as `entries` carries them (`apply.ts`, `entryFor`). */
function entriesOf(
  rows: ReadonlyArray<{ issue_id: string; added_by: string; added_at: string; note: string | null }>,
): Record<string, { addedBy: string; addedAt: string; note: string | null }> {
  return Object.fromEntries(rows.map((row) => [row.issue_id, { addedBy: row.added_by, addedAt: row.added_at, note: row.note }]));
}

/** Issues, parents before children, then by creation. */
function issuesInOrder(db: DatabaseSync): Row[] {
  const rows = db.prepare("SELECT * FROM issues ORDER BY created_at, identifier").all() as Row[];
  const byId = new Map(rows.map((row) => [row.id as string, row]));
  const ordered: Row[] = [];
  const placed = new Set<string>();
  const visiting = new Set<string>();
  const place = (row: Row): void => {
    const id = row.id as string;
    if (placed.has(id) || visiting.has(id)) return;
    visiting.add(id);
    const parent = typeof row.parent_id === "string" ? byId.get(row.parent_id) : undefined;
    if (parent) place(parent);
    visiting.delete(id);
    placed.add(id);
    ordered.push(row);
  };
  for (const row of rows) place(row);
  return ordered;
}

/** Every entity this database holds, as the operation that would recreate it ({@link inventory}). */
export function localInventory(db: DatabaseSync, now: string): LocalEntity[] {
  return inventory(db, now, []);
}

/**
 * Every entity this database holds, as the operation that would recreate it, in an
 * order a receiver can apply: definitions, then issues (parents first), then what
 * names an issue, then the collections that name several.
 *
 * The vocabulary ORDERS are not here: they are not rows, and whether one is sent
 * depends on what the repository already holds, which {@link seedRepository} decides.
 */
function inventory(db: DatabaseSync, now: string, skipped: SeedSkipped[]): LocalEntity[] {
  const out: LocalEntity[] = [];

  const settings = db
    .prepare("SELECT key, value FROM meta WHERE key LIKE ? ORDER BY key")
    .all(`${WORKSPACE_SETTING_META_PREFIX}%`) as Array<{ key: string; value: string }>;
  for (const row of settings) {
    const key = row.key.slice(WORKSPACE_SETTING_META_PREFIX.length);
    let stored: unknown;
    try {
      stored = JSON.parse(row.value);
    } catch {
      stored = undefined;
    }
    if (stored === null || typeof stored !== "object" || !("value" in (stored as object))) {
      skipped.push({
        entity: "setting",
        entityId: key,
        label: key,
        reason: "its stored value is not a setting envelope, so there is no value to send",
      });
      continue;
    }
    out.push({
      entity: "setting",
      entityId: key,
      label: key,
      payload: { value: (stored as { value: unknown }).value },
      actor: null,
      at: now,
    });
  }

  /**
   * A status or kind carries whether it is a built-in: one removed and added back is not, and
   * a device that holds the built-in from its own migrations learns that from the create
   * (`applyVocabulary`). Implied — not sent — only while it is the built-in as every device
   * has it.
   */
  for (const row of db
    .prepare("SELECT id, label, category, is_builtin FROM workspace_statuses ORDER BY sort_order, id")
    .all() as Array<{ id: string; label: string; category: string; is_builtin: number }>) {
    const builtin = BUILTIN_STATUS.get(row.id);
    out.push({
      entity: "status",
      entityId: row.id,
      label: row.id,
      payload: { id: row.id, label: row.label, category: row.category, isBuiltin: row.is_builtin === 1 },
      actor: null,
      at: now,
      implied: builtin !== undefined && row.is_builtin === 1 && builtin.label === row.label && builtin.category === row.category,
    });
  }

  for (const row of db
    .prepare("SELECT id, label, is_builtin FROM workspace_kinds ORDER BY sort_order, id")
    .all() as Array<{ id: string; label: string; is_builtin: number }>) {
    const builtin = BUILTIN_KIND.get(row.id);
    out.push({
      entity: "kind",
      entityId: row.id,
      label: row.id,
      payload: { id: row.id, label: row.label, isBuiltin: row.is_builtin === 1 },
      actor: null,
      at: now,
      implied: builtin !== undefined && row.is_builtin === 1 && builtin.label === row.label,
    });
  }

  for (const row of db.prepare("SELECT * FROM projects ORDER BY created_at, id").all() as Row[]) {
    out.push({
      entity: "project",
      entityId: row.id as string,
      label: String(row.slug),
      payload: payloadFromRow("projects", row),
      actor: null,
      at: str(row.updated_at) ?? now,
    });
  }

  for (const row of issuesInOrder(db)) {
    out.push({
      entity: "issue",
      entityId: row.id as string,
      label: String(row.identifier),
      payload: payloadFromRow("issues", row),
      actor: str(row.created_by),
      at: str(row.updated_at) ?? now,
    });
  }

  const edges = db
    .prepare(
      `SELECT blocked_id, blocker_id, created_by, created_at FROM relations
        WHERE type = 'blocks' ORDER BY blocked_id, id`,
    )
    .all() as Array<{ blocked_id: string; blocker_id: string; created_by: string | null; created_at: string }>;
  const sets = new Map<string, typeof edges>();
  for (const edge of edges) {
    const set = sets.get(edge.blocked_id) ?? [];
    set.push(edge);
    sets.set(edge.blocked_id, set);
  }
  /**
   * A child created to block its parent carries that edge in its create, and every receiver
   * adds it (`applyIssue`). Where the parent no longer holds it — the set cleared by hand since —
   * the parent's set travels too, empty or not, after the children's creates, so a receiver ends
   * where this workspace is.
   */
  for (const row of db
    .prepare("SELECT DISTINCT parent_id AS id FROM issues WHERE block_parent_until_done = 1 AND parent_id IS NOT NULL")
    .all() as Array<{ id: string }>) {
    if (!sets.has(row.id)) sets.set(row.id, []);
  }
  // A consumer can have typed edges without any legacy blockers.
  const typedOwners = db.prepare(`SELECT blocked_id AS id FROM relations WHERE type IN ('contract', 'may-affect')
    UNION SELECT local_issue_id FROM foreign_relations`).all() as Array<{ id: string }>;
  const typedSets = new Map(typedOwners.map(({ id }) => [id, readTypedEdges(db, id)]));
  for (const id of typedSets.keys()) if (!sets.has(id)) sets.set(id, []);
  for (const [blockedId, set] of sets) {
    const scope = typedSets.has(blockedId) ? relationScopes(db, blockedId) : [];
    out.push({
      entity: "relation",
      entityId: blockedId,
      label: `blockers of ${identifierOf(db, blockedId)}`,
      payload: {
        ...(scope.length ? { scope } : {}),
        ...(typedSets.has(blockedId) ? { typed: typedSets.get(blockedId) } : {}),
        blockedBy: set.map((edge) => edge.blocker_id),
        // Each edge's own author and time, so no device dates them with the seed's.
        edges: Object.fromEntries(set.map((edge) => [edge.blocker_id, { createdBy: edge.created_by, createdAt: edge.created_at }])),
      },
      actor: set[set.length - 1]?.created_by ?? null,
      at: set.length > 0 ? latest(set.map((edge) => edge.created_at), now) : now,
    });
  }

  for (const row of db.prepare("SELECT * FROM comments ORDER BY created_at, rowid").all() as Row[]) {
    out.push({
      entity: "comment",
      entityId: row.id as string,
      label: `comment on ${identifierOf(db, row.issue_id as string)}`,
      payload: payloadFromRow("comments", row),
      actor: str(row.author),
      at: str(row.created_at) ?? now,
    });
  }

  const revisions = db
    .prepare(
      `SELECT r.issue_id, r.key, r.revision, r.body, r.author, r.change_summary, r.created_at, r.instructions, r.retracted,
              d.current_revision, d.title, i.identifier
         FROM document_revisions r
         LEFT JOIN documents d ON d.issue_id = r.issue_id AND d.key = r.key
         LEFT JOIN issues i ON i.id = r.issue_id
        ORDER BY r.issue_id, r.key, r.revision`,
    )
    .all() as Array<{
    issue_id: string;
    key: string;
    revision: number;
    body: string;
    author: string | null;
    change_summary: string | null;
    created_at: string;
    instructions: number;
    retracted: number;
    current_revision: number | null;
    title: string | null;
    identifier: string | null;
  }>;
  for (const row of revisions) {
    const entityId = `${row.issue_id}/${row.key}/${row.revision}`;
    const label = `${row.identifier ?? row.issue_id} ${row.key} r${row.revision}`;
    if (row.identifier === null) {
      /**
       * `document_revisions` has no foreign key to `issues`, so a revision can outlive
       * its issue — `design/sync.md` lists it under Known limits. A receiver cannot place
       * a revision of an issue it will never have, and would defer it for ever.
       */
      skipped.push({
        entity: "documentRevision",
        entityId,
        label,
        reason: "its issue no longer exists in this workspace, so no device could place it",
      });
      continue;
    }
    out.push({
      entity: "documentRevision",
      entityId,
      label,
      payload: {
        issueId: row.issue_id,
        key: row.key,
        revision: row.revision,
        body: row.body,
        title: row.revision === row.current_revision ? row.title : null,
        changeSummary: row.change_summary,
        author: row.author,
        createdAt: row.created_at,
        instructions: row.instructions === 1,
        ...(row.retracted === 1 ? { retracted: true } : {}),
      },
      actor: row.author,
      at: row.created_at,
    });
  }

  /**
   * Execution attempts, then their transitions — each after what it names. An attempt is
   * sent whole, its end included, and a transition is immutable once written; the seed
   * sends the record as it stands, never re-derives it.
   */
  for (const row of db.prepare("SELECT id FROM attempts ORDER BY started_at, id").all() as Array<{ id: string }>) {
    const attempt = readAttempt(db, row.id)!;
    out.push({
      entity: "attempt",
      entityId: attempt.id,
      label: `attempt ${attempt.id} on ${identifierOf(db, attempt.issueId)}`,
      payload: attemptPayload(attempt),
      actor: attempt.agent,
      at: attempt.endedAt ?? attempt.startedAt,
    });
  }
  for (const row of db.prepare("SELECT id FROM attempt_transitions ORDER BY at, id").all() as Array<{ id: string }>) {
    const transition = readTransition(db, row.id)!;
    out.push({
      entity: "attemptTransition",
      entityId: transition.id,
      label: `${transition.kind} of attempt ${transition.attemptId}`,
      payload: transitionPayload(transition),
      actor: transition.actor,
      at: transition.at,
    });
  }

  /**
   * Files. Metadata always. A local file, or an inlined file whose blob is gone, seeds as local
   * so a receiver is not told the bytes are coming. The bytes ride inside the create only when the
   * file is small enough to inline (`byteSyncFor`): a file up to `ATTACH_MAX_BYTES` can be
   * `inline` since the blob store, and its create goes without them, for the push to upload from
   * this device's copy, or to send as local to a service without one (`blob-sync.ts`).
   */
  for (const row of db.prepare("SELECT id FROM attachments ORDER BY created_at, id").all() as Array<{ id: string }>) {
    const meta = readAttachment(db, row.id)!;
    const held = meta.byteSync === "inline" ? readAttachmentBytes(db, meta.sha256) : null;
    const seeded = held === null ? { ...meta, byteSync: "local" as const } : meta;
    out.push({
      entity: "attachment",
      entityId: meta.id,
      label: `${meta.filename} on ${identifierOf(db, meta.issueId)}`,
      payload: attachmentPayload(seeded, held !== null && byteSyncFor(meta.size) === "inline" ? held : null),
      actor: meta.author,
      at: meta.createdAt,
    });
  }

  /**
   * Source verdicts, in log order, each after the issue it names. A verdict is immutable, so
   * the seed sends the record as it stands.
   */
  for (const verdict of listVerdicts(db)) {
    out.push({
      entity: "verdict",
      entityId: verdict.id,
      label: `${verdict.kind} of ${verdict.sourceIdentifier} on ${identifierOf(db, verdict.consumerIssueId)}`,
      payload: verdictPayload(verdict),
      actor: verdict.actor,
      at: verdict.at,
    });
  }

  // Flows, each entity after what it names, and every row as it stands.
  for (const entity of FLOW_ENTITIES) {
    for (const { entityId, payload } of flowRows(db, entity)) {
      const { actor, at } = flowAuthor(payload);
      const label = "issueId" in payload ? `${entity} on ${identifierOf(db, payload.issueId)}` : `${entity} ${entityId}`;
      out.push({ entity, entityId, label, payload, actor, at });
    }
  }

  for (const row of db.prepare("SELECT * FROM external_resources ORDER BY id").all() as unknown as ResourceRow[]) {
    out.push({ entity: "externalResource", entityId: row.id, label: row.display_key, payload: resourcePayload(row), actor: null, at: row.updated_at });
  }
  for (const row of db.prepare("SELECT * FROM external_links ORDER BY id").all() as unknown as LinkRow[]) {
    out.push({ entity: "externalLink", entityId: row.id, label: `external link on ${identifierOf(db, row.issue_id)}`, payload: linkPayload(row), actor: row.created_by, at: row.updated_at });
  }

  for (const row of db.prepare("SELECT DISTINCT issue_id FROM external_links ORDER BY issue_id").all() as Array<{ issue_id: string }>) {
    const entries = stackPayload(db,row.issue_id);
    if (entries.length) out.push({ entity: "externalStack", entityId: row.issue_id, label: `PR stacks on ${identifierOf(db,row.issue_id)}`, payload: { entries }, actor: null, at: now });
  }

  const milestones = db.prepare(`${milestoneOwners} ORDER BY id`).all() as Array<{ id: string }>;
  for (const { id: milestoneId } of milestones) {
    /**
     * An idea holds links and breakdown rows and nothing else of this entity, and a ticket only the
     * marks on its criteria: each is seeded as those fields alone, so a receiver writes no
     * membership or metadata row for it.
     */
    const coordination = milestoneCoordination(db, milestoneId);
    const holdsMilestoneRows =
      db
        .prepare("SELECT 1 FROM milestone_meta WHERE issue_id = ? UNION SELECT 1 FROM milestone_members WHERE milestone_id = ?")
        .get(milestoneId, milestoneId) !== undefined;
    // One field each (`criterion<n>`), as a mark is journaled.
    const marks = criterionMarkFields(db, milestoneId);
    if (!holdsMilestoneRows) {
      const links = planLinkFields(db, milestoneId);
      const judged = Object.values(marks);
      out.push({
        entity: "milestone",
        entityId: milestoneId,
        label: identifierOf(db, milestoneId),
        payload: { ...coordination, ...marks, ...links, ...planRowFields(db, milestoneId), ...planBlockerFields(db, milestoneId) },
        actor: Object.values(links).at(-1)?.linkedBy ?? judged.at(-1)?.markedBy ?? null,
        at: latest([...Object.values(links).map((link) => link.linkedAt), ...judged.map((mark) => mark.markedAt)], now),
      });
      continue;
    }
    const meta = db
      .prepare("SELECT target_date, start_date, updated_at FROM milestone_meta WHERE issue_id = ?")
      .get(milestoneId) as { target_date: string | null; start_date: string | null; updated_at: string } | undefined;
    const members = db
      .prepare("SELECT issue_id, added_by, added_at, note FROM milestone_members WHERE milestone_id = ? ORDER BY rank")
      .all(milestoneId) as Array<{ issue_id: string; added_by: string; added_at: string; note: string | null }>;
    const payload: Record<string, unknown> = {
      ...coordination,
      members: members.map((member) => member.issue_id),
      entries: entriesOf(members),
    };
    if (meta) {
      payload.targetDate = meta.target_date;
      payload.startDate = meta.start_date;
      // When it last changed, as this device holds it (`applyMilestone`).
      payload.updatedAt = meta.updated_at;
    }
    Object.assign(payload, marks);
    Object.assign(payload, planLinkFields(db, milestoneId));
    Object.assign(payload, planRowFields(db, milestoneId));
    Object.assign(payload, planBlockerFields(db, milestoneId));
    out.push({
      entity: "milestone",
      entityId: milestoneId,
      label: identifierOf(db, milestoneId),
      payload,
      actor: members[members.length - 1]?.added_by ?? null,
      at: latest([meta?.updated_at ?? null, ...members.map((member) => member.added_at)], now),
    });
  }

  const plan = db
    .prepare("SELECT issue_id, added_by, added_at, note FROM queue_entries ORDER BY rank")
    .all() as Array<{ issue_id: string; added_by: string; added_at: string; note: string | null }>;
  if (plan.length > 0) {
    out.push({
      entity: "queue",
      entityId: QUEUE_PLAN_ID,
      label: "the plan",
      payload: { order: plan.map((entry) => entry.issue_id), entries: entriesOf(plan) },
      actor: plan[plan.length - 1]!.added_by,
      at: latest(plan.map((entry) => entry.added_at), now),
    });
  }

  return out;
}

// -------------------------------------------------------------------- yields

// A live origin by the one definition (`holdsLiveOrigin`, `types.ts`).

/** The unique display keys and dedup tokens the repository's live entities hold. */
interface Claims {
  readonly identifiers: Map<string, string>;
  /** The idea numbers the repository's promoted records kept (`idea-numbers.ts`), each to its record. */
  readonly keptIdeaNumbers: Map<string, string>;
  readonly issueKeys: Map<string, string>;
  readonly origins: Map<string, string>;
  readonly slugs: Map<string, string>;
  readonly commentKeys: Map<string, string>;
}

function claimsOf(index: SurveyIndex): Claims {
  const claims: Claims = {
    identifiers: new Map(),
    keptIdeaNumbers: new Map(),
    issueKeys: new Map(),
    origins: new Map(),
    slugs: new Map(),
    commentKeys: new Map(),
  };
  for (const issue of index.liveOf("issue")) {
    const s = issue.state;
    const identifier = str(s.identifier);
    if (identifier) claims.identifiers.set(identifier, issue.entityId);
    const kept = str(field(s, "planIdeaNumber"));
    if (kept) claims.keptIdeaNumbers.set(kept, issue.entityId);
    const key = str(field(s, "idempotencyKey"));
    if (key) claims.issueKeys.set(key, issue.entityId);
    const originKind = str(field(s, "originKind"));
    const originId = str(field(s, "originId"));
    const status = str(s.status);
    if (originKind && originKind !== "manual" && originId && holdsLiveOrigin(status ?? "")) {
      claims.origins.set(`${originKind}\n${originId}`, issue.entityId);
    }
  }
  for (const project of index.liveOf("project")) {
    const slug = str(project.state.slug);
    if (slug) claims.slugs.set(slug, project.entityId);
  }
  for (const comment of index.liveOf("comment")) {
    const issueId = str(field(comment.state, "issueId"));
    const key = str(field(comment.state, "idempotencyKey"));
    if (issueId && key) claims.commentKeys.set(`${issueId}\n${key}`, comment.entityId);
  }
  return claims;
}

/**
 * A joining workspace takes its repository's prefix (`repository-prefix.ts`).
 *
 * The workspace is re-stamped, and each issue it numbered before joining is renumbered into
 * the repository's namespace, in its own order, above every number the repository or this
 * workspace uses — through `moveIdentifier`, so the old identifier keeps resolving here and
 * this machine's hub cross-links follow it, with a system comment every device receives
 * and a line in the seed report. A workspace that numbered nothing just takes the prefix.
 */
function adoptRepositoryPrefix(
  db: DatabaseSync,
  index: SurveyIndex,
  to: string,
  repositoryId: string,
  now: string,
  renamed: SeedRename[],
  checkBudget?: () => void,
): { from: string; to: string } | null {
  const from = localPrefix(db);
  if (from === null || from === to) return null;

  const numberIn = (identifier: unknown): number => {
    if (typeof identifier !== "string") return 0;
    const match = new RegExp(`^${escapeRegExp(to)}-(\\d+)`).exec(identifier);
    return match ? Number(match[1]) : 0;
  };
  let highest = 0;
  for (const entity of index.survey.entities) {
    if (entity.entity === "issue") highest = Math.max(highest, numberIn(entity.state.identifier));
  }
  const issues = db.prepare("SELECT id, identifier, created_at FROM issues").all() as Array<{
    id: string;
    identifier: string;
    created_at: string;
  }>;
  for (const issue of issues) highest = Math.max(highest, numberIn(issue.identifier));

  /**
   * An idea's number moves into the repository's idea namespace, never into its tickets', and
   * above every idea number either side holds (`idea-numbers.ts`); a draft has no number to move.
   */
  const ideaNumberIn = (identifier: unknown): number => {
    const parsed = typeof identifier === "string" ? parseIdeaNumber(identifier.replace(/\+\d+$/, "")) : null;
    return parsed && parsed.prefix === to ? parsed.number : 0;
  };
  let highestIdea = 0;
  for (const entity of index.survey.entities) {
    if (entity.entity === "issue") highestIdea = Math.max(highestIdea, ideaNumberIn(entity.state.identifier), ideaNumberIn(entity.state.planIdeaNumber));
  }
  for (const issue of issues) highestIdea = Math.max(highestIdea, ideaNumberIn(issue.identifier));
  for (const row of db.prepare("SELECT plan_idea_number FROM issues WHERE plan_idea_number IS NOT NULL").all() as Array<{ plan_idea_number: string }>) {
    highestIdea = Math.max(highestIdea, ideaNumberIn(row.plan_idea_number));
  }
  const ideas = issues.filter((issue) => isIdeaNumber(issue.identifier) && !issue.identifier.startsWith(`I-${to}-`));
  ideas.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const ideaNote = db.prepare(`INSERT INTO comments (id, issue_id, author, author_type, body, created_at) VALUES (?, ?, 'staple', 'system', ?, ?)`);
  const noteIdeaMove = (issueId: string, was: string, moved: string): void => {
    ideaNote.run(
      newId(),
      issueId,
      `Its idea number moved from ${was} to ${moved} when the workspace it was created in joined repository ` +
        `${repositoryId}, whose ideas are numbered I-${to}-N. A reference to ${was} made in that workspace before ${now} means this record.`,
      now,
    );
  };
  for (const issue of ideas) {
    highestIdea += 1;
    const moved = formatIdeaNumber(to, highestIdea);
    moveIdentifier(db, issue.id, moved, now);
    noteIdeaMove(issue.id, issue.identifier, moved);
    renamed.push({ entity: "issue", entityId: issue.id, label: moved, field: "identifier", from: issue.identifier, to: moved });
  }
  // And the number a promoted record kept, in the same namespace, so the hub finds it by the repository's prefix.
  const keptElsewhere = db
    .prepare("SELECT id, identifier, plan_idea_number FROM issues WHERE plan_idea_number IS NOT NULL AND plan_idea_number NOT LIKE ? ORDER BY created_at, id")
    .all(`I-${to}-%`) as Array<{ id: string; identifier: string; plan_idea_number: string }>;
  for (const record of keptElsewhere) {
    highestIdea += 1;
    const moved = formatIdeaNumber(to, highestIdea);
    db.prepare("UPDATE issues SET plan_idea_number = ? WHERE id = ?").run(moved, record.id);
    noteIdeaMove(record.id, record.plan_idea_number, moved);
    renamed.push({ entity: "issue", entityId: record.id, label: record.identifier, field: "planIdeaNumber", from: record.plan_idea_number, to: moved });
  }
  if (highestIdea > 0) {
    db.prepare(
      `INSERT INTO meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = CASE WHEN CAST(meta.value AS INTEGER) > CAST(excluded.value AS INTEGER) THEN meta.value ELSE excluded.value END`,
    ).run(IDEA_COUNTER_KEY, String(highestIdea + 1));
  }

  const theirs = issues.filter((issue) => !issue.identifier.startsWith(`${to}-`) && !isIdeaNumber(issue.identifier) && !isDraftIdentifier(issue.identifier));
  const localNumber = (identifier: string): number => Number(/-(\d+)(?:\+\d+)?$/.exec(identifier)?.[1] ?? 0);
  theirs.sort((a, b) => localNumber(a.identifier) - localNumber(b.identifier) || a.created_at.localeCompare(b.created_at));
  const note = db.prepare(
    `INSERT INTO comments (id, issue_id, author, author_type, body, created_at)
     VALUES (?, ?, 'staple', 'system', ?, ?)`,
  );
  for (let i = 0; i < theirs.length; i += 1) {
    if ((i & 63) === 0) checkBudget?.();
    const issue = theirs[i]!;
    highest += 1;
    const moved = `${to}-${highest}`;
    moveIdentifier(db, issue.id, moved, now);
    note.run(
      newId(),
      issue.id,
      `Renumbered from ${issue.identifier} to ${moved} when the workspace it was created in joined repository ` +
        `${repositoryId}, whose issues are numbered ${to}-N. A reference to ${issue.identifier} made in that ` +
        `workspace before ${now} means this issue.`,
      now,
    );
    renamed.push({ entity: "issue", entityId: issue.id, label: moved, field: "identifier", from: issue.identifier, to: moved });
  }
  db.prepare("UPDATE meta SET value = ? WHERE key = 'prefix'").run(to);
  db.prepare(
    `INSERT INTO meta (key, value) VALUES ('next_issue_number', ?)
     ON CONFLICT(key) DO UPDATE SET
       value = CASE WHEN CAST(meta.value AS INTEGER) > CAST(excluded.value AS INTEGER) THEN meta.value ELSE excluded.value END`,
  ).run(String(highest + 1));
  return { from, to };
}

/** Keep the idea counter past an idea number the repository holds, a stand-in's base included. */
function advanceIdeaPast(db: DatabaseSync, identifier: string): void {
  const parsed = parseIdeaNumber(identifier.replace(/\+\d+$/, ""));
  if (!parsed) return;
  db.prepare(
    `INSERT INTO meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = CASE WHEN CAST(meta.value AS INTEGER) > CAST(excluded.value AS INTEGER) THEN meta.value ELSE excluded.value END`,
  ).run(IDEA_COUNTER_KEY, String(parsed.number + 1));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A joining device's horizons yield to the repository's. It gives up the default horizons it set
 * itself up with, when the repository already plans (or keeps planning unavailable) and the person has
 * done nothing with them here; and one it keeps under a name the repository uses is renamed.
 *
 * Every workspace is set up for planning when it opens (`PlanStore.upgradeRecords`), a join target
 * and a fresh clone included, so a device often arrives with its own Now and Next. Where the
 * repository plans, they go before anything is claimed or sent: one the repository holds under the
 * same stable id comes back as the repository's own with the bootstrap, and one it does not hold
 * (its horizons predate the stable ids, or were renamed or replaced) would stand beside the
 * repository's on every device.
 *
 * Untouched is `untouchedDefaultHorizons`. Anything else is the person's, and is sent as any
 * other local record is. A repository with no horizon of its own gets them, which is what sets
 * planning up for every device of it, unless its issues use an `idea` kind of their own: planning
 * stays unavailable there, and the defaults go too.
 */
function yieldHorizonsToRepository(db: DatabaseSync, index: SurveyIndex, untouched: ReadonlySet<string>): void {
  const live = index.liveOf("issue");
  const plans = live.some((entity) => entity.state.kind === "milestone" && entity.state.planRank != null);
  // A repository whose issues use an `idea` kind of their own keeps planning unavailable on every
  // device (`PlanStore.upgradeRecords`); a joining device's horizons would set it up for all of them.
  const legacy = live.some((entity) => entity.state.kind === "idea" && entity.state.planMaturity == null);
  if (plans || legacy) {
    // One the repository holds goes too: the bootstrap applies the repository's own, and kept, it
    // would be renumbered into the repository's prefix as if it were this device's work.
    for (const id of untouched) {
      db.prepare("DELETE FROM plan_members WHERE milestone_id = ?").run(id);
      db.prepare("DELETE FROM events WHERE issue_id = ?").run(id);
      db.prepare("DELETE FROM issues WHERE id = ?").run(id);
    }
  }
  /**
   * A horizon the person used here and the repository does not hold is sent, and a name names one
   * horizon (`assertHorizonNameFree`): one that shares a repository horizon's name takes this
   * device's mark, as an identifier the repository uses is renumbered (`yieldToRepository`).
   */
  const taken = new Set(
    live
      .filter((entity) => entity.state.kind === "milestone" && entity.state.planRank != null && typeof entity.state.title === "string")
      .map((entity) => String(entity.state.title).trim().toLowerCase()),
  );
  const mine = db.prepare(`SELECT id, title FROM issues WHERE kind = 'milestone' AND plan_rank IS NOT NULL`).all() as Array<{ id: string; title: string }>;
  for (const row of mine) {
    if (index.holds("issue", row.id) || !taken.has(row.title.trim().toLowerCase())) continue;
    let title = `${row.title} (before joining)`;
    for (let n = 2; taken.has(title.toLowerCase()); n += 1) title = `${row.title} (before joining ${n})`;
    taken.add(title.toLowerCase());
    db.prepare("UPDATE issues SET title = ?, normalized_title = ? WHERE id = ?").run(title, normalizeTitle(title), row.id);
  }
}

/**
 * This device's default horizons the person has done nothing with: still a default name with no
 * date or run mode, and nothing points at one (no idea scheduled on it, no child, member, queue
 * entry, comment, document, page link or flow record). Matched by name, whatever the id: one made where the workspace had
 * no repository identity yet took a random id. Its values are setup's, not anybody's choice, so a
 * join gives it up where the repository plans (`yieldHorizonsToRepository`).
 */
function untouchedDefaultHorizons(db: DatabaseSync): Set<string> {
  const rows = db
    .prepare(
      `SELECT id, title FROM issues i
        WHERE kind = 'milestone' AND plan_rank IS NOT NULL AND plan_run_mode IS NULL
          AND NOT EXISTS (SELECT 1 FROM milestone_meta WHERE issue_id = i.id AND (target_date IS NOT NULL OR start_date IS NOT NULL))
          AND NOT EXISTS (SELECT 1 FROM issues WHERE plan_horizon_id = i.id OR parent_id = i.id)
          AND NOT EXISTS (SELECT 1 FROM milestone_members WHERE milestone_id = i.id OR issue_id = i.id)
          AND i.source IS NULL
          AND NOT EXISTS (SELECT 1 FROM (${coordinationMilestones}) WHERE id = i.id)
          AND NOT EXISTS (SELECT 1 FROM foreign_relations WHERE local_issue_id = i.id)
          AND NOT EXISTS (SELECT 1 FROM relations WHERE type IN ('contract', 'may-affect') AND (blocker_id = i.id OR blocked_id = i.id))
          AND NOT EXISTS (SELECT 1 FROM queue_entries WHERE issue_id = i.id)
          AND NOT EXISTS (SELECT 1 FROM comments WHERE issue_id = i.id)
          AND NOT EXISTS (SELECT 1 FROM documents WHERE issue_id = i.id)
          AND NOT EXISTS (SELECT 1 FROM page_links WHERE issue_id = i.id)
          AND NOT EXISTS (SELECT 1 FROM flow_records WHERE issue_id = i.id)
          AND NOT EXISTS (SELECT 1 FROM flow_stage_entries WHERE issue_id = i.id)`,
    )
    .all() as Array<{ id: string; title: string }>;
  return new Set(rows.filter((row) => DEFAULT_HORIZONS.includes(row.title)).map((row) => row.id));
}

/**
 * Make every unique key of what this device is about to upload disjoint from the
 * repository's, by moving the LOCAL side.
 *
 * The repository's keys are already shared: every connected device knows its issue as
 * `STA-5` and its project as `web`. This device's entities of those names have never
 * been seen by anybody else. So the local side yields — renumbered, re-slugged, or
 * stripped of a dedup token — and never the repository's. Doing it before anything is
 * uploaded or applied is also what keeps every `UNIQUE` index on both sides reachable:
 * a collision left for a receiver to discover is a raw constraint failure that fails
 * its page for ever.
 */
function yieldToRepository(
  db: DatabaseSync,
  index: SurveyIndex,
  willSeed: (entity: string, entityId: string) => boolean,
  mode: SeedMode,
  repositoryId: string,
  now: string,
  report: { renamed: SeedRename[]; cleared: SeedCleared[] },
): void {
  const claims = claimsOf(index);

  const issues = db
    .prepare(
      "SELECT id, identifier, idempotency_key, origin_kind, origin_id, status, created_at, plan_idea_number FROM issues",
    )
    .all() as Array<{
    id: string;
    identifier: string;
    plan_idea_number: string | null;
    idempotency_key: string | null;
    origin_kind: string;
    origin_id: string | null;
    status: string;
    created_at: string;
  }>;

  const renumber: typeof issues = [];
  for (const issue of issues) {
    if (!willSeed("issue", issue.id)) continue;
    /**
     * An idea number names one record, held as an identifier or kept by a promoted record: a local
     * one the repository holds either way is the local side's to give up (`idea-numbers.ts`).
     */
    const ideaHolder = (number: string): string | undefined => {
      const live = claims.identifiers.get(number);
      if (live !== undefined && live !== issue.id) return live;
      const kept = claims.keptIdeaNumbers.get(number);
      return kept !== undefined && kept !== issue.id ? kept : undefined;
    };
    // An idea that was an epic once holds it both ways: one number, settled as its identifier below.
    if (issue.plan_idea_number !== null && issue.plan_idea_number !== issue.identifier && ideaHolder(issue.plan_idea_number) !== undefined) {
      for (const number of [...claims.identifiers.keys(), ...claims.keptIdeaNumbers.keys()]) advanceIdeaPast(db, number);
      const from = issue.plan_idea_number;
      const to = nextIdeaNumber(db, parseIdeaNumber(from)?.prefix ?? localPrefix(db) ?? "WS");
      db.prepare("UPDATE issues SET plan_idea_number = ?, updated_at = ? WHERE id = ?").run(to, now, issue.id);
      db.prepare(`INSERT INTO comments (id, issue_id, author, author_type, body, created_at) VALUES (?, ?, 'staple', 'system', ?, ?)`).run(
        newId(),
        issue.id,
        `Its idea number moved from ${from} to ${to} when the workspace it was created in joined repository ${repositoryId}, ` +
          `which already had a record numbered ${from}. A reference to ${from} made in that workspace before ${now} means this record; ` +
          `anywhere else, ${from} is the repository's.`,
        now,
      );
      report.renamed.push({ entity: "issue", entityId: issue.id, label: issue.identifier, field: "planIdeaNumber", from, to });
    }
    const holder = isIdeaNumber(issue.identifier) ? ideaHolder(issue.identifier) : claims.identifiers.get(issue.identifier);
    if (holder !== undefined && holder !== issue.id) {
      /**
       * An idea whose number the repository already uses takes the next idea number, never a
       * ticket's (`idea-numbers.ts`), with the same note and the same heal as a ticket's.
       */
      if (isIdeaNumber(issue.identifier)) {
        for (const identifier of [...claims.identifiers.keys(), ...claims.keptIdeaNumbers.keys()]) advanceIdeaPast(db, identifier);
        const prefix = parseIdeaNumber(issue.identifier.replace(/\+\d+$/, ""))!.prefix;
        const to = nextIdeaNumber(db, prefix);
        moveIdentifier(db, issue.id, to, now);
        db.prepare("UPDATE issues SET updated_at = ? WHERE id = ?").run(now, issue.id);
        db.prepare(
          `INSERT INTO comments (id, issue_id, author, author_type, body, created_at)
           VALUES (?, ?, 'staple', 'system', ?, ?)`,
        ).run(
          newId(),
          issue.id,
          `Renumbered from ${issue.identifier} to ${to} when the workspace it was created in joined repository ` +
            `${repositoryId}, which already had an idea numbered ${issue.identifier}. A reference to ` +
            `${issue.identifier} made in that workspace before ${now} means this idea; anywhere else, ` +
            `${issue.identifier} is the repository's.`,
          now,
        );
        report.renamed.push({ entity: "issue", entityId: issue.id, label: to, field: "identifier", from: issue.identifier, to });
        if (mode === "heal" && claims.identifiers.get(issue.identifier) === holder) {
          moveIdentifier(db, holder, issue.identifier, now);
          db.prepare(
            `UPDATE sync_conflicts SET resolved_at = ?, resolved_by = 'staple', resolution = ?
              WHERE entity = 'issue' AND entity_id = ? AND field = 'identifier' AND resolved_at IS NULL`,
          ).run(now, JSON.stringify(issue.identifier), holder);
        }
      } else {
        renumber.push(issue);
      }
    }

    if (issue.idempotency_key !== null) {
      const owner = claims.issueKeys.get(issue.idempotency_key);
      if (owner !== undefined && owner !== issue.id) {
        db.prepare("UPDATE issues SET idempotency_key = NULL WHERE id = ?").run(issue.id);
        report.cleared.push({
          entity: "issue",
          entityId: issue.id,
          label: issue.identifier,
          field: "idempotencyKey",
          value: issue.idempotency_key,
          heldBy: owner,
        });
      }
    }
    if (issue.origin_kind !== "manual" && issue.origin_id !== null && holdsLiveOrigin(issue.status)) {
      const owner = claims.origins.get(`${issue.origin_kind}\n${issue.origin_id}`);
      if (owner !== undefined && owner !== issue.id) {
        db.prepare("UPDATE issues SET origin_id = NULL WHERE id = ?").run(issue.id);
        report.cleared.push({
          entity: "issue",
          entityId: issue.id,
          label: issue.identifier,
          field: "originId",
          value: issue.origin_id,
          heldBy: owner,
        });
      }
    }
  }

  if (renumber.length > 0) {
    const prefix = (db.prepare("SELECT value FROM meta WHERE key = 'prefix'").get() as { value: string } | undefined)
      ?.value;
    const pattern = prefix ? new RegExp(`^${escapeRegExp(prefix)}-(\\d+)$`) : /^.+-(\d+)$/;
    const numberOf = (identifier: string): number => {
      const match = pattern.exec(identifier);
      return match ? Number(match[1]) : 0;
    };
    const counter = Number(
      (db.prepare("SELECT value FROM meta WHERE key = 'next_issue_number'").get() as { value: string } | undefined)
        ?.value ?? "1",
    );
    let highest = counter - 1;
    for (const issue of issues) highest = Math.max(highest, numberOf(issue.identifier));
    for (const identifier of claims.identifiers.keys()) highest = Math.max(highest, numberOf(identifier));

    renumber.sort((a, b) => numberOf(a.identifier) - numberOf(b.identifier) || a.created_at.localeCompare(b.created_at));
    const note = db.prepare(
      `INSERT INTO comments (id, issue_id, author, author_type, body, created_at)
       VALUES (?, ?, 'staple', 'system', ?, ?)`,
    );
    for (const issue of renumber) {
      highest += 1;
      const to = prefix ? `${prefix}-${highest}` : `${issue.identifier}-${highest}`;
      moveIdentifier(db, issue.id, to, now);
      db.prepare("UPDATE issues SET updated_at = ? WHERE id = ?").run(now, issue.id);
      /**
       * The old number is already in somebody's commit message. On this machine it keeps
       * resolving — to this issue, whenever no issue of the repository's holds it — and
       * this machine's hub cross-links follow it (`identifier-moves.ts`). The comment is
       * the record that reaches every OTHER device: it travels with the issue, `staple
       * show` prints it, and a search for the old identifier finds it.
       */
      note.run(
        newId(),
        issue.id,
        `Renumbered from ${issue.identifier} to ${to} when the workspace it was created in joined repository ` +
          `${repositoryId}, which already had an issue numbered ${issue.identifier}. A reference to ` +
          `${issue.identifier} made in that workspace before ${now} means this issue; anywhere else, ` +
          `${issue.identifier} is the repository's.`,
        now,
      );
      report.renamed.push({
        entity: "issue",
        entityId: issue.id,
        label: to,
        field: "identifier",
        from: issue.identifier,
        to,
      });

      /**
       * A heal only: the repository's issue arrived here while this one sat on its
       * number, so the applier gave it a provisional `+N` and opened an identifier
       * conflict. The number is free now; it goes back to the issue every other device
       * already calls by it, and the conflict — which was never a disagreement between
       * two devices, only this machine's unshared number — is closed on the record.
       */
      if (mode === "heal") {
        const holder = claims.identifiers.get(issue.identifier)!;
        moveIdentifier(db, holder, issue.identifier, now);
        db.prepare(
          `UPDATE sync_conflicts SET resolved_at = ?, resolved_by = 'staple', resolution = ?
            WHERE entity = 'issue' AND entity_id = ? AND field = 'identifier' AND resolved_at IS NULL`,
        ).run(now, JSON.stringify(issue.identifier), holder);
      }
    }
    db.prepare(
      `INSERT INTO meta (key, value) VALUES ('next_issue_number', ?)
       ON CONFLICT(key) DO UPDATE SET
         value = CASE WHEN CAST(meta.value AS INTEGER) > CAST(excluded.value AS INTEGER)
                      THEN meta.value ELSE excluded.value END`,
    ).run(String(highest + 1));
  }

  const projects = db.prepare("SELECT id, slug FROM projects").all() as Array<{ id: string; slug: string }>;
  const taken = new Set([...projects.map((project) => project.slug), ...claims.slugs.keys()]);
  for (const project of projects) {
    if (!willSeed("project", project.id)) continue;
    const holder = claims.slugs.get(project.slug);
    if (holder === undefined || holder === project.id) continue;
    let n = 2;
    while (taken.has(`${project.slug}-${n}`)) n += 1;
    const to = `${project.slug}-${n}`;
    taken.add(to);
    db.prepare("UPDATE projects SET slug = ?, updated_at = ? WHERE id = ?").run(to, now, project.id);
    report.renamed.push({ entity: "project", entityId: project.id, label: to, field: "slug", from: project.slug, to });
  }

  const keyed = db
    .prepare("SELECT id, issue_id, idempotency_key FROM comments WHERE idempotency_key IS NOT NULL")
    .all() as Array<{ id: string; issue_id: string; idempotency_key: string }>;
  for (const comment of keyed) {
    if (!willSeed("comment", comment.id)) continue;
    const owner = claims.commentKeys.get(`${comment.issue_id}\n${comment.idempotency_key}`);
    if (owner === undefined || owner === comment.id) continue;
    db.prepare("UPDATE comments SET idempotency_key = NULL WHERE id = ?").run(comment.id);
    report.cleared.push({
      entity: "comment",
      entityId: comment.id,
      label: `comment on ${identifierOf(db, comment.issue_id)}`,
      field: "idempotencyKey",
      value: comment.idempotency_key,
      heldBy: owner,
    });
  }
}

// ------------------------------------------------------------------ replaced

function canonical(value: unknown): string {
  if (value === undefined || value === null) return "null";
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed !== null && typeof parsed === "object") return JSON.stringify(parsed);
    } catch {
      /* a plain string */
    }
    return JSON.stringify(value);
  }
  if (typeof value === "boolean") return value ? "1" : "0";
  return JSON.stringify(value);
}

const NOT_COMPARED = new Set(["updated_at", "normalized_title", "status_version"]);

const BUILTIN_STATUS = new Map(BUILTIN_STATUS_SEED.map((status) => [status.id as string, status]));
const BUILTIN_KIND = new Map(BUILTIN_KIND_SEED.map((kind) => [kind.id as string, kind]));

/**
 * What this device held, before joining, for entities the repository also holds.
 *
 * The repository's state is applied over them — it is the one every other device
 * already has — and each value it replaces is named here so the replacement is on the
 * record rather than silent. A value this device never chose is not a replacement: a
 * built-in status still carrying the label it was installed with says nothing about
 * what anybody wanted, and reporting it would bury the real ones.
 */
function replacedValues(db: DatabaseSync, index: SurveyIndex): SeedReplaced[] {
  const out: SeedReplaced[] = [];
  const compareRow = (
    entity: SnapshotEntity,
    table: string,
    columns: Record<string, { column: string }>,
    label: (row: Row) => string,
  ): void => {
    const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(entity.entityId) as Row | undefined;
    if (!row) return;
    const seen = new Set<string>();
    for (const [key, value] of Object.entries(entity.state)) {
      const mapped = columns[key];
      if (!mapped || NOT_COMPARED.has(mapped.column) || seen.has(mapped.column)) continue;
      seen.add(mapped.column);
      if (table === "projects" && mapped.column === "source" && value === null && row.source_kind === "local") continue;
      if (canonical(row[mapped.column]) === canonical(value)) continue;
      out.push({ entity: entity.entity, entityId: entity.entityId, label: label(row), field: mapped.column, local: row[mapped.column], repository: value });
    }
  };

  for (const entity of index.survey.entities) {
    if (entity.deletedAt !== null || !isComplete(entity)) continue;
    switch (entity.entity) {
      case "issue":
        compareRow(entity, "issues", ISSUE_COLUMNS, (row) => String(row.identifier));
        break;
      case "comment":
        compareRow(entity, "comments", COMMENT_COLUMNS, (row) => `comment on ${identifierOf(db, String(row.issue_id))}`);
        break;
      case "project":
        compareRow(entity, "projects", PROJECT_COLUMNS, (row) => String(row.slug));
        break;
      case "status":
      case "kind": {
        if (entity.entityId === VOCABULARY_ORDER_ID) break;
        const table = entity.entity === "status" ? "workspace_statuses" : "workspace_kinds";
        const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(entity.entityId) as Row | undefined;
        if (!row) break;
        const builtin = entity.entity === "status" ? BUILTIN_STATUS.get(entity.entityId) : BUILTIN_KIND.get(entity.entityId);
        for (const field of entity.entity === "status" ? ["label", "category"] : ["label"]) {
          if (!(field in entity.state) || canonical(row[field]) === canonical(entity.state[field])) continue;
          if (builtin && canonical((builtin as Record<string, unknown>)[field]) === canonical(row[field])) continue;
          out.push({ entity: entity.entity, entityId: entity.entityId, label: entity.entityId, field, local: row[field], repository: entity.state[field] });
        }
        break;
      }
      case "setting": {
        const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(`${WORKSPACE_SETTING_META_PREFIX}${entity.entityId}`) as
          | { value: string }
          | undefined;
        if (!row) break;
        let local: unknown = row.value;
        try {
          local = (JSON.parse(row.value) as { value?: unknown }).value;
        } catch {
          /* compared as stored */
        }
        if (canonical(local) !== canonical(entity.state.value)) {
          out.push({ entity: "setting", entityId: entity.entityId, label: entity.entityId, field: "value", local, repository: entity.state.value });
        }
        break;
      }
      case "relation":
      case "milestone": {
        const owner = entity.entityId;
        const collections = entity.entity === "relation" ? { typed: readTypedEdges(db, owner), scope: relationScopes(db, owner) } : milestoneCoordination(db, owner);
        for (const [field, rows] of Object.entries(collections)) {
          if (!rows.length || !(field in entity.state)) continue;
          const repository = entity.state[field];
          if (!sameList(coordinationRows(rows), coordinationRows(repository))) {
            out.push({ entity: entity.entity, entityId: owner, label: identifierOf(db, owner), field, local: rows, repository });
          }
        }
        if (entity.entity === "relation") break;
        const meta = db
          .prepare("SELECT target_date, start_date FROM milestone_meta WHERE issue_id = ?")
          .get(entity.entityId) as { target_date: string | null; start_date: string | null } | undefined;
        for (const [field, column] of [["targetDate", "target_date"], ["startDate", "start_date"]] as const) {
          if (!meta || !(field in entity.state)) continue;
          if (canonical(meta[column]) === canonical(entity.state[field])) continue;
          out.push({ entity: "milestone", entityId: entity.entityId, label: identifierOf(db, entity.entityId), field: column, local: meta[column], repository: entity.state[field] });
        }
        const marks = criterionMarkFields(db, entity.entityId);
        for (const field of Object.keys(entity.state).filter((key) => criterionMarkPosition(key) !== null)) {
          const local = marks[field] ?? null;
          if (canonical(local) === canonical(entity.state[field])) continue;
          out.push({ entity: "milestone", entityId: entity.entityId, label: identifierOf(db, entity.entityId), field, local, repository: entity.state[field] });
        }
        const links = planLinkFields(db, entity.entityId);
        for (const field of Object.keys(entity.state).filter((key) => planLinkIssue(key) !== null)) {
          const local = links[field] ?? null;
          if (canonical(local) === canonical(entity.state[field])) continue;
          out.push({ entity: "milestone", entityId: entity.entityId, label: identifierOf(db, entity.entityId), field, local, repository: entity.state[field] });
        }
        const rows = planRowFields(db, entity.entityId);
        for (const field of Object.keys(entity.state).filter((key) => planRowId(key) !== null)) {
          const local = rows[field] ?? null;
          if (canonical(local) === canonical(entity.state[field])) continue;
          out.push({ entity: "milestone", entityId: entity.entityId, label: identifierOf(db, entity.entityId), field, local, repository: entity.state[field] });
        }
        const blockers = planBlockerFields(db, entity.entityId);
        for (const field of Object.keys(entity.state).filter((key) => planBlockerId(key) !== null)) {
          const local = blockers[field] ?? null;
          if (canonical(local) === canonical(entity.state[field])) continue;
          out.push({ entity: "milestone", entityId: entity.entityId, label: identifierOf(db, entity.entityId), field, local, repository: entity.state[field] });
        }
        break;
      }
      default:
        break;
    }
  }
  return out;
}

// ------------------------------------------------------------------ the seed

export interface SeedArgs {
  readonly repositoryId: string;
  readonly survey: RepositorySurvey;
  /** `capabilities().maxOpBytes`: the largest payload the service will take. */
  readonly maxOpBytes: number;
  /**
   * The repository's prefix, when a JOINING workspace takes it — decided by the caller,
   * which has already checked that this machine's hub can take it (`sync.ts`). Null or
   * absent leaves the prefix alone. See `repository-prefix.ts`.
   */
  readonly adoptPrefix?: string | null;
  /** Optional budget/abort guard checked during large local seed/hydration transactions. */
  readonly checkBudget?: () => void;
}

/**
 * `join` when this database has never synchronized with any repository, else `heal`.
 * Read from `sync_state`, inside the seed's own transaction — see {@link seedRepository}.
 */
export function seedModeOf(db: DatabaseSync): SeedMode {
  const row = db.prepare("SELECT cursor, epoch FROM sync_state WHERE id = 1").get() as
    | { cursor: string | null; epoch: number }
    | undefined;
  return row === undefined || (row.cursor === null && row.epoch === 0) ? "join" : "heal";
}

/** A local collection before the repository's version of it was applied. */
type EntryFacts = { addedBy: string; addedAt: string; note: string | null };

interface Collections {
  readonly plan: string[];
  readonly members: Map<string, string[]>;
  readonly blockers: Map<string, string[]>;
  readonly edges: Map<string, { createdBy: string | null; createdAt: string }>;
  /** Who added each plan and membership entry, when, and its note, keyed by issue id. */
  readonly entries: Map<string, EntryFacts>;
}

/** A vocabulary's ids in this device's order. */
function vocabularyIds(db: DatabaseSync, table: "workspace_statuses" | "workspace_kinds"): string[] {
  return (db.prepare(`SELECT id FROM ${table} ORDER BY sort_order, id`).all() as Array<{ id: string }>).map((row) => row.id);
}

function collections(db: DatabaseSync): Collections {
  const entries = new Map<string, EntryFacts>();
  const planRows = db
    .prepare("SELECT issue_id, added_by, added_at, note FROM queue_entries ORDER BY rank")
    .all() as Array<{ issue_id: string; added_by: string; added_at: string; note: string | null }>;
  const plan = planRows.map((row) => row.issue_id);
  for (const row of planRows) entries.set(`queue ${row.issue_id}`, { addedBy: row.added_by, addedAt: row.added_at, note: row.note });
  const members = new Map<string, string[]>();
  for (const row of db
    .prepare("SELECT milestone_id, issue_id, added_by, added_at, note FROM milestone_members ORDER BY milestone_id, rank")
    .all() as Array<{ milestone_id: string; issue_id: string; added_by: string; added_at: string; note: string | null }>) {
    const list = members.get(row.milestone_id) ?? [];
    list.push(row.issue_id);
    members.set(row.milestone_id, list);
    entries.set(`milestone ${row.issue_id}`, { addedBy: row.added_by, addedAt: row.added_at, note: row.note });
  }
  const blockers = new Map<string, string[]>();
  const edges: Collections["edges"] = new Map();
  for (const row of db
    .prepare("SELECT blocked_id, blocker_id, created_by, created_at FROM relations WHERE type = 'blocks' ORDER BY blocked_id, id")
    .all() as Array<{ blocked_id: string; blocker_id: string; created_by: string | null; created_at: string }>) {
    edges.set(keyOf(row.blocked_id, row.blocker_id), { createdBy: row.created_by, createdAt: row.created_at });
    const list = blockers.get(row.blocked_id) ?? [];
    list.push(row.blocker_id);
    blockers.set(row.blocked_id, list);
  }
  return { plan, members, blockers, entries, edges };
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/** Every item of `part` is in `whole`, in the same relative order. */
function isSubsequence(part: readonly string[], whole: readonly string[]): boolean {
  let at = 0;
  for (const item of whole) if (at < part.length && part[at] === item) at += 1;
  return at === part.length;
}

/**
 * Seed this database's state into the repository. ONE transaction, and the marker is
 * in it, so the seed happens exactly once per repository per database however the
 * process dies.
 */
export function seedRepository(db: DatabaseSync, journal: Journal, args: SeedArgs): SeedReport | null {
  const { repositoryId, survey } = args;
  return tx(db, () => {
    /**
     * Owed is decided HERE, under the write lock, and not only by the caller before its
     * survey. Two processes can sync one database at once — a manual `staple cloud
     * sync` overlapping an MCP post-write or a UI startup automatic sync — and nothing
     * serializes them but this transaction. Both found the seed owed before their
     * surveys; without this check the second seeded again from a state the first had
     * already replaced, deleting its unsent outbox and every version row and journaling
     * every entity a second time under new ids. Measured: eight creates on the service
     * for four entities, and this device's counters never again agreeing with anyone's.
     *
     * The mode is read here for the same reason: whether this database has synchronized
     * is a fact about now, not about the moment the caller looked.
     */
    if (!seedOwed(db, repositoryId)) return null;
    const mode = seedModeOf(db);
    const now = nowIso();
    const index = new SurveyIndex(survey, repositoryId);
    const renamed: SeedRename[] = [];
    const cleared: SeedCleared[] = [];
    const skipped: SeedSkipped[] = [];
    const merged: SeedItem[] = [];
    let replaced: SeedReplaced[] = [];

    if (mode === "join") {
      /**
       * Everything this database journaled before its first synchronization goes. The
       * seed below re-materialises every entity the repository does not hold from its
       * CURRENT state, which already contains every effect those operations described,
       * and for an entity the repository does hold the repository's state is applied
       * instead. What the pre-join journal cannot do is survive being sent: its
       * operations were allocated before the creates they depend on, and a push sends
       * in allocation order.
       *
       * The versions and the field record go with it for the reason `Journal.seed`
       * sets rather than bumps: they count operations no service has.
       */
      db.prepare("DELETE FROM sync_outbox WHERE acknowledged_seq IS NULL").run();
      db.prepare("DELETE FROM sync_field_writes").run();
      db.prepare("DELETE FROM sync_entity_versions").run();
    }

    const hasVersion = db.prepare("SELECT 1 AS hit FROM sync_entity_versions WHERE entity = ? AND entity_id = ?");
    const hasUnsent = db.prepare(
      "SELECT 1 AS hit FROM sync_outbox WHERE entity = ? AND entity_id = ? AND acknowledged_seq IS NULL LIMIT 1",
    );
    const hasCreate = db.prepare(
      "SELECT 1 AS hit FROM sync_outbox WHERE entity = ? AND entity_id = ? AND verb = 'create' LIMIT 1",
    );
    /**
     * Which local entities are sent.
     *
     * A join sends everything the repository does not hold, because nothing this
     * database holds has ever reached any service.
     *
     * A heal is narrower, because the database HAS been synchronizing, and an entity it
     * holds that the repository does not may be one a restore rolled back — which the
     * restore meant, and which re-uploading would undo. So a heal sends only what is
     * provably this device's and provably missing: an entity nothing ever journaled or
     * applied (no version row), an entity the repository holds only as updates with no
     * create, and an entity with unsent operations and no create anywhere in the outbox.
     */
    const willSeed = (entity: string, entityId: string): boolean => {
      if (index.holds(entity, entityId)) return false;
      if (mode === "join") return true;
      if (index.holdsIncomplete(entity, entityId)) return true;
      if (hasVersion.get(entity, entityId) === undefined) return true;
      return hasUnsent.get(entity, entityId) !== undefined && hasCreate.get(entity, entityId) === undefined;
    };

    /**
     * The repository's prefix first, before its names are claimed: every issue this
     * workspace numbered before joining moves into the repository's namespace, above
     * every number the repository uses, so the yield below has nothing left to renumber
     * for a prefix — only the numbers, if any, the repository and this workspace share.
     */
    if (mode === "join") yieldHorizonsToRepository(db, index, untouchedDefaultHorizons(db));
    args.checkBudget?.();
    const prefixMove = mode === "join" && args.adoptPrefix ? adoptRepositoryPrefix(db, index, args.adoptPrefix, repositoryId, now, renamed, args.checkBudget) : null;
    args.checkBudget?.();

    yieldToRepository(db, index, willSeed, mode, repositoryId, now, { renamed, cleared });
    args.checkBudget?.();

    let before: Collections | null = null;
    /**
     * This device's vocabulary order as it stood before the bootstrap. A repository that holds
     * nothing but planning's setup (`isPlanningSetup`) is empty, and the joining device's order
     * is the one that travels; but the bootstrap's creates of the setup's kinds put them last
     * here, so the order is read from before it.
     */
    const orderBefore = {
      status: vocabularyIds(db, "workspace_statuses"),
      kind: vocabularyIds(db, "workspace_kinds"),
    };
    if (mode === "join") {
      replaced = replacedValues(db, index);
      before = collections(db);
      /**
       * The repository's state, applied as a bootstrap: dependencies first, the ledger
       * rows under the same synthetic ids a paged bootstrap would use, and the tail
       * cursor this snapshot pinned becomes the ordinary pull cursor.
       */
      // Rewinding nothing: what this workspace holds and the repository does not is its own, and is sent below.
      hydrate(db, journal, survey.entities, [], survey.cutoffSeq, now, true, false, "snap", false, args.checkBudget);
      args.checkBudget?.();
      completeSnapshot(db, survey.tailCursor, survey.epoch);
      // Joined on the epoch the repository is on: nothing to reconcile against (`rewind.ts`).
      recordReconciledEpoch(db, survey.epoch);
      replayOutboxFieldWrites(db);
    }

    const allLocal = inventory(db, now, skipped);
    const locals = allLocal.filter(
      (local) => !local.implied && willSeed(local.entity, local.entityId),
    );
    const seededIssues = new Set(locals.filter((local) => local.entity === "issue").map((local) => local.entityId));
    const seededStatuses = locals.filter((local) => local.entity === "status").map((local) => local.entityId);
    const seededKinds = locals.filter((local) => local.entity === "kind").map((local) => local.entityId);

    const intents: SeedIntent[] = [];
    const tail = new Map<string, SeedIntent>();
    const push = (local: LocalEntity): void => {
      intents.push({
        entity: local.entity,
        entityId: local.entityId,
        verb: "create",
        payload: local.payload,
        actor: local.actor,
        at: local.at,
        serviceVersion: index.version(local.entity, local.entityId),
      });
    };

    /**
     * Built-ins this workspace removed before it connected.
     *
     * Every device has the built-in statuses and kinds by construction, so the seed never
     * sends one at its defaults — and so it never sent that one had been REMOVED: the
     * repository went on implying it, and every device that hydrated had it. Now:
     *
     *   - on a repository that holds nothing, the removal is this workspace's history like
     *     anything else, and travels as a `delete`;
     *   - on a repository that already says something about it, that was applied above;
     *   - on a repository that holds data and says nothing about it, the repository implies
     *     it, and what the repository holds it keeps: the built-in comes back here, and the
     *     sync reports that it replaced this workspace's removal.
     */
    const builtinVocabulary = [
      ["status", "workspace_statuses", BUILTIN_STATUS_SEED as ReadonlyArray<{ id: string; label: string; category?: string }>],
      ["kind", "workspace_kinds", BUILTIN_KIND_SEED as ReadonlyArray<{ id: string; label: string; category?: string }>],
    ] as const;
    for (const [entity, table, seedRows] of builtinVocabulary) {
      seedRows.forEach((row, position) => {
        if (db.prepare(`SELECT 1 AS hit FROM ${table} WHERE id = ?`).get(row.id)) return;
        if (index.get(entity, row.id) !== undefined) return;
        if (index.live === 0 && mode === "join") {
          db.prepare(
            `INSERT INTO sync_tombstones (entity, entity_id, deleted_at, device_id, op_id)
             VALUES (?, ?, ?, NULL, NULL) ON CONFLICT (entity, entity_id) DO NOTHING`,
          ).run(entity, row.id, now);
          intents.push({ entity, entityId: row.id, verb: "delete", payload: {}, actor: null, at: now, serviceVersion: 0 });
          return;
        }
        if (entity === "status") {
          db.prepare(
            "INSERT INTO workspace_statuses (id, label, category, sort_order, is_builtin) VALUES (?, ?, ?, ?, 1)",
          ).run(row.id, row.label, row.category!, (position + 1) * 10);
        } else {
          db.prepare("INSERT INTO workspace_kinds (id, label, sort_order, is_builtin) VALUES (?, ?, ?, 1)").run(
            row.id,
            row.label,
            (position + 1) * 10,
          );
        }
        replaced.push({ entity, entityId: row.id, label: `${entity} ${row.id}`, field: "present", local: false, repository: true });
      });
    }

    /**
     * The vocabulary orders. Not rows, so the inventory cannot carry them.
     *
     * A repository that held nothing takes this device's orders whole. A repository
     * that holds an order keeps it, with this device's new entries appended — the same
     * place its applier puts a status it has never seen. A repository with entries but
     * no order has an order nobody ever sent; imposing this device's would reorder
     * definitions it does not own, so its own new entries move to the end here instead,
     * which is where every receiver will put them.
     */
    const vocabularyOrder = (entity: "status" | "kind", seeded: string[]): SeedIntent | null => {
      const table = entity === "status" ? "workspace_statuses" : "workspace_kinds";
      let local = vocabularyIds(db, table);
      if (index.live === 0) {
        const kept = [...orderBefore[entity].filter((id) => local.includes(id)), ...local.filter((id) => !orderBefore[entity].includes(id))];
        if (!sameList(local, kept)) {
          applyToDatabase(db, { entity, entityId: VOCABULARY_ORDER_ID, verb: "update", payload: { order: kept }, actor: null, deviceId: null, at: now, opId: null });
          local = kept;
        }
        /**
         * What a fresh device will hold after applying the creates above: the built-ins
         * nothing sent where its own migration put them, and every entry sent appended in
         * the order the creates arrive — a built-in sent too, since a create puts its entry
         * last (`applyVocabulary`) — which is this device's order. When that is already this
         * device's order there is nothing to say; otherwise the order travels whole.
         */
        const builtins = (entity === "status" ? BUILTIN_STATUS_SEED : BUILTIN_KIND_SEED).map((row) => row.id as string);
        const expected = [
          ...builtins.filter((id) => local.includes(id) && !seeded.includes(id)),
          ...local.filter((id) => !builtins.includes(id) || seeded.includes(id)),
        ];
        if (sameList(local, expected)) return null;
        return {
          entity,
          entityId: VOCABULARY_ORDER_ID,
          verb: "create",
          payload: { order: local },
          actor: null,
          at: now,
          serviceVersion: 0,
        };
      }
      if (seeded.length === 0) return null;
      const held = index.get(entity, VOCABULARY_ORDER_ID);
      if (held && held.deletedAt === null) {
        const order = [
          ...stringList(held.state.order).filter((id) => local.includes(id)),
          ...local.filter((id) => seeded.includes(id) && !stringList(held.state.order).includes(id)),
        ];
        applyToDatabase(db, { entity, entityId: VOCABULARY_ORDER_ID, verb: "update", payload: { order }, actor: null, deviceId: null, at: now, opId: null });
        merged.push({ entity, entityId: VOCABULARY_ORDER_ID, label: `the ${entity} order` });
        return { entity, entityId: VOCABULARY_ORDER_ID, verb: "update", payload: { order }, actor: null, at: now, serviceVersion: held.version };
      }
      const max = (db.prepare(`SELECT COALESCE(MAX(sort_order), 0) AS n FROM ${table}`).get() as { n: number }).n;
      const move = db.prepare(`UPDATE ${table} SET sort_order = ? WHERE id = ?`);
      local
        .filter((id) => seeded.includes(id))
        .forEach((id, position) => move.run(max + (position + 1) * 10, id));
      return null;
    };

    /**
     * The repository's prefix, declared if the service holds none: this workspace's own
     * when the repository is empty, or the one its issues already carry when it predates
     * the declaration (`repository-prefix.ts`). Recorded here too, as a receiver records it.
     */
    const repositoryPrefix = repositoryPrefixOf(survey.entities);
    if (!repositoryPrefix.declared) {
      const value = repositoryPrefix.prefix ?? localPrefix(db);
      if (value !== null) {
        const payload = { value };
        applyToDatabase(db, { entity: "setting", entityId: REPOSITORY_PREFIX_SETTING, verb: "create", payload, actor: null, deviceId: null, at: now, opId: null });
        intents.push({
          entity: "setting",
          entityId: REPOSITORY_PREFIX_SETTING,
          verb: "create",
          payload,
          actor: null,
          at: now,
          serviceVersion: index.version("setting", REPOSITORY_PREFIX_SETTING),
        });
      }
    }
    for (const local of locals.filter((candidate) => candidate.entity === "setting")) push(local);
    for (const local of locals.filter((candidate) => candidate.entity === "status")) push(local);
    const statusOrder = vocabularyOrder("status", seededStatuses);
    if (statusOrder) intents.push(statusOrder);
    for (const local of locals.filter((candidate) => candidate.entity === "kind")) push(local);
    const kindOrder = vocabularyOrder("kind", seededKinds);
    if (kindOrder) intents.push(kindOrder);
    for (const local of locals) {
      if (local.entity !== "setting" && local.entity !== "status" && local.entity !== "kind") push(local);
    }

    /**
     * Collections the repository already holds, that this device had put some of its
     * OWN entities into before joining. The repository's version was applied above; the
     * local entities are appended to it rather than dropped, because they are exactly
     * the items this device is adding. Anything else that differed took the
     * repository's version, and is on the record in `replaced`.
     */
    if (before !== null) {
      // A legacy device may have seeded the same owner without these fields.
      // Publish only what the fold never received. An explicit [] or null there wins.
      for (const { entity, entityId, payload, label } of allLocal) {
        if (entity !== "relation" && entity !== "milestone" && entity !== "issue") continue;
        const held = index.get(entity, entityId);
        if (!held || held.deletedAt !== null || !isComplete(held)) continue;
        const fields = entity === "relation" ? ["typed", "scope"] : entity === "issue" ? ["source"] : Object.keys(milestoneTables);
        const missing = fields.filter((field) => field in payload && !(field in held.state));
        if (!missing.length) continue;
        const patch = Object.fromEntries(missing.map((field) => [field, payload[field]]));
        merged.push({ entity, entityId, label });
        tail.set(keyOf(entity, entityId), { entity, entityId, verb: "update", payload: patch, actor: null, at: now, serviceVersion: held.version });
      }
      const mergeInto = (
        entity: "queue" | "milestone" | "relation",
        entityId: string,
        field: "order" | "members" | "blockedBy",
        verb: "replace" | "update",
        local: readonly string[],
        label: string,
      ): void => {
        if (local.length === 0) return;
        const held = index.get(entity, entityId);
        if (!held || held.deletedAt !== null) return;
        const theirs = stringList(held.state[field]);
        const additions = local.filter((id) => seededIssues.has(id) && !theirs.includes(id));
        const result = [...theirs, ...additions];
        /**
         * Replaced only if something of this device's did not survive: an item it had that
         * the result lacks, or two of its items now in the other order. The repository's
         * own items appearing around this device's is not a replacement — that is what
         * joining it means.
         */
        if (!isSubsequence(local, result)) {
          // Every one of these collections is a list of issues; a report names them the
          // way a human does.
          const shown = (ids: readonly string[]) => ids.map((id) => identifierOf(db, id));
          replaced.push({ entity, entityId, label, field, local: shown(local), repository: shown(result) });
        }
        if (additions.length === 0) return;
        const payload: Record<string, unknown> = { [field]: result };
        if (entity === "relation") {
          // Retain attribution in this write. Without it every receiving device
          // owes a separate settlement of the very same set.
          const existing = held.state.edges;
          const edges: Record<string, unknown> = existing && typeof existing === "object" && !Array.isArray(existing) ? { ...existing } : {};
          for (const id of additions) edges[id] = before!.edges.get(keyOf(entityId, id));
          payload.edges = edges;
        } else {
          /**
           * Who added each entry, when, and its note travel beside the list
           * (`apply.ts`, `entryFor`): the repository's for its own entries, this device's
           * for the ones it is appending. Without them the appended entries would take
           * this merge's time and no author, and a note written before joining would be
           * the one thing about the entry that never arrived.
           */
          const theirEntries = held.state.entries;
          const entries: Record<string, unknown> =
            theirEntries !== null && typeof theirEntries === "object" && !Array.isArray(theirEntries)
              ? { ...(theirEntries as Record<string, unknown>) }
              : {};
          for (const id of additions) {
            const facts = before!.entries.get(`${entity} ${id}`);
            if (facts) entries[id] = facts;
          }
          payload.entries = entries;
        }
        applyToDatabase(db, { entity, entityId, verb, payload, actor: null, deviceId: null, at: now, opId: null });
        // One version increment per owner. Two writes based on held.version would
        // contest each other on peers even though they came from the same join.
        const key = keyOf(entity, entityId);
        const coordination = tail.get(key);
        if (!coordination) merged.push({ entity, entityId, label });
        tail.set(key, { entity, entityId, verb, payload: { ...coordination?.payload, ...payload }, actor: null, at: now, serviceVersion: held.version });
      };
      mergeInto("queue", QUEUE_PLAN_ID, "order", "replace", before.plan, "the plan");
      for (const [milestoneId, members] of before.members) {
        mergeInto("milestone", milestoneId, "members", "replace", members, identifierOf(db, milestoneId));
      }
      for (const [blockedId, blockers] of before.blockers) {
        mergeInto("relation", blockedId, "blockedBy", "update", blockers, `blockers of ${identifierOf(db, blockedId)}`);
      }
    }
    intents.push(...tail.values());

    /**
     * The service refuses a payload above `maxOpBytes`, and refuses it for the whole
     * batch — so one oversized operation in an outbox is a push that fails the same way
     * on every sync, and nothing behind it ever leaves. It is decided here instead.
     *
     * A document revision or a comment is written once and named by nothing, so it is
     * left behind and named — the push makes the same decision for a queue written
     * before the journal refused them. Anything else is a row that other rows depend on,
     * and leaving it behind would strand them; the seed refuses, names it, and writes
     * nothing, and the fix is to shorten it and sync again.
     */
    const sendable: SeedIntent[] = [];
    for (const listed of intents) {
      /**
       * A seed, a heal and a republish send what exists, never what happened: every issue and
       * blocker set says it narrates nothing, so no receiver writes a birth or a move for it
       * dated by the seed (`cloud/reemit.ts`).
       */
      const intent: SeedIntent =
        (listed.entity === "issue" || listed.entity === "relation") && listed.verb !== "delete" && !("originEvents" in listed.payload)
          ? { ...listed, payload: { ...listed.payload, originEvents: [] } }
          : listed;
      const bytes = Buffer.byteLength(JSON.stringify(intent.payload), "utf8");
      if (bytes <= args.maxOpBytes) {
        sendable.push(intent);
        continue;
      }
      const label = locals.find((local) => local.entity === intent.entity && local.entityId === intent.entityId)?.label ?? intent.entityId;
      if (intent.entity === "documentRevision" || intent.entity === "comment") {
        skipped.push({
          entity: intent.entity,
          entityId: intent.entityId,
          label,
          reason: `it is ${bytes} bytes and the service takes at most ${args.maxOpBytes} per operation`,
        });
        continue;
      }
      throw cloudError(
        "payload_too_large",
        `${intent.entity} ${label} is ${bytes} bytes, and the service takes at most ${args.maxOpBytes} ` +
          `per operation. Nothing was uploaded and nothing was changed. Shorten it and run sync again` +
          (intent.entity === "issue" ? " (the UI and the MCP update_task tool edit an issue's description)." : "."),
        { entity: intent.entity, entityId: intent.entityId },
      );
    }

    /**
     * A heal never gives an operation already in the outbox a new id. Any unacknowledged
     * row may have LANDED — its acknowledgement lost to a dropped connection, a killed
     * process, or automatic sync's budget aborting the request — and a retry under its
     * own id comes back `duplicate`, while the same operation under a new id is applied
     * a second time, at a later seq, over whatever landed in between. So the caller
     * sends the queue BEFORE the heal (`sync.ts`), and what the seed allocates here
     * simply follows it.
     *
     * That means an edit this device queued before healing can reach the service ahead
     * of the create the heal sends for the entity it names. A receiver that meets it
     * there defers it to the end of the page and, if the create is on a later page,
     * answers the page with one read of the snapshot, which folds the two into a whole
     * entity (`sync.ts`, `recoverFromSnapshot`). Out of order is recoverable; applied
     * twice is not. The same holds for a write another process journals between that
     * push and this transaction: it keeps its id and follows the push like any other.
     */
    journal.seed(sendable);
    /**
     * The attempts this database opened before it had a device (`deviceId` null) and now
     * uploads: this device's from here on, for the stored orphan end and the presence index
     * (`attemptsOpenedHere`). A device hydrating them holds them with a null device too, and
     * must not take them for its own, so the claim is the upload, recorded here.
     */
    noteAttemptsSeededHere(
      db,
      sendable.filter((intent) => intent.entity === "attempt" && intent.verb === "create" && intent.payload.deviceId == null).map((intent) => intent.entityId),
    );
    // And anything the repository's state displaced while it was applied above (`claims.ts`).
    settleOwedClaims(db, journal);

    const uploadedByEntity: Record<string, number> = {};
    let uploaded = 0;
    for (const intent of sendable) {
      // An order, or the repository's prefix, is not an item anybody made; it travels,
      // and is not counted as one.
      if (intent.verb !== "create" || intent.entityId === VOCABULARY_ORDER_ID) continue;
      if (intent.entity === "setting" && intent.entityId === REPOSITORY_PREFIX_SETTING) continue;
      uploaded += 1;
      uploadedByEntity[intent.entity] = (uploadedByEntity[intent.entity] ?? 0) + 1;
    }

    const report: SeedReport = {
      repositoryId,
      mode,
      repositoryEntities: index.live,
      uploaded,
      uploadedByEntity,
      merged,
      renamed,
      cleared,
      replaced,
      skipped,
      prefix: prefixMove,
      at: now,
    };
    writeSeedMarker(db, report);
    return report;
  });
}
