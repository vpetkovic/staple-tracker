/**
 * The record page's frame (STA-810 E2): its tabs, the Details panel's open state, the scroll
 * under the sticky strip, the way back to the drawer and the page's keys. RecordPage.tsx calls
 * this and renders; the state is engineering's, the markup is design's.
 *
 * The keys: D shows or hides Details, 1 to 9 choose a tab, Escape returns to the drawer the page
 * came from. They ask `shouldIgnoreDetailShortcut` (lib/keyboard.ts) first, the predicate the
 * drawer's J/K ask, so a digit typed on the Map tab's canvas is the canvas's (`1` fits the graph)
 * and never switches the tab.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { insideKeyOwningWidget, shouldIgnoreDetailShortcut } from "@/lib/keyboard";
import { withIssue } from "@/lib/issue-url";
import { backToDrawer, recordBehindDrawer, setRecordPageTab, type RecordPageState } from "@/lib/record-page";
import { useSession } from "@/lib/session";
import { statusCategory } from "@/lib/settings";
import type { IssueDetail } from "@/lib/types";
import { isIdeaDetail } from "../plan-record";
import { onOpenDetailTab, openTabOnArrival } from "../tabs/open-tab";
import { PAGE_TAB_OF_DRAWER, visibleTabs } from "../tabs/registry";
import { useTabScroll } from "../use-tab-frame";
import { detailsOpenByDefault, loadDetailsOpen, saveDetailsOpen } from "./details-pref";
import { liveWorkOf } from "./feature-work-model";
import { drawerTabFor, pageTabFor, recordTabs, withWorkCount, type RecordKind } from "./record-model";

export function useRecordPageFrame(detail: IssueDetail, kind: RecordKind, page: RecordPageState) {
  const session = useSession();
  const [details, setDetails] = useState(() => loadDetailsOpen(safeStorage(), detailsOpenByDefault(viewportWidth())));
  const toggleDetails = useCallback(() => {
    setDetails((open) => {
      saveDetailsOpen(safeStorage(), !open);
      return !open;
    });
  }, []);

  const rows = session.issues.data;
  const live = useMemo(() => (kind === "feature" ? liveWorkOf(detail, rows) : null), [kind, detail, rows]);
  const tabs = useMemo(() => (live ? withWorkCount(recordTabs(detail, kind), live, statusCategory) : recordTabs(detail, kind)), [detail, kind, live]);
  const active = pageTabFor(tabs, page.tab);
  // An address naming a tab this record does not have is corrected to the one shown.
  useEffect(() => {
    if (active !== page.tab) setRecordPageTab(active);
  }, [active, page.tab]);

  const { sentinelRef, panelsRef, reserve, selectTab, holdScroll } = useTabScroll(detail, active, setRecordPageTab, true);

  const idea = isIdeaDetail(detail);
  const hub = session.mode === "hub";
  const shown = page.record ?? session.selection;
  const onBackToDrawer = useCallback(() => {
    const drawerTab = drawerTabFor(visibleTabs(detail, { unified: true }), active, idea);
    if (drawerTab) openTabOnArrival(detail.issue.identifier, drawerTab);
    // The address names the record the drawer opens on, whichever the page started from.
    backToDrawer((href) => (shown ? withIssue(href, shown, hub) : href));
  }, [detail, active, idea, shown, hub]);

  // A block on the page asking for a tab (Scaffold's preview on Plan, "Open map", "more in Work") gets the page's tab.
  useEffect(
    () =>
      onOpenDetailTab((asked) => {
        if (recordBehindDrawer(session.selection)) return;
        const tab = PAGE_TAB_OF_DRAWER[asked];
        if (tab && tabs.some((entry) => entry.id === tab)) selectTab(tab);
      }),
    [tabs, selectTab, session.selection],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // Escape from inside the canvas waits for the bubble phase below: the canvas takes it first.
      if (event.key === "Escape" && insideKeyOwningWidget(event.target) && !insideFullscreen(event.target)) return;
      if (shouldIgnoreDetailShortcut(event, { surfaceOpen })) return;
      if (event.target instanceof HTMLElement && event.target.closest("[data-slot='select-trigger'], [data-slot='select-content']")) return;
      if (event.key === "d" || event.key === "D") {
        if (event.shiftKey) return;
        event.preventDefault();
        toggleDetails();
      } else if (event.key === "Escape" && page.fromDrawer) {
        event.preventDefault();
        onBackToDrawer();
      } else if (/^[1-9]$/.test(event.key)) {
        const chosen = tabs[Number(event.key) - 1];
        if (!chosen) return;
        event.preventDefault();
        selectTab(chosen.id);
      }
    };
    /*
     * Escape pressed on the canvas (not in full screen). The canvas listens in the capture
     * phase and stops the event when it uses Escape to clear its selection, so reaching the
     * bubble phase means it had nothing to clear and the page's Escape applies.
     */
    const onEscapeAfterWidget = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !page.fromDrawer || event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!insideKeyOwningWidget(event.target) || insideFullscreen(event.target) || event.isComposing || event.keyCode === 229 || surfaceOpen()) return;
      event.preventDefault();
      onBackToDrawer();
    };
    // Capture: ahead of the layers Radix listens with on the document, which an open surface
    // (checked above, by open state) owns, and a closed one can still hold for a moment.
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keydown", onEscapeAfterWidget);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keydown", onEscapeAfterWidget);
    };
  }, [toggleDetails, onBackToDrawer, page.fromDrawer, tabs, selectTab]);

  return { details, toggleDetails, live, tabs, active, sentinelRef, panelsRef, reserve, selectTab, holdScroll, onBackToDrawer };
}

function insideFullscreen(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-graph-fullscreen]") !== null;
}

/**
 * A dialog, menu, select or popover open over the page owns the keys. Asked by open state, not by
 * presence: the drawer this page widened from is still in the DOM for its closing animation. A
 * tooltip owns nothing: it opens on focus and on hover, and the keys are the page's then too.
 */
function surfaceOpen(): boolean {
  return (
    document.querySelector(
      "[role='dialog'][data-state='open'], [role='alertdialog'][data-state='open'], [role='menu'], [data-slot='dropdown-menu-content'], [data-slot='select-content'], [data-slot='popover-content']",
    ) !== null
  );
}

function safeStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function viewportWidth(): number {
  return typeof window === "undefined" ? 0 : window.innerWidth;
}
