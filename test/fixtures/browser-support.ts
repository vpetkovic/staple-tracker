/**
 * Shared Playwright Chromium helper for browser tests (`test/ui-*.test.ts`, `test/mcp-views*.test.ts`).
 *
 * Points Playwright at the real account's browser cache (Vitest isolates HOME to a scratch dir)
 * and checks for Chromium on disk via `chromium.executablePath()` instead of launching and
 * closing a probe browser at module import time (which previously burned minutes during Vitest
 * collection across 18+ browser test files).
 */
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { describe, it } from "vitest";
import { uiBundleExists } from "../../src/ui/server.js";

if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const cache =
    process.platform === "darwin"
      ? join(userInfo().homedir, "Library", "Caches", "ms-playwright")
      : join(userInfo().homedir, ".cache", "ms-playwright");
  if (existsSync(cache)) process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
}

const { chromium } = await import("playwright-core");

export { chromium };

export function hasChromiumExecutable(): boolean {
  if (process.env.STAPLE_TEST_CHROMIUM_AVAILABLE === "1") return true;
  if (process.env.STAPLE_TEST_CHROMIUM_AVAILABLE === "0") return false;
  try {
    const exe = chromium.executablePath();
    return Boolean(exe) && existsSync(exe);
  } catch {
    return false;
  }
}

/**
 * Determine whether a browser suite can run (optionally requiring the built UI bundle).
 * In CI, registers a failing test when prerequisites are missing so gates never silently skip.
 */
export function browserSkipReason(suiteName: string, options: { requireUiBundle?: boolean } = {}): string {
  const requireUiBundle = options.requireUiBundle ?? true;
  const bundle = !requireUiBundle || uiBundleExists();
  const browserReady = bundle && hasChromiumExecutable();
  const reason = !bundle
    ? "no UI bundle (run npm run build:ui)"
    : !browserReady
      ? "no Chromium for playwright-core"
      : "";
  if (reason) {
    console.warn(`${suiteName}: skipped — ${reason}`);
    if (process.env.CI) {
      describe(`${suiteName}: a browser to run in`, () => {
        it("has the required browser prerequisites", () => {
          throw new Error(`${suiteName} cannot run in CI: ${reason}.`);
        });
      });
    }
  }
  return reason;
}
