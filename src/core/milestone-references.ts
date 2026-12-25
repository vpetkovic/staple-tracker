import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../config/home.js";
import { milestoneReferences, milestoneStreams } from "./cloud/coordination.js";
import { stmt } from "./db.js";
import { withHub, type PeerReaders } from "./hub-read.js";
import { renumberedRanks } from "./milestones.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import type { WorkspaceStore } from "./store.js";
import { MAX_TREE_DEPTH } from "./types.js";
import { voidedSql } from "./visibility.js";
import { readRegistered } from "./workspace-tickets.js";

type StoredReference = ReturnType<typeof milestoneReferences>[number];
type Ticket = { id: string; identifier: string; kind: string; title: string; status: string; parent_id: string | null; hidden?: number };
export interface MilestoneReference extends StoredReference {
  workspace: string | null;
  title: string | null;
  kind: string | null;
  status: string | null;
  unavailable: "Not on this computer" | "Ticket not found" | null;
}

export type StreamRule = ReturnType<typeof milestoneStreams>[number];
export interface MilestoneStream extends StreamRule {
  workspace: string | null;
  members: string[];
}
export type StreamMember = { issueId: string; identifier: string; rank: number };

/** Ownership stays with members and refs. Resolve display names and epic ancestry
 * on the same read-only connection, once per workspace, using only portable IDs. */
