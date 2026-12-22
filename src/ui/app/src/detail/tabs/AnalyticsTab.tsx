/** Time figures are server readings. The detail model supplies the same spoken summary at every width. */
import { Clock } from "lucide-react";
import { StatusIcon } from "@/components/task-list/StatusIcon";
import { statusLabel } from "@/lib/settings";
import { useAnalyticsTab } from "./use-analytics-tab";
import {
  accuracyText,
  computeDelta,
  childQualityText,
  NOT_STARTED,
  NO_ESTIMATE,
  plainDelta,
  predictionDuration,
  shortDelta,
  spokenDuration,
  spokenSpent,
  summarySentence,
  type Delta,
} from "../analytics";
import { AwaitingForecast, IssueForecast } from "../ForecastSection";
import { SectionHeading, DetailEmptyState, cn } from "../parts";
import type { TabProps } from "./registry";
import "./connections-time.css";

/**
 * Over is red, under is green, on-plan is neutral — borrowed from the status
 * palette rather than invented, so the page never introduces a hue the token
 * sheet does not already name.
 */
function deltaTone(delta: Delta | null): string {
  if (!delta) return "text-text-secondary";
  if (delta.direction === "over") return "text-[var(--status-task-blocked)]";
  if (delta.direction === "under") return "text-[var(--status-task-done)]";
  return "text-text-secondary";
}

/** The one class list a real duration wears: the interface face, weighted. */
const FIGURE = "font-semibold text-foreground";
/** The one class list a placeholder wears: the interface face, regular, secondary. */
const PLACEHOLDER = "font-normal text-text-secondary";

/**
 * A duration in the headline sentence, or the placeholder WORD in its place. The
 * two never share a style, which is the whole of the "giant 'not started'" fix.
 */
function Figure({ name, seconds, absent, say = spokenDuration }: { name: string; seconds: number | null; absent: string; say?: (seconds: number) => string }) {
  return seconds === null ? (
    <span data-figure={name} className={PLACEHOLDER}>
      {absent}
    </span>
  ) : (
    <span data-figure={name} className={FIGURE}>
      {say(seconds)}
    </span>
  );
}

/**
 * The bar under the headline: how much of the plan the actual has used. Full and
 * red past the plan; absent when either side is missing, because a bar needs both
 * ends to mean anything.
 */
function PlanBar({ planned, actual }: { planned: number | null; actual: number | null }) {
  if (planned === null || actual === null || planned <= 0) return null;
  const share = actual / planned;
  return (
    <span className="block h-2 overflow-hidden rounded-full bg-surface-sunken" data-plan-bar="">
      <span
        className={cn(
          "block h-full rounded-full transition-[width] duration-200 motion-reduce:transition-none",
          share > 1 ? "bg-[var(--status-task-blocked)]" : "bg-[var(--status-task-done)]",
        )}
        style={{ width: `${Math.max(Math.min(share, 1) * 100, actual > 0 ? 1.5 : 0)}%` }}
      />
    </span>
  );
}

/** One side of the "this task / its sub-tasks" comparison: a plan and an actual, in words, with their sources. */
function BreakdownCell({
  verb,
  seconds,
  absent,
  source,
  say = spokenDuration,
}: {
  say?: (seconds: number) => string;
  verb: string;
  seconds: number | null;
  absent: string;
  source: string;
}) {
  return (
    <div className="min-w-0">
      {seconds === null ? (
        // The source line already names the absence ("No estimate of its own"), so it is
        // the whole cell rather than a second line under a placeholder saying the same thing.
        <div className="text-text-secondary" data-absent={absent}>
          {source}
        </div>
      ) : (
        <div className="text-foreground">
          <span className="text-text-secondary">{verb} </span>
          {say(seconds)}
        </div>
      )}
      {seconds === null ? null : <div className="text-caption text-text-tertiary">{source}</div>}
    </div>
  );
}

/**
 * How far each figure can be trusted: the work state (replicated, the ratio's actual) and the
 * elapsed state (this device's history), each one word and its reasons. Small and muted: it
 * qualifies the figures above, it is not a figure.
 */
