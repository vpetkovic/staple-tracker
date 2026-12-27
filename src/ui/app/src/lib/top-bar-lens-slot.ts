import { useLayoutEffect, useState } from "react";
import { useIsDesk } from "./use-media";

const SLOT = "[data-top-bar-lens-slot]";

/**
 * The top bar's lens slot (AppShell's `[data-top-bar-lens-slot]`), or null. It is available in the
 * Inbox and throughout the unified workflow. A page with lenses of its own portals its control into it on a
 * desk (Features, Milestones), as it does into the phone header's slot (`usePhoneHeaderSlot`).
 *
 * The top bar draws a new slot when it comes back from a record page (its crumb and title are the
 * record's while the page is open), so the slot is looked up again whenever the shell's children
 * change; a slot kept from before would be a detached element and the control would vanish.
 */
export function useTopBarLensSlot(): HTMLElement | null {
  const desk = useIsDesk();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const find = () => setSlot(document.querySelector<HTMLElement>(SLOT));
    find();
    const shell = document.querySelector("[data-shell]");
    if (!shell || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(find);
    observer.observe(shell, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [desk]);
  return slot;
}
