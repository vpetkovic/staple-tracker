/**
 * THE YEAR-END CUE, in the three places it shows (`lib/wrapped-promo.ts` decides when).
 *
 * On the rail it is one raised row at the top of the foot, as an update is
 * (`components/update/UpdateRailRow.tsx`): the card's surface, a hairline and the smallest shadow,
 * with colour on the icon alone. In the phone's More sheet it is the same words at the sheet's size.
 *
 * In the Inbox it is a card under the toolbar, inset from the list's edges: no unread dot, no
 * reason, no age and no checkbox, so it does not read as something waiting. It is outside the rows'
 * keyboard order and in no count.
 */
import { ArrowRight, CalendarHeart, X } from "lucide-react";
import { AccentDot, CornerDot, MARK_CLASS } from "@/components/nav/nav-shared";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatEffortHours } from "@/components/analytics/format";
import { useSessionNav } from "@/lib/session";
import { cn } from "@/lib/utils";
import { dismissPromo, useWrappedPromo, type WrappedTeaser } from "@/lib/wrapped-promo";

/** The lens's own name, so the row, the card, the palette and the tab all say the same word. */
const named = (year: number): string => `${year} Wrapped`;

function RowContent({ year }: { year: number }) {
  return (
    <>
      <CalendarHeart aria-hidden className="shrink-0 text-[var(--status-task-icon-in_progress)]" />
      <span className="min-w-0 flex-1 truncate">{named(year)}</span>
      <span data-nav-mark className={MARK_CLASS}>
        <AccentDot />
      </span>
    </>
  );
}

export function WrappedRailRow({ narrow = false }: { narrow?: boolean }) {
  const teaser = useWrappedPromo();
  const { openWrapped } = useSessionNav();
  if (!teaser || !openWrapped) return null;
  const row = (
    <button
      type="button"
      data-nav-wrapped={teaser.year}
      aria-label={`${named(teaser.year)}, your year in review`}
      onClick={() => openWrapped(teaser.year)}
      className={cn(
        "relative flex min-h-0 shrink-0 items-center rounded-lg border border-border bg-card font-medium text-foreground shadow-xs focus-ring-inset transition-colors duration-(--motion-duration-fast) hover:border-border-strong active:bg-surface-active forced-colors:border-[ButtonText]",
        "pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']",
        narrow ? "size-9 justify-center pointer-coarse:before:-inset-[5px] [&_svg]:size-[18px]" : "h-8 w-full min-w-0 gap-2.5 px-[7px] text-left text-body pointer-coarse:before:-inset-y-[7px] [&_svg]:size-4",
      )}
    >
      {narrow ? (
        <span className="relative flex">
          <CalendarHeart aria-hidden className="text-[var(--status-task-icon-in_progress)]" />
          <CornerDot color="var(--status-task-in_progress)" />
        </span>
      ) : (
        <RowContent year={teaser.year} />
      )}
    </button>
  );
  if (!narrow) return <li className="pb-1.5">{row}</li>;
  return (
    <li>
      <Tooltip>
        <TooltipTrigger asChild>{row}</TooltipTrigger>
        <TooltipContent side="right">{named(teaser.year)}</TooltipContent>
      </Tooltip>
    </li>
  );
}

/** The More sheet's row. `className` is the sheet's own row, so it sits with the others. */
export function WrappedSheetRow({ className, onCloseThen }: { className: string; onCloseThen: (open: () => void) => void }) {
  const teaser = useWrappedPromo();
  const { openWrapped } = useSessionNav();
  if (!teaser || !openWrapped) return null;
  return (
    <li>
      <button type="button" data-more-wrapped={teaser.year} aria-label={`${named(teaser.year)}, your year in review`} onClick={() => onCloseThen(() => openWrapped(teaser.year))} className={cn(className, "font-medium")}>
        <RowContent year={teaser.year} />
      </button>
    </li>
  );
}

