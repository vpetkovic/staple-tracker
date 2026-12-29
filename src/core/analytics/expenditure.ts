import type { CostProvenance } from "../telemetry/usage-ledger.js";
import type { Expenditure, ExpenditureLine, SpendEvidence, SubscriptionPerformance } from "./contract.js";
import { activeProfile, inForce, kindOf, monthLength, monthlyCostOf, type AiSpendEntry, type CostModel, type RoiResult } from "./cost-model.js";
import type { AnalyticsUsage, UsageGroup } from "./usage-reader.js";

interface Allocation {
  share: number;
  method: ExpenditureLine["workspaceMethod"];
  unallocated: number;
}

interface Scope {
  hub: boolean;
  workspaces: ReadonlySet<string>;
  selected: ReadonlySet<string>;
  fallback: (entry: AiSpendEntry) => Allocation;
}

function performance(subscriptionFees: number, apiEquivalentValue: number | null): SubscriptionPerformance {
  return {
    subscriptionFees, apiEquivalentValue,
    leverage: subscriptionFees > 0 && apiEquivalentValue !== null ? apiEquivalentValue / subscriptionFees : null,
    differenceAgainstList: apiEquivalentValue === null ? null : apiEquivalentValue - subscriptionFees,
  };
}

function combined(lines: readonly SubscriptionPerformance[]) {
  let fees = 0;
  let value: number | null = null;
  for (const line of lines) {
    fees += line.subscriptionFees;
    if (line.apiEquivalentValue !== null) value = (value ?? 0) + line.apiEquivalentValue;
  }
  return performance(fees, value);
}

function prices(groups: UsageGroup[], currency: string, scope: Scope) {
  let total = 0, selected = 0, unallocated = 0;
  let complete = true, daily = true, priced = false;
  const usageBySource: Partial<Record<CostProvenance, number>> = {};
  const provenance = new Set<SpendEvidence>();
  for (const group of groups) {
    if (group.pricedRequests < group.capturedRequests) complete = false;
    for (const price of group.costs) {
      if (price.currency !== currency || (group.billingMode === "pay_as_you_go" && price.costProvenance === "api_equivalent")) {
        complete = false;
        continue;
      }
      if (price.sessionLifetime) daily = false;
      priced = true;
      total += price.amount;
      const allocated = group.workspaceSlug !== null && scope.workspaces.has(group.workspaceSlug);
      if (!allocated) unallocated += price.amount;
      if (scope.hub || (allocated && scope.selected.has(group.workspaceSlug!))) {
        selected += price.amount;
        const source = price.costProvenance;
        usageBySource[source] = (usageBySource[source] ?? 0) + price.amount;
        provenance.add(source === "reported" ? "reported" : "estimated");
      }
    }
  }
  return { total, selected, usageBySource, unallocated, daily, complete: complete && priced, provenance };
}

function owns(entry: AiSpendEntry, group: UsageGroup) {
  const billing = kindOf(entry) === "api" ? "pay_as_you_go" : "subscription";
  return group.billingMode === billing && group.costAccountId !== null && entry.accountIds?.includes(group.costAccountId);
}

/** Resolve one bill, then allocate it. The invoice covers the entry's linked accounts together. */
function resolveMonth(entry: AiSpendEntry, month: string, fraction: number, groups: UsageGroup[], billing: UsageGroup[],
  currency: string, scope: Scope, assumed: boolean, days: ReadonlySet<string>, captureEnabled: boolean) {
  const kind = kindOf(entry);
  const sub = kind === "subscription";
  let captured = prices(groups, currency, scope);
  const whole = billing === groups ? captured : prices(billing, currency, scope);
  const selectedComplete = captureEnabled && !groups.some(g => g.pricedRequests < g.capturedRequests) && (groups.length === 0 || captured.complete);
  const monthComplete = captureEnabled && !billing.some(g => g.pricedRequests < g.capturedRequests) && (billing.length === 0 || whole.complete);
  const invoice = entry.invoices?.find(i => i.month === month)?.amount ?? null;
  const automatic = entry.costSource === "automatic";
  const fallback = monthlyCostOf(entry);
  const partialMonth = fraction < 1;
  let allocationMethod: ExpenditureLine["allocationMethod"] = partialMonth ? "calendar_days" : "full_month";
  let provenance: SpendEvidence[] = [assumed ? "assumed" : "manual"];
  let cash = fallback * fraction;
  let localOnly = false;
  let unknown = fallback === 0;
  if (invoice !== null) {
    provenance = ["invoice"];
    unknown = false;
    cash = invoice * fraction;
    if (partialMonth && whole.complete && whole.daily && whole.total > 0) {
      // Numerator and denominator must use the same session reconciliation.
      captured = prices(billing.filter(group => days.has(group.day)), currency, scope);
      cash = invoice * captured.total / whole.total;
      allocationMethod = "daily_spend";
    }
  } else if (automatic && (fallback === 0 || (monthComplete && selectedComplete))) {
    provenance = [...captured.provenance];
    localOnly = true;
    unknown = fallback > 0 ? !(monthComplete && selectedComplete) : !selectedComplete;
    cash = captured.total;
    allocationMethod = "captured";
  }
  // A manual fallback replaces partial capture. Never multiply it by the share
  // of an incomplete sample. Unattributed metered requests stay unallocated.
  const weighted = captured.total > 0 && (sub
    ? entry.allocation !== "agent_hours" && captured.complete
    : localOnly || (invoice !== null && captured.complete));
  const allocation: Allocation = weighted ? {
    method: sub ? "usage" : "requests",
    share: captured.selected / captured.total,
    unallocated: captured.unallocated / captured.total,
  } : scope.fallback(entry);
  const cashCost = localOnly ? captured.selected : cash * allocation.share;
  const line: ExpenditureLine = {
    id: entry.id, label: entry.label, kind, month, accountIds: entry.accountIds ?? [],
    cashCost, meteredCharges: sub ? 0 : captured.selected, usageBySource: captured.usageBySource,
    invoiceAmount: invoice, invoiceDifference: invoice === null ? null : invoice - whole.total,
    ...performance(sub ? cashCost : 0, sub && captured.provenance.size ? captured.selected : null),
    provenance, localOnly, allocationMethod, workspaceMethod: allocation.method,
    unallocatedHub: localOnly ? captured.unallocated : cash * allocation.unallocated,
    partial: unknown || (sub && groups.length > 0 && !captured.complete),
  };
  return { line, cash, unknown };
}

