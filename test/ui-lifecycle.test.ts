/**
 * A6 (STA-36) — the `staple open` PROCESS lifecycle.
 *
 * `characterize-ui-server.test.ts` froze the "before" and marked four things as
 * A6's to change. This suite is the "after", and every case below is one of
 * them:
 *
 *   - Ctrl-C / SIGTERM close the server and the database handles, and return a
 *     signal-appropriate exit status (plan §1 step 7).
 *   - An occupied EXPLICIT `--port` fails with a diagnostic instead of an
 *     unhandled `'error'` event.
 *   - An occupied IMPLICIT port falls back to an OS-assigned one and prints it.
 *   - `--port abc` is validation exit 2, like every other bad flag value.
 *
 * Plus the two the plan adds: resolution happens before the socket binds, and
 * `--json` is refused for a long-lived server.
 *
 * Nothing here launches a browser: `--no-browser` everywhere, and the machine
 * config left at its default `browser: auto` would refuse anyway because a test
 * child has no TTY.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { freePort, removeDir, runCliAt, tempDir, REPO_ROOT } from "./fixtures/characterize-support.js";
import { boundPortOf, LISTENING, spawnCli } from "./fixtures/lifecycle-support.js";
import { testPackageDir } from "./fixtures/package-payload.js";
import { sourceFiles } from "./fixtures/source-scan.js";

/** `test/fixtures/exit-hold-preload.mjs`, and the line it writes when it starts holding. */
const EXIT_HOLD_PRELOAD = join(REPO_ROOT, "test", "fixtures", "exit-hold-preload.mjs");
const HOLD_MARKER = "[exit-hold] exit requested";
/** Long enough that the second signal always lands inside it, even on a loaded runner. */
const HOLD_MS = 2_000;

let home: string;
let root: string;
let repo: string;
/** A directory with no workspace at or above it, for the resolution cases. */
let barren: string;

beforeAll(() => {
  home = tempDir("a6-ui-home");
  root = tempDir("a6-ui-root");
  repo = join(root, "openrepo");
  mkdirSync(repo, { recursive: true });
  expect(runCliAt(repo, ["init"], { STAPLE_HOME: home }).status).toBe(0);
  // tempDir() is its own filesystem root's child, so a walk-up from here finds
  // nothing — which is the point.
  barren = tempDir("a6-ui-barren");
}, 60_000);

afterAll(() => {
  removeDir(home);
  removeDir(root);
  removeDir(barren);
});

function open(args: string[], cwd = repo) {
  return spawnCli(["open", ...args, "--no-browser"], { cwd, env: { STAPLE_HOME: home } });
}

// ---------------------------------------------------------------- shutdown

describe("foreground shutdown", () => {
  /**
   * MOVES the A1 pin "src/cli.ts installs no signal handler and never calls the
   * returned close()". That assertion read the SOURCE for the absence of a
   * handler; this one proves the behaviour instead, which is strictly better
   * evidence and does not care which module the handler ends up living in.
   */
  it.each(["SIGINT", "SIGTERM"] as const)(
    "%s closes the server and exits 128+signal",
    async (signal) => {
      const port = await freePort();
      const proc = open(["--port", String(port)]);
      expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);

      proc.signalIt(signal);
      const code = await proc.waitForExit(25_000);

      // 130 for SIGINT (128+2), 143 for SIGTERM (128+15). A default disposition
      // would have reported a terminating SIGNAL and a null code instead.
      expect(code).toBe(signal === "SIGINT" ? 130 : 143);
      expect(proc.signal()).toBe(null);
      // The notice goes to stderr so the two startup lines remain the whole
      // stdout contract for a wrapper script grepping for the bound URL.
      expect(proc.stderr()).toContain(`shutting down (${signal})`);
      expect(proc.stdout()).not.toContain("shutting down");

      // The port is genuinely released: a fresh server binds it immediately.
      const second = open(["--port", String(port)]);
      expect(await second.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
      second.killHard();
    },
    70_000,
  );

  it("a second Ctrl-C during shutdown does not re-enter close()", async () => {
    const port = await freePort();
    const proc = open(["--port", String(port)]);
    expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    proc.signalIt("SIGINT");
    proc.signalIt("SIGINT");
    expect(await proc.waitForExit(25_000)).toBe(130);
    // Exactly one notice, not two: the handler is guarded.
    expect(proc.stderr().match(/shutting down/g)).toHaveLength(1);
  }, 60_000);
});

