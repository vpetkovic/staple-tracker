/**
 * The Usage page's plan-limit groups and turn honesty, as pure functions of `GET /api/usage`:
 * accounts named by their display (never a raw ref), grouped by hub, every pooled subscription
 * present, and unknown never shown as 0.
 */
import { describe, expect, it } from "vitest";
import type { ManagedHookRow, ProxyAccountStatus, ProxySourceStatus, UsageAgentActivity, UsageView } from "@/lib/telemetry-types";
import type { BudgetAccountView, BudgetLimitReading, BudgetView } from "@/lib/types";
import { agentTurns, planGroups, usageKpis, windowSpan } from "./usage-data";

const NOW = Date.parse("2026-12-24T01:15:00.000Z");

const limit = (limitKey: string, windowSeconds: number | null, remaining: number | null, observedAt: string, patch: Partial<BudgetLimitReading> = {}): BudgetLimitReading =>
  ({
    limitKey,
    status: "current",
    window: { id: `w-${limitKey}`, label: null, resetsAt: "2026-12-24T04:00:00.000Z", windowSeconds, status: "current" },
    latestSample: { id: "s", observedAt, recordedAt: observedAt, usedPercent: remaining === null ? null : 100 - remaining, source: { kind: "usage_poll", harnessVersion: null, field: "x" }, heartbeat: false },
    highWaterPercent: remaining === null ? null : 100 - remaining,
    remainingPercent: remaining,
    regressionCount: 0,
    sampleCount: 1,
    stale: false,
    missing: {},
    quality: { state: "exact", reasons: [] },
    pressure: {} as BudgetLimitReading["pressure"],
    ...patch,
  }) as BudgetLimitReading;

const hubAccount = (accountRef: string, name: string, provider: string, ordinal: number, patch: Partial<ProxyAccountStatus> = {}): ProxyAccountStatus => ({
  accountRef,
  label: `NAS · ${name}`,
  name,
  ordinal,
  provider,
  status: "ok",
  limitsCount: 2,
  idle: [],
  error: null,
  errorCode: null,
  unavailable: false,
  lastAttemptAt: "2026-12-24T01:10:00.000Z",
  lastSuccessAt: "2026-12-24T01:10:00.000Z",
  retryAt: null,
  ...patch,
});

const HUB: ProxySourceStatus = {
  id: "cliproxy-nas",
  kind: "cliproxy",
  label: "NAS",
  url: "http://100.64.0.1:8317",
  enabled: true,
  hasKey: true,
  lastCheckedAt: "2026-12-24T01:10:00.000Z",
  lastSuccessAt: "2026-12-24T01:10:00.000Z",
  lastError: null,
  lastErrorCode: null,
  accounts: [
    hubAccount("cliproxy-nas-claude-aaaaaaaa", "Claude #1", "claude", 1, { idle: ["five_hour"] }),
    hubAccount("cliproxy-nas-claude-bbbbbbbb", "Claude #2", "claude", 2),
    hubAccount("cliproxy-nas-codex-cccccccc", "Codex #1", "codex", 1),
    hubAccount("cliproxy-nas-codex-dddddddd", "Codex #2", "codex", 2, { status: "error", error: "Codex turned down the hub's sign-in for NAS · Codex #2.", errorCode: "rejected" }),
  ],
};

const planAccount = (accountRef: string, provider: string, limits: BudgetLimitReading[], display?: BudgetAccountView["display"]): BudgetAccountView => ({
  provider,
  accountRef,
  bound: false,
  limits,
  missing: {},
  ...(display ? { display } : {}),
});

const view = (accounts: BudgetAccountView[], sources: ProxySourceStatus[] = [HUB]): Pick<UsageView, "planLimits" | "proxySources"> => ({
  planLimits: { asOf: "2026-12-24T01:15:00.000Z", budgetCapture: true, reserve: { percent: 20, source: "provisional_default", note: null }, pressureRule: { provisional: true, unsafeAtRatio: 1, note: "" }, accounts } as BudgetView,
  proxySources: sources,
});

