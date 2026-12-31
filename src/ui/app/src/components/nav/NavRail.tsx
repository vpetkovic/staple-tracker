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
 *   WORK     what a person works in: Inbox (how much waits on them, a dot when some is new),
 *            Tasks (with the scope's projects under it, and a `+` for a new one), Plan,
 *            Milestones and Graph. With the unified workflow on the same rows in the same places:
 *            Plan is Features, with the features moving under it, and Graph is in Tasks.
 *   AGENTS   12px below: Autopilot (how much is live and, on a second line, what it is doing; the
 *            live runs open under it on demand), Queue (how much is ready, and the next pick on a
 *            second line) and Flows (how many tickets wait on a person). The Inbox count and the
 *            runs follow the scope, as those pages do: the chosen workspace's, or every one's on
 *            All workspaces.
 *   FOOT     above a hairline, at the bottom: what reads the same whichever workspace is
 *            chosen. An update of this computer's Staple, only while there is one
 *            (`components/update/UpdateRailRow.tsx`): the foot hangs from the bottom, so nothing
 *            under it moves. Then one row of icons: Workspaces (this computer's list, with an amber
 *            mark when one needs attention; a page for every workspace only), Usage, Integrations,
 *            Analytics, Settings and the theme. Under a finger they are tiles with their names.
 *
 * The zones are `navGroups()` (nav-model.ts) and are set apart by space, with no labels and
 * nothing to fold: with eleven rows there is nothing to put away. What a row holds opens and closes
 * under it. The global verbs (find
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
 * The live runs, the projects and the features share one shape: 28px rows on a hairline spine that drops
 * from the parent's icon, a 14px leading slot (the run's state dot, a folder), the name, then
 * what sits on the right. Each list is at most five lines, the rest in a menu beside the rail, and
 * opens and closes from the chevron on its row (`RailList.tsx`). Marks share one register (`MARK_CLASS`): a count is a tertiary
 * number, "new" is a 6px accent dot before it, live is the run's state dot before "n live".
 * Row actions (the `+`, a project's gear) appear on hover and focus, are always in the tab
 * order, and are always visible on a touch screen. Every control has the one focus ring,
 * drawn inside (`focus-ring-inset`) so the rail's edge never clips it.
 */
import { Cog, FolderKanban, Moon, Plus, Plug, Settings, Sun } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useInboxBadge, type InboxBadge } from "@/lib/attention";
import { NO_QUEUE_STATUS, autopilotHint, autopilotStatus, queueHint, scopeTone, type AutopilotStatus, type LiveScope, type QueueStatus } from "@/lib/nav-status";
import { useQueueStatus } from "@/lib/queue-status";
import { usePendingJoinRequests } from "@/lib/pending-requests";
import { useRuns } from "@/lib/runs";
import { useFlowsAttention } from "@/lib/flows-waiting";
import type { Connection } from "@/lib/useStaple";
import { isAllWorkspaces, navigateTo, useSessionNav, type ViewName } from "@/lib/session";
import { preloadView } from "@/lib/lazy";
import { useLabs } from "@/lib/labs";
import { openFeaturesLens } from "@/lib/features-lens";
import { NO_RAIL_FEATURES, featuresMovingWords, useStartedFeatures, type RailFeature, type RailFeatures } from "@/lib/started-features";
import { navOwnerOf } from "@/lib/unified-views";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { useTheme } from "@/lib/theme";
import { useMediaQuery } from "@/lib/use-media";
import { runHref } from "@/lib/session-url";
import { openProjectDialog, openSettings } from "@/lib/shell-events";
import type { ProjectRow } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { ConnectionView } from "@/integrations/connection-status";
import { needsAttention } from "@/settings/integrations/integrations-model";
import { navGroup, projectCaption, type NavGroup, type NavItem } from "./nav-model";
import {
  AccentDot,
  AutopilotLiveMark,
  ConnectionDot,
  CornerDot,
  FlowsWaitingMark,
  FORCED_CURRENT_CLASS,
  STALE_MARKS_CLASS,
  railFocusSelector,
  countBadgeClass,
  MARK_CLASS,
  QueueReadyMark,
  pendingWords,
  RunDot,
  useConnections,
  useScopeProjects,
  useWorkspaceAttention,
  type ScopeProjects,
} from "./nav-shared";
import { LeadSlot, RailListRow, SUBROW_CLASS } from "./RailList";
import { AUTOPILOT_OPEN_KEY, FEATURES_CLOSED_KEY, PROJECTS_CLOSED_KEY, loadRailFlag, saveRailFlag } from "./rail-lists";
import type { RailMode } from "./rail-mode";
import { inboxMarkWords, inboxRowMark, liveScopeWords, openRunOnPlainClick, scopeIsPlace, tabBadgeText } from "./top-nav-model";
import { NAV_TILES_CLASS, NavTile } from "./NavTile";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { useLiveScopes, useReconnecting } from "./phone-nav-model";
import { UpdateAnnouncer, UpdateRailRow } from "@/components/update/UpdateRailRow";
import { WrappedRailRow } from "@/components/wrapped/WrappedCue";
import { isRecordPageOf, openRecordPage, recordPageView, useRecordPage } from "@/lib/record-page";

/**
 * One full-rail row: 28px, 13px, 8px corners, a 16px icon. The ACTIVE row is filled, medium
 * weight, foreground icon; a parent whose child is the place keeps the weight and the tone
 * but not the fill (`data-child-current`).
 */
export const RAIL_ROW_CLASS = cn(
  "flex h-7 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 text-left text-body font-normal focus-ring-inset pointer-coarse:h-11",
  "text-sidebar-foreground/85 transition-colors duration-(--motion-duration-fast) hover:bg-surface-hover hover:text-foreground",
  "aria-[current]:font-medium aria-[current]:text-foreground [&[aria-current]:not([data-child-current])]:bg-surface-selected",
  "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-text-tertiary hover:[&_svg]:text-foreground aria-[current]:[&_svg]:text-foreground",
  FORCED_CURRENT_CLASS,
);

/**
 * A full-rail row that says its state on a second line: 44px, 52px under a finger. The icon and
 * the first line stand where a plain row has them.
 */
const STATUS_ROW_CLASS = "h-11 items-start pt-1 pointer-coarse:h-13 pointer-coarse:pt-2 [&>svg]:mt-0.5";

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

/** A mark that gives way to the action in its spot, on hover and focus; a touch screen shows both. */
const GIVES_WAY_CLASS = "transition-opacity group-hover/row:opacity-0 group-focus-within/row:opacity-0 [@media(hover:none)]:opacity-100";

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

/** One icon of the full rail's foot, under a mouse: 32px high, as wide as its share of the row. */
const FOOT_BUTTON_CLASS = cn(
  "relative flex h-8 w-full items-center justify-center rounded-lg focus-ring-inset",
  "text-text-tertiary transition-colors duration-(--motion-duration-fast) hover:bg-surface-hover hover:text-foreground",
  "aria-[current]:bg-surface-selected aria-[current]:text-foreground",
  "[&_svg]:size-4 [&_svg]:shrink-0",
  FORCED_CURRENT_CLASS,
);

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
  /** What agents work, one entry each however many are on it. */
  scopes: readonly LiveScope[];
  autopilot: AutopilotStatus;
  queue: QueueStatus;
  pending: number;
  connections: ReadonlyArray<Pick<ConnectionView, "health">>;
  projects: ScopeProjects;
}

