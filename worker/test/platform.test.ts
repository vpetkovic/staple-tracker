import { env } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import type { Env } from "../src/env.js";
import worker from "../src/index.js";
import * as limits from "../src/limits.js";
import { serve } from "../src/service.js";
import { ORIGIN, REPO, call, coreEnv, expectError, seedRepo } from "./helpers.js";

it("gives selfhost every paid limit, including the fold budget, and leaves unknown plans free", async () => {
  const profile = (PLAN: string) => {
    const config = { ...coreEnv, PLAN };
    const plan = limits.planOf(config);
    // Cover every exported function. A new one must be exercised here too.
    const result = {
      planOf: plan,
      capabilities: limits.capabilities(config),
      maxBodyBytes: limits.maxBodyBytes(plan),
      maxBatchSize: limits.maxBatchSize(plan),
      foldStepsPerRequest: limits.foldStepsPerRequest(plan),
      foldBudgetOps: limits.foldBudgetOps(plan),
      requestFoldBudget: limits.requestFoldBudget(plan),
      requestWork: limits.requestWork(plan),
      pullFoldOps: limits.pullFoldOps(plan),
      remainingFoldBudget: limits.remainingFoldBudget(plan, 1000),
      restoreStageEntities: limits.restoreStageEntities(plan),
    };
    const functions = Object.keys(limits).filter((key) => typeof limits[key as keyof typeof limits] === "function");
    expect(Object.keys(result).sort()).toEqual(functions.sort());
    return result;
  };
  expect(profile("selfhost")).toEqual(profile("paid"));
  expect(profile("unknown")).toEqual(profile("free"));
  const response = await worker.fetch(new Request(ORIGIN + "/v1/capabilities"), { ...env, PLAN: "selfhost" });
  expect(await response.json()).toEqual(profile("paid").capabilities);
});

it("refuses an enrollment digest of the wrong length without throwing", async () => {
  await seedRepo();
  await env.DB.prepare("UPDATE repos SET enroll_sha256 = x'1234'").run();
  const response = await call(`/v1/repos/${REPO}/connect`, {
    method: "POST", body: { deviceId: "new" }, token: "enroll_" + REPO,
  });
  await expectError(response, "forbidden", 403);
});

it("never infers TLS from the URL in the core, even on loopback", async () => {
  const request = new Request("https://localhost/v1/capabilities");
  await expectError(await serve(request, coreEnv), "forbidden", 403);
  const secure = { ...coreEnv, CONTEXT: { secureTransport: true, clientIp: null } };
  expect((await serve(new Request("http://sync.test/v1/capabilities"), secure)).status).toBe(200);
});

it("keys the join limiter on the platform address, using CF-Connecting-IP only at the Worker entry", async () => {
  const limit = vi.fn().mockResolvedValue({ success: false });
  const request = () => new Request(ORIGIN + `/v1/repos/${REPO}/join-requests/test`, {
    headers: { "CF-Connecting-IP": "192.0.2.2" },
  });
  const config: Env = { ...coreEnv, SYNC_LIMITER: { limit }, ALLOW_INSECURE: "1" };
  await expectError(await serve(request(), config), "rate_limited", 429);
  await expectError(await serve(request(), {
    ...config, CONTEXT: { secureTransport: true, clientIp: "192.0.2.1" },
  }), "rate_limited", 429);
  await expectError(await worker.fetch(request(), { ...env, SYNC_LIMITER: { limit } }), "rate_limited", 429);
  expect(limit.mock.calls).toEqual([[{ key: "join:unknown" }], [{ key: "join:192.0.2.1" }], [{ key: "join:192.0.2.2" }]]);
});
