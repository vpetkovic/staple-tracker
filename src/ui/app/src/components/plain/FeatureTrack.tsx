/**
 * THE TRACK — where a feature is in its story, or how far a milestone is through what must be
 * true. The record page's second header row (DESIGN-SPEC §6.3).
 *
 *   StateTrack      — a feature's five states across up to 720px, evenly spaced whatever their
 *                     captions. A rung is a button with a popover: what the state means here and
 *                     the tab that shows it. A plain epic draws Raw, Exploring and Shaped as one
 *                     dashed span captioned "No plan".
 *   CheckpointTrack — a milestone's checkpoints, one numbered marker each in order, then a flag
 *                     with the target day. More than eight collapse to "3 of 12 met" and a bar.
 *
 * Nothing here is told apart by colour alone: a passed rung has a check, the current one a
 * filled centre and a bold name, a proposed one a dot; a met checkpoint has a check, one to
 * verify again an amber ring and the words in its tooltip.
 */
import { Check, Flag } from "lucide-react";
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { CheckpointTrackModel, FeatureTrackModel, Rung } from "@/detail/record/record-model";
import { dayLabel } from "@/views/plan/plan-model";

/** Arrow keys move between the track's buttons. */
function onArrows(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
  const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-track-step]")];
  const at = buttons.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  const next = buttons[at + (event.key === "ArrowRight" ? 1 : -1)];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

function RungMark({ status }: { status: Rung["status"] }) {
  const base = "relative flex size-3.5 shrink-0 items-center justify-center rounded-full forced-color-adjust-none";
  if (status === "passed") {
    return (
      <span aria-hidden className={cn(base, "bg-text-tertiary text-card")}>
        <Check className="size-2.5" strokeWidth={3} />
      </span>
    );
  }
  if (status === "current") {
    return (
      <span aria-hidden className={cn(base, "border-2 border-current")} data-rung-mark="current">
        <span className="size-1.5 rounded-full bg-current" />
      </span>
    );
  }
  if (status === "proposed") {
    return (
      <span aria-hidden className={cn(base, "border-[1.5px] border-text-tertiary")}>
        <span className="size-1 rounded-full bg-text-tertiary" />
      </span>
    );
  }
  return <span aria-hidden className={cn(base, "border-[1.5px] border-text-tertiary", status === "skipped" && "border-dashed")} />;
}

