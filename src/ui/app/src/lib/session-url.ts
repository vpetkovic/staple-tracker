/**
 * THE PAGE'S ADDRESS — which workspace, which view, and how it is filtered, in the URL.
 *
 * The URL is the source of truth for what is on screen. A reload, a bookmark, a link sent
 * to a phone and the browser's Back button all land on the same page, because the page is
 * rebuilt from the address rather than from whatever this tab last had in memory.
 *
 * ── THE SHAPE ─────────────────────────────────────────────────────────────────────────
 *
 *   ?ws=staple&view=tasks&status=in_progress&status=in_review&priority=high&q=login&done=1
 *
 * Readable on purpose: one parameter per filter dimension, repeated for each value (so a
 * label with a comma in it survives), `q` for the search box, `done=1` when finished work
 * is shown, `focus` for the milestone the Milestones view is on, `run` for the run
 * the Autopilot page is on (`?view=autopilot&run=<run id>`), `figure` for the figure whose
 * tickets Tasks lists. `ws` absent means
 * every workspace. `view` is the one parameter the app ALWAYS writes, and its presence is
 * what says "this address describes a page": a bare `/` (a fresh tab, the printed launch
 * URL) says nothing, and the page then opens on what this browser last remembered.
 *
 * ── WHAT IT LEAVES ALONE ──────────────────────────────────────────────────────────────
 *
 * `withShellState` rewrites only its own parameters and keeps every other one verbatim:
 * `settings`/`settings-ws` (the settings sheet, see settings/settings-shell.ts),
 * `issue`/`issue-ws` (the open ticket, see lib/issue-url.ts), `graph`
 * (the graph's shareable layout — kept on the Graph only, dropped on every other page) and
 * `token` (which lib/api.ts strips on arrival anyway).
 */
import { ALL_FILTER_DIMENSIONS } from "./filter-dimensions";
import { emptyFilters, type FilterState } from "./filters";
import { DEFAULT_VIEW, VIEWS, isMachineView, type ViewName } from "./session";
import { LENS_PARAM } from "./unified-views";

/** The address word for each view. `tree` and `calibration` are internal ids a reader never sees. */
export const VIEW_SLUGS: Record<ViewName, string> = {
  tree: "tasks",
  queue: "queue",
  // Called Inbox; `?view=attention` (the internal id, and its old address) still lands here.
  attention: "inbox",
  autopilot: "autopilot",
  graph: "graph",
  milestones: "milestones",
  plan: "plan",
  pages: "pages",
  flows: "flows",
  analytics: "analytics",
  calibration: "estimate-accuracy",
  budget: "budget",
  workspaces: "workspaces",
};

const SLUG_TO_VIEW = new Map<string, ViewName>([
  ...VIEWS.map((view) => [VIEW_SLUGS[view], view] as const),
  // The internal ids are accepted too, so a hand-typed `view=tree` still lands.
  ...VIEWS.map((view) => [view, view] as const),
]);

export function viewFromSlug(slug: string | null): ViewName | null {
  return slug === null ? null : (SLUG_TO_VIEW.get(slug.toLowerCase()) ?? null);
}

/** The year in review's part of the address, written by its lens and by nothing else. */
export const WRAPPED_PARAMS = ["edition", "year", "theme", "show"] as const;


export const URL_PARAMS = { ws: "ws", view: "view", text: "q", done: "done", focus: "focus", run: "run", figure: "figure" } as const;

/** The Graph's own shareable layout parameter (views/graph/graph-share.ts). Kept only on the Graph. */
export const GRAPH_PARAM = "graph";

/**
 * What the Flows page says of itself (lib/flows-place.ts): its workspace on All workspaces, the flow, what is
 * open, the version waiting on a person that is shown (a link from the Inbox names one), and `mode=edit`.
 */
export const FLOWS_PARAMS = { workspace: "workspace", flow: "flow", stage: "stage", ticket: "ticket", proposal: "proposal", mode: "mode" } as const;

/** The reader and its return address belong only to Pages. */
export const PAGES_PARAMS = ["open", "open-ws", "rev", "mode", "from", "to", "back", "back-view", "back-full", "back-under", "back-title", "back-issue", "back-page", "back-page-ws", "back-tab", "back-selected", "pages-q"] as const;

/** What Analytics says of itself (views/analytics/AnalyticsView.tsx, ReturnPage.tsx), beside its `lens`. */
const ANALYTICS_PARAMS = ["workspace", "period", "from", "to", "role", "lens-flow", "lens-version"] as const;

/**
 * A PAGE'S OWN WORDS STAY WITH IT. Leaving Analytics or Flows takes off what that page wrote, and
 * leaving any page takes off its `lens`: on the next page they would ride along unread into every link,
 * and mean something else where that page reads the same word (`workspace` narrows Analytics; `lens`
 * is a lens of Tasks). An address whose page is not being left keeps every word.
 */
