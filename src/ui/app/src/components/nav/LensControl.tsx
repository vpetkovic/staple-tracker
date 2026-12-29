/**
 * A PAGE'S LENSES — another way to look at the same page (Tasks: List, Graph), as the app's
 * segmented control, beside the page's name.
 *
 * On a desk it sits in the top bar's lens slot, 12px after the page name; on a phone, in the
 * content header's `[data-phone-header-slot]`. Either way it is drawn at desk size: a 28px track
 * (`--segment-track`, 8px corners, 2px padding) holding 24px segments in 12px medium, the chosen
 * one on `--segment-thumb`. Under a finger each segment keeps that size and reaches 44px high
 * through an invisible `::before` area, so the header row does not grow.
 *
 * It is a tablist named for its page ("Tasks views"): arrow keys move between lenses and choose
 * as they go, Home and End reach the ends. The page it switches is not a tab panel of its own
 * (the shell swaps the view), so the segments name no panel.
 */
import { useEffect, useRef } from "react";
import { Tabs as TabsPrimitive } from "radix-ui";
import { floatingSurfaceIsOpen, isTyping } from "@/lib/keyboard";
import { recordPageState } from "@/lib/record-page";
import { cn } from "@/lib/utils";

/**
 * `1` to `9` choose a lens (DESIGN-SPEC §8), anywhere on the page but a field, with no dialog,
 * menu or popover open. A record page open over the view takes the digits for its tabs.
 */
export function lensForDigit(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "defaultPrevented">, items: readonly LensItem[]): LensItem | null {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
  if (!/^[1-9]$/.test(event.key)) return null;
  return items[Number(event.key) - 1] ?? null;
}

export interface LensItem {
  id: string;
  label: string;
  /** A figure after the label ("Ideas 5"), in 11px tertiary (secondary on the active segment); none when null or absent. */
  count?: number | null;
}

export function LensControl({
  label,
  items,
  active,
  onChoose,
  className,
  fill = false,
}: {
  /** The tablist's name: the page's, "Tasks views". */
  label: string;
  items: readonly LensItem[];
  active: string;
  onChoose: (id: string) => void;
  className?: string;
  /** Alone on a phone's line: the track takes the line's width and its segments share it. */
  fill?: boolean;
}) {
  const latest = useRef({ items, active, onChoose });
  latest.current = { items, active, onChoose };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const item = lensForDigit(event, latest.current.items);
      if (!item || isTyping(event.target) || floatingSurfaceIsOpen() || recordPageState() !== null) return;
      event.preventDefault();
      if (item.id !== latest.current.active) latest.current.onChoose(item.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <TabsPrimitive.Root
      value={active}
      onValueChange={(next) => {
        if (next !== active) onChoose(next);
      }}
      activationMode="automatic"
      className={cn("flex shrink-0", fill && "w-full", className)}
      data-lens-control
    >
      <TabsPrimitive.List aria-label={label} className={cn("inline-flex h-7 items-center gap-0.5 rounded-lg bg-segment-track p-0.5", fill && "w-full")}>
        {items.map((item, index) => (
          <TabsPrimitive.Trigger
            key={item.id}
            value={item.id}
            // No panel to point at: the shell swaps the page (see the header).
            aria-controls={undefined}
            aria-label={item.count ? `${item.label}, ${item.count}` : undefined}
            aria-keyshortcuts={index < 9 ? String(index + 1) : undefined}
            data-lens={item.id}
            className={cn(
              fill && "flex-1 justify-center",
              "group/lens relative inline-flex h-6 items-center gap-1 rounded-[6.4px] border border-transparent px-2.5 text-label font-medium whitespace-nowrap text-text-secondary",
              "transition-colors hover:text-foreground focus-ring",
              "data-[state=active]:border-border data-[state=active]:bg-segment-thumb data-[state=active]:text-foreground data-[state=active]:shadow-xs",
              // Drawn 24px under a finger too; its 44px is an invisible area above and below it (11px,
              // because an absolute box is measured from inside the 1px border: 22 + 2 × 11).
              "pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-y-[11px] pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']",
            )}
          >
            {item.label}
            {/* Secondary on the active segment's thumb: tertiary there falls short of 4.5:1 in dark. */}
            {item.count ? <span className="text-caption tabular-nums text-text-tertiary group-data-[state=active]/lens:text-text-secondary">{item.count}</span> : null}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
    </TabsPrimitive.Root>
  );
}
