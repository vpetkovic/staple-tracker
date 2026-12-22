import { describe, expect, it, vi } from "vitest";
import { createFileCache, whenVisible } from "./file-bytes";

const file = (url: string) => ({ url, text: null });

describe("file cache", () => {
  it("shares a request and a retained URL across consumers and remounts, scoped to workspace", async () => {
    const load = vi.fn(async (ws: string, id: string) => file(ws + id));
    const retain = createFileCache(load);
    const a = retain("a", "1");
    const b = retain("a", "1");
    expect(await a.ready).toBe(await b.ready);
    a.release();
    b.release();
    expect(await retain("a", "1").ready).toBe(await a.ready);
    expect(await retain("b", "1").ready).toEqual(file("b1"));
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("caps a 117-file burst at four and skips queued files that lost all consumers", async () => {
    let peak = 0;
    let active = 0;
    const load = vi.fn(async (_ws: string, id: string) => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return file(id);
    });
    const retain = createFileCache(load);
    const rows = Array.from({ length: 117 }, (_, i) => retain("ws", String(i)));
    const last = rows.pop()!;
    last.release();
    await expect(last.ready).rejects.toThrow("no longer requested");
    await Promise.all(rows.map(row => row.ready));
    expect(peak).toBe(4);
    expect(load).toHaveBeenCalledTimes(116);
  });

  it("revokes the least recently used URL, skipping retained files until their last release", async () => {
    const revoke = vi.fn();
    const retain = createFileCache(async (_ws, id) => file(id), { capacity: 3, revoke });
    const add = async (id: string) => {
      const entry = retain("ws", id);
      await entry.ready;
      return entry;
    };
    const first = await add("1");
    const second = await add("1");
    first.release();
    (await add("2")).release();
    (await add("3")).release();
    (await add("2")).release();
    const fourth = await add("4");
    expect(revoke.mock.calls).toEqual([["3"]]);
    const again = await add("2");
    const fifth = await add("5");
    expect(revoke.mock.calls).toEqual([["3"]]);
    second.release();
    expect(revoke.mock.calls).toEqual([["3"], ["1"]]);
    again.release();
    fourth.release();
    fifth.release();
  });

  it("peeks at bytes already in hand without retaining or fetching them", async () => {
    const revoke = vi.fn();
    const load = vi.fn(async (_ws: string, id: string) => file(id));
    const retain = createFileCache(load, { capacity: 1, revoke });
    expect(retain.peek("ws", "1")).toBeNull();
    const first = retain("ws", "1");
    expect(retain.peek("ws", "1")).toBeNull();
    await first.ready;
    expect(retain.peek("ws", "1")).toEqual(file("1"));
    expect(retain.peek("other", "1")).toBeNull();
    first.release();
    const second = retain("ws", "2");
    await second.ready;
    expect(revoke.mock.calls).toEqual([["1"]]);
    expect(retain.peek("ws", "1")).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
    second.release();
  });

  it("frees the slot after a failed load and retries on demand", async () => {
    const load = vi.fn(async () => file("url")).mockRejectedValueOnce(new Error("missing"));
    const retain = createFileCache(load, { concurrency: 1 });
    const missing = retain("ws", "1");
    const queued = retain("ws", "2");
    await expect(missing.ready).rejects.toThrow("missing");
    await expect(queued.ready).resolves.toEqual(file("url"));
    await expect(retain("ws", "1").ready).resolves.toEqual(file("url"));
    expect(load).toHaveBeenCalledTimes(3);
  });
});

it("waits for intersection and loads once, with an immediate fallback", () => {
  const load = vi.fn();
  let notify!: (entries: { isIntersecting: boolean }[]) => void;
  const disconnect = vi.fn();
  const observe = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(cb: typeof notify) { notify = cb; }
    observe = observe;
    disconnect = disconnect;
  });
  try {
    const target = {} as Element;
    whenVisible(target, load);
    expect(observe).toHaveBeenCalledWith(target);
    notify([{ isIntersecting: false }]);
    expect(load).not.toHaveBeenCalled();
    notify([{ isIntersecting: true }]);
    expect(load).toHaveBeenCalledOnce();
    expect(disconnect).toHaveBeenCalled();
    vi.stubGlobal("IntersectionObserver", undefined);
    whenVisible(target, load);
    expect(load).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
