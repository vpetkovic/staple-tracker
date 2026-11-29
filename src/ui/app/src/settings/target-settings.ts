/**
 * WHAT `useTargetSettings` HOLDS, as pure functions, so the suite can pin them without a DOM.
 *
 * The hook refetches the edited workspace's envelope on every fingerprint tick (the 1.5s
 * poll), so a fetch failing is an ordinary event in an open sheet, not only at first load.
 * Three rules follow, each a defect the sheet used to have:
 *
 *   1. A failed REFETCH keeps the envelope it had. The section stays on screen with whatever
 *      the person was typing, and says it could not refresh; replacing the editor with an
 *      error unmounted the form and dropped its draft without asking.
 *   2. An error belongs to the workspace it happened on. Switching the picker to another
 *      workspace never shows the previous one's failure while the new one loads.
 *   3. A read that started before a write and answers after it is older than the write's
 *      own answer, and is dropped: it would put the pre-write vocabulary back on screen.
 */
import type { WorkspaceSettingsEnvelope } from "../lib/settings";

export interface HeldTarget {
  /** The workspace this is about. */
  target: string;
  /** The last good envelope for `target`, or null if none has arrived yet. */
  settings: WorkspaceSettingsEnvelope | null;
  /** The last read for `target` failed. With `settings` set, what is shown may be stale. */
  error: Error | undefined;
  /** Bumped by every write's answer; a read started under an older one is stale. */
  writes: number;
}

export const NOTHING_HELD: HeldTarget = { target: "", settings: null, error: undefined, writes: 0 };

/**
 * A read for `target`, started while `writes` was the held count, has settled. `current` is the
 * workspace the sheet edits now: an answer for any other one is late and changes nothing (rule
 * 2), whether it succeeded or failed. An answer for the current one replaces what is held, so
 * the first read after a switch failing is that workspace's error, not a skeleton forever.
 */
export function settleRead(
  held: HeldTarget,
  read: { target: string; writes: number },
  outcome: { settings: WorkspaceSettingsEnvelope } | { error: Error },
  current: string = read.target,
): HeldTarget {
  if (read.target !== current) return held;
  if (read.target === held.target && read.writes !== held.writes) return held;
  const same = read.target === held.target;
  if ("settings" in outcome) return { target: read.target, settings: outcome.settings, error: undefined, writes: same ? held.writes : 0 };
  return { target: read.target, settings: same ? held.settings : null, error: outcome.error, writes: same ? held.writes : 0 };
}

/** A write for `target` answered with the whole envelope: it is the newest thing known. */
export function settleWrite(held: HeldTarget, target: string, settings: WorkspaceSettingsEnvelope): HeldTarget {
  if (held.target !== target) return held;
  return { target, settings, error: undefined, writes: held.writes + 1 };
}

export interface TargetView {
  settings: WorkspaceSettingsEnvelope | null;
  error: Error | undefined;
  /** An envelope is shown, but the latest read of it failed. */
  stale: boolean;
}

/** What the sheet shows for `target` from what is held: never another workspace's answer. */
export function targetView(held: HeldTarget, target: string): TargetView {
  if (target === "" || held.target !== target) return { settings: null, error: undefined, stale: false };
  return { settings: held.settings, error: held.error, stale: held.settings !== null && held.error !== undefined };
}
