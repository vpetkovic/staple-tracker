/**
 * THE RECORD PAGE — a feature's or a milestone's page inside the content card, while the
 * unified workflow is on. `?issue=APP-12&page=full&tab=overview`.
 *
 * A row opens the drawer, as everywhere. The drawer of a feature or a milestone has Open page
 * (and Cmd/Ctrl+Enter), and a link can name the page directly. The page is the open ticket
 * (`session.selection`) shown another way: this module holds only the one fact the selection
 * does not, that it is shown as a page, and on which tab. The address is the truth for it, so a
 * reload, a shared link, Back and Forward all land where they should.
 *
 * ── HISTORY ───────────────────────────────────────────────────────────────────────────────
 *
 *   Open page, from the drawer — pushes one overlay entry (lib/back-to-close.ts) that adds
 *     `page=full&tab=<the drawer's tab>`. Back, Back to drawer and Escape step back past it, so
 *     the drawer is on screen again over the list it was opened from.
 *   A link that names the page — opens it; there is no drawer behind it to go back to.
 *   A tab — rewrites `tab=` in place.
 *   Another record from the page (its parent, its milestone) — the same page, on Overview.
 *   Leaving through the rail — closes the open ticket, and the page with it.
 *
 * Nothing here runs while the experiment is off: every caller asks `unifiedWorkflowOn` first,
 * so the drawer and its expanded mode stay exactly what they were, and an address carrying
 * `page=full` is ignored as it always was.
 */
import { useSyncExternalStore } from "react";
import { afterHistorySettles, openIds, overlayEntryIsOpen, popOverlay, pushOverlayEntry, replaceUrl } from "./back-to-close";
import { ISSUE_PARAM } from "./issue-url";

export const PAGE_PARAM = "page";
export const TAB_PARAM = "tab";
/** The one value of `page` that means the record page. */
export const PAGE_FULL = "full";
/** Every record page opens here unless the address or the drawer says otherwise. */
export const FIRST_TAB = "overview";

/** The record page as the address and the page hold it. */
export interface RecordPageState {
  tab: string;
  /** Opened from the drawer: Back to drawer is offered, and Escape and Back return to it. */
  fromDrawer: boolean;
  /** The overlay entry Open page pushed, or null (a link, a reload). */
  entry: string | null;
  /** What the top bar's crumb says once the record has loaded: its title, and the page it belongs to. */
  crumb: { title: string; noun: RecordNoun } | null;
}

export type RecordNoun = "Features" | "Milestones";

/** The page the address asks for: `{ tab }` when it names a ticket with `page=full`, else null. */
export function readRecordPageUrl(search: string): { tab: string } | null {
  const params = new URLSearchParams(search);
  if ((params.get(ISSUE_PARAM)?.trim() ?? "") === "") return null;
  if (params.get(PAGE_PARAM) !== PAGE_FULL) return null;
  return { tab: params.get(TAB_PARAM)?.trim() || FIRST_TAB };
}

/** The href with the record page written in (`{ tab }`) or taken out (`null`), every other parameter kept. */
export function withRecordPage(href: string, page: { tab: string } | null): string {
  const url = new URL(href);
  if (page) {
    url.searchParams.set(PAGE_PARAM, PAGE_FULL);
    url.searchParams.set(TAB_PARAM, page.tab);
  } else {
    url.searchParams.delete(PAGE_PARAM);
    url.searchParams.delete(TAB_PARAM);
  }
  return url.toString();
}

// ---------------------------------------------------------------- the store

let state: RecordPageState | null = null;
/** The overlay entries Open page pushed on this page load: Forward onto one is the page opened from the drawer again. */
const pageEntries = new Set<string>();
const listeners = new Set<() => void>();

