/**
 * The page's own state — what is on screen, filtered how, with what selected.
 *
 * Kept as one context rather than scattered useState so every surface (the palette, a
 * tree row, a graph node, the navigation rail) can drive navigation without any one of
 * them owning it.
 */
import { createContext, use, useContext } from "react";
import type { FilterContext } from "./filter-dimensions";
import type { FilterState } from "./filters";
import type { Bootstrap, IssueRow, ProjectRow, UiMode, WorkspaceRef } from "./types";
import type { SortPref } from "./sort-modes";
import type { GroupBy } from "./view-prefs";
import type { Resource } from "./useStaple";
import { unifiedWorkflowOn } from "./unified-workflow";
import { recordPageState } from "./record-page";
import { DEFAULT_NAV_ORDER, type NavOrder } from "./nav-order";
import { navigationOrder } from "./navigation-store";

/**
 * The views. FIRST IS THE DEFAULT.
 *
 * This tuple is the one registry of views: the component map in App.tsx is keyed by it, and
 * every view in it has a place in the navigation (`DEFAULT_NAV_ORDER`, `MACHINE_VIEWS`) or is
 * reached through another view (`UNLISTED_VIEWS`). `inbox` and `board` left this way, and the
 * pieces worth keeping moved to `lib/refusal.ts` and `components/GuardRefusal`.
 *
 * The VALUE `tree` is internal and stays: `sortScopeKey(ws, view)` and the localStorage
 * envelope key off it, so renaming it would silently discard every saved sort and filter
 * preference. What the user sees is `VIEW_LABELS` — the tree view is called "Tasks"
 * everywhere a human reads it.
 */
export const VIEWS = ["tree", "queue", "attention", "autopilot", "graph", "milestones", "plan", "pages", "flows", "calibration", "workspaces", "budget", "analytics"] as const;
export type ViewName = (typeof VIEWS)[number];

/**
 * THE ORDER OF THE NAVIGATION in use, one for the rail, the phone and the palette: the default, or
 * what a person saved for this computer (`lib/nav-order.ts`). Inbox always leads and is not in it,
 * and the computer's views (`MACHINE_VIEWS`) stay at the foot. The unified workflow renames and folds
 * (Plan is Features, Graph a lens of Tasks); it does not move a row. Ask when drawing, never once per
 * module: it changes under an open page.
 */
export { DEFAULT_NAV_ORDER, type NavOrder };
export function navOrder(): NavOrder {
  return navigationOrder();
}

/**
 * The phone's tabs before More: Inbox, then the first three views `offered`, read down the order.
 * A short first group is filled from the second, so no order leaves the bar with fewer than four
 * while four are offered.
 */
export function tabViews(order: NavOrder, offered: (view: ViewName) => boolean): readonly ViewName[] {
  return ["attention", ...[...order.first, ...order.second].filter(offered).slice(0, 3)];
}

/** The human name of each view — the rail row, the content header, the palette command. */
export const VIEW_LABELS: Record<ViewName, string> = {
  tree: "Tasks",
  queue: "Queue",
  // The work waiting on a person (views/attention): gates, reviews, blockers a person owns. The
  // id stays `attention` (saved preferences key off it); the address word is `inbox`.
  attention: "Inbox",
  // Agents working a scope ticket after ticket: the live runs and every run's history.
  autopilot: "Autopilot",
  graph: "Graph",
  milestones: "Milestones",
  plan: "Plan",
  // Living documents that belong to the workspace, not to a ticket (views/pages). Behind the pages experiment.
  pages: "Pages",
  // How a ticket moves through the workspace's stages, and the tickets on their way (views/flows).
  flows: "Flows",
  // What the work delivered and what it cost (views/analytics): capacity, delivery, speed,
  // reliability, and the return on AI spend as a lens of the same page.
  analytics: "Analytics",
  // The ids stay `calibration` and `budget` (routes, saved preferences, commands key off them);
  // readers see one plain name for each, the same in the rail, the tab bar, the header and
  // the palette, and the same word Settings uses for the matching section ("Usage").
  calibration: "Estimates",
  budget: "Usage",
  // This computer's list of workspaces: what is here, where each one lives, what needs fixing.
  workspaces: "Workspaces",
};

/**
 * The views that are about THIS MACHINE, not a workspace: the provider budget is read from the
 * machine's hub, never synchronizes, and is the same whichever workspace is picked. The rail
 * lists them at its foot with Integrations and Settings (`components/nav/nav-model.ts`),
 * apart from the workspace's views.
 */
