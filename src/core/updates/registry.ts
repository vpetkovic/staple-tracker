import { closeSync, mkdirSync, openSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { readConfig } from "../../config/file.js";
import { StapleError } from "../types.js";
import { compareBuilds, type BuildIdentity } from "./compare.js";
import { checksDisabled, type UpdateChannel, type UpdateConfig } from "./config.js";
import { registryFor, registryJson, registryRequest, type RegistryOptions } from "./http.js";
import { AREAS, plain, validateDocsPath, type ReleaseNotes } from "./release-notes.mjs";
import { DAY_MS, readUpdateState, shouldRunAutomaticCheck, writeUpdateState, type UpdateState } from "./state.js";

const distribution = z.object({
  tarball: z.string().optional(),
  unpackedSize: z.number().int().nonnegative().optional(),
  integrity: z.string().optional(),
  signatures: z.array(z.object({ keyid: z.string(), sig: z.string() })).optional(),
  attestations: z.object({ url: z.string() }).optional(),
});
export interface RegistryRelease extends BuildIdentity {
  channel: UpdateChannel;
  dist: z.infer<typeof distribution>;
  engines?: { node?: string };
  derived?: RegistryNotes["derived"];
}

const manifest = z.object({
  version: z.string().optional(), name: z.literal("staple-cli").optional(),
  engines: z.object({ node: z.string().max(256).optional() }).optional(),
  staple: z.object({
    channel: z.enum(["stable", "nightly"]).optional(),
    commit: z.string().regex(/^[a-f0-9]{40}$/i).nullish(),
    workspaceSchema: z.number().int().nonnegative().optional(),
    hubSchema: z.number().int().nonnegative().optional(),
    release: z.unknown(),
  }).optional(),
  dist: distribution.default({}),
});
const packument = z.object({
  "dist-tags": z.object({ latest: z.string().optional(), nightly: z.string().optional() }),
  versions: z.record(z.unknown()),
});

export function assertReleaseVersion(version: string, channel: UpdateChannel): void {
  const build = { version, channel };
  if ((channel !== "stable" && channel !== "nightly") || typeof version !== "string" ||
      version.length > 128 || version.includes("+") || compareBuilds(build, build).relation !== "same" ||
      (channel === "nightly" && !version.includes(".0-nightly."))) {
    throw new StapleError("validation", "Invalid " + channel + " release version.");
  }
}

const schemaLevel = z.number().int().nonnegative();
const sha256 = z.string().regex(/^[0-9a-f]{64}$/i);
const impact = z.object({
  workspaceSchemaFrom: schemaLevel, workspaceSchemaTo: schemaLevel,
  hubSchemaFrom: schemaLevel, hubSchemaTo: schemaLevel,
  skillSha256: sha256, skillChanged: z.boolean(), releasedSkillHashes: z.array(sha256).max(4096),
  workerProtocolMin: schemaLevel, workerCapabilities: z.array(z.string().regex(/^[\w.-]{1,64}$/)).max(100),
  nodeEngine: z.string().regex(/^[0-9xX.*<>=~^| -]{1,80}$/),
}).partial();

export interface RegistryNotes extends ReleaseNotes {
  derived?: z.infer<typeof impact>;
}

const notes = z.object({
  derived: impact.optional().catch(undefined),
  date: z.string().date(),
  highlights: z.array(z.object({
    area: z.enum(AREAS), title: z.string(), summary: z.string(), docsPath: z.string().optional(),
  })).max(5),
  manualActions: z.array(z.object({
    title: z.string(), detail: z.string(), command: z.string().optional(),
  })).max(50).default([]),
});

// Project onto a closed shape. A malformed note never hides a valid update.
function releaseNotes(version: string, raw: unknown): RegistryNotes | null {
  const parsed = notes.safeParse(raw);
  if (!parsed.success || (!parsed.data.highlights.length && !version.includes("-nightly."))) return null;
  try {
    for (const h of parsed.data.highlights) {
      if (plain(h.title, "title", 60).endsWith(".")) return null;
      plain(h.summary, "summary", 160);
      if (h.docsPath !== undefined) validateDocsPath(h.docsPath);
    }
    for (const a of parsed.data.manualActions) {
      plain(a.title, "action title", 160);
      plain(a.detail, "action detail", 1000);
      if (a.command !== undefined) plain(a.command, "command", 1000);
    }
    return { version, ...parsed.data };
  } catch {
    return null;
  }
}

function parsePackument(raw: unknown, keepVersions: boolean) {
  const parsed = packument.safeParse(raw);
  if (!parsed.success) throw new StapleError("validation", "Invalid staple-cli packument.");
  const latestByChannel: UpdateState["latestByChannel"] = {};
  const releasesByVersion: UpdateState["releasesByVersion"] = keepVersions ? {} : undefined;
  const notesByChannel: UpdateState["notesByChannel"] = {};
  for (const channel of ["stable", "nightly"] as const) {
    const tag = parsed.data["dist-tags"][channel === "stable" ? "latest" : "nightly"];
    if (!tag) continue;
    const releases: RegistryNotes[] = [];
    for (const [version, entry] of Object.entries(parsed.data.versions)) {
      if (version.includes("-nightly.") !== (channel === "nightly")) continue;
      try { assertReleaseVersion(version, channel); } catch { continue; }
      const result = manifest.safeParse(entry);
      if (!result.success) continue;
      const { staple, dist, engines, version: declared } = result.data;
      if ((declared !== undefined && declared !== version) || (staple?.channel && staple.channel !== channel)) continue;
      const { release, ...identity } = staple ?? {};
      if (version === tag || releasesByVersion) {
        const derived = z.object({ derived: impact }).safeParse(release);
        const candidate = {
          ...identity, version, channel, dist, engines, derived: derived.success ? derived.data.derived : undefined,
        };
        if (version === tag) latestByChannel[channel] = candidate;
        if (releasesByVersion) releasesByVersion[version] = candidate;
      }
      const note = releaseNotes(version, release);
      if (note) releases.push(note);
    }
    notesByChannel[channel] = releases.sort((a, b) => {
      const order = compareBuilds({ channel, version: a.version }, { channel, version: b.version });
      return order.isUpdate ? 1 : order.relation === "same" ? 0 : -1;
    });
  }
  return { latestByChannel, notesByChannel, releasesByVersion };
}

interface CheckOptions extends RegistryOptions {
  current: BuildIdentity;
  manual?: boolean;
  channel?: UpdateChannel;
  allowChannelSwitch?: boolean;
  now?: Date;
}

export function cachedUpdate(state: UpdateState, current: BuildIdentity, channel: UpdateChannel, allowChannelSwitch = false) {
  const target = state.latestByChannel[channel];
  if (!target) return null;
  const comparison = compareBuilds(current, target, { allowChannelSwitch });
  const releases = comparison.isUpdate ? (state.notesByChannel[channel] ?? []).filter(({ version }) => {
    const build = { version, channel };
    return compareBuilds(current, build, { allowChannelSwitch }).isUpdate && !compareBuilds(target, build).isUpdate;
  }) : [];
  return { target, comparison, releases };
}

// Multiple UI processes may start together. Reserve today's check before awaiting network I/O.
function reserveCheck(home: string, now: Date, registry: string): boolean {
  const dir = join(home, "updates");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, "check.lock");
  try {
    closeSync(openSync(lock, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const existing = statSync(lock, { throwIfNoEntry: false });
    if (existing && Date.now() - existing.mtimeMs > 60_000) rmSync(lock, { force: true });
    return false;
  }
  try {
    const state = readUpdateState(home);
    if (!shouldRunAutomaticCheck(readConfig(home).config.updates, state, now, registry)) return false;
    writeUpdateState(home, { ...state, checkReservedUntil: new Date(+now + 60_000).toISOString() });
    return true;
  } finally {
    rmSync(lock, { force: true });
  }
}

// The UI and fleet timers can start together. A skipped check must not return
// before the first caller has published the packument the follower will read.
const inFlight = new Map<string, Promise<ReturnType<typeof cachedUpdate>>>();

export async function checkForUpdates(options: CheckOptions): Promise<ReturnType<typeof cachedUpdate>> {
  const { home, current, now = new Date(), manual = false } = options;
  if (checksDisabled()) return null;
  const loaded = readConfig(home);
  const config = loaded.config.updates;
  const allowChannelSwitch = (manual && options.allowChannelSwitch) || Object.hasOwn(loaded.updatesRaw, "channel");
  if (!manual && !config.check) return null;
  const registry = registryFor(options);
  const active = inFlight.get(home);
  if (active) {
    await active;
    const saved = readUpdateState(home);
    if (saved.registry !== registry || (config.followHub && !saved.releasesByVersion)) return checkForUpdates(options);
    return manual ? cachedUpdate(saved, current, options.channel ?? config.channel, allowChannelSwitch) : null;
  }
  if (!manual && !reserveCheck(home, now, registry)) return null;
  const check = fetchUpdates({ ...options, allowChannelSwitch }, { ...config, channel: options.channel ?? config.channel }, registry, now)
    .finally(() => inFlight.delete(home));
  inFlight.set(home, check);
  return check;
}

async function fetchUpdates(options: CheckOptions, config: UpdateConfig, registry: string, now: Date) {
  const { home, current, manual = false } = options;
  const state = readUpdateState(home);
  const etag = registry === state.registry && (!config.followHub || state.releasesByVersion) ? state.etag : null;
  try {
    const response = await registryRequest(options, registry, "/staple-cli", etag);
    const cache = response.status === 304 ? { latestByChannel: state.latestByChannel, notesByChannel: state.notesByChannel, releasesByVersion: state.releasesByVersion }
      : parsePackument(await registryJson(response, 32 * 1024 * 1024), config.followHub);
    const next = {
      ...readUpdateState(home), ...cache, registry, checkReservedUntil: undefined,
      etag: response.headers.get("etag") ?? (response.status === 304 ? etag : null),
      lastCheckedAt: now.toISOString(),
      ...(manual ? {} : { lastAutomaticCheckAt: now.toISOString() }),
      nextAllowedCheckAt: new Date(+now + DAY_MS).toISOString(),
      consecutiveFailures: 0, backoffMs: 0,
    };
    const result = cachedUpdate(next, current, config.channel, options.allowChannelSwitch);
    if (!result) throw new StapleError("validation", "Registry has no valid " + config.channel + " release for staple-cli.");
    writeUpdateState(home, next);
    return result;
  } catch (error) {
    const latest = readUpdateState(home);
    const backoffMs = Math.min(DAY_MS, Math.max(3600000, latest.backoffMs * 2));
    writeUpdateState(home, {
      ...latest, checkReservedUntil: undefined, lastCheckedAt: now.toISOString(), consecutiveFailures: latest.consecutiveFailures + 1,
      backoffMs, nextAllowedCheckAt: new Date(+now + backoffMs).toISOString(),
    });
    throw error;
  }
}

export function startUpdateChecks(home: string, current: BuildIdentity, onChecked?: () => void) {
  const tick = () => {
    // A failed background check is recorded in state and must never prevent serving the UI.
    void checkForUpdates({ home, current }).then(result => { if (result) onChecked?.(); }).catch(() => {});
  };
  tick();
  const timer = setInterval(tick, 60 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}

/** A CLI preview may need uncached metadata. Never reserve a check or persist this lookup. */
export async function lookupRelease(options: RegistryOptions, channel: UpdateChannel, version?: string) {
  const response = await registryRequest(options, registryFor(options), "/staple-cli");
  const cache = parsePackument(await registryJson(response, 32 * 1024 * 1024), !!version);
  return version ? cache.releasesByVersion?.[version] : cache.latestByChannel[channel];
}