export function milestoneGroups(store: WorkspaceStore, owner: string, members: StreamMember[], rules = milestoneStreams(store.db, owner), readers?: PeerReaders) {
  const references: MilestoneReference[] = milestoneReferences(store.db, owner).map(ref => ({
    ...ref, workspace: null, title: null, kind: null, status: null, unavailable: "Not on this computer",
  }));
  const local = readStoredRepositoryId(store.db);
  const groups = new Map<string, StreamMember[]>();
  if (local && members.length && (rules.length || references.length || store.labFlagState("coordination").effective)) {
    groups.set(local, [...members]);
  }
  for (const ref of references) {
    const group = groups.get(ref.repositoryId) ?? [];
    group.push(ref);
    groups.set(ref.repositoryId, group);
  }

  // Reserve positions before opening any database. An offline clone must
  // occupy the same slot as it would on a device with every workspace.
  const repositories = [...groups.keys()].filter(id => id !== local);
  if (local && groups.has(local)) repositories.unshift(local);
  const reserved = new Set(rules.map(rule => rule.rank));
  const configured = new Set(rules.filter(rule => rule.kind === "workspace").map(rule => rule.repositoryId));
  const ranks = renumberedRanks(repositories.length + rules.length).filter(rank => !reserved.has(rank));
  const positions = new Map(repositories.filter(id => !configured.has(id)).map((id, i) => [id, ranks[i]!]));
  for (const rule of rules) if (!groups.has(rule.repositoryId)) groups.set(rule.repositoryId, []);
  const named: MilestoneStream[] = rules.map(({ matches, ...rule }) => ({ ...rule, workspace: null, members: [] }));
  const defaults: MilestoneStream[] = [];
  // A higher-ranked ancestor may temporarily cover an entire nested stream.
  // Keep that rule when its tickets are still here, even when none is visible.
  const applicable = new Map<string, Set<string>>();
  const voided = new Set<MilestoneReference>();
  function include(stream: StreamRule, issueId: string) {
    const matches = applicable.get(stream.key) ?? new Set<string>();
    matches.add(issueId);
    applicable.set(stream.key, matches);
  }
  function resolve(repositoryId: string, group: StreamMember[], db: DatabaseSync | null, workspace: string | null) {
    const configured = named.filter(s => s.repositoryId === repositoryId);
    const epics = configured.filter(s => s.kind === "epic");
    const cache = new Map<string, Ticket | undefined>();
    if (db) {
      const ids = group.filter((m, i) => i === 0 || epics.length || "repositoryId" in m).map(m => m.issueId);
      for (const stream of epics) if (stream.epicIssueId) ids.push(stream.epicIssueId);
      const rows = stmt(db, `SELECT id, identifier, title, kind, status, parent_id, ${voidedSql(db)} AS hidden FROM issues
        WHERE id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids)) as Ticket[];
      for (const id of ids) cache.set(id, undefined);
      for (const row of rows) cache.set(row.id, row);
    }
    function ticket(id: string) {
      // Only ancestors outside the membership need a separate lookup: every reference, voided or not, was read above.
      if (db && !cache.has(id)) cache.set(id, stmt(db, "SELECT id, identifier, title, kind, status, parent_id FROM issues WHERE id = ?").get(id) as Ticket | undefined);
      return cache.get(id);
    }
    for (const stream of configured) {
      stream.workspace = workspace;
      if (stream.epicIssueId) stream.epicIdentifier = ticket(stream.epicIssueId)?.identifier ?? stream.epicIdentifier;
      if (stream.kind === "workspace") for (const member of group) include(stream, member.issueId);
    }
    if (!group.length) return;
    let fallback = configured.find(s => s.kind === "workspace");
    if (!fallback) {
      const first = group[0]!;
      const prefix = (ticket(first.issueId)?.identifier ?? first.identifier).split("-")[0]!;
      fallback = { key: `workspace:${repositoryId}`, kind: "workspace", repositoryId, name: prefix,
        epicIssueId: null, epicIdentifier: null, workspace, members: [], rank: positions.get(repositoryId)! };
      defaults.push(fallback);
    }
    // Each collection is already ranked. Preserve home order first, then
    // reference order: their independent numeric ranks are not comparable.
    for (const member of group) {
      const ref = "repositoryId" in member ? member as MilestoneReference : null;
      if (ref && db) {
        const issue = ticket(ref.issueId);
        // Voided in its own workspace, which could not take it out of this one: no part of the milestone.
        if (issue?.hidden === 1) {
          voided.add(ref);
          continue;
        }
        ref.workspace = workspace;
        ref.unavailable = issue ? null : "Ticket not found";
        if (issue) {
          ref.identifier = issue.identifier;
          ref.title = issue.title;
          ref.kind = issue.kind;
          ref.status = issue.status;
        }
      }
      let selected: MilestoneStream | undefined;
      if (epics.length && db) {
        const ancestors = new Set<string>();
        let id: string | null = member.issueId;
        while (id && ancestors.size <= MAX_TREE_DEPTH && !ancestors.has(id)) {
          ancestors.add(id);
          id = ticket(id)?.parent_id ?? null;
        }
        for (const stream of epics) {
          if (!stream.epicIssueId || !ancestors.has(stream.epicIssueId) || ticket(stream.epicIssueId)?.kind !== "epic") continue;
          include(stream, member.issueId);
          selected ??= stream;
        }
      } else if (!db && ref) {
        selected = epics.find(s => s.epicIssueId === ref.issueId || s.key === ref.streamKey);
      }
      selected ??= fallback;
      selected.members.push(member.identifier);
      if (ref) ref.streamKey = selected.key;
    }
  }

  const own = local && groups.get(local);
  if (local && own) {
    resolve(local, own, store.db, store.slug);
    groups.delete(local);
  }
  if (groups.size) withHub(stapleHome(), undefined, hub => {
    for (const [id, group] of groups) {
      const found = readRegistered(hub, "repository_id", id, (db, row) => {
        resolve(id, group, db, row.slug);
        return true;
      }, readers);
      if (found) groups.delete(id);
    }
  }, readers?.borrowedHub);
  for (const [id, group] of groups) resolve(id, group, null, null);
  // Keep saved rules addressable when an ancestor takes all their tickets
  // or an external reparent leaves them empty. They have no display position.
  const names = new Set(named.map(row => row.name));
  for (const row of defaults.sort((a, b) => a.rank - b.rank)) {
    const prefix = row.name;
    for (let n = 2; names.has(row.name); n++) row.name = `${prefix} (${n})`;
    names.add(row.name);
  }
  const ordered = [...named, ...defaults.filter(s => s.members.length)].sort((a, b) => a.rank - b.rank);
  const streams = ordered.filter(s => s.members.length);
  const inactiveStreams = named.filter(s => !s.members.length);
  // Keep even older definitions with tied ranks in a stable display order.
  let previous = 0;
  for (const stream of ordered) {
    stream.rank = Math.max(previous + 1, stream.rank);
    previous = stream.rank;
  }
  return { references: references.filter(ref => !voided.has(ref)), streams, inactiveStreams, applicable, ordered };
}

/** Retain portable matches for offline cleanup. The display still follows
 * live ancestry. Losing a parent alone is not a removal from the milestone. */
export function withStreamMatches(store: WorkspaceStore, owner: string, members: StreamMember[], rules: StreamRule[]) {
  const { applicable, references } = milestoneGroups(store, owner, members, rules);
  const local = readStoredRepositoryId(store.db);
  const derived = new Set(store.db.prepare("SELECT issue_id FROM plan_members WHERE milestone_id = ?")
    .all(owner).map(row => row.issue_id));
  return rules.map(rule => {
    const ids = applicable.get(rule.key);
    if (!ids?.size) return rule;
    const home = rule.repositoryId === local ? members.filter(m => ids.has(m.issueId)).map(m => m.issueId) : [];
    // Plan-derived work is rebuilt after sync and absent from the wire
    // membership list. Its absence cannot prove a last-ticket removal.
    if (home.some(id => derived.has(id))) {
      const { matches, ...definition } = rule;
      return definition;
    }
    const remote = references.filter(r => r.repositoryId === rule.repositoryId && ids.has(r.issueId)).map(r => r.issueId);
    return { ...rule, matches: {
      members: [...new Set([...home, ...rule.matches?.members ?? []])].sort(),
      refs: [...new Set([...remote, ...rule.matches?.refs ?? []])].sort(),
    } };
  });
}
