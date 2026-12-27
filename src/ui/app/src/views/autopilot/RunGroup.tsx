/**
 * ONE MILESTONE, SEVERAL RUNS (DESIGN-SPEC §4.12, board 9-07): the live runs working one
 * milestone across the workspaces on this computer, read as one group.
 *
 *   head            the milestone, Pause all and Stop all, the group's state, the workspaces
 *                   it spans, what the runs cover, who started it, and each workspace's
 *                   `Overlaps: warn|hold` when they differ
 *   absent          a workspace the milestone needs that this computer cannot read: named,
 *                   never read as done
 *   the runs        titled with the group's state (Working now, Waiting, Paused, Stopping), one
 *                   row per run, in stream order: what each is on, for how long, and whether it
 *                   is speculative or overlaps another ticket; with no ticket, its own state
 *   Overlap panel   OverlapPanel.tsx
 *   tiles           Done, At work, Ready, Held by the graph, In review, Time
 *   Tickets taken   every take of every run, oldest first; Speculative stays on a ticket built
 *                   against an agreed contract even once its producer is done
 *   Up next         ready tickets in pickup order, then `Held by the graph · N` with each reason
 *
 * Every fact is the server's (`/api/runs`: `groups`, and the runs themselves for their states);
 * ./run-group-text.ts words it.
 */
import { Check, ChevronLeft, ChevronRight, Info, Pause, Square, X } from "lucide-react";
import { useState } from "react";
import { GuardRefusal } from "@/components/GuardRefusal";
import { RunStatePill } from "@/components/autopilot/RunParts";
import { Button } from "@/components/ui/button";
import { milestoneDoing } from "@/lib/nav-status";
import { clockText, durationText } from "@/lib/run-text";
import { useRuns } from "@/lib/runs";
import type { GroupedRun, MilestoneRunGroup, OverlapDecisionInput, RunEntry } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "@/settings/form/ConfirmDialog";
import { AgentBadge, BlockHeading, GroupTicketChip, OverlapCue, OverlapsTag, RunDot, SpeculativeCue, WorkspaceTile } from "./autopilot-parts";
import { timeOfDay } from "./autopilot-text";
import { decideAndRefresh, pauseGroupAndRefresh, stopGroupAndRefresh, usePendingAct } from "./group-actions";
import { OverlapPanel } from "./OverlapPanel";
import {
  PANEL_WORD,
  absentNote,
  andList,
  groupPill,
  groupTiles,
  groupTitle,
  heldByGraphLabel,
  idleText,
  panelTitle,
  secondsText,
  speculativeTitle,
  startedLine,
  streamOrder,
  takenInOrder,
  takenOutcome,
} from "./run-group-text";

type OpenTicket = (workspace: string, ref: string) => void;

const EYEBROW = "m-0 flex items-center gap-2 text-caption font-semibold tracking-[0.02em] text-text-tertiary uppercase";

/** The copy of the Stop all confirm. */
export function stopAllCopy(group: Pick<MilestoneRunGroup, "milestone" | "runs">): { title: string; description: string } {
  const n = group.runs.length;
  return {
    title: `Stop every run on ${groupTitle(group)}?`,
    description:
      `${n === 1 ? "The run takes" : `All ${n} runs take`} no more tickets, in every workspace. A ticket being worked now is ended and goes back to its queue. ` +
      "A stopped run cannot be resumed; an agent has to start a new one.",
  };
}

