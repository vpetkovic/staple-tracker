/**
 * The Analytics read as the server asks for it: a scope of open workspaces in, the contract's
 * answer out. The routes in `src/ui/server.ts` resolve the scope (which workspaces, which of
 * them could not be opened) and call one function here, so the HTTP layer stays a thin parse.
 */
import type { DatabaseSync } from "node:sqlite";
import { priceUsageTokens } from "../telemetry/model-pricing.js";
import { StapleError } from "../types.js";
import type { AgentTypeRule } from "./agent-type.js";
import type { AnalyticsReport, AnalyticsWorkspaceRef, Caveat, CostModelResponse, FlowFigureResponse, FlowsReport, RoiResponse, RoiTicketsResponse, WrappedReport, WrappedYearsResponse } from "./contract.js";
import { COST_MODEL_PARTS, activeProfile, directingTime, monthlyCostOf, resolveRoles, roi, type CostModel } from "./cost-model.js";
import type { AgentType } from "./agent-type.js";
import { readFlowRows } from "./flow-rows.js";
import { flowFigure } from "./flow-figures.js";
import { flowsReport, type FlowsQuery } from "./flows.js";
import { analyticsReport, resolvePeriod, roleTallies, round2, type AnalyticsQuery } from "./metrics.js";
import { resolveExpenditure } from "./expenditure.js";
import { readAnalyticsUsage } from "./usage-reader.js";
import { readHubLocalUsage } from "./local-usage.js";
import { wrappedPeriod, wrappedReport, wrappedYears, type WrappedQuery, type WrappedYearsQuery } from "./wrapped.js";
import { readWorkspaceRows, type WorkspaceRows } from "./rows.js";

/** One workspace the scope covers, opened. */
export interface AnalyticsSource {
  readonly slug: string;
  readonly prefix: string;
  readonly db: DatabaseSync;
}

export interface AnalyticsScope {
  readonly kind: "hub" | "workspace";
  /** The workspaces to read. */
  readonly sources: readonly AnalyticsSource[];
  /** Every workspace the scope names, the ones that could not be opened included. */
  readonly refs: readonly AnalyticsWorkspaceRef[];
}

/** The rows of every source, in scope order. */
function rowsOf(scope: AnalyticsScope): WorkspaceRows[] {
  return scope.sources.map((source) => readWorkspaceRows(source.db, { slug: source.slug, prefix: source.prefix }));
}

export function readAnalytics(scope: AnalyticsScope, query: Omit<AnalyticsQuery, "rules">, rules: readonly AgentTypeRule[] = []): AnalyticsReport {
  return analyticsReport(rowsOf(scope), { kind: scope.kind, workspaces: scope.refs }, { ...query, rules });
}

/** How tickets moved through the flows of the scope (`flows.ts`). A flow is named `<workspace>:<flow id>`. */
export function readFlowInsights(scope: AnalyticsScope, query: FlowsQuery): FlowsReport {
  return flowsReport(scope.sources.map(({ db, slug }) => readFlowRows(db, slug)), { kind: scope.kind, workspaces: scope.refs }, query);
}

/** The tickets behind one figure of {@link readFlowInsights}, for the same query. */
export const readFlowFigure = (scope: AnalyticsScope, query: FlowsQuery, figure: string): FlowFigureResponse => flowFigure(readFlowInsights(scope, query), query, figure);

/** Share one snapshot of each workspace across the scope, hub totals and ROI. */
function scopedRows(scope: AnalyticsScope, hub: AnalyticsScope) {
  const hubRows = rowsOf(hub);
  const wanted = new Set(scope.sources.map((source) => source.slug));
  const fromHub = hubRows.filter((rows) => wanted.has(rows.slug));
  const scopeRows = scope === hub || scope.kind === "hub" ? hubRows : fromHub.length === wanted.size ? fromHub : rowsOf(scope);
  return { scopeRows, hubRows };
}

export function readWrappedYears(scope: AnalyticsScope, query: WrappedYearsQuery): WrappedYearsResponse {
  return wrappedYears(rowsOf(scope), { kind: scope.kind, workspaces: scope.refs }, query);
}

export function readWrapped(input: {
  readonly scope: AnalyticsScope;
  readonly hub: AnalyticsScope;
  readonly query: WrappedQuery;
  readonly hubDb?: DatabaseSync | null;
  readonly model?: CostModelResponse | null;
}): WrappedReport {
  const { scope, hub, query, model, hubDb } = input;
  const { from, to, zone } = wrappedPeriod(query);
  const { scopeRows, hubRows } = scopedRows(scope, hub);
  const info = { kind: scope.kind, workspaces: scope.refs };
  const localUsage = scope.kind === "hub" && hubDb ? readHubLocalUsage(hubDb, { from, to, tz: zone.name }) : null;
  const rules = model?.model.roleMapping.rules ?? query.rules;
  const roi = model ? roiFromRows({ model, hubDb, query: { now: query.now, tz: zone.name, from, to } }, scopeRows, hubRows) : undefined;
  return wrappedReport(scopeRows, info, { ...query, rules }, { hubRows, hubRefs: hub.refs, localUsage, roi });
}

