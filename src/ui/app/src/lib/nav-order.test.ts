import { describe, expect, it } from "vitest";
import { DEFAULT_NAV_ORDER, NAV_DIVIDER, isDefaultNavOrder, moveInNav, navOrderOf, navPlace, navRows, readNavTokens, writeNavTokens } from "./nav-order";
import { NAVIGATION_PATTERN } from "../../../../core/settings-registry";

const DEFAULT = "tree,plan,milestones,graph/autopilot,queue,flows";
const order = (value: unknown) => navOrderOf(readNavTokens(value));
/** What a value reads as, written out: unknown ids included. */
const repaired = (value: unknown) => readNavTokens(value).join(" ");
const every = () => true;

describe("reading a stored navigation order", () => {
  it("is the default when nothing is stored, or it was reset", () => {
    for (const value of [undefined, ""]) expect(order(value)).toEqual(DEFAULT_NAV_ORDER);
    expect(order(DEFAULT)).toEqual(DEFAULT_NAV_ORDER);
  });

  it("is what was stored, a group with nothing in it included", () => {
    expect(order("graph,tree/flows,plan,milestones,autopilot,queue")).toEqual({ first: ["graph", "tree"], second: ["flows", "plan", "milestones", "autopilot", "queue"] });
    expect(order("/flows,tree,plan,milestones,graph,autopilot,queue")).toEqual({ first: [], second: ["flows", "tree", "plan", "milestones", "graph", "autopilot", "queue"] });
    expect(order("tree,plan,milestones,graph,autopilot,queue,flows/").second).toEqual([]);
  });

  it("is the default for a value it cannot read, never an empty menu", () => {
    for (const value of [null, 7, {}, "tree,plan", "tree/plan/queue", "tree plan/queue", "<b>/x", "tree;plan/"]) expect(order(value)).toEqual(DEFAULT_NAV_ORDER);
  });

  it("puts a missing page after the one it follows by default, in that one's group", () => {
    expect(repaired("tree,plan,graph/autopilot,queue,flows")).toBe("tree plan milestones graph / autopilot queue flows");
    // Plan was moved to the second group, and Milestones goes with it.
    expect(repaired("tree,graph/autopilot,plan,queue,flows")).toBe("tree graph / autopilot plan milestones queue flows");
    // The first page of a group leads it.
    expect(repaired("plan,milestones,graph/queue,flows")).toBe("tree plan milestones graph / autopilot queue flows");
    expect(repaired("/")).toBe("tree plan milestones graph / autopilot queue flows");
  });

  it("counts a repeated page once, where it is first", () => {
    expect(repaired("graph,tree,graph,plan,milestones/queue,tree,autopilot,flows")).toBe("graph tree plan milestones / queue autopilot flows");
  });

  it("leaves a page of another version off the screen and in the value, through a move", () => {
    const value = "tree,atlas,plan,milestones,graph/autopilot,radar,queue,flows";
    expect(order(value)).toEqual(DEFAULT_NAV_ORDER);
    expect(isDefaultNavOrder(value)).toBe(true);
    expect(writeNavTokens(readNavTokens(value))).toBe(value);
    expect(moveInNav(value, "flows", "queue")).toBe("tree,atlas,plan,milestones,graph/autopilot,radar,flows,queue");
  });

  it("does not take Inbox or one of the computer's pages for a page to order", () => {
    expect(order("attention,budget,plan,tree,milestones,graph/autopilot,queue,flows")).toEqual({ first: ["plan", "tree", "milestones", "graph"], second: DEFAULT_NAV_ORDER.second });
  });
});

describe("moving a page", () => {
  it("goes before the row above it and after the row below it, across the divider too", () => {
    expect(moveInNav("", "plan", "tree")).toBe("plan,tree,milestones,graph/autopilot,queue,flows");
    expect(moveInNav("", "tree", "plan")).toBe("plan,tree,milestones,graph/autopilot,queue,flows");
    expect(moveInNav("", "autopilot", NAV_DIVIDER)).toBe("tree,plan,milestones,graph,autopilot/queue,flows");
    expect(moveInNav("", "graph", NAV_DIVIDER)).toBe("tree,plan,milestones/graph,autopilot,queue,flows");
    expect(moveInNav("", "flows", "tree")).toBe("flows,tree,plan,milestones,graph/autopilot,queue");
  });

  it("stores nothing once the pages are back where they ship", () => {
    expect(moveInNav(moveInNav("", "plan", "tree"), "plan", "tree")).toBe("");
  });

  it("moves nothing for the divider, a page that is not there or a row onto itself", () => {
    for (const [moved, target] of [[NAV_DIVIDER, "tree"], ["atlas", "tree"], ["tree", "atlas"], ["tree", "tree"]] as const) expect(moveInNav("", moved, target)).toBe("");
  });

  it("keeps the place of a page not offered now", () => {
    const rows = navRows("", (view) => view !== "graph");
    expect(rows).toEqual(["tree", "plan", "milestones", NAV_DIVIDER, "autopilot", "queue", "flows"]);
    // Autopilot goes up over the divider, the row above it on screen: Graph stays before it.
    expect(moveInNav("", "autopilot", NAV_DIVIDER)).toBe("tree,plan,milestones,graph,autopilot/queue,flows");
    expect(moveInNav("", "tree", "milestones")).toBe("plan,milestones,tree,graph/autopilot,queue,flows");
  });

  it("makes only values the setting takes and reads back as they were made", () => {
    let value = "";
    for (let i = 0; i < 200; i += 1) {
      const rows = navRows(value, every);
      const moved = rows[(i * 7) % rows.length]!;
      value = moveInNav(value, moved, rows[(i * 5 + 3) % rows.length]!);
      expect(value).toMatch(NAVIGATION_PATTERN);
      expect(writeNavTokens(readNavTokens(value))).toBe(value);
      const { first, second } = order(value);
      expect([...first, ...second].sort()).toEqual([...DEFAULT_NAV_ORDER.first, ...DEFAULT_NAV_ORDER.second].sort());
    }
  });
});

describe("where a page stands, in words", () => {
  it("counts the pages and names the group, not the divider", () => {
    expect(navPlace(navRows("", every), "plan")).toBe("2 of 7, first group");
    expect(navPlace(navRows("", every), "autopilot")).toBe("5 of 7, second group");
    expect(navPlace(navRows("", (view) => view !== "graph"), "autopilot")).toBe("4 of 6, second group");
  });
});
