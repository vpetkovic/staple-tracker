/**
 * "Which workspace?" — what a per-workspace section shows when Settings was opened from All
 * workspaces and no workspace has been chosen yet. It asks, with one row per workspace, rather
 * than quietly editing the first one. The picker in the nav's Workspace heading does the same.
 */
import { ChevronRight } from "lucide-react";
import type { WorkspaceRef } from "@/lib/types";
import { PageGroup, Rows } from "./page/blocks";

export function WorkspaceChooser({
  workspaces,
  onChoose,
}: {
  workspaces: readonly WorkspaceRef[];
  onChoose: (slug: string) => void;
}) {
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
