/**
 * NARROW WHAT IT WATCHES (DESIGN-SPEC §4.8 step 5, §4.7): the paths of a source a Contract or May
 * affect relation watches, as chips in mono. Only changes under these paths ask the ticket to check
 * again; empty means the whole source. The source's own tracked paths are offered as suggestions.
 *
 * `WatchesEditor` is the field (Relate's folded row); `NarrowWatches` is the same field in a popover
 * that saves on its own (`POST /api/relations/scope`), for a relation that already exists.
 */
import { Plus, X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { personActor } from "@/detail/parts/person";
import { setRelationScope } from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import { cn } from "@/lib/utils";

/** A path as typed: trimmed, no leading `./` or `/`. */
export function cleanPath(raw: string): string {
  return raw.trim().replace(/^\.\//, "").replace(/^\/+/, "");
}

/** Add a path once, in the order typed. */
export function addPath(paths: readonly string[], raw: string): string[] {
  const path = cleanPath(raw);
  return !path || paths.includes(path) ? [...paths] : [...paths, path];
}

/** The help line under the field. */
export const watchesHelp = (ref: string) => `Only changes under these paths ask ${ref} to check again. Empty means the whole source.`;

export function WatchesEditor({
  paths,
  onChange,
  suggestions = [],
  ticket,
  disabled = false,
}: {
  paths: string[];
  onChange: (paths: string[]) => void;
  /** The source's tracked paths. */
  suggestions?: readonly string[];
  /** The ticket that watches: named in the help line. */
  ticket: string;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const next = addPath(paths, draft);
    if (next.length !== paths.length) onChange(next);
    setDraft("");
  };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      event.stopPropagation();
      add();
    } else if (event.key === "Backspace" && !draft && paths.length) {
      onChange(paths.slice(0, -1));
    }
  };
  const offered = suggestions.filter((path) => !paths.includes(path));
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-watches-editor="">
      <div className={cn("flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border px-1.5 py-1", disabled && "opacity-60")}>
        {paths.map((path) => (
          <span key={path} className="inline-flex max-w-full items-center gap-1 rounded-full border bg-surface-raised py-0.5 pr-1 pl-2 font-mono text-caption" data-watch-chip={path}>
            <span className="min-w-0 truncate">{path}</span>
            <button type="button" className="focus-ring rounded-full p-0.5 text-text-tertiary hover:text-foreground" aria-label={`Remove ${path}`} disabled={disabled}
              onClick={() => onChange(paths.filter((each) => each !== path))}>
              <X aria-hidden className="size-3" />
            </button>
          </span>
        ))}
        <Input
          aria-label="Add a path it watches"
          value={draft}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKey}
          onBlur={() => { if (draft.trim()) add(); }}
          placeholder={paths.length ? "Add a path" : "The whole source"}
          className="h-7 min-h-0 min-w-32 flex-1 border-0 bg-transparent px-1 font-mono text-base shadow-none focus-visible:ring-0 md:text-caption"
        />
      </div>
      {offered.length ? (
        <div className="flex flex-wrap items-center gap-1 text-caption text-text-tertiary" data-watch-suggestions="">
          <span>Tracked:</span>
          {offered.map((path) => (
            <button key={path} type="button" disabled={disabled} className="focus-ring inline-flex items-center gap-0.5 rounded-full border border-dashed px-1.5 font-mono hover:text-foreground"
              onClick={() => onChange(addPath(paths, path))} data-watch-suggestion={path}>
              <Plus aria-hidden className="size-3" />{path}
            </button>
          ))}
        </div>
      ) : null}
      <p className="m-0 text-caption text-text-tertiary">{watchesHelp(ticket)}</p>
    </div>
  );
}

/** What a relation watches, as chips: `schemas/equipment/**`, or `the whole source`. */
export function WatchesChips({ paths, className }: { paths: readonly string[]; className?: string }) {
  if (!paths.length) return <span className={cn("text-caption text-text-tertiary", className)} data-watches="">the whole source</span>;
  return (
    <span className={cn("inline-flex min-w-0 flex-wrap items-center gap-1", className)} data-watches={paths.join(",")}>
      {paths.map((path) => <span key={path} className="max-w-full truncate rounded-full border px-1.5 font-mono text-caption text-text-secondary">{path}</span>)}
    </span>
  );
}

/**
 * The editor in a popover for an existing relation: opened by `Narrow what it watches`, saved with
 * `setRelationScope`. `trigger` is the button; when `open` is controlled the menu item opens it.
 */
export function NarrowWatches({
  ws,
  consumer,
  producer,
  type,
  paths,
  suggestions,
  ticket,
  onSaved,
  open,
  onOpenChange,
  trigger,
}: {
  ws: string;
  consumer: string;
  producer: string;
  type?: "contract" | "may-affect";
  paths: readonly string[];
  suggestions?: readonly string[];
  ticket: string;
  onSaved: () => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger: React.ReactNode;
}) {
  const [own, setOwn] = useState(false);
  const shown = open ?? own;
  const setShown = (next: boolean) => (onOpenChange ? onOpenChange(next) : setOwn(next));
  return (
    <Popover open={shown} onOpenChange={setShown}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} className="w-[360px] max-w-[calc(100vw-24px)] p-3" data-narrow-watches="" onClick={(event) => event.stopPropagation()}>
        {shown ? (
          <NarrowForm ws={ws} consumer={consumer} producer={producer} type={type} initial={paths} suggestions={suggestions} ticket={ticket}
            close={() => setShown(false)} onSaved={() => { setShown(false); onSaved(); }} />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function NarrowForm({ ws, consumer, producer, type, initial, suggestions, ticket, close, onSaved }: {
  ws: string; consumer: string; producer: string; type?: "contract" | "may-affect"; initial: readonly string[];
  suggestions?: readonly string[]; ticket: string; close: () => void; onSaved: () => void;
}) {
  const [paths, setPaths] = useState<string[]>([...initial]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const changed = paths.join("\n") !== initial.join("\n");
  async function save() {
    setBusy(true);
    setError("");
    try {
      const actor = personActor();
      await setRelationScope({ ws, consumer, producer, scope: paths.length ? paths : null, ...(type ? { type } : {}), ...(actor ? { actor } : {}) });
      onSaved();
    } catch (failure) {
      setError(describeRefusal(failure).message);
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-2 text-label">
      <h3 className="m-0 text-label font-semibold">Narrow what it watches</h3>
      <WatchesEditor paths={paths} onChange={setPaths} suggestions={suggestions} ticket={ticket} disabled={busy} />
      {error ? <p role="alert" className="m-0 text-caption text-destructive">{error}</p> : null}
      <div className="flex justify-end gap-1.5">
        <Button type="button" variant="ghost" size="sm" className="h-7 min-h-0" onClick={close} disabled={busy}>Cancel</Button>
        <Button type="button" size="sm" className="h-7 min-h-0" disabled={!changed || busy} onClick={() => void save()} data-narrow-save="">Save</Button>
      </div>
    </div>
  );
}
