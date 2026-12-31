import { RelateMount } from "@/components/relate/RelateMount";
import { FlowModalMount } from "@/components/flows/FlowModalMount";
import { SourceReviewMount } from "@/components/review/SourceReviewMount";
import { browserStorage, loadPlanMemory, savePlanMemory, withPlanLens } from "./views/plan/plan-memory";
/**
 * The root: bootstrap, session state, and the mount points that sit above the shell.
 *
 * The auth story lives here and nowhere else. lib/api.ts turns 401/403 into AuthError,
 * every hook hands those up untouched, and this component is the only thing that reacts
 * to one — by swapping the entire page for the token screen. A view never has to think
 * about auth, and there is exactly one place where "the token went bad" is handled.
 *
 * ── What V2 (STA-87) changed ─────────────────────────────────────────────────────────
 *
 * The split layout is gone. This used to switch between `grid-cols-1` and
 * `grid-cols-[minmax(0,1fr)_minmax(22rem,30rem)]` depending on whether an issue was
 * selected, which meant opening a task RESIZED the list underneath it — every row
 * reflowed, and whatever you were reading moved. V3 (STA-88) makes the detail an overlay
 * drawer portalled to the body, so the content area is now unconditionally full width and
 * `IssueDetailMount` is a third sibling alongside the palette and the create dialog. It
 * takes no props and reads `session.selection` itself; the keying that used to live here
 * moved inside it.
 *
 * The view is also no longer wrapped in a scroll container. `AppShell`'s `<main>` is a
 * plain sized box and each view owns its own scrolling, because the two things V5 and the
 * graph need — sticky group headers and a canvas that fills its parent — are both
 * properties of the scroll container, and a shell that owns it owns those decisions too.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType } from "react";
import { AppShell } from "@/components/AppShell";
import { CommandPaletteMount } from "@/components/CommandPaletteMount";
import { LinkExternalMount } from "@/integrations/LinkExternalMount";
import { MountBoundary } from "@/components/MountBoundary";
import { GatedView } from "@/components/labs/GatedView";
import { PageDialogMount } from "@/views/pages/PageDialogMount";
import { CreateIssueMount } from "@/components/CreateIssueMount";
import { TokenGate } from "@/components/TokenGate";
import { IssueDetailMount } from "@/detail/IssueDetailMount";
import { SettingsMount } from "@/settings/SettingsMount";
import { LinkJoinMount, joinLinkFromSearch } from "@/components/join/LinkJoinMount";
import { ProjectDialogMount } from "@/components/projects/ProjectDialogMount";
import { UpdateMount } from "@/components/update/UpdateMount";
import { WorkspaceDialogMount } from "@/components/workspaces/WorkspaceDialogMount";
import { announceWorkspaceLeftScreen, onOpenWorkspacesPage } from "@/lib/shell-events";
import {
  AuthError,
  getBootstrap,
  getIssue,
  getIssues,
  getMilestone,
  getMilestones,
  getProjects,
  getAttention,
  getFlowsWaiting,
  getStartedFeatures,
  getQueueSummary,
  getRuns,
  hasToken,
  searchIssues,
} from "@/lib/api";
import { buildRunsState, EMPTY_RUNS_MARKS, reconcileRunsMarks, RunsContext, RunsMarksContext, type RunsMarks } from "@/lib/runs";
import { reconcileIssueRows } from "@/lib/reconcile-issues";
import { AttentionContext, forViewer } from "@/lib/attention";
import { personActor, subscribePersonName } from "@/detail/parts/person";
import { triageInbox } from "@/lib/inbox-triage";
import { inboxReminders } from "@/lib/inbox-snooze";
import { NOTHING_OPEN, readFlowsPlace, setFlowsPlace } from "@/lib/flows-place";
import { leaving } from "@/lib/leave-guard";
import { finishPagesNavigation, readPagesPlace, setPagesPlace } from "@/lib/pages-place";
import { NO_QUEUE_STATUS, queueStatus } from "@/lib/nav-status";
import { navigationStore, useNavigation } from "@/lib/navigation-store";
import { QueueStatusContext } from "@/lib/queue-status";
import { FlowsWaitingContext, waitingInScope, type FlowsWaiting } from "@/lib/flows-waiting";
import { AttentionNotifier } from "@/components/attention/AttentionNotifier";
import { reconcileInboxCleared } from "@/lib/inbox-cleared-store";
import { reconcileInboxSeen } from "@/lib/inbox-seen-store";
import { buildFilterContext, type MilestoneFacts, type ProjectFacts } from "@/lib/filter-dimensions";
import {
  emptyFilters,
  loadFilters,
  retainDimensionValues,
  saveFilters,
  withDimension,
  withShowDone,
  type FilterState,
} from "@/lib/filters";
import { readMilestoneList } from "@/lib/milestone-list";
import { asksForGraphLens, filterScopeView, isTasksLensSwitch } from "@/lib/unified-views";
import { forgetCheckedRows } from "@/lib/tasks-lens-memory";
import { railFeatures, StartedFeaturesContext } from "@/lib/started-features";
import { unifiedWorkflowOn } from "@/lib/unified-workflow";
import { askRecordPage, forgetRecordPage, hasRecordPage, leaveRecordPage, notePageKey, recordBehindDrawer, recordPageState, takePageKey, withRecordPage, withRecordPageState } from "@/lib/record-page";
import { requestMapReveal } from "@/lib/map-reveal";
import { DESK_QUERY } from "@/lib/use-media";
import { floatingSurfaceIsOpen, isTyping } from "@/lib/keyboard";
import { createGoChord } from "@/lib/go-keys";
import { projectsForWorkspace } from "@/lib/projects";
import {
  DEFAULT_VIEW,
  SessionContext,
  SessionNavContext,
  pinSelection,
  viewLanding,
  viewOffered,
  type AnalyticsLanding,
  type Selection,
  type SessionNav,
  type StapleSession,
  type ViewName,
} from "@/lib/session";
import {
  afterWorkspaceSwitch,
  isNavigation,
  readShellUrl,
  withShellState,
  type ShellUrlState,
} from "@/lib/session-url";
import {
  addFolderFromSearch,
  loadLastWorkspace,
  loadRememberedWorkspace,
  rememberLastWorkspace,
  rememberWorkspace,
  resolveStartupWorkspace,
  startupView,
} from "@/lib/session-workspace";
import { linkWorkspace, withIssue } from "@/lib/issue-url";
import {
  afterHistorySettles,
  leaveOverlays,
  pushOverlayEntry,
  pushPage,
  replaceUrl,
  traversalKind,
  watchTraversals,
  whenHistoryIsFree,
} from "@/lib/back-to-close";
import { useWorkspaceSettings } from "@/lib/settings";
import type { SortPref } from "@/lib/sort-modes";
import type { MilestoneListRow, MilestoneView, ProjectRow } from "@/lib/types";
import {
  filtersForScope,
  effectiveGroupBy,
  loadViewPrefs,
  pruneFilterScopes,
  saveViewPrefs,
  sortForScope,
  sortScopeKey,
  withFiltersForScope,
  withScopeProjects,
  withSortForScope,
  type GroupBy,
  type ViewPrefs,
} from "@/lib/view-prefs";
import { RefreshContext, useDataVersion, useResource } from "@/lib/useStaple";
import { useDeferredWrite } from "@/lib/deferred-write";
import { lazyNamed, registerViewPreloaders } from "@/lib/lazy";
import { TreeView } from "@/views/TreeView";
import { LoadingState, ProblemState } from "@/components/plain/States";

/**
 * The only place a view name becomes a component. One entry per member of `VIEWS`, and
 * the type makes that exhaustive — deleting a view from the tuple breaks this line until
 * its entry goes too, which is how the inbox and the board left without leaving a
 * dangling route behind them.
 */
type ViewComponent = ComponentType<{ onAuthError: (error: AuthError) => void }>;

/*
 * Tasks is the page most visits open on, so it is in the first bundle; every other view loads
 * with its own chunk the first time it is shown (the graph brings React Flow and its layout,
 * Analytics and Usage their charts).
 */
const opening = <LoadingState label="Opening this view" />;
const GraphViewChunk = lazyNamed(() => import("@/views/GraphView"), "GraphView", opening);
const MilestonesViewChunk = lazyNamed(() => import("@/views/milestones/MilestonesView"), "MilestonesView", opening);
const PlanViewChunk = lazyNamed(() => import("@/views/plan/PlanView"), "PlanView", opening);
const QueueViewChunk = lazyNamed(() => import("@/views/queue/QueueView"), "QueueView", opening);
const AttentionViewChunk = lazyNamed(() => import("@/views/attention/AttentionView"), "AttentionView", opening);
const AutopilotViewChunk = lazyNamed(() => import("@/views/autopilot/AutopilotView"), "AutopilotView", opening);
const AnalyticsViewChunk = lazyNamed(() => import("@/views/analytics/AnalyticsView"), "AnalyticsView", opening);
const PagesViewChunk = lazyNamed(() => import("@/views/pages/PagesView"), "PagesView", opening);
const FlowsViewChunk = lazyNamed(() => import("@/views/flows/FlowsView"), "FlowsView", opening);
const BudgetViewChunk = lazyNamed(() => import("@/views/budget/BudgetView"), "BudgetView", opening);
const WorkspacesViewChunk = lazyNamed(() => import("@/components/workspaces/WorkspacesView"), "WorkspacesView", opening);

