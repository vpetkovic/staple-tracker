import type { IssuePriority } from "./types.js";

export const FOLLOW_UP_PICKUPS = ["off", "band"] as const;
export type FollowUpPickup = (typeof FOLLOW_UP_PICKUPS)[number];
export const FOLLOW_UP_RUN_POLICIES = ["park", "drain_high", "drain_all"] as const;
export type FollowUpRunPolicy = (typeof FOLLOW_UP_RUN_POLICIES)[number];
export const FOLLOW_UP_RUN_CAP_MAX = 50;
export const FOLLOW_UPS_SCOPE = "follow-ups";
export function isFollowUpsScope(ref: string | null | undefined): boolean {
  return ref?.trim().toLowerCase() === FOLLOW_UPS_SCOPE;
}

export const FOLLOW_UP_PROXIMITIES = ["active_commitment", "open_work", "shipped"] as const;
export type FollowUpProximity = (typeof FOLLOW_UP_PROXIMITIES)[number];
export const DRAIN_HIGH_PRIORITIES: readonly IssuePriority[] = ["critical", "high"];
export type FollowUpKey = { id: string; priority: IssuePriority; proximity: FollowUpProximity; createdAt: string };
const PRIORITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };
const PROXIMITY_RANK = { active_commitment: 0, open_work: 1, shipped: 2 };

export function compareFollowUps(a: FollowUpKey, b: FollowUpKey): number {
  return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
    PROXIMITY_RANK[a.proximity] - PROXIMITY_RANK[b.proximity] ||
    a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

export function drainsUnder(policy: FollowUpRunPolicy, priority: IssuePriority): boolean {
  return policy === "drain_all" || (policy === "drain_high" && DRAIN_HIGH_PRIORITIES.includes(priority));
}

export type FollowUpParkReason = "policy" | "cap" | "not_eligible" | "out_of_order";

export function planDrain<T extends { issueId: string; priority: IssuePriority; eligible: boolean; held: boolean }>(
  ordered: readonly T[], policy: FollowUpRunPolicy, cap: number, drained: ReadonlySet<string>,
): { take: T[]; parked: Array<T & { why: FollowUpParkReason }> } {
  const take: T[] = [];
  const parked: Array<T & { why: FollowUpParkReason }> = [];
  let used = drained.size;
  for (const row of ordered) {
    if (row.held || (row.eligible && drained.has(row.issueId))) take.push(row);
    else if (!row.eligible) parked.push({ ...row, why: "not_eligible" });
    else if (!drainsUnder(policy, row.priority)) parked.push({ ...row, why: "policy" });
    else if (used >= cap) parked.push({ ...row, why: "cap" });
    else {
      take.push(row);
      used++;
    }
  }
  return { take, parked };
}
