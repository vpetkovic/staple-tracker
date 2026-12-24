/**
 * The Usage page's live-check words (`live-usage.ts`), for the outcomes the real-payload test
 * (`views/budget/live-e2e.test.tsx`) does not reach: a check skipped as recent, one waiting out
 * a provider's Retry-After, one blocked by a run in progress, and capture off.
 */
import { describe, expect, it } from "vitest";
import { REFRESH_RESULT_MS, accountLiveLine, idleLimits, providerFor, proxyAccountFor, proxyLiveStatus, refreshLines, visibleRefreshLines } from "./live-usage";
import type { PollOutcome, PollingProviderStatus, PollingStatus, ProxyAccountStatus, ProxySourceOutcome, ProxySourceStatus, RefreshResult } from "./telemetry-types";

const NOW = Date.parse("2026-09-28T09:00:00.000Z");
const at = (secondsAgo: number) => new Date(NOW - secondsAgo * 1000).toISOString();

const outcome = (patch: Partial<PollOutcome>): PollOutcome => ({
  poller: "claude",
  name: "Claude",
  provider: "anthropic",
  accountRef: "claude-max",
  dir: "/home/.claude",
  outcome: "stored",
  storedCount: 2,
  idle: [],
  failure: null,
  lastAttemptAt: at(0),
  lastSuccessAt: at(0),
  ...patch,
});

const result = (outcomes: PollOutcome[], enabled = true, skippedReason: "capture_disabled" | "live_polling_off" | null = null): RefreshResult =>
  ({
    collect: { poll: { at: at(0), enabled, skippedReason, outcomes }, proxies: { at: at(0), enabled: true, skippedReason: null, outcomes: [], sources: [], refreshedCount: 0, readingsAdded: 0 } },
    polling: { livePolling: enabled, active: enabled, budgetCapture: true, providers: [] },
  }) as unknown as RefreshResult;

const status = (patch: Partial<PollingProviderStatus>): PollingProviderStatus => ({
  poller: "codex",
  name: "Codex",
  host: "chatgpt.com",
  provider: "openai",
  accountRef: "codex-plus",
  dir: "/home/.codex",
  lastAttemptAt: at(120),
  lastSuccessAt: at(120),
  failure: null,
  retryAt: null,
  idle: ["codex.primary"],
  ...patch,
});

describe("what Refresh says", () => {
  it("a check skipped because it was recent, one waiting on the provider, and one blocked by a running check", () => {
    const lines = refreshLines(
      result([
        outcome({ outcome: "fresh", lastAttemptAt: at(30) }),
        outcome({ poller: "codex", name: "Codex", outcome: "deferred", failure: { code: "rate_limited", message: "Codex asked us to check less often.", at: at(60) } }),
        outcome({ poller: "x", name: "Acme", outcome: "busy" }),
      ]),
      NOW,
    );
    expect(lines).toEqual([
      { tone: "ok", text: "Claude: already checked just now, so it wasn't asked again yet." },
      { tone: "warn", text: "Codex asked us to check less often, so we're waiting before asking again." },
      { tone: "info", text: "Acme: another check is running right now; the page updates when it finishes." },
    ]);
  });

  it("a recent check that FAILED is not called fine: its reason is repeated", () => {
    const failure = { code: "expired" as const, message: "Claude Code's sign-in on this computer has expired.", at: at(20) };
    expect(refreshLines(result([outcome({ outcome: "fresh", failure })]), NOW)).toEqual([{ tone: "warn", text: failure.message }]);
  });

  it("does not repeat the provider's name when its reason already starts with it", () => {
    const failure = { code: "signed_out" as const, message: "Codex isn't signed in for /home/.codex on this computer.", at: at(0) };
    expect(refreshLines(result([outcome({ poller: "codex", name: "Codex", outcome: "failed", failure })]), NOW)).toEqual([{ tone: "warn", text: failure.message }]);
  });

  it("with capture off, says nothing was checked", () => {
    expect(refreshLines(result([], false, "capture_disabled"), NOW)).toEqual([{ tone: "warn", text: "Usage tracking is off on this computer, so nothing was checked." }]);
  });
});

describe("how long Refresh's result stays", () => {
  it("shows the lines for a minute, then drops them, because they say 'just now'", () => {
    const lines = [{ tone: "ok" as const, text: "Updated just now." }];
    expect(visibleRefreshLines({ lines, finishedAt: NOW }, NOW + REFRESH_RESULT_MS - 1)).toEqual(lines);
    expect(visibleRefreshLines({ lines, finishedAt: NOW }, NOW + REFRESH_RESULT_MS)).toBeNull();
    expect(visibleRefreshLines({ lines: null, finishedAt: null }, NOW)).toBeNull();
  });
});