// ------------------------------------------- a signal during shutdown (STA-255)

describe("a signal that arrives while shutdown is in progress (STA-255)", () => {
  /**
   * Two signals sent back to back usually both reach the process before its
   * handler runs, so the case above passes on a quiet machine even with the
   * defect present. The defect lived in the interval AFTER the first signal was
   * handled: the listeners were registered with `process.once`, so handling the
   * first removed the last listener for that signal, Node put the default
   * disposition back, and a second signal in that interval killed the process
   * outright: status null instead of 130, and sometimes no notice at all.
   *
   * `exit-hold-preload.mjs` holds the requested `process.exit()` open for a
   * while and says so on stderr, which puts the second signal inside that
   * interval every time rather than only under CI load. `sync` holds the thread,
   * the way the real shutdown does. `async` lets the event loop turn, so the
   * second signal reaches the JavaScript handler, and only the guard stops a
   * second close().
   */
  function openHeld(mode: "sync" | "async") {
    return spawnCli(["open", "--port", "0", "--no-browser"], {
      cwd: repo,
      env: { STAPLE_HOME: home, STAPLE_TEST_EXIT_HOLD: mode, STAPLE_TEST_EXIT_HOLD_MS: String(HOLD_MS) },
      nodeArgs: ["--import", pathToFileURL(EXIT_HOLD_PRELOAD).href],
    });
  }

  it.each([
    ["SIGINT", "SIGINT", "sync"],
    ["SIGINT", "SIGINT", "async"],
    ["SIGTERM", "SIGTERM", "sync"],
    ["SIGTERM", "SIGTERM", "async"],
    ["SIGINT", "SIGTERM", "async"],
    ["SIGTERM", "SIGINT", "async"],
  ] as const)(
    "%s, then %s during a %s shutdown: absorbed, one notice, exits 128+first",
    async (first, second, mode) => {
      const proc = openHeld(mode);
      expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);

      proc.signalIt(first);
      // The first signal's shutdown has run and asked to exit; the process is
      // now inside the hold, which is where the second one lands.
      expect(await proc.waitFor((_out, err) => err.includes(HOLD_MARKER), 25_000)).toBe(true);
      proc.signalIt(second);

      const code = await proc.waitForExit(25_000);
      expect({ code, signal: proc.signal() }).toEqual({ code: first === "SIGINT" ? 130 : 143, signal: null });
      // One shutdown, named for the first signal, and one exit request.
      expect(proc.stderr().match(/shutting down/g)).toHaveLength(1);
      expect(proc.stderr()).toContain(`shutting down (${first})`);
      expect(proc.stderr().split(HOLD_MARKER)).toHaveLength(2);
    },
    60_000,
  );

  it("with the hold loaded and one signal, the outcome is the plain shutdown's", async () => {
    // The hook only delays the exit: same code, same single notice, no signal.
    const proc = openHeld("sync");
    expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    proc.signalIt("SIGINT");
    expect(await proc.waitForExit(25_000)).toBe(130);
    expect(proc.signal()).toBe(null);
    expect(proc.stderr().match(/shutting down \(SIGINT\)/g)).toHaveLength(1);
  }, 60_000);

  it("the hold is test-only: nothing under src/ loads it and the bundle does not contain it", () => {
    const mentions = (text: string) =>
      text.includes("exit-hold-preload") || text.includes("STAPLE_TEST_EXIT_HOLD") || text.includes(HOLD_MARKER);
    const inSource = sourceFiles(join(REPO_ROOT, "src"))
      .filter((file) => mentions(readFileSync(file, "utf8")))
      .map((file) => relative(REPO_ROOT, file));
    expect(inSource).toEqual([]);
    expect(mentions(readFileSync(join(testPackageDir(), "staple.mjs"), "utf8"))).toBe(false);
  });
});

