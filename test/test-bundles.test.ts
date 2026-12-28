import module from "node:module";
import { expect, inject, it } from "vitest";

it("reserves the run's compile cache for subprocesses spawned by tests", () => {
  const { compileCache } = inject("testBundles");
  // Node reads the environment at startup. Only children should start with the run's cache.
  expect(module.getCompileCacheDir?.() ?? "").not.toContain(compileCache);
  expect(process.env.NODE_COMPILE_CACHE).toBeTruthy();
});
