/**
 * A page for every workspace that is already running: `GET /api/health`, the server records in
 * the staple home, `staple open` opening the browser on the running server instead of starting
 * a second one, and a one-workspace page's door to it (`/api/bootstrap` `allWorkspaces`).
 *
 * Every server here binds an ephemeral loopback port, every home is a scratch one, and no
 * browser is launched: the opener is injected, or `xdg-open` is a script on PATH that writes
 * down the address it was given.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { hostname } from "node:os";
import { join } from "node:path";
import { freePort, removeDir, runCliAt, runCliAtAsync, spawnStaple, CLI_ENTRY, tempDir } from "./fixtures/characterize-support.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import {
  STAPLE_RELEASE,
  findAllWorkspacesServer,
  listenerUids,
  probeHealth,
  readServerRecords,
  removeServerRecord,
  serverRecordDir,
  writeServerRecord,
} from "../src/ui/running-server.js";
import { launchOpen, versionMismatchNotice, type OpenOptions } from "../src/commands/open.js";

const TOKEN = "running-server-test-token";

let scratch: string;
let home: string;
let repo: string;
const previous = { cwd: process.cwd(), home: process.env.STAPLE_HOME };
const servers: Array<{ close(): void }> = [];

/** Polled, not `once("listening")`: a busy implicit port emits `error` first, and the open falls back. */
async function listening(handle: UiHandle): Promise<number> {
  const deadline = Date.now() + 10_000;
  while (!handle.server.listening && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
  const address = handle.server.address();
  return typeof address === "object" && address ? address.port : 0;
}

async function hub(token = TOKEN): Promise<{ handle: UiHandle; port: number }> {
  const handle = startUiServer({ port: 0, hub: true, token, discoverPullRequests: false });
  servers.push(handle);
  return { handle, port: await listening(handle) };
}

async function single(token = TOKEN): Promise<{ handle: UiHandle; port: number }> {
  const handle = startUiServer({ port: 0, hub: false, db: join(repo, ".staple", "staple.db"), token, discoverPullRequests: false });
  servers.push(handle);
  return { handle, port: await listening(handle) };
}

/** A loopback server that answers every request with `answer`, or never when it is null. */
async function fake(answer: ((path: string, token: string | undefined) => { status: number; body: string }) | null): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    if (answer === null) return; // hold the request open: the probe's timeout has to end it
    const reply = answer(req.url ?? "/", typeof req.headers["x-staple-token"] === "string" ? req.headers["x-staple-token"] : undefined);
    res.writeHead(reply.status, { "content-type": "application/json" });
    res.end(reply.body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  servers.push({ close: () => (server.closeAllConnections(), server.close()) });
  return { server, port: (server.address() as { port: number }).port };
}

function health(version: string, mode: "hub" | "workspace" = "hub"): string {
  return JSON.stringify({ app: "staple", version, mode, pid: 4242, host: { name: "box", remote: false }, startedAt: "2026-12-15T00:00:00.000Z" });
}

function options(patch: Partial<OpenOptions>): OpenOptions {
  return { hub: false, explicitPort: null, configPort: 1, browser: true, noBrowser: false, token: TOKEN, ...patch };
}

const AT_A_TERMINAL = { interactive: true, display: true };

beforeAll(() => {
  scratch = tempDir("running-server");
  home = join(scratch, "home");
  repo = join(scratch, "acme-app");
  mkdirSync(repo, { recursive: true });
  expect(runCliAt(repo, ["init"], { STAPLE_HOME: home }).status).toBe(0);
  process.env.STAPLE_HOME = home;
}, 60_000);

afterEach(() => {
  for (const server of servers.splice(0)) {
    try {
      server.close();
    } catch {
      /* closed */
    }
  }
  removeDir(serverRecordDir(home));
  vi.restoreAllMocks();
  process.chdir(previous.cwd);
});

afterAll(() => {
  if (previous.home === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = previous.home;
  removeDir(scratch);
});

describe("GET /api/health", () => {
  it("says which program, release, page and process answers, behind the token, GET only", async () => {
    const { port } = await hub();
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { "x-staple-token": TOKEN } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({
      app: "staple",
      version: STAPLE_RELEASE,
      commit: null,
      channel: "dev",
      mode: "hub",
      pid: process.pid,
      host: { name: hostname(), remote: false },
      startedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    });
    expect((await fetch(`http://127.0.0.1:${port}/api/health`)).status).toBe(401);
    expect((await fetch(`http://127.0.0.1:${port}/api/health`, { method: "POST", headers: { "x-staple-token": TOKEN } })).status).toBe(405);
    // A page open from another device is told so, as /api/bootstrap tells it.
    const remote = await fetch(`http://127.0.0.1:${port}/api/health`, {
      headers: { "x-staple-token": TOKEN, "x-staple-page-origin": "https://box.example.ts.net" },
    });
    expect(((await remote.json()) as { host: unknown }).host).toEqual({ name: hostname(), remote: true });
  });

  it("opens no database: it answers while every database it would serve is unreadable", async () => {
    const broken = join(scratch, "broken");
    mkdirSync(join(broken, ".staple"), { recursive: true });
    const db = join(broken, ".staple", "staple.db");
    writeFileSync(db, "this is not a database\n");
    const handle = startUiServer({ port: 0, hub: false, db, token: TOKEN, discoverPullRequests: false });
    servers.push(handle);
    const port = await listening(handle);
    const headers = { "x-staple-token": TOKEN };
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { headers });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { mode: string }).mode).toBe("workspace");
    // The same server cannot boot a page: what health did not touch is broken.
    expect((await fetch(`http://127.0.0.1:${port}/api/bootstrap`, { headers })).status).toBeGreaterThanOrEqual(400);
  });
});