/**
 * The ROI read (`RoiResponse`): the scope's value under both lenses against its share of the
 * hub's costs.
 *
 * Costs belong to the person, not to a workspace: one AI bill and one director cover every
 * workspace in the hub. Workspace shares plus unallocated spend reconcile to the hub.
 */
export function readRoi(input: {
  readonly scope: AnalyticsScope;
  /** The whole hub (the same as `scope` when the scope is the hub, or a single-workspace server). */
  readonly hub: AnalyticsScope;
  readonly query: Omit<AnalyticsQuery, "rules">;
  readonly model: CostModelResponse;
  readonly hubDb?: DatabaseSync | null;
}): RoiResponse {
  const { scopeRows, hubRows } = scopedRows(input.scope, input.hub);
  const rules = input.model.model.roleMapping.rules;
  const report = analyticsReport(scopeRows, { kind: input.scope.kind, workspaces: input.scope.refs }, { ...input.query, rules });
  const priced = roiFromRows(input, scopeRows, hubRows);
  return {
    ...priced,
    asOf: report.asOf,
    period: report.period,
    definitions: report.definitions,
    scope: report.scope,
    agentTypes: report.agentTypes,
    caveats: [...report.caveats, ...priced.caveats],
  };
}

/** Price either report without computing the standard report a second time for Wrapped. */
function roiFromRows(
  input: { readonly model: CostModelResponse; readonly query: AnalyticsQuery; readonly hubDb?: DatabaseSync | null },
  scopeRows: readonly WorkspaceRows[],
  hubRows: readonly WorkspaceRows[],
): Pick<RoiResponse, "model" | "measured" | "planned" | "basis" | "expenditure" | "fallbacks" | "caveats"> {
  const costModel = input.model.model as CostModel;
  const rules = costModel.roleMapping.rules;
  const resolved = resolvePeriod(scopeRows, input.query);
  const roles = resolveRoles(costModel);
  const roleOf = (type: AgentType): string => costModel.roleMapping.types[type];
  const scoped = roleTallies(scopeRows, resolved, rules, roleOf);
  const includeUnallocated = hubRows === scopeRows;
  const hub = includeUnallocated ? scoped : roleTallies(hubRows, resolved, rules, roleOf);
  // The scope's share of the shared spend and the director's time: its agent-hours over the
  // hub's, or its finished tickets over the hub's when no agent ran anywhere, so the
  // workspaces' costs still add up to the hub's.
  const doneOf = (tallies: typeof scoped): number => [...tallies.measured.values()].reduce((sum, tally) => sum + tally.tickets, 0);
  const hubTickets = doneOf(hub);
  const share = includeUnallocated ? 1 : hub.agentHours > 0 ? scoped.agentHours / hub.agentHours : hubTickets > 0 ? doneOf(scoped) / hubTickets : 0;
  const days = resolved.window.days;
  const profile = activeProfile(costModel);
  const billingMonths = new Set<string>();
  for (const entry of profile.entries) {
    for (const invoice of entry.invoices ?? []) billingMonths.add(invoice.month);
    if (entry.costSource === "automatic" && monthlyCostOf(entry) > 0) {
      billingMonths.add(resolved.period.from.slice(0, 7));
      billingMonths.add(resolved.period.to.slice(0, 7));
    }
  }
  const usage = input.hubDb ? readAnalyticsUsage(input.hubDb, resolved.period, { billingMonths, priceRequest: priceUsageTokens }) : undefined;
  /**
   * Which roles worked here, and the share of each one's own spend this scope carries: the
   * role's agent-hours here over its agent-hours on the hub, or its finished tickets when it
   * has no hours anywhere (imported history). A role that did nothing here is absent and
   * carries no workspace allocation. The hub retains the full bill even for an idle role.
   */
  const byResolved = (tallies: typeof scoped): Map<string, { hours: number; tickets: number }> => {
    const out = new Map<string, { hours: number; tickets: number }>();
    for (const [id, tally] of tallies.measured) {
      const key = roles.role(id).id;
      const held = out.get(key) ?? { hours: 0, tickets: 0 };
      held.hours += tally.hours;
      held.tickets += tally.tickets;
      out.set(key, held);
    }
    return out;
  };
  const scopeWork = byResolved(scoped);
  const hubWork = includeUnallocated ? scopeWork : byResolved(hub);
  const roleShares = new Map<string, number>();
  for (const [id, work] of scopeWork) {
    if (work.hours <= 0 && work.tickets <= 0) continue;
    const onHub = hubWork.get(id) ?? work;
    roleShares.set(id, includeUnallocated ? 1 : onHub.hours > 0 ? work.hours / onHub.hours : onHub.tickets > 0 ? work.tickets / onHub.tickets : 0);
  }
  const teamWork = { hours: hub.agentHours, tickets: hubTickets };
  const { aiEntries, spendStatus, expenditure, aiSpendHub, unallocatedAiSpendHub } = resolveExpenditure(costModel, days, usage, {
    hub: includeUnallocated,
    workspaces: new Set(hubRows.map(w => w.slug)),
    selected: new Set(scopeRows.map(w => w.slug)),
    fallback(entry) {
      const role = entry.roleId && roles.has(entry.roleId) ? entry.roleId : null;
      const work = role ? hubWork.get(role) : teamWork;
      const method = work?.hours ? "agent_hours" : work?.tickets ? "tickets" : "unallocated";
      return { method, share: includeUnallocated ? 1 : role ? roleShares.get(role) ?? 0 : share,
        unallocated: method === "unallocated" ? 1 : 0 };
    },
  });
  const hoursPerActiveDay = profile.director.hoursPerActiveDay;
  const time = directingTime(profile.director, days, hub.activeDates);
  const allocatedSpend = { status: spendStatus, cashCost: expenditure.cashCost };
  const lens = (name: "measured" | "planned") =>
    roi({ lens: name, byRole: scoped[name], aiEntries, allocatedSpend, roleShares, includeUnallocated, sharedShare: share, directorHours: time.directorHoursHub * share, model: costModel });
  const { fallbacks } = roles;
  const caveats: Caveat[] = [];
  const defaults = COST_MODEL_PARTS.filter((part) => input.model.source[part] === "default").length;
  if (defaults > 0) caveats.push({ code: "default_cost_model", count: defaults, of: COST_MODEL_PARTS.length });
  if (fallbacks.length > 0) caveats.push({ code: "mapping_fallback", count: fallbacks.length, of: null });
  if (input.model.home.slug !== null && !input.model.home.synced) caveats.push({ code: "home_not_synced", count: 1, of: null });
  if (input.model.home.others.length > 0) caveats.push({ code: "several_homes", count: input.model.home.others.length + 1, of: null });
  const measured = lens("measured");
  if (measured.spendStatus === "unknown") caveats.push({ code: "no_ai_spend", count: 1, of: null });
  return {
    model: input.model,
    measured,
    expenditure,
    planned: lens("planned"),
    basis: {
      aiSpendHub,
      unallocatedAiSpendHub,
      ...time,
      activeDaysHub: hub.activeDays,
      hoursPerActiveDay,
      share,
      scopeAgentHours: round2(scoped.agentHours),
      hubAgentHours: round2(hub.agentHours),
    },
    fallbacks,
    caveats,
  };
}

