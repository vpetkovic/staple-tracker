/**
 * The left pane of Add workspace, Find in a folder and Locate: the folders of the computer that
 * runs Staple (`POST /api/fs/list`, directories only), browsed one folder at a time.
 *
 * Top to bottom: whose folders these are (a quiet label on this computer, a notice naming the
 * host from any other device), the path field, the breadcrumbs with Home at their start, the
 * list, and a status line. The list scrolls; everything above and below it is pinned.
 *
 * What is targeted is the folder you are in, or the row you select in it: one click (or tap)
 * selects a row and the preview describes it; a double click, Enter, Right arrow or the row's
 * chevron opens it. The path field always shows the target. {@link useFolderBrowser} holds that
 * state; {@link FolderBrowser} draws it.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronRight, Folder, FolderLock, Home, Monitor, Server } from "lucide-react";
import { listHostFolders } from "@/lib/api";
import type { FolderEntry, FolderListing } from "@/lib/types";
import { cn } from "@/lib/utils";
import { PathField } from "./PathField";
import { baseName, crumbsOf, filterEntries, folderBadges, folderRowName, ghostOf, joinPath, parentPath, parseTyped, statusLine, type FolderBadge } from "./workspace-dialog-model";

type Host = { name: string; remote: boolean };

interface BrowserState {
  /** The folder asked for (as typed or clicked), and its listing once it answered. */
  asked: string;
  listing: FolderListing | null;
  /** The ask the listing answered. */
  listedFor: string | null;
  loading: boolean;
  /** Why the asked folder could not be listed, as the field says it. */
  listError: string | null;
  /** The field's text. */
  text: string;
  /** The field was typed in since the last click: its last segment filters the list. */
  typed: boolean;
  /** The selected row's name in the listed folder. */
  selected: string | null;
  showHidden: boolean;
  /** The person has pointed somewhere (typed, clicked, opened, gone up) since the browser opened. */
  touched: boolean;
}

function listErrorOf(error: unknown): string {
  const detail = (error as { detail?: Record<string, unknown> } | null)?.detail;
  const reason = typeof detail?.["reason"] === "string" ? detail["reason"] : null;
  if (reason === "relative") return "Start the path with ~ or /.";
  if (reason === "not_directory") return "This is a file, not a folder.";
  const code = (error as { code?: string } | null)?.code;
  if (code === "not_found") return "No folder at this path.";
  const message = error instanceof Error ? error.message : String(error);
  return message || "Staple cannot read this folder.";
}

export interface FolderBrowserApi {
  state: BrowserState;
  /** The name being typed in the listed folder, which filters it ("" when not typing). */
  partial: string;
  /** What the pane points at: the selected row, the first match of what was typed, or the folder itself. */
  target: string | null;
  /** The entry the target is, when it is a row of the listing. */
  targetEntry: FolderEntry | null;
  /** The rows drawn: the listing, filtered by what was typed. */
  rows: FolderEntry[];
  /** The row the keyboard is on (the selection, or the first match while typing). */
  activeName: string | null;
  ghost: { name: string; rest: string } | null;
  /** The listing's home folder as a real path, once any listing under it has answered. */
  home: string | null;
  host: Host | null;
  browse: (path: string, select?: string | null) => void;
  select: (name: string | null) => void;
  type: (text: string) => void;
  acceptGhost: () => void;
  up: () => void;
  toggleHidden: () => void;
  reload: () => void;
}

/** The field's text for a folder itself, the way it reads before a name is typed in it. */
function folderText(dir: string): string {
  return dir === "~" ? "~/" : dir === "/" ? "/" : `${dir}/`;
}

/** Where the browser starts: `start` untouched, or `target` already pointed at, its row selected in its folder. */
function startState(start: string, target: string | null): BrowserState {
  const fresh = { listing: null, listedFor: null, loading: true, listError: null, typed: false, showHidden: false };
  if (target === null) return { ...fresh, asked: start, text: start === "~" ? "~/" : start, selected: null, touched: false };
  const parent = parentPath(target);
  if (parent === null) return { ...fresh, asked: target, text: folderText(target), selected: null, touched: true };
  const name = baseName(target);
  // A hidden folder's row is shown, so what is selected is on screen.
  return { ...fresh, asked: parent, text: joinPath(parent, name), selected: name, showHidden: name.startsWith("."), touched: true };
}

/**
 * The browser's state and moves, starting at `start` (`~` unless told otherwise), or with
 * `target` already chosen, as if its row had been clicked: its folder listed and the preview asked.
 */
