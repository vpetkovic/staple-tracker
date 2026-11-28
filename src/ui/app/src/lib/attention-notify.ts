/**
 * THE INBOX NOTIFICATION: a desktop notification an open page raises when the attention list
 * (lib/attention.ts) gains a row, while `machine.attentionNotifications` is on. Off by default.
 * The Inbox stays the record; the notification only taps the shoulder, and nothing here
 * changes what the list holds.
 *
 * WHAT IS NEWS. A row is announced once, keyed by its row key (`<workspace>/<kind>/<id>`: the
 * ticket and the kind of row), and the keys announced are kept in localStorage
 * (`staple:attention-notified:v1`) with the Inbox's own seen-list rules (lib/inbox-seen.ts):
 *
 *  - The first read after the setting is on is the baseline, not news: turning it on does not
 *    announce everything already waiting.
 *  - A poll, a reload, or a second tab that reads the same rows announces nothing. Every tab
 *    reads and writes the stored list in one step under a Web Lock, so two tabs polling at once
 *    do not both announce; each notification also carries the row key as its `tag`, so a
 *    browser without locks replaces a duplicate rather than stacking it.
 *  - A row that leaves (answered, dismissed) is forgotten, so if it comes back it is news again.
 *    A workspace the read could not reach keeps its keys.
 *  - Turning the setting off forgets the list, so turning it on again starts a new baseline.
 *
 * A row is counted as announced even when the browser does not let the page notify (no
 * permission yet, or none to give), so granting permission later does not release a backlog.
 */
import { loadInboxSeen, reconciledInboxSeen, saveInboxSeen, unseenKeys, withInboxSeen, type InboxSeen } from "./inbox-seen";
import type { AttentionList, AttentionRow } from "./types";

export const ATTENTION_NOTIFIED_KEY = "staple:attention-notified:v1";

/** The registry key of the on/off setting (a global, this-computer setting). */
export const ATTENTION_NOTIFICATIONS_SETTING = "machine.attentionNotifications";

/** The Web Lock every tab plans under, so two tabs do not announce the same row. */
export const ATTENTION_NOTIFY_LOCK = "staple:attention-notify";

const NOT_STARTED: InboxSeen = { started: false, seen: [] };

export interface NotifyPlan {
  /** The rows to announce, in the list's order. */
  notify: AttentionRow[];
  /** The announced list after this read; the same object when nothing changed. */
  next: InboxSeen;
}

/** What one read of every workspace's rows announces, with the setting on. */
export function planAttentionNotifications(state: InboxSeen, list: AttentionList): NotifyPlan {
  const reconciled = reconciledInboxSeen(state, list);
  if (!state.started) return { notify: [], next: reconciled };
  const fresh = new Set(unseenKeys(list, reconciled));
  return { notify: list.rows.filter((row) => fresh.has(row.key)), next: withInboxSeen(reconciled, [...fresh]) };
}

export interface AttentionNotice {
  title: string;
  body: string;
  /** The row key: a browser replaces a notification with the same tag rather than adding one. */
  tag: string;
}

/** "APP-12 · In review", then the row's own line. A row with no ticket names itself. */
export function attentionNotice(row: AttentionRow, showWorkspace: boolean): AttentionNotice {
  const subject = row.ref ?? row.title;
  const body = row.ref ? row.title : row.detail;
  return {
    title: `${subject} · ${row.label}`,
    body: showWorkspace ? `${body} (${row.workspace})` : body,
    tag: row.key,
  };
}

/** The setting's effective value: on, off, or not known yet (before the settings read). */
export function notificationsSetting(value: unknown): "on" | "off" | "unknown" {
  if (value === true) return "on";
  if (value === false) return "off";
  return "unknown";
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

/**
 * The stored list, read and written in one step. `memory` keeps the list for the page's life
 * when storage is unavailable (private mode), so a page that cannot store still dedupes.
 */
export function createNotifiedStore(storage: () => Storage | null) {
  let memory: InboxSeen = NOT_STARTED;
  const read = (): InboxSeen => {
    const stored = loadInboxSeen(storage(), ATTENTION_NOTIFIED_KEY);
    return stored.started ? stored : memory;
  };
  const write = (next: InboxSeen): void => {
    memory = next;
    saveInboxSeen(storage(), next, ATTENTION_NOTIFIED_KEY);
  };
  return {
    /** With the setting on: the rows this read announces, recorded as announced. */
    plan(list: AttentionList): AttentionRow[] {
      const state = read();
      const { notify, next } = planAttentionNotifications(state, list);
      if (next !== state) write(next);
      return notify;
    },
    /** With the setting off: forget what was announced. */
    forget(): void {
      if (!memory.started && !loadInboxSeen(storage(), ATTENTION_NOTIFIED_KEY).started) return;
      write(NOT_STARTED);
    },
  };
}

export type NotifiedStore = ReturnType<typeof createNotifiedStore>;

/** What this page may do with desktop notifications. `unsupported`: no Notification API here. */
export type NotifyPermission = "granted" | "denied" | "default" | "unsupported";

/** The browser's half, injected so the decision can be tested without one. */
export interface NotificationApi {
  permission: () => NotifyPermission;
  /** Raise one notification; `onClick` runs when the person clicks it. */
  show: (notice: AttentionNotice, onClick: () => void) => void;
}

/**
 * One attention read, with the setting as it now stands: forget on off, nothing while the
 * setting is not known yet, and on: record what is new and raise one notification per new row
 * when the browser allows it. Answers the rows announced (raised or not).
 */
export function syncAttentionNotifications(input: {
  setting: "on" | "off" | "unknown";
  list: AttentionList | undefined;
  store: NotifiedStore;
  api: NotificationApi;
  open: (row: AttentionRow) => void;
}): AttentionRow[] {
  const { setting, list, store, api, open } = input;
  if (setting === "off") {
    store.forget();
    return [];
  }
  if (setting !== "on" || !list) return [];
  const rows = store.plan(list);
  if (rows.length === 0 || api.permission() !== "granted") return rows;
  const showWorkspace = list.workspaces.length > 1;
  for (const row of rows) api.show(attentionNotice(row, showWorkspace), () => open(row));
  return rows;
}

/** The page's Notification API, or an `unsupported` one where it does not exist. */
export function browserNotificationApi(): NotificationApi {
  const supported = typeof window !== "undefined" && "Notification" in window;
  return {
    permission: () => (supported ? (Notification.permission as NotifyPermission) : "unsupported"),
    show: (notice, onClick) => {
      if (!supported) return;
      try {
        const notification = new Notification(notice.title, { body: notice.body, tag: notice.tag });
        notification.onclick = () => {
          window.focus();
          notification.close();
          onClick();
        };
      } catch {
        // A browser that only notifies from a service worker (Android Chrome) throws here.
      }
    },
  };
}

/** Ask for permission (from the click that turned the setting on). Answers what the browser said. */
export async function requestNotifyPermission(): Promise<NotifyPermission> {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  try {
    return (await Notification.requestPermission()) as NotifyPermission;
  } catch {
    return Notification.permission as NotifyPermission;
  }
}

/** Run `fn` under the cross-tab lock where the browser has one, else straight away. */
export function underNotifyLock(fn: () => void): void {
  const locks = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks) {
    fn();
    return;
  }
  void locks.request(ATTENTION_NOTIFY_LOCK, () => fn()).catch(() => undefined);
}
