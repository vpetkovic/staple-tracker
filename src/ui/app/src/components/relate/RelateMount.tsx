import { useEffect, useState } from "react";
import { useBackToClose } from "@/lib/back-to-close";
import { floatingSurfaceIsOpen, isTyping } from "@/lib/keyboard";
import { labEnabled } from "@/lib/labs";
import { lazyNamed } from "@/lib/lazy";
import { selectionTarget, useSession } from "@/lib/session";
import { onOpenRelate, type RelateRequest } from "@/lib/shell-events";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";

const RelateDialog = lazyNamed(() => import("./RelateDialog"), "RelateDialog").Component;

export function RelateMount() {
  const session = useSession();
  const unified = useUnifiedWorkflow();
  const [target, setTarget] = useState<RelateRequest | null>(null);
  const close = () => setTarget(null);
  useBackToClose(!!target, close);
  const enabled = unified && labEnabled(session.labs, "coordination");
  useEffect(() => {
    if (!enabled) { setTarget(null); return; }
    return onOpenRelate(setTarget);
  }, [enabled]);
  useEffect(() => {
    const selection = session.selection;
    if (!enabled || !selection || target || !labEnabled(session.labs, "coordination", selection.workspace)) return;
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        event.key.toLowerCase() !== "r" || isTyping(event.target) || floatingSurfaceIsOpen({ allowDetail: true })) return;
      event.preventDefault();
      setTarget({ workspace: selection.workspace, ref: selectionTarget(selection) });
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [enabled, target, session.selection, session.labs]);
  return enabled && target ? <RelateDialog initial={target} close={close} /> : null;
}
