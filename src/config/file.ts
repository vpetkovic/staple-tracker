/**
 * `<home>/config.json` — versioned, durable machine preferences.
 *
 * STA-24 plan §2: "`config.json` has a schema version and stores only durable
 * preferences such as browser behavior, preferred port, setup completion, and
 * connector receipts." And: "Do not store per-project state in machine config."
 *
 * Two properties are worth more than the rest:
 *
 *  - **Unknown fields survive.** A newer staple writes a key this binary has
 *    never heard of; this binary hands it back untouched on the next write.
 *    Without that, downgrading once silently deletes the user's settings.
 *  - **An unreadable config is refused, not replaced.** Falling back to defaults
 *    on a parse failure reads as robustness and behaves as data loss: the very
 *    next write would overwrite the file we could not understand, taking the
 *    connector receipts with it.
 */
import { readFileSync, statSync } from "node:fs";
import { repositoryName } from "../core/repository-name.js";
import { isAbsolute, join } from "node:path";
import { StapleError } from "../core/types.js";
import {
  BROWSER_PREFERENCES,
  OPEN_SCOPES,
  STARTUP_WORKSPACE_PATTERN,
  settingDefinitionsFor,
  validateSettingValue,
  type BrowserPreference,
  type OpenScope,
  type SettingDefinition,
  type StartupWorkspacePreference,
} from "../core/settings-registry.js";
import { isActiveLabFlag, labFlag, labFlagKey, LAB_ID_PATTERN } from "../core/labs-registry.js";
import { writeFileAtomic } from "./atomic.js";
import { DEFAULT_UPDATES, validateUpdates, type UpdateConfig, type UpdatePatch } from "../core/updates/config.js";
import { DEFAULT_TELEMETRY, validateTelemetryConfig, type TelemetryConfig } from "../core/telemetry/config.js";
import type { OpenDestinationPreference } from "../core/ui-destinations.js";

export const CONFIG_SCHEMA_VERSION = 1;
export const CONFIG_FILENAME = "config.json";

/**
 * The browser, startup workspace and open scope definitions live on their registry entries
 * (`machine.browser`, `machine.startupWorkspace`, `machine.openScope`, R6a); re-exported so
 * `config/index.ts` callers keep one import.
 */
export {
  BROWSER_PREFERENCES,
  OPEN_SCOPES,
  STARTUP_WORKSPACE_PATTERN,
  type BrowserPreference,
  type OpenScope,
  type StartupWorkspacePreference,
};

/** What a connector (A8/B1-B4) records so it can be diagnosed and safely removed. */
export type ConnectorReceipt = Record<string, unknown>;

export interface StapleConfig {
  schemaVersion: number;
  browser: BrowserPreference;
  port: number;
  setupComplete: boolean;
  /** The person on this machine (`machine.humanName`); empty when unset. */
  humanName: string;
  /** Desktop notifications from an open page when the Inbox gains a row (`machine.attentionNotifications`). */
  attentionNotifications: boolean;
  /** Which workspace a fresh hub page opens on (`machine.startupWorkspace`). */
  startupWorkspace: StartupWorkspacePreference;
  /** The order of the web UI's pages (`machine.navigation`); empty for the default. */
  navigation: string;
  /** What `staple open` serves when no flag says (`machine.openScope`). */
  openScope: OpenScope;
  /** The web UI address other devices reach, for Open in Staple on an MCP card (`machine.tailnetUrl`); empty when none. */
  tailnetUrl: string;
  /** Which Open in Staple destination is used without asking (`machine.openDestination`). */
  openDestination: OpenDestinationPreference;
  sources: { repositories: Record<string, string> };
  connectors: Record<string, ConnectorReceipt>;
  /**
   * Budget capture and its source bindings (design/execution-telemetry.md). A structured
   * field like `connectors`, validated by `core/telemetry/config.ts`, because a list of
   * bindings is not a shape the settings registry has. Off, with no bindings, by default.
   */
  telemetry: TelemetryConfig;
  updates: UpdateConfig;
  /**
   * This computer's experiments (`labs-registry.ts`, scope `computer`): flag id to the value a
   * person chose. Only this build's active computer flags appear here, and only once chosen; every other
   * id in the file's `labs` map is kept unread (`LoadedConfig.unknownLabIds`) and written back as
   * it was. A structured field like `telemetry`, so adding a flag adds no top-level key.
   */
  labs: Record<string, boolean>;
}

/**
 * THE GLOBAL SETTINGS, as the registry defines them (R6a, STA-176). Each one
 * names the top-level `config.json` field it is stored under; this file owns no
 * key list, default or value check of its own — adding a machine preference is a
 * registry entry plus a field on `StapleConfig`, and nothing here changes.
 */
