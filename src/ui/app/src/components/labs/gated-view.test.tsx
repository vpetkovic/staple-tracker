/**
 * A view behind a Labs experiment, rendered to a string (no DOM in this suite): the locked state
 * in place of the view (never a redirect), the stage tag beside the page's name, the line on All
 * workspaces that names the workspaces left out, the navigation following the flag, and no Labs
 * mark on the rail, the tab bar or the workspace switcher. Invented flags and workspaces only;
 * `graph` stands in for a view an experiment owns, through the test-only `registerViewGate`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { AppShell } from "@/components/AppShell";
import { buildCommands } from "@/components/command-palette/commands";
import { NavRail } from "@/components/nav/NavRail";
import { MoreSheetRows, ViewTabs } from "@/components/nav/ViewTabBar";
import { SwitcherList } from "@/components/nav/WorkspaceSwitcher";
import { moreSheetViews } from "@/components/nav/top-nav-model";
import { EmptyState } from "@/components/plain/States";
import { AttentionContext } from "@/lib/attention";
import { hiddenViews, registerViewGate, useGatedWorkspaces, type LabsMap } from "@/lib/labs";
import { SessionContext, type StapleSession } from "@/lib/session";
import { flag, report, workspace } from "@/settings/labs/labs-fixture";
import { setLabsReport } from "@/settings/labs/labs-store";
import { withLabsRequest } from "@/settings/settings-shell";
import { fakeSession } from "@/views/fake-session";
import { GatedView } from "./GatedView";
import { labsRequest, lockedCopy, scopeLineText, stageTagTitle } from "./gate-copy";

const noop = () => {};
const NO_ATTENTION = { data: { rows: [], workspaces: [], failed: [], now: "2026-12-10T12:00:00.000Z" }, error: undefined, loading: false, reload: noop };
const WORKSPACES = [
  { slug: "alpha", prefix: "ALP" },
  { slug: "beta", prefix: "BET" },
  { slug: "gamma", prefix: "GAM" },
];

/** `flows` on in alpha only; `diffs` (this computer's) off. */
const LABS: LabsMap = {
  computer: { diffs: false },
  workspaces: { alpha: { flows: true }, beta: { flows: false }, gamma: { flows: false } },
};
const ALL_ON: LabsMap = { computer: { diffs: false }, workspaces: { alpha: { flows: true }, beta: { flows: true }, gamma: { flows: true } } };
const ALL_OFF: LabsMap = { computer: { diffs: false }, workspaces: { alpha: { flows: false }, beta: { flows: false }, gamma: { flows: false } } };

const FLOWS = flag({ id: "flows", title: "Fixture agent flows", whenOff: "Flow definitions and every ticket's trail stay in the workspace." });

const hub = (over: Partial<StapleSession> = {}): Partial<StapleSession> => ({ mode: "hub", ws: "", workspaces: WORKSPACES, labs: LABS, view: "graph", ...over });

const render = (node: ReactElement, over: Partial<StapleSession>) =>
  renderToStaticMarkup(
    <SessionContext.Provider value={fakeSession(over)}>
      <AttentionContext value={NO_ATTENTION}>{node}</AttentionContext>
    </SessionContext.Provider>,
  );

const gated = (over: Partial<StapleSession>) => render(<GatedView view="graph"><div data-the-view /></GatedView>, over);
const shell = (over: Partial<StapleSession>) => render(<AppShell><GatedView view="graph"><div data-the-view /></GatedView></AppShell>, over);

/** The part of the markup inside the first element whose opening tag carries `hook`, up to `end`. */
const between = (markup: string, start: string, end: string) => {
  const from = markup.indexOf(start);
  expect(from, start).toBeGreaterThan(-1);
  const to = markup.indexOf(end, from);
  return markup.slice(from, to === -1 ? undefined : to);
};

let undo: Array<() => void> = [];
beforeAll(() => {
  undo = [registerViewGate("graph", "flows"), registerViewGate("milestones", "diffs", "computer")];
});
afterAll(() => {
  for (const take of undo) take();
});
beforeEach(() => {
  const wsReport = (slug: string, on: boolean) => workspace(slug, [{ ...FLOWS, effective: on, stored: on }]);
  setLabsReport({ all: true }, report({ workspaces: [wsReport("alpha", true), wsReport("beta", false), wsReport("gamma", false)] }));
  for (const [slug, on] of [["alpha", true], ["beta", false], ["gamma", false]] as const) setLabsReport({ ws: slug }, report({ workspaces: [wsReport(slug, on)] }));
  setLabsReport({ ws: "solo" }, report({ workspaces: [wsReport("solo", false)] }));
});

