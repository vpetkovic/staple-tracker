/**
 * The tickets on a workspace's flows as a page shows them, and what happened to one of them, stage by
 * stage. Reads only: a place is changed by an outcome (`flow-outcomes.ts`) or a move (`flow-moves.ts`).
 *
 * A ticket's state is about who has to act next, which is not its status:
 *
 *   needs_you   a person: it is at a person stage, or its round cap blocked it.
 *   working     whoever holds it.
 *   blocked     whoever or whatever it is blocked on: nobody can take it on before.
 *   waiting     nobody yet: anyone may claim it.
 *   finished    nobody: it is done or cancelled.
 *
 * The list costs the same few statements however many tickets there are, and one beside the workspace's
 * statuses where none is on a flow (`test/flow-tickets.test.ts`).
 */
import type { DatabaseSync } from "node:sqlite";
import { stmt } from "./db.js";
import { flowReviewRecords, stageStamp, type EvidenceRecord, type FindingRecord, type ReviewRecord } from "./flow-evidence.js";
import { stagesOf } from "./flow-moves.js";
import { outcomeChoices, outcomePlace } from "./flow-outcomes.js";
import { flowVersions, readFlowRow, stageHistory, type FlowVersion } from "./flow-records.js";
import { stageBlockText } from "./flow-stage-block.js";
import { fieldValue } from "./flows/fields.js";
import type { GateState } from "./flows/gates.js";
import type { Flow, OutcomeBlock, StageBlock } from "./flows/model.js";
import { flowBlock, FLOW_FIELDS } from "./flows/registry.js";
import { outcomeLine, outcomeName, stageRole } from "./flows/validate.js";
import { rowPullRequests, type RowPullRequest } from "./integrations/pr-discovery.js";
import { evaluateStageGates, type GateResult } from "./stage-gates.js";
import type { WorkspaceStore } from "./store.js";
import { capBlockIn, flowRow, onFlow, readableFlow, type FlowRow } from "./ticket-flow.js";
import { StapleError } from "./types.js";

export type FlowTicketState = "needs_you" | "working" | "blocked" | "waiting" | "finished";

export interface FlowStageName {
  readonly id: string;
  readonly name: string;
  /** What kind of stage it is; null when this device cannot read the ticket's version. */
  readonly kind: string | null;
}

export interface FlowTicket {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
  readonly status: string;
  readonly state: FlowTicketState;
  readonly flowId: string;
  /** The version it is pinned to. `number` is null while this device does not hold it. */
  readonly version: { readonly id: string; readonly number: number | null };
  /** The published version, when it is another one: a person can move the ticket to it. */
  readonly newer: { readonly id: string; readonly number: number } | null;
  readonly stage: FlowStageName;
  /** Its stage's place among the stages where work is done, from 1, and how many there are. */
  readonly place: { readonly index: number; readonly count: number } | null;
  readonly round: number;
  readonly cap: number | null;
  /** The round cap blocked it where it is, until a person allows another round. */
  readonly blockedAtCap: boolean;
  readonly heldBy: string | null;
  /** Who has to act first: who decides where it `needs_you`, who or what unblocks it where it is `blocked`. Null in any other state, and where a block names nobody. */
  readonly waitsOn: string | null;
  /** What has to happen before anyone can take a `blocked` one on, where it is said. */
  readonly unblock: string | null;
  /** When it entered its stage. */
  readonly since: string | null;
  readonly finishedAt: string | null;
  /** Finished as cancelled, by its flow or past it. */
  readonly cancelled: boolean;
  readonly stateVersion: number;
  readonly pullRequests?: readonly RowPullRequest[];
}

export interface FlowTicketsQuery {
  /** One flow's tickets; absent, every flow's. */
  readonly flowId?: string;
  /** The tickets finished since then too: the page's "Finished today". Absent, none. */
  readonly finishedSince?: string;
}

export interface FlowTicketRow extends FlowRow {
  readonly title: string;
  readonly completed_at: string | null;
  readonly cancelled_at: string | null;
  readonly unblock_owner: string | null;
  readonly unblock_action: string | null;
  readonly pickup_hold: string | null;
  readonly gate_owner: string | null;
  readonly flow_id: string;
  readonly flow_version_id: string;
  readonly flow_stage: string;
  readonly flow_round: number;
  readonly flow_cap_extra: number | null;
  readonly flow_state_version: number;
}

