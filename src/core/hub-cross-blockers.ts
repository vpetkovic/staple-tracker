import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../config/home.js";
import { RESOLVED_CATEGORIES, RESOLVED_STATUSES, StapleError } from "./types.js";
import { parseIdentifier } from "./ids.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import { readRegistered } from "./workspace-tickets.js";
import { openReadOnly, withHub } from "./hub-read.js";

/**
 * The hub's cross-repository blockers, read for the pickup and checkout paths of ONE
 * workspace.
 *
 * A workspace store reads these itself, so every surface that asks the resolver
 * (`queue next`, inbox, checkout, MCP, HTTP, runs) sees a link without remembering to
 * inject it. That is why this module touches the hub and the other workspace files
 * through read-only SQLite handles and nothing else: it does not import `Hub` or
 * `openWorkspace` (the store would then import itself through them), it never migrates or
 * re-stamps another workspace's file on a read, and it never creates a hub that is not
 * there. It reads the same facts `Hub.crossBlockersOf` reads, by the same rule: a blocker
 * resolves when its own workspace files its status under done or cancelled, and one this
 * machine cannot read holds the ticket.
 */
export interface HubCrossBlocker {
  identifier: string;
  workspace: string;
  /** Null when the blocker cannot be read here. */
  status: string | null;
  resolved: boolean;
  unresolvable: boolean;
  /** Why an unresolvable blocker cannot be read: its workspace is not here, or it has no such task. */
  missing: "workspace" | "task" | null;
}

interface LinkRow {
  blocker_ws: string;
  blocker_identifier: string;
  blocked_ws: string;
  blocked_identifier: string;
}

/** Is this status finished, by the workspace's own category when it has one? */
function isResolved(status: string, category: string | null): boolean {
  if (category !== null) return (RESOLVED_CATEGORIES as readonly string[]).includes(category);
  return (RESOLVED_STATUSES as readonly string[]).includes(status);
}

/** `identifier -> {status, category}` for the named issues of one workspace file. */
function statusesIn(db: DatabaseSync, identifiers: readonly string[]): Map<string, { status: string; category: string | null }> {
  const marks = identifiers.map(() => "?").join(",");
  const categorized =
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workspace_statuses'").get() !== undefined;
  const rows = db
    .prepare(
      categorized
        ? `SELECT i.identifier, i.status, s.category FROM issues i
             LEFT JOIN workspace_statuses s ON s.id = i.status WHERE i.identifier IN (${marks})`
        : `SELECT identifier, status, NULL AS category FROM issues WHERE identifier IN (${marks})`,
    )
    .all(...identifiers) as Array<{ identifier: string; status: string; category: string | null }>;
  return new Map(rows.map((row) => [row.identifier, { status: row.status, category: row.category }]));
}

function workspacePath(hub: DatabaseSync, slug: string): string | null {
  const row = hub.prepare("SELECT path FROM workspaces WHERE slug = ?").get(slug) as { path: string } | undefined;
  return row?.path ?? null;
}

/**
 * Every cross-repository blocker of every issue in workspace `slug`, keyed by the blocked
 * identifier. Empty when there is no hub, or no link ends in this workspace. Each blocker
 * workspace is opened once, however many links name it.
 */
export function readCrossBlockers(slug: string, home: string = stapleHome()): Map<string, HubCrossBlocker[]> {
  const out = new Map<string, HubCrossBlocker[]>();
  return withHub(home, out, (hub) => {
    const links = hub
      .prepare("SELECT * FROM cross_links WHERE blocked_ws = ? ORDER BY id")
      .all(slug) as unknown as LinkRow[];
    if (links.length === 0) return out;
    const statuses = new Map<string, Map<string, { status: string; category: string | null }> | null>();
    for (const blockerWs of new Set(links.map((link) => link.blocker_ws))) {
      const path = workspacePath(hub, blockerWs);
      const db = path === null ? null : openReadOnly(path);
      if (db === null) {
        statuses.set(blockerWs, null);
        continue;
      }
      try {
        const named = links.filter((link) => link.blocker_ws === blockerWs).map((link) => link.blocker_identifier);
        statuses.set(blockerWs, statusesIn(db, named));
      } catch {
        statuses.set(blockerWs, null);
      } finally {
        db.close();
      }
    }
    for (const link of links) {
      const inWorkspace = statuses.get(link.blocker_ws) ?? null;
      const read = inWorkspace?.get(link.blocker_identifier) ?? null;
      const status = read?.status ?? null;
      const blocker: HubCrossBlocker = {
        identifier: link.blocker_identifier,
        workspace: link.blocker_ws,
        status,
        resolved: read !== null && isResolved(read.status, read.category),
        unresolvable: status === null,
        missing: inWorkspace === null ? "workspace" : status === null ? "task" : null,
      };
      out.set(link.blocked_identifier, [...(out.get(link.blocked_identifier) ?? []), blocker]);
    }
    return out;
  });
}

