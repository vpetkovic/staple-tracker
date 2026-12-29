import { r2Blobs } from "./adapters/r2-blobs.js";
import { scheduledCatchUp } from "./catch-up.js";
import type { Env } from "./env.js";
import { serve } from "./service.js";

export interface CloudflareEnv extends Omit<Env, "DB" | "BLOBS"> {
  DB: D1Database;
  BLOBS?: R2Bucket;
}

function coreEnv({ BLOBS, ...bindings }: CloudflareEnv): Env {
  return { ...bindings, BLOBS: BLOBS && r2Blobs(BLOBS) };
}

export default {
  fetch(request: Request, env: CloudflareEnv): Promise<Response> {
    return serve(request, coreEnv(env));
  },

  async scheduled(_event: ScheduledController, env: CloudflareEnv): Promise<void> {
    await scheduledCatchUp(coreEnv(env));
  },
} satisfies ExportedHandler<CloudflareEnv>;
