import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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

it.runIf(["linux", "darwin"].includes(process.platform))("tells a process that reused a pid from the live owner, whatever the clock says", async () => {
  const module = pathToFileURL("src/core/file-lock.ts").href;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `import { acquireFileLock } from ${JSON.stringify(module)}; acquireFileLock(${JSON.stringify(path)}); console.log("held"); setInterval(() => {}, 1000);`],
  { stdio: ["ignore", "pipe", "inherit"] });
  try {
    await once(child.stdout, "data");
    const held = { pid: child.pid, host: hostname() };
    const contents = JSON.parse(readFileSync(path, "utf8"));
    // The clock moved a day forward since the lock was written.
    const old = new Date(Date.now() - 86400000);
    utimesSync(path, old, old);
    expect(acquireFileLock(path)).toEqual({ heldBy: held });
    // A lock from an older Staple names no start. A live pid keeps it.
    writeFileSync(path, JSON.stringify({ ...contents, start: undefined }));
    expect(acquireFileLock(path)).toEqual({ heldBy: held });
    const reused = JSON.stringify({ ...contents, start: "earlier" });
    writeFileSync(path, reused);
    expect(inspectFileLock(path)).toEqual({ ...held, stale: true });
    expect(readFileSync(path, "utf8")).toBe(reused);
    take().release();
  } finally { child.kill(); }
});
