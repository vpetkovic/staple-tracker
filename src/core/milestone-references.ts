import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../config/home.js";
import { milestoneReferences, milestoneStreams } from "./cloud/coordination.js";
import { withHub } from "./hub-read.js";
import { renumberedRanks } from "./milestones.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import type { WorkspaceStore } from "./store.js";
import { MAX_TREE_DEPTH } from "./types.js";
import { readRegistered } from "./workspace-tickets.js";

type StoredReference = ReturnType<typeof milestoneReferences>[number];
type Ticket = { id: string; identifier: string; kind: string; title: string; status: string; parent_id: string | null };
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
export function milestoneGroups(store: WorkspaceStore, owner: string, members: StreamMember[], rules = milestoneStreams(store.db, owner)) {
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

  const workspaceSizes = new Map(Array.from(groups, ([id, rows]) => [id, rows.length]));
  const named: MilestoneStream[] = rules.map(rule => ({ ...rule, workspace: null, members: [] }));
  const defaults: MilestoneStream[] = [];
  // A higher-ranked ancestor may temporarily cover an entire nested stream.
  // Keep that rule when its tickets are still here, even when none is visible.
  const applicable = new Map<string, Set<string>>();
  function include(stream: StreamRule, issueId: string) {
    const matches = applicable.get(stream.key) ?? new Set<string>();
    matches.add(issueId);
    applicable.set(stream.key, matches);
  }
  function resolve(repositoryId: string, group: StreamMember[], db: DatabaseSync | null, workspace: string | null) {
    const configured = named.filter(s => s.repositoryId === repositoryId);
    const lookup = db?.prepare("SELECT id, identifier, title, kind, status, parent_id FROM issues WHERE id = ?");
    const cache = new Map<string, Ticket | undefined>();
    function ticket(id: string) {
      if (!cache.has(id)) cache.set(id, lookup?.get(id) as Ticket | undefined);
      return cache.get(id);
    }
    const epics = configured.filter(s => s.kind === "epic");
    for (const stream of configured) {
      stream.workspace = workspace;
      if (stream.epicIssueId) stream.epicIdentifier = ticket(stream.epicIssueId)?.identifier ?? stream.epicIdentifier;
      // When offline, no ancestry lookup can safely rule out a match.
      if (!db || stream.kind === "workspace") for (const member of group) include(stream, member.issueId);
    }
    let fallback = configured.find(s => s.kind === "workspace");
    if (!fallback) {
      const prefix = group[0]!.identifier.split("-")[0]!;
      fallback = { key: `workspace:${repositoryId}`, kind: "workspace", repositoryId, name: prefix,
        epicIssueId: null, epicIdentifier: null, workspace, members: [], rank: 0 };
      defaults.push(fallback);
    }
    // Membership and references have separate ranks. Stable sort keeps home
    // members first when a reference has the same rank.
    for (const member of group.sort((a, b) => a.rank - b.rank)) {
      const ref = "repositoryId" in member ? member as MilestoneReference : null;
      if (ref && db) {
        const issue = ticket(ref.issueId);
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
      });
      if (found) groups.delete(id);
    }
  });
  for (const [id, group] of groups) resolve(id, group, null, null);
  // Keep saved rules addressable when an ancestor takes all their tickets
  // or an external reparent leaves them empty. They have no display position.
  const streams = [...defaults, ...named].filter(s => s.members.length);
  const inactiveStreams = named.filter(s => !s.members.length);
  const ranks = renumberedRanks(streams.length);
  streams.forEach((s, i) => { s.rank = ranks[i]!; });
  return { references, streams, inactiveStreams, applicable, workspaceSizes };
}