function StepPopover({
  trigger,
  title,
  body,
  link,
}: {
  trigger: ReactNode;
  title: string;
  body: string;
  link: { label: string; onClick: () => void } | null;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-3 text-body" data-track-popover="">
        <p className="m-0 font-medium">{title}</p>
        <p className="m-0 mt-1 text-label text-text-secondary">{body}</p>
        {link ? (
          <button type="button" onClick={link.onClick} className="focus-ring mt-2 rounded-sm text-label text-foreground underline underline-offset-2">
            {link.label}
          </button>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

const STEP_CLASS =
  "focus-ring relative flex min-w-0 items-start gap-2 rounded-md px-1 py-1 text-left hover:bg-surface-hover pointer-coarse:before:absolute pointer-coarse:before:-inset-y-1.5 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']";

/** A feature's state track. `onTab` opens the tab a rung's popover links to. */
export function StateTrack({ model, onTab, tabLabels }: { model: FeatureTrackModel; onTab: (tab: string) => void; tabLabels: Record<string, string> }) {
  const rungs = model.noPlan ? model.rungs.slice(3) : model.rungs;
  const ref = useRef<HTMLOListElement>(null);
  const link = (tab: string | null) => (tab && tabLabels[tab] ? { label: `Open ${tabLabels[tab]}`, onClick: () => onTab(tab) } : null);
  const items: ReactNode[] = [];
  if (model.noPlan) {
    items.push(
      <li key="no-plan" className="flex min-w-0 flex-[3] items-center" data-rung="no-plan">
        <StepPopover
          title="No plan"
          body={model.noPlan.about}
          link={null}
          trigger={
            <button type="button" data-track-step="" className={cn(STEP_CLASS, "w-full items-center")} aria-label="Raw, Exploring and Shaped: no plan">
              <span aria-hidden className="h-3.5 min-w-6 flex-1 rounded-full border-[1.5px] border-dashed border-text-tertiary" />
              <span className="shrink-0 text-caption text-text-tertiary">No plan</span>
            </button>
          }
        />
      </li>,
    );
  }
  rungs.forEach((rung, index) => {
    const current = rung.status === "current";
    const started = current && rung.id === "started";
    const shipped = rung.status === "current" && rung.id === "shipped";
    items.push(
      <li
        key={rung.id}
        aria-current={current ? "step" : undefined}
        data-rung={rung.id}
        data-rung-status={rung.status}
        className={cn("flex min-w-0 flex-1 items-start", index === rungs.length - 1 && "flex-none")}
      >
        {index > 0 || model.noPlan ? <span aria-hidden className="mx-1 mt-[13px] h-px min-w-3 flex-1 bg-border" /> : null}
        <StepPopover
          title={rung.name}
          body={rung.about}
          link={link(rung.tab)}
          trigger={
            <button
              type="button"
              data-track-step=""
              className={cn(STEP_CLASS, started && "text-[var(--status-task-in_progress)]", shipped && "text-[var(--status-task-done)]")}
              aria-label={[rung.name, rung.caption].filter(Boolean).join(", ")}
            >
              <span className="mt-0.5">
                <RungMark status={rung.status} />
              </span>
              <span className="flex min-w-0 flex-col leading-tight">
                <span className={cn("truncate text-label", current ? "font-semibold text-foreground" : rung.status === "passed" ? "font-medium text-foreground" : "font-medium text-text-secondary")}>
                  {rung.name}
                </span>
                {rung.caption ? <span className="truncate text-caption text-text-tertiary">{rung.caption}</span> : null}
              </span>
            </button>
          }
        />
      </li>,
    );
  });
  return (
    <div className="flex min-w-0 items-center gap-3" data-state-track="" data-no-plan={model.noPlan ? "" : undefined}>
      <ol ref={ref} aria-label={model.summary} onKeyDown={onArrows} className="m-0 flex w-full max-w-[720px] min-w-0 list-none items-start p-0">
        {items}
      </ol>
      {model.dropped ? (
        <span className="shrink-0 text-label font-medium text-text-secondary" data-track-dropped="">
          Dropped{model.dropped.on ? ` ${model.dropped.on}` : ""}
        </span>
      ) : null}
    </div>
  );
}

/** The compact form: five 6×4px bars and the state in words, for a row or the drawer's header. */
export function TrackGlyph({ model, className }: { model: FeatureTrackModel; className?: string }) {
  const at = model.rungs.findIndex((rung) => rung.status === "current");
  const shipped = model.rungs[4]?.status === "current";
  return (
    <span role="img" aria-label={model.summary} className={cn("inline-flex items-center gap-0.5", className)} data-track-glyph="">
      {model.rungs.map((rung, index) => {
        const dashed = model.noPlan !== null && index < 3;
        return (
          <span
            key={rung.id}
            aria-hidden
            className={cn(
              "h-1 w-1.5 rounded-[1px] forced-color-adjust-none",
              dashed
                ? "border border-dashed border-text-tertiary"
                : model.dropped
                  ? "bg-[var(--ds-gray-400)]"
                  : shipped
                    ? "bg-[var(--status-task-done)]"
                    : index < at
                      ? "bg-[var(--ds-gray-700)]"
                      : index === at
                        ? rung.id === "started"
                          ? "bg-[var(--status-task-in_progress)]"
                          : "bg-foreground"
                        : "bg-[var(--ds-gray-400)]",
            )}
          />
        );
      })}
    </span>
  );
}

/** A milestone's checkpoint track. */
export function CheckpointTrack({ model }: { model: CheckpointTrackModel }) {
  const target = model.target ? dayLabel(model.target, false) : null;
  const flag = (
    <span className="flex shrink-0 items-center gap-1.5 text-label text-text-secondary" data-track-target="">
      <Flag aria-hidden className="size-3.5 text-text-tertiary" />
      {target ? `Target ${target}` : "No target"}
    </span>
  );
  if (model.total === 0) {
    return (
      <div className="flex min-w-0 items-center gap-3" data-checkpoint-track="" data-checkpoints="0">
        <span className="text-label text-text-tertiary">No checkpoints yet</span>
        <span aria-hidden className="h-px w-8 bg-border" />
        {flag}
      </div>
    );
  }
  if (model.collapsed) {
    const percent = Math.round((model.met * 100) / model.total);
    return (
      <div className="flex min-w-0 items-center gap-3" data-checkpoint-track="" data-collapsed="">
        <span className="text-label font-medium">{`${model.met} of ${model.total} met`}</span>
        <span aria-hidden className="h-1.5 w-40 overflow-hidden rounded-full bg-[var(--segment-track)]">
          <span className="block h-full rounded-full bg-[var(--status-task-done)]" style={{ width: `${percent}%` }} />
        </span>
        {flag}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-1" data-checkpoint-track="">
      <ol aria-label={`Checkpoints, ${model.met} of ${model.total} met`} onKeyDown={onArrows} className="m-0 flex min-w-0 list-none items-center p-0">
        {model.markers.map((marker, index) => (
          <li key={marker.position} className="flex items-center" data-checkpoint={marker.position} data-checkpoint-status={marker.status}>
            {index > 0 ? <span aria-hidden className="h-px w-6 bg-border" /> : null}
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  data-track-step=""
                  aria-label={`Checkpoint ${marker.position}, ${marker.status === "met" ? "met" : marker.status === "reverify" ? "to verify again" : "not met"}: ${marker.text}`}
                  className={cn(
                    "focus-ring relative flex size-6 items-center justify-center rounded-full text-caption font-semibold tabular-nums forced-color-adjust-none",
                    "pointer-coarse:before:absolute pointer-coarse:before:-inset-2.5 pointer-coarse:before:content-['']",
                    marker.status === "met"
                      ? "bg-[var(--status-task-done)] text-white"
                      : marker.status === "reverify"
                        ? "border-2 border-[var(--plain-tight-fg)] text-[var(--plain-tight-fg)]"
                        : "border-[1.5px] border-text-tertiary text-text-secondary",
                  )}
                >
                  {marker.status === "met" ? <Check aria-hidden className="size-3.5" strokeWidth={3} /> : marker.position}
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="max-w-72">
                {marker.text}
              </TooltipContent>
            </Tooltip>
          </li>
        ))}
      </ol>
      <span aria-hidden className="h-px w-6 bg-border" />
      {flag}
    </div>
  );
}
