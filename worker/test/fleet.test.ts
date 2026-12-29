/**
 * A hub's computers and their one update policy, through the real router: what a computer may
 * say about itself, who is listed, and that two computers saving the policy at once cannot
 * overwrite each other.
 */
import { env as bindings } from "cloudflare:test";
import { coreEnv as env } from "./helpers.js";
import { beforeEach, describe, expect, it } from "vitest";
import { authenticate } from "../src/auth.js";
import type { SyncError } from "../src/errors.js";
import { putFleetPolicy, reportRuntime, withdrawRuntime } from "../src/fleet.js";
import worker from "../src/index.js";
import { ORIGIN, OTHER_REPO, REPO, call, expectError, jsonOf, seedRepo } from "./helpers.js";

/** A device per test, so the rate limiter's counter never carries over from another one. */
let tests = 0;
let device = "";
let token = "";

beforeEach(async () => {
  tests += 1;
  device = `fleet-${tests}`;
  token = await seedRepo(REPO, device);
  await setVocabulary(REPO, "hub");
});

async function setVocabulary(repoId: string, vocabulary: "hub" | "workspace" | null): Promise<void> {
  await env.DB.prepare(`UPDATE repos SET vocabulary = ?2 WHERE repo_id = ?1`).bind(repoId, vocabulary).run();
}

const REPORT = {
  version: "0.5.0-nightly.20261223.0",
  commit: "0123456789abcdef0123456789abcdef01234567",
  channel: "nightly",
  installMode: "managed",
  workspaceSchema: 31,
  hubSchema: 8,
  platformFamily: "linux",
  nodeMajor: 24,
  updateState: "available",
  targetVersion: "0.5.0",
  errorCode: "registry_unreachable",
  schemaAheadWorkspaces: [{ slug: "exercises-api", count: 12 }, { slug: "notes" }],
  following: true,
};

const POLICY = {
  mode: "auto",
  channel: "stable",
  target: "latest",
  installWindow: { start: "22:00", end: "06:30" },
  priorityDeviceId: null,
  triggerNonce: 0,
};

const FLEET = `/v1/repos/${REPO}/fleet`;

function report(body: unknown, as = { token, device }): Promise<Response> {
  return call(`${FLEET}/devices/self`, { method: "PUT", body, ...as });
}

function withdraw(as = { token, device }): Promise<Response> {
  return call(`${FLEET}/devices/self`, { method: "DELETE", ...as });
}

function savePolicy(body: unknown, ifMatch: string | null, as = { token, device }): Promise<Response> {
  return call(`${FLEET}/policy`, {
    method: "PUT",
    body,
    headers: ifMatch === null ? {} : { "If-Match": ifMatch },
    ...as,
  });
}

async function fleet(): Promise<any> {
  const response = await call(FLEET, { token, device });
  expect(response.status).toBe(200);
  return jsonOf(response);
}

