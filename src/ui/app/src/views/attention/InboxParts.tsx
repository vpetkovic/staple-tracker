/**
 * The Inbox's pieces: the Unread and Cleared switch, a section with its sticky folding header, a
 * row in its wide and compact shapes, a conflict opened in place (a ticket at a person's stage and
 * a proposed version are FlowInPlace.tsx), the skeleton, the unreadable-workspace banner, the line
 * that points at other workspaces and the Undo bar. They take props and read no context, so
 * `attention-render.test.tsx` renders them to static markup.
 *
 * ONE ROW, TWO SHAPES. The page's own width decides (`@container/inbox`, 860px), not the
 * viewport's. Wide, a row is one line in a seven-column grid: new dot, subject, title, why it
 * waits, workspace, age, controls. Compact, it is three lines (title, why, a meta line of
 * subject, workspace and age) with the controls as square buttons on the right. The controls are
 * ONE cluster against the right edge (the action, mark as read, and dismiss where the server
 * offers it), so a row without one of them leaves no hole.
 * The markup is the same; the grid placement changes. Nothing here switches on a row's kind:
 * the verb, the label and what the row carries say everything a kind the registry adds tomorrow needs.
 */
import {
  Link2, ExternalLink,
  ArrowLeftRight,
  FileX,
  Files,
  GitCompareArrows,
  ScanSearch,
  ArrowUpRight,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  RotateCcw,
  ShieldCheck,
  TriangleAlert,
  UserCheck,
  Workflow,
  X,
  type LucideIcon,
} from "lucide-react";
import { type ComponentProps, type ReactNode, useId } from "react";
import { ProviderMark } from "@/integrations/parts";
import { AnswerButtons } from "@/components/coordination/SourceAnswerForm";
import { SeeWhatChanged } from "@/components/review/SeeWhatChanged";
import { Rev } from "@/components/coordination/standing";
import { StatusIcon } from "@/components/task-list";
import { statusCategory } from "@/lib/settings";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { SEGMENT, SEGMENT_IDLE, SEGMENT_PRESSED, SEGMENT_TRACK } from "@/components/ui/segmented";
import { formatAgo } from "@/lib/claim";
import type { AttentionRow } from "@/lib/types";
import { cn } from "@/lib/utils";
import { type AttentionSection, ageText, attentionGo, rowSubject } from "./attention-model";
import { ProposalInPlace, StageInPlace } from "./FlowInPlace";
import { type AttentionVerb, type InboxView, type ReadChange, actionWord, conflictValue, decidedInPlace, oldestAge, readChangeText, subRows, subjectCell, unblockTodo, unfolds } from "./inbox-model";
import type { AttentionHandlers } from "./use-attention";

const SECTION_GLYPH: Record<AttentionVerb, LucideIcon> = {
  decide: UserCheck,
  review: ShieldCheck,
  unblock: TriangleAlert,
  open: ArrowUpRight,
  inspect: Bot,
  resolve: ArrowLeftRight,
  assess: ScanSearch,
  view_run: Files,
};

/** A kind whose glyph says more than its verb's (I-STA-9 §4.13). Any other kind wears its verb's. */
const KIND_GLYPH: Record<string, LucideIcon> = {
  behind_source: GitCompareArrows,
  agreement_revoked: FileX,
  // Two live tickets changing the same files: never the sync-conflict glyph.
  overlap: Files,
  flow_proposal: Workflow,
};

/** A quiet word button in the page's strips: drawn at the strip's height, 44px under a finger through an invisible area. */
function StripButton({ className, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "relative inline-flex h-full min-h-0 shrink-0 cursor-pointer items-center rounded-md px-2 text-label font-medium whitespace-nowrap text-text-secondary outline-none before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] hover:text-foreground focus-ring-inset",
        className,
      )}
    />
  );
}

/**
 * The strip over the list: which of the two lists is on screen, each with its count, and the one
 * act on everything in it. The counts and the act are the page's scope, never a hidden workspace.
 */