describe("the locked state", () => {
  it("is an empty state of a new kind, locked, with a lock and the title as the content's heading", () => {
    const html = renderToStaticMarkup(<EmptyState kind="locked" title="Off here">Why.</EmptyState>);
    expect(html).toContain('data-empty-state="locked"');
    expect(html).toContain("lucide-lock");
    expect(html).toMatch(/<h2[^>]*>Off here<\/h2>/);
    // Other kinds keep a plain title.
    expect(renderToStaticMarkup(<EmptyState kind="missing" title="Gone" />)).not.toContain("<h2");
  });

  it("replaces the view in a workspace where its experiment is off: what is off, what is kept, Open Labs, and where it is on", () => {
    const html = gated(hub({ ws: "beta" }));
    expect(html).not.toContain("data-the-view");
    expect(html).toContain('data-locked-view="graph"');
    expect(html).toContain('data-empty-state="locked"');
    expect(html).toMatch(/<h2[^>]*>Graph is off in beta<\/h2>/);
    expect(html).toContain(
      "Graph is part of Fixture agent flows, an experiment that is turned off in this workspace. Nothing was removed. Flow definitions and every ticket&#x27;s trail stay in the workspace.",
    );
    expect(html).toMatch(/data-locked-open-labs[^>]*>.*Open Labs settings<\/button>/);
    expect(html).toContain("lucide-flask-conical");
    expect(html).toContain("It is on in alpha.");
    expect(html).toMatch(/data-locked-go="alpha"[^>]*>Go to alpha<\/button>/);
    // The button comes first in the content's tab order, before the last line's link.
    expect(html.indexOf("data-locked-open-labs")).toBeLessThan(html.indexOf("data-locked-go"));
  });

  it("names no other workspace in a window on one workspace", () => {
    const html = gated({ mode: "workspace", ws: "", workspaces: [{ slug: "solo", prefix: "SOL" }], labs: { computer: {}, workspaces: { solo: { flows: false } } }, view: "graph" });
    expect(html).toMatch(/<h2[^>]*>Graph is off in solo<\/h2>/);
    expect(html).not.toContain("data-locked-go");
  });

  it("on All workspaces with it off everywhere says so and offers Labs, with no workspace to go to", () => {
    const html = gated(hub({ labs: ALL_OFF }));
    expect(html).toMatch(/<h2[^>]*>Graph is off in every workspace<\/h2>/);
    expect(html).toContain("turned off in every workspace on this computer. Turn it on for one workspace in Labs, and Graph shows that workspace.");
    expect(html).not.toContain("data-locked-go");
  });

  it("says when a computer experiment is off on this computer", () => {
    const html = render(<GatedView view="milestones"><div data-the-view /></GatedView>, hub({ ws: "alpha", view: "milestones" }));
    expect(html).toMatch(/<h2[^>]*>Milestones is off on this computer<\/h2>/);
  });

  it("is still a sentence before the experiment's own words have been read", () => {
    const copy = lockedCopy("Graph", { state: "off", flag: "flows", scope: "workspace", ws: "beta", onElsewhere: [] }, null);
    expect(copy.text).toBe("Graph is part of an experiment that is turned off in this workspace. Nothing was removed.");
    expect(copy.elsewhere).toBeNull();
  });

  it("gives way to the view where its experiment is on, and a view part of Staple passes straight through", () => {
    expect(gated(hub({ ws: "alpha" }))).toContain("data-the-view");
    expect(gated(hub())).toContain("data-the-view");
    expect(render(<GatedView view="tree"><div data-the-view /></GatedView>, hub({ ws: "beta", labs: ALL_OFF, view: "tree" }))).toContain("data-the-view");
  });

  it("fails closed: with no experiments map the view is locked", () => {
    expect(gated(hub({ ws: "alpha", labs: undefined }))).toContain('data-locked-view="graph"');
  });

  it("carries none of the view's controls: no filters or search over a page with no rows", () => {
    // Graph honours the filters while it is shown.
    expect(shell(hub({ ws: "alpha" }))).toContain("data-toolbar");
    const locked = shell(hub({ ws: "beta" }));
    expect(locked).not.toContain("data-toolbar");
    expect(locked).not.toContain("data-filter-chips");
  });

  it("is never a redirect: the view name stays in the top bar", () => {
    const html = shell(hub({ ws: "beta" }));
    expect(between(html, "data-top-bar", "</header>")).toMatch(/<h1[^>]*>Graph<\/h1>/);
    expect(html).toContain('data-locked-view="graph"');
  });
});