/** The tickets behind one role row (`RoiTicketsResponse`), at most `limit` of them. */
export function readRoiTickets(input: {
  readonly scope: AnalyticsScope;
  readonly query: Omit<AnalyticsQuery, "rules">;
  readonly model: CostModelResponse;
  readonly roleId: string;
  readonly limit?: number;
}): RoiTicketsResponse {
  const costModel = input.model.model as CostModel;
  const rows = rowsOf(input.scope);
  const resolved = resolvePeriod(rows, input.query);
  const roles = resolveRoles(costModel);
  // Price unknown role ids the way the ROI does, so the list behind a row is the row's.
  const priced = (id: string): string => roles.role(id).id;
  const tallies = roleTallies(rows, resolved, costModel.roleMapping.rules, (type: AgentType) => costModel.roleMapping.types[type]);
  if (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 200)) {
    throw new StapleError("validation", `limit takes a whole number from 1 to 200; got ${JSON.stringify(input.limit)}.`);
  }
  const limit = input.limit ?? 200;
  const tickets = [...tallies.tickets.entries()]
    .filter(([id]) => priced(id) === input.roleId)
    .flatMap(([, list]) => list)
    .sort((a, b) => b.agentSeconds - a.agentSeconds || a.identifier.localeCompare(b.identifier));
  const other = [...tallies.otherHours.entries()].filter(([id]) => priced(id) === input.roleId).reduce((sum, [, value]) => sum + value, 0);
  return {
    roleId: input.roleId,
    period: resolved.period,
    total: tickets.length,
    limit,
    tickets: tickets.slice(0, limit).map((ticket) => ({
      workspace: ticket.workspace,
      prefix: ticket.prefix,
      kind: ticket.kind,
      labels: ticket.labels,
      identifier: ticket.identifier,
      title: ticket.title,
      type: ticket.type,
      reason: { code: ticket.reason.code, detail: ticket.reason.detail },
      plannedHours: ticket.plannedSeconds === null ? null : round2(ticket.plannedSeconds / 3600),
      agentHours: round2(ticket.agentSeconds / 3600),
    })),
    otherAgentHours: round2(other),
  };
}
