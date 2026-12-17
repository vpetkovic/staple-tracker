/**
 * The Milestones destination: every workspace's milestones read-only (All workspaces), or one
 * workspace's as an outline (`MilestonesOutline.tsx`), the shape of Plan's Horizons lens.
 *
 * `WorkspaceMilestones` reads the workspace's milestone list and its queue; each section of the
 * outline reads its own milestone (`useMilestoneWork.ts`) once it is unfolded.
 */
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useIsDesk } from "@/lib/use-media";
import { getMilestones, getQueue, type AuthError } from "@/lib/api";
import { readState } from "@/lib/page-state";
import { useSession } from "@/lib/session";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import type { EffectiveQueueRow, MilestoneListRow } from "@/lib/types";
import { useResource } from "@/lib/useStaple";
import { ErrorState } from "@/views/ViewChrome";
import { workspaceScope } from "@/views/workspace-scope";
import { AllWorkspacesMilestones, MilestonesOff } from "./AllWorkspacesMilestones";
import { browserStorage, loadMilestonesLens, saveMilestonesLens, type MilestonesLens } from "./milestones-lens";
import { MilestonesLensControl, MilestonesLensTabs } from "./MilestonesLensControl";
import { isMissingMilestoneKind, sortMilestones } from "./milestones-model";
import { MilestonesOutline, MilestonesSkeleton, outlineGroups } from "./MilestonesOutline";

/**
 * The index's lens while the unified workflow is on ("Open | Shipped", remembered per browser),
 * or null while it is off: then the page is the outline with its Finished shelf, as it always was.
 */
export interface IndexLens {
  lens: MilestonesLens;
  /** A person chose it: shown and remembered. */
  onLens: (lens: MilestonesLens) => void;
  /** A link landed on a milestone the lens does not show: shown for this visit, nothing remembered. */
  onVisit: (lens: MilestonesLens) => void;
}

function useIndexLens(): IndexLens | null {
  const unified = useUnifiedWorkflow();
  const [lens, setLens] = useState<MilestonesLens>(() => loadMilestonesLens(browserStorage()));
  const onLens = useCallback((next: MilestonesLens) => {
    setLens(next);
    saveMilestonesLens(browserStorage(), next);
  }, []);
  return unified ? { lens, onLens, onVisit: setLens } : null;
}

export function MilestonesView({ onAuthError }: { onAuthError: (error: AuthError) => void }) {
  const session = useSession();
  const lens = useIndexLens();
  const scope = workspaceScope(session.mode, session.ws, session.workspaces);
  if (scope.kind === "choose") {
    return <AllWorkspacesMilestones workspaces={scope.workspaces} onAuthError={onAuthError} lens={lens} />;
  }
  return <WorkspaceMilestones key={scope.slug} workspace={scope.slug} onAuthError={onAuthError} lens={lens} />;
}

function WorkspaceMilestones({ workspace, onAuthError, lens }: { workspace: string; onAuthError: (error: AuthError) => void; lens: IndexLens | null }) {
  const session = useSession();
  const desk = useIsDesk();
  // Always the workspace the page names — never the server's own first (workspace-scope.ts).
  const ws = workspace || undefined;
  // Every milestone, finished ones included: the open ones are sections, the rest the Finished shelf.
  const loadList = useCallback(() => getMilestones({ ws, all: true }), [ws]);
  const list = useResource(loadList, [ws, session.version], onAuthError);
  const sorted = useMemo(() => (list.data ? sortMilestones(list.data) : []), [list.data]);

  // Blocked and gated are the resolver's verdict, not a status category, so the page reads
  // the queue alongside the list and counts them off `effective` (see `milestoneRisk`). A
  // queue that has not loaded leaves the risk lines silent rather than wrong; a queue that
  // fails is not this page's error state, so it is deliberately not surfaced. Its revision is
  // what a section's Queue writes against.
  const loadQueue = useCallback(() => getQueue({ ws }), [ws]);
  const queue = useResource(loadQueue, [ws, session.version], onAuthError);
  const effective = queue.data?.effective ?? [];
  const counts = useMemo(() => {
    if (!list.data) return null;
    const groups = outlineGroups(sorted);
    return { open: groups.open.length, shipped: groups.finished.length };
  }, [list.data, sorted]);
  /*
    On a phone the lens sits beside the page name; on a desk it leads the toolbar line, beside the
    page's actions, while there is one: loading (the skeleton's row) and a list with milestones in
    it. A page with none, or whose read failed, has no toolbar line, so there it stays in the top bar.
  */
  const toolbarLine = list.data ? sorted.length > 0 : !list.error;
  const control = lens ? <MilestonesLensControl lens={lens.lens} onLens={lens.onLens} counts={counts} inToolbar={toolbarLine} /> : null;
  const toolbarLens = lens && desk && toolbarLine ? <MilestonesLensTabs lens={lens.lens} onLens={lens.onLens} counts={counts} className="" /> : undefined;

  // The workspace has no milestone kind: the whole page says so, in words, with the fix. Asked
  // before the read's state, so turning milestones off under a loaded list still says it.
  if (isMissingMilestoneKind(list.error)) return <MilestonesOff workspace={workspace} />;
  return (
    <>
      {control}
      <WorkspaceMilestonesBody workspace={workspace} list={list} sorted={sorted} effective={effective} queueRevision={queue.data?.revision} lens={lens} toolbarLens={toolbarLens} onAuthError={onAuthError} />
    </>
  );
}

function WorkspaceMilestonesBody({
  workspace,
  list,
  sorted,
  effective,
  queueRevision,
  lens,
  toolbarLens,
  onAuthError,
}: {
  workspace: string;
  list: { data: MilestoneListRow[] | undefined; error: Error | undefined };
  sorted: readonly MilestoneListRow[];
  effective: readonly EffectiveQueueRow[];
  queueRevision: number | undefined;
  lens: IndexLens | null;
  /** The unified workflow's Open | Shipped for the toolbar line, on a desk. */
  toolbarLens?: ReactNode;
  onAuthError: (error: AuthError) => void;
}) {
  // A list that loaded stays when a later re-read fails (lib/page-state.ts).
  const state = readState(list);
  if (state.kind === "error") {
    return (
      <div className="px-gutter" data-milestones-error="">
        <ErrorState error={state.error} />
      </div>
    );
  }
  if (state.kind === "loading") return <MilestonesSkeleton lead={toolbarLens} />;
  return (
    <MilestonesOutline workspace={workspace} rows={sorted} effective={effective} queueRevision={queueRevision} stale={state.stale} onAuthError={onAuthError} lens={lens?.lens ?? null} onLens={lens?.onVisit} lensControl={toolbarLens} />
  );
}
