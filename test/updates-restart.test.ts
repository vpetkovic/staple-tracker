/**
 * Restarting a running server for an update, end to end: the packaged runtime under the installed
 * launcher, in a scratch home on ephemeral loopback ports. A "version" is this run's own package
 * with another version number written into it, and a broken one has a line put in front of it.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { connect, type AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { launchOpen } from "../src/commands/open.js";
import { updateConfig } from "../src/config/index.js";
import { openDb } from "../src/core/db.js";
import { workspaceSchemaState } from "../src/core/schema.js";
import { runLocalUpdate } from "../src/core/updates/engine.js";
import { readUpdateHistory } from "../src/core/updates/history.js";
import { restartAndVerifyServers } from "../src/core/updates/restart.js";
import { readUpdateState } from "../src/core/updates/state.js";
import { installRuntime, readCurrent, writeCurrent, type CurrentRuntime } from "../src/install/index.js";
import { probeHealth, readServerRecords, requestRestart, type ServerRecord } from "../src/ui/running-server.js";
import { startUiServer, type ServerRestart, type UiHandle } from "../src/ui/server.js";
import { bareEnv, freePort, removeDir, tempDir } from "./fixtures/characterize-support.js";
import { testPackageDir } from "./fixtures/package-payload.js";
import { testRegistry } from "./fixtures/update-registry.js";

const TOKEN = "restart-test-token";
const COMMIT: Record<string, string> = { "1.0.0": "a".repeat(40), "2.0.0": "b".repeat(40) };

let scratch: string;
let home: string;
let binDir: string;
const children: ChildProcess[] = [];

beforeEach(() => {
  scratch = tempDir("restart");
  home = join(scratch, "home");
  binDir = join(scratch, "bin");
  mkdirSync(home);
  writeFileSync(join(home, "ui-token"), `${TOKEN}\n`, { mode: 0o600 });
});

afterEach(() => {
  for (const child of children.splice(0)) {
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch {
      /* gone */
    }
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  removeDir(scratch);
});

/** The packaged runtime as `version`, running `prelude` before anything else when one is given. */
function payload(version: string, prelude = "", says = version): string {
  const dir = join(scratch, `payload-${version}`);
  cpSync(testPackageDir(), dir, { recursive: true });
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const real = pkg.version as string;
  const scripts = ["staple.mjs", ...readdirSync(join(dir, "chunks")).map((name) => join("chunks", name))];
  for (const name of scripts.filter((name) => name.endsWith(".mjs"))) {
    const path = join(dir, name);
    let source = readFileSync(path, "utf8").replaceAll(`"${real}"`, `"${says}"`);
    if (pkg.staple.commit) source = source.replaceAll(pkg.staple.commit, COMMIT[version]!);
    writeFileSync(path, source);
  }
  if (prelude !== "") {
    copyFileSync(join(dir, "staple.mjs"), join(dir, "real.mjs"));
    writeFileSync(join(dir, "staple.mjs"), `#!/usr/bin/env node\n${prelude}\nawait import("./real.mjs");\n`);
  }
  pkg.version = version;
  if (pkg.staple.commit) pkg.staple.commit = COMMIT[version];
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  return dir;
}

const install = (version: string, prelude?: string, says?: string) =>
  installRuntime({ home, binDir, from: payload(version, prelude, says) });

