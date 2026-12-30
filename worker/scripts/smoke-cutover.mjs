// Exercise the real CLI, Worker, local Wrangler exporter and bundled Node server.
// All state, including Wrangler configuration, lives outside the checkout.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, realpathSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

const worker = resolve(import.meta.dirname, "..");
const repo = dirname(worker);
const root = realpathSync(mkdtempSync(join(tmpdir(), "move-")));
for (let dir = root; ; dir = dirname(dir)) {
  assert(!existsSync(join(dir, ".git")), "Use a scratch directory outside any worktree.");
  if (dir === dirname(dir)) break;
}
const dist = join(root, "dist");
const bundle = join(dist, "server.mjs");
const cliBundleDir = join(root, "cli-bundle");
const cliBundle = join(cliBundleDir, "cli.mjs");
const compileCacheDir = join(root, "compile-cache");
mkdirSync(compileCacheDir, { recursive: true });
const wrangler = join(worker, "node_modules/wrangler/bin/wrangler.js");
const dbName = "staple-sync-dev";
const common = {
  PATH: process.env.PATH, CI: "1", HOME: root, STAPLE_HOME: join(root, "home"), TMPDIR: root,
  STAPLE_NO_UPDATE_CHECK: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", CLOUDFLARE_CF_FETCH_ENABLED: "false",
  npm_config_offline: "true", WRANGLER_LOG: "error",
};
const children = new Set();
let approvalCode;
function launch(args, env = {}, cwd = root) {
  const guarded = args[0] === wrangler || args[0] === bundle || args[0] === cliBundle || args[0] === "--import";
  const command = guarded ? ["--import", join(repo, "scripts/sync-client-guard.mjs"), ...args] : args;
  const child = spawn(process.execPath, command, { env: { ...common, ...env }, cwd, timeout: 120_000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "pipe"] });
  children.add(child);
  let stdout = "", stderr = "";
  child.stdout.on("data", data => { stdout += data; });
  child.stderr.on("data", data => { stderr += data; });
  const done = once(child, "close").then(([status]) => {
    children.delete(child);
    return { status, stdout, stderr };
  });
  return { child, done };
}

async function run(label, args, env, cwd, expected = 0) {
  const { status, stdout, stderr } = await launch(args, env, cwd).done;
  if (expected === null ? status === 0 : status !== expected) {
    // Never include child arguments or credentials in a failed command.
    const safe = stderr.replace(/stpl_[\w-]+/g, "[redacted]");
    const details = approvalCode ? safe.replaceAll(approvalCode, "[redacted]") : safe;
    throw new Error(label + " exited " + status + ": " + details.slice(-700));
  }
  return stdout + (status === 0 ? "" : stderr);
}

function device(name) {
  const dir = join(root, name);
  const env = { PATH: "", USER: name, TMPDIR: dir, HOME: join(dir, "home"), STAPLE_HOME: join(dir, "state"), NODE_COMPILE_CACHE: compileCacheDir };
  const cwd = join(dir, "work");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(env.HOME);
  const db = join(cwd, ".staple/staple.db");
  const manifest = join(cwd, ".staple/repository.json");
  const cli = (args, status) => {
    const local = args[0] === "init" || (args[0] === "hub" && args[1] === "registry") || args.includes("--hub");
    return run(name + " " + args.slice(0, 2).join(" "), [
      cliBundle,
      ...args, ...(local ? [] : ["--db", db]),
    ], env, cwd, status);
  };
  return {
    cwd, db, manifest, cli,
    cloud: (...args) => cli(["cloud", ...args]),
    registry: (...args) => cli(["hub", "registry", ...args]),
    connection: id => JSON.parse(readFileSync(join(env.STAPLE_HOME, "cloud", id + ".json"))),
    digest: id => createHash("sha256").update(readFileSync(join(env.STAPLE_HOME, "cloud", id + ".token"), "utf8").trim()).digest("hex"),
  };
}

function rows(file, sql, ...args) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
}

async function port() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const result = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return result;
}

async function until(check) {
  for (let i = 0; i < 150; i++) {
    const result = await check();
    if (result) return result;
    await wait(100);
  }
  throw new Error("Local service did not become ready.");
}

let mf, service;
const a = device("owner"), b = device("member");
const d1 = (...args) => run("wrangler d1", [wrangler, "d1", ...args, "--local"]);
const objects = join(root, "objects");
const dump = join(root, "export.sql");
const bundleCommand = (data, ...args) => run("Server command", [bundle, ...args], { DATA_DIR: data });

