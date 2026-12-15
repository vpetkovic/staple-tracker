/**
 * "WHICH WORKSPACE?" — the one answer every workspace-only action uses when the page is on
 * All workspaces.
 *
 * Creating a task, making a project and editing a workspace's statuses each need exactly
 * one workspace. On a single workspace (or with one selected in a hub) that is simply the
 * current one. On All workspaces there is no current one, and the old behaviour — quietly
 * using the first registered workspace — filed work in a place the person never chose.
 *
 * So those actions ASK, and they ask with a remembered default: the workspace this browser
 * last chose in any of those questions, or last switched to. Nothing is preselected when
 * nothing has been chosen yet (unless there is only one workspace to choose), because a
 * default the person never picked is exactly the silent first-workspace fallback again.
 */
import { currentWorkspace, isAllWorkspaces, type WorkspaceScope } from "./session";
import type { UiMode, WorkspaceRef } from "./types";

export const TARGET_WORKSPACE_KEY = "staple:target-workspace:v1";

/**
 * The last workspace scope this browser had open in hub mode (either `"all"` for
 * All workspaces, or `"workspace:<slug>"` for a specific workspace). Kept separate from
 * `TARGET_WORKSPACE_KEY` so switching to All workspaces remembers All workspaces as the
 * last opened view without forgetting which single workspace "Create task" should suggest.
 */
export const LAST_WORKSPACE_KEY = "staple:last-workspace:v1";

/** Registry key for the machine startup-workspace preference (`config.json`: `startupWorkspace`). */
export const STARTUP_WORKSPACE_SETTING = "machine.startupWorkspace";
export const STARTUP_WORKSPACE_PREFIX = "workspace:";

type Store = Pick<Storage, "getItem" | "setItem">;

const storage = (): Store | undefined => (typeof localStorage === "undefined" ? undefined : localStorage);

