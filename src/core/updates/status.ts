import { hostname } from "node:os";
import { join } from "node:path";
import { configFileFingerprint, configPath, readConfig } from "../../config/file.js";
import { defaultBinDir, launcherPath } from "../../install/launcher.js";
import { currentPath, versionDir } from "../../install/types.js";
import type { RestartAnnouncement } from "../../ui/running-server.js";
import { compareBuilds, type BuildIdentity } from "./compare.js";
import { registryOrigin, updateConsent, type UpdateChannel } from "./config.js";
import { readUpdateHistory, type UpdateHistoryEntry } from "./history.js";
import { readUpdateLock, staleLockReason } from "./lock.js";
import { computeUpdatePreflight, runtimeInstallMode, runtimeRequirements, type PreflightOptions } from "./preflight.js";
import { progressPath, readProgress } from "./progress.js";
import { cachedUpdate } from "./registry.js";
import { DOCS_ORIGIN } from "./release-notes.mjs";
import { listInstalledVersions } from "./retention.js";
import { discoverSkills } from "./skills.js";
import { detectExternalRuntimeSwap, readUpdateState, sameBuild, selectedRuntime } from "./state.js";

export function manualCommand(channel: UpdateChannel) {
  return "npx -y staple-cli@" + (channel === "stable" ? "latest" : "nightly") + " install --yes";
}

type StatusOptions = Pick<PreflightOptions, "entrypoint" | "binDir" | "now" | "skillOptions">;

function localFacts(home: string, running: BuildIdentity, options: StatusOptions) {
  const loaded = readConfig(home);
  const config = loaded.config.updates;
  const saved = readUpdateState(home);
  const installMode = runtimeInstallMode(home, running, options.entrypoint);
  const cached = !saved.registry || saved.registry === registryOrigin(config.registry)
    ? cachedUpdate(saved, running, config.channel, Object.hasOwn(loaded.updatesRaw, "channel")) : null;
  const externalSwap = detectExternalRuntimeSwap(home, running);
  const onChannel = (version: string) => version.includes("-nightly.") === (config.channel === "nightly");
  const progress = readProgress(home);
  const lock = readUpdateLock(home);
  return {
    running, selected: externalSwap?.selected ?? selectedRuntime(home), externalSwap, installMode,
    config, consent: updateConsent(config), latest: cached?.target ?? null, releases: cached?.releases ?? [],
    available: !!cached?.comparison.isUpdate, lock,
    progress: progress && (lock || onChannel(progress.targetVersion)) ? progress : null,
    lastRollback: saved.lastRollback, snoozedUntil: saved.snoozedUntil,
    skippedVersion: saved.skippedVersion && onChannel(saved.skippedVersion) ? saved.skippedVersion : null,
    dismissedNoticeVersion: saved.seenReleaseVersion, updatedBannerUntil: saved.updatedBannerUntil ?? null,
    downloadedRelease: saved.downloadedRelease?.version === cached?.target.version ? saved.downloadedRelease : null,
    lastCheckedAt: saved.lastCheckedAt, checkFailed: saved.consecutiveFailures > 0,
  };
}

function stateOf(facts: ReturnType<typeof localFacts>, blocked: boolean, now = Date.now()) {
  const { progress, latest, downloadedRelease } = facts;
  if (facts.installMode !== "managed") return "unmanaged";
  const active = facts.lock && !staleLockReason(facts.lock, now);
  if (progress?.state === "running" && active) {
    switch (progress.phase) {
      case "download": return "downloading";
      case "switch": case "skills": return "switching";
      case "restart": return progress.checkingHealth ? "checking_health" : "restarting";
      default: return "preparing";
    }
  }
  if (facts.externalSwap) return "ready";
  if (facts.lastRollback) return "rolled_back";
  if (progress?.state === "failed" && facts.skippedVersion !== progress.targetVersion &&
      !sameBuild(facts.running, { version: progress.targetVersion })) return "failed";
  if (progress?.state === "waiting" && (active || downloadedRelease)) return "waiting";
  if (downloadedRelease && downloadedRelease.version !== facts.running.version) return "ready";
  if (facts.updatedBannerUntil && Date.parse(facts.updatedBannerUntil) > now) return "updated";
  if (facts.checkFailed) return "check_failed";
  if (facts.available && latest) {
    if (facts.skippedVersion === latest.version) return "skipped";
    return blocked ? "blocked" : "available";
  }
  return facts.consent === "on" ? "current" : facts.consent;
}

