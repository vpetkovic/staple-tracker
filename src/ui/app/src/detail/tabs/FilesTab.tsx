/**
 * Files on a ticket: evidence and supporting material, not the ticket's writing.
 *
 * Container queries drive layout across phone sheets, desktop drawers, and full
 * pages. Images sit in a responsive 4:3 grid and open in a dark-stage zoomable
 * lightbox (pinch, double-tap, pan, wheel, swipe, filmstrip, compare hold).
 * Video, PDF, and text open in a side panel on desktop or a full-screen sheet
 * on phone. A file that only downloads is not a row you can open.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Ellipsis,
  File,
  FileText,
  Image as ImageIcon,
  Minus,
  Paperclip,
  Plus,
  Video,
  X,
} from "lucide-react";
import { DismissableLayerBranch } from "@radix-ui/react-dismissable-layer";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/plain/States";
import { fetchFile } from "@/lib/api";
import { Markdown } from "@/lib/markdown";
import { useIsDesk } from "@/lib/use-media";
import type { IssueAttachment } from "@/lib/types";
import { PersonChip, RelativeTime, cn } from "../parts";
import {
  acquireCachedFile,
  fileLoadError,
  peekCachedFile,
  releaseCachedFile,
  type LoadedFile,
} from "./file-cache";
import {
  FILE_PANEL_MIN,
  clampFilePanelWidth,
  filePanelDock,
  loadFilePanelWidth,
  saveFilePanelWidth,
  type FilePanelDock,
} from "./file-panel";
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
import { recordNoun } from "../plan-record";
import type { TabProps } from "./registry";
import "./tabs.css";

const personKind = (name: string) => (/[-_]/.test(name) ? "agent" : "human");

type Filter = "all" | FileGroupId;

function useNearViewport(ref: RefObject<Element | null>): boolean {
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (visible) return;
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref, visible]);
  return visible;
}

function useFileBytes(
  workspace: string,
  id: string,
  enabled = true,
): { loaded: LoadedFile | null; error: string | null } {
  const [loaded, setLoaded] = useState<LoadedFile | null>(() => (enabled ? peekCachedFile(workspace, id) : null));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setError(null);
    const { immediate, promise } = acquireCachedFile(workspace, id);
    if (immediate) {
      setLoaded(immediate);
    } else {
      setLoaded(null);
      promise
        .then((file) => {
          if (!cancelled) setLoaded(file);
        })
        .catch((err: unknown) => {
          if (!cancelled) setError(fileLoadError(err));
        });
    }
    return () => {
      cancelled = true;
      releaseCachedFile(workspace, id);
    };
  }, [workspace, id, enabled]);
  return { loaded, error };
}

function saveFile(url: string, filename: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
}

function useFileAction(workspace: string, file: IssueAttachment, readyUrl: string | null = null) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const run = useCallback(
    (mode: "download" | "open") => {
      if (pending) return;
      const cached = readyUrl ?? peekCachedFile(workspace, file.id)?.url ?? null;
      if (cached) {
        if (mode === "download") saveFile(cached, file.filename);
        else if (!window.open(cached, "_blank")) setError("The browser blocked opening this file.");
        return;
      }
      const popup = mode === "open" ? window.open("about:blank", "_blank") : null;
      if (mode === "open" && !popup) {
        setError("The browser blocked opening this file.");
        return;
      }
      setPending(true);
      setError(null);
      void fetchFile({ ws: workspace, id: file.id })
        .then((fetched) => {
          const type = fetched.contentType.split(";")[0]!.trim();
          const url = URL.createObjectURL(new Blob([fetched.bytes], { type }));
          window.setTimeout(() => URL.revokeObjectURL(url), mode === "open" ? 60_000 : 1_000);
          if (mode === "download") saveFile(url, file.filename);
          else if (popup) popup.location.href = url;
        })
        .catch((err: unknown) => {
          popup?.close();
          setError(fileLoadError(err));
        })
        .finally(() => setPending(false));
    },
    [file.filename, file.id, pending, readyUrl, workspace],
  );

  return { run, pending, error };
}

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
 * Download and Open beside an item on pointer/hover devices. Bytes are fetched
 * on press, not while the list is idle. Open creates the tab from the click
 * itself so popup blockers allow it.
 */
function FileShortcuts({
  workspace,
  file,
  readyUrl = null,
  className,
  buttonClassName,
}: {
  workspace: string;
  file: IssueAttachment;
  readyUrl?: string | null;
  className?: string;
  buttonClassName?: string;
}) {
  const { run, pending, error } = useFileAction(workspace, file, readyUrl);
  const act = (mode: "download" | "open") => (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    run(mode);
  };

  return (
    <span data-file-shortcuts="" className={cn("flex shrink-0 items-center", className)}>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className={cn("size-7 min-h-0 text-inherit", buttonClassName)}
        disabled={pending}
        title="Download"
        aria-label={`Download ${file.filename}`}
        onClick={act("download")}
      >
        <Download className="size-3.5" aria-hidden />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className={cn("size-7 min-h-0 text-inherit", buttonClassName)}
        disabled={pending}
        title="Open"
        aria-label={`Open ${file.filename}`}
        onClick={act("open")}
      >
        <ArrowUpRight className="size-3.5" aria-hidden />
      </Button>
      {error ? (
        <span role="alert" className="max-w-36 truncate text-caption text-destructive" title={error}>
          {error}
        </span>
      ) : null}
    </span>
  );
}

/**
 * Single `⋯` overflow menu used on touch devices so tiles and rows stay clean
 * while keeping Open in new tab and Download one tap away.
 */
