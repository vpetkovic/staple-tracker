/**
 * The Inbox: the work waiting on a person.
 *
 * The pickup queue answers what an agent may take; this page answers what only a person can
 * move — tickets at a person's stage of their flow, gates, resubmitted gates, versions of a flow
 * agents propose, blockers a person owns, reviews, tickets made ready again by closed
 * cross-workspace blockers, stopped autopilot runs, silent claims and sync conflicts. The rows are
 * `/api/attention`'s, which are `core/attention.ts`'s: the same rows `staple attention` prints and
 * the `attention` MCP tool returns, in the same order. Nothing here decides membership or order.
 *
 * ALL WORKSPACES. Unlike the queue, this list is meaningful across workspaces — each row is
 * one fact about one workspace — so "All workspaces" lists every workspace's rows, each with
 * its workspace pill, and a workspace page lists that workspace's.
 *
 * THE PAGE is one dense list, the full width of the content card and its one scroller, cut
 * into sections with sticky headers that fold. A row says what it is, why it waits, how long,
 * and offers ONE action named by its verb (InboxParts.tsx). Opening a ticket, a gate or a
 * review goes to the ticket's detail, where Approve and Request changes already live; a
 * stopped run opens that run; a conflict opens in place and asks which value to keep, and a
 * ticket at a person's stage and a proposed version open in place on what decides them. A
 * silent claim only opens the ticket: taking work over is never offered from here.
 *
 * READ AND UNREAD. A person clears a row, a section or the whole list once they have dealt with
 * it, and it moves to the Cleared list, where it can be marked unread again. It is this
 * browser's own mark (lib/inbox-cleared.ts); a row that leaves the Inbox and comes back is
 * unread again. The strip over the list switches between the two and acts on all of the one on
 * screen, always within the page's workspace. Undo takes the last change back.
 *
 * THE KEYBOARD. The rows are one tab stop (`useRovingFocus`) across sections: Up and Down
 * (and k, j) move, Home and End jump, Enter or Space acts, e dismisses, r marks as read or
 * unread, Right and Left open and close a row that opens in place, where a and s approve a ticket
 * at a stage and send it back. The focused row's buttons follow it in the tab order.
 */
import { useIncomingPreview } from "./IncomingPreview";
import { Inbox } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { GuardRefusal } from "@/components/GuardRefusal";
import { EmptyState, EmptyStateAction, StaleLine } from "@/components/plain/States";
import { useRovingFocus } from "@/components/task-list/roving";
import { WrappedInboxCard } from "@/components/wrapped/WrappedCue";
import type { AuthError } from "@/lib/api";
import { type Selection, useSession } from "@/lib/session";
import type { AttentionList, AttentionRow } from "@/lib/types";
import { ErrorState } from "@/views/ViewChrome";
import { attentionSections } from "./attention-model";
import { type InboxView, decidedInPlace, drawnRows, inboxKey, splitCleared, takesPlaceOf, unfolds } from "./inbox-model";
import { ElsewhereLine, FailedBanner, InboxRow, InboxSection, InboxSkeleton, InboxToolbar, UndoBar, actOnRow } from "./InboxParts";
import { type AttentionHandlers, useAttention } from "./use-attention";
import "@/components/task-list/task-list.css";

// `onAuthError` is every view's prop; the Inbox's read is the root's (lib/attention.ts), which reports auth itself.
export function AttentionView(_props: { onAuthError: (error: AuthError) => void }) {
  // The rows, what each action does and the writes: use-attention.ts. This component renders.
  const { resource, elsewhere, fresh, cleared, view, setView, change, undo, clearChange, busy, refusal, clearRefusal, handlers } = useAttention();
  const session = useSession();
  const incoming = useIncomingPreview();
  const scroller = useRef<HTMLDivElement>(null);

  return (
    // The scroll padding keeps a row the keyboard focuses clear of the sticky strip and section header.
    // Focusable from code only: a workspace switch made from inside the list lands here, not on the page.
    <div ref={scroller} tabIndex={-1} role="region" aria-label="Inbox" className="@container/inbox h-full scroll-pt-18 overflow-y-auto outline-none focus-ring-inset" data-attention-view="">
      {incoming.content}
      {refusal ? <GuardRefusal refusal={refusal} onDismiss={clearRefusal} className="m-3" /> : null}
      {resource.error ? (
        resource.data === undefined ? (
          <div className="px-4">
            <ErrorState error={resource.error} />
          </div>
        ) : (
          <StaleLine message={resource.error.message} data-attention-stale="" />
        )
      ) : null}
      {resource.data === undefined ? (
        resource.error ? null : <InboxSkeleton />
      ) : (
        <AttentionLists
          // Folds, the open conflict and the focused row belong to one workspace's list.
          key={session.ws}
          list={resource.data}
          busy={busy}
          handlers={{ ...handlers, act: row => row.incoming ? incoming.show(row) : handlers.act(row), link: row => incoming.show(row, true) }}
          allWorkspaces={session.ws === ""}
          selected={session.selection}
          isNew={(row) => fresh.has(row.key)}
          cleared={cleared}
          view={view}
          onView={setView}
          elsewhere={elsewhere}
          notice={<WrappedInboxCard />}
          onShowAll={() => {
            // The list is rebuilt for the new scope, so the button that was pressed is gone.
            scroller.current?.focus();
            session.setWs("");
          }}
        />
      )}
      {change ? (
        <UndoBar
          change={change}
          onUndo={() => {
            // The bar goes with the press: the list takes the focus, as after a workspace switch.
            scroller.current?.focus();
            undo();
          }}
          onDismiss={() => {
            scroller.current?.focus();
            clearChange();
          }}
        />
      ) : null}
    </div>
  );
}

