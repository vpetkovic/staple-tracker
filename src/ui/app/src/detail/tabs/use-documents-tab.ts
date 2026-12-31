import { useEffect, useMemo, useState } from "react";
import { action, ApiError, getDocument, getRevisions } from "@/lib/api";
import { useResource } from "@/lib/useStaple";
import { diffBodies } from "../diff";
import { personActor } from "../parts/person";
import { contentLocked } from "../plan-record";
import { useTicketViewState } from "../view-state";
import { takePendingDocumentKey } from "./open-tab";
import type { TabProps } from "./registry";
import { restoreWrite } from "./writes";

/**
 * Which document opens first.
 *
 * `listDocuments` orders by key, so an issue with `notes` and `plan` would open on
 * `notes` — which is exactly backwards for this tab, whose whole premise is that the
 * plan document is the ticket. Prefer `plan`, then anything that reads like one, then
 * fall back to the first key.
 */
const PREFERRED_KEYS = ["plan", "design", "spec"];

function defaultKey(keys: readonly string[]): string | undefined {
  for (const preferred of PREFERRED_KEYS) {
    if (keys.includes(preferred)) return preferred;
  }
  return keys[0];
}

export function shownDocumentKey(keys: readonly string[], selected?: string): string | undefined {
  return selected && keys.includes(selected) ? selected : defaultKey(keys);
}

export function useDocumentsTab({ detail, workspace }: TabProps) {
  const [{ documents }, update] = useTicketViewState(workspace, detail.issue.id);
  // An explicit arrival from Overview takes precedence over the last visit.
  const [arrival, setArrival] = useState(() => takePendingDocumentKey(detail.issue.identifier));
  const selected = arrival ?? documents.selectedKey;
  const page = detail.pages?.find(p => `page:${p.pageId}` === selected)
    ?? (!detail.documents.length ? detail.pages?.[0] : undefined);
  const key = page ? `page:${page.pageId}` : shownDocumentKey(detail.documents.map(doc => doc.key), selected);
  const mode = arrival ? "read" : documents.mode ?? "read";
  useEffect(() => {
    if (arrival || documents.selectedKey !== key) {
      update({ documents: { selectedKey: key, mode } });
      setArrival(null);
    }
  }, [arrival, documents.selectedKey, key, mode, update]);

  const selectKey = (selectedKey: string) => update({ documents: { selectedKey } });
  const setMode = (mode: "read" | "history") => update({ documents: { mode } });
  return { key, page, mode, selectKey, setMode };
}

/** Mounted per document so a deleted key cannot carry its revision, diff or armed restore into another. */
export function useDocument({ detail, workspace, onAuthError, refresh }: TabProps, key: string, setMode: (mode: "read" | "history") => void) {
  const ref = detail.issue.identifier;
  const locked = contentLocked(detail);
  /** null = "whatever is current". A number pins the view to one revision. */
  const [reading, setReading] = useState<number | null>(null);
  const [range, setRange] = useState<{ from: number; to: number } | null>(null);
  /** The revision whose restore button is armed — restore is deliberately two-click. */
  const [arming, setArming] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState("");

  const meta = detail.documents.find((doc) => doc.key === key);
  const currentRevision = meta?.currentRevision ?? 0;

  // currentRevision is in the dep list so a restore (which does not touch the issue's
  // updated_at) still invalidates every fetch on this tab.
  const revisions = useResource(
    () => getRevisions({ ws: workspace, ref, key }),
    [workspace, ref, key, currentRevision],
    onAuthError,
  );
  const shown = reading ?? currentRevision;
  const body = useResource(
    () => getDocument({ ws: workspace, ref, key, revision: shown || undefined }),
    [workspace, ref, key, shown, currentRevision],
    onAuthError,
  );
  const from = useResource(
    () => range ? getDocument({ ws: workspace, ref, key, revision: range.from }) : Promise.resolve(undefined),
    [workspace, ref, key, range?.from, currentRevision],
    onAuthError,
  );
  const to = useResource(
    () => range ? getDocument({ ws: workspace, ref, key, revision: range.to }) : Promise.resolve(undefined),
    [workspace, ref, key, range?.to, currentRevision],
    onAuthError,
  );

  const diff = useMemo(
    () => (from.data && to.data ? diffBodies(from.data.body, to.data.body) : undefined),
    [from.data, to.data],
  );

  const openDiff = (to_: number) => {
    setRange({ from: Math.max(1, to_ - 1), to: to_ });
    setMode("history");
  };

  /** After a write on this document: the latest revision, everything read again. */
  const reread = () => {
    setReading(null);
    refresh();
    revisions.reload();
    body.reload();
  };

  const restore = async (revision: number) => {
    if (arming !== revision) {
      setArming(revision);
      return;
    }
    setBusy(true);
    setWriteError("");
    try {
      const write = restoreWrite(workspace, detail.issue.id, key, revision, currentRevision, personActor());
      await action(write.target, write.payload);
      setArming(null);
      reread();
    } catch (caught) {
      // AuthError never lands here — the api client hands those to the shell.
      setWriteError(
        caught instanceof ApiError
          ? caught.retryable
            ? `${caught.message} (someone wrote to this document first — reload and try again)`
            : caught.message
          : String(caught),
      );
      setArming(null);
    } finally {
      setBusy(false);
    }
  };

  const readRevision = (revision: number) => {
    setReading(revision === currentRevision ? null : revision);
    setMode("read");
  };
  return {
    ref, locked, reading, setReading, range, setRange, arming, busy, writeError, meta, currentRevision,
    revisions, body, from, to, diff, openDiff, restore, reread, readRevision, defaultFrom: Math.max(1, currentRevision - 1),
  };
}
