import { useLayoutEffect, useState } from "react";
import { useIsDesk } from "./use-media";

const SLOT = "[data-phone-chips-slot]";

/**
 * The phone shell's slot in the quick-filter strip, after the page's lens (AppShell, unified
 * workflow), or null: on a desk, with the experiment off, and wherever the shell drew no strip. The
 * task list portals its Mine | All into it, so the page's controls stay one line under its name.
 *
 * The strip is drawn again when a record page closes over the list (the strip waits under it), and
 * the shell changes shape a moment after a media change, so the slot is looked up again whenever
 * the content frame's own rows change or the shell's shape does; nothing deeper is watched.
 */
export function usePhoneChipsSlot(): HTMLElement | null {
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
