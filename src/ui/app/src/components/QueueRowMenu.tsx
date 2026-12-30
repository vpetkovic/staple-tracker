/**
 * THE ROW'S `⋯`, AS A MENU THAT CAN QUEUE.
 *
 * The tree already knows everything the pickup plan says about a row — `TreeView` fetches
 * `GET /api/queue` to build the row cues (see `row-cues.ts`). Until now that knowledge was
 * read-only on this surface: the row could PRINT `#4` and there was no way to put a task
 * into the plan from the list you were reading it in. You had to go to the Queue view, find
 * the task again by typing its identifier, and add it there.
 *
 * This is the write side, hung on the `⋯` slot `TaskRowLine` has reserved since V5.
 *
 * ── THE ITEMS, AND WHY EACH ONE IS OR IS NOT THERE ────────────────────────────────────
 *
 *   OPEN DETAILS — first, and always present. It is what the `⋯` did before this menu
 *   existed, and a control that silently stops doing its old job is worse than one that
 *   never did it.
 *
 *   QUEUE NEXT — `enqueue --at 1`. "Do this before everything else I have planned."
 *   Not a second write path: it is the same `POST /api/queue/enqueue` the Queue view's add
 *   box sends, with the position argument the wire has always accepted.
 *
 *   ADD TO QUEUE — `enqueue` with no position, which appends. "Do this eventually."
 *
 *   REMOVE FROM QUEUE — shown INSTEAD of the two above once the row is in the plan. Not
 *   shown alongside them and greyed: a queued row cannot be queued again (the store answers
 *   a replay with `replayed: true` and no write), so offering it would be offering a no-op.
 *
 * ── WHY REMOVAL IS REFUSED WHILE AN AGENT HOLDS THE ROW ───────────────────────────────
 *
 * A task an agent has checked out is not a plan any more — it is work in progress, and
 * quietly dropping it out of the order behind the holder's back is how an agent ends up
 * finishing something nobody can find. So the item is DISABLED and it SAYS SO, naming the
 * holder. The primitive requires the sentence (see `dropdown-menu.tsx`): a disabled item
 * with no reason tells a reader the thing is possible and refuses to say what is in the way.
 * A row with no checkout has no holder, whatever its status, and is never refused.
 *
 * It is a REFUSAL TO OFFER, not a permission check: the store's dequeue does not look at
 * the holder, and refuses only a write built on a stale plan revision.
 */
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpRight, ArrowUpToLine, CircleDot, Hourglass, ListPlus, ListX, SquareArrowUp, SquareCheck, SquareMinus } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StatusChoiceItems } from "@/components/task-list/RowStatusMenu";
import type { RowStatusChoice } from "@/components/task-list/row-status";
import { useBackToClose } from "@/lib/back-to-close";
import type { TaskRow } from "@/components/task-list";

/** What the menu may offer for one row, and what it must refuse. */
export interface QueueRowMenuState {
  /** Is this row a PLAN ENTRY — a thing a human queued, which is what "remove" removes. */
  queued: boolean;
  /** Somebody is holding it: removal is refused and this is why. Null when it is free. */
  heldBy: string | null;
}

/**
 * The state of one row against the plan, with no derivation the queue would disagree about.
 *
 * `queuedIds` is the PLAN's identifiers — `entries` — and deliberately not `effective`. A
 * row can be in the effective order because an ancestor was queued, and "remove from queue"
 * on such a row would be a lie: there is no entry of its own to remove, and dequeuing the
 * ancestor is a much larger act than the menu item implies. Those rows get the ADD items
 * instead, which is honest — queueing them explicitly is exactly how design/queue.md says you
 * pull one child out in front of its siblings.
 *
 * A SET, built once by the caller, rather than a scan per row: this is called for every
 * rendered row of an unvirtualised list on a 1.5s poll.
 *
 * `heldBy` is the row's own `checkoutAgent`, which is exactly what `store.queue()`'s ladder
 * calls `claimed`. Status does not enter into it: a status edit moves a row to an active
 * status without checking it out, and that row has no holder to name or protect. Reading
 * the row rather than the queue is deliberate: the menu must answer for a row that is not
 * in the plan at all and therefore has no effective row to consult.
 */
export function queueRowMenuState(
  row: Pick<TaskRow, "issue">,
  queuedIds: ReadonlySet<string>,
): QueueRowMenuState {
  return {
    queued: queuedIds.has(row.issue.identifier),
    heldBy: row.issue.checkoutAgent ?? null,
  };
}

