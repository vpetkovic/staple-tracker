import { useSyncExternalStore } from "react";
import { browserStorage } from "@/views/plan/plan-memory";
import type { AttentionList } from "./types";

const STORAGE_KEY = "staple:inbox-reminders:v1";

/** A reminder belongs to an exact request in this browser. It never changes a ticket or a run. */
export function createInboxReminders(storage?: Pick<Storage, "getItem" | "setItem">) {
  function read() {
    const active = new Map<string, number>();
    try {
      const saved = JSON.parse(storage?.getItem(STORAGE_KEY) ?? "{}");
      for (const [key, until] of Object.entries(saved)) {
        if (typeof until === "number" && Number.isFinite(until) && until > Date.now()) active.set(key, until);
      }
    } catch { /* Storage can be disabled or corrupt. */ }
    return active;
  }

  let reminders = read();
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule() {
    clearTimeout(timer);
    if (!listeners.size || !reminders.size) return;
    const delay = Math.min(...reminders.values()) - Date.now();
    timer = setTimeout(expire, Math.max(0, Math.min(delay, 2_147_483_647)));
  }
  function publish(next: Map<string, number>, persist: boolean) {
    reminders = next;
    if (persist) {
      try { storage?.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(next))); }
      catch { /* Keep the reminder for this tab. */ }
    }
    schedule();
    listeners.forEach(listener => listener());
  }
  function expire() {
    const now = Date.now();
    const active = new Map([...reminders].filter(([, until]) => until > now));
    if (active.size < reminders.size) publish(active, true);
    else schedule();
  }
  function reload() { publish(read(), false); }
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) reload();
  };
  return {
    snapshot: (): ReadonlyMap<string, number> => reminders,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        if (typeof window !== "undefined") {
          window.addEventListener("storage", onStorage);
          window.addEventListener("focus", expire);
        }
        schedule();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        clearTimeout(timer);
        if (typeof window !== "undefined") {
          window.removeEventListener("storage", onStorage);
          window.removeEventListener("focus", expire);
        }
      };
    },
    reload,
    change(keys: string[], until: number | null) {
      const next = new Map(reminders);
      for (const key of keys) {
        if (until !== null && Number.isFinite(until) && until > Date.now()) next.set(key, until);
        else next.delete(key);
      }
      publish(next, true);
    },
    reconcile(list: AttentionList) {
      if (!reminders.size) return;
      const read = new Set(list.workspaces);
      for (const failure of list.failed) read.delete(failure.workspace);
      const live = new Set(list.rows.map(row => row.key));
      const next = new Map(reminders);
      for (const key of reminders.keys()) {
        if (!live.has(key) && read.has(key.split("/", 1)[0]!)) next.delete(key);
      }
      if (next.size !== reminders.size) publish(next, true);
    },
  };
}

export const inboxReminders = createInboxReminders(browserStorage());
export function useInboxReminders() {
  return useSyncExternalStore(inboxReminders.subscribe, inboxReminders.snapshot, inboxReminders.snapshot);
}
