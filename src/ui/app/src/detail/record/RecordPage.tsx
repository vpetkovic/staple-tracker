import { Tile } from "./milestone/MilestoneMarkers";
import { AddWorkDialog } from "./milestone/AddWorkDialog";
import { labEnabled } from "@/lib/labs";
/**
 * THE RECORD PAGE — one template for a feature and a milestone, inside the content card, with
 * the rail still there (DESIGN-SPEC §6.3). It replaces the detail's expanded mode for these two
 * kinds while the unified workflow is on; a task keeps the drawer and its expanded mode.
 *
 *   Header row 1 — the identifiers, each a copy button; the chips (◇ horizon, the milestone it is
 *     in, Part of its parent); on the right the record's one primary action, ⋯, the Details
 *     toggle (D) and a switch to the drawer.
 *   Header row 2 — the track: a feature's five states, or a milestone's checkpoints.
 *   The band — the figures that matter now, each with its label beside it.
 *   The tabs — sticky under the top bar once the header has scrolled away; each tab keeps its
 *     own scroll position; the address says which (`tab=`).
 *   Details — a 296px panel on the right, open by default from 1680px, remembered per browser.
 *
 * The page is the open ticket shown another way (lib/record-page.ts). The title is in the top
 * bar's crumb, "Features › Coordination layer", so the body starts with the identifiers.
 */
import { SourceCard } from "../SourceCard";
import { AlertTriangle, Copy, ListChecks, ListPlus, Minimize2, PanelRight, Milestone as MilestoneIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CheckpointTrack, StateTrack } from "@/components/plain/FeatureTrack";
import { EmptyState, EmptyStateAction, StaleLine } from "@/components/plain/States";
import { enqueueTask, getIssue, getQueue, type AuthError } from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import { readState } from "@/lib/page-state";
import {
  askRecordPage,
  leaveRecordPage,
  setRecordPageCrumb,
  type RecordPageState,
} from "@/lib/record-page";
import { selectionTarget, useSession, type Selection } from "@/lib/session";
import { statusCategory } from "@/lib/settings";
import type { IssueDetail } from "@/lib/types";
import { useResource } from "@/lib/useStaple";
import { cn } from "@/lib/utils";
import { ErrorState } from "@/views/ViewChrome";
import { ActionRefusal, GateSection, OverflowMenu, PrimaryAction } from "../IssueActions";
import { Properties } from "../IssueDetailPanel";
import { useIssueActions, type IssueActionsController } from "../use-issue-actions";
import { useQueueAhead } from "../use-queue-ahead";
import { opensPlan } from "../MilestoneParts";
import { HorizonSection, PlanOverflow, PlanPrimary } from "../PlanActions";
import { UnscaffoldDialog } from "../UndoScaffold";
import { VoidDialog, VoidedNotice } from "../VoidRecord";
import { EmptyValue, PropertyList, PropertyRow } from "../PropertyGrid";
import { RelativeTime } from "../parts";
import { horizonPlanOf, isIdeaDetail, planRecordOf, STATE_WORDS } from "../plan-record";
import { DetailTabStrip } from "../tabs/DetailTabStrip";
import {
  checkpointTrack,
  featureBand,
  featureFacts,
  featureTrack,
  milestoneBand,
  NOT_STARTED_WORDS,
  recordIdentifiers,
  recordKindOf,
  recordNoun,
  recordTabs,
  type BandCell,
  type RecordKind,
} from "./record-model";
import { localDay } from "./feature-timeline-model";
import { openQuestions } from "./feature-overview-model";
import { dayLabel } from "@/views/plan/plan-model";
import { CheckpointPopover } from "./milestone/CheckpointPopover";
import { checkpointLines, behindNotice, lookupIn, memberFacts, milestoneBandExtras, milestoneDisclosure, reverifyCheckpoints, waitingMembers, type Disclosure } from "./milestone-model";
import { BUTTON_TAP, ICON_TAP, IDENTIFIERS_LINE, LINE_TAP } from "./record-taps";
import { useRecordPageFrame } from "./use-record-page";
import "./record.css";

