import { milestoneCheckpointLinks } from "../cloud/coordination.js";
import { checkpointViews } from "../milestone-checkpoints.js";
import { goalCounts, isGoalMet, type GoalCriterion, type RevisionSnapshot } from "../milestone-goal.js";
import { heldMarks } from "../milestone-marks.js";
import { milestoneGroups } from "../milestone-references.js";
import type { MilestoneListRow, MilestoneView } from "../milestone-store.js";
import { readStoredRepositoryId } from "../repo-identity.js";
import type { WorkspaceStore } from "../store.js";
import type { milestoneWork, PageRelations } from "./page-relations.js";
import {
  listWords, revisionKey, sourceName, speculativeCompatibility, ticketKey, verdictOf,
  type EdgeStanding, type Standing, type StandingRequest, type Tone, type Verdict,
} from "./standing.js";

type Ticket = Parameters<PageRelations["consumers"]["get"]>[0];
type Work = ReturnType<typeof milestoneWork>;
type Ref = { repositoryId: string; issueId: string };

/** A ticket's portable identity in the index. A producer whose workspace is absent has `<repo>/<id>` as its id. */
function refOf(index: PageRelations, ticket: Ticket): Ref | null {
  const repositoryId = index.repositoryOf.get(ticket);
  if (repositoryId === undefined) return null;
  const slash = ticket.id.indexOf("/");
  return { repositoryId, issueId: slash >= 0 ? ticket.id.slice(slash + 1) : ticket.id };
}

/** Every revision any of these milestones' marks was judged against. */
export function milestoneSnapshots(store: WorkspaceStore, milestoneIds: readonly string[]): RevisionSnapshot[] {
  return milestoneIds.flatMap(id => [...heldMarks(store.db, id).values()].flatMap(mark => mark.revisions ?? []));
}

/** What standing a milestone read needs: its work's edges and checkpoints, and who uses its sources. */
export function milestoneStandingRequest(index: PageRelations, work: Work, snapshots: RevisionSnapshot[] = []): StandingRequest {
  const consumers: Ref[] = [];
  for (const [repositoryId, ids] of work) for (const issueId of ids) consumers.push({ repositoryId, issueId });
  const producers = new Map<string, { repositoryId: string; issueId: string; identifier: string }>();
  for (const ticket of [...index.consumers.keys(), ...index.producers.keys()]) {
    const ref = refOf(index, ticket);
    if (ref) producers.set(ticketKey(ref), { ...ref, identifier: ticket.identifier });
  }
  return { consumers, producers: [...producers.values()], checkpoints: consumers, snapshots };
}

export type CueKind = "behind" | "source_behind" | "may_be_behind" | "speculative" | "waits_on" | "waits_on_agreement"
  | "may_be_affected" | "holder" | "status";

/**
 * A member's one cue on a stream card (DESIGN-SPEC §4.1.2), picked by precedence: behind, a
 * source with work behind it, may be behind, speculative, waits on, may be affected, then
 * the holder or status. A speculative cue names its producer for the tooltip and the Map.
 */
export interface Cue {
  text: string;
  tone: Tone;
  kind: CueKind;
  producer?: { ref: string; workspace: string | null; source: string };
}

const OPEN = (category: string | null) => category !== "done" && category !== "cancelled";
const RUNNING = (category: string | null) => category === "active" || category === "review" || category === "gated";

/** References participate in display groups only. Keep members, counts, queue
 * positions and the milestone's progress entirely in the owner's workspace. */
