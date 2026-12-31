/**
 * The page's reads of which experiments are on (`lib/labs.ts`): every read fails closed, a view
 * behind an experiment lands in exactly one of open / on / mixed / off for the page's scope, and
 * the navigation leaves out what is off everywhere in scope. Invented flags and workspaces only.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hiddenViews, labEnabled, labScope, listWords, registerViewGate, viewGate, viewGateFlag, type LabsMap } from "./labs";
import type { WorkspaceScope } from "./session";

const WORKSPACES = [
  { slug: "alpha", prefix: "ALP" },
  { slug: "beta", prefix: "BET" },
  { slug: "gamma", prefix: "GAM" },
];
const hub = (ws = ""): WorkspaceScope => ({ mode: "hub", ws, workspaces: WORKSPACES });
const single = (slug: string): WorkspaceScope => ({ mode: "workspace", ws: "", workspaces: [{ slug, prefix: "ONE" }] });

const LABS: LabsMap = {
  computer: { diffs: false, timeline: true },
  workspaces: {
    alpha: { flows: true, retract: false },
    beta: { flows: false, retract: false },
    gamma: { flows: false, retract: false },
  },
};

describe("labEnabled", () => {
  it("reads a computer flag from this computer whatever the workspace", () => {
    expect(labEnabled(LABS, "timeline")).toBe(true);
    expect(labEnabled(LABS, "timeline", "beta")).toBe(true);
    expect(labEnabled(LABS, "diffs", "alpha")).toBe(false);
    expect(labScope(LABS, "timeline")).toBe("computer");
  });

  it("reads a workspace flag in its workspace, and on All workspaces as on anywhere", () => {
    expect(labEnabled(LABS, "flows", "alpha")).toBe(true);
    expect(labEnabled(LABS, "flows", "beta")).toBe(false);
    expect(labEnabled(LABS, "flows")).toBe(true);
    expect(labEnabled(LABS, "retract")).toBe(false);
    expect(labScope(LABS, "flows")).toBe("workspace");
  });

  it("fails closed: no map, an unknown workspace or an unknown id reads off", () => {
    expect(labEnabled(undefined, "flows", "alpha")).toBe(false);
    expect(labEnabled(LABS, "flows", "nowhere")).toBe(false);
    expect(labEnabled(LABS, "unknown")).toBe(false);
    expect(labEnabled(LABS, "unknown", "alpha")).toBe(false);
    // A value that is not exactly true is not on.
    expect(labEnabled({ computer: {}, workspaces: { alpha: { flows: "yes" as unknown as boolean } } }, "flows", "alpha")).toBe(false);
  });
});

describe("listWords", () => {
  it("joins names as a sentence does", () => {
    expect(listWords([])).toBe("");
    expect(listWords(["a"])).toBe("a");
    expect(listWords(["a", "b"])).toBe("a and b");
    expect(listWords(["a", "b", "c"])).toBe("a, b and c");
  });
});

describe("a view behind an experiment", () => {
  let undo: Array<() => void> = [];
  beforeEach(() => {
    undo = [registerViewGate("graph", "flows"), registerViewGate("milestones", "diffs", "computer")];
  });
  afterEach(() => {
    for (const take of undo) take();
  });

  it("gates Pages on this computer and leaves ordinary views open", () => {
    for (const take of undo) take();
    undo = [];
    expect(viewGateFlag("graph")).toBeUndefined();
    expect(viewGate(LABS, "graph", hub())).toEqual({ state: "open" });
    expect([...hiddenViews(LABS, hub("beta"))]).toEqual(["pages"]);
    expect(viewGate({ ...LABS, computer: { pages: true } }, "pages", hub()).state).toBe("on");
  });

  it("refuses a second gate on one view", () => {
    expect(() => registerViewGate("graph", "retract")).toThrow(/already gated/);
  });

  it("refuses a gate on Inbox alone: it always leads the phone's tabs, and any other gated view is passed over for one", () => {
    expect(() => registerViewGate("attention", "retract")).toThrow(/always on the phone's tab bar/);
    expect(viewGateFlag("attention")).toBeUndefined();
    for (const view of ["tree", "plan", "autopilot", "queue"] as const) undo.push(registerViewGate(view, "retract"));
    expect(viewGateFlag("tree")).toBe("retract");
  });

  it("says a computer experiment is this computer's even with no map", () => {
    expect(viewGate(undefined, "milestones", hub("alpha"))).toEqual({ state: "off", flag: "diffs", scope: "computer" });
  });

  it("is on where its workspace flag is on", () => {
    expect(viewGate(LABS, "graph", hub("alpha"))).toEqual({ state: "on", flag: "flows" });
    expect(viewGate(LABS, "graph", single("alpha"))).toEqual({ state: "on", flag: "flows" });
  });

  it("is off in a workspace where it is off, naming where else it is on", () => {
    expect(viewGate(LABS, "graph", hub("beta"))).toEqual({ state: "off", flag: "flows", scope: "workspace", ws: "beta", onElsewhere: ["alpha"] });
    // A window on one workspace knows no other.
    expect(viewGate(LABS, "graph", single("beta"))).toEqual({ state: "off", flag: "flows", scope: "workspace", ws: "beta", onElsewhere: [] });
  });

  it("on All workspaces is mixed while on in some, in the page's workspace order", () => {
    const labs: LabsMap = { ...LABS, workspaces: { ...LABS.workspaces, gamma: { flows: true } } };
    expect(viewGate(labs, "graph", hub())).toEqual({ state: "mixed", flag: "flows", on: ["alpha", "gamma"], skipped: ["beta"] });
  });

  it("on All workspaces is on when on in all, and off in every workspace when on in none", () => {
    const all: LabsMap = { computer: {}, workspaces: { alpha: { flows: true }, beta: { flows: true }, gamma: { flows: true } } };
    expect(viewGate(all, "graph", hub())).toEqual({ state: "on", flag: "flows" });
    const none: LabsMap = { computer: {}, workspaces: { alpha: { flows: false }, beta: { flows: false }, gamma: { flows: false } } };
    expect(viewGate(none, "graph", hub())).toEqual({ state: "off", flag: "flows", scope: "workspace", ws: null, onElsewhere: [] });
  });

  it("follows a computer flag on this computer, whatever the workspace", () => {
    expect(viewGate(LABS, "milestones", hub("alpha"))).toEqual({ state: "off", flag: "diffs", scope: "computer" });
    expect(viewGate(LABS, "milestones", hub())).toEqual({ state: "off", flag: "diffs", scope: "computer" });
    const on: LabsMap = { ...LABS, computer: { diffs: true } };
    expect(viewGate(on, "milestones", hub("beta"))).toEqual({ state: "on", flag: "diffs" });
  });

  it("fails closed with no map: off, and left out of the navigation", () => {
    expect(viewGate(undefined, "graph", hub("alpha")).state).toBe("off");
    expect([...hiddenViews(undefined, hub())].sort()).toEqual(["graph", "milestones", "pages"]);
  });

  it("is left out of the navigation only while off everywhere in scope", () => {
    expect([...hiddenViews(LABS, hub("beta"))].sort()).toEqual(["graph", "milestones", "pages"]);
    // On in one workspace of All workspaces: listed.
    expect([...hiddenViews(LABS, hub())]).toEqual(["pages", "milestones"]);
    expect([...hiddenViews(LABS, hub("alpha"))]).toEqual(["pages", "milestones"]);
  });
});
