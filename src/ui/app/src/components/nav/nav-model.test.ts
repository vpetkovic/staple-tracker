import { describe, expect, it } from "vitest";
import { TAB_VIEWS, TOP_VIEWS, UNLISTED_VIEWS, VIEWS, VIEW_LABELS, VIEW_SHORT_LABELS, isMachineView, viewControls, viewUsesIssueFilters } from "@/lib/session";
import { NAV_GROUPS, isRailToggleKey, navItemForView, projectCaption, railKeyAction } from "./nav-model";

describe("the rail's groups", () => {
  it("lists every view exactly once, across all groups, except the ones reached through another view", () => {
    const views = NAV_GROUPS.flatMap((group) => group.items.map((entry) => entry.view));
    // Estimates is a lens of Analytics: it keeps its address and has no row of its own.
    expect(UNLISTED_VIEWS).toEqual(["calibration"]);
    expect([...views].sort()).toEqual(VIEWS.filter((view) => !UNLISTED_VIEWS.includes(view)).sort());
    expect(new Set(views).size).toBe(views.length);
  });

  it("opens with Inbox, Autopilot and Queue, then the records in VIEWS order without them", () => {
    expect(NAV_GROUPS.map((group) => group.id)).toEqual(["top", "views", "machine", "foot"]);
    const [top, views] = NAV_GROUPS;
    expect(top!.items.map((entry) => entry.view)).toEqual(["attention", "autopilot", "queue"]);
    expect(top!.items.map((entry) => entry.label)).toEqual(["Inbox", "Autopilot", "Queue"]);
    expect(views!.items.map((entry) => entry.label)).toEqual(["Tasks", "Graph", "Milestones", "Plan"]);
    expect(views!.items.map((entry) => entry.view)).toEqual(["tree", "graph", "milestones", "plan"]);
  });

  it("places the same views first on the phone's tab bar, Tasks after the three", () => {
    expect([...TOP_VIEWS]).toEqual(["attention", "autopilot", "queue"]);
    expect([...TAB_VIEWS]).toEqual(["attention", "autopilot", "queue", "tree"]);
  });

  it("lists Workspaces then the machine's Usage in its own This computer group — Settings' name for it — after the workspace's views", () => {
    expect(NAV_GROUPS.map((group) => group.label)).toEqual(["", "Views", "This computer", ""]);
    const machine = NAV_GROUPS[2]!;
    // Workspaces is first in the foot: the list of what is on this computer, four tiles.
    expect(machine.items.map((entry) => entry.label)).toEqual(["Workspaces", "Usage", "Flows"]);
    // Flows is listed under Usage and belongs to the workspace, not to the computer.
    expect(isMachineView("flows")).toBe(false);
    expect(navItemForView("flows")).toMatchObject({ id: "view:flows", label: "Flows", icon: { displayName: "Workflow" } });
    expect(machine.items.map((entry) => entry.view)).toEqual(["workspaces", "budget", "flows"]);
    expect(navItemForView("workspaces")?.icon.displayName).toBe("LayoutGrid");
    // Analytics reads every workspace on this computer: its row is the rail's last, under Integrations, unlabelled.
    const foot = NAV_GROUPS[3]!;
    expect(foot.items.map((entry) => entry.label)).toEqual(["Analytics"]);
    expect(foot.items.map((entry) => entry.view)).toEqual(["analytics"]);
    expect(navItemForView("analytics")).toMatchObject({ id: "view:analytics", label: "Analytics" });
    expect(navItemForView("calibration")).toBeUndefined();
    expect(navItemForView("budget")).toMatchObject({ id: "view:budget", label: "Usage" });
    expect(navItemForView("attention")).toMatchObject({ id: "view:attention", label: "Inbox" });
    expect(navItemForView("autopilot")).toMatchObject({ id: "view:autopilot", label: "Autopilot" });
  });

  it("calls every view by ONE name: the tab bar says exactly what the rail says", () => {
    for (const view of VIEWS) expect(VIEW_SHORT_LABELS[view]).toBe(VIEW_LABELS[view]);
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
    expect(navItemForView("tree")).toMatchObject({ id: "view:tree", label: "Tasks", view: "tree" });
    // Every rail item wears an icon; a row without one would be the odd one out.
    for (const group of NAV_GROUPS) for (const entry of group.items) expect(entry.icon).toBeTruthy();
  });

  it("hangs the projects off the Tasks row and nowhere else", () => {
    expect(navItemForView("tree")).toMatchObject({
      action: { id: "new-project", label: "New project" },
      subItems: "projects",
    });
    for (const view of VIEWS) {
      if (view === "tree" || UNLISTED_VIEWS.includes(view)) continue;
      const entry = navItemForView(view)!;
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
