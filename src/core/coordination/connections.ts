import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../../config/home.js";
import { milestoneCheckpointLinks, readTypedEdges } from "../cloud/coordination.js";
import { withHub } from "../hub-read.js";
import { checkpointIds, checkpointPlacement } from "../milestone-checkpoints.js";
import { readStoredRepositoryId } from "../repo-identity.js";
import { producerFact } from "../sources.js";
import type { WorkspaceStore } from "../store.js";
import { visibleSql, voidedSql } from "../visibility.js";
import { readRegistered } from "../workspace-tickets.js";
import type { RelationChoice } from "./relation-questions.js";

type TicketLink = {
  type: Exclude<RelationChoice, "verified-with">;
  workspace: string | null;
  identifier: string;
  issueId: string;
  relationId?: string;
  title: string | null;
  status: string | null;
  source?: string;
  watches?: string;
  agreement?: NonNullable<ReturnType<typeof producerFact>>["state"];
};
type Checkpoint = {
  workspace: string; milestone: string; milestoneId: string; repositoryId: string; revision: number; title: string; criterionId: string; position: number;
  text: string; linked: boolean; selectable: boolean;
  state: "met" | "reverify" | "unmet" | "changed";
};

/** A one-hop read for Connections. Read the reverse direction only here, never on pickup.
 * Only served milestone workspaces can offer checkpoint writes. */
export function ticketConnections(store: WorkspaceStore, ref: string, peers: readonly { store: WorkspaceStore; dbPath: string }[]) {
  const issue = store.getIssue(ref);
  const own = readStoredRepositoryId(store.db);
  const home = store.milestones().effectiveMilestone(issue.id);
  const incoming: TicketLink[] = [];
  const outgoing: TicketLink[] = [];
  const checkpoints: Checkpoint[] = [];
  const byPath = new Map(peers.map(peer => [peer.dbPath, peer.store.db]));
  const byDb = new Map(peers.map(peer => [peer.store.db, peer.store]));
  const edges = readTypedEdges(store.db, issue.id);
  const missing = new Set(edges);
  const blockers = store.db.prepare(`SELECT 'blocks' AS type, i.id AS issueId, i.identifier, i.title, i.status
    FROM relations r JOIN issues i ON r.blocker_id=i.id WHERE r.blocked_id=? AND r.type='blocks' AND ${visibleSql(store.db, "i")}`)
    .all(issue.id) as Omit<TicketLink, "workspace">[];
  for (const row of blockers) incoming.push({ workspace: store.slug, ...row });

  function collect(db: DatabaseSync, workspace: string, repository?: string) {
    for (const edge of edges) {
      if (edge.repositoryId !== repository) continue;
      const row = db.prepare(`SELECT identifier, title, status, ${voidedSql(db)} AS hidden FROM issues WHERE id=?`).get(edge.issueId) as
        { identifier: string; title: string; status: string; hidden: number } | undefined;
      if (!row) continue;
      missing.delete(edge);
      // Voided where it lives: found, and not to be named, so it is no "missing" one either.
      const { hidden, ...ticket } = row;
      if (hidden) continue;
      const fact = edge.type === "contract" ? producerFact(db, edge.issueId) : null;
      const def = fact?.source?.definition;
      const watches = def?.kind === "paths" ? def.paths.join(", ") : def?.kind === "tags" ? def.pattern :
        def?.kind === "outcome" ? "Ticket outcome" : def?.kind === "manual" ? "Manual" : undefined;
      incoming.push({ type: edge.type, relationId: edge.id, workspace, issueId: edge.issueId, ...ticket,
        ...(fact && { source: def?.name, watches, agreement: fact.state }) });
    }
    const reverse = repository
      ? "foreign_relations r JOIN issues i ON r.local_issue_id=i.id WHERE r.other_issue_id=? AND r.other_repository_id=?"
      : "relations r JOIN issues i ON r.blocked_id=i.id WHERE r.blocker_id=? AND r.type IN ('blocks','contract','may-affect')";
    const rows = db.prepare("SELECT r.type, i.id AS issueId, i.identifier, i.title, i.status FROM " + reverse +
      " AND " + visibleSql(db, "i") + " ORDER BY i.identifier").all(issue.id, ...(repository ? [own] : [])) as Omit<TicketLink, "workspace">[];
    for (const row of rows) outgoing.push({ workspace, ...row });

    const owner = byDb.get(db);
    if (!own || !owner || issue.kind === "milestone" || issue.kind === "idea") return;
    const milestones = db.prepare(`SELECT milestone_id AS id FROM milestone_refs WHERE repository_id=? AND issue_id=?
      UNION SELECT milestone_id FROM milestone_checkpoint_links WHERE repository_id=? AND issue_id=?`).all(own, issue.id, own, issue.id);
    const ids = new Set(milestones.map(row => String(row.id)));
    if (owner === store && home) ids.add(home.id);
    for (const id of ids) {
      const goal = owner.getIssue(id);
      const words = goal.acceptanceCriteria ?? [];
      const keys = checkpointIds(id, words);
      const links = milestoneCheckpointLinks(db, id).filter(row => row.repositoryId === own && row.issueId === issue.id);
      const member = (owner === store && home?.id === id) || !!db.prepare(
        "SELECT 1 FROM milestone_refs WHERE milestone_id=? AND repository_id=? AND issue_id=?").get(id, own, issue.id);
      const selectable = member && owner.labFlagState("coordination").effective;
      const revision = db.prepare("SELECT members_revision FROM milestone_meta WHERE issue_id=?").get(id)?.members_revision;
      const target = { workspace, milestone: goal.identifier, milestoneId: id, title: goal.title,
        repositoryId: own, revision: Number(revision ?? 0) };
      const linked = new Set<number>();
      for (const link of links) {
        const position = checkpointPlacement(link, words, keys);
        if (position) linked.add(position);
        else checkpoints.push({ ...target, criterionId: link.criterionId, text: link.criterionText,
          position: link.position, linked: true, selectable: false, state: "changed" });
      }
      for (const item of owner.milestones().criteriaCheck(id).criteria) {
        if (!selectable && !linked.has(item.position)) continue;
        checkpoints.push({ ...target, criterionId: keys[item.position - 1]!, position: item.position,
          text: item.text, linked: linked.has(item.position), selectable,
          state: item.verdict === "met" ? "met" : item.marked === "met" ? "reverify" : "unmet" });
      }
    }
  }
  collect(store.db, store.slug);
  if (own) withHub(stapleHome(), undefined, hub => {
    const ids = hub.prepare("SELECT DISTINCT repository_id AS id FROM workspaces WHERE repository_id <> ? ORDER BY id").all(own);
    for (const row of ids) {
      readRegistered(hub, "repository_id", String(row.id), (db, ws) => {
        collect(db, ws.slug, ws.repositoryId);
        return true;
      }, { openByPath: byPath });
    }
  });
  for (const edge of missing) {
    incoming.push({ type: edge.type, relationId: edge.id, workspace: null, identifier: edge.identifier ?? edge.issueId,
      issueId: edge.issueId, title: null, status: null });
  }
  return { incoming, outgoing, checkpoints };
}
