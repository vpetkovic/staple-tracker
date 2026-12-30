/**
 * Where the three triggers meet the three surfaces.
 *
 * Contract: `design/sync.md`, "Three consents" — *"After automatic — bounded
 * triggers only: startup, post-write, long-running session, pre-checkout."*
 * (On the absence of the fourth, see the header of `auto.ts`.)
 *
 * This module exists so that `src/cli.ts`, `src/mcp.ts` and `src/ui/server.ts`
 * each acquire a handful of lines rather than a policy. The three surfaces have
 * genuinely different shapes — one process per command, one process per session,
 * one process serving a page — and the difference between them is entirely in
 * *when* they call, never in *what* they are allowed to do. What they are allowed
 * to do is `auto.ts`, once, for all three.
 *
 * ## The everyday cost, stated plainly
 *
 * On a machine that has never connected anything, {@link runCommandTrigger} is
 * one `existsSync`. On a connected machine in manual mode it is that plus one
 * small file read. Only after both say yes does anything here open a database or
 * load the transport. That ordering is the reason a trigger can be registered on
 * the everyday path at all.
 */
import { spawn } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { credentialDir } from "./credential-store.js";
import { readWorkspaceManifest, workspaceIdentityDir } from "../repo-identity.js";
import { findWorkspaceDb } from "../workspace-resolve.js";
import { openWorkspace } from "../open.js";
import {
  AUTO_SYNC_SESSION_INTERVAL_MS,
  AUTO_SYNC_SHARED_SESSION_INTERVAL_MS,
  autoSyncConsented,
  autoSyncGate,
  type AutoSyncSkip,
  type AutoSyncTrigger,
} from "./auto.js";
import {
  AutoSyncScheduler,
  type AutoSyncOutcome,
  type AutoSyncSchedulerOptions,
  type AutoSyncTarget,
} from "./auto-sync.js";
import { Hub, isAbsentRow } from "../hub.js";
import { isSharedWorkspace, readMembersCache } from "./members-cache.js";

/**
 * The command→trigger table, and **absence means no trigger**.
 *
 * Explicit rather than a rule like "anything that is not a read", because the
 * safe default for a command nobody has thought about is silence. A new verb
 * gets an automatic sync when somebody decides it should, in this table, in a
 * diff a reviewer can see — not by inheriting one from a predicate.
 *
 * Three groups, and the reasons they differ:
 *
 * **Writes** produce local work other devices cannot see, so they are worth
 * going for promptly. `checkout`, `start`, `done`, `cancel` and `release` are
 * here rather than under a `pre-checkout` trigger; see `auto.ts` for why the
 * claim is pushed after it is taken rather than the world consulted before.
 *
 * **Reads** get `startup`, whose minute-long floor means a shell loop of `staple
 * ls` syncs once rather than once per iteration.
 *
 * `queue`, `settings`, `statuses`, `kinds`, `doc` and `milestone` are read OR
 * write depending on their subcommand, and they are all listed as writes. The
 * classification is deliberately coarse: the two triggers differ only in budget
 * and floor, so calling a read a write costs a slightly earlier sync, whereas
 * calling a write a read would leave new local work sitting for a minute. When a
 * coarse table has to be wrong somewhere, it should be wrong in the direction
 * that loses no data.
 *
 * **Absent entirely**: every `cloud` subcommand (`cloud sync` is the explicit
 * one — a trigger on it would be a recursion), `install`, `init` and `migrate`
 * (each mutates a home or moves a database, and a sync racing that is a bad
 * idea), `open` and `ui` and the bare command (the UI server registers its own,
 * and firing here as well would double every one of them), `help`, and `doctor`
 * — which exists to report what is wrong with a machine and must not change it.
 */
export const CLI_COMMAND_TRIGGERS: Readonly<Record<string, AutoSyncTrigger>> = {
  // Integration reads and machine-local configuration are filtered below.
  integrations: "post-write",
  // writes
  new: "post-write",
  checkout: "post-write",
  start: "post-write",
  done: "post-write",
  cancel: "post-write",
  status: "post-write",
  estimate: "post-write",
  release: "post-write",
  gate: "post-write",
  approve: "post-write",
  "request-changes": "post-write",
  block: "post-write",
  "blocked-by": "post-write",
  link: "post-write",
  source: "post-write",
  contract: "post-write",
  comment: "post-write",
  flow: "post-write",
  doc: "post-write",
  file: "post-write",
  void: "post-write",
  queue: "post-write",
  statuses: "post-write",
  kinds: "post-write",
  settings: "post-write",
  milestone: "post-write",
  add: "post-write",
  // `run continue` claims the ticket it hands out; the rest of `run` is machine-local.
  run: "post-write",
  // reads
  ls: "startup",
  show: "startup",
  tree: "startup",
  board: "startup",
  inbox: "startup",
  events: "startup",
};

