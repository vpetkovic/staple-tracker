/**
 * What a flow leaves to a person, as rows of the attention list (`attention.ts`): a ticket that waits
 * on one at its stage, or at its round cap, and a version an agent proposed. Reads only. A row carries
 * what its surface shows when it is opened, and what can be decided there; the decisions themselves are
 * `flow-outcomes.ts` and `flow-actions.ts`.
 *
 * A workspace whose tickets are on no flow and that has none of its own costs two statements and
 * lists nothing. Another costs the same few statements however many tickets wait
 * (`test/flow-attention-cost.test.ts`).
 */
import { stmt } from "./db.js";
import { flowChanges, type FlowChanges } from "./flow-changes.js";
import type { TicketRecords } from "./flow-evidence.js";
import { approvalAt, outcomeChoices } from "./flow-outcomes.js";
import { flowProposals, flowStateIn, flowVersions, isRetired, listFlows } from "./flow-records.js";
import type { GateState } from "./flows/gates.js";
import type { Stage } from "./flows/model.js";
import { flowBlock } from "./flows/registry.js";
import { rowPullRequests, type RowPullRequest } from "./integrations/pr-discovery.js";
import { judgeStage } from "./stage-gates.js";
import { stageReads, type StageReads, type StageRow } from "./stage-reads.js";
import type { WorkspaceStore } from "./store.js";
import { arrives, capBlockIn, factsOf, onFlow, readableFlow, roundsOf, stays, type StageLine } from "./ticket-flow.js";

/** One thing a person can record of a stage. */
export interface StageDecision {
  /** The outcome's name, as `staple flow record` takes it. */
  readonly outcome: string;
  /** `Approve`, `Send back to Build`. */
  readonly label: string;
  /** It sends the ticket back, which takes a note. */
  readonly back: boolean;
  /** It is what approving the ticket means there. None is where a stage has several ways to pass it, or none: a person says which. */
  readonly approves?: true;
}

/** Who decides where the flow names nobody. */
export const SOMEBODY = "a person";

/** A ticket that waits on a person, and what they decide by. */
export interface AttentionStage {
  /** The stage's name. */
  readonly name: string;
  readonly flow: string;
  readonly version: number;
  /** Who decides, as the flow names them, or `SOMEBODY`. */
  readonly owner: string;
  /** What the flow asks of them there. */
  readonly asked: string | null;
  /** What whoever brought it here said. */
  readonly note: string | null;
  readonly round: number;
  readonly cap: number | null;
  /** Its rounds are used up: a person can allow one more, and sending it back takes that one. */
  readonly atCap: boolean;
  /** The ticket's `stateVersion`, which a decision names. */
  readonly stateVersion: number;
  /** The stage's gates but the decision itself. One that is not met holds an approval, so there are none where there is nothing to approve. */
  readonly gates: ReadonlyArray<{ readonly gate: string; readonly label: string; readonly state: GateState; readonly message: string }>;
  readonly pullRequests: readonly RowPullRequest[];
  /** Findings of its reviews that nobody has classified. */
  readonly openFindings: number;
  /** None for a ticket the cap blocked where an agent works: only another round takes it on. */
  readonly decisions: readonly StageDecision[];
}

/** A version an agent proposed, and what it would change. */
export interface AttentionProposal extends FlowChanges {
  readonly flowId: string;
  readonly flow: string;
  readonly proposalId: string;
  readonly by: string;
  /** Why, in the words of whoever proposed it. */
  readonly note: string | null;
  /** Another version was published since it was made. */
  readonly stale: boolean;
}

interface FlowAttention {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly since: string;
}
export interface StageAttention extends FlowAttention {
  readonly ref: string;
  readonly stage: AttentionStage;
}
export interface ProposalAttention extends FlowAttention {
  readonly proposal: AttentionProposal;
}

/** The open tickets that wait on a person at their stage, by id. One whose version is not here cannot say so, and is listed by its status. */
export function stagesReached(store: WorkspaceStore): Map<string, StageAttention> {
  return store.readScope(() => {
    const rows = (stmt(store.db, "SELECT * FROM issues WHERE flow_id IS NOT NULL AND status IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid")
      .all(JSON.stringify(store.openStatusOrder())) as unknown as OpenRow[]).filter((row) => onFlow(store, row));
    if (rows.length === 0) return new Map();
    const versions = stageReads(store, rows);
    const stageOf = (row: OpenRow) => versions.flow(row.flow_id, row.flow_version_id)?.stages.find(({ id }) => id === row.flow_stage);
    // The rest is read of the few that can be waiting: at a person's stage, or blocked, as the cap leaves one.
    const waiting = rows.filter((row) => stageOf(row)?.kind === "person" || (stageOf(row) && store.categoryOf(row.status) === "blocked"));
    const reads = stageReads(store, waiting);
    return new Map(waiting.flatMap((row) => {
      const flow = versions.flow(row.flow_id, row.flow_version_id)!;
      const stage = stageOf(row)!;
      const capped = store.categoryOf(row.status) === "blocked" ? capBlockIn({ stage: row.flow_stage, stateVersion: row.flow_state_version }, reads.history(row.id)) : null;
      if (stage.unknown || (stage.kind !== "person" && !capped)) return [];
      return [[row.id, stageReached(store, row, reads, { row, flow, stage, facts: factsOf(row), capped }, versions.version(row.flow_id, row.flow_version_id)!.number)] as const];
    }));
  });
}

type OpenRow = StageRow & { readonly title: string };
type Place = Parameters<typeof outcomeChoices>[0] & { readonly stage: Stage };