const NONE: ReadonlySet<string> = new Set();

export type { AttentionHandlers };

export function AttentionLists({
  list,
  busy,
  handlers,
  allWorkspaces,
  selected = null,
  isNew,
  cleared = NONE,
  view = "unread",
  onView = () => {},
  elsewhere = 0,
  notice,
  onShowAll,
}: {
  list: AttentionList;
  busy: string | null;
  handlers: AttentionHandlers;
  /** The page lists every workspace: rows wear their workspace. */
  allWorkspaces: boolean;
  /** The ticket open in the drawer. */
  selected?: Selection | null;
  /** New since the person last looked. Absent, no row is marked. */
  isNew?: (row: AttentionRow) => boolean;
  /** Keys of the rows this browser marked as read. */
  cleared?: ReadonlySet<string>;
  /** Which of the two lists is drawn. */
  view?: InboxView;
  onView?: (view: InboxView) => void;
  /** Unread rows waiting in the other workspaces, for a one-workspace page. */
  elsewhere?: number;
  /** Drawn between the toolbar and the rows. Not a row: outside the counts, the sections and the keyboard order. */
  notice?: ReactNode;
  onShowAll?: () => void;
}) {
  const split = splitCleared(list.rows, cleared);
  const rows = split[view];
  const sections = attentionSections(rows);
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  // One row is open at most.
  const [expanded, setExpanded] = useState<string | null>(null);
  const drawn = drawnRows(sections, folded);
  const keys = drawn.map((row) => row.key);
  const roving = useRovingFocus(keys);

  // A row dismissed, resolved or cleared from one of its own buttons takes that button, and the
  // focus on it, with it when it leaves: the row that takes its place gets the focus instead,
  // and with no row left (or a folded section cleared), the page does.
  const root = useRef<HTMLDivElement>(null);
  const focusPage = () => root.current?.closest<HTMLElement>("[data-attention-view]")?.focus();
  const leaving = useRef<string | null>(null);
  const shown = useRef(keys);
  const listed = rows.map((row) => row.key).join("\n");
  const order = keys.join("\n");
  useEffect(() => {
    const gone = leaving.current;
    const next = gone === null ? null : takesPlaceOf(shown.current, keys, gone);
    shown.current = keys;
    if (gone === null || rows.some((row) => row.key === gone)) return;
    leaving.current = null;
    // Only when the focus fell to the page: a reader who moved on keeps where they went.
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    // The row itself, not `roving.go`: that moves the focus only when the tab stop changes, and
    // the stop has already fallen to the first row when the first row is the one that left.
    // Its focus event moves the stop.
    const row = next === null ? null : root.current?.querySelector<HTMLElement>(`[data-attention-row="${CSS.escape(next)}"]`);
    if (row) row.focus();
    else focusPage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, listed]);
  const { clear, restore } = handlers;
  /** Clear or restore `moved`; the row that takes the first one's place gets the focus. */
  const moving = (move: (rows: readonly AttentionRow[]) => void) => (moved: readonly AttentionRow[]) => {
    leaving.current = moved[0]?.key ?? null;
    setExpanded(null);
    move(moved);
  };
  const rowHandlers: AttentionHandlers = {
    act: row => {
      if (row.incoming) leaving.current = row.key;
      handlers.act(row);
    },
    link: row => { leaving.current = row.key; handlers.link?.(row); },
    resolve: (row, take) => {
      leaving.current = row.key;
      handlers.resolve(row, take);
    },
    dismiss: (row, note) => {
      leaving.current = row.key;
      handlers.dismiss(row, note);
    },
    answered: handlers.answered,
    decide: (row, decision, note) => {
      leaving.current = row.key;
      handlers.decide?.(row, decision, note);
    },
    allowRound: (row) => {
      leaving.current = row.key;
      handlers.allowRound?.(row);
    },
    ...(clear ? { clear: moving(clear) } : {}),
    ...(restore ? { restore: moving(restore) } : {}),
  };
  const moveView = view === "cleared" ? rowHandlers.restore : rowHandlers.clear;

  const expand = (key: string) => (open: boolean) => setExpanded(open ? key : null);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Keys belong to the focused row itself; its buttons keep their own.
    const key = (event.target as HTMLElement).dataset.attentionRow;
    if (key === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    const row = drawn.find((candidate) => candidate.key === key);
    if (!row) return;
    const isBusy = busy === row.key;
    const move = inboxKey(
      keys,
      key,
      event.key,
      {
        dismissible: row.dismissible && !isBusy, resolve: (decidedInPlace(row) || unfolds(row)) && !isBusy, expanded: expanded === key,
        stage: row.stage !== undefined && !isBusy, readable: moveView !== undefined && !isBusy,
      },
    );
    if (move === null) return;
    event.preventDefault();
    if ("dismiss" in move) {
      handlers.dismiss(row);
      if (move.focus) roving.go(move.focus);
    } else if ("focus" in move) roving.go(move.focus);
    else if ("toggleRead" in move) moveView?.([row]);
    else if ("act" in move) actOnRow(row, { busy: isBusy, expanded: expanded === key }, handlers, expand(key));
    else if ("press" in move) (event.target as HTMLElement).querySelector<HTMLElement>(`[data-stage-press="${move.press}"]`)?.click();
    else if ("expand" in move) setExpanded(key);
    else setExpanded(null);
  };

  return (
    <div ref={root} className="empty-host flex min-h-full flex-col">
      {(clear || restore) && list.rows.length > 0 ? (
        <InboxToolbar
          view={view}
          unread={split.unread.length}
          cleared={split.cleared.length}
          onView={onView}
          onClearAll={() => rowHandlers.clear?.(split.unread)}
          onRestoreAll={() => rowHandlers.restore?.(split.cleared)}
        />
      ) : null}
      {notice}
      {list.failed.map((failure) => (
        <FailedBanner key={failure.workspace} workspace={failure.workspace} message={failure.message} />
      ))}
      {sections.length === 0 && list.rows.length > 0 ? (
        <ReadEmpty
          view={view}
          other={list.rows.length}
          elsewhere={elsewhere}
          onShowAll={onShowAll}
          onView={(next) => {
            // The button goes with the empty list.
            focusPage();
            onView(next);
          }}
        />
      ) : sections.length === 0 ? (
        <EmptyState
          kind="empty"
          icon={Inbox}
          title="Nothing is waiting on you"
          action={elsewhere > 0 ? <EmptyStateAction onClick={onShowAll}>{`${elsewhere} waiting in other workspaces`}</EmptyStateAction> : undefined}
          data-attention-empty=""
        >
          Approvals, reviews, blockers you own, stopped runs, silent claims and sync conflicts land here. The queue is the agents'
          plan and is not repeated.
        </EmptyState>
      ) : (
        <div
          onKeyDown={onKeyDown}
          onFocus={(event) => {
            const row = (event.target as HTMLElement).closest<HTMLElement>("[data-attention-row]");
            if (row?.dataset.attentionRow) roving.set(row.dataset.attentionRow);
          }}
        >
          {sections.map((section) => (
            <InboxSection
              key={section.kind}
              section={section}
              folded={folded[section.kind] === true}
              onToggle={() => setFolded((current) => ({ ...current, [section.kind]: !current[section.kind] }))}
              onClear={view === "unread" && rowHandlers.clear ? () => rowHandlers.clear?.(section.rows) : undefined}
              onRestore={view === "cleared" && rowHandlers.restore ? () => rowHandlers.restore?.(section.rows) : undefined}
            >
              {section.rows.map((row) => (
                <InboxRow
                  key={row.key}
                  row={row}
                  allWorkspaces={allWorkspaces}
                  isNew={isNew?.(row) ?? false}
                  isCleared={view === "cleared"}
                  selected={selected !== null && selected.workspace === row.workspace && selected.ref === row.ref}
                  busy={busy === row.key}
                  expanded={expanded === row.key}
                  active={roving.activeKey === row.key}
                  handlers={rowHandlers}
                  onExpand={expand(row.key)}
                  rowRef={roving.register(row.key)}
                />
              ))}
            </InboxSection>
          ))}
          {elsewhere > 0 && !allWorkspaces && view === "unread" ? <ElsewhereLine count={elsewhere} onShowAll={onShowAll} /> : null}
        </div>
      )}
    </div>
  );
}

/** One of the two lists is empty while the other (`other` rows) is not: everything is read, or nothing is cleared. */
function ReadEmpty({
  view,
  other,
  elsewhere,
  onShowAll,
  onView,
}: {
  view: InboxView;
  other: number;
  elsewhere: number;
  onShowAll?: () => void;
  onView: (view: InboxView) => void;
}) {
  if (view === "cleared") {
    return (
      <EmptyState icon={Inbox} title="Nothing cleared" action={<EmptyStateAction onClick={() => onView("unread")}>{`Show ${other} unread`}</EmptyStateAction>} data-attention-empty="cleared">
        Items you mark as read are kept here until they leave the Inbox.
      </EmptyState>
    );
  }
  return (
    <EmptyState
      kind="done"
      title="All caught up"
      action={
        <>
          <EmptyStateAction data-attention-show-cleared="" onClick={() => onView("cleared")}>{`Show ${other} cleared`}</EmptyStateAction>
          {elsewhere > 0 ? <EmptyStateAction onClick={onShowAll}>{`${elsewhere} waiting in other workspaces`}</EmptyStateAction> : null}
        </>
      }
      data-attention-empty="unread"
    >
      You marked everything here as read. An item that leaves and comes back is unread again.
    </EmptyState>
  );
}
