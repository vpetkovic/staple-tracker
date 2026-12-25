/**
 * The rules every reader of the log shares for flows (`design/sync.md`, "Flows"): which of two
 * creates of one immutable row stands, and which issue fields are a ticket's flow state.
 *
 * Pure: no database, no Node. The Worker, the tail fold and the test service import it as it
 * stands, so none can keep a row another drops.
 */

type Payload = Readonly<Record<string, unknown>>;

/** A ticket's flow state: six `issue` fields written, sent and contested as one. */
export const TICKET_FLOW_FIELDS = ["flowId", "flowVersionId", "flowStage", "flowRound", "flowCapExtra", "flowStateVersion"] as const;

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
 * What an operation on a flow entity adds to the state folded so far: nothing, when it is a second
 * create of a publication, a stage entry or a record, or a later publication of a version already held.
 */
export function settleFlowCreate(entity: string, state: Payload, payload: Record<string, unknown>): Record<string, unknown> {
  if (entity !== "flowVersion" && !FIRST_STANDS.has(entity)) return payload;
  if (Object.keys(state).length === 0) return payload;
  return entity === "flowVersion" && publishedEarlier(payload, state) ? payload : {};
}
