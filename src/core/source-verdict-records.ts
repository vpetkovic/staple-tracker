/**
 * The source verdict log's records (workspace migration 036): the types, the wire shape, and
 * the one reader and writer of `source_verdicts`. Its own module, importing nothing above the
 * database, because the sync appliers (`cloud/apply-verdicts.ts`, `cloud/seed.ts`) need it and
 * sit under the journal that `source-verdicts.ts`, the store-level half, writes through.
 * See `source-verdicts.ts` for what a verdict means.
 */
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { stmt } from "./db.js";
import { writeEventRow } from "./event-row.js";

export const VERDICT_KINDS = ["pin", "verify", "not_affected", "follow_up", "withdraw", "assessing"] as const;
export type VerdictKind = (typeof VERDICT_KINDS)[number];

/** Why a pin was recorded. Stored in a pin's `reason`, which no person writes for a pin. */
export const PIN_BASES = ["checkout", "awaiting_agreement", "agreement", "linked", "resolved"] as const;
export type PinBasis = (typeof PIN_BASES)[number];

/** The edge types a consumer pins. A hard blocker carries no revision. */
/** The timeline event each kind writes. */
export const VERDICT_EVENTS: Record<VerdictKind, string> = {
  pin: "source_pinned",
  verify: "source_verified",
  not_affected: "source_not_affected",
  follow_up: "source_follow_up",
  withdraw: "source_verdict_withdrawn",
  assessing: "source_assessing",
};

/** A source, by the portable identity an edge stores. */
export interface VerdictSource {
  repositoryId: string;
  issueId: string;
  identifier: string;
}

/** A source revision. All null is an unresolved pin. */
export interface SourceRevision {
  commit: string | null;
  digest: string | null;
  number: number | null;
  tag: string | null;
}

export interface SourceVerdict extends SourceRevision {
  id: string;
  consumerIssueId: string;
  sourceRepositoryId: string;
  sourceIssueId: string;
  sourceIdentifier: string;
  kind: VerdictKind;
  evidence: string[] | null;
  reason: string | null;
  followUpIssueId: string | null;
  supersedes: string | null;
  actor: string;
  at: string;
  expiresAt: string | null;
  assumed: boolean;
}

export interface VerdictInput extends Partial<SourceRevision> {
  /** The consumer ticket, by any reference the store resolves. */
  consumer: string;
  source: VerdictSource;
  kind: VerdictKind;
  evidence?: string[] | null;
  reason?: string | null;
  followUpIssueId?: string | null;
  supersedes?: string | null;
  /** Defaults to the mutation's instant. A pin's is when it resolves (`at` of a checkout). */
  at?: string;
  expiresAt?: string | null;
  assumed?: boolean;
}

const text = z.string().trim().min(1).max(512);
const timestamp = z.string().datetime({ offset: true });
const revision = {
  commit: z.string().regex(/^[0-9a-f]{7,64}$/i).nullable(),
  digest: z.string().trim().min(1).max(128).nullable(),
  number: z.number().int().nonnegative().safe().nullable(),
  tag: z.string().trim().min(1).max(256).nullable(),
};
/** The wire payload. Every field is present: a create carries the whole immutable record. */
export const payloadSchema = z.object({
  consumerIssueId: text,
  sourceRepositoryId: text,
  sourceIssueId: text,
  sourceIdentifier: text,
  kind: z.enum(VERDICT_KINDS),
  ...revision,
  evidence: z.array(z.string().max(8192)).max(100).nullable(),
  reason: z.string().max(2000).nullable(),
  followUpIssueId: text.nullable(),
  supersedes: text.nullable(),
  actor: text,
  at: timestamp,
  expiresAt: timestamp.nullable(),
  assumed: z.boolean(),
});

type VerdictRow = {
  id: string; consumer_issue_id: string; source_repository_id: string; source_issue_id: string; source_identifier: string;
  kind: VerdictKind; commit_sha: string | null; digest: string | null; number: number | null; tag: string | null;
  evidence: string | null; reason: string | null; follow_up_issue_id: string | null; supersedes: string | null;
  actor: string; at: string; expires_at: string | null; assumed: number;
};

