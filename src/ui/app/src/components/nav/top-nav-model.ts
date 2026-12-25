/**
 * What the rail's two top rows and the phone's tab bar say, as pure functions of the page's
 * reads: the Inbox badge (`lib/attention.ts` `useInboxBadge`) and the live runs
 * (`lib/runs.ts` `useRuns`). Every fact comes from those reads and `lib/run-text.ts`; this
 * file only decides how the navigation words and marks them, so it is tested without a DOM.
 */
import { liveStateText, type RunTone } from "@/lib/run-text";
import { FOOT_VIEWS, TAB_VIEWS, UNLISTED_VIEWS, VIEWS, WORKSPACE_FOOT_VIEWS, isMachineView, type ViewName } from "@/lib/session";
import type { InboxBadge } from "@/lib/attention";
import { WORK_VIEWS, featuresOffered, navOwnerOf } from "@/lib/unified-views";
import type { MilestoneRunGroup, RunEntry } from "@/lib/types";

// ---------------------------------------------------------------- the rail's top rows

/** What the Inbox row shows after its label: the count, a dot for what is new, and the spoken form. */
export function inboxRowMark(badge: InboxBadge): { count: string | null; fresh: boolean; spoken: string } {
  const words = inboxMarkWords(badge);
  if (words === null) return { count: null, fresh: false, spoken: "" };
  return { count: String(badge.waiting), fresh: badge.unseen > 0, spoken: `, ${words}` };
}

/** The Inbox's mark in words, for the narrow rail's tooltip and both rails' spoken names: "23 waiting, 4 new"; null while nothing waits. */
export function inboxMarkWords(badge: InboxBadge): string | null {
  if (badge.waiting === 0) return null;
  return `${badge.waiting} waiting${badge.unseen > 0 ? `, ${badge.unseen} new` : ""}`;
}

/** "2 live" beside Autopilot; nothing while no run is live. */
export function autopilotLiveText(live: number): string | null {
  return live > 0 ? `${live} live` : null;
}

/** A milestone group's rail mark: `3 at work`, the runs holding a ticket when none is counted at work. */
export function groupAtWork(group: Pick<MilestoneRunGroup, "tiles" | "runs">): string {
  const n = group.tiles.atWork || group.runs.filter((run) => run.currentTicket !== null).length;
  return `${n} at work`;
}

/** How many live groups the rail lists under Autopilot before the rest fold into "n more". */
export const RUN_SUBROW_LIMIT = 4;

export function runSubRows<T>(live: readonly T[], limit: number = RUN_SUBROW_LIMIT): { shown: T[]; more: number } {
  if (live.length <= limit) return { shown: [...live], more: 0 };
  return { shown: live.slice(0, limit), more: live.length - limit };
}

/** The ticket a live run has open, by its identifier now (a renumber moves it), else the one it was taken as. */
function openTicketRef(entry: Pick<RunEntry, "run" | "issues">): string | null {
  const open = [...entry.run.tickets].reverse().find((ticket) => ticket.outcome === null);
  if (!open) return null;
  return entry.issues.find((issue) => issue.issueId === open.issueId)?.identifier ?? open.identifier;
}

/**
 * The words on a sub-row's right: the ticket a working run is on, otherwise its state
 * ("Paused", or why it waits).
 */
export function runSubRowAside(entry: Pick<RunEntry, "run" | "decision" | "issues">): string {
  const state = liveStateText(entry);
  const ref = state.tone === "ok" ? openTicketRef(entry) : null;
  return ref ?? state.text;
}

/** A sub-row's accessible name: the run, its state in words, its ticket, and its workspace on All workspaces. */
export function runSubRowLabel(entry: Pick<RunEntry, "run" | "decision" | "issues" | "title" | "workspace">, showWorkspace: boolean): string {
  const state = liveStateText(entry);
  const ref = state.tone === "ok" ? openTicketRef(entry) : null;
  return [entry.title, state.text, ref, showWorkspace ? entry.workspace : null].filter(Boolean).join(", ");
}

