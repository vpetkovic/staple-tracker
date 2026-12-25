/**
 * Harness-agnostic machine usage reader (`GET /api/usage`).
 *
 * Composes:
 *   1. Managed hook readiness & live deliveries across all 8 providers (`hook-manager.ts`)
 *   2. Turn activity from Stop hooks and ACP turns (`agent-turns.ts`)
 *   3. Request measurements and cumulative session costs from the local usage ledger
 *   4. Active & recent ticket attempts across open workspaces
 *   5. Optional Claude/Codex plan-limit headroom (`read-budget.ts`)
 *   6. The CLIProxyAPI hubs and their pooled accounts' last check (`polling/cliproxy-run.ts`)
 */
import { hostname } from "node:os";
import { readConfig } from "../../config/file.js";
import { agentName } from "../acp.js";
import { managedHookOverview, type ManagedHookRow } from "../hook-manager.js";
import { HOOK_PROVIDERS } from "../run-hook-providers.js";
import type { WorkspaceStore } from "../store.js";
import { visibleSql } from "../visibility.js";
import { readAcpWindow, type AcpUsage } from "./acp-usage.js";
import { readUsageLedger } from "./usage-ledger.js";
import { sumCosts, sumTokens, usageTotals, type UsageTotals } from "./usage-totals.js";
export type { UsageCostTotal } from "./usage-totals.js";
import { readAgentTurns, type AgentTurnRecord } from "./agent-turns.js";
import { PROXY_FAMILIES, proxyFamilyOf, type ProxyFamily } from "./polling/cliproxy.js";
import { proxySourcesStatus, type ProxySourceStatus } from "./polling/cliproxy-run.js";
import { readBudget, type AccountBudget, type BudgetView } from "./read-budget.js";

export interface UsageAgentActivity extends UsageTotals {
  readonly hostUsage: boolean;
  readonly harness: string;
  readonly provider: string | null;
  readonly label: string;
  readonly detected: boolean;
  readonly hook: ManagedHookRow | null;
  readonly lastActiveAt: string | null;
  readonly turnsToday: number;
  readonly turns7d: number;
  /**
   * False when `turnsToday`/`turns7d` cannot be trusted as counts: capture is off (turns are not
   * logged), nothing on this machine could count this agent's turns, or its hook delivered a turn
   * that was not logged (the staple the hook runs predates turn logging). Then the counts are
   * unknown, not 0, and `measurementNote` says why.
   */
  readonly turnsMeasured: boolean;
  readonly sessions7d: number;
  readonly models: readonly string[];
  readonly activeTickets: readonly { ref: string; title: string; workspace: string }[];
  readonly recentTickets: readonly { ref: string; title: string; workspace: string; lastAt: string }[];
  readonly measurementNote: string | null;
}

export interface UsageDailyPoint {
  readonly day: string;
  readonly totalTurns: number;
  readonly byHarness: Readonly<Record<string, number>>;
}

/**
 * How a plan-limit account is named on a page: never its raw `accountRef`, never an email.
 * Additive: a payload without it still renders from `provider` and `accountRef`.
 */
export interface PlanAccountDisplay {
  /** `Claude #1`, the hub's own label for the sign-in, or a local account's ref (`claude-max`). */
  readonly label: string;
  /** `Claude`, `Codex`, `Antigravity`, `Gemini`, else the provider in words. */
  readonly providerLabel: string;
  /** The hub family this account was read as; null for an account not read through a hub. */
  readonly family: ProxyFamily | null;
  /** `cliproxy`: read through a CLIProxyAPI hub. `local`: a binding on this computer. */
  readonly sourceKind: "cliproxy" | "local";
  /** The hub's id (`cliproxy-nas`); null for a local account. */
  readonly sourceId: string | null;
  /** The hub's label (`NAS`), or `This computer`. */
  readonly sourceLabel: string;
  /** 1-based place among the hub's accounts of one provider; null when local or no longer listed. */
  readonly ordinal: number | null;
  /**
   * False when the hub no longer lists this sign-in (or the hub was removed): its readings are
   * kept until their windows end, but nothing new will arrive.
   */
  readonly listed: boolean;
  /**
   * The `accountRef` of the account this one is the same subscription as (signed in twice on
   * the hub, so its readings are that one's): not a second allowance. Null when it is not.
   */
  readonly duplicateOf: string | null;
  /** The subscription tier in words (`Pro Lite`, `Max 20x`), from a reading's `planTier`; null when unknown or not one this build can name. */
  readonly planLabel: string | null;
}

