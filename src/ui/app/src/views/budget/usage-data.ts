/**
 * What the Usage page says about `GET /api/usage`, as pure functions: which agents are listed,
 * the headline figures, and the daily chart's series and points. No React and no clock.
 *
 * The rule the page keeps: a figure nobody measured is absent (`null`, drawn as "—"), never 0.
 * Turns are measured by an agent's hook, so with no hook installed and no turn on record the
 * turn counts are unmeasured too.
 */
import { seriesColor, type ChartSeries } from "@/components/analytics/chart-parts";
import type { ColumnPoint } from "@/components/analytics/ColumnChart";
import { formatCount, formatDay } from "@/components/analytics/format";
import type { ProxyAccountStatus, ProxySourceStatus, UsageAgentActivity, UsageCostTotal, UsageView } from "@/lib/telemetry-types";
import type { BudgetAccountView, BudgetLimitReading, PlanAccountDisplay } from "@/lib/types";

/** Drawn wherever a figure was not measured. */
export const UNMEASURED = "—";

const hasActivity = (agent: UsageAgentActivity): boolean => agent.turns7d > 0 || agent.sessions7d > 0 || agent.lastActiveAt !== null;

/** The agents worth a row: on this machine, or seen working. The rest are only counted. */
export function listedAgents(view: Pick<UsageView, "agents">): UsageAgentActivity[] {
  return view.agents.filter((agent) => agent.detected || hasActivity(agent));
}

/** An agent's place among all the agents the server named: its colour slot, kept wherever it is drawn. */
export function agentColor(view: Pick<UsageView, "agents">, harness: string): string {
  const slot = view.agents.findIndex((agent) => agent.harness === harness);
  return seriesColor(slot < 0 ? 0 : slot + 1);
}

/** Costs in different currencies never add up: one total per currency. */
export function sumCosts(costs: readonly UsageCostTotal[]): UsageCostTotal[] {
  const totals = new Map<string, number>();
  for (const cost of costs) totals.set(cost.currency, (totals.get(cost.currency) ?? 0) + cost.amount);
  return [...totals].map(([currency, amount]) => ({ currency, amount }));
}

/** "$3.42", "$3.42 + €1.10", or null when no cost was measured. */
export function costText(costs: readonly UsageCostTotal[]): string | null {
  if (costs.length === 0) return null;
  return sumCosts(costs)
    .map((cost) => {
      try {
        return new Intl.NumberFormat("en-US", { style: "currency", currency: cost.currency, maximumFractionDigits: 2 }).format(cost.amount);
      } catch {
        // Not an ISO currency code: say the amount and the provider's own word for it.
        return `${cost.amount.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${cost.currency}`;
      }
    })
    .join(" + ");
}

export const tokensText = (tokens: number | null): string | null => (tokens === null ? null : formatCount(tokens));

export interface UsageKpis {
  /** Agents with a turn or a session in the last 7 days. */
  activeAgents: number;
  detectedAgents: number;
  /** Null when no hook is installed and no turn is on record: nothing could have been counted. */
  turnsToday: number | null;
  turns7d: number | null;
  /** Some agents that worked are not counted in the turn totals (their counts are unknown). */
  turnsPartial: boolean;
  /** Null when no agent reported tokens. */
  tokens: number | null;
  costs: UsageCostTotal[];
}

/** Whether an agent's turn counts are counts: the server's word, else the old rule (a configured hook or a logged turn). */
export const turnsMeasured = (agent: UsageAgentActivity): boolean => agent.turnsMeasured ?? (agent.hook?.configured === true || agent.turns7d > 0);

/** An agent's turn counts, or null where they are unknown (never 0 for "not counted"). */
export function agentTurns(agent: UsageAgentActivity): { today: number | null; week: number | null } {
  return turnsMeasured(agent) ? { today: agent.turnsToday, week: agent.turns7d } : { today: null, week: null };
}

const WEEK_MS = 7 * 86_400_000;

/** Worked in the last 7 days: a logged turn or session, or (judged at `asOf`) a hook delivery the turn log missed. */
function workedThisWeek(agent: UsageAgentActivity, asOf: string | undefined): boolean {
  if (agent.turns7d > 0 || agent.sessions7d > 0) return true;
  const delivered = agent.hook?.lastDelivery;
  return asOf !== undefined && delivered != null && Date.parse(asOf) - Date.parse(delivered) < WEEK_MS;
}

