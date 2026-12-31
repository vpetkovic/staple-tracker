/**
 * Milestones across every workspace, and the page a workspace without milestones gets.
 *
 * ALL WORKSPACES. A milestone belongs to one workspace — its members, its order and its
 * revision live in one store — so editing one needs that workspace. Reading them does not.
 * This page is the Milestones outline, read-only: per workspace with milestones, a heading
 * strip with its name and counts, its open milestones drawn as the outline's section headers,
 * then its own Finished line. Workspaces with none are left out. Each header opens the
 * milestone page in the unified workflow. In the classic workflow it switches workspace
 * and lands on the milestone's section. Every milestone is listed,
 * whatever the header's Done toggle says, as on one workspace's page.
 *
 * MILESTONES NOT TURNED ON. A workspace whose vocabulary has no `milestone` kind cannot hold
 * milestones, and the store says so in a sentence written for the command line. Here it is a
 * plain sentence and one button that opens this workspace's kinds in Settings, where the kind
 * is added.
 */
import { Milestone, Settings2 } from "lucide-react";
import { useCallback, useId, useMemo, useState, type KeyboardEvent } from "react";
import { EmptyStateAction, EmptyState as PlainEmptyState, StaleLine } from "@/components/plain/States";
import { Button } from "@/components/ui/button";
import { AuthError, getMilestones, getQueue, getQueues } from "@/lib/api";
import { useOptionalSession, useSession } from "@/lib/session";
import { openRecordPage } from "@/lib/record-page";
import { unifiedWorkflowOn } from "@/lib/unified-workflow";
import { openMilestoneIn } from "./open-milestone";
import { openSettings } from "@/lib/shell-events";
import type { EffectiveQueueRow, MilestoneListRow, QueueView, WorkspaceRef } from "@/lib/types";
import { useIsDesk } from "@/lib/use-media";
import { useResource } from "@/lib/useStaple";
import { cn } from "@/lib/utils";
import { useElementWidth } from "@/views/plan/plan-parts";
import { ErrorState } from "@/views/ViewChrome";
import { projectedDue, shownState } from "./milestone-plain";
import { FINISHED_LINE, FINISHED_NAME, FinishedFacts, FinishedShelfButton, MilestoneGlyph, NoOpenMilestones, NothingShipped, QueuedMark } from "./milestone-parts";
import type { MilestonesLens } from "./milestones-lens";
import "@/styles/touch-reach.css";
import { MilestonesLensControl } from "./MilestonesLensControl";
import type { IndexLens } from "./MilestonesView";
import { MilestoneDueControl } from "./MilestoneDue";
import { HeaderFacts, NAME_LINE, NAME_TEXT, NarrowPercent, openInPlan } from "./MilestoneSection";
import { groupAllMilestones, type AllMilestones, type WorkspaceMilestonesResult } from "./milestones-model";
import { MILESTONES_NARROW } from "./milestones-memory";
import { MilestonesSkeleton, OpenRows, outlineGroups } from "./MilestonesOutline";

/**
 * Read every workspace's list, and its queue: the same two inputs the workspace page reads, so
 * a header here says what the same header says there. One workspace failing never hides the
 * others; a queue that cannot be read leaves that workspace's risk lines silent rather than wrong.
 */
export async function readAllMilestones(
  workspaces: readonly Pick<WorkspaceRef, "slug">[],
  all: boolean,
  read: typeof getMilestones = getMilestones,
  readQueue: (params: { ws: string }) => Promise<Pick<QueueView, "effective">> = getQueue,
  signal?: AbortSignal,
): Promise<WorkspaceMilestonesResult[]> {
  if (read === getMilestones && readQueue === getQueue) {
    const [rows, queues] = await Promise.all([
      getMilestones({ all }, signal) as Promise<Array<MilestoneListRow & { workspace?: string }>>,
      getQueues({}, signal).catch((error: unknown) => {
        if (error instanceof AuthError) throw error;
        return null;
      }),
    ]);
    const rowsByWs = new Map<string, MilestoneListRow[]>();
    for (const row of rows) {
      const slug = row.workspace ?? "";
      const bucket = rowsByWs.get(slug);
      if (bucket) bucket.push(row);
      else rowsByWs.set(slug, [row]);
    }
    const effectiveByWs = new Map<string, EffectiveQueueRow[]>();
    for (const entry of queues?.workspaces ?? []) {
      effectiveByWs.set(entry.slug, entry.effective);
    }
    return workspaces.map(({ slug }): WorkspaceMilestonesResult => ({
      workspace: slug,
      ok: true,
      rows: rowsByWs.get(slug) ?? [],
      effective: effectiveByWs.get(slug) ?? [],
    }));
  }
  return Promise.all(
    workspaces.map(async ({ slug }): Promise<WorkspaceMilestonesResult> => {
      try {
        const rows = await read({ ws: slug, all });
        const effective = rows.length === 0 ? [] : await readQueue({ ws: slug }).then((queue) => queue.effective, (error: unknown) => {
          if (error instanceof AuthError) throw error;
          return [];
        });
        return { workspace: slug, ok: true, rows, effective };
      } catch (error) {
        // A bad credential is the page's problem, not this workspace's: let the token screen have it.
        if (error instanceof AuthError) throw error;
        return { workspace: slug, ok: false, error };
      }
    }),
  );
}

