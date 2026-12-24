import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../../config/atomic.js";
import { StapleError } from "../types.js";
import { readUpdateLock, staleLockReason } from "./lock.js";
import { UPDATE_PHASES } from "./history.js";

const progress = z.object({
  id: z.string(), targetVersion: z.string(), phase: z.enum(["preflight", ...UPDATE_PHASES]),
  state: z.string(),
}).passthrough();
export type UpdateProgress = z.infer<typeof progress>;
export const progressPath = (home: string) => join(home, "updates/progress.json");

function readJson(path: string) {
  try { return JSON.parse(readFileSync(path, "utf8")) as unknown; }
  catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function readProgress(home: string): UpdateProgress | null {
  const parsed = progress.safeParse(readJson(progressPath(home)));
  return parsed.success ? parsed.data : null;
}

export function writeProgress(home: string, row: UpdateProgress, file?: string) {
  const data = JSON.stringify(row) + "\n";
  writeFileAtomic(progressPath(home), data, { dirMode: 0o700 });
  if (file && file !== progressPath(home)) writeFileAtomic(file, data);
}

export function cancelUpdate(home: string) {
  const job = readProgress(home);
  const lock = readUpdateLock(home);
  if (!job || !lock || staleLockReason(lock) || lock.targetVersion !== job.targetVersion ||
      !["running", "waiting"].includes(job.state) || !["preflight", "download", "verify", "stage", "rehearse"].includes(job.phase)) {
    throw new StapleError("conflict", "No active update can be cancelled before the switch.");
  }
  writeFileAtomic(join(home, "updates/cancel.json"), JSON.stringify({ id: job.id }), { dirMode: 0o700 });
  const current = readProgress(home);
  if (current?.id !== job.id || (current.state !== "cancelled" && ["switch", "skills", "restart"].includes(current.phase))) {
    throw new StapleError("conflict", "The update has already started switching.");
  }
  return { cancelled: true, jobId: job.id };
}

export function cancellationRequested(home: string, id: string) {
  const value = readJson(join(home, "updates/cancel.json"));
  return !!value && typeof value === "object" && "id" in value && value.id === id;
}
