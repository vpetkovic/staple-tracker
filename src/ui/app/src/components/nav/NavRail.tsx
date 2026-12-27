/**
 * The navigation rail: the desk's left column. (A phone has no rail: its tab bar and More
 * sheet, `ViewTabBar.tsx`, carry the same places.)
 *
 * The head is the scope, everything under it is in that scope, the foot is the computer, and
 * exactly one row is ever highlighted.
 *
 * ── TOP TO BOTTOM ─────────────────────────────────────────────────────────────────────
 *
 *   HEAD     the scope: its tile and its name ("All workspaces", "staple"). In hub mode it is
 *            the workspace switcher (`WorkspaceSwitcher variant="head"`); with one workspace
 *            it is the name as words. On a view about this computer it steps back to the
 *            secondary tone, because the page is not in the scope.
 *   NOW      Inbox (how much waits on a person, a dot when some is new), Autopilot (how many
 *            groups are live, then one link per worker) and Queue (what agents
 *            take next). The Inbox count and the runs follow the scope, as the Inbox and
 *            Autopilot pages do: the chosen workspace's, or every one's on All workspaces.
 *   RECORDS  12px below: the scope's work by shape. Tasks (with the scope's projects under
 *            it, and a `+` for a new one), Graph, Milestones, Plan (planning on), Estimates.
 *   FOOT     above a hairline, at the bottom: what reads the same whichever workspace is
 *            chosen. An update of this computer's Staple, only while there is one
 *            (`components/update/UpdateRailRow.tsx`): the foot hangs from the bottom, so nothing
 *            under it moves. Workspaces (this computer's list, with an amber mark when one needs
 *            attention; a page for every workspace only), Usage, Integrations, Analytics,
 *            Settings and the theme.
 *
 * The zones are `NAV_GROUPS` (nav-model.ts) and are set apart by space, with no labels and
 * nothing to fold: with eleven rows there is nothing to put away. The global verbs (find
 * anything, New task) and the rail's own toggle are in the top bar (see AppShell).
 *
 * ── TWO WIDTHS ────────────────────────────────────────────────────────────────────────
 *
 * `full` (w-rail) is rows with names and marks. `narrow` (w-rail-narrow, 52px) is icons only,
 * each a 36px button named for its row, with a tooltip that says the name and the mark in
 * words; the Inbox count and the live dot stay on the icon, so the two signals that matter
 * most are on screen at both widths. Sub-rows are the full rail's alone. Both widths draw the
 * same reads, made once here (`useRailReads`).
 *
 * ── ONE HIGHLIGHT ─────────────────────────────────────────────────────────────────────
 *
 * A view row is a `<button>` with `aria-current="page"`, and the styling reads that attribute,
 * so the DOM and the paint cannot disagree. When a child is the place (Tasks narrowed to one
 * project, a live run open on the Autopilot page) the child fills and carries
 * `aria-current="true"`; the parent keeps `aria-current="page"` and is marked
 * `data-child-current`, which draws it in the foreground tone without the fill.
 *
 * ── SUB-ROWS AND MARKS ────────────────────────────────────────────────────────────────
 *
 * The live runs and the projects share one shape: 28px rows on a hairline spine that drops
 * from the parent's icon, a 14px leading slot (the run's state dot, a folder), the name, then
 * what sits on the right. Marks share one register (`MARK_CLASS`): a count is a tertiary
 * number, "new" is a 6px accent dot before it, live is the run's state dot before "n live".
 * Row actions (the `+`, a project's gear) appear on hover and focus, are always in the tab
 * order, and are always visible on a touch screen. Every control has the one focus ring,
 * drawn inside (`focus-ring-inset`) so the rail's edge never clips it.
 */
import { ChevronDown, Cog, FolderKanban, Moon, Plus, Plug, Settings, Sun } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useInboxBadge, type InboxBadge } from "@/lib/attention";
import { usePendingJoinRequests } from "@/lib/pending-requests";
import { bannerLine, liveStateText } from "@/lib/run-text";
import { liveRunItems, useRuns } from "@/lib/runs";
import { useFlowsAttention } from "@/lib/flows-waiting";
import { groupRunTarget } from "@/lib/run-link";
import { useConnection, type Connection } from "@/lib/useStaple";
import { isAllWorkspaces, navigateTo, useSessionNav, type ViewName } from "@/lib/session";
import { useLabs } from "@/lib/labs";
import { openFeaturesLens } from "@/lib/features-lens";
import { NO_RAIL_FEATURES, featuresInProgressWords, useStartedFeatures, type RailFeatures } from "@/lib/started-features";
import { featuresOffered, navOwnerOf } from "@/lib/unified-views";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { useTheme } from "@/lib/theme";
import { runHref } from "@/lib/session-url";
import { openProjectDialog, openSettings } from "@/lib/shell-events";
import type { MilestoneRunGroup, RunEntry } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { ConnectionView } from "@/integrations/connection-status";
import { needsAttention } from "@/settings/integrations/integrations-model";
import { loadFeaturesFolded, navGroup, projectCaption, saveFeaturesFolded, type NavItem } from "./nav-model";
import {
  AccentDot,
  AttentionMark,
  ConnectionDot,
  CornerDot,
  FlowsWaitingMark,
  FORCED_CURRENT_CLASS,
  STALE_MARKS_CLASS,
  railFocusSelector,
  countBadgeClass,
  MARK_CLASS,
  PendingMark,
  pendingWords,
  useConnections,
  useScopeProjects,
  useWorkspaceAttention,
  WorkspaceAttentionMark,
  type ScopeProjects,
} from "./nav-shared";
import type { RailMode } from "./rail-mode";
import {
  autopilotLiveText,
  currentTopRow,
  groupAtWork,
  inboxMarkWords,
  inboxRowMark,
  liveDotTone,
  openRunOnPlainClick,
  runSubRowAside,
  runSubRowLabel,
  runSubRows,
  tabBadgeText,
} from "./top-nav-model";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { UpdateAnnouncer, UpdateRailRow } from "@/components/update/UpdateRailRow";
import { WrappedRailRow } from "@/components/wrapped/WrappedCue";
import { useUpdating } from "@/lib/update";
import { isRecordPageOf, openRecordPage, recordPageView, useRecordPage } from "@/lib/record-page";

