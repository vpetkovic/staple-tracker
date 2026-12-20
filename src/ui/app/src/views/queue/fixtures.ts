/**
 * Test-support builders for the queue view shape. NOT imported by any app code — Vite
 * drops it from the bundle because nothing in the module graph reaches it. Beside the code
 * for the reason `views/milestones/fixtures.ts` gives: typed against the browser app's
 * `lib/types.ts`, which the Node-side suite cannot see.
 */
import type { EffectiveQueueRow, QueueEntry, QueueView } from "@/lib/types";

export function entry(over: Partial<QueueEntry> & { identifier: string }): QueueEntry {
  return {
    issueId: `id-${over.identifier}`,
    title: `${over.identifier} title`,
    kind: "task",
    status: "backlog",
    planPosition: 1,
    rank: 1024,
    parent: null,
    resolved: false,
    addedBy: "vp",
    addedAt: "2026-09-01T00:00:00.000Z",
    note: null,
    ...over,
  };
}

export function effective(over: Partial<EffectiveQueueRow> & { identifier: string }): EffectiveQueueRow {
  return {
    issueId: `id-${over.identifier}`,
    title: `${over.identifier} title`,
    kind: "task",
    status: "backlog",
    position: 1,
    planPosition: null,
    via: null,
    unqueued: false,
    eligibility: "eligible",
    claim: null,
    reason: null,
    detail: null,
    dueAt: null,
    parent: null,
    milestonePath: [],
    epicPath: [],
    ...over,
  };
}

export function queue(over: Partial<QueueView> = {}): QueueView {
  return { revision: 3, entries: [], effective: [], ...over };
}

/**
 * design/queue.md's worked example, cut to the rows the editor has to draw: STA-31 resolved
 * at plan 1, STA-66 a container at plan 2 expanding to three of its children, STA-146 at
 * plan 3 and effective 5 — the row where the two numbers differ.
 */
export function workedExample(): QueueView {
  return queue({
    revision: 7,
    entries: [
      entry({ identifier: "STA-31", title: "A1: characterize current product contracts", status: "done", planPosition: 1, resolved: true, rank: 1024 }),
      entry({ identifier: "STA-66", title: "S: opt-in cloud continuity", kind: "epic", planPosition: 2, rank: 2048 }),
      entry({ identifier: "STA-146", title: "Flaky under full-suite load", planPosition: 3, rank: 3072 }),
    ],
    effective: [
      effective({ identifier: "STA-31", title: "A1: characterize current product contracts", status: "done", position: 1, planPosition: 1, eligibility: "resolved", reason: "STA-31 is done" }),
      effective({ identifier: "STA-67", title: "S1: specify the local-first sync", position: 2, planPosition: 2, via: "STA-66" }),
      effective({ identifier: "STA-68", title: "S2: add clone-safe repository identity", position: 3, planPosition: 2, via: "STA-66", eligibility: "blocked", reason: "blocked by STA-35, STA-67", detail: { blockers: ["STA-35", "STA-67"] } }),
      effective({ identifier: "STA-70", title: "S4: build the repository-scoped Worker", position: 4, planPosition: 2, via: "STA-66", eligibility: "blocked", reason: "blocked by STA-67" }),
      effective({ identifier: "STA-146", title: "Flaky under full-suite load", position: 5, planPosition: 3 }),
    ],
  });
}

/**
 * Follow-ups and riders (design/queue.md, step 2), under `queue.followUps = band`:
 *
 *   plan   STA-50 an epic expanding to STA-52 and STA-55; STA-81 (a finding blocking STA-55)
 *          rides above the epic's entry. STA-70 a leaf entry, blocked by the finding STA-80,
 *          which rides right above it with no plan number of its own.
 *   follow-ups  STA-91 (high, from STA-52); STA-93 a finding blocking STA-88 rides ahead of
 *          it; STA-88 (medium, from STA-55).
 *   after  STA-12.
 */
export function followUpExample(over: { planReady?: boolean } = {}): QueueView {
  const ready = over.planReady ?? true;
  const followUp = (foundIn: string, priority: "high" | "medium") => ({ foundIn, priority, proximity: "active_commitment" as const, createdAt: "2026-11-01T00:00:00.000Z" });
  const rider = (identifier: string, blocks: string, entryId: string, rest: Partial<EffectiveQueueRow>) =>
    effective({ identifier, band: "plan", ridesWith: blocks, ridesBefore: entryId, ridesBeforeEntry: entryId, followUp: null, ...rest });
  return queue({
    revision: 9,
    followUps: "band",
    entries: [
      entry({ identifier: "STA-50", title: "Epic A", kind: "epic", planPosition: 1, rank: 1024 }),
      entry({ identifier: "STA-70", title: "Ship the leaf", planPosition: 2, rank: 2048 }),
    ],
    effective: [
      effective({ identifier: "STA-52", position: 1, planPosition: 1, via: "STA-50", band: "plan", eligibility: ready ? "eligible" : "claimed", claim: null, detail: ready ? null : { heldBy: "fable" } }),
      rider("STA-81", "STA-55", "id-STA-50", { position: 2, eligibility: ready ? "eligible" : "claimed", detail: ready ? null : { heldBy: "sol" } }),
      effective({ identifier: "STA-55", position: 3, planPosition: 1, via: "STA-50", band: "plan", eligibility: "blocked", reason: "blocked by STA-81", detail: { blockers: ["STA-81"] } }),
      rider("STA-80", "STA-70", "id-STA-70", { position: 4, eligibility: "blocked", reason: "blocked by STA-1", detail: { blockers: ["STA-1"] } }),
      effective({ identifier: "STA-70", position: 5, planPosition: 2, band: "plan", eligibility: "blocked", reason: "blocked by STA-80", detail: { blockers: ["STA-80"] } }),
      effective({ identifier: "STA-91", title: "Auth leak", position: 6, unqueued: true, band: "follow_up", followUp: followUp("STA-52", "high") }),
      effective({ identifier: "STA-93", position: 7, unqueued: true, band: "follow_up", ridesWith: "STA-88", ridesBefore: "id-STA-88", ridesBeforeEntry: null, followUp: null }),
      effective({ identifier: "STA-88", title: "Retry edge", position: 8, unqueued: true, band: "follow_up", followUp: followUp("STA-55", "medium"), eligibility: "blocked", detail: { blockers: ["STA-93"] } }),
      effective({ identifier: "STA-12", title: "Cleanup logs", position: 9, unqueued: true, band: "unqueued" }),
    ],
  });
}
