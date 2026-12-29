import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { confirm, isInteractive } from "../onboarding/prompts.js";
import { changeActivation, type Activation } from "../core/plugins/activation.js";
import type { ConfigValues } from "../core/plugins/config-schema.js";
import { parsePluginJson } from "../core/plugins/manifest.js";
import type { WorkspaceStore } from "../core/store.js";
import { StapleError } from "../core/types.js";
import { installPlugin, removePlugin } from "../core/plugins/install.js";
import type { InstalledPlugin, PluginInfo } from "../core/plugins/inventory.js";
import { activationStatus, disablePlugin, inspectPlugin, listPlugins } from "../core/plugins/operations.js";
import { runPluginAction } from "./plugins-run.js";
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
const usage = "Choose a plugin action and its options. See staple plugins --help.";

function ask(preview: string, question: string, action: string, options: { json?: boolean; yes?: boolean }) {
  if (options.yes) return true;
  if (!options.json) console.error(preview);
  if (options.json || !isInteractive() || !process.stderr.isTTY)
    throw new StapleError("validation", "Review the preview, then repeat with --yes to " + action + " this plugin.",
      options.json ? { preview } : undefined);
  return confirm(question, { default: false });
}

function configInput(file: string | undefined): ConfigValues | undefined {
  if (file === undefined) return;
  try {
    const data = readFileSync(file === "-" ? 0 : file);
    if (data.length <= PLUGIN_LIMITS.messageBytes) {
      const values = parsePluginJson(data.toString("utf8"));
      if (values && typeof values === "object" && !Array.isArray(values)) return values as ConfigValues;
    }
  } catch { /* Never echo a config file or parse error. */ }
  throw new StapleError("validation", "Provide a JSON object up to 1 MiB with --config <file|->.");
}

function settings(record: Activation) {
  const config = Object.entries(record.config).map(([key, value]) => "  " + show(key) + " = " + json(value));
  const grants = record.scope === "workspace" ? record.grants : [];
  return ["Granted access: " + (grants.join(", ") || "none"), ...config];
}

