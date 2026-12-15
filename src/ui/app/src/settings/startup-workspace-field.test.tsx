/**
 * The startup workspace row in General (`machine.startupWorkspace`,
 * StartupWorkspaceField.tsx).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SettingDefinitionView, WorkspaceSettingsEnvelope } from "@/lib/settings";
import { StartupWorkspaceField, startupWorkspaceMissingSlug } from "./StartupWorkspaceField";

const definition: SettingDefinitionView = {
  key: "machine.startupWorkspace",
  category: "machine",
  scope: "global",
  schema: { type: "string", pattern: "^(?:last|all|workspace:[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)$", patternHint: "last, all, or workspace:<slug>" },
  default: "last",
  version: 1,
  sensitivity: "normal",
  ui: {
    label: "Workspace on open",
    description: "Which workspace a fresh hub page opens on: last, all, or workspace:<slug>.",
    control: "select",
    order: 15,
    browserWritable: true,
  },
};

const WORKSPACES = [
  { slug: "staple", prefix: "STA" },
  { slug: "pinecone", prefix: "PIN" },
];

const envelope = (value: string | undefined): WorkspaceSettingsEnvelope =>
  ({
    registry: { categories: [], definitions: [definition] },
    values: {},
    unknownKeys: [],
    global: {
      path: "/home/config.json",
      present: true,
      values:
        value === undefined
          ? {}
          : { [definition.key]: { key: definition.key, scope: "global", value, source: "config", version: 1 } },
    },
  }) as unknown as WorkspaceSettingsEnvelope;

const render = (value: string | undefined, workspaces = WORKSPACES, mode: "hub" | "workspace" = "hub") =>
  renderToStaticMarkup(
    <StartupWorkspaceField
      definition={definition}
      settings={envelope(value)}
      write={async () => null}
      workspaces={workspaces}
      mode={mode}
    />,
  );

describe("the startup workspace Settings row", () => {
  it("defaults to Last used workspace with an enabled combobox and no Changed badge", () => {
    const html = render(undefined);
    expect(html).toMatch(/<button[^>]*role="combobox"[^>]*id="setting-machine\.startupWorkspace"/);
    expect(html).not.toMatch(/<button[^>]*role="combobox"[^>]* disabled=/);
    expect(html).toContain('for="setting-machine.startupWorkspace"');
    expect(html).toContain("Workspace on open");
    expect(html).toContain("Which workspace a new page for all workspaces opens on. Links that name a workspace or view always win.");
    // The page never calls the list of workspaces a "hub".
    expect(html).not.toMatch(/\bhub\b/i);
    expect(html).not.toContain(">Changed<");
    expect(html).not.toContain('aria-label="Reset Workspace on open to default"');
    expect(html).not.toContain("data-startup-workspace-missing");
  });

  it("shows Changed and a Reset button when set to All workspaces or a registered workspace", () => {
    for (const value of ["all", "workspace:pinecone"]) {
      const html = render(value);
      expect(html).toContain(">Changed<");
      expect(html).toContain('aria-label="Reset Workspace on open to default"');
      expect(html).not.toContain("data-startup-workspace-missing");
    }
  });

  it("notes when the configured workspace is not available on this computer in hub mode", () => {
    expect(startupWorkspaceMissingSlug("last", WORKSPACES)).toBeNull();
    expect(startupWorkspaceMissingSlug("all", WORKSPACES)).toBeNull();
    expect(startupWorkspaceMissingSlug("workspace:staple", WORKSPACES)).toBeNull();
    expect(startupWorkspaceMissingSlug("workspace:retired", WORKSPACES)).toBe("retired");

    const html = render("workspace:retired");
    expect(html).toContain('data-startup-workspace-missing="retired"');
    expect(html).toContain("is not available on this computer, so fresh opens fall back to All workspaces.");
    const described = html.match(/<button[^>]*role="combobox"[^>]*aria-describedby="([^"]+)"/)?.[1] ?? "";
    expect(described).toContain("setting-machine.startupWorkspace-note");
    for (const id of described.split(" ")) expect(html, id).toContain(`id="${id}"`);
  });

  it("does not falsely claim another hub workspace is unavailable in single-workspace mode", () => {
    const html = render("workspace:pinecone", [{ slug: "staple", prefix: "STA" }], "workspace");
    expect(html).not.toContain("data-startup-workspace-missing");
    expect(html).not.toContain("not available");
    expect(html).toContain("Applies when Staple opens in hub mode.");
  });
});
