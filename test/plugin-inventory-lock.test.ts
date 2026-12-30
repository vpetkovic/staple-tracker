import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { waitForFileLock } from "../src/core/file-lock.js";

it("bounds mutation waits and acquires a released lock", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inventory-lock-"));
  const path = join(dir, "test.lock");
  try {
    const lock = await waitForFileLock(path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    await expect(waitForFileLock(path, 30)).rejects.toMatchObject({ code: "conflict" });
    setTimeout(lock.release, 10);
    (await waitForFileLock(path)).release();
  } finally { rmSync(dir, { recursive: true }); }
});
