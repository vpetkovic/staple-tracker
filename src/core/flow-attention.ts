/**
 * What a flow leaves to a person, as rows of the attention list (`attention.ts`): a ticket that waits
 * on one at its stage, or at its round cap, and a version an agent proposed. Reads only. A row carries
 * what its surface shows when it is opened, and what can be decided there; the decisions themselves are
 * `flow-outcomes.ts` and `flow-actions.ts`.
 *
 * A workspace whose tickets are on no flow and that has none of its own costs two statements and
 * lists nothing.
 */
import { stmt } from "./db.js";
import { flowChanges, type FlowChanges } from "./flow-changes.js";
import { flowReviewRecords, type TicketRecords } from "./flow-evidence.js";
import { outcomeChoices, outcomePlace } from "./flow-outcomes.js";
import { flowProposals, flowVersions, isRetired, listFlows, readFlowRow, stageHistory, versionEntityId } from "./flow-records.js";
import type { GateState } from "./flows/gates.js";
import type { Flow } from "./flows/model.js";
import { flowBlock } from "./flows/registry.js";
import { rowPullRequests, type RowPullRequest } from "./integrations/pr-discovery.js";
import { evaluateStageGates } from "./stage-gates.js";
import type { WorkspaceStore } from "./store.js";
import { capBlock, onFlow, readableFlow, type FlowRow } from "./ticket-flow.js";
import { StapleError } from "./types.js";

/** One thing a person can record of a stage. */
export interface StageDecision {
  /** The outcome's name, as `staple flow record` takes it. */
  readonly outcome: string;
  /** `Approve`, `Send back to Build`. */
  readonly label: string;
  /** It sends the ticket back, which takes a note. */
  readonly back: boolean;
}

