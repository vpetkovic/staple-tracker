import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod/v4";
import { writeFileAtomic } from "../../config/atomic.js";
import { recoverInterrupted, withLocalLock } from "./snapshot.js";
import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";
import { checkCompatibility, HOST_METHODS, type Capability } from "./compatibility.js";
import { describeProblems, fieldProblems, suggestedCredentials, validateConfig, type ConfigField, type ConfigValues } from "./config-schema.js";
import { pluginEnvironment } from "./environment.js";
import { publicEventNames, type PublicEventName } from "./events.js";
import { contributionNameSchema, pluginIdSchema } from "./ids.js";
import { withInventoryLock } from "./install.js";
import { inspectPlugin, pluginDirectory, type InstalledPlugin } from "./inventory.js";
import { PLUGIN_LIMITS } from "./limits.js";
import { parsePluginJson } from "./manifest.js";
import { pluginPaths, type PluginPaths } from "./paths.js";
import { workspaceKey } from "./workspace-key.js";

const common = {
  format: z.literal(1), id: pluginIdSchema, digest: z.string().regex(/^[a-f0-9]{64}$/),
  enabledAt: z.iso.datetime(), consent: z.uuid(),
};
export const activationSchema = z.discriminatedUnion("scope", [
  z.strictObject({ ...common, scope: z.literal("machine"), config: z.strictObject({}) }),
  z.strictObject({ ...common, scope: z.literal("workspace"),
    workspace: z.strictObject({ slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(64), prefix: z.string().min(1).max(256) }).optional(),
    config: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
    subscriptions: z.array(z.strictObject({
      name: contributionNameSchema, events: z.array(z.enum(publicEventNames)).max(publicEventNames.length),
    })).max(PLUGIN_LIMITS.contributionsPerType).optional(),
    grants: z.array(z.enum(HOST_METHODS)).max(HOST_METHODS.length).refine(a => new Set(a).size === a.length) }),
]);
export type Activation = z.infer<typeof activationSchema>;

/** Old approvals without an event list grant no delivery rights. */
export function subscriptionApproved(record: Activation | undefined, subscription: string, event: PublicEventName): boolean {
  return record?.scope === "workspace" && !!record.subscriptions?.some(s => s.name === subscription && s.events.includes(event));
}

interface Target {
  paths: PluginPaths;
  file: string;
  id: string;
  key?: string;
  suffix: string;
}
function target(id: string, store?: WorkspaceStore, home?: string): Target {
  if (!pluginIdSchema.safeParse(id).success) throw new StapleError("validation", "Use a valid plugin id. Run staple plugins list.");
  const paths = pluginPaths(home);
  const key = store && workspaceKey(store, home);
  const dir = key ? join(paths.workspaces, key) : paths.machine;
  return { paths, file: join(dir, id + ".json"), id, key, suffix: store ? " --ws " + store.slug : "" };
}
function read(paths: PluginPaths, file: string) {
  if (!pluginDirectory(paths, dirname(file))) return;
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.size > PLUGIN_LIMITS.messageBytes) throw new StapleError("validation", "Invalid plugin record.");
  return readFileSync(file, "utf8");
}
function activation(t: Target): Activation | undefined {
  try {
    recoverInterrupted(t.paths, t.id);
    const text = read(t.paths, t.file);
    if (text === undefined) return;
    const record = activationSchema.parse(parsePluginJson(text));
    if (record.id === t.id && record.scope === (t.key ? "workspace" : "machine")) return record;
  } catch { /* A malformed local record cannot confer authority. */ }
  throw new StapleError("validation", "Cannot read consent. Run staple plugins disable " + t.id + t.suffix + " and enable again.");
}

/** For inspection only. A saved approval can be stale or missing configuration.
 * Only activationStatus may authorize a session. */
export function readPluginApproval(id: string, store?: WorkspaceStore) {
  return activation(target(id, store));
}

function checkScope(plugin: InstalledPlugin, t: Target, action = "enable") {
  const { commands, events, providers } = plugin.manifest.contributes;
  if (t.key ? !(commands || events) : !providers) {
    const correct = "staple plugins " + action + " " + t.id + (t.key ? "" : " --ws <slug>");
    throw new StapleError("validation", "Choose the scope this plugin supports. Run " + correct + ".");
  }
}
export function environmentNames(fields: readonly ConfigField[], config: ConfigValues): string[] {
  return fields.flatMap(f => f.type === "envVar" && typeof config[f.key] === "string" ? [config[f.key] as string] : []);
}

function configuration(plugin: InstalledPlugin, t: Target, input: unknown, approved = false) {
  const fields = t.key ? plugin.manifest.config ?? [] : [];
  let config;
  try { config = validateConfig(fields, input); }
  catch {
    const problems = fieldProblems(fields, input);
    throw new StapleError("validation", (describeProblems(problems) || "Check the configuration for " + t.id + ".")
      + " See staple plugins info " + t.id + ".", { fields: problems });
  }
  const envNames = environmentNames(fields, config);
  checkCredentials(t.id, envNames, approved);
  return { config, envNames };
}

