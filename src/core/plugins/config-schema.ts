// This module is also used by browser forms. Field descriptions contain only JSON data.
import { z } from "zod/v4";
import { PLUGIN_LIMITS as limits } from "./limits.js";

export const fieldKeySchema = z.string().max(limits.fieldKey).regex(/^[A-Za-z][A-Za-z0-9_-]*$/)
  .refine(key => !Object.hasOwn(Object.prototype, key) && key !== "prototype", "Choose a non-reserved field key.");
// These strings are printed in consent prompts. Control, bidirectional and invisible characters
// could redraw or reorder what the person is agreeing to.
// Allow joiners between non-ASCII characters in scripts and emoji, and one emoji selector after its sign. Use explicit
// ranges so JSON Schema consumers can apply the same rule without regexp flags.
const visible = /^(?=.*\S)(?!.*\s\s)(?!.*(?:^|[\u0000-\u007f\u200c\u200d])[\u200c\u200d])(?!.*[\u200c\u200d](?:$|[\u0000-\u007f]))(?!.*\udb40[\udc00-\udfff])(?!.*(?:^|[\u0000-\u007f\u200c\u200d\ufe0f])\ufe0f)[^\u0000-\u001f\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u1680\u17b4\u17b5\u180b-\u180f\u2000-\u200b\u200e\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff0-\ufffb]*$/;
const promptText = "Use visible text on one line with single spaces.";
export const labelSchema = z.string().min(1).max(limits.label).regex(visible, promptText);
export const descriptionSchema = z.string().min(1).max(limits.description).regex(visible, promptText);
export const envVarSchema = z.string().max(limits.envVar).regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
  .refine(name => !/^(?:STAPLE_|NODE_|LD_|DYLD_|PATH$|gh[pousr]_|github_pat_|glpat_|sk_|AKIA|ASIA|[a-z0-9]{32,}$)/i.test(name),
    "Supply a credential environment variable name only.");

