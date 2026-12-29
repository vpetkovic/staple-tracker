import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { confirm, isInteractive } from "../onboarding/prompts.js";
import { changeActivation, environmentNames, type Activation, type ActivationPreview } from "../core/plugins/activation.js";
import type { ConfigValues } from "../core/plugins/config-schema.js";
import { parsePluginJson } from "../core/plugins/manifest.js";
import type { WorkspaceStore } from "../core/store.js";
import { shellQuote } from "../core/run-driver.js";
import { StapleError } from "../core/types.js";
import { installPlugin, removePlugin } from "../core/plugins/install.js";
import type { InstalledPlugin, PluginInfo } from "../core/plugins/inventory.js";
import { activationStatus, disablePlugin, inspectPlugin, listPlugins } from "../core/plugins/operations.js";
import { runPluginWatch } from "./plugins-watch.js";
import { runPluginAction } from "./plugins-run.js";
import { PLUGIN_LIMITS } from "../core/plugins/limits.js";

/** Every string from a package, source or record crosses this boundary before display. */
function escapeControls(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, c => {
    const point = c.codePointAt(0)!;
    return "\\u" + (point > 0xffff ? "{" + point.toString(16) + "}" : point.toString(16).padStart(4, "0"));
  });
}

export function displayPluginText(value: string): string {
  const escaped = escapeControls(value);
  return escaped.length <= PLUGIN_LIMITS.description ? escaped : escaped.slice(0, PLUGIN_LIMITS.description - 1).replace(/[\ud800-\udbff]$/, "") + "…";
}
const show = displayPluginText;
const json = (data: unknown) => JSON.stringify(data, (_, value) => typeof value === "string" ? show(value) : value);

/** Wrap the whole composed line, including labels and punctuation. Leave
 * a spare cell to avoid terminal auto-wrap. Count non-ASCII conservatively
 * as two cells, including wide ideographs and emoji. JSON stays unwrapped. */
export function pluginTextLine(text: string, columns = process.stderr.columns || process.stdout.columns || 80): string {
  const limit = Math.max(2, columns - 5);
  const lines: string[] = [];
  const cells = (glyph: string) => glyph <= "~" ? 1 : 2;
  let line = "", width = 0;
  for (const word of escapeControls(text).match(/[^ ]+| +/g) ?? []) {
    const length = Array.from(word).reduce((total, glyph) => total + cells(glyph), 0);
    if (width && width + length > limit && word[0] !== " ") {
      lines.push(line.trimEnd());
      line = "";
      width = 0;
    }
    for (const glyph of word) {
      const size = cells(glyph);
      if (width + size > limit) {
        lines.push(line);
        line = "";
        width = 0;
      }
      line += glyph;
      width += size;
    }
  }
  lines.push(line);
  return "  " + lines.join("\n    ");
}

function summary(plugin: PluginInfo): string {
  if ("problem" in plugin) return show(plugin.id) + "  " + show(plugin.problem);
  return show(plugin.id) + " " + show(plugin.manifest.version) + " (" + show(plugin.manifest.name) + ")";
}

