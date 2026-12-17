import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../../config/atomic.js";
import { StapleError } from "../types.js";

const checkpoint = z.object({
  complete: z.number().optional(),
  pass: z.object({ start: z.number(), cursor: z.string() }).optional(),
});
export function refreshMinutes(value: number): number {
  return [5, 10, 15, 30, 60].includes(value) ? value : 15;
}

export interface RefreshJob {
  /** Includes the receiving set and activation, so a new audience never inherits an old checkpoint. */
  key: string;
  connection: string;
  activation: string;
  /** Resolve only after publishing every observation durably. */
  page(since: string, cursor: string | undefined, signal: AbortSignal): Promise<string | null>;
  status(state: "current" | "catching-up" | "rate-limited" | "unavailable" | "access"): void;
}

function read<T>(file: string, schema: z.ZodType<T>): T | undefined {
  try { return schema.parse(JSON.parse(readFileSync(file, "utf8"))); } catch { return undefined; }
}
function save(file: string, value: unknown) {
  writeFileAtomic(file, JSON.stringify(value), { mode: 0o600, dirMode: 0o700 });
}

/** The UI server owns one scheduler. No provider work on the fast fingerprint poll. */
export class IssueRefresh {
  private timer?: ReturnType<typeof setInterval>;
  private pending?: Promise<void>;
  private readonly controller = new AbortController();

  constructor(private readonly directory: string, private readonly jobs: () => RefreshJob[]) {}

  start(minutes = 15) {
    this.schedule(minutes);
    void this.refresh().catch(() => {});
  }
  schedule(minutes: number) {
    clearInterval(this.timer);
    if (this.controller.signal.aborted) return;
    this.timer = setInterval(() => { void this.refresh().catch(() => {}); }, refreshMinutes(minutes) * 60_000);
    this.timer.unref();
  }
  close() {
    clearInterval(this.timer);
    this.controller.abort();
  }
  async changed(): Promise<void> {
    if (this.pending) await this.pending.catch(() => {});
    return this.refresh();
  }
  refresh(): Promise<void> {
    if (this.controller.signal.aborted) return Promise.resolve();
    return this.pending ??= Promise.resolve().then(() => this.run()).finally(() => { this.pending = undefined; });
  }

  private async run() {
    const groups = new Map<string, RefreshJob[]>();
    for (const job of this.jobs()) {
      const group = groups.get(job.connection) ?? [];
      group.push(job);
      groups.set(job.connection, group);
    }
    const queue = groups.values();
    const worker = async () => {
      for (const group of queue) {
        for (const job of group) {
          if (this.controller.signal.aborted) return;
          try { await this.visit(job); } catch { /* Removed workspace or unwritable checkpoint. Retry on next refresh. */ }
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  }

  private file(key: string) {
    return join(this.directory, createHash("sha256").update(key).digest("hex") + ".json");
  }

  private async visit(job: RefreshJob) {
    const limit = this.file("limit:" + job.connection);
    if ((read(limit, z.number()) ?? 0) > Date.now()) return job.status("rate-limited");
    const file = this.file("source:" + job.key);
    const state = read(file, checkpoint) ?? {};
    const start = state.pass?.start ?? Date.now();
    const since = new Date(Math.max(Date.parse(job.activation), (state.complete ?? 0) - 120_000)).toISOString();
    const { signal } = this.controller;
    const seen = new Set(state.pass ? [state.pass.cursor] : []);
    try {
      for (let page = 0; page < 8; page++) {
        const cursor = await job.page(since, state.pass?.cursor, signal);
        if (signal.aborted) return;
        if (cursor === null) {
          save(file, { complete: start });
          return job.status("current");
        }
        if (seen.has(cursor)) throw new StapleError("cursor_invalid", "Issue discovery repeated a page.");
        seen.add(cursor);
        state.pass = { start, cursor };
        save(file, state);
      }
      job.status("catching-up");
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof StapleError) {
        if (error.code === "rate_limited") {
          const seconds = Number(error.detail?.retryAfterSeconds);
          save(limit, Date.now() + 1000 * (Number.isFinite(seconds) && seconds > 0 ? seconds : 300));
          return job.status("rate-limited");
        }
        if (error.code === "auth" || error.code === "forbidden") return job.status("access");
      }
      // Opaque provider cursors expire. Restart from the last *complete* boundary.
      if (state.pass) save(file, { complete: state.complete });
      job.status("unavailable");
    }
  }
}