function set(next: RecordPageState | null): void {
  if (next === state) return;
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The record page now, or null while the open ticket (if any) is a drawer. */
export function recordPageState(): RecordPageState | null {
  return state;
}

/** The record page, re-rendering when it opens, closes, changes tab or learns its title. */
export function useRecordPage(): RecordPageState | null {
  return useSyncExternalStore(subscribe, recordPageState, () => null);
}

/** The href the open ticket's address should carry: the page's parameters while it is a page, none while it is a drawer. */
export function withRecordPageState(href: string): string {
  return withRecordPage(href, state ? { tab: state.tab } : null);
}

/**
 * Bring the page in line with the address: on arrival and after Back or Forward. The page keeps
 * what it knew (opened from the drawer, its entry, its title) while the address still names it.
 */
export function syncRecordPageFromUrl(search: string): void {
  const asked = readRecordPageUrl(search);
  if (!asked) {
    set(null);
    return;
  }
  if (state && state.tab === asked.tab) return;
  if (state) {
    set({ ...state, tab: asked.tab });
    return;
  }
  // Forward onto the entry Open page pushed: the drawer is still behind it.
  const entry = [...openIds(typeof window === "undefined" ? null : window.history.state)].reverse().find((id) => pageEntries.has(id)) ?? null;
  set({ tab: asked.tab, fromDrawer: entry !== null, entry, crumb: null });
}

/**
 * Open page, from the drawer: the page on the tab the drawer was on, and one Back step that
 * returns to the drawer.
 */
export function openPageFromDrawer(tab: string): void {
  set({ tab, fromDrawer: true, entry: null, crumb: null });
  afterHistorySettles(() => {
    // Closed again before the history was free: nothing to push.
    if (state === null) return;
    const entry = pushOverlayEntry(withRecordPage(window.location.href, { tab: state.tab }));
    pageEntries.add(entry);
    set({ ...state, entry });
  });
}

/** Open a record as a page from inside a page (its parent, its milestone): Overview, the same entry. */
export function askRecordPage(tab: string = FIRST_TAB): void {
  set({ tab, fromDrawer: state?.fromDrawer ?? false, entry: state?.entry ?? null, crumb: null });
}

/**
 * Back to drawer (the button, Escape): out of the page's entry when it is still there, so
 * Forward can bring the page back; otherwise the parameters go in place.
 */
export function backToDrawer(): void {
  const was = state;
  set(null);
  if (was?.entry && overlayEntryIsOpen(was.entry)) {
    popOverlay(was.entry);
    return;
  }
  afterHistorySettles(() => replaceUrl(withRecordPage(window.location.href, null)));
}

/**
 * The page asked for something that is not a feature or a milestone (a task, a horizon): it is
 * shown as the drawer instead, and the address stops saying page.
 */
export function leaveRecordPage(): void {
  if (state === null) return;
  set(null);
  afterHistorySettles(() => replaceUrl(withRecordPage(window.location.href, null)));
}

/** The open ticket closed: there is no page to show. Its entry is stepped past with the ticket's. */
export function forgetRecordPage(): void {
  set(null);
}

/** A tab picked on the page: the address says it, in place. */
export function setRecordPageTab(tab: string): void {
  if (state === null || state.tab === tab) return;
  set({ ...state, tab });
  afterHistorySettles(() => {
    if (state === null) return;
    replaceUrl(withRecordPage(window.location.href, { tab: state.tab }));
  });
}

/** The page loaded its record: the top bar's crumb can name it. */
export function setRecordPageCrumb(crumb: RecordPageState["crumb"]): void {
  if (state === null) return;
  if (state.crumb?.title === crumb?.title && state.crumb?.noun === crumb?.noun) return;
  set({ ...state, crumb });
}

// ---------------------------------------------------------------- the drawer's tab

/** The tab the drawer shows now, per issue id: Open page opens on it. */
let drawerTab: { id: string; tab: string } | null = null;

export function noteDrawerTab(issueId: string, tab: string): void {
  drawerTab = { id: issueId, tab };
}

export function drawerTabOf(issueId: string): string | null {
  return drawerTab?.id === issueId ? drawerTab.tab : null;
}

/** For tests: forget everything. */
export function resetRecordPageForTests(): void {
  state = null;
  drawerTab = null;
  pageEntries.clear();
  for (const listener of listeners) listener();
}
