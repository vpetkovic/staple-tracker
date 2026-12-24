import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { updateConfig } from "../src/config/index.js";
import { readUpdateState } from "../src/core/updates/state.js";
import { downloadAndVerify, MAX_TARBALL_BYTES } from "../src/core/updates/verify.js";
import { testRegistry } from "./fixtures/update-registry.js";
import { bytes, integrity, npmSigner, testAuthority, version } from "./fixtures/update-signatures.js";

const ca = testAuthority();
afterAll(ca.close);
const signed = ca.attestation();
const first = npmSigner("first");
const second = npmSigner("second");
const tarballPath = "/staple-cli/-/staple-cli-" + version + ".tgz";
const attestationPath = "/-/npm/v1/attestations/staple-cli@" + version;
const keysPath = "/-/npm/v1/keys";

async function fixture() {
  const data = { keys: [first.key], bytes };
  const ctx = await testRegistry((req, res) => {
    if (req.url === keysPath) res.end(JSON.stringify({ keys: data.keys }));
    else if (req.url === attestationPath) res.end(JSON.stringify({ attestations: [signed] }));
    else if (req.url === tarballPath) res.end(data.bytes);
    else res.writeHead(404).end();
  });
  const dist = {
    tarball: ctx.loopbackRegistry + tarballPath, integrity, signatures: [first.signature()],
    attestations: { url: ctx.loopbackRegistry + attestationPath },
  };
  const downloads = join(ctx.home, "runtime", "downloads");
  return {
    ...ctx, data, trustedRoots: [ca.root], release: { channel: "stable" as const, version, dist },
    files: () => existsSync(downloads) ? readdirSync(downloads) : [],
  };
}

it("checks integrity, signatures and attestation before returning the exact downloaded bytes", async () => {
  const ctx = await fixture();
  const result = await downloadAndVerify(ctx);
  expect(readFileSync(result.path)).toEqual(bytes);
  expect(ctx.requests).toEqual([tarballPath, keysPath, attestationPath]);
  expect(ctx.files()).toHaveLength(1);
  expect(readUpdateState(ctx.home).downloadedRelease).toEqual({ version, integrity, path: result.path });
});

it("reports how much has arrived, and the size the registry declared", async () => {
  const ctx = await fixture();
  const seen: [number, number | null][] = [];
  await downloadAndVerify({ ...ctx, onProgress: (received, total) => seen.push([received, total]) });
  expect(seen.at(-1)).toEqual([bytes.length, bytes.length]);
});

it("caches registry keys, refreshing once on rotation", async () => {
  const ctx = await fixture();
  await downloadAndVerify(ctx);
  await downloadAndVerify(ctx);
  expect(ctx.requests.filter(p => p === keysPath)).toHaveLength(1);
  ctx.data.keys = [second.key];
  ctx.release.dist.signatures = [second.signature()];
  await downloadAndVerify(ctx);
  expect(ctx.requests.filter(p => p === keysPath)).toHaveLength(2);
});

it.each([
  ["tampered", /sha512 integrity mismatch/],
  ["missing", /missing.*signature/i],
  ["unknown", /unknown.*key/i],
  ["invalid", /invalid.*signature/i],
  ["attestation", /allowlisted registry/],
] as const)("refuses %s and removes the partial download", async (failure, message) => {
  const ctx = await fixture();
  const { dist } = ctx.release;
  if (failure === "tampered") ctx.data.bytes = Buffer.from("changed bytes");
  if (failure === "missing") dist.signatures = [];
  if (failure === "unknown") dist.signatures = [second.signature()];
  if (failure === "invalid") dist.signatures = [first.signature("1.1.1")];
  if (failure === "attestation") dist.attestations.url = "https://evil.invalid/";
  await expect(downloadAndVerify(ctx)).rejects.toMatchObject({ name: "StapleError", message: expect.stringMatching(message) });
  expect(ctx.files()).toEqual([]);
  expect(readUpdateState(ctx.home).downloadedRelease).toBeNull();
  if (failure === "unknown") expect(ctx.requests.filter(p => p === keysPath)).toHaveLength(2);
});

it("allows unsigned private packages only after explicit opt-out and still enforces sha512", async () => {
  const ctx = await fixture();
  const release = { ...ctx.release, dist: { integrity } };
  updateConfig(ctx.home, { updates: { requireSignatures: false } });
  await downloadAndVerify({ ...ctx, release });
  expect(ctx.requests).toEqual([tarballPath]);
  ctx.data.bytes = Buffer.from("changed");
  await expect(downloadAndVerify({ ...ctx, release })).rejects.toThrow(/sha512/);
});

it("enforces the 50 MiB cap on streamed chunks even without Content-Length", async () => {
  expect(MAX_TARBALL_BYTES).toBe(50 * 1024 * 1024);
  const ctx = await testRegistry((_, res) => {
    const chunk = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < 50; i++) res.write(chunk);
    res.end("x");
  });
  const release = { channel: "stable" as const, version, dist: { integrity, signatures: [first.signature()] } };
  await expect(downloadAndVerify({ ...ctx, release })).rejects.toThrow(/50 MB/);
  expect(readdirSync(join(ctx.home, "runtime/downloads"))).toEqual([]);
});

it("rejects foreign URLs, wrong paths, deceptive version strings and the environment kill switch before fetch", async () => {
  const ctx = await fixture();
  for (const tarball of ["http://npm.example.com" + tarballPath, "https://evil.invalid/", ctx.loopbackRegistry + "/other"]) {
    await expect(downloadAndVerify({ ...ctx, release: { ...ctx.release, dist: { integrity, tarball } } })).rejects.toThrow(/allowlisted/);
  }
  await expect(downloadAndVerify({ ...ctx, release: { ...ctx.release, version: "../other" } })).rejects.toThrow(/version/);
  vi.stubEnv("STAPLE_NO_UPDATE_CHECK", "1");
  try {
    await expect(downloadAndVerify(ctx)).rejects.toThrow(/disabled/);
  } finally {
    vi.unstubAllEnvs();
  }
  expect(ctx.requests).toEqual([]);
  expect(ctx.files()).toEqual([]);
});

it("requires one valid npm signature even when a key is rotating", async () => {
  const ctx = await fixture();
  ctx.release.dist.signatures = [second.signature(), first.signature("1.0.1"), first.signature()];
  const result = await downloadAndVerify(ctx);
  expect(readFileSync(result.path)).toEqual(bytes);
  expect(ctx.requests.filter(p => p === keysPath)).toHaveLength(1);
});

it("removes a partial file when the socket closes mid-stream", async () => {
  const ctx = await testRegistry((_, res) => {
    res.writeHead(200, { "Content-Length": "10000" });
    res.write(bytes);
    setTimeout(() => res.destroy(), 40);
  });
  const release = { channel: "stable" as const, version, dist: { integrity } };
  await expect(downloadAndVerify({ ...ctx, release })).rejects.toMatchObject({ name: "StapleError" });
  expect(readdirSync(join(ctx.home, "runtime/downloads"))).toEqual([]);
});
