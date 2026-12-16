/**
 * The unified workflow's view registry, the features in progress the rail lists, and the address
 * of the Graph lens of Tasks: pure functions, each given `unified` and checked both ways.
 */
import { describe, expect, it } from "vitest";
import { emptyFilters } from "./filters";
import { VIEWS, VIEW_LABELS } from "./session";
import { readShellUrl, withShellState, type ShellUrlState } from "./session-url";
import { featureSubRows, featuresInProgressWords, shortFeatureTitle, startedFeatures } from "./started-features";
import type { Issue, IssueRow } from "./types";
import { asksForGraphLens, featuresOffered, navOwnerOf, pageTitle, tasksLensOf, viewLabelFor } from "./unified-views";

describe("the view registry", () => {
  it("names every view as before while the workflow is off", () => {
    for (const view of VIEWS) {
      expect(viewLabelFor(view, false)).toBe(VIEW_LABELS[view]);
      expect(navOwnerOf(view, false)).toBe(view);
      expect(tasksLensOf(view, false)).toBeNull();
      expect(pageTitle(view, false)).toEqual({ name: VIEW_LABELS[view], lens: null });
    }
  });

  it("calls Plan Features and the graph the Graph lens of Tasks while it is on, and keeps the ids", () => {
    expect(viewLabelFor("plan", true)).toBe("Features");
    expect(viewLabelFor("milestones", true)).toBe("Milestones");
    expect(viewLabelFor("tree", true)).toBe("Tasks");
    expect(tasksLensOf("graph", true)).toBe("graph");
    expect(navOwnerOf("graph", true)).toBe("tree");
    expect(navOwnerOf("plan", true)).toBe("plan");
    expect(pageTitle("graph", true)).toEqual({ name: "Tasks", lens: "Graph" });
    expect(pageTitle("plan", true)).toEqual({ name: "Features", lens: null });
  });

  it("offers Features where planning is on, and on All workspaces only while the workflow is on", () => {
    expect(featuresOffered({ planningEnabled: true, allWorkspaces: false }, false)).toBe(true);
    expect(featuresOffered({ planningEnabled: false, allWorkspaces: true }, false)).toBe(false);
    expect(featuresOffered({ planningEnabled: undefined, allWorkspaces: true }, true)).toBe(true);
    expect(featuresOffered({ planningEnabled: false, allWorkspaces: false }, true)).toBe(false);
  });
});

const BASE = "http://127.0.0.1:4410/";
const state = (over: Partial<ShellUrlState> = {}): ShellUrlState => ({ ws: "", view: "tree", filters: emptyFilters(), focus: null, run: null, ...over });
const search = (href: string) => new URL(href).search;

describe("the address of Tasks › Graph", () => {
  it("rewrites the graph to view=tasks&lens=graph while the workflow is on, keeping its layout and filters", () => {
    const graph = state({ ws: "acme", view: "graph", filters: { ...emptyFilters(), dims: { status: ["todo"] } } });
    expect(search(withShellState(`${BASE}?view=graph&graph=abc`, graph, { unifiedWorkflow: true }))).toBe("?ws=acme&view=tasks&lens=graph&status=todo&graph=abc");
    // Leaving it drops the lens, as the graph's layout is dropped.
    expect(search(withShellState(`${BASE}?view=tasks&lens=graph&graph=abc`, state({ ws: "acme" }), { unifiedWorkflow: true }))).toBe("?ws=acme&view=tasks");
  });

  it("leaves another page's own lens alone while the workflow is on (Analytics keeps its lens there)", () => {
    const analytics = state({ ws: "acme", view: "analytics" });
    expect(search(withShellState(`${BASE}?ws=acme&view=analytics&lens=return`, analytics, { unifiedWorkflow: true }))).toBe("?ws=acme&view=analytics&lens=return");
    // The Graph lens does not ride along onto another page.
    expect(search(withShellState(`${BASE}?ws=acme&view=tasks&lens=graph`, analytics, { unifiedWorkflow: true }))).toBe("?ws=acme&view=analytics");
  });

  it("leaves every address as it was while the workflow is off or not known yet", () => {
    for (const unifiedWorkflow of [false, undefined]) {
      expect(search(withShellState(`${BASE}?view=graph&graph=abc`, state({ view: "graph" }), { unifiedWorkflow }))).toBe("?view=graph&graph=abc");
      // A `lens` it did not write is a parameter like any other it does not own: kept.
      expect(search(withShellState(`${BASE}?view=tasks&lens=graph`, state(), { unifiedWorkflow }))).toBe("?view=tasks&lens=graph");
      expect(withShellState(`${BASE}?view=graph`, state({ view: "graph" }), { unifiedWorkflow })).toBe(withShellState(`${BASE}?view=graph`, state({ view: "graph" })));
    }
  });

  it("reads Tasks › Graph as Tasks with a lens asked for, which the page honours only while the workflow is on", () => {
    expect(readShellUrl("?view=tasks&lens=graph")?.view).toBe("tree");
    expect(asksForGraphLens("?view=tasks&lens=graph")).toBe(true);
    expect(asksForGraphLens("?view=tree&lens=Graph")).toBe(true);
    expect(asksForGraphLens("?view=tasks")).toBe(false);
    expect(asksForGraphLens("?view=plan&lens=graph")).toBe(false);
  });
});

