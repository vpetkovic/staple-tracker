import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Env } from "../worker/src/env.js";
import type { NodeSqlite } from "../worker/src/adapters/node-sqlite.js";
import { createBackup, restoreFromBackup, setBackupConsent } from "../src/core/cloud/backup.js";
import { connectionGuard } from "../src/core/cloud/connection-guard.js";
import { performConnect, performDisconnect } from "../src/core/cloud/connect.js";
import { buildConnectPreview } from "../src/core/cloud/preview.js";
import { completeJoin } from "../src/core/cloud/join.js";
import { patchFleetPolicy, syncFleet, withdrawFleetReport } from "../src/core/cloud/fleet.js";
import { publishRegistry, restoreRegistry, setHubBackupConsent } from "../src/core/cloud/hub-registry-service.js";
import { beginBootstrap } from "../src/core/cloud/sync-state.js";
import { AutoSyncScheduler } from "../src/core/cloud/auto-sync.js";
import { fetchCapabilities } from "../src/core/cloud/client.js";
import { parseEndpoint } from "../src/core/cloud/endpoint.js";
import { acquireClaim, acquireLease, releaseClaim, renewLease } from "../src/core/cloud/lease.js";
import { autoSyncStatePath, EMPTY_AUTO_SYNC_STATE, writeAutoSyncState } from "../src/core/cloud/auto-state.js";
import { readWorkerStatus } from "../src/core/cloud/worker-status.js";
import { Hub } from "../src/core/hub.js";
import { initWorkspace } from "../src/core/workspace.js";
import { openSqlite } from "../src/core/sqlite.js";
import { WorkspaceStore } from "../src/core/store.js";
import { bindJournal } from "../src/core/journal.js";
import { readWorkspaceManifest, writeRepositoryEndpoint } from "../src/core/repo-identity.js";
import {
  clearRemoved, deleteConnection, lockAutoSyncForSharedWorkspace, markRemoved, readConnection, setConsent, writeConnection,
} from "../src/core/cloud/connection.js";
import { credentialStoreFor } from "../src/core/cloud/credential-store.js";
import { syncRepository } from "../src/core/cloud/sync.js";
import { removeDir, runCliAtAsync, tempDir } from "./fixtures/characterize-support.js";

// The file-backed operator restore doesn't use S3. Its adapter depends on a
// package installed only in the separate worker test job.
vi.mock("../worker/src/adapters/s3-blobs.js", () => ({}));

const deviceId = randomUUID();
const token = randomUUID();
let dir: string, home: string, id: string;
let workspace: ReturnType<typeof initWorkspace>;
let source: Awaited<ReturnType<typeof service>>, destination: typeof source;
let logSpy: ReturnType<typeof vi.spyOn>;

