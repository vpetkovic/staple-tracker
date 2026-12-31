import { useSyncExternalStore } from "react";
import { openTabOnArrival } from "@/detail/tabs/open-tab";
import { afterHistorySettles, pushPage, replaceUrl, whenHistoryIsFree } from "./back-to-close";
import { leaving } from "./leave-guard";
import { askRecordPage, bindRecordPage, forgetRecordPage } from "./record-page";
import type { Selection, StapleSession, ViewName } from "./session";
import { PAGES_PARAMS, VIEW_SLUGS, viewFromSlug } from "./session-url";

export interface PageOrigin {
  ws: string;
  ref: string;
  view: ViewName;
  full: boolean;
  issue?: string;
  host?: string;
  hostWs?: string;
  tab?: string;
  selected?: string;
  title?: string;
}
export interface PageRef { ws: string; name: string }
export interface PagesPlace {
  open?: PageRef;
  back?: PageOrigin;
  rev?: number;
  mode?: "history" | "read" | "edit";
  from?: number;
  to?: number;
  query?: string;
}

export function readPagesPlace(search: string): PagesPlace {
  const p = new URLSearchParams(search);
  if (p.get("view") !== "pages") return {};
  const name = p.get("open");
  const query = p.get("pages-q") || undefined;
  if (!name) return { query };
  const ws = p.get("open-ws") || p.get("ws") || "";
  const number = (key: string) => {
    const n = Number(p.get(key));
    return Number.isSafeInteger(n) && n > 0 ? n : undefined;
  };
  const [originWs, ref] = p.get("back")?.split(":") ?? [];
  const [under, tab] = p.get("back-under")?.split("/") ?? [];
  const history = p.get("mode") === "history";
  return {
    open: { ws, name }, query, mode: history ? "history" : "read",
    rev: history ? undefined : number("rev"), from: history ? number("from") : undefined, to: history ? number("to") : undefined,
    back: ref && originWs ? {
      ws: originWs, ref, view: viewFromSlug(p.get("back-view")) ?? "tree", full: p.get("back-full") === "1",
      issue: p.get("back-issue") || undefined, title: p.get("back-title") || undefined,
      host: p.get("back-page") || under, hostWs: p.get("back-page-ws") || undefined,
      tab: p.get("back-tab") || tab, selected: p.get("back-selected") || undefined,
    } : undefined,
  };
}

export function withPagesPlace(href: string, place: PagesPlace): string {
  const url = new URL(href);
  const { open, back, mode, rev, from, to, query } = place;
  // The editor owns a temporary Back entry. Reloading always opens the saved revision.
  const savedMode = mode === "history" ? "history" : "read";
  const words: Record<typeof PAGES_PARAMS[number], string | number | undefined> = {
    open: open?.name, "open-ws": open?.ws, mode: open ? savedMode : undefined, rev,
    from: mode === "history" ? from : undefined, to: mode === "history" ? to : undefined, "pages-q": query,
    back: back && `${back.ws}:${back.ref}`, "back-view": back ? VIEW_SLUGS[back.view] : undefined, "back-full": back?.full ? "1" : undefined,
    "back-under": undefined, "back-title": back?.title, "back-issue": back?.issue,
    "back-page": back?.host, "back-page-ws": back?.hostWs, "back-tab": back?.tab, "back-selected": back?.selected,
  };
  for (const [key, value] of Object.entries(words)) {
    if (value) url.searchParams.set(key, String(value));
    else url.searchParams.delete(key);
  }
  return url.toString();
}

let place = readPagesPlace(typeof location === "undefined" ? "" : location.search);
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function setPagesPlace(next: PagesPlace) {
  place = next;
  for (const listener of listeners) listener();
}
const snapshot = () => place;
export const usePagesPlace = () => useSyncExternalStore(subscribe, snapshot, snapshot);

/** Changing mode replaces this entry. Opening a different page starts a visit without a return address. */
export function goPage(next: PagesPlace, push = "open" in next) {
  const update = () => {
    const target = "open" in next ? { query: place.query, ...next } : { ...place, ...next };
    setPagesPlace(target);
    whenHistoryIsFree(() => {
      if (place !== target || new URLSearchParams(location.search).get("view") !== "pages") return;
      const href = withPagesPlace(location.href, target);
      if (href !== location.href) (push ? pushPage : replaceUrl)(href);
    });
  };
  // Typing in the index leaves the current page (and any unsaved work) in place.
  if ("query" in next && Object.keys(next).length === 1) update();
  else leaving(update);
}

export function visitPages(session: Pick<StapleSession, "view" | "setView" | "close">, next: PagesPlace) {
  leaving(() => {
    // A nested drawer must not fall back to its host while the shell closes it.
    forgetRecordPage();
    if (session.view === "pages") {
      // A same-view command skips the shell's usual selection cleanup.
      session.close();
      goPage({ open: undefined, query: undefined, ...next });
    } else {
      setPagesPlace(next);
      session.setView("pages");
    }
  });
}

// The shell closes old selections when it navigates. Restore the requested record after that step.
let returning: { view: ViewName; land: () => Selection } | undefined;
export function returnToRecord(session: Pick<StapleSession, "open" | "setView">, origin: PageOrigin, pageId: string) {
  leaving(() => {
    const land = () => {
      const issue = origin.issue ?? origin.ref;
      openTabOnArrival(issue, "documents", origin.selected ?? `page:${pageId}`);
      const host = origin.host && !origin.full ? { workspace: origin.hostWs ?? origin.ws, ref: origin.host } : null;
      if (origin.full) askRecordPage("documents");
      else if (host) {
        askRecordPage(origin.tab);
        bindRecordPage(host);
      }
      session.open(origin.ws, issue);
      return host ?? { workspace: origin.ws, ref: issue };
    };
    if (origin.view === "pages") {
      goPage({ back: undefined, mode: "read", rev: undefined, from: undefined, to: undefined });
      whenHistoryIsFree(land);
    } else {
      // The reader can render while the browser is still stepping past the old drawer.
      afterHistorySettles(() => {
        returning = { view: origin.view, land };
        session.setView(origin.view);
      });
    }
  });
}

export function finishPagesNavigation(view: ViewName) {
  if (view === "pages") {
    replaceUrl(withPagesPlace(location.href, place));
    return;
  }
  setPagesPlace({});
  const target = returning;
  returning = undefined;
  if (target?.view === view) return target.land();
}