function dropPageWords(params: URLSearchParams, before: ViewName | null, view: ViewName): void {
  if (before !== null && before !== view) {
    params.delete(LENS_PARAM);
    if (before === "analytics") for (const key of ANALYTICS_PARAMS) params.delete(key);
    if (before === "pages") for (const key of PAGES_PARAMS) params.delete(key);
    if (before === "flows") for (const key of Object.values(FLOWS_PARAMS)) params.delete(key);
  }
  // The year in review's words mean nothing on another page, whichever page the address was on.
  if (view !== "analytics") {
    if (params.has("edition")) params.delete("workspace");
    for (const key of WRAPPED_PARAMS) params.delete(key);
  }
}

/** Every filter dimension id the address can carry. */
function dimensionIds(): string[] {
  return ALL_FILTER_DIMENSIONS.map((dimension) => dimension.id);
}

export interface ShellUrlState {
  /** "" = every workspace. */
  ws: string;
  view: ViewName;
  filters: FilterState;
  /** The milestone the Milestones view is on, or null (the list, or any other view). */
  focus: string | null;
  /** The run the Autopilot page is on (its full id), or null: the page, or any other view. */
  run: string | null;
  /** The figure whose tickets Tasks lists (lib/figure-link.ts). The filters are then over those, and nobody's own. */
  figure?: string | null;
}

/**
 * What the address says, or `null` when it says nothing about the page (no `view`).
 * An unknown view slug is also "says nothing" rather than a broken page.
 */
export function readShellUrl(search: string): ShellUrlState | null {
  const params = new URLSearchParams(search);
  const view = viewFromSlug(params.get(URL_PARAMS.view));
  if (view === null) return null;
  const dims: Record<string, string[]> = {};
  for (const id of dimensionIds()) {
    const values = params
      .getAll(id)
      .map((value) => value.trim())
      .filter((value) => value !== "");
    if (values.length > 0) dims[id] = [...new Set(values)];
  }
  return {
    ws: params.get(URL_PARAMS.ws)?.trim() ?? "",
    view,
    filters: {
      ...emptyFilters(),
      dims,
      text: params.get(URL_PARAMS.text) ?? "",
      showDone: params.get(URL_PARAMS.done) === "1",
    },
    focus: params.get(URL_PARAMS.focus) || null,
    run: view === "autopilot" ? params.get(URL_PARAMS.run)?.trim() || null : null,
    ...(view === "tree" && params.get(URL_PARAMS.figure) ? { figure: params.get(URL_PARAMS.figure) } : {}),
  };
}

/**
 * The href with the page's state written into it and every other parameter kept. The
 * order is fixed (ws, view, then the filters in registry order) so the same state always
 * produces the same string, which is what lets the caller skip a no-op `replaceState`.
 */
export function withShellState(href: string, state: ShellUrlState, options: { unifiedWorkflow?: boolean } = {}): string {
  const { view } = state;
  const url = new URL(href);
  const params = url.searchParams;
  const before = viewFromSlug(params.get(URL_PARAMS.view));
  for (const key of [...Object.values(URL_PARAMS), ...dimensionIds()]) params.delete(key);
  /*
   * THE GRAPH IS TASKS › GRAPH while the unified workflow is on (resolved on, and only then): the
   * address says `view=tasks&lens=graph`, which is what `?view=graph` is rewritten to. Off, or not
   * known yet, the `lens` parameter of the page the address is on is left exactly as it is, as every
   * parameter not ours is. On, it is ours only on Tasks (and as the Graph lens wherever it rode
   * along); another page's own `lens` (Analytics keeps its lens there) is that page's.
   */
  const graphLens = options.unifiedWorkflow === true && view === "graph";
  if (options.unifiedWorkflow === true && (view === "tree" || view === "graph" || params.get(LENS_PARAM) === "graph")) params.delete(LENS_PARAM);
  // The graph's layout belongs to the Graph: on any other page it would ride along, unread,
  // into every link and bookmark — and re-appear on the Graph from a stale address.
  if (view !== "graph") params.delete(GRAPH_PARAM);
  if (view !== "plan") params.delete("plan-lens");
  dropPageWords(params, before, view);
  const extra = [...params.entries()];
  const next = new URLSearchParams();
  if (state.ws) next.set(URL_PARAMS.ws, state.ws);
  next.set(URL_PARAMS.view, graphLens ? VIEW_SLUGS.tree : VIEW_SLUGS[view]);
  if (graphLens) next.set(LENS_PARAM, "graph");
  for (const id of dimensionIds()) {
    for (const value of state.filters.dims[id] ?? []) next.append(id, value);
  }
  if (state.filters.text.trim() !== "") next.set(URL_PARAMS.text, state.filters.text);
  if (state.filters.showDone) next.set(URL_PARAMS.done, "1");
  if (state.focus) next.set(URL_PARAMS.focus, state.focus);
  // A run belongs to the Autopilot page: it is never written onto another view's address.
  if (state.run && view === "autopilot") next.set(URL_PARAMS.run, state.run);
  if (state.figure && view === "tree") next.set(URL_PARAMS.figure, state.figure);
  for (const [key, value] of extra) next.append(key, value);
  url.search = next.toString();
  return url.toString();
}

