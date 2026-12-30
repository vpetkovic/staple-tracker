/**
 * The chrome. Everything true of the page regardless of which view is showing.
 *
 * ── On a desk: a rail, a top bar, one toolbar, the view ─────────────────────────────────
 *
 *   THE RAIL — `components/nav/NavRail.tsx`. Where you are: the scope at its head (the
 *     workspace switcher), the views in that scope, and at the foot what belongs to this
 *     computer. Always there on a desk, at one of two widths: full (w-rail: 240px, 264px
 *     from 1680px) or narrow (w-rail-narrow: icons only). `[` or cmd-\ switches between
 *     them, and each desk size remembers its own choice (`components/nav/rail-mode.ts`).
 *   THE TOP BAR (h-topbar: 52px) — `TopBar` below. The rail's toggle, then the page's name
 *     ("All workspaces › Tasks" while the rail is narrow, the scope being the switcher), the
 *     sync pill, then on the right find anything (the palette, cmd-K) and the page's one
 *     primary action, New task.
 *   THE TOOLBAR (h-toolbar: 44px) — `components/filters/Toolbar.tsx`. Which tasks (Filter,
 *     the quick filters beside it, the filters that are on, search) and how they look
 *     (Group, Sort, Done). Only on the views that honour them (`viewControls`); a report
 *     page has no toolbar at all rather than a row of controls that do nothing.
 *
 * The content is a card on the desk (`--shell-gutter` of the sidebar tint round it). Every
 * size, surface and ring here is a token from styles/system-tokens.css.
 *
 * ── On a phone it is an app, not a squeezed desktop ───────────────────────────────────
 *
 * Below 768px the shell takes the shape every phone app has:
 *
 *   A TOP BAR — the workspace switcher as a 32px pill with the name (one tap opens it as a
 *     bottom sheet), a chip while agents are running or the word Reconnecting in its place
 *     (`components/nav/RunChip.tsx`), the sync state as one icon, search, and New task. It sits
 *     under the status bar's safe area. There is no menu button and no drawer.
 *   THE CONTENT HEADER — the view's name, large, and its controls as 44px icon buttons.
 *   THE QUICK FILTERS — one sideways-scrolling row (FilterChips), the page's one controls line:
 *     Tasks' List | Graph (unified workflow) and the list's Mine | All lead it.
 *   A BOTTOM TAB BAR — Inbox, Tasks, Plan, Milestones, and More: a sheet with the rest of
 *     the rail (the other views, the projects, this computer). It is the phone's one menu,
 *     on the home-indicator safe area (`components/nav/ViewTabBar.tsx` argues the pattern).
 *
 * The frame is `100dvh`, so the browser's collapsing toolbars never hide the tab bar, and
 * nothing in the chrome is wider than the screen (the sync state is a pill, CloudStrip).
 *
 * ── Controls keep their size under a finger ───────────────────────────────────────────
 *
 * A touch screen needs 44px to hit, not 44px drawn. The pill, the narrow rail's buttons and
 * the top bar's search and New task keep the size they have on a desk and get the rest from
 * an invisible `::before` hit area (7px round a bordered control, whose absolute box is
 * measured from inside its border).
 *
 * ── The scope is always named ─────────────────────────────────────────────────────────
 *
 * Every screen says which workspace the page is on, the workspace's name or "All
 * workspaces" (`scopeName` in lib/session.ts), so none implies a workspace the person did
 * not pick. On a desk with the rail full, the rail's head says it, and the top bar says only
 * the page; with the rail narrow the top bar says "scope › page". On a phone the pill says it.
 *
 * ── Why the view rows are buttons and not the Tabs primitive ──────────────────────────
 *
 * They switch what the whole page is, and they control no `TabsContent` — App.tsx swaps
 * the view. `aria-current="page"` on a button is what this actually is.
 */
