import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { satisfies } from "semver";
import { readCurrent } from "../../install/current.js";
import { stagePayload, type StagedPayload } from "../../install/payload.js";
import { installStagedRuntime } from "../../install/runtime.js";
import { ENTRYPOINT_FILENAME } from "../../install/types.js";
import { runningBuild } from "../../package/version.js";
import { readServerRecords } from "../../ui/running-server.js";
import { StapleError } from "../types.js";
import { appendUpdateHistory, type UpdateHistoryEntry, type UpdatePhase } from "./history.js";
import { acquireUpdateLock } from "./lock.js";
import { computeUpdatePreflight, inspectDatabases, type LiveRun, type PreflightOptions, type UpdatePlan } from "./preflight.js";
import { cancellationRequested, writeProgress } from "./progress.js";
import type { VerificationOptions } from "./provenance.js";
import { rehearseMigrations } from "./rehearsal.js";
import { restartAndVerifyServers, type RestartResult } from "./restart.js";
import { pruneRetainedVersions } from "./retention.js";
import { applySkillUpdates } from "./skills.js";
import { DAY_MS, readUpdateState, writeUpdateState } from "./state.js";
import { downloadAndVerify } from "./verify.js";

export { computeUpdatePreflight, isHostIdle, type UpdatePlan, type PreflightOptions, type LiveRun } from "./preflight.js";

export type { RestartResult } from "./restart.js";

export interface RestartContext {
  home: string;
  plan: UpdatePlan;
  installation: ReturnType<typeof installStagedRuntime>;
  servers: ReturnType<typeof readServerRecords>;
}

export interface LocalUpdateOptions extends PreflightOptions, Pick<VerificationOptions, "loopbackRegistry" | "trustedRoots"> {
  jobId?: string;
  reservation?: string;
  progressFile?: string;
  trigger?: UpdateHistoryEntry["trigger"];
  force?: boolean;
  /** A policy may waive its clock window, never the activity check before cutover. */
  canInstall?: (local: ReturnType<typeof inspectDatabases>) => boolean;
  /** Interactive jobs can wait in place. Periodic fleet callers return and retry on the next tick. */
  waitForIdle?: boolean;
  downloadOnly?: boolean;
  isCancelled?: () => boolean;
  /** False leaves every running server on its old runtime until a person restarts it. */
  restart?: boolean;
  /** Replaces the restart phase. Defaults to `restartAndVerifyServers`. */
  onRestart?: (ctx: RestartContext) => Promise<RestartResult>;
}

export type UpdateResult = { id: string; warnings: string[] } & (
  | { outcome: "waiting"; waitingOnRuns: LiveRun[] }
  | { outcome: "downloaded" | "installed" | "cancelled" }
  | { outcome: "rolled_back"; rolledBackTo: string; error: string }
);

function checkPayload(staged: StagedPayload, plan: UpdatePlan) {
  const pkg = JSON.parse(readFileSync(join(staged.path, "package.json"), "utf8"));
  const { release } = plan;
  if (staged.version !== release.version || pkg.staple?.hubSchema !== release.hubSchema ||
      staged.workspaceSchema !== release.workspaceSchema || pkg.staple?.channel !== release.channel ||
      (release.commit && pkg.staple?.commit !== release.commit)) {
    throw new StapleError("conflict", "Staged build identity or schema differs from the selected release.");
  }
  if (pkg.engines?.node && !satisfies(process.version, pkg.engines.node)) {
    throw new StapleError("conflict", "Staged runtime requires Node " + pkg.engines.node);
  }
  return pkg.staple.release?.derived?.releasedSkillHashes as string[] | undefined;
}

export function preparedTarball(home: string, release: UpdatePlan["release"]) {
  const saved = readUpdateState(home).downloadedRelease;
  if (!saved || saved.version !== release.version || saved.integrity !== release.dist.integrity) return;
  const path = saved.path;
  if (typeof path === "string" && dirname(path) === join(home, "runtime/downloads") &&
      basename(path).startsWith("staple-cli-" + release.version + "-") && path.endsWith(".tgz") &&
      lstatSync(path, { throwIfNoEntry: false })?.isFile()) return path;
}

function schemaFacts({ databases }: Pick<UpdatePlan, "databases">) {
  return JSON.stringify(databases.map(({ kind, path, slug, fromSchema }) => [kind, path, slug, fromSchema]));
}

