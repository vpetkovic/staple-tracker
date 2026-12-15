/**
 * Workspaces, under This computer: every workspace on this computer's list, where each one
 * lives, how it syncs and what needs fixing. The rail's foot opens it, and so do the switcher's
 * "Manage workspaces" and the palette. With nothing on the list it is the first run
 * (`WorkspacesOnboarding`).
 *
 * ONE READ. The rows are `GET /api/hub/workspaces` (lib/workspace-inventory.ts), asked once per
 * list version; what waits on a person in each workspace is the Inbox's own read, the count the
 * switcher shows too. Opening the page asks nothing the poll does not already carry.
 *
 * A table (`role="table"`, real header cells): "Needs attention" first, then "On this computer".
 * Rows are a roving list: Up and Down move, Enter opens (or locates a row that needs it), `L`
 * locates, Delete asks to remove, `N` adds a workspace and `/` focuses the filter (drawn from
 * seven workspaces). Removing asks in the row itself, after the server has said what removal
 * would do; it unregisters and deletes nothing. How each workspace syncs is Settings' business,
 * and the Sync chip and the line under the list go there.
 *
 * On a phone the same rows stack: two lines each, in one bordered list per group, and the page's
 * header carries the add button.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Database, Ellipsis, FolderGit2, Plus } from "lucide-react";
import { LoadingState, ProblemState } from "@/components/plain/States";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { workspaceHref } from "@/components/join/LinkJoinMount";
import { StateChip } from "@/settings/page/blocks";
import { previewUnregisterWorkspace, unregisterWorkspace, type AuthError } from "@/lib/api";
import { useAttentionRead } from "@/lib/attention";
import { unseenKeys } from "@/lib/inbox-seen";
import { useInboxSeen } from "@/lib/inbox-seen-store";
import { dialogIsOpen, floatingSurfaceIsOpen, isTyping } from "@/lib/keyboard";
import { usePhoneHeaderSlot } from "@/lib/phone-header-slot";
import { machineName, useSessionNav } from "@/lib/session";
import { openSettings, openWorkspaceDialog } from "@/lib/shell-events";
import type { WorkspaceInventoryRow } from "@/lib/types";
import { useIsDesk } from "@/lib/use-media";
import { cn } from "@/lib/utils";
import { useWorkspaceInventory } from "@/lib/workspace-inventory";
import { WorkspacesOnboarding } from "./WorkspacesOnboarding";
import {
  attentionChip,
  attentionSentence,
  filterWorkspaces,
  groupWorkspaces,
  lastActivityWords,
  locationOf,
  NEEDS_ATTENTION,
  pageOrder,
  removalWords,
  rovingStep,
  rowMenu,
  showsFilter,
  splitPath,
  summaryWords,
  syncChip,
  waitingIn,
  type RowAction,
} from "./workspaces-model";

/** The desk table's columns: Workspace, Location, Sync, Inbox, Open tasks, Last activity, Actions. Inbox and Last activity fold away below 1280px. */
const COLUMNS = "grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)_7.5rem_5.25rem_6rem] xl:grid-cols-[15rem_minmax(0,1fr)_8.125rem_3.5rem_5.25rem_6.5rem_6rem]";
const WIDE_ONLY = "max-xl:hidden";

/** The second group's key (its label names the computer, which can change with the page's host). */
const HERE = "here";

/** Where the removal stands for the one row asking. */
type Removal =
  | { slug: string; stage: "checking" }
  | { slug: string; stage: "ready" | "working"; connected: boolean; crossLinks: number }
  | { slug: string; stage: "failed"; message: string };

/** "this computer" on it, its name from another device: whose folders these are. */
function machineWords(host: { name: string; remote: boolean } | null | undefined): string {
  const name = machineName(host);
  return name === "This computer" ? "this computer" : name;
}

