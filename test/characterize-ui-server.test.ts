/**
 * A1 — the `staple ui` PROCESS lifecycle, frozen before A6.
 *
 * The `ui-*.test.ts` suites all call `startUiServer()` in-process with
 * `port: 0`, so they cover the HTTP surface thoroughly and the PROCESS not at
 * all. Nothing today pins what `staple ui` prints when it comes up, which stream
 * it prints on, how it binds, or what it does when the port is taken — and A6
 * ("explicit `open`, UI shutdown, browser launch", "if the configured default
 * port is busy, an implicit open may choose an OS-assigned port and print it")
 * rewrites every one of those.
 *
 * The startup lines are a real contract: they are the only place the bound URL
 * appears, so a wrapper script has to grep them to know where to point a browser.
 *
 * Every case here runs the real CLI as a child process and passes `--no-open`,
 * so no browser is ever launched.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CLI_ENTRY,
  freePort,
  REPO_ROOT,
  removeDir,
  runCliAtAsync,
  spawnStaple,
  tempDir,
} from "./fixtures/characterize-support.js";
import { spawnCli } from "./fixtures/lifecycle-support.js";
import { uiBundleExists, UI_BUILD_HINT } from "../src/ui/server.js";

/** `test/fixtures/busy-loop-preload.mjs`, and the line it writes as each busy burst starts. */
const BUSY_LOOP_PRELOAD = join(REPO_ROOT, "test", "fixtures", "busy-loop-preload.mjs");
const BUSY_MARKER = "[busy-loop] busy";

let home: string;
let root: string;
let repo: string;

const LISTENING = /staple ui — .* at http:\/\/localhost:\d+\/\S*\n/;

beforeAll(async () => {
  home = tempDir("char-ui-home");
  root = tempDir("char-ui-root");
  repo = join(root, "uirepo");
  mkdirSync(repo, { recursive: true });
  expect((await runCliAtAsync(repo, ["init"], { STAPLE_HOME: home })).status).toBe(0);
}, 60_000);

afterAll(() => {
  removeDir(home);
  removeDir(root);
});

function startUi(args: string[]) {
  return spawnStaple(CLI_ENTRY, ["ui", ...args, "--no-open"], {
    cwd: repo,
    env: { STAPLE_HOME: home },
  });
}

describe("startup logging", () => {
  /**
   * The default serves every workspace on the list and names the page the browser opens: the
   * workspace it was started in. Changed deliberately from the one-workspace default, whose line
   * `--single` still prints (below).
   */
  it("prints exactly two lines on STDOUT, naming all workspaces and the URL of this one", async () => {
    const port = await freePort();
    const proc = startUi(["--port", String(port)]);
    // Wait for BOTH lines. They are two writes, and the second can reach the
    // pipe after the first has already matched LISTENING; reading then saw ''.
    expect(await proc.waitFor((out) => LISTENING.test(out) && out.split("\n").length >= 3, 25_000)).toBe(true);
    const lines = proc.stdout().split("\n");
    proc.kill();

    expect(lines[0]).toBe(`staple ui — all workspaces at http://localhost:${port}/?ws=uirepo`);
    // The second line names the token FILE and shows only the first 8 characters
    // of the token itself, followed by a U+2026 ellipsis — deliberately not a
    // usable credential, so a shared terminal log does not leak one.
    expect(lines[1]).toMatch(
      /^ {2}\(browser on this machine needs no token; API callers use ~\/\.staple\/ui-token or \?token=[A-Za-z0-9_-]{8}…\)$/,
    );
    expect(lines[2]).toBe("");
    expect(lines).toHaveLength(3);
  }, 40_000);

  it("names the one workspace, at the bare URL, with --single", async () => {
    const port = await freePort();
    const proc = startUi(["--port", String(port), "--single"]);
    expect(await proc.waitFor((out) => LISTENING.test(out) && out.split("\n").length >= 3, 25_000)).toBe(true);
    const lines = proc.stdout().split("\n");
    proc.kill();
    expect(lines[0]).toBe(`staple ui — workspace "uirepo" at http://localhost:${port}/`);
    expect(lines).toHaveLength(3);
  }, 40_000);

  it("--hub is the default's alias: the same line, and no warning", async () => {
    const port = await freePort();
    const proc = startUi(["--port", String(port), "--hub"]);
    expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    const first = proc.stdout().split("\n")[0];
    const stderr = proc.stderr();
    proc.kill();
    expect(first).toBe(`staple ui — all workspaces at http://localhost:${port}/?ws=uirepo`);
    expect(stderr).not.toContain("does not narrow");
  }, 40_000);

  /** The shape a long-running service starts with: it keeps every workspace, and says why. */
  it("--hub with --db warns on STDERR that --db does not narrow it, and serves every workspace", async () => {
    const port = await freePort();
    const proc = startUi(["--port", String(port), "--hub", "--db", join(repo, ".staple", "staple.db")]);
    expect(await proc.waitFor((out) => LISTENING.test(out) && out.split("\n").length >= 3, 25_000)).toBe(true);
    const lines = proc.stdout().split("\n");
    const stderr = proc.stderr();
    proc.kill();
    expect(lines[0]).toBe(`staple ui — all workspaces at http://localhost:${port}/?ws=uirepo`);
    expect(lines).toHaveLength(3);
    expect(stderr).toContain("--db does not narrow --hub: serving every workspace on this computer's list.");
  }, 40_000);

  it("--db alone serves that one workspace", async () => {
    const port = await freePort();
    const proc = startUi(["--port", String(port), "--db", join(repo, ".staple", "staple.db")]);
    expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    const first = proc.stdout().split("\n")[0];
    proc.kill();
    expect(first).toBe(`staple ui — workspace "uirepo" at http://localhost:${port}/`);
  }, 40_000);

  /**
   * QUIRK (A6): the printed URL says `localhost` while the socket is bound to
   * the literal `127.0.0.1`. On a machine where `localhost` resolves to `::1`
   * first, the URL staple prints is not the address it is listening on. Pinned
   * as-is — the binding is deliberately loopback-only and correct; it is the
   * printed hostname that is a guess.
   */
  it("KNOWN: prints a localhost URL while binding 127.0.0.1", async () => {
    const port = await freePort();
    const proc = startUi(["--port", String(port)]);
    expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    expect(proc.stdout()).toContain(`http://localhost:${port}/`);
    // The bound socket answers on the dotted-quad, which is what the server
    // actually passed to listen().
    const res = await fetch(`http://127.0.0.1:${port}/`);
    expect(res.status).toBe(200);
    proc.kill();
  }, 40_000);
});