const GLOBAL_SETTINGS: ReadonlyArray<SettingDefinition & { configKey: string }> = settingDefinitionsFor(
  "global",
).map((definition) => {
  // `assertSettingRegistryConsistent` already refused a global without one.
  if (!definition.configKey) throw new Error(`global setting "${definition.key}" has no configKey`);
  return { ...definition, configKey: definition.configKey };
});

/** Keys a caller may report a source for. `schemaVersion` is not a preference. */
export const SETTING_KEYS = GLOBAL_SETTINGS.map((definition) => definition.configKey) as unknown as readonly [
  "browser",
  "port",
  "setupComplete",
  "humanName",
  "attentionNotifications",
  "startupWorkspace",
  "navigation",
  "openScope",
  "tailnetUrl",
  "openDestination",
];
export type SettingKey = (typeof SETTING_KEYS)[number];

const KNOWN_KEYS = new Set(["schemaVersion", "connectors", "telemetry", "labs", "sources", "updates", ...SETTING_KEYS]);

/** The plan's Quick setup defaults table — each default read off its registry definition. */
export const DEFAULT_CONFIG: StapleConfig = Object.freeze({
  schemaVersion: CONFIG_SCHEMA_VERSION,
  ...Object.fromEntries(GLOBAL_SETTINGS.map((definition) => [definition.configKey, definition.default])),
  sources: { repositories: {} },
  connectors: {},
  telemetry: DEFAULT_TELEMETRY,
  updates: DEFAULT_UPDATES,
  labs: {},
} as StapleConfig);

export interface LoadedConfig {
  config: StapleConfig;
  /** false when no config.json exists — `config` then holds the defaults. */
  present: boolean;
  path: string;
  /** Keys the file actually carried, so `config show` can say `config` vs `default`. */
  explicitKeys: string[];
  /** Keys this binary does not understand, preserved verbatim on the next write. */
  unknownKeys: string[];
  unknown: Record<string, unknown>;
  updatesRaw: Record<string, unknown>;
  /**
   * The file's whole `labs` map as it was read, in file order, ids this build does not read
   * included; empty when the file has none. A write rebuilds the map from this, so an id from
   * a newer staple keeps its value and its place. Preserved as a JSON value: a stored `true` or
   * `false`, all a flag ever holds, is written back byte for byte; a hand-written number or escape
   * comes back in JSON's own spelling, as any unknown top-level key does.
   */
  labsRaw: Record<string, unknown>;
  /** Ids in `labs` this build does not read (not one of its computer experiments, or one that graduated or retired): kept unread, written back as they were. */
  unknownLabIds: string[];
}

export function configPath(home: string): string {
  return join(home, CONFIG_FILENAME);
}

function freshDefaults(): StapleConfig {
  return { ...DEFAULT_CONFIG, sources: { repositories: {} }, connectors: {}, telemetry: DEFAULT_TELEMETRY, labs: {} };
}

/**
 * When `config.json` last changed, for caches and the page's live refresh: device, inode, size,
 * and nanosecond mtime and ctime. mtime alone misses two same-length writes in one clock tick, and
 * the inode alone misses a filesystem that hands a freed inode number to the next file renamed into
 * place (ext4 does). ctime moves on every rename and on a `chmod`, which nothing can set back, so a
 * fixed permission is seen too. "" when there is no file.
 */
