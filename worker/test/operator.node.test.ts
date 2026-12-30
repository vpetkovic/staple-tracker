import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { createServer } from "node:net";
import { scheduledCatchUp } from "../src/catch-up.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { NodeSqlite } from "../src/adapters/node-sqlite.js";
import { acquireLock } from "../src/lock.js";
import { createNodeEnv } from "../src/node-env.js";
import { serve } from "../src/service.js";

const base = mkdtempSync(join(tmpdir(), "operator-"));
const entry = join(base, "dist/server.mjs");
const repo = randomUUID();
const create = ["repo", "create", "--repo-id", repo, "--vocabulary"];
const rotate = ["repo", "rotate", "--repo-id", repo];
let dir: string;
let data: string;

beforeAll(() => {
  execFileSync(process.execPath, ["scripts/build-server.mjs", join(base, "dist")]);
});
beforeEach(() => {
  dir = mkdtempSync(join(base, "test-"));
  data = join(dir, "data");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function command(args: string[], error?: RegExp, settings: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, [entry, ...args], {
    encoding: "utf8", env: { ...process.env, DATA_DIR: data, ...settings },
  });
  if (error) {
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(error);
  } else {
    expect(result.status, result.stderr).toBe(0);
  }
  return result;
}

it("creates a private workspace, prints one credential and stores its digest alone", () => {
  const first = command([...create, "workspace"]);
  expect(/^stpl_[\w-]{43}\n$/.test(first.stdout)).toBe(true);
  expect(first.stderr.includes(first.stdout.trim())).toBe(false);
  expect(first.stderr).toContain("staple cloud connect --endpoint <your address> --token <secret>");
  command([...create, "hub"], /already.*repo rotate/i);
  command(["repo", "rotate", "--repo-id", randomUUID()], /no repository/i);
  const db = new NodeSqlite(join(data, "sync.db"));
  try {
    const row = db.raw.prepare("SELECT *, hex(enroll_sha256) digest FROM repos");
    expect(row.get()).toMatchObject({
      repo_id: repo, epoch: 1, last_seq: 0, last_fencing_token: 0, vocabulary: "workspace",
      digest: createHash("sha256").update(first.stdout.trim()).digest("hex").toUpperCase(),
    });
    const second = command(rotate);
    expect(second.stdout !== first.stdout).toBe(true);
    expect(second.stderr).toMatch(/existing devices stay connected/i);
    expect(row.get()?.digest).toBe(createHash("sha256").update(second.stdout.trim()).digest("hex").toUpperCase());
    db.raw.prepare("INSERT INTO members VALUES (?, 'id', 'owner', 'owner', 1, 1, NULL)").run(repo);
    command(rotate, /member approval.*staple cloud join/i);
    expect(JSON.parse(command(["repo", "ls", "--json"]).stdout)).toEqual([{
      id: repo, vocabulary: "workspace", devices: 0, members: 1, lastOperation: 0, lastActivity: expect.any(String),
    }]);
    expect(command(["repo", "ls"]).stdout).toContain(repo);
  } finally {
    db.close();
  }
});

it("explains how to enroll a hub, rejects invalid arguments and never silently initializes on a read", () => {
  command(create, /vocabulary workspace.*hub/);
  command([...create, "Hub"], /workspace.*hub/);
  command(["repo", "create", "--repo-id", "bad", "--vocabulary", "hub"], /uuid/i);
  for (const args of [rotate, ["repo", "ls"], ["backup", dir]]) command(args, /no.*sync.db/i);
  expect(existsSync(data)).toBe(false);
  expect(command([...create, "hub"]).stderr).toContain("staple hub registry connect --endpoint <your address> --token <secret>");
});

it("the log check permits exactly the named printer and catches another call even inside it", () => {
  const lint = join(dir, "scripts/lint-logs.mjs");
  const src = join(dir, "src/operator");
  mkdirSync(src, { recursive: true });
  mkdirSync(join(dir, "scripts"));
  cpSync("scripts/lint-logs.mjs", lint);
  const check = (body: string) => {
    writeFileSync(join(src, "repos.ts"), "function printSecret(secret: string) {\n  console.log(secret);\n" + body + "\n}");
    return spawnSync(process.execPath, [lint], { encoding: "utf8" });
  };
  expect(check("").status).toBe(0);
  expect(check("console.error(secret)").stderr).toContain("operator/repos.ts");
  expect(check("console.log(secret);").status).toBe(1);
  expect(check("}\n/* debug */ console.warn(secret);\n{").status).toBe(1);
});

function handler(dataDir = data) {
  const release = acquireLock(dataDir);
  const env = createNodeEnv({ dataDir, migrationsDir: "migrations" });
  function request(device: string, token: string, path: string, json?: object) {
    const body = JSON.stringify(json);
    return serve(new Request("https://sync.test/v1/repos/" + repo + "/" + path, {
      method: path === "backup" ? "PUT" : body ? "POST" : "GET", body,
      headers: {
        Authorization: "Bearer " + token, "Staple-Device": device, "Staple-Protocol": "5",
        "Content-Type": "application/json", "Content-Length": String(body?.length ?? 0),
      },
    }), { ...env, CONTEXT: { secureTransport: true, clientIp: null } });
  }
  function push(token: string, epoch: number, n: number) {
    const op = {
      opId: "op-" + n, schema: 10, entity: "issue", actor: "fixture", createdAt: "2026-09-05T12:00:00.000Z",
      repoId: repo, protocol: 5, clientSeq: n, entityId: "issue-" + n, deviceId: "a",
      verb: "create", baseVersion: null, payload: { title: "work " + n },
    };
    return request("a", token, "ops", { protocol: 5, epoch, deviceId: "a", ops: [op] });
  }
  return { env, request, push, close() { env.DB.close(); release(); } };
}

it("runs every live command alongside pushes and a half-written upload, but refuses restore", async () => {
  const enrollment = command([...create, "workspace"]).stdout.trim();
  const server = handler();
  const out = join(dir, "backup");
  const hub = randomUUID();
  try {
    const response = await server.request("a", enrollment, "connect", { deviceId: "a" });
    expect(response.status).toBe(200);
    const { token } = await response.json() as { token: string };
    const sha = createHash("sha256").update("abcdef").digest("hex");
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const upload = serve(new Request(`https://sync.test/v1/repos/${repo}/blobs/${sha}`, {
      method: "PUT", duplex: "half",
      body: new ReadableStream<Uint8Array>({ start(controller) {
        stream = controller;
        stream.enqueue(Buffer.from("abc"));
      } }),
      headers: {
        Authorization: "Bearer " + token, "Staple-Device": "a", "Staple-Protocol": "5",
        "Content-Type": "application/octet-stream", "Content-Length": "6",
      },
    } as RequestInit), { ...server.env, CONTEXT: { secureTransport: true, clientIp: null } });
    const temp = join(data, "blobs/.tmp");
    await expect.poll(() => readdirSync(temp).some(f => statSync(join(temp, f)).size === 3)).toBe(true);
    let n = 0;
    for (const args of [
      ["repo", "create", "--repo-id", hub, "--vocabulary", "hub"],
      ["repo", "rotate", "--repo-id", hub], ["repo", "ls"], ["backup", out],
    ]) {
      let finished = false;
      const child = promisify(execFile)(process.execPath, [entry, ...args], { env: { ...process.env, DATA_DIR: data } })
        .then(() => true, () => false)
        .finally(() => { finished = true; });
      do {
        expect((await server.push(token, 1, ++n)).status).toBe(200);
        await setTimeout(5);
      } while (!finished);
      expect(await child, args[0]).toBe(true);
      expect(readdirSync(temp)).toHaveLength(1);
    }
    command(["restore", out], /server.*already/i);
    stream.enqueue(Buffer.from("def"));
    stream.close();
    expect((await upload).status).toBe(200);
    expect(await (await server.request("a", token, "blobs/" + sha)).text()).toBe("abcdef");
    const copy = new NodeSqlite(join(out, "sync.db"));
    try {
      const count = Number(copy.raw.prepare("SELECT count(*) n FROM ops").get()?.n);
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThanOrEqual(n);
      expect(copy.raw.prepare("SELECT last_seq FROM repos WHERE repo_id=?").get(repo)?.last_seq).toBe(count);
    } finally {
      copy.close();
    }
  } finally {
    server.close();
  }
});

it("fences two devices after restore and serves the saved fold and the new tail", async () => {
  const enrollment = command([...create, "workspace"]).stdout.trim();
  const out = join(dir, "backup");
  let server = handler();
  const b = randomUUID();
  let a: string;
  let cursor: string;
  try {
    const response = await server.request("a", enrollment, "connect", { deviceId: "a" });
    a = (await response.json() as { token: string }).token;
    server.env.DB.raw.prepare(`INSERT INTO devices (repo_id, device_id, token_sha256, created_at)
      VALUES (?, 'b', ?, ?)`).run(repo, createHash("sha256").update(b).digest(), Date.now());
    expect((await server.push(a, 1, 1)).status).toBe(200);
    command(["backup", out]);
    expect((await server.push(a, 1, 2)).status).toBe(200);
    const page = await (await server.request("b", b, "ops")).json() as { nextCursor: string; serverHighWatermark: number };
    expect(page.serverHighWatermark).toBe(2);
    cursor = page.nextCursor;
  } finally {
    server.close();
  }
  // Show why a file swap alone is unsafe. A same-epoch pull beyond the
  // head succeeds and keeps the stale cursor even when seq 2 is reused.
  const unguarded = join(dir, "unguarded");
  cpSync(out, unguarded, { recursive: true });
  const raw = handler(unguarded);
  try {
    const pull = () => raw.request("b", b, "ops?cursor=" + cursor);
    expect(await (await pull()).json()).toMatchObject({ ops: [], nextCursor: cursor, serverHighWatermark: 1 });
    expect(await (await raw.push(a, 1, 3)).json()).toMatchObject({ results: [{ seq: 2 }] });
    expect(await (await pull()).json()).toMatchObject({ ops: [], nextCursor: cursor, serverHighWatermark: 2 });
  } finally {
    raw.close();
  }
  const restored = command(["restore", out]);
  expect(restored.stderr).toMatch(/before-restore-.*\n.*go back/i);
  expect(restored.stderr).toMatch(/devices.*snapshot/i);
  server = handler();
  let epoch: number;
  try {
    const mark = () => server.env.DB.raw.prepare(`SELECT max(seq) AS seq FROM fold_marks m
      JOIN repos r USING(repo_id, epoch) WHERE repo_id = ?`).get(repo)?.seq;
    expect(mark()).toBe(1);
    await scheduledCatchUp(server.env);
    expect(mark()).toBe(2);
    const writes = server.env.DB.totalChanges();
    await scheduledCatchUp(server.env);
    expect(server.env.DB.totalChanges()).toBe(writes);
    expect(await (await server.push(a, 1, 3)).json()).toMatchObject({ code: "epoch_changed" });
    expect(await (await server.request("b", b, "ops?cursor=" + cursor)).json()).toMatchObject({ code: "epoch_changed" });
    const snapshot = await (await server.request("b", b, "snapshot")).json() as { epoch: number; tailCursor: string; entities: unknown[] };
    expect(snapshot).toMatchObject({ cutoffSeq: 2, entities: [{ entityId: "issue-1" }] });
    const secret = randomUUID();
    const joiner = await (await server.request("c", "", "join-requests", {
      deviceId: "c", label: "new", requestSecretSha256: createHash("sha256").update(secret).digest("hex"),
    })).json() as { code: string; requestId: string };
    expect((await server.request("a", a, "join-requests/" + joiner.code + "/approve", { newMember: { name: "new" } })).status).toBe(200);
    const { token } = await (await server.request("c", secret, "join-requests/" + joiner.requestId)).json() as { token: string };
    expect(await (await server.request("c", token, "snapshot")).json()).toEqual(snapshot);
    for (const [id, bearer] of [["b", b], ["c", token]] as const) {
      expect(await (await server.request(id, bearer, "ops?cursor=" + snapshot.tailCursor)).json())
        .toMatchObject({ hasMore: false, serverHighWatermark: 2, ops: [] });
    }
    expect((await server.request("a", a, "backup", { enabled: true })).status).toBe(200);
    const { backup } = await (await server.request("a", a, "backups", {})).json() as {
      backup: { backupId: string; cutoffSeq: number };
    };
    expect(backup.cutoffSeq).toBe(2);
    epoch = snapshot.epoch;
    expect(epoch).toBeGreaterThan(1);
    expect(await (await server.push(a, epoch, 3)).json()).toMatchObject({ results: [{ seq: 3 }] });
    expect(await (await server.request("b", b, "ops?cursor=" + snapshot.tailCursor)).json())
      .toMatchObject({ ops: [{ entityId: "issue-3" }] });
    let restoreId: string | undefined;
    for (let round = 0; round < 5; round++) {
      const response = await server.request("a", a, "backups/" + backup.backupId + "/restore", { confirm: repo, restoreId });
      expect(response.status).toBe(200);
      const result = await response.json() as { done: boolean; restoreId: string };
      if (result.done) break;
      restoreId = result.restoreId;
    }
    for (const [id, bearer] of [["b", b], ["c", token]] as const) {
      expect(await (await server.request(id, bearer, "snapshot")).json())
        .toMatchObject({ epoch: epoch + 1, entities: [{ entityId: "issue-1" }] });
    }
  } finally {
    server.close();
  }
  command(["restore", out]);
  const db = new NodeSqlite(join(data, "sync.db"));
  try {
    expect(Number(db.raw.prepare("SELECT epoch FROM repos").get()?.epoch)).toBeGreaterThan(epoch);
  } finally {
    db.close();
  }
});

it("copies only complete, verified files and refuses a purge gap or damaged backup before replacing anything", () => {
  command([...create, "workspace"]);
  const out = join(dir, "out");
  const sha = createHash("sha256").update("bytes").digest("hex");
  const key = join("blobs/repos", repo, "blobs", sha);
  const db = new NodeSqlite(join(data, "sync.db"));
  try {
    db.raw.prepare(`INSERT INTO ops VALUES (?, 1, 1, 'op', 'a', 'attachment', 'id', 'create', NULL,
      ?, 'author', 1, 1, 'now', 1)`).run(repo, JSON.stringify({ byteSync: "inline", sha256: sha }));
  } finally {
    db.close();
  }
  command(["backup", out], /incomplete/i);
  expect(existsSync(out)).toBe(false);
  mkdirSync(join(data, key, ".."), { recursive: true });
  writeFileSync(join(data, key), "wrong");
  command(["backup", out], /sha-256/i);
  expect(existsSync(out)).toBe(false);
  writeFileSync(join(data, key), "bytes");
  mkdirSync(out);
  command(["backup", out]);
  command(["backup", out], /empty/i);
  for (const path of ["", "sync.db", "backup.json", "blobs", key]) {
    const stat = statSync(join(out, path));
    expect(stat.mode & 0o777).toBe(stat.isDirectory() ? 0o700 : 0o600);
  }
  const manifest = JSON.parse(readFileSync(join(out, "backup.json"), "utf8"));
  expect(manifest).toMatchObject({ format: 1, counts: { repositories: 1, operations: 1, blobs: 1 }, store: { kind: "fs" } });
  writeFileSync(join(out, key), "damage");
  command(["restore", out], /sha-256/i);
  rmSync(join(out, key));
  command(["restore", out], /incomplete/i);
  expect(readdirSync(data).some(name => name.startsWith("before-restore-"))).toBe(false);
  writeFileSync(join(out, key), "bytes");
  writeFileSync(join(data, key), "prior");
  command(["restore", out]);
  const previous = readdirSync(data).find(name => name.startsWith("before-restore-"))!;
  expect(readFileSync(join(data, previous, key), "utf8")).toBe("prior");
  expect(readFileSync(join(data, key), "utf8")).toBe("bytes");
});

it("rejects incompatible formats, damaged SQLite files and unknown migrations without moving live data", () => {
  command([...create, "workspace"]);
  const out = join(dir, "out");
  command(["backup", out]);
  const file = join(out, "backup.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...manifest, format: 2 }));
  command(["restore", out], /format/i);
  const db = new NodeSqlite(join(out, "sync.db"));
  db.raw.exec("INSERT INTO d1_migrations(name) VALUES ('later.sql')");
  db.close();
  writeFileSync(file, JSON.stringify({ ...manifest, migrations: [...manifest.migrations, "later.sql"] }));
  command(["restore", out], /migration/i);
  writeFileSync(join(out, "sync.db"), "damaged");
  command(["restore", out], /integrity/i);
  expect(readdirSync(data).some(name => name.startsWith("before-restore-"))).toBe(false);
  expect(command(["repo", "ls"]).stdout).toContain(repo);
});

it.each([false, true])("resumes an interrupted install before mixed data can be served (empty disk %s)", fresh => {
  command([...create, "workspace"]);
  const out = join(dir, "out");
  command(["backup", out]);
  const later = randomUUID();
  command(["repo", "create", "--repo-id", later, "--vocabulary", "hub"]);
  mkdirSync(join(data, "blobs"));
  writeFileSync(join(data, "blobs/prior"), "old");
  const crash = join(dir, "kill.cjs");
  writeFileSync(crash, `
    const fs = require("node:fs");
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      rename(from, to);
      if (from === process.env.CRASH_AFTER) process.kill(process.pid, "SIGKILL");
    };
    require("node:module").syncBuiltinESMExports();
  `);
  if (fresh) data = join(dir, "replacement");
  const moves = fresh ? [] : ["sync.db", "blobs"];
  for (const name of [...moves, ".restoring/sync.db", ".restoring/blobs"]) {
    const result = spawnSync(process.execPath, ["-r", crash, entry, "restore", out], {
      env: { ...process.env, DATA_DIR: data, CRASH_AFTER: join(data, name) },
    });
    expect(result.signal).toBe("SIGKILL");
    expect(() => acquireLock(data)).toThrow(/restore.*again/i);
    command(["repo", "ls"], /restore.*again/i);
  }
  command(["restore", out]);
  const previous = readdirSync(data).filter(name => name.startsWith("before-restore-"));
  if (fresh) {
    expect(previous).toHaveLength(0);
    expect(command(["repo", "ls"]).stdout).toContain(repo);
    return;
  }
  expect(previous).toHaveLength(1);
  expect(readFileSync(join(data, previous[0]!, "blobs/prior"), "utf8")).toBe("old");
  expect(existsSync(join(data, "blobs/prior"))).toBe(false);
  expect(command(["repo", "ls"]).stdout).not.toContain(later);
  expect(command(["repo", "ls"], undefined, { DATA_DIR: join(data, previous[0]!) }).stdout).toContain(later);
  acquireLock(data)();
});

it("records the configured S3 location alone and requires it on restore", () => {
  const s3 = {
    BLOB_STORE: "s3", S3_BUCKET: "a-bucket", S3_REGION: "us-east-1", S3_FORCE_PATH_STYLE: "1",
    S3_ENDPOINT: "https://storage.example/", S3_ACCESS_KEY_ID: randomUUID(), S3_SECRET_ACCESS_KEY: randomUUID(),
  };
  command([...create, "hub"], undefined, s3);
  const out = join(dir, "backup");
  expect(command(["backup", out], undefined, s3).stderr).toMatch(/not copied/);
  expect(readdirSync(out).sort()).toEqual(["backup.json", "sync.db"]);
  const json = readFileSync(join(out, "backup.json"), "utf8");
  expect(json.includes(s3.S3_ACCESS_KEY_ID) || json.includes(s3.S3_SECRET_ACCESS_KEY)).toBe(false);
  expect(JSON.parse(json).store).toEqual({ kind: "s3", endpoint: s3.S3_ENDPOINT, bucket: s3.S3_BUCKET, prefix: "" });
  command(["restore", out], /store/i);
  command(["restore", out], /store/i, { ...s3, S3_BUCKET: "another-bucket" });
  expect(command(["restore", out], undefined, s3).stderr).toMatch(/assumes.*bucket/i);
});

it("upgrades an older backup in staging even if the live database has been damaged", () => {
  command([...create, "workspace"]);
  const out = join(dir, "out");
  command(["backup", out]);
  const manifest = JSON.parse(readFileSync(join(out, "backup.json"), "utf8"));
  // Reproduce the schema immediately before fleet reporting.
  manifest.migrations = manifest.migrations.slice(0, manifest.migrations.indexOf("0011_fleet.sql"));
  const older = new NodeSqlite(join(out, "sync.db"));
  older.raw.exec("DROP TABLE device_runtime; DROP TABLE fleet_policy; DROP INDEX IF EXISTS fold_versions_attachment; DROP INDEX IF EXISTS ops_attachment_create; DROP INDEX IF EXISTS ops_epoch_seq; DROP INDEX IF EXISTS join_requests_expires; DROP TABLE fold_current; DROP TABLE fold_current_head; DELETE FROM d1_migrations WHERE id >= 11");
  older.close();
  writeFileSync(join(out, "backup.json"), JSON.stringify(manifest));
  const original = readFileSync(join(out, "sync.db"));
  writeFileSync(join(data, "sync.db"), "damaged");
  command(["restore", out]);
  const previous = readdirSync(data).find(name => name.startsWith("before-restore-"))!;
  expect(readFileSync(join(data, previous, "sync.db"), "utf8")).toBe("damaged");
  const restored = new NodeSqlite(join(data, "sync.db"));
  try {
    expect(restored.raw.prepare("SELECT count(*) AS n FROM device_runtime").get()?.n).toBe(0);
  } finally {
    restored.close();
  }
  expect(readFileSync(join(out, "sync.db")).equals(original)).toBe(true);
});

it("never publishes a backup inside the live blob tree", () => {
  command([...create, "hub"]);
  command(["backup", join(data, "blobs")], /outside the blob store/);
  command(["backup", join(data, "blobs/nested/snapshot")], /outside the blob store/);
  expect(existsSync(join(data, "blobs"))).toBe(false);
});

it("treats a zero-byte file as uninitialized until repo create", () => {
  mkdirSync(data);
  writeFileSync(join(data, "sync.db"), "");
  for (const args of [rotate, ["repo", "ls"], ["backup", dir]]) command(args, /no.*sync.db/i);
  expect(statSync(join(data, "sync.db")).size).toBe(0);
  command([...create, "hub"]);
  expect(command(["repo", "ls"]).stdout).toContain(repo);
});

it("leaves rollback files together after an unclean server exit and backs them up to undo a restore", () => {
  const out = join(dir, "out");
  command([...create, "hub"]);
  command(["backup", out]);
  const later = randomUUID();
  const killed = spawnSync(process.execPath, ["-e", `
    const db = new (require("node:sqlite").DatabaseSync)(process.argv[1]);
    db.prepare("INSERT INTO repos(repo_id, created_at) VALUES (?, 1)").run(process.argv[2]);
    process.kill(process.pid, "SIGKILL");
  `, join(data, "sync.db"), later]);
  expect(killed.signal).toBe("SIGKILL");
  expect(existsSync(join(data, "sync.db-wal"))).toBe(true);
  command(["restore", out]);
  const previous = join(data, readdirSync(data).find(name => name.startsWith("before-restore-"))!);
  expect(existsSync(join(previous, "sync.db-wal"))).toBe(true);
  expect(existsSync(join(previous, "sync.db-shm"))).toBe(true);
  expect(command(["repo", "ls"]).stdout).not.toContain(later);
  const undo = join(dir, "undo");
  command(["backup", undo], undefined, { DATA_DIR: previous });
  command(["restore", undo]);
  expect(command(["repo", "ls"]).stdout).toContain(later);
});

it("rotates hub enrollment without losing a device or admitting the retired secret", async () => {
  const first = command([...create, "hub"]).stdout.trim();
  const server = handler();
  try {
    const issued = await server.request("a", first, "connect", { deviceId: "a" });
    const { token } = await issued.json() as { token: string };
    const second = command(rotate).stdout.trim();
    expect((await server.request("b", first, "connect", { deviceId: "b" })).status).toBe(403);
    expect((await server.request("b", second, "connect", { deviceId: "b" })).status).toBe(200);
    expect((await server.request("a", token, "ops")).status).toBe(200);
    expect(JSON.parse(command(["repo", "ls", "--json"]).stdout)).toMatchObject([
      { id: repo, devices: 2, members: 0, vocabulary: "hub" },
    ]);
  } finally {
    server.close();
  }
});

it("cannot mistake a backup destination for the restore or import marker or a SQLite sidecar", () => {
  command([...create, "hub"]);
  for (const name of [".restoring", ".importing", "sync.db-journal"]) {
    command(["backup", join(data, name)], /reserved/i);
    expect(existsSync(join(data, name))).toBe(false);
  }
});

it("restores an empty disk, starts the bundle and lets an ahead device resume from the saved snapshot", async () => {
  const enrollment = command([...create, "workspace"]).stdout.trim();
  const server = handler();
  const out = join(dir, "saved");
  let token: string;
  let cursor: string;
  try {
    const connected = await server.request("a", enrollment, "connect", { deviceId: "a" });
    token = (await connected.json() as { token: string }).token;
    expect((await server.push(token, 1, 1)).status).toBe(200);
    command(["backup", out]);
    expect((await server.push(token, 1, 2)).status).toBe(200);
    cursor = (await (await server.request("a", token, "ops")).json() as { nextCursor: string }).nextCursor;
  } finally {
    server.close();
  }
  data = join(dir, "replacement");
  mkdirSync(data);
  expect(command(["restore", out]).stderr).toMatch(/no safety copy/i);
  expect(readdirSync(data).some(name => name.startsWith("before-restore-"))).toBe(false);
  expect(statSync(data).mode & 0o777).toBe(0o700);
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  socket.close();
  await once(socket, "close");
  const child = spawn(process.execPath, [entry], { env: { DATA_DIR: data, PORT: String(address.port) } });
  const exit = once(child, "exit");
  try {
    await once(child.stdout, "data", { signal: AbortSignal.timeout(3000) });
    const get = async (path: string) => (await fetch(`http://127.0.0.1:${address.port}/v1/repos/${repo}/${path}`, {
      headers: { Authorization: "Bearer " + token, "Staple-Device": "a", "Staple-Protocol": "5" },
    })).json();
    expect(await get("ops?cursor=" + cursor)).toMatchObject({ code: "epoch_changed" });
    const snapshot = await get("snapshot") as { tailCursor: string };
    expect(snapshot).toMatchObject({ cutoffSeq: 1, entities: [{ entityId: "issue-1" }] });
    expect(await get("ops?cursor=" + snapshot.tailCursor)).toMatchObject({ hasMore: false, ops: [] });
  } finally {
    child.kill("SIGKILL");
    await exit;
  }
});

it("creates a missing data directory but refuses unrelated files on an uninitialized disk", () => {
  command([...create, "workspace"]);
  const out = join(dir, "saved");
  command(["backup", out]);
  data = join(dir, "replacement");
  expect(command(["restore", out]).stderr).toMatch(/no safety copy/i);
  expect(command(["repo", "ls"]).stdout).toContain(repo);
  data = join(dir, "wrong");
  mkdirSync(data);
  writeFileSync(join(data, "notes"), "keep");
  command(["restore", out], /empty.*DATA_DIR/i);
  expect(existsSync(join(data, "sync.db"))).toBe(false);
  expect(readFileSync(join(data, "notes"), "utf8")).toBe("keep");
});

it("rejects mistyped switches before an operator command creates anything", () => {
  for (const name of ["TRUST_PROXY", "READ_ONLY"]) {
    command([...create, "hub"], new RegExp(name + ".*true.*false"), { [name]: "typo" });
    expect(existsSync(data)).toBe(false);
  }
});

it("never upgrades a running older server from a live command", () => {
  command([...create, "workspace"]);
  const db = new NodeSqlite(join(data, "sync.db"));
  try {
    db.raw.exec("DROP TABLE device_runtime; DROP TABLE fleet_policy; DROP INDEX IF EXISTS fold_versions_attachment; DROP INDEX IF EXISTS ops_attachment_create; DROP INDEX IF EXISTS ops_epoch_seq; DROP INDEX IF EXISTS join_requests_expires; DROP TABLE fold_current; DROP TABLE fold_current_head; DELETE FROM d1_migrations WHERE id >= 11");
    const release = acquireLock(data);
    try {
      for (const args of [["repo", "ls"], ["backup", join(dir, "out")], rotate,
        ["repo", "create", "--repo-id", randomUUID(), "--vocabulary", "hub"]]) {
        command(args, /migration.*running server/i);
        expect(db.raw.prepare("SELECT count(*) n FROM d1_migrations").get()?.n).toBe(10);
      }
    } finally {
      release();
    }
    command(["repo", "ls"]);
    expect(db.raw.prepare("SELECT count(*) n FROM fleet_policy").get()?.n).toBe(0);
  } finally {
    db.close();
  }
});

it("keeps the operator lock throughout a live backup but releases the server lock after migration", async () => {
  command([...create, "workspace"]);
  const out = join(dir, "saved");
  command(["backup", out]);
  const hook = join(dir, "pause.cjs");
  const ready = join(dir, "ready");
  writeFileSync(hook, `
    const fs = require("node:fs");
    fs.renameSync = () => {
      fs.writeFileSync(process.env.READY, "");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);
    };
    require("node:module").syncBuiltinESMExports();
  `);
  const child = spawn(process.execPath, ["-r", hook, entry, "backup", join(dir, "second")], {
    env: { DATA_DIR: data, READY: ready },
  });
  const exit = once(child, "exit");
  try {
    await expect.poll(() => existsSync(ready)).toBe(true);
    acquireLock(data)();
    command(["restore", out], /operator command/i);
  } finally {
    child.kill("SIGKILL");
    await exit;
  }
  command(["restore", out]);
});

it("drops saved leases, keeps the higher fence and abandons a staged cloud restore", () => {
  command([...create, "workspace"]);
  const out = join(dir, "saved");
  const db = new NodeSqlite(join(data, "sync.db"));
  try {
    db.raw.prepare("INSERT INTO leases VALUES (?, 'work', 11, 'owner', 'device', 1, 1, ?)").run(repo, Date.now() + 60_000);
    db.raw.exec("UPDATE repos SET last_fencing_token=11");
    db.raw.prepare(`INSERT INTO restores(repo_id, restore_id, from_backup_id, pre_restore_backup_id,
      from_epoch, to_epoch, guard_seq, entity_count, staged_count, status, device_id, began_at)
      VALUES (?, 'partial', 'from', 'undo', 1, 2, 0, 2, 1, 'staging', 'device', 1)`).run(repo);
    command(["backup", out]);
    db.raw.exec("UPDATE repos SET last_fencing_token=19");
  } finally {
    db.close();
  }
  command(["restore", out]);
  const restored = new NodeSqlite(join(data, "sync.db"));
  try {
    expect(restored.raw.prepare("SELECT * FROM leases").all()).toEqual([]);
    expect(restored.raw.prepare("SELECT last_fencing_token FROM repos").get()?.last_fencing_token).toBe(19);
    expect(restored.raw.prepare("SELECT status FROM restores WHERE restore_id='partial'").get()?.status).toBe("abandoned");
  } finally {
    restored.close();
  }
});

it("leaves lost+found untouched on a replacement disk", () => {
  command([...create, "workspace"]);
  const out = join(dir, "saved");
  command(["backup", out]);
  data = join(dir, "replacement");
  mkdirSync(join(data, "lost+found"), { recursive: true });
  const recovered = join(data, "lost+found", "recovered");
  writeFileSync(recovered, "keep");
  command(["restore", out]);
  expect(readFileSync(recovered, "utf8")).toBe("keep");
});
