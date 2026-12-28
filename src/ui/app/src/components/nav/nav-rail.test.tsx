/**
 * The desk shell, rendered to a string: the rail on the left (its head, three zones and the
 * foot), the top bar and toolbar on the right, and the workspace list the head opens.
 *
 * No jsdom here, as everywhere in this repo: `react-dom/server` answers which elements exist,
 * in what order, with what accessible names. That is what the claims below are about: the
 * rail's rows come in the order the model says, exactly one row is the place, and every
 * control is a real button with a name.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { AppShell, TopBar } from "@/components/AppShell";
import { buildFilterContext } from "@/lib/filter-dimensions";
import { emptyFilters } from "@/lib/filters";
import { NO_QUEUE_STATUS, type QueueStatus } from "@/lib/nav-status";
import { QueueStatusContext } from "@/lib/queue-status";
import { AttentionContext } from "@/lib/attention";
import type { AttentionList, AttentionRow } from "@/lib/types";
import type { Resource } from "@/lib/useStaple";
import { SessionContext, type StapleSession } from "@/lib/session";
import { DEFAULT_SORT } from "@/lib/sort-modes";
import type { HubCloudReport, IssueRow, IssueStatus, Project, ProjectRow } from "@/lib/types";
import { NavRail, RAIL_ROW_CLASS } from "./NavRail";
import { PROJECTS_CLOSED_KEY } from "./rail-lists";
import { SwitcherList, WorkspaceSwitcher } from "./WorkspaceSwitcher";

const noop = () => {};

const project = (over: Partial<Project> = {}): Project => ({
  id: "p-1",
  slug: "docs",
  name: "Docs",
  kind: "unmanaged",
  sourceKind: null,
  source: null,
  createdAt: "2026-09-05T00:00:00.000Z",
  updatedAt: "2026-09-05T00:00:00.000Z",
  ...over,
});

function session(over: Partial<StapleSession> = {}): StapleSession {
  return {
    planningEnabled: true,
    mode: "workspace",
    workspaces: [{ slug: "staple", prefix: "STA" }],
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
const NO_ATTENTION = { data: { rows: [], workspaces: [], failed: [], now: "2026-11-26T12:00:00.000Z" }, error: undefined, loading: false, reload: () => {} };

const inSession = (node: ReactElement, over: Partial<StapleSession> = {}, attention: Resource<AttentionList> = NO_ATTENTION) =>
  renderToStaticMarkup(
    <SessionContext.Provider value={session(over)}>
      <AttentionContext value={attention}>{node}</AttentionContext>
    </SessionContext.Provider>,
  );

/** An Inbox read holding one row per workspace named, as `/api/attention` answers on a hub. */
function waiting(...workspaces: string[]) {
  const rows = workspaces.map((workspace, i) => ({ key: `${workspace}/gate/${i}`, workspace }) as unknown as AttentionRow);
  const data: AttentionList = { rows, workspaces: [...new Set(workspaces)], failed: [], now: "2026-11-26T12:00:00.000Z" };
  return { data, error: undefined, loading: false, reload: () => {} };
}

const HUB: Partial<StapleSession> = {
  mode: "hub",
  ws: "",
  workspaces: [
    { slug: "aardvark", prefix: "AAR" },
    { slug: "pinecone", prefix: "XYZ" },
  ],
};

/** The opening tag of the first element carrying `hook`. */
const tag = (markup: string, hook: string) => new RegExp(`<[a-z]+[^>]*${hook}[^>]*>`).exec(markup)?.[0] ?? "";

const shell = (over: Partial<StapleSession> = {}) =>
  inSession(
    <AppShell>
      <div data-the-view />
    </AppShell>,
    over,
  );

const rail = (over: Partial<StapleSession> = {}) => inSession(<NavRail mode="full" />, over);

/** Positions of the given markers, in the order given; every one must be present. */
function positions(markup: string, markers: readonly string[]): number[] {
  return markers.map((marker) => {
    const at = markup.indexOf(marker);
    expect(at, marker).toBeGreaterThan(-1);
    return at;
  });
}

const ascending = (list: readonly number[]) => [...list].every((at, i) => i === 0 || at > list[i - 1]!);

