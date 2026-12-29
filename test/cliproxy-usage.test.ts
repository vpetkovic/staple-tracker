/**
 * CLIProxyAPI hubs as a usage-limit source: the hub store (config.json and the key file),
 * the Management API client, the poll run that stores readings, and the HTTP routes.
 *
 * The hub is a real HTTP server on loopback that answers the Management API the way
 * CLIProxyAPI does: `auth-files` (or, as a newer hub, 404 there and `credentials` on /v8),
 * and `api-call`, which stands in for the provider it would call. Nothing here reaches a
 * real hub or provider, and no real key or token exists: the markers below are what the
 * redaction assertions look for.
 */
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readConfig } from "../src/config/file.js";
import { initWorkspace } from "../src/core/workspace.js";
import { bindBudgetSource, setBudgetCapture, unbindBudgetSource } from "../src/core/telemetry/budget-config.js";
import * as collection from "../src/core/telemetry/collection/service.js";
import { proxySourcesOf } from "../src/core/telemetry/config.js";
import { ACCOUNT_REF_PATTERN } from "../src/core/telemetry/formats.js";
import { CLAUDE_USAGE_URL } from "../src/core/telemetry/polling/claude.js";
import { ANTIGRAVITY_MODELS_URL, discoverProxyAccounts, parseModelQuota, proxyAccountsOf, testProxySource, type ProxyContext } from "../src/core/telemetry/polling/cliproxy.js";
import { proxySourcesStatus, proxyStatePath, runProxyPollers, testProxyConnection } from "../src/core/telemetry/polling/cliproxy-run.js";
import { CODEX_USAGE_URL } from "../src/core/telemetry/polling/codex.js";
import { deleteProxySource, listProxySources, proxySecretPath, readProxyKey, saveProxySource } from "../src/core/telemetry/proxy-sources.js";
import { readBudget } from "../src/core/telemetry/read-budget.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { removeDir, tempDir } from "./fixtures/characterize-support.js";
import { asForeignPage } from "./fixtures/foreign-page.js";

const KEY = "MGMT-SECRET-key-1";
const UPSTREAM_TOKEN = "UPSTREAM-SECRET-token";
const EMAILS = ["alice@example.com", "bob@example.com", "carol@example.com", "dana@example.com"];

// ------------------------------------------------------------------ the fake hub

interface HubCall {
  readonly path: string;
  readonly authorization: string | undefined;
  readonly managementKey: string | undefined;
  readonly body: Record<string, any> | null;
}

interface Hub {
  readonly url: string;
  readonly calls: HubCall[];
  /** `v0`: the classic paths. `v8`: 404 on /v0, the list under `credentials`. `array`: /v0 answering a bare array. */
  mode: "v0" | "v8" | "array";
  /** Upstream statuses to answer with instead of 200, by auth index. */
  upstream: Record<string, { status: number; header?: Record<string, string[]> }>;
  claudeUsed: number;
  close(): void;
}

const inHours = (hours: number): string => new Date(Date.now() + hours * 3_600_000).toISOString();

const authFiles = () => [
  { id: "claude-alice.json", auth_index: "idx-claude-a", name: `claude-${EMAILS[0]}.json`, provider: "claude", email: EMAILS[0], label: EMAILS[0], status: "active", disabled: false, unavailable: false },
  { id: "claude-bob.json", authIndex: "idx-claude-b", name: `claude-${EMAILS[1]}.json`, type: "anthropic", email: EMAILS[1], status: "active" },
  { id: "codex-carol.json", auth_index: "idx-codex", name: `codex-${EMAILS[2]}.json`, provider: "codex", email: EMAILS[2], id_token: { chatgpt_account_id: "acct-carol-SECRET", plan_type: "plus" } },
  { id: "antigravity-dana.json", auth_index: "idx-anti", name: `antigravity-${EMAILS[3]}.json`, provider: "antigravity", email: EMAILS[3], label: "Team Ultra", project_id: "proj-42", unavailable: true },
  { id: "claude-off.json", auth_index: "idx-off", name: "claude-off.json", provider: "claude", disabled: true },
  { id: "qwen-1.json", auth_index: "idx-qwen", name: "qwen-1.json", provider: "qwen" },
];