function details(plugin: InstalledPlugin, record?: Activation): string {
  const { manifest, active: { source, digest } } = plugin;
  const { commands, events, providers } = manifest.contributes;
  const machine = record?.scope === "machine" || (!commands && !events);
  const lines = [
    show(manifest.name) + " " + show(manifest.version) + " (" + show(plugin.id) + ")",
    show(manifest.description),
  ];
  if (source.kind === "local") lines.push("Source: " + show(source.path));
  else {
    lines.push("Source: " + show("github:" + source.owner + "/" + source.repo + "@" + source.ref), "Commit: " + show(source.commit));
    if (source.releaseId) lines.push("Release: " + source.releaseId + (source.assetId ? ", asset " + source.assetId : " (commit archive)"));
  }

  lines.push("", "Adds");
  if (!machine) {
    for (const command of commands ?? []) lines.push("  Command " + show(command.name) + " (" + command.access + ")");
    for (const sub of events ?? []) lines.push("  Subscription " + show(sub.name) + ": " + sub.events.map(show).join(", "));
  }
  if (record?.scope !== "workspace") {
    for (const provider of providers ?? []) lines.push("  Provider " + show(provider.name) + " (read only)");
  }
  if (machine) lines.push("Staple gives it no access to your tickets.");
  else if (manifest.capabilities.length) {
    lines.push("", "Requests");
    for (const capability of manifest.capabilities) lines.push("  " + capability.name + ": " + show(capability.reason));
  } else lines.push("Requests no host access.");

  function fields(title: string, list: NonNullable<typeof manifest.config>, config?: ConfigValues) {
    if (!list.length) return;
    lines.push("", title);
    for (const field of list) {
      const value = config?.[field.key] ?? field.default;
      const label = show(field.label) + " (" + field.type + ")";
      lines.push("  " + label + ": " + show(field.key) + (value === undefined ? "" : " = " + json(value)));
    }
  }
  if (!machine) fields("Configuration", manifest.config ?? [], record?.config);
  if (record?.scope !== "workspace") {
    for (const provider of providers ?? []) fields("Connection settings for " + show(provider.name), provider.config);
  }

  lines.push("");
  if (source.kind === "github") lines.push("Archive SHA-256: " + show(source.archiveSha256));
  const entry = manifest.entrypoint;
  lines.push("Content SHA-256: " + show(digest),
    "Runs: " + (entry.type === "node" ? "node " + show(entry.path) : [entry.command, ...entry.args].map(json).join(" ")));
  return lines.map(line => line ? pluginTextLine(line) : "").join("\n");
}

const trust = "A plugin is a program that runs as you, with your access to files and network. Staple limits what it can ask Staple for. It does not sandbox it.";
const usage = "Choose a plugin action and its options. See staple plugins --help.";

// A retry line must preserve the original arguments, including quoted paths.
// Encode terminal controls separately so a pasted line cannot redraw the prompt.
function retryCommand(args: string[], ...flags: string[]) {
  const end = args.indexOf("--");
  const words = [...args];
  words.splice(end < 0 ? words.length : end, 0, ...flags);
  return "staple plugins " + words.map(word => word.split(/([\p{Cc}\p{Cf}\p{Zl}\p{Zp}])/u)
    .map((part, i) => i % 2 ? "$'" + (part.length === 1 ? "\\u" : "\\U") +
      part.codePointAt(0)!.toString(16).padStart(part.length === 1 ? 4 : 8, "0") + "'" : shellQuote(part)).join("")).join(" ");
}

// The command is already escaped. Truncation here could cut a quoted argument in half.
class ConsentRequired extends StapleError {}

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

function access(record: Activation, before: boolean): string {
  if (record.scope !== "workspace") return "";
  return (before ? "Will grant: " : "Granted access: ") + (record.grants.join(", ") || "none");
}

/** What the plugin will find in its environment, by name. */
function credentials({ plugin, record }: ActivationPreview): string[] {
  const names = environmentNames(plugin.manifest.config ?? [], record.config);
  return names.length ? [pluginTextLine("Will read from your environment: " + names.map(show).join(", ")).trimStart()] : [];
}

function changes({ plugin, record, previous }: ActivationPreview, where: string) {
  const lines = [pluginTextLine(show(plugin.id) + " " + where)];
  if (previous?.scope !== "workspace" || record.scope !== "workspace") throw new StapleError("validation", usage);
  for (const [key, value] of Object.entries(record.config)) {
    const prior = previous.config[key];
    if (value !== prior) lines.push(pluginTextLine(show(key) + ": " + (prior === undefined ? "unset" : json(prior)) + " -> " + json(value)));
  }
  const added = record.grants.filter(name => !previous.grants.includes(name));
  for (const name of added) {
    const capability = plugin.manifest.capabilities.find(c => c.name === name)!;
    lines.push(pluginTextLine("Adds " + name + ": " + show(capability.reason)));
  }
  for (const name of previous.grants) if (!record.grants.includes(name)) lines.push("Removes " + name);
  if (lines.length === 1) lines.push("No changes.");
  lines.push(access(record, true));
  if (added.length) lines.push("", trust);
  return lines.join("\n");
}

