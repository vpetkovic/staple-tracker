/**
 * SETTINGS → PROJECTS: a workspace's projects made, renamed and removed, one workspace at a time,
 * through the project dialog. The one place for it while the unified workflow is on, where projects
 * left the rail and Tasks narrows and groups by them (the Filter and Group menus).
 */
import type { SettingCategoryView } from "@/lib/settings";
import type { ProjectRow } from "@/lib/types";

export const PROJECTS_CATEGORY: SettingCategoryView = {
  id: "projects",
  label: "Projects",
  description: "The projects this workspace tracks.",
  scope: "workspace",
  editor: "fields",
  order: 35,
};

export function isProjectsCategory(id: string | null | undefined): boolean {
  return id === PROJECTS_CATEGORY.id;
}

/** The section's rows: the workspace's projects, by name. */
export function projectsOf(rows: readonly ProjectRow[], workspace: string): ProjectRow[] {
  return rows.filter((row) => row.workspace === workspace).sort((a, b) => a.project.name.localeCompare(b.project.name));
}
