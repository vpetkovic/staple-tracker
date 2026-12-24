/**
 * `staple open` (and its compatibility alias `staple ui`) — STA-24 plan §1,
 * command table row `staple open`: "Open current project; `--hub` opens the
 * machine hub; `--browser` forces and `--no-browser` suppresses browser launch."
 *
 * It now serves every workspace on this computer's list by default and opens the browser on
 * the current one (`/?ws=<slug>`), or on All workspaces (`/`) outside any workspace.
 * `--single`, `--db`, `STAPLE_DB` and `openScope=workspace` keep the one-workspace page;
 * `--hub` stays as an alias of the default. {@link decideOpenScope} is the whole rule.
 * When such a page is already running from this home, a launch that would open a browser
 * opens it there instead and exits 0 ({@link launchOpen}); `--new` starts another.
 *
 * This is the FOREGROUND process. Plan §1 bare-command step 7: "On Ctrl-C or
 * termination, stop accepting requests, close database handles, close the
 * server, and return the signal-appropriate exit status." That sentence is four
 * separate things and all four are implemented below, because A1 pinned that
 * none of them were: `src/cli.ts` registered no signal handler at all and threw
 * away the `close()` that `startUiServer` returns.
 *
 * Three defects A1 recorded against this ticket are fixed here:
 *
 *   1. An occupied port produced an UNHANDLED `'error'` event — a raw
 *      `listen EADDRINUSE`, a Node stack, exit 1, no diagnostic, no fallback.
 *   2. `--port abc` went through a bare `Number()` to `NaN`, surfacing as an
 *      unclassified `ERR_SOCKET_BAD_PORT` and exit 1, where every other bad flag
 *      value in this CLI is a validation exit 2.
 *   3. No SIGINT/SIGTERM handling, so database handles and live connections were
 *      never drained.
 *
 * The fourth, `src/ui/server.ts`'s `handleFor()` inside the listen callback, is
 * fixed in that file — but the reason it stops mattering for a real user is
 * here: this command resolves the workspace BEFORE it binds a socket, so an
 * unresolvable directory exits 3 (or 4, for A5's ambiguous-databases refusal)
 * without ever starting a server.
 */
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { effectiveConfig, stapleHome, type OpenScope } from "../config/index.js";
import { Hub, describeAbsentRow, isAbsentRow } from "../core/hub.js";
import { normalizePath } from "../core/path-migration.js";
import { findLaunchWorkspace, openFoundWorkspace, resolveWorkspace, type OpenedWorkspace } from "../core/workspace.js";
import { StapleError } from "../core/types.js";
import { startUiServer, uiBundleExists, UI_BUILD_HINT, type UiHandle } from "../ui/server.js";
import {
  decideBrowserLaunch,
  hasDisplay,
  launchBrowser,
  type BrowserOpener,
} from "../ui/open-browser.js";
import { isInteractive } from "../onboarding/prompts.js";
import { readCurrent } from "../install/current.js";
import { RESTART_EXIT_CODE } from "../install/launcher.js";
import { runtimeDir, versionsDir } from "../install/types.js";
import { runningBuild } from "../package/version.js";
import {
  STAPLE_RELEASE,
  findAllWorkspacesServer,
  readHomeUiToken,
  readRestartPort,
  removeServerRecord,
  writeRestartPort,
  writeServerRecord,
  type RunningServer,
} from "../ui/running-server.js";

/** Injected by tests, so no test ever launches a real browser. */
export interface OpenDeps {
  openBrowser?: BrowserOpener;
  interactive?: boolean;
  display?: boolean;
  /** Where the token comes from; the CLI passes its persistent one. */
  token?: string;
}

/**
 * Port parsing that fails like every other flag in this CLI.
 *
 * `0` is deliberately allowed: it is how the tests (and anyone scripting around
 * a busy machine) ask the operating system for a free loopback port, and
 * `characterize-ui-server` pins that `--port 0` prints the port it actually got.
 */