const GraphView = GraphViewChunk.Component;
const MilestonesView = MilestonesViewChunk.Component;
const PlanView = PlanViewChunk.Component;
const QueueView = QueueViewChunk.Component;
const AttentionView = AttentionViewChunk.Component;
const AutopilotView = AutopilotViewChunk.Component;
const AnalyticsView = AnalyticsViewChunk.Component;
const PagesView = PagesViewChunk.Component;
const FlowsView = FlowsViewChunk.Component;
const BudgetView = BudgetViewChunk.Component;
const WorkspacesView = WorkspacesViewChunk.Component;

/** Each lazy view's download, so a page that opens on one fetches it alongside its first data. */
const VIEW_CHUNKS: Partial<Record<ViewName, () => Promise<unknown>>> = {
  graph: GraphViewChunk.preload,
  milestones: MilestonesViewChunk.preload,
  plan: PlanViewChunk.preload,
  queue: QueueViewChunk.preload,
  attention: AttentionViewChunk.preload,
  autopilot: AutopilotViewChunk.preload,
  analytics: AnalyticsViewChunk.preload,
  calibration: AnalyticsViewChunk.preload,
  pages: PagesViewChunk.preload,
  flows: FlowsViewChunk.preload,
  budget: BudgetViewChunk.preload,
  workspaces: WorkspacesViewChunk.preload,
};
registerViewPreloaders(VIEW_CHUNKS);

const VIEW_COMPONENTS: Record<ViewName, ViewComponent> = {
  tree: TreeView,
  graph: GraphView,
  milestones: MilestonesView,
  plan: PlanView,
  queue: QueueView,
  attention: AttentionView,
  autopilot: AutopilotView,
  analytics: AnalyticsView,
  // Never on screen: Estimates is a lens of Analytics, and `viewLanding` sends this id there.
  calibration: AnalyticsView,
  pages: PagesView,
  flows: FlowsView,
  budget: BudgetView,
  workspaces: WorkspacesView,
};

/** The answers to a read with nothing to ask: constants, so a poll re-answering them is no change. */
const NO_SEARCH = { q: "", ids: [] as string[] };
const NOTHING_WAITING: FlowsWaiting = { workspaces: [] };
const NO_MILESTONE_MEMBERS: MilestoneView[] = [];

/** The figure an address opens Tasks on, with the address's filters over its tickets (lib/figure-link.ts). */
const figureOf = (url: ShellUrlState | null): { link: string; filters: FilterState } | null => (url?.figure ? { link: url.figure, filters: url.filters } : null);

/**
 * Same list, same order? Compared by value so a rebuilt-but-identical order keeps its old
 * array identity and every `useMemo`/`useEffect` downstream stays asleep.
 */
