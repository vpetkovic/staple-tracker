import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";
import { activationStatus, disablePlugin } from "./activation.js";
import { pluginEnvironment } from "./environment.js";
import { inspectPlugin, listPluginIds } from "./inventory.js";
import { PLUGIN_LIMITS as limits } from "./limits.js";
import type { PluginPool } from "./pool.js";
import { workspaceSession } from "./session.js";
import { workspaceKey } from "./workspace-key.js";

export { activationStatus, disablePlugin, inspectPlugin };
export { listPlugins } from "./inventory.js";

interface CommandOptions {
  caller?: string;
  signal?: AbortSignal;
  access?: "read" | "write";
}

export async function runPluginCommand(pool: PluginPool, store: WorkspaceStore, pluginId: string, command: string,
  input: unknown, options: CommandOptions) {
  let session;
  try { session = workspaceSession(pluginId, store); }
  catch (error) {
    // An external CLI can revoke consent while this server has a warm process.
    if (error instanceof StapleError && error.code === "forbidden") pool.revoke(pluginId, workspaceKey(store));
    throw error;
  }
  const declared = session.manifest.contributes.commands?.find(c => c.name === command);
  if (declared && options.access && declared.access !== options.access)
    throw new StapleError("forbidden", "Use run_plugin_" + declared.access + "_command for this command. Check list_plugins.");
  const { secrets } = pluginEnvironment(pluginId, session.envNames ?? []);
  const { output } = await session.runCommand(pool, command, input, options).catch(error => {
    if (error instanceof StapleError && error.detail?.pluginCode)
      throw new StapleError(error.code, escapePluginControls(error.message), { ...error.detail, pluginId });
    throw error;
  });
  // A plugin can echo an approved variable in a JSON key as well as a value.
  const json = JSON.stringify(output, (key, value: unknown) => {
    if (secrets.some(s => key.includes(s) || (typeof value === "string" && value.includes(s))))
      throw new StapleError("forbidden", "Plugin " + pluginId + " returned a configured credential. Check its source.");
    return value;
  });
  if (Buffer.byteLength(json) > limits.body)
    throw new StapleError("payload_too_large", "Plugin " + pluginId + " returned over 256 KiB. Request a smaller result.");
  return { pluginId, command, output };
}

// Project only public metadata. Consent, local paths, entrypoint arguments and
// configuration values never cross into agent results.
export function pluginInfo(pluginId: string, store?: WorkspaceStore, verify = false) {
  const plugin = inspectPlugin(pluginId, undefined, verify ? "verify" : "manifest");
  if ("problem" in plugin) return { pluginId, problem: personGuidance(plugin.problem) };
  const { manifest, active, verification } = plugin;
  const { activation, state, reason } = activationStatus(pluginId, store);
  const workspace = activation?.scope === "workspace";
  return {
    pluginId, name: manifest.name, version: manifest.version, description: manifest.description,
    digest: active.digest, verification, state, reason, scope: store ? "workspace" : "machine", ws: store?.slug,
    grants: workspace ? activation.grants : [],
    commands: workspace ? manifest.contributes.commands ?? [] : [],
    events: manifest.contributes.events?.map(e => e.name) ?? [],
    providers: manifest.contributes.providers?.map(p => p.name) ?? [],
  };
}

export function pluginPage(store: WorkspaceStore, cursor = "0") {
  if (!/^(0|[1-9]\d{0,8})$/.test(cursor)) throw new StapleError("cursor_invalid", "Start again with list_plugins.");
  const ids = listPluginIds();
  let offset = Number(cursor);
  const items = [];
  let bytes = 0;
  while (offset < ids.length && items.length < 10) {
    const item = pluginInfo(ids[offset]!, store);
    bytes += Buffer.byteLength(JSON.stringify(item));
    if (items.length && bytes > limits.messageBytes / 2) break;
    items.push(item);
    offset++;
  }
  return { items, nextCursor: offset < ids.length ? String(offset) : null };
}

export async function revokePlugin(pool: PluginPool, pluginId: string, store?: WorkspaceStore) {
  const key = store && workspaceKey(store);
  await disablePlugin(pluginId, store);
  pool.revoke(pluginId, key);
  return { pluginId, status: "disabled", scope: store ? "workspace" : "machine", ws: store?.slug };
}

export function personGuidance(message: string): string {
  return message.replace(/Run staple plugins /g, "A person can run staple plugins ");
}

export function escapePluginControls(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, c =>
    c.split("").map(unit => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0")).join(""));
}
