import { Archive, ArchiveRestore, Copy, Download, FileX2, MoreHorizontal, RotateCcw, SlidersHorizontal } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { PageDetail } from "./data";
import { openPageDialog } from "./dialog";

export function PageMenu({ page, ws, archive, notify }: { page: PageDetail; ws: string; archive: () => void; notify: (text: string) => void }) {
  const archived = page.state === "archived";
  const retracted = page.state === "retracted";
  async function copy() {
    const ref = `${ws}:${page.name}`;
    try {
      await navigator.clipboard.writeText(ref);
      notify(`Copied ${ref}`);
    } catch {
      notify(`Could not copy ${ref}. Check clipboard permissions.`);
    }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([page.body], { type: "text/markdown" }));
    Object.assign(document.createElement("a"), { href: url, download: `${page.name}.md` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label="More for this page" title="More" className="focus-ring inline-flex size-8 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-foreground" data-page-menu="">
          <MoreHorizontal aria-hidden className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52 [&_[role=menuitem]]:text-body max-md:[&_[role=menuitem]]:min-h-11">
        <DropdownMenuItem onSelect={() => void copy()}><Copy aria-hidden />Copy reference</DropdownMenuItem>
        {page.body ? <DropdownMenuItem onSelect={download}><Download aria-hidden />Download Markdown</DropdownMenuItem> : null}
        {!retracted ? <DropdownMenuItem onSelect={() => openPageDialog({ kind: "details", page, ws })}><SlidersHorizontal aria-hidden />Edit details…</DropdownMenuItem> : null}
        <DropdownMenuSeparator />
        {retracted ? <DropdownMenuItem onSelect={() => openPageDialog({ kind: "restore", page, ws })}><RotateCcw aria-hidden />Restore…</DropdownMenuItem> : (
          <>
            <DropdownMenuItem onSelect={archive}>{archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}{archived ? "Move back to the list" : "Archive"}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => openPageDialog({ kind: "retract", page, ws })}><FileX2 aria-hidden />Retract…</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
