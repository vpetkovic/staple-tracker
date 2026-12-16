/**
 * NEW TASK, WITH A CARET — the top bar's one filled control while the unified workflow is on.
 *
 * The left part creates a task in one click, as New task always did (and `C` still does). The
 * caret ("More to create") opens a menu that teaches the model: four things a person can start,
 * each with the line that says when to use it and its key.
 *
 *   New task       One piece of work                                   C
 *   New epic       A feature you start now. No plan needed             E
 *   New idea       A feature to think through first                    I
 *   New milestone  A date, work from anywhere, and what must be true
 *
 * Rejected: a "New" button that always opens a menu, because the common case would cost two
 * clicks. The menu also opens on Alt+Down from New task, and inside it the letter an item shows
 * (C, E, I, and M for milestone) moves to it (Radix's typeahead). With the experiment off the bar draws the plain New task button instead.
 */
import { ChevronDown, Lightbulb, Plus } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { KindGlyph } from "@/components/task-list/KindGlyph";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MILESTONE_KIND } from "@/detail/plain-actions";
import { createItemsFor, type CreateItemId } from "@/lib/create-items";
import { openCreateIssue } from "@/lib/shell-events";
import { cn } from "@/lib/utils";

function ItemGlyph({ id }: { id: CreateItemId }) {
  if (id === "idea") return <Lightbulb aria-hidden className="size-4 text-text-secondary" />;
  return <KindGlyph kind={id === "milestone" ? MILESTONE_KIND : id} size={16} labelled={false} />;
}

/** The split button: New task, and the caret that opens the create menu. */
export function NewTaskSplitButton({ ideas }: { ideas: boolean }) {
  const [open, setOpen] = useState(false);
  const items = createItemsFor({ ideas });
  const onTaskKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.altKey && event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
    }
  };
  return (
    <div role="group" aria-label="Create" data-create-split className="relative flex h-control-md shrink-0 items-stretch rounded-lg bg-primary text-primary-foreground shadow-xs">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            data-top-new-task
            aria-keyshortcuts="C"
            onClick={() => openCreateIssue()}
            onKeyDown={onTaskKey}
            className="relative h-control-md gap-1.5 rounded-l-lg rounded-r-none px-3 text-body shadow-none pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-1.5 pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']"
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
                  "relative h-control-md w-7 rounded-l-none rounded-r-lg px-0 shadow-none",
                  // 28px drawn; under a finger its 44px reaches right, into the bar's padding, and
                  // never over New task beside it.
                  "pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-1.5 pointer-coarse:before:left-0 pointer-coarse:before:-right-4 pointer-coarse:before:content-['']",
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
              onSelect={() => openCreateIssue(item.request)}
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
