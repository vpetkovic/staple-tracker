// Run after npm run build:server --prefix worker. Needs both dependency trees.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { build } from "esbuild";

import type { SyncReport } from "../src/core/cloud/sync.js";

type Connected = { connection: { deviceId: string; credentialMechanism: string } };

// Connect and join print a preview followed by the result.
function json<T>(output: string): T {
  return JSON.parse(output.trim().split(/\n(?=\{)/).at(-1)!);
}

const cliPath = join(import.meta.dirname, "../src/cli.ts");
const bundle = join(import.meta.dirname, "../worker/dist/server.mjs");
const guard = join(import.meta.dirname, "sync-client-guard.mjs");

test("the CLI syncs through the bundled server", { timeout: 120_000 }, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "staple-sync-")));
  const running = new Set<() => Promise<void>>();
  const logs: string[] = [];
  let approvalCode: string | undefined;
  let complete = false;
  t.after(async () => {
    await Promise.all([...running].map(stop => stop()));
    if (!complete) for (const log of logs) t.diagnostic(log);
    rmSync(root, { recursive: true, force: true });
  });
  for (let p = root; ; p = dirname(p)) {
    assert(!existsSync(join(p, ".git")), "run with a temporary directory outside git");
    if (dirname(p) === p) break;
  }

  // Bundle the source CLI once into the scratch tree so ~55 child spawns run
  // plain Node ESM instead of paying tsx startup on every invocation.
  const cliBundleDir = join(root, "cli-bundle");
  await build({
    entryPoints: [cliPath],
    outdir: cliBundleDir,
    entryNames: "cli",
    chunkNames: "chunks/[name]-[hash]",
    outExtension: { ".js": ".mjs" },
    bundle: true,
    splitting: true,
    minify: true,
    format: "esm",
    platform: "node",
    target: "node22.16",
    logLevel: "warning",
  });
  const cliBundle = join(cliBundleDir, "cli.mjs");
  const compileCacheDir = join(root, "compile-cache");
  mkdirSync(compileCacheDir, { recursive: true });

  function redact(text: string) {
    if (approvalCode) text = text.replaceAll(approvalCode, "[redacted]");
    return text.replace(/stpl_[\w-]+/g, "[redacted]")
      .replace(/("code":\s*)"[^"]+"(?=,\s*"(?:expiresAt|member)")/g, '$1"[redacted]"')
      .replace(/cloud approve \S+/g, "cloud approve [redacted]");
  }

  function launch(name: string, args: string[], env: NodeJS.ProcessEnv = {}) {
    const home = join(root, name, "home");
    mkdirSync(home, { recursive: true });
    const cwd = join(root, name, "workspace");
    mkdirSync(cwd, { recursive: true });
    // No inherited tracker, agent or OS credential helper settings.
    const child = spawn(process.execPath, ["--import", guard, ...args], {
      cwd, stdio: ["ignore", "pipe", "pipe"],
      env: {
        HOME: home, STAPLE_HOME: home, USER: name, TMPDIR: dirname(home),
        PATH: "", NODE_NO_WARNINGS: "1", ...env,
      },
      timeout: args[0] === bundle && args.length === 1 ? 120_000 : 30_000, killSignal: "SIGKILL",
    });
    const label = name + " " + redact(args.slice(args[0] === "--import" ? 3 : 1).join(" "));
    const index = logs.push(label) - 1;
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", data => { out += data; });
    child.stderr.setEncoding("utf8").on("data", data => { err += data; });
    const closed = new Promise<void>(resolve => child.once("close", () => {
      const stdout = args[1] === "repo" && args[2] === "create" ? "[redacted]\n" : out;
      logs[index] += "\n" + redact(stdout + err) + "\nexit " + (child.signalCode ?? child.exitCode);
      resolve();
    }));
    async function stop() {
      child.kill("SIGKILL");
      await closed;
    }
    running.add(stop);
    void closed.then(() => running.delete(stop));
    async function waitFor(stream: "stdout" | "stderr", pattern: RegExp): Promise<RegExpMatchArray> {
      const signal = AbortSignal.timeout(15_000);
      for (;;) {
        const found = (stream === "stdout" ? out : err).match(pattern);
        if (found) return found;
        if (child[stream].readableEnded || child[stream].destroyed) throw new Error(`No ${pattern} from ${name}`);
        await Promise.race([once(child[stream], "data", { signal }), closed]);
      }
    }
    async function finish(expected = 0) {
      await closed;
      assert.equal(child.exitCode, expected, label);
      return out;
    }
    async function shutdown() {
      child.kill("SIGTERM");
      await finish();
    }
    return { child, finish, shutdown, waitFor, stderr: () => err };
  }

  const host = "127.0.0.1";
  const socket = createServer().listen(0, host);
  await once(socket, "listening", { signal: AbortSignal.timeout(5000) });
  const address = socket.address();
  assert(address && typeof address === "object");
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const endpoint = `http://${host}:${address.port}`;
  const serverHome = join(root, "server");
  const settings = {
    HOST: host, PORT: String(address.port), DATA_DIR: join(serverHome, "data"),
  };
  const operator = (...args: string[]) => launch("server", [bundle, ...args], settings);
  async function provision(repo: string, vocabulary: string) {
    const secret = await operator("repo", "create", "--repo-id", repo, "--vocabulary", vocabulary).finish();
    assert(/^stpl_[\w-]+\n$/.test(secret));
    return secret.trim();
  }
  async function start(crash = false) {
    const server = launch("server", [bundle], { ...settings, KILL_AFTER_PUSH: crash ? "1" : "" });
    await server.waitFor("stdout", /server.listening/);
    return server;
  }

  function device(name: string) {
    const cwd = join(root, name, "workspace");
    const manifest = join(cwd, ".staple", "repository.json");
    let db: string;
    function cli(...args: string[]) {
      return launch(name, [cliBundle, ...args, "--json"], { NODE_COMPILE_CACHE: compileCacheDir });
    }
    async function init() {
      db = json<{ dbPath: string }>(await cli("init", "--dir", cwd, "--slug", "demo", "--yes").finish()).dbPath;
      assert(realpathSync(db).startsWith(realpathSync(cwd) + "/"));
    }
    const command = (...args: string[]) => cli(...args, "--db", db);
    async function run<T>(...args: string[]) {
      return json<T>(await command(...args).finish());
    }
    async function registry<T>(...args: string[]) {
      return json<T>(await cli("hub", "registry", ...args).finish());
    }
    // Observe each local copy without triggering another automatic sync.
    function read(ref: string) {
      const local = new DatabaseSync(db, { readOnly: true });
      try {
        const issue = local.prepare("SELECT estimated_seconds FROM issues WHERE id = ?").get(ref);
        assert(issue, `${name} did not receive the issue`);
        const comments = local.prepare("SELECT body FROM comments WHERE issue_id = ? ORDER BY created_at, rowid").all(ref);
        return { estimate: issue.estimated_seconds, comments: comments.map(row => row.body) };
      } finally {
        local.close();
      }
    }
    return { cwd, manifest, init, command, run, registry, read,
      sync: () => run<SyncReport>("cloud", "sync"),
    };
  }

  const outside = join(root, "forbidden.db");
  const db = launch("probe", ["--import", import.meta.resolve("tsx"), "--input-type=module", "-e",
    'import { DatabaseSync } from "node:sqlite"; new DatabaseSync(process.argv[1])', outside]);
  await db.finish(77);
  assert.match(db.stderr(), /SQLite outside scratch/);
  assert(!existsSync(outside));
  const net = launch("probe", ["-e", 'require("node:net").connect(80, "192.0.2.1")']);
  await net.finish(77);
  assert.match(net.stderr(), /non-loopback/);

  let server = await start();
  const a = device("alice"), b = device("bob");
  await a.init();
  // Only the checked-in manifest travels to the second computer.
  mkdirSync(dirname(b.manifest), { recursive: true });
  copyFileSync(a.manifest, b.manifest);
  await b.init();
  const { repositoryId } = json<{ repositoryId: string }>(readFileSync(a.manifest, "utf8"));
  const token = await provision(repositoryId, "workspace");
  const connect = ["--endpoint", endpoint, "--yes", "--credential-file"];
  const owner = await a.run<Connected>("cloud", "connect", ...connect, "--token", token);
  assert.equal(owner.connection.credentialMechanism, "file");
  const joining = b.command("cloud", "join", ...connect);
  const [, code] = await joining.waitFor("stderr", /"code":"([^"]+)","expiresAt"/);
  assert(code);
  approvalCode = code;
  await a.run("cloud", "approve", code, "--as", "Bob");
  const joined = json<Connected & { joined: boolean }>(await joining.finish());
  assert(joined.joined);
  assert.equal(joined.connection.credentialMechanism, "file");
  assert.notEqual(joined.connection.deviceId, owner.connection.deviceId);

  const { id: ref } = await a.run<{ id: string }>("new", "First issue", "--estimate", "1h");
  assert.equal((await a.sync()).pending, 0);
  await b.sync();
  assert.equal(b.read(ref).estimate, 3600);
  await b.run("comment", ref, "From Bob");
  assert.equal((await b.sync()).pending, 0);
  assert((await a.sync()).pulled.operations > 0);
  assert.equal(a.read(ref).comments[0], "From Bob");

  // Shared workspaces automatically sync on writes. Stop the server
  // before editing the same field so neither has seen the other's edit.
  await server.shutdown();
  await Promise.all([a.run("estimate", ref, "2h"), b.run("estimate", ref, "3h")]);
  server = await start();
  assert((await a.sync()).pushed.applied > 0);
  await b.sync();
  await a.sync();
  type Conflict = { id: string; entityId: string; field: string; localValue: number; remoteValue: number };
  const { conflicts } = await b.run<{ conflicts: Conflict[] }>("cloud", "conflicts");
  const conflict = conflicts.find(c => c.entityId === ref && c.field === "estimated_seconds");
  assert(conflict, "the estimates must conflict");
  assert.deepEqual(new Set([conflict.localValue, conflict.remoteValue]), new Set([7200, 10800]));
  const chosen = conflict.localValue;
  await b.run("cloud", "resolve", conflict.id, "--take", "local");
  assert.equal((await b.sync()).conflicts, 0);
  assert.equal((await a.sync()).conflicts, 0);
  function checkEstimate(seconds: number) {
    for (const device of [a, b]) assert.equal(device.read(ref).estimate, seconds);
  }
  checkEstimate(chosen);

  const lease = ["cloud", "lease", "acquire", ref];
  assert.equal((await a.run<{ scope: string }>(...lease)).scope, "lease");
  const refused = b.command(...lease);
  await refused.finish(4);
  assert.equal(json<{ code: string }>(refused.stderr()).code, "conflict");
  assert((await a.run<{ remoteReleased: boolean }>("cloud", "lease", "release", ref)).remoteReleased);

  const files = [];
  for (const [name, bytes] of [["small.txt", Buffer.from("hello")], ["large.txt", Buffer.alloc(300 * 1024, 97)]] as const) {
    const path = join(a.cwd, name);
    writeFileSync(path, bytes);
    const file = await a.run<{ id: string; byteSync: string }>("file", "attach", ref, path);
    assert.equal(file.byteSync, name === "small.txt" ? "inline" : "local");
    files.push({ id: file.id, name, bytes });
  }
  await a.sync();
  await b.sync();
  for (const file of files) {
    const path = join(b.cwd, file.name);
    await b.run("file", "get", file.id, "--out", path);
    assert(readFileSync(path).equals(file.bytes), file.name);
  }

  async function changeBoth() {
    await b.run("estimate", ref, "4h");
    await b.sync();
    const report = await a.sync();
    checkEstimate(14400);
    return report;
  }
  async function restored(before: SyncReport) {
    const [left, right] = await Promise.all([a.sync(), b.sync()]);
    for (const report of [left, right]) {
      assert(report.epoch > before.epoch, "both clients must notice the rewind");
      assert(report.bootstrap, "a restore requires a new snapshot");
      assert.equal(report.pending, 0);
      assert.equal(report.conflicts, 0);
    }
    assert.equal(left.epoch, right.epoch);
    assert.equal(left.headSeq, right.headSeq);
    checkEstimate(chosen);
    return left;
  }
  await a.run("cloud", "backup", "enable");
  const { backup } = await a.run<{ backup: { backupId: string } }>("cloud", "backup", "create");
  const changed = await changeBoth();
  const remote = await a.run<{ restored: boolean; toEpoch: number }>(
    "cloud", "restore", backup.backupId, "--confirm", repositoryId);
  assert(remote.restored);
  assert.equal((await restored(changed)).epoch, remote.toEpoch);

  const c = device("carol");
  const { hubId } = await a.registry<{ hubId: string }>("id");
  const hubToken = await provision(hubId, "hub");
  const hubConnect = ["connect", ...connect, "--token", hubToken];
  assert.equal((await a.registry<Connected>(...hubConnect)).connection.credentialMechanism, "file");
  await a.registry("publish", "--enable", "--yes");
  assert((await a.registry<{ published: number }>("publish")).published > 0);
  await c.registry("identity", hubId, "--yes");
  assert.equal((await c.registry<Connected>(...hubConnect)).connection.credentialMechanism, "file");
  type Adoption = { adoption: { dryRun: boolean; decisions: { outcome: string; entry: { repositoryId: string } }[] } };
  const { adoption } = await c.registry<Adoption>("adopt", "--apply");
  assert.equal(adoption.dryRun, false);
  assert(adoption.decisions.some(d => d.entry.repositoryId === repositoryId && d.outcome === "absent"));
  const again = await c.registry<Adoption>("adopt");
  assert(again.adoption.decisions.some(d => d.entry.repositoryId === repositoryId && d.outcome === "current"));

  // Queue a write offline, then lose its acknowledgement after the server commits.
  await server.shutdown();
  await a.run("comment", ref, "Interrupted");
  server = await start(true);
  const interrupted = a.command("cloud", "sync");
  await interrupted.finish(21);
  if (!server.child.signalCode) await once(server.child, "exit", { signal: AbortSignal.timeout(5000) });
  assert.equal(server.child.signalCode, "SIGKILL");
  server = await start();
  const retry = await a.sync();
  assert.equal(retry.pending, 0);
  assert.equal(retry.pushed.duplicate, 1);
  assert.equal(retry.pushed.applied, 0);
  assert.equal((await b.sync()).headSeq, retry.headSeq);
  for (const device of [a, b]) {
    assert.deepEqual(device.read(ref).comments, ["From Bob", "Interrupted"]);
  }

  // Both devices advance past the saved log. Even after a rewind, their
  // next write must land beyond the old head.
  const copy = join(serverHome, "backup");
  await operator("backup", copy).finish();
  const ahead = await changeBoth();
  await server.shutdown();
  await operator("restore", copy).finish();
  server = await start();
  const rewind = await restored(ahead);
  assert.equal(rewind.headSeq, ahead.headSeq);
  await a.run("estimate", ref, "5h");
  assert((await a.sync()).headSeq > ahead.headSeq);
  await b.sync();
  checkEstimate(18000);
  await server.shutdown();
  complete = true;
});
