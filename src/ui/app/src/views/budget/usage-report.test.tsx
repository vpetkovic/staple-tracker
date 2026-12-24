/**
 * The Usage page from one `GET /api/usage` answer: agent activity works with nothing linked,
 * an unmeasured figure is a dash and never a zero, and plan limits are optional.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ManagedHookRow, ProxySourceStatus, UsageAgentActivity, UsageView } from "@/lib/telemetry-types";
import type { BudgetView } from "@/lib/types";
import { UsageReportView } from "./BudgetView";
import { costText, listedAgents, turnSeries, usageKpis } from "./usage-data";

const hook = (provider: string, label: string, state: ManagedHookRow["state"], configured = true): ManagedHookRow => ({
  provider,
  label,
  scope: "user",
  event: "Stop",
  detected: true,
  settingsPath: null,
  configured,
  managed: configured,
  state,
  mode: configured ? "observe" : null,
  availableModes: ["observe", "autopilot"],
  pairing: false,
  sessionCount: 0,
  lastDelivery: null,
  lastError: null,
  probe: null,
  requirements: [],
  next: "",
});

function agent(patch: Partial<UsageAgentActivity> & Pick<UsageAgentActivity, "harness" | "label">): UsageAgentActivity {
  return {
    provider: patch.harness,
    detected: true,
    hook: null,
    lastActiveAt: null,
    turnsToday: 0,
    turns7d: 0,
    sessions7d: 0,
    models: [],
    tokens: null,
    costs: [],
    activeTickets: [],
    recentTickets: [],
    measurementNote: null,
    ...patch,
  };
}

const CLAUDE = agent({
  harness: "claude",
  label: "Claude Code",
  hook: hook("claude", "Claude Code", "active"),
  lastActiveAt: "2026-12-23T11:48:00.000Z",
  turnsToday: 12,
  turns7d: 84,
  sessions7d: 9,
  models: ["claude-fable-5-2"],
  activeTickets: [{ ref: "APP-123", title: "Hooks on by default", workspace: "staple" }],
  recentTickets: [
    { ref: "APP-123", title: "Hooks on by default", workspace: "staple", lastAt: "2026-12-23T11:00:00.000Z" },
    { ref: "APP-120", title: "Usage page", workspace: "staple", lastAt: "2026-12-22T11:00:00.000Z" },
  ],
  measurementNote: "Turn activity via hook · no token counts received",
});
const CODEX = agent({ harness: "codex", label: "Codex CLI", hook: hook("codex", "Codex CLI", "needs_trust") });
const OPENCODE = agent({ harness: "opencode", label: "OpenCode", hook: hook("opencode", "OpenCode", "ready"), turnsToday: 3, turns7d: 3, sessions7d: 2, tokens: 12_345, costs: [{ amount: 0.42, currency: "USD" }], lastActiveAt: "2026-12-23T09:00:00.000Z" });
const QWEN = agent({ harness: "qwen", label: "Qwen Code", detected: false });

const DAYS = ["2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23"];

function usage(patch: Partial<UsageView> = {}): UsageView {
  return {
    asOf: "2026-12-23T12:00:00.000Z",
    host: "workstation",
    capture: true,
    agents: [CLAUDE, CODEX, OPENCODE, QWEN],
    series: DAYS.map((day, index): UsageView["series"][number] => (index === 6 ? { day, totalTurns: 15, byHarness: { claude: 12, opencode: 3 } } : { day, totalTurns: 12, byHarness: { claude: 12 } })),
    sessions: [],
    planLimits: null,
    proxySources: [],
    ...patch,
  };
}

const LIMITS: BudgetView = {
  asOf: "2026-12-23T12:00:00.000Z",
  budgetCapture: true,
  reserve: { percent: 20, source: "provisional_default", note: null },
  pressureRule: { provisional: true, unsafeAtRatio: 1, note: "" },
  accounts: [{ provider: "anthropic", accountRef: "claude-max", bound: true, limits: [], missing: { limits: "no_sample_yet" } }],
  acpSessions: [{ harness: "opencode", sessionRef: "123456789abcdef0", observedAt: "2026-12-23T11:59:00.000Z", context: { used: 45, size: 8000 }, cost: null, reportedTurns: 1, totalTokens: 123 }],
};

const render = (view: UsageView): string => renderToStaticMarkup(<UsageReportView view={view} heldSeconds={0} onRefresh={() => {}} onOpenTicket={() => {}} />);
const text = (markup: string): string => markup.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
/** The markup of the element carrying `marker`, up to the next element carrying `until`. */
const between = (markup: string, marker: string, until: string): string => markup.slice(markup.indexOf(marker)).split(until)[0]!;
const row = (markup: string, harness: string): string => between(markup, `data-agent="${harness}"`, "</li>");

