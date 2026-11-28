/**
 * A full D1 database is said to be full.
 *
 * D1 refuses a write past the database's storage limit with an ordinary `Error` whose
 * message says so. The router used to log every unexpected throw by its class name, so the
 * log said `Error` and the client said "could not complete this request" while every push
 * failed for a reason an operator could have acted on. The wire code stays `unavailable`:
 * a new code would be unknown to every released client.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { DEVICE, ORIGIN, REPO, envelope, seedRepo } from "./helpers.js";

const FULL = "D1_ERROR: Exceeded maximum DB size.";

/** The real database, except that every batch fails the way a full one does. */
function fullDatabase(message: string): D1Database {
  return new Proxy(env.DB, {
    get(target, key) {
      if (key === "batch") return () => Promise.reject(new Error(message));
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function push(db: D1Database): Promise<Response> {
  const token = await seedRepo();
  const body = JSON.stringify({ protocol: 1, deviceId: DEVICE, ops: [envelope()] });
  const request = new Request(`${ORIGIN}/v1/repos/${REPO}/ops`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Staple-Protocol": "1",
      "Staple-Device": DEVICE,
      "Content-Type": "application/json",
      "Content-Length": String(new TextEncoder().encode(body).length),
    },
    body,
  });
  return worker.fetch(request, { ...env, DB: db });
}

let logged: unknown[];

beforeEach(() => {
  logged = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    logged.push(...args);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a full database", () => {
  it("is logged as storage_full, never with its message, and answered as out of storage", async () => {
    const response = await push(fullDatabase(FULL));
    expect(response.status).toBe(503);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.code).toBe("unavailable");
    expect(body.retryable).toBe(true);
    expect(body.message).toMatch(/out of storage/);

    const errors = logged.filter((line) => (line as { event?: string }).event === "error");
    expect(errors).toEqual([expect.objectContaining({ status: 503, code: "storage_full" })]);
    expect(JSON.stringify(logged)).not.toContain("Exceeded");
  });

  it("is not claimed for any other failure", async () => {
    const response = await push(fullDatabase("D1_ERROR: Network connection lost."));
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.message).not.toMatch(/storage/);
    const errors = logged.filter((line) => (line as { event?: string }).event === "error");
    expect(errors).toEqual([expect.objectContaining({ code: "Error" })]);
  });
});
