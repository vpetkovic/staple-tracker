import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../../config/atomic.js";
import type { Capabilities, RequestOptions } from "./client.js";
import type { CloudEndpoint } from "./endpoint.js";
import { CLIENT_PROTOCOL, MIN_WORKER_FOLD_VERSION } from "./protocol.js";

const status = z.object({
  origin: z.string(),
  foldVersion: z.number().int().positive().optional(),
  protocolMin: z.number().int().positive(),
  protocolMax: z.number().int().positive(),
  capabilities: z.array(z.string()),
  checkedAt: z.string().datetime(),
}).refine(value => value.protocolMin <= value.protocolMax);

function directory(home: string) {
  return join(home, "updates", "worker-status");
}

function filename(origin: string) {
  return createHash("sha256").update(origin).digest("hex").slice(0, 24) + ".json";
}

function readEntry(home: string, file: string) {
  try {
    const entry = status.parse(JSON.parse(readFileSync(join(directory(home), file), "utf8")));
    if (filename(entry.origin) === file) return entry;
  } catch {
    // Missing or corrupt observations do not invalidate other origins.
  }
}

/** Last observation per origin. Preflight must never probe a service itself. */
export function readWorkerStatus(home: string): Record<string, z.infer<typeof status>> {
  const entries: Record<string, z.infer<typeof status>> = {};
  try {
    for (const file of readdirSync(directory(home))) {
      if (!file.endsWith(".json")) continue;
      const entry = readEntry(home, file);
      if (entry) entries[entry.origin] = entry;
    }
  } catch {
    // No observations yet, or the cache is unavailable.
  }
  return entries;
}

export function negotiatedProtocolFor(home: string, origin: string): number | undefined {
  const entry = readEntry(home, filename(origin));
  if (entry?.origin === origin && entry.protocolMax < CLIENT_PROTOCOL &&
      (entry.foldVersion ?? 0) >= MIN_WORKER_FOLD_VERSION) return entry.protocolMax;
  return undefined;
}

/** Calls outside a sync session can reuse discovery without making a new request. */
export function withCachedProtocol(home: string, endpoint: CloudEndpoint, options: RequestOptions): RequestOptions {
  return { ...options, protocol: options.protocol ?? negotiatedProtocolFor(home, endpoint.origin) };
}

export function capabilityNames(capabilities: Capabilities): string[] {
  const names = Object.entries(capabilities).filter(([, value]) => value === true).map(([key]) => key);
  if (capabilities.blobs) names.push("blobs");
  return names;
}

export function rememberWorkerStatus(home: string, origin: string, capabilities: Capabilities): void {
  try {
    const entry = status.parse({
      origin,
      foldVersion: capabilities.foldVersion,
      protocolMin: capabilities.protocol.min,
      protocolMax: capabilities.protocol.max,
      capabilities: capabilityNames(capabilities),
      checkedAt: new Date().toISOString(),
    });
    writeFileAtomic(join(directory(home), filename(origin)), JSON.stringify(entry), { mode: 0o600, dirMode: 0o700 });
  } catch {
    // A cache failure must never interrupt a consented operation.
  }
}
