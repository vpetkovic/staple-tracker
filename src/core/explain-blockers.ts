import { holdingCrossBlockers, resolveGates } from "./coordination/resolver.js";
import type { PeerReaders } from "./hub-read.js";
import { IDEA_KIND } from "./plan.js";
import type { WorkspaceStore } from "./store.js";
import type { Issue } from "./types.js";

export interface BlockerChain {
  /** The requested ticket first, then each blocker. The remaining fields describe the last hop. */
  path: string[];
  end: "root" | "cycle" | "external" | "unavailable" | "limit";
  title: string | null;
  status: string | null;
  owner: string | null;
  workspace: string;
}

// Count paths, not just distinct tickets. A small ladder of diamonds can have millions of paths.
const MAX_PATHS = 256;
type Blocker = ReturnType<WorkspaceStore["unresolvedBlockersOf"]>[number];

function rootOwner(row: Blocker, inheritedApprover: string | undefined) {
  const hold = row.pickup_hold ? JSON.parse(row.pickup_hold) as Issue["pickupHold"] : null;
  const approver = row.gate_state === "pending" ? row.gate_owner : null;
  return hold?.owner ?? row.unblock_owner ?? approver ?? inheritedApprover ?? row.checkout_agent ?? row.assignee;
}

export function explainBlockers(store: WorkspaceStore, ref: string, readers: PeerReaders = {}) {
  return store.readScope(() => {
    const issue = store.getIssue(ref);
    if (issue.kind === IDEA_KIND) store.plan().assertEnabled();
    const chains: BlockerChain[] = [];
    const { identifier } = issue;
    if (store.isResolvedStatus(issue.status)) return { identifier, chains, truncated: false };

    // Cache the visible, open edges once per ticket, but detect cycles on the current path
    // only. Two siblings can legitimately lead to the same root.
    const local = new Map<string, Blocker[]>();
    const queue: { id: string; path: string[]; tip?: Blocker; cycle?: boolean }[] = [{ id: issue.id, path: [identifier] }];
    const planning = store.planningOn();
    let cutoff: (typeof queue)[number] | undefined;
    for (const entry of queue) {
      if (entry.cycle) continue;
      let blockers = local.get(entry.id);
      if (!blockers) {
        blockers = store.unresolvedBlockersOf(entry.id).filter(row => planning || row.kind !== IDEA_KIND);
        local.set(entry.id, blockers);
      }
      for (const tip of blockers) {
        if (queue.length >= MAX_PATHS) {
          cutoff ??= entry;
          break;
        }
        queue.push({ id: tip.id, path: [...entry.path, tip.identifier], tip, cycle: entry.path.includes(tip.identifier) });
      }
    }

    // The nearest gate can change when a reviewer releases a subtree or recalls one ticket.
    const roots = [...local].filter(([id, edges]) => id !== issue.id && !edges.length).map(([id]) => id);
    const queued = store.queuedByFor(roots);
    // Resolve hard links in bulk. A foreign ticket is a boundary, never a local root.
    const { crossBlockers } = resolveGates(store, { ...readers, ids: [...local.keys()], holdsOnly: true });
    for (const entry of queue) {
      const { id, path, tip, cycle } = entry;
      const foreign = cycle ? [] : holdingCrossBlockers(crossBlockers.get(path.at(-1)!) ?? []);
      for (const row of foreign) {
        if (chains.length > MAX_PATHS) break;
        chains.push({ path: [...path, row.identifier], end: row.unresolvable ? "unavailable" : "external",
          title: row.title, status: row.status, owner: null, workspace: row.workspace });
      }
      if (chains.length > MAX_PATHS) break;
      if (!tip || (!cycle && entry !== cutoff && (local.get(id)!.length || foreign.length))) continue;
      const end = cycle ? "cycle" : entry === cutoff ? "limit" : "root";
      chains.push({
        path, end, title: tip.title, status: tip.status, workspace: store.slug,
        owner: end === "root" ? rootOwner(tip, queued.get(id)?.owner) : null,
      });
    }
    return { identifier, chains: chains.slice(0, MAX_PATHS), truncated: !!cutoff || chains.length > MAX_PATHS };
  });
}
