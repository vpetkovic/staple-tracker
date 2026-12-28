/**
 * The shell at a phone's width and at a desk's, and on All workspaces — rendered to a
 * string with the viewport stubbed through `matchMedia` (the technique
 * views/tree/view-responsive.test.tsx uses), so the component under test is the shipped
 * one and only the browser's answer changes.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { AppShell } from "@/components/AppShell";
import { RunChip } from "@/components/nav/RunChip";
import { RunsSheetBody } from "@/components/nav/RunsSheet";
import { MoreSheetBody, MoreSheetRows, MoreThemeSwitch } from "@/components/nav/ViewTabBar";
import { NavTile } from "@/components/nav/NavTile";
import { FilterChipStrip } from "@/components/filters/FilterChips";
import { ProjectForm } from "@/components/projects/ProjectDialog";
import { buildFilterContext } from "@/lib/filter-dimensions";
import { emptyFilters, withDimension } from "@/lib/filters";
import { AttentionContext } from "@/lib/attention";
import { autopilotStatus, liveScopes, NO_QUEUE_STATUS, type QueueStatus } from "@/lib/nav-status";
import { QueueStatusContext } from "@/lib/queue-status";
import { buildRunsState, RunsContext } from "@/lib/runs";
import { registerViewGate } from "@/lib/labs";
import { SessionContext, VIEW_LABELS, type StapleSession } from "@/lib/session";
import { DEFAULT_SORT } from "@/lib/sort-modes";
import { StartedFeaturesContext, type RailFeature } from "@/lib/started-features";
import type { AttentionList, AttentionRow, MilestoneRunGroup, Project, ProjectRow, RunEntry } from "@/lib/types";
import type { Resource } from "@/lib/useStaple";
import { setWorkspaceList, type ListedWorkspace } from "@/lib/workspace-list";
import { Settings } from "lucide-react";

const noop = () => {};
/** A decision that a run waits for something only a person can move on. */
const WAITS = { stop: false, wait: { reason: "waiting_on_others", detail: { rows: [{ identifier: "APP-9" }] }, message: "" } };
const UNIFIED: StapleSession["labs"] = { computer: { unifiedWorkflow: true }, workspaces: {} };
const WORKSPACES = [
  { slug: "aardvark", prefix: "AAR" },
  { slug: "staple", prefix: "STA" },
];

