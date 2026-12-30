import { satisfies } from "semver";
import { z } from "zod/v4";
import { StapleError } from "../types.js";
import type { ContainerKind } from "../integrations/contracts.js";
import { HOST_METHODS, PROTOCOL_MAJOR, PROTOCOL_MINOR, PROTOCOL_VERSION, protocolVersionSchema } from "./compatibility.js";
import { configSchema, descriptionSchema, fieldKeySchema, hostSchema, httpsUrlSchema, labelSchema } from "./config-schema.js";
import { publicEventNames } from "./events.js";
import { contributionNameSchema, pluginIdSchema } from "./ids.js";
import { PLUGIN_LIMITS as limits } from "./limits.js";

const version = z.string().max(limits.label).regex(/^\d+\.\d+\.\d+[-+.0-9A-Za-z]*$/)
  .refine(v => v.length <= limits.label && satisfies(v, "=" + v), "Use a semantic version such as 1.0.0.");
const api = z.strictObject({ min: protocolVersionSchema, max: protocolVersionSchema.optional() }).refine(({ min, max }) => {
  if (!max) return true;
  const [major, minor] = min.split(".");
  const [last, end] = max.split(".");
  return major === last && Number(minor) <= Number(end);
}, "Use an ordered API range within one major.");

function distinct<T extends z.ZodType>(item: T, max: number) {
  return z.array(item).min(1).max(max).refine(a => new Set(a).size === a.length, "Remove duplicate values.");
}

function named<T extends z.ZodType<{ name: string }>>(item: T, max: number, min = 0) {
  return z.array(item).min(min).max(max).superRefine((items, ctx) => {
    const seen = new Set<string>();
    items.forEach(({ name }, i) => {
      if (seen.has(name)) ctx.addIssue({ code: "custom", path: [i, "name"], message: "Choose a unique name." });
      seen.add(name);
    });
  });
}

const path = z.string().min(1).max(limits.path).refine(value =>
  !/^[-/]|[\\:\x00-\x1f<>|"?*]/.test(value) && value.split("/").every(part => part && !/[. ]$/.test(part)
    && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part)),
"Use a relative path with forward slashes and no dot segments.");
const entrypoint = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("node"), path }),
  z.strictObject({ type: z.literal("command"), command: z.string().min(1).max(limits.path)
    .refine(v => v.trim() === v && !/[\0\r\n]|\.(cmd|bat)$/i.test(v), "Use an executable name or path."),
    args: z.array(z.string().max(limits.text).regex(/^[^\0]*$/)).max(limits.args) }),
]);

const name = contributionNameSchema;
const command = z.strictObject({
  name, title: labelSchema, description: descriptionSchema, access: z.enum(["read", "write"]), input: configSchema,
});
const subscription = z.strictObject({
  name, description: descriptionSchema, events: distinct(z.enum(publicEventNames), publicEventNames.length),
});
export const containerKindSchema = z.enum(["repository", "team", "project", "space", "list", "board"] as const satisfies readonly ContainerKind[]);
const provider = z.strictObject({
  name, label: labelSchema, itemLabel: labelSchema, containerKind: containerKindSchema,
  containerLabel: z.strictObject({ singular: labelSchema, plural: labelSchema }),
  host: z.union([z.strictObject({ value: hostSchema }), z.strictObject({ field: fieldKeySchema })]),
  config: configSchema, supports: z.strictObject({ search: z.boolean(), resolve: z.boolean() }),
}).superRefine(({ host, config }, ctx) => {
  if ("field" in host && !config.some(f => f.key === host.field && f.type === "string" && f.format === "host" && (f.required || f.default)))
    ctx.addIssue({ code: "custom", path: ["host", "field"], message: "Reference a host string field with a required value or default." });
});
const platforms = z.enum(["linux", "darwin", "win32"]);
export const manifestSchema = z.strictObject({
  manifestVersion: z.literal(1), id: pluginIdSchema, version, name: labelSchema,
  description: descriptionSchema, license: labelSchema, homepage: httpsUrlSchema.optional(), api,
  platforms: distinct(platforms, platforms.options.length).optional(),
  runtime: z.strictObject({ type: z.literal("node"), minVersion: version }), entrypoint,
  config: configSchema.optional(),
  capabilities: named(z.strictObject({ name: z.enum(HOST_METHODS), reason: descriptionSchema }), HOST_METHODS.length),
  contributes: z.strictObject({
    commands: named(command, limits.contributionsPerType, 1).optional(),
    events: named(subscription, limits.contributionsPerType, 1).optional(),
    providers: named(provider, limits.contributionsPerType, 1).optional(),
  }).refine(group => Object.keys(group).length > 0, "Declare at least one contribution."),
});
export type PluginManifest = z.infer<typeof manifestSchema>;
export type ProviderContribution = z.infer<typeof provider>;
export type CommandContribution = z.infer<typeof command>;
export type EventSubscription = z.infer<typeof subscription>;