describe("the sources strip", () => {
  it("sums the agents' hooks in one chip, offers plan limits' setup, and holds the page's one Refresh", () => {
    const markup = render(usage());
    const strip = between(markup, 'data-testid="usage-sources"', "</ul>");
    const hooks = between(strip, "data-hooks-chip", "</button>");
    // Three agents on this computer, each with its hook on; Codex's still needs trusting.
    expect(text(hooks)).toContain("Hooks · 3 of 3 on · 1 needs a step");
    expect(hooks).toContain('data-tone="warn"');
    expect(text(strip)).not.toContain("Qwen Code");
    expect(text(between(strip, "data-limits-chip", "</button>"))).toContain("Plan limits · Set up");
    expect(text(markup)).toContain("workstation");
    expect(markup.split('data-testid="usage-refresh"')).toHaveLength(2);
    expect(markup).toContain("data-usage-settings");
    // Every hook ready and on: the chip says so, with no step to take.
    expect(text(between(render(usage({ agents: [CLAUDE, OPENCODE] })), "data-hooks-chip", "</button>"))).toContain("Hooks · 2 of 2 on ");
    expect(text(render(usage({ agents: [QWEN] })))).toContain("No agent found");
  });

  it("leaves the controls to the phone header when they are drawn there", () => {
    const markup = renderToStaticMarkup(<UsageReportView view={usage()} heldSeconds={0} onRefresh={() => {}} controls={false} />);
    expect(markup).not.toContain('data-testid="usage-refresh"');
    expect(markup).not.toContain("data-usage-bar");
    expect(markup).toContain('data-testid="usage-sources"');
    expect(text(markup)).toContain("workstation");
  });

  it("says Refresh is working in the bar, and an all-good result there too, never as a line that moves the page", () => {
    const busy = render(usage());
    expect(busy).not.toContain('data-testid="budget-refresh-line"');
    const working = renderToStaticMarkup(<UsageReportView view={usage()} heldSeconds={0} onRefresh={() => {}} refresh={{ busy: true, lines: null, finishedAt: null }} />);
    expect(working).toMatch(/data-testid="usage-refresh"[^>]*disabled=""|disabled=""[^>]*data-testid="usage-refresh"/);
    expect(text(between(working, 'data-testid="usage-as-of"', "</span>"))).toContain("Checking…");
    const good = renderToStaticMarkup(<UsageReportView view={usage()} heldSeconds={0} onRefresh={() => {}} refresh={{ busy: false, lines: [{ tone: "ok", text: "Updated just now." }], finishedAt: Date.now() }} />);
    expect(text(good)).toContain("Updated just now. · workstation");
    expect(good).not.toContain('data-testid="budget-refresh-line"');
    const mixed = renderToStaticMarkup(
      <UsageReportView view={usage()} heldSeconds={0} onRefresh={() => {}} refresh={{ busy: false, lines: [{ tone: "warn", text: "The NAS hub could not be reached." }, { tone: "ok", text: "Codex: updated just now." }], finishedAt: Date.now() }} />,
    );
    expect(mixed.split('data-testid="budget-refresh-line"')).toHaveLength(3);
    expect(text(between(mixed, 'data-testid="usage-as-of"', "</span>"))).toMatch(/Updated .+ · workstation/);
  });
});

