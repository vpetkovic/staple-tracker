/**
 * The navigation while the unified workflow is on: the desk's full and narrow rails, the top bar,
 * the phone's tab bar and its More sheet. Rendered to strings, as every nav test here is.
 *
 * With the experiment off every one of these draws what it drew before; `nav-rail.test.tsx`
 * ("with the unified workflow off") and the existing rail, phone and palette tests pin that, and
 * the last block here checks the same surfaces flip back.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { AppShell } from "@/components/AppShell";
import { buildFilterContext } from "@/lib/filter-dimensions";
import { emptyFilters } from "@/lib/filters";
import { AttentionContext } from "@/lib/attention";
import { SessionContext, navigateTo, type StapleSession } from "@/lib/session";
import { DEFAULT_SORT } from "@/lib/sort-modes";
import type { Issue, IssueRow, Project, ProjectRow } from "@/lib/types";
import { NavRail } from "./NavRail";
import { MoreSheetBody, ViewTabs } from "./ViewTabBar";

const noop = () => {};
const ON: StapleSession["labs"] = { computer: { unifiedWorkflow: true }, workspaces: {} };
const OFF: StapleSession["labs"] = { computer: { unifiedWorkflow: false }, workspaces: {} };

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
      description: null,
      status: "todo",
      statusVersion: 1,
      kind: "task",
      priority: "medium",
      parentId: null,
      depth: 0,
      assignee: null,
      createdBy: null,
      labels: [],
      acceptanceCriteria: null,
      startedAt: null,
      completedAt: null,
      cancelledAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      ...issue,
    } as Issue,
  };
}

/** A started epic with `done` of `total` tasks finished, last touched on `day`. */
function feature(title: string, day: string, done: number, total: number, workspace = "acme"): IssueRow[] {
  const epic = row({ workspace, kind: "epic", title, status: "in_progress", startedAt: "2026-12-01T00:00:00.000Z", updatedAt: `2026-12-${day}T00:00:00.000Z` });
  const tasks = Array.from({ length: total }, (_, i) =>
    row({ workspace, parentId: epic.issue.id, completedAt: i < done ? "2026-12-02T00:00:00.000Z" : null, status: i < done ? "done" : "todo" }),
  );
  return [epic, ...tasks];
}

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
const render = (node: ReactElement, over: Partial<StapleSession> = {}) =>
  renderToStaticMarkup(
    <SessionContext.Provider value={session(over)}>
      <AttentionContext value={NO_ATTENTION}>{node}</AttentionContext>
    </SessionContext.Provider>,
  );
const rail = (over: Partial<StapleSession> = {}) => render(<NavRail mode="full" />, over);
const narrow = (over: Partial<StapleSession> = {}) => render(<NavRail mode="narrow" />, over);
const issues = (data: IssueRow[]): Partial<StapleSession> => ({ issues: { data, error: undefined, loading: false, reload: noop } });

const HUB: Partial<StapleSession> = {
  mode: "hub",
  ws: "",
  planningEnabled: false,
  workspaces: [
    { slug: "acme", prefix: "APP" },
    { slug: "globex", prefix: "GLX" },
  ],
};

/** The records zone of a rail: the `data-nav-item` ids in it, in order. */
function records(markup: string): string[] {
  const zone = /<ul[^>]*data-nav-group="views"[\s\S]*?<\/ul>(?=\s*<\/div>)/.exec(markup)?.[0] ?? "";
  return [...zone.matchAll(/data-nav-item="([^"]+)"/g)].map((match) => match[1]!);
}

