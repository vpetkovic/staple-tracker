import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";
import { pluginEnvironment } from "./environment.js";
import { PLUGIN_LIMITS as limits } from "./limits.js";
import type { PluginPool } from "./pool.js";
import { workspaceSession } from "./session.js";

export { activationStatus, disablePlugin } from "./activation.js";
export { inspectPlugin, listPlugins } from "./inventory.js";

interface CommandOptions {
  caller?: string;
  signal?: AbortSignal;
  access?: "read" | "write";
}

export async function runPluginCommand(pool: PluginPool, store: WorkspaceStore, pluginId: string, command: string,
  input: unknown, options: CommandOptions) {
  const session = workspaceSession(pluginId, store);
  const declared = session.manifest.contributes.commands?.find(c => c.name === command);
  if (declared && options.access && declared.access !== options.access)
    throw new StapleError("forbidden", "Use run_plugin_" + declared.access + "_command for this command. Check list_plugins.");
  const { secrets } = pluginEnvironment(pluginId, session.envNames ?? []);
  const { output } = await session.runCommand(pool, command, input, options);
  // A plugin can echo an approved variable in a JSON key as well as a value.
  const json = JSON.stringify(output, (key, value: unknown) => {
    if (secrets.some(s => key.includes(s) || (typeof value === "string" && value.includes(s))))
      throw new StapleError("forbidden", "Plugin " + pluginId + " returned a configured credential. Check its source.");
    return value;
  });
  if (Buffer.byteLength(json) > limits.body)
    throw new StapleError("payload_too_large", "Plugin " + pluginId + " returned over 256 KiB. Request a smaller result.");
  return { pluginId, command, output };
}