function GroupControls({ group }: { group: MilestoneRunGroup }) {
  const { refresh } = useRuns();
  const act = usePendingAct();
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState("");
  const copy = stopAllCopy(group);
  const paused = group.state === "paused";
  const noteId = `group-stop-note-${group.groupKey}`;
  return (
    <div className="order-3 flex flex-wrap gap-2 @min-[900px]/auto:order-none" data-run-controls="">
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-group-pause=""
        disabled={act.pending !== null || paused}
        title={paused ? "Every run is paused. Resume each from its own run." : undefined}
        onClick={() => void act.run("pause", () => pauseGroupAndRefresh(group, refresh))}
        className="pointer-coarse:h-11 @max-[900px]/auto:h-10 @max-[900px]/auto:flex-1"
      >
        <Pause aria-hidden className="size-3" />
        {act.pending === "pause" ? "Pausing…" : "Pause all"}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-group-stop=""
        disabled={act.pending !== null}
        onClick={() => {
          act.clear();
          setConfirming(true);
        }}
        className="text-[var(--plain-risk-fg)] hover:text-[var(--plain-risk-fg)] pointer-coarse:h-11 @max-[900px]/auto:h-10 @max-[900px]/auto:flex-1"
      >
        <Square aria-hidden className="size-3" fill="currentColor" />
        {act.pending === "stop" ? "Stopping…" : "Stop all"}
      </Button>
      {act.refusal ? <GuardRefusal refusal={act.refusal} onDismiss={act.clear} className="mt-2 basis-full" /> : null}
      <ConfirmDialog
        open={confirming}
        title={copy.title}
        description={copy.description}
        confirmLabel="Stop all runs"
        cancelLabel="Keep them running"
        destructive
        busy={act.pending === "stop"}
        onConfirm={() =>
          void act.run("stop", () => stopGroupAndRefresh(group, refresh, note)).then((done) => {
            setConfirming(false);
            if (done) setNote("");
          })
        }
        onCancel={() => setConfirming(false)}
      >
        <label htmlFor={noteId} className="mt-3 block text-label font-medium text-text-secondary">
          Why? <span className="font-normal text-text-tertiary">(optional, kept with each run)</span>
        </label>
        <textarea
          id={noteId}
          data-group-stop-note=""
          value={note}
          onChange={(event) => setNote(event.target.value)}
          rows={2}
          className="mt-1 w-full rounded-md border border-input bg-field px-3 py-2 text-body outline-none placeholder:text-text-tertiary focus-visible:border-ring max-md:text-[16px]"
        />
      </ConfirmDialog>
    </div>
  );
}

function Header({ group, open, now }: { group: MilestoneRunGroup; open?: OpenTicket; now: Date }) {
  const pill = groupPill(group, useRuns().live);
  const owner = group.milestone.ownerWorkspace;
  const sep = (
    <span aria-hidden className="text-border-strong">
      ·
    </span>
  );
  return (
    <header className="grid grid-cols-[minmax(0,1fr)] items-start gap-x-4 gap-y-1.5 @min-[900px]/auto:grid-cols-[minmax(0,1fr)_auto]">
      <h2 tabIndex={-1} data-run-title="" className="m-0 rounded-sm text-[18px] leading-6 font-semibold tracking-[-0.01em] text-foreground text-pretty wrap-anywhere outline-none focus-ring">
        {groupTitle(group)}
      </h2>
      <GroupControls group={group} />
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-label text-text-secondary @min-[900px]/auto:col-span-full" data-run-meta="">
        <RunStatePill text={pill.text} tone={pill.tone} />
        <span className="inline-flex min-w-0 items-center gap-1.5" data-group-milestone="">
          <span>Milestone</span>
          {group.milestone.identifier ? (
            <GroupTicketChip workspace={owner ?? group.workspaces[0]?.slug ?? ""} identifier={group.milestone.identifier} onOpen={owner ? open : undefined} className="ml-0" />
          ) : null}
        </span>
        <span className="inline-flex min-w-0 flex-wrap items-center gap-2" data-group-across="">
          {sep}
          <span>across</span>
          {group.workspaces.map((ws) => (
            <WorkspaceTile key={ws.slug} workspace={ws.slug} named />
          ))}
        </span>
        <span className="inline-flex min-w-0 items-center gap-2.5">
          {sep}
          <span data-group-scope="">{group.scopeSummary}</span>
        </span>
        <span className="inline-flex min-w-0 items-center gap-2.5">
          {sep}
          <span data-group-started="">{startedLine(group, now)}</span>
        </span>
        <span className="inline-flex flex-wrap items-center gap-1.5" data-group-policies="">
          {group.overlapPoliciesDiffer
            ? group.workspaces.map((ws) => <OverlapsTag key={ws.slug} policy={ws.overlapPolicy} workspace={ws.slug} />)
            : group.workspaces[0]
              ? <OverlapsTag policy={group.workspaces[0].overlapPolicy} />
              : null}
        </span>
      </div>
    </header>
  );
}

function AbsentWorkspaces({ group }: { group: MilestoneRunGroup }) {
  if (group.absentWorkspaces.length === 0) return null;
  return (
    <section role="note" aria-label="Workspaces not on this computer" data-group-absent="" className="flex flex-col gap-1 rounded-xl border bg-surface-sunken px-4 py-3">
      {group.absentWorkspaces.map((absent) => (
        <p key={absent.repositoryId} className="m-0 flex items-start gap-2 text-body text-text-secondary" data-absent-workspace={absent.slug ?? absent.repositoryId}>
          <Info aria-hidden className="mt-[3px] size-3.5 shrink-0 text-text-tertiary" />
          <span>{absentNote(absent)}</span>
        </p>
      ))}
    </section>
  );
}

