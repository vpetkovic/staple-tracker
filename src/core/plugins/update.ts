import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { StapleError } from "../types.js";
import { activationSchema, environmentNames, subscriptionApproved, type Activation } from "./activation.js";
import { validateConfig } from "./config-schema.js";
import { pluginEnvironment } from "./environment.js";
import type { PluginNetwork } from "./github.js";
import { withInventoryLock, withStagedPlugin } from "./install.js";
import { inspectPlugin, sweepArtifacts, type InstalledPlugin } from "./inventory.js";
import { PLUGIN_LIMITS } from "./limits.js";
import { parsePluginJson } from "./manifest.js";
import { pluginPaths } from "./paths.js";
import { probePlugin } from "./process.js";
import { localFiles, recoverInterrupted, switchPlugin, withLocalLock, type LocalFile, type SwitchStep } from "./snapshot.js";
import { commitPattern } from "./source.js";

export function savedActivation(id: string, file: LocalFile) {
  const record = activationSchema.parse(parsePluginJson(file.text));
  if (record.id !== id || (file.key === "machine") !== (record.scope === "machine"))
    throw new StapleError("validation", "Check activation for " + id + ". Run staple plugins doctor " + id + ".");
  return record;
}

export function workspaceSlug(record: Activation, key: string) {
  return record.scope === "machine" ? undefined : record.workspace?.slug ?? /^slug-(.+?)(?:-[0-9a-f]{12})?$/.exec(key)?.[1];
}

export async function probeScope(plugin: InstalledPlugin, record: Activation, key: string, home?: string) {
  const slug = workspaceSlug(record, key) ?? key;
  const scope = record.scope === "machine" ? { type: "machine" as const }
    : { type: "workspace" as const, slug, prefix: record.workspace?.prefix ?? slug.toUpperCase() };
  const grants = record.scope === "machine" ? [] : record.grants;
  const names = environmentNames(plugin.manifest.config ?? [], record.config);
  await probePlugin(plugin, { scope, config: record.config, grants }, pluginEnvironment(plugin.id, names), home);
}

function migrate(before: InstalledPlugin, next: InstalledPlugin, file: LocalFile) {
  const previous = savedActivation(next.id, file);
  const slug = workspaceSlug(previous, file.key);
  const { commands, events, providers } = next.manifest.contributes;
  const scope = slug ?? file.key;
  const workspace = previous.scope === "workspace";
  const enable = "staple plugins enable " + next.id + (workspace ? " --ws " + (slug ?? "<slug>") : "");
  if (!(workspace ? commands || events : providers))
    return { scope, reason: "This version no longer supports this scope. Run staple plugins info " + next.id + "." };
  if (previous.digest !== before.active.digest)
    return { scope, reason: "Consent is out of date. Run " + enable + "." };
  const record = { ...previous, consent: randomUUID(), digest: next.active.digest };
  if (record.scope === "workspace") {
    const fields = next.manifest.config ?? [];
    record.subscriptions = (events ?? []).flatMap(({ name, events }) => {
      const approved = events.filter(event => subscriptionApproved(previous, name, event)
        && before.manifest.contributes.events?.some(s => s.name === name && s.events.includes(event)));
      return approved.length ? [{ name, events: approved }] : [];
    });
    record.grants = record.grants.filter(name => before.manifest.capabilities.some(c => c.name === name)
      && next.manifest.capabilities.some(c => c.name === name));
    try {
      const kept = Object.entries(record.config).filter(([key]) => fields.some(f => f.key === key &&
        (f.type !== "envVar" || before.manifest.config?.some(old => old.key === key && old.type === "envVar"))));
      record.config = validateConfig(fields, Object.fromEntries(kept));
      pluginEnvironment(next.id, environmentNames(fields, record.config));
    } catch {
      return { scope, reason: "Configuration required. Run " + enable + " --config <file>." };
    }
  }
  const text = JSON.stringify(record) + "\n";
  if (Buffer.byteLength(text) > PLUGIN_LIMITS.messageBytes) throw new StapleError("payload_too_large", "Reduce the plugin configuration.");
  return { scope, record, file: { ...file, text } };
}

export interface UpdatePreview {
  before: InstalledPlugin;
  next: InstalledPlugin;
  movedTag: boolean;
  scopes: { scope: string; reason?: string; grants?: string[]; envNames?: string[]; pending?: { name: string; events: string[] }[] }[];
}

export async function updatePlugin(id: string, options: { home?: string; to?: string; network?: PluginNetwork;
  confirm(preview: UpdatePreview): boolean | Promise<boolean>; onStep?(step: SwitchStep): void }) {
  const { home, to } = options;
  const paths = pluginPaths(home);
  const before = inspectPlugin(id, home);
  if ("problem" in before) throw new StapleError(before.incompatible ? "protocol_unsupported" : "validation", before.problem);
  recoverInterrupted(paths, id);
  const source = before.active.source;
  const input = source.kind === "github" ? "github:" + source.owner + "/" + source.repo + "@" + (to ?? source.ref)
    : to ?? (source.path.startsWith("@home/") ? join(dirname(paths.root), source.path.slice(6)) : source.path);
  return withStagedPlugin(input, { home, network: options.network }, async (next, publish) => {
    if (next.id !== id) throw new StapleError("validation", "Choose a release of " + id + ".");
    if (next.active.digest === before.active.digest) return { status: "unchanged" as const };
    const candidate = next.active.source;
    const movedTag = source.kind === "github" && candidate.kind === "github" && source.ref === candidate.ref && !commitPattern.test(source.ref);
    const initial = localFiles(paths, id, true);
    const changes = initial.map(file => migrate(before, next, file));
    const scopes = changes.map(({ scope, reason, record }) => ({
      scope, reason, envNames: record && environmentNames(next.manifest.config ?? [], record.config),
      grants: record?.scope === "workspace" ? record.grants : undefined,
      pending: record?.scope === "workspace" ? next.manifest.contributes.events?.flatMap(({ name, events }) => {
        const pending = events.filter(event => !subscriptionApproved(record, name, event));
        return pending.length ? [{ name, events: pending }] : [];
      }) : undefined,
    }));
    const preview = { before, next, movedTag, scopes };
    if (!await options.confirm(preview)) return { status: "declined" as const };
    function recheck() {
      if (JSON.stringify(inspectPlugin(id, home)) !== JSON.stringify(before) ||
        JSON.stringify(localFiles(paths, id, true)) !== JSON.stringify(initial))
        throw new StapleError("conflict", "Plugin or consent changed during review. Preview the update again.");
    }
    return withInventoryLock(paths, async () => {
      try {
        recheck();
        publish();
        const checked = new Set<string>();
        for (const { file, record } of changes) {
          if (!record || checked.has(record.scope)) continue;
          try { await probeScope(next, record, file.key, home); }
          catch (error) {
            const reason = error instanceof StapleError ? error.message : "The process could not start.";
            throw new StapleError("unavailable", "The new version of " + id + " failed its " + record.scope +
              " startup handshake. The installed version is unchanged. Log: " + join(paths.logs, id + ".log") + ". " + reason);
          }
          checked.add(record.scope);
        }
        return await withLocalLock(paths, id, () => {
          recheck();
          publish(); // Rehash the tree after the candidate ran.
          switchPlugin(paths, before, next.active, changes.flatMap(c => c.file ?? []), false, options.onStep);
          return { status: "updated" as const, preview };
        });
      } finally { sweepArtifacts(paths, id); }
    });
  });
}
