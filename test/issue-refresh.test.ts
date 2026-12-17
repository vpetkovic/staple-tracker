import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IssueRefresh, refreshMinutes, type RefreshJob } from "../src/core/integrations/issue-refresh.js";
import { StapleError } from "../src/core/types.js";

const activation = "2026-01-01T00:00:00.000Z";
const dirs: string[] = [];
function setup() {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(activation) + 600_000);
  const dir = mkdtempSync(join(tmpdir(), "refresh-"));
  dirs.push(dir);
  const job: RefreshJob = { key: "a", connection: "one", activation, page: vi.fn(async () => null), status: vi.fn() };
  const jobs = [job];
  const open = () => new IssueRefresh(dir, () => jobs);
  return { job, jobs, open };
}
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("joins launch and manual requests and stops the 15 minute timer at shutdown", async () => {
  const { job, open } = setup();
  const runs = open();
  runs.start();
  await Promise.all([runs.refresh(), runs.refresh()]);
  expect(job.page).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(900_000);
  expect(job.page).toHaveBeenCalledTimes(2);
  runs.close();
  await vi.advanceTimersByTimeAsync(900_000);
  expect(job.page).toHaveBeenCalledTimes(2);
  expect([1, 5, 10, 14, 15, 30, 60, 120].map(refreshMinutes)).toEqual([15, 5, 10, 15, 15, 30, 60, 15]);
});

it("resumes a bounded pass after restart and overlaps the start, never the end", async () => {
  const { job, open } = setup();
  let calls = 0;
  job.page = vi.fn(async () => String(++calls));
  await open().refresh();
  expect(calls).toBeGreaterThan(0);
  expect(calls).toBeLessThan(20);
  vi.advanceTimersByTime(3600000);
  job.page = vi.fn(async () => null);
  await open().refresh();
  expect(job.page).toHaveBeenCalledWith(activation, String(calls), expect.anything());
  await open().refresh();
  expect(job.page).toHaveBeenLastCalledWith("2026-01-01T00:08:00.000Z", undefined, expect.anything());
});

it("keeps the prior watermark after failure and honors rate limits across restart without stalling other accounts", async () => {
  const { job, jobs, open } = setup();
  const healthy = vi.fn(async () => null);
  jobs.push({ ...job, key: "b", connection: "two", page: healthy });
  job.page = vi.fn(async () => { throw new StapleError("rate_limited", "wait", { retryAfterSeconds: 120 }); });
  await open().refresh();
  await open().refresh();
  expect(job.page).toHaveBeenCalledTimes(1);
  expect(healthy).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(120_001);
  job.page = vi.fn(async () => null);
  await open().refresh();
  expect(job.page).toHaveBeenCalledWith(activation, undefined, expect.anything());
});

it("serializes one account, caps concurrent connections and aborts work at shutdown", async () => {
  const { job, jobs, open } = setup();
  let running = 0;
  let peak = 0;
  const connections = new Set<string>();
  const errors: string[] = [];
  jobs.length = 0;
  for (let i = 0; i < 10; i++) {
    const connection = String(i % 5);
    jobs.push({ ...job, key: String(i), connection, page: async (_since, _cursor, signal) => {
      if (connections.has(connection)) errors.push(connection);
      connections.add(connection);
      peak = Math.max(++running, peak);
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      connections.delete(connection);
      running--;
      return null;
    } });
  }
  const runs = open();
  const pass = runs.refresh();
  await Promise.resolve();
  runs.close();
  await pass;
  expect({ errors, peak, running }).toEqual({ errors: [], peak: 3, running: 0 });
  expect(job.status).not.toHaveBeenCalled();
});

it("discards a cycling continuation and resumes at the last complete boundary", async () => {
  const { job, open } = setup();
  job.page = vi.fn(async (_since, cursor) => cursor === "A" ? "B" : "A");
  await open().refresh();
  expect(job.status).toHaveBeenCalledWith("unavailable");
  job.page = vi.fn(async () => null);
  await open().refresh();
  expect(job.page).toHaveBeenCalledWith(activation, undefined, expect.anything());
});
