/**
 * A phone sheet: slides up from the bottom edge, rounded on top, a grab handle, a 44px title
 * row that ends in the close button, and a body that scrolls with momentum inside the sheet
 * rather than scrolling the page behind it. The bottom padding includes the home-indicator
 * safe area, and the height is capped in `dvh` so the browser's collapsing toolbars never
 * push the last row off screen.
 *
 * Pulled down by its handle or its title, the sheet follows the finger: let go past
 * `CLOSE_PULL` it closes, short of it it settles back. The body keeps its own scroll.
 *
 * A sheet's rows are one of two sizes, so no sheet looks looser than its neighbour: 44px
 * (`SHEET_ROW_CLASS`; `SHEET_ROW_SIZE` alone for a row that draws its own states), or 52px with a
 * line of status under the name (`SHEET_STATUS_ROW_CLASS`, `SheetStatusText`).
 *
 * Built on Radix Dialog, so focus is trapped inside while it is open, Escape and a tap on
 * the scrim close it, and the page behind is inert to a screen reader.
 */
import { XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useRef, type PointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { FORCED_CURRENT_CLASS } from "./nav-shared";

/** The measures of a sheet's row, and no colour or state. */
export const SHEET_ROW_SIZE = "h-11 gap-3 rounded-lg px-3 text-[15px] leading-5";

/** A sheet's row: 44px, a 20px icon, the name, a mark at the right (`MARK_CLASS`). The current one is filled. */
export const SHEET_ROW_CLASS = cn(
  SHEET_ROW_SIZE,
  "flex w-full min-w-0 items-center text-left text-foreground focus-ring-inset",
  "hover:bg-surface-hover active:bg-surface-hover aria-[current]:bg-surface-selected aria-[current]:font-medium",
  "[&_svg]:size-5 [&_svg]:shrink-0 [&_svg]:text-text-tertiary aria-[current]:[&_svg]:text-foreground",
  FORCED_CURRENT_CLASS,
);

/** A row that also says its state on a second line: 52px. */
export const SHEET_STATUS_ROW_CLASS = cn(SHEET_ROW_CLASS, "h-13");

/** The label over a group of a sheet's rows: 28px. */
export const SHEET_LABEL_CLASS = "m-0 px-3 pt-2.5 pb-0.5 text-label font-normal text-text-tertiary";

/** What a status row says beside its icon: the name and its mark, then one line, with a reference at its right when it has one. */
export function SheetStatusText({ name, mark, line, reference }: { name: string; mark?: ReactNode; line: string; reference?: string }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate">{name}</span>
        {mark}
      </span>
      <span className="flex min-w-0 items-center gap-2 text-label font-normal text-text-tertiary">
        <span className="min-w-0 flex-1 truncate">{line}</span>
        {reference ? <span className="shrink-0 font-mono text-caption">{reference}</span> : null}
      </span>
    </span>
  );
}

/** How far down a sheet is pulled before letting go closes it, in px. */
const CLOSE_PULL = 80;

/**
 * The sheet under the finger that pulls it. `grip` goes on what it is pulled by, `sheet` on what
 * moves. The position is written on the element, not through a render: it changes with every move.
 */
function usePullToClose(close: () => void) {
  const sheet = useRef<HTMLDivElement>(null);
  const start = useRef(0);
  /** How far down it is, or null for a pointer that is not pulling: a mouse passing over, a second finger. */
  const pulled = (event: PointerEvent) => (event.isPrimary && event.currentTarget.hasPointerCapture(event.pointerId) ? Math.max(0, event.clientY - start.current) : null);
  const letGo = (event: PointerEvent, closes: boolean) => {
    const distance = pulled(event);
    if (distance === null || !sheet.current) return;
    sheet.current.removeAttribute("data-pulling");
    sheet.current.style.transform = "";
    if (closes && distance > CLOSE_PULL) close();
  };
  return {
    sheet,
    grip: {
      onPointerDown: (event: PointerEvent) => {
        if (!event.isPrimary || event.button !== 0) return;
        start.current = event.clientY;
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove: (event: PointerEvent) => {
        const distance = pulled(event);
        if (distance === null || !sheet.current) return;
        // It has risen by now, and must not rise again as it settles.
        sheet.current.style.animation = "none";
        sheet.current.setAttribute("data-pulling", "");
        sheet.current.style.transform = `translateY(${distance}px)`;
      },
      onPointerUp: (event: PointerEvent) => letGo(event, true),
      onPointerCancel: (event: PointerEvent) => letGo(event, false),
    },
  };
}

export function BottomSheet({
  open,
  onOpenChange,
  title,
  actions,
  description,
  descriptionHidden = false,
  children,
  className,
  name,
  onCloseAutoFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** Small controls in the title row, before the close button. */
  actions?: ReactNode;
  /** Read out with the title, and drawn under it unless `descriptionHidden`. Absent, the title is read again. */
  description?: string;
  descriptionHidden?: boolean;
  children: ReactNode;
  className?: string;
  /** Written to `data-sheet`, the test and measurement hook. */
  name?: string;
  /** Where the focus goes as it closes, when that is not what had it before. */
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const { sheet, grip } = usePullToClose(() => onOpenChange(false));
  const close = useRef<HTMLButtonElement>(null);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="staple-sheet-overlay fixed inset-0 z-50 bg-scrim backdrop-blur-[2px]" />
        <DialogPrimitive.Content
          ref={sheet}
          data-bottom-sheet
          data-sheet={name}
          // The close button, as a sheet without `actions` would: never a control that changes something.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            close.current?.focus();
          }}
          onCloseAutoFocus={onCloseAutoFocus}
          className={cn(
            "staple-sheet fixed inset-x-0 bottom-0 z-50 flex max-h-[88dvh] flex-col rounded-t-2xl border-t bg-popover text-popover-foreground shadow-2xl outline-none",
            "motion-safe:transition-transform motion-safe:duration-180 motion-safe:ease-out data-pulling:transition-none",
            className,
          )}
        >
          {/* 16px to hold, 12px of the sheet's height: the title's row starts under its lower edge. */}
          <div aria-hidden data-sheet-handle {...grip} className="-mb-1 flex h-4 shrink-0 cursor-grab touch-none items-center justify-center">
            <div className="h-1 w-9 rounded-full bg-border" />
          </div>
          <div className="flex min-h-11 shrink-0 items-center gap-3 pr-2 pl-4">
            <DialogPrimitive.Title {...grip} className="min-w-0 flex-1 cursor-grab touch-none text-[17px] font-semibold tracking-tight select-none">
              {title}
            </DialogPrimitive.Title>
            {actions}
            <DialogPrimitive.Close
              ref={close}
              aria-label="Close"
              className="flex size-11 shrink-0 items-center justify-center rounded-full text-text-tertiary outline-hidden hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
            >
              <XIcon className="size-5" aria-hidden />
            </DialogPrimitive.Close>
          </div>
          <DialogPrimitive.Description className={description && !descriptionHidden ? "-mt-1 px-4 pb-2 text-[13px] text-muted-foreground" : "sr-only"}>
            {description ?? title}
          </DialogPrimitive.Description>
          <div className="staple-momentum min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
            {children}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
