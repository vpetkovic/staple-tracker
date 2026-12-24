/**
 * THE USED-BY POPOVER (I-STA-9 DESIGN-SPEC §4.1.3, §4.4.1): the producer's view from the milestone.
 * The trigger reads `Used by 2 · 1 behind`, the behind count amber. It opens on click and Enter,
 * never on hover, because it holds buttons: the source's name and revision, one row per ticket
 * that uses it with its pill and verdict (eight at most, then `and N more`), and a line for the
 * tickets outside the milestone.
 */
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Rev, SourceKindIcon, toneOfPill, toneOfWords, VerdictDot } from "@/components/coordination/standing";
import { StatusIcon } from "@/components/task-list";
import { SeeWhatChanged } from "@/components/review/SeeWhatChanged";
import { useSession } from "@/lib/session";
import { statusCategory, statusLabel } from "@/lib/settings";
import type { TrackedSource } from "@/lib/types";
import { dayLabel } from "@/views/plan/plan-model";
import { sourceLabel } from "../milestone-model";

/** At most this many tickets are listed; the rest are counted. */
export const USED_BY_LIMIT = 8;

/** How many of a source's users are behind it: the server's count, else the pills it sent. */
export function behindOf(source: TrackedSource): number {
  return source.behindCount ?? source.consumers.filter((consumer) => consumer.state === "behind").length;
}

export function UsedBy({ source, compact = false }: { source?: TrackedSource; compact?: boolean }) {
  const session = useSession();
  if (source?.usedBy === undefined) return null;
  const outside = source.consumers.filter((c) => c.outside).length;
  const behind = behindOf(source);
  // The milestone's own work first, in its order; the tickets outside it after their line.
  const ordered = [...source.consumers.filter((c) => !c.outside), ...source.consumers.filter((c) => c.outside)];
  const listed = ordered.slice(0, USED_BY_LIMIT);
  const firstOutside = listed.find((c) => c.outside);
  const more = source.consumers.length - listed.length;
  const revision = source.revision ?? null;
  const day = source.revisedAt ? dayLabel(source.revisedAt.slice(0, 10), false) : null;
  // The absolute hit area starts inside both borders. Its 14px content plus 15px per side reaches 44px.
  return (
    <Popover>
      <PopoverTrigger
        className="nodrag focus-ring relative shrink-0 rounded-full border px-2 font-sans text-caption whitespace-nowrap text-text-secondary hover:bg-surface-hover pointer-coarse:min-h-0! pointer-coarse:before:absolute pointer-coarse:before:-inset-y-[15px] pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']"
        aria-label={`Used by ${source.usedBy}${behind ? ` · ${behind} behind` : ""}`}
        data-used-by={source.id}
        onClick={(event) => event.stopPropagation()}
      >
        {compact ? source.usedBy : `Used by ${source.usedBy}`}
        {behind ? <span className="text-[var(--plain-tight-fg)]"> · {behind} behind</span> : null}
      </PopoverTrigger>
      <PopoverContent
        data-used-by-popover=""
        side="bottom"
        align="start"
        className="max-h-[var(--radix-popover-content-available-height)] w-[336px] max-w-[calc(100vw-24px)] overflow-y-auto p-3"
        collisionPadding={12}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-2 flex items-center gap-2 text-label">
          <SourceKindIcon kind={source.kind} />
          <strong className="min-w-0 flex-1 truncate font-medium">{source.name}</strong>
          {revision ? <Rev pill={{ state: "current", text: revision }} /> : <span className="shrink-0 text-caption text-text-secondary">{sourceLabel(source)}</span>}
          {day ? <span className="shrink-0 text-caption text-text-tertiary">{day}</span> : null}
        </div>
        {source.consumers.length > 0 ? <p className="m-0 mb-1 text-caption text-text-tertiary">Used by</p> : null}
        {listed.map((c) => {
          const verdict = c.compatibility ?? null;
          const tone = verdict ? toneOfWords(verdict) : toneOfPill(c.state);
          return (
            <div key={c.workspace + "/" + c.ref}>
            {c === firstOutside ? (
              <p className="m-0 border-t pt-2 pb-1 text-caption text-text-secondary" data-used-by-outside="">
                {outside} {listed.some((each) => !each.outside) ? "more " : ""}outside this milestone
              </p>
            ) : null}
            <div className="border-t first:border-t-0" data-used-by-row={c.ref} data-state={c.state ?? "current"}>
              <button
                type="button"
                disabled={session.mode === "workspace" && c.workspace !== session.workspaces[0]?.slug}
                onClick={() => session.open(c.workspace, c.issueId ?? c.ref)}
                className="focus-ring-inset -mx-1 flex min-h-9 w-[calc(100%+0.5rem)] items-center gap-2 rounded-md px-1 py-1 text-left text-label enabled:hover:bg-surface-hover"
              >
                <StatusIcon status={c.status} category={statusCategory(c.status)} className="shrink-0" />
                <span className="shrink-0 font-mono text-caption text-text-tertiary">{c.ref}</span>
                <span className="min-w-0 flex-1 truncate">{c.title}</span>
                {c.pill ? <Rev pill={c.pill} /> : null}
                <span className="flex shrink-0 items-center gap-1 text-caption text-text-secondary">
                  {verdict ? <VerdictDot tone={tone} /> : null}
                  {verdict ? verdict.split(" · ")[0] : statusLabel(c.status)}
                </span>
              </button>
            </div>
            </div>
          );
        })}
        {more > 0 ? <p className="m-0 border-t pt-2 text-caption text-text-secondary">and {more} more</p> : null}
        {!source.usedBy && <p className="m-0 text-label text-text-tertiary">Nothing uses this source yet</p>}
        {outside > 0 && !firstOutside && (
          <p className="m-0 border-t pt-2 text-caption text-text-secondary" data-used-by-outside="">
            {outside} more outside this milestone
          </p>
        )}
        {source.incomplete && <p className="m-0 pt-1 text-caption text-text-secondary">and tickets in workspaces not on this computer</p>}
        {behind > 0 && revision && (source.kind === "paths" || source.kind === "tags" || !source.kind) ? (
          <p className="m-0 mt-1 border-t pt-2">
            <SeeWhatChanged
              className="text-caption"
              target={{
                source: { ref: source.producer.ref, workspace: source.producer.workspace || null },
                to: revision,
                for: source.consumers.filter((c) => c.state === "behind").map((c) => ({ ref: c.ref, workspace: c.workspace || null })),
              }}
            >
              See what changed · {revision}{day ? ` · ${day}` : ""}
            </SeeWhatChanged>
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
