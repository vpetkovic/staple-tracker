/**
 * The Inbox's tab strip, subgroup headers and rows. Both the compact and wide layouts
 * name the next step. A button that changes work always has a separate explicit action.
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
  Clock,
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
import { type ComponentProps, type ReactNode, useId, useState } from "react";
import { createPortal } from "react-dom";
import { usePhoneHeaderSlot } from "@/lib/phone-header-slot";
import { useTopBarLensSlot } from "@/lib/top-bar-lens-slot";
import { ProviderMark } from "@/integrations/parts";
import { AnswerButtons } from "@/components/coordination/SourceAnswerForm";
import { SeeWhatChanged } from "@/components/review/SeeWhatChanged";
import { Rev } from "@/components/coordination/standing";
import { StatusIcon } from "@/components/task-list";
import { statusCategory } from "@/lib/settings";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SEGMENT, SEGMENT_IDLE, SEGMENT_PRESSED, SEGMENT_TRACK } from "@/components/ui/segmented";
import { canSnooze, type InboxView, type InboxRow as TriagedRow } from "@/lib/inbox-triage";
import { formatAgo } from "@/lib/claim";
import type { AttentionRow } from "@/lib/types";
import { cn } from "@/lib/utils";
import { type AttentionSection, ageText, attentionGo, rowSubject } from "./attention-model";
import { ProposalInPlace, StageInPlace } from "./FlowInPlace";
import { type AttentionVerb, type UpdateView, type ReadChange, actionWord, canDismissNotice, conflictValue, oldestAge, readChangeText, subRows, subjectCell, unblockTodo, unfolds } from "./inbox-model";
import { OverlapDetails } from "./OverlapDetails";
import { ResolveHold } from "./ResolveHold";
import { ConfirmDialog } from "@/settings/form/ConfirmDialog";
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

const TABS = [
  { view: "needs", label: "Needs you" },
  { view: "waiting", label: "Waiting" },
  { view: "updates", label: "Updates" },
] as const;

export function InboxToolbar({
  view,
  counts,
  incomplete,
  onView,
  updateView,
  read,
  onUpdateView,
  onMarkAll,
  children,
}: {
  view: InboxView;
  counts: Record<InboxView, number>;
  incomplete: boolean;
  onView: (view: InboxView) => void;
  updateView: UpdateView;
  read: number;
  onUpdateView: (view: UpdateView) => void;
  onMarkAll?: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const unread = updateView === "unread";
  const count = (value: number) => incomplete && !value ? "—" : value;
  const phone = usePhoneHeaderSlot();
  const top = useTopBarLensSlot();
  const slot = phone ?? top;
  const tabs = (
    <div data-attention-toolbar="" className={cn("flex h-11 min-w-0 items-center",
      slot ? "overflow-x-auto [scrollbar-width:none]" : "sticky top-0 z-[3] shrink-0 border-b bg-background px-2 @min-[480px]/inbox:px-3")}>
      <div
        role="tablist"
        aria-label="Inbox"
        className={SEGMENT_TRACK}
        onKeyDown={event => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          const at = TABS.findIndex(tab => tab.view === view);
          const next = event.key === "ArrowRight" ? (at + 1) % TABS.length
            : event.key === "ArrowLeft" ? (at + TABS.length - 1) % TABS.length
            : event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1 : -1;
          if (next < 0) return;
          event.preventDefault();
          event.currentTarget.querySelectorAll("button")[next]?.focus();
          if (next !== at) onView(TABS[next]!.view);
        }}
      >
        {TABS.map(tab => (
          <button
            key={tab.view}
            type="button"
            role="tab"
            id={`${id}-${tab.view}`}
            aria-selected={view === tab.view}
            tabIndex={view === tab.view ? 0 : -1}
            aria-controls={id}
            data-attention-filter={tab.view}
            onClick={() => { if (view !== tab.view) onView(tab.view); }}
            className={cn(SEGMENT, "cursor-pointer", phone && "px-2 max-[375px]:px-1 max-[350px]:text-caption",
              view === tab.view ? SEGMENT_PRESSED : SEGMENT_IDLE)}
          >
            {tab.label}
            <span className="font-normal text-text-secondary tabular-nums" title={incomplete ? "Some items may be missing" : undefined}>
              {count(counts[tab.view])}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
  return (
    <>
      {slot ? createPortal(tabs, slot) : tabs}
      <div id={id} role="tabpanel" aria-labelledby={`${id}-${view}`} className={cn("empty-host flex flex-1 flex-col", !slot && "[--inbox-toolbar:2.75rem]")}>
        {view === "updates" ? (
          <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-2 border-b px-2">
            <div role="group" aria-label="Show updates" className="flex h-10 items-center">
              <StripButton aria-pressed={unread} data-update-filter="unread" onClick={() => onUpdateView("unread")} className="aria-pressed:text-foreground">
                Unread {count(counts.updates)}
              </StripButton>
              <StripButton aria-pressed={!unread} data-update-filter="cleared" onClick={() => onUpdateView("cleared")} className="aria-pressed:text-foreground">
                Read {count(read)}
              </StripButton>
            </div>
            {onMarkAll && (
              <StripButton
                {...(unread ? { "data-attention-clear-all": "" } : { "data-attention-unread-all": "" })}
                onClick={onMarkAll}
                className="h-10"
              >
                {unread ? "Mark all read" : "Mark all unread"}
              </StripButton>
            )}
          </div>
        ) : null}
        {children}
      </div>
    </>
  );
}

function SnoozeMenu({ name, onSelect, tabIndex, group = false }: {
  name: string;
  onSelect: (until: number) => void;
  tabIndex?: number;
  group?: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <StripButton
          tabIndex={tabIndex}
          aria-label={`Snooze ${name}`}
          data-attention-snooze={group ? "group" : "row"}
          className="h-8 gap-1 pointer-coarse:h-10"
        >
          <Clock aria-hidden className="size-3.5" />
          {group ? "Snooze group" : "Snooze"}
        </StripButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem className="pointer-coarse:min-h-11" onSelect={() => onSelect(Date.now() + 3_600_000)}>In one hour</DropdownMenuItem>
        <DropdownMenuItem className="pointer-coarse:min-h-11" onSelect={() => {
          const morning = new Date();
          morning.setDate(morning.getDate() + 1);
          onSelect(morning.setHours(9, 0, 0, 0));
        }}>Tomorrow at 9 AM</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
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
  onSnooze,
  children,
}: {
  section: AttentionSection;
  folded: boolean;
  onToggle: () => void;
  /** Mark every row of the section as read: the Unread list's. */
  onClear?: () => void;
  /** Mark every row of the section as unread: the Cleared list's. */
  onRestore?: () => void;
  onSnooze?: (until: number) => void;
  children: ReactNode;
}) {
  const first = section.rows[0]!;
  const Glyph = KIND_GLYPH[first.kind] ?? SECTION_GLYPH[first.action.verb] ?? ArrowUpRight;
  return (
    <section aria-label={section.label} data-attention-section={section.kind}>
      {/* Only the inline toolbar needs room above a sticky group. The section's act sits beside the fold button, never inside it. */}
      <div className={cn("sticky top-[var(--inbox-toolbar,0px)] z-[2] flex h-9 items-center border-b bg-surface-sunken pointer-coarse:h-11", (onClear || onRestore || onSnooze) && "pr-2 @min-[860px]/inbox:pr-4")}>
        <h2 className="m-0 h-full min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={!folded}
            onClick={onToggle}
            className={cn(
              "relative flex size-full min-h-0 cursor-pointer items-center gap-2 pl-3 text-left text-label font-semibold text-text-secondary outline-none before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] focus-ring-inset",
              onClear || onRestore || onSnooze ? "pr-2" : "pr-4",
            )}
          >
            <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 text-text-tertiary motion-safe:transition-transform", folded && "-rotate-90")} />
            <Glyph aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">{section.label}</span>
            <span className="font-normal text-text-tertiary tabular-nums">{section.rows.length}</span>
            <span className="ml-auto shrink-0 font-normal text-text-tertiary tabular-nums @max-[460px]/inbox:hidden">{`oldest ${formatAgo(oldestAge(section.rows))}`}</span>
          </button>
        </h2>
        {onSnooze && <SnoozeMenu group name={`all ${section.rows.length} in ${section.label}`} onSelect={onSnooze} />}
        {onClear ? (
          <StripButton data-attention-clear-section={section.kind} aria-label={`Mark all read in ${section.label}`} onClick={onClear}>
            Mark read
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
 * What acting on a row does, from a click anywhere on it or from Enter: a conflict opens or
 * closes in place; everything else goes where it names.
 */
export function actOnRow(
  row: AttentionRow,
  state: { busy: boolean; expanded: boolean },
  handlers: AttentionHandlers,
  onExpand: (open: boolean) => void,
): void {
  if (state.busy) return;
  if (row.action.verb === "resolve" || unfolds(row)) onExpand(!state.expanded);
  else if (row.incoming || attentionGo(row)) handlers.act(row);
}

const WIDE_GRID = "@min-[860px]/inbox:grid-cols-[6px_68px_minmax(0,1.05fr)_minmax(0,1fr)_132px_36px_auto]";
const WIDE_GRID_ONE_WS = "@min-[860px]/inbox:grid-cols-[6px_68px_minmax(0,1.05fr)_minmax(0,1fr)_36px_auto]";

/** On phones the next step sits below the text, leaving room for a complete label. */
const CONTROLS =
  "col-[2/-1] row-start-4 flex min-w-0 flex-wrap items-center gap-1 self-center @min-[860px]/inbox:col-auto @min-[860px]/inbox:row-auto @min-[860px]/inbox:min-w-[145px] @min-[860px]/inbox:justify-end";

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
  row: AttentionRow & Partial<TriagedRow>;
  /** All workspaces: the row names its workspace. */
  allWorkspaces: boolean;
  isNew: boolean;
  /** Marked as read in this browser: drawn quieter, and it offers Mark as unread. */
  isCleared?: boolean;
  /** Its ticket is open in the drawer. */
  selected: boolean;
  /** A write is running for it. */
  busy: boolean;
  /** Its panel is open. */
  expanded: boolean;
  /** It holds the list's one tab stop: it and its buttons are in the tab order. */
  active: boolean;
  handlers: AttentionHandlers;
  onExpand: (open: boolean) => void;
  rowRef?: (element: HTMLElement | null) => void;
}) {
  const conflictId = useId();
  const [confirming, setConfirming] = useState(false);
  const incoming = row.incoming;
  const subject = incoming ? incoming.key.split("#").at(-1) : rowSubject(row);
  const named = subject ? `${subject} ${row.title}` : row.title;
  const verb = row.action.verb;
  const resolves = verb === "resolve";
  const grouped = unfolds(row);
  const cta = row.cta ?? (row.kind === "overlap" ? "Review overlap" : actionWord(verb));
  const todo = unblockTodo(row);
  const tabIndex = active ? 0 : -1;
  // A row that names nothing to open is not actionable at all. A busy row keeps its buttons
  // focusable (`aria-disabled`, not `disabled`): disabling the focused button would drop focus to the page.
  const inert = !grouped && attentionGo(row) === null;
  const age = formatAgo(row.ageSeconds);
  const readTo = row.lane === "updates" ? (isCleared ? handlers.restore : handlers.clear) : undefined;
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
      className={ACTION_CLASS}
    >
      {isCleared ? <RotateCcw aria-hidden className="size-3.5" /> : <Check aria-hidden className="size-3.5" />}
      {isCleared ? "Mark unread" : "Mark read"}
    </button>
  ) : null;
  const reminder = row.snoozedUntil ? new Date(row.snoozedUntil) : null;
  const snoozeControl = !busy && handlers.snooze && (reminder ? (
    <button
      type="button"
      tabIndex={tabIndex}
      onClick={() => handlers.snooze?.([row], null)}
      className={ACTION_CLASS}
      aria-label={`Wake now · ${named}`}
      data-attention-wake=""
    >
      <Clock aria-hidden className="size-3.5" /> Wake now
    </button>
  ) : row.lane === "needs" && canSnooze(row) ? (
    <SnoozeMenu name={named} tabIndex={tabIndex} onSelect={until => handlers.snooze?.([row], until)} />
  ) : null);

  return (
    <div
      role="listitem"
      ref={rowRef}
      tabIndex={tabIndex}
      aria-current={selected ? "true" : undefined}
      aria-busy={busy || undefined}
      aria-expanded={grouped ? expanded : undefined}
      aria-controls={grouped && expanded ? conflictId : undefined}
      data-attention-row={row.key}
      data-attention-kind={row.kind}
      data-attention-cleared={isCleared ? "" : undefined}
      // Where the drawer returns focus when it closes (detail/focus-return.ts).
      data-identifier={row.ref ?? undefined}
      onClick={(event) => {
        if (!event.currentTarget.contains(event.target as Node)) return;
        // The buttons and the conflict's own buttons do their own thing.
        if ((event.target as HTMLElement).closest("button, a, input, form, [data-attention-conflict], [data-attention-children], [data-attention-flow], [data-inbox-panel]")) return;
        actOnRow(row, { busy, expanded }, handlers, onExpand);
      }}
      className={cn(
        "group/row relative grid cursor-pointer grid-cols-[6px_minmax(0,1fr)] items-start gap-x-2.5 gap-y-px border-b border-border/60 py-[9px] pr-2 pl-3 outline-none hover:bg-surface-hover focus-ring-inset",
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
        title={todo ? `${row.detail} · ${todo}` : row.detail}
        className={cn("col-start-2 row-start-2 min-w-0 truncate text-label @max-[860px]/inbox:line-clamp-2 @max-[860px]/inbox:whitespace-normal @max-[860px]/inbox:text-body @min-[860px]/inbox:col-auto @min-[860px]/inbox:row-auto", isCleared ? "text-text-tertiary" : "text-text-secondary")}
      >
        {reminder && (
          <time className="font-medium text-foreground" dateTime={reminder.toISOString()}>
            Returns {reminder.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} ·{" "}
          </time>
        )}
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
        {subject ? (
          <>
            <span className="shrink-0 font-mono">{incoming?.ref.providerId === "github" ? "#" : ""}{subject}</span>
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
          <Button variant="ghost" size="sm" tabIndex={tabIndex} className="gap-1 pointer-coarse:min-h-11" onClick={() => handlers.act(row)}>
            Preview <ChevronRight className="size-3" />
          </Button>
          <Button variant="ghost" size="icon" tabIndex={tabIndex} className="pointer-coarse:h-11" aria-label={`Link existing task to ${incoming.key}`} title="Link existing" onClick={() => handlers.link?.(row)}><Link2 /></Button>
          <Button variant="ghost" size="icon" asChild className="pointer-coarse:h-11">
            <a href={incoming.url} target="_blank" rel="noopener noreferrer" tabIndex={tabIndex} title="Open externally" aria-label={`Open externally · ${incoming.key}`}><ExternalLink /></a>
          </Button>
          {snoozeControl}
        </div>
      ) : (
        <div className={CONTROLS}>
          <RowAction
            row={row}
            label={`${cta} ${named}`}
            cta={cta}
            inert={inert}
            busy={busy}
            expanded={expanded}
            conflictId={conflictId}
            tabIndex={tabIndex}
            handlers={handlers}
            onExpand={onExpand}
          />
          {readControl}
          {snoozeControl}
          {row.acknowledgeable && handlers.acknowledge && (
            <>
              <button type="button" tabIndex={tabIndex} className={ACTION_CLASS} aria-disabled={busy || undefined}
                data-inbox-acknowledge={row.key} onClick={() => { if (!busy) setConfirming(true); }}>
                Mark handled
              </button>
              {confirming && <ConfirmDialog
                open
                title={`Mark ${subject ?? row.title} handled?`}
                description={`This removes this notice for everyone in ${row.workspace}. ${row.kind === "run_stopped" ? "The run stays stopped." : "The finding stays open at its current priority."}`}
                confirmLabel="Mark handled"
                onCancel={() => setConfirming(false)}
                onConfirm={() => {
                  setConfirming(false);
                  handlers.acknowledge?.(row);
                }}
              />}
            </>
          )}
          {canDismissNotice(row) ? (
            <button
              type="button"
              tabIndex={tabIndex}
              aria-disabled={busy || undefined}
              data-attention-dismiss={row.key}
              aria-label={`Dismiss notice for ${named} in ${row.workspace}`}
              title={`Dismiss this notice in ${row.workspace}`}
              onClick={() => {
                if (!busy) handlers.dismiss(row);
              }}
              className={ACTION_CLASS}
            >
              Dismiss
            </button>
          ) : null}
        </div>
      )}
      {grouped && expanded && (row.kind === "overlap" || row.triage?.hold) ? (
        <div id={conflictId} data-inbox-panel="" className="col-[2/-1] min-w-0 cursor-default py-2 @min-[860px]/inbox:col-[3/-1]">
          {row.kind === "overlap" ? (
            <OverlapDetails rows={row.overlaps ?? [row]} onChanged={() => handlers.answered?.()} />
          ) : (
            <ResolveHold row={row} onOpen={() => handlers.act(row)} onChanged={() => handlers.answered?.()} />
          )}
        </div>
      ) : expanded && row.stage ? (
        <StageInPlace id={conflictId} row={row} stage={row.stage} busy={busy} tabIndex={tabIndex} handlers={handlers} />
      ) : expanded && row.proposal ? (
        <ProposalInPlace id={conflictId} row={row} proposal={row.proposal} allWorkspaces={allWorkspaces} busy={busy} tabIndex={tabIndex} handlers={handlers} />
      ) : grouped && expanded ? (
        <ChildrenInPlace id={conflictId} row={row} tabIndex={tabIndex} handlers={handlers} />
      ) : null}
      {resolves && expanded ? (
        <ConflictInPlace
          id={conflictId}
          row={row}
          conflict={row.conflict}
          busy={busy}
          tabIndex={tabIndex}
          handlers={handlers}
        />
      ) : null}
    </div>
  );
}

const ACTION_CLASS =
  "inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md px-1 text-label font-medium whitespace-nowrap text-text-secondary outline-none hover:bg-surface-selected group-hover/row:text-foreground group-focus-visible/row:text-foreground focus-visible:text-foreground focus-ring disabled:pointer-events-none disabled:opacity-50 aria-disabled:cursor-default aria-disabled:opacity-50 pointer-coarse:h-11 @min-[860px]/inbox:h-[26px] @min-[860px]/inbox:w-auto @min-[860px]/inbox:px-2";

/** Labelled on every screen. The row, this button and Enter all follow the same path. */
function RowAction({
  row,
  label,
  cta,
  inert,
  busy,
  expanded,
  conflictId,
  tabIndex,
  handlers,
  onExpand,
}: {
  row: AttentionRow;
  label: string;
  cta: string;
  inert: boolean;
  busy: boolean;
  expanded: boolean;
  conflictId: string;
  tabIndex: number;
  handlers: AttentionHandlers;
  onExpand: (open: boolean) => void;
}) {
  const opensPanel = row.action.verb === "resolve" || unfolds(row);
  const Chevron = opensPanel ? (expanded ? ChevronUp : ChevronDown) : ChevronRight;
  return (
    <button
      type="button"
      tabIndex={tabIndex}
      disabled={inert}
      aria-disabled={busy || undefined}
      aria-label={label}
      aria-expanded={opensPanel ? expanded : undefined}
      aria-controls={opensPanel && expanded ? conflictId : undefined}
      data-attention-action={row.action.verb}
      onClick={() => actOnRow(row, { busy, expanded }, handlers, onExpand)}
      className={cn(ACTION_CLASS, "font-semibold text-foreground @max-[860px]/inbox:pl-0")}
    >
      {cta}
      <Chevron aria-hidden className="size-3.5 shrink-0" />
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
  const [showAll, setShowAll] = useState(false);
  const { shown, more } = subRows(row.children);
  const behind = row.kind === "behind_source";
  return (
    <div
      id={id}
      role="group"
      aria-label={`Tickets on ${row.title}`}
      data-attention-children=""
      className="col-[2/-1] row-start-5 flex cursor-default flex-col pt-1.5 pb-1 text-label @min-[860px]/inbox:col-[3/-1] @min-[860px]/inbox:row-auto @min-[860px]/inbox:pt-0 @min-[860px]/inbox:pb-2"
    >
      {(showAll && row.children ? row.children : shown).map((child) => (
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
      {more > 0 ? (
        <button type="button" tabIndex={tabIndex} onClick={() => setShowAll(!showAll)} className={cn(ACTION_CLASS, "self-start")}>
          {showAll ? "Show fewer" : `Show these and ${more} more`}
        </button>
      ) : null}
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
      className="col-[2/-1] row-start-5 grid cursor-default grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 pt-2 pb-1 text-label @min-[860px]/inbox:col-[3/-1] @min-[860px]/inbox:row-auto @min-[860px]/inbox:grid-cols-[auto_minmax(0,1fr)_auto] @min-[860px]/inbox:pt-0.5 @min-[860px]/inbox:pb-3"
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