function fromRow(row: VerdictRow): SourceVerdict {
  return {
    id: row.id, consumerIssueId: row.consumer_issue_id, sourceRepositoryId: row.source_repository_id,
    sourceIssueId: row.source_issue_id, sourceIdentifier: row.source_identifier, kind: row.kind,
    commit: row.commit_sha, digest: row.digest, number: row.number, tag: row.tag,
    evidence: row.evidence === null ? null : (JSON.parse(row.evidence) as string[]), reason: row.reason,
    followUpIssueId: row.follow_up_issue_id, supersedes: row.supersedes, actor: row.actor, at: row.at,
    expiresAt: row.expires_at, assumed: row.assumed === 1,
  };
}

/** The wire payload of a verdict. One builder, one key order. */
export function verdictPayload(verdict: SourceVerdict): Record<string, unknown> {
  const { id: _id, ...payload } = verdict;
  return payload;
}

/** A wire payload read back as a verdict; null when it is not one this build can hold. */
export function verdictFromPayload(id: string, payload: Record<string, unknown>): SourceVerdict | null {
  const parsed = payloadSchema.safeParse(payload);
  return parsed.success ? { id, ...parsed.data } : null;
}

/** Whether a verdict names a revision at all. A pin without one is still to be resolved. */
export function hasRevision(revision: SourceRevision): boolean {
  return revision.commit !== null || revision.digest !== null || revision.number !== null || revision.tag !== null;
}

/** A pin's basis, or null for any other kind (or a reason this build does not know). */
export function pinBasis(verdict: SourceVerdict): PinBasis | null {
  return verdict.kind === "pin" && (PIN_BASES as readonly string[]).includes(verdict.reason ?? "") ? verdict.reason as PinBasis : null;
}

/** Insert one verdict. False when this id is already held: a verdict is immutable, so the first one stands. */
export function insertVerdict(db: DatabaseSync, verdict: SourceVerdict): boolean {
  const result = stmt(db, `INSERT INTO source_verdicts (id, consumer_issue_id, source_repository_id, source_issue_id,
      source_identifier, kind, commit_sha, digest, number, tag, evidence, reason, follow_up_issue_id, supersedes,
      actor, at, expires_at, assumed)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`).run(
    verdict.id, verdict.consumerIssueId, verdict.sourceRepositoryId, verdict.sourceIssueId, verdict.sourceIdentifier,
    verdict.kind, verdict.commit, verdict.digest, verdict.number, verdict.tag,
    verdict.evidence === null ? null : JSON.stringify(verdict.evidence), verdict.reason, verdict.followUpIssueId,
    verdict.supersedes, verdict.actor, verdict.at, verdict.expiresAt, verdict.assumed ? 1 : 0,
  );
  return Number(result.changes) > 0;
}

export function readVerdict(db: DatabaseSync, id: string): SourceVerdict | null {
  const row = stmt(db, "SELECT * FROM source_verdicts WHERE id = ?").get(id) as VerdictRow | undefined;
  return row ? fromRow(row) : null;
}

/** Keyed by the verdict, so a re-delivered verdict, or the same one written here and applied there, is one row. */
export function verdictEventKey(id: string): string {
  return `source_verdict:${id}`;
}

export function verdictEventPayload(db: DatabaseSync, verdict: SourceVerdict): Record<string, unknown> {
  const identifier = (stmt(db, "SELECT identifier FROM issues WHERE id = ?").get(verdict.consumerIssueId) as { identifier: string } | undefined)?.identifier ?? null;
  return { identifier, verdictId: verdict.id, ...verdictPayload(verdict) };
}

/** The event an applied verdict writes, the same one its author wrote, dated when it reached the log. */
export function emitAppliedVerdictEvent(db: DatabaseSync, verdict: SourceVerdict, at: string, originDevice: string | null): void {
  writeEventRow(db, {
    kind: VERDICT_EVENTS[verdict.kind],
    issueId: verdict.consumerIssueId,
    actor: verdict.actor,
    payload: verdictEventPayload(db, verdict),
    dedupKey: verdictEventKey(verdict.id),
    createdAt: at,
    originDevice,
  });
}

// ------------------------------------------------------------------ reads

