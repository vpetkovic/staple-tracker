import { createHash } from "node:crypto";
import { stapleHome } from "../../config/home.js";
import { StapleError } from "../types.js";
import { pluginEnvironment } from "./environment.js";
import { pluginIdSchema } from "./ids.js";
import { join } from "node:path";
import { pluginPaths } from "./paths.js";
import { launchPlugin, type ProcessOptions } from "./process.js";
import type { PluginMethod, RpcParams, RpcResult } from "./protocol.js";
import type { RequestOptions } from "./rpc.js";

type Initialize = RpcParams<"initialize">;
type Work = Exclude<PluginMethod, "initialize" | "shutdown">;
export interface PluginSession {
  id: string;
  digest: string;
  consent?: string;
  scope: { type: "machine" } | { type: "workspace"; key: string; slug: string; prefix: string };
  config?: Initialize["config"];
  grants?: Initialize["grants"];
  envNames?: readonly string[];
  /** Read current consent for this digest and configuration without the installation lock. */
  isActive(): boolean;
}
interface PoolOptions extends ProcessOptions {
  idleMs?: number;
  backoffMs?: number;
}
interface Slot {
  fingerprint: string;
  child?: ReturnType<typeof launchPlugin>;
  idle?: NodeJS.Timeout;
  busy: number;
  failures: number;
  retry: number;
}

export class PluginPool {
  private readonly slots = new Map<string, Slot>();
  private readonly closing = new Set<Promise<void>>();
  private disposed = false;
  constructor(private readonly options: PoolOptions = {}) {}

  private retire(key: string, slot: Slot, force = false) {
    clearTimeout(slot.idle);
    this.slots.delete(key);
    if (slot.child) void slot.child.stop(force);
  }

  /** A watcher must wait out process cooldown without spending delivery attempts. */
  retryAt(id: string, workspaceKey: string): number {
    return this.slots.get(JSON.stringify([id, workspaceKey]))?.retry ?? 0;
  }

  revoke(id: string, workspaceKey?: string) {
    const key = JSON.stringify([id, workspaceKey ?? null]);
    const slot = this.slots.get(key);
    if (slot) this.retire(key, slot, true);
  }

  async dispose() {
    this.disposed = true;
    for (const [key, slot] of this.slots) this.retire(key, slot);
    await Promise.all(this.closing);
  }

  async request<M extends Work>(session: PluginSession, method: M, params: RpcParams<M>, options: RequestOptions = {}): Promise<RpcResult<M>> {
    const { id, digest, scope, config = {}, grants = [] } = session;
    if (!pluginIdSchema.safeParse(id).success) throw new StapleError("validation", "Use a valid plugin id. Run staple plugins list.");
    const error = (reason: string) => new StapleError("unavailable", "Plugin " + id + ": " + reason);
    if (this.disposed) throw error("the pool is disposed. Start a new session.");
    if (options.signal?.aborted) throw error("the request was cancelled. Try again.");
    const machine = scope.type === "machine";
    if (machine !== method.startsWith("provider.") || (machine && grants.length))
      throw error("wrong session scope. Check staple plugins info " + id + ".");
    const key = JSON.stringify([id, machine ? null : scope.key]);
    const check = () => {
      try { if (session.isActive()) return; } catch { /* Fail closed without echoing caller data. */ }
      const existing = this.slots.get(key);
      if (existing) this.retire(key, existing, true);
      throw new StapleError("forbidden", "Plugin " + id + ": activation changed. Review staple plugins enable " + id + ".");
    };
    check();
    const names = [...new Set(session.envNames)].sort();
    const environment = pluginEnvironment(id, names);
    const fingerprint = createHash("sha256").update(JSON.stringify([
      digest, session.consent, scope, Object.entries(config).sort(([a], [b]) => a.localeCompare(b)), [...grants].sort(), names, environment.secrets,
    ])).digest("hex");
    const existing = this.slots.get(key);
    if (existing && existing.fingerprint !== fingerprint) this.retire(key, existing, true);
    const slot: Slot = this.slots.get(key) ?? { fingerprint, busy: 0, failures: 0, retry: 0 };
    if (slot.failures >= 3 && (slot.retry > Date.now() || slot.busy)) {
      const log = join(pluginPaths(this.options.home).logs, id + ".log");
      const retry = slot.busy ? "Wait for the current attempt to finish." : "Retry at " + new Date(slot.retry).toISOString() + ".";
      throw error("the plugin crashed repeatedly. " + retry + " Check " + log + ".");
    }
    if (slot.retry > Date.now()) throw error("the plugin stopped. Wait before you retry.");
    if (slot.busy >= 32) throw error("the plugin is busy. Retry later.");
    if (!slot.child) {
      const child = launchPlugin(id, digest, {
        scope: machine ? scope : { type: "workspace", slug: scope.slug, prefix: scope.prefix }, config, grants,
      }, environment, this.options, () => {
        slot.child = undefined;
        slot.failures++;
        slot.retry = Date.now() + (slot.failures >= 3 ? 300_000 : (this.options.backoffMs ?? 1000) * 2 ** (slot.failures - 1));
      });
      slot.child = child;
      this.slots.set(key, slot);
      this.closing.add(child.closed);
      void child.closed.then(() => this.closing.delete(child.closed));
    }
    const child = slot.child;
    clearTimeout(slot.idle);
    slot.busy++;
    try {
      const { signal } = options;
      if (signal) {
        await new Promise<void>((resolve, reject) => {
          const abort = () => reject(error("the request was cancelled. Try again."));
          signal.addEventListener("abort", abort, { once: true });
          void child.ready.then(() => resolve(), reject).finally(() => signal.removeEventListener("abort", abort));
        });
      } else await child.ready;
      if (this.disposed || this.slots.get(key) !== slot) throw error("session changed. Try again.");
      check();
      const result = await child.peer.request(method, params, machine ? { ...options, handlers: undefined } : options);
      slot.failures = 0;
      return result;
    } finally {
      if (--slot.busy === 0 && slot.child && this.slots.get(key) === slot) {
        if (!slot.child.isReady()) this.retire(key, slot, true);
        else slot.idle = setTimeout(() => this.retire(key, slot), this.options.idleMs ?? 60_000).unref();
      }
    }
  }
}

// Requests in the UI and MCP create fresh operations. Keep their children for
// the lifetime of the host, isolated by home when embedding more than one.
const pools = new Map<string, PluginPool>();
export function pluginPool(home = stapleHome()) {
  let current = pools.get(home);
  if (!current) {
    current = new PluginPool({ home });
    pools.set(home, current);
  }
  return current;
}

export async function disposePluginPool(home = stapleHome()) {
  const current = pools.get(home);
  pools.delete(home);
  await current?.dispose();
}
