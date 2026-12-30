import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { readCurrent } from "../../install/current.js";
import { defaultBinDir } from "../../install/launcher.js";
import { rollbackRuntime } from "../../install/runtime.js";
import { runtimeDir } from "../../install/types.js";
import {
  probeHealth,
  processAlive,
  readHomeUiToken,
  readRestartPort,
  readServerRecords,
  requestRestart,
  serverRecordDir,
  type HealthReport,
} from "../../ui/running-server.js";
import type { BuildIdentity } from "./compare.js";
import { installedBuild, sameBuild } from "./state.js";

export type RestartResult =
  | { outcome: "restarted" | "skipped"; warnings?: string[] }
  | { outcome: "rolled_back"; rolledBackTo: string; error: string; warnings?: string[] }
  /** A server failed its health check and the previous runtime could not be selected again. */
  | { outcome: "failed"; error: string; warnings?: string[] };

export interface RestartOptions {
  home: string;
  /** Where the launcher lives; a rollback refreshes it. */
  binDir?: string;
  /** How long each server has to answer as the selected runtime. */
  timeoutMs?: number;
  pollMs?: number;
  onCheckingHealth?: () => void;
}

/** A server that agreed to restart. */
interface RestartingServer {
  port: number;
  pid: number;
  supervised: boolean;
  /** When the process that was asked had started: a different answer is its successor's. */
  startedAt: string;
}

const STATUS_HINT = "Run `staple install status`.";

/**
 * Restart this home's servers onto the runtime `current.json` selects and check that each comes
 * back as it, on its own port. Health is asked before anything opens a workspace.
 *
 * When one does not, the runtime goes back to the previous version, once, and every server that
 * was restarted is restarted again. If the previous version fails too, nothing more is tried.
 */
export async function restartAndVerifyServers(options: RestartOptions): Promise<RestartResult> {
  const { home, binDir = defaultBinDir(), timeoutMs = 30_000, pollMs = 200 } = options;
  const warnings: string[] = [];
  const pointer = readCurrent(home);
  const records = readServerRecords(home);
  if (!pointer || records.length === 0) return { outcome: "skipped", warnings };
  const token = readHomeUiToken(home);
  if (token === null) {
    return { outcome: "skipped", warnings: ["Restart Staple to finish: this home has no UI token to ask its servers with."] };
  }

  const target = installedBuild(home, pointer.version);
  const targetEntry = join(runtimeDir(home), ...pointer.entrypoint.split("/"));
  const askedAt = Date.now();
  const servers: RestartingServer[] = [];
  await Promise.all(records.map(async ({ port, pid }) => {
    const health = await probeHealth(port, token);
    // Another home's server, another program, or a record that outlived its server.
    if (health === null || health.pid !== pid || sameBuild(health, target)) return;
    const reply = await ask(port, token, target);
    if (reply?.restarting) servers.push({ port, pid, supervised: reply.supervised, startedAt: health.startedAt });
    else warnings.push(`Restart Staple to finish: the server on port ${port} (pid ${pid}) still runs ${health.version}.`);
  }));
  if (servers.length === 0) return { outcome: "skipped", warnings };

  options.onCheckingHealth?.();
  const wait = { home, token, timeoutMs, pollMs };
  const failed = await unhealthy(servers, (server) => becomes(server, target, wait, targetEntry, askedAt));
  if (failed.length === 0) return { outcome: "restarted", warnings };
  const failure = `Staple ${target.version} failed its health check on ${ports(failed)}.`;

  const rollbackAt = Date.now();
  try {
    rollbackRuntime({ home, binDir });
  } catch (error) {
    // The pointer moves first, so a launcher that could not be refreshed is still a rollback.
    if (readCurrent(home)?.version !== pointer.previousVersion) {
      return { outcome: "failed", error: `${failure} It could not be rolled back: ${(error as Error).message} ${STATUS_HINT}`, warnings };
    }
    warnings.push("The launcher was not refreshed: " + (error as Error).message);
  }
  const previous = installedBuild(home, pointer.previousVersion!);
  const rolledBackPointer = readCurrent(home);
  const previousEntry = rolledBackPointer ? join(runtimeDir(home), ...rolledBackPointer.entrypoint.split("/")) : null;

  const returning = servers.filter(({ port, pid, supervised }) => {
    // Nothing is left to start a server that replaced itself in place and then died.
    if (supervised || processAlive(pid)) return true;
    warnings.push(`The server on port ${port} stopped. Start Staple again.`);
    return false;
  });
  const stillFailed = await unhealthy(returning, (server) => returnsTo(server, previous, wait, previousEntry, rollbackAt));
  return {
    outcome: "rolled_back",
    rolledBackTo: previous.version,
    error: stillFailed.length === 0
      ? failure
      : `${failure} ${previous.version} was restored and failed its health check too, on ${ports(stillFailed)}. ${STATUS_HINT}`,
    warnings,
  };
}

