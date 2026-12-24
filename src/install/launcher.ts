/**
 * The launcher: the one file on `PATH`, and the only part of the install that
 * lives outside the Staple home.
 *
 * STA-24 plan §2: "The POSIX launcher at `~/.local/bin/staple`, or Windows
 * launcher at `%LOCALAPPDATA%\\Staple\\bin\\staple.cmd`, starts Node with the
 * entrypoint selected by the locator and `current.json`." And, for home moves:
 * "The launcher path itself does not move."
 *
 * That last sentence is the whole design constraint. The launcher must contain
 * NO absolute path into the home — not the home, not the version, not the
 * entrypoint. It re-derives all three on every run:
 *
 *     STAPLE_HOME  ->  bootstrap locator  ->  ~/.staple
 *     <home>/runtime/current.json  ->  entrypoint (relative)  ->  exec node
 *
 * So `staple config home <path> --move` copies the runtime tree, repoints the
 * locator, and the launcher follows without being rewritten. An installer that
 * baked the path in would need a second, order-dependent write during every
 * home move — and would leave a launcher pointing into a stale home whenever
 * that write was the thing that failed.
 *
 * Why the launcher is Node rather than `#!/bin/sh`: it has to read JSON. A
 * shell launcher would have to `sed` a field out of `current.json`, which turns
 * every future formatting change to that file into a silent breakage of every
 * installed launcher. Because it loads the selected ESM entrypoint in-process
 * via dynamic `import()`, it avoids paying a second Node.js startup on every
 * short-lived invocation while keeping the pointer file a real JSON document.
 *
 * A server is the exception. An ES module cannot unload itself, so `open`, `ui`
 * and anything run with `STAPLE_SUPERVISE=1` run as a child of the launcher,
 * which starts the newly selected runtime when the child exits with
 * {@link RESTART_EXIT_CODE}. The launcher's own pid never changes, so a service
 * manager sees one uninterrupted process across an update.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, win32 } from "node:path";
import { GLOBAL_FLAGS } from "../cli-global-flags.js";
import { StapleError } from "../core/types.js";
import {
  bootstrapLocatorPath,
  defaultHome,
  readBootstrapLocator,
  writeFileAtomic,
} from "../config/index.js";
import { CURRENT_FILENAME, RUNTIME_DIRNAME, currentPath, runtimeDir } from "./types.js";
import { readCurrent } from "./current.js";
import { payloadWorkspaceSchema } from "./payload.js";

/**
 * Stamped into every launcher we write. `install` refuses to overwrite a file
 * on the launcher path that does not carry it, so a hand-written `staple`
 * script — or another tool's — is never silently clobbered.
 */
export const LAUNCHER_MARKER = "staple-launcher/v2";

/**
 * What every launcher says on its second line. The v1 marker stays in the text
 * because a runtime from before v2 recognizes only that one: without it, someone
 * who rolls back to such a runtime could no longer refresh or verify the launcher.
 */
const LAUNCHER_STAMP = `${LAUNCHER_MARKER} (replaces staple-launcher/v1)`;

/** A supervised runtime exits with this to be started again from `current.json`. */
export const RESTART_EXIT_CODE = 75;

/** More exits with {@link RESTART_EXIT_CODE} than this within the window stop the supervisor. */
const RESTART_LIMIT = { count: 5, windowMs: 10_000 };

/**
 * How long after an update restart the supervisor still expects a rollback. It covers the
 * updater's health wait (30 seconds) and the rollback itself with room to spare.
 */
const ROLLBACK_WINDOW_MS = 90_000;

/** How long a runtime that was rolled back may take to exit by itself before it is stopped. */
const ROLLBACK_GRACE_MS = 5_000;

export const LAUNCHER_MODULE_FILENAME = "staple-launcher.mjs";

export interface LauncherContext {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.length > 0 ? value : undefined;
}