// The production Node adapter and router run with the root install. No worker test runner or bindings.
async function service(dataDir: string) {
  // Keep the worker compilation (Web Streams and JS modules) in its own tsconfig.
  const root = "../worker/src";
  const { createNodeEnv }: { createNodeEnv(config: { dataDir: string; migrationsDir: string }): Env & { DB: NodeSqlite } } = await import(`${root}/node-env.ts`);
  const { serve }: { serve(request: Request, env: Env): Promise<Response> } = await import(`${root}/service.ts`);
  const migrationsDir = join(import.meta.dirname, "../worker/migrations");
  const env = createNodeEnv({ dataDir, migrationsDir });
  const requests: { path: string; auth: boolean }[] = [];
  const hooks: { respond?: (request: Request) => Promise<Response | undefined> } = {};
  const server = createServer(async (req, res) => {
    const body: Buffer[] = [];
    for await (const part of req) body.push(part);
    const path = req.url!;
    requests.push({ path, auth: !!req.headers.authorization });
    const request = new Request("http://127.0.0.1" + path, {
      headers: new Headers(req.headers as Record<string, string>), method: req.method,
      body: body.length ? Buffer.concat(body) : undefined,
    });
    const reply = await hooks.respond?.(request) ?? await serve(request, {
      ...env, CONTEXT: { secureTransport: true, clientIp: "127.0.0.1" },
    });
    res.writeHead(reply.status, Object.fromEntries(reply.headers));
    res.end(await reply.text());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Expected a TCP listener");
  return {
    origin: "http://127.0.0.1:" + address.port, env, requests, hooks,
    async operatorBackup() {
      const config = { dataDir, blobStore: "fs" };
      const { save }: { save(settings: typeof config, db: NodeSqlite["raw"], to: string): Promise<void> } =
        await import(`${root}/operator/archive.ts`);
      const { install }: { install(settings: typeof config, from: string, migrations: string): Promise<void> } =
        await import(`${root}/operator/restore.ts`);
      const archive = join(dir, "archive");
      await save(config, env.DB.raw, archive);
      return async (disk: "empty" | "damaged" | "original" = "original") => {
        env.DB.close();
        try {
          if (disk === "empty") {
            renameSync(dataDir, dataDir + "-previous");
            mkdirSync(dataDir);
          }
          if (disk === "damaged") writeFileSync(join(dataDir, "sync.db"), "unreadable database");
          await install(config, archive, migrationsDir);
        } finally {
          Object.assign(env, createNodeEnv({ dataDir, migrationsDir }));
        }
      };
    },
    close() { server.close(); env.DB.close(); },
  };
}

function connect(repositoryId: string) {
  const secret = repositoryId === id ? token : randomUUID();
  credentialStoreFor(home, "file").write(repositoryId, secret);
  writeConnection(home, {
    repositoryId, endpoint: source.origin, deviceId, schemaVersion: 1, label: "laptop",
    protocol: 5, connectedAt: new Date().toISOString(), credentialMechanism: "file",
    auto: true, backup: true, registry: true,
  });
  for (const { env } of [source, destination]) {
    env.DB.raw.prepare("INSERT INTO repos (repo_id, epoch, last_seq, last_fencing_token, created_at) VALUES (?,1,0,0,1)").run(repositoryId);
    env.DB.raw.prepare("INSERT INTO devices (repo_id,device_id,token_sha256,created_at) VALUES (?,?,?,1)")
      .run(repositoryId, deviceId, createHash("sha256").update(secret).digest());
  }
}

beforeEach(async () => {
  // The in-process worker logs structured JSON per HTTP request via console.log;
  // silence it here so CI logs don't bloat with ~150KB of unasserted request logs.
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  dir = tempDir("move");
  home = join(dir, "home");
  vi.stubEnv("STAPLE_HOME", home);
  mkdirSync(join(dir, "repo"));
  workspace = initWorkspace({ dir: join(dir, "repo"), slug: "tea" });
  id = workspace.repository.repositoryId;
  bindJournal(workspace.store.db, deviceId);
  source = await service(join(dir, "old"));
  destination = await service(join(dir, "new"));
  connect(id);
  writeRepositoryEndpoint(join(dir, "repo", ".staple"), source.origin);
});

afterEach(() => {
  source.close();
  destination.close();
  workspace.store.db.close();
  vi.unstubAllEnvs();
  logSpy.mockRestore();
  removeDir(dir);
});

function move(...args: string[]) {
  // The hub's registry belongs to the scratch home, not to a workspace.
  const target = args.includes("--hub") ? [] : ["--db", workspace.dbPath];
  return runCliAtAsync(dir, ["cloud", "move", ...target, "--to", destination.origin, ...args], { STAPLE_HOME: home });
}

function files() {
  return [home, join(dir, "repo")].flatMap(root => readdirSync(root, { recursive: true, encoding: "utf8" })
    .map(file => join(root, file)).filter(file => statSync(file).isFile() && !file.endsWith("-shm"))
    .map(file => [file, createHash("sha256").update(readFileSync(file)).digest("hex")]));
}

it("previews only unauthenticated discovery and leaves every local file alone", async () => {
  const before = files();
  const result = await move();
  expect(result.status, result.stderr).toBe(2);
  expect(result.stdout).toContain(source.origin);
  expect(result.stdout).toContain(destination.origin);
  expect(result.stdout).toContain("the sync service at 127.0.0.1, run by whoever operates it");
  expect(result.stdout).toMatch(/--yes/);
  expect(destination.requests).toEqual([{ path: "/v1/capabilities", auth: false }]);
  expect(source.requests).toEqual([]);
  expect(files()).toEqual(before);
});

function sync() {
  return syncRepository(workspace.store.db, id, { home, attempts: 1 });
}

async function copyService() {
  source.env.READ_ONLY = "1";
  const copy = join(dir, "copy");
  mkdirSync(copy);
  source.env.DB.raw.prepare("VACUUM INTO ?").run(join(copy, "sync.db"));
  destination.close();
  destination = await service(copy);
}

it("moves a frozen copy and resumes incremental push and pull with the same consent, credential and queue", async () => {
  workspace.store.createIssue({ title: "Oolong" });
  await sync();
  await copyService();
  destination.env.READ_ONLY = "1";
  workspace.store.createIssue({ title: "Sencha" });
  const db = workspace.store.db;
  const state = () => ["sync_state", "sync_outbox", "sync_applied"].map(table => db.prepare("SELECT * FROM " + table).all());
  const before = state();
  const connection = readConnection(home, id);
  writeAutoSyncState(home, id, { ...EMPTY_AUTO_SYNC_STATE, consecutiveFailures: 4 });
  const result = await move("--yes");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toMatch(/read-only/);
  expect(result.stdout).toMatch(/Git/);
  expect(result.stdout).toMatch(/matched/i);
  expect(readConnection(home, id)).toEqual({ ...connection, endpoint: destination.origin });
  expect(credentialStoreFor(home, "file").read(id) === token).toBe(true);
  expect(state()).toEqual(before);
  expect(readWorkspaceManifest(workspace.dbPath)?.endpoint).toBe(destination.origin);
  expect(existsSync(autoSyncStatePath(home, id))).toBe(false);
  expect(readWorkerStatus(home)[destination.origin]).toBeDefined();
  expect(destination.requests).toContainEqual({ path: "/v1/repos/" + id + "/ops?limit=1", auth: true });
  destination.env.READ_ONLY = "0";
  const report = await sync();
  expect(report.bootstrap).toBeNull();
  expect(report.pushed.applied).toBeGreaterThan(0);
  expect(report.pulled.operations).toBeGreaterThan(0);
  expect(report.pending).toBe(0);
  expect(destination.requests.some(r => /connect|join|snapshot/.test(r.path))).toBe(false);
});

it.each([["--ws", "garden"], ["--db", "garden.db"]])("refuses --hub together with %s before contacting anything", async (flag, value) => {
  const result = await move("--hub", flag, value, "--yes");
  expect(result.status).toBe(2);
  expect(result.stderr).toMatch(/--hub.*cannot be combined with/);
  expect(result.stderr).toContain(flag);
});

it("refuses an agent before discovery", async () => {
  expect((await move("--yes", "--agent", "helper")).stderr).toMatch(/person/);
  expect(destination.requests).toHaveLength(0);
});

it("refuses an unconnected workspace", async () => {
  deleteConnection(home, id);
  expect((await move("--yes")).stderr).toMatch(/not connected/);
  expect(destination.requests).toHaveLength(0);
});

it.each([
  ["http://127.0.0.2:1", /https/],
  ["http://127.0.0.1:1/base", /path/],
  ["http://127.0.0.1:1", /reach/],
] as const)("refuses an unusable origin %s", async (address, message) => {
  const result = await runCliAtAsync(dir, ["cloud", "move", "--db", workspace.dbPath, "--to", address, "--yes"], { STAPLE_HOME: home });
  expect(result.stderr).toMatch(message);
  expect(readConnection(home, id)?.endpoint).toBe(source.origin);
});

it.each([
  ["wrong service", /sync service/, () => Response.json({})],
  ["incompatible protocol", /protocol/, () => Response.json({ protocol: { min: 100, max: 101 }, maxPullLimit: 50 })],
  ["redirect", /redirect/, () => Response.redirect(source.origin)],
] as const)("rejects %s before sending a credential", async (_name, message, respond) => {
  destination.hooks.respond = async () => respond();
  const result = await move("--yes");
  expect(result.stderr).toMatch(message);
  expect(destination.requests).toEqual([{ path: "/v1/capabilities", auth: false }]);
  expect(source.requests).toEqual([]);
  expect(readConnection(home, id)?.endpoint).toBe(source.origin);
});

it.each([
  ["unknown token", /credential|token/, "DELETE FROM devices"],
  ["revoked token", /revoked/, "UPDATE devices SET revoked_at = 5"],
  ["another epoch", /epoch/, "UPDATE repos SET epoch = 2"],
  ["behind", /behind.*by 7|7 .*behind/, "UPDATE repos SET last_seq = 0"],
] as const)("rejects %s without changing local state", async (name, message, sql) => {
  workspace.store.db.exec("UPDATE sync_state SET epoch=1, head_seq=" + (name === "behind" ? 7 : 0));
  destination.env.DB.raw.exec(sql);
  const before = files();
  const result = await move("--yes");
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(message);
  if (name === "revoked token") expect(result.status).toBe(13);
  expect(files()).toEqual(before);
});

it.each([
  ["wrong repository", /repository/, () => Response.json({ code: "forbidden", message: token }, { status: 403 })],
  ["malformed log", /sync service/, () => Response.json({})],
  ["redirected log", /redirect/, () => Response.redirect(source.origin)],
] as const)("rejects a %s and never echoes a response secret", async (_name, message, respond) => {
  workspace.store.db.exec("UPDATE sync_state SET epoch=1");
  destination.hooks.respond = async request => request.url.includes("/ops") ? respond() : undefined;
  const before = files();
  const result = await move("--yes");
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(message);
  expect((result.stdout + result.stderr).includes(token)).toBe(false);
  expect(source.requests).toHaveLength(0);
  expect(files()).toEqual(before);
});

it.each(["applied", "acknowledged"])("checks the latest %s operation, even past the first page", async lane => {
  workspace.store.createIssue({ title: "Green" });
  await sync();
  beginBootstrap(workspace.store.db, 1);
  await sync();
  workspace.store.createIssue({ title: "Black" });
  await sync();
  await copyService();
  const db = workspace.store.db;
  const row = db.prepare("SELECT max(acknowledged_seq) AS n FROM sync_outbox").get()!;
  expect(row.n).toBeGreaterThan(1);
  if (lane === "applied") {
    db.prepare("INSERT OR IGNORE INTO sync_applied SELECT op_id, acknowledged_seq, 'now' FROM sync_outbox").run();
    db.exec("DELETE FROM sync_outbox");
  } else db.exec("DELETE FROM sync_applied WHERE instr(op_id, ':') = 0");
  source.requests.length = 0;
  destination.env.DB.raw.prepare("UPDATE ops SET op_id='diverged' WHERE seq=?").run(row.n!);
  const before = files();
  expect((await move("--yes")).stderr).toMatch(/diverged/);
  expect(source.requests).toEqual([]);
  expect(files()).toEqual(before);
});

it.each(["snapshot", "registry"])("rejects a diverged %s copy using the last operation on the old service", async lane => {
  const registry = lane === "registry";
  let target = id;
  if (registry) {
    const second = join(dir, "second");
    mkdirSync(second);
    initWorkspace({ dir: second, slug: "coffee" }).store.db.close();
    const hub = Hub.openAt(home);
    try {
      target = hub.hubId();
      connect(target);
      await publishRegistry(hub, home);
    } finally {
      hub.close();
    }
  } else {
    workspace.store.createIssue({ title: "Green" });
    await sync();
    const db = workspace.store.db;
    db.exec("DELETE FROM sync_outbox");
    beginBootstrap(db, 1);
    await sync();
    expect(db.prepare("SELECT op_id FROM sync_applied").all()).toEqual(
      expect.arrayContaining([{ op_id: expect.stringMatching(/^snap:/) }]));
    expect(db.prepare("SELECT * FROM sync_applied WHERE instr(op_id, ':') = 0").all()).toHaveLength(0);
  }
  await copyService();
  const db = destination.env.DB.raw;
  expect(db.prepare("SELECT count(*) AS n FROM ops WHERE repo_id=?").get(target)?.n).toBeGreaterThan(1);
  db.prepare("UPDATE ops SET op_id='diverged' WHERE repo_id=? AND seq=(SELECT max(seq) FROM ops WHERE repo_id=?)")
    .run(target, target);
  source.requests.length = 0;
  const before = files();
  const result = await move("--yes", ...(registry ? ["--hub"] : []));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/diverged/);
  expect(source.requests.some(r => r.path.includes("cursor="))).toBe(true);
  expect(files()).toEqual(before);
});

it("explains how to move when the old service cannot be read and no local operation is known", async () => {
  workspace.store.db.exec("UPDATE sync_state SET epoch=1");
  source.hooks.respond = async () => Response.json({ code: "forbidden", message: token }, { status: 403 });
  const before = files();
  const result = await move("--yes");
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/old service.*readable.*every device.*disconnect.*join/i);
  expect(result.stderr.includes(token)).toBe(false);
  expect(files()).toEqual(before);
});