describe("planGroups", () => {
  it("groups a hub's accounts by provider and ordinal, named by display, with every pooled subscription present", () => {
    const groups = planGroups(
      view([
        // Server order is not the page's: Codex first, Claude #2 before #1. No `display`: an older server.
        planAccount("cliproxy-nas-codex-cccccccc", "openai", [limit("codex.primary", 604_800, 77, "2026-12-24T01:10:00.000Z")]),
        planAccount("cliproxy-nas-claude-bbbbbbbb", "anthropic", [limit("seven_day", 604_800, 46, "2026-12-24T01:10:00.000Z"), limit("five_hour", 18_000, 86, "2026-12-24T01:10:00.000Z")]),
        planAccount("cliproxy-nas-claude-aaaaaaaa", "anthropic", [limit("seven_day", 604_800, 100, "2026-12-24T01:10:00.000Z")]),
        planAccount("claude-max", "anthropic", [limit("five_hour", 18_000, 50, "2026-12-24T01:14:00.000Z")]),
      ]),
      NOW,
    );
    expect(groups.map((group) => [group.key, group.sourceLabel, group.accounts.map((account) => account.label)])).toEqual([
      ["hub:cliproxy-nas", "NAS", ["Claude #1", "Claude #2", "Codex #1", "Codex #2"]],
      ["local", "This computer", ["claude-max"]],
    ]);
    const [claude1, claude2, codex1, codex2] = groups[0]!.accounts;
    // Shortest window first; the hub's idle 5h is a measured 0, not a missing figure.
    expect(claude1!.windows.map(({ span, state, usedPercent }) => ({ span, state, usedPercent }))).toEqual([
      { span: "5h", state: "idle", usedPercent: 0 },
      { span: "7d", state: "reading", usedPercent: 0 },
    ]);
    expect(claude2!.windows.map(({ span, usedPercent, ageSeconds, stale }) => ({ span, usedPercent, ageSeconds, stale }))).toEqual([
      { span: "5h", usedPercent: 14, ageSeconds: 300, stale: false },
      { span: "7d", usedPercent: 54, ageSeconds: 300, stale: false },
    ]);
    expect(codex1!.windows.map((row) => row.span)).toEqual(["7d"]);
    // Listed by the hub, no stored reading, its ask failed: still on the page, with the reason and no figure.
    expect(codex2).toMatchObject({ provider: "openai", providerLabel: "Codex", ordinal: 2, windows: [], check: { state: "error", error: expect.stringContaining("turned down") } });
    expect(groups[1]!.accounts[0]).toMatchObject({ sourceKind: "local", check: null });
    expect(JSON.stringify(groups.map((group) => group.accounts.map((account) => account.label)))).not.toContain("cliproxy-");
  });

  it("says a Claude limit the provider left out is not reported, never 0", () => {
    const [group] = planGroups(view([planAccount("cliproxy-nas-claude-bbbbbbbb", "anthropic", [limit("seven_day", 604_800, 46, "2026-12-24T01:10:00.000Z")])]), NOW);
    const five = group!.accounts.find((account) => account.label === "Claude #2")!.windows.find((row) => row.key === "five_hour")!;
    expect(five).toMatchObject({ state: "not_reported", usedPercent: null, remainingPercent: null });
  });

  it("marks a reading stale past ten minutes and, after a failed hub check, trusts no idle", () => {
    const down: ProxySourceStatus = { ...HUB, lastError: "We couldn't reach the NAS hub.", lastErrorCode: "network", lastCheckedAt: "2026-12-24T01:14:00.000Z" };
    const [group] = planGroups(view([planAccount("cliproxy-nas-claude-aaaaaaaa", "anthropic", [limit("seven_day", 604_800, 100, "2026-12-24T00:50:00.000Z")])], [down]), NOW);
    const claude1 = group!.accounts.find((account) => account.label === "Claude #1")!;
    expect(claude1.check).toMatchObject({ state: "hub_error", error: "We couldn't reach the NAS hub." });
    expect(claude1.windows.find((row) => row.key === "seven_day")).toMatchObject({ state: "reading", ageSeconds: 1500, stale: true });
    expect(claude1.windows.find((row) => row.key === "five_hour")).toMatchObject({ state: "not_reported", usedPercent: null });
  });

  it("keeps a configured hub's group with no accounts yet, so its state can be said", () => {
    expect(planGroups({ planLimits: null, proxySources: [{ ...HUB, accounts: [], lastCheckedAt: null }] }, NOW)).toEqual([
      { key: "hub:cliproxy-nas", sourceKind: "cliproxy", sourceId: "cliproxy-nas", sourceLabel: "NAS", hub: expect.objectContaining({ id: "cliproxy-nas" }), accounts: [] },
    ]);
  });

  it("uses the server's display when sent, including an account the hub no longer lists", () => {
    const [group] = planGroups(
      view([
        planAccount("cliproxy-nas-claude-eeeeeeee", "anthropic", [limit("seven_day", 604_800, 10, "2026-12-24T01:10:00.000Z")], {
          label: "Claude account",
          providerLabel: "Claude",
          family: "claude",
          sourceKind: "cliproxy",
          sourceId: "cliproxy-nas",
          sourceLabel: "NAS",
          ordinal: null,
          listed: false,
        }),
      ]),
      NOW,
    );
    expect(group!.accounts.find((account) => account.id === "cliproxy-nas-claude-eeeeeeee")).toMatchObject({ label: "Claude account", listed: false, check: { state: "never" } });
  });

  it("names window spans from their length, else the limit", () => {
    expect([windowSpan("five_hour", 18_000), windowSpan("seven_day", 604_800), windowSpan("x", 86_400), windowSpan("antigravity.gemini-pro", null)]).toEqual(["5h", "7d", "1d", "Gemini pro"]);
  });
});

describe("turn honesty", () => {
  const hook = (lastDelivery: string | null): ManagedHookRow =>
    ({ provider: "claude", configured: true, lastDelivery, state: "active" }) as unknown as ManagedHookRow;
  const agent = (patch: Partial<UsageAgentActivity>): UsageAgentActivity =>
    ({ harness: "claude_code", provider: "claude", label: "Claude Code", detected: true, hook: null, lastActiveAt: null, turnsToday: 0, turns7d: 0, sessions7d: 0, models: [], tokens: null, costs: [], activeTickets: [], recentTickets: [], measurementNote: null, ...patch }) as UsageAgentActivity;

  it("shows an agent whose hook delivered unlogged turns as unknown, and counts it as active", () => {
    const unlogged = agent({ hook: hook("2026-12-24T01:10:00.000Z"), turnsMeasured: false });
    const counted = agent({ harness: "codex", hook: hook("2026-12-24T01:00:00.000Z"), turnsMeasured: true, turnsToday: 3, turns7d: 9 });
    expect(agentTurns(unlogged)).toEqual({ today: null, week: null });
    expect(agentTurns(counted)).toEqual({ today: 3, week: 9 });
    expect(usageKpis({ agents: [unlogged, counted], asOf: "2026-12-24T01:15:00.000Z" })).toMatchObject({ activeAgents: 2, turnsToday: 3, turns7d: 9, turnsPartial: true });
    expect(usageKpis({ agents: [unlogged], asOf: "2026-12-24T01:15:00.000Z" })).toMatchObject({ turnsToday: null, turns7d: null, turnsPartial: false });
  });
});
