import type { DatabaseSync } from "node:sqlite";
import { stmt } from "../db.js";
import { milestoneFields, reconcileStreams, streamMatches, type TypedEdge } from "./coordination-fields.js";

/** A blocker's original attribution travels with its UUID, including on conflict resolution. */
export function blockerFacts(db: DatabaseSync, owner: string) {
  const rows = db.prepare(`SELECT blocker_id AS id, created_by AS createdBy, created_at AS createdAt
    FROM relations WHERE type = 'blocks' AND blocked_id = ? ORDER BY blocker_id`).all(owner) as
    Array<{ id: string; createdBy: string | null; createdAt: string }>;
  return Object.fromEntries(rows.map(({ id, ...facts }) => [id, facts]));
}

export function writeTypedEdges(db: DatabaseSync, owner: string, edges: TypedEdge[]): void {
  db.prepare("DELETE FROM relations WHERE blocked_id = ? AND type IN ('contract', 'may-affect')").run(owner);
  db.prepare("DELETE FROM foreign_relations WHERE local_issue_id = ?").run(owner);
  const local = db.prepare("INSERT INTO relations (blocked_id, blocker_id, type, created_by, created_at) VALUES (?, ?, ?, ?, ?)");
  const foreign = db.prepare(`INSERT INTO foreign_relations
    (id, local_issue_id, other_repository_id, other_issue_id, other_identifier, type, scope, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const item of edges) {
    if (item.repositoryId !== undefined) {
      foreign.run(item.id, owner, item.repositoryId, item.issueId, item.identifier, item.type,
        item.scope == null ? null : JSON.stringify(item.scope), item.createdBy, item.createdAt);
    } else {
      local.run(owner, item.issueId, item.type, item.createdBy, item.createdAt);
    }
  }
}

type ForeignEdge = Extract<TypedEdge, { repositoryId: string }>;
type LocalEdge = Pick<Exclude<TypedEdge, ForeignEdge>, "issueId" | "type" | "createdAt" | "createdBy">;

export function readTypedEdges(db: DatabaseSync, owner: string): TypedEdge[] {
  const local = db.prepare(`SELECT blocker_id AS issueId, type, created_by AS createdBy, created_at AS createdAt
    FROM relations WHERE blocked_id = ? AND type IN ('contract', 'may-affect') ORDER BY blocker_id, type`).all(owner) as LocalEdge[];
  const foreign = db.prepare(`SELECT id, other_repository_id AS repositoryId, other_issue_id AS issueId,
    other_identifier AS identifier, type, scope, created_by AS createdBy, created_at AS createdAt
    FROM foreign_relations WHERE local_issue_id = ? ORDER BY other_repository_id, other_issue_id`).all(owner) as
    Array<Omit<ForeignEdge, "scope"> & { scope: string | null }>;
  return [...local, ...foreign.map((item) => ({ ...item, scope: typeof item.scope === "string" ? JSON.parse(item.scope) : null }))];
}

// These collections store order in rank/position. SQL row order and null
// columns and inferred stream matches do not change a person's edits.
export function coordinationRows(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((row: Record<string, unknown>) => {
    if (!row || typeof row !== "object") return JSON.stringify(row);
    const keys = Object.keys(row).filter((key) => row[key] !== null && key !== "matches").sort();
    return JSON.stringify(row, keys);
  }).sort();
}

export const milestoneTables = {
  refs: "milestone_refs",
  streams: "milestone_streams",
  checkpointLinks: "milestone_checkpoint_links",
} as const;

export function writeMilestoneCoordination(db: DatabaseSync, owner: string, payload: Record<string, unknown>): void {
  const refs = milestoneFields.refs(payload.refs);
  if (refs) {
    db.prepare("DELETE FROM milestone_refs WHERE milestone_id = ?").run(owner);
    const insert = db.prepare(`INSERT INTO milestone_refs
      (milestone_id, repository_id, issue_id, identifier, stream_key, rank, added_by, added_at, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const r of refs) insert.run(owner, r.repositoryId, r.issueId, r.identifier, r.streamKey ?? null, r.rank, r.addedBy, r.addedAt, r.note ?? null);
  }
  const streams = milestoneFields.streams(payload.streams);
  if (streams) {
    db.prepare("DELETE FROM milestone_streams WHERE milestone_id = ?").run(owner);
    const insert = db.prepare(`INSERT INTO milestone_streams
      (milestone_id, key, name, kind, repository_id, epic_issue_id, epic_identifier, rank, matches)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const s of streams) insert.run(owner, s.key, s.name, s.kind, s.repositoryId, s.epicIssueId ?? null, s.epicIdentifier ?? null, s.rank, s.matches ? JSON.stringify(s.matches) : null);
  }
  const links = milestoneFields.checkpointLinks(payload.checkpointLinks);
  if (links) {
    db.prepare("DELETE FROM milestone_checkpoint_links WHERE milestone_id = ?").run(owner);
    const insert = db.prepare(`INSERT INTO milestone_checkpoint_links
      (milestone_id, criterion_id, position, criterion_text, repository_id, issue_id, identifier, added_by, added_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const l of links) insert.run(owner, l.criterionId, l.position, l.criterionText, l.repositoryId, l.issueId, l.identifier, l.addedBy, l.addedAt);
  }
}

export function milestoneReferences(db: DatabaseSync, owner: string) {
  return stmt(db, `SELECT repository_id AS repositoryId, issue_id AS issueId, identifier, stream_key AS streamKey,
    rank, added_by AS addedBy, added_at AS addedAt, note FROM milestone_refs
    WHERE milestone_id = ? ORDER BY rank, repository_id, issue_id`).all(owner) as Array<{
    repositoryId: string; issueId: string; identifier: string; streamKey: string | null;
    rank: number; addedBy: string; addedAt: string; note: string | null;
  }>;
}

export function milestoneStreams(db: DatabaseSync, owner: string) {
  const rows = stmt(db, `SELECT key, name, kind, repository_id AS repositoryId, epic_issue_id AS epicIssueId,
    epic_identifier AS epicIdentifier, rank, matches FROM milestone_streams WHERE milestone_id = ? ORDER BY rank, key`).all(owner) as Array<{
    key: string; name: string; kind: "workspace" | "epic"; repositoryId: string;
    epicIssueId: string | null; epicIdentifier: string | null; rank: number; matches: string | null;
  }>;
  return rows.map(({ matches, ...row }) => ({
    ...row, ...(matches === null ? {} : { matches: streamMatches.parse(JSON.parse(matches)) }),
  }));
}

/** Run after applying a membership, reference or stream change in the same transaction. */
export function reconcileStoredStreams(db: DatabaseSync, owner: string, change: Record<string, unknown>, previous?: unknown) {
  const streams = milestoneStreams(db, owner);
  if (!streams.length) return;
  const members = db.prepare("SELECT issue_id FROM milestone_members WHERE milestone_id = ?").all(owner).map(r => r.issue_id);
  const state = { streams, members, refs: milestoneReferences(db, owner) };
  reconcileStreams(state, change, previous);
  if (JSON.stringify(streams) !== JSON.stringify(state.streams)) writeMilestoneCoordination(db, owner, { streams: state.streams });
}

export function milestoneCheckpointLinks(db: DatabaseSync, owner: string) {
  return stmt(db, `SELECT criterion_id AS criterionId, position, criterion_text AS criterionText,
    repository_id AS repositoryId, issue_id AS issueId, identifier, added_by AS addedBy, added_at AS addedAt
    FROM milestone_checkpoint_links WHERE milestone_id = ? ORDER BY criterion_id, repository_id, issue_id`).all(owner) as Array<{
    criterionId: string; position: number; criterionText: string; repositoryId: string; issueId: string;
    identifier: string; addedBy: string; addedAt: string;
  }>;
}

export function milestoneCoordination(db: DatabaseSync, owner: string) {
  const refs = milestoneReferences(db, owner);
  const streams = milestoneStreams(db, owner);
  const checkpointLinks = milestoneCheckpointLinks(db, owner);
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
