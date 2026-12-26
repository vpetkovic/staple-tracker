/**
 * THE YEAR-END CUE: whether the rail and the Inbox mention the year in review.
 *
 * While the design is being judged it shows only when asked for: `?wrappedPromo=2026` in the
 * address, or the button on the year in review itself. The dates it will show by on its own (the
 * second half of December, then January for the year that ended) and the figures it will read are
 * the server's to answer; `teaserOf` stands in for that and matches the sample year.
 *
 * One dismissal covers both places, per year, in this browser. It is never an Inbox row and never
 * in a count.
 */
import { useSyncExternalStore } from "react";

export const PROMO_PARAM = "wrappedPromo";
const dismissedKey = (year: number): string => `staple:wrapped-dismissed:${year}`;

export interface WrappedTeaser {
  readonly year: number;
  readonly complete: boolean;
  readonly done: number;
  readonly streak: number;
  /** Tickets by month, for the picture. */
  readonly months: readonly number[];
}

/** The teaser's figures. `views/analytics/wrapped/fixtures.test.ts` holds them to the sample year. */
export const TEASERS: readonly WrappedTeaser[] = [
  { year: 2026, complete: false, done: 3291, streak: 48, months: [106, 125, 155, 193, 237, 275, 305, 344, 392, 422, 429, 308] },
  { year: 2025, complete: true, done: 1357, streak: 27, months: [30, 42, 53, 70, 73, 80, 91, 128, 176, 217, 236, 161] },
];

/** The year the address asks to preview, or null. */
export function promoYear(search: string): number | null {
  const year = Number(new URLSearchParams(search).get(PROMO_PARAM));
  return TEASERS.some((teaser) => teaser.year === year) ? year : null;
}

let shown: number | null = typeof window === "undefined" ? null : promoYear(window.location.search);
const listeners = new Set<() => void>();
const set = (year: number | null) => {
  shown = year;
  for (const listener of listeners) listener();
};

/** Shows the cue now, whatever was dismissed before. */
export function previewPromo(year: number): void {
  try {
    window.localStorage.removeItem(dismissedKey(year));
  } catch {
    /* best effort */
  }
  set(year);
}

export function dismissPromo(): void {
  if (shown === null) return;
  try {
    window.localStorage.setItem(dismissedKey(shown), "1");
  } catch {
    /* best effort */
  }
  // The address asked for it: left there, a reload would bring it back.
  const url = new URL(window.location.href);
  if (url.searchParams.has(PROMO_PARAM)) {
    url.searchParams.delete(PROMO_PARAM);
    window.history.replaceState(window.history.state, "", url);
  }
  set(null);
}

export function useWrappedPromo(): WrappedTeaser | null {
  const year = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => shown,
    () => null,
  );
  return TEASERS.find((teaser) => teaser.year === year) ?? null;
}