/** Resolved from the flags a command was given, without opening anything. */
export interface AutoSyncLocation {
  readonly workspaceDir: string;
  readonly repositoryId: string;
}

/**
 * Where a `--db`/`--ws`-less command would find its workspace, and which
 * repository that is — or null.
 *
 * `findWorkspaceDb` walks up from the directory and returns a path; nothing is
 * opened. The manifest is one file read. Both are cheap enough to sit in front of
 * the consent check, which is the only reason the consent check can sit on the
 * everyday path.
 */
export function locateAutoSyncTarget(dbPath: string | null): AutoSyncLocation | null {
  if (dbPath === null) return null;
  const workspaceDir = workspaceIdentityDir(dbPath);
  const manifest = readWorkspaceManifest(dbPath);
  if (!manifest) return null;
  return { workspaceDir, repositoryId: manifest.repositoryId };
}

/**
 * `--db` / `--ws` off a raw argv, without `parseArgs`.
 *
 * The CLI's registration point is a single call after `main()` has returned, and
 * at that point the per-command `parseArgs` result is long out of scope. Running
 * `parseArgs` again is not possible — each command declares its own option set
 * and a shared parse would reject half of them. So this reads the two global
 * flags directly, in both spellings, and tolerates anything it does not
 * understand: a flag it fails to see costs at most a trigger that resolves the
 * wrong workspace's identity and is then refused by the gate, which is the
 * failure mode you want from a best-effort background hint.
 */
export function globalFlagsOf(argv: readonly string[]): { db?: string; ws?: string } {
  const values: { db?: string; ws?: string } = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    for (const key of ["db", "ws"] as const) {
      if (arg === `--${key}`) {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("-")) values[key] = next;
      } else if (arg.startsWith(`--${key}=`)) {
        values[key] = arg.slice(key.length + 3);
      }
    }
  }
  return values;
}

export interface CommandTriggerOptions {
  readonly home: string;
  readonly cwd?: string;
  /** Already-resolved workspace database path from the CLI command, avoiding a second hub/cwd walk. */
  readonly dbPath?: string;
  /** Injected in tests; production opens a real handle and closes it. */
  readonly open?: (dbPath: string) => { db: DatabaseSync; close: () => void };
  readonly scheduler?: (options: AutoSyncSchedulerOptions) => AutoSyncScheduler;
}

export interface SpawnCommandTriggerOptions {
  readonly home: string;
  readonly cwd?: string;
  readonly dbPath?: string;
  readonly entrypoint?: string;
  readonly now?: number;
}

export type SpawnCommandTriggerOutcome =
  | { readonly spawned: false; readonly reason: AutoSyncSkip }
  | { readonly spawned: true; readonly trigger: AutoSyncTrigger; readonly repositoryId: string };

type ResolvedCommandTarget =
  | { readonly ok: false; readonly reason: AutoSyncSkip }
  | {
      readonly ok: true;
      readonly trigger: AutoSyncTrigger;
      readonly dbPath: string;
      readonly location: AutoSyncLocation;
    };

function resolveCommandTriggerTarget(
  command: string | undefined,
  argv: readonly string[],
  options: Pick<CommandTriggerOptions, "home" | "cwd" | "dbPath">,
): ResolvedCommandTarget {
  if (command === "milestone" && argv[0] === "stream" && argv[1] === "ls") return { ok: false, reason: "no-connections" };
  if (command === "source" && argv[0] === "show") return { ok: false, reason: "no-connections" };
  if (command === "link" && argv.includes("--check")) return { ok: false, reason: "no-connections" };
  if (command === "integrations" && !["link", "create", "unlink", "refresh", "stack", "share"].includes(argv[0] ?? "")) {
    return { ok: false, reason: "no-connections" };
  }
  const trigger = command === undefined ? undefined : CLI_COMMAND_TRIGGERS[command];
  if (trigger === undefined) return { ok: false, reason: "no-connections" };

  /**
   * The fresh-install short circuit, and the first thing that happens.
   *
   * One `existsSync` on a directory that does not exist. Everything below —
   * walking for a workspace, reading a manifest, reading a connection record —
   * is skipped on every machine that has never connected a repository, which is
   * every machine until somebody decides otherwise.
   */
  if (!existsSync(credentialDir(options.home))) {
    return { ok: false, reason: "no-connections" };
  }

  const flags = globalFlagsOf(argv);
  let dbPath: string | null;
  try {
    dbPath =
      options.dbPath ??
      flags.db ??
      (flags.ws !== undefined ? hubWorkspaceDb(flags.ws) : findWorkspaceDb(options.cwd ?? process.cwd()));
  } catch {
    return { ok: false, reason: "no-identity" };
  }
  const location = locateAutoSyncTarget(dbPath);
  if (!location || dbPath === null) return { ok: false, reason: "no-identity" };
  return { ok: true, trigger, dbPath, location };
}

