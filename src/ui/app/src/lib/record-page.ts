/**
 * THE RECORD PAGE — a feature's or a milestone's page inside the content card, while the
 * unified workflow is on. `?issue=APP-12&page=full&tab=overview`.
 *
 * A page keeps the record it opened on while the selection visits another ticket in a drawer.
 * Explicit page navigation starts a fresh record on Overview. Each surface has its own address,
 * so Back from the drawer restores the page with its tab and scroll intact.
 *
 * ── HISTORY ───────────────────────────────────────────────────────────────────────────────
 *
 *   Open full view, from the drawer — pushes one overlay entry (lib/back-to-close.ts) that adds
 *     `page=full&tab=overview`: every page opens on Overview. Back, Back to drawer and Escape step back past it, so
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
import { ISSUE_PARAM, sameIssue } from "./issue-url";
import type { Selection } from "./session";

export const PAGE_PARAM = "page";
export const TAB_PARAM = "tab";
/** The one value of `page` that means the record page. */
export const PAGE_FULL = "full";
/** Every record page opens here unless the address or the drawer says otherwise. */
export const FIRST_TAB = "overview";

/** The record page as the address and the page hold it. */
export interface RecordPageState {
  tab: string;
  /** Bound immediately for direct opens. Mount adds the pinned id or binds an address-based open. */
  record?: Selection;
  /** Opened from the drawer: Escape and Back return to it. */
  fromDrawer: boolean;
  /** The overlay entry Open full view pushed, or null (a link, a reload). */
  entry: string | null;
  /** A known destination names the page immediately. The loaded detail refines its title and aliases. */
  crumb: { title: string; noun: RecordNoun; workspace?: string; refs?: readonly string[] } | null;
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
/**
 * The overlay entries Open full view pushed in this tab: Forward onto one, or a reload of one, is the
 * page opened from the drawer again, with Back to drawer. Kept for the tab (sessionStorage), since
 * a reload keeps the history and its entries but not this module.
 */
const ENTRIES_KEY = "staple.recordPageEntries";
const NESTED_KEY = "staple.recordPageNestedHosts";
const MAX_ENTRIES = 50;
const pageEntries = new Set<string>(readEntries());

export interface NestedDrawerHost {
  record: Selection;
  tab: string;
  fromDrawer: boolean;
  entry: string | null;
}

const nestedHosts = new Map<string, NestedDrawerHost>(readNestedHosts());

function tabStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function readEntries(): string[] {
  try {
    const raw = tabStorage()?.getItem(ENTRIES_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function rememberEntry(id: string): void {
  pageEntries.add(id);
  const kept = [...pageEntries].slice(-MAX_ENTRIES);
  if (kept.length < pageEntries.size) {
    pageEntries.clear();
    for (const entry of kept) pageEntries.add(entry);
  }
  try {
    tabStorage()?.setItem(ENTRIES_KEY, JSON.stringify(kept));
  } catch {
    // A tab that cannot store keeps them for this load only, as before.
  }
}
function readNestedHosts(): [string, NestedDrawerHost][] {
  try {
    const raw = tabStorage()?.getItem(NESTED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((pair): pair is [string, NestedDrawerHost] => {
      if (!Array.isArray(pair) || pair.length !== 2) return false;
      const [id, host] = pair;
      if (typeof id !== "string" || !host || typeof host !== "object") return false;
      const rec = (host as { record?: unknown }).record;
      return (
        !!rec &&
        typeof rec === "object" &&
        typeof (rec as { workspace?: unknown }).workspace === "string" &&
        typeof (rec as { ref?: unknown }).ref === "string" &&
        typeof (host as { tab?: unknown }).tab === "string" &&
        typeof (host as { fromDrawer?: unknown }).fromDrawer === "boolean" &&
        ((host as { entry?: unknown }).entry === null || typeof (host as { entry?: unknown }).entry === "string")
      );
    });
  } catch {
    return [];
  }
}

/** Remember which record page sat behind a nested drawer's overlay entry, so Forward and reload restore it. */
export function rememberNestedDrawerHost(entryId: string, host: NestedDrawerHost): void {
  nestedHosts.set(entryId, host);
  const kept = [...nestedHosts.entries()].slice(-MAX_ENTRIES);
  if (kept.length < nestedHosts.size) {
    nestedHosts.clear();
    for (const [k, v] of kept) nestedHosts.set(k, v);
  }
  try {
    tabStorage()?.setItem(NESTED_KEY, JSON.stringify(kept));
  } catch {
    // A tab that cannot store keeps them for this load only.
  }
}

/** Forget a nested drawer overlay entry (e.g. when Open full view promoted the nested ticket to the page itself). */
export function forgetNestedDrawerHost(entryId: string): void {
  if (!nestedHosts.delete(entryId)) return;
  try {
    tabStorage()?.setItem(NESTED_KEY, JSON.stringify([...nestedHosts.entries()]));
  } catch {
    // nothing stored
  }
}

/** If the active history entry is a nested drawer over a record page, return its id and host page. */
export function nestedDrawerEntryInHistory(): { entryId: string; host: NestedDrawerHost } | null {
  const ids = [...openIds(typeof window === "undefined" ? null : window.history.state)].reverse();
  for (const entryId of ids) {
    const host = nestedHosts.get(entryId);
    if (host) return { entryId, host };
  }
  return null;
}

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

/** Keep the page bound to its original selection while a drawer opens over it. */
export function bindRecordPage(selection: Selection): void {
  if (!state || state.record === selection) return;
  if (!state.record || sameIssue(state.record, selection)) set({ ...state, record: selection });
}

/** The record underneath the selected ticket, if this is a drawer over a page. */
export function recordBehindDrawer(selection: Selection | null): Selection | null {
  const record = state?.record;
  return record && selection && !sameIssue(record, selection) ? record : null;
}

/** The record page, re-rendering when it opens, closes, changes tab or learns its title. */
export function useRecordPage(): RecordPageState | null {
  // The app never renders on a server; a page rendered to a string (a test) reads the same store.
  return useSyncExternalStore(subscribe, recordPageState, recordPageState);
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
    const nested = nestedDrawerEntryInHistory();
    if (nested) {
      // If a record page is already live underneath, keep its up-to-date record, tab and crumb
      // instead of clobbering it with an older snapshot saved when the nested drawer first opened.
      if (state?.record) return;
      set({ tab: nested.host.tab, record: nested.host.record, fromDrawer: nested.host.fromDrawer, entry: nested.host.entry, crumb: null });
      return;
    }
    set(null);
    return;
  }
  if (state && state.tab === asked.tab) return;
  if (state) {
    set({ ...state, tab: asked.tab });
    return;
  }
  // Forward onto the entry Open full view pushed, or a reload of it: the drawer is still behind it.
  const entry = [...openIds(typeof window === "undefined" ? null : window.history.state)].reverse().find((id) => pageEntries.has(id)) ?? null;
  set({ tab: asked.tab, fromDrawer: entry !== null, entry, crumb: null });
}

/** Open full view, from the drawer: the page, on Overview, and one Back step that returns to the drawer. */
export function openPageFromDrawer(tab: string = FIRST_TAB, crumb: RecordPageState["crumb"] = null, record?: Selection): void {
  // A drawer over a record replaces that record, just like a page chip. Its own
  // overlay entry closes with the drawer, leaving the page's history intact.
  if (state) {
    const nested = nestedDrawerEntryInHistory();
    if (nested) forgetNestedDrawerHost(nested.entryId);
    return askRecordPage(tab, crumb, record);
  }
  set({ tab, fromDrawer: true, entry: null, crumb, record });
  afterHistorySettles(() => {
    // Closed again before the history was free: nothing to push.
    if (state === null) return;
    const entry = pushOverlayEntry(withRecordPage(window.location.href, { tab: state.tab }));
    rememberEntry(entry);
    set({ ...state, entry });
  });
}

/** Open a record as a page from inside a page (its parent, its milestone): Overview, the same entry. */
export function askRecordPage(tab: string = FIRST_TAB, crumb: RecordPageState["crumb"] = null, record?: Selection): void {
  set({ tab, fromDrawer: state?.fromDrawer ?? false, entry: state?.entry ?? null, crumb, record });
}

/** The kinds that have a page (an idea and an epic are features, and a milestone): every other kind opens as the drawer. */
export function hasRecordPage(kind: string): boolean {
  return kind === "idea" || kind === "epic" || kind === "milestone";
}

/**
 * Straight to a record's page, with no drawer behind it: a rail sub-row, a milestone chip, a
 * "Part of" link, a palette result, Cmd/Ctrl+Enter on a row (DESIGN-SPEC §3). Defaults to Overview. A ref that turns out to be a task is shown as the drawer (`leaveRecordPage`).
 * Callers ask `unifiedWorkflowOn` first; off, they open the drawer as they always did.
 */
export function openRecordPage(session: { open: (workspace: string, ref: string) => void }, workspace: string, ref: string, options?: { tab?: string; crumb?: RecordPageState["crumb"] }): void {
  // This open already handles Cmd/Ctrl+Enter. Don't let the generic row handler clear the hint.
  takePageKey();
  const crumb = options?.crumb;
  askRecordPage(options?.tab, crumb ? { workspace, refs: [ref], ...crumb } : null, { workspace, ref });
  session.open(workspace, ref);
}

/**
 * CMD/CTRL+ENTER ON A ROW. Every list opens its row on Enter (the drawer); with the modifier the
 * open that key causes is the page instead (DESIGN-SPEC §8), whichever list the row is in. The key
 * is noted as it goes down, ahead of the row's own handler, and is good only for the open it causes
 * while that key is handled: `takePageKey` consumes it, and a key that opened nothing is forgotten.
 */
let pageKey = false;

/** A key going down (window, capture phase): note Cmd/Ctrl+Enter outside a field and outside a dialog or menu. */
export function notePageKey(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "target">, blocked: boolean): void {
  if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || blocked) return;
  pageKey = true;
  // A task, not a microtask: the browser runs microtasks between one listener and the next, so a
  // microtask would forget the key before the row's own handler (React's, at the root) runs.
  setTimeout(() => {
    pageKey = false;
  }, 0);
}

/**
 * Cmd/Ctrl+Enter on a row whose open is a `<button>` (the Milestones page's names): a browser fires
 * no click for Enter with a modifier, so the button is clicked here, and the open it causes is the
 * page (`notePageKey`). Only while the unified workflow is on; off, the key does what it always did.
 */
export function clickOnPageKey(event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; currentTarget: HTMLElement; preventDefault: () => void }, unified: boolean): void {
  if (!unified || event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
  event.preventDefault();
  event.currentTarget.click();
}

/** The open happening now was asked with Cmd/Ctrl+Enter. Consumed: true once. */
export function takePageKey(): boolean {
  const asked = pageKey;
  pageKey = false;
  return asked;
}

/**
 * Back to drawer (the button, Escape): out of the page's entry when it is still there, so
 * Forward can bring the page back; otherwise the parameters go in place.
 */
export function backToDrawer(rewrite: (href: string) => string = (href) => href): void {
  const was = state;
  set(null);
  if (was?.entry && overlayEntryIsOpen(was.entry)) {
    popOverlay(was.entry);
    /*
     * The drawer's entry still names the record the drawer was opened on; the page may have moved
     * to another since (its parent, its milestone). Once the step back lands, the address names
     * the record the drawer shows.
     */
    afterHistorySettles(() => {
      const href = rewrite(window.location.href);
      if (href !== window.location.href) replaceUrl(href);
    });
    return;
  }
  afterHistorySettles(() => replaceUrl(rewrite(withRecordPage(window.location.href, null))));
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
  if (state.crumb?.title === crumb?.title && state.crumb?.noun === crumb?.noun && state.crumb?.workspace === crumb?.workspace && (state.crumb?.refs ?? []).join(" ") === (crumb?.refs ?? []).join(" ")) return;
  set({ ...state, crumb });
}

/**
 * The rail's page while a record page is open: Features for a feature, Milestones for a milestone
 * (DESIGN-SPEC §5.1), null while none is, or before the record has said which it is.
 */
export function recordPageView(page: RecordPageState | null): "plan" | "milestones" | null {
  if (!page?.crumb) return null;
  return page.crumb.noun === "Milestones" ? "milestones" : "plan";
}

/** Is this record's page the one open (a rail sub-row is then the current row)? */
export function isRecordPageOf(page: RecordPageState | null, workspace: string, ref: string): boolean {
  const crumb = page?.crumb;
  if (!crumb?.refs || crumb.noun !== "Features") return false;
  return (crumb.workspace === undefined || crumb.workspace === workspace) && crumb.refs.includes(ref);
}

/** For tests: forget everything. */
export function resetRecordPageForTests(): void {
  state = null;
  pageEntries.clear();
  nestedHosts.clear();
  try {
    tabStorage()?.removeItem(ENTRIES_KEY);
    tabStorage()?.removeItem(NESTED_KEY);
  } catch {
    // nothing stored
  }
  for (const listener of listeners) listener();
}