export function configFileFingerprint(path: string): string {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}` : "";
}

/**
 * A flag id this build reads from `config.json`: a computer experiment of its registry that is
 * still an experiment. A graduated or retired flag's stored value is never read (it is on, or off,
 * whatever is stored), so it is kept unread like an id from a newer staple, and a bad value there
 * cannot refuse the file.
 */
function isComputerFlag(id: string): boolean {
  const flag = labFlag(id);
  return flag !== undefined && flag.scope === "computer" && isActiveLabFlag(flag);
}

/**
 * The READ boundary for `labs`: a JSON object, each of this build's computer flags true or
 * false. Anything else in it is not this build's to judge and is kept as it is.
 */
function readLabs(value: unknown, where: string): { known: Record<string, boolean>; raw: Record<string, unknown>; unknownIds: string[] } {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new StapleError("validation", `${where}: "labs" must be a JSON object of experiment ids to true or false`);
  }
  const raw = value as Record<string, unknown>;
  const known: Record<string, boolean> = {};
  const unknownIds: string[] = [];
  for (const [id, stored] of Object.entries(raw)) {
    if (!isComputerFlag(id)) {
      unknownIds.push(id);
      continue;
    }
    if (typeof stored !== "boolean") {
      throw new StapleError("validation", `${where}: "${labFlagKey(id)}" must be true or false, got ${JSON.stringify(stored)}`);
    }
    known[id] = stored;
  }
  return { known, raw, unknownIds };
}

/**
 * The WRITE boundary for `labs`: each id one of this build's computer experiments that is still
 * an experiment, each value true, false, or null to clear it. Refused whole, before anything is
 * written. A workspace experiment is stored in its workspace, never here.
 */
function assertLabsPatch(value: unknown, where: string): Record<string, boolean | null> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new StapleError("validation", `${where}: "labs" must be an object of experiment ids to true, false or null`);
  }
  const patch = value as Record<string, unknown>;
  for (const [id, next] of Object.entries(patch)) {
    const flag = LAB_ID_PATTERN.test(id) ? labFlag(id) : undefined;
    if (!flag) throw new StapleError("validation", `${where}: unknown experiment "${id}"`);
    if (flag.scope !== "computer") {
      throw new StapleError("validation", `${where}: "${id}" is a workspace experiment; it is stored in its workspace, not in config.json`);
    }
    if (!isActiveLabFlag(flag)) {
      throw new StapleError("validation", `${where}: "${id}" is ${flag.stage} and is no longer switched here`);
    }
    if (next !== null && typeof next !== "boolean") {
      throw new StapleError("validation", `${where}: "${labFlagKey(id)}" must be true, false or null, got ${JSON.stringify(next)}`);
    }
  }
  return patch as Record<string, boolean | null>;
}

function readSources(value: unknown, where: string): StapleConfig["sources"] {
  const invalid = () => new StapleError("validation", `${where}: "sources.repositories" must map remote names to absolute local Git paths`);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const raw = "repositories" in value ? value.repositories : {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid();
  const repositories: Record<string, string> = {};
  for (const [remote, path] of Object.entries(raw)) {
    const name = repositoryName(remote);
    if (!name || name in repositories || typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) throw invalid();
    repositories[name] = path;
  }
  return { ...value, repositories };
}

function assertConnectors(value: unknown, where: string): Record<string, ConnectorReceipt> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new StapleError("validation", `${where}: "connectors" must be a JSON object`);
  }
  return value as Record<string, ConnectorReceipt>;
}

/** Read `<home>/config.json`. Absence is not an error; unreadability is. */
export function readConfig(home: string): LoadedConfig {
  const path = configPath(home);

  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        config: freshDefaults(),
        present: false,
        path,
        explicitKeys: [],
        unknownKeys: [],
        unknown: {},
        updatesRaw: {},
        labsRaw: {},
        unknownLabIds: [],
      };
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StapleError(
      "validation",
      `${path} is not valid JSON. Fix it, or delete it to fall back to the defaults.`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new StapleError("validation", `${path} must contain a JSON object`);
  }

  const record = parsed as Record<string, unknown>;
  const version = record.schemaVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new StapleError(
      "validation",
      `${path}: "schemaVersion" must be a positive integer, got ${JSON.stringify(version)}`,
    );
  }
  if (version > CONFIG_SCHEMA_VERSION) {
    throw new StapleError(
      "validation",
      `${path}: "schemaVersion" ${version} was written by a newer staple (this one understands ${CONFIG_SCHEMA_VERSION}). Upgrade staple rather than letting it rewrite the file.`,
    );
  }

  const config = freshDefaults();
  const explicitKeys: string[] = [];
  // Validated at the READ boundary, through the registry: a field this binary
  // owns but cannot interpret is refused here, before anything could rewrite it.
  for (const definition of GLOBAL_SETTINGS) {
    const raw = record[definition.configKey];
    if (raw === undefined) continue;
    (config as unknown as Record<string, unknown>)[definition.configKey] = validateSettingValue(
      definition,
      raw,
      path,
      definition.configKey,
    );
    explicitKeys.push(definition.configKey);
  }
  if (record.sources !== undefined) {
    config.sources = readSources(record.sources, path);
    explicitKeys.push("sources");
  }
  if (record.connectors !== undefined) {
    config.connectors = assertConnectors(record.connectors, path);
    explicitKeys.push("connectors");
  }
  if (record.telemetry !== undefined) {
    config.telemetry = validateTelemetryConfig(record.telemetry, path);
    explicitKeys.push("telemetry");
  }
  let updatesRaw: Record<string, unknown> = {};
  if (record.updates !== undefined) {
    config.updates = validateUpdates(record.updates, path);
    updatesRaw = record.updates as Record<string, unknown>;
    explicitKeys.push("updates");
  }
  let labsRaw: Record<string, unknown> = {};
  let unknownLabIds: string[] = [];
  if (record.labs !== undefined) {
    const labs = readLabs(record.labs, path);
    config.labs = labs.known;
    labsRaw = labs.raw;
    unknownLabIds = labs.unknownIds;
    explicitKeys.push("labs");
  }

  const unknown: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!KNOWN_KEYS.has(key)) unknown[key] = value;
  }

  return {
    config,
    present: true,
    path,
    explicitKeys,
    unknownKeys: Object.keys(unknown),
    unknown,
    updatesRaw,
    labsRaw,
    unknownLabIds,
  };
}

export interface ConfigPatch {
  browser?: BrowserPreference;
  port?: number;
  setupComplete?: boolean;
  humanName?: string;
  attentionNotifications?: boolean;
  startupWorkspace?: StartupWorkspacePreference;
  navigation?: string;
  openScope?: OpenScope;
  tailnetUrl?: string;
  openDestination?: OpenDestinationPreference;
  sources?: StapleConfig["sources"];
  /** Merged key-by-key into the existing receipts rather than replacing them. */
  connectors?: Record<string, ConnectorReceipt>;
  /** Replaces the whole `telemetry` value; callers read, change and write it back. */
  telemetry?: TelemetryConfig;
  updates?: UpdatePatch;
  /**
   * Merged id by id into this computer's experiments: true or false sets one, null clears it
   * back to its default. Ids this build does not read are left exactly as they were.
   */
  labs?: Record<string, boolean | null>;
}

/**
 * Read, merge, and atomically rewrite. Two deliberate properties:
 *
 *  - **Reads first.** A corrupt config raises here, BEFORE anything is written,
 *    so a bad file is never overwritten by a well-meaning `config set`.
 *  - **Writes sparsely.** Only keys the user has actually chosen are persisted.
 *    Materializing every default into the file would freeze today's defaults
 *    into every machine that ever ran `config set` once, so a later change to a
 *    default could never reach them — and `config show` could no longer tell a
 *    chosen value from an inherited one.
 */
export function updateConfig(home: string, patch: ConfigPatch): StapleConfig {
  const loaded = readConfig(home);
  const where = loaded.path;
  const next: StapleConfig = { ...loaded.config, connectors: { ...loaded.config.connectors }, labs: { ...loaded.config.labs } };
  const chosen = new Set(loaded.explicitKeys);

  // The WRITE boundary, through the same registry check the read used.
  for (const definition of GLOBAL_SETTINGS) {
    const raw = (patch as Record<string, unknown>)[definition.configKey];
    if (raw === undefined) continue;
    (next as unknown as Record<string, unknown>)[definition.configKey] = validateSettingValue(
      definition,
      raw,
      where,
      definition.configKey,
    );
    chosen.add(definition.configKey);
  }
  if (patch.sources !== undefined) {
    next.sources = { ...next.sources, ...readSources(patch.sources, where) };
    chosen.add("sources");
  }
  if (patch.connectors !== undefined) {
    next.connectors = { ...next.connectors, ...assertConnectors(patch.connectors, where) };
    chosen.add("connectors");
  }
  if (patch.telemetry !== undefined) {
    next.telemetry = validateTelemetryConfig(patch.telemetry, where);
    chosen.add("telemetry");
  }
  let updates = loaded.updatesRaw;
  if (patch.updates !== undefined) {
    updates = { ...updates, ...patch.updates };
    if (patch.updates.check !== undefined) {
      updates.checkAnsweredAt = new Date().toISOString();
      updates.checkConsentedAt = patch.updates.check ? updates.checkAnsweredAt : null;
    }
    next.updates = validateUpdates(updates, where);
    chosen.add("updates");
  }
  // Rebuilt from the map as read, in its order: an id this build does not read keeps its
  // value and its place, and only the ids patched change.
  let labsBody: Record<string, unknown> = loaded.labsRaw;
  if (patch.labs !== undefined) {
    labsBody = { ...loaded.labsRaw };
    for (const [id, value] of Object.entries(assertLabsPatch(patch.labs, where))) {
      if (value === null) {
        delete labsBody[id];
        delete next.labs[id];
      } else {
        labsBody[id] = value;
        next.labs[id] = value;
      }
    }
  }
  next.schemaVersion = CONFIG_SCHEMA_VERSION;

  // Unknown keys first so a future field cannot shadow one this binary owns.
  const body: Record<string, unknown> = { ...loaded.unknown, schemaVersion: CONFIG_SCHEMA_VERSION };
  for (const key of [...SETTING_KEYS, "connectors", "telemetry", "sources"] as const) {
    if (chosen.has(key)) body[key] = next[key];
  }
  if (chosen.has("updates")) body.updates = updates;
  // Sparse: a map with nothing left in it is not written.
  if (Object.keys(labsBody).length > 0) body.labs = labsBody;
  writeFileAtomic(where, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600, dirMode: 0o700 });
  return next;
}
