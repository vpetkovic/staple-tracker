import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useSession } from "@/lib/session";
import { statusLabel } from "@/lib/settings";
import type { TrackedSource } from "@/lib/types";
import { sourceLabel } from "../milestone-model";

export function UsedBy({ source }: { source?: TrackedSource }) {
  const session = useSession();
  if (source?.usedBy === undefined) return null;
  const outside = source.consumers.filter(c => c.outside).length;
  // The absolute hit area starts inside both borders. Its 14px content plus 15px per side reaches 44px.
  return (
    <Popover>
      <PopoverTrigger className="nodrag focus-ring relative shrink-0 whitespace-nowrap rounded-full border px-2 font-sans text-caption text-text-secondary hover:bg-surface-hover pointer-coarse:min-h-0! pointer-coarse:before:absolute pointer-coarse:before:-inset-y-[15px] pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']"
        onClick={event => event.stopPropagation()}>Used by {source.usedBy}</PopoverTrigger>
      <PopoverContent data-used-by-popover="" className="max-h-[var(--radix-popover-content-available-height)] w-[336px] max-w-[calc(100vw-24px)] overflow-y-auto p-3"
        collisionPadding={12} onClick={event => event.stopPropagation()}>
        <div className="mb-1 flex items-baseline justify-between gap-2 text-label">
          <strong className="truncate">{source.name}</strong>
          {(source.agreement || source.revision) && <span className="shrink-0 text-caption text-text-secondary">{sourceLabel(source)}</span>}
        </div>
        {source.consumers.map(c => (
          <div key={c.workspace + "/" + c.ref} className="border-t py-0.5">
            <button type="button" disabled={session.mode === "workspace" && c.workspace !== session.workspaces[0]?.slug}
              onClick={() => session.open(c.workspace, c.issueId ?? c.ref)}
              className="focus-ring-inset -mx-1 flex w-[calc(100%+0.5rem)] items-baseline gap-2 rounded-md px-1 py-1.5 text-left text-label enabled:hover:bg-surface-hover">
              <span className="font-mono text-caption text-text-tertiary">{c.ref}</span>
              <span className="min-w-0 flex-1 truncate">{c.title}</span>
              <span className="text-caption text-text-secondary">{statusLabel(c.status)}</span>
            </button>
          </div>
        ))}
        {!source.usedBy && <p className="m-0 text-label">No known consumers.</p>}
        {outside > 0 && <p className="m-0 border-t pt-2 text-caption text-text-secondary">{outside} outside this milestone</p>}
        {source.incomplete && <p className="m-0 text-caption text-text-secondary">Some workspaces could not be read. Their tickets are missing from this count.</p>}
      </PopoverContent>
    </Popover>
  );
}
