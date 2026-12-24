import { coerceSettingInput, validateSettingValue, type SettingSchema } from "../settings-registry.js";
import { StapleError } from "../types.js";

export type UpdateChannel = "stable" | "nightly";
export interface UpdateConfig {
  check: boolean;
  checkAnsweredAt: string | null;
  checkConsentedAt: string | null;
  channel: UpdateChannel;
  mode: "notify" | "download_then_ask" | "auto_idle";
  idleWindow: { start: string; end: string } | null;
  followHub: boolean;
  retainVersions: number;
  registry: string;
  requireSignatures: boolean;
}

export const DEFAULT_UPDATES: Readonly<UpdateConfig> = Object.freeze({
  check: false, checkAnsweredAt: null, checkConsentedAt: null,
  channel: "stable", mode: "download_then_ask", idleWindow: null,
  followHub: false, retainVersions: 5, registry: "https://registry.npmjs.org", requireSignatures: true,
});

export function registryOrigin(value: string, allowLoopback = false): string {
  const url = URL.parse(value);
  const local = allowLoopback && url?.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (!url || !/^https?:\/\//i.test(value) || (url.protocol !== "https:" && !local) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash || /[?#\\\s]/.test(value)) {
    throw new StapleError("validation", "updates.registry must be an HTTPS origin without credentials, path, query or fragment.");
  }
  return url.origin;
}

function windowProblem(value: unknown): string | null {
  const valid = (time: unknown) => typeof time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
  if (value === null || (typeof value === "object" && "start" in value && "end" in value &&
      Object.keys(value).length === 2 && valid(value.start) && valid(value.end))) return null;
  return 'null or { "start": "HH:MM", "end": "HH:MM" } in local time';
}

export type UpdatePatch = Partial<Omit<UpdateConfig, "checkAnsweredAt" | "checkConsentedAt">>;

// Structured machine settings share the registry coercers, but are never generic web writes.
const schemas: Record<keyof UpdatePatch, SettingSchema> = {
  check: { type: "boolean" },
  channel: { type: "enum", values: ["stable", "nightly"] },
  mode: { type: "enum", values: ["notify", "download_then_ask", "auto_idle"] },
  idleWindow: { type: "json", validate: windowProblem, hint: "local maintenance window" },
  followHub: { type: "boolean" },
  retainVersions: { type: "integer", min: 1, max: 50 },
  registry: { type: "string", quiet: true, validate: value => { registryOrigin(value); return null; } },
  requireSignatures: { type: "boolean" },
};
export const UPDATE_KEYS = Object.keys(schemas) as (keyof UpdatePatch)[];

export function updateKey(key: string): keyof UpdatePatch | undefined {
  return UPDATE_KEYS.find(field => key === "updates." + field);
}

function definition(field: keyof UpdatePatch) {
  return { key: "updates." + field, schema: schemas[field], default: DEFAULT_UPDATES[field] };
}

export function coerceUpdateInput(field: keyof UpdatePatch, raw: string): UpdatePatch {
  return { [field]: coerceSettingInput(definition(field), raw, "config set") };
}

export function validateUpdates(raw: unknown, where: string): UpdateConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new StapleError("validation", where + ": updates must be an object");
  }
  const updates = { ...DEFAULT_UPDATES };
  for (const field of UPDATE_KEYS) {
    if (Object.hasOwn(raw, field)) {
      const value = (raw as Record<string, unknown>)[field];
      Object.assign(updates, { [field]: validateSettingValue(definition(field), value, where) });
    }
  }
  for (const field of ["checkAnsweredAt", "checkConsentedAt"] as const) {
    const stamp = (raw as Record<string, unknown>)[field];
    if (stamp == null) continue;
    if (typeof stamp !== "string" || !Number.isFinite(Date.parse(stamp))) {
      throw new StapleError("validation", where + ": updates." + field + " must be a timestamp or null");
    }
    updates[field] = stamp;
  }
  return updates;
}

export function updateConsent(config: UpdateConfig): "on" | "off" | "unasked" {
  return config.check ? "on" : config.checkAnsweredAt ? "off" : "unasked";
}

export function checksDisabled(): boolean {
  return process.env.STAPLE_NO_UPDATE_CHECK === "1";
}
