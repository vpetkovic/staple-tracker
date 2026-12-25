/**
 * SHOW VOIDED: whether the page's lists also show what a person voided (src/core/visibility.ts).
 *
 * Off every time a page loads and never saved: a voided record should not have existed, so finding
 * one is a look, not a way to work. One answer for Tasks and the plan alike. It only reads, so no
 * experiment gates it: what was voided can be found again whether or not anything may be voided.
 */
import { useSyncExternalStore } from "react";

let shown = false;
const listeners = new Set<() => void>();

export function setShowVoided(on: boolean): void {
  if (on === shown) return;
  shown = on;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useShowVoided(): boolean {
  return useSyncExternalStore(subscribe, () => shown, () => shown);
}