export function parsePort(raw: string): number {
  // `Number("")` is 0, and 0 is a legal port here — so an empty `--port` would
  // silently mean "pick any free port" when it is always a typo or an unset
  // shell variable. Reject it before the numeric check can be kind about it.
  if (raw.trim() === "") {
    throw new StapleError("validation", "--port needs a value; got an empty one.");
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new StapleError(
      "validation",
      `--port must be an integer between 0 and 65535, got "${raw}"`,
    );
  }
  return port;
}

function shutdownSignalExit(signal: NodeJS.Signals): number {
  // The shell convention: 128 + the signal number. SIGINT (2) exits 130, which
  // is what a caller checking "did Ctrl-C stop this" looks for.
  return 128 + (signal === "SIGINT" ? 2 : 15);
}

/**
 * Install the shutdown path.
 *
 * The listeners are registered with `on` and stay registered until the process
 * exits. A second SIGINT or SIGTERM, at any point after the first, reaches a
 * listener and is absorbed by the `closing` guard. The guard is the first
 * statement, set before anything that could yield, so the second signal can
 * neither re-enter `close()` on a half-closed server nor print a second notice.
 *
 * They must not be `once` (STA-255). A `once` listener removes itself as it
 * fires, and when the last listener for a signal goes, Node restores the
 * default disposition. A second signal during shutdown then killed the process
 * by signal (status null instead of 130 or 143) without ever reaching the guard.
 *
 * The notice goes to STDERR so the two startup lines stay the entire stdout
 * contract — a wrapper script grepping stdout for the bound URL must not have to
 * skip a farewell.
 */