/**
 * One full-rail row: 32px, 13px, 8px corners, a 16px icon. The ACTIVE row is filled, medium
 * weight, foreground icon; a parent whose child is the place keeps the weight and the tone
 * but not the fill (`data-child-current`).
 */
export const RAIL_ROW_CLASS = cn(
  "flex h-8 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 text-left text-body font-normal focus-ring-inset pointer-coarse:h-11",
  "text-sidebar-foreground/85 transition-colors duration-(--motion-duration-fast) hover:bg-surface-hover hover:text-foreground",
  "aria-[current]:font-medium aria-[current]:text-foreground [&[aria-current]:not([data-child-current])]:bg-surface-selected",
  "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-text-tertiary hover:[&_svg]:text-foreground aria-[current]:[&_svg]:text-foreground",
  FORCED_CURRENT_CLASS,
);

/** A sub-row under a full-rail row: a live run or a project. 28px, 6px corners. */
const SUBROW_CLASS = cn(
  "flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left font-normal focus-ring-inset pointer-coarse:h-11",
  "text-sidebar-foreground/85 transition-colors duration-(--motion-duration-fast) hover:bg-surface-hover hover:text-foreground",
  "aria-[current]:bg-surface-selected aria-[current]:text-foreground",
  "[&_svg]:text-text-tertiary hover:[&_svg]:text-foreground aria-[current]:[&_svg]:text-foreground",
  FORCED_CURRENT_CLASS,
);

/** The list a parent's sub-rows hang in: a hairline spine dropping from the parent icon's centre. */
const SPINE_CLASS = "mt-px ml-4 flex flex-col gap-px border-l border-sidebar-border pl-1.5";

/** The 14px slot that leads a sub-row, so a dot and a folder sit on one line. `mark`: what it holds is a mark (a run's state). */
function LeadSlot({ children, mark = false }: { children?: ReactNode; mark?: boolean }) {
  return (
    <span data-nav-mark={mark || undefined} className="flex size-3.5 shrink-0 items-center justify-center">
      {children}
    </span>
  );
}

/**
 * An icon button on a row's right edge: invisible until the row is hovered or the button is
 * focused, but always in the tab order; a control only a mouse can find is not a control.
 */
const ROW_ACTION_CLASS = cn(
  "absolute top-1/2 right-1 flex size-6 -translate-y-1/2 items-center justify-center rounded-md",
  "text-text-tertiary opacity-0 transition-opacity focus-ring-inset",
  "group-hover/row:opacity-100 group-focus-within/row:opacity-100 hover:bg-surface-active hover:text-foreground",
  // A touch screen has no hover: the action is simply always there, at thumb size.
  "[@media(hover:none)]:opacity-100 pointer-coarse:right-0 pointer-coarse:size-11",
);

/**
 * One narrow-rail button: a 36px square, an 18px icon, the same hover and active treatment.
 * Under a finger it keeps its size and look; the 44px it needs is an invisible hit area round
 * it, and the buttons stand 8px apart so those areas meet without overlapping.
 */
const ICON_BUTTON_CLASS = cn(
  "relative flex size-9 shrink-0 items-center justify-center rounded-lg focus-ring-inset",
  "pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-1 pointer-coarse:before:content-['']",
  "text-text-tertiary transition-colors duration-(--motion-duration-fast) hover:bg-surface-hover hover:text-foreground",
  "aria-[current]:bg-surface-selected aria-[current]:text-foreground",
  "[&_svg]:size-[18px] [&_svg]:shrink-0",
  FORCED_CURRENT_CLASS,
);

/** A run's state as a dot: its tone's colour, breathing only while it works, never under reduced motion. */
function RunDot({ tone }: { tone: ReturnType<typeof liveStateText>["tone"] }) {
  return (
    <span
      aria-hidden
      data-run-dot={tone}
      className={cn(
        "size-2 shrink-0 rounded-full forced-color-adjust-none",
        tone === "ok" && "motion-safe:animate-[staple-breathe_var(--motion-working-pulse)_var(--motion-ease-standard)_infinite]",
      )}
      style={{ backgroundColor: `var(--plain-${tone}-fg)` }}
    />
  );
}

/**
 * RECONNECTING, said once, quietly: a row-shaped status in its own slot between the rail's
 * scrolling body and the foot, so however long the rail it is never scrolled out of sight,
 * while the server is not answering the page's polls. In a short window, where the rail is one
 * scrolling column, it is drawn last and sticks to the bottom edge, and the column keeps its height
 * free there (`short:scroll-pb-10`), so no row is brought into view behind it. Not a control. The live
 * region is always there and empty while the page is live, so a screen reader hears the change
 * when it comes. The full rail says the word; the narrow rail shows the dot, named and with a
 * tooltip.
 */
