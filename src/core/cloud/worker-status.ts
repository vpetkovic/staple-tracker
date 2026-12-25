import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../../config/atomic.js";
import type { Capabilities } from "./client.js";

const status = z.object({
  protocolMin: z.number().int().positive(),
  protocolMax: z.number().int().positive(),
  capabilities: z.array(z.string()),
  checkedAt: z.string().datetime(),
}).refine(value => value.protocolMin <= value.protocolMax);
const cache = z.record(z.string(), status);

function path(home: string) {
  return join(home, "updates", "worker-status.json");
}

/** Last observation per origin. Preflight must never probe a service itself. */
export function readWorkerStatus(home: string): z.infer<typeof cache> {
  try {
    return cache.parse(JSON.parse(readFileSync(path(home), "utf8")));
  } catch {
    return {};
  }
}

export function capabilityNames(capabilities: Capabilities): string[] {
  const names = Object.entries(capabilities).filter(([, value]) => value === true).map(([key]) => key);
  if (capabilities.blobs) names.push("blobs");
  return names;
}

export function rememberWorkerStatus(home: string, origin: string, capabilities: Capabilities): void {
  try {
    const entry = status.parse({
      protocolMin: capabilities.protocol.min,
      protocolMax: capabilities.protocol.max,
      capabilities: capabilityNames(capabilities),
      checkedAt: new Date().toISOString(),
    });
    const updated = { ...readWorkerStatus(home), [origin]: entry };
    writeFileAtomic(path(home), JSON.stringify(updated), { mode: 0o600, dirMode: 0o700 });
  } catch {
    // A cache failure must never interrupt a consented operation.
  }
}
