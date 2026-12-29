/**
 * Narrow Vitest globalSetup work to what the selected test files actually use.
 *
 * Full runs and watch mode build every artifact eagerly (unchanged behaviour).
 * Targeted non-watch runs (`vitest run test/foo.test.ts`) inspect the matched
 * test files and skip the UI/views/package build and Chromium probe when none
 * of the selected files need them.
 */
import { readFileSync } from "node:fs";
import type { TestProject } from "vitest/node";
import { isBrowserOrPackageFile } from "./shard-sequencer.js";

const EXTRA_PAYLOAD_RE = /ui\/app\/dist|views\/dist|\bVIEWS_DIST_DIR\b/;
const BROWSER_PROBE_RE =
  /\b(?:playwright-core|browser-support|updates-browser|mcp-apps-harness|STAPLE_TEST_CHROMIUM_AVAILABLE)\b/;

interface VitestSetupContext {
  vitest?: {
    config?: { watch?: boolean };
    filenamePattern?: string[];
    globTestSpecifications?: (filters?: string[]) => Promise<Array<{ moduleId: string }>>;
  };
}

/**
 * Return the absolute paths of the test files selected for this run when it is a
 * non-watch targeted run (or `STAPLE_TEST_LANE=unit`), or `null` when globalSetup
 * should build all artifacts eagerly.
 */
export async function selectedTestFiles(project: TestProject): Promise<string[] | null> {
  const vitest = (project as unknown as VitestSetupContext).vitest;
  if (!vitest || vitest.config?.watch) return null;
  if (process.env.STAPLE_TEST_LANE === "unit") return [];
  const filters = vitest.filenamePattern;
  if (!filters || filters.length === 0 || typeof vitest.globTestSpecifications !== "function") {
    return null;
  }
  const specs = await vitest.globTestSpecifications(filters);
  return specs.map((spec) => spec.moduleId);
}

export function fileNeedsPackagePayload(filePath: string): boolean {
  if (isBrowserOrPackageFile(filePath)) return true;
  try {
    return EXTRA_PAYLOAD_RE.test(readFileSync(filePath, "utf8"));
  } catch {
    return true;
  }
}

export function fileNeedsBrowserProbe(filePath: string): boolean {
  try {
    return BROWSER_PROBE_RE.test(readFileSync(filePath, "utf8"));
  } catch {
    return true;
  }
}
