import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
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
  const subdomain = parseSubdomainResponse(await response.json());
  return `https://${name}.${subdomain}.workers.dev`;
}

const sha = /^[0-9a-f]{40}$/i;

export type AdvertisedCapabilities = {
  protocol: { min: number; max: number };
  foldVersion?: number;
  commit?: string;
  members?: boolean;
  fleet?: boolean;
  orphanEndReasons?: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function parseSubdomainResponse(raw: unknown): string {
  if (!isRecord(raw) || !isRecord(raw.result) || typeof raw.result.subdomain !== "string" || !/^[\w-]+$/.test(raw.result.subdomain)) {
    throw new Error("Invalid Cloudflare workers.dev subdomain response");
  }
  return raw.result.subdomain;
}

export function parseAdvertisedCapabilities(raw: unknown): AdvertisedCapabilities {
  if (!isRecord(raw)) throw new Error("Invalid Worker capabilities payload");
  const { protocol, foldVersion, commit, members, fleet, orphanEndReasons } = raw;
  if (!isRecord(protocol) || !isPositiveInt(protocol.min) || !isPositiveInt(protocol.max)) {
    throw new Error("Invalid Worker capabilities: protocol.min and protocol.max must be positive integers");
  }
  if (foldVersion !== undefined && !isNonNegativeInt(foldVersion)) {
    throw new Error("Invalid Worker capabilities: foldVersion must be a non-negative integer");
  }
  if (commit !== undefined && (typeof commit !== "string" || !sha.test(commit))) {
    throw new Error("Invalid Worker capabilities: commit must be a 40-character hex SHA");
  }
  if (members !== undefined && typeof members !== "boolean") {
    throw new Error("Invalid Worker capabilities: members must be a boolean");
  }
  if (fleet !== undefined && typeof fleet !== "boolean") {
    throw new Error("Invalid Worker capabilities: fleet must be a boolean");
  }
  if (orphanEndReasons !== undefined && (!Array.isArray(orphanEndReasons) || !orphanEndReasons.every(item => typeof item === "string"))) {
    throw new Error("Invalid Worker capabilities: orphanEndReasons must be an array of strings");
  }
  return {
    protocol: { min: protocol.min, max: protocol.max },
    ...(foldVersion === undefined ? {} : { foldVersion }),
    ...(commit === undefined ? {} : { commit }),
    ...(members === undefined ? {} : { members }),
    ...(fleet === undefined ? {} : { fleet }),
    ...(orphanEndReasons === undefined ? {} : { orphanEndReasons }),
  };
}

async function probeWorker(origin: string, request: typeof fetch) {
  const response = await request(origin + "/v1/capabilities", { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return null;
  if (response.status !== 200) throw new Error("Worker capabilities returned HTTP " + response.status);
  return parseAdvertisedCapabilities(await response.json());
}

function requireCompatible(live: AdvertisedCapabilities, expectedProtocolMax: number) {
  if (live.protocol.min !== 1 || live.protocol.max < expectedProtocolMax ||
      (live.foldVersion ?? 0) < WORKER_FOLD_VERSION || !live.members || !live.fleet) {
    throw new Error("Worker does not support the required protocols, fold version, members and fleet");
  }
  for (const reason of ORPHAN_END_REASONS) {
    if (!live.orphanEndReasons?.includes(reason)) throw new Error("Worker missing orphan end reason " + reason);
  }
}

export const DEFAULT_VERIFY_ATTEMPTS = 15;
export const DEFAULT_VERIFY_BACKOFF_MS = [1_000, 1_000, 2_000, 2_000, 5_000] as const;

export function retryDelayMs(retryIndex: number, delayMs: number | readonly number[]): number {
  if (typeof delayMs === "number") return delayMs;
  if (delayMs.length === 0) return 0;
  return delayMs[Math.min(retryIndex, delayMs.length - 1)]!;
}

export async function verifyWorker(
  origin: string,
  expectedProtocolMax: number,
  request: typeof fetch,
  attempts = DEFAULT_VERIFY_ATTEMPTS,
  delayMs: number | readonly number[] = DEFAULT_VERIFY_BACKOFF_MS,
  expectedCommit?: string,
  wait: (ms: number) => Promise<void> = sleep,
) {
  for (let attempt = 1; ; attempt++) {
    try {
      const live = await probeWorker(origin, request);
      if (!live) throw new Error("Worker capabilities returned HTTP 404");
      if (expectedCommit && live.commit !== expectedCommit) throw new Error("Worker has not served the expected commit " + expectedCommit);
      requireCompatible(live, expectedProtocolMax);
      return;
    } catch (error) {
      if (attempt >= attempts) throw error;
      await wait(retryDelayMs(attempt - 1, delayMs));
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
    await verifyWorker(origin, CLIENT_PROTOCOL, request, DEFAULT_VERIFY_ATTEMPTS, DEFAULT_VERIFY_BACKOFF_MS, commit);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, "Deployed and verified Sync Worker " + message + "\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await deployWorker(process.env);
