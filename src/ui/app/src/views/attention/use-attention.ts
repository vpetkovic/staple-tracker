/**
 * The Inbox page's data and writes, apart from how they look: its rows (the root's one
 * `/api/attention` read, lib/attention.ts, narrowed to the page's workspace), which of them
 * are new to this browser, what each row's action does, the order the detail drawer walks,
 * and the writes a person makes from here (decide a ticket at their stage or allow it another
 * round, resolve a sync conflict, dismiss a row).
 *
 * The page component renders what this returns and owns nothing else, so the data flow can
 * change without touching the layout and the other way round.
 *
 * NEW ROWS (lib/inbox-seen.ts). Rows this browser had not seen are `fresh` for as long as the
 * page is open, and are marked seen the moment it shows them, so the rail's mark clears while
 * the page still points them out. A row that arrives while the page is open joins them.
 *
 * THE DRAWER WALKS THE INBOX. The page publishes its tickets in row order as the session's
 * visible order, so the drawer's previous and next go down the Inbox; when the open ticket's
 * row leaves (approved, sent back, unblocked), the drawer moves to the next row still listed.
 *
 * A STOPPED RUN IS ONE FACT. Its row here and its "Autopilot stopped" notice
 * (components/autopilot/RunStopNotices.tsx) tell the same thing, so opening the row or
 * dismissing it marks the notice seen too (`rowStopKey`), and so does clearing it. A dismissal
 * marks it only once the server took it: a refused one leaves both where they were.
 *
 * READ AND UNREAD (lib/inbox-cleared.ts). Clearing a row moves it from the page's Unread list
 * to its Cleared list, in this browser only: no write, so nothing to wait for or refuse. The
 * last change can be undone for a few seconds. The drawer walks the list on screen; a row that
 * is cleared under an open ticket leaves the drawer where it is, because nothing was decided.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { openReview } from "@/components/review/SeeWhatChanged";
import { personActor } from "@/detail/parts/person";
import { allowFlowRound, dismissAttention, dismissFlowProposal, recordDecision, resolveCloudConflict } from "@/lib/api";
import { scopeAttention, useAttentionRead } from "@/lib/attention";
import { markInboxCleared, markInboxUnread, useInboxCleared } from "@/lib/inbox-cleared-store";
import { unseenKeys } from "@/lib/inbox-seen";
import { markInboxSeen, useInboxSeen } from "@/lib/inbox-seen-store";
import { describeRefusal, type Refusal } from "@/lib/refusal";
import { groupKeyOfRun, viewRunTarget } from "@/lib/run-link";
import { useRuns } from "@/lib/runs";
import { useSession } from "@/lib/session";
import { markStopsSeen } from "@/lib/stop-seen-store";
import type { AttentionList, AttentionRow, StageDecision } from "@/lib/types";
import type { Resource } from "@/lib/useStaple";
import { afterRowLeft, attentionGo, dismissTarget, inboxOrder, rowStopKey } from "./attention-model";
import { type InboxView, type ReadChange, splitCleared, unreadElsewhere } from "./inbox-model";

export interface AttentionHandlers {
  act: (row: AttentionRow) => void;
  link?: (row: AttentionRow) => void;
  resolve: (row: AttentionRow, take: "local" | "remote") => void;
  /** `note`: why a proposed version is not taken. */
  dismiss: (row: AttentionRow, note?: string) => void;
  /** Record what the person decided of a ticket at their stage. */
  decide?: (row: AttentionRow, decision: StageDecision, note?: string) => void;
  allowRound?: (row: AttentionRow) => void;
  /** Mark rows as read: they move to the Cleared list. Absent, the page offers no read controls. */
  clear?: (rows: readonly AttentionRow[]) => void;
  /** Mark rows as unread: they move back. */
  restore?: (rows: readonly AttentionRow[]) => void;
  /** An answer was recorded under a grouped row: the list re-reads. */
  answered?: () => void;
}

