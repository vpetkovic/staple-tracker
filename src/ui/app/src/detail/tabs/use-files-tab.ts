import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTicketViewState } from "../view-state";
import {
  clampFilePanelWidth,
  filePanelDock,
  loadFilePanelWidth,
  saveFilePanelWidth,
  type FilePanelDock,
} from "./file-panel";
import { FILE_GROUPS, fileGroupId, type FileGroupId } from "./files";
import type { TabProps } from "./registry";

type Filter = "all" | FileGroupId;

export function useFilesTab({ detail, workspace, holdScroll }: TabProps) {
  const files = detail.attachments ?? [];
  const [view, update] = useTicketViewState(workspace, detail.issue.id);
  const counts = new Map<FileGroupId, number>();
  for (const file of files) {
    const id = fileGroupId(file.mediaType);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  // A file may have disappeared since this ticket was last open.
  const filter = FILE_GROUPS.find(group => group.id === view.files.filter && counts.has(group.id))?.id ?? "all";
  const setFilter = (next: Filter) => {
    if (next === filter) return;
    holdScroll?.();
    update({ files: { filter: next } });
  };
  const visible = filter === "all" ? files : files.filter(file => fileGroupId(file.mediaType) === filter);
  const images = visible.filter(file => fileGroupId(file.mediaType) === "images");
  const rest = visible.filter(file => fileGroupId(file.mediaType) !== "images");

  // Only one viewer can be open. Keep the original trigger through arrow-key navigation.
  const [openId, setOpenId] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const open = (id: string, button: HTMLButtonElement) => {
    trigger.current = button;
    setOpenId(current => current === id ? null : id);
  };
  const close = () => setOpenId(null);
  const openIndex = images.findIndex(file => file.id === openId);
  const selected = rest.find(file => file.id === openId && fileGroupId(file.mediaType) !== "other");
  const openFile = images[openIndex] ?? selected;
  const onIndex = (index: number) => {
    const next = images[index];
    if (next) setOpenId(next.id);
  };

  const dialogProps = {
    open: !!openFile,
    onOpenChange: (next: boolean) => { if (!next) close(); },
  };
  const contentProps = {
    "aria-describedby": undefined,
    "aria-modal": true,
    onCloseAutoFocus(event: Event) {
      if (trigger.current?.isConnected) {
        event.preventDefault();
        trigger.current.focus({ preventScroll: true });
      }
    },
    onPointerDownOutside(event: Event) {
      // On desktop the list beside the viewer remains a pointer shortcut for changing files.
      if (selected && event.target instanceof Element && event.target.closest("button[data-file-row]")) {
        event.preventDefault();
      }
    },
    onEscapeKeyDown(event: globalThis.KeyboardEvent) {
      // Radix delivers Escape to the top layer. Keep it out of the record-page shortcuts.
      event.stopPropagation();
    },
    onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
      if (openIndex < 0 || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
      event.preventDefault();
      event.stopPropagation();
      onIndex(openIndex + (event.key === "ArrowLeft" ? -1 : 1));
    },
  } as const;
  return {
    files, visible, counts, filter, setFilter, images, rest, selected,
    openFile, openIndex, open, close, onIndex, dialogProps, contentProps,
  };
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

export function useFilePanelLayout() {
  const dock = useTaskDock();
  const [width, setWidth] = useState(() => loadFilePanelWidth(storage()));
  const shown = dock.sheet ? dock.available : clampFilePanelWidth(width, dock.available);
  const setWidthTo = (next: number, done: boolean) => {
    setWidth(next);
    if (done) saveFilePanelWidth(storage(), next);
  };
  return { dock, shown, setWidthTo };
}
