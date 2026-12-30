import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  DEFAULT_VERIFY_ATTEMPTS,
  DEFAULT_VERIFY_BACKOFF_MS,
  deployPolicy,
  deployWorker,
  parseAdvertisedCapabilities,
  parseSubdomainResponse,
  renderConfig,
  retryDelayMs,
  verifyWorker,
} from "../scripts/deploy-sync-worker.js";
import { ORPHAN_END_REASONS } from "../src/core/cloud/attempt-ends.js";
import { CLIENT_PROTOCOL, WORKER_FOLD_VERSION } from "../src/core/cloud/protocol.js";

const secrets = {
  CLOUDFLARE_API_TOKEN: "fixture", CLOUDFLARE_ACCOUNT_ID: "account",
  STAPLE_SYNC_D1_DATABASE_ID: "12345678-1234-1234-1234-123456789abc",
};
const template = readFileSync("worker/wrangler.toml", "utf8");
const commit = "1234567890abcdef".repeat(2) + "01234567";
const other = "a".repeat(40);
const live = { foldVersion: WORKER_FOLD_VERSION, protocol: { min: 1, max: CLIENT_PROTOCOL }, members: true, fleet: true, orphanEndReasons: [...ORPHAN_END_REASONS] };
const url = "https://sync.example";
const release = { ...secrets, RELEASE_COMMIT: commit, STAPLE_SYNC_URL: url };

function captureSummary() {
  const dir = mkdtempSync(join(tmpdir(), "release-test-"));
  const path = join(dir, "summary");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  onTestFinished(() => {
    log.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });
  return { path, log };
}

it("gates publication on deployment and keeps the two jobs' privileges separate", () => {
  const workflow = readFileSync(".github/workflows/release.yml", "utf8").replace(/^ *#.*$/gm, "");
  // Split the workflow at job boundaries so another checkout or permission cannot satisfy the guard.
  const jobs = new Map([...workflow.matchAll(/^  ([\w-]+):\n((?:(?:    .*)?\n)*)/gm)]
    .map(([, name, body]) => [name, body!] as const));
  const publish = jobs.get("publish")!;
  const deploy = jobs.get("deploy-worker")!;
  const needs = /^    needs: \[([^\]]+)\]/m.exec(publish)?.[1]?.split(/,\s*/);
  expect(needs).toContain("deploy-worker");
  const condition = /^    if: (.*(?:\n      .*)*)/m.exec(publish)?.[1];
  expect(condition).toContain("needs.deploy-worker.result == 'success'");
  expect(publish).not.toMatch(/CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID|STAPLE_SYNC_D1_DATABASE_ID/);
  expect(deploy).not.toMatch(/id-token:\s*write/);
  expect(workflow.split(/^jobs:/m)[0]).not.toMatch(/id-token:\s*write/);
  const checkout = /uses: actions\/checkout@v5((?:\n        .*)*)/.exec(deploy)?.[1];
  expect(checkout).toMatch(/fetch-depth: 0\b/);
});

