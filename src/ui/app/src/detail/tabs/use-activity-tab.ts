import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { action, ApiError, getEvents, getRevisions } from "@/lib/api";
import { labEnabled } from "@/lib/labs";
import { useSession } from "@/lib/session";
import { WORKLOG_KEY, type DocumentRevision, type RetractedComment } from "@/lib/types";
import { useResource } from "@/lib/useStaple";
import { useCommentDraft } from "../drafts";
import { personActor, useNow } from "../parts";
import { isIdeaDetail } from "../plan-record";
import { buildTimeline, groupActivityDays, type TimelineEntry } from "../timeline";
import { useActivityOrderPref, useTicketViewState, type ActivityOrder, type TicketViewState } from "../view-state";
import { composerCovers, isClear, shouldBringBack } from "./keep-in-view";
import { onOpenDetailTab, type TabIntent } from "./open-tab";
import type { TabProps } from "./registry";
import { commentWrite, restoreCommentWrite, retractCommentWrite } from "./writes";

type Filter = TicketViewState["activity"]["filter"];

export const ACTIVITY_FILTERS = [
  { id: "all", label: "All" },
  { id: "comments", label: "Comments" },
  { id: "status", label: "Status" },
  { id: "docs", label: "Documents and files" },
] as const;

const NONE: readonly RetractedComment[] = [];

export function activityCategory(entry: TimelineEntry): Exclude<Filter, "all"> | null {
  if (entry.kind === "comment") return "comments";
  if (entry.kind === "status") return "status";
  if (entry.document || entry.eventKind === "file_attached" || entry.eventKind === "file_removed") return "docs";
  return null;
}

export interface ActivityProps extends TabProps {
  tabIntent?: TabIntent | null;
  clearTabIntent?: () => void;
}

export function useActivityTab({ detail, workspace, onAuthError, refresh, holdScroll, tabIntent, clearTabIntent }: ActivityProps) {
  const issueId = detail.issue.id;
  const scope = `${workspace}:${issueId}`;
  const [view, update] = useTicketViewState(workspace, issueId);
  const { filter } = view.activity;
  const [order, writeOrder] = useActivityOrderPref();
  const setFilter = (next: Filter) => {
    if (filter === next) return;
    holdScroll?.();
    update({ activity: { filter: next } });
  };
  const setOrder = (next: ActivityOrder) => {
    if (order === next) return;
    holdScroll?.();
    writeOrder(next);
  };

  const ref = detail.issue.identifier;
  const now = useNow();
  const retracted = detail.retracted?.comments ?? NONE;
  const [showRetracted, setShowRetracted] = useState(false);
  // The control is gone once nothing is retracted, so the next retraction hides its comment again.
  if (showRetracted && retracted.length === 0) setShowRetracted(false);

  // Both refetch when the issue changes under us: the panel reloads `detail` on every
  // fingerprint change, and comment count / updatedAt move whenever anything here does.
  const revisionFingerprint = detail.documents.map((doc) => `${doc.key}@${doc.currentRevision}`).join(",");

  const events = useResource(
    signal => getEvents({ ws: workspace, issue: ref }, signal),
    [workspace, ref, detail.issue.updatedAt, detail.comments.length, retracted.length, revisionFingerprint],
    onAuthError,
    scope,
    false,
    { stable: true },
  );

  /**
   * One request per document key. Fine at this scale — an issue has one or two
   * documents — and it is the only source that knows a revision's change summary; the
   * doc_updated event carries it, but not the author, and the revision row carries
   * both when the write came through the CLI.
   */
  const revisions = useResource<Array<DocumentRevision & { key: string }>>(
    async () => {
      const groups = await Promise.all(detail.documents.map(async ({ key }) => {
        const history = await getRevisions({ ws: workspace, ref, key });
        return history.map(rev => ({ ...rev, key }));
      }));
      return groups.flat();
    },
    [workspace, ref, revisionFingerprint],
    onAuthError,
    scope,
    false,
    { stable: true },
  );

  /**
   * `worklogKey` is passed rather than left to `timeline.ts`'s default: that module
   * compiles under the Node tsconfig for `test/`, where `@/*` does not resolve, so it
   * keeps a local literal it cannot check. This file can see the mirror in lib/types,
   * so the value the UI actually renders comes from one place.
   */
  const timeline = useMemo(
    () =>
      buildTimeline({
        comments: showRetracted ? [...detail.comments, ...retracted] : detail.comments,
        events: events.data ?? [],
        revisions: revisions.data ?? [],
        worklogKey: WORKLOG_KEY,
        noun: isIdeaDetail(detail) ? "idea" : "task",
      }),
    [detail, retracted, showRetracted, events.data, revisions.data],
  );
  const counts = useMemo(() => {
    const result = { all: timeline.length, comments: 0, status: 0, docs: 0 };
    for (const entry of timeline) {
      const key = activityCategory(entry);
      if (key) result[key]++;
    }
    return result;
  }, [timeline]);
  const days = useMemo(() => {
    const visible = filter === "all" ? timeline : timeline.filter(entry => activityCategory(entry) === filter);
    return groupActivityDays(visible, { now, order });
  }, [timeline, filter, now, order]);

  const loading = (events.loading && !events.data) || (revisions.loading && !revisions.data);
  const empty = !loading && !events.error && !revisions.error && days.length === 0;
  const onSent = () => {
    refresh();
    events.reload();
  };
  return {
    now, days, counts, filter, setFilter, order, setOrder, loading, empty,
    eventsError: events.error, revisionsError: revisions.error,
    retraction: {
      count: retracted.length,
      shown: showRetracted,
      toggle: () => {
        holdScroll?.();
        setShowRetracted((shown) => !shown);
      },
      ...useCommentRetraction({ workspace, issueId, gated: detail.gate !== null, voided: Boolean(detail.issue.voided), onDone: onSent }),
    },
    composerProps: { workspace, issueId, onSent, tabIntent, clearTabIntent },
  };
}