describe("Open Labs from a gated view", () => {
  it("opens that experiment in the workspace the page is on, and on Labs' All workspaces list from All workspaces", () => {
    expect(labsRequest("flows", "beta")).toEqual({ section: "labs", flag: "flows", workspace: "beta" });
    // Never the workspace this browser last remembered.
    expect(labsRequest("flows", undefined)).toEqual({ section: "labs", flag: "flows", labsAll: true });
  });

  it("lands Settings on that experiment, and on All workspaces when asked", () => {
    const all = new URL(withLabsRequest("http://x/?view=graph&settings=labs", { flag: "flows", labsAll: true })).searchParams;
    expect([all.get("labs-flag"), all.get("labs-scope")]).toEqual(["flows", "all"]);
    const one = new URL(withLabsRequest("http://x/?view=graph&settings=labs&settings-ws=beta", { flag: "flows" })).searchParams;
    expect([one.get("labs-flag"), one.get("labs-scope"), one.get("settings-ws")]).toEqual(["flows", null, "beta"]);
  });
});

describe("the view on All workspaces with its experiment on in some", () => {
  function Shows() {
    const on = useGatedWorkspaces();
    return <div data-shows={on === null ? "all" : on.join(",")} />;
  }
  const shows = (over: Partial<StapleSession>) => /data-shows="([^"]*)"/.exec(render(<GatedView view="graph"><Shows /></GatedView>, over))?.[1];

  it("is told which workspaces to show: the ones where it is on", () => {
    expect(shows(hub())).toBe("alpha");
    expect(shows(hub({ labs: { ...LABS, workspaces: { ...LABS.workspaces, gamma: { flows: true } } } }))).toBe("alpha,gamma");
  });

  it("is not narrowed on one workspace or with it on everywhere", () => {
    expect(shows(hub({ ws: "alpha" }))).toBe("all");
    expect(shows(hub({ labs: ALL_ON }))).toBe("all");
  });
});

describe("the stage tag beside the page's name", () => {
  it("is named by its word and what it does, not the word alone", () => {
    const top = between(shell(hub({ ws: "alpha" })), "data-top-bar", "</header>");
    expect(top).toContain('aria-label="Experimental. Graph is an experiment. Open Labs"');
  });

  it("is a button after the h1 while the view is shown, with the experiment's stage and title", () => {
    const top = between(shell(hub({ ws: "alpha" })), "data-top-bar", "</header>");
    const tag = /<button[^>]*data-stage-tag="experimental"[^>]*>Experimental<\/button>/.exec(top)?.[0];
    expect(tag).toBeTruthy();
    expect(tag).toContain(`title="${stageTagTitle("Graph")}"`);
    expect(tag).toContain("border-dashed");
    expect(top.indexOf("</h1>")).toBeLessThan(top.indexOf("data-stage-tag"));
  });

  it("says Beta, solid, for a beta experiment", () => {
    setLabsReport({ ws: "alpha" }, report({ workspaces: [workspace("alpha", [{ ...FLOWS, stage: "beta", effective: true }])] }));
    const top = between(shell(hub({ ws: "alpha" })), "data-top-bar", "</header>");
    expect(top).toMatch(/<button[^>]*data-stage-tag="beta"[^>]*>Beta<\/button>/);
  });

  it("is drawn on All workspaces with it on in some, and not on the locked state or a view part of Staple", () => {
    expect(between(shell(hub()), "data-top-bar", "</header>")).toContain('data-stage-tag="experimental"');
    expect(between(shell(hub({ ws: "beta" })), "data-top-bar", "</header>")).not.toContain("data-stage-tag");
    expect(between(shell(hub({ ws: "alpha", view: "tree" })), "data-top-bar", "</header>")).not.toContain("data-stage-tag");
  });
});

