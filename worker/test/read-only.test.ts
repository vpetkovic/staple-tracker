import { env, worker } from "./harness.js";
import { expect, it } from "vitest";
import { blobKey } from "../src/blob-key.js";
import { scheduledCatchUp } from "../src/catch-up.js";
import { encodeCursor } from "../src/cursor.js";
import { advanceFold } from "../src/fold-store.js";
import { LAZY_FOLD_BEHIND } from "../src/limits.js";
import { DEVICE, ORIGIN, OTHER_REPO, REPO, call, coreEnv, expectError, hexDigest, jsonOf, seedRepo } from "./helpers.js";
import { generateLog, insertOps } from "./log-generator.js";

const root = `/v1/repos/${REPO}`;
const frozen = { ...env, READ_ONLY: " true " };
const hash = "a".repeat(64);

function request(path: string, token?: string, method = "GET"): Request {
  const headers = new Headers({ "Staple-Protocol": "5" });
  if (token) headers.set("Authorization", "Bearer " + token);
  return new Request(ORIGIN + path, { method, headers });
}

async function refused(response: Response) {
  const body = await expectError(response, "unavailable", 503);
  expect(body.retryable).toBe(true);
  expect(body.message).toMatch(/read-only.*operator/i);
}

/** Compare every byte, including BLOB columns, without dumping credentials on failure. */
async function tables() {
  // D1 forbids reading its private metadata table.
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name != '_cf_METADATA' ORDER BY name",
  )
    .all<{ name: string }>();
  const contents: Record<string, string> = {};
  for (const { name } of results) {
    const rows = await env.DB.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all();
    contents[name] = JSON.stringify(rows.results.map((row) => JSON.stringify(row)).sort());
  }
  expect(Object.keys(contents)).toEqual(expect.arrayContaining(["repos", "devices", "ops", "fold_versions", "fold_marks"]));
  return contents;
}

async function unchanged(before: Record<string, string>) {
  const after = await tables();
  expect(Object.keys(after)).toEqual(Object.keys(before));
  for (const table of Object.keys(before)) expect(after[table] === before[table], table).toBe(true);
}

it("refuses every mutating route before credentials, payloads or database access", async () => {
  const token = await seedRepo();
  const before = await tables();
  const routes = {
    POST: ["connect", "ops", "leases", "leases/id/renew", "backups", "backups/id/restore",
      "join-requests", "join-requests/code/approve", "join-requests/code/deny"],
    PUT: [`blobs/${hash}`, "backup", "fleet/policy", "fleet/devices/self"],
    DELETE: ["", "leases/id", "backups/id", "devices/id", "fleet/devices/self", "members/id"],
    PATCH: ["members/id"],
    OPTIONS: ["future-route"],
  };
  let accessed = false;
  const DB = new Proxy(env.DB, { get() { accessed = true; throw new Error("unexpected database access"); } });
  for (const [method, paths] of Object.entries(routes)) {
    for (const path of paths) {
      await refused(await worker.fetch(request(path ? root + "/" + path : root, token, method), { ...frozen, DB }));
    }
  }
  expect(accessed).toBe(false);
  await unchanged(before);
  const normal = await worker.fetch(request(root + "/connect", undefined, "POST"), { ...env, READ_ONLY: "0" });
  expect(normal.status).toBe(400);
});

it("keeps every GET route readable but never issues an approved join credential", async () => {
  await seedRepo();
  const owner = await call(root + "/connect", { method: "POST", token: "enroll_" + REPO, body: { deviceId: DEVICE } });
  expect(owner.status).toBe(200);
  const { token } = await jsonOf<{ token: string }>(owner);
  await env.DB.prepare("UPDATE repos SET backup_enabled = 1 WHERE repo_id = ?1").bind(REPO).run();
  const hub = await seedRepo(OTHER_REPO);
  await env.DB.prepare("UPDATE repos SET vocabulary = 'hub' WHERE repo_id = ?1").bind(OTHER_REPO).run();
  const file = new TextEncoder().encode("attachment");
  const sha = await hexDigest(file);
  await coreEnv.BLOBS.put(blobKey(REPO, sha), file, { size: file.length, sha256: sha });
  const secret = crypto.randomUUID();
  const join = await call(root + "/join-requests", {
    method: "POST", body: { deviceId: "new", requestSecretSha256: await hexDigest(new TextEncoder().encode(secret)) },
  });
  expect(join.status).toBe(200);
  const { requestId, code } = await jsonOf<{ requestId: string; code: string }>(join);
  const collect = () => worker.fetch(request(root + "/join-requests/" + requestId, secret), frozen);
  const pending = await tables();
  expect(await (await collect()).json()).toMatchObject({ status: "pending" });
  await unchanged(pending);
  const approval = await call(root + "/join-requests/" + code + "/approve", {
    method: "POST", token, body: { newMember: { name: "new" } },
  });
  expect(approval.status).toBe(200);
  const before = await tables();
  for (const path of ["/v1/capabilities", "/join/" + REPO, ...["ops", "snapshot", "devices", "members",
    "join-requests", "backups"].map((name) => root + "/" + name)]) {
    expect((await worker.fetch(request(path, token), frozen)).status, path).toBe(200);
  }
  expect((await worker.fetch(request("/join/" + REPO, undefined, "HEAD"), frozen)).status).toBe(200);
  const fleet = await worker.fetch(request(`/v1/repos/${OTHER_REPO}/fleet`, hub), frozen);
  expect(await fleet.json()).toMatchObject({ devices: [{ deviceId: DEVICE }] });
  const blob = await worker.fetch(request(root + "/blobs/" + sha, token), frozen);
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(file);
  await refused(await collect());
  await unchanged(before);
  const thawed = await call(root + "/join-requests/" + requestId, { token: secret });
  expect(await thawed.json()).toMatchObject({ status: "approved" });
});