/** Plan tiers a provider reports, by their letters only (`prolite`, `default_claude_max_20x` → `defaultclaudemax20x`). */
const PLAN_TIERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(chatgpt)?prolite$/, "Pro Lite"],
  [/^(chatgpt)?pro$/, "Pro"],
  [/^(chatgpt)?plus$/, "Plus"],
  [/^(chatgpt)?go$/, "Go"],
  [/^(chatgpt)?free$/, "Free"],
  [/^(chatgpt)?team$/, "Team"],
  [/^(chatgpt)?business$/, "Business"],
  [/^(chatgpt)?enterprise$/, "Enterprise"],
  [/^(chatgpt)?edu(cation)?$/, "Edu"],
  [/^(default)?(claude)?max20x$/, "Max 20x"],
  [/^(default)?(claude)?max5x$/, "Max 5x"],
  [/^(default)?(claude)?max$/, "Max"],
  [/^(default)?claudepro$/, "Pro"],
];

/** A tier as words, or null: a raw provider value is never shown. */
export function planLabelOf(tier: string | null | undefined): string | null {
  if (typeof tier !== "string") return null;
  const letters = tier.toLowerCase().replace(/[^a-z0-9]/g, "");
  return PLAN_TIERS.find(([pattern]) => pattern.test(letters))?.[1] ?? null;
}

/** The newest current window's tier among an account's limits. */
function planLabelFor(account: AccountBudget): string | null {
  for (const limit of account.limits) {
    const label = planLabelOf(limit.window?.planTier);
    if (label !== null) return label;
  }
  return null;
}

export type UsageAccountBudget = AccountBudget & { readonly display?: PlanAccountDisplay };
export type UsageBudgetView = Omit<BudgetView, "accounts"> & { readonly accounts: UsageAccountBudget[] };

const PROVIDER_LABEL: Readonly<Record<string, string>> = { anthropic: "Claude", openai: "Codex", google: "Google" };

const upperFirst = (word: string): string => (word === "" ? word : word[0]!.toUpperCase() + word.slice(1));

/**
 * `cliproxy-nas-claude-21c727b8` as its hub id and family slug (the shape `proxyAccountsOf`
 * mints). A configured hub's id is matched first, so a hyphen in either part cannot misplace the split.
 */
function hubRefParts(accountRef: string, sources: readonly ProxySourceStatus[]): { hubId: string; family: string } | null {
  for (const source of sources) {
    const rest = accountRef.startsWith(`${source.id}-`) ? /^([a-z0-9-]{1,11})-[0-9a-f]{8}$/.exec(accountRef.slice(source.id.length + 1)) : null;
    if (rest) return { hubId: source.id, family: rest[1]! };
  }
  const match = /^(cliproxy-[a-z0-9][a-z0-9-]*)-([a-z0-9]{1,11})-[0-9a-f]{8}$/.exec(accountRef);
  return match === null ? null : { hubId: match[1]!, family: match[2]! };
}

/**
 * Each plan-limit account with its {@link PlanAccountDisplay}: hub accounts by the hub's state
 * (`cliproxy-state.json`), a hub account the hub no longer lists by its ref's shape, the rest
 * as local. Reads nothing but what it is given.
 */
export function withAccountDisplay(budget: BudgetView, sources: readonly ProxySourceStatus[]): UsageBudgetView {
  const accounts = budget.accounts.map((account): UsageAccountBudget => {
    const providerWord = PROVIDER_LABEL[account.provider ?? ""] ?? upperFirst(account.provider ?? "");
    for (const source of sources) {
      const listed = source.accounts.find((entry) => entry.accountRef === account.accountRef);
      if (listed === undefined) continue;
      const family = proxyFamilyOf(listed.provider);
      return {
        ...account,
        display: {
          label: listed.name ?? listed.label,
          providerLabel: family === null ? upperFirst(listed.provider) : PROXY_FAMILIES[family].name,
          family,
          sourceKind: "cliproxy",
          sourceId: source.id,
          sourceLabel: source.label,
          ordinal: listed.ordinal ?? null,
          listed: true,
          duplicateOf: listed.duplicateOf ?? null,
          planLabel: planLabelFor(account),
        },
      };
    }
    const parts = hubRefParts(account.accountRef, sources);
    if (parts !== null) {
      const family = proxyFamilyOf(parts.family);
      const hub = sources.find((source) => source.id === parts.hubId);
      const providerLabel = family === null ? providerWord || upperFirst(parts.family) : PROXY_FAMILIES[family].name;
      return {
        ...account,
        display: {
          label: `${providerLabel} account`,
          providerLabel,
          family,
          sourceKind: "cliproxy",
          sourceId: parts.hubId,
          sourceLabel: hub?.label ?? parts.hubId.slice("cliproxy-".length),
          ordinal: null,
          listed: false,
          duplicateOf: null,
          planLabel: planLabelFor(account),
        },
      };
    }
    return {
      ...account,
      display: {
        label: account.accountRef,
        providerLabel: providerWord || "Unknown provider",
        family: null,
        sourceKind: "local",
        sourceId: null,
        sourceLabel: "This computer",
        ordinal: null,
        listed: true,
        duplicateOf: null,
        planLabel: planLabelFor(account),
      },
    };
  });
  return { ...budget, accounts };
}