describe("agent activity, with nothing linked", () => {
  it("adds up the figures, and counts an agent as active by what it did", () => {
    expect(usageKpis(usage())).toEqual({ activeAgents: 2, detectedAgents: 3, turnsToday: 15, turns7d: 87, turnsPartial: false, tokens: 12_345, costs: [{ currency: "USD", amount: 0.42 }] });
    const kpis = text(between(render(usage()), 'data-testid="usage-kpis"', 'data-slot="widget"'));
    expect(kpis).toContain("Active agents 2");
    expect(kpis).toContain("Turns today 15");
    expect(kpis).toContain("Turns, last 7 days 87");
    expect(kpis).toContain("Measured tokens 12.3K");
    expect(kpis).toContain("Cost $0.42");
  });

  it("separates cache reads and prices with different provenance", () => {
    const measured = { ...CLAUDE, tokens: 900, inputTokens: 200, outputTokens: 100, cacheReadTokens: 600, measurementNote: null,
      costs: [{ currency: "USD", amount: 3, costProvenance: "api_equivalent" as const, sessionLifetime: true },
        { currency: "USD", amount: 1, costProvenance: "model_priced" as const },
        { currency: "GBP", amount: 2, costProvenance: "reported" as const }] };
    const markup = render(usage({ agents: [measured] }));
    for (const section of [between(markup, 'data-testid="usage-kpis"', 'data-slot="widget"'), row(markup, "claude")]) {
      expect(text(section)).toContain("200 fresh · 600 cache reads · 100 output");
      expect(text(section)).toContain("$3.00 (API-equivalent · session total)");
      expect(text(section)).toContain("$1.00 (Estimated)");
      expect(text(section)).toContain("£2.00 (Reported)");
    }
    expect(text(render(usage({ agents: [CODEX], capture: false })))).toContain("Usage capture is off");
  });

  it("draws a dash for what nobody measured, never a zero", () => {
    const bare = usage({ agents: [agent({ harness: "claude", label: "Claude Code", hook: hook("claude", "Claude Code", "absent", false) })], series: DAYS.map((day) => ({ day, totalTurns: 0, byHarness: {} })) });
    expect(usageKpis(bare)).toMatchObject({ turnsToday: null, turns7d: null, tokens: null, costs: [] });
    const markup = render(bare);
    const figures = [...between(markup, 'data-testid="usage-kpis"', 'data-slot="widget"').matchAll(/data-figure="true">([^<]*)</g)].map((match) => match[1]);
    expect(figures).toEqual(["0", "—", "—", "—"]);
    expect(text(markup)).toContain("Cost — .");
    expect(text(row(markup, "claude"))).toContain("— today — in 7 days — sessions");
    expect(text(row(markup, "claude"))).toContain("— tokens — cost");
    // An installed hook that has counted nothing is a real zero.
    const quiet = render(usage({ agents: [CODEX], series: [] }));
    expect(text(row(quiet, "codex"))).toContain("0 today 0 in 7 days 0 sessions");
    expect(costText([])).toBeNull();
  });

  it("stacks the daily turns by agent, with a legend and a table twin", () => {
    const view = usage();
    expect(turnSeries(view).map((series) => series.label)).toEqual(["Claude Code", "OpenCode"]);
    const chart = between(render(view), 'aria-label="Turns per day"', "</section>");
    expect(text(chart)).toContain("87 turns from 2 agents in the last 7 days.");
    expect(chart).toContain("data-chart-legend");
    expect(chart).toContain('data-chart="columns"');
    expect(chart).toContain("Show Turns per day as a table");
    expect(text(chart)).toContain("Dec 23");
    // Each agent keeps one colour: its place among the server's agents.
    expect(turnSeries(view).map((series) => series.color)).toEqual(["var(--viz-series-1)", "var(--viz-series-3)"]);
    const empty = between(render(usage({ agents: [CODEX], series: DAYS.map((day) => ({ day, totalTurns: 0, byHarness: {} })) })), 'aria-label="Turns per day"', "</section>");
    expect(text(empty)).toContain("No turns in the last 7 days");
    expect(empty).not.toContain('data-chart="columns"');
  });

  it("gives each agent a row: hook, models, turns, tickets, and what was measured", () => {
    const markup = render(usage());
    expect(listedAgents(usage()).map((entry) => entry.harness)).toEqual(["claude", "codex", "opencode"]);
    const claude = row(markup, "claude");
    expect(text(claude)).toContain("Claude Code Active");
    expect(text(claude)).toContain("12 today 84 in 7 days 9 sessions");
    expect(text(claude)).toContain("claude-fable-5-2 · Last active 12 min ago");
    // The ticket in progress is listed once, marked, and before the finished one.
    expect([...claude.matchAll(/data-ticket="([A-Z]+-\d+)"/g)].map((match) => match[1])).toEqual(["APP-123", "APP-120"]);
    expect(claude).toMatch(/data-ticket="APP-123" data-ticket-active=""/);
    expect(claude).toContain('title="Hooks on by default"');
    expect(text(claude)).toContain("— tokens — cost Turn activity via hook · no token counts received");
    expect(text(row(markup, "opencode"))).toContain("12.3K tokens $0.42 cost");
    expect(text(row(markup, "codex"))).toContain("No model seen yet · Not active yet");
    expect(text(markup)).toContain("1 other supported agent is not on this computer.");
    // A harness with no hook provider reports through ACP: there is no hook to miss.
    const acp = render(usage({ agents: [agent({ harness: "opencode", label: "Opencode", provider: null, sessions7d: 1 })] }));
    expect(text(row(acp, "opencode"))).toContain("Opencode ACP");
    // The hook's chip is the way to manage it in Settings.
    expect(claude).toMatch(/<button[^>]*title="Manage the Claude Code hook in Settings → Usage"[^>]*data-agent-chip="claude"/);
  });
});