function FileMoreMenu({
  workspace,
  file,
  readyUrl = null,
  className,
}: {
  workspace: string;
  file: IssueAttachment;
  readyUrl?: string | null;
  className?: string;
}) {
  const { run, pending, error } = useFileAction(workspace, file, readyUrl);
  return (
    <span className={cn("shrink-0 items-center", className)}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            data-file-more=""
            className="files-hit size-7 min-h-0 text-text-secondary hover:text-foreground"
            disabled={pending}
            aria-label={`More actions for ${file.filename}`}
            title="More actions"
            onClick={(event) => event.stopPropagation()}
          >
            <Ellipsis className="size-4" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="z-[80] min-w-44">
          <DropdownMenuItem onSelect={() => run("open")}>
            <ArrowUpRight aria-hidden />
            Open in new tab
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => run("download")}>
            <Download aria-hidden />
            Download
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {error ? (
        <span role="alert" className="sr-only">
          {error}
        </span>
      ) : null}
    </span>
  );
}

function FileMeta({ file, suffix }: { file: IssueAttachment; suffix?: string }) {
  return (
    <span className="flex min-w-0 items-center gap-x-1.5 overflow-hidden whitespace-nowrap text-caption text-text-secondary">
      <span className="shrink-0 tabular-nums">{formatFileSize(file.size)}</span>
      {file.author ? (
        <>
          <span aria-hidden className="shrink-0">·</span>
          <span className="shrink-0">
            <PersonChip name={file.author} kind={personKind(file.author)} />
          </span>
        </>
      ) : null}
      <span aria-hidden className="shrink-0">·</span>
      <span className="shrink-0">
        <RelativeTime iso={file.createdAt} />
      </span>
      {suffix ? (
        <>
          <span aria-hidden className="shrink-0">·</span>
          <span className="truncate">{suffix}</span>
        </>
      ) : null}
    </span>
  );
}

function EvidenceBadge({ file, onImage = false }: { file: IssueAttachment; onImage?: boolean }) {
  const label = evidenceLabel(file);
  if (!label) return null;
  const style = onImage
    ? label === "after"
      ? "bg-foreground text-background"
      : "border border-border bg-background/85 text-foreground backdrop-blur-sm"
    : label === "after"
      ? "bg-foreground text-background"
      : "bg-surface-sunken text-text-secondary";
  return (
    <span
      data-evidence-label={label}
      className={cn(
        "inline-flex h-5 shrink-0 items-center rounded-md px-1.5 text-caption font-medium leading-none",
        style,
      )}
    >
      {label === "before" ? "Before" : "After"}
    </span>
  );
}

function Missing({ message }: { message: string }) {
  return (
    <p data-file-missing="" className="text-reading text-text-secondary">
      {message}
    </p>
  );
}

function rowKind(id: FileGroupId): "video" | "pdf" | "text" | "other" {
  if (id === "videos") return "video";
  if (id === "pdfs") return "pdf";
  if (id === "text") return "text";
  return "other";
}

function kindLabel(kind: ReturnType<typeof rowKind>): string {
  if (kind === "video") return "Video";
  if (kind === "pdf") return "PDF";
  if (kind === "text") return "Text";
  return "File";
}

function RowIcon({ kind }: { kind: ReturnType<typeof rowKind> }) {
  const Icon = kind === "video" ? Video : kind === "other" ? File : FileText;
  return (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-sunken text-text-tertiary">
      <Icon aria-hidden className="size-4" />
    </span>
  );
}

function ImageThumb({
  file,
  workspace,
  onOpen,
}: {
  file: IssueAttachment;
  workspace: string;
  onOpen: (id: string) => void;
}) {
  const itemRef = useRef<HTMLLIElement | null>(null);
  const near = useNearViewport(itemRef);
  const { loaded, error } = useFileBytes(workspace, file.id, near);
  const [imgReady, setImgReady] = useState(false);

  useEffect(() => {
    if (!loaded) setImgReady(false);
  }, [loaded]);

  return (
    <li
      ref={itemRef}
      className="files-tile flex min-w-0 flex-col gap-1.5"
      data-file={file.id}
      data-file-kind="image"
    >
      <div className="relative">
        <button
          type="button"
          aria-label={file.filename}
          title={file.caption || file.filename}
          onClick={() => loaded && onOpen(file.id)}
          disabled={!loaded}
          className="focus-ring relative block aspect-[4/3] w-full overflow-hidden rounded-lg border border-border bg-surface-sunken"
        >
          {loaded ? (
            <img
              src={loaded.url}
              alt=""
              data-loaded={imgReady ? "true" : "false"}
              onLoad={() => setImgReady(true)}
              className="files-thumb-img absolute inset-0 size-full object-cover object-top"
            />
          ) : null}
          {!loaded || !imgReady ? (
            <ImageIcon
              aria-hidden
              className="absolute top-1/2 left-1/2 size-5 -translate-x-1/2 -translate-y-1/2 text-text-tertiary"
            />
          ) : null}
          <span className="pointer-events-none absolute top-1.5 left-1.5">
            <EvidenceBadge file={file} onImage />
          </span>
        </button>
        <div className="files-tile-actions absolute top-1.5 right-1.5 rounded-md border border-border bg-background/85 text-foreground backdrop-blur-sm">
          <FileShortcuts workspace={workspace} file={file} readyUrl={loaded?.url ?? null} />
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 items-center justify-between gap-1">
          <Filename text={file.filename} className="text-label font-medium text-foreground" />
          <FileMoreMenu
            workspace={workspace}
            file={file}
            readyUrl={loaded?.url ?? null}
            className="files-touch-more"
          />
        </div>
        {file.caption ? (
          <p className="truncate text-caption text-text-secondary" title={file.caption}>
            {file.caption}
          </p>
        ) : (
          <span className="flex min-w-0 items-center gap-1.5 truncate text-caption text-text-secondary">
            <span className="shrink-0 tabular-nums">{formatFileSize(file.size)}</span>
            <span aria-hidden className="shrink-0">·</span>
            <span className="truncate">
              <RelativeTime iso={file.createdAt} />
            </span>
          </span>
        )}
      </div>

      {error ? <Missing message={error} /> : null}
    </li>
  );
}