function session(over: Partial<StapleSession> = {}): StapleSession {
  return {
    planningEnabled: true,
    mode: "hub",
    workspaces: WORKSPACES,
    view: "tree",
    setView: noop,
    milestoneFocus: null,
    focusMilestone: noop,
    run: null,
    openRun: noop,
    openHorizon: noop,
    projects: { data: [], error: undefined, loading: false, reload: noop },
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

/** The root's Inbox read (App.tsx provides it): nothing waiting. */
const NO_ATTENTION: Resource<AttentionList> = { data: { rows: [], workspaces: [], failed: [], now: "2026-11-26T12:00:00.000Z" }, error: undefined, loading: false, reload: () => {} };

const globals = globalThis as { window?: unknown };
const previousWindow = globals.window;
afterEach(() => {
  globals.window = previousWindow;
  setWorkspaceList(null, null);
});

function at(width: number, node: ReactElement, over: Partial<StapleSession> = {}, attention = NO_ATTENTION): string {
  globals.window = {
    // A run's row is a link built from the page's address.
    location: { href: "http://127.0.0.1/?view=tasks" },
    matchMedia: (query: string) => {
      const min = /min-width:\s*(\d+)px/.exec(query);
      const max = /max-width:\s*(\d+)px/.exec(query);
      return { matches: min ? width >= Number(min[1]) : max ? width <= Number(max[1]) : false };
    },
  };
  return renderToStaticMarkup(
    <SessionContext.Provider value={session(over)}>
      <AttentionContext value={attention}>{node}</AttentionContext>
    </SessionContext.Provider>,
  );
}
const shell = (width: number, over: Partial<StapleSession> = {}, attention = NO_ATTENTION) =>
  at(
    width,
    <AppShell>
      <div data-the-view />
    </AppShell>,
    over,
    attention,
  );

describe("on a phone", () => {
  it("is an app: a top bar, the view, and a bottom tab bar — no rail column and no drawer", () => {
    const markup = shell(390);
    expect(markup).toContain('data-shell="phone"');
    const bar = markup.indexOf("data-app-bar");
    const view = markup.indexOf("data-the-view");
    const tabs = markup.indexOf("data-view-tabs");
    expect(bar).toBeGreaterThan(-1);
    expect(bar).toBeLessThan(view);
    expect(view).toBeLessThan(tabs);
    expect(markup).not.toContain('aria-label="Primary"');
    expect(markup).not.toContain("data-nav-overlay");
    expect(markup).not.toContain("data-nav-show");
    expect(markup).not.toContain('aria-label="Menu"');
  });

  it("puts Inbox and the first three pages one tap away and every other view behind More, the current one marked", () => {
    const tabs = ["attention", "tree", "plan", "milestones"] as const;
    const tasks = shell(360, { view: "tree" });
    for (const view of tabs) {
      expect(tasks).toMatch(new RegExp(`<button type="button" data-view-tab="${view}"[^>]*aria-label="${VIEW_LABELS[view]}"`));
    }
    expect([...tasks.matchAll(/data-view-tab="([a-z]+)"/g)].map((match) => match[1])).toEqual([...tabs, "more"]);
    expect(tasks.match(/data-view-tab="[a-z]+" aria-current="page"/g)).toEqual(['data-view-tab="tree" aria-current="page"']);
    // A view outside the bar: More is the page, and it is the way there.
    const graph = shell(360, { view: "graph" });
    expect(graph.match(/data-view-tab="[a-z]+" aria-current="page"/g)).toEqual(['data-view-tab="more" aria-current="page"']);
  });

  it("badges the Inbox tab with the chosen workspace's count, every workspace's on All workspaces", () => {
    const rows = ["staple", "staple", ...Array.from({ length: 120 }, () => "aardvark")].map(
      (workspace, i) => ({ key: `${workspace}/gate/${i}`, workspace }) as unknown as AttentionRow,
    );
    const attention: Resource<AttentionList> = { ...NO_ATTENTION, data: { rows, workspaces: ["aardvark", "staple"], failed: [], now: "2026-11-26T12:00:00.000Z" } };
    const tab = (ws: string, read = attention) => /<button[^>]*data-view-tab="attention"[\s\S]*?<\/button>/.exec(shell(390, { ws }, read))?.[0] ?? "";
    expect(tab("staple")).toContain('aria-label="Inbox, 2 waiting"');
    expect(tab("staple")).toMatch(/data-view-tab-badge="true"[^>]*>2</);
    expect(tab("")).toContain('aria-label="Inbox, 122 waiting"');
    expect(tab("")).toMatch(/data-view-tab-badge="true"[^>]*>99\+</);
    // Nothing waits in staple: no badge, though aardvark has plenty.
    const elsewhereOnly = { ...attention, data: { ...attention.data!, rows: rows.slice(2) } };
    expect(tab("staple", elsewhereOnly)).toContain('aria-label="Inbox"');
    expect(tab("staple", elsewhereOnly)).not.toContain("data-view-tab-badge");
  });

  it("leads the top bar with the workspace pill, the full selection on it, drawn at its own size", () => {
    const markup = shell(390);
    const bar = markup.slice(markup.indexOf("data-app-bar"), markup.indexOf("</header>"));
    expect(bar.indexOf('data-workspace-switcher="bar"')).toBeLessThan(bar.indexOf("data-bar-search"));
    expect(bar.indexOf("<button")).toBe(bar.indexOf('<button type="button" aria-label="Workspace: All workspaces.'));
    const trigger = /<button[^>]*data-workspace-switcher="bar"[^>]*>[\s\S]*?<\/button>/.exec(markup)?.[0] ?? "";
    expect(trigger).toContain(">All workspaces</span>");
    expect(trigger).toContain('title="All workspaces — switch workspace"');
    // A 32px pill: a long name truncates, and the 44px a thumb needs is an invisible area round it.
    const cls = /<button[^>]*data-workspace-switcher="bar"[^>]*class="([^"]*)"/.exec(markup)?.[1] ?? "";
    expect(cls).toContain("h-8");
    expect(cls).toContain("min-h-0");
    expect(cls).toContain("before:-inset-y-[7px]");
    expect(trigger).toMatch(/data-workspace-name="true" class="[^"]*truncate/);
  });

  it("respects the safe areas and the dynamic viewport", () => {
    const markup = shell(390);
    expect(markup).toContain("h-dvh");
    expect(markup).toMatch(/data-app-bar[^>]*class="[^"]*env\(safe-area-inset-top\)/);
    expect(markup).toMatch(/data-view-tabs[^>]*class="[^"]*env\(safe-area-inset-bottom\)/);
  });

  it("makes search and New task 44px targets with no box drawn round them at rest", () => {
    const markup = shell(390);
    for (const hook of ["data-bar-search", "data-bar-new-task"]) {
      const button = new RegExp(`<button[^>]*${hook}[^>]*>`).exec(markup)?.[0] ?? "";
      expect(button, hook).toContain("size-11");
      expect(button, hook).toContain('data-variant="ghost"');
    }
  });
});

