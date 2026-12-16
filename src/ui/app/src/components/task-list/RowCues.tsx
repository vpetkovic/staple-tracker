/**
 * THE TWO CUES ON AN UNGROUPED ROW — R4c (STA-188).
 *
 * The vocabulary and the join are in `row-cues.ts`; this file is only the markup, and it is
 * deliberately as small as it looks.
 *
 * ── IT CANNOT CHANGE THE ROW'S HEIGHT ─────────────────────────────────────────────────
 *
 * The argument is R7c's, unchanged (see ParentRollup.tsx): nothing here sets a height, a
 * padding, a border or a line box taller than the 13px title beside it. Both cues are inline
 * 11px spans living inside `.staple-row-title-cell`'s `minmax(0, 1fr)` track, so they can
 * only ever take space the TITLE was going to have — they cannot push the meta cluster, they
 * cannot collide with it at any width, and `.staple-row`'s `height: var(--row-height)` is
 * untouched in every density preset and at every §14 breakpoint.
 *
 * They lead the title cell rather than trailing it, which is the one thing the ticket asks
 * for geometrically: "near the identifier". A grid track of their own would have changed the
 * column template for all three presets and every breakpoint at once, to say one thing about
 * one surface — the same trade the kind glyph and the connector glyph both declined.
 *
 * ── GLYPH AND WORD, NEVER COLOUR ALONE ────────────────────────────────────────────────
 *
 * Neither element carries a hue. The state is legible from the GLYPH for a sighted reader
 * (WCAG 1.4.1) and from the WORD for everyone: `rowCueSentence` leads with it, and it is on
 * both the `title` and an `sr-only` span, so a pointer and a screen reader get the same
 * sentence rather than two different abridgements of it.
 */
import { Milestone, UserRound, Workflow } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { LinkHoverCard } from "@/integrations/LinkHoverCard";
import { cn } from "@/lib/utils";
import type { RowFlowStage, RowMilestone, RowMilestoneCue, RowPickupCue } from "@/lib/types";
import {
  MILESTONE_CUE_GLYPH,
  ROW_CUE_PRESENTATION,
  flowStageCard,
  flowStageLabel,
  horizonCueLabel,
  milestoneChipLabel,
  milestoneCueSentence,
  rowCuePill,
  rowCueShort,
  rowCueSentence,
} from "./row-cues";

/**
 * "Can I take this, and where is it in the plan."
 *
 * A span and not a button: the cue is a READING of the queue and this list may never write
 * one (design/queue.md, "Presentation sort is not the queue"). Making it clickable would
 * advertise an affordance that does not and must not exist here.
 */
export function PickupCue({ cue, compact = false }: { cue: RowPickupCue; compact?: boolean }) {
  const { glyph } = ROW_CUE_PRESENTATION[cue.state];
  const sentence = rowCueSentence(cue);
  const short = rowCueShort(cue, compact);

  return (
    <span
      className="staple-row-cue"
      data-testid="row-pickup-cue"
      data-pickup-cue={cue.state}
      // The number is on the element rather than only in the text, so a test and a
      // stylesheet can both ask "which number is this" without parsing a sentence.
      data-cue-position={cue.position ?? undefined}
      data-cue-scope={cue.position === null ? undefined : cue.scope}
      title={sentence}
    >
      <span aria-hidden="true">{glyph}</span>
      {short ? <span aria-hidden="true">{short}</span> : null}
      {/* The glyph and the short form are decoration; THIS is the cue. */}
      <span className="sr-only">{sentence}</span>
    </span>
  );
}

/**
 * "And it was committed to this."
 *
 * A button, because unlike the pickup cue this one GOES somewhere: the Milestones view, with
 * this milestone focused. `stopPropagation` is what keeps "the marker opens the milestone,
 * the rest of the row opens the task" true without a second rule for it — the same bargain
 * the breadcrumb chip and the chevron already make one element to the left.
 *
 * The identifier is NOT printed. A milestone reference on every row of a milestone's worth
 * of work is the badge wall the ticket exists to avoid; the glyph says "there is a
 * commitment here" and the tooltip and the accessible name say which one.
 */