export const hostSchema = z.string().min(1).max(limits.id).refine(host => {
  if (/[\s\\/?#@%]/.test(host) || host.endsWith(":")) return false;
  try { return Boolean(new URL("https://" + host).hostname); } catch { return false; }
}, "Use a hostname with an optional port.");
export const httpsUrlSchema = z.string().max(limits.url).regex(/^https:\/\/[^/\\\s]/).refine(value => {
  try {
    const url = new URL(value);
    return !/^https:\/\/[^/?#]*@/.test(value) && !/[\s\\]/.test(value) && !url.username && !url.password;
  } catch { return false; }
}, "Use an HTTPS URL without credentials.");

// Exactly one repeated character class. Check the grammar again at use time in case
// the caller has deserialized a field list without parsing it.
function safePattern(source: string): RegExp | null {
  if (source.length > limits.pattern || !/^\^\[[a-zA-Z0-9._ -]+\][+*]\$$/.test(source)) return null;
  try { return new RegExp(source); } catch { return null; }
}

const base = {
  key: fieldKeySchema, label: labelSchema, description: descriptionSchema.optional(),
  required: z.boolean().optional(), placeholder: labelSchema.optional(),
};
const text = z.string().max(limits.text);
const length = z.int().min(0).max(limits.text);
const field = z.discriminatedUnion("type", [
  z.strictObject({ ...base, type: z.literal("string"), default: text.optional(),
    minLength: length.optional(), maxLength: length.optional(), pattern: z.string().max(limits.pattern)
      .refine(p => safePattern(p) !== null, "Use one anchored character class, for example ^[a-z]+$.").optional(),
    format: z.enum(["url", "host"]).optional() }),
  z.strictObject({ ...base, type: z.literal("number"), default: z.number().optional(),
    min: z.number().optional(), max: z.number().optional(), integer: z.boolean().optional() }),
  z.strictObject({ ...base, type: z.literal("boolean"), default: z.boolean().optional() }),
  z.strictObject({ ...base, type: z.literal("enum"), default: labelSchema.optional(),
    options: z.array(z.strictObject({ value: labelSchema, label: labelSchema })).min(1).max(limits.options) }),
  z.strictObject({ ...base, type: z.literal("envVar"), default: envVarSchema.optional() }),
]);

export type ConfigField = z.infer<typeof field>;
export type ConfigValues = Record<string, string | boolean | number>;

function valueSchema(f: ConfigField) {
  switch (f.type) {
    case "string": {
      let schema = text.min(f.minLength ?? 0).max(f.maxLength ?? limits.text);
      if (f.pattern !== undefined) {
        const pattern = safePattern(f.pattern);
        schema = schema.refine(value => pattern?.test(value), "Match the field pattern.");
      }
      return f.format === "host" ? schema.pipe(hostSchema).transform(v => new URL("https://" + v).host)
        : f.format === "url" ? schema.pipe(httpsUrlSchema) : schema;
    }
    case "number": {
      const schema = f.integer ? z.int() : z.number();
      return schema.min(f.min ?? -Number.MAX_VALUE).max(f.max ?? Number.MAX_VALUE);
    }
    case "boolean": return z.boolean();
    case "enum": return z.enum(f.options.map(o => o.value));
    case "envVar": return envVarSchema;
  }
}

export const configSchema = z.array(field.superRefine((f, ctx) => {
  if ((f.type === "number" && f.min !== undefined && f.max !== undefined && f.min > f.max)
    || (f.type === "string" && (f.minLength ?? 0) > (f.maxLength ?? limits.text)))
    ctx.addIssue({ code: "custom", message: "Set the minimum at or below the maximum." });
  if (f.type === "enum" && new Set(f.options.map(o => o.value)).size !== f.options.length)
    ctx.addIssue({ code: "custom", path: ["options"], message: "Use distinct option values." });
  if (f.default !== undefined && !valueSchema(f).safeParse(f.default).success)
    ctx.addIssue({ code: "custom", path: ["default"], message: "Choose a default allowed by this field." });
})).max(limits.fields).superRefine((fields, ctx) => {
  const seen = new Set<string>();
  fields.forEach(({ key }, i) => {
    if (seen.has(key)) ctx.addIssue({ code: "custom", path: [i, "key"], message: "Use distinct field keys." });
    seen.add(key);
  });
});

export function parseConfigSchema(input: unknown): ConfigField[] {
  return configSchema.parse(input);
}

/** The variable names a plugin suggests, for a preview or form that shows them before anything is saved. */
export function suggestedCredentials(fields: readonly ConfigField[]): ConfigValues {
  return Object.fromEntries(fields.flatMap(f => f.type === "envVar" && f.default !== undefined ? [[f.key, f.default]] : []));
}

/**
 * Applies defaults, except for credentials. A plugin's suggested variable name could be any secret in
 * the person's environment, so it counts only once they have named or confirmed it: see suggestedCredentials.
 */
export function validateConfig(fields: readonly ConfigField[], input: unknown): ConfigValues {
  const shape = Object.fromEntries(fields.map(f => {
    const schema: z.ZodType<ConfigValues[string]> = valueSchema(f);
    return [f.key, f.default !== undefined && f.type !== "envVar" ? schema.prefault(f.default) : f.required ? schema : schema.optional()];
  }));
  return z.strictObject(shape).parse(input) as ConfigValues;
}

export interface FieldProblem { field: string; message: string }

/** One sentence per wrong field, never the value: a credential may have been typed where its name belongs. */
export function fieldProblems(fields: readonly ConfigField[], input: unknown): FieldProblem[] {
  const values = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const problems = Object.keys(values).filter(key => fieldKeySchema.safeParse(key).success && !fields.some(f => f.key === key))
    .map(field => ({ field, message: "is not one of the fields." }));
  for (const f of fields) {
    const value = Object.hasOwn(values, f.key) ? values[f.key] : undefined;
    if (value === undefined) {
      if (f.required && (f.default === undefined || f.type === "envVar")) problems.push({ field: f.key, message: "is required." });
    } else if (!valueSchema(f).safeParse(value).success) problems.push({ field: f.key, message: expectation(f) });
  }
  return problems;
}

function range(min: number | undefined, max: number | undefined, unit: string): string {
  return min !== undefined && max !== undefined ? ` from ${min} to ${max}${unit}`
    : min !== undefined ? ` of at least ${min}${unit}` : max !== undefined ? ` of at most ${max}${unit}` : "";
}

function expectation(f: ConfigField): string {
  switch (f.type) {
    case "envVar": return "must be the name of an environment variable, not the secret itself.";
    case "enum": return "must be one of " + f.options.map(o => o.value).join(", ") + ".";
    case "boolean": return "must be true or false.";
    case "number": return "must be a " + (f.integer ? "whole " : "") + "number" + range(f.min, f.max, "") + ".";
    case "string": {
      if (f.format === "host") return "must be a host name, like example.com.";
      if (f.format === "url") return "must be an https:// address without a user name or password.";
      return "must be text" + range(f.minLength || undefined, f.maxLength, " characters") + (f.pattern ? " that matches " + f.pattern : "") + ".";
    }
  }
}

export function describeProblems(problems: readonly FieldProblem[]): string {
  return problems.map(p => p.field + " " + p.message).join(" ");
}
