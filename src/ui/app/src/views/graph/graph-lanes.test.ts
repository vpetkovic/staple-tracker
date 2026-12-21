/**
 * A coordinated milestone's Map: lanes by stream, stacked, each node keeping its place left to
 * right, and the Checkpoints column after the rightmost node with "verified with" edges ending on
 * its pills. A canvas with no lanes and no checkpoint edge is left exactly as it was laid out.
 */
import type { Node } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import { arrangeInLanes, checkpointFlowEdges, checkpointNodeId, laneNodeId, laneOf, type CanvasLanes } from "./graph-lanes";

const node = (id: string, x: number, y: number, parentId?: string): Node => ({ id, position: { x, y }, data: {}, width: 208, height: 62, ...(parentId ? { parentId } : {}) });

const parents = new Map<string, string | null>([
  ["FDS-41", null],
  ["FDS-42", "FDS-40"],
  ["FDS-40", null],
  ["APP-1", null],
  ["OUT-9", null],
]);

const spec: CanvasLanes = {
  lanes: [
    { id: "s-fds", label: "FDS", sub: "workspace fds", members: ["FDS-41", "FDS-40"] },
    { id: "s-app", label: "Exercise API", sub: "workspace acme-api", members: ["APP-1"] },
  ],
  checkpoints: [
    { position: 1, text: "Tagged", status: "met" },
    { position: 2, text: "Conformance green", status: "reverify" },
  ],
  checkpointEdges: [{ from: "APP-1", checkpoint: 2 }],
};

describe("lanes", () => {
  it("puts a node in the lane of the member it is, or sits under", () => {
    const find = laneOf(spec.lanes, parents);
    expect(find("FDS-41")).toBe("s-fds");
    expect(find("FDS-42")).toBe("s-fds");
    expect(find("APP-1")).toBe("s-app");
    expect(find("OUT-9")).toBeNull();
  });

  it("stacks the lanes, keeps each node's x, moves a box's children with it, and adds the Checkpoints column", () => {
    const laid = arrangeInLanes([node("FDS-41", 0, 300), node("APP-1", 300, 0), node("epic:FDS-40", 600, 100), node("FDS-42", 10, 10, "epic:FDS-40"), node("OUT-9", 900, 50)], spec, parents);
    const at = (id: string) => laid.find((entry) => entry.id === id)!.position;
    const fdsTop = at(laneNodeId("s-fds")).y;
    const apiTop = at(laneNodeId("s-app")).y;
    expect(fdsTop).toBe(0);
    expect(apiTop).toBeGreaterThan(at("FDS-41").y);
    expect(at("APP-1").y).toBeGreaterThan(apiTop);
    // Each node keeps its place left to right; the whole picture starts with the label column at x 0.
    expect(at(laneNodeId("s-fds")).x).toBe(0);
    expect([at("FDS-41").x, at("APP-1").x, at("epic:FDS-40").x]).toEqual([136, 436, 736]);
    // A child sits inside its box, relative to it: untouched.
    expect(at("FDS-42")).toEqual({ x: 10, y: 10 });
    // Outside work has its own last lane.
    expect(at(laneNodeId("lane:other")).y).toBeGreaterThan(apiTop);
    const pill = laid.find((entry) => entry.id === checkpointNodeId(2))!;
    expect(pill.type).toBe("checkpoint");
    expect(pill.position.x).toBeGreaterThan(136 + 900 + 208);
    expect(laid.filter((entry) => entry.type === "lane").map((entry) => (entry.data as { label: string }).label)).toEqual(["FDS", "Exercise API", "Outside"]);
  });

  it("draws the column without bands when only a checkpoint edge brought it, and leaves the nodes where they were", () => {
    const laid = arrangeInLanes([node("APP-1", 300, 40)], { ...spec, lanes: [] }, parents);
    expect(laid.find((entry) => entry.id === "APP-1")!.position).toEqual({ x: 300, y: 40 });
    expect(laid.some((entry) => entry.type === "lane")).toBe(false);
    expect(laid.filter((entry) => entry.type === "checkpoint")).toHaveLength(2);
  });

  it("adds no column without a verified-with edge", () => {
    const laid = arrangeInLanes([node("APP-1", 0, 0)], { ...spec, checkpointEdges: [] }, parents);
    expect(laid.some((entry) => entry.type === "checkpoint")).toBe(false);
  });

  it("ends each verified-with edge, dashed, on its checkpoint, for nodes on the canvas", () => {
    expect(checkpointFlowEdges(spec, new Set(["APP-1"]))).toEqual([
      expect.objectContaining({ source: "APP-1", target: "checkpoint:2", style: { strokeDasharray: "5 4" }, data: { kind: "verified" } }),
    ]);
    expect(checkpointFlowEdges(spec, new Set(["epic:APP-1"]))).toMatchObject([{ source: "epic:APP-1", target: "checkpoint:2" }]);
    expect(checkpointFlowEdges(spec, new Set())).toEqual([]);
  });
});
