/**
 * The detail panel's contents: the bar, the header, Properties, the notices and the tab slot.
 * DetailTabs renders the registered tabs; the panel loads the detail once for all of them.
 *
 * ── THE SHAPE, AND WHY (STA-810) ────────────────────────────────────────────────────────
 *
 * A ticket reads down the drawer once: what it is, where it stands, what it needs from you,
 * then the work. The header answers the first three in three lines:
 *
 *   1. THE TITLE. 24px on a desk, 18px on a phone, balanced; click to rename.
 *   2. THE STATUS ROW. The status pill (the one status control), the sentence and a quiet time
 *      ("handed over yesterday"), then the one primary action and ⋯ at its end.
 *   3. THE FACTS LINE. What is read on every visit, each fact the editor for itself: kind,
 *      priority, who has it, time against the plan, the pull request with its state, a way to
 *      link, and Properties at the right. A fact with no value is not drawn, except the
 *      assignee, whose absence is information.
 *
 * Properties opens the complete list on demand (closed by default, remembered per person).
 *
 * THE BAR. 48px, outside the scroller: where you are and how to move. Once the title scrolls
 * out, the same bar shows the status, the number, the title and the primary action in place
 * of the breadcrumb, so the controls never leave and nothing under it moves.
 *
 * Three presentations share one DOM and one scroll container:
 *
 *   drawer — one column, 24px gutters; Properties as a sunken panel under the facts line.
 *   full   — a readable column and Properties as the sticky rail at its right, always open;
 *            the rail stands in for the facts line.
 *   sheet  — the phone, 16px gutters: Back, position, previous and next in the bar; the
 *            nearest parent and the number above the title; the facts on two compact rows;
 *            Properties as a bottom sheet; the primary action in the bottom bar.
 */
