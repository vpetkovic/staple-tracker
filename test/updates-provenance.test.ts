import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { afterAll, expect, it, vi } from "vitest";
import * as pins from "../src/core/updates/fulcio-roots.js";
import { verifyProvenance } from "../src/core/updates/provenance.js";
import { testRegistry } from "./fixtures/update-registry.js";
import { bytes, testAuthority, version, workflow } from "./fixtures/update-signatures.js";

const authority = testAuthority();
const unrelated = testAuthority();
afterAll(() => { authority.close(); unrelated.close(); });
const digests = {
  sha512: createHash("sha512").update(bytes).digest("hex"),
  sha256: createHash("sha256").update(bytes).digest("hex"),
};
const nightly = "1.3.0-nightly.20261223.1";

async function fixture(attestations: unknown[], v = version) {
  const ctx = await testRegistry((_, res) => res.end(JSON.stringify({ attestations })));
  const url = ctx.loopbackRegistry + "/-/npm/v1/attestations/staple-cli@" + v;
  const channel = v === nightly ? "nightly" as const : "stable" as const;
  return {
    ...ctx, release: { version: v, channel, dist: { attestations: { url } } },
    trustedRoots: [authority.root],
  };
}

it("selects the SLSA v1 predicate and verifies a stable leaf-only bundle", async () => {
  const ctx = await fixture([{ predicateType: "publish" }, authority.attestation()]);
  await verifyProvenance(ctx, ctx.loopbackRegistry, digests);
  expect(ctx.requests).toEqual(["/-/npm/v1/attestations/staple-cli@" + version]);
});

it("verifies nightly master, a certificate chain and a SHA-256 subject", async () => {
  const ctx = await fixture([authority.attestation({
    version: nightly, san: workflow + "heads/master", chain: true, algorithm: "sha256",
  })], nightly);
  await verifyProvenance(ctx, ctx.loopbackRegistry, digests);
});

it.each([
  ["wrong workflow", /workflow/], ["wrong ref", /workflow/], ["digest", /digest/],
  ["signature", /DSSE signature/], ["type", /payload type/], ["untrusted", /trusted Fulcio/],
  ["missing", /Missing SLSA/], ["predicate", /predicate/],
] as const)("refuses %s with a typed reason", async (kind, reason) => {
  const entry = authority.attestation({
    san: kind === "wrong workflow" ? workflow.replace("release.yml", "fork.yml") + "tags/v" + version
      : kind === "wrong ref" ? workflow + "heads/master" : undefined,
    digest: kind === "digest" ? "a".repeat(128) : undefined, chain: true,
  });
  const envelope = entry.bundle.dsseEnvelope;
  if (kind === "signature") envelope.signatures[0]!.sig = "ZmFrZQ==";
  if (kind === "type") envelope.payloadType = "text/plain";
  if (kind === "predicate") {
    const json = Buffer.from(envelope.payload, "base64").toString("utf8").replace("provenance/v1", "provenance/v0");
    envelope.payload = Buffer.from(json).toString("base64");
  }
  const ctx = await fixture(kind === "missing" ? [] : [entry]);
  if (kind === "untrusted") ctx.trustedRoots = [unrelated.root];
  await expect(verifyProvenance(ctx, ctx.loopbackRegistry, digests)).rejects.toMatchObject({
    name: "StapleError", message: expect.stringMatching(reason),
  });
});

it("refuses absent and off-origin metadata before contacting any host", async () => {
  const ctx = await fixture([]);
  const release = { ...ctx.release, dist: {} };
  await expect(verifyProvenance({ ...ctx, release }, ctx.loopbackRegistry, digests)).rejects.toThrow(/Missing SLSA/);
  ctx.release.dist.attestations.url = "https://evil.invalid/provenance";
  await expect(verifyProvenance(ctx, ctx.loopbackRegistry, digests)).rejects.toThrow(/allowlisted/);
  expect(ctx.requests).toEqual([]);
});

it("rejects an expired signing certificate without a verified log timestamp", async () => {
  const ctx = await fixture([authority.attestation()]);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * 86400000);
  try {
    await expect(verifyProvenance(ctx, ctx.loopbackRegistry, digests)).rejects.toThrow(/Expired Fulcio/);
  } finally {
    clock.mockRestore();
  }
});

it("accepts a historical signature only with its own signed log entry inside the leaf validity window", async () => {
  const entry = authority.attestation();
  const envelope = entry.bundle.dsseEnvelope;
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const key = publicKey.export({ format: "der", type: "spki" });
  const logID = createHash("sha256").update(key).digest("hex");
  const integratedTime = Math.floor(Date.now() / 1000);
  const body = Buffer.from(JSON.stringify({
    kind: "dsse",
    spec: {
      signatures: [{ signature: envelope.signatures[0]!.sig }],
      payloadHash: { algorithm: "sha256", value: createHash("sha256").update(envelope.payload, "base64").digest("hex") },
    },
  })).toString("base64");
  const message = Buffer.from(JSON.stringify({ body, integratedTime, logID, logIndex: 1 }));
  const signedEntryTimestamp = sign("sha256", message, privateKey).toString("base64");
  const log = { canonicalizedBody: body, integratedTime, logIndex: "1", inclusionPromise: { signedEntryTimestamp } };
  Object.assign(entry.bundle.verificationMaterial, { tlogEntries: [log] });
  const ctx = await fixture([entry]);
  const pin = vi.spyOn(pins, "REKOR_KEY", "get").mockReturnValue(key.toString("base64"));
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * 86400000);
  try {
    await verifyProvenance(ctx, ctx.loopbackRegistry, digests);
    log.integratedTime++;
    await expect(verifyProvenance(ctx, ctx.loopbackRegistry, digests)).rejects.toThrow(/Expired Fulcio/);
  } finally {
    clock.mockRestore();
    pin.mockRestore();
  }
});
