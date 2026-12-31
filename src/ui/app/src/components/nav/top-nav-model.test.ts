import { describe, expect, it, vi } from "vitest";
import { registerViewGate } from "@/lib/labs";
import type { ViewName } from "@/lib/session";
import {
  autopilotTabLabel,
  inboxRowMark,
  inboxTabLabel,
  liveScopeWords,
  moreIsCurrent,
  moreSheetViews,
  openRunOnPlainClick,
  phoneTabs,
  scopeIsPlace,
  tabBadgeText,
} from "./top-nav-model";

describe("the Inbox row's mark", () => {
  it("shows what waits and a dot for what is new, and says both to a screen reader", () => {
    expect(inboxRowMark({ waiting: 28, unseen: 2 })).toEqual({ count: "28", fresh: true, spoken: ", 28 waiting, 2 new" });
    expect(inboxRowMark({ waiting: 28, unseen: 0 })).toEqual({ count: "28", fresh: false, spoken: ", 28 waiting" });
  });

  it("is nothing at all when nothing waits", () => {
    expect(inboxRowMark({ waiting: 0, unseen: 0 })).toEqual({ count: null, fresh: false, spoken: "" });
  });
});

describe("a live scope's line", () => {
  const scope = { workspaces: ["acme"], title: "Checkout", sentence: "Working on APP-12", target: "live-2" };

  it("is named for what it is and what it is doing, led by its workspace on All workspaces", () => {
    expect(liveScopeWords(scope, false)).toEqual(["Checkout", "Working on APP-12"]);
    expect(liveScopeWords(scope, true)).toEqual(["acme", "Checkout", "Working on APP-12"]);
    expect(liveScopeWords({ ...scope, workspaces: ["acme", "globex"] }, true)[0]).toBe("acme, globex");
  });

  it("is the page only while its own run is open on Autopilot", () => {
    expect(scopeIsPlace(scope, "autopilot", "live-2")).toBe(true);
    expect(scopeIsPlace(scope, "autopilot", "live-1")).toBe(false);
    // A stale run on another view marks nothing.
    expect(scopeIsPlace(scope, "tree", "live-2")).toBe(false);
    // The run list is the row's place, not the line of a scope several agents work, which leads there.
    expect(scopeIsPlace({ target: null }, "autopilot", null)).toBe(false);
  });
});

describe("a run link's click", () => {
  const click = (over: Partial<{ button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault: vi.fn(),
    ...over,
  });

  it("opens the run in the page on a plain click, instead of loading the link", () => {
    const open = vi.fn();
    const event = click();
    openRunOnPlainClick(event, open);
    expect(open).toHaveBeenCalledOnce();
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it("leaves a modified or middle click to the browser: a new tab, a new window", () => {
    for (const over of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      const open = vi.fn();
      const event = click(over);
      openRunOnPlainClick(event, open);
      expect(open, JSON.stringify(over)).not.toHaveBeenCalled();
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
  });
});

describe("the phone's tab bar", () => {
  it("badges the Inbox with what waits, capped at 99+, and names it in words", () => {
    expect(tabBadgeText(0)).toBeNull();
    expect(tabBadgeText(28)).toBe("28");
    expect(tabBadgeText(99)).toBe("99");
    expect(tabBadgeText(100)).toBe("99+");
    expect(inboxTabLabel(28)).toBe("Inbox, 28 waiting");
    expect(inboxTabLabel(0)).toBe("Inbox");
  });

  it("names Autopilot with how much is live", () => {
    expect(autopilotTabLabel(2)).toBe("Autopilot, 2 live");
    expect(autopilotTabLabel(0)).toBe("Autopilot");
  });

  it("holds Inbox, Tasks, Plan and Milestones, the same places while the unified workflow is on", () => {
    expect(phoneTabs()).toEqual(["attention", "tree", "plan", "milestones"]);
    expect(phoneTabs(undefined, true)).toEqual(phoneTabs());
  });

  it("never gives a tab to a page behind a Labs experiment, on or off, and lists it in More while it is on", () => {
    const remove = registerViewGate("plan", "fixture");
    try {
      expect(phoneTabs()).toEqual(["attention", "tree", "milestones", "graph"]);
      expect(moreSheetViews().views).toEqual(["plan", "pages", "autopilot", "queue", "flows"]);
      expect(moreSheetViews(new Set<ViewName>(["plan"])).views).toEqual(["pages", "autopilot", "queue", "flows"]);
      // Graph is a lens of Tasks while the unified workflow is on, so the next page takes the place.
      expect(phoneTabs(undefined, true)).toEqual(["attention", "tree", "milestones", "autopilot"]);
    } finally {
      remove();
    }
  });

  it("marks More as the page when the view is not one of the tabs", () => {
    for (const view of ["graph", "autopilot", "queue", "flows", "budget"] as const) expect(moreIsCurrent(view, phoneTabs()), view).toBe(true);
    for (const view of ["attention", "tree", "plan", "milestones"] as const) expect(moreIsCurrent(view, phoneTabs()), view).toBe(false);
    // The Graph lens of Tasks is the Tasks tab.
    expect(moreIsCurrent("graph", phoneTabs(undefined, true), true)).toBe(false);
  });

  it("puts every other view in the More sheet in the rail's order, the machine's apart", () => {
    expect(moreSheetViews()).toEqual({ views: ["graph", "pages", "autopilot", "queue", "flows"], machine: ["workspaces", "budget"], foot: ["analytics"] });
    expect(moreSheetViews(undefined, true)).toEqual({ views: ["pages", "autopilot", "queue", "flows"], machine: ["workspaces", "budget"], foot: ["analytics"] });
    // A page for one workspace leaves Workspaces out (lib/labs.ts `hiddenViews` says so).
    expect(moreSheetViews(new Set<ViewName>(["workspaces"])).machine).toEqual(["budget"]);
  });
});
