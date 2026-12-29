import { stapleHome } from "../../config/home.js";
import type { ConnectionHealth, IntegrationAdapter, ProviderReadOptions } from "../integrations/contracts.js";
import { IntegrationReader } from "../integrations/provider.js";
import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";
import { activationStatus, environmentNames } from "./activation.js";
import { describeProblems, fieldProblems, validateConfig, type ConfigValues } from "./config-schema.js";
import { pluginEnvironment } from "./environment.js";
import { providerId } from "./ids.js";
import { inspectPlugin, listPlugins, type InstalledPlugin } from "./inventory.js";
import type { ProviderContribution } from "./manifest.js";
import { PluginPool } from "./pool.js";
import { pluginText, type PluginMethod, type RpcParams, type RpcResult } from "./protocol.js";
import { PluginProviderConnections, type PluginProviderConnection } from "./provider-connections.js";
import { readPluginMapping } from "./provider-mapping.js";
import { machineSession } from "./session.js";

// Requests in the UI and MCP create fresh operations. Keep their children for
// the lifetime of the host, isolated by home when embedding more than one.
const pools = new Map<string, PluginPool>();
function pool(home: string) {
  let current = pools.get(home);
  if (!current) {
    current = new PluginPool({ home });
    pools.set(home, current);
  }
  return current;
}

export async function disposeProviderPool(home = stapleHome()) {
  const current = pools.get(home);
  pools.delete(home);
  await current?.dispose();
}

type Availability = { available: true } | { available: false; reason: string; command: string; code?: string };
function availability(pluginId: string, home: string): Availability {
  const status = activationStatus(pluginId, undefined, home);
  if (status.activation) return { available: true };
  return { available: false, reason: status.reason ?? `Plugin ${pluginId} is ${status.state}.`, command: status.command };
}

function unavailable(id: string, reason: string, command = "staple plugins info " + id) {
  return new StapleError("unavailable", reason.includes(command) ? reason : reason + " Run " + command + ".", { action: command });
}

function contribution(plugin: InstalledPlugin, key: string) {
  return plugin.manifest.contributes.providers?.find(p => providerId(plugin.id, p.name) === key);
}

function settings(provider: ProviderContribution, input: unknown, set?: string[]) {
  try {
    if (set) {
      if (input !== undefined) throw new Error();
      const values: ConfigValues = Object.create(null);
      for (const pair of set) {
        const at = pair.indexOf("=");
        const name = pair.slice(0, at);
        const field = provider.config.find(f => f.key === name);
        if (at < 1 || !field || Object.hasOwn(values, name)) throw new Error();
        const value = pair.slice(at + 1);
        values[name] = field.type === "number" && value.trim() ? Number(value)
          : field.type === "boolean" && ["true", "false"].includes(value) ? value === "true" : value;
      }
      input = values;
    }
    const config = validateConfig(provider.config, input === undefined ? {} : input);
    const raw = "value" in provider.host ? provider.host.value : config[provider.host.field];
    const host = new URL("https://" + raw).host;
    return { config, host, names: environmentNames(provider.config, config) };
  } catch {
    const fields = fieldProblems(provider.config, input);
    if (fields.length) throw new StapleError("validation", describeProblems(fields), { fields });
    throw new StapleError("validation", "Check the provider fields and use environment variable names for credentials. Run staple integrations connections.");
  }
}

// Replies, unlike protocol errors and stderr, can become stored workspace data.
// Refuse a credential even in an otherwise valid item, cursor or identity.
function includesCredential(value: unknown, secrets: string[]): boolean {
  if (typeof value === "string") return secrets.some(secret => value.includes(secret));
  return !!value && typeof value === "object" && Object.values(value).some(v => includesCredential(v, secrets));
}

type Binding = Pick<PluginProviderConnection, "providerId" | "host" | "config" | "pluginId"> & { scopeId?: string; id?: string };
type Method = Extract<PluginMethod, `provider.${string}`>;

export class PluginProviders {
  readonly connections: PluginProviderConnections;
  constructor(readonly home = stapleHome()) {
    this.connections = new PluginProviderConnections(home);
  }

