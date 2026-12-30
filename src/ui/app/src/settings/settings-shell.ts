/**
 * THE SETTINGS SHELL'S PURE HALF — R6b (STA-177), made global.
 *
 * Everything the Settings sheet decides that can be decided without a DOM lives here, so it
 * can be pinned by a test that has none (the suite renders to a string; see
 * settings-shell.test.tsx). The component files hold only the wiring.
 *
 * ── ONE SETTINGS, FOR EVERYTHING ──────────────────────────────────────────────────────
 *
 * Settings used to be "Work Workspace Settings": opened on whichever workspace the page was
 * on — the FIRST workspace when the page was on All workspaces — so changing Usage & budget
 * meant picking a workspace first, and changing another workspace's statuses meant closing
 * Settings, switching, and opening it again. It is now one sheet for the whole computer:
 *
 *   ACROSS ALL WORKSPACES — Cloud, Hub registry, Usage & budget, This machine. The same
 *     whichever workspace the page is on, and reachable from All workspaces.
 *   PER WORKSPACE — Statuses, Kinds, Workflow, Cloud sync. They carry their own workspace
 *     picker, inside Settings; changing it re-points the section and never closes the sheet.
 *
 * Which workspace the per-workspace half edits is `settingsTarget` below: the one named in
 * the address, else the page's own, else the remembered choice — and on All workspaces with
 * nothing remembered, nobody: the section asks rather than editing the first workspace.
 *
 * ── THE ROUTE ─────────────────────────────────────────────────────────────────────────
 *
 * Two search parameters, the idiom this app already has (GraphView's `?graph=`, the page's
 * own `?view=`): `?settings` opens the sheet on its list, `?settings=kinds` opens a section,
 * and `settings-ws=pinecone` says which workspace a per-workspace section edits. Both are a
 * deep link. `withSettingsRoute` sets exactly these and leaves every other parameter alone.
 *
 * ── WHAT BACK MEANS ───────────────────────────────────────────────────────────────────
 *
 * Opening from the gear pushes ONE history entry, so Back closes the sheet and lands on the
 * page you were on. Moving between sections or workspaces inside the open sheet REPLACES
 * that entry — a Back that walked through every section you glanced at would have stopped
 * meaning "the page I was on before". Closing with the X or Esc pops the entry we pushed,
 * or, after a deep-link arrival, strips the parameters in place (`closeAction`).
 */
import type { WorkspaceScope } from "@/lib/session";
import { PHONE_QUERY } from "@/lib/use-media";
import { defaultTargetWorkspace } from "@/lib/session-workspace";
import type { SettingCategoryView, SettingScope, WorkspaceSettingsEnvelope } from "@/lib/settings";
import { MEMBERS_CATEGORY } from "./members-settings";
import { PROJECTS_CATEGORY } from "./projects-settings";
import { COMPUTERS_CATEGORY } from "./computers-settings";
import { PLUGINS_CATEGORY } from "./plugins/model";
import { UPDATES_CATEGORY } from "./updates-settings";

/** The search parameter. `?settings` alone opens the shell; `?settings=<id>` focuses a category. */
export const SETTINGS_PARAM = "settings";
/** Which workspace the per-workspace sections edit. Absent: the default (`settingsTarget`). */
export const SETTINGS_WS_PARAM = "settings-ws";
/** Labs only: `all` points its Workspace group at every workspace this window serves. */
export const LABS_SCOPE_PARAM = "labs-scope";
/** Labs only: the experiment whose row is scrolled to, with its Details open and its switch focused. */
export const LABS_FLAG_PARAM = "labs-flag";

/**
 * What the URL says about the shell: closed, or open on a requested category (`""` = none
 * requested) and, optionally, a requested workspace (`""` = none requested).
 */
export interface SettingsRoute {
  category: string;
  workspace: string;
}

/** Read the route out of a `location.search` string. `null` when the shell is closed. */
export function readSettingsRoute(search: string): SettingsRoute | null {
  const params = new URLSearchParams(search);
  const raw = params.get(SETTINGS_PARAM);
  return raw === null ? null : { category: raw, workspace: params.get(SETTINGS_WS_PARAM) ?? "" };
}