async function rows(table: "device_runtime" | "fleet_policy"): Promise<number> {
  return (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
}

function without(body: Record<string, unknown>, field: string): Record<string, unknown> {
  const { [field]: _, ...rest } = body;
  return rest;
}

describe("who may use the fleet routes", () => {
  const routes: Array<[string, () => Promise<Response>]> = [
    ["GET /fleet", () => call(FLEET, { token, device })],
    ["PUT /fleet/devices/self", () => report(REPORT)],
    ["DELETE /fleet/devices/self", () => withdraw()],
    ["PUT /fleet/policy", () => savePolicy(POLICY, '"0"')],
  ];

  it.each(routes)("%s refuses a repository that holds a workspace", async (_, send) => {
    await setVocabulary(REPO, "workspace");
    const body = await expectError(await send(), "conflict", 409);
    expect(body).toMatchObject({ retryable: false, repositoryVocabulary: "workspace", requestVocabulary: "hub" });
    expect([await rows("device_runtime"), await rows("fleet_policy")]).toEqual([0, 0]);
  });

  it.each(routes)("%s refuses a repository nothing has claimed as a hub", async (_, send) => {
    await setVocabulary(REPO, null);
    expect(await expectError(await send(), "conflict", 409)).toEqual({
      code: "conflict",
      message: "this repository is not configured as a hub repository (vocabulary must be 'hub').",
      retryable: false,
      requestVocabulary: "hub",
    });
    expect([await rows("device_runtime"), await rows("fleet_policy")]).toEqual([0, 0]);
  });

  it("needs the credential of an active device of this hub", async () => {
    await expectError(await call(FLEET, { device }), "auth", 401);

    const elsewhere = await seedRepo(OTHER_REPO, device);
    await setVocabulary(OTHER_REPO, "hub");
    await expectError(await report(REPORT, { token: elsewhere, device }), "forbidden", 403);
    await expectError(await report(REPORT, { token, device: "somebody-else" }), "forbidden", 403);

    await env.DB.prepare(`UPDATE devices SET revoked_at = 1 WHERE repo_id = ?1`).bind(REPO).run();
    await expectError(await report(REPORT), "revoked", 403);
    expect(await rows("device_runtime")).toBe(0);
  });

  it("has no route for another device's report, nor any other method", async () => {
    await expectError(
      await call(`${FLEET}/devices/other`, { method: "PUT", token, device, body: REPORT }),
      "not_found",
      404,
    );
    await expectError(await call(`${FLEET}/policy`, { method: "DELETE", token, device }), "not_found", 404);
  });
});

describe("PUT /fleet/devices/self", () => {
  it("stores the report under the credential's device, stamped with the server's time", async () => {
    const before = Date.now();
    const response = await report(REPORT);
    expect(response.status).toBe(200);
    const body = await jsonOf(response);

    expect(body).toEqual({ deviceId: device, runtime: { ...REPORT, reportedAt: expect.any(String) } });
    const at = Date.parse(body.runtime.reportedAt);
    expect(new Date(at).toISOString()).toBe(body.runtime.reportedAt);
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());

    expect((await fleet()).devices).toMatchObject([{ deviceId: device, runtime: body.runtime }]);
  });

  it("replaces the previous report whole", async () => {
    await report(REPORT);
    await env.DB.prepare(`UPDATE device_runtime SET reported_at = '2020-01-01T00:00:00.000Z'`).run();

    const next = {
      version: "0.5.0",
      channel: "stable",
      installMode: "managed",
      workspaceSchema: 32,
      hubSchema: 9,
      platformFamily: "linux",
      nodeMajor: 26,
      updateState: "current",
      following: false,
    };
    expect((await report(next)).status).toBe(200);

    expect(await rows("device_runtime")).toBe(1);
    const { runtime } = (await fleet()).devices[0];
    expect(runtime).toEqual({
      ...next,
      // Left out this time, so cleared rather than kept from the last report.
      commit: null,
      targetVersion: null,
      errorCode: null,
      schemaAheadWorkspaces: null,
      reportedAt: expect.any(String),
    });
    expect(runtime.reportedAt > "2020-01-01T00:00:00.000Z").toBe(true);
  });

  it("accepts every update state the contract names", async () => {
    for (const updateState of [
      "current", "available", "downloading", "preparing", "ready", "waiting", "updating", "updated",
      "failed", "rolled_back", "blocked", "newer_than_target", "check_failed", "off", "unmanaged",
    ]) {
      expect({ updateState, status: (await report({ ...REPORT, updateState })).status }).toEqual({ updateState, status: 200 });
    }
  });

  const path = "/home/someone/projects/secret";
  const bad: Array<[string, Record<string, unknown>]> = [
    ["a version that is a path", { ...REPORT, version: path }],
    ["a version with a v", { ...REPORT, version: "v1.2.3" }],
    ["an oversized version", { ...REPORT, version: `1.2.3-${"a".repeat(64)}` }],
    ["a short commit", { ...REPORT, commit: "0123456" }],
    ["a commit that is a path", { ...REPORT, commit: path }],
    ["an unknown channel", { ...REPORT, channel: "beta" }],
    ["an unknown install mode", { ...REPORT, installMode: "docker" }],
    ["an unknown platform", { ...REPORT, platformFamily: "Darwin 25.1 someone-macbook" }],
    ["an unknown update state", { ...REPORT, updateState: "skipped" }],
    ["a schema that is not a number", { ...REPORT, workspaceSchema: "31" }],
    ["a negative schema", { ...REPORT, hubSchema: -1 }],
    ["a fractional Node major", { ...REPORT, nodeMajor: 24.1 }],
    ["a target version that is a URL", { ...REPORT, targetVersion: "https://example.test/x.tgz" }],
    ["a target version of latest", { ...REPORT, targetVersion: "latest" }],
    ["an error code that is a message", { ...REPORT, errorCode: `ENOENT: no such file, open '${path}'` }],
    ["an oversized error code", { ...REPORT, errorCode: "e".repeat(65) }],
    ["following as a number", { ...REPORT, following: 1 }],
    ["schema-ahead workspaces that are not an array", { ...REPORT, schemaAheadWorkspaces: "notes" }],
    ["a schema-ahead workspace named by path", { ...REPORT, schemaAheadWorkspaces: [{ slug: path }] }],
    ["an oversized workspace slug", { ...REPORT, schemaAheadWorkspaces: [{ slug: "a".repeat(65) }] }],
    ["a negative count", { ...REPORT, schemaAheadWorkspaces: [{ slug: "notes", count: -1 }] }],
    ["an extra field on a workspace", { ...REPORT, schemaAheadWorkspaces: [{ slug: "notes", path }] }],
    ["too many workspaces", { ...REPORT, schemaAheadWorkspaces: Array.from({ length: 51 }, (_, n) => ({ slug: `w-${n}` })) }],
    ["a hostname field", { ...REPORT, hostname: "someone-macbook" }],
    ["a device id in the body", { ...REPORT, deviceId: "somebody-else" }],
    ["a time of its own", { ...REPORT, reportedAt: "2020-01-01T00:00:00.000Z" }],
    ...["version", "channel", "installMode", "workspaceSchema", "hubSchema", "platformFamily", "nodeMajor", "updateState", "following"].map(
      (field): [string, Record<string, unknown>] => [`a report without ${field}`, without(REPORT, field)],
    ),
  ];

  it.each(bad)("refuses %s, and never repeats what was sent", async (_, body) => {
    const refusal = await expectError(await report(body), "validation", 400);
    expect(String(refusal.message)).not.toContain("someone");
    expect(await rows("device_runtime")).toBe(0);
  });

  it("refuses a large body before reading it", async () => {
    await expectError(await report({ ...REPORT, errorCode: "e".repeat(20_000) }), "payload_too_large", 413);
  });

  it("writes nothing when the device was revoked after it authenticated", async () => {
    const request = direct("PUT", "/devices/self", REPORT);
    const session = await authenticate(request, env);
    await env.DB.prepare(`UPDATE devices SET revoked_at = 1 WHERE repo_id = ?1`).bind(REPO).run();

    await expect(reportRuntime(request, env, session, 1, Date.now())).rejects.toMatchObject({ code: "revoked" });
    expect(await rows("device_runtime")).toBe(0);
  });
});