/**
 * The user's home directory.
 *
 * A3 (STA-33) made `os.homedir()` the single home primitive in the codebase and
 * pinned it with a source-level guard: only `config/home.ts` and
 * `config/locator.ts` may call it. Nothing here needs an exception —
 * `defaultHome()` is `<userHome>/.staple`, so its parent is the user home, and
 * routing through it keeps A3's "one primitive" property literally true.
 *
 * The bin directory and the shell profile are NOT staple homes, which is why
 * they are derived here rather than from `stapleHome()`.
 */
function userHome(): string {
  return dirname(defaultHome());
}

/** `~/.local/bin` on POSIX; `%LOCALAPPDATA%\Staple\bin` on Windows (plan §2). */
export function defaultBinDir(context: LauncherContext = {}): string {
  const platform = context.platform ?? process.platform;
  const env = context.env ?? process.env;
  const home = context.home ?? userHome();
  if (platform === "win32") {
    const localAppData = nonEmpty(env.LOCALAPPDATA) ?? win32.join(home, "AppData", "Local");
    return win32.join(localAppData, "Staple", "bin");
  }
  return posix.join(home, ".local", "bin");
}

/** The command the user types, as a path. `staple.cmd` on Windows. */
export function launcherPath(binDir: string, context: LauncherContext = {}): string {
  const platform = context.platform ?? process.platform;
  return join(binDir, platform === "win32" ? "staple.cmd" : "staple");
}

/**
 * What the emitted launcher does with signals, per platform. Embedded in the
 * launcher as a literal for both platforms, so this function is the one source.
 *
 * - `listen`: the launcher waits on these instead of dying at once, so it never
 *   returns before the runtime has finished shutting down.
 * - `forward`: passed on to the runtime, so a signal sent to the launcher's pid
 *   alone (`kill <pid>`) stops the runtime instead of orphaning it.
 * - `reraise`: after the runtime exits, die by the signal the launcher received
 *   rather than exit with 128 + n. POSIX shells tell those apart: bash reads a
 *   normal exit after Ctrl-C as "the program handled it" and runs the next
 *   command, where a death by SIGINT stops the script.
 *
 * On Windows, SIGINT is not forwarded. A console Ctrl-C already reaches both
 * processes, and `child.kill()` there terminates the child outright whatever
 * signal it is given. Forwarding would kill the runtime in the middle of the
 * clean shutdown the Ctrl-C started (`staple open` closing its handles, the
 * lease heartbeat printing its report). Windows has no death-by-signal status
 * to preserve either, so it exits with a code instead of re-raising.
 */
export function launcherSignals(platform: NodeJS.Platform): {
  listen: NodeJS.Signals[];
  forward: NodeJS.Signals[];
  reraise: boolean;
} {
  const listen: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
  if (platform === "win32") return { listen, forward: ["SIGTERM", "SIGHUP"], reraise: false };
  return { listen, forward: listen, reraise: true };
}

/**
 * The resolver body, shared by both platforms.
 *
 * This is a string rather than a checked-in `.mjs` file on purpose: the
 * installed runtime is a single bundled `staple.mjs` with no `node_modules` and
 * no sibling source tree (A2/STA-32), so there is no file for the installer to
 * copy. Emitting it keeps the launcher self-contained on every install path —
 * from a repo checkout, from `dist-package/`, or from a packed tarball.
 *
 * It duplicates the home-resolution ORDER from `src/config/home.ts`. That
 * duplication is deliberate and bounded: the launcher runs BEFORE any staple
 * code is loaded, so it cannot import the resolver it is about to launch.
 * `test/install-launcher.test.ts` pins the two against each other by EXECUTING
 * the emitted launcher at each rung of the ladder, which is a stronger check
 * than the source grep A3 uses inside `src/`.
 *
 * The emitted script imports `os.homedir` under an alias. That is not an
 * attempt to slip past A3's guard — it is the one honest exception to it, and
 * it is flagged on STA-38 so the pin can be updated to name this file
 * deliberately rather than have the exception hide in a template literal.
 */