it("rejects a nonempty destination when the old log is empty", async () => {
  workspace.store.createIssue({ title: "Green" });
  await sync();
  await copyService();
  source.env.DB.raw.exec("DELETE FROM ops");
  workspace.store.db.exec("DELETE FROM sync_applied; DELETE FROM sync_outbox");
  expect((await move("--yes")).stderr).toMatch(/diverged/);
  expect(readConnection(home, id)?.endpoint).toBe(source.origin);
});

async function cloudBackup() {
  await setBackupConsent(home, id, true);
  const { backupId } = await createBackup(home, id, "Tea");
  return () => restoreFromBackup(workspace.store.db, home, id, backupId);
}

it.each(["operator restore", "cloud restore", "same epoch"])("moves an exact copy after a reload in the %s case", async lane => {
  workspace.store.createIssue({ title: "Green" });
  await sync();
  const db = workspace.store.db;
  const restore = lane === "operator restore" ? await source.operatorBackup() :
    lane === "cloud restore" ? await cloudBackup() : () => beginBootstrap(db, 1);
  workspace.store.createIssue({ title: "Black" });
  await sync();
  const acknowledgements = () => db.prepare("SELECT * FROM sync_outbox WHERE acknowledged_seq IS NOT NULL ORDER BY client_seq").all();
  const before = acknowledgements();
  expect(before.length).toBeGreaterThan(0);
  await restore();
  const report = await sync();
  expect(report.bootstrap).not.toBeNull();
  expect(report.epoch === 1).toBe(lane === "same epoch");
  await copyService();
  source.requests.length = 0;
  const result = await move("--yes");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toMatch(/matched/);
  expect(source.requests.some(r => r.auth)).toBe(true);
  expect(acknowledgements()).toEqual(before);
});

