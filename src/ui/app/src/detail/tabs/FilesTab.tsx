/**
 * Files on a ticket: evidence and supporting material, not the ticket's writing (STA-810 §5).
 *
 * A filter row names the kinds that are actually here, with the total at the right. Pictures
 * and recordings share one grid of 16:10 frames: three across on a desk, two on a phone. Each
 * frame is reserved before its bytes arrive, so lazy loading moves nothing. Before and After
 * sit on the picture, the caption reads in two lines beneath it, then the file name and size.
 * Files with no picture are rows under Other files. Download and Open appear on hover and
 * focus at a desk; a finger has them on every picture and one ⋯ at the end of a row.
 *
 * A picture opens in a lightbox on a dark stage: pinch, wheel, double-click or the HUD zoom
 * it, a drag pans it, a swipe or the filmstrip steps, and Before/After of the same size keep
 * the zoom (Compare Hold). Escape resets the zoom first, then closes. A recording, PDF or note
 * opens in its own panel beside the ticket, or across the whole phone as a sheet.
 *
 * State (filter, which viewer is open, focus return, the focus trap's props) lives in
 * ./use-files-tab.ts, bytes in ./file-bytes.ts and the zoom arithmetic in ./lightbox-zoom.ts.
 * This file is markup and the lightbox's gestures.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Dialog } from "radix-ui";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Ellipsis,
  File as FileIcon,
  FileCode,
  FileText,
  Image as ImageIcon,
  Minus,
  Paperclip,
  Play,
  Plus,
  Video,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Markdown } from "@/lib/markdown";
import { useIsDesk } from "@/lib/use-media";
import type { IssueAttachment } from "@/lib/types";
import { DetailEmptyState, DetailRows, RelativeTime, SectionHeading, cn } from "../parts";
import { hasNoNumber, planRecordOf, recordNoun } from "../plan-record";
import { FilterChip, REACH } from "./ActivityTab";
import { FILE_PANEL_MIN, clampFilePanelWidth } from "./file-panel";
import { fileError, retainFile, useFileBytes } from "./file-bytes";
import {
  FILE_GROUPS,
  evidenceLabel,
  fileGroupId,
  formatFileSize,
  isMarkdownFile,
  splitFilename,
  type FileGroupId,
} from "./files";
import {
  DISMISS_COMMIT_PX,
  DISMISS_COMMIT_VELOCITY,
  KEYBOARD_STEP_FACTOR,
  RUBBER_BAND_RESISTANCE,
  SWIPE_COMMIT_RATIO,
  SWIPE_COMMIT_VELOCITY,
  canHoldCompare,
  clampTransform,
  computeFitBox,
  fitTransform,
  shouldPixelate,
  toggleDoubleTapZoom,
  toggleFitActualZoom,
  trueZoomPercent,
  wheelZoomFactor,
  zoomAroundPoint,
  zoomToActual,
  type LightboxTransform,
  type StageDimensions,
} from "./lightbox-zoom";
import { useFilePanelLayout, useFilesTab } from "./use-files-tab";
import type { TabProps } from "./registry";
import "./tabs.css";

type ViewerProps = ReturnType<typeof useFilesTab>;

function saveFile(url: string, filename: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
}

/** 0:42, 12:05, 1:02:10: a recording's length as a player shows it. */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** "8 files · 2.4 MiB" */
export function filesSummary(files: readonly Pick<IssueAttachment, "size">[]): string {
  const bytes = files.reduce((sum, file) => sum + (Number.isFinite(file.size) ? file.size : 0), 0);
  return `${files.length} ${files.length === 1 ? "file" : "files"} · ${formatFileSize(bytes)}`;
}

/** A picture or a recording sits in the grid; everything else is a row. */
const inGrid = (file: IssueAttachment) => {
  const group = fileGroupId(file.mediaType);
  return group === "images" || group === "videos";
};

/** A long name gives up its stem, never its extension: `screenshot-of-the-….png`. */
function Filename({ text, className }: { text: string; className?: string }) {
  const { stem, ext } = splitFilename(text);
  return (
    <span className={cn("inline-flex min-w-0 max-w-full items-baseline", className)} title={text}>
      <span className="truncate">{stem}</span>
      {ext ? <span className="shrink-0">{ext}</span> : null}
    </span>
  );
}

/**
 * Download and Open for one file. The bytes are fetched on the press, not while the list is on
 * screen. Open keeps the new tab from the click itself, then points it at the file, so the
 * browser does not treat it as a popup.
 */
function useFileShortcuts(workspace: string, file: IssueAttachment, readyUrl: string | null) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const run = (mode: "download" | "open") => {
    if (pending) return;
    if (readyUrl) {
      if (mode === "download") saveFile(readyUrl, file.filename);
      else if (!window.open(readyUrl, "_blank")) setError("The browser blocked opening this file.");
      return;
    }
    const popup = mode === "open" ? window.open("about:blank", "_blank") : null;
    if (mode === "open" && !popup) {
      setError("The browser blocked opening this file.");
      return;
    }
    setPending(true);
    setError(null);
    const held = retainFile(workspace, file.id);
    void held.ready
      .then(({ url }) => {
        // Keep the URL alive until the browser has consumed the navigation.
        window.setTimeout(held.release, mode === "open" ? 60_000 : 1_000);
        if (mode === "download") saveFile(url, file.filename);
        else if (popup) popup.location.href = url;
      })
      .catch((err: unknown) => {
        held.release();
        popup?.close();
        setError(fileError(err));
      })
      .finally(() => setPending(false));
  };
  const act = (mode: "download" | "open") => (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    run(mode);
  };
  return { error, pending, run, download: act("download"), open: act("open") };
}

type Shortcuts = ReturnType<typeof useFileShortcuts>;

/**
 * The two shortcuts. `float` draws them as small raised squares on a picture, shown on hover
 * and focus at a desk and always under a finger; `row` draws them as quiet icons at a row's end.
 */
function ShortcutButtons({
  file,
  shortcuts,
  float = false,
  className,
}: {
  file: IssueAttachment;
  shortcuts: Shortcuts;
  float?: boolean;
  className?: string;
}) {
  const button = cn(
    "focus-ring inline-flex items-center justify-center text-text-secondary hover:text-foreground disabled:opacity-50 [&>svg]:size-3.5",
    REACH,
    float
      ? "size-[26px] rounded-[7px] border border-border bg-card shadow-xs"
      : "size-7 rounded-md hover:bg-surface-hover [&>svg]:size-4",
  );
  return (
    <span
      data-file-shortcuts=""
      className={cn(
        "flex shrink-0 items-center",
        float
          ? "absolute top-1.5 right-1.5 gap-1 opacity-0 group-focus-within/file:opacity-100 group-hover/file:opacity-100 pointer-coarse:opacity-100 motion-safe:transition-opacity motion-safe:duration-150"
          : "gap-0.5",
        className,
      )}
    >
      <button type="button" className={button} disabled={shortcuts.pending} title="Download" aria-label={`Download ${file.filename}`} onClick={shortcuts.download}>
        <Download aria-hidden />
      </button>
      <button type="button" className={button} disabled={shortcuts.pending} title="Open in a new tab" aria-label={`Open ${file.filename}`} onClick={shortcuts.open}>
        <ArrowUpRight aria-hidden />
      </button>
    </span>
  );
}

/** A row under a finger keeps one ⋯ instead of two icons, so the name keeps its width. */
function ShortcutMenu({ file, shortcuts, className }: { file: IssueAttachment; shortcuts: Shortcuts; className?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-file-more=""
          disabled={shortcuts.pending}
          aria-label={`More actions for ${file.filename}`}
          title="More actions"
          className={cn(
            "focus-ring inline-flex size-7 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-foreground disabled:opacity-50 [&>svg]:size-4",
            REACH,
            className,
          )}
        >
          <Ellipsis aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuItem onSelect={() => shortcuts.run("open")}>
          <ArrowUpRight aria-hidden />
          Open in new tab
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => shortcuts.run("download")}>
          <Download aria-hidden />
          Download
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ShortcutError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <span role="alert" className="block truncate text-caption text-destructive" title={error}>
      {error}
    </span>
  );
}

