/**
 * The operator's CLIProxyAPI hubs: where each one is (`telemetry.proxySources` in
 * `<home>/config.json`) and its management key (`<home>/secrets/<id>.key`).
 *
 * ## The key never leaves its file
 *
 * A hub's management key is written to `secrets/<id>.key`, mode 0600 in a 0700 directory,
 * and nowhere else: never `config.json`, never a state file, a log or a response. It is
 * read at call time by the poller (`polling/cliproxy-run.ts`) and sent only to the hub it
 * was entered for. Every read surface says `hasKey` and nothing more.
 *
 * A key is tied to the address it was entered for. Changing a hub's address needs the key
 * again, so a stored key is never sent to a host its owner did not type it for.
 *
 * Machine-local like the rest of `telemetry`: nothing here replicates.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../../config/atomic.js";
import { readConfig, updateConfig } from "../../config/file.js";
import { StapleError } from "../types.js";
import { PROXY_LABEL_MAX, PROXY_SOURCE_ID_PATTERN, isProxySource, normalizeProxyUrl, proxySourcesOf, type ProxySourceConfig, type TelemetryConfig } from "./config.js";

/** The longest management key accepted: far above any real one, and a bound on what is written. */
const KEY_MAX = 512;

export function proxySecretPath(home: string, id: string): string {
  if (!PROXY_SOURCE_ID_PATTERN.test(id)) throw new StapleError("validation", `"${id}" is not a CLIProxyAPI hub id.`, { reason: "invalid_id" });
  return join(home, "secrets", `${id}.key`);
}

/** The hub's management key, or null when none is saved. */
export function readProxyKey(home: string, id: string): string | null {
  try {
    const key = readFileSync(proxySecretPath(home, id), "utf8").trim();
    return key === "" ? null : key;
  } catch {
    return null;
  }
}

export function hasProxyKey(home: string, id: string): boolean {
  return readProxyKey(home, id) !== null;
}

export function listProxySources(home: string): ProxySourceConfig[] {
  return proxySourcesOf(readConfig(home).config.telemetry);
}

export function findProxySource(home: string, id: string): ProxySourceConfig | null {
  return listProxySources(home).find((source) => source.id === id) ?? null;
}

export interface ProxySourceInput {
  /** The hub being edited. Absent: a new hub, whose id is made from its label. */
  readonly id?: string;
  readonly label?: string;
  readonly url?: string;
  /** Absent or empty on an edit: the saved key is kept. */
  readonly managementKey?: string;
  readonly enabled?: boolean;
}

function refuse(message: string, reason: string, field?: string): never {
  throw new StapleError("validation", message, field === undefined ? { reason } : { reason, field });
}

/** The label as a hub id: `NAS` is `cliproxy-nas`. */
function idFromLabel(label: string, taken: ReadonlySet<string>): string {
  const slug =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 20)
      .replace(/-+$/, "") || "hub";
  for (let n = 1; n < 1000; n += 1) {
    const id = `cliproxy-${n === 1 ? slug : `${slug}-${n}`}`;
    if (!taken.has(id)) return id;
  }
  return refuse("Too many hubs share this label. Give this one another label.", "invalid_label", "label");
}

/** A management key as it will be stored, or null when the body carries none. */
export function proxyKeyOf(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") return refuse("managementKey must be a string.", "invalid_key", "managementKey");
  const key = raw.trim();
  if (key === "") return null;
  if (key.length > KEY_MAX || /[\r\n\0]/.test(key)) return refuse("That does not look like a management key: it is one line of text.", "invalid_key", "managementKey");
  return key;
}

export function proxyUrlOf(raw: unknown): string {
  const url = normalizeProxyUrl(raw);
  if (url === null) {
    return refuse("The address must be the hub's http or https URL, such as http://100.64.0.10:8317, with no sign-in, query or fragment in it.", "invalid_url", "url");
  }
  return url;
}

function writeSources(home: string, telemetry: TelemetryConfig, sources: readonly unknown[]): void {
  const next: Record<string, unknown> = { ...telemetry };
  // Sparse, as `livePolling` is: with no hub left the file reads as it did before one was added.
  if (sources.length > 0) next.proxySources = sources;
  else delete next.proxySources;
  updateConfig(home, { telemetry: next as unknown as TelemetryConfig });
}

/**
 * Add a hub or change one. The key is written before the config names the hub, so a hub
 * that is listed always has had its key written; a failed config write removes a new
 * hub's key again.
 */
export function saveProxySource(home: string, input: ProxySourceInput): ProxySourceConfig {
  const telemetry = readConfig(home).config.telemetry;
  const stored = telemetry.proxySources ?? [];
  const sources = proxySourcesOf(telemetry);
  const existing = input.id === undefined ? null : (sources.find((source) => source.id === input.id) ?? null);
  if (input.id !== undefined && existing === null) refuse(`No CLIProxyAPI hub "${input.id}" is saved on this computer.`, "unknown_source", "id");

  const label = (input.label ?? existing?.label ?? "").trim();
  if (label === "") refuse("Give the hub a label, such as NAS.", "invalid_label", "label");
  if (label.length > PROXY_LABEL_MAX) refuse(`The label is at most ${PROXY_LABEL_MAX} characters.`, "invalid_label", "label");
  const url = input.url === undefined && existing !== null ? existing.url : proxyUrlOf(input.url);
  const key = proxyKeyOf(input.managementKey);
  if (existing === null && key === null) refuse("Enter the hub's management key.", "key_required", "managementKey");
  if (existing !== null && key === null && url !== existing.url && hasProxyKey(home, existing.id)) {
    refuse("The address changed, so enter the management key again: a saved key is only ever sent to the address it was entered for.", "key_required", "managementKey");
  }

  const id = existing?.id ?? idFromLabel(label, new Set(sources.map((source) => source.id)));
  const source: ProxySourceConfig = { id, kind: "cliproxy", label, url, enabled: input.enabled ?? existing?.enabled ?? true };
  if (key !== null) writeFileAtomic(proxySecretPath(home, id), `${key}\n`, { mode: 0o600, dirMode: 0o700 });
  try {
    // Entries this build cannot use (a newer kind, a hand-broken one) keep their place.
    const replaced = stored.map((entry) => (isProxySource(entry) && entry.id === id ? source : entry));
    writeSources(home, telemetry, existing === null ? [...stored, source] : replaced);
  } catch (error) {
    if (existing === null) rmSync(proxySecretPath(home, id), { force: true });
    throw error;
  }
  return source;
}

/** Remove a hub and its key. Readings already stored for its accounts are kept. */
export function deleteProxySource(home: string, id: string): { readonly removed: boolean } {
  const telemetry = readConfig(home).config.telemetry;
  const stored = telemetry.proxySources ?? [];
  const kept = stored.filter((entry) => !(isProxySource(entry) && entry.id === id));
  const removed = kept.length !== stored.length;
  if (removed) writeSources(home, telemetry, kept);
  if (PROXY_SOURCE_ID_PATTERN.test(id) && existsSync(proxySecretPath(home, id))) rmSync(proxySecretPath(home, id), { force: true });
  return { removed };
}