function Tile({ row, dashed = false }: { row: WorkspaceInventoryRow; dashed?: boolean }) {
  const letter = (row.slug || row.prefix).slice(0, 1).toUpperCase();
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-md text-[11px] leading-none font-semibold",
        dashed ? "border border-dashed border-border-strong text-text-tertiary" : "bg-foreground text-background",
      )}
    >
      {letter}
    </span>
  );
}

/** A path as two spans: the head truncates, the last segment never does. The whole path is the title and the accessible name. */
export function MiddlePath({ path, className }: { path: string; className?: string }) {
  const { head, tail } = splitPath(path);
  // The head gives way first (and keeps room for "~/…" when it has more to hide); only a last
  // segment too long for the cell on its own truncates too. Both spans read as the one path.
  return (
    <span title={path} className={cn("flex min-w-0 font-mono text-label", className)}>
      <span className={cn("truncate", head.length > 3 ? "min-w-[3ch]" : "min-w-0")}>{head}</span>
      <span className={cn("shrink-0 truncate whitespace-pre", head.length > 3 ? "max-w-[calc(100%-3ch)]" : "max-w-full")}>{tail}</span>
    </span>
  );
}

function Location({ row, machine }: { row: WorkspaceInventoryRow; machine: string }) {
  const location = locationOf(row, machine);
  if (location.kind === "path") {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-text-secondary">
        <FolderGit2 aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
        <MiddlePath path={location.text} />
      </span>
    );
  }
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-label text-text-secondary">
      {location.kind === "global" ? <Database aria-hidden className="size-3.5 shrink-0 text-text-tertiary" /> : null}
      <span className="truncate">{location.text}</span>
    </span>
  );
}

function SyncCell({ row }: { row: WorkspaceInventoryRow }) {
  const chip = syncChip(row.sync);
  if (chip === null || row.state !== "available") return null;
  return (
    <button
      type="button"
      data-workspace-sync={row.slug}
      tabIndex={-1}
      title={`Sync settings for ${row.slug}`}
      aria-label={`${chip.label}. Sync settings for ${row.slug}`}
      className="relative rounded-full focus-ring pointer-coarse:before:absolute pointer-coarse:before:-inset-3 pointer-coarse:before:content-['']"
      onClick={(event) => {
        event.stopPropagation();
        openSettings({ section: "workspace-cloud", workspace: row.slug });
      }}
    >
      <StateChip tone={chip.tone} className="hover:border-border-strong">{chip.label}</StateChip>
    </button>
  );
}

function Waiting({ waiting }: { waiting: { count: number; fresh: boolean } | undefined }) {
  if (!waiting || waiting.count === 0) return null;
  return (
    <span className="inline-flex items-center gap-1.5 tabular-nums" aria-label={`${waiting.count} waiting${waiting.fresh ? ", some new" : ""}`}>
      {waiting.fresh ? <span aria-hidden className="size-1.5 rounded-full bg-[var(--badge-fresh)] forced-color-adjust-none" /> : null}
      <span aria-hidden>{waiting.count}</span>
    </span>
  );
}

