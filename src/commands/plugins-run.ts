import { readInputFile } from "../core/input-file.js";
import { PLUGIN_LIMITS } from "../core/plugins/limits.js";
import { parsePluginJson } from "../core/plugins/manifest.js";
import { runPluginCommand } from "../core/plugins/operations.js";
import { PluginPool } from "../core/plugins/pool.js";
import { StapleError } from "../core/types.js";
import { resolveWorkspace } from "../core/workspace.js";

const usage = "Use staple plugins run <id> <command> [json | --input <file> | -] --ws <slug> [--json].";

function readInput(arg?: string, file?: string) {
  const maxBytes = PLUGIN_LIMITS.messageBytes;
  const bytes = file !== undefined || arg === "-" ? readInputFile(file ?? "-", "--input", { maxBytes })
    : Buffer.from(arg ?? "{}");
  if (bytes.length > maxBytes) throw new StapleError("payload_too_large", "Supply at most 1 MiB of JSON input.");
  try { return parsePluginJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new StapleError("validation", "Supply a UTF-8 JSON object with unique keys. " + usage); }
}

// JSON already escapes C0 characters. Escape the remaining controls and line
// separators too, including in keys, while keeping the JSON round-trippable.
function printable(value: unknown) {
  return JSON.stringify(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, c =>
    c.split("").map(unit => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0")).join(""));
}

export async function runPluginAction(positionals: string[], values: {
  db?: string; ws?: string; input?: string[]; json?: boolean;
}) {
  const [, pluginId, command, arg] = positionals;
  const { ws, db, json, input, ...unexpected } = values;
  if (!ws || !pluginId || !command || positionals.length > 4 || Object.keys(unexpected).length ||
    (input && (arg !== undefined || input.length !== 1))) throw new StapleError("validation", usage);
  const { store } = resolveWorkspace({ ws, db });
  const pool = new PluginPool();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once("SIGINT", cancel);
  try {
    if (store.slug !== ws) throw new StapleError("validation", "The workspace does not match --ws. Check the workspace slug.");
    const result = await runPluginCommand(pool, store, pluginId, command, readInput(arg, input?.[0]), {
      caller: process.env.STAPLE_AGENT ?? process.env.USER ?? "user", signal: controller.signal,
    });
    console.log(json ? printable(result) : "Plugin " + pluginId + " (" + command + "): " + printable(result.output));
  } finally {
    process.off("SIGINT", cancel);
    await pool.dispose();
    store.db.close();
  }
}