function useRailReads(): RailReads {
  const scopes = useLiveScopes();
  return {
    connection: useReconnecting() ? "reconnecting" : "live",
    badge: useInboxBadge(),
    scopes,
    autopilot: autopilotStatus(scopes),
    queue: useQueueStatus(),
    pending: usePendingJoinRequests(),
    connections: useConnections(),
    projects: useScopeProjects(),
  };
}

/** What decides which of a zone's rows are shown: the Labs experiments and the scope (`hidden`, `lib/labs.ts`), and the unified workflow. */
interface ZoneScope {
  hidden: ReadonlySet<ViewName>;
  unified: boolean;
}

/** The rail's rows of a zone. */
function zoneItems(id: NavGroup["id"], scope: ZoneScope): readonly NavItem[] {
  return navGroup(id, scope.unified).items.filter((entry) => !scope.hidden.has(entry.view));
}

/** The zone scope from the page's session, once per rail. */
function useZoneScope(): ZoneScope {
  return { hidden: useLabs().hiddenViews, unified: useUnifiedWorkflow() };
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
    // A control only: a single workspace's head is words and cannot take the focus.
    const target = (selector && nav.current?.querySelector<HTMLElement>(`:is(button, a)${selector}`)) || document.querySelector<HTMLElement>("[data-nav-toggle]");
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
  // Until each first answer the rail is without that list's rows, or Queue's second line, which push down what is under them.
  const waiting = [useRuns().loading, projects.loading, useStartedFeatures() === NO_RAIL_FEATURES, reads.queue === NO_QUEUE_STATUS];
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
  // The features with work moving, read once by App while the unified workflow is on (lib/started-features.ts).
  const features = useStartedFeatures();
  // Each row is drawn by its view, wherever the order puts it.
  const rows = (id: NavGroup["id"]) =>
    zoneItems(id, scope).map((entry) =>
      entry.view === "autopilot" ? (
        <AutopilotRow key={entry.id} entry={entry} status={reads.autopilot} scopes={reads.scopes} />
      ) : entry.view === "queue" ? (
        <QueueRow key={entry.id} entry={entry} status={reads.queue} />
      ) : entry.subItems === "projects" ? (
        <TasksRow key={entry.id} entry={entry} projects={reads.projects} />
      ) : entry.subItems === "features" ? (
        <FeaturesRow key={entry.id} entry={entry} features={features} />
      ) : (
        <NavItemRow key={entry.id} entry={entry} badge={reads.badge} />
      ),
    );
  return (
    <>
      {/* The head is level with the top bar: the content card starts one gutter down, so this row does too. */}
      <div className="mt-gutter flex h-topbar shrink-0 items-center px-3">
        <WorkspaceSwitcher variant="head" />
      </div>

      <div className="staple-momentum flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pt-2 pb-3 short:min-h-fit short:shrink-0 short:overflow-visible">
        <ul role="list" data-nav-group="work" aria-label={navGroup("work").label} className="flex flex-col gap-px">
          {rows("work")}
        </ul>
        <ul role="list" data-nav-group="agents" aria-label={navGroup("agents").label} className="mt-3 flex flex-col gap-px">
          {rows("agents")}
        </ul>
      </div>
      <ConnectionStatus connection={reads.connection} narrow={false} />

      {/* ── the foot: this computer ── */}
      <div className="shrink-0 border-t border-sidebar-border/70 px-3 py-2">
        <ul role="list" data-nav-raised className="mb-1.5 flex flex-col gap-px empty:hidden">
          <UpdateRailRow />
          <WrappedRailRow />
        </ul>
        <RailFoot reads={reads} scope={scope} />
        <UpdateAnnouncer />
      </div>
    </>
  );
}

