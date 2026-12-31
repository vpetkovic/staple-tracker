/**
 * The one graph component in the unified workflow's grammar (design/web-ui.md, Graph): line
 * styles by what an edge holds, planned and outside nodes, the legend that lists only what is
 * drawn, the List alternative, and the scopes the component serves. Every legacy assertion here
 * is the flag-off half: the graph as it was before the experiment.
 *
 * Rendered to a string with `react-dom/server`, like every other component test in this repo.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ReactFlowProvider } from "@xyflow/react";
import { SessionContext, type StapleSession } from "@/lib/session";
import type { Graph, GraphNode, IssueDetail, ScopedGraph } from "@/lib/types";
import { canvasFlowEdges, expandedCanvasShape, edgePill, type CanvasLink } from "./graph-canvas";
import { collapseGraph, type CanvasNode } from "./graph-clusters";
import { EdgeLegend, legendFacts } from "./EdgeLegend";
import { GraphEdgeList, edgeRows } from "./GraphEdgeList";
import { GraphCanvas, OverviewEdges, canvasSelection, homeWorkspace, overviewGeometry, type GraphScope } from "./GraphCanvas";
import { TaskNode, plannedKey } from "./TaskNode";
import { hasScopedMap } from "@/detail/tabs/MapTab";
import { resolveTabIntent, visibleTabs } from "@/detail/tabs/registry";

const node = (id: string, over: Partial<GraphNode> = {}): GraphNode => ({ id, workspace: "acme", title: `title of ${id}`, status: "todo", kind: "task", parent: null, ...over });
const task = (n: GraphNode): CanvasNode => ({ kind: "task", id: n.id, task: n });
const link = (from: string, to: string, over: Partial<CanvasLink> = {}): CanvasLink => ({ from, to, derived: false, cross: false, count: 1, ...over });
const resolved = (status: string) => status === "done" || status === "cancelled";

describe("edges in the grammar", () => {
  it("draws Blocks solid and neutral, Verified with dashed, May affect dotted, by class, never by colour alone", () => {
    const [blocks, verified, affects, contract] = canvasFlowEdges(
      [link("A", "B", { kind: "blocks" }), link("B", "C", { kind: "verified" }), link("C", "D", { kind: "affects" }), link("D", "E", { kind: "contract" })],
      null,
      "unified",
    );
    expect(blocks!.className).toBe("staple-rf-edge grammar kind-blocks");
    expect(verified!.className).toContain("kind-verified");
    expect(affects!.className).toContain("kind-affects");
    expect(contract!.className).toContain("kind-contract");
    // No inline dash: the class owns the line style, so dotted can only mean May affect.
    for (const edge of [blocks, verified, affects, contract]) expect(edge!.style).toBeUndefined();
  });

  it("does not make crossing workspaces a line style, and draws an arrow through hidden work solid with a pill", () => {
    const [cross, bridged, several] = canvasFlowEdges([link("A", "B", { cross: true }), link("B", "C", { derived: true }), link("C", "D", { count: 3 })], null, "unified");
    expect(cross!.className).not.toContain("cross");
    expect(bridged!.style).toBeUndefined();
    expect(bridged!.label).toBe("hidden");
    expect(several!.label).toBe("×3");
    // An edge without a kind (the whole graph) is a Blocks edge.
    expect(cross!.className).toContain("kind-blocks");
  });

  it("is amber only when an edge is behind its source, with the pill reading the two revisions", () => {
    const [behind, plain] = canvasFlowEdges([link("A", "B", { behind: { at: "r1", source: "r2" } }), link("B", "C")], null, "unified");
    expect(behind!.className).toContain("behind");
    expect(behind!.label).toBe("r1 → r2");
    expect((behind!.labelStyle as { fill: string }).fill).toBe("var(--plain-tight-fg)");
    expect(plain!.className).not.toContain("behind");
    expect((plain!.labelStyle as { fill: string }).fill).not.toContain("plain-tight");
    expect(edgePill(link("x", "y"))).toBeUndefined();
  });

  it("lights the hovered chain and dims the rest", () => {
    const emphasis = { nodes: new Set(["A", "B"]), edges: new Set(["A\u0000B"]) };
    const [lit, dim] = canvasFlowEdges([link("A", "B"), link("B", "C")], emphasis as never, "unified");
    expect(lit!.className).toContain("lineage");
    expect(dim!.className).toContain("dim");
  });

  it("keeps legacy cross dashed and bridged dotted without inline opacity", () => {
    const [cross, bridged] = canvasFlowEdges([link("A", "B", { cross: true }), link("B", "C", { derived: true })], null);
    expect(cross!.className).toBe("staple-rf-edge cross");
    expect(bridged!.style).toEqual({ strokeDasharray: "1 4" });
    expect(bridged!.className).not.toContain("grammar");
  });

  it("carries an edge's kind through folding only when the payload named one", () => {
    const nodes = [node("A"), node("B")];
    expect(collapseGraph(nodes, [{ from: "A", to: "B", cross: false }], [], new Set()).edges).toEqual([{ from: "A", to: "B", cross: false, count: 1 }]);
    expect(collapseGraph(nodes, [{ from: "A", to: "B", cross: false, kind: "blocks", planned: true }], [], new Set()).edges).toEqual([
      { from: "A", to: "B", cross: false, count: 1, kind: "blocks", planned: true },
    ]);
    const shape = expandedCanvasShape(nodes, [{ from: "A", to: "B", cross: false }]);
    expect(shape.links[0]).toEqual({ from: "A", to: "B", derived: false, cross: false, count: 1 });
  });
});

describe("the legend", () => {
  it("lists only the kinds on the canvas, then Planned and Outside when there are such nodes", () => {
    const nodes = [task(node("A")), task(node("A/S1", { planned: true, parent: "A" })), task(node("Z", { outside: true }))];
    const facts = legendFacts(nodes, [link("A", "A/S1"), link("Z", "A")]);
    const html = renderToStaticMarkup(<EdgeLegend facts={facts} outsideOf="this feature" />);
    expect(html).toContain('data-legend-kind="blocks"');
    expect(html).toContain(">Blocks<");
    expect(html).not.toContain("Verified with");
    expect(html).not.toContain("May affect");
    expect(html).not.toContain("Behind its source");
    expect(html).toContain("Planned");
    expect(html).toContain("Outside this feature");
  });

  it("is two lines for a Blocks-only Tasks graph: the sentence, then Blocks", () => {
    const html = renderToStaticMarkup(
      <EdgeLegend facts={legendFacts([task(node("A")), task(node("B"))], [link("A", "B")])} outsideOf="this feature" sentence="How your tasks depend on each other." />,
    );
    expect(html).toContain("How your tasks depend on each other.");
    expect(html).not.toContain("Planned");
    expect(html).not.toContain("Outside");
    expect(html).not.toContain("another workspace");
  });

  it("names every kind present, and Behind its source, on a milestone that has them", () => {
    const facts = legendFacts(
      [task(node("A")), task(node("B"))],
      [link("A", "B", { kind: "contract" }), link("A", "B", { kind: "verified" }), link("A", "B", { kind: "affects", behind: { at: "r1", source: "r2" } })],
    );
    const html = renderToStaticMarkup(<EdgeLegend facts={facts} outsideOf="this milestone" />);
    for (const word of ["Contract", "Verified with", "May affect", "Behind its source"]) expect(html).toContain(word);
    expect(html).not.toContain(">Blocks<");
  });
});

describe("the List alternative", () => {
  it("says each arrow as a row, the kind as a word, with planned, outside and done in words", () => {
    const nodes = [
      task(node("APP-4", { status: "done" })),
      task(node("APP-6")),
      task(node("APP-9", { outside: true })),
      task(node("APP-6/U2", { planned: true, parent: "APP-6", estimate: "2d" })),
      task(node("APP-12")),
    ];
    const { rows, unlinked } = edgeRows(nodes, [link("APP-4", "APP-6"), link("APP-6", "APP-9"), link("APP-6", "APP-6/U2", { kind: "blocks", planned: true }), link("APP-4", "APP-9", { derived: true })], resolved);
    expect(rows.map((row) => row.sentence)).toEqual([
      "APP-6 waits on APP-4, blocks",
      "APP-9 waits on APP-6, blocks",
      "U2 waits on APP-6, blocks",
      "APP-9 waits on APP-4, blocks, through hidden work",
    ]);
    expect(rows[0]!.on.notes).toEqual(["done"]);
    expect(rows[1]!.waiting.notes).toEqual(["outside"]);
    expect(rows[2]!.waiting.notes).toEqual(["planned, 2d"]);
    // What the canvas draws without an arrow is in the list too.
    expect(unlinked.map((end) => end.label)).toEqual(["APP-12"]);
  });

  it("shows a footer alone instead of the empty state", () => {
    const draw = (footer?: React.ReactNode) => renderToStaticMarkup(
      <GraphEdgeList nodes={[]} links={[]} resolved={resolved} onOpen={() => {}} footer={footer} />,
    );
    expect(draw()).toContain("Nothing is drawn here.");
    const html = draw(<section>Verified with</section>);
    expect(html).toContain("Verified with");
    expect(html).not.toContain("Nothing is drawn here.");
  });

  it("renders the rows as a named list whose ends are buttons", () => {
    const html = renderToStaticMarkup(
      <GraphEdgeList nodes={[task(node("APP-4")), task(node("APP-6"))]} links={[link("APP-4", "APP-6")]} resolved={resolved} onOpen={() => {}} />,
    );
    expect(html).toContain('aria-label="Dependencies"');
    // The relation and its kind are words a screen reader reads, between the two ends.
    expect(html).toMatch(/APP-6<\/span>.*waits on<\/span>.*APP-4<\/span>.*blocks<\/span>/);
    expect(html).not.toContain("aria-hidden");
    expect(html.match(/<button type="button"/g)?.length).toBe(2);
  });

  it("names a verified-with and a may-affect edge in words of their own", () => {
    const { rows } = edgeRows([task(node("A")), task(node("B")), task(node("C"))], [link("A", "B", { kind: "verified" }), link("B", "C", { kind: "affects" })], resolved);
    expect(rows.map((row) => row.sentence)).toEqual(["B is verified with A, verified with", "C may be affected by B, may affect"]);
  });
});

describe("a node in the grammar", () => {
  const draw = (n: GraphNode, home: string | null = "acme") =>
    renderToStaticMarkup(
      <ReactFlowProvider>
        <TaskNode {...({ id: n.id, data: { node: n, showWorkspace: false, dim: false, focused: false, unified: true, home } } as unknown as Parameters<typeof TaskNode>[0])} />
      </ReactFlowProvider>,
    );

  it("draws a planned row dashed, with a hollow ring, its key and its estimate", () => {
    const html = draw(node("APP-6/U2", { planned: true, parent: "APP-6", estimate: "2d" }));
    expect(html).toContain("data-planned");
    expect(html).toContain("data-planned-ring");
    expect(html).toContain(">U2<");
    expect(html).toContain("planned · 2d");
    expect(plannedKey({ id: "APP-6/U2", parent: "APP-6" })).toBe("U2");
  });

  it("puts no tile on a one-workspace page's nodes, and one on every node on All workspaces", () => {
    const one: Graph = { nodes: [node("APP-1"), node("APP-2")], edges: [] };
    // A one-workspace page's session names no workspace; its graph is that workspace's.
    expect(homeWorkspace(one, "workspace", "")).toBe("acme");
    expect(homeWorkspace(one, "hub", "acme")).toBe("acme");
    expect(homeWorkspace(one, "hub", "")).toBeNull();
    expect(homeWorkspace({ ...one, scope: { root: "APP-1", workspace: "beta", kind: "feature", title: "t" } } as ScopedGraph, "hub", "")).toBe("beta");
  });

  it("marks an outside node, and puts another workspace's tile on a node that is not the page's", () => {
    expect(draw(node("APP-9", { outside: true }))).toContain("data-outside");
    expect(draw(node("FDS-3", { workspace: "fds" }))).toContain('data-node-tile="fds"');
    expect(draw(node("APP-3"))).not.toContain("data-node-tile");
    // All workspaces: every node wears its tile.
    expect(draw(node("APP-3"), null)).toContain('data-node-tile="acme"');
  });

  it("uses one card grammar without the legacy accent stripe", () => {
    const html = renderToStaticMarkup(
      <ReactFlowProvider>
        <TaskNode {...({ id: "APP-3", data: { node: node("APP-3", { outside: true }), showWorkspace: false, dim: false, focused: false } } as unknown as Parameters<typeof TaskNode>[0])} />
      </ReactFlowProvider>,
    );
    expect(html).not.toContain("staple-accent-edge");
    expect(html).toContain("staple-node-meta");
    expect(html).not.toContain("data-outside");
    expect(html).not.toContain("data-node-tile");
  });
});

const session = {
  open: () => {},
  mode: "workspace",
  ws: "acme",
  version: 0,
  workspaces: [{ slug: "acme", prefix: "APP" }],
  filters: { showDone: false },
  issues: { data: [] },
  selection: null,
} as unknown as StapleSession;

function canvas(graph: Graph, scope?: GraphScope, grammar?: "legacy" | "unified"): string {
  return renderToStaticMarkup(
    <SessionContext.Provider value={session}>
      <ReactFlowProvider>
        <GraphCanvas graph={graph} hiddenByFilter={new Set()} {...(scope ? { scope } : {})} {...(grammar ? { grammar } : {})} />
      </ReactFlowProvider>
    </SessionContext.Provider>,
  );
}

describe("one component, four scopes", () => {
  // A string render has no window; the canvas reads the address, the width and its stored arrangement.
  const had = "window" in globalThis;
  beforeAll(() => {
    if (had) return;
    const store = new Map<string, string>();
    (globalThis as Record<string, unknown>).window = {
      location: { search: "", href: "http://localhost/?view=graph" },
      innerWidth: 1440,
      localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value), removeItem: (key: string) => void store.delete(key) },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    };
  });
  afterAll(() => {
    if (!had) delete (globalThis as Record<string, unknown>).window;
  });
  const whole: Graph = { nodes: [node("APP-1"), node("APP-2"), node("APP-3")], edges: [{ from: "APP-1", to: "APP-2", cross: false }] };

  it.each(["legacy", "unified"] as const)("gives the %s graph one bar, a closed Blocks-only Key and a focusable stage", (grammar) => {
    const html = canvas(whole, undefined, grammar);
    expect(html).toContain('data-testid="graph-canvas"');
    expect(html).toContain('data-graph-bar="graph"');
    expect(html).toContain('data-graph-key-toggle');
    expect(html).not.toContain('data-graph-legend="grammar"');
    expect(html).toContain('data-graph-fullscreen-toggle');
    expect(html).toContain('data-graph-list-toggle');
    expect(html).toContain('data-graph-zoom-level');
    expect(html).toContain('tabindex="0" role="application"');
    expect(html).not.toContain("How your tasks depend on each other");
  });

  it("draws a feature's Map with every node, its planned rows and its outside, and no Copy link", () => {
    const graph: ScopedGraph = {
      nodes: [node("APP-1", { kind: "epic" }), node("APP-2", { parent: "APP-1" }), node("APP-1/U1", { parent: "APP-1", planned: true }), node("APP-9", { outside: true })],
      edges: [{ from: "APP-9", to: "APP-2", cross: false, kind: "blocks" }],
      scope: { root: "APP-1", workspace: "acme", kind: "feature", title: "Checkout" },
    };
    const html = canvas(graph, { kind: "feature", root: "APP-1" }, "unified");
    expect(html).toContain("Outside this feature");
    expect(html).toContain("3 tasks · 1 link");
    expect(html).not.toContain("1 epic");
    expect(html).toContain("Planned");
    expect(html).not.toContain("data-graph-copy");
    expect(html).toContain("data-graph-list-toggle");
  });

  it("does not trace a record's Map from the record itself, the page's open selection", () => {
    const nodes = [node("APP-1", { kind: "epic" }), node("APP-2", { parent: "APP-1" }), node("APP-1/U1", { parent: "APP-1", planned: true })];
    const map: GraphScope = { kind: "feature", root: "APP-1" };
    expect(canvasSelection(map, "APP-1", nodes)).toBeNull();
    expect(canvasSelection(map, "APP-2", nodes)).toBe("APP-2");
    expect(canvasSelection(map, "APP-1/U1", nodes)).toBeNull();
    expect(canvasSelection(map, "ELSE-9", nodes)).toBeNull();
    // Tasks › Graph keeps the selection as it was; Connections uses this as a mark only.
    expect(canvasSelection({ kind: "tasks" }, "APP-1", nodes)).toBe("APP-1");
    expect(canvasSelection({ kind: "ticket", focus: "APP-2" }, "APP-1", nodes)).toBe("APP-2");
  });

  it("says a feature's Map holding only the feature itself has no work yet", () => {
    const graph: ScopedGraph = { nodes: [node("APP-1", { kind: "epic" })], edges: [], scope: { root: "APP-1", workspace: "acme", kind: "feature", title: "Checkout" } };
    expect(canvas(graph, { kind: "feature", root: "APP-1" }, "unified")).toContain("No work yet");
  });

  it("says a record's Map with no work has none yet, rather than the Tasks graph's empty words", () => {
    const html = canvas({ nodes: [], edges: [] }, { kind: "milestone", root: "APP-7" }, "unified");
    expect(html).toContain("No work yet");
    expect(html).not.toContain("No dependencies yet");
  });

  it("draws a ticket's Connections read-only: the List toggle and the legend, none of the Graph's toolbar", () => {
    const html = canvas(whole, { kind: "ticket", focus: "APP-2" }, "unified");
    expect(html).toContain("data-graph-list-toggle");
    expect(html).not.toContain("data-graph-copy");
    expect(html).not.toContain("Auto-arrange");
  });
});

describe("the drawer's Map lens", () => {
  const base = {
    workspace: "acme",
    ancestors: [],
    children: [],
    blockedBy: [],
    blocks: [],
    comments: [],
    documents: [],
    attachments: [],
    instructions: [],
    crossBlockers: [],
    claim: null,
    timing: { subtreePlan: { estimatedSeconds: null, source: "none" } },
    childrenTiming: {},
    gate: null,
    queuedBy: null,
    childrenQueued: [],
  };
  const of = (kind: string, over: Record<string, unknown> = {}) => ({ ...base, issue: { id: "id", identifier: "APP-1", kind, title: "t", status: "todo" }, ...over }) as unknown as IssueDetail;
  const ids = (detail: IssueDetail, unified: boolean) => visibleTabs(detail, { unified }).map((tab) => tab.id);

  it.each(["epic", "milestone"])("opens the %s map through Connections without adding a tab", kind => {
    const detail = of(kind);
    const tabs = visibleTabs(detail, { unified: true });
    expect(hasScopedMap(detail)).toBe(true);
    expect(ids(detail, true)).toEqual(ids(detail, false));
    expect(resolveTabIntent(tabs, "map")).toEqual({ tabId: "relations", lens: "map" });
    expect(visibleTabs(detail)).toEqual(visibleTabs(detail, { unified: false }));
  });

  it("gives a roadmap milestone a Connections map and keeps it off a task", () => {
    const horizon = of("milestone", { horizonPlan: { horizon: {}, ideas: [], horizons: [] } });
    expect(hasScopedMap(horizon)).toBe(true);
    expect(resolveTabIntent(visibleTabs(horizon, { unified: true }), "map")).toEqual({ tabId: "relations", lens: "map" });
    expect(hasScopedMap(of("task"))).toBe(false);
    expect(ids(of("task"), true)).not.toContain("map");
    // A task's strip is the same either way.
    expect(ids(of("task"), true)).toEqual(ids(of("task"), false));
  });
});

it("batches overview paths under cards and overlays only the highlighted links", () => {
  const drawing = [
    { id: "P", position: { x: 20, y: 60 }, data: {} },
    { id: "A", parentId: "P", position: { x: 10, y: 20 }, width: 200, height: 60, data: {} },
    { id: "B", position: { x: 300, y: 90 }, data: {} },
    { id: "C", position: { x: 600, y: 90 }, data: {} },
  ];
  const links = [...Array.from({ length: 4499 }, () => link("A", "B")),
    link("B", "C", { behind: { at: "r1", source: "r2" } })];
  const geometry = overviewGeometry(links, drawing);
  expect(geometry.paths[0]).toMatch(/^M230,110/);
  expect(geometry.behind).toEqual(geometry.paths.at(-1));
  const draw = (lit: number[]) => renderToStaticMarkup(<OverviewEdges geometry={geometry} lit={new Set(lit)} />);
  const rest = draw([]);
  const active = draw([0, 4499]);
  expect(rest.match(/<path /g)).toHaveLength(2);
  expect(active.match(/<path /g)).toHaveLength(3);
  expect(active).toContain('pointer-events:none');
  expect(active).toContain('staple-overview-lit" d="' + geometry.paths[0] + " " + geometry.paths[4499] + '"');
  expect(active).toContain('staple-overview-rest" d="' + geometry.rest + '"');
});