function stageReached(store: WorkspaceStore, row: OpenRow, reads: StageReads, place: Place, version: number): StageAttention {
  const { flow, stage, capped } = place;
  const at = flowStateIn(row);
  const [round, cap] = [at.flowRound!, roundsOf(flow, at)];
  // What brought it here: the block at the cap, or else its last arrival.
  const entry = reads.history(row.id).filter((line) =>
    capped ? line.kind === "cap" && line.toStage === null && line.stage === stage.id : arrives(line) && (line.toStage ?? line.stage) === stage.id && !stays(line)).at(-1);
  const records = reads.records(row.id);
  const reached = entry?.detail?.cap as { rounds: number } | undefined;
  const stageName = (id: string) => flow.stages.find((each) => each.id === id)?.name ?? id;
  const atCap = cap !== null && round >= cap;
  const how = entry && passedWords(entry, stageName(entry.stage), reached !== undefined, records.reviews);
  const person = stage.kind === "person";
  const setting = (key: string): string => String(stage.fields[key] ?? "").trim();

  return {
    id: `${row.id}@${entry?.id ?? at.flowStateVersion}`, ref: row.identifier, title: row.title,
    detail: reached && atCap ? `reached the round cap at ${stageName(entry!.stage)} (${entry!.round} of ${reached.rounds})` : `reached ${stage.name}${how ? ` · ${how}` : ""}`,
    since: entry?.at ?? row.started_at ?? "",
    stage: {
      name: stage.name, flow: flow.name, version,
      owner: capped?.waitsOn || (person ? setting("owner") : "") || SOMEBODY, asked: person ? setting("instructions") || null : null,
      note: entry?.note ?? null, round, cap, atCap, stateVersion: at.flowStateVersion!,
      gates: !person ? [] : judgeStage(store, row, reads).gates.filter(({ gate }) => gate !== "person-decision")
        .map(({ gate, state, message }) => ({ gate, label: flowBlock("gate", gate)?.label ?? gate, state, message })),
      pullRequests: rowPullRequests(reads.pullRequests(row.id)).pullRequests ?? [],
      openFindings: openFindings(records), decisions: person ? decisionsAt(place) : [],
    },
  };
}

/** A finding is counted by its number, from 1 to as many as its review said it had. */
function openFindings({ reviews, findings }: TicketRecords): number {
  return reviews.reduce((open, { id, findings: count }) => {
    const answered = new Set(findings.flatMap(({ reviewId, number }) => (reviewId === id && number !== null && number >= 1 && number <= (count ?? 0) ? [number] : [])));
    return open + (count ?? 0) - answered.size;
  }, 0);
}

/** `Review passed in round 1, by codex`: what the ticket came from, and who judged it there or else who recorded it. */
function passedWords({ kind, outcome, round, actor, conditions, reviewIds }: StageLine, from: string, cap: boolean, reviews: TicketRecords["reviews"]): string {
  if (cap) return `past the round cap at ${from}`;
  if (kind === "move") return `moved here by ${actor}`;
  if (kind === "override") return `reopened by ${actor}`;
  if (kind !== "outcome") return "";
  // The last path that was tried is the one it took.
  const forward = flowBlock("outcome", String(conditions?.at(-1)?.kind))?.line === "forward";
  if (!forward) return `${from} ended with ${outcome}, by ${actor}`;
  return `${from} passed in round ${round}, by ${reviews.filter(({ id }) => reviewIds?.includes(id)).at(-1)?.actor ?? actor}`;
}

function decisionsAt(place: Place): StageDecision[] {
  const approval = approvalAt(place.stage);
  return outcomeChoices(place, { actor: "", person: { via: "ui" } }).filter(({ to, refusal }) => to !== null && refusal === null).map(({ name, kind, to }) => ({
    outcome: name, back: kind === "send_back", ...(name === approval ? { approves: true as const } : {}),
    label: name === approval ? "Approve" : kind === "send_back" ? `Send back to ${to!.name}` : kind === "pass" ? `Approve as ${name}` : kind === "merged" ? "Record merged" : `Record ${name}`,
  }));
}

/** The proposals that wait on a person, those of a removed flow left out. */
export function proposalsWaiting(store: WorkspaceStore): ProposalAttention[] {
  return listFlows(store.db).filter((flow) => !isRetired(store.db, flow)).flatMap((flow) => {
    const waiting = flowProposals(store.db, flow.id).filter(({ decision }) => decision === null);
    if (waiting.length === 0) return [];
    const versions = flowVersions(store.db, flow.id);
    const name = flow.name ?? `The flow ${flow.id.slice(0, 8)}`;
    const next = Math.max(0, ...versions.map(({ number }) => number)) + 1;
    return waiting.map((proposal): ProposalAttention => {
      const base = readableFlow(versions.find(({ versionId }) => versionId === proposal.baseVersionId)?.stored ?? "");
      const changes = flowChanges(proposal.baseVersionId === null ? null : base ?? "unread", readableFlow(proposal.stored));
      return {
        id: proposal.id, title: `${proposal.proposedBy} proposes v${next}`, detail: [proposal.note?.trim().split("\n")[0], changes.summary].filter(Boolean).join(" · "), since: proposal.createdAt,
        proposal: { flowId: flow.id, flow: name, proposalId: proposal.id, by: proposal.proposedBy, note: proposal.note, stale: proposal.baseVersionId !== flow.headVersionId, ...changes },
      };
    });
  });
}
