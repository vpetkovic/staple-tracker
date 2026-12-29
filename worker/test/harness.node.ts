import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { afterAll, inject } from "vitest";
import type { Env } from "../src/env.js";
import { createNodeEnv } from "../src/node-env.js";
import { nodeRequestContext } from "../src/request-context.js";
import { serve } from "../src/service.js";

declare module "vitest" {
  interface ProvidedContext {
    migrations: D1Migration[];
  }
}

const dataDir = mkdtempSync(join(tmpdir(), "sync-"));
export const env = {
  ...createNodeEnv({ dataDir, migrationsDir: join(import.meta.dirname, "../migrations"), inMemory: true, PLAN: "free" }),
  TEST_MIGRATIONS: inject("migrations"),
};
export const db = env.DB;
export const blobs = env.BLOBS;
export const coreEnv = env;
afterAll(() => {
  db.close();
  rmSync(dataDir, { recursive: true, force: true });
});

export async function blobKeys(prefix: string): Promise<string[]> {
  return readdirSync(join(dataDir, "blobs"), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(join(dataDir, "blobs").length + 1))
    .filter(key => key.startsWith(prefix));
}

export const worker = {
  fetch(request: Request, bindings: Env): Promise<Response> {
    // Only fixtures inject a peer through CF-Connecting-IP. The server
    // obtains these values from its socket, never from the request URL.
    const url = new URL(request.url);
    const local = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
    const CONTEXT = nodeRequestContext({
      remoteAddress: request.headers.get("CF-Connecting-IP") ?? (local ? "127.0.0.1" : null),
      encrypted: url.protocol === "https:",
      headers: request.headers,
      trustProxy: false,
    });
    return serve(request, { ...bindings, CONTEXT });
  },
};

export function fetchService(input: string | Request, init?: RequestInit): Promise<Response> {
  return worker.fetch(new Request(input, init), env);
}

// node:sqlite has no rows_read. Count the rows visited by the two probes in
// fold-budget: candidate versions at a key and operations fed to COUNT.
let probe = 0;
export function meterReads(sql: string, reads: Map<string, number>): string {
  const name = `observe_row_${++probe}`;
  const measured = sql
    .replace(/COUNT\(\*\)(?=\s+(?:AS n )?FROM ops\b)/, `COUNT(${name}(1))`)
    .replace("v.ord = k.value", `v.ord = k.value AND ${name}(v.seq)`);
  if (measured !== sql) {
    db.raw.function(name, (_value) => {
      reads.set(sql, (reads.get(sql) ?? 0) + 1);
      return 1;
    });
  }
  return measured;
}