export async function runLocalUpdate(options: LocalUpdateOptions): Promise<UpdateResult> {
  const { home, release, trigger = "cli", current = runningBuild() } = options;
  const id = options.jobId ?? randomUUID(), started = Date.now();
  const lock = acquireUpdateLock(home, { operation: options.downloadOnly ? "download" : "install", targetVersion: release.version, reservation: options.reservation });
  const warnings: string[] = [], skillsUpdated: string[] = [];
  if (lock.staleBreak) warnings.push("Recovered a stale update lock: " + lock.staleBreak.reason);
  let phase: UpdatePhase | "preflight" = "preflight";
  let rehearsedWorkspaces: string[] = [];
  let planned: UpdatePlan["databases"] = [];
  let staged: StagedPayload | undefined;
  let downloadPath: string | undefined;
  let cancelled = false;
  let switched = false;
  let recorded = false;

  function progress(state: string, detail = {}) {
    const row = { id, targetVersion: release.version, phase, state, warnings, ...detail };
    writeProgress(home, row, options.progressFile);
  }
  function checkCancelled(sentinelOnly = false) {
    if (cancellationRequested(home, id) || (!sentinelOnly && options.isCancelled?.())) {
      cancelled = true;
      throw new StapleError("conflict", "Update cancelled.");
    }
  }
  function assertLockOwnership() {
    if (!lock.ownsLock()) throw new StapleError("conflict", "Update lock ownership changed.");
  }
  function clearPrepared(path: string) {
    if (!lock.ownsLock()) return;
    try {
      const state = readUpdateState(home);
      if (state.downloadedRelease?.path === path) writeUpdateState(home, { ...state, downloadedRelease: null });
      rmSync(path, { force: true });
    } catch (error) { warnings.push("Could not clear the prepared download: " + (error as Error).message); }
  }
  function begin(next: UpdatePhase) {
    assertLockOwnership();
    phase = next;
    progress("running");
  }
  /**
   * The workspaces whose schema rose since the plan: what a rollback leaves ahead of its runtime.
   * Every one the update could have migrated when the databases cannot be read to tell.
   */
  function migratedSincePlan() {
    try {
      const before = new Map(planned.map(({ path, fromSchema }) => [path, fromSchema]));
      const { databases, inspectionError } = inspectDatabases(home, release);
      if (inspectionError) throw new Error(inspectionError);
      return databases
        .filter(({ kind, path, fromSchema }) => kind === "workspace" && fromSchema > (before.get(path) ?? fromSchema))
        .map(({ slug }) => slug);
    } catch (error) {
      warnings.push("Could not check which workspaces were migrated: " + (error as Error).message);
      return rehearsedWorkspaces;
    }
  }
  function finish(outcome: UpdateHistoryEntry["outcome"], error?: string, rolledBackTo?: string) {
    const phaseFailed = error ? phase : undefined;
    const at = new Date().toISOString();
    const migratedWorkspaces = !switched ? [] : outcome === "installed" ? rehearsedWorkspaces : migratedSincePlan();
    appendUpdateHistory(home, {
      id, at, trigger, fromVersion: current.version, fromCommit: current.commit ?? null,
      toVersion: release.version, toCommit: release.commit ?? null, durationMs: Date.now() - started,
      outcome, phaseFailed, error, migratedWorkspaces, skillsUpdated, rolledBackTo, warnings,
    });
    recorded = true;
    if (!lock.ownsLock()) return;
    if (outcome === "installed" || rolledBackTo) {
      const lastRollback = rolledBackTo && error
        ? { updateId: id, at, failedVersion: release.version, rolledBackTo, error, migratedWorkspaces } : null;
      writeUpdateState(home, { ...readUpdateState(home), lastRollback,
        updatedBannerUntil: lastRollback ? null : new Date(Date.now() + DAY_MS).toISOString() });
    }
    progress(outcome, { error, rolledBackTo });
  }

  try {
    const plan = computeUpdatePreflight(options);
    planned = plan.databases;
    warnings.push(...plan.warnings);
    if (plan.blockers.length) throw new StapleError("conflict", plan.blockers.join("\n"));
    checkCancelled();
    begin("download");
    let reportedAt = Date.now();
    const prepared = preparedTarball(home, release);
    const download = await downloadAndVerify({
      ...options, current, requireSignatures: trigger === "policy" || trigger === "auto", deferState: true, preparedTarball: prepared,
      onVerify() { checkCancelled(); begin("verify"); },
      onProgress(receivedBytes, totalBytes) {
        if (Date.now() - reportedAt < 250) return;
        reportedAt = Date.now();
        progress("running", { receivedBytes, totalBytes });
      },
    }).catch((error: unknown) => {
      if (prepared && !cancelled && error instanceof StapleError && error.code === "validation") clearPrepared(prepared);
      throw error;
    });
    downloadPath = download.path;
    checkCancelled();
    begin("stage");
    staged = stagePayload({ home, from: download.path });
    const hashes = checkPayload(staged, plan);
    checkCancelled();
    begin("rehearse");
    rehearsedWorkspaces = rehearseMigrations({
      home, stagedEntrypoint: join(staged.path, ENTRYPOINT_FILENAME), databases: plan.databases,
    });

    // A driver can attach, or a workspace can be registered, while the download is in flight.
    let latest: ReturnType<typeof inspectDatabases>;
    let waiting: boolean;
    for (;;) {
      latest = inspectDatabases(home, release);
      if (latest.blockers.length || schemaFacts(latest) !== schemaFacts(plan) || readCurrent(home)?.version !== current.version) {
        throw new StapleError("conflict", "Local schema or runtime changed during preparation. Preview the update again.");
      }
      waiting = (plan.schemaRises && latest.liveRuns.length > 0 && !options.force) ||
        !!(options.canInstall && !options.canInstall(latest));
      checkCancelled();
      if (!waiting || !options.waitForIdle || options.downloadOnly) break;
      lock.renew();
      progress("waiting", { waitingOnRuns: latest.liveRuns });
      // Respond to cancellation promptly without scanning every workspace every second.
      for (let i = 0; i < 15; i++) {
        await delay(1000);
        assertLockOwnership();
        checkCancelled();
      }
    }
    if (options.downloadOnly || waiting) {
      assertLockOwnership();
      const downloadedRelease = { version: release.version, path: download.path, integrity: download.integrity };
      writeUpdateState(home, { ...readUpdateState(home), downloadedRelease });
      downloadPath = undefined;
      if (prepared) rmSync(prepared, { force: true });
      if (options.downloadOnly) {
        progress("downloaded");
        return { id, outcome: "downloaded", warnings };
      }
      progress("waiting", { waitingOnRuns: latest.liveRuns });
      return { id, outcome: "waiting", warnings, waitingOnRuns: latest.liveRuns };
    }

    begin("switch");
    // Close the race with a cancellation posted just before the phase changed.
    checkCancelled(true);
    const installation = installStagedRuntime({ home, staged });
    switched = true;
    begin("skills");
    if (options.skillOptions !== false) {
      try {
        const report = applySkillUpdates({ ...options.skillOptions, bundledVersion: release.version,
          bundledSkillPath: join(installation.versionPath, "skills/staple/SKILL.md"), releasedSkillHashes: hashes });
        for (const item of report.results) {
          if (item.outcome === "failed") warnings.push("Skill update failed for " + item.path + ": " + item.error);
          if (item.outcome === "installed" || item.outcome === "updated") skillsUpdated.push(item.path);
        }
      } catch (error) { warnings.push("Skill update failed: " + (error as Error).message); }
    }
    begin("restart");
    const { onRestart = () => restartAndVerifyServers({ home, binDir: dirname(plan.launcher),
      onCheckingHealth: () => progress("running", { checkingHealth: true }) }) } = options;
    const restart: RestartResult = options.restart === false ? { outcome: "skipped" }
      : await onRestart({ home, plan, installation, servers: readServerRecords(home) });
    warnings.push(...(restart.warnings ?? []));
    if (restart.outcome === "failed") throw new StapleError("conflict", restart.error);
    if (restart.outcome === "rolled_back") {
      finish("rolled_back", restart.error, restart.rolledBackTo);
      return { ...restart, id, warnings };
    }
    if (prepared) clearPrepared(prepared);
    try { pruneRetainedVersions(home); }
    catch (error) { warnings.push("Version pruning failed: " + (error as Error).message); }
    finish("installed");
    return { id, outcome: "installed", warnings };
  } catch (error) {
    if (recorded) throw error;
    if (cancelled) {
      finish("cancelled");
      return { id, outcome: "cancelled", warnings };
    }
    if (switched) warnings.push("The runtime pointer was switched before this failure.");
    finish("failed", (error as Error).message);
    throw error;
  } finally {
    try {
      if (staged) rmSync(staged.path, { recursive: true, force: true });
      if (downloadPath) rmSync(downloadPath, { force: true });
    } finally {
      lock.release();
    }
  }
}
