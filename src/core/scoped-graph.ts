/**
 * THE GRAPH OF ONE RECORD: a feature's or a milestone's Map, and a ticket's neighbourhood.
 *
 * `/api/graph` answers the whole graph. With a root it answers the part a record page draws
 * (design/web-ui.md, Graph): the root's work, the planned rows of its plans that are not tickets
 * yet, and whatever outside that work is one edge away, marked as outside so the page can draw
 * it dimmed. Read only while the unified workflow is on; off, the route ignores the root.
 *
 * What is in scope:
 *   - a feature (an epic or an idea): the record and everything beneath it;
 *   - a milestone: its members and everything beneath each (the milestone itself is the page);
 *   - any other ticket: the ticket and everything beneath it.
 *
 * A planned row is a breakdown row of an in-scope plan record whose scaffolded task does not
 * exist yet. It is drawn inside its record's box, joined to the rows (or tickets) it depends on.
 * Every edge is a Blocks edge: typed edges come with the coordination layer, and none is invented.
 *
 * `scopeGraph` is pure over the full graph and the facts `scopeFactsOf` reads from the root's
 * workspace, so it is the same on one workspace and on All workspaces, where the full graph is
 * the hub's (parents included, so boxes are drawn there too).
 */
import { planRowsByRecord } from "./plan-rows.js";
import { scaffoldTaskId } from "./plan-provenance.js";
import { IDEA_KIND, PROMOTED_KIND } from "./plan.js";
import { MILESTONE_KIND } from "./milestones.js";
import type { WorkspaceStore } from "./store.js";

/** A node of the graph payload. `outside` and `planned` appear only on a scoped read. */
export interface GraphPayloadNode {
  id: string;
  workspace: string;
  title: string;
  status: string;
  kind: string;
  parent: string | null;
  /** One edge away from the scope, not in it: drawn dimmed, with a dashed border. */
  outside?: true;
  /** A breakdown row that is not a ticket yet: drawn with a dashed border and a hollow ring. */
  planned?: true;
  /** A planned row's estimate as written ("2d"), or null. */
  estimate?: string | null;
}

export interface GraphPayloadEdge {
  from: string;
  to: string;
  cross: boolean;
  /** What the edge holds. Only `blocks` exists today. */
  kind?: "blocks";
  /** The edge comes from a breakdown row's depends-on, not from a relation. */
  planned?: true;
}

export type GraphScopeKind = "feature" | "milestone" | "ticket";

export interface GraphScopeInfo {
  /** The root's identifier as the graph names it. */
  root: string;
  workspace: string;
  kind: GraphScopeKind;
  title: string;
}

export interface ScopedGraph {
  nodes: GraphPayloadNode[];
  edges: GraphPayloadEdge[];
  scope: GraphScopeInfo;
}

/** A plan record's breakdown, each row with the identifier of its scaffolded ticket, or null. */
export interface PlannedRecord {
  identifier: string;
  rows: Array<{ key: string; title: string; estimate: string | null; dependsOn: string[]; task: string | null }>;
}

/** What `scopeGraph` reads from the root's workspace beyond the full graph. */
export interface ScopeFacts {
  scope: GraphScopeInfo;
  /** Where the scope starts: the root, or a milestone's members. */
  seeds: string[];
  /** The workspace's ideas, which the full graph leaves out: an unscaffolded sub-feature is one. */
  ideas: GraphPayloadNode[];
  /** Every plan record of the workspace that has a breakdown. */
  records: PlannedRecord[];
}

/** A planned row's node id: its record and its key, `APP-3/U4`. Never an identifier. */
export function plannedNodeId(record: string, key: string): string {
  return `${record}/${key}`;
}

/** The kind of scope a root of this kind opens. */
export function scopeKindOf(kind: string): GraphScopeKind {
  if (kind === MILESTONE_KIND) return "milestone";
  if (kind === IDEA_KIND || kind === PROMOTED_KIND) return "feature";
  return "ticket";
}

/**
 * What the scope needs from the root's workspace, in a fixed number of reads: the root, its
 * members when it is a milestone, the workspace's ideas and its breakdown rows.
 */
