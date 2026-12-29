import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod/v4";
import { writeFileAtomic } from "../../config/atomic.js";
import { waitForFileLock } from "../file-lock.js";
import { StapleError } from "../types.js";
import { pluginIdSchema } from "./ids.js";
import { pluginDirectory } from "./inventory.js";
import { PLUGIN_LIMITS } from "./limits.js";
import { parsePluginJson } from "./manifest.js";
import { pluginPaths } from "./paths.js";
import type { RpcResult } from "./protocol.js";
import { assertWorkspaceKey } from "./workspace-key.js";

const record = z.strictObject({ format: z.literal(1), revision: z.int().positive(), value: z.json() });
function location(id: string, key: string, home?: string) {
  assertWorkspaceKey(key);
  if (!pluginIdSchema.safeParse(id).success) throw new StapleError("validation", "Choose a valid plugin id.");
  const paths = pluginPaths(home);
  const dir = join(paths.state, key);
  return { paths, dir, file: join(dir, id + ".json") };
}

function checkValue(value: unknown) {
  if (Buffer.byteLength(JSON.stringify(value)) > PLUGIN_LIMITS.stateBytes)
    throw new StapleError("payload_too_large", "Keep plugin state within 1 MiB.");
}

export function readPluginState(id: string, key: string, home?: string): RpcResult<"state.get"> {
  const { paths, dir, file } = location(id, key, home);
  const stat = pluginDirectory(paths, dir) && lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { revision: 0, value: null };
  try {
    if (stat.isFile() && stat.size <= PLUGIN_LIMITS.stateBytes + 128) {
      const { revision, value } = record.parse(parsePluginJson(readFileSync(file, "utf8")));
      checkValue(value);
      return { revision, value };
    }
  } catch { /* Never report opaque state content. */ }
  throw new StapleError("validation", "Cannot read local state for " + id + ". Check the plugin state file.");
}

export async function putPluginState(id: string, key: string, baseRevision: number, value: RpcResult<"state.get">["value"],
  home?: string, active: () => boolean = () => true): Promise<RpcResult<"state.put">> {
  const { paths, dir, file } = location(id, key, home);
  checkValue(value);
  pluginDirectory(paths, paths.locks, true);
  const lock = await waitForFileLock(join(paths.locks, "state-" + key + "-" + id + ".lock"));
  try {
    if (!active()) throw new StapleError("forbidden", "Plugin invocation ended. Start a new request.");
    const current = readPluginState(id, key, home);
    if (baseRevision !== current.revision)
      throw new StapleError("revision_conflict", "Plugin state changed. Read it again before writing.");
    const revision = baseRevision + 1;
    const bytes = JSON.stringify({ format: 1, revision, value }) + "\n";
    pluginDirectory(paths, dir, true);
    writeFileAtomic(file, bytes, { mode: 0o600, dirMode: 0o700, validate(temp) {
      record.parse(parsePluginJson(readFileSync(temp, "utf8")));
    } });
    return { revision };
  } finally { lock.release(); }
}
