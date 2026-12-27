/**
 * THE INBOX NOTIFICATION: a desktop notification an open page raises when a new decision
 * enters Needs you, while `machine.attentionNotifications` is on. Off by default.
 * The Inbox stays the record; the notification only taps the shoulder, and nothing here
 * changes what the list holds.
 *
 * WHAT IS NEWS. A row is announced once, keyed by its workspace and the current request or revision, and the keys announced are kept in localStorage
 * (`staple:attention-notified:v2`) with the Inbox's own seen-list rules (lib/inbox-seen.ts):
 *
 *  - A workspace's first good read after the setting is on is its baseline, not news: turning
 *    it on, joining a workspace, or a workspace that could not be read until now does not
 *    announce everything already waiting there.
 *  - A poll, a reload, or a second tab that reads the same rows announces nothing. Every tab
 *    reads and writes the stored list in one step under a Web Lock, so two tabs polling at once
 *    do not both announce, and a read older than one already handled is skipped, so a slow tab
 *    cannot drop a row another tab announced. Each notification carries the row key as its
 *    `tag`, so a browser without locks replaces a duplicate rather than stacking it.
 *  - A row that leaves (answered, dismissed) is forgotten, so if it comes back it is news again.
 *    A workspace the read could not reach keeps its keys.
 *  - Turning the setting off forgets the list, so turning it on again starts a new baseline.
 *  - More than `NOTICE_LIMIT` new rows at once (a page opened after a day away) are one
 *    notification that counts them and opens the Inbox, not a notification each.
 *
 * A row is counted as announced even when the browser does not let the page notify (no
 * permission yet, or none to give), so granting permission later does not release a backlog.
 */
import { triageInbox } from "./inbox-triage";
import { reconciledInboxSeen, unseenKeys, withInboxSeen } from "./inbox-seen";
import type { AttentionList, AttentionRow } from "./types";

export const ATTENTION_NOTIFIED_KEY = "staple:attention-notified:v2";

/** The registry key of the on/off setting (a global, this-computer setting). */
export const ATTENTION_NOTIFICATIONS_SETTING = "machine.attentionNotifications";

/** The Web Lock every tab plans under, so two tabs do not announce the same row. */
export const ATTENTION_NOTIFY_LOCK = "staple:attention-notify";

/** Past this many new rows in one read, one notification counts them instead. */
export const NOTICE_LIMIT = 3;

/** The summary notification's tag: a newer summary replaces an older one. */
export const SUMMARY_TAG = "staple:attention-summary";

export interface NotifiedState {
  /** False until the setting's first read set the baseline. */
  started: boolean;
  /** Row keys already announced (or taken as the baseline). */
  seen: string[];
  /** Workspaces whose baseline is set: a workspace not listed is baselined, not announced. */
  workspaces: string[];
  /** The `now` of the newest read handled; an older one is skipped. */
  readAt: string;
}

const NOT_STARTED: NotifiedState = { started: false, seen: [], workspaces: [], readAt: "" };

export interface NotifyPlan {
  /** The rows to announce, in the list's order. */
  notify: AttentionRow[];
  /** The announced list after this read; the same object when nothing changed. */
  next: NotifiedState;
}

const workspaceOf = (key: string): string => key.slice(0, key.indexOf("/"));

