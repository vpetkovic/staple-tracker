/** What the page's editor is told of a workspace: what it judges a flow by there, and what it offers. */
import { beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { readFlows, writeFlows, type FlowDetail } from "../src/core/flow-actions.js";
import { flowEditorContext } from "../src/core/flow-editor.js";
import type { Stage } from "../src/core/flows/model.js";
import { parseFlow, serializeFlow } from "../src/core/flows/stored-form.js";
import { validateFlow } from "../src/core/flows/validate.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { registerSettingDefinition, settingDefinition } from "../src/core/settings-registry.js";
import { WorkspaceStore } from "../src/core/store.js";
import { oneLine, path } from "./flow-fixtures.js";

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

  it("offers no label only a voided ticket wears, and reads past what is no list", () => {
    const [kept, voided, odd] = [["ui"], ["secret"], ["x"]].map((labels) => store.createIssue({ title: `Wears ${labels[0]}`, labels }).id) as [string, string, string];
    store.db.prepare("UPDATE issues SET labels = ? WHERE id = ?").run('{"a":"object"}', odd);
    expect(flowEditorContext(store).labels).toEqual(["secret", "ui"]);
    store.db.exec("ALTER TABLE issues ADD COLUMN voided_at TEXT");
    store.db.prepare("UPDATE issues SET voided_at = '2026-12-01T00:00:00.000Z' WHERE id = ?").run(voided);
    expect(flowEditorContext(store).labels).toEqual(["ui"]);
    store.db.prepare("UPDATE issues SET labels = 'no json' WHERE id = ?").run(kept);
    expect(flowEditorContext(store).labels).toEqual([]);
  });

  it("names every stage id a version, the draft or a proposal used, whether or not it is there now", () => {
    const { flow: { id } } = writeFlows(store, { action: "duplicate", flow: "staple-default" }, SAM) as { flow: { id: string } };
    const revision = () => (readFlows(store, { action: "show", flow: id }) as FlowDetail).revision;
    /** Build, then a stage of this id, then Checks. */
    const having = (stageId: string) => {
      const build = oneLine.stages[1] as Stage;
      return serializeFlow({ ...oneLine, stages: oneLine.stages.flatMap((each) => (each.id === "build" ? [{ ...build, outcomes: [path("pass", stageId)] }, { ...build, id: stageId, name: stageId }] : [each])) });
    };
    const draft = (stored: string) => writeFlows(store, { action: "draft", flow: id, stored, baseRevision: revision() }, SAM);
    for (const stored of [having("old"), serializeFlow(oneLine)]) {
      draft(stored);
      writeFlows(store, { action: "publish", flow: id, note: "x", baseRevision: revision() }, SAM);
    }
    draft(having("drafted"));
    writeFlows(store, { action: "propose", flow: id, stored: having("proposed"), note: "x" }, { actor: "bot" });
    const ids = flowEditorContext(store, id).stageIds;
    for (const each of ["build", "old", "drafted", "proposed"]) expect(ids, each).toContain(each);
    expect(flowEditorContext(store).stageIds).toEqual([]);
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