describe("probing a port", () => {
  it("is null when nothing listens, when the token is another home's, and when it is not staple", async () => {
    const closed = await freePort();
    expect(await probeHealth(closed, TOKEN)).toBeNull();
    const { port } = await hub("another-homes-token");
    expect(await probeHealth(port, TOKEN)).toBeNull();
    const other = await fake(() => ({ status: 200, body: JSON.stringify({ ok: true }) }));
    expect(await probeHealth(other.port, TOKEN)).toBeNull();
    const html = await fake(() => ({ status: 200, body: "<!doctype html>" }));
    expect(await probeHealth(html.port, TOKEN)).toBeNull();
  });

  it("gives up after 500ms on a port that never answers", async () => {
    const silent = await fake(null);
    const started = Date.now();
    expect(await probeHealth(silent.port, TOKEN)).toBeNull();
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(450);
    expect(took).toBeLessThan(2_000);
  });

  it("finds a page for every workspace, on the given port first, then on the recorded ones", async () => {
    const { port } = await hub();
    expect(await findAllWorkspacesServer({ home, token: TOKEN, ports: [port] })).toMatchObject({ port, health: { mode: "hub" } });
    // Not given, not recorded: not found.
    expect(await findAllWorkspacesServer({ home, token: TOKEN, ports: [await freePort()] })).toBeNull();
    writeServerRecord(home, { pid: process.pid, port, mode: "hub", version: STAPLE_RELEASE, commit: null, channel: "dev", startedAt: "x" });
    expect(await findAllWorkspacesServer({ home, token: TOKEN, ports: [await freePort()] })).toMatchObject({ port });
    // An explicit port asks that port only.
    expect(await findAllWorkspacesServer({ home, token: TOKEN, ports: [await freePort()], records: false })).toBeNull();
  });

  it("asks every port at once, so hung ports cost one timeout, not one each", async () => {
    const first = await fake(null);
    const second = await fake(null);
    const { port } = await hub();
    const started = Date.now();
    expect(await findAllWorkspacesServer({ home, token: TOKEN, ports: [first.port, second.port, port] })).toMatchObject({ port });
    expect(Date.now() - started).toBeLessThan(900);
  });

  it("reads who listens on a loopback port from /proc/net/tcp, so the token never goes to another user's", () => {
    const table = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 0100007F:1130 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 1 1 0 0 0",
      "   1: 00000000:1131 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 2 1 0 0 0",
      "   2: 0100007F:1130 0100007F:9C40 01 00000000:00000000 00:00000000 00000000  1002        0 3 1 0 0 0",
      "   3: 0200A8C0:1130 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1003        0 4 1 0 0 0",
    ].join("\n");
    expect(listenerUids(table, 4400)).toEqual([1000]); // listening on loopback; not the connection, not another address
    expect(listenerUids(table, 4401)).toEqual([1001]); // listening on every address
    expect(listenerUids(table, 4402)).toEqual([]);
  });

  it("never counts a one-workspace page", async () => {
    const { port } = await single();
    expect(await probeHealth(port, TOKEN)).toMatchObject({ mode: "workspace" });
    expect(await findAllWorkspacesServer({ home, token: TOKEN, ports: [port] })).toBeNull();
  });
});

