import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { stapleHome } from "../config/home.js";
import { milestoneCheckpointLinks } from "./cloud/coordination.js";
import { stmt } from "./db.js";
import { withHub, type PeerReaders } from "./hub-read.js";
import { ticketPrefix } from "./ids.js";
import type { TicketCitation } from "./milestone-goal.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError, type Issue } from "./types.js";
import { visibleSql } from "./visibility.js";
import { foreignTicket, readRegistered } from "./workspace-tickets.js";

type Link = ReturnType<typeof milestoneCheckpointLinks>[number];
const text = z.string().trim().min(1);
const target = z.union([text, z.number().int().positive()]);
const edit = z.object({
  action: z.enum(["add", "rm", "relink"]), checkpoint: target, ticket: text,
  repositoryId: text.optional(), expectedIssueId: text.optional(), from: text.optional(), baseRevision: z.number().int().nonnegative().optional(),
}).strict();

export function checkpointEdit(value: unknown) {
  const parsed = edit.safeParse(value);
  if (!parsed.success || (parsed.data.action === "relink") !== !!parsed.data.from || (parsed.data.action === "add" && parsed.data.repositoryId)) {
    throw new StapleError("validation", "Choose add, rm or relink, a checkpoint and a ticket. Supply the previous checkpoint ID only for relink.");
  }
  return parsed.data;
}

// Criteria are a list of strings on older devices. Derive the same identity
// before any device writes a link, without writing on reads. Rewording deliberately
// invalidates the old identity. Equal strings are distinguished by occurrence.
export function checkpointIds(owner: string, criteria: readonly string[]) {
  const seen = new Map<string, number>();
  return criteria.map(words => {
    const ordinal = (seen.get(words) ?? 0) + 1;
    seen.set(words, ordinal);
    return "cp-" + createHash("sha256").update(JSON.stringify([owner, words, ordinal])).digest("hex");
  });
}

export function checkpointPlacement(row: Link, words: readonly string[], ids: string[]) {
  const index = ids.indexOf(row.criterionId);
  if (index >= 0 && words[index] === row.criterionText) return index + 1;
  // A removed occurrence must not attach itself to a remaining duplicate.
  if (/^cp-[a-f0-9]{64}$/.test(row.criterionId)) return null;
  const candidates = words.flatMap((word, i) => word === row.criterionText ? [i + 1] : []);
  return candidates.length === 1 ? candidates[0]! : candidates.includes(row.position) ? row.position : null;
}

export function checkpointTicket(store: WorkspaceStore, ref: string, change: "link" | "checkpoint" = "link") {
  const prefix = ticketPrefix(ref);
  if (prefix && prefix !== store.prefix) return foreignTicket(prefix, ref, change);
  const repositoryId = readStoredRepositoryId(store.db);
  if (!repositoryId) throw new StapleError("validation", "Run staple init to give this workspace a repository identity.");
  const issue = store.writeTarget(ref);
  return { repositoryId, issueId: issue.id, identifier: issue.identifier, kind: issue.kind };
}

type FactRequest = { ticket: TicketCitation; since?: string };
type Fact = { workspace: string | null; identifier: string; title: string | null; status: string | null; done: boolean; lapsed: boolean; unavailable: string | null };

/** Read the tickets and their status categories in their own verified workspace, and when one that is
 * not done last left done, in a statement each. Never fall back to a saved number when another ticket
 * may have taken it. */
function readFacts(db: DatabaseSync, workspace: string, requests: readonly FactRequest[]): Fact[] {
  const ids = (from: readonly FactRequest[]) => JSON.stringify([...new Set(from.map(({ ticket }) => ticket.issueId))]);
  const rows = new Map((stmt(db, `SELECT i.id, i.identifier, i.title, i.status, s.category FROM issues i
    LEFT JOIN workspace_statuses s ON s.id = i.status WHERE i.id IN (SELECT value FROM json_each(?)) AND ${visibleSql(db, "i")}`).all(ids(requests)) as
    Array<{ id: string; identifier: string; title: string; status: string; category: string }>).map(row => [row.id, row]));
  const open = requests.filter(({ ticket, since }) => since && rows.has(ticket.issueId) && rows.get(ticket.issueId)!.category !== "done");
  const left = new Map(open.length === 0 ? [] : (stmt(db, `SELECT e.issue_id AS id, MAX(e.created_at) AS at FROM events e
    JOIN workspace_statuses s ON s.id = json_extract(e.payload, '$.from')
    WHERE e.issue_id IN (SELECT value FROM json_each(?)) AND e.kind = 'status_changed' AND s.category = 'done' GROUP BY e.issue_id`)
    .all(ids(open)) as Array<{ id: string; at: string }>).map(({ id, at }) => [id, at]));
  return requests.map(({ ticket, since }) => {
    const row = rows.get(ticket.issueId);
    const done = row?.category === "done";
    return { workspace, identifier: row?.identifier ?? ticket.identifier, title: row?.title ?? null, status: row?.status ?? null,
      done, lapsed: !!since && !done && (!row || (left.get(ticket.issueId) ?? "") > since), unavailable: row ? null : "Ticket not found" };
  });
}

