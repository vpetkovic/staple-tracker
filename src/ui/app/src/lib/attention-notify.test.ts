/**
 * The Inbox notification (lib/attention-notify.ts): off until the setting turns it on, one
 * notification per new row naming the ticket and the kind, none for a poll, a reload or a
 * second tab that shows the same rows, and nothing further once it is off.
 */
import { describe, expect, it } from "vitest";
import {
  ATTENTION_NOTIFIED_KEY,
  attentionNotice,
  createNotifiedStore,
  notificationsSetting,
  syncAttentionNotifications,
  type AttentionNotice,
  type NotificationApi,
  type NotifyPermission,
} from "./attention-notify";
import type { AttentionList, AttentionRow } from "./types";

const row = (workspace: string, kind: string, ref: string, over: Partial<AttentionRow> = {}): AttentionRow =>
  ({
    key: `${workspace}/${kind}/${ref}`,
    workspace,
    kind,
    label: kind === "in_review" ? "In review" : "Gates waiting on approval",
    ref,
    runId: null,
    conflictId: null,
    conflict: null,
    title: `Title of ${ref}`,
    detail: "detail",
    since: "2026-11-28T10:00:00.000Z",
    ageSeconds: 60,
    action: { verb: "review", label: "Open for review", command: "" },
    dismissible: false,
    ...over,
  }) as AttentionRow;

const GATE = row("app", "gate_pending", "APP-1");
const REVIEW = row("app", "in_review", "APP-2");
const OTHER = row("web", "in_review", "WEB-3");

const list = (rows: AttentionRow[], over: Partial<AttentionList> = {}): AttentionList => ({
  rows,
  workspaces: ["app"],
  failed: [],
  now: "2026-11-28T12:00:00.000Z",
  ...over,
});

/** One shared localStorage, as every tab of one origin has. */
function sharedStorage() {
  const map = new Map<string, string>();
  return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), map };
}

/** A tab: its own store over the shared storage, and a notification API that records. */
function tab(storage: ReturnType<typeof sharedStorage> | null, permission: NotifyPermission = "granted") {
  const shown: Array<{ notice: AttentionNotice; click: () => void }> = [];
  const opened: AttentionRow[] = [];
  const api: NotificationApi = { permission: () => current.permission, show: (notice, click) => shown.push({ notice, click }) };
  const current = { permission };
  const store = createNotifiedStore(() => storage);
  const sync = (setting: "on" | "off" | "unknown", read: AttentionList | undefined) =>
    syncAttentionNotifications({ setting, list: read, store, api, open: (r) => opened.push(r) });
  return { shown, opened, sync, current, titles: () => shown.map((s) => s.notice.title) };
}

