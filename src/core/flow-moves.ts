/**
 * Moving tickets to another version of a flow, which only a person does (`flow-actions.ts`): one at
 * a time, or with the publish that makes the version.
 *
 * A ticket keeps its stage where the new version has a stage of that id, and its round either way.
 * Where it has none, the person says which stage it goes to: nothing is guessed. A ticket that is
 * finished keeps its version for good, and one nobody has started gets its version when it is
 * claimed. Work that began before any flow applied is on none, and a move is how it gets on one.
 * One moved to a stage that waits on a person waits there as one an outcome took there does: nobody
 * holds it, and its status says so. One in review that is moved to an agent's stage is ready to claim.
 */
import { insertEvent } from "./event-log.js";
import { ticketFlowState } from "./flow-records.js";
import { categoryAt } from "./flow-outcomes.js";
import { FLOWLESS_KINDS, resolveFlow, type FlowTrial, type PublishedFlow } from "./flow-resolution.js";
import type { Flow } from "./flows/model.js";
import { stageRole } from "./flows/validate.js";
import type { WorkspaceStore } from "./store.js";
import { everStarted, movePlace, onFlow, placeName, placeWords, readableFlow, versionWords, flowRow, type FlowPlaceName, type FlowRow } from "./ticket-flow.js";
import { StapleError } from "./types.js";

export interface MoveRequest {
  readonly ref: string;
  /** The stage it goes to, where the version has none of the ticket's. */
  readonly stage?: string;
  /** What the caller read it at; 0 on no flow. A ticket that moved since is refused. */
  readonly stateVersion: number;
}

/** A ticket a version could take, and what would become of it. */
export interface MovableTicket {
  readonly ref: string;
  readonly title: string;
  readonly status: string;
  readonly heldBy: string | null;
  /** Null while it is on no flow. */
  readonly from: FlowPlaceName | null;
  readonly round: number;
  readonly stateVersion: number;
  /** The stage it would keep; null when a person has to choose one. */
  readonly to: string | null;
}

export interface MovedTicket {
  readonly ref: string;
  readonly heldBy: string | null;
  readonly from: FlowPlaceName | null;
  readonly to: FlowPlaceName;
  readonly round: number;
  readonly stateVersion: number;
}

type StageName = { readonly id: string; readonly name: string };

/** The stages a ticket can be at: all but where a claim enters and where it is finished. */
export const stagesOf = (flow: Flow | null): StageName[] =>
  (flow?.stages ?? []).filter((stage) => stageRole(stage) === undefined).map(({ id, name }) => ({ id, name }));

/** Every ticket `trial` could take once it is published: those on its flow at another version, and those that would follow it. */
export function movableTickets(store: WorkspaceStore, trial: FlowTrial): { stages: StageName[]; tickets: MovableTicket[] } {
  const { flowId, versionId, stored } = trial.flow;
  const stages = stagesOf(readableFlow(stored));
  const open = store.db.prepare(`SELECT * FROM issues WHERE status IN (SELECT value FROM json_each(?)) ORDER BY created_at, rowid`)
    .all(JSON.stringify(store.openStatusOrder())) as unknown as FlowRow[];
  const tickets = open.flatMap((row): MovableTicket[] => {
    const at = ticketFlowState(store.db, row.id)!;
    if (refusal(store, row) !== null || at.flowVersionId === versionId && at.flowId === flowId) return [];
    if (at.flowId !== flowId && resolveFlow(store, row.id, trial).flow?.flowId !== flowId) return [];
    const { title } = store.getIssue(row.id);
    return [{
      ref: row.identifier, title, status: row.status, heldBy: row.checkout_agent,
      from: at.flowId === null ? null : placeName(store.db, at.flowId, at.flowVersionId!, at.flowStage!),
      round: at.flowRound ?? 1, stateVersion: at.flowStateVersion ?? 0,
      to: stages.find(({ id }) => id === at.flowStage)?.id ?? null,
    }];
  });
  return { stages, tickets };
}