function FileIdentity({
  file,
  kind,
}: {
  file: IssueAttachment;
  kind: ReturnType<typeof rowKind>;
}) {
  return (
    <>
      <RowIcon kind={kind} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <Filename text={file.filename} className="text-body text-foreground" />
          <EvidenceBadge file={file} />
        </span>
        <FileMeta file={file} suffix={kind === "other" ? "Downloads only" : undefined} />
      </span>
    </>
  );
}

function FileRow({
  file,
  workspace,
  selected,
  onSelect,
}: {
  file: IssueAttachment;
  workspace: string;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const kind = rowKind(fileGroupId(file.mediaType));
  const opens = kind !== "other";
  const rowClass =
    "flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-2 text-left min-h-[44px] max-md:min-h-[56px]";
  return (
    <li className="files-row-item flex min-w-0 items-center gap-1" data-file={file.id}>
      {opens ? (
        <button
          type="button"
          data-file-row=""
          data-file-kind={kind}
          aria-pressed={selected}
          data-selected={selected ? "" : undefined}
          onClick={() => onSelect(file.id)}
          className={cn(
            "focus-ring",
            rowClass,
            selected ? "bg-surface-sunken" : "hover:bg-surface-sunken/70",
          )}
        >
          <FileIdentity file={file} kind={kind} />
        </button>
      ) : (
        <div data-file-row="" data-file-kind={kind} className={rowClass}>
          <FileIdentity file={file} kind={kind} />
        </div>
      )}
      <FileShortcuts workspace={workspace} file={file} className="files-row-shortcuts" />
      <FileMoreMenu workspace={workspace} file={file} className="files-touch-more" />
    </li>
  );
}

function CopyButton({
  text,
  iconOnly = false,
}: {
  text: string | null;
  iconOnly?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      size={iconOnly ? "icon-sm" : "sm"}
      variant="ghost"
      className={cn("files-hit", iconOnly ? "size-8" : "h-8")}
      disabled={text === null}
      aria-live="polite"
      aria-label={copied ? "Copied" : "Copy"}
      title={copied ? "Copied" : "Copy"}
      onClick={() => {
        if (text === null) return;
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}
      {iconOnly ? null : <span className="file-panel-action-label">{copied ? "Copied" : "Copy"}</span>}
    </Button>
  );
}

function readDock(): FilePanelDock {
  if (typeof window === "undefined") return filePanelDock(0, 0);
  const task = document.querySelector("[data-detail-overlay]");
  const left = task ? task.getBoundingClientRect().left : window.innerWidth;
  return filePanelDock(left, window.innerWidth);
}

function useTaskDock(): FilePanelDock {
  const [dock, setDock] = useState(readDock);
  useEffect(() => {
    const read = () => setDock(readDock());
    read();
    window.addEventListener("resize", read);
    const task = document.querySelector("[data-detail-overlay]");
    const observer = task ? new ResizeObserver(read) : null;
    if (task && observer) observer.observe(task);
    return () => {
      window.removeEventListener("resize", read);
      observer?.disconnect();
    };
  }, []);
  return dock;
}

function storage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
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
      className="absolute top-0 bottom-0 -left-1.5 z-10 w-3 cursor-col-resize touch-none"
    >
      <span aria-hidden className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-text-tertiary/40" />
      <span
        aria-hidden
        className="absolute top-1/2 left-1/2 h-8 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-text-tertiary"
      />
    </div>
  );
}

