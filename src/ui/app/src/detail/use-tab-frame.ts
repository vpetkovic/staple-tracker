import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { IssueDetail } from "@/lib/types";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { isIdeaDetail, planRecordOf } from "./plan-record";
import {
  anchorAfterScroll,
  anchorTarget,
  reserveFor,
  restoreAfterResize,
  scrollAfterTabSwitch,
  shrinkReserve,
  type PanelGeometry,
  type ReserveAnchor,
} from "./tab-scroll";
import { onOpenDetailTab, resolveTabIntent, takeArrivalIntent, visibleTabs, type TabIntent, type TabOptions } from "./tabs/registry";

export interface DrawerTabs {
  tab: string;
  onTab: (id: string, identifier: string, tab: string) => void;
}

export function useTabFrame(detail: IssueDetail, drawerTabs?: DrawerTabs) {
  const unified = useUnifiedWorkflow();
  const tabs = useMemo(() => visibleTabs(detail, { unified }), [detail, unified]);
  // A return visit carries its own tab even when the selection ref is a UUID.
  const [initial] = useState(() => {
    const { tabId, ...options } = takeArrivalIntent(detail.issue.identifier) ?? { tabId: drawerTabs?.tab ?? "overview" };
    return resolveTabIntent(tabs, tabId, options);
  });
  const [tab, setTab] = useState(initial?.tabId);
  const [tabIntent, setTabIntent] = useState(() => pendingIntent(initial));
  const clearTabIntent = useCallback(() => setTabIntent(null), []);
  const active = tab && tabs.some(t => t.id === tab) ? tab : (tabs[0]?.id ?? "overview");
  const onTab = drawerTabs?.onTab;
  const label = isIdeaDetail(detail) ? planRecordOf(detail)?.idea.number ?? detail.issue.ideaNumber ?? "Idea" : detail.issue.identifier;
  useLayoutEffect(() => {
    onTab?.(detail.issue.id, label, active);
  }, [onTab, detail.issue.id, label, active]);
  const { sentinelRef, panelsRef, reserve, selectTab: switchTab, holdScroll } = useTabScroll(detail, active, setTab, true);
  const selectTab = useCallback((id: string, options?: TabOptions) => {
    const next = resolveTabIntent(tabs, id, options);
    if (!next) return;
    // A second request for the active tab (e.g. focus the composer) still has work to do.
    setTabIntent(pendingIntent(next));
    if (next.tabId !== active) switchTab(next.tabId);
  }, [tabs, active, switchTab]);
  useEffect(() => onOpenDetailTab(selectTab), [selectTab]);
  const stuck = useStuck(sentinelRef);

  return { sentinelRef, panelsRef, reserve, selectTab, holdScroll, stuck, active, tabs,
    tabIntent: tabIntent?.tabId === active ? tabIntent : null, clearTabIntent };
}

function pendingIntent(intent: TabIntent | null): TabIntent | null {
  return intent && (intent.anchor || intent.lens || intent.focusComment) ? intent : null;
}

/** Restore only beyond a stuck strip. A visible header stays in place on a switch. */
function restoredPosition(stickAt: number | null, saved?: number): number | null {
  return stickAt === null ? null : Math.max(stickAt, saved ?? 0);
}

/** The drawer and record page share one scroll reserve, scoped to the current visit. */
export function useTabScroll(detail: IssueDetail, active: string, setTab: (next: string) => void, remember = false) {
  const saved = useRef<Record<string, number>>({});
  const sentinelRef = useRef<HTMLDivElement>(null);
  const panelsRef = useRef<HTMLDivElement>(null);
  /** The panels' min-height while a stuck switch needs one, else null (tab-scroll.ts). */
  const [reserve, setReserve] = useState<number | null>(null);
  /** Where the reserve is holding the scroll: the stuck point, or a position (tab-scroll.ts). */
  const anchorRef = useRef<ReserveAnchor>({ kind: "at", scrollTop: 0 });
  useReserveRelease(reserve, setReserve, sentinelRef, panelsRef, anchorRef);
  // A new task starts without one. (The panel is also remounted per task; this does not rely on it.)
  useEffect(() => setReserve(null), [detail.issue.id]);
  useEffect(() => {
    saved.current = {};
  }, [detail.issue.id]);
  /** Where the scroll goes once the new tab has rendered, decided when it was chosen. */
  const pendingScroll = useRef<number | null>(null);
  const selectTab = useCallback((next: string) => {
    const sentinel = sentinelRef.current;
    const panels = panelsRef.current;
    const scroller = sentinel ? scrollerOf(sentinel) : null;
    const previous = remember ? saved.current[next] : undefined;
    const target = sentinel && scroller ? restoredPosition(scrollAfterTabSwitch(scroller.scrollTop, stickOffset(sentinel, scroller)), previous) : null;
    if (remember && scroller) saved.current[active] = scroller.scrollTop;
    pendingScroll.current = target;
    const keep = target ?? scroller?.scrollTop ?? 0;
    anchorRef.current = target !== null ? { kind: "stuck" } : { kind: "at", scrollTop: keep };
    if (keep > 0 && scroller && panels) setReserve(reserveFor(keep, panelGeometry(scroller, panels)));
    // A deep return also needs its full reserve while the tab is loading.
    if (target !== null && target === previous) anchorRef.current = { kind: "at", scrollTop: target };
    setTab(next);
  }, [active, remember, setTab]);
  /** The same reserve, for a tab that is about to get shorter without the tab changing: the scroll stays put. */
  const holdScroll = useCallback(() => {
    const sentinel = sentinelRef.current;
    const panels = panelsRef.current;
    const scroller = sentinel ? scrollerOf(sentinel) : null;
    if (!scroller || !panels || scroller.scrollTop <= 0) return;
    anchorRef.current = { kind: "at", scrollTop: scroller.scrollTop };
    setReserve(reserveFor(scroller.scrollTop, panelGeometry(scroller, panels)));
  }, []);
  // Before paint: a stuck strip stays stuck, and the new tab starts right under it.
  useLayoutEffect(() => {
    const target = pendingScroll.current;
    pendingScroll.current = null;
    const scroller = sentinelRef.current ? scrollerOf(sentinelRef.current) : null;
    if (target !== null && scroller) scroller.scrollTop = target;
  }, [active]);

  return { sentinelRef, panelsRef, reserve, selectTab, holdScroll };
}

