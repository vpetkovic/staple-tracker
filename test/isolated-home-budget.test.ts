import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sessionRefOf } from "../src/core/telemetry/formats.js";
import { proxyAccountsOf } from "../src/core/telemetry/polling/cliproxy.js";
import { FIXTURE_SESSION_IDS, STATUSLINE_SESSION_ID } from "./fixtures/budget-support.js";
import { removeDir, tempDir } from "./fixtures/characterize-support.js";
import { describeChanges, snapshotHome, testWrittenBudgetRows } from "./setup/isolated-home.js";

const source = { id: "cliproxy-example", kind: "cliproxy", label: "Example", url: "https://example.invalid", enabled: true };
const local = { source: "claude_code_statusline", provider: "anthropic", configDir: "~/.claude", accountRef: "local" };
const start = "2026-01-01T00:00:00.000Z";
const end = "2026-01-01T00:05:00.000Z";
const ref = proxyAccountsOf(source, [{ provider: "codex", name: "synthetic" }])[0]!.accountRef;
const account = { accountRef: ref, provider: "codex", status: "ok", lastAttemptAt: start, lastSuccessAt: start };
const fixture = sessionRefOf("claude_code", STATUSLINE_SESSION_ID);

let home: string;
let db: DatabaseSync;

beforeEach(() => {
  home = tempDir("budget-guard");
  mkdirSync(join(home, "telemetry"));
  db = new DatabaseSync(join(home, "hub.db"));
  db.exec(`
    CREATE TABLE budget_samples (provider TEXT, source_kind TEXT, account_ref TEXT, recorded_at TEXT, session_ref TEXT);
    CREATE TABLE limit_windows (provider TEXT, account_ref TEXT, created_at TEXT);
  `);
});

afterEach(() => {
  db.close();
  removeDir(home);
});

function watch(proxySources: unknown[] = [source], bindings: unknown[] = []) {
  const telemetry = { budgetCapture: true, bindings, proxySources };
  writeFileSync(join(home, "config.json"), JSON.stringify({ schemaVersion: 1, telemetry }));
  const before = snapshotHome(home, home);
  const live = { startedAt: start, endedAt: end, fixtureSessionRefs: FIXTURE_SESSION_IDS.map((id) => sessionRefOf("claude_code", id)) };
  return {
    changes: () => describeChanges(home, before, snapshotHome(home, home), live),
    leaks: () => testWrittenBudgetRows(join(home, "hub.db"), before.hub, live),
  };
}

function discover(accounts: unknown[] = [account], url = source.url, version = 1, extra: Record<string, unknown> = {}) {
  const state = { version, sources: { [source.id]: { url, accounts, lastCheckedAt: start, lastSuccessAt: start, error: null, ...extra } } };
  writeFileSync(join(home, "telemetry", "cliproxy-state.json"), JSON.stringify(state));
}

function sample(accountRef: string, at: string, kind = "usage_poll", session: string | null = null) {
  db.prepare("INSERT INTO budget_samples VALUES (?, ?, ?, ?, ?)").run(accountRef === local.accountRef ? local.provider : "openai", kind, accountRef, at, session);
}

function limit(accountRef: string, at: string) {
  db.prepare("INSERT INTO limit_windows VALUES (?, ?, ?)").run(accountRef === local.accountRef ? local.provider : "openai", accountRef, at);
}

it("accepts a poll and limit windows for a proxy account first discovered during the run", async () => {
  const guard = watch();
  sample(ref, start);
  limit(ref, start);
  sample(ref, end);
  limit(ref, end);
  discover();
  expect(await guard.changes()).toEqual([]);
});

it("rejects accounts retained after an unsuccessful refresh of yesterday's discovery", () => {
  const guard = watch();
  const yesterday = "2025-12-31T00:00:00.000Z";
  discover([{ ...account, lastAttemptAt: yesterday, lastSuccessAt: yesterday }], source.url, 1, {
    lastSuccessAt: yesterday,
    error: { code: "timeout", message: "No answer" },
  });
  sample(ref, start);
  limit(ref, end);
  expect(guard.leaks()).toEqual([`budget_samples row (unbound account ${ref})`, `limit_windows row (unbound account ${ref})`]);
});

