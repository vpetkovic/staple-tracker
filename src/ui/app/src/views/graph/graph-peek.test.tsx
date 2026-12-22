/**
 * STA-789 — the selected ticket on the canvas: the peek, the full-screen inspector and the
 * phone's sheet. A click selects and the peek shows the selection without covering the graph;
 * Open task (or Enter) opens it; the inspector's lists walk the graph.
 *
 * Rendered to a string with `react-dom/server`, like every other component test here. What is
 * worth a test, in order of how quietly it would break:
 *
 *   1. THE THREE NUMBERS ARE RIGHT. Open blockers, not all blockers; what waits on it; progress
 *      for an epic, an estimate for a task.
 *   2. EACH VARIANT SHOWS WHAT IT PROMISES. The peek has no lists, the inspector has both, the
 *      sheet keeps them folded behind one toggle.
 *   3. A ROW WALKS OR OPENS, AND SAYS WHICH. A row on the canvas selects there; a row that is
 *      not drawn opens the ticket instead.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { GraphPeek, peekFacts } from "./GraphPeek";
import type { GraphPeekProps, GraphRelationItem, GraphSelectionInfo } from "./graph-contract";

const noop = () => {};

const item = (id: string, over: Partial<GraphRelationItem> = {}): GraphRelationItem => ({
  id,
  nodeId: id,
  workspace: "acme",
  title: `title of ${id}`,
  status: "todo",
  onCanvas: true,
  ...over,
});

const selection = (over: Partial<GraphSelectionInfo> = {}): GraphSelectionInfo => ({
  id: "STA-232",
  nodeId: "STA-232",
  workspace: "acme",
  title: "Trace a chain without losing the selection",
  status: "in_progress",
  isEpic: false,
  waitsOn: [item("STA-1"), item("STA-2", { status: "done" }), item("STA-3", { status: "blocked" })],
  waitingOn: [item("STA-9"), item("FDS-4", { workspace: "fds", onCanvas: false, outside: true })],
  epicId: "STA-200",
  epicTitle: "Graph redesign",
  estimate: "2d",
  showWorkspace: false,
  ...over,
});

function peek(variant: GraphPeekProps["variant"], over: Partial<GraphSelectionInfo> = {}): string {
  return renderToStaticMarkup(<GraphPeek selection={selection(over)} variant={variant} onOpenTask={noop} onSelectNode={noop} onClose={noop} />);
}

describe("the three facts", () => {
  it("counts open blockers of all, what waits on it, and a task's estimate", () => {
    const facts = peekFacts(selection());
    expect(facts.map((fact) => [fact.key, fact.value, fact.of ?? null])).toEqual([
      ["blockers", "2", "of 3"],
      ["waiting", "2", null],
      ["estimate", "2d", null],
    ]);
    // Something still in the way is the one fact worth a colour.
    expect(facts[0]!.warn).toBe(true);
  });

  it("gives an epic its progress instead of an estimate", () => {
    const facts = peekFacts(selection({ isEpic: true, progress: { done: 3, total: 8 } }));
    expect(facts[2]).toMatchObject({ key: "progress", value: "3/8", label: "done" });
  });

  it("falls back to the size of its chain when it has no progress or estimate", () => {
    const facts = peekFacts({ ...selection({ estimate: null }), chain: 23 });
    expect(facts[2]).toMatchObject({ key: "chain", value: "23", label: "in its chain" });
    // An estimate says more about the ticket itself, so it keeps the slot when there is one.
    expect(peekFacts({ ...selection(), chain: 23 })[2]).toMatchObject({ key: "estimate" });
    expect(peek("peek", { estimate: null, ...({ chain: 23 } as object) })).toContain('data-peek-fact="chain"');
  });

  it("does not warn when nothing is in the way, and drops the third fact when there is none", () => {
    const facts = peekFacts(selection({ waitsOn: [item("A", { status: "done" })], estimate: null }));
    expect(facts[0]).toMatchObject({ value: "0", warn: false, label: "blockers open" });
    expect(facts).toHaveLength(2);
  });
});

describe("the peek", () => {
  it("shows status, number, title, its epic, three facts and Open task with Enter", () => {
    const markup = peek("peek");
    expect(markup).toContain('data-variant="peek"');
    expect(markup).toContain("STA-232");
    expect(markup).toContain("Trace a chain without losing the selection");
    expect(markup).toContain("STA-200</span> Graph redesign");
    expect(markup.match(/data-peek-fact=/g)).toHaveLength(3);
    expect(markup).toMatch(/data-peek-open="">Open task<kbd[^>]*>↵<\/kbd>/);
    expect(markup).toContain('aria-keyshortcuts="Enter"');
    expect(markup).toContain('aria-label="Clear selection"');
  });

  it("keeps the lists for full screen", () => {
    expect(peek("peek")).not.toContain("data-peek-lists");
  });

  it("names an epic as an epic", () => {
    expect(peek("peek", { isEpic: true })).toContain(">Open epic<");
  });

  it("puts the workspace before the number on All workspaces", () => {
    expect(peek("peek", { showWorkspace: true })).toContain("acme · STA-232");
  });

  it("tags outside and planned work in words", () => {
    expect(peek("peek", { outside: true })).toContain(">outside<");
    expect(peek("peek", { planned: true })).toContain(">planned<");
  });
});

describe("the inspector", () => {
  it("adds Waits on and Waiting on this, each counted", () => {
    const markup = peek("inspector");
    expect(markup).toContain('data-variant="inspector"');
    expect(markup).toMatch(/Waits on <span>3<\/span>/);
    expect(markup).toMatch(/Waiting on this <span>2<\/span>/);
    expect(markup.match(/data-peek-item=/g)).toHaveLength(5);
    // Open task sits under the title, before the lists.
    expect(markup.indexOf("data-peek-open")).toBeLessThan(markup.indexOf("data-peek-lists"));
  });

  it("selects a row on the canvas and opens a row that is not drawn, saying which", () => {
    const markup = peek("inspector");
    expect(markup).toContain('title="Select STA-1 on the canvas"');
    expect(markup).toMatch(/data-peek-item="FDS-4" data-off-canvas=""[^>]*title="Open FDS-4 \(not drawn here\)"/);
  });

  it("says when nothing is in the way, and when nothing waits", () => {
    const markup = peek("inspector", { waitsOn: [], waitingOn: [] });
    expect(markup).toContain("Nothing. It can start.");
    expect(markup).toContain("Nothing waits on it.");
  });
});

describe("the phone's sheet", () => {
  it("has a handle, Open task and its lists folded behind one toggle", () => {
    const markup = peek("sheet");
    expect(markup).toContain('data-variant="sheet"');
    expect(markup).toContain("staple-peek-handle");
    expect(markup).toContain("data-peek-open");
    expect(markup).toMatch(/aria-expanded="false" aria-controls="staple-peek-lists-STA-232"/);
    expect(markup).not.toContain("data-peek-lists");
  });

  it("keeps a node id with odd characters a valid element id", () => {
    expect(peek("sheet", { nodeId: "epic:STA 10" })).toContain('aria-controls="staple-peek-lists-epic-STA-10"');
  });
});