export interface UsageView extends UsageTotals {
  readonly asOf: string;
  readonly host: string;
  readonly capture: boolean;
  readonly agents: readonly UsageAgentActivity[];
  readonly series: readonly UsageDailyPoint[];
  readonly sessions: readonly AcpUsage[];
  /** Each account carries `display` ({@link PlanAccountDisplay}). */
  readonly planLimits: UsageBudgetView | null;
  /** The configured CLIProxyAPI hubs, each with its pooled accounts' last check. Never a key. */
  readonly proxySources: readonly ProxySourceStatus[];
}

export interface UsageWorkspaceHandle {
  readonly slug: string;
  readonly store: WorkspaceStore;
}

const PROVIDER_TO_HARNESS: Record<string, string> = {
  claude: "claude_code",
  codex: "codex",
  antigravity: "antigravity",
  gemini: "gemini",
  cursor: "cursor",
  copilot: "copilot",
  droid: "droid",
  qwen: "qwen",
};

const HARNESS_TO_PROVIDER: Record<string, string> = Object.fromEntries(
  Object.entries(PROVIDER_TO_HARNESS).map(([provider, harness]) => [harness, provider]),
);

function canonicalHarness(raw: string): string {
  return PROVIDER_TO_HARNESS[raw] ?? agentName(raw, true) ?? raw;
}

function labelForHarness(harness: string): string {
  const providerKey = HARNESS_TO_PROVIDER[harness];
  if (providerKey && HOOK_PROVIDERS[providerKey]) return HOOK_PROVIDERS[providerKey]!.label;
  return harness.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function utcDay(iso: string): string {
  return iso.slice(0, 10);
}

function last7Days(now: Date): string[] {
  const days: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

/** How far apart a hook delivery and the turn it logged may be stamped. */
const TURN_LOG_SLACK_MS = 120_000;

/** Collapse duplicate hook+ACP turn records for the same session within 5 seconds, preferring ACP. */
function dedupTurns(turns: readonly AgentTurnRecord[]): AgentTurnRecord[] {
  const sorted = [...turns].sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt));
  const acpTimes = new Map<string, number[]>();
  for (const t of sorted) {
    if (t.source !== "acp") continue;
    const key = `${canonicalHarness(t.harness)}:${t.sessionRef}`;
    const list = acpTimes.get(key) ?? [];
    list.push(Date.parse(t.endedAt));
    acpTimes.set(key, list);
  }
  return sorted.filter((t) => {
    if (t.source === "acp") return true;
    const key = `${canonicalHarness(t.harness)}:${t.sessionRef}`;
    const times = acpTimes.get(key);
    if (!times) return true;
    const ts = Date.parse(t.endedAt);
    return !times.some((acpTs) => Math.abs(acpTs - ts) <= 5000);
  });
}

