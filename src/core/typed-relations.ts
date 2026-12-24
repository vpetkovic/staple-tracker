import { checkpointIds, checkpointPlacement, checkpointTicket, savedCheckpointTicket } from "./milestone-checkpoints.js";
import { gatesStart } from "./coordination/gates.js";
import { z } from "zod";
import { stapleHome } from "../config/home.js";
import { blockerFacts, milestoneCheckpointLinks, readTypedEdges } from "./cloud/coordination.js";
import { assertNoHubCycle } from "./hub-cross-blockers.js";
import { withHub } from "./hub-read.js";
import { newId, ticketPrefix } from "./ids.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError } from "./types.js";
import { foreignTicket } from "./workspace-tickets.js";
import { pinLinkedEdge } from "./source-verdicts.js";

const kind = z.enum(["blocks", "contract", "may-affect"]);
const request = z.object({
  producer: z.string().trim().min(1),
  consumer: z.string().trim().min(1),
  type: kind.or(z.literal("verified-with")),
  checkpoint: z.union([z.string().regex(/^cp-[0-9a-f]{64}$/), z.number().int().positive()]).optional(),
  replace: kind.optional(),
  expectedProducerId: z.string().min(1).optional(),
});

export type RelationAction = "check" | "set" | "remove";

function producerOf(store: WorkspaceStore, ref: string, consumerId: string, remove: boolean) {
  const prefix = ticketPrefix(ref);
  if (prefix && prefix !== store.prefix) {
    const ticket = foreignTicket(prefix, ref, remove ? "unlink" : "link");
    if (ticket.repositoryId === readStoredRepositoryId(store.db)) {
      throw new StapleError("validation", "Use the local number for a ticket in this repository.");
    }
    return ticket;
  }
  // A different device may have only the portable identity of the producer.
  if (remove && !prefix) {
    const saved = store.stmt(`SELECT other_repository_id AS repositoryId, other_identifier AS identifier
      FROM foreign_relations WHERE local_issue_id = ? AND other_issue_id = ?`).all(consumerId, ref) as
      Array<{ repositoryId: string; identifier: string }>;
    if (saved.length > 1 || (saved.length && store.stmt("SELECT 1 FROM issues WHERE id = ?").get(ref))) {
      throw new StapleError("conflict", "Several workspaces use this ticket ID. Specify its workspace-prefixed number.");
    }
    if (saved[0]) return { ...saved[0], issueId: ref, kind: null };
  }
  const issue = store.writeTarget(ref);
  return { repositoryId: null, issueId: issue.id, identifier: issue.identifier, kind: issue.kind };
}

