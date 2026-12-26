/**
 * Writing the flow records: each function is one row and its operation (`design/sync.md`,
 * "Flows"). What a surface may do, when, and to whom is decided above this file; here is only what
 * keeps the rows true on every device. Reads are in `flow-records.ts`.
 *
 * Each joins the caller's journaled scope when there is one, so a publish or an outcome that takes
 * several of them is one mutation.
 */
import {
  flowVersions, insertFlowRow, parseFlowPayload, readFlow, readFlowRow, samePayload, stageHistory, ticketFlowState, updateFlowRow, versionEntityId, writeRecordEvent,
  type FlowEntity, type FlowPayload, type FlowVersion, type FlowView, type TicketFlowState, type WithId,
} from "./flow-records.js";
import { flowVersionId } from "./flows/version-id.js";
import { newId } from "./ids.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError } from "./types.js";

type FlowFields = Pick<FlowPayload<"flow">, "scope" | "draft" | "headVersionId" | "protected" | "settings" | "retiredAt">;

export function createFlow(store: WorkspaceStore, fields: Partial<FlowFields>, actor: string): FlowView {
  return store.journaled(() => {
    const at = store.journal.mutationAt();
    const flow = {
      scope: null, draft: null, headVersionId: null, protected: false, settings: null, retiredAt: null, ...fields,
      createdBy: actor, createdAt: at, updatedAt: at,
    };
    return readFlow(store.db, create(store, "flow", newId(), flow, actor).id)!;
  });
}

export function updateFlow(store: WorkspaceStore, flowId: string, change: Partial<FlowFields>, actor: string): FlowView {
  return store.journaled(() => {
    update(store, "flow", flowId, change, actor);
    return readFlow(store.db, flowId)!;
  });
}

/** Keep a published text, and return it as {@link flowVersions} lists it. The same text again is the version the flow already has. */
export function addFlowVersion(store: WorkspaceStore, input: Pick<FlowVersion, "flowId" | "stored" | "note">, actor: string): FlowVersion {
  return store.journaled(() => {
    const versionId = flowVersionId(input.stored);
    const entityId = versionEntityId(input.flowId, versionId);
    if (readFlowRow(store.db, "flowVersion", entityId) === null) {
      const number = flowVersions(store.db, input.flowId).length + 1;
      create(store, "flowVersion", entityId, { ...input, versionId, number, author: actor, publishedAt: store.journal.mutationAt() }, actor);
    }
    return flowVersions(store.db, input.flowId).find((version) => version.versionId === versionId)!;
  });
}

/** One time a version is put in effect: by whom, when and why. */
export function addFlowPublication(store: WorkspaceStore, input: Pick<FlowPayload<"flowPublication">, "flowId" | "versionId" | "note">, actor: string): WithId<FlowPayload<"flowPublication">> {
  return store.journaled(() => create(store, "flowPublication", newId(), { ...input, author: actor, publishedAt: store.journal.mutationAt() }, actor));
}

export function addFlowProposal(
  store: WorkspaceStore, input: Pick<FlowPayload<"flowProposal">, "flowId" | "baseVersionId" | "stored" | "note">, actor: string,
): WithId<FlowPayload<"flowProposal">> {
  return store.journaled(() => {
    const at = store.journal.mutationAt();
    return create(store, "flowProposal", newId(), { ...input, proposedBy: actor, createdAt: at, decision: null, updatedAt: at }, actor);
  });
}

export function decideFlowProposal(
  store: WorkspaceStore, proposalId: string, state: NonNullable<FlowPayload<"flowProposal">["decision"]>["state"], note: string | null, actor: string,
): WithId<FlowPayload<"flowProposal">> {
  return store.journaled(() => {
    update(store, "flowProposal", proposalId, { decision: { state, by: actor, at: store.journal.mutationAt(), note } }, actor);
    return { id: proposalId, ...readFlowRow(store.db, "flowProposal", proposalId)! };
  });
}

/** A row's own id and time are the store's, unless a retry names the id it was first written under. */
type NewRow<P> = P extends unknown ? Omit<P, "actor" | "at"> & { readonly id?: string } : never;

/**
 * Dated after the ticket's last line: two of one instant would be read in the order of their ids,
 * which is none. And after `after`, for what was written in the same mutation and is of the stage it
 * leaves.
 */