/** A ticket that waits on a person, and what they decide by. */
export interface AttentionStage {
  /** The stage's name. */
  readonly name: string;
  readonly flow: string;
  /** Null while this device does not hold the version. */
  readonly version: number | null;
  /** Who decides, as the flow names them. */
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
  /** The stage's gates but the decision itself. One that is not met holds an approval. */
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

type OpenRow = FlowRow & { readonly title: string; readonly flow_id: string; readonly flow_version_id: string; readonly flow_stage: string };

/** The open tickets that wait on a person at their stage, by id. One whose version is not here cannot say so, and is listed by its status. */
export function stagesReached(store: WorkspaceStore): Map<string, StageAttention> {
  const rows = (stmt(store.db, "SELECT * FROM issues WHERE flow_id IS NOT NULL AND status IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid")
    .all(JSON.stringify(store.openStatusOrder())) as unknown as OpenRow[]).filter(onFlow);
  const flows = new Map<string, Flow | null>();
  const pinned = ({ flow_id, flow_version_id }: OpenRow): Flow | null => {
    const id = versionEntityId(flow_id, flow_version_id);
    if (!flows.has(id)) flows.set(id, readableFlow(readFlowRow(store.db, "flowVersion", id)?.stored ?? ""));
    return flows.get(id)!;
  };
  return new Map(rows.flatMap((row) => {
    const persons = pinned(row)?.stages.find(({ id }) => id === row.flow_stage)?.kind === "person";
    const reached = persons || capBlock(store, row) ? stageReached(store, row) : null;
    return reached ? [[row.id, reached] as const] : [];
  }));
}

function stageReached(store: WorkspaceStore, row: OpenRow): StageAttention | null {
  let place: ReturnType<typeof outcomePlace>;
  try {
    place = outcomePlace(store, row.id);
  } catch (error) {
    if (error instanceof StapleError) return null;
    throw error;
  }
  const { at, stage, capped } = place!;
  const lines = stageHistory(store.db, row.id).filter(({ kind }) => kind !== "refused");
  // What brought it here: the block at the cap, or else its last arrival. A move between versions that both have the stage is none.
  const entry = lines.filter(({ kind, stage: from, toStage }) =>
    capped ? kind === "cap" && toStage === null && from === at.stage : kind === "enter" || (toStage === at.stage && !(kind === "move" && from === toStage))).at(-1);
  const records = flowReviewRecords(store.db, row.id);
  const cap = entry?.detail?.cap as { rounds: number } | undefined;
  const stageName = (id: string) => place!.flow.stages.find((each) => each.id === id)?.name ?? id;
  const atCap = at.cap !== null && at.round >= at.cap;
  const person = stage.kind === "person";
  const setting = (key: string): string => (stage.unknown ? "" : String(stage.fields[key] ?? "").trim());

  return {
    id: `${row.id}@${entry?.id ?? at.stateVersion}`, ref: row.identifier, title: row.title,
    detail: cap && atCap ? `reached the round cap at ${stageName(entry!.stage)} (${entry!.round} of ${cap.rounds})` : [`reached ${stage.name}`, ...(entry ? [passedWords(entry, stageName(entry.stage), cap !== undefined, records.reviews)] : [])].filter(Boolean).join(" · "),
    since: entry?.at ?? row.started_at ?? "",
    stage: {
      name: stage.name, flow: at.name ?? "", version: at.number,
      owner: capped?.waitsOn || (person ? setting("owner") : "") || "a person", asked: person ? setting("instructions") || null : null,
      note: entry?.note ?? null, round: at.round, cap: at.cap, atCap, stateVersion: at.stateVersion,
      gates: evaluateStageGates(store, row.id)!.gates.filter(({ gate }) => gate !== "person-decision")
        .map(({ gate, state, message }) => ({ gate, label: flowBlock("gate", gate)?.label ?? gate, state, message })),
      pullRequests: rowPullRequests(store.externalLinks().pullRequests([row.id]).get(row.id)).pullRequests ?? [],
      openFindings: openFindings(records), decisions: person ? decisionsAt(place!) : [],
    },
  };
}

function openFindings({ reviews, findings }: TicketRecords): number {
  return reviews.reduce((open, { id, findings: count }) => open + (count ?? 0) - new Set(findings.filter(({ reviewId }) => reviewId === id).map(({ number }) => number)).size, 0);
}

/** `Review passed in round 1, by codex`: what the ticket came from, and who judged it there or else who recorded it. */
function passedWords({ kind, outcome, round, actor, conditions, reviewIds }: ReturnType<typeof stageHistory>[number], from: string, cap: boolean, reviews: TicketRecords["reviews"]): string {
  if (cap) return `past the round cap at ${from}`;
  if (kind === "move") return `moved here by ${actor}`;
  if (kind === "override") return `reopened by ${actor}`;
  if (kind !== "outcome") return "";
  // The last path that was tried is the one it took.
  const forward = flowBlock("outcome", String(conditions?.at(-1)?.kind))?.line === "forward";
  if (!forward) return `${from} ended with ${outcome}, by ${actor}`;
  return `${from} passed in round ${round}, by ${reviews.filter(({ id }) => reviewIds?.includes(id)).at(-1)?.actor ?? actor}`;
}

function decisionsAt(place: NonNullable<ReturnType<typeof outcomePlace>>): StageDecision[] {
  const choices = outcomeChoices(place, { actor: "", person: { via: "ui" } }).filter(({ to, refusal }) => to !== null && refusal === null);
  const approvals = choices.filter(({ kind }) => kind === "pass").length;
  return choices.map(({ name, kind, to }) => ({
    outcome: name, back: kind === "send_back",
    label: kind === "send_back" ? `Send back to ${to!.name}` : kind === "pass" ? (approvals === 1 ? "Approve" : `Approve as ${name}`) : kind === "merged" ? "Record merged" : `Record ${name}`,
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
      const base = versions.find(({ versionId }) => versionId === proposal.baseVersionId);
      const changes = flowChanges(base ? readableFlow(base.stored) : null, readableFlow(proposal.stored));
      return {
        id: proposal.id, title: `${proposal.proposedBy} proposes v${next}`, detail: [proposal.note?.trim().split("\n")[0], changes.summary].filter(Boolean).join(" · "), since: proposal.createdAt,
        proposal: { flowId: flow.id, flow: name, proposalId: proposal.id, by: proposal.proposedBy, note: proposal.note, stale: proposal.baseVersionId !== flow.headVersionId, ...changes },
      };
    });
  });
}