/** What the card says: the year's tickets, or its agents where nothing was finished yet. */
export function teaserWords({ year, complete, done, streak, agentHours }: WrappedTeaser): { lead: string; rest: string } {
  const lead = done > 0 || agentHours === 0 ? `${done.toLocaleString("en-US")} ${done === 1 ? "ticket" : "tickets"} finished in ${year}` : `Agents worked ${formatEffortHours(agentHours)} in ${year}`;
  return { lead, rest: `${complete ? "" : " so far"}${streak > 1 ? `, ${streak} days in a row at the longest` : ""}` };
}

/** How tall each month stands, in percent. A year with nothing in it is twelve empty places, not a division by zero. */
export const sparkline = (months: readonly number[]): { height: number; top: boolean }[] => {
  const max = Math.max(...months, 1);
  return months.map((value) => ({ height: (value / max) * 100, top: value === max }));
};

export function WrappedInboxCard() {
  const teaser = useWrappedPromo();
  const { openWrapped } = useSessionNav();
  return teaser && openWrapped ? <WrappedTeaserCard teaser={teaser} onOpen={() => openWrapped(teaser.year)} /> : null;
}

export function WrappedTeaserCard({ teaser, onOpen }: { teaser: WrappedTeaser; onOpen: () => void }) {
  const { lead, rest } = teaserWords(teaser);
  return (
    <aside aria-label={named(teaser.year)} data-wrapped-teaser={teaser.year} className="mx-3 my-2 flex shrink-0 items-center gap-3 rounded-lg border bg-card py-2 pr-1.5 pl-3 shadow-xs @min-[860px]/inbox:mr-4">
      <span aria-hidden className="flex h-7 shrink-0 items-end gap-[2px]">
        {sparkline(teaser.months).map(({ height, top }, month) => (
          <span key={month} className={cn("w-[3px] rounded-[1px]", top ? "bg-[var(--viz-likely)]" : "bg-[var(--viz-wide)] dark:bg-[var(--ds-gray-600)]")} style={{ height: `${height}%` }} />
        ))}
      </span>
      <p className="m-0 min-w-0 flex-1 text-body @max-[520px]/inbox:leading-[18px]">
        <span className="font-medium">{lead}</span>
        <span className="text-muted-foreground @max-[720px]/inbox:hidden">{rest}</span>
        <button type="button" onClick={onOpen} className="focus-ring relative hidden min-h-0 w-fit rounded-sm font-medium text-primary underline-offset-4 before:absolute before:-inset-x-1 before:-inset-y-3 before:content-[''] hover:underline @max-[520px]/inbox:block" data-wrapped-open="">
          Open {named(teaser.year)}
          <ArrowRight aria-hidden className="ml-1 inline size-3.5 align-[-2px]" />
        </button>
      </p>
      <button type="button" onClick={onOpen} className="focus-ring relative inline-flex h-7 min-h-0 shrink-0 items-center rounded-md border bg-card px-2.5 text-label font-medium transition-colors before:absolute before:-inset-y-2 before:inset-x-0 before:content-[''] hover:border-border-strong hover:bg-surface-hover @max-[520px]/inbox:hidden" data-wrapped-open="">
        Open {named(teaser.year)}
        <ArrowRight aria-hidden className="ml-1 size-3.5" />
      </button>
      <button type="button" aria-label="Dismiss" title="Do not show again this year" onClick={(event) => {
          // The card goes with the press: the list takes the focus, as when its own bars close.
          event.currentTarget.closest<HTMLElement>("[data-attention-view]")?.focus();
          dismissPromo();
        }} className="focus-ring relative inline-flex size-7 min-h-0 shrink-0 items-center justify-center rounded-md text-text-tertiary transition-colors before:absolute before:-inset-2 before:content-[''] hover:bg-surface-hover hover:text-foreground">
        <X aria-hidden className="size-4" />
      </button>
    </aside>
  );
}