async function pushFromAnotherDevice() {
  const other = randomUUID(), secret = randomUUID(), otherHome = join(dir, "other");
  source.env.DB.raw.prepare("INSERT INTO devices (repo_id,device_id,token_sha256,created_at) VALUES (?,?,?,1)")
    .run(id, other, createHash("sha256").update(secret).digest());
  writeConnection(otherHome, { ...readConnection(home, id)!, deviceId: other });
  credentialStoreFor(otherHome, "file").write(id, secret);
  const path = join(otherHome, "other.db");
  workspace.store.db.prepare("VACUUM INTO ?").run(path);
  const db = openSqlite(path);
  try {
    bindJournal(db, other);
    new WorkspaceStore(db, "", "").createIssue({ title: "Another device" });
    await syncRepository(db, id, { home: otherHome, attempts: 1 });
  } finally {
    db.close();
  }
}

async function interruptAfterPush() {
  source.hooks.respond = async req => req.method === "GET" && req.url.includes("/ops?")
    ? Response.json({ code: "unavailable" }, { status: 503 }) : undefined;
  try {
    await expect(sync()).rejects.toThrow();
  } finally {
    delete source.hooks.respond;
  }
}

it.each(["empty", "damaged", "reused sequence", "pulled replacement", "pushed replacement"])(
  "moves an exact copy when an operator restore rewinds the counter (%s)", async lane => {
    const { store } = workspace;
    store.createIssue({ title: "Kept" });
    await sync();
    const restore = await source.operatorBackup();
    store.createIssue({ title: "Discarded" });
    await sync();
    const ack = store.db.prepare("SELECT op_id, acknowledged_seq AS seq FROM sync_outbox ORDER BY seq DESC LIMIT 1").get()!;
    await restore(lane === "damaged" ? "damaged" : "empty");
    const report = await sync();
    expect(report.bootstrap?.cutoffSeq).toBe(Number(ack.seq) - 1);
    expect(report.headSeq).toBe(report.bootstrap?.cutoffSeq);
    if (lane === "reused sequence" || lane === "pulled replacement") {
      await pushFromAnotherDevice();
      const op = source.env.DB.raw.prepare("SELECT op_id FROM ops WHERE repo_id=? AND seq=?").get(id, ack.seq!);
      expect(op).toBeDefined();
      expect(op?.op_id).not.toBe(ack.op_id);
      if (lane === "pulled replacement") await sync();
    } else if (lane === "pushed replacement") {
      store.createIssue({ title: "Pushed after restore" });
      await interruptAfterPush();
      expect(store.db.prepare("SELECT op_id FROM sync_outbox WHERE acknowledged_seq=?").all(ack.seq!)).toHaveLength(2);
    }
    await copyService();
    source.requests.length = 0;
    const result = await move("--yes");
    expect(result.status, result.stderr).toBe(0);
    expect(source.requests.some(r => r.auth)).toBe(!lane.endsWith("replacement"));
    expect(store.db.prepare("SELECT acknowledged_seq FROM sync_outbox WHERE op_id=?").get(ack.op_id!)?.acknowledged_seq)
      .toBe(ack.seq);
  },
);

