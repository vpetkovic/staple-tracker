/**
 * The unified workflow's view registry, the features in progress the rail lists, and the address
 * of the Graph lens of Tasks: pure functions, each given `unified` and checked both ways.
 */
import { describe, expect, it } from "vitest";
import { emptyFilters } from "./filters";
import { VIEWS, VIEW_LABELS } from "./session";
import { readShellUrl, withShellState, type ShellUrlState } from "./session-url";
import { featuresInProgressWords, railFeatures, shortFeatureTitle } from "./started-features";
import type { StartedFeatureData, StartedFeaturesData } from "./plan-types";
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

describe("the features in progress", () => {
  const data = (features: Array<Partial<StartedFeatureData>>, more = 0): StartedFeaturesData => ({
    features: features.map((over, i) => ({ id: `id-${i}`, identifier: `APP-${i}`, number: null, title: `Feature ${i}`, percent: 0, lastActivityAt: "2026-12-01T00:00:00.000Z", ...over })),
    more,
  });

  it("are the server's rows in its order, titled up to the first colon, with its percent and how many more", () => {
    const rows = railFeatures(data([{ title: "Billing: invoices and refunds", percent: 58 }, { title: "Search", percent: 100 }], 3), "acme");
    expect(rows.more).toBe(3);
    expect(rows.features).toEqual([
      { workspace: "acme", ref: "APP-0", title: "Billing: invoices and refunds", shortTitle: "Billing", percent: 58 },
      { workspace: "acme", ref: "APP-1", title: "Search", shortTitle: "Search", percent: 100 },
    ]);
  });

  it("name each feature's own workspace on a read of every workspace, and open an idea by its number", () => {
    const rows = railFeatures(data([{ workspace: "globex", identifier: null, number: "I-GLX-4" }, { identifier: null, number: null }]), "");
    expect(rows.features).toEqual([{ workspace: "globex", ref: "I-GLX-4", title: "Feature 0", shortTitle: "Feature 0", percent: 0 }]);
  });

  it("are none before the server answers, and say how many are in progress", () => {
    expect(railFeatures(undefined, "acme")).toEqual({ features: [], more: 0 });
    // A server where the experiment was just turned off answers the plan, with no summary in it.
    expect(railFeatures({ enabled: true, horizons: [] } as unknown as StartedFeaturesData, "acme")).toEqual({ features: [], more: 0 });
    expect(featuresInProgressWords(3)).toBe("3 in progress");
    expect(featuresInProgressWords(0)).toBeNull();
  });

  it("are titled up to the first colon", () => {
    expect(shortFeatureTitle("Billing: invoices and refunds")).toBe("Billing");
    expect(shortFeatureTitle("Search")).toBe("Search");
    expect(shortFeatureTitle(": odd")).toBe(": odd");
  });
});
