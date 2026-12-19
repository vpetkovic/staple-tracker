/**
 * The scoped graph's pure half (src/core/scoped-graph.ts): what a planned row's depends-on draws
 * when one end is a ticket that has left the scope, or is gone.
 */
import { describe, expect, it } from "vitest";
import { scopeGraph, type GraphPayloadNode, type ScopeFacts } from "../src/core/scoped-graph.js";

const node = (id: string, parent: string | null = null): GraphPayloadNode => ({ id, workspace: "acme", title: id, status: "todo", kind: "task", parent });

function facts(task: string | null): ScopeFacts {
  return {
    scope: { root: "A-1", workspace: "acme", kind: "feature", title: "A" },
    seeds: ["A-1"],
    ideas: [],
    records: [{ identifier: "A-1", rows: [{ key: "U1", title: "one", estimate: null, dependsOn: [], task }, { key: "U2", title: "two", estimate: "1d", dependsOn: ["U1"], task: null }] }],
  };
}

describe("a planned row's depends-on", () => {
  it("draws a scaffolded end that moved out of the scope as an outside node", () => {
    const graph = scopeGraph({ nodes: [node("A-1"), node("A-9", "B-1"), node("B-1")], edges: [] }, facts("A-9"));
    expect(graph.edges).toEqual([{ from: "A-9", to: "A-1/U2", cross: false, kind: "blocks", planned: true }]);
    expect(graph.nodes.find((n) => n.id === "A-9")).toMatchObject({ outside: true, parent: null });
  });

  it("draws no edge to a scaffolded end that is gone", () => {
    const graph = scopeGraph({ nodes: [node("A-1")], edges: [] }, facts("A-404"));
    expect(graph.edges).toEqual([]);
    expect(graph.nodes.map((n) => n.id)).toEqual(["A-1", "A-1/U2"]);
  });

  it("joins two planned rows inside their record", () => {
    const graph = scopeGraph({ nodes: [node("A-1")], edges: [] }, facts(null));
    expect(graph.edges).toEqual([{ from: "A-1/U1", to: "A-1/U2", cross: false, kind: "blocks", planned: true }]);
  });
});

it("draws a nonmember checkpoint ticket as outside and omits a missing endpoint", () => {
  const graph = scopeGraph({ nodes: [node("A-1"), node("A-9")], edges: [] }, {
    ...facts(null), records: [],
    checkpoints: [{ position: 1, text: "Ready", status: "unmet" }],
    checkpointEdges: ["A-9", "A-404"].map(from => ({ from, checkpoint: 1, kind: "verified" })),
  });
  expect(graph.nodes.find(n => n.id === "A-9")).toMatchObject({ outside: true });
  expect(graph.checkpointEdges).toEqual([{ from: "A-9", checkpoint: 1, kind: "verified" }]);
});
