// Fail the process even if the CLI handles a failed connection or database open.
import { lstatSync, realpathSync, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { Socket } from "node:net";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
// Load the mutable built-in before an ESM import can capture DatabaseSync.
const sqlite = process.getBuiltinModule("node:sqlite");

function refuse(reason) {
  writeSync(2, reason + "\n");
  process.exit(77);
}

const scratch = realpathSync(process.env.TMPDIR);
function check(path) {
  if (path === ":memory:") return;
  if (typeof path === "string" && !path.startsWith("file:")) {
    let parent = resolve(path);
    while (!lstatSync(parent, { throwIfNoEntry: false })) parent = dirname(parent);
    const real = realpathSync(parent);
    if (real === scratch || real.startsWith(scratch + sep)) return;
  }
  refuse("SQLite outside scratch directory");
}

sqlite.DatabaseSync = class extends sqlite.DatabaseSync {
  constructor(path, ...options) {
    // The move preview peeks at a WAL-free database via this exact SQLite URI.
    if (typeof path === "string" && path.startsWith("file:") && options[0]?.readOnly) {
      const file = fileURLToPath(path);
      if (path !== pathToFileURL(file).href + "?immutable=1") refuse("Unexpected SQLite URI");
      check(file);
    } else check(path);
    super(path, ...options);
  }
};
syncBuiltinESMExports();

const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof first === "object" ? first.host : args[1];
  // tsx checks for a local IPC pipe in the scratch TMPDIR.
  if (first.path) check(first.path);
  else if (host !== "127.0.0.1") refuse("non-loopback connect");
  return connect.apply(this, args);
};

// Lose the acknowledgement exactly between the committed push and its first
// response byte. The next process opens the same data directory after SIGKILL.
if (process.env.KILL_AFTER_PUSH) {
  const { ServerResponse } = await import("node:http");
  const writeHead = ServerResponse.prototype.writeHead;
  ServerResponse.prototype.writeHead = function (status, ...args) {
    if (status === 200 && this.req.method === "POST" && this.req.url.endsWith("/ops")) {
      process.kill(process.pid, "SIGKILL");
    }
    return writeHead.call(this, status, ...args);
  };
}
