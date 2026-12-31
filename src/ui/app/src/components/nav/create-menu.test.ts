/**
 * The create menu (unified workflow): its four items and keys, where New idea is offered, the
 * bare letters the create mount answers, the palette's Create commands, and Tasks' lens model.
 * With the experiment off, C is New task and E and I are nobody's, and the palette has no Create.
 */
import { describe, expect, it } from "vitest";
import { createKeyRequest } from "../CreateIssueMount";
import { buildCommands, filterCommands, type PaletteContext } from "../command-palette/commands";
import { CREATE_ITEMS, createItemsFor } from "../../lib/create-items";
import { ideasOffered, shellLensesFor, viewForTasksLens } from "../../lib/unified-views";

describe("the create menu's items", () => {
  it("are New task, New epic, New idea and New milestone, each with its line and key", () => {
    expect(CREATE_ITEMS.map((item) => [item.label, item.hint, item.key])).toEqual([
      ["New task", "One piece of work", "C"],
      ["New epic", "A feature you start now. No plan needed", "E"],
      ["New idea", "A feature to think through first", "I"],
      ["New milestone", "A date, work from anywhere, and what must be true", null],
    ]);
    // What each asks the create mount for: a task with no kind (the C key's), an epic, an idea, a milestone.
    expect(CREATE_ITEMS.map((item) => item.request)).toEqual([{}, { kind: "epic" }, { idea: true }, { kind: "milestone" }]);
  });

  it("offers New page independently of unified workflow and planning", () => {
    const ids = (unified: boolean, pages: boolean, ideas = true) =>
      createItemsFor({ unified, pages, ideas }).map(item => item.id);
    expect(ids(false, false)).toEqual(["task"]);
    expect(ids(false, true)).toEqual(["task", "page"]);
    expect(ids(true, true)).toEqual(["task", "epic", "idea", "milestone", "page"]);
    expect(ids(true, true, false)).toEqual(["task", "epic", "milestone", "page"]);
  });

  it("leave out New idea where the page's workspace has planning off", () => {
    expect(createItemsFor({ ideas: false, pages: false, unified: true }).map((item) => item.id)).toEqual(["task", "epic", "milestone"]);
    expect(createItemsFor({ ideas: true, pages: false, unified: true }).map((item) => item.id)).toEqual(["task", "epic", "idea", "milestone"]);
    expect(ideasOffered({ mode: "workspace", ws: "", planningEnabled: false })).toBe(false);
    expect(ideasOffered({ mode: "workspace", ws: "", planningEnabled: true })).toBe(true);
    // All workspaces captures into the workspace the dialog asks for.
    expect(ideasOffered({ mode: "hub", ws: "", planningEnabled: false })).toBe(true);
    expect(ideasOffered({ mode: "hub", ws: "acme", planningEnabled: undefined })).toBe(false);
  });
});

describe("the bare letters", () => {
  const on = { unified: true, ideas: true };
  const off = { unified: false, ideas: true };
  it("C is New task whether the experiment is on or off", () => {
    expect(createKeyRequest("c", on)).toEqual({});
    expect(createKeyRequest("C", off)).toEqual({});
  });
  it("E is New epic and I New idea only while the experiment is on", () => {
    expect(createKeyRequest("e", on)).toEqual({ kind: "epic" });
    expect(createKeyRequest("I", on)).toEqual({ idea: true });
    expect(createKeyRequest("e", off)).toBeNull();
    expect(createKeyRequest("i", off)).toBeNull();
    // No idea to capture where planning is off.
    expect(createKeyRequest("i", { unified: true, ideas: false })).toBeNull();
  });
  it("leaves every other key alone", () => {
    for (const key of ["m", "x", "Enter", "Escape", "ArrowDown"]) expect(createKeyRequest(key, on), key).toBeNull();
  });
});

describe("the palette's Create commands", () => {
  const context = (overrides: Partial<PaletteContext> = {}): PaletteContext => ({
    planningEnabled: true,
    unified: true,
    selection: null,
    selectionStatus: null,
    view: "tree",
    ws: "",
    assignee: "",
    workspaces: [{ slug: "acme", prefix: "APP" }],
    hub: false,
    ...overrides,
  });
  const creates = (over: Partial<PaletteContext> = {}) => buildCommands(context(over)).filter((command) => command.id.startsWith("create:"));

  it("lists the menu's items with their keys while the experiment is on", () => {
    expect(creates().map((command) => [command.label, command.hint ?? null])).toEqual([
      ["New task…", "C"],
      ["New epic…", "E"],
      ["New idea…", "I"],
      ["New milestone…", null],
    ]);
    expect(creates()[1]!.action).toEqual({ type: "create", request: { kind: "epic" } });
    expect(filterCommands(buildCommands(context()), "new epic")[0]?.id).toBe("create:epic");
  });

  it("has none with the experiment off, none with no workspace, and no idea where planning is off", () => {
    expect(creates({ unified: false })).toEqual([]);
    expect(creates({ unified: undefined })).toEqual([]);
    expect(creates({ hub: true, workspaces: [] })).toEqual([]);
    expect(creates({ planningEnabled: false }).map((command) => command.id)).toEqual(["create:task", "create:epic", "create:milestone"]);
    expect(creates({ hub: true, planningEnabled: false, workspaces: [{ slug: "acme", prefix: "APP" }, { slug: "globex", prefix: "GLX" }] }).map((command) => command.id)).toContain("create:idea");
  });
});

describe("Tasks' lenses", () => {
  it("are List | Graph on Tasks and its graph while the experiment is on, and nowhere else", () => {
    expect(shellLensesFor("tree", true)).toEqual({ label: "Tasks views", lenses: [{ id: "list", label: "List" }, { id: "graph", label: "Graph" }], active: "list" });
    expect(shellLensesFor("graph", true)?.active).toBe("graph");
    for (const view of ["plan", "milestones", "attention", "queue"] as const) expect(shellLensesFor(view, true), view).toBeNull();
    expect(shellLensesFor("tree", false)).toBeNull();
    expect(shellLensesFor("graph", false)).toBeNull();
  });
  it("a lens is the view it goes to", () => {
    expect(viewForTasksLens("graph")).toBe("graph");
    expect(viewForTasksLens("list")).toBe("tree");
  });
});