it("rejects an account retained by a failed discovery even when its previous success is recent", () => {
  const guard = watch();
  discover([account], source.url, 1, { lastCheckedAt: end, error: { code: "rejected", message: "Unauthorized" } });
  sample(ref, end);
  limit(ref, end);
  expect(guard.leaks()).toEqual([`budget_samples row (unbound account ${ref})`, `limit_windows row (unbound account ${ref})`]);
});

it.each([true, false])("allows a poll started before the run only if it was still in progress at setup (in flight %s)", async (inFlight) => {
  const at = "2025-12-31T23:59:59.000Z";
  const lock = join(home, "telemetry", "cliproxy.lock");
  if (inFlight) writeFileSync(lock, JSON.stringify({ pid: process.pid, at }));
  const guard = watch();
  sample(ref, start);
  limit(ref, start);
  discover([{ ...account, lastAttemptAt: at, lastSuccessAt: at }], source.url, 1, { lastCheckedAt: at, lastSuccessAt: at });
  if (inFlight) rmSync(lock);
  expect(await guard.changes()).toHaveLength(inFlight ? 0 : 1);
});

it.each([true, false])("checks the state published after the poll writes its rows (confirmed %s)", async (confirmed) => {
  const guard = watch();
  const lock = join(home, "telemetry", "cliproxy.lock");
  writeFileSync(lock, JSON.stringify({ pid: process.pid, at: start }));
  sample(ref, start);
  limit(ref, start);
  const changes = guard.changes();
  await delay(25);
  // Rows committed after teardown took its snapshot belong to the next run.
  sample("late", end);
  limit("late", end);
  discover(confirmed ? [account] : []);
  rmSync(lock);
  expect(await changes).toHaveLength(confirmed ? 0 : 1);
});

it("does not confuse a local binding with the same reference under a different provider", () => {
  const guard = watch([source], [{ source: "codex_rollout", home: "~/.codex", provider: "openai", accountRef: ref }]);
  discover();
  sample(ref, start);
  limit(ref, start);
  db.exec("UPDATE budget_samples SET provider = 'anthropic'; UPDATE limit_windows SET provider = 'anthropic'");
  expect(guard.leaks()).toEqual([`budget_samples row (unbound account ${ref})`, `limit_windows row (unbound account ${ref})`]);
});

