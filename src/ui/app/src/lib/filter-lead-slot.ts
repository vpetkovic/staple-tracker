import { useLayoutEffect, useState } from "react";
import { useIsDesk } from "./use-media";

const SLOT = "[data-filter-lead-slot]";

/**
 * The slot that leads the page's filter line, or null where the shell drew none: first in the
 * desk's Toolbar, before Filter (components/filters/Toolbar.tsx), and first in the phone's
 * quick-filter strip, after Tasks' lens when the lens is there (AppShell). The task list portals
 * its Mine | All into it, so the switch leads the filter line at every width and the list gets
 * no row of its own for it.
 *
 * The shell draws one or the other, never both. The strip and the toolbar are drawn again when a
 * record page closes over the list (they wait under it), and the shell changes shape a moment after
 * a media change, so the slot is looked up again whenever the content frame's own rows change or
 * the shell's shape does; nothing deeper is watched.
 */
export function useFilterLeadSlot(): HTMLElement | null {
  const desk = useIsDesk();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const find = () => setSlot(document.querySelector<HTMLElement>(SLOT));
    find();
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(find);
    const shell = document.querySelector("[data-shell]");
    if (shell) observer.observe(shell, { attributes: true, attributeFilter: ["data-shell"] });
    const frame = document.querySelector("[data-content-frame]");
    if (frame) observer.observe(frame, { childList: true });
    return () => observer.disconnect();
  }, [desk]);
  return slot;
}
