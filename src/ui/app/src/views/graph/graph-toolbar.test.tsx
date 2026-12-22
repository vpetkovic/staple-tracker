/**
 * O4a (STA-133) — the graph toolbar in the tree view's menu language.
 *
 * Rendered to a string with `react-dom/server`, like every other component test in this
 * repo: there is no jsdom here, and every claim below is about which elements exist and
 * what their labels and ARIA state say, which is exactly what a string can answer.
 *
 * The popover BODY is asserted through `ViewOptions` rather than by opening the popover.
 * Radix renders content through a portal and only while open, so a closed popover has no
 * markup to look at — and forcing one open in a server render would be testing Radix, not
 * this ticket. `ViewOptions` is the element that carries every property the ticket asks
 * for, so it is the element the test drives.
 *
 * What is worth a test here, in order of how quietly it would break:
 *
 *   1. THE TRIGGER SAYS WHAT IS TRUE. The whole point of replacing five toggles with one
 *      menu is that the state moved into a label. If that label ever stops naming both the
 *      mode and the done setting, the row is back to being a highlight you have to decode.
 *   2. PATH TO TARGET EXPLAINS ITSELF. A disabled control with no reason is a dead end,
 *      and this one is disabled in the state a first-time user arrives in.
 *   3. EXPORT AND COPY LINK ARE STILL BUTTONS. They are the two things that must NOT have
 *      been swallowed by the popover — they are actions, not view state.
 *   4. THE ROVING TAB STOP. Arrow movement itself needs a DOM, but the invariant that
 *      makes it work — exactly one tabbable row per group, and never a disabled one — is
 *      visible in the markup, and the arithmetic is a pure function tested directly.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { GraphBar, GraphSystemState, GraphToolbar, MenuSlot, ViewOptions, graphCountsLabel, nextOptionIndex, selectionTraceLabel, viewTriggerLabel } from "./GraphToolbar";
import { GraphZoomControls, zoomPercent } from "./GraphZoomControls";
import { EdgeHoverPill, GraphKey, keyHasExtra, type LegendFacts } from "./EdgeLegend";
import type { GraphBarProps, GraphRelationItem, GraphSelectionInfo } from "./graph-contract";
import type { DoneMode, PlanningMode } from "./graph-planning";

const noop = () => {};

/** Matches the checked row of one group, whatever order React emits the attributes in. */
const checkedRow = (group: "mode" | "done", option: string) =>
  new RegExp(`aria-checked="true"[^>]*data-view-group="${group}" data-view-option="${option}"`);

function toolbar(input: {
  mode?: PlanningMode;
  doneMode?: DoneMode;
  hasTarget?: boolean;
  copied?: string | null;
}): string {
  return renderToStaticMarkup(
    <GraphToolbar
      mode={input.mode ?? "off"}
      onMode={noop}
      doneMode={input.doneMode ?? "show"}
      onDoneMode={noop}
      hasTarget={input.hasTarget ?? false}
      onExport={noop}
      onCopyLink={noop}
      copied={input.copied ?? null}
    />,
  );
}

function options(input: { mode?: PlanningMode; doneMode?: DoneMode; hasTarget?: boolean }): string {
  return renderToStaticMarkup(
    <ViewOptions
      mode={input.mode ?? "off"}
      onMode={noop}
      doneMode={input.doneMode ?? "show"}
      onDoneMode={noop}
      hasTarget={input.hasTarget ?? false}
    />,
  );
}

describe("the View trigger states the view", () => {
  // "Group" / "Group: Status" is the tree's rule, and this is the same rule with two
  // dimensions in it. The separator is the middle dot the rest of the app already uses.
  it.each([
    ["off", "show", "View"],
    ["frontier", "show", "View: Frontier"],
    ["path", "show", "View: Path to target"],
    ["off", "fade", "View: done settled"],
    ["off", "hide", "View: done hidden"],
    ["frontier", "fade", "View: Frontier · done settled"],
    ["path", "hide", "View: Path to target · done hidden"],
  ] as const)("reads %s + %s as %s", (mode, doneMode, expected) => {
    expect(viewTriggerLabel(mode, doneMode)).toBe(expected);
  });

  it("puts that label in the trigger, with the mode and done setting as data", () => {
    const markup = toolbar({ mode: "frontier", doneMode: "fade", hasTarget: true });
    expect(markup).toContain("View: Frontier · done settled");
    expect(markup).toContain('data-graph-mode="frontier"');
    expect(markup).toContain('data-graph-done="fade"');
  });

  it("leaves the label as the accessible name rather than covering it with aria-label", () => {
    // An aria-label on the trigger would overwrite the very words that carry the state,
    // which is the one thing this control exists to say out loud.
    const trigger = toolbar({ mode: "frontier" }).slice(0, toolbar({ mode: "frontier" }).indexOf("</button>"));
    expect(trigger).not.toContain("aria-label");
  });

  it("is muted at rest and foreground once the view is doing something", () => {
    expect(toolbar({})).toContain("text-muted-foreground");
    const lit = toolbar({ doneMode: "hide" });
    expect(lit).toContain("text-foreground");
    // tailwind-merge drops the muted colour when the active one is applied; if both
    // survived, the "is anything on?" signal the tree relies on would be dead.
    const triggerClass = lit.slice(lit.indexOf("data-graph-view"), lit.indexOf("</button>"));
    expect(triggerClass).not.toContain(" text-muted-foreground");
  });
});

