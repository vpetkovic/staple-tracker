/** The machine-local ledger is independent of workspace analytics and the configured cost model. */
import type { DatabaseSync } from "node:sqlite";
import { hasTokens, type UsageRequest, type UsageSessionCost } from "../telemetry/usage-ledger.js";
import { sumTokens, usageTotals, type UsageCostTotal, type UsageTotals } from "../telemetry/usage-totals.js";
import type { Caveat, WrappedLocalUsage, WrappedReport } from "./contract.js";
import { nextDate, Zone } from "./local-time.js";

type Group = { totalTokens: number | null; requestsCount: number };

function count<K>(groups: Map<K, Group>, key: K, tokens: number | null): void {
  const group = groups.get(key) ?? { totalTokens: null, requestsCount: 0 };
  if (tokens !== null) group.totalTokens = (group.totalTokens ?? 0) + tokens;
  group.requestsCount++;
  groups.set(key, group);
}

function ranked<K>(groups: Map<K, Group>) {
  return [...groups].sort(([a, x], [b, y]) => (y.totalTokens ?? -1) - (x.totalTokens ?? -1) || String(a).localeCompare(String(b)));
}

/** Match usageTotals' session fallback before splitting the requests by day or model. */
function measuredRequests(rows: UsageRequest[]) {
  const sources = new Set(rows.filter(hasTokens).map((r) => r.tokenSource ?? r.source));
  return rows.filter((row) => {
    const source = row.tokenSource ?? row.source;
    if (source === "acp") return !sources.has("host") && !sources.has("claude_transcript") && !sources.has("codex_rollout");
    if (source === "codex_cumulative") return !sources.has("host") && !sources.has("acp");
    return true;
  });
}

export function readHubLocalUsage(
  hubDb: DatabaseSync,
  window: Pick<WrappedReport["period"], "from" | "to" | "tz">,
): WrappedLocalUsage | null {
  const tables = hubDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('usage_requests','usage_session_costs')").all();
  if (tables.length !== 2) return null;
  const zone = Zone.of(window.tz);
  const from = new Date(zone.startOf(window.from)).toISOString();
  const until = new Date(zone.startOf(nextDate(window.to))).toISOString();
  let earliest = until;
  const snapshots = hubDb.prepare(`
    SELECT harness, session_ref AS sessionRef, source, currency, observed_at AS observedAt,
           cost_amount AS costAmount, cost_provenance AS costProvenance
      FROM usage_session_costs WHERE observed_at >= ? AND observed_at < ?`).all(from, until) as unknown as UsageSessionCost[];
  const sessionCosts = new Map<string, UsageSessionCost[]>();
  const key = (row: UsageRequest | UsageSessionCost) => row.harness + "\0" + row.sessionRef;
  for (const row of snapshots) {
    if (row.observedAt < earliest) earliest = row.observedAt;
    const costs = sessionCosts.get(key(row)) ?? [];
    costs.push(row);
    sessionCosts.set(key(row), costs);
  }

  const byDay = new Map<string, Group>();
  const byModel = new Map<string | null, Group>();
  const byHarness = new Map<string, Group>();
  const totals: UsageTotals[] = [];
  const prices: UsageCostTotal[] = [];
  let requestsCount = 0;
  let incomplete = 0;
  // Bound memory to one session of requests at a time. A lifetime price and its
  // underlying request prices compete in usageTotals, never in separate sums.
  const consume = (session: UsageRequest[]) => {
    if (!session.length) return;
    const id = key(session[0]!);
    const total = usageTotals(session, sessionCosts.get(id));
    sessionCosts.delete(id);
    totals.push(total);
    prices.push(...total.costs);
    for (const row of measuredRequests(session)) {
      requestsCount++;
      if (row.totalTokens === null) incomplete++;
      count(byDay, zone.dateOf(row.observedAt), row.totalTokens);
      count(byModel, row.model, row.totalTokens);
      count(byHarness, row.harness, row.totalTokens);
    }
  };
  const requests = hubDb.prepare(`
    SELECT harness, session_ref AS sessionRef, observed_at AS observedAt, source, token_source AS tokenSource,
           model, input_tokens AS inputTokens, cache_read_tokens AS cacheReadTokens, cache_write_tokens AS cacheWriteTokens,
           output_tokens AS outputTokens, reasoning_tokens AS reasoningTokens, total_tokens AS totalTokens,
           cost_amount AS costAmount, cost_currency AS costCurrency, cost_provenance AS costProvenance
      FROM usage_requests WHERE observed_at >= ? AND observed_at < ?
     ORDER BY harness, session_ref, observed_at, request_key`).iterate(from, until);
  let session: UsageRequest[] = [];
  for (const row of requests as unknown as Iterable<UsageRequest>) {
    if (row.observedAt < earliest) earliest = row.observedAt;
    if (session.length && key(session[0]!) !== key(row)) {
      consume(session);
      session = [];
    }
    session.push(row);
  }
  consume(session);
  for (const costs of sessionCosts.values()) prices.push(...usageTotals([], costs).costs);
  if (!requestsCount && !prices.length) return null;

  const currencies = new Set(prices.map((price) => price.currency));
  const currency = currencies.size === 1 ? prices[0]!.currency : null;
  const caveats: Caveat[] = [];
  if (incomplete) caveats.push({ code: "local_usage_partial", count: incomplete, of: requestsCount });
  if (currencies.size > 1) caveats.push({ code: "local_cost_mixed_currencies", count: currencies.size, of: null });
  const lifetime = prices.filter((p) => p.sessionLifetime).length;
  if (lifetime) caveats.push({ code: "local_cost_session_snapshot", count: lifetime, of: null });
  const estimated = prices.filter((p) => p.costProvenance !== "reported").length;
  if (estimated) caveats.push({ code: "local_cost_estimated", count: estimated, of: null });
  const { tokens, ...counts } = sumTokens(totals);
  const input = (counts.inputTokens ?? 0) + (counts.cacheReadTokens ?? 0) + (counts.cacheWriteTokens ?? 0);
  const best = ranked(byDay)[0];
  return {
    scope: "this_computer", since: zone.dateOf(earliest), requestsCount, totalTokens: tokens, ...counts,
    cacheHitRate: input && counts.cacheReadTokens !== null && counts.inputTokens !== null ? counts.cacheReadTokens / input : null,
    currency, recordedCost: currency === null ? null : prices.reduce((sum, row) => sum + row.amount, 0),
    heaviestDay: best && best[1].totalTokens !== null ? { date: best[0], totalTokens: best[1].totalTokens } : null,
    byHarness: ranked(byHarness).map(([harness, group]) => ({ harness, ...group })),
    byModel: ranked(byModel).map(([model, group]) => ({ model, ...group })),
    caveats,
  };
}