describe("DELETE /fleet/devices/self", () => {
  it("clears this computer's report and no other's, and is the same success when there is none", async () => {
    const other = { device: `${device}-b`, token: await seedRepo(REPO, `${device}-b`) };
    await report(REPORT);
    await report(REPORT, other);

    for (const _ of ["reported", "already withdrawn"]) {
      const response = await withdraw();
      expect(response.status).toBe(200);
      expect(await jsonOf(response)).toEqual({ deviceId: device, deleted: true });
    }

    const { devices } = await fleet();
    const byId = Object.fromEntries(devices.map((d: any) => [d.deviceId, d.runtime]));
    expect(byId).toEqual({ [device]: null, [other.device]: { ...REPORT, reportedAt: expect.any(String) } });
  });

  it("changes nothing when the device was revoked after it authenticated", async () => {
    await report(REPORT);
    const session = await authenticate(direct("DELETE", "/devices/self"), env);
    await env.DB.prepare(`UPDATE devices SET revoked_at = 1 WHERE repo_id = ?1`).bind(REPO).run();

    await expect(withdrawRuntime(env, session, 1, Date.now())).rejects.toMatchObject({ code: "revoked" });
    expect(await rows("device_runtime")).toBe(1);
  });
});

describe("revoking a device", () => {
  it("deletes its report, so the same device connecting again starts with none", async () => {
    const other = { device: `${device}-b`, token: await seedRepo(REPO, `${device}-b`) };
    await report(REPORT);
    await report(REPORT, other);

    const revoked = await call(`/v1/repos/${REPO}/devices/${other.device}`, { method: "DELETE", token, device });
    expect(revoked.status).toBe(200);
    // Only the revoked one's.
    expect(await rows("device_runtime")).toBe(1);

    const again = await call(`/v1/repos/${REPO}/connect`, {
      method: "POST",
      token: `enroll_${REPO}`,
      body: { deviceId: other.device },
      device: null,
    });
    expect(again.status).toBe(200);
    const { devices } = await fleet();
    expect(devices.find((d: any) => d.deviceId === other.device)).toMatchObject({ runtime: null });
    expect(devices.find((d: any) => d.deviceId === device).runtime).toMatchObject({ version: REPORT.version });
  });
});