describe("the full rail with the unified workflow on", () => {
  it("has exactly Tasks, Features and Milestones in its Work zone, on one workspace and on All workspaces", () => {
    expect(records(rail())).toEqual(["view:tree", "view:plan", "view:milestones"]);
    // All workspaces reads planning for no workspace; Features is still one of the three kinds of work.
    expect(records(rail(HUB))).toEqual(["view:tree", "view:plan", "view:milestones"]);
    const markup = rail();
    expect(markup).toMatch(/data-nav-item="view:plan"[^>]*>[\s\S]*?Features<\/span>/);
    expect(markup).not.toContain('data-nav-item="view:graph"');
    expect(markup).not.toContain(">Plan</span>");
  });

  it("keeps Now and the foot exactly as they are", () => {
    const on = rail();
    const off = rail({ labs: OFF });
    const zone = (markup: string, id: string) => /<ul[^>]*data-nav-group="(top|machine)"[\s\S]*?<\/ul>/g.exec(markup.slice(markup.indexOf(`data-nav-group="${id}"`) - 40))?.[0];
    expect(zone(on, "top")).toEqual(zone(off, "top"));
    expect(on.slice(on.indexOf('data-nav-group="machine"'))).toEqual(off.slice(off.indexOf('data-nav-group="machine"')));
  });

  it("lists no projects and no New project under Tasks: projects are a filter of Tasks", () => {
    const markup = rail();
    expect(markup).not.toContain("data-nav-projects");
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

  it("lists at most four started features under Features, most recent first, with the percent done, then n more", () => {
    const data = [
      ...feature("Billing: invoices and refunds", "05", 1, 4),
      ...feature("Search", "09", 3, 4),
      ...feature("Onboarding tour", "07", 0, 2),
      ...feature("Exports", "08", 2, 2),
      ...feature("Audit log", "03", 0, 0),
      // Not features in progress: a finished epic, an epic nobody started, and a task.
      ...feature("Shipped thing", "10", 1, 1).map((entry, i) => (i === 0 ? { ...entry, issue: { ...entry.issue, completedAt: "2026-12-10T00:00:00.000Z" } } : entry)),
      row({ kind: "epic", title: "Not started", updatedAt: "2026-12-11T00:00:00.000Z" }),
      row({ title: "Loose task", status: "in_progress", startedAt: "2026-12-01T00:00:00.000Z" }),
    ];
    const markup = rail(issues(data));
    const list = /<ul[^>]*data-nav-features[\s\S]*?<\/ul>/.exec(markup)?.[0] ?? "";
    const titles = [...list.matchAll(/<span class="min-w-0 flex-1 truncate">([^<]+)<\/span>/g)].map((match) => match[1]);
    expect(titles).toEqual(["Search", "Exports", "Onboarding tour", "Billing"]);
    expect(list).toMatch(/Search<\/span><span[^>]*data-nav-feature-percent[^>]*>75%/);
    expect(list).toMatch(/Exports<\/span><span[^>]*data-nav-feature-percent[^>]*>100%/);
    expect(list).toContain('aria-label="Billing: invoices and refunds, 25% done"');
    expect(list).toMatch(/data-nav-features-more[\s\S]*?1 more/);
    // The fold sits on the Features row while it has sub-rows.
    expect(markup).toMatch(/data-nav-features-fold/);
  });

  it("shows each feature's workspace tile on All workspaces, and nothing under Features with none started", () => {
    const markup = rail({ ...HUB, ...issues([...feature("Search", "09", 1, 2, "globex")]) });
    expect(markup).toContain('data-nav-feature-tile="globex"');
    expect(markup).toContain('title="Search · globex"');
    const none = rail();
    expect(none).not.toContain("data-nav-features");
    expect(none).not.toContain("data-nav-features-fold");
  });
});

describe("the narrow rail with the unified workflow on", () => {
  it("has the same three icons and names how many features are in progress", () => {
    const markup = narrow(issues([...feature("Search", "09", 1, 2), ...feature("Exports", "08", 0, 1)]));
    expect(records(markup)).toEqual(["view:tree", "view:plan", "view:milestones"]);
    expect(markup).toContain('aria-label="Features, 2 in progress"');
    expect(markup).not.toContain("data-nav-features");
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
    // The heading's name carries the lens for a screen reader; the drawn one beside it is hidden from it.
    expect(graph).toMatch(/>Tasks<span class="sr-only"> › Graph<\/span><\/h1>/);
    expect(graph).toMatch(/aria-hidden="true" data-top-bar-lens/);
    expect(graph).toMatch(/data-top-bar-lens[^>]*>[\s\S]*?Graph<\/span>/);
    // Off: the very words of before.
    expect(bar({ view: "plan", labs: OFF })).toContain(">Plan</h1>");
    expect(bar({ view: "graph", labs: OFF })).toContain(">Graph</h1>");
    expect(bar({ view: "graph", labs: OFF })).not.toContain("data-top-bar-lens");
  });
});

describe("the phone with the unified workflow on", () => {
  const tabs = (view: StapleSession["view"], unified: boolean) =>
    renderToStaticMarkup(<ViewTabs view={view} waiting={0} live={0} liveTone={null} moreOpen={false} onSelect={noop} onMore={noop} unified={unified} />);
  const sheet = (over: Partial<StapleSession> = {}) => render(<MoreSheetBody onChoose={noop} onClose={noop} onCloseThen={noop} />, over);

  it("keeps the tab bar, with Tasks the tab on the Graph lens", () => {
    expect(tabs("graph", true)).toMatch(/data-view-tab="tree"[^>]*aria-current="page"/);
    expect(tabs("graph", true)).not.toMatch(/data-view-tab="more"[^>]*aria-current/);
    // Off, the graph is one of More's views.
    expect(tabs("graph", false)).toMatch(/data-view-tab="more"[^>]*aria-current="page"/);
  });

  it("lists Features (with up to three in progress) and Milestones, then This computer, and no Projects", () => {
    const data = ["01", "02", "03", "04"].flatMap((day, i) => feature(`Feature ${i}`, day, 0, 1));
    const markup = sheet(issues(data));
    const views = [...markup.matchAll(/data-more-view="([^"]+)"/g)].map((match) => match[1]);
    // One workspace's page: Workspaces is the page for every workspace's (`ALL_WORKSPACES_VIEWS`).
    expect(views).toEqual(["plan", "milestones", "budget", "analytics"]);
    expect([...sheet(HUB).matchAll(/data-more-view="([^"]+)"/g)].map((match) => match[1])).toEqual(["plan", "milestones", "workspaces", "budget", "analytics"]);
    expect(markup).toMatch(/data-more-view="plan"[\s\S]*?Features<\/span>/);
    expect(markup.match(/data-more-feature=/g)).toHaveLength(3);
    expect(markup.indexOf("data-more-feature")).toBeGreaterThan(markup.indexOf('data-more-view="plan"'));
    expect(markup.indexOf("data-more-feature")).toBeLessThan(markup.indexOf('data-more-view="milestones"'));
    expect(markup).not.toContain('data-more-section="projects"');
    expect(markup).not.toContain('data-more-view="graph"');
    expect(markup).toContain('data-more-section="machine"');
    // Off, the same session lists Graph, Plan and the projects.
    const off = sheet({ ...issues(data), labs: OFF });
    expect(off).toContain('data-more-view="graph"');
    expect(off).toContain('data-more-section="projects"');
    expect(off).not.toContain("data-more-feature");
  });

  it("lists Features on All workspaces too, with each feature's workspace", () => {
    const markup = sheet({ ...HUB, ...issues(feature("Search", "09", 0, 1, "globex")) });
    expect(markup).toContain('data-more-view="plan"');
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
