import type { DatabaseSync } from "node:sqlite";
import { readConfig } from "../../config/file.js";
import { discoveredKey, readUsageAccountsWithMappings, usageHome, type BillingMode, type UsageAccount } from "../telemetry/account-mappings.js";
import { attributeRequest, usageBindings } from "../telemetry/usage-attribution.js";
import { hasTokens, requestColumns, sourcePriority, type UsageRequest, type UsageSessionCost } from "../telemetry/usage-ledger.js";
import { sumCosts, sumTokens, usageTotals, type UsageCostTotal, type UsageTotals } from "../telemetry/usage-totals.js";
import { monthLength } from "./cost-model.js";
import { nextDate, Zone } from "./local-time.js";

export interface UsageCoverage {
  scope: "this_computer";
  captureEnabled: boolean;
  capturedRequests: number;
  pricedRequests: number;
  unpricedRequests: number;
  unclassifiedRequests: number;
  /** Sessions with at least one request that has no unambiguous account. */
  unmatchedSessions: number;
  currencies: string[];
  lifetimeExcludedSessions: number;
  /** Number of excluded snapshot rows, including multiple currencies per session. */
  lifetimeExcludedCount: number;
}

/** A joint breakdown keeps the workspace and day for each account's billing month.
 * Each cost retains its currency and provenance, including zero-valued prices. */
export interface UsageGroup extends UsageTotals {
  costAccountId: string | null;
  discoveredKey: string | null;
  billingMode: BillingMode;
  label: string | null;
  month: string;
  day: string;
  workspaceSlug: string | null;
  capturedRequests: number;
  pricedRequests: number;
}

export interface AnalyticsUsage {
  coverage: UsageCoverage;
  totals: UsageTotals;
  groups: UsageGroup[];
  /** Full edge months for reconciling API bills. Never included in window totals. */
  billingGroups?: UsageGroup[];
}

export interface UsageReaderOptions {
  billingMonths?: ReadonlySet<string>;
  priceRequest?: (row: UsageRequest) => { amount: number; currency: string } | null;
}

function requestPrice(row: UsageRequest, selected: boolean, options: UsageReaderOptions): UsageCostTotal | null {
  if (selected) return { amount: row.costAmount!, currency: row.costCurrency!, costProvenance: row.costProvenance! };
  if (row.costAmount != null || !hasTokens(row)) return null;
  const price = options.priceRequest?.(row);
  return price && Number.isFinite(price.amount) && price.amount >= 0 && /^[A-Z]{3}$/.test(price.currency)
    ? { amount: price.amount, currency: price.currency, costProvenance: "model_priced" } : null;
}

