/**
 * Coordination gate blocks a flow can compose (DESIGN-SPEC §4.10): each one asks a question of
 * a ticket, or of every ticket a milestone holds, and answers passed or not with what blocks it.
 *
 *  - `sources-current`: nothing is Behind its source. A draft (May be behind) and a source not
 *    tracked on this computer do not block. A follow-up filed for a move counts as not current
 *    until the follow-up is done.
 *  - `verified-current`: every tracked source is verified, or answered Not affected, at the
 *    revision it is at now. A source not tracked here is skipped, with a note.
 *  - `checkpoints-met`: every checkpoint the ticket is Verified with (every criterion, for a
 *    milestone) is met and not To re-verify.
 *
 * `evaluateCoordinationFlowGate(s)` read git revisions as this process last loaded them, so they
 * never wait on git; `checkCoordinationFlowGates` loads them first.
 */
import { milestoneCheckpointLinks, milestoneReferences } from "../cloud/coordination.js";
import { checkpointFacts } from "../milestone-checkpoints.js";
import { heldMarks } from "../milestone-marks.js";
import { readStoredRepositoryId } from "../repo-identity.js";
import { MILESTONE_KIND } from "../milestones.js";
import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";
import {
  baselineOf, gatherStanding, loadRevisions, revisionLabel, sourceName, standingFromMemory, ticketKey,
  type EdgeStanding, type Standing, type StandingOptions, type StandingRequest,
} from "./standing.js";

export const COORDINATION_FLOW_GATE_BLOCKS = ["sources-current", "verified-current", "checkpoints-met"] as const;
export type CoordinationFlowGateBlock = (typeof COORDINATION_FLOW_GATE_BLOCKS)[number];

/** One thing a gate block is waiting on. */
export interface FlowGateBlocker {
  /** The ticket, or the milestone for one of its criteria. */
  ref: string;
  workspace: string | null;
  /** The source's name, for a source block. */
  source?: string;
  /** The checkpoint position, for `checkpoints-met`. */
  position?: number;
  /** What the block reads there: `Behind`, `Follow-up open`, `Not verified`, `Open`, `To re-verify`. */
  state: string;
  detail: string | null;
}

export interface FlowGateResult {
  block: CoordinationFlowGateBlock;
  passed: boolean;
  reason: string;
  blocking: FlowGateBlocker[];
  /** What was not checked and why: a source not tracked here, a revision not read yet. */
  notes: string[];
}

type Ticket = { repositoryId: string; issueId: string };
type Subject = { kind: "ticket"; ref: string; ticket: Ticket } | { kind: "milestone"; ref: string; id: string; tickets: Ticket[] };

function subjectOf(store: WorkspaceStore, ref: string): Subject {
  const issue = store.getIssue(ref);
  const own = readStoredRepositoryId(store.db);
  if (!own) throw new StapleError("validation", "Run staple init to give this workspace a repository identity.");
  if (issue.kind === "idea") throw new StapleError("validation", "A gate checks a ticket or a milestone, not an idea.");
  if (issue.kind !== MILESTONE_KIND) return { kind: "ticket", ref: issue.identifier, ticket: { repositoryId: own, issueId: issue.id } };
  const members = (store.stmt("SELECT issue_id AS issueId FROM milestone_members WHERE milestone_id = ?").all(issue.id) as Array<{ issueId: string }>)
    .map(({ issueId }) => ({ repositoryId: own, issueId }));
  const references = milestoneReferences(store.db, issue.id).map(({ repositoryId, issueId }) => ({ repositoryId, issueId }));
  return { kind: "milestone", ref: issue.identifier, id: issue.id, tickets: unique([...members, ...references]) };
}

function unique(tickets: Ticket[]): Ticket[] {
  const seen = new Set<string>();
  return tickets.filter(ticket => !seen.has(ticketKey(ticket)) && !!seen.add(ticketKey(ticket)));
}

/** What the blocks read: the tickets' edges and checkpoints, and for a milestone what its criteria were judged against. */
function requestOf(store: WorkspaceStore, subject: Subject): StandingRequest {
  if (subject.kind === "ticket") return { consumers: [subject.ticket], checkpoints: [subject.ticket] };
  const verifiedWith = milestoneCheckpointLinks(store.db, subject.id).map(({ repositoryId, issueId }) => ({ repositoryId, issueId }));
  const snapshots = [...heldMarks(store.db, subject.id).values()].flatMap(mark => mark.revisions ?? []);
  return { consumers: unique([...subject.tickets, ...verifiedWith]), snapshots };
}

const tracked = (edge: EdgeStanding) =>
  edge.compatibility.verdict !== "None" && edge.compatibility.verdict !== "Not agreed";

