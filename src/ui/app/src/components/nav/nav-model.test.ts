import { describe, expect, it } from "vitest";
import { DEFAULT_NAV_ORDER, MACHINE_VIEWS, UNLISTED_VIEWS, VIEWS, VIEW_LABELS, isMachineView, tabViews, viewControls, viewUsesIssueFilters, type ViewName } from "@/lib/session";
import { isRailToggleKey, navGroups, projectCaption, railKeyAction } from "./nav-model";

/** The rail's row for a view, whichever group lists it. */
const rowOf = (view: ViewName, unified = false) => navGroups(unified).flatMap((group) => group.items).find((entry) => entry.view === view);
const labels = (unified: boolean) => navGroups(unified).map((group) => group.items.map((entry) => entry.label));

describe("the rail's groups", () => {
  it("lists every view exactly once, across all groups, except the ones reached through another view", () => {
    const views = navGroups().flatMap((group) => group.items.map((entry) => entry.view));
    // Estimates is a lens of Analytics: it keeps its address and has no row of its own.
    expect(UNLISTED_VIEWS).toEqual(["calibration"]);
    expect([...views].sort()).toEqual(VIEWS.filter((view) => !UNLISTED_VIEWS.includes(view)).sort());
    expect(new Set(views).size).toBe(views.length);
  });

  it("leads with Inbox and the work, then what agents do, then the computer's pages", () => {
    expect(navGroups().map((group) => [group.id, group.label])).toEqual([["work", "Inbox and work"], ["agents", "Agents"], ["machine", "This computer"], ["foot", ""]]);
    expect(labels(false)).toEqual([["Inbox", "Tasks", "Plan", "Milestones", "Graph", "Pages"], ["Autopilot", "Queue", "Flows"], ["Workspaces", "Usage"], ["Analytics"]]);
  });

  it("moves no row while the unified workflow is on: Plan is Features in its place, and Graph is folded into Tasks", () => {
    expect(labels(true)).toEqual([["Inbox", "Tasks", "Features", "Milestones", "Pages"], ["Autopilot", "Queue", "Flows"], ["Workspaces", "Usage"], ["Analytics"]]);
  });

  it("wears an icon on every row, the workspaces' four tiles and Flows' own among them", () => {
    for (const group of navGroups()) for (const entry of group.items) expect(entry.icon).toBeTruthy();
    expect(rowOf("workspaces")?.icon.displayName).toBe("LayoutGrid");
    expect(rowOf("flows")).toMatchObject({ id: "view:flows", icon: { displayName: "Workflow" } });
    expect(rowOf("pages")?.icon.displayName).toBe("NotebookText");
    // Flows is a workspace's page, not the computer's.
    expect(isMachineView("flows")).toBe(false);
  });

  it("offers the issue filters only where they narrow something: Tasks and Graph", () => {
    expect(VIEWS.filter((view) => viewUsesIssueFilters(view))).toEqual(["tree", "graph"]);
  });

  it("shows each view only the header controls it honours", () => {
    expect(viewControls("tree")).toEqual({ arrange: true, filter: true, done: true, voided: true });
    // Voided work is listed above Tasks alone; the plan draws its own control.
    // The graph draws the filtered nodes; it has no rows to group or sort.
    // Finished work on the graph is its own View menu's (show, fade, hide): no second Done.
    expect(viewControls("graph")).toEqual({ arrange: false, filter: true, done: false, voided: false });
    // Milestones lists finished milestones when Done is on, and filters nothing else.
    expect(viewControls("milestones")).toEqual({ arrange: false, filter: false, done: true, voided: false });
    for (const view of ["queue", "calibration", "budget"] as const) {
      expect(viewControls(view)).toEqual({ arrange: false, filter: false, done: false, voided: false });
    }
  });

  it("calls the tree view Tasks and keeps its internal value", () => {
    expect(VIEW_LABELS.tree).toBe("Tasks");
    expect(rowOf("tree")).toMatchObject({ id: "view:tree", label: "Tasks", view: "tree" });
  });

  it("hangs the projects off the Tasks row and nowhere else", () => {
    expect(rowOf("tree")).toMatchObject({
      action: { id: "new-project", label: "New project" },
      subItems: "projects",
    });
    for (const view of VIEWS) {
      if (view === "tree" || UNLISTED_VIEWS.includes(view)) continue;
      const entry = rowOf(view)!;
      expect(entry.action, view).toBeUndefined();
      expect(entry.subItems, view).toBeUndefined();
    }
  });

  it("captions a project with its workspace only when the rows span more than one", () => {
    expect(projectCaption("staple", new Set(["staple"]))).toBeNull();
    expect(projectCaption("staple", new Set(["staple", "pinecone"]))).toBe("staple");
    expect(projectCaption("staple", new Set())).toBeNull();
  });
});