describe("the More sheet", () => {
  const project = (over: Partial<Project>): Project =>
    ({ kind: "unmanaged", sourceKind: null, source: null, createdAt: "2026-09-05T00:00:00.000Z", updatedAt: "2026-09-05T00:00:00.000Z", ...over }) as Project;
  const rows: ProjectRow[] = [
    { workspace: "aardvark", project: project({ id: "p-docs", slug: "docs", name: "Docs" }) },
    { workspace: "staple", project: project({ id: "p-site", slug: "site", name: "Site" }) },
  ];
  const sheet = (over: Partial<StapleSession> = {}) => at(390, <MoreSheetBody onChoose={noop} onClose={noop} onCloseThen={noop} />, over);
  /** The height a sheet row is given, of its two. */
  const rowHeight = (markup: string, hook: string) => {
    const cls = new RegExp(`<button[^>]*${hook}[^>]*>`).exec(markup)?.[0] ?? "";
    return /[ "]h-11 /.test(cls) ? 44 : /[ "]h-13[ "]/.test(cls) ? 52 : null;
  };
  const section = (markup: string, id: string) => new RegExp(`<section[^>]*data-more-section="${id}"[\\s\\S]*?</section>`).exec(markup)?.[0] ?? "";

  it("is the rest of the rail, in its order: the other views, then Projects, then This computer", () => {
    const markup = sheet({ projects: { data: rows, error: undefined, loading: false, reload: noop } });
    const order = [...markup.matchAll(/data-more-(?:view|section)="([^"]+)"/g)].map((match) => match[1]);
    expect(order).toEqual(["graph", "autopilot", "queue", "flows", "projects", "machine", "workspaces", "budget", "analytics"]);
    expect(section(markup, "projects")).toContain(">Projects</h3>");
    expect(section(markup, "machine")).toContain(">This computer</h3>");
  });

  it("lists the scope's projects, each with its open count and its settings, then New project", () => {
    const markup = section(sheet({ projects: { data: rows, error: undefined, loading: false, reload: noop }, ws: "staple" }), "projects");
    expect(markup).toContain('data-more-project="p-site"');
    expect(markup).not.toContain('data-more-project="p-docs"');
    expect(markup).toMatch(/data-more-project="p-site"[\s\S]*?aria-label="0 open"/);
    expect(markup).toContain('aria-label="Project settings: Site"');
    expect(markup.indexOf('data-more-project="p-site"')).toBeLessThan(markup.indexOf("data-more-new-project"));
    // The row is 44px; the gear beside it is 44px with nothing drawn round it at rest.
    expect(rowHeight(markup, 'data-more-project="p-site"')).toBe(44);
    expect(/<button[^>]*data-more-project-settings[^>]*class="([^"]*)"/.exec(markup)?.[1]).not.toMatch(/(^| )(bg-|border)/);
  });

  it("captions each project with its workspace when they span several, and marks the one Tasks shows", () => {
    const all = sheet({ projects: { data: rows, error: undefined, loading: false, reload: noop }, ws: "" });
    expect(section(all, "projects")).toMatch(/data-more-project="p-docs"[\s\S]*?>aardvark<\/span>/);
    const one = sheet({ projects: { data: rows, error: undefined, loading: false, reload: noop }, ws: "staple" });
    expect(section(one, "projects")).not.toContain(">staple</span>");
    const narrowed = sheet({
      projects: { data: rows, error: undefined, loading: false, reload: noop },
      filters: { ...emptyFilters(), dims: { project: ["p-site"] } },
    });
    expect(narrowed).toMatch(/data-more-project="p-site" aria-current="true"/);
    expect(narrowed).not.toMatch(/data-more-project="p-docs" aria-current/);
    // Each row's title has the name and, when captioned, the workspace.
    expect(all).toMatch(/data-more-project="p-docs"[^>]*title="Docs · aardvark"/);
  });

  it("offers New project alone, with no heading over it, while the scope has none", () => {
    const markup = section(sheet(), "projects");
    expect(markup).not.toContain("data-more-project=");
    expect(markup).toContain("data-more-new-project");
    expect(markup).not.toContain("<h3");
    expect(rowHeight(markup, "data-more-new-project")).toBe(44);
  });

  it("ends with This computer as one row of named tiles, the current page's drawn as the current tab is", () => {
    const tiles = (over: Partial<StapleSession>) => {
      const machine = section(sheet(over), "machine");
      return machine.slice(machine.indexOf("data-more-tiles"));
    };
    const markup = tiles({ view: "budget" });
    const names = (html: string) => [...html.matchAll(/text-\[10\.5px\][^>]*>([^<]+)</g)].map((match) => match[1]);
    expect(names(markup)).toEqual(["Workspaces", "Usage", "Integrations", "Analytics", "Settings"]);
    // Workspaces is the page of every workspace's page.
    expect(names(tiles({ mode: "workspace" }))).toEqual(["Usage", "Integrations", "Analytics", "Settings"]);
    expect(names(tiles({ labs: UNIFIED }))).toEqual(names(markup));
    expect(markup.match(/ aria-current="page"/g)).toHaveLength(1);
    const usage = /<button[^>]*data-more-view="budget"[\s\S]*?<\/button>/.exec(markup)![0];
    expect(usage).toContain('aria-current="page"');
    // Its pill is filled and its name semibold; under forced colours the pill is outlined in Highlight.
    const current = /<button[^>]*data-view-tab="tree"[\s\S]*?<\/button>/.exec(shell(390, { view: "tree" }))![0];
    const pill = (html: string) => /class="(relative flex h-7 w-12[^"]*)"/.exec(html)?.[1];
    expect(pill(usage)).toContain("bg-surface-selected");
    expect(pill(usage)).toBe(pill(current));
    expect(usage).toMatch(/font-semibold[^>]*>Usage</);
  });

  it("puts a tile's mark on its icon's corner and in its spoken name", () => {
    setWorkspaceList([{ slug: "gone", prefix: "GON", path: "/w/gone", kind: "repo", available: false }] as ListedWorkspace[], "v1");
    const marked = /<button[^>]*data-more-view="workspaces"[\s\S]*?<\/button>/.exec(sheet({ registryVersion: "v1" }))![0];
    expect(marked).toContain('aria-label="Workspaces, 1 needs attention"');
    expect(marked).toContain('data-workspaces-attention="1"');
    const settings = renderToStaticMarkup(<NavTile icon={Settings} name="Settings" hint="2 join requests waiting" mark={<i data-mark />} onClick={noop} />);
    expect(settings).toContain('aria-label="Settings, 2 join requests waiting"');
    expect(settings).toMatch(/<\/svg><i data-mark="true">/);
    expect(renderToStaticMarkup(<NavTile icon={Settings} name="Settings" onClick={noop} />)).not.toContain("aria-label");
  });

  it("switches the theme from the title row, and has no Dark mode row", () => {
    expect(sheet()).not.toContain("Dark mode");
    const markup = renderToStaticMarkup(<MoreThemeSwitch />);
    expect(markup).toMatch(/<button[^>]*role="switch"[^>]*aria-checked="false"[^>]*aria-label="Dark mode"[^>]*data-more-theme/);
    // Drawn at 32px, its 44px of touch an invisible area round it.
    expect(markup).toMatch(/class="[^"]*size-8 min-h-0[^"]*before:-inset-1\.5/);
  });

  it("closes itself, gives the More tab the focus, and only then opens a dialog", () => {
    /*
     * A dialog stacked on the open sheet would make Escape ambiguous, and one opened while the
     * sheet was still there would hand the focus back, on closing, to a row that is gone. The
     * click handlers cannot run without a DOM, so what is pinned is the source: every call in
     * the sheet that opens a dialog is handed to the sheet's close-then, which runs it once the
     * sheet has gone and the More tab has the focus (useFocusOnClose's `then`).
     */
    const text = readFileSync(fileURLToPath(new URL("./ViewTabBar.tsx", import.meta.url)), "utf8").replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");
    const opens = text.match(/(openProjectDialog|openSettings)\(/g) ?? [];
    // A project's settings, New project, Integrations and Settings.
    expect(opens.length).toBe(4);
    expect((text.match(/onCloseThen\(\(\) => (openProjectDialog|openSettings)\(/g) ?? []).length).toBe(opens.length);
    expect(text).toContain('useFocusOnClose(moreOpen, () => document.querySelector<HTMLElement>(\'[data-view-tab="more"]\'), true, afterClose)');
  });
});

/** A live run of `scope`, "Release 2.0" unless named. */
const run = (id: string, over: { scope?: string; title?: string; state?: "active" | "paused"; workspace?: string; startedAt?: string; waits?: boolean } = {}): RunEntry =>
  ({
    workspace: over.workspace ?? "acme",
    title: over.title ?? "Release 2.0",
    issues: [],
    run: {
      id,
      actor: "opus",
      state: over.state ?? "active",
      scope: { kind: "issue", issueId: over.scope ?? "epic-1", identifier: "APP-1" },
      startedAt: over.startedAt ?? "2026-11-26T12:00:00.000Z",
      budget: { maxTickets: null, until: null, ceilingPercent: null, ceilingAccount: null },
      goal: null,
      tickets: [],
      counts: { tickets: 0, taken: 0, done: 0, failed: 0, open: 0 },
      stop: null,
    },
    decision: over.waits ? WAITS : { stop: false },
    facts: null,
    driver: null,
    goal: null,
    instructionsChanged: [],
  }) as unknown as RunEntry;

describe("what More's rows say", () => {
  const sheet = (over: { live?: readonly RunEntry[]; queue?: QueueStatus } & Partial<Parameters<typeof MoreSheetRows>[0]> = {}) => {
    const { live = [], queue = NO_QUEUE_STATUS, ...rest } = over;
    return renderToStaticMarkup(
      <SessionContext value={session({ ws: "acme" })}>
        <RunsContext value={buildRunsState([...live])}>
          <QueueStatusContext value={queue}>
            <MoreSheetRows view="tree" onChoose={noop} {...rest} />
          </QueueStatusContext>
        </RunsContext>
      </SessionContext>,
    );
  };
  const row = (markup: string, view: string) => /^[\s\S]*?<\/button>/.exec(markup.slice(markup.indexOf(`<button type="button" data-more-view="${view}"`)))![0];
  const plain = (markup: string) => /[ "]h-11 /.test(markup) && !markup.includes("h-13");
  const attribute = (markup: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(markup)?.[1];

  it("Autopilot is a plain row while nothing is live", () => {
    const idle = row(sheet(), "autopilot");
    expect(plain(idle)).toBe(true);
    expect(idle).not.toContain("aria-label");
  });

  it("Autopilot says how much is live and what it does, and leads to the one run only when one agent has it", () => {
    const cases = [
      { live: [run("a")], opens: "a" },
      { live: [run("a"), run("b")], opens: undefined },
      { live: [run("a"), run("b", { scope: "epic-2", state: "paused" })], opens: undefined },
    ];
    for (const { live, opens } of cases) {
      const said = autopilotStatus(liveScopes(live, []));
      const markup = row(sheet({ live }), "autopilot");
      expect(plain(markup)).toBe(false);
      expect(markup).toContain("h-13");
      expect(attribute(markup, "aria-label")).toBe(`Autopilot, ${said.countText}. ${said.line}`);
      expect(markup).toContain(`${said.countText}</span>`);
      expect(markup).toContain(`>${said.line}</span>`);
      expect(attribute(markup, "data-more-run")).toBe(opens);
    }
  });

  it("Queue says what is next under its count, and is one line without a next pick", () => {
    const next = { ref: "APP-12", title: "Draw the form", lead: "Next", why: "First in the order" };
    const ready = row(sheet({ queue: { mark: "8 ready", warn: false, next } }), "queue");
    expect(ready).toContain("h-13");
    expect(ready).toMatch(/>8 ready<[\s\S]*>Next · Draw the form<[\s\S]*font-mono[^>]*>APP-12</);
    expect(attribute(ready, "aria-label")).toBe("Queue, 8 ready. Next: APP-12, Draw the form");
    const outside = row(sheet({ queue: { mark: "none ready", warn: true, next: { ...next, lead: "Next, not in the plan" } } }), "queue");
    expect(outside).toMatch(/--status-task-todo[\s\S]*none ready[\s\S]*>Next, not in the plan · Draw the form</);
    // Nothing is planned, and an agent would still be handed a ticket: the line alone.
    expect(attribute(row(sheet({ queue: { mark: null, warn: false, next } }), "queue"), "aria-label")).toBe("Queue. Next: APP-12, Draw the form");
    // All workspaces: the total; and a queue with nothing to say.
    for (const mark of ["12 ready", null]) expect(plain(row(sheet({ queue: { mark, warn: false, next: null } }), "queue"))).toBe(true);
    expect(row(sheet({ queue: { mark: "12 ready", warn: false, next: null } }), "queue")).toContain("12 ready");
  });

  it("a feature in progress is one 44px row, its dot where the others have an icon and its workspace before the percent", () => {
    const feature: RailFeature = { workspace: "acme", ref: "APP-1", title: "Checkout", percent: 25 };
    const markup = (allWorkspaces: boolean) => /<button[^>]*data-more-feature[\s\S]*?<\/button>/.exec(sheet({ unified: { allWorkspaces }, features: [feature] }))![0];
    expect(plain(markup(true))).toBe(true);
    expect(markup(true)).not.toContain("pl-11");
    expect(markup(true)).toMatch(/<span aria-hidden="true" class="[^"]*size-5[^"]*"><span[^>]*size-1\.5[^>]*><\/span><\/span><span class="truncate">Checkout<[\s\S]*>acme<[\s\S]*>25%</);
    expect(markup(false)).not.toContain(">acme<");
  });

  it("each state of More has its rows in order: the experiment off and on, one workspace and all", () => {
    const features: RailFeature[] = [1, 2, 3, 4].map((n) => ({ workspace: "acme", ref: `APP-${n}`, title: `Feature ${n}`, percent: 25 }));
    const order = (over: Partial<StapleSession>) =>
      [...at(390, <StartedFeaturesContext value={{ features, more: 0 }}><MoreSheetBody onChoose={noop} onClose={noop} onCloseThen={noop} /></StartedFeaturesContext>, over).matchAll(/data-more-(?:(view|feature)="([^"]+)"|(new-project|integrations|settings))/g)].map((match) => match[2] ?? match[3]);
    const pages = ["autopilot", "queue", "flows"];
    const tiles = ["budget", "integrations", "analytics", "settings"];
    for (const [scope, computer] of [[{ mode: "workspace" as const }, tiles], [{ ws: "" }, ["workspaces", ...tiles]]] as const) {
      expect(order(scope)).toEqual(["graph", ...pages, "new-project", ...computer]);
      expect(order({ ...scope, labs: UNIFIED })).toEqual(["APP-1", "APP-2", "APP-3", ...pages, ...computer]);
    }
  });
});

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000 - 5_000).toISOString();
const NEXT = { ref: "APP-12", title: "Draw the form", lead: "Next", why: "First in the order" };

describe("the run chip", () => {
  const bar = (live: readonly RunEntry[], width = 390) => {
    const markup = at(width, <RunsContext value={buildRunsState([...live])}><AppShell><div data-the-view /></AppShell></RunsContext>);
    return markup.slice(markup.indexOf("data-app-bar"), markup.indexOf("data-the-view"));
  };
  const chip = (live: readonly RunEntry[]) => /<button[^>]*data-run-chip[\s\S]*?<\/button>/.exec(bar(live))?.[0] ?? null;
  const spoken = (live: readonly RunEntry[]) => / aria-label="([^"]*)"/.exec(chip(live) ?? "")?.[1];

  it("sits between the workspace and search while a run is live, and is not there otherwise", () => {
    expect(chip([])).toBeNull();
    const markup = bar([run("a")]);
    const order = ['data-workspace-switcher="bar"', "data-run-chip", "data-bar-search", "data-bar-new-task"].map((hook) => markup.indexOf(hook));
    expect(order.every((position, i) => position > -1 && (i === 0 || position > order[i - 1]!))).toBe(true);
    expect(chip([run("a")])).toMatch(/aria-haspopup="dialog" aria-expanded="false" aria-label="Autopilot, 1 live"/);
    // A desk has the rail for it.
    expect(bar([run("a")], 1440)).not.toContain("data-run-chip");
  });

  it("counts what is worked, not who works it, and adds what is not working to its name", () => {
    expect(spoken([run("a"), run("b"), run("c")])).toBe("Autopilot, 1 live");
    const mixed = [run("a"), run("b", { scope: "epic-2", waits: true }), run("c", { scope: "epic-3", state: "paused" })];
    expect(spoken(mixed)).toBe("Autopilot, 3 live, 1 waiting, 1 paused");
    // Green while anything works, amber only when nothing does.
    expect(chip(mixed)).toContain('data-run-dot="ok"');
    expect(chip(mixed.slice(1))).toContain('data-run-dot="tight"');
  });

  it("is the number alone under 360px, and keeps its name", () => {
    expect(chip([run("a")])).toMatch(/<span>1<span class="max-\[359\.98px\]:hidden"> live<\/span><\/span>/);
  });

  it("is not there while Autopilot is a tab, which wears the dot itself", () => {
    const back = (["plan", "milestones"] as const).map((view) => registerViewGate(view, `fixture-${view}`));
    try {
      expect(shell(390)).toContain('data-view-tab="autopilot"');
      expect(chip([run("a")])).toBeNull();
    } finally {
      for (const undo of back) undo();
    }
  });

  it("wears the tone it is given with nothing else read", () => {
    const scopes = liveScopes([run("a", { state: "paused" })], []);
    expect(renderToStaticMarkup(<RunChip scopes={scopes} open onOpen={noop} />)).toMatch(/data-run-chip="tight"[^>]*aria-expanded="true"/);
  });
});

describe("the run chip's sheet", () => {
  const sheet = (live: readonly RunEntry[], over: { queue?: QueueStatus; groups?: readonly MilestoneRunGroup[]; ended?: readonly RunEntry[] } & Partial<StapleSession> = {}) => {
    const { queue = NO_QUEUE_STATUS, groups = [], ended = [], ...rest } = over;
    return at(
      390,
      <RunsContext value={buildRunsState([...live, ...ended], undefined, null, undefined, groups)}>
        <QueueStatusContext value={queue}>
          <RunsSheetBody onClose={noop} />
        </QueueStatusContext>
      </RunsContext>,
      { mode: "workspace", workspaces: [{ slug: "acme", prefix: "APP" }], ...rest },
    );
  };
  const rows = (markup: string) => [...markup.matchAll(/<a [^>]*data-runs-scope[\s\S]*?<\/a>/g)].map((match) => match[0]);
  const target = (row: string) => {
    const url = new URL(/href="([^"]*)"/.exec(row)![1]!.replaceAll("&amp;", "&"));
    return [url.searchParams.get("view"), url.searchParams.get("run")];
  };
  const hooks = (markup: string) => [...markup.matchAll(/ data-runs-(scope|next|all|queue|none)/g)].map((match) => match[1]);

  it("lists what is worked in the order a person needs it, each with its state, how long, and what it does", () => {
    const live = [run("a", { startedAt: minutesAgo(12) }), run("b", { scope: "epic-2", title: "Search", state: "paused", startedAt: minutesAgo(75) })];
    const markup = sheet(live);
    const [first, second] = rows(markup);
    const scopes = liveScopes(live, []);
    expect(rows(markup)).toHaveLength(2);
    expect(markup).toContain(">Running now</h3>");
    // The paused one first: a person can move it on.
    expect(first).toContain(">Search<");
    expect(first).toMatch(/data-run-dot="tight"[\s\S]*>1h 15m</);
    expect(first).toContain(`>${scopes[0]!.sentence}</span>`);
    expect(second).toMatch(/data-run-dot="ok"[\s\S]*>Release 2\.0<[\s\S]*>12m</);
    for (const row of rows(markup)) expect(row).toMatch(/[ "]h-13[ "]/);
  });

  it("leads to the one agent's run, a shared milestone's group, and the page for several agents", () => {
    expect(target(rows(sheet([run("a")]))[0]!)).toEqual(["autopilot", "a"]);
    expect(target(rows(sheet([run("a"), run("b")]))[0]!)).toEqual(["autopilot", null]);
    const held = [run("x", { waits: true }), run("y", { waits: true })];
    const group = (runs: readonly { runId: string; currentTicket: null }[]) =>
      ({ groupKey: "repo:m-1", state: "active", startedAt: minutesAgo(1), milestone: { title: "Spring release", identifier: "APP-7" }, workspaces: [{ slug: "acme" }], tiles: { atWork: 3 }, runs }) as unknown as MilestoneRunGroup;
    const members = held.map((entry) => ({ runId: entry.run.id, currentTicket: null }));
    const [shared] = rows(sheet(held, { groups: [group(members)] }));
    expect(target(shared!)).toEqual(["autopilot", "group:repo:m-1"]);
    // The page holds every run on it and none works: it waits, as the runs' own pages say.
    expect(shared).toContain('data-run-dot="tight"');
    const [apart] = rows(sheet(held, { groups: [group([...members, { runId: "elsewhere", currentTicket: null }])] }));
    expect(apart).toMatch(/data-run-dot="ok"[\s\S]*>3 at work</);
  });

  it("says what is next and why, and leads to the queue for it", () => {
    const markup = sheet([run("a")], { queue: { mark: "8 ready", warn: false, next: NEXT }, ended: [run("z", { scope: "epic-9", state: "ended" as "paused" })] });
    expect(hooks(markup)).toEqual(["scope", "next", "all"]);
    expect(markup).toMatch(/>Next in the queue<\/h3>[\s\S]*>8 ready<[\s\S]*>Draw the form<[\s\S]*font-mono[^>]*>APP-12<[\s\S]*>First in the order</);
    // As the chip above it and the desk's menu count: what is live, not the agents or the ended run.
    expect(markup).toMatch(/>All runs<\/span><span[^>]*>1 live</);
    const outside = sheet([run("a")], { queue: { mark: "none ready", warn: true, next: { ...NEXT, lead: "Next, not in the plan", why: "Agents take open work" } } });
    expect(outside).toMatch(/>Next, not in the plan<\/h3>[\s\S]*--status-task-todo[\s\S]*none ready[\s\S]*>Agents take open work</);
    expect(outside).not.toContain("Next in the queue");
  });

  it("names the workspaces on All workspaces, where the queue is a row with the total", () => {
    const markup = sheet([run("a"), run("b", { scope: "epic-2", workspace: "globex", title: "Search" })], { mode: "hub", ws: "", queue: { mark: "12 ready", warn: false, next: null } });
    expect(rows(markup).map((row) => /<span class="min-w-0 flex-1 truncate">(acme|globex) · /.exec(row)?.[1]).sort()).toEqual(["acme", "globex"]);
    expect(hooks(markup)).toEqual(["scope", "scope", "all", "queue"]);
    expect(markup).toMatch(/data-runs-queue[\s\S]*>Queue<[\s\S]*>12 ready</);
  });

  it("says nothing is running once the last run has ended", () => {
    expect(sheet([])).toMatch(/data-runs-none[^>]*>Nothing is running in acme\.</);
    expect(sheet([])).not.toContain("Running now");
    expect(sheet([], { mode: "hub", ws: "" })).toContain(">Nothing is running.<");
  });
});

describe("on a desk", () => {
  it("keeps the rail and adds no tab bar or top bar", () => {
    const markup = shell(1440);
    expect(markup).toContain('aria-label="Primary"');
    expect(markup).not.toContain("data-view-tabs");
    expect(markup).not.toContain("data-app-bar");
  });
});

describe("All workspaces never presents the first workspace as current", () => {
  // The scope is the rail's head on a desk: the switcher itself, above the views.
  const head = (markup: string) => /<button[^>]*data-workspace-switcher="head"[^>]*>[\s\S]*?<\/button>/.exec(markup)?.[0] ?? "";

  it("the rail's head says All workspaces, and the top bar does not say it again", () => {
    const markup = shell(1440);
    expect(head(markup)).toContain(">All workspaces</span>");
    expect(head(markup)).not.toContain(">aardvark<");
    expect(markup).not.toContain("data-scope-name");
  });

  it("the head names the workspace once one is chosen", () => {
    expect(head(shell(1440, { ws: "staple" }))).toContain(">staple</span>");
  });

  it("a new project from All workspaces asks which workspace, with none preselected", () => {
    const markup = at(1440, <ProjectForm mode={{ mode: "create", workspace: "" }} onDone={noop} onCancel={noop} />);
    expect(markup).toContain("data-project-workspace");
    expect(markup).toContain("Choose a workspace");
    expect(markup).not.toMatch(/data-project-workspace[\s\S]{0,400}>aardvark</);
  });
});

describe("quick filters", () => {
  const strip = (filters = emptyFilters()) =>
    renderToStaticMarkup(
      <FilterChipStrip rows={[]} state={filters} context={buildFilterContext([])} onChange={noop} />,
    );

  it("sit in the shell under the header on every issue view, and not on the reports", () => {
    expect(shell(1440)).toContain("data-filter-chips");
    expect(shell(1440, { view: "calibration" })).not.toContain("data-filter-chips");
    expect(shell(1440, { view: "budget" })).not.toContain("data-filter-chips");
  });

  it("are toggle buttons whose pressed state is the filter", () => {
    const off = strip();
    expect(off).toMatch(/data-filter-preset="blocked" aria-pressed="false"/);
    const on = strip(withDimension(emptyFilters(), "priority", ["critical", "high"]));
    expect(on).toMatch(/data-filter-preset="high-priority" aria-pressed="true"/);
    // The preset is the chip: no second "Urgent priority" chip beside it.
    expect(on).not.toContain('data-filter-chip="priority"');
    expect(on).toContain("data-filter-clear");
  });

  it("put what is on first — lit presets, other filters, Clear all — so a phone never hides an active filter off-screen", () => {
    const state = withDimension(withDimension(emptyFilters(), "kind", ["bug"]), "label", ["ui"]);
    const markup = strip(state);
    const at = (marker: string) => markup.indexOf(marker);
    expect(at('data-filter-preset="bugs"')).toBeLessThan(at('data-filter-chip="label"'));
    expect(at('data-filter-chip="label"')).toBeLessThan(at("data-filter-clear"));
    expect(at("data-filter-clear")).toBeLessThan(at('data-filter-preset="mine"'));
    expect(at("data-filter-clear")).toBeLessThan(at('data-filter-preset="in-progress"'));
  });

  it("scroll sideways on a phone and never wrap into a second row there", () => {
    const tag = /<div[^>]*data-filter-chips[^>]*>/.exec(strip())?.[0] ?? "";
    expect(tag).toContain("max-md:overflow-x-auto");
    expect(tag).toContain("md:flex-wrap");
    expect(tag).not.toMatch(/(?<!md:)flex-wrap/);
  });
});

describe("on a phone with the unified workflow on", () => {
  const slot = (markup: string) => {
    const at = markup.indexOf("data-phone-header-slot");
    return markup.slice(at, markup.indexOf("data-the-view"));
  };
  const heading = (markup: string) => /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(markup.slice(markup.indexOf("data-phone-header-slot") - 800))?.[1];

  it("puts Tasks' lens control in the header slot beside the page name, at desk size", () => {
    const list = shell(390, { labs: UNIFIED, view: "tree" });
    expect(slot(list)).toContain('aria-label="Tasks views"');
    expect(slot(list)).toMatch(/data-lens="list"[^>]*>List/);
    expect(heading(list)).toBe("Tasks");
    const graph = shell(390, { labs: UNIFIED, view: "graph" });
    expect(slot(graph)).toMatch(/aria-selected="true"[^>]*data-lens="graph"/);
    // The control names the lens; the heading names the page, with the lens for a screen reader.
    expect(heading(graph)).toBe('Tasks<span class="sr-only"> › Graph</span>');
    // Drawn 24px under a finger, its 44px an invisible area.
    expect(slot(list)).toContain("pointer-coarse:min-h-0");
    expect(slot(list)).toContain("pointer-coarse:before:-inset-y-[11px]");
    // The desk's slot is not drawn on a phone.
    expect(list).not.toContain("data-top-bar-lens-slot");
  });

  it("leaves the slot empty with the experiment off, and the heading the view's name", () => {
    const graph = shell(390, { view: "graph" });
    expect(graph).toMatch(/<div data-phone-header-slot="true" class="[^"]*"><\/div>/);
    expect(heading(graph)).toBe("Graph");
    expect(shell(390, { view: "tree" })).toMatch(/<div data-phone-header-slot="true" class="[^"]*"><\/div>/);
  });
});