describe("server records", () => {
  it("are read only while their process lives, pruned by the next writer, and removed by their own", () => {
    const dead = 2 ** 30; // above any pid_max
    writeServerRecord(home, { pid: process.pid, port: 5001, mode: "hub", version: "1.0.0", commit: null, channel: "dev", startedAt: "a" });
    writeFileSync(join(serverRecordDir(home), `${dead}.json`), JSON.stringify({ pid: dead, port: 5002, mode: "hub", version: "1.0.0", startedAt: "b" }));
    writeFileSync(join(serverRecordDir(home), "garbage.json"), "{");
    expect(readServerRecords(home)).toEqual([{ pid: process.pid, port: 5001, mode: "hub", version: "1.0.0", commit: null, channel: "dev", startedAt: "a" }]);
    // Reading wrote nothing: the stale record is still there.
    expect(existsSync(join(serverRecordDir(home), `${dead}.json`))).toBe(true);
    writeServerRecord(home, { pid: process.pid, port: 5003, mode: "hub", version: "1.0.0", commit: null, channel: "dev", startedAt: "c" });
    expect(existsSync(join(serverRecordDir(home), `${dead}.json`))).toBe(false);
    expect(readServerRecords(home)).toMatchObject([{ port: 5003 }]);
    removeServerRecord(home, process.pid);
    expect(readServerRecords(home)).toEqual([]);
  });

  it("are written by `staple open` once it listens, private to this user, and removed when it stops", async () => {
    const proc = spawnStaple(CLI_ENTRY, ["open", "--port", "0", "--no-browser"], { cwd: repo, env: { STAPLE_HOME: home } });
    try {
      expect(await proc.waitFor((out) => /at http:\/\/localhost:\d+/.test(out), 25_000)).toBe(true);
      const port = Number(/localhost:(\d+)/.exec(proc.stdout())![1]);
      const deadline = Date.now() + 5_000;
      while (readServerRecords(home).length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
      const records = readServerRecords(home);
      expect(records).toEqual([{ pid: expect.any(Number), port, mode: "hub", version: STAPLE_RELEASE, commit: null, channel: "dev", startedAt: expect.any(String) }]);
      const file = join(serverRecordDir(home), `${records[0]!.pid}.json`);
      if (process.platform !== "win32") expect((await import("node:fs")).statSync(file).mode & 0o777).toBe(0o600);
      proc.kill("SIGTERM");
      expect(await proc.waitForExit(20_000)).toBe(143);
      expect(readdirSync(serverRecordDir(home))).toEqual([]);
    } finally {
      proc.kill("SIGKILL");
    }
  }, 60_000);
});

describe("staple open with a page for every workspace already running", () => {
  it("opens the browser on it at the workspace it was started in, and starts nothing", async () => {
    const { port } = await hub();
    process.chdir(repo);
    const opened: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const handle = await launchOpen(options({ configPort: port }), { ...AT_A_TERMINAL, openBrowser: (url) => opened.push(url) });
    expect(handle).toBeNull();
    expect(opened).toEqual([`http://localhost:${port}/?ws=acme-app`]);
    expect(log.mock.calls.map((call) => String(call[0])).join("\n")).toContain(
      `every workspace is already open at http://localhost:${port}/?ws=acme-app (pid ${process.pid}); opening it there.`,
    );
  });

  it("finds it through the records when it is not on the configured port", async () => {
    const { port } = await hub();
    writeServerRecord(home, { pid: process.pid, port, mode: "hub", version: STAPLE_RELEASE, commit: null, channel: "dev", startedAt: "x" });
    const opened: string[] = [];
    vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await launchOpen(options({ configPort: await freePort(), ws: "acme-app" }), { ...AT_A_TERMINAL, openBrowser: (url) => opened.push(url) })).toBeNull();
    expect(opened).toEqual([`http://localhost:${port}/?ws=acme-app`]);
  });

  it("says so when the running page is another release, and still opens it", async () => {
    const other = await fake((path, token) =>
      path === "/api/health" && token === TOKEN ? { status: 200, body: health("9.9.9") } : { status: 401, body: "{}" },
    );
    const opened: string[] = [];
    vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await launchOpen(options({ configPort: other.port, ws: "acme-app" }), { ...AT_A_TERMINAL, openBrowser: (url) => opened.push(url) })).toBeNull();
    expect(opened).toEqual([`http://localhost:${other.port}/?ws=acme-app`]);
    expect(error.mock.calls.map((call) => String(call[0]))).toContain(versionMismatchNotice("9.9.9", STAPLE_RELEASE));
    expect(versionMismatchNotice("9.9.9", "1.0.0")).toBe(
      "staple ui — the running page is staple 9.9.9, and this is staple 1.0.0. It opens as it is; " +
        "restart it to run 1.0.0, or pass --new to start a second page on 1.0.0.",
    );
  });

  it("at a terminal with no display, says where the running page is and starts nothing", async () => {
    const { port } = await hub();
    const opened: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await launchOpen(options({ configPort: port, ws: "acme-app", browser: false }), { interactive: true, display: false, openBrowser: (url) => opened.push(url) })).toBeNull();
    expect(opened).toEqual([]);
    expect(String(log.mock.calls[0]?.[0])).toBe(
      `staple ui — every workspace is already open at http://localhost:${port}/?ws=acme-app (pid ${process.pid}); not opening a browser (no graphical display detected).`,
    );
  });

  it("starts its own server with --new, with --no-browser, with --single, from a pipe, and when the running one is another home's", async () => {
    const { port } = await hub();
    const foreign = await hub("another-homes-token");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cases: Array<[string, Partial<OpenOptions>]> = [
      ["--new", { configPort: port, fresh: true }],
      ["--no-browser", { configPort: port, noBrowser: true, browser: false }],
      ["--single", { configPort: port, single: true }],
      ["another home", { configPort: foreign.port }],
      ["--port 0", { configPort: port, explicitPort: 0 }],
      ["a pipe", { configPort: port, browser: false }],
    ];
    process.chdir(repo);
    for (const [name, patch] of cases) {
      const opened: string[] = [];
      const at = name === "a pipe" ? { interactive: false, display: true } : AT_A_TERMINAL;
      const handle = await launchOpen(options(patch), { ...at, openBrowser: (url) => opened.push(url) });
      expect(handle, name).not.toBeNull();
      servers.push(handle!);
      const own = await listening(handle!);
      expect(own, name).not.toBe(port);
      expect(own, name).not.toBe(foreign.port);
    }
  });

  it("does not take a one-workspace page on the configured port for the page for every workspace", async () => {
    const { port } = await single();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    process.chdir(repo);
    const handle = await launchOpen(options({ configPort: port }), { ...AT_A_TERMINAL, openBrowser: () => {} });
    expect(handle).not.toBeNull();
    servers.push(handle!);
    expect(await listening(handle!)).not.toBe(port);
  });

  it("from the command line: opens the running page in the browser and exits 0", async () => {
    const { port } = await hub();
    writeFileSync(join(home, "ui-token"), `${TOKEN}\n`, { mode: 0o600 });
    const bin = join(scratch, "bin");
    mkdirSync(bin, { recursive: true });
    const seen = join(scratch, "xdg-open.log");
    writeFileSync(join(bin, "xdg-open"), `#!/bin/sh\necho "$1" >> "${seen}"\n`);
    chmodSync(join(bin, "xdg-open"), 0o755);
    const env = { STAPLE_HOME: home, PATH: `${bin}:${process.env.PATH ?? ""}`, DISPLAY: ":0" };
    const result = await runCliAtAsync(repo, ["open", "--browser", "--port", String(port)], env, 30_000);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`every workspace is already open at http://localhost:${port}/?ws=acme-app`);
    const deadline = Date.now() + 5_000;
    while (!existsSync(seen) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
    expect(readFileSync(seen, "utf8").trim()).toBe(`http://localhost:${port}/?ws=acme-app`);
  }, 60_000);
});

