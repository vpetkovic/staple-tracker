import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getIssue, type AuthError } from "@/lib/api";
import { isTyping } from "@/lib/keyboard";
import { readState } from "@/lib/page-state";
import { openPageFromDrawer } from "@/lib/record-page";
import { selectionTarget, useSession, type Selection } from "@/lib/session";
import type { IssueDetail } from "@/lib/types";
import { useResource } from "@/lib/useStaple";
import { recordIdentifiers, recordKindOf, recordNoun } from "./record/record-model";
import { useIssueActions } from "./use-issue-actions";
import { useQueueAhead } from "./use-queue-ahead";

export function useIssueDetail(
  selection: Selection,
  onAuthError: (error: AuthError) => void,
  onRecord?: (key: string, record: boolean) => void,
) {
  const session = useSession();

  /**
   * By the issue the selection was pinned to once it loaded, not by the identifier it was
   * opened with: sync can move an open issue off its number, and the number then names
   * another issue (`selectionTarget`).
   */
  const target = selectionTarget(selection);
  const pinnedLoaded = useRef<{ workspace: string; id: string; version: number; detail: IssueDetail } | null>(null);
  const load = useCallback(
    (signal?: AbortSignal) => {
      const hit = pinnedLoaded.current;
      if (hit && hit.workspace === selection.workspace && hit.id === target && hit.version === session.version) {
        pinnedLoaded.current = null;
        return Promise.resolve(hit.detail);
      }
      return getIssue({ ws: selection.workspace, ref: target }, signal).then((loaded) => {
        pinnedLoaded.current = { workspace: selection.workspace, id: loaded.issue.id, version: session.version, detail: loaded };
        return loaded;
      });
    },
    [selection.workspace, target, session.version],
  );
  // The session exposes one hub version. Cross-workspace blockers can also change this detail.
  const resource = useResource(load, [selection.workspace, target, session.version], onAuthError, undefined, false, { stable: true });
  // A ticket that loaded stays when a later re-read fails, under the stale line (lib/page-state.ts).
  const state = readState(resource);

  const detail = resource.data;
  const issue = detail?.issue;
  const { pin } = session;
  useEffect(() => {
    if (issue) pin(selection.workspace, selection.ref, issue.id);
  }, [issue, pin, selection.workspace, selection.ref]);

  // The unified workflow: a feature or a milestone can be shown as its page (lib/record-page.ts).
  const recordKind = onRecord && detail ? recordKindOf(detail) : null;
  useEffect(() => {
    if (onRecord && detail) onRecord(`${selection.workspace}:${selection.ref}`, recordKind !== null);
  }, [onRecord, detail, recordKind, selection.workspace, selection.ref]);
  const openPage = useMemo(() => {
    if (!detail || recordKind === null) return null;
    // Every page opens on Overview (the epic's ruling), whichever tab the drawer was on.
    return () => openPageFromDrawer(undefined, {
      noun: recordNoun(recordKind), title: detail.planRecord?.idea.title ?? detail.issue.title,
      workspace: selection.workspace, refs: [...recordIdentifiers(detail), selection.ref],
    }, selection);
  }, [detail, recordKind, selection]);
  // Cmd or Ctrl+Enter, anywhere in the drawer but a field: the page. The drawer holds the focus
  // (Radix traps it), so a key on the window is a key in the drawer.
  useEffect(() => {
    if (!openPage) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || isTyping(event.target)) return;
      // In the drawer, or nowhere (the page it came back from took the focus with it).
      const target = event.target instanceof Element ? event.target : null;
      if (target !== document.body && !target?.closest("[data-detail-overlay]")) return;
      event.preventDefault();
      openPage();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openPage]);

  // Strict queue: the plan row that has to be taken first, read the way the Queue view reads
  // it. Only fetched when the workspace's policy is strict.
  const queueAhead = useQueueAhead(selection.workspace, detail?.issue.id, onAuthError, session.version);
  const controller = useIssueActions(session.refresh, { queueAhead, workspaces: session.workspaces.map((w) => w.slug) });
  const [requestOpen, setRequestOpen] = useState(false);
  const gateRef = useRef<HTMLDivElement>(null);
  const reviewGate = useCallback(() => {
    const element = gateRef.current;
    if (!element) return;
    element.scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    element.focus({ preventScroll: true });
  }, []);

  return { state, detail, openPage, controller, requestOpen, setRequestOpen, gateRef, reviewGate, mode: session.mode, refresh: session.refresh };
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