function installShutdown(handle: UiHandle): void {
  let closing = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (closing) return;
    closing = true;
    console.error(`\nstaple ui — shutting down (${signal}); closing server and database handles.`);
    try {
      // closeAllConnections() + close() + every store's db.close(), which is
      // exactly "stop accepting requests, close database handles, close the
      // server" — the handle has always been able to do this; nothing called it.
      handle.close();
    } catch {
      // A close that fails must not turn a clean Ctrl-C into a stack trace.
    }
    process.exit(shutdownSignalExit(signal));
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

/**
 * What decides between the two pages `staple open` can serve.
 *
 * `hub` and `single` are the flags as typed; `envDb` is `STAPLE_DB`; `openScope` is the
 * machine setting (`config.json` `openScope`).
 */
export interface OpenScopeInput {
  hub: boolean;
  single: boolean;
  db?: string;
  ws?: string;
  envDb?: string;
  openScope: OpenScope;
}

export interface OpenScopeDecision {
  /** true: every workspace on this computer's list; false: one workspace only. */
  hub: boolean;
  /** Which input decided it, first match wins in this order. */
  reason: "hub-flag" | "single-flag" | "db-flag" | "env-db" | "config" | "default";
  /** A line for stderr when the flags given say something the decision does not honour. */
  warning: string | null;
}

/** What `--hub` beside `--db` prints. The live service runs exactly that pair. */
export const HUB_WITH_DB_WARNING =
  "staple ui — --db does not narrow --hub: serving every workspace on this computer's list. " +
  "Drop --hub (or pass --single) to serve only that database.";

/**
 * Every workspace by default; one workspace only when something asks for isolation.
 *
 * An explicit `--hub` always serves every workspace, `--db` beside it included: it is kept as
 * an alias of the default, and a script that has always run `--hub --db <file>` keeps the page
 * it had. Without `--hub`, `--single`, `--db`, `STAPLE_DB` and `openScope=workspace` each keep
 * the one-workspace page, so a scratch or pinned database is never served beside the list.
 * With `STAPLE_DB` set an explicit `--ws` still picks which workspace that one is (resolution
 * skips STAPLE_DB for it), but the page stays a one-workspace page.
 */
export function decideOpenScope(input: OpenScopeInput): OpenScopeDecision {
  if (input.hub && input.single) {
    throw new StapleError("validation", "--hub and --single contradict each other; pass one.");
  }
  if (input.hub) {
    return { hub: true, reason: "hub-flag", warning: input.db !== undefined ? HUB_WITH_DB_WARNING : null };
  }
  if (input.single) return { hub: false, reason: "single-flag", warning: null };
  if (input.db !== undefined) return { hub: false, reason: "db-flag", warning: null };
  if (input.envDb !== undefined && input.envDb !== "") return { hub: false, reason: "env-db", warning: null };
  if (input.openScope === "workspace") return { hub: false, reason: "config", warning: null };
  return { hub: true, reason: "default", warning: null };
}

/** Where the all-workspaces page opens: the path and query the browser is sent to. */
export interface Landing {
  /** `/?ws=<slug>`, or `/` for All workspaces (and the startup preference). */
  path: string;
  slug: string | null;
  /** A line for stderr when the folder's workspace could not be the landing. */
  notice: string | null;
}

const ALL_WORKSPACES: Landing = { path: "/", slug: null, notice: null };

/** `/?ws=<slug>`. */
function landingAt(slug: string): Landing {
  return { path: `/?ws=${encodeURIComponent(slug)}`, slug, notice: null };
}

/** Runs `read` against this computer's list, opened read-only; null when there is no list to read. */
function readList<T>(read: (hub: Hub) => T): { value: T } | null {
  let hub: Hub | null = null;
  try {
    hub = Hub.openReadOnly();
    return { value: read(hub) };
  } catch {
    return null;
  } finally {
    try {
      hub?.close();
    } catch {
      /* unwinding */
    }
  }
}

/** The slug this computer's list holds `dbPath` under, or null when it holds it under none. */
function listedSlugFor(dbPath: string): string | null {
  const here = normalizePath(dbPath);
  const listed = readList((hub) =>
    hub.list().find((entry) => !isAbsentRow(entry) && normalizePath(entry.path) === here)?.slug ?? null,
  );
  return listed?.value ?? null;
}

/**
 * A workspace that was not on the list yet, opened (which records it there, the walk-up repair
 * every command makes) to land on it. Landing on its slug is refused when the list holds that
 * slug for another database (a copy, a registration conflict `doctor` reports): it would show
 * a different workspace under this one's name.
 */
function landingOn(opened: OpenedWorkspace): Landing {
  const slug = opened.store.slug;
  const dbPath = opened.dbPath;
  // Opened only to name it; the server opens its own handle.
  opened.store.db.close();
  const entry = readList((hub) => hub.findBySlug(slug));
  const listed =
    entry === null
      ? null
      : entry.value !== undefined && !isAbsentRow(entry.value) && normalizePath(entry.value.path) === normalizePath(dbPath);
  if (listed === false) {
    return {
      path: "/",
      slug: null,
      notice:
        `staple ui — the workspace here ("${slug}") is not the one your list holds under that name, ` +
        "so the page does not open on it. Run `staple doctor`.",
    };
  }
  return landingAt(slug);
}

/** The landing `--ws` names, read off the list without opening any workspace. */
function landingNamed(ws: string): Landing {
  const unknown = () => new StapleError("not_found", `No workspace "${ws}" in the hub. Run staple hub ls.`);
  const entry = readList((hub) => hub.get(ws));
  if (entry === null || entry.value === undefined) throw unknown();
  const named = entry.value;
  if (isAbsentRow(named)) throw new StapleError("not_found", describeAbsentRow(named.slug), { absentRow: named.slug });
  if (!named.available) {
    throw new StapleError(
      "not_found",
      `Workspace "${named.slug}" is on this computer's list, but its database is not here: ${named.path}. Run \`staple doctor\`.`,
    );
  }
  return landingAt(named.slug);
}

/**
 * The workspace the all-workspaces page opens on.
 *
 * `--ws` names it, and a `--ws` that names nothing here is an error (exit 3) like everywhere
 * else. Otherwise it is the workspace this folder belongs to ({@link findLaunchWorkspace}):
 * looked up on the list without opening it, or, when the list does not hold it yet, opened so
 * the walk-up repair records it. No workspace is `/`.
 *
 * Nothing about the folder stops the page: every workspace on the list is still served. A
 * folder whose workspace cannot be read (two databases in one folder, a damaged or unreadable
 * file) only loses its landing, and the reason goes to stderr.
 */
export function hubLanding(ws: string | undefined, cwd: string = process.cwd()): Landing {
  if (ws !== undefined) return landingNamed(ws);
  try {
    const found = findLaunchWorkspace(cwd);
    if (found === null) return ALL_WORKSPACES;
    const listed = listedSlugFor(found.dbPath);
    if (listed !== null) return landingAt(listed);
    return landingOn(openFoundWorkspace(found));
  } catch (error) {
    const reason =
      error instanceof StapleError
        ? `${error.code}: ${error.message.split("\n")[0]}`
        : error instanceof Error
          ? error.message.split("\n")[0]
          : String(error);
    return {
      ...ALL_WORKSPACES,
      notice: `staple ui — the workspace in this folder could not be opened (${reason}), so the page does not open on it.`,
    };
  }
}

export interface OpenOptions {
  db?: string;
  ws?: string;
  /** `--hub` as typed: every workspace, whatever else is given. */
  hub: boolean;
  /** `--single` as typed: one workspace, whatever the machine setting says. */
  single?: boolean;
  /**
   * All-workspaces mode only: the path the browser opens instead of the one the launch
   * target decides (bare `staple` outside a workspace sends `/?add=<folder>`).
   */
  landing?: string;
  /** The port the user typed, or null to take the configured default. */
  explicitPort: number | null;
  configPort: number;
  browser: boolean;
  noBrowser: boolean;
  token?: string;
  /** `--new`: start a server even when a page for every workspace is already running. */
  fresh?: boolean;
}

/** The scope `runOpen` will serve for these options, from this process's env and config. */
export function openScopeFor(options: Pick<OpenOptions, "hub" | "single" | "db" | "ws">): OpenScopeDecision {
  return decideOpenScope({
    hub: options.hub,
    single: options.single === true,
    db: options.db,
    ws: options.ws,
    envDb: process.env.STAPLE_DB,
    openScope: effectiveConfig().settings.openScope.value,
  });
}

/** What the launcher said about this process (`src/install/launcher.ts`). */
interface LaunchedBy {
  /** A launcher that starts the next runtime itself runs this process. */
  supervised: boolean;
  /** This process takes over from a server an update stopped. */
  afterUpdate: boolean;
}

/**
 * Read and take off this process's environment, once: a server starts agents and shells, and a
 * `staple open` one of those runs is neither supervised nor taking over from anything.
 */
function takeLaunchedBy(): LaunchedBy {
  const launched = { supervised: process.env.STAPLE_LAUNCHER === "2", afterUpdate: process.env.STAPLE_UPDATE_RESTART === "1" };
  delete process.env.STAPLE_LAUNCHER;
  delete process.env.STAPLE_UPDATE_RESTART;
  return launched;
}

/** How often, and for how long, a server that takes over tries the port of the one it replaces. */
const REBIND_EVERY_MS = 150;
const REBIND_FOR_MS = 30_000;

/** The pid that is the same before and after an update restart: what the port is left under. */
function restartOwner(launched: LaunchedBy): number {
  return launched.supervised ? process.ppid : process.pid;
}

/**
 * The entrypoint `current.json` selects, when this process runs an installed runtime of this home
 * and can become another one in place. A launcher from before supervision leaves the server to do
 * that itself, which takes `process.execve`: POSIX, Node 22.15 or later. Null: a person restarts it.
 */
function replacementEntry(home: string): string | null {
  if (process.platform === "win32" || typeof process.execve !== "function") return null;
  const running = relative(versionsDir(home), process.argv[1] ?? "");
  if (running === "" || running.startsWith("..")) return null;
  try {
    const current = readCurrent(home);
    const entry = current && join(runtimeDir(home), ...current.entrypoint.split("/"));
    return entry !== null && existsSync(entry) ? entry : null;
  } catch {
    return null;
  }
}

/** What a launch decided before it serves: the scope and, on the all-workspaces page, where it lands. */
interface PreparedOpen {
  scope: OpenScopeDecision;
  landing: string;
  launched: LaunchedBy;
}

/**
 * Start the server, in the foreground, without looking for one that is already running.
 * {@link launchOpen} is what the commands call.
 */
export function runOpen(options: OpenOptions, deps: OpenDeps = {}): UiHandle {
  return serveOpen(options, prepareOpen(options), deps);
}

/**
 * `staple open`: open the browser on a page for every workspace that is already running from
 * this home, or start one.
 *
 * Reuse is for a person. It is tried only when this launch would serve every workspace, was
 * not given `--new`, `--no-browser` or `--port 0`, has a UI token to ask with, and is at a
 * terminal or would open a browser anyway (`--browser`, `browser=always`). So a service, a
 * pipe and `--no-browser` start a server exactly as before, while a terminal with no display
 * (an SSH session) is told where the running page is rather than given a second one. Then
 * `GET /api/health` is asked on the configured port (an explicit `--port` instead), and on
 * the ports this home's server records name. A server that answers as a page for every
 * workspace gets the browser, when this launch would open one, on its landing
 * (`/?ws=<slug>`), and the command exits 0 with no server of its own. Resolution comes first either way, so
 * a `--ws` that names nothing still exits 3, and a workspace this folder adds to the list is
 * served by the running page, which reads the list again.
 *
 * Resolves with the started server, or null when the running one was opened.
 */
export async function launchOpen(options: OpenOptions, deps: OpenDeps = {}): Promise<UiHandle | null> {
  const prepared = prepareOpen(options);
  const running = await runningToReuse(options, prepared, deps);
  if (running !== null) {
    openRunning(running, prepared.landing, options, deps);
    return null;
  }
  return serveOpen(options, prepared, deps);
}

/** The launch's browser decision, the one the server's `listening` handler also takes. */
function browserDecision(options: OpenOptions, deps: OpenDeps) {
  return decideBrowserLaunch({
    preference: effectiveConfig().settings.browser.value,
    forced: options.browser,
    suppressed: options.noBrowser,
    interactive: deps.interactive ?? isInteractive(),
    display: deps.display ?? hasDisplay(),
  });
}

async function runningToReuse(options: OpenOptions, prepared: PreparedOpen, deps: OpenDeps): Promise<RunningServer | null> {
  if (!prepared.scope.hub || options.fresh === true || options.explicitPort === 0) return null;
  if (options.noBrowser || prepared.launched.afterUpdate) return null;
  if (!(deps.interactive ?? isInteractive()) && !browserDecision(options, deps).launch) return null;
  const home = stapleHome();
  const token = deps.token ?? options.token ?? readHomeUiToken(home);
  if (!token) return null;
  return findAllWorkspacesServer({
    home,
    token,
    ports: [options.explicitPort ?? options.configPort],
    records: options.explicitPort === null,
  });
}

/** What a reused launch prints on stderr when the running page is another release. */
export function versionMismatchNotice(running: string, mine: string): string {
  return (
    `staple ui — the running page is staple ${running}, and this is staple ${mine}. It opens as it is; ` +
    `restart it to run ${mine}, or pass --new to start a second page on ${mine}.`
  );
}

function openRunning(running: RunningServer, landing: string, options: OpenOptions, deps: OpenDeps): void {
  const url = `http://localhost:${running.port}${landing}`;
  const decision = browserDecision(options, deps);
  const action = decision.launch ? "opening it there" : `not opening a browser (${decision.reason})`;
  console.log(`staple ui — every workspace is already open at ${url} (pid ${running.health.pid}); ${action}.`);
  console.log("  (pass --new to start another server instead)");
  if (running.health.version !== STAPLE_RELEASE) console.error(versionMismatchNotice(running.health.version, STAPLE_RELEASE));
  if (!decision.launch) return;
  const result = launchBrowser(url, deps.openBrowser);
  if (!result.ok) console.error(`staple ui — could not launch a browser (${result.error}). Open ${url} yourself.`);
}

function prepareOpen(options: OpenOptions): PreparedOpen {
  const launched = takeLaunchedBy();
  const scope = openScopeFor(options);
  if (scope.warning !== null) console.error(scope.warning);

  // The server this one replaces resolved all of this. Resolving opens, and opening migrates, and
  // the updater may still roll this runtime back; and there is no browser to send anywhere.
  if (launched.afterUpdate) return { scope, landing: "/", launched };

  /**
   * Resolve first, bind second.
   *
   * A5's handoff: resolution can now throw `conflict` during walk-up as well as
   * `not_found`, so "succeeds or not_found" is no longer the shape. Both are
   * StapleErrors and both are thrown out of this function into `cli.ts`'s
   * top-level catch, which maps them to exit 3 and exit 4 — no branch needed
   * here, but the ORDER is what makes that work: after `server.listen()` there
   * is no catch left to throw into.
   *
   * The all-workspaces page resolves only where to land: it serves every workspace on the
   * list, and an empty list is the first-run page, not an error. `--db` does not narrow it
   * (the warning above), so it is not opened.
   */
  let landing = "/";
  if (scope.hub) {
    const target = hubLanding(options.ws);
    if (target.notice !== null) console.error(target.notice);
    landing = options.landing ?? target.path;
  } else {
    const opened = resolveWorkspace({ db: options.db, ws: options.ws });
    // Opened only to prove it opens; the server opens its own handle lazily.
    opened.store.db.close();
  }
  return { scope, landing, launched };
}

function serveOpen(options: OpenOptions, prepared: PreparedOpen, deps: OpenDeps): UiHandle {
  const { scope, landing, launched } = prepared;
  const built = uiBundleExists();
  // Warn but serve: the placeholder page repeats the build instruction, and the
  // dev workflow (vite on :4401 proxying /api here) needs this process either way.
  if (!built) console.error(UI_BUILD_HINT);

  const home = stapleHome();
  const asked = options.explicitPort ?? options.configPort;
  const port = (launched.afterUpdate ? readRestartPort(home, restartOwner(launched)) : null) ?? asked;
  const started = startUiServer({
    port,
    hub: scope.hub,
    ...(scope.hub ? { landing } : { db: options.db, ws: options.ws }),
    token: deps.token ?? options.token,
    afterUpdate: launched.afterUpdate,
    restart: { supervised: launched.supervised, plan: planRestart },
  });
  /**
   * This server's record in the staple home (`running-server.ts`), so a later `staple open`
   * and a one-workspace page can find it: written once it listens, removed when it closes or
   * the process exits.
   */
  let boundPort: number | null = null;
  let closed = false;
  const forget = () => removeServerRecord(home, process.pid);
  process.once("exit", forget);
  const handle: UiHandle = {
    ...started,
    close() {
      closed = true;
      forget();
      started.close();
    },
  };

  function planRestart(): (() => void) | null {
    const entry = launched.supervised ? null : replacementEntry(home);
    if (!launched.supervised && entry === null) return null;
    return () => {
      if (boundPort !== null) {
        try {
          writeRestartPort(home, restartOwner(launched), boundPort);
        } catch {
          // The port the command line or the settings name is the next best.
        }
      }
      try {
        handle.close();
      } catch {
        // A close that fails must not keep the old runtime running.
      }
      if (entry === null) process.exit(RESTART_EXIT_CODE);
      process.execve!(
        process.execPath,
        [process.execPath, ...process.execArgv, entry, ...process.argv.slice(2)],
        { ...process.env, STAPLE_UPDATE_RESTART: "1" },
      );
    };
  }

  installShutdown(handle);

  /**
   * After an update the pages, the bookmarks and whatever forwards to this server all expect the
   * port it had, and the updater asks for its health there. So a server that takes over waits for
   * that port, and gives up rather than take another.
   */
  const rebindUntil = launched.afterUpdate
    ? Date.now() + (Number(process.env.STAPLE_UPDATE_REBIND_MS) || REBIND_FOR_MS)
    : 0;

  /**
   * The port-collision policy, which is the plan's and not a simplification of
   * it: "If the configured default port is busy, an implicit open may choose an
   * operating-system-assigned loopback port and print it. An explicit `--port`
   * collision fails with a useful diagnostic."
   *
   * The asymmetry is the whole point. A user who typed `--port 4400` is usually
   * pointing something else at 4400 and needs to know it did not get it; a user
   * who typed nothing wants a UI, and silently landing on 4407 is a better
   * answer than a stack trace.
   */
  let fellBack = false;
  handle.server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE" && Date.now() < rebindUntil) {
      setTimeout(() => {
        if (!closed) handle.server.listen(port, "127.0.0.1");
      }, REBIND_EVERY_MS);
      return;
    }
    if (error.code === "EADDRINUSE" && !launched.afterUpdate && options.explicitPort === null && !fellBack) {
      fellBack = true;
      console.error(
        `staple ui — port ${port} is in use; taking an operating-system-assigned port instead ` +
          `(set one with \`staple config set port <n>\` or \`--port\`).`,
      );
      handle.server.listen(0, "127.0.0.1");
      return;
    }
    if (error.code === "EADDRINUSE") {
      console.error(
        `error(conflict): port ${port} is already in use on 127.0.0.1, so the staple UI cannot bind it.\n` +
          `  Something else is listening there — possibly another \`staple open\`.\n` +
          `  Retry on a different port with \`--port <n>\`, or omit --port to let staple pick a free one.`,
      );
      handle.close();
      process.exit(4);
    }
    // Any other listen failure (EACCES on a privileged port, EADDRNOTAVAIL)
    // still has to be reported rather than becoming an uncaught 'error' event.
    console.error(`error(conflict): the staple UI could not listen on port ${port}: ${error.message}`);
    handle.close();
    process.exit(4);
  });

  /**
   * Browser launch, after listen and never before — plan §1: "Browser launch
   * happens only after the server is listening."
   *
   * Registered as a second 'listening' listener, so it runs after the banner
   * that `startUiServer` prints from its own listen callback. On the fallback
   * path both fire on the retry, which is why the printed URL and the opened URL
   * are read from the same live socket rather than from `options.port`.
   */
  handle.server.on("listening", () => {
    const address = handle.server.address();
    const bound = typeof address === "object" && address ? address.port : port;
    boundPort = bound;
    const build = runningBuild();
    writeServerRecord(home, {
      pid: process.pid,
      port: bound,
      mode: scope.hub ? "hub" : "workspace",
      version: STAPLE_RELEASE,
      commit: build.commit ?? null,
      channel: build.channel,
      startedAt: new Date().toISOString(),
    });
    if (!built) return; // nothing to look at yet; the hint is already on stderr
    // The page the banner names: on the all-workspaces page, the workspace this was started in.
    const url = `http://localhost:${bound}${landing}`;

    if (launched.afterUpdate || !browserDecision(options, deps).launch) return;

    // No ?token= — the server seeds the token into pages served to loopback hosts.
    const result = launchBrowser(url, deps.openBrowser);
    if (!result.ok) {
      // Plan edge case "Browser command fails | Server works but appears broken":
      // print the usable URL and keep the foreground server running.
      console.error(`staple ui — could not launch a browser (${result.error}). Open ${url} yourself.`);
    }
  });

  return handle;
}

