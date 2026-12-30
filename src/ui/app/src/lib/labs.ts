/**
 * WHICH EXPERIMENTS ARE ON, AS THE PAGE GATES ON THEM.
 *
 * The bootstrap carries every experiment's effective value, `id -> on`: this computer's and each
 * workspace's (`Bootstrap.labs`). It is refetched with the bootstrap on `session.version`, so a
 * flag flipped from Settings, the CLI, another tab or a sync re-gates the page within one poll.
 * Nothing here reads a setting or `/api/labs`: what a flag is called and what it keeps is the
 * Labs report's (`settings/labs/labs-store.ts`), read only while a gated view is on screen.
 *
 * Every read fails closed. No map, a workspace the map does not name, or an id it does not
 * carry reads as off: a page never shows an experiment's surface on a guess.
 *
 * ── A view behind an experiment ─────────────────────────────────────────────────────────
 *
 * `VIEW_GATES` names the views that exist because of an experiment, `view -> { flag, scope }`.
 * An adopter adds its view to `lib/session.ts`, its flag
 * to `src/core/labs-registry.ts` (with the `ui` surface), and one entry here, naming the flag's
 * scope as the registry does (`lib/labs.test.ts` checks every entry against the registry). From
 * then on the view follows its flag (`viewGate`): the rail, the More sheet and the palette list
 * it while it is on in at least one workspace in scope; the top bar draws its stage tag beside
 * the page's name; on All workspaces with the flag on in some workspaces a slim line names the
 * ones left out; and a link to it while it is off renders the locked state in place, never a
 * redirect. A gated view is never one of the phone's tabs, even while its experiment is on: a tab
 * that comes and goes moves the others under a thumb. So any view may be gated but Inbox, which
 * always leads the tabs.
 *
 * The view's own duty: on All workspaces it shows only the workspaces where its experiment is
 * on. `useGatedWorkspaces()` answers them (null when nothing is narrowed); the line under the
 * top bar promises the rest are not shown.
 */
import { createContext, use, useMemo } from "react";
import { ALL_WORKSPACES_VIEWS, currentWorkspace, navOrder, tabViews, useSessionNav, viewControls, viewOffered, type ViewControls, type ViewName, type WorkspaceScope } from "./session";
import type { Bootstrap } from "./types";

/** `Bootstrap.labs`: effective values, `id -> on`, for this computer and each workspace served. */
export type LabsMap = NonNullable<Bootstrap["labs"]>;

/** A view an experiment owns: the flag, and its scope as the registry declares it. */
export interface ViewGateEntry {
  readonly flag: string;
  readonly scope: "computer" | "workspace";
}

/** The views an experiment owns. */
const VIEW_GATES: Partial<Record<ViewName, ViewGateEntry>> = { pages: { flag: "pages", scope: "computer" } };

/** The gate on a view, or undefined for a view that is part of Staple. */
export function viewGateFor(view: ViewName): ViewGateEntry | undefined {
  return VIEW_GATES[view];
}

/** The flag a view is gated by, or undefined for a view that is part of Staple. */
export function viewGateFlag(view: ViewName): string | undefined {
  return VIEW_GATES[view]?.flag;
}

/** Every view gate, `view -> { flag, scope }`. */
export function viewGates(): Partial<Record<ViewName, ViewGateEntry>> {
  return { ...VIEW_GATES };
}

/** The table's rule: a gated view is not one of the phone's tabs, which only Inbox can break (`tabViews`). Throws naming the entry. */
export function assertViewGatesConsistent(gates: Partial<Record<ViewName, ViewGateEntry>> = VIEW_GATES): void {
  const tabs = tabViews(navOrder(), (view) => gates[view] === undefined);
  for (const view of Object.keys(gates) as ViewName[]) {
    if (tabs.includes(view)) throw new Error(`labs: view "${view}" is always on the phone's tab bar and cannot be gated`);
  }
}

/**
 * TEST ONLY: gate a view by a (fixture) flag in this page. Refused outside a test run, as
 * `registerFeatureGate` is on the server: a shipped gate is an entry in `VIEW_GATES` above.
 * Judged by the table's rules. Answers a function that takes the gate back out.
 */
export function registerViewGate(view: ViewName, flag: string, scope: ViewGateEntry["scope"] = "workspace"): () => void {
  if (import.meta.env.MODE !== "test") throw new Error("labs: registerViewGate is for tests; a shipped gate is declared in lib/labs.ts");
  if (VIEW_GATES[view] !== undefined) throw new Error(`labs: view "${view}" is already gated by "${VIEW_GATES[view].flag}"`);
  assertViewGatesConsistent({ ...VIEW_GATES, [view]: { flag, scope } });
  VIEW_GATES[view] = { flag, scope };
  return () => {
    delete VIEW_GATES[view];
  };
}

/** A flag's scope as the map says: in this computer's half, or else a workspace flag. */
export function labScope(labs: LabsMap | undefined, id: string): "computer" | "workspace" {
  return labs && Object.hasOwn(labs.computer, id) ? "computer" : "workspace";
}

