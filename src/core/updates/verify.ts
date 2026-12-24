import { createHash, createPublicKey, randomUUID, timingSafeEqual, verify } from "node:crypto";
import { createReadStream, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { readConfig, writeFileAtomic } from "../../config/index.js";
import { StapleError } from "../types.js";
import { DEFAULT_UPDATES } from "./config.js";
import { assertRegistryUrl, registryFor, registryJson, registryRequest, responseChunks } from "./http.js";
import { verifyProvenance, type VerificationOptions } from "./provenance.js";
import { readUpdateState, writeUpdateState } from "./state.js";
import { assertReleaseVersion } from "./registry.js";

export const MAX_TARBALL_BYTES = 50 * 1024 * 1024;
const registryKeys = z.object({
  keys: z.array(z.object({
    keyid: z.string().min(1), key: z.string(), keytype: z.string().optional(), expires: z.string().nullish(),
  })),
});
type Keys = z.infer<typeof registryKeys>["keys"];

function cachedKeys(path: string, origin: string): Keys | undefined {
  try {
    const cache = JSON.parse(readFileSync(path, "utf8"));
    if (cache.origin === origin) return registryKeys.parse(cache).keys;
  } catch {
    // Absent or invalid cache. Trust only keys from a fresh registry response.
  }
}

async function verifySignatures(options: VerificationOptions, origin: string, integrity: string) {
  const { version, dist } = options.release;
  const signatures = dist.signatures;
  if (!signatures?.length) throw new StapleError("validation", "Missing npm registry signature.");
  const path = join(options.home, "updates", "registry-keys.json");
  async function fetchKeys() {
    const response = await registryRequest(options, origin, "/-/npm/v1/keys");
    const result = registryKeys.safeParse(await registryJson(response));
    if (!result.success) throw new StapleError("validation", "Invalid npm registry signing keys.");
    writeFileAtomic(path, JSON.stringify({ origin, keys: result.data.keys }) + "\n", { dirMode: 0o700 });
    return result.data.keys;
  }

  let keys = cachedKeys(path, origin) ?? await fetchKeys();
  const message = Buffer.from(`staple-cli@${version}:${integrity}`);
  for (let attempt = 0; attempt < 2; attempt++) {
    let unknown = false;
    let known = false;
    for (const { keyid, sig } of signatures) {
      const record = keys.find(k => k.keyid === keyid);
      if (!record) { unknown = true; continue; }
      known = true;
      if ((record.keytype && record.keytype !== "ecdsa-sha2-nistp256") ||
          (record.expires != null && !(Date.parse(record.expires) > Date.now()))) continue;
      try {
        const key = createPublicKey({ format: "der", type: "spki", key: Buffer.from(record.key, "base64") });
        const signature = Buffer.from(sig, "base64");
        if (key.asymmetricKeyDetails?.namedCurve === "prime256v1" && signature.toString("base64") === sig &&
            verify("sha256", message, key, signature)) return;
      } catch {
        // A malformed key or signature cannot satisfy the check. Try any others.
      }
    }
    if (!unknown || attempt === 1) {
      throw new StapleError("validation", known ? "Invalid npm registry ECDSA signature." : "Unknown npm registry signing key after refresh.");
    }
    keys = await fetchKeys();
  }
}

async function streamTarball(response: Response | ReturnType<typeof createReadStream>, path: string, integrity: string,
  { onVerify, onProgress }: { onVerify?: () => void; onProgress?: (received: number, total: number | null) => void }) {
  const tooLarge = () => new StapleError("validation", "Update tarball exceeds the 50 MB download limit.");
  if (response instanceof Response && Number(response.headers.get("content-length")) > MAX_TARBALL_BYTES) {
    await response.body?.cancel();
    throw tooLarge();
  }
  const total = (response instanceof Response && Number(response.headers.get("content-length"))) || null;
  const sha512 = createHash("sha512");
  const sha256 = createHash("sha256");
  let size = 0;
  const file = await open(path, "wx", 0o600);
  try {
    const chunks = response instanceof Response ? responseChunks(response) : response;
    for await (const chunk of chunks) {
      size += chunk.byteLength;
      if (size > MAX_TARBALL_BYTES) throw tooLarge();
      sha512.update(chunk);
      sha256.update(chunk);
      await file.writeFile(chunk);
      onProgress?.(size, total);
    }
  } finally {
    await file.close();
  }
  onVerify?.();
  const digest = sha512.digest();
  const expected = Buffer.from(integrity.slice(7), "base64");
  if (expected.length !== digest.length || "sha512-" + expected.toString("base64") !== integrity ||
      !timingSafeEqual(expected, digest)) throw new StapleError("validation", "Tarball sha512 integrity mismatch.");
  return { sha512: digest.toString("hex"), sha256: sha256.digest("hex") };
}

/** The only successful return is a verified file ready for stagePayload. */
export async function downloadAndVerify(options: VerificationOptions & {
  requireSignatures?: boolean;
  onVerify?: () => void;
  /** Called for every chunk written. `total` is null when the registry does not say. */
  onProgress?: (received: number, total: number | null) => void;
  /** Re-read a prepared download into a fresh file, with all the same checks. */
  preparedTarball?: string;
  /** The update engine publishes only after rehearsal. */
  deferState?: boolean;
}) {
  const { version, channel, dist } = options.release;
  assertReleaseVersion(version, channel);
  const origin = registryFor(options);
  const path = `/staple-cli/-/staple-cli-${version}.tgz`;
  if (dist.tarball !== undefined) assertRegistryUrl(origin, path, dist.tarball);
  if (!dist.integrity?.startsWith("sha512-")) throw new StapleError("validation", "Missing sha512 tarball integrity.");
  const publicRegistry = new URL(origin).hostname.replace(/\.$/, "") === new URL(DEFAULT_UPDATES.registry).hostname;
  const required = options.requireSignatures || publicRegistry || readConfig(options.home).config.updates.requireSignatures;
  const directory = join(options.home, "runtime", "downloads");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const target = join(directory, `staple-cli-${version}-${randomUUID()}.tgz`);
  const temp = target + ".part";
  try {
    const response = options.preparedTarball ? createReadStream(options.preparedTarball) : await registryRequest(options, origin, path);
    const digests = await streamTarball(response, temp, dist.integrity, options);
    if (required || dist.signatures?.length) await verifySignatures(options, origin, dist.integrity);
    if (required || dist.attestations) await verifyProvenance(options, origin, digests);
    renameSync(temp, target);
    const downloadedRelease = { path: target, version, integrity: dist.integrity };
    if (!options.deferState) writeUpdateState(options.home, { ...readUpdateState(options.home), downloadedRelease });
    return { ...downloadedRelease, ...digests };
  } catch (error) {
    rmSync(temp, { force: true });
    rmSync(target, { force: true });
    if (error instanceof StapleError) throw error;
    throw new StapleError("unavailable", "Could not finish downloading or verifying the update tarball.");
  }
}
