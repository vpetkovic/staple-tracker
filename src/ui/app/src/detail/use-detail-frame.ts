/**
 * THE DETAIL FRAME — what every host of `IssueDetailPanel` does around the panel (STA-810 E2).
 *
 * Two hosts render the panel: the shell's drawer (IssueDetailMount.tsx) and the drawer the
 * graph opens over itself (GraphDetail in views/graph/GraphFullscreen.tsx). They used to differ:
 * the graph's had no J/K, no Back, no focus return and a mode it forgot. Both now take the
 * frame from here, so the panel behaves the same wherever it was opened:
 *
 *   - Previous/Next over the list behind (navigation.ts), from the bar and from J/K, Alt+↑/↓;
 *   - the drawer's own history and Alt+← Back (drawer-history.ts), which keeps the tab the
 *     reader is on across J/K;
 *   - the remembered drawer or full mode, shared live by both hosts, and the presentation;
 *   - focus returning to the row of the ticket shown last (focus-return.ts);
 *   - the dialog's name and a polite announcement of the ticket J/K moved to.
 *
 * Which keys are the frame's is `shouldIgnoreDetailShortcut` (lib/keyboard.ts), the predicate
 * the record page asks too.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { isTyping, shouldIgnoreDetailShortcut } from "@/lib/keyboard";
import type { Selection } from "@/lib/session";
import type { IssueRow } from "@/lib/types";
import { loadMode, otherMode, presentationFor, saveMode, SHEET_BELOW, type DetailMode, type DetailPresentation } from "./drawer";
import { backInDrawer, emptyDrawer, readableDrawerRef, rememberTab, visitDrawer, type DrawerHistory } from "./drawer-history";
import { focusRow } from "./focus-return";
import { neighbours, sameTarget, type NavState, type NavTarget } from "./navigation";
import type { DrawerTabs } from "./use-tab-frame";

/** The dialog's name before a ticket is known, and for any ticket the list cannot name. */
export const DETAIL_FALLBACK_LABEL = "Issue detail";

// ─── Pure parts (unit-tested in use-detail-frame.test.ts) ───────────────────

/** What a key asks of the frame, before asking whether the key is the frame's at all. */
export type DetailKeyAction = "next" | "prev" | "back";

export interface DetailKey {
  readonly key: string;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
}

/**
 * `J` / `K` (Linear's and vim's), `Alt+↓` / `Alt+↑` for anyone a letter is not discoverable to,
 * and `Alt+←` for Back. Bare arrows stay with scrolling: the panel is one scroller and can hold a
 * thousand-row timeline. Command and Control chords belong to the browser.
 */
export function detailKeyAction(event: DetailKey): DetailKeyAction | null {
  if (event.metaKey || event.ctrlKey) return null;
  const { key, altKey: alt } = event;
  if (alt && key === "ArrowLeft") return event.shiftKey ? null : "back";
  if ((!alt && key === "j") || (alt && key === "ArrowDown")) return "next";
  if ((!alt && key === "k") || (alt && key === "ArrowUp")) return "prev";
  return null;
}

/** The list's row for a ticket the detail shows, by number, by pinned id or by its id. */
export function rowFor(
  rows: readonly IssueRow[] | null | undefined,
  target: { workspace: string; ref: string; id?: string } | null,
): IssueRow | null {
  if (!rows || !target) return null;
  return (
    rows.find(
      (row) =>
        row.workspace === target.workspace &&
        (row.issue.identifier === target.ref || row.issue.id === target.ref || (target.id !== undefined && row.issue.id === target.id)),
    ) ?? null
  );
}

/**
 * The dialog's accessible name: `STA-12: Fix the login race` once the list knows the ticket,
 * else "Issue detail".
 *
 * An unpromoted idea keeps the fallback. Its selection can be an internal id that is never a
 * reader-facing label, and the browser tests find its dialog by the stable name
 * (test/ui-issue-link.test.ts). The loaded title only labels the dialog once P1 takes the
 * heading out of the rename button and the panel can be pointed at it.
 */
