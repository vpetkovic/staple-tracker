import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireCachedFile, clearFileCache, peekCachedFile, releaseCachedFile } from "./file-cache";

describe("shared file blob cache", () => {
  let nextUrl = 0;
  const revoked: string[] = [];
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;

  beforeEach(() => {
    vi.useFakeTimers();
    nextUrl = 0;
    revoked.length = 0;
    URL.createObjectURL = vi.fn(() => `blob:test-${++nextUrl}`);
    URL.revokeObjectURL = vi.fn((url: string) => {
      revoked.push(url);
    });
    clearFileCache();
  });

  afterEach(() => {
    clearFileCache();
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    vi.useRealTimers();
  });

  it("deduplicates concurrent fetches and returns immediately once warm", async () => {
    const fetcher = vi.fn(async () => ({
      bytes: new Uint8Array([104, 105]).buffer,
      contentType: "text/plain; charset=utf-8",
    }));

    const a = acquireCachedFile("ws", "f1", fetcher);
    const b = acquireCachedFile("ws", "f1", fetcher);
    expect(a.immediate).toBeNull();
    expect(b.immediate).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);

    const [resA, resB] = await Promise.all([a.promise, b.promise]);
    expect(resA).toEqual({ url: "blob:test-1", text: "hi", contentType: "text/plain" });
    expect(resB).toBe(resA);
    expect(peekCachedFile("ws", "f1")).toBe(resA);

    const c = acquireCachedFile("ws", "f1", fetcher);
    expect(c.immediate).toBe(resA);
    expect(fetcher).toHaveBeenCalledTimes(1);

    releaseCachedFile("ws", "f1");
    releaseCachedFile("ws", "f1");
    vi.advanceTimersByTime(20_000);
    expect(revoked).toEqual([]);

    releaseCachedFile("ws", "f1");
    vi.advanceTimersByTime(14_999);
    expect(revoked).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(revoked).toEqual(["blob:test-1"]);
    expect(peekCachedFile("ws", "f1")).toBeNull();
  });

  it("cancels scheduled revocation when re-acquired during the grace window", async () => {
    const fetcher = vi.fn(async () => ({
      bytes: new Uint8Array([1, 2, 3]).buffer,
      contentType: "image/png",
    }));

    const first = acquireCachedFile("ws", "img1", fetcher);
    await first.promise;
    releaseCachedFile("ws", "img1");
    vi.advanceTimersByTime(10_000);

    const second = acquireCachedFile("ws", "img1", fetcher);
    expect(second.immediate?.url).toBe("blob:test-1");
    vi.advanceTimersByTime(20_000);
    expect(revoked).toEqual([]);
  });
});