export async function runPluginsCommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    db: { type: "string" }, ws: { type: "string" }, json: { type: "boolean" },
    to: { type: "string" }, probe: { type: "boolean" },
    yes: { type: "boolean" }, "purge-state": { type: "boolean" },
    grant: { type: "string", multiple: true }, revoke: { type: "string", multiple: true },
    "grant-requested": { type: "boolean" }, "no-grants": { type: "boolean" },
    plugin: { type: "string" }, subscription: { type: "string" }, "replay-from": { type: "string" },
    input: { type: "string", multiple: true },
    set: { type: "string", multiple: true }, config: { type: "string" },
  } });
  const [action, target] = positionals;
  const purgeState = values["purge-state"];
  const grantRequested = values["grant-requested"];
  const noGrants = values["no-grants"];
  const policy = grantRequested || noGrants || values.grant || values.revoke;
  const configure = values.config !== undefined || values.set;
  if (action === "watch" || action === "subscriptions") return runPluginWatch(positionals, values);
  if (values.plugin !== undefined || values.subscription !== undefined || values["replay-from"] !== undefined) throw new StapleError("validation", usage);
  if (action === "run") return runPluginAction(positionals, values);
  const doctor = action === "doctor";
  if ((values.to !== undefined && action !== "update") || (values.probe && !doctor) ||
    values.input || !action || positionals.length !== (action === "list" || (doctor && !target) ? 1 : 2) || (purgeState && action !== "remove") ||
    (policy && action !== "enable" && action !== "grants") || (configure && action !== "configure" && action !== "enable") ||
    (values.yes && !["add", "enable", "configure", "grants", "remove", "update", "rollback"].includes(action)) || values.ws === "")
    throw new StapleError("validation", usage);
  function ask(preview: string, question: string, ...flags: string[]) {
    if (values.yes) return true;
    if (!values.json) console.error(preview);
    if (values.json || !isInteractive() || !process.stderr.isTTY)
      throw new ConsentRequired("validation", "To confirm, run " + retryCommand(args, ...flags, "--yes"),
        values.json ? { preview } : undefined);
    return confirm(question, { default: false });
  }
  let store: WorkspaceStore | undefined;
  try {
    if (action === "update" || action === "rollback" || doctor) {
      if (values.ws) throw new StapleError("validation", "This action applies to the whole installation. Omit --ws.");
      return await (await import("./plugins-update.js")).runPluginLifecycle(action, target, { ...values, ask, trust });
    }
    if (action === "list") {
      const plugins = listPlugins();
      console.log(values.json ? json(plugins) : plugins.map(plugin => pluginTextLine(summary(plugin))).join("\n") || "No plugins installed.");
      return;
    }
    if (!target) throw new StapleError("validation", usage);
    if (action === "add" || action === "remove") {
      const remains = purgeState ? "Cached links and connections stay. Local state, cursors and snapshots are deleted."
        : "Cached links, local state and connections stay.";
      const result = action === "add" ? await installPlugin(target, { confirm: plugin =>
        ask([details(plugin), "", trust, "Nothing runs until enabled."].join("\n"), "Install this plugin?") })
        : await removePlugin(target, { purgeState, confirm: plugin =>
          ask(pluginTextLine("Remove " + summary(plugin) + " from this computer.") + "\n" + remains, "Remove this plugin?") });
      if (values.json) { console.log(json(result)); return; }
      const label = "problem" in result.plugin ? show(result.plugin.id) : summary(result.plugin);
      switch (result.status) {
        case "declined": console.log("No changes made."); break;
        case "unchanged": console.log(pluginTextLine(label + " is already installed.")); break;
        case "installed": console.log(pluginTextLine("Installed " + label + ". Nothing runs until enabled.")); break;
        case "removed": console.log(pluginTextLine("Removed " + label + ". " + remains)); break;
      }
      return;
    }
    if (values.ws) {
      const { resolveWorkspace } = await import("../core/workspace.js");
      store = resolveWorkspace({ ws: values.ws, db: values.db }).store;
      if (store.slug !== values.ws && store.prefix !== values.ws.toUpperCase()) throw new StapleError("validation", "The workspace does not match --ws. Check the workspace slug.");
    }
    const where = store ? "in workspace " + show(store.slug) : "on this computer";
    if (action === "info" || (action === "grants" && !policy)) {
      const plugin = inspectPlugin(target);
      if ("problem" in plugin) {
        console.log(values.json ? json(plugin) : pluginTextLine(summary(plugin)));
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
      const lines = [details(plugin, record), "", "Activation " + where + ": " + status.state];
      if (record?.scope === "workspace") lines.push(access(record, false));
      if (!record) lines.push("Run " + show(status.command) + ".");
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
    // An interactive yes approves exactly the displayed list. A bare --yes never does.
    const proposeRequested = action === "enable" && !!store && !policy && !values.yes;
    let approved: Activation | undefined;
    const changed = await changeActivation(target, {
      store, action, grantRequested: grantRequested || proposeRequested, noGrants, grant: values.grant, revoke: values.revoke,
      config: configInput(values.config), set: values.set,
      confirm: preview => {
        const { plugin, record } = preview;
        approved = record;
        if (action !== "enable")
          return ask(changes(preview, where), action === "grants" ? "Change these grants?" : "Apply this configuration?");
        const requests = record.scope === "workspace" && plugin.manifest.capabilities.length > 0;
        if (requests && values.yes && !policy)
          throw new ConsentRequired("validation", "Choose --grant <name> for each grant, --grant-requested or --no-grants. " +
            "To grant the requested access, run " + retryCommand(args, "--grant-requested"));
        const suggestions = preview.suggested.flatMap(key => ["--set", key + "=" + record.config[key]]);
        if (suggestions.length && values.yes)
          throw new ConsentRequired("validation", "Name each environment variable this plugin may read. " +
            "To accept its suggestion, run " + retryCommand(args, ...suggestions));
        const lines = [details(plugin, record), "", pluginTextLine("Enable " + show(target) + " " + where + ".").trimStart()];
        let question = "Enable this plugin?";
        if (record.scope === "workspace") {
          lines.push(access(record, true), ...credentials(preview));
          if (requests) question = !record.grants.length ? "Enable this plugin without granting access?"
            : values.grant ? "Enable this plugin and grant " + record.grants.join(", ") + "?"
            : "Enable this plugin and grant the access above?";
        }
        lines.push("", trust);
        return ask(lines.join("\n"), question, ...(requests && proposeRequested ? ["--grant-requested"] : []), ...suggestions);
      },
    });
    const status = !changed ? "declined" : action === "enable" ? "enabled" : action === "grants" ? "grants updated" : "configured";
    const verb = action === "enable" ? "Enabled" : action === "grants" ? "Updated grants for" : "Configured";
    const result = [verb + " " + show(target) + " " + where + "."];
    if (approved?.scope === "workspace") result.push(access(approved, false));
    console.log(values.json ? json({ id: target, status }) : changed ? result.join("\n") : "No changes made.");
  } catch (e) {
    if (e instanceof ConsentRequired) throw e;
    if (e instanceof StapleError) {
      const preview = e.detail?.preview;
      throw new StapleError(e.code, show(e.message), typeof preview === "string" ? { preview } : undefined);
    }
    throw new StapleError("unavailable", "Cannot access plugin files. Check the source and permissions in your Staple home.");
  } finally { store?.db.close(); }
}

export { PluginPool } from "../core/plugins/pool.js";
