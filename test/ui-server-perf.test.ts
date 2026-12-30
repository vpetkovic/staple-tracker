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
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { IssueInbox } from "../src/core/integrations/issue-inbox.js";
import { IntegrationOperations } from "../src/core/integrations/operations.js";
import { discoveryRuns } from "../src/core/integrations/pr-discovery.js";
import { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace, openWorkspace } from "../src/core/workspace.js";
import { STAPLE_RELEASE, removeServerRecord, writeServerRecord } from "../src/ui/running-server.js";
import { MAX_JSON_BODY_BYTES, REQUEST_TIMEOUT_MS, startUiServer, type UiHandle } from "../src/ui/server.js";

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

afterEach(() => {
  vi.restoreAllMocks();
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

  it("prefers Brotli over gzip when browser sends Accept-Encoding: gzip, deflate, br and respects q=0", async () => {
    const plain = await rawGet("/api/issues?ws=alpha", { "accept-encoding": "identity" });
    const browser = await rawGet("/api/issues?ws=alpha", { "accept-encoding": "gzip, deflate, br" });
    expect(browser.status).toBe(200);
    expect(browser.headers["content-encoding"]).toBe("br");
    expect(brotliDecompressSync(browser.body).toString("utf8")).toBe(plain.body.toString("utf8"));

    const brDisabled = await rawGet("/api/issues?ws=alpha", { "accept-encoding": "br;q=0, gzip" });
    expect(brDisabled.status).toBe(200);
    expect(brDisabled.headers["content-encoding"]).toBe("gzip");
    expect(gunzipSync(brDisabled.body).toString("utf8")).toBe(plain.body.toString("utf8"));
  });

  it("serves pre-handler 304 and cached 200 without re-running SQLite queries, then invalidates on write", async () => {
    // Warm cache with a unique query so we start clean.
    const spy = vi.spyOn(WorkspaceStore.prototype, "listIssues");
    const first = await rawGet("/api/issues?ws=alpha&assignee=nobody-cache-test", { "accept-encoding": "gzip, deflate, br" });
    expect(first.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);

    // Pre-handler 304 must not invoke listIssues.
    const etag = first.headers.etag;
    const hit200 = await rawGet("/api/issues?ws=alpha&assignee=nobody-cache-test", { "accept-encoding": "gzip, deflate, br" });
    expect(hit200.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    if (etag) {
      const hit304 = await rawGet("/api/issues?ws=alpha&assignee=nobody-cache-test", {
        "accept-encoding": "gzip, deflate, br",
        "if-none-match": etag,
      });
      expect(hit304.status).toBe(304);
      expect(spy).toHaveBeenCalledTimes(1);
    }

    // Full alpha issues (>512B) guarantees weak ETag + pre-handler 304.
    spy.mockClear();
    const full1 = await rawGet("/api/issues?ws=alpha", { "accept-encoding": "gzip, deflate, br" });
    expect(full1.status).toBe(200);
    const fullEtag = full1.headers.etag!;
    expect(fullEtag.startsWith('W/"')).toBe(true);
    const callsAfterFirst = spy.mock.calls.length;

    const full304 = await rawGet("/api/issues?ws=alpha", {
      "accept-encoding": "gzip, deflate, br",
      "if-none-match": fullEtag,
    });
    expect(full304.status).toBe(304);
    expect(spy).toHaveBeenCalledTimes(callsAfterFirst);

    // External write invalidates cache immediately.
    const ws = openWorkspace(alphaDbPath);
    try {
      ws.store.createIssue({ title: "Cache invalidation test ~45ms ~/.staple HEAD~1", status: "todo" });
    } finally {
      ws.store.db.close();
    }

    const afterWrite = await rawGet("/api/issues?ws=alpha", {
      "accept-encoding": "identity",
      "if-none-match": fullEtag,
    });
    expect(afterWrite.status).toBe(200);
    expect(afterWrite.headers.etag).not.toBe(fullEtag);
    expect(spy.mock.calls.length).toBeGreaterThan(callsAfterFirst);
    expect(afterWrite.body.toString("utf8")).toContain("~45ms ~/.staple HEAD~1");
  });

  it("scopes GET /api/inbox by ?ws= in hub mode while keeping unfiltered behavior intact", async () => {
    const all = JSON.parse((await rawGet("/api/inbox", { "accept-encoding": "identity" })).body.toString("utf8")) as Array<{
      workspace: string;
    }>;
    expect(all.map((row) => row.workspace).sort()).toEqual(["alpha", "beta"]);

    const scopedRes = await rawGet("/api/inbox?ws=alpha", { "accept-encoding": "identity" });
    expect(scopedRes.status).toBe(200);
    const scoped = JSON.parse(scopedRes.body.toString("utf8")) as Array<{ workspace: string }>;
    expect(scoped.map((row) => row.workspace)).toEqual(["alpha"]);

    const scoped304 = await rawGet("/api/inbox?ws=alpha", {
      "accept-encoding": "identity",
      "if-none-match": scopedRes.headers.etag!,
    });
    expect(scoped304.status).toBe(304);
  });

  it("rejects oversized POST bodies with 413 payload_too_large and configures requestTimeout", async () => {
    expect(ui.server.requestTimeout).toBe(REQUEST_TIMEOUT_MS);

    // 1. Declared Content-Length over MAX_JSON_BODY_BYTES.
    const declaredStatus = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path: "/api/action",
          method: "POST",
          headers: {
            "x-staple-token": token,
            "content-type": "application/json",
            "content-length": String(MAX_JSON_BODY_BYTES + 1024),
          },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (c) => (body += c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        },
      );
      req.on("error", () => {
        // Server closes socket after sending 413 while client still has unsent bytes.
      });
      req.write(Buffer.alloc(64 * 1024, "x"));
      req.end();
      req.setTimeout(5_000, () => reject(new Error("413 timeout")));
    });
    expect(declaredStatus.status).toBe(413);
    expect(JSON.parse(declaredStatus.body)).toMatchObject({ code: "payload_too_large" });

    // 2. Chunked transfer (no Content-Length) exceeding MAX_JSON_BODY_BYTES.
    const chunkedStatus = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path: "/api/action",
          method: "POST",
          headers: {
            "x-staple-token": token,
            "content-type": "application/json",
            "transfer-encoding": "chunked",
          },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (c) => (body += c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        },
      );
      req.on("error", () => {});
      const chunk = Buffer.alloc(512 * 1024, "y");
      for (let i = 0; i < 10; i++) {
        if (req.destroyed) break;
        req.write(chunk);
      }
      if (!req.destroyed) req.end();
      req.setTimeout(5_000, () => reject(new Error("chunked 413 timeout")));
    });
    expect(chunkedStatus.status).toBe(413);
    expect(JSON.parse(chunkedStatus.body)).toMatchObject({ code: "payload_too_large" });
  });

  it("handles abruptly dropped GET /api/issues sockets cleanly without stalling /api/health", async () => {
    const reqs = Array.from({ length: 8 }, (_, i) => {
      const req = http.get({
        host: "127.0.0.1",
        port,
        path: `/api/issues?ws=alpha&drop=${i}`,
        headers: { "x-staple-token": token, "accept-encoding": "gzip, deflate, br" },
      });
      req.on("error", () => {});
      return req;
    });
    for (const req of reqs) req.destroy();

    const health = await rawGet("/api/health");
    expect(health.status).toBe(200);
  });

  it("uses listGraphNodes() for single-workspace /api/graph and keeps /api/poll discovery non-blocking", async () => {
    const single = startUiServer({ port: 0, hub: false, db: alphaDbPath, discoverPullRequests: true });
    await once(single.server, "listening");
    const singlePort = (single.server.address() as AddressInfo).port;
    const singleGet = (path: string) =>
      new Promise<{ status: number; body: Buffer }>((resolve, reject) => {
        const req = http.get(
          { host: "127.0.0.1", port: singlePort, path, headers: { "x-staple-token": single.token } },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
          },
        );
        req.on("error", reject);
      });

    try {
      const graphNodesSpy = vi.spyOn(WorkspaceStore.prototype, "listGraphNodes");
      const listIssuesSpy = vi.spyOn(WorkspaceStore.prototype, "listIssues");
      const graphRes = await singleGet("/api/graph");
      expect(graphRes.status).toBe(200);
      expect(graphNodesSpy).toHaveBeenCalledTimes(1);
      expect(listIssuesSpy).not.toHaveBeenCalled();
      const graph = JSON.parse(graphRes.body.toString("utf8")) as { nodes: Array<{ id: string; workspace: string }> };
      expect(graph.nodes.length).toBeGreaterThanOrEqual(20);
      expect(graph.nodes[0]).toMatchObject({ workspace: "alpha" });

      // Cold /api/poll must not call listIssues synchronously before responding.
      listIssuesSpy.mockClear();
      discoveryRuns.delete(alphaDbPath);
      const pollRes = await singleGet("/api/poll");
      expect(pollRes.status).toBe(200);
      expect(listIssuesSpy).not.toHaveBeenCalled();

      // Hung hub server record must not block /api/bootstrap for 500ms.
      const hung = http.createServer(() => {});
      await once(hung.listen(0, "127.0.0.1"), "listening");
      const hungPort = (hung.address() as AddressInfo).port;
      writeServerRecord(home, {
        pid: process.pid,
        port: hungPort,
        mode: "hub",
        version: STAPLE_RELEASE,
        commit: null,
        channel: "dev",
        startedAt: new Date().toISOString(),
      });
      try {
        const t0 = Date.now();
        const b1 = await singleGet("/api/bootstrap");
        const firstMs = Date.now() - t0;
        expect(b1.status).toBe(200);
        expect(JSON.parse(b1.body.toString("utf8")).allWorkspaces).toBeNull();
        expect(firstMs).toBeLessThan(350);

        const t1 = Date.now();
        const b2 = await singleGet("/api/bootstrap");
        const secondMs = Date.now() - t1;
        expect(b2.status).toBe(200);
        expect(JSON.parse(b2.body.toString("utf8")).allWorkspaces).toBeNull();
        expect(secondMs).toBeLessThan(40);
      } finally {
        removeServerRecord(home, process.pid);
        hung.closeAllConnections();
        hung.close();
      }
    } finally {
      single.close();
    }
  });

  it("short-circuits IssueInbox.sources() without opening workspaces when no connections exist", () => {
    const workspaces = vi.fn(() => {
      throw new Error("workspaces() must not be called with zero connections");
    });
    const ops = new IntegrationOperations(null, { home });
    const inbox = new IssueInbox(workspaces, ops);
    expect(inbox.sources()).toEqual([]);
    expect(inbox.jobs()).toEqual([]);
    expect(workspaces).not.toHaveBeenCalled();
  });

  it("serves compact list projection on GET /api/issues?view=list while keeping default /api/issues full", async () => {
    const full = JSON.parse((await rawGet("/api/issues?ws=alpha", { "accept-encoding": "identity" })).body.toString("utf8")) as Array<{
      workspace: string;
      issue: Record<string, unknown>;
    }>;
    const slimRes = await rawGet("/api/issues?ws=alpha&view=list", { "accept-encoding": "identity" });
    expect(slimRes.status).toBe(200);
    const slim = JSON.parse(slimRes.body.toString("utf8")) as Array<{
      workspace: string;
      issue: Record<string, unknown>;
    }>;
    expect(slim.length).toBe(full.length);
    expect(full.some((r) => typeof r.issue.description === "string" && r.issue.description.length > 0)).toBe(true);
    for (const row of slim) {
      expect(row.issue).not.toHaveProperty("description");
      expect(row.issue).not.toHaveProperty("acceptanceCriteria");
    }
    expect(slim.map((r) => r.issue.identifier)).toEqual(full.map((r) => r.issue.identifier));
  });

  it("serves slim GET /api/runs?summary=1 with exact counts and preview while keeping default /api/runs full", async () => {
    const ws = openWorkspace(alphaDbPath);
    let runId: string;
    try {
      const runs = ws.store.runs();
      const started = runs.start({ actor: "perf-bot", scope: "queue", maxTickets: 10 });
      runs.continue({ actor: "perf-bot" });
      runId = started.id;
    } finally {
      ws.store.db.close();
    }
    const fullBody = JSON.parse((await rawGet("/api/runs?ws=alpha", { "accept-encoding": "identity" })).body.toString("utf8")) as {
      runs: Array<{
        run: { id: string };
        facts: { workable: Array<{ issueId: string; held: boolean }>; waiting: Array<{ issueId: string }> } | null;
        issues: Array<{ issueId: string }>;
      }>;
    };
    const slimBody = JSON.parse((await rawGet("/api/runs?ws=alpha&summary=1", { "accept-encoding": "identity" })).body.toString("utf8")) as {
      runs: Array<{
        run: { id: string };
        facts: {
          workable: Array<{ issueId: string; held: boolean }>;
          waiting: Array<{ issueId: string }>;
          counts?: { left: number; ready: number; waiting: number };
          truncated?: boolean;
        } | null;
        issues: Array<{ issueId: string }>;
      }>;
    };
    const fullEntry = fullBody.runs.find((e) => e.run.id === runId)!;
    const slimEntry = slimBody.runs.find((e) => e.run.id === runId)!;
    expect(fullEntry.facts).not.toBeNull();
    expect(slimEntry.facts).not.toBeNull();
    const expectedReady = fullEntry.facts!.workable.filter((r) => !r.held).length;
    const expectedLeft = new Set([...fullEntry.facts!.workable, ...fullEntry.facts!.waiting].map((r) => r.issueId)).size;
    expect(slimEntry.facts!.counts).toEqual({
      left: expectedLeft,
      ready: expectedReady,
      waiting: fullEntry.facts!.waiting.length,
    });
    expect(slimEntry.facts!.waiting).toEqual([]);
    expect(slimEntry.facts!.workable.filter((r) => !r.held).length).toBeLessThanOrEqual(5);
    expect(slimEntry.facts!.truncated).toBe(expectedReady > 5 || fullEntry.facts!.waiting.length > 0);
    expect(slimEntry.issues.length).toBeLessThan(fullEntry.issues.length);
  });

  it("preserves exact GET /api/queues?summary=1 parity under both warn and hold overlap policies", async () => {
    const ws = openWorkspace(alphaDbPath);
    try {
      const a = ws.store.createIssue({ title: "Overlap A", status: "todo", paths: ["src/shared.ts"] });
      ws.store.checkoutIssue(a.id, "agent-1");
      const b = ws.store.createIssue({ title: "Overlap B", status: "todo", paths: ["src/shared.ts"] });
      const c = ws.store.createIssue({ title: "Independent C", status: "todo", paths: ["src/other.ts"] });
      ws.store.queue().enqueue(a.identifier, {}, "vp");
      ws.store.queue().enqueue(b.identifier, {}, "vp");
      ws.store.queue().enqueue(c.identifier, {}, "vp");
    } finally {
      ws.store.db.close();
    }
    for (const policy of ["warn", "hold"] as const) {
      const w = openWorkspace(alphaDbPath);
      try {
        w.store.setSetting("queue.overlapPolicy", policy, "vp");
      } finally {
        w.store.db.close();
      }
      const full = JSON.parse((await rawGet("/api/queue?ws=alpha&all=1&pickup=1", { "accept-encoding": "identity" })).body.toString("utf8")) as {
        effective: Array<{ unqueued: boolean; foreign?: boolean; eligibility: string; identifier: string; position: number }>;
      };
      const sum = JSON.parse((await rawGet("/api/queues?summary=1&ws=alpha&pickup=1", { "accept-encoding": "identity" })).body.toString("utf8")) as {
        workspaces: Array<{ planned: number; ready: number; active: number; waiting: number; next: { ref: string; position: number | null } | null }>;
      };
      const planned = full.effective.filter((r) => !r.unqueued && !r.foreign);
      const firstEligible = full.effective.find((r) => r.eligibility === "eligible") ?? null;
      const row = sum.workspaces[0]!;
      expect(row.planned).toBe(planned.length);
      expect(row.ready).toBe(planned.filter((r) => r.eligibility === "eligible").length);
      expect(row.active).toBe(planned.filter((r) => r.eligibility === "claimed").length);
      expect(row.waiting).toBe(planned.filter((r) => ["blocked", "gated", "unavailable", "assigned_to_other_member"].includes(r.eligibility)).length);
      expect(row.next?.ref ?? null).toBe(firstEligible?.identifier ?? null);
    }
  });
});