  list(store?: WorkspaceStore | null) {
    const { connections, problems } = this.connections.list();
    const pluginProviders = new Map<string, ProviderContribution & Availability & {
      id: string; pluginId: string; pluginName: string; pluginVersion: string;
    }>();
    try {
      for (const plugin of listPlugins(this.home, "manifest")) {
        if ("problem" in plugin) {
          problems.push({ file: plugin.id + ".json", message: plugin.problem });
          continue;
        }
        if (!plugin.manifest.contributes.providers?.length) continue;
        const status = availability(plugin.id, this.home);
        for (const p of plugin.manifest.contributes.providers) {
          const id = providerId(plugin.id, p.name);
          pluginProviders.set(id, { ...p, id, pluginId: plugin.id,
            pluginName: plugin.manifest.name, pluginVersion: plugin.manifest.version, ...status });
        }
      }
    } catch {
      problems.push({ file: "installed", message: "Check the plugin directory. Run staple plugins list." });
    }
    // Only a missing manifest needs a saved label. Listing must never probe a provider.
    const saved = store && connections.some(c => !pluginProviders.has(c.providerId)) ? readPluginMapping(store).targets : [];
    const pluginConnections = connections.map(c => {
      const provider = pluginProviders.get(c.providerId);
      const providerLabel = provider?.label ?? saved.find(t => t.providerId === c.providerId && t.host === c.host && t.scopeId === c.scopeId && t.label)?.label;
      return { ...c, providerLabel, ...this.status(c, provider) };
    });
    return { pluginProviders: [...pluginProviders.values()], pluginConnections, pluginProblems: problems };
  }

  // A synced mapping names a tenant, never a machine-local credential. Prefer
  // the requested binding, then an available one, retaining unavailable targets.
  forMapping(selected?: string) {
    const { connections } = this.connections.list();
    if (connections.length < 2) return connections;
    const rank = (c: PluginProviderConnection) => c.id === selected ? 0 : this.status(c).available ? 1 : 2;
    return connections.map(c => ({ c, rank: rank(c) })).sort((a, b) => a.rank - b.rank).map(entry => entry.c);
  }

  status(c: PluginProviderConnection, listed?: ProviderContribution & Availability): Availability {
    if (listed && !listed.available)
      return { available: false, code: "unavailable", reason: listed.reason, command: listed.command };
    try {
      const provider = listed ?? this.lookup(c.providerId).provider;
      const { host, names } = settings(provider, c.config);
      if (host !== c.host) throw new StapleError("validation", "The configured provider host changed.");
      pluginEnvironment(c.pluginId, names);
      return { available: true };
    } catch (error) {
      return { available: false, code: error instanceof StapleError ? error.code : "unavailable", reason: error instanceof StapleError ? error.message : "Check the plugin configuration.",
        command: error instanceof StapleError && typeof error.detail?.action === "string" ? error.detail.action : "staple plugins info " + c.pluginId };
    }
  }

  private lookup(key: string) {
    const id = key.split("/")[0]!;
    const plugin = inspectPlugin(id, this.home, "manifest");
    if ("problem" in plugin) throw unavailable(id, plugin.problem, "staple plugins list");
    const status = availability(id, this.home);
    if (!status.available) throw unavailable(id, status.reason, status.command);
    const provider = contribution(plugin, key);
    if (!provider) throw unavailable(id, "This plugin version does not provide that source.");
    return { provider, plugin };
  }

  provider(c: PluginProviderConnection) {
    return this.lookup(c.providerId).provider;
  }

  async configure(key: string, options: { connectionId?: string; config?: unknown; set?: string[]; label?: string }) {
    const { plugin, provider } = this.lookup(key);
    const previous = options.connectionId === undefined ? null : this.connections.resolve(options.connectionId);
    if (options.connectionId !== undefined && previous?.providerId !== key)
      throw new StapleError("not_found", "Choose an existing connection for this provider. Run staple integrations connections.");
    const { host, config } = settings(provider, options.config, options.set);
    // Never repeat an unapproved variable name. It may be a pasted secret.
    const fields = provider.config.flatMap(f => {
      const name = config[f.key];
      if (f.type !== "envVar" || typeof name !== "string") return [];
      try { pluginEnvironment(plugin.id, [name]); return []; }
      catch (error) {
        return [{ field: f.key, message: error instanceof StapleError && error.code === "auth"
          ? "is not set in the environment Staple runs in." : "must name a dedicated credential variable." }];
      }
    });
    if (fields.length) throw new StapleError("auth", describeProblems(fields), { fields });
    const binding = { providerId: key, pluginId: plugin.id, host, config };
    const adapter = this.adapter(binding, plugin, provider);
    const health = await new IntegrationReader(adapter).validate();
    if (health.state !== "ready") {
      const code = health.state === "unauthenticated" || health.state === "account_mismatch" ? "auth"
        : health.state === "forbidden" || health.state === "offline" || health.state === "rate_limited" ? health.state : "unavailable";
      throw new StapleError(code, health.message, { state: health.state, retryAfterSeconds: health.retryAfterSeconds });
    }
    const saved = this.connections.save({ ...binding, scopeId: adapter.scope.scopeId,
      account: health.identity?.login, label: options.label ?? previous?.label }, provider.config);
    if (previous && previous.id !== saved.id) this.connections.remove(previous.id);
    return saved;
  }

