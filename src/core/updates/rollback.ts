import { randomUUID } from "node:crypto";
import { readCurrent } from "../../install/current.js";
import { defaultBinDir } from "../../install/launcher.js";
import { verifyRuntimeTree } from "../../install/manifest.js";
import { rollbackRuntime } from "../../install/runtime.js";
import { versionDir } from "../../install/types.js";
import { readServerRecords } from "../../ui/running-server.js";
import { StapleError } from "../types.js";
import type { BuildIdentity } from "./compare.js";
import { appendUpdateHistory, type UpdateHistoryEntry } from "./history.js";
import { acquireUpdateLock } from "./lock.js";
import { inspectDatabases, runtimeInstallMode } from "./preflight.js";
import { cancellationRequested, writeProgress } from "./progress.js";
import { restartAndVerifyServers } from "./restart.js";
import { detectExternalRuntimeSwap, installedBuild, readUpdateState, selectedRuntime, writeUpdateState } from "./state.js";

export function previewRollback(home: string, current: BuildIdentity) {
  const pointer = readCurrent(home);
  const target = pointer?.previousVersion;
  const blockers: string[] = [];
  if (runtimeInstallMode(home, current) !== "managed" || detectExternalRuntimeSwap(home, current) || !selectedRuntime(home)) {
    blockers.push("Start Staple with the selected managed runtime before rolling back.");
  }
  if (!target || !/^[\w][\w.+-]*$/.test(target)) {
    return { current, targetVersion: null, blockers: [...blockers, "No previous runtime is recorded."], warnings: [] };
  }
  const previous = installedBuild(home, target);
  const verification = verifyRuntimeTree(versionDir(home, target), { expectVersion: target });
  blockers.push(...verification.problems);
  const local = inspectDatabases(home, { ...previous, channel: previous.channel === "nightly" ? "nightly" : "stable", dist: {} });
  // Rolling back the program leaves upgraded databases alone. Surface these as warnings.
  return { current, targetVersion: target, previous, manifestHash: verification.manifestHash, blockers,
    warnings: [...local.warnings, ...local.blockers, "Rollback does not undo database migrations."],
    databases: local.databases, liveRuns: local.liveRuns, servers: readServerRecords(home) };
}

export async function runRollback(home: string, current: BuildIdentity, options: {
  jobId?: string; reservation?: string; progressFile?: string; restart?: boolean; targetVersion: string;
}) {
  const { jobId: id = randomUUID(), targetVersion } = options;
  const lock = acquireUpdateLock(home, { operation: "rollback", targetVersion, reservation: options.reservation });
  const started = Date.now();
  let phase: "preflight" | "switch" | "restart" = "preflight";
  const report = (state: string, details = {}) => writeProgress(home, { id, targetVersion, phase, state, ...details }, options.progressFile);
  const row: UpdateHistoryEntry = {
    id, trigger: "rollback", fromVersion: current.version, fromCommit: current.commit ?? null, toVersion: targetVersion,
    toCommit: null, migratedWorkspaces: [], skillsUpdated: [], at: "", durationMs: 0, outcome: "failed",
  };
  try {
    report("running");
    const plan = previewRollback(home, current);
    if (plan.targetVersion !== targetVersion || plan.blockers.length || !lock.ownsLock()) {
      throw new StapleError("conflict", plan.blockers.join("\n") || "The rollback target changed.");
    }
    row.warnings = plan.warnings;
    if (cancellationRequested(home, id)) {
      row.outcome = "cancelled";
      return row;
    }
    phase = "switch";
    report("running");
    rollbackRuntime({ home, binDir: defaultBinDir() });
    row.toCommit = selectedRuntime(home)?.commit ?? null;
    phase = "restart";
    report("running");
    const result = options.restart === false ? null : await restartAndVerifyServers({ home,
      onCheckingHealth: () => report("running", { checkingHealth: true }) });
    row.warnings.push(...(result?.warnings ?? []));
    if (result?.outcome === "failed") throw new StapleError("conflict", result.error);
    const recovery = result?.outcome === "rolled_back" ? result : null;
    if (recovery) {
      row.error = recovery.error;
      row.rolledBackTo = recovery.rolledBackTo;
      row.phaseFailed = phase;
    }
    writeUpdateState(home, { ...readUpdateState(home), updatedBannerUntil: null, lastRollback: recovery ? {
      at: new Date().toISOString(), updateId: id, failedVersion: targetVersion, rolledBackTo: recovery.rolledBackTo,
      migratedWorkspaces: [], error: recovery.error,
    } : null });
    row.outcome = recovery ? "rolled_back" : "installed";
    return row;
  } catch (error) {
    row.error = (error as Error).message;
    row.phaseFailed = phase;
    throw error;
  } finally {
    try {
      row.at = new Date().toISOString();
      row.durationMs = Date.now() - started;
      appendUpdateHistory(home, row);
      if (lock.ownsLock()) report(row.outcome, { error: row.error, rolledBackTo: row.rolledBackTo });
    } finally { lock.release(); }
  }
}
