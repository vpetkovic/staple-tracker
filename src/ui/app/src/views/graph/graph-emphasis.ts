import { edgeKey, lineageFrom, type LineageIndex } from "@/lib/graph-lineage";
import { isResolved, type CanvasNode } from "./graph-clusters";
import type { GraphDepth, GraphEmphasisState, GraphNodePresentation } from "./graph-contract";
import { emphasisFor, type Emphasis, type PlanningMode } from "./graph-planning";

export interface TraceGraph {
  /** Parents precede their contents, as required by React Flow. */
  nodes: readonly CanvasNode[];
  parentOf: ReadonlyMap<string, string>;
  links: readonly { from: string; to: string }[];
  index: LineageIndex;
  lookup?: TraceLookup;
}

export type GraphPointer = { node: string } | { edge: number };
export interface GraphQuestion {
  pointer?: GraphPointer | null;
  keyboard?: string | null;
  selected?: string | null;
  /** Connections marks its subject at rest, without asking for its lineage. */
  focal?: string | null;
  mode?: PlanningMode;
  ready?: Set<string> | null;
  path?: Emphasis | null;
}

export type Presentation = Required<Omit<GraphNodePresentation, "lod">>;
export interface GraphEmphasis {
  active: boolean;
  litNodes: ReadonlySet<string>;
  litEdges: ReadonlySet<number>;
  ready: ReadonlySet<string> | null;
  node: (id: string) => Presentation;
  edge: (i: number) => GraphEmphasisState;
  /** Materialize complete semantic snapshots only for consumers that request them. */
  readonly nodes: Map<string, Presentation>;
  readonly edges: GraphEmphasisState[];
}

export type TraceLookup = ReturnType<typeof traceLookup>;

/** Built once per payload, shared by pointer traces and the selection inspector. */
export function traceLookup(
  { nodes, links, parentOf }: Pick<TraceGraph, "nodes" | "links" | "parentOf">,
  nodeMap: ReadonlyMap<string, CanvasNode> = new Map(nodes.map((node) => [node.id, node])),
) {
  const children = new Map<string, string[]>();
  const depth = new Map<string, GraphDepth>();
  for (const { id } of nodes) {
    const parent = parentOf.get(id);
    if (!parent) continue;
    depth.set(id, depth.has(parent) ? 2 : 1);
    const list = children.get(parent);
    if (list) list.push(id);
    else children.set(parent, [id]);
  }
  const edgeIndices = new Map<string, number[]>();
  links.forEach(({ from, to }, i) => {
    const key = edgeKey(from, to);
    const indices = edgeIndices.get(key);
    if (indices) indices.push(i);
    else edgeIndices.set(key, [i]);
  });
  return { nodeMap, children, depth, edgeIndices };
}

export function membersOf({ children }: TraceLookup, id: string) {
  const members = new Set([id]);
  for (const member of members) {
    for (const child of children.get(member) ?? []) members.add(child);
  }
  return members;
}

function containerTrace(index: LineageIndex, lookup: TraceLookup, id: string): Emphasis {
  const members = membersOf(lookup, id);
  const nodes = new Set(members);
  const edges = new Set<string>();
  for (const member of members) {
    for (const from of index.blockers.get(member) ?? []) {
      nodes.add(from);
      edges.add(edgeKey(from, member));
    }
    for (const to of index.dependents.get(member) ?? []) {
      nodes.add(to);
      edges.add(edgeKey(member, to));
    }
  }
  return { nodes, edges };
}

/** One chain at a time. Rings, Ready and ticket facts are orthogonal to its strength. */
export function graphEmphasis(graph: TraceGraph, question: GraphQuestion): GraphEmphasis {
  const { nodes, links, index, parentOf } = graph;
  const lookup = graph.lookup ?? traceLookup(graph);
  const { nodeMap, edgeIndices, depth } = lookup;
  const valid = (id?: string | null) => id && nodeMap.has(id) ? id : null;
  const { pointer, mode = "off" } = question;
  const selected = valid(question.selected);
  const marked = selected ?? valid(question.focal);
  const hover = pointer && "node" in pointer ? valid(pointer.node) : null;
  const header = hover && nodeMap.get(hover)?.kind === "container" ? hover : null;
  const edgeIndex = pointer && "edge" in pointer ? pointer.edge : -1;
  const edge = links[edgeIndex];
  const origin = edge ? null : (header ? null : hover) ?? valid(question.keyboard);
  const trace = (id: string) => nodeMap.get(id)?.kind === "container" ? containerTrace(index, lookup, id) : lineageFrom(index, id);
  const hoverLineage = edge ? { nodes: new Set([edge.from, edge.to]), edges: new Set<string>() }
    : origin ? trace(origin) : null;
  const active = emphasisFor({
    hoverLineage,
    selectionLineage: !hoverLineage && selected ? trace(selected) : null,
    mode, frontierSet: question.ready ?? null, pathChain: question.path ?? null,
  });
  const ready = mode === "frontier" ? question.ready ?? null : null;
  const litNodes = new Set(active?.nodes);
  if (marked) litNodes.add(marked);
  if (header) litNodes.add(header);
  // Set iteration also visits newly added ancestors. Never mutate cached lineage.
  if (active) for (const id of litNodes) {
    const parent = parentOf.get(id);
    if (parent) litNodes.add(parent);
  }
  const litEdges = new Set<number>();
  if (edge) litEdges.add(edgeIndex);
  else if (active) for (const key of active.edges) {
    for (const i of edgeIndices.get(key) ?? []) litEdges.add(i);
  }
  const background = active ? "dim" : "rest";
  const nodeState = (id: string): Presentation => {
    const node = nodeMap.get(id)!;
    const task = node.kind === "task" ? node.task : undefined;
    return {
      emphasis: id === origin || id === header ? "origin" : litNodes.has(id) ? "lit" : background,
      selected: id === marked, depth: depth.get(id) ?? 0, ready: !!ready?.has(id),
      done: isResolved(node.kind === "task" ? node.task.status : node.epic.status),
      outside: !!task?.outside, planned: !!task?.planned,
    };
  };
  const edgeState = (i: number): GraphEmphasisState => i === edgeIndex ? "origin" : litEdges.has(i) ? "lit" : background;
  let allNodes: Map<string, Presentation> | undefined;
  let allEdges: GraphEmphasisState[] | undefined;
  return {
    active: !!active, litNodes, litEdges, ready, node: nodeState, edge: edgeState,
    get nodes() { return allNodes ??= new Map(nodes.map(({ id }) => [id, nodeState(id)])); },
    get edges() { return allEdges ??= links.map((_, i) => edgeState(i)); },
  };
}
