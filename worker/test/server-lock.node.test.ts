import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { acquireLock } from "../src/lock.js";

it("refuses a second process until the kernel releases the lock, even after SIGKILL", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lock-"));
  const child = spawn(process.execPath, ["-e", `
    const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
    db.exec("BEGIN EXCLUSIVE");
    process.stdout.write("ready");
    setInterval(() => {}, 1000);
  `, join(dir, "server.lock")]);
  try {
    await once(child.stdout, "data");
    expect(() => acquireLock(dir)).toThrow(/server.*already/i);
    const exit = once(child, "exit");
    child.kill("SIGKILL");
    await exit;
    acquireLock(dir)();
    expect(statSync(join(dir, "server.lock")).mode & 0o777).toBe(0o600);
    mkdirSync(join(dir, ".restoring"));
    expect(() => acquireLock(dir)).toThrow(/restore.*again/i);
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
