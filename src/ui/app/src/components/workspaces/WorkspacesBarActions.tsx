/**
 * The top bar's actions on Workspaces: "Find in folder" (outline) and "Add workspace", the one
 * filled button in the chrome there (New task stays on `C` and in the palette). Not drawn while
 * the list is empty: the first run carries its own actions. Its own small file, so the shell does
 * not load the page's chunk to draw two buttons.
 */
import { FolderSearch, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { openWorkspaceDialog } from "@/lib/shell-events";

const BAR_BUTTON =
  "relative h-control-md gap-1.5 rounded-lg px-3 text-body pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-1.5 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']";

export function WorkspacesBarActions() {
  return (
    <>
      <Button variant="outline" data-top-find-workspaces className={BAR_BUTTON} onClick={() => openWorkspaceDialog({ mode: "find" })}>
        <FolderSearch aria-hidden className="size-4" />
        Find in folder
      </Button>
      <Button data-top-add-workspace aria-keyshortcuts="N" className={BAR_BUTTON} onClick={() => openWorkspaceDialog({ mode: "folder" })}>
        <Plus aria-hidden className="size-4" />
        Add workspace
      </Button>
    </>
  );
}
