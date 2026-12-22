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
import type { KeyboardEvent, ReactNode } from "react";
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

function RungMark({ status, done = false }: { status: Rung["status"]; done?: boolean }) {
  const base = "relative flex size-3.5 shrink-0 items-center justify-center rounded-full forced-color-adjust-none";
  if (status === "passed") {
    // Shipped: all five in the done green.
    return (
      <span aria-hidden className={cn(base, done ? "bg-[var(--status-task-done)] text-primary-foreground" : "bg-text-tertiary text-card")}>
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
          <button type="button" onClick={link.onClick} className="focus-ring mt-2 rounded-sm pointer-coarse:min-h-0 text-label text-foreground underline underline-offset-2">
            {link.label}
          </button>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

const STEP_CLASS =
  "focus-ring relative flex min-w-0 pointer-coarse:min-h-0 items-start gap-2 rounded-md px-1 py-1 text-left hover:bg-surface-hover pointer-coarse:before:absolute pointer-coarse:before:top-[calc(50%-22px)] pointer-coarse:before:h-11 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']";

/** A feature's state track. `onTab` opens the tab a rung's popover links to. */
export function StateTrack({ model, onTab, tabLabels }: { model: FeatureTrackModel; onTab: (tab: string) => void; tabLabels: Record<string, string> }) {
  const rungs = model.noPlan ? model.rungs.slice(3) : model.rungs;
  const shippedNow = model.rungs[4]?.status === "current";
  const link = (tab: string | null) => (tab && tabLabels[tab] ? { label: `Open ${tabLabels[tab]}`, onClick: () => onTab(tab) } : null);
  /** The line to the next rung: it takes the rest of the rung's share, so rungs sit evenly whatever their captions. */
  const joiner = <span aria-hidden className="mx-2 mt-[13px] h-px min-w-4 flex-1 bg-border" />;
  const items: ReactNode[] = [];
  if (model.noPlan) {
    items.push(
      // Five states, three of them one step: a screen reader counts the list as the five it stands for.
      <li key="no-plan" aria-setsize={5} aria-posinset={3} className="flex min-w-0 flex-[3] items-start" data-rung="no-plan">
        <StepPopover
          title="No plan"
          body={model.noPlan.about}
          link={null}
          trigger={
            <button type="button" data-track-step="" className={cn(STEP_CLASS, "min-w-0 flex-1 items-center")} aria-label="Raw, Exploring and Shaped: no plan">
              <span aria-hidden className="h-3.5 min-w-8 flex-1 rounded-full border-[1.5px] border-dashed border-text-tertiary" />
              <span className="shrink-0 text-caption whitespace-nowrap text-text-tertiary">No plan</span>
            </button>
          }
        />
        {joiner}
      </li>,
    );
  }
  rungs.forEach((rung, index) => {
    const current = rung.status === "current";
    const last = index === rungs.length - 1;
    items.push(
      <li
        key={rung.id}
        aria-current={current ? "step" : undefined}
        aria-setsize={model.noPlan ? 5 : undefined}
        aria-posinset={model.noPlan ? index + 4 : undefined}
        data-rung={rung.id}
        data-rung-status={rung.status}
        className={cn("flex items-start", last ? "flex-none" : "min-w-0 flex-1")}
      >
        <StepPopover
          title={rung.name}
          body={rung.about}
          link={link(rung.tab)}
          trigger={
            <button
              type="button"
              data-track-step=""
              className={cn(
                STEP_CLASS,
                "shrink-0",
                current && rung.id === "started" && "text-[var(--status-task-in_progress)]",
                shippedNow && "text-[var(--status-task-done)]",
              )}
              aria-label={[rung.name, rung.caption].filter(Boolean).join(", ")}
            >
              <span className="mt-0.5">
                <RungMark status={shippedNow ? "passed" : rung.status} done={shippedNow} />
              </span>
              <span className="flex flex-col leading-tight whitespace-nowrap">
                <span className={cn("text-label", current ? "font-semibold text-foreground" : rung.status === "passed" ? "font-medium text-foreground" : "font-medium text-text-secondary")}>
                  {rung.name}
                </span>
                {rung.caption ? <span className="text-caption text-text-tertiary">{rung.caption}</span> : null}
              </span>
            </button>
          }
        />
        {last ? null : joiner}
      </li>,
    );
  });
  return (
    <div className="w-full min-w-0" data-state-track="" data-no-plan={model.noPlan ? "" : undefined}>
      {/* On a phone the compact form: the glyph and the state in words. */}
      <p className="m-0 flex items-center gap-2 text-label md:hidden" data-track-compact="">
        <TrackGlyph model={model} />
        <span className="text-text-secondary">{model.summary.replace(/^State: /, "")}</span>
      </p>
      <div className="flex items-center gap-3 max-md:hidden">
        <ol aria-label={model.noPlan ? `${model.summary}. No plan: Raw, Exploring and Shaped are one step, then Started and Shipped` : model.summary} onKeyDown={onArrows} className="m-0 flex w-full max-w-[720px] min-w-0 list-none items-start p-0">
          {items}
        </ol>
        {model.dropped ? (
          <span className="shrink-0 text-label font-medium text-text-secondary" data-track-dropped="">
            Dropped{model.dropped.on ? ` ${model.dropped.on}` : ""}
          </span>
        ) : null}
      </div>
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
export function CheckpointTrack({ model, wrap }: { model: CheckpointTrackModel; wrap?: (position: number, button: ReactNode) => ReactNode }) {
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
            {checkpointButton(marker, wrap, (
                <button
                  type="button"
                  data-track-step=""
                  aria-label={`Checkpoint ${marker.position}, ${marker.status === "met" ? "met" : marker.status === "reverify" ? "to verify again" : "not met"}: ${marker.text}`}
                  className={cn(
                    "focus-ring relative flex size-6 shrink-0 items-center justify-center rounded-full text-caption font-semibold tabular-nums forced-color-adjust-none pointer-coarse:min-h-0 pointer-coarse:min-w-0",
                    // 44px every way, centred: an inset would be measured from inside the ring's border.
                    "pointer-coarse:before:absolute pointer-coarse:before:top-[calc(50%-22px)] pointer-coarse:before:left-[calc(50%-22px)] pointer-coarse:before:size-11 pointer-coarse:before:content-['']",
                    marker.status === "met"
                      ? "bg-[var(--status-task-done)] text-primary-foreground"
                      : marker.status === "reverify"
                        ? "border-2 border-[var(--plain-tight-fg)] text-[var(--plain-tight-fg)]"
                        : "border-[1.5px] border-text-tertiary text-text-secondary",
                  )}
                >
                  {marker.status === "met" ? <Check aria-hidden className="size-3.5" strokeWidth={3} /> : marker.position}
                </button>
            ))}
          </li>
        ))}
      </ol>
      <span aria-hidden className="h-px w-6 bg-border" />
      {flag}
    </div>
  );
}

function checkpointButton(marker: CheckpointTrackModel["markers"][number], wrap: ((position: number, button: ReactNode) => ReactNode) | undefined, button: ReactNode) {
  return wrap ? wrap(marker.position, button) : (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-72">{marker.text}</TooltipContent>
    </Tooltip>
  );
}
