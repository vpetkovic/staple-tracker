/**
 * Find in a folder, as jobs: the web UI's `staple discover`, started by one request, read by
 * the next ones, and stoppable between any two.
 *
 * `scanForWorkspaces` reads a whole tree in one synchronous call, which is right for a command
 * and wrong for a server: every page on this computer and the phone on the tailnet share one
 * event loop with it. So a job walks the same tree with a {@link WorkspaceScan}, in slices of
 * at most {@link DISCOVER_SLICE_MS} with the loop let go between them, stops for good after
 * {@link DISCOVER_MAX_DIRS} folders (`limitReached`), and stops at once when cancelled.
 *
 * Jobs live in this process's memory only, a few at a time: a finished one is kept for
 * {@link DISCOVER_JOB_TTL_MS} so its results can be read and registered, then forgotten.
 * Nothing here registers anything; the route does, from a finished job's candidates.
 */
import { randomBytes } from "node:crypto";
import { displayHostPath } from "../core/folder-list.js";
import type { WorkspaceEntry } from "../core/hub.js";
import {
  classifyCandidates,
  WorkspaceScan,
  type ClassifiedCandidate,
  type RawCandidate,
  type RegistryView,
  type ScanReport,
} from "../core/discovery.js";
import { StapleError } from "../core/types.js";

/** The most folders one job reads. */
export const DISCOVER_MAX_DIRS = 20_000;
/** The longest one slice holds the event loop. */
export const DISCOVER_SLICE_MS = 10;
/** How long a finished job's results are kept. */
export const DISCOVER_JOB_TTL_MS = 10 * 60 * 1000;
/** The most jobs kept at once, and the most running at once. */
export const MAX_DISCOVER_JOBS = 8;
export const MAX_RUNNING_DISCOVER_JOBS = 2;
/** The most unreadable folders a view lists by path; the count is always whole. */
const DENIED_LISTED = 100;

export type DiscoverJobState = "running" | "done" | "cancelled" | "failed";

/** A job as a request sees it. */
export interface DiscoverJobView {
  id: string;
  root: string;
  displayRoot: string;
  state: DiscoverJobState;
  scannedDirs: number;
  maxDirs: number;
  maxDepth: number;
  /** The depth limit stopped the walk somewhere. */
  truncated: boolean;
  /** The folder bound stopped the walk before every folder was read. */
  limitReached: boolean;
  elapsedMs: number;
  /** Workspaces found so far, classified against the list as it is now. */
  candidates: ClassifiedCandidate[];
  denied: ScanReport["denied"];
  deniedCount: number;
  /** Folders not entered, counted by why. */
  skipped: Record<string, number>;
  error: string | null;
}

interface Job {
  id: string;
  scan: WorkspaceScan;
  state: DiscoverJobState;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
  timer: NodeJS.Immediate | null;
}

/** The classifier's view of a list of workspaces. */
export function registryViewOf(entries: readonly WorkspaceEntry[]): RegistryView {
  return {
    bySlug: (slug) => entries.find((entry) => entry.slug === slug),
    slugForPrefix: (prefix) => entries.find((entry) => entry.prefix === prefix)?.slug,
  };
}

export class DiscoverJobs {
  private readonly jobs = new Map<string, Job>();

  constructor(
    /** The list of workspaces now, for classifying what a job found. */
    private readonly entries: () => readonly WorkspaceEntry[],
    private readonly now: () => number = Date.now,
  ) {}

  /** Start a search under `root` (already expanded). Throws `not_found` / `validation` for a bad root. */
  start(root: string): DiscoverJobView {
    this.sweep();
    const running = [...this.jobs.values()].filter((job) => job.state === "running").length;
    if (running >= MAX_RUNNING_DISCOVER_JOBS) {
      throw new StapleError("conflict", `${running} searches are already running on this computer. Stop one, or wait for it to finish.`, { reason: "busy" });
    }
    const scan = new WorkspaceScan({ root, maxDirs: DISCOVER_MAX_DIRS });
    while (this.jobs.size >= MAX_DISCOVER_JOBS) {
      const finished = [...this.jobs.values()].find((job) => job.state !== "running");
      if (!finished) break;
      this.jobs.delete(finished.id);
    }
    const job: Job = { id: randomBytes(16).toString("base64url"), scan, state: "running", startedAt: this.now(), finishedAt: null, error: null, timer: null };
    this.jobs.set(job.id, job);
    this.schedule(job);
    return this.viewOf(job);
  }

  view(id: unknown): DiscoverJobView {
    return this.viewOf(this.get(id));
  }

  /** Stop a running job where it is; what it found so far stays readable. */
  cancel(id: unknown): DiscoverJobView {
    const job = this.get(id);
    if (job.state === "running") this.finish(job, "cancelled");
    return this.viewOf(job);
  }

  /** The raw candidate a job found in `dir`, for registering it. */
  candidate(id: unknown, dir: string): RawCandidate | undefined {
    return this.get(id).scan.report.candidates.find((c) => c.dir === dir);
  }

  /** Whether a job is still walking. */
  running(id: unknown): boolean {
    return this.get(id).state === "running";
  }

  /** Stop every job (the server is closing). */
  close(): void {
    for (const job of this.jobs.values()) if (job.state === "running") this.finish(job, "cancelled");
    this.jobs.clear();
  }

  private get(id: unknown): Job {
    this.sweep();
    const job = typeof id === "string" ? this.jobs.get(id) : undefined;
    if (!job) throw new StapleError("not_found", "That search has ended and its results were let go, or it was started by a server that has since restarted. Search again.");
    return job;
  }

  private schedule(job: Job): void {
    job.timer = setImmediate(() => this.slice(job));
  }

  private slice(job: Job): void {
    job.timer = null;
    if (job.state !== "running") return;
    const until = this.now() + DISCOVER_SLICE_MS;
    try {
      while (!job.scan.step(8)) {
        if (this.now() >= until) {
          this.schedule(job);
          return;
        }
      }
      this.finish(job, "done");
    } catch (error) {
      job.error = error instanceof Error ? error.message : String(error);
      this.finish(job, "failed");
    }
  }

  private finish(job: Job, state: DiscoverJobState): void {
    if (job.timer !== null) clearImmediate(job.timer);
    job.timer = null;
    job.state = state;
    job.finishedAt = this.now();
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, job] of this.jobs) {
      if (job.state !== "running" && job.finishedAt !== null && now - job.finishedAt > DISCOVER_JOB_TTL_MS) this.jobs.delete(id);
    }
  }

  private viewOf(job: Job): DiscoverJobView {
    const report = job.scan.report;
    const skipped: Record<string, number> = {};
    for (const entry of report.skipped) skipped[entry.reason] = (skipped[entry.reason] ?? 0) + 1;
    const candidates = [...report.candidates].sort((a, b) => a.dir.localeCompare(b.dir));
    return {
      id: job.id,
      root: report.root,
      displayRoot: displayHostPath(report.root),
      state: job.state,
      scannedDirs: report.scannedDirs,
      maxDirs: DISCOVER_MAX_DIRS,
      maxDepth: report.maxDepth,
      truncated: report.truncated,
      limitReached: report.limitReached,
      elapsedMs: (job.finishedAt ?? this.now()) - job.startedAt,
      candidates: classifyCandidates(candidates, registryViewOf(this.entries())),
      denied: report.denied.slice(0, DENIED_LISTED),
      deniedCount: report.denied.length,
      skipped,
      error: job.error,
    };
  }
}