/** What one read of every workspace's rows announces, with the setting on. */
export function planAttentionNotifications(state: NotifiedState, list: AttentionList): NotifyPlan {
  if (state.started && list.now < state.readAt) return { notify: [], next: state };
  const failed = new Set(list.failed.map((failure) => failure.workspace));
  const judged = list.workspaces.filter((workspace) => !failed.has(workspace));
  if (!state.started) {
    return { notify: [], next: { started: true, seen: list.rows.map((row) => row.key), workspaces: judged, readAt: list.now } };
  }
  const known = new Set(state.workspaces);
  const reconciled = reconciledInboxSeen(state, list);
  const unseen = unseenKeys(list, reconciled);
  const news = new Set(unseen.filter((key) => known.has(workspaceOf(key))));
  const added = judged.filter((workspace) => !known.has(workspace));
  const seen = withInboxSeen(reconciled, unseen).seen;
  if (seen === state.seen && added.length === 0 && list.now === state.readAt) return { notify: [], next: state };
  return {
    notify: list.rows.filter((row) => news.has(row.key)),
    next: { started: true, seen, workspaces: [...state.workspaces, ...added], readAt: list.now },
  };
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

/** Many new rows at once: one notification that counts them and names the first few. */
export function summaryNotice(rows: readonly AttentionRow[]): AttentionNotice {
  const named = rows.slice(0, NOTICE_LIMIT).map((row) => row.ref ?? row.title);
  const rest = rows.length - named.length;
  return {
    title: `${rows.length} new decisions in the Inbox`,
    body: rest > 0 ? `${named.join(", ")} and ${rest} more` : named.join(", "),
    tag: SUMMARY_TAG,
  };
}

/** The setting's effective value: on, off, or not known yet (before the settings read). */
export function notificationsSetting(value: unknown): "on" | "off" | "unknown" {
  if (value === true) return "on";
  if (value === false) return "off";
  return "unknown";
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

function parseNotified(raw: string | null): NotifiedState {
  try {
    const parsed = raw ? (JSON.parse(raw) as Partial<NotifiedState>) : null;
    if (parsed && parsed.started === true && Array.isArray(parsed.seen)) {
      const strings = (values: unknown): string[] => (Array.isArray(values) ? values.filter((v): v is string => typeof v === "string") : []);
      return { started: true, seen: strings(parsed.seen), workspaces: strings(parsed.workspaces), readAt: typeof parsed.readAt === "string" ? parsed.readAt : "" };
    }
  } catch {
    // A corrupt value reads as not started and is replaced at the next write.
  }
  return NOT_STARTED;
}

/**
 * The stored list, read and written in one step. Storage is the record every tab shares; the
 * page keeps its own copy (`memory`) only for when storage cannot be used at all (private mode),
 * so a page that cannot store still dedupes, and a list another tab cleared stays cleared.
 */
export function createNotifiedStore(storage: () => Storage | null) {
  let memory: NotifiedState = NOT_STARTED;
  const read = (): NotifiedState => {
    const where = storage();
    if (!where) return memory;
    try {
      return parseNotified(where.getItem(ATTENTION_NOTIFIED_KEY));
    } catch {
      return memory;
    }
  };
  const write = (next: NotifiedState): void => {
    memory = next;
    try {
      storage()?.setItem(ATTENTION_NOTIFIED_KEY, JSON.stringify(next));
    } catch {
      // A full quota or private mode: `memory` holds it for this page's life.
    }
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
      if (!memory.started && !read().started) return;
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
 * One attention read, with the setting as the page last read it: forget on off, nothing while
 * it is not known yet, and on: record what is new and, when the browser allows it and the
 * setting is STILL on (`stillOn` asks the server, so an off from the CLI or another tab that
 * the page has not read yet is honoured), raise one notification per new row, or one summary
 * past `NOTICE_LIMIT`. `open` gets the row clicked, or null for the summary (open the Inbox).
 * Answers the rows announced (raised or not).
 */
export async function syncAttentionNotifications(input: {
  setting: "on" | "off" | "unknown";
  list: AttentionList | undefined;
  snoozed?: ReadonlyMap<string, number>;
  store: NotifiedStore;
  api: NotificationApi;
  stillOn: () => Promise<boolean>;
  open: (row: AttentionRow | null) => void;
}): Promise<AttentionRow[]> {
  const { setting, list, store, api, stillOn, open } = input;
  if (setting === "off") {
    store.forget();
    return [];
  }
  if (setting !== "on" || !list) return [];
  const rows = store.plan({ ...list, rows: triageInbox(list.rows, input.snoozed).needs });
  if (rows.length === 0 || api.permission() !== "granted") return rows;
  if (!(await stillOn().catch(() => false))) return rows;
  if (rows.length > NOTICE_LIMIT) {
    api.show(summaryNotice(rows), () => open(null));
    return rows;
  }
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
export function underNotifyLock(fn: () => Promise<unknown>): void {
  const locks = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks) {
    void fn().catch(() => undefined);
    return;
  }
  void locks.request(ATTENTION_NOTIFY_LOCK, () => fn()).catch(() => undefined);
}

/**
 * Turning the setting on or off from Settings, in order: on asks the browser first (from the
 * click; browsers only prompt from one), then writes. Answers the refusal's sentence, or null.
 */
export async function switchNotifications(
  next: boolean,
  deps: {
    permission: () => NotifyPermission;
    request: () => Promise<NotifyPermission>;
    write: (on: boolean) => Promise<{ message: string } | null>;
  },
): Promise<{ permission: NotifyPermission; refusal: string | null }> {
  let permission = deps.permission();
  if (next && permission === "default") permission = await deps.request();
  const refusal = await deps.write(next);
  return { permission, refusal: refusal?.message ?? null };
}
