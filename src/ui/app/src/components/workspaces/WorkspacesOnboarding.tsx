/**
 * The first run: a computer with no workspace on its list. Drawn by the Workspaces page inside
 * the real shell (the rail is live, every other view shows its ordinary empty state), and where a
 * page for every workspace lands when the list is empty (`startupView` in lib/session-workspace.ts).
 *
 * One filled way in, "Add a folder", and three quieter rows for the others. The top bar draws
 * neither Add workspace nor Find in folder here: an empty state's action is drawn nowhere else.
 * The sentence names the computer the folders are on, which is the host's name on a page open
 * from another device.
 */
import { ChevronRight, Database, FolderPlus, FolderSearch, LayoutGrid, Link2, type LucideIcon } from "lucide-react";
import { CommandLine } from "@/components/plain/States";
import { Button } from "@/components/ui/button";
import { useSessionNav } from "@/lib/session";
import { openWorkspaceDialog, type WorkspaceDialogRequest } from "@/lib/shell-events";

/** Where the folder lives, in the first run's sentence: the host's name, always. */
export function onboardingSentence(host: { name: string; remote: boolean } | null | undefined): string {
  const lead = "A workspace keeps one project's tasks in a small database inside the project's folder.";
  if (!host?.name) return `${lead} The folder is on the computer that runs Staple.`;
  return `${lead} Staple is running on ${host.name}, so that is where the folder lives.`;
}

/** The three quieter ways in, in order. */
export const ONBOARDING_ROWS: ReadonlyArray<{ icon: LucideIcon; title: string; line: string; request: WorkspaceDialogRequest }> = [
  { icon: Database, title: "Create one without a folder", line: "For work that is not tied to a project. Staple keeps it in its own folder.", request: { mode: "global" } },
  { icon: FolderSearch, title: "Find workspaces in a folder", line: "Search a folder for workspaces that already exist.", request: { mode: "find" } },
  { icon: Link2, title: "Join from a link", line: "Paste a share link from a teammate.", request: { mode: "link" } },
];

export function WorkspacesOnboarding() {
  const session = useSessionNav();
  return (
    <div data-workspaces-onboarding className="flex h-full overflow-y-auto">
      <div className="m-auto flex w-full max-w-[34rem] flex-col items-center gap-3 px-4 py-10 text-center">
        <span aria-hidden className="flex size-12 items-center justify-center rounded-xl bg-surface-sunken text-text-secondary">
          <LayoutGrid className="size-5" />
        </span>
        <h2 className="m-0 text-[15px] font-semibold text-foreground">Add your first workspace</h2>
        <p className="m-0 max-w-[34rem] text-[14px] text-text-secondary">{onboardingSentence(session.host)}</p>
        <Button data-onboarding-add className="mt-1 h-9 gap-1.5" onClick={() => openWorkspaceDialog({ mode: "folder" })}>
          <FolderPlus aria-hidden className="size-4" />
          Add a folder
        </Button>
        <ul role="list" className="m-0 mt-2 w-[30rem] max-w-full divide-y overflow-hidden rounded-lg border p-0 text-left">
          {ONBOARDING_ROWS.map((row) => (
            <li key={row.title}>
              <button
                type="button"
                data-onboarding-way={row.request.mode}
                onClick={() => openWorkspaceDialog(row.request)}
                className="flex min-h-13 w-full items-center gap-3 px-3 py-2 text-left hover:bg-surface-hover focus-ring-inset"
              >
                <row.icon aria-hidden className="size-4 shrink-0 text-text-tertiary" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-body font-medium text-foreground">{row.title}</span>
                  <span className="text-label text-text-secondary">{row.line}</span>
                </span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-text-tertiary" />
              </button>
            </li>
          ))}
        </ul>
        <p className="m-0 mt-2 flex flex-wrap items-center justify-center gap-2 text-label text-text-tertiary">
          From a terminal, in a project folder:
          <CommandLine text="staple init" />
        </p>
      </div>
    </div>
  );
}
