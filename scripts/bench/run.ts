/**
 * Reproducible performance benchmark runner for staple (CLI, Core SQLite/Hub,
 * UI HTTP Server/Transport, and UI Frontend Bundle + Playwright).
 *
 * Usage:
 *   npx tsx scripts/bench/run.ts --suite all --runs 12 --warmup 3 --json-out baseline.json
 */
import "../../src/quiet-sqlite-warning.js";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { cpus, platform, arch, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { createBenchFixture, type BenchFixture } from "./fixture.js";
import { openWorkspace } from "../../src/core/open.js";
import { Hub } from "../../src/core/hub.js";
import { attentionList } from "../../src/core/attention.js";
import { installRuntime } from "../../src/install/runtime.js";
import { startUiServer, type UiHandle } from "../../src/ui/server.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIST_PACKAGE_DIR = join(REPO_ROOT, "dist-package");
const UI_DIST_DIR = join(REPO_ROOT, "src", "ui", "app", "dist");

export interface StatMetric {
  kind: "latency_ms";
  p50: number;
  p95: number;
  mean: number;
  min: number;
  max: number;
  samples: number;
}

export interface ScalarMetric {
  kind: "bytes" | "count";
  value: number;
}

export type BenchMetric = StatMetric | ScalarMetric;

export interface BenchReport {
  meta: {
    gitSha: string;
    gitBranch: string;
    nodeVersion: string;
    platform: string;
    arch: string;
    cpuModel: string;
    cpuCount: number;
    timestamp: string;
    runs: number;
    warmup: number;
    suites: string[];
  };
  metrics: Record<string, BenchMetric>;
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

function summarize(samples: number[]): StatMetric {
  const sorted = [...samples].sort((a, b) => a - b);
  const p = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    kind: "latency_ms",
    p50: round(p(0.5)),
    p95: round(p(0.95)),
    mean: round(sum / Math.max(1, sorted.length)),
    min: round(sorted[0] ?? 0),
    max: round(sorted[sorted.length - 1] ?? 0),
    samples: sorted.length,
  };
}

function measureSync(runs: number, warmup: number, fn: () => void): StatMetric {
  for (let i = 0; i < warmup; i++) fn();
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  return summarize(samples);
}

async function measureAsync(runs: number, warmup: number, fn: () => Promise<void>): Promise<StatMetric> {
  for (let i = 0; i < warmup; i++) await fn();
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    await fn();
    samples.push(performance.now() - t0);
  }
  return summarize(samples);
}

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function gitValue(args: string[]): string {
  try {
    return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function ensureBuilt(forceBuild: boolean): void {
  const needUi = forceBuild || !existsSync(join(UI_DIST_DIR, "index.html"));
  const needPkg = forceBuild || !existsSync(join(DIST_PACKAGE_DIR, "staple.mjs"));
  if (needPkg) {
    console.error("[bench] Building package (npm run build:package)...");
    execFileSync("npm", ["run", "build:package"], { cwd: REPO_ROOT, stdio: "inherit" });
  } else if (needUi) {
    console.error("[bench] Building UI (npm run build:ui)...");
    execFileSync("npm", ["run", "build:ui"], { cwd: REPO_ROOT, stdio: "inherit" });
  }
}

// ---------------------------------------------------------------------------
// Suite 1: CLI Startup, Packaging & Command Execution
// ---------------------------------------------------------------------------
function runCliSuite(fixture: BenchFixture, runs: number, warmup: number): Record<string, BenchMetric> {
  const metrics: Record<string, BenchMetric> = {};

  // Bundle size metrics (handles both monolithic staple.mjs and split chunks/).
  const entryPath = join(DIST_PACKAGE_DIR, "staple.mjs");
  const entryBuf = readFileSync(entryPath);
  metrics["cli.bundle.entryBytes"] = { kind: "bytes", value: entryBuf.length };
  metrics["cli.bundle.entryGzipBytes"] = { kind: "bytes", value: gzipSync(entryBuf).length };

  const jsFiles = walkFiles(DIST_PACKAGE_DIR).filter(
    (file) => (file.endsWith(".mjs") || file.endsWith(".js")) && !file.includes(`${join(DIST_PACKAGE_DIR, "assets")}`),
  );
  let totalRaw = 0;
  let totalGzip = 0;
  for (const file of jsFiles) {
    const buf = readFileSync(file);
    totalRaw += buf.length;
    totalGzip += gzipSync(buf).length;
  }
  metrics["cli.bundle.totalJsBytes"] = { kind: "bytes", value: totalRaw };
  metrics["cli.bundle.totalJsGzipBytes"] = { kind: "bytes", value: totalGzip };
  metrics["cli.bundle.jsFileCount"] = { kind: "count", value: jsFiles.length };

  // Install into temporary binDir using isolated fixture STAPLE_HOME.
  const binDir = join(fixture.root, "bin");
  mkdirSync(binDir, { recursive: true });
  const installed = installRuntime({
    home: fixture.home,
    binDir,
    from: DIST_PACKAGE_DIR,
    locatorPath: join(fixture.root, "bootstrap.json"),
  });
  const launcherBin = installed.launcher.path;
  const env = { ...process.env, STAPLE_HOME: fixture.home };

  const runCmd = (bin: string, args: string[]) => {
    execFileSync(bin, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  };

  metrics["cli.launcher.versionMs"] = measureSync(runs, warmup, () => runCmd(launcherBin, ["--version"]));
  metrics["cli.launcher.helpMs"] = measureSync(runs, warmup, () => runCmd(launcherBin, ["help"]));
  metrics["cli.direct.versionMs"] = measureSync(runs, warmup, () => runCmd(process.execPath, [entryPath, "--version"]));

  metrics["cli.cmd.lsJsonMs"] = measureSync(runs, warmup, () =>
    runCmd(launcherBin, ["--ws", fixture.primary.slug, "ls", "--json"]),
  );
  metrics["cli.cmd.showJsonMs"] = measureSync(runs, warmup, () =>
    runCmd(launcherBin, ["--ws", fixture.primary.slug, "show", fixture.hotIssueRef, "--json"]),
  );
  metrics["cli.cmd.inboxJsonMs"] = measureSync(runs, warmup, () =>
    runCmd(launcherBin, ["--ws", fixture.primary.slug, "inbox", "--json"]),
  );
  metrics["cli.cmd.queueJsonMs"] = measureSync(runs, warmup, () =>
    runCmd(launcherBin, ["--ws", fixture.primary.slug, "queue", "--json"]),
  );
  metrics["cli.cmd.treeJsonMs"] = measureSync(runs, warmup, () =>
    runCmd(launcherBin, ["--ws", fixture.primary.slug, "tree", "--json"]),
  );
  metrics["cli.cmd.milestoneLsJsonMs"] = measureSync(runs, warmup, () =>
    runCmd(launcherBin, ["--ws", fixture.primary.slug, "milestone", "ls", "--json"]),
  );
  metrics["cli.cmd.attentionJsonMs"] = measureSync(runs, warmup, () =>
    runCmd(launcherBin, ["--ws", fixture.primary.slug, "attention", "--json"]),
  );

  return metrics;
}

// ---------------------------------------------------------------------------
// Suite 2: Core SQLite, Store Queries & Hub Federation
// ---------------------------------------------------------------------------
function runCoreSuite(fixture: BenchFixture, runs: number, warmup: number): Record<string, BenchMetric> {
  const metrics: Record<string, BenchMetric> = {};

  metrics["core.openWorkspaceMs"] = measureSync(runs, warmup, () => {
    const opened = openWorkspace(fixture.primary.dbPath);
    opened.store.db.close();
  });

  const opened = openWorkspace(fixture.primary.dbPath);
  const store = opened.store;
  const hub = Hub.open();

  try {
    metrics["core.storeTreeMs"] = measureSync(runs, warmup, () => {
      store.tree();
    });
    metrics["core.storeInboxMs"] = measureSync(runs, warmup, () => {
      store.inbox();
    });
    metrics["core.queueViewMs"] = measureSync(runs, warmup, () => {
      store.queue().view({ all: true });
    });
    metrics["core.milestonesListMs"] = measureSync(runs, warmup, () => {
      store.milestones().list();
    });
    metrics["core.runsListMs"] = measureSync(runs, warmup, () => {
      store.runs().list({ all: true });
    });
    metrics["core.planViewMs"] = measureSync(runs, warmup, () => {
      store.plan().view();
    });
    metrics["core.attentionWorkspaceMs"] = measureSync(runs, warmup, () => {
      attentionList([{ slug: fixture.primary.slug, store }], { home: fixture.home });
    });

    metrics["core.hubGetMs"] = measureSync(runs, warmup, () => {
      hub.get(fixture.primary.slug);
    });
    metrics["core.hubResolveIdentifierMs"] = measureSync(runs, warmup, () => {
      hub.resolveIdentifier(fixture.hotIssueRef);
    });
    metrics["core.hubCrossBlockersMs"] = measureSync(runs, warmup, () => {
      hub.crossBlockersWithTitles(fixture.hotIssueRef);
    });
    metrics["core.hubGraphMs"] = measureSync(runs, warmup, () => {
      hub.graph();
    });
  } finally {
    hub.close();
    store.db.close();
  }

  return metrics;
}

// ---------------------------------------------------------------------------
// Suite 3: UI HTTP Server, Polling & Transport
// ---------------------------------------------------------------------------
async function httpRequest(
  baseUrl: string,
  path: string,
  token: string,
  options: { method?: string; body?: unknown; acceptEncoding?: string; ifNoneMatch?: string } = {},
): Promise<{ status: number; rawBytes: number; etag: string | null; encoding: string | null }> {
  const headers: Record<string, string> = {
    "x-staple-token": token,
    origin: baseUrl,
  };
  if (options.acceptEncoding) headers["accept-encoding"] = options.acceptEncoding;
  if (options.ifNoneMatch) headers["if-none-match"] = options.ifNoneMatch;
  if (options.body !== undefined) headers["content-type"] = "application/json";

  // Use node:http directly so we see exact compressed wire bytes (undici auto-decompresses).
  const http = await import("node:http");
  const target = new URL(path, baseUrl);
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
  if (payload !== undefined) headers["content-length"] = String(Buffer.byteLength(payload));

  return new Promise((resolveReq, rejectReq) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname + target.search,
        method: options.method ?? "GET",
        headers,
      },
      (res) => {
        let bytes = 0;
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
        });
        res.on("end", () => {
          resolveReq({
            status: res.statusCode ?? 0,
            rawBytes: bytes,
            etag: typeof res.headers.etag === "string" ? res.headers.etag : null,
            encoding: typeof res.headers["content-encoding"] === "string" ? res.headers["content-encoding"] : null,
          });
        });
      },
    );
    req.on("error", rejectReq);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

async function runServerSuite(fixture: BenchFixture, runs: number, warmup: number): Promise<Record<string, BenchMetric>> {
  const metrics: Record<string, BenchMetric> = {};
  const ui: UiHandle = startUiServer({ port: 0, hub: true, discoverPullRequests: false });
  await once(ui.server, "listening");
  const port = (ui.server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const token = ui.token;

  try {
    // Warm the server stores cache once.
    await httpRequest(baseUrl, "/api/bootstrap", token);

    metrics["server.pollMs"] = await measureAsync(runs, warmup, async () => {
      const res = await httpRequest(baseUrl, "/api/poll", token, { acceptEncoding: "gzip, br" });
      if (res.status !== 200) throw new Error(`/api/poll returned ${res.status}`);
    });

    let issuesSingleBytes = 0;
    let issuesSingleEtag: string | null = null;
    metrics["server.issuesSingleMs"] = await measureAsync(runs, warmup, async () => {
      const res = await httpRequest(baseUrl, `/api/issues?ws=${fixture.primary.slug}`, token, {
        acceptEncoding: "gzip, br",
      });
      if (res.status !== 200) throw new Error(`/api/issues single returned ${res.status}`);
      issuesSingleBytes = res.rawBytes;
      issuesSingleEtag = res.etag;
    });
    metrics["server.issuesSingleWireBytes"] = { kind: "bytes", value: issuesSingleBytes };

    // Conditional request check (304 if ETag supported, else full 200 wire bytes).
    const cond = await httpRequest(baseUrl, `/api/issues?ws=${fixture.primary.slug}`, token, {
      acceptEncoding: "gzip, br",
      ifNoneMatch: issuesSingleEtag ?? undefined,
    });
    metrics["server.issuesConditionalWireBytes"] = { kind: "bytes", value: cond.rawBytes };

    let issuesHubBytes = 0;
    metrics["server.issuesHubMs"] = await measureAsync(runs, warmup, async () => {
      const res = await httpRequest(baseUrl, "/api/issues", token, { acceptEncoding: "gzip, br" });
      if (res.status !== 200) throw new Error(`/api/issues hub returned ${res.status}`);
      issuesHubBytes = res.rawBytes;
    });
    metrics["server.issuesHubWireBytes"] = { kind: "bytes", value: issuesHubBytes };

    metrics["server.settingsMs"] = await measureAsync(runs, warmup, async () => {
      const res = await httpRequest(baseUrl, `/api/settings?ws=${fixture.primary.slug}`, token, {
        acceptEncoding: "gzip, br",
      });
      if (res.status !== 200) throw new Error(`/api/settings returned ${res.status}`);
    });

    metrics["server.milestonesMs"] = await measureAsync(runs, warmup, async () => {
      const res = await httpRequest(baseUrl, `/api/milestones?ws=${fixture.primary.slug}`, token, {
        acceptEncoding: "gzip, br",
      });
      if (res.status !== 200) throw new Error(`/api/milestones returned ${res.status}`);
    });

    let graphBytes = 0;
    metrics["server.graphHubMs"] = await measureAsync(runs, warmup, async () => {
      const res = await httpRequest(baseUrl, "/api/graph", token, { acceptEncoding: "gzip, br" });
      if (res.status !== 200) throw new Error(`/api/graph returned ${res.status}`);
      graphBytes = res.rawBytes;
    });
    metrics["server.graphHubWireBytes"] = { kind: "bytes", value: graphBytes };

    metrics["server.issueDetailMs"] = await measureAsync(runs, warmup, async () => {
      const res = await httpRequest(
        baseUrl,
        `/api/issue?ws=${fixture.primary.slug}&ref=${encodeURIComponent(fixture.hotIssueRef)}`,
        token,
        { acceptEncoding: "gzip, br" },
      );
      if (res.status !== 200) throw new Error(`/api/issue returned ${res.status}`);
    });

    metrics["server.attentionMs"] = await measureAsync(runs, warmup, async () => {
      const res = await httpRequest(baseUrl, "/api/attention", token, { acceptEncoding: "gzip, br" });
      if (res.status !== 200) throw new Error(`/api/attention returned ${res.status}`);
    });

    metrics["server.analyticsMs"] = await measureAsync(runs, warmup, async () => {
      const res = await httpRequest(baseUrl, "/api/analytics", token, { acceptEncoding: "gzip, br" });
      if (res.status !== 200) throw new Error(`/api/analytics returned ${res.status}`);
    });

    metrics["server.analyticsRoiMs"] = await measureAsync(runs, warmup, async () => {
      const res = await httpRequest(baseUrl, "/api/analytics/roi", token, { acceptEncoding: "gzip, br" });
      if (res.status !== 200) throw new Error(`/api/analytics/roi returned ${res.status}`);
    });

    // Batch mutation: toggle 25 open items between high and low priority, plus one 25-item cancel batch.
    let toggle = false;
    metrics["server.batchPriority25Ms"] = await measureAsync(Math.min(runs, 8), 2, async () => {
      toggle = !toggle;
      const priority = toggle ? "high" : "low";
      const items = fixture.batchRefs.map((ref) => ({ ws: fixture.primary.slug, ref }));
      const res = await httpRequest(baseUrl, "/api/batch", token, {
        method: "POST",
        body: { op: "priority", priority, items, actor: "bench" },
      });
      if (res.status !== 200) throw new Error(`/api/batch priority returned ${res.status}`);
    });

    const tCancel0 = performance.now();
    const cancelRes = await httpRequest(baseUrl, "/api/batch", token, {
      method: "POST",
      body: {
        op: "cancel",
        items: fixture.batchRefs.map((ref) => ({ ws: fixture.primary.slug, ref })),
        actor: "bench",
      },
    });
    if (cancelRes.status !== 200) throw new Error(`/api/batch cancel returned ${cancelRes.status}`);
    metrics["server.batchCancel25Ms"] = summarize([performance.now() - tCancel0]);
  } finally {
    ui.close();
  }

  return metrics;
}

// ---------------------------------------------------------------------------
// Suite 4: UI Frontend Bundle & Browser Render / Network Metrics (Playwright)
// ---------------------------------------------------------------------------
async function runUiSuite(fixture: BenchFixture, runs: number): Promise<Record<string, BenchMetric>> {
  const metrics: Record<string, BenchMetric> = {};

  // 1. Bundle size metrics from src/ui/app/dist/assets/
  const assetsDir = join(UI_DIST_DIR, "assets");
  const assetFiles = walkFiles(assetsDir);
  let initialJsRaw = 0;
  let initialJsGzip = 0;
  let initialCssRaw = 0;
  let initialCssGzip = 0;
  let totalAssetRaw = 0;
  let jsChunkCount = 0;

  for (const file of assetFiles) {
    const buf = readFileSync(file);
    totalAssetRaw += buf.length;
    const base = file.split("/").pop() ?? "";
    if (base.endsWith(".js")) jsChunkCount++;
    if (base.startsWith("index-") && base.endsWith(".js")) {
      initialJsRaw += buf.length;
      initialJsGzip += gzipSync(buf).length;
    }
    if (base.startsWith("index-") && base.endsWith(".css")) {
      initialCssRaw += buf.length;
      initialCssGzip += gzipSync(buf).length;
    }
  }
  metrics["ui.bundle.initialJsBytes"] = { kind: "bytes", value: initialJsRaw };
  metrics["ui.bundle.initialJsGzipBytes"] = { kind: "bytes", value: initialJsGzip };
  metrics["ui.bundle.initialCssBytes"] = { kind: "bytes", value: initialCssRaw };
  metrics["ui.bundle.initialCssGzipBytes"] = { kind: "bytes", value: initialCssGzip };
  metrics["ui.bundle.totalAssetBytes"] = { kind: "bytes", value: totalAssetRaw };
  metrics["ui.bundle.jsChunkCount"] = { kind: "count", value: jsChunkCount };

  // 2. Playwright browser benchmarks
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
    const cache =
      process.platform === "darwin"
        ? join(userInfo().homedir, "Library", "Caches", "ms-playwright")
        : join(userInfo().homedir, ".cache", "ms-playwright");
    if (existsSync(cache)) process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
  }
  const { chromium } = await import("playwright-core");

  const ui: UiHandle = startUiServer({ port: 0, hub: true, discoverPullRequests: false });
  await once(ui.server, "listening");
  const port = (ui.server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch();

  try {
    const pwRuns = Math.max(3, Math.min(5, runs));
    const coldLoadSamples: number[] = [];
    let initialReqCount = 0;
    let initialJsTransferred = 0;

    for (let i = 0; i < pwRuns; i++) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      let reqCount = 0;
      let jsBytes = 0;
      page.on("response", async (res) => {
        const u = res.url();
        if (u.includes("/api/")) reqCount++;
        if (u.endsWith(".js")) {
          const cl = res.headers()["content-length"];
          if (cl) jsBytes += Number(cl);
          else {
            try {
              jsBytes += (await res.body()).length;
            } catch {
              // ignore aborted
            }
          }
        }
      });
      const t0 = performance.now();
      await page.goto(`${baseUrl}/?token=${encodeURIComponent(ui.token)}&ws=${fixture.primary.slug}&view=tree`, {
        waitUntil: "networkidle",
      });
      await page.locator('[data-testid="task-row"]').first().waitFor({ state: "visible", timeout: 15_000 });
      coldLoadSamples.push(performance.now() - t0);
      initialReqCount = reqCount;
      initialJsTransferred = jsBytes;
      await context.close();
    }

    metrics["ui.load.timeToFirstRowMs"] = summarize(coldLoadSamples);
    metrics["ui.load.initialApiRequests"] = { kind: "count", value: initialReqCount };
    metrics["ui.load.initialJsTransferredBytes"] = { kind: "bytes", value: initialJsTransferred };

    // Interactive session for polling, drawer, TreeGrid, ActivityTab, and GraphView metrics.
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    // Instrument window.setInterval to count active live intervals.
    await context.addInitScript(`
      (() => {
        const active = new Set();
        const origSet = window.setInterval.bind(window);
        const origClear = window.clearInterval.bind(window);
        window.setInterval = function(...args) {
          const id = origSet(...args);
          active.add(id);
          return id;
        };
        window.clearInterval = function(id) {
          active.delete(id);
          return origClear(id);
        };
        window.__stapleActiveIntervals = () => active.size;
      })();
    `);

    const page = await context.newPage();
    const apiLog: string[] = [];
    page.on("request", (req) => {
      const u = req.url();
      const idx = u.indexOf("/api/");
      if (idx !== -1) apiLog.push(u.slice(idx).split("?")[0]!);
    });

    await page.goto(`${baseUrl}/?token=${encodeURIComponent(ui.token)}&ws=${fixture.primary.slug}&view=tree`, {
      waitUntil: "networkidle",
    });
    await page.locator('[data-testid="task-row"]').first().waitFor({ state: "visible", timeout: 15_000 });

    // A) Requests triggered by 1 workspace write (1 poll cycle after baseline poll settles)
    await page.waitForResponse((res) => res.url().includes("/api/poll") && res.status() === 200, { timeout: 5_000 });
    await page.waitForTimeout(100);
    apiLog.length = 0;
    const w = openWorkspace(fixture.primary.dbPath);
    try {
      w.store.addComment(fixture.hotIssueId, "benchmark poll trigger", "bench", "agent");
    } finally {
      w.store.db.close();
    }
    await page.waitForResponse((res) => res.url().includes("/api/poll") && res.status() === 200, { timeout: 5_000 });
    await page.waitForTimeout(800);
    const nonPollAfterWrite = apiLog.filter((p) => p !== "/api/poll");
    metrics["ui.poll.apiRequestsOnWrite"] = { kind: "count", value: nonPollAfterWrite.length };

    // B) Search typing latency (10 chars in toolbar search)
    const searchInput = page.locator('input[placeholder="Search this list"]');
    if ((await searchInput.count()) > 0) {
      const t0 = performance.now();
      await searchInput.click();
      await page.keyboard.type("optimize 1", { delay: 0 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      metrics["ui.tree.searchTyping10Ms"] = summarize([performance.now() - t0]);
      await searchInput.fill("");
      await page.waitForTimeout(300);
    }

    // C) Keyboard navigation (15 ArrowDown steps in 500-row TreeGrid)
    const firstRow = page.locator('[data-testid="task-row"]').first();
    await firstRow.focus();
    const tNav0 = performance.now();
    for (let i = 0; i < 15; i++) {
      await page.keyboard.press("ArrowDown");
    }
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    metrics["ui.tree.arrowDown15Ms"] = summarize([performance.now() - tNav0]);

    // D) Open Issue Detail Drawer via row click on a clean tree page & count API requests
    await page.goto(`${baseUrl}/?token=${encodeURIComponent(ui.token)}&ws=${fixture.primary.slug}&view=tree`, {
      waitUntil: "networkidle",
    });
    await page.locator('[data-testid="task-row"]').first().waitFor({ state: "visible" });
    apiLog.length = 0;
    await page.locator('[data-testid="task-row"]').first().click();
    await page.waitForTimeout(800);
    const drawerNonPoll = apiLog.filter((p) => p !== "/api/poll");
    metrics["ui.drawer.openApiRequests"] = { kind: "count", value: drawerNonPoll.length };
    metrics["ui.drawer.issueRequests"] = {
      kind: "count",
      value: drawerNonPoll.filter((p) => p === "/api/issue").length,
    };
    metrics["ui.drawer.membersCacheRequests"] = {
      kind: "count",
      value: drawerNonPoll.filter((p) => p === "/api/members-cache").length,
    };

    // E) ActivityTab (100 comments on commentHeavyRef): active setInterval count + typing 10 chars in comment composer
    await page.goto(
      `${baseUrl}/?token=${encodeURIComponent(ui.token)}&ws=${fixture.primary.slug}&view=tree&issue=${fixture.commentHeavyRef}`,
      { waitUntil: "networkidle" },
    );
    const activityTab = page.getByRole("tab", { name: /Activity/i }).first();
    await activityTab.waitFor({ state: "visible", timeout: 10_000 });
    await activityTab.click();
    const composer = page.locator('input[placeholder="Write a comment…"], textarea[placeholder="Write a comment…"]').first();
    await composer.waitFor({ state: "visible", timeout: 10_000 });
    const activeIntervals = await page.evaluate(() => {
      const fn = (window as unknown as { __stapleActiveIntervals?: () => number }).__stapleActiveIntervals;
      return fn ? fn() : -1;
    });
    metrics["ui.activity.activeIntervals"] = { kind: "count", value: activeIntervals };

    const tType0 = performance.now();
    await composer.click();
    await page.keyboard.type("hello perf", { delay: 0 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    metrics["ui.activity.typing10CharsMs"] = summarize([performance.now() - tType0]);

    // F) GraphView hover latency across 8 nodes
    await page.goto(`${baseUrl}/?token=${encodeURIComponent(ui.token)}&ws=${fixture.primary.slug}&view=graph`, {
      waitUntil: "networkidle",
    });
    const nodes = page.locator(".react-flow__node");
    const nodeCount = await nodes.count();
    if (nodeCount > 0) {
      const hoverTargetCount = Math.min(8, nodeCount);
      const tHover0 = performance.now();
      for (let i = 0; i < hoverTargetCount; i++) {
        await nodes.nth(i).hover({ force: true });
      }
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      metrics["ui.graph.hover8NodesMs"] = summarize([performance.now() - tHover0]);
    }

    await context.close();
  } finally {
    await browser.close();
    ui.close();
  }

  return metrics;
}

// ---------------------------------------------------------------------------
// Main CLI Entrypoint
// ---------------------------------------------------------------------------
async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      suite: { type: "string", default: "all" },
      runs: { type: "string", default: "12" },
      warmup: { type: "string", default: "3" },
      "json-out": { type: "string" },
      build: { type: "boolean", default: false },
    },
  });

  const suiteArg = values.suite ?? "all";
  const suites = suiteArg === "all" ? ["cli", "core", "server", "ui"] : suiteArg.split(",").map((s) => s.trim());
  const runs = Math.max(1, Number(values.runs ?? 12));
  const warmup = Math.max(0, Number(values.warmup ?? 3));

  if (suites.includes("cli") || suites.includes("ui")) {
    ensureBuilt(values.build === true);
  }

  console.error(`[bench] Creating synthetic 5-workspace hub fixture...`);
  const fixture = createBenchFixture();
  const metrics: Record<string, BenchMetric> = {};

  try {
    if (suites.includes("cli")) {
      console.error(`[bench] Running CLI suite (${runs} runs, ${warmup} warmup)...`);
      Object.assign(metrics, runCliSuite(fixture, runs, warmup));
    }
    if (suites.includes("core")) {
      console.error(`[bench] Running Core SQLite & Hub suite (${runs} runs, ${warmup} warmup)...`);
      Object.assign(metrics, runCoreSuite(fixture, runs, warmup));
    }
    if (suites.includes("server")) {
      console.error(`[bench] Running UI Server & Transport suite (${runs} runs, ${warmup} warmup)...`);
      Object.assign(metrics, await runServerSuite(fixture, runs, warmup));
    }
    if (suites.includes("ui")) {
      console.error(`[bench] Running UI Frontend Bundle & Playwright suite...`);
      Object.assign(metrics, await runUiSuite(fixture, runs));
    }
  } finally {
    fixture.cleanup();
  }

  const cpu = cpus();
  const report: BenchReport = {
    meta: {
      gitSha: gitValue(["rev-parse", "--short", "HEAD"]),
      gitBranch: gitValue(["rev-parse", "--abbrev-ref", "HEAD"]),
      nodeVersion: process.version,
      platform: platform(),
      arch: arch(),
      cpuModel: cpu[0]?.model ?? "unknown",
      cpuCount: cpu.length,
      timestamp: new Date().toISOString(),
      runs,
      warmup,
      suites,
    },
    metrics,
  };

  const jsonText = `${JSON.stringify(report, null, 2)}\n`;
  if (values["json-out"]) {
    mkdirSync(dirname(resolve(values["json-out"])), { recursive: true });
    writeFileSync(values["json-out"], jsonText, "utf8");
    console.error(`[bench] Wrote report to ${values["json-out"]}`);
  } else {
    process.stdout.write(jsonText);
  }
}

await main();