function EvidenceBadge({ file, className }: { file: IssueAttachment; className?: string }) {
  const label = evidenceLabel(file);
  if (!label) return null;
  return (
    <span
      data-evidence-label={label}
      className={cn(
        "inline-flex h-[18px] items-center rounded-[5px] border border-border bg-[color-mix(in_oklab,var(--card)_88%,transparent)] px-1.5 text-caption font-medium text-text-secondary",
        className,
      )}
    >
      {label === "before" ? "Before" : "After"}
    </span>
  );
}

/** A frame waiting for its bytes: the same 16:10 box, breathing, so nothing moves on arrival. */
function Skeleton() {
  return <span aria-hidden className="absolute inset-0 bg-surface-sunken motion-safe:animate-pulse" />;
}

/**
 * A recording's first frame and its length, read off-screen: the grid shows a still, not a
 * player, and the only `<video>` in the page is the one the side panel plays.
 */
function useVideoStill(url: string | null) {
  const [still, setStill] = useState<{ url: string; poster: string | null; duration: number | null } | null>(null);
  useEffect(() => {
    if (!url || typeof document === "undefined") return;
    let cancelled = false;
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    const finish = (poster: string | null) => {
      if (cancelled) return;
      setStill({ url, poster, duration: Number.isFinite(video.duration) ? video.duration : null });
    };
    video.addEventListener("loadedmetadata", () => {
      video.currentTime = Math.min(0.1, (video.duration || 0) / 2);
    }, { once: true });
    video.addEventListener("seeked", () => {
      try {
        const width = 480;
        const height = video.videoWidth ? Math.round((width * video.videoHeight) / video.videoWidth) : 300;
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        canvas.getContext("2d")?.drawImage(video, 0, 0, width, height);
        finish(canvas.toDataURL("image/jpeg", 0.8));
      } catch {
        finish(null);
      }
    }, { once: true });
    video.addEventListener("error", () => finish(null), { once: true });
    video.src = url;
    return () => {
      cancelled = true;
      video.removeAttribute("src");
      video.load();
    };
  }, [url]);
  return still?.url === url ? still : null;
}

/** The caption in two lines, then `filename · size` (and the length of a recording). */
function CellText({ file, duration, error }: { file: IssueAttachment; duration?: number | null; error: string | null }) {
  const sub = [file.caption ? file.filename : null, formatFileSize(file.size), duration ? formatClock(duration) : null].filter(Boolean).join(" · ");
  return (
    <>
      <p className="m-0 mt-1.5 line-clamp-2 text-label text-foreground [overflow-wrap:anywhere]" title={file.caption || file.filename}>
        {file.caption || file.filename}
      </p>
      <p className="m-0 mt-px truncate text-caption text-text-tertiary" title={sub}>
        <span className="tabular-nums">{sub}</span>
      </p>
      <ShortcutError error={error} />
    </>
  );
}

const FRAME = "relative aspect-[16/10] overflow-hidden rounded-[10px] border border-border bg-surface-sunken";
const FRAME_BUTTON = "focus-ring absolute inset-0 block size-full rounded-[10px] text-left";

function ImageCell({ file, workspace, onOpen }: { file: IssueAttachment; workspace: string; onOpen: ViewerProps["open"] }) {
  const ref = useRef<HTMLLIElement>(null);
  const { loaded, error } = useFileBytes(workspace, file.id, { lazy: true, ref });
  const shortcuts = useFileShortcuts(workspace, file, loaded?.url ?? null);
  return (
    <li ref={ref} className="group/file min-w-0" data-file={file.id} data-file-kind="image">
      <div className={FRAME}>
        <button type="button" aria-label={`View ${file.filename}`} onClick={(event) => onOpen(file.id, event.currentTarget)} className={FRAME_BUTTON}>
          {loaded ? <img src={loaded.url} alt="" className="absolute inset-0 size-full object-cover object-top" /> : error ? null : <Skeleton />}
        </button>
        <EvidenceBadge file={file} className="pointer-events-none absolute top-1.5 left-1.5" />
        <ShortcutButtons file={file} shortcuts={shortcuts} float />
      </div>
      <CellText file={file} error={error ?? shortcuts.error} />
    </li>
  );
}

function VideoCell({
  file,
  workspace,
  selected,
  panelOpen,
  onOpen,
}: {
  file: IssueAttachment;
  workspace: string;
  selected: boolean;
  panelOpen: boolean;
  onOpen: ViewerProps["open"];
}) {
  const ref = useRef<HTMLLIElement>(null);
  const { loaded, error } = useFileBytes(workspace, file.id, { lazy: true, ref });
  const still = useVideoStill(loaded?.url ?? null);
  const shortcuts = useFileShortcuts(workspace, file, loaded?.url ?? null);
  return (
    <li ref={ref} className="group/file min-w-0" data-file={file.id} data-file-kind="video">
      <div className={cn(FRAME, selected && "outline-2 outline-offset-1 outline-foreground")}>
        <button
          type="button"
          data-file-row=""
          data-file-kind="video"
          aria-label={`Play ${file.filename}`}
          aria-pressed={selected}
          data-selected={selected ? "" : undefined}
          // Radix makes the page inert behind the panel; the grid stays a way to switch files.
          style={panelOpen ? { pointerEvents: "auto" } : undefined}
          onClick={(event) => onOpen(file.id, event.currentTarget)}
          className={FRAME_BUTTON}
        >
          {still?.poster ? (
            <img src={still.poster} alt="" className="absolute inset-0 size-full object-cover object-top" />
          ) : still || error ? null : (
            <Skeleton />
          )}
          <span aria-hidden className="absolute inset-0 flex items-center justify-center">
            <span className="inline-flex size-9 items-center justify-center rounded-full bg-[color-mix(in_oklab,var(--foreground)_78%,transparent)] text-card">
              <Play className="ml-0.5 size-4 fill-current" />
            </span>
          </span>
        </button>
        <EvidenceBadge file={file} className="pointer-events-none absolute top-1.5 left-1.5" />
        <ShortcutButtons file={file} shortcuts={shortcuts} float />
      </div>
      <CellText file={file} duration={still?.duration} error={error ?? shortcuts.error} />
    </li>
  );
}

type RowKind = "video" | "pdf" | "text" | "other";

function rowKind(id: FileGroupId): RowKind {
  if (id === "videos") return "video";
  if (id === "pdfs") return "pdf";
  if (id === "text") return "text";
  return "other";
}

function kindLabel(kind: RowKind): string {
  if (kind === "video") return "Video";
  if (kind === "pdf") return "PDF";
  if (kind === "text") return "Text";
  return "File";
}

function RowGlyph({ file }: { file: IssueAttachment }) {
  const kind = rowKind(fileGroupId(file.mediaType));
  const Icon = kind === "video" ? Video : kind === "other" ? (/html|xml|json|javascript/.test(file.mediaType) ? FileCode : FileIcon) : FileText;
  return (
    <span aria-hidden className="inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] border border-border bg-surface-sunken text-text-secondary">
      <Icon className="size-3.5" />
    </span>
  );
}

/** `12 KiB · codex-verify · yesterday`: the row's second line and the panel's. */
function FileMeta({ file, suffix }: { file: IssueAttachment; suffix?: string }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-label text-text-secondary">
      <span className="tabular-nums">{formatFileSize(file.size)}</span>
      {file.author ? (
        <>
          <span aria-hidden>·</span>
          <span className="min-w-0 truncate">{file.author}</span>
        </>
      ) : null}
      <span aria-hidden>·</span>
      <RelativeTime iso={file.createdAt} />
      {suffix ? (
        <>
          <span aria-hidden>·</span>
          <span>{suffix}</span>
        </>
      ) : null}
    </span>
  );
}

/**
 * One row under Other files, drawn as the shared DetailRow is (a hover fill, no box). Its own
 * markup because a row that opens is a button, and Download and Open must sit beside that
 * button, not inside it. A file that only downloads is not a row you can open.
 */
