/** New task stays one click away. The caret and Alt+Down open the other creation actions. */
import { BookOpen, ChevronDown, Lightbulb, Plus } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { KindGlyph } from "@/components/task-list/KindGlyph";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MILESTONE_KIND } from "@/detail/plain-actions";
import { createItemsFor, type CreateItemId, type CreateScope } from "@/lib/create-items";
import { openCreateIssue } from "@/lib/shell-events";
import { cn } from "@/lib/utils";
import { newPage } from "@/views/pages/dialog";

function ItemGlyph({ id }: { id: CreateItemId }) {
  if (id === "page") return <BookOpen aria-hidden className="size-4 text-text-secondary" />;
  if (id === "idea") return <Lightbulb aria-hidden className="size-4 text-text-secondary" />;
  return <KindGlyph kind={id === "milestone" ? MILESTONE_KIND : id} size={16} labelled={false} />;
}

/** The split button: New task, and the caret that opens the create menu. */
export function NewTaskSplitButton({ phone, ...scope }: CreateScope & { phone?: boolean }) {
  const [open, setOpen] = useState(false);
  const items = createItemsFor(scope);
  const onTaskKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.altKey && event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
    }
  };
  return (
    <div role="group" aria-label="Create" data-create-split className="relative flex h-control-md max-md:h-11 shrink-0 items-stretch rounded-lg bg-primary text-primary-foreground shadow-xs">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            data-top-new-task={phone ? undefined : true}
            data-bar-new-task={phone}
            aria-keyshortcuts="C"
            onClick={() => openCreateIssue()}
            onKeyDown={onTaskKey}
            className="relative h-full gap-1.5 rounded-l-lg rounded-r-none px-3 text-body shadow-none pointer-coarse:min-h-0 md:pointer-coarse:before:absolute md:pointer-coarse:before:-inset-y-1.5 md:pointer-coarse:before:inset-x-0 md:pointer-coarse:before:content-['']"
          >
            <Plus aria-hidden className="size-4" />
            New task
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          Create a task<span className="ml-1.5 font-mono text-caption opacity-70">C</span>
        </TooltipContent>
      </Tooltip>
      {/* The 1px line between the two parts: the button's own text colour at 22%. */}
      <span aria-hidden className="my-1.5 w-px bg-primary-foreground/22" />
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                data-create-menu-trigger
                aria-label="More to create"
                className={cn(
                  "relative h-full w-7 max-md:w-11 rounded-l-none rounded-r-lg px-0 shadow-none",
                  // On a desk, 28px drawn; under a finger its 44px reaches right, into the bar's padding, and
                  // never over New task beside it.
                  "pointer-coarse:min-h-0 md:pointer-coarse:before:absolute md:pointer-coarse:before:-inset-y-1.5 md:pointer-coarse:before:left-0 md:pointer-coarse:before:-right-4 md:pointer-coarse:before:content-['']",
                )}
              >
                <ChevronDown aria-hidden className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            More to create
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" sideOffset={6} className="w-[336px] max-w-[calc(100vw-1rem)] p-1" data-create-menu>
          {items.map((item) => (
            <DropdownMenuItem
              key={item.id}
              data-create-item={item.id}
              // A letter inside the open menu is the key the item shows (C, E, I), and M for milestone.
              textValue={(item.key ?? item.label.replace(/^New /, "")).toLowerCase()}
              onSelect={() => item.id === "page" ? newPage() : openCreateIssue(item.request)}
              aria-keyshortcuts={item.key ?? undefined}
              className="items-start gap-2 px-2 py-2"
            >
              <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
                <ItemGlyph id={item.id} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-body font-medium text-foreground">{item.label}</span>
                <span className="text-label text-text-secondary">{item.hint}</span>
              </span>
              {item.key ? (
                <kbd className="mt-0.5 shrink-0 rounded-md border bg-surface-raised px-1.5 font-sans text-caption leading-5 text-text-tertiary">{item.key}</kbd>
              ) : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
