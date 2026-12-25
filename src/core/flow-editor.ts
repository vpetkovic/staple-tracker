/** What a workspace has to say about a flow being edited: what `validateFlow` judges it by, and what the editor offers. */
import { FLOWLESS_KINDS } from "./flow-resolution.js";
import { gateFloor } from "./flow-floor.js";
import type { FlowContext } from "./flows/validate.js";
import { settingDefinition } from "./settings-registry.js";
import type { WorkspaceStore } from "./store.js";

/** Whether publishing offers to move the tickets already in the flow. */
const OFFER_BULK_MOVE = "flows.offerBulkMove";

export interface FlowEditorContext extends Required<FlowContext> {
  readonly offerBulkMove: boolean;
}

/** What a flow is judged by here, on every surface that publishes one. */
export const flowContext = (store: WorkspaceStore): FlowContext => ({
  hasReviewCategoryStatus: store.getStatuses().some((status) => status.category === "review"),
  kinds: store.getKinds().map((kind) => kind.id).filter((kind) => !FLOWLESS_KINDS.includes(kind)),
  floor: gateFloor(store),
});

export function flowEditorContext(store: WorkspaceStore): FlowEditorContext {
  const labels = store.db.prepare("SELECT DISTINCT value AS label FROM issues, json_each(CASE WHEN json_valid(issues.labels) THEN issues.labels ELSE '[]' END) ORDER BY value").all() as Array<{ label: string }>;
  return {
    ...(flowContext(store) as Required<FlowContext>), labels: labels.map(({ label }) => label),
    // A setting this Staple may not have yet: it offers.
    offerBulkMove: settingDefinition(OFFER_BULK_MOVE) === undefined || store.getSetting(OFFER_BULK_MOVE) === true,
  };
}
