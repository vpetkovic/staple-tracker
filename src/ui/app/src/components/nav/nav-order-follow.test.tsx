/** Everything that lists the pages reads one order: what a saved one does to the rail, the phone and the palette. */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { buildCommands } from "@/components/command-palette/commands";
import { assertViewGatesConsistent, registerViewGate } from "@/lib/labs";
import { moveInNav, navRows } from "@/lib/nav-order";
import { navigationStore } from "@/lib/navigation-store";
import { SessionContext, type ViewName } from "@/lib/session";
import { fakeSession } from "@/views/fake-session";
import { NavOrderEditor } from "./NavOrderEditor";
import { navGroup } from "./nav-model";
import { moreSheetViews, phoneTabs } from "./top-nav-model";

const store = (value: string) => navigationStore.heard(value, navigationStore.readMark());
afterEach(() => store(""));

const rail = (unified = false) => [navGroup("work", unified), navGroup("agents", unified)].map((group) => group.items.map((item) => item.view));
const goTo = (unified = false) =>
  buildCommands({
    view: "budget", ws: "acme", assignee: "", workspaces: [], hub: false, selection: null, selectionStatus: null, planRecord: null, statuses: [], rows: [], savedFilters: null,
    ...(unified ? { unified, projects: [] } : {}),
  } as unknown as Parameters<typeof buildCommands>[0]).flatMap((command) => (/^view:\w+$/.test(command.id) ? [command.id.slice(5)] : []));

describe("a saved order", () => {
  it("is the rail's, the phone's tabs' and More's, and the palette's", () => {
    store("autopilot,graph,tree/flows,plan,milestones,queue");
    expect(rail()).toEqual([["attention", "autopilot", "graph", "pages", "tree"], ["flows", "plan", "milestones", "queue"]]);
    expect(phoneTabs()).toEqual(["attention", "autopilot", "graph", "tree"]);
    expect(moreSheetViews().views).toEqual(["pages", "flows", "plan", "milestones", "queue"]);
    expect(goTo().slice(0, 9)).toEqual(["attention", "autopilot", "graph", "pages", "tree", "flows", "plan", "milestones", "queue"]);
  });

  it("leaves Graph out while it is a lens of Tasks, and has its place when the experiment goes off", () => {
    store("autopilot,graph,tree/flows,plan,milestones,queue");
    expect(rail(true)).toEqual([["attention", "autopilot", "pages", "tree"], ["flows", "plan", "milestones", "queue"]]);
    expect(phoneTabs(undefined, true)).toEqual(["attention", "autopilot", "tree", "flows"]);
    expect(moreSheetViews(undefined, true).views).toEqual(["pages", "plan", "milestones", "queue"]);
    expect(goTo(true).filter((view) => view !== "graph").slice(0, 8)).toEqual(["attention", "autopilot", "pages", "tree", "flows", "plan", "milestones", "queue"]);
  });

  it("gives the phone four tabs whatever the order, the experiment on or off, and loses no page", () => {
    for (const value of ["", "graph/autopilot,queue,flows,tree,plan,milestones", "/flows,queue,autopilot,graph,milestones,plan,tree", "graph,flows/", "atlas/"]) {
      store(value);
      for (const unified of [false, true]) {
        const tabs = phoneTabs(undefined, unified);
        expect(tabs).toHaveLength(4);
        expect(tabs).not.toContain("pages");
        expect([...tabs, ...moreSheetViews(undefined, unified).views].sort()).toEqual(rail(unified).flat().sort());
        expect(rail(unified).flat()).toHaveLength(unified ? 8 : 9);
      }
    }
  });

  it("keeps a page behind an experiment off the tabs, wherever it was put", () => {
    store("flows,tree,plan,milestones,graph/autopilot,queue");
    const ungate = registerViewGate("flows", "trails");
    try {
      expect(phoneTabs()).toEqual(["attention", "tree", "plan", "milestones"]);
      expect(() => assertViewGatesConsistent()).not.toThrow();
    } finally {
      ungate();
    }
  });
});

describe("the editor", () => {
  const html = (place: "settings" | "sheet" = "settings", unified = false) => 
    renderToStaticMarkup(<SessionContext.Provider value={fakeSession({ ws: "acme", ...(unified ? { labs: { computer: { unifiedWorkflow: true }, workspaces: {} } } : {}) })}><NavOrderEditor place={place} /></SessionContext.Provider>);
  const rows = (markup: string) => [...markup.matchAll(/data-reorder-(?:row|fixed)="([^"]+)"/g)].map((match) => match[1]);
  const pilled = (markup: string) => markup.split('data-reorder-row="').slice(1).filter((row) => row.includes("data-nav-order-tab")).map((row) => row.slice(0, row.indexOf('"')));

  it("lists the pages and the divider, marks the phone's tabs, and says where the order stands", () => {
    expect(rows(html())).toEqual(["tree", "plan", "milestones", "graph", "/", "autopilot", "queue", "flows"]);
    expect(pilled(html())).toEqual(["tree", "plan", "milestones"]);
    expect(html()).toContain("This is the default order. It is the phone&#x27;s too.");
    expect(html()).toContain("the rail&#x27;s second group starts here");
    expect(html("sheet")).toContain("The same order as the desk&#x27;s rail.");
    expect(html("sheet")).toContain("the desk rail&#x27;s second group starts here");

    store(moveInNav("", navRows("", () => true), "autopilot", "tree"));
    expect(rows(html()).slice(0, 2)).toEqual(["autopilot", "tree"]);
    expect(pilled(html())).toEqual(["autopilot", "tree", "plan"]);
    expect(html()).toContain("Saved for this computer; the phone follows.");
    expect(html("sheet")).toContain("Saved for this computer; the desk&#x27;s rail follows.");
  });

  it("does not list Graph while it is a lens of Tasks, and says so", () => {
    expect(rows(html("settings", true))).toEqual(["tree", "plan", "milestones", "/", "autopilot", "queue", "flows"]);
    expect(html("settings", true)).toContain(">Features</span>");
    expect(html("settings", true)).toContain("Graph is a lens of Tasks while the unified workflow is on.");
    expect(html()).not.toContain("lens of Tasks");
  });

  it("names each control, and stops at the ends of the whole list, not at the divider", () => {
    const disabled = [...html().matchAll(/<button[^>]*aria-label="(Move [^"]+)"[^>]*>/g)].filter((tag) => tag[0].includes(' disabled=""')).map((tag) => tag[1]);
    expect(disabled).toEqual(["Move Tasks up", "Move Flows down"]);
    expect(html()).toContain('aria-label="Drag Milestones to reorder"');
    // An empty first group is still a place to move to.
    store("/tree,plan,milestones,graph,autopilot,queue,flows");
    expect(navRows("/tree", (view: ViewName) => view === "tree")).toEqual(["/", "tree"]);
    expect(html()).not.toMatch(/<button[^>]*aria-label="Move Tasks up"[^>]* disabled=""/);
  });
});
