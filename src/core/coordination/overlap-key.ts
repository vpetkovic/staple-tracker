import { createHash } from "node:crypto";

const DIGEST_CACHE_LIMIT = 4096;
const digestCache = new Map<string, string>();

function filesDigest(files: readonly string[]): string {
  const payload = JSON.stringify(files.length <= 1 ? files : [...new Set(files)].sort());
  const cached = digestCache.get(payload);
  if (cached !== undefined) return cached;
  const digest = createHash("sha256").update(payload).digest("hex");
  if (digestCache.size >= DIGEST_CACHE_LIMIT) digestCache.delete(digestCache.keys().next().value!);
  digestCache.set(payload, digest);
  return digest;
}

export function pairKeyOf(repoA: string, issueIdA: string, repoB: string, issueIdB: string, files: readonly string[]) {
  const a = JSON.stringify([repoA, issueIdA]);
  const b = JSON.stringify([repoB, issueIdB]);
  const pair = a <= b ? `${a}:${b}` : `${b}:${a}`;
  return `${pair}:${filesDigest(files)}`;
}