function WorkingRow({ run, entry, open, onOpenRun }: { run: GroupedRun; /** The run as the page read it; absent when it is in a workspace the page does not read. */ entry?: RunEntry; open?: OpenTicket; onOpenRun?: (runId: string) => void }) {
  const ticket = run.currentTicket;
  const streamWorkspace = run.stream?.workspace ?? run.workspace;
  return (
    <li
      data-group-run={run.runId}
      className="grid min-h-[38px] grid-cols-[minmax(0,9rem)_minmax(0,8rem)_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-b px-3.5 py-1.5 last:border-b-0 @max-[900px]/auto:grid-cols-[minmax(0,1fr)_auto]"
    >
      <span className="flex min-w-0 items-center gap-1.5 text-label text-text-secondary" data-group-stream={run.stream?.key ?? ""}>
        <WorkspaceTile workspace={streamWorkspace} />
        <span className="truncate">{run.stream?.name ?? streamWorkspace}</span>
      </span>
      <span className="flex min-w-0 items-center @max-[900px]/auto:justify-self-end">
        {onOpenRun ? (
          <button type="button" data-group-open-run={run.runId} title="Open this run" onClick={() => onOpenRun(run.runId)} className="focus-ring -mx-1 min-w-0 rounded-sm px-1 hover:bg-surface-hover pointer-coarse:min-h-11">
            <AgentBadge agent={run.actor} />
          </button>
        ) : (
          <AgentBadge agent={run.actor} />
        )}
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-1.5 @max-[900px]/auto:col-span-full">
        {ticket ? (
          <>
            <GroupTicketChip workspace={run.workspace} identifier={ticket.identifier} title={ticket.title} onOpen={open} className="max-w-[min(100%,28rem)]" />
            {ticket.speculative?.length ? <SpeculativeCue title={speculativeTitle(ticket.speculative)} /> : null}
            {ticket.overlaps.map((overlap) => (
              <OverlapCue key={overlap.pairKey} text={`Overlaps ${overlap.otherRef}`} title={overlap.files.join(", ")} />
            ))}
          </>
        ) : (
          <span className="text-body text-text-tertiary" data-group-idle="">
            {idleText(run, entry)}
          </span>
        )}
      </span>
      <span className="text-right text-label whitespace-nowrap text-text-tertiary tabular-nums @max-[900px]/auto:hidden" title="How long it has held the ticket">
        {ticket ? secondsText(ticket.heldSeconds) : ""}
      </span>
    </li>
  );
}

function WorkingNow({ group, open, onOpenRun }: { group: MilestoneRunGroup; open?: OpenTicket; onOpenRun?: (runId: string) => void }) {
  const { live } = useRuns();
  const { state, tone } = milestoneDoing(group, live);
  return (
    <section data-group-working="" aria-label={PANEL_WORD[state]} className="flex flex-col gap-2 rounded-xl border bg-surface-sunken pt-3">
      <p className={cn(EYEBROW, "px-4")}>
        <RunDot tone={tone} pulse={tone === "ok"} />
        <span>{panelTitle(state, group.runs.length)}</span>
      </p>
      <ul className="m-0 list-none p-0">
        {streamOrder(group.runs).map((run) => (
          <WorkingRow key={run.runId} run={run} entry={live.find((entry) => entry.run.id === run.runId)} open={open} onOpenRun={onOpenRun} />
        ))}
      </ul>
    </section>
  );
}

function Tiles({ group }: { group: MilestoneRunGroup }) {
  return (
    <div data-group-tiles="" className="overflow-hidden rounded-xl border">
      <dl className="m-0 -mr-px -mb-px grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] @max-[900px]/auto:grid-cols-2">
        {groupTiles(group.tiles).map((tile) => (
          <div key={tile.key} data-group-tile={tile.key} className="flex min-w-0 flex-col gap-1 border-r border-b px-4 py-3">
            <dt className="text-caption text-text-tertiary">{tile.label}</dt>
            <dd className="m-0 text-[20px] leading-6 font-semibold tracking-[-0.01em] text-foreground tabular-nums">
              {tile.value}
              {tile.of ? <small className="text-label font-normal tracking-normal text-text-tertiary">{tile.of}</small> : null}
            </dd>
            {tile.note ? <dd className="m-0 truncate text-label text-text-tertiary" title={tile.note}>{tile.note}</dd> : null}
          </div>
        ))}
      </dl>
    </div>
  );
}

