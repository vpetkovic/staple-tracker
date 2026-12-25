/**
 * WHAT IS CLEARED FROM THE INBOX, for this browser: the rows a person marked as read. A cleared
 * row leaves the Inbox's Unread list for its Cleared list, and comes back with Mark as unread.
 *
 * Clearing is private to the browser and changes nothing on the server: the ticket still waits,
 * `staple attention` still lists it, and Dismiss (which the server records) stays its own act.
 *
 * Kept as row keys (`<workspace>/<kind>/<id>`), like lib/inbox-seen.ts, and dropped by the same
 * rule: a key the list no longer holds is forgotten, so a row that leaves and comes back (a gate
 * sent back and submitted again, a ticket that re-enters review) is unread again. Only the
 * workspaces the read covered are judged: one that could not be read keeps its keys.
 *
 * Kept in localStorage (`staple:inbox-cleared:v1`) by lib/inbox-cleared-store.ts. Pure and
 * tested (inbox-cleared.test.ts).
 */
import type { AttentionList } from "./types";

export const INBOX_CLEARED_KEY = "staple:inbox-cleared:v1";

export interface InboxCleared {
  /** Row keys this browser cleared, each once. */
  cleared: string[];
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

export function loadInboxCleared(storage: Storage | null): InboxCleared {
  try {
    const raw = storage?.getItem(INBOX_CLEARED_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<InboxCleared> | null) : null;
    if (parsed && Array.isArray(parsed.cleared)) {
      return { cleared: [...new Set(parsed.cleared.filter((key): key is string => typeof key === "string"))] };
    }
  } catch {
    // A corrupt value reads as nothing cleared and is replaced at the next save.
  }
  return { cleared: [] };
}

export function saveInboxCleared(storage: Storage | null, state: InboxCleared): void {
  try {
    storage?.setItem(INBOX_CLEARED_KEY, JSON.stringify(state));
  } catch {
    // Private mode or a full quota: what was cleared still holds for this page's life.
  }
}

/** `state` with `keys` cleared. The same object when nothing changes. */
export function withInboxCleared(state: InboxCleared, keys: readonly string[]): InboxCleared {
  const next = new Set([...state.cleared, ...keys]);
  return next.size === state.cleared.length ? state : { cleared: [...next] };
}

/** `state` with `keys` unread again. The same object when nothing changes. */
export function withoutInboxCleared(state: InboxCleared, keys: readonly string[]): InboxCleared {
  const restored = new Set(keys);
  const cleared = state.cleared.filter((key) => !restored.has(key));
  return cleared.length === state.cleared.length ? state : { cleared };
}

/** After a read: drops the keys of rows gone from the workspaces it read. The same object when nothing changes. */
export function reconciledInboxCleared(state: InboxCleared, list: AttentionList): InboxCleared {
  const failed = new Set(list.failed.map((failure) => failure.workspace));
  const judged = new Set(list.workspaces.filter((workspace) => !failed.has(workspace)));
  const present = new Set(list.rows.map((row) => row.key));
  const cleared = state.cleared.filter((key) => present.has(key) || !judged.has(key.slice(0, key.indexOf("/"))));
  return cleared.length === state.cleared.length ? state : { cleared };
}
