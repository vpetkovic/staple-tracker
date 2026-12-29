import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod/v4";
import { writeFileAtomic } from "../../config/atomic.js";
import { stapleHome } from "../../config/home.js";
import { StapleError } from "../types.js";
import { fieldKeySchema, hostSchema, labelSchema, validateConfig, type ConfigField, type ConfigValues } from "./config-schema.js";
import { pluginIdSchema, providerIdSchema } from "./ids.js";
import { PLUGIN_LIMITS as limits } from "./limits.js";
import { pluginPaths } from "./paths.js";
import { withLocalLockSync } from "./snapshot.js";
import { parsePluginJson } from "./manifest.js";

const id = z.string().min(1).max(limits.id).refine(value => value.trim() === value);
const connection = z.strictObject({
  id: z.string(),
  format: z.literal(1), pluginId: pluginIdSchema, providerId: providerIdSchema,
  host: hostSchema.transform(value => new URL("https://" + value).host), scopeId: id,
  label: labelSchema.optional(), account: id.optional(),
  config: z.record(fieldKeySchema, z.union([z.string().max(limits.text), z.number(), z.boolean()]))
    .refine(values => Object.keys(values).length <= limits.fields),
}).refine(c => c.providerId.startsWith(c.pluginId + "/") && c.id === connectionId(c));

// The dot is outside every built-in connection id alphabet. A repeat save, even
// in another process, replaces the same file without a read-then-allocate race.
function connectionId(c: { providerId: string; host: string; scopeId: string; config: ConfigValues }): string {
  const config = Object.keys(c.config).sort().map(key => [key, c.config[key]]);
  const identity = JSON.stringify([c.providerId, c.host, c.scopeId, config]);
  return "plugin." + createHash("sha256").update(identity).digest("hex");
}

export type PluginProviderConnection = z.infer<typeof connection>;
type ConnectionInput = Omit<PluginProviderConnection, "id" | "format" | "config"> & {
  id?: string; format?: 1; config: unknown;
};

export class PluginProviderConnections {
  readonly directory: string;
  constructor(private readonly home = stapleHome()) {
    this.directory = join(home, "plugins", "connections");
  }

  list() {
    const connections: PluginProviderConnection[] = [];
    const problems: { file: string; message: string }[] = [];
    let files: string[];
    try {
      // A redirected directory could put even a valid plugin file in the built-in store.
      for (const dir of [dirname(this.directory), this.directory]) {
        if (!lstatSync(dir).isDirectory()) throw new Error();
      }
      files = readdirSync(this.directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        problems.push({ file: "connections", message: "Check the plugin connections directory and its permissions." });
      return { connections, problems };
    }
    for (const file of files.sort()) {
      if (!file.endsWith(".json")) continue;
      try {
        const path = join(this.directory, file);
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.size > limits.messageBytes) throw new Error();
        const held = connection.parse(parsePluginJson(readFileSync(path, "utf8")));
        if (file !== held.id + ".json") throw new Error();
        connections.push(held);
      } catch {
        problems.push({ file, message: "Cannot read this plugin connection. Check the file or update Staple." });
      }
    }
    return { connections, problems };
  }

  resolve(id: string): PluginProviderConnection | null {
    return this.list().connections.find(c => c.id === id) ?? null;
  }

  save(input: ConnectionInput, fields: readonly ConfigField[]): PluginProviderConnection {
    let saved: PluginProviderConnection;
    try {
      const config = validateConfig(fields, input.config);
      const host = new URL("https://" + hostSchema.parse(input.host)).host;
      saved = connection.parse({ format: 1, ...input, config, host, id: input.id ?? connectionId({ ...input, config, host }) });
    } catch {
      throw new StapleError("validation", "Check the plugin connection settings. Supply a credential environment variable name only.");
    }
    return withLocalLockSync(pluginPaths(this.home), saved.pluginId, () => {
      const file = saved.id + ".json";
      if (this.list().problems.some(p => p.file === "connections" || p.file === file))
        throw new StapleError("validation", "Repair the unreadable plugin connection or update Staple before saving it.");
      const data = JSON.stringify(saved) + "\n";
      if (Buffer.byteLength(data) > limits.messageBytes)
        throw new StapleError("validation", "Reduce the size of the plugin connection settings.");
      writeFileAtomic(join(this.directory, file), data, { mode: 0o600, dirMode: 0o700 });
      return saved;
    });
  }

  remove(id: string): void {
    const held = this.resolve(id);
    if (!held) throw new StapleError("not_found", "Plugin connection was not found on this machine.");
    withLocalLockSync(pluginPaths(this.home), held.pluginId, () => {
      if (!this.resolve(id)) throw new StapleError("not_found", "Plugin connection was not found on this machine.");
      unlinkSync(join(this.directory, held.id + ".json"));
    });
  }
}