it("records the optional skip in both the log and job summary", async () => {
  const { path, log } = captureSummary();
  const run = vi.fn(), request = vi.fn<typeof fetch>();
  await deployWorker({ GITHUB_STEP_SUMMARY: path }, run, request);
  expect(log).toHaveBeenCalledWith(expect.stringMatching(/^::notice::.*skipped/));
  expect(readFileSync(path, "utf8")).toContain("skipped");
  expect(run).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it.each(Object.keys(secrets))("requires %s only for mandatory deployments", key => {
  const missing = { ...secrets, [key]: " " };
  expect(deployPolicy(missing)).toBe("skip");
  expect(() => deployPolicy({ ...missing, DEPLOY_SYNC_WORKER: " true\n" })).toThrow(key);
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
  { foldVersion: WORKER_FOLD_VERSION - 1 }, { foldVersion: undefined }, { members: false }, { fleet: undefined }, { orphanEndReasons: live.orphanEndReasons.slice(1) },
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

it("requires the exact deployed commit even when all feature flags match", async () => {
  for (const stale of [other, undefined]) {
    await expect(verifyWorker(url, CLIENT_PROTOCOL, async () => Response.json({ ...live, commit: stale }), 1, 0, commit))
      .rejects.toThrow(/commit/i);
  }
});

it("leaves the Worker untouched if discovery cannot establish the live version", async () => {
  const run = vi.fn();
  const request = vi.fn(async () => new Response(null, { status: 503 }));
  await expect(deployWorker(release, run, request)).rejects.toThrow("503");
  expect(request).toHaveBeenCalledOnce();
  expect(run).not.toHaveBeenCalled();
});

it.each(["http://sync.example", url + "/api"])("rejects %s before migration", async origin => {
  const run = vi.fn();
  await expect(deployWorker({ ...release, STAPLE_SYNC_URL: origin }, run, vi.fn())).rejects.toThrow(/HTTPS origin/);
  expect(run).not.toHaveBeenCalled();
});

it.each(["bad", "g".repeat(40)])("refuses malformed release commits before migration (%s)", async sha => {
  const run = vi.fn();
  await expect(deployWorker({ ...release, RELEASE_COMMIT: sha }, run, vi.fn())).rejects.toThrow(/RELEASE_COMMIT/);
  expect(run).not.toHaveBeenCalled();
});

it.each([
  { protocol: { min: 1, max: CLIENT_PROTOCOL + 1 } },
  { foldVersion: WORKER_FOLD_VERSION + 1 },
  { commit: other },
  { commit, members: false },
  { commit, fleet: false },
  { commit, protocol: { min: 2, max: CLIENT_PROTOCOL } },
  { commit, orphanEndReasons: [] },
  { commit, foldVersion: WORKER_FOLD_VERSION - 1 },
])("does not migrate or overwrite an unsafe live Worker %j", async overrides => {
  const run = vi.fn();
  const probe = vi.fn(async () => Response.json({ ...live, ...overrides }));
  await expect(deployWorker(release, run, probe, () => false)).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  expect(probe).toHaveBeenCalledOnce();
});

it.each([commit, other])("skips a verified equal or newer deployment %s", async sha => {
  const { path, log } = captureSummary();
  const run = vi.fn();
  const probe = vi.fn(async () => Response.json({ ...live, commit: sha,
    protocol: { min: 1, max: CLIENT_PROTOCOL + 1 }, foldVersion: WORKER_FOLD_VERSION + 1 }));
  await deployWorker({ ...release, GITHUB_STEP_SUMMARY: path }, run, probe,
    (ancestor, descendant) => ancestor === commit && descendant === other);
  expect(run).not.toHaveBeenCalled();
  expect(probe).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledWith(expect.stringMatching(/already/));
  expect(readFileSync(path, "utf8")).toContain(sha);
});

it.each([true, false])("trims bindings, probes, migrates, deploys and verifies (custom origin %s)", async custom => {
  let path = "";
  const steps: string[] = [];
  const origin = custom ? url : "https://custom.example.workers.dev";
  const env = Object.fromEntries(Object.entries({ ...release, RELEASE_CHANNEL: "nightly", RELEASE_VERSION: "1.2.3-nightly.20261224.0",
    STAPLE_SYNC_WORKER_NAME: "custom", STAPLE_SYNC_D1_DATABASE_NAME: "custom-db", STAPLE_SYNC_R2_BUCKET: "custom-bucket",
    STAPLE_SYNC_PLAN: "paid", STAPLE_SYNC_URL: custom ? url + "/" : "" }).map(([key, value]) => [key, " " + value + " \n"]));
  await deployWorker(env, args => {
    path = args[args.indexOf("-c") + 1]!;
    const config = readFileSync(path, "utf8");
    for (const field of ['name = "custom"', 'bucket_name = "custom-bucket"', 'PLAN = "paid"', secrets.STAPLE_SYNC_D1_DATABASE_ID]) {
      expect(config).toContain(field);
    }
    steps.push(args.join(" ").replace(path, "<config>"));
  }, async (input, init) => {
    steps.push(String(input));
    if (String(input).endsWith("/subdomain")) {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fixture");
      return Response.json({ result: { subdomain: "example" } });
    }
    expect([...new Headers(init?.headers).keys()]).toEqual([]);
    if (!path) return custom ? new Response(null, { status: 404 }) : Response.json({ ...live, commit: other });
    return Response.json({ ...live, commit });
  }, (ancestor, descendant) => ancestor === other && descendant === commit);
  expect(existsSync(path)).toBe(false);
  expect(steps).toEqual([
    ...(custom ? [] : ["https://api.cloudflare.com/client/v4/accounts/account/workers/subdomain"]),
    origin + "/v1/capabilities",
    "d1 migrations apply custom-db --remote -c <config>",
    "deploy -c <config> --message nightly 1.2.3-nightly.20261224.0 1234567 --var WORKER_COMMIT:" + commit,
    origin + "/v1/capabilities",
  ]);
});

it("stops on a migration error and removes even a failed deployment's config", async () => {
  let path = "";
  const run = vi.fn((args: string[]) => {
    path = args[args.indexOf("-c") + 1]!;
    throw new Error("migration failed");
  });
  const request = vi.fn(async () => Response.json({ protocol: { min: 1, max: 5 } }));
  await expect(deployWorker(release, run, request)).rejects.toThrow("migration failed");
  expect(run).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledOnce();
  expect(existsSync(path)).toBe(false);
});

it("validates Cloudflare subdomain responses natively without zod", () => {
  expect(parseSubdomainResponse({ result: { subdomain: "staple-sync_1" } })).toBe("staple-sync_1");
  for (const invalid of [null, {}, { result: null }, { result: {} }, { result: { subdomain: "" } }, { result: { subdomain: "bad.domain" } }]) {
    expect(() => parseSubdomainResponse(invalid)).toThrow(/subdomain/i);
  }
});

it("validates advertised Worker capabilities natively without zod", () => {
  expect(parseAdvertisedCapabilities({ protocol: { min: 1, max: 7 } })).toEqual({ protocol: { min: 1, max: 7 } });
  expect(parseAdvertisedCapabilities({ ...live, commit })).toEqual({ ...live, commit });
  for (const invalid of [
    null,
    [],
    {},
    { protocol: { min: 0, max: 7 } },
    { protocol: { min: 1.5, max: 7 } },
    { protocol: { min: 1, max: -1 } },
    { protocol: { min: 1, max: 7 }, foldVersion: -1 },
    { protocol: { min: 1, max: 7 }, foldVersion: 1.2 },
    { protocol: { min: 1, max: 7 }, commit: "not-a-sha" },
    { protocol: { min: 1, max: 7 }, members: "yes" },
    { protocol: { min: 1, max: 7 }, fleet: 1 },
    { protocol: { min: 1, max: 7 }, orphanEndReasons: ["ok", 42] },
  ]) {
    expect(() => parseAdvertisedCapabilities(invalid)).toThrow(/capabilities/i);
  }
});

it("uses stepped backoff for verifyWorker while preserving at least the 55s verification window", async () => {
  expect(DEFAULT_VERIFY_BACKOFF_MS).toEqual([1_000, 1_000, 2_000, 2_000, 5_000]);
  let totalWindowMs = 0;
  for (let i = 0; i < DEFAULT_VERIFY_ATTEMPTS - 1; i++) {
    totalWindowMs += retryDelayMs(i, DEFAULT_VERIFY_BACKOFF_MS);
  }
  expect(totalWindowMs).toBeGreaterThanOrEqual(55_000);

  const delays: number[] = [];
  let calls = 0;
  const probe = vi.fn<typeof fetch>(async () => {
    calls++;
    if (calls <= 6) return Response.json({ ...live, commit: other });
    return Response.json({ ...live, commit });
  });
  await verifyWorker(
    url,
    CLIENT_PROTOCOL,
    probe,
    DEFAULT_VERIFY_ATTEMPTS,
    DEFAULT_VERIFY_BACKOFF_MS,
    commit,
    async (ms) => { delays.push(ms); },
  );
  expect(calls).toBe(7);
  expect(delays).toEqual([1_000, 1_000, 2_000, 2_000, 5_000, 5_000]);
});
