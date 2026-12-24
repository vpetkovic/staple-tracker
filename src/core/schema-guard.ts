import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../config/home.js";
import { runningBuild } from "../package/version.js";
import { dataVersion } from "./db.js";
import { databasePath, readStampedVersion } from "./migrations/runner.js";
import { StapleError } from "./types.js";
import { compareBuilds } from "./updates/compare.js";
import { buildLabel, detectExternalRuntimeSwap } from "./updates/state.js";

export interface SchemaGuardOptions {
  kind: "workspace" | "hub";
  /** The newest schema this process was built for. */
  expectedMaxVersion: number;
  /** Named in the refusal; read from the connection when absent. */
  dbPath?: string;
  /** Whose `runtime/current.json` names the installed version; this process's home when absent. */
  home?: string;
}

/** Numbers only: a cached statement here would keep its connection alive (`StatementCache`). */
const observed = new WeakMap<DatabaseSync, { lastDataVersion: number; cachedSchemaVersion: number }>();

/**
 * Refuse a write from a process the database's schema has moved past.
 *
 * Opening a database checks its schema once. An MCP server, a UI server or an autopilot
 * driver then keeps the handle for days, and an update can migrate the file under it.
 *
 * `tx()` calls this right after `BEGIN IMMEDIATE`, and that position is the whole guarantee.
 * Taking the write lock brings the connection up to the newest commit, so `data_version`
 * already reflects a migration that has just finished, and no migration can start until this
 * transaction ends. A check made before the lock would leave a gap for one to land in.
 *
 * `data_version` moves only when another connection commits, so a process writing alone reads
 * the stamp once.
 */
export function assertSchemaCurrent(db: DatabaseSync, options: SchemaGuardOptions): void {
  const lastDataVersion = dataVersion(db);
  let seen = observed.get(db);
  if (seen?.lastDataVersion !== lastDataVersion) {
    seen = { lastDataVersion, cachedSchemaVersion: readStampedVersion(db) ?? 0 };
    observed.set(db, seen);
  }
  if (seen.cachedSchemaVersion <= options.expectedMaxVersion) return;
  throw new StapleError(
    "conflict",
    `This ${options.kind} database (${options.dbPath ?? databasePath(db)}) is now at schema version ` +
      `${seen.cachedSchemaVersion}, and this running Staple understands ${options.expectedMaxVersion}. ` +
      `Nothing was written. ${restartInstruction(options, seen.cachedSchemaVersion)}`,
  );
}

/** Names the installed version only when restarting into it would help. */
function restartInstruction({ kind, home }: SchemaGuardOptions, onDisk: number): string {
  try {
    const swap = detectExternalRuntimeSwap(home ?? stapleHome(), runningBuild());
    if (swap) {
      const understood = kind === "workspace" ? swap.selected.workspaceSchema : swap.selected.hubSchema;
      const helps = understood === undefined
        ? compareBuilds(swap.running, swap.selected, { allowChannelSwitch: true }).isUpdate
        : understood >= onDisk;
      if (helps) return `Restart this session to load ${buildLabel(swap.selected, swap.running)}.`;
    }
  } catch {
    // An unreadable pointer must not replace the refusal it was only going to decorate.
  }
  return "Restart Staple to load the newer runtime.";
}