export function usageKpis(view: Pick<UsageView, "agents"> & { readonly asOf?: string }): UsageKpis {
  const counted = view.agents.filter(turnsMeasured);
  const measurable = counted.length > 0;
  const measured = view.agents.filter((agent) => agent.tokens !== null);
  const worked = view.agents.filter((agent) => workedThisWeek(agent, view.asOf));
  return {
    activeAgents: worked.length,
    detectedAgents: view.agents.filter((agent) => agent.detected).length,
    turnsToday: measurable ? counted.reduce((sum, agent) => sum + agent.turnsToday, 0) : null,
    turns7d: measurable ? counted.reduce((sum, agent) => sum + agent.turns7d, 0) : null,
    turnsPartial: measurable && worked.some((agent) => !turnsMeasured(agent)),
    tokens: measured.length > 0 ? measured.reduce((sum, agent) => sum + (agent.tokens ?? 0), 0) : null,
    costs: sumCosts(view.agents.flatMap((agent) => agent.costs)),
  };
}

/** Who is stacked in the daily chart: every harness with a turn in the series, in the server's agent order. */
export function turnSeries(view: Pick<UsageView, "agents" | "series">): ChartSeries[] {
  const seen = new Set(view.series.flatMap((point) => Object.entries(point.byHarness).flatMap(([harness, turns]) => (turns > 0 ? [harness] : []))));
  const known = view.agents.filter((agent) => seen.has(agent.harness)).map((agent) => ({ id: agent.harness, label: agent.label, color: agentColor(view, agent.harness) }));
  // A harness the agent list does not name still gets its column, under its own key.
  const unknown = [...seen].filter((harness) => !view.agents.some((agent) => agent.harness === harness)).map((harness) => ({ id: harness, label: harness, color: seriesColor(0) }));
  return [...known, ...unknown];
}

export function turnPoints(view: Pick<UsageView, "series">): ColumnPoint[] {
  return view.series.map((point) => ({ key: point.day, label: formatDay(point.day), tick: formatDay(point.day), values: point.byHarness }));
}

export const totalTurns = (view: Pick<UsageView, "series">): number => view.series.reduce((sum, point) => sum + point.totalTurns, 0);

/** "1 turn" / "12 turns". */
export const turnsWord = (count: number): string => `${count.toLocaleString("en-US")} ${count === 1 ? "turn" : "turns"}`;

// ---------------------------------------------------------------- plan limits

/** A reading older than this is stale: what capture allows (`POLL_FRESH_SECONDS` in budget-store.ts). */
export const PLAN_STALE_SECONDS = 600;

/**
 * - `reading`: a current window with a figure.
 * - `idle`: the last good check said nothing is used and no window is running: the full allowance.
 * - `elapsed`: the last window ended and no newer reading has arrived; what is left now is unknown.
 * - `not_reported`: the provider has this limit but did not report it on the last check.
 * - `unreadable`: a window exists, but its figure could not be read.
 */
export type PlanWindowState = "reading" | "idle" | "elapsed" | "not_reported" | "unreadable";

export interface PlanWindowRow {
  /** The limit key (`five_hour`, `seven_day`, `codex.primary`): the row's stable key. */
  readonly key: string;
  /** `5h`, `7d`, `1d`, or the limit in words when its length is not known (`Gemini pro`). */
  readonly span: string;
  readonly windowSeconds: number | null;
  readonly state: PlanWindowState;
  /** Null unless measured: unknown is never 0. `idle` is a measured 0. */
  readonly usedPercent: number | null;
  readonly remainingPercent: number | null;
  readonly resetsAt: string | null;
  /** When the figure was read (the newest sample); null when there is none. */
  readonly observedAt: string | null;
  /** `now − observedAt` in seconds at the page's clock; null without a reading. */
  readonly ageSeconds: number | null;
  /** The figure is older than {@link PLAN_STALE_SECONDS}, or the server judged it stale. */
  readonly stale: boolean;
}

/**
 * The account's last check through its hub. Null for a local account (its checks are the
 * live-polling lines). `state`:
 * `ok`/`idle`/`unsupported`/`pending` as the hub run said; `error`: this account's ask failed;
 * `hub_error`: the hub itself could not be asked; `never`: not asked yet; `off`: the hub is turned off.
 */