describe("what an account says", () => {
  const polling = (providers: PollingProviderStatus[], active = true): PollingStatus => ({ livePolling: active, active, budgetCapture: true, providers });

  it("names nothing when live checks are off, and finds the account by provider and label when on", () => {
    expect(providerFor(polling([status({})], false), "openai", "codex-plus")).toBeNull();
    expect(providerFor(polling([status({})]), "openai", "codex-plus")?.poller).toBe("codex");
    expect(providerFor(polling([status({})]), "anthropic", "codex-plus")).toBeNull();
  });

  it("says when it was checked, and treats an idle window as full only while the last check succeeded", () => {
    expect(accountLiveLine(status({}), NOW)).toEqual({ tone: "ok", text: "Checked with Codex 2 min ago." });
    expect([...idleLimits(status({}))]).toEqual(["codex.primary"]);
    const failed = status({ failure: { code: "network", message: "We couldn't reach Codex from this computer.", at: at(10) } });
    expect(accountLiveLine(failed, NOW)).toEqual({
      tone: "warn",
      text: "We couldn't check Codex just now. We couldn't reach Codex from this computer. The figures below are from the last good check, 2 min ago.",
    });
    // The failure's own instant, not "just now": an old failure says how old it is.
    expect(accountLiveLine({ ...failed, failure: { ...failed.failure!, at: at(12 * 60) } }, NOW)).toMatchObject({
      text: expect.stringMatching(/^We couldn't check Codex 12 min ago\. /),
    });
    expect([...idleLimits(failed)]).toEqual([]);
    expect(accountLiveLine(status({ lastSuccessAt: null, lastAttemptAt: null }), NOW)).toEqual({ tone: "info", text: "Live checks are on; Codex hasn't been checked yet." });
  });
});

describe("what Refresh says about CLIProxyAPI hubs", () => {
  const hub = (patch: Partial<ProxySourceOutcome> = {}): ProxySourceOutcome => ({ id: "cliproxy-nas", label: "NAS", outcome: "polled", accounts: 4, accountsFailed: 0, readingsAdded: 8, message: null, ...patch });
  const withHubs = (outcomes: ProxySourceOutcome[], poll: RefreshResult = result([], false, "live_polling_off")): RefreshResult =>
    ({ ...poll, collect: { ...poll.collect, proxies: { at: at(0), enabled: true, skippedReason: null, outcomes, sources: [], refreshedCount: 1, readingsAdded: 8 } } }) as RefreshResult;

  it("with live checks off and every hub read, is one line, and never the 'live checks are off' hint", () => {
    expect(refreshLines(withHubs([hub(), hub({ id: "cliproxy-lab", label: "Lab" })]), NOW)).toEqual([{ tone: "ok", text: "Updated just now." }]);
    // Capture off: the hubs were still asked, because Refresh was pressed.
    expect(refreshLines(withHubs([hub()], result([], false, "capture_disabled")), NOW)).toEqual([{ tone: "ok", text: "Updated just now." }]);
  });

  it("names a hub that failed, one with unreadable subscriptions, one asked too recently and one busy", () => {
    const lines = refreshLines(
      withHubs([
        hub({ outcome: "failed", message: "The NAS hub turned down the management key." }),
        hub({ label: "Lab", accountsFailed: 1 }),
        hub({ label: "Attic", outcome: "fresh" }),
        hub({ label: "Shed", outcome: "busy" }),
      ]),
      NOW,
    );
    expect(lines).toEqual([
      { tone: "warn", text: "NAS: The NAS hub turned down the management key." },
      { tone: "warn", text: "Lab: 1 of 4 subscriptions couldn't be read. The others were updated just now." },
      { tone: "ok", text: "Attic: already checked a moment ago, so it wasn't asked again yet." },
      { tone: "info", text: "Shed: another check is running right now; the page updates when it finishes." },
    ]);
  });

  it("joins the local providers' lines when live checks are on too", () => {
    expect(refreshLines(withHubs([hub()], result([outcome({})])), NOW)).toEqual([{ tone: "ok", text: "Updated just now." }]);
    expect(refreshLines(withHubs([hub()], result([outcome({ outcome: "busy" })])), NOW).map((line) => line.text)).toEqual([
      "Claude: another check is running right now; the page updates when it finishes.",
      "NAS: updated just now.",
    ]);
  });
});

describe("a pooled account's last check", () => {
  const account: ProxyAccountStatus = {
    accountRef: "cliproxy-nas-claude-11111111",
    label: "NAS · Claude #1",
    provider: "claude",
    status: "ok",
    limitsCount: 2,
    idle: ["five_hour"],
    error: null,
    errorCode: null,
    unavailable: false,
    lastAttemptAt: at(120),
    lastSuccessAt: at(120),
    retryAt: null,
  };
  const source: ProxySourceStatus = { id: "cliproxy-nas", kind: "cliproxy", label: "NAS", url: "http://nas:8317", enabled: true, hasKey: true, lastCheckedAt: at(120), lastSuccessAt: at(120), lastError: null, lastErrorCode: null, accounts: [account] };

  it("is found by its ref, and reads like a live check made through the hub", () => {
    expect(proxyAccountFor([source], "claude-max")).toBeNull();
    const found = proxyAccountFor([source], account.accountRef)!;
    const live = proxyLiveStatus(found)!;
    expect(accountLiveLine(live, NOW)).toEqual({ tone: "ok", text: "Checked with the NAS hub 2 min ago." });
    expect([...idleLimits(live)]).toEqual(["five_hour"]);
  });

  it("says the account's own failure, else the hub's; a hub turned off or never asked says nothing", () => {
    const failed = { ...account, status: "error" as const, error: "Claude turned down the hub's sign-in for NAS · Claude #1.", errorCode: "rejected" as const, lastAttemptAt: at(30) };
    expect(accountLiveLine(proxyLiveStatus({ source, account: failed }), NOW)!.text).toContain("Claude turned down the hub's sign-in for NAS · Claude #1.");
    const down = { ...source, lastError: "We couldn't reach the NAS hub.", lastErrorCode: "network" as const, lastCheckedAt: at(10) };
    const line = accountLiveLine(proxyLiveStatus({ source: down, account }), NOW)!;
    expect(line.tone).toBe("warn");
    expect(line.text).toContain("We couldn't reach the NAS hub.");
    expect(line.text).toContain("from the last good check, 2 min ago");
    // A failed check never passes an idle limit off as full.
    expect(idleLimits(proxyLiveStatus({ source: down, account })).size).toBe(0);
    expect(proxyLiveStatus({ source: { ...source, enabled: false }, account })).toBeNull();
    expect(proxyLiveStatus({ source: { ...source, lastCheckedAt: null }, account })).toBeNull();
  });
});
