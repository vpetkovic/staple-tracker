/**
 * Going straight to a record's page, which page the rail marks while one is open, Cmd/Ctrl+Enter
 * on a row, and Back to drawer surviving a reload. Invented refs only.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasRecordPage,
  isRecordPageOf,
  notePageKey,
  openRecordPage,
  recordPageState,
  recordPageView,
  resetRecordPageForTests,
  setRecordPageCrumb,
  syncRecordPageFromUrl,
  takePageKey,
} from "./record-page";
import { navigateTo } from "./session";

afterEach(() => resetRecordPageForTests());

const ON = { computer: { unifiedWorkflow: true }, workspaces: {} };
const OFF = { computer: { unifiedWorkflow: false }, workspaces: {} };

describe("straight to a record's page", () => {
  it("asks for the page on Overview, with no drawer behind it, then opens the record", () => {
    const opened: string[] = [];
    openRecordPage({ open: (workspace, ref) => opened.push(`${workspace}/${ref}`) }, "acme", "APP-9");
    expect(opened).toEqual(["acme/APP-9"]);
    expect(recordPageState()).toMatchObject({ tab: "overview", fromDrawer: false, entry: null });
  });

  it("is only for a feature (idea, epic) or a milestone", () => {
    expect(["idea", "epic", "milestone"].every(hasRecordPage)).toBe(true);
    expect(["task", "bug", "chore", "spike"].some(hasRecordPage)).toBe(false);
  });
});

describe("the rail while a record page is open", () => {
  it("marks Features for a feature and Milestones for a milestone, once the record has said which", () => {
    expect(recordPageView(null)).toBeNull();
    openRecordPage({ open: () => {} }, "acme", "APP-9");
    expect(recordPageView(recordPageState())).toBeNull();
    setRecordPageCrumb({ title: "Checkout flow", noun: "Features", workspace: "acme", refs: ["I-APP-3", "APP-9"] });
    expect(recordPageView(recordPageState())).toBe("plan");
    setRecordPageCrumb({ title: "Beta launch", noun: "Milestones", workspace: "acme", refs: ["APP-20"] });
    expect(recordPageView(recordPageState())).toBe("milestones");
  });

  it("marks the feature's sub-row by either of its identifiers, in its own workspace", () => {
    openRecordPage({ open: () => {} }, "acme", "APP-9");
    setRecordPageCrumb({ title: "Checkout flow", noun: "Features", workspace: "acme", refs: ["I-APP-3", "APP-9"] });
    const page = recordPageState();
    expect(isRecordPageOf(page, "acme", "APP-9")).toBe(true);
    expect(isRecordPageOf(page, "acme", "I-APP-3")).toBe(true);
    expect(isRecordPageOf(page, "other", "APP-9")).toBe(false);
    expect(isRecordPageOf(page, "acme", "APP-10")).toBe(false);
    setRecordPageCrumb({ title: "Beta launch", noun: "Milestones", workspace: "acme", refs: ["APP-9"] });
    expect(isRecordPageOf(recordPageState(), "acme", "APP-9")).toBe(false);
  });

  it("leaves the record when the rail asks for the page it is open over, with the experiment on only", () => {
    const calls: string[] = [];
    const nav = (labs: typeof ON) => ({ labs, view: "plan" as const, setView: (v: string) => calls.push(`view:${v}`), showAllTasks: () => calls.push("all"), close: () => calls.push("close") });
    openRecordPage({ open: () => {} }, "acme", "APP-9");
    navigateTo(nav(ON), "plan");
    expect(calls).toEqual(["close", "view:plan"]);
    calls.length = 0;
    navigateTo(nav(ON), "milestones");
    expect(calls).toEqual(["view:milestones"]);
    calls.length = 0;
    // Off: exactly as before, nothing closes.
    navigateTo(nav(OFF), "plan");
    expect(calls).toEqual(["view:plan"]);
  });
});

describe("Cmd/Ctrl+Enter on a row", () => {
  const enter = (over: Partial<KeyboardEvent> = {}) => ({ key: "Enter", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, target: null, ...over });

  it("asks the open it causes for the page, once", () => {
    notePageKey(enter({ metaKey: true }), false);
    expect(takePageKey()).toBe(true);
    expect(takePageKey()).toBe(false);
    notePageKey(enter({ ctrlKey: true }), false);
    expect(takePageKey()).toBe(true);
  });

  it("lasts while the key is handled, past the microtasks run between listeners, and is then forgotten", async () => {
    notePageKey(enter({ metaKey: true }), false);
    await Promise.resolve();
    await Promise.resolve();
    expect(takePageKey()).toBe(true);
    notePageKey(enter({ metaKey: true }), false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(takePageKey()).toBe(false);
  });

  it("is not a bare Enter, Shift or Alt with it, or a key in a field or a dialog", () => {
    notePageKey(enter(), false);
    notePageKey(enter({ metaKey: true, shiftKey: true }), false);
    notePageKey(enter({ ctrlKey: true, altKey: true }), false);
    notePageKey(enter({ metaKey: true }), true);
    notePageKey({ ...enter({ metaKey: true }), key: "k" }, false);
    expect(takePageKey()).toBe(false);
  });
});

describe("Back to drawer after a reload", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  function stubTab(stored: string[], historyIds: string[]) {
    vi.resetModules();
    const store = new Map<string, string>([["staple.recordPageEntries", JSON.stringify(stored)]]);
    vi.stubGlobal("window", {
      sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
      history: { state: { stapleOverlay: historyIds } },
      location: { href: "http://127.0.0.1/?issue=APP-9&page=full&tab=overview" },
    });
  }

  it("is offered again when the address is the entry Open full view pushed in this tab", async () => {
    stubTab(["ab12cd:4"], ["ab12cd:3", "ab12cd:4"]);
    const fresh = await import("./record-page");
    fresh.syncRecordPageFromUrl("?issue=APP-9&page=full&tab=overview");
    expect(fresh.recordPageState()).toMatchObject({ fromDrawer: true, entry: "ab12cd:4" });
  });

  it("is not offered for a link that named the page", async () => {
    stubTab(["ab12cd:4"], []);
    const fresh = await import("./record-page");
    fresh.syncRecordPageFromUrl("?issue=APP-9&page=full&tab=overview");
    expect(fresh.recordPageState()).toMatchObject({ fromDrawer: false, entry: null });
  });

  it("is not offered in a tab with nothing stored (the module as it was)", () => {
    syncRecordPageFromUrl("?issue=APP-9&page=full&tab=overview");
    expect(recordPageState()).toMatchObject({ fromDrawer: false });
  });
});
