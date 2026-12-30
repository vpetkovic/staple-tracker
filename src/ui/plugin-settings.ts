import { z } from "zod/v4";
import { environmentNames, readPluginApproval, subscriptionApproved } from "../core/plugins/activation.js";
import { envVarSchema } from "../core/plugins/config-schema.js";
import { cursorFile } from "../core/plugins/cursor.js";
import { pluginIdSchema } from "../core/plugins/ids.js";
import { readPluginRecord, type PluginInfo, type PluginRecord } from "../core/plugins/inventory.js";
import { activationStatus, escapePluginControls, listPlugins, revokePlugin } from "../core/plugins/operations.js";
import { pluginPaths } from "../core/plugins/paths.js";
import { pluginPool } from "../core/plugins/pool.js";
import { PluginProviderConnections, type PluginProviderConnection } from "../core/plugins/provider-connections.js";
import { verifyPrevious } from "../core/plugins/rollback.js";
import { readSnapshot } from "../core/plugins/snapshot.js";
import { workspaceKey } from "../core/plugins/workspace-key.js";
import type { WorkspaceStore } from "../core/store.js";
import { StapleError } from "../core/types.js";
import type { PluginRow, PluginScope } from "./plugin-settings-types.js";

type Workspace = { slug: string; store: WorkspaceStore };
const target = z.strictObject({ id: pluginIdSchema, ws: z.string().min(1).nullable() });

export async function turnOffPlugin(body: unknown, workspaces: Workspace[]) {
  const parsed = target.safeParse(body);
  if (!parsed.success) throw new StapleError("validation", "Choose a plugin and a workspace or this computer.");
  const { id, ws } = parsed.data;
  const workspace = workspaces.find(w => w.slug === ws);
  if (ws !== null && !workspace) throw new StapleError("validation", "Choose an available workspace.");
  return revokePlugin(pluginPool(), id, workspace?.store);
}

function display(value: string) {
  const escaped = escapePluginControls(value);
  return escaped.length > 512 ? escaped.slice(0, 511) + "…" : escaped;
}

function previousVersion(record: PluginRecord) {
  if (!record.previous || !record.snapshot) return;
  const paths = pluginPaths();
  try {
    readSnapshot(paths, record.id, record.previous.digest, record.snapshot);
    return verifyPrevious(paths, record.id, record.previous);
  } catch { return undefined; }
}

const states = {
  enabled: "on", "not enabled": "off", "content changed": "changed since approval",
  incompatible: "not compatible", "needs configuration": "needs setup",
} as const;

function scope(plugin: PluginInfo, connections: PluginProviderConnection[], workspace?: Workspace): PluginScope {
  const { id, manifest } = plugin;
  const store = workspace?.store;
  const result: PluginScope = { ws: workspace?.slug ?? null, state: "off", access: [], variables: [], paused: [], pending: [] };
  try {
    const status = activationStatus(id, store);
    if (status.state === "not enabled") return result;
    const record = status.activation ?? readPluginApproval(id, store);
    if (!record) return result;
    result.state = states[status.state];
    // Never interpret settings from a different version using the new manifest's credential fields.
    if (!manifest || "problem" in plugin) {
      result.state = "problem" in plugin && plugin.incompatible ? "not compatible" : "damaged";
      return result;
    }
    if (record.digest !== plugin.active.digest) {
      result.state = "changed since approval";
      return result;
    }
    let names: string[] = [];
    if (record.scope === "workspace" && store) {
      result.access = record.grants;
      names = environmentNames(manifest.config ?? [], record.config);
      for (const sub of manifest.contributes.events ?? []) {
        const approved = sub.events.filter(event => subscriptionApproved(record, sub.name, event));
        result.pending.push(...sub.events.filter(event => !approved.includes(event)));
        if (approved.length && cursorFile(workspaceKey(store), id, sub.name).read()?.paused) result.paused.push(sub.name);
      }
      // Allowing less than a plugin asks for is a person's choice, not something left to set up.
      if (status.state === "enabled" && manifest.capabilities.some(c => !record.grants.includes(c.name))) result.state = "limited access";
      if (result.pending.length) result.state = "needs setup";
    } else if (record.scope === "machine") {
      for (const provider of manifest.contributes.providers ?? []) {
        for (const connection of connections) {
          if (connection.providerId === id + "/" + provider.name) names.push(...environmentNames(provider.config, connection.config));
        }
      }
    }
    result.variables = [...new Set(names)].filter(name => envVarSchema.safeParse(name).success)
      .map(name => ({ name, set: typeof process.env[name] === "string" && !!process.env[name] }));
    if (result.variables.some(v => !v.set)) result.state = "needs setup";
    if (result.paused.length && status.state === "enabled") result.state = "paused after failures";
  } catch { result.state = "damaged"; }
  return result;
}

function row(plugin: PluginInfo, workspaces: Workspace[], connections: PluginProviderConnection[]): PluginRow {
  const { id, manifest } = plugin;
  const validId = pluginIdSchema.safeParse(id).success;
  const result: PluginRow = {
    id: display(id), validId, name: display(id), version: manifest?.version,
    commands: [], subscriptions: [], services: [], requests: [], required: [], scopes: [],
  };
  let record: PluginRecord | undefined;
  if ("problem" in plugin) {
    result.failure = plugin.incompatible ? "not compatible" : "damaged";
    result.problem = display(plugin.problem);
    try { record = readPluginRecord(pluginPaths(), id); } catch { /* No trusted source metadata. */ }
  } else record = plugin;
  if (record) {
    const source = record.active.source;
    result.source = source.kind === "local" ? "Local folder" : display("GitHub · " + source.owner + "/" + source.repo + "@" + source.ref);
    result.previous = previousVersion(record);
  }
  if (!validId) return result;
  const { commands, events, providers } = manifest?.contributes ?? {};
  if (providers || !manifest) result.scopes.push(scope(plugin, connections));
  if (commands || events || !manifest) {
    for (const ws of workspaces) result.scopes.push(scope(plugin, connections, ws));
  }
  if (result.failure) result.scopes = result.scopes.filter(s => s.state !== "off");
  // A plugin can repeat a configured value in a display name or access reason.
  const secrets = new Set(result.scopes.flatMap(s => s.variables.flatMap(v => v.set ? [process.env[v.name]!] : [])));
  function label(value: string) {
    for (const secret of secrets) if (value.includes(secret)) return "[redacted]";
    return display(value);
  }
  if (manifest) result.name = label(manifest.name);
  result.commands = (commands ?? []).map(c => ({ name: c.name, title: label(c.title) }));
  result.subscriptions = (events ?? []).map(s => ({ name: s.name, events: s.events }));
  result.services = (providers ?? []).map(p => label(p.label));
  result.requests = (manifest?.capabilities ?? []).map(c => ({ name: c.name, reason: label(c.reason) }));
  result.required = (manifest?.config ?? []).filter(f => f.required && f.default === undefined).map(f => f.key);
  return result;
}

export function pluginSettings(workspaces: Workspace[]) {
  const { connections } = new PluginProviderConnections().list();
  return listPlugins(undefined, "verify").map(plugin => row(plugin, workspaces, connections));
}
