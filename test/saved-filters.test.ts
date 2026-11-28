/**
 * Saved filters as a workspace setting — src/core/saved-filters.ts and `filters.saved` in the
 * settings registry. The palette writes the whole list; these are the rules the store holds it
 * to whoever writes it (the web UI, `staple settings set`, MCP `set_setting`).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { savedFiltersProblem } from "../src/core/saved-filters.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { settingDefinition, settingRegistryView } from "../src/core/settings-registry.js";
import { WorkspaceStore } from "../src/core/store.js";
import { StapleError } from "../src/core/types.js";

function refused(fn: () => unknown): StapleError {
  try {
    fn();
  } catch (error) {
    if (error instanceof StapleError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

let store: WorkspaceStore;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "TST");
});

const IN_REVIEW = { name: "In review", address: "?view=tasks&status=in_review" };
const SILENT = { name: "Silent claims", address: "?view=tasks&claim=stale" };

describe("the filters.saved workspace setting", () => {
  it("is registered in workspace scope, empty by default, and kept off the Settings screen", () => {
    const definition = settingDefinition("filters.saved");
    expect(definition?.scope).toBe("workspace");
    expect(definition?.default).toEqual([]);
    expect(store.getSetting("filters.saved")).toEqual([]);
    expect(settingRegistryView().definitions.map((d) => d.key)).not.toContain("filters.saved");
  });

  it("stores a list of names and addresses, in order, for every reader of the workspace", () => {
    store.setSetting("filters.saved", [IN_REVIEW, SILENT], "VP");
    expect(store.getSetting("filters.saved")).toEqual([IN_REVIEW, SILENT]);
    expect(store.settingValues().find((view) => view.key === "filters.saved")).toMatchObject({ source: "workspace", value: [IN_REVIEW, SILENT] });
  });

  it("refuses two filters with one name, whatever the case", () => {
    const error = refused(() => store.setSetting("filters.saved", [IN_REVIEW, { ...SILENT, name: "in review" }], "VP"));
    expect(error.code).toBe("validation");
    // Worded to follow the registry's "must be".
    expect(error.message).toContain('"filters.saved" must be a list in which each name is used once ("in review" is used twice');
    expect(store.getSetting("filters.saved")).toEqual([]);
  });

  it("refuses an entry that is not a name and a page's address", () => {
    for (const value of [
      "In review",
      [{ name: "In review" }],
      [{ name: "", address: "?view=tasks" }],
      [{ name: " padded ", address: "?view=tasks" }],
      [{ name: "Two\nlines", address: "?view=tasks" }],
      [{ name: "No view", address: "?status=todo" }],
      [{ name: "Not a query", address: "view=tasks" }],
      [{ name: "Extra", address: "?view=tasks", ws: "other" }],
      // Nothing visible: a zero-width space alone.
      [{ name: "\u200b", address: "?view=tasks" }],
      // Not in its one spelling: a decomposed Å.
      [{ name: "A\u030Ase", address: "?view=tasks" }],
      // Parameters that are not a way of looking at the work: a token above all.
      [{ name: "Leaky", address: "?view=tasks&token=abc" }],
      [{ name: "Workspace", address: "?ws=other&view=tasks" }],
      [{ name: "Ticket", address: "?view=tasks&issue=APP-1" }],
      Array.from({ length: 51 }, (_, index) => ({ name: `F${index}`, address: "?view=tasks" })),
    ]) {
      expect(refused(() => store.setSetting("filters.saved", value, "VP")).code).toBe("validation");
    }
  });
});

describe("savedFiltersProblem", () => {
  it("accepts the empty list and a list of distinct names", () => {
    expect(savedFiltersProblem([])).toBeNull();
    expect(savedFiltersProblem([IN_REVIEW, SILENT])).toBeNull();
  });

  it("names what is wrong", () => {
    expect(savedFiltersProblem({})).toContain("JSON list");
    expect(savedFiltersProblem([IN_REVIEW, IN_REVIEW])).toContain("each name is used once");
    // Two spellings of one name are one name.
    expect(savedFiltersProblem([{ name: "\u00C5se", address: "?view=tasks" }, { name: "\u00E5SE", address: "?view=graph" }])).toContain("used once");
    expect(savedFiltersProblem([{ name: "x".repeat(81), address: "?view=tasks" }])).toContain("at most 80");
    expect(savedFiltersProblem([{ name: "A", address: `?view=tasks&q=${"x".repeat(2000)}` }])).toContain("at most 2000");
  });
});

describe("a write that expects the value it read", () => {
  it("writes when the setting is still what was read", () => {
    store.setSetting("filters.saved", [IN_REVIEW], "VP");
    store.applySettingOps([{ op: "expect", key: "filters.saved", value: [IN_REVIEW] }, { op: "set", key: "filters.saved", value: [IN_REVIEW, SILENT] }], "VP");
    expect(store.getSetting("filters.saved")).toEqual([IN_REVIEW, SILENT]);
  });

  it("expects the default when nothing is stored, whatever the key order of an object", () => {
    store.applySettingOps([{ op: "expect", key: "filters.saved", value: [] }, { op: "set", key: "filters.saved", value: [IN_REVIEW] }], "VP");
    store.applySettingOps([{ op: "expect", key: "filters.saved", value: [{ address: IN_REVIEW.address, name: IN_REVIEW.name }] }, { op: "set", key: "filters.saved", value: [] }], "VP");
    expect(store.getSetting("filters.saved")).toEqual([]);
  });

  it("refuses the whole batch when another device changed it in between, and writes nothing", () => {
    // This page read [In review]; another device then added Silent claims.
    store.setSetting("filters.saved", [IN_REVIEW, SILENT], "other-device");
    const error = refused(() =>
      store.applySettingOps([{ op: "expect", key: "filters.saved", value: [IN_REVIEW] }, { op: "set", key: "filters.saved", value: [IN_REVIEW, { name: "Mine", address: "?view=graph" }] }], "VP"),
    );
    expect(error.code).toBe("conflict");
    expect(store.getSetting("filters.saved")).toEqual([IN_REVIEW, SILENT]);
  });
});
