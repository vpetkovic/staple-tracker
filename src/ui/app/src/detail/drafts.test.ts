import { afterEach, describe, expect, it, vi } from "vitest";
import { createDraftStore } from "./drafts";

afterEach(() => vi.unstubAllGlobals());

describe("comment drafts", () => {
  it("persists exact text across reloads, isolates tickets and workspaces, and removes sent text", () => {
    const items = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, text: string) => items.set(key, text),
      removeItem: (key: string) => items.delete(key),
    });
    const store = createDraftStore();
    store.write("a", "1", " unfinished ");
    store.write("a", "2", "second");
    store.write("b", "1", "other");
    const restored = createDraftStore();
    expect(restored.read("a", "1")).toBe(" unfinished ");
    restored.clear("a", "1", " unfinished ");
    expect(items.size).toBe(2);
    expect(createDraftStore().read("a", "1")).toBe("");
    expect(restored.read("a", "2")).toBe("second");
    expect(restored.read("b", "1")).toBe("other");
  });

  it("keeps a newer edit if a previous send finishes after switching tabs", () => {
    const store = createDraftStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.write("a", "1", "sent");
    unsubscribe();
    store.write("a", "1", "next");
    store.clear("a", "1", "sent");
    expect(store.read("a", "1")).toBe("next");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("works from memory when storage is unavailable or denied", () => {
    const denied = () => { throw new Error("denied"); };
    vi.stubGlobal("sessionStorage", { getItem: denied, setItem: denied, removeItem: denied });
    const store = createDraftStore();
    expect(store.read("ws", "1")).toBe("");
    store.write("ws", "1", "test");
    expect(store.read("ws", "1")).toBe("test");
    store.clear("ws", "1", "test");
    expect(store.read("ws", "1")).toBe("");
  });
});