export const MACHINE_VIEWS: readonly ViewName[] = ["workspaces", "budget", "analytics"];

/**
 * Views only a page for every workspace has. Workspaces is the list a page for all of them
 * manages; a page opened for one workspace reaches it through the All workspaces door instead
 * (`components/nav/AllWorkspacesDoor.tsx`), so it lists no row for it and an address naming it
 * lands on Tasks.
 */
export const ALL_WORKSPACES_VIEWS: readonly ViewName[] = ["workspaces"];

/** Does a page in this mode offer the view? */
export function viewOffered(view: ViewName, mode: UiMode): boolean {
  return mode === "hub" || !ALL_WORKSPACES_VIEWS.includes(view);
}

/**
 * The machine views that sit at the very foot of the rail, under Integrations. Analytics reads
 * every workspace on this computer (it has its own workspace filter), so it is not one
 * workspace's view and not a provider reading either.
 */
export const FOOT_VIEWS: readonly ViewName[] = ["analytics"];

/**
 * Views that are reached through another view and so are not listed in the navigation. Estimates
 * is a lens of Analytics; its own address keeps working.
 */
export const UNLISTED_VIEWS: readonly ViewName[] = ["calibration"];

/** Analytics asked to open on one of its lenses by something other than its own tabs. `seq` tells one ask from the next. */
export interface AnalyticsLanding {
  lens: "estimates" | "wrapped";
  /** Year in review only: the year to open on. */
  year?: number;
  /** The workspace the figures are for; "" is every workspace. */
  workspace: string;
  seq: number;
}

/**
 * WHERE A REQUEST FOR A VIEW LANDS. Estimates is a lens of Analytics: asking for the `calibration`
 * view (its old address `?view=estimate-accuracy`, the palette's "Go to Estimates") opens Analytics
 * on the Estimates lens for the same workspace. Every other view lands on itself, with no landing.
 */
export function viewLanding(view: ViewName, ws: string, seq: number): { view: ViewName; analytics: AnalyticsLanding | null } {
  return view === "calibration" ? { view: "analytics", analytics: { lens: "estimates", workspace: ws, seq } } : { view, analytics: null };
}

export function isMachineView(view: ViewName): boolean {
  return MACHINE_VIEWS.includes(view);
}

/**
 * WHICH HEADER CONTROLS A VIEW HONOURS — and so which it shows. A control on a page where it
 * does nothing is a promise the page breaks: a quick filter on the Queue that leaves the
 * queue unchanged teaches the reader that filters do not work.
 *
 *   Tasks       — everything: how the rows are arranged (Group, Sort), which rows (the
 *                 filters, the quick filters, search), and whether finished work and what was
 *                 voided show.
 *   Graph       — the filters and search decide which nodes it draws; it has no rows to
 *                 group or sort, and finished work has its own control in the graph's View
 *                 menu (show, fade, hide), so a second Done here would be a duplicate.
 *   Milestones  — Done alone: it lists finished milestones when finished work is shown.
 *   Queue, Inbox, Autopilot, Estimates, Usage — none. The queue is the pickup order itself, and the two
 *                 reports read a workspace's (or the machine's) whole history.
 */
export interface ViewControls {
  /** Group and Sort. */
  arrange: boolean;
  /** The Filter menu, the quick filters under the header, and search. */
  filter: boolean;
  /** The Done toggle. */
  done: boolean;
  /** Show voided (lib/show-voided.ts), in the header's row. The plan draws its own. */
  voided: boolean;
}

const VIEW_CONTROLS: Record<ViewName, ViewControls> = {
  tree: { arrange: true, filter: true, done: true, voided: true },
  graph: { arrange: false, filter: true, done: false, voided: false },
  milestones: { arrange: false, filter: false, done: true, voided: false },
  plan: { arrange: false, filter: false, done: false, voided: false },
  pages: { arrange: false, filter: false, done: false, voided: false },
  flows: { arrange: false, filter: false, done: false, voided: false },
  analytics: { arrange: false, filter: false, done: false, voided: false },
  queue: { arrange: false, filter: false, done: false, voided: false },
  attention: { arrange: false, filter: false, done: false, voided: false },
  autopilot: { arrange: false, filter: false, done: false, voided: false },
  calibration: { arrange: false, filter: false, done: false, voided: false },
  workspaces: { arrange: false, filter: false, done: false, voided: false },
  budget: { arrange: false, filter: false, done: false, voided: false },
};

