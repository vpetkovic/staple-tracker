/** The pace live Analytics reads are held to (`paced`): never more than once an interval, and never put off for ever. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { paced } from "./use-analytics";

const INTERVAL = 30_000;
let seen: number[];
let pacer: ReturnType<typeof paced<number>>;
beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  seen = [];
  pacer = paced((version) => seen.push(version), INTERVAL);
});
afterEach(() => vi.useRealTimers());

it("passes the first at once and the newest of the rest at the end of the interval", () => {
  pacer.next(1);
  expect(seen).toEqual([1]);
  for (const version of [2, 3]) {
    vi.advanceTimersByTime(10_000);
    pacer.next(version);
  }
  vi.advanceTimersByTime(9_999);
  expect(seen).toEqual([1]);
  vi.advanceTimersByTime(1);
  expect(seen).toEqual([1, 3]);
  vi.advanceTimersByTime(INTERVAL);
  pacer.next(4);
  expect(seen).toEqual([1, 3, 4]);
});

it.each([["stands still", 0], ["was set back a day", -86_400_000]])("is not put off by one that comes every interval while the clock %s", (_, shift) => {
  pacer.next(1);
  // The server's half-minute mark, seen a little before each wait would end.
  for (const version of [2, 3]) {
    vi.setSystemTime(1_000_000 + shift);
    pacer.next(version);
    vi.advanceTimersByTime(INTERVAL - 3_000);
  }
  expect(seen).toEqual([1, 3]);
});

it("says nothing once it is stopped, and starts again when asked", () => {
  pacer.next(1);
  pacer.next(2);
  pacer.stop();
  vi.advanceTimersByTime(INTERVAL * 2);
  expect(seen).toEqual([1]);
  pacer.next(3);
  expect(seen).toEqual([1, 3]);
});
