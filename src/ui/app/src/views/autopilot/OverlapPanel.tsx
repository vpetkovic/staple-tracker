/**
 * THE OVERLAP PANEL (DESIGN-SPEC §4.12, board 9-07): under Working now, what a run's
 * tickets are doing to the same files. Amber, because a person may want to step in.
 *
 *   warn  two live tickets are changing a file: both keep working. Each side can be Deferred
 *         (its agent releases the ticket at its next handoff and it waits until the other is
 *         done), or the pair let Proceed anyway (the row leaves the Inbox and does not return).
 *   hold  a ready ticket would change a file a live claim is changing, so no run took it. Take
 *         it anyway records Proceed for the pair, so a run can take it.
 *
 * Branches this computer could not check get a quiet note even if no overlap was found.
 */
import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { GuardRefusal } from "@/components/GuardRefusal";
import { Button } from "@/components/ui/button";
import type { GroupedOverlap, HeldBeforeTake, MilestoneRunGroup, OverlapDecisionInput } from "@/lib/types";
import { cn } from "@/lib/utils";
import { AgentBadge, GroupTicketChip, OverlapsTag } from "./autopilot-parts";
import { usePendingAct } from "./group-actions";
import {
  candidateNote,
  DEFER_CAPTION,
  deferPayload,
  heldBody,
  heldFoot,
  overlapHeading,
  overlapProvenanceLine,
  proceedPayload,
  sideProvenance,
  takeAnywayPayload,
} from "./run-group-text";

type OpenTicket = (workspace: string, ref: string) => void;
type Decide = (payload: OverlapDecisionInput) => Promise<void>;

const CARD = "flex flex-col gap-2.5 rounded-xl border border-[var(--warn-ground-border)] bg-[var(--warn-ground)] px-4 py-3.5";

function Files({ files }: { files: readonly string[] }) {
  return (
    <ul aria-label="Files" className="m-0 flex list-none flex-col gap-0.5 p-0">
      {files.map((file) => (
        <li key={file} data-overlap-file={file} className="font-mono text-label wrap-anywhere text-foreground">
          {file}
        </li>
      ))}
    </ul>
  );
}

function Heading({ children, aside }: { children: string; aside?: ReactNode }) {
  return (
    <p className="m-0 flex items-center gap-2 text-body font-semibold text-[var(--plain-tight-fg)]">
      <TriangleAlert aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">{children}</span>
      {aside}
    </p>
  );
}

function SideRow({ children }: { children: ReactNode }) {
  return <li className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--warn-ground-border)] pt-2 first:border-t-0 first:pt-0">{children}</li>;
}

