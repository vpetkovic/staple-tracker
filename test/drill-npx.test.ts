import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { assertPrebuiltPackage, shouldSkipBuild } from "../scripts/drill-npx.js";

it("enables skip-build only via --skip-build or STAPLE_DRILL_SKIP_BUILD=1", () => {
  expect(shouldSkipBuild([], {})).toBe(false);
  expect(shouldSkipBuild([], { STAPLE_DRILL_SKIP_BUILD: "0" })).toBe(false);
  expect(shouldSkipBuild([], { STAPLE_DRILL_SKIP_BUILD: "true" })).toBe(false);
  expect(shouldSkipBuild(["--skip-build"], {})).toBe(true);
  expect(shouldSkipBuild([], { STAPLE_DRILL_SKIP_BUILD: "1" })).toBe(true);
});

it("fails loudly when --skip-build is used without a prebuilt dist-package/package.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "drill-prebuilt-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

  expect(() => assertPrebuiltPackage(dir)).toThrow(/npm run build:package/);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "staple-cli" }));
  expect(() => assertPrebuiltPackage(dir)).not.toThrow();
});