/** Why a ticket moves to no version at all; null when it can. */
function refusal(store: WorkspaceStore, row: FlowRow & { readonly derived_status?: string | null }): string | null {
  if (row.voided_at) return "was voided";
  if (FLOWLESS_KINDS.includes(row.kind)) return "holds work and follows no flow itself";
  if (store.isResolvedStatus(row.status)) return `is ${row.status}, and a finished ticket keeps the version it was finished under`;
  if (onFlow(store, row)) return null;
  if (!everStarted(store, row)) return "has not been started. It gets the version in effect when it is";
  // A parent whose status its children give it: nobody works it.
  return row.checkout_agent === null && row.derived_status === row.status ? "is only worked through the tickets in it" : null;
}

/** Move one ticket to `target`, a published version its flow or the flow it would follow has. */
export function moveTicket(store: WorkspaceStore, { ref, stage, stateVersion }: MoveRequest, target: PublishedFlow, actor: string): MovedTicket {
  const { id, identifier } = store.writeTarget(ref);
  const row = flowRow(store.db, id);
  const at = ticketFlowState(store.db, id)!;
  const from = at.flowId === null ? null : placeName(store.db, at.flowId, at.flowVersionId!, at.flowStage!);
  const why = refusal(store, row);
  if (why !== null) throw new StapleError("conflict", `${identifier} ${why}.`, { ref: identifier, status: row.status });
  if (stateVersion !== (at.flowStateVersion ?? 0)) {
    throw new StapleError("revision_conflict", `${identifier} moved since you read it: it is ${from ? `at ${placeWords(from)}` : "on no flow"} now. Look at it again. Nothing was changed.`, { ref: identifier, from, stateVersion: at.flowStateVersion ?? 0, read: stateVersion });
  }
  if (at.flowId !== target.flowId && resolveFlow(store, id).flow?.flowId !== target.flowId) {
    throw new StapleError("validation", `${identifier} neither is on ${target.name} nor would follow it. Say where the flow applies first: \`staple flow scope\`.`, { ref: identifier, flowId: target.flowId });
  }
  if (at.flowId === target.flowId && at.flowVersionId === target.versionId) throw new StapleError("validation", `${identifier} is already on ${versionWords(target)}.`, { ref: identifier });

  const flow = readableFlow(target.stored);
  const stages = stagesOf(flow);
  const kept = stages.find((each) => each.id === at.flowStage);
  if (kept && stage !== undefined && stage !== kept.id) {
    throw new StapleError("validation", `${identifier} stays at ${kept.name}, which ${versionWords(target)} has too. A stage is only chosen for a ticket whose own is gone.`, { ref: identifier, stage: kept.id });
  }
  const to = kept ?? stages.find((each) => each.id === stage);
  if (!to) {
    const gone = stage !== undefined ? `${identifier} cannot go to "${stage}", which ${versionWords(target)} does not have as a stage` : from ? `${identifier} is at ${from.stageName ?? from.stage}, which ${versionWords(target)} does not have` : `${identifier} is on no flow yet, so nothing says which stage it is at`;
    throw new StapleError("validation", `${gone}. Choose its stage: ${stages.map((each) => `${each.id} (${each.name})`).join(", ")}. Nothing was changed.`, { ref: identifier, field: "stage", stages });
  }

  const category = categoryAt(flow!.stages.find(({ id }) => id === to.id)!);
  const held = store.categoryOf(row.status);
  // Away from the person it is work again, for anybody: no agent takes a ticket in review.
  const next = category ?? (held === "review" && row.checkout_agent === null ? "ready" : held);
  if (next !== held) store.updateIssue(id, { status: store.primaryStatusFor(next!) }, actor, undefined, { flowOutcome: true });
  const now = movePlace(store, row, { flowId: target.flowId, versionId: target.versionId, stage: to.id }, actor);
  const place: FlowPlaceName = { flowId: target.flowId, name: target.name, versionId: target.versionId, number: target.number, stage: to.id, stageName: to.name };
  insertEvent(store.db, { kind: "flow_moved", issueId: id, actor, payload: { identifier, from, to: place } });
  return { ref: identifier, heldBy: flowRow(store.db, id).checkout_agent, from, to: place, round: now.flowRound!, stateVersion: now.flowStateVersion! };
}
