import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { updateConfig } from "../../src/config/file.js";
import { HUB_SCHEMA_VERSION, WORKSPACE_SCHEMA_VERSION } from "../../src/core/schema.js";
import type { BuildIdentity } from "../../src/core/updates/compare.js";
import { writeCurrent } from "../../src/install/current.js";
import { installLauncher } from "../../src/install/launcher.js";
import { relativeEntrypoint, versionDir } from "../../src/install/types.js";
import { testRegistry } from "./update-registry.js";
import { npmSigner, testAuthority, workflow } from "./update-signatures.js";

export async function managedUpdate(home: string, current: BuildIdentity, version = "1.2.0") {
  const now = new Date();
  now.setHours(12, 0, 0, 0);
  const binDir = join(home, "bin");
  installLauncher({ binDir });
  const dir = versionDir(home, current.version);
  const entrypoint = join(dir, "staple.mjs");
  mkdirSync(dir, { recursive: true });
  writeFileSync(entrypoint, "");
  writeCurrent(home, {
    schemaVersion: 1, version: current.version, entrypoint: relativeEntrypoint(current.version),
    manifestHash: "hash", previousVersion: null, installedAt: now.toISOString(),
  });
  updateConfig(home, { updates: { check: true } });
  const nightly = version.includes("-nightly.");
  const staple = {
    channel: nightly ? "nightly" : "stable", workspaceSchema: WORKSPACE_SCHEMA_VERSION, hubSchema: HUB_SCHEMA_VERSION,
    commit: "b".repeat(40), release: { derived: { workerCapabilities: ["fleet"], workerProtocolMin: 6 } },
  };
  const root = join(home, "package");
  mkdirSync(join(root, "assets"), { recursive: true });
  writeFileSync(join(root, "assets/index.html"), "ok");
  writeFileSync(join(root, "staple.mjs"), "#!/usr/bin/env node\n", { mode: 0o755 });
  writeFileSync(join(root, "package.json"), JSON.stringify({ version, staple }));
  const bytes = execFileSync("tar", ["-czf", "-", "package"], { cwd: home });
  const digest = createHash("sha512").update(bytes).digest();
  const integrity = "sha512-" + digest.toString("base64");
  const signer = npmSigner("local");
  const ca = testAuthority();
  onTestFinished(ca.close);
  const delivery = {
    bytes, attestation: ca.attestation({ version, san: nightly ? workflow + "heads/master" : undefined, digest: digest.toString("hex") }),
    signatures: [signer.signature(version, integrity)], onDownload: () => {},
  };
  const tarball = "/staple-cli/-/staple-cli-" + version + ".tgz";
  const attestations = "/-/npm/v1/attestations/staple-cli@" + version;
  const registry = await testRegistry((req, res) => {
    if (req.url === "/staple-cli") {
      const dist = { integrity, signatures: delivery.signatures, attestations: { url: registry.loopbackRegistry + attestations } };
      res.end(JSON.stringify({
        "dist-tags": { latest: "1.2.0", nightly: nightly ? version : undefined },
        versions: { "1.2.0": { staple: { ...staple, channel: "stable" } }, [version]: { version, staple, dist } },
      }));
    } else if (req.url === tarball) {
      delivery.onDownload();
      res.end(delivery.bytes);
    } else if (req.url === "/-/npm/v1/keys") res.end(JSON.stringify({ keys: [signer.key] }));
    else if (req.url === attestations) res.end(JSON.stringify({ attestations: [delivery.attestation] }));
    else res.writeHead(404).end();
  });
  return { home, current, binDir, entrypoint, skillOptions: false as const, now, loopbackRegistry: registry.loopbackRegistry,
    requests: registry.requests, trustedRoots: [ca.root], delivery, derived: staple.release.derived, version };
}
