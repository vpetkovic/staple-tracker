import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../../config/home.js";
import { stmt } from "../db.js";
import { withHub } from "../hub-read.js";
import { readStoredRepositoryId } from "../repo-identity.js";
import { producerFacts, type ProducerFact } from "../sources.js";
import type { WorkspaceStore } from "../store.js";
import type { StatusCategory } from "../types.js";
import { voidedSql } from "../visibility.js";
import { readRegistered } from "../workspace-tickets.js";
import { holdingCrossBlockers, resolveGates } from "./resolver.js";

type Ticket = {
  id: string; identifier: string; workspace: string; title: string; status: string; kind: string;
  parent: string | null; category: StatusCategory | null; claimed: number; declared: number;
  /** The agent holding its claim, when one does. */
  holder?: string | null;
};
type Edge = {
  repository: string; producer: string; consumer: string; identifier: string; type: "contract" | "blocks" | "may-affect";
};
type Producer = ProducerFact;
type Owner = Pick<WorkspaceStore, "db" | "slug">;
type Work = Map<string, Set<string>>;

function include(work: Work, repo: string, id: string) {
  const group = work.get(repo) ?? new Set<string>();
  group.add(id);
  work.set(repo, group);
}

/** Limit milestone reads to displayed work, its contract producers and their consumers.
 * The graph also needs descendants and all relation kinds for its one-hop cut. */
export function milestoneWork(owners: WorkspaceStore[], milestone?: string) {
  const work: Work = new Map();
  for (const owner of owners) {
    const own = readStoredRepositoryId(owner.db) ?? "";
    const filter = milestone ? "WHERE milestone_id = $milestone" : "";
    for (const row of stmt(owner.db, `SELECT $own AS repo, issue_id AS id FROM milestone_members ${filter}
      UNION ALL SELECT $own, issue_id FROM plan_members ${filter}
      UNION ALL SELECT repository_id, issue_id FROM milestone_refs ${filter}`).all({ own, ...(milestone && { milestone }) })) {
      include(work, String(row.repo), String(row.id));
    }
  }
  return work;
}

function readEdges(db: DatabaseSync, repository: string, graph: boolean) {
  const types = graph ? "('blocks','contract','may-affect')" : "('contract')";
  return stmt(db, `SELECT ? AS repository, blocker_id AS producer, blocked_id AS consumer, '' AS identifier, type
    FROM relations WHERE type IN ${types}
    UNION ALL SELECT other_repository_id, other_issue_id, local_issue_id, other_identifier, type
    FROM foreign_relations WHERE type IN ${types} ORDER BY producer, consumer`).all(repository) as Edge[];
}

/** The tickets of one workspace by id, but the voided ones, which are named in `voided` instead. */
function readTickets({ db, slug }: Owner, voided: Set<string>, selected?: Set<string>) {
  const tickets = stmt(db, `SELECT i.id, i.identifier, ? AS workspace, i.title, i.status, i.kind, parent.identifier AS parent,
    s.category, i.checkout_agent IS NOT NULL AS claimed, i.checkout_agent AS holder, i.source IS NOT NULL AS declared,
    ${voidedSql(db, "i")} AS hidden
    FROM issues i LEFT JOIN issues parent ON parent.id=i.parent_id
    LEFT JOIN workspace_statuses s ON s.id=i.status WHERE i.kind <> 'idea'
    ${selected ? "AND i.id IN (SELECT value FROM json_each(?))" : ""}`)
    .all(slug, ...(selected ? [JSON.stringify([...selected])] : [])) as Array<Ticket & { hidden: number }>;
  const shown = new Map<string, Ticket>();
  for (const { hidden, ...ticket } of tickets) {
    if (hidden) voided.add(ticket.id);
    else shown.set(ticket.id, ticket);
  }
  return shown;
}

/** Request-local reverse index. Edges belong to consumers. Join both UUIDs
 * before projecting a display number, including in single-workspace mode. */
