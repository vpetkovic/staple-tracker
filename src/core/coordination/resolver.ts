import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../../config/home.js";
import { stmt } from "../db.js";
import type { CrossBlockerDetail } from "../hub.js";
import { openReadOnly, withHub } from "../hub-read.js";
import { producerFact } from "../sources.js";
import type { WorkspaceStore } from "../store.js";
import { RESOLVED_CATEGORIES, RESOLVED_STATUSES, type Issue } from "../types.js";
import { readRegistered } from "../workspace-tickets.js";
import { startGateSql } from "./gates.js";

type Producer = NonNullable<ReturnType<typeof producerFact>>;
export interface TicketCoordination {
  execution: "Done" | "Stopped" | "Running" | "Not started";
  dependencies: "Blocked" | "Waiting" | "Clear";
  waitingOn: string[];
  contracts: string[];
}

export interface ContractHold {
  producer: string;
  workspace: string | null;
  identifier: string;
  state: Exclude<Producer["state"], "agreed"> | "unavailable";
  reason: string;
  since: string | null;
}

type CrossRow = CrossBlockerDetail & { resolvedAt: string | null };
type Edge = {
  relationId: string | null; consumer: string; target: string; repository: string | null;
  producer: string; identifier: string; type: "blocks" | "contract";
};
type Options = {
  /** Only interactive detail rows need the saved edge identity for their menus. */
  includeRelationIds?: boolean;
  ids?: string[];
  target?: string;
  home?: string;
  hub?: DatabaseSync;
  openByPath?: ReadonlyMap<string, DatabaseSync>;
};

export function holdingCrossBlockers<T extends { resolved: boolean; unresolvable: boolean }>(blockers: readonly T[]): T[] {
  return blockers.filter(blocker => !blocker.resolved || blocker.unresolvable);
}

export function crossBlockerSummary({ identifier, workspace, status, unresolvable }: CrossBlockerDetail) {
  return { identifier, workspace, status, unresolvable };
}

export function describeCrossBlocker(blocker: { identifier: string; workspace?: string; unresolvable: boolean }): string {
  const where = blocker.workspace ? `${blocker.identifier} in ${blocker.workspace}` : blocker.identifier;
  return blocker.unresolvable ? `${where} (cannot be resolved on this machine)` : where;
}

type HardFact = { key: string; identifier: string; title: string; status: string; category: string | null; resolvedAt: string | null };