describe("a one-workspace page's door to every workspace", () => {
  async function door(port: number, headers: Record<string, string> = {}): Promise<unknown> {
    const res = await fetch(`http://127.0.0.1:${port}/api/bootstrap`, { headers: { "x-staple-token": TOKEN, ...headers } });
    expect(res.status).toBe(200);
    return ((await res.json()) as { allWorkspaces: unknown }).allWorkspaces;
  }

  it("is null when no page for every workspace is running", async () => {
    const page = await single();
    expect(await door(page.port)).toBeNull();
  });

  it("links to a running one by the address this page was opened at", async () => {
    const running = await hub();
    writeServerRecord(home, { pid: process.pid, port: running.port, mode: "hub", version: STAPLE_RELEASE, commit: null, channel: "dev", startedAt: "x" });
    writeFileSync(join(home, "ui-token"), `${TOKEN}\n`, { mode: 0o600 });
    const page = await single();
    expect(await door(page.port)).toEqual({ url: `http://127.0.0.1:${running.port}/`, reachable: true });
    // The same server, asked as localhost, answers in the same name.
    const res = await fetch(`http://localhost:${page.port}/api/bootstrap`, { headers: { "x-staple-token": TOKEN } });
    expect(((await res.json()) as { allWorkspaces: unknown }).allWorkspaces).toEqual({ url: `http://localhost:${running.port}/`, reachable: true });
  });

  it("is running, not reachable from here, for a page open from another device", async () => {
    const running = await hub();
    writeServerRecord(home, { pid: process.pid, port: running.port, mode: "hub", version: STAPLE_RELEASE, commit: null, channel: "dev", startedAt: "x" });
    writeFileSync(join(home, "ui-token"), `${TOKEN}\n`, { mode: 0o600 });
    const page = await single();
    expect(await door(page.port, { "x-staple-page-origin": "https://box.example.ts.net:4441" })).toEqual({
      url: `http://box.example.ts.net:${running.port}/`,
      reachable: false,
    });
  });

  it("names a remote page's host only when it is a plain name or address, and maps [::1] to the address served", async () => {
    const running = await hub();
    writeServerRecord(home, { pid: process.pid, port: running.port, mode: "hub", version: STAPLE_RELEASE, commit: null, channel: "dev", startedAt: "x" });
    writeFileSync(join(home, "ui-token"), `${TOKEN}\n`, { mode: 0o600 });
    const page = await single();
    expect(await door(page.port, { "x-staple-page-origin": "http://[fd7a:115c::1]:8443" })).toEqual({
      url: `http://[fd7a:115c::1]:${running.port}/`,
      reachable: false,
    });
    expect(await door(page.port, { "x-staple-page-origin": 'http://a@evil.example"/x' })).toEqual({
      url: `http://${hostname()}:${running.port}/`,
      reachable: false,
    });
    const asIpv6 = await new Promise<string>((resolve, reject) => {
      const req = request(
        { host: "127.0.0.1", port: page.port, path: "/api/bootstrap", headers: { host: `[::1]:${page.port}`, "x-staple-token": TOKEN } },
        (res) => {
          let body = "";
          res.on("data", (chunk) => (body += chunk));
          res.on("end", () => resolve(body));
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect((JSON.parse(asIpv6) as { allWorkspaces: unknown }).allWorkspaces).toEqual({ url: `http://127.0.0.1:${running.port}/`, reachable: true });
  });

  it("is null when the record outlived its server, or names another home's", async () => {
    const gone = await hub();
    writeServerRecord(home, { pid: process.pid, port: gone.port, mode: "hub", version: STAPLE_RELEASE, commit: null, channel: "dev", startedAt: "x" });
    writeFileSync(join(home, "ui-token"), `${TOKEN}\n`, { mode: 0o600 });
    gone.handle.close();
    const page = await single();
    expect(await door(page.port)).toBeNull();
    const foreign = await hub("another-homes-token");
    writeServerRecord(home, { pid: process.pid, port: foreign.port, mode: "hub", version: STAPLE_RELEASE, commit: null, channel: "dev", startedAt: "x" });
    expect(await door(page.port)).toBeNull();
  });

  it("is null on a page for every workspace: it is the place the door leads", async () => {
    const running = await hub();
    writeServerRecord(home, { pid: process.pid, port: running.port, mode: "hub", version: STAPLE_RELEASE, commit: null, channel: "dev", startedAt: "x" });
    const other = await hub();
    expect(await door(other.port)).toBeNull();
  });
});
