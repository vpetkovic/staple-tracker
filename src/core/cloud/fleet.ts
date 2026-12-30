import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../../config/atomic.js";
import { readConfig } from "../../config/file.js";
import { runningBuild } from "../../package/version.js";
import { Hub } from "../hub.js";
import { HUB_SCHEMA_VERSION, WORKSPACE_SCHEMA_VERSION } from "../schema.js";
import { StapleError } from "../types.js";
import { compareBuilds, type BuildIdentity } from "../updates/compare.js";
import { checksDisabled } from "../updates/config.js";
import { runLocalUpdate, type LocalUpdateOptions } from "../updates/engine.js";
import { registryFor } from "../updates/http.js";
import { readUpdateLock } from "../updates/lock.js";
import { computeUpdatePreflight, isHostIdle, runtimeInstallMode } from "../updates/preflight.js";
import { assertReleaseVersion, checkForUpdates } from "../updates/registry.js";
import { detectExternalRuntimeSwap, readUpdateState } from "../updates/state.js";
import { AUTO_SYNC_SESSION_INTERVAL_MS } from "./auto.js";
import { readAutoSyncState } from "./auto-state.js";
import { cloudCodeOf, fetchCapabilities, fleetRequest, sessionProtocol, type Capabilities, type RequestOptions } from "./client.js";
import { connectionGuard } from "./connection-guard.js";
import { listConnections, readConnection, type CloudConnection } from "./connection.js";
import { parseEndpoint } from "./endpoint.js";
import { requireHubSession } from "./hub-registry-service.js";
import { capabilityNames } from "./worker-status.js";
import { describeWorkspace } from "./hub-scope.js";

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const counter = z.number().int().nonnegative().safe();
const deviceId = z.string().min(1).max(200);
const version = z.string().max(64).refine(version => {
  const build = { version, channel: "dev" as const };
  return compareBuilds(build, build).relation === "same";
});
export const fleetSettings = z.object({
  mode: z.enum(["off", "notify", "auto"]), channel: z.enum(["stable", "nightly"]),
  target: z.union([z.literal("latest"), version]),
  installWindow: z.object({ start: clock, end: clock }).nullable().optional(),
  priorityDeviceId: deviceId.nullish(), triggerNonce: counter.optional(),
});
const policySchema = fleetSettings.extend({
  revision: counter, triggerNonce: counter, updatedAt: z.string(), updatedByDeviceId: deviceId,
});
export type FleetPolicy = z.infer<typeof policySchema>;
export type FleetPolicyInput = z.infer<typeof fleetSettings>;

const progress = z.object({
  updateState: z.enum(["current", "available", "downloading", "preparing", "ready", "waiting", "updating",
    "updated", "failed", "rolled_back", "blocked", "newer_than_target", "check_failed", "off", "unmanaged"]),
  targetVersion: version.nullable(), errorCode: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/).nullable(),
});
type Progress = z.infer<typeof progress>;
const runtime = progress.extend({
  version, channel: z.enum(["stable", "nightly", "dev"]), commit: z.string().regex(/^[0-9a-f]{40}$/).nullable(),
  installMode: z.enum(["managed", "npx", "source"]), platformFamily: z.enum(["linux", "macos", "windows", "other"]),
  nodeMajor: counter, workspaceSchema: counter, hubSchema: counter, following: z.boolean(),
  schemaAheadWorkspaces: z.array(z.object({ slug: z.string().max(64).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/), count: counter.optional() })).max(50).nullable(),
});
const reportedRuntime = runtime.extend({ reportedAt: z.string() });
const snapshot = z.object({
  policy: policySchema.nullable(),
  devices: z.array(z.object({
    deviceId, label: z.string().nullable(), lastSeenAt: counter.nullable(),
    runtime: reportedRuntime.nullable(),
  })),
});
const cache = snapshot.merge(progress).extend({
  scope: z.string(), status: z.enum(["ok", "offline", "revoked"]), fetchedAt: z.string().nullable(),
  handledTriggerNonce: counter,
});
export type CachedFleet = z.infer<typeof cache>;
const storedCache = cache.extend({ movingTo: z.string().optional() });

export interface FleetOptions extends RequestOptions, Pick<LocalUpdateOptions,
  "home" | "now" | "binDir" | "entrypoint" | "skillOptions" | "trustedRoots" | "loopbackRegistry" | "onRestart"> {
  current?: BuildIdentity;
}

