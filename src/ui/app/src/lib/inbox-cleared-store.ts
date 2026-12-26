/**
 * ONE Inbox "cleared" list per tab (lib/inbox-cleared.ts), persisted in localStorage; another
 * tab's change arrives through the `storage` event. The root reconciles it after every read; the
 * Inbox page clears and restores.
 *
 * The tab listens for as long as it lives, not only while something is subscribed: the root
 * writes after a read, and a tab that had missed another's change would write over it.
 */
import { useSyncExternalStore } from "react";
import {
  INBOX_CLEARED_KEY,
  type InboxCleared,
  loadInboxCleared,
  reconciledInboxCleared,
  saveInboxCleared,
  withInboxCleared,
  withoutInboxCleared,
} from "./inbox-cleared";
import type { AttentionList } from "./types";

const storage = (): Storage | null => (typeof localStorage === "undefined" ? null : localStorage);

let state: InboxCleared | null = null;
/** `state` as the set readers ask; built once per state, so an unchanged list is the same set. */
let keys: ReadonlySet<string> | null = null;
const listeners = new Set<() => void>();

function current(): InboxCleared {
  state ??= loadInboxCleared(storage());
  return state;
}

function replace(next: InboxCleared): void {
  state = next;
  keys = null;
  for (const listener of listeners) listener();
}

function set(next: InboxCleared): void {
  if (next === state) return;
  saveInboxCleared(storage(), next);
  replace(next);
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (event: StorageEvent) => {
    if (event.key === null || event.key === INBOX_CLEARED_KEY) replace(loadInboxCleared(storage()));
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The keys of the rows this browser cleared. The same set until one changes. */
export function inboxClearedSet(): ReadonlySet<string> {
  const { cleared } = current();
  keys ??= new Set(cleared);
  return keys;
}

export function useInboxCleared(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, inboxClearedSet, inboxClearedSet);
}

export function markInboxCleared(rows: readonly string[]): void {
  set(withInboxCleared(current(), rows));
}

export function markInboxUnread(rows: readonly string[]): void {
  set(withoutInboxCleared(current(), rows));
}

/** After a read of `/api/attention` (every workspace): drop the rows gone. */
export function reconcileInboxCleared(list: AttentionList): void {
  set(reconciledInboxCleared(current(), list));
}
