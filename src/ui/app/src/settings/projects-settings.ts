/**
 * SETTINGS → PROJECTS, while the unified workflow is on. Projects left the rail there: Tasks
 * narrows and groups by them (the Filter and Group menus), and they are made, renamed and removed
 * here, one workspace at a time, through the same project dialog the rail's `+` used to open.
 * Without the experiment the section does not exist and the rail keeps its projects.
 */
import type { SettingCategoryView } from "@/lib/settings";
import type { ProjectRow } from "@/lib/types";

export const PROJECTS_CATEGORY: SettingCategoryView = {
  id: "projects",
  label: "Projects",
  description: "The projects this workspace tracks. Tasks filters and groups by them.",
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