import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clock3, Maximize2, Milestone as MilestoneIcon, Minimize2, Plus, RotateCw, TriangleAlert, X } from "lucide-react";
import { useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { AutopilotNotice } from "@/components/autopilot/AutopilotBadge";
import { EmptyState, EmptyStateAction } from "@/components/plain/States";
import { StatusIcon } from "@/components/task-list";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { requestExternalSection } from "@/integrations/external-section";
import { detailPullRequests } from "@/integrations/ExternalPropertySummary";
import { leadingTone } from "@/integrations/link-state";
import { MergedPullRequestNotice } from "@/integrations/MergedPullRequestNotice";
import { LinkGlyph } from "@/integrations/parts";
import { ChecksMark } from "@/integrations/PullRequestParts";
import { entryTone, entryWords, tallyOf, tallyWords, type PullRequestEntry } from "@/integrations/pull-requests";
import type { AuthError } from "@/lib/api";
import { PACE_WORDS } from "@/lib/goal-text";
import { issueNotFoundText } from "@/lib/issue-url";
import { useMembersCache } from "@/lib/members";
import { hasRecordPage, openRecordPage } from "@/lib/record-page";
import { useSession, type Selection } from "@/lib/session";
import { openLinkExternal } from "@/lib/shell-events";
import { statusCategory } from "@/lib/settings";
import type { IssueDetail, UiMode } from "@/lib/types";
import { unifiedWorkflowOn } from "@/lib/unified-workflow";
import { ErrorState } from "@/views/ViewChrome";
import { DetailTabs } from "./DetailTabs";
import type { DetailMode, DetailPresentation } from "./drawer";
import { readableDrawerRef } from "./drawer-history";
import { InlineAssignee, InlineHorizon, InlineKind, InlinePriority, InlineTitle } from "./InlineProperties";
import { ActionRefusal, GateSection, OverflowMenu, PrimaryAction, StatusMenu } from "./IssueActions";
import { MilestoneCrumb, MilestoneDue, MilestoneSentence, OpenPlanAction, opensPlan, planOf } from "./MilestoneParts";
import type { NavState, NavTarget } from "./navigation";
import { FACT_CLASS, FactItem, FactSeparator, FactText, FactsLine, PersonChip, RelativeTime } from "./parts";
import { cn } from "./parts/cn";
import { offers, primaryItem, statusSentence } from "./plain-actions";
import { HorizonSection, IdeaStatusLine, PlanOverflow, PlanPrimary } from "./PlanActions";
import { ideaPlanHref } from "./PlannedIdeaLinks";
import { hasNoNumber, horizonPlanOf, isIdeaDetail, planRecordOf } from "./plan-record";
import { factsShapeOf, planTimeOf, planTimeWords } from "./properties";
import { usePropertiesOpen } from "./properties-pref";
import { Properties, PropertiesPanel, PropertiesRail, PropertiesSheet, planWindowWords } from "./PropertyGrid";
import { CompactTrack } from "./record/CompactTrack";
import { SourceCard } from "./SourceCard";
import { openDetailTab } from "./tabs/open-tab";
import { useHeaderOutOfView } from "./use-header-out-of-view";
import { contextOf, openBlockerCount, type IssueActionsController } from "./use-issue-actions";
import { useIssueDetail } from "./use-issue-detail";
import type { DrawerTabs } from "./use-tab-frame";

export { useQueueAhead } from "./use-queue-ahead";
export { useTabScroll } from "./use-tab-frame";
/** The record page renders the same list in its rail. */
export { Properties };

interface DrawerBack {
  label: string;
  onClick: () => void;
}

export function IssueDetailPanel({
  back,
  drawerTabs,
  selection,
  mode,
  presentation = mode,
  onToggleMode,
  nav,
  onNavigate,
  onClose,
  onAuthError,
  onRecord,
}: {
  back?: DrawerBack;
  drawerTabs?: DrawerTabs;
  selection: Selection;
  mode: DetailMode;
  /**
   * The unified workflow only: told whether the loaded ticket is a feature or a milestone, which
   * then open as the drawer and offer Open page. Absent while the experiment is off.
   */
  onRecord?: (key: string, record: boolean) => void;
  /**
   * `sheet` on a phone (drawer.ts): a Back control leads the bar and the expand toggle
   * goes, because a full-screen sheet has nothing to expand to. Defaults to `mode`.
   */
  presentation?: DetailPresentation;
  onToggleMode: () => void;
  nav: NavState;
  onNavigate: (target: NavTarget | null) => void;
  onClose: () => void;
  onAuthError: (error: AuthError) => void;
}) {
  const { state, detail, openPage, controller, requestOpen, setRequestOpen, gateRef, reviewGate, mode: uiMode, refresh } =
    useIssueDetail(selection, onAuthError, onRecord);
  const sheet = presentation === "sheet";
  const expanded = !sheet && mode === "full";
  const scrollerRef = useRef<HTMLDivElement>(null);
  // The sentinel sits right under the title: once it scrolls out, the bar carries the title.
  const { sentinelRef, outOfView } = useHeaderOutOfView(scrollerRef);

  return (
    // `aria-label` and the `aside` role are what the evidence scripts select on.
    <aside aria-label="Issue detail" className="flex h-full min-h-0 flex-col">
      <DetailBar
        back={back}
        selection={selection}
        detail={detail}
        presentation={presentation}
        expanded={expanded}
        nav={nav}
        onNavigate={onNavigate}
        onToggleMode={onToggleMode}
        onOpenPage={openPage}
        onClose={onClose}
        condensed={
          outOfView && detail && !sheet ? (
            <CondensedTitle detail={detail} selection={selection} controller={controller} onReview={reviewGate} />
          ) : null
        }
        overflow={
          sheet && detail ? (
            isIdeaDetail(detail) ? (
              <PlanOverflow workspace={detail.workspace} idea={planRecordOf(detail)!.idea} controller={controller} triggerClassName="size-11" />
            ) : (
              <OverflowMenu detail={detail} controller={controller} onRequestApproval={() => setRequestOpen(true)} triggerClassName="size-11" />
            )
          ) : null
        }
      />

      {/* A re-read failed while the ticket is still on screen: say so under the bar, with a retry. */}
      {state.kind === "ready" && state.stale ? <StaleBar message={state.stale.message} sheet={sheet} onRetry={refresh} /> : null}

      {/* ONE scroll container in every presentation. A sticky rail inside one scroll gets the
          two-column page without two scrollbars to choose between. */}
      <div ref={scrollerRef} className="staple-detail-scroll scrollbar-auto-hide empty-host min-h-0 flex-1 overflow-y-auto">
        {state.kind === "error" ? <IssueLoadFailure error={state.error} selection={selection} onClose={onClose} /> : null}
        {state.kind === "loading" ? <HeaderSkeleton presentation={presentation} expanded={expanded} /> : null}

        {detail ? (
          <DetailContent
            drawerTabs={drawerTabs}
            detail={detail}
            presentation={presentation}
            expanded={expanded}
            mode={uiMode}
            controller={controller}
            refresh={refresh}
            onAuthError={onAuthError}
            requestOpen={requestOpen}
            onRequestApproval={() => setRequestOpen(true)}
            onCloseRequest={() => setRequestOpen(false)}
            onReview={reviewGate}
            gateRef={gateRef}
            titleSentinelRef={sentinelRef}
          />
        ) : null}
      </div>

      {/* The phone's primary action: in the thumb's reach, never scrolled away. The sheet's
          own bottom padding keeps it above the home indicator (detail.css). */}
      {sheet && detail ? (
        <div data-detail-actionbar="" className="staple-detail-actionbar flex shrink-0 flex-col gap-2 border-t bg-card px-4 pt-3 pb-3">
          {/* A refusal from the bottom bar or the top bar's ⋯ shows here, next to the thumb
              that caused it, never at the top of a long scroll. */}
          <ActionRefusal controller={controller} className="max-h-[40vh] overflow-y-auto" />
          {isIdeaDetail(detail) ? (
            <PlanPrimary workspace={detail.workspace} idea={planRecordOf(detail)!.idea} controller={controller} size="lg" className="w-full" />
          ) : opensPlan(detail) ? (
            <OpenPlanAction workspace={detail.workspace} identifier={detail.issue.identifier} size="lg" className="w-full" />
          ) : (
            <>
              <PrimaryReason detail={detail} controller={controller} />
              <PrimaryAction detail={detail} controller={controller} onReview={reviewGate} size="lg" className="w-full" />
            </>
          )}
        </div>
      ) : null}
    </aside>
  );
}

/**
 * Why the primary cannot run, as one short line above it on the phone: a finger has no hover,
 * so the reason the desk gets as a tooltip is said out loud here.
 */
function PrimaryReason({ detail, controller }: { detail: IssueDetail; controller: IssueActionsController }) {
  const reason = primaryItem(contextOf(detail, controller)).disabledReason;
  if (!reason) return null;
  return (
    <p className="m-0 text-center text-label text-text-secondary wrap-anywhere" data-primary-reason="">
      {reason}
    </p>
  );
}

// ───────────────────────────────────────────────────────────────────── states

/**
 * WHY THE DETAIL HAS NOTHING TO SHOW. A ticket that is not there — a link to a ref that was
 * deleted or never existed, or to a workspace this page does not have — gets a plain
 * not-found state with a way out (lib/issue-url.ts words it). Anything else keeps the
 * error chip with the server's own sentence.
 */
function IssueLoadFailure({ error, selection, onClose }: { error: Error; selection: Selection; onClose: () => void }) {
  const session = useSession();
  const notFound = issueNotFoundText(error as Error & { status?: number }, selection, session);
  if (!notFound) {
    return (
      <div className="px-5 py-4">
        <ErrorState error={error} />
      </div>
    );
  }
  // The whole drawer has nothing: a page-size state, centred in the drawer's body.
  return (
    <EmptyState kind="missing" title={notFound.title} action={<EmptyStateAction onClick={onClose}>Close</EmptyStateAction>} data-issue-not-found="">
      {notFound.body}
    </EmptyState>
  );
}

/**
 * Loading keeps the bar and draws the header as three skeleton lines in the header's own
 * geometry (title, status row, facts line), so nothing jumps when the ticket arrives.
 */
function HeaderSkeleton({ presentation, expanded }: { presentation: DetailPresentation; expanded: boolean }) {
  const sheet = presentation === "sheet";
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading"
      data-detail-loading=""
      className={cn("flex w-full flex-col", expanded ? "mx-auto max-w-readable px-6 pt-8" : sheet ? "px-4 pt-3" : "px-6 pt-5")}
    >
      {sheet ? <Skeleton className="mb-1.5 h-4 w-40" /> : null}
      <Skeleton className={cn("w-3/4", sheet ? "h-[26px]" : "h-[30px]")} />
      <div className={cn("flex items-center gap-3", sheet ? "mt-2.5" : "mt-3")}>
        <Skeleton className="h-7 w-24 rounded-full" />
        <Skeleton className="h-4 w-56" />
      </div>
      <div className={cn("flex items-center gap-2", sheet ? "mt-2.5" : "mt-3.5")}>
        <Skeleton className="h-7 w-16" />
        <Skeleton className="h-7 w-20" />
        <Skeleton className="h-7 w-28" />
      </div>
    </div>
  );
}

