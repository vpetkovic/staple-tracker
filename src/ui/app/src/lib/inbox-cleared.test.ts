/**
 * What this browser marked as read in the Inbox (lib/inbox-cleared.ts), and the one list per tab
 * that keeps it (lib/inbox-cleared-store.ts).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  INBOX_CLEARED_KEY,
  type InboxCleared,
  loadInboxCleared,
  reconciledInboxCleared,
  saveInboxCleared,
  withInboxCleared,
  withoutInboxCleared,
} from "./inbox-cleared";
import type { AttentionList, AttentionRow } from "./types";

const GATE = "app/gate_pending/APP-1";
const REVIEW = "web/in_review/WEB-2";

const row = (key: string): AttentionRow => ({ key, workspace: key.slice(0, key.indexOf("/")) }) as AttentionRow;
const list = (keys: string[], over: Partial<AttentionList> = {}): AttentionList => ({
  rows: keys.map(row),
  workspaces: ["app", "web"],
  failed: [],
  now: "2026-11-26T18:00:00.000Z",
  ...over,
});
const none: InboxCleared = { cleared: [] };

function memoryStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return { store, getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) };
}

describe("the Inbox's cleared rows", () => {
  it("are added once each and taken out again, and the same state comes back when nothing changes", () => {
    const one = withInboxCleared(none, [GATE, GATE]);
    expect(one).toEqual({ cleared: [GATE] });
    expect(withInboxCleared(one, [GATE])).toBe(one);
    const two = withInboxCleared(one, [GATE, REVIEW]);
    expect(two).toEqual({ cleared: [GATE, REVIEW] });
    expect(withoutInboxCleared(two, [GATE])).toEqual({ cleared: [REVIEW] });
    expect(withoutInboxCleared(two, ["app/gate_pending/APP-9"])).toBe(two);
  });

  it("stay cleared while the row is listed", () => {
    const state = withInboxCleared(none, [GATE, REVIEW]);
    expect(reconciledInboxCleared(state, list([GATE, REVIEW, "app/in_review/APP-3"]))).toBe(state);
  });

  it("are unread again when a row leaves and comes back", () => {
    let state = withInboxCleared(none, [GATE, REVIEW]);
    state = reconciledInboxCleared(state, list([REVIEW]));
    expect(state).toEqual({ cleared: [REVIEW] });
    // The gate is submitted again: its key is the same, and it is not cleared.
    expect(reconciledInboxCleared(state, list([GATE, REVIEW]))).toEqual({ cleared: [REVIEW] });
  });

  it("are kept for a workspace that could not be read, and for one the read did not cover", () => {
    const state = withInboxCleared(none, [GATE, REVIEW]);
    expect(reconciledInboxCleared(state, list([GATE], { failed: [{ workspace: "web", message: "locked" }] }))).toBe(state);
    expect(reconciledInboxCleared(state, list([GATE], { workspaces: ["app"] }))).toBe(state);
  });

  it("keeps a read overlap through a partial refresh until a complete read confirms it is gone", () => {
    const state = withInboxCleared(none, ["app/overlap/a/files@pair"]);
    expect(reconciledInboxCleared(state, list([], { failed: [{ workspace: "web", message: "offline" }] }))).toBe(state);
    expect(reconciledInboxCleared(state, list([]))).toEqual(none);
  });

  it("are kept in storage; a corrupt value reads as nothing cleared, and a repeated key once", () => {
    const storage = memoryStorage();
    const state = withInboxCleared(none, [GATE, REVIEW]);
    saveInboxCleared(storage, state);
    expect(loadInboxCleared(storage)).toEqual(state);
    for (const corrupt of ["{not json", "null", "[]", '{"cleared":"x"}']) {
      expect(loadInboxCleared(memoryStorage({ [INBOX_CLEARED_KEY]: corrupt }))).toEqual(none);
    }
    expect(loadInboxCleared(memoryStorage({ [INBOX_CLEARED_KEY]: JSON.stringify({ cleared: [GATE, 3, GATE] }) }))).toEqual({ cleared: [GATE] });
    expect(loadInboxCleared(null)).toEqual(none);
  });

  it("survive a storage that refuses the write", () => {
    const refuses = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
    expect(() => saveInboxCleared(refuses, { cleared: [GATE] })).not.toThrow();
  });
});

describe("the tab's list", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  /** A fresh tab: its own module, over `storage`. */
  async function tab(storage: ReturnType<typeof memoryStorage>) {
    const window = new EventTarget();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", window);
    vi.resetModules();
    const store = await import("./inbox-cleared-store");
    const hears = (key: string | null) => window.dispatchEvent(Object.assign(new Event("storage"), { key }));
    return { ...store, hears };
  }

  it("clears, restores and reconciles, saving each change", async () => {
    const storage = memoryStorage();
    const t = await tab(storage);
    t.markInboxCleared([GATE, REVIEW]);
    expect([...t.inboxClearedSet()]).toEqual([GATE, REVIEW]);
    expect(loadInboxCleared(storage).cleared).toEqual([GATE, REVIEW]);
    t.markInboxUnread([REVIEW]);
    expect([...t.inboxClearedSet()]).toEqual([GATE]);
    t.reconcileInboxCleared(list([]));
    expect(t.inboxClearedSet().size).toBe(0);
    expect(loadInboxCleared(storage).cleared).toEqual([]);
  });

  it("is the same set until it changes, so a reader does not render for nothing", async () => {
    const t = await tab(memoryStorage());
    t.markInboxCleared([GATE]);
    const before = t.inboxClearedSet();
    t.markInboxCleared([GATE]);
    t.reconcileInboxCleared(list([GATE]));
    expect(t.inboxClearedSet()).toBe(before);
  });

  it("takes another tab's change, and does not write over it", async () => {
    const storage = memoryStorage();
    const t = await tab(storage);
    expect(t.inboxClearedSet().size).toBe(0);
    storage.setItem(INBOX_CLEARED_KEY, JSON.stringify({ cleared: [REVIEW] }));
    t.hears("something:else");
    expect(t.inboxClearedSet().size).toBe(0);
    t.hears(INBOX_CLEARED_KEY);
    expect([...t.inboxClearedSet()]).toEqual([REVIEW]);
    t.markInboxCleared([GATE]);
    expect(loadInboxCleared(storage).cleared).toEqual([REVIEW, GATE]);
  });
});