function launcherSource(): string {
  return `#!/usr/bin/env node
// ${LAUNCHER_STAMP} — managed by \`staple install\`. Do not edit; re-run install to refresh.
//
// Resolves the machine home (STAPLE_HOME > bootstrap locator > ~/.staple), then
// <home>/${RUNTIME_DIRNAME}/${CURRENT_FILENAME}, then loads the selected runtime in-process, or
// runs it as a supervised child when it is a server.
// Contains no absolute path into the home, so \`staple config home --move\`
// needs no change here.
import { existsSync, readFileSync } from "node:fs";
import { constants, homedir as osHomeDir } from "node:os";
import { isAbsolute, join, posix, win32 } from "node:path";
import { pathToFileURL } from "node:url";

function nonEmpty(v) { return v !== undefined && v.length > 0 ? v : undefined; }

function locatorPath() {
  const home = osHomeDir();
  if (process.platform === "win32") {
    const appData = nonEmpty(process.env.APPDATA) ?? win32.join(home, "AppData", "Roaming");
    return win32.join(appData, "Staple", "bootstrap.json");
  }
  if (process.platform === "darwin") {
    return posix.join(home, "Library", "Application Support", "Staple", "bootstrap.json");
  }
  const configHome = nonEmpty(process.env.XDG_CONFIG_HOME) ?? posix.join(home, ".config");
  return posix.join(configHome, "staple", "bootstrap.json");
}

function readJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch (error) { if (error?.code === "ENOENT") return null; throw error; }
}

function die(message) {
  process.stderr.write("staple: " + message + "\\n");
  process.exit(70);
}

function resolveHome() {
  const fromEnv = nonEmpty(process.env.STAPLE_HOME);
  if (fromEnv) return fromEnv;
  const locator = readJson(locatorPath());
  if (locator && typeof locator.home === "string" && isAbsolute(locator.home)) return locator.home;
  return join(osHomeDir(), ".staple");
}

// Every read starts from the home again: an update moves the pointer and a home move moves the home.
function selectRuntime() {
  const runtime = join(resolveHome(), ${JSON.stringify(RUNTIME_DIRNAME)});
  const pointer = join(runtime, ${JSON.stringify(CURRENT_FILENAME)});
  const current = readJson(pointer);
  if (current === null) {
    throw new Error("no runtime is installed at " + pointer + " — run \`staple install --yes\`.");
  }
  if (current.schemaVersion !== 1) {
    throw new Error(pointer + ": unsupported schemaVersion " + JSON.stringify(current.schemaVersion) + " — upgrade the launcher with \`staple install --yes\`.");
  }
  if (typeof current.entrypoint !== "string" || isAbsolute(current.entrypoint)) {
    throw new Error(pointer + ': "entrypoint" must be a path relative to ' + runtime + ".");
  }
  const entry = join(runtime, ...current.entrypoint.split("/"));
  if (!existsSync(entry)) throw new Error("could not start " + entry + ": file does not exist");
  return entry;
}

function selectOrDie() {
  try { return selectRuntime(); }
  catch (error) { die(error.message); }
}

// A server runs supervised, whatever global flags come before its command.
function isServer(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return false;
  const flags = ${JSON.stringify(Object.fromEntries(GLOBAL_FLAGS.map((flag) => [`--${flag.name}`, flag.value !== null])))};
  let at = 0;
  while (at < argv.length && argv[at].startsWith("-")) {
    const [name, value] = argv[at].split("=", 2);
    if (!Object.hasOwn(flags, name)) return false;
    at += flags[name] && value === undefined ? 2 : 1;
  }
  return argv[at] === "open" || argv[at] === "ui";
}

// Which signals to observe and whether to die by them on POSIX. The table and
// the reasons are \`launcherSignals()\` in src/install/launcher.ts.
const SIGNALS = process.platform === "win32" ? ${JSON.stringify(launcherSignals("win32"))} : ${JSON.stringify(launcherSignals("linux"))};

const args = process.argv.slice(2);
const supervise = process.env.STAPLE_SUPERVISE === "1" || isServer(args);
// These describe one supervised process. A command started from inside a server must not inherit them.
delete process.env.STAPLE_SUPERVISE;
delete process.env.STAPLE_LAUNCHER;
delete process.env.STAPLE_UPDATE_RESTART;

const entry = selectOrDie();
if (supervise) await runSupervised(entry);
else await runInProcess(entry);

async function runInProcess(entry) {
  if (SIGNALS.reraise) {
    let received = null;
    const origExit = process.exit.bind(process);
    let reraising = false;
    const reraise = (signal) => {
      if (reraising) return;
      reraising = true;
      process.removeAllListeners(signal);
      setTimeout(() => origExit(128 + (constants.signals[signal] ?? 0)), 200).unref();
      process.kill(process.pid, signal);
    };
    for (const signal of SIGNALS.listen) {
      process.on(signal, () => {
        received = received ?? signal;
        // If no runtime shutdown handler is listening (e.g. SIGHUP or a short CLI command),
        // die by the signal immediately; otherwise let the runtime finish shutting down
        // and re-raise the signal when it exits (via process.exit() or natural drain).
        if (process.listenerCount(signal) <= 1) reraise(signal);
      });
    }
    process.exit = (code) => {
      if (received) {
        reraise(received);
        return;
      }
      return origExit(code);
    };
    // Cover abort-and-drain commands (such as \`run drive\` and cloud heartbeat) that
    // handle SIGINT/SIGTERM without calling process.exit() directly.
    process.once("exit", () => {
      if (received && !reraising) {
        reraising = true;
        process.removeAllListeners(received);
        process.kill(process.pid, received);
      }
    });
  }

  process.argv[1] = entry;
  try {
    await import(pathToFileURL(entry).href);
  } catch (error) {
    die("could not start " + entry + ": " + (error?.message ?? String(error)));
  }
}

async function runSupervised(entry) {
  const { spawn } = await import("node:child_process");
  const windowMs = Number(process.env.STAPLE_UPDATE_ROLLBACK_WINDOW_MS) || ${ROLLBACK_WINDOW_MS};
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let child = null;
  let received = null;
  // Pass on what is sent to this pid alone, so \`kill <pid>\` stops the runtime instead of
  // orphaning it with its port still bound.
  for (const signal of SIGNALS.listen) {
    process.on(signal, () => {
      received = received ?? signal;
      if (SIGNALS.forward.includes(signal)) child?.kill(signal);
    });
  }

  // Where the pointer leads now, or null while it cannot be read.
  const selected = () => { try { return selectRuntime(); } catch { return null; } };

  function finish(code, signal) {
    const death = received ?? signal;
    if (!death) process.exit(code ?? 1);
    const status = 128 + (constants.signals[death] ?? 0);
    if (!SIGNALS.reraise) process.exit(status);
    // Die by the signal, not with a code: a shell reads a normal exit after Ctrl-C as handled.
    for (const name of SIGNALS.listen) process.removeAllListeners(name);
    setTimeout(() => process.exit(status), 200);
    process.kill(process.pid, death);
  }

  // Runs one runtime to its end. While an update is unproven, \`replaced\` is the runtime it took
  // over from: the pointer going back there is a rollback, and a runtime that hangs instead of
  // answering the restart request is stopped here.
  function run(entry, updated, replaced, until) {
    return new Promise((resolve) => {
      const env = { ...process.env, STAPLE_LAUNCHER: "2", ...(updated ? { STAPLE_UPDATE_RESTART: "1" } : {}) };
      child = spawn(process.execPath, [...process.execArgv, entry, ...args], { stdio: "inherit", env });
      let rolledBackAt = 0;
      let stopping = false;
      const watch = replaced === null ? undefined : setInterval(() => {
        const now = Date.now();
        if (rolledBackAt === 0) {
          if (now > until) clearInterval(watch);
          else if (selected() === replaced) rolledBackAt = now;
          return;
        }
        if (now - rolledBackAt < ${ROLLBACK_GRACE_MS}) return;
        if (now - rolledBackAt >= ${2 * ROLLBACK_GRACE_MS}) child.kill("SIGKILL");
        else if (!stopping) { stopping = true; child.kill("SIGTERM"); }
      }, 250);
      child.on("error", (error) => die("could not start " + entry + ": " + error.message));
      child.on("exit", (code, signal) => {
        clearInterval(watch);
        child = null;
        resolve({ code, signal, rolledBack: rolledBackAt > 0 });
      });
    });
  }

  let updated = false;
  let replaced = null;
  let until = 0;
  let restarts = [];
  for (;;) {
    const { code, signal, rolledBack } = await run(entry, updated, replaced, until);
    if (received) return finish(code, signal);

    if (code === ${RESTART_EXIT_CODE}) {
      const now = Date.now();
      restarts = [...restarts.filter((at) => now - at < ${RESTART_LIMIT.windowMs}), now];
      if (restarts.length > ${RESTART_LIMIT.count}) {
        die("the runtime asked to be restarted " + restarts.length + " times in ${RESTART_LIMIT.windowMs / 1000} seconds; stopping. Run \`staple install status\`.");
      }
      const next = selectOrDie();
      replaced = next === entry ? null : entry;
      entry = next;
      updated = true;
      until = now + windowMs;
      continue;
    }

    // An updated runtime that dies early is about to be rolled back. Wait for the pointer to move,
    // so the runtime it goes back to runs under this same pid.
    let next = null;
    if (updated && (code !== 0 || rolledBack)) {
      while (!received) {
        const now = selected();
        if (now !== null && now !== entry) { next = now; break; }
        if (Date.now() >= until) break;
        await sleep(100);
      }
    }
    if (next === null || received) return finish(code, signal);
    entry = next;
    replaced = null;
  }
}
`;
}

