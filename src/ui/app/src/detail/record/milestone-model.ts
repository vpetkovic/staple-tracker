/**
 * WHAT A MILESTONE'S PAGE SHOWS, AND WHEN (DESIGN-SPEC §6.5, §6.6, §7.2–7.4), as data.
 *
 * One page for every milestone. A simple one (its work in one workspace, no streams, no tracked
 * source, no checkpoint edge) shows its work in order and its checkpoints, and nothing on it says
 * stream, contract, readiness or source. The page grows when the work does:
 *
 *   the workspaces line   its work is in two or more workspaces
 *   Streams               two or more workspaces, or a person named two or more streams
 *   Readiness             streams, a tracked source, or a verified-with edge
 *   Checkpoints column    a verified-with edge ends on one of its checkpoints (the Map)
 *   Behind source         a tracked source has moved past the revision a ticket was verified at
 *   Waiting               a member waits on other work
 *
 * Nothing turns these on by hand. Every input is what the milestone read carries: the members,
 * the goal and, from the coordination layer, `coordination` (streams, sources, checkpoint edges).
 * Older servers may send the raw inputs without the disclosure decisions.
 */
import type {
  BehindGroup, CheckpointEdge, CriterionStanding, GoalCriterion, IssueRow, MemberCue, MilestoneMemberRow, MilestoneReadinessView,
  MilestoneStream, MilestoneView, StatusCategory, TicketReadiness, TrackedSource,
} from "@/lib/types";

/** The member's row in the task list, where the page has it: status, who, estimate, blockers. */
export type RowLookup = (workspace: string, identifier: string) => IssueRow | undefined;

export interface Disclosure {
  /** The workspaces its work is in, its own first. */
  workspaces: string[];
  /** Two or more streams, or none: a single lane is no lane. */
  streams: MilestoneStream[];
  sources: TrackedSource[];
  checkpointEdges: CheckpointEdge[];
  /** Every ticket verified at a revision its source has moved past. */
  behind: BehindPin[];
  /**
   * What the server computed from where the work stands (STA-797), when it sent it: one group per
   * source revision the work is behind, the band's line, the matrix, each checkpoint's standing and
   * each member's one cue. Empty or null from an older server, which the page reads as before.
   */
  standing: {
    behind: BehindGroup[];
    behindLine: string | null;
    readiness: MilestoneReadinessView | null;
    criteria: CriterionStanding[];
    cues: Map<string, MemberCue>;
  };
  shows: {
    workspacesLine: boolean;
    streams: boolean;
    sources: boolean;
    readiness: boolean;
    checkpointsColumn: boolean;
    behind: boolean;
  };
}

export interface BehindPin {
  source: TrackedSource;
  ref: string;
  workspace: string;
  title: string;
  status: string;
  /** The revision it was verified at. */
  at: string;
  /** It is done: answering never reopens it. */
  isDone?: boolean;
  /** The server's group: one per source revision. */
  group?: string;
  /** How the move narrows to what it watches: `2 of 9 changed files match`. */
  narrowed?: import("@/lib/types").NarrowedMatch;
}

/** The lane of the members no named stream lists. */
export const UNASSIGNED_STREAM = "unassigned";

/** The workspace a member's work is in. */
export function memberWorkspace(member: Pick<MilestoneMemberRow, "workspace">, home: string): string {
  return member.workspace || home;
}

