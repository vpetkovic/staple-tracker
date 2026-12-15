/**
 * A DELIBERATE CHOICE — R6c (STA-178). One modal for the two places a settings form
 * must not let a keypress decide: leaving with unsaved changes, and a destructive
 * action (a removal that will rewrite issue rows).
 *
 * A nested Radix dialog rather than `window.confirm`: it keeps focus inside the app,
 * it is styled like every other dialog here, and — the part that matters for the
 * acceptance criterion — Esc on THIS dialog cancels the choice rather than closing the
 * settings shell underneath it, because Radix scopes the key to the topmost layer.
 *
 * The buttons say what they DO, never "OK": "Discard changes" / "Keep editing",
 * "Remove" / "Cancel". The safe action is the one focus starts on.
 */
import { useRef, type ReactNode } from "react";
import { useBackToClose } from "@/lib/back-to-close";
import { Dialog as DialogPrimitive } from "radix-ui";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  /** The button that does the thing. */
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  /** Disables the confirm button while the thing it does is under way. */
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Anything the choice needs besides the sentence (a note field), between it and the buttons. */
  children?: ReactNode;
  /** Nothing is left to choose: only the safe button is drawn (`cancelLabel`, e.g. "Close"). */
  noChoice?: boolean;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  destructive = false,
  busy = false,
  onConfirm,
  onCancel,
  children,
  noChoice = false,
}: ConfirmDialogProps) {
  const safe = useRef<HTMLButtonElement>(null);
  // Phone Back is the safe answer — Keep editing, Cancel — and never reaches what is beneath.
  useBackToClose(open, onCancel);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => (next ? undefined : onCancel())}>
      <DialogPortal>
        <DialogOverlay className="z-[60]" />
        <DialogPrimitive.Content
          role="alertdialog"
          data-confirm-dialog
          className="bg-popover text-foreground fixed top-1/2 left-1/2 z-[60] w-[min(26rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-lg border p-4 shadow-lg outline-none"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            safe.current?.focus();
          }}
        >
          <DialogTitle className="text-base font-semibold">{title}</DialogTitle>
          <DialogDescription className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
            {description}
          </DialogDescription>
          {children}
          <div className="mt-4 flex items-center justify-end gap-2">
            <Button ref={safe} type="button" variant="outline" size="sm" onClick={onCancel}>
              {cancelLabel}
            </Button>
            {noChoice ? null : (
              <Button type="button" variant={destructive ? "destructive" : "default"} size="sm" disabled={busy} onClick={onConfirm}>
                {confirmLabel}
              </Button>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPortal>
    </DialogPrimitive.Root>
  );
}

/** The unsaved-changes guard's copy, fixed so every path out of the shell asks the same thing. */
export const UNSAVED_CHANGES = {
  title: "Discard unsaved changes?",
  description: "You have changes that have not been saved. Leaving now throws them away.",
  confirmLabel: "Discard changes",
  cancelLabel: "Keep editing",
} as const;

/** The unsaved-changes guard's dialog. */
export function UnsavedChangesDialog({
  open,
  onDiscard,
  onKeep,
}: {
  open: boolean;
  onDiscard: () => void;
  onKeep: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      {...UNSAVED_CHANGES}
      destructive
      onConfirm={onDiscard}
      onCancel={onKeep}
    />
  );
}
