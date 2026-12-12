import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "./api";
import { RECONNECTING_AFTER_MS, createConnectionTracker, currentConnection, refreshAfterWrite, startPolling } from "./useStaple";

describe("whether the server is answering", () => {
  it("is live while polls are answered, however far apart they are", () => {
    const tracker = createConnectionTracker();
    tracker.attempted(0);
    tracker.answered();
    // A background tab can go a minute between polls; no poll was waiting meanwhile.
    expect(tracker.state(60_000)).toBe("live");
  });

  it("does not flash on one dropped poll, and says so once polls stay unanswered", () => {
    const tracker = createConnectionTracker();
    tracker.attempted(0);
    expect(tracker.state(1500)).toBe("live");
    tracker.attempted(1500);
    tracker.attempted(3000);
    expect(tracker.state(RECONNECTING_AFTER_MS - 1)).toBe("live");
    // Counted from the first unanswered attempt, not the latest.
    expect(tracker.state(RECONNECTING_AFTER_MS)).toBe("reconnecting");
  });

  it("counts a poll that hangs, with no answer to report itself", () => {
    const tracker = createConnectionTracker();
    tracker.attempted(1000);
    expect(tracker.state(1000 + RECONNECTING_AFTER_MS)).toBe("reconnecting");
  });

  it("is live again at the first answer", () => {
    const tracker = createConnectionTracker();
    tracker.attempted(0);
    expect(tracker.state(10_000)).toBe("reconnecting");
    tracker.answered();
    expect(tracker.state(10_001)).toBe("live");
    tracker.attempted(20_000);
    expect(tracker.state(20_000 + RECONNECTING_AFTER_MS - 1)).toBe("live");
  });
});

describe("the page's poll loop", () => {
  const hang = () => new Promise<{ fingerprint: string }>(() => {});

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const start = (poll: (signal: AbortSignal) => Promise<{ fingerprint: string }>) => {
    const onAuthError = vi.fn();
    const stop = startPolling({ poll, fingerprint: { current: null }, onChange: () => {}, onAuthError });
    return { stop, onAuthError };
  };

  it("says reconnecting when a poll hangs, and live again at the next answer", async () => {
    let answer: (value: { fingerprint: string }) => void = () => {};
    const { stop } = start(() => new Promise((resolve) => (answer = resolve)));
    await vi.advanceTimersByTimeAsync(1500 + RECONNECTING_AFTER_MS);
    expect(currentConnection()).toBe("reconnecting");
    answer({ fingerprint: "f1" });
    await vi.advanceTimersByTimeAsync(0);
    expect(currentConnection()).toBe("live");
    stop();
  });

  it("is not reconnecting when the page is signed out", async () => {
    const { stop, onAuthError } = start(() => Promise.reject(new AuthError(401, "unauthorized", "token expired")));
    await vi.advanceTimersByTimeAsync(1500 + RECONNECTING_AFTER_MS * 2);
    expect(onAuthError).toHaveBeenCalledTimes(1);
    expect(currentConnection()).toBe("live");
    stop();
  });

  it("leaves live behind when it stops, so a page that polls again does not start reconnecting", async () => {
    const { stop } = start(hang);
    await vi.advanceTimersByTimeAsync(1500 + RECONNECTING_AFTER_MS);
    expect(currentConnection()).toBe("reconnecting");
    stop();
    expect(currentConnection()).toBe("live");
    const again = start(hang);
    await vi.advanceTimersByTimeAsync(1000);
    expect(currentConnection()).toBe("live");
    again.stop();
  });

  it("pauses polling while hidden and polls immediately when visible again", async () => {
    const listeners = new Set<() => void>();
    let visibilityState: "visible" | "hidden" = "visible";
    vi.stubGlobal("document", {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: (_type: string, fn: () => void) => void listeners.add(fn),
      removeEventListener: (_type: string, fn: () => void) => void listeners.delete(fn),
    });
    try {
      const poll = vi.fn(async () => ({ fingerprint: "f1" }));
      const { stop } = start(poll);
      await vi.advanceTimersByTimeAsync(1500);
      expect(poll).toHaveBeenCalledTimes(1);

      visibilityState = "hidden";
      for (const fn of listeners) fn();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(poll).toHaveBeenCalledTimes(1);

      visibilityState = "visible";
      for (const fn of listeners) fn();
      await vi.advanceTimersByTimeAsync(0);
      expect(poll).toHaveBeenCalledTimes(2);
      stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("a write's refresh", () => {
  it("refetches once with the fingerprint the write left", async () => {
    const fingerprint = { current: "f1" as string | null };
    const advance = vi.fn();
    await refreshAfterWrite(fingerprint, async () => ({ fingerprint: "f2" }), advance);
    expect(fingerprint.current).toBe("f2");
    expect(advance).toHaveBeenCalledTimes(1);
  });

  it("does not refetch again when a poll answered first with the write's fingerprint and refetched", async () => {
    const fingerprint = { current: "f1" as string | null };
    const advance = vi.fn();
    const refreshed = refreshAfterWrite(
      fingerprint,
      async () => {
        // The page's poll landed between the write and this read: it saw f2 and refetched.
        fingerprint.current = "f2";
        advance();
        return { fingerprint: "f2" };
      },
      advance,
    );
    await refreshed;
    expect(advance).toHaveBeenCalledTimes(1);
  });

  it("still refetches when the write left the fingerprint where it was", async () => {
    const fingerprint = { current: "f1" as string | null };
    const advance = vi.fn();
    await refreshAfterWrite(fingerprint, async () => ({ fingerprint: "f1" }), advance);
    expect(advance).toHaveBeenCalledTimes(1);
  });

  it("refetches anyway when the fingerprint cannot be read", async () => {
    const fingerprint = { current: "f1" as string | null };
    const advance = vi.fn();
    await refreshAfterWrite(fingerprint, async () => Promise.reject(new Error("down")), advance);
    expect(fingerprint.current).toBe("f1");
    expect(advance).toHaveBeenCalledTimes(1);
  });
});