/**
 * The href with the settings parameter set to `category`, opened without one (`""`), or
 * removed (`null`, which also drops the workspace). `workspace`: a slug sets it, `""` or
 * `null` removes it, `undefined` leaves it as it is. Rebuilt from the CURRENT href so every
 * other parameter survives.
 */
export function withSettingsRoute(href: string, category: string | null, workspace?: string | null): string {
  const url = new URL(href);
  if (category === null) {
    url.searchParams.delete(SETTINGS_PARAM);
    url.searchParams.delete(SETTINGS_WS_PARAM);
    url.searchParams.delete(LABS_SCOPE_PARAM);
    url.searchParams.delete(LABS_FLAG_PARAM);
    return url.toString();
  }
  // Labs' own parameters mean nothing on another section.
  if (category !== LABS_CATEGORY_ID) {
    url.searchParams.delete(LABS_SCOPE_PARAM);
    url.searchParams.delete(LABS_FLAG_PARAM);
  }
  url.searchParams.set(SETTINGS_PARAM, category);
  if (workspace) url.searchParams.set(SETTINGS_WS_PARAM, workspace);
  else if (workspace !== undefined) url.searchParams.delete(SETTINGS_WS_PARAM);
  return url.toString();
}

/**
 * WHICH WORKSPACE THE PER-WORKSPACE SECTIONS EDIT.
 *
 *   1. the one the address names, if it is registered;
 *   2. otherwise the page's own workspace (`defaultTargetWorkspace`): the selected one, the
 *      only one, or — on All workspaces — the one this browser last chose;
 *   3. otherwise "" — nobody, and the section asks. Never the first of several.
 */
export function settingsTarget(scope: WorkspaceScope, requested: string, remembered: string): string {
  if (requested && scope.workspaces.some((workspace) => workspace.slug === requested)) return requested;
  if (scope.mode !== "hub") return scope.workspaces[0]?.slug ?? "";
  return defaultTargetWorkspace(scope, remembered);
}

/**
 * The category the shell shows for a request: the requested id when the registry has
 * it, otherwise where the sheet lands (`landingCategory`), otherwise nothing (registry not
 * yet fetched). A deep link to a category this build does not know lands there rather than
 * on an empty pane.
 */
export function resolveCategory(
  categories: readonly SettingCategoryView[],
  requested: string | null | undefined,
): string | null {
  const id = requested ? canonicalCategory(requested) : "";
  if (id && categories.some((c) => c.id === id)) return id;
  return landingCategory(categories);
}

/** A renamed id's current one (`SETTINGS_ID_REDIRECTS`); any other id as it is. */
export function canonicalCategory(id: string, redirects: Readonly<Record<string, string>> = SETTINGS_ID_REDIRECTS): string {
  return redirects[id] ?? id;
}

/**
 * WHERE `?settings` LANDS with no section, or with one this build does not know: the first
 * section of the computer's group (`SCOPE_FALLBACK_GROUP.global`), the light "you" page.
 * The same answer whether or not a workspace is chosen, so the sheet opens on one page from
 * anywhere and never on a chooser nobody asked for. Else the first section that needs no
 * workspace, else the first shown. `categories` is in nav order (`withShellCategories`);
 * null until the registry has loaded.
 */
export function landingCategory(categories: readonly SettingCategoryView[]): string | null {
  // The computer's own group, not the first section that merely needs no workspace — under
  // Sync & sharing that would be the heaviest page there is.
  const home = categories.find((c) => c.scope === "global" && placementOf(c).group === SCOPE_FALLBACK_GROUP.global);
  return (home ?? categories.find((c) => c.scope === "global") ?? categories[0])?.id ?? null;
}

/**
 * How the shell closes, given whether it pushed a history entry when it opened. Popping
 * our own entry is what makes the URL and the dialog agree without a second code path;
 * a deep-link arrival has no entry of ours to pop, so the parameter is stripped in place.
 */