export function AllWorkspacesMilestones({
  workspaces,
  onAuthError,
  lens = null,
}: {
  workspaces: readonly WorkspaceRef[];
  onAuthError: (error: AuthError) => void;
  /** The unified workflow's "Open | Shipped" (MilestonesView.tsx), or null while it is off. */
  lens?: IndexLens | null;
}) {
  const session = useSession();
  // Keyed on the slugs, not the array: the scope hands over a fresh array every render, and
  // an array dependency would refetch every workspace on every render. Every milestone is read
  // and listed, finished ones included: the open ones are headers, the rest each group's
  // Finished line. The Done toggle governs rows inside a milestone's work, not this list.
  const slugs = workspaces.map((workspace) => workspace.slug).join("\n");
  const load = useCallback(
    (signal?: AbortSignal) => readAllMilestones(slugs.split("\n").map((slug) => ({ slug })), true, getMilestones, getQueue, signal),
    [slugs],
  );
  const resource = useResource(load, [slugs, session.version], onAuthError);
  const all = useMemo(() => (resource.data ? groupAllMilestones(resource.data) : null), [resource.data]);
  const open = (workspace: string, ref: string, title: string) =>
    unifiedWorkflowOn(session.labs) ? openRecordPage(session, workspace, ref, { crumb: { noun: "Milestones", title } }) : openMilestoneIn(session, workspace, ref);
  const counts = useMemo(() => {
    if (!all) return null;
    let openCount = 0;
    let shipped = 0;
    for (const group of all.groups) {
      const split = outlineGroups(group.rows);
      openCount += split.open.length;
      shipped += split.finished.length;
    }
    return { open: openCount, shipped };
  }, [all]);
  const control = lens ? <MilestonesLensControl lens={lens.lens} onLens={lens.onLens} counts={counts} /> : null;
  const body = <AllWorkspacesBody all={all} error={resource.error} onOpen={open} lens={lens?.lens ?? null} />;
  return control ? (
    <>
      {control}
      {body}
    </>
  ) : (
    body
  );
}

function AllWorkspacesBody({ all, error, onOpen, lens }: { all: AllMilestones | null; error: Error | undefined; onOpen: (workspace: string, ref: string, title: string) => void; lens: MilestonesLens | null }) {
  // Content first: the outline that loaded stays when a later re-read fails (lib/page-state.ts).
  if (!all && error) {
    return (
      <div className="px-gutter" data-all-milestones="">
        <ErrorState error={error} />
      </div>
    );
  }
  if (!all) {
    return (
      <div className="h-full" data-all-milestones="">
        <MilestonesSkeleton />
      </div>
    );
  }
  return <AllWorkspacesOutline all={all} stale={error} onOpen={onOpen} lens={lens} />;
}

/** Every workspace's milestones as the outline, read-only. Drawn from the grouped lists alone. */
export function AllWorkspacesOutline({
  all,
  now = new Date(),
  stale,
  onOpen,
  lens = null,
}: {
  all: AllMilestones;
  now?: Date;
  /** The latest re-read failed: the outline stays, under the stale line. */
  stale?: Error;
  onOpen: (workspace: string, ref: string, title: string) => void;
  /** Open: each workspace's open milestones; Shipped: its finished ones, unfolded. Null: both, the finished on a shelf. */
  lens?: MilestonesLens | null;
}) {
  const desk = useIsDesk();
  const { ref: frame, width } = useElementWidth<HTMLDivElement>();
  // The page container's width; before it is measured (and in a string render), the shell's.
  const narrow = width === null ? !desk : width < MILESTONES_NARROW;
  const empty = all.groups.length === 0 && all.failed.length === 0;
  return (
    <div ref={frame} className={cn("@container/ms empty-host h-full min-h-0 overflow-y-auto overscroll-contain", !empty && "pb-6")} data-all-milestones="" data-touch-reach={lens === null ? undefined : ""}>
      {stale ? <StaleLine message={stale.message} /> : null}
      {empty ? (
        // The outline's own empty state, without "+ Milestone": creating one needs a workspace.
        <PlainEmptyState kind="empty" icon={Milestone} title="No milestones yet" data-all-milestones-empty="">
          A milestone gathers tasks that should be finished by a date. Open a workspace to create one, or ask an agent to.
        </PlainEmptyState>
      ) : null}
      {all.groups.map((group) => (
        <WorkspaceGroup key={group.workspace} workspace={group.workspace} rows={group.rows} effective={group.effective} now={now} narrow={narrow} onOpen={onOpen} lens={lens} />
      ))}
      {all.failed.map((failure) => (
        <section key={failure.workspace} aria-label={failure.workspace} data-milestone-group-failed={failure.workspace}>
          <GroupHeading workspace={failure.workspace} />
          <p className="m-0 border-b px-4 py-2.5 text-label text-text-secondary @max-[760px]/ms:px-3">
            Could not read this workspace's milestones: {failure.error instanceof Error ? failure.error.message : String(failure.error)}
          </p>
        </section>
      ))}
    </div>
  );
}

