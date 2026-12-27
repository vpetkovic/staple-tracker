/**
 * Rows arrive scoped but otherwise raw. The browser uses the same decision groups as its
 * badge. Only updates have read controls, and a snooze stays visible under Waiting.
 * Arrow keys walk the open groups as one list. Enter follows the labelled next step.
 */
import { useIncomingPreview } from "./IncomingPreview";
import { Clock, Inbox, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { GuardRefusal } from "@/components/GuardRefusal";
import { EmptyState, EmptyStateAction, StaleLine } from "@/components/plain/States";
import { useRovingFocus } from "@/components/task-list/roving";
import { WrappedInboxCard } from "@/components/wrapped/WrappedCue";
import { canSnooze, triageInbox, type InboxView } from "@/lib/inbox-triage";
import type { AuthError } from "@/lib/api";
import { type Selection, useSession } from "@/lib/session";
import type { AttentionList, AttentionRow } from "@/lib/types";
import { ErrorState } from "@/views/ViewChrome";
import { attentionSections } from "./attention-model";
import { type UpdateView, canDismissNotice, drawnRows, inboxKey, loadInboxFolds, saveInboxFolds, splitCleared, takesPlaceOf, unfolds } from "./inbox-model";
import { ElsewhereLine, FailedBanner, InboxRow, InboxSection, InboxSkeleton, InboxToolbar, UndoBar, actOnRow } from "./InboxParts";
import { type AttentionHandlers, useAttention, useVisibleInbox } from "./use-attention";
import "@/components/task-list/task-list.css";

// `onAuthError` is every view's prop; the Inbox's read is the root's (lib/attention.ts), which reports auth itself.
export function AttentionView(_props: { onAuthError: (error: AuthError) => void }) {
  // The rows, what each action does and the writes: use-attention.ts. This component renders.
  const { resource, elsewhere, cleared, view, setView, updateView, setUpdateView, snoozed, change, undo, clearChange, busy, refusal, clearRefusal, handlers } = useAttention();
  const session = useSession();
  const incoming = useIncomingPreview();
  const scroller = useRef<HTMLDivElement>(null);

  return (
    // The scroll padding keeps a row the keyboard focuses clear of the sticky strip and section header.
    // Focusable from code only: a workspace switch made from inside the list lands here, not on the page.
    <div ref={scroller} tabIndex={-1} role="region" aria-label="Inbox" className="@container/inbox h-full scroll-pt-12 has-[[data-attention-toolbar]]:scroll-pt-24 overflow-y-auto outline-none focus-ring-inset" data-attention-view="">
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
          cleared={cleared}
          view={view}
          onView={setView}
          stale={!!resource.error}
          snoozed={snoozed}
          updateView={updateView}
          onUpdateView={setUpdateView}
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
  view = "needs",
  stale = false,
  snoozed,
  updateView = "unread",
  onUpdateView = () => {},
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
  stale?: boolean;
  snoozed?: ReadonlyMap<string, number>;
  updateView?: UpdateView;
  onUpdateView?: (view: UpdateView) => void;
  view?: InboxView;
  onView?: (view: InboxView) => void;
  /** Decisions in other workspaces, for a one-workspace page. */
  elsewhere?: number;
  /** Drawn between the toolbar and the rows. Not a row: outside the counts, the sections and the keyboard order. */
  notice?: ReactNode;
  onShowAll?: () => void;
}) {
  const groups = useMemo(() => triageInbox(list.rows, snoozed), [list.rows, snoozed]);
  const split = useMemo(() => splitCleared(groups.updates, cleared), [groups, cleared]);
  const rows = view === "updates" ? split[updateView] : groups[view];
  const sections = useMemo(() => attentionSections(rows), [rows]);
  const incomplete = stale || list.failed.length > 0;
  const workspace = allWorkspaces ? "" : list.workspaces[0] ?? "";
  const [folds, setFolds] = useState(() => ({
    needs: loadInboxFolds(workspace, "needs"),
    waiting: loadInboxFolds(workspace, "waiting"),
    updates: loadInboxFolds(workspace, "updates"),
  }));
  const folded = folds[view];
  const toggle = (key: string) => {
    const next = { ...folded, [key]: !folded[key] };
    saveInboxFolds(workspace, view, next);
    setFolds({ ...folds, [view]: next });
  };
  // One decision panel is open at most.
  const [expanded, setExpanded] = useState<string | null>(null);
  const drawn = useMemo(() => drawnRows(sections, folded), [sections, folded]);
  const fresh = useVisibleInbox(drawn, list.failed, view, updateView);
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
  const { clear, restore, snooze } = handlers;
  /** Clear or restore `moved`; the row that takes the first one's place gets the focus. */
  const moving = (moved: readonly AttentionRow[]) => {
    leaving.current = moved[0]?.key ?? null;
    setExpanded(null);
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
    dismiss: (row) => {
      leaving.current = row.key;
      handlers.dismiss(row);
    },
    decide: (row, decision, note) => {
      leaving.current = row.key;
      handlers.decide?.(row, decision, note);
    },
    allowRound: (row) => {
      leaving.current = row.key;
      handlers.allowRound?.(row);
    },
    dismissProposal: (row, note) => {
      leaving.current = row.key;
      handlers.dismissProposal?.(row, note);
    },
    acknowledge: handlers.acknowledge && (row => {
      leaving.current = row.key;
      handlers.acknowledge?.(row);
    }),
    answered: () => {
      leaving.current = expanded;
      handlers.answered?.();
    },
    snooze: snooze && ((moved, until) => { moving(moved); snooze(moved, until); }),
    clear: view === "updates" && clear ? moved => { moving(moved); clear(moved); } : undefined,
    restore: view === "updates" && restore ? moved => { moving(moved); restore(moved); } : undefined,
  };
  const read = updateView === "cleared";
  const moveView = read ? rowHandlers.restore : rowHandlers.clear;
  const switchList = () => {
    setExpanded(null);
    root.current?.closest("[data-attention-view]")?.scrollTo(0, 0);
  };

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
        dismissible: canDismissNotice(row) && !isBusy, resolve: (row.action.verb === "resolve" || unfolds(row)) && !isBusy, expanded: expanded === key,
        stage: row.stage !== undefined && !isBusy, readable: moveView !== undefined && !isBusy,
      },
    );
    if (move === null) return;
    event.preventDefault();
    if ("dismiss" in move) {
      rowHandlers.dismiss(row);
      if (move.focus) roving.go(move.focus);
    } else if ("focus" in move) roving.go(move.focus);
    else if ("toggleRead" in move) moveView?.([row]);
    else if ("act" in move) actOnRow(row, { busy: isBusy, expanded: expanded === key }, rowHandlers, expand(key));
    else if ("press" in move) (event.target as HTMLElement).querySelector<HTMLElement>(`[data-stage-press="${move.press}"]`)?.click();
    else if ("expand" in move) setExpanded(key);
    else setExpanded(null);
  };

  return (
    <div ref={root} className="flex min-h-full flex-col">
      <InboxToolbar
        view={view}
        counts={{ needs: groups.needs.length, waiting: groups.waiting.length, updates: split.unread.length }}
        incomplete={incomplete}
        onView={(next) => { switchList(); onView(next); }}
        read={split.cleared.length}
        updateView={updateView}
        onUpdateView={(next) => { switchList(); onUpdateView(next); }}
        onMarkAll={moveView && rows.length ? () => moveView(rows) : undefined}
      >
        {view === "needs" ? notice : null}
        {list.failed.map((failure) => (
          <FailedBanner key={failure.workspace} workspace={failure.workspace} message={failure.message} />
        ))}
        {sections.length === 0 ? (
          <InboxEmpty
            view={view}
            incomplete={incomplete}
            waiting={groups.waiting.length}
            nextReminder={Math.min(...groups.waiting.map(row => row.snoozedUntil ?? Infinity))}
            updates={split.unread.length}
            read={read}
            readCount={split.cleared.length}
            elsewhere={allWorkspaces ? 0 : elsewhere}
            onShowAll={onShowAll}
            onUpdateView={next => { focusPage(); switchList(); onUpdateView(next); }}
          />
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
                key={section.label}
                section={section}
                folded={folded[section.label] === true}
                onToggle={() => toggle(section.label)}
                onClear={!read && rowHandlers.clear ? () => rowHandlers.clear?.(section.rows) : undefined}
                onRestore={read && rowHandlers.restore ? () => rowHandlers.restore?.(section.rows) : undefined}
                onSnooze={!busy && view === "needs" && rowHandlers.snooze && section.rows.length > 1 && section.rows.every(canSnooze)
                  ? until => rowHandlers.snooze?.(section.rows, until) : undefined}
              >
                {section.rows.map((row) => (
                  <InboxRow
                    key={row.key}
                    row={row}
                    allWorkspaces={allWorkspaces}
                    isNew={isNew?.(row) ?? fresh.has(row.key)}
                    isCleared={view === "updates" && read}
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
            {elsewhere > 0 && !allWorkspaces && view === "needs" ? <ElsewhereLine count={elsewhere} onShowAll={onShowAll} /> : null}
          </div>
        )}
      </InboxToolbar>
    </div>
  );
}

function InboxEmpty({
  view,
  incomplete,
  waiting,
  nextReminder,
  updates,
  read,
  readCount,
  elsewhere,
  onShowAll,
  onUpdateView,
}: {
  view: InboxView;
  incomplete: boolean;
  waiting: number;
  nextReminder: number;
  updates: number;
  read: boolean;
  readCount: number;
  elsewhere: number;
  onShowAll?: () => void;
  onUpdateView: (next: UpdateView) => void;
}) {
  if (incomplete) {
    return (
      <EmptyState icon={TriangleAlert} title="Inbox incomplete" data-attention-empty="incomplete">
        Some work could not be checked. Items may be missing until the next successful refresh.
      </EmptyState>
    );
  }
  if (view === "updates") {
    const other = read ? updates : readCount;
    return (
      <EmptyState
        icon={Inbox}
        title={read ? "No read updates" : "No unread updates"}
        action={other > 0 ? (
          <EmptyStateAction onClick={() => onUpdateView(read ? "unread" : "cleared")}>
            {`Show ${other} ${read ? "unread" : "read"}`}
          </EmptyStateAction>
        ) : undefined}
        data-attention-empty="updates"
      >
        Updates stay available here until the underlying activity ends.
      </EmptyState>
    );
  }
  if (view === "waiting") {
    return (
      <EmptyState icon={Clock} title="Nothing on hold" data-attention-empty="waiting">
        Work with others, pending checks and snoozed decisions appear here.
      </EmptyState>
    );
  }
  return (
    <EmptyState
      icon={Inbox}
      title="Nothing needs you right now"
      action={elsewhere > 0 ? <EmptyStateAction onClick={onShowAll}>{`${elsewhere} waiting in other workspaces`}</EmptyStateAction> : undefined}
      data-attention-empty="needs"
    >
      {waiting || updates ? `${waiting} waiting · ${updates} unread ${updates === 1 ? "update" : "updates"}` : "Approvals, reviews and other decisions appear here."}
      {Number.isFinite(nextReminder) && (
        <time dateTime={new Date(nextReminder).toISOString()} className="block">
          Next reminder {new Date(nextReminder).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
        </time>
      )}
    </EmptyState>
  );
}
