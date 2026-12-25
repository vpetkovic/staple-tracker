/**
 * Ranked horizontal bars: one named row per item, bars on one baseline, one hue. For comparing
 * parts with each other (workspaces, model families, document types) and for a row of ratios.
 *
 * Data contract: `items` in the order to draw (the caller ranks), each with a `label`, a `value`
 * and the `text` that says the value; `detail` is a quiet second figure on the right. `max`
 * defaults to the largest value. `color` paints a row's bar (a workspace keeps its series colour);
 * without it the bar is the accent; a `muted` row is the neutral. A bar above zero is at least 1.5%
 * wide so it shows; zero draws nothing. `part` draws that much of a bar solid and the rest of it
 * faint, for a value with a share worth seeing; the caller's legend says which is which. `onOpen`
 * makes the row a button. `valueWidth` holds the figures' column, for bars to share one end where
 * the figures beside them differ in width.
 */
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface BarListItem {
  id: string;
  label: ReactNode;
  value: number;
  /** Of `value`, what the solid of the bar is; the rest of it is faint. Absent: all of it. */
  part?: number;
  /** The value in words: "490 h". */
  text: string;
  detail?: ReactNode;
  onOpen?: () => void;
  /** What opening does, said after the row's own words: "Open these tickets in Tasks". */
  openLabel?: string;
  color?: string;
  /** A row whose figure is a caveat, not a category ("No model logged"): drawn in the neutral. */
  muted?: boolean;
}

const ROW = "grid items-center gap-x-3 gap-y-1 @max-[340px]/bars:grid-cols-[1fr_auto] @min-[340px]/bars:grid-cols-[var(--label)_1fr_var(--value)]";

export function BarList({ items, max, labelWidth = "9rem", valueWidth = "auto", className, ariaLabel }: { items: readonly BarListItem[]; max?: number; labelWidth?: string; valueWidth?: string; className?: string; ariaLabel: string }) {
  const top = max ?? Math.max(...items.map((item) => item.value), 0);
  return (
    <ul aria-label={ariaLabel} className={cn("@container/bars flex flex-col gap-2", className)} data-chart="bars">
      {items.map((item) => {
        const color = item.muted ? "var(--viz-series-other)" : (item.color ?? "var(--viz-accent)");
        const row = (
          <>
            <span className={cn("min-w-0 truncate text-body", item.muted && "text-muted-foreground italic")}>{item.label}</span>
            <span data-track className="h-2 min-w-0 overflow-hidden rounded-full bg-[var(--viz-track)] @max-[340px]/bars:order-last @max-[340px]/bars:col-span-2">
              <span
                data-mark
                className="block h-full rounded-full"
                style={{ width: top > 0 ? `${Math.max((item.value / top) * 100, item.value > 0 ? 1.5 : 0)}%` : 0, background: item.part === undefined ? color : `color-mix(in oklab, ${color} 34%, var(--viz-track))` }}
              >
                {item.part ? <span data-mark data-part className="block h-full rounded-full" style={{ width: `${Math.min(100, (item.part / item.value) * 100)}%`, background: color }} /> : null}
              </span>
            </span>
            <span className="text-right text-body whitespace-nowrap tabular-nums">
              <span className="font-medium">{item.text}</span>
              {item.detail ? <span className="ml-2 text-label text-muted-foreground">{item.detail}</span> : null}
            </span>
          </>
        );
        const style = { ["--label" as string]: labelWidth, ["--value" as string]: valueWidth };
        return item.onOpen ? (
          <li key={item.id}>
            <button type="button" onClick={item.onOpen} data-bar-row className={cn(ROW, "focus-ring relative -mx-1.5 min-h-0 w-[calc(100%+0.75rem)] rounded-md px-1.5 text-left transition-colors before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] hover:bg-surface-hover")} style={style}>
              {row}
              <span className="sr-only">{item.openLabel}</span>
            </button>
          </li>
        ) : (
          <li key={item.id} className={ROW} style={style}>
            {row}
          </li>
        );
      })}
    </ul>
  );
}
