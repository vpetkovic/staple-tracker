/**
 * MOUNT POINT — the cmd-K palette.
 *
 * It is already rendered once, at the top of the tree in App.tsx, above the shell and
 * outside every view. That placement is the part worth getting right up front: a
 * palette has to survive view switches, sit above the detail drawer, and be reachable
 * whatever is focused.
 *
 * This file owns exactly two things — the ways in, and the open flag. The palette body
 * lives in command-palette/ and is only mounted while open, so its issue fetch happens on
 * open and the list is fresh every time, rather than being one more thing the 1.5s poll
 * keeps warm for a dialog nobody has opened.
 *
 * V2 (STA-87) added the header trigger via `lib/shell-events`. The shortcut was the only
 * way in, so the palette did not exist for anyone who had not been told about it.
 */
import { useEffect, useState } from "react";
import { onOpenCommandPalette } from "@/lib/shell-events";
import { lazyNamed } from "@/lib/lazy";

/** The palette and its command index load the first time it opens. */
const CommandPalette = lazyNamed(() => import("./command-palette/CommandPalette"), "CommandPalette").Component;
import { useBackToClose } from "@/lib/back-to-close";

export function CommandPaletteMount() {
  const [open, setOpen] = useState(false);
  // Phone Back closes the palette (lib/back-to-close.ts).
  useBackToClose(open, () => setOpen(false));

  useEffect(() => onOpenCommandPalette(() => setOpen(true)), []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey)) return;
      // Deliberately not gated on what has focus. cmd-K from inside the assignee filter
      // is the case where you most want it, and the browser's own cmd-K (search bar
      // focus, in some builds) is not something a local tool needs to preserve.
      event.preventDefault();
      setOpen((current) => !current);
    };
    // Capture phase: the detail drawer and the dialog both stop keydown propagation in
    // places, and cmd-K has to work over all of them.
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  if (!open) return null;
  return <CommandPalette open onOpenChange={setOpen} />;
}
