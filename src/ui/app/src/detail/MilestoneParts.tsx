/**
 * THE MILESTONE, WHEREVER A DETAIL MEETS ONE.
 *
 * Membership is a relation, not hierarchy, so neither `ancestors` nor `children` carries it.
 * Two facts on `/api/issue` do, and these are the pieces that print them:
 *
 *   - `detail.milestone` — what this issue counts toward, its own membership or the nearest
 *     ancestor's (`via`). Printed in the breadcrumb, as a property, and under "Part of".
 *   - `detail.milestonePlan` — on a milestone's own detail: its dates, state, progress and
 *     ordered members. Printed as the status sentence and "What is in this milestone".
 *
 * The member list reuses `memberListRows`, the Milestones page's own model, so the two
 * surfaces cannot disagree about what a milestone holds or how its epics indent.
 */
import { Maximize2, Milestone as MilestoneIcon } from "lucide-react";
import { useCallback, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { TaskList } from "@/components/task-list";
import { getQueue } from "@/lib/api";
import { passesDone, withShowDone } from "@/lib/filters";
import { useOptionalSession, useSession } from "@/lib/session";
import type { EffectiveMilestone, EffectiveQueueRow, IssueDetail, IssueRow, MilestoneView } from "@/lib/types";
import { useResource } from "@/lib/useStaple";
import {
  dueText,
  progressDetailSentence,
  progressSegments,
  progressSentence,
  projectedDue,
  type ProjectedDue,
} from "@/views/milestones/milestone-plain";
import { MilestoneDueControl, useSetMilestoneTarget } from "@/views/milestones/MilestoneDue";
import { hiddenMemberCount, memberListRows, milestoneRisk } from "@/views/milestones/milestones-model";
import { HiddenDoneNotice } from "@/views/milestones/HiddenDone";
import { openPageFromDrawer, openRecordPage } from "@/lib/record-page";
import { unifiedWorkflowOn } from "@/lib/unified-workflow";
import { openMilestoneIn } from "@/views/milestones/open-milestone";
import { requestLanding } from "@/views/milestones/landing-requests";
import { ProgressStrip } from "@/views/ProgressStrip";
import { horizonPlanOf } from "./plan-record";
import { DetailCard, SectionHeading, cn, useNow } from "./parts";

/** The milestone plan on a milestone's own detail, or null on every other issue. */
export function planOf(detail: IssueDetail): MilestoneView | null {
  return detail.milestonePlan ?? null;
}

/**
 * Unified drawers open every milestone as a page. In the original drawer, finished
 * milestones keep Reopen instead of linking to the read-only Finished shelf.
 */
export function opensPlan(detail: IssueDetail, unified = false): boolean {
  if (unified) return !!planOf(detail);
  const state = planOf(detail)?.milestone.state;
  return state !== undefined && state !== "done" && state !== "cancelled";
}

/**
 * "3 of 9 tasks finished (33%). Due 11 Oct, in 13 days." — the milestone's status sentence,
 * with the due date said as the Milestones page says it (`dueText`): the set target, else the
 * projection from the work left, marked as an estimate.
 */
export function milestoneSentence(plan: MilestoneView, now: Date, projection: ProjectedDue | null = null, unified = false): string {
  return `${progressSentence(plan.progress, unified ? "feature" : "idea")} ${dueText(plan.milestone, projection, now)}.`;
}

/** The sentence as markup. Its own component so only a milestone's detail reads the clock. */
export function MilestoneSentence({ plan }: { plan: MilestoneView }) {
  const now = useNow();
  const projection = projectedDue(plan.remaining, now);
  const unified = unifiedWorkflowOn(useOptionalSession()?.labs);
  return <span data-milestone-sentence="">{milestoneSentence(plan, now, projection, unified)}</span>;
}

/**
 * The Due property's value: the Milestones page's own due control, calendar and all, so the
 * date is set the same way in both places.
 */
export function MilestoneDue({ detail }: { detail: IssueDetail }) {
  const session = useSession();
  const { workspace } = detail;
  const plan = detail.milestonePlan!;
  const horizon = unifiedWorkflowOn(session.labs) ? horizonPlanOf(detail)?.horizon : null;
  const dateAction = horizon?.actions.find(action => action.id === "date");
  const now = useNow();
  const projection = projectedDue(plan.remaining, now);
  const write = useSetMilestoneTarget(workspace || undefined, plan.milestone.id, !!horizon);
  const finished = plan.milestone.state === "done" || plan.milestone.state === "cancelled";
  return (
    <span data-milestone-due="">
      <MilestoneDueControl
        milestone={plan.milestone}
        projection={projection}
        now={now}
        editable={!finished && (!horizon || (!!dateAction && !dateAction.disabledReason))}
        busy={write.busy}
        error={write.error}
        onSetTarget={write.set}
        onOpen={write.clear}
      />
    </span>
  );
}

/** Use the same workspace, lens and focus navigation as a roadmap chip. */
export function ShowOnRoadmap({ detail }: { detail: IssueDetail }) {
  const session = useSession();
  return (
    <Button asChild variant="outline" size="sm">
      <a
        href={`?${new URLSearchParams({ ws: detail.workspace, view: "plan", "plan-lens": "horizons", focus: detail.issue.identifier })}`}
        onClick={event => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          session.close();
          session.openHorizon(detail.workspace, detail.issue.identifier);
        }}
      >
        Show on Roadmap
      </a>
    </Button>
  );
}