function sameOrder(a: readonly Selection[], b: readonly Selection[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((entry, i) => entry.ref === b[i]!.ref && entry.workspace === b[i]!.workspace);
}

export function App() {
  // Set once, by the first AuthError anything throws. Non-null means: stop rendering
  // the app, the credential we hold cannot work.
  const [authFailure, setAuthFailure] = useState<string | null>(hasToken() ? null : "");
  const onAuthError = useCallback((error: AuthError) => setAuthFailure(error.message), []);

  // Write handlers catch errors to render them as refusals, which would swallow an
  // AuthError before it reached this component — api.ts broadcasts them for that case.
  useEffect(() => {
    const onBroadcast = (event: Event) =>
      onAuthError((event as CustomEvent<AuthError>).detail);
    window.addEventListener("staple:auth-error", onBroadcast);
    return () => window.removeEventListener("staple:auth-error", onBroadcast);
  }, [onAuthError]);

  /**
   * THE ADDRESS, read once before the first render — lib/session-url.ts. When it describes a
   * page (it carries `view`), the workspace, the view, the milestone focus and that scope's
   * filters all start from it; a bare address starts from what this browser remembered.
   */
  const [{ initialUrl, initialLanding }] = useState<{ initialUrl: ShellUrlState | null; initialLanding: AnalyticsLanding | null }>(() => {
    const url = typeof window === "undefined" ? null : readShellUrl(window.location.search);
    if (!url) return { initialUrl: null, initialLanding: null };
    // The old Estimates address opens Analytics on its Estimates lens (lib/session.ts).
    const landing = viewLanding(url.view, url.ws, 1);
    return { initialUrl: { ...url, view: landing.view }, initialLanding: landing.analytics };
  });
  /**
   * `?view=tasks&lens=graph`, the Graph lens of Tasks: the page opens on the graph once the
   * bootstrap says the unified workflow is on (below), and on Tasks, as it always did, when it is off.
   */
  const [graphLensAsked, setGraphLensAsked] = useState(
    () => typeof window !== "undefined" && initialUrl?.view === "tree" && asksForGraphLens(window.location.search),
  );
  const [view, showView] = useState<ViewName>(() => {
    const first = initialUrl?.view ?? DEFAULT_VIEW;
    void VIEW_CHUNKS[first]?.().catch(() => {});
    return first;
  });
  const [analyticsLanding, setAnalyticsLanding] = useState<AnalyticsLanding | null>(initialLanding);
  const landingSeq = useRef(1);
  /**
   * R4c (STA-188). Which milestone the page was pointed at, and by what. Beside `view`
   * because it is the second half of one navigation act; see lib/session.ts.
   */
  const [milestoneFocus, setMilestoneFocus] = useState<string | null>(initialUrl?.focus ?? null);
  /** The run the Autopilot page is on (`?view=autopilot&run=`): the other half of `openRun`. */
  const [run, setRun] = useState<string | null>(initialUrl?.run ?? null);
  /**
   * TASKS OPENED FROM A FIGURE (lib/figure-link.ts): the link to its tickets, and the filters chosen
   * over them. Held apart from the filters a person keeps per workspace and view, so opening a figure
   * changes none of theirs, and it ends with the trip: going anywhere drops it.
   */
  const [figure, setFigure] = useState<{ link: string; filters: FilterState } | null>(() => figureOf(initialUrl));
  // Any explicit `ws` in the address (a short ticket link `?ws=staple&issue=STA-12` or a
  // bare `?ws=staple`) still lands on that workspace instead of the startup default.
  const [initialExplicitWs] = useState(() => {
    if (typeof window === "undefined") return "";
    return linkWorkspace(window.location.search) || new URLSearchParams(window.location.search).get("ws")?.trim() || "";
  });
  const [ws, setWsState] = useState(() => initialUrl?.ws ?? initialExplicitWs);
  /**
   * THE WAY TO ANOTHER PAGE, whoever asks. Work nobody saved holds it (lib/leave-guard.ts), so every trip
   * below is asked about once, whatever else it changes. `showView` and `setWsState` are only for what is no
   * trip of a person's: Back, an address that is corrected, and a workspace that is gone.
   */
  const setView = useCallback((next: ViewName) => leaving(() => showView(next)), []);
  /** `?add=<folder>` (bare `staple` outside a Git checkout): Workspaces, with Add workspace open on it. */
  const [initialAddFolder] = useState(() => (typeof window === "undefined" ? null : addFolderFromSearch(window.location.search)));
  /**
   * When the address names neither a page (`view`) nor a workspace (`ws`), the opening
   * workspace is decided by `machine.startupWorkspace` once `/api/bootstrap` reports the hub's
   * mode, workspaces and preference. Holding the first paint and initial URL write until then
   * avoids both a flash of All workspaces and a bogus Back entry.
   */
  const [startupResolved, setStartupResolved] = useState(() => initialUrl !== null || initialExplicitWs !== "");
  const [selection, setSelection] = useState<Selection | null>(null);
  /** The open ticket as the address effect reads it (a Tasks lens switch keeps it). */
  const selectionNow = useRef<Selection | null>(null);
  selectionNow.current = selection;

  /**
   * The filter state — V4 (STA-89), SCOPED PER WORKSPACE AND VIEW by R4b (STA-187).
   *
   * Both halves are seeded from localStorage during the FIRST render, not in an effect: an
   * effect would paint one frame of the unfiltered list before correcting itself, and the
   * frame it would paint is the one containing all the done tasks V4 exists to hide.
   *
   * `legacyFilters` is the MIGRATION, read once and never written back into: it is the old
   * global `staple:filters:v1` state, and it answers for every scope the user has not
   * filtered in yet, so nobody opens this build to a filter set they never chose. See
   * `filtersForScope` in lib/view-prefs.ts.
   */
  const [legacyFilters, setLegacyFilters] = useState<FilterState>(() => loadFilters(browserStorage() as Storage));
  const [filterPrefs, setFilterPrefs] = useState<Record<string, FilterState>>(() => {
    const stored = loadViewPrefs(browserStorage() as Storage).filters;
    // An address that describes a page decides that page's filters, whatever was stored.
    if (!initialUrl || figureOf(initialUrl)) return stored;
    return withFiltersForScope(stored, sortScopeKey(initialUrl.ws, initialUrl.view), initialUrl.filters);
  });

  /**
   * How the list is arranged — R1 (STA-100). Seeded during the FIRST render for the same
   * reason the filters are: an effect would paint one frame of the wrong layout and then
   * correct itself, and a list that re-arranges itself 16ms after it appears reads as a bug.
   */
  const [groupBy, setGroupBy] = useState<GroupBy>(() => loadViewPrefs(browserStorage() as Storage).groupBy);

  /**
   * The sort preference for every scope the user has ever set one in — R4a (STA-186).
   *
   * The WHOLE map is held rather than the one value on screen, because the scope changes
   * under it: switching workspace or view must produce that scope's sort immediately, and a
   * single `sort` state would have to re-read storage on every switch to do it. Seeded during
   * the first render for the same reason `groupBy` is — an effect would paint one frame of
   * the wrong order and then correct itself.
   */
  const [sortPrefs, setSortPrefs] = useState<Record<string, SortPref>>(
    () => loadViewPrefs(browserStorage() as Storage).sort,
  );

  /**
   * ONE autosave for the whole envelope, because it is one key. Two effects writing
   * `staple:view:v1` would race on the render where both changed, and the loser would
   * overwrite the winner with the value it had captured.
   */
  // Deferred (lib/deferred-write.ts): typing into search changes this on every keystroke.
  const deferViewPrefs = useDeferredWrite(250);
  useEffect(() => {
    const prefs: ViewPrefs = { groupBy, sort: sortPrefs, filters: filterPrefs };
    deferViewPrefs(() => saveViewPrefs(browserStorage() as Storage, prefs));
  }, [groupBy, sortPrefs, filterPrefs, deferViewPrefs]);

  /**
   * WHICH SORT AND WHICH FILTER ARE ON SCREEN — the workspace and the view, resolved to one
   * preference each. An unset sort scope is `DEFAULT_SORT`, never the neighbouring scope's
   * choice; an unset FILTER scope is the legacy global state above. See view-prefs.ts.
   */
  const viewScope = sortScopeKey(ws, view);
  const sort = sortForScope(sortPrefs, viewScope);
  const setSort = useCallback(
    (next: SortPref) => setSortPrefs((current) => withSortForScope(current, viewScope, next)),
    [viewScope],
  );

  /**
   * The visible ordered list — published by whichever view is on screen, held here.
   *
   * The identity guard is the whole reason this is a callback and not a plain setter. The
   * fingerprint poll rebuilds the row list every 1.5s; nine times out of ten it produces the
   * SAME order, and handing a fresh array to every consumer each time would re-render the
   * detail drawer twice a second for no change at all.
   */
  const [visibleOrder, setVisibleOrder] = useState<readonly Selection[]>([]);
  const publishVisibleOrder = useCallback((next: readonly Selection[]) => {
    setVisibleOrder((prev) => (sameOrder(prev, next) ? prev : next));
  }, []);

  const { version, clock, bump, baseline, track } = useDataVersion(onAuthError);
  // The poll's baseline first, so a Labs flag (or anything else) changed after this read is seen by the next poll.
  const bootstrap = useResource(
    async (signal) => {
      await baseline(signal);
      const mark = navigationStore.readMark();
      const read = await getBootstrap(signal);
      // Before the page draws with this answer, so it never draws in another order first.
      navigationStore.heard(read.navigation, mark);
      return read;
    },
    [version],
    onAuthError,
    undefined,
    false,
    { stable: true },
  );
  const navigation = useNavigation().value;
  // The one workspace whose plan the page shows: the chosen one, or the only one there is; "" on several.
  const planWorkspace = ws || (bootstrap.data?.workspaces.length === 1 || bootstrap.data?.mode === "workspace" ? bootstrap.data?.workspaces[0]?.slug : "") || "";
  const planningEnabled = bootstrap.data?.features?.[planWorkspace]?.planning === true;
  // The unified workflow (a computer experiment, read once per bootstrap).
  const unified = unifiedWorkflowOn(bootstrap.data?.labs);

  /**
   * Whose filters are on screen. While the unified workflow is on, Tasks' Graph lens shares Tasks'
   * filters: they are the page's, not the lens's, so List and Graph show one set and change it
   * together. Off, the graph keeps its own, as it always did.
   */
  const filterScope = sortScopeKey(ws, filterScopeView(view, unified));
  const overFigure = figure !== null && view === "tree";
  const filters = overFigure ? figure.filters : filtersForScope(filterPrefs, filterScope, legacyFilters);
  const setFilters = useCallback(
    (next: FilterState) => {
      if (overFigure) setFigure((current) => current && { ...current, filters: next });
      else setFilterPrefs((current) => withFiltersForScope(current, filterScope, next));
    },
    [filterScope, overFigure],
  );
  useEffect(() => {
    if (view !== "tree") setFigure(null);
  }, [view]);

  /**
   * The old key stays written, with the set that is on screen. It costs one synchronous
   * write per change and it is what makes this migration reversible: a build that predates
   * R4b, or a tab still running one, reads the filter the user last used rather than the one
   * they had before the upgrade.
   */
  const deferFilters = useDeferredWrite(250);
  useEffect(() => {
    if (!startupResolved) return;
    deferFilters(() => saveFilters(browserStorage() as Storage, filters));
  }, [startupResolved, filters, deferFilters]);


  /**
   * The page's one issue fetch. Scoped by workspace only — every other dimension is
   * applied client-side by `applyFilters`, because the filter menu has to offer the
   * assignees and labels of the WHOLE page, and a server that had already filtered them
   * out could not tell it what they were.
   *
   * `/api/issues` returns resolved work too (`includeResolved: true`), which is what makes
   * "hide done by default, show it on opt-in" a client-side decision rather than a refetch.
   */
  const loadIssues = useCallback((signal?: AbortSignal) => getIssues({ ws, view: "list" }, signal), [ws]);
  const issuesRaw = useResource(loadIssues, [ws, version], onAuthError, ws, !startupResolved, {
    reconcile: reconcileIssueRows,
  });
  const issuesFetchedAt = useRef<{ data: typeof issuesRaw.data; at: number }>({ data: undefined, at: 0 });
  if (issuesFetchedAt.current.data !== issuesRaw.data) {
    issuesFetchedAt.current = { data: issuesRaw.data, at: Date.now() };
  }
  const tickedIssuesData = useMemo(() => {
    const rows = issuesRaw.data;
    if (!rows || clock === null) return rows;
    const elapsed = Math.max(0, Math.floor((Date.now() - issuesFetchedAt.current.at) / 1000));
    if (elapsed === 0) return rows;
    let changed = false;
    const next = rows.map((row) => {
      if (!row.claim) return row;
      changed = true;
      return {
        ...row,
        claim: {
          ...row.claim,
          heldSeconds: row.claim.heldSeconds + elapsed,
          idleSeconds: row.claim.idleSeconds + elapsed,
        },
      };
    });
    return changed ? next : rows;
  }, [issuesRaw.data, clock]);
  const issues = useMemo(
    () => (tickedIssuesData === issuesRaw.data ? issuesRaw : { ...issuesRaw, data: tickedIssuesData }),
    [issuesRaw, tickedIssuesData],
  );

  /**
   * The toolbar text, asked of the store too (`/api/search`, the match `staple ls -q`
   * uses), because a plan, worklog, comment or criterion is not on the rows above. The
   * answer carries the text it answered, so `applyFilters` ignores one that went stale.
   */
  const [searchText, setSearchText] = useState(() => (startupResolved ? filters.text.trim() : ""));
  useEffect(() => {
    if (!startupResolved) return;
    // Ask once the typing pauses, not per keystroke; the local match narrows meanwhile.
    const timer = window.setTimeout(() => setSearchText(filters.text.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [startupResolved, filters.text]);
  const loadSearch = useCallback(
    (signal?: AbortSignal) => (searchText ? searchIssues({ ws, q: searchText }, signal) : Promise.resolve(NO_SEARCH)),
    [ws, searchText],
  );
  const search = useResource(loadSearch, [ws, searchText, version], onAuthError, undefined, !startupResolved);
  const textMatches = useMemo(
    () => (search.data ? { q: search.data.q, ids: new Set(search.data.ids) } : null),
    [search.data],
  );

  /**
   * THE WORKSPACE VOCABULARY — O7b (STA-141). Fetched HERE, once, for the whole page.
   *
   * It has to be at the root and it took a browser to prove it. While this hook lived
   * only inside the settings dialog, nothing fetched `/api/settings` until somebody
   * opened the dialog — so a workspace with a custom status painted every row of it with
   * the SEED's fallback category, which is `unstarted`. A status called `pairing` in the
   * `active` category rendered as a dashed backlog ring, and the label looked right only
   * because `statusLabel` title-cases an id it does not recognise. Every unit test passed;
   * the page was wrong.
   *
   * The result is deliberately not put on the session. `lib/settings.ts` holds it in a
   * module snapshot precisely so that pure modules — `views/tree/tree-model.ts`,
   * `lib/filters.ts`, a `StatusIcon` three components deep — can ask without a hook and
   * without prop drilling. What this call buys is (a) the fetch, and (b) a re-render of
   * the whole tree when the answer changes, which is why `settings.settings` is a
   * dependency of the session memo below.
   *
   * `version` re-runs it on the fingerprint poll, so a vocabulary changed by an agent
   * through MCP or by a shell through the CLI reaches an open page within 1.5s.
   */
  /**
   * All workspaces paints every workspace's rows, so it gets every workspace's vocabulary —
   * their union, with the first workspace in hub order deciding a shared id's label and
   * category (`mergeWorkspaceVocabularies`) — rather than the first workspace's alone.
   */
  const vocabularyOfAll = useMemo(
    () =>
      bootstrap.data?.mode === "hub" && ws === "" ? bootstrap.data.workspaces.map((entry) => entry.slug) : undefined,
    [bootstrap.data, ws],
  );
  // Nothing is asked before the workspace list is known (see `wait`): never a per-workspace
  // read for a workspace nobody chose.
  const settings = useWorkspaceSettings({
    ws: ws || undefined,
    all: vocabularyOfAll,
    version,
    onAuthError,
    wait: bootstrap.data === undefined || !startupResolved,
  });

  /**
   * THE MILESTONES, FOR THE FILTER — R4b (STA-187).
   *
   * Two reads, and the split is the whole cost argument. `/api/milestones` is ONE request per
   * poll — the same bargain `/api/settings` above already makes — and it is what the menu
   * needs to offer a milestone at all: its identifier, its title, and how many members it
   * has. It carries no members, by design.
   *
   * Membership itself is fetched only for the milestones the user has actually SELECTED,
   * which is almost always one and never the whole list. Filtering by membership without it
   * is impossible; fetching every milestone's members on every poll to answer a question
   * nobody asked would be the same mistake `/api/inbox` is deliberately not making one file
   * over in TreeView.tsx.
   *
   * `all` follows the done toggle, so a finished milestone appears in the menu exactly when
   * finished work is on the page — the same default, asked once.
   */
  const showDone = filters.showDone;
  /** All workspaces asks every workspace: `readMilestoneList` in lib/milestone-list.ts. */
  const booted = bootstrap.data !== undefined && startupResolved;
  const allWorkspaces = bootstrap.data?.mode === "hub" && ws === "";
  const workspaceSlugs = (bootstrap.data?.workspaces ?? []).map((entry) => entry.slug).join(",");
  const loadMilestoneList = useCallback(
    (signal?: AbortSignal) =>
      readMilestoneList(
        { booted, allWorkspaces, ws, workspaces: workspaceSlugs ? workspaceSlugs.split(",") : [], showDone },
        getMilestones,
        getMilestones,
        signal,
      ),
    [ws, showDone, booted, allWorkspaces, workspaceSlugs],
  );
  const milestoneList = useResource<{ row: MilestoneListRow; ws: string }[]>(
    loadMilestoneList,
    [ws, showDone, booted, allWorkspaces, workspaceSlugs, version],
    onAuthError,
    undefined,
    false,
    { stable: true },
  );

  const selectedMilestones = (filters.dims.milestone ?? []).join(",");
  const hubPage = bootstrap.data?.mode === "hub";
  /** Which workspace each listed milestone lives in, so a selected one is read from there. */
  const milestoneHomes = useMemo(
    () => (milestoneList.data ?? []).map((entry) => `${entry.row.milestone.identifier}=${entry.ws}`).join(","),
    [milestoneList.data],
  );
  const loadMilestoneMembers = useCallback((signal?: AbortSignal) => {
    const homes = new Map(
      (milestoneHomes ? milestoneHomes.split(",") : []).map((pair) => pair.split("=") as [string, string]),
    );
    if (!selectedMilestones) return Promise.resolve(NO_MILESTONE_MEMBERS);
    // On All workspaces a milestone not on the list (still loading, or done and hidden) has no
    // known home, and the server will not guess one: it is read once the list names it.
    const unhomed = hubPage && ws === "";
    return Promise.all(
      selectedMilestones
        .split(",")
        .filter((ref) => homes.has(ref) || !unhomed)
        .map((ref) => getMilestone({ ws: homes.get(ref) ?? ws, ref }, signal)),
    );
  }, [ws, selectedMilestones, milestoneHomes, hubPage]);
  const milestoneMembers = useResource<MilestoneView[]>(
    loadMilestoneMembers,
    [ws, selectedMilestones, milestoneHomes, version],
    onAuthError,
    undefined,
    !booted,
  );

  /**
   * The two reads, joined into what the predicates take. `members: null` — not `[]` — for a
   * milestone nobody has opened: "I have not looked" and "it is empty" are different facts
   * and lib/filter-dimensions.ts refuses to confuse them.
   */
  const milestoneFacts = useMemo<MilestoneFacts[]>(() => {
    const loaded = new Map(
      (milestoneMembers.data ?? []).map((view) => [
        view.milestone.identifier,
        view.members.map((member) => member.identifier),
      ]),
    );
    return (milestoneList.data ?? []).map(({ row }) => ({
      identifier: row.milestone.identifier,
      title: row.milestone.title,
      memberCount: row.memberCount,
      members: loaded.get(row.milestone.identifier) ?? null,
    }));
  }, [milestoneList.data, milestoneMembers.data]);

  /**
   * THE TRACKED PROJECTS (migration 009). One read per poll, UNSCOPED — every workspace's
   * in hub mode — because the detail panel can hold an issue from a workspace the page is
   * not on (a cross-workspace blocker opened from the drawer) and its Project row must
   * offer that workspace's projects, not this one's. The rail, the filter context, the
   * create dialog and the detail row each narrow the list with `projectsForWorkspace`.
   */
  const loadProjects = useCallback(() => getProjects({}), []);
  const projects = useResource<ProjectRow[]>(loadProjects, [version], onAuthError, undefined, false, { stable: true });
  const projectFacts = useMemo<ProjectFacts[]>(
    () =>
      projectsForWorkspace(projects.data ?? [], ws).map((row) => ({
        id: row.project.id,
        name: row.project.name,
        workspace: row.workspace,
      })),
    [projects.data, ws],
  );

  /**
   * THE AUTOPILOT RUNS — one read per fingerprint change, like the projects above, scoped by
   * the workspace (All workspaces reads every workspace's). The rail banner, the phone strip,
   * the row badges, the detail's notice and the run history all read this one answer through
   * `RunsContext` (lib/runs.ts). Every run write emits an event and a driver attaching or
   * dying is in the fingerprint, so a run shows here within one refresh.
   */
  const loadRuns = useCallback((signal?: AbortSignal) => getRuns({ ws, summary: "1" }, signal), [ws]);
  const runs = useResource(loadRuns, [ws, version], onAuthError, ws, !startupResolved);
  const runEntries = runs.data?.runs;
  const runsNow = runs.data?.now ?? null;
  const runsLoading = runs.loading;
  const runsError = runs.error;
  const runGroups = runs.data?.groups;
  const runsState = useMemo(
    () => buildRunsState(runEntries ?? [], bump, runsNow, { loading: runsLoading, error: runsError }, runGroups ?? []),
    [runEntries, bump, runsNow, runsLoading, runsError, runGroups],
  );
  const runsMarksRef = useRef<RunsMarks>(EMPTY_RUNS_MARKS);
  const runsMarks = useMemo(() => {
    const next = reconcileRunsMarks(runsMarksRef.current, runsState);
    runsMarksRef.current = next;
    return next;
  }, [runsState]);

  /**
   * THE INBOX'S ROWS — one read of every workspace's (`/api/attention` without `ws`), held here
   * like the runs, so the rail's count and the Inbox page agree (lib/attention.ts). Each read
   * also moves this browser's "seen" baseline (lib/inbox-seen.ts).
   */
  const loadAttention = useCallback((signal?: AbortSignal) => getAttention({}, signal), []);
  const attentionRead = useResource(loadAttention, [version], onAuthError, undefined, false, { stable: true });
  const machineName = settings.settings.global.values["machine.humanName"]?.value;
  const viewer = useSyncExternalStore(subscribePersonName, personActor, personActor)
    || (typeof machineName === "string" ? machineName : undefined);
  const attentionData = useMemo(() => attentionRead.data && forViewer(attentionRead.data, viewer), [attentionRead.data, viewer]);
  const attention = { ...attentionRead, data: attentionData };
  /** How many tickets wait on a person at a stage, in every workspace: the Flows mark (lib/flows-waiting.ts). */
  const flowsRead = useResource(getFlowsWaiting, [version], onAuthError, undefined, false, { stable: true });
  const flowsWaiting = useMemo(() => {
    const read = flowsRead.data ?? (flowsRead.error ? NOTHING_WAITING : undefined);
    return read && { ...read, inScope: waitingInScope(read, bootstrap.data?.mode === "hub" ? ws : "") };
  }, [flowsRead.data, flowsRead.error, bootstrap.data?.mode, ws]);

  /**
   * THE QUEUE IN NUMBERS for the scope on screen (lib/queue-status.ts): Queue's mark and next pick.
   * Asked once per change, as the runs are. A read that failed says nothing, not the numbers before it.
   */
  const loadQueueSummary = useCallback((signal?: AbortSignal) => getQueueSummary(ws ? { ws } : {}, signal), [ws]);
  const queueRead = useResource(loadQueueSummary, [ws, version], onAuthError, ws, !startupResolved, { stable: true });
  const queueNow = useMemo(
    () => (queueRead.data && !queueRead.error ? queueStatus(queueRead.data, planWorkspace || null) : NO_QUEUE_STATUS),
    [queueRead.error, queueRead.data, planWorkspace],
  );

  /**
   * THE FEATURES IN PROGRESS the rail and the More sheet list under Features (lib/started-features.ts):
   * the server's `summary=started` read, for the workspace in scope or, on All workspaces, every one.
   * Asked only while the unified workflow is on and planning is, or for every workspace; off, nothing is asked.
   */
  const startedScope = bootstrap.data?.mode === "hub" && ws === "" ? "all" : ws;
  const startedAsked = unified && (planningEnabled || startedScope === "all");
  const loadStarted = useCallback(
    () => getStartedFeatures(startedScope === "all" ? { scope: "all" } : startedScope ? { ws: startedScope } : {}),
    [startedScope],
  );
  const started = useResource(loadStarted, [startedScope, version], onAuthError, startedScope, !startedAsked || !startupResolved);
  const startedReadWorkspace = startedScope === "all" ? "" : startedScope || (bootstrap.data?.workspaces[0]?.slug ?? "");
  const startedFeatures = useMemo(
    () => (startedAsked ? railFeatures(started.data, startedReadWorkspace) : railFeatures(undefined, "")),
    [startedAsked, started.data, startedReadWorkspace],
  );
  useEffect(() => {
    if (!attention.data) return;
    // Reconcile browser keys against the same episodes the page uses, before personal snoozes.
    const { needs, waiting, updates } = triageInbox(attention.data.rows);
    const live = { ...attention.data, rows: [...needs, ...waiting, ...updates] };
    reconcileInboxSeen(live);
    reconcileInboxCleared({ ...attention.data, rows: updates });
    inboxReminders.reconcile(live);
  }, [attention.data]);

  /**
   * A DELETED PROJECT LEAVES NO FILTER BEHIND. Its id may still be selected in any saved
   * scope — a Tasks scope last filtered a week ago, the legacy fallback — and would greet
   * the reader with a chip over an empty list. Once the served list has arrived (never on
   * a failed or pending read, which knows nothing), every scope drops the ids it no
   * longer names. The helpers hand back the same object when nothing changed, so the
   * usual poll costs no render.
   */
  useEffect(() => {
    if (!projects.data) return;
    const known = new Set(projects.data.map((row) => row.project.id));
    setFilterPrefs((current) => pruneFilterScopes(current, "project", known));
    setLegacyFilters((current) => retainDimensionValues(current, "project", known));
  }, [projects.data]);

  /**
   * The filter context — built from the UNFILTERED rows, which is what makes a filtered-away
   * epic still name its children's epic. See lib/filter-dimensions.ts.
   */
  const filterContext = useMemo(
    () => buildFilterContext(issues.data ?? [], milestoneFacts, projectFacts, textMatches),
    [issues.data, milestoneFacts, projectFacts, textMatches],
  );

  /** The palette's single-assignee view over the assignee dimension. See session.ts. */
  const assignee = filters.dims.assignee?.[0] ?? "";
  const setAssignee = useCallback(
    (who: string) => setFilters(withDimension(filters, "assignee", who ? [who] : [])),
    [filters, setFilters],
  );

  /**
   * Switching to any view by hand drops the focus: it was a request to look at ONE
   * milestone, and a request that outlived the trip would silently re-point the plan the
   * next time somebody clicked the tab.
   */
  const goToView = useCallback(
    (next: ViewName) => leaving(() => {
      setMilestoneFocus(null);
      setRun(null);
      setFigure(null);
      // Flows opens on the flow it was on, with nothing beside it.
      setFlowsPlace(NOTHING_OPEN);
      const landing = viewLanding(next, ws, (landingSeq.current += 1));
      setAnalyticsLanding(landing.analytics);
      setView(landing.view);
    }),
    [ws],
  );

  /** lib/session.ts `openWrapped`: the year in review, a lens of Analytics with no view of its own. */
  const openWrapped = useCallback((year?: number) => leaving(() => {
    setMilestoneFocus(null);
    setRun(null);
    setAnalyticsLanding({ lens: "wrapped", workspace: "", seq: (landingSeq.current += 1), ...(year ? { year } : {}) });
    setView("analytics");
  }), []);

  // Pages owns G P in either layout. All other chords belong to the unified workflow.
  const pagesOn = bootstrap.data?.labs?.computer.pages === true;
  const goKeys = useRef({ goToView, view });
  goKeys.current = { goToView, view };
  useEffect(() => {
    if (!unified && !pagesOn) return;
    const chord = createGoChord();
    const onKey = (event: KeyboardEvent) => {
      const step = chord.press(event, Date.now(), isTyping(event.target) || floatingSurfaceIsOpen());
      if (step.kind === "pass") return;
      if (step.kind === "go" && (step.view === "pages" ? !pagesOn : !unified)) return;
      // Ahead of every other key handler: G I is Inbox, never New idea.
      event.preventDefault();
      event.stopPropagation();
      if (step.kind !== "go") return;
      // A record page open over the page asked for: going there is leaving the record.
      if (step.view === goKeys.current.view && recordPageState() !== null) setSelection(null);
      goKeys.current.goToView(step.view);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [unified, pagesOn]);

  const focusMilestone = useCallback((ref: string | null) => leaving(() => {
    setMilestoneFocus(ref);
    setRun(null);
    setView("milestones");
  }), []);

  /**
   * lib/session.ts `showOnMap`: Tasks › Graph, the ticket open there and framed (lib/map-reveal.ts).
   * Already on the graph, the ticket is opened in place (a record page over it gives way to the
   * drawer). From anywhere else the trip is the navigation any view switch is, which closes the
   * open ticket; once it has landed the ticket opens on the graph as a fresh open, so it has its own
   * history entry and Back closes it there (`revealOnMap`, below).
   */
  const revealOnMap = useRef<Selection | null>(null);
  const showOnMap = useCallback(
    (workspace: string, ref: string) => leaving(() => {
      const target = { workspace, ref };
      requestMapReveal(ref);
      // On a phone the ticket would be a sheet over the canvas: it is closed, and the canvas frames it.
      const phone = typeof window !== "undefined" && typeof window.matchMedia === "function" && !window.matchMedia(DESK_QUERY).matches;
      if (view === "graph") {
        leaveRecordPage();
        setSelection(phone ? null : target);
        return;
      }
      forgetRecordPage();
      revealOnMap.current = phone ? null : target;
      // Closed here too: from Tasks › List the trip is a lens switch, which would keep it open.
      setSelection(null);
      setMilestoneFocus(null);
      setRun(null);
      setView("graph");
    }),
    [view],
  );

  /** The Autopilot page, on one run or (null) on the page itself: lib/session.ts `openRun`. */
  const openRun = useCallback((runId: string | null) => leaving(() => {
    setMilestoneFocus(null);
    setRun(runId);
    setView("autopilot");
  }), []);

  /**
   * The rail's project click: Tasks, narrowed to one project. The filter is written into
   * the TASKS scope for this workspace explicitly rather than through `setFilters`, which
   * writes to whichever scope is on screen — from the graph that would have filtered the
   * graph and then left it. Replaces the project selection rather than toggling it, for
   * the reason the palette's dimension command gives: a click is an absolute request.
   */
  const showTasksOf = useCallback(
    (projects: readonly string[]) => leaving(() => {
      setFilterPrefs((current) => withScopeProjects(current, sortScopeKey(ws, "tree"), legacyFilters, projects));
      setFigure(null);
      setMilestoneFocus(null);
      setRun(null);
      setView("tree");
    }),
    [ws, legacyFilters],
  );
  const focusProject = useCallback((projectId: string) => showTasksOf([projectId]), [showTasksOf]);
  /** The rail's Tasks row: Tasks with no project narrowing it, whatever else is filtered. */
  const showAllTasks = useCallback(() => showTasksOf([]), [showTasksOf]);

  /**
   * A saved filter opened from the palette (lib/session.ts `openAddress`): its filters replace
   * that view's in this workspace, then the page goes there. Through `goToView`, so the trip
   * is the same navigation any view switch is (a history step when the view changes).
   */
  const openAddress = useCallback(
    (target: { view: ViewName; filters: FilterState }) => leaving(() => {
      setFilterPrefs((current) => withFiltersForScope(current, sortScopeKey(ws, filterScopeView(target.view, unified)), target.filters));
      goToView(target.view);
    }),
    [ws, goToView, unified],
  );

  /**
   * SWITCHING WORKSPACE KEEPS THE PAGE — `afterWorkspaceSwitch` in lib/session-url.ts. The
   * view stays (except Usage, which is in no workspace and gives way to Tasks); the milestone
   * focus (a milestone of the workspace being left) does not; the filters are the target
   * scope's own, which `filtersForScope` resolves on the next render.
   * A chosen workspace is also remembered as the default for "which workspace?" questions
   * asked later from All workspaces (lib/session-workspace.ts).
   */
  const knownWorkspaces = bootstrap.data?.workspaces;
  const hubMode = bootstrap.data?.mode === "hub";

  // Read when the switch happens, so the callback keeps one identity while the filters move.
  const switchFrom = useRef({ ws, view, filters, hubMode });
  switchFrom.current = { ws, view, filters, hubMode };
  const setWs = useCallback((next: string) => leaving(() => {
    const landing = afterWorkspaceSwitch({ view: switchFrom.current.view }, next, () => switchFrom.current.filters);
    // What is open on the Flows page is the workspace's that is left.
    if (next !== switchFrom.current.ws) {
      setFlowsPlace({ flow: null, ...NOTHING_OPEN });
      if (switchFrom.current.view === "pages") setPagesPlace({});
    }
    setWsState(landing.ws);
    setView(landing.view);
    setMilestoneFocus(landing.focus);
    setRun(landing.run);
    setFigure(null);
    if (switchFrom.current.hubMode) rememberLastWorkspace(landing.ws);
    if (next) rememberWorkspace(next);
  }), []);

  /** lib/session.ts `openFigure`: Tasks on a figure's tickets, in a workspace that has them all. */
  const openFigure = useCallback(
    (link: string, scope: string) => leaving(() => {
      if (scope !== ws) setWs(scope);
      goToView("tree");
      setFigure({ link, filters: withShowDone(emptyFilters(), true) });
    }),
    [ws, setWs, goToView],
  );
  const closeFigure = useCallback(() => setFigure(null), []);

  /**
   * lib/session.ts `openHorizon`: Plan's Horizons lens, landing on the horizon. Planning is the
   * horizon's workspace's feature, read from there (on All workspaces `planningEnabled` speaks
   * for no workspace): with it off the horizon is a milestone, opened on Milestones.
   */
  const openHorizon = useCallback(
    (workspace: string, ref: string) => leaving(() => {
      const switching = bootstrap.data?.mode === "hub" && workspace !== "" && workspace !== ws;
      if (switching) setWs(workspace);
      const home = workspace || planWorkspace;
      setMilestoneFocus(ref);
      setRun(null);
      if (bootstrap.data?.features?.[home]?.planning !== true) {
        setView("milestones");
        return;
      }
      // The lens PlanView opens on, and the one the navigation writes into the address.
      savePlanMemory(home, { ...loadPlanMemory(home), lens: "horizons" });
      setView("plan");
    }),
    [bootstrap.data, ws, planWorkspace, setWs],
  );

  /**
   * THE URL MIRRORS THE PAGE, and the page follows the URL on Back and Forward.
   *
   * Every change to the workspace, the view, the focus or the filters on screen is written
   * into the address. Going somewhere (another workspace or view) pushes a history entry, so
   * Back — the phone's back gesture included — returns from it; narrowing the list replaces
   * the entry, so Back does not replay every keystroke typed into search. `lastSynced` is
   * the state the address last held, which is what makes a popstate write nothing back.
   */
  const lastSynced = useRef<ShellUrlState | null>(initialUrl);
  /**
   * The workspace was corrected, not chosen: the address named one this page does not have
   * (below). The page it lands on REPLACES the entry — a push would leave a dead Back step
   * onto the same page.
   */
  const correcting = useRef(false);
  const shellState = useMemo<ShellUrlState>(
    () => ({ ws, view, filters, focus: milestoneFocus, run, figure: overFigure ? figure.link : null }),
    [ws, view, filters, milestoneFocus, run, overFigure, figure],
  );
  /**
   * What the address writer needs from the bootstrap: whether the unified workflow is on (the graph's
   * address is then Tasks › Graph). Until the bootstrap answers it reads as off, which keeps a deep
   * link as it is.
   */
  const shellOptions = useMemo(() => ({ unifiedWorkflow: unified }), [unified]);

  /**
   * THE GRAPH LENS OF TASKS, once the bootstrap has answered (`graphLensAsked` above): with the
   * unified workflow on the page moves to the graph, a correction rather than a navigation, and the
   * address's filters are the graph's; off, it stays on Tasks. The shell waits for this answer, so
   * neither page flashes before the other.
   */
  useEffect(() => {
    if (!graphLensAsked || !bootstrap.data) return;
    setGraphLensAsked(false);
    if (!unified || view !== "tree" || !initialUrl) return;
    correcting.current = true;
    setFilterPrefs((current) => withFiltersForScope(current, sortScopeKey(ws, filterScopeView("graph", unified)), initialUrl.filters));
    showView("graph");
  }, [graphLensAsked, bootstrap.data, unified, view, ws, initialUrl]);
  /**
   * An address that opened the graph (`?view=graph`, its filters seeded under the graph before the
   * bootstrap answered): with the unified workflow on, Graph is a lens of Tasks and reads Tasks'
   * filters, so the address's filters are moved there once. Off, they stay the graph's.
   */
  const graphAddressRead = useRef(false);
  useEffect(() => {
    if (graphAddressRead.current || !bootstrap.data) return;
    graphAddressRead.current = true;
    if (!unified || initialUrl?.view !== "graph") return;
    setFilterPrefs((current) => withFiltersForScope(current, sortScopeKey(initialUrl.ws, "tree"), initialUrl.filters));
  }, [bootstrap.data, unified, initialUrl]);
  /**
   * AN OLD MILESTONES LINK TO A HORIZON (`?view=milestones&focus=<horizon>`): before the unified
   * workflow the Milestones page listed horizons, and Show in Milestones on a horizon wrote that
   * address. With it on a horizon lives on Features › Roadmap only, so the link would land on
   * nothing. Once, for the address the page opened on: the record is read, and a horizon moves the
   * page to Features › Roadmap landed on it, a correction rather than a navigation, so Back does not
   * step onto a page that sends it forward again. Off, nothing is read and the link lands as it did.
   */
  const horizonAddressRead = useRef(false);
  const landingHorizon = useRef(false);
  // Where the page is now, for the read's answer: a person who has already left the link is not moved.
  const horizonLinkNow = useRef({ view, focus: milestoneFocus });
  useEffect(() => {
    horizonLinkNow.current = { view, focus: milestoneFocus };
  }, [view, milestoneFocus]);
  useEffect(() => {
    if (horizonAddressRead.current || !bootstrap.data || !startupResolved) return;
    horizonAddressRead.current = true;
    if (!unified || initialUrl?.view !== "milestones" || !initialUrl.focus) return;
    const home = initialUrl.ws || planWorkspace;
    const focus = initialUrl.focus;
    if (home === "" || bootstrap.data.features?.[home]?.planning !== true) return;
    void getIssue({ ws: home, ref: focus })
      .then((detail) => {
        const now = horizonLinkNow.current;
        if (!detail.horizonPlan || now.view !== "milestones" || now.focus !== focus) return;
        savePlanMemory(home, { ...loadPlanMemory(home), lens: "horizons" });
        correcting.current = true;
        landingHorizon.current = true;
        showView("plan");
      })
      .catch(() => {});
  }, [bootstrap.data, startupResolved, unified, initialUrl, planWorkspace]);
  useEffect(() => {
    if (startupResolved || !bootstrap.data) return;
    const openingWs = resolveStartupWorkspace({
      mode: bootstrap.data.mode,
      workspaces: bootstrap.data.workspaces,
      preference: bootstrap.data.startupWorkspace,
      lastWorkspace: loadLastWorkspace(),
      rememberedWorkspace: loadRememberedWorkspace(),
    });
    if (openingWs !== ws) {
      correcting.current = true;
      setWsState(openingWs);
    }
    // An empty list opens on Workspaces, where the first run is, and so does `?add=` (an address naming a view never gets here).
    const openingView = startupView({ mode: bootstrap.data.mode, workspaces: bootstrap.data.workspaces, adding: initialAddFolder !== null });
    if (openingView !== null && openingView !== view) {
      correcting.current = true;
      showView(openingView);
    }
    setStartupResolved(true);
  }, [startupResolved, bootstrap.data, ws, view, initialAddFolder]);

  // An explicit hub link that landed on a valid workspace (or All workspaces) counts as the
  // last workspace used; an unknown workspace that gets corrected away does not overwrite it.
  const recordedInitialWs = useRef(false);
  useEffect(() => {
    if (recordedInitialWs.current || !bootstrap.data || !startupResolved) return;
    recordedInitialWs.current = true;
    if (bootstrap.data.mode !== "hub") return;
    if (initialUrl === null && initialExplicitWs === "") return;
    const initialWs = initialUrl?.ws ?? initialExplicitWs;
    if (initialWs === "" || bootstrap.data.workspaces.some((workspace) => workspace.slug === initialWs)) {
      rememberLastWorkspace(initialWs);
    }
  }, [bootstrap.data, startupResolved, initialUrl, initialExplicitWs]);

  useEffect(() => {
    // While the Graph lens of Tasks waits on the bootstrap, the address is left as it arrived: the
    // page it describes is not known yet (`graphLensAsked`), and the one write after is a correction.
    if (!startupResolved || graphLensAsked) return;
    const wasPages = lastSynced.current?.view === "pages";
    const navigating = !correcting.current && isNavigation(lastSynced.current, shellState);
    /**
     * Switching Tasks between List and Graph (unified workflow) is still a page in history, but
     * the open ticket is the page's, not the lens's: it closes with the entry it holds and opens
     * again on the lens landed on, so Back closes it there and then returns to the other lens.
     * The rows checked in the list are kept for its return (`tasks-lens-memory.ts`).
     */
    const lensSwitch = navigating && lastSynced.current !== null && isTasksLensSwitch(lastSynced.current.view, shellState.view, shellOptions.unifiedWorkflow === true);
    const keptSelection = lensSwitch ? selectionNow.current : null;
    if (navigating && !lensSwitch) forgetCheckedRows();
    correcting.current = false;
    lastSynced.current = shellState;
    /*
     * GOING SOMEWHERE CLOSES THE OPEN TICKET. A ticket opened from the page closes anyway
     * (its history entry is stepped past below); one that arrived with the address has no
     * entry, so it is closed here, and its `issue` does not ride along onto the new page.
     */
    if (navigating) setSelection(null);
    // The address is built when the write RUNS, not now: a write queued behind an overlay
    // closing (lib/back-to-close.ts) must see the address the traversal landed on.
    const write = () => {
      // The record page's `page` and `tab` (unified workflow) go with the ticket they showed.
      const from = navigating ? (unified ? withRecordPage(withIssue(window.location.href, null, false), null) : withIssue(window.location.href, null, false)) : window.location.href;
      // The page being left forgets the ticket too, the way it does for one opened from the
      // page (whose entry was stepped past): Back returns to the page, not to the ticket.
      if (navigating && from !== window.location.href) replaceUrl(from);
      const shellHref = withShellState(from, shellState, shellOptions);
      const horizonLanding = landingHorizon.current;
      landingHorizon.current = false;
      const href = (navigating || horizonLanding) && shellState.view === "plan" && planningEnabled ? withPlanLens(shellHref, loadPlanMemory(planWorkspace).lens) : shellHref;
      if (href !== window.location.href) {
        if (navigating) pushPage(href);
        else replaceUrl(href);
      }
      if (navigating && (wasPages || shellState.view === "pages")) {
        // Restore the record in this same history write. The detail adopts its address and
        // can then push a nested drawer on top, without a timer leaving the list exposed.
        const record = finishPagesNavigation(shellState.view);
        if (record) pushOverlayEntry(withRecordPageState(withIssue(window.location.href, record, hubMode)));
      }
      if (keptSelection) setSelection((current) => current ?? keptSelection);
    };
    // Going somewhere closes whatever is open on top first, so Back from the new page
    // returns to the old page and not to a stale overlay entry of it.
    if (navigating) leaveOverlays(write);
    else afterHistorySettles(write);
  }, [startupResolved, graphLensAsked, shellState, planWorkspace, planningEnabled, shellOptions, unified, hubMode]);

  useEffect(() => {
    const onPop = () => {
      /*
       * AN OVERLAY CLOSING IS NOT A NAVIGATION. Stepping back past overlays before a
       * navigation lands on the page being left, and the new page follows: nothing to read.
       * An overlay closed (by Back or from the UI) lands on the entry beneath it, which is
       * this same page — but that entry can be STALE: a filter chosen inside an open menu
       * was written onto the menu's entry. So the page keeps what it has and writes it back
       * onto the address, rather than rewinding to what the entry beneath remembered.
       */
      const kind = traversalKind();
      if (kind === "navigation") return;
      if (kind === "close" || kind === "overlay-back") {
        // Behind anything already queued — the overlay may have closed FOR a navigation
        // whose new page is about to be pushed — and with the state as it is then.
        whenHistoryIsFree(() => {
          const keep = lastSynced.current;
          if (keep) replaceUrl(withShellState(window.location.href, keep, shellOptions));
        });
        return;
      }
      const address = readShellUrl(window.location.search);
      if (!address) return;
      // Tasks › Graph (`?view=tasks&lens=graph`) is the graph while the unified workflow is on.
      const read = unified && address.view === "tree" && asksForGraphLens(window.location.search) ? { ...address, view: "graph" as const } : address;
      const landing = viewLanding(read.view, read.ws, (landingSeq.current += 1));
      const next = { ...read, view: landing.view };
      setAnalyticsLanding(landing.analytics);
      // Back or Forward to a page other than Tasks' lenses forgets the rows the list kept checked.
      if (next.view !== "tree" && next.view !== "graph") forgetCheckedRows();
      const wasPages = lastSynced.current?.view === "pages";
      lastSynced.current = next;
      if (hubMode && (next.ws === "" || knownWorkspaces?.some((workspace) => workspace.slug === next.ws))) {
        rememberLastWorkspace(next.ws);
      }
      setWsState(next.ws);
      showView(next.view);
      if (next.view === "pages" || wasPages) setPagesPlace(readPagesPlace(window.location.search));
      if (next.view === "flows") setFlowsPlace(readFlowsPlace(window.location.search));
      setMilestoneFocus(next.focus);
      setRun(next.run);
      setFigure(figureOf(next));
      if (!figureOf(next)) setFilterPrefs((current) => withFiltersForScope(current, sortScopeKey(next.ws, filterScopeView(next.view, unified)), next.filters));
    };
    // Before this listener, or an overlay closing reads as Back here.
    watchTraversals();
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [shellOptions, unified, hubMode, knownWorkspaces]);

  /**
   * A workspace this hub does not have (named by a link from another machine, or unregistered
   * while the page was on it) gives way to All workspaces rather than to an error; a single
   * workspace's page names none. Only the workspace changes. The filters on screen, stored
   * under the workspace being left (an address that names a view seeds them there), move with
   * the page, or All workspaces' remembered filters would replace them; with none stored, the
   * remembered ones answer. A milestone focus or a run of a workspace that is gone goes, as on
   * a switch (`afterWorkspaceSwitch`).
   */
  useEffect(() => {
    if (!knownWorkspaces || ws === "") return;
    const known = knownWorkspaces.some((workspace) => workspace.slug === ws);
    if (hubMode && known) return;
    correcting.current = true;
    setFilterPrefs((current) => {
      const scopeView = filterScopeView(view, unified);
      const { [sortScopeKey(ws, scopeView)]: shown, ...rest } = current;
      return shown ? withFiltersForScope(rest, sortScopeKey("", scopeView), shown) : current;
    });
    if (!known) {
      setMilestoneFocus(null);
      setRun(null);
      // The removal notice says so when the workspace left the list (components/workspaces/WorkspaceNotice.tsx).
      if (hubMode) announceWorkspaceLeftScreen(ws);
    }
    setWsState("");
  }, [knownWorkspaces, hubMode, ws, view]);

  // Settings' "Add, find or remove workspaces": Settings closes itself, then the page moves.
  useEffect(() => onOpenWorkspacesPage(() => whenHistoryIsFree(() => setView("workspaces"))), []);

  const pageMode = bootstrap.data?.mode;
  /**
   * A view this page does not offer (Workspaces, on a page opened for one workspace) lands on Tasks,
   * and the address says Tasks too: corrected, not navigated, so no Back step is left.
   */
  useEffect(() => {
    if (!pageMode || viewOffered(view, pageMode)) return;
    correcting.current = true;
    showView(DEFAULT_VIEW);
  }, [pageMode, view]);

  /*
   * Cmd/Ctrl+Enter on a feature's or a milestone's row, in any list, opens its page (unified
   * workflow, lib/record-page.ts `notePageKey`): the open the key causes asks for the page. A row
   * the page's list knows to be a task stays the drawer; one it does not hold is asked for and,
   * if it is a task after all, shown as the drawer by the page itself.
   */
  const pageAsks = useRef({ unified, rows: issues.data });
  pageAsks.current = { unified, rows: issues.data };
  // Show on map, from another page: the graph has landed and the navigation closed the ticket; open it there.
  useEffect(() => {
    const target = revealOnMap.current;
    if (target === null || view !== "graph" || selection !== null) return;
    revealOnMap.current = null;
    whenHistoryIsFree(() => setSelection((current) => current ?? target));
  }, [view, selection]);

  useEffect(() => {
    if (!unified) return;
    const onKey = (event: KeyboardEvent) => notePageKey(event, isTyping(event.target) || floatingSurfaceIsOpen());
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [unified]);
  const open = useCallback((workspace: string, ref: string) => {
    if (takePageKey() && pageAsks.current.unified) {
      const row = pageAsks.current.rows?.find((entry) => entry.workspace === workspace && (entry.issue.identifier === ref || entry.issue.id === ref));
      if (!row || hasRecordPage(row.issue.kind)) askRecordPage();
    }
    setSelection({ workspace, ref });
  }, []);
  const pin = useCallback(
    (workspace: string, ref: string, id: string) => setSelection((current) => pinSelection(current, { workspace, ref, id })),
    [],
  );
  const close = useCallback(() => setSelection(recordBehindDrawer(selectionNow.current)), []);

  const settingsSnapshot = settings.settings;
  const effectiveFilters = useMemo(() => {
    if (planningEnabled || !filters.dims.horizon) return filters;
    const { horizon: _horizon, ...dims } = filters.dims;
    return { ...filters, dims };
  }, [filters, planningEnabled]);

  /** The session without its fast-moving half (lib/session.ts `SessionNav`). */
  const sessionNav = useMemo<SessionNav | null>(() => {
    if (!bootstrap.data || !startupResolved || graphLensAsked) return null;
    return {
      planningEnabled,
      labs: bootstrap.data.labs,
      mode: bootstrap.data.mode,
      workspaces: bootstrap.data.workspaces,
      host: bootstrap.data.host,
      allWorkspaces: bootstrap.data.allWorkspaces ?? null,
      registryVersion: bootstrap.data.registryVersion ?? null,
      // A view only a page for every workspace has (Workspaces) on a page for one: Tasks.
      view: viewOffered(view, bootstrap.data.mode) ? view : "tree",
      setView: goToView,
      analyticsLanding,
      milestoneFocus,
      focusMilestone,
      showOnMap,
      run,
      openRun,
      openHorizon,
      openWrapped,
      projects,
      focusProject,
      showAllTasks,
      openAddress,
      figure: overFigure ? figure.link : null,
      openFigure,
      closeFigure,
      ws,
      setWs,
      issues,
      setFilters,
      groupBy: effectiveGroupBy(groupBy, planningEnabled, unified),
      setGroupBy,
      sort,
      setSort,
      publishVisibleOrder,
      open,
      pin,
      close,
      version,
      refresh: bump,
    };
  }, [
    planningEnabled,
    unified,
    graphLensAsked,
    bootstrap.data,
    startupResolved,
    // A vocabulary change re-renders the chrome against the new statuses too. See above.
    settingsSnapshot,
    // So does a new order of the pages (`navOrder`): the rail, the tab bar and More draw from it.
    navigation,
    view,
    goToView,
    analyticsLanding,
    milestoneFocus,
    focusMilestone,
    showOnMap,
    run,
    openRun,
    openHorizon,
    openWrapped,
    projects,
    focusProject,
    showAllTasks,
    openAddress,
    overFigure,
    figure?.link,
    openFigure,
    closeFigure,
    ws,
    setWs,
    issues,
    setFilters,
    groupBy,
    sort,
    setSort,
    publishVisibleOrder,
    open,
    pin,
    close,
    version,
    bump,
  ]);

  const session = useMemo<StapleSession | null>(() => {
    if (!sessionNav) return null;
    return {
      ...sessionNav,
      filters: effectiveFilters,
      filterContext,
      assignee,
      setAssignee,
      visibleOrder,
      selection,
    };
  }, [sessionNav, effectiveFilters, filterContext, assignee, setAssignee, visibleOrder, selection]);

  /*
   * THE MOUNTS AND THE SHELL ARE BUILT ONCE PER PAGE, not per render. This component
   * re-renders on every keystroke of a search; elements rebuilt here would re-render every
   * mount, the rail and the header with it. Held, they re-render only for the session half
   * they read (`useSession` or `useSessionNav`).
   */
  const viewName = session?.view;
  const overlays = useMemo(
    () => (
      <>
        {/*
          All four mounts sit above the shell on purpose. A palette has to outlive view
          switches, a create dialog has to be triggerable from the header or a keystroke
          without either owning it, and the detail drawer portals out of the layout
          entirely. None of them are affected by what the shell does below.
        */}
        <MountBoundary label="Command palette" placement="overlay"><CommandPaletteMount /></MountBoundary>
        <MountBoundary label="Page dialog" placement="overlay"><PageDialogMount /></MountBoundary>
        <MountBoundary label="New task" placement="overlay"><CreateIssueMount /></MountBoundary>
        <MountBoundary label="Relate" placement="overlay"><RelateMount /></MountBoundary>
        <MountBoundary label="What changed" placement="overlay"><SourceReviewMount /></MountBoundary>
        <MountBoundary label="A ticket in its flow" placement="overlay"><FlowModalMount /></MountBoundary>
        <MountBoundary label="Link issue or PR" placement="overlay"><LinkExternalMount /></MountBoundary>
        <MountBoundary label="Task details" placement="overlay"><IssueDetailMount /></MountBoundary>
        {/*
          A fourth mount for the same reason as the other three: the
          workspace vocabulary editor has to be openable from the header and from the
          palette without either owning its open flag, and it must survive a view switch.
        */}
        <MountBoundary label="Settings" placement="overlay"><SettingsMount /></MountBoundary>
        {/* The project dialog (migration 009): opened from the rail's `+` and each project's gear. */}
        <MountBoundary label="Project settings" placement="overlay"><ProjectDialogMount /></MountBoundary>
        {/* Add, find or locate a workspace: opened from the switcher's footer, the palette and the Workspaces page. */}
        <MountBoundary label="Add workspace" placement="overlay"><WorkspaceDialogMount addFolder={hubMode ? initialAddFolder : null} /></MountBoundary>
        {/* This computer's Staple update: opened from the rail, the notices, Settings and the palette. */}
        <MountBoundary label="Update" placement="overlay"><UpdateMount /></MountBoundary>
        {/* `?join=<link>`: join a shared workspace from a link, on any page, even with no workspace. */}
        <LinkJoinMount hubMode={hubMode} />
        {/* The Inbox notification: raises a desktop notification for a new row while its setting is on. */}
        <AttentionNotifier />
      </>
    ),
    [hubMode, initialAddFolder],
  );
  const shell = useMemo(() => {
    if (!viewName) return null;
    const View = VIEW_COMPONENTS[viewName];
    return (
      <AppShell>
        <MountBoundary key={viewName} label="This view" placement="inline">
          {/* A view behind a Labs experiment that is off here renders its locked state, never a redirect. */}
          <GatedView view={viewName}>
            <View onAuthError={onAuthError} />
          </GatedView>
        </MountBoundary>
      </AppShell>
    );
  }, [viewName, onAuthError]);

  if (authFailure !== null) {
    return <TokenGate reason={authFailure === "" ? undefined : authFailure} />;
  }

  if (bootstrap.error) {
    /**
     * A computer with no workspace yet (an empty hub) cannot bootstrap a page, and that is
     * exactly where a teammate lands from a share link. So `?join=<link>` is honoured here
     * too: the join creates the workspace, and opening it then works.
     */
    const joining = typeof location !== "undefined" && joinLinkFromSearch(location.search) !== null;
    return (
      <div className="flex h-dvh items-start justify-center bg-sidebar p-6">
        {joining ? (
          <p data-no-workspace-join className="max-w-md pt-10 text-center text-[13px] text-muted-foreground">
            There is no workspace on this computer yet. Joining from the link creates one.
          </p>
        ) : (
          <ProblemState title="staple could not start this page" message={bootstrap.error.message} />
        )}
        <LinkJoinMount hubMode />
      </div>
    );
  }

  if (!session) {
    return (
      <div className="h-dvh bg-sidebar p-6">
        <LoadingState label="Opening staple" />
      </div>
    );
  }

  return (
    <SessionContext value={session}>
      <SessionNavContext value={sessionNav}>
      <RunsContext value={runsState}>
      <RunsMarksContext value={runsMarks}>
      <AttentionContext value={attention}>
      <FlowsWaitingContext value={flowsWaiting}>
      <QueueStatusContext value={queueNow}>
      <StartedFeaturesContext value={startedFeatures}>
        <RefreshContext value={track}>
          {overlays}
          {shell}
        </RefreshContext>
      </StartedFeaturesContext>
      </QueueStatusContext>
      </FlowsWaitingContext>
      </AttentionContext>
      </RunsMarksContext>
      </RunsContext>
      </SessionNavContext>
    </SessionContext>
  );
}