export function InboxToolbar({
  view,
  unread,
  cleared,
  onView,
  onClearAll,
  onRestoreAll,
}: {
  view: InboxView;
  unread: number;
  cleared: number;
  onView: (view: InboxView) => void;
  onClearAll: () => void;
  onRestoreAll: () => void;
}) {
  const lists = [
    { value: "unread", label: "Unread", count: unread },
    { value: "cleared", label: "Cleared", count: cleared },
  ] as const;
  return (
    <div data-attention-toolbar="" className="sticky top-0 z-[3] flex h-9 shrink-0 items-center justify-between gap-2 border-b bg-background pr-2 pl-3 @min-[860px]/inbox:pr-4">
      <div role="group" aria-label="Which items" className={SEGMENT_TRACK}>
        {lists.map((list) => (
          <button
            key={list.value}
            type="button"
            aria-pressed={view === list.value}
            data-attention-filter={list.value}
            onClick={() => onView(list.value)}
            className={cn(SEGMENT, "cursor-pointer", view === list.value ? SEGMENT_PRESSED : SEGMENT_IDLE)}
          >
            {list.label}
            <span className="font-normal text-text-tertiary tabular-nums">{list.count}</span>
          </button>
        ))}
      </div>
      {view === "unread" && unread > 0 ? (
        <StripButton data-attention-clear-all="" onClick={onClearAll}>
          Clear all
        </StripButton>
      ) : null}
      {view === "cleared" && cleared > 0 ? (
        <StripButton data-attention-unread-all="" onClick={onRestoreAll}>
          Mark all unread
        </StripButton>
      ) : null}
    </div>
  );
}

/** What was just cleared or restored, and the way back. It goes on its own after a few seconds (use-attention.ts). */
export function UndoBar({ change, onUndo, onDismiss }: { change: ReadChange; onUndo: () => void; onDismiss: () => void }) {
  return (
    <div
      role="status"
      data-attention-undo-bar=""
      className="fixed right-3 bottom-20 left-3 z-50 flex items-center gap-1 rounded-lg border bg-popover py-2 pr-2 pl-4 text-body shadow-lg md:bottom-5 md:left-auto"
    >
      <span className="mr-auto pr-3">{readChangeText(change)}</span>
      <Button size="sm" variant="outline" className="pointer-coarse:h-10" data-attention-undo="" onClick={onUndo}>
        Undo
      </Button>
      <Button size="icon" variant="ghost" className="text-text-tertiary pointer-coarse:size-10" aria-label="Close" title="Close" onClick={onDismiss}>
        <X />
      </Button>
    </div>
  );
}

/** A section: its sticky header folds it, and a folded section draws no rows. */
export function InboxSection({
  section,
  folded,
  onToggle,
  onClear,
  onRestore,
  children,
}: {
  section: AttentionSection;
  folded: boolean;
  onToggle: () => void;
  /** Mark every row of the section as read: the Unread list's. */
  onClear?: () => void;
  /** Mark every row of the section as unread: the Cleared list's. */
  onRestore?: () => void;
  children: ReactNode;
}) {
  const first = section.rows[0]!;
  const Glyph = KIND_GLYPH[first.kind] ?? SECTION_GLYPH[first.action.verb] ?? ArrowUpRight;
  return (
    <section aria-label={section.label} data-attention-section={section.kind}>
      {/* It sticks under the toolbar. The section's act sits beside the fold button, never inside it. */}
      <div className={cn("sticky top-9 z-[2] flex h-[34px] items-center border-b bg-surface-sunken @max-[860px]/inbox:h-9", (onClear || onRestore) && "pr-2 @min-[860px]/inbox:pr-4")}>
        <h2 className="m-0 h-full min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={!folded}
            onClick={onToggle}
            className={cn(
              "relative flex size-full min-h-0 cursor-pointer items-center gap-2 pl-3 text-left text-label font-semibold text-text-secondary outline-none before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] focus-ring-inset",
              onClear || onRestore ? "pr-2" : "pr-4",
            )}
          >
            <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 text-text-tertiary motion-safe:transition-transform", folded && "-rotate-90")} />
            <Glyph aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">{section.label}</span>
            <span className="font-normal text-text-tertiary tabular-nums">{section.rows.length}</span>
            <span className="ml-auto shrink-0 font-normal text-text-tertiary tabular-nums">{`oldest ${formatAgo(oldestAge(section.rows))}`}</span>
          </button>
        </h2>
        {onClear ? (
          <StripButton data-attention-clear-section={section.kind} aria-label={`Clear all in ${section.label}`} onClick={onClear}>
            Clear
          </StripButton>
        ) : null}
        {onRestore ? (
          <StripButton data-attention-unread-section={section.kind} aria-label={`Mark all unread in ${section.label}`} onClick={onRestore}>
            Mark unread
          </StripButton>
        ) : null}
      </div>
      {folded ? null : <div role="list">{children}</div>}
    </section>
  );
}