let n = 0;
function row(over: Partial<Issue> & { workspace?: string } = {}): IssueRow {
  const { workspace = "acme", ...issue } = over;
  n += 1;
  return {
    workspace,
    claim: null,
    issue: {
      id: `id-${n}`,
      identifier: `APP-${n}`,
      title: `Task ${n}`,
      kind: "task",
      parentId: null,
      startedAt: null,
      completedAt: null,
      cancelledAt: null,
      updatedAt: "2026-12-01T00:00:00.000Z",
      ...issue,
    } as Issue,
  };
}
const epic = (over: Partial<Issue> & { workspace?: string } = {}) => row({ kind: "epic", startedAt: "2026-12-01T00:00:00.000Z", ...over });

describe("the features in progress", () => {
  it("are started epics that are neither done nor cancelled, plain or promoted alike", () => {
    const rows = [
      epic({ identifier: "APP-1", title: "Plain epic" }),
      epic({ identifier: "APP-2", title: "Promoted idea", ideaNumber: "I-APP-4" }),
      epic({ identifier: "APP-3", completedAt: "2026-12-05T00:00:00.000Z" }),
      epic({ identifier: "APP-4", cancelledAt: "2026-12-05T00:00:00.000Z" }),
      row({ identifier: "APP-5", kind: "epic" }),
      row({ identifier: "APP-6", kind: "idea", startedAt: "2026-12-01T00:00:00.000Z" }),
      row({ identifier: "APP-7", startedAt: "2026-12-01T00:00:00.000Z" }),
    ];
    expect(startedFeatures(rows).map((feature) => feature.identifier).sort()).toEqual(["APP-1", "APP-2"]);
    expect(startedFeatures([row()])).toEqual([]);
  });

  it("count every descendant's work, not cancelled work, and order by the latest activity anywhere under them", () => {
    const quiet = epic({ identifier: "APP-10", updatedAt: "2026-12-09T00:00:00.000Z" });
    const busy = epic({ identifier: "APP-11", updatedAt: "2026-12-01T00:00:00.000Z" });
    const child = row({ parentId: busy.issue.id, completedAt: "2026-12-02T00:00:00.000Z" });
    const grandchild = row({ parentId: child.issue.id, updatedAt: "2026-12-10T00:00:00.000Z" });
    const dropped = row({ parentId: busy.issue.id, cancelledAt: "2026-12-03T00:00:00.000Z" });
    // Same parent id in another workspace is not under it.
    const elsewhere = row({ workspace: "globex", parentId: busy.issue.id });
    const features = startedFeatures([quiet, busy, child, grandchild, dropped, elsewhere]);
    expect(features.map((feature) => feature.identifier)).toEqual(["APP-11", "APP-10"]);
    expect(features[0]).toMatchObject({ percent: 50, lastActivity: "2026-12-10T00:00:00.000Z" });
    expect(features[1]!.percent).toBeNull();
  });

  it("round the percent down from the exact product, as the server does", () => {
    const parent = epic();
    const tasks = Array.from({ length: 50 }, (_, i) => row({ parentId: parent.issue.id, completedAt: i < 29 ? "2026-12-02T00:00:00.000Z" : null }));
    expect(startedFeatures([parent, ...tasks])[0]!.percent).toBe(58);
  });

  it("fold past the limit into n more, and say how many are in progress", () => {
    const rows = Array.from({ length: 6 }, (_, i) => epic({ updatedAt: `2026-12-0${i + 1}T00:00:00.000Z` }));
    const { shown, more } = featureSubRows(startedFeatures(rows), 4);
    expect(shown).toHaveLength(4);
    expect(more).toBe(2);
    expect(featureSubRows(startedFeatures(rows.slice(0, 2)), 4).more).toBe(0);
    expect(featuresInProgressWords(3)).toBe("3 in progress");
    expect(featuresInProgressWords(0)).toBeNull();
  });

  it("are titled up to the first colon", () => {
    expect(shortFeatureTitle("Billing: invoices and refunds")).toBe("Billing");
    expect(shortFeatureTitle("Search")).toBe("Search");
    expect(shortFeatureTitle(": odd")).toBe(": odd");
  });
});
