/**
 * THE YEAR-END CUE: whether the rail, the Inbox and the palette mention the year in review.
 *
 * The server decides (`promo` of `/api/analytics/wrapped/years`): the second half of December for
 * the year still going, January for the one that ended, and only for a year with enough in it. The
 * page asks once a day, only round those weeks, and not once the year's cue was dismissed: the
 * answer takes a read of every workspace, and the rest of the year it is always no.
 *
 * One dismissal covers every place, per year, in this browser. Opening that year's review is one
 * too: a cue that was followed has done its work. It is never an Inbox row and never in a count.
 *
 * `?wrappedPromo=2026` shows the cue for that year whatever the date and whatever was dismissed,
 * from that year's own figures. It is for looking at the cue, and so is the button on the review.
 */
import { useEffect, useSyncExternalStore } from "react";
import { fetchWrappedReport, fetchWrappedYears, type WrappedYearsResponse } from "./analytics-api";

export const PROMO_PARAM = "wrappedPromo";
const dismissedKey = (year: number): string => `staple:wrapped-dismissed:${year}`;
const HOUR = 3_600_000;

export interface WrappedTeaser {
  readonly year: number;
  readonly complete: boolean;
  readonly done: number;
  readonly streak: number;
  readonly agentHours: number;
  /** Tickets by month, for the picture. */
  readonly months: readonly number[];
}

/** The year the address asks to preview, or null. */
export function promoYear(search: string): number | null {
  const value = new URLSearchParams(search).get(PROMO_PARAM) ?? "";
  return /^[1-9]\d{3}$/.test(value) ? Number(value) : null;
}

/** The server's answer as a cue: nothing outside the season, and nothing for a year below its floor. */
export function teaserOf({ promo }: Pick<WrappedYearsResponse, "promo">): WrappedTeaser | null {
  if (!promo || !promo.promoEligible) return null;
  const { year, complete, done, streak, agentHours, months } = promo;
  return { year, complete, done, streak, agentHours, months };
}

/** The year a cue could be about on this day, or null. A day wider than the season each way: the server's clock and zone decide the rest. */
export function seasonYear(now: Date): number | null {
  const [month, day] = [now.getMonth(), now.getDate()];
  if (month === 11 && day >= 14) return now.getFullYear();
  return month === 0 || (month === 1 && day === 1) ? now.getFullYear() - 1 : null;
}

// ------------------------------------------------------------------ what is held

/** Dismissed in this page, for a browser that keeps nothing. */
const dismissedHere = new Set<number>();
function isDismissed(year: number): boolean {
  if (dismissedHere.has(year)) return true;
  try {
    return window.localStorage.getItem(dismissedKey(year)) !== null;
  } catch {
    return false;
  }
}

/** The server's cue, dismissed or not. */
let live: WrappedTeaser | null = null;
/** The cue being looked at (the address or the button), which no dismissal hides. */
let preview: WrappedTeaser | null = null;
let shown: WrappedTeaser | null = null;
/** The day the server last answered for, and when it may be asked again after a failure. */
let answeredOn = "";
let askAgainAt = 0;
let asking = false;
let previewAsked = false;

const listeners = new Set<() => void>();
function settle(): void {
  const next = preview ?? (live && !isDismissed(live.year) ? live : null);
  if (next === shown) return;
  shown = next;
  for (const listener of listeners) listener();
}

/** Asks the server when the answer could be yes and today's is not in yet. A failure is quiet: the page's other reads say when the server is gone. */
async function refresh(): Promise<void> {
  const now = new Date();
  const year = seasonYear(now);
  if (year === null) {
    live = null;
    settle();
    return;
  }
  const today = now.toDateString();
  if (asking || answeredOn === today || now.getTime() < askAgainAt || isDismissed(year)) return;
  asking = true;
  try {
    live = teaserOf(await fetchWrappedYears("hub"));
    answeredOn = today;
    settle();
  } catch {
    askAgainAt = Date.now() + HOUR / 12;
  } finally {
    asking = false;
  }
}

async function teaserFor(year: number): Promise<WrappedTeaser> {
  if (live?.year === year) return live;
  try {
    const { complete, delivery, streaks, capacity, months } = await fetchWrappedReport({ year, edition: "overall", scope: "hub" });
    return { year, complete, done: delivery.done, streak: streaks.longestShippingDays, agentHours: capacity.agentHours, months: months.map((point) => point.done) };
  } catch {
    // A year the server has no report for still shows what the cue looks like.
    return { year, complete: year < new Date().getFullYear(), done: 0, streak: 0, agentHours: 0, months: new Array<number>(12).fill(0) };
  }
}

/** Shows the cue for a year now, whatever the date and whatever was dismissed before. */
export async function previewPromo(year: number): Promise<void> {
  preview = await teaserFor(year);
  settle();
}

let timer: number | undefined;
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    const asked = previewAsked ? null : promoYear(window.location.search);
    previewAsked = true;
    if (asked !== null) void previewPromo(asked);
    void refresh();
    // A page left open meets the season, and leaves it.
    timer = window.setInterval(() => void refresh(), HOUR);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.clearInterval(timer);
  };
}

function remember(year: number): void {
  dismissedHere.add(year);
  try {
    window.localStorage.setItem(dismissedKey(year), "1");
  } catch {
    /* best effort */
  }
}

/** Puts the cue away; persists dismissal only when dismissing the live seasonal cue (off-season previews leave localStorage untouched). */
export function dismissPromo(): void {
  if (!shown) return;
  if (live?.year === shown.year) remember(shown.year);
  preview = null;
  // The address asked for it: left there, a reload would bring it back.
  const url = new URL(window.location.href);
  if (url.searchParams.has(PROMO_PARAM)) {
    url.searchParams.delete(PROMO_PARAM);
    window.history.replaceState(window.history.state, "", url);
  }
  settle();
}

const current = (): WrappedTeaser | null => shown;

/** The cue to show, or null. */
export function useWrappedPromo(): WrappedTeaser | null {
  return useSyncExternalStore(subscribe, current, current);
}

const liveYear = (): number | null => live?.year ?? null;

/**
 * The review is open on `year`: if that is the year the cue is about, it has been seen. Reading the
 * same year in July dismisses nothing, because there is no cue in July.
 */
export function usePromoSeen(year: number | null): void {
  const cue = useSyncExternalStore(subscribe, liveYear, liveYear);
  useEffect(() => {
    if (year === null || year !== cue || isDismissed(year)) return;
    remember(year);
    settle();
  }, [year, cue]);
}