describe("Export and Copy link stay buttons at the end of the row", () => {
  it("renders both, capitalised like the rest of the chrome", () => {
    const markup = toolbar({});
    expect(markup).toContain("Copy link");
    expect(markup).toContain("Export");
    // The old dialect, gone: lowercase labels and the cycling done button.
    expect(markup).not.toContain("copy view link");
    expect(markup).not.toContain("done: shown");
    expect(markup).not.toContain("path to target");
  });

  it("lets the copy result take over the Copy link label", () => {
    // The confirmation belongs where the click was; this app has no toast to borrow.
    const markup = toolbar({ copied: "link copied" });
    expect(markup).toContain("link copied");
    expect(markup).not.toContain("Copy link");
  });
});

describe("the popover offers two radiogroups with hints", () => {
  it("names both groups and marks the option that is true", () => {
    const markup = options({ mode: "frontier", doneMode: "hide", hasTarget: true });

    expect(markup).toContain('role="radiogroup" aria-label="Planning mode"');
    expect(markup).toContain('role="radiogroup" aria-label="Finished work"');
    expect(markup.match(/role="radio"/g)).toHaveLength(6);

    expect(markup).toMatch(checkedRow("mode", "frontier"));
    expect(markup).toMatch(checkedRow("done", "hide"));
    // Exactly one per group, or the menu is asserting two contradictory facts.
    expect(markup.match(/aria-checked="true"/g)).toHaveLength(2);
  });

  it("gives Off a name of its own instead of hiding it in a second press", () => {
    // The old control made "off" the act of pressing the lit button again — a state with
    // no label and no way to discover it.
    const markup = options({});
    expect(markup).toContain('data-view-option="off"');
    expect(markup).toContain("Every ticket at full strength");
    expect(markup).toMatch(checkedRow("mode", "off"));
  });

  it("carries a hint under every option, the way GroupByMenu does", () => {
    const markup = options({ hasTarget: true });
    for (const hint of [
      "Every ticket at full strength",
      "Only what could be picked up right now",
      "Only the unfinished work between today and the selected ticket",
      "Finished work stays, drawn settled",
      "Finished work stays, quieter than open work",
      "Finished work leaves and its edges bridge across it",
    ]) {
      expect(markup).toContain(hint);
    }
  });
});

describe("Path to target without a target", () => {
  it("is disabled and says why", () => {
    const markup = options({ hasTarget: false });
    expect(markup).toMatch(/disabled=""[^>]*data-view-option="path"/);
    expect(markup).toContain("Select a ticket on the canvas first — this mode needs a target");
    // Disabled, not hidden: a control that appears when you happen to click a node is a
    // control nobody discovers.
    expect(markup.slice(markup.indexOf('data-view-option="path"'))).toContain("Path to target");
    // And the generic hint is gone rather than doubled up.
    expect(markup).not.toContain("Only the unfinished work between today and the selected ticket");
  });

  it("becomes selectable, with its own hint, once a ticket is selected", () => {
    const markup = options({ hasTarget: true });
    expect(markup).not.toContain("Select a ticket on the canvas first");
    expect(markup).toContain("Only the unfinished work between today and the selected ticket");
  });
});

