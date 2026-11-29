/**
 * The settings envelope of the workspace Settings is EDITING — which need not be the one the
 * page is showing.
 *
 * lib/settings.ts holds ONE module snapshot: the page's vocabulary, which every status icon
 * and filter reads without a hook. Settings can now edit any workspace from anywhere, and
 * publishing another workspace's statuses into that snapshot would repaint the page's rows
 * with a vocabulary that is not theirs. So this hook fetches the target into LOCAL state and
 * never publishes; after a write the dialog bumps the session's version, and the page's own
 * `useWorkspaceSettings` refetches and publishes its own answer if the write touched it.
 *
 * `""` means no workspace has been chosen (All workspaces, nothing remembered): nothing is
 * fetched and `settings` is null, and the section asks which workspace instead.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AuthError, getSettings } from "@/lib/api";
import type { WorkspaceSettingsEnvelope } from "@/lib/settings";
import { NOTHING_HELD, settleRead, settleWrite, targetView, type HeldTarget } from "./target-settings";

export interface TargetSettings {
  settings: WorkspaceSettingsEnvelope | null;
  /** The latest read failed. With `settings` null nothing could be loaded; otherwise see `stale`. */
  error: Error | undefined;
  /** `settings` is the last good envelope and the latest read of it failed (target-settings.ts). */
  stale: boolean;
  /** Replace the held envelope with a write's answer for `target`, so the form shows it in the same frame. */
  replace: (target: string, next: WorkspaceSettingsEnvelope) => void;
  /** Read again now: the Retry of an error. */
  reload: () => void;
}

export function useTargetSettings(target: string, version: number): TargetSettings {
  const [held, setHeld] = useState<HeldTarget>(NOTHING_HELD);
  const [nonce, setNonce] = useState(0);
  /** `held`, for the read's start: which write it was issued after (target-settings.ts, rule 3). */
  const latest = useRef(held);
  latest.current = held;

  useEffect(() => {
    if (target === "") return;
    let alive = true;
    const read = { target, writes: latest.current.target === target ? latest.current.writes : 0 };
    getSettings({ ws: target })
      .then((next) => {
        if (alive) setHeld((current) => settleRead(current, read, { settings: next as WorkspaceSettingsEnvelope }));
      })
      .catch((caught: unknown) => {
        // An AuthError is re-broadcast by lib/api and swaps in the token screen.
        if (!alive || caught instanceof AuthError) return;
        const error = caught instanceof Error ? caught : new Error(String(caught));
        setHeld((current) => settleRead(current, read, { error }));
      });
    return () => {
      alive = false;
    };
  }, [target, version, nonce]);

  const replace = useCallback(
    (written: string, next: WorkspaceSettingsEnvelope) => setHeld((current) => settleWrite(current, written, next)),
    [],
  );
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return { ...targetView(held, target), replace, reload };
}
