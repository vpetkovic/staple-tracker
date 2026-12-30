import { NotebookText } from "lucide-react";
import { CommandGroup, CommandItem, CommandShortcut } from "@/components/ui/command";
import { visitPages, type PagesPlace } from "@/lib/pages-place";
import { isAllWorkspaces, useSession } from "@/lib/session";
import { usePageIndex } from "./data";

export function PagesInPalette({ query, onDone }: { query: string; onDone: () => void }) {
  const session = useSession();
  // The API broadcasts authentication failures to the shell even in a palette.
  const index = usePageIndex(() => {});
  const terms = query.toLowerCase().split(/\s+/);
  const named = index.data?.flatMap(({ ws, pages }) => pages
    .filter(p => terms.every(term => `${p.title} ${p.name}`.toLowerCase().includes(term)))
    .map(p => ({ ...p, ws }))).slice(0, 5);
  const go = (place: PagesPlace) => {
    onDone();
    visitPages(session, place);
  };
  return (
    <CommandGroup heading="Pages" data-palette-group="pages">
      {named?.map(p => (
        <CommandItem key={p.id} value={`page:${p.ws}:${p.name}`} onSelect={() => go({ open: { ws: p.ws, name: p.name } })} className="max-md:min-h-11">
          <NotebookText aria-hidden className="size-4 text-text-tertiary" /><span className="truncate">{p.title}</span>
          <CommandShortcut className="max-w-1/2 truncate text-caption tracking-normal text-text-tertiary normal-case">{isAllWorkspaces(session) ? `${p.ws} · ` : ""}{p.name}</CommandShortcut>
        </CommandItem>
      ))}
      <CommandItem value="pages:search" onSelect={() => go({ query })} className="max-md:min-h-11">
        <span className="truncate">Search pages for “{query}”</span>
      </CommandItem>
    </CommandGroup>
  );
}