export interface AttentionState {
  /** The rows in the page's scope (every workspace, or the one the page is on). */
  resource: Resource<AttentionList>;
  /** Unread rows waiting in workspaces the page is not showing; 0 on All workspaces. */
  elsewhere: number;
  /** Keys of the rows this browser cleared, in any workspace. */
  cleared: ReadonlySet<string>;
  /** Which of the two lists is on screen; Unread again after a workspace switch. */
  view: InboxView;
  setView: (view: InboxView) => void;
  /** The last clear or restore, while it can still be undone. */
  change: ReadChange | null;
  undo: () => void;
  clearChange: () => void;
  /** Keys of the rows that were new to this browser when the page showed them. */
  fresh: ReadonlySet<string>;
  /** The key of the row a write is running for, or null. */
  busy: string | null;
  /** The last write's refusal, in words, until dismissed or the next write. */
  refusal: Refusal | null;
  clearRefusal: () => void;
  handlers: AttentionHandlers;
}

/**
 * What dismissing a row sends. Dismissing an Overlap row is Proceed anyway (DESIGN-SPEC §4.13):
 * the pair and its exact files go with it, so the decision is recorded and the row stays off.
 */
export function dismissBody(row: AttentionRow, actor?: string): Parameters<typeof dismissAttention>[0] {
  const who = actor ? { actor } : {};
  if (row.kind === "overlap" && row.meta) return { ws: row.workspace, target: row.key, kind: "overlap", overlap: row.meta, ...who };
  return { ws: row.workspace, target: dismissTarget(row), ...who };
}

/** What a decision at a stage sends, judged against the ticket as the row showed it. Sent back at the round cap, it takes the round that needs. */
export function decisionBody(row: AttentionRow, { outcome, back }: StageDecision, note?: string, actor?: string): Parameters<typeof recordDecision>[0] {
  const { atCap, stateVersion } = row.stage!;
  return { ws: row.workspace, ref: row.ref!, outcome, stateVersion, ...(note?.trim() ? { note: note.trim() } : {}), ...(back && atCap ? { allowRound: true } : {}), ...(actor ? { actor } : {}) };
}

/** How long Undo stays, as the page's other notice does. */
const UNDO_MS = 8000;

const seenFor = (row: AttentionRow): void => {
  const key = rowStopKey(row);
  if (key) markStopsSeen([key]);
};