describe("port binding", () => {
  it("uses 4400 as the default port when --port is absent", async () => {
    // Read off the help text rather than by binding 4400, which would collide
    // with a developer's own running instance.
    expect((await runCliAtAsync(repo, ["help"], { STAPLE_HOME: home })).stdout).toContain("ui [--port 4400]");
  });

  it("takes an OS-assigned port for --port 0 and prints the one it got", async () => {
    const proc = startUi(["--port", "0"]);
    expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    const bound = /at http:\/\/localhost:(\d+)\//.exec(proc.stdout())?.[1];
    expect(Number(bound)).toBeGreaterThan(0);
    expect(Number(bound)).not.toBe(0);
    expect((await fetch(`http://127.0.0.1:${bound}/`)).status).toBe(200);
    proc.kill();
  }, 40_000);

  /**
   * FIXED BY A6 (STA-36); the assertions are inverted here and the full
   * behaviour — including the implicit-port fallback — lives in
   * `ui-lifecycle.test.ts`.
   *
   * The "before" this replaced: an occupied port produced an UNHANDLED 'error'
   * event on the http.Server, so the process died with a raw
   * `Error: listen EADDRINUSE`, a Node stack and exit 1 — no diagnostic, no
   * suggestion of another port, no fallback. Kept here rather than deleted
   * because this suite is where a reader looks for "what does `ui` do when the
   * port is taken", and the answer changed.
   */
  it("an occupied EXPLICIT port exits 4 with a diagnostic, not an unhandled 'error'", async () => {
    const port = await freePort();
    const holder = startUi(["--port", String(port)]);
    expect(await holder.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);

    const loser = startUi(["--port", String(port)]);
    const code = await loser.waitForExit(25_000);
    holder.kill();
    loser.kill();

    expect(code).toBe(4);
    expect(loser.stdout()).toBe(""); // still no startup line
    expect(loser.stderr()).toContain(`error(conflict): port ${port} is already in use`);
    expect(loser.stderr()).not.toContain("Unhandled 'error' event");
  }, 60_000);

  /**
   * FIXED BY A6 (STA-36). The "before": `--port` was coerced with a bare
   * `Number()`, so a non-numeric value became NaN, reached `server.listen(NaN)`
   * as ERR_SOCKET_BAD_PORT, and was caught only as an unclassified error — exit
   * 1, where every other bad flag value in this CLI is validation exit 2.
   */
  it("--port abc is validation exit 2, like every other bad flag value", async () => {
    const result = await runCliAtAsync(repo, ["ui", "--port", "abc", "--no-open"], { STAPLE_HOME: home }, 25_000);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("error(validation): --port must be an integer");
    expect(result.stderr).not.toContain("ERR_SOCKET_BAD_PORT");
  }, 40_000);
});