/** Whether a list of the rail is open, as this browser left it: `key` is set while it is not as it starts. */
function useRailListOpen(key: string, startsOpen: boolean): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => loadRailFlag(key) !== startsOpen);
  return [
    open,
    (next) => {
      setOpen(next);
      saveRailFlag(key, next !== startsOpen);
    },
  ];
}

/**
 * Tasks, with the scope's projects under it. A project is the place when Tasks is on screen filtered
 * to exactly it (the state a click on it produces) and says so with `aria-current="true"`: the page
 * is Tasks, this is a place within it. Its count is its open issues and gives way to the gear on
 * hover and focus; behind "more" a project has no gear, and the menu ends in the projects' settings.
 * With no projects there is no list: the `+` is the affordance.
 */
function TasksRow({ entry, projects }: { entry: NavItem; projects: ScopeProjects }) {
  const session = useSessionNav();
  const active = useRailView() === entry.view;
  const [open, setOpen] = useRailListOpen(PROJECTS_CLOSED_KEY, true);
  const count = projects.rows.length;
  const folder = <FolderKanban aria-hidden className="size-3.5" />;
  const openOf = (row: ProjectRow) => projects.openCounts.get(row.project.id) ?? 0;
  const captionOf = (row: ProjectRow) => projectCaption(row.workspace, projects.workspaces);
  const titleOf = (row: ProjectRow) => (captionOf(row) ? `${row.project.name} · ${row.workspace}` : row.project.name);
  /** The name keeps priority: a caption takes at most 40% and truncates (the title has both). */
  const words = (row: ProjectRow) => (
    <>
      <span className="min-w-0 flex-1 truncate">{row.project.name}</span>
      {captionOf(row) ? <span className="max-w-[40%] min-w-0 truncate text-caption text-text-tertiary">{captionOf(row)}</span> : null}
    </>
  );
  return (
    <RailListRow
      id={entry.id}
      name="Projects"
      items={projects.rows}
      keyOf={(row) => `${row.workspace}/${row.project.id}`}
      open={open}
      onOpenChange={setOpen}
      isCurrent={(row) => projects.activeId === row.project.id}
      currentWords="with the page that is open"
      row={({ open: listed, childCurrent, className, onKeyDown }) => {
        const mark = count === 0 || listed ? null : `${count} ${count === 1 ? "project" : "projects"}`;
        return (
          <StatusRow
            entry={entry}
            mark={mark && <HeldMark text={mark} givesWay />}
            line={null}
            spoken={[entry.label, mark].filter(Boolean).join(", ")}
            current={active}
            childCurrent={childCurrent}
            onOpen={() => navigateTo(session, entry.view)}
            onKeyDown={onKeyDown}
            className={className}
          />
        );
      }}
      actions={
        entry.action ? (
          <button
            type="button"
            aria-label={entry.action.label}
            title={entry.action.label}
            data-nav-action={entry.action.id}
            onClick={() => openProjectDialog({ mode: "create", workspace: session.ws || undefined })}
            // Beside the chevron while there is one.
            className={cn(ROW_ACTION_CLASS, count > 0 && "right-7.5 pointer-coarse:right-11")}
          >
            <Plus className="size-3.5" aria-hidden />
          </button>
        ) : null
      }
      line={(row, current) => (
        <div className="group/row relative">
          <button
            type="button"
            data-nav-project={row.project.id}
            aria-current={current ? "true" : undefined}
            title={titleOf(row)}
            onClick={() => session.focusProject(row.project.id)}
            // The count sits in the marks' column and gives way to the gear in the same spot; on a
            // touch screen both are always there, so the row leaves the gear its own room.
            className={cn(SUBROW_CLASS, "text-body [@media(hover:none)]:pr-12")}
          >
            <LeadSlot>{folder}</LeadSlot>
            {words(row)}
            <span data-nav-project-count data-nav-mark aria-label={`${openOf(row)} open`} className={cn(MARK_CLASS, "ml-0", GIVES_WAY_CLASS)}>
              {openOf(row)}
            </span>
          </button>
          <button
            type="button"
            aria-label={`Project settings: ${row.project.name}`}
            title="Project settings"
            data-nav-project-settings={row.project.id}
            onClick={() => openProjectDialog({ mode: "edit", row })}
            className={ROW_ACTION_CLASS}
          >
            <Cog className="size-3.5" aria-hidden />
          </button>
        </div>
      )}
      menuItem={(row, current) => (
        <button type="button" data-nav-project={row.project.id} aria-current={current ? "true" : undefined} title={titleOf(row)} onClick={() => session.focusProject(row.project.id)}>
          <LeadSlot>{folder}</LeadSlot>
          {words(row)}
          <span data-nav-mark aria-label={`${openOf(row)} open`} className={cn(MARK_CLASS, "ml-0")}>
            {openOf(row)}
          </span>
        </button>
      )}
      menuEnd={() => (
        <button type="button" data-nav-projects-settings onClick={() => openSettings({ section: "projects" })}>
          <Settings aria-hidden />
          <span className="min-w-0 flex-1 truncate">Projects in Settings</span>
        </button>
      )}
    />
  );
}

