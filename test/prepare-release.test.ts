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

function prepare(dir: string, tag: string) {
  return execFileSync(process.execPath, [script], {
    cwd: dir, env: { ...process.env, RELEASE_TAG: tag }, encoding: "utf8", stdio: "pipe",
  });
}

describe("release version preparation", () => {
  it.each(["v0.3.0", "v1.0.0", "v12.34.56"])("stamps %s without changing dependency metadata", (tag) => {
    const { dir, source, lock } = fixture();
    const version = tag.slice(1);
    expect(prepare(dir, tag)).toContain(`Prepared staple-cli ${version}`);
    expect(JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))).toEqual({ ...source, version });
    expect(JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8"))).toEqual({
      ...lock, version, packages: { ...lock.packages, "": { ...source, version } },
    });
  });

  it.each(["", "0.3.0", "v01.3.0", "v0.3", "v0.3.0-rc.1", "v0.3.0+build", "v0.3.0\n", "v0.3.0; echo unsafe"])(
    "rejects invalid or non-stable tag %j before writing", (tag) => {
      const { dir, source, lock } = fixture();
      expect(() => prepare(dir, tag)).toThrow();
      expect(JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))).toEqual(source);
      expect(JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8"))).toEqual(lock);
    },
  );
});