/**
 * What acting on a row does, from a click anywhere on it or from Enter: one that opens in place
 * opens or closes; everything else goes where it names.
 */
export function actOnRow(
  row: AttentionRow,
  state: { busy: boolean; expanded: boolean },
  handlers: AttentionHandlers,
  onExpand: (open: boolean) => void,
): void {
  if (state.busy) return;
  if (decidedInPlace(row) || (unfolds(row) && attentionGo(row) !== null)) onExpand(!state.expanded);
  else if (row.incoming || attentionGo(row) !== null) handlers.act(row);
}

const WIDE_GRID = "@min-[860px]/inbox:grid-cols-[6px_68px_minmax(0,1.05fr)_minmax(0,1fr)_132px_36px_auto]";
const WIDE_GRID_ONE_WS = "@min-[860px]/inbox:grid-cols-[6px_68px_minmax(0,1.05fr)_minmax(0,1fr)_36px_auto]";

/**
 * The row's controls, against the right edge. Each row is its own grid, so wide the cluster has
 * room for the widest set (View run, mark as read, dismiss) whatever it holds: the columns before
 * it then line up from row to row, and any slack falls between the age and the action.
 */
const CONTROLS =
  "col-start-3 row-[1/span_3] flex items-center justify-end self-center @min-[860px]/inbox:col-auto @min-[860px]/inbox:row-auto @min-[860px]/inbox:min-w-[140px]";

/** An icon button in the cluster: under a finger 44px tall, and narrow enough that three fit a phone. */
const ICON_CLASS =
  "inline-flex h-10 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-text-tertiary outline-none hover:bg-surface-selected hover:text-foreground focus-ring aria-disabled:cursor-default aria-disabled:opacity-50 pointer-coarse:h-11 @min-[860px]/inbox:size-7";

