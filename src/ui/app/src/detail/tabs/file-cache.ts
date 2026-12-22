/**
 * Ref-counted blob-URL cache shared across gallery tiles, the lightbox, its
 * filmstrip, and the file panel.
 *
 * Opening an image that was already decoded for a tile renders on the first
 * frame with no blank flash, and stepping through the lightbox reuses the same
 * bytes. Entries stay warm for a short grace window after the last consumer
 * releases so closing and reopening a file does not refetch immediately.
 */
import { ApiError, fetchFile } from "@/lib/api";

export interface LoadedFile {
  url: string;
  text: string | null;
  contentType: string;
}

interface CacheEntry {
  key: string;
  refs: number;
  loaded: LoadedFile | null;
  error: string | null;
  promise: Promise<LoadedFile> | null;
  revokeTimer: ReturnType<typeof setTimeout> | null;
}

const REVOKE_GRACE_MS = 15_000;
const entries = new Map<string, CacheEntry>();

function cacheKey(workspace: string, id: string): string {
  return JSON.stringify([workspace, id]);
}

export function fileLoadError(err: unknown): string {
  return err instanceof ApiError || err instanceof Error ? err.message : "This file could not be loaded.";
}

export function peekCachedFile(workspace: string, id: string): LoadedFile | null {
  return entries.get(cacheKey(workspace, id))?.loaded ?? null;
}

export function acquireCachedFile(
  workspace: string,
  id: string,
  fetcher: typeof fetchFile = fetchFile,
): { immediate: LoadedFile | null; promise: Promise<LoadedFile> } {
  const key = cacheKey(workspace, id);
  let entry = entries.get(key);
  if (!entry) {
    entry = { key, refs: 0, loaded: null, error: null, promise: null, revokeTimer: null };
    entries.set(key, entry);
  }
  if (entry.revokeTimer !== null) {
    clearTimeout(entry.revokeTimer);
    entry.revokeTimer = null;
  }
  entry.refs += 1;

  if (entry.loaded) {
    return { immediate: entry.loaded, promise: Promise.resolve(entry.loaded) };
  }
  let promise = entry.promise;
  if (!promise) {
    const current = entry;
    current.error = null;
    promise = fetcher({ ws: workspace, id })
      .then((file) => {
        const type = file.contentType.split(";")[0]!.trim();
        const url = URL.createObjectURL(new Blob([file.bytes], { type }));
        const text = type.startsWith("text/") ? new TextDecoder().decode(file.bytes) : null;
        const loaded: LoadedFile = { url, text, contentType: type };
        // If everyone released and the cache was cleared while fetching, revoke now.
        if (entries.get(key) !== current) {
          URL.revokeObjectURL(url);
          return loaded;
        }
        current.loaded = loaded;
        if (current.refs <= 0) scheduleRevoke(current);
        return loaded;
      })
      .catch((err: unknown) => {
        current.promise = null;
        current.error = fileLoadError(err);
        if (current.refs <= 0 && entries.get(key) === current) entries.delete(key);
        throw err;
      });
    current.promise = promise;
  }
  return { immediate: null, promise };
}

function scheduleRevoke(entry: CacheEntry): void {
  if (entry.revokeTimer !== null) clearTimeout(entry.revokeTimer);
  entry.revokeTimer = setTimeout(() => {
    if (entry.refs > 0) return;
    if (entry.loaded) URL.revokeObjectURL(entry.loaded.url);
    if (entries.get(entry.key) === entry) entries.delete(entry.key);
  }, REVOKE_GRACE_MS);
}

export function releaseCachedFile(workspace: string, id: string): void {
  const key = cacheKey(workspace, id);
  const entry = entries.get(key);
  if (!entry) return;
  entry.refs = Math.max(0, entry.refs - 1);
  if (entry.refs === 0) {
    if (entry.loaded) scheduleRevoke(entry);
    else if (!entry.promise) entries.delete(key);
  }
}

export function clearFileCache(): void {
  for (const entry of entries.values()) {
    if (entry.revokeTimer !== null) clearTimeout(entry.revokeTimer);
    if (entry.loaded) URL.revokeObjectURL(entry.loaded.url);
  }
  entries.clear();
}
