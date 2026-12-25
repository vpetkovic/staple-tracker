/**
 * WHAT WAS VOIDED, above the list it was taken out of, while Show voided is on (lib/show-voided.ts).
 *
 * A section of its own and not rows among the rest: a voided record has no place in a status, a
 * count or an order, and the list under it reads the same with the section open or not. Each entry
 * carries the Voided badge with who voided it, when, with which record and why, and opens the
 * record, which is where a person restores it.
 *
 * It is read only while it is open, and follows the page's search.
 */
import { Ban, X } from "lucide-react";
import { useCallback, useMemo } from "react";
import { HeaderButton } from "@/components/filters/HeaderButton";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { RelativeTime } from "@/detail/parts";
import { getAllWorkspacesPlan, getIssues, getPlan, type AuthError } from "@/lib/api";
import { setShowVoided, useShowVoided } from "@/lib/show-voided";
import { useSession } from "@/lib/session";
import { useResource, type Resource } from "@/lib/useStaple";
import { cn } from "@/lib/utils";
import { matching, plansOf, voidedIdeas, voidedTickets, type VoidedEntry } from "./voided-model";
import { VoidedBadge } from "./VoidedBadge";

/** Show voided, beside Done in a header's row: an icon until it is on. */
export function VoidedToggle({ compact = false }: { compact?: boolean }) {
  const on = useShowVoided();
  return (
    <HeaderButton
      icon={<Ban aria-hidden />}
      label="Showing voided"
      aria-pressed={on}
      aria-label={on ? "Hide voided" : "Show voided"}
      hint={on ? "Voided records are shown — click to hide them" : "Show voided: what a person took out as a mistake"}
      compact={compact || !on}
      active={on}
      data-show-voided={on ? "on" : "off"}
      onClick={() => setShowVoided(!on)}
    />
  );
}

/** Show voided on the plan's bar, drawn as its other icon buttons are. */
export function VoidedPlanButton({ className }: { className?: string }) {
  const on = useShowVoided();
  const label = on ? "Hide voided" : "Show voided";
  return (
    <Button
      variant="outline"
      size="icon"
      className={cn("relative size-8 min-h-0", on && "border-primary bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground", className)}
      aria-pressed={on}
      aria-label={label}
      title={label}
      data-show-voided={on ? "on" : "off"}
      onClick={() => setShowVoided(!on)}
    >
      <Ban aria-hidden />
    </Button>
  );
}

/** Show voided as a row of a menu, where a header has no room for another button. */
export function VoidedMenuRow({ className, onDone }: { className?: string; onDone?: () => void }) {
  const on = useShowVoided();
  return (
    <button
      type="button"
      aria-pressed={on}
      data-show-voided={on ? "on" : "off"}
      className={className}
      onClick={() => {
        setShowVoided(!on);
        onDone?.();
      }}
    >
      <Ban aria-hidden className="size-4 shrink-0 text-text-secondary" />
      {on ? "Hide voided" : "Show voided"}
    </button>
  );
}

/** The voided tickets, above Tasks. */
export function VoidedTickets({ onAuthError }: { onAuthError: (error: AuthError) => void }) {
  const { ws, version } = useSession();
  const load = useCallback((signal?: AbortSignal) => getIssues({ ws, voided: "1" }, signal), [ws]);
  const read = useResource(load, [ws, version], onAuthError, ws, false, { stable: true });
  const entries = useMemo(() => (read.data ? voidedTickets(read.data) : null), [read.data]);
  return <VoidedSection what="ticket" entries={entries} error={read.error} />;
}

/** The voided plan records, above the plan: one workspace's, or with none named every workspace's. */
export function VoidedIdeas({ workspace, onAuthError }: { workspace: string | null; onAuthError: (error: AuthError) => void }) {
  const { version } = useSession();
  const load = useCallback(
    async () => voidedIdeas(workspace === null ? plansOf(await getAllWorkspacesPlan({ voided: "1" })) : [{ workspace, plan: await getPlan({ ws: workspace || undefined, voided: "1" }) }]),
    [workspace],
  );
  const read = useResource(load, [workspace, version], onAuthError, workspace ?? "*", false, { stable: true });
  return <VoidedSection what="idea" entries={read.data ?? null} error={read.error} />;
}