import { ChevronLeft, ChevronRight, Monitor, PanelLeft, Plus, Search, SquarePen } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { CloudStrip } from "@/components/CloudStrip";
import { JoinRequestWatcher } from "@/components/join/JoinRequestToast";
import { SharedBadge } from "@/components/SharedBadge";
import { LabsScopeLine, ViewStageTag } from "@/components/labs/ViewLabsChrome";
import { useViewControls } from "@/lib/labs";
import { refreshSharedWorkspaces } from "@/lib/shared-workspaces";
import { RunStopNotices } from "@/components/autopilot/RunStopNotices";
import { RecoveryStrip } from "@/components/update/RecoveryStrip";
import { UpdateNotice } from "@/components/update/UpdateNotice";
import { NavigationNotice } from "@/components/nav/NavigationNotice";
import { UpdatingOverlay } from "@/components/update/UpdatingOverlay";
import { useUpdating } from "@/lib/update";
import { WorkspaceNotices } from "@/components/workspaces/WorkspaceNotice";
import { WorkspacesBarActions } from "@/components/workspaces/WorkspacesBarActions";
import { useWorkspaceList } from "@/lib/workspace-list";
import { getCloudStatus, getCloudWorkspaces } from "@/lib/api";
import { syncThisWorkspace, type SyncNowResult } from "@/lib/sync-now";
import { watchCloudStatus } from "@/lib/cloud-status-watch";
import type { CloudSurfaceReport, HubCloudReport } from "@/lib/types";
import { FilterBar } from "@/components/filters/FilterBar";
import { useRecordPage, type RecordPageState } from "@/lib/record-page";
import { RecordPageMount } from "@/detail/record/RecordPageMount";
import { FilterChips } from "@/components/filters/FilterChips";
import { DoneToggle, Toolbar, doneLivesInTopBar } from "@/components/filters/Toolbar";
import { NavRail } from "@/components/nav/NavRail";
import { PhoneRunStatus } from "@/components/nav/RunChip";
import { ViewTabBar } from "@/components/nav/ViewTabBar";
import { useFlowsEditing } from "@/lib/flows-place";
import { newPage } from "@/views/pages/dialog";
import { goPage, usePagesPlace } from "@/lib/pages-place";
import { FlowsWorkspaceMenu } from "./nav/FlowsWorkspaceMenu";
import { WorkspaceSwitcher } from "@/components/nav/WorkspaceSwitcher";
import { railKeyAction } from "@/components/nav/nav-model";
import { useRailMode, type RailMode } from "@/components/nav/rail-mode";
import { Button } from "@/components/ui/button";
import { floatingSurfaceIsOpen, isTyping } from "@/lib/keyboard";
import { onCloudStatusChanged, openCommandPalette, openCreateIssue } from "@/lib/shell-events";
import { canCreateTask, currentWorkspace, isAllWorkspaces, isMachineView, machineName, scopeName, useSessionNav } from "@/lib/session";
import { ideasOffered, pageName, pageTitle, shellLensesFor, viewForTasksLens } from "@/lib/unified-views";
import { LensControl } from "@/components/nav/LensControl";
import { NewTaskSplitButton } from "@/components/nav/CreateMenu";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useIsDesk } from "@/lib/use-media";

/** Is the viewport wide enough for the rail to be a column? The one breakpoint (lib/use-media). */
const useWideViewport = useIsDesk;

/** A 44px icon button for the phone's top bar. */
function BarButton({ label, onClick, children, ...rest }: { label: string; onClick: () => void; children: ReactNode } & Record<`data-${string}`, string | boolean>) {
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="size-11 shrink-0 rounded-full text-foreground [&_svg:not([class*='size-'])]:size-5"
      {...rest}
    >
      {children}
    </Button>
  );
}

/** "⌘K" on a Mac, "Ctrl K" elsewhere — the palette's shortcut as the keyboard spells it. */
function paletteKeys(): string {
  if (typeof navigator === "undefined") return "⌘K";
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘K" : "Ctrl K";
}

/** The lens control the shell draws for the page on screen (Tasks: List | Graph); a pick goes to that lens as a navigation. */
function ShellLensControl({ lenses }: { lenses: NonNullable<ReturnType<typeof shellLensesFor>> }) {
  const session = useSessionNav();
  return <LensControl label={lenses.label} items={lenses.lenses} active={lenses.active} onChoose={(lens) => session.setView(viewForTasksLens(lens))} />;
}

