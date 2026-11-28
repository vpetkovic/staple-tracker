/**
 * THE SELECTION'S ACTIONS, and the answer they got — drawn above the tree while rows are selected.
 *
 * Queue, Set priority, Add label and Cancel go to every selected row at once (selection-actions.ts
 * picks the rows and words the answer). Cancel asks once for the whole selection. The answer
 * stays until it is dismissed or the next action replaces it, so a person can read which rows
 * did not change and why.
 */
import { ListPlus, Tag, X, XCircle, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PriorityLabel } from "@/components/PriorityLabel";
import { ConfirmDialog } from "@/settings/form/ConfirmDialog";
import type { BatchOp } from "@/lib/api";
import { ISSUE_PRIORITIES, type IssueRow } from "@/lib/types";
import { cancelConfirmation, tasks, type BatchSummary } from "./selection-actions";

export function SelectionBar({
  rows,
  busy,
  onAct,
  onClear,
}: {
  /** The selected rows the list shows, in screen order. */
  rows: readonly IssueRow[];
  busy: boolean;
  onAct: (op: BatchOp) => void;
  onClear: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [labelOpen, setLabelOpen] = useState(false);
  const [label, setLabel] = useState("");
  const confirm = cancelConfirmation(rows);

  const addLabel = () => {
    const value = label.trim();
    if (!value) return;
    setLabelOpen(false);
    setLabel("");
    onAct({ op: "label", label: value });
  };

  return (
    <div
      role="toolbar"
      aria-label={`Actions for ${tasks(rows.length)} selected`}
      data-selection-bar={rows.length}
      className="flex flex-wrap items-center gap-x-2 gap-y-2 border-b bg-card px-4 py-2"
    >
      <span data-selection-count className="text-body mr-1 font-medium text-foreground">
        {rows.length} selected
      </span>
      <Button type="button" size="sm" variant="outline" disabled={busy} data-selection-action="queue" onClick={() => onAct({ op: "queue" })}>
        <ListPlus aria-hidden />
        Queue
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" size="sm" variant="outline" disabled={busy} data-selection-action="priority">
            Priority
            <ChevronDown aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" aria-label="Set priority" data-selection-priority-menu="">
          <DropdownMenuLabel className="normal-case tracking-normal">Set priority</DropdownMenuLabel>
          {ISSUE_PRIORITIES.map((priority) => (
            <DropdownMenuItem key={priority} data-selection-priority={priority} onSelect={() => onAct({ op: "priority", priority })}>
              <PriorityLabel priority={priority} className="text-[13px]" />
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Popover open={labelOpen} onOpenChange={setLabelOpen}>
        <PopoverTrigger asChild>
          <Button type="button" size="sm" variant="outline" disabled={busy} data-selection-action="label">
            <Tag aria-hidden />
            Label
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-3" data-selection-label-form="">
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              addLabel();
            }}
          >
            <Input
              autoFocus
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              aria-label="Label to add"
              placeholder="label"
              data-selection-label-input=""
              className="h-8 text-[13px]"
            />
            <Button type="submit" size="sm" disabled={!label.trim()} data-selection-label-add="">
              Add
            </Button>
          </form>
        </PopoverContent>
      </Popover>
      <Button type="button" size="sm" variant="outline" disabled={busy} data-selection-action="cancel" onClick={() => setConfirming(true)}>
        <XCircle aria-hidden />
        Cancel…
      </Button>
      <Button type="button" size="sm" variant="ghost" className="ml-auto" data-selection-clear="" onClick={onClear}>
        <X aria-hidden />
        Clear
      </Button>
      {confirming ? (
        <ConfirmDialog
          open
          title={confirm.title}
          description={confirm.description}
          confirmLabel={rows.length === 1 ? "Cancel task" : `Cancel ${tasks(rows.length)}`}
          cancelLabel="Keep them"
          destructive
          busy={busy}
          onConfirm={() => {
            setConfirming(false);
            onAct({ op: "cancel" });
          }}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
    </div>
  );
}

/** The answer: what was asked, every row that changed, and every row that did not with why. */
export function SelectionSummary({ summary, onDismiss }: { summary: BatchSummary; onDismiss: () => void }) {
  /*
   * Focus lands on the answer: it is read out, and a keyboard user whose trigger went away with
   * the rows (a Cancel under "Done hidden") keeps a place on the page.
   */
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), [summary]);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="status"
      aria-label={`${summary.heading}: ${summary.counts}`}
      data-selection-summary=""
      className="focus-ring mx-4 mt-3 rounded-lg border bg-card px-3 py-2.5"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-body font-medium text-foreground">
            {summary.heading}: <span data-selection-summary-counts="">{summary.counts}</span>
          </p>
          {summary.changed.length > 0 ? (
            <p data-selection-changed="" className="mt-1 text-[13px] leading-snug text-text-secondary wrap-anywhere">
              Changed: {summary.changed.join(", ")}
            </p>
          ) : null}
          {summary.unchanged.length > 0 ? (
            <div className="mt-1">
              <p className="text-[13px] text-text-secondary">Not changed:</p>
              <ul data-selection-unchanged="" className="mt-0.5 space-y-0.5">
                {summary.unchanged.map((row, index) => (
                  <li key={`${index}:${row.ref}`} data-unchanged-ref={row.ref} className="text-[13px] leading-snug wrap-anywhere">
                    <span className="font-medium text-foreground">{row.ref}</span>
                    <span className="text-text-secondary">: {row.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="-mt-1 -mr-1 rounded-sm p-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