/** One cash basis shared by both hiring scenarios and Wrapped. The hub always
 * retains idle seats and charges for unknown or unavailable workspaces. */
export function resolveExpenditure(model: CostModel, days: readonly string[], usage: AnalyticsUsage | undefined, scope: Scope) {
  const profile = activeProfile(model);
  const { currency } = model.scenario;
  const selectedDays = new Set(days);
  const months = new Map<string, number>();
  for (const day of days) {
    const month = day.slice(0, 7);
    months.set(month, (months.get(month) ?? 0) + 1);
  }
  const foreign = new Map<string, number>();
  for (const price of usage?.totals.costs ?? []) {
    if (price.currency !== currency) foreign.set(price.currency, (foreign.get(price.currency) ?? 0) + price.amount);
  }
  const coverage = usage?.coverage;
  const entries: ExpenditureLine[] = [];
  let aiSpendHub = 0, unlinkedRequests = 0;
  let unknown = !!coverage?.unclassifiedRequests;
  const costs = new Map<string, number>();
  for (const [month, count] of months) {
    const active = profile.entries.filter(entry => inForce(entry, month));
    const groups = usage?.groups.filter(g => g.month === month) ?? [];
    const fraction = count / monthLength(month);
    const billing = fraction < 1 ? usage?.billingGroups?.filter(g => g.month === month) : undefined;
    let covered = profile.spendConfirmedFree || groups.some(g => g.billingMode === "free");
    for (const group of groups) {
      if (group.billingMode === "unclassified") unknown = true;
      else if (group.billingMode !== "free" && !active.some(entry => owns(entry, group))) {
        unlinkedRequests += group.capturedRequests;
        unknown = true;
      }
    }
    for (const entry of active) {
      const linked = groups.filter(g => owns(entry, g));
      const full = billing?.length ? billing.filter(g => owns(entry, g)) : linked;
      const result = resolveMonth(entry, month, fraction, linked, full, currency, scope,
        !!profile.assumed?.includes(`entries.${entry.id}.monthlyAmount`), selectedDays, coverage?.captureEnabled ?? false);
      const { line, cash } = result;
      entries.push(line);
      aiSpendHub += cash;
      costs.set(entry.id, (costs.get(entry.id) ?? 0) + line.cashCost);
      if (!result.unknown) covered = true;
      else if (entry.costSource === "automatic" || linked.length) unknown = true;
    }
    if (!covered) unknown = true;
  }
  const subscriptions = profile.entries.filter(e => kindOf(e) === "subscription" && costs.has(e.id)).map(({ id, label }) => ({
    id, label, ...combined(entries.filter(line => line.id === id)),
  }));
  const spendStatus: RoiResult["spendStatus"] = unknown ? "unknown"
    : entries.some(line => line.provenance.includes("assumed")) ? "assumed" : "confirmed";
  const expenditure: Expenditure = {
    entries, subscriptions, ...combined(subscriptions),
    cashCost: entries.reduce((sum, line) => sum + line.cashCost, 0),
    apiCost: entries.reduce((sum, line) => sum + (line.kind === "api" ? line.cashCost : 0), 0),
    localOnly: entries.some(line => line.localOnly),
    partial: unknown || entries.some(line => line.partial),
    coverage: {
      captureEnabled: coverage?.captureEnabled ?? false, capturedRequests: coverage?.capturedRequests ?? 0,
      pricedRequests: coverage?.pricedRequests ?? 0, unpricedRequests: coverage?.unpricedRequests ?? 0,
      unclassifiedRequests: coverage?.unclassifiedRequests ?? 0,
      unlinkedRequests, unmatchedSessions: coverage?.unmatchedSessions ?? 0,
      foreignCurrencies: [...foreign].map(([currency, amount]) => ({ currency, amount })),
      lifetimeExcludedSessions: coverage?.lifetimeExcludedSessions ?? 0,
    },
  };
  return {
    expenditure, spendStatus, aiSpendHub,
    aiEntries: profile.entries.map(entry => ({ entry, cost: costs.get(entry.id) ?? 0 })),
    unallocatedAiSpendHub: entries.reduce((sum, line) => sum + line.unallocatedHub, 0),
  };
}
