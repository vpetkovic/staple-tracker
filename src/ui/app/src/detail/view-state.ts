import { useCallback, useSyncExternalStore } from "react";

export type ActivityOrder = "newest" | "oldest";
export const ACTIVITY_ORDER_KEY = "staple:activity-order";

export interface TicketViewState {
  activity: { filter: "all" | "comments" | "status" | "docs"; order: ActivityOrder };
  connections: { lens: "list" | "map" };
  documents: { selectedKey?: string; mode?: "read" | "history" };
  files: { filter?: string };
}

export type TicketViewPatch = { [K in keyof TicketViewState]?: Partial<TicketViewState[K]> };

// Inactive tabs unmount. Only the order follows the person across tickets and page loads.
const tickets = new Map<string, TicketViewState>();
const listeners = new Set<() => void>();
let orderPref: ActivityOrder | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function notify() {
  for (const listener of listeners) listener();
}

export function readActivityOrder(): ActivityOrder {
  try {
    return window.localStorage.getItem(ACTIVITY_ORDER_KEY) === "oldest" ? "oldest" : "newest";
  } catch {
    return "newest";
  }
}

function currentOrder(): ActivityOrder {
  return orderPref ??= readActivityOrder();
}

export function writeActivityOrder(order: ActivityOrder): void {
  orderPref = order;
  try {
    window.localStorage.setItem(ACTIVITY_ORDER_KEY, order);
  } catch {
    // Keep the preference for this visit even when storage is unavailable.
  }
  notify();
}

export function useActivityOrderPref() {
  const order = useSyncExternalStore(subscribe, currentOrder, currentOrder);
  return [order, writeActivityOrder] as const;
}

export function getTicketViewState(workspace: string, issueId: string): TicketViewState {
  const key = `${workspace}:${issueId}`;
  const saved = tickets.get(key);
  const order = currentOrder();
  if (saved?.activity.order === order) return saved;
  // Keep snapshots stable between updates, including after another ticket changes the order.
  const state: TicketViewState = saved
    ? { ...saved, activity: { ...saved.activity, order } }
    : { activity: { filter: "all", order }, connections: { lens: "list" }, documents: {}, files: {} };
  tickets.set(key, state);
  return state;
}

export function setTicketViewState(workspace: string, issueId: string, patch: TicketViewPatch): void {
  const state = getTicketViewState(workspace, issueId);
  tickets.set(`${workspace}:${issueId}`, {
    activity: { ...state.activity, ...patch.activity },
    connections: { ...state.connections, ...patch.connections },
    documents: { ...state.documents, ...patch.documents },
    files: { ...state.files, ...patch.files },
  });
  if (patch.activity?.order) writeActivityOrder(patch.activity.order);
  else notify();
}

/** Reset one ticket or end the visit. The person's persisted choice survives either. */
export function resetTicketViewState(...ticket: [] | [workspace: string, issueId: string]): void {
  if (ticket.length) tickets.delete(`${ticket[0]}:${ticket[1]}`);
  else {
    tickets.clear();
    orderPref = undefined;
  }
  notify();
}

export function useTicketViewState(workspace: string, issueId: string) {
  const snapshot = () => getTicketViewState(workspace, issueId);
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);
  const update = useCallback((patch: TicketViewPatch) => setTicketViewState(workspace, issueId, patch), [workspace, issueId]);
  return [state, update] as const;
}