function RowMenu({
  row,
  open,
  onOpenChange,
  onAction,
  className,
}: {
  row: WorkspaceInventoryRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAction: (action: RowAction) => void;
  className?: string;
}) {
  const items = rowMenu(row);
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          tabIndex={-1}
          aria-label={`More for ${row.slug}`}
          data-workspace-menu={row.slug}
          data-actions={items.map((item) => item.action).join(" ")}
          className={cn("relative size-7 min-h-0 text-text-tertiary hover:text-foreground pointer-coarse:before:absolute pointer-coarse:before:-inset-2 pointer-coarse:before:content-['']", className)}
          onClick={(event) => event.stopPropagation()}
        >
          <Ellipsis aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48" onClick={(event) => event.stopPropagation()}>
        {items.map((item) => (
          <Fragment key={item.action}>
            {item.separated ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem
              variant={item.destructive ? "destructive" : "default"}
              data-workspace-action={`${row.slug}:${item.action}`}
              onSelect={() => onAction(item.action)}
            >
              {item.label}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The confirmation a row opens in place: what the server said removal does, then Remove from list or Keep. */
function RemoveConfirm({ row, removal, onConfirm, onKeep }: { row: WorkspaceInventoryRow; removal: Removal; onConfirm: () => void; onKeep: () => void }) {
  const keepRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (removal.stage !== "checking") keepRef.current?.focus();
  }, [removal.stage]);
  let body: ReactNode;
  let blocked = false;
  if (removal.stage === "checking") {
    body = <p className="m-0 text-label text-text-secondary">Checking what removing {row.slug} would change…</p>;
  } else if (removal.stage === "failed") {
    body = <p className="m-0 text-label text-[var(--plain-risk-fg)]">{removal.message}</p>;
  } else {
    const words = removalWords(row, removal);
    blocked = words.blocked;
    body = (
      <p className="m-0 text-label text-text-secondary">
        <span className="font-medium text-foreground">{words.question}</span> {words.detail}
      </p>
    );
  }
  return (
    <div
      role="row"
      aria-label={`Remove ${row.slug} from your list`}
      data-workspace-remove={row.slug}
      data-remove-stage={removal.stage}
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-dashed bg-surface-sunken px-page py-2.5"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") onKeep();
      }}
    >
      <div role="cell" aria-colspan={7} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
      <div className="min-w-0 flex-1 basis-80">{body}</div>
      <div className="flex shrink-0 items-center gap-2">
        {blocked ? (
          <Button size="sm" variant="outline" className="h-7 min-h-0" onClick={() => openSettings({ section: "workspace-cloud", workspace: row.slug })}>
            Sync settings…
          </Button>
        ) : removal.stage === "ready" || removal.stage === "working" ? (
          <Button
            size="sm"
            variant="outline"
            data-workspace-remove-confirm={row.slug}
            disabled={removal.stage === "working"}
            className="h-7 min-h-0 border-[var(--plain-risk-border)] text-[var(--plain-risk-fg)] hover:border-[var(--plain-risk-fg)]"
            onClick={onConfirm}
          >
            {removal.stage === "working" ? "Removing…" : "Remove from list"}
          </Button>
        ) : null}
        <Button ref={keepRef} size="sm" variant="ghost" className="h-7 min-h-0" data-workspace-remove-keep={row.slug} onClick={onKeep}>
          Keep
        </Button>
      </div>
      </div>
    </div>
  );
}

interface RowProps {
  row: WorkspaceInventoryRow;
  /** Its menu is open (the ⋯ button, or Shift+F10 / the menu key on the row). */
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  active: boolean;
  machine: string;
  waiting: { count: number; fresh: boolean } | undefined;
  removal: Removal | null;
  onFocusRow: () => void;
  onAction: (action: RowAction) => void;
  onConfirmRemove: () => void;
  onKeep: () => void;
  rowRef: (element: HTMLDivElement | null) => void;
}