function FilePanel({
  file,
  workspace,
  onClose,
}: {
  file: IssueAttachment;
  workspace: string;
  onClose: () => void;
}) {
  const dock = useTaskDock();
  const [width, setWidth] = useState(() => loadFilePanelWidth(storage()));
  const [wrapLines, setWrapLines] = useState(true);
  const shown = dock.sheet ? dock.available : clampFilePanelWidth(width, dock.available);
  const { loaded, error } = useFileBytes(workspace, file.id);
  const kind = rowKind(fileGroupId(file.mediaType));
  const markdown = isMarkdownFile(file.filename);
  const text = loaded?.text ?? null;
  const isPhoneVideo = dock.sheet && kind === "video";

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector("[data-file-lightbox]")) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const setWidthTo = (next: number, done: boolean) => {
    setWidth(next);
    if (done) saveFilePanelWidth(storage(), next);
  };

  return createPortal(
    <DismissableLayerBranch
      role="dialog"
      aria-label={file.filename}
      data-file-panel=""
      data-file-panel-width={shown}
      data-sheet={dock.sheet ? "true" : undefined}
      className={cn(
        "file-panel fixed z-[60] flex flex-col shadow-xl outline-none",
        isPhoneVideo ? "bg-surface-stage text-[var(--stage-fg)]" : "bg-card text-foreground",
        dock.sheet ? "inset-0" : "top-0 bottom-0 border-l border-border",
      )}
      style={dock.sheet ? { pointerEvents: "auto" } : { pointerEvents: "auto", right: dock.right, width: shown }}
    >
      {dock.sheet ? null : <ResizeHandle width={shown} available={dock.available} onWidth={setWidthTo} />}

      {dock.sheet ? (
        <div
          className={cn(
            "flex min-h-[52px] min-w-0 items-center gap-1 border-b px-1",
            isPhoneVideo
              ? "border-[var(--stage-hairline)] bg-[var(--stage-chrome)]"
              : "border-border bg-card",
          )}
        >
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className={cn(
              "files-hit size-8 shrink-0",
              isPhoneVideo && "text-[var(--stage-fg)] hover:bg-white/10 hover:text-[var(--stage-fg)]",
            )}
            onClick={onClose}
            aria-label="Close file"
            title="Back"
          >
            <ArrowLeft className="size-4" aria-hidden />
          </Button>
          <div className="min-w-0 flex-1 px-1">
            <Filename
              text={file.filename}
              className={cn("text-body font-medium", isPhoneVideo ? "text-[var(--stage-fg)]" : "text-foreground")}
            />
            <div
              className={cn(
                "flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-caption",
                isPhoneVideo ? "text-[var(--stage-fg-muted)]" : "text-text-secondary",
              )}
            >
              <span className="shrink-0">{kindLabel(kind)}</span>
              <span aria-hidden className="shrink-0">·</span>
              <span className="shrink-0 tabular-nums">{formatFileSize(file.size)}</span>
              {file.author ? (
                <>
                  <span aria-hidden className="shrink-0">·</span>
                  <span className="truncate">{file.author}</span>
                </>
              ) : null}
              <span aria-hidden className="shrink-0">·</span>
              <span className="shrink-0">
                <RelativeTime iso={file.createdAt} />
              </span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {kind === "text" ? <CopyButton text={text} iconOnly /> : null}
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              className={cn(
                "files-hit size-8",
                isPhoneVideo && "text-[var(--stage-fg)] hover:bg-white/10 hover:text-[var(--stage-fg)]",
              )}
              disabled={!loaded}
              aria-label={`Download ${file.filename}`}
              title="Download"
              onClick={() => loaded && saveFile(loaded.url, file.filename)}
            >
              <Download className="size-4" aria-hidden />
            </Button>
            {kind === "text" ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="files-hit size-8"
                    aria-label="More file options"
                    title="More"
                  >
                    <Ellipsis className="size-4" aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="z-[80] min-w-44">
                  <DropdownMenuItem
                    disabled={!loaded}
                    onSelect={() => loaded && window.open(loaded.url, "_blank")}
                  >
                    <ArrowUpRight aria-hidden />
                    Open in new tab
                  </DropdownMenuItem>
                  {!markdown ? (
                    <DropdownMenuItem
                      data-file-wrap-toggle=""
                      onSelect={() => setWrapLines((current) => !current)}
                    >
                      <span className="flex flex-1 items-center justify-between gap-2">
                        <span>Wrap lines</span>
                        {wrapLines ? <Check className="size-4" aria-hidden /> : null}
                      </span>
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className={cn(
                  "files-hit size-8",
                  isPhoneVideo && "text-[var(--stage-fg)] hover:bg-white/10 hover:text-[var(--stage-fg)]",
                )}
                disabled={!loaded}
                aria-label={`Open ${file.filename}`}
                title="Open"
                onClick={() => loaded && window.open(loaded.url, "_blank")}
              >
                <ArrowUpRight className="size-4" aria-hidden />
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 items-start gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1">
            <Filename text={file.filename} className="text-body font-medium text-foreground" />
            {file.caption ? <p className="truncate text-caption text-text-secondary">{file.caption}</p> : null}
            <FileMeta file={file} />
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {kind === "text" ? <CopyButton text={text} /> : null}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="files-hit h-8"
              disabled={!loaded}
              aria-label={`Download ${file.filename}`}
              title="Download"
              onClick={() => loaded && saveFile(loaded.url, file.filename)}
            >
              <Download className="size-4" aria-hidden />
              <span className="file-panel-action-label">Download</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="files-hit h-8"
              disabled={!loaded}
              aria-label={`Open ${file.filename}`}
              title="Open"
              onClick={() => loaded && window.open(loaded.url, "_blank")}
            >
              <ArrowUpRight className="size-4" aria-hidden />
              <span className="file-panel-action-label">Open</span>
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              className="files-hit size-8"
              onClick={onClose}
              aria-label="Close file"
              title="Close"
            >
              <X className="size-4" aria-hidden />
            </Button>
          </div>
        </div>
      )}

      <div
        data-file-viewer=""
        data-file-kind={kind}
        className={cn(
          "flex min-h-0 flex-1 flex-col overflow-auto",
          kind === "video" && isPhoneVideo
            ? "items-center justify-center bg-surface-stage p-0"
            : kind === "text" && !markdown
              ? "bg-surface-sunken p-0"
              : kind === "video"
                ? "bg-surface-sunken p-0"
                : dock.sheet && kind === "pdf"
                  ? "items-center justify-center p-6"
                  : "p-4",
        )}
      >
        {dock.sheet && file.caption && kind !== "video" && kind !== "pdf" ? (
          <p className="border-b border-border bg-card px-4 py-2.5 text-reading text-text-secondary">
            {file.caption}
          </p>
        ) : null}

        {error ? (
          <div className="p-4">
            <Missing message={error} />
          </div>
        ) : kind === "video" ? (
          <div className="flex min-h-0 w-full flex-1 flex-col items-center justify-center">
            <video
              controls
              playsInline
              preload="metadata"
              src={loaded?.url}
              className="max-h-full w-full object-contain"
            >
              {file.filename}
            </video>
            {dock.sheet && file.caption ? (
              <p className="px-4 py-2 text-center text-caption text-[var(--stage-fg-muted)]">{file.caption}</p>
            ) : null}
          </div>
        ) : kind === "pdf" && dock.sheet ? (
          <div
            data-pdf-interstitial=""
            className="flex w-full max-w-80 flex-col items-center gap-3 text-center"
          >
            <span className="flex size-12 items-center justify-center rounded-xl border border-border bg-surface-sunken text-text-secondary">
              <FileText className="size-6" aria-hidden />
            </span>
            <div className="flex min-w-0 max-w-full flex-col gap-0.5">
              <Filename text={file.filename} className="justify-center text-title font-medium text-foreground" />
              <p className="text-label text-text-secondary tabular-nums">
                PDF · {formatFileSize(file.size)}
              </p>
              {file.caption ? <p className="text-caption text-text-secondary">{file.caption}</p> : null}
            </div>
            <Button
              type="button"
              size="lg"
              variant="default"
              className="mt-1 h-11 w-full max-w-80"
              disabled={!loaded}
              onClick={() => loaded && window.open(loaded.url, "_blank")}
            >
              Open PDF
              <ArrowUpRight className="size-4" aria-hidden />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="files-hit h-9"
              disabled={!loaded}
              onClick={() => loaded && saveFile(loaded.url, file.filename)}
            >
              <Download className="size-4" aria-hidden />
              Download
            </Button>
            <p className="text-label text-text-tertiary">PDFs open in your phone&apos;s viewer.</p>
          </div>
        ) : kind === "pdf" ? (
          <iframe
            title={file.filename}
            src={loaded?.url}
            className="min-h-96 w-full flex-1 rounded-lg border border-border bg-surface-raised"
          />
        ) : kind === "text" && text !== null && markdown ? (
          <div className="tab-prose text-reading">
            <Markdown text={text} />
          </div>
        ) : kind === "text" ? (
          <pre
            className={cn(
              "min-h-full w-full flex-1 bg-surface-sunken p-4 font-mono text-[12px] leading-[18px] text-foreground",
              wrapLines ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre overflow-x-auto",
            )}
          >
            {text ?? ""}
          </pre>
        ) : (
          <p className="p-4 text-reading text-text-secondary">
            This file downloads. It is not shown in the page.
          </p>
        )}
      </div>
    </DismissableLayerBranch>,
    document.querySelector("[data-detail-overlay]") ?? document.body,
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
  const btnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (current) {
      btnRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    }
  }, [current]);

  return (
    <button
      ref={btnRef}
      type="button"
      aria-label={file.filename}
      aria-current={current ? "true" : undefined}
      onClick={onSelect}
      className={cn(
        "focus-ring relative size-9 shrink-0 snap-center overflow-hidden rounded-md bg-white/10 transition-opacity duration-150 md:size-12",
        current ? "opacity-100 ring-2 ring-[var(--stage-fg)]" : "opacity-60 hover:opacity-85",
      )}
    >
      {loaded ? (
        <img src={loaded.url} alt="" className="size-full object-cover object-top" />
      ) : (
        <ImageIcon className="mx-auto size-4 text-[var(--stage-fg-muted)]" aria-hidden />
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

function LightboxNeighbor({ workspace, file }: { workspace: string; file: IssueAttachment | null }) {
  const { loaded } = useFileBytes(workspace, file?.id ?? "", Boolean(file));
  if (!file || !loaded) return null;
  return (
    <img
      src={loaded.url}
      alt=""
      aria-hidden
      draggable={false}
      className="pointer-events-none max-h-full max-w-full object-contain"
    />
  );
}

interface PointerPos {
  x: number;
  y: number;
}

function Lightbox({
  images,
  index,
  workspace,
  onIndex,
  onClose,
}: {
  images: IssueAttachment[];
  index: number;
  workspace: string;
  onIndex: (index: number) => void;
  onClose: () => void;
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
  const isZoomed = transform.s > 1.02;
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
    setTransform((cur) => (cur.s <= 1.02 ? fitTransform(stageDims) : clampTransform(cur, stageDims)));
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

  // Reset per-slide transient state when the file changes.
  useEffect(() => {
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
    if (held && held.s > 1.02 && canHoldCompare(prevNat, { width: nextW, height: nextH })) {
      setAnimated(false);
      setTransform(clampTransform(held, dims));
      setCompareHeld(true);
    } else {
      setAnimated(false);
      setTransform(fitTransform(dims));
      setCompareHeld(false);
      if (isPhoneViewport()) setChromeShown(true);
    }
  }, []);

  // When the shared blob URL is already decoded in memory, read natural dimensions on frame 0.
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      handleImageLoad(img);
    }
  }, [loaded?.url, handleImageLoad]);

  const applyAnimated = useCallback((next: LightboxTransform) => {
    setAnimated(true);
    setTransform(next);
    if (isPhoneViewport()) {
      setChromeShown(next.s <= 1.02);
    }
  }, []);

  const zoomStep = useCallback(
    (factor: number) => {
      const dims = dimsRef.current;
      const cur = transformRef.current;
      const next = zoomAroundPoint(cur, cur.s * factor, dims.stageW / 2, dims.stageH / 2, dims);
      applyAnimated(next);
    },
    [applyAnimated],
  );

  const resetFit = useCallback(() => {
    applyAnimated(fitTransform(dimsRef.current));
  }, [applyAnimated]);

  // Keyboard shortcuts: +, -, 0, 1, ArrowLeft, ArrowRight, two-stage Escape.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (transformRef.current.s > 1.02) {
          resetFit();
        } else {
          onClose();
        }
        return;
      }
      if (event.key === "ArrowLeft" && index > 0) {
        event.preventDefault();
        stepTo(index - 1);
      } else if (event.key === "ArrowRight" && index < images.length - 1) {
        event.preventDefault();
        stepTo(index + 1);
      } else if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        zoomStep(KEYBOARD_STEP_FACTOR);
      } else if (event.key === "-" || event.key === "_") {
        event.preventDefault();
        zoomStep(1 / KEYBOARD_STEP_FACTOR);
      } else if (event.key === "0") {
        event.preventDefault();
        resetFit();
      } else if (event.key === "1") {
        event.preventDefault();
        applyAnimated(zoomToActual(transformRef.current, dimsRef.current));
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [applyAnimated, images.length, index, onClose, resetFit, stepTo, zoomStep]);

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
      if (cur.s > 1.02 && !event.ctrlKey && (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))) {
        const dx = event.shiftKey && event.deltaX === 0 ? -event.deltaY : -event.deltaX;
        const dy = event.shiftKey ? 0 : -event.deltaY;
        setAnimated(false);
        setTransform(clampTransform({ s: cur.s, tx: cur.tx + dx, ty: cur.ty + dy }, dims));
        return;
      }

      const nextScale = cur.s * wheelZoomFactor(event.deltaY, event.ctrlKey);
      const next = zoomAroundPoint(cur, nextScale, fx, fy, dims);
      setAnimated(false);
      setTransform(next);
      if (isPhoneViewport()) {
        if (next.s > 1.02) setChromeShown(false);
        else setChromeShown(true);
      }
    };
    const onGestureStart = (event: Event) => {
      event.preventDefault();
    };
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
      const next = toggleDoubleTapZoom(transformRef.current, fx, fy, dimsRef.current);
      applyAnimated(next);
    },
    [applyAnimated],
  );

  const onStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if ((event.target as HTMLElement | null)?.closest("button")) return;
    const stage = stageRef.current;
    if (!stage) return;
    if (stage.setPointerCapture) {
      try {
        stage.setPointerCapture(event.pointerId);
      } catch {
        /* synthetic tests may omit active pointer capture */
      }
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
      g.mode = transformRef.current.s > 1.02 ? "pan" : "idle";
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
      if (transformRef.current.s > 1.02) setDragging(true);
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
      const factor = dist / g.pinchDist;
      const scaled = zoomAroundPoint(
        g.startTransform,
        g.startTransform.s * factor,
        g.pinchMid.x,
        g.pinchMid.y,
        dimsRef.current,
        { rubber: true },
      );
      const translated = clampTransform(
        {
          s: scaled.s,
          tx: scaled.tx + (mid.x - g.pinchMid.x),
          ty: scaled.ty + (mid.y - g.pinchMid.y),
        },
        dimsRef.current,
        { rubber: true },
      );
      setTransform(translated);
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
        clampTransform(
          { s: g.startTransform.s, tx: g.startTransform.tx + dx, ty: g.startTransform.ty + dy },
          dimsRef.current,
          { rubber: true },
        ),
      );
      return;
    }

    if (g.mode === "idle" && Math.hypot(dx, dy) > 10) {
      if (Math.abs(dx) >= Math.abs(dy)) {
        g.mode = "swipe-x";
      } else if (dy > 0) {
        g.mode = "dismiss-y";
      }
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
        const snapped = clampTransform(transformRef.current, dimsRef.current);
        applyAnimated(snapped);
      }
      return;
    }

    if (g.mode === "pan") {
      g.mode = "idle";
      const cur = transformRef.current;
      const speed = Math.hypot(g.vx, g.vy);
      const reducedMotion =
        typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      const projected =
        !reducedMotion && speed > 0.15
          ? { s: cur.s, tx: cur.tx + g.vx * 160, ty: cur.ty + g.vy * 160 }
          : cur;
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
      } else if (!g.startedOnImage && transformRef.current.s <= 1.02) {
        // Desktop click on empty stage closes the lightbox.
        onClose();
      }
    }
  };

  const label = evidenceLabel(file);
  const dismissScale = dismissY > 0 ? Math.max(0.88, 1 - dismissY / 1400) : 1;
  const stageOpacity = dismissY > 0 ? Math.max(0.25, 1 - dismissY / 420) : 1;

  const zoomHud = (
    <div
      data-lightbox-hud=""
      className="lightbox-hud inline-flex h-9 items-center rounded-full px-1 text-[var(--stage-fg)]"
    >
      <button
        type="button"
        className="focus-ring inline-flex size-8 min-h-0 items-center justify-center rounded-full hover:bg-white/10 disabled:opacity-35"
        disabled={!isZoomed}
        aria-label="Zoom out"
        title="Zoom out (-)"
        onClick={() => zoomStep(1 / KEYBOARD_STEP_FACTOR)}
      >
        <Minus className="size-4" aria-hidden />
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
        className="focus-ring inline-flex size-8 min-h-0 items-center justify-center rounded-full hover:bg-white/10 disabled:opacity-35"
        disabled={transform.s >= fitBox.maxScale - 0.02}
        aria-label="Zoom in"
        title="Zoom in (+)"
        onClick={() => zoomStep(KEYBOARD_STEP_FACTOR)}
      >
        <Plus className="size-4" aria-hidden />
      </button>
    </div>
  );

  return createPortal(
    <DismissableLayerBranch
      role="dialog"
      aria-modal="true"
      aria-label={file.filename}
      data-file-lightbox=""
      data-chrome={chromeShown ? "shown" : "hidden"}
      data-image-ready={naturalSize.width > 0 ? "true" : undefined}
      data-lightbox-zoom={String(truePct)}
      data-lightbox-scale={transform.s.toFixed(2)}
      data-compare-held={compareHeld ? "true" : undefined}
      className="lightbox-root fixed inset-0 z-[70] flex flex-col overflow-hidden"
      style={{
        pointerEvents: "auto",
        backgroundColor: dismissY > 0 ? `rgb(11 11 12 / ${stageOpacity})` : undefined,
      }}
    >
      {/* Top chrome bar */}
      <div className="lightbox-chrome lightbox-chrome-top relative z-20 flex shrink-0 items-center gap-2 border-b py-2 md:px-5">
        <span className="shrink-0 text-label tabular-nums text-[var(--stage-fg-muted)] md:hidden">
          {index + 1} / {images.length}
        </span>

        <div className="min-w-0 flex-1">
          <Filename text={file.filename} className="text-body font-medium text-[var(--stage-fg)]" />
          <div className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-caption text-[var(--stage-fg-muted)]">
            {label ? (
              <>
                <span className="shrink-0">{label === "before" ? "Before" : "After"}</span>
                <span aria-hidden className="shrink-0">·</span>
              </>
            ) : null}
            <span className="shrink-0 tabular-nums">{formatFileSize(file.size)}</span>
            {file.author ? (
              <>
                <span aria-hidden className="shrink-0">·</span>
                <span className="truncate">{file.author}</span>
              </>
            ) : null}
            <span aria-hidden className="hidden shrink-0 md:inline">·</span>
            <span className="hidden shrink-0 tabular-nums md:inline">
              {index + 1} / {images.length}
            </span>
          </div>
        </div>

        {isDesk ? (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 text-[var(--stage-fg)] hover:bg-white/10 hover:text-[var(--stage-fg)]"
              disabled={!loaded}
              aria-label={`Download ${file.filename}`}
              onClick={() => loaded && saveFile(loaded.url, file.filename)}
            >
              <Download className="size-4" aria-hidden />
              Download
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 text-[var(--stage-fg)] hover:bg-white/10 hover:text-[var(--stage-fg)]"
              disabled={!loaded}
              aria-label={`Open ${file.filename}`}
              onClick={() => loaded && window.open(loaded.url, "_blank")}
            >
              <ArrowUpRight className="size-4" aria-hidden />
              Open
            </Button>
          </div>
        ) : null}

        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="files-hit size-8 shrink-0 text-[var(--stage-fg)] hover:bg-white/10 hover:text-[var(--stage-fg)]"
          onClick={onClose}
          aria-label="Close"
          title="Close (Esc)"
        >
          <X className="size-4" aria-hidden />
        </Button>
      </div>

      {/* Interactive zoomable stage */}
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
        className={cn(
          "lightbox-stage relative min-h-0 flex-1 overflow-hidden",
          isZoomed ? (dragging ? "cursor-grabbing" : "cursor-grab") : "cursor-zoom-in",
        )}
      >
        {/* Previous / Next: visible round stage arrows on desktop, sr-only focusable on phone */}
        <button
          type="button"
          disabled={index === 0}
          aria-label="Previous"
          title="Previous (←)"
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            stepTo(index - 1);
          }}
          className={cn(
            "focus-ring z-10 inline-flex size-10 items-center justify-center rounded-full border border-[var(--stage-hairline)] bg-[var(--stage-chrome)] text-[var(--stage-fg)] backdrop-blur-md hover:bg-white/15 disabled:opacity-30",
            "max-md:sr-only max-md:focus:not-sr-only max-md:focus:fixed max-md:focus:top-1/2 max-md:focus:left-3 max-md:focus:-translate-y-1/2",
            "md:absolute md:top-1/2 md:left-4 md:-translate-y-1/2",
          )}
        >
          <ChevronLeft className="size-5" aria-hidden />
        </button>

        <button
          type="button"
          disabled={index >= images.length - 1}
          aria-label="Next"
          title="Next (→)"
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            stepTo(index + 1);
          }}
          className={cn(
            "focus-ring z-10 inline-flex size-10 items-center justify-center rounded-full border border-[var(--stage-hairline)] bg-[var(--stage-chrome)] text-[var(--stage-fg)] backdrop-blur-md hover:bg-white/15 disabled:opacity-30",
            "max-md:sr-only max-md:focus:not-sr-only max-md:focus:fixed max-md:focus:top-1/2 max-md:focus:right-3 max-md:focus:-translate-y-1/2",
            "md:absolute md:top-1/2 md:right-4 md:-translate-y-1/2",
          )}
        >
          <ChevronRight className="size-5" aria-hidden />
        </button>

        {/* Neighbor peek panels during horizontal swipe at fit */}
        {swipeX > 0 && prevFile ? (
          <div
            className="pointer-events-none absolute inset-0 flex items-center justify-center p-2"
            style={{ transform: `translate3d(${swipeX - stageDims.stageW - 16}px, 0, 0)` }}
          >
            <LightboxNeighbor workspace={workspace} file={prevFile} />
          </div>
        ) : null}
        {swipeX < 0 && nextFile ? (
          <div
            className="pointer-events-none absolute inset-0 flex items-center justify-center p-2"
            style={{ transform: `translate3d(${swipeX + stageDims.stageW + 16}px, 0, 0)` }}
          >
            <LightboxNeighbor workspace={workspace} file={nextFile} />
          </div>
        ) : null}

        {/* Active image layer */}
        {error ? (
          <div className="flex size-full items-center justify-center p-6">
            <Missing message={error} />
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
              transition: animated
                ? "transform var(--motion-duration-base, 240ms) var(--motion-ease-out-expo, cubic-bezier(0.16, 1, 0.3, 1))"
                : "none",
              willChange: "transform",
            }}
          >
            <img
              ref={imgRef}
              src={loaded.url}
              alt={file.caption || file.filename}
              draggable={false}
              onLoad={(event) => handleImageLoad(event.currentTarget)}
              className={cn(
                "block size-full select-none object-contain",
                pixelated && "lightbox-pixelated",
              )}
            />
          </div>
        ) : null}

        {/* Desktop floating zoom HUD 12px above bottom bar */}
        {isDesk ? (
          <div
            className="pointer-events-auto absolute bottom-3 left-1/2 z-10 -translate-x-1/2"
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            {zoomHud}
          </div>
        ) : null}
      </div>

      {/* Bottom chrome: caption, filmstrip, and phone action row */}
      <div className="lightbox-chrome lightbox-chrome-bottom relative z-20 flex shrink-0 flex-col border-t">
        {file.caption ? (
          <button
            type="button"
            onClick={() => setCaptionExpanded((open) => !open)}
            className={cn(
              "mx-auto max-w-[64ch] min-h-0 px-4 py-2 text-center text-reading text-[var(--stage-fg)]",
              !captionExpanded && "max-md:line-clamp-2",
            )}
          >
            {file.caption}
          </button>
        ) : null}

        {images.length > 1 ? (
          <div
            data-lightbox-strip=""
            className="lightbox-strip flex items-center justify-center gap-1.5 overflow-x-auto px-3 py-1.5 md:py-2"
          >
            {images.map((item, idx) => (
              <FilmstripThumb
                key={item.id}
                file={item}
                workspace={workspace}
                current={idx === index}
                onSelect={() => stepTo(idx)}
              />
            ))}
          </div>
        ) : null}

        {/* Phone bottom action bar: zoom HUD + Download / Open icons */}
        {!isDesk ? (
          <div className="flex h-12 items-center justify-between px-3">
            {zoomHud}
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="files-hit size-8 text-[var(--stage-fg)] hover:bg-white/10 hover:text-[var(--stage-fg)]"
                disabled={!loaded}
                aria-label={`Download ${file.filename}`}
                title="Download"
                onClick={() => loaded && saveFile(loaded.url, file.filename)}
              >
                <Download className="size-4" aria-hidden />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="files-hit size-8 text-[var(--stage-fg)] hover:bg-white/10 hover:text-[var(--stage-fg)]"
                disabled={!loaded}
                aria-label={`Open ${file.filename}`}
                title="Open"
                onClick={() => loaded && window.open(loaded.url, "_blank")}
              >
                <ArrowUpRight className="size-4" aria-hidden />
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </DismissableLayerBranch>,
    document.body,
  );
}

