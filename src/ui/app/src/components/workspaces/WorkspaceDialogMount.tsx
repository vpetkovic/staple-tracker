/**
 * MOUNT POINT — the Add workspace dialog. Above the shell in App.tsx, like the other mounts, so
 * the switcher's "Add workspace…", the palette's Workspaces group and the Workspaces page can
 * open it without owning it (`openWorkspaceDialog`, lib/shell-events.ts). Mounted only while a
 * request is held, so each open starts clean.
 *
 * `addFolder` is the folder `?add=` named when the page started (App.tsx reads it, on a page for
 * every workspace only): the dialog opens on it once, and the address loses `add` so a reload
 * does not open it again.
 */
import { useEffect, useState } from "react";
import { onOpenWorkspaceDialog, type WorkspaceDialogRequest } from "@/lib/shell-events";
import { lazyNamed } from "@/lib/lazy";
import { replaceUrl, useBackToClose } from "@/lib/back-to-close";
import { withoutAddFolder } from "@/lib/session-workspace";

/** The dialog loads the first time it opens. */
const WorkspaceDialog = lazyNamed(() => import("./WorkspaceDialog"), "WorkspaceDialog").Component;

export function WorkspaceDialogMount({ addFolder = null }: { addFolder?: string | null }) {
  const [request, setRequest] = useState<WorkspaceDialogRequest | null>(() => (addFolder ? { mode: "folder", path: addFolder } : null));
  useEffect(() => {
    if (addFolder) replaceUrl(withoutAddFolder(window.location.href));
  }, [addFolder]);
  useEffect(() => onOpenWorkspaceDialog(setRequest), []);
  // Phone Back closes the dialog (lib/back-to-close.ts).
  useBackToClose(request !== null, () => setRequest(null));
  if (!request) return null;
  return <WorkspaceDialog request={request} onOpenChange={(open) => (open ? undefined : setRequest(null))} />;
}