/**
 * The address of one run on the Autopilot page, or (null) of the page itself, from the address the page is on: the same
 * workspace and every other feature's parameters, the view and the run set, and no open
 * ticket (the page is the run, not the ticket behind it). For a real link (open in a new
 * tab, copy); a click navigates with `session.openRun`, which writes the same address.
 */
export function runHref(href: string, runId: string | null): string {
  const url = new URL(href);
  const params = url.searchParams;
  for (const key of ["issue", "issue-ws", GRAPH_PARAM, "plan-lens", URL_PARAMS.focus, URL_PARAMS.text, URL_PARAMS.done, URL_PARAMS.figure, ...dimensionIds()]) params.delete(key);
  dropPageWords(params, viewFromSlug(params.get(URL_PARAMS.view)), "autopilot");
  params.set(URL_PARAMS.view, VIEW_SLUGS.autopilot);
  if (runId === null) params.delete(URL_PARAMS.run);
  else params.set(URL_PARAMS.run, runId);
  return url.toString();
}

/**
 * WHERE A WORKSPACE SWITCH LANDS. The same page — the view you were on exists in every
 * workspace, so switching from Graph on `staple` lands on Graph on `pinecone` — with that
 * workspace's own remembered filters (filters are kept per workspace and view, see
 * lib/view-prefs.ts). A milestone focus does not travel: it names a milestone of the
 * workspace you left, and pointing the new workspace's plan at it would show nothing. Nor
 * does a run, for the same reason.
 *
 * A view about this computer (Usage) is in no workspace and reads the same whichever is
 * chosen, so keeping it would make the choice change nothing on screen. From there the
 * switch lands on the workspace's default page instead.
 */
export function afterWorkspaceSwitch(
  current: Pick<ShellUrlState, "view">,
  target: string,
  filtersFor: (ws: string, view: ViewName) => FilterState,
): ShellUrlState {
  const view = isMachineView(current.view) ? DEFAULT_VIEW : current.view;
  return { ws: target, view, focus: null, run: null, filters: filtersFor(target, view) };
}

/**
 * Does moving from `before` to `after` deserve its own Back step? A new workspace or a
 * new view is a place you went to, and Back should return from it — on a phone that is
 * the system back gesture. A filter tweak or a keystroke in the search box is not; those
 * replace the entry so Back does not have to walk through every letter typed.
 */
export function isNavigation(before: ShellUrlState | null, after: ShellUrlState): boolean {
  if (before === null) return false;
  // Opening a run and going back to the runs are places too: Back from a run returns to the list.
  // So is opening a milestone, moving to another and going back to the list: the focus is the
  // milestone the Milestones view is on. And so is a figure's list of tickets, on Tasks.
  return before.ws !== after.ws || before.view !== after.view || before.run !== after.run || before.focus !== after.focus || (before.figure ?? null) !== (after.figure ?? null);
}

/**
 * THE SOURCE REVIEW, IN THE ADDRESS (DESIGN-SPEC §4.10): `?review=fds:FDS-12&to=r2&for=exe:EXE-418`.
 *
 * `review` is the source's ticket, `<workspace>:<ref>` (a bare reference resolves by its prefix);
 * `to` the revision under review (absent: the source's revision now); `for` the tickets that use it,
 * each `<workspace>:<ref>`, repeated or comma-separated (absent: the first one behind). The page
 * keeps them as it keeps every parameter it does not own, so a link opens the review over any page.
 */
export const REVIEW_PARAMS = { review: "review", to: "to", for: "for" } as const;

export interface ReviewRequest {
  /** The source's ticket, `<workspace>:<ref>` or a bare reference. */
  source: string;
  /** The revision under review: `r2`, `v1.21`. Absent: the source's revision now. */
  to?: string | null;
  /** The tickets that use it, chosen on arrival: `<workspace>:<ref>` each. */
  for?: string[];
}

/** What the address asks the review to show, or `null` when no review is open. */
export function readReviewUrl(search: string): ReviewRequest | null {
  const params = new URLSearchParams(search);
  const source = params.get(REVIEW_PARAMS.review)?.trim() ?? "";
  if (!source) return null;
  const to = params.get(REVIEW_PARAMS.to)?.trim() || null;
  const chosen = params.getAll(REVIEW_PARAMS.for).flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean);
  return { source, ...(to ? { to } : {}), ...(chosen.length ? { for: [...new Set(chosen)] } : {}) };
}

/** The href with the review's parameters set (or, given `null`, removed) and every other one kept. */
export function withReviewRequest(href: string, request: ReviewRequest | null): string {
  const url = new URL(href);
  for (const key of Object.values(REVIEW_PARAMS)) url.searchParams.delete(key);
  if (request) {
    url.searchParams.set(REVIEW_PARAMS.review, request.source);
    if (request.to) url.searchParams.set(REVIEW_PARAMS.to, request.to);
    if (request.for?.length) url.searchParams.set(REVIEW_PARAMS.for, request.for.join(","));
  }
  return url.toString();
}

/** `<workspace>:<ref>` when the workspace is known, else the bare reference. */
export function reviewRef(ref: string, workspace?: string | null): string {
  return workspace && !ref.includes(":") ? `${workspace}:${ref}` : ref;
}
