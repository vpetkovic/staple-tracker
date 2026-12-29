import type { D1Migration } from "@cloudflare/vitest-plugin";
import { applyD1Migrations, env, SELF } from "cloudflare:test";
import { beforeAll } from "vitest";
import { r2Blobs } from "../src/adapters/r2-blobs.js";
export { default as worker } from "../src/index.js";

export { env };
export const db = env.DB;
export const blobs = r2Blobs(env.BLOBS);
export const coreEnv = { ...env, BLOBS: blobs };
export const fetchService = SELF.fetch.bind(SELF);

export async function blobKeys(prefix: string): Promise<string[]> {
  const listed = await env.BLOBS.list({ prefix });
  return listed.objects.map(object => object.key);
}

/**
 * The migrations binding is injected by vitest.config.ts and exists only under test,
 * so it is not in the Env that `wrangler types` generates from wrangler.toml. Augment
 * `Cloudflare.Env` rather than the older `ProvidedEnv`, which this plugin version no
 * longer consults.
 */
declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

/**
 * Apply the real `worker/migrations/*.sql` to the test database before anything runs.
 *
 * Migrations are read from disk by vitest.config.ts, so these tests exercise the same
 * DDL that `wrangler d1 migrations apply` puts on the dev database. A schema bug is a
 * test failure here rather than a surprise at deploy.
 */
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

// D1 already reports the reads in result.meta.rows_read.
export function meterReads(sql: string, _reads: Map<string, number>): string {
  return sql;
}
