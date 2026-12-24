/**
 * AN UPDATE, ON THE RAIL: the first row of the foot, while there is something to say.
 *
 * The rail is flat, so one row with the card's surface, a hairline and the smallest shadow reads as
 * something that was put there, without spending colour: the accent is on the 16px icon alone. Up to
 * date, turned off, skipped and unmanaged draw nothing at all.
 *
 * The one unraised row is a question. A managed install that was never asked shows "Check for
 * updates?" behind a dashed outline (this app's "not set up yet"); it opens a popover that names who
 * would be asked, how often and what is sent. Either answer takes the row away for good.
 */
import { useState, type ComponentProps, type ReactNode } from "react";
import { AccentDot, CornerDot, MARK_CLASS } from "@/components/nav/nav-shared";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { openUpdate } from "@/lib/shell-events";
import { describeRefusal } from "@/lib/refusal";
import { answerConsent, useUpdateState } from "@/lib/update";
import { railRow, registryHost, type RailRow } from "@/lib/update-text";
import { cn } from "@/lib/utils";
import { CONTROL, TAP } from "@/settings/page/blocks";
import { UpdateIcon } from "./UpdateIcon";

const RAISED = "border-border bg-card shadow-xs hover:border-border-strong active:bg-surface-active forced-colors:border-[ButtonText]";
const ASK = "border-dashed border-[var(--ds-gray-600)] text-text-secondary hover:bg-surface-hover hover:text-foreground";

/** What "Check for updates?" asks, and its two answers. In the rail's popover, and in a sheet on a phone. */
export function UpdateConsent({ registry, onDone }: { registry: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const answer = (check: boolean) => {
    setBusy(true);
    setProblem(null);
    answerConsent(check).then(onDone, (error: unknown) => {
      setProblem(describeRefusal(error).message);
      setBusy(false);
    });
  };
  return (
    <div data-update-consent="" className="flex flex-col gap-3 text-body">
      <p className="m-0 text-text-secondary">
        Once a day, Staple asks <span className="font-mono text-label">{registryHost(registry)}</span> for the newest version number. It sends no identifiers and nothing about your work. Nothing downloads until you say so.
      </p>
      {problem ? <p role="alert" className="m-0 text-label text-destructive">{problem}</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="outline" className={cn(CONTROL, TAP)} disabled={busy} data-update-consent-no="" onClick={() => answer(false)}>
          No thanks
        </Button>
        <Button className={cn(CONTROL, TAP)} disabled={busy} data-update-consent-yes="" onClick={() => answer(true)}>
          Check daily
        </Button>
      </div>
      <p className="m-0 text-label text-text-tertiary">Change this any time in Settings, under Updates.</p>
    </div>
  );
}

/** The row's words and mark, shared by the rail and the phone's sheet. */
export function UpdateRowContent({ row }: { row: RailRow }) {
  return (
    <>
      <UpdateIcon icon={row.icon} tone={row.tone} percent={row.percent} />
      <span className="min-w-0 flex-1 truncate">{row.label}</span>
      {row.mark || row.dot ? (
        <span data-nav-mark className={cn(MARK_CLASS, "max-w-[45%]")}>
          {row.dot ? <AccentDot data-update-dot="" /> : null}
          {row.mark ? <span className="truncate">{row.mark}</span> : null}
        </span>
      ) : null}
    </>
  );
}

/** The row at one of the rail's widths. Presentational: what a press does, and what wraps it, is the caller's. */
function RowButton({ row, narrow, ...rest }: { row: RailRow; narrow: boolean } & ComponentProps<"button">) {
  return (
    <button
      type="button"
      data-nav-update={row.kind}
      aria-label={row.name}
      aria-haspopup="dialog"
      {...rest}
      className={cn(
        "relative flex min-h-0 shrink-0 items-center rounded-lg border focus-ring-inset transition-colors duration-(--motion-duration-fast)",
        "pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']",
        narrow
          ? "size-9 justify-center pointer-coarse:before:-inset-[5px] [&_svg]:size-[18px]"
          : "h-8 w-full min-w-0 px-[7px] text-left text-body pointer-coarse:before:-inset-y-[7px] [&_svg]:size-4",
        row.kind === "ask" ? ASK : cn(RAISED, "font-medium text-foreground"),
      )}
    >
      {/* Keyed on what it says, so a new state eases in and the button keeps the focus. */}
      <span key={row.icon} className={cn("staple-update-enter flex items-center", narrow ? "relative" : "w-full min-w-0 gap-2.5")}>
        {narrow ? (
          <>
            <UpdateIcon icon={row.icon} tone={row.tone} percent={row.percent} />
            {row.dot ? <CornerDot color="var(--status-task-in_progress)" data-update-corner="" /> : null}
          </>
        ) : (
          <UpdateRowContent row={row} />
        )}
      </span>
    </button>
  );
}

/** The narrow rail's name for it, on the right: "Update available · v0.4.0". */
function RailHint({ row, narrow, children }: { row: RailRow; narrow: boolean; children: ReactNode }) {
  if (!narrow) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{[row.label.replace(/…$/, row.mark ? "" : "…"), row.mark].filter(Boolean).join(" · ")}</TooltipContent>
    </Tooltip>
  );
}

export function UpdateRailRow({ narrow = false }: { narrow?: boolean }) {
  const view = useUpdateState();
  const [asking, setAsking] = useState(false);
  const row = railRow(view);
  if (!row) return null;
  if (row.kind === "raised") {
    return (
      <li className={narrow ? undefined : "pb-1.5"}>
        <RailHint row={row} narrow={narrow}>
          <RowButton row={row} narrow={narrow} onClick={() => openUpdate(row.step)} />
        </RailHint>
      </li>
    );
  }
  return (
    <li className={narrow ? undefined : "pb-1.5"}>
      <Popover open={asking} onOpenChange={setAsking}>
        <RailHint row={row} narrow={narrow}>
          <PopoverTrigger asChild>
            <RowButton row={row} narrow={narrow} />
          </PopoverTrigger>
        </RailHint>
        <PopoverContent side="right" align="end" sideOffset={8} aria-label="Check for updates?" className="w-80">
          <p className="m-0 pb-2 text-title font-semibold">Check for updates?</p>
          <UpdateConsent registry={view.status?.config.registry ?? ""} onDone={() => setAsking(false)} />
        </PopoverContent>
      </Popover>
    </li>
  );
}

/** Each change of state, said once. Never the percentage: a number that moves every second is noise. */
export function UpdateAnnouncer() {
  const row = railRow(useUpdateState());
  return (
    <div aria-live="polite" data-update-live="" className="sr-only">
      {row?.announce ?? ""}
    </div>
  );
}
