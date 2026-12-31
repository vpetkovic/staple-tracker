/**
 * Time for an idea: its planned window against what really happened, with the baseline the plan
 * was first started on. An idea has no estimate (that is a task's), so this is the plan's own
 * clock: three bars on one axis, and the words a reader needs when the bars disagree.
 */
import { useOptionalSession } from "@/lib/session";
import { unifiedWorkflowOn } from "@/lib/unified-workflow";
import type { IdeaData, PlanWindow } from "@/lib/plan-types";
import { dayIndex, dayLabel } from "@/views/plan/plan-model";
import { planRecordOf } from "../plan-record";
import { CalendarDays } from "lucide-react";
import { DetailEmptyState, SectionHeading } from "../parts";
import { openDetailTab } from "./open-tab";
import "./connections-time.css";
import type { TabProps } from "./registry";

interface Bar {
  key: "planned" | "baseline" | "actual";
  label: string;
  start: string | null;
  end: string | null;
  open?: boolean;
}

export function PlanTimeTab({ detail }: TabProps) {
  const unified = unifiedWorkflowOn(useOptionalSession()?.labs);
  const record = planRecordOf(detail);
  if (!record) return null;
  const { idea } = record;
  const bars = barsOf(idea);
  const days = bars.flatMap((bar) => [bar.start, bar.end]).filter((day): day is string => day !== null);
  const today = record.today;
  const from = days.length > 0 ? Math.min(...days.map(dayIndex), dayIndex(today)) : dayIndex(today);
  const to = days.length > 0 ? Math.max(...days.map(dayIndex), dayIndex(today)) : dayIndex(today);
  const span = Math.max(1, to - from + 1);
  const at = (day: string) => ((dayIndex(day) - from) / span) * 100;
  const edit = idea.actions.some(action => action.id === "plan_dates") && (
    <button type="button" className="focus-ring relative rounded-md text-label text-text-secondary hover:underline pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2.5 pointer-coarse:before:content-['']"
      onClick={() => openDetailTab("plan")}>{idea.planned.start || idea.planned.target ? "Change" : "Set"} planned dates</button>
  );
  return (
    <div className="@container min-w-0 space-y-6 md:space-y-7" data-plan-time={idea.id}>
      <div className="space-y-2">
        <p className="text-heading font-semibold text-balance" data-plan-time-summary>{summary(idea, unified)}</p>
        {idea.units.total > 0 && <p className="text-body text-text-secondary">
          {idea.units.done} of {idea.units.total} work items done{record.children.length ? " across " + record.children.length +
            (record.children.length === 1 ? " sub-idea" : " sub-ideas") : ""}.
          {!idea.baseline && " There is no baseline to compare with yet."}
        </p>}
      </div>
      {days.length > 0 ? (
        <section aria-label="Timeline">
          <SectionHeading action={edit}>Timeline</SectionHeading>
          <div className="relative space-y-3 py-2">
            {bars.map(bar => {
              const start = bar.start ?? bar.end;
              const end = bar.end ?? (bar.open ? today : start);
              const forecast = bar.open && bar.end && dayIndex(bar.end) > dayIndex(today);
              const label = [dayLabel(bar.start), bar.end ? (bar.open ? "about " : "") + dayLabel(bar.end) : bar.open ? "open" : ""].filter(Boolean).join(" – ");
              return (
                <div key={bar.key} className="grid grid-cols-[5rem_minmax(0,1fr)] items-center gap-2 text-label" data-plan-time-bar={bar.key}>
                  <span className="text-text-secondary">{bar.label}</span>
                  <div className="relative h-4 overflow-hidden rounded-md bg-surface-sunken" title={label}>
                    <span className="sr-only">{label || "No dates"}</span>
                    {start && end && <div className={barClass(bar)}
                      style={{ left: at(start) + "%", width: Math.max(1, dayIndex(end) - dayIndex(start) + 1) * 100 / span + "%" }}>
                      {forecast && <span className="absolute inset-y-0 right-0 bg-[var(--viz-wide)]"
                        style={{ width: (dayIndex(end) - dayIndex(today)) * 100 / (dayIndex(end) - dayIndex(start) + 1) + "%" }} />}
                    </div>}
                  </div>
                </div>
              );
            })}
            <div className="pointer-events-none absolute inset-y-0 right-0 left-22">
              <div className="absolute inset-y-0 w-px bg-foreground" style={{ left: at(today) + "%" }} title={"Today, " + dayLabel(today)} />
            </div>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-label text-text-secondary">
            <span><i className="mr-1 inline-block size-2 rounded-sm bg-[var(--status-task-icon-done)]" />Actual</span>
            {idea.actual.forecastEnd && !idea.actual.end && <span><i className="mr-1 inline-block size-2 rounded-sm bg-[var(--viz-wide)]" />Forecast</span>}
            <span><i className="mr-1 inline-block h-2.5 w-px bg-foreground" />Today, {dayLabel(today, false)}</span>
          </div>
        </section>
      ) : <DetailEmptyState form="block" title="No dates to show" icon={<CalendarDays />} action={edit}>
        Plan dates or link work to see this idea on a timeline.
      </DetailEmptyState>}
      {record.children.length > 0 && <section>
        <SectionHeading count={record.children.length}>Sub-ideas</SectionHeading>
        <table className="detail-time-table">
          <thead><tr><th scope="col">Idea</th><th scope="col">Tasks</th><th scope="col">Started</th><th scope="col">Lands</th></tr></thead>
          <tbody>{record.children.map(child => (
            <tr key={child.id}>
              <th scope="row" className="truncate text-body text-foreground" title={child.title}>{child.title}</th>
              <td>{child.units.total ? child.units.done + " of " + child.units.total : "not scaffolded"}</td>
              <td>{dayLabel(child.actual.start, false) || "—"}</td>
              <td>{child.actual.end ? dayLabel(child.actual.end, false) :
                child.actual.forecastEnd ? "about " + dayLabel(child.actual.forecastEnd, false) : "—"}</td>
            </tr>
          ))}</tbody>
        </table>
      </section>}
    </div>
  );
}

