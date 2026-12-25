/**
 * The tickets on a workspace's flows as a page shows them, and what happened to one of them, stage by
 * stage. Reads only: a place is changed by an outcome (`flow-outcomes.ts`) or a move (`flow-moves.ts`).
 *
 * A ticket's state is about who has to act next, which is not its status:
 *
 *   needs_you   a person: it is at a person stage, or its round cap blocked it.
 *   working     whoever holds it.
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
import { flowVersions, readFlowRow, stageHistory, ticketFlowState, type FlowVersion } from "./flow-records.js";
import { stageBlockText } from "./flow-stage-block.js";
import { fieldValue } from "./flows/fields.js";
import type { GateState } from "./flows/gates.js";
import type { Flow, StageBlock } from "./flows/model.js";
import { flowBlock, FLOW_FIELDS } from "./flows/registry.js";
import { outcomeName, stageRole } from "./flows/validate.js";
import { rowPullRequests, type RowPullRequest } from "./integrations/pr-discovery.js";
import { evaluateStageGates, type GateResult } from "./stage-gates.js";
import type { WorkspaceStore } from "./store.js";
import { flowRow, onFlow, readableFlow, type FlowRow } from "./ticket-flow.js";
import { StapleError } from "./types.js";

export type FlowTicketState = "needs_you" | "working" | "waiting" | "finished";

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
  /** Who has to decide, as the flow names them; null unless the state is `needs_you`. */
  readonly waitsOn: string | null;
  /** When it entered its stage. */
  readonly since: string | null;
  readonly finishedAt: string | null;
  readonly stateVersion: number;
  readonly pullRequests?: readonly RowPullRequest[];
}

export interface FlowTicketsQuery {
  /** One flow's tickets; absent, every flow's. */
  readonly flowId?: string;
  /** The tickets finished since then too: the page's "Finished today". Absent, none. */
  readonly finishedSince?: string;
}