function edgesOf(standing: Standing, subject: Subject): EdgeStanding[] {
  const tickets = subject.kind === "ticket" ? [subject.ticket] : subject.tickets;
  return tickets.flatMap(ticket => standing.uses(ticket)).filter(tracked);
}

const at = (edge: EdgeStanding): Pick<FlowGateBlocker, "ref" | "workspace" | "source"> =>
  ({ ref: edge.consumer.identifier, workspace: edge.consumer.workspace, source: sourceName(edge.source) });

/** The newest standing answer on an edge, as standing measures it. */
function answerOf(standing: Standing, edge: EdgeStanding) {
  const node = standing.input.edges.find(item => ticketKey(item.consumer) === ticketKey(edge.consumer) && item.sourceKey === edge.source.key);
  return baselineOf(node?.verdicts ?? []);
}

function notesOf(edges: EdgeStanding[]): string[] {
  return edges.flatMap(edge => edge.state === "not_tracked_here"
    ? [`${edge.consumer.identifier}: ${sourceName(edge.source)} is not tracked here`]
    : edge.unread ? [`${edge.consumer.identifier}: ${sourceName(edge.source)} is not read yet`] : []);
}

function sourcesCurrent(store: WorkspaceStore, standing: Standing, subject: Subject): Omit<FlowGateResult, "block"> {
  const edges = edgesOf(standing, subject);
  const blocking: FlowGateBlocker[] = edges.filter(edge => edge.state === "behind")
    .map(edge => ({ ...at(edge), state: "Behind", detail: edge.pill.text }));
  // A follow-up stands for a move until it is done and verified: the ticket is not current before then.
  const filed = edges.filter(edge => edge.state === "follow_up").flatMap(edge => {
    const { followUp } = answerOf(standing, edge);
    const id = followUp?.followUpIssueId ?? edge.followUpRef;
    return id
      ? [{ edge, verdict: followUp, ticket: { repositoryId: edge.consumer.repositoryId, issueId: id, identifier: edge.followUpRef ?? id } }]
      : [];
  });
  const facts = checkpointFacts(store, filed.map(({ ticket }) => ({ ticket })));
  for (const { edge, verdict, ticket } of filed) {
    const fact = facts(ticket);
    if (fact.done) continue;
    blocking.push({ ...at(edge), state: "Follow-up open",
      detail: `${fact.identifier} ${fact.status ? `is ${fact.status}` : `· ${fact.unavailable}`} for ${revisionLabel(verdict) ?? "a draft"}` });
  }
  return {
    passed: blocking.length === 0, blocking, notes: notesOf(edges),
    reason: blocking.length ? `${blocking.length} ${blocking.length === 1 ? "source is" : "sources are"} not current` : "Every source is current",
  };
}

function verifiedCurrent(standing: Standing, subject: Subject): Omit<FlowGateResult, "block"> {
  const edges = edgesOf(standing, subject).filter(edge => edge.state !== "not_tracked_here");
  const blocking: FlowGateBlocker[] = [];
  for (const edge of edges) {
    if (edge.verifiedVia && edge.state !== "behind") continue;
    const { verdict, basis } = answerOf(standing, edge);
    if (edge.state === "behind" || edge.state === "follow_up") {
      blocking.push({ ...at(edge), state: edge.state === "follow_up" ? "Follow-up open" : (basis === "verify" || basis === "not_affected" ? "Re-verify" : "Behind"), detail: edge.followUpRef ? `follow-up ${edge.followUpRef}` : edge.pill.text });
    } else if (basis !== "verify" && basis !== "not_affected") {
      blocking.push({ ...at(edge), state: "Not verified", detail: basis === "follow_up" ? "a follow-up is filed" : null });
    } else if (edge.state === "may_be_behind" && !revisionLabel(verdict)) {
      blocking.push({ ...at(edge), state: "Not verified", detail: "no release yet" });
    }
  }
  return {
    passed: blocking.length === 0, blocking, notes: notesOf(edgesOf(standing, subject)),
    reason: blocking.length ? `${blocking.length} ${blocking.length === 1 ? "source is" : "sources are"} not verified at the current revision`
      : edges.length ? "Every source is verified at its current revision" : "No tracked sources to verify",
  };
}

