import { afterEach, describe, expect, it, vi } from "vitest";
import { createInboxReminders } from "./inbox-snooze";
import type { AttentionList } from "./types";

const KEY = "app/in_review/APP-1@request-1";
const list = (keys: string[], failed = false): AttentionList => ({
  workspaces: ["app"], failed: failed ? [{ workspace: "app", message: "offline" }] : [],
  rows: keys.map(key => ({ key })) as AttentionList["rows"], now: new Date().toISOString(),
});

afterEach(() => { vi.useRealTimers(); });

describe("personal Inbox reminders", () => {
  it("wakes the next decision without any new server read and persists an early wake", () => {
    vi.useFakeTimers();
    let saved: string | null = null;
    const storage = { getItem: () => saved, setItem: (_: string, value: string) => { saved = value; } };
    const reminders = createInboxReminders(storage);
    const listener = vi.fn();
    const stop = reminders.subscribe(listener);
    reminders.change([KEY], Date.now() + 60_000);
    reminders.change(["app/second"], Date.now() + 120_000);
    const otherTab = createInboxReminders(storage);
    expect(otherTab.snapshot().size).toBe(2);
    listener.mockClear();
    vi.advanceTimersByTime(60_000);
    expect(listener).toHaveBeenCalledTimes(1);
    expect([...reminders.snapshot().keys()]).toEqual(["app/second"]);
    otherTab.reload();
    expect([...otherTab.snapshot().keys()]).toEqual(["app/second"]);
    otherTab.change(["app/second"], null);
    reminders.reload();
    expect(reminders.snapshot().size).toBe(0);
    stop();
  });

  it("keeps a reminder through failed reads, discards it on replacement and survives denied storage", () => {
    const reminders = createInboxReminders({ getItem: () => "bad json", setItem: () => { throw Error("full"); } });
    reminders.change([KEY], Date.now() + 60_000);
    reminders.reconcile(list([], true));
    expect(reminders.snapshot().has(KEY)).toBe(true);
    reminders.reconcile(list(["app/in_review/APP-1@request-2"]));
    expect(reminders.snapshot().size).toBe(0);
  });
});