it.each(["before", "after", "unreadable source", "diverged copy", "confirmed above head"])(
  "checks an acknowledged push interrupted before pull (%s)", async when => {
    workspace.store.createIssue({ title: "First" });
    await sync();
    if (when === "before") {
      await copyService();
      source.env.READ_ONLY = "0";
    }
    workspace.store.createIssue({ title: "Just pushed" });
    await interruptAfterPush();
    const ack = workspace.store.db.prepare("SELECT op_id, acknowledged_seq AS seq FROM sync_outbox ORDER BY seq DESC LIMIT 1").get()!;
    expect(workspace.store.db.prepare("SELECT seq FROM sync_applied WHERE op_id=?").get(ack.op_id!)).toBeUndefined();
    expect(source.env.DB.raw.prepare("SELECT op_id FROM ops WHERE repo_id=? AND seq=?").get(id, ack.seq!)?.op_id).toBe(ack.op_id);
    if (when !== "before") await copyService();
    // Push normally records the acknowledgement and watermark atomically.
    // Also exercise a device with an acknowledgement ahead of its saved head.
    const ahead = when !== "before" && when !== "after";
    if (ahead) workspace.store.db.exec("UPDATE sync_state SET head_seq = head_seq - 1");
    if (when === "unreadable source") source.hooks.respond = async () => new Response(null, { status: 503 });
    if (when === "diverged copy") destination.env.DB.raw.prepare("UPDATE ops SET op_id='different' WHERE seq=?").run(ack.seq!);
    source.requests.length = 0;
    const result = await move("--yes");
    expect(source.requests.length > 0).toBe(ahead);
    if (when === "before" || when === "unreadable source" || when === "diverged copy") {
      expect(result.stderr).toMatch(when === "before" ? /behind/ : when === "unreadable source" ? /old service/ : /diverged/);
      expect(readConnection(home, id)?.endpoint).toBe(source.origin);
    } else {
      expect(result.status, result.stderr).toBe(0);
      expect(readConnection(home, id)?.endpoint).toBe(destination.origin);
    }
  },
);

it("moves a fully pulled workspace even when the old service is unreachable", async () => {
  workspace.store.createIssue({ title: "Pulled" });
  await sync();
  workspace.store.createIssue({ title: "Pulled again" });
  await sync();
  await copyService();
  source.requests.length = 0;
  source.hooks.respond = async () => new Response(null, { status: 503 });
  const result = await move("--yes");
  expect(result.status, result.stderr).toBe(0);
  expect(source.requests).toEqual([]);
});

it("moves only the registry against its frozen source and names the remaining workspace", async () => {
  const hub = Hub.openAt(home);
  const hubId = hub.hubId();
  hub.close();
  connect(hubId);
  source.env.READ_ONLY = "1";
  const result = await move("--hub", "--yes");
  expect(result.status, result.stderr).toBe(0);
  expect(readConnection(home, id)?.endpoint).toBe(source.origin);
  expect(readConnection(home, hubId)).toMatchObject({ endpoint: destination.origin, registry: true });
  expect(result.stdout).toContain("Both operation logs are empty.");
  expect(result.stdout).toContain("staple cloud move --to " + destination.origin + " --ws tea");
  expect(source.requests.some(r => r.path.endsWith(hubId + "/ops?limit=1"))).toBe(true);
});

it("completes an interrupted manifest update on rerun without authenticating again", async () => {
  writeConnection(home, { ...readConnection(home, id)!, endpoint: destination.origin });
  const preview = await move();
  expect(preview.status).toBe(2);
  expect(readWorkspaceManifest(workspace.dbPath)?.endpoint).toBe(source.origin);
  expect((await move("--yes")).status).toBe(0);
  expect(readWorkspaceManifest(workspace.dbPath)?.endpoint).toBe(destination.origin);
  expect((await move("--yes")).stdout).toMatch(/already/i);
  expect(destination.requests).toHaveLength(0);
});

// Each shared guard must refuse before making a request or changing the
// connection. The move itself takes the exclusive guard after its reads and
// is exercised against an in-flight push below.
const credential = { forceFile: true };
const guardedCalls = {
  workspace: {
    acquireLease: () => acquireLease(workspace.store.db, id, randomUUID(), "tester", { home }),
    renewLease: () => renewLease(workspace.store.db, id, randomUUID(), { home }),
    acquireClaim: () => acquireClaim(workspace.store, id, randomUUID(), "tester", { home }),
    releaseClaim: () => releaseClaim(workspace.store, id, randomUUID(), { home }),
    performConnect: () => performConnect(buildConnectPreview({ home, repositoryId: id, endpoint: source.origin, credential }),
      { home, credential, enrollmentSecret: token }),
    performDisconnect: () => performDisconnect(home, id, credential),
    markRemoved: () => markRemoved(home, id, "owner"),
    clearRemoved: () => clearRemoved(home, id),
    lockAutoSyncForSharedWorkspace: () => lockAutoSyncForSharedWorkspace(home, id),
    setConsent: () => setConsent(home, id, { backup: false }),
    setBackupConsent: () => setBackupConsent(home, id, true),
    restoreFromBackup: () => restoreFromBackup(workspace.store.db, home, id, randomUUID()),
    syncRepository: sync,
    run: () => new AutoSyncScheduler({ home }).request({ db: workspace.store.db, repositoryId: id }, "session"),
    completeJoin: () => completeJoin({
      endpoint: parseEndpoint(source.origin), repositoryId: id, deviceId, label: "joined", requestId: randomUUID(), code: "ABCD-EFGH",
      expiresAt: Date.now() + 60000, requestSecret: randomUUID(),
      capabilities: { protocol: { min: 1, max: 7 }, maxBatchSize: 10, maxOpBytes: 4096,
        maxPullLimit: 100, defaultPullLimit: 50, maxSnapshotPageSize: 50 },
    }, { status: "approved", token: randomUUID(), expiresAt: null }, { home, credential }),
  },
  hub: {
    withdrawFleetReport: () => withdrawFleetReport({ home }),
    writePolicy: () => patchFleetPolicy(home, { mode: "off" }, false),
    syncFleet: () => syncFleet({ home }),
    setHubBackupConsent: (hub: Hub) => setHubBackupConsent(home, hub.hubId(), true),
    restoreRegistry: (hub: Hub) => restoreRegistry(hub, home, randomUUID()),
    publishRegistry: (hub: Hub) => publishRegistry(hub, home),
  },
};
const guards = Object.entries(guardedCalls).flatMap(([scope, calls]) =>
  Object.entries(calls).map(([name, call]) => ({ scope, name, call })));

