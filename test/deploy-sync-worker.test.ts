import { existsSync, readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { deployPolicy, deployWorker, renderConfig, verifyWorker } from "../scripts/deploy-sync-worker.js";
import { ORPHAN_END_REASONS } from "../src/core/cloud/attempt-ends.js";
import { CLIENT_PROTOCOL } from "../src/core/cloud/protocol.js";

const secrets = {
  CLOUDFLARE_API_TOKEN: "fixture", CLOUDFLARE_ACCOUNT_ID: "account",
  STAPLE_SYNC_D1_DATABASE_ID: "12345678-1234-1234-1234-123456789abc",
};
const template = readFileSync("worker/wrangler.toml", "utf8");
const live = { protocol: { min: 1, max: CLIENT_PROTOCOL }, members: true, fleet: true, orphanEndReasons: [...ORPHAN_END_REASONS] };
const url = "https://sync.example";

it.each(Object.keys(secrets))("requires %s only for mandatory deployments", key => {
  const missing = { ...secrets, [key]: " " };
  expect(deployPolicy(missing)).toBe("skip");
  expect(() => deployPolicy({ ...missing, DEPLOY_SYNC_WORKER: "true" })).toThrow(key);
  expect(deployPolicy(secrets)).toBe("deploy");
  expect(deployPolicy({ ...secrets, DEPLOY_SYNC_WORKER: "true" })).toBe("deploy");
});

it("renders the release bindings without renaming the limiter or embedding credentials", () => {
  const { config } = renderConfig(template, { ...secrets, STAPLE_SYNC_WORKER_NAME: "custom",
    STAPLE_SYNC_D1_DATABASE_NAME: "custom-db", STAPLE_SYNC_R2_BUCKET: "custom-bucket", STAPLE_SYNC_PLAN: "paid" });
  for (const field of ['name = "custom"', 'database_name = "custom-db"', 'bucket_name = "custom-bucket"',
    'PLAN = "paid"', 'name = "SYNC_LIMITER"', secrets.STAPLE_SYNC_D1_DATABASE_ID]) expect(config).toContain(field);
  expect(config).not.toContain(secrets.CLOUDFLARE_API_TOKEN);
  expect(config).not.toContain("00000000-0000-0000-0000-000000000000");
  for (const key of ["name", "database_name", "database_id", "PLAN", "bucket_name", "main", "migrations_dir"]) {
    expect(() => renderConfig(template.replace(key + " =", "absent ="), secrets)).toThrow(key);
  }
  expect(() => renderConfig(template, { ...secrets, STAPLE_SYNC_D1_DATABASE_ID: "00000000-0000-0000-0000-000000000000" })).toThrow();
});

it.each([
  { protocol: { min: 2, max: CLIENT_PROTOCOL } }, { protocol: { min: 1, max: CLIENT_PROTOCOL - 1 } },
  { members: false }, { fleet: undefined }, { orphanEndReasons: live.orphanEndReasons.slice(1) },
])("refuses an incompatible deployment %j", async overrides => {
  await expect(verifyWorker(url, CLIENT_PROTOCOL, async () => Response.json({ ...live, ...overrides }), 1)).rejects.toThrow();
});

it("retries transport, HTTP, malformed JSON and stale isolates without credentials or a protocol header", async () => {
  const probe = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json(live, { status: 503 })).mockResolvedValueOnce(new Response("not JSON"))
    .mockResolvedValueOnce(Response.json({ ...live, members: false })).mockResolvedValueOnce(Response.json(live));
  await verifyWorker(url, CLIENT_PROTOCOL, probe, 5, 0);
  expect(probe).toHaveBeenCalledTimes(5);
  for (const [input, init] of probe.mock.calls) {
    expect(String(input)).toBe(url + "/v1/capabilities");
    expect([...new Headers(init?.headers).keys()]).toEqual([]);
  }
});

it.each([true, false])("migrates, deploys, verifies and removes the config (custom origin %s)", async custom => {
  let path = "";
  const steps: string[] = [];
  await deployWorker({ ...secrets, RELEASE_CHANNEL: "nightly", RELEASE_VERSION: "1.2.3-nightly.20261224.0",
    RELEASE_COMMIT: "123456789", STAPLE_SYNC_URL: custom ? url + "/" : "" }, args => {
    path = args[args.indexOf("-c") + 1]!;
    expect(readFileSync(path, "utf8")).toContain('name = "staple-tracker-sync"');
    steps.push(args.join(" ").replace(path, "<config>"));
  }, async (input, init) => {
    steps.push(String(input));
    if (String(input).endsWith("/subdomain")) {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture");
      return Response.json({ result: { subdomain: "example" } });
    }
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
    return Response.json(live);
  });
  expect(existsSync(path)).toBe(false);
  expect(steps).toEqual(["d1 migrations apply staple-sync-dev --remote -c <config>",
    "deploy -c <config> --message nightly 1.2.3-nightly.20261224.0 1234567",
    ...(custom ? [] : ["https://api.cloudflare.com/client/v4/accounts/account/workers/subdomain"]),
    (custom ? url : "https://staple-tracker-sync.example.workers.dev") + "/v1/capabilities"]);
});

it("stops on a migration error and removes even a failed deployment's config", async () => {
  let path = "";
  const run = vi.fn((args: string[]) => {
    path = args[args.indexOf("-c") + 1]!;
    throw new Error("migration failed");
  });
  const request = vi.fn<typeof fetch>();
  await expect(deployWorker(secrets, run, request)).rejects.toThrow("migration failed");
  expect(run).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
  expect(existsSync(path)).toBe(false);
});
