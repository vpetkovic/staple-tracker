import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TestProject } from "vitest/node";
import { fileNeedsBrowserProbe, fileNeedsPackagePayload, selectedTestFiles } from "./setup/run-scope.js";
import { REPO_ROOT } from "./fixtures/characterize-support.js";

describe("Vitest globalSetup run-scope filtering", () => {
  const originalLane = process.env.STAPLE_TEST_LANE;

  beforeEach(() => {
    delete process.env.STAPLE_TEST_LANE;
  });

  afterEach(() => {
    if (originalLane === undefined) delete process.env.STAPLE_TEST_LANE;
    else process.env.STAPLE_TEST_LANE = originalLane;
  });

  it("returns empty list when STAPLE_TEST_LANE is unit", async () => {
    process.env.STAPLE_TEST_LANE = "unit";
    const fullSuiteProject = {
      vitest: {
        config: { watch: false },
        filenamePattern: undefined,
        globTestSpecifications: async () => [],
      },
    } as unknown as TestProject;
    expect(await selectedTestFiles(fullSuiteProject)).toEqual([]);
  });
  it("returns null when project.vitest is absent, in watch mode, or unfiltered", async () => {
    expect(await selectedTestFiles({} as TestProject)).toBeNull();

    const watchProject = {
      vitest: {
        config: { watch: true },
        filenamePattern: ["test/analytics-roi.test.ts"],
        globTestSpecifications: async () => [{ moduleId: join(REPO_ROOT, "test/analytics-roi.test.ts") }],
      },
    } as unknown as TestProject;
    expect(await selectedTestFiles(watchProject)).toBeNull();

    const fullSuiteProject = {
      vitest: {
        config: { watch: false },
        filenamePattern: undefined,
        globTestSpecifications: async () => [],
      },
    } as unknown as TestProject;
    expect(await selectedTestFiles(fullSuiteProject)).toBeNull();
  });

  it("returns matched file paths for targeted non-watch runs", async () => {
    const target = join(REPO_ROOT, "test/analytics-roi.test.ts");
    const targetedProject = {
      vitest: {
        config: { watch: false },
        filenamePattern: ["test/analytics-roi.test.ts"],
        globTestSpecifications: async (filters?: string[]) =>
          filters?.includes("test/analytics-roi.test.ts") ? [{ moduleId: target }] : [],
      },
    } as unknown as TestProject;
    expect(await selectedTestFiles(targetedProject)).toEqual([target]);
  });

  it("classifies unit tests vs package/UI/browser tests accurately", () => {
    const unitTest = join(REPO_ROOT, "test/analytics-roi.test.ts");
    const packageTest = join(REPO_ROOT, "test/package-payload.test.ts");
    const uiStaticTest = join(REPO_ROOT, "test/ui-static.test.ts");
    const browserTest = join(REPO_ROOT, "test/ui-navigation.test.ts");

    expect(fileNeedsPackagePayload(unitTest)).toBe(false);
    expect(fileNeedsBrowserProbe(unitTest)).toBe(false);

    expect(fileNeedsPackagePayload(packageTest)).toBe(true);
    expect(fileNeedsPackagePayload(uiStaticTest)).toBe(true);
    expect(fileNeedsPackagePayload(browserTest)).toBe(true);
    expect(fileNeedsBrowserProbe(browserTest)).toBe(true);
  });
});