function FilterBar({
  files,
  counts,
  filter,
  onFilter,
}: {
  files: readonly IssueAttachment[];
  counts: Map<FileGroupId, number>;
  filter: Filter;
  onFilter: (next: Filter) => void;
}) {
  const presentGroups = FILE_GROUPS.filter((group) => (counts.get(group.id) ?? 0) > 0);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const [fade, setFade] = useState({ start: false, end: false });

  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const update = () => {
      const start = el.scrollLeft > 4;
      const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
      setFade((cur) => (cur.start === start && cur.end === end ? cur : { start, end }));
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [presentGroups.length]);

  // Hide when only one file kind exists ("All 3 / Images 3" says nothing).
  if (presentGroups.length <= 1) return null;

  return (
    <div
      ref={stripRef}
      role="group"
      aria-label="File kinds"
      data-fade-start={fade.start ? "" : undefined}
      data-fade-end={fade.end ? "" : undefined}
      className="files-filters"
    >
      <FilterChip
        id="all"
        label="All"
        count={files.length}
        pressed={filter === "all"}
        onClick={() => onFilter("all")}
      />
      {presentGroups.map((group) => (
        <FilterChip
          key={group.id}
          id={group.id}
          label={group.label}
          count={counts.get(group.id) ?? 0}
          pressed={filter === group.id}
          onClick={() => onFilter(group.id)}
        />
      ))}
    </div>
  );
}