describe("the shell", () => {
  it("puts the rail before the content, and the top bar and toolbar before the view", () => {
    const markup = shell();
    expect(
      ascending(
        positions(markup, ['<nav aria-label="Primary"', "data-top-bar", "<h1", "data-toolbar", "<main", "data-the-view"]),
      ),
    ).toBe(true);
  });

  it("draws the rail on a desk always, full by default, sized from the shared tokens", () => {
    const nav = tag(shell(), 'aria-label="Primary"');
    expect(nav).toContain('data-rail-mode="full"');
    expect(nav).toContain("w-rail");
    const narrow = tag(inSession(<NavRail mode="narrow" />), 'aria-label="Primary"');
    expect(narrow).toContain('data-rail-mode="narrow"');
    expect(narrow).toContain("w-rail-narrow");
    // The width eases between the two, and never under reduced motion.
    expect(nav).toContain("transition-[width]");
    expect(nav).toContain("motion-reduce:transition-none");
    expect(/<header[^>]*data-top-bar[^>]*>/.exec(shell())?.[0]).toContain("h-topbar");
    expect(/<div[^>]*data-toolbar[^>]*>/.exec(shell())?.[0]).toContain("h-toolbar");
  });

  it("shows the sync pill for a workspace view, and never on a view about this computer", () => {
    const hub = { connected: 2, total: 3, automatic: 1 };
    const report = { counts: hub, workspaces: [] } as unknown as HubCloudReport;
    const bar = (view: StapleSession["view"]) =>
      inSession(<TopBar railMode="full" onToggleRail={noop} cloud={null} hubCloud={report} />, {
        view,
        mode: "hub",
        ws: "",
        workspaces: [{ slug: "staple", prefix: "STA" }],
      });
    expect(bar("tree")).toContain("2 of 3 syncing");
    expect(bar("budget")).not.toContain("syncing");
  });

  it("keeps the whole filter and view-options cluster in ONE toolbar: which tasks left, how they look right", () => {
    const markup = shell();
    const toolbar = markup.slice(markup.indexOf("data-toolbar"), markup.indexOf("<main"));
    expect(
      ascending(
        positions(toolbar, [
          'aria-label="Add a filter"',
          'data-filter-chips',
          'data-filter-preset=',
          "data-view-options",
          'aria-label="Group tasks"',
          'aria-label="Sort: ',
          'aria-label="Show done and cancelled tasks"',
          'aria-label="Search tasks"',
        ]),
      ),
    ).toBe(true);
    // The quick filters sit INSIDE the toolbar, beside Filter — not on a strip of their own.
    expect(markup.match(/data-filter-chips/g)).toHaveLength(1);
    expect(toolbar).toContain('data-variant="inline"');
  });

  it("draws no toolbar at all on a view with nothing to filter or arrange", () => {
    for (const view of ["queue", "calibration", "budget"] as const) {
      expect(shell({ view })).not.toContain("data-toolbar");
    }
    // Milestones honours Done alone: no 44px row for one button — it sits in the top bar.
    const milestones = shell({ view: "milestones" });
    expect(milestones).not.toContain("data-toolbar");
    const bar = milestones.slice(milestones.indexOf("data-top-bar"), milestones.indexOf("<main"));
    expect(bar).toContain('aria-label="Show finished milestones"');
    expect(bar.indexOf('aria-label="Show finished milestones"')).toBeLessThan(bar.indexOf("data-top-new-task"));
    expect(shell()).not.toMatch(/data-top-bar[\s\S]*?data-filter-done[\s\S]*?data-toolbar/);
  });

  it("lays the content in a card on the desk tint, a gutter all round, dropped below md", () => {
    const markup = shell();
    // `h-dvh`: the frame is the dynamic viewport, so a phone's collapsing toolbar never hides the foot.
    expect(markup).toMatch(/<div class="flex h-dvh bg-sidebar/);
    const frame = /class="([^"]*)"/.exec(tag(markup, "data-content-frame"))?.[1] ?? "";
    for (const cls of ["bg-card", "md:my-gutter", "md:mr-gutter", "md:rounded-xl", "md:border"]) {
      expect(frame).toContain(cls);
    }
    // The rail is always there on a desk, so the card never needs a gutter of its own on the left.
    expect(frame).not.toContain("md:ml-gutter");
    // The rail carries no border of its own; the card's hairline is the only edge.
    expect(markup).not.toMatch(/<nav aria-label="Primary"[^>]*border-r/);
  });
});

describe("the top bar", () => {
  const bar = (railMode: "full" | "narrow", over: Partial<StapleSession> = {}) => {
    const markup = inSession(<TopBar railMode={railMode} onToggleRail={noop} cloud={null} hubCloud={null} />, over);
    return markup.slice(markup.indexOf("data-top-bar"), markup.indexOf("data-top-search"));
  };

  it("keeps the toggle 32px under a finger, its 44px an invisible area inside the bar", () => {
    const toggle = tag(bar("full"), "data-nav-toggle");
    expect(toggle).toContain("pointer-coarse:size-8");
    expect(toggle).toContain("pointer-coarse:min-h-0");
    expect(toggle).toContain("pointer-coarse:before:-inset-1.5");
  });

  it("leads with the rail's toggle, named for what it does and saying whether the rail is open", () => {
    const full = tag(bar("full"), "data-nav-toggle");
    expect(full).toContain('aria-label="Collapse navigation"');
    expect(full).toContain('aria-expanded="true"');
    expect(full).toContain('aria-keyshortcuts="["');
    const narrow = tag(bar("narrow"), "data-nav-toggle");
    expect(narrow).toContain('aria-label="Expand navigation"');
    expect(narrow).toContain('aria-expanded="false"');
    // First in the bar, before the page's name.
    const markup = bar("narrow", HUB);
    expect(markup.indexOf("data-nav-toggle")).toBeLessThan(markup.indexOf("data-scope-name"));
    expect(shell()).not.toContain("data-nav-show");
  });

  it("says only the page while the rail is full, because the rail's head already names the scope", () => {
    for (const over of [{}, HUB, { ...HUB, ws: "pinecone" }]) {
      const markup = bar("full", over);
      expect(markup).toMatch(/<h1[^>]*>Tasks<\/h1>/);
      expect(markup).not.toContain("data-scope-name");
      expect(markup).not.toContain("lucide-chevron-right");
    }
    // The shell on a desk starts full: the same.
    expect(shell(HUB)).not.toContain('data-workspace-switcher="crumb"');
  });

  it("says 'scope › page' while the rail is narrow, the scope being the switcher on a hub", () => {
    const all = bar("narrow", HUB);
    expect(ascending(positions(all, ['data-workspace-switcher="crumb"', "lucide-chevron-right", "<h1"]))).toBe(true);
    expect(tag(all, 'data-workspace-switcher="crumb"')).toContain('aria-label="Workspace: All workspaces. Switch workspace"');
    expect(all).toContain(">All workspaces</span>");
    expect(bar("narrow", { ...HUB, ws: "pinecone" })).toContain(">pinecone</span>");
    // One workspace: its name as words, not a menu of one.
    const single = bar("narrow");
    expect(single).not.toContain('data-workspace-switcher="crumb"');
    expect(single).toMatch(/<span data-scope-name="true"[^>]*>staple<\/span>/);
  });

  it("says 'This computer › Usage' on a view about this computer, at either width", () => {
    for (const mode of ["full", "narrow"] as const) {
      const markup = bar(mode, { ...HUB, view: "budget" });
      expect(markup).toMatch(/data-scope-name[^>]*>[\s\S]*?This computer<\/span>/);
      expect(markup).toContain("lucide-chevron-right");
      expect(markup).toMatch(/<h1[^>]*>Usage<\/h1>/);
      expect(markup).not.toContain('data-workspace-switcher="crumb"');
    }
  });

  it("ends with find-anything and the one primary action, New task", () => {
    const markup = shell(HUB);
    const top = markup.slice(markup.indexOf("data-top-bar"), markup.indexOf("data-toolbar"));
    expect(ascending(positions(top, ["data-nav-toggle", "<h1", "data-top-search", "data-top-new-task"]))).toBe(true);
    expect(tag(top, "data-top-new-task")).toContain('data-variant="default"');
    expect(top).toMatch(/data-top-search[\s\S]*?<kbd[^>]*>(⌘K|Ctrl K)<\/kbd>/);
  });
});

