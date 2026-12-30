import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { FsBlobs } from "./adapters/fs-blobs.js";
import { NodeSqlite } from "./adapters/node-sqlite.js";
import type { Env } from "./env.js";
import { migrate } from "./migrations.js";

interface NodeOptions extends Omit<Env, "DB" | "CONTEXT"> {
  dataDir: string;
  migrationsDir: string;
  inMemory?: boolean;
}

/** The server supplies its configuration after acquiring the data directory lock. */
export function createNodeEnv({ dataDir, migrationsDir, inMemory, BLOBS, ...settings }: NodeOptions) {
  mkdirSync(dataDir, { mode: 0o700, recursive: true });
  const DB = new NodeSqlite(inMemory ? ":memory:" : join(dataDir, "sync.db"));
  try {
    migrate(DB.raw, migrationsDir);
    return { PLAN: "selfhost", ...settings, DB, BLOBS: BLOBS ?? new FsBlobs(dataDir) } satisfies Env;
  } catch (error) {
    DB.close();
    throw error;
  }
}