export function viewControls(view: ViewName): ViewControls {
  return VIEW_CONTROLS[view];
}

/** Does the view narrow its issues by the filters (the menu, the quick filters, search)? */
export function viewUsesIssueFilters(view: ViewName): boolean {
  return VIEW_CONTROLS[view].filter;
}

export function viewLabel(view: ViewName): string {
  return VIEW_LABELS[view];
}

// ---------------------------------------------------------------- the workspace in scope

/** What the page calls the "every workspace" selection, everywhere a human reads it. */
export const ALL_WORKSPACES_LABEL = "All workspaces";

/** The two session fields every scope question is answered from. */
export type WorkspaceScope = Pick<StapleSession, "mode" | "ws" | "workspaces">;

/**
 * Is the page showing every workspace at once? Its own state, not "the first workspace":
 * only a hub has it, and there it is `ws === ""`. Anything that must act on ONE workspace
 * asks this first and, when it is true, asks the person which one (see
 * `lib/session-workspace.ts`) instead of reaching for `workspaces[0]`.
 */
export function isAllWorkspaces(scope: Pick<WorkspaceScope, "mode" | "ws">): boolean {
  return scope.mode === "hub" && scope.ws === "";
}

/**
 * Can a task be made from this page? Not on a page for every workspace with none it can open
 * (the first run, or a list whose every row is missing or cannot be opened): a task needs a
 * workspace to go in, so New task is not offered and C does nothing until one is added.
 */
export function canCreateTask(scope: Pick<WorkspaceScope, "mode" | "workspaces">): boolean {
  return scope.mode !== "hub" || scope.workspaces.length > 0;
}

/**
 * The one workspace the page is on, or `null` when it is on all of them.
 *
 * Single-workspace mode has exactly one workspace and it IS current — that is the only
 * case in which the first entry of the list is the answer. In a hub, the answer is the
 * selected slug or nothing; never the first registered workspace.
 */
export function currentWorkspace(scope: WorkspaceScope): WorkspaceRef | null {
  if (scope.mode !== "hub") return scope.workspaces[0] ?? null;
  if (scope.ws === "") return null;
  return scope.workspaces.find((workspace) => workspace.slug === scope.ws) ?? null;
}

/**
 * The workspace a request about THIS COMPUTER is sent through, where the server answers it
 * through a workspace (a config.json write from Settings, the cloud account's status, saved
 * copies of external work while searching): the page's workspace, else the first on the list.
 * The server refuses a request that names no workspace while it shows several, so this names
 * one. Never for a workspace's own data: that asks the person (`lib/session-workspace.ts`).
 */
export function computerRequestWorkspace(scope: WorkspaceScope): string | undefined {
  if (scope.mode !== "hub") return scope.ws || undefined;
  return scope.ws || scope.workspaces[0]?.slug || undefined;
}

/**
 * What the page calls the computer that serves it: "This computer" on that computer, and its
 * name on any other device (a phone on the tailnet reads "vpnode01 › Usage", not "This
 * computer", about a machine across the room). The server decides `remote` from the request.
 */
export function machineName(host: { name: string; remote: boolean } | null | undefined): string {
  return host?.remote && host.name ? host.name : "This computer";
}

/** What a header says the page is scoped to: the workspace's name, or "All workspaces". */
export function scopeName(scope: WorkspaceScope): string {
  if (isAllWorkspaces(scope)) return ALL_WORKSPACES_LABEL;
  return currentWorkspace(scope)?.slug ?? scope.ws;
}

/**
 * Where the app lands. Tasks is the product — the list is what you look at, and the
 * graph is where you go to answer a question about shape. Declared rather than written
 * as a literal in App.tsx so "what is the default view" has one answer.
 */
export const DEFAULT_VIEW: ViewName = VIEWS[0];

export interface Selection {
  workspace: string;
  ref: string;
  /**
   * The issue `ref` named when the detail first loaded it, pinned from then on. An
   * identifier can move while the pane is open — sync renumbers an issue another device
   * numbered alike, and the number then names that other issue — so everything that reads
   * or writes the open issue goes by this once it is known (`selectionTarget`).
   */
  id?: string;
}

/** What to fetch or act on for a selection: the issue it was pinned to, else its ref. */
export function selectionTarget(selection: Selection): string {
  return selection.id ?? selection.ref;
}