export function FilesTab({ detail, workspace }: TabProps) {
  const files = detail.attachments ?? [];
  const [openId, setOpenId] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const imagesAll = files.filter((file) => fileGroupId(file.mediaType) === "images");
  const openIndex = imagesAll.findIndex((file) => file.id === openId);
  const selected =
    files.find((file) => {
      if (file.id !== selectedId) return false;
      const group = fileGroupId(file.mediaType);
      return group !== "images" && group !== "other";
    }) ?? null;

  if (files.length === 0) {
    return (
      <div data-files="" className="files-root">
        <EmptyState size="pane" icon={Paperclip} title={`No files on this ${recordNoun(detail)}`} />
      </div>
    );
  }

  const counts = new Map<FileGroupId, number>();
  for (const file of files) {
    const id = fileGroupId(file.mediaType);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  const visible =
    filter === "all" ? files : files.filter((file) => fileGroupId(file.mediaType) === filter);
  const images = visible.filter((file) => fileGroupId(file.mediaType) === "images");
  const rest = visible.filter((file) => fileGroupId(file.mediaType) !== "images");

  return (
    <div data-files="" className="files-root flex min-w-0 flex-col gap-4">
      <FilterBar files={files} counts={counts} filter={filter} onFilter={setFilter} />

      {images.length > 0 ? (
        <ul data-file-images="" className="files-gallery min-w-0">
          {images.map((file) => (
            <ImageThumb key={file.id} file={file} workspace={workspace} onOpen={setOpenId} />
          ))}
        </ul>
      ) : null}

      {rest.length > 0 ? (
        <ul
          data-file-list=""
          className={cn("flex min-w-0 flex-col", images.length > 0 && "mt-1")}
        >
          {rest.map((file) => (
            <FileRow
              key={file.id}
              file={file}
              workspace={workspace}
              selected={file.id === selected?.id}
              onSelect={(id) => setSelectedId((current) => (current === id ? null : id))}
            />
          ))}
        </ul>
      ) : null}

      {selected ? (
        <FilePanel
          key={selected.id}
          file={selected}
          workspace={workspace}
          onClose={() => setSelectedId(null)}
        />
      ) : null}

      {openIndex >= 0 ? (
        <Lightbox
          images={imagesAll}
          index={openIndex}
          workspace={workspace}
          onIndex={(next) => setOpenId(imagesAll[next]?.id ?? null)}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </div>
  );
}

function FilterChip({
  id,
  label,
  count,
  pressed,
  onClick,
}: {
  id: string;
  label: string;
  count: number;
  pressed: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-file-filter={id}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "files-hit files-chip text-body focus-ring inline-flex items-center gap-1.5 rounded-full border px-3 transition-colors duration-150",
        pressed
          ? "border-foreground/20 bg-surface-sunken text-foreground"
          : "border-border text-text-secondary hover:text-foreground",
      )}
    >
      {label}
      <span data-file-count="" className="text-caption tabular-nums text-text-tertiary">
        {count}
      </span>
    </button>
  );
}