function FileRow({
  file,
  workspace,
  selected,
  panelOpen,
  onSelect,
}: {
  file: IssueAttachment;
  workspace: string;
  selected: boolean;
  panelOpen: boolean;
  onSelect: ViewerProps["open"];
}) {
  const kind = rowKind(fileGroupId(file.mediaType));
  const shortcuts = useFileShortcuts(workspace, file, null);
  const body = (
    <>
      <RowGlyph file={file} />
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="flex min-w-0 items-center gap-1.5">
          <Filename text={file.filename} className="text-body text-foreground" />
          <EvidenceBadge file={file} />
        </span>
        <FileMeta file={file} suffix={kind === "other" ? "Downloads only" : undefined} />
        <ShortcutError error={shortcuts.error} />
      </span>
    </>
  );
  const rowClass = "flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left";
  return (
    <li className="flex min-w-0 items-center gap-1 rounded-lg" data-file={file.id}>
      {kind !== "other" ? (
        <button
          type="button"
          data-file-row=""
          data-file-kind={kind}
          style={panelOpen ? { pointerEvents: "auto" } : undefined}
          aria-pressed={selected}
          data-selected={selected ? "" : undefined}
          onClick={(event) => onSelect(file.id, event.currentTarget)}
          className={cn("focus-ring", rowClass, selected ? "bg-surface-selected" : "hover:bg-surface-hover")}
        >
          {body}
        </button>
      ) : (
        <div data-file-row="" data-file-kind={kind} className={rowClass}>
          {body}
        </div>
      )}
      <span className="pr-1">
        <ShortcutButtons file={file} shortcuts={shortcuts} className="pointer-coarse:hidden" />
        <ShortcutMenu file={file} shortcuts={shortcuts} className="hidden pointer-coarse:inline-flex" />
      </span>
    </li>
  );
}

// ─────────────────────────────────────────────────────────────── viewers

const BAR_BUTTON = cn(
  "focus-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-body text-text-secondary hover:bg-surface-hover hover:text-foreground disabled:opacity-50 [&>svg]:size-4",
  REACH,
);
const ICON_BUTTON = cn("focus-ring inline-flex size-8 shrink-0 items-center justify-center rounded-md disabled:opacity-40 [&>svg]:size-4", REACH);
const BAR_ICON = cn(ICON_BUTTON, "text-text-secondary hover:bg-surface-hover hover:text-foreground");
/** The same controls on the dark stage (lightbox, a phone's video sheet): the theme does not apply there. */
const STAGE_ICON = cn(ICON_BUTTON, "text-[var(--stage-fg)] hover:bg-white/10");
const STAGE_BUTTON = cn(
  "focus-ring inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-body text-[var(--stage-fg)] hover:bg-white/10 disabled:opacity-40 [&>svg]:size-4",
  REACH,
);

/** Download and Open with their words; the words drop when the panel is dragged narrow. */
function FileActions({ filename, url }: { filename: string; url: string | null }) {
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <button type="button" className={BAR_BUTTON} disabled={url === null} aria-label={`Download ${filename}`} onClick={() => url && saveFile(url, filename)}>
        <Download aria-hidden />
        <span className="file-panel-action-label">Download</span>
      </button>
      <button type="button" className={BAR_BUTTON} disabled={url === null} aria-label={`Open ${filename}`} onClick={() => url && window.open(url, "_blank")}>
        <ArrowUpRight aria-hidden />
        <span className="file-panel-action-label">Open</span>
      </button>
    </div>
  );
}

function Missing({ message, onStage = false }: { message: string; onStage?: boolean }) {
  return (
    <p data-file-missing="" role="alert" className={cn("m-0 text-reading", onStage ? "text-[var(--stage-fg-muted)]" : "text-text-secondary")}>
      {message}
    </p>
  );
}

function CopyButton({ text, iconOnly = false }: { text: string | null; iconOnly?: boolean }) {
  const [copied, setCopied] = useState(false);
  const word = copied ? "Copied" : "Copy";
  const Icon = copied ? Check : Copy;
  return (
    <button
      type="button"
      className={iconOnly ? BAR_ICON : BAR_BUTTON}
      disabled={text === null}
      aria-live="polite"
      aria-label={iconOnly ? word : undefined}
      title={iconOnly ? word : undefined}
      onClick={() => {
        if (text === null) return;
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      <Icon aria-hidden />
      {iconOnly ? null : word}
    </button>
  );
}

function ResizeHandle({
  width,
  available,
  onWidth,
}: {
  width: number;
  available: number;
  onWidth: (next: number, done: boolean) => void;
}) {
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = width;
    const next = (clientX: number) => clampFilePanelWidth(startWidth + (startX - clientX), available);
    const move = (ev: PointerEvent) => onWidth(next(ev.clientX), false);
    const up = (ev: PointerEvent) => {
      if (handle.hasPointerCapture(ev.pointerId)) handle.releasePointerCapture(ev.pointerId);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      onWidth(next(ev.clientX), true);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  const nudge = (delta: number) => onWidth(clampFilePanelWidth(width + delta, available), true);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize file panel"
      aria-valuemin={FILE_PANEL_MIN}
      aria-valuemax={Math.round(available)}
      aria-valuenow={Math.round(width)}
      tabIndex={0}
      data-file-panel-resize=""
      title="Drag to resize"
      onPointerDown={onPointerDown}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 80 : 24;
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          nudge(step);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          nudge(-step);
        }
      }}
      className="group/resize focus-ring absolute top-0 bottom-0 -left-1.5 z-10 w-3 cursor-col-resize touch-none"
    >
      <span aria-hidden className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border" />
      <span aria-hidden className="absolute top-1/2 left-1/2 h-8 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-border-strong group-hover/resize:bg-text-tertiary" />
    </div>
  );
}

/**
 * The phone sheet's bar: Back, the name over `Kind · size · author · when`, and icons only.
 * A note keeps Open (and Wrap lines) behind ⋯ so Copy and Download stay one tap away.
 */