describe("keyboard", () => {
  it("leaves exactly one tab stop per group, and never a disabled one", () => {
    const markup = options({ mode: "off", doneMode: "show", hasTarget: false });
    expect(markup.match(/tabindex="0"/g)).toHaveLength(2);
  });

  it("does not make a disabled Path to target the tab stop even when it is the mode", () => {
    // A link can arrive with mode=path and no target. The row is still unreachable, so it
    // must not be the thing Tab lands on.
    const markup = options({ mode: "path", hasTarget: false });
    expect(markup.match(/tabindex="0"/g)).toHaveLength(1);
  });

  it("moves down, up and to the ends, wrapping", () => {
    expect(nextOptionIndex(6, 0, "ArrowDown")).toBe(1);
    expect(nextOptionIndex(6, 5, "ArrowDown")).toBe(0);
    expect(nextOptionIndex(6, 0, "ArrowUp")).toBe(5);
    expect(nextOptionIndex(6, 3, "ArrowRight")).toBe(4);
    expect(nextOptionIndex(6, 3, "ArrowLeft")).toBe(2);
    expect(nextOptionIndex(6, 3, "Home")).toBe(0);
    expect(nextOptionIndex(6, 3, "End")).toBe(5);
  });

  it("keeps its hands off every other key", () => {
    // Enter, Space and Escape have to reach the button and Radix untouched, or the menu
    // stops behaving like the Group menu next door.
    for (const key of ["Enter", " ", "Escape", "Tab", "a"]) {
      expect(nextOptionIndex(6, 2, key)).toBeNull();
    }
    // Nothing focused inside the list yet — Radix has focus on the content itself.
    expect(nextOptionIndex(6, -1, "ArrowDown")).toBeNull();
    expect(nextOptionIndex(0, 0, "ArrowDown")).toBeNull();
  });
});

/* ── STA-789: the bar, the zoom control, the Key, the system states ──────────────────── */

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
  title: "Ship the graph",
  status: "in_progress",
  isEpic: false,
  waitsOn: [item("STA-1"), item("STA-2", { status: "done" })],
  waitingOn: [item("STA-9")],
  showWorkspace: false,
  ...over,
});

function bar(over: Partial<GraphBarProps> = {}): string {
  const props: GraphBarProps = {
    surface: "graph",
    fullscreen: false,
    onToggleFullscreen: noop,
    counts: { tasks: 34, links: 33, epics: 6 },
    selection: null,
    onClearSelection: noop,
    mode: "off",
    onMode: noop,
    doneMode: "show",
    onDoneMode: noop,
    hasTarget: false,
    asList: false,
    onAsList: noop,
    keyOpen: false,
    onToggleKey: noop,
    minimapOpen: false,
    onToggleMinimap: noop,
    copied: null,
    onExport: noop,
    ...over,
  };
  return renderToStaticMarkup(<GraphBar {...props} />);
}

const slot = (name: string): ReactNode => <button type="button" data-test-slot={name}>{name}</button>;