function ask(port: number, token: string, target: BuildIdentity) {
  return requestRestart(port, token, {
    targetVersion: target.version, targetCommit: target.commit ?? null, startedAt: new Date().toISOString(),
  });
}

function ports(servers: RestartingServer[]): string {
  return (servers.length === 1 ? "port " : "ports ") + servers.map(({ port }) => port).join(", ");
}

async function unhealthy(servers: RestartingServer[], check: (server: RestartingServer) => Promise<boolean>) {
  const healthy = await Promise.all(servers.map(check));
  return servers.filter((_, i) => !healthy[i]);
}

interface Wait {
  home: string;
  token: string;
  timeoutMs: number;
  pollMs: number;
}

function sameEntryPath(a: string, b: string): boolean {
  if (a === b) return true;
  const norm = (path: string) => {
    try { return realpathSync(path); } catch { return resolve(path); }
  };
  return norm(a) === norm(b);
}

/**
 * Whether the launcher supervising `port` has already recorded a non-zero exit for `expectedEntry`
 * since `sinceMs`. Lets a broken runtime that crashes on boot roll back immediately instead of
 * waiting out the full health timeout.
 */
function supervisorFailed(home: string, port: number, expectedEntry: string, sinceMs: number): boolean {
  const dir = serverRecordDir(home);
  let names: string[];
  try { names = readdirSync(dir); } catch { return false; }
  for (const name of names) {
    const match = /^(\d+)\.failed$/.exec(name);
    if (!match) continue;
    const owner = Number(match[1]);
    if (readRestartPort(home, owner) !== port) continue;
    try {
      const raw = JSON.parse(readFileSync(join(dir, name), "utf8")) as { entry?: unknown; at?: unknown };
      if (typeof raw.entry === "string" && typeof raw.at === "number" &&
          raw.at >= sinceMs && sameEntryPath(raw.entry, expectedEntry)) {
        return true;
      }
    } catch {
      // Ignore partial or unreadable marker and keep polling.
    }
  }
  return false;
}

/** Ask for health until `judge` has a verdict; no verdict in time is a failure. */
async function pollHealth(
  port: number,
  wait: Wait,
  judge: (health: HealthReport) => Promise<boolean | null> | boolean | null,
  onAbsent?: () => boolean | null,
) {
  const deadline = Date.now() + wait.timeoutMs;
  while (Date.now() < deadline) {
    const health = await probeHealth(port, wait.token);
    const verdict = health ? await judge(health) : onAbsent?.() ?? null;
    if (verdict !== null) return verdict;
    await new Promise((resolve) => setTimeout(resolve, wait.pollMs));
  }
  return false;
}

/** Whether the server comes back as `target`. A successor that is any other build has failed already. */
function becomes({ port, pid, supervised, startedAt }: RestartingServer, target: BuildIdentity, wait: Wait, expectedEntry: string, sinceMs: number) {
  return pollHealth(
    port,
    wait,
    (health) => sameBuild(health, target) ? true : health.startedAt === startedAt ? null : false,
    () => supervised
      ? (supervisorFailed(wait.home, port, expectedEntry, sinceMs) ? false : null)
      : (processAlive(pid) ? null : false),
  );
}

/**
 * Whether the server comes back as the runtime rolled back to. One the failed runtime still
 * answers on is asked to restart, once; the launcher replaces one that crashed or hangs.
 */
function returnsTo({ port, pid, supervised }: RestartingServer, previous: BuildIdentity, wait: Wait, expectedEntry: string | null, sinceMs: number) {
  let asked = false;
  return pollHealth(
    port,
    wait,
    async (health) => {
      if (sameBuild(health, previous)) return true;
      if (!asked) {
        asked = true;
        await ask(port, wait.token, previous);
      }
      return null;
    },
    () => supervised
      ? (expectedEntry && supervisorFailed(wait.home, port, expectedEntry, sinceMs) ? false : null)
      : (processAlive(pid) ? null : false),
  );
}