/**
 * Strip debugger / inline-eval flags from `process.execArgv` when spawning a
 * detached child while preserving loader flags (`--import`, `--require`) needed
 * when running from source via `tsx` or preloaded test harnesses.
 */
function childExecArgv(execArgv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < execArgv.length; i += 1) {
    const arg = execArgv[i]!;
    if (arg === "-e" || arg === "--eval" || arg === "-p" || arg === "--print") {
      i += 1;
      continue;
    }
    if (
      arg.startsWith("--inspect") ||
      arg.startsWith("--debug") ||
      arg.startsWith("--eval=") ||
      arg.startsWith("--print=")
    ) {
      continue;
    }
    out.push(arg);
  }
  return out;
}

/**
 * Spawn a detached background child to perform the CLI's automatic sync trigger.
 *
 * Runs every cheap local check first (`existsSync`, `autoSyncGate` for consent,
 * backoff and cooldown/floor) so no child process is spawned and no second
 * workspace database is opened when nothing is due. When a sync IS due, the
 * detached child runs `runAutoSyncWorker` with `.unref()` so the foreground CLI
 * exits immediately instead of blocking on offline/slow networks for 2-3s.
 */
export function spawnCommandTrigger(
  command: string | undefined,
  argv: readonly string[],
  options: SpawnCommandTriggerOptions,
): SpawnCommandTriggerOutcome {
  if (process.env.STAPLE_AUTO_SYNC_CHILD === "1") {
    return { spawned: false, reason: "cancelled" };
  }
  const resolved = resolveCommandTriggerTarget(command, argv, options);
  if (!resolved.ok) return { spawned: false, reason: resolved.reason };

  const decision = autoSyncGate({
    home: options.home,
    repositoryId: resolved.location.repositoryId,
    trigger: resolved.trigger,
    now: options.now,
  });
  if (!decision.allowed) {
    return { spawned: false, reason: decision.reason };
  }

  const entry = options.entrypoint ?? process.argv[1];
  if (!entry || !existsSync(entry)) {
    return { spawned: false, reason: "no-identity" };
  }

  const args = [
    ...childExecArgv(process.execArgv),
    entry,
    "__auto-sync",
    "--home",
    options.home,
    "--db",
    resolved.dbPath,
    "--trigger",
    resolved.trigger,
  ];
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      STAPLE_HOME: options.home,
      STAPLE_AUTO_SYNC_CHILD: "1",
    },
  });
  child.once("error", () => {});
  child.unref();
  return { spawned: true, trigger: resolved.trigger, repositoryId: resolved.location.repositoryId };
}

/**
 * The CLI's in-process automatic-sync trigger (also invoked directly by unit tests).
 *
 * **After**, not before, and not around. The command's output, its exit code and
 * its error envelope are already settled by the time this runs, so there is no
 * path by which an automatic sync can change what a script sees.
 */
export async function runCommandTrigger(
  command: string | undefined,
  argv: readonly string[],
  options: CommandTriggerOptions,
): Promise<AutoSyncOutcome> {
  const resolved = resolveCommandTriggerTarget(command, argv, options);
  if (!resolved.ok) return { status: "skipped", reason: resolved.reason };

  /**
   * The consent, checked before a database is opened.
   *
   * `autoSyncGate` would check it again — and does, inside the run, which is
   * where it is authoritative. This earlier check exists so that a connected
   * machine in manual mode never pays for opening a workspace it was never going
   * to sync.
   */
  if (!autoSyncConsented(options.home, resolved.location.repositoryId)) {
    return { status: "skipped", reason: "manual" };
  }

  const open = options.open ?? defaultOpen;
  let handle: { db: DatabaseSync; close: () => void };
  try {
    handle = open(resolved.dbPath);
  } catch {
    // An unreadable or migrating workspace is not this trigger's business.
    return { status: "skipped", reason: "no-identity" };
  }

  const scheduler = (options.scheduler ?? ((o) => new AutoSyncScheduler(o)))({ home: options.home });
  try {
    return await scheduler.request(
      { db: handle.db, repositoryId: resolved.location.repositoryId },
      resolved.trigger,
    );
  } finally {
    try {
      handle.close();
    } catch {
      /* already closed */
    }
  }
}