describe("the phone's tabs, by rule", () => {
  const every = () => true;

  it("are Inbox and the first three pages of the order", () => {
    expect(tabViews(DEFAULT_NAV_ORDER, every)).toEqual(["attention", "tree", "plan", "milestones"]);
  });

  it("skip a page that is not offered and take the next one down the order", () => {
    expect(tabViews({ first: ["graph", "tree", "plan", "milestones"], second: ["autopilot"] }, (view) => view !== "graph")).toEqual(["attention", "tree", "plan", "milestones"]);
    expect(tabViews(DEFAULT_NAV_ORDER, (view) => view !== "plan")).toEqual(["attention", "tree", "milestones", "graph"]);
  });

  it("stay four whatever the split: a short first group is filled from the second", () => {
    expect(tabViews({ first: ["graph"], second: ["autopilot", "queue", "flows", "tree"] }, every)).toEqual(["attention", "graph", "autopilot", "queue"]);
    expect(tabViews({ first: [], second: ["flows", "queue", "tree"] }, every)).toEqual(["attention", "flows", "queue", "tree"]);
    expect(tabViews({ first: ["graph"], second: ["autopilot", "queue", "flows"] }, (view) => view !== "graph")).toEqual(["attention", "autopilot", "queue", "flows"]);
  });

  it("never hold one of the computer's pages, which the order does not list", () => {
    expect([...DEFAULT_NAV_ORDER.first, ...DEFAULT_NAV_ORDER.second].filter((view) => MACHINE_VIEWS.includes(view))).toEqual([]);
  });
});

describe("the toggle shortcut", () => {
  const key = (over: Partial<Parameters<typeof isRailToggleKey>[0]>) => ({
    key: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...over,
  });

  it("answers a bare [ and a cmd or ctrl backslash", () => {
    expect(isRailToggleKey(key({ key: "[" }))).toBe(true);
    expect(isRailToggleKey(key({ key: "\\", metaKey: true }))).toBe(true);
    expect(isRailToggleKey(key({ key: "\\", ctrlKey: true }))).toBe(true);
  });

  it("leaves every other combination alone", () => {
    expect(isRailToggleKey(key({ key: "\\" }))).toBe(false);
    expect(isRailToggleKey(key({ key: "[", metaKey: true }))).toBe(false);
    expect(isRailToggleKey(key({ key: "[", shiftKey: true }))).toBe(false);
    expect(isRailToggleKey(key({ key: "[", altKey: true }))).toBe(false);
    expect(isRailToggleKey(key({ key: "]" }))).toBe(false);
    expect(isRailToggleKey(key({ key: "k", metaKey: true }))).toBe(false);
  });
});

describe("what the shell does with a key", () => {
  const key = (over: Partial<Parameters<typeof railKeyAction>[0]>) => ({
    key: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...over,
  });
  const quiet = { surfaceOpen: false, typing: false };

  it("lets an open dialog, menu or listbox own the keyboard", () => {
    const busy = { surfaceOpen: true, typing: false };
    expect(railKeyAction(key({ key: "[" }), busy)).toBeNull();
    expect(railKeyAction(key({ key: "\\", metaKey: true }), busy)).toBeNull();
  });

  it("leaves Escape to whatever is open: the shell has no overlay of its own", () => {
    expect(railKeyAction(key({ key: "Escape" }), quiet)).toBeNull();
  });

  it("toggles on the shortcut, except a bare [ typed into a field", () => {
    expect(railKeyAction(key({ key: "[" }), quiet)).toBe("toggle");
    expect(railKeyAction(key({ key: "\\", ctrlKey: true }), quiet)).toBe("toggle");
    expect(railKeyAction(key({ key: "[" }), { ...quiet, typing: true })).toBeNull();
    // cmd-\ can afford to fire from a field: it is not a character anyone types there.
    expect(railKeyAction(key({ key: "\\", metaKey: true }), { ...quiet, typing: true })).toBe("toggle");
    expect(railKeyAction(key({ key: "k", metaKey: true }), quiet)).toBeNull();
  });
});