/** What the running version brought since the one it replaced, for What's new after an update. */
function installedReleases(home: string, running: BuildIdentity, history: readonly UpdateHistoryEntry[]) {
  const { channel, version: installed } = running;
  if (channel === "dev") return [];
  const last = history.find(row => row.outcome === "installed" && row.trigger !== "rollback" && row.toVersion === installed);
  const from = last && { version: last.fromVersion, channel: last.fromVersion.includes("-nightly.") ? "nightly" as const : "stable" as const };
  return (readUpdateState(home).notesByChannel[channel] ?? []).filter(({ version }) => version === installed ||
    (from && compareBuilds(from, { version, channel }, { allowChannelSwitch: true }).isUpdate &&
      compareBuilds({ version, channel }, { version: installed, channel }).isUpdate));
}

export function buildUpdateStatus(home: string, running: BuildIdentity, options: StatusOptions = {}) {
  const facts = localFacts(home, running, options);
  const canSelfUpdate = facts.installMode === "managed";
  const plan = canSelfUpdate && facts.available && facts.latest
    ? computeUpdatePreflight({ ...options, home, current: running, release: facts.latest, allowChannelSwitch: true }) : null;
  const blockers = plan?.blockers ?? [];
  const warnings = plan?.warnings ?? [];
  const preflightSummary = plan && {
    schemaRises: plan.schemaRises, requiredBytes: plan.requiredBytes, availableBytes: plan.availableBytes,
    liveRuns: plan.liveRuns, isHostIdle: plan.isHostIdle, databases: plan.databases, servers: plan.servers, workers: plan.workers,
    nodeEngine: plan.nodeEngine, launcherWritable: plan.launcherWritable,
  };
  const history = readUpdateHistory(home, { limit: 10 });
  return {
    ...facts, state: stateOf(facts, blockers.length > 0, options.now?.getTime()), hostName: hostname(), nodeVersion: process.versions.node, canSelfUpdate,
    manualCommand: canSelfUpdate ? null : manualCommand(facts.config.channel), preflightSummary, blockers, warnings,
    skills: discoverSkills(options.skillOptions || {}), installedVersions: listInstalledVersions(home),
    history, installedReleases: installedReleases(home, running, history), docsOrigin: DOCS_ORIGIN,
  };
}

/** Each server owns one cache. Never scan skills, version trees, history or databases on a poll. */
export function runtimePollReader(running: BuildIdentity) {
  let key = "";
  let blocked = false;
  let facts: ReturnType<typeof localFacts> | undefined;
  return (home: string, restartAnnounced: RestartAnnouncement | null) => {
    const paths = [configPath(home), currentPath(home), join(home, "updates/state.json"), progressPath(home),
      join(home, "runtime/update.lock"), launcherPath(defaultBinDir())];
    if (facts?.selected) paths.push(join(versionDir(home, facts.selected.version), "package.json"));
    const stamp = home + "|" + paths.map(configFileFingerprint).join("|");
    if (!facts || stamp !== key) {
      facts = localFacts(home, running, {});
      blocked = !!(facts.installMode === "managed" && facts.available && facts.latest &&
        runtimeRequirements(home, facts.latest).requirements.length);
      key = stamp;
    }
    return {
      version: running.version, commit: running.commit ?? null, channel: running.channel,
      selectedVersion: facts.selected?.version ?? null, selectedCommit: facts.selected?.commit ?? null,
      state: restartAnnounced ? "restarting" : stateOf(facts, blocked), restartAnnounced,
    };
  };
}