/** The selection pinned to the issue it loaded — unless the reader has moved on since. */
export function pinSelection(current: Selection | null, loaded: { workspace: string; ref: string; id: string }): Selection | null {
  if (!current || current.workspace !== loaded.workspace || current.ref !== loaded.ref || current.id !== undefined) return current;
  return { ...current, id: loaded.id };
}

export interface StapleSession {
  /** Effective workspace flag; absent and all-workspace scope default to off. */
  planningEnabled?: boolean;
  /** Per-workspace settings for actions that can target another workspace. */
  features?: Bootstrap["features"];
  /**
   * Every Labs experiment's effective value (`Bootstrap.labs`), refetched with the bootstrap on
   * `version`. Read through `lib/labs.ts`; absent reads every experiment as off.
   */
  labs?: Bootstrap["labs"];
  mode: UiMode;
  workspaces: WorkspaceRef[];
  /** The computer that serves the page, and whether this page is open on another device (`/api/bootstrap`). */
  host?: Bootstrap["host"];
  /** On a one-workspace page: where this computer's page for every workspace is, or null. */
  allWorkspaces?: Bootstrap["allWorkspaces"];
  /** On a page for every workspace: the digest of the list, which changes when a workspace joins or leaves it. */
  registryVersion?: string | null;

  view: ViewName;
  setView: (view: ViewName) => void;

  /**
   * Where the last navigation asked Analytics to open (`viewLanding`), or null. Set when the
   * Estimates view was asked for, cleared by any other navigation; the Analytics view reads it
   * when it opens and whenever it changes.
   */
  analyticsLanding?: AnalyticsLanding | null;

  /**
   * THE MILESTONE THE PAGE IS ON — R4c (STA-188), `?view=milestones&focus=<identifier>`.
   *
   * `focusMilestone` is one navigation primitive, exactly like `open` below: it switches to
   * the Milestones view AND records which milestone the reader asked for, so a row's
   * milestone marker can send somebody to the plan it names rather than to whichever
   * milestone happened to sort first. It is also how the view itself selects one, and with
   * null goes back to the list: the focus IS the selected milestone, so every change is a
   * history step (`isNavigation`) and Back and Forward walk the milestones opened.
   *
   * It lives here for the reason `view` does — the row that dispatches it, the header tabs
   * and the palette must all drive navigation without any one of them owning it. Cleared to
   * `null` on any other view switch, so a stale focus cannot outlive the trip.
   */
  milestoneFocus: string | null;
  focusMilestone: (ref: string | null) => void;
  /**
   * Show on map (unified workflow): Tasks › Graph with this ticket open and the canvas framed on
   * it (lib/map-reveal.ts). A history step, like `focusMilestone`. Absent outside `<App/>`.
   */
  showOnMap?: (workspace: string, ref: string) => void;

  /**
   * THE RUN THE AUTOPILOT PAGE IS ON — `?view=autopilot&run=<run id>`, null on the page
   * without one (and on every other view). `openRun` is the one way there, like
   * `focusMilestone`: it switches to Autopilot and records the run, or with null opens the
   * page itself. Every place that names a run navigates with it (the rail, a task's notice,
   * a milestone's goal, a stop notice, an Inbox row), so each is a history step and Back
   * returns from it; list to run and run to list are steps too.
   */
  run: string | null;
  openRun: (runId: string | null) => void;

  /**
   * A HORIZON, opened where the plan shows it: Plan's Horizons lens, landing on that horizon
   * (`?view=plan&plan-lens=horizons&focus=<identifier>`). It switches to the horizon's
   * workspace when the page is on another (hub only), writes the Horizons lens into that
   * workspace's plan memory so the page opens on it, and puts the horizon in `milestoneFocus`,
   * which on Plan names the horizon the lens lands on. A history step, like `focusMilestone`.
   * Planning is read for the horizon's own workspace: with it off there, a horizon is a
   * milestone and this opens it on Milestones instead. A row's horizon chip calls it.
   */
  openHorizon: (workspace: string, ref: string) => void;

  /**
   * The year in review: Analytics on its Wrapped lens, at `year` (the newest one when left out). A
   * history step, like any view switch. Absent outside `<App/>`.
   */
  openWrapped?: (year?: number) => void;

  /**
   * THE TRACKED PROJECTS, fetched once for the whole page — the rail lists them under
   * Tasks, the Project filter offers them, the create dialog and the detail panel pick
   * from them. Scoped like `issues`: one workspace, or every workspace in hub mode with
   * none chosen, each row labelled with its workspace so two projects with one name are
   * tellable apart. Refetched on the same 1.5s fingerprint as everything else.
   */
  projects: Resource<ProjectRow[]>;

