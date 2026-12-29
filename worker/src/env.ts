/**
 * Bindings and configuration. Nothing here holds a secret value in source: `DB` is a
 * binding resolved at runtime and `PLAN` is a plain string.
 */

import { SyncError } from "./errors.js";
import type { BlobStore, RequestContext, SqlDatabase } from "./ports.js";

export type Plan = "free" | "paid";

/**
 * The rate limiter's shape, declared locally rather than imported.
 *
 * It is declared optional on `Env` because the binding is not always present — a
 * `wrangler dev --local` run and some test configurations have no limiter — and a
 * missing limiter must fail OPEN rather than 500 the service. Rate limiting is abuse
 * control here, not an authorization control: authorization is the credential lookup,
 * which is never optional.
 */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  DB: SqlDatabase;

  /**
   * Selects the advertised batch ceiling. `free` (the default) advertises 25
   * operations per push, `paid` advertises 200. It is a var, not a secret, and it is
   * committed in wrangler.toml — getting it wrong costs throughput, never
   * correctness, because the server enforces whatever it advertises.
   */
  PLAN?: string;
  /** Freeze writes while the operator exports the service. */
  READ_ONLY?: string | boolean | number;
  WORKER_COMMIT?: string;

  SYNC_LIMITER?: RateLimiter;
  /** Supplied by the entry for this request only. */
  CONTEXT?: RequestContext;

  /**
   * Attachment bytes, one object per file (`blobs.ts`). Optional so a Worker deployed before
   * its bucket exists still serves sync: without it the Worker advertises no blob store and
   * stores an older client's inline bytes as it always did.
   */
  BLOBS?: BlobStore;

  /**
   * Test-only escape for the TLS requirement. Absent in every committed
   * configuration. The entry already trusts direct loopback requests.
   */
  ALLOW_INSECURE?: string;
}

export function switchValue(value?: string | boolean | number): boolean | undefined {
  switch (typeof value === "string" ? value.trim().toLowerCase() : value) {
    case undefined: case false: case 0: case "": case "0": case "false": case "no": case "off": return false;
    case true: case 1: case "1": case "true": case "yes": case "on": return true;
    default: return undefined;
  }
}

// A Worker has no startup check. Keep a mistyped freeze safe until corrected.
export function isReadOnly(env: Pick<Env, "READ_ONLY">): boolean {
  return switchValue(env.READ_ONLY) !== false;
}

export function assertWritable(env: Env): void {
  if (isReadOnly(env)) {
    throw new SyncError("unavailable", "This sync service is read-only while its operator moves it. Try again later.");
  }
}