export function closeAction(pushed: boolean): "history-back" | "replace-url" {
  return pushed ? "history-back" : "replace-url";
}

/**
 * WHAT A SECOND OPEN ASKS OF AN OPEN SHEET. The palette (Cmd-K works over the dialog) or any
 * other `openSettings` caller can ask for a section or a workspace while Settings is already
 * open; the sheet moves in place. Only what differs is a move, and an empty request ("open
 * Settings") moves nothing, so the section on screen stays. The dialog runs the moves through
 * its unsaved-changes guard, as it does for a click in the nav or the picker.
 */
export function repointMoves(
  request: SettingsRoute,
  current: { category: string | null; workspace: string },
  redirects: Readonly<Record<string, string>> = SETTINGS_ID_REDIRECTS,
): { category?: string; workspace?: string } | null {
  const moves: { category?: string; workspace?: string } = {};
  if (request.workspace && request.workspace !== current.workspace) moves.workspace = request.workspace;
  const category = request.category ? canonicalCategory(request.category, redirects) : "";
  if (category && category !== current.category) moves.category = category;
  return moves.workspace !== undefined || moves.category !== undefined ? moves : null;
}

// ---------------------------------------------------------------- scope

export interface ScopeSummary {
  /** The workspace the per-workspace sections edit, or `""` when none is chosen yet. */
  workspace: string;
  /** Where global preferences live on this machine. */
  globalPath: string;
  globalPresent: boolean;
}

export function scopeSummaryOf(envelope: WorkspaceSettingsEnvelope, workspace = envelope.workspace): ScopeSummary {
  return {
    workspace,
    globalPath: envelope.global.path,
    globalPresent: envelope.global.present,
  };
}

/**
 * The one sentence under the title. It never claims a workspace the person did not choose:
 * it says what the sheet holds, and names a workspace only when one is being edited.
 */
export function scopeSummaryText(scope: ScopeSummary): string {
  if (!scope.workspace) return "Settings for this computer and for each of your workspaces, in one place.";
  return `Settings for this computer, and for the workspace "${scope.workspace}".`;
}

// ---------------------------------------------------------------- the navigation's shape

/**
 * THE IA AS DATA (the `ownership` contract on the Settings redesign). The nav is built from
 * these three tables and nothing else: groups in nav order, where each section sits and what
 * it is called, and the old ids a renamed section still answers to. The registry keeps what
 * is physical (id, `scope`, the write path); what is presentational lives here, so a
 * regrouping is a data change and never a change to the shell or the server.
 *
 * `picker`: the group carries the workspace picker, on a row under its heading (the shell
 * renders it there). The groups that follow the picker sit from that group down, so the
 * picker is above every row it governs.
 */
export interface SettingsGroup {
  id: string;
  heading: string;
  picker?: true;
}

export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  // First: these open from anywhere, and the sheet is itself a computer-wide page.
  { id: "computer", heading: "This computer" },
  { id: "workspace", heading: "Workspace", picker: true },
  { id: "sync", heading: "Sync & sharing" },
  // Last, a group of its own: half of Labs syncs to other people and half never leaves the machine.
  { id: "labs", heading: "Experimental" },
];

/** Where a section sits, by category id. `label`/`description` override the registry's words. */
export interface SettingsPlacement {
  group: string;
  order: number;
  label?: string;
  description?: string;
  /**
   * `false`: the section's header draws no scope chip. A section that spans both scopes
   * (Labs) says each scope in its own group heading instead of one chip that is half wrong.
   * Words: whose the section is, when it is neither this computer's nor one workspace's.
   */
  chip?: false | string;
}