function upstreamBody(hub: Hub, url: string): unknown {
  if (url === CLAUDE_USAGE_URL) {
    return { five_hour: { utilization: hub.claudeUsed, resets_at: inHours(3) }, seven_day: { utilization: 61, resets_at: inHours(90) }, seven_day_opus: null };
  }
  if (url === CODEX_USAGE_URL) {
    const now = Math.floor(Date.now() / 1000);
    return {
      email: EMAILS[2],
      plan_type: "plus",
      rate_limit: {
        primary_window: { used_percent: 21, limit_window_seconds: 18_000, reset_after_seconds: 9_000, reset_at: now + 9_000 },
        secondary_window: { used_percent: 44, limit_window_seconds: 604_800, reset_after_seconds: 300_000, reset_at: now + 300_000 },
      },
    };
  }
  if (url === ANTIGRAVITY_MODELS_URL) {
    const reset = inHours(4);
    return {
      models: {
        "claude-sonnet-4-5": { displayName: "Claude Sonnet", quotaInfo: { remainingFraction: 0.4, resetTime: reset } },
        "claude-opus-4-5-thinking": { quotaInfo: { remainingFraction: 0.4, resetTime: reset } },
        "gemini-3-pro-high": { quotaInfo: { remainingFraction: 0.75, resetTime: reset } },
        "gemini-3-pro-low": { quotaInfo: { remainingFraction: 0.9, resetTime: reset } },
        "gemini-3-flash": { quotaInfo: { remainingFraction: 1, resetTime: inHours(5) } },
        chat_20706: { displayName: "internal" },
      },
    };
  }
  return { error: "unexpected upstream" };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function startHub(): Promise<Hub> {
  const calls: HubCall[] = [];
  const server: Server = createServer((req, res) => {
    void (async () => {
      const raw = await readBody(req);
      const path = req.url ?? "";
      const body = raw === "" ? null : (JSON.parse(raw) as Record<string, any>);
      calls.push({ path, authorization: req.headers.authorization, managementKey: req.headers["x-management-key"] as string | undefined, body });
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (req.headers.authorization !== `Bearer ${KEY}` || req.headers["x-management-key"] !== KEY) return send(401, { error: "invalid management key" });
      const v8 = path.startsWith("/v8/");
      if (hub.mode === "v8" ? !v8 : v8) return send(404, { error: "not found" });
      if (path.endsWith("/auth-files")) return send(200, hub.mode === "array" ? authFiles() : { files: authFiles() });
      if (path.endsWith("/credentials")) return send(200, { credentials: authFiles() });
      if (path.endsWith("/api-call") && body !== null) {
        const index = String(body.authIndex);
        const forced = hub.upstream[index];
        if (forced) return send(200, { status_code: forced.status, header: forced.header ?? {}, body: `{"error":"upstream said no to ${UPSTREAM_TOKEN}"}` });
        const answer = upstreamBody(hub, String(body.url));
        // Both shapes CLIProxyAPI versions answer in: snake case with a JSON string, camel case with an object.
        return send(200, body.url === CODEX_USAGE_URL ? { statusCode: 200, body: answer } : { status_code: 200, header: {}, body: JSON.stringify(answer) });
      }
      return send(404, { error: "not found" });
    })();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const hub: Hub = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, mode: "v0", upstream: {}, claudeUsed: 37, close: () => server.close() };
  return hub;
}

// ------------------------------------------------------------------ fixture

let root: string;
let home: string;
let hub: Hub;
let ui: UiHandle;
let origin: string;
const saved: Record<string, string | undefined> = {};
const context: ProxyContext = { fetch: globalThis.fetch, now: () => new Date().toISOString(), timeoutMs: 5_000 };

async function api(path: string, init: { body?: unknown; origin?: string } = {}): Promise<{ status: number; body: Record<string, any>; text: string }> {
  const res = await fetch(`${origin}${path}`, {
    method: init.body === undefined ? "GET" : "POST",
    headers: asForeignPage({ "x-staple-token": ui.token, "content-type": "application/json", ...(init.origin ? { origin: init.origin } : {}) }, origin),
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text || "{}") as Record<string, any>, text };
}

const mode = (path: string): number => statSync(path).mode & 0o777;
const stateText = (): string => (existsSync(proxyStatePath(home)) ? readFileSync(proxyStatePath(home), "utf8") : "");
const logText = (): string => (existsSync(join(home, "logs", "budget-collect.log")) ? readFileSync(join(home, "logs", "budget-collect.log"), "utf8") : "");

/** Nothing the page, the state file or the log holds may carry a key, a token, an account id or an email. */
function expectNoSecrets(...texts: string[]): void {
  for (const text of texts) {
    expect(text).not.toContain("SECRET");
    for (const email of EMAILS) expect(text).not.toContain(email);
  }
}

beforeAll(async () => {
  root = tempDir("cliproxy-usage");
  home = join(root, "staple-home");
  mkdirSync(home, { recursive: true });
  for (const key of ["STAPLE_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]) saved[key] = process.env[key];
  process.env.STAPLE_HOME = home;
  process.env.CLAUDE_CONFIG_DIR = join(root, "claude-unbound");
  process.env.CODEX_HOME = join(root, "codex-unbound");
  hub = await startHub();
  const ws = initWorkspace({ dir: join(root, "repo"), slug: "cliproxy" });
  ws.store.db.close();
  ui = startUiServer({ port: 0, hub: false, db: join(root, "repo", ".staple", "staple.db") });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
});

afterAll(() => {
  ui?.close();
  hub?.close();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  removeDir(root);
});

beforeEach(() => {
  hub.calls.length = 0;
  hub.mode = "v0";
  hub.upstream = {};
  hub.claudeUsed = 37;
});

afterEach(() => {
  for (const source of listProxySources(home)) deleteProxySource(home, source.id);
  removeDir(proxyStatePath(home));
  // Each test starts with no stored reading, so an unchanged figure is never skipped as one.
  for (const suffix of ["", "-wal", "-shm"]) removeDir(join(home, `hub.db${suffix}`));
  setBudgetCapture(home, false);
});

const addHub = (patch: { label?: string; managementKey?: string; enabled?: boolean } = {}) => saveProxySource(home, { label: "NAS", url: `${hub.url}/`, managementKey: KEY, ...patch });

describe("UI background collection", () => {
  // Advance only intervals. The hub, the HTTP client and the reading store are real.
  let background: UiHandle | undefined;
  async function start(budgetCollectIntervalMs?: number) {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const collect = vi.spyOn(collection, "collectBudgetNow");
    background = startUiServer({ port: 0, hub: false, db: join(root, "repo", ".staple", "staple.db"), budgetCollectIntervalMs });
    await once(background.server, "listening");
    return collect;
  }

  afterEach(() => {
    background?.close();
    background = undefined;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("waits for the first tick, saves hub readings without Refresh, skips overlapping ticks and stops on close", async () => {
    setBudgetCapture(home, true);
    addHub();
    const collect = await start(50);
    vi.advanceTimersByTime(49);
    expect(collect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(101);
    expect(collect).toHaveBeenCalledTimes(1);
    expect(collect).toHaveBeenCalledWith({ manual: false }, expect.objectContaining({ home }));
    await collect.mock.results[0]!.value;
    expect(hub.calls).toHaveLength(5);
    expect(readBudget(home).accounts.filter((account) => account.accountRef.startsWith("cliproxy-nas-"))).toHaveLength(4);

    background!.close();
    background = undefined;
    vi.advanceTimersByTime(100);
    expect(collect).toHaveBeenCalledTimes(1);
  });

  it("rechecks capture and usable sources each tick, including after an unreadable configuration", async () => {
    setBudgetCapture(home, true);
    const collect = await start(50);
    vi.advanceTimersByTime(50); // No sources.
    const source = addHub({ enabled: false });
    vi.advanceTimersByTime(50);
    setBudgetCapture(home, false);
    saveProxySource(home, { id: source.id, enabled: true });
    vi.advanceTimersByTime(50);
    setBudgetCapture(home, true);
    removeDir(proxySecretPath(home, source.id));
    vi.advanceTimersByTime(50);
    const config = join(home, "config.json");
    const savedConfig = readFileSync(config);
    try {
      writeFileSync(config, "{");
      vi.advanceTimersByTime(50);
    } finally {
      writeFileSync(config, savedConfig);
    }
    expect(collect).not.toHaveBeenCalled();
    expect(hub.calls).toEqual([]);

    deleteProxySource(home, source.id);
    const binding = { source: "codex_rollout", codexHome: join(root, "codex-unbound") } as const;
    bindBudgetSource(home, { ...binding, account: "local-codex" });
    try {
      vi.advanceTimersByTime(50);
      expect(collect).toHaveBeenCalledTimes(1);
      await expect(collect.mock.results[0]!.value).resolves.toMatchObject({ homes: [{ accountRef: "local-codex" }] });
      expect(hub.calls).toEqual([]);
    } finally {
      unbindBudgetSource(home, binding);
    }
  });

  it("collects local transcripts on a tick without a plan account or hub", async () => {
    const projects = join(process.env.CLAUDE_CONFIG_DIR!, "projects");
    mkdirSync(projects, { recursive: true });
    try {
      setBudgetCapture(home, true);
      const collect = await start(50);
      vi.advanceTimersByTime(50);
      expect(collect).toHaveBeenCalledTimes(1);
      await expect(collect.mock.results[0]!.value).resolves.toMatchObject({ claude: { scanned: 0 } });
      expect(hub.calls).toEqual([]);
    } finally {
      removeDir(projects);
    }
  });

  it("defaults to five minutes and retries on the next tick after a collection error", async () => {
    addHub();
    setBudgetCapture(home, true);
    const collect = await start();
    collect.mockRejectedValueOnce(new Error("transient failure"));
    vi.advanceTimersByTime(299_999);
    expect(collect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(collect).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(300_000);
    expect(collect).toHaveBeenCalledTimes(2);
    await collect.mock.results[1]!.value;
    expect(hub.calls).toHaveLength(5);
  });

  it.each([0, -1])("disables collection for interval %i", async (interval) => {
    addHub();
    setBudgetCapture(home, true);
    const collect = await start(interval);
    vi.advanceTimersByTime(5 * 60 * 1000);
    expect(collect).not.toHaveBeenCalled();
  });
});

// ------------------------------------------------------------------ the store

describe("the hub store", () => {
  it("keeps the hub in config.json and its key only in a 0600 file", () => {
    const source = addHub();
    expect(source).toEqual({ id: "cliproxy-nas", kind: "cliproxy", label: "NAS", url: hub.url, enabled: true });
    expect(proxySourcesOf(readConfig(home).config.telemetry)).toEqual([source]);
    expect(readFileSync(join(home, "config.json"), "utf8")).not.toContain(KEY);
    const secret = proxySecretPath(home, source.id);
    expect(secret).toBe(join(home, "secrets", "cliproxy-nas.key"));
    expect(readFileSync(secret, "utf8").trim()).toBe(KEY);
    expect(mode(secret)).toBe(0o600);
    expect(mode(join(home, "secrets"))).toBe(0o700);
  });

  it("keeps the saved key on an edit that sends none, and replaces it when one is sent", () => {
    const { id } = addHub();
    expect(saveProxySource(home, { id, label: "Home NAS", enabled: false })).toMatchObject({ id, label: "Home NAS", enabled: false, url: hub.url });
    expect(readProxyKey(home, id)).toBe(KEY);
    saveProxySource(home, { id, managementKey: "MGMT-SECRET-key-2" });
    expect(readProxyKey(home, id)).toBe("MGMT-SECRET-key-2");
    expect(mode(proxySecretPath(home, id))).toBe(0o600);
  });

  it("asks for the key again when the address changes, so a saved key never goes to another host", () => {
    const { id } = addHub();
    expect(() => saveProxySource(home, { id, url: "http://203.0.113.9:8317" })).toThrow(/enter the management key again/);
    expect(listProxySources(home)[0]!.url).toBe(hub.url);
    expect(saveProxySource(home, { id, url: "http://203.0.113.9:8317", managementKey: "MGMT-SECRET-key-3" }).url).toBe("http://203.0.113.9:8317");
  });

  it("refuses an address that is not plain http(s), a new hub with no key, and gives a second hub its own id", () => {
    for (const url of ["ftp://nas:8317", "http://user:pass@nas:8317", "nas:8317", "http://nas:8317/?key=1", ""]) {
      expect(() => saveProxySource(home, { label: "Bad", url, managementKey: KEY }), url).toThrow(/http or https/);
    }
    expect(() => saveProxySource(home, { label: "NAS", url: hub.url })).toThrow(/management key/);
    expect(listProxySources(home)).toEqual([]);
    expect(existsSync(join(home, "secrets", "cliproxy-nas.key"))).toBe(false);
    addHub();
    expect(addHub().id).toBe("cliproxy-nas-2");
  });

  it("deletes the key file with the hub", () => {
    const { id } = addHub();
    const secret = proxySecretPath(home, id);
    expect(deleteProxySource(home, id)).toEqual({ removed: true });
    expect(existsSync(secret)).toBe(false);
    expect(listProxySources(home)).toEqual([]);
    expect(readConfig(home).config.telemetry.proxySources).toBeUndefined();
    expect(deleteProxySource(home, id)).toEqual({ removed: false });
  });

  it("leaves bindings and capture alone, and survives an entry it cannot use", () => {
    setBudgetCapture(home, true);
    bindBudgetSource(home, { source: "codex_rollout", account: "local-codex", codexHome: join(root, "codex-unbound") });
    addHub();
    const telemetry = readConfig(home).config.telemetry;
    expect(telemetry.budgetCapture).toBe(true);
    expect(telemetry.bindings).toHaveLength(1);
    expect(proxySourcesOf({ ...telemetry, proxySources: [{ kind: "litellm", id: "x" }, "junk", ...(telemetry.proxySources ?? [])] })).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ the client

describe("the Management API client", () => {
  const source = { id: "cliproxy-nas", label: "NAS", url: "" };
  beforeEach(() => {
    source.url = hub.url;
  });

  it("lists the pooled sign-ins with both auth headers, skipping disabled ones, under email-free refs and labels", async () => {
    const found = await discoverProxyAccounts(source, KEY, context);
    if (!found.ok) throw new Error(found.message);
    expect(hub.calls).toEqual([{ path: "/v0/management/auth-files", authorization: `Bearer ${KEY}`, managementKey: KEY, body: null }]);
    expect(found.v8).toBe(false);
    expect(found.accounts.map((account) => [account.provider, account.label, account.authIndex])).toEqual([
      ["claude", "NAS · Claude #1", expect.stringMatching(/^idx-claude-[ab]$/)],
      ["claude", "NAS · Claude #2", expect.stringMatching(/^idx-claude-[ab]$/)],
      ["codex", "NAS · Codex #1", "idx-codex"],
      ["antigravity", "NAS · Team Ultra", "idx-anti"],
      ["qwen", "NAS · qwen #1", "idx-qwen"],
    ]);
    const refs = found.accounts.map((account) => account.accountRef);
    expect(new Set(refs).size).toBe(refs.length);
    for (const ref of refs) {
      expect(ref).toMatch(ACCOUNT_REF_PATTERN);
      expect(ref).toMatch(/^cliproxy-nas-[a-z]+-[0-9a-f]{8}$/);
    }
    expectNoSecrets(JSON.stringify(found.accounts.map(({ chatgptAccountId: _id, ...kept }) => kept)));
    expect(found.accounts.find((account) => account.provider === "codex")!.chatgptAccountId).toBe("acct-carol-SECRET");
    expect(found.accounts.find((account) => account.provider === "antigravity")).toMatchObject({ projectId: "proj-42", unavailable: true });
    // The same list read again names every sign-in the same way.
    const again = await discoverProxyAccounts(source, KEY, context);
    expect(again.ok && again.accounts.map((account) => account.accountRef)).toEqual(refs);
  });

  it("falls back to /v8/management/credentials on a 404, and reads a bare array", async () => {
    hub.mode = "v8";
    const v8 = await discoverProxyAccounts(source, KEY, context);
    expect(v8.ok && v8.v8).toBe(true);
    expect(v8.ok && v8.accounts).toHaveLength(5);
    expect(hub.calls.map((call) => call.path)).toEqual(["/v0/management/auth-files", "/v8/management/credentials"]);
    hub.mode = "array";
    const bare = await discoverProxyAccounts(source, KEY, context);
    expect(bare.ok && bare.accounts).toHaveLength(5);
  });

  it("two sign-ins of one provider never share a ref, whatever the hub calls them", () => {
    const accounts = proxyAccountsOf(source, [
      { provider: "claude", name: "a.json", auth_index: 1 },
      { provider: "claude", name: "b.json", auth_index: 2 },
      { provider: "Gemini-CLI", id: "g.json" },
      { type: "chatgpt", email: "x@example.com" },
    ]);
    expect(accounts.map((account) => account.provider)).toEqual(["claude", "claude", "codex", "gemini"]);
    expect(new Set(accounts.map((account) => account.accountRef)).size).toBe(4);
    expect(accounts[0]!.authIndex).toMatch(/^[12]$/);
  });

  it("testProxySource counts what the hub pools and stores nothing", async () => {
    const result = await testProxySource(source, KEY, context);
    expect(result).toMatchObject({ ok: true, error: null });
    expect(result.providers).toEqual([
      { provider: "claude", name: "Claude", count: 2, supported: true },
      { provider: "codex", name: "Codex", count: 1, supported: true },
      { provider: "antigravity", name: "Antigravity", count: 1, supported: true },
      { provider: "qwen", name: "qwen", count: 1, supported: false },
    ]);
    expect(hub.calls.every((call) => call.path.endsWith("/auth-files"))).toBe(true);
    expect(existsSync(proxyStatePath(home))).toBe(false);
    expectNoSecrets(JSON.stringify(result));
  });

  it("says why in plain words, and never echoes the key: a wrong key, a dead address, something that is not a hub", async () => {
    const wrong = await testProxySource(source, "MGMT-SECRET-wrong", context);
    expect(wrong).toMatchObject({ ok: false, errorCode: "rejected" });
    expect(wrong.error).toContain("turned down the management key");
    const dead = await testProxySource({ ...source, url: "http://127.0.0.1:9" }, KEY, context);
    expect(dead).toMatchObject({ ok: false, errorCode: "network" });
    const notAHub = await testProxySource({ ...source, url: origin }, KEY, context);
    expect(notAHub.ok).toBe(false);
    expectNoSecrets(JSON.stringify([wrong, dead, notAHub]));
  });

  it("groups per-model quota into a handful of limits, reads a missing fraction as exhausted and an unused bucket as idle", () => {
    const reset = "2026-12-23T18:00:00Z";
    const parsed = parseModelQuota(
      {
        models: {
          "claude-sonnet-4-5": { quotaInfo: { remainingFraction: 0.4, resetTime: reset } },
          "claude-opus-4-5": { quotaInfo: { remainingFraction: 0.25, resetTime: reset } },
          "gemini-3-pro-high": { quotaInfo: { resetTime: reset } },
          "gemini-3-flash": { quotaInfo: { remainingFraction: 1, resetTime: reset } },
          "gemini-2.5-flash-lite": { quotaInfo: { remainingFraction: 1 } },
          "gpt-oss-120b": { quotaInfo: { remainingFraction: 0.123, resetTime: "tomorrow" } },
          tab_model: { quotaInfo: { remainingFraction: "lots" } },
          chat_1: {},
        },
      },
      "2026-12-23T12:00:00.000Z",
      "antigravity",
    )!;
    const readings = parsed.items.flatMap((item) => (item.kind === "reading" ? [item.reading] : []));
    expect(readings.map((reading) => [reading.limitKey, reading.usedPercent, reading.resetsAt])).toEqual([
      ["antigravity.claude", 75, "2026-12-23T18:00:00.000Z"],
      ["antigravity.gemini-pro", 100, "2026-12-23T18:00:00.000Z"],
      ["antigravity.other", 87.7, null],
    ]);
    expect(parsed.idle).toEqual(["antigravity.gemini-flash"]);
    expect(readings[0]).toMatchObject({ source: { kind: "usage_poll", field: "fetchAvailableModels.claude" }, windowSeconds: null, unit: "percent_of_limit" });
    expect(readings[2]!.missing).toMatchObject({ resetsAt: "parse_error" });
    expect(parseModelQuota({ error: "nope" }, "2026-12-23T12:00:00.000Z", "gemini")).toBeNull();
  });
});

// ------------------------------------------------------------------ the poll run

const limitsOf = (accountRef: string): Array<[string, number | null]> =>
  (readBudget(home).accounts.find((account) => account.accountRef === accountRef)?.limits ?? []).map((limit) => [limit.limitKey, limit.remainingPercent]);

describe("polling the hubs", () => {
  it("asks each pooled account through api-call with $TOKEN$ and stores Claude, Codex and Antigravity readings", async () => {
    setBudgetCapture(home, true);
    addHub();
    const run = await runProxyPollers({}, { home });
    expect(run).toMatchObject({ enabled: true, skippedReason: null, refreshedCount: 1, readingsAdded: 8 });
    expect(run.outcomes).toEqual([{ id: "cliproxy-nas", label: "NAS", outcome: "polled", accounts: 4, accountsFailed: 0, readingsAdded: 8, message: null }]);

    const apiCalls = hub.calls.filter((call) => call.path === "/v0/management/api-call");
    expect(apiCalls).toHaveLength(4);
    for (const call of apiCalls) {
      expect(call).toMatchObject({ authorization: `Bearer ${KEY}`, managementKey: KEY });
      expect(call.body!.header.Authorization).toBe("Bearer $TOKEN$");
    }
    const byIndex = (index: string) => apiCalls.find((call) => call.body!.authIndex === index)!.body!;
    expect(byIndex("idx-claude-a")).toEqual({
      authIndex: "idx-claude-a",
      method: "GET",
      url: "https://api.anthropic.com/api/oauth/usage",
      header: { Authorization: "Bearer $TOKEN$", "anthropic-beta": "oauth-2025-04-20", Accept: "application/json" },
    });
    expect(byIndex("idx-codex")).toEqual({
      authIndex: "idx-codex",
      method: "GET",
      url: "https://chatgpt.com/backend-api/wham/usage",
      header: { Authorization: "Bearer $TOKEN$", Accept: "application/json", "ChatGPT-Account-Id": "acct-carol-SECRET" },
    });
    expect(byIndex("idx-anti")).toEqual({
      authIndex: "idx-anti",
      method: "POST",
      url: "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
      header: { Authorization: "Bearer $TOKEN$", "Content-Type": "application/json", Accept: "application/json" },
      data: JSON.stringify({ project: "proj-42" }),
    });

    const [status] = proxySourcesStatus(home);
    expect(status).toMatchObject({ id: "cliproxy-nas", label: "NAS", url: hub.url, enabled: true, hasKey: true, lastError: null });
    expect(status!.lastCheckedAt).not.toBeNull();
    expect(status!.accounts.map((account) => [account.label, account.provider, account.status, account.limitsCount, account.error])).toEqual([
      ["NAS · Claude #1", "claude", "ok", 2, null],
      ["NAS · Claude #2", "claude", "ok", 2, null],
      ["NAS · Codex #1", "codex", "ok", 2, null],
      ["NAS · Team Ultra", "antigravity", "ok", 3, null],
      ["NAS · qwen #1", "qwen", "unsupported", 0, null],
    ]);
    const [claude, , codex, antigravity] = status!.accounts;
    expect(antigravity).toMatchObject({ idle: ["antigravity.gemini-flash"], unavailable: true });

    // The store: each pooled account under its own ref and the provider its limits belong to.
    const budget = readBudget(home);
    const stored = budget.accounts.filter((account) => account.accountRef.startsWith("cliproxy-nas-"));
    expect(stored.map((account) => account.provider).sort()).toEqual(["anthropic", "anthropic", "google", "openai"]);
    expect(limitsOf(claude!.accountRef)).toEqual([
      ["five_hour", 63],
      ["seven_day", 39],
    ]);
    expect(limitsOf(codex!.accountRef)).toEqual([
      ["codex.primary", 79],
      ["codex.secondary", 56],
    ]);
    expect(limitsOf(antigravity!.accountRef)).toEqual([
      ["antigravity.claude", 40],
      ["antigravity.gemini-pro", 75],
    ]);
    const sample = stored.find((account) => account.accountRef === claude!.accountRef)!.limits[0]!.latestSample!;
    expect(sample.source.kind).toBe("usage_poll");

    expect(mode(proxyStatePath(home))).toBe(0o600);
    expectNoSecrets(stateText(), logText(), JSON.stringify(run));
    expect(logText()).toContain('"cliproxy":[{"source":"cliproxy-nas","outcome":"polled"');
  });

  it("uses the newer hub's api-call path first once the list came from /v8", async () => {
    setBudgetCapture(home, true);
    addHub();
    hub.mode = "v8";
    const run = await runProxyPollers({}, { home });
    expect(run.outcomes[0]).toMatchObject({ outcome: "polled", accounts: 4, accountsFailed: 0 });
    expect(hub.calls.filter((call) => call.path.endsWith("/api-call")).every((call) => call.path === "/v8/management/api-call")).toBe(true);
  });

  it("the schedule asks nobody while capture is off; Refresh does, and livePolling is never needed", async () => {
    addHub();
    const scheduled = await collection.collectBudgetNow({}, { home });
    expect(scheduled.proxies).toMatchObject({ enabled: false, skippedReason: "capture_disabled", outcomes: [], readingsAdded: 0 });
    expect(hub.calls).toEqual([]);

    const manual = await collection.collectBudgetNow({ manual: true }, { home });
    expect(manual.poll).toMatchObject({ enabled: false });
    expect(manual.proxies).toMatchObject({ enabled: true, refreshedCount: 1, readingsAdded: 8 });

    setBudgetCapture(home, true);
    expect(readConfig(home).config.telemetry.livePolling).toBeUndefined();
    removeDir(proxyStatePath(home));
    hub.claudeUsed = 52;
    const collected = await collection.collectBudgetNow({}, { home });
    expect(collected.poll).toMatchObject({ enabled: false, skippedReason: "live_polling_off" });
    expect(collected.proxies).toMatchObject({ enabled: true, refreshedCount: 1 });
    expect(collected.proxies.readingsAdded).toBeGreaterThan(0);
  });

  it("does not ask a hub again inside the floor, and skips a disabled hub", async () => {
    setBudgetCapture(home, true);
    const { id } = addHub();
    await runProxyPollers({ manual: true }, { home });
    hub.calls.length = 0;
    const again = await runProxyPollers({ manual: true }, { home });
    expect(again.outcomes).toEqual([expect.objectContaining({ outcome: "fresh", readingsAdded: 0 })]);
    expect(again.refreshedCount).toBe(0);
    expect(hub.calls).toEqual([]);

    saveProxySource(home, { id, enabled: false });
    removeDir(proxyStatePath(home));
    expect((await runProxyPollers({ manual: true }, { home })).outcomes).toEqual([]);
    expect(hub.calls).toEqual([]);
  });

  it("reports a wrong key as the hub's error, keeps what it knew, and asks again at once when the key is fixed", async () => {
    setBudgetCapture(home, true);
    const { id } = addHub();
    await runProxyPollers({}, { home });
    saveProxySource(home, { id, managementKey: "MGMT-SECRET-wrong" });
    removeDir(proxyStatePath(home));
    const failed = await runProxyPollers({ manual: true }, { home });
    expect(failed.outcomes[0]).toMatchObject({ outcome: "failed", readingsAdded: 0 });
    expect(failed.outcomes[0]!.message).toContain("turned down the management key");
    expect(failed.sources[0]).toMatchObject({ lastErrorCode: "rejected", hasKey: true });
    expectNoSecrets(stateText(), logText(), JSON.stringify(failed));

    saveProxySource(home, { id, managementKey: KEY });
    const fixed = await runProxyPollers({ manual: true }, { home });
    expect(fixed.outcomes[0]).toMatchObject({ outcome: "polled", accounts: 4 });
    expect(fixed.sources[0]!.lastError).toBeNull();
  });

  it("one account's provider failing is that account's error, never the hub's, and a 429 waits for its Retry-After", async () => {
    setBudgetCapture(home, true);
    addHub();
    hub.upstream = { "idx-codex": { status: 401 }, "idx-anti": { status: 429, header: { "Retry-After": ["120"] } } };
    const run = await runProxyPollers({}, { home });
    expect(run.outcomes[0]).toMatchObject({ outcome: "polled", accounts: 4, accountsFailed: 2, readingsAdded: 4 });
    const accounts = run.sources[0]!.accounts;
    const codex = accounts.find((account) => account.provider === "codex")!;
    const antigravity = accounts.find((account) => account.provider === "antigravity")!;
    expect(codex).toMatchObject({ status: "error", errorCode: "rejected", retryAt: null });
    expect(codex.error).toContain("Sign that account in again on the hub");
    expect(antigravity).toMatchObject({ status: "error", errorCode: "rate_limited" });
    expect(Date.parse(antigravity.retryAt!) - Date.now()).toBeGreaterThan(100_000);
    // The upstream's own body (which here quotes a token) is never read into anything kept.
    expectNoSecrets(stateText(), logText(), JSON.stringify(run));

    // Past the hub's floor, the rate-limited account is still left alone; the rejected one is asked again.
    hub.upstream = {};
    hub.calls.length = 0;
    const later = new Date(Date.now() + 61_000).toISOString();
    const next = await runProxyPollers({ manual: true }, { home, now: () => later });
    const asked = hub.calls.filter((call) => call.path.endsWith("/api-call")).map((call) => call.body!.authIndex);
    expect(asked).toContain("idx-codex");
    expect(asked).not.toContain("idx-anti");
    expect(next.sources[0]!.accounts.find((account) => account.provider === "antigravity")).toMatchObject({ status: "error", errorCode: "rate_limited" });
  });

  it("stores nothing when the hub is removed while it is being asked", async () => {
    setBudgetCapture(home, true);
    const { id } = addHub({ label: "Gone" });
    const slowFetch: typeof fetch = async (input, init) => {
      const response = await fetch(input, init);
      if (String(input).endsWith("/auth-files")) deleteProxySource(home, id);
      return response;
    };
    const run = await runProxyPollers({}, { home, fetch: slowFetch });
    expect(run.readingsAdded).toBe(0);
    expect(run.sources).toEqual([]);
    expect(readBudget(home).accounts.filter((account) => account.accountRef.startsWith("cliproxy-gone-"))).toEqual([]);
  });

  it("testProxyConnection uses the saved key only for the saved address", async () => {
    const { id } = addHub();
    expect(await testProxyConnection(home, { id })).toMatchObject({ ok: true });
    await expect(testProxyConnection(home, { id, url: "http://203.0.113.9:8317" })).rejects.toThrow(/enter the management key again/);
    await expect(testProxyConnection(home, { url: hub.url })).rejects.toThrow(/management key/);
    await expect(testProxyConnection(home, { id: "cliproxy-nope" })).rejects.toThrow(/No CLIProxyAPI hub/);
    expect(await testProxyConnection(home, { url: hub.url, managementKey: KEY, label: "Typed" })).toMatchObject({ ok: true });
    expect(hub.calls.every((call) => call.managementKey === KEY)).toBe(true);
  });
});

// ------------------------------------------------------------------ HTTP

describe("the /api/budget/proxies routes", () => {
  it("save, list, test, refresh and delete, never returning the key", async () => {
    const saved = await api("/api/budget/proxies/save", { body: { label: "NAS", url: hub.url, managementKey: KEY } });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ id: "cliproxy-nas", label: "NAS", url: hub.url, enabled: true, hasKey: true, lastCheckedAt: null, lastError: null, accounts: [] });
    expect(mode(join(home, "secrets", "cliproxy-nas.key"))).toBe(0o600);

    const tested = await api("/api/budget/proxies/test", { body: { id: "cliproxy-nas" } });
    expect(tested.body).toMatchObject({ ok: true, providers: expect.arrayContaining([{ provider: "claude", name: "Claude", count: 2, supported: true }]) });
    const typed = await api("/api/budget/proxies/test", { body: { url: hub.url, managementKey: "MGMT-SECRET-wrong" } });
    expect(typed.body).toMatchObject({ ok: false, errorCode: "rejected" });

    const refreshed = await api("/api/budget/proxies/refresh", { body: {} });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body).toMatchObject({ refreshedCount: 1, readingsAdded: 8 });
    expect(refreshed.body.sources[0].accounts).toHaveLength(5);

    const listed = await api("/api/budget/proxies");
    expect(listed.body.sources).toHaveLength(1);
    expect(listed.body.sources[0]).toMatchObject({ id: "cliproxy-nas", hasKey: true });
    expect(listed.body.sources[0].accounts.map((account: { provider: string }) => account.provider)).toEqual(["claude", "claude", "codex", "antigravity", "qwen"]);

    // The Usage page's read: the hubs, and every pooled account among the plan limits.
    const usage = await api("/api/usage");
    expect(usage.body.proxySources).toEqual(listed.body.sources);
    const refs = listed.body.sources[0].accounts.filter((account: { status: string }) => account.status === "ok").map((account: { accountRef: string }) => account.accountRef);
    expect(usage.body.planLimits.accounts.map((account: { accountRef: string }) => account.accountRef)).toEqual(expect.arrayContaining(refs));
    const budget = await api("/api/budget");
    expect(budget.body.accounts.filter((account: { accountRef: string }) => account.accountRef.startsWith("cliproxy-nas-"))).toHaveLength(4);

    const edited = await api("/api/budget/proxies/save", { body: { id: "cliproxy-nas", label: "Home NAS", enabled: false } });
    expect(edited.body).toMatchObject({ id: "cliproxy-nas", label: "Home NAS", enabled: false, hasKey: true });
    expect(readProxyKey(home, "cliproxy-nas")).toBe(KEY);

    expectNoSecrets(saved.text, tested.text, typed.text, refreshed.text, listed.text, usage.text, budget.text, edited.text);

    const deleted = await api("/api/budget/proxies/delete", { body: { id: "cliproxy-nas" } });
    expect(deleted.body).toEqual({ removed: true, sources: [] });
    expect(existsSync(join(home, "secrets", "cliproxy-nas.key"))).toBe(false);
    expect((await api("/api/usage")).body.proxySources).toEqual([]);
  });

  it("the Usage page's Refresh polls the hubs too", async () => {
    await api("/api/budget/proxies/save", { body: { label: "NAS", url: hub.url, managementKey: KEY } });
    const refreshed = await api("/api/budget/collection/refresh", { body: {} });
    expect(refreshed.body.collect.proxies).toMatchObject({ enabled: true, refreshedCount: 1 });
    expect(refreshed.body.collect.proxies.outcomes[0]).toMatchObject({ id: "cliproxy-nas", outcome: "polled", accounts: 4 });
    expectNoSecrets(refreshed.text);
  });

  // A store refusal answers 409 with code `validation`, as the capture and binding writes do.
  it("refuses bad input and changes nothing", async () => {
    for (const body of [{ label: "NAS", url: "ftp://nas", managementKey: KEY }, { label: "NAS", url: hub.url }, { label: "", url: hub.url, managementKey: KEY }, { id: "cliproxy-nope", label: "X" }, { label: "NAS", url: hub.url, managementKey: 7 }]) {
      const res = await api("/api/budget/proxies/save", { body });
      expect(res.status, JSON.stringify(body).replace(KEY, "…")).toBe(409);
      expect(res.body.code).toBe("validation");
    }
    expect((await api("/api/budget/proxies/delete", { body: {} })).status).toBe(409);
    expect((await api("/api/budget/proxies/refresh", { body: { id: "cliproxy-nope" } })).status).toBe(409);
    expect((await api("/api/budget/proxies/test", { body: { url: hub.url } })).status).toBe(409);
    const malformed = await fetch(`${origin}/api/budget/proxies/save`, { method: "POST", headers: { "x-staple-token": ui.token, "content-type": "application/json" }, body: "[1]" });
    expect(malformed.status).toBe(400);
    expect(listProxySources(home)).toEqual([]);
    expect(existsSync(join(home, "secrets", "cliproxy-nas.key"))).toBe(false);
  });

  it("every write is POST-only and refuses a foreign Origin; the read is GET-only", async () => {
    for (const route of ["save", "delete", "test", "refresh"]) {
      const foreign = await api(`/api/budget/proxies/${route}`, { body: { label: "NAS", url: hub.url, managementKey: KEY }, origin: "http://100.90.235.4:4440" });
      expect(foreign.status, route).toBe(403);
      expect(foreign.body.detail.reason).toBe("cross_origin");
      expect((await api(`/api/budget/proxies/${route}`)).status, route).toBe(405);
    }
    expect((await api("/api/budget/proxies", { body: {} })).status).toBe(405);
    expect(listProxySources(home)).toEqual([]);
    expect(hub.calls).toEqual([]);
  });
});

it("keeps account mappings machine-local, checks auth and validates writes", async () => {
  const path = "/api/analytics/account-mappings";
  const identity = { providerId: "openai", accountId: "seat" };
  const body = { ...identity, costAccountId: "shared", billingMode: "pay_as_you_go", label: "Work" };
  expect((await fetch(origin + path, { method: "POST", body: JSON.stringify(body) })).status).toBe(401);
  expect((await api(path, { origin: "https://foreign.example", body })).status).toBe(403);
  const remote = await fetch(origin + path, { headers: { "x-staple-token": ui.token, "x-forwarded-for": "192.0.2.1" } });
  expect(remote.status).toBe(403);
  expect((await remote.json()).detail?.reason).toBe("local_only");
  expect((await api(path, { body: { ...body, billingMode: "wrong" } })).status).toBe(409);
  const before = (await api(path)).body.accounts;
  expect(before).not.toContainEqual(expect.objectContaining(identity));
  expect((await api(path, { body })).status).toBe(200);
  expect((await api(path)).body.accounts).toContainEqual(expect.objectContaining(body));
  expect((await api(path, { body: { ...identity, delete: true } })).body.accounts).toEqual(before);
  expect(hub.calls).toHaveLength(0);
});