// -------------------------------------------------------------- port policy

describe("port collisions", () => {
  /**
   * MOVES the A1 pin "an occupied port crashes with a raw EADDRINUSE stack and
   * exit 1". Plan §1: "An explicit `--port` collision fails with a useful
   * diagnostic."
   */
  it("an occupied EXPLICIT --port exits 4 with a diagnostic and no stack", async () => {
    const port = await freePort();
    const holder = open(["--port", String(port)]);
    expect(await holder.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);

    const loser = open(["--port", String(port)]);
    const code = await loser.waitForExit(25_000);
    holder.killHard();

    expect(code).toBe(4);
    expect(loser.stdout()).toBe("");
    expect(loser.stderr()).toContain(`error(conflict): port ${port} is already in use`);
    expect(loser.stderr()).toContain("--port <n>");
    // The failure mode this replaces, gone:
    expect(loser.stderr()).not.toContain("Unhandled 'error' event");
    expect(loser.stderr()).not.toContain("at Server.setupListenHandle");
  }, 70_000);

  /**
   * Plan §1: "If the configured default port is busy, an implicit open may
   * choose an operating-system-assigned loopback port and print it."
   *
   * The configured port is set through `staple config set port` rather than a
   * flag, because the whole point is that the user typed no port at all.
   */
  it("an occupied IMPLICIT port falls back to a free one and prints it", async () => {
    const port = await freePort();
    expect(
      runCliAt(repo, ["config", "set", "port", String(port)], { STAPLE_HOME: home }).status,
    ).toBe(0);

    const holder = open(["--port", String(port)]);
    expect(await holder.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);

    const fallback = open([]);
    expect(await fallback.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);

    const bound = boundPortOf(fallback.stdout());
    expect(bound).not.toBeNull();
    expect(bound).not.toBe(port);
    expect(bound).toBeGreaterThan(0);
    expect(fallback.stderr()).toContain(`port ${port} is in use`);
    // …and the port it printed is the port it is actually serving on.
    expect((await fetch(`http://127.0.0.1:${bound}/`)).status).toBe(200);

    holder.killHard();
    fallback.killHard();
    // Leave the config as the rest of the suite expects to find it.
    expect(runCliAt(repo, ["config", "set", "port", "4400"], { STAPLE_HOME: home }).status).toBe(0);
  }, 80_000);

  /**
   * MOVES the A1 pin "--port abc exits 1 with a raw ERR_SOCKET_BAD_PORT, not
   * validation exit 2". Every other bad flag value in this CLI is a 2; this one
   * was a 1 only because `Number()` produced a NaN that reached `listen()`.
   */
  it.each(["abc", "99999", "4400.5", "1e5", " "])(
    "--port %j is validation exit 2 with the standard envelope",
    (value) => {
      const result = runCliAt(repo, ["open", "--port", value, "--no-browser"], { STAPLE_HOME: home }, 25_000);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("error(validation): --port");
      expect(result.stderr).not.toContain("ERR_SOCKET_BAD_PORT");
      expect(result.stdout).toBe("");
    },
    40_000,
  );

  /**
   * `Number("")` is 0, and 0 is a LEGAL port here (it means "let the OS pick").
   * An empty `--port` is always a typo or an unset shell variable, never a
   * request for an arbitrary port, so it is rejected on its own before the
   * range check gets a chance to be generous about it.
   */
  it("--port with an empty value is refused rather than read as port 0", () => {
    const result = runCliAt(repo, ["open", "--port", "", "--no-browser"], { STAPLE_HOME: home }, 25_000);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--port needs a value");
    expect(result.stdout).toBe("");
  }, 30_000);

  it("--port 0 still takes an OS-assigned port and prints the one it got", async () => {
    const proc = open(["--port", "0"]);
    expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    const bound = boundPortOf(proc.stdout());
    expect(bound).toBeGreaterThan(0);
    expect((await fetch(`http://127.0.0.1:${bound}/`)).status).toBe(200);
    proc.killHard();
  }, 40_000);
});

