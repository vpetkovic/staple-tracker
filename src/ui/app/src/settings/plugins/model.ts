import type { SettingCategoryView } from "@/lib/settings";
import type { PluginStatus } from "../../../../plugin-settings-types";

export const PLUGINS_CATEGORY: SettingCategoryView = {
  id: "plugins", label: "Plugins", scope: "global", editor: "fields", order: 83,
  description: "See what each plugin does, where it’s on and what it can access.",
};

const priority: PluginStatus[] = ["damaged", "not compatible", "changed since approval", "paused after failures", "needs setup", "limited access", "on"];

export function overallStatus(states: PluginStatus[]): PluginStatus {
  return priority.find(state => states.includes(state)) ?? "off";
}

const ACCESS: Record<string, string> = {
  "task.read": "Read a task", "task.list": "List tasks", "document.read": "Read documents",
  "comment.add": "Add comments", "document.put": "Write its own documents",
  "state.get": "Read its saved data", "state.put": "Save its own data",
};

/** What an access name lets a plugin do. A name this page does not know stays as it is. */
export function accessLabel(name: string) {
  return ACCESS[name] ?? name;
}

export function accessCommand(id: string, ws: string, name: string, allowed: boolean) {
  return `staple plugins grants ${id} --ws ${ws} --${allowed ? "revoke" : "grant"} ${name}`;
}

export function installationCommands(id: string, canUpdate: boolean, canRestore: boolean) {
  const commands: [string, string][] = [["Check", "staple plugins doctor " + id]];
  if (canUpdate) commands.push(["Update", "staple plugins update " + id]);
  if (canRestore) commands.push(["Restore previous version", "staple plugins rollback " + id]);
  commands.push(["Remove", "staple plugins remove " + id]);
  return commands;
}
