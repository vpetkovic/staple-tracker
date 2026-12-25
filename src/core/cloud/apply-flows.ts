/**
 * Applying the flow entities (protocol 7): `flow`, `flowVersion`, `flowProposal`, `flowStage` and
 * `flowRecord`. Contract: `design/sync.md`, "Flows".
 *
 * A stage entry and a record wait for their ticket, which their rows reference. Nothing waits for
 * a flow or a version: a row names them by id, so neither has to arrive first.
 */
import type { DatabaseSync } from "node:sqlite";
import { writeEventRow } from "../event-row.js";
import {
  insertFlowRow, parseFlowPayload, readFlowRow, samePayload, settlePublication, updateFlowRow, writeRecordEvent,
  type FlowEntity, type FlowPayload, type FlowVersion,
} from "../flow-records.js";
import { ReferentMissing, type ApplyInput } from "./apply.js";

type FlowInput = ApplyInput & { readonly entity: FlowEntity };

export function applyFlowEntity(db: DatabaseSync, input: FlowInput): boolean {
  const { entity, entityId } = input;
  const held = readFlowRow(db, entity, entityId);
  if ((entity === "flow" || entity === "flowProposal") && (input.verb === "create" || input.verb === "update")) {
    if (held !== null) {
      updateFlowRow(db, entity, entityId, parseFlowPayload(entity, entityId, input.payload, true));
      return true;
    }
    // An edit whose create has not arrived, from the tail or as a snapshot folds it.
    if (input.verb === "update" || !("createdAt" in input.payload)) {
      throw new ReferentMissing(`the create of ${entity} ${entityId}, which no operation so far has carried`);
    }
  }
  if (input.verb !== "create") return false;

  const payload = parseFlowPayload(entity, entityId, input.payload);
  if (held === null) {
    const issueId = "issueId" in payload ? payload.issueId : null;
    if (issueId !== null && !db.prepare("SELECT 1 FROM issues WHERE id = ?").get(issueId)) {
      throw new ReferentMissing(`issue ${issueId} (of ${entity} ${entityId})`);
    }
    insertFlowRow(db, entity, entityId, payload);
    if (entity === "flowRecord") writeRecordEvent(db, entityId, payload as FlowPayload<"flowRecord">, input.deviceId);
    return true;
  }
  if (entity === "flowVersion") return settlePublication(db, held as FlowVersion, payload as FlowVersion);
  if (!samePayload(held, payload)) flagRefusedHistory(db, input, held as FlowPayload<"flowStage" | "flowRecord">);
  return false;
}

/** Two rows under one id: the held one stands, and the ticket's timeline says another was refused. */
function flagRefusedHistory(db: DatabaseSync, input: FlowInput, held: FlowPayload<"flowStage" | "flowRecord">): void {
  const { identifier } = db.prepare("SELECT identifier FROM issues WHERE id = ?").get(held.issueId) as { identifier: string };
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