export function useFolderBrowser(start = "~", options: { enabled?: boolean; target?: string | null } = {}): FolderBrowserApi {
  const enabled = options.enabled ?? true;
  const [state, setState] = useState<BrowserState>(() => startState(start, options.target ?? null));
  const [host, setHost] = useState<Host | null>(null);
  const [home, setHome] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  // List the asked folder; a newer ask aborts the one in flight.
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true }));
    const delay = window.setTimeout(() => {
      listHostFolders(state.asked, { showHidden: state.showHidden, signal: controller.signal }).then(
        (listing) => {
          setHost(listing.host);
          if (listing.displayPath === "~" || listing.displayPath.startsWith("~/")) {
            setHome(listing.path.slice(0, listing.path.length - (listing.displayPath.length - 1)).replace(/\/$/, "") || "/");
          }
          setState((s) => ({
            ...s,
            listing,
            listedFor: state.asked,
            loading: false,
            listError: listing.denied ? "Staple cannot read this folder." : null,
            // Not typed, the field shows the target as the listing names it (`~/…` under the home folder), however it was asked.
            text: s.typed || s.asked !== state.asked ? s.text : s.selected ? joinPath(listing.displayPath, s.selected) : folderText(listing.displayPath),
          }));
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          setState((s) => ({ ...s, loading: false, listError: listErrorOf(error) }));
        },
      );
    }, 80);
    return () => {
      window.clearTimeout(delay);
      controller.abort();
    };
  }, [state.asked, state.showHidden, nonce, enabled]);

  const typed = parseTyped(state.text);
  const partial = state.typed && typed.kind === "path" ? typed.partial : "";
  const entries = state.listing?.entries ?? [];
  // While the asked folder has not answered, the old listing is not filtered by the new name.
  const current = state.listing !== null && state.listedFor === state.asked && state.listError === null;
  const rows = useMemo(() => (current ? filterEntries(entries, partial) : []), [current, entries, partial]);
  const ghost = current && state.typed ? ghostOf(entries, partial) : null;
  const activeName = state.typed && partial !== "" ? (rows[0]?.name ?? null) : state.selected;

  const displayDir = current ? state.listing!.displayPath : null;
  let target: string | null = null;
  if (state.typed && typed.kind !== "path") {
    target = null;
  } else if (state.typed && typed.kind === "path") {
    target = partial !== "" && rows[0] && displayDir ? joinPath(displayDir, rows[0].name) : typed.whole;
  } else if (state.selected && displayDir) {
    target = joinPath(displayDir, state.selected);
  } else {
    target = displayDir ?? (typed.kind === "path" ? typed.whole : null);
  }
  const targetName = state.typed ? (partial !== "" ? rows[0]?.name : null) : state.selected;
  const targetEntry = targetName ? (entries.find((e) => e.name === targetName) ?? null) : null;

  const browse = useCallback((path: string, select: string | null = null) => {
    setState((s) => ({ ...s, asked: path, text: select ? joinPath(path, select) : folderText(path), typed: false, selected: select, listError: null, touched: true }));
  }, []);

  const select = useCallback((name: string | null) => {
    setState((s) => {
      const dir = s.listing?.displayPath ?? s.asked;
      return { ...s, selected: name, typed: false, touched: true, text: name ? joinPath(dir, name) : folderText(dir) };
    });
  }, []);

  const type = useCallback((text: string) => {
    setState((s) => {
      const parsed = parseTyped(text);
      if (parsed.kind !== "path") return { ...s, text, typed: true, touched: true, selected: null, listError: parsed.kind === "relative" ? "Start the path with ~ or /." : null };
      const listedDir = s.listing?.displayPath;
      const asked = parsed.dir === listedDir || parsed.dir === s.asked ? s.asked : parsed.dir;
      return { ...s, text, typed: true, touched: true, selected: null, asked, listError: asked === s.asked ? (s.listError === "Start the path with ~ or /." ? null : s.listError) : null };
    });
  }, []);

  const acceptGhost = useCallback(() => {
    if (!ghost || !displayDir) return;
    select(ghost.name);
  }, [ghost, displayDir, select]);

  const up = useCallback(() => {
    const listing = state.listing;
    const dir = listing?.displayPath ?? state.asked;
    const parent = parentPath(dir);
    if (parent !== null) browse(parent, baseName(dir) || null);
    else if (listing?.parent) browse(listing.parent, baseName(listing.path) || null);
  }, [state.listing, state.asked, browse]);

  const toggleHidden = useCallback(() => setState((s) => ({ ...s, showHidden: !s.showHidden })), []);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return { state, partial, target, targetEntry, rows, activeName, ghost, home, host, browse, select, type, acceptGhost, up, toggleHidden, reload };
}