export function pageRelations(store: WorkspaceStore, openByPath: ReadonlyMap<string, DatabaseSync>, work?: Work, hubReader?: DatabaseSync) {
  const own = readStoredRepositoryId(store.db) ?? "";
  const edges = new Map([[own, readEdges(store.db, own, !work)]]);
  const repos = new Map<string, Map<string, Ticket>>();
  const links: Array<{ producer: Ticket; consumer: Ticket; type: Edge["type"] }> = [];
  const consumers = new Map<Ticket, Ticket[]>();
  const producers = new Map<Ticket, Producer>();
  const uses = new Map<Ticket, Ticket[]>();
  const waitsOn = new Map<Ticket, string[]>();
  const held = new Set<Ticket>();
  const tracked: Work = new Map();
  const voided = new Set<string>();
  // A source can gate many workspaces. Share its decoded fact only within this synchronous
  // index build, and only for the exact connection that passed registration checks.
  const facts = new Map<DatabaseSync, Map<string, Producer | null>>();
  function readProducers(db: DatabaseSync, ids: readonly string[]): Map<string, Producer | null> {
    let byId = facts.get(db);
    if (!byId) {
      byId = new Map<string, Producer | null>();
      facts.set(db, byId);
    }
    const missing = [...new Set(ids)].filter(id => !byId!.has(id));
    if (missing.length) {
      const loaded = producerFacts(db, missing);
      for (const id of missing) byId.set(id, loaded.get(id) ?? null);
    }
    return byId;
  }
  let incomplete = false;
  function collect(hub?: DatabaseSync) {
    if (hub && own) {
      const others = stmt(hub, "SELECT DISTINCT repository_id AS id FROM workspaces WHERE repository_id <> ? ORDER BY id").all(own);
      for (const row of others) {
        const id = String(row.id);
        const data = readRegistered(hub, "repository_id", id, (db, row) => {
          const rows = readEdges(db, id, !work);
          // Graphs need every node. Read them on the same connection. The
          // milestone list can narrow the selection after seeing the edges.
          if (!work) repos.set(id, readTickets({ db, slug: row.slug }, voided));
          return rows;
        }, { openByPath });
        if (data) edges.set(id, data);
        else incomplete = true;
      }
    }
    const selected: Work = new Map();
    if (work) {
      for (const [id, group] of work) for (const key of group) include(selected, id, key);
      // Only producers in the first hop get a reverse count.
      for (const [id, group] of edges) for (const edge of group) {
        if (work.get(edge.repository)?.has(edge.producer) || work.get(id)?.has(edge.consumer)) {
          include(tracked, edge.repository, edge.producer);
          include(selected, edge.repository, edge.producer);
        }
      }
      for (const [id, group] of edges) for (const edge of group) {
        if (tracked.get(edge.repository)?.has(edge.producer)) include(selected, id, edge.consumer);
      }
    }
    function read(owner: Owner, id: string) {
      const tickets = readTickets(owner, voided, work && selected.get(id));
      if (work) {
        const ids = [...work.get(id) ?? []];
        const gates = ids.length ? resolveGates(owner, { hub, ids, openByPath, holdsOnly: true, readProducers }) : null;
        const producerIds: string[] = [];
        for (const t of tickets.values()) {
          if (t.declared || tracked.get(id)?.has(t.id)) producerIds.push(t.id);
        }
        const loadedProducers = producerIds.length ? readProducers(owner.db, producerIds) : null;
        for (const t of tickets.values()) {
          if (t.declared || tracked.get(id)?.has(t.id)) {
            const fact = loadedProducers?.get(t.id) ?? null;
            if (fact) producers.set(t, fact);
          }
          if (!gates || !work.get(id)?.has(t.id)) continue;
          if (!t.claimed && t.category !== "done" && t.category !== "cancelled" && gates.contracts.has(t.id)) held.add(t);
          waitsOn.set(t, holdingCrossBlockers(gates.crossBlockers.get(t.identifier) ?? []).map(row => row.identifier));
        }
        if (ids.length) {
          const local = stmt(owner.db, `SELECT r.blocked_id, b.identifier FROM relations r JOIN issues b ON b.id=r.blocker_id
            LEFT JOIN workspace_statuses s ON s.id=b.status WHERE r.type='blocks' AND COALESCE(s.category,'') NOT IN ('done','cancelled')
            AND r.blocked_id IN (SELECT value FROM json_each(?)) ORDER BY b.identifier`).all(JSON.stringify(ids));
          for (const row of local) {
            const ticket = tickets.get(String(row.blocked_id));
            if (ticket) waitsOn.get(ticket)?.push(String(row.identifier));
          }
        }
      }
      repos.set(id, tickets);
      return true;
    }
    for (const id of edges.keys()) {
      if (repos.has(id) || (work && !selected.has(id))) continue;
      if (id === own) read(store, id);
      else if (hub && !readRegistered(hub, "repository_id", id, (db, row) => read({ db, slug: row.slug }, id), { openByPath })) incomplete = true;
    }
    return true;
  }
  if (work?.size !== 0 && !withHub(stapleHome(), false, collect, hubReader)) collect();
  const ticket = (repository: string, id: string) => repos.get(repository)?.get(id);
  const missing = new Map<string, Ticket>();
  for (const [id, group] of edges) for (const edge of group) {
    const consumer = ticket(id, edge.consumer);
    if (!consumer) continue;
    let producer = ticket(edge.repository, edge.producer);
    if (producer && !work) links.push({ producer, consumer, type: edge.type });
    if (edge.type !== "contract") continue;
    if (!producer) {
      // Found, and voided: nothing is built on it, and it is not "unavailable" either.
      if (voided.has(edge.producer)) continue;
      if (!tracked.get(edge.repository)?.has(edge.producer)) continue;
      const key = edge.repository + "/" + edge.producer;
      producer = missing.get(key) ?? { id: key, identifier: edge.identifier, workspace: "", title: "Unavailable",
        status: "", kind: "", parent: null, category: null, claimed: 0, declared: 0 };
      missing.set(key, producer);
    }
    const usedBy = consumers.get(producer) ?? [];
    usedBy.push(consumer);
    consumers.set(producer, usedBy);
    if (!work) continue;
    const sources = uses.get(consumer) ?? [];
    sources.push(producer);
    uses.set(consumer, sources);
  }
  /** The repository of each ticket the index read, for a portable key. */
  const repositoryOf = new Map<Ticket, string>();
  for (const [repository, tickets] of repos) for (const ticket of tickets.values()) repositoryOf.set(ticket, repository);
  for (const [key, producer] of missing) repositoryOf.set(producer, key.slice(0, key.indexOf("/")));
  return { repos, links, consumers, producers, ticket, incomplete, uses, waitsOn, held, repositoryOf };
}
export type PageRelations = ReturnType<typeof pageRelations>;
