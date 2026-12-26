/**
 * THE LENS'S READS AND ITS PLACE, together, because each needs the other: the years the server knows
 * decide which year the address may name, and the place decides which report is read.
 *
 * Nothing is asked while the lens is closed. Both reads follow `lib/use-analytics.ts`: at once when
 * what is asked changes, on live data at most every half minute, and again on `retry`. Another
 * edition or year keeps the last report on screen, marked `stale`, until the new one lands.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { browserTimeZone, fetchWrappedReport, fetchWrappedYears, type WrappedQuery } from "@/lib/analytics-api";
import type { AuthError } from "@/lib/api";
import { replaceUrl, whenHistoryIsFree } from "@/lib/back-to-close";
import { useSession, type AnalyticsLanding, type StapleSession } from "@/lib/session";
import { useLiveRead } from "@/lib/use-analytics";
import { adaptWrapped } from "./adapt";
import { askedPlace, rememberedTheme, rememberTheme, settlePlace, withPlace, type Known, type WrappedPlace } from "./address";
import { customThemes } from "./custom-themes";
import type { WrappedReport } from "./types";

export interface WrappedState {
  /** Null until the years are in, and for good when there are none. */
  readonly known: Known | null;
  readonly place: WrappedPlace | null;
  readonly change: (next: Partial<WrappedPlace>) => void;
  /** The report on screen: the place's own, or the last one while the place's is read. */
  readonly report: WrappedReport | null;
  /** `report` answers an earlier place. */
  readonly stale: boolean;
  /** Something the page is waiting for is being read. A quiet re-read of what is on screen is not. */
  readonly busy: boolean;
  /** Set when the place has nothing to show because the read failed. */
  readonly error: Error | null;
  readonly retry: () => void;
}

/** Whether this page covers more than one workspace, so that "all of them" is an edition of its own. */
export const hasAllEdition = (session: Pick<StapleSession, "mode" | "workspaces">): boolean => session.mode === "hub" && session.workspaces.length > 1;

export function queryOf(place: WrappedPlace, tz: string): WrappedQuery {
  return { year: place.year, edition: place.edition, scope: place.edition === "workspace" && place.workspace ? place.workspace : "hub", tz };
}

const landingPlace = (now: WrappedPlace, landing: AnalyticsLanding): WrappedPlace => ({ ...now, edition: "overall", year: landing.year ?? 0 });

export function useWrapped(open: boolean, landing: AnalyticsLanding | null, onAuthError: (error: AuthError) => void): WrappedState {
  const session = useSession();
  // The list is rebuilt with every answer of the page's poll; the lens wants a new one only when it differs.
  const roster = session.workspaces.map((row) => `${row.slug}:${row.prefix}`).join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const workspaces = useMemo(() => session.workspaces, [roster]);
  const all = hasAllEdition(session);
  const tz = browserTimeZone();

  const [asked, setAsked] = useState<WrappedPlace>(() => {
    const read = askedPlace(window.location.search, customThemes.all(), rememberedTheme());
    return landing?.lens === "wrapped" && landing.year ? landingPlace(read, landing) : read;
  });
  const landed = useRef(landing?.seq ?? 0);
  useEffect(() => {
    if (!landing || landing.seq === landed.current) return;
    landed.current = landing.seq;
    if (landing.lens === "wrapped") setAsked((now) => landingPlace(now, landing));
  }, [landing]);

  const years = useLiveRead((signal) => fetchWrappedYears("hub", tz, signal), `years|${tz}`, onAuthError, { wait: !open });
  const known = useMemo<Known | null>(() => (years.data ? { years: years.data.years, workspaces, all } : null), [years.data, workspaces, all]);
  const place = useMemo(() => known && settlePlace(asked, known), [asked, known]);

  const query = place && queryOf(place, tz);
  const key = query ? JSON.stringify(query) : "";
  const read = useLiveRead((signal) => fetchWrappedReport(query!, signal), key, onAuthError, { keyed: true, wait: !open || !query });
  const current = useMemo(() => (read.data ? adaptWrapped(read.data, workspaces) : null), [read.data, workspaces]);
  const last = useRef<WrappedReport | null>(null);
  if (current) last.current = current;

  // Written only once it has been checked: until then the address keeps what it asked for.
  useEffect(() => {
    if (open && !place) return;
    whenHistoryIsFree(() => {
      if (new URL(window.location.href).searchParams.get("view") !== "analytics") return;
      replaceUrl(withPlace(window.location.href, open ? place : null));
    });
  }, [open, place]);

  const change = useCallback((next: Partial<WrappedPlace>) => {
    if (next.theme) rememberTheme(next.theme);
    setAsked((now) => ({ ...now, ...next }));
  }, []);
  const { reload: rereadYears } = years;
  const { reload: rereadReport } = read;
  const retry = useCallback(() => {
    rereadYears();
    rereadReport();
  }, [rereadYears, rereadReport]);

  const error = known ? (place && !current ? (read.error ?? null) : null) : (years.error ?? null);
  return {
    known,
    place,
    change,
    report: current ?? (place && !error ? last.current : null),
    stale: place !== null && !current && last.current !== null,
    busy: open && !error && (known ? place !== null && !current : true),
    error,
    retry,
  };
}
