/**
 * Finding a page for every workspace that is already running on this computer.
 *
 * Two readers need the same answer. `staple open` asks before it binds a port, so a second
 * launch opens the browser on the server that is already up instead of starting another one on
 * a fallback port. A one-workspace server asks when its page boots (`/api/bootstrap`
 * `allWorkspaces`), so that page can link to the rest.
 *
 * The answer is a record plus a check. Every `staple open` writes
 * `<home>/runtime/servers/<pid>.json` (its pid, port, mode, version and start time) once it is
 * listening and removes it when it shuts down. A record is only a lead: it can be stale (a
 * killed process, a port taken over since), so nothing is trusted until `GET /api/health`
 * answers on that port with this home's UI token. The token is what makes it the same home:
 * every home mints its own, and a server that holds another one answers 401.
 *
 * The probe is loopback only, bounded (500ms), and opens no database on either side.
 */
import { request } from "node:http";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../config/atomic.js";
import { LABS_RELEASE } from "../core/labs-report.js";

/** The release this build is, `x.y.z`; `0.0.0-dev` from source. */
export const STAPLE_RELEASE: string = LABS_RELEASE;

/** How long a probe waits for `/api/health` before it counts the port as not running staple. */
export const HEALTH_TIMEOUT_MS = 500;

/** What `GET /api/health` answers. */
export interface HealthReport {
  app: "staple";
  version: string;
  /** `hub`: every workspace on this computer's list; `workspace`: one only. */
  mode: "hub" | "workspace";
  pid: number;
  /** The computer the server runs on, and whether the asking page is open from another one. */
  host: { name: string; remote: boolean };
  /** When the server started, ISO 8601. */
  startedAt: string;
}

/** One `<home>/runtime/servers/<pid>.json`. */
export interface ServerRecord {
  pid: number;
  port: number;
  mode: "hub" | "workspace";
  version: string;
  startedAt: string;
}

/** Where a home keeps the records of the servers running from it. */
export function serverRecordDir(home: string): string {
  return join(home, "runtime", "servers");
}

function recordPath(home: string, pid: number): string {
  return join(serverRecordDir(home), `${pid}.json`);
}

/** Whether a process with this pid exists (EPERM: it does, owned by someone else). */
export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parseRecord(raw: string): ServerRecord | null {
  try {
    const value = JSON.parse(raw) as Partial<ServerRecord>;
    if (
      typeof value.pid !== "number" ||
      typeof value.port !== "number" ||
      (value.mode !== "hub" && value.mode !== "workspace") ||
      typeof value.version !== "string" ||
      typeof value.startedAt !== "string"
    ) {
      return null;
    }
    return { pid: value.pid, port: value.port, mode: value.mode, version: value.version, startedAt: value.startedAt };
  } catch {
    return null;
  }
}

/** Every record whose process is still alive. Reads only; a stale file is left for the next writer. */
export function readServerRecords(home: string): ServerRecord[] {
  let names: string[];
  try {
    names = readdirSync(serverRecordDir(home));
  } catch {
    return [];
  }
  const records: ServerRecord[] = [];
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue;
    let raw: string;
    try {
      raw = readFileSync(join(serverRecordDir(home), name), "utf8");
    } catch {
      continue;
    }
    const record = parseRecord(raw);
    if (record !== null && `${record.pid}.json` === name && processAlive(record.pid)) records.push(record);
  }
  return records;
}

/**
 * Record this process's server, and drop the records of processes that are gone. Best effort: a
 * home that cannot be written loses only the lead, and the configured port is still probed.
 */
export function writeServerRecord(home: string, record: ServerRecord): void {
  try {
    for (const name of readdirSync(serverRecordDir(home))) {
      const match = /^(\d+)\.json$/.exec(name);
      if (match && Number(match[1]) !== record.pid && !processAlive(Number(match[1]))) {
        rmSync(join(serverRecordDir(home), name), { force: true });
      }
    }
  } catch {
    // no directory yet
  }
  try {
    writeFileAtomic(recordPath(home, record.pid), `${JSON.stringify(record)}\n`, { mode: 0o600, dirMode: 0o700 });
  } catch {
    // best effort
  }
}

/** Remove this process's record. */
export function removeServerRecord(home: string, pid: number): void {
  try {
    rmSync(recordPath(home, pid), { force: true });
  } catch {
    // best effort
  }
}