export interface PlanAccountCheck {
  readonly state: ProxyAccountStatus["status"] | "hub_error" | "never" | "off";
  /** The server's own sentence for a failure; never holds a secret. */
  readonly error: string | null;
  readonly lastSuccessAt: string | null;
  readonly ageSeconds: number | null;
  /** A rate-limited account is not asked again before this. */
  readonly retryAt: string | null;
  /** The hub is resting this sign-in (usually its quota ran out). */
  readonly unavailable: boolean;
}

export interface PlanAccountRow extends PlanAccountDisplay {
  /** The `accountRef`: a stable key only, never shown. */
  readonly id: string;
  readonly provider: string | null;
  readonly windows: readonly PlanWindowRow[];
  readonly check: PlanAccountCheck | null;
}

export interface PlanGroup {
  /** `hub:<id>` or `local`: a stable key. */
  readonly key: string;
  readonly sourceKind: "cliproxy" | "local";
  readonly sourceId: string | null;
  readonly sourceLabel: string;
  /** The hub as configured; null for local accounts and for a hub since removed. */
  readonly hub: ProxySourceStatus | null;
  readonly accounts: readonly PlanAccountRow[];
}

const FAMILY_ORDER = ["claude", "codex", "antigravity", "gemini"];
const PROVIDER_WORD: Record<string, string> = { anthropic: "Claude", openai: "Codex", google: "Google" };
const FAMILY_NAME: Record<string, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity", gemini: "Gemini" };
/** The provider a hub family's readings are stored under (`PROXY_FAMILIES` in polling/cliproxy.ts). */
const FAMILY_PROVIDER: Record<string, string> = { claude: "anthropic", codex: "openai", antigravity: "google", gemini: "google" };
/** The limits a family always has, so one the provider left out reads as not reported rather than vanishing. */
const EXPECTED: Record<string, readonly { key: string; seconds: number }[]> = {
  claude: [
    { key: "five_hour", seconds: 18_000 },
    { key: "seven_day", seconds: 604_800 },
  ],
};
const KEY_SECONDS: Record<string, number> = { five_hour: 18_000, seven_day: 604_800, seven_day_opus: 604_800 };

const upperFirst = (word: string): string => (word === "" ? word : word[0]!.toUpperCase() + word.slice(1));
const ageOf = (iso: string | null, nowMs: number): number | null => (iso === null ? null : Math.max(0, Math.round((nowMs - Date.parse(iso)) / 1000)));

/** `5h`, `7d`, `1d`, `90m`, else the limit key in words. */
export function windowSpan(key: string, seconds: number | null): string {
  if (seconds !== null && seconds > 0) {
    if (seconds % 86_400 === 0) return `${seconds / 86_400}d`;
    if (seconds % 3_600 === 0) return `${seconds / 3_600}h`;
    if (seconds % 60 === 0) return `${seconds / 60}m`;
  }
  if (key === "seven_day_opus") return "7d Opus";
  return upperFirst(key.slice(key.indexOf(".") + 1).replace(/[._-]+/g, " "));
}

/** The display a payload without one would have had: an older server's account. */
function fallbackDisplay(account: BudgetAccountView, sources: readonly ProxySourceStatus[]): PlanAccountDisplay {
  for (const source of sources) {
    const listed = source.accounts.find((entry) => entry.accountRef === account.accountRef);
    if (listed) {
      const prefix = `${source.label} · `;
      return {
        label: listed.name ?? (listed.label.startsWith(prefix) ? listed.label.slice(prefix.length) : listed.label),
        providerLabel: FAMILY_NAME[listed.provider] ?? upperFirst(listed.provider),
        family: FAMILY_NAME[listed.provider] ? listed.provider : null,
        sourceKind: "cliproxy",
        sourceId: source.id,
        sourceLabel: source.label,
        ordinal: listed.ordinal ?? null,
        listed: true,
        duplicateOf: listed.duplicateOf ?? null,
        planLabel: null,
      };
    }
  }
  return {
    label: account.accountRef,
    providerLabel: PROVIDER_WORD[account.provider ?? ""] ?? (upperFirst(account.provider ?? "") || "Unknown provider"),
    family: null,
    sourceKind: "local",
    sourceId: null,
    sourceLabel: "This computer",
    ordinal: null,
    listed: true,
  };
}