export const SETTINGS_PLACEMENT: Readonly<Record<string, SettingsPlacement>> = {
  statuses: {
    group: "workspace",
    order: 10,
    label: "Statuses",
    description: "The statuses a task moves through. Each belongs to a group that decides how it behaves.",
  },
  kinds: {
    group: "workspace",
    order: 20,
    label: "Task types",
    description: "What a task can be, the icon each type wears, and the type a new task gets.",
  },
  // What the work is (Statuses, Task types, Projects), then how it is picked up (Queue).
  projects: {
    group: "workspace",
    order: 25,
    label: "Projects",
    description: "The projects this workspace tracks. Each one opens to rename, re-point or remove it.",
  },
  queue: {
    group: "workspace",
    order: 30,
    label: "Queue",
    description: "How strictly agents follow the queue, and when a quiet claim is flagged.",
  },
  flows: {
    group: "workspace",
    order: 40,
    label: "Flows",
    description: "The process agents follow on a ticket in this workspace: which flow applies, and the rules every flow keeps.",
  },
  // The two sync pages say "sync" themselves: a phone shows the name with no group heading above it.
  "workspace-cloud": {
    group: "sync",
    order: 10,
    label: "Workspace sync",
    description: "Whether this workspace syncs from this computer, and the devices it syncs with.",
  },
  members: {
    group: "sync",
    order: 20,
    label: "Members",
    description: "The people who share this workspace, their devices, and requests to join.",
  },
  cloud: {
    group: "sync",
    order: 30,
    label: "Sync overview",
    description: "How each workspace on this computer syncs.",
  },
  // Last: the group runs from the picked workspace, to this computer, to the sync service.
  computers: {
    group: "sync",
    order: 50,
    label: "Your computers",
    description:
      "Every computer signed in to your sync service. The ones that follow your update policy report their version here, and each checks signatures itself before it installs.",
    chip: "Your sync service",
  },
  "hub-registry": {
    group: "sync",
    order: 40,
    label: "Workspace list backup",
    description: "Keep the list of workspaces on your sync service, so another computer can restore it.",
  },
  machine: {
    group: "computer",
    order: 10,
    label: "General",
    description: "Your name, notifications, and how Staple runs on this computer.",
  },
  navigation: {
    group: "computer",
    order: 12,
    label: "Navigation",
    description: "The order of the workspace's pages on this computer: the rail, its narrow form, the phone's tabs and More, and the palette's Go to list.",
  },
  updates: {
    group: "computer",
    order: 15,
    label: "Updates",
    description: "The version of Staple on this computer and how it stays current.",
  },
  integrations: { group: "computer", order: 20, label: "Integrations" },
  plugins: { group: "computer", order: 25 },
  telemetry: {
    group: "computer",
    order: 30,
    label: "Usage",
    description: "The hooks that tell Staple what your agents are doing, and optional plan-limit tracking from CLIProxyAPI hubs.",
  },
  labs: {
    group: "labs",
    order: 10,
    label: "Labs",
    description: "Features you can try before they are finished. Turning one off hides it again and keeps everything it made.",
    chip: false,
  },
};

/** Whether a section's header draws the scope chip beside its name. */
export function showsScopeChip(id: string, table: Readonly<Record<string, SettingsPlacement>> = SETTINGS_PLACEMENT): boolean {
  return table[id]?.chip !== false;
}

/**
 * Old id -> current id. A deep link to an old id lands on the new section and the address is
 * rewritten in place (no history entry), `settings-ws` kept. Empty: no id has been renamed.
 */
export const SETTINGS_ID_REDIRECTS: Readonly<Record<string, string>> = {};

/**
 * Where a section the placement table does not name goes: the end of its scope's group, in the
 * registry's own order, so a category added to the registry later still shows up.
 */
export const SCOPE_FALLBACK_GROUP: Readonly<Record<SettingScope, string>> = { global: "computer", workspace: "workspace" };

const UNPLACED_ORDER = 1_000;

/** A section's place: the table's, or the fallback for its scope. */
export function placementOf(
  category: Pick<SettingCategoryView, "id" | "scope" | "order">,
  table: Readonly<Record<string, SettingsPlacement>> = SETTINGS_PLACEMENT,
  groups: readonly SettingsGroup[] = SETTINGS_GROUPS,
): SettingsPlacement {
  const placed = table[category.id];
  if (placed && groups.some((group) => group.id === placed.group)) return placed;
  // Never dropped: with no group for its scope, a section goes to the end of the last group.
  const fallback = SCOPE_FALLBACK_GROUP[category.scope];
  const group = groups.some((g) => g.id === fallback) ? fallback : (groups.at(-1)?.id ?? fallback);
  return { group, order: UNPLACED_ORDER + category.order };
}