export function useAttention(): AttentionState {
  const session = useSession();
  const runs = useRuns();
  const read = useAttentionRead();
  const scoped = useMemo(() => (read.data ? scopeAttention(read.data, session.ws) : null), [read.data, session.ws]);
  const resource: Resource<AttentionList> = { ...read, data: scoped?.list };
  const [busy, setBusy] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  // New rows: remembered for this visit, seen as soon as they are shown.
  const seen = useInboxSeen();
  const [shownFresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const unseen = useMemo(() => (scoped ? unseenKeys(scoped.list, seen) : []), [scoped, seen]);
  const externalKeys = useMemo(() => new Set(scoped?.list.rows.filter(row => row.incoming).map(row => row.key)), [scoped]);
  useEffect(() => {
    const visible = unseen.filter(key => !externalKeys.has(key));
    if (!visible.length) return;
    setFresh(current => new Set([...current, ...visible]));
    markInboxSeen(visible);
  }, [unseen, externalKeys]);
  // External issues stay unread until their preview opens.
  const fresh = new Set([...shownFresh, ...unseen]);

  const { publishVisibleOrder, selection, open, ws } = session;
  const cleared = useInboxCleared();
  const [shownView, setShownView] = useState<{ ws: string; view: InboxView }>({ ws, view: "unread" });
  const view = shownView.ws === ws ? shownView.view : "unread";
  const [change, setChange] = useState<ReadChange | null>(null);
  useEffect(() => {
    if (!change) return;
    const timer = setTimeout(() => setChange(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [change]);
  const move = (to: InboxView, keys: readonly string[]) => (to === "cleared" ? markInboxCleared(keys) : markInboxUnread(keys));
  const moveRows = (to: InboxView, moved: readonly AttentionRow[]) => {
    // Only what moves, so Undo never touches a row that was already there.
    const keys = moved.filter((row) => cleared.has(row.key) !== (to === "cleared")).map((row) => row.key);
    if (keys.length === 0) return;
    move(to, keys);
    setChange({ to, keys });
  };

  // The drawer walks the list on screen, and moves on when the open ticket's row leaves the Inbox.
  const rows = useMemo(() => scoped?.list.rows ?? [], [scoped]);
  const order = useMemo(() => inboxOrder(splitCleared(rows, cleared)[view]), [rows, cleared, view]);
  const shown = useRef({ ws, rows });
  useEffect(() => {
    publishVisibleOrder(order);
    // A workspace switch narrows the rows; it is a navigation that closes the drawer, not a row leaving.
    const unread = new Set(scoped?.list.failed.map((failure) => failure.workspace));
    const next = shown.current.ws === ws ? afterRowLeft(splitCleared(shown.current.rows, cleared)[view], splitCleared(rows, cleared)[view], selection, unread) : null;
    shown.current = { ws, rows };
    if (next) open(next.workspace, next.ref);
    // Only a new order moves the drawer; opening another ticket by hand does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, order, publishVisibleOrder]);
  useEffect(() => () => publishVisibleOrder([]), [publishVisibleOrder]);

  const write = async (key: string, fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(key);
    setRefusal(null);
    setChange(null);
    try {
      await fn();
      after?.();
      session.refresh();
    } catch (error) {
      setRefusal(describeRefusal(error));
    } finally {
      setBusy(null);
    }
  };

  const handlers: AttentionHandlers = {
    act: (row) => {
      // Behind its source: Review opens the source review on the first ticket behind it (§4.13).
      if (row.kind === "behind_source" && row.ref) {
        const first = row.children?.[0];
        openReview({
          source: { ref: row.ref },
          to: first?.toRevision ?? null,
          ...(first ? { for: [{ ref: first.identifier, workspace: first.workspace ?? row.workspace }] } : {}),
        });
        return;
      }
      const go = attentionGo(row);
      if (go?.to === "issue") session.open(go.workspace, go.ref);
      else if (go?.to === "run") {
        seenFor(row);
        // An overlap's `View run` names a run; when that run works a milestone group, the group is the page.
        const groupKey = row.action.verb === "view_run" ? groupKeyOfRun(runs.groups, go.runId) : null;
        session.openRun(viewRunTarget({ runId: go.runId, groupKey }));
      }
    },
    answered: () => session.refresh(),
    resolve: (row, take) =>
      void write(row.key, () => resolveCloudConflict({ ws: row.workspace, id: row.conflictId!, take, actor: personActor() })),
    decide: (row, decision, note) => void write(row.key, () => recordDecision(decisionBody(row, decision, note, personActor()))),
    allowRound: (row) => void write(row.key, () => allowFlowRound({ ws: row.workspace, ref: row.ref!, actor: personActor() })),
    dismiss: (row, note) =>
      void write(
        row.key,
        () => (row.proposal
          ? dismissFlowProposal({ ws: row.workspace, flow: row.proposal.flowId, proposal: row.proposal.proposalId, note: note?.trim() || undefined, actor: personActor() })
          : dismissAttention(dismissBody(row, personActor()))),
        () => seenFor(row),
      ),
    clear: (moved) => {
      moved.forEach(seenFor);
      moveRows("cleared", moved);
    },
    restore: (moved) => moveRows("unread", moved),
  };

  return {
    resource,
    elsewhere: unreadElsewhere(read.data?.rows ?? [], ws, cleared),
    fresh,
    cleared,
    view,
    setView: (next) => setShownView({ ws, view: next }),
    change,
    undo: () => {
      if (change) move(change.to === "cleared" ? "unread" : "cleared", change.keys);
      setChange(null);
    },
    clearChange: () => setChange(null),
    busy,
    refusal,
    clearRefusal: () => setRefusal(null),
    handlers,
  };
}