function QualityRow({ label, text, testId }: { label: string; text: string | null; testId: string }) {
  if (text === null) return null;
  return (
    <div className="time-quality-row">
      <dt>{label}</dt>
      <dd data-testid={testId}>
        {text}
      </dd>
    </div>
  );
}

function PredictionAccuracy({ detail }: Pick<TabProps, "detail">) {
  const { predictionsAtStart: start, timing } = detail;
  if (!start) return null;
  const work = timing.quality.work.state === "exact" ? timing.workSeconds : null;
  const predictions = [
    ["Estimate", start.estimateSeconds, "No estimate saved"],
    ["Forecast", start.forecastSeconds, "No forecast saved"],
  ] as const;
  return (
    <section aria-label="Prediction accuracy">
      <dl>
        {predictions.map(([label, predicted, missing]) => {
          const delta = computeDelta(predicted, work);
          return (
            <div key={label} className="time-quality-row">
              <dt>{label} at checkout</dt>
              <dd className="flex flex-wrap gap-x-3 tabular-nums">
                {predicted === null ? missing : predictionDuration(predicted)}
                {delta && <span className={deltaTone(delta)}>{accuracyText(delta)}</span>}
              </dd>
            </div>
          );
        })}
        <div className="time-quality-row">
          <dt>Prediction accuracy</dt>
          <dd>{work === null ? "No exact work time to compare with the predictions at checkout."
            : <>Compared with {spokenDuration(work)} of agent work across all attempts.</>}</dd>
        </div>
      </dl>
    </section>
  );
}

