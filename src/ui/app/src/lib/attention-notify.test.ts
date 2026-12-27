/**
 * The Inbox notification (lib/attention-notify.ts): off until the setting turns it on, one
 * notification per new row naming the ticket and the kind, none for a poll, a reload or a
 * second tab that shows the same rows, and nothing further once it is off.
 */
import { describe, expect, it } from "vitest";
import {
  ATTENTION_NOTIFIED_KEY,
  NOTICE_LIMIT,
  switchNotifications,
  attentionNotice,
  createNotifiedStore,
  notificationsSetting,
  syncAttentionNotifications,
  type AttentionNotice,
  type NotificationApi,
  type NotifyPermission,
} from "./attention-notify";
import { triageInbox } from "./inbox-triage";
import { createInboxReminders } from "./inbox-snooze";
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
  const opened: Array<AttentionRow | null> = [];
  const api: NotificationApi = { permission: () => current.permission, show: (notice, click) => shown.push({ notice, click }) };
  const current = { permission, serverSetting: true };
  const store = createNotifiedStore(() => storage);
  const sync = (setting: "on" | "off" | "unknown", read: AttentionList | undefined, snoozed?: ReadonlyMap<string, number>) =>
    syncAttentionNotifications({ setting, list: read, snoozed, store, api, stillOn: async () => current.serverSetting, open: (r) => void opened.push(r) });
  return { shown, opened, sync, current, titles: () => shown.map((s) => s.notice.title) };
}

