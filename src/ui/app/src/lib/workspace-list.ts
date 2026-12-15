/**
 * This computer's list of workspaces, as the shell's navigation reads it: which ones need
 * attention (the Workspaces row's amber mark, the switcher's "Manage workspaces" mark, the
 * palette's Locate commands) and which ones just left the list (the removal notice).
 *
 * ONE READ PER LIST VERSION, NEVER ON THE POLL. The list is `GET /api/cloud/workspaces`, which is
 * built from files only (the list itself, each workspace's `repository.json`, the connection
 * records) and opens no workspace database. It is asked once when a page for every workspace
 * first needs it and again only when the list's digest (`registryVersion`, carried by
 * `/api/bootstrap` and the poll) changes, so a quiet page asks nothing. Held in a module so the
 * rail, the switcher, the palette and the notice agree without each asking.
 *
 * A page opened for one workspace has no list to manage: nothing here is asked there.
 *
 * WHAT LEFT. Two reads in a row are compared: a workspace on the first and not on the second was
 * removed from the list (in this tab, another tab, or by `staple hub unregister`). A workspace
 * whose folder went missing is still on the list, so it is not "removed"; it needs attention.
 */
import { useEffect, useSyncExternalStore } from "react";
import { getCloudWorkspaces } from "./api";
import type { HubWorkspaceReport } from "./types";

/** What the shell keeps of each row. */
export type ListedWorkspace = Pick<HubWorkspaceReport, "slug" | "prefix" | "path" | "kind" | "available">;

interface ListState {
  /** The list version the rows were read at; undefined before the first read. */
  version: string | null | undefined;
  rows: readonly ListedWorkspace[] | null;
}

let state: ListState = { version: undefined, rows: null };
let reading: string | null | undefined;
const listeners = new Set<() => void>();
const removalListeners = new Set<(removed: readonly ListedWorkspace[]) => void>();

function publish(next: ListState): void {
  state = next;
  for (const listener of listeners) listener();
}

/** The rows of `before` that are not on `after`: removed from the list. */
export function removedWorkspaces(before: readonly ListedWorkspace[], after: readonly ListedWorkspace[]): ListedWorkspace[] {
  const still = new Set(after.map((row) => row.slug));
  return before.filter((row) => !still.has(row.slug));
}

/** The rows that need a person: listed, and not on this computer where the list says (a missing folder, a row another device listed). */
export function attentionWorkspaces(rows: readonly ListedWorkspace[] | null): ListedWorkspace[] {
  return (rows ?? []).filter((row) => !row.available);
}

/** "2 need attention", "1 needs attention"; null at none. */
export function attentionWords(count: number): string | null {
  if (count <= 0) return null;
  return `${count} ${count === 1 ? "needs" : "need"} attention`;
}

/**
 * The folder a workspace lives in, from its database path: the folder that holds `.staple` (or
 * the older `.tasks`). Null for a workspace without a folder, kept in Staple's own folder.
 */
export function workspaceFolderOf(dbPath: string): string | null {
  const match = /^(.*?)[\\/](?:\.staple[\\/]staple\.db|\.tasks[\\/]tasks\.db)$/.exec(dbPath);
  if (!match) return null;
  return match[1] === "" ? "/" : match[1]!;
}

function project(row: HubWorkspaceReport): ListedWorkspace {
  return { slug: row.slug, prefix: row.prefix, path: row.path, kind: row.kind, available: row.available };
}

/** Read the list for `version`, unless it was read (or is being read) at that version already. */
export function readWorkspaceList(version: string | null): Promise<void> {
  if (state.version === version || reading === version) return Promise.resolve();
  reading = version;
  return getCloudWorkspaces().then(
    (report) => {
      // A newer version was asked for while this one was in flight: its answer is the one that counts.
      if (reading !== version) return;
      reading = undefined;
      const rows = report.workspaces.map(project);
      const before = state.rows;
      publish({ version, rows });
      if (before) {
        const removed = removedWorkspaces(before, rows);
        if (removed.length > 0) for (const listener of removalListeners) listener(removed);
      }
    },
    () => {
      // A failed read is asked again at the next version; what was on screen stays.
      if (reading === version) reading = undefined;
    },
  );
}

/** For tests and screenshots: set what the store holds. */
export function setWorkspaceList(rows: readonly ListedWorkspace[] | null, version: string | null = null): void {
  reading = undefined;
  publish({ version, rows });
}

/** Hear the workspaces that left the list between two reads. Returns the unsubscribe. */
export function onWorkspacesRemoved(listener: (removed: readonly ListedWorkspace[]) => void): () => void {
  removalListeners.add(listener);
  return () => removalListeners.delete(listener);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The list, read at `registryVersion` on a page for every workspace (`hub`), and nothing on a page
 * for one. Null until the first read answers.
 */
export function useWorkspaceList({ hub, registryVersion }: { hub: boolean; registryVersion: string | null | undefined }): readonly ListedWorkspace[] | null {
  const version = registryVersion ?? null;
  useEffect(() => {
    if (hub) void readWorkspaceList(version);
  }, [hub, version]);
  const rows = useSyncExternalStore(subscribe, () => state.rows, () => state.rows);
  return hub ? rows : null;
}
