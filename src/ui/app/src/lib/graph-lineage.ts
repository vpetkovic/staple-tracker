/**
 * "What is this ticket actually connected to?" — G1 (STA-54), as a pure function.
 *
 * The graph view's job at fifty tickets is not to draw every arrow; it is to answer one
 * question about ONE ticket — what has to land before it, and what is waiting on it —
 * and to make everything else get out of the way. That answer is a set-of-ids problem,
 * not a drawing problem, so it lives here with no React and no SVG and no canvas in
 * sight. G2 replaces the entire renderer underneath it and this file does not move.
 *
 * IT TAKES A STRUCTURAL EDGE, NOT `GraphEdge`. `{ from, to }` is the whole input. The
 * wire type is assignable to it, so callers pass `graph.edges` unchanged — but this file
 * imports nothing, which is what lets it be tested with a plain relative import (there is
 * no vitest config at the repo root, so the app's `@` alias does not exist at test time).
 *
 * CROSS-WORKSPACE EDGES NEED NO SPECIAL CASE, and that is deliberate rather than
 * overlooked. The hub flattens every workspace into one id space before the graph ever
 * reaches the browser, so a cross edge is an ordinary edge whose ends happen to live in
 * different files. `cross` is a rendering fact (dashed vs solid); treating it as a
 * traversal fact would silently amputate exactly the dependencies a hub view exists to
 * show. Any future "same workspace only" mode belongs in the caller's edge list, not here.
 */

/** The only shape this module needs. `GraphEdge` is structurally assignable. */
export interface LineageEdge {
  from: string;
  to: string;
}

/**
 * Adjacency, built once per graph payload.
 *
 * Exists so hovering is cheap. Rebuilding two Maps on every pointer move would be O(E)
 * per mouse event for an answer that cannot have changed — the edges are the same edges.
 * G2 memoizes this on the graph data and walks it per hover; `lineageOf` below is the
 * same thing for callers that only ask once.
 */
export interface LineageIndex {
  /** node -> nodes that block it (walk this to go upstream). */
  blockers: Map<string, string[]>;
  /** node -> nodes it blocks (walk this to go downstream). */
  dependents: Map<string, string[]>;
}

/**
 * The answer, as sets of ids. Everything not in `nodes`/`edges` is what the view dims.
 *
 * `ancestors` and `descendants` are kept separate from `nodes` even though the view only
 * uses the union: "upstream of me" and "downstream of me" are different sentences to a
 * human reading a plan, and G4's path/frontier modes need them apart. Splitting them
 * later would mean re-deriving what this walk already knew.
 */
export interface Lineage {
  focus: string;
  /** Transitive blockers. Contains `focus` only if `focus` sits on a cycle. */
  ancestors: Set<string>;
  /** Transitive dependents. Contains `focus` only if `focus` sits on a cycle. */
  descendants: Set<string>;
  /** `focus` ∪ ancestors ∪ descendants — every node that stays lit. */
  nodes: Set<string>;
  /** Every edge that stays lit, keyed by `edgeKey`. */
  edges: Set<string>;
}

/**
 * A stable key for an edge.
 *
 * NUL-joined rather than `${from}->${to}` because a task identifier is user-supplied
 * text in principle, and "A->B" plus "C" must never collide with "A" plus "B->C". The
 * key is deliberately NOT the edge's array index: a graph can carry the same dependency
 * twice (same pair, different rows), and both copies should light or dim together.
 */
export function edgeKey(from: string, to: string): string {
  return `${from}\u0000${to}`;
}

function push(map: Map<string, string[]>, key: string, value: string): void {
  const bucket = map.get(key);
  if (bucket) bucket.push(value);
  else map.set(key, [value]);
}

export function buildLineageIndex(edges: readonly LineageEdge[]): LineageIndex {
  const blockers = new Map<string, string[]>();
  const dependents = new Map<string, string[]>();
  for (const edge of edges) {
    // from BLOCKS to — so `to`'s blocker is `from`, and `from`'s dependent is `to`.
    push(blockers, edge.to, edge.from);
    push(dependents, edge.from, edge.to);
  }
  return { blockers, dependents };
}

/**
 * Breadth-first reachability with a visited set.
 *
 * The visited set is the cycle guard. The store rejects dependency cycles at write time,
 * so this should never matter — but "should never" is not "cannot", and a corrupt or
 * hand-edited DB must render a confusing graph rather than lock up the tab. The old SVG
 * layout took the same position with its pass cap; this is the same promise, kept the
 * same way, for the traversal that replaced it.
 */
// The canvas memoizes the index by structural signature. Keep a bounded working
// set per index so visiting a long chain cannot retain a quadratic number of sets.
const histories = new WeakMap<LineageIndex, Map<string, Lineage>>();

function reach(adjacency: Map<string, string[]>, start: string, upstream: boolean, result: Lineage): void {
  const seen = upstream ? result.ancestors : result.descendants;
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]!;
    const adjacent = adjacency.get(current);
    if (!adjacent) continue;
    for (const next of adjacent) {
      // Every traversed edge is on this side of the focus, including secondary
      // paths to already visited nodes. Cousins are never traversed.
      result.edges.add(upstream ? edgeKey(next, current) : edgeKey(current, next));
      if (seen.has(next)) continue;
      seen.add(next);
      result.nodes.add(next);
      if (next !== start) queue.push(next);
    }
  }
}

/** The result belongs to the index. Callers treat the sets as immutable. */
export function lineageFrom(index: LineageIndex, focusId: string): Lineage {
  let cache = histories.get(index);
  if (!cache) histories.set(index, cache = new Map());
  const hit = cache.get(focusId);
  if (hit) return hit;
  const result: Lineage = {
    focus: focusId, ancestors: new Set(), descendants: new Set(),
    nodes: new Set([focusId]), edges: new Set(),
  };
  reach(index.blockers, focusId, true, result);
  reach(index.dependents, focusId, false, result);
  if (cache.size >= 32) cache.delete(cache.keys().next().value!);
  cache.set(focusId, result);
  return result;
}

/**
 * One-shot convenience: build the index and walk it.
 *
 * Correct everywhere, wasteful in a hover handler — that is what `buildLineageIndex` +
 * `lineageFrom` are for. A focus id that appears in no edge is not an error: an isolated
 * ticket's lineage is itself, which dims the whole rest of the board, which is the true
 * and useful answer.
 */
export function lineageOf(edges: readonly LineageEdge[], focusId: string): Lineage {
  return lineageFrom(buildLineageIndex(edges), focusId);
}
