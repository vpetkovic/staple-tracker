/**
 * Files on a ticket: evidence and supporting material, not the ticket's writing (STA-810 §5).
 *
 * A filter row names the kinds that are actually here, with the total at the right. Pictures
 * and recordings share one grid of 16:10 frames: three across on a desk, two on a phone. Each
 * frame is reserved before its bytes arrive, so lazy loading moves nothing. Before and After
 * sit on the picture, the caption reads in two lines beneath it, then the file name and size.
 * A picture opens in a lightbox; a recording, PDF or note opens in its own side panel beside
 * the ticket. Files with no picture are rows under Other files. Download and Open appear on
 * hover and focus at a desk, and are always there for a finger; they fetch on the press.
 *
 * State (filter, which viewer is open, focus return, Prev/Next keys, the focus trap's props)
 * lives in ./use-files-tab.ts and bytes in ./file-bytes.ts. This file is markup.
 */
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Dialog } from "radix-ui";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  File as FileIcon,
  FileCode,
  FileText,
  Paperclip,
  Play,
  Video,
  X,
} from "lucide-react";
import { Markdown } from "@/lib/markdown";
import type { IssueAttachment } from "@/lib/types";
import { DetailEmptyState, DetailRows, RelativeTime, SectionHeading, cn } from "../parts";
import { hasNoNumber, planRecordOf, recordNoun } from "../plan-record";
import { FilterChip, REACH } from "./ActivityTab";
import { FILE_PANEL_MIN, clampFilePanelWidth } from "./file-panel";
import { fileError, retainFile, useFileBytes } from "./file-bytes";
import { FILE_GROUPS, evidenceLabel, fileGroupId, formatFileSize, isMarkdownFile, type FileGroupId } from "./files";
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

/**
 * Download and Open for one file. The bytes are fetched on the press, not while the list is on
 * screen. Open keeps the new tab from the click itself, then points it at the file, so the
 * browser does not treat it as a popup.
 */
function useFileShortcuts(workspace: string, file: IssueAttachment, readyUrl: string | null) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const act = (mode: "download" | "open") => (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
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
  return { error, pending, download: act("download"), open: act("open") };
}

type Shortcuts = ReturnType<typeof useFileShortcuts>;

/**
 * The two shortcuts. `float` draws them as small raised squares on a picture, shown on hover
 * and focus at a desk and always under a finger; `row` draws them as quiet icons at a row's end.
 */
function ShortcutButtons({ file, shortcuts, float = false }: { file: IssueAttachment; shortcuts: Shortcuts; float?: boolean }) {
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

function rowKind(id: FileGroupId): "video" | "pdf" | "text" | "other" {
  if (id === "videos") return "video";
  if (id === "pdfs") return "pdf";
  if (id === "text") return "text";
  return "other";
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
function FileMeta({ file }: { file: IssueAttachment }) {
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
          <span className="min-w-0 truncate text-body text-foreground" title={file.filename}>
            {file.filename}
          </span>
          <EvidenceBadge file={file} />
        </span>
        <FileMeta file={file} />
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
        <ShortcutButtons file={file} shortcuts={shortcuts} />
      </span>
    </li>
  );
}

// ─────────────────────────────────────────────────────────────── viewers

const BAR_BUTTON = cn(
  "focus-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-body text-text-secondary hover:bg-surface-hover hover:text-foreground disabled:opacity-50 [&>svg]:size-4",
  REACH,
);
const BAR_ICON = cn(
  "focus-ring inline-flex size-8 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-foreground disabled:opacity-40 [&>svg]:size-4",
  REACH,
);

function FileActions({ filename, url }: { filename: string; url: string | null }) {
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <button type="button" className={BAR_BUTTON} disabled={url === null} aria-label={`Download ${filename}`} onClick={() => url && saveFile(url, filename)}>
        <Download aria-hidden />
        <span className="max-sm:sr-only">Download</span>
      </button>
      <button type="button" className={BAR_BUTTON} disabled={url === null} aria-label={`Open ${filename}`} onClick={() => url && window.open(url, "_blank")}>
        <ArrowUpRight aria-hidden />
        <span className="max-sm:sr-only">Open</span>
      </button>
    </div>
  );
}

function Missing({ message }: { message: string }) {
  return (
    <p data-file-missing="" role="alert" className="m-0 text-reading text-text-secondary">
      {message}
    </p>
  );
}

