import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { ORPHAN_END_REASONS } from "../src/core/cloud/attempt-ends.js";
import { CLIENT_PROTOCOL } from "../src/core/cloud/protocol.js";

const worker = fileURLToPath(new URL("../worker/", import.meta.url));
const secrets = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "STAPLE_SYNC_D1_DATABASE_ID"];
const placeholder = "00000000-0000-0000-0000-000000000000";

export function deployPolicy(env: NodeJS.ProcessEnv) {
  const missing = secrets.filter(key => !env[key]?.trim());
  if (!missing.length) return "deploy";
  if (env.DEPLOY_SYNC_WORKER === "true") throw new Error("Missing release secrets: " + missing.join(", "));
  return "skip";
}

export function renderConfig(template: string, env: NodeJS.ProcessEnv) {
  const name = env.STAPLE_SYNC_WORKER_NAME || "staple-tracker-sync";
  const database = env.STAPLE_SYNC_D1_DATABASE_NAME || "staple-sync-dev";
  const bucket = env.STAPLE_SYNC_R2_BUCKET || "staple-sync-blobs";
  const plan = env.STAPLE_SYNC_PLAN || "free";
  const id = env.STAPLE_SYNC_D1_DATABASE_ID;
  if (!id || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id) || id === placeholder) {
    throw new Error("Invalid D1 database_id");
  }
  if (![name, database, bucket].every(value => /^[\w][\w-]*$/.test(value)) || !["free", "paid"].includes(plan)) {
    throw new Error("Invalid Worker, database, bucket name or plan");
  }
  // The temporary config lives outside worker/. Wrangler resolves both paths from the config.
  const fields = { name, database_name: database, database_id: id, bucket_name: bucket, PLAN: plan,
    main: join(worker, "src/index.ts"), migrations_dir: join(worker, "migrations") };
  let config = template;
  for (const [key, value] of Object.entries(fields)) {
    const line = new RegExp(`^${key}\\s*=\\s*"[^"]+"`, "m");
    const match = line.exec(config);
    // Only the top-level name is the Worker. The rate limiter also has a name.
    if (!match || (key === "name" && match.index > config.indexOf("[vars]"))) throw new Error("Missing Wrangler field: " + key);
    config = config.replace(line, () => key + " = " + JSON.stringify(value));
  }
  if (config.includes(placeholder)) throw new Error("Unresolved D1 database_id");
  return { config, name, database };
}

async function workerUrl(env: NodeJS.ProcessEnv, name: string, request: typeof fetch) {
  if (env.STAPLE_SYNC_URL) {
    const url = new URL(env.STAPLE_SYNC_URL);
    if (url.protocol !== "https:" || url.href !== url.origin + "/") throw new Error("STAPLE_SYNC_URL must be an HTTPS origin");
    return url.origin;
  }
  const response = await request(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/subdomain`, {
    headers: { Authorization: "Bearer " + env.CLOUDFLARE_API_TOKEN }, redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Cannot read workers.dev subdomain. Set STAPLE_SYNC_URL.");
  const { result } = z.object({ result: z.object({ subdomain: z.string().regex(/^[\w-]+$/) }) }).parse(await response.json());
  return `https://${name}.${result.subdomain}.workers.dev`;
}

export async function verifyWorker(origin: string, expectedProtocolMax: number, request: typeof fetch, attempts = 12, delayMs = 5_000) {
  const required = z.object({
    protocol: z.object({ min: z.literal(1), max: z.number().int().min(expectedProtocolMax) }),
    members: z.literal(true), fleet: z.literal(true), orphanEndReasons: z.array(z.string()),
  });
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await request(origin + "/v1/capabilities", { redirect: "error", signal: AbortSignal.timeout(10_000) });
      if (response.status !== 200) throw new Error("Worker capabilities returned HTTP " + response.status);
      const capabilities = required.parse(await response.json());
      for (const reason of ORPHAN_END_REASONS) {
        if (!capabilities.orphanEndReasons.includes(reason)) throw new Error("Worker missing orphan end reason " + reason);
      }
      return;
    } catch (error) {
      if (attempt >= attempts) throw error;
      await sleep(delayMs);
    }
  }
}

function wrangler(args: string[]) {
  execFileSync("npx", ["wrangler", ...args], { cwd: worker, stdio: "inherit" });
}

export async function deployWorker(env: NodeJS.ProcessEnv, run = wrangler, request = fetch) {
  if (deployPolicy(env) === "skip") {
    const notice = "Sync Worker deployment skipped because release secrets are incomplete.";
    console.log("::notice::" + notice);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, notice + "\n");
    return;
  }
  const { config, name, database } = renderConfig(readFileSync(join(worker, "wrangler.toml"), "utf8"), env);
  const dir = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), "sync-release-"));
  try {
    const path = join(dir, "wrangler.toml");
    writeFileSync(path, config, { mode: 0o600 });
    const message = [env.RELEASE_CHANNEL, env.RELEASE_VERSION, env.RELEASE_COMMIT?.slice(0, 7)].filter(Boolean).join(" ") || "release";
    run(["d1", "migrations", "apply", database, "--remote", "-c", path]);
    run(["deploy", "-c", path, "--message", message]);
    const origin = await workerUrl(env, name, request);
    // The Worker compatibility suite pins its PROTOCOL_MAX to this release's client.
    await verifyWorker(origin, CLIENT_PROTOCOL, request);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, "Deployed and verified Sync Worker " + message + "\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await deployWorker(process.env);
