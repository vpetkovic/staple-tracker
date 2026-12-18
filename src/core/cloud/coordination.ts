import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";

// Each array is a separate sync field. Missing means unchanged, [] explicitly clears it.
// Validate the whole replacement before deleting anything, including duplicate natural keys.
const text = z.string().min(1);
const rank = z.number().int().safe();
const portable = { repositoryId: text, issueId: text, identifier: text };
const added = { addedBy: text, addedAt: text };
const created = { createdBy: z.string().nullable(), createdAt: text };
const reference = z.object({ ...portable, ...added, streamKey: text.nullish(), rank, note: z.string().nullish() });
const stream = z.object({
  key: text, name: text, kind: z.enum(["workspace", "epic"]), repositoryId: text,
  epicIssueId: text.nullish(), epicIdentifier: text.nullish(), rank,
});
const checkpoint = z.object({ ...portable, ...added, criterionId: text, position: rank, criterionText: text });
const edge = z.union([
  z.object({ ...portable, ...created, id: text, type: z.enum(["blocks", "contract", "may-affect"]), scope: z.array(text).nullish() }),
  // A malformed foreign edge must never fall back to a local issue with the same UUID.
  z.object({ issueId: text, ...created, type: z.enum(["contract", "may-affect"]), repositoryId: z.undefined() }),
]);

function collection<T>(schema: z.ZodType<T>, value: unknown, key: (item: T) => string[]): T[] | undefined {
  if (!Array.isArray(value)) return;
  const parsed = schema.array().safeParse(value);
  if (!parsed.success) return;
  const keys = new Set(parsed.data.map((item) => JSON.stringify(key(item))));
  if (keys.size === parsed.data.length) return parsed.data;
}

export function typedEdges(value: unknown) {
  return collection(edge, value, (item) => item.repositoryId ? [item.repositoryId, item.issueId] : [item.issueId, item.type]);
}

export function localProducerIds(value: unknown): string[] {
  return (typedEdges(value) ?? []).filter((item) => !item.repositoryId).map((item) => item.issueId);
}

