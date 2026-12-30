import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { z } from "zod/v4";
import type { CheckResult } from "../../commands/doctor.js";
import { inspectFileLock, pidAlive } from "../file-lock.js";
import { shellQuote } from "../run-driver.js";
import { StapleError } from "../types.js";
import { environmentNames } from "./activation.js";
import { validateConfig } from "./config-schema.js";
import { pluginEnvironment } from "./environment.js";
import { pluginIdSchema, providerIdSchema } from "./ids.js";
import { hashPluginTree, inspectPlugin, listPlugins, pluginDirectory } from "./inventory.js";
import { PLUGIN_LIMITS } from "./limits.js";
import { parsePluginJson } from "./manifest.js";
import { pluginPaths } from "./paths.js";
import { localFiles, readSnapshot } from "./snapshot.js";
import { probeScope, savedActivation, workspaceSlug } from "./update.js";

const connection = z.object({ format: z.literal(1), pluginId: pluginIdSchema, providerId: providerIdSchema, config: z.unknown() });
const safe = (s: string) => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");

export function diagnosePlugins(home?: string, only?: string) {
  if (only !== undefined && !pluginIdSchema.safeParse(only).success)
    throw new StapleError("validation", "Choose a plugin id. Run staple plugins list.");
  const paths = pluginPaths(home);
  const checks: CheckResult[] = [];
  const aside = (path: string) => "mv -i " + shellQuote(safe(path)) + " " +
    shellQuote(safe(join(dirname(paths.root), basename(path) + ".aside")));
  const probes: (() => Promise<void>)[] = [];
  function warn(kind: string, detail: string, command: string) {
    const id = "plugin-" + kind;
    checks.push({ id, title: "Plugins", status: "warn", detail: safe(detail), data: {},
      fix: { id, description: safe(detail), command } });
  }
  function names(dir: string) {
    return pluginDirectory(paths, dir) ? readdirSync(dir).sort() : [];
  }
  function permissions(path: string) {
    const stat = lstatSync(path);
    if (!stat.isFile() && !stat.isDirectory()) {
      warn("leftover", "Unexpected link or special file at " + relative(paths.root, path) + ".", aside(path));
      return;
    }
    const artifact = relative(paths.artifacts, path).split(sep);
    const protectedCopy = artifact[0] !== ".." && /^[0-9a-f]{64}$/.test(artifact[1] ?? "");
    const mode = (stat.isDirectory() ? 0o500 : 0o400) | (protectedCopy ? 0 : 0o200);
    if (process.platform !== "win32" && (stat.mode & 0o7777) !== mode)
      warn("permissions", "Check permissions on " + (relative(paths.root, path) || "plugins") + ".",
        "chmod " + mode.toString(8) + " " + shellQuote(safe(path)));
    if (stat.isDirectory()) for (const name of readdirSync(path)) permissions(join(path, name));
  }
  function storage() {
    if (!pluginDirectory(paths, paths.root)) return;
    permissions(paths.root);
    const known = new Set([...Object.values(paths), join(paths.root, "activation")]);
    for (const name of names(paths.root)) {
      const path = join(paths.root, name);
      if (!known.has(path)) warn("leftover", "Unknown file or directory in plugins: " + name + ".", aside(path));
    }
    for (const name of names(paths.installed)) {
      if (!name.endsWith(".json")) warn("leftover", "Unexpected installed file " + name + ".", aside(join(paths.installed, name)));
    }
    for (const id of names(paths.artifacts)) {
      if (only && id !== only) continue;
      const tree = join(paths.artifacts, id);
      const installed = pluginDirectory(paths, paths.installed) &&
        lstatSync(join(paths.installed, id + ".json"), { throwIfNoEntry: false });
      if (!installed) {
        warn("leftover", "Unreferenced artifact directory " + id + ".", aside(tree));
        continue;
      }
      const held = inspectPlugin(id, home, "manifest");
      if ("problem" in held) continue;
      for (const digest of names(tree)) {
        if (digest !== held.active.digest && digest !== held.previous?.digest)
          warn("leftover", "Unreferenced artifact " + id + "/" + digest + ".", aside(join(tree, digest)));
      }
    }
    for (const name of names(paths.staging)) {
      const pid = /^install-(\d+)-/.exec(name)?.[1];
      if (!pid || !pidAlive(Number(pid))) warn("staging", "Abandoned staging directory " + name + ".", aside(join(paths.staging, name)));
    }
    for (const name of names(paths.locks)) {
      const path = join(paths.locks, name);
      try {
        const stat = lstatSync(path);
        if (stat.isFile() && stat.size < 1024) {
          const owner = inspectFileLock(path);
          if (!owner) continue;
          if (!owner.stale && owner.pid) {
            if (name.startsWith("cursor-") && (!only || name.includes("." + only + "."))) {
              checks.push({ id: "plugin-lock-held", title: "Plugins", status: "pass",
                detail: safe("Subscription lock " + name + " held by PID " + owner.pid + " on " + owner.host + "."),
                data: { pid: owner.pid, host: safe(owner.host) }, fix: null });
            }
            continue;
          }
        }
      } catch { /* unreadable lock */ }
      warn("lock", "Stale or unreadable lock " + name + ". Check for active writers before moving it.", aside(path));
    }
  }
  function connections() {
    for (const name of names(paths.connections)) {
      const path = join(paths.connections, name);
      try {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.size > PLUGIN_LIMITS.messageBytes || !/^plugin\.[a-f0-9]{64}\.json$/.test(name)) throw Error();
        const c = connection.parse(parsePluginJson(readFileSync(path, "utf8")));
        if (only && only !== c.pluginId) continue;
        const plugin = inspectPlugin(c.pluginId, home, "manifest");
        const provider = !("problem" in plugin) && plugin.manifest.contributes.providers?.find(p => c.pluginId + "/" + p.name === c.providerId);
        if (!provider) warn("provider", "Connection " + name + " has no available provider " + c.providerId + ".", aside(path));
        else {
          const config = validateConfig(provider.config, c.config);
          pluginEnvironment(c.pluginId, environmentNames(provider.config, config));
        }
      } catch (e) {
        warn("connection", e instanceof StapleError ? e.message : "Check the plugin connection " + name + ".", aside(path));
      }
    }
  }
  try {
    storage();
    const plugins = only ? [inspectPlugin(only, home)] : listPlugins(home, "verify");
    for (const plugin of plugins) {
      const { id } = plugin;
      const valid = pluginIdSchema.safeParse(id).success;
      if ("problem" in plugin) {
        warn(plugin.incompatible ? "compatibility" : "record", id + ": " + plugin.problem,
          plugin.incompatible ? "staple update check" : valid ? "staple plugins remove " + id : aside(join(paths.installed, id + ".json")));
        continue;
      }
      const start = checks.length;
      const { previous, snapshot, manifest } = plugin;
      if (previous) {
        try {
          const tree = join(paths.artifacts, id, previous.digest);
          if (!pluginDirectory(paths, tree) || hashPluginTree(tree) !== previous.digest || !snapshot) throw Error();
          readSnapshot(paths, id, previous.digest, snapshot);
        } catch { warn("snapshot", id + ": Previous files or snapshot cannot be verified.", "staple plugins update " + id); }
      }
      if (pluginDirectory(paths, join(paths.snapshots, id)) && lstatSync(join(paths.snapshots, id, "pending.json"), { throwIfNoEntry: false })) {
        warn("pending", id + ": Interrupted version switch.", "staple plugins info " + id);
        continue;
      }
      try {
        for (const file of localFiles(paths, id, true)) {
          const record = savedActivation(id, file);
          const slug = workspaceSlug(record, file.key);
          const label = id + " (" + (slug ?? file.key) + ")";
          const suffix = record.scope === "machine" ? "" : " --ws " + (slug ?? "<slug>");
          const enable = "staple plugins enable " + id + suffix;
          if (record.digest !== plugin.active.digest) {
            warn("digest", label + ": Activation digest does not match the installed content.", enable);
            continue;
          }
          const { commands, providers, events } = manifest.contributes;
          if (record.scope === "machine" ? !providers : !(commands || events) || record.grants.some(g => !manifest.capabilities.some(c => c.name === g))) {
            warn("activation", label + ": Scope or grants no longer match.", "staple plugins disable " + id + suffix);
            continue;
          }
          try {
            const fields = record.scope === "workspace" ? manifest.config ?? [] : [];
            const config = validateConfig(fields, record.config);
            pluginEnvironment(id, environmentNames(fields, config));
          } catch (e) {
            warn("configuration", label + ": " + (e instanceof StapleError ? e.message : "Configuration needs attention."),
              "staple plugins configure " + id + suffix + " --config <file>");
            continue;
          }
          probes.push(async () => {
            try {
              const current = inspectPlugin(id, home, "manifest");
              if ("problem" in current || current.active.digest !== record.digest ||
                !localFiles(paths, id, true).some(f => f.key === file.key && f.text === file.text)) throw Error();
              await probeScope(plugin, record, file.key, home);
            } catch { warn("probe", label + ": Handshake failed.", "staple plugins disable " + id + suffix); }
          });
        }
      } catch { warn("activation", id + ": Cannot read activation records.", "staple plugins disable " + id); }
      if (checks.length === start)
        checks.push({ id: "plugin", title: "Plugins", status: "pass", detail: id + " " + manifest.version + " verified.", data: { id }, fix: null });
    }
    connections();
  } catch {
    warn("storage", "Cannot read plugin storage. Check ownership and permissions.", "ls -ld " + shellQuote(safe(paths.root)));
  }
  return { checks, async probe() { for (const run of probes) await run(); } };
}

export function pluginCheck(): CheckResult {
  const { checks } = diagnosePlugins();
  const problems = checks.filter(c => c.status === "warn");
  const problem = problems.length > 0;
  return { id: "plugins", title: "Plugins", status: problem ? "warn" : "pass",
    detail: problem ? problems.length + " plugin problem(s). Run staple plugins doctor."
      : checks.length ? checks.filter(c => c.id === "plugin").length + " plugin(s) verified." : "No installed plugins.",
    data: { checks }, fix: problem ? { id: "plugins", description: "Review plugin repairs.", command: "staple plugins doctor" } : null };
}
