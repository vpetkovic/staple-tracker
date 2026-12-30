import { StringDecoder } from "node:string_decoder";
import { StapleError } from "../types.js";
import { envVarSchema } from "./config-schema.js";
import { PLUGIN_LIMITS } from "./limits.js";

// Deliberately omit proxies (URLs can contain passwords), custom trust stores,
// loader options and agent sockets. Nothing is inherited by spreading process.env.
const essentials = /^(?:PATH|HOME|LANG|LANGUAGE|LC_[A-Z_]+|TZ|TMPDIR|TMP|TEMP|SYSTEMROOT|WINDIR|USERPROFILE|PATHEXT|COMSPEC)$/i;
const reserved = /^(?:(?:GH|GITHUB)(?:_ENTERPRISE)?_TOKEN|PYTHONDONTWRITEBYTECODE|SSH_AUTH_SOCK|SSH_AGENT_PID|.*AGENT_TOKEN)$/i;

export function pluginEnvironment(id: string, names: readonly string[], source = process.env) {
  const env: NodeJS.ProcessEnv = Object.create(null);
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && essentials.test(name)) env[name] = value;
  }
  env.PYTHONDONTWRITEBYTECODE = "1";
  const secrets: string[] = [];
  if (names.length > PLUGIN_LIMITS.fields) throw new StapleError("validation", "Plugin " + id + ": configure fewer variables.");
  for (const name of new Set(names)) {
    if (!envVarSchema.safeParse(name).success || reserved.test(name))
      throw new StapleError("validation", "Plugin " + id + ": choose a dedicated credential variable.");
    const value = source[name];
    if (!value || typeof value !== "string")
      throw new StapleError("auth", "Plugin " + id + ": set " + name + " before running this plugin.");
    env[name] = value;
    secrets.push(value);
  }
  return { env, secrets };
}

/** Delay only the suffix that could still start a match in the next chunk. */
export function redactStream(secrets: readonly string[]) {
  const values = [...new Set(secrets)].filter(Boolean).sort((a, b) => b.length - a.length);
  const decoder = new StringDecoder();
  let tail = "";
  return (chunk?: Buffer): string => {
    const text = tail + (chunk ? decoder.write(chunk) : decoder.end());
    if (!values.length) return text;
    const end = chunk ? Math.max(0, text.length - values[0]!.length + 1) : text.length;
    // Cache each next match. A repeated one-character value must not cause
    // a full scan of the remaining chunk for every other credential.
    const next = values.map(value => text.indexOf(value));
    let at = 0;
    let result = "";
    while (at < end) {
      let start = end;
      let length = 0;
      for (let i = 0; i < values.length; i++) {
        if (next[i] === -1) continue;
        if (next[i]! < at) next[i] = text.indexOf(values[i]!, at);
        const index = next[i]!;
        if (index !== -1 && index < start) { start = index; length = values[i]!.length; }
      }
      result += text.slice(at, start);
      if (length) result += "[redacted]";
      at = start + length;
    }
    tail = text.slice(at);
    return result;
  };
}