/** Every ticket on a flow, in the order of its stages and longest there first. */
export function flowTickets(store: WorkspaceStore, query: FlowTicketsQuery = {}): FlowTicket[] {
  return store.readScope(() => {
    const rows = rowsOf(store, query);
    if (rows.length === 0) return [];
    const pullRequests = store.externalLinks().pullRequests(rows.map(({ id }) => id));
    return ticketsOf(store, rows).map((ticket) => ({ ...ticket, ...pullRequestsOf(pullRequests.get(ticket.id)) }));
  });
}

/** How many tickets wait on a person, by flow. A flow with none is not named. */
export function flowsWaiting(store: WorkspaceStore): Record<string, number> {
  return store.readScope(() => {
    const counts: Record<string, number> = {};
    for (const { state, flowId } of ticketsOf(store, rowsOf(store, {}))) if (state === "needs_you") counts[flowId] = (counts[flowId] ?? 0) + 1;
    return counts;
  });
}

const pullRequestsOf = (linked: Parameters<typeof rowPullRequests>[0]): Pick<FlowTicket, "pullRequests"> => {
  const { pullRequests } = rowPullRequests(linked);
  return pullRequests ? { pullRequests } : {};
};

export function rowsOf(store: WorkspaceStore, { flowId, finishedSince }: FlowTicketsQuery): FlowTicketRow[] {
  const rows = stmt(store.db, `SELECT * FROM issues WHERE flow_id IS NOT NULL AND ($flow IS NULL OR flow_id = $flow)
      AND (status IN (SELECT value FROM json_each($statuses)) OR COALESCE(completed_at, cancelled_at) >= $since) ORDER BY created_at, rowid`)
    .all({ $flow: flowId ?? null, $statuses: JSON.stringify(store.openStatusOrder()), $since: finishedSince ?? null }) as unknown as FlowTicketRow[];
  return rows.filter((row) => onFlow(store, row));
}

interface Version {
  readonly number: number;
  readonly stored: string;
  readonly flow: Flow | null;
}

/** The flows the tickets are on, each read once. */
export const flowReads = (store: WorkspaceStore, rows: readonly FlowTicketRow[]): ReadonlyMap<string, FlowRead> =>
  new Map([...new Set(rows.map((row) => row.flow_id))].map((id) => [id, flowRead(store.db, id)]));

export function ticketsOf(store: WorkspaceStore, rows: readonly FlowTicketRow[], flows = flowReads(store, rows)): FlowTicket[] {
  if (rows.length === 0) return [];
  const ids = rows.map(({ id }) => id);
  const histories = historiesOf(store.db, ids);
  const blockers = store.unresolvedBlockersFor(ids);
  return rows.map((row): FlowTicket => {
    const { version, head } = flows.get(row.flow_id)!;
    const pinned = version(row.flow_version_id);
    const worked = (pinned?.flow?.stages ?? []).filter((stage) => stageRole(stage) === undefined);
    const stage = pinned?.flow?.stages.find(({ id }) => id === row.flow_stage);
    const at = worked.findIndex(({ id }) => id === row.flow_stage);
    const history = histories.get(row.id) ?? [];
    const block = store.categoryOf(row.status) === "blocked" ? capBlockIn({ stage: row.flow_stage, stateVersion: row.flow_state_version }, history) : null;
    const finished = store.isResolvedStatus(row.status);
    const person = !finished && (stage?.kind === "person" || block !== null);
    const stop = finished || person ? null : stopOf(store, row, blockers.get(row.id) ?? []);
    const state: FlowTicketState = finished ? "finished" : person ? "needs_you" : stop ? "blocked" : row.checkout_agent === null ? "waiting" : "working";
    const cap = pinned?.flow ? fieldValue(FLOW_FIELDS.find(({ key }) => key === "roundCap")!, pinned.flow.fields) : null;
    return {
      id: row.id, ref: row.identifier, title: row.title, status: row.status, state, flowId: row.flow_id,
      version: { id: row.flow_version_id, number: pinned?.number ?? null },
      newer: head && head.id !== row.flow_version_id && !finished ? head : null,
      stage: nameOf(row.flow_stage, stage),
      place: at < 0 ? null : { index: at + 1, count: worked.length },
      round: row.flow_round, cap: typeof cap === "number" ? cap + (row.flow_cap_extra ?? 0) : null, blockedAtCap: block !== null,
      heldBy: row.checkout_agent, waitsOn: person ? (block ? block.waitsOn : ownerOf(stage)) || "a person" : stop?.on ?? null, unblock: stop?.action ?? null,
      since: sinceOf(history), finishedAt: finished ? row.completed_at ?? row.cancelled_at : null, cancelled: store.categoryOf(row.status) === "cancelled", stateVersion: row.flow_state_version,
    };
  }).sort(inOrder);
}

