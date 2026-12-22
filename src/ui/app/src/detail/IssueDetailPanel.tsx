import { SourceCard } from "./SourceCard";
import { CoordinationNotices } from "./CoordinationNotices";
import { ReadinessStrip } from "./ReadinessStrip";
import { Rev, SourceKindIcon, VerdictWord } from "@/components/coordination/standing";
import { FollowUpHint } from "@/components/coordination/follow-up";
import { NarrowWatches } from "@/components/relate/WatchesEditor";
import { labEnabled } from "@/lib/labs";
import { BranchDiscoveryNote } from "@/integrations/BranchDiscoveryNote";
import { ExternalLinkAdd, ExternalPropertySummary } from "@/integrations/ExternalPropertySummary";
import { ideaPlanHref } from "./PlannedIdeaLinks";
import { ProvenanceChips } from "./Provenance";
/**
 * The detail panel's contents: the bar, the header (breadcrumb, title, status line, actions),
 * the properties, and the tab slot.
 *
 * This file knows nothing about any individual tab. It reads detail/tabs/registry.ts,
 * renders whatever is in it, and passes every tab the same props. The panel owns the fetch,
 * so a tab always gets a loaded `IssueDetail`.
 *
 * ── THE SHAPE, AND WHY ──────────────────────────────────────────────────────────────────
 *
 * Calm and typographic, one clear action, nothing that reads as a database dump:
 *
 *   1. A QUIET BAR. Where you are (the parent's title, not its id) and how to move: position
 *      in the list, previous/next, and the frame controls. Fixed height, never scrolls.
 *
 *   2. THE TITLE IS THE SUBJECT: `text-display` on a desk, `text-heading` on a phone.
 *
 *   3. ONE STATUS LINE IN PLAIN WORDS: the status pill (which is the only status control)
 *      and a sentence ("Being worked on by dux-shell · started 12 min ago"). The one primary
 *      action the state calls for sits at its end; every other verb is in ⋯.
 *
 *   4. PROPERTIES AS A QUIET LIST: people as chips, dates relative, priority as icon + word.
 *      The raw values sit behind "More details".
 *
 * Three presentations share one DOM and one scroll container:
 *
 *   drawer — one calm column; properties in a compact two-column list under the status line.
 *   full   — a readable column (`max-w-readable`) and a sticky properties rail to its right.
 *   sheet  — the phone: a compact bar (Back, "3 of 24", previous/next, ⋯), summary chips
 *            under the status line, and the primary action in a sticky bottom bar within
 *            thumb reach, above the home indicator.
 */
import { AutopilotNotice } from "@/components/autopilot/AutopilotBadge";
import { MergedPullRequestNotice } from "@/integrations/MergedPullRequestNotice";
import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Maximize2, Minimize2, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { getIssue, getQueue, getSettings } from "@/lib/api";
import type { AuthError } from "@/lib/api";
import { readState } from "@/lib/page-state";
import { selectionTarget, useSession, type Selection } from "@/lib/session";
import { settingValueIn, statusCategory, subscribeWorkspaceSettings, workspaceSettingsFor } from "@/lib/settings";
import type { IssueDetail, UiMode } from "@/lib/types";
import { useResource } from "@/lib/useStaple";
import { cn } from "./parts/cn";
import { ErrorState, LoadingState } from "@/views/ViewChrome";
import { EmptyState, EmptyStateAction, StaleLine } from "@/components/plain/States";
import { issueNotFoundText } from "@/lib/issue-url";
import type { DetailMode, DetailPresentation } from "./drawer";
import type { NavState, NavTarget } from "./navigation";
import { readableDrawerRef } from "./drawer-history";
import {
  ActionRefusal,
  contextOf,
  openBlockerCount,
  GateSection,
  OverflowMenu,
  PrimaryAction,
  StatusMenu,
  useIssueActions,
  type IssueActionsController,
} from "./IssueActions";
import { InlineAssignee, InlineHorizon, InlineKind, InlineLabels, InlinePriority, InlineProject, InlineTitle } from "./InlineProperties";
import { useMembersCache, useOtherMembersRule } from "@/lib/members";
import { EmptyValue, MoreDetails, PropertyList, PropertyRow, type PropertyLayout } from "./PropertyGrid";
import { PersonChip, RelativeTime } from "./parts";
import { MilestoneCrumb, MilestoneDue, MilestoneSentence, MilestoneValue, OpenPlanAction, opensPlan, planOf } from "./MilestoneParts";
import { offers, primaryItem, queueAheadOf, statusSentence } from "./plain-actions";
import { HorizonSection, IdeaStatusLine, PlanOverflow, PlanPrimary } from "./PlanActions";
import { hasNoNumber, horizonPlanOf, isIdeaDetail, planRecordOf } from "./plan-record";
import { unifiedWorkflowOn, useUnifiedWorkflow } from "@/lib/unified-workflow";
import { detailFacts } from "./properties";
import {
  anchorAfterScroll,
  anchorTarget,
  reserveFor,
  restoreAfterResize,
  scrollAfterTabSwitch,
  shrinkReserve,
  type PanelGeometry,
  type ReserveAnchor,
} from "./tab-scroll";
import { DetailTabStrip } from "./tabs/DetailTabStrip";
import { onOpenDetailTab, takeArrivalTab, visibleTabs } from "./tabs/registry";
import { hasRecordPage, openPageFromDrawer, openRecordPage } from "@/lib/record-page";
import { CompactTrack } from "./record/CompactTrack";
import { isTyping } from "@/lib/keyboard";
import { recordKindOf } from "./record/record-model";

