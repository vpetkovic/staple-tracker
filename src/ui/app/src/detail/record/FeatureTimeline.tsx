/**
 * A FEATURE'S TIMELINE TAB (DESIGN-SPEC §6.3, "Timeline"): the feature and its sub-features as
 * Plan's Timeline draws them (the planned window, the actual line, the forecast past it), then its
 * tasks with the days they ran, on one day axis with today marked; under it the estimate against
 * actual figures the drawer's Time tab holds. Every day is the payload's: nothing is drawn for a
 * window nobody planned or work that has not started. The page's own tab (tabs/registry.ts).
 */
import { useMemo } from "react";
import { useSession } from "@/lib/session";
import { statusCategory } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { dayLabel } from "@/views/plan/plan-model";
import { AnalyticsTab } from "../tabs/AnalyticsTab";
import { PlanTimeTab } from "../tabs/PlanTimeTab";
import { isIdeaDetail, planRecordOf } from "../plan-record";
import type { TabProps } from "../tabs/registry";
import { featureWorkSections, liveWorkOf } from "./feature-work-model";
import { localDay, timelineRows, timelineSpan, type TimelineRow } from "./feature-timeline-model";

export function FeatureTimeline(props: TabProps) {
  const { detail } = props;
  const session = useSession();
  const today = localDay();
  const rows = useMemo(() => {
    const issues = session.issues.data;
    return timelineRows(detail, featureWorkSections(detail, issues, null, statusCategory), liveWorkOf(detail, issues), statusCategory, today);
  }, [detail, session.issues.data, today]);
  const span = timelineSpan(rows, today);
  const Time = isIdeaDetail(detail) ? PlanTimeTab : AnalyticsTab;
  return (
    <div className="flex flex-col gap-8" data-feature-timeline="">
      <section aria-labelledby="timeline-heading">
        <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          <h3 id="timeline-heading" className="m-0 text-caption font-semibold tracking-wide text-text-secondary uppercase">
            Planned, actual and forecast
          </h3>
          <Key />
        </div>
        {span === null ? (
          <p className="m-0 text-body text-text-secondary" data-timeline-empty="">
            {planRecordOf(detail) ? "Nothing is planned or started yet. Plan dates on the Plan tab, or start a task." : "Nothing has started yet."}
          </p>
        ) : (
          <div className="overflow-hidden rounded-xl border bg-surface-raised" role="list" aria-label="Timeline">
            <Axis span={span} today={today} />
            {rows.map((row) => (
              <Row key={row.id} row={row} span={span} today={today} />
            ))}
          </div>
        )}
      </section>
      {planRecordOf(detail) || !isIdeaDetail(detail) ? (
        <section aria-labelledby="timeline-effort-heading">
          <h3 id="timeline-effort-heading" className="m-0 mb-3 text-caption font-semibold tracking-wide text-text-secondary uppercase">
            Estimate and actual
          </h3>
          <Time {...props} />
        </section>
      ) : null}
    </div>
  );
}

const LABEL_WIDTH = "w-44 md:w-64";

/** Where a day sits on the lane, as a percentage of its width. */
function at(day: string, span: { start: number; days: number }): number {
  return ((Date.parse(`${day}T00:00:00.000Z`) / 86_400_000 - span.start) / span.days) * 100;
}

function Axis({ span, today }: { span: { start: number; days: number; first: string; last: string }; today: string }) {
  return (
    <div className="flex border-b text-caption text-text-tertiary" aria-hidden>
      <div className={cn(LABEL_WIDTH, "shrink-0 px-4 py-1.5")} />
      <div className="relative min-w-0 flex-1 py-1.5">
        <span className="absolute left-1">{dayLabel(span.first, false)}</span>
        <span className="absolute -translate-x-1/2 font-medium text-foreground" style={{ left: `${at(today, span)}%` }}>
          Today
        </span>
        <span className="absolute right-2">{dayLabel(span.last, false)}</span>
        <span className="invisible">.</span>
      </div>
    </div>
  );
}

function Row({ row, span, today }: { row: TimelineRow; span: { start: number; days: number }; today: string }) {
  const bar = (from: string, to: string) => {
    const left = Math.max(0, at(from, span));
    const right = Math.min(100, at(to, span) + 100 / span.days);
    return { left: `${left}%`, width: `${Math.max(0.6, right - left)}%` };
  };
  return (
    <div role="listitem" aria-label={row.sentence} className={cn("flex min-h-9 border-t first-of-type:border-t-0", row.level === "feature" && "bg-surface-sunken")} data-timeline-row={row.id} data-timeline-level={row.level}>
      <div className={cn(LABEL_WIDTH, "flex shrink-0 items-center gap-2 px-4 py-1.5")} aria-hidden>
        {row.ref ? <span className="shrink-0 font-mono text-caption text-text-tertiary">{row.ref}</span> : null}
        <span className={cn("min-w-0 truncate text-label", row.level === "task" ? "text-text-secondary" : "font-medium")}>{row.title}</span>
      </div>
      <div className="relative min-w-0 flex-1" aria-hidden>
        <span className="absolute inset-y-0 w-px bg-foreground/40" style={{ left: `${at(today, span)}%` }} />
        {row.planned ? (
          <span
            className="absolute top-2 h-2.5 rounded-[3px] border border-[color-mix(in_oklab,var(--status-task-in_progress)_55%,var(--card))] bg-[color-mix(in_oklab,var(--status-task-in_progress)_14%,var(--card))]"
            style={bar(row.planned.start, row.planned.end)}
            data-timeline-planned=""
          />
        ) : null}
        {row.actual ? (
          <span
            className={cn("absolute h-1 rounded-full", row.planned ? "top-[22px]" : "top-[15px]", row.actual.done ? "bg-[var(--status-task-done)]" : "bg-[var(--status-task-in_progress)]")}
            style={bar(row.actual.start, row.actual.end)}
            data-timeline-actual=""
          />
        ) : null}
        {row.forecast ? (
          <span
            className={cn("absolute h-1", row.planned ? "top-[22px]" : "top-[15px]")}
            style={{ ...bar(row.forecast.start, row.forecast.end), backgroundImage: "repeating-linear-gradient(90deg, var(--text-secondary) 0 4px, transparent 4px 7px)" }}
            data-timeline-forecast=""
          />
        ) : null}
        {!row.planned && !row.actual ? <span className="absolute top-2 left-1 text-caption text-text-tertiary">{row.quiet}</span> : null}
      </div>
    </div>
  );
}

function Key() {
  return (
    <span className="flex flex-wrap items-center gap-3 text-caption text-text-secondary" aria-hidden data-timeline-key="">
      <span className="flex items-center gap-1.5">
        <span className="h-2.5 w-5 rounded-[3px] border border-[color-mix(in_oklab,var(--status-task-in_progress)_55%,var(--card))] bg-[color-mix(in_oklab,var(--status-task-in_progress)_14%,var(--card))]" />
        Planned
      </span>
      <span className="flex items-center gap-1.5">
        <span className="h-1 w-5 rounded-full bg-[var(--status-task-in_progress)]" />
        Actual
      </span>
      <span className="flex items-center gap-1.5">
        <span className="h-1 w-5" style={{ backgroundImage: "repeating-linear-gradient(90deg, var(--text-secondary) 0 4px, transparent 4px 7px)" }} />
        Forecast
      </span>
    </span>
  );
}