/** By stage, longest there first; two that came at the same moment stay as they were. */
export function inOrder(a: Pick<FlowTicket, "place" | "since">, b: Pick<FlowTicket, "place" | "since">): number {
  const [here, there] = [a.since ?? "", b.since ?? ""];
  return (a.place?.index ?? 99) - (b.place?.index ?? 99) || (here < there ? -1 : here > there ? 1 : 0);
}

/** What keeps a ticket from being taken on, other than its flow: a block or a hold somebody wrote on it, a gate of its own, or open tickets it waits for. */
function stopOf(store: WorkspaceStore, row: FlowTicketRow, blockers: readonly string[]): { on: string | null; action: string | null } | null {
  const hold = row.pickup_hold ? (JSON.parse(row.pickup_hold) as { owner?: string; action?: string }) : null;
  if (hold) return { on: hold.owner || null, action: hold.action || null };
  const category = store.categoryOf(row.status);
  if (category === "gated") return { on: row.gate_owner, action: null };
  if (category === "blocked") return { on: row.unblock_owner?.trim() || blockers.join(", ") || null, action: row.unblock_action?.trim() || null };
  // Whoever holds it already works on it whatever it waits for.
  return blockers.length > 0 && row.checkout_agent === null ? { on: blockers.join(", "), action: null } : null;
}

const nameOf = (id: string, stage: StageBlock | undefined): FlowStageName => ({ id, name: stage?.name ?? id, kind: stage?.kind ?? null });
const ownerOf = (stage: StageBlock | undefined): string => (!stage || stage.unknown ? "" : String(stage.fields.owner ?? "").trim());

interface FlowRead {
  readonly version: (id: string) => Version | null;
  readonly head: { readonly id: string; readonly number: number } | null;
}

/** A flow's versions by id, each read once however many tickets are on it, and the published one. */
function flowRead(db: DatabaseSync, flowId: string): FlowRead {
  const held = new Map<string, FlowVersion>(flowVersions(db, flowId).map((version) => [version.versionId, version]));
  const read = new Map<string, Version | null>();
  const version = (id: string): Version | null => {
    if (!read.has(id)) {
      const found = held.get(id);
      read.set(id, found ? { number: found.number, stored: found.stored, flow: readableFlow(found.stored) } : null);
    }
    return read.get(id)!;
  };
  const headId = readFlowRow(db, "flow", flowId)?.headVersionId;
  const head = headId ? held.get(headId) : undefined;
  return { version, head: head ? { id: head.versionId, number: head.number } : null };
}

type Entry = Parameters<typeof capBlockIn>[1][number] & { readonly at: string };

/** What happened to each ticket, without what was refused: one read for all of them. */
function historiesOf(db: DatabaseSync, issueIds: readonly string[]): Map<string, Entry[]> {
  const lines = stmt(db, `SELECT issue_id AS issueId, kind, stage, to_stage AS toStage, state_version AS stateVersion, detail, at
      FROM flow_stage_entries WHERE issue_id IN (SELECT value FROM json_each(?)) AND kind <> 'refused' ORDER BY state_version, at, id`)
    .all(JSON.stringify(issueIds)) as unknown as Array<Omit<Entry, "detail"> & { issueId: string; detail: string | null }>;
  const read = new Map<string, Entry[]>();
  for (const { issueId, detail, ...line } of lines) {
    if (!read.has(issueId)) read.set(issueId, []);
    // Only a cap's line and a move's are asked for theirs.
    read.get(issueId)!.push({ ...line, detail: detail !== null && (line.kind === "cap" || line.kind === "move") ? (JSON.parse(detail) as Entry["detail"]) : null });
  }
  return read;
}

/** When a ticket entered the stage it is at. A move to another version leaves it where it is. */
const sinceOf = (history: readonly Entry[]): string | null =>
  (history.filter(({ kind, stage, toStage }) => kind === "enter" || (toStage !== null && !(kind === "move" && stage === toStage))).at(-1) ?? history[0])?.at ?? null;

// ------------------------------------------------------------------------ one ticket's trail

export interface TrailGate {
  readonly gate: string;
  readonly label: string;
  readonly state: GateState;
  readonly message: string;
  readonly unverified?: true;
}

export interface TrailFinding extends Pick<FindingRecord, "id" | "number" | "disposition" | "ticket" | "note"> {}