export interface ManifestProblem { path: string; code: string; message: string }

function invalid(problems: ManifestProblem[]): never {
  throw new StapleError("validation", "Fix staple-plugin.json. " + problems[0]!.message, { problems });
}

// JSON.parse silently accepts duplicate members. Scan only valid JSON and decode
// member names so escapes cannot disguise a duplicate or prototype key.
export function parsePluginJson(text: string): unknown {
  const data: unknown = JSON.parse(text);
  const stack: Set<string>[] = [];
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}\[\]]/g)) {
    const t = token[0];
    if (t === "{" || t === "[") {
      if (stack.length >= limits.jsonDepth) throw new Error("Too many nested values.");
      stack.push(new Set());
    } else if (t === "}" || t === "]") stack.pop();
    else if (t.endsWith(":")) {
      const key = JSON.parse(t.slice(0, -1)) as string;
      const keys = stack.at(-1)!;
      if (key === "__proto__" || keys.has(key)) throw new Error("Unsafe or duplicate member.");
      keys.add(key);
    }
  }
  return data;
}

/** A manifest written for a later contract fails on what it added. Say that first, not only which key. */
function newerContract(data: unknown): ManifestProblem[] {
  const { manifestVersion, api } = (data ?? {}) as { manifestVersion?: unknown; api?: { min?: unknown } };
  if (typeof manifestVersion === "number" && manifestVersion > 1)
    return [{ path: "$.manifestVersion", code: "newer_manifest", message: "This plugin uses manifest version " + manifestVersion
      + " and this Staple reads version 1. Update Staple, or choose an earlier version of the plugin." }];
  const min = protocolVersionSchema.safeParse(api?.min);
  if (!min.success) return [];
  const [major, minor] = min.data.split(".").map(Number);
  return major! > PROTOCOL_MAJOR || (major === PROTOCOL_MAJOR && minor! > PROTOCOL_MINOR)
    ? [{ path: "$.api.min", code: "newer_api", message: "This plugin needs plugin API " + min.data + " and this Staple supports up to "
      + PROTOCOL_VERSION + ". Update Staple, or choose an earlier version of the plugin." }] : [];
}

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

export function parseManifest(input: Uint8Array | string, options: { source: "github" | "local" }): PluginManifest {
  const bytes = typeof input === "string" ? Buffer.byteLength(input) : input.byteLength;
  if (bytes > limits.manifestBytes)
    invalid([{ path: "$", code: "too_large", message: "Keep the manifest within " + limits.manifestBytes / 1024 + " KiB." }]);
  let data: unknown;
  try {
    data = parsePluginJson(typeof input === "string" ? input : new TextDecoder("utf-8", { fatal: true }).decode(input));
  } catch {
    invalid([{ path: "$", code: "invalid_json", message: "Use UTF-8 JSON with unique keys and no __proto__ members." }]);
  }
  const result = manifestSchema.safeParse(data);
  const problems: ManifestProblem[] = [];
  if (!result.success) {
    problems.push(...newerContract(data));
    for (const issue of result.error.issues) {
      const path = ["$", ...issue.path].join(".");
      if (issue.code === "unrecognized_keys") {
        for (const key of issue.keys) problems.push({ path: path + "." + key, code: "unknown_key", message: "Remove the unknown key " + key + "." });
      } else {
        const value = issue.path.reduce<unknown>((v, k) => (v as Record<PropertyKey, unknown>)?.[k], data);
        const unknownName = issue.code === "invalid_value" && typeof value === "string" &&
          (issue.path[0] === "capabilities" || issue.path.includes("events"));
        problems.push({ path, code: issue.code, message: unknownName ? "Unsupported name " + value + "." : issue.message });
      }
    }
  }
  if (options.source !== "local" && (data as { entrypoint?: { type?: string } } | null)?.entrypoint?.type === "command")
    problems.push({ path: "$.entrypoint", code: "local_only", message: "Use a Node entrypoint for a GitHub source." });
  if (!result.success || problems.length) return invalid(problems);
  return freeze(result.data);
}