/** The blockers that still hold a ticket: unresolved, or not readable on this machine. */
export function holdingCrossBlockers<T extends { resolved: boolean; unresolvable: boolean }>(blockers: readonly T[]): T[] {
  return blockers.filter((blocker) => !blocker.resolved || blocker.unresolvable);
}

/** One blocker as a sentence names it: `APP-3 in app`, and why it cannot be resolved when it cannot. */
export function describeCrossBlocker(blocker: { identifier: string; workspace?: string; unresolvable: boolean }): string {
  const where = blocker.workspace ? `${blocker.identifier} in ${blocker.workspace}` : blocker.identifier;
  return blocker.unresolvable ? `${where} (cannot be resolved on this machine)` : where;
}

interface LocalGraph {
  db: DatabaseSync;
  prefix: string;
}

/** Walk upstream from each producer. Only workspaces on that path need opening.
 * Legacy hub links use numbers. A portable edge joins the walk at the current
 * number of its UUID, never the number cached when it was first written. */
export function assertNoHubCycle(
  proposed: ReadonlyArray<readonly [string, string]>,
  options: { own?: LocalGraph; hub?: DatabaseSync } = {},
): void {
  if (!proposed.length) return;
  const { own } = options;
  const check = (hub: DatabaseSync | null) => {
    const parents = new Map<string, string[]>();
    const add = (consumer: string, producer: string) => {
      const list = parents.get(consumer) ?? [];
      list.push(producer);
      parents.set(consumer, list);
    };
    if (hub) {
      for (const row of hub.prepare("SELECT * FROM cross_links ORDER BY id").all() as unknown as LinkRow[]) {
        add(row.blocked_identifier, row.blocker_identifier);
      }
    }

    const loaded = new Set<string>();
    const ownId = own && readStoredRepositoryId(own.db);
    const names = new Map<string, Map<string, string>>();
    function producerName(repository: string, id: string) {
      if (!names.has(repository)) {
        const read = (db: DatabaseSync) => new Map(
          (db.prepare("SELECT id, identifier FROM issues").all() as Array<{ id: string; identifier: string }>).map(row => [row.id, row.identifier]),
        );
        const found = own && ownId === repository ? read(own.db) : hub && readRegistered(hub, "repository_id", repository, read);
        names.set(repository, found ?? new Map());
      }
      return names.get(repository)?.get(id);
    }
    const load = (identifier: string) => {
      const prefix = parseIdentifier(identifier.split("+")[0]!)?.prefix;
      if (!prefix || loaded.has(prefix)) return;
      loaded.add(prefix);
      const read = (db: DatabaseSync) => {
        const local = db.prepare(`SELECT b.identifier AS producer, d.identifier AS consumer
          FROM relations r JOIN issues b ON b.id = r.blocker_id JOIN issues d ON d.id = r.blocked_id
          WHERE r.type IN ('blocks', 'contract')`).all() as Array<{ producer: string; consumer: string }>;
        for (const row of local) add(row.consumer, row.producer);
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'foreign_relations'").get()) return;
        const foreign = db.prepare(`SELECT i.identifier AS consumer, r.other_repository_id AS repository, r.other_issue_id AS id
          FROM foreign_relations r JOIN issues i ON i.id = r.local_issue_id WHERE r.type IN ('blocks', 'contract')`).all() as
          Array<{ consumer: string; repository: string; id: string }>;
        for (const row of foreign) {
          const producer = producerName(row.repository, row.id);
          if (!producer) continue;
          if (options.hub && proposed.some(([from, to]) => from === producer && to === row.consumer)) {
            throw new StapleError("conflict", "This pair already has a start dependency in the consumer workspace.");
          }
          add(row.consumer, producer);
        }
      };
      if (own?.prefix === prefix) read(own.db);
      else if (hub) readRegistered(hub, "prefix", prefix, read);
    };

    for (const [producer, consumer] of proposed) {
      if (options.hub) load(consumer);
      const previous = new Map<string, string>([[producer, consumer]]);
      const queue = [producer];
      for (const current of queue) {
        load(current);
        for (const parent of parents.get(current) ?? []) {
          if (parent === consumer) {
            const path = [producer, consumer];
            for (let step = current; step !== producer; step = previous.get(step)!) path.push(step);
            path.push(producer);
            const crosses = new Set(path.map(id => id.split("-")[0])).size > 1;
            throw new StapleError("cycle", `Blocking relations cannot contain cycles: ${path.join(" blocks ")}${crosses ? " across repositories" : ""}`);
          }
          if (!previous.has(parent)) {
            previous.set(parent, current);
            queue.push(parent);
          }
        }
      }
    }
    return true;
  };
  if (options.hub) check(options.hub);
  else if (!withHub(stapleHome(), false, check)) check(null);
}