/**
 * The database a `--ws <slug|prefix>` names, read from the hub exactly as the CLI's own
 * `resolveWorkspace` reads it, and nothing opened. Without this every `--ws` write was
 * resolved against the current directory instead, so it was never pushed, and a workspace
 * joined from a link (home-resident, with no checkout to stand in) never synced at all.
 */
function hubWorkspaceDb(ws: string): string | null {
  const hub = Hub.open();
  try {
    const entry = hub.get(ws);
    return entry && !isAbsentRow(entry) ? entry.path : null;
  } finally {
    hub.close();
  }
}

/**
 * A handle of this trigger's OWN, closed in the caller's `finally`.
 *
 * Not the one the command used: by the time this runs that store is out of
 * scope, and reaching for it would have meant threading a handle through every
 * command case — the opposite of a thin registration. A second connection to the
 * same SQLite file in the same process is what WAL is for, and it is opened only
 * after the consent gate has already said yes, so no machine that has not opted
 * in ever pays for it.
 */
function defaultOpen(dbPath: string): { db: DatabaseSync; close: () => void } {
  const ws = openWorkspace(dbPath);
  return { db: ws.store.db, close: () => ws.store.db.close() };
}

// --------------------------------------------------------- long-running surfaces

export interface SurfaceAutoSyncOptions {
  readonly home: () => string;
  /**
   * The surface's own workspace resolution, which it already has and this module
   * must not duplicate: the UI server has `handleFor(slug)` over a hub, MCP has
   * `storeFor(ws)`. Returns null when there is no identity to sync — and **must
   * not throw**, because a trigger is never a reason for a request to fail.
   */
  readonly resolve: (ws?: string) => AutoSyncTarget | null;
  /**
   * The workspaces the startup and session triggers cover, read again on EVERY tick, so a
   * workspace registered after the surface started (a join from a link, in the web UI) is
   * covered from its next tick. Absent: the surface's one default workspace, as before.
   * The UI server in hub mode lists every hub workspace whose connection consents to
   * automatic sync; the gate inside each run stays the authority either way.
   */
  readonly targets?: () => ReadonlyArray<string | undefined>;
  readonly sessionIntervalMs?: number;
  /** The session interval for a shared workspace. Defaults to {@link AUTO_SYNC_SHARED_SESSION_INTERVAL_MS}. */
  readonly sharedSessionIntervalMs?: number;
  /** Whether a repository is shared on this machine. Defaults to its members cache. */
  readonly isShared?: (repositoryId: string) => boolean;
  readonly now?: () => number;
  readonly scheduler?: (options: AutoSyncSchedulerOptions) => AutoSyncScheduler;
}

/**
 * The UI server's and the MCP server's registration.
 *
 * Both are long-running, so both get the `session` trigger the contract names,
 * and both need `stop()` — a server that closed while a sync was in flight would
 * otherwise keep the process alive for the rest of the budget and, worse, keep
 * writing to a database handle its owner had just closed.
 */
export class SurfaceAutoSync {
  /**
   * Built on first use, not in the constructor.
   *
   * `stapleHome()` reads configuration and an environment variable, and a server
   * is constructed before it is listening — in tests, before `STAPLE_HOME` has
   * been pointed at the temporary home the case is about. Reading it lazily means
   * the home a run uses is the home in force when the run happens, which is the
   * only reading that is ever right.
   */
  /**
   * One scheduler PER REPOSITORY. A scheduler coalesces every request that arrives while a
   * run is in flight into that run and replays it with the in-flight run's target, so one
   * scheduler shared by a hub's workspaces turned "sync B" into "sync A again": B never ran.
   */
  private readonly schedulers = new Map<string, AutoSyncScheduler>();
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  /** When the session trigger last fired for each repository. */
  private readonly lastSession = new Map<string, number>();
  private sessionStartedAt = 0;

  constructor(private readonly options: SurfaceAutoSyncOptions) {}