export function InboxRow({
  row,
  allWorkspaces,
  isNew,
  isCleared = false,
  selected,
  busy,
  expanded,
  active,
  handlers,
  onExpand,
  rowRef,
}: {
  row: AttentionRow;
  /** All workspaces: the row names its workspace. */
  allWorkspaces: boolean;
  isNew: boolean;
  /** Marked as read in this browser: drawn quieter, and it offers Mark as unread. */
  isCleared?: boolean;
  /** Its ticket is open in the drawer. */
  selected: boolean;
  /** A write is running for it. */
  busy: boolean;
  /** It is open in place. */
  expanded: boolean;
  /** It holds the list's one tab stop: it and its buttons are in the tab order. */
  active: boolean;
  handlers: AttentionHandlers;
  onExpand: (open: boolean) => void;
  rowRef?: (element: HTMLElement | null) => void;
}) {
  const placeId = useId();
  const incoming = row.incoming;
  const subject = incoming ? incoming.key.split("#").at(-1) : rowSubject(row);
  const named = subject ? `${subject} ${row.title}` : row.title;
  const verb = row.action.verb;
  const resolves = verb === "resolve";
  const grouped = unfolds(row);
  const todo = unblockTodo(row);
  const tabIndex = active ? 0 : -1;
  // A row that names nothing to open is not actionable at all. A busy row keeps its buttons
  // focusable (`aria-disabled`, not `disabled`): disabling the focused button would drop focus to the page.
  const inert = attentionGo(row) === null && !decidedInPlace(row);
  const age = formatAgo(row.ageSeconds);
  const readTo = isCleared ? handlers.restore : handlers.clear;
  const readControl = readTo ? (
    <button
      type="button"
      tabIndex={tabIndex}
      aria-disabled={busy || undefined}
      {...(isCleared ? { "data-attention-unread": row.key } : { "data-attention-clear": row.key })}
      aria-label={`${isCleared ? "Mark as unread" : "Mark as read"}: ${named}`}
      title={isCleared ? "Mark as unread" : "Mark as read"}
      onClick={() => {
        if (!busy) readTo([row]);
      }}
      className={ICON_CLASS}
    >
      {isCleared ? <RotateCcw aria-hidden className="size-3.5" /> : <Check aria-hidden className="size-3.5" />}
    </button>
  ) : null;

  return (
    <div
      role="listitem"
      ref={rowRef}
      tabIndex={tabIndex}
      aria-current={selected ? "true" : undefined}
      aria-busy={busy || undefined}
      aria-expanded={grouped ? expanded : undefined}
      aria-controls={grouped && expanded ? placeId : undefined}
      data-attention-row={row.key}
      data-attention-kind={row.kind}
      data-attention-cleared={isCleared ? "" : undefined}
      // Where the drawer returns focus when it closes (detail/focus-return.ts).
      data-identifier={row.ref ?? undefined}
      onClick={(event) => {
        // The buttons and whatever is open in place do their own thing.
        if ((event.target as HTMLElement).closest("button, a, input, form, [data-attention-conflict], [data-attention-children], [data-attention-flow]")) return;
        actOnRow(row, { busy, expanded }, handlers, onExpand);
      }}
      className={cn(
        "group/row relative grid cursor-pointer grid-cols-[6px_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-px border-b border-border/60 py-[9px] pr-2 pl-3 outline-none hover:bg-surface-hover focus-ring-inset",
        "@min-[860px]/inbox:min-h-[38px] @min-[860px]/inbox:items-center @min-[860px]/inbox:gap-x-3 @min-[860px]/inbox:gap-y-0 @min-[860px]/inbox:py-0 @min-[860px]/inbox:pr-4 @min-[860px]/inbox:pl-4",
        incoming ? (allWorkspaces
          ? "@min-[860px]/inbox:grid-cols-[6px_90px_minmax(0,1.15fr)_minmax(0,0.85fr)_110px_36px_auto]"
          : "@min-[860px]/inbox:grid-cols-[6px_90px_minmax(0,1.15fr)_minmax(0,0.85fr)_36px_auto]")
          : allWorkspaces ? WIDE_GRID : WIDE_GRID_ONE_WS,
        selected && "bg-surface-selected hover:bg-surface-selected",
        busy && "opacity-60",
      )}
    >
      <span className="col-start-1 row-start-1 self-center @min-[860px]/inbox:col-auto @min-[860px]/inbox:row-auto">
        {isNew && !isCleared ? (
          <span data-attention-new="" title="New since you last looked" className="block size-1.5 rounded-full bg-[var(--status-task-in_progress)]">
            <span className="sr-only">New</span>
          </span>
        ) : null}
      </span>
      <span className={cn("hidden truncate text-label text-text-tertiary @min-[860px]/inbox:block", !row.proposal && "font-mono")} title={subject ?? row.proposal?.flow}>
        {incoming ? <span className="flex items-center gap-1.5 text-foreground">
          <ProviderMark providerId={incoming.ref.providerId} className="size-4 shrink-0" />
          <span className="truncate">{incoming.ref.providerId === "github" ? "#" : ""}{subject}</span>
        </span> : subjectCell(row)}
      </span>
      <span
        className={cn(
          "col-start-2 row-start-1 min-w-0 truncate text-body @max-[860px]/inbox:line-clamp-2 @max-[860px]/inbox:whitespace-normal @max-[860px]/inbox:text-reading @min-[860px]/inbox:col-auto @min-[860px]/inbox:row-auto",
          isCleared ? "text-text-secondary" : isNew ? "font-semibold text-foreground" : "font-medium text-foreground",
        )}
        title={row.title}
      >
        {row.title}
      </span>
      <span
        data-attention-detail=""
        className={cn("col-start-2 row-start-2 min-w-0 truncate text-label @max-[860px]/inbox:line-clamp-2 @max-[860px]/inbox:whitespace-normal @max-[860px]/inbox:text-body @min-[860px]/inbox:col-auto @min-[860px]/inbox:row-auto", isCleared ? "text-text-tertiary" : "text-text-secondary")}
      >
        {row.conflict ? (
          <>
            <span className="font-medium text-foreground">{row.conflict.field}</span> differs between two devices
          </>
        ) : todo ? (
          <>
            {row.detail} · <span className="font-medium text-foreground">{todo}</span>
          </>
        ) : (
          row.detail
        )}
      </span>
      <span className="col-start-2 row-start-3 mt-[3px] flex min-w-0 items-center gap-1.5 text-label text-text-tertiary @min-[860px]/inbox:hidden">
        {incoming && <ProviderMark providerId={incoming.ref.providerId} className="size-4 shrink-0" />}
        {subject && !incoming ? (
          <>
            <span className="shrink-0 font-mono">{subject}</span>
            <span aria-hidden>·</span>
          </>
        ) : null}
        {row.proposal ? (
          <>
            <span className="min-w-0 truncate">{row.proposal.flow}</span>
            <span aria-hidden>·</span>
          </>
        ) : null}
        {allWorkspaces ? (
          <>
            <span className="min-w-0 truncate">{row.workspace}</span>
            <span aria-hidden>·</span>
          </>
        ) : null}
        <time dateTime={row.since} title={row.since} className="shrink-0 tabular-nums">
          {ageText(row)}
        </time>
      </span>
      {allWorkspaces ? (
        <span className="hidden min-w-0 justify-end @min-[860px]/inbox:flex">
          <span
            className="staple-row-workspace"
            // The task row's pill, allowed the whole column before it truncates.
            style={{ maxWidth: "100%" }}
            data-attention-workspace={row.workspace}
            title={`Workspace: ${row.workspace}`}
          >
            {row.workspace}
          </span>
        </span>
      ) : null}
      <time dateTime={row.since} title={row.since} className="hidden text-right text-label text-text-tertiary tabular-nums @min-[860px]/inbox:block">
        <span aria-hidden>{age}</span>
        <span className="sr-only">{ageText(row)}</span>
      </time>
      {incoming ? (
        <div className={cn(CONTROLS, "text-text-secondary")}>
          <Button variant="ghost" size="sm" tabIndex={tabIndex} className="hidden gap-1 @min-[860px]/inbox:inline-flex" onClick={() => handlers.act(row)}>
            Preview <ChevronRight className="size-3" />
          </Button>
          <Button variant="ghost" size="icon" tabIndex={tabIndex} className="pointer-coarse:h-11" aria-label={`Link existing task to ${incoming.key}`} title="Link existing" onClick={() => handlers.link?.(row)}><Link2 /></Button>
          <Button variant="ghost" size="icon" asChild className="pointer-coarse:h-11">
            <a href={incoming.url} target="_blank" rel="noopener noreferrer" tabIndex={tabIndex} title="Open externally" aria-label={`Open externally · ${incoming.key}`}><ExternalLink /></a>
          </Button>
          {readControl}
        </div>
      ) : (
        <div className={CONTROLS}>
          <RowAction
            row={row}
            label={`${actionWord(verb)} ${named}`}
            inert={inert}
            busy={busy}
            expanded={expanded}
            placeId={placeId}
            tabIndex={tabIndex}
            handlers={handlers}
            onExpand={onExpand}
          />
          {readControl}
          {row.dismissible ? (
            <button
              type="button"
              tabIndex={tabIndex}
              aria-disabled={busy || undefined}
              data-attention-dismiss={row.key}
              // Dismissing an Overlap row records Proceed anyway (DESIGN-SPEC §4.13): both keep working.
              aria-label={`${row.kind === "overlap" ? "Proceed anyway" : "Dismiss"} ${named}`}
              title={row.kind === "overlap" ? "Proceed anyway: both keep working" : "Dismiss"}
              onClick={() => {
                if (!busy) handlers.dismiss(row);
              }}
              className={ICON_CLASS}
            >
              <X aria-hidden className="size-3.5" />
            </button>
          ) : null}
        </div>
      )}
      {grouped && expanded ? (
        <ChildrenInPlace id={placeId} row={row} tabIndex={tabIndex} handlers={handlers} />
      ) : null}
      {resolves && expanded ? (
        <ConflictInPlace
          id={placeId}
          row={row}
          conflict={row.conflict}
          busy={busy}
          tabIndex={tabIndex}
          handlers={handlers}
        />
      ) : null}
      {row.stage && expanded ? <StageInPlace id={placeId} row={row} stage={row.stage} busy={busy} tabIndex={tabIndex} handlers={handlers} /> : null}
      {row.proposal && expanded ? <ProposalInPlace id={placeId} row={row} proposal={row.proposal} allWorkspaces={allWorkspaces} busy={busy} tabIndex={tabIndex} handlers={handlers} /> : null}
    </div>
  );
}