export function milestoneDisclosure(view: MilestoneView, home: string): Disclosure {
  const coordination = view.coordination ?? {};
  const named = coordination.streams ?? [];
  const standing = standingOf(view);
  if (coordination.shows && coordination.workspaces) {
    const sources = coordination.sources ?? [];
    return {
      workspaces: coordination.workspaces, shows: coordination.shows,
      streams: coordination.shows.streams ? named : [], sources,
      checkpointEdges: coordination.checkpointEdges ?? [], behind: behindPins(standing.behind, sources), standing,
    };
  }
  const workspaces = [home];
  for (const ws of [...view.members.map((member) => memberWorkspace(member, home)), ...named.map((stream) => stream.workspace)]) {
    if (ws && !workspaces.includes(ws)) workspaces.push(ws);
  }
  let streams: MilestoneStream[] = [];
  if (named.length >= 2) {
    // Members no named stream lists are still the milestone's work: their own lane, after the named ones.
    const claimed = new Set(named.flatMap((stream) => stream.members.map((identifier) => `${stream.workspace}\n${identifier}`)));
    const rest = view.members.filter((member) => !claimed.has(`${memberWorkspace(member, home)}\n${member.identifier}`));
    streams = rest.length > 0 ? [...named, { id: UNASSIGNED_STREAM, name: "Other work", workspace: home, from: "not in a stream", members: rest.map((member) => member.identifier) }] : named;
  }
  else if (workspaces.length >= 2) {
    streams = workspaces
      .map((ws) => ({
        id: `workspace:${ws}`,
        name: ws,
        workspace: ws,
        from: `workspace ${ws}`,
        members: view.members.filter((member) => memberWorkspace(member, home) === ws).map((member) => member.identifier),
      }))
      .filter((stream) => stream.members.length > 0);
    if (streams.length < 2) streams = [];
  }
  const sources = coordination.sources ?? [];
  const positions = new Set(view.goal.criteria.map((criterion) => criterion.position));
  const checkpointEdges = (coordination.checkpointEdges ?? []).filter((edge) => positions.has(edge.checkpoint));
  const behind: BehindPin[] = [];
  for (const source of sources) {
    for (const consumer of source.consumers) {
      if (consumer.verifiedAt !== null && consumer.verifiedAt !== source.revision) {
        behind.push({ source, ref: consumer.ref, workspace: consumer.workspace, title: consumer.title, status: consumer.status, at: consumer.verifiedAt });
      }
    }
  }
  return {
    workspaces,
    streams,
    sources,
    checkpointEdges,
    behind,
    standing,
    shows: {
      workspacesLine: workspaces.length >= 2,
      streams: streams.length >= 2,
      sources: sources.length > 0,
      readiness: streams.length >= 2 || sources.length > 0 || checkpointEdges.length > 0,
      checkpointsColumn: checkpointEdges.length > 0,
      behind: behind.length > 0,
    },
  };
}

/** A member's key in the server's per-ticket facts. */
const memberKey = (workspace: string, identifier: string) => `${workspace}/${identifier}`;

function standingOf(view: MilestoneView): Disclosure["standing"] {
  const coordination = view.coordination ?? {};
  return {
    behind: coordination.behind ?? [],
    behindLine: coordination.behindLine ?? null,
    readiness: coordination.readiness ?? null,
    criteria: coordination.criteria ?? [],
    cues: new Map((coordination.tickets ?? []).flatMap((ticket) => (ticket.cue ? [[memberKey(ticket.workspace, ticket.identifier), ticket.cue] as const] : []))),
  };
}

/** The server's behind groups as pins, one per ticket, each with the source record it moved. */
function behindPins(groups: readonly BehindGroup[], sources: readonly TrackedSource[]): BehindPin[] {
  return groups.flatMap((group) => {
    const source: TrackedSource = sources.find((candidate) => candidate.producer.ref === group.source.ref && (candidate.producer.workspace ?? null) === group.source.workspace)
      ?? { id: group.source.key, name: group.source.name, producer: { ref: group.source.ref, workspace: group.source.workspace ?? "", title: group.source.name }, consumers: [] };
    const moved = { ...source, revision: group.revision ?? source.revision, revisedAt: group.revisedAt ?? source.revisedAt };
    return group.tickets.map((ticket) => ({
      source: moved, ref: ticket.ref, workspace: ticket.workspace ?? "", title: ticket.title ?? ticket.ref, status: ticket.status ?? "unknown",
      at: ticket.at ?? ticket.verifiedAt ?? "?", isDone: ticket.isDone, group: group.id,
      ...(ticket.narrowed ? { narrowed: ticket.narrowed } : {}),
    }));
  });
}

/** The checkpoints verified with a ticket that is behind its source: to verify again, on the track and on Overview. */
export function reverifyCheckpoints(disclosure: Disclosure): Set<number> {
  if (disclosure.standing.criteria.length) return new Set(disclosure.standing.criteria.filter((criterion) => criterion.toReverify).map((criterion) => criterion.position));
  const refs = new Set(disclosure.behind.map((pin) => pin.ref));
  return new Set(disclosure.checkpointEdges.filter((edge) => refs.has(edge.from)).map((edge) => edge.checkpoint));
}

/** Is the page the simple one: nothing about streams, sources or readiness on it? */
export function isSimpleMilestone(disclosure: Disclosure): boolean {
  const { shows } = disclosure;
  return !shows.workspacesLine && !shows.streams && !shows.sources && !shows.readiness;
}

// ---------------------------------------------------------------- members

export interface MemberFacts {
  issueId?: string;
  identifier: string;
  workspace: string;
  title: string;
  status: string;
  category: StatusCategory;
  assignee: string | null;
  estimatedSeconds: number | null;
  /** Open work it waits on, by identifier. */
  waitsOn: string[];
  needsAgreement?: boolean;
  reference?: boolean;
  unavailable?: string | null;
}

