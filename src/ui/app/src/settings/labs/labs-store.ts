/**
 * THE LABS REPORT ON THIS PAGE. One read per place it is asked for (`ws:<slug>`, `all`), shared
 * by whatever shows it (the section, the nav's count), refetched when the page's change
 * fingerprint moves (`session.version`), so a flag flipped from the CLI, another tab or a sync
 * reaches an open Labs page within one poll.
 *
 * A write's answer is put here at once. A read that was asked for before that answer came back
 * is older than it and is dropped, so the switch a person just pressed never flickers back to
 * what a slow refetch saw; the write's own refresh asks again. So is a read that comes back
 * after a newer one. A write also marks every other place's report stale: it may hold the
 * value that was just changed, and a page that switches to it waits for a fresh read.
 */
import { useEffect, useSyncExternalStore } from "react";
import { getLabs } from "@/lib/api";
import type { LabsReport } from "@/lib/types";

export interface LabsQuery {
  ws?: string;
  all?: boolean;
}

export function queryKey(query: LabsQuery): string {
  return query.all ? "all" : `ws:${query.ws ?? ""}`;
}

interface Entry {
  report: LabsReport | null;
  error: Error | null;
  /** The `session.version` last asked for. */
  version: number;
  /** Ticks on every read asked for and every write put. */
  seq: number;
  /** The seq of the last write put: a read asked for before it is stale. */
  writtenAt: number;
  /** The seq of the read or write the report came from: an older answer never replaces it. */
  appliedAt: number;
  /** A write elsewhere may have changed what this report says; cleared by the next read. */
  stale: boolean;
}

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();

function entry(key: string): Entry {
  let found = entries.get(key);
  if (!found) {
    found = { report: null, error: null, version: -1, seq: 0, writtenAt: -1, appliedAt: -1, stale: false };
    entries.set(key, found);
  }
  return found;
}

function publish(key: string, next: Partial<Entry>): void {
  entries.set(key, { ...entry(key), ...next });
  for (const listener of listeners) listener();
}

/** Read again for `version`, unless that version was already asked for. */
export function loadLabs(query: LabsQuery, version: number, force = false): void {
  const key = queryKey(query);
  const current = entry(key);
  // A stale report is read again even for a version already asked for.
  if (!force && current.version === version && !current.stale) return;
  const seq = current.seq + 1;
  publish(key, { version, seq });
  getLabs(query).then(
    (report) => {
      const now = entry(key);
      if (now.writtenAt > seq || now.appliedAt > seq) return;
      publish(key, { report, error: null, appliedAt: seq, stale: false });
    },
    (error: unknown) => {
      const now = entry(key);
      if (now.writtenAt > seq || now.appliedAt > seq) return;
      publish(key, { error: error instanceof Error ? error : new Error(String(error)) });
    },
  );
}

/** A write's answer, as the report now stands. Reads asked for before it are dropped. */
export function putLabs(query: LabsQuery, report: LabsReport): void {
  const key = queryKey(query);
  for (const [other, found] of entries) if (other !== key && found.report) entries.set(other, { ...found, stale: true });
  const seq = entry(key).seq + 1;
  publish(key, { report, error: null, seq, writtenAt: seq, appliedAt: seq, stale: false });
}

/** The report for one place: null until it has been read. */
export function labsSnapshot(query: LabsQuery): { report: LabsReport | null; error: Error | null } {
  // The latest the page holds, stale or not: what a write's answer is folded into.
  const found = entries.get(queryKey(query));
  return { report: found?.report ?? null, error: found?.error ?? null };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For tests and screenshots: what the store holds for a place. */
export function setLabsReport(query: LabsQuery, report: LabsReport | null): void {
  publish(queryKey(query), { report, error: null });
}

/**
 * The report for one place, read now and again on every `version`. `query` null: nothing is read
 * (the nav before Settings knows which workspace it points at). `fresh`: a report a write
 * elsewhere made stale is not shown (the section waits for the read rather than drawing a switch
 * in a position it no longer has); a count can show the stale one until the read lands.
 */
export function useLabsReport(query: LabsQuery | null, version: number, fresh = false): { report: LabsReport | null; error: Error | null } {
  const key = query ? queryKey(query) : null;
  useEffect(() => {
    if (query) loadLabs(query, version);
    // `key` carries the query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, version]);
  const snapshot = () => (key === null ? null : entries.get(key) ?? null);
  const found = useSyncExternalStore(subscribe, snapshot, snapshot);
  return { report: found && !(fresh && found.stale) ? found.report : null, error: found?.error ?? null };
}
