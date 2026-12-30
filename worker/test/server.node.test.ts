import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request, type ClientRequest } from "node:http";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { NodeSqlite } from "../src/adapters/node-sqlite.js";

const root = mkdtempSync(join(tmpdir(), "sync-process-"));
const bundle = join(root, "dist/server.mjs");
const children = new Set<ChildProcess>();
const repo = randomUUID();
const token = randomUUID();
const auth = { Authorization: "Bearer " + token };
const health = "/v1/capabilities";

beforeAll(() => {
  execFileSync(process.execPath, ["scripts/build-server.mjs", join(root, "dist")]);
});
afterEach(async () => {
  for (const child of children) {
    const exit = once(child, "exit");
    child.kill("SIGKILL");
    await exit;
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function freePort(host: string) {
  const server = createServer();
  server.listen(0, host);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No TCP port");
  await new Promise<void>(resolve => server.close(() => resolve()));
  return address.port;
}

function launch(settings: Record<string, string>, flags: string[] = []) {
  const child = spawn(process.execPath, [...flags, bundle], { env: { ...settings } });
  children.add(child);
  child.once("exit", () => children.delete(child));
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  const closed = once(child, "close").then(([code]) => code);
  return { child, closed, stdout: () => stdout, stderr: () => stderr };
}

async function start(settings: Record<string, string> = {}, flags: string[] = []) {
  const host = settings.HOST ?? "127.0.0.1";
  const port = await freePort(host);
  const dir = settings.DATA_DIR ?? mkdtempSync(join(root, "instance-"));
  const process = launch({ PORT: String(port), DATA_DIR: dir, ...settings }, flags);
  await expect.poll(() => process.stdout().includes("server.listening") || process.stderr(), { timeout: 5000 }).toBe(true);
  return { ...process, dir, origin: "http://" + host + ":" + port };
}

function provision(dir: string) {
  const db = new NodeSqlite(join(dir, "sync.db"));
  try {
    db.raw.prepare("INSERT INTO repos(repo_id, created_at) VALUES (?, 1)").run(repo);
    db.raw.prepare("INSERT INTO devices(repo_id, device_id, token_sha256, created_at) VALUES (?, 'device', ?, 1)")
      .run(repo, createHash("sha256").update(token).digest());
  } finally {
    db.close();
  }
}

function status(origin: string, path: string, headers: Record<string, string> = {}, method = "GET") {
  return new Promise<number>((resolve, reject) => {
    request(origin, { method, path, headers, agent: false }, response => {
      response.resume();
      resolve(response.statusCode!);
    }).on("error", reject).end();
  });
}

it("refuses bad settings, unwritable storage and an old Node with a single safe sentence", async () => {
  for (const [name, value] of [["PORT", "junk"], ["DATA_DIR", bundle], ["BLOB_STORE", "bad"], ["S3_ENDPOINT", ""]] as const) {
    const bad = launch({ DATA_DIR: root, BLOB_STORE: name === "S3_ENDPOINT" ? "s3" : "fs", S3_SECRET_ACCESS_KEY: token, [name]: value });
    expect(await bad.closed).toBe(1);
    expect(bad.stderr()).not.toContain(token);
    expect(bad.stderr().trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(bad.stderr()).message).toContain(name);
  }
  const old = launch({ DATA_DIR: root }, ["--import", "data:text/javascript,Object.defineProperty(process.versions,'node',{value:'22.15.0'})"]);
  expect(await old.closed).toBe(1);
  expect(JSON.parse(old.stderr()).message).toContain("Node 22.16");
});

it("takes the lock before filesystem cleanup and releases it even on SIGKILL", async () => {
  const first = await start();
  const partial = join(first.dir, "blobs/.tmp/active");
  writeFileSync(partial, "ongoing");
  const second = launch({ DATA_DIR: first.dir, PORT: String(await freePort("127.0.0.1")) });
  expect(await second.closed).toBe(1);
  expect(JSON.parse(second.stderr()).message).toContain("already");
  expect(existsSync(partial)).toBe(true);
  first.child.kill("SIGKILL");
  await first.closed;
  const restarted = await start({ DATA_DIR: first.dir });
  expect(await status(restarted.origin, health)).toBe(200);
  expect(existsSync(partial)).toBe(false);
  expect(restarted.stderr()).toBe("");
});

it("uses S3 without constructing the filesystem store", async () => {
  const service = await start({
    BLOB_STORE: "s3", S3_ENDPOINT: "http://127.0.0.1:1", S3_BUCKET: "bucket", S3_REGION: "local",
    S3_FORCE_PATH_STYLE: "1", S3_ACCESS_KEY_ID: randomUUID(), S3_SECRET_ACCESS_KEY: token,
  });
  expect(await status(service.origin, health)).toBe(200);
  expect(existsSync(join(service.dir, "blobs"))).toBe(false);
  expect(service.stdout()).not.toContain(token);
});

it("uses the peer address for TLS even with a forged Host and forwarded protocol", async () => {
  const host = Object.values(networkInterfaces()).flat().find(net => net?.family === "IPv4" && !net.internal)?.address;
  if (!host) throw new Error("A non-loopback IPv4 interface is required.");
  const headers = { Host: "localhost", "X-Forwarded-Proto": "https" };
  const direct = await start({ HOST: host });
  expect(await status(direct.origin, health, headers)).toBe(403);
  const proxied = await start({ HOST: host, TRUST_PROXY: "1" });
  expect(await status(proxied.origin, health, headers)).toBe(200);
  expect(await status(proxied.origin, health, { ...headers, "X-Forwarded-Proto": "http" })).toBe(403);
});

it("does not let Connection hide the proxy protocol from a loopback server", async () => {
  const { origin } = await start({ TRUST_PROXY: "1" });
  expect(await status(origin, health, { Connection: "X-Forwarded-Proto", "X-Forwarded-Proto": "http" })).toBe(403);
});

it("honors a configured freeze while serving capabilities", async () => {
  const { origin } = await start({ READ_ONLY: " YES " });
  expect(await status(origin, health)).toBe(200);
  expect(await status(origin, path, auth, "PUT")).toBe(503);
});

it("rejects malformed targets and connection-specific headers and stays healthy", async () => {
  const { origin } = await start();
  for (const target of ["http://localhost" + health, "//localhost" + health, "/bad%xx"]) {
    expect(await status(origin, target)).toBe(400);
  }
  expect(await status(origin, health, { Connection: "Staple-Protocol", "Staple-Protocol": "bad" })).toBe(200);
  expect(await status(origin, health, {}, "HEAD")).toBe(200);
  expect(await (await fetch(origin + health)).json()).toMatchObject({ maxBatchSize: 200 });
});

const block = Buffer.alloc(64 * 1024, 17);
const count = 512;
const size = block.length * count;
const sum = createHash("sha256");
for (let i = 0; i < count; i++) sum.update(block);
const sha = sum.digest("hex");
const path = "/v1/repos/" + repo + "/blobs/" + sha;

function upload(origin: string) {
  return request(origin + path, { method: "PUT", headers: { ...auth, "Content-Length": size } });
}

async function send(req: ClientRequest, blocks: number) {
  for (let i = 0; i < blocks; i++) if (!req.write(block)) await once(req, "drain");
}

function partialBytes(dir: string) {
  const tmp = join(dir, "blobs/.tmp");
  return readdirSync(tmp).reduce((n, file) => n + statSync(join(tmp, file)).size, 0);
}

it("closes the connection when refusing a request before reading its upload", async () => {
  const { origin } = await start();
  const req = upload(origin);
  const response = once(req, "response");
  req.flushHeaders();
  const [rejected] = await response;
  rejected.resume();
  expect(rejected.statusCode).toBe(401);
  expect(rejected.headers.connection).toBe("close");
  expect(await status(origin, health)).toBe(200);
});

it("cleans an interrupted upload and drains an active one on SIGTERM", async () => {
  const service = await start();
  provision(service.dir);
  const aborted = upload(service.origin);
  aborted.on("error", () => {});
  await send(aborted, 2);
  await expect.poll(() => partialBytes(service.dir)).toBe(2 * block.length);
  aborted.destroy();
  await expect.poll(() => partialBytes(service.dir)).toBe(0);
  expect(await status(service.origin, path, auth)).toBe(404);

  const ongoing = upload(service.origin);
  const response = once(ongoing, "response");
  await send(ongoing, 2);
  await expect.poll(() => partialBytes(service.dir)).toBe(2 * block.length);
  service.child.kill("SIGTERM");
  await expect.poll(() => service.stdout()).toContain("server.stopping");
  await send(ongoing, count - 2);
  ongoing.end();
  const [finished] = await response;
  finished.resume();
  expect(finished.statusCode).toBe(200);
  expect(await service.closed).toBe(0);
  expect(service.stderr()).toBe("");
  expect(service.stdout()).not.toContain(token);
  for (const line of service.stdout().trim().split("\n")) expect(JSON.parse(line)).toHaveProperty("event");
}, 15_000);

// The shared suite calls the core directly. Only a socket shows what a request without a body becomes.
it("answers a purge sent without a body as the Worker does, with the upgrade advice", async () => {
  const service = await start();
  provision(service.dir);
  const req = request(service.origin + "/v1/repos/" + repo, { method: "DELETE", headers: auth, agent: false });
  req.end();
  const [response] = await once(req, "response");
  let body = "";
  for await (const chunk of response) body += chunk;
  expect(response.statusCode).toBe(400);
  expect(JSON.parse(body)).toMatchObject({ code: "validation", confirmation: "missing" });
});

it("round trips 32 MiB with backpressure and closes file descriptors for HEAD and aborted GET", async () => {
  // Measure live buffers at two points where a stalled peer could force the entire
  // object into memory. The instrumentation lives only in this child process.
  const probe = join(root, "probe.mjs");
  const sample = join(root, "buffers");
  writeFileSync(probe, `
    import { writeFileSync } from "node:fs";
    process.on("SIGUSR2", async () => {
      await global.gc({ type: "major", execution: "async" });
      writeFileSync(${JSON.stringify(sample)}, String(process.memoryUsage().arrayBuffers));
    });
  `);
  const service = await start({}, ["--expose-gc", "--import", probe]);
  const buffers = async () => {
    rmSync(sample, { force: true });
    service.child.kill("SIGUSR2");
    await expect.poll(() => existsSync(sample) && statSync(sample).size > 0).toBe(true);
    return Number(readFileSync(sample, "utf8"));
  };
  provision(service.dir);
  const req = upload(service.origin);
  // If the memory assertion fails, teardown resets this half-written socket.
  req.on("error", () => {});
  await send(req, count / 2);
  await expect.poll(() => partialBytes(service.dir), { timeout: 5000 }).toBe(size / 2);
  // Backing stores may be reclaimed after the collection finishes. Keep the
  // peer stalled until the live set settles, without relaxing the byte bound.
  await expect.poll(buffers, { timeout: 3000 }).toBeLessThan(size / 4);
  const response = once(req, "response");
  await send(req, count / 2);
  req.end();
  const [sent] = await response;
  sent.resume();
  expect(sent.statusCode).toBe(200);
  const file = await fetch(service.origin + path, { headers: auth });
  expect(file.headers.get("content-length")).toBe(String(size));
  await expect.poll(buffers, { timeout: 3000 }).toBeLessThan(size / 4);
  const digest = createHash("sha256");
  for await (const chunk of file.body!) digest.update(chunk);
  expect(digest.digest("hex")).toBe(sha);

  const descriptors = "/proc/" + service.child.pid + "/fd";
  const open = () => existsSync(descriptors) ? readdirSync(descriptors).length : 0;
  const baseline = open();
  if (process.platform === "linux") expect(baseline).toBeGreaterThan(0);
  for (let i = 0; i < 24; i++) {
    expect(await status(service.origin, path, auth, "HEAD")).toBe(200);
    const download = request(service.origin + path, { headers: auth, agent: false });
    const result = once(download, "response");
    download.end();
    const [paused] = await result;
    paused.destroy();
  }
  await expect.poll(open).toBeLessThanOrEqual(baseline + 2);
  expect(await status(service.origin, health)).toBe(200);
}, 20_000);

it("folds a quiet log on the scheduled tick", async () => {
  const hook = "const interval=globalThis.setInterval; globalThis.setInterval=(f,ms,...args)=>interval(f,ms===120000?50:ms,...args)";
  const service = await start({}, ["--import", "data:text/javascript," + encodeURIComponent(hook)]);
  provision(service.dir);
  const db = new NodeSqlite(join(service.dir, "sync.db"));
  try {
    db.raw.prepare(`INSERT INTO ops (repo_id, seq, epoch, op_id, device_id, entity, entity_id, verb, payload,
      actor, client_seq, schema_version, created_at, server_ts)
      VALUES (?, 1, 1, 'one', 'device', 'issue', 'issue', 'create', '{}', 'actor', 1, 10, '2026-01-01', 1)`).run(repo);
    db.raw.exec("UPDATE repos SET last_seq = 1");
    await expect.poll(() => db.raw.prepare("SELECT seq FROM fold_marks").get()?.seq).toBe(1);
    await expect.poll(() => service.stdout()).toContain("fold.catch_up");
  } finally {
    db.close();
  }
});

it("limits the rightmost untrusted peer even when the forwarded prefix changes", async () => {
  const service = await start({ TRUST_PROXY: "1" });
  const poll = (prefix: number, address: string) => status(service.origin, "/v1/repos/" + repo + "/join-requests/id", {
    "X-Forwarded-Proto": "https", "X-Forwarded-For": "192.0.2." + prefix + ", " + address + ", 10.0.0.1",
  });
  for (let i = 1; i <= 120; i++) expect(await poll(i, "203.0.113.1")).toBe(401);
  expect(await poll(121, "203.0.113.1")).toBe(429);
  expect(await poll(122, "203.0.113.2")).toBe(401);
}, 15_000);

it("logs a rejected promise without its content and exits unsuccessfully", async () => {
  const hook = "process.once('SIGUSR2', () => { Promise.reject('private'); })";
  const service = await start({}, ["--import", "data:text/javascript," + encodeURIComponent(hook)]);
  service.child.kill("SIGUSR2");
  expect(await service.closed).toBe(1);
  expect(service.stdout()).toContain("server.unhandled_rejection");
  expect(service.stdout() + service.stderr()).not.toContain("private");
});

it("HEAD never writes a fold or collects a join approval on a writable server", async () => {
  const { origin, dir } = await start();
  provision(dir);
  const db = new NodeSqlite(join(dir, "sync.db"));
  const requestId = randomUUID();
  const secret = randomUUID();
  try {
    db.raw.exec("UPDATE repos SET last_seq=501, backup_enabled=1, vocabulary='workspace'");
    db.raw.prepare(`INSERT INTO ops VALUES (?, 501, 1, 'op', 'device', 'issue', 'id', 'create', NULL,
      '{"title":"unfolded"}', 'author', 1, 1, 'now', 1)`).run(repo);
    db.raw.prepare("INSERT INTO members VALUES (?, 'owner', 'owner', 'owner', 1, 1, NULL)").run(repo);
    db.raw.exec("UPDATE devices SET member_id='owner'");
    db.raw.prepare(`INSERT INTO join_requests (repo_id,request_id,code,request_secret_sha256,device_id,created_at,
      expires_at,status,member_id,approved_by_device) VALUES (?,?,'AAAABBBB',?,'new',1,?,'approved','owner','device')`)
      .run(repo, requestId, createHash("sha256").update(secret).digest(), Date.now() + 60_000);
    const tables = () => db.raw.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()
      .map(({ name }) => [name, createHash("sha256").update(JSON.stringify(db.raw.prepare('SELECT * FROM "' + name + '"').all())).digest("hex")]);
    const before = tables();
    const url = "/v1/repos/" + repo + "/";
    for (const route of ["ops", "snapshot", "members", "devices", "join-requests", "backups"]) {
      expect(await status(origin, url + route, { ...auth, "Staple-Protocol": "5" }, "HEAD"), route).toBe(200);
      expect(tables()).toEqual(before);
    }
    const headers = { Authorization: "Bearer " + secret, "Staple-Protocol": "5" };
    expect(await status(origin, url + "join-requests/" + requestId, headers, "HEAD")).toBe(503);
    expect(tables()).toEqual(before);
    expect(await status(origin, url + "join-requests/" + requestId, headers)).toBe(200);
    expect(db.raw.prepare("SELECT status FROM join_requests").get()?.status).toBe("collected");
  } finally {
    db.close();
  }
});