function checkpointsMet(store: WorkspaceStore, standing: Standing, subject: Subject): Omit<FlowGateResult, "block"> {
  const blocking: FlowGateBlocker[] = [];
  let count = 0;
  if (subject.kind === "milestone") {
    const criteria = store.milestones().criteriaCheck(subject.id).criteria as Array<{ position: number; verdict: string; why: string | null; toReverify?: boolean }>;
    count = criteria.length;
    for (const criterion of criteria) {
      if (criterion.verdict === "met" && !criterion.toReverify) continue;
      blocking.push({ ref: subject.ref, workspace: store.slug, position: criterion.position,
        state: criterion.toReverify ? "To re-verify" : "Open", detail: criterion.why });
    }
  } else {
    const checkpoints = standing.checkpoints(subject.ticket);
    count = checkpoints.length;
    for (const checkpoint of checkpoints) {
      if (checkpoint.met && !checkpoint.toReverify) continue;
      blocking.push({ ref: checkpoint.milestone, workspace: checkpoint.workspace, position: checkpoint.position,
        state: checkpoint.toReverify ? "To re-verify" : "Open", detail: checkpoint.why ?? checkpoint.text });
    }
  }
  return {
    passed: blocking.length === 0, blocking, notes: [],
    reason: blocking.length ? `${blocking.length} of ${count} ${count === 1 ? "checkpoint is" : "checkpoints are"} not met`
      : count ? "Every checkpoint is met" : "No checkpoints",
  };
}

function evaluate(store: WorkspaceStore, standing: Standing, subject: Subject, block: CoordinationFlowGateBlock): FlowGateResult {
  switch (block) {
    case "sources-current": return { block, ...sourcesCurrent(store, standing, subject) };
    case "verified-current": return { block, ...verifiedCurrent(standing, subject) };
    case "checkpoints-met": return { block, ...checkpointsMet(store, standing, subject) };
    default: throw new StapleError("validation", `A coordination gate is one of ${COORDINATION_FLOW_GATE_BLOCKS.join(", ")}.`);
  }
}

function off(block: CoordinationFlowGateBlock): FlowGateResult {
  return { block, passed: true, reason: "Coordination is off in this workspace", blocking: [], notes: [] };
}

function assertBlocks(blocks: readonly string[]): asserts blocks is CoordinationFlowGateBlock[] {
  const unknown = blocks.filter(block => !(COORDINATION_FLOW_GATE_BLOCKS as readonly string[]).includes(block));
  if (unknown.length) throw new StapleError("validation", `A coordination gate is one of ${COORDINATION_FLOW_GATE_BLOCKS.join(", ")}; got ${unknown.join(", ")}.`);
}

/** Several blocks over one standing read, from what this process last loaded. */
export function evaluateCoordinationFlowGates(store: WorkspaceStore, ref: string, blocks: readonly CoordinationFlowGateBlock[],
  options: StandingOptions = {}): { passed: boolean; results: FlowGateResult[] } {
  assertBlocks(blocks);
  if (!store.labFlagState("coordination").effective) {
    const results = blocks.map(off);
    return { passed: true, results };
  }
  const subject = subjectOf(store, ref);
  const standing = standingFromMemory(store, requestOf(store, subject), options);
  const results = blocks.map(block => evaluate(store, standing, subject, block));
  return { passed: results.every(result => result.passed), results };
}

export function evaluateCoordinationFlowGate(store: WorkspaceStore, ref: string, block: CoordinationFlowGateBlock,
  options: StandingOptions = {}): FlowGateResult {
  return evaluateCoordinationFlowGates(store, ref, [block], options).results[0]!;
}

/** {@link evaluateCoordinationFlowGate} for several tickets, over one standing read. No milestone: a flow is a ticket's. */
export function coordinationFlowGatesOf(store: WorkspaceStore, tickets: ReadonlyArray<{ readonly id: string; readonly ref: string }>): (issueId: string, block: CoordinationFlowGateBlock) => FlowGateResult {
  if (!store.labFlagState("coordination").effective) return (_, block) => off(block);
  const own = readStoredRepositoryId(store.db);
  if (!own) return (_, block) => ({ block, passed: false, reason: "Run staple init to give this workspace a repository identity", blocking: [], notes: [] });
  const all = tickets.map(({ id }) => ({ repositoryId: own, issueId: id }));
  const standing = standingFromMemory(store, { consumers: all, checkpoints: all });
  const refs = new Map(tickets.map(({ id, ref }) => [id, ref]));
  return (issueId, block) => evaluate(store, standing, { kind: "ticket", ref: refs.get(issueId)!, ticket: { repositoryId: own, issueId } }, block);
}

/** Load the revisions the gates read: git is read off the database, before `evaluateCoordinationFlowGates`. */
export async function loadCoordinationFlowGates(store: WorkspaceStore, ref: string, options: StandingOptions = {}): Promise<void> {
  if (!store.labFlagState("coordination").effective) return;
  await loadRevisions(gatherStanding(store, requestOf(store, subjectOf(store, ref)), options));
}

/** Load what the gates read, then evaluate them. */
export async function checkCoordinationFlowGates(store: WorkspaceStore, ref: string, blocks: readonly CoordinationFlowGateBlock[],
  options: StandingOptions = {}) {
  assertBlocks(blocks);
  await loadCoordinationFlowGates(store, ref, options);
  return evaluateCoordinationFlowGates(store, ref, blocks, options);
}