describe("live ACP sessions", () => {
  it("are listed with the context window drawn, and only when there are any", () => {
    expect(render(usage())).not.toContain('data-testid="usage-sessions"');
    const markup = render(usage({ sessions: LIMITS.acpSessions! }));
    const sessions = between(markup, 'data-testid="usage-sessions"', "</section>");
    expect(text(sessions)).toContain("Live ACP sessions");
    expect(text(sessions)).toContain("123 tokens in 1 reported turn");
    expect(text(sessions)).toContain("Context 45 / 8,000");
    expect(sessions).toMatch(/role="meter"[^>]*aria-valuemax="8000"[^>]*aria-valuenow="45"/);
  });
});

describe("plan limits are optional", () => {
  it("with none tracked, are one closed line and the way to Settings, never an empty page", () => {
    for (const planLimits of [null, { ...LIMITS, accounts: [], budgetCapture: false }]) {
      const markup = render(usage({ planLimits }));
      const section = between(markup, 'data-testid="usage-plan-limits"', "</button>");
      expect(markup).toContain('data-plan-limits="off"');
      expect(text(section)).toContain("Plan limits (optional) Connect a CLIProxyAPI hub in Settings");
      expect(section).toContain("data-budget-settings");
      expect(section).not.toMatch(/<details[^>]* open/);
      expect(markup).not.toContain("No usage readings yet");
      expect(markup).not.toContain("data-empty-state");
      // The activity above is all still there.
      expect(markup).toContain('data-testid="usage-agents"');
    }
    expect(text(render(usage({ planLimits: { ...LIMITS, accounts: [], budgetCapture: false } })))).toContain("Usage tracking is off on this computer, and no account has readings.");
  });

  it("with an account, are the board, with no Refresh of their own, and list the sessions once", () => {
    const markup = render(usage({ planLimits: LIMITS, sessions: LIMITS.acpSessions! }));
    const section = markup.slice(markup.indexOf('data-plan-limits="tracked"'));
    expect(section).toContain('data-account-row="claude-max"');
    expect(section).not.toContain('data-testid="budget-intro"');
    expect(section).not.toContain('data-testid="budget-refresh"');
    expect(markup).not.toContain('data-plan-limits="off"');
    expect(markup.split('data-testid="usage-refresh"')).toHaveLength(2);
    expect(markup.split('aria-label="ACP sessions"')).toHaveLength(2);
    expect(section).not.toContain("Recent ACP sessions");
    // The KPI band leads with the plan limits; with no current reading it says so in words.
    expect(text(between(markup, 'data-testid="usage-kpis"', "</button>"))).toContain("No current reading");
  });
});

