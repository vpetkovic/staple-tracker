import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { sessionRefOf } from "../src/core/telemetry/formats.js";
import { proxyAccountsOf } from "../src/core/telemetry/polling/cliproxy.js";
import { STATUSLINE_SESSION_ID } from "./fixtures/budget-support.js";
import { removeDir, tempDir } from "./fixtures/characterize-support.js";
import { boundAccountsIn, describeChanges, snapshotHome, testWrittenBudgetRows } from "./setup/isolated-home.js";

const source = { id: "cliproxy-example", kind: "cliproxy", label: "Example", url: "https://example.invalid", enabled: true };
const account = proxyAccountsOf(source, [{ provider: "codex", name: "synthetic" }])[0]!;
const ref = account.accountRef;
const local = { source: "claude_code_statusline", provider: "anthropic", configDir: "~/.claude", accountRef: "local" };
const start = "2026-01-01T00:00:00.000Z";
const end = "2026-01-01T00:05:00.000Z";
const fixture = sessionRefOf("claude_code", STATUSLINE_SESSION_ID);

let home: string;
let db: DatabaseSync;

beforeEach(() => {
  home = tempDir("budget-guard");
  mkdirSync(join(home, "telemetry"));
  db = new DatabaseSync(join(home, "hub.db"));
  db.exec(`
    CREATE TABLE budget_samples (source_kind TEXT, account_ref TEXT, recorded_at TEXT, session_ref TEXT);
    CREATE TABLE limit_windows (account_ref TEXT, created_at TEXT);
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
  const live = { boundAccounts: boundAccountsIn(home), startedAt: start, endedAt: end, fixtureSessionRefs: [fixture] };
  return {
    changes: () => describeChanges(home, before, snapshotHome(home, home), live),
    leaks: () => testWrittenBudgetRows(join(home, "hub.db"), before.hub, live),
  };
}

function discover(accounts: unknown[] = [account], url = source.url, version = 1) {
  const state = { version, sources: { [source.id]: { url, accounts } } };
  writeFileSync(join(home, "telemetry", "cliproxy-state.json"), JSON.stringify(state));
}

function sample(accountRef: string, at: string, kind = "usage_poll", session: string | null = null) {
  db.prepare("INSERT INTO budget_samples VALUES (?, ?, ?, ?)").run(kind, accountRef, at, session);
}

function limit(accountRef: string, at: string) {
  db.prepare("INSERT INTO limit_windows VALUES (?, ?)").run(accountRef, at);
}

it("accepts a poll and limit windows for a proxy account first discovered during the run", () => {
  const guard = watch();
  sample(ref, start);
  limit(ref, start);
  sample(ref, end);
  limit(ref, end);
  discover();
  expect(guard.changes()).toEqual([]);
});

it("keeps local status lines and polls valid and ignores rows below the snapshot high water", () => {
  sample("unknown", start);
  limit("unknown", start);
  const guard = watch([], [local]);
  sample(local.accountRef, start, "claude_code_statusline");
  sample(local.accountRef, end);
  limit(local.accountRef, end);
  expect(guard.changes()).toEqual([]);
});

it.each([
  { reason: "removed source", sources: [] },
  { reason: "disabled source", sources: [{ ...source, enabled: false }] },
  { reason: "invalid source", sources: [{ ...source, kind: "other" }] },
  { reason: "changed URL", url: "https://old.invalid" },
  { reason: "unknown state version", version: 2 },
  { reason: "unlisted account of the same proxy", accounts: proxyAccountsOf(source, [{ provider: "codex", name: "other" }]) },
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
