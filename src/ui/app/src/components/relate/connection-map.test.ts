import { expect, it } from "vitest";
import type { Connections } from "@/lib/api";
import { relationContext } from "@/lib/relation-context";
import type { Graph } from "@/lib/types";
import { connectionMap } from "./connection-map";

it("adds only reachable direct links, preserves direction and keeps checklist numbers per milestone", () => {
  const graph: Graph = {
    nodes: ["APP-1", "SDK-1", "APP-2", "APP-3", "SDK-2"].map(id =>
      ({ id, workspace: id.startsWith("APP") ? "app" : "sdk", title: id, status: "todo" })),
    edges: [{ from: "APP-2", to: "APP-1", cross: false }],
  };
  const context = relationContext(graph, "APP-1");
  const row = { title: "Example", issueId: "id", status: "todo" };
  const cp = { workspace: "sdk", linked: true, position: 3, state: "met" as const, title: "Goal", text: "Works",
    selectable: false, revision: 1, repositoryId: "repo", milestoneId: "goal", criterionId: "checkpoint" };
  const links: Connections = {
    incoming: [
      { ...row, type: "blocks", workspace: "app", identifier: "APP-2" },
      { ...row, type: "contract", workspace: "sdk", identifier: "SDK-1" },
      { ...row, type: "contract", workspace: null, identifier: "SDK-2" },
    ],
    outgoing: [{ ...row, type: "may-affect", workspace: "app", identifier: "APP-3" }],
    checkpoints: [{ ...cp, milestone: "SDK-4" }, { ...cp, milestone: "SDK-5" },
      { ...cp, milestone: "SDK-6", linked: false }, { ...cp, milestone: "SDK-7", state: "changed" }],
  };
  const map = connectionMap(context, graph, "APP-1", links);
  expect(map.graph.edges).toEqual([
    { from: "APP-2", to: "APP-1", kind: "blocks", cross: false },
    { from: "SDK-1", to: "APP-1", kind: "contract", cross: true },
    { from: "APP-1", to: "APP-3", kind: "affects", cross: false },
  ]);
  expect(map.graph.nodes.map(node => node.id)).not.toContain("SDK-2");
  expect(map.lanes?.checkpoints).toMatchObject([
    { position: 1, displayPosition: 3, text: "SDK-4 · Works" },
    { position: 2, displayPosition: 3, text: "SDK-5 · Works" },
  ]);
  expect(context.counts.blockedByTotal).toBe(1);
  expect(context.graph.nodes).toHaveLength(2);
});
