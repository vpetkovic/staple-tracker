/**
 * The epic's graph progress (a bar on the desk, the phone's "3/4 done" exactly as it shipped),
 * and the epic's two node shapes that draw it.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { EpicProgress, EpicProgressEdge } from "./EpicProgress";
import { ClusterNode } from "./ClusterNode";
import { EpicContainerNode } from "./EpicContainerNode";
import { presentationAttributes } from "./TaskNode";
import type { EpicSummary } from "./graph-clusters";

describe("EpicProgress", () => {
  it("keeps the phone's '3/4 done' and draws no bar there", () => {
    const html = renderToStaticMarkup(<EpicProgress resolved={3} total={4} desk={false} />);
    expect(html).toContain(">3/4 done</span>");
    expect(html).not.toContain("data-epic-progress-bar");
    expect(renderToStaticMarkup(<EpicProgressEdge resolved={1} total={4} desk={false} />)).toBe("");
  });

  it("draws the bar on the desk, filled to the share done, and keeps the sentence", () => {
    const html = renderToStaticMarkup(<EpicProgress resolved={3} total={4} />);
    expect(html).toContain("data-epic-progress-bar");
    expect(html).toContain("width:75%");
    expect(html).toContain("3 of 4 tickets on this canvas are done");
    expect(renderToStaticMarkup(<EpicProgressEdge resolved={1} total={4} />)).toContain("width:25%");
  });
});

/*
 * STA-789 — the epic's two shapes on the canvas, in the one card grammar: collapsed, a card
 * with its status icon and progress on its bottom edge; open, an opaque box whose header is the
 * only part that takes the pointer. Both take the card states as attributes and write no
 * opacity of their own.
 */

const epic = { id: "E1", workspace: "acme", title: "Graph redesign", status: "in_progress", kind: "epic", resolved: 1, total: 4 } as unknown as EpicSummary;
const inFlow = (node: ReactNode) => renderToStaticMarkup(<ReactFlowProvider>{node}</ReactFlowProvider>);
type Props<T extends (...args: never[]) => unknown> = Parameters<T>[0];

describe("the card states, as attributes", () => {
  it("reads the emphasis model, and the old dim and focused flags when it is absent", () => {
    expect(presentationAttributes({ emphasis: "lit", selected: true, depth: 1, ready: true })).toMatchObject({
      "data-graph-state": "lit",
      "data-graph-selected": "",
      "data-graph-depth": 1,
      "data-ready": "",
    });
    expect(presentationAttributes({ focused: true })["data-graph-state"]).toBe("origin");
    expect(presentationAttributes({ dim: true })["data-graph-state"]).toBe("dim");
    expect(presentationAttributes({})["data-graph-state"]).toBeUndefined();
  });

  it("takes a fact from the model first and from the ticket otherwise", () => {
    expect(presentationAttributes({}, { done: true })["data-done"]).toBe("");
    expect(presentationAttributes({ done: false }, { done: true })["data-done"]).toBeUndefined();
  });
});

describe("a collapsed epic", () => {
  const draw = (data: Record<string, unknown> = {}) =>
    inFlow(<ClusterNode {...({ id: "E1", data: { epic, showWorkspace: false, onExpand: () => {}, ...data } } as unknown as Props<typeof ClusterNode>)} />);

  it("is a card with the status icon, no accent stripe and no inline opacity", () => {
    const html = draw({ emphasis: "dim" });
    expect(html).toContain('class="staple-rf-node"');
    expect(html).toContain('data-cluster="E1"');
    expect(html).toContain('data-graph-state="dim"');
    expect(html).not.toContain("staple-accent-edge");
    expect(html).not.toContain("opacity:");
    expect(html).toContain('aria-label="expand E1"');
  });
});

describe("an open epic", () => {
  const draw = (data: Record<string, unknown> = {}) =>
    inFlow(
      <EpicContainerNode
        {...({ id: "epic:E1", data: { epic, showWorkspace: false, width: 400, height: 240, onCollapse: () => {}, depth: 1, ...data } } as unknown as Props<typeof EpicContainerNode>)}
      />,
    );

  it("is an opaque box with a header (chevron, kind, number, title, progress) and a frame label", () => {
    const html = draw();
    expect(html).toContain('class="staple-epic-container"');
    expect(html).toContain('data-graph-depth="1"');
    expect(html).toMatch(/class="staple-epic-header".*aria-label="collapse E1".*data-epic-kind="epic".*E1.*Graph redesign/);
    expect(html).toMatch(/class="staple-epic-label"[^>]*>.*E1.*Graph redesign.*1\/4/);
  });

  it("knows whether its frame label fits on screen at the current zoom", () => {
    // ReactFlowProvider starts at zoom 1: a 400px box carries its label, a 60px one does not.
    expect(draw()).toContain("data-graph-label-fits");
    expect(draw({ width: 60 })).not.toContain("data-graph-label-fits");
  });

  it("draws its frame label in the header strip the layout keeps clear of cards", () => {
    expect(draw()).toMatch(/<div[^>]*style="[^"]*--graph-header:46[^"]*"[^>]*class="staple-epic-container"/);
  });

  it("adds no tab stop: the chevron is reached by pointer, the box by the canvas's keyboard walk", () => {
    expect(draw()).toMatch(/<button[^>]*tabindex="-1"[^>]*aria-label="collapse E1"/);
  });

  it("says when something inside it is lit, so a tracing canvas does not step it back", () => {
    expect(draw({ hasLit: true })).toContain("data-graph-has-lit");
    expect(draw()).not.toContain("data-graph-has-lit");
  });
});