const ACTION_CLASS =
  "inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-[3px] rounded-md text-label font-medium whitespace-nowrap text-text-tertiary outline-none hover:bg-surface-selected group-hover/row:text-foreground group-focus-visible/row:text-foreground focus-visible:text-foreground focus-ring disabled:pointer-events-none disabled:opacity-50 aria-disabled:cursor-default aria-disabled:opacity-50 pointer-coarse:h-11 @min-[860px]/inbox:h-[26px] @min-[860px]/inbox:w-auto @min-[860px]/inbox:px-2";

/**
 * The row's one action, a real button named after the row. Compact, it is a square chevron
 * with the verb only in its name, except one that opens the row in place, which keeps its word.
 */
function RowAction({
  row,
  label,
  inert,
  busy,
  expanded,
  placeId,
  tabIndex,
  handlers,
  onExpand,
}: {
  row: AttentionRow;
  label: string;
  /** Nothing to open: the row has no ticket, run or conflict. */
  inert: boolean;
  busy: boolean;
  expanded: boolean;
  placeId: string;
  tabIndex: number;
  handlers: AttentionHandlers;
  onExpand: (open: boolean) => void;
}) {
  const verb = row.action.verb;
  const opens = decidedInPlace(row);
  const Chevron = opens ? (expanded ? ChevronUp : ChevronDown) : ChevronRight;
  const className = cn(ACTION_CLASS, opens ? "px-2" : "w-9");
  const content = (
    <>
      <span className={opens ? undefined : "hidden @min-[860px]/inbox:inline"}>{actionWord(verb)}</span>
      <Chevron aria-hidden className="size-3.5 shrink-0" />
    </>
  );

  return (
    <button
      type="button"
      tabIndex={tabIndex}
      disabled={inert}
      aria-disabled={busy || undefined}
      aria-label={label}
      aria-expanded={opens ? expanded : undefined}
      aria-controls={opens && expanded ? placeId : undefined}
      data-attention-action={verb}
      onClick={() => {
        if (busy) return;
        if (opens) onExpand(!expanded);
        else handlers.act(row);
      }}
      className={className}
    >
      {content}
    </button>
  );
}

