/**
 * Opening a detail tab from anywhere on the page, split out of ./registry.ts so that asking
 * costs nothing: the registry imports every tab, and the rows that ask (a pull request
 * badge, a worklog cue) are on the first screen while the tabs load with the drawer.
 */
/**
 * ─────────────────────────────────────────────────────────────────────────────
 * ONE TAB SENDING THE READER TO ANOTHER.
 *
 * The seam above is about tabs that mind their own business, and it was right to be.
 * But the worklog panel on Overview has an honest "Show all" that must land on the
 * Documents tab with the `worklog` key selected, and nothing in `TabProps` can express
 * that: the active tab is `useState` inside IssueDetailPanel, and Radix unmounts an
 * inactive `TabsContent`, so DocumentsTab is not even mounted to be told.
 *
 * A window event, following `lib/shell-events.ts` verbatim — the file that exists
 * because the palette and the create dialog "cannot simply be handed a prop by the
 * header that now needs to open them". Same shape of problem, same ten-line answer,
 * and no new context. The panel keeps owning its tab state; this only asks.
 *
 * The pinned key is a module variable rather than event detail because the two halves
 * happen in different places: the panel receives the event and switches tabs, and
 * DocumentsTab reads the key in its own lazy `useState` initialiser one render later.
 * Passing it through the event would mean the panel carrying a value it has no use for
 * down to a tab it knows nothing about, which is the coupling this seam was built to
 * avoid. It is consumed on read, so it can never re-pin a later visit to the tab.
 */
const OPEN_TAB = "staple:detail-open-tab";

/** The document key a Documents tab should open on, and the issue it is for (null: whichever mounts next). */
let pendingDocument: { ref: string | null; key: string } | null = null;

/**
 * Ask the detail panel to show `tabId`, optionally pinning a document key on arrival. `ref`
 * ties the key to that issue, so a Documents tab of any other issue drops it unread.
 */
export function openDetailTab(tabId: string, documentKey?: string, ref: string | null = null): void {
  pendingDocument = documentKey ? { ref, key: documentKey } : null;
  window.dispatchEvent(new CustomEvent(OPEN_TAB, { detail: tabId }));
}

/** Subscribe the panel that owns the tab state. Returns the unsubscribe, for useEffect. */
export function onOpenDetailTab(handler: (tabId: string) => void): () => void {
  const listener = (event: Event) => {
    const { detail } = event as CustomEvent<string>;
    if (typeof detail === "string") handler(detail);
  };
  window.addEventListener(OPEN_TAB, listener);
  return () => window.removeEventListener(OPEN_TAB, listener);
}

/**
 * The key a tab was asked to open on for issue `ref`, or null. CONSUMES it whichever issue
 * asks: a reader who later returns to Documents on their own should get their own default,
 * not last week's pin, and a pin meant for one issue must never open another's.
 */
export function takePendingDocumentKey(ref: string): string | null {
  const pending = pendingDocument;
  pendingDocument = null;
  return pending !== null && (pending.ref === null || pending.ref === ref) ? pending.key : null;
}

/**
 * A tab to open on ANOTHER issue once its detail mounts: a goal's evidence citing
 * `ABC-12:plan` opens ABC-12 on its Documents tab with `plan` pinned. The event above cannot
 * do it (the new panel is not mounted when the link is pressed), so the request waits here
 * for the next panel to mount, which takes it if it is for that issue and drops it either
 * way. Evidence on the issue already open is not an arrival: `openDetailTab` switches in place.
 */
let arrival: { ref: string; tabId: string } | null = null;

export function openTabOnArrival(ref: string, tabId: string, documentKey?: string): void {
  arrival = { ref, tabId };
  pendingDocument = documentKey ? { ref, key: documentKey } : null;
}

/** The tab asked for this issue, or null; consumed by whichever panel mounts first. */
export function takeArrivalTab(ref: string): string | null {
  const pending = arrival;
  arrival = null;
  if (pending === null) return null;
  if (pending.ref === ref) return pending.tabId;
  // Another issue mounted first: the request and its pinned document go together.
  if (pendingDocument?.ref === pending.ref) pendingDocument = null;
  return null;
}