const MARK_STYLE = {
  done: { color: "var(--plain-ok-fg)", backgroundColor: "var(--plain-ok-bg)", boxShadow: "inset 0 0 0 1px var(--plain-ok-border)" },
  failed: { color: "var(--plain-risk-fg)", backgroundColor: "var(--plain-risk-bg)", boxShadow: "inset 0 0 0 1px var(--plain-risk-border)" },
  open: { backgroundColor: "var(--card)", boxShadow: "inset 0 0 0 1.5px var(--status-task-in_progress)" },
} as const;

function TicketsTaken({ group, open, now }: { group: MilestoneRunGroup; open?: OpenTicket; now: Date }) {
  const taken = takenInOrder(group.ticketsTaken);
  return (
    <section aria-label="Tickets taken" data-group-taken="">
      <BlockHeading count={taken.length ? String(taken.length) : undefined}>Tickets taken</BlockHeading>
      {taken.length === 0 ? (
        <p className="m-0 text-body text-text-tertiary">No run has taken a ticket yet.</p>
      ) : (
        <ol className="m-0 list-none overflow-hidden rounded-xl border p-0">
          {taken.map((ticket) => {
            const outcome = takenOutcome(ticket);
            return (
              <li
                key={`${ticket.runId}/${ticket.seq}`}
                data-group-ticket={ticket.identifier}
                data-outcome={outcome.key}
                className="grid min-h-[38px] grid-cols-[22px_18px_minmax(0,1fr)_auto_auto_44px_44px] items-center gap-x-2.5 border-b px-3.5 last:border-b-0 @max-[900px]/auto:grid-cols-[18px_minmax(0,1fr)_auto] @max-[900px]/auto:py-2"
              >
                <span className="text-right text-caption text-text-tertiary tabular-nums @max-[900px]/auto:hidden">{ticket.seq}</span>
                <span title={outcome.word} className="inline-flex size-[18px] items-center justify-center rounded-full" style={MARK_STYLE[outcome.key]}>
                  {outcome.key === "done" ? <Check aria-hidden className="size-3" strokeWidth={2.5} /> : null}
                  {outcome.key === "failed" ? <X aria-hidden className="size-3" strokeWidth={2.5} /> : null}
                  {outcome.key === "open" ? <span aria-hidden className="block size-1.5 rounded-full bg-[var(--status-task-in_progress)]" /> : null}
                </span>
                <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <GroupTicketChip workspace={ticket.workspace} identifier={ticket.identifier} title={ticket.title} onOpen={open} className="max-w-[min(100%,28rem)]" />
                  {ticket.speculative?.length ? <SpeculativeCue title={speculativeTitle(ticket.speculative)} /> : null}
                </span>
                <span className="@max-[900px]/auto:hidden">
                  <AgentBadge agent={ticket.actor} />
                </span>
                <span className="text-right text-label whitespace-nowrap text-text-secondary @max-[900px]/auto:col-start-2 @max-[900px]/auto:text-left">{outcome.word}</span>
                <span title="How long the run held it" className="text-right text-label whitespace-nowrap text-text-tertiary tabular-nums @max-[900px]/auto:col-start-3 @max-[900px]/auto:row-start-1">
                  {durationText(ticket.takenAt, ticket.recordedAt, now)}
                </span>
                <time dateTime={ticket.takenAt} title={`Taken ${clockText(ticket.takenAt, now)}`} className="text-right text-label text-text-tertiary tabular-nums @max-[900px]/auto:hidden">
                  {timeOfDay(ticket.takenAt)}
                </time>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** Up next, then the collapsed `Held by the graph · N` (`heldOpen` opens it first, for a test or a link). */
export function GroupUpNext({ group, open, heldOpen: initiallyOpen = false }: { group: MilestoneRunGroup; open?: OpenTicket; heldOpen?: boolean }) {
  const [heldOpen, setHeldOpen] = useState(initiallyOpen);
  if (group.upNext.length === 0 && group.heldByGraph.length === 0) return null;
  return (
    <section aria-label="Up next" data-group-next="">
      <BlockHeading count="in pickup order">Up next</BlockHeading>
      <ol className="m-0 list-none overflow-hidden rounded-xl border p-0">
        {group.upNext.map((row, index) => (
          <li key={`${row.workspace}/${row.issueId}`} data-group-next-row={row.identifier} className="grid min-h-[34px] grid-cols-[22px_minmax(0,1fr)] items-center gap-x-2.5 border-b px-3.5 last:border-b-0">
            <span className="text-right text-caption text-text-tertiary tabular-nums">{index + 1}</span>
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <WorkspaceTile workspace={row.workspace} />
              <GroupTicketChip workspace={row.workspace} identifier={row.identifier} title={row.title} onOpen={open} className="max-w-[min(100%,28rem)]" />
              {row.speculative?.length ? <SpeculativeCue title={speculativeTitle(row.speculative)} /> : null}
              {row.overlap ? <OverlapCue text={`Overlaps ${andList(row.overlap.others)}`} title={row.overlap.files.join(", ")} /> : null}
            </span>
          </li>
        ))}
        {group.heldByGraph.length > 0 ? (
          <li className="border-b bg-surface-sunken last:border-b-0">
            <button
              type="button"
              data-group-held-toggle=""
              aria-expanded={heldOpen}
              onClick={() => setHeldOpen((was) => !was)}
              className="focus-ring flex min-h-[34px] w-full items-center gap-1.5 px-3.5 text-left text-label font-medium text-text-secondary hover:text-foreground pointer-coarse:min-h-11"
            >
              <ChevronRight aria-hidden className={cn("size-3.5 transition-transform", heldOpen && "rotate-90")} />
              {heldByGraphLabel(group.heldByGraph.length)}
            </button>
            {heldOpen ? (
              <ul data-group-held="" className="m-0 list-none border-t p-0">
                {group.heldByGraph.map((held) => (
                  <li key={`${held.workspace}/${held.issueId}`} data-group-held-row={held.identifier} data-held-kind={held.kind} className="flex min-h-[32px] flex-wrap items-center gap-x-2 gap-y-0.5 px-3.5 py-1">
                    <WorkspaceTile workspace={held.workspace} />
                    <GroupTicketChip workspace={held.workspace} identifier={held.identifier} title={held.title} onOpen={open} className="max-w-[min(100%,22rem)]" />
                    <span className={cn("text-label", held.kind === "overlap" || held.kind === "deferred" ? "text-[var(--plain-tight-fg)]" : "text-text-tertiary")}>{held.reason}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ) : null}
      </ol>
    </section>
  );
}

export function RunGroup({
  group,
  onOpenTicket,
  onOpenRun,
  onBack,
  now,
  onDecide,
}: {
  group: MilestoneRunGroup;
  onOpenTicket?: OpenTicket;
  /** Open one run of the group on its own (to resume it, or read it whole). */
  onOpenRun?: (runId: string) => void;
  onBack: () => void;
  now: Date;
  /** Records a Defer or Proceed; by default the real request, then a refresh. */
  onDecide?: (payload: OverlapDecisionInput) => Promise<void>;
}) {
  const { refresh } = useRuns();
  const decide = onDecide ?? ((payload: OverlapDecisionInput) => decideAndRefresh(payload, refresh));
  return (
    <article data-run-group={group.groupKey} aria-label={groupTitle(group)} className="flex flex-col gap-4 px-4 pt-3 pb-8 @min-[900px]/auto:gap-5 @min-[900px]/auto:px-7 @min-[900px]/auto:pt-5 @min-[900px]/auto:pb-10">
      <button
        type="button"
        data-run-back=""
        onClick={onBack}
        className="focus-ring -mb-2 -ml-1.5 inline-flex h-8 items-center gap-1 self-start rounded-md px-1.5 text-body text-text-secondary hover:bg-surface-hover hover:text-foreground pointer-coarse:h-11 @min-[900px]/auto:hidden"
      >
        <ChevronLeft aria-hidden className="size-4" />
        All runs
      </button>
      <Header group={group} open={onOpenTicket} now={now} />
      <AbsentWorkspaces group={group} />
      <WorkingNow group={group} open={onOpenTicket} onOpenRun={onOpenRun} />
      <OverlapPanel group={group} onOpenTicket={onOpenTicket} onDecide={decide} />
      <Tiles group={group} />
      <TicketsTaken group={group} open={onOpenTicket} now={now} />
      <GroupUpNext group={group} open={onOpenTicket} />
    </article>
  );
}
