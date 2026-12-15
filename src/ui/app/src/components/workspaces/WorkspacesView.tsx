/**
 * Workspaces, under This computer: every workspace on this computer's list, where each one
 * lives, and which need attention. The rail's foot opens it, and so do the switcher's "Manage
 * workspaces" and the palette.
 *
 * Read from the same list the rail's mark reads (`lib/workspace-list.ts`), so the page and the
 * mark agree and opening the page asks nothing new. Two groups: "Needs attention" (a listed
 * workspace whose folder is not where the list says, or that another device listed and this
 * computer does not have), then "On this computer". A row on this computer opens that workspace
 * on Tasks.
 */
import type { ReactNode } from "react";
import { ChevronRight, Database, FolderGit2, LayoutGrid, MapPin, Plus } from "lucide-react";
import { EmptyState, LoadingState } from "@/components/plain/States";
import { Button } from "@/components/ui/button";
import { useWorkspaceAttention } from "@/components/nav/nav-shared";
import type { AuthError } from "@/lib/api";
import { machineName, useSessionNav } from "@/lib/session";
import { openWorkspaceDialog } from "@/lib/shell-events";
import { useWorkspaceList, workspaceFolderOf, type ListedWorkspace } from "@/lib/workspace-list";
import { cn } from "@/lib/utils";

/** What a row that needs attention says about itself. */
export function attentionChip(row: Pick<ListedWorkspace, "path">, host: { name: string; remote: boolean } | null | undefined = null): string {
  return row.path ? "Folder not found" : `Not on ${machineWords(host)}`;
}

/** "this computer" on it, its name from another device: whose folders these are. */
function machineWords(host: { name: string; remote: boolean } | null | undefined): string {
  const name = machineName(host);
  return name === "This computer" ? "this computer" : name;
}

/** Where a workspace lives, as the row shows it: its folder, or that Staple keeps it. */
export function locationText(row: Pick<ListedWorkspace, "path">): string {
  if (!row.path) return "No folder here";
  return workspaceFolderOf(row.path) ?? "No folder · kept by Staple";
}

function Tile({ row, dashed = false }: { row: ListedWorkspace; dashed?: boolean }) {
  const letter = (row.prefix || row.slug).slice(0, 1).toUpperCase();
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-md text-[11px] leading-none font-semibold",
        dashed ? "border border-dashed border-border-strong text-text-tertiary" : "bg-foreground text-background",
      )}
    >
      {letter}
    </span>
  );
}

function Group({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  return (
    <section aria-label={label} data-workspaces-group={label}>
      <h2 className="m-0 flex h-8 items-center gap-2 border-b bg-surface-sunken px-page text-label font-medium text-text-secondary">
        {label}
        <span className="font-normal text-text-tertiary tabular-nums">{count}</span>
      </h2>
      <ul role="list" className="m-0 flex flex-col p-0">
        {children}
      </ul>
    </section>
  );
}

export function WorkspacesView(_props: { onAuthError: (error: AuthError) => void }) {
  const session = useSessionNav();
  const rows = useWorkspaceList({ hub: session.mode === "hub", registryVersion: session.registryVersion });
  const attention = useWorkspaceAttention();
  if (rows === null) return <LoadingState label="Reading your list of workspaces" />;
  const here = rows.filter((row) => row.available);
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={LayoutGrid}
        title="No workspaces on your list yet"
        action={
          <Button onClick={() => openWorkspaceDialog({ mode: "folder" })}>
            <Plus aria-hidden />
            Add workspace
          </Button>
        }
      >
        A workspace keeps one project's tasks in a small database inside the project's folder.
      </EmptyState>
    );
  }
  // Choosing a workspace from a page about this computer lands on its Tasks (`afterWorkspaceSwitch`).
  const open = (slug: string) => session.setWs(slug);
  return (
    <div data-workspaces-view className="h-full overflow-y-auto">
      {attention.rows.length > 0 ? (
        <Group label="Needs attention" count={attention.rows.length}>
          {attention.rows.map((row) => (
            <li key={row.slug} data-workspace-row={row.slug} className="flex min-h-14 items-center gap-3 border-b px-page py-2">
              <Tile row={row} dashed />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-body font-medium text-foreground">{row.slug}</span>
                  <span className="font-mono text-caption text-text-tertiary">{row.prefix}</span>
                </span>
                <span className="flex min-w-0 items-center gap-1.5 text-label text-text-secondary">
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-[var(--status-task-todo)] forced-color-adjust-none" />
                  {attentionChip(row, session.host)}
                  {row.path ? (
                    <span className="truncate font-mono text-caption text-text-tertiary" title={row.path}>
                      · was at {locationText(row)}
                    </span>
                  ) : null}
                </span>
              </span>
              <Button variant="outline" size="sm" onClick={() => openWorkspaceDialog({ mode: "locate", slug: row.slug })}>
                <MapPin aria-hidden />
                Locate…
              </Button>
            </li>
          ))}
        </Group>
      ) : null}
      <Group label={`On ${machineWords(session.host)}`} count={here.length}>
        {here.map((row) => {
          const folder = workspaceFolderOf(row.path);
          return (
            <li key={row.slug} className="border-b">
              <button
                type="button"
                data-workspace-row={row.slug}
                onClick={() => open(row.slug)}
                className="flex min-h-11 w-full min-w-0 items-center gap-3 px-page py-1.5 text-left hover:bg-surface-hover focus-ring-inset"
              >
                <Tile row={row} />
                <span className="flex w-60 min-w-0 shrink-0 items-center gap-2 max-md:w-auto max-md:flex-1">
                  <span className="truncate text-body font-medium text-foreground">{row.slug}</span>
                  <span className="font-mono text-caption text-text-tertiary">{row.prefix}</span>
                </span>
                <span className="flex min-w-0 flex-1 items-center gap-1.5 text-text-secondary max-md:hidden" title={folder ?? row.path}>
                  {folder ? <FolderGit2 aria-hidden className="size-3.5 shrink-0 text-text-tertiary" /> : <Database aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />}
                  <span className="truncate font-mono text-label">{locationText(row)}</span>
                </span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-text-tertiary" />
              </button>
            </li>
          );
        })}
      </Group>
    </div>
  );
}
