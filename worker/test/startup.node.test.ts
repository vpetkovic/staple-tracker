import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runCommand } from "../src/commands.js";
import { serverConfig, requireNode } from "../src/config.js";
import { acquireLock } from "../src/lock.js";

it("defaults to loopback and selfhost without changing the supplied settings", () => {
  const settings = Object.freeze({ DATA_DIR: "/srv/sync" });
  expect(serverConfig(settings)).toMatchObject({
    host: "127.0.0.1", port: 8787, dataDir: "/srv/sync", plan: "selfhost", blobStore: "fs", trustProxy: false,
  });
  expect(serverConfig({ HOST: "0.0.0.0", PORT: "9001", TRUST_PROXY: "1", READ_ONLY: "1", PLAN: "free" }))
    .toMatchObject({ host: "0.0.0.0", port: 9001, trustProxy: true, readOnly: "1", plan: "free" });
  expect(() => serverConfig({ BLOB_STORE: "s3" })).toThrow("S3_ENDPOINT");
  expect(() => serverConfig({ BLOB_STORE: "unknown" })).toThrow("BLOB_STORE");
  for (const port of ["", "0", "65536", "1.1", "1e3", "-1"]) {
    expect(() => serverConfig({ PORT: port })).toThrow("PORT");
  }
  expect(() => requireNode("22.15.1")).toThrow("Node 22.16");
  expect(() => requireNode("22.16.0")).not.toThrow();
  expect(() => requireNode("24.0.0")).not.toThrow();
});

it("locks a separate private file and releases it without removing it", () => {
  const parent = mkdtempSync(join(tmpdir(), "sync-lock-"));
  const dir = join(parent, "data");
  try {
    const release = acquireLock(dir);
    try {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(join(dir, "server.lock")).mode & 0o777).toBe(0o600);
      expect(() => acquireLock(dir)).toThrow("already");
    } finally {
      release();
    }
    acquireLock(dir)();
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});


it("refuses an unknown command without repeating untrusted arguments", async () => {
  await expect(runCommand(serverConfig({}), ["private"])).rejects.toThrow(/^Unknown operator command\. Run without arguments to start the sync service\.$/);
});

it("accepts the same boolean spellings for the freeze and proxy and rejects mistakes", () => {
  for (const setting of [undefined, "", "  ", "0", " False ", "NO", "Off"]) {
    expect(serverConfig({ READ_ONLY: setting, TRUST_PROXY: setting }).trustProxy).toBe(false);
  }
  for (const setting of ["1", "true", " YES ", "On"]) {
    expect(serverConfig({ READ_ONLY: setting, TRUST_PROXY: setting }).trustProxy).toBe(true);
  }
  for (const name of ["READ_ONLY", "TRUST_PROXY"]) {
    expect(() => serverConfig({ [name]: "typo" })).toThrow(new RegExp(name + ".*true.*false"));
  }
});