export function VoidedSection({ what, entries, error }: { what: "ticket" | "idea"; entries: readonly VoidedEntry[] | null; error?: Resource<unknown>["error"] }) {
  const session = useSession();
  const text = session.filters.text.trim();
  const shown = entries === null ? [] : matching(entries, text);
  return (
    <section aria-label="Voided" className="scrollbar-auto-hide max-h-[40vh] shrink-0 overflow-y-auto border-b bg-surface-sunken" data-voided-section={what}>
      <header className="sticky top-0 z-10 flex h-9 min-w-0 items-center gap-2 bg-surface-sunken px-page">
        <Ban aria-hidden className="size-4 shrink-0 text-text-tertiary" />
        <h2 className="m-0 text-body font-semibold">Voided</h2>
        {entries !== null ? <span className="text-label text-text-tertiary tabular-nums" data-voided-count="">{shown.length}</span> : null}
        <span className="min-w-0 truncate text-label text-text-tertiary max-md:hidden">Taken out as mistakes: in no list and no count. Open one to read or restore it.</span>
        <button type="button" aria-label="Hide voided" title="Hide voided" onClick={() => setShowVoided(false)} className="focus-ring relative ms-auto inline-flex size-6 min-h-0 shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-surface-hover hover:text-foreground pointer-coarse:before:absolute pointer-coarse:before:-inset-2.5 pointer-coarse:before:content-['']" data-voided-hide="">
          <X aria-hidden className="size-4" />
        </button>
      </header>
      {error && entries === null ? (
        <p role="alert" className="m-0 px-page pb-2.5 text-label text-destructive">{error.message}</p>
      ) : entries === null ? (
        <div className="px-page pb-2.5" aria-busy="true"><Skeleton className="h-4 w-64" /></div>
      ) : shown.length === 0 ? (
        <p className="m-0 px-page pb-2.5 text-label text-text-secondary" data-voided-none="">
          {entries.length === 0 ? "Nothing is voided." : `No voided ${what} matches “${text}”.`}
        </p>
      ) : (
        <ul className="m-0 list-none p-0 pb-1.5">
          {shown.map((entry) => (
            <VoidedRow key={`${entry.workspace} ${entry.id}`} entry={entry} onOpen={() => session.open(entry.workspace, entry.ref)} />
          ))}
        </ul>
      )}
    </section>
  );
}

function VoidedRow({ entry, onOpen }: { entry: VoidedEntry; onOpen: () => void }) {
  const { voided } = entry;
  // One voided with a scaffold that was undone has no voided record above it in this list.
  const under = entry.with !== null;
  return (
    <li>
      <button type="button" onClick={onOpen} className={cn("focus-ring-inset flex w-full min-w-0 flex-col gap-0.5 px-page py-1.5 text-left hover:bg-surface-hover", under && "pl-[calc(var(--spacing-page)+1.5rem)]")} data-voided-entry={entry.ref}>
        <span className="flex w-full min-w-0 items-center gap-2">
          <span className="shrink-0 font-mono text-caption text-text-tertiary">{entry.ref}</span>
          <span className="min-w-0 truncate text-body text-text-secondary" title={entry.title}>{entry.title}</span>
          <VoidedBadge voided={voided} />
        </span>
        <span className="text-label text-text-tertiary wrap-anywhere" data-voided-why="">
          By {voided.by ?? "somebody"} <RelativeTime iso={voided.at} inSentence />
          {entry.with ? ` with ${entry.with}` : ""}: {voided.reason ?? "no reason recorded"}
        </span>
      </button>
    </li>
  );
}