interface DrawerTabs {
  tab: string;
  onTab: (id: string, identifier: string, tab: string) => void;
}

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
  const session = useSession();
  const sheet = presentation === "sheet";
  const expanded = !sheet && mode === "full";

  /**
   * By the issue the selection was pinned to once it loaded, not by the identifier it was
   * opened with: sync can move an open issue off its number, and the number then names
   * another issue (`selectionTarget`).
   */
  const target = selectionTarget(selection);
  const pinnedLoaded = useRef<{ workspace: string; id: string; version: number; detail: IssueDetail } | null>(null);
  const load = useCallback(
    (signal?: AbortSignal) => {
      const hit = pinnedLoaded.current;
      if (hit && hit.workspace === selection.workspace && hit.id === target && hit.version === session.version) {
        pinnedLoaded.current = null;
        return Promise.resolve(hit.detail);
      }
      return getIssue({ ws: selection.workspace, ref: target }, signal).then((loaded) => {
        pinnedLoaded.current = { workspace: selection.workspace, id: loaded.issue.id, version: session.version, detail: loaded };
        return loaded;
      });
    },
    [selection.workspace, target, session.version],
  );
  const resource = useResource(load, [selection.workspace, target, session.version], onAuthError);
  // A ticket that loaded stays when a later re-read fails, under the stale line (lib/page-state.ts).
  const state = readState(resource);

  const detail = resource.data;
  const issue = detail?.issue;
  const { pin } = session;
  useEffect(() => {
    if (issue) pin(selection.workspace, selection.ref, issue.id);
  }, [issue, pin, selection.workspace, selection.ref]);

  // The unified workflow: a feature or a milestone can be shown as its page (lib/record-page.ts).
  const recordKind = onRecord && detail ? recordKindOf(detail) : null;
  useEffect(() => {
    if (onRecord && detail) onRecord(`${selection.workspace}:${selection.ref}`, recordKind !== null);
  }, [onRecord, detail, recordKind, selection.workspace, selection.ref]);
  const openPage = useMemo(() => {
    if (!detail || recordKind === null) return null;
    // Every page opens on Overview (the epic's ruling), whichever tab the drawer was on.
    return () => openPageFromDrawer();
  }, [detail, recordKind]);
  // Cmd or Ctrl+Enter, anywhere in the drawer but a field: the page. The drawer holds the focus
  // (Radix traps it), so a key on the window is a key in the drawer.
  useEffect(() => {
    if (!openPage) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || isTyping(event.target)) return;
      // In the drawer, or nowhere (the page it came back from took the focus with it).
      const target = event.target instanceof Element ? event.target : null;
      if (target !== document.body && !target?.closest("[data-detail-overlay]")) return;
      event.preventDefault();
      openPage();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openPage]);

  // Strict queue: the plan row that has to be taken first, read the way the Queue view reads
  // it. Only fetched when the workspace's policy is strict.
  const queueAhead = useQueueAhead(selection.workspace, detail?.issue.id, onAuthError, session.version);
  const controller = useIssueActions(session.refresh, { queueAhead, workspaces: session.workspaces.map((w) => w.slug) });
  const [requestOpen, setRequestOpen] = useState(false);
  const gateRef = useRef<HTMLDivElement>(null);
  const reviewGate = useCallback(() => {
    const element = gateRef.current;
    if (!element) return;
    element.scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    element.focus({ preventScroll: true });
  }, []);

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

      {/* ONE scroll container in every presentation. A sticky rail inside one scroll gets the
          two-column page without two scrollbars to choose between. */}
      <div className="staple-detail-scroll scrollbar-auto-hide empty-host min-h-0 flex-1 overflow-y-auto">
        {state.kind === "error" ? <IssueLoadFailure error={state.error} selection={selection} onClose={onClose} /> : null}
        {state.kind === "ready" && state.stale ? <StaleLine message={state.stale.message} /> : null}
        {state.kind === "loading" ? (
          <div className="px-5 py-4">
            <LoadingState rows={4} />
          </div>
        ) : null}

        {detail ? (
          <DetailContent
            drawerTabs={drawerTabs}
            detail={detail}
            presentation={presentation}
            expanded={expanded}
            mode={session.mode}
            controller={controller}
            refresh={session.refresh}
            onAuthError={onAuthError}
            requestOpen={requestOpen}
            onRequestApproval={() => setRequestOpen(true)}
            onCloseRequest={() => setRequestOpen(false)}
            onReview={reviewGate}
            gateRef={gateRef}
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
  const reason = primaryItem(contextOf(detail, controller))?.disabledReason;
  if (!reason) return null;
  return (
    <p className="m-0 text-center text-label text-text-secondary wrap-anywhere" data-primary-reason="">
      {reason}
    </p>
  );
}

/** The strict queue's head for this task, or null (policy off, not loaded, or nothing ahead). */
export function useQueueAhead(
  ws: string | undefined,
  issueId: string | undefined,
  onAuthError: (error: AuthError) => void,
  version: number,
): { identifier: string; title: string } | null {
  const cachedSettings = useSyncExternalStore(
    subscribeWorkspaceSettings,
    () => workspaceSettingsFor(ws),
    () => undefined,
  );
  const needsSettings = Boolean(ws) && cachedSettings === undefined;
  const settings = useResource(
    useCallback((signal?: AbortSignal) => (needsSettings && ws ? getSettings({ ws }, signal) : Promise.resolve(null)), [needsSettings, ws]),
    [needsSettings, ws, version],
    onAuthError,
  );
  const effectiveSettings = cachedSettings ?? settings.data ?? undefined;
  const strict = effectiveSettings ? settingValueIn(effectiveSettings, "queue.policy")?.value === "strict" : false;
  const queue = useResource(
    useCallback((signal?: AbortSignal) => (ws && strict ? getQueue({ ws }, signal) : Promise.resolve(null)), [ws, strict]),
    [ws, strict, version],
    onAuthError,
  );
  // The member rule, as the store's strict check applies it: another member's ticket is never ahead.
  const session = useSession();
  const isOtherMembers = useOtherMembersRule(strict ? ws : undefined, version, onAuthError as (error: Error) => void, session.issues.data);
  return strict && queue.data && issueId ? queueAheadOf(queue.data.effective, issueId, isOtherMembers) : null;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// ───────────────────────────────────────────────────────────────────── bar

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
        <span className="min-w-0 flex-1 truncate text-center text-label text-text-tertiary tabular-nums" data-detail-position="">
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
    <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
      {historyBack}
      <Breadcrumb selection={selection} detail={detail} className="flex-1" />
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        {position ? (
          <span className="mr-1.5 text-label text-text-tertiary tabular-nums" data-detail-position="">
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
        {onOpenPage && detail ? <CompactTrack detail={detail} /> : null}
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
 * Where this task sits: its parents by TITLE (they are what a person recognises), each one a
 * link, then this task's own reference in the quietest register. Truncates rather than wraps.
 */
function Breadcrumb({ selection, detail, className }: { selection: Selection; detail: IssueDetail | undefined; className?: string }) {
  const session = useSession();
  const ancestors = detail?.ancestors ?? [];
  const milestone = detail?.milestone ?? null;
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
            className="focus-ring max-w-[18rem] min-w-0 truncate rounded-md px-1 py-0.5 text-text-secondary hover:bg-surface-hover hover:text-foreground pointer-coarse:py-2"
          >
            {ancestor.title}
          </button>
          <ChevronRight aria-hidden className="size-3.5 shrink-0" />
        </span>
      ))}
      {/* Never wraps: on a phone the row gives its column to the title, so this is where the
          reference is read, and it has to read as one word. */}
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
}) {
  const sheet = presentation === "sheet";
  const { issue } = detail;
  const gate = <GateSection detail={detail} controller={controller} requestOpen={requestOpen} onCloseRequest={onCloseRequest} />;
  const idea = isIdeaDetail(detail) ? planRecordOf(detail) : null;
  const horizon = horizonPlanOf(detail);

  if (idea) {
    // An idea is a plan, not work: no status pill, no claim, no properties grid. Its state and the
    // actions that state offers lead; the Plan tab holds the rest.
    return (
      <div data-detail-layout={sheet ? "sheet" : expanded ? "page" : "drawer"} data-detail-idea={idea.idea.id} className={cn("flex w-full flex-col", expanded ? "mx-auto max-w-readable px-6 pt-8 pb-12" : sheet ? "px-4 pt-3 pb-6" : "px-6 pt-6 pb-10")}>
        {sheet ? <Breadcrumb selection={{ workspace: detail.workspace, ref: issue.id }} detail={detail} className="-ml-1 mb-1.5" /> : null}
        <InlineTitle issue={issue} workspace={detail.workspace} refresh={refresh} size={sheet ? "heading" : "display"} readOnly={!offers(idea.idea, "edit")} />
        <IdeaStatusLine record={idea} className="mt-3">
          {sheet ? null : (
            <div className="ml-auto flex shrink-0 items-center gap-1 pl-2">
              <PlanPrimary workspace={detail.workspace} idea={idea.idea} controller={controller} />
              <PlanOverflow workspace={detail.workspace} idea={idea.idea} controller={controller} />
            </div>
          )}
        </IdeaStatusLine>
        <ProvenanceChips detail={detail} className="mt-3" />
        {sheet ? null : <ActionRefusal controller={controller} className="mt-4" />}
        <DetailTabs drawerTabs={drawerTabs} detail={detail} sheet={sheet} refresh={refresh} onAuthError={onAuthError} />
      </div>
    );
  }

  return (
    <div
      data-detail-layout={sheet ? "sheet" : expanded ? "page" : "drawer"}
      className={cn(
        "flex w-full flex-col",
        expanded
          ? // The page: a readable column and a rail, centred as one block so neither is
            // stranded on a wide screen. Below `lg` the rail moves above the content.
            "mx-auto max-w-[calc(var(--container-readable)+17.5rem+3.5rem)] gap-8 px-6 pt-8 pb-12 lg:flex-row lg:items-start lg:gap-14 lg:px-8"
          : sheet
            ? "px-4 pt-3 pb-6"
            : "px-6 pt-6 pb-10",
      )}
    >
      <div className={cn("flex min-w-0 flex-1 flex-col", expanded && "lg:max-w-readable")}>
        {sheet ? <Breadcrumb selection={{ workspace: detail.workspace, ref: issue.identifier }} detail={detail} className="-ml-1 mb-1.5" /> : null}

        <InlineTitle issue={issue} workspace={detail.workspace} refresh={refresh} size={sheet ? "heading" : "display"} />

        <StatusLine detail={detail} controller={controller} withPill={!sheet} onRequestApproval={onRequestApproval} className="mt-3">
          {sheet ? null : (
            <div className="ml-auto flex shrink-0 items-center gap-1 pl-2">
              {/* A milestone is a plan, not work: nobody starts it; its plan is edited on its page. */}
              {opensPlan(detail) ? <OpenPlanAction workspace={detail.workspace} identifier={issue.identifier} /> : <PrimaryAction detail={detail} controller={controller} onReview={onReview} />}
              <OverflowMenu detail={detail} controller={controller} onRequestApproval={onRequestApproval} />
            </div>
          )}
        </StatusLine>
        {/* Where it stands against its sources (I-STA-9 §4.6): the strip, the notice cards, then the Source card. */}
        {detail.readiness ? <ReadinessStrip readiness={detail.readiness} className="mt-3" /> : null}
        <CoordinationNotices detail={detail} refresh={refresh} className="mt-3" />
        <SourceCard detail={detail} />

        {/* Where it came from: the idea and row Scaffold made it from, the ticket that sparked it. */}
        <ProvenanceChips detail={detail} className="mt-3" />

        {sheet ? <SummaryChips detail={detail} controller={controller} refresh={refresh} onRequestApproval={onRequestApproval} className="mt-4" /> : null}

        {/* A live autopilot run is working on this task: which one, and the way to it. */}
        <AutopilotNotice workspace={detail.workspace} issueId={issue.id} className="mt-3" />

        {/* A merged pull request offers Mark done; the status never moves on its own. */}
        <MergedPullRequestNotice detail={detail} controller={controller} className="mt-3" />

        {/* On a desk the refusal sits right under the controls that caused it. */}
        {sheet ? null : <ActionRefusal controller={controller} className="mt-4" />}

        <div ref={gateRef} tabIndex={-1} className="scroll-mt-4 outline-none empty:hidden [&:not(:empty)]:mt-5" data-detail-gate="">
          {gate}
        </div>

        {planRecordOf(detail)?.idea.promoted ? <a data-original-idea href={ideaPlanHref(detail.workspace, issue.id)} className="focus-ring mt-3 inline-flex min-h-11 items-center text-label text-text-secondary hover:underline">Open original idea in Plan ↗</a> : null}
        {horizon ? <HorizonSection detail={detail} horizon={horizon.horizon} ideas={horizon.ideas} horizons={horizon.horizons} controller={controller} className="mt-5" /> : null}

        {!sheet && !expanded ? (
          <section aria-label="Properties" className="mt-6 border-t pt-4">
            <Properties detail={detail} layout="grid" mode={mode} refresh={refresh} />
          </section>
        ) : null}

        {sheet ? (
          <section aria-label="Properties" className="mt-3">
            <MoreDetails facts={detailFacts(detail, mode)}>
              <Properties detail={detail} layout="rail" mode={mode} refresh={refresh} phone />
            </MoreDetails>
          </section>
        ) : null}

        <DetailTabs drawerTabs={drawerTabs} detail={detail} sheet={sheet} refresh={refresh} onAuthError={onAuthError} />
      </div>

      {expanded ? (
        <aside
          aria-label="Properties"
          data-detail-rail=""
          className="w-full shrink-0 max-lg:order-first lg:sticky lg:top-8 lg:w-[17.5rem] lg:border-l lg:pl-6"
        >
          <Properties detail={detail} layout="rail" mode={mode} refresh={refresh} />
        </aside>
      ) : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── status

/**
 * The status in plain words: the pill (the one status control) and one sentence. `children`
 * is the end of the line, where the desktop puts its primary action and ⋯.
 */
function StatusLine({
  detail,
  controller,
  withPill,
  onRequestApproval,
  className,
  children,
}: {
  detail: IssueDetail;
  controller: IssueActionsController;
  withPill: boolean;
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
    <div className={cn("flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2", className)} data-status-line="">
      {withPill ? <StatusMenu detail={detail} controller={controller} onRequestApproval={onRequestApproval} /> : null}
      <p
        data-status-sentence=""
        data-tone={sentence.tone}
        className={cn("m-0 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-body text-text-secondary wrap-anywhere", !plan && sentence.tone === "attention" && "text-foreground")}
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

// ─────────────────────────────────────────────────────────── properties

/** lib/api broadcasts an auth failure on its own channel; the page handles it there. */
const ignoreMembersAuthError = () => {};

/**
 * The readable properties. Kind leads (what IS this), then priority, the people, where it is
 * filed, and when things happened. Kind, priority, project and labels are editable where they
 * are read; the rest are facts. The raw values follow behind "More details" (except on the
 * phone, where the whole list is itself inside that disclosure).
 */
export function Properties({
  detail,
  layout,
  mode,
  refresh,
  phone = false,
}: {
  detail: IssueDetail;
  layout: PropertyLayout;
  mode: UiMode;
  refresh: () => void;
  /** Inside the phone's "More details": the chips already carry kind, priority and assignee. */
  phone?: boolean;
}) {
  const { issue, workspace } = detail;
  const editor = { issue, workspace, refresh };
  const plan = planOf(detail);
  // A shared workspace's members make the assignee a picker; without them it stays a fact.
  const session = useSession();
  const members = useMembersCache(workspace, session.version, ignoreMembersAuthError);

  return (
    <div className="flex flex-col gap-3">
      <PropertyList layout={layout}>
        {phone ? null : (
          <>
            <PropertyRow label="Kind">
              <InlineKind {...editor} />
            </PropertyRow>
            <PropertyRow label="Priority">
              <InlinePriority {...editor} />
            </PropertyRow>
            <PropertyRow label="Assignee">
              {members ? (
                <InlineAssignee {...editor} members={members} />
              ) : issue.assignee ? (
                <PersonChip name={issue.assignee} kind={issue.assignee === issue.checkoutAgent ? "agent" : "human"} />
              ) : (
                <EmptyValue>No one yet</EmptyValue>
              )}
            </PropertyRow>
          </>
        )}
        <PropertyRow label="Project">
          <InlineProject {...editor} />
        </PropertyRow>
        {detail.epicHorizon ? (
          <PropertyRow label="Horizon">
            <InlineHorizon {...editor} epic={detail.epicHorizon} />
          </PropertyRow>
        ) : null}
        {/* A plain epic's Horizon row already names the horizon it sits on; the Milestone row would only repeat it. */}
        {detail.milestone && detail.milestone.id !== detail.epicHorizon?.effective?.id ? (
          <PropertyRow label="Milestone">
            <MilestoneValue milestone={detail.milestone} workspace={workspace} />
          </PropertyRow>
        ) : null}
        {detail.uses?.length ? (
          <PropertyRow label="Uses" span>
            <UsesValue uses={detail.uses} detail={detail} />
          </PropertyRow>
        ) : null}
        {detail.uses?.some((use) => use.watches.length) ? (
          <PropertyRow label="Watches" span>
            <span className="min-w-0 font-mono text-label wrap-anywhere" data-watches="">
              {[...new Set(detail.uses.flatMap((use) => use.watches))].join(", ")}
            </span>
          </PropertyRow>
        ) : null}
        {issue.paths?.length ? (
          // The files the ticket declares it will change: what overlap detection predicts with before a branch exists.
          <PropertyRow label="Paths" span>
            <span className="flex min-w-0 flex-wrap gap-1" data-paths="">
              {issue.paths.map((path) => (
                <span key={path} className="min-w-0 rounded-sm bg-surface-sunken px-1.5 font-mono text-label wrap-anywhere" data-path={path}>
                  {path}
                </span>
              ))}
            </span>
          </PropertyRow>
        ) : null}
        {plan ? (
          <>
            <PropertyRow label="Due">
              <MilestoneDue plan={plan} workspace={detail.workspace} />
            </PropertyRow>
            {plan.milestone.startDate ? (
              <PropertyRow label="Starts">
                <span>{plan.milestone.startDate}</span>
              </PropertyRow>
            ) : null}
          </>
        ) : null}
        {issue.startedAt ? (
          <PropertyRow label="Started">
            <RelativeTime iso={issue.startedAt} inSentence />
          </PropertyRow>
        ) : null}
        {issue.completedAt ? (
          <PropertyRow label="Finished">
            <RelativeTime iso={issue.completedAt} inSentence />
          </PropertyRow>
        ) : null}
        {issue.cancelledAt ? (
          <PropertyRow label="Cancelled">
            <RelativeTime iso={issue.cancelledAt} inSentence />
          </PropertyRow>
        ) : null}
        <PropertyRow label="Updated">
          <RelativeTime iso={issue.updatedAt} inSentence />
        </PropertyRow>
        <PropertyRow label="Created">
          <RelativeTime iso={issue.createdAt} inSentence />
        </PropertyRow>
        {detail.branch ? (
          <PropertyRow label="Branch" span>
            <span className="min-w-0 wrap-anywhere" data-branch={detail.branch.source}>
              {detail.branch.name}
              {detail.branch.base ? <span className="text-text-tertiary">{` · base ${detail.branch.base}`}</span> : null}
              {detail.branch.source === "comment" ? <span className="text-text-tertiary"> · from a comment</span> : null}
            </span>
            {detail.pullRequestDiscovery ? <BranchDiscoveryNote notice={detail.pullRequestDiscovery} /> : null}
          </PropertyRow>
        ) : null}
        {!phone ? (
          <>
            <PropertyRow label="Linked issues" span>
              <ExternalPropertySummary detail={detail} kind="issue" refresh={refresh} />
            </PropertyRow>
            <PropertyRow label="Pull requests" span>
              <ExternalPropertySummary detail={detail} kind="pull_request" refresh={refresh} />
            </PropertyRow>
          </>
        ) : null}
        <PropertyRow label="Labels" span>
          <InlineLabels {...editor} />
        </PropertyRow>
      </PropertyList>
      {phone ? null : <MoreDetails facts={detailFacts(detail, mode)} />}
    </div>
  );
}

/**
 * The Uses row (I-STA-9 §4.6): each source this ticket uses, its revision pill and its verdict,
 * `FDS equipment vocabulary  r1 → r2  ● Behind`. The name opens the source's ticket.
 */
function UsesValue({ uses, detail }: { uses: NonNullable<IssueDetail["uses"]>; detail: IssueDetail }) {
  const session = useSession();
  // Narrowing an existing relation writes it, so it needs coordination on in this ticket's workspace.
  const canNarrow = labEnabled(session.labs, "coordination", detail.workspace);
  return (
    <span className="flex min-w-0 flex-col gap-1" data-uses="">
      {uses.map((use) => (
        <span key={`${use.workspace}/${use.ref}`} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5" data-use={use.ref} data-state={use.state}>
          <SourceKindIcon kind={use.kind} />
          <button
            type="button"
            className="focus-ring min-w-0 truncate rounded-sm text-left enabled:hover:underline"
            disabled={!use.workspace || (session.mode === "workspace" && use.workspace !== session.workspaces[0]?.slug)}
            onClick={() => use.workspace && session.open(use.workspace, use.ref)}
          >
            {use.source}
          </button>
          <Rev pill={use.pill} />
          {use.followUpRef || use.verifiedVia ? (
            <FollowUpHint followUpRef={use.followUpRef} verifiedVia={use.verifiedVia} revision={use.revision} workspace={detail.workspace} className="text-label" />
          ) : (
            <VerdictWord verdict={use.compatibility} figure={false} className="text-label" />
          )}
          {use.speculative ? <span className="text-caption text-text-tertiary">speculative</span> : null}
          {use.narrowed && !use.followUpRef && !use.verifiedVia ? (
            <span className="w-full text-caption text-text-tertiary" data-use-narrowed="">
              {use.narrowed.spared
                ? `${use.revision ?? "The change"} changed nothing it watches`
                : `${use.narrowed.matched} of ${use.narrowed.total} changed files match`}
            </span>
          ) : null}
          {use.hint ? <span className="w-full text-caption text-text-tertiary">{use.hint}</span> : null}
          {canNarrow && (use.kind === "paths" || use.kind === "tags") ? (
            <NarrowWatches
              ws={detail.workspace}
              consumer={detail.issue.identifier}
              producer={use.ref}
              type={use.type}
              paths={use.watches}
              suggestions={use.sourceTracks}
              ticket={detail.issue.identifier}
              onSaved={() => session.refresh()}
              trigger={
                <button type="button" className="focus-ring rounded-sm text-caption text-text-tertiary hover:text-foreground hover:underline" data-narrow-use={use.ref}>
                  Narrow what it watches
                </button>
              }
            />
          ) : null}
        </span>
      ))}
    </span>
  );
}

/**
 * The phone's summary: status, priority, kind and the assignee as wrapping chips, each a
 * finger-sized control (the status and the two editors) or a fact (the person).
 */
function SummaryChips({
  detail,
  controller,
  refresh,
  onRequestApproval,
  className,
}: {
  detail: IssueDetail;
  controller: IssueActionsController;
  refresh: () => void;
  onRequestApproval: () => void;
  className?: string;
}) {
  const { issue, workspace } = detail;
  // Chip editors report a refusal to the panel's one refusal slot instead of drawing it inside
  // the chip row, where it would break the row and fall out of view on a phone.
  const editor = { issue, workspace, refresh, variant: "chip" as const, report: controller.report };
  const session = useSession();
  const members = useMembersCache(workspace, session.version, ignoreMembersAuthError);
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)} data-summary-chips="">
      <StatusMenu detail={detail} controller={controller} onRequestApproval={onRequestApproval} className="h-9 px-3" />
      <InlinePriority {...editor} />
      <InlineKind {...editor} />
      {members ? (
        <InlineAssignee {...editor} members={members} />
      ) : (
      <span className="inline-flex h-9 max-w-full min-w-0 items-center rounded-full border border-border bg-surface-raised px-3 text-label font-medium pointer-coarse:h-11" data-summary-assignee="">
        {issue.assignee ? (
          <PersonChip name={issue.assignee} kind={issue.assignee === issue.checkoutAgent ? "agent" : "human"} />
        ) : (
          <span className="text-text-tertiary">No assignee</span>
        )}
      </span>
      )}
      <ExternalPropertySummary detail={detail} kind="issue" compact />
      <ExternalPropertySummary detail={detail} kind="pull_request" compact />
      <ExternalLinkAdd detail={detail} />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────── tabs

/**
 * The tab strip. Sticky, so it is still reachable a thousand rows into an activity feed. On
 * a desk it is an underlined strip; on the phone a scrollable segmented control that never
 * clips a label mid-word: the edges fade while there is more to scroll, and the active tab
 * is scrolled into view.
 *
 * Switching tabs never moves the strip (tab-scroll.ts): a strip in view is left alone, and a
 * strip that was stuck stays stuck with the new tab starting right under it. A switch made
 * while scrolled gives the panels just enough reserve that a loading or short tab cannot clamp
 * the scroll; it shrinks away as the reader scrolls back up.
 */
function DetailTabs({
  drawerTabs,
  detail,
  sheet,
  refresh,
  onAuthError,
}: {
  drawerTabs?: DrawerTabs;
  detail: IssueDetail;
  sheet: boolean;
  refresh: () => void;
  onAuthError: (error: AuthError) => void;
}) {
  // A return visit carries its own tab even when the selection ref is a UUID.
  const [tab, setTab] = useState(() => takeArrivalTab(detail.issue.identifier) ?? drawerTabs?.tab ?? "overview");
  const unified = useUnifiedWorkflow();
  const tabs = visibleTabs(detail, { unified });
  const active = tabs.some((t) => t.id === tab) ? tab : (tabs[0]?.id ?? "overview");
  const onTab = drawerTabs?.onTab;
  const label = isIdeaDetail(detail) ? planRecordOf(detail)?.idea.number ?? detail.issue.ideaNumber ?? "Idea" : detail.issue.identifier;
  useLayoutEffect(() => {
    onTab?.(detail.issue.id, label, active);
  }, [onTab, detail.issue.id, label, active]);
  const { sentinelRef, panelsRef, reserve, selectTab, holdScroll } = useTabScroll(detail, active, setTab);
  /**
   * A tab asking to hand the reader to another tab (Details' worklog "Show all" lands on
   * Documents). This file subscribes to a verb and sets its own state; see
   * `onOpenDetailTab` in tabs/registry.ts for why it is an event and not a prop.
   */
  useEffect(() => onOpenDetailTab(selectTab), [selectTab]);
  const stuck = useStuck(sentinelRef);

  return (
    <Tabs value={active} onValueChange={selectTab} className={cn("gap-0", sheet ? "mt-5" : "mt-8")}>
      {/* Zero-height marker just above the strip: once it scrolls out, the strip is stuck
          and content runs under it, so the strip grows a hairline to separate the two. */}
      <div ref={sentinelRef} aria-hidden className="h-0" />
      <div
        className={cn("sticky top-0 z-10 bg-card transition-[border-color,box-shadow] duration-150", sheet ? "-mx-4 border-b border-transparent px-4 py-2" : "border-b")}
        data-detail-tabs=""
        data-stuck={stuck ? "" : undefined}
      >
        <DetailTabStrip sheet={sheet} label="Issue detail tabs" items={tabs.map((t) => ({ id: t.id, label: t.label, count: t.count?.(detail) ?? null }))} active={active} />
      </div>
      <div ref={panelsRef} data-detail-tabpanels="" style={reserve !== null ? { minHeight: reserve } : undefined}>
        {tabs.map((definition) => {
          const Tab = definition.component;
          return (
            <TabsContent key={definition.id} value={definition.id} className="pt-5">
              <Tab detail={detail} workspace={detail.workspace} onAuthError={onAuthError} refresh={refresh} holdScroll={holdScroll} />
            </TabsContent>
          );
        })}
      </div>
    </Tabs>
  );
}

/** The drawer and the record page share one scroll reserve. Only the page remembers
 * how far into each tab the reader had scrolled beyond the sticky strip. */
export function useTabScroll(detail: IssueDetail, active: string, setTab: (next: string) => void, remember = false) {
  const saved = useRef<Record<string, number>>({});
  const sentinelRef = useRef<HTMLDivElement>(null);
  const panelsRef = useRef<HTMLDivElement>(null);
  /** The panels' min-height while a stuck switch needs one, else null (tab-scroll.ts). */
  const [reserve, setReserve] = useState<number | null>(null);
  /** Where the reserve is holding the scroll: the stuck point, or a position (tab-scroll.ts). */
  const anchorRef = useRef<ReserveAnchor>({ kind: "at", scrollTop: 0 });
  useReserveRelease(reserve, setReserve, sentinelRef, panelsRef, anchorRef);
  // A new task starts without one. (The panel is also remounted per task; this does not rely on it.)
  useEffect(() => setReserve(null), [detail.issue.id]);
  useEffect(() => {
    saved.current = {};
  }, [detail.issue.id]);
  /** Where the scroll goes once the new tab has rendered, decided when it was chosen. */
  const pendingScroll = useRef<number | null>(null);
  const selectTab = useCallback((next: string) => {
    const sentinel = sentinelRef.current;
    const panels = panelsRef.current;
    const scroller = sentinel ? scrollerOf(sentinel) : null;
    const target = sentinel && scroller ? scrollAfterTabSwitch(scroller.scrollTop, stickOffset(sentinel, scroller)) : null;
    if (remember && scroller) saved.current[active] = scroller.scrollTop;
    pendingScroll.current = target !== null && remember ? Math.max(target, saved.current[next] ?? 0) : target;
    const keep = target ?? scroller?.scrollTop ?? 0;
    anchorRef.current = target !== null ? { kind: "stuck" } : { kind: "at", scrollTop: keep };
    if (keep > 0 && scroller && panels) setReserve(reserveFor(keep, panelGeometry(scroller, panels)));
    setTab(next);
  }, [active, remember, setTab]);
  /** The same reserve, for a tab that is about to get shorter without the tab changing: the scroll stays put. */
  const holdScroll = useCallback(() => {
    const sentinel = sentinelRef.current;
    const panels = panelsRef.current;
    const scroller = sentinel ? scrollerOf(sentinel) : null;
    if (!scroller || !panels || scroller.scrollTop <= 0) return;
    anchorRef.current = { kind: "at", scrollTop: scroller.scrollTop };
    setReserve(reserveFor(scroller.scrollTop, panelGeometry(scroller, panels)));
  }, []);
  // Before paint: a stuck strip stays stuck, and the new tab starts right under it.
  useLayoutEffect(() => {
    const target = pendingScroll.current;
    pendingScroll.current = null;
    const scroller = sentinelRef.current ? scrollerOf(sentinelRef.current) : null;
    if (target !== null && scroller) scroller.scrollTop = target;
  }, [active]);

  return { sentinelRef, panelsRef, reserve, selectTab, holdScroll };
}

/** The panel's one scroll container (see IssueDetailPanel). */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  return element.closest<HTMLElement>(".staple-detail-scroll");
}

/** The scroller's scrollTop at which the strip just sticks: where its sentinel sits in the content. */
function stickOffset(sentinel: HTMLElement, scroller: HTMLElement): number {
  return scroller.scrollTop + sentinel.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
}

/**
 * Where the panels sit in the scroller's content, measured now. The tail is measured to the
 * bottom of the content's own box, not from `scrollHeight`: when the content is shorter than
 * the scroller, `scrollHeight` reports the scroller's height instead, and a tail read from it
 * would come out too long by the difference.
 */
function panelGeometry(scroller: HTMLElement, panels: HTMLElement): PanelGeometry {
  const box = panels.getBoundingClientRect();
  const panelsTop = scroller.scrollTop + box.top - scroller.getBoundingClientRect().top;
  // Record panels end at the bottom of their column. The Details rail is beside it.
  if (panels.hasAttribute("data-record-tabpanels")) return { clientHeight: scroller.clientHeight, panelsTop, tail: 0 };
  const content = panels.closest<HTMLElement>("[data-detail-layout]");
  const tail = content ? content.getBoundingClientRect().bottom - box.bottom : scroller.scrollHeight - (panelsTop + box.height);
  return { clientHeight: scroller.clientHeight, panelsTop, tail };
}

/**
 * While a reserve is held: give back what the scroll no longer needs on every scroll, every
 * resize of the scroller (a phone keyboard, a rotated phone, a resized window) and every change
 * in the panels' height (the new tab's data landing), and let go once the active tab's own
 * content covers it. When the scroller grows again and the browser has pulled the scroll back
 * to fit, grow the reserve before paint and put the scroll back where it was being held.
 */
function useReserveRelease(
  reserve: number | null,
  setReserve: (update: number | null | ((current: number | null) => number | null)) => void,
  sentinelRef: RefObject<HTMLElement | null>,
  panelsRef: RefObject<HTMLElement | null>,
  anchorRef: RefObject<ReserveAnchor>,
): void {
  const holding = reserve !== null;
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const scroller = sentinel ? scrollerOf(sentinel) : null;
    const panels = panelsRef.current;
    if (!holding || !sentinel || !scroller || !panels) return;
    const natural = () => panels.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]')?.offsetHeight ?? 0;
    // The scroller's size when last looked at. A scroll event can be the browser clamping the
    // scroll after a resize (it may arrive before or after the ResizeObserver does), so a
    // resize is told apart by the size having changed, not by which event reported it.
    // Only a change of HEIGHT alone (a keyboard, a window made shorter and taller again) puts
    // the scroll back: a change of width reflows the whole task, and a pixel position from
    // the old layout means nothing in the new one.
    let size = { width: scroller.clientWidth, height: scroller.clientHeight };
    const sync = () => {
      const now = { width: scroller.clientWidth, height: scroller.clientHeight };
      const heightOnly = Math.abs(now.width - size.width) <= 0.5 && Math.abs(now.height - size.height) > 0.5;
      size = now;
      const top = scroller.scrollTop;
      const stickAt = stickOffset(sentinel, scroller);
      if (heightOnly) {
        const restore = restoreAfterResize(top, scroller.scrollHeight - now.height, anchorTarget(anchorRef.current, stickAt));
        const grown = restore === null ? 0 : reserveFor(restore, panelGeometry(scroller, panels));
        if (restore !== null && grown > natural()) {
          // Commit the taller reserve now, inside this frame, so the restored scroll fits.
          flushSync(() => setReserve(grown));
          scroller.scrollTop = restore;
          return;
        }
      } else {
        // The reader scrolled (or the task reflowed): hold what is on screen now.
        anchorRef.current = anchorAfterScroll(anchorRef.current, top, stickAt);
      }
      const needed = reserveFor(top, panelGeometry(scroller, panels));
      const covered = natural();
      setReserve((current) => shrinkReserve(current, needed, covered));
    };
    scroller.addEventListener("scroll", sync, { passive: true });
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(sync) : null;
    observer?.observe(scroller);
    // And when the tab's content lands: once it covers the scroll, the reserve goes at once.
    observer?.observe(panels);
    return () => {
      scroller.removeEventListener("scroll", sync);
      observer?.disconnect();
    };
  }, [holding, sentinelRef, panelsRef, anchorRef, setReserve]);
}

/** Whether the element after `sentinel` is stuck: the sentinel has scrolled out of the panel. */
function useStuck(sentinel: RefObject<HTMLElement | null>): boolean {
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const element = sentinel.current;
    const root = element?.closest(".staple-detail-scroll");
    if (!element || !root || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(([entry]) => setStuck(!entry!.isIntersecting && entry!.boundingClientRect.top < (entry!.rootBounds?.top ?? 0) + 1), { root, threshold: 0 });
    observer.observe(element);
    return () => observer.disconnect();
  }, [sentinel]);
  return stuck;
}
