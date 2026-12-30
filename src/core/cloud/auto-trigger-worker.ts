/**
 * Detached background worker for CLI automatic cloud sync triggers.
 *
 * Spawned by `spawnCommandTrigger` with `detached: true, stdio: "ignore"` and
 * `.unref()` so interactive CLI commands exit immediately even when the network
 * is offline, blackholed, or slow. All consent, backoff, cooldown, and budget
 * enforcement still flows through `AutoSyncScheduler` and `autoSyncGate`.
 */
import { parseArgs } from "node:util";
import { openWorkspace } from "../open.js";
import { autoSyncConsented, type AutoSyncTrigger } from "./auto.js";
import { AutoSyncScheduler } from "./auto-sync.js";
import { locateAutoSyncTarget } from "./auto-triggers.js";

function isCliTrigger(value: string | undefined): value is Extract<AutoSyncTrigger, "startup" | "post-write"> {
  return value === "startup" || value === "post-write";
}

export async function runAutoSyncWorker(argv: readonly string[]): Promise<void> {
  let values: { home?: string; db?: string; trigger?: string };
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        home: { type: "string" },
        db: { type: "string" },
        trigger: { type: "string" },
      },
      strict: false,
    }) as { values: { home?: string; db?: string; trigger?: string } });
  } catch {
    return;
  }

  const home = typeof values.home === "string" && values.home.length > 0 ? values.home : null;
  const dbPath = typeof values.db === "string" && values.db.length > 0 ? values.db : null;
  const trigger = typeof values.trigger === "string" && isCliTrigger(values.trigger) ? values.trigger : null;
  if (!home || !dbPath || !trigger) return;

  const location = locateAutoSyncTarget(dbPath);
  if (!location) return;
  if (!autoSyncConsented(home, location.repositoryId)) return;

  let ws: ReturnType<typeof openWorkspace>;
  try {
    ws = openWorkspace(dbPath);
  } catch {
    return;
  }

  const scheduler = new AutoSyncScheduler({ home });
  try {
    await scheduler.request({ db: ws.store.db, repositoryId: location.repositoryId }, trigger);
  } catch {
    // Background worker must never surface an unhandled rejection.
  } finally {
    try {
      ws.store.db.close();
    } catch {
      /* already closed */
    }
  }
}