describe("a missing UI bundle", () => {
  /**
   * The bundle is generated, so a checkout can legitimately be in either state.
   * `ui-static.test.ts` takes the same approach for the served page; this one is
   * about the PROCESS behaviour, which is the part A2 changes when it starts
   * copying the UI asset beside the bundled server.
   */
  it("warns on stderr and serves anyway, rather than refusing to start", async () => {
    const port = await freePort();
    const proc = startUi(["--port", String(port)]);
    expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);

    if (uiBundleExists()) {
      // Built tree: no hint, and stderr stays clean.
      expect(proc.stderr()).toBe("");
    } else {
      // Unbuilt tree: the hint goes to STDERR (so it does not pollute a stdout
      // pipeline), names the exact expected path, and the server still comes up.
      expect(proc.stderr()).toContain(UI_BUILD_HINT);
      expect(proc.stderr()).toContain("npm run build:ui");
    }
    // Either way the server is listening and answers with a page.
    const res = await fetch(`http://127.0.0.1:${port}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    proc.kill();
  }, 40_000);

  it("still opens the workspace, so the API is live before the page exists", async () => {
    const port = await freePort();
    const proc = startUi(["--port", String(port)]);
    expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    // Unauthenticated: the API is gated even when the page is not.
    expect((await fetch(`http://127.0.0.1:${port}/api/issues`)).status).toBe(401);
    proc.kill();
  }, 40_000);
});

describe("shutdown", () => {
  /**
   * FIXED BY A6 (STA-36).
   *
   * The "before", pinned by A1: there was no signal handling anywhere in the
   * CLI. SIGTERM/SIGINT took the default disposition and the process died
   * without closing database handles or draining connections, even though
   * `startUiServer` has always returned a `close()` that does exactly that and
   * nothing ever called it.
   *
   * A1 asserted this by reading `src/cli.ts` for the ABSENCE of a handler. That
   * shape cannot survive the fix — the handler now lives in
   * `src/commands/open.ts`, which is the right place for it and is not the file
   * A1 could name in advance. So the source-grep assertion is replaced with a
   * behavioural one here, and `ui-lifecycle.test.ts` proves the exit statuses,
   * the released port and the single-shutdown guard in full.
   */
  it("the returned close() is now actually called, from the command layer", async () => {
    const { readFileSync } = await import("node:fs");
    const { join, dirname } = await import("node:path");
    const openCommand = join(dirname(CLI_ENTRY), "commands", "open.ts");
    const source = readFileSync(openCommand, "utf8");
    // `on`, not `once`: a `once` listener removes itself as it fires, and the
    // default disposition it leaves behind let a second signal kill the process
    // mid-shutdown (STA-255; proven behaviourally in ui-lifecycle.test.ts).
    expect(source).toContain('process.on("SIGINT"');
    expect(source).toContain('process.on("SIGTERM"');
    expect(source).not.toMatch(/process\.once\("SIG/);
    expect(source).toContain("handle.close()");
  });

  /**
   * Signalled DIRECTLY, as one process (`spawnCli`), not through tsx's `cli.mjs`
   * launcher and a process-group kill (`spawnStaple`).
   *
   * The launcher is not staple, and on a loaded machine it decided this test.
   * On a signal it waits 30ms for the child to report it, forwards it, waits
   * another 30ms, and then sends SIGKILL. A server that could not run
   * JavaScript for 60ms therefore died with no announcement and the launcher
   * exited 143 on its behalf: the "expected '' to contain 'shutting down
   * (SIGTERM)'" failure seen at load ~75 (STA-255).
   *
   * `busy-loop-preload.mjs` makes that condition certain rather than a matter
   * of load. The SIGTERM lands while the server is holding its thread for
   * 400ms. A process signalled directly keeps the signal until its event loop
   * runs again, then shuts down properly, so this is staple's own exit status
   * and announcement.
   */
  it("SIGTERM that lands while the server is busy still shuts down gracefully: 143, announced on stderr", async () => {
    const port = await freePort();
    const proc = spawnCli(["ui", "--port", String(port), "--no-open"], {
      cwd: repo,
      env: { STAPLE_HOME: home, STAPLE_TEST_BUSY_MS: "400", STAPLE_TEST_BUSY_EVERY_MS: "600" },
      nodeArgs: ["--import", pathToFileURL(BUSY_LOOP_PRELOAD).href],
    });
    expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    // Wait for a burst to START, so the signal arrives while the thread is held.
    const bursts = proc.stderr().split(BUSY_MARKER).length;
    expect(await proc.waitFor((_out, err) => err.split(BUSY_MARKER).length > bursts, 25_000)).toBe(true);
    proc.signalIt("SIGTERM");

    expect(await proc.waitForExit(20_000)).toBe(143);
    expect(proc.signal()).toBe(null);
    expect(proc.stderr()).toContain("shutting down (SIGTERM)");
    // The farewell stays off stdout, so the two startup lines remain the whole
    // stdout contract for a wrapper script grepping for the bound URL.
    expect(proc.stdout()).not.toContain("shutting down");
  }, 40_000);
});