function hubConnection(home: string) {
  if (!existsSync(join(home, "hub.db"))) return null;
  const hub = Hub.openReadOnly(home);
  try {
    const id = hub.storedHubId();
    if (!id) return null;
    const connection = readConnection(home, id);
    return connection?.repositoryId === id ? connection : null;
  } finally { hub.close(); }
}

// A reconnect to a different hub must not inherit a trigger or delete its report.
function scopeOf({ repositoryId, deviceId, endpoint }: CloudConnection) {
  return createHash("sha256").update(JSON.stringify([repositoryId, deviceId, endpoint])).digest("hex");
}

export function readCachedFleet(home: string): CachedFleet | null {
  try {
    const parsed = storedCache.safeParse(JSON.parse(readFileSync(join(home, "updates/fleet.json"), "utf8")));
    if (!parsed.success) return null;
    const connection = hubConnection(home);
    if (!connection) return null;
    const scope = scopeOf(connection);
    const { movingTo, ...cached } = parsed.data;
    if (scope !== cached.scope && scope !== movingTo) return null;
    return { ...cached, scope };
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Which of the listed computers is this one. */
export function fleetDeviceId(home: string) {
  return hubConnection(home)?.deviceId ?? null;
}

function save(home: string, value: z.infer<typeof storedCache>) {
  writeFileAtomic(join(home, "updates/fleet.json"), JSON.stringify(value) + "\n", { mode: 0o600, dirMode: 0o700 });
}

function pausedWorkspaces(home: string) {
  const paused: { slug: string }[] = [];
  if (!existsSync(join(home, "hub.db"))) return paused;
  const hub = Hub.openReadOnly(home);
  try {
    for (const entry of hub.list()) {
      const { slug } = entry;
      if (!entry.path || slug.length > 64 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) continue;
      const id = describeWorkspace(entry).repositoryId ?? entry.repositoryId;
      if (id && readAutoSyncState(home, id).lastFailure?.code === "schema_ahead") paused.push({ slug });
      if (paused.length === 50) break;
    }
    return paused;
  } finally { hub.close(); }
}

function state(updateState: Progress["updateState"], targetVersion: string | null = null, errorCode: string | null = null): Progress {
  return { updateState, targetVersion, errorCode };
}

function localProgress(home: string, current: BuildIdentity): Progress {
  const lock = readUpdateLock(home);
  if (lock) return state(lock.operation === "download" ? "downloading" : "updating", lock.targetVersion);
  const swap = detectExternalRuntimeSwap(home, current);
  if (swap) return state("ready", swap.selected.version);
  const saved = readUpdateState(home);
  if (saved.downloadedRelease) return state("ready", saved.downloadedRelease.version);
  const latest = saved.latestByChannel[readConfig(home).config.updates.channel];
  if (latest && compareBuilds(current, latest).isUpdate) return state("available", latest.version);
  return state("current");
}

export function buildSelfRuntimeReport(home: string, current: BuildIdentity, entrypoint?: string) {
  const platformFamily = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows"
    : process.platform === "linux" ? "linux" : "other";
  return runtime.parse({
    version: current.version, commit: current.commit?.toLowerCase() ?? null, channel: current.channel,
    installMode: runtimeInstallMode(home, current, entrypoint), platformFamily, nodeMajor: Number(process.versions.node.split(".")[0]),
    workspaceSchema: current.workspaceSchema ?? WORKSPACE_SCHEMA_VERSION, hubSchema: current.hubSchema ?? HUB_SCHEMA_VERSION,
    schemaAheadWorkspaces: pausedWorkspaces(home), following: readConfig(home).config.updates.followHub,
    ...localProgress(home, current),
  });
}

const disconnected = { supported: false, reason: "disconnected" } as const;
const unsupported = { supported: false, reason: "worker_lacks_fleet" } as const;
function withdrawalPath(home: string, connection: CloudConnection) {
  return join(home, "updates", "withdraw-" + scopeOf(connection));
}

// The copy contains the same reports. Keep the original intent for the old
// service too, even if the process stops before the connection rename.
export function carryFleetState(home: string, from: CloudConnection, to: CloudConnection): void {
  // Losing handledTriggerNonce would let an old update bypass the install
  // window again. Accept either side of the atomic rename until the next save.
  const prior = readCachedFleet(home);
  if (prior?.scope === scopeOf(from)) save(home, { ...prior, movingTo: scopeOf(to) });
  if (existsSync(withdrawalPath(home, from))) {
    writeFileAtomic(withdrawalPath(home, to), "", { mode: 0o600, dirMode: 0o700 });
  }
}

async function contact(home: string, connection: CloudConnection, { fetchImpl, timeoutMs }: RequestOptions) {
  const endpoint = parseEndpoint(connection.endpoint);
  const options = { fetchImpl, timeoutMs, redirect: "error" as const };
  const { token, connection: active } = requireHubSession(home, connection.repositoryId, options);
  if (scopeOf(active) !== scopeOf(connection)) return disconnected;
  let capabilities: Capabilities;
  try {
    capabilities = await fetchCapabilities(endpoint, { ...options, home });
  } catch (error) {
    if (cloudCodeOf(error) === "protocol_unsupported") return unsupported;
    throw error;
  }
  if (capabilities.fleet !== true) return unsupported;
  const args = { repositoryId: connection.repositoryId, deviceId: connection.deviceId, token };
  const negotiated = { ...options, protocol: sessionProtocol(capabilities) };
  const send = (action: Parameters<typeof fleetRequest>[2]) => fleetRequest(endpoint, args, action, negotiated);
  const pending = withdrawalPath(home, connection);
  if (existsSync(pending)) {
    await send({ method: "DELETE", route: "/devices/self" });
    rmSync(pending, { force: true });
  }
  return { supported: true, send, capabilities, connection } as const;
}

/** Persist the intent before attempting the network. No background polling while consent is off. */
export async function withdrawFleetReport(options: { home: string } & RequestOptions) {
  const { home } = options;
  const connection = hubConnection(home);
  if (!connection) return { ...disconnected, pending: false };
  using _guard = connectionGuard(home, connection.repositoryId);
  writeFileAtomic(withdrawalPath(home, connection), "", { mode: 0o600, dirMode: 0o700 });
  const previous = readCachedFleet(home);
  if (previous) {
    for (const device of previous.devices) if (device.deviceId === connection.deviceId) device.runtime = null;
    save(home, { ...previous, ...state("off") });
  }
  try {
    const session = await contact(home, connection, options);
    return session.supported ? { supported: true, pending: false } : { ...session, pending: true };
  } catch (error) {
    return { supported: false, pending: true, reason: cloudCodeOf(error) ?? "unavailable" };
  }
}

type PolicyChange = { policy: FleetPolicyInput; expectedRevision: number } | ((policy: FleetPolicy | null) => FleetPolicyInput);

async function writePolicy(home: string, change: PolicyChange) {
  const connection = hubConnection(home);
  if (!connection) return disconnected;
  using _guard = connectionGuard(home, connection.repositoryId);
  const session = await contact(home, connection, {});
  if (!session.supported) return session;
  if (typeof change === "function") {
    const { policy } = snapshot.parse(await session.send({ method: "GET", route: "" }));
    change = { policy: change(policy), expectedRevision: policy?.revision ?? 0 };
  }
  const result = await session.send({
    method: "PUT", route: "/policy", body: fleetSettings.parse(change.policy), expectedRevision: counter.parse(change.expectedRevision),
  });
  const { policy } = z.object({ policy: policySchema }).parse(result);
  // The next reader starts from this policy and its revision, not from the one it replaced.
  const cached = readCachedFleet(home);
  if (cached?.scope === scopeOf(connection)) save(home, { ...cached, policy });
  return { supported: true, policy } as const;
}

export function setFleetPolicy(home: string, policy: FleetPolicyInput, options: { expectedRevision: number }) {
  return writePolicy(home, { policy, expectedRevision: options.expectedRevision });
}

export function patchFleetPolicy(home: string, patch: Partial<FleetPolicyInput>, triggerAll: boolean) {
  return writePolicy(home, policy => ({
    mode: "off", channel: "stable", target: "latest", ...policy, ...patch,
    triggerNonce: (policy?.triggerNonce ?? 0) + (triggerAll ? 1 : 0),
  }));
}

function existingPolicy(policy: FleetPolicy | null) {
  if (!policy) throw new StapleError("not_found", "Set an update policy first.");
  return policy;
}

export function triggerFleetUpdateAllNow(home: string) {
  return writePolicy(home, current => {
    const policy = existingPolicy(current);
    return { ...policy, triggerNonce: policy.triggerNonce + 1 };
  });
}

export function prioritizeFleetDevice(home: string, deviceId: string) {
  return writePolicy(home, policy => ({ ...existingPolicy(policy), priorityDeviceId: deviceId }));
}

function advertisedWorkers(home: string, connection: CloudConnection, capabilities: Capabilities) {
  // Other origins may be manual-only. Never probe them for an automatic update.
  const names = capabilityNames(capabilities);
  return Object.fromEntries(listConnections(home).filter(c => c.endpoint === connection.endpoint).map(c =>
    [c.repositoryId, { protocol: capabilities.protocol?.max ?? c.protocol, capabilities: names }]));
}

export function evaluateFleetPolicy(policy: FleetPolicy, current: BuildIdentity, target: BuildIdentity): Progress {
  if (policy.mode === "off") return state("off");
  const { relation } = compareBuilds(current, target);
  if (relation === "same") return state("current", target.version);
  if (relation === "downgrade") return state("newer_than_target", target.version);
  if (relation !== "upgrade") return state("blocked", target.version, relation);
  return state("available", target.version);
}

type Session = Extract<Awaited<ReturnType<typeof contact>>, { supported: true }>;

function stillFollowing(home: string, connection: CloudConnection) {
  const local = hubConnection(home);
  return !!local && scopeOf(local) === scopeOf(connection) && readConfig(home).config.updates.followHub;
}

/** Only a freshly authenticated policy can initiate work. No part of it becomes engine options. */
export async function followFleetPolicy(
  options: FleetOptions, session: Session, policy: FleetPolicy, handledTriggerNonce: number,
): Promise<Progress> {
  const { home, current = runningBuild(), now, entrypoint, binDir, skillOptions, loopbackRegistry, trustedRoots, onRestart } = options;
  const { connection, capabilities } = session;
  if (policy.mode === "off" || !stillFollowing(home, connection)) return state("off");
  const config = readConfig(home).config.updates;
  const pinned = policy.target === "latest" ? null : policy.target;
  const { channel } = policy;
  if (channel !== current.channel) return state("blocked", pinned, "channel_mismatch");
  if (pinned) {
    try { assertReleaseVersion(pinned, channel); }
    catch { return state("blocked", null, "invalid_target"); }
  }
  if (policy.mode === "notify") {
    return pinned ? evaluateFleetPolicy(policy, current, { version: pinned, channel }) : state("available");
  }
  if (!config.check || checksDisabled()) return state("blocked", pinned, "checks_disabled");
  if (runtimeInstallMode(home, current, entrypoint) !== "managed") return state("unmanaged", pinned);
  const swap = detectExternalRuntimeSwap(home, current);
  if (swap) return state("ready", swap.selected.version);
  const registry = { home, current, loopbackRegistry };
  let targetVersion = pinned;
  try {
    // Share the daily reservation, ETag and backoff with the UI's normal update check.
    await checkForUpdates({ ...registry, now });
    const saved = readUpdateState(home);
    const release = pinned ? saved.releasesByVersion?.[pinned] : saved.latestByChannel[channel];
    if (saved.registry !== registryFor(registry) || !release || release.channel !== channel || (pinned && release.version !== pinned)) {
      return state("check_failed", pinned, "target_unavailable");
    }
    targetVersion = release.version;
    const decision = evaluateFleetPolicy(policy, current, release);
    if (decision.updateState !== "available") return decision;
    const bypassWindow = policy.triggerNonce > handledTriggerNonce || policy.priorityDeviceId === connection.deviceId;
    const canInstall = (local: Pick<ReturnType<typeof computeUpdatePreflight>, "lastActivityAt" | "liveRuns">) => {
      const idleWindow = readConfig(home).config.updates.idleWindow;
      return isHostIdle({ ...local, now, idleWindow: bypassWindow ? null : idleWindow }) &&
        (bypassWindow || isHostIdle({ ...local, now, idleWindow: policy.installWindow }));
    };
    const isCancelled = () => !stillFollowing(home, connection) || !readConfig(home).config.updates.check ||
      checksDisabled() || registryFor(registry) !== saved.registry;
    const local = { ...registry, release, entrypoint, binDir, skillOptions, now,
      workerStatus: advertisedWorkers(home, connection, capabilities) };
    const plan = computeUpdatePreflight(local);
    if (plan.workers.some(w => w.missing.length || w.protocol < w.workerProtocolMin)) {
      return state("blocked", release.version, "worker_incompatible");
    }
    if (plan.blockers.length) return state("blocked", release.version, "preflight");
    if (!canInstall(plan) || isCancelled()) return state("waiting", release.version);
    const result = await runLocalUpdate({ ...local, trigger: "policy", canInstall, isCancelled, trustedRoots, onRestart });
    if (result.outcome === "installed") return state("updated", release.version);
    if (result.outcome === "rolled_back") return state("rolled_back", release.version);
    return state("waiting", release.version);
  } catch (error) {
    return state("failed", targetVersion, error instanceof StapleError ? error.code : "update_failed");
  }
}

export async function syncFleet(options: FleetOptions) {
  const { home, current = runningBuild() } = options;
  const connection = hubConnection(home);
  if (!connection) return disconnected;
  using _guard = connectionGuard(home, connection.repositoryId);
  const previous = readCachedFleet(home);
  const scope = scopeOf(connection);
  const handledTriggerNonce = previous?.handledTriggerNonce ?? 0;
  let reported = false;
  try {
    const session = await contact(home, connection, options);
    if (!session.supported) return session;
    const report = stillFollowing(home, connection) ? buildSelfRuntimeReport(home, current, options.entrypoint) : null;
    // Keep a pending decision visible while refreshing it, unless the running build changed.
    const prior = previous?.devices.find(d => d.deviceId === connection.deviceId)?.runtime;
    const deferred = report?.updateState === "ready" && previous?.updateState === "waiting" &&
      !detectExternalRuntimeSwap(home, current);
    const sent = report && prior?.version === report.version && prior.commit === report.commit &&
      previous?.policy && previous.policy.mode !== "off" && (deferred || ["current", "available"].includes(report.updateState))
      ? { ...report, ...progress.parse(previous) } : report;
    if (sent?.following) {
      reported = true;
      await session.send({ method: "PUT", route: "/devices/self", body: sent });
    }
    const fleet = snapshot.parse(await session.send({ method: "GET", route: "" }));
    const policy = fleet.policy;
    const following = report?.following && stillFollowing(home, connection);
    const result = !following ? state("off") : !policy || policy.mode === "off" ? progress.parse(report)
      : await followFleetPolicy(options, session, policy, handledTriggerNonce);
    const handled = policy?.mode === "auto" && ["current", "newer_than_target", "updated"].includes(result.updateState);
    const value: CachedFleet = {
      ...fleet, ...result, scope, status: "ok", fetchedAt: new Date().toISOString(),
      handledTriggerNonce: handled ? Math.max(handledTriggerNonce, policy.triggerNonce) : handledTriggerNonce,
    };
    save(home, value);
    // Tell the other computers about a changed decision on this contact, including refused downgrades.
    if (following && sent && stillFollowing(home, connection) && (sent.updateState !== result.updateState ||
        sent.targetVersion !== result.targetVersion || sent.errorCode !== result.errorCode)) {
      const body = { ...report, ...result };
      const response = await session.send({ method: "PUT", route: "/devices/self", body });
      const self = value.devices.find(d => d.deviceId === connection.deviceId);
      if (self) {
        self.runtime = z.object({ runtime: reportedRuntime }).parse(response).runtime;
        save(home, value);
      }
    }
    return { supported: true, ...value } as const;
  } catch (error) {
    const reason = cloudCodeOf(error);
    if (reason !== "offline" && reason !== "revoked") throw error;
    const stale = readCachedFleet(home);
    save(home, { scope, ...state("off"), devices: [], policy: null, fetchedAt: null, handledTriggerNonce, ...stale, status: reason });
    return { supported: false, reason } as const;
  } finally {
    // A PUT already in flight may have landed after another process withdrew consent.
    if (reported && !readConfig(home).config.updates.followHub) {
      const active = hubConnection(home);
      if (active && scopeOf(active) === scope) await withdrawFleetReport(options);
    }
  }
}

export function startFleetSyncLoop(home: string, current: BuildIdentity) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      if (readConfig(home).config.updates.followHub) await syncFleet({ home, current });
    } catch {
      // A background exchange must never prevent the UI from serving local work.
    } finally { busy = false; }
  };
  void tick();
  const timer = setInterval(tick, AUTO_SYNC_SESSION_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