export function detailLabel(row: IssueRow | null): string {
  if (!row || row.issue.kind === "idea" || !readableDrawerRef(row.issue.identifier ?? "")) return DETAIL_FALLBACK_LABEL;
  return `${row.issue.identifier}: ${row.issue.title}`;
}

/** What a screen reader hears after J/K or Previous/Next: "STA-12, Fix the login race". */
export function navigationAnnouncement(row: IssueRow | null, target: NavTarget): string {
  if (row) return row.issue.identifier ? `${row.issue.identifier}, ${row.issue.title}` : row.issue.title;
  return readableDrawerRef(target.ref) ?? "";
}

// ─── The remembered mode, one value for both hosts ──────────────────────────

/** `window.localStorage` can throw on ACCESS, not just on use, when site data is blocked. */
function safeStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

let rememberedMode: DetailMode | null = null;
const modeListeners = new Set<() => void>();

function readMode(): DetailMode {
  rememberedMode ??= loadMode(safeStorage());
  return rememberedMode;
}

function subscribeMode(listener: () => void): () => void {
  modeListeners.add(listener);
  return () => modeListeners.delete(listener);
}

function rememberMode(next: DetailMode): void {
  rememberedMode = next;
  saveMode(safeStorage(), next);
  for (const listener of modeListeners) listener();
}

/**
 * The mode lives above the panel: the panel is keyed per ticket and remounts on every
 * navigation, so a mode held down there would collapse back to the drawer each time. It is a
 * preference about how the reader works, kept per browser and shared by both hosts.
 */
function useRememberedMode(): DetailMode {
  return useSyncExternalStore(subscribeMode, readMode, () => "drawer");
}

// ─── The viewport, as the sheet rule sees it ────────────────────────────────

/**
 * Below `SHEET_BELOW` or not, asked through `matchMedia` and kept live, so rotating a tablet
 * moves between sheet and drawer.
 */
function readViewportWidth(): number {
  const narrow =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(`(max-width: ${SHEET_BELOW - 1}px)`).matches;
  return narrow ? 0 : Number.POSITIVE_INFINITY;
}

