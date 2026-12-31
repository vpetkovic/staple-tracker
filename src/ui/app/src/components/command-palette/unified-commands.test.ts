/**
 * The palette while the unified workflow is on: "Go to" in the rail's order with the lenses, the
 * old names finding the new places, and projects reachable without the rail. With it off the
 * context carries no `unified` and every command is what `commands.test.ts` pins.
 */
import { describe, expect, it } from "vitest";
import type { Project, ProjectRow } from "../../lib/types";
import { buildCommands, filterCommands, type PaletteContext, type PaletteCommand } from "./commands";

const context = (overrides: Partial<PaletteContext> = {}): PaletteContext => ({
  planningEnabled: true,
  unified: true,
  selection: null,
  selectionStatus: null,
  view: "attention",
  ws: "",
  assignee: "",
  workspaces: [{ slug: "acme", prefix: "APP" }],
  hub: false,
  ...overrides,
});
const goTo = (commands: readonly PaletteCommand[]) => commands.filter((command) => command.id.startsWith("view:")).map((command) => command.label);
const top = (query: string, over: Partial<PaletteContext> = {}) => filterCommands(buildCommands(context(over)), query)[0];

describe("Go to, with the unified workflow on", () => {
  it("lists the rail in its order, the lenses after the work, and no Graph or Plan of their own", () => {
    expect(goTo(buildCommands(context({ view: "queue" })))).toEqual([
      "Go to Inbox",
      "Go to Tasks",
      "Go to Features",
      "Go to Milestones",
      "Go to Pages",
      "Go to Tasks › Graph",
      "Go to Features › Ideas",
      "Go to Features › Roadmap",
      "Go to Features › Timeline",
      "Go to Autopilot",
      "Go to Flows",
      "Go to Estimates",
      "Go to Usage",
      "Go to Analytics",
    ]);
  });

  it("leaves out the page on screen but keeps its lenses, and offers Features everywhere", () => {
    const onFeatures = goTo(buildCommands(context({ view: "plan" })));
    expect(onFeatures).not.toContain("Go to Features");
    expect(onFeatures).toContain("Go to Features › Roadmap");
    expect(goTo(buildCommands(context({ view: "graph" })))).not.toContain("Go to Tasks › Graph");
    const all = goTo(buildCommands(context({ hub: true, ws: "", planningEnabled: false })));
    expect(all).toContain("Go to Features");
    expect(goTo(buildCommands(context({ planningEnabled: false })))).toContain("Go to Features");
  });

  it("opens Features on its lens and the graph by its view id", () => {
    const commands = buildCommands(context());
    expect(commands.find((command) => command.id === "view:plan:horizons")?.action).toEqual({ type: "view", view: "plan", lens: "horizons" });
    expect(commands.find((command) => command.id === "view:graph")?.action).toEqual({ type: "view", view: "graph" });
  });
});

describe("the old names, with the unified workflow on", () => {
  it("find the new places and say what they were called, once", () => {
    expect(top("plan")).toMatchObject({ label: "Go to Features", hint: "was Plan" });
    expect(top("horizons")).toMatchObject({ label: "Go to Features › Roadmap", hint: "was Horizons" });
    // Its own name says Graph, so it needs no hint.
    expect(top("graph")).toMatchObject({ label: "Go to Tasks › Graph" });
    expect(top("graph")?.hint).toBeUndefined();
    // Initiative finds Milestones, and the page never says the word.
    expect(top("initiative")).toMatchObject({ label: "Go to Milestones" });
    expect(top("initiative")?.hint).toBeUndefined();
    // Found by its own name, no hint.
    expect(top("features")?.hint).toBeUndefined();
  });

  it("are not offered while the workflow is off", () => {
    const off = (query: string) => filterCommands(buildCommands(context({ unified: undefined })), query)[0];
    expect(off("plan")).toMatchObject({ label: "Go to Plan" });
    expect(off("plan")?.hint).toBeUndefined();
    expect(off("horizons")?.label ?? "").not.toContain("Roadmap");
    expect(buildCommands(context({ unified: undefined })).some((command) => command.id.startsWith("project:"))).toBe(false);
  });
});

describe("projects, with the unified workflow on", () => {
  const project = (id: string, name: string): Project =>
    ({ id, slug: name.toLowerCase(), name, kind: "unmanaged", sourceKind: null, source: null, createdAt: "", updatedAt: "" }) as Project;
  const rows: ProjectRow[] = [
    { workspace: "acme", project: project("p-1", "Docs") },
    { workspace: "globex", project: project("p-2", "Site") },
  ];

  it("are made and edited from the palette, named with their workspace when the list spans several", () => {
    const commands = buildCommands(context({ hub: true, ws: "", projects: rows }));
    expect(commands.find((command) => command.id === "project:new")?.action).toEqual({ type: "projectDialog", request: { mode: "create", workspace: undefined } });
    const edit = commands.find((command) => command.id === "project:edit:globex:p-2");
    expect(edit).toMatchObject({ label: "Project settings: Site", hint: "globex", action: { type: "projectDialog", request: { mode: "edit", row: rows[1] } } });
    const one = buildCommands(context({ projects: rows.slice(0, 1) }));
    expect(one.find((command) => command.id === "project:new")?.action).toEqual({ type: "projectDialog", request: { mode: "create", workspace: "acme" } });
    expect(one.find((command) => command.id === "project:edit:acme:p-1")?.hint).toBeUndefined();
  });
});

it("finds Roadmap, Milestones and New milestone by the former horizon name", () => {
  const hits = filterCommands(buildCommands(context()), "horizon");
  expect(hits.map(hit => hit.id)).toEqual(expect.arrayContaining(["view:plan:horizons", "view:milestones", "create:milestone"]));
});
