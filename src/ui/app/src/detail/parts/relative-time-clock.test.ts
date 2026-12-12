/**
 * The page's one clock (RelativeTime.tsx): however many readers subscribe, one interval runs,
 * none runs while nothing reads it or while the tab is hidden, and coming back ticks at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Listener = () => void;
const visibility = { state: "visible" as "visible" | "hidden", listeners: new Set<Listener>() };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", {
    get visibilityState() {
      return visibility.state;
    },
    addEventListener: (_type: string, listener: Listener) => visibility.listeners.add(listener),
    removeEventListener: (_type: string, listener: Listener) => visibility.listeners.delete(listener),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  visibility.state = "visible";
  visibility.listeners.clear();
});

describe("the shared clock", () => {
  it("runs one interval for any number of readers, and none once they are gone", async () => {
    const { subscribeClock } = await import("./RelativeTime");
    const ticks: number[] = [];
    const unsubscribe = Array.from({ length: 100 }, (_, i) => subscribeClock(() => ticks.push(i)));
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(60_000);
    expect(ticks).toHaveLength(100);
    for (const stop of unsubscribe) stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops while the tab is hidden and ticks as soon as it is back", async () => {
    const { readClock, subscribeClock } = await import("./RelativeTime");
    let ticks = 0;
    const stop = subscribeClock(() => (ticks += 1));
    visibility.state = "hidden";
    for (const listener of [...visibility.listeners]) listener();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5 * 60_000);
    expect(ticks).toBe(0);
    visibility.state = "visible";
    for (const listener of [...visibility.listeners]) listener();
    expect(ticks).toBe(1);
    expect(readClock().getTime()).toBe(Date.now());
    expect(vi.getTimerCount()).toBe(1);
    stop();
  });
});
