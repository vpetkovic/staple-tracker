import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../scripts/prepare-release.mjs", import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "staple-release-"));
  dirs.push(dir);
  const source = { name: "staple", version: "0.2.0", private: true, dependencies: { zod: "^3.25.0" } };
  const lock = {
    name: "staple", version: "0.2.0", lockfileVersion: 3,
    packages: { "": { ...source }, "node_modules/zod": { version: "3.25.1", integrity: "unchanged" } },
  };
  writeFileSync(join(dir, "package.json"), JSON.stringify(source));
  writeFileSync(join(dir, "package-lock.json"), JSON.stringify(lock));
  return { dir, source, lock };
}

function prepare(dir: string, envOverrides: Record<string, string | undefined>) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.RELEASE_CHANNEL;
  delete env.RELEASE_TAG;
  delete env.RELEASE_VERSION;
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return execFileSync(process.execPath, [script], {
    cwd: dir, env, encoding: "utf8", stdio: "pipe",
  });
}

describe("release version preparation", () => {
  it.each(["v0.3.0", "v1.0.0", "v12.34.56"])("stamps stable %s without changing dependency metadata", (tag) => {
    const { dir, source, lock } = fixture();
    const version = tag.slice(1);
    expect(prepare(dir, { RELEASE_TAG: tag })).toContain(`Prepared staple-cli ${version} (stable)`);
    expect(JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))).toEqual({ ...source, version });
    expect(JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8"))).toEqual({
      ...lock, version, packages: { ...lock.packages, "": { ...source, version } },
    });
  });

  it.each([
    "",
    "0.3.0",
    "v01.3.0",
    "v0.3",
    "v0.3.0-rc.1",
    "v0.7.0-nightly.20261218.0",
    "v0.3.0+build",
    "v0.3.0\n",
    "v0.3.0; echo unsafe",
  ])("rejects invalid or non-stable tag %j on stable channel before writing", (tag) => {
    const { dir, source, lock } = fixture();
    expect(() => prepare(dir, { RELEASE_TAG: tag })).toThrow();
    expect(JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))).toEqual(source);
    expect(JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8"))).toEqual(lock);
  });

  it.each([
    { RELEASE_CHANNEL: "nightly", RELEASE_VERSION: "0.7.0-nightly.20261218.0" },
    { RELEASE_CHANNEL: "nightly", RELEASE_TAG: "v0.7.0-nightly.20261218.12" },
    {
      RELEASE_CHANNEL: "nightly",
      RELEASE_TAG: "v1.2.0-nightly.20270101.0",
      RELEASE_VERSION: "1.2.0-nightly.20270101.0",
    },
  ])("stamps nightly version from %j without changing dependency metadata", (envOverrides) => {
    const { dir, source, lock } = fixture();
    const version = envOverrides.RELEASE_VERSION ?? envOverrides.RELEASE_TAG!.slice(1);
    expect(prepare(dir, envOverrides)).toContain(`Prepared staple-cli ${version} (nightly)`);
    expect(JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))).toEqual({ ...source, version });
    expect(JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8"))).toEqual({
      ...lock, version, packages: { ...lock.packages, "": { ...source, version } },
    });
  });

  it.each([
    { RELEASE_CHANNEL: "nightly", RELEASE_VERSION: "0.7.0" },
    { RELEASE_CHANNEL: "nightly", RELEASE_TAG: "v0.7.0" },
    { RELEASE_CHANNEL: "nightly", RELEASE_VERSION: "0.7.0-next.0" },
    { RELEASE_CHANNEL: "nightly", RELEASE_VERSION: "0.7.0-nightly.2026121.0" },
    { RELEASE_CHANNEL: "nightly", RELEASE_VERSION: "0.7.0-nightly.20261218.01" },
    {
      RELEASE_CHANNEL: "nightly",
      RELEASE_TAG: "v0.7.0-nightly.20261218.0",
      RELEASE_VERSION: "0.7.0-nightly.20261218.1",
    },
    { RELEASE_CHANNEL: "canary", RELEASE_TAG: "v0.7.0" },
  ])("rejects invalid nightly/channel input %j before writing", (envOverrides) => {
    const { dir, source, lock } = fixture();
    expect(() => prepare(dir, envOverrides)).toThrow();
    expect(JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))).toEqual(source);
    expect(JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8"))).toEqual(lock);
  });
});