function SheetBar({
  file,
  kind,
  loaded,
  onStage,
  wrap,
  onWrap,
  onClose,
}: {
  file: IssueAttachment;
  kind: RowKind;
  loaded: { url: string; text: string | null } | null;
  onStage: boolean;
  wrap: boolean;
  onWrap: (next: boolean) => void;
  onClose: () => void;
}) {
  const icon = onStage ? STAGE_ICON : BAR_ICON;
  const url = loaded?.url ?? null;
  return (
    <div
      className={cn(
        "flex min-h-[52px] min-w-0 items-center gap-1 border-b px-1",
        onStage ? "border-[var(--stage-hairline)] bg-[var(--stage-chrome)]" : "border-border",
      )}
    >
      <button type="button" className={icon} onClick={onClose} aria-label="Close file" title="Back">
        <ArrowLeft aria-hidden />
      </button>
      <div className="flex min-w-0 flex-1 flex-col px-1">
        <Dialog.Title className={cn("m-0 flex min-w-0 text-body font-medium", onStage ? "text-[var(--stage-fg)]" : "text-foreground")}>
          <Filename text={file.filename} />
        </Dialog.Title>
        <span
          className={cn(
            "flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-caption",
            onStage ? "text-[var(--stage-fg-muted)]" : "text-text-secondary",
          )}
        >
          <span className="shrink-0">{kindLabel(kind)}</span>
          <span aria-hidden>·</span>
          <span className="shrink-0 tabular-nums">{formatFileSize(file.size)}</span>
          {file.author ? (
            <>
              <span aria-hidden>·</span>
              <span className="min-w-0 truncate">{file.author}</span>
            </>
          ) : null}
          <span aria-hidden>·</span>
          <span className="shrink-0">
            <RelativeTime iso={file.createdAt} />
          </span>
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {kind === "text" ? <CopyButton text={loaded?.text ?? null} iconOnly /> : null}
        <button type="button" className={icon} disabled={url === null} aria-label={`Download ${file.filename}`} title="Download" onClick={() => url && saveFile(url, file.filename)}>
          <Download aria-hidden />
        </button>
        {kind === "text" ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className={icon} aria-label="More file options" title="More">
                <Ellipsis aria-hidden />
              </button>
            </DropdownMenuTrigger>
            {/* Above the sheet (z-60), which is where this menu opens. */}
            <DropdownMenuContent align="end" className="z-[80] min-w-44">
              <DropdownMenuItem disabled={url === null} onSelect={() => url && window.open(url, "_blank")}>
                <ArrowUpRight aria-hidden />
                Open in new tab
              </DropdownMenuItem>
              {isMarkdownFile(file.filename) ? null : (
                <DropdownMenuCheckboxItem data-file-wrap-toggle="" checked={wrap} onCheckedChange={(next) => onWrap(next === true)}>
                  Wrap lines
                </DropdownMenuCheckboxItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <button type="button" className={icon} disabled={url === null} aria-label={`Open ${file.filename}`} title="Open" onClick={() => url && window.open(url, "_blank")}>
            <ArrowUpRight aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}

/** A phone does not draw a PDF inside the page: its own viewer does that better. */
function PdfInterstitial({ file, url }: { file: IssueAttachment; url: string | null }) {
  return (
    <div data-pdf-interstitial="" className="flex w-full max-w-80 flex-col items-center gap-3 text-center">
      <span className="flex size-12 items-center justify-center rounded-xl border border-border bg-surface-sunken text-text-secondary">
        <FileText aria-hidden className="size-6" />
      </span>
      <div className="flex min-w-0 max-w-full flex-col items-center gap-0.5">
        <Filename text={file.filename} className="text-title font-medium text-foreground" />
        <p className="m-0 text-label text-text-secondary tabular-nums">PDF · {formatFileSize(file.size)}</p>
        {file.caption ? <p className="m-0 text-caption text-text-secondary">{file.caption}</p> : null}
      </div>
      <Button type="button" size="lg" className="mt-1 h-11 w-full" disabled={url === null} onClick={() => url && window.open(url, "_blank")}>
        Open PDF
        <ArrowUpRight aria-hidden />
      </Button>
      <button type="button" className={BAR_BUTTON} disabled={url === null} onClick={() => url && saveFile(url, file.filename)}>
        <Download aria-hidden />
        Download
      </button>
      <p className="m-0 text-label text-text-tertiary">PDFs open in your phone&apos;s viewer.</p>
    </div>
  );
}

function FilePanel({
  file,
  workspace,
  onClose,
  contentProps,
}: {
  file: IssueAttachment;
  workspace: string;
  onClose: () => void;
  contentProps: ViewerProps["contentProps"];
}) {
  const { dock, shown, setWidthTo } = useFilePanelLayout();
  const { loaded, error } = useFileBytes(workspace, file.id);
  const kind = rowKind(fileGroupId(file.mediaType));
  const markdown = isMarkdownFile(file.filename);
  const text = loaded?.text ?? null;
  const sheet = dock.sheet;
  // A phone plays a recording full-bleed on the dark stage.
  const onStage = sheet && kind === "video";
  // A plain note and a phone's recording run edge to edge; everything else sits in the gutter.
  const flush = sheet && (kind === "video" || (kind === "text" && !markdown));
  // A phone wraps long lines (and can turn that off); a desk keeps them and scrolls.
  const [wrap, setWrap] = useState(sheet);
  return (
    <Dialog.Content
      {...contentProps}
      data-file-panel=""
      data-file-panel-width={shown}
      data-sheet={sheet ? "true" : undefined}
      className={cn(
        "file-panel fixed z-[60] flex flex-col shadow-xl outline-none",
        onStage ? "bg-surface-stage text-[var(--stage-fg)]" : "bg-card text-foreground",
        sheet ? "inset-0" : "top-0 bottom-0 border-l border-border",
      )}
      style={sheet ? { pointerEvents: "auto" } : { pointerEvents: "auto", right: dock.right, width: shown }}
    >
      {sheet ? (
        <SheetBar file={file} kind={kind} loaded={loaded} onStage={onStage} wrap={wrap} onWrap={setWrap} onClose={onClose} />
      ) : (
        <>
          <ResizeHandle width={shown} available={dock.available} onWidth={setWidthTo} />
          <div className="flex min-w-0 items-start gap-2 border-b border-border px-4 py-3">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex min-w-0 items-center gap-1.5">
                <Dialog.Title className="m-0 flex min-w-0 text-body font-semibold text-foreground">
                  <Filename text={file.filename} />
                </Dialog.Title>
                <EvidenceBadge file={file} />
              </span>
              {file.caption ? <p className="m-0 line-clamp-2 text-label text-text-secondary">{file.caption}</p> : null}
              <FileMeta file={file} />
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              {kind === "text" ? <CopyButton text={text} /> : null}
              <FileActions filename={file.filename} url={loaded?.url ?? null} />
              <button type="button" className={BAR_ICON} onClick={onClose} aria-label="Close file">
                <X aria-hidden />
              </button>
            </div>
          </div>
        </>
      )}
      {sheet && file.caption && (kind === "text" || kind === "other") ? (
        <p className="m-0 border-b border-border px-4 py-2.5 text-reading text-text-secondary">{file.caption}</p>
      ) : null}
      <div
        data-file-viewer=""
        data-file-kind={kind}
        className={cn(
          "flex min-h-0 flex-1 flex-col overflow-auto",
          onStage ? "items-center justify-center bg-surface-stage" : flush ? "bg-surface-sunken" : sheet && kind === "pdf" ? "items-center justify-center p-6" : "p-4",
        )}
      >
        {error ? (
          <div className={cn(flush && "p-4")}>
            <Missing message={error} onStage={onStage} />
          </div>
        ) : kind === "pdf" && sheet ? (
          <PdfInterstitial file={file} url={loaded?.url ?? null} />
        ) : !loaded ? (
          <div
            aria-hidden
            className={cn("aspect-[16/10] w-full motion-safe:animate-pulse", onStage ? "bg-white/5" : flush ? "bg-surface-sunken" : "rounded-[10px] bg-surface-sunken")}
          />
        ) : kind === "video" && onStage ? (
          <figure className="m-0 flex min-h-0 w-full flex-1 flex-col items-center justify-center">
            <video controls playsInline preload="metadata" src={loaded.url} className="max-h-full w-full object-contain">
              {file.filename}
            </video>
            {file.caption ? <figcaption className="px-4 py-2 text-center text-caption text-[var(--stage-fg-muted)]">{file.caption}</figcaption> : null}
          </figure>
        ) : kind === "video" ? (
          <video controls playsInline preload="metadata" src={loaded.url} className="max-h-full w-full rounded-[10px] border border-border bg-surface-sunken">
            {file.filename}
          </video>
        ) : kind === "pdf" ? (
          <iframe title={file.filename} src={loaded.url} className="min-h-96 w-full flex-1 rounded-[10px] border border-border bg-surface-raised" />
        ) : kind === "text" && text !== null && markdown ? (
          <div className="tab-prose text-reading">
            <Markdown text={text} />
          </div>
        ) : kind === "text" ? (
          <pre
            className={cn(
              "m-0 font-mono text-label text-foreground",
              sheet ? "min-h-full flex-1 p-4" : "max-h-full overflow-auto rounded-[10px] border border-border bg-surface-sunken p-3",
              wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "overflow-x-auto whitespace-pre",
            )}
          >
            {text ?? ""}
          </pre>
        ) : (
          <p className="m-0 text-reading text-text-secondary">This file downloads. It is not shown in the page.</p>
        )}
      </div>
    </Dialog.Content>
  );
}

function FilmstripThumb({
  file,
  workspace,
  current,
  onSelect,
}: {
  file: IssueAttachment;
  workspace: string;
  current: boolean;
  onSelect: () => void;
}) {
  const { loaded } = useFileBytes(workspace, file.id);
  const label = evidenceLabel(file);
  const ref = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (current) ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  }, [current]);
  return (
    <button
      ref={ref}
      type="button"
      aria-label={file.filename}
      aria-current={current ? "true" : undefined}
      onClick={onSelect}
      className={cn(
        "focus-ring relative size-9 shrink-0 snap-center overflow-hidden rounded-md bg-white/10 motion-safe:transition-opacity motion-safe:duration-150 md:size-12",
        current ? "opacity-100 ring-2 ring-[var(--stage-fg)]" : "opacity-60 hover:opacity-85",
      )}
    >
      {loaded ? (
        <img src={loaded.url} alt="" className="size-full object-cover object-top" />
      ) : (
        <ImageIcon aria-hidden className="mx-auto size-4 text-[var(--stage-fg-muted)]" />
      )}
      {label ? (
        <span
          aria-hidden
          className={cn(
            "absolute top-1 left-1 size-1 rounded-full shadow-[0_0_0_1px_rgb(0_0_0/0.6)]",
            label === "after" ? "bg-[var(--stage-fg)]" : "bg-[var(--stage-fg-muted)]",
          )}
        />
      ) : null}
    </button>
  );
}

/** The picture beside this one, peeking in while a swipe is under way. */
function LightboxNeighbor({ workspace, file }: { workspace: string; file: IssueAttachment }) {
  const { loaded } = useFileBytes(workspace, file.id);
  if (!loaded) return null;
  return <img src={loaded.url} alt="" aria-hidden draggable={false} className="pointer-events-none max-h-full max-w-full object-contain" />;
}

interface PointerPos {
  x: number;
  y: number;
}

const ZOOMED = 1.02;

function Lightbox({
  images,
  index,
  workspace,
  onIndex,
  onClose,
  contentProps,
}: {
  images: IssueAttachment[];
  index: number;
  workspace: string;
  onIndex: (index: number) => void;
  onClose: () => void;
  contentProps: ViewerProps["contentProps"];
}) {
  const file = images[index]!;
  const isDesk = useIsDesk();
  const isDeskRef = useRef(isDesk);
  isDeskRef.current = isDesk;
  const prevFile = index > 0 ? images[index - 1]! : null;
  const nextFile = index < images.length - 1 ? images[index + 1]! : null;
  const { loaded, error } = useFileBytes(workspace, file.id);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const loadedUrlRef = useRef<string | null>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 });
  const [transform, setTransform] = useState<LightboxTransform>({ s: 1, tx: 0, ty: 0 });
  const [animated, setAnimated] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [swipeX, setSwipeX] = useState(0);
  const [dismissY, setDismissY] = useState(0);
  const [chromeShown, setChromeShown] = useState(true);
  const [captionExpanded, setCaptionExpanded] = useState(false);
  const [compareHeld, setCompareHeld] = useState(false);

  const transformRef = useRef(transform);
  transformRef.current = transform;
  const dimsRef = useRef<StageDimensions>({ stageW: 0, stageH: 0, naturalW: 0, naturalH: 0 });
  const prevNaturalRef = useRef<{ width: number; height: number } | null>(null);
  const heldTransformRef = useRef<LightboxTransform | null>(null);
  const indexRef = useRef(index);

  const stageDims: StageDimensions = {
    stageW: stageSize.width,
    stageH: stageSize.height,
    naturalW: naturalSize.width,
    naturalH: naturalSize.height,
  };
  dimsRef.current = stageDims;

  const fitBox = computeFitBox(stageDims);
  const truePct = trueZoomPercent(transform.s, fitBox.fitScale);
  const isZoomed = transform.s > ZOOMED;
  const pixelated = shouldPixelate(transform.s, fitBox.fitScale);

  const isPhoneViewport = () => !isDeskRef.current;

  // Measure the stage continuously so rotations and resizes stay centered.
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setStageSize({ width: rect.width, height: rect.height });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Re-fit or clamp when stage dimensions change.
  useEffect(() => {
    if (stageDims.stageW <= 0 || stageDims.stageH <= 0 || stageDims.naturalW <= 0) return;
    setAnimated(false);
    setTransform((cur) => (cur.s <= ZOOMED ? fitTransform(stageDims) : clampTransform(cur, stageDims)));
  }, [stageDims.stageW, stageDims.stageH, stageDims.naturalW, stageDims.naturalH]);

  // Snapshot natural size & transform before switching slides for Compare Hold.
  const stepTo = useCallback(
    (nextIndex: number) => {
      if (nextIndex < 0 || nextIndex >= images.length || nextIndex === indexRef.current) return;
      if (naturalSize.width > 0 && naturalSize.height > 0) {
        prevNaturalRef.current = { width: naturalSize.width, height: naturalSize.height };
        heldTransformRef.current = transformRef.current;
      }
      setSwipeX(0);
      setDismissY(0);
      setCaptionExpanded(false);
      onIndex(nextIndex);
    },
    [images.length, naturalSize.height, naturalSize.width, onIndex],
  );
  indexRef.current = index;

  // Reset per-slide state when the file changes. A layout effect, declared before the read
  // below: a cached picture paints in this same commit, and its size must survive the reset.
  useLayoutEffect(() => {
    loadedUrlRef.current = null;
    setNaturalSize({ width: 0, height: 0 });
    setSwipeX(0);
    setDismissY(0);
    setCaptionExpanded(false);
    setCompareHeld(false);
  }, [file.id]);

  const handleImageLoad = useCallback((img: HTMLImageElement) => {
    const src = img.currentSrc || img.src;
    if (src && loadedUrlRef.current === src) return;
    if (src) loadedUrlRef.current = src;
    const nextW = img.naturalWidth || 1;
    const nextH = img.naturalHeight || 1;
    setNaturalSize({ width: nextW, height: nextH });
    const dims: StageDimensions = {
      stageW: dimsRef.current.stageW,
      stageH: dimsRef.current.stageH,
      naturalW: nextW,
      naturalH: nextH,
    };
    const held = heldTransformRef.current;
    const prevNat = prevNaturalRef.current;
    heldTransformRef.current = null;
    prevNaturalRef.current = null;
    setAnimated(false);
    if (held && held.s > ZOOMED && canHoldCompare(prevNat, { width: nextW, height: nextH })) {
      setTransform(clampTransform(held, dims));
      setCompareHeld(true);
    } else {
      setTransform(fitTransform(dims));
      setCompareHeld(false);
      if (isPhoneViewport()) setChromeShown(true);
    }
  }, []);

  // When the shared blob URL is already decoded in memory, read natural dimensions on frame 0.
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) handleImageLoad(img);
  }, [loaded?.url, handleImageLoad]);

  const applyAnimated = useCallback((next: LightboxTransform) => {
    setAnimated(true);
    setTransform(next);
    if (isPhoneViewport()) setChromeShown(next.s <= ZOOMED);
  }, []);

  const zoomStep = useCallback(
    (factor: number) => {
      const dims = dimsRef.current;
      const cur = transformRef.current;
      applyAnimated(zoomAroundPoint(cur, cur.s * factor, dims.stageW / 2, dims.stageH / 2, dims));
    },
    [applyAnimated],
  );

  const resetFit = useCallback(() => {
    applyAnimated(fitTransform(dimsRef.current));
  }, [applyAnimated]);

  // ←/→ step, + and − zoom, 0 fits, 1 is actual pixels. The focus trap keeps every key in here.
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const act = (run: () => void) => {
      event.preventDefault();
      event.stopPropagation();
      run();
    };
    if (event.key === "ArrowLeft") act(() => stepTo(index - 1));
    else if (event.key === "ArrowRight") act(() => stepTo(index + 1));
    else if (event.key === "+" || event.key === "=") act(() => zoomStep(KEYBOARD_STEP_FACTOR));
    else if (event.key === "-" || event.key === "_") act(() => zoomStep(1 / KEYBOARD_STEP_FACTOR));
    else if (event.key === "0") act(resetFit);
    else if (event.key === "1") act(() => applyAnimated(zoomToActual(transformRef.current, dimsRef.current)));
  };

  // Escape in two steps: the first one fits a zoomed picture, the next one closes.
  const onEscapeKeyDown = (event: KeyboardEvent) => {
    contentProps.onEscapeKeyDown(event);
    if (transformRef.current.s > ZOOMED) {
      event.preventDefault();
      resetFit();
    }
  };

  // Non-passive wheel + iOS gesturestart listeners on the stage.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const dims = dimsRef.current;
      const cur = transformRef.current;
      const rect = stage.getBoundingClientRect();
      const fx = event.clientX - rect.left;
      const fy = event.clientY - rect.top;

      // Horizontal wheel or Shift+wheel pans while zoomed.
      if (cur.s > ZOOMED && !event.ctrlKey && (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))) {
        const dx = event.shiftKey && event.deltaX === 0 ? -event.deltaY : -event.deltaX;
        const dy = event.shiftKey ? 0 : -event.deltaY;
        setAnimated(false);
        setTransform(clampTransform({ s: cur.s, tx: cur.tx + dx, ty: cur.ty + dy }, dims));
        return;
      }

      const next = zoomAroundPoint(cur, cur.s * wheelZoomFactor(event.deltaY, event.ctrlKey), fx, fy, dims);
      setAnimated(false);
      setTransform(next);
      if (isPhoneViewport()) setChromeShown(next.s <= ZOOMED);
    };
    const onGestureStart = (event: Event) => event.preventDefault();
    stage.addEventListener("wheel", onWheel, { passive: false });
    stage.addEventListener("gesturestart", onGestureStart, { passive: false });
    return () => {
      stage.removeEventListener("wheel", onWheel);
      stage.removeEventListener("gesturestart", onGestureStart);
    };
  }, []);

  // Pointer-event gesture state machine (pinch, pan + inertia, swipe, swipe-down dismiss, tap/double-tap).
  const pointersRef = useRef(new Map<number, PointerPos>());
  const gestureRef = useRef<{
    mode: "idle" | "pan" | "swipe-x" | "dismiss-y" | "pinch";
    startX: number;
    startY: number;
    startTime: number;
    lastX: number;
    lastY: number;
    lastTime: number;
    vx: number;
    vy: number;
    startTransform: LightboxTransform;
    pinchDist: number;
    pinchMid: PointerPos;
    moved: boolean;
    startedOnImage: boolean;
  }>({
    mode: "idle",
    startX: 0,
    startY: 0,
    startTime: 0,
    lastX: 0,
    lastY: 0,
    lastTime: 0,
    vx: 0,
    vy: 0,
    startTransform: { s: 1, tx: 0, ty: 0 },
    pinchDist: 0,
    pinchMid: { x: 0, y: 0 },
    moved: false,
    startedOnImage: false,
  });
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const singleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastDoubleToggleRef = useRef(0);

  useEffect(
    () => () => {
      if (singleTapTimerRef.current !== null) clearTimeout(singleTapTimerRef.current);
    },
    [],
  );

  const stageLocalPoint = (clientX: number, clientY: number): PointerPos => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: clientX, y: clientY };
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  const triggerDoubleToggle = useCallback(
    (fx: number, fy: number) => {
      const now = Date.now();
      if (now - lastDoubleToggleRef.current < 50) return;
      lastDoubleToggleRef.current = now;
      if (singleTapTimerRef.current !== null) {
        clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      applyAnimated(toggleDoubleTapZoom(transformRef.current, fx, fy, dimsRef.current));
    },
    [applyAnimated],
  );

  const onStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if ((event.target as HTMLElement | null)?.closest("button")) return;
    const stage = stageRef.current;
    if (!stage) return;
    try {
      stage.setPointerCapture(event.pointerId);
    } catch {
      /* synthetic tests may omit active pointer capture */
    }
    const pos = stageLocalPoint(event.clientX, event.clientY);
    pointersRef.current.set(event.pointerId, pos);
    const g = gestureRef.current;
    const now = performance.now();

    if (pointersRef.current.size === 2) {
      const [p1, p2] = [...pointersRef.current.values()] as [PointerPos, PointerPos];
      g.mode = "pinch";
      g.pinchDist = Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      g.pinchMid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
      g.startTransform = transformRef.current;
      g.moved = true;
      setAnimated(false);
      setSwipeX(0);
      setDismissY(0);
      if (isPhoneViewport()) setChromeShown(false);
      return;
    }

    if (pointersRef.current.size === 1) {
      g.mode = transformRef.current.s > ZOOMED ? "pan" : "idle";
      g.startX = pos.x;
      g.startY = pos.y;
      g.lastX = pos.x;
      g.lastY = pos.y;
      g.startTime = now;
      g.lastTime = now;
      g.vx = 0;
      g.vy = 0;
      g.startTransform = transformRef.current;
      g.moved = false;
      g.startedOnImage = (event.target as HTMLElement | null)?.closest("[data-lightbox-image]") !== null;
      setAnimated(false);
      if (transformRef.current.s > ZOOMED) setDragging(true);
    }
  };

  const onStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    const pos = stageLocalPoint(event.clientX, event.clientY);
    pointersRef.current.set(event.pointerId, pos);
    const g = gestureRef.current;
    const now = performance.now();
    const dt = Math.max(1, now - g.lastTime);

    if (pointersRef.current.size === 2 && g.mode === "pinch") {
      const [p1, p2] = [...pointersRef.current.values()] as [PointerPos, PointerPos];
      const dist = Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
      const scaled = zoomAroundPoint(g.startTransform, g.startTransform.s * (dist / g.pinchDist), g.pinchMid.x, g.pinchMid.y, dimsRef.current, {
        rubber: true,
      });
      setTransform(
        clampTransform({ s: scaled.s, tx: scaled.tx + (mid.x - g.pinchMid.x), ty: scaled.ty + (mid.y - g.pinchMid.y) }, dimsRef.current, {
          rubber: true,
        }),
      );
      return;
    }

    if (pointersRef.current.size !== 1) return;
    const dx = pos.x - g.startX;
    const dy = pos.y - g.startY;
    if (Math.hypot(dx, dy) > 8) g.moved = true;
    g.vx = (pos.x - g.lastX) / dt;
    g.vy = (pos.y - g.lastY) / dt;
    g.lastX = pos.x;
    g.lastY = pos.y;
    g.lastTime = now;

    if (g.mode === "pan") {
      setTransform(
        clampTransform({ s: g.startTransform.s, tx: g.startTransform.tx + dx, ty: g.startTransform.ty + dy }, dimsRef.current, { rubber: true }),
      );
      return;
    }

    if (g.mode === "idle" && Math.hypot(dx, dy) > 10) {
      if (Math.abs(dx) >= Math.abs(dy)) g.mode = "swipe-x";
      else if (dy > 0) g.mode = "dismiss-y";
    }

    if (g.mode === "swipe-x") {
      const atStart = index === 0 && dx > 0;
      const atEnd = index >= images.length - 1 && dx < 0;
      setSwipeX(atStart || atEnd ? dx * RUBBER_BAND_RESISTANCE : dx);
    } else if (g.mode === "dismiss-y") {
      setDismissY(Math.max(0, dy));
    }
  };

  const onStagePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pos = stageLocalPoint(event.clientX, event.clientY);
    pointersRef.current.delete(event.pointerId);
    const stage = stageRef.current;
    if (stage?.hasPointerCapture?.(event.pointerId)) {
      try {
        stage.releasePointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
    }
    const g = gestureRef.current;
    setDragging(false);

    if (g.mode === "pinch") {
      if (pointersRef.current.size === 0) {
        g.mode = "idle";
        applyAnimated(clampTransform(transformRef.current, dimsRef.current));
      }
      return;
    }

    if (g.mode === "pan") {
      g.mode = "idle";
      const cur = transformRef.current;
      const speed = Math.hypot(g.vx, g.vy);
      const reducedMotion = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      const projected = !reducedMotion && speed > 0.15 ? { s: cur.s, tx: cur.tx + g.vx * 160, ty: cur.ty + g.vy * 160 } : cur;
      setAnimated(true);
      setTransform(clampTransform(projected, dimsRef.current));
      return;
    }

    if (g.mode === "swipe-x") {
      g.mode = "idle";
      const dx = pos.x - g.startX;
      const threshold = Math.max(48, dimsRef.current.stageW * SWIPE_COMMIT_RATIO);
      if ((dx < -threshold || g.vx < -SWIPE_COMMIT_VELOCITY) && index < images.length - 1) {
        stepTo(index + 1);
      } else if ((dx > threshold || g.vx > SWIPE_COMMIT_VELOCITY) && index > 0) {
        stepTo(index - 1);
      } else {
        setAnimated(true);
        setSwipeX(0);
      }
      return;
    }

    if (g.mode === "dismiss-y") {
      g.mode = "idle";
      const dy = pos.y - g.startY;
      if (dy > DISMISS_COMMIT_PX || g.vy > DISMISS_COMMIT_VELOCITY) {
        onClose();
      } else {
        setAnimated(true);
        setDismissY(0);
      }
      return;
    }

    // Tap / click handling when pointer did not drag.
    if (!g.moved && event.type === "pointerup") {
      const now = Date.now();
      if (event.pointerType === "touch") {
        const prev = lastTapRef.current;
        if (prev && now - prev.time < 280 && Math.hypot(pos.x - prev.x, pos.y - prev.y) < 32) {
          lastTapRef.current = null;
          triggerDoubleToggle(pos.x, pos.y);
          return;
        }
        lastTapRef.current = { time: now, x: pos.x, y: pos.y };
        singleTapTimerRef.current = setTimeout(() => {
          singleTapTimerRef.current = null;
          setChromeShown((shown) => !shown);
        }, 260);
      } else if (!g.startedOnImage && transformRef.current.s <= ZOOMED) {
        // Desktop click on empty stage closes the lightbox.
        onClose();
      }
    }
  };

  const label = evidenceLabel(file);
  const dismissScale = dismissY > 0 ? Math.max(0.88, 1 - dismissY / 1400) : 1;
  const stageOpacity = dismissY > 0 ? Math.max(0.25, 1 - dismissY / 420) : 1;
  const url = loaded?.url ?? null;
  const counter = `${index + 1} / ${images.length}`;
  const hudButton = "focus-ring inline-flex size-8 min-h-0 items-center justify-center rounded-full hover:bg-white/10 disabled:opacity-35 [&>svg]:size-4";
  const stepButton = cn(
    "focus-ring z-10 inline-flex size-10 items-center justify-center rounded-full border border-[var(--stage-hairline)] bg-[var(--stage-chrome)] text-[var(--stage-fg)] backdrop-blur-md hover:bg-white/15 disabled:opacity-30 [&>svg]:size-5",
    "max-md:sr-only max-md:focus:not-sr-only max-md:focus:fixed max-md:focus:top-1/2 max-md:focus:-translate-y-1/2",
    "md:absolute md:top-1/2 md:-translate-y-1/2",
  );
  // Buttons on the stage keep their own presses: no pan, no double-click zoom underneath.
  const ownPress = {
    onPointerDown: (event: ReactPointerEvent) => event.stopPropagation(),
    onDoubleClick: (event: ReactMouseEvent) => event.stopPropagation(),
  };

  const zoomHud = (
    <div data-lightbox-hud="" className="lightbox-hud inline-flex h-9 items-center rounded-full px-1 text-[var(--stage-fg)]">
      <button type="button" className={hudButton} disabled={!isZoomed} aria-label="Zoom out" title="Zoom out (−)" onClick={() => zoomStep(1 / KEYBOARD_STEP_FACTOR)}>
        <Minus aria-hidden />
      </button>
      <button
        type="button"
        data-lightbox-zoom-toggle=""
        className="focus-ring min-h-0 min-w-[52px] rounded-full px-1.5 text-center text-label tabular-nums hover:bg-white/10"
        aria-label={isZoomed ? `Zoom ${truePct}%, reset to fit` : `Zoom ${truePct}%, fit to screen`}
        title="Toggle Fit / 100%"
        onClick={() => applyAnimated(toggleFitActualZoom(transformRef.current, dimsRef.current))}
      >
        {truePct}%
      </button>
      <button
        type="button"
        className={hudButton}
        disabled={transform.s >= fitBox.maxScale - 0.02}
        aria-label="Zoom in"
        title="Zoom in (+)"
        onClick={() => zoomStep(KEYBOARD_STEP_FACTOR)}
      >
        <Plus aria-hidden />
      </button>
    </div>
  );

  return (
    <Dialog.Content
      {...contentProps}
      onKeyDown={onKeyDown}
      onEscapeKeyDown={onEscapeKeyDown}
      data-file-lightbox=""
      data-chrome={chromeShown ? "shown" : "hidden"}
      data-image-ready={naturalSize.width > 0 ? "true" : undefined}
      data-lightbox-zoom={String(truePct)}
      data-lightbox-scale={transform.s.toFixed(2)}
      data-compare-held={compareHeld ? "true" : undefined}
      className="lightbox-root fixed inset-0 z-[70] flex flex-col overflow-hidden outline-none"
      style={{ pointerEvents: "auto", backgroundColor: dismissY > 0 ? `rgb(11 11 12 / ${stageOpacity})` : undefined }}
    >
      <div className="lightbox-chrome lightbox-chrome-top relative z-20 flex shrink-0 items-center gap-2 border-b py-2 md:px-5">
        <span className="shrink-0 text-label text-[var(--stage-fg-muted)] tabular-nums md:hidden">{counter}</span>
        <div className="min-w-0 flex-1">
          <Dialog.Title className="m-0 flex min-w-0 text-body font-medium text-[var(--stage-fg)]">
            <Filename text={file.filename} />
          </Dialog.Title>
          <div className="flex min-w-0 items-center gap-1.5 overflow-hidden text-caption whitespace-nowrap text-[var(--stage-fg-muted)]">
            {label ? (
              <>
                <span className="shrink-0">{label === "before" ? "Before" : "After"}</span>
                <span aria-hidden>·</span>
              </>
            ) : null}
            <span className="shrink-0 tabular-nums">{formatFileSize(file.size)}</span>
            {file.author ? (
              <>
                <span aria-hidden>·</span>
                <span className="truncate">{file.author}</span>
              </>
            ) : null}
            <span aria-hidden className="hidden md:inline">
              ·
            </span>
            <span className="hidden shrink-0 tabular-nums md:inline">{counter}</span>
          </div>
        </div>
        {isDesk ? (
          <div className="flex shrink-0 items-center gap-1">
            <button type="button" className={STAGE_BUTTON} disabled={url === null} aria-label={`Download ${file.filename}`} onClick={() => url && saveFile(url, file.filename)}>
              <Download aria-hidden />
              Download
            </button>
            <button type="button" className={STAGE_BUTTON} disabled={url === null} aria-label={`Open ${file.filename}`} onClick={() => url && window.open(url, "_blank")}>
              <ArrowUpRight aria-hidden />
              Open
            </button>
          </div>
        ) : null}
        <button type="button" className={STAGE_ICON} onClick={onClose} aria-label="Close" title="Close (Esc)">
          <X aria-hidden />
        </button>
      </div>

      <div
        ref={stageRef}
        data-lightbox-stage=""
        onPointerDown={onStagePointerDown}
        onPointerMove={onStagePointerMove}
        onPointerUp={onStagePointerUp}
        onPointerCancel={onStagePointerUp}
        onDoubleClick={(event) => {
          const pt = stageLocalPoint(event.clientX, event.clientY);
          triggerDoubleToggle(pt.x, pt.y);
        }}
        className={cn("lightbox-stage relative min-h-0 flex-1 overflow-hidden", isZoomed ? (dragging ? "cursor-grabbing" : "cursor-grab") : "cursor-zoom-in")}
      >
        {/* Previous / Next: round stage arrows at a desk; a phone swipes, and keeps them for the keyboard. */}
        <button
          type="button"
          {...ownPress}
          disabled={index === 0}
          aria-label="Previous"
          title="Previous (←)"
          onClick={(event) => {
            event.stopPropagation();
            stepTo(index - 1);
          }}
          className={cn(stepButton, "max-md:focus:left-3 md:left-4")}
        >
          <ChevronLeft aria-hidden />
        </button>
        <button
          type="button"
          {...ownPress}
          disabled={index >= images.length - 1}
          aria-label="Next"
          title="Next (→)"
          onClick={(event) => {
            event.stopPropagation();
            stepTo(index + 1);
          }}
          className={cn(stepButton, "max-md:focus:right-3 md:right-4")}
        >
          <ChevronRight aria-hidden />
        </button>

        {swipeX > 0 && prevFile ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-2" style={{ transform: `translate3d(${swipeX - stageDims.stageW - 16}px, 0, 0)` }}>
            <LightboxNeighbor workspace={workspace} file={prevFile} />
          </div>
        ) : null}
        {swipeX < 0 && nextFile ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-2" style={{ transform: `translate3d(${swipeX + stageDims.stageW + 16}px, 0, 0)` }}>
            <LightboxNeighbor workspace={workspace} file={nextFile} />
          </div>
        ) : null}

        {error ? (
          <div className="flex size-full items-center justify-center p-6">
            <Missing message={error} onStage />
          </div>
        ) : loaded ? (
          <div
            data-lightbox-image=""
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: fitBox.fitW > 0 ? fitBox.fitW : "100%",
              height: fitBox.fitH > 0 ? fitBox.fitH : "100%",
              transformOrigin: "0 0",
              transform: `translate3d(${transform.tx + swipeX}px, ${transform.ty + dismissY}px, 0) scale(${transform.s * dismissScale})`,
              transition: animated ? "transform var(--motion-duration-base, 240ms) var(--motion-ease-out-expo, cubic-bezier(0.16, 1, 0.3, 1))" : "none",
              willChange: "transform",
            }}
          >
            <img
              ref={imgRef}
              src={loaded.url}
              alt={file.caption || file.filename}
              draggable={false}
              onLoad={(event) => handleImageLoad(event.currentTarget)}
              className={cn("block size-full object-contain select-none", pixelated && "lightbox-pixelated")}
            />
          </div>
        ) : (
          <div className="flex size-full items-center justify-center p-6">
            <div aria-hidden className="aspect-[16/10] w-full max-w-3xl rounded-[10px] bg-white/5 motion-safe:animate-pulse" />
          </div>
        )}

        {isDesk ? (
          <div className="pointer-events-auto absolute bottom-3 left-1/2 z-10 -translate-x-1/2" {...ownPress}>
            {zoomHud}
          </div>
        ) : null}
      </div>

      <div className="lightbox-chrome lightbox-chrome-bottom relative z-20 flex shrink-0 flex-col border-t">
        {file.caption ? (
          <button
            type="button"
            onClick={() => setCaptionExpanded((open) => !open)}
            className={cn("mx-auto min-h-0 max-w-[64ch] px-4 py-2 text-center text-reading text-pretty text-[var(--stage-fg)]", !captionExpanded && "max-md:line-clamp-2")}
          >
            {file.caption}
          </button>
        ) : null}
        {images.length > 1 ? (
          <div data-lightbox-strip="" className="lightbox-strip flex items-center justify-center gap-1.5 overflow-x-auto px-3 py-1.5 md:py-2">
            {images.map((item, idx) => (
              <FilmstripThumb key={item.id} file={item} workspace={workspace} current={idx === index} onSelect={() => stepTo(idx)} />
            ))}
          </div>
        ) : null}
        {isDesk ? null : (
          <div className="flex h-12 items-center justify-between px-3">
            {zoomHud}
            <div className="flex items-center gap-1">
              <button type="button" className={STAGE_ICON} disabled={url === null} aria-label={`Download ${file.filename}`} title="Download" onClick={() => url && saveFile(url, file.filename)}>
                <Download aria-hidden />
              </button>
              <button type="button" className={STAGE_ICON} disabled={url === null} aria-label={`Open ${file.filename}`} title="Open" onClick={() => url && window.open(url, "_blank")}>
                <ArrowUpRight aria-hidden />
              </button>
            </div>
          </div>
        )}
      </div>
    </Dialog.Content>
  );
}

