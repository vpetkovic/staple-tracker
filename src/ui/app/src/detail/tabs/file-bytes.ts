import { useEffect, useState, type RefObject } from "react";
import { fetchFile } from "@/lib/api";

interface LoadedFile {
  url: string;
  text: string | null;
}

async function loadFile(workspace: string, id: string): Promise<LoadedFile> {
  const file = await fetchFile({ ws: workspace, id });
  const type = file.contentType.split(";")[0]!.trim();
  const text = type.startsWith("text/") ? new TextDecoder().decode(file.bytes) : null;
  return { url: URL.createObjectURL(new Blob([file.bytes], { type })), text };
}

interface Entry {
  ready: Promise<LoadedFile>;
  refs: number;
  url?: string;
}

/** One slot per distinct fetch, one retain per consumer. Map iteration is oldest use first. */
export function createFileCache(
  load: typeof loadFile,
  { capacity = 64, concurrency = 4, revoke = (url: string) => URL.revokeObjectURL(url) } = {},
) {
  const entries = new Map<string, Entry>();
  const queue: Array<() => void> = [];
  let active = 0;
  let loaded = 0;

  // Active views can temporarily exceed capacity. Trim again on every release.
  function trim() {
    if (loaded <= capacity) return;
    for (const [key, entry] of entries) {
      if (entry.refs || !entry.url) continue;
      entries.delete(key);
      revoke(entry.url);
      if (--loaded <= capacity) break;
    }
  }

  function pump() {
    while (active < concurrency && queue.length) queue.shift()!();
  }

  function enqueue(key: string, workspace: string, id: string): Entry {
    const entry: Entry = {
      refs: 0,
      ready: new Promise<LoadedFile>((resolve, reject) => {
        queue.push(() => {
          if (!entry.refs) {
            entries.delete(key);
            reject(new Error("File no longer requested"));
            return;
          }
          active++;
          load(workspace, id).then(file => {
            entry.url = file.url;
            loaded++;
            trim();
            resolve(file);
          }, error => {
            entries.delete(key);
            reject(error);
          }).finally(() => {
            active--;
            pump();
          });
        });
      }),
    };
    return entry;
  }

  return function retain(workspace: string, id: string) {
    const key = `${workspace}:${id}`;
    const entry = entries.get(key) ?? enqueue(key, workspace, id);
    entries.delete(key);
    entries.set(key, entry);
    entry.refs++;
    pump();
    let released = false;
    return {
      ready: entry.ready,
      release() {
        if (released) return;
        released = true;
        entry.refs--;
        trim();
      },
    };
  };
}

export const retainFile = createFileCache(loadFile);

export function whenVisible(element: Element | null, start: () => void) {
  if (!element || typeof IntersectionObserver !== "function") {
    start();
    return;
  }
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    start();
  }, { rootMargin: "200px" });
  observer.observe(element);
  return () => observer.disconnect();
}

export function fileError(error: unknown): string {
  return error instanceof Error ? error.message : "This file could not be loaded.";
}

interface FileState {
  key: string;
  loaded: LoadedFile | null;
  error: string | null;
}

export function useFileBytes(
  workspace: string,
  id: string,
  { lazy = false, ref }: { lazy?: boolean; ref?: RefObject<Element | null> } = {},
) {
  const key = `${workspace}:${id}`;
  const [state, setState] = useState<FileState | null>(null);
  useEffect(() => {
    let cancelled = false;
    let held: ReturnType<typeof retainFile> | undefined;
    setState(null);
    const stop = whenVisible(lazy ? ref?.current ?? null : null, () => {
      if (cancelled || held) return;
      held = retainFile(workspace, id);
      held.ready.then(loaded => {
        if (!cancelled) setState({ key, loaded, error: null });
      }, error => {
        if (!cancelled) setState({ key, loaded: null, error: fileError(error) });
      });
    });
    return () => {
      cancelled = true;
      stop?.();
      held?.release();
    };
  }, [workspace, id, key, lazy, ref]);
  return state?.key === key ? state : { loaded: null, error: null };
}