  private ensure(repositoryId: string): AutoSyncScheduler {
    let scheduler = this.schedulers.get(repositoryId);
    if (!scheduler) {
      scheduler = (this.options.scheduler ?? ((o) => new AutoSyncScheduler(o)))({
        home: this.options.home(),
      });
      this.schedulers.set(repositoryId, scheduler);
    }
    return scheduler;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private targetsOf(ws?: string): ReadonlyArray<string | undefined> {
    if (ws !== undefined || !this.options.targets) return [ws];
    try {
      return this.options.targets();
    } catch {
      return [];
    }
  }

  private shared(repositoryId: string): boolean {
    try {
      return this.options.isShared
        ? this.options.isShared(repositoryId)
        : isSharedWorkspace(readMembersCache(this.options.home(), repositoryId));
    } catch {
      return false;
    }
  }

  /**
   * Fire and forget, with every failure absorbed.
   *
   * The three public triggers below all funnel through here, and none of them
   * returns a promise the surface has to handle. A UI route that awaited its own
   * post-write sync would make every write on a connected machine as slow as the
   * link, which is precisely the *"a tracker command never blocks indefinitely on
   * the sync service"* failure wearing a different hat.
   */
  private fire(trigger: AutoSyncTrigger, ws?: string, due?: (repositoryId: string) => boolean): void {
    if (this.stopped) return;
    let target: AutoSyncTarget | null;
    try {
      target = this.options.resolve(ws);
    } catch {
      return;
    }
    if (!target) return;
    if (due && !due(target.repositoryId)) return;
    try {
      void this.ensure(target.repositoryId)
        .request(target, trigger)
        .catch(() => undefined);
    } catch {
      /* an unusable home is not a reason for a request to fail */
    }
  }

  /** Once, when the server binds or the transport connects: every workspace it covers. */
  startup(ws?: string): void {
    for (const target of this.targetsOf(ws)) this.fire("startup", target);
  }

  /** After a mutating route or a mutating tool has already answered. */
  postWrite(ws?: string): void {
    this.fire("post-write", ws);
  }

  /**
   * The long-running-session trigger.
   *
   * `unref`'d, so it can never be the reason a process refuses to exit — a server
   * that has closed its socket and finished its work must not be held open by its
   * own heartbeat. And it is a plain interval rather than a self-rescheduling
   * timeout so that a run which overruns the interval does not compound: the next
   * tick coalesces into the run already in flight and adds at most one follow-up.
   */
  startSession(ws?: string): void {
    if (this.timer) return;
    const every = this.options.sessionIntervalMs ?? AUTO_SYNC_SESSION_INTERVAL_MS;
    const sharedEvery = Math.min(every, this.options.sharedSessionIntervalMs ?? AUTO_SYNC_SHARED_SESSION_INTERVAL_MS);
    this.sessionStartedAt = this.now();
    /**
     * The timer ticks at the shorter of the two intervals; each workspace fires when ITS
     * interval has passed since it last fired (or since the session started). A solo
     * workspace therefore still syncs every `every`, exactly as before, and a shared one
     * every `sharedEvery`. The targets are re-read on every tick.
     */
    this.timer = setInterval(() => this.tickSession(ws), sharedEvery);
    this.timer.unref?.();
  }

  /** Run one session tick now. For tests: the interval does exactly this. */
  tickSession(ws?: string): void {
    const every = this.options.sessionIntervalMs ?? AUTO_SYNC_SESSION_INTERVAL_MS;
    const sharedEvery = Math.min(every, this.options.sharedSessionIntervalMs ?? AUTO_SYNC_SHARED_SESSION_INTERVAL_MS);
    for (const target of this.targetsOf(ws)) {
      this.fire("session", target, (repositoryId) => {
        const now = this.now();
        const last = this.lastSession.get(repositoryId) ?? this.sessionStartedAt;
        if (now - last < (this.shared(repositoryId) ? sharedEvery : every)) return false;
        this.lastSession.set(repositoryId, now);
        return true;
      });
    }
  }

  /**
   * *"Disabling automatic mode stops background requests while preserving manual
   * sync."* This is the in-process half: the interval stops, the in-flight run's
   * transport is aborted, and every later request is refused. The durable half is
   * the consent record — a new process reads `auto: false` and never reaches a
   * scheduler at all.
   */
  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const scheduler of this.schedulers.values()) scheduler.stop();
  }

  /** For tests, and for a surface that wants to report whether one is running. */
  get busy(): boolean {
    return [...this.schedulers.values()].some((scheduler) => scheduler.busy);
  }

  /** True while a sync run is currently in flight for `repositoryId`. */
  isRepositoryBusy(repositoryId: string): boolean {
    return this.schedulers.get(repositoryId)?.busy === true;
  }
}
