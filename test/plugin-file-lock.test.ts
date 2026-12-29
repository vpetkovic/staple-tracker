import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { acquireFileLock, inspectFileLock } from "../src/core/file-lock.js";
import { hostFingerprint } from "../src/core/host-id.js";

let dir: string, path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lock-owner-"));
  path = join(dir, "writer.lock");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function take() {
  const lock = acquireFileLock(path);
  if (!("release" in lock)) throw Error("Lock was held");
  return lock;
}

it("reclaims our recycled pid and its takeover guard, but never a live hold or its successor", () => {
  const dead = JSON.stringify({ pid: process.pid, host: hostname() });
  writeFileSync(path, dead);
  writeFileSync(path + ".takeover", dead);
  const first = take();
  expect(acquireFileLock(path)).toEqual({ heldBy: { pid: process.pid, host: hostname() } });
  expect(inspectFileLock(path)).toEqual({ pid: process.pid, host: hostname(), stale: false });
  first.release();
  const second = take();
  first.release();
  expect(acquireFileLock(path)).toHaveProperty("heldBy");
  second.release();
  expect(inspectFileLock(path)).toBeUndefined();
});

it("recognizes the same machine after a hostname change without stealing another machine's lock", () => {
  const pid = spawnSync(process.execPath, ["-e", ""]).pid!;
  for (const hostId of [undefined, "other", hostFingerprint()]) {
    const contents = JSON.stringify({ pid, host: "former-hostname", hostId });
    writeFileSync(path, contents);
    if (hostId === hostFingerprint()) {
      const lock = take();
      expect(JSON.parse(readFileSync(path, "utf8")).hostId).toBe(hostId);
      lock.release();
    } else expect(acquireFileLock(path)).toHaveProperty("heldBy");
  }
});

it.runIf(["linux", "darwin"].includes(process.platform))("sees a new process at an old pid while preserving live legacy locks", () => {
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"]);
  try {
    const contents = JSON.stringify({ pid: child.pid, host: hostname() });
    writeFileSync(path, contents);
    expect(acquireFileLock(path)).toHaveProperty("heldBy");
    const old = new Date(Date.now() - 86400000);
    utimesSync(path, old, old);
    expect(inspectFileLock(path)).toEqual({ pid: child.pid, host: hostname(), stale: true });
    expect(readFileSync(path, "utf8")).toBe(contents);
    take().release();
  } finally { child.kill(); }
});
