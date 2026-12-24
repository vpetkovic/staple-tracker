import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../../config/atomic.js";
import { readCurrent } from "../../install/current.js";
import { relativeEntrypoint, versionDir } from "../../install/types.js";
import { checksDisabled, registryOrigin, type UpdateChannel, type UpdateConfig } from "./config.js";
import type { BuildIdentity } from "./compare.js";
import type { RegistryNotes, RegistryRelease } from "./registry.js";

export const DAY_MS = 86_400_000;

export interface UpdateState {
  registry: string | null;
  etag: string | null;
  lastCheckedAt: string | null;
  lastAutomaticCheckAt: string | null;
  nextAllowedCheckAt: string | null;
  checkReservedUntil?: string;
  backoffMs: number;
  consecutiveFailures: number;
  /** Pinned targets come from the same daily packument as the dist-tags. */
  releasesByVersion?: Record<string, RegistryRelease>;
  latestByChannel: Partial<Record<UpdateChannel, RegistryRelease>>;
  notesByChannel: Partial<Record<UpdateChannel, RegistryNotes[]>>;
  skippedVersion: string | null;
  snoozedUntil: string | null;
  seenReleaseVersion: string | null;
  updatedBannerUntil?: string | null;
  downloadedRelease: { version: string; path: string; integrity: string } | null;
  /** The last update, when its runtime failed its health check. The next one that installs clears it. */
  lastRollback: UpdateRollback | null;
}

export interface UpdateRollback {
  updateId: string;
  at: string;
  failedVersion: string;
  rolledBackTo: string;
  error: string;
  /** Workspaces the failed runtime had already migrated. Going back does not undo that. */
  migratedWorkspaces: string[];
}

function statePath(home: string) {
  return join(home, "updates", "state.json");
}

export function readUpdateState(home: string): UpdateState {
  const initial: UpdateState = {
    registry: null, etag: null, lastCheckedAt: null, lastAutomaticCheckAt: null, nextAllowedCheckAt: null,
    backoffMs: 0, consecutiveFailures: 0, latestByChannel: {}, notesByChannel: {},
    skippedVersion: null, snoozedUntil: null, seenReleaseVersion: null, downloadedRelease: null, lastRollback: null,
  };
  try {
    return { ...initial, ...JSON.parse(readFileSync(statePath(home), "utf8")) };
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return initial;
    throw error;
  }
}

export function writeUpdateState(home: string, state: UpdateState): void {
  writeFileAtomic(statePath(home), JSON.stringify(state) + "\n", { dirMode: 0o700 });
}

export function shouldRunAutomaticCheck(
  config: UpdateConfig, state: UpdateState, now = new Date(), registry = registryOrigin(config.registry),
): boolean {
  if (!config.check || checksDisabled()) return false;
  if (state.checkReservedUntil && +now < Date.parse(state.checkReservedUntil)) return false;
  // A successful daily check can still lack the requested origin or pinned versions.
  // Neither change bypasses a failed request's backoff or another process's reservation.
  if (state.consecutiveFailures === 0 && ((config.followHub && !state.releasesByVersion) ||
      (state.registry !== null && state.registry !== registry))) return true;
  if (state.nextAllowedCheckAt && +now < Date.parse(state.nextAllowedCheckAt)) return false;
  if (state.consecutiveFailures === 0 && state.lastAutomaticCheckAt && +now < Date.parse(state.lastAutomaticCheckAt) + DAY_MS) {
    return false;
  }
  return true;
}

/** The build an installed version is, read from its own package. A legacy install names only its version. */
export function installedBuild(home: string, version: string): BuildIdentity {
  const build: BuildIdentity = { version, channel: "dev" };
  try {
    const pkg = JSON.parse(readFileSync(join(versionDir(home, version), "package.json"), "utf8"));
    if (pkg.version === version) {
      const { commit, channel, workspaceSchema, hubSchema } = pkg.staple ?? {};
      if (typeof commit === "string" && /^[a-f0-9]{40}$/i.test(commit)) build.commit = commit;
      if (channel === "nightly" || channel === "stable") build.channel = channel;
      if (Number.isInteger(workspaceSchema)) build.workspaceSchema = workspaceSchema;
      if (Number.isInteger(hubSchema)) build.hubSchema = hubSchema;
    }
  } catch {
    // A legacy install can still report a version change without build metadata.
  }
  return build;
}

/** The runtime `current.json` selects, or null when none is installed or the pointer is malformed. */
export function selectedRuntime(home: string): BuildIdentity | null {
  const pointer = readCurrent(home);
  if (!pointer || !/^[\w][\w.+-]*$/.test(pointer.version) || pointer.entrypoint !== relativeEntrypoint(pointer.version)) return null;
  return installedBuild(home, pointer.version);
}

/** Whether two builds are the same release, and the same commit when both say which they are. */
export function sameBuild(a: Pick<BuildIdentity, "version" | "commit">, b: Pick<BuildIdentity, "version" | "commit">): boolean {
  return a.version === b.version && (!a.commit || !b.commit || a.commit.toLowerCase() === b.commit.toLowerCase());
}

export function detectExternalRuntimeSwap(home: string, running: BuildIdentity) {
  const selected = selectedRuntime(home);
  if (!selected || sameBuild(selected, running)) return null;
  return { state: "ready", label: "Restart to load", running, selected } as const;
}

/** `v1.2.0`, with a short commit when `other` carries the same version. */
export function buildLabel(build: BuildIdentity, other: BuildIdentity): string {
  const commit = build.version === other.version && build.commit ? ` (${build.commit.slice(0, 7)})` : "";
  return `v${build.version}${commit}`;
}

export function setSkippedVersion(home: string, skippedVersion: string | null) {
  writeUpdateState(home, { ...readUpdateState(home), skippedVersion });
  return { skippedVersion };
}

export function snoozeUpdate(home: string, hours: number | null) {
  const snoozedUntil = hours === null ? null : new Date(Date.now() + hours * 3600000).toISOString();
  writeUpdateState(home, { ...readUpdateState(home), snoozedUntil });
  return { snoozedUntil };
}
