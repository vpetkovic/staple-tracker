import { describe, expect, it } from "vitest";
import { buildLineageIndex } from "@/lib/graph-lineage";
import type { GraphNode } from "@/lib/types";
import { canvasRenderer, expandedCanvasShape, selectionInfo } from "./graph-canvas";
import { graphEmphasis, traceLookup, type GraphQuestion } from "./graph-emphasis";

const task = (id: string, parent: string | null = null): GraphNode => ({ id, title: id, workspace: "test", parent, status: "todo" });
const link = (from: string, to: string) => ({ from, to, cross: false });
const shape = expandedCanvasShape([
  task("P"), task("Q", "P"), task("A", "Q"), task("B", "P"), task("C"), task("D"),
  { ...task("E"), status: "done", outside: true, planned: true },
], [link("A", "B"), link("B", "C"), link("C", "D")]);
const graph = { ...shape, parentOf: shape.containment.parentOf, index: buildLineageIndex(shape.links) };
const ask = (input: GraphQuestion) => graphEmphasis(graph, input);

describe("one graph question", () => {
  it("ignores a stale subject and marks the Connections ticket without a trace", () => {
    const result = ask({ pointer: { node: "gone" }, selected: "gone", focal: "epic:P" });
    expect(result.nodes.get("epic:P")).toMatchObject({ selected: true, emphasis: "lit" });
    expect(result.nodes.get("A")).toMatchObject({ depth: 2, emphasis: "rest" });
    expect(result.edges).toEqual(["rest", "rest", "rest"]);
  });
  it("previews only the arrow and its ends while preserving selection, marks and facts", () => {
    const result = ask({ selected: "E", pointer: { edge: 1 }, mode: "frontier", ready: new Set(["A"]) });
    expect(result.nodes.get("E")).toMatchObject({ selected: true, emphasis: "lit", outside: true, done: true, planned: true });
    expect(result.nodes.get("A")).toMatchObject({ ready: true, emphasis: "dim" });
    expect(result.nodes.get("B")!.emphasis).toBe("lit");
    expect(result.nodes.get("C")!.emphasis).toBe("lit");
    expect(result.edges).toEqual(["dim", "origin", "dim"]);
  });
  it("points only at a header and selects its subtree through the boundary", () => {
    const hover = ask({ pointer: { node: "epic:P" } });
    expect(hover.nodes.get("epic:P")!.emphasis).toBe("origin");
    expect(hover.nodes.get("A")!.emphasis).toBe("rest");
    const pinned = ask({ selected: "epic:P" });
    expect(pinned.nodes.get("epic:P")!.emphasis).toBe("lit");
    expect(pinned.nodes.get("A")!.emphasis).toBe("lit");
    expect(pinned.nodes.get("D")!.emphasis).toBe("dim");
    expect(pinned.edges).toEqual(["lit", "lit", "dim"]);
    expect(selectionInfo(shape, "epic:P", false)?.waitingOn.map((item) => item.nodeId)).toEqual(["C"]);
  });
  it("restores selection first, then Frontier, when the pointer leaves", () => {
    const mode = { mode: "frontier" as const, ready: new Set(["A"]) };
    const selected = { ...mode, selected: "B" };
    const preview = ask({ ...selected, pointer: { node: "E" } });
    expect(preview.nodes.get("B")).toMatchObject({ selected: true, emphasis: "lit" });
    expect(preview.nodes.get("A")).toMatchObject({ ready: true, emphasis: "dim" });
    expect(ask(selected).edges).toEqual(["lit", "lit", "lit"]);
    expect(ask(mode).nodes.get("B")!.emphasis).toBe("dim");
  });
  it("replaces only a dragged node while its incident edges stay connected", () => {
    const render = canvasRenderer({ ...shape, positions: {}, sizes: {}, showWorkspace: false, onExpand() {}, onCollapse() {} }, shape.links, "legacy");
    const before = render(ask({}), "near", null);
    const after = render(ask({}), "near", null, { B: { x: 60, y: 80 } });
    expect(after.nodes.filter((node, i) => node !== before.nodes[i]).map((node) => node.id)).toEqual(["B"]);
    expect(after.nodes.find((node) => node.id === "B")?.position).toEqual({ x: 60, y: 80 });
    expect(after.edges).toBe(before.edges);
  });
  it("keeps every unchanged node and edge by identity across previews", () => {
    const render = canvasRenderer({ ...shape, positions: {}, sizes: {}, showWorkspace: false, onExpand() {}, onCollapse() {} }, shape.links, "legacy");
    const a = render(ask({ pointer: { node: "A" } }), "near", null);
    const b = render(ask({ pointer: { node: "B" } }), "near", null);
    expect(a.edges).toBe(b.edges);
    expect(a.nodes.filter((node, i) => node !== b.nodes[i]).map((node) => node.id)).toEqual(["A", "B"]);
    const c = render(ask({ pointer: { edge: 0 } }), "near", null);
    const d = render(ask({ pointer: { edge: 1 } }), "near", null);
    expect(d.edges[2]).toBe(c.edges[2]);
    expect(d.edges[0]).not.toBe(c.edges[0]);
  });
});

it("indexes 1,000 cards and 3,000 arrows and changes hover within 15ms", () => {
  const nodes = Array.from({ length: 1000 }, (_, i) => ({ kind: "task" as const, id: String(i), task: task(String(i)) }));
  const links = Array.from({ length: 3000 }, (_, i) => link(String(i % 1000), String((i + 1 + Math.floor(i / 1000)) % 1000)));
  const samples = Array.from({ length: 7 }, () => {
    const start = performance.now();
    const input = { nodes, links, parentOf: new Map<string, string>(), index: buildLineageIndex(links) };
    const graph = { ...input, lookup: traceLookup(input) };
    const a = graphEmphasis(graph, { pointer: { node: "1" } });
    const b = graphEmphasis(graph, { pointer: { node: "502" } });
    const lit = a.edges.filter((state) => state === "lit");
    const origin = b.nodes.get("502")?.emphasis;
    const elapsed = performance.now() - start;
    expect(lit).toHaveLength(3000);
    expect(origin).toBe("origin");
    return elapsed;
  });
  expect(samples.sort((a, b) => a - b)[3]).toBeLessThan(15);
});

