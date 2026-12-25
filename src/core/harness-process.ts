/**
 * Which running agent program this process belongs to: the nearest ancestor that is one of the
 * CLIs `run-hook-providers.ts` knows, as a hash of the machine, its pid and when it started.
 *
 * A session id is not enough to tell two writers apart. After `/clear` Claude Code gives its shells
 * a new id while the MCP servers it started keep the old one, and Codex starts MCP servers without
 * any. They still run under the same program, which is what this names. It is null where no agent
 * is found (a person's terminal, a sandbox that hides its parents) and on Windows, where the
 * ancestry is not read. Nothing here throws, and no pid or time leaves it unhashed.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { hostFingerprint } from "./host-id.js";
import { HOOK_PROVIDERS } from "./run-hook-providers.js";

export interface ProcessInfo {
  readonly ppid: number;
  /** When it started, in whatever form never changes while it runs and is not used again by its pid. */
  readonly started: string;
  /** What it may be called: its command name, its executable, the script or package it runs. */
  readonly names: readonly string[];
}
export type ReadProcess = (pid: number) => ProcessInfo | null;

const AGENTS: ReadonlySet<string> = new Set(Object.values(HOOK_PROVIDERS).flatMap(({ name, processNames = [] }) => [name, ...processNames]));
const INTERPRETER = /^(?:node|nodejs|bun|deno)$/;

const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1).toLowerCase();

/** The names in a command line. A script's is its file and its npm package, since an agent may start from either. */
export function commandNames(argv: readonly string[]): string[] {
  const program = baseName(argv[0] ?? "");
  if (!INTERPRETER.test(program)) return [program];
  const script = argv.slice(1).find((arg) => !arg.startsWith("-")) ?? "";
  const named = /.*\/node_modules\/(?:@[^/]+\/)?([^/]+)\//.exec(script)?.[1];
  return [baseName(script).replace(/\.[cm]?js$/, ""), ...(named ? [named.toLowerCase()] : [])];
}

/** The nearest agent at or above `pid`. */
export function harnessAbove(pid: number, read: ReadProcess): { pid: number; started: string } | null {
  const seen = new Set<number>();
  for (let at = pid; at > 1 && !seen.has(at); ) {
    seen.add(at);
    const found = read(at);
    if (found === null) return null;
    if (found.names.some((name) => AGENTS.has(name))) return { pid: at, started: found.started };
    at = found.ppid;
  }
  return null;
}

export function processRef(host: string, { pid, started }: { pid: number; started: string }): string {
  return createHash("sha256").update(`harness-process:${host}:${pid}:${started}`, "utf8").digest("hex").slice(0, 16);
}

/** Linux: ticks since boot, with the boot they count from. `ps` rounds them to a second that can move. */
function readProc(): ReadProcess {
  const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  return (pid) => {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const open = stat.indexOf("(");
      const close = stat.lastIndexOf(")");
      // After the command name: state, ppid, ..., and the start time as the twentieth.
      const fields = stat.slice(close + 2).split(" ");
      const argv = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      return { ppid: Number(fields[1]), started: `${boot}:${fields[19]}`, names: [stat.slice(open + 1, close).toLowerCase(), ...commandNames(argv)] };
    } catch {
      return null;
    }
  };
}

/** Every process in `ps -o pid=,ppid=,lstart=,command=` output. */
export function parsePs(output: string): ReadProcess {
  const rows = new Map<number, ProcessInfo>();
  for (const line of output.split("\n")) {
    const row = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/.exec(line);
    if (row) rows.set(Number(row[1]), { ppid: Number(row[2]), started: row[3]!.replace(/\s+/g, " "), names: commandNames(row[4]!.split(" ")) });
  }
  return (pid) => rows.get(pid) ?? null;
}

function readPs(): ReadProcess {
  return parsePs(execFileSync("/bin/ps", ["-axww", "-o", "pid=,ppid=,lstart=,command="], {
    encoding: "utf8", timeout: 2_000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], env: { LC_ALL: "C", TZ: "UTC" },
  }));
}

let own: string | null | undefined;

/** The agent program this process runs under, hashed; null when none is found. Read once: it cannot change. */
export function harnessProcessRef(): string | null {
  if (own !== undefined) return own;
  try {
    const read = process.platform === "win32" ? null : process.platform === "linux" ? readProc() : readPs();
    const agent = read && harnessAbove(process.ppid, read);
    own = agent ? processRef(hostFingerprint(), agent) : null;
  } catch {
    own = null;
  }
  return own;
}
