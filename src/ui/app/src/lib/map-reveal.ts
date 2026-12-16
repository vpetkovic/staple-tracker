/**
 * SHOW ON MAP — a ticket's menu (the drawer's, the record page's) takes the person to Tasks ›
 * Graph with the ticket open and the canvas framed on it (unified workflow). The session does the
 * navigation (App.tsx `showOnMap`); this holds the one fact the canvas needs once it has drawn:
 * which ticket to frame. It waits here because the canvas loads on demand and may not be mounted
 * yet when it is asked, and it is framed once.
 */
import { useSyncExternalStore } from "react";

let pending: string | null = null;
const listeners = new Set<() => void>();

/** Frame this ticket the next time Tasks › Graph has it on its canvas. */
export function requestMapReveal(ref: string): void {
  pending = ref;
  for (const listener of listeners) listener();
}

/** Framed: forget it, so a later visit to the graph frames as it always does. */
export function clearMapReveal(): void {
  if (pending === null) return;
  pending = null;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The ticket waiting to be framed, or null. */
export function useMapReveal(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => pending,
    () => null,
  );
}
