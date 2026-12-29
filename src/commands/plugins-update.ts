import { diagnosePlugins } from "../core/plugins/diagnosis.js";
import type { InstalledPlugin } from "../core/plugins/inventory.js";
import type { PluginManifest } from "../core/plugins/manifest.js";
import { rollbackPlugin } from "../core/plugins/rollback.js";
import { updatePlugin, type UpdatePreview } from "../core/plugins/update.js";
import { StapleError } from "../core/types.js";
import { displayPluginText as show, pluginTextLine } from "./plugins.js";

function contributions({ contributes }: PluginManifest) {
  return [
    ...(contributes.commands ?? []).map(c => "command " + c.name + " (" + c.access + ")"),
    ...(contributes.events ?? []).map(e => "subscription " + e.name + " (" + e.events.join(", ") + ")"),
    ...(contributes.providers ?? []).map(p => "provider " + p.name),
  ];
}

function sourceLabel({ active: { source } }: InstalledPlugin) {
  return source.kind === "github" ? "github:" + source.owner + "/" + source.repo + "@" + source.ref : show(source.path);
}

function hashes({ active: { source, digest } }: InstalledPlugin) {
  return [
    ...(source.kind === "github" ? ["  Commit " + source.commit, "  Archive SHA-256 " + source.archiveSha256] : []),
    "  Content SHA-256 " + digest,
  ];
}

function access({ before, next, scopes }: UpdatePreview) {
  const lines: string[] = [];
  const added = next.manifest.capabilities.filter(c => !before.manifest.capabilities.some(p => c.name === p.name));
  for (const c of added) lines.push("Requests " + c.name + " (not granted): " + show(c.reason));
  for (const c of before.manifest.capabilities) {
    if (!next.manifest.capabilities.some(p => c.name === p.name)) lines.push("Drops " + c.name + ".");
  }
  for (const { scope, reason, grants, envNames, pending } of scopes) {
    if (reason) lines.push(scope + " will be off. " + reason);
    else if (grants) {
      lines.push(scope + " keeps access to " + (grants.join(", ") || "no host methods") + ".");
      if (pending?.length) {
        for (const sub of pending) lines.push(sub.name + " stays off for " + sub.events.join(", ") + " in " + scope + ".");
        lines.push("To review and approve it, run", "staple plugins enable " + next.id + " --ws " + scope);
      }
      if (envNames?.length) lines.push("  Environment variables: " + envNames.join(", "));
      for (const c of added) lines.push("To grant only " + c.name + ", run", "staple plugins grants " + next.id + " --ws " + scope + " --grant " + c.name);
    }
  }
  return lines;
}

function changes(preview: UpdatePreview) {
  const { before, next, movedTag, scopes } = preview;
  const lines = [show(next.manifest.name) + " (" + next.id + ") " + before.manifest.version + " -> " + next.manifest.version];
  const prior = contributions(before.manifest), proposed = contributions(next.manifest);
  for (const item of prior) if (!proposed.includes(item)) lines.push("Removes " + item);
  for (const item of proposed) if (!prior.includes(item)) lines.push("Adds " + item);
  function fields(manifest: PluginManifest) {
    return [...(manifest.config ?? []).map(f => ({ ...f, name: f.key })),
      ...(manifest.contributes.providers ?? []).flatMap(p => p.config.map(f => ({ ...f, name: p.name + "." + f.key })))];
  }
  const current = fields(before.manifest);
  for (const field of fields(next.manifest)) {
    const old = current.find(f => f.name === field.name);
    if (old && old.type === field.type && old.default === field.default && old.required === field.required) continue;
    lines.push((old ? "Changes " : "Adds ") + field.name + " (" + field.type + ")" +
      (field.type === "envVar" ? ". Not read until you name a variable for it"
        : field.default === undefined ? field.required ? ", required" : "" : ", default " + show(JSON.stringify(field.default))));
  }
  const from = sourceLabel(before), to = sourceLabel(next);
  lines.push("Source: " + (from === to ? from : from + " -> " + to),
    "Installed", ...hashes(before), "Proposed", ...hashes(next));
  const entry = next.manifest.entrypoint;
  lines.push("Runs: " + (entry.type === "node" ? "node " + show(entry.path) : [entry.command, ...entry.args].map(s => show(JSON.stringify(s))).join(" ")), "");
  for (const cap of next.manifest.capabilities) {
    if (before.manifest.capabilities.some(c => c.name === cap.name)) lines.push("Requests " + cap.name + ": " + show(cap.reason));
  }
  lines.push(...access(preview));
  if (movedTag) lines.push("Warning: the same tag now points to different content. Check the publisher before continuing.");
  const wrapped = lines.map(line => line ? pluginTextLine(line) : "");
  wrapped.push(scopes.some(s => !s.reason)
    ? "After confirmation, Staple runs the new program for a handshake before replacing the installed version."
    : "No enabled scope will run the new program.");
  return wrapped;
}

const snapshot = "The snapshot covers configuration, activation, grants, connections and local state.";
const delivery = "Delivery cursors and failure counts stay current to avoid replaying events or resetting failures.";
const limits = "Rollback cannot undo comments or documents already written, or anything the plugin did outside Staple.";

export async function runPluginLifecycle(action: string, id: string | undefined, options: {
  to?: string; probe?: boolean; json?: boolean; yes?: boolean; trust: string;
  ask(preview: string, question: string): boolean | Promise<boolean>;
}) {
  const { ask, json, trust } = options;
  if (action === "doctor") {
    const report = diagnosePlugins(undefined, id);
    if (options.probe) {
      console.error("Running a handshake with enabled plugin programs.\n\n" + trust);
      await report.probe();
    }
    const { checks } = report;
    if (json) console.log(JSON.stringify({ checks }));
    else {
      if (!checks.length) console.log("No plugins installed.");
      for (const check of checks) {
        console.log(check.status + "  " + show(check.detail));
        if (check.fix) console.log("  " + check.fix.command);
      }
    }
    return;
  }
  if (!id) throw new StapleError("validation", "Choose a plugin. Run staple plugins list.");
  if (action === "rollback") {
    const result = await rollbackPlugin(id, { confirm: ({ version, digest, scopes }) =>
      ask([pluginTextLine("Restore " + id + " " + version + "."), pluginTextLine("Content SHA-256 " + digest),
        ...scopes.map(s => pluginTextLine("Restore " + s.name + " with grants: " + (s.grants.join(", ") || "none"))),
        snapshot, delivery, limits, "", trust].join("\n"), "Restore the previous version and its local data?") });
    if (json) console.log(JSON.stringify({ ...result, snapshot, delivery, limits }));
    else if (result.status === "restored") console.log(["Restored " + id + " " + result.version + ".", snapshot,
      "Newer data saved in " + show(result.saved), delivery, limits].join("\n"));
    else console.log("No changes made.");
    return;
  }
  const result = await updatePlugin(id, { to: options.to, confirm: preview => {
    if (preview.movedTag && options.yes && !json) console.error("Warning: the same tag now points to different content.");
    return ask([...changes(preview), "", trust].join("\n"), "Update this plugin?");
  } });
  if (json) console.log(JSON.stringify(result, (_, v) => typeof v === "string" ? show(v) : v));
  else if (result.status === "updated") console.log(["Updated " + id + " to " + result.preview.next.manifest.version + ".",
    ...access(result.preview).map(line => pluginTextLine(line)), snapshot, delivery, "To restore the previous version, run staple plugins rollback " + id + "."].join("\n"));
  else console.log(result.status === "unchanged" ? id + " is already up to date." : "No changes made.");
}
