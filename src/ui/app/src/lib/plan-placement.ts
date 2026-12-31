import type { PlanMoveResult } from "./types";

export function stayedNotes(result: PlanMoveResult): string[] {
  return (result.stayedOnMilestone ?? []).map(item => `${item.identifier} stayed on ${item.milestoneTitle} (added directly).`);
}
