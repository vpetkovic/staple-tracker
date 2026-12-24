import { readConfig } from "../../config/file.js";
import { StapleError } from "../types.js";
import { checksDisabled, registryOrigin } from "./config.js";

export interface RegistryOptions {
  home: string;
  current: { version: string };
  /** Test fixture only. Never read from config, an environment variable or release metadata. */
  loopbackRegistry?: string;
}

export function registryFor(options: RegistryOptions): string {
  if (options.loopbackRegistry !== undefined) {
    const origin = registryOrigin(options.loopbackRegistry, true);
    if (!origin.startsWith("http://")) throw new StapleError("validation", "Expected an HTTP loopback test registry.");
    return origin;
  }
  return registryOrigin(readConfig(options.home).config.updates.registry);
}

export function assertRegistryUrl(origin: string, path: string, advertised: unknown): void {
  if (advertised !== origin + path) {
    throw new StapleError("validation", "Update URL must match the allowlisted registry origin and expected package path.");
  }
}

/** Only locally constructed paths cross this boundary, including after key rotation. */
export async function registryRequest(options: RegistryOptions, origin: string, path: string, etag?: string | null) {
  if (checksDisabled()) throw new StapleError("validation", "Update checks are disabled by STAPLE_NO_UPDATE_CHECK.");
  const url = new URL(path, origin);
  assertRegistryUrl(registryFor(options), path, url.href);
  const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "staple/" + options.current.version };
  if (etag) headers["If-None-Match"] = etag;
  let response: Response;
  try {
    response = await fetch(url, { headers, redirect: "manual", credentials: "omit", signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new StapleError("unavailable", "Could not reach the update registry.");
  }
  if (response.status === 304 && etag) return response;
  if (response.status !== 200) {
    await response.body?.cancel();
    if (response.status >= 300 && response.status < 400) throw new StapleError("validation", "Update registry redirects are refused.");
    throw new StapleError("unavailable", "Update registry returned HTTP " + response.status + ".");
  }
  return response;
}

export async function* responseChunks(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new StapleError("validation", "Update registry returned an empty response.");
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return;
      yield chunk.value;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function registryJson(response: Response, limit = 4 * 1024 * 1024): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of responseChunks(response)) {
      size += chunk.byteLength;
      if (size > limit) throw new StapleError("validation", "Update registry metadata exceeds the size limit.");
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    if (error instanceof StapleError) throw error;
    throw new StapleError("validation", "Update registry returned incomplete or invalid JSON.");
  }
}
