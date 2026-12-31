/**
 * The navigation while the unified workflow is on: the desk's full and narrow rails, the top bar,
 * the phone's tab bar and its More sheet. Rendered to strings, as every nav test here is.
 *
 * With the experiment off every one of these draws what it drew before; `nav-rail.test.tsx`
 * ("with the unified workflow off") and the existing rail, phone and palette tests pin that, and
 * the last block here checks the same surfaces flip back.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { AppShell } from "@/components/AppShell";
import { buildFilterContext } from "@/lib/filter-dimensions";
import { emptyFilters } from "@/lib/filters";
import { AttentionContext } from "@/lib/attention";
import { SessionContext, navigateTo, type StapleSession } from "@/lib/session";
import { DEFAULT_SORT } from "@/lib/sort-modes";
import type { Project, ProjectRow } from "@/lib/types";
import { NO_RAIL_FEATURES, StartedFeaturesContext, type RailFeature, type RailFeatures } from "@/lib/started-features";
import { NavRail } from "./NavRail";
import { MoreSheetBody, ViewTabs } from "./ViewTabBar";

const noop = () => {};
const ON: StapleSession["labs"] = { computer: { unifiedWorkflow: true }, workspaces: {} };
const OFF: StapleSession["labs"] = { computer: { unifiedWorkflow: false }, workspaces: {} };

let n = 0;
/** A feature in progress as App hands it to the rail (the server's `summary=started` read, worded). */
const feature = (title: string, percent: number, workspace = "acme"): RailFeature => {
  n += 1;
  return { workspace, ref: `APP-${n}`, title, percent };
};

const project: Project = {
  id: "p-1",
  slug: "docs",
  name: "Docs",
  kind: "unmanaged",
  sourceKind: null,
  source: null,
  createdAt: "2026-09-05T00:00:00.000Z",
  updatedAt: "2026-09-05T00:00:00.000Z",
};
const PROJECTS: ProjectRow[] = [{ workspace: "acme", project }];

function session(over: Partial<StapleSession> = {}): StapleSession {
  return {
    planningEnabled: true,
    labs: ON,
    mode: "workspace",
    workspaces: [{ slug: "acme", prefix: "APP" }],
    view: "tree",
    setView: noop,
    milestoneFocus: null,
    focusMilestone: noop,
    run: null,
    openRun: noop,
    openHorizon: noop,
    projects: { data: PROJECTS, error: undefined, loading: false, reload: noop },
    focusProject: noop,
    showAllTasks: noop,
    openAddress: noop,
    ws: "",
    setWs: noop,
    issues: { data: [], error: undefined, loading: false, reload: noop },
    filters: emptyFilters(),
    setFilters: noop,
    filterContext: buildFilterContext([]),
    assignee: "",
    setAssignee: noop,
    groupBy: "none",
    setGroupBy: noop,
    sort: DEFAULT_SORT,
    setSort: noop,
    visibleOrder: [],
    publishVisibleOrder: noop,
    selection: null,
    open: noop,
    pin: noop,
    close: noop,
    version: 1,
    refresh: noop,
    ...over,
  };
}

const NO_ATTENTION = { data: { rows: [], workspaces: [], failed: [], now: "2026-12-10T12:00:00.000Z" }, error: undefined, loading: false, reload: noop };
const render = (node: ReactElement, over: Partial<StapleSession> = {}, started: RailFeatures = NO_RAIL_FEATURES) =>
  renderToStaticMarkup(
    <SessionContext.Provider value={session(over)}>
      <AttentionContext value={NO_ATTENTION}>
        <StartedFeaturesContext value={started}>{node}</StartedFeaturesContext>
      </AttentionContext>
    </SessionContext.Provider>,
  );
const rail = (over: Partial<StapleSession> = {}, started?: RailFeatures) => render(<NavRail mode="full" />, over, started);
const narrow = (over: Partial<StapleSession> = {}, started?: RailFeatures) => render(<NavRail mode="narrow" />, over, started);

