import { createHash } from "node:crypto";
import { z } from "zod/v4";
import { MAPPING_LIMIT } from "../integrations/mapping-format.js";
import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";
import { hostSchema, httpsUrlSchema, labelSchema } from "./config-schema.js";
import { providerIdSchema } from "./ids.js";
import { PLUGIN_LIMITS as limits } from "./limits.js";
import { containerKindSchema, parsePluginJson } from "./manifest.js";

export const PLUGIN_MAPPING_SETTING = "integrations.pluginMapping";

// This check runs even on a peer that cannot understand any of the entries.
export function pluginMappingProblem(value: string): string | null {
  try { if (Array.isArray(JSON.parse(value))) return null; }
  catch { /* malformed JSON */ }
  return "a JSON list of mapped plugin containers";
}

const id = z.string().min(1).max(limits.id).refine(value => value.trim() === value);
const target = z.strictObject({
  providerId: providerIdSchema, host: hostSchema.transform(value => new URL("https://" + value).host),
  scopeId: id, kind: containerKindSchema, containerId: id, name: z.string().min(1).max(limits.text),
  url: httpsUrlSchema, label: labelSchema.optional(),
}).refine(t => {
  try { return new URL(t.url).host === t.host; } catch { return false; }
});
export type PluginTarget = z.infer<typeof target>;

// The integration command accepts 300 characters. Hash a tuple so even long ids
// containing slashes fit. Every built-in key contains a slash; this one never does.
export function pluginTargetKey(t: Pick<PluginTarget, "providerId" | "host" | "scopeId" | "kind" | "containerId">): string {
  const host = new URL("https://" + t.host).host;
  const identity = JSON.stringify([t.providerId, host, t.scopeId, t.kind, t.containerId]);
  return "plugin:" + createHash("sha256").update(identity).digest("hex");
}

// The registry already checked the list. Split only on its own commas, skipping
// strings and nested values. Re-encoding an unknown entry could round numbers,
// discard duplicate members or change escapes that a later build understands.
function* entries(list: string) {
  let depth = 0;
  let start = 0;
  for (const match of list.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\],]/g)) {
    const token = match[0];
    if (depth === 1 && (token === "," || token === "]")) {
      const raw = list.slice(start, match.index);
      if (raw.trim()) yield raw;
      start = match.index + 1;
    }
    if (token === "[" || token === "{") {
      if (depth === 0) start = match.index + 1;
      depth++;
    } else if (token === "]" || token === "}") depth--;
  }
}

function decode(list: string) {
  const targets: PluginTarget[] = [];
  const problems: { index: number; message: string }[] = [];
  const unknown: { index: number; raw: string }[] = [];
  const seen = new Set<string>();
  let index = 0;
  for (const raw of entries(list)) {
    try {
      const parsed = target.parse(parsePluginJson(raw));
      const key = pluginTargetKey(parsed);
      if (seen.has(key)) {
        problems.push({ index, message: "This plugin container is already mapped." });
      } else if (index >= MAPPING_LIMIT) {
        problems.push({ index, message: `Keep at most ${MAPPING_LIMIT} plugin mappings.` });
        unknown.push({ index, raw });
      } else {
        seen.add(key);
        targets.push(parsed);
      }
    } catch {
      problems.push({ index, message: "Cannot read this plugin mapping. Check the entry or update Staple." });
      unknown.push({ index, raw });
    }
    index++;
  }
  return { targets, problems, unknown };
}

export function readPluginMapping(store: WorkspaceStore) {
  try {
    const { targets, problems } = decode(String(store.getSetting(PLUGIN_MAPPING_SETTING)));
    return { targets, problems };
  } catch (error) {
    // A future setting version must not prevent the other providers from loading.
    if (!(error instanceof StapleError) || error.code !== "validation") throw error;
    return { targets: [], problems: [{ index: null, message: error.message }] };
  }
}

export function writePluginMapping(store: WorkspaceStore, targets: PluginTarget[], actor: string) {
  const { unknown } = decode(String(store.getSetting(PLUGIN_MAPPING_SETTING)));
  const parsed = z.array(target).safeParse(targets);
  if (!parsed.success || new Set(parsed.data.map(pluginTargetKey)).size !== targets.length)
    throw new StapleError("validation", "Choose distinct plugin containers with HTTPS links on their provider host.");
  if (targets.length + unknown.length > MAPPING_LIMIT)
    throw new StapleError("validation", `Keep at most ${MAPPING_LIMIT} mapped plugin containers, including unreadable entries.`);
  const values = parsed.data.map(t => JSON.stringify(t));
  for (const { index, raw } of unknown) values.splice(index, 0, raw);
  store.setSetting(PLUGIN_MAPPING_SETTING, "[" + values.join(",") + "]", actor);
}