/**
 * A re-read failed while the drawer still shows what it loaded: one slim line under the bar
 * that says so, with Try now. A live region, so it is read out when it appears.
 */
function StaleBar({ message, sheet, onRetry }: { message: string; sheet: boolean; onRetry: () => void }) {
  return (
    <div
      role="status"
      aria-live="polite"
      title={message}
      data-slot="stale-line"
      data-detail-stale=""
      className={cn(
        "flex min-h-9 shrink-0 items-center gap-2 border-b border-[var(--plain-tight-border)] bg-[var(--plain-tight-bg)] py-1.5 text-label text-[var(--plain-tight-fg)] dark:border-[color-mix(in_oklab,var(--plain-tight-fg)_40%,transparent)]",
        sheet ? "px-4" : "px-6",
      )}
    >
      <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1">The last refresh failed. This may be out of date.</span>
      <button
        type="button"
        onClick={onRetry}
        data-stale-retry=""
        className="focus-ring relative inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 font-medium hover:bg-surface-hover pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2.5 pointer-coarse:before:content-['']"
      >
        <RotateCw aria-hidden className="size-3" />
        Try now
      </button>
    </div>
  );
}

// ───────────────────────────────────────────────────────────────────── bar

function DetailBar({
  back,
  selection,
  detail,
  presentation,
  expanded,
  nav,
  onNavigate,
  onToggleMode,
  onOpenPage,
  onClose,
  overflow,
  condensed,
}: {
  selection: Selection;
  detail: IssueDetail | undefined;
  presentation: DetailPresentation;
  expanded: boolean;
  nav: NavState;
  onNavigate: (target: NavTarget | null) => void;
  onToggleMode: () => void;
  /** A feature or a milestone with the unified workflow on: Open page takes the expand toggle's place. */
  onOpenPage?: (() => void) | null;
  onClose: () => void;
  back?: DrawerBack;
  overflow: ReactNode;
  /** The title has scrolled out: this takes the breadcrumb's place, at the same height. */
  condensed?: ReactNode;
}) {
  const sheet = presentation === "sheet";
  const position = nav.index >= 0 && nav.total > 0 ? `${nav.index + 1} of ${nav.total}` : null;

  const historyBack = back && (
    <Button
      variant="ghost"
      size="sm"
      data-detail-history-back=""
      aria-label={`Back to ${back.label}`}
      aria-keyshortcuts="Alt+ArrowLeft"
      title={`Back to ${back.label} (Alt+Left)`}
      onClick={back.onClick}
      className={cn("max-w-36 gap-1", sheet ? "h-11 min-w-11 shrink text-[15px]" : "text-text-secondary")}
    >
      <ArrowLeft aria-hidden className="size-4" />
      <span className="truncate">{back.label}</span>
    </Button>
  );

  if (sheet) {
    return (
      <div className="staple-detail-sheet-bar flex h-14 shrink-0 items-center gap-1 border-b px-1" data-detail-bar="sheet">
        {historyBack ?? (
          <Button
            variant="ghost"
            onClick={onClose}
            aria-label="Back to the list"
            data-detail-back=""
            className="h-11 min-w-11 gap-0.5 px-2 text-[15px] font-normal text-foreground"
          >
            <ChevronLeft className="size-5" aria-hidden />
            Back
          </Button>
        )}
        <span className="min-w-0 flex-1 truncate text-right text-label text-text-tertiary tabular-nums" data-detail-position="">
          {position}
        </span>
        {onOpenPage ? (
          <Button variant="ghost" size="icon" className="focus-ring size-11" aria-label="Open page" data-detail-open-page="" onClick={onOpenPage}>
            <Maximize2 aria-hidden className="size-4" />
          </Button>
        ) : null}
        <NavButton direction="prev" target={nav.prev} nav={nav} onNavigate={onNavigate} icon={<ChevronUp className="size-5" />} large />
        <NavButton direction="next" target={nav.next} nav={nav} onNavigate={onNavigate} icon={<ChevronDown className="size-5" />} large />
        {overflow}
        {back && (
          <Button variant="ghost" size="icon" className="size-11" aria-label="Close detail" onClick={onClose}>
            <X aria-hidden className="size-5" />
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="staple-detail-bar flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4" data-detail-bar={condensed ? "condensed" : "full"}>
      {historyBack}
      {condensed ?? <Breadcrumb selection={selection} detail={detail} className="flex-1" />}
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        {position ? (
          <span className="mr-1.5 text-label whitespace-nowrap text-text-tertiary tabular-nums" data-detail-position="">
            {position}
          </span>
        ) : null}
        {/* Previous/next act on WHICH task the panel shows; expand and close act on the panel.
            A hairline between the two groups says so. Up is previous and down is next,
            matching the list they move through. */}
        <NavButton direction="prev" target={nav.prev} nav={nav} onNavigate={onNavigate} icon={<ChevronUp className="size-4" />} />
        <NavButton direction="next" target={nav.next} nav={nav} onNavigate={onNavigate} icon={<ChevronDown className="size-4" />} />
        <span aria-hidden className="mx-1 h-4 w-px bg-border" />
        {/* A feature's or a milestone's drawer (unified workflow): its track, compact, beside Open page. */}
        {onOpenPage && detail && !condensed ? <CompactTrack detail={detail} /> : null}
        {onOpenPage ? (
          <Button
            variant="outline"
            size="sm"
            data-detail-open-page=""
            aria-keyshortcuts="Meta+Enter Control+Enter"
            title="Open page (Ctrl or Cmd+Enter)"
            onClick={onOpenPage}
            className="focus-ring mr-1 h-7 gap-1.5 px-2 text-label"
          >
            <Maximize2 aria-hidden className="size-3.5" />
            Open page
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="icon"
            aria-label={expanded ? "Collapse to drawer" : "Expand to full screen"}
            aria-pressed={expanded}
            title={expanded ? "Collapse to drawer" : "Expand to full screen"}
            onClick={onToggleMode}
            className="focus-ring text-text-secondary"
          >
            {expanded ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          </Button>
        )}
        <Button variant="ghost" size="icon" aria-label="Close detail" title="Close (Esc)" onClick={onClose} className="focus-ring text-text-secondary">
          <X className="size-4" />
        </Button>
      </div>
    </div>
  );
}

/**
 * The bar once the title has scrolled out: the status, the number, the title and the primary
 * action, so what the header said is still on screen. The number keeps the breadcrumb's
 * `data-detail-identifier`, so there is always exactly one.
 */
function CondensedTitle({
  detail,
  selection,
  controller,
  onReview,
}: {
  detail: IssueDetail;
  selection: Selection;
  controller: IssueActionsController;
  onReview: () => void;
}) {
  const idea = isIdeaDetail(detail) ? planRecordOf(detail) : null;
  return (
    <div className="staple-detail-bar-condensed flex min-w-0 flex-1 items-center gap-2" data-detail-condensed="">
      {idea ? null : <StatusIcon status={detail.issue.status} className="size-4 shrink-0" />}
      <span className="shrink-0 text-body whitespace-nowrap text-text-tertiary tabular-nums" data-detail-identifier="">
        {referenceOf(selection, detail)}
      </span>
      <span className="min-w-0 flex-1 truncate text-body font-medium text-foreground" title={detail.issue.title}>
        {detail.issue.title}
      </span>
      <span className="shrink-0 [&_[data-action=primary]]:h-7 [&_[data-action=primary]]:px-2 [&_[data-action=primary]]:text-label [&_[data-plan-primary]]:h-7 [&_[data-plan-primary]]:px-2 [&_[data-plan-primary]]:text-label">
        {idea ? (
          <PlanPrimary workspace={detail.workspace} idea={idea.idea} controller={controller} />
        ) : opensPlan(detail) ? (
          <OpenPlanAction workspace={detail.workspace} identifier={detail.issue.identifier} />
        ) : (
          <PrimaryAction detail={detail} controller={controller} onReview={onReview} />
        )}
      </span>
    </div>
  );
}

/**
 * Where this task sits: its parents by TITLE (they are what a person recognises), each one a
 * link, then this task's own reference in the quietest register. Ancestor names truncate from
 * 220px; the reference never does. `nearest` (the phone, above the title) keeps only the
 * nearest parent.
 */
function Breadcrumb({
  selection,
  detail,
  className,
  nearest = false,
}: {
  selection: Selection;
  detail: IssueDetail | undefined;
  className?: string;
  nearest?: boolean;
}) {
  const session = useSession();
  const all = detail?.ancestors ?? [];
  const ancestors = nearest ? all.slice(-1) : all;
  const milestone = detail?.milestone && !(nearest && all.length > 0) ? detail.milestone : null;
  return (
    <nav aria-label="Ancestry" className={cn("flex min-w-0 items-center gap-1 text-label text-text-tertiary", className)} data-detail-breadcrumb="">
      {/* Membership is not a parent, but it is where this work sits: the plan comes first. */}
      {milestone && detail ? (
        <span className="flex min-w-0 items-center gap-1">
          <MilestoneCrumb milestone={milestone} workspace={detail.workspace} />
          <ChevronRight aria-hidden className="size-3.5 shrink-0" />
        </span>
      ) : null}
      {ancestors.map((ancestor) => (
        <span key={ancestor.id} className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            title={hasNoNumber(ancestor) ? ancestor.title : `${ancestor.identifier} · ${ancestor.title}`}
            onClick={() => {
              // A feature above this one opens as its page (unified workflow), as a "Part of" link does everywhere.
              if (unifiedWorkflowOn(session.labs) && hasRecordPage(ancestor.kind)) openRecordPage(session, detail!.workspace, ancestor.identifier);
              else session.open(detail!.workspace, ancestor.identifier);
            }}
            className="focus-ring relative max-w-[13.75rem] min-w-0 truncate rounded-md px-1 py-0.5 text-text-secondary hover:bg-surface-hover hover:text-foreground pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-3 pointer-coarse:before:content-['']"
          >
            {ancestor.title}
          </button>
          <ChevronRight aria-hidden className="size-3.5 shrink-0" />
        </span>
      ))}
      {/* Never wraps or truncates: on a phone the row gives its column to the title, so this is
          where the reference is read, and it has to read as one word. */}
      <span className="shrink-0 px-1 whitespace-nowrap" data-detail-identifier="">
        {referenceOf(selection, detail)}
      </span>
    </nav>
  );
}

/**
 * The quiet reference at the end of the breadcrumb. An unpromoted idea has no ticket number, so
 * it reads its idea number ("Idea" while an earlier build's draft has none); a promoted record
 * reads its ticket number with the idea number it kept. While a detail loads, a ref that is an id
 * or a stored key is not shown.
 */
function referenceOf(selection: Selection, detail: IssueDetail | undefined): string {
  if (detail) {
    const kept = planRecordOf(detail)?.idea.number ?? detail.issue.ideaNumber ?? null;
    if (isIdeaDetail(detail)) return kept ?? "Idea";
    return kept !== null && kept !== detail.issue.identifier ? `${detail.issue.identifier} · ${kept}` : detail.issue.identifier;
  }
  return readableDrawerRef(selection.ref) ?? "";
}

/**
 * One of the two navigation chevrons. The TITLE is why this is a component: a disabled icon
 * button with no explanation has three different reasons to be off (at the end of the list,
 * showing a task the list does not contain, no list at all), and enabled, the title names
 * the destination. The `aria-label` stays constant so it does not churn under a screen
 * reader every time the selection moves.
 */
function NavButton({
  direction,
  target,
  nav,
  onNavigate,
  icon,
  large = false,
}: {
  /** The phone sheet: a full 44×44 target, as every control on a touch screen gets. */
  large?: boolean;
  direction: "prev" | "next";
  target: NavTarget | null;
  nav: NavState;
  onNavigate: (target: NavTarget | null) => void;
  icon: ReactNode;
}) {
  const label = direction === "prev" ? "Previous task" : "Next task";
  const hint = direction === "prev" ? "K, or Alt+Up" : "J, or Alt+Down";

  let title: string;
  if (target) title = `${label} — ${target.ref}  (${hint})`;
  else if (nav.total === 0) title = `${label} — no list to move through in this view`;
  else if (nav.index < 0) title = `${label} — this issue is not in the current list`;
  else title = direction === "prev" ? "Already at the top of the list" : "Already at the end of the list";

  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      title={title}
      disabled={!target}
      data-detail-nav={direction}
      className={cn("focus-ring text-text-secondary pointer-coarse:min-w-11", large && "size-11")}
      onClick={() => onNavigate(target)}
    >
      {icon}
    </Button>
  );
}

// ──────────────────────────────────────────────────────────────── content

/**
 * Everything under the bar, for a loaded detail. Exported so a test can render the loaded
 * layout directly; the panel above only adds the fetch, the bar and the phone's action bar.
 */
export function DetailContent({
  drawerTabs,
  detail,
  presentation,
  expanded,
  mode,
  controller,
  refresh,
  onAuthError,
  requestOpen,
  onRequestApproval,
  onCloseRequest,
  onReview,
  gateRef,
  titleSentinelRef,
}: {
  drawerTabs?: DrawerTabs;
  detail: IssueDetail;
  presentation: DetailPresentation;
  expanded: boolean;
  mode: UiMode;
  controller: IssueActionsController;
  refresh: () => void;
  onAuthError: (error: AuthError) => void;
  requestOpen: boolean;
  onRequestApproval: () => void;
  onCloseRequest: () => void;
  onReview: () => void;
  gateRef?: RefObject<HTMLDivElement | null>;
  /** The zero-height marker under the title that the condensed bar watches. */
  titleSentinelRef?: Ref<HTMLDivElement>;
}) {
  const sheet = presentation === "sheet";
  const { issue } = detail;
  const gate = <GateSection detail={detail} controller={controller} requestOpen={requestOpen} onCloseRequest={onCloseRequest} />;
  const idea = isIdeaDetail(detail) ? planRecordOf(detail) : null;
  const horizon = horizonPlanOf(detail);
  const layout = sheet ? "sheet" : expanded ? "page" : "drawer";
  // Properties: the drawer's panel is remembered per person; the phone's sheet opens on demand.
  const [panelOpen, setPanelOpen] = usePropertiesOpen();
  const [sheetOpen, setSheetOpen] = useState(false);
  const propertiesId = `detail-properties-${issue.id}`;
  const toggle = sheet ? (
    <PropertiesToggle open={sheetOpen} sheet onToggle={() => setSheetOpen(true)} />
  ) : (
    <PropertiesToggle open={panelOpen} controls={propertiesId} onToggle={() => setPanelOpen(!panelOpen)} />
  );

  const header = (statusLine: ReactNode) => (
    <header data-detail-header="" className="flex min-w-0 flex-col">
      {sheet ? <Breadcrumb selection={{ workspace: detail.workspace, ref: issue.identifier }} detail={detail} nearest className="-ml-1 mb-1.5" /> : null}
      <InlineTitle issue={issue} workspace={detail.workspace} refresh={refresh} size={sheet ? "heading" : "display"} readOnly={idea ? !offers(idea.idea, "edit") : false} />
      <div ref={titleSentinelRef} aria-hidden className="h-0" data-detail-title-sentinel="" />
      {statusLine}
      {/* The expanded page has the rail; everywhere else the facts line carries what is read. */}
      {expanded ? null : (
        <DetailFacts detail={detail} controller={controller} refresh={refresh} className={sheet ? "mt-2.5" : "mt-3.5"}>
          {toggle}
        </DetailFacts>
      )}
      {!sheet && !expanded && panelOpen ? <PropertiesPanel id={propertiesId} detail={detail} mode={mode} refresh={refresh} /> : null}
      {sheet ? <PropertiesSheet detail={detail} mode={mode} refresh={refresh} open={sheetOpen} onOpenChange={setSheetOpen} /> : null}
    </header>
  );

  const frame = cn(
    "flex w-full flex-col",
    expanded
      ? // The page: a readable column and a rail, centred as one block so neither is
        // stranded on a wide screen. Below `lg` the rail moves above the content.
        "mx-auto max-w-[calc(var(--container-readable)+17.5rem+3.5rem)] gap-8 px-6 pt-8 pb-12 lg:flex-row lg:items-start lg:gap-14 lg:px-8"
      : sheet
        ? "px-4 pt-3 pb-6"
        : "px-6 pt-5 pb-10",
  );

  const rail = expanded ? (
    <PropertiesRail detail={detail} mode={mode} refresh={refresh} className="w-full shrink-0 max-lg:order-first lg:sticky lg:top-8 lg:w-[17.5rem] lg:border-l lg:pl-6" />
  ) : null;

  if (idea) {
    // An idea is a plan, not work: no status pill and no claim. Its state and the actions that
    // state offers lead; the Plan tab holds the rest.
    return (
      <div data-detail-layout={layout} data-detail-idea={idea.idea.id} className={frame}>
        <div className={cn("flex min-w-0 flex-1 flex-col", expanded && "lg:max-w-readable")}>
          {header(
            <IdeaStatusLine record={idea} className={sheet ? "mt-2.5" : "mt-3"}>
              {sheet ? null : (
                <div className="ml-auto flex shrink-0 items-center gap-1 pl-2">
                  <PlanPrimary workspace={detail.workspace} idea={idea.idea} controller={controller} />
                  <PlanOverflow workspace={detail.workspace} idea={idea.idea} controller={controller} />
                </div>
              )}
            </IdeaStatusLine>,
          )}
          {sheet ? null : <ActionRefusal controller={controller} className="mt-4" />}
          <DetailTabs drawerTabs={drawerTabs} detail={detail} sheet={sheet} refresh={refresh} onAuthError={onAuthError} />
        </div>
        {rail}
      </div>
    );
  }

  return (
    <div data-detail-layout={layout} className={frame}>
      <div className={cn("flex min-w-0 flex-1 flex-col", expanded && "lg:max-w-readable")}>
        {header(
          <StatusLine detail={detail} controller={controller} onRequestApproval={onRequestApproval} className={sheet ? "mt-2.5" : "mt-3"}>
            {sheet ? null : (
              <div className="ml-auto flex shrink-0 items-center gap-1 pl-2">
                {/* A milestone is a plan, not work: nobody starts it; its plan is edited on its page. */}
                {opensPlan(detail) ? <OpenPlanAction workspace={detail.workspace} identifier={issue.identifier} /> : <PrimaryAction detail={detail} controller={controller} onReview={onReview} />}
                <OverflowMenu detail={detail} controller={controller} onRequestApproval={onRequestApproval} />
              </div>
            )}
          </StatusLine>,
        )}

        {/* The notice slot (restyled in P2): source, live run, merged pull request, refusal, gate. */}
        <SourceCard detail={detail} />

        {/* A live autopilot run is working on this task: which one, and the way to it. */}
        <AutopilotNotice workspace={detail.workspace} issueId={issue.id} className="mt-3" />

        {/* A merged pull request offers Mark done; the status never moves on its own. */}
        <MergedPullRequestNotice detail={detail} controller={controller} className="mt-3" />

        {/* On a desk the refusal sits right under the controls that caused it. */}
        {sheet ? null : <ActionRefusal controller={controller} className="mt-4" />}

        <div ref={gateRef} tabIndex={-1} className="scroll-mt-4 outline-none empty:hidden [&:not(:empty)]:mt-5" data-detail-gate="">
          {gate}
        </div>

        {planRecordOf(detail)?.idea.promoted ? (
          <a data-original-idea href={ideaPlanHref(detail.workspace, issue.id)} className="focus-ring mt-3 inline-flex min-h-11 items-center text-label text-text-secondary hover:underline">
            Open original idea in Plan ↗
          </a>
        ) : null}
        {horizon ? <HorizonSection detail={detail} horizon={horizon.horizon} ideas={horizon.ideas} horizons={horizon.horizons} controller={controller} className="mt-5" /> : null}

        <DetailTabs drawerTabs={drawerTabs} detail={detail} sheet={sheet} refresh={refresh} onAuthError={onAuthError} />
      </div>
      {rail}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── status

const STATUS_PILL_REACH =
  "relative pointer-coarse:h-7 pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2 pointer-coarse:before:content-['']";

/**
 * The status in plain words: the pill (the one status control), one sentence and its quiet
 * time. `children` is the end of the line, where the desk puts its primary action and ⋯.
 */
function StatusLine({
  detail,
  controller,
  onRequestApproval,
  className,
  children,
}: {
  detail: IssueDetail;
  controller: IssueActionsController;
  onRequestApproval: () => void;
  className?: string;
  children?: ReactNode;
}) {
  const plan = planOf(detail);
  const ctx = contextOf(detail, controller);
  const queuedAncestor = detail.queuedBy ? detail.ancestors.find((a) => a.identifier === detail.queuedBy!.identifier) : undefined;
  const sentence = statusSentence(
    {
      ...ctx,
      issue: detail.issue,
      childrenTotal: detail.children.length,
      childrenDone: detail.children.filter((child) => statusCategory(child.status) === "done").length,
      openBlockers: openBlockerCount(detail),
      unreachable: ctx.unreachable,
      // The breadcrumb names the parent by title, so the sentence does too, never by id.
      queuedByTitle: queuedAncestor?.title ?? null,
      queuedByParent: Boolean(queuedAncestor && queuedAncestor.id === detail.issue.parentId),
    },
    statusCategory,
  );

  return (
    <div className={cn("flex min-w-0 items-center gap-x-3 gap-y-2 max-md:items-start", className)} data-status-line="">
      {/* Drawn at 28px everywhere and reached at 44px under a finger, never a 44px pill. */}
      <StatusMenu detail={detail} controller={controller} onRequestApproval={onRequestApproval} className={STATUS_PILL_REACH} />
      <p
        data-status-sentence=""
        data-tone={sentence.tone}
        className={cn(
          "m-0 flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1 text-body text-text-secondary wrap-anywhere max-md:pt-1",
          !plan && sentence.tone === "attention" && "text-foreground",
        )}
      >
        {plan ? <MilestoneSentence plan={plan} /> : null}
        {!plan && sentence.lead ? <span>{sentence.lead}</span> : null}
        {!plan && sentence.person ? <PersonChip name={sentence.person.name} kind={sentence.person.kind} className="max-w-full font-medium" /> : null}
        {!plan && sentence.tail ? <span>{sentence.tail}</span> : null}
        {!plan && sentence.at ? (
          <>
            <span aria-hidden className="text-text-tertiary">
              ·
            </span>
            <span className="text-text-tertiary">
              {sentence.atPrefix ? `${sentence.atPrefix} ` : ""}
              <RelativeTime iso={sentence.at} inSentence />
            </span>
          </>
        ) : null}
      </p>
      {children}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── facts

/** lib/api broadcasts an auth failure on its own channel; the page handles it there. */
const ignoreMembersAuthError = () => {};

/**
 * The facts line (STA-810 §4). What is read on every visit, each fact the editor for itself;
 * a fact with no value is not drawn, except the assignee. `children` is the Properties toggle,
 * at the right on a desk and after the last fact on a phone.
 */
function DetailFacts({
  detail,
  controller,
  refresh,
  className,
  children,
}: {
  detail: IssueDetail;
  controller: IssueActionsController;
  refresh: () => void;
  className?: string;
  children: ReactNode;
}) {
  const shape = factsShapeOf(detail);
  // Editors on the facts line report a refusal to the panel's one refusal slot, so the line
  // never breaks around a notice.
  const editor = { issue: detail.issue, workspace: detail.workspace, refresh, variant: "fact" as const, report: controller.report };
  return (
    <FactsLine className={className} data-facts-shape={shape}>
      {shape === "idea" ? (
        <IdeaFacts detail={detail} />
      ) : shape === "milestone" ? (
        <MilestoneFacts detail={detail} editor={editor} />
      ) : (
        <WorkFacts detail={detail} editor={editor} epic={shape === "epic"} />
      )}
      {children}
    </FactsLine>
  );
}

type FactEditor = { issue: IssueDetail["issue"]; workspace: string; refresh: () => void; variant: "fact"; report: IssueActionsController["report"] };

function WorkFacts({ detail, editor, epic }: { detail: IssueDetail; editor: FactEditor; epic: boolean }) {
  const time = planTimeOf(detail);
  const pullRequests = detailPullRequests(detail);
  return (
    <>
      <InlineKind {...editor} />
      <InlinePriority {...editor} />
      {epic ? <ScheduleFact detail={detail} editor={editor} /> : <AssigneeFact detail={detail} editor={editor} />}
      {time || pullRequests.length ? <FactSeparator /> : null}
      {time ? <TimeFact detail={detail} /> : null}
      {pullRequests.length ? <PullRequestFact entries={pullRequests} count={epic} /> : null}
      {epic ? null : (
        <button
          type="button"
          data-link-add=""
          aria-label="Link an issue or pull request"
          title="Link an issue or pull request"
          onClick={() => openLinkExternal({ workspace: detail.workspace, ref: detail.issue.id })}
          className={cn(FACT_CLASS, "w-7 justify-center px-0 text-text-tertiary hover:text-foreground")}
        >
          <Plus aria-hidden className="size-4" />
        </button>
      )}
    </>
  );
}

/** Who has it: a picker over the members of a shared workspace, else the name as a fact. */
function AssigneeFact({ detail, editor }: { detail: IssueDetail; editor: FactEditor }) {
  const session = useSession();
  const members = useMembersCache(detail.workspace, session.version, ignoreMembersAuthError);
  const { issue } = detail;
  if (members) return <InlineAssignee {...editor} members={members} />;
  return (
    <FactText property="Assignee" className={issue.assignee ? undefined : "text-text-secondary"}>
      {issue.assignee ? <PersonChip name={issue.assignee} kind={issue.assignee === issue.checkoutAgent ? "agent" : "human"} className="min-w-0" /> : "Unassigned"}
    </FactText>
  );
}

/**
 * An epic's place in the plan: its horizon when the unified workflow schedules epics, and its
 * milestone unless that is the horizon it already names (Properties' rule).
 */
function ScheduleFact({ detail, editor }: { detail: IssueDetail; editor: FactEditor }) {
  const milestone = detail.milestone && detail.milestone.id !== detail.epicHorizon?.effective?.id ? detail.milestone : null;
  const hasHorizon = Boolean(detail.epicHorizon && (detail.epicHorizon.horizon || detail.epicHorizon.effective));
  return (
    <>
      {hasHorizon && detail.epicHorizon ? <InlineHorizon {...editor} epic={detail.epicHorizon} /> : null}
      {milestone ? <MilestoneFact title={milestone.title} identifier={milestone.identifier} workspace={detail.workspace} via={milestone.via?.title ?? null} /> : null}
    </>
  );
}

function MilestoneFact({ title, identifier, workspace, via }: { title: string; identifier: string; workspace: string; via: string | null }) {
  const session = useSession();
  return (
    <FactItem
      property="Milestone"
      value={via ? `${title}, via ${via}` : title}
      verb="Open the milestone"
      data-detail-milestone={identifier}
      onClick={() => {
        if (unifiedWorkflowOn(session.labs)) openRecordPage(session, workspace, identifier);
        else session.open(workspace, identifier);
      }}
    >
      <MilestoneIcon aria-hidden className="size-3.5 shrink-0 text-text-secondary" />
      <span className="min-w-0 truncate">{title}</span>
    </FactItem>
  );
}

/** Time against the plan, opening Time. Drawn only when there is a plan or time spent. */
function TimeFact({ detail }: { detail: IssueDetail }) {
  const time = planTimeOf(detail)!;
  const words = planTimeWords(time);
  return (
    <FactItem property="Time" value={words.spoken} verb="Show time" onClick={() => openDetailTab("analytics")}>
      <Clock3 aria-hidden className="size-3.5 shrink-0 text-text-secondary" />
      <span className="tabular-nums">{words.figure}</span>
      {words.rest ? <span className="text-text-tertiary">{words.rest}</span> : null}
    </FactItem>
  );
}

const PR_STATE_WORDS: Record<PullRequestEntry["state"], string> = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed", unknown: "State unknown" };

/** One pull request's state as the fact says it, and the token colour that says it. */
function pullRequestState(entry: PullRequestEntry): { words: string; color: string } {
  if (entry.checks === "failing") return { words: "Checks failing", color: "var(--plain-risk-fg)" };
  if (entry.checks === "pending") return { words: "Checks pending", color: "var(--plain-tight-fg)" };
  if (entry.checks === "passing") return { words: "Checks passed", color: "var(--plain-ok-fg)" };
  return { words: PR_STATE_WORDS[entry.state], color: "var(--text-secondary)" };
}

const showPullRequests = () => {
  requestExternalSection("pull_request");
  openDetailTab("external-links");
};

/**
 * The pull request with its state and checks, or for a parent (`count`) or several, how many
 * with a failing mark. Opens the pull requests in External links (Connections after P5).
 */
function PullRequestFact({ entries, count }: { entries: PullRequestEntry[]; count: boolean }) {
  if (entries.length === 1 && !count) {
    const entry = entries[0]!;
    const state = pullRequestState(entry);
    const number = `#${entry.key.split("#").pop()}`;
    return (
      <FactItem property="Pull request" value={entryWords(entry)} verb="Show pull requests" data-link-pill="pull_request" onClick={showPullRequests}>
        <LinkGlyph kind="pull_request" tone={entryTone(entry)} className="size-3.5" />
        <span className="font-mono text-label">{number}</span>
        <span className="text-label" style={{ color: state.color }}>
          {state.words}
        </span>
      </FactItem>
    );
  }
  const tally = tallyOf(entries);
  return (
    <FactItem property="Pull requests" value={tallyWords(tally)} verb="Show pull requests" data-link-pill="pull_request" onClick={showPullRequests}>
      <LinkGlyph kind="pull_request" tone={leadingTone(entries.map(entryTone))} className="size-3.5" />
      {`${entries.length} pull request${entries.length === 1 ? "" : "s"}`}
      {tally.failing > 0 ? <ChecksMark checks="failing" className="size-3.5" /> : null}
    </FactItem>
  );
}

/** A milestone's facts: what it is, when it is due, its priority and its pace. */
function MilestoneFacts({ detail, editor }: { detail: IssueDetail; editor: FactEditor }) {
  const plan = planOf(detail)!;
  const pace = plan.goal?.pace ?? null;
  return (
    <>
      <FactText property="Kind">
        <MilestoneIcon aria-hidden className="size-3.5 shrink-0 text-text-secondary" />
        Milestone
      </FactText>
      <span className="inline-flex min-w-0 items-center px-1 text-body [&_button]:min-h-0" data-fact="due">
        <span className="sr-only">Due: </span>
        <MilestoneDue plan={plan} workspace={detail.workspace} />
      </span>
      <InlinePriority {...editor} />
      {pace && pace.verdict !== "no_target" ? (
        <FactItem property="Pace" value={PACE_WORDS[pace.verdict]} verb="Show the goal" onClick={() => openDetailTab("overview")}>
          {PACE_WORDS[pace.verdict]}
        </FactItem>
      ) : null}
    </>
  );
}

/** An idea's facts: it is an idea, where it is scheduled, its planned window and its parent. Each opens Plan. */
function IdeaFacts({ detail }: { detail: IssueDetail }) {
  const record = planRecordOf(detail)!;
  const { idea } = record;
  const toPlan = () => openDetailTab("plan");
  const window = idea.planned.start || idea.planned.target ? planWindowWords(idea.planned) : null;
  return (
    <>
      <FactText property="Kind">
        <span aria-hidden className="text-text-secondary">
          ◇
        </span>
        Idea
      </FactText>
      {record.horizon ? (
        <FactItem property="Horizon" value={record.horizon.name} verb="Show the plan" onClick={toPlan}>
          <span className="min-w-0 truncate">◇ {record.horizon.name}</span>
        </FactItem>
      ) : null}
      {window ? (
        <FactItem property="Planned" value={window} verb="Show the plan" onClick={toPlan}>
          {window}
        </FactItem>
      ) : null}
      {record.parent ? (
        <FactItem property="Part of" value={record.parent.title} verb="Show the plan" onClick={toPlan}>
          <span className="text-text-secondary">in</span>
          <span className="min-w-0 truncate">{record.parent.title}</span>
        </FactItem>
      ) : null}
    </>
  );
}

/**
 * Properties ▾ at the end of the facts line. On a desk it opens the panel in place (and is
 * remembered); on a phone it opens the sheet.
 */
function PropertiesToggle({ open, sheet = false, controls, onToggle }: { open: boolean; sheet?: boolean; controls?: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      data-properties-toggle=""
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      aria-haspopup={sheet ? "dialog" : undefined}
      onClick={onToggle}
      className={cn(
        "focus-ring relative inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-label whitespace-nowrap text-text-secondary hover:bg-surface-hover hover:text-foreground aria-expanded:bg-surface-hover aria-expanded:text-foreground pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2 pointer-coarse:before:content-['']",
        !sheet && "ml-auto",
      )}
    >
      Properties
      <ChevronDown aria-hidden className={cn("size-3.5 motion-safe:transition-transform motion-safe:duration-150", open && !sheet && "rotate-180")} />
    </button>
  );
}