/** Whose folders these are: a quiet label here, a notice naming the host from any other device. */
export function HostLabel({ host, phone = false }: { host: Host | null; phone?: boolean }) {
  if (host?.remote && host.name) {
    return (
      <div data-host-notice role="note" className="flex items-start gap-2.5 rounded-lg border bg-surface-sunken px-3 py-2 text-label text-text-secondary">
        <Server aria-hidden className="mt-0.5 size-4 shrink-0 text-text-tertiary" />
        <p className="m-0">
          <span className="font-medium text-foreground">Folders on {host.name}.</span> You are browsing the computer that runs Staple, not this {phone ? "phone" : "device"}.
        </p>
      </div>
    );
  }
  return (
    <p data-host-label className="m-0 flex items-center gap-1.5 text-label text-text-tertiary">
      <Monitor aria-hidden className="size-3.5" />
      Folders on this computer
    </p>
  );
}

const BADGE_TONE: Record<FolderBadge["tone"], string> = {
  neutral: "border-border bg-surface-sunken text-text-secondary",
  warn: "border-[var(--plain-tight-border)] bg-[var(--plain-tight-bg)] text-[var(--plain-tight-fg)]",
  ok: "border-[var(--plain-ok-border)] bg-[var(--plain-ok-bg)] text-[var(--plain-ok-fg)]",
  muted: "border-border bg-transparent text-text-tertiary",
};

function Badge({ badge }: { badge: FolderBadge }) {
  return (
    <span title={badge.tooltip} data-folder-badge={badge.key} className={cn("inline-flex h-5 shrink-0 items-center gap-1 rounded border px-1.5 text-caption", BADGE_TONE[badge.tone])}>
      {badge.key === "listed" ? <Check aria-hidden className="size-3" /> : null}
      {badge.label}
    </span>
  );
}

