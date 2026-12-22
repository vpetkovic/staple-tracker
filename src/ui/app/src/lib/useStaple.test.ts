import { describe, expect, it, vi } from "vitest";
import { createRefreshTracker, POLL_TIMEOUT_MS, resourceAnswer } from "./useStaple";

describe("resource answers", () => {
  const data = { title: "a", children: [{ id: 1, owner: null }, { id: 2, owner: "b" }] };
  const held = { data, error: undefined, answered: "one", loading: false };

  it("reuses the entire held answer for equal JSON only when opted in and in the same scope", () => {
    const next = { children: structuredClone(data.children), title: "a" };
    expect(resourceAnswer(held, next, "one", true)).toBe(held);
    expect(resourceAnswer(held, next, "one", false).data).toBe(next);
    expect(resourceAnswer(held, next, "two", true).data).toBe(next);
  });

  it("adopts nested changes and changed array order", () => {
    const next = structuredClone(data);
    next.children[0]!.owner = "a";
    expect(resourceAnswer(held, next, "one", true).data).toBe(next);
    const reordered = { ...data, children: [...data.children].reverse() };
    expect(resourceAnswer(held, reordered, "one", true).data).toBe(reordered);
  });

  it("clears a stale warning on recovery without replacing equal data", () => {
    const recovered = resourceAnswer({ ...held, error: new Error("offline") }, structuredClone(data), "one", true);
    expect(recovered.data).toBe(data);
    expect(recovered.error).toBeUndefined();
  });
});

describe("post-write refresh", () => {
  it("waits for the reads started by the new version, including when the poll won the race", async () => {
    const tracker = createRefreshTracker();
    const version = tracker.advance();
    let answer!: () => void;
    tracker.track(new Promise<void>(resolve => { answer = resolve; }));
    tracker.commit(version);
    const settled = vi.fn();
    const pending = tracker.wait().then(settled);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    answer();
    await pending;
    expect(settled).toHaveBeenCalledOnce();
  });

  it("an interrupted read cannot unlock the newer refresh and a failed read settles it", async () => {
    const tracker = createRefreshTracker();
    const first = tracker.advance();
    const settled = vi.fn();
    const pending = tracker.wait().then(settled);
    tracker.commit(first);
    const second = tracker.advance();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(settled).not.toHaveBeenCalled();
    tracker.track(Promise.reject(new Error("offline")));
    tracker.commit(second);
    await pending;
    expect(settled).toHaveBeenCalledOnce();
  });

  it("bounds a stalled refresh", async () => {
    vi.useFakeTimers();
    try {
      const tracker = createRefreshTracker();
      tracker.advance();
      const pending = tracker.wait();
      await vi.advanceTimersByTimeAsync(POLL_TIMEOUT_MS);
      await pending;
    } finally {
      vi.useRealTimers();
    }
  });
});
