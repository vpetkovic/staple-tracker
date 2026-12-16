/**
 * Settings → Projects (unified workflow): the workspace's projects as rows, each opening the
 * project dialog, and New project. The list is the page's own `/api/projects` read, refetched
 * on the fingerprint, so a save in the dialog shows here a moment later. See projects-settings.ts.
 */
import { FolderKanban, Plus } from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { KIND_LABELS } from "@/components/projects/projectForm";
import { isResolvedStatus } from "@/lib/settings";
import { useSession } from "@/lib/session";
import { openProjectDialog } from "@/lib/shell-events";
import { EmptyState, PageGroup, Row, Rows, TAP } from "./page/blocks";
import { projectsOf } from "./projects-settings";

export function ProjectsSection({ ws }: { ws: string }) {
  const session = useSession();
  const rows = useMemo(() => projectsOf(session.projects.data ?? [], ws), [session.projects.data, ws]);
  /** Open tasks per project, from the page's list; null when the page lists another workspace's tasks. */
  const open = useMemo(() => {
    const counts = new Map<string, number>();
    let listed = false;
    for (const row of session.issues.data ?? []) {
      if (row.workspace !== ws) continue;
      listed = true;
      const id = row.issue.projectId;
      if (!id || isResolvedStatus(row.issue.status)) continue;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return listed ? counts : null;
  }, [session.issues.data, ws]);
  const create = (
    <Button type="button" size="sm" variant="outline" className={`h-8 min-h-0 ${TAP}`} data-settings-new-project onClick={() => openProjectDialog({ mode: "create", workspace: ws })}>
      <Plus aria-hidden className="size-3.5" />
      New project
    </Button>
  );

  if (session.projects.data && rows.length === 0) {
    return (
      <EmptyState icon={FolderKanban} title="No projects yet" action={create} data-settings-projects="">
        A project is a repository or a folder this workspace's tasks belong to. Tasks filters and groups by it.
      </EmptyState>
    );
  }

  return (
    <PageGroup title="Projects" hint={`${rows.length} in ${ws}`} action={create} data-settings-projects="">
      <Rows>
        {rows.map((row) => {
          const count = open ? (open.get(row.project.id) ?? 0) : null;
          return (
            <Row
              key={row.project.id}
              icon={<FolderKanban aria-hidden className="size-4 text-text-tertiary" />}
              title={row.project.name}
              secondary={<span className="block truncate">{row.project.source ?? KIND_LABELS[row.project.kind]}</span>}
              trailing={
                <>
                  {count !== null ? <span className="text-label text-text-tertiary tabular-nums">{count} open</span> : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className={`h-8 min-h-0 ${TAP}`}
                    aria-label={`Edit project ${row.project.name}`}
                    data-settings-project={row.project.id}
                    onClick={() => openProjectDialog({ mode: "edit", row })}
                  >
                    Edit
                  </Button>
                </>
              }
            />
          );
        })}
      </Rows>
    </PageGroup>
  );
}