function windowRow(limit: BudgetLimitReading, idle: ReadonlySet<string>, nowMs: number): PlanWindowRow {
  const seconds = limit.window?.windowSeconds ?? KEY_SECONDS[limit.limitKey] ?? null;
  const base = { key: limit.limitKey, span: windowSpan(limit.limitKey, seconds), windowSeconds: seconds };
  if (limit.status === "current" && limit.remainingPercent !== null) {
    const observedAt = limit.latestSample?.observedAt ?? null;
    const ageSeconds = ageOf(observedAt, nowMs);
    return {
      ...base,
      state: "reading",
      usedPercent: Math.round((100 - limit.remainingPercent) * 10) / 10,
      remainingPercent: limit.remainingPercent,
      resetsAt: limit.window?.resetsAt ?? null,
      observedAt,
      ageSeconds,
      stale: limit.stale === true || (ageSeconds !== null && ageSeconds > PLAN_STALE_SECONDS),
    };
  }
  if (idle.has(limit.limitKey)) return { ...base, state: "idle", usedPercent: 0, remainingPercent: 100, resetsAt: null, observedAt: null, ageSeconds: null, stale: false };
  return {
    ...base,
    state: limit.status === "elapsed" ? "elapsed" : "unreadable",
    usedPercent: null,
    remainingPercent: null,
    resetsAt: limit.status === "elapsed" ? (limit.window?.resetsAt ?? null) : null,
    observedAt: null,
    ageSeconds: null,
    stale: false,
  };
}

const absentWindow = (key: string, seconds: number | null, state: "idle" | "not_reported"): PlanWindowRow => ({
  key,
  span: windowSpan(key, seconds),
  windowSeconds: seconds,
  state,
  usedPercent: state === "idle" ? 0 : null,
  remainingPercent: state === "idle" ? 100 : null,
  resetsAt: null,
  observedAt: null,
  ageSeconds: null,
  stale: false,
});

function checkOf(source: ProxySourceStatus, account: ProxyAccountStatus | undefined, nowMs: number): PlanAccountCheck {
  const lastSuccessAt = account?.lastSuccessAt ?? null;
  const common = { lastSuccessAt, ageSeconds: ageOf(lastSuccessAt, nowMs), retryAt: account?.retryAt ?? null, unavailable: account?.unavailable ?? false };
  if (!source.enabled) return { ...common, state: "off", error: null };
  if (source.lastCheckedAt === null) return { ...common, state: "never", error: null };
  if (source.lastError !== null) return { ...common, state: "hub_error", error: source.lastError };
  if (account === undefined) return { ...common, state: "never", error: null };
  return { ...common, state: account.status, error: account.status === "error" ? account.error : null };
}