export function memberFacts(view: MilestoneView, home: string, lookup: RowLookup, categoryOf: (status: string) => StatusCategory): MemberFacts[] {
  const tickets = new Map(view.coordination?.tickets?.map(t => [t.workspace + "/" + t.identifier, t]));
  return [...view.members, ...view.references ?? []].map(member => {
    const reference = "repositoryId" in member;
    const workspace = reference ? member.workspace ?? "" : memberWorkspace(member, home);
    const row = reference ? undefined : lookup(workspace, member.identifier);
    const status = row?.issue.status ?? member.status ?? "unknown";
    const ticket = tickets.get(workspace + "/" + member.identifier);
    return {
      identifier: member.identifier, workspace,
      title: row?.issue.title ?? member.title ?? member.identifier, status,
      category: ticket?.category ?? categoryOf(status),
      assignee: row?.issue.assignee ?? null,
      estimatedSeconds: row?.issue.estimatedSeconds ?? null,
      waitsOn: ticket?.waitsOn ?? row?.deps?.blockedBy ?? [],
      ...(ticket?.needsAgreement && { needsAgreement: true }),
      ...(reference && { reference, issueId: member.issueId, unavailable: member.unavailable }),
    };
  });
}

function memberIn(members: readonly MemberFacts[], identifier: string, workspace: string): MemberFacts | undefined {
  return members.find(member => member.identifier === identifier && member.workspace === workspace);
}

export function sourceLabel(source: TrackedSource): string {
  if (source.revision) return source.revision;
  switch (source.agreement) {
    case "agreed": return "Agreed";
    case "revoked": return "Revoked";
    case "cancelled": return "Cancelled";
    case "unknown_status": return "Unknown status";
    case "conflict": return "In conflict";
    case "unknown": return "Unknown source";
    case "unavailable": return "Unavailable";
    default: return "Not agreed yet";
  }
}

const OPEN = (category: StatusCategory) => category !== "done" && category !== "cancelled";

/** The open members that wait on other work: the band's Waiting cell, and what each waits on. */
export function waitingMembers(members: readonly MemberFacts[]): MemberFacts[] {
  return members.filter((member) => OPEN(member.category) && (member.waitsOn.length > 0 || member.needsAgreement));
}

// ---------------------------------------------------------------- readiness (§7.3)