try {
  cpSync(join(worker, "wrangler.toml"), join(root, "wrangler.toml"));
  cpSync(join(worker, "migrations"), join(root, "migrations"), { recursive: true });
  const [, { outputFiles }] = await Promise.all([
    run("Bundle", [join(worker, "scripts/build-server.mjs"), dist]),
    build({
      entryPoints: [join(worker, "src/index.ts")], bundle: true, platform: "neutral",
      format: "esm", external: ["node:*"], write: false,
    }),
    // Bundle the source CLI once into the scratch tree so ~36 child spawns run
    // plain Node ESM instead of paying tsx startup on every invocation.
    build({
      entryPoints: [join(repo, "src/cli.ts")],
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
    }),
    d1("migrations", "apply", dbName),
  ]);
  const sourcePort = await port();
  const source = "http://127.0.0.1:" + sourcePort;
  const options = {
    modules: true, script: outputFiles[0].text, compatibilityFlags: ["nodejs_compat"],
    compatibilityDate: "2026-09-01", cf: false, host: "127.0.0.1", port: sourcePort,
    d1Databases: { DB: "00000000-0000-0000-0000-000000000000" },
    resourcePersistencePath: join(root, ".wrangler/state/v3"), r2Buckets: ["BLOBS"],
  };
  async function startSource(frozen) {
    const config = convertV4MiniflareOptions({ ...options, bindings: { PLAN: "paid", READ_ONLY: frozen ? "1" : "0" } });
    if (mf) await mf.setOptions(config);
    else mf = new Miniflare(config);
    await mf.ready;
    assert.equal((await (await fetch(source + "/v1/capabilities")).json()).readOnly, frozen || undefined);
    return mf.getD1Database("DB");
  }

  const db = await startSource(false);
  const secret = "stpl_" + randomBytes(32).toString("base64url");
  async function provision(id, kind) {
    await db.prepare("INSERT INTO repos(repo_id, created_at, enroll_sha256, vocabulary) VALUES (?,1,?,?)")
      .bind(id, Array.from(createHash("sha256").update(secret).digest()), kind).run();
  }
  await a.cli(["init", "--yes", "--slug", "tea"]);
  const id = JSON.parse(readFileSync(a.manifest)).repositoryId;
  await provision(id, "workspace");
  const connect = ["connect", "--endpoint", source, "--token", secret, "--yes", "--credential-file"];
  await a.cloud(...connect);
  await a.cloud("share-endpoint", "--yes");
  const hub = JSON.parse(await a.registry("id", "--json")).hubId;
  await provision(hub, "hub");
  await a.registry(...connect);
  await a.registry("publish", "--enable", "--yes");
  await a.registry("publish");
  const issue = JSON.parse(await a.cli(["new", "Before the move", "--json"]));
  const pasted = "one\u2028two\u2029three\u0085four 🌍";
  await a.cli(["comment", issue.id, pasted]);
  const fixture = join(root, "attachment.txt");
  writeFileSync(fixture, "a file shared by both devices\n");
  const file = JSON.parse(await a.cli(["file", "attach", issue.identifier, fixture, "--json"]));
  await a.cloud("sync");
  console.log("Workspace and hub connected. Source attachment uploaded.");

  mkdirSync(dirname(b.manifest));
  cpSync(a.manifest, b.manifest);
  await b.cli(["init", "--yes", "--slug", "tea"]);
  const joining = b.cloud("join", "--yes", "--credential-file");
  approvalCode = await Promise.race([
    until(() => db.prepare("SELECT code FROM join_requests WHERE status='pending'").first("code")),
    joining.then(() => { throw new Error("Join completed without approval."); }),
  ]);
  await a.cloud("approve", approvalCode, "--as", "Sam");
  await joining;
  await b.cloud("sync");
  await a.cloud("backup", "enable");
  await a.cloud("backup", "create");
  await a.cloud("lease", "acquire", issue.identifier, "--ttl", "30m", "--agent", "owner");
  console.log("Second device joined. Lease and backup created.");
  const destPort = await port();
  const destination = "http://127.0.0.1:" + destPort;
  async function startServer(data, frozen) {
    service = launch([bundle], { DATA_DIR: data, PORT: String(destPort), READ_ONLY: frozen ? "1" : "0" });
    await until(async () => {
      const res = await fetch(destination + "/v1/capabilities").catch(() => null);
      return res?.ok && (await res.json()).readOnly === (frozen || undefined);
    });
  }
  async function stopServer() {
    service.child.kill("SIGTERM");
    assert.equal((await service.done).status, 0);
  }

  async function copy(data) {
    const db = await startSource(true);
    const positions = await db.prepare("SELECT repo_id,epoch,last_seq,last_fencing_token FROM repos ORDER BY repo_id").all();
    const bucket = await mf.getR2Bucket("BLOBS");
    const { objects: files } = await bucket.list();
    assert.equal(files.length, 1);
    for (const { key } of files) {
      assert.match(key, /^repos\/[\w-]+\/blobs\/[a-f0-9]{64}$/);
      const path = join(objects, key);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, new Uint8Array(await (await bucket.get(key)).arrayBuffer()));
    }
    // Wrangler and Miniflare take turns opening the same local D1 files.
    await mf.dispose();
    mf = undefined;
    rmSync(dump, { force: true });
    await d1("export", dbName, "--output", dump);
    const report = JSON.parse(await bundleCommand(data, "import", "--d1", dump, "--r2", objects));
    assert.deepEqual(report.repos, positions.results);
    assert.equal(report.devices, 3);
    assert.equal(report.leases, 1);
    assert.equal(report.backups, 1);
    assert.equal(report.members, 2);
    assert.equal(report.copied, 1);
    assert.equal(report.missing, 0);
    await startSource(true);
    await startServer(data, true);
    return report.repos.find(row => row.repo_id === id);
  }

  // Negative control: a write made after the copy must stop a switch to it.
  await copy(join(root, "stale"));
  await startSource(false);
  await b.cli(["comment", issue.id, "Late source write"]);
  await b.cloud("sync");
  const move = ["cloud", "move", "--to", destination];
  const refusal = await b.cli([...move, "--yes"], 4);
  assert.match(refusal, /behind/);
  assert.equal(b.connection(id).endpoint, source);
  await stopServer();
  console.log("The device that wrote past the export refused the stale copy.");

  await mf.dispose();
  mf = undefined;
  await a.cli(["comment", issue.id, "Waiting offline"]);
  const pending = () => rows(a.db, "SELECT op_id FROM sync_outbox WHERE acknowledged_seq IS NULL ORDER BY client_seq");
  const queued = pending();
  assert(queued.length > 0);
  const data = join(root, "imported");
  const position = await copy(data);
  const serverDb = join(data, "sync.db");
  assert.equal(rows(serverDb, "SELECT count(*) n FROM fold_marks")[0].n > 0, true);
  const auth = () => rows(serverDb, "SELECT repo_id,device_id,hex(token_sha256) digest FROM devices ORDER BY repo_id,device_id");
  const original = auth();
  for (const [client, target, flags] of [[a, id, []], [b, id, []], [a, hub, ["--hub"]]]) {
    const connection = client.connection(target);
    assert.equal(connection.credentialMechanism, "file");
    assert(original.some(row => row.repo_id === target && row.device_id === connection.deviceId &&
      row.digest.toLowerCase() === client.digest(target)));
    const preview = await client.cli([...move, ...flags], 2);
    assert.match(preview, /new service is read-only/i);
    assert.equal(client.connection(target).endpoint, source);
    await client.cli([...move, ...flags, "--yes"]);
    assert.deepEqual(client.connection(target), { ...connection, endpoint: destination });
    if (target === id) assert.equal(JSON.parse(readFileSync(client.manifest)).endpoint, destination);
  }
  assert.deepEqual(pending(), queued);
  assert.match(await a.cli(["cloud", "sync"], null), /read-only/i);
  assert.deepEqual(pending(), queued);
  await stopServer();
  await startServer(data, false);
  for (const client of [a, b]) {
    const report = JSON.parse(await client.cloud("sync", "--json"));
    assert.equal(report.epoch, position.epoch);
    assert.equal(report.pending, 0);
    assert.equal(report.bootstrap, null);
  }
  await b.cli(["comment", issue.id, "Reply on destination"]);
  await b.cloud("sync");
  await a.cloud("sync");
  for (const client of [a, b]) {
    const comments = rows(client.db, "SELECT body FROM comments WHERE issue_id=?", issue.id).map(row => row.body);
    for (const body of [pasted, "Late source write", "Waiting offline", "Reply on destination"]) {
      assert.equal(comments.filter(value => value === body).length, 1);
    }
    const out = join(client.cwd, "restored.txt");
    await client.cli(["file", "get", file.id, "--out", out]);
    assert(readFileSync(out).equals(readFileSync(fixture)));
  }
  for (const { op_id } of queued) {
    const sent = rows(serverDb, "SELECT seq FROM ops WHERE repo_id=? AND op_id=?", id, op_id);
    assert.equal(sent.length, 1);
    assert(sent[0].seq > position.last_seq);
  }
  const download = await fetch(destination + "/v1/repos/" + id + "/blobs/" + file.sha256, {
    headers: { Authorization: "Bearer " + readFileSync(join(root, "member/state/cloud", id + ".token"), "utf8").trim() },
  });
  assert(download.ok && Buffer.from(await download.arrayBuffer()).equals(readFileSync(fixture)));
  const released = JSON.parse(await a.cloud("lease", "release", issue.id, "--json"));
  assert(released.remoteReleased);
  assert.equal(rows(serverDb, "SELECT count(*) n FROM leases")[0].n, 0);
  assert.equal(JSON.parse(await a.registry("publish", "--json")).published, 0);
  assert.equal((await (await fetch(source + "/v1/capabilities")).json()).readOnly, true);
  assert.deepEqual(auth(), original);
  await stopServer();
  console.log("Cutover passed with the original devices, epochs, queued operations, file, lease and hub.");
} finally {
  for (const child of children) child.kill("SIGKILL");
  await mf?.dispose();
  rmSync(root, { recursive: true, force: true });
}