export function QueueRowMenu({
  trigger,
  open,
  onOpenChange,
  identifier,
  state,
  disabled,
  disabledReason,
  queueWorkspace,
  loadQueue,
  onOpen,
  onQueueNext,
  onQueueLast,
  onDequeue,
  onMoveToTop,
  onMoveToBottom,
  onMoveUp,
  onMoveDown,
  statusSubmenu,
  selected,
  onToggleSelect,
  plan = false,
  deferFor,
  onDefer,
}: {
  /** The ready-made `⋯` button `TaskRowLine` hands us. */
  trigger: ReactNode;
  /**
   * Controlled by the row when it can long-press (TaskRowLine's `RowMenuControl`), so a
   * touch hold and the `⋯` open the same menu. Absent, the menu keeps its own state.
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The only thing this component needed off the row — the caller keeps the row. */
  identifier: string;
  state: QueueRowMenuState;
  /** A write is already in flight; the plan's revision is not safe to build on. */
  disabled: boolean;
  /**
   * Why the queue items are off, when that is something other than a write in flight — the
   * row's workspace plan still loading, or unreadable, in All workspaces.
   */
  disabledReason?: string;
  /**
   * All workspaces: the workspace whose queue these items write to — the row's own. Named
   * above the items, because in a list mixing workspaces "Add to queue" alone does not say
   * which queue.
   */
  queueWorkspace?: string;
  loadQueue?: (workspace: string) => void;
  onOpen: () => void;
  onQueueNext: () => void;
  onQueueLast: () => void;
  onDequeue: () => void;
  /**
   * REORDERING, offered only where there is an order on screen to reorder — the Queue view.
   * The tree passes neither: it lists work by status or by presentation sort, and a "move to
   * top" there would silently rearrange a plan the reader cannot see.
   */
  onMoveToTop?: () => void;
  onMoveToBottom?: () => void;
  /**
   * One step up or down — offered where the row's own arrow buttons are not drawn (the
   * Queue on a phone, where the title needs their width). Absent means absent: the item
   * is not rendered, so a desktop menu is unchanged.
   */
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  /** "Change status", on the desk: the keyboard's and a finger's way to the row's status. */
  statusSubmenu?: ReactNode;
  /**
   * The tree's selection, for a pointer or a finger (the keyboard has Space and Shift+Arrow):
   * "Select" adds the row to the selection its actions act on, "Deselect" takes it out.
   * Absent, no item is drawn.
   */
  selected?: boolean;
  onToggleSelect?: () => void;
  /**
   * The Queue page's wording: "Open", the four moves in order with their keys (an edge move
   * is shown disabled rather than missing), "Remove from the plan" and "Queue last". The tree
   * leaves it off and keeps its own words.
   */
  plan?: boolean;
  /**
   * DEFER, offered only on a row that overlaps another live claim (Phase 3): the other ticket's
   * reference, and the decision. Deferring holds this row until the other is done, and asks an
   * agent holding it to release it at its next handoff. Absent, no item is drawn.
   */
  deferFor?: string;
  onDefer?: () => void;
}) {
  const held = state.heldBy;
  /**
   * Always controlled from here, so phone Back can close it: the row's long-press state
   * when the row hands one over, this component's own otherwise.
   */
  const [ownOpen, setOwnOpen] = useState(false);
  const isOpen = open ?? ownOpen;
  const setOpen = (next: boolean) => {
    if (open === undefined) setOwnOpen(next);
    onOpenChange?.(next);
  };
  useEffect(() => {
    if (isOpen && queueWorkspace) loadQueue?.(queueWorkspace);
  }, [isOpen, queueWorkspace, loadQueue]);
  useBackToClose(isOpen, () => setOpen(false));
  return (
    <DropdownMenu open={isOpen} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label={`Actions for ${identifier}`}
        data-queue-row-menu={identifier}
        // Touch screens get finger-sized rows; a mouse keeps the compact desktop menu.
        className="pointer-coarse:[&_[role=menuitem]]:min-h-11 pointer-coarse:[&_[role=menuitem]]:text-[15px]"
      >
        <DropdownMenuItem
          data-menu-item="open"
          // One tap closes the menu and opens the detail. No hand-off is needed here: the
          // detail's entry is pushed through `whenHistoryIsFree` (lib/back-to-close.ts), so it
          // lands after the menu's own entry has been taken out.
          onSelect={onOpen}
        >
          <ArrowUpRight aria-hidden />
          {plan ? `Open ${identifier}` : "Open details"}
        </DropdownMenuItem>
        {statusSubmenu}
        {onToggleSelect ? (
          <DropdownMenuItem data-menu-item={selected ? "deselect" : "select"} onSelect={onToggleSelect}>
            {selected ? <SquareMinus aria-hidden /> : <SquareCheck aria-hidden />}
            {selected ? "Deselect" : "Select"}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        {queueWorkspace ? (
          <DropdownMenuLabel data-menu-queue-workspace={queueWorkspace} className="normal-case tracking-normal">
            Queue in {queueWorkspace}
          </DropdownMenuLabel>
        ) : null}
        {deferFor && onDefer ? (
          <>
            <DropdownMenuItem
              data-menu-item="defer"
              disabled={disabled}
              reason={disabled ? disabledReason : undefined}
              title={`Deferring asks the agent to release the ticket at its next handoff, and holds it until ${deferFor} is done.`}
              onSelect={onDefer}
            >
              <Hourglass aria-hidden />
              Defer for {deferFor}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {state.queued && plan ? (
          <>
            <DropdownMenuItem data-menu-item="move-top" disabled={disabled || !onMoveToTop} onSelect={onMoveToTop}>
              <ArrowUpToLine aria-hidden />
              Move to the top
              <DropdownMenuShortcut>Alt Home</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem data-menu-item="move-up" disabled={disabled || !onMoveUp} onSelect={onMoveUp}>
              <ArrowUp aria-hidden />
              Move up
              <DropdownMenuShortcut>Alt ↑</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem data-menu-item="move-down" disabled={disabled || !onMoveDown} onSelect={onMoveDown}>
              <ArrowDown aria-hidden />
              Move down
              <DropdownMenuShortcut>Alt ↓</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem data-menu-item="move-bottom" disabled={disabled || !onMoveToBottom} onSelect={onMoveToBottom}>
              <ArrowDownToLine aria-hidden />
              Move to the bottom
              <DropdownMenuShortcut>Alt End</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {state.queued && !plan && onMoveUp ? (
          <DropdownMenuItem data-menu-item="move-up" disabled={disabled} onSelect={onMoveUp}>
            <ArrowUp aria-hidden />
            Move up
          </DropdownMenuItem>
        ) : null}
        {state.queued && !plan && onMoveDown ? (
          <DropdownMenuItem data-menu-item="move-down" disabled={disabled} onSelect={onMoveDown}>
            <ArrowDown aria-hidden />
            Move down
          </DropdownMenuItem>
        ) : null}
        {state.queued && !plan && onMoveToTop ? (
          <DropdownMenuItem data-menu-item="move-top" disabled={disabled} onSelect={onMoveToTop}>
            <ArrowUpToLine aria-hidden />
            Move to top
          </DropdownMenuItem>
        ) : null}
        {state.queued && !plan && onMoveToBottom ? (
          <DropdownMenuItem data-menu-item="move-bottom" disabled={disabled} onSelect={onMoveToBottom}>
            <ArrowDownToLine aria-hidden />
            Move to bottom
          </DropdownMenuItem>
        ) : null}
        {state.queued ? (
          <DropdownMenuItem
            data-menu-item="dequeue"
            variant={plan ? "destructive" : undefined}
            disabled={disabled || held !== null}
            reason={held ? `${held} is working on this, so it stays in the queue` : disabled ? disabledReason : undefined}
            onSelect={onDequeue}
          >
            <ListX aria-hidden />
            {plan ? "Remove from the plan" : "Remove from queue"}
          </DropdownMenuItem>
        ) : (
          <>
            <DropdownMenuItem
              data-menu-item="queue-next"
              disabled={disabled}
              reason={disabled ? disabledReason : undefined}
              onSelect={onQueueNext}
            >
              <SquareArrowUp aria-hidden />
              Queue next
            </DropdownMenuItem>
            <DropdownMenuItem data-menu-item="queue-last" disabled={disabled} onSelect={onQueueLast}>
              <ListPlus aria-hidden />
              {plan ? "Queue last" : "Add to queue"}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The row's statuses as a submenu of its `⋯` menu. Mounted only while the menu is open, which
 * is when the row's workspace vocabulary is asked for.
 */
export function StatusSubmenu({
  choices,
  disabled,
  onOpen,
  onPick,
}: {
  choices: readonly RowStatusChoice[] | null;
  disabled: boolean;
  onOpen: () => void;
  onPick: (status: string, label: string) => void;
}) {
  // Ask once, when the menu opens.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => onOpen(), []);
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-menu-item="change-status">
        <CircleDot aria-hidden />
        Change status
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent aria-label="Change status" data-row-status-submenu="">
        <StatusChoiceItems choices={choices} disabled={disabled} onPick={onPick} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