function parseHealth(raw: string): HealthReport | null {
  try {
    const value = JSON.parse(raw) as Partial<HealthReport>;
    if (value.app !== "staple") return null;
    if (value.mode !== "hub" && value.mode !== "workspace") return null;
    if (typeof value.version !== "string" || typeof value.pid !== "number") return null;
    return value as HealthReport;
  } catch {
    return null;
  }
}

/**
 * `GET http://127.0.0.1:<port>/api/health` with the token, or null: nothing listening, not
 * staple, another home's server (401), or no answer within the timeout.
 *
 * `node:http` with `agent: false` rather than `fetch`: a kept-alive pooled socket would hold a
 * CLI that has finished open until the pool let it go.
 */
export function probeHealth(port: number, token: string, timeoutMs: number = HEALTH_TIMEOUT_MS): Promise<HealthReport | null> {
  return new Promise((resolve) => {
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || listenedByAnotherUser(port)) {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (value: HealthReport | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path: "/api/health",
        method: "GET",
        agent: false,
        headers: { "x-staple-token": token, accept: "application/json", connection: "close" },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          finish(null);
          return;
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
          if (body.length > 4096) {
            req.destroy();
            finish(null);
          }
        });
        res.on("end", () => finish(parseHealth(body)));
        res.on("error", () => finish(null));
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      finish(null);
    }, timeoutMs);
    timer.unref();
    req.on("error", () => finish(null));
    req.end();
  });
}

/**
 * The uids of the sockets listening on loopback `port` in a `/proc/net/tcp` table: `local_address`
 * is `HEXIP:HEXPORT` (the IPv4 address little-endian), `st` 0A is LISTEN, and the eighth
 * column is the owner's uid.
 */
export function listenerUids(table: string, port: number): number[] {
  const hexPort = port.toString(16).toUpperCase().padStart(4, "0");
  const uids: number[] = [];
  for (const line of table.split("\n").slice(1)) {
    const columns = line.trim().split(/\s+/);
    if (columns.length < 8 || columns[3] !== "0A") continue;
    const [ip, at] = columns[1]!.split(":");
    if (at !== hexPort || (ip !== "0100007F" && ip !== "00000000")) continue;
    uids.push(Number(columns[7]));
  }
  return uids;
}

/**
 * Whether the port is held by another user of this computer, where the system says (Linux's
 * `/proc/net/tcp`). The probe sends this home's UI token, so it must not go to a listener some
 * other account put on the configured port while staple was down. Elsewhere, or when the table
 * cannot be read, there is nothing to tell and the token check is the gate, as for the page.
 */
function listenedByAnotherUser(port: number): boolean {
  const uid = process.getuid?.();
  if (uid === undefined || process.platform !== "linux") return false;
  let table: string;
  try {
    table = readFileSync("/proc/net/tcp", "utf8");
  } catch {
    return false;
  }
  return listenerUids(table, port).some((owner) => owner !== uid);
}

/** A page for every workspace found running. */
export interface RunningServer {
  port: number;
  health: HealthReport;
}

/**
 * The first all-workspaces server from this home that answers: on the given ports, in order,
 * then on the ports the live records name. Only a page for every workspace counts, so a
 * one-workspace server asking never finds itself. The ports are asked at once, so the whole
 * search waits one timeout at most, however many records there are.
 */
export async function findAllWorkspacesServer(input: {
  home: string;
  token: string;
  ports: readonly number[];
  /** false: only the given ports (an explicit `--port`). */
  records?: boolean;
  timeoutMs?: number;
}): Promise<RunningServer | null> {
  const candidates: number[] = [];
  for (const port of input.ports) if (!candidates.includes(port)) candidates.push(port);
  if (input.records !== false) {
    for (const record of readServerRecords(input.home)) {
      if (record.mode === "hub" && !candidates.includes(record.port)) candidates.push(record.port);
    }
  }
  const answers = await Promise.all(candidates.map((port) => probeHealth(port, input.token, input.timeoutMs)));
  const at = answers.findIndex((health) => health !== null && health.mode === "hub");
  return at === -1 ? null : { port: candidates[at]!, health: answers[at]! };
}

/** The home's UI token as `staple open` keeps it, or null when it has none yet. Never mints one. */
export function readHomeUiToken(home: string): string | null {
  try {
    const token = readFileSync(join(home, "ui-token"), "utf8").trim();
    return token === "" ? null : token;
  } catch {
    return null;
  }
}