describe("GET /fleet", () => {
  it("lists active computers, reporting or not, and never a revoked one", async () => {
    const old = await seedRepo(REPO, `${device}-old`);
    const gone = { device: `${device}-gone`, token: await seedRepo(REPO, `${device}-gone`) };
    await env.DB.prepare(`UPDATE devices SET created_at = 1 WHERE device_id = ?1`).bind(device).run();
    await env.DB.prepare(`UPDATE devices SET created_at = 2, label = NULL WHERE device_id = ?1`).bind(`${device}-old`).run();
    await report(REPORT);
    expect((await report(REPORT, gone)).status).toBe(200);
    expect((await call(`/v1/repos/${REPO}/devices/${gone.device}`, { method: "DELETE", token, device })).status).toBe(200);
    // Another hub's computers are not this one's.
    await seedRepo(OTHER_REPO, "another-hubs");

    const body = await fleet();
    expect(body).toEqual({
      policy: null,
      devices: [
        {
          deviceId: device,
          label: "test",
          lastSeenAt: expect.any(Number),
          runtime: { ...REPORT, reportedAt: expect.any(String) },
        },
        { deviceId: `${device}-old`, label: null, lastSeenAt: expect.any(Number), runtime: null },
      ],
    });
    expect(JSON.stringify(body)).not.toContain(old);
  });
});

