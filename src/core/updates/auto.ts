import { spawn } from "node:child_process";
import { readConfig } from "../../config/file.js";
import { readCachedFleet } from "../cloud/fleet.js";
import type { BuildIdentity } from "./compare.js";
import { checksDisabled } from "./config.js";
import { preparedTarball, runLocalUpdate, type LocalUpdateOptions } from "./engine.js";
import { readUpdateHistory } from "./history.js";
import { registryFor } from "./http.js";
import { readUpdateLock, staleLockReason, UpdateLockBusyError } from "./lock.js";
import { computeUpdatePreflight, isHostIdle, runtimeInstallMode } from "./preflight.js";
import { cachedUpdate } from "./registry.js";
import { detectExternalRuntimeSwap, readUpdateState } from "./state.js";

interface AutomaticOptions extends Pick<LocalUpdateOptions,
  "home" | "now" | "entrypoint" | "binDir" | "loopbackRegistry" | "trustedRoots" | "skillOptions" | "onRestart"> {
  current: BuildIdentity;
  /** An installing UI server must leave its health check to a process that survives its restart. */
  detached?: boolean;
}

// Only act on the configured registry's cached result. The daily check owns all metadata requests.
function candidate(options: AutomaticOptions) {
  const { home, current, now = new Date() } = options;
  if (checksDisabled()) return;
  const loaded = readConfig(home);
  const config = loaded.config.updates;
  if (!config.check || config.mode === "notify" || runtimeInstallMode(home, current, options.entrypoint) !== "managed" ||
      detectExternalRuntimeSwap(home, current) || (config.followHub && readCachedFleet(home)?.policy?.mode === "auto")) return;
  const state = readUpdateState(home);
  if (state.registry !== registryFor(options) || state.consecutiveFailures ||
      (state.snoozedUntil && Date.parse(state.snoozedUntil) > +now)) return;
  const allowChannelSwitch = Object.hasOwn(loaded.updatesRaw, "channel");
  const update = cachedUpdate(state, current, config.channel, allowChannelSwitch);
  if (!update?.comparison.isUpdate || update.target.channel !== config.channel || state.skippedVersion === update.target.version) return;
  return { release: update.target, allowChannelSwitch, mode: config.mode };
}

export async function runAutomaticLocalUpdate(options: AutomaticOptions) {
  const { home, now } = options;
  const target = candidate(options);
  if (!target) return null;
  const lock = readUpdateLock(home);
  if (lock && !staleLockReason(lock)) return null;
  const { release, allowChannelSwitch, mode } = target;
  const previous = readUpdateHistory(home).find(row =>
    row.toVersion === release.version && row.toCommit === (release.commit ?? null));
  if (previous?.outcome === "failed" || previous?.outcome === "rolled_back") return null;

  const prepared = preparedTarball(home, release);
  if (prepared && mode === "download_then_ask") return null;
  const local = { ...options, release, allowChannelSwitch };
  const plan = computeUpdatePreflight(local);
  if (plan.blockers.length) return null;
  if (mode === "auto_idle" && plan.workers.some(w => w.missing.length || w.protocol < w.workerProtocolMin)) return null;
  const downloadOnly = mode === "download_then_ask" || !plan.isHostIdle;
  if (downloadOnly && prepared) return null;
  if (!downloadOnly && options.detached) {
    // The child repeats selection and preflight, then takes the normal update lock.
    const child = spawn(process.execPath, [options.entrypoint ?? process.argv[1]!, "update", "--trigger", "auto", "--yes"], {
      detached: true, stdio: "ignore", env: { ...process.env, STAPLE_HOME: home },
    });
    child.once("error", () => {}); // A later tick can retry a launch that never started.
    child.unref();
    return null;
  }

  try {
    return await runLocalUpdate({
      ...local, trigger: "auto", downloadOnly,
      canInstall: local => isHostIdle({ ...local, now, idleWindow: readConfig(home).config.updates.idleWindow }),
      isCancelled() {
        const latest = candidate(options);
        return latest?.mode !== mode || latest.release.version !== release.version ||
          latest.release.commit !== release.commit || latest.release.dist.integrity !== release.dist.integrity;
      },
    });
  } catch (error) {
    if (error instanceof UpdateLockBusyError) return null;
    throw error;
  }
}

export function startLocalAutoUpdates(home: string, current: BuildIdentity, options: Omit<AutomaticOptions, "home" | "current"> = {}) {
  let stopped = false;
  const tick = () => {
    if (!stopped) void runAutomaticLocalUpdate({ ...options, home, current }).catch(() => {
      // The engine records failures. Background work must never interrupt the UI.
    });
  };
  const timer = setInterval(tick, 15 * 60_000).unref();
  return { tick, stop() { stopped = true; clearInterval(timer); } };
}
