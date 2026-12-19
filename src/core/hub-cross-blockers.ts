import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../config/home.js";
import { StapleError } from "./types.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import { readRegistered } from "./workspace-tickets.js";
import { openReadOnly, withHub } from "./hub-read.js";
import { startGateSql } from "./coordination/gates.js";

interface LinkRow {
  blocker_ws: string;
  blocker_identifier: string;
  blocked_ws: string;
  blocked_identifier: string;
}

type GraphSource =
  | { own: { db: DatabaseSync; slug: string }; producerRepositoryId?: string | null }
  | { hub: DatabaseSync; blockerWs: string; blockedWs: string };

interface TicketNode {
  repository: string;
  identifier: string;
  parents: TicketNode[];
}

/** A repository can contain numbers from several prefixes. Scope every number
 * to the repository that owns it. Only legacy hub edges need a slug lookup. */
export function assertNoHubCycle(
  proposed: ReadonlyArray<readonly [string, string]>,
  source: GraphSource,
): void {
  if (!proposed.length) return;
  if ("hub" in source) {
    checkCycles(proposed, source, source.hub);
  } else if (!withHub(stapleHome(), false, hub => checkCycles(proposed, source, hub))) {
    checkCycles(proposed, source, null);
  }
}

function checkCycles(proposed: ReadonlyArray<readonly [string, string]>, source: GraphSource, hub: DatabaseSync | null) {
  const own = "own" in source ? source.own : undefined;
  const ownId = own && (readStoredRepositoryId(own.db) ?? `local:${own.slug}`);
  const repositories = new Map<string, string>();
  const legacyPaths = new Map<string, string>();
  if (hub) {
    // Hub registrations predating portable identities still participate in
    // legacy links. Only follow their paths for that exact slug.
    const rows = hub.prepare("SELECT * FROM workspaces").all() as Array<{
      slug: string; path: string; repository_id?: string | null;
    }>;
    for (const row of rows) {
      const id = row.repository_id ?? (row.slug === own?.slug ? ownId : undefined) ?? `local:${row.slug}`;
      repositories.set(row.slug, id);
      if (!row.repository_id) legacyPaths.set(id, row.path);
    }
  }
  const bySlug = (slug: string) => repositories.get(slug) ?? `local:${slug}`;
  const from = "hub" in source ? bySlug(source.blockerWs) : source.producerRepositoryId ?? ownId!;
  const to = "hub" in source ? bySlug(source.blockedWs) : ownId!;

  const nodes = new Map<string, TicketNode>();
  function node(repository: string, identifier: string): TicketNode {
    const key = JSON.stringify([repository, identifier]);
    let ticket = nodes.get(key);
    if (!ticket) {
      ticket = { repository, identifier, parents: [] };
      nodes.set(key, ticket);
    }
    return ticket;
  }
  if (hub) {
    for (const row of hub.prepare("SELECT * FROM cross_links ORDER BY id").all() as unknown as LinkRow[]) {
      node(bySlug(row.blocked_ws), row.blocked_identifier).parents.push(node(bySlug(row.blocker_ws), row.blocker_identifier));
    }
  }

  // Read each repository at most once, including the caller's uncommitted
  // changes. An unreadable clone cannot erase edges from other workspaces.
  const graphs = new Map<string, ReturnType<typeof readGraph> | null>();
  function graph(repository: string) {
    if (!graphs.has(repository)) {
      const legacyPath = legacyPaths.get(repository);
      const value = own && repository === ownId ? readGraph(own.db)
        : legacyPath ? readLegacyGraph(legacyPath)
        : hub && readRegistered(hub, "repository_id", repository, readGraph);
      graphs.set(repository, value);
    }
    return graphs.get(repository);
  }
  const loaded = new Set<string>();
  function load(repository: string) {
    if (loaded.has(repository)) return;
    loaded.add(repository);
    const data = graph(repository);
    if (!data) return;
    for (const row of data.local) {
      node(repository, row.consumer).parents.push(node(repository, row.producer));
    }
    for (const row of data.foreign) {
      const producer = graph(row.repository)?.names.get(row.id);
      if (!producer) continue;
      if ("hub" in source && row.repository === from && repository === to &&
          proposed.some(([a, b]) => a === producer && b === row.consumer)) {
        throw new StapleError("conflict", "This pair already has a start dependency in the consumer workspace.");
      }
      node(repository, row.consumer).parents.push(node(row.repository, producer));
    }
  }

  if ("hub" in source) load(to);
  for (const [a, b] of proposed) {
    const producer = node(from, a);
    const consumer = node(to, b);
    const previous = new Map<TicketNode, TicketNode>([[producer, consumer]]);
    const queue = [producer];
    for (const current of queue) {
      load(current.repository);
      for (const parent of current.parents) {
        if (parent === consumer) {
          const path = [producer, consumer];
          for (let step = current; step !== producer; step = previous.get(step)!) path.push(step);
          path.push(producer);
          const crosses = path.some(ticket => ticket.repository !== from);
          throw new StapleError("cycle", `Blocking relations cannot contain cycles: ${path.map(ticket => ticket.identifier).join(" blocks ")}${crosses ? " across repositories" : ""}`);
        }
        if (!previous.has(parent)) {
          previous.set(parent, current);
          queue.push(parent);
        }
      }
    }
  }
  return true;
}

function readLegacyGraph(path: string) {
  const db = openReadOnly(path);
  if (!db) return null;
  try {
    return readGraph(db);
  } catch {
    return null;
  } finally {
    db.close();
  }
}

function readGraph(db: DatabaseSync) {
  const names = new Map((db.prepare("SELECT id, identifier FROM issues").all() as Array<{ id: string; identifier: string }>)
    .map(row => [row.id, row.identifier]));
  const local = db.prepare(`SELECT b.identifier AS producer, d.identifier AS consumer
    FROM relations r JOIN issues b ON b.id = r.blocker_id JOIN issues d ON d.id = r.blocked_id
    WHERE r.type IN ${startGateSql}`).all() as Array<{ producer: string; consumer: string }>;
  const foreign = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'foreign_relations'").get()
    ? db.prepare(`SELECT i.identifier AS consumer, r.other_repository_id AS repository, r.other_issue_id AS id
        FROM foreign_relations r JOIN issues i ON i.id = r.local_issue_id WHERE r.type IN ${startGateSql}`).all() as
        Array<{ consumer: string; repository: string; id: string }>
    : [];
  return { names, local, foreign };
}
