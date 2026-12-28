import React from "react";

import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SessionContext } from "../src/ui/app/src/lib/session.js";
import { fakeSession } from "../src/ui/app/src/views/fake-session.js";
import { NavRail } from "../src/ui/app/src/components/nav/NavRail.js";
import { ViewTabBar } from "../src/ui/app/src/components/nav/ViewTabBar.js";
import { AttentionContext } from "../src/ui/app/src/lib/attention.js";
import { FilterMenuBody } from "../src/ui/app/src/components/filters/FilterMenu.js";
import { buildCommands } from "../src/ui/app/src/components/command-palette/commands.js";
import { PlanView } from "../src/ui/app/src/views/plan/PlanView.js";
import { groupByOptions } from "../src/ui/app/src/lib/view-prefs.js";
import { emptyFilters } from "../src/ui/app/src/lib/filters.js";
import { SETTING_CATEGORIES, SETTING_DEFINITIONS } from "../src/core/settings-registry.js";

const attention = { data: { rows: [], workspaces: [], failed: [], now: "2026-11-26T12:00:00.000Z" }, error: undefined, loading: false, reload: () => {} };
const HUB = { mode: "hub" as const, ws: "", planningEnabled: false, workspaces: [{ slug: "larkspur", prefix: "LAR" }, { slug: "larkspur-sandbox", prefix: "SAN" }] };
const planPage = (over: Parameters<typeof fakeSession>[0]) => renderToStaticMarkup(<SessionContext.Provider value={fakeSession(over)}><PlanView onAuthError={() => {}} /></SessionContext.Provider>);

it("Plan is a tab and a row whether planning is set up or not", () => {
  for (const planningEnabled of [false, true]) {
    const markup = renderToStaticMarkup(<SessionContext.Provider value={fakeSession({ planningEnabled })}><AttentionContext value={attention}><ViewTabBar /><NavRail mode="full" /></AttentionContext></SessionContext.Provider>);
    expect(markup).toContain('data-view-tab="plan"');
    expect(markup).toContain('data-nav-item="view:plan"');
  }
});

it("Plan on All workspaces lists the workspaces to choose from, and never sends the reader to a rail", () => {
  const markup = planPage(HUB);
  expect(markup).toMatch(/<h2[^>]*>Plan belongs to one workspace<\/h2>/);
  expect(markup).toContain("Pick the workspace whose plan you want. The page switches to it.");
  expect([...markup.matchAll(/data-plan-workspace="([^"]+)"/g)].map(match => match[1])).toEqual(["larkspur", "larkspur-sandbox"]);
  expect(markup).not.toMatch(/rail|Ideas|Horizons|Timeline/);
  // With no workspace at all there is nothing to pick.
  const none = planPage({ ...HUB, workspaces: [] });
  expect(none).toContain("No workspaces yet");
  expect(none).not.toContain("Plan belongs to one workspace");
});

it("Plan in a workspace where planning is not set up says so, under either name", () => {
  expect(planPage({ planningEnabled: false, ws: "larkspur" })).toMatch(/aria-label="Plan"[\s\S]*Planning is not set up in larkspur yet\./);
  expect(planPage({ planningEnabled: false, ws: "larkspur", labs: { computer: { unifiedWorkflow: true }, workspaces: {} } })).toMatch(/aria-label="Features"[\s\S]*Planning is not set up in larkspur yet\./);
});

it("the palette always goes to Plan, and OFF removes lifecycle writes even with a stale selected plan record", () => {
  for (const planningEnabled of [false, true]) {
    const commands = buildCommands({ planningEnabled, selection: { workspace: "larkspur", ref: "idea" }, planRecord: { id: "idea", title: "Larkspur idea", promoted: false, actions: [{ id: "promote", label: "Promote", who: "anyone", disabledReason: null }] }, view: "tree", ws: "larkspur", assignee: "", workspaces: [{ slug: "larkspur", prefix: "LAR" }], hub: false });
    expect(commands.some(c => c.id === "view:plan")).toBe(true);
    expect(commands.some(c => c.action.type === "plan")).toBe(planningEnabled);
  }
});

it("OFF removes the Horizon filter even when old row data survives; ON restores it", () => {
  for (const planningEnabled of [false, true]) {
    const markup = renderToStaticMarkup(<SessionContext.Provider value={fakeSession({ planningEnabled })}><FilterMenuBody rows={[]} state={emptyFilters()} page={null} onPage={() => {}} onChange={() => {}} /></SessionContext.Provider>);
    expect(markup.includes('data-filter-dimension="horizon"')).toBe(planningEnabled);
  }
});

it("Settings has no Features section and no planning toggle, and nothing in it is labelled experimental", () => {
  expect(SETTING_CATEGORIES.some(c => c.id === "features")).toBe(false);
  expect(SETTING_DEFINITIONS.some(d => d.key === "features.planning")).toBe(false);
  expect(SETTING_CATEGORIES.some(c => /experimental/i.test(`${c.label} ${c.description}`))).toBe(false);
  expect(SETTING_DEFINITIONS.filter(d => /experimental/i.test(`${d.ui?.label ?? ""} ${d.ui?.description ?? ""}`)).map(d => d.key)).toEqual([]);
});

it("OFF removes the Horizon grouping axis and ON restores it", () => {
  expect(groupByOptions(false).some(o => o.id === "horizon")).toBe(false);
  expect(groupByOptions(true).some(o => o.id === "horizon")).toBe(true);
});

it("a Plan address keeps its view and its lens", async () => {
  const { withShellState } = await import("../src/ui/app/src/lib/session-url.js");
  const state = { ws: "larkspur", view: "plan" as const, filters: emptyFilters(), focus: null, run: null };
  const kept = new URL(withShellState("http://larkspur.test/?view=plan&plan-lens=timeline", state));
  expect(kept.searchParams.get("view")).toBe("plan"); expect(kept.searchParams.get("plan-lens")).toBe("timeline");
});