/** A pair is addressed producer first, as in the legacy link command. Only its consumer writes. */
export function editRelation(store: WorkspaceStore, action: RelationAction, input: unknown, actor: string | null) {
  const parsed = request.safeParse(input);
  if (!parsed.success && parsed.error.issues.some(issue => issue.path[0] === "checkpoint")) {
    throw new StapleError("validation", "Supply a positive checkpoint position or a stable checkpoint ID.");
  }
  if (!parsed.success || (action !== "set" && parsed.data.replace !== undefined)) {
    throw new StapleError("validation", "Supply producer, consumer and type (blocks, contract, verified-with or may-affect). Only set accepts a type to replace.");
  }
  const { producer, consumer, type, replace, checkpoint, expectedProducerId } = parsed.data;
  function verifyProducer(id: string) {
    if (expectedProducerId && id !== expectedProducerId) throw new StapleError("revision_conflict", "The producer changed. Choose the ticket again.");
  }
  // Read the prior link under the same write lock as the edit so concurrent
  // callers agree on which one created it. Checks still run without a write.
  const edit = () => {
    if (action !== "check") store.assertLabFlag("coordination");
    if (type === "verified-with") {
      if (checkpoint === undefined || replace) {
        throw new StapleError("validation", "Verified with needs a milestone and checkpoint. It cannot replace a ticket dependency.");
      }
      const milestone = store.writeTarget(consumer);
      if (milestone.kind !== "milestone") throw new StapleError("validation", "Choose a milestone with checkpoints.");
      const words = milestone.acceptanceCriteria ?? [];
      const ids = checkpointIds(milestone.id, words);
      const position = typeof checkpoint === "number" ? checkpoint : ids.indexOf(checkpoint) + 1;
      const criterionId = ids[position - 1];
      if (!criterionId && !(action === "remove" && typeof checkpoint === "string")) {
        throw new StapleError("validation", "Checkpoint changed, relink. Choose a current checkpoint.");
      }
      const rows = milestoneCheckpointLinks(store.db, milestone.id);
      if (action === "remove") {
        // A reworded checkpoint has no current position. Its original ID is still safe to remove.
        const candidates = rows.filter(row => row.criterionId === checkpoint || checkpointPlacement(row, words, ids) === position);
        const prior = savedCheckpointTicket(store, candidates, producer);
        verifyProducer(prior.issueId);
        const { issueId, repositoryId } = prior;
        store.milestones().editCheckpoint(milestone.id, { action: "rm", checkpoint: prior.criterionId, ticket: issueId, repositoryId }, actor);
        return { producer: prior.identifier, consumer: milestone.identifier, type, checkpoint: prior.criterionId,
          repositoryId, issueId, existing: type, changed: true };
      }
      const target = checkpointTicket(store, producer);
      verifyProducer(target.issueId);
      if (target.kind === "idea" || target.kind === "milestone") throw new StapleError("validation", "Choose a ticket to verify.");
      const { repositoryId, issueId, identifier } = target;
      const linked = rows.some(link => link.repositoryId === repositoryId && link.issueId === issueId &&
        checkpointPlacement(link, words, ids) === position);
      if (action === "set") {
        store.milestones().editCheckpoint(milestone.id, { action: "add", checkpoint: criterionId, ticket: producer, expectedIssueId: issueId }, actor);
      }
      return { producer: identifier, consumer: milestone.identifier, type, checkpoint: criterionId,
        repositoryId, issueId, existing: linked ? type : null, changed: action === "set" && !linked };
    }
    if (checkpoint !== undefined) throw new StapleError("validation", "Only Verified with can target a checkpoint.");
    const owner = store.writeTarget(consumer);
    const target = producerOf(store, producer, owner.id, action === "remove");
    const { issueId, repositoryId } = target;
    verifyProducer(issueId);
    if (!repositoryId && issueId === owner.id) throw new StapleError("cycle", "A ticket cannot depend on itself.");
    if (action !== "remove" && (owner.kind === "idea" || target.kind === "idea")) {
      throw new StapleError("validation", "An idea cannot be a dependency.");
    }
    const pair = { producer: target.identifier, consumer: owner.identifier, type };
    const rows = repositoryId
      ? store.stmt(`SELECT type FROM foreign_relations WHERE local_issue_id = ? AND other_repository_id = ? AND other_issue_id = ?`)
          .all(owner.id, repositoryId, issueId)
      : store.stmt("SELECT type FROM relations WHERE blocked_id = ? AND blocker_id = ?").all(owner.id, issueId);
    const types = rows.map(row => row.type as z.infer<typeof kind>);
    // Older blocker writes can coexist with an advisory edge. A change must
    // replace the gate first, never leave both a contract and a hard blocker.
    const existing = action === "remove" && types.includes(type) ? type
      : types.find(gatesStart) ?? types[0] ?? null;
    const result = { ...pair, repositoryId, issueId, existing, changed: false };
    if (action === "remove") {
      if (!existing) throw new StapleError("not_found", "No such relation on this ticket.");
      if (existing !== type) throw new StapleError("conflict", `The relation is now ${existing}.`);
    } else {
      if (repositoryId && gatesStart(type) && withHub(stapleHome(), false, hub =>
        !!hub.prepare("SELECT 1 FROM cross_links WHERE blocked_ws = ? AND blocked_identifier = ? AND blocker_identifier = ?")
          .get(store.slug, owner.identifier, target.identifier))) {
        throw new StapleError("conflict", "This pair already has a hub blocker. Remove it with staple hub unlink first.");
      }
      if (existing !== type && gatesStart(type) && (action === "check" || repositoryId || type !== "blocks")) {
        assertNoHubCycle([[target.identifier, owner.identifier]], { own: store, producerRepositoryId: repositoryId });
      }
      if (action === "check") return result;
      if (replace !== undefined && replace !== existing) {
        throw new StapleError("conflict", `The ${replace} relation to replace is gone.`);
      }
      if (existing === type) return result;
      if (existing && !replace) {
        throw new StapleError("conflict", `This pair already has a ${existing} relation. Use --replace ${existing} to change it.`);
      }
    }

    const next = action === "remove" ? null : type;
    const at = store.journal.mutationAt();
    if (repositoryId) {
      if (next === null) {
        store.stmt("DELETE FROM foreign_relations WHERE local_issue_id = ? AND other_repository_id = ? AND other_issue_id = ?")
          .run(owner.id, repositoryId, issueId);
      } else {
        store.stmt(`INSERT INTO foreign_relations
          (id, local_issue_id, other_repository_id, other_issue_id, other_identifier, type, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(local_issue_id, other_repository_id, other_issue_id) DO UPDATE SET
          other_identifier = excluded.other_identifier, type = excluded.type, scope = NULL,
          created_by = excluded.created_by, created_at = excluded.created_at`)
          .run(newId(), owner.id, repositoryId, issueId, target.identifier, next, actor, at);
      }
    } else {
      if (existing && existing !== "blocks") {
        store.stmt("DELETE FROM relations WHERE blocked_id = ? AND blocker_id = ? AND type = ?").run(owner.id, issueId, existing);
      }
      if (existing === "blocks" || next === "blocks") {
        const keep = store.blockersOf(owner.id).map(row => row.id).filter(id => id !== issueId);
        if (next === "blocks") keep.push(issueId);
        store.setBlockedBy(owner.id, keep, actor);
      }
      if (next && next !== "blocks" && !types.includes(next)) {
        store.stmt("INSERT INTO relations (blocked_id, blocker_id, type, created_by, created_at) VALUES (?, ?, ?, ?, ?)")
          .run(owner.id, issueId, next, actor, at);
      }
    }
    // The journal merges a simultaneous local blocker change into this same update.
    if (repositoryId || (existing && existing !== "blocks") || (next && next !== "blocks")) {
      // A typed-only edit does not write blockedBy. Keep what its author saw
      // so a peer that concurrently removed a blocker can offer both choices.
      const switched = !repositoryId && (existing === "blocks" || next === "blocks");
      const payload = {
        typed: readTypedEdges(store.db, owner.id),
        ...(switched ? {} : { observedBlockers: blockerFacts(store.db, owner.id) }),
      };
      store.journal.record({ entity: "relation", entityId: owner.id, verb: "update", payload, actor });
    }
    // Work that already began pins a new source at link time, assumed (`source-verdicts.ts`).
    const own = repositoryId ?? readStoredRepositoryId(store.db);
    if ((next === "contract" || next === "may-affect") && own) {
      pinLinkedEdge(store, owner.id, { repositoryId: own, issueId, identifier: target.identifier }, actor ?? "staple");
    }
    return { ...result, changed: true };
  };
  return action === "check" ? edit() : store.journaled(edit);
}