function checkCredentials(id: string, names: string[], approved: boolean) {
  try { pluginEnvironment(id, names); }
  catch (e) {
    // Until approved, a plausible variable name might itself be a pasted credential.
    if (approved) throw e;
    throw new StapleError("validation", "Use the name of a set, dedicated credential variable for " + id + ".");
  }
}

export type ActivationState = "enabled" | "not enabled" | "content changed" | "incompatible" | "needs configuration";
export interface ActivationStatus {
  state: ActivationState;
  command: string;
  reason?: string;
  activation?: Activation;
}

/** No process start or artifact hashing. A verified tree is required separately at launch. */
export function activationStatus(id: string, store?: WorkspaceStore, home?: string): ActivationStatus {
  const t = target(id, store, home);
  const enable = "staple plugins enable " + id + t.suffix;
  const plugin = inspectPlugin(id, home, "manifest");
  if ("problem" in plugin) return { state: plugin.incompatible ? "incompatible" : "content changed", command: "staple plugins info " + id, reason: plugin.problem };
  try { checkScope(plugin, t); }
  catch { return { state: "incompatible", command: "staple plugins enable " + id + (store ? "" : " --ws <slug>") }; }
  const compat = checkCompatibility(plugin.manifest, { platform: process.platform, nodeVersion: process.versions.node });
  if (!compat.compatible) return { state: "incompatible", reason: compat.reasons.join(" "), command: "staple plugins info " + id };
  let record;
  try { record = activation(t); }
  catch { return { state: "incompatible", command: "staple plugins disable " + id + t.suffix }; }
  if (!record) return { state: "not enabled", command: enable };
  if (record.digest !== plugin.active.digest) return { state: "content changed", command: enable };
  if (record.scope === "workspace" && record.grants.some(g => !plugin.manifest.capabilities.some(c => c.name === g)))
    return { state: "incompatible", command: enable };
  try { configuration(plugin, t, record.config, true); }
  catch (e) {
    return { state: "needs configuration", command: "staple plugins configure " + id + t.suffix,
      reason: e instanceof StapleError ? e.message : undefined };
  }
  return { state: "enabled", command: "staple plugins disable " + id + t.suffix, activation: record };
}

/** Compare both local records before work, including callbacks. No inventory lock or tree traversal. */
export function activationCheck(record: Activation, store?: WorkspaceStore, home?: string) {
  const t = target(record.id, store, home);
  const expected = JSON.stringify(record);
  return () => {
    try {
      if (store && workspaceKey(store, home) !== t.key) return false;
      if (JSON.stringify(activation(t)) !== expected) return false;
      const text = read(t.paths, join(t.paths.installed, record.id + ".json"));
      if (!text) return false;
      const pointer = parsePluginJson(text) as { format: number; id: string; active: { digest: string } };
      return pointer.format === 1 && pointer.id === record.id && pointer.active.digest === record.digest;
    } catch { return false; }
  };
}

// Disable shares only the short activation write, never a download, prompt or inventory lock.
async function mutate<T>(t: Target, run: () => T): Promise<T> {
  return withLocalLock(t.paths, t.id, run);
}
export async function disablePlugin(id: string, store?: WorkspaceStore, home?: string) {
  const t = target(id, store, home);
  await mutate(t, () => {
    if (pluginDirectory(t.paths, dirname(t.file)) && lstatSync(t.file, { throwIfNoEntry: false })) {
      rmSync(t.file, { force: true });
      return;
    }
    const plugin = inspectPlugin(id, home, "manifest");
    if (!("problem" in plugin)) checkScope(plugin, t, "disable");
  });
}

export interface ActivationPreview {
  plugin: InstalledPlugin;
  record: Activation;
  previous?: Activation;
  /** Credential fields holding the plugin's own suggestion, which nobody has named or approved yet. */
  suggested: string[];
}
interface ChangeOptions {
  home?: string;
  store?: WorkspaceStore;
  action: "enable" | "configure" | "grants";
  config?: ConfigValues;
  set?: string[];
  grant?: string[];
  revoke?: string[];
  noGrants?: boolean;
  grantRequested?: boolean;
  confirm(preview: ActivationPreview): boolean | Promise<boolean>;
}
function selectGrants(plugin: InstalledPlugin, previous: Activation | undefined, options: ChangeOptions): Capability[] {
  const requested = plugin.manifest.capabilities.map(c => c.name);
  const { grant = [], revoke = [], grantRequested, noGrants, action } = options;
  if ((grantRequested && noGrants) || ((noGrants || grantRequested) && (grant.length || revoke.length))
    || grant.some(g => revoke.includes(g)) || (revoke.length && action !== "grants"))
    throw new StapleError("validation", "Choose one grant policy. Use --grant and --revoke for different capabilities.");
  if (noGrants) return [];
  if (grantRequested) return requested;
  const result = new Set(previous?.scope === "workspace" && action !== "enable" ? previous.grants : []);
  for (const name of [...grant, ...revoke]) {
    const cap = requested.find(c => c === name);
    if (!cap) throw new StapleError("validation", "Choose a requested capability. Run staple plugins info " + plugin.id + ".");
    if (grant.includes(name)) result.add(cap);
    else result.delete(cap);
  }
  return [...result];
}

