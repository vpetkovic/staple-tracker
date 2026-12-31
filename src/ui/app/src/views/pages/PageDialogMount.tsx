import { useEffect, useState } from "react";
import { lazyNamed } from "@/lib/lazy";
import { leaving } from "@/lib/leave-guard";
import { useSessionNav } from "@/lib/session";
import { PAGE_DIALOG, type PageDialog } from "./dialog";

const PageDialogContent = lazyNamed(() => import("./PageDialogs"), "PageDialogContent").Component;

export function PageDialogMount() {
  const { labs } = useSessionNav();
  const enabled = labs?.computer.pages;
  const [dialog, setDialog] = useState<PageDialog | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const open = (event: Event) => {
      const request = (event as CustomEvent<PageDialog>).detail;
      leaving(() => setDialog(request));
    };
    window.addEventListener(PAGE_DIALOG, open);
    return () => window.removeEventListener(PAGE_DIALOG, open);
  }, [enabled]);
  if (!enabled || !dialog) return null;
  return <PageDialogContent dialog={dialog} close={() => setDialog(null)} />;
}