it("leaves unrelated cards and paths at rest when the frame dims 1,500 cards and 4,500 paths", () => {
  const tasks = Array.from({ length: 1500 }, (_, i) => task(String(i)));
  // Independent groups of ten, three links per card.
  const links = tasks.flatMap(({ id }, i) => [1, 2, 3].map((step) => link(id, String(i - i % 10 + (i + step) % 10))));
  const shape = expandedCanvasShape(tasks, links);
  const graph = { ...shape, parentOf: shape.containment.parentOf, index: buildLineageIndex(shape.links) };
  const render = canvasRenderer({ ...shape, positions: {}, sizes: {}, showWorkspace: false, onExpand() {}, onCollapse() {} }, shape.links, "legacy");
  const rest = graphEmphasis(graph, {});
  const hover = graphEmphasis(graph, { pointer: { node: "1" } });
  const before = render(rest, "near", null);
  const after = render(hover, "near", null);
  expect(after.nodes.filter((node, i) => node !== before.nodes[i])).toHaveLength(10);
  expect(after.edges.filter((edge, i) => edge !== before.edges[i])).toHaveLength(30);
  expect(rest.active).toBe(false);
  expect(hover.active).toBe(true);
  expect(hover.nodes.get("90")?.emphasis).toBe("dim");
  expect(after.nodes[90]?.domAttributes).toMatchObject({ "data-graph-state": "rest" });
  expect(after.edges[90]?.domAttributes).toMatchObject({ "data-graph-state": "rest" });
  expect(render(hover, "far", null).nodes).toBe(after.nodes);
  const reset = render(rest, "mid", null);
  expect(reset.nodes.filter((node, i) => node !== after.nodes[i])).toHaveLength(10);
  expect(reset.edges.filter((edge, i) => edge !== after.edges[i])).toHaveLength(30);
});

it("marks only active containers with a lit descendant and leaves unlit boxes alone", () => {
  const render = canvasRenderer({ ...shape, positions: {}, sizes: {}, showWorkspace: false, onExpand() {}, onCollapse() {} }, shape.links, "legacy");
  const hovered = render(ask({ pointer: { node: "A" } }), "near", null);
  expect(hovered.nodes.find((node) => node.id === "epic:P")?.domAttributes).toMatchObject({ "data-graph-has-lit": "" });
  const reset = render(ask({ pointer: { node: "E" } }), "near", null);
  expect(reset.nodes.find((node) => node.id === "epic:P")?.domAttributes).not.toMatchObject({ "data-graph-has-lit": "" });
});

it("updates just the polled ticket and keeps the edge array when the shape is unchanged", () => {
  const options = { ...shape, positions: {}, sizes: {}, showWorkspace: false, onExpand() {}, onCollapse() {} };
  const render = canvasRenderer(options, shape.links, "legacy");
  const before = render(ask({}), "near", null);
  const poll = structuredClone(shape);
  const changed = poll.nodes.find((node) => node.id === "C")!;
  if (changed.kind !== "task") throw new Error("missing task");
  changed.task.status = "in_progress";
  const states = graphEmphasis({ ...graph, ...poll }, {});
  const after = render(states, "near", null, options.positions, { ...options, ...poll }, poll.links);
  expect(after.nodes.filter((node, i) => node !== before.nodes[i]).map((node) => node.id)).toEqual(["C"]);
  expect(after.edges).toBe(before.edges);
  expect(after.nodes.find((node) => node.id === "C")?.ariaLabel).toContain("in progress");
});

it("reads only indexed neighbors for a ticket, preserving link kind and revision warnings", () => {
  const links = shape.links.map((edge, i) => i === 1
    ? { ...edge, kind: "contract" as const, behind: { at: "r1", source: "r2" } }
    : edge);
  const lookup = traceLookup({ ...graph, links });
  const guarded = new Proxy(links, {
    get(target, key, receiver) {
      if (key === Symbol.iterator || key === "2") throw new Error("unrelated edge visited");
      return Reflect.get(target, key, receiver);
    },
  });
  const info = selectionInfo({ ...shape, links: guarded }, "B", false, lookup, graph.index);
  expect(info?.waitsOn).toMatchObject([{ nodeId: "A" }]);
  expect(info?.waitingOn).toMatchObject([{ nodeId: "C", kind: "contract", behind: true }]);
});

it("retains node identity when a poll reorders siblings with the same structure", () => {
  const options = { ...shape, positions: {}, sizes: {}, showWorkspace: false, onExpand() {}, onCollapse() {} };
  const render = canvasRenderer(options, shape.links, "legacy");
  const before = render(ask({}), "near", null);
  const poll = structuredClone(shape);
  const c = poll.nodes.findIndex(({ id }) => id === "C");
  const d = poll.nodes.findIndex(({ id }) => id === "D");
  [poll.nodes[c], poll.nodes[d]] = [poll.nodes[d]!, poll.nodes[c]!];
  const after = render(graphEmphasis({ ...graph, ...poll }, {}), "near", null, options.positions, { ...options, ...poll }, poll.links);
  expect(after.nodes[c]).toBe(before.nodes[d]);
  expect(after.nodes[d]).toBe(before.nodes[c]);
});