/** Sections in nav order: group order, then placement order, then id. */
export function navOrder<T extends Pick<SettingCategoryView, "id" | "scope" | "order">>(
  categories: readonly T[],
  table: Readonly<Record<string, SettingsPlacement>> = SETTINGS_PLACEMENT,
  groups: readonly SettingsGroup[] = SETTINGS_GROUPS,
): T[] {
  const rank = (category: T) => {
    const placed = placementOf(category, table, groups);
    return { group: groups.findIndex((group) => group.id === placed.group), order: placed.order };
  };
  return [...categories].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    return ra.group - rb.group || ra.order - rb.order || a.id.localeCompare(b.id);
  });
}

/** The nav: each group with its sections, in order; a group with none is left out. */
export function settingsNav<T extends Pick<SettingCategoryView, "id" | "scope" | "order">>(
  categories: readonly T[],
  table: Readonly<Record<string, SettingsPlacement>> = SETTINGS_PLACEMENT,
  groups: readonly SettingsGroup[] = SETTINGS_GROUPS,
): { group: SettingsGroup; categories: T[] }[] {
  const ordered = navOrder(categories, table, groups);
  return groups
    .map((group) => ({ group, categories: ordered.filter((c) => placementOf(c, table, groups).group === group.id) }))
    .filter((entry) => entry.categories.length > 0);
}


/** The short word for a scope, used by a field's scope tag ("Workspace", "Global"). */
export function scopeLabel(scope: SettingCategoryView["scope"]): string {
  return scope === "workspace" ? "Workspace" : "Global";
}


/** The line beside a section's title: who the section applies to. */
export function appliesToText(scope: SettingScope, workspace: string): string {
  if (scope === "global") return "Applies to every workspace on this computer";
  return workspace ? `Applies to ${workspace} only` : "Applies to one workspace at a time";
}

/**
 * Where the two synthetic "global" client categories and the per-workspace cloud section
 * sit. Cloud (80) and Usage & budget (85) are declared in their own files; these two are
 * the sections this sheet split out of Cloud.
 */
export const HUB_REGISTRY_CATEGORY: SettingCategoryView = {
  id: "hub-registry",
  label: "Workspaces on this computer",
  description:
    "Keep the list of workspaces on this computer on your sync service, so another computer can restore or adopt it. " +
    "Stored on this computer, never in a workspace.",
  scope: "global",
  editor: "fields",
  order: 82,
};

export const WORKSPACE_CLOUD_CATEGORY: SettingCategoryView = {
  id: "workspace-cloud",
  label: "Cloud sync",
  description:
    "Whether this workspace syncs with your other devices, and the devices it syncs with. " +
    "The computer's sign-in to the sync service is Cloud account.",
  scope: "workspace",
  editor: "fields",
  order: 40,
};

export function isHubRegistryCategory(id: string | null | undefined): boolean {
  return id === HUB_REGISTRY_CATEGORY.id;
}

export function isWorkspaceCloudCategory(id: string | null | undefined): boolean {
  return id === WORKSPACE_CLOUD_CATEGORY.id;
}

/**
 * INTEGRATIONS IS THE COMPUTER'S SCREEN. The registry keeps it per workspace, because the
 * mapping it edits syncs with each workspace; but its connections belong to this computer and
 * its mapping lists every workspace, each row writing to its own. So the sheet shows it
 * across all workspaces, right after "Workspaces on this computer" (82): no workspace picker,
 * no "Applies to <workspace> only", and it opens from All workspaces.
 */
export const INTEGRATIONS_CATEGORY_ID = "integrations";
const INTEGRATIONS_PLACEMENT = { scope: "global", order: 83 } as const;

