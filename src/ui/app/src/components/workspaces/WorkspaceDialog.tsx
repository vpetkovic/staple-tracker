/**
 * Adding, finding and locating a workspace, from the page.
 *
 * Today this dialog names the terminal command for each way in, with Copy: it is what every
 * entry point (the switcher's footer, the palette, the Workspaces page) opens, and what it says
 * is true on this computer now. The folder browser and its preview take over its body without
 * changing how it is opened (`openWorkspaceDialog`).
 *
 * A page open from another device names the computer the command runs on: the folders are that
 * computer's, not this device's.
 */
import { CommandLine } from "@/components/plain/States";
import { PHONE_SHEET_CLASS } from "@/components/CreateIssueDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useSessionNav } from "@/lib/session";
import type { WorkspaceDialogRequest } from "@/lib/shell-events";
import { useReturnFocus } from "@/lib/return-focus";

interface DialogCopy {
  title: string;
  description: string;
  steps: ReadonlyArray<{ lead: string; command: string }>;
}

/** What the dialog says for each way in. Pure, so the words are pinned without a DOM. */
export function workspaceDialogCopy(request: WorkspaceDialogRequest, host: { name: string; remote: boolean } | null | undefined): DialogCopy {
  const where = host?.remote && host.name ? `in a terminal on ${host.name}` : "in a terminal";
  switch (request.mode) {
    case "global":
      return {
        title: "Create a workspace without a folder",
        description: "For work that is not tied to a project folder. Staple keeps it in its own folder.",
        steps: [{ lead: `Run this ${where}, with the name you want:`, command: "staple init --global <name>" }],
      };
    case "find":
      return {
        title: "Find workspaces in a folder",
        description: "Staple reads the folders under the one you name, six levels deep, and adds only what you choose.",
        steps: [{ lead: `Run this ${where}:`, command: "staple discover <folder>" }],
      };
    case "locate":
      return {
        title: `Locate ${request.slug}`,
        description: "Show Staple where this workspace is now. Nothing in the folder changes.",
        steps: [{ lead: `Run this ${where}, with the folder that holds ${request.slug} now:`, command: "staple add <folder> --yes" }],
      };
    case "folder":
      return {
        title: "Add workspace",
        description: "A workspace keeps one project's tasks in a small database inside the project's folder.",
        steps: [
          { lead: `To make one, run this ${where}, in the project's folder:`, command: "staple init" },
          { lead: "To add a folder that already holds one:", command: "staple add <folder> --yes" },
        ],
      };
  }
}

/**
 * Where the focus goes when the dialog closes: where it was when it opened, else the workspace
 * switcher's trigger. The switcher's "Add workspace…" row is gone by the time the dialog closes
 * (its list closed to open this), and the focus must not fall to the page's body.
 */
function useFocusBack(): (event: Event) => void {
  const back = useReturnFocus(true);
  return (event) => {
    back(event);
    if (event.defaultPrevented) return;
    const trigger = document.querySelector<HTMLElement>("button[data-workspace-switcher]");
    if (!trigger) return;
    event.preventDefault();
    trigger.focus();
  };
}

export function WorkspaceDialog({ request, onOpenChange }: { request: WorkspaceDialogRequest; onOpenChange: (open: boolean) => void }) {
  const session = useSessionNav();
  const copy = workspaceDialogCopy(request, session.host);
  const focusBack = useFocusBack();
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent data-workspace-dialog={request.mode} className={`sm:max-w-lg ${PHONE_SHEET_CLASS}`} onCloseAutoFocus={focusBack}>
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          {copy.steps.map((step) => (
            <div key={step.command} className="flex flex-col gap-1.5">
              <p className="m-0 text-body text-text-secondary">{step.lead}</p>
              <CommandLine text={step.command} className="w-full" />
            </div>
          ))}
          <p className="m-0 text-label text-text-tertiary">
            {request.mode === "locate" ? "Your list updates here by itself, in every open tab." : "The new workspace appears here by itself, in every open tab."}
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