const HUB: Partial<StapleSession> = {
  mode: "hub",
  ws: "",
  planningEnabled: false,
  workspaces: [
    { slug: "acme", prefix: "APP" },
    { slug: "globex", prefix: "GLX" },
  ],
};

/** A rail's rows, in order, by view. */
const rowsOf = (markup: string) => [...markup.matchAll(/data-nav-item="view:([^"]+)"/g)].map((match) => match[1]!);
/** The rows with the workflow on: the rail without it, less Graph. */
const UNIFIED_ROWS = ["attention", "tree", "plan", "milestones", "autopilot", "queue", "flows"];

describe("the full rail with the unified workflow on", () => {
  it("moves no row: the rail with it off, less Graph, on one workspace and on All workspaces, at either width", () => {
    expect(rowsOf(rail())).toEqual([...UNIFIED_ROWS, "budget", "analytics"]);
    expect(rowsOf(rail(HUB))).toEqual([...UNIFIED_ROWS, "workspaces", "budget", "analytics"]);
    for (const draw of [rail, narrow]) {
      for (const over of [{}, HUB]) expect(rowsOf(draw(over))).toEqual(rowsOf(draw({ ...over, labs: OFF })).filter((view) => view !== "graph"));
    }
    const markup = rail();
    expect(markup).toMatch(/data-nav-item="view:plan"[^>]*>[\s\S]*?Features<\/span>/);
    expect(markup).not.toContain('data-nav-item="view:graph"');
    expect(markup).not.toContain(">Plan</span>");
  });

  it("keeps what agents do and the foot exactly as they are", () => {
    const on = rail();
    const off = rail({ labs: OFF });
    expect(on.slice(on.indexOf('data-nav-group="agents"'))).toEqual(off.slice(off.indexOf('data-nav-group="agents"')));
  });

  it("lists no projects and no New project under Tasks: projects are a filter of Tasks", () => {
    const markup = rail();
    expect(markup).not.toContain('data-nav-list="view:tree"');
    expect(markup).not.toContain('data-nav-action="new-project"');
    // With it off, the same session lists them.
    expect(rail({ labs: OFF })).toContain('data-nav-project="p-1"');
  });

  it("draws the graph as Tasks: the Tasks row is the place on its Graph lens", () => {
    const markup = rail({ view: "graph" });
    expect(markup).toMatch(/data-nav-item="view:tree"[^>]*aria-current="page"/);
    expect(markup.match(/aria-current="page"/g)).toHaveLength(1);
    expect(rail({ view: "plan" })).toMatch(/data-nav-item="view:plan"[^>]*aria-current="page"/);
  });

  const listOf = (markup: string) => /<ul[^>]*data-nav-list="view:plan"[\s\S]*?<\/ul>/.exec(markup)?.[0] ?? "";
  const rowOf = (markup: string) => /<button[^>]*data-nav-item="view:plan"[\s\S]*?<\/button>/.exec(markup)![0];
  const moving = (count: number, more = 0): RailFeatures => ({ features: Array.from({ length: count }, (_, i) => feature(`Feature ${i + 1}`, 10)), more });

  it("lists the features with work moving under Features in the server's order, with the percent done, open as it starts", () => {
    const started = { features: [feature("Search", 75), feature("Exports", 100), feature("Onboarding tour", 0), feature("Billing: invoices and refunds", 25)], more: 0 };
    const markup = rail({}, started);
    const list = listOf(markup);
    const titles = [...list.matchAll(/<span class="min-w-0 flex-1 truncate">([^<]+)<\/span>/g)].map((match) => match[1]);
    // The whole title, never cut at a colon: the row's CSS ends it with an ellipsis where it runs out.
    expect(titles).toEqual(["Search", "Exports", "Onboarding tour", "Billing: invoices and refunds"]);
    expect(list).toContain('title="Billing: invoices and refunds"');
    expect(list).toMatch(/Search<\/span><span[^>]*data-nav-feature-percent[^>]*>75%/);
    expect(list).toMatch(/Exports<\/span><span[^>]*data-nav-feature-percent[^>]*>100%/);
    expect(list).toContain('aria-label="Billing: invoices and refunds, 25% done"');
    expect(markup).toMatch(/aria-label="Features in progress, 4"[^>]*aria-expanded="true"/);
    expect(rowOf(markup)).not.toContain("data-nav-held");
  });

  it("draws at most five lines: up to five features all of them, from six four and the count of the rest", () => {
    const drawn = (count: number) => {
      const list = listOf(rail({}, moving(count)));
      return { lines: list.match(/data-nav-feature="/g)?.length, more: />(\d+ more)</.exec(list)?.[1] ?? null };
    };
    expect(drawn(1)).toEqual({ lines: 1, more: null });
    expect(drawn(5)).toEqual({ lines: 5, more: null });
    expect(drawn(6)).toEqual({ lines: 4, more: "2 more" });
    expect(drawn(12)).toEqual({ lines: 4, more: "8 more" });
  });

  it("says how many are moving while the list is closed, under the key a fold was always kept", () => {
    vi.stubGlobal("window", { location: { href: "http://127.0.0.1/" }, localStorage: { getItem: (key: string) => (key === "staple:rail:features-folded:v1" ? "1" : null) } });
    try {
      const closed = rail({}, moving(7));
      expect(listOf(closed)).toBe("");
      expect(rowOf(closed)).toMatch(/aria-label="Features, 7 moving"[\s\S]*data-nav-held[^>]*>7 moving</);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("counts the features the server did not list too: 80 moving are four lines and 76 more", () => {
    const markup = rail({}, { features: Array.from({ length: 50 }, (_, i) => feature(`Feature ${i}`, 10)), more: 30 });
    expect(markup).toContain(">76 more</span>");
    expect(markup).toContain('aria-label="Features in progress, 80"');
    expect(markup).not.toContain("46 more");
  });

  it("shows each feature's workspace tile on All workspaces, and nothing under Features with none started", () => {
    const markup = rail(HUB, { features: [feature("Search", 50, "globex")], more: 0 });
    expect(markup).toContain('data-nav-feature-tile="globex"');
    expect(markup).toContain('title="Search · globex"');
    expect(rail()).not.toContain('data-nav-list');
  });
});

describe("the narrow rail with the unified workflow on", () => {
  it("has the full rail's rows and names how many features are moving", () => {
    const markup = narrow({}, { features: [feature("Search", 50), feature("Exports", 0)], more: 3 });
    expect(rowsOf(markup)).toEqual([...UNIFIED_ROWS, "budget", "analytics"]);
    // Every feature with work moving counts, the ones past what the server sends too.
    expect(markup).toContain('aria-label="Features, 5 moving"');
    expect(markup).not.toContain("data-nav-list");
    expect(narrow({ view: "graph" })).toMatch(/data-nav-item="view:tree"[^>]*aria-current="page"|aria-current="page"[^>]*data-nav-item="view:tree"/);
  });
});

describe("the top bar with the unified workflow on", () => {
  const bar = (over: Partial<StapleSession>) => {
    const markup = render(<AppShell><div /></AppShell>, over);
    return markup.slice(markup.indexOf("data-top-bar-title"), markup.indexOf("</h1>") + 800);
  };
  it("names Plan Features and the graph Tasks › Graph", () => {
    expect(bar({ view: "plan" })).toContain(">Features</h1>");
    const graph = bar({ view: "graph" });
    // The heading's name carries the lens for a screen reader; the lens control beside it shows it.
    expect(graph).toMatch(/>Tasks<span class="sr-only"> › Graph<\/span><\/h1>/);
    // Off: the very words of before.
    expect(bar({ view: "plan", labs: OFF })).toContain(">Plan</h1>");
    expect(bar({ view: "graph", labs: OFF })).toContain(">Graph</h1>");
    expect(bar({ view: "graph", labs: OFF })).not.toContain("data-top-bar-lens");
  });

  /** The tablist's lenses as drawn: id and whether it is the chosen one. */
  const lensesIn = (markup: string) =>
    [...markup.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map((tag) => `${/data-lens="([^"]+)"/.exec(tag[0])?.[1]}:${/aria-selected="(true|false)"/.exec(tag[0])?.[1]}`);
  const slotOf = (markup: string) => {
    const at = markup.indexOf("data-top-bar-lens-slot");
    return at === -1 ? null : markup.slice(at, markup.indexOf("data-top-search"));
  };

  it("draws Tasks' lenses, List | Graph, in the slot after the page name", () => {
    const list = slotOf(render(<AppShell><div /></AppShell>, { view: "tree" }))!;
    expect(list).toContain('role="tablist"');
    expect(list).toContain('aria-label="Tasks views"');
    expect(lensesIn(list)).toEqual(["list:true", "graph:false"]);
    const graph = slotOf(render(<AppShell><div /></AppShell>, { view: "graph" }))!;
    expect(lensesIn(graph)).toEqual(["list:false", "graph:true"]);
    // The slot comes straight after the heading, before the sync state and the bar's right side.
    const markup = render(<AppShell><div /></AppShell>, { view: "tree" });
    expect(markup.indexOf("</h1>")).toBeLessThan(markup.indexOf("data-top-bar-lens-slot"));
    // No segment points at a panel the shell never draws.
    expect(list).not.toContain("aria-controls");
  });

  it("reserves the space after the Inbox title for its own tabs in both workflows", () => {
    for (const labs of [ON, OFF]) {
      const markup = render(<AppShell><div /></AppShell>, { view: "attention", labs });
      expect(markup).toMatch(/>Inbox<\/h1>\s*<div data-top-bar-lens-slot/);
      expect(slotOf(markup)).not.toContain("data-lens-control");
    }
  });

  it("keeps the slot empty on other pages without shell lenses and omits it when the experiment is off", () => {
    for (const view of ["queue", "plan", "milestones", "autopilot"] as const) {
      const slot = slotOf(render(<AppShell><div /></AppShell>, { view }))!;
      expect(slot, view).not.toContain("data-lens-control");
    }
    for (const view of ["tree", "graph", "plan", "queue", "milestones", "autopilot"] as const) {
      const off = render(<AppShell><div /></AppShell>, { view, labs: OFF });
      expect(off, view).not.toContain("data-top-bar-lens-slot");
      expect(off, view).not.toContain("data-lens-control");
    }
  });
});

describe("New task with the unified workflow on", () => {
  const right = (over: Partial<StapleSession>) => {
    const markup = render(<AppShell><div /></AppShell>, over);
    return markup.slice(markup.indexOf("data-top-search"), markup.indexOf("</header>"));
  };

  it("is a split button: New task in one click, and the caret that opens the create menu", () => {
    const markup = right({});
    expect(markup).toMatch(/role="group" aria-label="Create" data-create-split/);
    // New task is still the plain button, C on it, and comes first.
    expect(markup).toMatch(/data-top-new-task="true"[^>]*aria-keyshortcuts="C"/);
    const caret = /<button[^>]*data-create-menu-trigger[^>]*>/.exec(markup)?.[0] ?? "";
    expect(caret).toContain('aria-label="More to create"');
    expect(caret).toContain('aria-haspopup="menu"');
    expect(markup.indexOf("data-top-new-task")).toBeLessThan(markup.indexOf("data-create-menu-trigger"));
  });

  it.each([false, true])("keeps New task primary on Pages with unified workflow %s", unifiedWorkflow => {
    const markup = right({ view: "pages", labs: { computer: { unifiedWorkflow, pages: true }, workspaces: {} } });
    expect(markup).toContain("data-top-new-task");
    expect(markup).toContain("data-create-menu-trigger");
    expect(markup).not.toContain("data-new-page");
  });

  it("is the plain New task button with the experiment off", () => {
    const markup = right({ labs: OFF });
    expect(markup).toContain("data-top-new-task");
    expect(markup).not.toContain("data-create-split");
    expect(markup).not.toContain("data-create-menu-trigger");
    expect(markup).not.toContain("aria-haspopup");
  });

  it("offers nothing to create on All workspaces with no workspace, on or off", () => {
    for (const labs of [ON, OFF]) {
      const markup = right({ ...HUB, workspaces: [], labs });
      expect(markup).not.toContain("data-top-new-task");
      expect(markup).not.toContain("data-create-split");
    }
  });
});

describe("the phone with the unified workflow on", () => {
  const tabs = (view: StapleSession["view"], unified: boolean) =>
    renderToStaticMarkup(<ViewTabs view={view} waiting={0} live={0} liveTone={null} moreOpen={false} onSelect={noop} onMore={noop} unified={unified} />);
  const sheet = (over: Partial<StapleSession> = {}, started?: RailFeatures) => render(<MoreSheetBody onChoose={noop} onClose={noop} onCloseThen={noop} />, over, started);

  it("keeps the tab bar, with Tasks the tab on the Graph lens", () => {
    expect(tabs("graph", true)).toMatch(/data-view-tab="tree"[^>]*aria-current="page"/);
    expect(tabs("graph", true)).not.toMatch(/data-view-tab="more"[^>]*aria-current/);
    // Off, the graph is one of More's views.
    expect(tabs("graph", false)).toMatch(/data-view-tab="more"[^>]*aria-current="page"/);
  });

  it("leads More with up to three features in progress, then the pages that are not tabs, and no Projects", () => {
    const started = { features: [0, 1, 2, 3].map((i) => feature(`Feature ${i}`, 10)), more: 0 };
    const views = (markup: string) => [...markup.matchAll(/data-more-view="([^"]+)"/g)].map((match) => match[1]);
    const markup = sheet({}, started);
    // One workspace's page: Workspaces is the page for every workspace's (`ALL_WORKSPACES_VIEWS`).
    expect(views(markup)).toEqual(["autopilot", "queue", "flows", "budget", "analytics"]);
    expect(views(sheet(HUB))).toEqual(["autopilot", "queue", "flows", "workspaces", "budget", "analytics"]);
    expect(markup).toContain(">Features in progress</h3>");
    expect(markup.match(/data-more-feature=/g)).toHaveLength(3);
    // A sheet row shows the whole title, cut by CSS, never at a colon.
    const long = sheet({}, { features: [feature("Billing: invoices and refunds", 25)], more: 0 });
    expect(long).toMatch(/data-more-feature="[^"]+"[^>]*title="Billing: invoices and refunds"/);
    expect(long).toContain('<span class="truncate">Billing: invoices and refunds</span>');
    expect(markup.lastIndexOf("data-more-feature")).toBeLessThan(markup.indexOf('data-more-view="autopilot"'));
    expect(markup).not.toContain('data-more-section="projects"');
    expect(markup).toContain('data-more-section="machine"');
    // Off, the same session lists Graph before them, and the projects.
    const off = sheet({ labs: OFF }, started);
    expect(views(off)).toEqual(["graph", "autopilot", "queue", "flows", "budget", "analytics"]);
    expect(off).toContain('data-more-section="projects"');
    expect(off).not.toContain("data-more-feature");
  });

  it("names each feature's workspace on All workspaces", () => {
    const markup = sheet(HUB, { features: [feature("Search", 0, "globex")], more: 0 });
    expect(markup).toMatch(/data-more-feature="[^"]+"[\s\S]*?>globex<\/span>/);
  });
});

describe("Tasks from a menu", () => {
  it("keeps a project filter while the unified workflow is on, and clears it as before while it is off", () => {
    const calls: string[] = [];
    const target = { setView: (view: string) => calls.push(`view:${view}`), showAllTasks: () => calls.push("all") };
    navigateTo({ ...target, labs: ON }, "tree");
    navigateTo({ ...target, labs: OFF }, "tree");
    navigateTo(target, "tree");
    expect(calls).toEqual(["view:tree", "all", "all"]);
  });
});