export interface VerdictFilter {
  consumerIssueIds?: readonly string[];
  sourceRepositoryId?: string;
  sourceIssueId?: string;
  kinds?: readonly VerdictKind[];
}

/** Verdicts in log order: by `at`, then id, so every device reads the same order. */
export function listVerdicts(db: DatabaseSync, filter: VerdictFilter = {}): SourceVerdict[] {
  const where: string[] = [];
  const params: string[] = [];
  if (filter.consumerIssueIds) { where.push("consumer_issue_id IN (SELECT value FROM json_each(?))"); params.push(JSON.stringify(filter.consumerIssueIds)); }
  if (filter.sourceRepositoryId) { where.push("source_repository_id = ?"); params.push(filter.sourceRepositoryId); }
  if (filter.sourceIssueId) { where.push("source_issue_id = ?"); params.push(filter.sourceIssueId); }
  if (filter.kinds) { where.push("kind IN (SELECT value FROM json_each(?))"); params.push(JSON.stringify(filter.kinds)); }
  const rows = stmt(db, `SELECT * FROM source_verdicts ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY at, CASE WHEN supersedes IS NOT NULL THEN 1 ELSE 0 END, id`)
    .all(...params) as VerdictRow[];
  return rows.map(fromRow);
}

/** The newest verdict on one edge (optionally of the given kinds), or null. */
export function latestVerdict(
  db: DatabaseSync, consumerIssueId: string, sourceRepositoryId: string, sourceIssueId: string, kinds?: readonly VerdictKind[],
): SourceVerdict | null {
  const all = listVerdicts(db, { consumerIssueIds: [consumerIssueId], sourceRepositoryId, sourceIssueId, kinds });
  return all.at(-1) ?? null;
}

/** Every verdict of each consumer, in log order. One query for a whole page of tickets. */
export function verdictsForConsumers(db: DatabaseSync, issueIds: readonly string[]): Map<string, SourceVerdict[]> {
  const out = new Map<string, SourceVerdict[]>(issueIds.map(id => [id, []]));
  if (issueIds.length === 0) return out;
  for (const verdict of listVerdicts(db, { consumerIssueIds: issueIds })) out.get(verdict.consumerIssueId)?.push(verdict);
  return out;
}

export const edgeKey = (verdict: Pick<SourceVerdict, "consumerIssueId" | "sourceRepositoryId" | "sourceIssueId">) =>
  `${verdict.consumerIssueId}\n${verdict.sourceRepositoryId}\n${verdict.sourceIssueId}`;

/**
 * The current pin of each edge: the newest pin no other pin supersedes. Superseding, not
 * time, decides first, because a resolved pin keeps the instant of the pin it resolves.
 */
export function currentPins(db: DatabaseSync, consumerIssueIds?: readonly string[]): SourceVerdict[] {
  const pins = listVerdicts(db, { consumerIssueIds, kinds: ["pin"] });
  const superseded = new Set(pins.map(pin => pin.supersedes).filter((id): id is string => id !== null));
  const current = new Map<string, SourceVerdict>();
  for (const pin of pins) if (!superseded.has(pin.id)) current.set(edgeKey(pin), pin);
  return [...current.values()];
}

/** Current pins still to be resolved to a revision: not resolved, and not waiting on an agreement. */
export function pendingPins(db: DatabaseSync, consumerIssueIds?: readonly string[]): SourceVerdict[] {
  return currentPins(db, consumerIssueIds).filter(pin => !hasRevision(pin) && pinBasis(pin) !== "awaiting_agreement");
}

/** Current pins recorded by an override checkout before the contract was agreed. */
export function awaitingAgreementPins(db: DatabaseSync, consumerIssueIds?: readonly string[]): SourceVerdict[] {
  return currentPins(db, consumerIssueIds).filter(pin => pinBasis(pin) === "awaiting_agreement");
}

/**
 * The instant a pin resolves at, for a reader: its own `at`, except a pin awaiting agreement,
 * which resolves at the agreement once there is one (and at nothing before).
 */
export function pinResolutionAt(pin: SourceVerdict, agreementAt: string | null): string | null {
  if (pinBasis(pin) !== "awaiting_agreement") return pin.at;
  return agreementAt;
}