// ─────────────────────────────────────────────────────────────── the tab

export function FilesTab(props: TabProps) {
  const { detail, workspace } = props;
  const { files, visible, counts, filter, setFilter, images, rest, openIndex, selected, open, onIndex, close, dialogProps, contentProps } =
    useFilesTab(props);
  if (files.length === 0) {
    // An unpromoted idea has no ticket number; its idea number is the CLI's reference.
    const cliRef = hasNoNumber(detail.issue)
      ? (planRecordOf(detail)?.idea.number ?? detail.issue.ideaNumber ?? null)
      : detail.issue.identifier;
    return (
      <div data-files="">
        <DetailEmptyState
          form="block"
          icon={<Paperclip />}
          title="No files yet"
          command={cliRef ? `staple file attach ${cliRef} shot.png --caption "After"` : undefined}
          data-empty-size="pane"
        >
          Screenshots, recordings and other evidence attached to this {recordNoun(detail)} appear here.
        </DetailEmptyState>
      </div>
    );
  }
  const media = visible.filter(inGrid);
  const others = rest.filter((file) => !inGrid(file));
  // One kind only: "All 3 · Images 3" says nothing the summary does not.
  const kinds = FILE_GROUPS.filter((group) => (counts.get(group.id) ?? 0) > 0);
  return (
    <div data-files="" className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        {kinds.length > 1 ? (
          <div role="group" aria-label="File kinds" className="flex min-w-0 flex-wrap items-center gap-1.5">
            <FilterChip
              data-file-filter="all"
              countProps={{ "data-file-count": "" }}
              label="All"
              count={files.length}
              pressed={filter === "all"}
              onClick={() => setFilter("all")}
            />
            {kinds.map((group) => (
              <FilterChip
                key={group.id}
                data-file-filter={group.id}
                countProps={{ "data-file-count": "" }}
                label={group.label}
                count={counts.get(group.id) ?? 0}
                pressed={filter === group.id}
                onClick={() => setFilter(group.id)}
              />
            ))}
          </div>
        ) : null}
        <span data-files-summary="" className="ml-auto shrink-0 text-label text-text-tertiary tabular-nums">
          {filesSummary(files)}
        </span>
      </div>

      {media.length > 0 ? (
        <div className="@container min-w-0">
          <ul data-file-images="" className="m-0 grid list-none grid-cols-2 gap-x-3 gap-y-4 p-0 @md:grid-cols-3">
            {media.map((file) =>
              fileGroupId(file.mediaType) === "images" ? (
                <ImageCell key={file.id} file={file} workspace={workspace} onOpen={open} />
              ) : (
                <VideoCell
                  key={file.id}
                  file={file}
                  workspace={workspace}
                  selected={file.id === selected?.id}
                  panelOpen={!!selected}
                  onOpen={open}
                />
              ),
            )}
          </ul>
        </div>
      ) : null}

      {others.length > 0 ? (
        <section className={media.length > 0 ? "mt-3" : undefined}>
          {media.length > 0 ? <SectionHeading count={others.length}>Other files</SectionHeading> : null}
          <DetailRows data-file-list="">
            {others.map((file) => (
              <FileRow
                key={file.id}
                file={file}
                workspace={workspace}
                selected={file.id === selected?.id}
                panelOpen={!!selected}
                onSelect={open}
              />
            ))}
          </DetailRows>
        </section>
      ) : null}

      <Dialog.Root {...dialogProps}>
        <Dialog.Portal>
          {selected ? (
            <FilePanel file={selected} workspace={workspace} onClose={close} contentProps={contentProps} />
          ) : openIndex >= 0 ? (
            <Lightbox images={images} index={openIndex} workspace={workspace} onIndex={onIndex} onClose={close} contentProps={contentProps} />
          ) : null}
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