/** Unified drawers open the record. The original drawer lands on its Milestones section. */
export function OpenPlanAction({
  detail,
  size = "sm",
  className,
  compact = false,
}: {
  detail: IssueDetail;
  size?: "sm" | "lg";
  className?: string;
  compact?: boolean;
}) {
  const session = useSession();
  const { workspace, issue: { identifier } } = detail;
  if (unifiedWorkflowOn(session.labs)) {
    return (
      <>
        <Button
          size={size}
          data-action="primary"
          data-primary="open-page"
          data-detail-open-page=""
          aria-keyshortcuts="Meta+Enter Control+Enter"
          title="Open full view (Ctrl or Cmd+Enter)"
          onClick={() => openPageFromDrawer(undefined, { noun: "Milestones", title: detail.issue.title, workspace, refs: [identifier] }, session.selection ?? undefined)}
          className={cn("gap-1.5", className, size === "lg" && "min-w-28")}
        >
          <Maximize2 aria-hidden className="size-4" />
          Open full view
        </Button>
        {!compact && horizonPlanOf(detail) && <ShowOnRoadmap detail={detail} />}
      </>
    );
  }
  return (
    <Button
      size={size}
      data-action="primary"
      data-primary="open-plan"
      onClick={() => {
        session.close();
        openMilestoneIn(session, workspace, identifier);
        requestLanding();
      }}
      className={cn("gap-1.5", className)}
    >
      <MilestoneIcon aria-hidden className="size-4" />
      Show in Milestones
    </Button>
  );
}

/**
 * The Milestone property: the milestone by title, a link; and when the membership is
 * inherited, which ancestor it comes through — the reason an issue nobody added counts.
 */
export function MilestoneValue({ milestone, workspace }: { milestone: EffectiveMilestone; workspace: string }) {
  const session = useSession();
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5" data-detail-milestone={milestone.identifier}>
      <button
        type="button"
        title={`${milestone.identifier} · ${milestone.title}`}
        onClick={() => {
          if (unifiedWorkflowOn(session.labs)) openRecordPage(session, workspace, milestone.identifier, { crumb: { noun: "Milestones", title: milestone.title } });
          else session.open(workspace, milestone.identifier);
        }}
        className="focus-ring flex min-w-0 items-center gap-1.5 rounded-md text-foreground hover:underline"
      >
        <MilestoneIcon aria-hidden className="size-3.5 shrink-0 text-text-secondary" />
        <span className="min-w-0 truncate">{milestone.title}</span>
      </button>
      {milestone.via ? (
        <span className="min-w-0 truncate text-text-tertiary" data-milestone-via={milestone.via.identifier}>
          via {milestone.via.title}
        </span>
      ) : null}
    </span>
  );
}

/** The breadcrumb's first stop: the milestone, before the real ancestors. */
export function MilestoneCrumb({ milestone, workspace }: { milestone: EffectiveMilestone; workspace: string }) {
  const session = useSession();
  return (
    <button
      type="button"
      title={`Milestone ${milestone.identifier} · ${milestone.title}`}
      onClick={() => {
        // The milestone's page (unified workflow): a milestone chip opens the page whose mark it wears.
        if (unifiedWorkflowOn(session.labs)) openRecordPage(session, workspace, milestone.identifier, { crumb: { noun: "Milestones", title: milestone.title } });
        else session.open(workspace, milestone.identifier);
      }}
      data-breadcrumb-milestone={milestone.identifier}
      className="focus-ring relative flex max-w-[13.75rem] min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-text-secondary hover:bg-surface-hover hover:text-foreground pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-3 pointer-coarse:before:content-['']"
    >
      <MilestoneIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{milestone.title}</span>
    </button>
  );
}

