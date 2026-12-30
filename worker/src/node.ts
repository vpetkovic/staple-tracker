import "../../src/quiet-sqlite-warning.js";
import { once } from "node:events";
import { join } from "node:path";
import { S3Blobs } from "./adapters/s3-blobs.js";
import { scheduledCatchUp } from "./catch-up.js";
import { runCommand } from "./commands.js";
import { type ServerConfig, StartupError, requireNode, serverConfig } from "./config.js";
import { nodeHttpServer } from "./http-server.js";
import { WindowLimiter } from "./limiter.js";
import { acquireLock } from "./lock.js";
import { log, logStartupError, useJsonLogs } from "./log.js";
import { createNodeEnv } from "./node-env.js";
import { schedule } from "./scheduler.js";

async function start(config: ServerConfig) {
  const release = acquireLock(config.dataDir);
  try {
    const env = createNodeEnv({
      dataDir: config.dataDir,
      migrationsDir: join(import.meta.dirname, "migrations"),
      PLAN: config.plan,
      READ_ONLY: config.readOnly,
      WORKER_COMMIT: config.workerCommit,
      SYNC_LIMITER: new WindowLimiter(),
      BLOBS: config.s3 && new S3Blobs(config.s3),
    });
    try {
      const server = nodeHttpServer(env, config.trustProxy);
      try {
        server.listen(config.port, config.host);
        await once(server, "listening");
      } catch {
        throw new StartupError("Cannot listen on HOST and PORT. Check the address and choose an available port.");
      }
      const stop = schedule(() => scheduledCatchUp(env));
      log({ event: "server.listening", status: 200 });
      await new Promise<void>(resolve => {
        const shutdown = () => resolve();
        process.once("SIGTERM", shutdown);
        process.once("SIGINT", shutdown);
        process.on("unhandledRejection", () => {
          log({ event: "server.unhandled_rejection", status: 500 });
          process.exitCode = 1;
          shutdown();
        });
      });
      log({ event: "server.stopping", status: 200 });
      // Give active requests time to finish, even with an idle keep-alive socket.
      const deadline = setTimeout(() => process.exit(1), 30_000);
      deadline.unref();
      await Promise.all([stop(), new Promise<void>(resolve => server.close(() => resolve()))]);
    } finally {
      env.DB.close();
    }
  } finally {
    release();
  }
}

async function main() {
  requireNode(process.versions.node);
  const config = serverConfig(process.env);
  const args = process.argv.slice(2);
  if (args.length) return runCommand(config, args);
  await start(config);
}

useJsonLogs();
main().catch(err => {
  logStartupError(err instanceof StartupError ? err.message : "Cannot open the sync service. Check DATA_DIR and the installed migrations.");
  process.exitCode = 1;
});