function sortWindows(rows: PlanWindowRow[]): PlanWindowRow[] {
  return rows.sort((a, b) => (a.windowSeconds ?? Number.MAX_SAFE_INTEGER) - (b.windowSeconds ?? Number.MAX_SAFE_INTEGER) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * The plan-limit section as groups (one per hub, then this computer's accounts), each account
 * named by its display (never its raw ref) with its windows shortest first. A hub's listed
 * account with no stored reading yet (idle, failing, never asked) still has its row, so every
 * pooled subscription is on the page. Pure: `nowMs` is the page's clock.
 */
export function planGroups(view: Pick<UsageView, "planLimits" | "proxySources">, nowMs: number): PlanGroup[] {
  const sources = view.proxySources;
  const accounts = view.planLimits?.accounts ?? [];
  const groups = new Map<string, { sourceKind: "cliproxy" | "local"; sourceId: string | null; sourceLabel: string; hub: ProxySourceStatus | null; rows: PlanAccountRow[] }>();
  const group = (display: PlanAccountDisplay) => {
    const key = display.sourceKind === "local" ? "local" : `hub:${display.sourceId}`;
    let held = groups.get(key);
    if (!held) {
      const hub = sources.find((source) => source.id === display.sourceId) ?? null;
      held = { sourceKind: display.sourceKind, sourceId: display.sourceId, sourceLabel: hub?.label ?? display.sourceLabel, hub: display.sourceKind === "local" ? null : hub, rows: [] };
      groups.set(key, held);
    }
    return held;
  };
  // Configured hubs first, in their saved order, even before any reading.
  for (const source of sources) group({ label: "", providerLabel: "", family: null, sourceKind: "cliproxy", sourceId: source.id, sourceLabel: source.label, ordinal: null, listed: true });

  const seen = new Set<string>();
  for (const account of accounts) {
    seen.add(account.accountRef);
    const display = account.display ?? fallbackDisplay(account, sources);
    const hub = display.sourceKind === "cliproxy" ? (sources.find((source) => source.id === display.sourceId) ?? null) : null;
    const hubAccount = hub?.accounts.find((entry) => entry.accountRef === account.accountRef);
    const check = hub === null ? null : checkOf(hub, hubAccount, nowMs);
    // Idle only counts from a good check: after a failure nobody knows what is used.
    const idle = new Set(check !== null && (check.state === "ok" || check.state === "idle") ? (hubAccount?.idle ?? []) : []);
    const windows = account.limits.map((limit) => windowRow(limit, idle, nowMs));
    for (const key of idle) if (!windows.some((row) => row.key === key)) windows.push(absentWindow(key, KEY_SECONDS[key] ?? null, "idle"));
    for (const expected of EXPECTED[display.family ?? ""] ?? (account.provider === "anthropic" ? EXPECTED.claude! : [])) {
      if (!windows.some((row) => row.key === expected.key)) windows.push(absentWindow(expected.key, expected.seconds, "not_reported"));
    }
    group(display).rows.push({ ...display, id: account.accountRef, provider: account.provider, windows: sortWindows(windows), check });
  }

  // A pooled account the hub lists with no stored reading: idle, failing, unsupported or not asked yet.
  for (const source of sources) {
    for (const entry of source.accounts) {
      if (seen.has(entry.accountRef)) continue;
      const check = checkOf(source, entry, nowMs);
      const idle = check.state === "ok" || check.state === "idle" ? entry.idle : [];
      const windows = idle.map((key) => absentWindow(key, KEY_SECONDS[key] ?? null, "idle"));
      for (const expected of EXPECTED[entry.provider] ?? []) {
        if (!windows.some((row) => row.key === expected.key)) windows.push(absentWindow(expected.key, expected.seconds, "not_reported"));
      }
      const prefix = `${source.label} · `;
      group({ label: "", providerLabel: "", family: null, sourceKind: "cliproxy", sourceId: source.id, sourceLabel: source.label, ordinal: null, listed: true }).rows.push({
        id: entry.accountRef,
        provider: FAMILY_PROVIDER[entry.provider] ?? null,
        label: entry.name ?? (entry.label.startsWith(prefix) ? entry.label.slice(prefix.length) : entry.label),
        providerLabel: FAMILY_NAME[entry.provider] ?? upperFirst(entry.provider),
        family: FAMILY_NAME[entry.provider] ? entry.provider : null,
        sourceKind: "cliproxy",
        sourceId: source.id,
        sourceLabel: source.label,
        ordinal: entry.ordinal ?? null,
        listed: true,
        duplicateOf: entry.duplicateOf ?? null,
        planLabel: null,
        windows: sortWindows(windows),
        check,
      });
    }
  }

  const rank = (row: PlanAccountRow) => {
    const at = FAMILY_ORDER.indexOf(row.family ?? "");
    return at < 0 ? FAMILY_ORDER.length : at;
  };
  const ordered = [...groups].sort(([a], [b]) => (a === "local" ? 1 : 0) - (b === "local" ? 1 : 0));
  return ordered.map(([key, held]) => ({
    key,
    sourceKind: held.sourceKind,
    sourceId: held.sourceId,
    sourceLabel: held.sourceLabel,
    hub: held.hub,
    accounts: held.rows.sort(
      (a, b) =>
        rank(a) - rank(b) ||
        a.providerLabel.localeCompare(b.providerLabel) ||
        (a.ordinal ?? Number.MAX_SAFE_INTEGER) - (b.ordinal ?? Number.MAX_SAFE_INTEGER) ||
        a.label.localeCompare(b.label),
    ),
  }));
}
