/**
 * Which workspace the Flows page draws, on All workspaces: the top bar's crumb on a desk, a control beside
 * the page name on a phone. It chooses for this page alone and leaves the page's scope where it is, so
 * its list has no "All workspaces": a diagram belongs to one workspace.
 */
import { Check, ChevronsUpDown } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { chooseFlowsWorkspace, flowsWorkspace, useFlowsPlace } from "@/lib/flows-place";
import { needsYouWords, useFlowsWaiting, waitingByWorkspace } from "@/lib/flows-waiting";
import { useSessionNav } from "@/lib/session";
import { cn } from "@/lib/utils";
import { WorkspaceTile } from "./WorkspaceSwitcher";
import { MARK_CLASS } from "./nav-shared";

/** The page's workspace, or null while the page is still deciding which to open on. */
export function useFlowsWorkspace(): string | null {
  const session = useSessionNav();
  const { workspace } = useFlowsPlace();
  return flowsWorkspace(session, workspace, waitingByWorkspace(useFlowsWaiting()));
}

export function FlowsWorkspaceMenu({ compact = false }: { compact?: boolean }) {
  const { workspaces } = useSessionNav();
  const shown = useFlowsWorkspace();
  const waiting = waitingByWorkspace(useFlowsWaiting());
  const current = workspaces.find(({ slug }) => slug === shown);
  if (!current) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Show flows for: ${current.slug}`}
          title={current.slug}
          data-flows-workspace={current.slug}
          data-scope-name
          className={cn(
            "focus-ring relative flex min-h-0 min-w-0 items-center gap-1.5 text-body font-medium text-foreground transition-colors before:absolute before:inset-x-0 before:content-[''] hover:bg-surface-hover data-[state=open]:bg-surface-selected",
            compact ? "h-[30px] rounded-md border bg-card px-1.5 before:-inset-y-[7px]" : "-ml-1.5 h-7 rounded-md px-1.5 before:-inset-y-1 pointer-coarse:before:-inset-y-2",
          )}
        >
          <WorkspaceTile workspace={current} small />
          <span className={cn("truncate @max-[600px]/top-bar:sr-only", compact && "sr-only")}>{current.slug}</span>
          <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[60dvh] w-60 overflow-y-auto">
        <DropdownMenuLabel className="text-label font-normal tracking-normal normal-case">Show flows for</DropdownMenuLabel>
        {workspaces.map((workspace) => {
          const count = waiting?.get(workspace.slug) ?? 0;
          return (
            <DropdownMenuItem key={workspace.slug} data-flows-workspace-option={workspace.slug} aria-current={workspace.slug === shown ? "true" : undefined} onSelect={() => chooseFlowsWorkspace(workspace.slug)} className="gap-2 text-body">
              <WorkspaceTile workspace={workspace} small />
              <span className="min-w-0 flex-1 truncate">{workspace.slug}</span>
              {count > 0 ? (
                <span className={MARK_CLASS} aria-label={needsYouWords(count) ?? undefined}>
                  <span aria-hidden className="size-1.5 rounded-full bg-[var(--status-task-in_review)] forced-color-adjust-none" />
                  {count}
                </span>
              ) : null}
              <Check aria-hidden className={cn("size-4 shrink-0", workspace.slug !== shown && "opacity-0")} />
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        <p className="m-0 px-2 py-1.5 text-label text-text-tertiary">This page shows one workspace. All workspaces stays your scope.</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
