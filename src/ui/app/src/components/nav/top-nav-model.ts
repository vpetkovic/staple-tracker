/**
 * What the rail's Inbox and Autopilot rows and the phone's tabs say, as pure functions of the page's
 * reads: the Inbox badge (`lib/attention.ts` `useInboxBadge`) and the live runs
 * (`lib/runs.ts` `useRuns`). Every fact comes from those reads and `lib/run-text.ts`; this
 * file only decides how the navigation words and marks them, so it is tested without a DOM.
 */
import { liveText, type LiveScope } from "@/lib/nav-status";
import { navOrder, tabViews, type ViewName } from "@/lib/session";
import type { InboxBadge } from "@/lib/attention";
import { viewGateFor } from "@/lib/labs";
import { navOwnerOf, tasksLensOf } from "@/lib/unified-views";
import { navGroup, type NavGroup } from "./nav-model";

// ---------------------------------------------------------------- the rail's Inbox and Autopilot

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

/** A live scope in words, for its line's spoken name and tooltip: its workspace on All workspaces, what it is, and what it is doing. */
export function liveScopeWords(scope: Pick<LiveScope, "workspaces" | "title" | "sentence">, showWorkspace: boolean): string[] {
  return [showWorkspace ? scope.workspaces.join(", ") : "", scope.title, scope.sentence].filter(Boolean);
}

/**
 * Is this live scope the run the page is on? Never on another view or the run list, and not for a
 * scope several agents work, whose line leads to the page.
 */
export function scopeIsPlace(scope: Pick<LiveScope, "target">, view: ViewName, run: string | null): boolean {
  return view === "autopilot" && run !== null && scope.target === run;
}

/** The minimal shape of a click a run's link receives. */
export interface ClickLike {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  preventDefault: () => void;
}

/**
 * A run's line is a real link (open in a new tab, copy the address). A plain click navigates in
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

export function autopilotTabLabel(live: number): string {
  return ["Autopilot", liveText(live)].filter(Boolean).join(", ");
}

/** No view left out: what the tabs and the More sheet are given when nothing in scope is hidden. */
const NONE_HIDDEN: ReadonlySet<ViewName> = new Set();

/**
 * The phone's tabs before More (`tabViews`), from the views offered here: not one hidden in this
 * scope (`hidden`, `lib/labs.ts`), not Graph while it is a lens of Tasks, and never one behind a
 * Labs experiment, whose coming and going would move the others under a thumb.
 */
export function phoneTabs(hidden: ReadonlySet<ViewName> = NONE_HIDDEN, unified = false): readonly ViewName[] {
  return tabViews(navOrder(), (view) => !hidden.has(view) && viewGateFor(view) === undefined && tasksLensOf(view, unified) === null);
}

/** More is the page when the view is not one of the tabs (the Graph lens of Tasks is the Tasks tab while the unified workflow is on). */
export function moreIsCurrent(view: ViewName, tabs: readonly ViewName[], unified = false): boolean {
  return !tabs.includes(navOwnerOf(view, unified));
}

/**
 * What the More sheet lists, in the rail's order: the workspace's pages that are not tabs, then the
 * machine's under "This computer" (`foot` under Integrations, as on the rail). A view behind a Labs
 * experiment only while it is on in at least one workspace in scope (`hidden`, `lib/labs.ts`).
 */
export function moreSheetViews(hidden: ReadonlySet<ViewName> = NONE_HIDDEN, unified = false): { views: ViewName[]; machine: ViewName[]; foot: ViewName[] } {
  const tabs = phoneTabs(hidden, unified);
  const listed = (...ids: NavGroup["id"][]) => ids.flatMap((id) => navGroup(id, unified).items.map((entry) => entry.view)).filter((view) => !hidden.has(view) && !tabs.includes(view));
  return { views: listed("work", "agents"), machine: listed("machine"), foot: listed("foot") };
}