export function writeTypedEdges(db: DatabaseSync, owner: string, edges: z.infer<typeof edge>[]): void {
  const ids = new Set<string>();
  const taken = db.prepare("SELECT 1 FROM foreign_relations WHERE id = ? AND local_issue_id <> ?");
  for (const item of edges) {
    if (!("id" in item)) continue;
    if (ids.has(item.id) || taken.get(item.id, owner)) return;
    ids.add(item.id);
  }
  db.prepare("DELETE FROM relations WHERE blocked_id = ? AND type IN ('contract', 'may-affect')").run(owner);
  db.prepare("DELETE FROM foreign_relations WHERE local_issue_id = ?").run(owner);
  const local = db.prepare("INSERT INTO relations (blocked_id, blocker_id, type, created_by, created_at) VALUES (?, ?, ?, ?, ?)");
  const foreign = db.prepare(`INSERT INTO foreign_relations
    (id, local_issue_id, other_repository_id, other_issue_id, other_identifier, type, scope, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const item of edges) {
    if ("id" in item) {
      foreign.run(item.id, owner, item.repositoryId, item.issueId, item.identifier, item.type,
        item.scope == null ? null : JSON.stringify(item.scope), item.createdBy, item.createdAt);
    } else {
      local.run(owner, item.issueId, item.type, item.createdBy, item.createdAt);
    }
  }
}

export function readTypedEdges(db: DatabaseSync, owner: string) {
  const local = db.prepare(`SELECT blocker_id AS issueId, type, created_by AS createdBy, created_at AS createdAt
    FROM relations WHERE blocked_id = ? AND type IN ('contract', 'may-affect') ORDER BY blocker_id, type`).all(owner);
  const foreign = db.prepare(`SELECT id, other_repository_id AS repositoryId, other_issue_id AS issueId,
    other_identifier AS identifier, type, scope, created_by AS createdBy, created_at AS createdAt
    FROM foreign_relations WHERE local_issue_id = ? ORDER BY other_repository_id, other_issue_id`).all(owner);
  return [...local, ...foreign.map((item) => ({ ...item, scope: typeof item.scope === "string" ? JSON.parse(item.scope) : null }))];
}

export const milestoneTables = {
  refs: "milestone_refs",
  streams: "milestone_streams",
  checkpointLinks: "milestone_checkpoint_links",
} as const;

export function writeMilestoneCoordination(db: DatabaseSync, owner: string, payload: Record<string, unknown>): void {
  const refs = collection(reference, payload.refs, (item) => [item.repositoryId, item.issueId]);
  if (refs) {
    db.prepare("DELETE FROM milestone_refs WHERE milestone_id = ?").run(owner);
    const insert = db.prepare(`INSERT INTO milestone_refs
      (milestone_id, repository_id, issue_id, identifier, stream_key, rank, added_by, added_at, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const r of refs) insert.run(owner, r.repositoryId, r.issueId, r.identifier, r.streamKey ?? null, r.rank, r.addedBy, r.addedAt, r.note ?? null);
  }
  const streams = collection(stream, payload.streams, (item) => [item.key]);
  if (streams) {
    db.prepare("DELETE FROM milestone_streams WHERE milestone_id = ?").run(owner);
    const insert = db.prepare(`INSERT INTO milestone_streams
      (milestone_id, key, name, kind, repository_id, epic_issue_id, epic_identifier, rank)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const s of streams) insert.run(owner, s.key, s.name, s.kind, s.repositoryId, s.epicIssueId ?? null, s.epicIdentifier ?? null, s.rank);
  }
  const links = collection(checkpoint, payload.checkpointLinks, (item) => [item.criterionId, item.repositoryId, item.issueId]);
  if (links) {
    db.prepare("DELETE FROM milestone_checkpoint_links WHERE milestone_id = ?").run(owner);
    const insert = db.prepare(`INSERT INTO milestone_checkpoint_links
      (milestone_id, criterion_id, position, criterion_text, repository_id, issue_id, identifier, added_by, added_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const l of links) insert.run(owner, l.criterionId, l.position, l.criterionText, l.repositoryId, l.issueId, l.identifier, l.addedBy, l.addedAt);
  }
}

export function milestoneCoordination(db: DatabaseSync, owner: string) {
  const refs = db.prepare(`SELECT repository_id AS repositoryId, issue_id AS issueId, identifier, stream_key AS streamKey,
    rank, added_by AS addedBy, added_at AS addedAt, note FROM milestone_refs
    WHERE milestone_id = ? ORDER BY rank, repository_id, issue_id`).all(owner);
  const streams = db.prepare(`SELECT key, name, kind, repository_id AS repositoryId, epic_issue_id AS epicIssueId,
    epic_identifier AS epicIdentifier, rank FROM milestone_streams WHERE milestone_id = ? ORDER BY rank, key`).all(owner);
  const checkpointLinks = db.prepare(`SELECT criterion_id AS criterionId, position, criterion_text AS criterionText,
    repository_id AS repositoryId, issue_id AS issueId, identifier, added_by AS addedBy, added_at AS addedAt
    FROM milestone_checkpoint_links WHERE milestone_id = ? ORDER BY criterion_id, repository_id, issue_id`).all(owner);
  return {
    ...(refs.length ? { refs } : {}),
    ...(streams.length ? { streams } : {}),
    ...(checkpointLinks.length ? { checkpointLinks } : {}),
  };
}

export const coordinationMilestones = Object.values(milestoneTables)
  .map((table) => `SELECT milestone_id AS id FROM ${table}`).join(" UNION ALL ");
const milestoneRows = `SELECT issue_id AS id FROM milestone_meta
  UNION ALL SELECT milestone_id FROM milestone_members
  UNION ALL SELECT milestone_id FROM milestone_criterion_marks
  UNION ALL SELECT idea_id FROM plan_links
  UNION ALL SELECT idea_id FROM plan_rows
  UNION ALL SELECT idea_id FROM plan_blockers
  UNION ALL ${coordinationMilestones}`;
export const milestoneOwners = `SELECT DISTINCT id FROM (${milestoneRows})`;
export const relationOwners = `SELECT blocked_id AS id FROM relations WHERE type IN ('blocks', 'contract', 'may-affect')
  UNION SELECT local_issue_id AS id FROM foreign_relations`;

// Reconciliation and quarantine must count entities that hold only coordination fields.
export function holdsCollection(db: DatabaseSync, entity: "relation" | "milestone", id: string): boolean {
  if (entity === "relation") {
    return db.prepare(`SELECT 1 FROM relations WHERE blocked_id = ? AND type IN ('blocks', 'contract', 'may-affect')
      UNION ALL SELECT 1 FROM foreign_relations WHERE local_issue_id = ?`).get(id, id) !== undefined;
  }
  return db.prepare(`SELECT 1 FROM (${milestoneRows}) WHERE id = ?`).get(id) !== undefined;
}
