/**
 * Applying `verdict` operations (protocol 6): the consumer's create-only source verdict log
 * (`source-verdicts.ts`).
 *
 * A verdict is immutable once written, like an attempt transition: only a `create` applies,
 * and a create for an id already held is a no-op, so a re-delivered operation, a snapshot
 * re-read, or this device's own verdict coming back never touches the row. Verdicts on
 * different sources, or on the same one from two devices, are different ids and so only add
 * rows. An applied verdict writes the event its author wrote, keyed by the verdict, so the
 * timeline cannot hold it twice.
 */
import type { DatabaseSync } from "node:sqlite";
import { stmt } from "../db.js";
import { emitAppliedVerdictEvent, insertVerdict, readVerdict, verdictFromPayload } from "../source-verdict-records.js";
import { StapleError } from "../types.js";
import { ReferentMissing, type ApplyInput } from "./apply.js";

export function applyVerdict(db: DatabaseSync, input: ApplyInput): boolean {
  if (input.verb !== "create") return false;
  if (readVerdict(db, input.entityId) !== null) return false;
  const verdict = verdictFromPayload(input.entityId, input.payload);
  if (verdict === null) {
    throw new StapleError("validation", `A verdict create for ${input.entityId} is missing a field or holds one this build cannot read.`);
  }
  if (!stmt(db, "SELECT 1 FROM issues WHERE id = ?").get(verdict.consumerIssueId)) {
    throw new ReferentMissing(`issue ${verdict.consumerIssueId} (consumer of verdict ${input.entityId})`, `issue ${verdict.consumerIssueId}`);
  }
  insertVerdict(db, verdict);
  emitAppliedVerdictEvent(db, verdict, input.at, input.deviceId);
  return true;
}