export async function runPluginsCommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    db: { type: "string" }, ws: { type: "string" }, json: { type: "boolean" },
    yes: { type: "boolean" }, "purge-state": { type: "boolean" },
    grant: { type: "string", multiple: true }, revoke: { type: "string", multiple: true },
    "grant-requested": { type: "boolean" }, "no-grants": { type: "boolean" },
    input: { type: "string", multiple: true },
    set: { type: "string", multiple: true }, config: { type: "string" },
  } });
  const [action, target] = positionals;
  const purgeState = values["purge-state"];
  const grantRequested = values["grant-requested"];
  const noGrants = values["no-grants"];
  const policy = grantRequested || noGrants || values.grant || values.revoke;
  const configure = values.config !== undefined || values.set;
  if (action === "run") return runPluginAction(positionals, values);
  if (values.input || !action || positionals.length !== (action === "list" ? 1 : 2) || (purgeState && action !== "remove") ||
    (policy && action !== "enable" && action !== "grants") || (configure && action !== "configure" && action !== "enable") ||
    (values.yes && !["add", "enable", "configure", "grants", "remove"].includes(action)) || values.ws === "")
    throw new StapleError("validation", usage);
  let store: WorkspaceStore | undefined;
  try {
    if (action === "list") {
      const plugins = listPlugins();
      console.log(values.json ? json(plugins) : plugins.map(summary).join("\n") || "No plugins installed.");
      return;
    }
    if (!target) throw new StapleError("validation", usage);
    if (action === "add" || action === "remove") {
      const remains = purgeState ? "Cached links and connections stay. Local state, cursors and snapshots are deleted."
        : "Cached links, local state and connections stay.";
      const result = action === "add" ? await installPlugin(target, { confirm: plugin =>
        ask([details(plugin), trust, "Nothing runs until enabled."].join("\n"), "Install this plugin?", action, values) })
        : await removePlugin(target, { purgeState, confirm: plugin =>
          ask("Remove " + summary(plugin) + " from this computer.\n" + remains + "\n" + trust, "Remove this plugin?", action, values) });
      if (values.json) { console.log(json(result)); return; }
      const label = "problem" in result.plugin ? show(result.plugin.id) : summary(result.plugin);
      switch (result.status) {
        case "declined": console.log("No changes made."); break;
        case "unchanged": console.log(label + " is already installed."); break;
        case "installed": console.log("Installed " + label + ". Nothing runs until enabled."); break;
        case "removed": console.log("Removed " + label + ". " + remains); break;
      }
      return;
    }
    if (values.ws) {
      const { resolveWorkspace } = await import("../core/workspace.js");
      store = resolveWorkspace({ ws: values.ws, db: values.db }).store;
      if (store.slug !== values.ws) throw new StapleError("validation", "The workspace does not match --ws. Check the workspace slug.");
    }
    const where = store ? "in workspace " + show(store.slug) : "on this computer";
    if (action === "info" || (action === "grants" && !policy)) {
      const plugin = inspectPlugin(target);
      if ("problem" in plugin) {
        console.log(values.json ? json(plugin) : summary(plugin));
        process.exitCode = 2;
        return;
      }
      const { activation: record, ...status } = activationStatus(target, store);
      const grants = record?.scope === "workspace" ? record.grants : [];
      if (action === "grants") {
        console.log(values.json ? json({ id: target, grants }) : "Granted access: " + (grants.join(", ") || "none"));
        return;
      }
      const activation = { ...status, config: record?.config, grants };
      const lines = [details(plugin), "Activation " + where + ": " + status.state];
      if (record) lines.push(...settings(record));
      else lines.push("Run " + show(status.command) + ".");
      console.log(values.json ? json({ ...plugin, activation }) : lines.join("\n"));
      return;
    }
    if (action === "disable") {
      await disablePlugin(target, store);
      console.log(values.json ? json({ id: target, status: "disabled" }) : "Disabled " + show(target) + " " + where + ".");
      return;
    }
    if (action !== "enable" && action !== "configure" && action !== "grants") throw new StapleError("validation", usage);
    if (action === "configure" && !configure) throw new StapleError("validation", "Supply --set key=value or --config <file|->.");
    const changed = await changeActivation(target, {
      store, action, grantRequested, noGrants, grant: values.grant, revoke: values.revoke,
      config: configInput(values.config), set: values.set,
      confirm: ({ plugin, record }) => {
        if (action === "enable" && store && plugin.manifest.capabilities.length && values.yes && !policy)
          throw new StapleError("validation", "Run staple plugins enable " + target + " --ws " + store.slug +
            " --yes with --grant <name> for each grant, --grant-requested or --no-grants.");
        const title = action === "enable" ? "Enable" : action === "grants" ? "Change grants for" : "Configure";
        const preview = [details(plugin), title + " " + show(target) + " " + where + ".", ...settings(record), trust];
        return ask(preview.join("\n"), title + " this plugin?", action === "grants" ? "change grants for" : action, values);
      },
    });
    const status = !changed ? "declined" : action === "enable" ? "enabled" : action === "grants" ? "grants updated" : "configured";
    const verb = action === "enable" ? "Enabled" : action === "grants" ? "Updated grants for" : "Configured";
    console.log(values.json ? json({ id: target, status }) : changed ? verb + " " + show(target) + " " + where + "." : "No changes made.");
  } catch (e) {
    if (e instanceof StapleError) {
      const preview = e.detail?.preview;
      throw new StapleError(e.code, show(e.message), typeof preview === "string" ? { preview } : undefined);
    }
    throw new StapleError("unavailable", "Cannot access plugin files. Check the source and permissions in your Staple home.");
  } finally { store?.db.close(); }
}

export { PluginPool } from "../core/plugins/pool.js";
