/**
 * The task list. One line per task, everything readable without opening it.
 *
 * ── This file is a CONTAINER and nothing else ─────────────────────────────────────────
 *
 * Four tickets converge here and each owns a different layer, which is the only reason
 * several agents could work on it at once:
 *
 *   V2 (STA-87)  — the scroll box and the full-bleed width.
 *   V4 (STA-89)  — what is IN the list: `session.issues` + `applyFilters`.
 *   V5 (STA-97)  — the row and the group headers, now in `components/task-list/`.
 *   R1 (STA-100) — whether there are group headers at all, and publishing what is visible.
 *
 * The scroller lives here rather than in the shell because `position: sticky` resolves
 * against the nearest scrolling ancestor, V5's group headers are sticky, and R1's
 * scroll-into-view measures against the same box. A shell that owned the scrolling would have
 * owned all three decisions on the list's behalf.
 *
 * ── The two empty states are different sentences ──────────────────────────────────────
 *
 * An empty workspace and a filter that excluded everything are DIFFERENT facts, and telling
 * the second as the first is how a filter convinces someone the tracker lost their work.
 * Both of them also have to CLEAR the published visible order, or the detail drawer's
 * prev/next arrows would keep paging a list that is no longer on the page.
 */
import { FolderPlus, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { action, batchAction, dequeueTask, enqueueTask, getInbox, getQueue, getSettings, isRevisionConflict, type AuthError, type BatchOp } from "@/lib/api";
import { RowStatusMenu } from "@/components/task-list/RowStatusMenu";
import { RowNotice } from "@/components/task-list/RowNotice";
import { StatusSubmenu } from "@/components/QueueRowMenu";
import { useRowPlan } from "@/components/task-list/useRowPlan";
import {
  applyRowStatus,
  plainRowRefusal,
  rowStatusChoices,
  rowWriteTarget,
  type RowRefusalWords,
  type RowStatusChoice,
  type StatusChoice,
} from "@/components/task-list/row-status";
import {
  attachRowCues,
  buildRowCueIndex,
  EMPTY_ROW_CUE_INDEX,
  type TaskRow,
} from "@/components/task-list";
import { GuardRefusal } from "@/components/GuardRefusal";
import { QueueRowMenu, queueRowMenuState } from "@/components/QueueRowMenu";
import type { RowMenuControl } from "@/components/task-list/TaskRowLine";
import { buildGateCaptions } from "@/lib/derived-queued";
import { describeRefusal, type Refusal } from "@/lib/refusal";
import { FilterEmptyState } from "@/components/filters/FilterEmptyState";
import { viewIcon } from "@/components/nav/nav-model";
import { EmptyState, EmptyStateAction, LoadingState, ProblemState } from "@/components/plain/States";
import { EMPTY_FILTER_CONTEXT, applyFilterDimensions, projectLabel } from "@/lib/filter-dimensions";
import { hiddenParents, withShowDone } from "@/lib/filters";
import { openCreateIssue, openWorkspaceDialog } from "@/lib/shell-events";
import { placeForAxis } from "./tree/milestone-placement";
import { AutopilotTreeContext, autopilotAncestors, useRunMarks } from "@/lib/runs";
import { canCreateTask, currentWorkspace, useSession } from "@/lib/session";
import { JoinOfferCard } from "@/components/join/JoinOffer";
import type { FlowFigureResponse } from "@/lib/analytics-api";
import { fetchFigure } from "@/lib/figure-link";
import type { InboxRow, IssueStatus, QueueView } from "@/lib/types";
import { FigureStrip } from "./tree/FigureStrip";
import { useResource } from "@/lib/useStaple";
import { unifiedWorkflowOn } from "@/lib/unified-workflow";
import { keepCheckedRows, takeCheckedRows } from "@/lib/tasks-lens-memory";
import { buildPickupIndex, EMPTY_PICKUP_INDEX } from "./tree/pickup-model";
import { rowQueueMenu, type RowQueue } from "./tree/row-queue";
import { TreeGrid } from "./tree/TreeGrid";
import { SelectionBar, SelectionSummary } from "./tree/SelectionBar";
import { batchActor, batchItems, selectedRows, summarize, type BatchSummary } from "./tree/selection-actions";
import { personActor } from "@/detail/parts/person";
import { ViewState } from "./ViewChrome";
import { tasksState } from "./tree/tasks-state";
import { openMilestoneMarker } from "./tree/milestone-marker";
import { hasRecordPage, openRecordPage } from "@/lib/record-page";
import { MineHiddenLine, MineSwitch } from "@/components/members/MineToggle";
import { labEnabled } from "@/lib/labs";
import { VoidedTickets } from "@/components/voided/VoidedSection";
import { useShowVoided } from "@/lib/show-voided";
import { ReviewTasksToggle, useHideReviewTasks, withoutReviewTasks } from "@/components/review/ReviewTasksToggle";
import { isReviewTask } from "@/components/review/review-task";
import { useFilterLeadSlot } from "@/lib/filter-lead-slot";
import { applyMine, otherMembersRule, useMembersCache, useMineReason, useMineToggle } from "@/lib/members";

export function TreeView({ onAuthError }: { onAuthError: (error: AuthError) => void }) {
  const session = useSession();
  const joinSlug = currentWorkspace(session)?.slug ?? "";
  const { mode, selection, filters, filterContext, groupBy, sort, publishVisibleOrder } = session;

  /**
   * THE SELECTED ROWS — TreeGrid's set of issue ids (Space, Shift+Arrow, Escape), held here so
   * the selection's actions can act on it and a row's `⋯` menu can add it ("Select").
   */
  const unified = unifiedWorkflowOn(session.labs);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => (unified ? takeCheckedRows(session.ws) : new Set()));
  /**
   * While the unified workflow is on, the rows checked here wait for the list's return from the
   * Graph lens (lib/tasks-lens-memory.ts); App forgets them on any other navigation.
   */
  const leaving = useRef({ unified, ws: session.ws, selected });
  leaving.current = { unified, ws: session.ws, selected };
  useEffect(
    () => () => {
      if (leaving.current.unified) keepCheckedRows(leaving.current.ws, leaving.current.selected);
    },
    [],
  );
  const toggleSelected = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  /**
   * THE PICKUP PLAN, JOINED ONTO THE ROWS — R4c (STA-188).
   *
   * `/api/issues` reserves `pickupState`, `queuePosition` and `planPosition` and does not
   * send them, so the cues are joined in the browser against `GET /api/queue` — the one
   * view R2c publishes. THREE CHOICES, the same three `/api/inbox` above makes:
   *
   *  1. FETCHED ONLY IN THE UNGROUPED SHAPE. The cues are an ungrouped-view affordance
   *     (STA-188 is explicit, and STA-160's criterion says "ungrouped rows"), so the loader
   *     short-circuits to `null` everywhere else and the grouped views cost nothing and
   *     change not one element.
   *  2. FETCHED UNFILTERED. The queue is an ORDER-AND-ELIGIBILITY ORACLE; membership stays
   *     `applyFilterDimensions`. Narrowing both would let a row survive the filter and then
   *     be missing from the oracle.
   *  3. REFETCHED ON `session.version` — the existing 1.5s fingerprint, so a reorder or a
   *     claim taken by another agent moves the number within a poll rather than on reload.
   *
   * `all: true` because the LIST may be showing resolved work: a done row must be able to
   * say the queue calls it resolved rather than fall through to "unqueued".
   *
   * ONE WORKSPACE AT A TIME. `/api/queue` answers for a single workspace — a plan is a
   * per-workspace sequence and there is no cross-workspace order to ask for — while
   * `/api/issues` in hub mode returns every workspace at once. So the cues are off in hub
   * mode until a workspace is chosen: the alternative is joining one workspace's plan onto
   * another's rows and captioning all of them "unqueued", which is not a partial answer but
   * the wrong one.
   */
  const wantQueue = mode !== "hub" || session.ws !== "";
  const wantCues = groupBy === "none" && wantQueue;
  /*
   * THE FETCH IS WIDER THAN THE CUES, and choice (1) above is now about the CUES only.
   *
   * The row menu (components/QueueRowMenu.tsx) can put a task into the plan from any shape
   * of this list, and to do that it needs two things the plan alone carries: `revision`, the
   * CAS every queue write is checked against, and `entries`, which is what "is this already
   * queued" means. Neither is derivable from a row. So the request is made whenever a
   * workspace is in view — one request per fingerprint change, the bargain `/api/settings`
   * and `/api/milestones` already make — while `wantCues` still gates the JOIN, so a grouped
   * view renders exactly the elements it rendered before.
   */
  const queue = useResource<QueueView | null>(
    () => (wantQueue ? getQueue({ ws: session.ws || undefined, all: true }) : Promise.resolve(null)),
    [wantQueue, session.ws, session.version],
    onAuthError,
    undefined,
    false,
    { stable: true },
  );

  /**
   * CHANGING A TASK'S STATUS FROM ITS ROW — the desktop row's quick action, `S` on a focused
   * row, and the "Change status" submenu of the row's `⋯` (the keyboard's and a finger's way).
   *
   * THE ROW'S WORKSPACE, twice over. The choices are that workspace's own statuses (read on
   * first open and kept), not the page's: in All workspaces the page's vocabulary can offer a
   * status the row's workspace does not have. And the write goes to that workspace
   * (`applyRowStatus` → `rowWriteTarget`), never the page's scope.
   *
   * A REFUSAL IS SHOWN AT THE ROW, in plain words, with the fix when there is one ("Assign
   * me"), and it is cleared by the next thing the reader does. It used to go to the banner at
   * the top of the scrolled list, where nobody looking at the row could see it.
   */
  const desk = useRowPlan().layout === "line";
  const [statusBusy, setStatusBusy] = useState(false);
  const [vocabularies, setVocabularies] = useState<Record<string, StatusChoice[] | "loading" | "failed">>({});
  const loadVocabulary = useCallback((ws: string) => {
    setVocabularies((current) => {
      if (current[ws] !== undefined && current[ws] !== "failed") return current;
      getSettings({ ws }).then(
        (settings) =>
          setVocabularies((now) => ({
            ...now,
            [ws]: settings.statuses.map((status) => ({ id: status.id, label: status.label, category: status.category })),
          })),
        () => setVocabularies((now) => ({ ...now, [ws]: "failed" })),
      );
      return { ...current, [ws]: "loading" };
    });
  }, []);
  const choicesFor = useCallback(
    (row: TaskRow): RowStatusChoice[] | null => {
      const vocabulary = vocabularies[row.workspace];
      if (vocabulary === undefined || vocabulary === "loading") return null;
      if (vocabulary === "failed") return [];
      return rowStatusChoices(vocabulary, row.issue.status);
    },
    [vocabularies],
  );

  const [notice, setNotice] = useState<RowNoticeState | null>(null);
  const changeStatus = useCallback(
    async (row: TaskRow, status: string, label: string) => {
      setNotice(null);
      setQueueRefusal(null);
      setStatusBusy(true);
      try {
        await applyRowStatus(row, status, (target, payload) =>
          action(target, { type: "status", status: payload.status as IssueStatus }),
        );
        session.refresh();
      } catch (error) {
        setNotice({ key: row.issue.id, row, status, label, words: plainRowRefusal(describeRefusal(error), { label }) });
      } finally {
        setStatusBusy(false);
      }
    },
    [session],
  );
  const assignAndRetry = useCallback(
    async (state: RowNoticeState) => {
      const name = askName();
      if (!name) return;
      setStatusBusy(true);
      try {
        await action(rowWriteTarget(state.row), { type: "assignee", assignee: name });
      } catch (error) {
        setNotice({ ...state, words: { sentence: plainRowRefusal(describeRefusal(error), state).sentence, needsAssignee: false } });
        setStatusBusy(false);
        return;
      }
      setStatusBusy(false);
      await changeStatus(state.row, state.status, state.label);
    },
    [changeStatus],
  );
  const rowStatusMenu = useCallback(
    (row: TaskRow, trigger: ReactNode, control: RowMenuControl) => (
      <RowStatusMenu
        trigger={trigger}
        identifier={row.issue.identifier}
        choices={choicesFor(row)}
        disabled={statusBusy}
        open={control.open}
        workspace={row.workspace}
        loadVocabulary={loadVocabulary}
        onOpenChange={control.onOpenChange}
        onPick={(status, label) => void changeStatus(row, status, label)}
      />
    ),
    [choicesFor, statusBusy, loadVocabulary, changeStatus],
  );
  const rowNotice = useCallback(
    (row: TaskRow) =>
      notice && !row.ghost && notice.key === row.issue.id ? (
        <RowNotice
          identifier={row.issue.identifier}
          sentence={notice.words.sentence}
          needsAssignee={notice.words.needsAssignee}
          busy={statusBusy}
          onAssign={() => void assignAndRetry(notice)}
          onOpen={() => {
            setNotice(null);
            session.open(row.workspace, row.issue.identifier);
          }}
          onDismiss={() => setNotice(null)}
        />
      ) : null,
    [notice, statusBusy, assignAndRetry, session],
  );

  /**
   * THE ROW MENU'S WRITES — the `⋯` slot, wired to the queue.
   *
   * Every one of them is the SAME `POST /api/queue/…` the Queue view sends, carrying the
   * same `baseRevision`. There is no second write path and no optimistic local plan: the
   * answer is a whole `QueueView`, and rather than hold a copy of it here the view simply
   * re-reads — `session.refresh()` bumps the fingerprint every surface on the page polls on,
   * so the row's cue, the queue tab and this menu's own "is it queued" all move together.
   *
   * A refusal is surfaced through the same `describeRefusal` sentence the Queue view uses.
   * It is put in the session's guard channel rather than swallowed: a menu item that appears
   * to do nothing is worse than one that says it was refused.
   */
  const [queueBusy, setQueueBusy] = useState(false);
  const [queueRefusal, setQueueRefusal] = useState<Refusal | null>(null);
  const queueRevision = queue.data?.revision;
  const queueReload = queue.reload;
  const queueWrite = useCallback(
    async (run: (baseRevision: number) => Promise<unknown>) => {
      if (queueRevision === undefined) return;
      setNotice(null);
      setQueueRefusal(null);
      setQueueBusy(true);
      try {
        await run(queueRevision);
        /*
         * ONE refetch, not two. `session.refresh()` bumps the fingerprint this resource
         * already lists in its deps, so the read that follows is the same read
         * `queue.reload()` would force — calling both was a second request for one write.
         */
        session.refresh();
      } catch (error) {
        /*
         * A CONFLICT IS NOT A REFUSAL, and saying so is the difference between "somebody
         * else moved the plan, here it is again" and "the server said no". The Queue view
         * makes the same distinction and offers Retry; the tree has no order of its own to
         * retry, so it re-reads and says what happened.
         */
        if (isRevisionConflict(error)) queueReload();
        setQueueRefusal(describeRefusal(error));
      } finally {
        setQueueBusy(false);
      }
    },
    [queueRevision, queueReload, session],
  );

  /**
   * "Is this identifier in the plan", as a SET rather than a scan.
   *
   * `queueRowMenuState` is called once per rendered row and the tree is not virtualised, so
   * the `entries.some(...)` it used to do was O(rows × entries) — 15k string comparisons per
   * render on a 300-row list with a 50-entry plan, every 1.5s poll.
   */
  const queuedIds = useMemo(
    () => new Set((queue.data?.entries ?? []).map((entry) => entry.identifier)),
    [queue.data],
  );

  /**
   * ALL WORKSPACES: THE ROW QUEUES INTO ITS OWN WORKSPACE.
   *
   * There is no cross-workspace plan to read here (see the note on `wantQueue`), but every
   * row knows which workspace it lives in, and that workspace's plan is one request away. So
   * instead of a menu of greyed-out queue actions, opening the menu reads the row's own
   * workspace plan, and the actions write to it. Read on every open, not polled: the list
   * can hold rows from many workspaces and only the one being acted on needs a plan.
   */
  const [rowQueues, setRowQueues] = useState<Record<string, RowQueue>>({});
  const loadRowQueue = useCallback(
    (ws: string) => {
      setRowQueues((current) => ({ ...current, [ws]: { kind: "loading" } }));
      getQueue({ ws, all: true }).then(
        (view) => setRowQueues((current) => ({ ...current, [ws]: { kind: "ready", view } })),
        (error: unknown) =>
          setRowQueues((current) => ({ ...current, [ws]: { kind: "failed", refusal: describeRefusal(error) } })),
      );
    },
    [],
  );
  const rowQueueWrite = useCallback(
    async (ws: string, run: (baseRevision: number) => Promise<unknown>) => {
      const { revision } = rowQueueMenu(rowQueues[ws], ws);
      if (revision === null) return;
      setNotice(null);
      setQueueRefusal(null);
      setQueueBusy(true);
      try {
        await run(revision);
        session.refresh();
      } catch (error) {
        setQueueRefusal(describeRefusal(error));
      } finally {
        setQueueBusy(false);
        loadRowQueue(ws);
      }
    },
    [rowQueues, loadRowQueue, session],
  );

  /** The `⋯` menu's "Change status" submenu, on the desk only: the phone menu is unchanged. */
  const statusSubmenu = useCallback(
    (row: TaskRow) =>
      desk && !row.ghost ? (
        <StatusSubmenu
          choices={choicesFor(row)}
          disabled={statusBusy}
          onOpen={() => loadVocabulary(row.workspace)}
          onPick={(status, label) => void changeStatus(row, status, label)}
        />
      ) : undefined,
    [desk, choicesFor, statusBusy, loadVocabulary, changeStatus],
  );

  const rowActionsMenu = useCallback(
    (row: TaskRow, trigger: ReactNode, control?: RowMenuControl) => {
      const ref = row.issue.identifier;
      if (!wantQueue) {
        const ws = row.workspace;
        const menu = rowQueueMenu(rowQueues[ws], ws);
        return (
          <QueueRowMenu
            trigger={trigger}
            open={control?.open}
            onOpenChange={control?.onOpenChange}
            loadQueue={loadRowQueue}
            identifier={ref}
            queueWorkspace={ws}
            state={queueRowMenuState(row, menu.planIds)}
            disabled={queueBusy || menu.revision === null}
            disabledReason={menu.reason}
            onOpen={() => session.open(ws, ref)}
            onQueueNext={() => void rowQueueWrite(ws, (baseRevision) => enqueueTask({ ws, ref: row.issue.id, at: 1, baseRevision }))}
            onQueueLast={() => void rowQueueWrite(ws, (baseRevision) => enqueueTask({ ws, ref: row.issue.id, baseRevision }))}
            onDequeue={() => void rowQueueWrite(ws, (baseRevision) => dequeueTask({ ws, ref: row.issue.id, baseRevision }))}
            statusSubmenu={statusSubmenu(row)}
            selected={selected.has(row.issue.id)}
            onToggleSelect={row.ghost ? undefined : () => toggleSelected(row.issue.id)}
          />
        );
      }
      const ws = session.ws || undefined;
      return (
        <QueueRowMenu
          trigger={trigger}
          open={control?.open}
          onOpenChange={control?.onOpenChange}
          identifier={ref}
          state={queueRowMenuState(row, queuedIds)}
          disabled={queueBusy || queueRevision === undefined}
          onOpen={() => session.open(row.workspace, ref)}
          onQueueNext={() =>
            void queueWrite((baseRevision) => enqueueTask({ ws, ref: row.issue.id, at: 1, baseRevision }))
          }
          onQueueLast={() => void queueWrite((baseRevision) => enqueueTask({ ws, ref: row.issue.id, baseRevision }))}
          onDequeue={() => void queueWrite((baseRevision) => dequeueTask({ ws, ref: row.issue.id, baseRevision }))}
          statusSubmenu={statusSubmenu(row)}
          selected={selected.has(row.issue.id)}
          onToggleSelect={row.ghost ? undefined : () => toggleSelected(row.issue.id)}
        />
      );
    },
    [wantQueue, rowQueues, loadRowQueue, rowQueueWrite, queuedIds, queueBusy, queueRevision, queueWrite, session, statusSubmenu, selected, toggleSelected],
  );

  /**
   * Milestone TITLES, from the list App already fetches for the filter menu (`filterContext`).
   * No second request: the marker needs a name for its tooltip and `/api/milestones` is
   * already on the page once per poll.
   */
  const milestoneTitles = useMemo(
    () => new Map(filterContext.milestones.map((milestone) => [milestone.identifier, milestone.title])),
    [filterContext.milestones],
  );

  /**
   * MINE / ALL, in a shared workspace: the member list, read here so the
   * "Next" cue below follows the same member rule `queue next` does. See `mineSplit`.
   */
  const membersWs = session.mode === "hub" && session.ws === "" ? undefined : session.ws;
  const members = useMembersCache(membersWs, session.version, onAuthError as (error: Error) => void);
  /** Another member's ticket is never "Next" here, in Mine or in All: `queue next` skips it. */
  const isOtherMembers = useMemo(() => otherMembersRule(members, session.issues.data), [members, session.issues.data]);
  /**
   * The unified workflow's straight-to-the-page open (Cmd/Ctrl+Enter on a feature or a milestone,
   * a "Part of" link naming one). A parent the list does not hold is looked up in the page's rows;
   * one that is not a feature or a milestone opens the drawer, as it always did.
   */
  const rowsForKinds = session.issues.data;
  const openPageOf = useCallback(
    (workspace: string, identifier: string, kind: string | null) => {
      const issue = rowsForKinds?.find(row => row.workspace === workspace && row.issue.identifier === identifier)?.issue;
      const known = kind ?? issue?.kind;
      if (known && hasRecordPage(known)) openRecordPage(session, workspace, identifier, {
        crumb: issue ? { noun: known === "milestone" ? "Milestones" : "Features", title: issue.title } : null,
      });
      else session.open(workspace, identifier);
    },
    [rowsForKinds, session],
  );

  const cueIndex = useMemo(
    () => (wantCues && queue.data ? buildRowCueIndex(queue.data, milestoneTitles, isOtherMembers) : EMPTY_ROW_CUE_INDEX),
    [wantCues, queue.data, milestoneTitles, isOtherMembers],
  );

  /**
   * The join, ONCE, over the UNFILTERED list — before `applyFilterDimensions` rather than
   * after, so the rollup source and the filtered rows carry the same cues and a ghost's real
   * row cannot disagree with the copy of itself drawn in another bucket.
   *
   * `attachRowCues` returns the SAME array when the index is empty, so a grouped view (or a
   * page whose queue has not landed) pays nothing and re-renders nothing.
   */
  const all = useMemo(
    // Then milestones become the top of the tree (views/tree/milestone-placement.ts), except
    // on the axes that are already sections: by epic, and by horizon.
    () => placeForAxis(attachRowCues(session.issues.data ?? [], cueIndex), groupBy),
    [session.issues.data, cueIndex, groupBy],
  );
  /*
   * R4b (STA-187). `applyFilterDimensions` is `applyFilters` plus the three dimensions that
   * need served facts the row does not carry — pickup state, milestone membership, epic. It
   * runs the V4 predicate first and narrows what survived, so nothing V4 argued changes and
   * the two registries never have to know about each other.
   */
  /**
   * Which folded rows hide a ticket a live autopilot run is working, over `all`: the parent
   * links as this list nests them, milestone placement included (lib/runs.ts).
   */
  /** Group: Project names each section as the Project filter names its chip. Only on that axis. */
  const projects = filterContext.projects;
  const projectSection = useMemo(
    () => (groupBy === "project" ? (id: string) => projectLabel({ ...EMPTY_FILTER_CONTEXT, projects }, id) : undefined),
    [groupBy, projects],
  );
  const { claimed } = useRunMarks();
  const autopilotTree = useMemo(() => autopilotAncestors(all, claimed), [all, claimed]);

  /**
   * TASKS OPENED FROM A FIGURE (`session.figure`, lib/figure-link.ts): its tickets as the server
   * answers them, once per link, so the list stays what the strip above it says it is while a person
   * works through it. The choices below that narrow a person's own list leave these whole.
   */
  const figureLink = session.figure ?? null;
  const figure = useResource<FlowFigureResponse | null>(() => (figureLink === null ? Promise.resolve(null) : fetchFigure(figureLink)), [figureLink], onAuthError, figureLink ?? "");
  const behind = figureLink === null ? undefined : figure.data?.tickets;
  const pool = useMemo(() => {
    if (figureLink === null) return all;
    const refs = new Set(behind);
    return all.filter((row) => refs.has(row.issue.identifier));
  }, [all, figureLink, behind]);

  const filtered = useMemo(
    () => applyFilterDimensions(pool, filters, filterContext),
    [pool, filters, filterContext],
  );

  /**
   * MINE / ALL, in a shared workspace. Applied after every filter, as one more narrowing: Mine
   * leaves out the rows assigned to ANOTHER member, and says how many. Drawn, and applied, only
   * while Mine has a reason (`mineHasReason`, lib/members.ts — the quick filters ask the same):
   * one member, a team where nobody else holds a task, a workspace with no member list on this
   * machine, and All workspaces (each workspace has its own members) get no switch and lose
   * nothing, whatever this browser remembers.
   */
  /**
   * REVIEW TICKETS, which Staple files to check a ticket against a source's new revision, can be
   * left out of the list. Only where coordination is on and some are listed (progressive disclosure).
   */
  const [hideReview, setHideReview] = useHideReviewTasks(session.ws);
  const showVoided = useShowVoided();
  const reviewCount = useMemo(
    () => (labEnabled(session.labs, "coordination", session.ws) ? filtered.filter((row) => isReviewTask(row.issue)).length : 0),
    [filtered, session.labs, session.ws],
  );
  const listed = useMemo(() => withoutReviewTasks(filtered, hideReview && reviewCount > 0 && figureLink === null).rows, [filtered, hideReview, reviewCount, figureLink]);

  const [mine, setMine] = useMineToggle(session.ws);
  const mineReason = useMineReason(members, session.issues.data, filters.showDone) && figureLink === null;
  // The switch leads the filter line: the desk's Toolbar, or the phone's quick-filter strip.
  const mineSlot = useFilterLeadSlot();
  const mineSplit = useMemo(() => applyMine(members, mineReason, mine, listed), [members, mineReason, mine, listed]);
  const rows = mineSplit ? mineSplit.mine : listed;

  /**
   * Children whose parent a filter removed — V4's seam for V5's breadcrumb chip, and the
   * input to O8's ghosts.
   *
   * Computed from the FULLY filtered `rows`, which is what keeps the ghost rules true for
   * the new dimensions for free: an epic removed by a milestone filter is a parent that is
   * in `all` and not in `rows`, which is the only thing this function and `buildGroups` ever
   * ask about a missing parent.
   */
  const orphanedBy = useMemo(() => hiddenParents(rows, all), [rows, all]);

  /**
   * PICKUP ORDER COMES FROM THE SERVER — V5 (STA-111).
   *
   * `/api/inbox` is the one definition of "ready", and it is dependency-aware in a way no
   * amount of client-side status inspection could reproduce. This fetches it and hands the
   * tree an index; the tree never decides readiness for itself.
   *
   * THREE DELIBERATE CHOICES HERE:
   *
   *  1. FETCHED ONLY IN PICKUP MODE. The loader short-circuits to `[]` in the other two, so
   *     the default view does not pay for an endpoint it never reads. `wantPickup` is in the
   *     deps, so switching the selector fetches immediately rather than at the next poll.
   *
   *  2. FETCHED UNFILTERED — no `assignee` argument, even when a filter has one. The inbox
   *     is used purely as an ORDER-AND-SECTION ORACLE; membership stays `applyFilters`.
   *     Narrowing both would mean a row could survive the filter and then be missing from
   *     the oracle, which is the one way this design could still drop a row.
   *
   *  3. REFETCHED ON `session.version`, the same 1.5s fingerprint every other read uses, so
   *     a claim taken by another agent moves the ticket from Up next to In flight within a
   *     poll rather than on a reload.
   */
  const wantPickup = groupBy === "pickup";
  const inbox = useResource<InboxRow[]>(
    () => (wantPickup ? getInbox() : Promise.resolve([])),
    [wantPickup, session.version],
    onAuthError,
  );

  const pickup = useMemo(
    () => (wantPickup && inbox.data ? buildPickupIndex(inbox.data) : EMPTY_PICKUP_INDEX),
    [wantPickup, inbox.data],
  );

  /**
   * The gate captions — Q2 (STA-144).
   *
   * Built from `rows`, the SAME `/api/issues` payload the list is drawn from, and in
   * every grouping mode rather than only in pickup order: a parked epic says "awaiting
   * VP" wherever you meet it. No second fetch — `gate` and `queuedBy` ride on those
   * rows already.
   *
   * Once per fetch rather than once per row per poll, the same bargain
   * `buildPickupIndex` makes one hook up.
   */
  const captions = useMemo(() => buildGateCaptions(rows), [rows]);

  /**
   * ACTING ON THE SELECTION — Queue, Set priority, Add label, Cancel (views/tree/selection-actions.ts).
   *
   * The action goes to the selected rows this list shows, in screen order, each to its own
   * workspace, through `POST /api/batch`: every row is written on its own with the single-row
   * write, so a row the store refuses is named in the answer and the others still change. The
   * answer stays on screen until it is dismissed; the selection stays too, for the next action.
   */
  const chosen = useMemo(() => selectedRows(rows, selected, session.visibleOrder), [rows, selected, session.visibleOrder]);
  /*
   * A selected row the list stops showing (cancelled under "Done hidden", filtered away) leaves
   * the selection, so it can neither hold the selection invisibly nor come back selected later.
   */
  useEffect(() => {
    const shown = new Set(rows.map((row) => row.issue.id));
    setSelected((prev) => ([...prev].every((id) => shown.has(id)) ? prev : new Set([...prev].filter((id) => shown.has(id)))));
  }, [rows]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [summary, setSummary] = useState<BatchSummary | null>(null);
  const actOnSelection = useCallback(
    async (op: BatchOp) => {
      if (chosen.length === 0) return;
      setSummary(null);
      setNotice(null);
      setQueueRefusal(null);
      setBatchBusy(true);
      try {
        const result = await batchAction(batchItems(chosen), op, batchActor(op, personActor()));
        setSummary(summarize(op, result));
        session.refresh();
      } catch (error) {
        setQueueRefusal(describeRefusal(error));
      } finally {
        setBatchBusy(false);
      }
    },
    [chosen, session],
  );

  /**
   * Nothing on screen means nothing to navigate. TreeGrid publishes its own order and clears
   * it when it unmounts, but it never mounts at all in the loading and empty states — and
   * those are exactly the states where a stale order would be most confusing, because the
   * drawer can still be open over an empty list.
   */
  useEffect(() => {
    if (rows.length === 0) publishVisibleOrder([]);
  }, [rows.length, publishVisibleOrder]);

  return (
    <div className="flex h-full flex-col">
      {figureLink === null ? null : <FigureStrip figure={figure.data ?? undefined} onClose={() => session.closeFigure?.()} />}
      {/*
        The selection's actions and their answer, above the scroller rather than in it, so they
        stay in reach wherever the list is scrolled and never sit under a sticky group header.
      */}
      {chosen.length > 0 ? (
        <SelectionBar rows={chosen} busy={batchBusy} onAct={(op) => void actOnSelection(op)} onClear={() => setSelected(new Set())} />
      ) : null}
      {summary ? (
        <div className="max-h-[40vh] shrink-0 overflow-y-auto pb-1">
          <SelectionSummary summary={summary} onDismiss={() => setSummary(null)} />
        </div>
      ) : null}
      {showVoided ? <VoidedTickets onAuthError={onAuthError} /> : null}
      {/* Mine | All, portalled to lead the page's filter line (lib/filter-lead-slot.ts). */}
      {mineReason && mineSlot ? createPortal(<MineSwitch mine={mine} onChange={setMine} hidden={mineSplit?.hidden ?? []} />, mineSlot) : null}
      <div className="scrollbar-auto-hide empty-host min-h-0 flex-1 overflow-y-auto">
        {/*
          A queue write refused from the row menu. It renders HERE rather than over the row,
          because the refusal is about the plan rather than about the task, and the row it came
          from may have been filtered away by the time the answer lands.
        */}
        <ReviewTasksToggle count={reviewCount} hide={hideReview} onChange={setHideReview} />
        {queueRefusal ? (
          <div className="px-4 pt-3">
            <GuardRefusal refusal={queueRefusal} onDismiss={() => setQueueRefusal(null)} />
          </div>
        ) : null}
        {/*
          "Join the shared workspace", for a clone whose committed manifest names a sync
          service this computer is not connected to, and the one-time banner after joining. Above
          the list rather than in its empty state, so the banner survives the board filling in.
          The card decides from local files whether to show; usually it renders nothing.
        */}
        {joinSlug ? <JoinOfferCard ws={joinSlug} className="mx-4 mt-3" /> : null}
        <ViewState resource={session.issues}>
          {(loaded) => {
            // Why the list is empty, if it is (views/tree/tasks-state.ts): nothing yet, all
            // done, or narrowed to nothing by the filters or by Mine.
            const state = tasksState({ loaded: loaded.length, filtered: filtered.length, shown: rows.length, filters });
            if (figureLink !== null && figure.error) {
              return <ProblemState title="The tickets behind this figure could not be found" message={figure.error.message} action={<EmptyStateAction onClick={figure.reload}>Try again</EmptyStateAction>} />;
            }
            if (figureLink !== null && !figure.data) return <LoadingState />;
            if (figureLink !== null && pool.length === 0) {
              return <EmptyState kind="empty" icon={viewIcon("tree")} title="No tickets are behind this figure now">There may have been some when the link was made.</EmptyState>;
            }
            if (state.kind === "empty") {
              // No workspace to put a task in (the first run, or none that opens): the way in is adding one.
              const creatable = canCreateTask(session);
              return (
                <EmptyState
                  kind="empty"
                  icon={viewIcon("tree")}
                  title="No tasks yet"
                  action={
                    creatable ? (
                      <EmptyStateAction onClick={() => openCreateIssue()} data-new-task="">
                        <Plus aria-hidden />
                        New task
                      </EmptyStateAction>
                    ) : (
                      <EmptyStateAction onClick={() => openWorkspaceDialog({ mode: "folder" })} data-add-workspace="">
                        <FolderPlus aria-hidden />
                        Add a workspace
                      </EmptyStateAction>
                    )
                  }
                >
                  {creatable ? "Tasks you and your agents create show up here." : "Tasks live in a workspace, and there is none open here. Add one and its tasks show up here."}
                </EmptyState>
              );
            }
            if (state.kind === "done") {
              return (
                <EmptyState
                  kind="done"
                  title="Everything here is done"
                  action={<EmptyStateAction onClick={() => session.setFilters(withShowDone(filters, true))}>Show done tasks</EmptyStateAction>}
                >
                  {state.hidden === 1 ? "1 finished task is hidden." : `${state.hidden} finished tasks are hidden.`}
                </EmptyState>
              );
            }
            if (state.kind === "filtered" && state.by === "mine") {
              return (
                <EmptyState kind="filtered" title="None of these are yours" action={<EmptyStateAction onClick={() => setMine(false)}>Show everyone&apos;s tasks</EmptyStateAction>}>
                  {state.hidden === 1 ? "1 task here belongs to other people." : `${state.hidden} tasks here belong to other people.`}
                </EmptyState>
              );
            }
            /*
             * R4b (STA-187). The standard empty state, plus a sentence naming the dimensions
             * responsible — including the combinations that cannot match anything at all. See
             * components/filters/FilterEmptyState.tsx.
             */
            if (state.kind === "filtered") {
              return <FilterEmptyState rows={pool} state={filters} context={filterContext} />;
            }
            return (
              // The fold's autopilot map, over `all`: the parent links as this list nests them.
              <AutopilotTreeContext value={autopilotTree}>
                <TreeGrid
                  rows={rows}
                  /*
                   * O3b (STA-127). The UNFILTERED list, for the collapsed-parent rollup's counts
                   * and nothing else — `rows` above still decides membership, order and
                   * everything the keyboard walks.
                   *
                   * It has to be this array rather than `rows`, because `done` is hidden by the
                   * default filter: a rollup computed from what is on screen would tell an epic
                   * with three finished children and two open ones that it is `0/2`, which is
                   * not a partial answer but the wrong one. No new fetch — `/api/issues` is
                   * unpaged and `session.issues.data` IS the whole list.
                   */
                  allRows={all}
                  mode={mode}
                  groupBy={groupBy}
                  projectLabel={projectSection}
                  /*
                   * R4a (STA-186). The active sort for THIS workspace and view, resolved by App
                   * from `staple:view:v1`. It reaches the model as `BuildOptions.sort` and does
                   * nothing else — it cannot reach the queue, the inbox, or a write. See
                   * `lib/sort-modes.ts` and design/queue.md's "Presentation sort is not the queue".
                   */
                  sort={sort}
                  pickup={pickup}
                  captions={captions}
                  currentRef={selection?.ref ?? null}
                  /*
                   * TRUE, and this is the rewiring the spec asked for rather than a
                   * disabled gate. `lib/filters.ts` is now the single authority on whether
                   * resolved work is on the page, and its rule is subtler than a boolean:
                   * selecting the "Done" status is itself the opt-in. Re-applying a
                   * hide-resolved default here would throw those rows away again and show
                   * an empty list to someone who explicitly asked for done tasks.
                   */
                  showResolved
                  hiddenParents={orphanedBy}
                  onOpen={session.open}
                  onOpenPage={unified ? openPageOf : undefined}
                  /*
                   * R4c (STA-188). The milestone marker's destination — the Milestones view,
                   * with that milestone focused. The routing is the session's, the same one the
                   * header tabs and the palette's "Go to …" commands use; the row knows only
                   * that it has somewhere to send a click.
                   */
                  onOpenMilestone={(identifier, workspace, horizon) => openMilestoneMarker(session, workspace, identifier, horizon, milestoneTitles.get(identifier))}
                  /*
                   * The `⋯` menu, built per row. Passed as a BUILDER rather than as data so the
                   * grid never has to know what a menu is — see `TaskRowLine.actionsMenu`.
                   */
                  rowActionsMenu={rowActionsMenu}
                  rowStatusMenu={rowStatusMenu}
                  rowNotice={rowNotice}
                  onCloseDrawer={session.close}
                  onVisibleOrder={publishVisibleOrder}
                  selection={{ selected, setSelected }}
                />
                {/* What Mine left out, said where it would have been. Nothing under All. */}
                {mineSplit ? <MineHiddenLine hidden={mineSplit.hidden} onShowAll={() => setMine(false)} /> : null}
              </AutopilotTreeContext>
            );
          }}
        </ViewState>
      </div>
    </div>
  );
}

/** A refused row status change, and what to say about it. */
interface RowNoticeState {
  key: string;
  row: TaskRow;
  status: string;
  label: string;
  words: RowRefusalWords;
}

/** Who "Assign me" assigns: the name this browser remembers, or asked once. */
function askName(): string | null {
  const remembered = localStorage.getItem("staple:actor") ?? "";
  if (remembered.trim()) return remembered.trim();
  const name = window.prompt("Who should this be assigned to? Type your name.", "")?.trim();
  if (!name) return null;
  localStorage.setItem("staple:actor", name);
  return name;
}
