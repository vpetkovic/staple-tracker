/**
 * The Analytics page's data hooks. Each is `{ data, error, loading, reload }` (`Resource`):
 * `loading` is true only for the first load, so a refresh never blanks a widget, and `error`
 * holds a refusal for the widget to render (an `ApiError` carries the server's sentence).
 *
 * ## Following live data, at a pace a hub can afford
 *
 * Every other view refetches on each change of the session's data version. An Analytics read
 * covers a whole hub, and on a busy hub the version ticks every few seconds while agents
 * write; recomputing a period's figures that often buys nothing a person can see. So these
 * hooks follow the version at most once per `LIVE_INTERVAL_MS`, and immediately on any change
 * of their own query, on `reload()`, and after `saveCostModel` from this module.
 */
import { useCallback, useEffect, useState } from "react";
import type { AuthError } from "./api";
import { useSession } from "./session";
import { useResource, type Resource } from "./useStaple";
import {
  fetchAnalytics,
  postBillingAccount,
  type LocalBillingAccount,
  fetchCostModel,
  fetchFlowInsights,
  fetchRoi,
  fetchRoiTickets,
  saveCostModel as postCostModel,
  type AnalyticsQuery,
  type AnalyticsReport,
  type CostModelResponse,
  type CostModelWrite,
  type FlowAsk,
  type FlowsReport,
  type RoiResponse,
  type RoiTicketsResponse,
} from "./analytics-api";

export const LIVE_INTERVAL_MS = 30_000;

/** Listeners told when this page saved the cost model, so every ROI and cost-model read refreshes. */
const saved = new Set<() => void>();

/**
 * Hands on what it is given, at most once per `interval`. The first after a quiet interval passes at
 * once. Those inside one are folded into its end, as the newest of them: a later one never puts the end
 * off, however often they come and whatever the clock says meanwhile.
 */
export function paced<T>(emit: (value: T) => void, interval: number): { next: (value: T) => void; stop: () => void } {
  let last = -Infinity;
  let newest: T;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pass = (): void => {
    timer = undefined;
    last = Date.now();
    emit(newest);
  };
  return {
    next: (value) => {
      newest = value;
      if (timer !== undefined) return;
      // A clock set back must not make the wait longer than one interval.
      const wait = Math.min(last + interval - Date.now(), interval);
      if (wait <= 0) pass();
      else timer = setTimeout(pass, wait);
    },
    stop: () => {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

/** `version`, slowed to at most one change per `LIVE_INTERVAL_MS` ({@link paced}). */
function useThrottled(version: number): number {
  const [held, setHeld] = useState(version);
  const [pacer] = useState(() => paced(setHeld, LIVE_INTERVAL_MS));
  useEffect(() => {
    if (version !== held) pacer.next(version);
  }, [version, held, pacer]);
  useEffect(() => pacer.stop, [pacer]);
  return held;
}

function useSavedTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = (): void => setTick((n) => n + 1);
    saved.add(bump);
    return () => void saved.delete(bump);
  }, []);
  return tick;
}

const keyOf = (query: AnalyticsQuery): string => JSON.stringify([query.scope ?? "", query.from ?? "", query.to ?? "", query.tz ?? "", query.bucket ?? ""]);

/**
 * One Analytics read: refetched on its own key at once, on live data at most every
 * `LIVE_INTERVAL_MS`, and after a save. An answer to an earlier key is kept until the new one lands;
 * with `keyed` it is not handed out as the new key's, and neither is its error. `wait` asks nothing yet.
 */
export function useLiveRead<T>(fetcher: (signal?: AbortSignal) => Promise<T>, key: string, onAuthError: (error: AuthError) => void, { keyed = false, wait = false }: { keyed?: boolean; wait?: boolean } = {}): Resource<T> {
  const version = useThrottled(useSession().version);
  const tick = useSavedTick();
  // `key` names everything `fetcher` reads.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(fetcher, [key]);
  return useResource(load, [key, version, tick], onAuthError, keyed ? key : undefined, wait);
}

export function useAnalytics(query: AnalyticsQuery, onAuthError: (error: AuthError) => void): Resource<AnalyticsReport> {
  return useLiveRead(() => fetchAnalytics(query), keyOf(query), onAuthError);
}

/** The Flows lens' figures. Pass `ask: null` while the lens is closed, and nothing is fetched. */
export function useFlowInsights(ask: FlowAsk | null, query: AnalyticsQuery, onAuthError: (error: AuthError) => void): Resource<FlowsReport | null> {
  return useLiveRead(() => (ask === null ? Promise.resolve(null) : fetchFlowInsights(query, ask)), `${JSON.stringify(ask)}|${keyOf(query)}`, onAuthError);
}

export function useRoi(query: AnalyticsQuery, onAuthError: (error: AuthError) => void): Resource<RoiResponse> {
  return useLiveRead(() => fetchRoi(query), keyOf(query), onAuthError);
}

/** The tickets behind one role row; pass `roleId: null` while no row is open, and nothing is fetched. */
export function useRoiTickets(roleId: string | null, query: AnalyticsQuery, onAuthError: (error: AuthError) => void): Resource<RoiTicketsResponse | null> {
  return useLiveRead(() => (roleId === null ? Promise.resolve(null) : fetchRoiTickets(roleId, query)), `${roleId ?? ""}|${keyOf(query)}`, onAuthError);
}

export function useCostModel(scope: string | undefined, onAuthError: (error: AuthError) => void): Resource<CostModelResponse> {
  return useLiveRead(() => fetchCostModel(scope), scope ?? "", onAuthError);
}

/**
 * Save parts of the cost model, then refresh every Analytics read on the page (the agent-type
 * rules change `/api/analytics` too). A refusal is thrown for the form to render.
 */
export async function saveCostModel(write: CostModelWrite, scope?: string): Promise<CostModelResponse> {
  const answer = await postCostModel(write, scope);
  for (const notify of saved) notify();
  return answer;
}

export async function saveBillingAccount(account: LocalBillingAccount) {
  const answer = await postBillingAccount(account);
  for (const notify of saved) notify();
  return answer;
}