  /**
   * The rail's project click, as one navigation primitive like `focusMilestone`: switch
   * to Tasks AND narrow it to this project. It writes the project filter into the TASKS
   * scope whichever view is on screen, because `setFilters` writes to the current scope
   * and a click from the graph would otherwise filter the graph and then leave it.
   */
  focusProject: (projectId: string) => void;
  /**
   * The rail's Tasks row: switch to Tasks AND drop its project narrowing, so Tasks means
   * every task in scope. Every other filter stays. Written into the Tasks scope for the
   * same reason as `focusProject`.
   */
  showAllTasks: () => void;

  /**
   * Open a saved filter (lib/saved-filters.ts): go to `view` with exactly these filters and
   * this search, in the workspace on screen. The filters are written into that view's scope
   * whichever view is on screen, as `focusProject` writes the Tasks scope, and the trip is a
   * history step when it changes the view, like any other view switch.
   */
  openAddress: (target: { view: ViewName; filters: FilterState }) => void;

  /**
   * TASKS OPENED FROM A FIGURE on another page (lib/figure-link.ts): the link to its tickets, or null.
   * While it is on, Tasks lists those tickets alone, `filters` start empty and `setFilters` changes
   * nothing a person keeps. Going anywhere ends it, and so does `closeFigure`, which shows the
   * person's own list. `openFigure` goes there in the workspace `ws` names ("" for all of them).
   */
  figure?: string | null;
  openFigure?: (link: string, ws: string) => void;
  closeFigure?: () => void;

  /**
   * "" means every workspace, and is only reachable in hub mode. It is its OWN state:
   * read it through `isAllWorkspaces` / `currentWorkspace` / `scopeName` above, never by
   * falling back to `workspaces[0]`.
   */
  ws: string;
  setWs: (ws: string) => void;

  /**
   * Every issue in scope, UNFILTERED, fetched once for the whole page — V4 (STA-89).
   *
   * It lives here rather than inside each view because three surfaces need the same
   * list and they must agree about it: the tree renders it, the graph uses it to decide
   * which nodes survive the filter, and the filter menu derives its assignee and label
   * options from it. Three independent fetches on a 1.5s poll would be three chances for
   * the menu to offer a filter the list has never heard of.
   *
   * The FILTERED list is nowhere on the session on purpose. It is `applyFilters(rows,
   * filters)` — one pure call at one wiring point per view — and caching it here would
   * be a second source of truth for something that is already cheap to derive.
   */
  issues: Resource<IssueRow[]>;

  /**
   * What the page is filtered by, everywhere. Autosaved to localStorage by App.tsx on
   * every change; see lib/filters.ts for the shape and why `showDone` is on it.
   */
  filters: FilterState;
  setFilters: (next: FilterState) => void;

  /**
   * THE SERVED FACTS THE FILTER NEEDS BEYOND THE ROWS — R4b (STA-187).
   *
   * Milestone membership comes from `/api/milestones`, and a row's epic is a property of the
   * whole list rather than of the row. Both live here for the reason `issues` does: the menu,
   * the chip strip and the view must agree about them, and three surfaces deriving them
   * separately would be three chances for the menu to offer a milestone the list has never
   * heard of. Built by App with `buildFilterContext`; see lib/filter-dimensions.ts.
   */
  filterContext: FilterContext;

  /**
   * The assignee filter as a single string — a DERIVED view over `filters.dims.assignee`,
   * kept because the command palette speaks in these terms ("Filter by assignee…", "Clear
   * the assignee filter") and there is no reason for it to learn about dimensions. Reading
   * gives the first selected assignee or ""; writing replaces the whole dimension.
   */
  assignee: string;
  setAssignee: (assignee: string) => void;

  /**
   * How the list is ARRANGED — R1 (STA-100). Flat is the default; see lib/view-prefs.ts for
   * why this is not a field on the filter envelope.
   *
   * It sits on the session rather than inside the tree because the palette will want to
   * offer "Group by status" as a command, and because App owns the autosave for every
   * persisted preference in one place.
   */
  groupBy: GroupBy;
  setGroupBy: (next: GroupBy) => void;

  /**
   * WHAT ORDER THE LIST IS IN — R4a (STA-186). See lib/sort-modes.ts for the registry.
   *
   * Beside `groupBy` and not on it: arrangement and order are two questions, and a reader
   * who has grouped by epic has not asked for the rows inside those epics to be re-ordered.
   * Unlike `groupBy` this is stored per WORKSPACE and per VIEW — the argument is in
   * lib/view-prefs.ts — so App resolves the scope and this field is the answer for the scope
   * currently on screen. Setting it writes to that scope and no other.
   */
  sort: SortPref;
  setSort: (next: SortPref) => void;

