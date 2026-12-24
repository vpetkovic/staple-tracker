/**
 * The grouped run's writes: Defer, Proceed anyway, Take it anyway, Pause all and Stop all. Each
 * is a person's act, recorded under the page's person, and each refreshes the runs so the page
 * shows what changed within the same press rather than at the next poll.
 *
 * Kept apart from the components so the exact requests are tested without a DOM.
 */
import { useState } from "react";
import { personActor } from "@/detail/parts/person";
import { decideOverlap, pauseRunGroup, stopRunGroup } from "@/lib/api";
import { describeRefusal, type Refusal } from "@/lib/refusal";
import type { MilestoneRunGroup, OverlapDecisionInput } from "@/lib/types";

/** Record a Defer or Proceed, then refresh. */
export async function decideAndRefresh(payload: OverlapDecisionInput, refresh: () => void): Promise<void> {
  await decideOverlap({ ...payload, actor: payload.actor ?? personActor() });
  refresh();
}

/** Pause every live run of the group, then refresh. */
export async function pauseGroupAndRefresh(group: Pick<MilestoneRunGroup, "milestone">, refresh: () => void): Promise<void> {
  await pauseRunGroup(group.milestone.repositoryId, group.milestone.issueId, { actor: personActor() });
  refresh();
}

/** Stop every live run of the group, with the person's note when there is one, then refresh. */
export async function stopGroupAndRefresh(group: Pick<MilestoneRunGroup, "milestone">, refresh: () => void, note?: string): Promise<void> {
  const trimmed = note?.trim();
  await stopRunGroup(group.milestone.repositoryId, group.milestone.issueId, { actor: personActor(), ...(trimmed ? { note: trimmed } : {}) });
  refresh();
}

/**
 * One write at a time per surface: which button is pending (by a key the caller chooses), and
 * what the last one was refused with. A refusal is shown, never swallowed (a phone on the
 * tailnet is refused every write).
 */
export function usePendingAct(): {
  pending: string | null;
  refusal: Refusal | null;
  clear: () => void;
  run: (key: string, act: () => Promise<void>) => Promise<boolean>;
} {
  const [pending, setPending] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const run = async (key: string, act: () => Promise<void>) => {
    setPending(key);
    setRefusal(null);
    try {
      await act();
      return true;
    } catch (error) {
      setRefusal(describeRefusal(error));
      return false;
    } finally {
      setPending(null);
    }
  };
  return { pending, refusal, clear: () => setRefusal(null), run };
}
