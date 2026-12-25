/**
 * WHERE THE FLOWS PAGE IS: the workspace it draws, the flow, and the stage or ticket open beside it.
 *
 * A diagram belongs to one workspace. In a workspace's scope that is the workspace; on All workspaces the
 * page keeps one of its own, chosen from the top bar's crumb, and the page's scope stays All workspaces.
 * The crumb, the page and the address read this one store, so none of them owns it.
 */
import { useSyncExternalStore } from "react";
import { leaving } from "./leave-guard";
import { FLOWS_PARAMS } from "./session-url";
import { currentWorkspace, isAllWorkspaces, type WorkspaceScope } from "./session";

export interface FlowsPlace {
  /** The page's own workspace on All workspaces; "" until one is chosen. */
  readonly workspace: string;
  readonly flow: string | null;
  readonly stage: string | null;
  readonly ticket: string | null;
  /** The proposed version drawn in place of the published one. */
  readonly proposal: string | null;
  /** The flow's draft is being edited on the same canvas. */
  readonly mode: "edit" | null;
}

/** The page with nothing beside the diagram and nothing being edited. */
export const NOTHING_OPEN = { stage: null, ticket: null, proposal: null, mode: null } as const;

const LAST_KEY = "staple:flows:workspace:v1";

export function readFlowsPlace(search: string): FlowsPlace {
  const params = new URLSearchParams(search);
  const value = (key: string) => params.get(key)?.trim() || null;
  return {
    workspace: value(FLOWS_PARAMS.workspace) ?? "", flow: value(FLOWS_PARAMS.flow), stage: value(FLOWS_PARAMS.stage), ticket: value(FLOWS_PARAMS.ticket),
    proposal: value(FLOWS_PARAMS.proposal), mode: value(FLOWS_PARAMS.mode) === "edit" ? "edit" : null,
  };
}

/** The address with the page's place in it. `workspace` only where the page chose it for itself. */
export function withFlowsPlace(href: string, place: FlowsPlace, all: boolean): string {
  const url = new URL(href);
  for (const [name, key] of Object.entries(FLOWS_PARAMS) as [keyof FlowsPlace, string][]) {
    const value = name === "workspace" && !all ? null : place[name];
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  return url.toString();
}

let place: FlowsPlace = readFlowsPlace(typeof location === "undefined" || !/[?&]view=flows\b/.test(location.search) ? "" : location.search);
const listeners = new Set<() => void>();

/** The one way the page moves. Off a flow that is being edited it is asked about first (`lib/leave-guard.ts`). */
export function setFlowsPlace(next: Partial<FlowsPlace>): void {
  const go = () => {
    const merged = { ...place, ...next };
    if ((Object.keys(merged) as (keyof FlowsPlace)[]).every((key) => merged[key] === place[key])) return;
    if (merged.workspace && merged.workspace !== place.workspace) rememberShown(merged.workspace);
    place = merged;
    for (const listener of listeners) listener();
  };
  const { mode, flow, workspace } = { ...place, ...next };
  if (place.mode === "edit" && (mode !== "edit" || flow !== place.flow || workspace !== place.workspace)) leaving(go);
  else go();
}

/** The workspace shown from now on. What was open belongs to the one left. */
export function chooseFlowsWorkspace(workspace: string): void {
  setFlowsPlace({ workspace, flow: null, ...NOTHING_OPEN });
}

function rememberShown(workspace: string): void {
  try {
    window.localStorage.setItem(LAST_KEY, workspace);
  } catch {
    /* a per-browser preference, best effort */
  }
}

function lastWorkspace(): string {
  try {
    return (typeof window !== "undefined" && window.localStorage.getItem(LAST_KEY)) || "";
  } catch {
    return "";
  }
}

const currentFlowsPlace = (): FlowsPlace => place;

export function useFlowsPlace(): FlowsPlace {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, currentFlowsPlace, currentFlowsPlace);
}

/** Whether a flow is being edited where the page is: the shell gives its primary action's place to the editor's. */
export const useFlowsEditing = (): boolean => useFlowsPlace().mode === "edit";

/**
 * The workspace the page draws: the scope's, or on All workspaces the one chosen here, else the one last
 * shown, else the first with a ticket waiting on a person, else the first. Null while that waits on the
 * counts (`waiting` undefined).
 */
export function flowsWorkspace(scope: WorkspaceScope, chosen: string, waiting: ReadonlyMap<string, number> | undefined, last = lastWorkspace()): string | null {
  if (!isAllWorkspaces(scope)) return currentWorkspace(scope)?.slug ?? null;
  const known = [chosen, last].find((slug) => slug !== "" && scope.workspaces.some((workspace) => workspace.slug === slug));
  if (known !== undefined) return known;
  if (waiting === undefined) return null;
  return (scope.workspaces.find(({ slug }) => (waiting.get(slug) ?? 0) > 0) ?? scope.workspaces[0])?.slug ?? null;
}