it("allows discovery and polling to take separate request budgets before publication", async () => {
  const guard = watch();
  const lock = join(home, "telemetry", "cliproxy.lock");
  writeFileSync(lock, JSON.stringify({ pid: process.pid, at: start }));
  sample(ref, start);
  limit(ref, start);
  vi.useFakeTimers({ toFake: ["performance", "setTimeout"] });
  try {
    const changes = guard.changes();
    await vi.advanceTimersByTimeAsync(17_000);
    discover();
    rmSync(lock);
    await vi.advanceTimersByTimeAsync(100);
    expect(await changes).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["account", "source"])("preserves published readings when a later %s poll fails, without excusing later writes", (failure) => {
  const guard = watch();
  sample(ref, start);
  limit(ref, start);
  mkdirSync(join(home, "logs"));
  const poll = { at: start, cliproxy: [{ source: source.id, outcome: "polled", storedCount: 1 }] };
  if (failure === "account") {
    discover([{ ...account, status: "error", lastAttemptAt: end }], source.url, 1, { lastCheckedAt: end, lastSuccessAt: end });
  } else {
    discover([account], source.url, 1, { lastCheckedAt: end, error: { code: "timeout", message: "No answer" } });
  }
  expect(guard.leaks()).toHaveLength(2);
  const log = join(home, "logs", "budget-collect.log");
  writeFileSync(log, [
    { at: start, cliproxy: [{ source: "another", outcome: "polled", storedCount: 1 }] },
    { at: start, cliproxy: [{ source: source.id, outcome: "polled", storedCount: 0 }] },
    { ...poll, at: end },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  expect(guard.leaks()).toHaveLength(2);
  writeFileSync(failure === "source" ? log + ".1" : log, JSON.stringify(poll) + "\n");
  expect(guard.leaks()).toEqual([]);
  sample(ref, end);
  limit(ref, end);
  expect(guard.leaks()).toEqual([`budget_samples row (unbound account ${ref})`, `limit_windows row (unbound account ${ref})`]);
});

it.each(["wrong provider", "malformed suffix"])("rejects both rows even with a listed account (%s)", (defect) => {
  const guard = watch();
  const accountRef = defect === "malformed suffix" ? ref.slice(0, -1) + "x" : ref;
  discover([{ ...account, accountRef }]);
  sample(accountRef, start);
  limit(accountRef, start);
  if (defect === "wrong provider") {
    db.exec("UPDATE budget_samples SET provider = 'anthropic'; UPDATE limit_windows SET provider = 'anthropic'");
  }
  expect(guard.leaks()).toEqual([`budget_samples row (unbound account ${accountRef})`, `limit_windows row (unbound account ${accountRef})`]);
});

it.each(["another-session", "first-session"])("recognizes the attempt-link fixture %s on local and proxy samples", (session) => {
  const guard = watch([source], [local]);
  discover();
  const hash = sessionRefOf("claude_code", session);
  sample(ref, start, "usage_poll", hash);
  sample(local.accountRef, end, "claude_code_statusline", hash);
  expect(guard.leaks()).toEqual(["budget_samples row (a fixture session)", "budget_samples row (a fixture session)"]);
});

it("keeps local status lines and polls valid and ignores rows below the snapshot high water", async () => {
  sample("unknown", start);
  limit("unknown", start);
  const guard = watch([], [local]);
  sample(local.accountRef, start, "claude_code_statusline");
  sample(local.accountRef, end);
  limit(local.accountRef, end);
  expect(await guard.changes()).toEqual([]);
});

it.each([
  { reason: "removed source", sources: [] },
  { reason: "disabled source", sources: [{ ...source, enabled: false }] },
  { reason: "invalid source", sources: [{ ...source, kind: "other" }] },
  { reason: "changed URL", url: "https://old.invalid" },
  { reason: "unknown state version", version: 2 },
  { reason: "unlisted account of the same proxy", accounts: [{ ...account, accountRef: proxyAccountsOf(source, [{ provider: "codex", name: "other" }])[0]!.accountRef }] },
  { reason: "never successfully polled", accounts: [{ ...account, status: "error", lastSuccessAt: null }] },
  { reason: "invalid success timestamp", accounts: [{ ...account, lastSuccessAt: "not a date" }] },
  { reason: "success after teardown", accounts: [{ ...account, lastSuccessAt: "2026-01-01T00:05:01.000Z" }] },
  { reason: "unsupported provider normalized to a known name", accounts: [{ ...account, status: "unsupported", lastSuccessAt: null }] },
  { reason: "failed account with a retained timestamp", accounts: [{ ...account, status: "error" }] },
  { reason: "mismatched provider", accounts: [{ ...account, provider: "claude" }] },
  { reason: "damaged account list", accounts: [null, { accountRef: 42 }] },
])("rejects both rows for a stale or unknown account ($reason)", ({ sources, accounts, url, version }) => {
  const guard = watch(sources);
  discover(accounts, url, version);
  sample(ref, start);
  limit(ref, end);
  expect(guard.leaks()).toEqual([`budget_samples row (unbound account ${ref})`, `limit_windows row (unbound account ${ref})`]);
});

it("does not let discovery excuse other sources or fixture sessions", () => {
  const guard = watch([source], [local]);
  discover();
  sample(ref, start, "claude_code_statusline");
  sample(ref, start, "codex_rollout");
  sample(ref, start, "usage_poll", fixture);
  sample(local.accountRef, end, "claude_code_statusline", fixture);
  expect(guard.leaks()).toEqual([
    `budget_samples row (unbound account ${ref})`,
    "budget_samples row (source codex_rollout)",
    "budget_samples row (a fixture session)",
    "budget_samples row (a fixture session)",
  ]);
});

it.each(["2025-12-31T23:59:59.999Z", "2026-01-01T00:05:00.001Z"])("rejects proxy rows just outside the run at %s", (at) => {
  const guard = watch();
  discover();
  sample(ref, at);
  limit(ref, at);
  expect(guard.leaks()).toEqual([`budget_samples row (recorded_at ${at} outside the run)`, `limit_windows row (created_at ${at} outside the run)`]);
});
