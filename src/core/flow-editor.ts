/** What a workspace has to say about a flow being edited: what `validateFlow` judges it by, and what the editor offers. */
import { stmt } from "./db.js";
import { flowProposals, flowVersions, readFlow } from "./flow-records.js";
import { FLOWLESS_KINDS } from "./flow-resolution.js";
import { gateFloor } from "./flow-floor.js";
import { parseFlow } from "./flows/stored-form.js";
import type { FlowContext } from "./flows/validate.js";
import { settingDefinition } from "./settings-registry.js";
import type { WorkspaceStore } from "./store.js";

/** Whether publishing offers to move the tickets already in the flow. */
const OFFER_BULK_MOVE = "flows.offerBulkMove";

export interface FlowEditorContext extends Required<FlowContext> {
  readonly offerBulkMove: boolean;
  /** The workspace's ticket prefix: no flow is called what a ticket is (`flows/names.ts`). */
  readonly prefix: string;
  /** Every stage id any version of the flow, its draft or a proposal for it ever used. A new stage takes none of them. */
  readonly stageIds: readonly string[];
}

/** What a flow is judged by here, on every surface that publishes one. */
export const flowContext = (store: WorkspaceStore) => ({
  hasReviewCategoryStatus: store.getStatuses().some((status) => status.category === "review"),
  kinds: store.getKinds().map((kind) => kind.id).filter((kind) => !FLOWLESS_KINDS.includes(kind)),
  floor: gateFloor(store),
}) satisfies FlowContext;

export function flowEditorContext(store: WorkspaceStore, flowId?: string): FlowEditorContext {
  return {
    ...flowContext(store), labels: labelsInUse(store), prefix: store.prefix, stageIds: flowId === undefined ? [] : stageIdsOf(store, flowId),
    // A setting this Staple may not have yet: it offers.
    offerBulkMove: settingDefinition(OFFER_BULK_MOVE) === undefined || store.getSetting(OFFER_BULK_MOVE) === true,
  };
}

/** Each label a ticket wears, once. A voided ticket's are nobody's, where this database can say one is. */
function labelsInUse({ db }: WorkspaceStore): string[] {
  const voids = stmt(db, "SELECT 1 FROM pragma_table_info('issues') WHERE name = 'voided_at'").get() !== undefined;
  const rows = stmt(db, `SELECT DISTINCT each.value AS label FROM issues,
      json_each(CASE WHEN json_valid(issues.labels) THEN CASE json_type(issues.labels) WHEN 'array' THEN issues.labels ELSE '[]' END ELSE '[]' END) AS each
      WHERE each.type = 'text'${voids ? " AND issues.voided_at IS NULL" : ""} ORDER BY each.value`).all() as Array<{ label: string }>;
  return rows.map(({ label }) => label);
}

function stageIdsOf({ db }: WorkspaceStore, flowId: string): string[] {
  const texts = [...flowVersions(db, flowId), ...flowProposals(db, flowId)].map(({ stored }) => stored);
  const draft = readFlow(db, flowId)?.draft?.stored;
  return [...new Set([...texts, ...(draft ? [draft] : [])].flatMap((stored) => {
    try {
      return parseFlow(stored).stages.map(({ id }) => id);
    } catch {
      return [];
    }
  }))].filter(Boolean).sort();
}
