/**
 * A FEATURE'S STATE AS FIVE BARS — the track glyph Features › Roadmap leads every row with, the
 * record page's five-rung State track drawn small: Raw, Exploring, Shaped, Started, Shipped.
 *
 * Each bar is a 6px square with 1.5px corners and a 2px gap, 38px wide in all. Passed bars are
 * filled `--ds-gray-700`, the current one the foreground (the in-progress blue when Started), and
 * bars not reached yet are hollow, a `--ds-gray-700` border with nothing inside; all five are the
 * done green once Shipped. A plain epic (no plan) never passed
 * through the first three, so they are drawn as one dashed outline; one not started yet has
 * nothing lit past it. A dropped feature is five hollow bars. It is drawn for the eye
 * only: the row says the state in words beside it.
 */
import type { FeatureState } from "@/lib/plan-types";
import { cn } from "@/lib/utils";

/** The rungs in order; Dropped is no rung of its own. */
const RUNGS = ["raw", "exploring", "shaped", "started", "shipped"] as const;

type BarTone = "passed" | "current" | "started" | "shipped" | "ahead";

/** Each bar's tone for a state: pure, so a test can read it without a DOM. */
export function trackBars(state: FeatureState): BarTone[] {
  // Dropped, or a plain epic nothing under has begun: no rung is reached.
  if (state === "dropped" || state === "not_started") return RUNGS.map(() => "ahead");
  if (state === "shipped") return RUNGS.map(() => "shipped");
  const at = RUNGS.indexOf(state);
  return RUNGS.map((_, index) => (index < at ? "passed" : index > at ? "ahead" : state === "started" ? "started" : "current"));
}

const TONE: Record<BarTone, string> = {
  passed: "border-[var(--ds-gray-700)] bg-[var(--ds-gray-700)]",
  current: "border-foreground bg-foreground",
  started: "border-[color:var(--status-task-icon-in_progress)] bg-[color:var(--status-task-icon-in_progress)]",
  shipped: "border-[color:var(--status-task-icon-done)] bg-[color:var(--status-task-icon-done)]",
  ahead: "border-[var(--ds-gray-700)] bg-transparent",
};
const BAR = "size-1.5 shrink-0 rounded-[1.5px] border";

export function TrackGlyph({ state, plain = false, className }: { state: FeatureState; plain?: boolean; className?: string }) {
  const bars = trackBars(state);
  // A plain epic's Raw, Exploring and Shaped are one dashed span: it never had a plan to pass them.
  const dashed = plain && state !== "dropped" && state !== "shipped";
  return (
    <span aria-hidden="true" data-plan-track={state} data-plan-track-plain={plain ? "" : undefined} className={cn("inline-flex h-1.5 w-[38px] shrink-0 items-center gap-0.5", className)}>
      {dashed ? (
        <>
          <span data-plan-track-span className="h-1.5 w-[22px] shrink-0 rounded-[1.5px] border border-dashed border-[var(--ds-gray-700)]" />
          {bars.slice(3).map((tone, index) => (
            <span key={index} data-plan-track-bar={tone} className={cn(BAR, TONE[tone])} />
          ))}
        </>
      ) : (
        bars.map((tone, index) => <span key={index} data-plan-track-bar={tone} className={cn(BAR, TONE[tone])} />)
      )}
    </span>
  );
}
