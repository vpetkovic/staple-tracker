/**
 * "Which workspace?" — what a per-workspace section shows when Settings was opened from All
 * workspaces and no workspace has been chosen yet. It asks, with one row per workspace, rather
 * than quietly editing the first one. The picker in the nav's Workspace heading does the same.
 * With no workspace it can open it says so and points at the Workspaces page instead.
 */
import { ChevronRight, FolderPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { openWorkspacesPage } from "@/lib/shell-events";
import type { WorkspaceRef } from "@/lib/types";
import { EmptyState, PageGroup, Rows } from "./page/blocks";

export function WorkspaceChooser({
  workspaces,
  onChoose,
}: {
  workspaces: readonly WorkspaceRef[];
  onChoose: (slug: string) => void;
}) {
  // No workspace this page can open (nothing on the list, or none that opens): asking which
  // would offer an empty choice. This computer's sections still work.
  if (workspaces.length === 0) {
    return (
      <EmptyState
        data-settings-no-workspace=""
        icon={FolderPlus}
        title="No workspace to set these for"
        className="max-w-xl"
        action={
          <Button type="button" variant="outline" size="sm" onClick={openWorkspacesPage}>
            Go to Workspaces
          </Button>
        }
      >
        These settings are set for one workspace at a time. Add a workspace, or fix one that cannot be opened, on the Workspaces page.
      </EmptyState>
    );
  }
  return (
    <PageGroup data-settings-choose-workspace="" title="Which workspace?" hint="Set for one workspace at a time" className="max-w-xl">
      <Rows>
        {workspaces.map((workspace) => (
          <li key={workspace.slug}>
            <button
              type="button"
              data-settings-choose={workspace.slug}
              onClick={() => onChoose(workspace.slug)}
              className="flex h-9 min-h-0 w-full items-center gap-3 px-3 text-left text-body hover:bg-surface-hover focus-ring-inset active:bg-surface-hover"
            >
              <span className="min-w-0 flex-1 truncate">{workspace.slug}</span>
              <span className="shrink-0 font-mono text-label text-text-tertiary">{workspace.prefix}</span>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-text-tertiary" />
            </button>
          </li>
        ))}
      </Rows>
    </PageGroup>
  );
}
