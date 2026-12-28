/**
 * What the rail and the More sheet share: the corner badge's two states, the marks' one
 * register, and that every view row goes through `navigateTo`. Pure helpers, so no session and no DOM.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MARK_CLASS, countBadgeClass, pendingWords, railFocusSelector } from "./nav-shared";

describe("the corner badge", () => {
  it("is quiet by default: the selected tint laid on the surface it sits on, foreground text", () => {
    const rail = countBadgeClass(false, "sidebar");
    expect(rail).toContain("bg-sidebar");
    expect(rail).toContain("ring-sidebar");
    expect(rail).toContain("from-surface-selected");
    expect(rail).toContain("text-foreground");
    expect(rail).not.toContain("--badge-fresh");
    expect(countBadgeClass(false, "card")).toContain("ring-card");
  });

  it("takes the accent, with the page colour as its text, only when something in it is new", () => {
    const fresh = countBadgeClass(true, "sidebar");
    expect(fresh).toContain("bg-[var(--badge-fresh)]");
    expect(fresh).toContain("text-background");
    expect(fresh).not.toContain("from-surface-selected");
    // The solid accent replaces the surface: the two never fight over the background colour.
    expect(fresh).not.toContain("bg-sidebar");
  });
});

describe("the marks' register", () => {
  it("is right-aligned, label size, tabular and tertiary", () => {
    for (const cls of ["ml-auto", "text-label", "tabular-nums", "text-text-tertiary"]) expect(MARK_CLASS).toContain(cls);
  });

  it("words how many join requests wait", () => {
    expect(pendingWords(2)).toBe("2 join requests waiting");
    expect(pendingWords(1)).toBe("1 join request waiting");
    expect(pendingWords(0)).toBeNull();
  });
});

describe("where the focus goes when the rail changes width", () => {
  /** An element whose `closest` answers from the attributes it and its ancestors carry. */
  const at = (attributes: Record<string, string>) => ({
    closest: (selector: string) => {
      const names = [...selector.matchAll(/\[([a-z-]+)/g)].map((match) => match[1]!);
      const hit = names.find((name) => name in attributes);
      return hit ? ({ getAttribute: (name: string) => attributes[name] ?? null } as unknown as Element) : null;
    },
  });

  it("goes to the same row, the head, Settings, Integrations or the theme in the other shape", () => {
    expect(railFocusSelector(at({ "data-nav-item": "view:graph" }))).toBe('[data-nav-item="view:graph"]');
    expect(railFocusSelector(at({ "data-workspace-switcher": "head" }))).toBe('[data-workspace-switcher="head"]');
    expect(railFocusSelector(at({ "data-nav-settings": "true" }))).toBe("[data-nav-settings]");
    expect(railFocusSelector(at({ "data-nav-integrations": "true" }))).toBe("[data-nav-integrations]");
    expect(railFocusSelector(at({ "data-nav-theme": "" }))).toBe("[data-nav-theme]");
  });

  it("takes a sub-row or a row's action to its parent row, and anything else to the fallback", () => {
    expect(railFocusSelector(at({ "data-nav-action": "new-project" }))).toBe('[data-nav-item="view:tree"]');
    // A list and its chevron name the row they belong to.
    for (const hook of ["data-nav-list", "data-nav-list-toggle"]) {
      for (const view of ["autopilot", "plan", "tree"]) expect(railFocusSelector(at({ [hook]: `view:${view}` }))).toBe(`[data-nav-item="view:${view}"]`);
    }
    expect(railFocusSelector(at({}))).toBe("");
  });
});

describe("where a navigation row goes", () => {
  it("is navigateTo on every row of the full rail, the narrow rail, the tab bar and the More sheet", () => {
    // The clicks cannot run without a DOM; what is pinned is that no row goes around the one way to a view.
    const source = (file: string) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
    const rail = source("./NavRail.tsx");
    // The full rail's plain rows, Tasks, Features and Queue, the narrow rail's, both feet's pages, and the full rail's Autopilot with its runs.
    expect(rail.match(/navigateTo\(session, entry\.view\)/g)).toHaveLength(6);
    expect(rail).toContain("onSelect={(view) => navigateTo(session, view)}");
    const sheet = source("./ViewTabBar.tsx");
    expect(sheet).toContain("onSelect={(view) => navigateTo(session, view)}");
    expect(sheet.match(/navigateTo\(session, view\)/g)).toHaveLength(2);
    for (const text of [rail, sheet]) {
      expect(text).not.toMatch(/session\.setView\(/);
      expect(text).not.toMatch(/session\.showAllTasks\(/);
    }
  });
});