function collectWorkspaceAttempts(workspaces: readonly UsageWorkspaceHandle[], sinceIso: string) {
  const byHarness = new Map<
    string,
    {
      active: Array<{ ref: string; title: string; workspace: string }>;
      recent: Array<{ ref: string; title: string; workspace: string; lastAt: string }>;
      models: Set<string>;
      lastAt: string | null;
    }
  >();

  const bucket = (harness: string) => {
    let row = byHarness.get(harness);
    if (!row) {
      row = { active: [], recent: [], models: new Set(), lastAt: null };
      byHarness.set(harness, row);
    }
    return row;
  };

  for (const ws of workspaces) {
    try {
      const rows = ws.store.db
        .prepare(
          `SELECT a.harness, a.agent, a.started_at, a.ended_at, i.identifier, i.title
             FROM attempts a
             JOIN issues i ON i.id = a.issue_id
            WHERE a.harness IS NOT NULL AND ${visibleSql(ws.store.db, "i")}
              AND (a.ended_at IS NULL OR a.started_at >= ? OR a.ended_at >= ?)
            ORDER BY coalesce(a.ended_at, a.started_at) DESC
            LIMIT 200`,
        )
        .all(sinceIso, sinceIso) as Array<{
        harness: string;
        agent: string;
        started_at: string;
        ended_at: string | null;
        identifier: string;
        title: string;
      }>;
      for (const row of rows) {
        let rawHarness: string | null = null;
        let model: string | null = null;
        try {
          const parsed = JSON.parse(row.harness) as { name?: unknown; model?: unknown };
          if (typeof parsed?.name === "string") rawHarness = parsed.name;
          if (typeof parsed?.model === "string") model = parsed.model;
        } catch {
          rawHarness = row.harness;
        }
        if (!rawHarness) continue;
        const harness = canonicalHarness(rawHarness);
        const entry = bucket(harness);
        const lastAt = row.ended_at ?? row.started_at;
        if (!entry.lastAt || lastAt > entry.lastAt) entry.lastAt = lastAt;
        if (model) entry.models.add(model);
        if (row.ended_at === null) {
          if (!entry.active.some((t) => t.ref === row.identifier && t.workspace === ws.slug)) {
            entry.active.push({ ref: row.identifier, title: row.title, workspace: ws.slug });
          }
        } else if (entry.recent.length < 5 && !entry.recent.some((t) => t.ref === row.identifier && t.workspace === ws.slug)) {
          entry.recent.push({ ref: row.identifier, title: row.title, workspace: ws.slug, lastAt });
        }
      }
    } catch {
      /* workspace store may be unavailable or pre-attempts schema; degrade gracefully */
    }
  }
  return byHarness;
}

