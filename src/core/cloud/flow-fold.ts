/**
 * The rules every reader of the log shares for flows (`design/sync.md`, "Flows"): which of two
 * creates of one immutable row stands, what an update may change, and which issue fields are a
 * ticket's flow state.
 *
 * Pure: no database, no Node. The Worker, the tail fold and the test service import it as it
 * stands, so none can keep a row another drops.
 */

type Payload = Readonly<Record<string, unknown>>;

/** A ticket's flow state: seven `issue` fields written, sent and contested as one. */
export const TICKET_FLOW_FIELDS = ["flowId", "flowVersionId", "flowStage", "flowRound", "flowCapExtra", "flowStateVersion", "flowStatus"] as const;

export const isTicketFlowField = (key: string): boolean => (TICKET_FLOW_FIELDS as readonly string[]).includes(key);

/**
 * An issue payload whose `flowStateVersion` is not lower than the one held. Two devices can reach
 * one place in a different number of moves, and the fewer can land last: taken as sent, a read
 * from before the other's last move would match again.
 */
export function keepFlowVersion(held: unknown, payload: Record<string, unknown>): Record<string, unknown> {
  return typeof held === "number" && typeof payload.flowStateVersion === "number" && held > payload.flowStateVersion
    ? { ...payload, flowStateVersion: held }
    : payload;
}

/** What an update may change. Everything else on these two is written once, at the create. */
export const FLOW_MUTABLE: Readonly<Record<string, readonly string[]>> = {
  flow: ["scope", "draft", "headVersionId", "protected", "settings", "retiredAt", "updatedAt"],
  flowProposal: ["decision", "updatedAt"],
};

/** The entities whose first create stands, whatever a second one says. */
const FIRST_STANDS: ReadonlySet<string> = new Set(["flowPublication", "flowStage", "flowRecord"]);

/** Where one publication of a version stands among publications of the same text: the least is kept. */
const publication = (version: Payload): string =>
  JSON.stringify([version.publishedAt, version.number, version.author, version.note]);

/** Whether `version` was published before `held`, the same text of the same flow. */
export function publishedEarlier(version: Payload, held: Payload): boolean {
  return publication(version) < publication(held);
}

/**
 * What an operation adds to the state folded so far, where flows have a rule for it: nothing, when
 * it is a second create of a publication, a stage entry or a record, or a later publication of a
 * version already held; and of an update of a flow or a proposal, only what an update may change.
 */
export function settleFlowPayload(entity: string, verb: string, state: Payload, payload: Record<string, unknown>): Record<string, unknown> {
  if (entity === "issue") return keepFlowVersion(state.flowStateVersion, payload);
  if (verb === "update" && FLOW_MUTABLE[entity]) return Object.fromEntries(Object.entries(payload).filter(([key]) => FLOW_MUTABLE[entity]!.includes(key)));
  if (entity !== "flowVersion" && !FIRST_STANDS.has(entity)) return payload;
  if (Object.keys(state).length === 0) return payload;
  return entity === "flowVersion" && publishedEarlier(payload, state) ? payload : {};
}