describe("the Inbox notification", () => {
  it("stays off until the setting turns it on: unknown and off raise nothing, whatever arrives", () => {
    const page = tab(sharedStorage());
    page.sync("unknown", list([GATE]));
    page.sync("unknown", list([GATE, REVIEW]));
    page.sync("off", list([GATE, REVIEW, OTHER]));
    expect(page.shown).toEqual([]);
    expect(notificationsSetting(undefined)).toBe("unknown");
    expect(notificationsSetting(false)).toBe("off");
    expect(notificationsSetting(true)).toBe("on");
    expect(notificationsSetting("true")).toBe("unknown");
  });

  it("with it on, the first read is the baseline and a new row notifies once; a poll of the same rows does not", () => {
    const page = tab(sharedStorage());
    page.sync("on", list([GATE]));
    expect(page.shown).toEqual([]);
    page.sync("on", list([GATE, REVIEW]));
    expect(page.titles()).toEqual(["APP-2 · In review"]);
    page.sync("on", list([GATE, REVIEW]));
    page.sync("on", list([REVIEW, GATE]));
    expect(page.titles()).toEqual(["APP-2 · In review"]);
  });

  it("does not notify again after a reload or in a second tab that reads the same rows", () => {
    const storage = sharedStorage();
    const first = tab(storage);
    first.sync("on", list([GATE]));
    first.sync("on", list([GATE, REVIEW]));
    expect(first.shown).toHaveLength(1);
    // A reload is a fresh store over the same storage; so is a second tab.
    const reloaded = tab(storage);
    reloaded.sync("on", list([GATE, REVIEW]));
    const second = tab(storage);
    second.sync("on", list([GATE, REVIEW]));
    expect([...reloaded.shown, ...second.shown]).toEqual([]);
    // The next new row is announced by whichever tab reads it first, and only by that one.
    second.sync("on", list([GATE, REVIEW, row("app", "gate_pending", "APP-9")]));
    first.sync("on", list([GATE, REVIEW, row("app", "gate_pending", "APP-9")]));
    expect(second.titles()).toEqual(["APP-9 · Gates waiting on approval"]);
    expect(first.shown).toHaveLength(1);
    expect(JSON.parse(storage.map.get(ATTENTION_NOTIFIED_KEY)!).seen).toContain("app/gate_pending/APP-9");
  });

  it("keys on the ticket and the kind of row: the same ticket in a new kind is news", () => {
    const page = tab(sharedStorage());
    page.sync("on", list([REVIEW]));
    page.sync("on", list([REVIEW, row("app", "pr_checks_failing", "APP-2", { label: "Pull requests with failing checks" })]));
    expect(page.titles()).toEqual(["APP-2 · Pull requests with failing checks"]);
  });

  it("names the ticket and the kind in the title, the row's line in the body, the workspace on a hub", () => {
    expect(attentionNotice(REVIEW, false)).toEqual({ title: "APP-2 · In review", body: "Title of APP-2", tag: "app/in_review/APP-2" });
    expect(attentionNotice(OTHER, true).body).toBe("Title of WEB-3 (web)");
    const run = row("app", "run_stopped", "x", { ref: null, title: "Autopilot stopped: wave", detail: "a ticket failed", label: "Stopped autopilot runs" });
    expect(attentionNotice(run, false)).toMatchObject({ title: "Autopilot stopped: wave · Stopped autopilot runs", body: "a ticket failed" });
    const hub = tab(sharedStorage());
    hub.sync("on", list([GATE], { workspaces: ["app", "web"] }));
    hub.sync("on", list([GATE, OTHER], { workspaces: ["app", "web"] }));
    expect(hub.shown.map((s) => s.notice.body)).toEqual(["Title of WEB-3 (web)"]);
  });

  it("forgets nothing while the setting is not known yet (a reload before the settings read)", () => {
    const storage = sharedStorage();
    tab(storage).sync("on", list([GATE]));
    const reloaded = tab(storage);
    reloaded.sync("unknown", list([GATE, REVIEW]));
    reloaded.sync("on", list([GATE, REVIEW]));
    expect(reloaded.titles()).toEqual(["APP-2 · In review"]);
  });

  it("opens the row's ticket when the notification is clicked", () => {
    const page = tab(sharedStorage());
    page.sync("on", list([]));
    page.sync("on", list([REVIEW]));
    page.shown[0]!.click();
    expect(page.opened).toEqual([REVIEW]);
  });

  it("turning it off stops further notifications, leaves the list as it was, and on again starts a new baseline", () => {
    const storage = sharedStorage();
    const page = tab(storage);
    page.sync("on", list([GATE]));
    page.sync("on", list([GATE, REVIEW]));
    expect(page.shown).toHaveLength(1);
    const read = list([GATE, REVIEW, OTHER]);
    const before = structuredClone(read);
    expect(page.sync("off", read)).toEqual([]);
    expect(read).toEqual(before);
    page.sync("off", list([GATE, REVIEW, OTHER, row("app", "gate_pending", "APP-7")]));
    expect(page.shown).toHaveLength(1);
    expect(JSON.parse(storage.map.get(ATTENTION_NOTIFIED_KEY)!)).toEqual({ started: false, seen: [] });
    // Back on: what waits now is the baseline; only what arrives after it notifies.
    page.sync("on", list([GATE, REVIEW, OTHER]));
    expect(page.shown).toHaveLength(1);
    page.sync("on", list([GATE, REVIEW, OTHER, row("app", "gate_pending", "APP-8")]));
    expect(page.titles()).toEqual(["APP-2 · In review", "APP-8 · Gates waiting on approval"]);
  });

  it("notifies again for a row that left and came back; a workspace that failed to read keeps its rows", () => {
    const page = tab(sharedStorage());
    page.sync("on", list([GATE, OTHER], { workspaces: ["app", "web"] }));
    // web could not be read: its row is missing, not gone.
    page.sync("on", list([GATE], { workspaces: ["app", "web"], failed: [{ workspace: "web", message: "locked" }] }));
    page.sync("on", list([GATE, OTHER], { workspaces: ["app", "web"] }));
    expect(page.shown).toEqual([]);
    // The gate was answered, then requested again.
    page.sync("on", list([OTHER], { workspaces: ["app", "web"] }));
    page.sync("on", list([GATE, OTHER], { workspaces: ["app", "web"] }));
    expect(page.titles()).toEqual(["APP-1 · Gates waiting on approval"]);
  });

  it("counts a row as announced when the browser may not notify, so permission granted later releases no backlog", () => {
    const page = tab(sharedStorage(), "default");
    page.sync("on", list([]));
    expect(page.sync("on", list([GATE]))).toEqual([GATE]);
    expect(page.shown).toEqual([]);
    page.current.permission = "granted";
    page.sync("on", list([GATE]));
    expect(page.shown).toEqual([]);
    page.sync("on", list([GATE, REVIEW]));
    expect(page.titles()).toEqual(["APP-2 · In review"]);
  });

  it("still dedupes for the page's life when storage is unavailable", () => {
    const page = tab(null);
    page.sync("on", list([GATE]));
    page.sync("on", list([GATE, REVIEW]));
    page.sync("on", list([GATE, REVIEW]));
    expect(page.titles()).toEqual(["APP-2 · In review"]);
  });
});