export async function changeActivation(id: string, options: ChangeOptions) {
  const { home, store, action } = options;
  const policy = options.grant || options.revoke || options.grantRequested || options.noGrants;
  if ((action === "configure" && policy) || (action === "grants" && (options.config || options.set)))
    throw new StapleError("validation", "Review changes to configuration and grants separately.");
  const t = target(id, store, home);
  const plugin = inspectPlugin(id, home);
  if ("problem" in plugin) throw new StapleError(plugin.incompatible ? "protocol_unsupported" : "validation", plugin.problem);
  checkScope(plugin, t);
  const compatibility = checkCompatibility(plugin.manifest, { platform: process.platform, nodeVersion: process.versions.node });
  if (!compatibility.compatible) throw new StapleError("protocol_unsupported", compatibility.reasons.join(" "));
  const previous = activation(t);
  const digest = plugin.active.digest;
  if (action !== "enable" && previous?.digest !== digest)
    throw new StapleError("forbidden", "Review staple plugins enable " + id + t.suffix + " first.");
  const common = { format: 1 as const, id, digest, consent: randomUUID(), enabledAt: new Date().toISOString() };
  let record: Activation;
  if (store) {
    // Only enabling shows every value, so only enabling may propose the plugin's own variable names.
    const input = Object.assign(Object.create(null), action === "enable" ? suggestedCredentials(plugin.manifest.config ?? []) : {},
      previous?.digest === digest ? previous.config : {}, options.config);
    for (const pair of options.set ?? []) {
      const index = pair.indexOf("=");
      const key = pair.slice(0, index);
      const field = plugin.manifest.config?.find(f => f.key === key);
      if (index < 1 || !field) throw new StapleError("validation", "Use --set key=value with a declared configuration key.");
      const value = pair.slice(index + 1);
      // A retry command shows every flag, even a value overridden by a later --set.
      if (field.type === "envVar") checkCredentials(id, [value], false);
      input[key] = field.type === "number" && value.trim() ? Number(value)
        : field.type === "boolean" && ["true", "false"].includes(value) ? value === "true" : value;
    }
    const { config } = configuration(plugin, t, input);
    const subscriptions = action === "enable"
      ? (plugin.manifest.contributes.events ?? []).map(({ name, events }) => ({ name, events }))
      : previous?.scope === "workspace" ? previous.subscriptions ?? [] : [];
    record = { ...common, scope: "workspace", workspace: { slug: store.slug, prefix: store.prefix }, config, subscriptions, grants: selectGrants(plugin, previous, options) };
  } else {
    if (action !== "enable" || options.grant?.length || options.revoke?.length || options.grantRequested || options.config || options.set?.length)
      throw new StapleError("validation", "Providers have no host grants. Configure each connection separately. See staple plugins info " + id + ".");
    record = { ...common, scope: "machine", config: {} };
  }
  const bytes = JSON.stringify(record) + "\n";
  if (Buffer.byteLength(bytes) > PLUGIN_LIMITS.messageBytes) throw new StapleError("payload_too_large", "Use a smaller configuration.");
  const named = { ...(previous?.digest === digest ? previous.config : {}), ...options.config };
  const suggested = action !== "enable" ? [] : Object.keys(suggestedCredentials(plugin.manifest.config ?? []))
    .filter(key => store && !Object.hasOwn(named, key) && !options.set?.some(pair => pair.startsWith(key + "=")));
  if (!await options.confirm({ plugin, record, previous: structuredClone(previous), suggested })) return false;
  return withInventoryLock(t.paths, async () => {
    const current = inspectPlugin(id, home);
    const changed = new StapleError("conflict", "Plugin or consent changed during review. Preview the change again.");
    if ("problem" in current || current.active.digest !== digest || JSON.stringify(current.active) !== JSON.stringify(plugin.active))
      throw changed;
    return mutate(t, () => {
      if (target(id, store, home).file !== t.file || JSON.stringify(activation(t)) !== JSON.stringify(previous)) throw changed;
      pluginDirectory(t.paths, dirname(t.file), true);
      writeFileAtomic(t.file, bytes, { mode: 0o600, dirMode: 0o700, validate(path) {
        activationSchema.parse(parsePluginJson(readFileSync(path, "utf8")));
      } });
      return true;
    });
  });
}