export const DIMENSIONS = ["execution", "dependencies", "compatibility", "integration", "verification"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export const DIMENSION_NAMES: Record<Dimension, string> = {
  execution: "Execution",
  dependencies: "Dependencies",
  compatibility: "Compatibility",
  integration: "Integration",
  verification: "Verification",
};

/** green for the good end, amber for Behind, May be behind and Re-verify, red for Blocked and Stopped, neutral for the rest. */
export type VerdictTone = "good" | "warn" | "bad" | "neutral" | "hollow";

export interface Verdict {
  word: string;
  /** The figure line under the word, or null. */
  figure: string | null;
  tone: VerdictTone;
}

export interface ReadinessRow {
  id: string;
  label: string;
  /** Where the stream comes from, or the ticket's title. */
  sub: string | null;
  workspace: string;
  cells: Record<Dimension, Verdict>;
  /** A stream's tickets, each with the same five cells; empty for a ticket and the total. */
  tickets: ReadinessRow[];
}

export interface Readiness {
  streams: ReadinessRow[];
  total: ReadinessRow;
}

const verdict = (word: string, tone: VerdictTone, figure: string | null = null): Verdict => ({ word, figure, tone });

interface TicketFacts {
  member: MemberFacts;
  producerOf: TrackedSource[];
  pins: Array<{ source: TrackedSource; verifiedAt: string | null }>;
  checkpoints: number[];
}

function ticketCells(facts: TicketFacts, metAt: (position: number) => boolean): Record<Dimension, Verdict> {
  const { member, producerOf, pins, checkpoints } = facts;
  if (member.unavailable) {
    const unknown = verdict("Unknown", "neutral", member.unavailable);
    return { execution: unknown, dependencies: unknown, compatibility: unknown, integration: unknown, verification: unknown };
  }
  const execution =
    member.category === "done"
      ? verdict("Done", "good")
      : member.category === "cancelled"
        ? verdict("Stopped", "bad")
        : member.category === "active" || member.category === "review" || member.category === "gated"
          ? verdict("Running", "neutral")
          : verdict("Not started", "neutral");
  const open = OPEN(member.category);
  const dependencies =
    open && member.category === "blocked"
      ? verdict("Blocked", "bad", member.waitsOn.length > 0 ? `on ${member.waitsOn.join(", ")}` : null)
      : open && (member.waitsOn.length > 0 || member.needsAgreement)
        ? verdict("Waiting", "neutral", member.waitsOn.join(", ") || "Needs agreement")
        : verdict("Clear", "good");
  let compatibility: Verdict;
  const revisions = pins.filter(pin => pin.source.revision);
  const behind = revisions.find((pin) => pin.verifiedAt !== null && pin.verifiedAt !== pin.source.revision);
  const unverified = revisions.find((pin) => pin.verifiedAt === null);
  if (producerOf.length > 0) compatibility = verdict("Source", "neutral", producerOf.map(sourceLabel).join(", "));
  else if (behind) compatibility = verdict("Behind", "warn", `at ${behind.verifiedAt}, source ${behind.source.revision}`);
  else if (unverified) compatibility = verdict("May be behind", "warn", `not checked against ${unverified.source.revision}`);
  else if (revisions.length > 0) compatibility = verdict("Current", "good", pins.map((pin) => pin.source.revision).join(", "));
  else compatibility = verdict("Not tracked", "neutral");
  const met = checkpoints.filter(metAt).length;
  const integration =
    checkpoints.length === 0
      ? verdict("None", "neutral")
      : met === checkpoints.length
        ? verdict("Met", "good", `${met} of ${checkpoints.length}`)
        : verdict("Open", "neutral", `checkpoint ${checkpoints.filter((position) => !metAt(position)).join(", ")}`);
  const verification =
    revisions.length === 0
      ? verdict("Not needed", "neutral")
      : behind
        ? verdict("Re-verify", "warn", `verified at ${behind.verifiedAt}`)
        : unverified
          ? verdict("Not verified", "neutral")
          : verdict("Verified", "good", pins.map((pin) => pin.source.revision).join(", "));
  return { execution, dependencies, compatibility, integration, verification };
}

function summarise(tickets: readonly { facts: TicketFacts; cells: Record<Dimension, Verdict> }[], integration: Verdict): Record<Dimension, Verdict> {
  const n = tickets.length;
  const count = (dimension: Dimension, word: string) => tickets.filter((ticket) => ticket.cells[dimension].word === word).length;
  const unavailable = count("execution", "Unknown");
  if (n > 0 && unavailable === n) {
    const unknown = verdict("Unknown", "neutral");
    return { execution: unknown, dependencies: unknown, compatibility: unknown, integration: unknown, verification: unknown };
  }
  const done = count("execution", "Done");
  const running = count("execution", "Running");
  const stopped = count("execution", "Stopped");
  const execution =
    unavailable ? verdict("Unknown", "neutral", "Some work is unavailable") : n === 0
      ? verdict("Not started", "neutral", "no work yet")
      : done === n
        ? verdict("Done", "good", `${n} of ${n} done`)
        : running > 0
          ? verdict("Running", "neutral", `${done} of ${n} done, ${running} in flight`)
          : stopped > 0 && done + stopped === n
            ? verdict("Stopped", "bad", `${stopped} stopped`)
            : verdict("Not started", "neutral", done > 0 ? `${done} of ${n} done, none in flight` : `${done} of ${n} done`);
  const blocked = count("dependencies", "Blocked");
  const waitingTickets = tickets.filter((ticket) => ticket.cells.dependencies.word === "Waiting");
  const on = [...new Set(waitingTickets.flatMap((ticket) => ticket.facts.member.waitsOn))];
  const dependencies =
    blocked > 0
      ? verdict("Blocked", "bad", `${blocked} blocked`)
      : waitingTickets.length > 0
        ? verdict("Waiting", "neutral", on.length ? `${waitingTickets.length}, on ${on.join(", ")}` : "Needs agreement")
        : count("dependencies", "Unknown") ? verdict("Unknown", "neutral") : verdict("Clear", "good");
  const behind = tickets.filter((ticket) => ticket.cells.compatibility.word === "Behind");
  const maybe = count("compatibility", "May be behind");
  const sources = [...new Set(tickets.flatMap((ticket) => ticket.facts.producerOf.map(sourceLabel)))];
  const current = count("compatibility", "Current");
  const compatibility =
    behind.length > 0
      ? verdict("Behind", "warn", behind.map((ticket) => `${ticket.facts.member.identifier} ${ticket.cells.compatibility.figure}`).join("; "))
      : maybe > 0
        ? verdict("May be behind", "warn", `${maybe} not checked`)
        : sources.length > 0
          ? verdict("Source", "neutral", sources.join(", "))
          : current > 0
            ? verdict("Current", "good", `${current} of ${n}`)
            : verdict("Not tracked", "neutral");
  const reverify = count("verification", "Re-verify");
  const verified = count("verification", "Verified");
  const needed = verified + reverify + count("verification", "Not verified");
  const verification =
    reverify > 0
      ? verdict("Re-verify", "warn", `${reverify} ${reverify === 1 ? "ticket" : "tickets"}`)
      : verified < needed
        ? verdict("Not verified", "neutral", `${verified} of ${needed}`)
        : unavailable
          ? verdict("Unknown", "neutral")
          : needed === 0
            ? verdict("Not needed", "neutral")
            : verdict("Verified", "good", `${verified} of ${needed}`);
  return { execution, dependencies, compatibility, integration, verification };
}

/**
 * The matrix: a row per stream (each unfolding to its tickets) and a total row. Without named
 * streams the milestone's work is one row, under its workspace's name.
 */
export function milestoneReadiness(view: MilestoneView, home: string, disclosure: Disclosure, members: readonly MemberFacts[]): Readiness {
  const served = disclosure.standing.readiness;
  if (served) return servedReadiness(served, members);
  const metAt = (position: number) => view.goal.criteria.find((criterion) => criterion.position === position)?.verdict === "met";
  const factsOf = (member: MemberFacts): TicketFacts => ({
    member,
    producerOf: disclosure.sources.filter((source) => source.producer.ref === member.identifier && source.producer.workspace === member.workspace),
    pins: disclosure.sources.flatMap((source) =>
      source.consumers.filter((consumer) => consumer.ref === member.identifier && consumer.workspace === member.workspace).map((consumer) => ({ source, verifiedAt: consumer.verifiedAt })),
    ),
    checkpoints: [...new Set(disclosure.checkpointEdges.filter((edge) => edge.from === member.identifier).map((edge) => edge.checkpoint))].sort((a, b) => a - b),
  });
  const lanes: MilestoneStream[] =
    disclosure.streams.length >= 2
      ? disclosure.streams
      : [{ id: `workspace:${home}`, name: home, workspace: home, from: `workspace ${home}`, members: members.map((member) => member.identifier) }];
  const integrationOf = (positions: number[]): Verdict => {
    if (positions.length === 0) return verdict("None", "neutral");
    const met = positions.filter(metAt).length;
    return met === positions.length ? verdict("Met", "good", `${met} of ${positions.length}`) : verdict("Open", "neutral", `${met} of ${positions.length} checkpoints`);
  };
  const all: Array<{ facts: TicketFacts; cells: Record<Dimension, Verdict> }> = [];
  const streams = lanes.map((lane): ReadinessRow => {
    const inLane = lanes.length === 1 ? members : lane.members.map((identifier) => memberIn(members, identifier, lane.workspace)).filter((member): member is MemberFacts => member !== undefined);
    const tickets = inLane.map((member) => {
      const facts = factsOf(member);
      return { facts, cells: ticketCells(facts, metAt) };
    });
    all.push(...tickets);
    const positions = [...new Set(tickets.flatMap((ticket) => ticket.facts.checkpoints))];
    return {
      id: lane.id,
      label: lane.name,
      sub: lane.from,
      workspace: lane.workspace,
      cells: summarise(tickets, integrationOf(positions)),
      tickets: tickets.map((ticket) => ({ id: ticket.facts.member.identifier, label: ticket.facts.member.identifier, sub: ticket.facts.member.title, workspace: ticket.facts.member.workspace, cells: ticket.cells, tickets: [] })),
    };
  });
  const counts = view.goal.counts;
  const integration =
    counts.total === 0 ? verdict("None", "neutral") : counts.met === counts.total ? verdict("Met", "good", `${counts.met} of ${counts.total}`) : verdict("Open", "neutral", `${counts.met} of ${counts.total} met`);
  return { streams, total: { id: "all", label: "All", sub: `${all.length} ${all.length === 1 ? "ticket" : "tickets"}`, workspace: home, cells: summarise(all, integration), tickets: [] } };
}

/** The server's five cells as the matrix reads them: the word, the figure and the tone (hollow for May be behind). */
export function cellsOf(readiness: TicketReadiness): Record<Dimension, Verdict> {
  const cells = {} as Record<Dimension, Verdict>;
  for (const dimension of DIMENSIONS) {
    const cell = readiness[dimension];
    cells[dimension] = { word: cell.verdict, figure: cell.detail, tone: cell.tone };
  }
  return cells;
}

/** Every dimension Unknown: work in a workspace this computer cannot read. */
function unknownCells(figure: string | null = null): Record<Dimension, Verdict> {
  const unknown = verdict("Unknown", "neutral", figure);
  return { execution: unknown, dependencies: unknown, compatibility: unknown, integration: unknown, verification: unknown };
}

/**
 * The matrix as the server computed it (DESIGN-SPEC §9.8): a row per stream, each unfolding to its
 * tickets, and All. The server reads only the work it can open, so a stream whose work is in a
 * workspace not on this computer reads Unknown, and All says so wherever it cannot be sure.
 */
function servedReadiness(served: MilestoneReadinessView, members: readonly MemberFacts[]): Readiness {
  const titleOf = (workspace: string, identifier: string) => memberIn(members, identifier, workspace)?.title ?? null;
  const offline = members.filter((member) => member.unavailable);
  const streams = served.rows.map((row): ReadinessRow => {
    const away = !row.workspace || (row.tickets.length === 0 && offline.some((member) => member.workspace === row.workspace));
    return {
      id: row.id, label: row.name, sub: row.from, workspace: row.workspace, cells: away ? unknownCells() : cellsOf(row.cells),
      tickets: row.tickets.map((ticket) => ({
        id: ticket.identifier, label: ticket.identifier, sub: ticket.title ?? titleOf(ticket.workspace, ticket.identifier),
        workspace: ticket.workspace, cells: cellsOf(ticket.cells), tickets: [],
      })),
    };
  });
  const n = served.all.count + offline.length;
  let total = cellsOf(served.all.cells);
  if (offline.length) {
    // Some work is unavailable: what it would add is unknown, unless something here already asks for a decision.
    const sure = (cell: Verdict) => cell.tone === "warn" || cell.tone === "bad";
    total = Object.fromEntries(DIMENSIONS.map((dimension) => [dimension,
      dimension === "execution" ? verdict("Unknown", "neutral", "Some work is unavailable") : sure(total[dimension]) ? total[dimension] : verdict("Unknown", "neutral")])) as Record<Dimension, Verdict>;
  }
  return { streams, total: { id: "all", label: "All", sub: `${n} ${n === 1 ? "ticket" : "tickets"}`, workspace: "", cells: total, tickets: [] } };
}

// ---------------------------------------------------------------- checkpoints (§6.5)

export interface CheckpointLine {
  position: number;
  text: string;
  status: "met" | "reverify" | "unmet";
  /** One evidence line: "Met · APP-531 · ana, Dec 4"; "Waits on APP-44"; "Not marked yet". */
  evidence: string;
  /** To re-verify: the revision it was verified at, and the source's now. */
  from?: string;
  to?: string;
  /** To re-verify: the source that moved, for "See what changed". */
  source?: { ref: string; workspace: string | null };
  /** To re-verify: the tickets verified with it, for the review's selection. */
  tickets?: Array<{ ref: string; workspace: string | null }>;
}

/** An open citation waits for completion. A lapsed or reworded mark needs another judgment. */
export function checkpointStatus(criterion: GoalCriterion, behind: boolean): CheckpointLine["status"] {
  if (behind) return "reverify";
  if (criterion.verdict === "met") return "met";
  return criterion.marked === "met" && !criterion.waitingOn?.length ? "reverify" : "unmet";
}

export function checkpointLines(view: MilestoneView, disclosure: Disclosure, members: readonly MemberFacts[], dayOf: (iso: string) => string): CheckpointLine[] {
  return view.goal.criteria.map((criterion) => {
    const served = disclosure.standing.criteria.find((item) => item.position === criterion.position);
    if (served?.toReverify) {
      // The server judged it against a revision that has moved (§4.2): Verified at r1. Source is at r2.
      const moved = /moved (\S+)→(\S+)/.exec(served.why ?? "");
      return {
        position: criterion.position, text: criterion.text, status: "reverify" as const,
        evidence: moved ? `Verified at ${moved[1]}. Source is at ${moved[2]}` : (served.why ?? "Its source moved after it was met"),
        ...(moved ? { from: moved[1], to: moved[2] } : {}),
        ...(served.revisions[0] ? { source: { ref: served.revisions[0].sourceIdentifier, workspace: null } } : {}),
      };
    }
    // A checkpoint verified with a ticket that is behind its source is to verify again (§7.4).
    const behind = disclosure.standing.criteria.length ? undefined : disclosure.checkpointEdges
      .filter((edge) => edge.checkpoint === criterion.position)
      .map((edge) => disclosure.behind.find((pin) => pin.ref === edge.from))
      .find((pin): pin is BehindPin => pin !== undefined);
    const links = view.checkpointLinks?.filter(link => link.checkpoint === criterion.position) ?? [];
    const unavailable = links.find(link => link.unavailable);
    const waiting = new Set([
      ...links.filter(link => !link.done && !link.unavailable).map(link => link.identifier),
      ...(criterion.waitingOn ?? []),
    ]);
    const status = checkpointStatus(criterion, !!behind);
    const refs = criterion.evidence.filter((item) => item.ref).map((item) => item.ref!);
    const who = [criterion.markedBy, criterion.markedAt ? dayOf(criterion.markedAt) : null].filter(Boolean).join(", ");
    let evidence: string;
    if (behind) evidence = `Verified at ${behind.at}. Source is at ${behind.source.revision}`;
    else if (status === "met") evidence = ["Met", ...refs.slice(0, 2), who || null].filter(Boolean).join(" · ");
    else if (status === "unmet" && waiting.size) evidence = `Waits on ${[...waiting].join(" and ")}`;
    else if (unavailable && status === "unmet") evidence = `${unavailable.identifier} · ${unavailable.unavailable}`;
    else if (status === "reverify") evidence = criterion.why ?? criterion.evidence.find((item) => item.problem)?.problem ?? "Marked met; its evidence no longer holds";
    else {
      const open = links.length ? [] : disclosure.checkpointEdges
        .filter((edge) => edge.checkpoint === criterion.position)
        .map((edge) => members.find((member) => member.identifier === edge.from))
        .filter((member): member is MemberFacts => member !== undefined && OPEN(member.category))
        .map((member) => member.identifier);
      evidence = open.length > 0 ? `Waits on ${open.join(" and ")}` : criterion.marked ? (criterion.why ?? "Not met") : "Not marked yet";
    }
    return {
      position: criterion.position, text: criterion.text, status, evidence,
      ...(behind ? {
        from: behind.at, ...(behind.source.revision ? { to: behind.source.revision } : {}),
        source: { ref: behind.source.producer.ref, workspace: behind.source.producer.workspace || null },
        tickets: [{ ref: behind.ref, workspace: behind.workspace || null }],
      } : {}),
    };
  });
}

// ---------------------------------------------------------------- streams (§6.6)

/** The server's cue kinds (core `CueKind`): `speculative` wears the fast-forward glyph. */
export type StreamCueKind = NonNullable<MemberCue["kind"]>;
/** The producer a speculative cue was built against, for its tooltip. */
export type StreamCueProducer = NonNullable<MemberCue["producer"]>;
/** The tooltip on a speculative cue: what it is built against, and what happens if that changes. */
export function speculativeTitle(producer: StreamCueProducer | null): string {
  return producer
    ? `Speculative: built against ${producer.source}, which ${producer.ref} has agreed and not finished. If it changes, this ticket is asked to check again.`
    : "Speculative: built against a contract that is agreed and not finished.";
}

/** Each speculative member's tooltip, by `<workspace>/<identifier>`: what the Map's fast-forward glyph says. */
export function speculativeTitles(tickets: NonNullable<MilestoneView["coordination"]>["tickets"]): Map<string, string> {
  const out = new Map<string, string>();
  for (const ticket of tickets ?? []) {
    const cue = ticket.cue;
    if (cue?.kind === "speculative") out.set(`${ticket.workspace}/${ticket.identifier}`, speculativeTitle(cue.producer ?? null));
  }
  return out;
}

export interface StreamCard {
  stream: MilestoneStream;
  members: Array<MemberFacts & { cue: string | null; tone: MemberCue["tone"]; cueKind: StreamCueKind | null; producer: StreamCueProducer | null }>;
  done: number;
  total: number;
  next: string | null;
}

export function streamCards(disclosure: Disclosure, members: readonly MemberFacts[], next: string | null): StreamCard[] {
  return disclosure.streams.map((stream) => {
    const rows = stream.members
      .map((identifier) => memberIn(members, identifier, stream.workspace))
      .filter((member): member is MemberFacts => member !== undefined)
      .map((member) => {
        const cue = memberCueOf(member, disclosure);
        return { ...member, cue: cue?.text ?? null, tone: cue?.tone ?? "neutral", cueKind: cue?.kind ?? null, producer: cue?.producer ?? null };
      });
    const countable = rows.filter((row) => row.category !== "cancelled");
    const nextHere = next && rows.some((row) => row.identifier === next) ? next : (rows.find((row) => !row.reference && !row.needsAgreement && OPEN(row.category) && row.waitsOn.length === 0)?.identifier ?? null);
    return { stream, members: rows, done: countable.filter((row) => row.category === "done").length, total: countable.length, next: nextHere };
  });
}

/**
 * A row's one cue (§4.1.2), by precedence: `behind · r1` (amber), `source · r2 · 1 behind` (the count
 * amber), `may be behind · v1.20` (hollow ring), `speculative · r1`, `waits on FDS-42`, the holder.
 * The server's cue when it sent one; else what the page can tell from the sources it has.
 */
export function memberCueOf(member: MemberFacts, disclosure: Disclosure): MemberCue | null {
  const served = disclosure.standing.cues.get(memberKey(member.workspace, member.identifier));
  // The server's last resort is the status word, which the row's status icon already says: the page's own cue reads better there.
  if (served && served.text !== member.status) return served;
  const words = memberCue(member, disclosure);
  return words ? { text: words, tone: words.startsWith("behind") ? "warn" : "neutral" } : null;
}

/** At most one cue on a stream card's row: behind its source, the source itself, or what it waits on. */
export function memberCue(member: MemberFacts, disclosure: Disclosure): string | null {
  const behind = disclosure.behind.find((pin) => pin.ref === member.identifier && pin.workspace === member.workspace);
  if (behind) return `behind ${behind.at}`;
  const source = disclosure.sources.find((candidate) => candidate.producer.ref === member.identifier && candidate.producer.workspace === member.workspace);
  if (member.unavailable) return member.unavailable;
  if (source) return source.revision ? `source ${source.revision}` : sourceLabel(source);
  if (!OPEN(member.category)) return null;
  if (member.waitsOn.length > 0) return `waits on ${member.waitsOn.join(", ")}`;
  return member.needsAgreement ? "Needs agreement" : null;
}

// ---------------------------------------------------------------- the band's extra cells (§7.2)

/**
 * The cells a milestone's band adds after Progress, Pace, Target and Checkpoints: Waiting while a
 * member waits on other work, Behind source while a tracked source has moved past a pin. None for
 * a calm milestone.
 */
export function milestoneBandExtras(disclosure: Disclosure, waiting: readonly MemberFacts[]): Array<{ id: string; figure: string; label: string; line: string | null; tone?: "warn" }> {
  const cells: Array<{ id: string; figure: string; label: string; line: string | null; tone?: "warn" }> = [];
  if (waiting.length > 0) {
    const on = [...new Set(waiting.flatMap((member) => member.waitsOn))];
    cells.push({ id: "waiting", figure: String(waiting.length), label: "Waiting", line: !on.length ? "Needs agreement" : `on ${on.slice(0, 3).join(", ")}${on.length > 3 ? ` and ${on.length - 3} more` : ""}` });
  }
  if (disclosure.shows.behind && disclosure.behind.length > 0) {
    const first = disclosure.behind[0]!;
    const count = new Set(disclosure.behind.map((pin) => `${pin.workspace}/${pin.ref}`)).size;
    cells.push({ id: "behind-source", figure: String(count), label: "Behind source", line: disclosure.standing.behindLine ?? `${first.ref} at ${first.at}`, tone: "warn" });
  }
  return cells;
}

/** The notice strip above the tabs while something is behind its source: one line, and Review opens Readiness. */
export function behindNotice(disclosure: Disclosure): string | null {
  if (!disclosure.shows.behind || disclosure.behind.length === 0) return null;
  const groups = disclosure.standing.behind;
  if (groups.length > 0) {
    const first = groups[0]!;
    const count = groups.reduce((sum, group) => sum + group.behindCount, 0);
    const moved = groups.length === 1 ? `${first.source.name} moved to ${first.revision}` : `${groups.length} sources moved`;
    return `${moved}. ${count} ${count === 1 ? "ticket is" : "tickets are"} behind ${groups.length === 1 ? "it" : "them"}.`;
  }
  const sources = [...new Map(disclosure.behind.map((pin) => [pin.source.id, pin.source])).values()];
  const source = sources[0]!;
  const count = disclosure.behind.length;
  return `${sources.length === 1 ? `${source.name} moved to ${source.revision}` : `${sources.length} sources moved`}. ${count} ${count === 1 ? "ticket is" : "tickets are"} behind it.`;
}

/** A lookup over the task list's rows, by workspace and identifier; a row without a workspace (one workspace's page) matches any. */
export function lookupIn(rows: readonly IssueRow[] | undefined): RowLookup {
  const index = new Map<string, IssueRow>();
  const byIdentifier = new Map<string, IssueRow>();
  for (const row of rows ?? []) {
    index.set(`${row.workspace}\n${row.issue.identifier}`, row);
    if (!row.workspace && !byIdentifier.has(row.issue.identifier)) byIdentifier.set(row.issue.identifier, row);
  }
  return (workspace, identifier) => index.get(`${workspace}\n${identifier}`) ?? byIdentifier.get(identifier);
}