/**
 * Which top row is the page: the Inbox, a live run's own sub-row, or the Autopilot row on
 * the run list and on a run not listed under it (an ended one, or one folded into "n more").
 * Returns the row's `data-nav-item` id, `run:<id>` for a sub-row, or null.
 */
export function currentTopRow(view: ViewName, run: string | null, shownRunIds: readonly string[]): string | null {
  if (view === "attention") return "view:attention";
  if (view !== "autopilot") return null;
  return run !== null && shownRunIds.includes(run) ? `run:${run}` : "view:autopilot";
}

/** The minimal shape of a click a sub-row's link receives. */
export interface ClickLike {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  preventDefault: () => void;
}

/**
 * A sub-row is a real link (open in a new tab, copy the address). A plain click navigates in
 * the page instead; a modified or middle click keeps the browser's behaviour.
 */
export function openRunOnPlainClick(event: ClickLike, open: () => void): void {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  open();
}

// ---------------------------------------------------------------- the phone's tab bar

/** The Inbox tab's badge: what waits, "99+" past 99, nothing at 0. */
export function tabBadgeText(waiting: number): string | null {
  if (waiting <= 0) return null;
  return waiting > 99 ? "99+" : String(waiting);
}

export function inboxTabLabel(waiting: number): string {
  return waiting > 0 ? `Inbox, ${waiting} waiting` : "Inbox";
}

/** The Autopilot tab's dot: ok while any live run works, tight when every one waits or is paused. */
export function liveDotTone(live: readonly Pick<RunEntry, "run" | "decision">[]): Extract<RunTone, "ok" | "tight"> | null {
  if (live.length === 0) return null;
  return live.some((entry) => liveStateText(entry).tone === "ok") ? "ok" : "tight";
}

export function autopilotTabLabel(live: number): string {
  if (live === 0) return "Autopilot";
  return `Autopilot, ${live} ${live === 1 ? "run" : "runs"} live`;
}

/** More is the page when the view is not one of the four tabs (the Graph lens of Tasks is the Tasks tab while the unified workflow is on). */
export function moreIsCurrent(view: ViewName, unified = false): boolean {
  return !TAB_VIEWS.includes(navOwnerOf(view, unified));
}

/**
 * What the More sheet lists: every view not on the bar, the machine's under "This computer". Plan
 * only while planning is on; a view behind a Labs experiment only while it is on in at least one
 * workspace in scope (`hidden`, `lib/labs.ts`). While the unified workflow is on (`unified`), the
 * first group is the two kinds of work not on the bar, Features and Milestones (Graph is a lens of
 * Tasks), then Flows, and Features is listed on All workspaces too.
 */
export function moreSheetViews(
  planningEnabled: boolean | undefined,
  hidden: ReadonlySet<ViewName> = new Set(),
  unified: { allWorkspaces: boolean } | null = null,
): { views: ViewName[]; machine: ViewName[]; foot: ViewName[] } {
  const plan = featuresOffered({ planningEnabled, allWorkspaces: unified?.allWorkspaces ?? false }, unified !== null);
  const rest = VIEWS.filter(
    (view) =>
      !TAB_VIEWS.includes(view) &&
      !UNLISTED_VIEWS.includes(view) &&
      (view !== "plan" || plan) &&
      (unified === null || isMachineView(view) || WORK_VIEWS.includes(view) || WORKSPACE_FOOT_VIEWS.includes(view)) &&
      !hidden.has(view),
  );
  const machine = rest.filter(isMachineView);
  // As on the rail: the machine's views, Integrations, then what reads every workspace (`FOOT_VIEWS`).
  // The kinds of work in the rail's order (Features, then Milestones) while the unified workflow is on.
  const views = unified === null ? rest.filter((view) => !isMachineView(view)) : [...WORK_VIEWS, ...WORKSPACE_FOOT_VIEWS].filter((view) => rest.includes(view));
  return { views, machine: machine.filter((view) => !FOOT_VIEWS.includes(view)), foot: machine.filter((view) => FOOT_VIEWS.includes(view)) };
}