export function FolderBrowser({
  api,
  locked = false,
  phone = false,
  autoFocus = true,
  onSubmit,
}: {
  api: FolderBrowserApi;
  /** A search is under way over the target: the browser shows it and takes no input. */
  locked?: boolean;
  phone?: boolean;
  autoFocus?: boolean;
  /** Enter in the field with nothing to open: what the dialog's verb would do. */
  onSubmit?: () => void;
}) {
  const id = useId();
  const listId = `${id}-folders`;
  const fieldRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { state, rows, activeName } = api;
  const listing = state.listing;
  const optionId = (name: string) => `${id}-f-${encodeURIComponent(name).replace(/%/g, "_")}`;

  useEffect(() => {
    if (autoFocus && !locked) fieldRef.current?.focus();
    // Focus starts in the field once; later moves are the person's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The active row stays in view as the keyboard walks the list.
  useEffect(() => {
    if (!activeName) return;
    document.getElementById(optionId(activeName))?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeName]);

  const open = (entry: FolderEntry) => {
    if (!entry.readable || !listing) return;
    api.browse(joinPath(listing.displayPath, entry.name));
  };

  const move = (step: number) => {
    const readable = rows;
    if (readable.length === 0) return;
    const at = activeName ? readable.findIndex((r) => r.name === activeName) : -1;
    const next = Math.min(readable.length - 1, Math.max(0, at + step));
    api.select(readable[next]!.name);
  };

  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (locked) return;
    const active = rows.find((r) => r.name === activeName) ?? null;
    if (event.key === "ArrowDown") move(1);
    else if (event.key === "ArrowUp") {
      if (!activeName || rows[0]?.name === activeName) {
        fieldRef.current?.focus();
      } else move(-1);
    } else if ((event.key === "ArrowRight" || event.key === "Enter") && active && !event.metaKey && !event.ctrlKey) open(active);
    else if (event.key === "ArrowLeft" || event.key === "Backspace") api.up();
    else if (event.key === "Home" && event.altKey) api.browse("~");
    else return;
    event.preventDefault();
  };

  const status = listing ? statusLine(listing, { partial: api.partial, shown: rows.length }, state.showHidden) : null;
  const crumbs = listing ? crumbsOf(listing.displayPath) : [];
  const fieldError = state.listError;

  return (
    <div data-folder-browser aria-disabled={locked || undefined} className={cn("flex min-h-0 flex-1 flex-col gap-3", locked && "pointer-events-none opacity-70")}>
      <HostLabel host={api.host} phone={phone} />
      <PathField
        ref={fieldRef}
        id={`${id}-path`}
        label="Folder path"
        value={state.text}
        onChange={api.type}
        ghost={api.ghost?.rest ?? null}
        onAcceptGhost={api.acceptGhost}
        onDown={() => {
          if (rows.length === 0) return;
          if (!activeName) api.select(rows[0]!.name);
          else api.select(activeName);
          listRef.current?.focus();
        }}
        onEnter={() => {
          const active = rows.find((r) => r.name === activeName);
          if (state.typed && active) open(active);
          else onSubmit?.();
        }}
        listId={listId}
        activeId={activeName ? optionId(activeName) : undefined}
        error={fieldError}
        errorId={`${id}-path-error`}
        disabled={locked}
      />
      <nav aria-label="Folder path" className="-mx-1 flex h-8 min-w-0 shrink-0 items-center gap-0.5 overflow-x-auto text-label">
        <button
          type="button"
          aria-label="Home folder"
          title="Home folder"
          onClick={() => api.browse("~")}
          className="relative flex size-7 shrink-0 items-center justify-center rounded-md text-text-tertiary hover:bg-surface-hover hover:text-foreground focus-ring before:absolute before:-inset-1.5"
        >
          <Home aria-hidden className="size-3.5" />
        </button>
        {crumbs.map((crumb, index) => {
          const last = index === crumbs.length - 1;
          return (
            <span key={crumb.path} className="flex min-w-0 shrink-0 items-center gap-0.5">
              {index > 0 ? <ChevronRight aria-hidden className="size-3 shrink-0 text-text-tertiary" /> : null}
              <button
                type="button"
                data-crumb={crumb.path}
                aria-current={last ? "location" : undefined}
                onClick={() => api.browse(crumb.path)}
                className={cn(
                  "h-7 max-w-[12rem] truncate rounded-md px-1.5 hover:bg-surface-hover focus-ring",
                  last ? "font-medium text-foreground" : "text-text-secondary",
                )}
              >
                {crumb.label}
              </button>
            </span>
          );
        })}
      </nav>
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={listing ? `Folders in ${listing.displayPath}` : "Folders"}
        aria-activedescendant={activeName ? optionId(activeName) : undefined}
        tabIndex={0}
        onKeyDown={onListKey}
        data-folder-list
        className="-mx-2 min-h-0 flex-1 overflow-y-auto rounded-md focus-ring"
      >
        {listing?.denied ? (
          <div className="flex flex-col items-start gap-2 px-2 py-3 text-label text-text-secondary">
            <p className="m-0">Staple cannot read this folder. {listing.denied.message}</p>
            <button type="button" onClick={api.up} className="text-foreground underline underline-offset-2 focus-ring">
              Go up
            </button>
          </div>
        ) : null}
        {rows.map((entry) => {
          const active = entry.name === activeName;
          return (
            <div
              key={entry.name}
              id={optionId(entry.name)}
              role="option"
              aria-selected={active}
              aria-disabled={!entry.readable || undefined}
              aria-label={folderRowName(entry)}
              data-folder={entry.name}
              title={entry.path}
              onClick={() => api.select(entry.name)}
              onDoubleClick={() => open(entry)}
              className={cn(
                "group flex cursor-default items-center gap-2.5 rounded-md px-2 text-body select-none",
                phone ? "min-h-12" : "min-h-8",
                active ? "bg-surface-selected text-foreground forced-colors:outline forced-colors:outline-[Highlight]" : "hover:bg-surface-hover",
                !entry.readable && "text-text-tertiary",
              )}
            >
              {entry.readable ? <Folder aria-hidden className="size-4 shrink-0 text-text-tertiary" /> : <FolderLock aria-hidden className="size-4 shrink-0 text-text-tertiary" />}
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
              <span className="flex shrink-0 items-center gap-1">
                {folderBadges(entry).map((badge) => (
                  <Badge key={badge.key} badge={badge} />
                ))}
              </span>
              {entry.readable ? (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`Open ${entry.name}`}
                  title="Open"
                  data-folder-open={entry.name}
                  onClick={(event) => {
                    event.stopPropagation();
                    open(entry);
                  }}
                  className={cn(
                    "relative flex shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-surface-active hover:text-foreground",
                    phone ? "size-11 -mr-2" : "size-6 before:absolute before:-inset-2",
                  )}
                >
                  <ChevronRight aria-hidden className="size-4" />
                </button>
              ) : (
                <span aria-hidden className={phone ? "w-9" : "w-6"} />
              )}
            </div>
          );
        })}
        {listing && !listing.denied && rows.length === 0 && !fieldError ? (
          <p className="m-0 px-2 py-3 text-label text-text-tertiary">{state.typed ? "No folder here starts with that." : "No folders here."}</p>
        ) : null}
      </div>
      {status ? (
        <p data-folder-status aria-live="polite" className="-mt-1 m-0 flex h-7 shrink-0 items-center gap-1 text-label text-text-tertiary">
          <span>{status.text}</span>
          {status.hidden ? (
            <>
              <span aria-hidden>·</span>
              <button type="button" data-toggle-hidden onClick={api.toggleHidden} className="text-text-secondary underline underline-offset-2 hover:text-foreground focus-ring">
                {status.hidden === "show" ? "Show" : "Hide"}
              </button>
            </>
          ) : null}
        </p>
      ) : (
        <p className="-mt-1 m-0 h-7 shrink-0 text-label text-text-tertiary">{state.loading ? "Reading…" : ""}</p>
      )}
    </div>
  );
}