export function readUsage(
  home: string,
  options: {
    now?: Date;
    env?: NodeJS.ProcessEnv;
    workspaces?: readonly UsageWorkspaceHandle[];
    autoProbe?: boolean;
  } = {},
): UsageView {
  const now = options.now ?? new Date();
  const asOf = now.toISOString();
  const todayDay = utcDay(asOf);
  const days = last7Days(now);
  const since7dIso = `${days[0]!}T00:00:00.000Z`;
  const since7dMs = Date.parse(since7dIso);

  const capture = readConfig(home).config.telemetry.budgetCapture;
  const hooks = managedHookOverview({ home, env: options.env, autoProbe: options.autoProbe });
  const hooksByHarness = new Map<string, ManagedHookRow>();
  for (const h of hooks) hooksByHarness.set(canonicalHarness(h.provider), h);

  const rawTurns = capture ? readAgentTurns(home, since7dMs).filter(t => t.endedAt <= asOf) : [];
  const turns = dedupTurns(rawTurns);
  const window = capture ? readAcpWindow(home, since7dIso) : null;
  const acpSessions = window?.sessions.filter(s => s.observedAt <= asOf) ?? [];
  const { requests, sessionCosts } = readUsageLedger(home, { sinceIso: since7dIso, untilIso: asOf });
  const attemptsByHarness = collectWorkspaceAttempts(options.workspaces ?? [], since7dIso);

  // Union of all known harnesses: all 8 hook providers + any extra ACP/turn/attempt harnesses.
  const allHarnesses = new Set<string>(Object.values(PROVIDER_TO_HARNESS));
  for (const t of turns) allHarnesses.add(canonicalHarness(t.harness));
  for (const s of acpSessions) allHarnesses.add(canonicalHarness(s.harness));
  for (const r of requests) allHarnesses.add(canonicalHarness(r.harness));
  for (const s of sessionCosts) allHarnesses.add(canonicalHarness(s.harness));
  for (const h of attemptsByHarness.keys()) allHarnesses.add(h);

  // Build daily 7-day series
  const seriesMap = new Map<string, { totalTurns: number; byHarness: Record<string, number> }>();
  for (const day of days) seriesMap.set(day, { totalTurns: 0, byHarness: {} });
  for (const t of turns) {
    const day = utcDay(t.endedAt);
    const point = seriesMap.get(day);
    if (!point) continue;
    const harness = canonicalHarness(t.harness);
    point.totalTurns += 1;
    point.byHarness[harness] = (point.byHarness[harness] ?? 0) + 1;
  }

  // Also ensure a hook delivery within the last 7 days with zero logged agent_turns rows (e.g.
  // deliveries recorded before agent-turns.jsonl existed) still surfaces as active!
  const agents: UsageAgentActivity[] = [];
  for (const harness of allHarnesses) {
    const hook = hooksByHarness.get(harness) ?? null;
    const provider = HARNESS_TO_PROVIDER[harness] ?? null;
    const harnessTurns = turns.filter((t) => canonicalHarness(t.harness) === harness);
    const harnessAcp = acpSessions.filter((s) => canonicalHarness(s.harness) === harness);
    const attemptInfo = attemptsByHarness.get(harness);

    let turnsToday = 0;
    const sessionRefs = new Set<string>();
    const models = new Set<string>(attemptInfo?.models ?? []);
    const measured = requests.filter(r => canonicalHarness(r.harness) === harness);
    const snapshots = sessionCosts.filter(s => canonicalHarness(s.harness) === harness);
    const totals = usageTotals(measured, snapshots, harnessTurns, harnessAcp.filter(s => window?.legacy.has(s.sessionRef)));
    let lastActiveAt: string | null = hook?.lastDelivery ?? null;

    const bumpLast = (iso: string | null | undefined) => {
      if (iso && (!lastActiveAt || iso > lastActiveAt)) lastActiveAt = iso;
    };
    bumpLast(attemptInfo?.lastAt);

    for (const t of harnessTurns) {
      bumpLast(t.endedAt);
      if (utcDay(t.endedAt) === todayDay) turnsToday += 1;
      sessionRefs.add(t.sessionRef);
      if (t.model) models.add(t.model);
    }
    for (const s of [...harnessAcp, ...measured, ...snapshots]) {
      bumpLast(s.observedAt);
      sessionRefs.add(s.sessionRef);
    }
    for (const r of measured) if (r.model) models.add(r.model);

    // The hook and the turn log are written together (`commands/run-hook.ts`), so a recent
    // delivery with no hook turn beside it means the staple the hook runs does not log turns.
    const delivered = hook?.lastDelivery ? Date.parse(hook.lastDelivery) : Number.NaN;
    const deliveryUnlogged =
      capture &&
      Number.isFinite(delivered) &&
      delivered >= since7dMs &&
      !rawTurns.some((t) => t.source === "hook" && canonicalHarness(t.harness) === harness && Math.abs(Date.parse(t.endedAt) - delivered) <= TURN_LOG_SLACK_MS);
    const turnsMeasured = capture && (hook?.configured === true || harnessTurns.length > 0 || harnessAcp.length > 0) && !deliveryUnlogged;

    let measurementNote: string | null = null;
    if (!capture && (hook?.configured || harnessTurns.length > 0)) {
      measurementNote = "Usage tracking is off, so turns are not counted";
    } else if (deliveryUnlogged) {
      measurementNote = "The hook is delivering, but the installed staple it runs does not count turns yet. Reinstall staple to count them";
    } else if (totals.tokens === null) {
      if (harnessTurns.length > 0 || hook?.lastDelivery) {
        measurementNote = "Turn activity via hook · no token counts received";
      } else if (hook?.configured) {
        measurementNote = hook.state === "needs_trust" ? "Approve hook in Codex /hooks to start recording turns" : "Hook ready · waiting for first turn";
      }
    }

    agents.push({
      harness,
      provider,
      label: labelForHarness(harness),
      detected: !!hook?.detected || sessionRefs.size > 0 || attemptInfo !== undefined,
      hook,
      lastActiveAt,
      turnsToday,
      turns7d: harnessTurns.length,
      turnsMeasured,
      sessions7d: sessionRefs.size,
      models: [...models].sort(),
      ...totals,
      hostUsage: measured.some(r => r.source === "host"),
      activeTickets: attemptInfo?.active ?? [],
      recentTickets: attemptInfo?.recent ?? [],
      measurementNote,
    });
  }

  // Sort: detected/active first, then most recently active, then label.
  agents.sort((a, b) => {
    const aLive = a.detected || a.lastActiveAt !== null || a.hook?.configured ? 1 : 0;
    const bLive = b.detected || b.lastActiveAt !== null || b.hook?.configured ? 1 : 0;
    if (aLive !== bLive) return bLive - aLive;
    if (a.lastActiveAt && b.lastActiveAt && a.lastActiveAt !== b.lastActiveAt) {
      return b.lastActiveAt.localeCompare(a.lastActiveAt);
    }
    if (a.lastActiveAt && !b.lastActiveAt) return -1;
    if (!a.lastActiveAt && b.lastActiveAt) return 1;
    return a.label.localeCompare(b.label);
  });

  const budget = readBudget(home, { now: asOf });
  const hasPlanLimits = budget.accounts.length > 0;
  const proxySources = proxySourcesStatus(home);

  return {
    asOf,
    host: hostname(),
    capture,
    agents,
    ...sumTokens(agents),
    costs: sumCosts(agents.flatMap(agent => agent.costs)),
    series: days.map((day) => ({ day, ...seriesMap.get(day)! })),
    sessions: acpSessions,
    planLimits: hasPlanLimits ? withAccountDisplay(budget, proxySources) : null,
    proxySources,
  };
}
