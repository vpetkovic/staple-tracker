/**
 * HTTP transport & server performance contracts:
 *   - weak ETag + 304 Not Modified on GET JSON >= 512B (excluding /api/poll)
 *   - gzip and brotli response compression >= 1KB matching uncompressed JSON
 *   - GET /api/settings?all=1 returning every hub workspace envelope in one call
 *   - steady-state /api/poll fingerprint cache invalidating on external DB writes
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initWorkspace, openWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";

let home: string;
let ui: UiHandle;
let port: number;
let token: string;
let alphaDbPath: string;

function rawGet(
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        host: "127.0.0.1",
        port,
        path,
        headers: { "x-staple-token": token, ...headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on("error", reject);
  });
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-ui-server-perf-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";

  const alpha = initWorkspace({ global: true, slug: "alpha" });
  alphaDbPath = alpha.dbPath;
  for (let i = 0; i < 20; i += 1) {
    alpha.store.createIssue({
      title: `Alpha performance issue ${i}`,
      description: `Detailed description for issue ${i} to exceed compression threshold cleanly.`,
      status: i % 2 === 0 ? "todo" : "backlog",
    });
  }
  alpha.store.db.close();

  const beta = initWorkspace({ global: true, slug: "beta" });
  beta.store.createIssue({ title: "Beta work item", status: "todo" });
  beta.store.db.close();

  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  port = (ui.server.address() as AddressInfo).port;
  token = ui.token;
});

afterAll(() => {
  ui?.close();
  rmSync(home, { recursive: true, force: true });
});

describe("UI server transport & caching", () => {
  it("serves weak ETag and 304 Not Modified on GET /api/issues, then updates on write", async () => {
    const first = await rawGet("/api/issues?ws=alpha", { "accept-encoding": "identity" });
    expect(first.status).toBe(200);
    const etag = first.headers.etag;
    expect(typeof etag).toBe("string");
    expect(etag!.startsWith('W/"')).toBe(true);

    const cached = await rawGet("/api/issues?ws=alpha", {
      "accept-encoding": "identity",
      "if-none-match": etag!,
    });
    expect(cached.status).toBe(304);
    expect(cached.body.length).toBe(0);

    // External write changes the payload and ETag.
    const ws = openWorkspace(alphaDbPath);
    try {
      ws.store.createIssue({ title: "Post-ETag issue", status: "todo" });
    } finally {
      ws.store.db.close();
    }

    const updated = await rawGet("/api/issues?ws=alpha", {
      "accept-encoding": "identity",
      "if-none-match": etag!,
    });
    expect(updated.status).toBe(200);
    expect(updated.headers.etag).not.toBe(etag);
  });

  it("compresses JSON responses >= 1KB with gzip and brotli identically to identity", async () => {
    const plain = await rawGet("/api/issues?ws=alpha", { "accept-encoding": "identity" });
    expect(plain.status).toBe(200);
    expect(plain.headers["content-encoding"]).toBeUndefined();

    const gz = await rawGet("/api/issues?ws=alpha", { "accept-encoding": "gzip" });
    expect(gz.status).toBe(200);
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(gz.body.length).toBeLessThan(plain.body.length);
    expect(gunzipSync(gz.body).toString("utf8")).toBe(plain.body.toString("utf8"));

    const br = await rawGet("/api/issues?ws=alpha", { "accept-encoding": "br" });
    expect(br.status).toBe(200);
    expect(br.headers["content-encoding"]).toBe("br");
    expect(br.body.length).toBeLessThan(plain.body.length);
    expect(brotliDecompressSync(br.body).toString("utf8")).toBe(plain.body.toString("utf8"));
  });

  it("returns every hub workspace settings envelope via GET /api/settings?all=1", async () => {
    const res = await rawGet("/api/settings?all=1", { "accept-encoding": "identity" });
    expect(res.status).toBe(200);
    const body = JSON.parse(res.body.toString("utf8")) as { workspaces: Array<{ workspace: string }> };
    expect(body.workspaces.map((w) => w.workspace).sort()).toEqual(["alpha", "beta"]);
  });

  it("caches steady-state /api/poll fingerprint and invalidates on external DB write", async () => {
    const p1 = JSON.parse((await rawGet("/api/poll", { "accept-encoding": "identity" })).body.toString("utf8")) as {
      fingerprint: string;
    };
    const p2 = JSON.parse((await rawGet("/api/poll", { "accept-encoding": "identity" })).body.toString("utf8")) as {
      fingerprint: string;
    };
    expect(p2.fingerprint).toBe(p1.fingerprint);

    const ws = openWorkspace(alphaDbPath);
    try {
      ws.store.createIssue({ title: "Poll invalidation check", status: "todo" });
    } finally {
      ws.store.db.close();
    }

    const p3 = JSON.parse((await rawGet("/api/poll", { "accept-encoding": "identity" })).body.toString("utf8")) as {
      fingerprint: string;
    };
    expect(p3.fingerprint).not.toBe(p1.fingerprint);
  });
});