describe("All workspaces with the experiment on in some", () => {
  it("draws one slim neutral line under the top bar naming where it is on and what it leaves out, with Open Labs", () => {
    const html = shell(hub());
    const line = between(html, "data-labs-scope-line", "</div>");
    expect(line).toContain("Graph is on in alpha only. beta and gamma are not shown.");
    expect(line).toMatch(/data-labs-scope-open[^>]*>Open Labs<\/button>/);
    expect(line).toContain("bg-surface-sunken");
    // Between the top bar and the view.
    expect(html.indexOf("</header>")).toBeLessThan(html.indexOf("data-labs-scope-line"));
    expect(html.indexOf("data-labs-scope-line")).toBeLessThan(html.indexOf("data-the-view"));
  });

  it("says one skipped workspace in the singular", () => {
    expect(scopeLineText("Graph", ["alpha", "gamma"], ["beta"])).toBe("Graph is on in alpha and gamma only. beta is not shown.");
  });

  it("draws no line when it is on everywhere, off everywhere, or on one workspace", () => {
    expect(shell(hub({ labs: ALL_ON }))).not.toContain("data-labs-scope-line");
    expect(shell(hub({ labs: ALL_OFF }))).not.toContain("data-labs-scope-line");
    expect(shell(hub({ ws: "alpha" }))).not.toContain("data-labs-scope-line");
    expect(shell(hub({ ws: "beta" }))).not.toContain("data-labs-scope-line");
  });
});

describe("the navigation follows the experiment", () => {
  const railViews = (html: string) => [...between(html, '<nav aria-label="Primary"', "</nav>").matchAll(/data-nav-item="view:([a-z]+)"/g)].map((m) => m[1]);

  it("lists the view on the rail while it is on in at least one workspace in scope, and not while it is off", () => {
    expect(railViews(render(<NavRail mode="full" />, hub({ view: "tree" })))).toContain("graph");
    expect(railViews(render(<NavRail mode="full" />, hub({ view: "tree", ws: "alpha" })))).toContain("graph");
    expect(railViews(render(<NavRail mode="full" />, hub({ view: "tree", ws: "beta" })))).not.toContain("graph");
    expect(railViews(render(<NavRail mode="full" />, hub({ view: "tree", labs: ALL_OFF })))).not.toContain("graph");
    expect(railViews(render(<NavRail mode="narrow" />, hub({ view: "tree", ws: "beta" })))).not.toContain("graph");
    expect(railViews(render(<NavRail mode="narrow" />, hub({ view: "tree", ws: "alpha" })))).toContain("graph");
  });

  it("lists it in the More sheet and the palette on the same rule", () => {
    const scope = { mode: "hub" as const, workspaces: WORKSPACES };
    expect(moreSheetViews(true, hiddenViews(LABS, { ...scope, ws: "beta" })).views).not.toContain("graph");
    expect(moreSheetViews(true, hiddenViews(LABS, { ...scope, ws: "" })).views).toContain("graph");
    const sheet = renderToStaticMarkup(<MoreSheetRows view="tree" planningEnabled hidden={hiddenViews(LABS, { ...scope, ws: "beta" })} onChoose={noop} />);
    expect(sheet).not.toContain('data-more-view="graph"');
    const goTo = (ws: string) =>
      buildCommands({ selection: null, view: "tree", ws, assignee: "", workspaces: WORKSPACES, hub: true, planningEnabled: true, hiddenViews: hiddenViews(LABS, { ...scope, ws }) }).map((c) => c.id);
    expect(goTo("beta")).not.toContain("view:graph");
    expect(goTo("alpha")).toContain("view:graph");
  });

  it("puts no Labs mark on the rail, the tab bar or the workspace switcher", () => {
    const html = shell(hub({ ws: "alpha" }));
    const nav = between(html, '<nav aria-label="Primary"', "</nav>");
    for (const part of [
      nav,
      render(<NavRail mode="narrow" />, hub({ ws: "alpha" })),
      render(<SwitcherList phone={false} onChosen={noop} />, hub({ ws: "alpha" })),
      render(<SwitcherList phone onChosen={noop} />, hub()),
      renderToStaticMarkup(<ViewTabs view="graph" waiting={0} live={0} liveTone={null} moreOpen={false} onSelect={noop} onMore={noop} />),
      renderToStaticMarkup(<MoreSheetRows view="graph" planningEnabled onChoose={noop} />),
    ]) {
      expect(part).not.toContain("data-stage-tag");
      expect(part).not.toMatch(/Experimental|Beta|Labs|lucide-flask/);
    }
    // The one mark on the page is the top bar's tag.
    expect(html.match(/data-stage-tag=/g)).toHaveLength(1);
  });
});