it.each([0, LAZY_FOLD_BEHIND + 1])("serves a consistent snapshot and tail with %i unfolded operations", async (lag) => {
  const token = await seedRepo();
  const ops = generateLog({ seed: 7, count: 10 + lag, gapRate: 0 });
  await insertOps(env.DB, REPO, ops.slice(0, 10));
  const mark = await advanceFold(coreEnv, REPO, 1, 10, { budget: { remaining: 100 } });
  expect(mark.seq).toBe(10);
  const expected = await jsonOf<{ entities: unknown[] }>(await call(root + "/snapshot", { token, protocol: 5 }));
  if (lag) await insertOps(env.DB, REPO, ops.slice(10));
  const before = await tables();
  const get = (path: string) => worker.fetch(request(root + path, token), frozen);
  const first = await get("/snapshot?limit=1");
  const page = await jsonOf<{ cutoffSeq: number; nextCursor: string; tailCursor: string; entities: unknown[] }>(first);
  expect(page.cutoffSeq).toBe(mark.seq);
  expect(page.entities).toHaveLength(1);
  expect(page.nextCursor).toBeTruthy();
  const next = await jsonOf<{ entities: unknown[] }>(await get("/snapshot?cursor=" + page.nextCursor));
  expect(next).toMatchObject({ cutoffSeq: mark.seq, tailCursor: page.tailCursor, hasMore: false });
  expect([...page.entities, ...next.entities]).toEqual(expected.entities);
  const pull = await get("/ops?limit=1&cursor=" + page.tailCursor);
  const tail = await jsonOf<{ serverHighWatermark: number; ops: { seq: number }[]; hasMore: boolean }>(pull);
  expect(tail.serverHighWatermark).toBe(ops.at(-1)!.seq);
  expect(tail.ops.map((op) => op.seq)).toEqual(lag ? [11] : []);
  expect(tail.hasMore).toBe(lag > 1);
  await unchanged(before);
});

it("does not persist a partial fold for a snapshot cursor between marks", async () => {
  const token = await seedRepo();
  const ops = generateLog({ seed: 7, count: 6, gapRate: 0 });
  for (const op of ops) op.payload = JSON.stringify({ description: '"'.repeat(180_000) });
  await insertOps(env.DB, REPO, ops);
  const before = await tables();
  const cursor = encodeCursor({ v: 1, r: REPO, e: 1, c: 6, k: "" });
  await refused(await worker.fetch(request(root + "/snapshot?cursor=" + cursor, token), frozen));
  await unchanged(before);
});

it("leaves a backlog untouched until the scheduler is unfrozen", async () => {
  await seedRepo();
  await insertOps(env.DB, REPO, generateLog({ seed: 7, count: 10 }));
  const before = await tables();
  await scheduledCatchUp({ ...coreEnv, READ_ONLY: "on" });
  await unchanged(before);
  await scheduledCatchUp(coreEnv);
  expect((await tables()).fold_marks).not.toBe(before.fold_marks);
});

it("advertises the freeze only while it is active", async () => {
  const url = "/v1/capabilities";
  const normal = await worker.fetch(request(url), env);
  const paused = await worker.fetch(request(url), frozen);
  expect(await normal.json()).not.toHaveProperty("readOnly");
  expect(await paused.json()).toHaveProperty("readOnly", true);
  const typo = await worker.fetch(request(url), { ...env, READ_ONLY: "treu" });
  expect(await typo.json()).toHaveProperty("readOnly", true);
});

it("only allows writes when READ_ONLY is unset, empty or explicitly disabled", async () => {
  const connect = (READ_ONLY?: string | boolean | number) =>
    worker.fetch(request(root + "/connect", undefined, "POST"), { ...env, READ_ONLY });
  for (const value of [undefined, false, 0, "", "  ", " 0 ", "false", " FaLsE ", " No ", "OFF"]) {
    expect((await connect(value)).status, String(value)).toBe(400);
  }
  for (const value of [true, 1, 2, "1", "true", " YES ", "On", "typo"]) await refused(await connect(value));
});