describe("the rail", () => {
  it("reads top to bottom: the head, then Inbox and the work, then what agents do, then this computer at the foot", () => {
    const markup = rail(HUB);
    expect(
      ascending(
        positions(markup, [
          'data-workspace-switcher="head"',
          'data-nav-group="work"',
          'data-nav-item="view:attention"',
          'data-nav-item="view:tree"',
          'data-nav-item="view:plan"',
          'data-nav-item="view:milestones"',
          'data-nav-item="view:graph"',
          'data-nav-group="agents"',
          'data-nav-item="view:autopilot"',
          'data-nav-item="view:queue"',
          'data-nav-item="view:flows"',
          'data-nav-group="machine"',
          'data-nav-item="view:workspaces"',
          'data-nav-item="view:budget"',
          "data-nav-integrations",
          // Analytics reads every workspace on this computer: under Integrations, above Settings.
          'data-nav-item="view:analytics"',
          "data-nav-settings",
          "data-nav-theme",
        ]),
      ),
    ).toBe(true);
    expect(tag(markup, 'data-nav-group="work"')).toContain('aria-label="Inbox and work"');
    expect(tag(markup, 'data-nav-group="agents"')).toContain('aria-label="Agents"');
    // The global verbs live in the top bar: the rail is only where you are.
    expect(markup).not.toContain("data-nav-new-task");
    expect(markup).not.toContain("data-nav-search");
  });

  it("sets the zones apart by space alone: no labels, nothing to fold, no workspace list", () => {
    const markup = rail(HUB);
    expect(markup).not.toContain("aria-expanded=\"true\"><span");
    expect(markup).not.toContain("data-nav-group-label");
    expect(markup).not.toContain(">Views<");
    expect(markup).not.toContain("data-nav-workspace");
    expect(markup).not.toContain("data-nav-brand");
    // What agents do stands 12px below the work; the foot sits above one hairline.
    expect(tag(markup, 'data-nav-group="work"')).not.toContain("mt-3");
    expect(tag(markup, 'data-nav-group="agents"')).toContain("mt-3");
    expect(markup).toMatch(/<div class="[^"]*border-t border-sidebar-border\/70[^"]*"><ul role="list" data-nav-raised[^>]*><\/ul><ul role="list" data-nav-group="machine"/);
  });

  const queueRow = (queue: QueueStatus) =>
    /<button[^>]*data-nav-item="view:queue"[\s\S]*?<\/button>/.exec(inSession(<QueueStatusContext value={queue}><NavRail mode="full" /></QueueStatusContext>))![0];

  it("counts the chosen workspace's Inbox, every workspace's on All workspaces, nothing at 0", () => {
    const attention = waiting("aardvark", "aardvark", ...Array.from({ length: 120 }, () => "pinecone"));
    const inboxRow = (ws: string) => {
      const markup = inSession(<NavRail mode="full" />, { ...HUB, ws, workspaces: [...HUB.workspaces!, { slug: "idle", prefix: "IDL" }] }, attention);
      return /<button[^>]*data-nav-item="view:attention"[\s\S]*?<\/button>/.exec(markup)?.[0] ?? "";
    };
    expect(inboxRow("aardvark")).toMatch(/data-nav-inbox-count="true"[^>]*>2</);
    expect(inboxRow("aardvark")).toContain(", 2 waiting</span>");
    expect(inboxRow("")).toMatch(/data-nav-inbox-count="true"[^>]*>122</);
    expect(inboxRow("idle")).toContain(">Inbox</span>");
    expect(inboxRow("idle")).not.toContain("data-nav-inbox-count");
    expect(inboxRow("idle")).not.toContain("waiting");
  });

  it("says on Queue's row how much of the plan is ready, amber when none is, and nothing without a plan", () => {
    const ready = queueRow({ mark: "8 ready", warn: false, next: null });
    // The marks' register, dimmed with the rest while reconnecting.
    expect(ready).toMatch(/data-nav-queue-ready="true" data-nav-mark="true" class="ml-auto[^"]*text-label[^"]*">8 ready</);
    expect(ready).not.toContain("--status-task-todo");
    expect(queueRow({ mark: "none ready", warn: true, next: null })).toMatch(/data-nav-queue-ready[^>]*><span aria-hidden="true" class="size-1.5[^"]*--status-task-todo[^"]*"><\/span>none ready</);
    expect(queueRow(NO_QUEUE_STATUS)).not.toContain("data-nav-mark");
  });

  it("says the next pick on a second line of Queue's row, and is one line without one", () => {
    const next = { ref: "APP-12", title: "Draw the form", lead: "Next", why: "First in the order" };
    const row = queueRow({ mark: "8 ready", warn: false, next });
    expect(row).toMatch(/data-nav-status="true"[^>]*>Next · Draw the form</);
    expect(row).toContain('aria-label="Queue, 8 ready. Next: APP-12, Draw the form"');
    expect(row).toContain('title="Next pick · APP-12 · First in the order"');
    // Work an agent would take though the plan has none ready: the lead says so.
    expect(queueRow({ mark: null, warn: false, next: { ...next, lead: "Next, not in the plan" } })).toContain('aria-label="Queue. Next, not in the plan: APP-12, Draw the form"');
    // On All workspaces each has its own next pick, so there is none to say.
    const plain = queueRow({ mark: "8 ready", warn: false, next: null });
    expect(plain).not.toContain("data-nav-status");
    expect(plain).toContain("h-7");
  });

  it("always lists Plan: with planning not set up, and on All workspaces", () => {
    for (const over of [{}, { planningEnabled: false }, { ...HUB, planningEnabled: false }]) {
      expect(rail(over)).toContain('data-nav-item="view:plan"');
      expect(inSession(<NavRail mode="narrow" />, over)).toContain('data-nav-item="view:plan"');
    }
  });

  it("sets every row at 28px on the type scale, filled only when it is the place", () => {
    expect(RAIL_ROW_CLASS).toContain("h-7");
    expect(RAIL_ROW_CLASS).toContain("rounded-lg");
    expect(RAIL_ROW_CLASS).toContain("text-body");
    // Active: medium weight and the foreground icon; the fill only when no child is the place.
    expect(RAIL_ROW_CLASS).toContain("[&[aria-current]:not([data-child-current])]:bg-surface-selected");
    expect(RAIL_ROW_CLASS).toContain("aria-[current]:font-medium");
    expect(RAIL_ROW_CLASS).toContain("aria-[current]:[&_svg]:text-foreground");
    expect(RAIL_ROW_CLASS).toContain("[&_svg]:size-4");
    // The one focus ring, drawn inside the row so the rail's edge cannot clip it.
    expect(RAIL_ROW_CLASS).toContain("focus-ring-inset");
  });

  it("marks the place for forced colours with a Highlight outline, and keeps its dots and badges coloured", () => {
    const outline = "forced-colors:[&[aria-current]:not([data-child-current])]:outline-[Highlight]";
    expect(RAIL_ROW_CLASS).toContain(outline);
    const narrow = inSession(<NavRail mode="narrow" />);
    expect(tag(narrow, 'data-nav-item="view:tree"').replaceAll("&amp;", "&")).toContain(outline);
  });

  /** The foot's controls, in order, by their spoken names. */
  const footOf = (markup: string) => markup.slice(markup.indexOf('data-nav-group="machine"'));
  const namesIn = (markup: string) => [...footOf(markup).matchAll(/<button[^>]*?aria-label="([^"]+)"/g)].map((match) => match[1]);

  it("ends in one row of icons for this computer, each named: no Workspaces, and no gap for it, on a page for one", () => {
    expect(namesIn(rail(HUB))).toEqual(["Workspaces", "Usage", "Integrations", "Analytics", "Settings", "Dark mode"]);
    expect(namesIn(rail())).toEqual(["Usage", "Integrations", "Analytics", "Settings", "Dark mode"]);
    // Equal columns, however many there are.
    expect(tag(rail(), 'data-nav-group="machine"')).toContain("grid auto-cols-fr grid-flow-col");
    const settings = tag(rail(), "data-nav-settings");
    expect(settings).toContain("h-8");
    expect(settings).toContain("w-full");
    expect(tag(rail(), "data-nav-theme")).toMatch(/role="switch"[^>]*aria-checked="false"/);
  });

  it("fills the icon of the page it is on, and never Integrations or Settings, which open over it", () => {
    for (const view of ["budget", "analytics", "workspaces"] as const) {
      const markup = rail({ ...HUB, view });
      expect(tag(markup, `data-nav-item="view:${view}"`)).toContain('aria-current="page"');
      expect(markup.match(/aria-current="/g)).toHaveLength(1);
    }
  });

  it("is the phone's tiles under a finger, which has no tooltip: named, three to a line, the theme a switch among them", () => {
    vi.stubGlobal("window", { location: { href: "http://127.0.0.1/" }, matchMedia: (query: string) => ({ matches: query === "(pointer: coarse)" || query.startsWith("(min-width"), addEventListener: noop, removeEventListener: noop }) });
    try {
      const foot = footOf(rail({ ...HUB, view: "budget" }));
      expect(tag(rail(HUB), 'data-nav-group="machine"')).toContain("grid-cols-3");
      expect([...foot.matchAll(/leading-\[13px\][^>]*>([^<]+)</g)].map((match) => match[1])).toEqual(["Workspaces", "Usage", "Integrations", "Analytics", "Settings", "Dark mode"]);
      expect(tag(foot, 'data-nav-item="view:budget"')).toContain('aria-current="page"');
      expect(tag(foot, "data-nav-theme")).toMatch(/role="switch"[^>]*aria-checked="false"/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("draws every item in the model as a button, wearing its label", () => {
    const markup = rail();
    for (const id of ["work", "agents", "machine"]) expect(markup).toContain(`data-nav-group="${id}"`);
    for (const label of ["Inbox", "Tasks", "Plan", "Milestones", "Graph", "Autopilot", "Queue", "Flows"]) {
      expect(markup).toContain(`>${label}</span>`);
    }
    expect(markup).toMatch(/<button type="button"[^>]*aria-label="Usage"[^>]*data-nav-item="view:budget"/);
  });

  it("marks exactly the active view with aria-current, and moves it with the view", () => {
    const tree = rail({ view: "tree" });
    expect(tree.match(/aria-current="page"/g)).toHaveLength(1);
    expect(tree).toMatch(/data-nav-item="view:tree" aria-current="page"/);

    const graph = rail({ view: "graph" });
    expect(graph.match(/aria-current="page"/g)).toHaveLength(1);
    expect(graph).toMatch(/data-nav-item="view:graph" aria-current="page"/);
  });

  it("puts nothing in the tab order out of sequence", () => {
    expect(rail()).not.toContain("tabindex");
    expect(inSession(<NavRail mode="narrow" />)).not.toContain("tabindex");
  });
});

describe("the head", () => {
  const head = (over: Partial<StapleSession> = {}) => inSession(<WorkspaceSwitcher variant="head" />, over);
  const tile = (markup: string) => /<span[^>]*data-scope-tile[^>]*>([\s\S]*?)<\/span>/.exec(markup)?.[1] ?? "";

  it("is the workspace switcher on a hub: a button that opens the list, its chevrons on the right", () => {
    const markup = head(HUB);
    const button = tag(markup, 'data-workspace-switcher="head"');
    expect(button).toMatch(/^<button /);
    expect(button).toContain('aria-haspopup="dialog"');
    expect(button).toContain('aria-label="Workspace: All workspaces. Switch workspace"');
    expect(button).toContain('title="All workspaces"');
    expect(markup).toContain("lucide-chevrons-up-down");
    // The rail's head is the switcher.
    expect(rail(HUB)).toContain('<button type="button" aria-label="Workspace: All workspaces. Switch workspace"');
  });

  it("shows the list open with the hover fill, so the selected fill only ever means the place", () => {
    for (const markup of [head(HUB), inSession(<WorkspaceSwitcher variant="head" compact />, HUB)]) {
      const cls = /class="([^"]*)"/.exec(tag(markup, 'data-workspace-switcher="head"'))?.[1] ?? "";
      expect(cls).toContain("data-[state=open]:bg-surface-hover");
      expect(cls).not.toContain("bg-surface-selected");
    }
  });

  it("is the workspace's name as words with one workspace, no chevrons, and the All workspaces door at its right end", () => {
    const markup = head();
    expect(tag(markup, 'data-workspace-switcher="head"')).toMatch(/^<div /);
    expect(markup).not.toContain("lucide-chevrons-up-down");
    expect(markup).toContain(">staple</span>");
    // The one control is the door: four tiles, opening the popover with the command when no page for every workspace runs.
    expect([...markup.matchAll(/<button /g)]).toHaveLength(1);
    const door = tag(markup, "data-all-workspaces-door");
    expect(door).toContain('data-all-workspaces-door="popover"');
    expect(door).toContain('aria-haspopup="dialog"');
    expect(door).toContain('aria-label="All workspaces"');
    expect(markup).toContain("lucide-layout-grid");
  });

  it("wears the app's mark for All workspaces and the workspace's letter, from its prefix, for one", () => {
    // Drawn, not U+25D0: the glyph is not in the app's font and fell back to a different one per platform.
    expect(tile(head(HUB))).toContain("data-all-workspaces-glyph");
    expect(tile(head(HUB))).not.toContain("◐");
    expect(tile(head({ ...HUB, ws: "pinecone" }))).toBe("X");
    expect(head({ ...HUB, ws: "pinecone" })).toContain(">pinecone</span>");
  });

  it("steps the name back to the secondary tone on a view about this computer", () => {
    const name = (markup: string) => tag(markup, "data-workspace-name");
    expect(name(head(HUB))).toContain("font-semibold text-foreground");
    expect(name(head({ ...HUB, view: "budget" }))).toContain("font-normal text-text-secondary");
  });

  it("is the scope's tile alone on the narrow rail, still the switcher", () => {
    const markup = inSession(<WorkspaceSwitcher variant="head" compact />, HUB);
    expect(tag(markup, 'data-workspace-switcher="head"')).toMatch(/^<button /);
    expect(markup).not.toContain("data-workspace-name");
    expect(markup).not.toContain("lucide-chevrons-up-down");
    // Its name is the button's own, not only a tooltip's.
    expect(tag(markup, 'data-workspace-switcher="head"')).toContain('aria-label="Workspace: All workspaces. Switch workspace"');
  });
});

describe("projects under Tasks", () => {
  const rows: ProjectRow[] = [
    { workspace: "staple", project: project({ id: "p-docs", slug: "docs", name: "Docs" }) },
    { workspace: "staple", project: project({ id: "p-site", slug: "site", name: "Site" }) },
  ];
  const withProjects = { projects: { data: rows, error: undefined, loading: false, reload: noop } };

  it("gives the Tasks row a New project action, reachable by keyboard, and no other row", () => {
    const markup = rail();
    const tasks = /<div class="group\/row relative">[\s\S]*?<\/div>/.exec(
      markup.slice(markup.indexOf('data-nav-item="view:tree"') - 200),
    )?.[0];
    expect(tasks).toContain('aria-label="New project"');
    expect(tasks).toContain('data-nav-action="new-project"');
    expect(markup.match(/data-nav-action=/g)).toHaveLength(1);
    // Hidden until hover, never out of the tab order.
    expect(markup).not.toContain("tabindex");
  });

  it("lists each project as a sub-row with its own settings gear, in served order, before Graph", () => {
    const markup = rail(withProjects);
    expect(
      ascending(
        positions(markup, [
          'data-nav-item="view:tree"',
          'data-nav-list="view:tree"',
          'data-nav-project="p-docs"',
          'aria-label="Project settings: Docs"',
          'data-nav-project="p-site"',
          'aria-label="Project settings: Site"',
          'data-nav-item="view:graph"',
        ]),
      ),
    ).toBe(true);
    expect(markup).toContain('data-nav-project-settings="p-docs"');
  });

  it("hangs the projects on a spine under Tasks, each with a folder and its open-task count", () => {
    const issue = (identifier: string, projectId: string | null, status: IssueStatus = "todo"): IssueRow =>
      ({
        workspace: "staple",
        claim: null,
        issue: { id: identifier, identifier, title: identifier, status, projectId, kind: "task" },
      }) as unknown as IssueRow;
    const markup = rail({
      ...withProjects,
      issues: {
        data: [issue("A", "p-docs"), issue("B", "p-docs"), issue("C", "p-docs", "done"), issue("D", null)],
        error: undefined,
        loading: false,
        reload: noop,
      },
    });
    // The spine drops from the parent icon's centre: the list is indented and ruled on its left.
    expect(tag(markup, 'data-nav-list="view:tree"')).toMatch(/class="[^"]*ml-4[^"]*border-l[^"]*"/);
    const docs = /<button[^>]*data-nav-project="p-docs"[^>]*>[\s\S]*?<\/button>/.exec(markup)?.[0] ?? "";
    expect(docs).toContain("h-7");
    expect(docs).toContain("lucide-folder-kanban");
    // Two open, one done: the count is open work only, in the marks' register.
    expect(docs).toMatch(/data-nav-project-count[^>]*aria-label="2 open"[^>]*class="[^"]*tabular-nums[^"]*"[^>]*>2</);
    const site = /<button[^>]*data-nav-project="p-site"[^>]*>[\s\S]*?<\/button>/.exec(markup)?.[0] ?? "";
    expect(site).toMatch(/data-nav-project-count[^>]*>0</);
  });

  it("draws nothing under Tasks and no chevron on it while there are no projects: the + is the way in", () => {
    expect(rail()).not.toContain("data-nav-list");
    expect(rail()).toContain('data-nav-action="new-project"');
  });

  const numbered = (n: number): ProjectRow[] => Array.from({ length: n }, (_, i) => ({ workspace: "staple", project: project({ id: `p-${i + 1}`, slug: `p-${i + 1}`, name: `Project ${i + 1}` }) }));
  const listing = (n: number, over: Partial<StapleSession> = {}) => rail({ projects: { data: numbered(n), error: undefined, loading: false, reload: noop }, ...over });
  const tasksRow = (markup: string) => /<button[^>]*data-nav-item="view:tree"[\s\S]*?<\/button>/.exec(markup)![0];

  it("opens with at most five lines: up to five projects all of them, from six four and the count of the rest", () => {
    const drawn = (n: number) => {
      const markup = listing(n);
      return { lines: markup.match(/data-nav-project="/g)?.length, more: /data-nav-list-more="view:tree"[^>]*>[\s\S]*?>(\d+ more)</.exec(markup)?.[1] ?? null };
    };
    expect(drawn(1)).toEqual({ lines: 1, more: null });
    expect(drawn(5)).toEqual({ lines: 5, more: null });
    expect(drawn(6)).toEqual({ lines: 4, more: "2 more" });
    expect(drawn(12)).toEqual({ lines: 4, more: "8 more" });
    // Open, the lines say it: no mark on the row. The + comes before the chevron.
    const markup = listing(6);
    expect(tasksRow(markup)).not.toContain("data-nav-held");
    expect(ascending(positions(markup, ['data-nav-item="view:tree"', 'data-nav-action="new-project"', 'data-nav-list-toggle="view:tree"', 'data-nav-list="view:tree"']))).toBe(true);
    expect(tag(markup, 'data-nav-list-toggle="view:tree"')).toMatch(/aria-label="Projects, 6"[^>]*aria-expanded="true"/);
  });

  it("says how many there are while this browser keeps the list closed, and fills Tasks for the one that is open", () => {
    vi.stubGlobal("window", { location: { href: "http://127.0.0.1/" }, localStorage: { getItem: (key: string) => (key === PROJECTS_CLOSED_KEY ? "1" : null) } });
    try {
      expect(tasksRow(listing(7))).toMatch(/aria-label="Tasks, 7 projects"[\s\S]*data-nav-held[^>]*>7 projects</);
      expect(tasksRow(listing(1))).toContain('aria-label="Tasks, 1 project"');
      const closed = listing(7, { filters: { ...emptyFilters(), dims: { project: ["p-2"] } } });
      expect(closed).not.toContain("data-nav-project=");
      expect(tasksRow(closed)).toContain('aria-current="page"');
      expect(closed).not.toContain('data-child-current=""');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the fill on Tasks while the project it is narrowed to is behind "more", which says so', () => {
    const behind = listing(7, { filters: { ...emptyFilters(), dims: { project: ["p-6"] } } });
    expect(tasksRow(behind)).toContain('aria-current="page"');
    expect(behind).not.toContain('data-child-current=""');
    expect(tag(behind, "data-nav-list-more")).toContain('aria-label="3 more, with the page that is open"');
  });

  it("gives the one highlight to the project Tasks is narrowed to, Tasks keeping only its tone", () => {
    const filtered = { ...emptyFilters(), dims: { project: ["p-site"] } };
    const on = rail({ ...withProjects, filters: filtered });
    expect(on).toMatch(/data-nav-project="p-site" aria-current="true"/);
    expect(on).not.toMatch(/data-nav-project="p-docs" aria-current/);
    // The page is still Tasks, drawn without the fill.
    const tasks = tag(on, 'data-nav-item="view:tree"');
    expect(tasks).toContain('aria-current="page"');
    expect(tasks).toContain('data-child-current=""');
    expect(on.match(/aria-current="page"/g)).toHaveLength(1);
    // Unfiltered, narrowed to two, or on another view: no child is the place.
    const twoFilter = { ...emptyFilters(), dims: { project: ["p-site", "p-docs"] } };
    for (const markup of [rail(withProjects), rail({ ...withProjects, filters: twoFilter }), rail({ ...withProjects, filters: filtered, view: "graph" })]) {
      expect(markup).not.toContain('data-child-current=""');
      expect(markup).not.toContain('aria-current="true"');
    }
  });

  it("keeps the highlight on Tasks when the project it is narrowed to is not a row on screen", () => {
    // Loading, a failed read, or a project of another workspace named in the address.
    const elsewhere = { ...emptyFilters(), dims: { project: ["p-elsewhere"] } };
    for (const over of [
      { ...withProjects, filters: elsewhere },
      { projects: { data: undefined, error: undefined, loading: true, reload: noop }, filters: { ...emptyFilters(), dims: { project: ["p-site"] } } },
    ] as Partial<StapleSession>[]) {
      const markup = rail(over);
      const tasks = tag(markup, 'data-nav-item="view:tree"');
      expect(tasks).toContain('aria-current="page"');
      expect(tasks).not.toContain('data-child-current=""');
      expect(markup).not.toContain('aria-current="true"');
    }
  });

  it("shows only the chosen workspace's projects when one is chosen, and every workspace's on all", () => {
    const many: ProjectRow[] = [
      ...rows,
      { workspace: "pinecone", project: project({ id: "p-pine", slug: "pine", name: "Pine" }) },
    ];
    const hub: Partial<StapleSession> = {
      mode: "hub",
      workspaces: [
        { slug: "staple", prefix: "STA" },
        { slug: "pinecone", prefix: "PIN" },
      ],
      projects: { data: many, error: undefined, loading: false, reload: noop },
    };
    const one = rail({ ...hub, ws: "pinecone" });
    expect(one).toContain('data-nav-project="p-pine"');
    expect(one).not.toContain('data-nav-project="p-docs"');
    const all = rail({ ...hub, ws: "" });
    expect(all).toContain('data-nav-project="p-pine"');
    expect(all).toContain('data-nav-project="p-docs"');
  });

  it("never lets a long workspace caption take the project's name: the caption gives way at 40%", () => {
    const long: ProjectRow[] = [{ workspace: "an-unusually-long-workspace-name-to-test", project: project({ id: "p-x", slug: "x", name: "Docs" }) }, ...rows];
    const markup = rail({
      mode: "hub",
      workspaces: [
        { slug: "staple", prefix: "STA" },
        { slug: "an-unusually-long-workspace-name-to-test", prefix: "ANU" },
      ],
      projects: { data: long, error: undefined, loading: false, reload: noop },
    });
    const row = /<button[^>]*data-nav-project="p-x"[^>]*>[\s\S]*?<\/button>/.exec(markup)?.[0] ?? "";
    expect(tag(row, 'data-nav-project="p-x"')).toContain('title="Docs · an-unusually-long-workspace-name-to-test"');
    expect(row).toMatch(/<span class="min-w-0 flex-1 truncate">Docs<\/span>/);
    expect(row).toMatch(/<span class="max-w-\[40%\] min-w-0 truncate[^"]*">an-unusually-long-workspace-name-to-test<\/span>/);
  });

  it("captions a project with its workspace only when the rows span several", () => {
    const one = rail(withProjects);
    const projectsOf = (markup: string) => markup.slice(markup.indexOf('data-nav-list="view:tree"'), markup.indexOf('data-nav-item="view:graph"'));
    expect(projectsOf(one)).not.toContain(">staple</span>");
    const many: ProjectRow[] = [
      ...rows,
      { workspace: "pinecone", project: project({ id: "p-docs-2", slug: "docs", name: "Docs" }) },
    ];
    const hub = rail({
      mode: "hub",
      workspaces: [
        { slug: "staple", prefix: "STA" },
        { slug: "pinecone", prefix: "PIN" },
      ],
      projects: { data: many, error: undefined, loading: false, reload: noop },
    });
    expect(hub).toMatch(/data-nav-project="p-docs"[^>]*title="Docs · staple"/);
    expect(hub).toMatch(/data-nav-project="p-docs-2"[^>]*title="Docs · pinecone"/);
    expect(projectsOf(hub)).toContain(">pinecone</span>");
  });
});

describe("the workspace list", () => {
  const list = (over: Partial<StapleSession>, attention: Resource<AttentionList> = NO_ATTENTION, phone = false) =>
    inSession(<SwitcherList phone={phone} onChosen={noop} />, over, attention);
  const option = (markup: string, value: string) =>
    new RegExp(`<div[^>]*data-workspace-option="${value}"[^>]*>[\\s\\S]*?</div>`).exec(markup)?.[0] ?? "";

  it("is one line per workspace: the tile, the name, then the check on the current one", () => {
    const markup = list({ ...HUB, ws: "pinecone" });
    const pine = option(markup, "pinecone");
    expect(ascending(positions(pine, ["data-scope-tile", ">X</span>", ">pinecone", "lucide-check"]))).toBe(true);
    expect(tag(pine, 'data-workspace-option="pinecone"')).toContain('aria-current="true"');
    expect(pine).toMatch(/lucide-check[^"]*text-foreground opacity-100/);
    expect(option(markup, "aardvark")).toMatch(/lucide-check[^"]*opacity-0/);
    // All workspaces leads, wearing the app's mark.
    expect(option(markup, "").indexOf("data-all-workspaces-glyph")).toBeGreaterThan(-1);
    expect(markup.indexOf('data-workspace-option=""')).toBeLessThan(markup.indexOf('data-workspace-option="aardvark"'));
    // 36px on a desk, 44px on a phone; no second line of caption, no prefix column.
    expect(tag(pine, 'data-workspace-option="pinecone"')).toContain("h-9");
    expect(tag(option(list(HUB, NO_ATTENTION, true), "pinecone"), 'data-workspace-option="pinecone"')).toMatch(/[ "]h-11 /);
    expect(pine).not.toContain("Task numbers start with");
    expect(pine).not.toContain("font-mono");
  });

  it("keeps the prefix in the row's title, so it is still there to read", () => {
    expect(tag(option(list(HUB), "pinecone"), 'data-workspace-option="pinecone"')).toContain('title="pinecone · task numbers start with XYZ"');
  });

  it("says how much waits on a person in each workspace, the total on All workspaces, nothing at 0", () => {
    const markup = list(HUB, waiting("pinecone", "pinecone", "aardvark"));
    expect(option(markup, "pinecone")).toMatch(/data-workspace-waiting="2"[^>]*aria-label="2 waiting"[^>]*class="[^"]*tabular-nums[^"]*">2</);
    expect(option(markup, "aardvark")).toContain('data-workspace-waiting="1"');
    expect(option(markup, "")).toContain('data-workspace-waiting="3"');
    const none = list(HUB);
    expect(none).not.toContain("data-workspace-waiting");
  });
});

describe("with the unified workflow off", () => {
  // No labs map (a server from before the experiment), the map with it off, and off beside
  // another experiment that is on: the navigation draws exactly the same in each.
  const OFF: Array<StapleSession["labs"]> = [
    { computer: { unifiedWorkflow: false }, workspaces: {} },
    { computer: { unifiedWorkflow: false, otherExperiment: true }, workspaces: { staple: { workspaceExperiment: true } } },
  ];

  it("draws the full rail, the narrow rail and the shell as with no experiment at all", () => {
    for (const over of [{}, HUB, { ...HUB, ws: "pinecone" }] as Array<Partial<StapleSession>>) {
      const base = { ...over, labs: undefined };
      const before = { full: rail(base), narrow: inSession(<NavRail mode="narrow" />, base), shell: shell(base) };
      expect(before.full).toContain('data-nav-item="view:plan"');
      for (const labs of OFF) {
        const off = { ...over, labs };
        expect({ full: rail(off), narrow: inSession(<NavRail mode="narrow" />, off), shell: shell(off) }).toEqual(before);
      }
    }
  });
});
