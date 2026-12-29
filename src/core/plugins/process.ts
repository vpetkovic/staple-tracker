import { spawn, spawnSync, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { appendFileSync, closeSync, constants, lstatSync, openSync, renameSync } from "node:fs";
import { join } from "node:path";
import { runningBuild } from "../../package/version.js";
import { StapleError } from "../types.js";
import { checkCompatibility } from "./compatibility.js";
import { redactStream, type pluginEnvironment } from "./environment.js";
import { hashPluginTree, inspectPlugin, pluginDirectory, protectPluginTree, type InstalledPlugin } from "./inventory.js";
import { PLUGIN_LIMITS as limits } from "./limits.js";
import { pluginPaths, type PluginPaths } from "./paths.js";
import { RpcPeer } from "./rpc.js";
import type { RpcParams } from "./protocol.js";

export interface ProcessOptions {
  home?: string;
  startupMs?: number;
  shutdownMs?: number;
}

const children = new Set<ChildProcess>();
function killTree(child: ChildProcess) {
  if (!child.pid) return;
  try {
    if (process.platform === "win32") {
      spawnSync(join(process.env.SystemRoot!, "System32", "taskkill.exe"), ["/pid", String(child.pid), "/T", "/F"],
        { shell: false, stdio: "ignore", windowsHide: true, timeout: 2000 });
      child.kill("SIGKILL");
    } else process.kill(-child.pid, "SIGKILL");
  } catch { /* The group may already be gone. */ }
}

function killAll() { for (const child of children) killTree(child); }
function onSignal(signal: NodeJS.Signals) {
  // Preserve the default exit status when the host has no signal handler of its own.
  if (process.listenerCount(signal) === 1) {
    killAll();
    process.off(signal, onSignal);
    process.kill(process.pid, signal);
  }
}
const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
function watch(child: ChildProcess) {
  if (!children.size) {
    process.on("exit", killAll);
    for (const signal of signals) process.prependListener(signal, onSignal);
  }
  children.add(child);
}
function unwatch(child: ChildProcess) {
  children.delete(child);
  if (!children.size) {
    process.off("exit", killAll);
    for (const signal of signals) process.off(signal, onSignal);
  }
}

const logBytes = 1024 * 1024;
function diagnostics(paths: PluginPaths, id: string, secrets: string[]) {
  const file = join(paths.logs, id + ".log");
  const redact = redactStream(secrets);
  return (chunk?: Buffer) => {
    try {
      const bytes = Buffer.from(redact(chunk));
      if (!bytes.length) return;
      pluginDirectory(paths, paths.logs, true);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1)) return;
      if (stat && stat.size + bytes.length > logBytes) renameSync(file, file + ".1");
      const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
      try { appendFileSync(fd, bytes.subarray(-logBytes)); }
      finally { closeSync(fd); }
    } catch { /* A full or unavailable log directory cannot stop the host. */ }
  };
}

export function launchPlugin(id: string, digest: string, init: Omit<RpcParams<"initialize">, "host" | "version">,
  environment: ReturnType<typeof pluginEnvironment>, options: ProcessOptions, onCrash: () => void) {
  const plugin = inspectPlugin(id, options.home);
  const prefix = "Plugin " + id + ": ";
  if ("problem" in plugin) throw new StapleError(plugin.incompatible ? "protocol_unsupported" : "validation", prefix + plugin.problem);
  if (plugin.active.digest !== digest)
    throw new StapleError("forbidden", prefix + "content changed. Review staple plugins enable " + id + ".");
  return start(plugin, init, environment, options, onCrash);
}

/** A candidate is published by digest but has no active pointer yet. Never
 * expose its peer or register host callbacks during the handshake. */
export async function probePlugin(plugin: InstalledPlugin, init: Omit<RpcParams<"initialize">, "host" | "version">,
  environment: ReturnType<typeof pluginEnvironment>, home?: string) {
  const paths = pluginPaths(home);
  const root = join(paths.artifacts, plugin.id, plugin.active.digest);
  if (!pluginDirectory(paths, root) || hashPluginTree(root) !== plugin.active.digest)
    throw new StapleError("conflict", "Plugin files changed. Review the source again.");
  const child = start(plugin, init, environment, { home }, () => {});
  try { await child.ready; } finally { await child.stop(); }
}

function start(plugin: InstalledPlugin, init: Omit<RpcParams<"initialize">, "host" | "version">,
  environment: ReturnType<typeof pluginEnvironment>, options: ProcessOptions, onCrash: () => void) {
  const { id, active: { digest } } = plugin;
  const paths = pluginPaths(options.home);
  const prefix = "Plugin " + id + ": ";
  const compatibility = checkCompatibility(plugin.manifest, { platform: process.platform, nodeVersion: process.versions.node });
  if (!compatibility.compatible) throw new StapleError("protocol_unsupported", prefix + compatibility.reasons.join(" "));
  const entry = plugin.manifest.entrypoint;
  const cwd = join(paths.artifacts, id, digest);
  const executable = entry.type === "node" ? process.execPath : entry.command;
  const args = entry.type === "node" ? [join(cwd, entry.path)] : entry.args;
  const cannotStart = new StapleError("unavailable", prefix + "cannot start the executable. Check staple plugins info " + id + ".");
  let child: ChildProcessWithoutNullStreams;
  try {
    protectPluginTree(cwd);
    child = spawn(executable, args, {
      cwd, env: environment.env, shell: false, windowsHide: true, detached: process.platform !== "win32", stdio: "pipe",
    });
  } catch { throw cannotStart; }
  watch(child);
  child.unref();
  for (const stream of child.stdio) (stream as { unref?: () => void }).unref?.();
  // Idle sessions must not keep the host alive. Once closing, keep both the
  // process and its pipes referenced until "close", including after "exit".
  function reap() {
    child.ref();
    for (const stream of child.stdio) (stream as { ref?: () => void }).ref?.();
  }
  const log = diagnostics(paths, id, environment.secrets);
  child.stderr.on("data", log).on("error", () => {}).once("end", () => log());

  let stopping = false;
  let exited = false;
  const peer = new RpcPeer(id, child.stdout, child.stdin, () => {
    if (!stopping) {
      reap();
      onCrash();
      if (!exited) killTree(child);
    }
  }, environment.secrets);
  const closed = new Promise<void>(resolve => {
    child.on("error", () => peer.close(cannotStart));
    child.once("exit", () => {
      exited = true;
      reap();
      // A descendant can inherit a pipe and keep "close" from ever arriving.
      if (process.platform !== "win32") killTree(child);
      unwatch(child);
    });
    child.once("close", () => {
      unwatch(child);
      peer.close();
      resolve();
    });
  });
  let initialized = false;
  const ready = peer.request("initialize", {
    ...init, version: compatibility.version, host: { name: "Staple", version: runningBuild().version },
  }, { timeoutMs: Math.min(options.startupMs ?? limits.startupMs, limits.startupMs) })
    .then(() => { initialized = true; }, error => { peer.close(); throw error; });

  function stop(force = false) {
    if (stopping || exited) return closed;
    stopping = true;
    reap();
    if (force || !initialized) {
      peer.close();
      killTree(child);
    } else {
      const grace = Math.min(options.shutdownMs ?? limits.shutdownMs, limits.shutdownMs);
      const deadline = setTimeout(() => killTree(child), grace);
      void closed.then(() => clearTimeout(deadline));
      void peer.request("shutdown", {}, { timeoutMs: grace }).then(() => child.stdin.end(), () => killTree(child));
    }
    return closed;
  }
  return { peer, ready, isReady: () => initialized, stop, closed };
}