/**
 * A ticket an autopilot run created itself (a goal check or a follow-up: `originKind` `run`,
 * design/runs.md "Goal mode") says so after its title, so the reader tells the plan a person
 * made from the work a goal run added to it. A member the page's list does not carry yet is
 * drawn from its member row, which has no origin, and says nothing until the next poll.
 */
export const MADE_BY_RUN_CAPTION = "Created by autopilot";

export function madeByRunCaption(row: { issue: { originKind: string } }): string | undefined {
  return row.issue.originKind === "run" ? MADE_BY_RUN_CAPTION : undefined;
}

/**
 * The milestone's progress bar and the sentence under it, read exactly as the Milestones page
 * reads them — the same buckets, the same queue reading, the same words — so the two surfaces
 * cannot give different figures for one milestone.
 */
export function MilestoneProgressSummary({
  plan,
  effective,
}: {
  plan: MilestoneView;
  /** The queue's effective rows; empty until the queue has answered, which counts statuses only. */
  effective: readonly EffectiveQueueRow[];
}) {
  const unified = unifiedWorkflowOn(useOptionalSession()?.labs);
  if (plan.progress.countable === 0 && !(unified && plan.progress.planned)) return null;
  const risk = effective.length > 0 ? milestoneRisk(plan, effective) : null;
  return (
    <div className="mb-3" data-milestone-progress="">
      <ProgressStrip segments={progressSegments(plan.progress, risk)} label={progressSentence(plan.progress, unified ? "feature" : "idea")} />
      <p className="mt-1.5 mb-0 text-label text-text-secondary" data-milestone-detail-sentence="">
        {progressDetailSentence(plan, risk)}
      </p>
    </div>
  );
}

const ignoreAuthError = () => {};

/** "What is in this milestone": progress, then the members in plan order with their epics' children. */
export function MilestoneMembers({ plan, workspace }: { plan: MilestoneView; workspace: string }) {
  const session = useSession();
  const filters = session.filters;
  // This workspace's rows only: two workspaces may share a prefix in hub mode. The Tasks
  // list's done gate, so "Done hidden" hides the same members here as on the Milestones page.
  const wsIssues = useMemo(() => (session.issues.data ?? []).filter((row) => row.workspace === workspace), [session.issues.data, workspace]);
  const doneGate = useCallback((row: IssueRow) => passesDone(row, filters), [filters]);
  const rows = useMemo(
    () => memberListRows(plan, wsIssues, workspace, { visible: doneGate }).map((entry) => entry.row),
    [plan, wsIssues, workspace, doneGate],
  );
  const hidden = useMemo(() => hiddenMemberCount(plan, wsIssues, workspace, doneGate), [plan, wsIssues, workspace, doneGate]);
  const showDone = () => session.setFilters(withShowDone(filters, true));
  // Blocked and gated are the queue's verdict (see `milestoneRisk`), read as the page reads it.
  const queue = useResource(
    useCallback(() => getQueue({ ws: workspace }), [workspace]),
    [workspace, session.version],
    ignoreAuthError,
  );
  return (
    <section aria-label="Milestone members" className="mt-8" data-milestone-members="">
      <SectionHeading action={<span className="text-text-tertiary">{plan.members.length}</span>}>What is in this milestone</SectionHeading>
      <MilestoneProgressSummary plan={plan} effective={queue.data?.effective ?? []} />
      {rows.length === 0 && hidden > 0 ? (
        <HiddenDoneNotice count={hidden} all onShowDone={showDone} />
      ) : rows.length > 0 ? (
        <DetailCard padded={false} className="overflow-hidden">
          <TaskList label="Milestone members" preset="panel" rows={rows} captionOf={madeByRunCaption} onOpen={session.open} />
        </DetailCard>
      ) : null}
      {rows.length > 0 ? (
        <HiddenDoneNotice count={hidden} all={false} onShowDone={showDone} />
      ) : hidden > 0 ? null : (
        <p className="m-0 text-reading text-text-tertiary">Nothing is planned here yet. Add work from the Milestones page.</p>
      )}
    </section>
  );
}
