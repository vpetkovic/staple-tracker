import { getTimingQuality } from "@/lib/api";
import { forecastMode } from "@/lib/forecast-text";
import { useOptionalSession } from "@/lib/session";
import { statusCategory } from "@/lib/settings";
import { useResource } from "@/lib/useStaple";
import {
  activityHint, activityState, aggregationHint, buildBreakdown, buildChildRows, cohortLine,
  computeSummary, computeTotals, explainMissingDelta, isAggregated, isStillRunning,
  qualityText, spokenDuration, spokenSpent, totalsCaveat,
} from "../analytics";
import type { TabProps } from "./registry";

export function useAnalyticsTab({ detail, workspace, onAuthError }: TabProps) {
  const { issue, timing, childrenTiming, children } = detail;

  /**
   * `activeSeconds` is the HEADLINE actual, and for a parent it is already the
   * children's aggregate — so the summary never renders an epic's own stopwatch.
   */
  const summary = computeSummary(timing);
  const aggregated = isAggregated(timing);
  const running = isStillRunning(issue.status);
  const activity = activityState(timing.countedThrough);
  const rows = buildChildRows(children, childrenTiming);
  const totals = computeTotals(timing, rows);
  const breakdown = buildBreakdown(timing);

  /**
   * The caveats, in one muted block under the headline: why there is no delta,
   * what the parent's totals leave out, whether the number is approximate, and
   * time spent in review. Each is one sentence; none is a figure.
   */
  const caveats: string[] = [];
  // Only the one absence the headline cannot explain on its own: time spent with no plan to
  // hold it against. "No work recorded" and the empty-tab line already say the other two.
  if (!summary.delta && summary.plannedSeconds === null && summary.actualSeconds !== null) {
    caveats.push(explainMissingDelta(summary.plannedSeconds, summary.actualSeconds));
  }
  const caveat = aggregated ? totalsCaveat(totals) : null;
  if (caveat) caveats.push(caveat);
  if (timing.approximate) {
    caveats.push("This time is approximate: without a full history it is counted from start to finish.");
  }
  // Review is a queue, not execution — named, but never counted as active time.
  if (timing.reviewSeconds) {
    caveats.push(`It also spent ${spokenDuration(timing.reviewSeconds)} waiting for review, which is not counted as work.`);
  }

  /**
   * Three different sentences, and never "still running" over a frozen
   * number: a parent says where its figure came from, a live leaf says
   * it is moving, a stalled leaf says how long ago it stopped.
   */
  const actualHint = aggregated ? aggregationHint(timing.childCount) : activityHint(activity);
  const differenceHint = summary.delta && running ? "not finished, so this can still change" : null;

  /**
   * A parent's cohort: the done leaves beneath it, counted by state over that eligible
   * population (`staple timing quality --parent`). One small read, refreshed with the page;
   * a leaf asks for nothing.
   */
  const version = useOptionalSession()?.version;
  const cohort = useResource(
    () => getTimingQuality({ ws: workspace, parent: issue.identifier, limit: 1 }),
    [workspace, issue.identifier, version],
    onAuthError, workspace + "/" + issue.id, !aggregated, { stable: true },
  );
  // The work figure beside its state: the ratio's actual, from attempts, which the headline's
  // category time is not.
  const workState = qualityText(timing.quality?.work);
  const workQuality =
    workState === null || workState === "not started"
      ? null
      : timing.workSeconds === null || timing.quality?.work.state === "timing-floor"
        ? workState
        : `${spokenSpent(timing.workSeconds)}, ${workState}`;
  // "not started" is what the headline's "No work recorded" already says; saying it again
  // in the measurement rows is the same sentence twice.
  const wallState = qualityText(timing.quality?.wall);
  const wallQuality = wallState === "not started" ? null : wallState;
  const beneath = aggregated && cohort.data ? cohortLine(cohort.data) : null;

  /**
   * The forecast (design/web-ui.md, "Analytics"): what is left and what it costs a provider limit,
   * from `GET /api/forecast`. After the headline and its breakdown, before the per-child list,
   * which can be long. Full for an open parent, compact for an open leaf with its own estimate,
   * one line for a leaf in review, absent otherwise.
   */
  const mode = forecastMode({ childCount: timing.childCount, estimatedSeconds: issue.estimatedSeconds, category: statusCategory(issue.status) });

  /** "so far" while the clock can still move, "took" once the work is finished. */
  const actualTense = running ? "so far" : null;

  return {
    summary, running, rows, totals, breakdown, caveats, actualHint, differenceHint,
    workQuality, wallQuality, beneath, mode, actualTense,
  };
}