/**
 * The phone's pickup cue: one word in a pill, or nothing. See `rowCuePill`.
 */
/**
 * The desktop row's pickup cue: the phone's plain pill ("Next", "Queued") after the title
 * when there is one, and in every state the full sentence for a screen reader and the
 * tooltip. Never the marks (`·`, `▸`, `#2`) the desktop row used to put before the title.
 */
export function DeskPickupCue({ cue }: { cue: RowPickupCue }) {
  const pill = rowCuePill(cue);
  const sentence = rowCueSentence(cue);
  return (
    <span
      className="staple-row-cue"
      data-testid="row-pickup-cue"
      data-pickup-cue={cue.state}
      data-pickup-pill={pill ? pill.toLowerCase() : undefined}
      data-cue-position={cue.position ?? undefined}
      data-cue-scope={cue.position === null ? undefined : cue.scope}
      data-desk-cue=""
      title={sentence}
    >
      {pill ? <span aria-hidden="true">{pill}</span> : null}
      <span className="sr-only">{sentence}</span>
    </span>
  );
}

export function PickupPill({ cue }: { cue: RowPickupCue }) {
  const pill = rowCuePill(cue);
  if (!pill) return null;
  return (
    <span
      className="staple-row-pickup-pill"
      data-testid="row-pickup-pill"
      data-pickup-pill={pill.toLowerCase()}
      data-pickup-cue={cue.state}
      title={rowCueSentence(cue)}
    >
      <span aria-hidden="true">{pill}</span>
      <span className="sr-only">{rowCueSentence(cue)}</span>
    </span>
  );
}