  reader(c: PluginProviderConnection) {
    const { plugin, provider } = this.lookup(c.providerId);
    return new IntegrationReader(this.adapter(c, plugin, provider));
  }

  private adapter(binding: Binding, plugin: InstalledPlugin, provider: ProviderContribution): IntegrationAdapter {
    const { providerId, pluginId } = binding;
    const { names, host, config } = settings(provider, binding.config);
    if (host !== binding.host) throw unavailable(pluginId, "The configured provider host changed.");
    const scope = { providerId, host, scopeId: binding.scopeId ?? "unbound" };
    const params = { providerId, host, scopeId: binding.scopeId, config };

    // The pool fingerprints the environment. Include all usable sibling bindings
    // so switching accounts does not kill an in-flight request on the first one.
    const union = new Set(names);
    for (const sibling of this.connections.list().connections) {
      if (sibling.pluginId !== pluginId || sibling.id === binding.id) continue;
      const other = contribution(plugin, sibling.providerId);
      if (!other) continue;
      try {
        const saved = settings(other, sibling.config);
        if (saved.host !== sibling.host) continue;
        pluginEnvironment(pluginId, saved.names);
        for (const name of saved.names) union.add(name);
      } catch { /* A stale sibling cannot prevent this connection from working. */ }
    }
    const envNames = [...union];
    const session = machineSession(pluginId, { home: this.home, envNames });
    if (session.digest !== plugin.active.digest) throw unavailable(pluginId, "The plugin changed. Try again.");
    const request = async <M extends Method>(method: M, input: RpcParams<M>, options?: ProviderReadOptions): Promise<RpcResult<M>> => {
      const { secrets } = pluginEnvironment(pluginId, envNames);
      let result: RpcResult<M>;
      try {
        result = await pool(this.home).request(session, method, input, { signal: options?.signal });
      } catch (error) {
        if (error instanceof StapleError && error.code === "unavailable" && !options?.signal?.aborted) {
          const action = "staple plugins info " + pluginId;
          const message = error.message.includes(action) ? error.message : error.message + " Run " + action + ".";
          throw new StapleError(error.code, message, { ...error.detail, action, reason: "plugin_unavailable" });
        }
        throw error;
      }
      if (includesCredential(result, secrets)) throw unavailable(pluginId, "The plugin returned a credential. Check the provider.");
      return result;
    };
    return {
      scope, label: provider.label, connection: { id: binding.id ?? "new", mode: "plugin" },
      async validate(options): Promise<ConnectionHealth> {
        const health = await request("provider.health", params, options);
        if (health.state !== "ready") return { ...health, message: pluginText(pluginId, health.message) };
        if (binding.scopeId !== undefined && health.scopeId !== binding.scopeId)
          return { state: "account_mismatch", message: "The plugin reported a different tenant. Check the connection credentials." };
        scope.scopeId = health.scopeId;
        return { state: "ready", identity: health.identity };
      },
      listContainers: (cursor, options) => request("provider.listContainers", { ...scope, config, cursor }, options),
      async readContainer(id, kind, options) {
        if (kind !== provider.containerKind) throw new StapleError("validation", "Choose the provider's declared container kind.");
        const result = await request("provider.readContainer", { ...scope, config, id, kind }, options);
        if (result && result.id !== id) throw new StapleError("validation", "The provider returned a different container.");
        return result;
      },
      async searchIssues({ text, containerId, cursor }, options) {
        if (!provider.supports.search) throw new StapleError("protocol_unsupported", "This provider does not support search.");
        return request("provider.search", { ...scope, config, text, containerId, cursor }, options);
      },
      async resolve(locator, options) {
        if (!provider.supports.resolve) throw new StapleError("protocol_unsupported", "This provider does not support lookup.");
        return request("provider.resolve", { ...scope, config, locator }, options);
      },
      readIssue: (ref, options) => request("provider.read", { ...scope, config, ref }, options),
    };
  }
}
