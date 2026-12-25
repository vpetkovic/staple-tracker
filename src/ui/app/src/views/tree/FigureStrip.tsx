/**
 * What Tasks is showing when a figure opened it: which tickets they are, how many, what they were
 * asked of and as of when, and the way back to the person's own list. Above the list and not in it,
 * so it is there wherever the list is scrolled.
 */
import { ChartNoAxesColumn, X } from "lucide-react";
import type { FlowFigureResponse } from "@/lib/analytics-api";
import { figureAbout } from "@/lib/figure-link";

export function FigureStrip({ figure, onClose }: { figure: FlowFigureResponse | undefined; onClose: () => void }) {
  const count = figure?.tickets.length ?? 0;
  return (
    <section aria-label="Tickets from Analytics" className="flex shrink-0 items-center gap-2.5 border-b bg-surface-sunken px-page py-1.5 max-md:px-4" data-figure-strip>
      <ChartNoAxesColumn aria-hidden className="size-4 shrink-0 text-text-tertiary" />
      <p className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-body">
        <span className="font-medium">{figure ? `${figure.label}: ${count.toLocaleString("en-US")} ${count === 1 ? "ticket" : "tickets"}` : "Tickets from Analytics"}</span>
        {figure ? <span className="min-w-0 text-label text-muted-foreground">{figureAbout(figure)}</span> : null}
      </p>
      <button type="button" onClick={onClose} className="focus-ring relative inline-flex h-7 min-h-0 shrink-0 items-center gap-1 rounded-md px-1.5 text-label font-medium text-muted-foreground before:absolute before:-inset-1.5 before:content-[''] hover:bg-surface-hover hover:text-foreground">
        <X aria-hidden className="size-3.5" />
        My list
      </button>
    </section>
  );
}
