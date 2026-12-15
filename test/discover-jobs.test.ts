/**
 * Find in a folder as a job: the walk is `scanForWorkspaces`'s, done a slice at a time with the
 * event loop let go between slices, bounded in folders, and stopped for good when cancelled.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkspaceScan, scanForWorkspaces } from "../src/core/discovery.js";
import { initWorkspace } from "../src/core/workspace.js";
import { DiscoverJobs, DISCOVER_SLICE_MS } from "../src/onboarding/discover-jobs.js";

let root: string;
let savedHome: string | undefined;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "staple-discover-jobs-")));
  savedHome = process.env.STAPLE_HOME;
  process.env.STAPLE_HOME = join(root, "staple-home");
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = savedHome;
  rmSync(root, { recursive: true, force: true });
});

/** `width` folders, each holding `width` more, under `<root>/tree`. */
function grid(width: number): string {
  const at = join(root, "tree");
  for (let i = 0; i < width; i += 1) for (let j = 0; j < width; j += 1) mkdirSync(join(at, `d${i}`, `e${j}`), { recursive: true });
  return at;
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("WorkspaceScan", () => {
  it("finds what scanForWorkspaces finds, a few folders at a time", () => {
    const at = grid(4);
    initWorkspace({ dir: join(at, "d1"), slug: "one" }).store.db.close();
    initWorkspace({ dir: join(at, "d2", "e3"), slug: "two" }).store.db.close();
    const whole = scanForWorkspaces({ root: at });
    const scan = new WorkspaceScan({ root: at });
    let steps = 0;
    while (!scan.step(3)) steps += 1;
    expect(steps).toBeGreaterThan(3);
    expect(scan.report.candidates.map((c) => c.slug)).toEqual(whole.candidates.map((c) => c.slug));
    expect(scan.report.scannedDirs).toBe(whole.scannedDirs);
    expect(scan.report.limitReached).toBe(false);
    expect(scan.step(3)).toBe(true);
  });

  it("stops at maxDirs and says so", () => {
    const at = grid(5); // 1 + 5 + 25 folders
    const scan = new WorkspaceScan({ root: at, maxDirs: 10 });
    while (!scan.step(4)) {
      /* walk */
    }
    expect(scan.report).toMatchObject({ scannedDirs: 10, limitReached: true });
    expect(scanForWorkspaces({ root: at }).limitReached).toBe(false);
  });
});

describe("DiscoverJobs", () => {
  it("lets the event loop go between slices", async () => {
    const at = grid(6);
    let clock = 0;
    // Every reading of the clock is a slice's worth later: each slice reads one batch.
    const jobs = new DiscoverJobs(() => [], () => (clock += DISCOVER_SLICE_MS));
    const started = jobs.start(at);
    expect(started.state).toBe("running");
    expect(started.scannedDirs).toBe(0);
    await turn();
    const early = jobs.view(started.id);
    expect(early.state).toBe("running");
    expect(early.scannedDirs).toBeGreaterThan(0);
    expect(early.scannedDirs).toBeLessThan(43);
    for (let i = 0; i < 50 && jobs.view(started.id).state === "running"; i += 1) await turn();
    expect(jobs.view(started.id)).toMatchObject({ state: "done", scannedDirs: 43 });
  });

  it("stops for good when cancelled, keeping what it read", async () => {
    const at = grid(6);
    let clock = 0;
    const jobs = new DiscoverJobs(() => [], () => (clock += DISCOVER_SLICE_MS));
    const started = jobs.start(at);
    await turn();
    const cancelled = jobs.cancel(started.id);
    expect(cancelled.state).toBe("cancelled");
    const read = cancelled.scannedDirs;
    for (let i = 0; i < 10; i += 1) await turn();
    expect(jobs.view(started.id)).toMatchObject({ state: "cancelled", scannedDirs: read });
    expect(read).toBeLessThan(43);
  });

  it("runs at most two searches at once, and forgets an unknown one", async () => {
    const at = grid(3);
    const jobs = new DiscoverJobs(() => []);
    jobs.start(at);
    jobs.start(at);
    expect(() => jobs.start(at)).toThrow(/already running/);
    expect(() => jobs.view("no-such-job")).toThrow(/Search again/);
    jobs.close();
  });
});