export function WarnOverlapCard({ overlap, onOpenTicket, onDecide }: { overlap: GroupedOverlap; onOpenTicket?: OpenTicket; onDecide: Decide }) {
  const act = usePendingAct();
  const busy = act.pending !== null;
  return (
    <section role="region" aria-label={overlapHeading(overlap.files)} data-overlap-card="warn" data-pair={overlap.pairKey} className={CARD}>
      <Heading>{overlapHeading(overlap.files)}</Heading>
      <Files files={overlap.files} />
      <p className="m-0 text-label text-text-secondary" data-overlap-provenance="">
        {overlapProvenanceLine(overlap)}
      </p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {overlap.tickets.map((side, index) => {
          const which = index as 0 | 1;
          const provenance = sideProvenance(overlap, which);
          return (
            <SideRow key={`${side.repositoryId}:${side.issueId}`}>
              <GroupTicketChip workspace={side.workspace} identifier={side.identifier} title={side.title} onOpen={onOpenTicket} className="flex-1 basis-48" />
              {side.agent ? <AgentBadge agent={side.agent} /> : null}
              {provenance ? <span className="text-label text-text-tertiary">{provenance}</span> : null}
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-overlap-defer={side.identifier}
                disabled={busy}
                aria-label={`Defer ${side.identifier}`}
                onClick={() => void act.run(`defer:${index}`, () => onDecide(deferPayload(overlap, which)))}
                className="pointer-coarse:h-11"
              >
                {act.pending === `defer:${index}` ? "Deferring…" : "Defer"}
              </Button>
            </SideRow>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-overlap-proceed=""
          disabled={busy}
          onClick={() => void act.run("proceed", () => onDecide(proceedPayload(overlap)))}
          className="pointer-coarse:h-11"
        >
          {act.pending === "proceed" ? "Recording…" : "Proceed anyway"}
        </Button>
        <span className="min-w-0 flex-1 basis-56 text-label text-text-tertiary">{DEFER_CAPTION}</span>
      </div>
      {act.refusal ? <GuardRefusal refusal={act.refusal} onDismiss={act.clear} /> : null}
    </section>
  );
}

export function HeldBeforeTakeCard({
  held,
  group,
  onOpenTicket,
  onDecide,
}: {
  held: HeldBeforeTake;
  group: Pick<MilestoneRunGroup, "workspaces">;
  onOpenTicket?: OpenTicket;
  onDecide: Decide;
}) {
  const act = usePendingAct();
  const payload = takeAnywayPayload(group, held);
  const note = candidateNote(held);
  return (
    <section role="region" aria-label="Held before the take" data-overlap-card="hold" data-pair={held.pairKey} className={CARD}>
      <Heading aside={<OverlapsTag policy="hold" />}>Held before the take</Heading>
      <p className="m-0 text-body text-foreground" data-held-body="">
        {heldBody(held)}
      </p>
      <Files files={held.files} />
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        <SideRow>
          <GroupTicketChip workspace={held.candidate.workspace} identifier={held.candidate.identifier} onOpen={onOpenTicket} className="flex-1 basis-48" />
          {note ? <span className="text-label text-text-tertiary" data-held-candidate-note="">{note}</span> : null}
        </SideRow>
        <SideRow>
          <GroupTicketChip workspace={held.liveClaim.workspace} identifier={held.liveClaim.identifier} onOpen={onOpenTicket} className="flex-1 basis-48" />
          {held.liveClaim.agent ? <AgentBadge agent={held.liveClaim.agent} /> : null}
          {held.liveClaim.branch ? <span className="text-label text-text-tertiary">branch {held.liveClaim.branch}</span> : null}
        </SideRow>
      </ul>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-overlap-take=""
          disabled={act.pending !== null || payload === null}
          onClick={() => payload && void act.run("take", () => onDecide(payload))}
          className="pointer-coarse:h-11"
        >
          {act.pending === "take" ? "Recording…" : "Take it anyway"}
        </Button>
        <span className="min-w-0 flex-1 basis-56 text-label text-text-tertiary">{heldFoot(held)}</span>
      </div>
      {act.refusal ? <GuardRefusal refusal={act.refusal} onDismiss={act.clear} /> : null}
    </section>
  );
}

/** Shared by a single run and a milestone group. */
export function OverlapPanel({
  group,
  onOpenTicket,
  onDecide,
  className,
}: {
  group: Pick<MilestoneRunGroup, "overlaps" | "heldBeforeTake" | "workspaces" | "uncheckedBranches">;
  onOpenTicket?: OpenTicket;
  onDecide: Decide;
  className?: string;
}) {
  if (group.overlaps.length === 0 && group.heldBeforeTake.length === 0 && !group.uncheckedBranches?.length) return null;
  return (
    <div data-overlap-panel="" className={cn("flex flex-col gap-3", className)}>
      {group.uncheckedBranches?.map(({ workspace, identifier, branch }) => (
        <p key={`${workspace}/${identifier}/${branch}`} className="m-0 text-label text-text-secondary wrap-anywhere">
          Not checked on this computer · {identifier} ({branch})
        </p>
      ))}
      {group.overlaps.map((overlap) => (
        <WarnOverlapCard key={overlap.pairKey} overlap={overlap} onOpenTicket={onOpenTicket} onDecide={onDecide} />
      ))}
      {group.heldBeforeTake.map((held) => (
        <HeldBeforeTakeCard key={`held:${held.pairKey}`} held={held} group={group} onOpenTicket={onOpenTicket} onDecide={onDecide} />
      ))}
    </div>
  );
}
