/**
 * The Analytics page's API client: `/api/analytics`, `/api/analytics/flows`,
 * `/api/analytics/cost-model`, `/api/analytics/roi` and `/api/analytics/wrapped`.
 *
 * The wire types are not restated here. They are imported, type-only, from the server's
 * contract module (`src/core/analytics/contract.ts`), which has no imports of its own, so
 * the widgets and the server read one definition and cannot drift. The agreed text of the
 * contract is the `api-contract` document on the Analytics epic.
 */
import { apiRequest, queryString } from "./api";
import type {
  AnalyticsReport,
  Bucket,
  CostModelResponse,
  CostModelWrite,
  DateKey,
  FlowFigureResponse,
  FlowsReport,
  LocalBillingAccount,
  RoiResponse,
  RoiTicketsResponse,
  WrappedEdition,
  WrappedReport,
  WrappedYearsResponse,
} from "../../../../core/analytics/contract";

export type * from "../../../../core/analytics/contract";

/** What every Analytics read takes. Omitted fields take the server's defaults (all time, the hub, UTC). */
export interface AnalyticsQuery {
  /** `hub`, or a workspace slug. */
  readonly scope?: string;
  readonly from?: DateKey;
  readonly to?: DateKey;
  /** An IANA zone. Defaults to the browser's own. */
  readonly tz?: string;
  readonly bucket?: Bucket;
}

/** A flow and one of its versions, as the Flows lens narrows to them. Absent: every one. */
export interface FlowAsk {
  /** `<workspace>:<flow id>`. */
  readonly flow?: string;
  readonly version?: string;
}

/** The browser's time zone, the default every read is placed in. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function analyticsSearch(query: AnalyticsQuery, extra: Record<string, string> = {}): string {
  return queryString({ scope: query.scope, from: query.from, to: query.to, tz: query.tz ?? browserTimeZone(), bucket: query.bucket, ...extra });
}

const costModelPath = (scope?: string): string => `/api/analytics/cost-model${queryString({ scope })}`;

export const fetchAnalytics = (query: AnalyticsQuery = {}): Promise<AnalyticsReport> =>
  apiRequest<AnalyticsReport>(`/api/analytics${analyticsSearch(query)}`);

export const fetchFlowInsights = (query: AnalyticsQuery, { flow = "", version = "" }: FlowAsk): Promise<FlowsReport> =>
  apiRequest<FlowsReport>(`/api/analytics/flows${analyticsSearch(query, { ...(flow ? { flow } : {}), ...(version ? { version } : {}) })}`);

/** The tickets behind a figure, by its link's own question (lib/figure-link.ts). */
export const fetchFlowFigure = (question: string): Promise<FlowFigureResponse> => apiRequest<FlowFigureResponse>(`/api/analytics/flows/tickets?${question}`);

export const fetchRoi = (query: AnalyticsQuery = {}): Promise<RoiResponse> =>
  apiRequest<RoiResponse>(`/api/analytics/roi${analyticsSearch(query)}`);

/** The done tickets behind one ROI role row (at most 200), loaded when the row is opened. */
export const fetchRoiTickets = (roleId: string, query: AnalyticsQuery = {}): Promise<RoiTicketsResponse> =>
  apiRequest<RoiTicketsResponse>(`/api/analytics/roi/tickets${analyticsSearch(query, { roleId })}`);

/** What a year in review is asked for: one edition of one calendar year, over the hub or one workspace. */
export interface WrappedQuery {
  readonly year: number;
  readonly edition: WrappedEdition;
  readonly scope: string;
  readonly tz?: string;
}

/** The calendar years with activity, and the year-end cue when the server says it is its season. */
export const fetchWrappedYears = (scope: string, tz: string = browserTimeZone(), signal?: AbortSignal): Promise<WrappedYearsResponse> =>
  apiRequest<WrappedYearsResponse>(`/api/analytics/wrapped/years${queryString({ scope, tz })}`, { signal });

export const fetchWrappedReport = ({ year, edition, scope, tz = browserTimeZone() }: WrappedQuery, signal?: AbortSignal): Promise<WrappedReport> =>
  apiRequest<WrappedReport>(`/api/analytics/wrapped${queryString({ year: String(year), edition, scope, tz })}`, { signal });

export const fetchCostModel = (scope?: string): Promise<CostModelResponse> => apiRequest<CostModelResponse>(costModelPath(scope));

/** Save parts of the cost model (or reset them). Answers the model as it now stands. */
export const saveCostModel = (write: CostModelWrite, scope?: string): Promise<CostModelResponse> =>
  apiRequest<CostModelResponse>(costModelPath(scope), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ actor: "ui", ...write }),
  });

const accountPath = "/api/analytics/account-mappings";
export const fetchBillingAccounts = () => apiRequest<{ accounts: LocalBillingAccount[] }>(accountPath);
export const postBillingAccount = ({ providerId, accountId, billingMode, costAccountId }: LocalBillingAccount) =>
  apiRequest<{ accounts: LocalBillingAccount[] }>(accountPath, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ providerId, accountId, billingMode, costAccountId }),
  });