/** One line of a ticket's history, with what was recorded on the way to it. */
export interface TrailStep {
  readonly id: string;
  /**
   * `outcome` and `refused`: what was recorded, and whether it took. `cap`: recorded, and blocked by the
   * round cap. `allowed`: a person gave it another round. `move`: a person moved it. `claim`: somebody
   * took it on after its first claim. `release` and `override`: a claim ended, or a status was written,
   * with no outcome.
   */
  readonly kind: "claim" | "outcome" | "refused" | "cap" | "allowed" | "move" | "release" | "override";
  readonly stage: FlowStageName;
  readonly to: FlowStageName | null;
  readonly round: number;
  readonly outcome: string | null;
  /** The round cap was reached with it: it went the stage's way out, or stays. */
  readonly atCap: boolean;
  /** How the diagram draws the way it took. */
  readonly line: "forward" | "back" | "exit" | null;
  readonly actor: string;
  readonly person: boolean;
  readonly session: string | null;
  /** When the ticket entered the stage; null for a line that is not the end of a visit. */
  readonly startedAt: string | null;
  readonly at: string;
  readonly note: string | null;
  readonly gates: readonly TrailGate[];
  readonly checks: readonly Pick<EvidenceRecord, "id" | "command" | "exitCode" | "summary">[];
  /** The reviews it was judged with, and the newest answer to each finding they counted. */
  readonly reviews: readonly Pick<ReviewRecord, "id" | "reviewer" | "actor" | "session" | "verdict" | "findings" | "note">[];
  readonly findings: readonly TrailFinding[];
  /** Of a move: the versions it went between. Of a release or a status write: the statuses. */
  readonly from?: string;
  readonly into?: string;
}

export interface FlowTrail {
  readonly ticket: FlowTicket;
  /** `stored`: the version the ticket is on, as it is written; null while this device does not hold it. */
  readonly flow: { readonly id: string; readonly name: string | null; readonly stored: string | null };
  readonly steps: readonly TrailStep[];
  /** The gates of the stage it is at, as they stand now; null once it is finished, or where they cannot be read. */
  readonly gates: readonly TrailGate[] | null;
  /** What its holder is told, as the command line prints it; null once it is finished. */
  readonly told: string | null;
  /** What a person can record here. Empty unless the ticket waits on one at a person stage. */
  readonly decisions: readonly { readonly outcome: string; readonly kind: string; readonly to: string | null }[];
  /** It is at the round cap, so a person can allow one more. */
  readonly roundsSpent: boolean;
  /** Moving it to the published version: the stage it keeps, or the ones to choose from. */
  readonly move: { readonly version: { readonly id: string; readonly number: number }; readonly keeps: string | null; readonly stages: readonly { readonly id: string; readonly name: string }[] } | null;
}

/** What has happened to a ticket in its flow. Null on no flow. */
export function flowTrail(store: WorkspaceStore, ref: string): FlowTrail | null {
  const { id } = store.getIssue(ref);
  return store.readScope(() => {
    const row = flowRow(store.db, id) as FlowTicketRow;
    if (!onFlow(store, row)) return null;
    const [ticket] = ticketsOf(store, [row]);
    const { version } = flowRead(store.db, row.flow_id);
    const pinned = version(row.flow_version_id);
    const open = ticket!.state !== "finished";
    const head = ticket!.newer && version(ticket!.newer.id);
    const stages = head ? stagesOf(head.flow) : [];
    return {
      ticket: { ...ticket!, ...pullRequestsOf(store.externalLinks().pullRequests([id]).get(id)) },
      flow: { id: row.flow_id, name: pinned?.flow?.name ?? null, stored: pinned?.stored ?? null },
      steps: stepsOf(store, id),
      gates: open ? readable(() => evaluateStageGates(store, id)!.gates.map(gateOf)) : null,
      told: open ? readable(() => stageBlockText(store, id)) : null,
      decisions: open && ticket!.stage.kind === "person" ? readable(() => decisionsOf(store, id)) ?? [] : [],
      roundsSpent: ticket!.state === "needs_you" && ticket!.cap !== null && ticket!.round >= ticket!.cap,
      move: head ? { version: ticket!.newer!, keeps: stages.find((stage) => stage.id === row.flow_stage)?.id ?? null, stages } : null,
    };
  });
}

/** Null for a version this device does not hold yet, or cannot read. */
function readable<T>(read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (error instanceof StapleError && error.code === "unavailable") return null;
    throw error;
  }
}

const decisionsOf = (store: WorkspaceStore, issueId: string): FlowTrail["decisions"] =>
  outcomeChoices(outcomePlace(store, issueId)!, { actor: "", person: { via: "flows" } })
    .filter(({ refusal }) => refusal === null).map(({ name, kind, to }) => ({ outcome: name, kind, to: to?.name ?? null }));

