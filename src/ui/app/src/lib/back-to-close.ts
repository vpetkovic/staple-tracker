/**
 * Phone Back closes what is open on top of the page — a sheet, a drawer, a menu — instead
 * of acting on the page underneath (or leaving the app).
 *
 * Opening an overlay pushes one history entry at the SAME address, tagged with the
 * overlay's id. Back pops it: every mounted overlay hears `popstate`, and the one whose
 * entry is no longer current closes. Overlays stack naturally: Back closes the top one,
 * the one beneath still finds its own entry current and stays open. Closing from the UI
 * (a close button, Escape, a tap outside) takes the entry — and any overlay entry above
 * it — back out, so no dead Back step is left behind.
 *
 * ── ONE QUEUE FOR EVERY HISTORY WRITE ─────────────────────────────────────────────────
 *
 * `history.back()` is asynchronous: the entry is still current until the browser gets to
 * it. A `pushState` issued in that window lands on the wrong side of the traversal — close
 * the drawer and open Settings in one tap, and Settings' entry would be pushed on top of the
 * drawer's and then popped by the drawer's own Back. So every traversal this module starts
 * is counted, and every history write the app makes (`afterHistorySettles`) waits until
 * the traversals it started have arrived and the writes queued before it have run, in the
 * order they were asked for. `traversalKind()` lets a `popstate` listener
 * tell those arrivals — and a Back that only closed an overlay — from a real navigation.
 *
 * ── NAVIGATING WITH AN OVERLAY OPEN ───────────────────────────────────────────────────
 *
 * Going to another view or workspace while an overlay is open (a view tab under a menu, a
 * palette command) closes the overlays FIRST — `leaveOverlays` steps back past their
 * entries — and only then pushes the new page, so Back from the new page returns to the
 * old page rather than to a stale overlay entry of it.
 *
 * ── A RELOAD CLOSES MOST OVERLAYS ─────────────────────────────────────────────────────
 *
 * A reload keeps `history.state` but not the sheet or menu that was open, so its entry would be a
 * Back step onto the same page. The hook's entries are marked for it, and the page steps back past
 * the ones it finds on top when it starts. What was chosen while they were open was written on their
 * entry alone, so its address goes with the step onto the entry landed on. An overlay the address brings back (Settings, a ticket, a
 * feature's page) pushes its own entry with `pushOverlayEntry` and keeps it.
 *
 * ── REPLACING KEEPS THE TAG ───────────────────────────────────────────────────────────
 *
 * A filter tweak replaces the current entry. `replaceUrl` keeps `history.state` — the
 * overlay ids on it — so narrowing the list under an open menu does not orphan the menu's
 * entry.
 */
import { useEffect, useRef } from "react";

const KEY = "stapleOverlay";
/** Unique across page loads: a reload keeps `history.state`, and a reused id would never close. */
const SESSION = Math.random().toString(36).slice(2, 8);
let nextId = 0;

/** The overlay ids on a history state, innermost last. */
export function openIds(state: unknown): readonly string[] {
  const ids = (state as Record<string, unknown> | null)?.[KEY];
  return Array.isArray(ids) ? (ids as string[]) : [];
}

/** Ends the id of an overlay a reload closes. */
const UNTIL_RELOAD = ":until-reload";

/** A fresh overlay id. */
function newId(untilReload: boolean): string {
  nextId += 1;
  return `${SESSION}:${nextId}${untilReload ? UNTIL_RELOAD : ""}`;
}

/** How many entries on top belong to overlays a reload closed. Asked once, as the page starts: none of them is this load's. */
function closedByReload(ids: readonly string[]): number {
  let count = 0;
  while (count < ids.length && ids[ids.length - 1 - count]!.endsWith(UNTIL_RELOAD)) count += 1;
  return count;
}

// ---------------------------------------------------------------- the traversal queue

/**
 * What the `popstate` being handled IS:
 *
 *   "navigation"   — this module stepping back past overlays before a navigation pushes
 *                    the new page (`leaveOverlays`). Nothing to adopt: the new page follows.
 *   "close"        — this module taking a closed overlay's entry out (`popOverlay`).
 *   "overlay-back" — the person pressed Back and it closed an overlay: the entry landed on
 *                    is the one beneath it (its overlay ids a prefix of the ones left).
 *   null           — the person pressed Back or Forward between pages.
 *
 * On "close" and "overlay-back" the PAGE has not changed, but the entry landed on may be
 * stale — a filter chosen inside an open menu was written onto the menu's entry — so the
 * page keeps its state and writes it back onto the address (App.tsx).
 */
export type TraversalKind = "navigation" | "close" | "overlay-back" | null;

let pending: ("navigation" | "close")[] = [];
let queue: (() => void)[] = [];
let current: TraversalKind = null;
/**
 * While the page steps back past the overlays a reload closed (`watchTraversals`): the address they had
 * written, which the entry landed on is given before anyone reads it. Null at every other time.
 */
let carriedHref: string | null = null;
/** The overlay ids of the entry the browser is on, as this module last saw them. */
let knownIds: readonly string[] = [];
let safety: ReturnType<typeof setTimeout> | undefined;
let installed = false;

function flush(): void {
  // One at a time: a queued write may itself start a traversal, and the rest wait for it.
  while (pending.length === 0 && queue.length > 0) {
    try {
      queue.shift()!();
    } catch (error) {
      // The writes behind a failed one still run: the queue must not stall on it.
      setTimeout(flush, 0);
      throw error;
    }
  }
}

const isPrefix = (short: readonly string[], long: readonly string[]) =>
  short.length < long.length && short.every((id, i) => long[i] === id);

/**
 * Start telling traversals apart (`traversalKind`). A listener on `window` itself runs in the order
 * it was added, capture or not, so whoever adds a `popstate` listener for the life of the page calls
 * this first; everything here that touches history calls it too.
 */