const ignoreAuthError = (_error: AuthError) => {};

export function RecordPage({ selection, page }: { selection: Selection; page: RecordPageState }) {
  const session = useSession();
  const target = selectionTarget(selection);
  const load = useCallback((signal?: AbortSignal) => getIssue({ ws: selection.workspace, ref: target }, signal), [selection.workspace, target]);
  const resource = useResource(load, [selection.workspace, target, session.version], ignoreAuthError);
  const state = readState(resource);
  const detail = resource.data;
  const kind = detail ? recordKindOf(detail) : null;

  const { pin } = session;
  useEffect(() => {
    if (detail) pin(selection.workspace, selection.ref, detail.issue.id);
  }, [detail, pin, selection.workspace, selection.ref]);

  // A task asked as a page is the drawer instead.
  useEffect(() => {
    if (detail && kind === null) leaveRecordPage();
  }, [detail, kind]);

  // The top bar's crumb names the record once it has loaded; when it cannot load, the crumb still returns to Features.
  const title = detail ? (planRecordOf(detail)?.idea.title ?? detail.issue.title) : null;
  const failed = state.kind === "error";
  const refs = useMemo(() => (detail ? recordIdentifiers(detail) : null), [detail]);
  const missingCrumb = page.crumb === null;
  useEffect(() => {
    if (title !== null && kind !== null) setRecordPageCrumb({ title, noun: recordNoun(kind), workspace: selection.workspace, refs: [...new Set([...(refs ?? []), selection.ref])] });
    else if (failed) setRecordPageCrumb({ title: selection.ref, noun: "Features" });
  }, [title, kind, failed, selection.ref, selection.workspace, refs, missingCrumb]);

  // The page takes focus when it opens, so the keyboard is on it and not on the list beneath.
  const frameRef = useRef<HTMLElement>(null);
  useEffect(() => {
    frameRef.current?.focus({ preventScroll: true });
  }, [selection.workspace, selection.ref]);

  const enter = useRef(page.fromDrawer).current;

  return (
    <section
      ref={frameRef}
      tabIndex={-1}
      aria-label={title ?? "Record"}
      data-record-page={kind ?? ""}
      data-enter={enter ? "drawer" : undefined}
      className="staple-record-page absolute inset-0 z-20 flex flex-col bg-card outline-none"
    >
      {state.kind === "error" ? <RecordLoadFailure error={state.error} onRetry={resource.reload} /> : null}
      {state.kind === "loading" ? <RecordGhost /> : null}
      {detail && kind ? <RecordBody detail={detail} kind={kind} page={page} stale={state.kind === "ready" && state.stale ? state.stale.message : null} /> : null}
    </section>
  );
}