/**
 * A row that stands for several tickets, opened in place (I-STA-9 §4.13): one 36px sub-row per
 * ticket (status, reference, title, its pill) with the answers as small text buttons, eight at
 * most, then `and N more`. An answer is a short form in place; the row leaves once every ticket
 * on it has one. The sub-rows' buttons join the tab order only while the row is the active one.
 */
function ChildrenInPlace({ id, row, tabIndex, handlers }: { id: string; row: AttentionRow; tabIndex: number; handlers: AttentionHandlers }) {
  const { shown, more } = subRows(row.children);
  const behind = row.kind === "behind_source";
  return (
    <div
      id={id}
      role="group"
      aria-label={`Tickets on ${row.title}`}
      data-attention-children=""
      className="col-[2/-1] row-start-4 flex cursor-default flex-col pt-1.5 pb-1 text-label @min-[860px]/inbox:col-[3/-1] @min-[860px]/inbox:row-auto @min-[860px]/inbox:pt-0 @min-[860px]/inbox:pb-2"
    >
      {shown.map((child) => (
        <div key={`${child.workspace}/${child.issueId}`} className="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 py-1" data-attention-child={child.identifier} data-state={child.pillState}>
          {child.status ? <StatusIcon status={child.status} category={statusCategory(child.status)} className="shrink-0" /> : null}
          <span className="shrink-0 font-mono text-caption text-text-tertiary">{child.identifier}</span>
          <span className="min-w-0 flex-1 truncate text-foreground">{child.title ?? child.identifier}</span>
          {behind && child.fromRevision && child.toRevision ? <Rev pill={{ state: child.pillState, text: `${child.fromRevision} → ${child.toRevision}` }} /> : null}
          {!behind && child.claimedBy ? <span className="shrink-0 text-caption text-text-secondary">{child.claimedBy} keeps its claim</span> : null}
          {behind && row.ref ? (
            <AnswerButtons
              size="xs"
              tabIndex={tabIndex}
              className="w-full items-end @min-[860px]/inbox:w-auto"
              formClassName="w-full max-w-md self-stretch"
              target={{
                ws: child.workspace ?? row.workspace,
                source: { ref: row.ref, workspace: null, name: row.title },
                revision: child.toRevision,
                consumer: { ref: child.identifier, workspace: child.workspace, isDone: child.isDone },
              }}
              onSaved={() => handlers.answered?.()}
            />
          ) : null}
        </div>
      ))}
      {more > 0 ? <p className="m-0 py-1 text-caption text-text-secondary">and {more} more</p> : null}
      {behind && row.ref && shown[0] ? (
        <p className="m-0 py-1 text-caption text-text-secondary" data-attention-see-changes="">
          <SeeWhatChanged
            tabIndex={tabIndex}
            className="text-caption"
            target={{
              source: { ref: row.ref },
              to: shown[0].toRevision,
              for: [{ ref: shown[0].identifier, workspace: shown[0].workspace ?? row.workspace }],
            }}
          >
            See what changed{shown[0].fromRevision && shown[0].toRevision ? ` · ${shown[0].fromRevision} → ${shown[0].toRevision}` : ""}
          </SeeWhatChanged>
        </p>
      ) : null}
    </div>
  );
}

