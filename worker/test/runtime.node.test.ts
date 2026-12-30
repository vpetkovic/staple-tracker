import { afterEach, expect, it, vi } from "vitest";
import { WindowLimiter } from "../src/limiter.js";
import { schedule } from "../src/scheduler.js";

afterEach(() => { vi.useRealTimers(); });

it("refuses the 121st request, expires idle counters and bounds distinct keys", async () => {
  vi.useFakeTimers();
  const limiter = new WindowLimiter(2);
  const attempt = async (key: string) => (await limiter.limit({ key })).success;
  for (let i = 0; i < 120; i++) expect(await attempt("a")).toBe(true);
  expect(await attempt("a")).toBe(false);
  expect(await attempt("b")).toBe(true);
  vi.advanceTimersByTime(59_999);
  expect(await attempt("a")).toBe(false);
  vi.advanceTimersByTime(1);
  expect(await attempt("c")).toBe(true);
  expect(limiter.size).toBe(1);
  expect(await attempt("a")).toBe(true);
  expect(await attempt("d")).toBe(true);
  expect(limiter.size).toBe(2);
});

it("runs every two minutes, skips overlaps and waits for the last run on stop", async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const run = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const stop = schedule(run);
  await vi.advanceTimersByTimeAsync(119_999);
  expect(run).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(run).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(run).toHaveBeenCalledTimes(1);
  finish();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(run).toHaveBeenCalledTimes(2);
  const stopped = vi.fn();
  const wait = stop().then(stopped);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(stopped).not.toHaveBeenCalled();
  finish();
  await wait;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(run).toHaveBeenCalledTimes(2);
});