describe("the Inbox notification", () => {
  it.each(["app", "web"])("preserves a snoozed source review during a failed %s read", async failed => {
    const children = ["app", "web"].map(workspace => ({ workspace, identifier: workspace + "-1", issueId: workspace })) as AttentionRow["children"];
    const full = row("app", "behind_source", "SRC-1", { group: "behind:repo/src@rev1", children });
    const other = failed === "web" ? "app" : "web";
    const incomplete = { ...full, workspace: other, key: full.key.replace("app/", other + "/"), children: children!.filter(c => c.workspace !== failed) };
    const workspaces = ["app", "web"];
    const page = tab(sharedStorage());
    const reminders = createInboxReminders();
    const key = triageInbox([full]).needs[0]!.key;
    reminders.change([key], Date.now() + 60_000);
    await page.sync("on", list([full], { workspaces }), reminders.snapshot());
    const partial = list([incomplete], { workspaces, failed: [{ workspace: failed, message: "unavailable" }] });
    reminders.reconcile({ ...partial, rows: triageInbox(partial.rows).needs });
    await page.sync("on", partial, reminders.snapshot());
    await page.sync("on", list([full], { workspaces }), reminders.snapshot());
    expect.soft(reminders.snapshot().has(key)).toBe(true);
    expect.soft(triageInbox(partial.rows, reminders.snapshot()).needs).toEqual([]);
    expect(page.titles()).toEqual([]);
    const changed = { ...full, group: "behind:repo/src@rev2" };
    await page.sync("on", list([changed], { workspaces }), reminders.snapshot());
    expect(page.titles()).toHaveLength(1);
  });

  it("announces only due decisions, including a wake and a new head under the same review", async () => {
    const page = tab(sharedStorage());
    const notices = [
      row("app", "overlap", "APP-3"),
      row("app", "claim_silent", "APP-4"),
      { ...GATE, triage: { owner: "Sam", mine: false } },
    ];
    await page.sync("on", list([]));
    await page.sync("on", list([...notices, REVIEW]), new Map([[REVIEW.key, Date.now() + 60_000]]));
    expect(page.shown).toHaveLength(0);
    await page.sync("on", list([...notices, REVIEW]));
    const changed = { ...REVIEW, triage: { headSha: "abc1234" } };
    await page.sync("on", list([changed]));
    await page.sync("on", list([{ ...changed, triage: { ...changed.triage, fetchedAt: "2026-11-28T13:00:00Z" } }]));
    expect(page.titles()).toEqual(["APP-2 · In review", "APP-2 · In review"]);
  });

  it("stays off until the setting turns it on: unknown and off raise nothing, whatever arrives", async () => {
    const page = tab(sharedStorage());
    await page.sync("unknown", list([GATE]));
    await page.sync("unknown", list([GATE, REVIEW]));
    await page.sync("off", list([GATE, REVIEW, OTHER]));
    expect(page.shown).toEqual([]);
    expect(notificationsSetting(undefined)).toBe("unknown");
    expect(notificationsSetting(false)).toBe("off");
    expect(notificationsSetting(true)).toBe("on");
    expect(notificationsSetting("true")).toBe("unknown");
  });

  it("with it on, the first read is the baseline and a new row notifies once; a poll of the same rows does not", async () => {
    const page = tab(sharedStorage());
    await page.sync("on", list([GATE]));
    expect(page.shown).toEqual([]);
    await page.sync("on", list([GATE, REVIEW]));
    expect(page.titles()).toEqual(["APP-2 · In review"]);
    await page.sync("on", list([GATE, REVIEW]));
    await page.sync("on", list([REVIEW, GATE]));
    expect(page.titles()).toEqual(["APP-2 · In review"]);
  });

  it("does not notify again after a reload or in a second tab that reads the same rows", async () => {
    const storage = sharedStorage();
    const first = tab(storage);
    await first.sync("on", list([GATE]));
    await first.sync("on", list([GATE, REVIEW]));
    expect(first.shown).toHaveLength(1);
    // A reload is a fresh store over the same storage; so is a second tab.
    const reloaded = tab(storage);
    await reloaded.sync("on", list([GATE, REVIEW]));
    const second = tab(storage);
    await second.sync("on", list([GATE, REVIEW]));
    expect([...reloaded.shown, ...second.shown]).toEqual([]);
    // The next new row is announced by whichever tab reads it first, and only by that one.
    await second.sync("on", list([GATE, REVIEW, row("app", "gate_pending", "APP-9")]));
    await first.sync("on", list([GATE, REVIEW, row("app", "gate_pending", "APP-9")]));
    expect(second.titles()).toEqual(["APP-9 · Gates waiting on approval"]);
    expect(first.shown).toHaveLength(1);
    expect(JSON.parse(storage.map.get(ATTENTION_NOTIFIED_KEY)!).seen).toContain("app/gate_pending/APP-9");
  });

  it("keys on the ticket and the kind of row: the same ticket in a new kind is news", async () => {
    const page = tab(sharedStorage());
    await page.sync("on", list([REVIEW]));
    await page.sync("on", list([REVIEW, row("app", "pr_checks_failing", "APP-2", { label: "Pull requests with failing checks", triage: { mine: true } })]));
    expect(page.titles()).toEqual(["APP-2 · Pull requests with failing checks"]);
  });

  it("names the ticket and the kind in the title, the row's line in the body, the workspace on a hub", async () => {
    expect(attentionNotice(REVIEW, false)).toEqual({ title: "APP-2 · In review", body: "Title of APP-2", tag: "app/in_review/APP-2" });
    expect(attentionNotice(OTHER, true).body).toBe("Title of WEB-3 (web)");
    const run = row("app", "run_stopped", "x", { ref: null, title: "Autopilot stopped: wave", detail: "a ticket failed", label: "Stopped autopilot runs" });
    expect(attentionNotice(run, false)).toMatchObject({ title: "Autopilot stopped: wave · Stopped autopilot runs", body: "a ticket failed" });
    const hub = tab(sharedStorage());
    await hub.sync("on", list([GATE], { workspaces: ["app", "web"] }));
    await hub.sync("on", list([GATE, OTHER], { workspaces: ["app", "web"] }));
    expect(hub.shown.map((s) => s.notice.body)).toEqual(["Title of WEB-3 (web)"]);
  });

  it("forgets nothing while the setting is not known yet (a reload before the settings read)", async () => {
    const storage = sharedStorage();
    await tab(storage).sync("on", list([GATE]));
    const reloaded = tab(storage);
    await reloaded.sync("unknown", list([GATE, REVIEW]));
    await reloaded.sync("on", list([GATE, REVIEW]));
    expect(reloaded.titles()).toEqual(["APP-2 · In review"]);
  });

  it("opens the row's ticket when the notification is clicked", async () => {
    const page = tab(sharedStorage());
    await page.sync("on", list([]));
    await page.sync("on", list([REVIEW]));
    page.shown[0]!.click();
    expect(page.opened).toMatchObject([{ ...REVIEW, lane: "needs" }]);
  });

  it("turning it off stops further notifications, leaves the list as it was, and on again starts a new baseline", async () => {
    const storage = sharedStorage();
    const page = tab(storage);
    await page.sync("on", list([GATE]));
    await page.sync("on", list([GATE, REVIEW]));
    expect(page.shown).toHaveLength(1);
    const read = list([GATE, REVIEW, OTHER]);
    const before = structuredClone(read);
    expect(await page.sync("off", read)).toEqual([]);
    expect(read).toEqual(before);
    await page.sync("off", list([GATE, REVIEW, OTHER, row("app", "gate_pending", "APP-7")]));
    expect(page.shown).toHaveLength(1);
    expect(JSON.parse(storage.map.get(ATTENTION_NOTIFIED_KEY)!)).toMatchObject({ started: false, seen: [] });
    // Back on: what waits now is the baseline; only what arrives after it notifies.
    await page.sync("on", list([GATE, REVIEW, OTHER]));
    expect(page.shown).toHaveLength(1);
    await page.sync("on", list([GATE, REVIEW, OTHER, row("app", "gate_pending", "APP-8")]));
    expect(page.titles()).toEqual(["APP-2 · In review", "APP-8 · Gates waiting on approval"]);
  });

  it("notifies again for a row that left and came back; a workspace that failed to read keeps its rows", async () => {
    const page = tab(sharedStorage());
    await page.sync("on", list([GATE, OTHER], { workspaces: ["app", "web"] }));
    // web could not be read: its row is missing, not gone.
    await page.sync("on", list([GATE], { workspaces: ["app", "web"], failed: [{ workspace: "web", message: "locked" }] }));
    await page.sync("on", list([GATE, OTHER], { workspaces: ["app", "web"] }));
    expect(page.shown).toEqual([]);
    // The gate was answered, then requested again.
    await page.sync("on", list([OTHER], { workspaces: ["app", "web"] }));
    await page.sync("on", list([GATE, OTHER], { workspaces: ["app", "web"] }));
    expect(page.titles()).toEqual(["APP-1 · Gates waiting on approval"]);
  });

  it("counts a row as announced when the browser may not notify, so permission granted later releases no backlog", async () => {
    const page = tab(sharedStorage(), "default");
    await page.sync("on", list([]));
    expect(await page.sync("on", list([GATE]))).toMatchObject([{ ...GATE, lane: "needs" }]);
    expect(page.shown).toEqual([]);
    page.current.permission = "granted";
    await page.sync("on", list([GATE]));
    expect(page.shown).toEqual([]);
    await page.sync("on", list([GATE, REVIEW]));
    expect(page.titles()).toEqual(["APP-2 · In review"]);
  });

  it("still dedupes for the page's life when storage is unavailable", async () => {
    const page = tab(null);
    await page.sync("on", list([GATE]));
    await page.sync("on", list([GATE, REVIEW]));
    await page.sync("on", list([GATE, REVIEW]));
    expect(page.titles()).toEqual(["APP-2 · In review"]);
  });
});