interface Row extends FlowRow {
  readonly title: string;
  readonly completed_at: string | null;
  readonly cancelled_at: string | null;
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

function rowsOf(store: WorkspaceStore, { flowId, finishedSince }: FlowTicketsQuery): Row[] {
  const rows = stmt(store.db, `SELECT * FROM issues WHERE flow_id IS NOT NULL AND (?1 IS NULL OR flow_id = ?1)
      AND (status IN (SELECT value FROM json_each(?2)) OR COALESCE(completed_at, cancelled_at) >= ?3) ORDER BY created_at, rowid`)
    .all(flowId ?? null, JSON.stringify(store.openStatusOrder()), finishedSince ?? null) as unknown as Row[];
  return rows.filter(onFlow);
}

interface Version {
  readonly number: number;
  readonly flow: Flow | null;
}

function ticketsOf(store: WorkspaceStore, rows: readonly Row[]): FlowTicket[] {
  if (rows.length === 0) return [];
  const flows = new Map([...new Set(rows.map((row) => row.flow_id))].map((id) => [id, flowRead(store.db, id)]));
  const arrivals = arrivalsOf(store.db, rows.map(({ id }) => id));
  return rows.map((row): FlowTicket => {
    const { version, head } = flows.get(row.flow_id)!;
    const pinned = version(row.flow_version_id);
    const worked = (pinned?.flow?.stages ?? []).filter((stage) => stageRole(stage) === undefined);
    const stage = pinned?.flow?.stages.find(({ id }) => id === row.flow_stage);
    const at = worked.findIndex(({ id }) => id === row.flow_stage);
    const { since, capped } = arrivals.get(row.id) ?? { since: null, capped: null };
    const blockedAtCap = capped !== null && store.categoryOf(row.status) === "blocked";
    const finished = store.isResolvedStatus(row.status);
    const state: FlowTicketState = finished ? "finished" : stage?.kind === "person" || blockedAtCap ? "needs_you" : row.checkout_agent === null ? "waiting" : "working";
    const cap = pinned?.flow ? fieldValue(FLOW_FIELDS.find(({ key }) => key === "roundCap")!, pinned.flow.fields) : null;
    return {
      id: row.id, ref: row.identifier, title: row.title, status: row.status, state, flowId: row.flow_id,
      version: { id: row.flow_version_id, number: pinned?.number ?? null },
      newer: head && head.id !== row.flow_version_id && !finished ? head : null,
      stage: nameOf(row.flow_stage, stage),
      place: at < 0 ? null : { index: at + 1, count: worked.length },
      round: row.flow_round, cap: typeof cap === "number" ? cap + (row.flow_cap_extra ?? 0) : null, blockedAtCap,
      heldBy: row.checkout_agent, waitsOn: state === "needs_you" ? (blockedAtCap ? capped : ownerOf(stage)) || "a person" : null,
      since, finishedAt: finished ? row.completed_at ?? row.cancelled_at : null, stateVersion: row.flow_state_version,
    };
  }).sort((a, b) => (a.place?.index ?? 99) - (b.place?.index ?? 99) || ((a.since ?? "") < (b.since ?? "") ? -1 : 1));
}

const nameOf = (id: string, stage: StageBlock | undefined): FlowStageName => ({ id, name: stage?.name ?? id, kind: stage?.kind ?? null });
const ownerOf = (stage: StageBlock | undefined): string => (!stage || stage.unknown ? "" : String(stage.fields.owner ?? "").trim());

/** A flow's versions by id, each read once however many tickets are on it, and the published one. */
function flowRead(db: DatabaseSync, flowId: string): { version: (id: string) => Version | null; head: { id: string; number: number } | null } {
  const held = new Map<string, FlowVersion>(flowVersions(db, flowId).map((version) => [version.versionId, version]));
  const read = new Map<string, Version | null>();
  const version = (id: string): Version | null => {
    if (!read.has(id)) {
      const found = held.get(id);
      read.set(id, found ? { number: found.number, flow: readableFlow(found.stored) } : null);
    }
    return read.get(id)!;
  };
  const headId = readFlowRow(db, "flow", flowId)?.headVersionId;
  const head = headId ? held.get(headId) : undefined;
  return { version, head: head ? { id: head.versionId, number: head.number } : null };
}

/** When each ticket entered the stage it is at, and who the round cap blocked it on. A move to another version leaves it where it is. */
function arrivalsOf(db: DatabaseSync, issueIds: readonly string[]): Map<string, { since: string | null; capped: string | null }> {
  const lines = stmt(db, `SELECT issue_id AS issueId, kind, stage, to_stage AS toStage, at, json_extract(detail, '$.cap.rounds') AS cap, json_extract(detail, '$.cap.waitsOn') AS waitsOn
      FROM flow_stage_entries WHERE issue_id IN (SELECT value FROM json_each(?)) AND (kind IN ('enter', 'cap') OR (to_stage IS NOT NULL AND kind <> 'refused')) ORDER BY state_version, at, id`)
    .all(JSON.stringify(issueIds)) as unknown as Array<{ issueId: string; kind: string; stage: string; toStage: string | null; at: string; cap: number | null; waitsOn: string | null }>;
  const read = new Map<string, { since: string | null; capped: string | null }>();
  for (const { issueId, kind, stage, toStage, at, cap, waitsOn } of lines) {
    const held = read.get(issueId) ?? { since: null, capped: null };
    const arrives = kind === "enter" || (toStage !== null && !(kind === "move" && stage === toStage));
    read.set(issueId, {
      since: arrives || held.since === null ? at : held.since,
      // A person who moves it to another version leaves it blocked.
      capped: kind === "move" ? held.capped : kind === "cap" && toStage === null && cap !== null ? waitsOn ?? "" : null,
    });
  }
  return read;
}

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
   * round cap. `allowed`: a person gave it another round. `move`: a person moved it. `release` and
   * `override`: a claim ended, or a status was written, with no outcome.
   */
  readonly kind: "outcome" | "refused" | "cap" | "allowed" | "move" | "release" | "override";
  readonly stage: FlowStageName;
  readonly to: FlowStageName | null;
  readonly round: number;
  readonly outcome: string | null;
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
  readonly flow: { readonly id: string; readonly name: string | null };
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
    const row = flowRow(store.db, id) as Row;
    if (!onFlow(row)) return null;
    const [ticket] = ticketsOf(store, [row]);
    const { version } = flowRead(store.db, row.flow_id);
    const open = ticket!.state !== "finished";
    const head = ticket!.newer && version(ticket!.newer.id);
    const stages = head ? stagesOf(head.flow) : [];
    return {
      ticket: { ...ticket!, ...pullRequestsOf(store.externalLinks().pullRequests([id]).get(id)) },
      flow: { id: row.flow_id, name: version(row.flow_version_id)?.flow?.name ?? null },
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

/** What an outcome asked itself, beside the gates: it is no block, so the registry has no word for it. */
const CHECK_LABELS: Readonly<Record<string, string>> = { "reviewers-pass": "Every reviewer passed it", "pull-request-merged": "Pull request merged" };
const gateOf = ({ gate, state, message, unverified }: Omit<GateResult, "facts">): TrailGate =>
  ({ gate, label: flowBlock("gate", gate)?.label ?? CHECK_LABELS[gate] ?? gate, state, message, ...(unverified ? { unverified } : {}) });

type Line = ReturnType<typeof stageHistory>[number];

function stepsOf(store: WorkspaceStore, issueId: string): TrailStep[] {
  const history = stageHistory(store.db, issueId);
  const { evidence, findings, reviews } = flowReviewRecords(store.db, issueId);
  const flows = new Map<string, ReturnType<typeof flowRead>>();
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
    const { id, round, outcome, actor, session, at, note, detail } = line;
    const startedAt = entered;
    if (line.kind === "enter" || (line.toStage !== null && line.kind !== "refused" && !(line.kind === "move" && line.toStage === line.stage))) entered = at;
    if (line.kind === "enter") return [];
    const stage = stageOf(line, line.stage);
    const taken = stage?.outcomes.find((path) => outcomeName(path) === outcome);
    const left = (detail?.from ?? null) as { flowId: string; versionId: string } | string | null;
    const recorded = line.kind === "outcome" || line.kind === "refused" || line.kind === "cap";
    const reviewed = new Set(line.reviewIds ?? []);
    const answers = new Map(findings.filter((each) => each.reviewId !== null && reviewed.has(each.reviewId)).map((each) => [`${each.reviewId}#${each.number}`, each]));
    return [{
      id, kind: line.kind === "cap" && detail?.allowed !== undefined ? "allowed" : line.kind,
      stage: nameOf(line.stage, stage), to: line.toStage === null ? null : nameOf(line.toStage, stageOf(line, line.toStage)),
      round, outcome, line: taken && !taken.unknown ? flowBlock("outcome", taken.kind)?.line ?? null : null,
      actor, person: detail?.person !== undefined || line.kind === "move", session: stageStamp(line).session,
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
