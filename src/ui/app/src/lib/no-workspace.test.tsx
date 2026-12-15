/**
 * A page for every workspace with none it can open (the first run): what still works and what
 * is not offered. A task needs a workspace, so New task is not; this computer's settings load
 * all the same, and a workspace's own sections say there is none rather than ask which.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkspaceChooser } from "@/settings/WorkspaceChooser";
import { canCreateTask } from "./session";
import { withComputerHalves, workspaceSettings, type WorkspaceSettingsEnvelope } from "./settings";

describe("canCreateTask", () => {
  it("is false only on a page for every workspace with none to put a task in", () => {
    expect(canCreateTask({ mode: "hub", workspaces: [] })).toBe(false);
    expect(canCreateTask({ mode: "hub", workspaces: [{ slug: "acme-app", prefix: "ACM" }] })).toBe(true);
    // A one-workspace page always has its workspace.
    expect(canCreateTask({ mode: "workspace", workspaces: [] })).toBe(true);
  });
});

describe("withComputerHalves", () => {
  it("puts this computer's registry and config.json over the vocabulary on screen", () => {
    const base = workspaceSettings();
    const registry: WorkspaceSettingsEnvelope["registry"] = {
      categories: [{ id: "machine", label: "General", description: "", scope: "global", order: 1 } as WorkspaceSettingsEnvelope["registry"]["categories"][number]],
      definitions: [],
    };
    const global = { path: "/home/someone/.staple/config.json", present: true, values: {} };
    const next = withComputerHalves({ ...base, values: { stale: {} as never }, unknownKeys: ["old"] }, registry, global);
    expect(next.registry).toBe(registry);
    expect(next.global).toBe(global);
    // The vocabulary stays; no workspace means no workspace values.
    expect(next.statuses).toBe(base.statuses);
    expect(next.values).toEqual({});
    expect(next.unknownKeys).toEqual([]);
    // An older server that sends neither keeps what is on screen.
    expect(withComputerHalves(base, undefined, undefined).registry).toBe(base.registry);
  });
});

describe("WorkspaceChooser", () => {
  it("says there is no workspace to set them for and points at Workspaces, instead of an empty choice", () => {
    const html = renderToStaticMarkup(<WorkspaceChooser workspaces={[]} onChoose={() => {}} />);
    expect(html).toContain("data-settings-no-workspace");
    expect(html).toContain("No workspace to set these for");
    expect(html).toContain("Go to Workspaces");
    expect(html).not.toContain("Which workspace?");
  });

  it("asks which workspace when there are some", () => {
    const html = renderToStaticMarkup(<WorkspaceChooser workspaces={[{ slug: "acme-app", prefix: "ACM" }]} onChoose={() => {}} />);
    expect(html).toContain("Which workspace?");
    expect(html).toContain('data-settings-choose="acme-app"');
  });
});
