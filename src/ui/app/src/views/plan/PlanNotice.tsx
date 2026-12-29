/**
 * FEATURES' ONE-LINE NOTICE (unified workflow), modelled on the Inbox's undo bar: what a write
 * just did, in one sentence, with the actions it offers (Undo, Choose horizon, Keep on Roadmap)
 * and a close. `role="status"`, so it is read out once; it leaves by itself after a while, and
 * waits while the pointer is over it or focus is inside it.
 */
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface NoticeAction {
  label: string;
  run: () => void;
  /** A marker for tests and the touch reach: `data-plan-notice-action`. */
  id: string;
}

export interface Notice {
  /** A fresh key per notice, so a second one restarts the timer. */
  key: string;
  text: string;
  actions?: NoticeAction[];
  /** Words under the sentence: what was refused, item by item. */
  detail?: string[];
}

/** How long a notice stays while nothing holds it. */
export const NOTICE_MS = 8000;

export function PlanNotice({ notice, onDismiss, className }: { notice: Notice | null; onDismiss: () => void; className?: string }) {
  const [held, setHeld] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (notice === null || held) return;
    const timer = window.setTimeout(onDismiss, NOTICE_MS);
    return () => window.clearTimeout(timer);
    // A fresh notice (its key) or a release of the hold restarts the wait.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notice?.key, held]);
  if (notice === null) return null;
  return (
    <div
      ref={box}
      role="status"
      data-plan-notice=""
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={(event) => {
        if (!box.current?.contains(event.relatedTarget as Node | null)) setHeld(false);
      }}
      className={cn("fixed right-3 bottom-20 left-3 z-50 flex flex-col gap-1 rounded-lg border bg-popover py-2 pr-2 pl-4 text-body shadow-lg md:bottom-5 md:left-auto md:max-w-[560px]", className)}
      data-touch-reach=""
    >
      <div className="flex items-center gap-1">
        <span className="mr-auto min-w-0 pr-3" data-plan-notice-text="">
          {notice.text}
        </span>
        {(notice.actions ?? []).map((action) => (
          <Button key={action.id} size="sm" variant="outline" className="shrink-0 pointer-coarse:h-10" data-plan-notice-action={action.id} onClick={action.run}>
            {action.label}
          </Button>
        ))}
        <Button size="icon" variant="ghost" className="shrink-0 text-text-tertiary pointer-coarse:size-10" aria-label="Close" title="Close" onClick={onDismiss} data-plan-notice-close="">
          <X />
        </Button>
      </div>
      {notice.detail && notice.detail.length > 0 ? (
        <ul className="m-0 mb-1 list-none p-0 pr-2 text-label text-text-secondary" data-plan-notice-detail="">
          {notice.detail.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