/** The panel's one scroll container (see IssueDetailPanel). */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  return element.closest<HTMLElement>(".staple-detail-scroll");
}

/** The scroller's scrollTop at which the strip just sticks: where its sentinel sits in the content. */
function stickOffset(sentinel: HTMLElement, scroller: HTMLElement): number {
  return scroller.scrollTop + sentinel.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
}

/**
 * Where the panels sit in the scroller's content, measured now. The tail is measured to the
 * bottom of the content's own box, not from `scrollHeight`: when the content is shorter than
 * the scroller, `scrollHeight` reports the scroller's height instead, and a tail read from it
 * would come out too long by the difference.
 */
function panelGeometry(scroller: HTMLElement, panels: HTMLElement): PanelGeometry {
  const box = panels.getBoundingClientRect();
  const panelsTop = scroller.scrollTop + box.top - scroller.getBoundingClientRect().top;
  // Record panels end at the bottom of their column. The Details rail is beside it.
  if (panels.hasAttribute("data-record-tabpanels")) return { clientHeight: scroller.clientHeight, panelsTop, tail: 0 };
  const content = panels.closest<HTMLElement>("[data-detail-layout]");
  const tail = content ? content.getBoundingClientRect().bottom - box.bottom : scroller.scrollHeight - (panelsTop + box.height);
  return { clientHeight: scroller.clientHeight, panelsTop, tail };
}

/**
 * While a reserve is held: give back what the scroll no longer needs on every scroll, every
 * resize of the scroller (a phone keyboard, a rotated phone, a resized window) and every change
 * in the panels' height (the new tab's data landing), and let go once the active tab's own
 * content covers it. When the scroller grows again and the browser has pulled the scroll back
 * to fit, grow the reserve before paint and put the scroll back where it was being held.
 */
function useReserveRelease(
  reserve: number | null,
  setReserve: (update: number | null | ((current: number | null) => number | null)) => void,
  sentinelRef: RefObject<HTMLElement | null>,
  panelsRef: RefObject<HTMLElement | null>,
  anchorRef: RefObject<ReserveAnchor>,
): void {
  const holding = reserve !== null;
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const scroller = sentinel ? scrollerOf(sentinel) : null;
    const panels = panelsRef.current;
    if (!holding || !sentinel || !scroller || !panels) return;
    const natural = () => panels.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]')?.offsetHeight ?? 0;
    // The scroller's size when last looked at. A scroll event can be the browser clamping the
    // scroll after a resize (it may arrive before or after the ResizeObserver does), so a
    // resize is told apart by the size having changed, not by which event reported it.
    // Only a change of HEIGHT alone (a keyboard, a window made shorter and taller again) puts
    // the scroll back: a change of width reflows the whole task, and a pixel position from
    // the old layout means nothing in the new one.
    let size = { width: scroller.clientWidth, height: scroller.clientHeight };
    const sync = () => {
      const now = { width: scroller.clientWidth, height: scroller.clientHeight };
      const heightOnly = Math.abs(now.width - size.width) <= 0.5 && Math.abs(now.height - size.height) > 0.5;
      size = now;
      const top = scroller.scrollTop;
      const stickAt = stickOffset(sentinel, scroller);
      if (heightOnly) {
        const restore = restoreAfterResize(top, scroller.scrollHeight - now.height, anchorTarget(anchorRef.current, stickAt));
        const grown = restore === null ? 0 : reserveFor(restore, panelGeometry(scroller, panels));
        if (restore !== null && grown > natural()) {
          // Commit the taller reserve now, inside this frame, so the restored scroll fits.
          flushSync(() => setReserve(grown));
          scroller.scrollTop = restore;
          return;
        }
      } else {
        // The reader scrolled (or the task reflowed): hold what is on screen now.
        anchorRef.current = anchorAfterScroll(anchorRef.current, top, stickAt);
      }
      const needed = reserveFor(top, panelGeometry(scroller, panels));
      const covered = natural();
      setReserve((current) => shrinkReserve(current, needed, covered));
    };
    scroller.addEventListener("scroll", sync, { passive: true });
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(sync) : null;
    observer?.observe(scroller);
    // And when the tab's content lands: once it covers the scroll, the reserve goes at once.
    observer?.observe(panels);
    return () => {
      scroller.removeEventListener("scroll", sync);
      observer?.disconnect();
    };
  }, [holding, sentinelRef, panelsRef, anchorRef, setReserve]);
}

/** Whether the element after `sentinel` is stuck: the sentinel has scrolled out of the panel. */
function useStuck(sentinel: RefObject<HTMLElement | null>): boolean {
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const element = sentinel.current;
    const root = element?.closest(".staple-detail-scroll");
    if (!element || !root || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(([entry]) => setStuck(!entry!.isIntersecting && entry!.boundingClientRect.top < (entry!.rootBounds?.top ?? 0) + 1), { root, threshold: 0 });
    observer.observe(element);
    return () => observer.disconnect();
  }, [sentinel]);
  return stuck;
}