/** A sync conflict opened under its row: both values, when the row carries them, and which to keep. */
function ConflictInPlace({
  id,
  row,
  conflict,
  busy,
  tabIndex,
  handlers,
}: {
  id: string;
  row: AttentionRow;
  conflict: AttentionRow["conflict"];
  busy: boolean;
  tabIndex: number;
  handlers: AttentionHandlers;
}) {
  const sides = [
    { take: "local" as const, label: "This device", value: conflict ? conflictValue(conflict.localValue) : null, button: "Keep this device's" },
    { take: "remote" as const, label: "Other device", value: conflict ? conflictValue(conflict.remoteValue) : null, button: "Take the other's" },
  ];
  return (
    <div
      id={id}
      data-attention-conflict=""
      className="col-[2/-1] row-start-4 grid cursor-default grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 pt-2 pb-1 text-label @min-[860px]/inbox:col-[3/-1] @min-[860px]/inbox:row-auto @min-[860px]/inbox:grid-cols-[auto_minmax(0,1fr)_auto] @min-[860px]/inbox:pt-0.5 @min-[860px]/inbox:pb-3"
    >
      {sides.map((side) => (
        <div key={side.take} className="contents">
          <span className="col-span-full -mb-1 text-text-tertiary @min-[860px]/inbox:col-auto @min-[860px]/inbox:mb-0">{side.label}</span>
          <span className="min-w-0 truncate font-mono text-text-secondary" title={side.value ?? undefined}>
            {side.value}
          </span>
          <Button
            variant="outline"
            size="sm"
            tabIndex={tabIndex}
            aria-disabled={busy || undefined}
            data-attention-take={side.take}
            onClick={() => {
              if (!busy) handlers.resolve(row, side.take);
            }}
            className="pointer-coarse:min-h-11"
          >
            {side.button}
          </Button>
        </div>
      ))}
    </div>
  );
}