export function milestonePage(store: WorkspaceStore, view: MilestoneListRow | MilestoneView, index: PageRelations, standing?: Standing) {
  const { id, acceptanceCriteria } = view.milestone;
  const own = readStoredRepositoryId(store.db) ?? "";
  const members = "members" in view ? view.members : store.milestones().streamMembers(id);
  const groups = "members" in view ? view : milestoneGroups(store, id, members, undefined, standing?.options);
  const references = groups.references ?? [];
  const streams = groups.streams ?? [];
  const links = "members" in view ? view.checkpointLinks ?? [] :
    checkpointViews(store, id, acceptanceCriteria, milestoneCheckpointLinks(store.db, id), standing?.options);
  const checkpointEdges = links.flatMap(link => link.checkpoint === null || link.unavailable ? [] :
    [{ from: link.identifier, checkpoint: link.checkpoint }]);
  const work = new Set([...members.map(m => index.ticket(own, m.issueId)),
    ...references.map(r => index.ticket(r.repositoryId, r.issueId))].filter(t => t !== undefined));
  const workKeys = new Set([...work].flatMap(t => { const ref = refOf(index, t); return ref ? [ticketKey(ref)] : []; }));
  const sources = [];
  const tracked = new Set([...work].flatMap(t => [
    ...index.uses.get(t) ?? [],
    ...(index.producers.has(t) || index.consumers.has(t) ? [t] : []),
  ]));
  for (const producer of tracked) {
    const consumers = index.consumers.get(producer) ?? [];
    const fact = index.producers.get(producer);
    const ref = refOf(index, producer);
    const standingOf = ref && standing?.producer(ticketKey(ref), workKeys);
    const edgeOf = (consumer: Ticket) => {
      const at = refOf(index, consumer);
      return at ? standingOf?.usedBy.find(row => row.issueId === at.issueId && row.type === "contract" && row.ref === consumer.identifier) : undefined;
    };
    const rows = consumers.map(c => {
      const edge = edgeOf(c);
      return { issueId: c.id, ref: c.identifier, workspace: c.workspace, title: c.title, status: c.status,
        outside: !work.has(c), verifiedAt: edge?.verifiedAt ?? null,
        ...(edge && { watches: edge.watches, narrowed: edge.narrowed, followUpRef: edge.followUpRef, verifiedVia: edge.verifiedVia,
          pin: edge.pin, state: edge.state, pill: edge.pill, compatibility: edge.compatibility, speculative: edge.speculative }) };
    });
    const count = (state: string) => rows.filter(row => "state" in row && row.state === state).length;
    sources.push({
      id: producer.workspace + "/" + producer.id, name: fact?.source?.definition.name ?? producer.title,
      producer: { issueId: producer.id, ref: producer.identifier, workspace: producer.workspace, title: producer.title },
      agreement: fact?.state ?? "unavailable", usedBy: consumers.length, incomplete: index.incomplete || !fact,
      consumers: rows,
      ...(standingOf && {
        kind: standingOf.kind, tracks: fact?.source?.definition ?? null, revision: standingOf.revision ?? undefined, revisedAt: standingOf.revisedAt,
        verdict: standingOf.verdict, state: standingOf.state, draft: standingOf.draft, draftCount: standingOf.draftCount,
        sparedCount: standingOf.sparedCount, lastFetchAt: standingOf.lastFetchAt, behindCount: count("behind"), mayBeBehindCount: count("may_be_behind"),
        outsideBehind: rows.filter(row => row.outside && "state" in row && row.state === "behind").length,
      }),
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
  const enriched = standing ? standingParts(store, view, index, standing, work, links) : null;
  const tickets = [...work].map(t => ({
    identifier: t.identifier, workspace: t.workspace, category: t.category,
    needsAgreement: index.held.has(t), waitsOn: index.waitsOn.get(t) ?? [],
    ...(enriched && { cue: enriched.cue(t) }),
  }));
  const shows = {
    workspacesLine: workspaces.length > 1, streams: lanes.length > 1, sources: sources.length > 0,
    readiness: lanes.length > 1 || sources.length > 0 || checkpointEdges.length > 0,
    checkpointsColumn: checkpointEdges.length > 0, behind: !!enriched?.behind.length,
  };
  const page = { ...view, ...(streams.length && { streams }), ...(references.length && { references }),
    coordination: { workspaces, shows, streams: lanes, sources, checkpointEdges, tickets,
      ...(enriched && { readiness: enriched.readiness(lanes), behind: enriched.behind, sparedCount: enriched.sparedCount, behindLine: enriched.behindLine, criteria: enriched.criteria }) } };
  if (enriched && "goal" in view) {
    const criteria: Array<GoalCriterion & { toReverify?: boolean }> = view.goal.criteria.map(criterion =>
      ({ ...criterion, ...enriched.criteria.find(c => c.position === criterion.position) }));
    const counts = goalCounts(criteria);
    return { ...page, goal: { ...view.goal, criteria, counts, met: isGoalMet(counts) } };
  }
  return page;
}

/** The parts of a milestone read that need standing: criteria to verify again, cues, the behind strip and the matrix. */
function standingParts(store: WorkspaceStore, view: MilestoneListRow | MilestoneView, index: PageRelations, standing: Standing,
  work: Set<Ticket>, links: ReturnType<typeof checkpointViews>) {
  const { id } = view.milestone;
  const keyOf = (t: Ticket) => { const ref = refOf(index, t); return ref ? ticketKey(ref) : null; };
  const edgesOf = (t: Ticket): EdgeStanding[] => { const ref = refOf(index, t); return ref ? standing.uses(ref) : []; };

  // Checkpoints: a met criterion lapses to To re-verify when what it was judged against moved.
  const marks = heldMarks(store.db, id);
  // An existing mark needs a fresh check after the asynchronous revision read.
  const check = "goal" in view && !marks.size ? view.goal : store.milestones().criteriaCheck(id, standing.options);
  const criteria = check.criteria.map(criterion => {
    const mark = [...marks.values()].find(value => value.criterion === criterion.text) ?? null;
    const verifiedWith = links.filter(link => link.checkpoint === criterion.position);
    const edges = verifiedWith.flatMap(link => standing.uses({ repositoryId: link.repositoryId, issueId: link.issueId }));
    const lapse = standing.lapse({ met: criterion.verdict === "met" || criterion.toReverify === true, markedAt: criterion.markedAt, revisions: mark?.revisions ?? [] }, edges);
    return {
      position: criterion.position, revisions: mark?.revisions ?? [], toReverify: lapse.toReverify,
      ...(lapse.toReverify ? { verdict: "unknown" as const, why: lapse.why } : {}),
    };
  });
  const lapsed = new Set(criteria.filter(c => c.toReverify).map(c => c.position));
  const metAt = (position: number) => check.criteria.find(c => c.position === position)?.verdict === "met" && !lapsed.has(position);
  const positionsOf = (t: Ticket) => [...new Set(links.filter(link => link.identifier === t.identifier && link.workspace === t.workspace && link.checkpoint !== null)
    .map(link => link.checkpoint!))].sort((a, b) => a - b);

  // The behind strip: one item per source revision the milestone's work is behind.
  const groups = new Map<string, EdgeStanding[]>();
  for (const t of work) for (const edge of edgesOf(t)) {
    if (edge.state !== "behind") continue;
    const key = `${edge.source.key}@${revisionKey(edge.now.revision)}`;
    const group = groups.get(key) ?? [];
    group.push(edge);
    groups.set(key, group);
  }
  const mayBeBehind = [...work].flatMap(edgesOf).filter(edge => edge.state === "may_be_behind");
  const workKeys = new Set([...work].flatMap(t => keyOf(t) ?? []));
  const behind = [...groups].map(([key, edges]) => {
    const { source, now } = edges[0]!;
    const users = standing.users(source.key);
    return {
      id: key, source: { key: source.key, name: sourceName(source), ref: source.ref.identifier, workspace: source.ticket?.workspace ?? null },
      revision: now.revision?.label ?? null, revisedAt: now.revision?.at ?? null,
      tickets: edges.map(edge => ({ ref: edge.consumer.identifier, workspace: edge.consumer.workspace, title: edge.consumer.title,
        watches: edge.watches, narrowed: edge.narrowed, status: edge.consumer.status, at: edge.baseline.label, verifiedAt: edge.verifiedAt, isDone: edge.consumer.category === "done" })),
      behindCount: edges.length, sparedCount: users.filter(edge => edge.narrowed?.spared && workKeys.has(ticketKey(edge.consumer))).length,
      outsideBehind: users.filter(edge => edge.state === "behind" && !workKeys.has(ticketKey(edge.consumer))).length,
      mayBeBehindCount: mayBeBehind.filter(edge => edge.source.key === source.key).length,
    };
  });
  const behindRefs = behind.flatMap(item => item.tickets.map(t => `${t.ref} at ${t.at}`));
  const behindLine = behindRefs.length || mayBeBehind.length
    ? [...(behindRefs.length ? [behindRefs.join(", ")] : []), ...(mayBeBehind.length ? [`${mayBeBehind.length} may be behind`] : [])].join(" · ")
    : null;

  function cue(t: Ticket): Cue {
    const edges = edgesOf(t);
    const label = (edge: EdgeStanding) => edge.baseline.label ?? edge.now.revision?.label ?? "no revision yet";
    const contractBehind = edges.find(edge => edge.type === "contract" && edge.state === "behind");
    if (contractBehind) return { kind: "behind", text: `behind · ${contractBehind.baseline.label}`, tone: "warn" };
    const ref = refOf(index, t);
    const source = ref && standing.isSource(ref) ? standing.producer(ticketKey(ref)) : null;
    if (source?.behindCount) return { kind: "source_behind", text: `source · ${source.revision ?? "no revision yet"} · ${source.behindCount} behind`, tone: "warn" };
    const maybe = edges.find(edge => edge.state === "may_be_behind");
    if (maybe) return { kind: "may_be_behind", text: `may be behind · ${label(maybe)}`, tone: "hollow" };
    const speculative = edges.find(edge => edge.speculative);
    if (speculative) {
      const rev = speculative.baseline.label ?? speculative.now.revision?.label ?? null;
      return { kind: "speculative", text: rev ? `speculative · ${rev}` : "speculative", tone: "neutral",
        producer: { ref: speculative.source.ref.identifier, workspace: speculative.source.ticket?.workspace ?? null, source: sourceName(speculative.source) } };
    }
    const waits = index.waitsOn.get(t) ?? [];
    if (OPEN(t.category) && waits.length) return { kind: "waits_on", text: `waits on ${listWords(waits)}`, tone: "neutral" };
    if (OPEN(t.category) && index.held.has(t)) return { kind: "waits_on_agreement", text: "waits on agreement", tone: "neutral" };
    if (edges.some(edge => edge.type === "may-affect" && edge.state === "behind")) return { kind: "may_be_affected", text: "may be affected", tone: "neutral" };
    if (t.holder) {
      const pinned = edges.find(edge => edge.baseline.label);
      return { kind: "holder", text: pinned ? `${t.holder} · ${pinned.baseline.label}` : t.holder, tone: "neutral" };
    }
    return { kind: "status", text: t.status, tone: "neutral" };
  }

  type Cells = Record<"execution" | "dependencies" | "compatibility" | "integration" | "verification", Verdict>;
  function cells(t: Ticket): Cells {
    const ref = refOf(index, t);
    const waits = index.waitsOn.get(t) ?? [];
    const execution = t.category === "done" ? verdictOf("Done", "good") : t.category === "cancelled" ? verdictOf("Stopped", "bad")
      : RUNNING(t.category) ? verdictOf("Running", "neutral", t.holder ?? null) : verdictOf("Not started", "neutral");
    const speculative = ref ? standing.speculative(ref) : false;
    const dependencies = !OPEN(t.category) ? verdictOf("Clear", "good")
      : t.category === "blocked" ? verdictOf("Blocked", "bad", waits.length ? `on ${listWords(waits)}` : null)
      : waits.length ? verdictOf("Waiting", "neutral", `on ${listWords(waits)}`)
      : index.held.has(t) ? verdictOf("Waiting", "neutral", "needs agreement")
      : verdictOf("Clear", "good", speculative ? "speculative" : null);
    const positions = positionsOf(t);
    const open = positions.filter(position => !metAt(position));
    const integration = !positions.length ? verdictOf("None", "neutral")
      : open.length ? verdictOf("Open", "neutral", `checkpoint ${open.join(", ")}`)
      : verdictOf("Met", "good", `checkpoint ${positions.join(", ")}`);
    let verification = ref ? standing.verification(ref) : verdictOf("Not needed", "neutral");
    if (verification.verdict !== "Re-verify" && positions.some(position => lapsed.has(position))) {
      verification = verdictOf("Re-verify", "warn", `checkpoint ${positions.filter(position => lapsed.has(position)).join(", ")}`);
    }
    const compatibility = ref ? speculativeCompatibility(standing.compatibility(ref), speculative) : verdictOf("None", "neutral");
    return { execution, dependencies, compatibility, integration, verification };
  }

  function summary(tickets: Array<{ t: Ticket; cells: Cells }>, positions: number[]): Cells {
    const n = tickets.length;
    const done = tickets.filter(({ t }) => t.category === "done").length;
    const flight = tickets.filter(({ t }) => RUNNING(t.category)).length;
    const execution = n && done === n ? verdictOf("Done", "good", `${n} of ${n} done`)
      : done || flight ? verdictOf("Running", "neutral", `${done} of ${n} done, ${flight} in flight`)
      : verdictOf("Not started", "neutral", `0 of ${n} done`);
    const blocked = tickets.filter(({ cells }) => cells.dependencies.verdict === "Blocked").length;
    const waiting = tickets.filter(({ cells }) => cells.dependencies.verdict === "Waiting");
    const on = [...new Set(waiting.flatMap(({ t }) => index.waitsOn.get(t) ?? []))];
    const dependencies = blocked ? verdictOf("Blocked", "bad", `${blocked}`)
      : waiting.length ? verdictOf("Waiting", "neutral", on.length ? `${waiting.length}, on ${listWords(on)}` : `${waiting.length}, on agreement`)
      : verdictOf("Clear", "good");
    const edges = tickets.flatMap(({ t }) => edgesOf(t));
    const behindEdges = edges.filter(edge => edge.state === "behind" || edge.state === "follow_up");
    const maybe = edges.filter(edge => edge.state === "may_be_behind");
    const current = edges.filter(edge => edge.state === "current" && edge.compatibility.verdict === "Current");
    const producers = tickets.flatMap(({ cells }) => cells.compatibility.verdict === "Source" ? [cells.compatibility.detail] : []);
    const compatibility = behindEdges.length
      ? verdictOf("Behind", "warn", behindEdges.map(edge => edge.followUpRef ? `${edge.consumer.identifier} follow-up ${edge.followUpRef}` : `${edge.consumer.identifier} at ${edge.baseline.label}`).join(", "))
      : maybe.length ? verdictOf("May be behind", "hollow", maybe.map(edge => `${edge.consumer.identifier} at ${edge.baseline.label ?? edge.now.revision?.label ?? "no release"}`).join(", "))
      : current.length ? verdictOf("Current", "good",
        [...new Set(current.map(edge => edge.compatibility.detail))].join(", ") + (current.some(edge => edge.speculative) ? ", speculative" : ""))
      : producers.length ? verdictOf("Source", "neutral", producers.join("; "))
      : verdictOf("None", "neutral");
    const met = positions.filter(metAt).length;
    const integration = !positions.length ? verdictOf("None", "neutral")
      : met === positions.length ? verdictOf("Met", "good", `${met} of ${positions.length}`)
      : verdictOf("Open", "neutral", `${met} of ${positions.length}`);
    const reverify = tickets.filter(({ cells }) => cells.verification.verdict === "Re-verify").length;
    const verified = tickets.filter(({ cells }) => cells.verification.verdict === "Verified").length;
    const needed = tickets.filter(({ cells }) => cells.verification.verdict !== "Not needed").length;
    const verification = reverify ? verdictOf("Re-verify", "warn", `${reverify}`)
      : !needed ? verdictOf("Not needed", "neutral")
      : verified === needed ? verdictOf("Verified", "good", `${verified} of ${needed}`)
      : verdictOf("Not verified", "neutral", `${verified} of ${needed}`);
    return { execution, dependencies, compatibility, integration, verification };
  }

  /** One row per stream and the All row (DESIGN-SPEC §9.8). Without named streams, one row for the workspace. */
  function readiness(lanes: Array<{ id: string; name: string; workspace: string; from: string; members: string[] }>) {
    const all = [...work].map(t => ({ t, cells: cells(t) }));
    const byName = new Map(all.map(row => [`${row.t.workspace}\n${row.t.identifier}`, row]));
    const rows = (lanes.length > 1 ? lanes : [{ id: `workspace:${store.slug}`, name: store.slug, workspace: store.slug,
      from: `workspace ${store.slug}`, members: [...work].map(t => t.identifier) }]).map(lane => {
      const tickets = lanes.length > 1
        ? lane.members.map(identifier => byName.get(`${lane.workspace}\n${identifier}`)).filter(row => row !== undefined)
        : all;
      const positions = [...new Set(tickets.flatMap(({ t }) => positionsOf(t)))];
      return { id: lane.id, name: lane.name, workspace: lane.workspace, from: lane.from, count: tickets.length,
        cells: summary(tickets, positions),
        tickets: tickets.map(({ t, cells }) => ({ identifier: t.identifier, workspace: t.workspace, title: t.title, cells })) };
    });
    const n = all.length;
    const done = all.filter(({ t }) => t.category === "done").length;
    const waiting = all.filter(({ cells }) => cells.dependencies.verdict === "Waiting" || cells.dependencies.verdict === "Blocked").length;
    const allEdges = all.flatMap(({ t }) => edgesOf(t));
    const behindCount = new Set(allEdges.filter(edge => edge.state === "behind" || edge.state === "follow_up").map(edge => ticketKey(edge.consumer))).size;
    const maybeCount = new Set(allEdges.filter(edge => edge.state === "may_be_behind").map(edge => ticketKey(edge.consumer))).size;
    const total = check.criteria.length;
    const met = check.criteria.filter(c => metAt(c.position)).length;
    const reverify = all.filter(({ cells }) => cells.verification.verdict === "Re-verify").length;
    const verified = all.filter(({ cells }) => cells.verification.verdict === "Verified").length;
    const needed = all.filter(({ cells }) => cells.verification.verdict !== "Not needed").length;
    const parts = [...(behindCount ? [`${behindCount} behind`] : []), ...(maybeCount ? [`${maybeCount} may be behind`] : [])];
    return {
      rows,
      all: { count: n, cells: {
        execution: verdictOf(`${done} of ${n}`, done === n && n > 0 ? "good" : "neutral", `${n ? Math.round((done / n) * 100) : 0}%`),
        dependencies: waiting ? verdictOf(`${waiting} waiting`, "neutral") : verdictOf("Clear", "good"),
        compatibility: parts.length ? verdictOf(parts[0]!, behindCount ? "warn" : "hollow", parts[1] ?? null)
          : allEdges.length ? verdictOf("Current", "good", allEdges.some(edge => edge.speculative) ? "speculative" : null) : verdictOf("None", "neutral"),
        integration: total ? verdictOf(`${met} of ${total} met`, met === total ? "good" : "neutral") : verdictOf("None", "neutral"),
        verification: reverify ? verdictOf(`${reverify} to re-verify`, "warn")
          : !needed ? verdictOf("Not needed", "neutral")
          : verifiedOf(verified, needed),
      } },
    };
  }

  const sparedCount = [...work].filter(ticket => edgesOf(ticket).some(edge => edge.narrowed?.spared)).length;
  return { cue, readiness, behind, behindLine, criteria, sparedCount };
}

const verifiedOf = (verified: number, needed: number) => verified === needed
  ? verdictOf("Verified", "good", `${verified} of ${needed}`) : verdictOf("Not verified", "neutral", `${verified} of ${needed}`);
