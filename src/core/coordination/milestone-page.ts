import { milestoneCheckpointLinks } from "../cloud/coordination.js";
import { checkpointViews } from "../milestone-checkpoints.js";
import { milestoneGroups } from "../milestone-references.js";
import type { MilestoneListRow, MilestoneView } from "../milestone-store.js";
import { readStoredRepositoryId } from "../repo-identity.js";
import type { WorkspaceStore } from "../store.js";
import type { PageRelations } from "./page-relations.js";

/** References participate in display groups only. Keep members, counts, queue
 * positions and the milestone's progress entirely in the owner's workspace. */
export function milestonePage(store: WorkspaceStore, view: MilestoneListRow | MilestoneView, index: PageRelations) {
  const { id, acceptanceCriteria } = view.milestone;
  const own = readStoredRepositoryId(store.db) ?? "";
  const members = "members" in view ? view.members : store.milestones().streamMembers(id);
  const groups = "members" in view ? view : milestoneGroups(store, id, members);
  const references = groups.references ?? [];
  const streams = groups.streams ?? [];
  const links = "members" in view ? view.checkpointLinks ?? [] :
    checkpointViews(store, id, acceptanceCriteria, milestoneCheckpointLinks(store.db, id));
  const checkpointEdges = links.flatMap(link => link.checkpoint === null || link.unavailable ? [] :
    [{ from: link.identifier, checkpoint: link.checkpoint }]);
  const work = new Set([...members.map(m => index.ticket(own, m.issueId)),
    ...references.map(r => index.ticket(r.repositoryId, r.issueId))].filter(t => t !== undefined));
  const sources = [];
  const tracked = new Set([...work].flatMap(t => [
    ...index.uses.get(t) ?? [],
    ...(index.producers.has(t) || index.consumers.has(t) ? [t] : []),
  ]));
  for (const producer of tracked) {
    const consumers = index.consumers.get(producer) ?? [];
    const fact = index.producers.get(producer);
    sources.push({
      id: producer.workspace + "/" + producer.id, name: fact?.source?.definition.name ?? producer.title,
      producer: { issueId: producer.id, ref: producer.identifier, workspace: producer.workspace, title: producer.title },
      agreement: fact?.state ?? "unavailable", usedBy: consumers.length, incomplete: index.incomplete || !fact,
      consumers: consumers.map(c => ({ issueId: c.id, ref: c.identifier, workspace: c.workspace, title: c.title, status: c.status,
        outside: !work.has(c), verifiedAt: null })),
    });
  }
  if (!references.length && streams.length < 2 && !links.length && !sources.length) return view;
  const workspaces = [...new Set([store.slug, ...references.flatMap(r => r.workspace ? [r.workspace] : [])])];
  const lanes = streams.map(stream => ({
    id: stream.key, name: stream.name, workspace: stream.workspace ?? "",
    from: !stream.workspace ? "Not on this computer" : stream.kind === "epic" ?
      "epic " + stream.epicIdentifier + " in " + stream.workspace : "workspace " + stream.workspace,
    members: stream.members,
  }));
  const tickets = [...work].map(t => ({
    identifier: t.identifier, workspace: t.workspace, category: t.category,
    needsAgreement: index.held.has(t), waitsOn: index.waitsOn.get(t) ?? [],
  }));
  const shows = {
    workspacesLine: workspaces.length > 1, streams: lanes.length > 1, sources: sources.length > 0,
    readiness: lanes.length > 1 || sources.length > 0 || checkpointEdges.length > 0,
    checkpointsColumn: checkpointEdges.length > 0, behind: false,
  };
  return { ...view, ...(streams.length && { streams }), ...(references.length && { references }),
    coordination: { workspaces, shows, streams: lanes, sources, checkpointEdges, tickets } };
}