/** Not there, or not loadable: the page says so with the way back; the crumb still returns. */
function RecordLoadFailure({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const session = useSession();
  if ((error as Error & { status?: number }).status === 404) {
    return (
      <EmptyState
        kind="missing"
        title="No feature at this address"
        data-record-not-found=""
        action={
          <EmptyStateAction
            onClick={() => {
              session.close();
              session.setView("plan");
            }}
          >
            Back to Features
          </EmptyStateAction>
        }
      >
        It may be in a workspace that is not on this computer.
      </EmptyState>
    );
  }
  return (
    <div className="flex flex-col items-start gap-3 px-6 py-6" data-record-error="">
      <p className="m-0 text-body font-medium">This feature could not be loaded</p>
      <ErrorState error={error} />
      <Button variant="outline" size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

/** The header and the band as ghosts while the record loads. */
function RecordGhost() {
  return (
    <div aria-busy="true" aria-label="Loading" className="flex flex-col gap-4 px-6 pt-4" data-record-loading="">
      <div className="h-7 w-72 rounded-md bg-[var(--segment-track)]" />
      <div className="h-11 w-full max-w-[720px] rounded-md bg-[var(--segment-track)]" />
      <div className="h-14 w-full rounded-lg bg-[var(--segment-track)]" />
    </div>
  );
}

function RecordBody({ detail, kind, page, stale }: { detail: IssueDetail; kind: RecordKind; page: RecordPageState; stale: string | null }) {
  const session = useSession();
  const queueAhead = useQueueAhead(detail.workspace, detail.issue.id, ignoreAuthError, session.version);
  const controller = useIssueActions(session.refresh, { queueAhead, workspaces: session.workspaces.map((w) => w.slug) });
  const [requestOpen, setRequestOpen] = useState(false);
  // Its tabs, Details, the scroll under the strip, the way back and the keys (use-record-page.ts).
  const { details, toggleDetails, live, tabs, active, sentinelRef, panelsRef, reserve, selectTab, holdScroll, onBackToDrawer } = useRecordPageFrame(detail, kind, page);
  const rows = session.issues.data;
  const idea = isIdeaDetail(detail);
  const roadmap = horizonPlanOf(detail);

  // A milestone's coordinated parts (milestone-model.ts): none on a simple one.
  const coordination = useMemo(() => {
    const view = kind === "milestone" ? detail.milestonePlan : null;
    if (!view) return null;
    const disclosure = milestoneDisclosure(view, detail.workspace);
    const members = memberFacts(view, detail.workspace, lookupIn(rows), statusCategory);
    const lines = checkpointLines(view, disclosure, members, iso => dayLabel(iso.slice(0, 10), false));
    return { disclosure, lines, waiting: waitingMembers(members) };
  }, [kind, detail.milestonePlan, detail.workspace, rows]);
  const today = localDay();
  const bandWork = useMemo(() => (live ? { tickets: live, openQuestions: openQuestions(detail).length } : undefined), [live, detail]);
  const band =
    kind === "feature"
      ? featureBand(detail, statusCategory, today, bandWork)
      : [...milestoneBand(detail), ...(coordination ? milestoneBandExtras(coordination.disclosure, coordination.waiting) : [])];
  const notice = coordination ? behindNotice(coordination.disclosure) : null;
  const tabLabels = Object.fromEntries(tabs.map((entry) => [entry.id, entry.label]));

  return (
    <div className="staple-detail-scroll staple-record-scroll scrollbar-auto-hide min-h-0 flex-1 overflow-y-auto" data-record-scroll="" data-touch-reach="" data-has-map={active === "map" ? "" : undefined}>
      {stale ? <StaleLine message={stale} /> : null}
      <header className="flex flex-col gap-3 px-4 pt-4 md:px-6" data-record-header="">
        <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-2 pointer-coarse:gap-y-3" data-record-row="identity">
          <Identifiers detail={detail} />
          {coordination?.disclosure.shows.workspacesLine ? <WorkspacesLine disclosure={coordination.disclosure} /> : null}
          <Chips detail={detail} />
          <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
            {kind === "milestone" && detail.milestonePlan && !detail.milestonePlan.milestone.closedAt &&
              labEnabled(session.labs, "coordination", detail.workspace) &&
              <AddWorkDialog view={detail.milestonePlan} workspace={detail.workspace} />}
            <Primary detail={detail} kind={kind} controller={controller} />
            {idea ? (
              <PlanOverflow detail={detail} idea={planRecordOf(detail)!.idea} controller={controller} triggerClassName={cn("text-text-secondary", ICON_TAP)} />
            ) : (
              <OverflowMenu detail={detail} controller={controller} onRequestApproval={() => setRequestOpen(true)} keepDone={showsQueue(detail, kind)} triggerClassName={cn("text-text-secondary", ICON_TAP)} />
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={details ? "Hide details" : "Show details"}
                  aria-pressed={details}
                  aria-keyshortcuts="D"
                  data-record-details-toggle=""
                  onClick={toggleDetails}
                  className={cn("focus-ring text-text-secondary", ICON_TAP)}
                >
                  <PanelRight className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {details ? "Hide details" : "Show details"}
                <span className="ml-1.5 font-mono text-caption opacity-70">D</span>
              </TooltipContent>
            </Tooltip>
            <Button variant="outline" size="sm" data-record-back-to-drawer="" onClick={onBackToDrawer} className={cn("h-7 gap-1.5 px-2 text-label", BUTTON_TAP)}>
              <Minimize2 aria-hidden className="size-3.5" />
              {page.fromDrawer ? "Back to drawer" : "Open in drawer"}
            </Button>
          </div>
        </div>
        {roadmap && <HorizonSection detail={detail} {...roadmap} controller={controller} page />}
        <div className="flex min-h-11 items-center overflow-x-auto" data-record-row="track">
          {kind === "feature" ? <StateTrack model={featureTrack(detail, statusCategory)} onTab={selectTab} tabLabels={tabLabels} /> : <CheckpointTrack
            model={checkpointTrack(detail, coordination ? reverifyCheckpoints(coordination.disclosure) : undefined)}
            wrap={coordination && detail.milestonePlan?.goal.criteria[0]?.criterionId ? (position, button) => (
              <CheckpointPopover view={detail.milestonePlan!} line={coordination.lines[position - 1]!} workspace={detail.workspace}>{button}</CheckpointPopover>
            ) : undefined}
          />}
        </div>
      </header>

      <Band cells={band} />
      <SourceCard detail={detail} className="mx-4 md:mx-6" />
      {notice && active !== "readiness" && tabs.some((entry) => entry.id === "readiness") ? (
        <div role="status" className="mx-4 mt-3 flex items-center gap-2 rounded-lg border border-[var(--warn-ground-border)] bg-[var(--warn-ground)] px-3 py-1.5 text-label text-[var(--plain-tight-fg)] md:mx-6" data-record-notice="behind-source">
          <AlertTriangle aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate" title={notice}>{notice}</span>
          <Button variant="outline" size="sm" className={cn("h-7 min-h-0 px-2 text-label", BUTTON_TAP)} onClick={() => selectTab("readiness")} data-record-notice-review="">
            Review
          </Button>
        </div>
      ) : null}

      <div className="mx-4 empty:hidden md:mx-6 [&:not(:empty)]:mt-3">
        <VoidedNotice detail={detail} controller={controller} />
      </div>
      <VoidDialog detail={detail} controller={controller} />
      <UnscaffoldDialog detail={detail} controller={controller} />
      <ActionRefusal controller={controller} className="mx-4 mt-3 md:mx-6" />
      <div className="mx-4 empty:hidden md:mx-6 [&:not(:empty)]:mt-3" data-record-gate="">
        <GateSection detail={detail} controller={controller} requestOpen={requestOpen} onCloseRequest={() => setRequestOpen(false)} />
      </div>

      <div className="mt-4 flex flex-col md:flex-row md:items-start" data-record-main="">
        <Tabs value={active} onValueChange={selectTab} className="min-w-0 flex-1 gap-0">
          <div ref={sentinelRef} aria-hidden className="h-0" />
          <div className="sticky top-0 z-10 border-b bg-card px-2 md:px-4" data-record-tabs="">
            <RecordTabStrip label={`${planRecordOf(detail)?.idea.title ?? detail.issue.title} tabs`} tabs={tabs} />
          </div>
          <div ref={panelsRef} data-record-tabpanels="" style={reserve !== null ? { minHeight: reserve } : undefined}>
            {tabs.map((definition) => {
              const Tab = definition.component;
              return (
                <TabsContent key={definition.id} value={definition.id} className="px-4 pt-5 pb-12 md:px-6">
                  <Tab detail={detail} workspace={detail.workspace} onAuthError={ignoreAuthError} refresh={session.refresh} holdScroll={holdScroll} />
                </TabsContent>
              );
            })}
          </div>
        </Tabs>
        {details ? (
          <aside
            aria-label="Details"
            data-record-details=""
            className="w-full shrink-0 border-b px-4 py-4 max-md:order-first md:sticky md:top-0 md:w-[296px] md:border-b-0 md:border-l md:px-5"
          >
            <DetailsPanel detail={detail} kind={kind} />
          </aside>
        ) : null}
      </div>
    </div>
  );
}

/** The record's tab strip: the app's underline strip, a tablist named for the record. */
function RecordTabStrip({ label, tabs }: { label: string; tabs: ReturnType<typeof recordTabs> }) {
  return <DetailTabStrip sheet={false} label={label} items={tabs.map((entry) => ({ id: entry.id, label: entry.label, count: entry.count }))} />;
}

/** "acme-api and fds", "a, b and c". */
function andList(words: readonly string[]): string {
  return words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** A milestone whose work is in two or more workspaces: each workspace's tile and name, "acme-api and fds". */
function WorkspacesLine({ disclosure }: { disclosure: Disclosure }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-label text-text-tertiary" data-record-workspaces="" aria-label={`Work in ${andList(disclosure.workspaces)}`}>
      {disclosure.workspaces.map((ws, index) => (
        <span key={ws} className="flex items-center gap-1 text-text-secondary">
          {index > 0 ? <span className="text-text-tertiary">{index === disclosure.workspaces.length - 1 ? "and" : ","}</span> : null}
          <Tile name={ws} />
          {ws}
        </span>
      ))}
    </span>
  );
}

/** One copy button per identifier: `I-APP-9 · APP-640`. */
function Identifiers({ detail }: { detail: IssueDetail }) {
  const ids = recordIdentifiers(detail);
  return (
    <span className={cn("flex shrink-0 items-center gap-1 font-mono text-label text-text-secondary", IDENTIFIERS_LINE)} data-record-identifiers="">
      {ids.map((id, index) => (
        <span key={id} className="flex items-center gap-1">
          {index > 0 ? <span aria-hidden className="text-text-tertiary">·</span> : null}
          <CopyId value={id} />
        </span>
      ))}
    </span>
  );
}

function CopyId({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-record-identifier={value}
          aria-label={`Copy ${value}`}
          onClick={() => {
            void navigator.clipboard?.writeText(value).then(() => setCopied(true), () => {});
          }}
          className={cn("focus-ring group inline-flex items-center gap-1 rounded-sm px-0.5 hover:text-foreground", LINE_TAP)}
        >
          {value}
          <Copy aria-hidden className="size-3 opacity-0 transition-opacity group-hover:opacity-70 group-focus-visible:opacity-70" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <span aria-live="polite">{copied ? "Copied" : `Copy ${value}`}</span>
      </TooltipContent>
    </Tooltip>
  );
}


/** A chip (16 or 20px): a 44px area centred on it, like `BUTTON_TAP`, so a bordered chip is not 2px short. */
const CHIP_TAP = "pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:top-[calc(50%-22px)] pointer-coarse:before:h-11 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']";

/** The chips: the horizon it is on (◇), the milestone it is in (the signpost), and Part of its parent. */
function Chips({ detail }: { detail: IssueDetail }) {
  const session = useSession();
  const record = planRecordOf(detail);
  const horizon = record?.horizon ? { name: record.horizon.name, ref: record.horizon.identifier || record.horizon.id } : detail.epicHorizon?.effective ? { name: detail.epicHorizon.effective.name, ref: detail.epicHorizon.effective.identifier || detail.epicHorizon.effective.id } : null;
  const milestone = detail.milestone && detail.milestone.id !== detail.epicHorizon?.effective?.id && detail.milestone.id !== record?.horizon?.id ? detail.milestone : null;
  const parent = record?.parent ?? (detail.ancestors.length > 0 ? detail.ancestors[detail.ancestors.length - 1]! : null);
  const openPage = (ref: string) => {
    askRecordPage();
    session.open(detail.workspace, ref);
  };
  if (!horizon && !milestone && !parent) return null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2" data-record-chips="">
      {horizon ? (
        <button
          type="button"
          data-record-chip="horizon"
          aria-label={`Roadmap ${horizon.name}`}
          onClick={() => {
            // Features › Roadmap, landing on this horizon (DESIGN-SPEC §4.2).
            session.close();
            session.openHorizon(detail.workspace, horizon.ref);
          }}
          className={cn("focus-ring relative inline-flex items-center gap-1.5 rounded-sm text-label text-text-tertiary hover:text-foreground", CHIP_TAP)}
        >
          <span aria-hidden className="size-[7px] rotate-45 rounded-[1px] border border-current" />
          {horizon.name}
        </button>
      ) : null}
      {milestone ? (
        <button
          type="button"
          data-record-chip="milestone"
          aria-label={`Milestone ${milestone.title}`}
          onClick={() => openPage(milestone.identifier)}
          className={cn("focus-ring relative inline-flex h-5 max-w-56 items-center gap-1 rounded-[6.4px] border px-1.5 text-caption font-medium text-text-secondary hover:text-foreground", CHIP_TAP)}
        >
          <MilestoneIcon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{milestone.title}</span>
        </button>
      ) : null}
      {parent && parent.identifier ? (
        <button
          type="button"
          data-record-chip="parent"
          aria-label={`Part of ${parent.title}`}
          onClick={() => openPage(parent.identifier ?? parent.id)}
          className={cn("focus-ring relative inline-flex max-w-72 items-center gap-1 rounded-sm text-label text-text-tertiary hover:text-foreground", CHIP_TAP)}
        >
          Part of <span className="truncate text-text-secondary">{parent.title}</span>
        </button>
      ) : null}
    </span>
  );
}

/** The record's one primary action, where its state offers one. */
export function Primary({ detail, kind, controller }: { detail: IssueDetail; kind: RecordKind; controller: IssueActionsController }) {
  // The page says the spec's words: accepting a proposal is Mark shaped, and Scaffold is Scaffold.
  if (isIdeaDetail(detail)) return <PlanPrimary workspace={detail.workspace} idea={planRecordOf(detail)!.idea} controller={controller} pageWords className={BUTTON_TAP} />;
  // The roadmap controls own status and queue actions. Only finished plain milestones offer Reopen.
  if (opensPlan(detail) || horizonPlanOf(detail)) return null;
  // A dropped feature comes back with Restore, not Reopen.
  const state = kind === "feature" ? featureFacts(detail, statusCategory).state : null;
  // A started feature's one action is Queue: its next work goes into the pickup plan (DESIGN-SPEC §6.3).
  if (showsQueue(detail, kind)) return <QueueFeature detail={detail} controller={controller} />;
  return <PrimaryAction detail={detail} controller={controller} onReview={() => {}} reopenLabel={state === "dropped" ? "Restore" : undefined} className={BUTTON_TAP} />;
}

/** A started feature's page shows Queue as its one action, and Mark done moves into ⋯; so does a plain epic not started yet, whose Queue starts it. */
export function showsQueue(detail: IssueDetail, kind: RecordKind): boolean {
  if (kind !== "feature" || isIdeaDetail(detail) || detail.issue.voided) return false;
  const { state } = featureFacts(detail, statusCategory);
  return state === "started" || state === "not_started";
}

/**
 * Queue, on a started feature: the feature goes into the workspace's pickup plan, where it expands
 * into its open work in order (core/queue-store.ts), so an agent takes its next task. Once it is in
 * the plan the button says so. A refusal is the page's one refusal (`controller.report`).
 */
export function QueueFeature({ detail, controller }: { detail: IssueDetail; controller: IssueActionsController }) {
  const session = useSession();
  const ws = detail.workspace;
  const load = useCallback((signal?: AbortSignal) => getQueue({ ws }, signal), [ws]);
  const queue = useResource(load, [ws, session.version], ignoreAuthError);
  const [busy, setBusy] = useState(false);
  const view = queue.data;
  const queued = view?.entries.some((entry) => entry.issueId === detail.issue.id && !entry.resolved) ?? false;
  if (queued) {
    return (
      <Button size="sm" variant="outline" disabled data-action="primary" data-primary="queued" title="Its work is in the pickup plan" className={cn("gap-1.5", BUTTON_TAP)}>
        <ListChecks aria-hidden className="size-4" />
        Queued
      </Button>
    );
  }
  const send = async () => {
    if (!view || busy) return;
    setBusy(true);
    controller.report(null);
    try {
      await enqueueTask({ ws, ref: detail.issue.id, baseRevision: view.revision });
      session.refresh();
    } catch (error) {
      controller.report(describeRefusal(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" data-action="primary" data-primary="queue" disabled={!view || busy || controller.busy} title="Put its work in the pickup plan" onClick={() => void send()} className={cn("gap-1.5", BUTTON_TAP)}>
      <ListPlus aria-hidden className="size-4" />
      Queue
    </Button>
  );
}

/** The band: a row of labelled figures, split by hairlines. On a phone it scrolls sideways. */
function Band({ cells }: { cells: BandCell[] }) {
  if (cells.length === 0) return null;
  return (
    <div className="mx-4 mt-3 overflow-x-auto rounded-lg border bg-surface-sunken md:mx-6" data-record-band="">
      <dl className="m-0 flex min-w-max divide-x md:min-w-0">
        {cells.map((cell) => (
          <div key={cell.id} className="flex min-h-14 min-w-36 flex-1 flex-col justify-center px-4 py-2" data-band-cell={cell.id}>
            <div className="flex items-baseline gap-1.5">
              <dd
                className={cn(
                  "m-0 order-first text-[15px] leading-5 font-semibold tabular-nums",
                  cell.tone === "warn" && "text-[var(--plain-tight-fg)]",
                  cell.tone === "accent" && "text-[var(--status-task-in_progress)]",
                )}
              >
                {cell.figure}
              </dd>
              {cell.bar !== undefined ? (
                <span aria-hidden className="h-1 w-14 self-center overflow-hidden rounded-full bg-[var(--segment-track)]">
                  <span className="block h-full rounded-full bg-[var(--status-task-in_progress)]" style={{ width: `${Math.max(0, Math.min(100, cell.bar))}%` }} />
                </span>
              ) : null}
              <dt className="text-label text-text-tertiary">{cell.label}</dt>
            </div>
            {cell.line ? <p className="m-0 mt-0.5 text-caption text-text-secondary">{cell.line}</p> : null}
          </div>
        ))}
      </dl>
    </div>
  );
}

/** A feature's State property: its state, then "No plan" for a plain epic; "No plan · not started" before work under it begins. */
function FeatureStateValue({ facts }: { facts: ReturnType<typeof featureFacts> }) {
  if (facts.state === "not_started") return <span data-record-state="">{NOT_STARTED_WORDS}</span>;
  return (
    <>
      <span data-record-state="">{STATE_WORDS[facts.state]}</span>
      {facts.noPlan ? <span className="text-text-tertiary"> · No plan</span> : null}
    </>
  );
}

/** The Details panel: State first for a feature, then the record's properties, edited in place. */
function DetailsPanel({ detail, kind }: { detail: IssueDetail; kind: RecordKind }) {
  const session = useSession();
  const record = planRecordOf(detail);
  const state =
    kind === "feature" ? (
      <PropertyRow label="State">
        <FeatureStateValue facts={featureFacts(detail, statusCategory)} />
      </PropertyRow>
    ) : null;
  if (isIdeaDetail(detail) && record) {
    return (
      <PropertyList layout="rail">
        {state}
        <PropertyRow label="Roadmap">{record.horizon ? <span>{record.horizon.name}</span> : <EmptyValue>None</EmptyValue>}</PropertyRow>
        <PropertyRow label="Part of">{record.parent ? <span>{record.parent.title}</span> : <EmptyValue>None</EmptyValue>}</PropertyRow>
        <PropertyRow label="Updated">
          <RelativeTime iso={detail.issue.updatedAt} inSentence />
        </PropertyRow>
        <PropertyRow label="Created">
          <RelativeTime iso={detail.issue.createdAt} inSentence />
        </PropertyRow>
      </PropertyList>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {state ? <PropertyList layout="rail">{state}</PropertyList> : null}
      <Properties detail={detail} layout="rail" mode={session.mode} refresh={session.refresh} />
    </div>
  );
}