function barsOf(idea: IdeaData): Bar[] {
  const window = (key: Bar["key"], label: string, w: PlanWindow | null): Bar => ({ key, label, start: w?.start ?? null, end: w?.target ?? null });
  return [
    window("planned", "Planned", idea.planned),
    window("baseline", "Baseline", idea.baseline),
    { key: "actual", label: "Actual", start: idea.actual.start, end: idea.actual.end ?? idea.actual.forecastEnd, open: idea.actual.end === null },
  ];
}

function barClass(bar: Bar): string {
  if (bar.key === "planned") return "absolute inset-y-0.5 rounded bg-primary/70";
  if (bar.key === "baseline") return "absolute inset-y-0.5 rounded border-2 border-dashed border-text-tertiary/70";
  return "absolute inset-y-0.5 overflow-hidden rounded bg-[var(--status-task-icon-done)]";
}

function summary(idea: IdeaData, unified: boolean): string {
  // Marked delivered outside the tracker with nothing linked: it landed on its delivery day.
  if (idea.delivered && idea.linkCount === 0) return `Delivered outside the tracker ${dayLabel(idea.delivered.on)}${idea.late ? ", later than planned" : ""}.`;
  if (idea.linkCount === 0) {
    if (idea.notStarted) return "Not started: its planned start has passed and nothing is linked or promoted yet.";
    return idea.planned.start || idea.planned.target ? "Planned, not started. The actual window appears once work is linked or the idea is promoted." : "No planned window yet.";
  }
  if (idea.stage === "shipped") return `Shipped ${dayLabel(idea.actual.end)}${idea.late ? ", later than planned" : ""}.`;
  if (idea.late) return unified ? "Work runs past the planned end or the milestone date." : "Late: its work runs past the planned end or the horizon's date.";
  return idea.actual.start ? `Underway since ${dayLabel(idea.actual.start)}${idea.actual.forecastEnd ? `, forecast to land about ${dayLabel(idea.actual.forecastEnd)}` : ""}.` : "Started: work is linked, and nobody has begun it yet.";
}