/**
 * LABS IS A CLIENT SECTION OVER BOTH SCOPES. Its computer flags live in `config.json` and its
 * workspace flags in each workspace's settings, written through `/api/labs`. The registry's
 * `labs` category (the generated `labs.<id>` keys) is not served to the shell, so this is the
 * only Labs entry. Declared `global` so it needs no
 * workspace: it opens from All workspaces, and `landingCategory` never lands on it (its group
 * is not the computer's).
 */
export const LABS_CATEGORY_ID = "labs";
export const LABS_CATEGORY: SettingCategoryView = {
  id: LABS_CATEGORY_ID,
  label: "Labs",
  description: "Features you can try before they are finished.",
  scope: "global",
  editor: "fields",
  order: 90,
};

export function isLabsCategory(id: string | null | undefined): boolean {
  return id === LABS_CATEGORY_ID;
}

/**
 * NAVIGATION: the order of the pages for this computer. Stored in `config.json` as
 * `machine.navigation` (hidden under General) and edited by a page of its own, NavigationSection.
 */
export const NAVIGATION_CATEGORY: SettingCategoryView = {
  id: "navigation",
  label: "Navigation",
  description: "The order of the workspace's pages on this computer.",
  scope: "global",
  editor: "fields",
  order: 12,
};

export function isNavigationCategory(id: string | null | undefined): boolean {
  return id === NAVIGATION_CATEGORY.id;
}

/** What a Labs deep link asks for beside the section: every workspace, and one experiment's row. */
export interface LabsRoute {
  all: boolean;
  flag: string;
}

export function readLabsRoute(search: string): LabsRoute {
  const params = new URLSearchParams(search);
  return { all: params.get(LABS_SCOPE_PARAM) === "all", flag: params.get(LABS_FLAG_PARAM) ?? "" };
}

/**
 * The href with Labs' scope set: `all` adds `labs-scope=all`, a workspace sets `settings-ws`
 * and drops it. Every other parameter survives, as `withSettingsRoute` keeps them.
 */
export function withLabsScope(href: string, scope: { all: true } | { workspace: string }): string {
  const url = new URL(href);
  if ("all" in scope) url.searchParams.set(LABS_SCOPE_PARAM, "all");
  else {
    url.searchParams.delete(LABS_SCOPE_PARAM);
    if (scope.workspace) url.searchParams.set(SETTINGS_WS_PARAM, scope.workspace);
  }
  return url.toString();
}

/** The href a request to open Labs lands on: its experiment (`labs-flag`) and, when asked, All workspaces (`labs-scope=all`). */
export function withLabsRequest(href: string, request: { flag?: string; labsAll?: true }): string {
  const flagged = withLabsFlag(href, request.flag);
  return request.labsAll ? withLabsScope(flagged, { all: true }) : flagged;
}

/** The href with Labs' experiment set (`labs-flag`), or left as it is for no flag. */
export function withLabsFlag(href: string, flag: string | undefined): string {
  if (!flag) return href;
  const url = new URL(href);
  url.searchParams.set(LABS_FLAG_PARAM, flag);
  return url.toString();
}

/** The registry plus the client's own sections (the two split out of Cloud, Members, Projects, Navigation, updates, Labs); untouched while the registry is empty. */
export function withShellCategories(categories: readonly SettingCategoryView[]): SettingCategoryView[] {
  if (categories.length === 0) return [...categories];
  const extra = [HUB_REGISTRY_CATEGORY, WORKSPACE_CLOUD_CATEGORY, MEMBERS_CATEGORY, PROJECTS_CATEGORY, NAVIGATION_CATEGORY, PLUGINS_CATEGORY, UPDATES_CATEGORY, COMPUTERS_CATEGORY, LABS_CATEGORY].filter(
    (added) => !categories.some((category) => category.id === added.id),
  );
  return navOrder(
    [...categories, ...extra].map((category) =>
      category.id === INTEGRATIONS_CATEGORY_ID ? { ...category, ...INTEGRATIONS_PLACEMENT } : category,
    ),
  );
}

/**
 * Does the selected section need a workspace that has not been chosen? Then the content
 * pane asks for one instead of rendering an editor bound to nobody (or to the first).
 */