/** A quiet diamond in the phone row’s secondary metadata; tap reveals the full name. */
export function HorizonCompactChip({ cue, onOpen }: { cue: RowMilestoneCue; onOpen?: (identifier: string) => void }) {
  const [open, setOpen] = useState(false);
  const name = cue.title ?? cue.identifier;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="staple-row-horizon-indicator"
          data-horizon-indicator={cue.identifier}
          aria-label={`On horizon ${cue.identifier}: ${name} — tap for the full name`}
          onClick={(event) => event.stopPropagation()}
        >
          <span aria-hidden="true">{MILESTONE_CUE_GLYPH}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-auto max-w-[calc(100vw-2rem)] p-2 text-label" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center gap-2">
          <span>
            <span aria-hidden="true">{MILESTONE_CUE_GLYPH} </span>
            {name}
          </span>
          {onOpen ? (
            <button type="button" className="text-caption text-primary underline-offset-2 hover:underline" onClick={() => onOpen(cue.identifier)}>
              Open
            </button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function MilestoneCue({
  cue,
  onOpen,
  chip = false,
}: {
  cue: RowMilestoneCue;
  onOpen?: (identifier: string) => void;
  /** The desktop row: a calm chip naming the milestone, in the cue cluster. */
  chip?: boolean;
}) {
  const sentence = milestoneCueSentence(cue.identifier, cue.title, cue.horizon);
  if (chip) {
    return (
      <button
        type="button"
        className="staple-row-milestone-chip"
        data-testid="row-milestone-cue"
        data-milestone={cue.identifier}
        data-horizon-chip={cue.horizon ? cue.identifier : undefined}
        title={sentence}
        aria-label={sentence}
        onClick={(event) => {
          event.stopPropagation();
          onOpen?.(cue.identifier);
        }}
      >
        {cue.horizon ? (
          <span aria-hidden="true" className="staple-row-horizon-glyph">
            {MILESTONE_CUE_GLYPH}
          </span>
        ) : (
          <Milestone aria-hidden="true" focusable="false" />
        )}
        <span className="staple-row-milestone-name">{cue.title ?? cue.identifier}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      className="staple-row-milestone"
      data-testid="row-milestone-cue"
      data-milestone={cue.identifier}
      data-horizon-chip={cue.horizon ? cue.identifier : undefined}
      title={sentence}
      aria-label={sentence}
      onClick={(event) => {
        event.stopPropagation();
        onOpen?.(cue.identifier);
      }}
    >
      <span aria-hidden="true">{MILESTONE_CUE_GLYPH}</span>
    </button>
  );
}

// ---------------------------------------------------------------- the unified workflow's two axes

/**
 * THE HORIZON, ON ITS OWN AXIS (unified workflow): `◇ Now`, plain text in the tertiary colour,
 * no border, so it can never be mistaken for the milestone chip beside it. A button, because it
 * goes to the horizon. `glyph` is the 480 to 767px row, where only the ◇ is drawn before the title.
 */
export function HorizonCue({ cue, onOpen, glyph = false }: { cue: RowMilestoneCue; onOpen?: (identifier: string) => void; glyph?: boolean }) {
  const name = cue.title ?? cue.identifier;
  return (
    <button
      type="button"
      className={glyph ? "staple-row-milestone" : "staple-row-horizon-cue"}
      data-testid="row-horizon-cue"
      data-horizon-chip={cue.identifier}
      title={milestoneCueSentence(cue.identifier, cue.title, true)}
      aria-label={horizonCueLabel(cue)}
      onClick={(event) => {
        event.stopPropagation();
        onOpen?.(cue.identifier);
      }}
    >
      <span aria-hidden="true" className="staple-row-horizon-glyph">
        {MILESTONE_CUE_GLYPH}
      </span>
      {glyph ? null : <span className="staple-row-milestone-name">{name}</span>}
    </button>
  );
}

/**
 * THE MILESTONE, ON ITS OWN AXIS (unified workflow): the signpost in a bordered chip, naming the
 * nearest milestone, `+1` when the row is in more. `glyph` is the 480 to 767px row: the signpost
 * alone before the title, the names in the tooltip and the accessible name.
 */
export function MilestoneChip({
  cue,
  others = [],
  onOpen,
  glyph = false,
}: {
  cue: RowMilestoneCue;
  others?: readonly RowMilestone[];
  onOpen?: (identifier: string) => void;
  glyph?: boolean;
}) {
  const label = milestoneChipLabel(cue, others);
  return (
    <button
      type="button"
      className={glyph ? "staple-row-milestone" : "staple-row-signpost-chip"}
      data-testid="row-milestone-cue"
      data-milestone={cue.identifier}
      data-milestone-more={others.length > 0 ? others.length : undefined}
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        onOpen?.(cue.identifier);
      }}
    >
      <Milestone aria-hidden="true" focusable="false" className="staple-row-signpost-icon" />
      {glyph ? null : <span className="staple-row-milestone-name">{cue.title ?? cue.identifier}</span>}
      {!glyph && others.length > 0 ? <span aria-hidden="true" className="staple-row-milestone-more">+{others.length}</span> : null}
    </button>
  );
}

/**
 * The phone's two axes in ONE slot: the ◇ and the signpost side by side in the 28px indicator the
 * horizon alone had, so the row keeps its width for the title. A tap names each, with its own Open.
 */
export function AxesCompactChip({
  horizon,
  milestone,
  others = [],
  onOpenHorizon,
  onOpenMilestone,
}: {
  horizon: RowMilestoneCue | null;
  milestone: RowMilestoneCue | null;
  others?: readonly RowMilestone[];
  onOpenHorizon?: (identifier: string) => void;
  onOpenMilestone?: (identifier: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!horizon && !milestone) return null;
  const said = [horizon ? horizonCueLabel(horizon) : null, milestone ? milestoneChipLabel(milestone, others) : null].filter(Boolean).join("; ");
  const line = (glyph: ReactNode, name: string, go: (() => void) | undefined) => (
    <div className="flex items-center gap-2">
      <span className="flex min-w-0 items-center gap-1">
        {glyph}
        <span className="min-w-0">{name}</span>
      </span>
      {go ? (
        <button type="button" className="text-caption text-primary underline-offset-2 hover:underline" onClick={go}>
          Open
        </button>
      ) : null}
    </div>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="staple-row-horizon-indicator staple-row-axes-indicator"
          data-horizon-indicator={horizon?.identifier}
          data-milestone-indicator={milestone?.identifier}
          aria-label={`${said} — tap for the full name`}
          onClick={(event) => event.stopPropagation()}
        >
          {horizon ? <span aria-hidden="true">{MILESTONE_CUE_GLYPH}</span> : null}
          {milestone ? <Milestone aria-hidden="true" focusable="false" className="staple-row-signpost-icon" /> : null}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-auto max-w-[calc(100vw-2rem)] flex-col gap-1.5 p-2 text-label" onClick={(event) => event.stopPropagation()}>
        {horizon ? line(<span aria-hidden="true">{MILESTONE_CUE_GLYPH}</span>, horizon.title ?? horizon.identifier, onOpenHorizon ? () => onOpenHorizon(horizon.identifier) : undefined) : null}
        {milestone
          ? line(
              <Milestone aria-hidden="true" focusable="false" className="size-3 shrink-0" />,
              [milestone.title ?? milestone.identifier, ...others.map((other) => other.title || other.identifier)].join(", "),
              onOpenMilestone ? () => onOpenMilestone(milestone.identifier) : undefined,
            )
          : null}
      </PopoverContent>
    </Popover>
  );
}

/**
 * Where the row stands in its flow: the workflow icon, the stage, its place (`Review 3/4`), the
 * person's icon and the accent colour when the stage is yours. Drawn only for a row that carries a
 * stage, which no row does until Flows sends one. Hover or focus opens its card (DESIGN-SPEC §6.7):
 * the flow and its version, its stages with this one marked, the gate to leave it, the round and
 * the time in the stage, each only when Flows sends it. A click or a tap pins the card.
 */
export function FlowStageCue({ stage }: { stage: RowFlowStage }) {
  const label = flowStageLabel(stage);
  return (
    <LinkHoverCard
      className="staple-row-flow-stage"
      data-testid="row-flow-stage"
      data-flow-stage={stage.name}
      data-flow-yours={stage.yours ? "" : undefined}
      title={label}
      aria-label={label}
      cardLabel={`${stage.flow} stage`}
      contentClassName="w-[320px]"
      card={() => <FlowStageCard stage={stage} />}
    >
      {stage.yours ? <UserRound aria-hidden="true" focusable="false" /> : <Workflow aria-hidden="true" focusable="false" />}
      <span aria-hidden="true" className="staple-row-milestone-name">
        {stage.name} <span className="staple-row-flow-position">{stage.position}/{stage.count}</span>
      </span>
    </LinkHoverCard>
  );
}

/** The stage's card: what Flows sent about it, and nothing it did not. */
export function FlowStageCard({ stage, now = Date.now() }: { stage: RowFlowStage; now?: number }) {
  const card = flowStageCard(stage, now);
  return (
    <div className="flex flex-col gap-2 text-label" data-flow-stage-card="">
      <p className="m-0 flex items-center gap-1.5 font-medium text-foreground">
        <Workflow aria-hidden="true" focusable="false" className="size-3.5 shrink-0 text-text-tertiary" />
        <span className="min-w-0 truncate">{card.title}</span>
      </p>
      <p className="m-0 text-text-secondary">{card.position}</p>
      {card.stages.length > 0 ? (
        <ol aria-label="Stages" className="m-0 flex list-none gap-1 p-0" data-flow-stages="">
          {card.stages.map((name, index) => (
            <li
              key={`${index}:${name}`}
              aria-current={index + 1 === stage.position ? "step" : undefined}
              className={cn(
                "min-w-0 flex-1 truncate rounded-[4px] border px-1.5 py-0.5 text-center text-caption",
                index + 1 === stage.position ? "border-foreground font-medium text-foreground" : "text-text-tertiary",
              )}
            >
              {name}
            </li>
          ))}
        </ol>
      ) : null}
      {card.gate ? <p className="m-0 text-text-secondary">{card.gate}</p> : null}
      {card.foot ? <p className="m-0 text-caption text-text-tertiary tabular-nums">{card.foot}</p> : null}
    </div>
  );
}
