import { randomUUID } from "node:crypto";
import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";
import { activationCheck, activationStatus, environmentNames, subscriptionApproved } from "./activation.js";
import { describeProblems, fieldProblems, validateConfig } from "./config-schema.js";
import { pluginEnvironment } from "./environment.js";
import type { PublicEvent } from "./events.js";
import type { Invocation } from "./grants.js";
import { createHostHandlers } from "./host-methods.js";
import { inspectPlugin } from "./inventory.js";
import { PLUGIN_LIMITS } from "./limits.js";
import type { PluginPool, PluginSession } from "./pool.js";
import { workspaceKey } from "./workspace-key.js";

function consent(id: string, store?: WorkspaceStore, home?: string) {
  const status = activationStatus(id, store, home);
  if (!status.activation) {
    const problem = status.state === "content changed" ? "changed since approval"
      : status.state === "needs configuration" ? status.state : "is " + status.state;
    const reason = status.reason ? " " + status.reason : "";
    throw new StapleError("forbidden", "Plugin " + id + " " + problem + "." + reason + " Run " + status.command + ".");
  }
  // launchPlugin verifies the tree before every spawn. A running child only needs fresh consent.
  const plugin = inspectPlugin(id, home, "manifest");
  if ("problem" in plugin) throw new StapleError(plugin.incompatible ? "protocol_unsupported" : "validation", plugin.problem);
  const record = status.activation;
  const isActive = activationCheck(record, store, home);
  if (plugin.active.digest !== record.digest || !isActive())
    throw new StapleError("forbidden", "Consent changed. Run staple plugins info " + id + ".");
  return { manifest: plugin.manifest, record, isActive };
}

/** For provider requests only. Rejects absent or stale approval and missing
 * connection credential variables. Pass names from validated local connections. */
export function machineSession(id: string, options: { home?: string; envNames?: readonly string[] } = {}): PluginSession {
  const { record, isActive } = consent(id, undefined, options.home);
  const envNames = options.envNames ?? [];
  pluginEnvironment(id, envNames);
  return { id, digest: record.digest, consent: record.consent, scope: { type: "machine" }, envNames, config: {}, grants: [], isActive };
}

/** Resolves local consent without starting a process. Rejects the wrong scope,
 * stale code, invalid config and unavailable credentials. Only declared commands
 * and subscriptions can obtain handlers, each bound to a fresh invocation. */
export function workspaceSession(id: string, store: WorkspaceStore, options: { home?: string } = {}) {
  const { home } = options;
  const { record, manifest, isActive } = consent(id, store, home);
  if (record.scope !== "workspace") throw new StapleError("forbidden", "Run staple plugins enable " + id + " --ws " + store.slug + ".");
  const { grants, config } = record;
  const session: PluginSession = {
    id, digest: record.digest, consent: record.consent, config, grants, isActive, envNames: environmentNames(manifest.config ?? [], config),
    scope: { type: "workspace", slug: store.slug, prefix: store.prefix, key: workspaceKey(store, home) },
  };
  const handlers = (invocation: Invocation) => createHostHandlers({
    id, home, store, grants, invocation, isActive, scope: "workspace",
    secrets: pluginEnvironment(id, session.envNames ?? []).secrets,
  });
  return {
    ...session, manifest,
    async runCommand(pool: PluginPool, name: string, input: unknown, options: { caller?: string; signal?: AbortSignal } = {}) {
      const command = manifest.contributes.commands?.find(c => c.name === name);
      if (!command) throw new StapleError("validation", "Choose a declared command. Run staple plugins info " + id + ".");
      let values;
      try { values = validateConfig(command.input, input); }
      catch {
        const fields = fieldProblems(command.input, input);
        throw new StapleError("validation", (describeProblems(fields) || "Check command input.") + " Run staple plugins info " + id + ".", { fields });
      }
      const invocationId = randomUUID();
      const params = { invocationId, name, input: values };
      // Defaults and JSON escapes count too. Reserve room for any numeric request id before launch.
      const line = JSON.stringify({ jsonrpc: "2.0", id: Number.MAX_SAFE_INTEGER, method: "command.run", params });
      if (Buffer.byteLength(line) + 1 > PLUGIN_LIMITS.messageBytes)
        throw new StapleError("payload_too_large", "Supply less input. The full command request must fit in 1 MiB.");
      return pool.request(session, "command.run", params, {
        signal: options.signal, handlers: handlers({ type: "command", invocationId, access: command.access, caller: options.caller }),
      });
    },
    async deliverEvent(pool: PluginPool, name: string, event: PublicEvent, signal?: AbortSignal) {
      const subscription = manifest.contributes.events?.find(e => e.name === name);
      if (!subscription?.events.includes(event.name))
        throw new StapleError("validation", "Check the event subscription. Run staple plugins info " + id + ".");
      if (!subscriptionApproved(record, name, event.name))
        throw new StapleError("forbidden", "This event was not approved. Review staple plugins enable " + id + " --ws " + store.slug + ".");
      const invocationId = randomUUID();
      return pool.request(session, "event.deliver", { invocationId, name, event }, {
        signal, handlers: handlers({ type: "event", invocationId, deliveryKey: event.key, subscription: name }),
      });
    },
  };
}