async function until<T>(read: () => T | null | undefined | Promise<T | null | undefined>, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** `staple open` started by `command`, and its record once it listens. */
async function serve(command: string[], env: Record<string, string> = {}) {
  const child = spawn(command[0]!, [...command.slice(1), "open", "--port", "0", "--no-browser"], {
    cwd: scratch, detached: true, stdio: ["ignore", "pipe", "pipe"], env: bareEnv({ STAPLE_HOME: home, HOME: scratch, ...env }),
  });
  children.push(child);
  let output = "";
  child.stdout!.on("data", (chunk) => (output += String(chunk)));
  child.stderr!.on("data", (chunk) => (output += String(chunk)));
  const record = await until(() => readServerRecords(home)[0]).catch(() => { throw new Error("no server: " + output); });
  return { child, record, output: () => output };
}

const launcher = () => [join(binDir, "staple")];
const parentOf = (pid: number) => Number(spawnSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" }).stdout);

/** Quick enough for a test and long enough for a real server to start under load. */
const TIMING = { timeoutMs: 12_000, pollMs: 50 };

describe("restarting the servers of a home", () => {
  it("moves a supervised server to the selected runtime on its own port, under the same launcher pid", async () => {
    install("1.0.0");
    const { child, record: before, output } = await serve(launcher());
    expect(before).toMatchObject({ version: "1.0.0", mode: "hub" });
    expect(parentOf(before.pid)).toBe(child.pid);

    install("2.0.0");
    expect(await restartAndVerifyServers({ home, binDir, ...TIMING })).toEqual({ outcome: "restarted", warnings: [] });

    const after = await until(() => readServerRecords(home)[0]);
    // `--port 0` names no port, and the server is still where its pages left it.
    expect(after).toMatchObject({ version: "2.0.0", port: before.port });
    expect(after.pid).not.toBe(before.pid);
    expect(parentOf(after.pid)).toBe(child.pid);
    expect(child.exitCode).toBeNull();
    expect(output()).not.toContain("in use");
    // Health let it open its databases, so the page works.
    const page = await fetch(`http://127.0.0.1:${after.port}/api/bootstrap`, { headers: { "x-staple-token": TOKEN } });
    expect(page.status).toBe(200);

    // Nothing left to do: the server already runs what is selected.
    expect((await restartAndVerifyServers({ home, binDir, ...TIMING })).outcome).toBe("skipped");
    expect(readServerRecords(home)[0]!.pid).toBe(after.pid);
  }, 60_000);

  it.each([
    ["crashes", "process.exit(1);", undefined],
    ["answers as another version", "", "9.9.9"],
  ])("rolls back once when the new runtime %s, and brings the server back", async (_how, prelude, says) => {
    install("1.0.0");
    const { child, record: before } = await serve(launcher());
    install("2.0.0", prelude, says);

    const result = await restartAndVerifyServers({ home, binDir, ...TIMING, timeoutMs: 4_000 });
    expect(result).toMatchObject({
      outcome: "rolled_back", rolledBackTo: "1.0.0", error: `Staple 2.0.0 failed its health check on port ${before.port}.`,
    });
    expect(readCurrent(home)).toMatchObject({ version: "1.0.0", previousVersion: "2.0.0" });
    const [after] = readServerRecords(home);
    expect(after).toMatchObject({ version: "1.0.0", port: before.port });
    expect(parentOf(after!.pid)).toBe(child.pid);
  }, 60_000);

  it("stops after one rollback when the previous runtime fails too", async () => {
    install("1.0.0", 'if (process.env.STAPLE_UPDATE_RESTART === "1") process.exit(1);');
    const { child } = await serve(launcher(), { STAPLE_UPDATE_ROLLBACK_WINDOW_MS: "6000" });
    install("2.0.0", "process.exit(1);");
    const exited = once(child, "exit");

    const result = await restartAndVerifyServers({ home, binDir, ...TIMING, timeoutMs: 2_000 });
    expect(result).toMatchObject({ outcome: "rolled_back", rolledBackTo: "1.0.0" });
    expect((result as { error: string }).error).toMatch(/2\.0\.0 failed.*1\.0\.0 was restored and failed.*staple install status/);
    // Rolled back once: a second one would have selected 2.0.0 again.
    expect(readCurrent(home)).toMatchObject({ version: "1.0.0", previousVersion: "2.0.0" });
    expect(await exited).toEqual([1, null]);
  }, 60_000);

  it("says so when there is no previous runtime to go back to", async () => {
    install("1.0.0");
    await serve(launcher());
    install("2.0.0", "process.exit(1);");
    writeCurrent(home, { ...(readCurrent(home) as CurrentRuntime), previousVersion: null });
    const result = await restartAndVerifyServers({ home, binDir, ...TIMING, timeoutMs: 1_000 });
    expect(result.outcome).toBe("failed");
    expect((result as { error: string }).error).toMatch(/could not be rolled back.*staple install status/);
    expect(readCurrent(home)!.version).toBe("2.0.0");
  }, 60_000);

  it.skipIf(typeof process.execve !== "function")("replaces a server in place when no launcher supervises it", async () => {
    install("1.0.0");
    const { child, record: before } = await serve([process.execPath, join(home, "runtime/versions/1.0.0/staple.mjs")]);
    expect(before.pid).toBe(child.pid);
    install("2.0.0");
    expect(await restartAndVerifyServers({ home, binDir, ...TIMING })).toEqual({ outcome: "restarted", warnings: [] });
    expect(await until(() => readServerRecords(home)[0])).toMatchObject({ version: "2.0.0", port: before.port, pid: child.pid });
  }, 60_000);

  it("leaves a server that cannot restart itself running and says what to do", async () => {
    install("2.0.0");
    // A package run from elsewhere, as npx does, is not one of this home's runtimes.
    const { child, record } = await serve([process.execPath, join(payload("1.0.0"), "staple.mjs")]);
    const result = await restartAndVerifyServers({ home, binDir, ...TIMING });
    expect(result).toEqual({
      outcome: "skipped",
      warnings: [`Restart Staple to finish: the server on port ${record.port} (pid ${child.pid}) still runs 1.0.0.`],
    });
    expect(await probeHealth(record.port, TOKEN)).toMatchObject({ pid: child.pid, version: "1.0.0" });
  }, 60_000);

  it("touches no server whose health answer is not the recorded one's", async () => {
    install("2.0.0");
    const posts: string[] = [];
    let health: { status: number; body: unknown } = { status: 401, body: {} };
    const { server, port } = await holdPort(0, (method) => {
      if (method === "POST") posts.push(method);
      return health;
    });
    onTestFinished(() => void server.close());
    mkdirSync(join(home, "runtime/servers"), { recursive: true });
    const record: ServerRecord = { pid: process.pid, port, mode: "hub", version: "1.0.0", commit: null, channel: "stable", startedAt: "x" };
    writeFileSync(join(home, "runtime/servers", `${process.pid}.json`), JSON.stringify(record));
    expect((await restartAndVerifyServers({ home, binDir, ...TIMING })).outcome).toBe("skipped");
    health = { status: 200, body: { app: "staple", version: "1.0.0", mode: "hub", pid: 4242, startedAt: "x" } };
    expect((await restartAndVerifyServers({ home, binDir, ...TIMING })).outcome).toBe("skipped");
    expect(posts).toEqual([]);
  });
});

/** Something listening on a port, answering every request with `answer`. */
async function holdPort(port: number, answer: (method: string) => { status: number; body: unknown } = () => ({ status: 200, body: {} })): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    const { status, body } = answer(req.method ?? "GET");
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return { server, port: (server.address() as AddressInfo).port };
}

describe("the update engine's restart phase", () => {
  async function release(prelude: string) {
    const from = payload("2.0.0", prelude);
    const pkg = JSON.parse(readFileSync(join(from, "package.json"), "utf8"));
    pkg.staple.channel = "stable";
    writeFileSync(join(from, "package.json"), JSON.stringify(pkg));
    const packing = join(scratch, "packing");
    removeDir(packing);
    cpSync(from, join(packing, "package"), { recursive: true });
    const packed = spawnSync("tar", ["-czf", "-", "package"], { cwd: packing, maxBuffer: 50 * 1024 * 1024 });
    const registry = await testRegistry((_, res) => res.end(packed.stdout));
    updateConfig(home, { updates: { requireSignatures: false } });
    const { hubSchema, workspaceSchema, commit } = pkg.staple;
    return {
      home, binDir, loopbackRegistry: registry.loopbackRegistry, skillOptions: false as const,
      current: { version: "1.0.0", channel: "stable" as const }, entrypoint: join(home, "runtime/versions/1.0.0/staple.mjs"),
      release: {
        version: "2.0.0", channel: "stable" as const, hubSchema, workspaceSchema, commit,
        dist: { integrity: "sha512-" + createHash("sha512").update(packed.stdout).digest("base64") },
      },
    };
  }

  it("restarts and verifies by default, and records the rollback for history and the recovery strip", async () => {
    install("1.0.0");
    const { record } = await serve(launcher());
    const options = await release("process.exit(1);");
    const onRestart = () => restartAndVerifyServers({ home, binDir, ...TIMING, timeoutMs: 3_000 });
    expect(await runLocalUpdate({ ...options, onRestart })).toMatchObject({ outcome: "rolled_back", rolledBackTo: "1.0.0" });
    expect(await probeHealth(record.port, TOKEN)).toMatchObject({ version: "1.0.0" });
    const [row] = readUpdateHistory(home);
    expect(row).toMatchObject({ outcome: "rolled_back", rolledBackTo: "1.0.0", phaseFailed: "restart", migratedWorkspaces: [] });
    expect(readUpdateState(home).lastRollback).toEqual({
      updateId: row!.id, at: row!.at, failedVersion: "2.0.0", rolledBackTo: "1.0.0", error: row!.error, migratedWorkspaces: [],
    });

    // The same release, repaired: installed by the default phase, and the strip has nothing left to say.
    removeDir(join(scratch, "payload-2.0.0"));
    expect((await runLocalUpdate(await release(""))).outcome).toBe("installed");
    expect(await probeHealth(record.port, TOKEN)).toMatchObject({ version: "2.0.0" });
    expect(readUpdateState(home).lastRollback).toBeNull();
  }, 90_000);

  it("leaves servers alone with restart: false", async () => {
    install("1.0.0");
    const { record } = await serve(launcher());
    expect((await runLocalUpdate({ ...(await release("")), restart: false })).outcome).toBe("installed");
    expect(readCurrent(home)!.version).toBe("2.0.0");
    expect(await probeHealth(record.port, TOKEN)).toMatchObject({ version: "1.0.0", pid: record.pid });
  }, 60_000);
});

describe("POST /api/update/restart", () => {
  const handles: UiHandle[] = [];
  afterEach(() => handles.splice(0).forEach((handle) => handle.close()));

  async function server(restart?: ServerRestart) {
    vi.stubEnv("STAPLE_HOME", home);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const handle = startUiServer({ port: 0, hub: true, token: TOKEN, discoverPullRequests: false, ...(restart ? { restart } : {}) });
    handles.push(handle);
    if (!handle.server.listening) await once(handle.server, "listening");
    const { port } = handle.server.address() as AddressInfo;
    const post = (body: unknown, headers: Record<string, string> = { "x-staple-token": TOKEN }, query = "") =>
      fetch(`http://127.0.0.1:${port}/api/update/restart${query}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
    return { handle, port, post };
  }

  it("answers, stands announced for a moment, then stops accepting and ends the process", async () => {
    const end = vi.fn();
    const { handle, port, post } = await server({ supervised: true, plan: () => end, graceMs: 200 });
    const announcement = { targetVersion: "2.0.0", targetCommit: "b".repeat(40), startedAt: "2026-01-01T00:00:00.000Z" };
    const res = await post(announcement);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, supervised: true, restarting: true, pid: process.pid });
    expect(handle.restartAnnounced()).toEqual(announcement);
    // Still answering, so an open page hears about it. Asking again changes nothing.
    expect(await requestRestart(port, TOKEN, { ...announcement, targetVersion: "3.0.0" })).toMatchObject({ restarting: true });
    expect(handle.restartAnnounced()!.targetVersion).toBe("2.0.0");
    expect(end).not.toHaveBeenCalled();
    await until(() => end.mock.calls.length > 0);
    expect(await probeHealth(port, TOKEN)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(end).toHaveBeenCalledOnce();
  });

  it("does not end the process once the server is closed while the announcement stands", async () => {
    const end = vi.fn();
    const { handle, post } = await server({ supervised: true, plan: () => end, graceMs: 100 });
    expect((await post({ targetVersion: "2.0.0" })).status).toBe(202);
    handle.close();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(end).not.toHaveBeenCalled();
  });

  it("does not end the process once the server is closed while requests drain", async () => {
    const end = vi.fn();
    const { handle, port, post } = await server({ supervised: true, plan: () => end, graceMs: 50 });
    // A request whose body never arrives, so the drain has something to wait for.
    const held = connect(port, "127.0.0.1").on("error", () => {});
    onTestFinished(() => void held.destroy());
    held.write(`POST /api/update/restart HTTP/1.1\r\nhost: 127.0.0.1\r\nx-staple-token: ${TOKEN}\r\ncontent-length: 10\r\n\r\n`);
    await once(handle.server, "request");
    expect((await post({ targetVersion: "2.0.0" })).status).toBe(202);
    await until(() => !handle.server.listening);
    expect(end).not.toHaveBeenCalled();
    handle.close();
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    expect(end).not.toHaveBeenCalled();
  });

  it("announces nothing and keeps serving when it cannot restart itself", async () => {
    const { handle, port, post } = await server();
    const res = await post({ targetVersion: "2.0.0" });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, supervised: false, restarting: false, pid: process.pid });
    expect(handle.restartAnnounced()).toBeNull();
    expect(await probeHealth(port, TOKEN)).not.toBeNull();
  });

  it("takes the token in the header, from this computer, with a version", async () => {
    const end = vi.fn();
    const { handle, port, post } = await server({ supervised: true, plan: () => end, graceMs: 0 });
    const good = { targetVersion: "2.0.0" };
    const token = { "x-staple-token": TOKEN };
    expect((await post(good, {})).status).toBe(401);
    expect((await post(good, {}, `?token=${TOKEN}`)).status).toBe(403);
    expect((await post(good, { ...token, "x-forwarded-for": "100.64.0.2" })).status).toBe(403);
    expect((await post(good, { ...token, "x-staple-page-origin": "https://box.example.ts.net" })).status).toBe(403);
    expect((await post(good, { ...token, origin: "https://box.example.ts.net" })).status).toBe(403);
    for (const body of ["{", "null", {}, { targetVersion: 2 }, { targetVersion: "2.0.0", targetCommit: 5 }]) {
      expect((await post(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await fetch(`http://127.0.0.1:${port}/api/update/restart`, { headers: token })).status).toBe(405);
    expect(handle.restartAnnounced()).toBeNull();
    expect(end).not.toHaveBeenCalled();
  });
});

describe("a server that takes over after an update", () => {
  it("opens no database until its health has been asked for", async () => {
    const db = join(scratch, "workspace.db");
    copyFileSync("test/fixtures/schema/workspace-v1.sqlite", db);
    const schema = () => {
      const handle = openDb(db);
      try { return workspaceSchemaState(handle).current; } finally { handle.close(); }
    };
    expect(schema()).toBe(1);
    vi.stubEnv("STAPLE_HOME", home);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const handle = startUiServer({ port: 0, hub: false, db, token: TOKEN, discoverPullRequests: false, afterUpdate: true });
    onTestFinished(() => handle.close());
    await once(handle.server, "listening");
    const { port } = handle.server.address() as AddressInfo;
    const poll = () => fetch(`http://127.0.0.1:${port}/api/poll`, { headers: { "x-staple-token": TOKEN } });
    expect((await poll()).status).toBe(503);
    expect(schema()).toBe(1);
    expect(existsSync(join(home, "hub.db"))).toBe(false);
    expect(await probeHealth(port, TOKEN)).toMatchObject({ version: expect.any(String), commit: null, channel: "dev" });
    expect((await poll()).status).toBe(200);
    expect(schema()).toBeGreaterThan(1);
  });

  it("waits for the port the server it replaces had, takes no other and opens no browser", async () => {
    vi.stubEnv("STAPLE_HOME", home);
    vi.stubEnv("STAPLE_UPDATE_RESTART", "1");
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { server, port } = await holdPort(0);
    const openBrowser = vi.fn();
    const handle = await launchOpen(
      { hub: true, explicitPort: null, configPort: port, browser: true, noBrowser: false, token: TOKEN },
      { interactive: true, display: true, openBrowser },
    );
    onTestFinished(() => handle?.close());
    // Taken off the environment, so nothing this server starts believes it too.
    expect(process.env.STAPLE_UPDATE_RESTART).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(handle!.server.listening).toBe(false);
    server.close();
    await until(() => handle!.server.listening);
    expect((handle!.server.address() as AddressInfo).port).toBe(port);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(openBrowser).not.toHaveBeenCalled();
  });

  it("gives up when the port stays taken", async () => {
    const { server, port } = await holdPort(await freePort());
    onTestFinished(() => void server.close());
    const child = spawn(process.execPath, [join(testPackageDir(), "staple.mjs"), "open", "--no-browser"], {
      cwd: scratch, detached: true, stdio: ["ignore", "pipe", "pipe"],
      env: bareEnv({ STAPLE_HOME: home, HOME: scratch, STAPLE_UPDATE_RESTART: "1", STAPLE_UPDATE_REBIND_MS: "600" }),
    });
    children.push(child);
    // An implicit port, which a first start would give up for a free one.
    updateConfig(home, { port });
    let stderr = "";
    child.stderr!.on("data", (chunk) => (stderr += String(chunk)));
    expect(await once(child, "exit")).toEqual([4, null]);
    expect(stderr).toContain(`port ${port} is already in use`);
  }, 30_000);
});
