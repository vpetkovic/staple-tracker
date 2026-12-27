/**
 * HOW MUCH OF A PLAN IS READY, being worked on, waiting and finished: the Queue page's counts and
 * the navigation's "8 ready", from one rule. Pure, so the server and the page both import it.
 *
 * Read off the resolver's own rows, never re-derived: whether a row is ready is the store's answer,
 * and a second definition here would be the one thing the queue cannot afford (design/queue.md).
 * This only counts what the resolver already decided.
 */
import type { EffectiveQueue, EffectiveQueueRow, QueueEligibility } from "./queue-store.js";

export type QueueBucket = "done" | "active" | "ready" | "waiting";

/** Which of the four plain buckets an eligibility falls in. */
export const BUCKET_OF: Readonly<Record<QueueEligibility, QueueBucket>> = {
  resolved: "done",
  claimed: "active",
  eligible: "ready",
  blocked: "waiting",
  gated: "waiting",
  unavailable: "waiting",
  // Another member's ticket: not this machine's to take, so waiting from here.
  assigned_to_other_member: "waiting",
};

export interface QueueSummary {
  /** Tasks the plan puts in front of an agent, including what its entries expand to. */
  planned: number;
  counts: Record<QueueBucket, number>;
}

export function queueSummary(effective: readonly Pick<EffectiveQueueRow, "unqueued" | "foreign" | "eligibility">[]): QueueSummary {
  const counts: Record<QueueBucket, number> = { done: 0, active: 0, ready: 0, waiting: 0 };
  let planned = 0;
  for (const row of effective) {
    // Another workspace's milestone member is shown for context; its own queue counts it.
    if (row.unqueued || row.foreign) continue;
    planned += 1;
    counts[BUCKET_OF[row.eligibility]] += 1;
  }
  return { planned, counts };
}

/** One workspace of `GET /api/queues?summary=1`: its plan in numbers, and what an agent asking now is handed. */
export interface WorkspaceQueueSummary {
  slug: string;
  prefix: string;
  /** The Queue page's own counts (`queueSummary`); `planned` includes what is finished. */
  planned: number;
  ready: number;
  active: number;
  waiting: number;
  /** `fromPlan` false: it comes from the open work after the plan, and has no `position` in it. */
  next: { ref: string; title: string; fromPlan: boolean; position: number | null } | null;
}

export function workspaceQueueSummary(workspace: Pick<WorkspaceQueueSummary, "slug" | "prefix">, { rows, next }: Pick<EffectiveQueue, "rows" | "next">): WorkspaceQueueSummary {
  const { planned, counts } = queueSummary(rows);
  return {
    slug: workspace.slug,
    prefix: workspace.prefix,
    planned,
    ready: counts.ready,
    active: counts.active,
    waiting: counts.waiting,
    next: next && { ref: next.identifier, title: next.title, fromPlan: !next.unqueued, position: next.unqueued ? null : next.position },
  };
}
