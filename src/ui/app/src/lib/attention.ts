/** The Inbox and every navigation count share one hub read and one decision model. */
import { createContext, use, useContext, useMemo } from "react";
import { useInboxReminders } from "./inbox-snooze";
import { rowsForWorkspace, rowWorkspaces, triageInbox } from "./inbox-triage";
import { type InboxSeen, unseenKeys } from "./inbox-seen";
import { useInboxSeen } from "./inbox-seen-store";
import { SessionContext, SessionNavContext } from "./session";
import type { AttentionList } from "./types";
import type { Resource } from "./useStaple";

/** A named owner is a routing hint, never an authorization check. An unknown viewer sees all requests. */
export function forViewer(list: AttentionList, viewer?: string): AttentionList {
  const person = viewer?.trim().toLowerCase();
  if (!person) return list;
  return {
    ...list,
    rows: list.rows.map(row => {
      const owner = row.triage?.owner?.trim();
      return owner ? { ...row, triage: { ...row.triage, mine: person === owner.toLowerCase() } } : row;
    }),
  };
}

export interface ScopedAttention {
  /** The rows in the page's scope: every workspace's, or the one workspace's. */
  list: AttentionList;
  /** Rows waiting in workspaces the page is not showing; 0 on All workspaces. */
  elsewhere: number;
}

/** `list` narrowed to workspace `ws` ("" = every workspace), and what that leaves out. */
export function scopeAttention(list: AttentionList, ws: string): ScopedAttention {
  if (ws === "") return { list, elsewhere: 0 };
  const rows = rowsForWorkspace(list.rows, ws);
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

/** Only actionable requests contribute to the badge. Read marks never enter this count. */
export function inboxBadgeForScope(
  list: AttentionList | undefined, ws: string, seen: InboxSeen, snoozed?: ReadonlyMap<string, number>,
): InboxBadge {
  if (!list) return { waiting: 0, unseen: 0 };
  const rows = triageInbox(scopeAttention(list, ws).list.rows, snoozed).needs;
  return { waiting: rows.length, unseen: unseenKeys({ rows }, seen).length };
}

/** Shared decisions count once across the hub and once in each affected workspace. */
export function useInboxDecisions() {
  const { data } = useAttentionRead();
  const snoozed = useInboxReminders();
  return useMemo(() => {
    const rows = triageInbox(data?.rows ?? [], snoozed).needs;
    const byWorkspace = rows.flatMap(row => rowWorkspaces(row).map(workspace => ({ key: row.key, workspace })));
    return { rows, byWorkspace };
  }, [data, snoozed]);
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

/** The rail's and the tab bar's Inbox mark: what waits in the page's scope, and what is new. */
export function useInboxBadge(): InboxBadge {
  const { data } = useAttentionRead();
  const ws = useScopeWorkspace();
  const seen = useInboxSeen();
  const snoozed = useInboxReminders();
  return useMemo(() => inboxBadgeForScope(data, ws, seen, snoozed), [data, ws, seen, snoozed]);
}