export interface LauncherInstallResult {
  /** The command on PATH. */
  path: string;
  binDir: string;
  /** Present on Windows only: the resolver the `.cmd` shim runs. */
  modulePath: string | null;
  created: boolean;
  refreshed: boolean;
}

/** Ownership of one file, including a shim whose resolver needs repair. */
function markerVersion(path: string): "v2" | "v1" | null {
  let source: string;
  try {
    source = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  if (source.includes("staple-launcher/v2")) return "v2";
  return source.includes("staple-launcher/v1") ? "v1" : null;
}

/** A Windows shim delegates supervision to the adjacent module. Both must be present. */
export function detectLauncherVersion(path: string): "v2" | "v1" | null {
  const marker = markerVersion(path);
  if (!marker || !path.toLowerCase().endsWith(".cmd")) return marker;
  return markerVersion(join(dirname(path), LAUNCHER_MODULE_FILENAME));
}

export function isManagedLauncher(path: string): boolean {
  return detectLauncherVersion(path) !== null;
}

/**
 * Write (or refresh) the launcher. Idempotent: re-running install rewrites the
 * same bytes. Refuses to replace a file it did not write.
 */
export function installLauncher(
  options: { binDir: string } & LauncherContext,
): LauncherInstallResult {
  const platform = options.platform ?? process.platform;
  const { binDir } = options;
  const target = launcherPath(binDir, { platform });
  const existed = existsSync(target);

  const modulePath = platform === "win32" ? join(binDir, LAUNCHER_MODULE_FILENAME) : null;
  for (const file of [target, modulePath]) {
    if (file && existsSync(file) && !markerVersion(file)) {
      throw new StapleError(
        "conflict",
        `${file} already exists and was not written by staple. Move it aside, or pass --bin-dir <dir> to install elsewhere.`,
      );
    }
  }

  mkdirSync(binDir, { recursive: true, mode: 0o755 });
  const body = launcherSource();

  if (modulePath) {
    // `.cmd` cannot host ESM, so the resolver lands beside it and the shim
    // forwards. `%~dp0` keeps the pair relocatable together.
    writeFileAtomic(modulePath, body, { mode: 0o755 });
    writeFileAtomic(
      target,
      `@echo off\r\nrem ${LAUNCHER_STAMP} — managed by \`staple install\`. Do not edit.\r\nnode "%~dp0${LAUNCHER_MODULE_FILENAME}" %*\r\n`,
      { mode: 0o755 },
    );
  } else {
    writeFileAtomic(target, body, { mode: 0o755 });
    // writeFileAtomic applies the mode explicitly, but a pre-existing target on
    // a filesystem that ignores it (or a umask surprise) would leave a launcher
    // the shell will not run. Cheap to assert, expensive to debug.
    chmodSync(target, 0o755);
  }

  return { path: target, binDir, modulePath, created: !existed, refreshed: existed };
}

/**
 * The home the installed launcher WOULD resolve, using the same order the
 * emitted script uses. Explicit env/locator so tests never consult the
 * developer's real machine.
 */
export function resolveLauncherHome(context: LauncherContext & { locatorPath?: string } = {}): {
  home: string;
  source: "env" | "locator" | "default";
} {
  const env = context.env ?? process.env;
  const fromEnv = nonEmpty(env.STAPLE_HOME);
  if (fromEnv) return { home: fromEnv, source: "env" };
  const path = context.locatorPath ?? bootstrapLocatorPath(context);
  const locator = readBootstrapLocator(path);
  if (locator) return { home: locator.home, source: "locator" };
  // `defaultHome()` IS `<userHome>/.staple` — the launcher's own last rung.
  return {
    home: context.home !== undefined ? join(context.home, ".staple") : defaultHome(),
    source: "default",
  };
}

export interface LauncherVerification {
  ok: boolean;
  problems: string[];
  path: string;
  present: boolean;
  managed: boolean;
  executable: boolean;
  /** The home the launcher resolves right now. */
  home: string | null;
  /** The absolute entrypoint it would exec, or null when it would fail. */
  target: string | null;
  version: string | null;
  /** The workspace schema the runtime it would exec understands; null when unknown. */
  workspaceSchema: number | null;
}

/**
 * "Verifies the destination launcher target" from plan §2 — the check a home
 * move has to pass before the locator is allowed to stand.
 *
 * Static resolution, not execution: this runs mid-migration, when spawning the
 * runtime being verified would be a second thing that can go wrong. The
 * lifecycle tests execute the real launcher; this proves the wiring.
 */
export function verifyLauncherTarget(
  options: { binDir: string; expectHome?: string; locatorPath?: string } & LauncherContext,
): LauncherVerification {
  const platform = options.platform ?? process.platform;
  const path = launcherPath(options.binDir, { platform });
  const problems: string[] = [];

  const present = existsSync(path);
  if (!present) {
    return {
      ok: false,
      problems: [`${path}: no launcher installed — run \`staple install --yes\`.`],
      path,
      present: false,
      managed: false,
      executable: false,
      home: null,
      target: null,
      version: null,
      workspaceSchema: null,
    };
  }

  const managed = isManagedLauncher(path);
  if (!managed) problems.push(platform === "win32"
    ? `${path}: missing or unmanaged launcher shim or ${LAUNCHER_MODULE_FILENAME}`
    : `${path}: not a staple-managed launcher (missing ${LAUNCHER_MARKER})`);

  const executable = platform === "win32" || (statSync(path).mode & 0o100) !== 0;
  if (!executable) problems.push(`${path}: not executable`);

  const resolved = resolveLauncherHome({ ...options, platform });
  if (options.expectHome !== undefined && resolved.home !== options.expectHome) {
    problems.push(
      `${path} resolves the home to ${resolved.home} (via ${resolved.source}), expected ${options.expectHome}`,
    );
  }

  let target: string | null = null;
  let version: string | null = null;
  let workspaceSchema: number | null = null;
  const current = readCurrent(resolved.home);
  if (current === null) {
    problems.push(`${currentPath(resolved.home)}: no runtime is installed for this home`);
  } else {
    version = current.version;
    target = join(runtimeDir(resolved.home), ...current.entrypoint.split("/"));
    if (!existsSync(target)) {
      problems.push(`${target}: the entrypoint named by current.json does not exist`);
    }
    // What the runtime the launcher selects can open — read from the payload the
    // pointer names, so the answer is about the bytes that would run.
    workspaceSchema = payloadWorkspaceSchema(dirname(target));
  }

  return {
    ok: problems.length === 0,
    problems,
    path,
    present,
    managed,
    executable,
    home: resolved.home,
    target,
    version,
    workspaceSchema,
  };
}
