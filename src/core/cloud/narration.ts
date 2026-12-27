/**
 * `originEvents` is what an operation narrates, not a field of the entity it writes
 * (`cloud/reemit.ts`). Every fold drops it — the service's (`worker/src/fold.ts`, and with it
 * `/snapshot`, backups and the creates a restore stages), the tail fold (`tail-fold.ts`) and the
 * test service — and no field-write provenance records it (`journal.ts`). Kept as state, a
 * restore staged it into a create, and a device reading that create re-emitted events the
 * repository had already narrated once.
 *
 * Pure: no database, no Node. The Worker imports it as it stands.
 */

/** The payload key that carries an operation's narration. */
export const NARRATION_KEY = "originEvents";

/**
 * These fields are replaced as a whole independently of other edits to the row. A ticket's flow
 * state is six fields in one (`flow-fold.ts`), named here by the one every write of it moves.
 */
const TRACKED: Readonly<Record<string, readonly string[]>> = {
  issue: ["source", "flowStateVersion"],
  milestone: ["members", "refs", "streams", "checkpointLinks"],
  flow: ["scope", "draft", "headVersionId", "protected", "settings", "retiredAt"],
  flowProposal: ["decision"],
};
export const trackedFields = (entity: string): readonly string[] => TRACKED[entity] ?? [];

/** An operation can carry context for a decision without writing that context
 * to the entity. In particular, observing blockers is not a blocker edit. */
export function isOperationContext(entity: string, field: string): boolean {
  return field === NARRATION_KEY || (entity === "relation" && field === "observedBlockers") ||
    (entity === "milestone" && field === "streamContext") ||
    (field === "collectionBases" && entity in TRACKED);
}

export function entityFields(entity: string, payload: Record<string, unknown>): Record<string, unknown> {
  if (!Object.keys(payload).some(key => isOperationContext(entity, key))) return payload;
  return Object.fromEntries(Object.entries(payload).filter(([key]) => !isOperationContext(entity, key)));
}