describe("PUT /fleet/policy", () => {
  it('creates the first policy under If-Match "0", and hands it back with its ETag', async () => {
    const response = await savePolicy({ ...POLICY, priorityDeviceId: device }, '"0"');
    expect(response.status).toBe(200);
    expect(response.headers.get("ETag")).toBe('"1"');

    const { policy } = await jsonOf(response);
    expect(policy).toEqual({
      ...POLICY,
      priorityDeviceId: device,
      revision: 1,
      updatedAt: expect.any(String),
      updatedByDeviceId: device,
    });
    expect(new Date(policy.updatedAt).toISOString()).toBe(policy.updatedAt);
    expect((await fleet()).policy).toEqual(policy);
  });

  it("replaces the policy whole under the current revision, and keeps the trigger it was not given", async () => {
    await savePolicy({ ...POLICY, priorityDeviceId: device, triggerNonce: 7 }, '"0"');

    const response = await savePolicy({ mode: "notify", channel: "nightly", target: "0.5.0-nightly.20261223.0" }, '"1"');
    expect(response.status).toBe(200);
    expect(response.headers.get("ETag")).toBe('"2"');
    expect((await jsonOf(response)).policy).toMatchObject({
      revision: 2,
      mode: "notify",
      channel: "nightly",
      target: "0.5.0-nightly.20261223.0",
      installWindow: null,
      priorityDeviceId: null,
      triggerNonce: 7,
    });

    // A bare number and a weakened tag name the same revision.
    expect((await jsonOf(await savePolicy({ ...POLICY, triggerNonce: 8 }, "2"))).policy).toMatchObject({ revision: 3, triggerNonce: 8 });
    expect((await jsonOf(await savePolicy(POLICY, 'W/"3"'))).policy).toMatchObject({ revision: 4, triggerNonce: 0 });
  });

  it("refuses a missing, unreadable or stale If-Match, and says what the revision is", async () => {
    for (const ifMatch of [null, "*", '"abc"', '"1"']) {
      expect(await expectError(await savePolicy(POLICY, ifMatch), "conflict", 409)).toMatchObject({ currentRevision: 0 });
    }
    expect(await rows("fleet_policy")).toBe(0);

    await savePolicy(POLICY, '"0"');
    await savePolicy(POLICY, '"1"');
    for (const ifMatch of [null, '"0"', '"1"', '"3"']) {
      const refused = await savePolicy({ ...POLICY, mode: "off" }, ifMatch);
      expect(await expectError(refused, "conflict", 409)).toMatchObject({ currentRevision: 2, retryable: false });
    }
    expect((await fleet()).policy).toMatchObject({ revision: 2, mode: "auto" });
  });

  it("lets exactly one of two computers saving at once win", async () => {
    const other = { device: `${device}-b`, token: await seedRepo(REPO, `${device}-b`) };
    for (const ifMatch of ['"0"', '"1"']) {
      const statuses = (await Promise.all([savePolicy(POLICY, ifMatch), savePolicy(POLICY, ifMatch, other)])).map((r) => r.status);
      expect(statuses.sort()).toEqual([200, 409]);
    }
    expect((await fleet()).policy.revision).toBe(2);
  });

  const bad: Array<[string, Record<string, unknown>]> = [
    ["an unknown mode", { ...POLICY, mode: "force" }],
    ["the dev channel", { ...POLICY, channel: "dev" }],
    ["a target range", { ...POLICY, target: "^1.2.3" }],
    ["a partial target", { ...POLICY, target: "1.2" }],
    ["a target that is a dist-tag", { ...POLICY, target: "nightly" }],
    ["a target that is a URL", { ...POLICY, target: "https://example.test/x.tgz" }],
    ["an oversized target", { ...POLICY, target: `1.2.3+${"a".repeat(64)}` }],
    ["a window of one end", { ...POLICY, installWindow: { start: "22:00" } }],
    ["a window past midnight", { ...POLICY, installWindow: { start: "24:00", end: "06:00" } }],
    ["a window without leading zeros", { ...POLICY, installWindow: { start: "9:00", end: "10:00" } }],
    ["a window with seconds", { ...POLICY, installWindow: { start: "09:00:00", end: "10:00" } }],
    ["a window as text", { ...POLICY, installWindow: "22:00-06:00" }],
    ["a window with a time zone", { ...POLICY, installWindow: { start: "22:00", end: "06:00", zone: "UTC" } }],
    ["a priority device that is not connected", { ...POLICY, priorityDeviceId: "nobody" }],
    ["an empty priority device", { ...POLICY, priorityDeviceId: "" }],
    ["a trigger that is not a whole number", { ...POLICY, triggerNonce: 1.5 }],
    ["a revision in the body", { ...POLICY, revision: 9 }],
    ["a policy without a mode", without(POLICY, "mode")],
    ["a policy without a channel", without(POLICY, "channel")],
    ["a policy without a target", without(POLICY, "target")],
  ];

  it.each(bad)("refuses %s", async (_, body) => {
    await expectError(await savePolicy(body, '"0"'), "validation", 400);
    expect(await rows("fleet_policy")).toBe(0);
  });

  it("refuses a revoked computer as the one to update first", async () => {
    await seedRepo(REPO, `${device}-gone`);
    await env.DB.prepare(`UPDATE devices SET revoked_at = 1 WHERE device_id = ?1`).bind(`${device}-gone`).run();
    await expectError(await savePolicy({ ...POLICY, priorityDeviceId: `${device}-gone` }, '"0"'), "validation", 400);
  });

  it("writes nothing when the device was revoked after it authenticated", async () => {
    const request = direct("PUT", "/policy", POLICY, { "If-Match": '"0"' });
    const session = await authenticate(request, env);
    await env.DB.prepare(`UPDATE devices SET revoked_at = 1 WHERE repo_id = ?1`).bind(REPO).run();

    await expect(putFleetPolicy(request, env, session, 1, Date.now())).rejects.toMatchObject({
      code: "revoked",
    } satisfies Partial<SyncError>);
    expect(await rows("fleet_policy")).toBe(0);
  });
});