function useViewportWidth(): number {
  const [width, setWidth] = useState(readViewportWidth);
  useEffect(() => {
    const onResize = () => setWidth(readViewportWidth());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return width;
}

// ─── The hook ────────────────────────────────────────────────────────────────

export interface DetailFrameOptions {
  /** The ticket the frame shows, or null while it is closed (or shown as a record page). */
  selection: Selection | null;
  /** The list behind, in screen order (`session.visibleOrder`). */
  order: readonly NavTarget[];
  /** The list's rows, which name the ticket for the dialog and the announcement. */
  rows: readonly IssueRow[] | null | undefined;
  /** The host's navigation primitive (`session.open`, or the graph drawer's own). */
  open: (workspace: string, ref: string) => void;
  /** Pin a reference to the id it loaded as (`session.pin`, or the graph drawer's own). */
  pin: (workspace: string, ref: string, id: string) => void;
  /** A mode that overrides the remembered one for this visit (a record, a drawer over a page). */
  mode?: DetailMode;
}

export interface DetailFrame {
  nav: NavState;
  navigate: (target: NavTarget | null) => void;
  history: DrawerHistory;
  /** The bar's Back control, or undefined when this visit has nothing to go back to. */
  back: { label: string; onClick: () => void } | undefined;
  goBack: () => void;
  /** The panel's tab for this visit and its report of the tab shown. */
  drawerTabs: DrawerTabs | undefined;
  /** The remembered mode (before any override) and its toggle. */
  mode: DetailMode;
  toggleMode: () => void;
  presentation: DetailPresentation;
  /** Spread onto the dialog content. */
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  onEscapeKeyDown: (event: globalThis.KeyboardEvent) => void;
  /** The dialog's accessible name. */
  label: string;
  /** The polite live region's text, and a way to say something there. */
  announcement: string;
  announce: (text: string) => void;
  /** Focus the row of the ticket shown last. True when it took focus. */
  returnFocus: () => boolean;
}

export function useDetailFrame({ selection, order, rows, open, pin, mode: override }: DetailFrameOptions): DetailFrame {
  /*
   * The drawer's history, reconciled before rendering so the keyed panel starts on the right
   * tab. A step taken by Previous/Next carries the tab the reader is on (drawer-history.ts).
   */
  const [saved, setHistory] = useState(emptyDrawer);
  const [carry, setCarry] = useState<{ target: NavTarget; tab: string } | null>(null);
  const carried = carry && sameTarget(carry.target, selection) ? carry.tab : undefined;
  const history = visitDrawer(saved, selection, carried);
  if (history !== saved) {
    setHistory(history);
    if (carry) setCarry(null);
  }
  const onTab = useCallback((id: string, identifier: string, tab: string) => {
    setHistory((current) => rememberTab(current, id, identifier, tab));
  }, []);

  const [announcement, announce] = useState("");
  useEffect(() => {
    if (selection === null) announce("");
  }, [selection]);

  const previous = history.stack.at(-1);
  const goBack = () => {
    if (!previous) return;
    setHistory(backInDrawer(history));
    open(previous.workspace, previous.ref);
    // Keep the original URL and list position even if sync has reassigned its number.
    if (previous.id) pin(previous.workspace, previous.ref, previous.id);
    announce(navigationAnnouncement(rowFor(rows, previous), previous));
  };

  /*
   * PREV/NEXT (R6 / STA-106). `order` is plain data behind a value-equality guard, so an
   * unchanged list on the poll is the same array and this memo sleeps through it.
   */
  const nav = useMemo(() => neighbours(order, selection), [order, selection]);
  const tab = history.current?.tab;
  const navigate = useCallback(
    (target: NavTarget | null) => {
      // The dialog is never closed and reopened: only its selection changes, and the list's
      // highlight follows `session.open` for free.
      if (!target) return;
      if (tab) setCarry({ target, tab });
      open(target.workspace, target.ref);
      announce(navigationAnnouncement(rowFor(rows, target), target));
    },
    [open, rows, tab],
  );

  const remembered = useRememberedMode();
  const toggleMode = useCallback(() => rememberMode(otherMode(readMode())), []);
  const presentation = presentationFor(useViewportWidth(), override ?? remembered);

  /**
   * The keys sit on the dialog content rather than the document: Radix traps focus inside it,
   * so everything typed while the panel is open passes through here, and nothing else does.
   * Whether a key is the frame's at all is the shared predicate's call (lib/keyboard.ts).
   */
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const action = detailKeyAction(event);
    if (!action || (action === "back" && !previous)) return;
    if (shouldIgnoreDetailShortcut(event.nativeEvent, { frame: event.currentTarget })) return;
    // Swallowed even at the ends of the list: a loose `j` falling through to the page would do
    // something else, which is worse than doing nothing.
    event.preventDefault();
    if (action === "back") goBack();
    else navigate(action === "next" ? nav.next : nav.prev);
  };

  /**
   * ESC BELONGS TO THE INNERMOST THING THAT CAN USE IT. Inside a field, Escape is the field's
   * (the title editor reverts its draft); Radix listens on the document and cannot know which of
   * its descendants are editors, so the close is declined there.
   */
  const onEscapeKeyDown = useCallback((event: globalThis.KeyboardEvent) => {
    if (isTyping(event.target)) event.preventDefault();
  }, []);

  // Kept past the close, because the close is what clears the selection and the focus
  // decision runs after it.
  const lastRef = useRef<string | null>(null);
  if (selection) lastRef.current = selection.ref;
  const returnFocus = useCallback(() => focusRow(document, lastRef.current), []);

  const label = detailLabel(rowFor(rows, history.current ?? selection));

  return {
    nav,
    navigate,
    history,
    back: previous && { label: previous.label, onClick: goBack },
    goBack,
    drawerTabs: history.current ? { tab: history.current.tab, onTab } : undefined,
    mode: remembered,
    toggleMode,
    presentation,
    onKeyDown,
    onEscapeKeyDown,
    label,
    announcement,
    announce,
    returnFocus,
  };
}
