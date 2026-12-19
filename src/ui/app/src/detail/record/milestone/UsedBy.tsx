import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useSession } from "@/lib/session";
import { statusLabel } from "@/lib/settings";
import type { TrackedSource } from "@/lib/types";
import { sourceLabel } from "../milestone-model";

export function UsedBy({ source }: { source?: TrackedSource }) {
  const session = useSession();
  if (source?.usedBy === undefined) return null;
  const outside = source.consumers.filter(c => c.outside).length;
  return (
    <Popover>
      <PopoverTrigger className="nodrag focus-ring shrink-0 rounded-full border px-2 font-sans text-caption text-text-secondary hover:bg-surface-hover pointer-coarse:min-h-0!"
        onClick={event => event.stopPropagation()}>Used by {source.usedBy}</PopoverTrigger>
      <PopoverContent data-used-by-popover="" className="max-h-[var(--radix-popover-content-available-height)] w-[336px] max-w-[calc(100vw-24px)] overflow-y-auto p-3"
        collisionPadding={12} onClick={event => event.stopPropagation()}>
        <div className="mb-1 flex items-baseline justify-between gap-2 text-label">
          <strong className="truncate">{source.name}</strong>
          {(source.agreement || source.revision) && <span className="shrink-0 text-caption text-text-secondary">{sourceLabel(source)}</span>}
        </div>
        {source.consumers.map(c => (
          <button type="button" key={c.workspace + "/" + c.ref} disabled={session.mode === "workspace" && c.workspace !== session.workspaces[0]?.slug}
            onClick={() => session.open(c.workspace, c.issueId ?? c.ref)}
            className="focus-ring-inset flex w-full items-baseline gap-2 border-t py-2 text-left text-label enabled:hover:bg-surface-hover">
            <span className="font-mono text-caption text-text-tertiary">{c.ref}</span>
            <span className="min-w-0 flex-1 truncate">{c.title}</span>
            <span className="text-caption text-text-secondary">{statusLabel(c.status)}</span>
          </button>
        ))}
        {!source.usedBy && <p className="m-0 text-label">No known consumers.</p>}
        {outside > 0 && <p className="m-0 border-t pt-2 text-caption text-text-secondary">{outside} outside this milestone</p>}
        {source.incomplete && <p className="m-0 text-caption text-text-secondary">Some workspaces could not be read. Their tickets are missing from this count.</p>}
      </PopoverContent>
    </Popover>
  );
}
