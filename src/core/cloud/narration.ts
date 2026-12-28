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
    (entity === "issue" && (field === "incumbentCheckout" || field === "previousCheckoutAt" || field === "checkoutSourceOp")) ||
    (entity === "milestone" && field === "streamContext") ||
    (field === "collectionBases" && entity in TRACKED);
}

/** A decision restores the checkout it observed. A later checkout at the chosen
 * status already in the log keeps both its values and its field provenance. */
export function keepsCheckout(
  held: Record<string, unknown>, writer: string | undefined, decision: Record<string, unknown>,
): boolean {
  return typeof decision.checkoutSourceOp === "string" && writer !== undefined &&
    writer !== decision.checkoutSourceOp && held.status === decision.status &&
    typeof (held.checkoutAgent ?? held.checkout_agent) === "string" && typeof (held.checkoutAt ?? held.checkout_at) === "string";
}

/** Older resolvers wrote a single lifecycle field and then its conflict record.
 * A real checkout carries the pair. Never split it when a later status already
 * decided the lifecycle beyond the sender's base, even if its clock is behind. */
export function separateLifecycleField(payload: Record<string, unknown>): string | undefined {
  if ("status" in payload) return;
  const fields = ["checkoutAgent", "checkout_agent", "checkoutAt", "checkout_at", "completedAt", "completed_at"]
    .filter(key => key in payload);
  return fields.length === 1 ? fields[0] : undefined;
}

export function entityFields(
  entity: string, payload: Record<string, unknown>,
  entry: { state: Record<string, unknown>; fieldWrites: Record<string, { opId: string; baseVersion: number }> },
  baseVersion: number | null | undefined,
): Record<string, unknown> {
  if (entity === "issue" && baseVersion != null && entry.fieldWrites.status && entry.fieldWrites.status.baseVersion >= baseVersion) {
    const key = separateLifecycleField(payload);
    if (key) {
      const { [key]: ignored, ...rest } = payload;
      payload = rest;
    }
  }
  if (entity === "issue" && keepsCheckout(entry.state, (entry.fieldWrites.checkoutAgent ?? entry.fieldWrites.checkout_agent)?.opId, payload)) {
    const { checkoutAgent, checkoutAt, ...rest } = payload;
    payload = rest;
  }
  if (!Object.keys(payload).some(key => isOperationContext(entity, key))) return payload;
  return Object.fromEntries(Object.entries(payload).filter(([key]) => !isOperationContext(entity, key)));
}