describe("CLIProxyAPI hubs", () => {
  const pooled = (accountRef: string, label: string, provider: string, patch: Partial<ProxySourceStatus["accounts"][number]> = {}): ProxySourceStatus["accounts"][number] => ({
    accountRef,
    label,
    provider,
    status: "ok",
    limitsCount: 2,
    idle: [],
    error: null,
    errorCode: null,
    unavailable: false,
    lastAttemptAt: "2026-12-23T11:58:00.000Z",
    lastSuccessAt: "2026-12-23T11:58:00.000Z",
    retryAt: null,
    ...patch,
  });
  const HUB: ProxySourceStatus = {
    id: "cliproxy-nas",
    kind: "cliproxy",
    label: "NAS",
    url: "http://100.64.0.10:8317",
    enabled: true,
    hasKey: true,
    lastCheckedAt: "2026-12-23T11:58:00.000Z",
    lastSuccessAt: "2026-12-23T11:58:00.000Z",
    lastError: null,
    lastErrorCode: null,
    accounts: [
      pooled("cliproxy-nas-claude-11111111", "NAS · Claude #1", "claude"),
      pooled("cliproxy-nas-claude-22222222", "NAS · Claude #2", "claude"),
      pooled("cliproxy-nas-codex-33333333", "NAS · Codex #1", "codex", { status: "error", error: "Codex turned down the hub's sign-in for NAS · Codex #1.", errorCode: "rejected", lastSuccessAt: null }),
      pooled("cliproxy-nas-antigravity-44444444", "NAS · Team Ultra", "antigravity"),
    ],
  };
  const POOLED_LIMITS: BudgetView = {
    ...LIMITS,
    acpSessions: [],
    accounts: [
      { provider: "anthropic", accountRef: "cliproxy-nas-claude-11111111", bound: false, limits: [], missing: { limits: "source_unavailable" } },
      { provider: "openai", accountRef: "cliproxy-nas-codex-33333333", bound: false, limits: [], missing: { limits: "source_unavailable" } },
      { provider: "anthropic", accountRef: "claude-max", bound: true, limits: [], missing: { limits: "no_sample_yet" } },
    ],
  };

  it("a saved hub opens the board before any reading: its status in the bar and the group, and a Refresh beside its empty line", () => {
    const markup = render(usage({ proxySources: [{ ...HUB, lastCheckedAt: null, lastSuccessAt: null, accounts: [] }] }));
    expect(markup).toContain('data-plan-limits="tracked"');
    expect(text(between(markup, 'data-hub="cliproxy-nas"', "</button>"))).toContain("NAS · Not checked yet");
    const group = between(markup, 'data-plan-group="hub:cliproxy-nas"', 'data-testid="usage-hubs-refresh"');
    expect(text(group)).toContain("NAS CLIProxyAPI hub · 0 subscriptions");
    expect(text(group)).toContain("not checked yet");
    expect(text(group)).toContain("No reading yet. Refresh asks each hub");
    expect(markup).toContain('data-testid="usage-hubs-refresh"');
    expect(text(between(markup, 'aria-label="Plan limits"', "</header>"))).toContain("Plan limits 0 subscriptions.");
    // No limits report, so no report Refresh and no empty page.
    expect(markup).not.toContain('data-testid="budget-refresh"');
    expect(markup).not.toContain("Set up in Settings");
  });

  it("with readings, says each hub's state in the bar and its group, and leaves Refresh to the bar", () => {
    const markup = render(usage({ planLimits: POOLED_LIMITS, proxySources: [HUB, { ...HUB, id: "cliproxy-lab", label: "Lab", enabled: false, accounts: [] }] }));
    const strip = between(markup, 'data-testid="usage-sources"', "</ul>");
    const nas = between(strip, 'data-hub="cliproxy-nas"', "</button>");
    expect(nas).toContain('data-hub-state="warn"');
    expect(text(nas)).toContain("NAS · Connected · 4 subs");
    expect(text(between(strip, 'data-hub="cliproxy-lab"', "</button>"))).toContain("Lab · Disabled");
    expect(text(between(markup, 'data-plan-group="hub:cliproxy-nas"', "</div>"))).toContain("NAS CLIProxyAPI hub · 4 subscriptions checked 2 min ago");
    expect(text(between(markup, 'data-plan-group="hub:cliproxy-lab"', "</div>"))).toContain("turned off");
    expect(text(between(markup, 'data-plan-group="local"', "</div>"))).toContain("Claude Code and Codex folders · 1");
    expect(markup).not.toContain('data-testid="usage-hubs-refresh"');
    expect(markup).not.toContain('data-testid="budget-refresh"');
    expect(markup.split('data-testid="usage-refresh"')).toHaveLength(2);
  });

  it("names a pooled account by the hub's label for it, never its ref or 'not set up', and says why one could not be read", () => {
    const markup = render(usage({ planLimits: POOLED_LIMITS, proxySources: [HUB] }));
    const board = between(markup, 'data-testid="usage-plan-limits"', "<footer");
    const claude = text(between(board, 'data-account-row="cliproxy-nas-claude-11111111"', "</summary>"));
    expect(claude).toContain("Claude #1");
    expect(claude).not.toContain("not set up on this computer");
    // Its limits were not in the last reading: a dash, never a zero.
    expect(claude).toContain("— Not reported on the last check");
    expect(claude).not.toContain("0%");
    // A subscription the hub could not read says why on its row.
    const codex = between(board, 'data-account-row="cliproxy-nas-codex-33333333"', "</summary>");
    expect(text(codex)).toContain("Couldn’t check");
    expect(text(codex)).toContain("Codex turned down the hub");
    // Every pooled subscription has a row, read or not, and no ref is ever text.
    expect(board).toContain('data-account-row="cliproxy-nas-antigravity-44444444"');
    expect(text(board)).toContain("Team Ultra");
    expect(text(board)).not.toMatch(/cliproxy-nas-[a-z]+-\d{8}/);
    // An account from a folder on this computer reads by its name and provider.
    const local = text(between(board, 'data-account-row="claude-max"', "</summary>"));
    expect(local).toContain("claude-max");
    expect(local).toContain("Claude");
  });

  it("says a hub's own error in the bar and under its group", () => {
    const markup = render(usage({ proxySources: [{ ...HUB, lastError: "The NAS hub turned down the management key.", lastErrorCode: "rejected" }] }));
    const chip = between(markup, 'data-hub="cliproxy-nas"', "</button>");
    expect(chip).toContain('data-hub-state="danger"');
    expect(text(chip)).toContain("NAS · Error");
    expect(text(between(markup, "data-hub-error", "</p>"))).toContain("The NAS hub turned down the management key. Showing the last good readings.");
  });
});