function ConnectionStatus({ connection, narrow }: { connection: Connection; narrow: boolean }) {
  return (
    <div role="status" aria-live="polite" className={cn("shrink-0 short:sticky short:bottom-0 short:z-10 short:order-last short:bg-sidebar", narrow ? "flex justify-center" : "px-3")}>
      {connection !== "reconnecting" ? null : narrow ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <div data-nav-connection="reconnecting" aria-label="Reconnecting" className="mb-1 flex size-9 items-center justify-center">
              <ConnectionDot />
              <span className="sr-only">Reconnecting</span>
            </div>
          </TooltipTrigger>
          <TooltipContent side="right">Reconnecting</TooltipContent>
        </Tooltip>
      ) : (
        // The 14px slot starts 9px in, so the dot's centre is on the row icons' centre line,
        // and the word starts where the row labels do.
        <div data-nav-connection="reconnecting" className="mb-1 flex h-7 items-center gap-[11px] pl-[9px] text-label text-text-tertiary">
          <span className="flex size-3.5 shrink-0 items-center justify-center">
            <ConnectionDot />
          </span>
          Reconnecting
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- the reads, once

interface RailReads {
  connection: Connection;
  badge: InboxBadge;
  live: readonly RunEntry[];
  /** The live milestone groups: each one rail item, its runs not listed again. */
  groups: readonly MilestoneRunGroup[];
  pending: number;
  connections: ReadonlyArray<Pick<ConnectionView, "health">>;
  projects: ScopeProjects;
}

function useRailReads(): RailReads {
  const runs = useRuns();
  const connection = useConnection();
  // A server restarting for an update said so: the Updating overlay has the page, and nothing is "reconnecting".
  const updating = useUpdating();
  return {
    connection: updating ? "live" : connection,
    badge: useInboxBadge(),
    live: runs.live,
    groups: runs.groups,
    pending: usePendingJoinRequests(),
    connections: useConnections(),
    projects: useScopeProjects(),
  };
}

/** What decides which of a zone's rows are shown: planning, the Labs experiments, the scope. */
interface ZoneScope {
  planningEnabled: boolean | undefined;
  hidden: ReadonlySet<ViewName>;
  /** The unified workflow is on: the records zone is Tasks, Features and Milestones. */
  unified: boolean;
  allWorkspaces: boolean;
}

/**
 * The rail's rows of a zone: Plan only while planning is on (Features, while the unified workflow
 * is on, on All workspaces too), and a view behind a Labs experiment only while it is on in at
 * least one workspace in scope (`hidden`, `lib/labs.ts`).
 */
function zoneItems(id: "views" | "machine" | "foot", scope: ZoneScope): readonly NavItem[] {
  const plan = featuresOffered(scope, scope.unified);
  return navGroup(id, scope.unified).items.filter((entry) => (entry.view !== "plan" || plan) && !scope.hidden.has(entry.view));
}

/** The zone scope from the page's session and reads, once per rail. */
function useZoneScope(): ZoneScope {
  const session = useSessionNav();
  const hidden = useLabs().hiddenViews;
  const unified = useUnifiedWorkflow();
  return { planningEnabled: session.planningEnabled, hidden, unified, allWorkspaces: isAllWorkspaces(session) };
}



export function NavRail({ mode }: { mode: RailMode }) {
  const reads = useRailReads();
  const width = mode === "full" ? "w-rail" : "w-rail-narrow";
  /**
   * The two widths are different elements, so switching (`[` pressed with the focus in the rail)
   * would drop the focus to the page. While the other shape renders, the old one is still on
   * screen: note where the focus was in it, then move it to the same place in the new one (a
   * sub-row's parent row), or to the top bar's toggle. Focus outside the rail is left alone.
   */
  const nav = useRef<HTMLElement>(null);
  const shown = useRef(mode);
  const carried = useRef<string | null>(null);
  if (shown.current !== mode) {
    const active = typeof document === "undefined" ? null : document.activeElement;
    carried.current = active && nav.current?.contains(active) ? railFocusSelector(active) : null;
    shown.current = mode;
  }
  useLayoutEffect(() => {
    const selector = carried.current;
    carried.current = null;
    if (selector === null) return;
    // A button only: a single workspace's head is words, not a control, and cannot take the focus.
    const target = (selector && nav.current?.querySelector<HTMLElement>(`button${selector}`)) || document.querySelector<HTMLElement>("[data-nav-toggle]");
    target?.focus();
  }, [mode]);
  useCurrentRowInView(nav, mode, reads);
  return (
    <nav
      ref={nav}
      aria-label="Primary"
      data-nav-rail
      data-rail-mode={mode}
      data-stale={reads.connection === "reconnecting" ? "" : undefined}
      className={cn(
        "flex h-full shrink-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground",
        STALE_MARKS_CLASS,
        // The width eases between the two (never under reduced motion). The rows inside switch at
        // once and keep their own width, so the moving edge reveals or covers them like a curtain
        // instead of squeezing them through every width in between.
        "transition-[width] duration-(--motion-duration-base) ease-(--motion-ease-out) motion-reduce:transition-none",
        width,
      )}
    >
      <div className={cn("flex h-full shrink-0 flex-col short:overflow-y-auto short:overscroll-contain", reads.connection === "reconnecting" && "short:scroll-pb-10", width)}>
        {mode === "full" ? <FullRail reads={reads} /> : <NarrowRail reads={reads} />}
      </div>
    </nav>
  );
}

/**
 * THE PAGE YOU ARE ON IS IN SIGHT. When the place changes (another page, a run, a project or a
 * feature's page), when the rows above it arrive after it, and when the window changes size, the rail
 * scrolls just far enough to show its row. Nothing else moves it: where a person scrolled the rail is
 * where it stays while the page goes on polling, even when the current line leaves its list, and even
 * when rows still to come arrive.
 */
function useCurrentRowInView(nav: RefObject<HTMLElement | null>, mode: RailMode, reads: RailReads): void {
  const { run, ws, projects } = useSessionNav();
  const view = useRailView();
  const record = useRecordPage()?.crumb ?? null;
  // Until each first answer the rail is without that list's rows, which push down what is under them.
  const waiting = [useRuns().loading, projects.loading, useStartedFeatures() === NO_RAIL_FEATURES];
  const byPerson = usePersonScrolled(nav);
  useLayoutEffect(() => {
    byPerson.current = "no";
    showRow(currentRow(nav.current));
  }, [nav, byPerson, mode, view, run, ws, record, reads.projects.activeId]);
  useLayoutEffect(() => {
    if (byPerson.current !== "scrolled") showRow(currentRow(nav.current));
  }, [nav, byPerson, ...waiting]);
  useEffect(() => {
    const onResize = () => showRow(currentRow(nav.current));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [nav]);
  // Reconnecting takes the bottom edge: a row it would lie on moves clear, one out of sight stays there.
  const reconnecting = reads.connection === "reconnecting";
  useLayoutEffect(() => {
    const row = currentRow(nav.current);
    if (!reconnecting || !row) return;
    const [rail, place] = [nav.current!.getBoundingClientRect(), row.getBoundingClientRect()];
    if (place.top >= rail.top && place.bottom <= rail.bottom) showRow(row);
  }, [nav, reconnecting]);
}

/**
 * Has a person scrolled the rail since this was last set to "no"? A scroll counts once a hand has been
 * on the rail: `showRow` and the browser, which keeps its place as rows come in above, scroll it too.
 */
function usePersonScrolled(nav: RefObject<HTMLElement | null>): RefObject<"no" | "touched" | "scrolled"> {
  const state = useRef<"no" | "touched" | "scrolled">("no");
  useEffect(() => {
    const rail = nav.current!;
    const onHand = (event: Event) => {
      // A press counts on the scrollbar alone, which is the scrolling part itself: on a row it is a click.
      if (event.type === "pointerdown" && getComputedStyle(event.target as Element).overflowY !== "auto") return;
      if (state.current === "no") state.current = "touched";
    };
    const onScroll = () => {
      if (state.current === "touched") state.current = "scrolled";
    };
    const hands = ["wheel", "touchmove", "pointerdown", "keydown", "focusin"];
    for (const type of hands) rail.addEventListener(type, onHand, { passive: true });
    rail.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      for (const type of hands) rail.removeEventListener(type, onHand);
      rail.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [nav]);
  return state;
}

/** The one filled row: a parent whose child is the place is not it. */
const currentRow = (nav: HTMLElement | null): Element | null => nav?.querySelector("[aria-current]:not([data-child-current])") ?? null;

/** Scroll whichever part of the rail scrolls, down or up only: `scrollIntoView` would also shift the rail sideways while its width eases. */
function showRow(row: Element | null): void {
  for (let box = row?.parentElement; row && box && !box.hasAttribute("data-nav-rail"); box = box.parentElement) {
    if (box.scrollHeight <= box.clientHeight || getComputedStyle(box).overflowY !== "auto") continue;
    const { top, bottom } = row.getBoundingClientRect();
    const frame = box.getBoundingClientRect();
    const floor = frame.bottom - (Number.parseFloat(getComputedStyle(box).scrollPaddingBottom) || 0);
    if (top < frame.top) box.scrollTop -= frame.top - top;
    else if (bottom > floor) box.scrollTop += bottom - floor;
  }
}

/**
 * The page the rail marks current: the view on screen, or, while a feature's or a milestone's page
 * is open over it (unified workflow), Features or Milestones (DESIGN-SPEC §5.1). Off, the view.
 */
function useRailView(): ViewName {
  const session = useSessionNav();
  const unified = useUnifiedWorkflow();
  const page = useRecordPage();
  return (unified ? recordPageView(page) : null) ?? session.view;
}

// ---------------------------------------------------------------- the full rail

function FullRail({ reads }: { reads: RailReads }) {
  const scope = useZoneScope();
  // The features in progress, read once by App while the unified workflow is on (lib/started-features.ts).
  const features = useStartedFeatures();
  return (
    <>
      {/* The head is level with the top bar: the content card starts one gutter down, so this row does too. */}
      <div className="mt-gutter flex h-topbar shrink-0 items-center px-3">
        <WorkspaceSwitcher variant="head" />
      </div>

      <div className="staple-momentum flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pt-2 pb-3 short:min-h-fit short:shrink-0 short:overflow-visible">
        <TopRows badge={reads.badge} live={reads.live} groups={reads.groups} />
        <ul role="list" data-nav-group="views" aria-label="Records" className="mt-3 flex flex-col gap-px">
          {zoneItems("views", scope).map((entry) => (
            <NavItemRow key={entry.id} entry={entry} projects={reads.projects} features={features} />
          ))}
        </ul>
      </div>
      <ConnectionStatus connection={reads.connection} narrow={false} />

      {/* ── the foot: this computer ── */}
      <div className="shrink-0 border-t border-sidebar-border/70 px-3 py-2">
        <ul role="list" data-nav-group="machine" aria-label="This computer" className="flex flex-col gap-px">
          <UpdateRailRow />
          <WrappedRailRow />
          {zoneItems("machine", scope).map((entry) => (
            <NavItemRow key={entry.id} entry={entry} projects={reads.projects} />
          ))}
          <li>
            <IntegrationsRailRow connections={reads.connections} onClick={() => openSettings({ section: "integrations" })} />
          </li>
          {/* Under Integrations: what reads every workspace on this computer (`FOOT_VIEWS`). */}
          {zoneItems("foot", scope).map((entry) => (
            <NavItemRow key={entry.id} entry={entry} projects={reads.projects} />
          ))}
          {/* Under a finger the theme's hit area reaches 6px past its box: 8px apart, it never covers Settings. */}
          <li className="flex items-center gap-1 pointer-coarse:gap-2">
            <button
              type="button"
              aria-label="Settings"
              title="Settings — this computer and every workspace"
              data-nav-settings
              onClick={() => openSettings()}
              className={RAIL_ROW_CLASS}
            >
              <Settings aria-hidden />
              Settings
              {/* join requests this page has heard of. Reading the count asks nobody. */}
              <PendingMark pending={reads.pending} />
            </button>
            <ThemeButton />
          </li>
        </ul>
        <UpdateAnnouncer />
      </div>
    </>
  );
}

/**
 * The scope's projects, one sub-row each, under Tasks. A row is the place when Tasks is on
 * screen filtered to exactly that project (the state a click on it produces) and says so with
 * `aria-current="true"`: the page is Tasks, this is a place within it. The count is the
 * project's open issues and gives way to the gear on hover and focus. Nothing renders while
 * the list is empty: the `+` on Tasks is the affordance.
 */
function ProjectSubItems({ projects }: { projects: ScopeProjects }) {
  const session = useSessionNav();
  if (projects.rows.length === 0) return null;
  return (
    <ul role="list" data-nav-projects className={SPINE_CLASS}>
      {projects.rows.map((row) => {
        const { project } = row;
        const caption = projectCaption(row.workspace, projects.workspaces);
        const open = projects.openCounts.get(project.id) ?? 0;
        return (
          <li key={`${row.workspace}/${project.id}`} className="group/row relative">
            <button
              type="button"
              data-nav-project={project.id}
              aria-current={projects.activeId === project.id ? "true" : undefined}
              title={caption ? `${project.name} · ${row.workspace}` : project.name}
              onClick={() => session.focusProject(project.id)}
              // The count sits in the marks' column and gives way to the gear in the same spot; on a
              // touch screen both are always there, so the row leaves the gear its own room.
              className={cn(SUBROW_CLASS, "text-body [@media(hover:none)]:pr-12")}
            >
              <LeadSlot>
                <FolderKanban aria-hidden className="size-3.5" />
              </LeadSlot>
              {/* The name keeps priority: a caption takes at most 40% and truncates (the title has both). */}
              <span className="min-w-0 flex-1 truncate">{project.name}</span>
              {caption ? <span className="max-w-[40%] min-w-0 truncate text-caption text-text-tertiary">{caption}</span> : null}
              <span
                data-nav-project-count
                data-nav-mark
                aria-label={`${open} open`}
                className={cn(
                  MARK_CLASS,
                  "ml-0",
                  "transition-opacity group-hover/row:opacity-0 group-focus-within/row:opacity-0 [@media(hover:none)]:opacity-100",
                )}
              >
                {open}
              </span>
            </button>
            <button
              type="button"
              aria-label={`Project settings: ${project.name}`}
              title="Project settings"
              data-nav-project-settings={project.id}
              onClick={() => openProjectDialog({ mode: "edit", row })}
              className={ROW_ACTION_CLASS}
            >
              <Cog className="size-3.5" aria-hidden />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function NavItemRow({ entry, projects, features }: { entry: NavItem; projects: ScopeProjects; features?: RailFeatures }) {
  const session = useSessionNav();
  const unified = useUnifiedWorkflow();
  const Icon = entry.icon;
  // The Graph lens of Tasks is Tasks while the unified workflow is on (lib/unified-views.ts).
  const railView = useRailView();
  const active = entry.view === navOwnerOf(railView, unified);
  const hostsProjects = entry.subItems === "projects";
  const hostsFeatures = entry.subItems === "features" && features !== undefined && features.features.length > 0;
  const [folded, setFolded] = useState(loadFeaturesFolded);
  // A feature sub-row is the current row while its page is open: Features is then its parent.
  const page = useRecordPage();
  const featureCurrent = hostsFeatures && !folded && features!.features.some((feature) => isRecordPageOf(page, feature.workspace, feature.ref));
  const fold = () => {
    setFolded(!folded);
    saveFeaturesFolded(!folded);
  };
  return (
    <li>
      <div className="group/row relative">
        <button
          type="button"
          data-nav-item={entry.id}
          aria-current={active ? "page" : undefined}
          data-child-current={active && ((hostsProjects && projects.activeId !== null) || featureCurrent) ? "" : undefined}
          onClick={() => navigateTo(session, entry.view)}
          className={cn(RAIL_ROW_CLASS, (entry.action || hostsFeatures) && "pr-8 pointer-coarse:pr-12")}
        >
          <Icon aria-hidden />
          <span className="truncate">{entry.label}</span>
          {entry.view === "workspaces" ? <WorkspacesRowMark /> : null}
          {entry.view === "flows" ? <FlowsWaitingMark /> : null}
        </button>
        {hostsFeatures ? (
          // The fold: on hover and focus, like every row action, and remembered by this browser.
          <button
            type="button"
            aria-label={folded ? "Show features in progress" : "Hide features in progress"}
            aria-expanded={!folded}
            aria-controls="nav-features-in-progress"
            title={folded ? "Show features in progress" : "Hide features in progress"}
            data-nav-features-fold
            onClick={fold}
            className={ROW_ACTION_CLASS}
          >
            <ChevronDown aria-hidden className={cn("size-3.5 transition-transform", folded && "-rotate-90")} />
          </button>
        ) : null}
        {entry.action ? (
          <button
            type="button"
            aria-label={entry.action.label}
            title={entry.action.label}
            data-nav-action={entry.action.id}
            onClick={() => openProjectDialog({ mode: "create", workspace: session.ws || undefined })}
            className={ROW_ACTION_CLASS}
          >
            <Plus className="size-3.5" aria-hidden />
          </button>
        ) : null}
      </div>
      {hostsProjects ? <ProjectSubItems projects={projects} /> : null}
      {hostsFeatures && !folded ? <FeatureSubItems features={features!} /> : null}
    </li>
  );
}

/** A workspace's 14px tile on a sub-row: its letter, as the switcher's tile, for a feature on All workspaces. */
function SubRowTile({ workspace }: { workspace: { slug: string; prefix: string } }) {
  return (
    <span aria-hidden data-nav-feature-tile={workspace.slug} className="flex size-3.5 items-center justify-center rounded-[4px] bg-foreground text-[9px] leading-none font-semibold text-background">
      {(workspace.prefix || workspace.slug).slice(0, 1).toUpperCase()}
    </span>
  );
}

/**
 * The features in progress under Features: at most four, most recent activity first, each a 28px
 * sub-row on the spine with the in-progress dot (the workspace's tile on All workspaces), its whole
 * title (cut with an ellipsis where the row ends) and the percent done as its mark; a fifth row says how many more and opens Features on its
 * Roadmap. A row opens the feature.
 */
function FeatureSubItems({ features }: { features: RailFeatures }) {
  const session = useSessionNav();
  // The feature whose page is open is the current row, and Features is drawn as its parent.
  const page = useRecordPage();
  const all = isAllWorkspaces(session);
  const { features: shown, more } = features;
  return (
    <ul role="list" id="nav-features-in-progress" data-nav-features aria-label="Features in progress" className={SPINE_CLASS}>
      {shown.map((feature) => {
        const workspace = session.workspaces.find((entry) => entry.slug === feature.workspace) ?? { slug: feature.workspace, prefix: "" };
        return (
          <li key={`${feature.workspace}/${feature.ref}`}>
            <button
              type="button"
              data-nav-feature={feature.ref}
              aria-current={isRecordPageOf(page, feature.workspace, feature.ref) ? "true" : undefined}
              title={all ? `${feature.title} · ${feature.workspace}` : feature.title}
              aria-label={[feature.title, `${feature.percent}% done`, all ? feature.workspace : null].filter(Boolean).join(", ")}
              onClick={() => openRecordPage(session, feature.workspace, feature.ref)}
              className={cn(SUBROW_CLASS, "text-label")}
            >
              <LeadSlot mark={!all}>
                {all ? (
                  <SubRowTile workspace={workspace} />
                ) : (
                  <span aria-hidden className="size-1.5 rounded-full forced-color-adjust-none" style={{ backgroundColor: "var(--status-task-in_progress)" }} />
                )}
              </LeadSlot>
              <span className="min-w-0 flex-1 truncate">{feature.title}</span>
              <span aria-hidden data-nav-mark data-nav-feature-percent className={cn(MARK_CLASS, "ml-0")}>
                {feature.percent}%
              </span>
            </button>
          </li>
        );
      })}
      {more > 0 ? (
        <li>
          <button type="button" data-nav-features-more onClick={() => openFeaturesLens(session, "horizons")} className={cn(SUBROW_CLASS, "text-label")}>
            <LeadSlot />
            <span className="truncate">{more} more</span>
          </button>
        </li>
      ) : null}
    </ul>
  );
}

/** The Workspaces row's mark: the amber dot and how many workspaces need attention. */
function WorkspacesRowMark() {
  return <WorkspaceAttentionMark attention={useWorkspaceAttention()} />;
}

/**
 * NOW: Inbox, Autopilot and Queue, the full rail's first rows, a plain list with no heading.
 * Presentational: everything it shows arrives as props, so a test renders it to markup.
 *
 * The Inbox row says how much waits on a person in the scope, with a dot when some of it is
 * new to this browser. The Autopilot row counts live groups. The first four show each worker
 * as a link to its own run, with parallel workers under one initiative title. A milestone worked
 * by several runs across workspaces is one line (`<milestone> · 3 at work`), linking the group.
 */
export function RailTopRows({
  view,
  run,
  badge,
  live,
  groups = [],
  showWorkspace,
  hrefFor,
  onSelect,
  onOpenRun,
}: {
  view: ViewName;
  run: string | null;
  badge: InboxBadge;
  live: readonly RunEntry[];
  groups?: readonly MilestoneRunGroup[];
  showWorkspace: boolean;
  hrefFor: (runId: string) => string;
  onSelect: (view: ViewName) => void;
  onOpenRun: (runId: string | null) => void;
}) {
  const [inbox, autopilot, queue] = navGroup("top").items as [NavItem, NavItem, NavItem];
  const items = liveRunItems(live, groups);
  const { shown, more } = runSubRows(items);
  const current = currentTopRow(view, run, shown.flatMap((item) => (item.kind === "group" ? [groupRunTarget(item.group.groupKey)] : item.workers.map((entry) => entry.run.id))));
  const mark = inboxRowMark(badge);
  const liveText = autopilotLiveText(items.length);
  const liveTone = liveDotTone(live);
  const runIsCurrent = current?.startsWith("run:") ?? false;
  const InboxIcon = inbox.icon;
  const AutopilotIcon = autopilot.icon;
  const QueueIcon = queue.icon;
  return (
    <ul role="list" data-nav-group="top" aria-label="Inbox, Autopilot and Queue" className="flex flex-col gap-px">
      <li>
        <button
          type="button"
          data-nav-item={inbox.id}
          aria-current={current === inbox.id ? "page" : undefined}
          onClick={() => onSelect(inbox.view)}
          className={RAIL_ROW_CLASS}
        >
          <InboxIcon aria-hidden />
          <span className="truncate">{inbox.label}</span>
          {mark.count ? (
            <span data-nav-mark className={MARK_CLASS}>
              {mark.fresh ? <AccentDot data-nav-inbox-new /> : null}
              <span aria-hidden data-nav-inbox-count>
                {mark.count}
              </span>
            </span>
          ) : null}
          {mark.spoken ? <span className="sr-only">{mark.spoken}</span> : null}
        </button>
      </li>
      <li>
        <button
          type="button"
          data-nav-item={autopilot.id}
          // The run list, or a run open on it: the page is Autopilot either way. When the run is one
          // of the lines below, that line is the place and fills; this row only keeps its tone.
          aria-current={view === autopilot.view ? "page" : undefined}
          data-child-current={runIsCurrent ? "" : undefined}
          onClick={() => onSelect(autopilot.view)}
          className={RAIL_ROW_CLASS}
        >
          <AutopilotIcon aria-hidden />
          <span className="truncate">{autopilot.label}</span>
          {liveText ? (
            <span data-nav-autopilot-live data-nav-mark className={MARK_CLASS}>
              {liveTone ? <RunDot tone={liveTone} /> : null}
              {liveText}
            </span>
          ) : null}
        </button>
        {shown.length > 0 ? (
          <ul role="list" aria-label="Live runs" className={SPINE_CLASS}>
            {shown.map((item) => {
              if (item.kind === "group") {
                const target = groupRunTarget(item.group.groupKey);
                const working = item.group.state === "active";
                const aside = working ? groupAtWork(item.group) : "Paused";
                const title = item.group.milestone.title ?? item.group.milestone.identifier ?? "Milestone";
                return (
                  <li key={item.key}>
                    <a
                      href={hrefFor(target)}
                      data-nav-run={target}
                      data-nav-run-group={item.group.groupKey}
                      aria-current={current === `run:${target}` ? "true" : undefined}
                      aria-label={`${title}, ${aside}`}
                      title={`${title} · ${item.group.scopeSummary}`}
                      onClick={(event) => openRunOnPlainClick(event, () => onOpenRun(target))}
                      className={cn(SUBROW_CLASS, "text-label")}
                    >
                      <LeadSlot mark>
                        <RunDot tone={working ? "ok" : "tight"} />
                      </LeadSlot>
                      <span className="min-w-0 flex-1 truncate">{title}</span>
                      <span data-nav-mark className="max-w-[45%] shrink-0 truncate text-caption text-text-tertiary">{aside}</span>
                    </a>
                  </li>
                );
              }
              const { key, workers } = item;
              const first = workers[0];
              const grouped = workers.length > 1;
              const links = workers.map((entry) => {
                const id = entry.run.id;
                const state = liveStateText(entry);
                return (
                  <li key={`${entry.workspace}/${id}`}>
                    <a
                      href={hrefFor(id)}
                      data-nav-run={id}
                      aria-current={current === `run:${id}` ? "true" : undefined}
                      aria-label={grouped ? `${entry.run.actor}, ${runSubRowLabel(entry, showWorkspace)}` : runSubRowLabel(entry, showWorkspace)}
                      title={bannerLine(entry)}
                      onClick={(event) => openRunOnPlainClick(event, () => onOpenRun(id))}
                      className={cn(SUBROW_CLASS, "text-label")}
                    >
                      <LeadSlot mark>
                        <RunDot tone={state.tone} />
                      </LeadSlot>
                      <span className="min-w-0 flex-1 truncate">{grouped ? entry.run.actor : entry.title}</span>
                      <span data-nav-mark className="max-w-[45%] shrink-0 truncate text-caption text-text-tertiary">{runSubRowAside(entry)}</span>
                    </a>
                  </li>
                );
              });
              // Keep the focused link mounted as workers join or leave the scope.
              return (
                <li key={key} role={grouped ? undefined : "none"}>
                  {grouped ? (
                    <span className="block truncate px-2 pt-1.5 pb-1 text-label font-medium" title={first.title}>{first.title}</span>
                  ) : null}
                  <ul role={grouped ? "list" : "none"} aria-label={grouped ? first.title : undefined} className={grouped ? SPINE_CLASS : "m-0 list-none p-0"}>
                    {links}
                  </ul>
                </li>
              );
            })}
            {more > 0 ? (
              <li>
                <button type="button" data-nav-run-more onClick={() => onOpenRun(null)} className={cn(SUBROW_CLASS, "text-label")}>
                  <LeadSlot />
                  <span className="truncate">{more} more</span>
                </button>
              </li>
            ) : null}
          </ul>
        ) : null}
      </li>
      <li>
        <button
          type="button"
          data-nav-item={queue.id}
          aria-current={view === queue.view ? "page" : undefined}
          onClick={() => onSelect(queue.view)}
          className={RAIL_ROW_CLASS}
        >
          <QueueIcon aria-hidden />
          <span className="truncate">{queue.label}</span>
        </button>
      </li>
    </ul>
  );
}

/** The top rows from the page's reads: the Inbox badge, the live runs, and where the page is. */
function TopRows({ badge, live, groups }: { badge: InboxBadge; live: readonly RunEntry[]; groups: readonly MilestoneRunGroup[] }) {
  const session = useSessionNav();
  const railView = useRailView();
  return (
    <RailTopRows
      view={railView}
      run={session.run}
      badge={badge}
      live={live}
      groups={groups}
      showWorkspace={isAllWorkspaces(session)}
      hrefFor={(runId) => runHref(window.location.href, runId)}
      onSelect={(view) => navigateTo(session, view)}
      onOpenRun={session.openRun}
    />
  );
}

/** Integrations, with a dot when a connection needs attention. */
export function IntegrationsRailRow({ connections, onClick }: { connections: ReadonlyArray<Pick<ConnectionView, "health">>; onClick: () => void }) {
  return (
    <button type="button" title="Configure integrations" data-nav-integrations className={RAIL_ROW_CLASS} onClick={onClick}>
      <Plug aria-hidden />
      Integrations
      {needsAttention(connections) ? <AttentionMark /> : null}
    </button>
  );
}

/** The theme switch beside Settings: a 32px icon button (44px under a finger); 36px on the narrow rail. */
function ThemeButton({ narrow = false }: { narrow?: boolean }) {
  // A pure control over the page's theme (lib/theme.ts): it reads the one state and records a pick.
  const [dark, choose] = useTheme();
  const label = dark ? "Switch to light mode" : "Switch to dark mode";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          role="switch"
          aria-checked={dark}
          aria-label="Dark mode"
          data-nav-theme=""
          onClick={() => choose(!dark)}
          className={cn(
            "relative flex shrink-0 items-center justify-center rounded-lg text-text-tertiary transition-colors hover:bg-surface-hover hover:text-foreground focus-ring-inset",
            "pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:content-['']",
            narrow ? "pointer-coarse:before:-inset-1" : "pointer-coarse:before:-inset-1.5",
            narrow ? "size-9 [&_svg]:size-[18px]" : "size-8 [&_svg]:size-4",
          )}
        >
          {dark ? <Sun aria-hidden /> : <Moon aria-hidden />}
        </button>
      </TooltipTrigger>
      <TooltipContent side={narrow ? "right" : "bottom"}>{label}</TooltipContent>
    </Tooltip>
  );
}

// ---------------------------------------------------------------- the narrow rail

/** The badge a narrow icon wears at its top right: a count, "99+" past 99, in the accent only when some is new. */
function CountBadge({ text, fresh = false, ...rest }: { text: string; fresh?: boolean } & Record<`data-${string}`, string | boolean>) {
  return (
    <span aria-hidden data-nav-mark className={cn("absolute -top-2 left-2", countBadgeClass(fresh, "sidebar"))} {...rest}>
      {text}
    </span>
  );
}

/**
 * One narrow-rail control: an icon button named for its row and, when it has one, the mark in
 * words (`hint`: "Inbox, 23 waiting, 4 new"), with a tooltip on the right that says the same.
 */
function IconRow({
  icon: Icon,
  label,
  hint,
  current,
  corner,
  onClick,
  ...rest
}: {
  icon: LucideIcon;
  label: string;
  hint?: string | null;
  current?: boolean;
  corner?: ReactNode;
  onClick: () => void;
} & Record<`data-${string}`, string | boolean>) {
  return (
    <li>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={hint ? `${label}, ${hint}` : label}
            aria-current={current ? "page" : undefined}
            onClick={onClick}
            className={ICON_BUTTON_CLASS}
            {...rest}
          >
            <span className="relative flex">
              <Icon aria-hidden />
              {corner}
            </span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">{hint ? `${label} · ${hint}` : label}</TooltipContent>
      </Tooltip>
    </li>
  );
}

function NarrowRail({ reads }: { reads: RailReads }) {
  const session = useSessionNav();
  const railView = useRailView();
  const scope = useZoneScope();
  const features = useStartedFeatures();
  const [inbox, autopilot, queue] = navGroup("top").items as [NavItem, NavItem, NavItem];
  const badgeText = tabBadgeText(reads.badge.waiting);
  const liveText = autopilotLiveText(liveRunItems(reads.live, reads.groups).length);
  const liveTone = liveDotTone(reads.live);
  const pending = pendingWords(reads.pending);
  const pendingText = tabBadgeText(reads.pending);
  const attention = needsAttention(reads.connections);
  const workspaces = useWorkspaceAttention();
  const flows = useFlowsAttention();
  // What waits behind an icon, in words and as a dot on its corner: "Workspaces · 2 need attention",
  // "Flows · 1 needs you", and in words alone "Features · 3 in progress" (unified workflow).
  const markOf = (entry: NavItem): { hint?: string | null; corner?: ReactNode } => {
    if (entry.view === "workspaces") return { hint: workspaces.words, corner: workspaces.count > 0 ? <CornerDot color="var(--status-task-todo)" data-workspaces-attention={String(workspaces.count)} /> : undefined };
    if (entry.view === "flows") return { hint: flows.words, corner: flows.count > 0 ? <CornerDot color="var(--status-task-in_review)" data-flows-waiting={String(flows.count)} /> : undefined };
    return { hint: entry.subItems === "features" ? featuresInProgressWords(features.features.length + features.more) : undefined };
  };
  const viewRow = (entry: NavItem) => (
    <IconRow
      key={entry.id}
      icon={entry.icon}
      label={entry.label}
      {...markOf(entry)}
      current={navOwnerOf(railView, scope.unified) === entry.view}
      onClick={() => navigateTo(session, entry.view)}
      data-nav-item={entry.id}
    />
  );
  return (
    <>
      <div className="mt-gutter flex h-topbar shrink-0 items-center justify-center">
        <WorkspaceSwitcher variant="head" compact />
      </div>

      <div className="staple-momentum flex min-h-0 flex-1 flex-col items-center overflow-y-auto pt-2 pb-3 short:min-h-fit short:shrink-0 short:overflow-visible">
        <ul role="list" data-nav-group="top" aria-label="Inbox, Autopilot and Queue" className="flex flex-col items-center gap-1 pointer-coarse:gap-2">
          <IconRow
            icon={inbox.icon}
            label={inbox.label}
            hint={inboxMarkWords(reads.badge)}
            current={railView === inbox.view}
            corner={badgeText ? <CountBadge text={badgeText} fresh={reads.badge.unseen > 0} data-nav-inbox-count /> : null}
            onClick={() => navigateTo(session, inbox.view)}
            data-nav-item={inbox.id}
          />
          <IconRow
            icon={autopilot.icon}
            label={autopilot.label}
            hint={liveText}
            current={railView === autopilot.view}
            corner={liveTone ? <CornerDot color={`var(--plain-${liveTone}-fg)`} data-nav-autopilot-live={liveTone} /> : null}
            onClick={() => navigateTo(session, autopilot.view)}
            data-nav-item={autopilot.id}
          />
          {viewRow(queue)}
        </ul>
        <ul role="list" data-nav-group="views" aria-label="Records" className="mt-3 flex flex-col items-center gap-1 pointer-coarse:gap-2">
          {zoneItems("views", scope).map(viewRow)}
        </ul>
      </div>
      <ConnectionStatus connection={reads.connection} narrow />

      <div className="flex shrink-0 justify-center border-t border-sidebar-border/70 py-2">
        <ul role="list" data-nav-group="machine" aria-label="This computer" className="flex flex-col items-center gap-1 pointer-coarse:gap-2">
          <UpdateRailRow narrow />
          <WrappedRailRow narrow />
          {zoneItems("machine", scope).map(viewRow)}
          <IconRow
            icon={Plug}
            label="Integrations"
            hint={attention ? "needs attention" : null}
            corner={attention ? <CornerDot color="var(--status-task-todo)" data-integrations-attention /> : null}
            onClick={() => openSettings({ section: "integrations" })}
            data-nav-integrations
          />
          {zoneItems("foot", scope).map(viewRow)}
          <IconRow
            icon={Settings}
            label="Settings"
            hint={pending}
            corner={pendingText ? <CountBadge text={pendingText} data-settings-badge={String(reads.pending)} /> : null}
            onClick={() => openSettings()}
            data-nav-settings
          />
          <li>
            <ThemeButton narrow />
          </li>
        </ul>
        <UpdateAnnouncer />
      </div>
    </>
  );
}