export function AnalyticsTab(props: TabProps) {
  const { detail, workspace, onAuthError } = props;
  const { issue, timing } = detail;
  const {
    summary, running, rows, totals, breakdown, caveats, actualHint, differenceHint,
    workQuality, wallQuality, beneath, mode, actualTense,
  } = useAnalyticsTab(props);

  const empty = summary.plannedSeconds === null && summary.actualSeconds === null && !rows.length &&
    !breakdown.length && !caveats.length && !workQuality && !wallQuality && !detail.predictionsAtStart && !mode;
  if (empty) return (
    <DetailEmptyState form="block" data-testid="time-empty" title="Nothing to compare yet" icon={<Clock />}
      command={`staple estimate ${issue.identifier} 2h`}>
      This task has no estimate and no recorded work. Give it an estimate when you plan it to compare time spent against the plan.
    </DetailEmptyState>
  );

  const hints = [summary.planHint, actualHint].filter((hint): hint is string => Boolean(hint))
    .map(hint => hint.charAt(0).toUpperCase() + hint.slice(1));
  return (
    <div className="@container w-full min-w-0 space-y-6 text-body md:space-y-7">
      <section aria-label="Summary" className="space-y-2">
        <p className="sr-only" data-testid="summary-sentence">
          {summarySentence(summary, timing.subtreePlan, { actual: actualHint, difference: differenceHint })}
        </p>
        <div className="space-y-2.5" aria-hidden="true">
          <p className="text-heading text-balance text-text-secondary tabular-nums">
            {summary.plannedSeconds !== null ? "Planned " : null}
            <Figure name="planned" seconds={summary.plannedSeconds} absent={NO_ESTIMATE} />
            <span className="text-text-tertiary"> · </span>
            {summary.actualSeconds !== null && !actualTense ? "took " : null}
            <Figure name="actual" seconds={summary.actualSeconds} absent={NOT_STARTED} say={spokenSpent} />
            {summary.actualSeconds !== null && actualTense ? ` ${actualTense}` : null}
          </p>
          <PlanBar planned={summary.plannedSeconds} actual={summary.actualSeconds} />
          {summary.delta && <p data-figure="difference" className={cn("text-reading font-medium", deltaTone(summary.delta))}>
            {plainDelta(summary.delta, running)}
          </p>}
          {hints.length > 0 && <p className="text-label text-text-secondary">{hints.join(" · ")}</p>}
        </div>
        {caveats.length > 0 && <p className="text-label text-pretty text-text-secondary">{caveats.join(" ")}</p>}
      </section>

      {/* -------------------------------------------------------- forecast */}
      {mode === "awaiting" ? <AwaitingForecast /> : null}
      {mode === "full" || mode === "compact" ? (
        <IssueForecast
          workspace={workspace}
          refId={issue.identifier}
          mode={mode}
          onAuthError={onAuthError}
        />
      ) : null}

      {/* ---------------------------------------------- own versus children */}
      {breakdown.length > 0 ? (
        <details aria-label="Breakdown" className="group text-label text-text-secondary">
          <summary className="focus-ring cursor-pointer py-1 font-medium">This task and its sub-tasks</summary>
          <div className="divide-y divide-border">
            {breakdown.map((row) => (
              <div
                key={row.label}
                className="grid grid-cols-[7.5rem_minmax(0,1fr)_minmax(0,1fr)] gap-x-3 py-2.5 text-label max-sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
              >
                <span className="font-medium text-foreground max-sm:col-span-2">{row.label}</span>
                <BreakdownCell verb="Planned" seconds={row.plannedSeconds} absent={NO_ESTIMATE} source={row.planSource} />
                <BreakdownCell verb="Spent" seconds={row.actualSeconds} absent={NOT_STARTED} source={row.actualSource} say={spokenSpent} />
              </div>
            ))}
          </div>
          <p className="mt-2 text-label text-text-secondary">
            The plan at the top uses this task&apos;s own estimate if it has one, and otherwise the
            estimates of the tasks under it. The two are never added together.
          </p>
        </details>
      ) : null}

      {rows.length > 0 && (
        <section aria-label="Per child">
          <SectionHeading count={rows.length}>Sub-tasks</SectionHeading>
          <table className="detail-time-table">
            <thead><tr>
              <th scope="col">Task</th><th scope="col">Planned</th><th scope="col">Spent</th><th scope="col">Difference</th>
            </tr></thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.identifier} data-child={row.identifier}>
                  <th scope="row" title={`${row.identifier} · ${row.title}`}>
                    <span className="flex min-w-0 items-center gap-2">
                      <StatusIcon status={row.status} className="size-3.5 shrink-0" />
                      <span className="min-w-0 truncate text-body text-foreground">{row.title}</span>
                      <span className="sr-only">{statusLabel(row.status)}</span>
                    </span>
                    {childQualityText(row) !== "not started" && childQualityText(row) && <span className="ml-5.5 block text-caption" data-testid="child-quality">{childQualityText(row)}</span>}
                  </th>
                  <td title={row.planHint ?? undefined} data-testid="child-plan">{row.plannedSeconds === null ? "No plan" : spokenDuration(row.plannedSeconds)}</td>
                  <td>{row.actualSeconds === null ? "not started" : spokenSpent(row.actualSeconds)}</td>
                  <td className={deltaTone(row.delta)}>
                    {row.delta ? shortDelta(row.delta) : "—"}
                    {row.delta && row.running && (
                      <span className="text-text-secondary" data-child-activity={row.activity.kind}>
                        {row.activity.kind === "running" ? " so far" : " · stalled"}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {totals.runningCount > 0 ? (
            <p className="mt-2 text-label text-text-secondary">
              &ldquo;So far&rdquo; means the sub-task is still running, so its difference can still change.
            </p>
          ) : null}
          {totals.idleCount > 0 ? (
            <p className="mt-2 text-label text-text-secondary">
              &ldquo;Stalled&rdquo; means the sub-task is unfinished but idle: its clock stopped at the last sign of
              work, so the number is frozen rather than growing.
            </p>
          ) : null}

          <p className="mt-2 text-label text-text-secondary">
            A sub-task that has sub-tasks of its own shows their total.
          </p>
        </section>
      )}

      {workQuality || wallQuality || beneath || detail.predictionsAtStart ? (
        <section aria-label="Measurement quality">
          <SectionHeading>How exact these numbers are</SectionHeading>
          <dl>
            <QualityRow label="Agent work" text={workQuality} testId="quality-work" />
            <QualityRow label="Time on the clock" text={wallQuality} testId="quality-wall" />
            <QualityRow label="Finished tasks" text={beneath} testId="quality-cohort" />
          </dl>
          <PredictionAccuracy detail={detail} />
        </section>
      ) : null}
    </div>
  );
}
