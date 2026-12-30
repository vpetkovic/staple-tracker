/**
 * One of this computer's pages as a tile: a 20px icon in a pill over its name, 56px high. The
 * current page's is drawn as the phone's current tab is. A row of them shares the width equally
 * (`NAV_TILES_CLASS`), so five names fit a 320px phone.
 *
 * Presentational: what a tile opens and what it says are the caller's.
 */
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The row of tiles, on its `<ul>`. */
export const NAV_TILES_CLASS = "grid auto-cols-fr grid-flow-col";

/** The 48x28 pill behind an icon that has its name under it (a tile, a tab), filled on the current page. */
export function navPillClass(current: boolean): string {
  return cn(
    "relative flex h-7 w-12 items-center justify-center rounded-full transition-colors",
    // Forced colours replace the fill: the pill is outlined in Highlight instead.
    current && "bg-surface-selected forced-colors:outline-2 forced-colors:outline-[Highlight] forced-colors:-outline-offset-2",
  );
}

export function NavTile({
  icon: Icon,
  name,
  current = false,
  mark,
  hint,
  checked,
  onClick,
  onIntent,
  ...rest
}: {
  icon: LucideIcon;
  name: string;
  current?: boolean;
  /** What waits behind it, on the icon's corner. */
  mark?: ReactNode;
  /** The mark in words, for the spoken name: "2 need attention". */
  hint?: string | null;
  /** On or off: the tile is a switch, not a way to a page. */
  checked?: boolean;
  onClick: () => void;
  onIntent?: () => void;
} & Record<`data-${string}`, string | boolean>) {
  return (
    <button
      type="button"
      {...rest}
      aria-label={hint ? `${name}, ${hint}` : undefined}
      aria-current={current ? "page" : undefined}
      role={checked === undefined ? undefined : "switch"}
      aria-checked={checked}
      onClick={onClick}
      onPointerEnter={onIntent}
      onFocus={onIntent}
      className={cn(
        "flex h-14 w-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg text-text-secondary focus-ring-inset",
        "hover:bg-surface-hover active:bg-surface-hover aria-[current]:text-foreground",
        "[&_svg]:size-5 [&_svg]:text-text-tertiary aria-[current]:[&_svg]:text-foreground",
      )}
    >
      <span className={navPillClass(current)}>
        <span className="relative flex">
          <Icon aria-hidden />
          {mark}
        </span>
      </span>
      <span className={cn("max-w-full truncate text-[10.5px] leading-[13px]", current && "font-semibold")}>{name}</span>
    </button>
  );
}
