import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { ORPHAN_END_REASONS } from "../src/core/cloud/attempt-ends.js";
import { CLIENT_PROTOCOL, WORKER_FOLD_VERSION } from "../src/core/cloud/protocol.js";

const worker = fileURLToPath(new URL("../worker/", import.meta.url));
const secrets = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "STAPLE_SYNC_D1_DATABASE_ID"];
const placeholder = "00000000-0000-0000-0000-000000000000";

export function deployPolicy(env: NodeJS.ProcessEnv) {
  const missing = secrets.filter(key => !env[key]?.trim());
  if (!missing.length) return "deploy";
  if (env.DEPLOY_SYNC_WORKER?.trim() === "true") throw new Error("Missing release secrets: " + missing.join(", "));
  return "skip";
}

export function renderConfig(template: string, env: NodeJS.ProcessEnv) {
  const name = env.STAPLE_SYNC_WORKER_NAME?.trim() || "staple-tracker-sync";
  const database = env.STAPLE_SYNC_D1_DATABASE_NAME?.trim() || "staple-sync-dev";
  const bucket = env.STAPLE_SYNC_R2_BUCKET?.trim() || "staple-sync-blobs";
  const plan = env.STAPLE_SYNC_PLAN?.trim() || "free";
  const id = env.STAPLE_SYNC_D1_DATABASE_ID?.trim();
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
  const configured = env.STAPLE_SYNC_URL?.trim();
  if (configured) {
    const url = new URL(configured);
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

const sha = /^[0-9a-f]{40}$/i;
const advertised = z.object({
  protocol: z.object({ min: z.number().int().positive(), max: z.number().int().positive() }),
  foldVersion: z.number().int().nonnegative().optional(),
  commit: z.string().regex(sha).optional(),
  members: z.boolean().optional(),
  fleet: z.boolean().optional(),
  orphanEndReasons: z.array(z.string()).optional(),
});

async function probeWorker(origin: string, request: typeof fetch) {
  const response = await request(origin + "/v1/capabilities", { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return null;
  if (response.status !== 200) throw new Error("Worker capabilities returned HTTP " + response.status);
  return advertised.parse(await response.json());
}

function requireCompatible(live: z.infer<typeof advertised>, expectedProtocolMax: number) {
  if (live.protocol.min !== 1 || live.protocol.max < expectedProtocolMax ||
      (live.foldVersion ?? 0) < WORKER_FOLD_VERSION || !live.members || !live.fleet) {
    throw new Error("Worker does not support the required protocols, fold version, members and fleet");
  }
  for (const reason of ORPHAN_END_REASONS) {
    if (!live.orphanEndReasons?.includes(reason)) throw new Error("Worker missing orphan end reason " + reason);
  }
}

export async function verifyWorker(origin: string, expectedProtocolMax: number, request: typeof fetch,
  attempts = 12, delayMs = 5_000, expectedCommit?: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      const live = await probeWorker(origin, request);
      if (!live) throw new Error("Worker capabilities returned HTTP 404");
      if (expectedCommit && live.commit !== expectedCommit) throw new Error("Worker has not served the expected commit " + expectedCommit);
      requireCompatible(live, expectedProtocolMax);
      return;
    } catch (error) {
      if (attempt >= attempts) throw error;
      await sleep(delayMs);
    }
  }
}

function gitIsAncestor(ancestor: string, descendant: string): boolean {
  const result = spawnSync("git", ["merge-base", "--is-ancestor", ancestor, descendant]);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  throw new Error("Cannot verify Worker commit ancestry. Check the repository history and sync origin.");
}

function skip(env: NodeJS.ProcessEnv, notice: string) {
  console.log("::notice::" + notice);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, notice + "\n");
}

export async function deployWorker(env: NodeJS.ProcessEnv, run?: (args: string[]) => void, request = fetch, isAncestor = gitIsAncestor) {
  if (deployPolicy(env) === "skip") {
    return skip(env, "Sync Worker deployment skipped because release secrets are incomplete.");
  }
  const commit = env.RELEASE_COMMIT?.trim().toLowerCase();
  if (commit !== undefined && !sha.test(commit)) throw new Error("RELEASE_COMMIT must be a 40-character hex SHA");
  const credentials = {
    CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID!.trim(),
    CLOUDFLARE_API_TOKEN: env.CLOUDFLARE_API_TOKEN!.trim(),
  };
  const { config, name, database } = renderConfig(readFileSync(join(worker, "wrangler.toml"), "utf8"), env);
  const origin = await workerUrl({ ...env, ...credentials }, name, request);
  // Establish the deployment order before even additive migrations can touch the live database.
  const live = await probeWorker(origin, request);
  if (live) {
    const deployed = live.commit?.toLowerCase();
    if (deployed && !commit) throw new Error("RELEASE_COMMIT is required to verify live Worker ancestry");
    if (deployed && commit && (deployed === commit || isAncestor(commit, deployed))) {
      requireCompatible(live, CLIENT_PROTOCOL);
      return skip(env, "Sync Worker already at or ahead of this release. Verified commit " + deployed + ".");
    }
    if (live.protocol.max > CLIENT_PROTOCOL || (live.foldVersion ?? 0) > WORKER_FOLD_VERSION) {
      throw new Error("Refusing to downgrade the live Worker's protocol or fold version");
    }
    if (deployed && commit && !isAncestor(deployed, commit)) {
      throw new Error("Refusing to overwrite an unrelated Worker. Check STAPLE_SYNC_URL and release history.");
    }
  }

  const wrangler = run ?? ((args: string[]) => {
    execFileSync("npx", ["wrangler", ...args], { cwd: worker, stdio: "inherit", env: { ...process.env, ...credentials } });
  });
  const dir = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), "sync-release-"));
  try {
    const path = join(dir, "wrangler.toml");
    writeFileSync(path, config, { mode: 0o600 });
    const message = [env.RELEASE_CHANNEL?.trim(), env.RELEASE_VERSION?.trim(), commit?.slice(0, 7)].filter(Boolean).join(" ") || "release";
    wrangler(["d1", "migrations", "apply", database, "--remote", "-c", path]);
    wrangler(["deploy", "-c", path, "--message", message, ...(commit ? ["--var", "WORKER_COMMIT:" + commit] : [])]);
    await verifyWorker(origin, CLIENT_PROTOCOL, request, 12, 5_000, commit);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, "Deployed and verified Sync Worker " + message + "\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await deployWorker(process.env);