  /**
   * THE VISIBLE ORDERED LIST — the contract R6 (STA-106) navigates by.
   *
   * Every task the user can currently see, in the order they see it: post-filter,
   * post-group, flattened. Group HEADERS are not in it (they are not tasks). Rows inside a
   * collapsed group or under a collapsed parent are not in it either — they are not
   * visible, and a "next" that lands on a row you cannot see is the bug the arrows exist to
   * avoid. `[]` when the active view has no list, so a consumer disables rather than guesses.
   *
   * PUBLISHED BY THE VIEW, HELD HERE. The alternative — deriving it in App — would need the
   * tree's collapse and expansion state, which lives in views/tree/expansion.ts; hoisting a
   * view's private UI state into the page's global state to serve a consumer in the drawer
   * is the wrong trade. App holds it behind an identity guard, so an unchanged order on the
   * 1.5s poll does not re-render everything that reads it.
   */
  visibleOrder: readonly Selection[];
  publishVisibleOrder: (order: readonly Selection[]) => void;

  selection: Selection | null;
  /** The single navigation primitive: open an issue in the detail drawer. */
  open: (workspace: string, ref: string) => void;
  /** Pin the open selection to the issue its ref loaded as (`pinSelection`). */
  pin: (workspace: string, ref: string, id: string) => void;
  close: () => void;

  /** Ticks on every fingerprint change; every view refetches on it. */
  version: number;
  /** App waits for the post-write reads. Standalone hosts may still refresh synchronously. */
  refresh: () => Promise<void> | void;
}

/**
 * Every menu's way to a view: the rail, the phone's tab bar, the palette's "Go to". Tasks
 * from a menu means every task in scope, so it leaves a project the list was narrowed to
 * (`showAllTasks`); every other view is switched to as it is. While the unified workflow is
 * on, a project is a filter of Tasks like any other (the rail lists none), so Tasks keeps it.
 */
export function navigateTo(session: Pick<StapleSession, "setView" | "showAllTasks"> & Partial<Pick<StapleSession, "labs" | "view" | "close">>, view: ViewName): void {
  // A record page open over the very page asked for (unified workflow): going there is leaving the record.
  if (unifiedWorkflowOn(session.labs) && session.view === view && recordPageState() !== null) session.close?.();
  if (view === "tree" && !unifiedWorkflowOn(session.labs)) session.showAllTasks();
  else session.setView(view);
}

export const SessionContext = createContext<StapleSession | null>(null);

/**
 * The session when there is one: null outside `<App/>`. For a component that is also rendered on
 * its own (a detail tab under `react-dom/server` in a test) and only needs the session to
 * navigate or to follow the refresh fingerprint.
 */
export function useOptionalSession(): StapleSession | null {
  return useContext(SessionContext);
}

export function useSession(): StapleSession {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession() outside <App/>");
  return session;
}

/**
 * THE SESSION WITHOUT ITS FAST-MOVING HALF: everything but the filters on screen, what they
 * resolve against, the selection and the visible order. Those change on every keystroke of
 * a search and every open or close of the drawer; the rest changes when the page goes
 * somewhere or the data moves. The shell, the rail and the tab bar read only this half, so
 * typing into the list re-renders the list and not the chrome around it.
 */
export type SessionNav = Omit<
  StapleSession,
  "filters" | "filterContext" | "assignee" | "setAssignee" | "selection" | "visibleOrder"
>;

const NO_NAV_PROVIDER = Symbol("no session nav provider");

/** Provided by `<App/>` beside `SessionContext`. */
export const SessionNavContext = createContext<SessionNav | null | typeof NO_NAV_PROVIDER>(NO_NAV_PROVIDER);

/**
 * `useSession()` for a component that needs only `SessionNav`. Under a bare `SessionContext`
 * (a test, a component rendered on its own) it answers from the full session.
 */
export function useSessionNav(): SessionNav {
  const nav = useContext(SessionNavContext);
  if (nav === NO_NAV_PROVIDER) {
    const session = use(SessionContext);
    if (!session) throw new Error("useSessionNav() outside <App/>");
    return session;
  }
  if (!nav) throw new Error("useSessionNav() outside <App/>");
  return nav;
}