/** What a closed list holds, in the marks' place: "7 projects", "7 moving". `givesWay`: to the row's action, as a project's count does to its gear. */
function HeldMark({ text, givesWay = false }: { text: string; givesWay?: boolean }) {
  return (
    <span data-nav-held data-nav-mark className={cn(MARK_CLASS, givesWay && GIVES_WAY_CLASS)}>
      {text}
    </span>
  );
}

function NavItemRow({ entry, badge }: { entry: NavItem; badge: InboxBadge }) {
  const session = useSessionNav();
  const unified = useUnifiedWorkflow();
  const Icon = entry.icon;
  // The Graph lens of Tasks is Tasks while the unified workflow is on (lib/unified-views.ts).
  const active = entry.view === navOwnerOf(useRailView(), unified);
  const warm = () => preloadView(entry.view);
  return (
    <li>
      <button type="button" data-nav-item={entry.id} aria-current={active ? "page" : undefined} onClick={() => navigateTo(session, entry.view)} onPointerEnter={warm} onFocus={warm} className={RAIL_ROW_CLASS}>
        <Icon aria-hidden />
        <span className="truncate">{entry.label}</span>
        {entry.view === "attention" ? <InboxRowMark badge={badge} /> : null}
        {entry.view === "flows" ? <FlowsWaitingMark /> : null}
      </button>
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
 * Features, with the features whose work is moving under it (`lib/started-features.ts`), most recent
 * activity first: the in-progress dot (the workspace's tile on All workspaces), the whole title, cut
 * with an ellipsis where the line ends, and the percent done as its mark. A line opens the feature,
 * and is the place while that feature's page is open.
 */
function FeaturesRow({ entry, features }: { entry: NavItem; features: RailFeatures }) {
  const session = useSessionNav();
  const page = useRecordPage();
  const all = isAllWorkspaces(session);
  const active = useRailView() === entry.view;
  const [open, setOpen] = useRailListOpen(FEATURES_CLOSED_KEY, true);
  const Icon = entry.icon;
  const feature = (item: RailFeature, current: boolean, className?: string) => (
    <button
      type="button"
      data-nav-feature={item.ref}
      aria-current={current ? "true" : undefined}
      title={all ? `${item.title} · ${item.workspace}` : item.title}
      aria-label={[item.title, `${item.percent}% done`, all ? item.workspace : null].filter(Boolean).join(", ")}
      onClick={() => openRecordPage(session, item.workspace, item.ref, { crumb: { noun: "Features", title: item.title } })}
      className={className}
    >
      <LeadSlot mark={!all}>
        {all ? (
          <SubRowTile workspace={session.workspaces.find((each) => each.slug === item.workspace) ?? { slug: item.workspace, prefix: "" }} />
        ) : (
          <span aria-hidden className="size-1.5 rounded-full forced-color-adjust-none" style={{ backgroundColor: "var(--status-task-in_progress)" }} />
        )}
      </LeadSlot>
      <span className="min-w-0 flex-1 truncate">{item.title}</span>
      <span aria-hidden data-nav-mark data-nav-feature-percent className={cn(MARK_CLASS, "ml-0")}>
        {item.percent}%
      </span>
    </button>
  );
  return (
    <RailListRow
      id={entry.id}
      name="Features in progress"
      items={features.features}
      beyond={features.more}
      keyOf={(item) => `${item.workspace}/${item.ref}`}
      open={open}
      onOpenChange={setOpen}
      isCurrent={(item) => isRecordPageOf(page, item.workspace, item.ref)}
      currentWords="with the page that is open"
      row={({ open: listed, childCurrent, className, onKeyDown }) => {
        const mark = listed ? null : featuresMovingWords(features);
        return (
          <StatusRow
            entry={entry}
            mark={mark && <HeldMark text={mark} />}
            line={null}
            spoken={[entry.label, mark].filter(Boolean).join(", ")}
            current={active}
            childCurrent={childCurrent}
            onOpen={() => navigateTo(session, entry.view)}
            onKeyDown={onKeyDown}
            className={className}
          />
        );
      }}
      line={(item, current) => feature(item, current, cn(SUBROW_CLASS, "text-label"))}
      menuItem={(item, current) => feature(item, current)}
      menuEnd={() => (
        <button type="button" data-nav-all-features onClick={() => openFeaturesLens(session, "horizons")}>
          <Icon aria-hidden />
          <span className="min-w-0 flex-1 truncate">All features</span>
        </button>
      )}
    />
  );
}

/** The Inbox row's mark: how much waits on a person in the scope, with a dot when some of it is new to this browser. */
export function InboxRowMark({ badge }: { badge: InboxBadge }) {
  const mark = inboxRowMark(badge);
  if (mark.count === null) return null;
  return (
    <>
      <span data-nav-mark className={MARK_CLASS}>
        {mark.fresh ? <AccentDot data-nav-inbox-new /> : null}
        <span aria-hidden data-nav-inbox-count>
          {mark.count}
        </span>
      </span>
      <span className="sr-only">{mark.spoken}</span>
    </>
  );
}

/**
 * A row that says what it knows: the name and its mark and, while there is something to say, one
 * line under them. With `href` it is a real link (open in a new tab); a plain click is `onOpen`'s.
 */
function StatusRow({
  entry: { id, view, label, icon: Icon },
  mark,
  line,
  spoken,
  title,
  current,
  childCurrent = false,
  href,
  onOpen,
  onKeyDown,
  className,
}: {
  entry: NavItem;
  mark: ReactNode;
  /** The second line; null: a plain row. */
  line: string | null;
  /** The row's name for a screen reader, with what it knows: "Autopilot, 4 live. 1 waiting, 3 working". */
  spoken: string;
  title?: string;
  current: boolean;
  childCurrent?: boolean;
  href?: string;
  onOpen: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  className?: string;
}) {
  const warm = () => preloadView(view);
  const shared = {
    "data-nav-item": id,
    "aria-current": current ? ("page" as const) : undefined,
    "data-child-current": childCurrent ? "" : undefined,
    "aria-label": spoken,
    title,
    onPointerEnter: warm,
    onFocus: warm,
    onKeyDown,
    className: cn(RAIL_ROW_CLASS, line !== null && STATUS_ROW_CLASS, className),
  };
  const content = (
    <>
      <Icon aria-hidden />
      {line === null ? (
        <>
          <span className="truncate">{label}</span>
          {mark}
        </>
      ) : (
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex h-5 min-w-0 items-center gap-2">
            <span className="truncate">{label}</span>
            {mark}
          </span>
          <span data-nav-status data-nav-mark className="truncate text-caption font-normal text-text-tertiary">
            {line}
          </span>
        </span>
      )}
    </>
  );
  return href === undefined ? (
    <button type="button" onClick={onOpen} {...shared}>
      {content}
    </button>
  ) : (
    <a href={href} onClick={(event) => openRunOnPlainClick(event, onOpen)} {...shared}>
      {content}
    </a>
  );
}

/** The Queue row: how much is ready and, on a page for one workspace, what an agent asking now is handed. */
function QueueRow({ entry, status }: { entry: NavItem; status: QueueStatus }) {
  const session = useSessionNav();
  const { mark, next } = status;
  const name = [entry.label, mark].filter(Boolean).join(", ");
  return (
    <li>
      <StatusRow
        entry={entry}
        mark={<QueueReadyMark status={status} />}
        line={next && `${next.lead} · ${next.title}`}
        spoken={next ? `${name}. ${next.lead}: ${next.ref}, ${next.title}` : name}
        title={next ? `Next pick · ${next.ref} · ${next.why}` : undefined}
        current={useRailView() === entry.view}
        onOpen={() => navigateTo(session, entry.view)}
      />
    </li>
  );
}

/**
 * The Autopilot row and the live runs under it, one line per scope agents work (`liveScopes`).
 * Presentational: everything it shows arrives as props, so a test renders it to markup.
 *
 *   nothing live   a plain row
 *   one scope      its state on a second line, and no list: the row is that run, and opens it. With
 *                  several agents on it the row opens the page, which lists them
 *   more           closed, the second line sums them up; open, the lines under the row say it
 */
export function RailAutopilotRow({
  entry,
  status,
  view,
  run,
  scopes,
  open,
  onOpenChange,
  showWorkspace,
  hrefFor,
  onSelect,
  onOpenRun,
}: {
  entry: NavItem;
  status: AutopilotStatus;
  view: ViewName;
  run: string | null;
  scopes: readonly LiveScope[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  showWorkspace: boolean;
  /** The address of a run, or of the page without one. */
  hrefFor: (target: string | null) => string;
  onSelect: (view: ViewName) => void;
  onOpenRun: (target: string | null) => void;
}) {
  const { soleRun, countText } = status;
  const isPlace = (scope: LiveScope) => scopeIsPlace(scope, view, run);
  /** One scope, on a line of the list and in its menu: a link to its run, with `aside` in that place's register. */
  const link = (scope: LiveScope, current: boolean, asideClass: string, className?: string) => {
    const name = liveScopeWords(scope, showWorkspace);
    return (
      <a
        href={hrefFor(scope.target)}
        data-nav-scope={scope.key}
        data-nav-run={scope.target ?? undefined}
        aria-current={current ? "true" : undefined}
        aria-label={name.join(", ")}
        title={name.join(" · ")}
        onClick={(event: MouseEvent) => openRunOnPlainClick(event, () => onOpenRun(scope.target))}
        className={className}
      >
        <LeadSlot mark>
          <RunDot tone={scopeTone(scope.state)} />
        </LeadSlot>
        <span className="min-w-0 flex-1 truncate">{scope.title}</span>
        <span data-nav-mark className={cn("max-w-[45%] shrink-0 truncate text-text-tertiary", asideClass)}>
          {scope.aside}
        </span>
      </a>
    );
  };
  const Icon = entry.icon;
  return (
    <RailListRow
      id={entry.id}
      name="Live runs"
      items={scopes.length > 1 ? scopes : []}
      keyOf={(scope) => scope.key}
      open={open}
      onOpenChange={onOpenChange}
      isCurrent={isPlace}
      currentWords="with the run that is open"
      row={({ open: listed, childCurrent, className, onKeyDown }) => {
        const line = listed ? null : status.line;
        const where = showWorkspace && scopes.length === 1 ? scopes[0]!.workspaces.join(", ") : null;
        const name = [entry.label, countText].filter(Boolean).join(", ");
        return (
          <StatusRow
            entry={entry}
            mark={<AutopilotLiveMark status={status} />}
            line={line}
            spoken={line ? `${name}. ${[where, line].filter(Boolean).join(", ")}` : name}
            title={line ? [where, line].filter(Boolean).join(" · ") : undefined}
            // The run list, or a run open on it: the page is Autopilot either way. When the run is one of
            // the lines in view, that line is the place and fills; this row only keeps its tone.
            current={view === entry.view}
            childCurrent={childCurrent}
            href={soleRun === null ? undefined : hrefFor(soleRun)}
            onOpen={() => (soleRun === null ? onSelect(entry.view) : onOpenRun(soleRun))}
            onKeyDown={onKeyDown}
            className={className}
          />
        );
      }}
      line={(scope, current) => link(scope, current, "text-caption", cn(SUBROW_CLASS, "text-label"))}
      menuItem={(scope, current) => link(scope, current, "text-label")}
      menuEnd={() => (
        <a href={hrefFor(null)} data-nav-all-runs onClick={(event) => openRunOnPlainClick(event, () => onOpenRun(null))}>
          <Icon aria-hidden />
          <span className="min-w-0 flex-1 truncate">All runs</span>
          <span data-nav-mark className="text-label text-text-tertiary tabular-nums">
            {countText}
          </span>
        </a>
      )}
    />
  );
}

/** The Autopilot row from the page's reads: what is live, where the page is, and whether this browser left the list open. */
function AutopilotRow({ entry, status, scopes }: { entry: NavItem; status: AutopilotStatus; scopes: readonly LiveScope[] }) {
  const session = useSessionNav();
  const railView = useRailView();
  const [open, setOpen] = useRailListOpen(AUTOPILOT_OPEN_KEY, false);
  return (
    <RailAutopilotRow
      entry={entry}
      status={status}
      view={railView}
      run={session.run}
      scopes={scopes}
      open={open}
      onOpenChange={setOpen}
      showWorkspace={isAllWorkspaces(session)}
      hrefFor={(target) => runHref(window.location.href, target)}
      onSelect={(view) => navigateTo(session, view)}
      onOpenRun={session.openRun}
    />
  );
}

// ---------------------------------------------------------------- the foot: this computer

/** One of this computer's pages, or a way into Settings: what the foot draws, whatever its shape. */
interface FootItem {
  icon: LucideIcon;
  label: string;
  /** The mark in words: "2 need attention". */
  hint?: string | null;
  corner?: ReactNode;
  current?: boolean;
  onClick: () => void;
  onIntent?: () => void;
  hook: Record<`data-${string}`, string | boolean>;
}

/** The foot's items in order. Integrations and Settings open Settings over the page, so they are never the place. */
function useFootItems(reads: RailReads, scope: ZoneScope): readonly FootItem[] {
  const session = useSessionNav();
  const railView = useRailView();
  const workspaces = useWorkspaceAttention();
  const attention = needsAttention(reads.connections);
  const pendingText = tabBadgeText(reads.pending);
  const page = (entry: NavItem): FootItem => ({
    icon: entry.icon,
    label: entry.label,
    current: railView === entry.view,
    onClick: () => navigateTo(session, entry.view),
    onIntent: () => preloadView(entry.view),
    hook: { "data-nav-item": entry.id },
    ...(entry.view === "workspaces" && workspaces.count > 0
      ? { hint: workspaces.words, corner: <CornerDot color="var(--status-task-todo)" data-workspaces-attention={String(workspaces.count)} /> }
      : {}),
  });
  return [
    ...zoneItems("machine", scope).map(page),
    {
      icon: Plug,
      label: "Integrations",
      hint: attention ? "needs attention" : null,
      corner: attention ? <CornerDot color="var(--status-task-todo)" data-integrations-attention /> : null,
      onClick: () => openSettings({ section: "integrations" }),
      hook: { "data-nav-integrations": true },
    },
    // Under Integrations: what reads every workspace on this computer (`FOOT_VIEWS`).
    ...zoneItems("foot", scope).map(page),
    {
      icon: Settings,
      label: "Settings",
      // Join requests this page has heard of. Reading the count asks nobody.
      hint: pendingWords(reads.pending),
      corner: pendingText ? <CountBadge text={pendingText} data-settings-badge={String(reads.pending)} /> : null,
      onClick: () => openSettings(),
      hook: { "data-nav-settings": true },
    },
  ];
}

/**
 * The full rail's foot: this computer's pages in one row of icons, the theme last, each named by its
 * tooltip. A finger has no tooltip, so there they are the phone's tiles, with their names, three to a line.
 */
function RailFoot({ reads, scope }: { reads: RailReads; scope: ZoneScope }) {
  const items = useFootItems(reads, scope);
  const finger = useMediaQuery("(pointer: coarse)", false);
  return (
    <ul role="list" data-nav-group="machine" aria-label="This computer" className={finger ? "grid grid-cols-3" : NAV_TILES_CLASS}>
      {items.map(({ icon, label, hint, corner, current, onClick, onIntent, hook }) =>
        finger ? (
          <li key={label}>
            <NavTile icon={icon} name={label} hint={hint} mark={corner} current={current} onClick={onClick} onIntent={onIntent} {...hook} />
          </li>
        ) : (
          <IconRow key={label} icon={icon} label={label} hint={hint} corner={corner} current={current} onClick={onClick} onIntent={onIntent} foot {...hook} />
        ),
      )}
      <li>
        <ThemeButton shape={finger ? "tile" : "foot"} />
      </li>
    </ul>
  );
}

const THEME_CLASS = { narrow: ICON_BUTTON_CLASS, foot: FOOT_BUTTON_CLASS };

/** The theme switch, in the shape of what it stands among: the narrow rail's icons, the foot's, or a tile that carries its name. */
function ThemeButton({ shape }: { shape: "narrow" | "foot" | "tile" }) {
  // A pure control over the page's theme (lib/theme.ts): it reads the one state and records a pick.
  const [dark, choose] = useTheme();
  const Icon = dark ? Sun : Moon;
  const press = { onClick: () => choose(!dark), "data-nav-theme": "" };
  if (shape === "tile") return <NavTile icon={Icon} name="Dark mode" checked={dark} {...press} />;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" role="switch" aria-checked={dark} aria-label="Dark mode" {...press} className={THEME_CLASS[shape]}>
          <Icon aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent side={shape === "narrow" ? "right" : "top"}>{dark ? "Switch to light mode" : "Switch to dark mode"}</TooltipContent>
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
 * One icon that stands for a row, on the narrow rail or in the full rail's `foot`: named for it and,
 * when it has one, for the mark in words (`hint`: "Inbox, 23 waiting, 4 new"), with a tooltip that
 * says the same, on the right or above.
 */
function IconRow({
  icon: Icon,
  label,
  hint,
  current,
  corner,
  onClick,
  onIntent,
  foot = false,
  ...rest
}: {
  icon: LucideIcon;
  label: string;
  hint?: string | null;
  current?: boolean;
  corner?: ReactNode;
  onClick: () => void;
  onIntent?: () => void;
  foot?: boolean;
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
            onPointerEnter={onIntent}
            onFocus={onIntent}
            className={foot ? FOOT_BUTTON_CLASS : ICON_BUTTON_CLASS}
            {...rest}
          >
            <span className="relative flex">
              <Icon aria-hidden />
              {corner}
            </span>
          </button>
        </TooltipTrigger>
        <TooltipContent side={foot ? "top" : "right"} className="max-w-80 break-words">{hint ? `${label} · ${hint}` : label}</TooltipContent>
      </Tooltip>
    </li>
  );
}

function NarrowRail({ reads }: { reads: RailReads }) {
  const session = useSessionNav();
  const railView = useRailView();
  const scope = useZoneScope();
  const features = useStartedFeatures();
  const badgeText = tabBadgeText(reads.badge.waiting);
  const machine = useFootItems(reads, scope);
  const flows = useFlowsAttention();
  // What waits behind an icon, in words and as a mark on its corner: "Inbox · 23 waiting, 4 new",
  // "Autopilot · 2 live · <what they do>", "Queue · 8 ready · next: APP-12 <title>", "Flows · 1 needs you", and in words
  // alone "Features · 3 moving" (unified workflow).
  const markOf = (entry: NavItem): { hint?: string | null; corner?: ReactNode } => {
    if (entry.view === "attention") return { hint: inboxMarkWords(reads.badge), corner: badgeText ? <CountBadge text={badgeText} fresh={reads.badge.unseen > 0} data-nav-inbox-count /> : undefined };
    if (entry.view === "autopilot") {
      const { tone } = reads.autopilot;
      return { hint: autopilotHint(reads.autopilot), corner: tone ? <CornerDot color={`var(--plain-${tone}-fg)`} data-nav-autopilot-live={tone} /> : undefined };
    }
    if (entry.view === "queue") return { hint: queueHint(reads.queue) };
    if (entry.view === "flows") return { hint: flows.words, corner: flows.count > 0 ? <CornerDot color="var(--status-task-in_review)" data-flows-waiting={String(flows.count)} /> : undefined };
    return { hint: entry.subItems === "features" ? featuresMovingWords(features) : undefined };
  };
  const { soleRun } = reads.autopilot;
  const viewRow = (entry: NavItem) => (
    <IconRow
      key={entry.id}
      icon={entry.icon}
      label={entry.label}
      {...markOf(entry)}
      current={navOwnerOf(railView, scope.unified) === entry.view}
      // One run and nothing else live: its icon is that run, as its row is on the full rail.
      onClick={() => (entry.view === "autopilot" && soleRun !== null ? session.openRun(soleRun) : navigateTo(session, entry.view))}
      onIntent={() => preloadView(entry.view)}
      data-nav-item={entry.id}
    />
  );
  return (
    <>
      <div className="mt-gutter flex h-topbar shrink-0 items-center justify-center">
        <WorkspaceSwitcher variant="head" compact />
      </div>

      <div className="staple-momentum flex min-h-0 flex-1 flex-col items-center overflow-y-auto pt-2 pb-3 short:min-h-fit short:shrink-0 short:overflow-visible">
        <ul role="list" data-nav-group="work" aria-label={navGroup("work").label} className="flex flex-col items-center gap-1 pointer-coarse:gap-2">
          {zoneItems("work", scope).map(viewRow)}
        </ul>
        <ul role="list" data-nav-group="agents" aria-label={navGroup("agents").label} className="mt-3 flex flex-col items-center gap-1 pointer-coarse:gap-2">
          {zoneItems("agents", scope).map(viewRow)}
        </ul>
      </div>
      <ConnectionStatus connection={reads.connection} narrow />

      <div className="flex shrink-0 justify-center border-t border-sidebar-border/70 py-2">
        <ul role="list" data-nav-group="machine" aria-label="This computer" className="flex flex-col items-center gap-1 pointer-coarse:gap-2">
          <UpdateRailRow narrow />
          <WrappedRailRow narrow />
          {machine.map(({ label, hook, ...item }) => (
            <IconRow key={label} label={label} {...item} {...hook} />
          ))}
          <li>
            <ThemeButton shape="narrow" />
          </li>
        </ul>
        <UpdateAnnouncer />
      </div>
    </>
  );
}
