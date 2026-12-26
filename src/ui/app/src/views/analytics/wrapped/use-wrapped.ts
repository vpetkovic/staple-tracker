/**
 * THE ONE SEAM TO THE SERVER. The pages ask for an edition of a year here and draw what comes back.
 * It answers from the sample years until `/api/analytics/wrapped` exists; then this file fetches it
 * (as `lib/use-analytics.ts` does) and nothing that draws has to change.
 */
import { useMemo } from "react";
import { SAMPLE_WORKSPACES, SAMPLE_YEARS, wrappedSample } from "./fixtures";
import type { WrappedAsk, WrappedReport } from "./types";

export function useWrapped(ask: WrappedAsk): WrappedReport {
  return useMemo(() => wrappedSample({ edition: ask.edition, year: ask.year, workspace: ask.workspace }), [ask.edition, ask.year, ask.workspace]);
}

/** The years with activity, newest first, and the workspaces an edition can be about. */
export function useWrappedYears(): { years: readonly number[]; workspaces: readonly { slug: string; prefix: string }[] } {
  return { years: SAMPLE_YEARS, workspaces: SAMPLE_WORKSPACES };
}