/** Loading: the list's own shape, so the page does not jump when the rows arrive. */
export function InboxSkeleton() {
  const widths = Array.from({ length: 9 }, (_, i) => ({ title: 52 + ((i * 37) % 40), why: 40 + ((i * 23) % 45) }));
  return (
    <div role="status" aria-busy="true" aria-live="polite" data-attention-loading="">
      <span className="sr-only">Loading</span>
      <div aria-hidden className="flex h-[34px] items-center border-b bg-surface-sunken pl-3 @max-[860px]/inbox:h-9">
        <Skeleton className="h-3 w-40 rounded-full" />
      </div>
      {widths.map((width, i) => (
        <div key={i} aria-hidden className="border-b border-border/60">
          <div className="hidden min-h-[38px] grid-cols-[6px_68px_minmax(0,1.05fr)_minmax(0,1fr)_36px_auto] items-center gap-x-3 pr-4 pl-4 @min-[860px]/inbox:grid">
            <span />
            <Skeleton className="h-3 w-[52px] rounded-full" />
            <Skeleton className="h-3 rounded-full" style={{ width: `${width.title}%` }} />
            <Skeleton className="h-3 rounded-full" style={{ width: `${width.why}%` }} />
            <Skeleton className="h-3 w-6 justify-self-end rounded-full" />
            {/* The controls' room (CONTROLS), so the columns stay put when the rows arrive. */}
            <span className="w-[140px]" />
          </div>
          <div className="flex flex-col gap-2 py-3 pr-4 pl-[28px] @min-[860px]/inbox:hidden">
            <Skeleton className="h-3.5 rounded-full" style={{ width: `${width.title}%` }} />
            <Skeleton className="h-3 rounded-full" style={{ width: `${width.why}%` }} />
            <Skeleton className="h-2.5 w-32 rounded-full" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** A workspace the page could not read: one row-height banner, above the rows. */
const FAILED_LINE =
  "flex min-h-[38px] items-center gap-2.5 border-b border-[var(--plain-risk-border)] bg-[var(--plain-risk-bg)] py-2 pr-3 pl-4 text-label text-[var(--plain-risk-fg)]";

export function FailedBanner({ workspace, message }: { workspace: string; message: string }) {
  return (
    <div data-attention-failed={workspace} className={FAILED_LINE}>
      <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0">{`Could not read ${workspace}: ${message}`}</span>
    </div>
  );
}

/** The foot of a one-workspace list: how many wait elsewhere, and the way to see them. */
export function ElsewhereLine({ count, onShowAll }: { count: number; onShowAll?: () => void }) {
  return (
    <p className="flex flex-wrap items-center gap-2 px-4 pt-3 pb-5 text-label text-text-tertiary">
      {`${count} more waiting in other workspaces.`}
      <button
        type="button"
        onClick={onShowAll}
        className="cursor-pointer rounded-sm font-medium text-foreground underline underline-offset-2 outline-none focus-ring pointer-coarse:min-h-11"
      >
        Show all workspaces
      </button>
    </p>
  );
}
