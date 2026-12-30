import { switchValue } from "./env.js";
import { resolve } from "node:path";
import { s3Config } from "./adapters/s3-blobs.js";

/** Only fixed operator-facing sentences may reach stderr. */
export class StartupError extends Error {}

export function requireNode(version: string): void {
  const [major, minor] = version.split(".").map(Number);
  if (major! < 22 || (major === 22 && minor! < 16)) {
    throw new StartupError("Install Node 22.16 or later to run the sync service.");
  }
}

export type ServerConfig = ReturnType<typeof serverConfig>;

function setting(name: string, raw?: string) {
  const value = switchValue(raw);
  if (value === undefined) {
    throw new StartupError("Set " + name + " to 1, true, yes or on to enable it, or 0, false, no, off or empty to disable it.");
  }
  return value;
}

export function serverConfig(env: Readonly<Record<string, string | undefined>>) {
  const port = env.PORT ?? "8787";
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new StartupError("Set PORT to a whole number from 1 to 65535.");
  }
  const blobStore = env.BLOB_STORE ?? "fs";
  if (blobStore !== "fs" && blobStore !== "s3") {
    throw new StartupError("Set BLOB_STORE to fs or s3.");
  }
  let s3: ReturnType<typeof s3Config> | undefined;
  if (blobStore === "s3") {
    try {
      s3 = s3Config(env);
    } catch (err) {
      if (err instanceof Error) throw new StartupError(err.message);
      throw err;
    }
  }
  if (env.DATA_DIR?.trim() === "") throw new StartupError("Set DATA_DIR to a writable directory.");
  return {
    dataDir: resolve(env.DATA_DIR ?? "data"),
    host: env.HOST || "127.0.0.1",
    port: Number(port),
    plan: env.PLAN ?? "selfhost",
    trustProxy: setting("TRUST_PROXY", env.TRUST_PROXY),
    readOnly: setting("READ_ONLY", env.READ_ONLY) ? "1" : "0",
    workerCommit: env.WORKER_COMMIT,
    blobStore,
    s3,
    s3Endpoint: s3 ? new URL(env.S3_ENDPOINT!).href : undefined,
    s3Bucket: s3 ? env.S3_BUCKET : undefined,
  } as const;
}
