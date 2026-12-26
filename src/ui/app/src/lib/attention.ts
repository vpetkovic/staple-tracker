/**
 * THE INBOX'S ROWS, read once for the whole page (`/api/attention`, every workspace on a hub)
 * and held at the root (App.tsx), like the runs in lib/runs.ts: the rail's count and the
 * Inbox page read the same answer, so they cannot disagree.
 *
 * The read is always every workspace, whichever one the page is on: the workspace switcher
 * counts each workspace's rows, and a page narrowed to one still says how much waits elsewhere.
 * The page's own rows (`scopeAttention`) and the rail's count (`inboxBadgeForScope`) are that
 * read narrowed to the chosen workspace, never a second request. It is cheap: 19ms over five
 * workspaces against 73ms for the issue list on the same hub.
 *
 * Refetched on the fingerprint poll, as every read is.
 */
import { createContext, use, useContext, useMemo } from "react";
import { useInboxCleared } from "./inbox-cleared-store";
import { type InboxSeen, unseenKeys } from "./inbox-seen";
import { useInboxSeen } from "./inbox-seen-store";
import { SessionContext, SessionNavContext } from "./session";
import type { AttentionList } from "./types";
import type { Resource } from "./useStaple";

export interface ScopedAttention {
  /** The rows in the page's scope: every workspace's, or the one workspace's. */
  list: AttentionList;
  /** Rows waiting in workspaces the page is not showing; 0 on All workspaces. */
  elsewhere: number;
}

/** `list` narrowed to workspace `ws` ("" = every workspace), and what that leaves out. */
export function scopeAttention(list: AttentionList, ws: string): ScopedAttention {
  if (ws === "") return { list, elsewhere: 0 };
  const rows = list.rows.filter((row) => row.workspace === ws);
  return {
    list: {
      rows,
      workspaces: list.workspaces.filter((workspace) => workspace === ws),
      failed: list.failed.filter((failure) => failure.workspace === ws),
      now: list.now,
    },
    elsewhere: list.rows.length - rows.length,
  };
}

/** The root's one read: every workspace's rows. */
export const AttentionContext = createContext<Resource<AttentionList> | null>(null);

export function useAttentionRead(): Resource<AttentionList> {
  const read = useContext(AttentionContext);
  if (!read) throw new Error("useAttentionRead() outside <App/>");
  return read;
}

export interface InboxBadge {
  /** Rows waiting on a person in the scope: the chosen workspace, or every one on All workspaces. */
  waiting: number;
  /** Of those, the ones this browser has not seen on the Inbox (lib/inbox-seen.ts). */
  unseen: number;
}

/**
 * The badge for workspace `ws` ("" = every workspace) from the root's read: what waits there,
 * and what of it is new. Rows whose key is in `cleared` count for neither.
 */
export function inboxBadgeForScope(
  list: AttentionList | undefined,
  ws: string,
  seen: InboxSeen,
  cleared?: ReadonlySet<string>,
): InboxBadge {
  if (!list) return { waiting: 0, unseen: 0 };
  const scoped = scopeAttention(list, ws).list.rows;
  const rows = cleared && cleared.size > 0 ? scoped.filter((row) => !cleared.has(row.key)) : scoped;
  return { waiting: rows.length, unseen: unseenKeys({ rows }, seen).length };
}

/**
 * The page's workspace, "" (every one) outside a session. Read from the session's nav half
 * where the app provides it, so typing a search does not re-render the rail or the tab bar
 * (`useSessionNav`, which throws outside a session where this does not).
 */
function useScopeWorkspace(): string {
  const nav = useContext(SessionNavContext);
  // A symbol is that context's "no provider": a component under a bare SessionContext, or none.
  return (typeof nav === "symbol" ? use(SessionContext) : nav)?.ws ?? "";
}

/** The rail's and the tab bar's Inbox mark: what waits in the page's scope, excluding cleared rows, and what is new. */
export function useInboxBadge(): InboxBadge {
  const { data } = useAttentionRead();
  const ws = useScopeWorkspace();
  const seen = useInboxSeen();
  const cleared = useInboxCleared();
  return useMemo(() => inboxBadgeForScope(data, ws, seen, cleared), [data, ws, seen, cleared]);
}