// ------------------------------------------------------- resolve before bind

describe("resolution happens before the socket binds", () => {
  /**
   * The user-visible half of the `src/ui/server.ts` listen-callback fix.
   *
   * A1 filed it as a pre-existing bug: `handleFor()` ran inside the
   * `server.listen` callback, so a resolution failure escaped as an uncaught
   * exception on a tick with no catch — AFTER the socket was bound, so the
   * process died looking like a crash. `staple open` now resolves first, which
   * means the failure is an ordinary typed exit and no socket is ever bound.
   */
  it("--single exits 3 in a directory with no workspace, and never prints a listening line", () => {
    const result = runCliAt(barren, ["open", "--single", "--port", "0", "--no-browser"], { STAPLE_HOME: home }, 25_000);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("error(not_found):");
    expect(result.stdout).not.toMatch(LISTENING);
    // The old failure shape, gone:
    expect(result.stderr).not.toContain("Uncaught");
    expect(result.stderr).not.toContain("throw er;");
  }, 40_000);

  /**
   * A5's handoff: resolution can now throw `conflict` as well as `not_found`,
   * "so anything that treats resolution as 'succeeds or not_found' needs a
   * conflict branch". `open` needs no branch — both are StapleErrors thrown
   * before `listen()` — but it does need to be PROVEN, because a directory with
   * two canonical databases is the second trigger A5 warned the listen-callback
   * bug had acquired.
   */
  it("--single exits 4 in a forked directory and never listens; the default still serves", async () => {
    const forked = join(root, "forkedrepo");
    mkdirSync(forked, { recursive: true });
    expect(runCliAt(forked, ["init"], { STAPLE_HOME: home }).status).toBe(0);
    // Plant a SECOND canonical database at the legacy path. A copy has its own
    // inode, so `describeLayout` reports `ambiguous` rather than `aliased` —
    // this is the forked workspace the whole path migration exists to prevent.
    mkdirSync(join(forked, ".tasks"), { recursive: true });
    copyFileSync(join(forked, ".staple", "staple.db"), join(forked, ".tasks", "tasks.db"));

    const result = runCliAt(forked, ["open", "--single", "--port", "0", "--no-browser"], { STAPLE_HOME: home }, 25_000);
    expect(result.status).toBe(4);
    expect(result.stderr).toContain("Ambiguous workspace");
    expect(result.stdout).not.toMatch(LISTENING);

    // Every other workspace is still served by default: the fork only loses its landing.
    const proc = open(["--port", "0"], forked);
    expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    expect(proc.stdout().split("\n")[0]).toMatch(/^staple ui — all workspaces at http:\/\/localhost:\d+\/$/);
    expect(proc.stderr()).toContain("the workspace in this folder could not be opened (conflict: Ambiguous workspace");
    proc.killHard();
  }, 60_000);
});

