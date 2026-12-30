/**
 * The Worker package uses Vitest 4 for the Cloudflare plugin, independently
 * of the root suite. Every service test runs in both projects by default.
 */
import os from "node:os";
import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

function resolveMaxWorkers(): number {
  const override = Number.parseInt(process.env.STAPLE_WORKER_TEST_WORKERS ?? "", 10);
  if (Number.isInteger(override) && override > 0) return override;
  if (process.env.CI) return 4;
  return Math.min(4, Math.max(2, Math.floor(os.availableParallelism() / 2)));
}

const migrations = await readD1Migrations(path.resolve(import.meta.dirname, "migrations"));
const only = {
  workerd: [
    "test/blob-migration.test.ts", // The operator script reads D1 and writes raw R2 objects.
    "test/fold-d1-limits.test.ts", // Emulates the deployed D1 bound-value ceiling.
  ],
  node: [
    "test/fs-blobs.node.test.ts", // Filesystem durability and crash recovery.
    "test/import.node.test.ts", // D1 export files and the bundled import command.
    "test/operator.node.test.ts", // Operator child processes and local files.
    "test/server-lock.node.test.ts", // Kernel lock release after SIGKILL.
    "test/sqlite.node.test.ts", // SQLite files, PRAGMAs and process locks.
    "test/s3-blobs.node.test.ts", // Local S3 servers and MinIO.
    "test/startup.node.test.ts", // Node configuration and advisory locks.
    "test/runtime.node.test.ts", // Node timer and request limiter.
    "test/server.node.test.ts", // Real Node server process and sockets.
  ],
};

function project(name: "workerd" | "node") {
  return {
    name,
    alias: { "./harness.js": path.resolve(import.meta.dirname, `test/harness.${name}.ts`) },
    include: ["test/**/*.test.ts"],
    exclude: name === "node" ? only.workerd : only.node,
    setupFiles: ["./test/setup.ts"],
  };
}

export default defineConfig({
  test: {
    maxWorkers: resolveMaxWorkers(),
    silent: "passed-only",
    projects: [
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.toml" },
            miniflare: {
              bindings: { TEST_MIGRATIONS: migrations, STAPLE_HEAVY_FUZZ: process.env.STAPLE_HEAVY_FUZZ ?? "" },
              d1Databases: { DB: "staple-sync-test" },
            },
          }),
        ],
        test: project("workerd"),
      },
      {
        test: { ...project("node"), provide: { migrations } },
      },
    ],
  },
});