/**
 * THE DESK'S TOP BAR — where you are, and the two things you can do from anywhere.
 *
 * Left: the rail's toggle, in one place whichever width the rail is. Then the page's name.
 * While the rail is full its head already names the scope, a hand's width away, so the bar
 * says only the page. While the rail is narrow the head is a letter, so the bar says the
 * scope and the page, "All workspaces › Tasks", and the scope is itself the switcher (a click
 * opens the workspace list). A view about this computer (Usage) says "This computer › Usage"
 * at either width, because the page is in no workspace and the rail's head does not say
 * that; on a page open from another device it names the computer instead ("vpnode01 › Usage"). Then the sync state, as one pill.
 *
 * Right: find anything (the command palette, as a field-shaped button that shows its
 * shortcut) and the page's PRIMARY action, New task — the one filled button in the chrome.
 */
export function TopBar({
  railMode,
  onToggleRail,
  cloud,
  hubCloud,
  onSyncNow,
}: {
  railMode: RailMode;
  onToggleRail: () => void;
  cloud: CloudSurfaceReport | null;
  hubCloud: HubCloudReport | null;
  onSyncNow?: () => Promise<SyncNowResult>;
}) {
  const session = useSessionNav();
  const controls = useViewControls();
  const unified = useUnifiedWorkflow();
  // While the unified workflow is on, Plan is Features and the graph reads "Tasks › Graph" (lib/unified-views.ts).
  const page = pageTitle(session.view, unified);
  // ...and Tasks shows its lenses, List | Graph, as a control beside its name rather than a crumb.
  const lenses = shellLensesFor(session.view, unified);
  const title = page.name;
  const machine = isMachineView(session.view);
  // A feature's or a milestone's page (unified workflow): the crumb is the page it belongs to, the name is the record.
  const record = useRecordPage();
  const toggleLabel = railMode === "full" ? "Collapse navigation" : "Expand navigation";
  const flows = session.view === "flows";
  // Editing one, the page's primary action is Publish, and its verbs stand where New task does.
  const editing = useFlowsEditing() && flows;
  // Flows draws one workspace: on All workspaces the crumb says which, and chooses it, at either width.
  const crumb = machine || railMode === "narrow" || (flows && isAllWorkspaces(session));
  const sync = <CloudStrip report={cloud} hub={hubCloud} onSyncNow={onSyncNow} />;
  // The list the rail's mark already reads (one read per list version): is it empty?
  const listed = useWorkspaceList({ hub: session.mode === "hub", registryVersion: session.registryVersion });
  if (unified && record) return <RecordTopBar record={record} railMode={railMode} onToggleRail={onToggleRail} cloud={cloud} hubCloud={hubCloud} onSyncNow={onSyncNow} />;
  return (
    <header data-top-bar className={cn("flex h-topbar shrink-0 items-center gap-3 border-b px-page", flows && "@container/top-bar")}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={toggleLabel}
            aria-expanded={railMode === "full"}
            aria-keyshortcuts="["
            data-nav-toggle
            onClick={onToggleRail}
            // 32px under a finger too: its 44px is an invisible area round it, inside the 52px bar.
            className="relative -ml-2 shrink-0 rounded-lg text-text-tertiary hover:text-foreground pointer-coarse:size-8 pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-1.5 pointer-coarse:before:content-['']"
          >
            <PanelLeft className="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {toggleLabel}
          <span className="ml-1.5 font-mono text-caption opacity-70">[</span>
        </TooltipContent>
      </Tooltip>
      <div className="flex min-w-0 items-center gap-1" data-top-bar-title>
        {machine ? (
          <span data-scope-name className="flex shrink-0 items-center gap-1.5 text-body text-text-secondary">
            <Monitor aria-hidden className="size-3.5 text-text-tertiary" />
            {/* "This computer" on it; the host's name on a page open from another device. */}
            {machineName(session.host)}
          </span>
        ) : !crumb ? null : flows && isAllWorkspaces(session) ? (
          <FlowsWorkspaceMenu />
        ) : session.mode === "hub" ? (
          <WorkspaceSwitcher variant="crumb" />
        ) : (
          // One workspace, nothing to switch to: its name, as words, not a menu of one.
          <span data-scope-name className="truncate text-body text-text-secondary">
            {scopeName(session)}
          </span>
        )}
        {crumb ? <ChevronRight aria-hidden className="size-4 shrink-0 text-text-tertiary" /> : null}
        <h1 className={cn("truncate text-heading font-semibold", crumb && "pl-0.5", flows && "shrink-0")}>
          {title}
          {/* The lens is part of the page's name for a screen reader; the lens control beside it shows it. */}
          {page.lens ? <span className="sr-only"> › {page.lens}</span> : null}
        </h1>
        {/*
          THE LENS SLOT, the desk twin of the phone's `[data-phone-header-slot]`: 12px after the
          page name, the page's lens control. The shell draws Tasks' own; a page with lenses of its
          own portals its control in here. Inbox uses this placement in both workflows.
        */}
        {unified || session.view === "attention" ? (
          <div data-top-bar-lens-slot className="ml-2 flex shrink-0 items-center empty:hidden">
            {lenses ? <ShellLensControl lenses={lenses} /> : null}
          </div>
        ) : null}
        {/* What the page is showing, chosen beside its name: Flows portals its flow picker in here. */}
        {flows ? <div data-top-bar-page-slot className="ml-2 flex min-w-0 items-center gap-1.5 empty:hidden" /> : null}
        {/* A view behind an experiment wears its stage tag here, and only here. */}
        <ViewStageTag className="ml-1" />
      </div>
      {machine ? null : <SharedBadge slug={currentWorkspace(session)?.slug ?? ""} report={cloud} />}
      {machine || editing ? null : flows ? <div className="contents @max-[720px]/top-bar:hidden">{sync}</div> : sync}
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {doneLivesInTopBar(controls) ? <DoneToggle /> : null}
        <button
          type="button"
          data-top-search
          aria-label="Find a task or run a command"
          aria-keyshortcuts="Meta+K Control+K"
          onClick={openCommandPalette}
          className={cn(
            // Under a finger it keeps its size; the 44px is an invisible hit area round it (7px,
            // because an absolute box is measured from inside the 1px border).
            "relative flex h-control-md items-center gap-2 rounded-lg border bg-surface-sunken",
            "pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-[7px] pointer-coarse:before:content-['']",
            // Below 1024px the top bar has no room for a field: it is a square icon button,
            // named the same, with the shortcut in its tooltip-free accessible name.
            "w-control-md justify-center px-0 lg:w-[clamp(14rem,20vw,20rem)] lg:justify-start lg:pr-1.5 lg:pl-2.5",
            "text-body text-text-tertiary transition-colors hover:border-border-strong hover:text-text-secondary focus-ring",
            // Flows has a flow, its tag and its menu beside its name: the field folds sooner.
            editing && "w-control-md! justify-center! px-0! [&>:not(svg)]:hidden",
            flows && "@max-[1000px]/top-bar:w-control-md! @max-[1000px]/top-bar:justify-center! @max-[1000px]/top-bar:px-0! @max-[1000px]/top-bar:[&>:not(svg)]:hidden",
          )}
        >
          <Search aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left max-lg:hidden">Find a task or command</span>
          <kbd className="shrink-0 max-lg:hidden rounded-md border bg-surface-raised px-1.5 font-sans text-caption leading-5 text-text-tertiary">
            {paletteKeys()}
          </kbd>
        </button>
        {editing ? <div data-top-bar-verbs-slot className="contents" /> : session.view === "workspaces" ? (
          // Workspaces' own verbs take New task's place; the first run (an empty list) draws none.
          listed !== null && listed.length > 0 ? <WorkspacesBarActions /> : null
        ) : session.view === "pages" && session.labs?.computer.pages && canCreateTask(session) ? (
          <Button data-new-page="" onClick={newPage} className="h-control-md gap-1.5 rounded-lg px-3 text-body" title="Write or import a page (N)">
            <Plus aria-hidden className="size-4" />New page
          </Button>
        ) : !canCreateTask(session) ? null : unified ? (
          // The unified workflow's split button: New task in one click, the caret for the rest.
          <NewTaskSplitButton ideas={ideasOffered(session)} />
        ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              data-top-new-task
              onClick={() => openCreateIssue()}
              className="relative h-control-md gap-1.5 rounded-lg px-3 text-body pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-1.5 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']"
            >
              <Plus aria-hidden className="size-4" />
              {flows ? <span className="@max-[600px]/top-bar:sr-only">New task</span> : "New task"}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            Create a task<span className="ml-1.5 font-mono text-caption opacity-70">C</span>
          </TooltipContent>
        </Tooltip>
        )}
      </div>
    </header>
  );
}

/** Where a record page belongs, as a view: Features (Plan) or Milestones. */
function recordView(noun: "Features" | "Milestones"): "plan" | "milestones" {
  return noun === "Features" ? "plan" : "milestones";
}

/** Leave the record page for the page it belongs to: the ticket closes, and the view is that page. */
function useLeaveRecord(): (noun: "Features" | "Milestones") => void {
  const session = useSessionNav();
  return (noun) => {
    session.close();
    const view = recordView(noun);
    if (session.view !== view) session.setView(view);
  };
}

/**
 * The top bar of a record page (unified workflow): the rail toggle, the page the record belongs
 * to as a link, a chevron, the record's title (truncated, whole in the tooltip), the sync pill;
 * on the right search and New task as on every page. No lens control: the record has tabs.
 */
function RecordTopBar({
  record,
  railMode,
  onToggleRail,
  cloud,
  hubCloud,
  onSyncNow,
}: {
  record: RecordPageState;
  railMode: RailMode;
  onToggleRail: () => void;
  cloud: CloudSurfaceReport | null;
  hubCloud: HubCloudReport | null;
  onSyncNow?: () => Promise<SyncNowResult>;
}) {
  const session = useSessionNav();
  const leave = useLeaveRecord();
  const toggleLabel = railMode === "full" ? "Collapse navigation" : "Expand navigation";
  const crumb = record.crumb;
  return (
    <header data-top-bar data-record-top-bar className="flex h-topbar shrink-0 items-center gap-3 border-b px-page">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={toggleLabel}
        aria-expanded={railMode === "full"}
        aria-keyshortcuts="["
        data-nav-toggle
        onClick={onToggleRail}
        className="relative -ml-2 shrink-0 rounded-lg text-text-tertiary hover:text-foreground"
      >
        <PanelLeft className="size-4" />
      </Button>
      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1" data-top-bar-title>
        {crumb ? (
          <>
            <button
              type="button"
              data-record-crumb={crumb.noun}
              onClick={() => leave(crumb.noun)}
              className="focus-ring shrink-0 rounded-md px-1 py-0.5 text-body text-text-secondary hover:bg-surface-hover hover:text-foreground"
            >
              {crumb.noun}
            </button>
            <ChevronRight aria-hidden className="size-4 shrink-0 text-text-tertiary" />
            <h1 title={crumb.title} className="min-w-0 truncate pl-0.5 text-heading font-semibold" data-record-title="">
              {crumb.title}
            </h1>
          </>
        ) : (
          <span aria-hidden className="h-5 w-64 rounded-md bg-[var(--segment-track)]" />
        )}
      </nav>
      <SharedBadge slug={currentWorkspace(session)?.slug ?? ""} report={cloud} />
      <CloudStrip report={cloud} hub={hubCloud} onSyncNow={onSyncNow} />
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <button
          type="button"
          data-top-search
          aria-label="Find a task or run a command"
          aria-keyshortcuts="Meta+K Control+K"
          onClick={openCommandPalette}
          className={cn(
            "relative flex h-control-md items-center gap-2 rounded-lg border bg-surface-sunken",
            "w-control-md justify-center px-0 lg:w-[clamp(14rem,20vw,20rem)] lg:justify-start lg:pr-1.5 lg:pl-2.5",
            "text-body text-text-tertiary transition-colors hover:border-border-strong hover:text-text-secondary focus-ring",
          )}
        >
          <Search aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left max-lg:hidden">Find a task or command</span>
          <kbd className="shrink-0 max-lg:hidden rounded-md border bg-surface-raised px-1.5 font-sans text-caption leading-5 text-text-tertiary">{paletteKeys()}</kbd>
        </button>
        {canCreateTask(session) ? <NewTaskSplitButton ideas={ideasOffered(session)} /> : null}
      </div>
    </header>
  );
}

/** The phone's header on a record page: Back to the page it belongs to, then the record's title on up to two lines. */
function RecordPhoneHeader({ record }: { record: RecordPageState }) {
  const leave = useLeaveRecord();
  const crumb = record.crumb;
  return (
    <header className="flex shrink-0 items-center gap-1 border-b py-1 pr-3 pl-1" data-record-phone-header="">
      <Button
        variant="ghost"
        aria-label={crumb ? `Back to ${crumb.noun}` : "Back"}
        data-record-back=""
        onClick={() => leave(crumb?.noun ?? "Features")}
        className="relative h-9 min-h-0 shrink-0 gap-0.5 px-2 text-[15px] font-normal text-foreground before:absolute before:-inset-y-1 before:inset-x-0 before:content-['']"
      >
        <ChevronRight aria-hidden className="size-5 rotate-180" />
        {crumb?.noun ?? "Back"}
      </Button>
      <h1 className="line-clamp-2 min-w-0 flex-1 text-[17px] leading-tight font-semibold" data-record-title="">
        {crumb?.title ?? ""}
      </h1>
    </header>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const session = useSessionNav();
  const wide = useWideViewport();
  const all = isAllWorkspaces(session);

  /**
   * Sync state, fetched ONCE per workspace shown — never on the 1.5s fingerprint poll.
   *
   * Connection state changes when a human runs `staple cloud connect`, not while they read a
   * page, so polling it would be a great deal of traffic to learn nothing — and a polled
   * status endpoint is the shape most likely to be quietly upgraded into a probe later. It
   * is keyed on the workspace, because a pill describing the workspace you just left would
   * be wrong; on All workspaces the hub's list is read instead and the pill counts.
   *
   * A failure leaves both null, which renders nothing: an unreachable local status route is
   * not a reason to put an error on a page about tasks. Read again when a Sync now finishes,
   * here or in Settings, and never applied once the scope has changed (`watchCloudStatus`).
   */
  const [cloud, setCloud] = useState<CloudSurfaceReport | null>(null);
  const [hubCloud, setHubCloud] = useState<HubCloudReport | null>(null);
  const ws = session.ws;
  useEffect(() => {
    setCloud(null);
    setHubCloud(null);
    return watchCloudStatus(
      { all, ws },
      {
        status: (scope) => getCloudStatus({ ws: scope }),
        workspaces: getCloudWorkspaces,
        onReport: setCloud,
        onHub: setHubCloud,
        subscribe: onCloudStatusChanged,
      },
    );
  }, [all, ws]);

  useEffect(() => {
    void refreshSharedWorkspaces();
  }, [session.version, ws]);

  /** Sync now from the sync card. The pill follows through `onCloudStatusChanged` above. */
  const onSyncNow = cloud === null ? undefined : () => syncThisWorkspace(cloud, ws);

  const { mode: railMode, toggle: toggleRail } = useRailMode();

  /**
   * The keyboard, decided in `railKeyAction` (nav-model.ts) from the facts this listener reads
   * off the DOM: an open dialog, menu or listbox owns the key, so `[` cannot switch the rail
   * under the open workspace switcher; otherwise the shortcut toggles, unless `[` was typed
   * into a field. A phone has no rail, so there the keys are nobody's.
   */
  useEffect(() => {
    if (!wide) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const action = railKeyAction(event, { surfaceOpen: floatingSurfaceIsOpen(), typing: isTyping(event.target) });
      if (action !== "toggle") return;
      event.preventDefault();
      toggleRail();
    };
    // CAPTURE phase, like the palette's cmd-K listener: Radix dismisses a dialog on a
    // document-capture keydown and React has unmounted it by the time a bubble listener
    // runs, so "is a dialog open" would already answer no. Window capture runs before
    // document capture.
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [wide, toggleRail]);

  const unified = useUnifiedWorkflow();
  const title = pageName(session.view, unified);
  // On a phone the lens control stands for the lens, so the header names the page alone ("Tasks").
  const phoneLenses = shellLensesFor(session.view, unified);
  const phoneTitle = phoneLenses ? pageTitle(session.view, unified).name : title;
  const scope = scopeName(session);

  const controls = useViewControls();
  const filterable = controls.filter;
  const hasHeaderControls = controls.arrange || controls.filter || controls.done;
  // The unified workflow's record page, over the view (detail/record/RecordPageMount.tsx).
  const record = useRecordPage();
  const pageOpen = unified && record !== null;
  const openPage = usePagesPlace().open;
  const readingPage = session.view === "pages" && session.labs?.computer.pages === true && openPage;
  /*
    ONE CONTROLS LINE UNDER THE NAME (phone). Tasks' lenses (unified workflow) lead the quick-filter
    strip, with the list's Mine | All after them (portalled into the strip's slot by the list,
    lib/filter-lead-slot.ts, under either flag state), rather than each taking a row of its own.
  */
  const lensesInStrip = phoneLenses !== null && filterable;
  const recordTitle = pageOpen && record?.crumb ? `${record.crumb.title} · ${record.crumb.noun}` : null;
  useEffect(() => {
    document.title = recordTitle ? `${recordTitle} · staple` : `${title} · ${scope} · staple`;
  }, [title, scope, recordTitle]);

  // The server said it is restarting for an update: the page is covered and inert until it answers.
  const updating = useUpdating();

  return (
    <>
    {/*
      THE FRAME. The whole page is the desk (the sidebar tint); the rail sits on it with no
      border of its own, and the content is a CARD laid on it — one hairline, 8px of desk
      showing round it (`--shell-gutter`), rounded corners — so the pane reads as a sheet on
      the desk rather than a region ruled off it. Below 768px the gutter and the radius go:
      a phone has no desk to show. `h-dvh`: the frame is the DYNAMIC viewport, so a
      collapsing browser toolbar never hides the foot. On its sides it keeps clear of a phone's
      notch and rounded corners.
    */}
    <div className="flex h-dvh bg-sidebar pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] text-foreground" data-shell={wide ? "wide" : "phone"} inert={updating || undefined}>
      {wide ? <NavRail mode={railMode} /> : null}

      <div
        data-content-frame
        className="flex min-w-0 flex-1 flex-col overflow-hidden bg-card md:my-gutter md:mr-gutter md:rounded-xl md:border md:shadow-xs"
      >
        {wide ? (
          <>
            {/* ── the desk: where you are and the primary action; then which tasks and how ── */}
            <TopBar railMode={railMode} onToggleRail={toggleRail} cloud={cloud} hubCloud={hubCloud} onSyncNow={onSyncNow} />
            <RecoveryStrip />
            {/* A record page has no list controls: the view's scope line and toolbar wait under it. */}
            {pageOpen ? null : (
              <>
                {/* All workspaces, a view whose experiment is on in some of them: which ones it leaves out. */}
                <LabsScopeLine />
                <Toolbar />
              </>
            )}
          </>
        ) : (
          <>
            {/* ── the phone's top bar: where you are, what is running, and the global verbs ── */}
            <div
              data-app-bar
              className="flex shrink-0 items-center gap-1 border-b bg-card px-1.5 pt-[max(0.25rem,env(safe-area-inset-top))] pb-1"
            >
              <div className="flex min-w-0 flex-1 justify-start pl-2">
                <WorkspaceSwitcher variant="bar" />
              </div>
              <PhoneRunStatus />
              {all ? null : <SharedBadge slug={currentWorkspace(session)?.slug ?? ""} report={cloud} compact />}
              <CloudStrip report={cloud} hub={hubCloud} compact onSyncNow={onSyncNow} />
              <BarButton label="Search and commands" onClick={openCommandPalette} data-bar-search>
                <Search aria-hidden />
              </BarButton>
              {session.view === "pages" && session.labs?.computer.pages && canCreateTask(session) ? (
                <BarButton label="New page" onClick={newPage} data-new-page=""><Plus aria-hidden /></BarButton>
              ) : canCreateTask(session) ? (
                <BarButton label="New task" onClick={() => openCreateIssue()} data-bar-new-task>
                  <SquarePen aria-hidden />
                </BarButton>
              ) : null}
            </div>

            <RecoveryStrip />

            {/* ── the phone's content header: what the view is, and its controls ── */}
            {pageOpen ? <RecordPhoneHeader record={record!} /> : readingPage ? (
              <header className="flex shrink-0 items-center gap-1 border-b py-1 pr-3 pl-1" data-pages-phone-header="">
                <button type="button" aria-label="Back to Pages" onClick={() => goPage({ open: undefined }, false)} className="flex h-11 shrink-0 items-center gap-1 rounded-lg px-2 text-[15px] focus-ring">
                  <ChevronLeft aria-hidden className="size-5" />Pages
                </button>
                <div id="pages-phone-title" className="min-w-0 flex-1" />
              </header>
            ) : (
            <header className="shrink-0 border-b">
              <div className={cn("relative flex min-h-13 items-center gap-1 pr-2 pl-4", phoneLenses && !lensesInStrip && "flex-wrap")}>
                <div className="flex min-w-0 items-baseline gap-2">
                  <h1 className="truncate text-[20px] font-semibold tracking-tight">
                    {phoneTitle}
                    {phoneTitle !== title ? <span className="sr-only"> › {pageTitle(session.view, unified).lens}</span> : null}
                  </h1>
                  <ViewStageTag className="self-center" />
                </div>
                {/*
                  A view's own controls beside its name, where the row has room: the view portals
                  them in (the Plan lenses do). Empty, it is not drawn, so every other row is as it was.
                */}
                {/*
                  Tasks' lenses (unified workflow) lead the quick-filter strip under the name (above);
                  the row beside "Tasks" belongs to the FilterBar's controls, which stay exactly where
                  they are. Only a Tasks page without the strip gives them the slot's second row.
                */}
                <div
                  data-phone-header-slot
                  className={cn(
                    "flex min-w-0 flex-1 items-center justify-end empty:hidden",
                    phoneLenses && !lensesInStrip && "order-last basis-full justify-start pt-0.5 pb-2.5",
                  )}
                >
                  {phoneLenses && !lensesInStrip ? <ShellLensControl lenses={phoneLenses} /> : null}
                </div>
                {/* `FilterBar` owns its own `ml-auto`, so this row says nothing about its right. */}
                {hasHeaderControls ? <FilterBar /> : null}
              </div>
            </header>
            )}

            {pageOpen ? null : <LabsScopeLine />}

            {/* The quick-filter strip, directly under the header. See FilterChips. */}
            {filterable && !pageOpen ? (
              <FilterChips
                views={lensesInStrip}
                lead={
                  <>
                    {lensesInStrip && phoneLenses ? <ShellLensControl lenses={phoneLenses} /> : null}
                    {/* The list's Mine | All, when it has a reason (lib/filter-lead-slot.ts). No box of its own. */}
                    <span data-filter-lead-slot="" className="contents" />
                  </>
                }
              />
            ) : null}
          </>
        )}

        {/*
          `relative` so anything that wants to anchor to the content area rather than the
          viewport has something to anchor to. `overflow-hidden` and NOT `overflow-y-auto`:
          the shell does not scroll its child. Each view owns its own scroll container,
          which is what lets the tree put sticky group headers at the top of the list and
          lets the graph canvas fill the box instead of computing its height from the
          viewport minus a guess at this header's size.
        */}
        <main className="relative min-h-0 flex-1 overflow-hidden">
          {unified ? (
            <>
              {/*
                The view stays mounted under a record page, inert and covered, so Back to drawer
                returns to the same list where it was. `contents`: the wrapper adds no box.
              */}
              <div className="contents" data-record-under="" inert={pageOpen || undefined}>
                {children}
              </div>
              <RecordPageMount />
            </>
          ) : (
            children
          )}
        </main>

        {/*
          A run that ended: a notice naming why and what needs a person, on every view. A
          workspace that left the list: one calm notice with "Add it back". A release seen for the
          first time, and an update that finished: one notice each. An order of the pages that
          could not be saved. On a desk they all sit
          in one column in the bottom-right corner, so they stack rather than cover each other.
        */}
        {wide ? (
          <div data-shell-corner className="pointer-events-none fixed right-[calc(1rem+env(safe-area-inset-right))] bottom-4 z-[60] flex flex-col items-end gap-2">
            <WorkspaceNotices placement="corner" />
            <RunStopNotices placement="corner" />
            <UpdateNotice placement="corner" />
            <NavigationNotice placement="corner" />
          </div>
        ) : (
          <>
            <WorkspaceNotices placement="strip" />
            <RunStopNotices placement="strip" />
            <UpdateNotice placement="strip" />
            <NavigationNotice placement="strip" />
          </>
        )}
        {/* a join request toast, polled only with automatic sync on (JoinRequestToast). */}
        {all ? null : <JoinRequestWatcher report={cloud} slug={currentWorkspace(session)?.slug ?? ""} />}
        {wide ? null : <ViewTabBar />}
      </div>
    </div>
    <UpdatingOverlay address={typeof window === "undefined" ? "" : (window.location?.host ?? "")} />
    </>
  );
}