/** What is judged beside the gates, by an outcome itself or for want of a version to read: no block, so the registry has no word for it. */
const CHECK_LABELS: Readonly<Record<string, string>> = { stage: "The ticket's version of the flow", "reviewers-pass": "A pass from every reviewer", "pull-request-merged": "Pull request merged" };
export const gateLabel = (gate: string): string => flowBlock("gate", gate)?.label ?? CHECK_LABELS[gate] ?? gate;
const gateOf = ({ gate, state, message, unverified }: Omit<GateResult, "facts">): TrailGate =>
  ({ gate, label: gateLabel(gate), state, message, ...(unverified ? { unverified } : {}) });

type Line = ReturnType<typeof stageHistory>[number];

/**
 * The path a line took, or would have. One turned at the round cap went by the stage's `escalate` path
 * and keeps the name it was recorded under. Paths of one name are of one kind, and differ in where they
 * lead: that is read from the line, and not from here.
 */
function pathOf({ kind, outcome, detail }: Line, stage: StageBlock | undefined): OutcomeBlock | undefined {
  const turned = kind === "outcome" && detail?.cap !== undefined;
  return stage?.outcomes.find((path) => (turned ? path.kind === "escalate" : outcomeName(path) === outcome));
}

function stepsOf(store: WorkspaceStore, issueId: string): TrailStep[] {
  const history = stageHistory(store.db, issueId);
  const { evidence, findings, reviews } = flowReviewRecords(store.db, issueId);
  const flows = new Map<string, FlowRead>();
  const versionOf = ({ flowId, versionId }: { flowId: string; versionId: string }): Version | null => {
    if (!flows.has(flowId)) flows.set(flowId, flowRead(store.db, flowId));
    return flows.get(flowId)!.version(versionId);
  };
  const stageOf = (line: Line, id: string) => versionOf(line)?.flow?.stages.find((stage) => stage.id === id);
  const versionWords = (place: { flowId: string; versionId: string } | null | undefined): string | undefined => {
    const number = place && versionOf(place)?.number;
    return number ? `v${number}` : undefined;
  };

  let entered: string | null = null;
  return history.flatMap((line): TrailStep[] => {
    const { id, round, outcome, actor, at, note, detail } = line;
    const startedAt = entered;
    if (line.kind === "enter" || (line.toStage !== null && line.kind !== "refused" && !(line.kind === "move" && line.toStage === line.stage))) entered = at;
    if (line.kind === "enter") return [];
    const stage = stageOf(line, line.stage);
    const target = line.toStage === null ? undefined : stageOf(line, line.toStage);
    const taken = pathOf(line, stage);
    const left = (detail?.from ?? null) as { flowId: string; versionId: string } | string | null;
    const recorded = line.kind === "outcome" || line.kind === "refused" || line.kind === "cap";
    const reviewed = new Set(line.reviewIds ?? []);
    const answers = new Map(findings.filter((each) => each.reviewId !== null && reviewed.has(each.reviewId)).map((each) => [`${each.reviewId}#${each.number}`, each]));
    return [{
      id, kind: line.kind === "cap" && line.outcome === null ? "allowed" : line.kind,
      stage: nameOf(line.stage, stage), to: line.toStage === null ? null : nameOf(line.toStage, target),
      round, outcome, line: taken && !taken.unknown ? outcomeLine(taken, target) : null,
      atCap: detail?.cap !== undefined, actor, person: detail?.person !== undefined || line.kind === "move", session: stageStamp(line).session,
      startedAt: recorded ? startedAt : null, at, note,
      gates: ((line.gates ?? []) as unknown as GateResult[]).map(gateOf),
      checks: evidence.filter((each) => line.evidenceIds?.includes(each.id)).map(({ id: key, command, exitCode, summary }) => ({ id: key, command, exitCode, summary })),
      reviews: line.kind === "refused" ? [] : reviews.filter((each) => reviewed.has(each.id))
        .map(({ id: key, reviewer, actor: by, session: from, verdict, findings: count, note: said }) => ({ id: key, reviewer, actor: by, session: from, verdict, findings: count, note: said })),
      findings: line.kind === "refused" ? [] : [...answers.values()].map(({ id: key, number, disposition, ticket, note: said }) => ({ id: key, number, disposition, ticket, note: said })),
      ...(line.kind === "move" ? { from: versionWords(typeof left === "string" ? null : left), into: versionWords(line) } : {}),
      ...(line.kind === "release" || line.kind === "override" ? { from: String(detail?.from ?? ""), into: String(detail?.to ?? "") } : {}),
    }];
  });
}
