/**
 * ONE log of flow operations and what it folds to, read by BOTH suites: `worker/test/flows.test.ts`
 * pushes it through the real Worker and reads its snapshot, and `test/cloud-flows.test.ts` folds
 * it with the client's tail fold and applies it to a database. All three must hold
 * {@link FLOW_FOLDED}, so the service and a device cannot keep different rows.
 *
 * NO IMPORTS, for the same reason as `purge-fixture.ts`: both tsconfigs compile this file.
 */

const FLOW = "00000000-0000-4000-8000-00000000f10a";
const TICKET = "00000000-0000-4000-8000-0000000000aa";
const SAME = '{"fields":{},"name":"Same","schema":1,"stages":[]}';
const SAME_ID = "fv_6f6f9009fc8ea85e67ebda90f660de61e78d95463f7276caf2668f926d54475f";
const at = (minute: number): string => `2026-12-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

export const FLOW_TICKET = TICKET;

const flow = {
  scope: { kind: "kind", id: "bug" }, draft: null, headVersionId: null, protected: false, settings: null, retiredAt: null,
  createdBy: "sam", createdAt: at(0), updatedAt: at(0),
};
/** One text published on two devices: the later publication reaches the log first. */
const late = { flowId: FLOW, versionId: SAME_ID, number: 2, stored: SAME, author: "blake", note: "later", publishedAt: at(9) };
const early = { ...late, number: 1, author: "alex", note: "earlier", publishedAt: at(5) };
/** The version put in effect again: its own row, and the version's stays as it was. */
const publication = { flowId: FLOW, versionId: SAME_ID, author: "sam", note: "Back to the first", publishedAt: at(9) };
const proposal = { flowId: FLOW, baseVersionId: SAME_ID, stored: SAME, note: null, proposedBy: "bot", createdAt: at(10), decision: null, updatedAt: at(10) };
const decision = { state: "dismissed", by: "sam", at: at(11), note: "Not yet" };
const entry = {
  issueId: TICKET, flowId: FLOW, versionId: SAME_ID, stage: "build", round: 1, kind: "refused", outcome: "pass", toStage: null,
  stateVersion: 1, actor: "bot", session: "claude-code:1234", gates: [{ kind: "worklog-current", state: "missing" }],
  conditions: [], evidenceIds: null, reviewIds: null, note: null, detail: null, at: at(12),
};
const review = {
  issueId: TICKET, type: "review", flowId: FLOW, versionId: SAME_ID, stage: "review", round: 1, actor: "reviewer", session: null,
  provider: null, model: null, data: { reviewer: "security", verdict: "changes", findings: 2, note: null }, at: at(13),
};
const state = { flowId: FLOW, flowVersionId: SAME_ID, flowStage: "build", flowRound: 1, flowCapExtra: null, flowStateVersion: 1, flowStatus: "todo" };
const moved = { ...state, flowStage: "review", flowStateVersion: 3 };

export interface FlowOp {
  readonly entity: string;
  readonly entityId: string;
  readonly verb: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/** In log order. The ticket itself is the first operation, so a device can apply the rest. */
export const FLOW_OPS: readonly FlowOp[] = [
  { entity: "issue", entityId: TICKET, verb: "create", payload: { identifier: "APP-12", title: "Export the report", status: "todo" } },
  { entity: "flow", entityId: FLOW, verb: "create", payload: flow },
  { entity: "flowVersion", entityId: `${FLOW}/${SAME_ID}`, verb: "create", payload: late },
  { entity: "flowVersion", entityId: `${FLOW}/${SAME_ID}`, verb: "create", payload: early },
  { entity: "flow", entityId: FLOW, verb: "update", payload: { headVersionId: SAME_ID, updatedAt: at(9), collectionBases: { headVersionId: null } } },
  { entity: "flowVersion", entityId: `${FLOW}/${SAME_ID}`, verb: "create", payload: late },
  { entity: "flowPublication", entityId: "publication-1", verb: "create", payload: publication },
  { entity: "flowPublication", entityId: "publication-1", verb: "create", payload: { ...publication, note: "Another reason" } },
  { entity: "flowProposal", entityId: "proposal-1", verb: "create", payload: proposal },
  { entity: "flowProposal", entityId: "proposal-1", verb: "update", payload: { decision, updatedAt: at(11) } },
  { entity: "issue", entityId: TICKET, verb: "update", payload: { ...state, collectionBases: { flowStateVersion: null } } },
  { entity: "flowStage", entityId: "entry-1", verb: "create", payload: entry },
  { entity: "flowStage", entityId: "entry-1", verb: "create", payload: entry },
  { entity: "flowStage", entityId: "entry-1", verb: "create", payload: { ...entry, kind: "outcome", toStage: "review" } },
  { entity: "flowRecord", entityId: "record-1", verb: "create", payload: review },
  { entity: "flowRecord", entityId: "record-1", verb: "create", payload: { ...review, data: { ...review.data, verdict: "pass" } } },
  { entity: "issue", entityId: TICKET, verb: "update", payload: moved },
  // The same place, reached in fewer moves on another device: the version does not go back.
  { entity: "issue", entityId: TICKET, verb: "update", payload: { ...moved, flowStateVersion: 2 } },
  // What an update may not change, it does not.
  { entity: "flow", entityId: FLOW, verb: "update", payload: { createdBy: "x", protected: true } },
  { entity: "flowProposal", entityId: "proposal-1", verb: "update", payload: { stored: "{}", proposedBy: "x" } },
];

/** What every reader holds after it: each flow entity, and the ticket's flow fields. */
export const FLOW_FOLDED = {
  flow: { ...flow, headVersionId: SAME_ID, updatedAt: at(9), protected: true },
  flowVersion: early,
  flowPublication: publication,
  flowProposal: { ...proposal, decision, updatedAt: at(11) },
  flowStage: entry,
  flowRecord: review,
  ticket: moved,
} as const;