export function needsWorkspaceChoice(category: SettingCategoryView | null, workspace: string): boolean {
  return category !== null && category.scope === "workspace" && workspace === "";
}

// ---------------------------------------------------------------- layout

/** Two panes side by side, or one at a time with a Back path. */
export type ShellLayout = "two-pane" | "stacked";
/** Which pane a stacked shell is showing. Ignored by the two-pane layout. */
export type ShellPane = "nav" | "content";
/** The dialog's size on a wide display: a centred dialog, or the whole viewport. */
export type ShellMode = "drawer" | "full";

/** Below Tailwind's `md` the two panes cannot both be usable, so the shell stacks. */
export const STACKED_QUERY = PHONE_QUERY;

export function otherShellMode(mode: ShellMode): ShellMode {
  return mode === "drawer" ? "full" : "drawer";
}

/**
 * The size this browser last chose for the sheet on a desk, so someone who works in full
 * screen is not put back in the drawer every time. Per browser, like the remembered
 * workspace; anything unreadable (private mode, a stale value) is the drawer.
 */
export const SHELL_MODE_KEY = "staple:settings-mode:v1";

const browserStorage = (): Pick<Storage, "getItem" | "setItem"> | undefined =>
  typeof localStorage === "undefined" ? undefined : localStorage;

export function loadShellMode(store: Pick<Storage, "getItem"> | undefined = browserStorage()): ShellMode {
  try {
    return store?.getItem(SHELL_MODE_KEY) === "full" ? "full" : "drawer";
  } catch {
    return "drawer";
  }
}

export function rememberShellMode(mode: ShellMode, store: Pick<Storage, "setItem"> | undefined = browserStorage()): void {
  try {
    store?.setItem(SHELL_MODE_KEY, mode);
  } catch {
    /* private mode: remembered for this sheet only */
  }
}

/**
 * The frame the dialog content gets. Full-screen and stacked share one: a narrow
 * viewport is already the whole screen, and a centred dialog inside it would only take
 * the margins away from the forms. The drawer frame is the only place the centred
 * geometry is written.
 */
export function settingsFrameClass(mode: ShellMode, layout: ShellLayout): string {
  // A phone: the whole dynamic viewport, so a collapsing browser toolbar never hides the foot.
  if (layout === "stacked") return "inset-x-0 top-0 h-dvh rounded-none";
  if (mode === "full") return "inset-0 rounded-none";
  // A desk: a preferences window — wide enough for a sidebar and a readable section beside
  // it, with the page still showing round its edges.
  return "top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 h-[min(48rem,calc(100dvh-4rem))] w-[min(72rem,calc(100vw-4rem))] rounded-xl border";
}

// ---------------------------------------------------------------- scroll memory

/**
 * One scroll offset per category, so returning to Statuses after a look at Kinds lands
 * where you left it rather than at the top of the list. A Map rather than component
 * state: it is written on the way OUT of a category and read on the way in, and nothing
 * needs to re-render when it changes.
 */
export type ScrollMemory = Map<string, number>;

export function rememberScroll(memory: ScrollMemory, category: string | null, top: number): void {
  if (category !== null) memory.set(category, top);
}

export function recallScroll(memory: ScrollMemory, category: string | null): number {
  return category === null ? 0 : (memory.get(category) ?? 0);
}

// ---------------------------------------------------------------- plain names and icons

/**
 * What a section is CALLED in the sheet. The registry's labels are the store's vocabulary
 * ("Kinds", "Workflow", "This machine"); a person looking for where to change what a task can
 * be, or how agents pick work up, reads these instead. Anything not listed keeps its label,
 * so a section added to the registry still shows up with a name.
 */
export function settingsName(category: Pick<SettingCategoryView, "id" | "label">): string {
  return SETTINGS_PLACEMENT[category.id]?.label ?? category.label;
}

/** The one line under a section's name: the placement table's, else the registry's. */
export function settingsDescription(category: Pick<SettingCategoryView, "id" | "description">): string {
  return SETTINGS_PLACEMENT[category.id]?.description ?? category.description;
}