describe("the bar", () => {
  it("says what is drawn at rest, in one 40px row on every surface", () => {
    const markup = bar({});
    expect(markup).toContain('data-graph-bar="graph"');
    expect(markup).toContain('role="toolbar"');
    expect(markup).toContain("34 tasks · 33 links · 6 epics");
    expect(markup).not.toContain("data-fullscreen");
    expect(markup).not.toContain("data-graph-trace");
  });

  it("counts in the singular when there is one", () => {
    expect(graphCountsLabel({ tasks: 1, links: 1, epics: 1 })).toBe("1 task · 1 link · 1 epic");
    expect(graphCountsLabel({ tasks: 3, links: 0, epics: 0 })).toBe("3 tasks · 0 links");
    // A phone keeps the first two; the epics count is the first thing to go.
    expect(graphCountsLabel({ tasks: 3, links: 2, epics: 4 }, true)).toBe("3 tasks · 2 links");
  });

  it("replaces the counts with the selection, which a button clears", () => {
    const markup = bar({ selection: selection() });
    expect(markup).toContain('data-graph-trace="STA-232"');
    expect(markup).toContain("waits on 2 · 1 waits on it");
    expect(markup).toContain('aria-label="Clear selection"');
    expect(markup).not.toContain("34 tasks");
    expect(selectionTraceLabel({ waitsOn: [item("A")], waitingOn: [item("B"), item("C")] })).toBe("waits on 1 · 2 wait on it");
  });

  it("grows to the full-screen bar: the record's name, Exit and its Esc", () => {
    const markup = bar({ fullscreen: true, fullscreenTitle: "Session-aware scheduling" });
    expect(markup).toContain("data-fullscreen");
    expect(markup).toContain("Session-aware scheduling");
    expect(markup).toContain('aria-label="Exit full screen"');
    expect(markup).toMatch(/<span>Exit<\/span><kbd>Esc<\/kbd>/);
    // The full-screen host returns focus to this button on exit.
    expect(markup).toContain("data-graph-fullscreen-toggle");
  });

  it("offers Full screen with its key when the canvas is in the page", () => {
    const markup = bar({});
    expect(markup).toContain('aria-label="Full screen"');
    expect(markup).toContain('aria-keyshortcuts="F"');
    expect(markup).not.toContain(">Exit<");
  });

  it("shows Canvas|List as two pressed-state buttons, and no List where the surface has none", () => {
    expect(bar({})).toMatch(/<button[^>]*aria-pressed="false"[^>]*data-graph-list-toggle/);
    expect(bar({ asList: true })).toMatch(/<button[^>]*aria-pressed="true"[^>]*data-graph-list-toggle/);
    expect(bar({ showListToggle: false })).not.toContain("data-graph-list-toggle");
  });

  it("puts Relate, Lanes and Epics in the bar on a desk", () => {
    const markup = bar({ surface: "map", relateSlot: slot("relate"), lanesSlot: slot("lanes"), epicsSlot: slot("epics") });
    for (const name of ["relate", "lanes", "epics"]) expect(markup).toContain(`data-test-slot="${name}"`);
    // In the bar's order: Relate, Lanes, View, Epics.
    expect(markup.indexOf('data-test-slot="relate"')).toBeLessThan(markup.indexOf("data-graph-view"));
    expect(markup.indexOf("data-graph-view")).toBeLessThan(markup.indexOf('data-test-slot="epics"'));
  });

  it("folds Epics, List and Relate into ⋯ on a phone, and keeps View's state for a screen reader", () => {
    const markup = bar({ compact: true, surface: "map", relateSlot: slot("relate"), epicsSlot: slot("epics"), mode: "frontier" });
    expect(markup).toContain("data-compact");
    expect(markup).not.toContain('data-test-slot="relate"');
    expect(markup).not.toContain('data-test-slot="epics"');
    expect(markup).not.toContain("data-graph-list-toggle");
    expect(markup).toContain('<span class="sr-only">View: Frontier</span>');
    expect(markup).toContain('aria-label="More graph options"');
  });

  it("names a folded control once in ⋯: its own button is the row, with no second label beside it", () => {
    const markup = renderToStaticMarkup(
      <MenuSlot label="Relate">
        <button type="button">Relate</button>
      </MenuSlot>,
    );
    expect(markup).toContain('data-graph-menu-slot="Relate"');
    expect(markup).toContain('role="group" aria-label="Relate"');
    // The word appears once, as the button's own label.
    expect(markup.match(/>Relate</g)).toHaveLength(1);
  });

  it("disables what needs a graph while it loads, and keeps Full screen and ⋯", () => {
    const markup = bar({ disabled: true, surface: "map", relateSlot: slot("relate") });
    expect(markup).toContain("data-disabled");
    expect(markup).toContain("Loading…");
    // Radix's Slot orders the trigger's attributes, so read the one opening tag.
    const view = markup.slice(markup.lastIndexOf("<button", markup.indexOf("data-graph-view")), markup.indexOf(">", markup.indexOf("data-graph-view")));
    expect(view).toContain('disabled=""');
    // Relate still works on an empty or loading Map.
    expect(markup).toContain('data-test-slot="relate"');
    expect(markup).not.toMatch(/disabled=""[^>]*data-graph-fullscreen-toggle/);
  });

  it("marks ⋯ when the Key is closed and has more than Blocks to explain", () => {
    expect(bar({ keyHasExtra: true, keyOpen: false })).toMatch(/data-graph-more=""[^]*?<span aria-hidden="true" class="absolute/);
    expect(bar({ keyHasExtra: true, keyOpen: true })).not.toMatch(/data-graph-more=""[^]*?<span aria-hidden="true" class="absolute/);
  });
});

describe("the zoom control", () => {
  const zoom = (z: number, disabled = false) =>
    renderToStaticMarkup(<GraphZoomControls zoom={z} onZoomIn={noop} onZoomOut={noop} onFit={noop} disabled={disabled} />);

  it("says Fit in a word, between labelled zoom buttons and the zoom as a number", () => {
    const markup = zoom(0.684);
    expect(markup).toContain('aria-label="Zoom out"');
    expect(markup).toContain('aria-label="Zoom in"');
    expect(markup).toContain(">68%<");
    expect(markup).toMatch(/data-graph-fit="">Fit<\/button>/);
  });

  it("rounds the readout and survives a zoom that is not a number yet", () => {
    expect(zoomPercent(1)).toBe("100%");
    expect(zoomPercent(0.295)).toBe("30%");
    expect(zoomPercent(Number.NaN)).toBe("100%");
  });

  it("disables every button while the graph cannot be zoomed", () => {
    expect(zoom(1, true).match(/disabled=""/g)).toHaveLength(3);
  });
});

describe("the Key", () => {
  const facts = (over: Partial<LegendFacts> = {}): LegendFacts => ({ kinds: new Set(["blocks"]), behind: false, planned: false, outside: false, ...over });

  it("opens by itself only when there is more than Blocks to explain", () => {
    expect(keyHasExtra(facts())).toBe(false);
    expect(keyHasExtra(facts({ kinds: new Set(["blocks", "verified"]) }))).toBe(true);
    expect(keyHasExtra(facts({ outside: true }))).toBe(true);
    // Done is drawn settled and explains itself; it never opens the Key on its own.
    expect(keyHasExtra(facts({ done: true }))).toBe(false);
  });

  it("is a panel with a close button, listing only what is drawn, and says what hovering does", () => {
    const markup = renderToStaticMarkup(<GraphKey facts={facts({ done: true, outside: true })} outsideOf="this feature" open onToggle={noop} />);
    expect(markup).toContain('aria-label="Hide key"');
    expect(markup).toContain(">Blocks<");
    expect(markup).toContain(">Done<");
    expect(markup).toContain("Outside this feature");
    expect(markup).not.toContain("Verified with");
    expect(markup).not.toContain("Planned");
    expect(markup).toContain("Hover a task to trace its upstream and downstream chain");
  });

  it("folds to a Key button when closed", () => {
    const markup = renderToStaticMarkup(<GraphKey facts={facts()} outsideOf="this feature" open={false} onToggle={noop} />);
    expect(markup).toContain("data-graph-key-toggle");
    expect(markup).toContain("Key");
    expect(markup).not.toContain('aria-label="Legend"');
  });

  it("says what a pointed-at arrow means, at its midpoint", () => {
    const markup = renderToStaticMarkup(
      <EdgeHoverPill info={{ id: "e1", sourceId: "STA-231", targetId: "STA-232", kind: "verified", count: 3, label: "STA-231 is verified with STA-232", x: 120, y: 48 }} />,
    );
    expect(markup).toMatch(/STA-231<\/span><em>is verified with<\/em><span[^>]*>STA-232/);
    expect(markup).toContain("×3");
    expect(markup).toContain("left:120px;top:48px");
    expect(markup).toContain('aria-label="STA-231 is verified with STA-232"');
  });
});

describe("system states stay inside the frame", () => {
  it("draws skeleton cards while loading, announced as status", () => {
    const markup = renderToStaticMarkup(<GraphSystemState kind="loading" />);
    expect(markup).toContain('data-graph-state-kind="loading"');
    expect(markup).toContain('role="status"');
    // One box, five cards in and around it.
    expect(markup.match(/class="staple-graph-skel" data-box=""/g)).toHaveLength(1);
    expect(markup.match(/class="staple-graph-skel" style=/g)).toHaveLength(5);
  });

  it("speaks the surface's words when it is empty", () => {
    expect(renderToStaticMarkup(<GraphSystemState kind="empty" surface="graph" />)).toContain("No dependencies yet");
    const map = renderToStaticMarkup(<GraphSystemState kind="empty" surface="map" onAction={noop} />);
    expect(map).toContain("No work yet");
    expect(map).toContain("Relate work");
  });

  it("offers Try again only when the canvas can try, and reads as an alert", () => {
    const quiet = renderToStaticMarkup(<GraphSystemState kind="error" surface="map" />);
    expect(quiet).toContain('role="alert"');
    expect(quiet).not.toContain("Try again");
    expect(renderToStaticMarkup(<GraphSystemState kind="error" surface="map" onAction={noop} />)).toContain("Try again");
  });

  it("names the filter and offers to clear it", () => {
    const markup = renderToStaticMarkup(
      <GraphSystemState kind="filtered" description={<>12 tasks are hidden by <b>High priority</b>.</>} onAction={noop} />,
    );
    expect(markup).toContain("The filter hides every task here");
    expect(markup).toContain("<b>High priority</b>");
    expect(markup).toContain("Clear the filter");
  });
});