/** The strip that opens a workspace's group: its name and, when it was read, its quiet counts. */
function GroupHeading({ workspace, counts, shipped = false }: { workspace: string; counts?: { open: number; finished: number }; shipped?: boolean }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b bg-surface-sunken px-4 py-2.5 @max-[760px]/ms:px-3" data-milestone-group-heading="">
      <h2 className="m-0 text-body font-semibold">{workspace}</h2>
      {counts ? (
        <span className="text-label text-text-tertiary tabular-nums" data-milestone-group-counts="">
          {counts.open} open · {counts.finished} {shipped ? "shipped" : "finished"}
        </span>
      ) : null}
    </div>
  );
}

/** One workspace: its heading strip, its open milestones' headers, then its own Finished line. */
function WorkspaceGroup({
  workspace,
  rows,
  effective,
  now,
  narrow,
  onOpen,
  lens,
}: {
  workspace: string;
  rows: readonly MilestoneListRow[];
  effective: readonly EffectiveQueueRow[];
  now: Date;
  narrow: boolean;
  onOpen: (workspace: string, ref: string, title: string) => void;
  lens: MilestonesLens | null;
}) {
  const { open, finished } = useMemo(() => outlineGroups(rows), [rows]);
  // Per visit: nothing about this page is remembered.
  const [shelfOpen, setShelfOpen] = useState(false);
  return (
    <section aria-label={workspace} data-milestone-group={workspace}>
      <GroupHeading workspace={workspace} counts={{ open: open.length, finished: finished.length }} shipped={lens !== null} />
      {lens === "shipped" ? (
        finished.length === 0 ? (
          <NothingShipped />
        ) : (
          finished.map((row) => <FinishedLink key={row.milestone.identifier} row={row} workspace={workspace} now={now} onOpen={() => onOpen(workspace, row.milestone.identifier, row.milestone.title)} />)
        )
      ) : null}
      {lens !== "shipped" && open.length === 0 ? <NoOpenMilestones /> : null}
      <OpenRows rows={open} lens={lens}>{(row) => (
        <HeaderLink row={row} workspace={workspace} effective={effective} now={now} narrow={narrow} onOpen={() => onOpen(workspace, row.milestone.identifier, row.milestone.title)} />
      )}</OpenRows>
      {lens === null && finished.length > 0 ? (
        <>
          <FinishedShelfButton open={shelfOpen} count={finished.length} onToggle={() => setShelfOpen(!shelfOpen)} data-milestone-group-shelf={workspace} />
          {shelfOpen ? finished.map((row) => <FinishedLink key={row.milestone.identifier} row={row} workspace={workspace} now={now} onOpen={() => onOpen(workspace, row.milestone.identifier, row.milestone.title)} />) : null}
        </>
      ) : null}
    </section>
  );
}

/** Enter and Space press a control that is not a `<button>`, as a button's do. */
function pressOnKey(onPress: () => void) {
  return (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    onPress();
  };
}

/** Keep the two destinations as sibling buttons. The title's hit area covers the row. */
function useRoadmapAction(row: MilestoneListRow, workspace: string) {
  const session = useOptionalSession();
  return session && row.roadmap && unifiedWorkflowOn(session.labs) ? () => openInPlan(session, workspace, row.milestone) : undefined;
}