describe("the Inbox notification, at its edges", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => row("web", "gate_pending", `WEB-${i + 1}`));

  it("takes a workspace's first good read as its baseline: one that failed when it was turned on, or one joined later", async () => {
    const page = tab(sharedStorage());
    await page.sync("on", list([GATE], { workspaces: ["app", "web"], failed: [{ workspace: "web", message: "locked" }] }));
    await page.sync("on", list([GATE, ...many(25)], { workspaces: ["app", "web"] }));
    expect(page.shown).toEqual([]);
    // A workspace joined after the baseline brings its waiting rows quietly too.
    await page.sync("on", list([GATE, ...many(25), row("ops", "in_review", "OPS-1")], { workspaces: ["app", "web", "ops"] }));
    expect(page.shown).toEqual([]);
    // From then on, a new row there is news.
    await page.sync("on", list([GATE, ...many(25), row("ops", "in_review", "OPS-1"), row("ops", "in_review", "OPS-2")], { workspaces: ["app", "web", "ops"] }));
    expect(page.titles()).toEqual(["OPS-2 · In review"]);
  });

  it("past the limit, many new rows are one notification that counts them and opens the Inbox", async () => {
    const page = tab(sharedStorage());
    await page.sync("on", list([GATE], { workspaces: ["app", "web"] }));
    await page.sync("on", list([GATE, ...many(NOTICE_LIMIT)], { workspaces: ["app", "web"] }));
    expect(page.shown).toHaveLength(NOTICE_LIMIT);
    await page.sync("on", list([GATE, ...many(NOTICE_LIMIT + 5)], { workspaces: ["app", "web"] }));
    expect(page.shown.slice(NOTICE_LIMIT).map((s) => s.notice)).toEqual([
      { title: "5 new decisions in the Inbox", body: "WEB-4, WEB-5, WEB-6 and 2 more", tag: "staple:attention-summary" },
    ]);
    page.shown.at(-1)!.click();
    expect(page.opened).toEqual([null]);
  });

  it("raises nothing when the server says the setting is already off, though the page has not read it yet", async () => {
    const page = tab(sharedStorage());
    await page.sync("on", list([GATE]));
    page.current.serverSetting = false;
    await page.sync("on", list([GATE, REVIEW]));
    expect(page.shown).toEqual([]);
  });

  it("does not bring back a list another tab cleared by turning it off", async () => {
    const storage = sharedStorage();
    const a = tab(storage);
    const b = tab(storage);
    await a.sync("on", list([GATE]));
    await b.sync("on", list([GATE, REVIEW]));
    expect(b.titles()).toEqual(["APP-2 · In review"]);
    await a.sync("off", list([GATE, REVIEW]));
    // b has not read the setting yet: its read must start a new baseline, not revive the old list.
    await b.sync("on", list([GATE, REVIEW, row("app", "in_review", "APP-5")]));
    expect(b.titles()).toEqual(["APP-2 · In review"]);
    expect(JSON.parse(storage.map.get(ATTENTION_NOTIFIED_KEY)!).seen).toEqual(["app/gate_pending/APP-1", "app/in_review/APP-2", "app/in_review/APP-5"]);
  });

  it("skips a read older than one already handled, so a slow tab cannot make a row news twice", async () => {
    const storage = sharedStorage();
    const a = tab(storage);
    const b = tab(storage);
    const at = (rows: AttentionRow[], now: string) => list(rows, { now });
    await a.sync("on", at([GATE], "2026-11-28T12:00:00.000Z"));
    await a.sync("on", at([GATE, REVIEW], "2026-11-28T12:00:03.000Z"));
    await b.sync("on", at([GATE], "2026-11-28T12:00:01.000Z"));
    await a.sync("on", at([GATE, REVIEW], "2026-11-28T12:00:05.000Z"));
    expect([...a.titles(), ...b.titles()]).toEqual(["APP-2 · In review"]);
  });

  it("switching on asks the browser before the write, and switching off never asks", async () => {
    const calls: string[] = [];
    const deps = (permission: NotifyPermission, refusal: { message: string } | null = null) => ({
      permission: () => permission,
      request: async () => (calls.push("ask"), "granted" as const),
      write: async (on: boolean) => (calls.push(`write ${on}`), refusal),
    });
    expect(await switchNotifications(true, deps("default"))).toEqual({ permission: "granted", refusal: null });
    expect(calls).toEqual(["ask", "write true"]);
    calls.length = 0;
    expect(await switchNotifications(true, deps("denied"))).toEqual({ permission: "denied", refusal: null });
    expect(await switchNotifications(false, deps("default", { message: "refused" }))).toEqual({ permission: "default", refusal: "refused" });
    expect(calls).toEqual(["write true", "write false"]);
  });
});
