/**
 * `GET /api/usage`'s read model beyond the hooks: how plan-limit accounts are named (never a raw
 * ref or an email) and when turn counts are counts rather than unknowns.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAnalyticsUsage } from "../src/core/analytics/usage-reader.js";
import { Hub } from "../src/core/hub.js";
import { deleteAccountMapping, readUsageAccountsWithMappings, upsertAccountMapping } from "../src/core/telemetry/account-mappings.js";
import { recordDelivery } from "../src/core/hook-health.js";
import { applyHookPlan, planHookChange } from "../src/core/hook-manager.js";
import { HOOK_PROVIDERS } from "../src/core/run-hook-providers.js";
import { recordAgentTurn } from "../src/core/telemetry/agent-turns.js";
import { setBudgetCapture } from "../src/core/telemetry/budget-config.js";
import { proxyStatePath, proxySourcesStatus, type ProxySourceStatus } from "../src/core/telemetry/polling/cliproxy-run.js";
import { proxyAccountsOf } from "../src/core/telemetry/polling/cliproxy.js";
import { saveProxySource } from "../src/core/telemetry/proxy-sources.js";
import type { BudgetView } from "../src/core/telemetry/read-budget.js";
import { planLabelOf, readUsage, withAccountDisplay } from "../src/core/telemetry/read-usage.js";
import { removeDir, tempDir } from "./fixtures/characterize-support.js";

let root: string;
let userHome: string;
let home: string;

beforeEach(() => {
  root = tempDir("usage-plan-accounts");
  userHome = join(root, "user");
  home = join(userHome, ".staple");
  mkdirSync(home, { recursive: true });
  vi.stubEnv("HOME", userHome);
  vi.stubEnv("STAPLE_HOME", home);
  for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "ANTIGRAVITY_GEMINI_DIR", "GEMINI_DIR", "GEMINI_HOME"]) vi.stubEnv(key, "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  removeDir(root);
});

const budget = (accounts: Array<{ provider: string | null; accountRef: string }>): BudgetView =>
  ({
    asOf: "2026-12-24T01:00:00.000Z",
    budgetCapture: true,
    reserve: { percent: 20, source: "provisional_default", note: null },
    pressureRule: { provisional: true, unsafeAtRatio: 1, note: "" },
    accounts: accounts.map((account) => ({ ...account, bound: false, limits: [], missing: {} })),
  }) as unknown as BudgetView;

const account = (accountRef: string, name: string, provider: string, ordinal?: number): ProxySourceStatus["accounts"][number] => ({
  accountRef,
  label: `NAS · ${name}`,
  ...(ordinal === undefined ? {} : { name, ordinal }),
  provider,
  status: "ok",
  limitsCount: 2,
  idle: [],
  error: null,
  errorCode: null,
  unavailable: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  retryAt: null,
});

const HUB: ProxySourceStatus = {
  id: "cliproxy-nas",
  kind: "cliproxy",
  label: "NAS",
  url: "http://100.64.0.1:8317",
  enabled: true,
  hasKey: true,
  lastCheckedAt: "2026-12-24T00:59:00.000Z",
  lastSuccessAt: "2026-12-24T00:59:00.000Z",
  lastError: null,
  lastErrorCode: null,
  accounts: [account("cliproxy-nas-claude-21c727b8", "Claude #1", "claude", 1), account("cliproxy-nas-codex-b15280ab", "Work seat", "codex", 1)],
};

describe("plan-limit account display", () => {
  it("names a pooled account by the hub's state, with provider, hub and ordinal, never its ref", () => {
    const [claude, codex] = withAccountDisplay(
      budget([
        { provider: "anthropic", accountRef: "cliproxy-nas-claude-21c727b8" },
        { provider: "openai", accountRef: "cliproxy-nas-codex-b15280ab" },
      ]),
      [HUB],
    ).accounts;
    expect(claude!.display).toEqual({
      label: "Claude #1",
      providerLabel: "Claude",
      family: "claude",
      sourceKind: "cliproxy",
      sourceId: "cliproxy-nas",
      sourceLabel: "NAS",
      ordinal: 1,
      listed: true,
      duplicateOf: null,
      planLabel: null,
    });
    expect(codex!.display).toMatchObject({ label: "Work seat", providerLabel: "Codex", family: "codex", ordinal: 1 });
  });

  it("says a sign-in the hub stopped listing (or a removed hub's) is no longer listed, by its ref's shape", () => {
    const [gone, removedHub] = withAccountDisplay(
      budget([
        { provider: "anthropic", accountRef: "cliproxy-nas-claude-6dc5e95c" },
        { provider: "openai", accountRef: "cliproxy-lab-box-codex-bd499633" },
      ]),
      [HUB],
    ).accounts;
    expect(gone!.display).toEqual({
      label: "Claude account",
      providerLabel: "Claude",
      family: "claude",
      sourceKind: "cliproxy",
      sourceId: "cliproxy-nas",
      sourceLabel: "NAS",
      ordinal: null,
      listed: false,
      duplicateOf: null,
      planLabel: null,
    });
    expect(removedHub!.display).toMatchObject({ label: "Codex account", sourceId: "cliproxy-lab-box", sourceLabel: "lab-box", listed: false });
  });

  it("names a local account by its own ref, on this computer", () => {
    const [local] = withAccountDisplay(budget([{ provider: "anthropic", accountRef: "claude-max" }]), [HUB]).accounts;
    expect(local!.display).toEqual({
      label: "claude-max",
      providerLabel: "Claude",
      family: null,
      sourceKind: "local",
      sourceId: null,
      sourceLabel: "This computer",
      ordinal: null,
      listed: true,
      duplicateOf: null,
      planLabel: null,
    });
  });

  it("keeps each pooled account's name and ordinal apart from the hub's label, and never an email", () => {
    const accounts = proxyAccountsOf({ id: "cliproxy-nas", label: "NAS", url: "http://h" }, [
      { name: "claude-a@example.com.json", provider: "claude", label: "a@example.com", auth_index: "1" },
      { name: "claude-b.json", provider: "claude", label: "Team Max", auth_index: "2" },
      { name: "codex-c.json", provider: "codex", auth_index: "3" },
    ]);
    expect(accounts.map(({ label, name, ordinal, provider }) => ({ label, name, ordinal, provider }))).toEqual([
      { label: expect.stringMatching(/^NAS · /), name: expect.any(String), ordinal: 1, provider: "claude" },
      { label: expect.stringMatching(/^NAS · /), name: expect.any(String), ordinal: 2, provider: "claude" },
      { label: "NAS · Codex #1", name: "Codex #1", ordinal: 1, provider: "codex" },
    ]);
    const claudeNames = accounts.filter((entry) => entry.provider === "claude").map((entry) => entry.name);
    expect(claudeNames).toContain("Team Max");
    expect(claudeNames.find((name) => name !== "Team Max")).toMatch(/^Claude #[12]$/);
    expect(JSON.stringify(accounts)).not.toContain("@");
  });

  it("marks the same subscription signed in twice (one ChatGPT account, or one email) as a duplicate, keeping neither id", () => {
    const accounts = proxyAccountsOf({ id: "cliproxy-nas", label: "NAS", url: "http://h" }, [
      { name: "codex-1.json", provider: "codex", email: "same@example.com", id_token: { chatgpt_account_id: "acct-1" }, auth_index: "1" },
      { name: "codex-2.json", provider: "codex", email: "same@example.com", id_token: { chatgpt_account_id: "acct-1" }, auth_index: "2" },
      { name: "codex-3.json", provider: "codex", email: "same@example.com", id_token: { chatgpt_account_id: "acct-team" }, auth_index: "3" },
      { name: "claude-1.json", provider: "claude", email: "A@example.com", auth_index: "4" },
      { name: "claude-2.json", provider: "claude", email: "a@example.com", auth_index: "5" },
    ]);
    const codex = accounts.filter((entry) => entry.provider === "codex");
    const claude = accounts.filter((entry) => entry.provider === "claude");
    expect(codex.filter((entry) => entry.duplicateOf !== null)).toHaveLength(1);
    expect(codex.find((entry) => entry.duplicateOf !== null)!.duplicateOf).toBe(codex.find((entry) => entry.duplicateOf === null && entry.authIndex !== "3")!.accountRef);
    expect(claude.map((entry) => entry.duplicateOf)).toEqual([null, claude[0]!.accountRef]);
    const { chatgptAccountId: _id, ...shown } = codex[0]!;
    expect(JSON.stringify(shown)).not.toMatch(/acct-|@/);
  });

  it("names a reported plan tier in words, and an unknown one not at all", () => {
    const tiered = budget([{ provider: "openai", accountRef: "cliproxy-nas-codex-b15280ab" }]);
    (tiered.accounts[0] as { limits: unknown[] }).limits = [{ limitKey: "codex.primary", window: { planTier: "prolite" } }];
    expect(withAccountDisplay(tiered, [HUB]).accounts[0]!.display!.planLabel).toBe("Pro Lite");
    expect([planLabelOf("plus"), planLabelOf("default_claude_max_20x"), planLabelOf("mystery_tier_9"), planLabelOf(null)]).toEqual(["Plus", "Max 20x", null, null]);
  });

  it("gives a hub state file written before names were kept the same name and ordinal", () => {
    const saved = saveProxySource(home, { label: "NAS", url: "http://100.64.0.1:8317", managementKey: "test-key" });
    mkdirSync(join(home, "telemetry"), { recursive: true });
    const old = [account("cliproxy-nas-claude-1", "Claude #1", "claude"), account("cliproxy-nas-claude-2", "Claude #2", "claude"), account("cliproxy-nas-codex-3", "Codex #1", "codex")];
    writeFileSync(proxyStatePath(home), JSON.stringify({ version: 1, sources: { [saved.id]: { url: saved.url, lastCheckedAt: null, lastSuccessAt: null, error: null, accounts: old } } }));

    const [hub] = proxySourcesStatus(home);
    expect(hub!.accounts.map(({ name, ordinal }) => ({ name, ordinal }))).toEqual([
      { name: "Claude #1", ordinal: 1 },
      { name: "Claude #2", ordinal: 2 },
      { name: "Codex #1", ordinal: 1 },
    ]);
    expect(JSON.stringify(hub)).not.toContain("test-key");
  });
});

describe("turn counts", () => {
  function installClaude(): string {
    mkdirSync(join(userHome, ".claude"), { recursive: true });
    const env = { ...process.env, HOME: userHome };
    applyHookPlan(planHookChange({ provider: "claude", action: "install", mode: "observe", home, env, staple: "staple" }), { home, env, staple: "staple", runProbe: false });
    return /--observe ([a-f0-9]{32})/.exec(readFileSync(join(userHome, ".claude", "settings.json"), "utf8"))![1]!;
  }
  const claude = () => readUsage(home, { env: { ...process.env, HOME: userHome } }).agents.find((agent) => agent.harness === "claude_code")!;

  it("are unknown, not 0, when the hook delivered a turn the turn log does not have", () => {
    setBudgetCapture(home, true);
    recordDelivery(HOOK_PROVIDERS.claude!, installClaude(), undefined, home);

    const agent = claude();
    expect(agent).toMatchObject({ turns7d: 0, turnsMeasured: false });
    expect(agent.measurementNote).toContain("Reinstall staple");
  });

  it("are counts when the delivery's turn was logged", () => {
    setBudgetCapture(home, true);
    recordDelivery(HOOK_PROVIDERS.claude!, installClaude(), undefined, home);
    recordAgentTurn(home, { harness: "claude_code", sessionRef: "0123456789abcdef", source: "hook", endedAt: new Date().toISOString() });

    expect(claude()).toMatchObject({ turns7d: 1, turnsMeasured: true });
  });

  it("are unknown while usage tracking is off, which stops the turn log", () => {
    setBudgetCapture(home, false);
    recordDelivery(HOOK_PROVIDERS.claude!, installClaude(), undefined, home);

    const agent = claude();
    expect(agent.turnsMeasured).toBe(false);
    expect(agent.measurementNote).toContain("tracking is off");
  });

  it("are a counted 0 for a configured hook that has not delivered yet", () => {
    setBudgetCapture(home, true);
    installClaude();

    expect(claude()).toMatchObject({ turns7d: 0, turnsMeasured: true });
  });
});

it("maps duplicate sign-ins to one local subscription and keeps provider identities separate", () => {
  const source = saveProxySource(home, { label: "NAS", url: "http://100.64.0.1:8317", managementKey: "test-key" });
  mkdirSync(join(home, "telemetry"), { recursive: true });
  const first = account("cliproxy-nas-claude-11111111", "Claude #1", "claude");
  const second = { ...account("cliproxy-nas-claude-22222222", "Claude #2", "claude"), duplicateOf: first.accountRef };
  writeFileSync(proxyStatePath(home), JSON.stringify({ version: 1, sources: { [source.id]: {
    url: source.url, lastCheckedAt: null, lastSuccessAt: null, error: null, accounts: [first, second],
  } } }));
  const hub = Hub.openAt(home);
  try {
    setBudgetCapture(home, true);
    const identity = { providerId: "anthropic", accountId: second.accountRef };
    const read = () => readUsageAccountsWithMappings(hub.db);
    expect(read()).toMatchObject([{ accountId: first.accountRef, label: "Claude #1", billingMode: "unclassified", aliases: [second.accountRef] }]);
    upsertAccountMapping(hub.db, { ...identity, billingMode: "subscription", costAccountId: "plan", label: "Design" });
    expect(read()).toMatchObject([{ accountId: first.accountRef, billingMode: "subscription", costAccountId: "plan", label: "Design" }]);
    for (const seat of [first, second]) {
      hub.db.prepare(`INSERT INTO usage_requests(request_key,harness,session_ref,observed_at,source,provider_id,account_id,total_tokens)
        VALUES (?,'claude_code','session','2026-12-07T12:00:00.000Z','host','anthropic',?,100)`).run(seat.accountRef, seat.accountRef);
    }
    const usage = readAnalyticsUsage(hub.db, { from: "2026-12-07", to: "2026-12-07", tz: "UTC" });
    expect(usage.groups).toMatchObject([{ costAccountId: "plan", billingMode: "subscription", capturedRequests: 2, tokens: 200 }]);
    upsertAccountMapping(hub.db, { ...identity, accountId: first.accountRef, billingMode: "free" });
    expect(read()).toMatchObject([{ billingMode: "free", costAccountId: null }]);
    upsertAccountMapping(hub.db, { ...identity, providerId: "other", billingMode: "free" });
    expect(read()).toHaveLength(2);
    deleteAccountMapping(hub.db, identity);
    expect(read().find(row => row.providerId === "anthropic")?.billingMode).toBe("unclassified");
    expect(hub.db.prepare("SELECT provider_id FROM analytics_account_mappings").all()).toEqual([{ provider_id: "other" }]);
  } finally { hub.close(); }
});

it("resolves duplicateOf chains transitively and ignores cycles and dangling targets", () => {
  const source = saveProxySource(home, { label: "NAS", url: "http://100.64.0.1:8317", managementKey: "test-key" });
  mkdirSync(join(home, "telemetry"), { recursive: true });
  const a = account("cliproxy-nas-claude-aaaaaaaa", "Claude A", "claude");
  const b = { ...account("cliproxy-nas-claude-bbbbbbbb", "Claude B", "claude"), duplicateOf: a.accountRef };
  const c = { ...account("cliproxy-nas-claude-cccccccc", "Claude C", "claude"), duplicateOf: b.accountRef };
  const dangling = { ...account("cliproxy-nas-claude-dddddddd", "Claude D", "claude"), duplicateOf: "cliproxy-nas-claude-deadbeef" };
  const selfLoop = { ...account("cliproxy-nas-claude-eeeeeeee", "Claude E", "claude"), duplicateOf: "cliproxy-nas-claude-eeeeeeee" };
  writeFileSync(proxyStatePath(home), JSON.stringify({ version: 1, sources: { [source.id]: {
    url: source.url, lastCheckedAt: null, lastSuccessAt: null, error: null, accounts: [a, b, c, dangling, selfLoop],
  } } }));
  const hub = Hub.openAt(home);
  try {
    setBudgetCapture(home, true);
    upsertAccountMapping(hub.db, { providerId: "anthropic", accountId: a.accountRef, billingMode: "subscription", costAccountId: "plan-a", label: "Plan A" });
    const rows = readUsageAccountsWithMappings(hub.db);
    expect(rows).toHaveLength(3);
    expect(rows.find(r => r.accountId === a.accountRef)).toMatchObject({
      label: "Plan A", billingMode: "subscription", costAccountId: "plan-a", aliases: [b.accountRef, c.accountRef],
    });
    expect(rows.find(r => r.accountId === dangling.accountRef)).toMatchObject({ label: "Claude D", aliases: [] });
    expect(rows.find(r => r.accountId === selfLoop.accountRef)).toMatchObject({ label: "Claude E", aliases: [] });
    for (const ref of [b.accountRef, c.accountRef]) {
      hub.db.prepare(`INSERT INTO usage_requests(request_key,harness,session_ref,observed_at,source,provider_id,account_id,total_tokens)
        VALUES (?,'claude_code','s','2026-12-07T12:00:00.000Z','host','anthropic',?,50)`).run(ref, ref);
    }
    const usage = readAnalyticsUsage(hub.db, { from: "2026-12-07", to: "2026-12-07", tz: "UTC" });
    expect(usage.groups).toMatchObject([{ costAccountId: "plan-a", billingMode: "subscription", capturedRequests: 2, tokens: 100 }]);
  } finally { hub.close(); }
});
