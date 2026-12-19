import { stapleHome } from "../../config/home.js";
import { withHub } from "../hub-read.js";
import { producerFact } from "../sources.js";
import type { WorkspaceStore } from "../store.js";
import { readRegistered } from "../workspace-tickets.js";

type Edge = { consumer: string; repository: string | null; producer: string; identifier: string };
type Producer = NonNullable<ReturnType<typeof producerFact>>;
export interface ContractHold {
  producer: string;
  workspace: string | null;
  identifier: string;
  state: Exclude<Producer["state"], "agreed"> | "unavailable";
  reason: string;
  since: string | null;
}

/** Read only the producer's agreement. No Git access, no reverse lookup, and
 * no dependency on whether this device currently allows editing relations. */
export function contractHolds(store: WorkspaceStore, ids?: string[], home = stapleHome()) {
  const result = new Map<string, ContractHold[]>();
  if (ids?.length === 0) return result;
  // Inbox and its unpaged queue share a single workspace-wide read.
  const selected = ids ? JSON.stringify(ids) : null;
  const filter = (column: string) => selected ? " AND " + column + " IN (SELECT value FROM json_each(?))" : "";
  const edges = store.stmt(`SELECT r.blocked_id AS consumer, NULL AS repository, r.blocker_id AS producer, i.identifier
    FROM relations r JOIN issues i ON r.blocker_id=i.id WHERE r.type='contract'${filter("r.blocked_id")}
    UNION ALL SELECT local_issue_id, other_repository_id, other_issue_id, other_identifier FROM foreign_relations
    WHERE type='contract'${filter("local_issue_id")}
    ORDER BY identifier`).all(...(selected ? [selected, selected] : [])) as Edge[];
  function check(edge: Edge, fact: Producer | null, workspace: string | null) {
    if (fact?.state === "agreed") return;
    const state = fact?.state ?? "unavailable";
    const identifier = fact?.identifier ?? edge.identifier;
    const revoked = fact?.source?.revocation;
    const why = state === "cancelled" ? "the source ticket was cancelled"
      : state === "revoked" && revoked ? revoked.by + " revoked the agreement · " + revoked.reason
      : state === "conflict" ? "resolve the source sync conflict"
      : state === "unknown_status" ? "choose a recognized status for the source ticket"
      : state === "unknown" ? "unrecognized source record"
      : state === "unavailable" ? (workspace ? "ticket not found" : "workspace not on this computer")
      : "not agreed yet";
    const holds = result.get(edge.consumer) ?? [];
    holds.push({ producer: edge.producer, workspace, identifier, state,
      reason: "Contract " + identifier + " · " + why,
      since: state === "cancelled" ? fact?.cancelledAt ?? null : revoked?.at ?? null });
    result.set(edge.consumer, holds);
  }

  const foreign = new Map<string, Edge[]>();
  const local = new Map<string, Producer | null>();
  for (const edge of edges) {
    if (edge.repository === null) {
      if (!local.has(edge.producer)) local.set(edge.producer, producerFact(store.db, edge.producer));
      check(edge, local.get(edge.producer) ?? null, store.slug);
    } else {
      const group = foreign.get(edge.repository) ?? [];
      group.push(edge);
      foreign.set(edge.repository, group);
    }
  }
  if (foreign.size) withHub(home, undefined, hub => {
    for (const [id, group] of foreign) {
      const resolved = readRegistered(hub, "repository_id", id, (db, row) => ({
        workspace: row.slug, facts: new Map([...new Set(group.map(edge => edge.producer))].map(key => [key, producerFact(db, key)])),
      }), { home });
      if (!resolved) continue;
      for (const edge of group) check(edge, resolved.facts.get(edge.producer) ?? null, resolved.workspace);
      foreign.delete(id);
    }
  });
  for (const group of foreign.values()) for (const edge of group) check(edge, null, null);
  return result;
}