function HeaderLink({ row, workspace, effective, now, narrow, onOpen }: { row: MilestoneListRow; workspace: string; effective: readonly EffectiveQueueRow[]; now: Date; narrow: boolean; onOpen: () => void }) {
  const { milestone, progress } = row;
  const facts = useId();
  const onRoadmap = useRoadmapAction(row, workspace);
  const due = <MilestoneDueControl milestone={milestone} projection={projectedDue(row.remaining, now)} now={now} editable={false} />;
  return (
    <div
      {...(onRoadmap ? {} : {
        role: "button", tabIndex: 0, "aria-label": `Open ${milestone.title} in ${workspace}`, "aria-describedby": facts,
        onClick: onOpen, onKeyDown: pressOnKey(onOpen),
      })}
      className={cn("focus-ring-inset min-h-0 cursor-pointer border-b px-4 pt-3 pb-2.5 hover:bg-surface-hover @max-[760px]/ms:px-3 @max-[760px]/ms:pt-0", onRoadmap && "relative")}
      data-milestone-header-link={milestone.identifier}
    >
      <div className={NAME_LINE}>
        <MilestoneGlyph state={shownState(milestone, now)} percent={progress.percent} />
        {onRoadmap ? (
          <button type="button" aria-label={`Open ${milestone.title} in ${workspace}`} aria-describedby={facts}
            className={cn("focus-ring min-h-0 min-w-0 truncate after:absolute after:inset-0", NAME_TEXT)} onClick={onOpen}>
            {milestone.title}
          </button>
        ) : <span className={cn("min-w-0 truncate", NAME_TEXT)}>{milestone.title}</span>}
        {narrow ? null : <span className="shrink-0 text-label text-text-secondary">{due}</span>}
        <span className="ms-auto flex shrink-0 items-center gap-1.5">
          <NarrowPercent percent={progress.percent} />
          {onRoadmap && !narrow && <Button variant="outline" size="sm" className="relative h-7" onClick={onRoadmap}>Roadmap</Button>}
          {narrow ? null : <QueuedMark position={milestone.planPosition} />}
        </span>
      </div>
      <div id={facts} className="mt-1.5 @max-[760px]/ms:mt-0">
        <HeaderFacts onRoadmap={onRoadmap} row={row} effective={effective} now={now} narrow={narrow} due={due} />
      </div>
    </div>
  );
}

/** A finished or cancelled milestone: the outline's one-line finished row without a chevron, as one button that opens it in its workspace. */
function FinishedLink({ row, workspace, now, onOpen }: { row: MilestoneListRow; workspace: string; now: Date; onOpen: () => void }) {
  const { milestone, progress } = row;
  const onRoadmap = useRoadmapAction(row, workspace);
  if (onRoadmap) return (
    <div className={cn("relative border-b", FINISHED_LINE)} data-milestone-finished-link={milestone.identifier}>
      <MilestoneGlyph state={milestone.state} percent={progress.percent} />
      <button type="button" aria-label={`Open ${milestone.title} in ${workspace}`} onClick={onOpen}
        className={cn("focus-ring min-h-0 after:absolute after:inset-0", FINISHED_NAME)}>{milestone.title}</button>
      <FinishedFacts row={row} now={now} onRoadmap={onRoadmap} />
    </div>
  );
  return (
    <button
      type="button"
      aria-label={`Open ${milestone.title} in ${workspace}`}
      onClick={onOpen}
      className={cn("focus-ring-inset w-full border-b text-left", FINISHED_LINE)}
      data-milestone-finished-link={milestone.identifier}
    >
      <MilestoneGlyph state={milestone.state} percent={progress.percent} />
      <span className={FINISHED_NAME}>{milestone.title}</span>
      <FinishedFacts row={row} now={now} />
    </button>
  );
}

// In ./open-milestone.ts, so a row's milestone marker can open one without loading this page.
export { openMilestoneIn };

/** The one fix for a workspace without milestones: its kinds, in Settings. */
export function turnOnMilestones(workspace: string): void {
  openSettings({ section: "kinds", workspace });
}

/** A workspace with no milestone kind: what it means and the one place to fix it. */
export function MilestonesOff({ workspace }: { workspace: string }) {
  return (
    <div className="empty-host h-full overflow-y-auto" data-milestones-off={workspace}>
      <PlainEmptyState
        kind="empty"
        icon={Milestone}
        title={`Milestones are not turned on in ${workspace}`}
        action={
          <EmptyStateAction data-milestones-turn-on={workspace} onClick={() => turnOnMilestones(workspace)}>
            <Settings2 aria-hidden />
            Turn on milestones in Settings
          </EmptyStateAction>
        }
      >
        A milestone gathers tasks that should be finished by a date. Add a kind named <span className="font-mono">milestone</span> to this
        workspace's kinds and save, and milestones are turned on here.
      </PlainEmptyState>
    </div>
  );
}