/** Resolve a list on one connection per workspace. The same ticket can be
 * cited by different marks, each with its own time to check for a lapse. */
export function checkpointFacts(store: WorkspaceStore, requests: FactRequest[], readers?: PeerReaders) {
  const facts = new Map<TicketCitation, Fact>();
  const groups = new Map<string, FactRequest[]>();
  const local = requests.length ? readStoredRepositoryId(store.db) : null;
  const own = requests.filter(({ ticket }) => ticket.repositoryId === local);
  if (own.length) readFacts(store.db, store.slug, own).forEach((fact, index) => facts.set(own[index]!.ticket, fact));
  for (const request of requests) {
    const { repositoryId } = request.ticket;
    if (repositoryId !== local) groups.set(repositoryId, [...groups.get(repositoryId) ?? [], request]);
  }
  if (groups.size) withHub(stapleHome(), undefined, hub => {
    for (const [id, group] of groups) {
      const rows = readRegistered(hub, "repository_id", id, (db, row) =>
        readFacts(db, row.slug, group), readers);
      rows?.forEach((fact, index) => facts.set(group[index]!.ticket, fact));
    }
  }, readers?.borrowedHub);
  return (ticket: TicketCitation) => facts.get(ticket) ?? {
    workspace: null, identifier: ticket.identifier, title: null, status: null, done: false, lapsed: false, unavailable: "Not on this computer",
  };
}

export function checkpointViews(store: WorkspaceStore, owner: string, words: string[], links: Link[], readers?: PeerReaders) {
  const ids = checkpointIds(owner, words);
  const factOf = checkpointFacts(store, links.map(ticket => ({ ticket })), readers);
  return links.map(link => {
    const checkpoint = checkpointPlacement(link, words, ids);
    const { lapsed, ...fact } = factOf(link);
    return { ...link, ...fact, checkpoint, problem: checkpoint === null ? "Checkpoint changed, relink" : null };
  });
}

/** A saved UUID still identifies an offline ticket. Resolve numbers only for explicit number input. */
export function savedCheckpointTicket(store: WorkspaceStore, candidates: Link[], ticket: string, repositoryId?: string) {
  const matches = candidates.filter(row => row.issueId === ticket && (!repositoryId || repositoryId === row.repositoryId));
  if (!matches.length && !repositoryId && (/^\d+$/.test(ticket) || ticketPrefix(ticket))) {
    const current = checkpointTicket(store, ticket, "checkpoint");
    matches.push(...candidates.filter(row => row.issueId === current.issueId && row.repositoryId === current.repositoryId));
  }
  if (matches.length > 1) throw new StapleError("conflict", "Several workspaces match. Supply the repository ID and saved issue ID.");
  const prior = matches[0];
  if (!prior) throw new StapleError("not_found", "No matching checkpoint link. Use the saved issue ID when the workspace is offline.");
  return prior;
}

export function editedCheckpoints(store: WorkspaceStore, owner: Issue, request: ReturnType<typeof checkpointEdit>, actor: string, at: string) {
  const rows = milestoneCheckpointLinks(store.db, owner.id);
  const words = owner.acceptanceCriteria ?? [];
  const ids = checkpointIds(owner.id, words);
  const { action, checkpoint, ticket, repositoryId } = request;
  const position = typeof checkpoint === "number" ? checkpoint : ids.indexOf(checkpoint) + 1;
  const criterionId = ids[position - 1];
  const assigned = (row: Link) => checkpointPlacement(row, words, ids);
  if (!criterionId && !(action === "rm" && typeof checkpoint === "string")) {
    throw new StapleError("validation", "Checkpoint changed, relink. Choose a current checkpoint.");
  }
  let retained = rows;
  let target: TicketCitation;
  if (action !== "add") {
    const candidates = rows.filter(row => action === "relink" ? row.criterionId === request.from
      : row.criterionId === checkpoint || assigned(row) === position);
    const prior = savedCheckpointTicket(store, candidates, ticket, repositoryId);
    retained = rows.filter(row => row !== prior);
    if (action === "rm") return retained;
    if (assigned(prior) !== null) throw new StapleError("validation", "Only a changed checkpoint needs relinking.");
    target = prior;
  } else {
    const issue = checkpointTicket(store, ticket);
    if (request.expectedIssueId && issue.issueId !== request.expectedIssueId) {
      throw new StapleError("revision_conflict", "The ticket changed. Choose it again.");
    }
    if (issue.kind === "idea" || issue.kind === "milestone") throw new StapleError("validation", "Choose a ticket to verify with this checkpoint.");
    target = issue;
  }
  const { issueId, identifier } = target;
  if (retained.some(row => assigned(row) === position && row.repositoryId === target.repositoryId && row.issueId === issueId)) {
    return action === "add" ? null : retained;
  }
  return [...retained, { criterionId: criterionId!, criterionText: words[position - 1]!, position, repositoryId: target.repositoryId,
    issueId, identifier, addedBy: actor, addedAt: at }];
}