/**
 * A person's Retract and Restore on a comment, offered while the `retraction` experiment is on
 * in this workspace. Retract asks for a reason first (`pending`); Restore is one click.
 *
 * On a task that has been through a gate, a comment with no key may record its decision. The
 * dialog then says the decision stands (`gateMayStand`) before the write says it was said; the
 * server refuses one that was not warned (`detail.gateHistory`), which shows the warning too.
 */
function useCommentRetraction({ workspace, issueId, gated, voided, onDone }: { workspace: string; issueId: string; gated: boolean; voided: boolean; onDone: () => void }) {
  // Nothing on a voided record is written to until the record itself is restored.
  const enabled = labEnabled(useSession().labs, "retraction", workspace) && !voided;
  const [pending, setPending] = useState<TimelineEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [gateMayStand, setGateMayStand] = useState(false);

  const send = async (write: ReturnType<typeof restoreCommentWrite>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action(write.target, write.payload);
      setPending(null);
      onDone();
    } catch (caught) {
      if (caught instanceof ApiError && caught.detail?.gateHistory === true) setGateMayStand(true);
      else setError(caught instanceof ApiError ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };
  return {
    enabled,
    busy,
    error,
    pending,
    gateMayStand,
    ask: (entry: TimelineEntry) => {
      setError("");
      setGateMayStand(gated && !entry.keyed);
      setPending(entry);
    },
    cancel: () => {
      setError("");
      setPending(null);
    },
    retract: (commentId: string, reason: string) => send(retractCommentWrite(workspace, issueId, commentId, reason, gateMayStand, personActor())),
    restore: (commentId: string) => send(restoreCommentWrite(workspace, issueId, commentId, personActor())),
  };
}

export type CommentRetraction = ReturnType<typeof useActivityTab>["retraction"];

export type ComposerProps = ReturnType<typeof useActivityTab>["composerProps"];

/** Subscribe only the composer to keystrokes, so the entire history stays still. */
export function useCommentComposer({ workspace, issueId, onSent, tabIntent, clearTabIntent }: ComposerProps) {
  const [draft, setDraft, clearDraft] = useCommentDraft(workspace, issueId);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const composer = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  /**
   * Keep the comment box in sight while a phone keyboard opens under it. The keyboard
   * shrinks the viewport AFTER the browser has scrolled the focused box into view, so the
   * detail's scroller gets shorter and the box can end up behind the action bar. The rule
   * for when to move it is in ./keep-in-view.ts: only when the box is actually hidden, and
   * only when the reader was looking at it (not after they scrolled up to read).
   */
  useEffect(() => {
    let wasClear = false;
    const measure = (): boolean | null => {
      const box = composer.current;
      if (!box || !box.contains(document.activeElement)) return null;
      const viewport = window.visualViewport;
      const view = viewport
        ? { top: viewport.offsetTop, bottom: viewport.offsetTop + viewport.height }
        : { top: 0, bottom: window.innerHeight };
      const covers = composerCovers(document);
      return isClear(box.getBoundingClientRect(), view, covers);
    };
    // Scrolling (by the reader or by us) and focusing say where the box is NOW; a resize
    // compares against that.
    const remember = () => {
      const clear = measure();
      if (clear !== null) wasClear = clear;
    };
    const onResize = () => {
      const clear = measure();
      if (clear === null) return;
      if (shouldBringBack(wasClear, clear)) {
        composer.current!.scrollIntoView({ block: "center" });
        wasClear = measure() ?? wasClear;
      } else {
        wasClear = clear;
      }
    };
    const viewport = window.visualViewport;
    document.addEventListener("scroll", remember, { capture: true, passive: true });
    document.addEventListener("focusin", remember);
    viewport?.addEventListener("resize", onResize);
    // One path only: visualViewport where the browser has it, the window otherwise.
    if (!viewport) window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("scroll", remember, { capture: true });
      document.removeEventListener("focusin", remember);
      viewport?.removeEventListener("resize", onResize);
      if (!viewport) window.removeEventListener("resize", onResize);
    };
  }, []);

  const send = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    setError("");
    try {
      // By id: the pane's issue, whatever number it holds now (`lib/write-ref.ts`).
      const write = commentWrite(workspace, issueId, body, personActor());
      await action(write.target, write.payload);
      clearDraft();
      onSent();
    } catch (caught) {
      // AuthError never lands here — the api client hands those to the shell, which
      // swaps the whole page. Everything else is this tab's problem to show.
      setError(caught instanceof ApiError ? caught.message : String(caught));
    } finally {
      setSending(false);
    }
  };

  useEffect(() => {
    if (tabIntent?.tabId !== "activity" || !tabIntent.focusComment) return;
    input.current?.focus();
    clearTabIntent?.();
  }, [tabIntent, clearTabIntent]);

  // An already-mounted composer also receives in-place requests on the record page.
  useEffect(() => onOpenDetailTab((tab, options) => {
    if (tab === "activity" && options?.focusComment && !input.current?.closest('[aria-hidden="true"]')) {
      input.current?.focus();
    }
  }), []);

  return {
    composer, error, sending, send,
    inputProps: {
      ref: input,
      value: draft,
      onChange: (event: ChangeEvent<HTMLInputElement>) => setDraft(event.currentTarget.value),
      onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
          event.preventDefault();
          void send();
        }
      },
    },
    buttonProps: { onClick: () => void send(), disabled: sending || !draft.trim() },
  };
}