/**
 * The command surface.
 *
 * `--no-open` is accepted as a synonym for `--no-browser` because `staple ui`
 * has shipped it since before this ticket and the plan keeps `ui` as "a
 * compatibility alias for `open`" for at least one minor release. One flag set,
 * one implementation: an alias that drifts is worse than no alias.
 */
export async function runOpenCommand(argv: string[], deps: OpenDeps = {}): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      db: { type: "string" },
      ws: { type: "string" },
      port: { type: "string" },
      hub: { type: "boolean" },
      single: { type: "boolean" },
      browser: { type: "boolean" },
      "no-browser": { type: "boolean" },
      "no-open": { type: "boolean" },
      new: { type: "boolean" },
      json: { type: "boolean" },
    },
  });

  if (values.json) {
    // Plan: "`--json` is invalid for the long-lived server." Accepted by the
    // parser and refused here on purpose — a hard parse error would say
    // "Unknown option --json" about a flag the help text calls global.
    throw new StapleError(
      "validation",
      "--json is not available for `staple open`: it runs a server in the foreground and never produces a finite result. " +
        "Use `staple ls --json`, `staple inbox --json`, or `staple doctor --json` instead.",
    );
  }
  if (values.browser && (values["no-browser"] || values["no-open"])) {
    throw new StapleError("validation", "--browser and --no-browser contradict each other; pass one.");
  }

  await launchOpen(
    {
      db: values.db,
      ws: values.ws,
      hub: values.hub === true,
      single: values.single === true,
      explicitPort: values.port === undefined ? null : parsePort(values.port),
      configPort: effectiveConfig().settings.port.value,
      browser: values.browser === true,
      noBrowser: values["no-browser"] === true || values["no-open"] === true,
      fresh: values.new === true,
    },
    deps,
  );
}