it.each(guards)("exclusive move blocks $name", async ({ name, scope, call }) => {
  const hub = Hub.openAt(home);
  try {
    const target = scope === "hub" ? hub.hubId() : id;
    if (scope === "hub") connect(target);
    if (name === "clearRemoved") markRemoved(home, target, "owner");
    const before = readConnection(home, target);
    using guard = connectionGuard(home, target, true);
    const result = Promise.resolve().then(() => call(hub));
    if (["markRemoved", "clearRemoved", "lockAutoSyncForSharedWorkspace"].includes(name)) {
      await expect(result).resolves.toBe(false);
    } else if (name === "run") {
      await expect(result).resolves.toEqual({ status: "skipped", reason: "cancelled" });
    } else {
      await expect(result).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("in use") });
    }
    expect(source.requests).toEqual([]);
    expect(destination.requests).toEqual([]);
    expect(readConnection(home, target)).toEqual(before);
  } finally {
    hub.close();
  }
});

it("covers every connection guard caller", async () => {
  const { default: ts } = await import("typescript");
  const root = join(import.meta.dirname, "../src/core/cloud");
  const callers: string[] = [];
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts")) continue;
    const text = readFileSync(join(root, file), "utf8");
    if (!text.includes("connectionGuard")) continue;
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    function visit(node: import("typescript").Node) {
      if (ts.isCallExpression(node) && node.expression.getText() === "connectionGuard") {
        const owner = ts.findAncestor(node, ts.isFunctionLike);
        callers.push(owner?.name?.getText() ?? file);
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
  expect(callers.sort()).toEqual([...guards.map(g => g.name), "moveConnection"].sort());
});

it.each([
  ["push", "POST", "/ops"],
  ["heartbeat", "POST", "/renew"],
  ["acquireClaim", "POST", "/leases"],
  ["releaseClaim", "DELETE", "/leases/"],
  ["publishRegistry", "POST", "/ops"],
  ["restoreFromBackup", "POST", "/restore"],
  ["setBackupConsent", "PUT", "/backup"],
  ["automatic sync", "GET", "/capabilities"],
] as const)("a move cannot pass an in-flight %s in another process", async (lane, method, path) => {
  const { store } = workspace;
  const issue = store.createIssue({ title: "Held" });
  await sync();
  const claim = () => acquireClaim(store, id, issue.id, "tester", { home });
  if (lane === "heartbeat") await acquireLease(store.db, id, issue.id, "tester", { home });
  if (lane === "releaseClaim") await claim();
  const hub = lane === "publishRegistry" ? Hub.openAt(home) : null;
  const target = hub ? hub.hubId() : id;
  if (hub) connect(target);
  const restore = lane === "restoreFromBackup" ? await cloudBackup() : null;
  await copyService();
  source.env.READ_ONLY = "0";
  if (lane === "push") store.createIssue({ title: "Waiting" });
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  source.hooks.respond = async req => {
    if (req.method === method && req.url.includes(path)) {
      entered();
      await hold;
    }
    return undefined;
  };
  const run = {
    push: sync,
    heartbeat: () => renewLease(store.db, id, issue.id, { home }),
    acquireClaim: claim,
    releaseClaim: () => releaseClaim(store, id, issue.id, { home }),
    publishRegistry: () => publishRegistry(hub!, home),
    restoreFromBackup: () => restore!(),
    setBackupConsent: () => setBackupConsent(home, id, true),
    "automatic sync": () => new AutoSyncScheduler({
      home,
      // Hold discovery outside syncRepository's own guard. The scheduler must
      // also protect the retry clock until it has recorded the outcome.
      syncImpl: async (db, repositoryId, options) => {
        await fetchCapabilities(parseEndpoint(readConnection(home, repositoryId)!.endpoint), options);
        return syncRepository(db, repositoryId, options);
      },
    }).request({ db: store.db, repositoryId: id }, "session"),
  };
  const running = run[lane]();
  try {
    await Promise.race([started, running.then(() => { throw Error("Request never started"); })]);
    expect((await move("--yes", ...(hub ? ["--hub"] : []))).stderr).toMatch(/in progress|in use/);
    expect(readConnection(home, target)?.endpoint).toBe(source.origin);
  } finally {
    release();
    await running.finally(() => hub?.close());
  }
  if (lane === "push") {
    expect((await move("--yes")).stderr).toMatch(/behind/);
    expect(readConnection(home, id)?.endpoint).toBe(source.origin);
  }
});

it("a move cannot pass an in-flight setConsent in another process", async () => {
  // The local consent change is synchronous. Pause it just before it replaces
  // the connection, when it could overwrite a move with the previous address.
  const preload = join(dir, "pause.mjs");
  writeFileSync(preload, `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (String(to).endsWith(${JSON.stringify(id + ".json")})) {
        fs.writeFileSync("ready", "");
        const deadline = Date.now() + 10000;
        while (!fs.existsSync("resume") && Date.now() < deadline)
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
      rename(from, to);
    };
    syncBuiltinESMExports();
  `);
  // Runs beside the move, and is awaited once the move has been refused.
  const autoOff = () => runCliAtAsync(dir, ["cloud", "auto", "off", "--db", workspace.dbPath], {
    STAPLE_HOME: home, NODE_OPTIONS: "--import=" + pathToFileURL(preload).href,
  });
  const running = autoOff();
  try {
    await vi.waitFor(() => expect(existsSync(join(dir, "ready"))).toBe(true), { timeout: 5000 });
    expect((await move("--yes")).stderr).toMatch(/in use/);
  } finally {
    writeFileSync(join(dir, "resume"), "");
    const result = await running;
    expect(result.status, result.stderr).toBe(0);
  }
  expect(readConnection(home, id)).toMatchObject({ endpoint: source.origin, auto: false });
});

it("carries a pending device report withdrawal to the copied registry", async () => {
  const hub = Hub.openAt(home);
  const hubId = hub.hubId();
  hub.close();
  connect(hubId);
  const pending = (origin: string) => join(home, "updates", "withdraw-" +
    createHash("sha256").update(JSON.stringify([hubId, deviceId, origin])).digest("hex"));
  const result = await withdrawFleetReport({ home, fetchImpl: async () => { throw Error("offline"); } });
  expect(result.pending).toBe(true);
  expect(existsSync(pending(source.origin))).toBe(true);
  expect((await move("--hub", "--yes")).status).toBe(0);
  expect(existsSync(pending(destination.origin))).toBe(true);
});

it("reports other published checkouts and the hub, verifying the highest position across checkouts", async () => {
  const hub = Hub.openAt(home);
  connect(hub.hubId());
  hub.close();
  const second = join(dir, "second");
  mkdirSync(join(second, ".staple"), { recursive: true });
  cpSync(join(dir, "repo", ".staple", "repository.json"), join(second, ".staple", "repository.json"));
  const clone = initWorkspace({ dir: second, slug: "other" });
  expect(clone.repository.repositoryId).toBe(id);
  clone.store.db.exec("UPDATE sync_state SET epoch=1, head_seq=42");
  clone.store.db.close();
  const result = await move();
  expect(result.stdout).toContain(join(second, ".staple", "repository.json"));
  expect(result.stdout).toContain("staple cloud move --to " + destination.origin + " --hub");
  expect((await move("--yes")).stderr).toMatch(/behind by 42/);
  expect(readConnection(home, id)?.endpoint).toBe(source.origin);
});

it("rejects a sync that finishes during verification before the connection is swapped", async () => {
  await sync();
  await copyService();
  source.env.READ_ONLY = "0";
  let pushed = false;
  destination.hooks.respond = async req => {
    if (!pushed && req.url.endsWith("/ops?limit=1")) {
      pushed = true;
      workspace.store.createIssue({ title: "Late" });
      await sync();
    }
    return undefined;
  };
  expect((await move("--yes")).stderr).toMatch(/changed during/);
  expect(pushed).toBe(true);
  expect(readConnection(home, id)?.endpoint).toBe(source.origin);
});

it("requires the destination to accept this device's opaque saved position", async () => {
  workspace.store.db.exec("UPDATE sync_state SET epoch=1, cursor='unknown-to-server'");
  const before = files();
  const result = await move("--yes");
  expect(result.stderr).toMatch(/saved position/);
  expect(result.status).toBe(15);
  expect(files()).toEqual(before);
});

it("refuses a registry with a different history from the frozen source", async () => {
  const hub = Hub.openAt(home);
  const hubId = hub.hubId();
  hub.close();
  connect(hubId);
  source.env.DB.raw.prepare("UPDATE repos SET epoch=2 WHERE repo_id=?").run(hubId);
  expect((await move("--yes", "--hub")).stderr).toMatch(/epoch/);
  expect(readConnection(home, hubId)?.endpoint).toBe(source.origin);
});

it("refuses a missing credential before sending any scoped request", async () => {
  credentialStoreFor(home, "file").delete(id);
  expect((await move("--yes")).stderr).toMatch(/credential is missing/);
  expect(destination.requests).toEqual([{ path: "/v1/capabilities", auth: false }]);
});

it("does not assume that a gap in a retained log is a matching operation", async () => {
  workspace.store.createIssue({ title: "Old" });
  await sync();
  await copyService();
  destination.env.DB.raw.exec("DELETE FROM ops WHERE seq = (SELECT MAX(seq) FROM ops)");
  expect((await move("--yes")).stderr).toMatch(/diverged/);
  expect(readConnection(home, id)?.endpoint).toBe(source.origin);
});

it.each(["before", "after"])("an abrupt process exit %s the connection rename leaves a complete record and a retryable move", async phase => {
  await sync();
  await copyService();
  const preload = join(dir, "interrupt.mjs");
  writeFileSync(preload, `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      const interrupt = String(to).endsWith(${JSON.stringify(id + ".json")});
      if (interrupt && ${phase === "before"}) process.exit(73);
      rename(from, to);
      if (interrupt) process.exit(73);
    };
    syncBuiltinESMExports();
  `);
  const old = readConnection(home, id);
  const result = await runCliAtAsync(dir, ["cloud", "move", "--db", workspace.dbPath, "--to", destination.origin, "--yes"], {
    STAPLE_HOME: home, NODE_OPTIONS: "--import=" + pathToFileURL(preload).href,
  });
  expect(result.status, result.stderr).toBe(73);
  expect(readConnection(home, id)).toEqual({ ...old, endpoint: phase === "before" ? source.origin : destination.origin });
  expect(readWorkspaceManifest(workspace.dbPath)?.endpoint).toBe(source.origin);
  const retry = await move("--yes");
  expect(retry.status, retry.stderr).toBe(0);
  expect(readWorkspaceManifest(workspace.dbPath)?.endpoint).toBe(destination.origin);
  expect(readConnection(home, id)?.endpoint).toBe(destination.origin);
});

it("refuses a compacted copy when no operation can be matched", async () => {
  workspace.store.createIssue({ title: "White" });
  await sync();
  await copyService();
  destination.env.DB.raw.exec("DELETE FROM ops");
  const result = await move("--yes");
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/diverged/);
  expect(readConnection(home, id)?.endpoint).toBe(source.origin);
});

it("never starts publishing an address in a private manifest", async () => {
  writeRepositoryEndpoint(join(dir, "repo", ".staple"), null);
  expect((await move("--yes")).status).toBe(0);
  expect(readWorkspaceManifest(workspace.dbPath)?.endpoint).toBeUndefined();
});

it("counts the synthetic snapshot cutoff even when no log operation was applied", async () => {
  workspace.store.db.exec("UPDATE sync_state SET epoch=1; INSERT INTO sync_applied VALUES ('snap:88:issue x', 4, 'now')");
  expect((await move("--yes")).stderr).toMatch(/behind by 88/);
});

it("keeps a handled fleet update handled when the registry moves", async () => {
  const { readCachedFleet } = await import("../src/core/cloud/fleet.js");
  const hub = Hub.openAt(home);
  const hubId = hub.hubId();
  hub.close();
  connect(hubId);
  const scope = createHash("sha256").update(JSON.stringify([hubId, deviceId, source.origin])).digest("hex");
  mkdirSync(join(home, "updates"), { recursive: true });
  writeFileSync(join(home, "updates", "fleet.json"), JSON.stringify({
    scope, status: "ok", fetchedAt: null, handledTriggerNonce: 9, policy: null, devices: [],
    updateState: "current", targetVersion: null, errorCode: null,
  }));
  expect(readCachedFleet(home)?.handledTriggerNonce).toBe(9);
  expect((await move("--hub", "--yes")).status).toBe(0);
  expect(readCachedFleet(home)?.handledTriggerNonce).toBe(9);
  expect(readCachedFleet(home)?.scope).not.toBe(scope);
});

it("continues publishing a registry with the same prefix and no repeat creates", async () => {
  const hub = Hub.openAt(home);
  try {
    const hubId = hub.hubId();
    connect(hubId);
    const first = await publishRegistry(hub, home);
    expect(first.applied).toBeGreaterThan(0);
    await copyService();
    const moved = await move("--hub", "--yes");
    expect(moved.status, moved.stderr).toBe(0);
    const next = await publishRegistry(hub, home);
    expect(next.upToDate).toBe(true);
    expect(next.published).toBe(0);
    expect(next.endpoint).toBe(destination.origin);
  } finally {
    hub.close();
  }
});

/** Another device's change lands on a service while this device is reading its log. */
function growWhileRead(target: typeof destination) {
  const { hooks, env } = target;
  let grown = false;
  hooks.respond = async request => {
    if (!grown && request.url.includes("limit=500")) {
      grown = true;
      const db = env.DB.raw;
      const { seq, ...last } = db.prepare("SELECT * FROM ops WHERE repo_id=? ORDER BY seq DESC LIMIT 1").get(id)!;
      const row = { ...last, seq: Number(seq) + 1, op_id: "another-device" };
      db.prepare(`INSERT INTO ops (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`).run(...Object.values(row));
      db.prepare("UPDATE repos SET last_seq = last_seq + 1 WHERE repo_id=?").run(id);
    }
    return undefined;
  };
  return () => grown;
}

it("moves while devices that moved earlier are already working on the new service", async () => {
  workspace.store.createIssue({ title: "Matcha" });
  await sync();
  await copyService();
  const grown = growWhileRead(destination);
  const result = await move("--yes");
  expect(grown()).toBe(true);
  expect(result.status, result.stderr).toBe(0);
});

it("refuses while the old service still accepts changes, and names it", async () => {
  workspace.store.createIssue({ title: "Matcha" });
  await sync();
  const db = workspace.store.db;
  db.exec("DELETE FROM sync_outbox");
  beginBootstrap(db, 1);
  await sync();
  await copyService();
  const grown = growWhileRead(source);
  const before = files();
  const result = await move("--yes");
  expect(grown()).toBe(true);
  expect(result.status).toBe(4);
  expect(result.stderr).toMatch(/old service is still accepting changes.*Freeze it/i);
  expect(files()).toEqual(before);
});

it("waits out a rate limit on a later page without restarting the log check", async () => {
  workspace.store.createIssue({ title: "Matcha" });
  await sync();
  await copyService();
  let paused = false;
  destination.hooks.respond = async request => {
    if (!paused && request.url.includes("limit=500")) {
      paused = true;
      return Response.json({ code: "rate_limited" }, { status: 429, headers: { "Retry-After": "1" } });
    }
    return undefined;
  };
  const result = await move("--yes");
  expect(paused).toBe(true);
  expect(result.status, result.stderr).toBe(0);
  const pages = destination.requests.filter(r => r.path.includes("limit=500"));
  expect(pages).toHaveLength(2);
  expect(pages[0]).toEqual(pages[1]);
});

it("warns when the operator advertises read-only mode", async () => {
  destination.hooks.respond = async request => request.url.endsWith("/capabilities")
    ? Response.json({ protocol: { min: 1, max: 7 }, maxPullLimit: 500, readOnly: true }) : undefined;
  expect((await move()).stdout).toContain("The new service is read-only. Writes will wait");
});