function CopyButton({ text }: { text: string | null }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={BAR_BUTTON}
      disabled={text === null}
      aria-live="polite"
      onClick={() => {
        if (text === null) return;
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      <Copy aria-hidden />
      {copied ? "Copied" : "Copy"}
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
  return (
    <Dialog.Content
      {...contentProps}
      data-file-panel=""
      data-file-panel-width={shown}
      className={cn(
        "fixed z-[60] flex flex-col bg-card text-foreground shadow-xl outline-none",
        dock.sheet ? "inset-0" : "top-0 bottom-0 border-l border-border",
      )}
      style={dock.sheet ? { pointerEvents: "auto" } : { pointerEvents: "auto", right: dock.right, width: shown }}
    >
      {dock.sheet ? null : <ResizeHandle width={shown} available={dock.available} onWidth={setWidthTo} />}
      <div className="flex min-w-0 items-start gap-2 border-b border-border px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <Dialog.Title className="m-0 min-w-0 truncate text-body font-semibold text-foreground" title={file.filename}>
              {file.filename}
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
      <div data-file-viewer="" data-file-kind={kind} className="flex min-h-0 flex-1 flex-col overflow-auto p-4">
        {error ? (
          <Missing message={error} />
        ) : !loaded ? (
          <div aria-hidden className="aspect-[16/10] w-full rounded-[10px] bg-surface-sunken motion-safe:animate-pulse" />
        ) : kind === "video" ? (
          <video controls preload="metadata" src={loaded.url} className="max-h-full w-full rounded-[10px] border border-border bg-surface-sunken">
            {file.filename}
          </video>
        ) : kind === "pdf" ? (
          <iframe title={file.filename} src={loaded.url} className="min-h-96 w-full flex-1 rounded-[10px] border border-border bg-surface-raised" />
        ) : kind === "text" && text !== null && markdown ? (
          <div className="tab-prose text-reading">
            <Markdown text={text} />
          </div>
        ) : kind === "text" ? (
          <pre className="m-0 max-h-full overflow-auto rounded-[10px] border border-border bg-surface-sunken p-3 font-mono text-label text-foreground max-md:whitespace-pre-wrap max-md:[overflow-wrap:anywhere]">
            {text ?? ""}
          </pre>
        ) : (
          <p className="m-0 text-reading text-text-secondary">This file downloads. It is not shown in the page.</p>
        )}
      </div>
    </Dialog.Content>
  );
}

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
  const { loaded, error } = useFileBytes(workspace, file.id);
  const step = "focus-ring inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-card text-text-secondary shadow-xs hover:text-foreground disabled:opacity-30 [&>svg]:size-4";
  return (
    <Dialog.Content
      {...contentProps}
      data-file-lightbox=""
      className="fixed inset-0 z-[70] flex flex-col bg-background/95 outline-none"
      style={{ pointerEvents: "auto" }}
    >
      <div className="flex min-w-0 items-center gap-2 border-b border-border px-4 py-2.5 md:px-6">
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <EvidenceBadge file={file} />
          <Dialog.Title className="m-0 min-w-0 truncate text-body font-semibold text-foreground">{file.filename}</Dialog.Title>
        </span>
        <span className="shrink-0 text-label text-text-tertiary tabular-nums">
          {index + 1} of {images.length}
        </span>
        <FileActions filename={file.filename} url={loaded?.url ?? null} />
        <button type="button" className={BAR_ICON} onClick={onClose} aria-label="Close">
          <X aria-hidden />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center gap-3 px-3 py-4 md:px-6">
        <button type="button" className={cn(step, REACH)} disabled={index === 0} onClick={() => onIndex(index - 1)} aria-label="Previous" title="Previous (←)">
          <ChevronLeft aria-hidden />
        </button>
        <figure className="m-0 flex min-h-0 min-w-0 flex-1 flex-col items-center gap-3">
          {error ? (
            <Missing message={error} />
          ) : loaded ? (
            <img src={loaded.url} alt={file.caption || file.filename} className="max-h-[75vh] max-w-full rounded-[10px] border border-border object-contain" />
          ) : (
            <div aria-hidden className="aspect-[16/10] w-full max-w-3xl rounded-[10px] bg-surface-sunken motion-safe:animate-pulse" />
          )}
          {file.caption ? <figcaption className="max-w-[60ch] text-center text-reading text-pretty text-text-secondary">{file.caption}</figcaption> : null}
        </figure>
        <button type="button" className={cn(step, REACH)} disabled={index >= images.length - 1} onClick={() => onIndex(index + 1)} aria-label="Next" title="Next (→)">
          <ChevronRight aria-hidden />
        </button>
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
  return (
    <div data-files="" className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <div role="group" aria-label="File kinds" className="flex min-w-0 flex-wrap items-center gap-1.5">
          <FilterChip
            data-file-filter="all"
            countProps={{ "data-file-count": "" }}
            label="All"
            count={files.length}
            pressed={filter === "all"}
            onClick={() => setFilter("all")}
          />
          {FILE_GROUPS.flatMap((group) => {
            const count = counts.get(group.id) ?? 0;
            if (count === 0) return [];
            return [
              <FilterChip
                key={group.id}
                data-file-filter={group.id}
                countProps={{ "data-file-count": "" }}
                label={group.label}
                count={count}
                pressed={filter === group.id}
                onClick={() => setFilter(group.id)}
              />,
            ];
          })}
        </div>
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