/**
 * Is experiment `id` in effect? A computer flag reads this computer's value whatever `ws` is. A
 * workspace flag reads `ws`'s; with `ws` empty (All workspaces) it is on when it is on in any
 * workspace served. Anything the map does not carry is off.
 */
export function labEnabled(labs: LabsMap | undefined, id: string, ws = ""): boolean {
  if (!labs) return false;
  if (labScope(labs, id) === "computer") return labs.computer[id] === true;
  if (ws) return labs.workspaces[ws]?.[id] === true;
  return Object.values(labs.workspaces).some((flags) => flags[id] === true);
}

/** Where a gated view stands in the page's scope. */
export type ViewGate =
  /** Not behind an experiment. */
  | { state: "open" }
  /** Its experiment is on everywhere in scope: the view, with its stage tag. */
  | { state: "on"; flag: string }
  /** All workspaces, on in some: the view shows `on` and names `skipped` in one line. */
  | { state: "mixed"; flag: string; on: string[]; skipped: string[] }
  /** Off on this computer. */
  | { state: "off"; flag: string; scope: "computer" }
  /**
   * Off in the workspace in scope (`ws`), or in every workspace (`ws` null, All workspaces).
   * `onElsewhere`: the other workspaces this page serves where it is on.
   */
  | { state: "off"; flag: string; scope: "workspace"; ws: string | null; onElsewhere: string[] };

export type OffGate = Extract<ViewGate, { state: "off" }>;

const OPEN: ViewGate = { state: "open" };

/**
 * Where `view` stands for the page's scope: one workspace (the one chosen, or the only one a
 * window serves), or every workspace in the page's own order (All workspaces).
 */
export function viewGate(labs: LabsMap | undefined, view: ViewName, scope: WorkspaceScope): ViewGate {
  const gate = VIEW_GATES[view];
  if (gate === undefined) return OPEN;
  const { flag } = gate;
  // The scope is the table's, so a page with no map still says where the experiment lives.
  if (gate.scope === "computer") return labs?.computer[flag] === true ? { state: "on", flag } : { state: "off", flag, scope: "computer" };
  const here = currentWorkspace(scope)?.slug ?? null;
  const served = scope.workspaces.map((workspace) => workspace.slug);
  const on = served.filter((slug) => labEnabled(labs, flag, slug));
  if (here !== null) {
    if (labEnabled(labs, flag, here)) return { state: "on", flag };
    return { state: "off", flag, scope: "workspace", ws: here, onElsewhere: on.filter((slug) => slug !== here) };
  }
  if (on.length === 0) return { state: "off", flag, scope: "workspace", ws: null, onElsewhere: [] };
  if (on.length === served.length) return { state: "on", flag };
  return { state: "mixed", flag, on, skipped: served.filter((slug) => !on.includes(slug)) };
}

/**
 * The views the navigation does not list: a gated view whose experiment is off everywhere in
 * scope, and on a page opened for one workspace the views only a page for every workspace has
 * (`viewOffered`: Workspaces).
 */
export function hiddenViews(labs: LabsMap | undefined, scope: WorkspaceScope): ReadonlySet<ViewName> {
  const hidden = new Set<ViewName>();
  for (const view of Object.keys(VIEW_GATES) as ViewName[]) if (viewGate(labs, view, scope).state === "off") hidden.add(view);
  for (const view of ALL_WORKSPACES_VIEWS) if (!viewOffered(view, scope.mode)) hidden.add(view);
  return hidden;
}

/** "a", "a and b", "a, b and c". */
export function listWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** The page's experiments: the map, whether one is on, where a view stands, and what the navigation leaves out. */
export function useLabs(): {
  labs: LabsMap | undefined;
  labEnabled: (id: string, ws?: string) => boolean;
  viewGate: (view: ViewName) => ViewGate;
  hiddenViews: ReadonlySet<ViewName>;
} {
  const session = useSessionNav();
  const { labs, mode, ws, workspaces } = session;
  return useMemo(() => {
    const scope = { mode, ws, workspaces };
    return {
      labs,
      labEnabled: (id: string, inWs?: string) => labEnabled(labs, id, inWs ?? currentWorkspace(scope)?.slug ?? ""),
      viewGate: (view: ViewName) => viewGate(labs, view, scope),
      hiddenViews: hiddenViews(labs, scope),
    };
  }, [labs, mode, ws, workspaces]);
}

const NO_CONTROLS: ViewControls = { arrange: false, filter: false, done: false, voided: false };

/**
 * The header controls the view on screen honours (`viewControls`), or none while it is locked: a
 * filter over a page that shows no rows is a control that does nothing.
 */
export function useViewControls(): ViewControls {
  const session = useSessionNav();
  const locked = useLabs().viewGate(session.view).state === "off";
  return locked ? NO_CONTROLS : viewControls(session.view);
}

/**
 * The workspaces a gated view shows on All workspaces while its experiment is on in some only,
 * or null when nothing is narrowed (one workspace, a view part of Staple, or on everywhere).
 * Provided by `GatedView`; a gated view filters what it reads by it.
 */
export const GatedWorkspacesContext = createContext<readonly string[] | null>(null);

export function useGatedWorkspaces(): readonly string[] | null {
  return use(GatedWorkspacesContext);
}