describe("the default serves every workspace and lands on the current one", () => {
  /** Changed deliberately: this used to exit 3. */
  it("outside any workspace it serves All workspaces at /", async () => {
    const proc = open(["--port", "0"], barren);
    expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    expect(proc.stdout().split("\n")[0]).toMatch(/^staple ui — all workspaces at http:\/\/localhost:\d+\/$/);
    expect(proc.stderr()).toBe("");
    const bound = boundPortOf(proc.stdout());
    expect((await fetch(`http://127.0.0.1:${bound}/`)).status).toBe(200);
    proc.killHard();
  }, 40_000);

  it("from a subfolder it lands on the workspace above, and --ws lands on the one it names", async () => {
    const sub = join(repo, "src", "deep");
    mkdirSync(sub, { recursive: true });
    const fromSub = open(["--port", "0"], sub);
    expect(await fromSub.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    expect(fromSub.stdout().split("\n")[0]).toMatch(/at http:\/\/localhost:\d+\/\?ws=openrepo$/);
    fromSub.killHard();

    const named = open(["--port", "0", "--ws", "openrepo"], barren);
    expect(await named.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    expect(named.stdout().split("\n")[0]).toMatch(/at http:\/\/localhost:\d+\/\?ws=openrepo$/);
    named.killHard();

    const unknown = runCliAt(barren, ["open", "--ws", "nowhere", "--port", "0", "--no-browser"], { STAPLE_HOME: home }, 25_000);
    expect(unknown.status).toBe(3);
    expect(unknown.stdout).not.toMatch(LISTENING);
  }, 60_000);

  it("STAPLE_DB and openScope=workspace keep the one-workspace page", async () => {
    const pinned = spawnCli(["open", "--port", "0", "--no-browser"], {
      cwd: barren,
      env: { STAPLE_HOME: home, STAPLE_DB: join(repo, ".staple", "staple.db") },
    });
    expect(await pinned.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    expect(pinned.stdout().split("\n")[0]).toMatch(/^staple ui — workspace "openrepo" at http:\/\/localhost:\d+\/$/);
    pinned.killHard();

    expect(runCliAt(repo, ["config", "set", "openScope", "workspace"], { STAPLE_HOME: home }).status).toBe(0);
    try {
      const configured = open(["--port", "0"]);
      expect(await configured.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
      expect(configured.stdout().split("\n")[0]).toMatch(/^staple ui — workspace "openrepo" at /);
      configured.killHard();
      // An explicit --hub still serves every workspace.
      const hub = open(["--port", "0", "--hub"]);
      expect(await hub.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
      expect(hub.stdout().split("\n")[0]).toMatch(/^staple ui — all workspaces at .*\?ws=openrepo$/);
      hub.killHard();
    } finally {
      expect(runCliAt(repo, ["config", "set", "openScope", "all"], { STAPLE_HOME: home }).status).toBe(0);
    }
  }, 80_000);

  /** The shape a long-running service is started with, from a folder holding a damaged database. */
  it("--hub --db starts from a folder whose database is damaged, and says why it does not land there", async () => {
    const damaged = join(root, "damagedrepo");
    mkdirSync(join(damaged, ".staple"), { recursive: true });
    writeFileSync(join(damaged, ".staple", "staple.db"), "this is not a database\n");
    const proc = open(["--port", "0", "--hub", "--db", join(repo, ".staple", "staple.db")], damaged);
    expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    expect(proc.stdout().split("\n")[0]).toMatch(/^staple ui — all workspaces at http:\/\/localhost:\d+\/$/);
    expect(proc.stderr()).toContain("--db does not narrow --hub");
    expect(proc.stderr()).toContain("the workspace in this folder could not be opened (");
    proc.killHard();
  }, 40_000);

  /** The same service shape, with a workspace on the list whose database is damaged: one bad row never takes the page down. */
  it("--hub --db serves the others when a listed workspace's database is damaged, and lists it as unreadable", async () => {
    const listed = join(root, "listedbroken");
    mkdirSync(listed, { recursive: true });
    expect(runCliAt(listed, ["init"], { STAPLE_HOME: home }).status).toBe(0);
    writeFileSync(join(listed, ".staple", "staple.db"), "this is not a database\n");
    try {
      const proc = open(["--port", "0", "--hub", "--db", join(repo, ".staple", "staple.db")], barren);
      expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
      const bound = boundPortOf(proc.stdout());
      const token = readFileSync(join(home, "ui-token"), "utf8").trim();
      const get = async (path: string) => {
        const response = await fetch(`http://127.0.0.1:${bound}${path}`, { headers: { authorization: `Bearer ${token}` } });
        return { status: response.status, body: (await response.json()) as any };
      };
      const boot = await get("/api/bootstrap");
      expect(boot.status).toBe(200);
      expect(boot.body.workspaces.map((w: { slug: string }) => w.slug)).toContain("openrepo");
      expect(boot.body.workspaces.map((w: { slug: string }) => w.slug)).not.toContain("listedbroken");
      expect((await get("/api/poll")).status).toBe(200);
      const inventory = await get("/api/hub/workspaces");
      expect(inventory.body.workspaces.find((w: { slug: string }) => w.slug === "listedbroken")).toMatchObject({ state: "unreadable" });
      proc.killHard();
    } finally {
      expect(runCliAt(barren, ["hub", "unregister", "listedbroken"], { STAPLE_HOME: home }).status).toBe(0);
    }
  }, 60_000);

  it("refuses --hub with --single", () => {
    const result = runCliAt(repo, ["open", "--hub", "--single", "--no-browser"], { STAPLE_HOME: home }, 25_000);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--hub and --single contradict each other");
  }, 30_000);
});

// --------------------------------------------------------------- the alias

describe("`ui` is an alias for `open`, not a second implementation", () => {
  it("both spellings print the same startup line and accept both flag families", async () => {
    const viaOpen = open(["--port", "0"]);
    expect(await viaOpen.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    const openLine = viaOpen.stdout().split("\n")[0]!.replace(/:\d+\//, ":PORT/");
    viaOpen.killHard();

    // `--no-open` is `ui`'s historical spelling of `--no-browser`; both work on
    // both commands, because there is one parseArgs table and one code path.
    const viaUi = spawnCli(["ui", "--port", "0", "--no-open"], { cwd: repo, env: { STAPLE_HOME: home } });
    expect(await viaUi.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    const uiLine = viaUi.stdout().split("\n")[0]!.replace(/:\d+\//, ":PORT/");
    viaUi.killHard();

    expect(uiLine).toBe(openLine);
    expect(openLine).toBe("staple ui — all workspaces at http://localhost:PORT/?ws=openrepo");
  }, 60_000);

  it("refuses --json rather than pretending a foreground server has a result", () => {
    for (const command of ["open", "ui"]) {
      const result = runCliAt(repo, [command, "--json", "--no-browser"], { STAPLE_HOME: home }, 25_000);
      expect(result.status, command).toBe(2);
      const envelope = JSON.parse(result.stderr.trim()) as { code: string; message: string };
      expect(envelope.code).toBe("validation");
      expect(envelope.message).toContain("--json is not available for `staple open`");
    }
  }, 40_000);

  it("rejects --browser and --no-browser together instead of guessing", () => {
    const result = runCliAt(repo, ["open", "--browser", "--no-browser"], { STAPLE_HOME: home }, 25_000);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("contradict each other");
  }, 30_000);
});

// ---------------------------------------------------------- no browser, ever

describe("a headless run never launches a browser", () => {
  /**
   * The child has no TTY, so `browser: auto` decides against launching even
   * without `--no-browser`. Proven by absence of the failure line the launcher
   * prints when it cannot start one, and by the process staying up and serving.
   *
   * The decision matrix itself is exercised exhaustively as a pure function in
   * `open-browser.test.ts`; this is the end-to-end half.
   */
  it("stays up and serves with no browser attempt and no hang", async () => {
    const proc = spawnCli(["open", "--port", "0"], { cwd: repo, env: { STAPLE_HOME: home } });
    expect(await proc.waitFor((out) => LISTENING.test(out), 25_000)).toBe(true);
    const bound = boundPortOf(proc.stdout());
    expect((await fetch(`http://127.0.0.1:${bound}/`)).status).toBe(200);
    expect(proc.stderr()).not.toContain("could not launch a browser");
    // Still running: a browser decision must never take the server down.
    expect(await proc.waitForExit(500)).toBe(null);
    proc.killHard();
  }, 40_000);
});

describe("`init` never starts a server", () => {
  /**
   * The ticket's first acceptance criterion, checked structurally rather than by
   * timing: `src/commands/init.ts` does not import the UI server at all, so no
   * future edit to init can start one by accident.
   */
  it("src/commands/init.ts imports nothing from src/ui", () => {
    const source = readFileSync(join(REPO_ROOT, "src/commands/init.ts"), "utf8");
    expect(source).not.toContain("ui/server");
    expect(source).not.toContain("startUiServer");
    expect(existsSync(join(REPO_ROOT, "src/commands/init.ts"))).toBe(true);
  });
});
