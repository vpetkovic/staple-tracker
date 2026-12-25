/** What the page's editor is told of a workspace: what it judges a flow by there, and what it offers. */
import { beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { readFlows, writeFlows, type FlowDetail } from "../src/core/flow-actions.js";
import { flowEditorContext } from "../src/core/flow-editor.js";
import { parseFlow, serializeFlow } from "../src/core/flows/stored-form.js";
import { validateFlow } from "../src/core/flows/validate.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { registerSettingDefinition, settingDefinition } from "../src/core/settings-registry.js";
import { WorkspaceStore } from "../src/core/store.js";
import { oneLine } from "./flow-fixtures.js";

const SAM = { actor: "sam", person: { via: "cli" } };
let store: WorkspaceStore;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "orchard", "APP");
});

describe("the editor's context", () => {
  it("names the task types a flow can apply to, the labels in use once each, and offers to move tickets", () => {
    store.createIssue({ title: "One", labels: ["security", "ui"] });
    store.createIssue({ title: "Two", labels: ["security"] });
    for (const id of ["idea", "milestone"]) if (!store.getKinds().some((kind) => kind.id === id)) store.applyKindOps([{ op: "add", id, label: id }], "sam");
    const context = flowEditorContext(store);
    expect(context).toMatchObject({ hasReviewCategoryStatus: true, labels: ["security", "ui"], offerBulkMove: true });
    expect(context.kinds).toContain("bug");
    for (const holder of ["idea", "milestone"]) expect(context.kinds).not.toContain(holder);
  });

  it("judges a draft as the server does, the workspace's gates included", () => {
    store.setSetting("flows.floor", { check: ["branch-set"] }, "sam", SAM.person);
    const { flow } = writeFlows(store, { action: "duplicate", flow: "staple-default" }, SAM) as { flow: { id: string; revision: string } };
    writeFlows(store, { action: "draft", flow: flow.id, stored: serializeFlow(oneLine), baseRevision: flow.revision }, SAM);
    const draft = (readFlows(store, { action: "show", flow: flow.id }) as FlowDetail).draft!;
    expect(draft.problems).toMatchObject([{ stage: "checks", field: "gates" }]);
    expect(validateFlow(parseFlow(draft.stored), flowEditorContext(store))).toEqual(draft.problems);
  });

  it("offers no move once a person turned that off", () => {
    const key = "flows.offerBulkMove";
    if (!settingDefinition(key)) {
      registerSettingDefinition({ key, category: "flows", scope: "workspace", schema: { type: "boolean" }, default: true, version: 1, sensitivity: "normal", personOnly: true, ui: { label: "Offer", description: "Offer.", control: "toggle", order: 62 } });
    }
    expect(flowEditorContext(store).offerBulkMove).toBe(true);
    store.setSetting(key, false, "sam", SAM.person);
    expect(flowEditorContext(store).offerBulkMove).toBe(false);
  });
});