describe("what a fleet route costs", () => {
  it("issues a fixed, small number of statements, however many computers there are", async () => {
    for (let n = 0; n < 30; n += 1) await seedRepo(REPO, `${device}-${n}`);

    expect(await statements(direct("PUT", "/devices/self", REPORT))).toEqual({ status: 200, statements: 2 });
    expect(await statements(direct("PUT", "/policy", POLICY, { "If-Match": '"0"' }))).toEqual({ status: 200, statements: 3 });
    expect(await statements(direct("PUT", "/policy", POLICY, { "If-Match": '"0"' }))).toEqual({ status: 409, statements: 3 });
    expect(await statements(direct("DELETE", "/devices/self"))).toEqual({ status: 200, statements: 3 });
    expect(await statements(direct("GET", ""))).toEqual({ status: 200, statements: 3 });
  });
});

describe("purge", () => {
  it("takes the hub's reports and policy with it, and no other hub's", async () => {
    const other = { token: await seedRepo(OTHER_REPO, device), device };
    await setVocabulary(OTHER_REPO, "hub");
    await report(REPORT);
    await savePolicy(POLICY, '"0"');
    await call(`/v1/repos/${OTHER_REPO}/fleet/devices/self`, { method: "PUT", body: REPORT, ...other });
    await call(`/v1/repos/${OTHER_REPO}/fleet/policy`, { method: "PUT", body: POLICY, headers: { "If-Match": '"0"' }, ...other });
    expect([await rows("device_runtime"), await rows("fleet_policy")]).toEqual([2, 2]);

    expect((await call(`/v1/repos/${REPO}`, { method: "DELETE", token, device, body: { confirm: REPO } })).status).toBe(200);
    expect([await rows("device_runtime"), await rows("fleet_policy")]).toEqual([1, 1]);
  });
});

/** A request built here, for the tests that call past the router or hand it their own `env`. */
function direct(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Request {
  const text = body === undefined ? undefined : JSON.stringify(body);
  return new Request(`${ORIGIN}${FLEET}${path}`, {
    method,
    body: text,
    headers: {
      Authorization: `Bearer ${token}`,
      "Staple-Device": device,
      ...(text === undefined ? {} : { "Content-Length": String(new TextEncoder().encode(text).length) }),
      ...headers,
    },
  });
}

/** The statements one request issues, counted at the D1 binding. */
async function statements(request: Request): Promise<{ status: number; statements: number }> {
  let count = 0;
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, property) {
        if (property === "__inner") return target;
        if (property === "bind") return (...values: unknown[]) => wrap(target.bind(...values));
        const value = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          count += 1;
          return value.apply(target, args);
        };
      },
    });
  const db = new Proxy(env.DB, {
    get(target, property) {
      if (property === "prepare") return (sql: string) => wrap(target.prepare(sql));
      if (property === "batch") {
        return (batch: D1PreparedStatement[]) => {
          count += batch.length;
          return target.batch(batch.map((s) => (s as unknown as { __inner: D1PreparedStatement }).__inner));
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const response = await worker.fetch(request, { ...bindings, DB: db });
  return { status: response.status, statements: count };
}