/** Portable links never fall back to numbers. Only legacy hub links use identifiers. */
function hardFacts(db: DatabaseSync, column: "id" | "identifier", keys: string[]) {
  const categorized = stmt(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_statuses'").get();
  const facts = stmt(db, `SELECT i.${column} AS key, i.identifier, i.title, i.status,
    COALESCE(i.completed_at, i.cancelled_at) AS resolvedAt, ${categorized ? "COALESCE(s.category, '')" : "NULL"} AS category
    FROM issues i ${categorized ? "LEFT JOIN workspace_statuses s ON s.id=i.status" : ""}
    WHERE i.${column} IN (SELECT value FROM json_each(?))`).all(JSON.stringify(keys)) as HardFact[];
  return new Map(facts.map(row => [row.key, row]));
}

function hardRow(workspace: string, identifier: string, facts: Map<string, HardFact> | undefined, key: string): CrossRow {
  const fact = facts?.get(key);
  const resolved = !!fact && (fact.category === null
    ? (RESOLVED_STATUSES as readonly string[]).includes(fact.status)
    : (RESOLVED_CATEGORIES as readonly string[]).includes(fact.category));
  return { identifier: fact?.identifier ?? identifier, workspace, status: fact?.status ?? null, resolved,
    unresolvable: !fact, missing: !facts ? "workspace" : !fact ? "task" : null,
    title: fact?.title ?? null, resolvedAt: fact?.resolvedAt ?? null };
}

/** Legacy links still belong to a slug on this machine. A missing consumer file
 * must not hide incoming links recorded in the hub itself. */
export function legacyBlockers(hub: DatabaseSync, slug: string, options: Options) {
  const { target, openByPath } = options;
  const result = new Map<string, CrossRow[]>();
  const links = stmt(hub, `SELECT c.blocked_identifier AS target, c.blocker_identifier AS identifier,
    c.blocker_ws AS workspace, w.path FROM cross_links c LEFT JOIN workspaces w ON w.slug=c.blocker_ws
    WHERE c.blocked_ws=? AND c.type='blocks' ${target ? "AND c.blocked_identifier=?" : ""}
    ORDER BY c.id`).all(slug, ...(target ? [target] : [])) as
    Array<{ target: string; identifier: string; workspace: string; path: string | null }>;
  const byWorkspace = new Map<string, Map<string, HardFact>>();
  const groups = new Map<string, typeof links>();
  for (const link of links) {
    const group = groups.get(link.workspace) ?? [];
    group.push(link);
    groups.set(link.workspace, group);
  }
  for (const [workspace, group] of groups) {
    const path = group[0]!.path;
    if (!path) continue;
    const borrowed = openByPath?.get(path);
    const db = borrowed ?? openReadOnly(path);
    if (!db) continue;
    try {
      byWorkspace.set(workspace, hardFacts(db, "identifier", group.map(link => link.identifier)));
    } catch {
      // An unreadable workspace holds its dependents.
    } finally {
      if (!borrowed) db.close();
    }
  }
  for (const { target, workspace, identifier } of links) {
    const rows = result.get(target) ?? [];
    rows.push(hardRow(workspace, identifier, byWorkspace.get(workspace), identifier));
    result.set(target, rows);
  }
  return result;
}

/** One read per producer repository across both kinds of portable dependencies.
 * A missing hub can hide legacy links, never a gate stored in the consumer. */
export function resolveGates(store: Pick<WorkspaceStore, "slug" | "db">, options: Options & { contractsOnly?: boolean } = {}) {
  const contracts = new Map<string, ContractHold[]>();
  let crossBlockers = new Map<string, CrossRow[]>();
  const home = options.home ?? stapleHome();
  const selected = options.ids ? JSON.stringify(options.ids) : null;
  const filter = (column: string) => selected ? " AND " + column + " IN (SELECT value FROM json_each(?))" : "";
  // Local hard blockers already have a batched index and an atomic checkout guard.
  const edges = stmt(store.db, `SELECT NULL AS relationId, r.blocked_id AS consumer, '' AS target, NULL AS repository,
      r.blocker_id AS producer, i.identifier AS identifier, r.type
    FROM relations r JOIN issues i ON r.blocker_id=i.id WHERE r.type='contract'${filter("r.blocked_id")}
    UNION ALL SELECT r.id, r.local_issue_id, i.identifier, r.other_repository_id, r.other_issue_id, r.other_identifier, r.type
    FROM foreign_relations r JOIN issues i ON i.id=r.local_issue_id
    WHERE r.type IN ${options.contractsOnly ? "('contract')" : startGateSql}${filter("r.local_issue_id")} ORDER BY identifier`).all(...(selected ? [selected, selected] : [])) as Edge[];

  function checkContract(edge: Edge, fact: Producer | null, workspace: string | null) {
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
    const holds = contracts.get(edge.consumer) ?? [];
    holds.push({ producer: edge.producer, workspace, identifier, state,
      reason: "Contract " + identifier + " · " + why,
      since: state === "cancelled" ? fact?.cancelledAt ?? null : revoked?.at ?? null });
    contracts.set(edge.consumer, holds);
  }

  const foreign = new Map<string, Edge[]>();
  const local = new Map<string, Producer | null>();
  for (const edge of edges) {
    if (edge.repository === null) {
      if (!local.has(edge.producer)) local.set(edge.producer, producerFact(store.db, edge.producer));
      checkContract(edge, local.get(edge.producer) ?? null, store.slug);
    } else {
      const group = foreign.get(edge.repository) ?? [];
      group.push(edge);
      foreign.set(edge.repository, group);
    }
  }
  function read(hub: DatabaseSync | null) {
    if (hub && !options.contractsOnly) crossBlockers = legacyBlockers(hub, store.slug, options);
    for (const [id, group] of foreign) {
      const resolved = hub && readRegistered(hub, "repository_id", id, (db, row) => {
        const hard = group.filter(edge => edge.type === "blocks").map(edge => edge.producer);
        const sources = new Set(group.filter(edge => edge.type === "contract").map(edge => edge.producer));
        return { workspace: row.slug, facts: hard.length ? hardFacts(db, "id", hard) : new Map<string, HardFact>(),
          agreements: new Map([...sources].map(key => [key, producerFact(db, key)])) };
      }, { home, openByPath: options.openByPath });
      for (const edge of group) {
        if (edge.type === "contract") {
          checkContract(edge, resolved?.agreements.get(edge.producer) ?? null, resolved?.workspace ?? null);
        } else {
          const rows = crossBlockers.get(edge.target) ?? [];
          const row = hardRow(resolved?.workspace ?? "", edge.identifier, resolved?.facts, edge.producer);
          // Sync can bring a portable link to a machine that already has the same legacy link.
          const duplicate = !row.unresolvable && rows.some(other =>
            !other.unresolvable && other.workspace === row.workspace && other.identifier === row.identifier);
          if (options.includeRelationIds && edge.relationId) row.relationId = edge.relationId;
          if (!duplicate) rows.push(row);
          crossBlockers.set(edge.target, rows);
        }
      }
      foreign.delete(id);
    }
  }
  if (options.hub) read(options.hub);
  else if (!options.contractsOnly || foreign.size) withHub(home, undefined, read);
  if (foreign.size) read(null);
  return { crossBlockers, contracts, hasTypedGates: edges.length > 0 };
}

export function ticketCoordination(store: WorkspaceStore, issue: Issue, options: Options = {}): {
  crossBlockers: CrossBlockerDetail[];
  coordination?: TicketCoordination;
  contractHolds?: ContractHold[];
} {
  const gates = resolveGates(store, { ...options, ids: [issue.id], target: issue.identifier });
  const rows = gates.crossBlockers.get(issue.identifier) ?? [];
  const holds = gates.contracts.get(issue.id) ?? [];
  const crossBlockers = rows.map(({ resolvedAt: _at, ...row }) => row);
  // Keep the original payload for workspaces with Labs off and no stored typed gates.
  const enabled = issue.kind !== "idea" && store.labFlagState("coordination").effective;
  if (!enabled && !gates.hasTypedGates) return { crossBlockers };
  const category = store.categoryOf(issue.status);
  const execution = category === "done" ? "Done" : category === "cancelled" ? "Stopped"
    : category === "active" || category === "review" || category === "gated" ? "Running" : "Not started";
  const waitingOn = [...(store.unresolvedBlockersFor([issue.id]).get(issue.id) ?? []),
    ...holdingCrossBlockers(rows).map(row => row.identifier)];
  const contracts = holds.map(hold => hold.reason);
  const waiting = waitingOn.length > 0 || (!issue.checkoutAgent && contracts.length > 0);
  const dependencies = category === "blocked" ? "Blocked" : waiting && !store.isResolvedStatus(issue.status) ? "Waiting" : "Clear";
  const coordination: TicketCoordination = { execution, dependencies, waitingOn, contracts };
  return { crossBlockers, coordination, ...(enabled || holds.length ? { contractHolds: holds } : {}) };
}

export function agentCoordination(store: WorkspaceStore, issue: Issue, options?: Options) {
  const { crossBlockers, coordination } = ticketCoordination(store, issue, options);
  return { crossBlockers: crossBlockers.map(({ title: _title, missing: _missing, ...row }) => row),
    ...(coordination ? { coordination } : {}) };
}