/** The desk's row: one table row, then the removal confirmation under it while one is asked. */
function DeskRow({ row, menuOpen, onMenuOpenChange, active, machine, waiting, removal, onFocusRow, onAction, onConfirmRemove, onKeep, rowRef }: RowProps) {
  const attention = row.state !== "available";
  const chip = attentionChip(row, machine);
  const activity = lastActivityWords(row);
  return (
    <div className="border-b" data-workspace-entry={row.slug}>
      <div
        ref={rowRef}
        role="row"
        tabIndex={active ? 0 : -1}
        aria-keyshortcuts="Enter Delete Shift+F10"
        data-workspace-row={row.slug}
        data-workspace-state={row.state}
        aria-label={attention ? `${row.slug}, ${chip.label}` : row.slug}
        onFocus={onFocusRow}
        onClick={() => onAction(attention ? (row.state === "unreadable" ? "copy-details" : "locate") : "open")}
        className={cn(
          COLUMNS,
          "group cursor-pointer items-center gap-x-4 px-page text-body focus-ring-inset hover:bg-surface-hover",
          attention ? "min-h-14 py-2" : "min-h-11 py-1.5",
        )}
      >
        <div role="cell" className="flex min-w-0 items-center gap-2.5">
          <Tile row={row} dashed={attention} />
          <span className="flex min-w-0 flex-col gap-1">
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="truncate font-medium text-foreground">{row.slug}</span>
              <span className="shrink-0 font-mono text-caption text-text-tertiary">{row.prefix}</span>
            </span>
            {attention ? (
              <StateChip tone={chip.tone} className="self-start">
                {chip.label}
              </StateChip>
            ) : null}
          </span>
        </div>
        {attention ? (
          // One cell spans Location through Open tasks: the last known place over one sentence.
          <div role="cell" aria-colspan={4} className="col-span-3 flex min-w-0 flex-col gap-1 xl:col-span-4">
            {row.state === "missing" && row.displayPath ? (
              <span className="flex min-w-0 items-center gap-1.5 text-label text-text-secondary">
                <span className="shrink-0">Was at</span>
                <MiddlePath path={row.displayPath} />
              </span>
            ) : (
              <Location row={row} machine={machine} />
            )}
            <span className="text-label text-text-tertiary">{attentionSentence(row)}</span>
          </div>
        ) : (
          <>
            <div role="cell" className="min-w-0">
              <Location row={row} machine={machine} />
            </div>
            <div role="cell" className="min-w-0">
              <SyncCell row={row} />
            </div>
            <div role="cell" className={cn("text-right text-text-secondary", WIDE_ONLY)}>
              <Waiting waiting={waiting} />
            </div>
            <div role="cell" className="text-right text-text-secondary tabular-nums">
              {row.open ?? ""}
            </div>
          </>
        )}
        <div role="cell" className={cn("truncate text-label text-text-tertiary", WIDE_ONLY)}>
          {activity ?? ""}
        </div>
        <div role="cell" className="flex items-center justify-end gap-1">
          {attention ? (
            row.state === "unreadable" ? null : (
              <Button
                size="sm"
                variant="outline"
                tabIndex={-1}
                className="h-7 min-h-0"
                data-workspace-locate={row.slug}
                onClick={(event) => {
                  event.stopPropagation();
                  onAction("locate");
                }}
              >
                Locate…
              </Button>
            )
          ) : (
            <Button
              size="sm"
              variant="ghost"
              tabIndex={-1}
              className="h-7 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100"
              onClick={(event) => {
                event.stopPropagation();
                onAction("open");
              }}
            >
              Open
            </Button>
          )}
          <RowMenu
            row={row}
            open={menuOpen}
            onOpenChange={onMenuOpenChange}
            onAction={onAction}
            className={attention ? undefined : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"}
          />
        </div>
      </div>
      {removal ? <RemoveConfirm row={row} removal={removal} onConfirm={onConfirmRemove} onKeep={onKeep} /> : null}
    </div>
  );
}

/** The phone's row: two lines, the waiting count, and its menu; Locate for a row that needs it. */
function PhoneRow({ row, menuOpen, onMenuOpenChange, active, machine, waiting, removal, onFocusRow, onAction, onConfirmRemove, onKeep, rowRef }: RowProps) {
  const attention = row.state !== "available";
  const chip = attentionChip(row, machine);
  const location = locationOf(row, machine);
  return (
    <div className="border-b last:border-b-0" data-workspace-entry={row.slug}>
      <div
        ref={rowRef}
        role="row"
        tabIndex={active ? 0 : -1}
        aria-keyshortcuts="Enter Delete Shift+F10"
        data-workspace-row={row.slug}
        data-workspace-state={row.state}
        aria-label={attention ? `${row.slug}, ${chip.label}` : row.slug}
        onFocus={onFocusRow}
        onClick={() => onAction(attention ? (row.state === "unreadable" ? "copy-details" : "locate") : "open")}
        className="flex min-h-14 cursor-pointer items-center gap-3 px-3 py-2 focus-ring-inset active:bg-surface-active"
      >
        <Tile row={row} dashed={attention} />
        <div role="cell" className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-body font-medium text-foreground">{row.slug}</span>
            <span className="shrink-0 font-mono text-caption text-text-tertiary">{row.prefix}</span>
          </span>
          {attention ? (
            <>
              <StateChip tone={chip.tone} className="self-start">
                {chip.label}
              </StateChip>
              <span className="text-label text-text-tertiary">
                {row.state === "missing" && row.displayPath ? (
                  <span className="flex min-w-0 gap-1">
                    <span className="shrink-0">Was at</span>
                    <MiddlePath path={row.displayPath} className="text-caption" />
                  </span>
                ) : (
                  attentionSentence(row)
                )}
              </span>
            </>
          ) : location.kind === "path" ? (
            <MiddlePath path={location.text} className="text-caption text-text-secondary" />
          ) : (
            <span className="truncate text-label text-text-secondary">{location.text}</span>
          )}
        </div>
        <div role="cell" className="flex shrink-0 items-center gap-1 text-label text-text-secondary">
          {attention ? (
            row.state === "unreadable" ? null : (
              <Button
                size="sm"
                variant="outline"
                tabIndex={-1}
                className="relative h-8 min-h-0 before:absolute before:-inset-1.5 before:content-['']"
                onClick={(event) => {
                  event.stopPropagation();
                  onAction("locate");
                }}
              >
                Locate
              </Button>
            )
          ) : (
            <Waiting waiting={waiting} />
          )}
          <RowMenu row={row} open={menuOpen} onOpenChange={onMenuOpenChange} onAction={onAction} />
        </div>
      </div>
      {removal ? <RemoveConfirm row={row} removal={removal} onConfirm={onConfirmRemove} onKeep={onKeep} /> : null}
    </div>
  );
}

function DeskGroup({ label, count, warn, open, onToggle, children }: { label: string; count: number; warn?: boolean; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <div role="rowgroup" aria-label={label} data-workspaces-group={label}>
      <div role="row" className="border-b bg-surface-sunken">
        <div role="cell" aria-colspan={7} className="flex h-8 items-center px-page">
          <button
            type="button"
            aria-expanded={open}
            onClick={onToggle}
            className="-ml-1 flex items-center gap-2 rounded-md px-1 text-label font-medium text-foreground focus-ring"
          >
            <ChevronDown aria-hidden className={cn("size-3.5 text-text-tertiary transition-transform", !open && "-rotate-90")} />
            {warn ? <span aria-hidden className="size-1.5 rounded-full bg-[var(--status-task-todo)] forced-color-adjust-none" /> : null}
            {label}
            <span className="font-normal text-text-tertiary tabular-nums">{count}</span>
          </button>
        </div>
      </div>
      {open ? children : null}
    </div>
  );
}

function PhoneGroup({ label, count, warn, children }: { label: string; count: number; warn?: boolean; children: ReactNode }) {
  return (
    <div role="rowgroup" aria-label={label} data-workspaces-group={label} className="flex flex-col gap-1.5">
      <div role="row">
        <div role="cell" className="flex items-center gap-1.5 px-1 text-label text-text-secondary">
          {warn ? <span aria-hidden className="size-1.5 rounded-full bg-[var(--status-task-todo)] forced-color-adjust-none" /> : null}
          {label}
          <span className="text-text-tertiary tabular-nums">· {count}</span>
        </div>
      </div>
      <div className="overflow-hidden rounded-lg border bg-card">{children}</div>
    </div>
  );
}

/** The line under the list: where sync and sharing live. */
function SyncPointer() {
  return (
    <p data-workspaces-sync-pointer className="m-0 px-page py-4 text-label text-text-tertiary max-md:px-1">
      Sync and sharing for each workspace is in Settings, under Sync &amp; sharing.{" "}
      <button
        type="button"
        className="inline min-h-0 rounded-sm text-foreground underline underline-offset-2 hover:text-foreground focus-ring"
        onClick={() => openSettings({ section: "cloud" })}
      >
        Open sync settings
      </button>
    </p>
  );
}

/** The phone header's add button (the page's name row), portalled into the shell's slot. */
function PhoneAdd() {
  const slot = usePhoneHeaderSlot();
  if (!slot) return null;
  return createPortal(
    <Button
      size="icon-sm"
      aria-label="Add workspace"
      data-workspaces-phone-add
      className="relative size-8 min-h-0 rounded-lg before:absolute before:-inset-1.5 before:content-['']"
      onClick={() => openWorkspaceDialog({ mode: "folder" })}
    >
      <Plus aria-hidden className="size-4" />
    </Button>,
    slot,
  );
}

export function WorkspacesView(_props: { onAuthError: (error: AuthError) => void }) {
  const session = useSessionNav();
  const desk = useIsDesk();
  const { report, error } = useWorkspaceInventory({ hub: session.mode === "hub", registryVersion: session.registryVersion, data: session.version });
  const attentionRead = useAttentionRead().data;
  const seen = useInboxSeen();
  const waiting = useMemo(() => {
    const rows = attentionRead?.rows ?? [];
    return waitingIn(rows, new Set(attentionRead ? unseenKeys(attentionRead, seen) : []));
  }, [attentionRead, seen]);
  const [query, setQuery] = useState("");
  const [activeSlug, setActiveSlug] = useState<string | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [menuSlug, setMenuSlug] = useState<string | null>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const fold = (group: string) =>
    setFolded((held) => {
      const next = new Set(held);
      if (!next.delete(group)) next.add(group);
      return next;
    });
  const filterRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const alive = useRef(true);
  // Set on every mount, not only at creation: an effect that runs twice (React's development
  // checks) must not leave the page deaf to the answers it asked for.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The row the focus moves to once a removed row has left the page.
  const focusAfter = useRef<{ removed: string; next: string | null } | null>(null);
  const all = report?.workspaces ?? [];
  const filtering = showsFilter(all.length);
  const shownRows = filtering ? filterWorkspaces(all, query) : all;
  const groups = groupWorkspaces(shownRows);
  // The keyboard walks the rows on screen: a folded group's rows are not among them.
  const order = pageOrder({
    attention: folded.has(NEEDS_ATTENTION) ? [] : groups.attention,
    here: folded.has(HERE) ? [] : groups.here,
  });
  const active = order.find((row) => row.slug === activeSlug) ?? order[0] ?? null;
  const machine = machineWords(session.host);

  const focusRow = useCallback((slug: string | undefined) => {
    if (!slug) return;
    setActiveSlug(slug);
    rowRefs.current.get(slug)?.focus();
  }, []);

  useEffect(() => {
    const after = focusAfter.current;
    if (after === null || rowRefs.current.has(after.removed)) return;
    focusAfter.current = null;
    if (after.next !== null) focusRow(after.next);
  });

  const askRemove = useCallback((slug: string) => {
    setRemoval({ slug, stage: "checking" });
    previewUnregisterWorkspace({ slug }).then(
      (answer) => {
        if (!alive.current) return;
        setRemoval((held) =>
          held?.slug === slug ? { slug, stage: "ready", connected: answer.preview.connected, crossLinks: answer.preview.crossLinks.length } : held,
        );
      },
      (failure: unknown) => {
        if (!alive.current) return;
        const message = failure instanceof Error ? failure.message : String(failure);
        setRemoval((held) => (held?.slug === slug ? { slug, stage: "failed", message } : held));
      },
    );
  }, []);

  const confirmRemove = useCallback(() => {
    if (removal?.stage !== "ready" || removal.connected) return;
    const { slug, crossLinks } = removal;
    const index = order.findIndex((row) => row.slug === slug);
    const next = order[index + 1]?.slug ?? order[index - 1]?.slug;
    setRemoval({ ...removal, stage: "working" });
    unregisterWorkspace({ slug, removeCrossLinks: crossLinks > 0 }).then(
      () => {
        if (!alive.current) return;
        setRemoval(null);
        focusAfter.current = { removed: slug, next: next ?? null };
        // A write on this page refreshes it once: the list's new version reaches the shell (the
        // switcher, the rail's mark, the removal notice) and this page without waiting for a
        // poll, and even when the write landed before the page's first poll set its baseline.
        session.refresh();
      },
      (failure: unknown) => {
        if (!alive.current) return;
        setRemoval({ slug, stage: "failed", message: failure instanceof Error ? failure.message : String(failure) });
      },
    );
  }, [removal, order, session]);

  const act = useCallback(
    (row: WorkspaceInventoryRow, action: RowAction) => {
      const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
      switch (action) {
        case "open":
          // Choosing a workspace from a page about this computer lands on its Tasks.
          session.setWs(row.slug);
          return;
        case "open-tab":
          window.open(workspaceHref(row.slug), "_blank", "noopener");
          return;
        case "copy-path":
          void clipboard?.writeText(row.folder ?? row.path ?? row.displayPath ?? "");
          return;
        case "copy-details":
          void clipboard?.writeText(`${row.slug} (${row.prefix}): ${row.problem ?? "cannot be opened"}${row.path ? `\n${row.path}` : ""}`);
          return;
        case "sync":
          openSettings({ section: "workspace-cloud", workspace: row.slug });
          return;
        case "locate":
          openWorkspaceDialog({ mode: "locate", slug: row.slug });
          return;
        case "remove":
          askRemove(row.slug);
          return;
      }
    },
    [session, askRemove],
  );

  // `N` adds a workspace and `/` focuses the filter, on this view, when nothing is being typed or open.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTyping(event.target) || dialogIsOpen() || floatingSurfaceIsOpen()) return;
      if (event.key === "n" || event.key === "N") {
        event.preventDefault();
        openWorkspaceDialog({ mode: "folder" });
      } else if (event.key === "/" && filterRef.current) {
        event.preventDefault();
        filterRef.current.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onRowKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget && isTyping(event.target)) return;
    const index = active ? order.indexOf(active) : -1;
    const step = rovingStep(index, order.length, event.key);
    if (step !== null) {
      event.preventDefault();
      focusRow(order[step]?.slug);
      return;
    }
    if (!active || !(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "row") return;
    const attention = active.state !== "available";
    if (event.key === "Enter") {
      event.preventDefault();
      act(active, attention ? (active.state === "unreadable" ? "copy-details" : "locate") : "open");
    } else if ((event.key === "l" || event.key === "L") && attention && active.state !== "unreadable") {
      event.preventDefault();
      act(active, "locate");
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      act(active, "remove");
    } else if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      // The row's menu, from the keyboard: the same items as its ⋯ button.
      event.preventDefault();
      setMenuSlug(active.slug);
    }
  };

  if (session.mode !== "hub") return null;
  if (report === null) {
    return error ? <ProblemState title="Staple could not read your list of workspaces" message={error} /> : <LoadingState label="Reading your list of workspaces" />;
  }
  if (all.length === 0) return <WorkspacesOnboarding />;

  const rowProps = (row: WorkspaceInventoryRow): RowProps => ({
    row,
    menuOpen: menuSlug === row.slug,
    onMenuOpenChange: (open) => setMenuSlug(open ? row.slug : null),
    active: active?.slug === row.slug,
    machine,
    waiting: waiting.get(row.slug),
    removal: removal?.slug === row.slug ? removal : null,
    onFocusRow: () => setActiveSlug(row.slug),
    onAction: (action) => act(row, action),
    onConfirmRemove: confirmRemove,
    onKeep: () => {
      setRemoval(null);
      focusRow(row.slug);
    },
    rowRef: (element) => {
      if (element) rowRefs.current.set(row.slug, element);
      else rowRefs.current.delete(row.slug);
    },
  });
  const attentionTotal = all.filter((row) => row.state !== "available").length;
  const hereLabel = `On ${machine}`;

  const toolbar = filtering ? (
    <div data-workspaces-toolbar className="flex h-11 shrink-0 items-center gap-3 border-b px-page max-md:h-auto max-md:border-0 max-md:px-1 max-md:pb-1">
      <Input
        ref={filterRef}
        type="search"
        value={query}
        aria-label="Filter workspaces"
        aria-keyshortcuts="/"
        placeholder="Filter workspaces"
        data-workspaces-filter
        className="h-8 min-h-0 w-60 max-md:h-9 max-md:flex-1"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && query) {
            event.preventDefault();
            setQuery("");
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            focusRow(order[0]?.slug);
          }
        }}
      />
      <span role="status" className="ml-auto text-label text-text-tertiary tabular-nums max-md:hidden">
        {summaryWords(all.length, attentionTotal, query.trim() ? shownRows.length : null)}
      </span>
    </div>
  ) : null;

  const nothingMatches = order.length === 0 ? (
    <p className="m-0 px-page py-6 text-label text-text-secondary">No workspace matches “{query.trim()}”.</p>
  ) : null;

  if (!desk) {
    return (
      <div data-workspaces-view="phone" className="h-full overflow-y-auto px-3 py-3">
        <PhoneAdd />
        {toolbar}
        <div role="table" aria-label="Workspaces" className="flex flex-col gap-4" onKeyDown={onRowKey}>
          {groups.attention.length > 0 ? (
            <PhoneGroup label={NEEDS_ATTENTION} count={groups.attention.length} warn>
              {groups.attention.map((row) => (
                <PhoneRow key={row.slug} {...rowProps(row)} />
              ))}
            </PhoneGroup>
          ) : null}
          {groups.here.length > 0 ? (
            <PhoneGroup label={hereLabel} count={groups.here.length}>
              {groups.here.map((row) => (
                <PhoneRow key={row.slug} {...rowProps(row)} />
              ))}
            </PhoneGroup>
          ) : null}
        </div>
        {nothingMatches}
        <SyncPointer />
      </div>
    );
  }

  return (
    <div data-workspaces-view="desk" className="flex h-full flex-col">
      {toolbar}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div role="table" aria-label="Workspaces" onKeyDown={onRowKey}>
          <div role="rowgroup" className="sticky top-0 z-10 bg-card">
            <div role="row" className={cn(COLUMNS, "h-8 items-center gap-x-4 border-b px-page text-label text-text-tertiary")}>
              <div role="columnheader">Workspace</div>
              <div role="columnheader">Location</div>
              <div role="columnheader">Sync</div>
              <div role="columnheader" className={cn("text-right", WIDE_ONLY)}>
                Inbox
              </div>
              <div role="columnheader" className="text-right">
                Open tasks
              </div>
              <div role="columnheader" className={WIDE_ONLY}>
                Last activity
              </div>
              <div role="columnheader">
                <span className="sr-only">Actions</span>
              </div>
            </div>
          </div>
          {groups.attention.length > 0 ? (
            <DeskGroup label={NEEDS_ATTENTION} count={groups.attention.length} warn open={!folded.has(NEEDS_ATTENTION)} onToggle={() => fold(NEEDS_ATTENTION)}>
              {groups.attention.map((row) => (
                <DeskRow key={row.slug} {...rowProps(row)} />
              ))}
            </DeskGroup>
          ) : null}
          {groups.here.length > 0 ? (
            <DeskGroup label={hereLabel} count={groups.here.length} open={!folded.has(HERE)} onToggle={() => fold(HERE)}>
              {groups.here.map((row) => (
                <DeskRow key={row.slug} {...rowProps(row)} />
              ))}
            </DeskGroup>
          ) : null}
        </div>
        {nothingMatches}
        <SyncPointer />
      </div>
    </div>
  );
}