export function watchTraversals(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  knownIds = openIds(window.history.state);
  window.addEventListener(
    "popstate",
    () => {
      const landed = openIds(window.history.state);
      current = pending.length > 0 ? pending.shift()! : isPrefix(landed, knownIds) ? "overlay-back" : null;
      knownIds = landed;
      if (carriedHref !== null) {
        window.history.replaceState(window.history.state, "", carriedHref);
        carriedHref = null;
      }
      // Every other listener for this event runs before the timer: `current` describes
      // exactly this event, and the queue runs once the app has reacted to it.
      setTimeout(() => {
        current = null;
        if (pending.length === 0) {
          clearTimeout(safety);
          flush();
        }
      }, 0);
    },
    true,
  );
  const closed = closedByReload(knownIds);
  if (closed === 0) return;
  carriedHref = window.location.href;
  traverse(-closed, "close");
}

/** Step `delta` entries through history, counted so writes queued behind it wait. */
function traverse(delta: number, kind: "navigation" | "close"): void {
  if (delta === 0 || typeof window === "undefined") return;
  watchTraversals();
  pending.push(kind);
  window.history.go(delta);
  // A traversal that never arrives (the browser refused it) must not wedge the queue.
  clearTimeout(safety);
  safety = setTimeout(() => {
    pending = [];
    current = null;
    carriedHref = null;
    flush();
  }, 1000);
}

/**
 * Run `fn` now, or once the traversals this module started have landed and the writes
 * queued before it have run. A traversal can land before the timer that runs the queue: in
 * that gap nothing is pending but the queue is not empty, and `fn` waits its turn (the
 * timer, or the run already under way, gets to it).
 */
export function afterHistorySettles(fn: () => void): void {
  watchTraversals();
  if (pending.length === 0 && queue.length === 0) fn();
  else queue.push(fn);
}

/**
 * Run `fn` to OPEN something: after the update in progress has finished and after any
 * traversal it started has landed. One tap often closes one overlay and opens another (the
 * drawer's Settings row, a palette command); React runs the closing overlay's cleanup at the
 * end of that tap's update, and the new entry must be pushed after it — pushed first, it
 * would sit above the closing overlay's entry and be popped with it.
 */
export function whenHistoryIsFree(fn: () => void): void {
  setTimeout(() => afterHistorySettles(fn), 0);
}

/** What the `popstate` being handled is (see `TraversalKind`). Read it inside the listener. */
export function traversalKind(): TraversalKind {
  return current;
}

/** Push a new PAGE (a navigation): an entry with no overlays on it. */
export function pushPage(href: string): void {
  watchTraversals();
  window.history.pushState(null, "", href);
  knownIds = [];
}

/** Replace the current entry's address, keeping its state — the overlay ids on it. */
export function replaceUrl(href: string): void {
  window.history.replaceState(window.history.state, "", href);
  if (carriedHref !== null) carriedHref = window.location.href;
}

/**
 * Push an overlay entry at `href` (the same address unless given) and return its id. For an
 * overlay whose open state lives in the URL (Settings); `useBackToClose` is the usual way in.
 * Call it through `afterHistorySettles`.
 */
export function pushOverlayEntry(href: string = window.location.href, { untilReload = false }: { untilReload?: boolean } = {}): string {
  watchTraversals();
  const id = newId(untilReload);
  const below = openIds(window.history.state);
  window.history.pushState({ ...(window.history.state ?? {}), [KEY]: [...below, id] }, "", href);
  knownIds = [...below, id];
  return id;
}

/** Is this overlay's entry still in the current entry's stack? */
export function overlayEntryIsOpen(id: string): boolean {
  return openIds(window.history.state).includes(id);
}

/**
 * Step back past overlay `id`'s entry and every overlay entry above it: the overlays above
 * hear their own Back and close with it. Nothing to do when the entry is already gone.
 */
export function popOverlay(id: string): void {
  afterHistorySettles(() => {
    const ids = openIds(window.history.state);
    const at = ids.indexOf(id);
    if (at >= 0) traverse(-(ids.length - at), "close");
  });
}

/**
 * Close every overlay by stepping back past all of their entries, then run `then` — the
 * navigation that was waiting for a clean page to push onto.
 *
 * `then` keeps this call's place in the queue: it runs as soon as the step back lands,
 * ahead of the writes queued while this call waited. Those were made after the navigation
 * was asked for (the page re-rendering onto the new view writes its address again), and
 * run first they would replace the page being left instead of following the new one.
 */
export function leaveOverlays(then: () => void): void {
  afterHistorySettles(() => {
    const count = openIds(window.history.state).length;
    if (count === 0) {
      then();
      return;
    }
    traverse(-count, "navigation");
    queue.unshift(then);
  });
}

/**
 * The hook every overlay uses: while `open`, Back closes it. `close` is what the overlay
 * does to close itself; it is called only when the person pressed Back (or another
 * overlay's close stepped past this one).
 */
export function useBackToClose(open: boolean, close: () => void): void {
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    let id: string | null = null;
    let cancelled = false;
    let closedByBack = false;
    const onPop = () => {
      if (id === null || overlayEntryIsOpen(id)) return;
      closedByBack = true;
      window.removeEventListener("popstate", onPop);
      closeRef.current();
    };
    whenHistoryIsFree(() => {
      if (cancelled) return;
      id = pushOverlayEntry(undefined, { untilReload: true });
      window.addEventListener("popstate", onPop);
    });
    return () => {
      cancelled = true;
      window.removeEventListener("popstate", onPop);
      // Closed from the UI while our entry is still there: take it (and anything above) out.
      if (id !== null && !closedByBack) popOverlay(id);
    };
  }, [open]);
}
