/**
 * The Workspaces page's read: `GET /api/hub/workspaces`, every workspace on this computer's list
 * with its state here (location, sync, open tasks, last activity).
 *
 * NEVER ON THE POLL. Asked when the page opens (unless nothing moved since the last read: the
 * page's data version is the one it was read at) and again while it is open only when the list's
 * digest (`registryVersion`, carried by `/api/bootstrap` and the poll) changes; a change made on
 * the page refreshes the page, which carries the new digest. So counts are as fresh as the visit,
 * and a page left open asks nothing per poll. Held in a module, so coming back draws what was
 * read at once while the new read is under way.
 *
 * A page opened for one workspace has no list to manage: nothing here is asked there.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { getWorkspaceInventory } from "./api";
import type { WorkspaceInventory } from "./types";

interface InventoryState {
  version: string | null | undefined;
  /** The page's data version (`useDataVersion`) the read was asked at. */
  data: number | undefined;
  report: WorkspaceInventory | null;
  error: string | null;
}

let state: InventoryState = { version: undefined, data: undefined, report: null, error: null };
let reading: string | null | undefined;
const listeners = new Set<() => void>();

function publish(next: InventoryState): void {
  state = next;
  for (const listener of listeners) listener();
}

/**
 * Read the inventory for list `version`, unless it was read (or is being read) at that version
 * already; `opening` (the page just opened, at data version `data`) reads again when the data
 * moved since the last read.
 */
export function readWorkspaceInventory(version: string | null, data?: number, opening = false): Promise<void> {
  const key = `${version ?? ""}#${opening ? (data ?? "") : (state.data ?? "")}`;
  const held = `${state.version ?? ""}#${state.data ?? ""}`;
  if ((state.version !== undefined && key === held) || reading === key) return Promise.resolve();
  reading = key;
  return getWorkspaceInventory().then(
    (report) => {
      // A newer read was asked for while this one was in flight: its answer is the one that counts.
      if (reading !== key) return;
      reading = undefined;
      publish({ version, data: data ?? state.data, report, error: null });
    },
    (error: unknown) => {
      if (reading !== key) return;
      reading = undefined;
      // What was on screen stays; the page says the read failed only when it has nothing to show.
      publish({ ...state, error: error instanceof Error ? error.message : String(error) });
    },
  );
}

/** For tests and screenshots: set what the store holds. */
export function setWorkspaceInventory(report: WorkspaceInventory | null, version: string | null = null): void {
  reading = undefined;
  publish({ version, data: undefined, report, error: null });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The inventory on a page for every workspace (`hub`): read when the page opens at data version
 * `data` (if it moved), then at each `registryVersion`. Null until the first read answers.
 */
export function useWorkspaceInventory({ hub, registryVersion, data }: { hub: boolean; registryVersion: string | null | undefined; data: number }): {
  report: WorkspaceInventory | null;
  error: string | null;
} {
  const version = registryVersion ?? null;
  const dataRef = useRef(data);
  dataRef.current = data;
  const opened = useRef(false);
  useEffect(() => {
    if (!hub) return;
    const opening = !opened.current;
    opened.current = true;
    void readWorkspaceInventory(version, dataRef.current, opening);
  }, [hub, version]);
  const snapshot = useSyncExternalStore(subscribe, () => state, () => state);
  return hub ? { report: snapshot.report, error: snapshot.error } : { report: null, error: null };
}
