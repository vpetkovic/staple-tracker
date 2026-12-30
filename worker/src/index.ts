import { r2Blobs } from "./adapters/r2-blobs.js";
import { scheduledCatchUp } from "./catch-up.js";
import type { Env } from "./env.js";
import { serve } from "./service.js";

export interface CloudflareEnv extends Omit<Env, "DB" | "BLOBS" | "CONTEXT"> {
  DB: D1Database;
  BLOBS?: R2Bucket;
}

function coreEnv({ BLOBS, ...bindings }: CloudflareEnv): Env {
  return { ...bindings, BLOBS: BLOBS && r2Blobs(BLOBS) };
}

export default {
  fetch(request: Request, env: CloudflareEnv): Promise<Response> {
    const url = new URL(request.url);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    return serve(request, {
      ...coreEnv(env),
      CONTEXT: {
        secureTransport: url.protocol === "https:" || host === "127.0.0.1" || host === "::1" || host === "localhost",
        clientIp: request.headers.get("CF-Connecting-IP"),
      },
    });
  },

  async scheduled(_event: ScheduledController, env: CloudflareEnv): Promise<void> {
    await scheduledCatchUp(coreEnv(env));
  },
} satisfies ExportedHandler<CloudflareEnv>;