/** Return uses inclusive local date keys. Exact instants already describe [from, to). */
export function readAnalyticsUsage(
  hubDb: DatabaseSync,
  window: { from: string; to: string; tz: string },
  options: UsageReaderOptions = {},
): AnalyticsUsage {
  const captureEnabled = readConfig(usageHome(hubDb)).config.telemetry.budgetCapture;
  const coverage: UsageCoverage = {
    scope: "this_computer", captureEnabled, capturedRequests: 0, pricedRequests: 0, unpricedRequests: 0,
    unclassifiedRequests: 0, unmatchedSessions: 0, currencies: [], lifetimeExcludedCount: 0, lifetimeExcludedSessions: 0,
  };
  if (!captureEnabled || !hubDb.prepare("SELECT 1 FROM sqlite_master WHERE name='analytics_account_mappings'").get()) {
    return { coverage, totals: usageTotals([]), groups: [] };
  }
  const zone = Zone.of(window.tz);
  const from = new Date(window.from.length === 10 ? zone.startOf(window.from) : window.from).toISOString();
  const until = new Date(window.to.length === 10 ? zone.startOf(nextDate(window.to)) : window.to).toISOString();
  const start = zone.dateOf(from).slice(0, 7);
  const end = window.to.length === 10 ? window.to.slice(0, 7) : zone.dateOf(new Date(Date.parse(until) - 1).toISOString()).slice(0, 7);
  const scanFrom = options.billingMonths?.has(start) ? new Date(zone.startOf(start + "-01")).toISOString() : from;
  const scanUntil = options.billingMonths?.has(end)
    ? new Date(zone.startOf(nextDate(end + "-" + monthLength(end)))).toISOString() : until;
  const bindings = usageBindings(hubDb);
  const accounts = new Map<string, UsageAccount>();
  for (const account of readUsageAccountsWithMappings(hubDb, { from: scanFrom, until: scanUntil })) {
    accounts.set(account.discoveredKey, account);
    for (const alias of account.aliases) accounts.set(discoveredKey(account.providerId, alias), account);
  }

  const buckets = new Map<string, UsageGroup>();
  const billing = new Map<string, UsageGroup>();
  function group(target: typeof buckets, at: string, account: UsageAccount | null, workspaceSlug: string | null): UsageGroup {
    const day = zone.dateOf(at);
    const key = JSON.stringify([account?.costAccountId, account?.costAccountId ? null : account?.discoveredKey,
      account?.billingMode, workspaceSlug, day]);
    let entry = target.get(key);
    if (!entry) {
      entry = {
        day, month: day.slice(0, 7), workspaceSlug, costAccountId: account?.costAccountId ?? null,
        discoveredKey: account?.discoveredKey ?? null, billingMode: account?.billingMode ?? "unclassified",
        label: account?.label ?? null, capturedRequests: 0, pricedRequests: 0, ...sumTokens([]), costs: [],
      };
      target.set(key, entry);
    } else if (entry.discoveredKey !== account?.discoveredKey) {
      // Multiple local identities can deliberately share one cost-model account.
      entry.discoveredKey = null;
    }
    return entry;
  }

  const sessionKey = (row: UsageSessionCost | UsageRequest) => row.harness + "\0" + row.sessionRef;
  const snapshots = new Map<string, UsageSessionCost[]>();
  const costs = hubDb.prepare(`SELECT harness, session_ref AS sessionRef, source, currency, observed_at AS observedAt,
    cost_amount AS costAmount, cost_provenance AS costProvenance FROM usage_session_costs
    WHERE observed_at >= ? AND observed_at < ? ORDER BY observed_at`).iterate(scanFrom, scanUntil);
  for (const row of costs as unknown as Iterable<UsageSessionCost>) {
    const held = snapshots.get(sessionKey(row)) ?? [];
    held.push(row);
    snapshots.set(sessionKey(row), held);
  }
  const outside = hubDb.prepare(`SELECT 1 FROM (
      SELECT observed_at FROM usage_requests WHERE session_ref=? AND harness=?
      UNION ALL
      SELECT observed_at FROM usage_session_costs WHERE session_ref=? AND harness=?
    ) WHERE observed_at < ? OR observed_at >= ? LIMIT 1`);
  function exclude(rows: UsageSessionCost[]) {
    coverage.lifetimeExcludedSessions++;
    coverage.lifetimeExcludedCount += rows.length;
  }

  // Boundary sessions can feed both windows. Cache only optional model prices
  // by raw request, since attribution can create a different object each time.
  const estimates = options.priceRequest && options.billingMonths?.size ? new WeakMap<UsageRequest, UsageCostTotal | null>() : null;

  // Reconcile one whole session before splitting it. Presence is a lookup, never
  // a join that could multiply a request shared by concurrent attempts.
  function reconcile(rows: UsageRequest[], candidates: UsageSessionCost[], target: typeof buckets, from: string, until: string) {
    const inWindow = target === buckets;
    const first = rows[0];
    if (!first) {
      if (inWindow && candidates.length) exclude(candidates);
      return;
    }
    const attempts = bindings.get(first.sessionRef) ?? [];
    let lifetime: UsageSessionCost[] = [];
    if (candidates.length) {
      // A multi-month report still has to reconcile each invoice independently.
      const month = zone.dateOf(first.observedAt).slice(0, 7);
      const inMonth = (at: string) => zone.dateOf(at).startsWith(month);
      const priority = Math.max(...candidates.map(s => sourcePriority[s.source]));
      lifetime = candidates.filter(s => sourcePriority[s.source] === priority);
      if (attempts.some(a => a.startedAt < from || a.startedAt >= until || !inMonth(a.startedAt)) ||
          !inMonth(rows.at(-1)!.observedAt) || candidates.some(s => !inMonth(s.observedAt)) ||
          outside.get(first.sessionRef, first.harness, first.sessionRef, first.harness, from, until)) {
        if (inWindow) exclude(candidates);
        lifetime = [];
      }
    }
    let unmatched = false;
    const owners = new Set<UsageAccount | null>();
    const workspaces = new Set<string | null>();
    const total = usageTotals(rows, lifetime, [], [], (request, pricing) => {
      const row = attributeRequest(request, attempts);
      const account = row.accountId ? accounts.get(discoveredKey(row.providerId ?? null, row.accountId)) ?? null : null;
      const workspace = row.workspaceSlug ?? null;
      owners.add(account);
      workspaces.add(workspace);
      if (!account) unmatched = true;
      const entry = group(target, row.observedAt, account, workspace);
      entry.capturedRequests++;
      if (inWindow && entry.billingMode === "unclassified") coverage.unclassifiedRequests++;
      Object.assign(entry, sumTokens([entry, { ...row, tokens: row.totalTokens }]));
      if (pricing === "session") entry.pricedRequests++;
      else {
        let price = estimates?.get(request);
        if (price === undefined) {
          price = requestPrice(row, pricing === "request", options);
          if (row.costAmount == null) estimates?.set(request, price);
        }
        if (price) {
          entry.pricedRequests++;
          entry.costs = sumCosts([...entry.costs, price]);
        }
      }
    });
    if (inWindow && unmatched) coverage.unmatchedSessions++;
    if (total.costs.some(price => price.sessionLifetime)) {
      for (const snapshot of lifetime) {
        // A session-wide charge cannot be assigned to one of several owners.
        const owner = owners.size === 1 ? [...owners][0]! : null;
        const workspace = workspaces.size === 1 ? [...workspaces][0]! : null;
        const entry = group(target, snapshot.observedAt, owner, workspace);
        entry.costs = sumCosts([...entry.costs, {
          amount: snapshot.costAmount, currency: snapshot.currency, costProvenance: snapshot.costProvenance, sessionLifetime: true,
        }]);
      }
    }
  }

  // One ledger scan. Partial billing months need two reconciliations:
  // a lifetime price valid for the month might be invalid for the selected days.
  const edges = new Set([...(scanFrom !== from ? [start] : []), ...(scanUntil !== until ? [end] : [])]);
  const selected = (row: UsageRequest | UsageSessionCost) => row.observedAt >= from && row.observedAt < until;
  function consume(rows: UsageRequest[]) {
    if (!rows.length) return;
    const id = sessionKey(rows[0]!);
    const candidates = snapshots.get(id) ?? [];
    snapshots.delete(id);
    if (edges.size && rows.some(row => edges.has(zone.dateOf(row.observedAt).slice(0, 7)))) {
      reconcile(rows, candidates, billing, scanFrom, scanUntil);
      reconcile(rows.filter(selected), candidates.filter(selected), buckets, from, until);
    } else {
      reconcile(rows, candidates.filter(selected), buckets, from, until);
    }
  }
  const requests = hubDb.prepare(`SELECT ${requestColumns} FROM usage_requests
    WHERE observed_at >= ? AND observed_at < ? ORDER BY harness, session_ref, observed_at, request_key`).iterate(scanFrom, scanUntil);
  let session: UsageRequest[] = [];
  for (const row of requests as unknown as Iterable<UsageRequest>) {
    if (session.length && sessionKey(session[0]!) !== sessionKey(row)) {
      consume(session);
      session = [];
    }
    session.push(row);
  }
  consume(session);
  // An observation timestamp alone does not bound the lifetime it measures.
  for (const remaining of snapshots.values()) {
    const included = remaining.filter(selected);
    if (included.length) exclude(included);
  }
  const groups = [...buckets.values()].sort((a, b) => a.day.localeCompare(b.day));
  const totals = { ...sumTokens(groups), costs: sumCosts(groups.flatMap(g => g.costs)) };
  for (const entry of groups) {
    coverage.capturedRequests += entry.capturedRequests;
    coverage.pricedRequests += entry.pricedRequests;
  }
  coverage.unpricedRequests = coverage.capturedRequests - coverage.pricedRequests;
  coverage.currencies = [...new Set(totals.costs.map(c => c.currency))].sort();
  return { coverage, totals, groups, ...(billing.size ? { billingGroups: [...billing.values()] } : {}) };
}