export function scopeFactsOf(store: WorkspaceStore, workspace: string, ref: string): ScopeFacts {
  return store.readScope(() => {
    const root = store.getIssue(ref);
    const kind = scopeKindOf(root.kind);
    const seeds = kind === "milestone" ? store.milestones().get(root.identifier).members.map((member) => member.identifier) : [root.identifier];
    const rows = store.db
      .prepare("SELECT id, identifier, title, status, kind, parent_id, plan_maturity FROM issues WHERE kind = ? OR plan_maturity IS NOT NULL")
      .all(IDEA_KIND) as Array<{ id: string; identifier: string; title: string; status: string; kind: string; parent_id: string | null; plan_maturity: string | null }>;
    const parentIds = [...new Set(rows.map((row) => row.parent_id).filter((id): id is string => id !== null))];
    const identifierOf = new Map<string, string>();
    for (const row of rows) identifierOf.set(row.id, row.identifier);
    const missing = parentIds.filter((id) => !identifierOf.has(id));
    for (let at = 0; at < missing.length; at += 500) {
      const chunk = missing.slice(at, at + 500);
      for (const row of store.db.prepare(`SELECT id, identifier FROM issues WHERE id IN (${chunk.map(() => "?").join(",")})`).all(...chunk) as Array<{ id: string; identifier: string }>) {
        identifierOf.set(row.id, row.identifier);
      }
    }
    // A dropped idea is off the boards: not a sub-feature the Map draws.
    const ideas = rows
      .filter((row) => row.kind === IDEA_KIND && row.plan_maturity !== "dropped")
      .map((row): GraphPayloadNode => ({
        id: row.identifier,
        workspace,
        title: row.title,
        status: row.status,
        kind: row.kind,
        parent: row.parent_id ? (identifierOf.get(row.parent_id) ?? null) : null,
      }));
    const breakdowns = planRowsByRecord(store.db);
    const records: PlannedRecord[] = [];
    const taskIds: string[] = [];
    for (const row of rows) {
      if (row.plan_maturity === null || row.plan_maturity === "dropped") continue;
      for (const planRow of breakdowns.get(row.id) ?? []) taskIds.push(scaffoldTaskId(row.id, planRow.id));
    }
    const tasks = new Map<string, string>();
    for (let at = 0; at < taskIds.length; at += 500) {
      const chunk = taskIds.slice(at, at + 500);
      for (const row of store.db.prepare(`SELECT id, identifier FROM issues WHERE id IN (${chunk.map(() => "?").join(",")})`).all(...chunk) as Array<{ id: string; identifier: string }>) {
        tasks.set(row.id, row.identifier);
      }
    }
    for (const row of rows) {
      if (row.plan_maturity === null || row.plan_maturity === "dropped") continue;
      const breakdown = breakdowns.get(row.id) ?? [];
      if (breakdown.length === 0) continue;
      records.push({
        identifier: row.identifier,
        rows: breakdown.map((planRow) => ({
          key: planRow.key,
          title: planRow.title,
          estimate: planRow.estimate ?? null,
          dependsOn: [...planRow.dependsOn],
          task: tasks.get(scaffoldTaskId(row.id, planRow.id)) ?? null,
        })),
      });
    }
    return { scope: { root: root.identifier, workspace, kind, title: root.title }, seeds, ideas, records };
  });
}

/** The scoped graph: the scope's nodes and edges, its planned rows, and the outside one edge away. */
export function scopeGraph(full: { nodes: readonly GraphPayloadNode[]; edges: readonly GraphPayloadEdge[] }, facts: ScopeFacts): ScopedGraph {
  const { scope } = facts;
  const byId = new Map<string, GraphPayloadNode>();
  for (const node of full.nodes) byId.set(node.id, node);
  for (const idea of facts.ideas) if (!byId.has(idea.id)) byId.set(idea.id, idea);

  // Parents never span workspaces, so the tree is the root workspace's.
  const children = new Map<string, string[]>();
  for (const node of byId.values()) {
    if (node.workspace !== scope.workspace || node.parent === null) continue;
    const list = children.get(node.parent) ?? [];
    list.push(node.id);
    children.set(node.parent, list);
  }

  const inScope = new Set<string>();
  const walk = [...facts.seeds.filter((id) => byId.has(id))];
  while (walk.length > 0) {
    const id = walk.pop()!;
    if (inScope.has(id)) continue;
    inScope.add(id);
    for (const child of children.get(id) ?? []) walk.push(child);
  }

  const nodes: GraphPayloadNode[] = [];
  for (const node of byId.values()) {
    if (!inScope.has(node.id)) continue;
    nodes.push({ ...node, parent: node.parent !== null && inScope.has(node.parent) ? node.parent : null });
  }

  const edges: GraphPayloadEdge[] = [];
  const outside = new Map<string, GraphPayloadNode>();
  for (const edge of full.edges) {
    const from = inScope.has(edge.from);
    const to = inScope.has(edge.to);
    if (!from && !to) continue;
    const far = from ? edge.to : edge.from;
    if (!(from && to)) {
      const node = byId.get(far);
      if (!node) continue;
      if (!outside.has(far)) outside.set(far, { ...node, parent: null, outside: true });
    }
    edges.push({ from: edge.from, to: edge.to, cross: edge.cross, kind: "blocks" });
  }

  const drawnEnd = (id: string): boolean => {
    if (inScope.has(id) || outside.has(id) || id.includes("/")) return true;
    const node = byId.get(id);
    if (!node) return false;
    outside.set(id, { ...node, parent: null, outside: true });
    return true;
  };
  for (const record of facts.records) {
    if (!inScope.has(record.identifier)) continue;
    const idOf = new Map(record.rows.map((row) => [row.key, row.task ?? plannedNodeId(record.identifier, row.key)]));
    for (const row of record.rows) {
      if (row.task !== null) continue;
      nodes.push({
        id: plannedNodeId(record.identifier, row.key),
        workspace: scope.workspace,
        title: row.title,
        status: "backlog",
        kind: "task",
        parent: record.identifier,
        planned: true,
        estimate: row.estimate,
      });
    }
    for (const row of record.rows) {
      for (const key of row.dependsOn) {
        const from = idOf.get(key);
        if (from === undefined) continue;
        const dep = record.rows.find((candidate) => candidate.key === key)!;
        // Two tickets already carry the relation the scaffold made; only a planned end is new here.
        if (dep.task !== null && row.task !== null) continue;
        const to = idOf.get(row.key)!;
        // A scaffolded end that has left the scope is outside, like any other; one that is gone is no edge.
        if (!drawnEnd(from) || !drawnEnd(to)) continue;
        edges.push({ from, to, cross: false, kind: "blocks", planned: true });
      }
    }
  }

  nodes.push(...outside.values());
  return { nodes, edges, scope };
}