export function addStageEntry(store: WorkspaceStore, entry: NewRow<FlowPayload<"flowStage">>, actor: string, after = ""): WithId<FlowPayload<"flowStage">> {
  return store.journaled(() => {
    const now = store.journal.mutationAt();
    const held = stageHistory(store.db, entry.issueId).at(-1)?.at ?? "";
    const last = held > after ? held : after;
    return append(store, "flowStage", entry, actor, last >= now ? new Date(Date.parse(last) + 1).toISOString() : now);
  });
}

export function addFlowRecord(store: WorkspaceStore, entry: NewRow<FlowPayload<"flowRecord">>, actor: string): WithId<FlowPayload<"flowRecord">> {
  return store.journaled(() => {
    const { id, ...record } = append(store, "flowRecord", entry, actor);
    writeRecordEvent(store.db, id, record as FlowPayload<"flowRecord">, store.journal.deviceIdentity());
    return { id, ...record } as WithId<FlowPayload<"flowRecord">>;
  });
}

/**
 * Put a ticket at a place in its flow, or take it off with nulls. `expected` is the
 * `flowStateVersion` the caller read: a ticket someone moved since is refused. The version only
 * rises, off a flow too, so an old read never matches again.
 */
export function setTicketFlow(
  store: WorkspaceStore, issueId: string, next: Omit<TicketFlowState, "flowStateVersion">, expected: number | null, actor: string,
): TicketFlowState {
  return store.journaled(() => {
    const held = ticketFlowState(store.db, issueId);
    if (held === null) throw new StapleError("not_found", `No issue "${issueId}".`);
    if (held.flowStateVersion !== expected) {
      throw new StapleError("conflict", "The ticket moved in its flow since you read it. Read it again.", { expected, actual: held.flowStateVersion });
    }
    const state: TicketFlowState = { ...next, flowStateVersion: (held.flowStateVersion ?? 0) + 1 };
    store.db.prepare(`UPDATE issues SET flow_id = ?, flow_version_id = ?, flow_stage = ?, flow_round = ?, flow_cap_extra = ?,
        flow_state_version = ?, flow_status = status, updated_at = ? WHERE id = ?`)
      .run(state.flowId, state.flowVersionId, state.flowStage, state.flowRound, state.flowCapExtra, state.flowStateVersion, store.journal.mutationAt(), issueId);
    store.journal.record({ entity: "issue", entityId: issueId, verb: "update", payload: { ...state }, actor });
    return state;
  });
}

// ------------------------------------------------------------------- one row

function create<E extends FlowEntity>(store: WorkspaceStore, entity: E, entityId: string, fields: unknown, actor: string): WithId<FlowPayload<E>> {
  const payload = parseFlowPayload(entity, entityId, fields);
  insertFlowRow(store.db, entity, entityId, payload);
  store.journal.record({ entity, entityId, verb: "create", payload, actor });
  return { id: entityId, ...payload };
}

function update<E extends "flow" | "flowProposal">(store: WorkspaceStore, entity: E, entityId: string, change: Partial<FlowPayload<E>>, actor: string): void {
  if (readFlowRow(store.db, entity, entityId) === null) throw new StapleError("not_found", `No ${entity === "flow" ? "flow" : "flow proposal"} "${entityId}".`);
  const payload = parseFlowPayload(entity, entityId, { ...change, updatedAt: store.journal.mutationAt() }, true);
  updateFlowRow(store.db, entity, entityId, payload);
  store.journal.record({ entity, entityId, verb: "update", payload, actor });
}

/** Append one row of history. Written again under its id it is the same row, or it is refused. */
function append<E extends "flowStage" | "flowRecord">(store: WorkspaceStore, entity: E, { id = newId(), ...fields }: { id?: string }, actor: string, at = store.journal.mutationAt()): WithId<FlowPayload<E>> {
  return store.journaled(() => {
    const held = readFlowRow(store.db, entity, id);
    if (held === null) return create(store, entity, id, { ...fields, actor, at }, actor);
    if (!samePayload(held, parseFlowPayload(entity, id, { ...fields, actor, at: held.at }))) {
      throw new StapleError("conflict", `History is never rewritten: "${id}" already holds something else.`);
    }
    return { id, ...held };
  });
}
