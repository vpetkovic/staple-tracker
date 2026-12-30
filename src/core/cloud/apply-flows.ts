/**
 * Applying the flow entities (protocol 7): `flow`, `flowVersion`, `flowPublication`,
 * `flowProposal`, `flowStage` and `flowRecord`. Contract: `design/sync.md`, "Flows".
 *
 * A stage entry and a record wait for their ticket, which their rows reference. Nothing waits for
 * a flow or a version: a row names them by id, so neither has to arrive first.
 */
import type { DatabaseSync } from "node:sqlite";
import { stmt } from "../db.js";
import { writeEventRow } from "../event-row.js";
import {
  insertFlowRow, parseFlowPayload, readFlowRow, samePayload, settlePublication, updateFlowRow, versionMatches, writeRecordEvent,
  type FlowEntity, type FlowPayload, type FlowVersion,
} from "../flow-records.js";
import { ReferentMissing, type ApplyInput } from "./apply.js";
import { holderYields } from "./claims.js";
import { settleFlowPayload } from "./flow-fold.js";

type FlowInput = ApplyInput & { readonly entity: FlowEntity };

export function applyFlowEntity(db: DatabaseSync, input: FlowInput): boolean {
  const { entity, entityId } = input;
  const held = readFlowRow(db, entity, entityId);
  if ((entity === "flow" || entity === "flowProposal") && (input.verb === "create" || input.verb === "update")) {
    if (held !== null) {
      updateFlowRow(db, entity, entityId, settledUpdate(entity, input));
      return true;
    }
    // An edit whose create has not arrived, from the tail or as a snapshot folds it.
    if (input.verb === "update" || !("createdAt" in input.payload)) {
      throw new ReferentMissing(`the create of ${entity} ${entityId}, which no operation so far has carried`, `${entity} ${entityId}`);
    }
  }
  if (input.verb !== "create") return false;

  const payload = parseFlowPayload(entity, entityId, input.payload);
  // The service refuses one of these. Met in a log anyway, it is set aside where `cloud status`
  // names it: applied, a pin would read another text, and thrown, no device could sync past it.
  if (entity === "flowVersion" && !versionMatches(entityId, payload as FlowVersion)) {
    throw new ReferentMissing(`a stored form that hashes to flow version ${entityId}`);
  }
  if (held === null) {
    const issueId = "issueId" in payload ? payload.issueId : null;
    if (issueId !== null && !stmt(db, "SELECT 1 FROM issues WHERE id = ?").get(issueId)) {
      throw new ReferentMissing(`issue ${issueId} (of ${entity} ${entityId})`, `issue ${issueId}`);
    }
    insertFlowRow(db, entity, entityId, payload);
    if (entity === "flowRecord") writeRecordEvent(db, entityId, payload as FlowPayload<"flowRecord">, input.deviceId);
    return true;
  }
  if (entity === "flowVersion") return settlePublication(db, held as FlowVersion, payload as FlowVersion);

  /**
   * One history id written twice: the first in the log stands on every device. So a row of this
   * device's own yields to one the log holds ahead of it, and a snapshot is the log's word. This
   * device's own comes back later in the log, over the row it yielded to, and is refused then.
   */
  if (samePayload(held, payload)) return false;
  if (input.read !== undefined || holderYields(db, entity, entityId, [entity === "flowPublication" ? "flowId" : "issueId"], input.seq ?? null)) {
    updateFlowRow(db, entity, entityId, payload);
    return true;
  }
  if ("issueId" in held && !samePayload(held, { ...payload, at: held.at })) flagRefusedHistory(db, input, held);
  return false;
}

/** What an operation may write over a flow or a proposal held here. A create carries them whole. */
function settledUpdate(entity: "flow" | "flowProposal", { entityId, verb, payload }: ApplyInput): Record<string, unknown> {
  return parseFlowPayload(entity, entityId, settleFlowPayload(entity, verb, {}, { ...payload }), true);
}

/** Two rows under one id: the held one stands, and the ticket's timeline says another was refused. */
function flagRefusedHistory(db: DatabaseSync, input: FlowInput, held: FlowPayload<"flowStage" | "flowRecord">): void {
  const { identifier } = stmt(db, "SELECT identifier FROM issues WHERE id = ?").get(held.issueId) as { identifier: string };
  writeEventRow(db, {
    kind: "flow_history_refused",
    issueId: held.issueId,
    actor: input.actor,
    payload: { identifier, entity: input.entity, entityId: input.entityId, message: `Another ${input.entity === "flowStage" ? "stage entry" : "record"} arrived under an id this ticket's history already holds. The first one stands.` },
    dedupKey: `flow_history_refused:${input.entityId}:${input.opId ?? "snapshot"}`,
    createdAt: input.at,
    originDevice: input.deviceId,
  });
}
