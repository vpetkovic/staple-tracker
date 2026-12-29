import { parseArgs } from "node:util";
import { confirm, isInteractive } from "../onboarding/prompts.js";
import { StapleError } from "../core/types.js";
import { installPlugin, removePlugin } from "../core/plugins/install.js";
import { inspectPlugin, listPlugins, type InstalledPlugin, type PluginInfo } from "../core/plugins/inventory.js";
import { PLUGIN_LIMITS } from "../core/plugins/limits.js";

/** Every string from a package, source or record crosses this boundary before display. */
export function displayPluginText(value: string): string {
  const escaped = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, c => {
    const point = c.codePointAt(0)!;
    return "\\u" + (point > 0xffff ? "{" + point.toString(16) + "}" : point.toString(16).padStart(4, "0"));
  });
  return escaped.length <= PLUGIN_LIMITS.description ? escaped : escaped.slice(0, PLUGIN_LIMITS.description - 1).replace(/[\ud800-\udbff]$/, "") + "…";
}
const show = displayPluginText;
const json = (data: unknown) => JSON.stringify(data, (_, value) => typeof value === "string" ? show(value) : value);

function summary(plugin: PluginInfo): string {
  if ("problem" in plugin) return show(plugin.id) + "  " + show(plugin.problem);
  return show(plugin.id) + " " + show(plugin.manifest.version) + " (" + show(plugin.manifest.name) + ")";
}

function details(plugin: InstalledPlugin): string {
  const { manifest, active: { source, digest } } = plugin;
  const lines = [summary(plugin)];
  if (source.kind === "local") lines.push("Source: " + show(source.path));
  else {
    lines.push("Source: " + show("github:" + source.owner + "/" + source.repo + "@" + source.ref), "Commit: " + show(source.commit));
    if (source.releaseId) lines.push("Release: " + source.releaseId + (source.assetId ? ", asset " + source.assetId : " (commit archive)"));
    lines.push("Archive SHA-256: " + show(source.archiveSha256));
  }
  const entry = manifest.entrypoint;
  lines.push("Content SHA-256: " + show(digest),
    "Runs: " + (entry.type === "node" ? "node " + show(entry.path) : [entry.command, ...entry.args].map(json).join(" ")));
  const { commands, events, providers } = manifest.contributes;
  for (const command of commands ?? []) lines.push("Command: " + show(command.name) + " (" + show(command.access) + ")");
  for (const subscription of events ?? []) lines.push("Events: " + show(subscription.name) + " (" + subscription.events.map(show).join(", ") + ")");
  for (const provider of providers ?? []) lines.push("Provider: " + show(provider.name) + " (read only)");
  for (const field of [...manifest.config ?? [], ...providers?.flatMap(p => p.config) ?? []]) {
    lines.push("Config: " + show(field.key) + " (" + show(field.type) + ")" + (field.default === undefined ? "" : " = " + json(field.default)));
  }
  if (!manifest.capabilities.length) lines.push("Requests no host access.");
  for (const capability of manifest.capabilities) lines.push("Requests " + show(capability.name) + ": " + show(capability.reason));
  return lines.join("\n");
}

const trust = "A plugin is a program that runs as you, with your access to files and network. Staple limits what it can ask Staple for. It does not sandbox it.";
const usage = "Run staple plugins add <source>, list, info <id> or remove <id>. See staple plugins --help.";

export async function runPluginsCommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    db: { type: "string" }, ws: { type: "string" }, json: { type: "boolean" },
    yes: { type: "boolean" }, "purge-state": { type: "boolean" },
  } });
  const [action, target] = positionals;
  const purgeState = values["purge-state"];
  if (positionals.length !== (action === "list" ? 1 : 2) || (purgeState && action !== "remove") ||
    (values.yes && action !== "add" && action !== "remove")) throw new StapleError("validation", usage);
  const remains = purgeState ? "Cached links and connections stay. Local state, cursors and snapshots are deleted."
    : "Cached links, local state and connections stay.";
  const consent = (plugin: PluginInfo) => {
    if (values.yes) return true;
    const preview = action === "add" && !("problem" in plugin) ? [details(plugin), trust, "Nothing runs until enabled."].join("\n")
      : "Remove " + summary(plugin) + " from this computer.\n" + remains;
    if (!values.json) console.error(preview);
    if (values.json || !isInteractive() || !process.stderr.isTTY) {
      throw new StapleError("validation", "Review the preview, then repeat with --yes to " + action + " this plugin.",
        values.json ? { preview } : undefined);
    }
    return confirm(action === "add" ? "Install this plugin?" : "Remove this plugin?", { default: false });
  };
  try {
    if (action === "list") {
      const plugins = listPlugins();
      console.log(values.json ? json(plugins) : plugins.map(summary).join("\n") || "No plugins installed.");
      return;
    }
    if (!target) throw new StapleError("validation", usage);
    if (action === "info") {
      const plugin = inspectPlugin(target);
      console.log(values.json ? json(plugin) : "problem" in plugin ? summary(plugin) : details(plugin));
      if ("problem" in plugin) process.exitCode = 2;
      return;
    }
    if (action !== "add" && action !== "remove") throw new StapleError("validation", usage);
    const result = action === "add" ? await installPlugin(target, { confirm: consent })
      : await removePlugin(target, { confirm: consent, purgeState });
    if (values.json) { console.log(json(result)); return; }
    const label = "problem" in result.plugin ? show(result.plugin.id) : summary(result.plugin);
    switch (result.status) {
      case "declined": console.log("No changes made."); break;
      case "unchanged": console.log(label + " is already installed."); break;
      case "installed": console.log("Installed " + label + ". Nothing runs until enabled."); break;
      case "removed": console.log("Removed " + label + ". " + remains); break;
    }
  } catch (e) {
    if (e instanceof StapleError) {
      const preview = e.detail?.preview;
      throw new StapleError(e.code, show(e.message), typeof preview === "string" ? { preview } : undefined);
    }
    throw new StapleError("unavailable", "Cannot access plugin files. Check the source and permissions in your Staple home.");
  }
}

export { PluginPool } from "../core/plugins/pool.js";