export function loadRememberedWorkspace(store: Pick<Storage, "getItem"> | undefined = storage()): string {
  if (!store) return "";
  try {
    return store.getItem(TARGET_WORKSPACE_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Remember a workspace the person chose. Blank is never stored: "" is not a workspace. */
export function rememberWorkspace(slug: string, store: Store | undefined = storage()): void {
  if (!store || slug === "") return;
  try {
    store.setItem(TARGET_WORKSPACE_KEY, slug);
  } catch {
    /* private mode: remembered for this page load only */
  }
}

/**
 * The workspace a workspace-only action should start on:
 *
 *   1. the page's own workspace, when it is on one;
 *   2. otherwise (All workspaces) the remembered choice, if it is still registered;
 *   3. otherwise the only workspace, when there is exactly one;
 *   4. otherwise "" — nothing chosen, and the form asks.
 *
 * Never `workspaces[0]` of several.
 */
export function defaultTargetWorkspace(scope: WorkspaceScope, remembered: string): string {
  const current = currentWorkspace(scope);
  if (current) return current.slug;
  if (!isAllWorkspaces(scope)) return "";
  if (remembered && scope.workspaces.some((workspace) => workspace.slug === remembered)) return remembered;
  if (scope.workspaces.length === 1) return scope.workspaces[0]!.slug;
  return "";
}

/** Must this action show a "which workspace" question at all? Only with more than one to choose from. */
export function asksForWorkspace(scope: WorkspaceScope): boolean {
  return scope.mode === "hub" && scope.workspaces.length > 1;
}

/** Encode a specific workspace slug as a `machine.startupWorkspace` / `LAST_WORKSPACE_KEY` value. */
export function startupWorkspaceValue(slug: string): string {
  return `${STARTUP_WORKSPACE_PREFIX}${slug}`;
}

export type ParsedStartupWorkspace =
  | { kind: "last" }
  | { kind: "all" }
  | { kind: "workspace"; slug: string };

/** Decode a `machine.startupWorkspace` setting value; unknown or missing values default to `"last"`. */
export function parseStartupWorkspace(raw: unknown): ParsedStartupWorkspace {
  if (raw === "all") return { kind: "all" };
  if (typeof raw === "string" && raw.startsWith(STARTUP_WORKSPACE_PREFIX)) {
    const slug = raw.slice(STARTUP_WORKSPACE_PREFIX.length);
    if (slug !== "") return { kind: "workspace", slug };
  }
  return { kind: "last" };
}

/**
 * The workspace scope this browser last had open in hub mode:
 * - `""` when the person last opened All workspaces;
 * - a non-empty slug when they last opened that workspace;
 * - `null` when nothing has been recorded yet (or storage is unreadable).
 */
export function loadLastWorkspace(store: Pick<Storage, "getItem"> | undefined = storage()): string | null {
  if (!store) return null;
  try {
    const raw = store.getItem(LAST_WORKSPACE_KEY);
    if (raw === null || raw === "") return null;
    if (raw === "all") return "";
    if (raw.startsWith(STARTUP_WORKSPACE_PREFIX)) {
      const slug = raw.slice(STARTUP_WORKSPACE_PREFIX.length);
      return slug !== "" ? slug : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Remember the workspace scope the person just opened in hub mode (`""` = All workspaces).
 * Prefixed with `workspace:` for named workspaces so a workspace literally called `"all"`
 * never collides with All workspaces.
 */
export function rememberLastWorkspace(slug: string, store: Store | undefined = storage()): void {
  if (!store) return;
  try {
    store.setItem(LAST_WORKSPACE_KEY, slug === "" ? "all" : startupWorkspaceValue(slug));
  } catch {
    /* private mode: remembered for this page load only */
  }
}

/**
 * WHICH WORKSPACE A FRESH HUB OPEN LANDS ON (when the address names neither a view nor a
 * workspace). Single-workspace mode always returns `""`.
 *
 *   - `"all"`: always `""` (All workspaces).
 *   - `"workspace:<slug>"`: `<slug>` when still registered in the hub, else `""`.
 *   - `"last"` (default): `lastWorkspace` when recorded (`""` for All workspaces, or a still-
 *     registered slug); otherwise the legacy `rememberedWorkspace` (`TARGET_WORKSPACE_KEY`)
 *     when still registered, so upgrading users immediately keep their last workspace;
 *     otherwise `""` (All workspaces).
 */
export function resolveStartupWorkspace(input: {
  mode: UiMode;
  workspaces: readonly WorkspaceRef[];
  preference?: unknown;
  lastWorkspace: string | null;
  rememberedWorkspace?: string;
}): string {
  if (input.mode !== "hub") return "";
  const isKnown = (slug: string) => slug !== "" && input.workspaces.some((workspace) => workspace.slug === slug);
  const parsed = parseStartupWorkspace(input.preference);
  if (parsed.kind === "all") return "";
  if (parsed.kind === "workspace") return isKnown(parsed.slug) ? parsed.slug : "";
  if (input.lastWorkspace !== null) {
    if (input.lastWorkspace === "") return "";
    return isKnown(input.lastWorkspace) ? input.lastWorkspace : "";
  }
  if (input.rememberedWorkspace && isKnown(input.rememberedWorkspace)) return input.rememberedWorkspace;
  return "";
}

/**
 * The view a fresh page opens on when its address names none: Workspaces, on a page for every
 * workspace whose list is empty (the first run lives there) or that was opened to add a folder
 * (`?add=`); otherwise null, and the page keeps the view it would have had. An address that
 * names a view or a workspace is never overridden.
 */
export function startupView(input: { mode: UiMode; workspaces: readonly WorkspaceRef[]; adding?: boolean }): "workspaces" | null {
  return input.mode === "hub" && (input.workspaces.length === 0 || input.adding === true) ? "workspaces" : null;
}

/**
 * `?add=<folder>`: bare `staple` run in a folder that is not a Git checkout opens the page for
 * every workspace with that folder as the one to add (src/commands/bare.ts). The page opens Add
 * workspace on it, which previews the folder and writes nothing until the person confirms.
 */
export const ADD_FOLDER_PARAM = "add";

/** The folder `?add=` names, or null when there is none or it is not a path from `/` or `~`. */
export function addFolderFromSearch(search: string): string | null {
  const raw = new URLSearchParams(search).get(ADD_FOLDER_PARAM)?.trim() ?? "";
  if (!raw.startsWith("/") && raw !== "~" && !raw.startsWith("~/")) return null;
  return raw;
}

/** The address with `?add=` taken out, every other parameter kept. */
export function withoutAddFolder(href: string): string {
  const url = new URL(href);
  url.searchParams.delete(ADD_FOLDER_PARAM);
  return url.pathname + url.search + url.hash;
}
